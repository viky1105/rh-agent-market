"""Built-in strategy templates.

Decisions read the history they are given and never look at a later bar.
The engine fills those decisions on the next bar's open.
"""

from __future__ import annotations

from .backtest import Decision, Strategy
from .data import Bar
from .dsl import (
    CustomSpec,
    IndicatorSpec,
    compute_indicators,
    evaluate_condition,
    map_at,
)
from .indicators import atr, bollinger, ema, last_valid, momentum, rolling_correlation, rsi


def _closes(bars: list[Bar]) -> list[float]:
    return [bar.close for bar in bars]


def _highs(bars: list[Bar]) -> list[float]:
    return [bar.high for bar in bars]


def _lows(bars: list[Bar]) -> list[float]:
    return [bar.low for bar in bars]


class MomentumStrategy(Strategy):
    template = "momentum"
    category = "Momentum"

    def __init__(self, symbols: list[str], fast: int = 12, slow: int = 26, roc_period: int = 20, target_weight: float = 0.95, **risk):
        self.symbols = symbols
        self.fast = fast
        self.slow = slow
        self.roc_period = roc_period
        self.target_weight = target_weight
        self._apply_risk(risk)

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        symbol = self.symbols[0]
        closes = _closes(history[symbol])
        fast = ema(closes, self.fast)
        slow = ema(closes, self.slow)
        roc = momentum(closes, self.roc_period)
        fast_now, slow_now, roc_now = last_valid(fast), last_valid(slow), last_valid(roc)
        indicators = {"ema_fast": fast_now, "ema_slow": slow_now, "roc": roc_now}
        if fast_now is None or slow_now is None or roc_now is None:
            return Decision(None, "warmup", indicators)
        if fast_now > slow_now and roc_now > 0:
            return Decision({symbol: self.target_weight}, "EMA fast is above EMA slow and momentum is positive", indicators)
        return Decision({symbol: 0.0}, "Momentum filter is off", indicators)

    def _apply_risk(self, risk: dict) -> None:
        _assign_risk(self, risk)


class MeanReversionStrategy(Strategy):
    template = "mean_reversion"
    category = "Mean Reversion"

    def __init__(self, symbols: list[str], period: int = 14, entry: float = 30, exit: float = 60, target_weight: float = 0.9, **risk):
        self.symbols = symbols
        self.period = period
        self.entry = entry
        self.exit_level = exit
        self.target_weight = target_weight
        _assign_risk(self, risk)

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        symbol = self.symbols[0]
        values = rsi(_closes(history[symbol]), self.period)
        current = last_valid(values)
        indicators = {"rsi": current}
        if current is None:
            return Decision(None, "warmup", indicators)
        if current < self.entry:
            return Decision({symbol: self.target_weight}, f"RSI {current:.1f} is below {self.entry}", indicators)
        if current > self.exit_level:
            return Decision({symbol: 0.0}, f"RSI {current:.1f} is above {self.exit_level}", indicators)
        return Decision(None, "RSI is neutral; hold", indicators)


class PortfolioRebalanceStrategy(Strategy):
    template = "portfolio_rebalancing"
    category = "Portfolio Rebalancing"

    def __init__(self, symbols: list[str], weights: dict[str, float] | None = None, **risk):
        self.symbols = symbols
        if weights is None:
            share = 1.0 / len(symbols) if symbols else 0
            weights = {symbol: share for symbol in symbols}
        total = sum(weights.values()) or 1.0
        self.targets = {symbol: weights.get(symbol, 0.0) / total for symbol in symbols}
        _assign_risk(self, risk)

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        if any(len(history[symbol]) < 2 for symbol in self.symbols):
            return Decision(None, "warmup", {})
        return Decision(dict(self.targets), "Threshold rebalance toward target weights", {"targets": None})


