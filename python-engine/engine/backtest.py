"""Event-driven candle backtest with conservative same-bar ambiguity handling.

This is the vertical slice (v0.1) of the deterministic engine:
- RuleVersion (entry conditions/stop/targets/costs) is loaded from JSON.
- No lookahead: conditions only see bars[0..signalIndex]; entry fills at the next
  bar open; features use only closed history.
- If stop and target are both touched in the same bar, the STOP is assumed first
  (worst-case/conservative; no favorable path picking).
- Raw market datasets are expected outside the app database; this module consumes
  normalized bars and returns a compact JSON report.
"""

from __future__ import annotations

import datetime as dt
import re
from statistics import mean
from typing import Any

from .contracts import Rule, RuleError
from .expressions import evaluate_conditions, latest_series_value
from .importer import iso_time, normalize_bars

ENGINE_VERSION = "python-engine-0.1.0"
REPORT_SCHEMA = "giantrades.backtest-report.v1"
EPS = 1e-9


def _round(value: float | None, digits: int = 4) -> float | None:
    return None if value is None else round(float(value), digits)


def _dir(direction: str) -> int:
    if direction == "long":
        return 1
    if direction == "short":
        return -1
    raise RuleError("Direção 'both' não é suportada nesta versão; use regras separadas long/short.")


def _structure_level(bars: list[dict[str, Any]], index: int, reference: str | None, lookback: int, side: str) -> float | None:
    ref = (reference or "").strip().lower()
    match = re.fullmatch(r"(low|high|lowest|highest)\((\d+)\)", ref)
    if match:
        kind, period_text = match.group(1), match.group(2)
        period = int(period_text)
        expression = f"lowest(low, {period})" if kind in ("low", "lowest") else f"highest(high, {period})"
        return latest_series_value(expression, bars, index)
    if ref in ("", "swinglow", "swing_low"):
        return latest_series_value(f"lowest(low, {lookback})" if side == "long" else f"highest(high, {lookback})", bars, index)
    if ref in ("swinghigh", "swing_high"):
        return latest_series_value(f"highest(high, {lookback})" if side == "long" else f"lowest(low, {lookback})", bars, index)
    raise RuleError(f"Referência estrutural não suportada: {reference!r}. Use swingLow/swingHigh/low(N)/high(N).")


def _stop_price(rule: Rule, bars: list[dict[str, Any]], signal_index: int, entry: float, direction: str) -> float | None:
    spec = rule.spec
    stop = spec["stop"]
    params = spec.get("parameters") or {}
    lookback = int(params.get("lookbackBars") or 20)
    atr_period = int(params.get("atrPeriod") or 14)
    stop_type = stop["type"]
    value = stop.get("value")
    sign = 1 if direction == "long" else -1
    if stop_type == "fixed":
        if value is None or value <= 0:
            raise RuleError("stop fixed precisa de value > 0.")
        return entry - sign * value
    if stop_type == "percent":
        if value is None or value <= 0 or value >= 100:
            raise RuleError("stop percent precisa de value entre 0 e 100.")
        return entry * (1 - sign * value / 100.0)
    if stop_type == "atr":
        if value is None or value <= 0:
            raise RuleError("stop atr precisa de value (múltiplo) > 0.")
        atr_value = latest_series_value(f"atr({atr_period})", bars, signal_index)
        if atr_value is None or atr_value <= 0:
            return None
        return entry - sign * atr_value * value
    if stop_type == "structure":
        level = _structure_level(bars, signal_index, stop.get("reference"), lookback, direction)
        if level is None:
            return None
        return level
    raise RuleError(f"stop.type não suportado nesta versão: {stop_type}")


def _target_prices(rule: Rule, bars: list[dict[str, Any]], signal_index: int, entry: float, stop: float, direction: str) -> list[dict[str, Any]] | None:
    spec = rule.spec
    params = spec.get("parameters") or {}
    lookback = int(params.get("lookbackBars") or 20)
    targets = spec["targets"]
    explicit = [target.get("quantity_pct") for target in targets]
    missing = [i for i, pct in enumerate(explicit) if pct is None]
    percents = [float(pct) if pct is not None else None for pct in explicit]
    if missing:
        used = sum(pct for pct in percents if pct is not None)
        remaining = 100.0 - used
        if remaining <= 0:
            raise RuleError("targets sem quantityPct e sem percentual restante.")
        share = remaining / len(missing)
        for index in missing:
            percents[index] = share
    total = sum(float(pct) for pct in percents)
    if total > 100.0 + 1e-6:
        raise RuleError("A soma de targets.quantityPct não pode superar 100%.")
    if total < 100.0 - 1e-6:
        # Keep full position closing at the last target; document in report notes.
        percents[-1] = float(percents[-1]) + (100.0 - total)
    sign = 1 if direction == "long" else -1
    risk = abs(entry - stop)
    out: list[dict[str, Any]] = []
    for index, target in enumerate(targets):
        target_type = target["type"]
        value = target.get("value")
        if target_type == "rMultiple":
            if value is None or value <= 0:
                raise RuleError("target rMultiple precisa de value > 0.")
            if risk <= 0:
                return None
            price = entry + sign * risk * value
        elif target_type == "fixed":
            if value is None or value <= 0:
                raise RuleError("target fixed precisa de value > 0.")
            price = entry + sign * value
        elif target_type == "fibExtension":
            if value is None or value <= 0:
                raise RuleError("target fibExtension precisa de value > 0.")
            high = latest_series_value(f"highest(high, {lookback})", bars, signal_index)
            low = latest_series_value(f"lowest(low, {lookback})", bars, signal_index)
            if high is None or low is None or high <= low:
                return None
            price = entry + sign * (high - low) * value
        elif target_type == "structure":
            level = _structure_level(bars, signal_index, target.get("reference"), lookback, direction)
            if level is None:
                return None
            price = level
        else:
            raise RuleError(f"target.type não suportado nesta versão: {target_type}")
        if sign * (price - entry) <= 0:
            return None
        out.append({"price": price, "fraction": float(percents[index]) / 100.0, "type": target_type, "filled": False})
    out.sort(key=lambda item: abs(item["price"] - entry))
    return out


