"""Candle importer for the deterministic engine.

Accepts JSON (list or {bars:...}) and CSV. All decisions use only bars up to the
current index; execution enters on the NEXT bar open.
"""

from __future__ import annotations

import csv
import datetime as dt
import json
from pathlib import Path
from typing import Any

from .contracts import RuleError


def parse_time(value: Any) -> int:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return int(value / 1000) if value > 10_000_000_000 else int(value)
    text = str(value or "").strip()
    if not text:
        raise RuleError("Bar sem horário.")
    if text.isdigit():
        number = int(text)
        return int(number / 1000) if number > 10_000_000_000 else number
    try:
        parsed = dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as error:
        raise RuleError(f"Horário inválido: {text}") from error
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return int(parsed.timestamp())


def iso_time(timestamp: int) -> str:
    return dt.datetime.fromtimestamp(timestamp, tz=dt.timezone.utc).isoformat().replace("+00:00", "Z")


def normalize_bars(raw_bars: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_bars, list):
        raise RuleError("Candles precisam ser uma lista.")
    out: list[dict[str, Any]] = []
    for index, item in enumerate(raw_bars):
        if not isinstance(item, dict):
            raise RuleError(f"Barra {index} precisa ser objeto.")
        try:
            volume = float(item.get("volume", 0) or 0)
            ticks = float(item.get("ticks", 0) or 0)
            bar = {
                "time": parse_time(item.get("time", item.get("t"))),
                "open": float(item["open"]),
                "high": float(item["high"]),
                "low": float(item["low"]),
                "close": float(item["close"]),
                # Tick-volume feeds (CFD/Spot via Quantower) leave `volume` = 0 and
                # report activity in `ticks`; use it as the bar activity measure.
                "volume": volume if volume > 0 else ticks,
                "ticks": ticks,
            }
        except (KeyError, TypeError, ValueError) as error:
            raise RuleError(f"Barra {index} inválida: {error}") from error
        if bar["high"] < bar["low"] or bar["close"] <= 0 or bar["open"] <= 0:
            raise RuleError(f"Barra {index} com OHLC inconsistente.")
        out.append(bar)
    out.sort(key=lambda bar: bar["time"])
    deduped: list[dict[str, Any]] = []
    for bar in out:
        if deduped and deduped[-1]["time"] == bar["time"]:
            deduped[-1] = bar
        else:
            deduped.append(bar)
    return deduped


def load_bars_file(path: str) -> list[dict[str, Any]]:
    file_path = Path(path)
    text = file_path.read_text(encoding="utf-8-sig")
    if file_path.suffix.lower() == ".csv":
        reader = csv.DictReader(text.splitlines())
        rows = [dict(row) for row in reader]
        return normalize_bars(rows)
    parsed = json.loads(text)
    if isinstance(parsed, dict):
        parsed = parsed.get("bars") or parsed.get("candles") or parsed.get("data")
    return normalize_bars(parsed)