class CorrelationHedgingStrategy(Strategy):
    template = "correlation_hedging"
    category = "Correlation Trading"

    def __init__(
        self,
        symbols: list[str],
        lookback: int = 30,
        z_entry: float = 1.5,
        hedge_drawdown: float = -0.08,
        **risk,
    ):
        self.symbols = symbols
        self.lookback = lookback
        self.z_entry = z_entry
        self.hedge_drawdown = hedge_drawdown
        _assign_risk(self, risk)

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        asset = self.symbols[0]
        hedge = self.symbols[1]
        closes_a = _closes(history[asset])
        closes_h = _closes(history[hedge])
        if len(closes_a) < self.lookback + 2 or len(closes_h) < self.lookback + 2:
            return Decision(None, "warmup", {})
        corr_series = rolling_correlation(closes_a, closes_h, self.lookback)
        corr = last_valid(corr_series)
        roc_a = last_valid(momentum(closes_a, min(20, self.lookback)))
        roc_h = last_valid(momentum(closes_h, min(20, self.lookback)))
        ratio = [a / h for a, h in zip(closes_a, closes_h) if h]
        window = ratio[-self.lookback :]
        mean = sum(window) / len(window)
        var = sum((value - mean) ** 2 for value in window) / len(window)
        std = var ** 0.5
        z = 0.0 if std == 0 else (window[-1] - mean) / std
        indicators = {"correlation": corr, "zscore": z, "roc_asset": roc_a, "roc_hedge": roc_h}
        weights = {symbol: 0.0 for symbol in self.symbols}
        # Defensive hedge: both assets falling together, or the traded asset is in a drawdown.
        if corr is not None and corr >= 0.7 and roc_a is not None and roc_h is not None and roc_a < 0 and roc_h < 0:
            weights[asset] = 0.15
            weights[hedge] = 0.15
            reason = "Correlation is high and both assets are falling; cut gross exposure"
        elif roc_a is not None and roc_a <= self.hedge_drawdown:
            weights[asset] = 0.2
            weights[hedge] = 0.2
            reason = "Asset drawdown triggered a hedge into cash"
        elif z >= self.z_entry:
            weights[asset] = 0.3
            weights[hedge] = 0.7
            reason = "Asset is rich versus the hedge; tilt toward the hedge"
        elif z <= -self.z_entry:
            weights[asset] = 0.7
            weights[hedge] = 0.3
            reason = "Asset is cheap versus the hedge; tilt toward the asset"
        else:
            weights[asset] = 0.6
            weights[hedge] = 0.4
            reason = "Hold the strategic correlation mix"
        perp = next((symbol for symbol in self.symbols if symbol.endswith("-PERP")), None)
        if perp and roc_a is not None and roc_a <= self.hedge_drawdown and self.allow_short:
            weights[perp] = -0.3
            reason = "Drawdown hedge: short the perp overlay while cutting spot risk"
        return Decision(weights, reason, indicators)


class TrendFollowingStrategy(Strategy):
    template = "trend_following"
    category = "Trend Following"

    def __init__(self, symbols: list[str], fast: int = 20, slow: int = 50, atr_period: int = 14, atr_mult: float = 3.0, target_weight: float = 0.95, **risk):
        self.symbols = symbols
        self.fast = fast
        self.slow = slow
        self.atr_period = atr_period
        self.atr_mult = atr_mult
        self.target_weight = target_weight
        _assign_risk(self, risk)

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        symbol = self.symbols[0]
        bars = history[symbol]
        closes = _closes(bars)
        fast = ema(closes, self.fast)
        slow = ema(closes, self.slow)
        atrs = atr(_highs(bars), _lows(bars), closes, self.atr_period)
        fast_now, slow_now, atr_now = last_valid(fast), last_valid(slow), last_valid(atrs)
        indicators = {"ema_fast": fast_now, "ema_slow": slow_now, "atr": atr_now}
        if fast_now is None or slow_now is None or atr_now is None:
            return Decision(None, "warmup", indicators)
        if fast_now <= slow_now:
            return Decision({symbol: 0.0}, "Fast EMA is below slow EMA", indicators)
        # Trail from the most recent bullish crossover visible in history.
        start = 0
        for i in range(len(closes) - 1, -1, -1):
            if fast[i] is None or slow[i] is None:
                break
            if float(fast[i]) <= float(slow[i]):
                start = i + 1
                break
        peak = max(closes[start:])
        stop = peak - self.atr_mult * float(atr_now)
        if closes[-1] < stop:
            return Decision({symbol: 0.0}, "ATR trailing stop is broken", indicators)
        return Decision({symbol: self.target_weight}, "Uptrend is intact above the ATR trail", indicators)


