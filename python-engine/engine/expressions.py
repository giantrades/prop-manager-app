"""Safe, deterministic condition DSL for point-in-time bar evaluation.

Rules store conditions as readable expressions, e.g.:
  close > sma(close, 20) and volume > sma(volume, 20)
Bare series names refer to the current (last closed) bar.
Indexing is backward: close[0] = current bar, close[1] = previous closed bar.
Only data up to the evaluated bar index is exposed (no lookahead).
"""

from __future__ import annotations

import ast
import datetime as dt
from dataclasses import dataclass
from typing import Any

from .contracts import RuleError

SERIES_NAMES = {"open", "high", "low", "close", "volume", "hour", "weekday"}
FUNCTIONS = {"sma", "ema", "atr", "highest", "lowest", "abs", "min", "max", "round"}
BIN_OPS = {
    ast.Add: lambda a, b: a + b,
    ast.Sub: lambda a, b: a - b,
    ast.Mult: lambda a, b: a * b,
    ast.Div: lambda a, b: a / b,
    ast.Mod: lambda a, b: a % b,
}
CMP_OPS = {
    ast.Gt: lambda a, b: a > b,
    ast.GtE: lambda a, b: a >= b,
    ast.Lt: lambda a, b: a < b,
    ast.LtE: lambda a, b: a <= b,
    ast.Eq: lambda a, b: a == b,
    ast.NotEq: lambda a, b: a != b,
}


class Series:
    """Causal values ending at the current bar index."""

    def __init__(self, values: list[float | None], index: int):
        self.values = values
        self.index = index

    def current(self) -> float | None:
        return self.value_at(0)

    def value_at(self, offset: int = 0) -> float | None:
        pos = self.index - offset
        if pos < 0 or pos >= len(self.values):
            return None
        return self.values[pos]


def _numeric(value: Any) -> float | None:
    if isinstance(value, Series):
        return value.current()
    if value is None or isinstance(value, bool):
        return None if value is None else float(value)
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _truthy(value: Any) -> bool:
    if value is None:
        return False
    return bool(_numeric(value) if isinstance(value, (Series, int, float)) else value)


def _validate_node(node: ast.AST) -> None:
    if isinstance(node, ast.Expression):
        _validate_node(node.body)
    elif isinstance(node, ast.BoolOp):
        if not isinstance(node.op, (ast.And, ast.Or)):
            raise RuleError("Operador lógico não permitido.")
        for value in node.values:
            _validate_node(value)
    elif isinstance(node, ast.UnaryOp):
        if not isinstance(node.op, (ast.Not, ast.USub, ast.UAdd)):
            raise RuleError("Operador unário não permitido.")
        _validate_node(node.operand)
    elif isinstance(node, ast.BinOp):
        if type(node.op) not in BIN_OPS:
            raise RuleError("Operador aritmético não permitido.")
        _validate_node(node.left)
        _validate_node(node.right)
    elif isinstance(node, ast.Compare):
        for op in node.ops:
            if type(op) not in CMP_OPS:
                raise RuleError("Comparador não permitido.")
        _validate_node(node.left)
        for comparator in node.comparators:
            _validate_node(comparator)
    elif isinstance(node, ast.Call):
        if not isinstance(node.func, ast.Name) or node.func.id not in FUNCTIONS:
            raise RuleError("Função não permitida na condição.")
        if node.keywords:
            raise RuleError("Argumentos nomeados não são permitidos.")
        for arg in node.args:
            _validate_node(arg)
    elif isinstance(node, ast.Subscript):
        _validate_node(node.value)
        slice_node = node.slice
        if not isinstance(slice_node, ast.Constant) or not isinstance(slice_node.value, int) or slice_node.value < 0:
            raise RuleError("Índice de série deve ser inteiro >= 0 (0 = barra atual, 1 = anterior).")
    elif isinstance(node, ast.Name):
        if node.id not in SERIES_NAMES and node.id not in {"True", "False"}:
            raise RuleError(f"Identificador não permitido: {node.id}")
    elif isinstance(node, ast.Constant):
        if not isinstance(node.value, (int, float, bool)) and node.value is not None:
            raise RuleError("Constante não suportada na condição.")
    else:
        raise RuleError(f"Expressão não suportada: {type(node).__name__}")


def compile_condition(expression: str) -> ast.Expression:
    text = str(expression or "").strip()
    if not text:
        raise RuleError("Condição vazia.")
    try:
        tree = ast.parse(text, mode="eval")
    except SyntaxError as error:
        raise RuleError(f"Condição inválida '{text}': {error.msg}") from error
    _validate_node(tree)
    return tree


def _series_from_bars(bars: list[dict[str, Any]], current_index: int, field: str) -> Series:
    values: list[float | None] = []
    for index in range(current_index + 1):
        bar = bars[index]
        if field in ("hour", "weekday"):
            timestamp = int(bar["time"])
            moment = dt.datetime.fromtimestamp(timestamp, tz=dt.timezone.utc)
            values.append(float(moment.hour if field == "hour" else moment.weekday()))
        else:
            raw = bar.get(field)
            values.append(float(raw) if isinstance(raw, (int, float)) and not isinstance(raw, bool) else None)
    return Series(values, current_index)


def _rolling(source: Series, period: int, mode: str) -> Series:
    if period < 1:
        raise RuleError("Período do indicador deve ser >= 1.")
    values: list[float | None] = []
    for index, value in enumerate(source.values):
        if index + 1 < period:
            values.append(None)
            continue
        window = source.values[index - period + 1 : index + 1]
        if any(item is None for item in window):
            values.append(None)
            continue
        if mode == "sma":
            values.append(sum(window) / period)
        elif mode == "highest":
            values.append(max(window))
        else:
            values.append(min(window))
    return Series(values, source.index)