def _metrics(trades: list[dict[str, Any]], initial_equity: float) -> dict[str, Any]:
    nets = [float(trade["resultNet"]) for trade in trades]
    wins = [value for value in nets if value > 0]
    losses = [value for value in nets if value < 0]
    breakeven = [value for value in nets if value == 0]
    decided = len(wins) + len(losses)
    gross_profit = sum(wins)
    gross_loss = abs(sum(losses))
    win_rate = len(wins) / decided if decided else None
    if gross_profit == 0 and gross_loss == 0:
        profit_factor: str | float = "n/a"
    elif gross_loss == 0:
        profit_factor = "infinity"
    else:
        profit_factor = round(gross_profit / gross_loss, 4)
    avg_win = gross_profit / len(wins) if wins else 0.0
    avg_loss = gross_loss / len(losses) if losses else 0.0
    expectancy = (
        (len(wins) / decided) * avg_win - (len(losses) / decided) * avg_loss
        if decided
        else 0.0
    )
    r_values = [float(trade["resultR"]) for trade in trades if trade.get("resultR") is not None]
    net_pnl = sum(nets)
    equity = initial_equity
    peak = initial_equity
    max_dd = 0.0
    for value in nets:
        equity += value
        peak = max(peak, equity)
        max_dd = max(max_dd, peak - equity)
    return {
        "n": len(trades),
        "wins": len(wins),
        "losses": len(losses),
        "breakeven": len(breakeven),
        "winRate": _round(win_rate, 4),
        "avgR": _round(mean(r_values), 4) if r_values else None,
        "profitFactor": profit_factor,
        "expectancy": _round(expectancy, 2),
        "netPnl": _round(net_pnl, 2),
        "finalEquity": _round(initial_equity + net_pnl, 2),
        "maxDrawdown": _round(max_dd, 2),
        "maxDrawdownPct": _round(max_dd / initial_equity, 4) if initial_equity > 0 else None,
        "grossProfit": _round(gross_profit, 2),
        "grossLoss": _round(gross_loss, 2),
    }


