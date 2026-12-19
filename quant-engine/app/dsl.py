"""Declarative strategy spec. There is no eval, exec, or dynamic import."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .data import Bar
from .indicators import (
    atr,
    bollinger,
    ema,
    last_valid,
    macd,
    momentum,
    rsi,
    sma,
    volume_analysis,
    vwap,
    rolling_volatility,
)


FORBIDDEN = ("eval", "exec", "import", "lambda", "__")
MAX_DEPTH = 6
MAX_NODES = 40


class IndicatorSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,31}$")
    type: str
    period: int | None = Field(default=None, ge=1, le=400)
    fast: int | None = Field(default=None, ge=1, le=200)
    slow: int | None = Field(default=None, ge=2, le=400)
    signal: int | None = Field(default=None, ge=1, le=200)
    mult: float | None = Field(default=None, gt=0, le=10)
    source: str = "close"
    output: str | None = None


class CustomSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=80)
    symbol: str
    timeframe: str = "1d"
    indicators: list[IndicatorSpec] = Field(default_factory=list, max_length=12)
    entry: dict
    exit: dict
    target_weight: float = Field(default=0.5, gt=0, le=1)
    risk: dict = Field(default_factory=dict)


ALLOWED_TYPES = {
    "rsi",
    "macd",
    "ema",
    "sma",
    "bollinger",
    "atr",
    "vwap",
    "momentum",
    "volatility",
    "volume",
    "close",
}
ALLOWED_OPS = {"gt", "lt", "gte", "lte", "eq", "cross_above", "cross_below"}


def validate_spec(raw: dict) -> tuple[CustomSpec | None, list[str]]:
    blob = str(raw).lower()
    errors = []
    for word in ("eval(", "exec(", "__import__"):
        if word in blob:
            errors.append(f"forbidden expression: {word}")
    try:
        spec = CustomSpec.model_validate(raw)
    except ValidationError as exc:
        return None, errors + [err["msg"] for err in exc.errors()]
    for indicator in spec.indicators:
        if indicator.type not in ALLOWED_TYPES:
            errors.append(f"unknown indicator {indicator.type}")
    errors.extend(_walk_errors(spec.entry, depth=1))
    errors.extend(_walk_errors(spec.exit, depth=1))
    if errors:
        return None, errors
    return spec, []


def _walk_errors(node: Any, depth: int) -> list[str]:
    if depth > MAX_DEPTH:
        return ["condition tree is too deep"]
    if not isinstance(node, dict):
        return ["condition must be an object"]
    keys = set(node)
    if keys <= {"all"} or keys == {"all"}:
        children = node.get("all")
        if not isinstance(children, list) or not children:
            return ["all requires a non-empty list"]
        if len(children) > MAX_NODES:
            return ["too many conditions"]
        errors: list[str] = []
        for child in children:
            errors.extend(_walk_errors(child, depth + 1))
        return errors
    if keys == {"any"}:
        children = node.get("any")
        if not isinstance(children, list) or not children:
            return ["any requires a non-empty list"]
        errors = []
        for child in children:
            errors.extend(_walk_errors(child, depth + 1))
        return errors
    if keys == {"not"}:
        return _walk_errors(node["not"], depth + 1)
    if keys <= {"left", "op", "right"} and "left" in keys and "op" in keys and "right" in keys:
        if node["op"] not in ALLOWED_OPS:
            return [f"operator {node['op']} is not allowed"]
        if not isinstance(node["left"], str):
            return ["left side must be an indicator id"]
        if not isinstance(node["right"], (int, float, str)):
            return ["right side must be a number or indicator id"]
        return []
    return ["condition must be all, any, not, or a comparison"]


def compute_indicators(bars: list[Bar], specs: list[IndicatorSpec]) -> dict[str, list[float | None]]:
    closes = [bar.close for bar in bars]
    highs = [bar.high for bar in bars]
    lows = [bar.low for bar in bars]
    volumes = [bar.volume for bar in bars]
    out: dict[str, list[float | None]] = {}
    for spec in specs:
        out[spec.id] = _one(spec, closes, highs, lows, volumes)
    return out


def _one(
    spec: IndicatorSpec,
    closes: list[float],
    highs: list[float],
    lows: list[float],
    volumes: list[float],
) -> list[float | None]:
    period = spec.period or _default_period(spec.type)
    if spec.type == "rsi":
        return rsi(closes, period)
    if spec.type == "ema":
        return ema(closes, period)
    if spec.type == "sma":
        return sma(closes, period)
    if spec.type == "momentum":
        return momentum(closes, period)
    if spec.type == "volatility":
        return rolling_volatility(closes, max(period, 2))
    if spec.type == "atr":
        return atr(highs, lows, closes, period)
    if spec.type == "vwap":
        return vwap(highs, lows, closes, volumes)
    if spec.type == "volume":
        return volume_analysis(volumes, period)["relative"]
    if spec.type == "close":
        return list(closes)
    if spec.type == "macd":
        result = macd(closes, spec.fast or 12, spec.slow or 26, spec.signal or 9)
        output = spec.output or "line"
        return result.get(output, result["line"])
    if spec.type == "bollinger":
        result = bollinger(closes, period, spec.mult or 2.0)
        output = spec.output or "mid"
        return result.get(output, result["mid"])
    raise ValueError(spec.type)


def _default_period(kind: str) -> int:
    return {
        "rsi": 14,
        "ema": 20,
        "sma": 20,
        "momentum": 10,
        "volatility": 20,
        "atr": 14,
        "volume": 20,
        "bollinger": 20,
        "close": 1,
        "vwap": 1,
        "macd": 26,
    }.get(kind, 14)


def evaluate_condition(
    node: dict,
    current: dict[str, float | None],
    previous: dict[str, float | None],
) -> bool:
    if "all" in node:
        return all(evaluate_condition(child, current, previous) for child in node["all"])
    if "any" in node:
        return any(evaluate_condition(child, current, previous) for child in node["any"])
    if "not" in node:
        return not evaluate_condition(node["not"], current, previous)
    left_now = current.get(node["left"])
    right_now = _resolve(node["right"], current)
    if node["op"] in {"cross_above", "cross_below"}:
        left_prev = previous.get(node["left"])
        right_prev = _resolve(node["right"], previous)
        if None in (left_now, right_now, left_prev, right_prev):
            return False
        assert left_now is not None and right_now is not None and left_prev is not None and right_prev is not None
        if node["op"] == "cross_above":
            return left_prev <= right_prev and left_now > right_now
        return left_prev >= right_prev and left_now < right_now
    if left_now is None or right_now is None:
        return False
    return _compare(node["op"], left_now, right_now)


def _resolve(value: int | float | str, ctx: dict[str, float | None]) -> float | None:
    if isinstance(value, str):
        return ctx.get(value)
    return float(value)


def _compare(op: str, left: float, right: float) -> bool:
    if op == "gt":
        return left > right
    if op == "lt":
        return left < right
    if op == "gte":
        return left >= right
    if op == "lte":
        return left <= right
    if op == "eq":
        return abs(left - right) <= 1e-9
    return False


def latest_map(series: dict[str, list[float | None]]) -> dict[str, float | None]:
    return {key: last_valid(values) for key, values in series.items()}


def map_at(series: dict[str, list[float | None]], index: int) -> dict[str, float | None]:
    out: dict[str, float | None] = {}
    for key, values in series.items():
        out[key] = values[index] if 0 <= index < len(values) else None
    return out
