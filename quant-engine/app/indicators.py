"""Technical indicators and portfolio statistics.

Every function is a pure transformation of the arrays it is given. Callers
that need anti-lookahead behavior must pass only bars that were already
closed at the decision timestamp.
"""

from __future__ import annotations

import math
from typing import Sequence


Number = float | None


def sma(values: Sequence[float], period: int) -> list[Number]:
    if period < 1:
        raise ValueError("period must be >= 1")
    out: list[Number] = [None] * len(values)
    window = 0.0
    for i, value in enumerate(values):
        window += value
        if i >= period:
            window -= values[i - period]
        if i >= period - 1:
            out[i] = window / period
    return out


def ema(values: Sequence[float], period: int) -> list[Number]:
    if period < 1:
        raise ValueError("period must be >= 1")
    out: list[Number] = [None] * len(values)
    if len(values) < period:
        return out
    k = 2.0 / (period + 1.0)
    prev = sum(values[:period]) / period
    out[period - 1] = prev
    for i in range(period, len(values)):
        prev = values[i] * k + prev * (1.0 - k)
        out[i] = prev
    return out


def rsi(values: Sequence[float], period: int = 14) -> list[Number]:
    """Wilder RSI. The first value sits at index `period`."""
    if period < 1:
        raise ValueError("period must be >= 1")
    out: list[Number] = [None] * len(values)
    if len(values) <= period:
        return out
    gain = 0.0
    loss = 0.0
    for i in range(1, period + 1):
        change = values[i] - values[i - 1]
        gain += max(change, 0.0)
        loss += max(-change, 0.0)
    avg_gain = gain / period
    avg_loss = loss / period
    out[period] = _rsi_from_averages(avg_gain, avg_loss)
    for i in range(period + 1, len(values)):
        change = values[i] - values[i - 1]
        avg_gain = (avg_gain * (period - 1) + max(change, 0.0)) / period
        avg_loss = (avg_loss * (period - 1) + max(-change, 0.0)) / period
        out[i] = _rsi_from_averages(avg_gain, avg_loss)
    return out


def _rsi_from_averages(avg_gain: float, avg_loss: float) -> float:
    if avg_loss == 0:
        return 100.0 if avg_gain > 0 else 50.0
    rs = avg_gain / avg_loss
    return 100.0 - (100.0 / (1.0 + rs))


def macd(
    values: Sequence[float], fast: int = 12, slow: int = 26, signal: int = 9
) -> dict[str, list[Number]]:
    if fast >= slow:
        raise ValueError("macd fast period must be shorter than slow period")
    fast_ema = ema(values, fast)
    slow_ema = ema(values, slow)
    line: list[Number] = [None] * len(values)
    for i in range(len(values)):
        if fast_ema[i] is None or slow_ema[i] is None:
            continue
        line[i] = float(fast_ema[i]) - float(slow_ema[i])
    first = next((i for i, value in enumerate(line) if value is not None), None)
    signal_line: list[Number] = [None] * len(values)
    histogram: list[Number] = [None] * len(values)
    if first is not None:
        seq = [float(line[i]) for i in range(first, len(values))]
        sig = ema(seq, signal)
        for offset, value in enumerate(sig):
            idx = first + offset
            signal_line[idx] = value
            if value is not None and line[idx] is not None:
                histogram[idx] = float(line[idx]) - float(value)
    return {"line": line, "signal": signal_line, "histogram": histogram}


def bollinger(
    values: Sequence[float], period: int = 20, mult: float = 2.0
) -> dict[str, list[Number]]:
    mid = sma(values, period)
    upper: list[Number] = [None] * len(values)
    lower: list[Number] = [None] * len(values)
    bandwidth: list[Number] = [None] * len(values)
    for i in range(period - 1, len(values)):
        window = list(values[i - period + 1 : i + 1])
        center = mid[i]
        if center is None:
            continue
        dev = _pstdev(window)
        upper[i] = center + mult * dev
        lower[i] = center - mult * dev
        if center != 0:
            bandwidth[i] = (float(upper[i]) - float(lower[i])) / abs(center)
    return {"mid": mid, "upper": upper, "lower": lower, "bandwidth": bandwidth}


def _pstdev(values: Sequence[float]) -> float:
    if not values:
        return 0.0
    mean = sum(values) / len(values)
    var = sum((value - mean) ** 2 for value in values) / len(values)
    return math.sqrt(var)


def atr(
    high: Sequence[float], low: Sequence[float], close: Sequence[float], period: int = 14
) -> list[Number]:
    if not (len(high) == len(low) == len(close)):
        raise ValueError("atr inputs must be the same length")
    n = len(close)
    out: list[Number] = [None] * n
    if n == 0 or period < 1:
        return out
    true_ranges: list[float] = []
    for i in range(n):
        if i == 0:
            true_ranges.append(high[i] - low[i])
        else:
            true_ranges.append(
                max(
                    high[i] - low[i],
                    abs(high[i] - close[i - 1]),
                    abs(low[i] - close[i - 1]),
                )
            )
    if n < period:
        return out
    prev = sum(true_ranges[:period]) / period
    out[period - 1] = prev
    for i in range(period, n):
        prev = (prev * (period - 1) + true_ranges[i]) / period
        out[i] = prev
    return out