def _ema(source: Series, period: int) -> Series:
    if period < 1:
        raise RuleError("Período do EMA deve ser >= 1.")
    values: list[float | None] = []
    alpha = 2.0 / (period + 1.0)
    previous: float | None = None
    for index, value in enumerate(source.values):
        if index + 1 < period:
            values.append(None)
            continue
        if previous is None:
            window = source.values[index - period + 1 : index + 1]
            previous = None if any(item is None for item in window) else sum(window) / period
        elif value is not None:
            previous = alpha * value + (1 - alpha) * previous
        values.append(previous)
    return Series(values, source.index)


def _atr(bars: list[dict[str, Any]], period: int, index: int) -> Series:
    if period < 1:
        raise RuleError("Período do ATR deve ser >= 1.")
    ranges: list[float | None] = []
    for i in range(index + 1):
        high, low = float(bars[i]["high"]), float(bars[i]["low"])
        if i == 0:
            ranges.append(high - low)
        else:
            prev_close = float(bars[i - 1]["close"])
            ranges.append(max(high - low, abs(high - prev_close), abs(low - prev_close)))
    values: list[float | None] = []
    for i in range(index + 1):
        if i + 1 < period:
            values.append(None)
        else:
            window = ranges[i - period + 1 : i + 1]
            values.append(sum(window) / period if all(item is not None for item in window) else None)
    return Series(values, index)


@dataclass
class Evaluator:
    bars: list[dict[str, Any]]
    index: int

    def series(self, name: str) -> Series:
        return _series_from_bars(self.bars, self.index, name)

    def call(self, name: str, args: list[Any]) -> Any:
        if name == "atr":
            if len(args) != 1:
                raise RuleError("atr(period) espera 1 argumento.")
            period = int(_numeric(args[0]) or 0)
            return _atr(self.bars, period, self.index)
        if name in ("sma", "highest", "lowest"):
            if len(args) != 2 or not isinstance(args[0], Series):
                raise RuleError(f"{name}(series, period) espera série e período.")
            period = int(_numeric(args[1]) or 0)
            mode = "min" if name == "lowest" else name
            return _rolling(args[0], period, mode)
        if name == "ema":
            if len(args) != 2 or not isinstance(args[0], Series):
                raise RuleError("ema(series, period) espera série e período.")
            return _ema(args[0], int(_numeric(args[1]) or 0))
        if name in ("abs", "min", "max", "round"):
            nums = [_numeric(item) for item in args]
            if any(item is None for item in nums):
                return None
            if name == "abs":
                return abs(nums[0])
            if name == "round":
                digits = int(nums[1]) if len(nums) > 1 else 0
                return round(nums[0], digits)
            if not nums:
                raise RuleError(f"{name} precisa de argumentos.")
            return min(nums) if name == "min" else max(nums)
        raise RuleError(f"Função desconhecida: {name}")

    def evaluate(self, node: ast.AST) -> Any:
        if isinstance(node, ast.Expression):
            return self.evaluate(node.body)
        if isinstance(node, ast.Constant):
            return node.value
        if isinstance(node, ast.Name):
            if node.id == "True":
                return True
            if node.id == "False":
                return False
            return self.series(node.id)
        if isinstance(node, ast.Subscript):
            series = self.evaluate(node.value)
            if not isinstance(series, Series):
                raise RuleError("Índice só pode ser aplicado a série.")
            offset = int(node.slice.value)
            return series.value_at(offset)
        if isinstance(node, ast.Call):
            args = [self.evaluate(arg) for arg in node.args]
            return self.call(node.func.id, args)
        if isinstance(node, ast.BoolOp):
            values = [self.evaluate(value) for value in node.values]
            booleans = [_truthy(value) for value in values]
            return all(booleans) if isinstance(node.op, ast.And) else any(booleans)
        if isinstance(node, ast.UnaryOp):
            operand = self.evaluate(node.operand)
            if isinstance(node.op, ast.Not):
                return not _truthy(operand)
            number = _numeric(operand)
            if number is None:
                return None
            return -number if isinstance(node.op, ast.USub) else +number
        if isinstance(node, ast.BinOp):
            left, right = _numeric(self.evaluate(node.left)), _numeric(self.evaluate(node.right))
            if left is None or right is None:
                return None
            if isinstance(node.op, ast.Div) and right == 0:
                return None
            return BIN_OPS[type(node.op)](left, right)
        if isinstance(node, ast.Compare):
            left = _numeric(self.evaluate(node.left))
            if left is None:
                return False
            for op, comparator in zip(node.ops, node.comparators):
                right = _numeric(self.evaluate(comparator))
                if right is None or not CMP_OPS[type(op)](left, right):
                    return False
                left = right
            return True
        raise RuleError(f"Nó não suportado: {type(node).__name__}")


def evaluate_conditions(conditions: list[str], bars: list[dict[str, Any]], index: int) -> bool:
    """Evaluate every condition at ``index`` using ONLY bars[0..index]."""
    if not conditions:
        return False
    evaluator = Evaluator(bars[: index + 1], len(bars[: index + 1]) - 1)
    for condition in conditions:
        tree = compile_condition(condition)
        try:
            if not _truthy(evaluator.evaluate(tree)):
                return False
        except (ZeroDivisionError, TypeError, ValueError, RuleError):
            return False
    return True


def latest_series_value(expression: str, bars: list[dict[str, Any]], index: int) -> float | None:
    """Helper used by backtest for ATR/structure references on data up to index."""
    tree = compile_condition(expression)
    evaluator = Evaluator(bars[: index + 1], index)
    value = evaluator.evaluate(tree)
    if isinstance(value, Series):
        return value.current()
    return _numeric(value)
