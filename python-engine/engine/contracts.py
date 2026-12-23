"""Load and validate giantrades.strategy-rule.v1 contracts.

The JSON can be the same object pasted/exported from the app or returned by an AI
(including markdown code fences / surrounding prose).
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

RULE_SCHEMA = "giantrades.strategy-rule.v1"
DIRECTIONS = {"long", "short", "both"}
STOP_TYPES = {"fixed", "structure", "atr", "percent", "fib", "other"}
TARGET_TYPES = {"rMultiple", "fibExtension", "fixed", "structure", "other"}


class RuleError(ValueError):
    """Invalid rule contract or unsupported rule for this engine version."""


@dataclass(frozen=True)
class Rule:
    spec: dict[str, Any]
    rule_version: str = "v1"
    label: str = ""
    raw: dict[str, Any] | None = None


def _as_number(value: Any) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return None
    try:
        number = float(str(value).replace(",", "."))
    except (TypeError, ValueError):
        return None
    return number if number == number and abs(number) != float("inf") else None


def _string_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item.strip() for item in value if isinstance(item, str) and item.strip()]


def _optional_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    value = value.strip()
    return value or None


def extract_json_object(text: str) -> dict[str, Any]:
    raw = (text or "").strip()
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw, flags=re.IGNORECASE)
    if fenced:
        raw = fenced.group(1).strip()
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as first_error:
        start, end = raw.find("{"), raw.rfind("}")
        if start < 0 or end <= start:
            raise RuleError(f"JSON inválido: {first_error}") from first_error
        try:
            parsed = json.loads(raw[start : end + 1])
        except json.JSONDecodeError as error:
            raise RuleError(f"JSON inválido: {error}") from error
    if not isinstance(parsed, dict):
        raise RuleError("A regra precisa ser um objeto JSON.")
    return parsed


def validate_spec(input_spec: Any) -> dict[str, Any]:
    if not isinstance(input_spec, dict):
        raise RuleError("spec precisa ser um objeto JSON.")
    errors: list[str] = []

    dataset_raw = input_spec.get("dataset") if isinstance(input_spec.get("dataset"), dict) else {}
    dataset = {
        "symbol": _optional_string(dataset_raw.get("symbol")),
        "timeframe": _optional_string(dataset_raw.get("timeframe")),
        "market_type": _optional_string(dataset_raw.get("marketType")),
        "session": _optional_string(dataset_raw.get("session")),
        "timezone": _optional_string(dataset_raw.get("timezone")),
    }

    entry_raw = input_spec.get("entry")
    if not isinstance(entry_raw, dict):
        errors.append("entry é obrigatório.")
        entry_raw = {}
    direction = str(entry_raw.get("direction") or "long").lower()
    if direction not in DIRECTIONS:
        errors.append("entry.direction deve ser long, short ou both.")
    conditions = _string_list(entry_raw.get("conditions"))
    if not conditions:
        errors.append("entry.conditions precisa ter ao menos uma condição objetiva.")
    confirmation = _string_list(entry_raw.get("confirmation"))
    entry = {
        "direction": direction,
        "conditions": conditions,
        "confirmation": confirmation,
        "timeframe": _optional_string(entry_raw.get("timeframe")),
    }

    parameters_raw = input_spec.get("parameters") if isinstance(input_spec.get("parameters"), dict) else {}
    parameters: dict[str, Any] = {}
    for key, value in parameters_raw.items():
        if isinstance(value, (int, float, str, bool)):
            parameters[key] = value

    stop_raw = input_spec.get("stop")
    if not isinstance(stop_raw, dict):
        errors.append("stop é obrigatório.")
        stop_raw = {}
    stop_type = str(stop_raw.get("type") or "").strip()
    if stop_type not in STOP_TYPES:
        errors.append("stop.type inválido.")
    stop = {
        "type": stop_type,
        "value": _as_number(stop_raw.get("value")),
        "reference": _optional_string(stop_raw.get("reference")),
        "description": _optional_string(stop_raw.get("description")),
    }

    targets_raw = input_spec.get("targets")
    targets: list[dict[str, Any]] = []
    if not isinstance(targets_raw, list) or not targets_raw:
        errors.append("targets precisa ter ao menos um alvo.")
    else:
        for index, target_raw in enumerate(targets_raw):
            if not isinstance(target_raw, dict):
                errors.append(f"targets[{index}] precisa ser um objeto.")
                continue
            target_type = str(target_raw.get("type") or "").strip()
            if target_type not in TARGET_TYPES:
                errors.append(f"targets[{index}].type inválido.")
            qty_pct = _as_number(target_raw.get("quantityPct"))
            if qty_pct is not None and (qty_pct <= 0 or qty_pct > 100):
                errors.append(f"targets[{index}].quantityPct deve estar entre 0 e 100.")
            targets.append({
                "type": target_type,
                "value": _as_number(target_raw.get("value")),
                "reference": _optional_string(target_raw.get("reference")),
                "quantity_pct": qty_pct,
                "description": _optional_string(target_raw.get("description")),
            })

    risk_raw = input_spec.get("risk") if isinstance(input_spec.get("risk"), dict) else {}
    costs_raw = input_spec.get("costs") if isinstance(input_spec.get("costs"), dict) else {}
    risk = {
        "risk_per_trade_pct": _as_number(risk_raw.get("riskPerTradePct")),
        "max_daily_loss_pct": _as_number(risk_raw.get("maxDailyLossPct")),
        "max_open_positions": _as_number(risk_raw.get("maxOpenPositions")),
    }
    costs = {
        "spread_ticks": _as_number(costs_raw.get("spreadTicks")) or 0.0,
        "slippage_ticks": _as_number(costs_raw.get("slippageTicks")) or 0.0,
        "commission": _as_number(costs_raw.get("commission")) or 0.0,
    }

    if errors:
        raise RuleError(" ".join(errors))
    return {
        "dataset": dataset,
        "entry": entry,
        "parameters": parameters,
        "stop": stop,
        "targets": targets,
        "risk": risk,
        "costs": costs,
        "invalidation": _string_list(input_spec.get("invalidation")),
        "notes": _optional_string(input_spec.get("notes")) or "",
    }


def load_rule(text_or_obj: str | dict[str, Any]) -> Rule:
    payload = extract_json_object(text_or_obj) if isinstance(text_or_obj, str) else text_or_obj
    if not isinstance(payload, dict):
        raise RuleError("A regra precisa ser um objeto JSON.")
    candidate = payload.get("spec") or payload.get("rule") or payload
    spec = validate_spec(candidate)
    rule_version = str(payload.get("ruleVersion") or payload.get("version") or "v1")
    label = _optional_string(payload.get("label")) or ""
    return Rule(spec=spec, rule_version=rule_version, label=label, raw=payload)


def load_rule_file(path: str) -> Rule:
    # utf-8-sig accepts both plain UTF-8 and files saved with BOM (Windows/PowerShell).
    with open(path, "r", encoding="utf-8-sig") as handle:
        return load_rule(handle.read())