def vwap(
    high: Sequence[float],
    low: Sequence[float],
    close: Sequence[float],
    volume: Sequence[float],
) -> list[Number]:
    if not (len(high) == len(low) == len(close) == len(volume)):
        raise ValueError("vwap inputs must be the same length")
    cumulative_pv = 0.0
    cumulative_volume = 0.0
    out: list[Number] = []
    for i in range(len(close)):
        typical = (high[i] + low[i] + close[i]) / 3.0
        cumulative_pv += typical * max(volume[i], 0.0)
        cumulative_volume += max(volume[i], 0.0)
        out.append(cumulative_pv / cumulative_volume if cumulative_volume > 0 else None)
    return out


def momentum(values: Sequence[float], period: int = 10) -> list[Number]:
    """Rate of change: close / close[n] - 1."""
    if period < 1:
        raise ValueError("period must be >= 1")
    out: list[Number] = [None] * len(values)
    for i in range(period, len(values)):
        base = values[i - period]
        if base == 0:
            continue
        out[i] = values[i] / base - 1.0
    return out


def rolling_volatility(values: Sequence[float], period: int = 20) -> list[Number]:
    """Sample standard deviation of simple returns over `period` returns."""
    if period < 2:
        raise ValueError("volatility period must be >= 2")
    out: list[Number] = [None] * len(values)
    for i in range(period, len(values)):
        returns = []
        ok = True
        for j in range(i - period + 1, i + 1):
            base = values[j - 1]
            if base == 0:
                ok = False
                break
            returns.append(values[j] / base - 1.0)
        if ok and len(returns) >= 2:
            out[i] = _sample_std(returns)
    return out


def _sample_std(values: Sequence[float]) -> float:
    mean = sum(values) / len(values)
    var = sum((value - mean) ** 2 for value in values) / (len(values) - 1)
    return math.sqrt(var)


def volume_analysis(volume: Sequence[float], period: int = 20) -> dict[str, list[Number]]:
    average = sma(volume, period)
    relative: list[Number] = []
    for i, qty in enumerate(volume):
        base = average[i]
        if base is None or base == 0:
            relative.append(None)
        else:
            relative.append(qty / base)
    return {"sma": average, "relative": relative}


def rolling_correlation(left: Sequence[float], right: Sequence[float], period: int) -> list[Number]:
    if len(left) != len(right):
        raise ValueError("correlation inputs must be the same length")
    if period < 2:
        raise ValueError("correlation period must be >= 2")
    out: list[Number] = [None] * len(left)
    for i in range(period, len(left)):
        ra: list[float] = []
        rb: list[float] = []
        ok = True
        for j in range(i - period + 1, i + 1):
            if left[j - 1] == 0 or right[j - 1] == 0:
                ok = False
                break
            ra.append(left[j] / left[j - 1] - 1.0)
            rb.append(right[j] / right[j - 1] - 1.0)
        out[i] = pearson(ra, rb) if ok else None
    return out


def pearson(left: Sequence[float], right: Sequence[float]) -> Number:
    n = len(left)
    if n != len(right) or n < 2:
        return None
    mean_l = sum(left) / n
    mean_r = sum(right) / n
    num = sum((a - mean_l) * (b - mean_r) for a, b in zip(left, right))
    den_l = math.sqrt(sum((a - mean_l) ** 2 for a in left))
    den_r = math.sqrt(sum((b - mean_r) ** 2 for b in right))
    if den_l == 0 or den_r == 0:
        return None
    return num / (den_l * den_r)


def sharpe_ratio(
    returns: Sequence[float], periods_per_year: int = 252, rf_per_period: float = 0.0
) -> Number:
    if len(returns) < 2:
        return None
    excess = [value - rf_per_period for value in returns]
    mean = sum(excess) / len(excess)
    std = _sample_std(excess)
    if std == 0:
        return 0.0
    return (mean / std) * math.sqrt(periods_per_year)


def max_drawdown(equity: Sequence[float]) -> Number:
    if not equity:
        return None
    peak = equity[0]
    worst = 0.0
    for value in equity:
        if value > peak:
            peak = value
        if peak > 0:
            worst = max(worst, (peak - value) / peak)
    return worst


def profit_factor(pnls: Sequence[float]) -> Number:
    gains = sum(value for value in pnls if value > 0)
    losses = -sum(value for value in pnls if value < 0)
    if losses == 0:
        return None
    return gains / losses


def equity_returns(equity: Sequence[float]) -> list[float]:
    out: list[float] = []
    for i in range(1, len(equity)):
        prev = equity[i - 1]
        if prev == 0:
            continue
        out.append(equity[i] / prev - 1.0)
    return out


def target_quantities(
    equity: float, weights: dict[str, float], prices: dict[str, float]
) -> dict[str, float]:
    """Convert portfolio weights into unit quantities at the given prices."""
    if equity < 0:
        raise ValueError("equity must be non-negative")
    quantities: dict[str, float] = {}
    for symbol, weight in weights.items():
        price = prices.get(symbol)
        if price is None or price <= 0:
            raise ValueError(f"missing price for {symbol}")
        quantities[symbol] = equity * weight / price
    return quantities


def last_valid(series: Sequence[Number]) -> Number:
    for value in reversed(series):
        if value is not None:
            return value
    return None
