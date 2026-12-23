"""Paper/shadow runner: evaluates an approved RuleVersion on closed Quantower bars.

SAFETY: this module NEVER sends orders. It only reads status/history/bar/quote from
the local Quantower bridge and persists signals, paper entries/exits and events in a
local state directory. Live/demo order execution is a separate, explicitly gated adapter.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import time as time_module
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from .backtest import _metrics, _stop_price, _target_prices
from .contracts import Rule, RuleError
from .expressions import evaluate_conditions
from .importer import iso_time, normalize_bars, parse_time

PAPER_STATE_SCHEMA = "giantrades.paper-state.v1"
PAPER_EVENT_SCHEMA = "giantrades.operation-event.v1"
EPS = 1e-9


class BridgeError(RuntimeError):
    pass


class BridgeClient:
    """Minimal stdlib HTTP client for the local Quantower bridge."""

    def __init__(self, base_url: str = "http://127.0.0.1:8787", token: str = "", timeout: float = 12.0):
        self.base_url = (base_url or "http://127.0.0.1:8787").rstrip("/")
        self.token = token or ""
        self.timeout = timeout

    def _get(self, path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        query = urllib.parse.urlencode({k: v for k, v in (params or {}).items() if v is not None})
        url = f"{self.base_url}{path}{'?' + query if query else ''}"
        request = urllib.request.Request(url)
        if self.token:
            request.add_header("X-Bridge-Token", self.token)
        request.add_header("Accept", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            if error.code == 401:
                raise BridgeError("Token do bridge inválido/ausente.") from error
            raise BridgeError(f"Bridge HTTP {error.code} em {path}") from error
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            raise BridgeError(f"Bridge offline em {self.base_url}: {error}") from error
        if not isinstance(payload, dict):
            raise BridgeError(f"Resposta inválida do bridge em {path}.")
        return payload

    def status(self) -> dict[str, Any]:
        return self._get("/status")

    def history(self, symbol: str, period: str, limit: int = 1500) -> list[dict[str, Any]]:
        data = self._get("/history", {"symbol": symbol, "period": period, "limit": limit})
        return normalize_bars(data.get("bars") or [])

    def hot_bars(self, symbol: str, period: str, limit: int = 5) -> tuple[list[dict[str, Any]], bool | None]:
        data = self._get("/bar", {"symbol": symbol, "period": period, "limit": limit})
        forming = data.get("forming") if isinstance(data.get("forming"), bool) else None
        return normalize_bars(data.get("bars") or []), forming

    def quote(self, symbol: str) -> dict[str, Any]:
        return self._get("/quote", {"symbol": symbol})


class PaperBot:
    """Single-position paper trader on closed bars. Never calls order endpoints."""

    def __init__(
        self,
        rule: Rule,
        symbol: str,
        period: str,
        state_dir: str | Path,
        *,
        tick_size: float = 0.0,
        initial_equity: float = 10000.0,
        quantity: float = 1.0,
        max_bars: int = 1500,
    ):
        self.rule = rule
        self.symbol = symbol
        self.period = period
        self.state_dir = Path(state_dir)
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.state_path = self.state_dir / "state.json"
        self.events_path = self.state_dir / "events.jsonl"
        self.tick_size = float(tick_size)
        self.initial_equity = float(initial_equity)
        self.quantity = float(quantity)
        self.max_bars = int(max_bars)
        self.state = self._load_state()

    def _load_state(self) -> dict[str, Any]:
        if self.state_path.exists():
            try:
                state = json.loads(self.state_path.read_text(encoding="utf-8"))
                if isinstance(state, dict) and state.get("schemaVersion") == PAPER_STATE_SCHEMA:
                    return state
            except (OSError, json.JSONDecodeError):
                pass
        now = dt.datetime.now(tz=dt.timezone.utc).isoformat().replace("+00:00", "Z")
        return {
            "schemaVersion": PAPER_STATE_SCHEMA,
            "symbol": self.symbol,
            "period": self.period,
            "ruleVersion": self.rule.rule_version,
            "mode": "paper_shadow",
            "createdAt": now,
            "updatedAt": now,
            "lastProcessedBarTime": None,
            "bars": [],
            "openPosition": None,
            "trades": [],
            "warnings": [],
        }

    def _save_state(self) -> None:
        self.state["updatedAt"] = dt.datetime.now(tz=dt.timezone.utc).isoformat().replace("+00:00", "Z")
        temp = self.state_path.with_suffix(".json.tmp")
        temp.write_text(json.dumps(self.state, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temp, self.state_path)

    def _event(self, event_type: str, **payload: Any) -> None:
        event = {
            "schemaVersion": PAPER_EVENT_SCHEMA,
            "at": dt.datetime.now(tz=dt.timezone.utc).isoformat().replace("+00:00", "Z"),
            "mode": "paper_shadow",
            "robotId": None,
            "strategyId": None,
            "ruleVersion": self.rule.rule_version,
            "symbol": self.symbol,
            "period": self.period,
            "eventType": event_type,
            **payload,
        }
        with open(self.events_path, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(event, ensure_ascii=False) + "\n")

    def seed_history(self, bars: list[dict[str, Any]]) -> None:
        """Load warmup candles; mark the latest existing bar as already processed."""
        normalized = normalize_bars(bars)
        if not normalized:
            return
        self.state["bars"] = normalized[-self.max_bars :]
        self.state["lastProcessedBarTime"] = int(normalized[-1]["time"])
        self._save_state()
        self._event("state_seeded", bars=len(self.state["bars"]), lastBar=iso_time(int(normalized[-1]["time"])))

    def _cost_ticks(self) -> tuple[float, float, float]:
        costs = self.rule.spec.get("costs") or {}
        half_spread = float(costs.get("spread_ticks", 0.0) or 0.0) / 2.0
        slippage = float(costs.get("slippage_ticks", 0.0) or 0.0)
        commission = float(costs.get("commission", 0.0) or 0.0)
        return (half_spread + slippage) * self.tick_size, commission, self.tick_size

    def _close_position(self, raw_exit: float, bar: dict[str, Any], reason: str, fraction: float) -> None:
        position = self.state.get("openPosition")
        if not position:
            return
        sign = 1 if position["direction"] == "long" else -1
        _, commission, _ = self._cost_ticks()
        adjusted = raw_exit - sign * position["costTicks"]
        fraction = min(float(fraction), float(position["remaining"]))
        fill = {
            "type": reason,
            "fraction": round(fraction, 4),
            "price": round(adjusted, 6),
            "rawPrice": round(raw_exit, 6),
            "at": iso_time(int(bar["time"])),
        }
        position["fills"].append(fill)
        position["remaining"] = float(position["remaining"]) - fraction
        self._event("paper_" + ("target" if reason == "target" else "exit"), positionId=position["id"], fill=fill)
        if position["remaining"] > EPS:
            return
        position["remaining"] = 0.0
        total_fraction = sum(item["fraction"] for item in position["fills"]) or 1.0
        weighted_exit = sum(item["fraction"] * item["price"] for item in position["fills"]) / total_fraction
        net = (weighted_exit - position["entryPrice"]) * sign * self.quantity - commission * self.quantity
        risk_amount = abs(position["entryPrice"] - position["stopPrice"]) * self.quantity
        trade = {
            "id": position["id"],
            "signalAt": position["signalAt"],
            "entryAt": position["entryAt"],
            "exitAt": iso_time(int(bar["time"])),
            "direction": position["direction"],
            "entryPrice": position["entryPrice"],
            "stopPrice": position["stopPrice"],
            "targets": position["targets"],
            "exitPrice": round(weighted_exit, 6),
            "resultNet": round(net, 2),
            "resultR": round(net / risk_amount, 4) if risk_amount > EPS else None,
            "exitReason": "targets" if reason == "target" else reason,
            "fills": position["fills"],
        }
        self.state["trades"].append(trade)
        self.state["openPosition"] = None
        self._event("paper_closed", trade=trade, net=round(net, 2), resultR=trade["resultR"])

    def process_closed_bar(self, raw_bar: dict[str, Any], quote: dict[str, Any] | None = None) -> dict[str, Any]:
        """Process exactly one closed bar. Duplicate/older bars are ignored."""
        bars = normalize_bars([raw_bar])
        if not bars:
            return {"processed": False, "reason": "empty"}
        bar = bars[0]
        bar_time = int(bar["time"])
        last_time = self.state.get("lastProcessedBarTime")
        if last_time is not None and bar_time <= int(last_time):
            return {"processed": False, "reason": "duplicate_or_old"}

        self.state["bars"].append(bar)
        self.state["bars"] = self.state["bars"][-self.max_bars :]
        self.state["lastProcessedBarTime"] = bar_time
        index = len(self.state["bars"]) - 1
        events: list[str] = []

        had_position = self.state.get("openPosition") is not None
        if had_position:
            position = self.state["openPosition"]
            sign = 1 if position["direction"] == "long" else -1
            stop = float(position["stopPrice"])
            stop_gap = sign * (bar["open"] - stop) <= 0
            stop_touched = bar["low"] <= stop if sign > 0 else bar["high"] >= stop
            if stop_touched:
                raw_exit = float(bar["open"]) if stop_gap else stop
                self._close_position(raw_exit, bar, "stop", float(position["remaining"]))
                events.append("paper_stop")
            else:
                for target in position["targets"]:
                    if target.get("filled") or self.state.get("openPosition") is None:
                        continue
                    reached = bar["high"] >= float(target["price"]) if sign > 0 else bar["low"] <= float(target["price"])
                    if not reached:
                        continue
                    target["filled"] = True
                    self._close_position(float(target["price"]), bar, "target", float(target["fraction"]))
                    events.append("paper_target")
                    if self.state.get("openPosition") is None:
                        break

        if not had_position and self.state.get("openPosition") is None:
            direction = self.rule.spec["entry"]["direction"]
            if direction not in ("long", "short"):
                raise RuleError("Direção 'both' não suportada pelo paper runner v0.1.")
            sign = 1 if direction == "long" else -1
            conditions = list(self.rule.spec["entry"]["conditions"]) + list(self.rule.spec["entry"].get("confirmation") or [])
            if conditions and evaluate_conditions(conditions, self.state["bars"], index):
                mid = None
                if quote:
                    bid, ask = quote.get("bid"), quote.get("ask")
                    if isinstance(bid, (int, float)) and isinstance(ask, (int, float)) and bid > 0 and ask > 0:
                        mid = (float(bid) + float(ask)) / 2.0
                raw_entry = mid if mid is not None else float(bar["close"])
                cost_ticks, commission, _ = self._cost_ticks()
                entry_price = raw_entry + sign * cost_ticks
                stop = _stop_price(self.rule, self.state["bars"], index, entry_price, direction)
                targets = _target_prices(self.rule, self.state["bars"], index, entry_price, stop, direction) if stop is not None else None
                if stop is not None and targets and sign * (entry_price - stop) > 0:
                    position = {
                        "id": f"paper-{self.symbol}-{bar_time}",
                        "signalAt": iso_time(bar_time),
                        "entryAt": iso_time(bar_time),
                        "direction": direction,
                        "entryPrice": round(entry_price, 6),
                        "rawEntry": round(raw_entry, 6),
                        "stopPrice": round(stop, 6),
                        "costTicks": cost_ticks,
                        "targets": [
                            {
                                "price": round(target["price"], 6),
                                "fraction": round(target["fraction"], 4),
                                "type": target["type"],
                                "filled": False,
                            }
                            for target in targets
                        ],
                        "remaining": 1.0,
                        "fills": [],
                        "commissionPerUnit": commission,
                    }
                    self.state["openPosition"] = position
                    self._event("paper_signal", signalAt=iso_time(bar_time), direction=direction, close=bar["close"], conditions=conditions)
                    self._event("paper_entry", position=position)
                    events.extend(["paper_signal", "paper_entry"])
                else:
                    self.state.setdefault("warnings", []).append(
                        {"at": iso_time(bar_time), "warning": "Sinal sem stop/alvos válidos; ignorado."}
                    )
                    events.append("signal_skipped")

        self._save_state()
        self._event("heartbeat", openPosition=bool(self.state.get("openPosition")), trades=len(self.state["trades"]), lastBar=iso_time(bar_time))
        self._event("paper_bar_processed", bar=iso_time(bar_time), actions=events)
        summary = self._summary()
        return {"processed": True, "bar": iso_time(bar_time), "actions": events, "summary": summary}

    def _summary(self) -> dict[str, Any]:
        metrics = _metrics(self.state.get("trades") or [], self.initial_equity)
        return {
            "mode": "paper_shadow",
            "symbol": self.symbol,
            "period": self.period,
            "ruleVersion": self.rule.rule_version,
            "bars": len(self.state.get("bars") or []),
            "lastBar": iso_time(int(self.state["lastProcessedBarTime"])) if self.state.get("lastProcessedBarTime") else None,
            "openPosition": bool(self.state.get("openPosition")),
            "trades": len(self.state.get("trades") or []),
            "metrics": metrics,
        }


def _resolve_token(token: str | None, token_file: str | None) -> str:
    if token:
        return token.strip()
    env_token = os.environ.get("QT_BRIDGE_TOKEN")
    if env_token:
        return env_token.strip()
    if token_file:
        return Path(token_file).read_text(encoding="utf-8-sig").strip()
    local = Path(os.environ.get("LOCALAPPDATA", "")) / "QuantowerBridge" / "token.txt"
    if local.is_file():
        return local.read_text(encoding="utf-8-sig").strip()
    raise BridgeError("Token do bridge ausente: use --token-file, QT_BRIDGE_TOKEN ou o token local do QuantowerBridge.")


def _default_state_dir(symbol: str, period: str) -> Path:
    slug = "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in symbol).strip("-") or "asset"
    return Path("research-workspace") / "paper" / f"{slug}-{period}"


class PaperRunner:
    def __init__(self, bot: PaperBot, client: BridgeClient):
        self.bot = bot
        self.client = client

    def once(self) -> dict[str, Any]:
        status = self.client.status()
        if not status.get("online"):
            raise BridgeError("Quantower bridge reportou online=false (verifique conexão/terminal).")
        if not self.bot.state.get("bars"):
            history = self.client.history(self.bot.symbol, self.bot.period, 1500)
            if not history:
                raise BridgeError(f"/history sem candles para {self.bot.symbol} {self.bot.period}.")
            self.bot.seed_history(history)
        hot, forming = self.client.hot_bars(self.bot.symbol, self.bot.period, 5)
        closed = hot[:-1] if forming and hot else hot
        last_time = self.bot.state.get("lastProcessedBarTime")
        pending = [bar for bar in closed if last_time is None or int(bar["time"]) > int(last_time)]
        actions = []
        for bar in pending:
            quote = None
            try:
                quote = self.client.quote(self.bot.symbol)
            except BridgeError:
                quote = None
            actions.append(self.bot.process_closed_bar(bar, quote))
        if not pending:
            self.bot._event("heartbeat", openPosition=bool(self.bot.state.get("openPosition")), trades=len(self.bot.state["trades"]), lastBar=self.bot._summary().get("lastBar"))
        return {
            "processedBars": len(pending),
            "lastProcessed": self.bot._summary().get("lastBar"),
            "summary": self.bot._summary(),
            "actions": actions,
        }