def run_backtest(rule: Rule, raw_bars: list[dict[str, Any]], options: dict[str, Any] | None = None) -> dict[str, Any]:
    opts = options or {}
    bars = normalize_bars(raw_bars)
    if not bars:
        raise RuleError("Sem candles para o backtest.")
    direction = rule.spec["entry"]["direction"]
    sign = _dir(direction)
    conditions = list(rule.spec["entry"]["conditions"]) + list(rule.spec["entry"].get("confirmation") or [])
    if not conditions:
        raise RuleError("Regra sem condições de entrada.")
    initial_equity = float(opts.get("initial_equity", 10000.0))
    quantity = float(opts.get("quantity", 1.0))
    tick_size = float(opts.get("tick_size", 0.0))
    if initial_equity <= 0 or quantity <= 0 or tick_size < 0:
        raise RuleError("Opções inválidas (initial_equity/quantity/tick_size).")
    costs = rule.spec.get("costs") or {}
    half_spread = float(costs.get("spread_ticks", 0.0) or 0.0) / 2.0
    slippage = float(costs.get("slippage_ticks", 0.0) or 0.0)
    commission = float(costs.get("commission", 0.0) or 0.0)
    cost_ticks = (half_spread + slippage) * tick_size

    trades: list[dict[str, Any]] = []
    skipped_signals = 0
    index = 0
    n = len(bars)
    while index < n - 1:
        if not evaluate_conditions(conditions, bars, index):
            index += 1
            continue
        entry_index = index + 1
        raw_entry = float(bars[entry_index]["open"])
        entry_price = raw_entry + sign * cost_ticks
        stop = _stop_price(rule, bars, index, entry_price, direction)
        if stop is None:
            skipped_signals += 1
            index += 1
            continue
        if sign * (entry_price - stop) <= 0:
            skipped_signals += 1
            index += 1
            continue
        targets = _target_prices(rule, bars, index, entry_price, stop, direction)
        if not targets:
            skipped_signals += 1
            index += 1
            continue

        remaining = 1.0
        fills: list[dict[str, Any]] = []
        exit_index = entry_index
        exit_reason = "end_of_data"
        for bar_index in range(entry_index, n):
            bar = bars[bar_index]
            stop_gap = sign * (bar["open"] - stop) <= 0
            stop_touched = bar["low"] <= stop if sign > 0 else bar["high"] >= stop
            if stop_touched:
                raw_exit = float(bar["open"]) if stop_gap else stop
                adjusted_exit = raw_exit - sign * cost_ticks
                fills.append({
                    "type": "stop",
                    "fraction": remaining,
                    "rawPrice": _round(raw_exit, 6),
                    "price": _round(adjusted_exit, 6),
                    "at": iso_time(bar["time"]),
                    "bar": bar_index,
                })
                remaining = 0.0
                exit_index = bar_index
                exit_reason = "stop"
                break
            for target in targets:
                if target["filled"] or remaining <= EPS:
                    continue
                reached = bar["high"] >= target["price"] if sign > 0 else bar["low"] <= target["price"]
                if not reached:
                    continue
                fraction = min(target["fraction"], remaining)
                raw_exit = target["price"]
                adjusted_exit = raw_exit - sign * cost_ticks
                fills.append({
                    "type": "target",
                    "fraction": fraction,
                    "rawPrice": _round(raw_exit, 6),
                    "price": _round(adjusted_exit, 6),
                    "at": iso_time(bar["time"]),
                    "bar": bar_index,
                })
                target["filled"] = True
                remaining -= fraction
                exit_index = bar_index
                exit_reason = "targets"
                if remaining <= EPS:
                    break
            if remaining <= EPS:
                break
            if bar_index == n - 1:
                raw_exit = float(bar["close"])
                adjusted_exit = raw_exit - sign * cost_ticks
                fills.append({
                    "type": "end_of_data",
                    "fraction": remaining,
                    "rawPrice": _round(raw_exit, 6),
                    "price": _round(adjusted_exit, 6),
                    "at": iso_time(bar["time"]),
                    "bar": bar_index,
                })
                remaining = 0.0
                exit_index = bar_index
                exit_reason = "end_of_data"
                break

        total_fraction = sum(fill["fraction"] for fill in fills)
        weighted_exit = sum(fill["fraction"] * fill["price"] for fill in fills) / total_fraction if total_fraction > 0 else entry_price
        net_pnl = (weighted_exit - entry_price) * sign * quantity - commission * quantity
        risk_amount = abs(entry_price - stop) * quantity
        result_r = net_pnl / risk_amount if risk_amount > EPS else None
        trades.append({
            "signalAt": iso_time(bars[index]["time"]),
            "entryAt": iso_time(bars[entry_index]["time"]),
            "exitAt": iso_time(bars[exit_index]["time"]),
            "direction": direction,
            "entryPrice": _round(entry_price, 6),
            "stopPrice": _round(stop, 6),
            "targets": [{"price": _round(target["price"], 6), "fraction": _round(target["fraction"], 4), "type": target["type"]} for target in targets],
            "exitPrice": _round(weighted_exit, 6),
            "resultNet": _round(net_pnl, 2),
            "resultR": _round(result_r, 4),
            "exitReason": exit_reason,
            "barsHeld": exit_index - entry_index + 1,
            "fills": [
                {"type": fill["type"], "fraction": _round(fill["fraction"], 4), "price": fill["price"], "rawPrice": fill["rawPrice"], "at": fill["at"]}
                for fill in fills
            ],
        })
        index = exit_index + 1

    metrics = _metrics(trades, initial_equity)
    return {
        "schemaVersion": REPORT_SCHEMA,
        "engineVersion": ENGINE_VERSION,
        "generatedAt": dt.datetime.now(tz=dt.timezone.utc).isoformat().replace("+00:00", "Z"),
        "rule": {
            "ruleVersion": rule.rule_version,
            "label": rule.label,
            "spec": rule.spec,
        },
        "dataset": {
            "bars": len(bars),
            "from": iso_time(bars[0]["time"]),
            "to": iso_time(bars[-1]["time"]),
        },
        "options": {
            "initialEquity": initial_equity,
            "quantity": quantity,
            "tickSize": tick_size,
            "conservativeSameBarRule": "stop-before-target",
        },
        "metrics": metrics,
        "trades": trades,
        "diagnostics": {
            "skippedSignals": skipped_signals,
            "note": "Candle-only backtest: conservative on same-bar stop/target ambiguity. Not proof of live fills.",
        },
    }