class VolatilityBreakoutStrategy(Strategy):
    template = "volatility_breakout"
    category = "Volatility Strategies"

    def __init__(self, symbols: list[str], period: int = 20, mult: float = 2.0, target_weight: float = 0.8, **risk):
        self.symbols = symbols
        self.period = period
        self.mult = mult
        self.target_weight = target_weight
        _assign_risk(self, risk)

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        symbol = self.symbols[0]
        closes = _closes(history[symbol])
        bands = bollinger(closes, self.period, self.mult)
        width = [value for value in bands["bandwidth"] if value is not None]
        if len(width) < 10 or bands["upper"][-1] is None or bands["mid"][-1] is None:
            return Decision(None, "warmup", {})
        median = sorted(width[-50:])[len(width[-50:]) // 2]
        upper = float(bands["upper"][-1])
        mid = float(bands["mid"][-1])
        last_width = float(bands["bandwidth"][-1])
        indicators = {"bandwidth": last_width, "median_bandwidth": median, "upper": upper, "mid": mid}
        if last_width < median and closes[-1] > upper:
            return Decision({symbol: self.target_weight}, "Compressed band broke to the upside", indicators)
        if closes[-1] < mid:
            return Decision({symbol: 0.0}, "Price fell back through the band midline", indicators)
        return Decision(None, "No volatility trigger", indicators)


class BasisArbitrageStrategy(Strategy):
    template = "basis_arbitrage"
    category = "Arbitrage"

    def __init__(self, symbols: list[str], entry: float = 0.003, exit: float = 0.0005, weight: float = 0.4, **risk):
        self.symbols = symbols
        self.entry = entry
        self.exit_basis = exit
        self.weight = weight
        _assign_risk(self, risk)
        self.allow_short = True

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        spot = next(symbol for symbol in self.symbols if not symbol.endswith("-PERP"))
        perp = next(symbol for symbol in self.symbols if symbol.endswith("-PERP"))
        if len(history[spot]) < 2 or len(history[perp]) < 2:
            return Decision(None, "warmup", {})
        basis = history[perp][-1].close / history[spot][-1].close - 1.0
        indicators = {"basis": basis}
        if basis >= self.entry:
            return Decision(
                {spot: self.weight, perp: -self.weight},
                f"Perp basis {basis:.2%} is above the entry threshold; long spot and short perp",
                indicators,
            )
        if basis <= self.exit_basis:
            return Decision({spot: 0.0, perp: 0.0}, "Basis has compressed; close the pair", indicators)
        return Decision(None, "Basis is inside the band", indicators)


class LongShortStrategy(Strategy):
    template = "long_short"
    category = "Long/Short"

    def __init__(self, symbols: list[str], fast: int = 12, slow: int = 26, weight: float = 0.8, **risk):
        self.symbols = symbols
        self.fast = fast
        self.slow = slow
        self.weight = weight
        _assign_risk(self, risk)
        self.allow_short = True
        self.max_leverage = max(self.max_leverage, 1.0)

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        symbol = self.symbols[0]
        closes = _closes(history[symbol])
        fast = ema(closes, self.fast)
        slow = ema(closes, self.slow)
        fast_now, slow_now = last_valid(fast), last_valid(slow)
        indicators = {"ema_fast": fast_now, "ema_slow": slow_now}
        if fast_now is None or slow_now is None:
            return Decision(None, "warmup", indicators)
        if fast_now > slow_now:
            return Decision({symbol: self.weight}, "Trend is up; long the perp", indicators)
        if fast_now < slow_now:
            return Decision({symbol: -self.weight}, "Trend is down; short the perp", indicators)
        return Decision(None, "EMAs are equal", indicators)


class DownsideHedgeStrategy(Strategy):
    template = "downside_hedge"
    category = "Hedging"

    def __init__(self, symbols: list[str], core: float = 0.6, hedge: float = 0.4, lookback: int = 20, trigger: float = -0.08, **risk):
        self.symbols = symbols
        self.core = core
        self.hedge = hedge
        self.lookback = lookback
        self.trigger = trigger
        _assign_risk(self, risk)
        self.allow_short = True

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        spot = next(symbol for symbol in self.symbols if not symbol.endswith("-PERP"))
        perp = next((symbol for symbol in self.symbols if symbol.endswith("-PERP")), None)
        closes = _closes(history[spot])
        roc = last_valid(momentum(closes, self.lookback))
        if roc is None:
            return Decision(None, "warmup", {})
        weights = {spot: self.core}
        reason = "Core holding is in place"
        if perp and roc <= self.trigger:
            weights[perp] = -self.hedge
            reason = "Spot drawdown triggered a short perp hedge"
        elif perp:
            weights[perp] = 0.0
            reason = "Hedge is flat; drawdown trigger is not active"
        return Decision(weights, reason, {"roc": roc})


class CustomDslStrategy(Strategy):
    template = "custom"
    category = "Custom Strategies"

    def __init__(self, spec: CustomSpec, risk: dict | None = None):
        self.spec = spec
        self.symbols = [spec.symbol]
        _assign_risk(self, risk or spec.risk or {})

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        bars = history[self.spec.symbol]
        if len(bars) < 3:
            return Decision(None, "warmup", {})
        specs = [IndicatorSpec.model_validate(item.model_dump()) for item in self.spec.indicators]
        series = compute_indicators(bars, specs)
        current = map_at(series, len(bars) - 1)
        previous = map_at(series, len(bars) - 2)
        if any(value is None for value in current.values()):
            # Still allow decisions when every referenced value exists. Missing
            # warmup values make comparisons false inside the evaluator.
            pass
        entered = evaluate_condition(self.spec.entry, current, previous)
        exited = evaluate_condition(self.spec.exit, current, previous)
        indicators = {key: value for key, value in current.items()}
        if exited:
            return Decision({self.spec.symbol: 0.0}, "Exit condition is true", indicators)
        if entered:
            return Decision({self.spec.symbol: self.spec.target_weight}, "Entry condition is true", indicators)
        return Decision(None, "No custom condition is active", indicators)


def _assign_risk(strategy: Strategy, risk: dict) -> None:
    strategy.allow_short = bool(risk.get("allow_short", strategy.allow_short))
    strategy.max_leverage = float(risk.get("max_leverage", strategy.max_leverage))
    strategy.rebalance_band = float(risk.get("rebalance_band", strategy.rebalance_band))
    stop = risk.get("stop_loss_bps")
    take = risk.get("take_profit_bps")
    strategy.stop_loss_bps = float(stop) if stop else None
    strategy.take_profit_bps = float(take) if take else None


BUILDERS = {
    "momentum": MomentumStrategy,
    "mean_reversion": MeanReversionStrategy,
    "portfolio_rebalancing": PortfolioRebalanceStrategy,
    "correlation_hedging": CorrelationHedgingStrategy,
    "trend_following": TrendFollowingStrategy,
    "volatility_breakout": VolatilityBreakoutStrategy,
    "basis_arbitrage": BasisArbitrageStrategy,
    "long_short": LongShortStrategy,
    "downside_hedge": DownsideHedgeStrategy,
}

BUILTIN_TEMPLATES = (
    "momentum",
    "mean_reversion",
    "portfolio_rebalancing",
    "correlation_hedging",
    "trend_following",
)


def build_strategy(payload: dict) -> Strategy:
    template = payload.get("template")
    risk = dict(payload.get("risk") or {})
    params = dict(payload.get("params") or {})
    symbols = list(payload.get("symbols") or [])
    if template == "custom":
        spec, errors = _spec_from_payload(payload)
        if errors or spec is None:
            raise ValueError("; ".join(errors) or "invalid custom spec")
        return CustomDslStrategy(spec, risk)
    if template not in BUILDERS:
        raise KeyError(f"unknown template {template}")
    if template == "portfolio_rebalancing":
        return PortfolioRebalanceStrategy(symbols, params.get("weights"), **risk)
    if template == "correlation_hedging":
        return CorrelationHedgingStrategy(symbols, **params, **risk)
    if template == "basis_arbitrage":
        return BasisArbitrageStrategy(symbols, **params, **risk)
    if template == "downside_hedge":
        return DownsideHedgeStrategy(symbols, **params, **risk)
    if template == "long_short":
        return LongShortStrategy(symbols, **params, **risk)
    if template == "volatility_breakout":
        return VolatilityBreakoutStrategy(symbols, **params, **risk)
    if template == "mean_reversion":
        return MeanReversionStrategy(symbols, **params, **risk)
    if template == "trend_following":
        return TrendFollowingStrategy(symbols, **params, **risk)
    return MomentumStrategy(symbols, **params, **risk)


def _spec_from_payload(payload: dict):
    from .dsl import validate_spec

    raw = payload.get("spec") or {}
    return validate_spec(raw)
