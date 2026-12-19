"""Bar-by-bar simulator.

A decision at bar i is computed from bars[:i] only and filled at bar i's open.
The close of bar i is used afterwards, solely to mark the equity curve.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .data import Bar
from .indicators import equity_returns, max_drawdown, profit_factor, sharpe_ratio


@dataclass
class Lot:
    qty: float
    price: float
    bar_index: int


@dataclass
class Book:
    lots: dict[str, list[Lot]] = field(default_factory=dict)
    realized: float = 0.0
    closed: list[dict] = field(default_factory=list)

    def qty(self, symbol: str) -> float:
        return sum(lot.qty for lot in self.lots.get(symbol, []))

    def avg_price(self, symbol: str) -> float | None:
        lots = self.lots.get(symbol, [])
        quantity = sum(lot.qty for lot in lots)
        if abs(quantity) < 1e-12:
            return None
        return sum(lot.qty * lot.price for lot in lots) / quantity

    def apply(self, symbol: str, delta: float, price: float, bar_index: int) -> float:
        lots = self.lots.setdefault(symbol, [])
        remaining = delta
        realized = 0.0

        def sign(value: float) -> int:
            if value > 1e-12:
                return 1
            if value < -1e-12:
                return -1
            return 0

        while abs(remaining) > 1e-10 and lots and sign(lots[0].qty) == -sign(remaining):
            lot = lots[0]
            can = min(abs(lot.qty), abs(remaining))
            direction = 1 if lot.qty > 0 else -1
            closed_signed = can * direction
            pnl = (price - lot.price) * closed_signed
            realized += pnl
            self.realized += pnl
            self.closed.append(
                {
                    "symbol": symbol,
                    "pnl": pnl,
                    "bars_held": bar_index - lot.bar_index,
                    "quantity": can,
                }
            )
            lot.qty -= closed_signed
            remaining = remaining - can if remaining > 0 else remaining + can
            if abs(lot.qty) < 1e-10:
                lots.pop(0)
        if abs(remaining) > 1e-10:
            lots.append(Lot(remaining, price, bar_index))
        return realized


@dataclass
class Decision:
    weights: dict[str, float] | None
    reason: str
    indicators: dict[str, float | None] = field(default_factory=dict)


class Strategy:
    template: str = "base"
    category: str = "Custom Strategies"
    symbols: list[str] = []
    allow_short: bool = False
    max_leverage: float = 1.0
    rebalance_band: float = 0.05
    stop_loss_bps: float | None = None
    take_profit_bps: float | None = None

    def decide(self, history: dict[str, list[Bar]]) -> Decision:
        raise NotImplementedError


@dataclass
class SimResult:
    metrics: dict
    equity: list[dict]
    trades: list[dict]
    warnings: list[str]


def simulate(
    bars_by_symbol: dict[str, list[Bar]],
    strategy: Strategy,
    capital: float = 100_000.0,
    fee_bps: float = 10.0,
    slippage_bps: float = 5.0,
    funding_rate: float = 0.0001,
) -> SimResult:
    symbols = list(strategy.symbols)
    aligned = _align({symbol: bars_by_symbol[symbol] for symbol in symbols})
    warnings: list[str] = []
    if not symbols or any(len(aligned[symbol]) < 3 for symbol in symbols):
        return SimResult(_empty_metrics(capital), [{"t": 0, "equity": capital}], [], ["not enough aligned bars"])

    n = len(aligned[symbols[0]])
    cash = capital
    book = Book()
    trades: list[dict] = []
    equity_curve = [{"t": aligned[symbols[0]][0].ts, "equity": round(capital, 2)}]
    fees_paid = 0.0
    funding_paid = 0.0
    liquidations = 0
    band = strategy.rebalance_band

    for i in range(1, n):
        history = {symbol: aligned[symbol][:i] for symbol in symbols}
        decision = strategy.decide(history)
        opens = {symbol: aligned[symbol][i].open for symbol in symbols}
        prev_close = {symbol: aligned[symbol][i - 1].close for symbol in symbols}
        equity_open = _equity(cash, book, opens)
        stopped = _stop_symbols(strategy, book, prev_close)
        weights = decision.weights
        reason = decision.reason
        trade_band = band
        if stopped:
            if weights is None:
                weights = _current_weights(book, opens, equity_open)
            for symbol in stopped:
                weights[symbol] = 0.0
            reason = stopped[next(iter(stopped))]
            trade_band = 0.0
        if weights is not None and equity_open > 0:
            weights = _clamp_weights(weights, strategy)
            cash, fees_delta, new_trades = _rebalance(
                book=book,
                cash=cash,
                weights=weights,
                prices=opens,
                equity=equity_open,
                fee_bps=fee_bps,
                slippage_bps=slippage_bps,
                band=trade_band,
                bar_index=i,
                ts=aligned[symbols[0]][i].ts,
                reason=reason,
                strategy=strategy,
            )
            fees_paid += fees_delta
            trades.extend(new_trades)

        for symbol in symbols:
            if symbol.endswith("-PERP"):
                quantity = book.qty(symbol)
                if abs(quantity) > 1e-12:
                    payment = quantity * prev_close[symbol] * funding_rate
                    cash -= payment
                    funding_paid += payment

        closes = {symbol: aligned[symbol][i].close for symbol in symbols}
        equity_close = _equity(cash, book, closes)
        if _should_liquidate(book, closes, equity_close):
            cash, fees_delta, flat_trades = _flatten(
                book, cash, closes, fee_bps, slippage_bps + 50, i, aligned[symbols[0]][i].ts, "liquidation"
            )
            fees_paid += fees_delta
            trades.extend(flat_trades)
            liquidations += 1
            equity_close = _equity(cash, book, closes)
        equity_curve.append({"t": aligned[symbols[0]][i].ts, "equity": round(equity_close, 2)})

    marks = {symbol: aligned[symbol][-1].close for symbol in symbols}
    ending = _equity(cash, book, marks)
    unrealized = _unrealized(book, marks)
    metrics = _metrics(
        capital=capital,
        ending=ending,
        equity=[point["equity"] for point in equity_curve],
        trades=trades,
        closed=book.closed,
        realized=book.realized,
        unrealized=unrealized,
        fees=fees_paid,
        funding=funding_paid,
        bars=aligned[symbols[0]],
        benchmark_symbol=symbols[0],
        liquidations=liquidations,
        timeframe="1d",
    )
    metrics["warnings_count"] = len(warnings)
    return SimResult(metrics, equity_curve, trades, warnings)


def run_splits(
    bars_by_symbol: dict[str, list[Bar]],
    strategy: Strategy,
    capital: float,
    fee_bps: float,
    slippage_bps: float,
    timeframe: str,
) -> dict:
    symbols = strategy.symbols
    aligned = _align({symbol: bars_by_symbol[symbol] for symbol in symbols})
    n = len(aligned[symbols[0]]) if symbols else 0
    train_end = int(n * 0.6)
    val_end = int(n * 0.8)
    windows = {
        "full": (0, n),
        "train": (0, train_end),
        "validation": (train_end, val_end),
        "out_of_sample": (val_end, n),
    }
    # Parameters are fixed templates. Each window is simulated on its own,
    # starting flat, so in-sample trades cannot leak into the out-of-sample path.
    report = {}
    for name, (start, end) in windows.items():
        window = {symbol: aligned[symbol][start:end] for symbol in symbols}
        result = simulate(window, strategy, capital, fee_bps, slippage_bps)
        result.metrics["timeframe"] = timeframe
        result.metrics["sharpe"] = _sharpe_for(result.equity, timeframe)
        report[name] = {
            "metrics": result.metrics,
            "equity": result.equity,
            "trades": result.trades,
            "warnings": result.warnings,
            "bars": max(0, end - start),
        }
    return report


def _sharpe_for(equity: list[dict], timeframe: str) -> float | None:
    periods = {"1d": 365, "1h": 365 * 24, "15m": 365 * 24 * 4}.get(timeframe, 365)
    return sharpe_ratio(equity_returns([point["equity"] for point in equity]), periods)


def _align(bars_by_symbol: dict[str, list[Bar]]) -> dict[str, list[Bar]]:
    sets = [ {bar.ts for bar in bars} for bars in bars_by_symbol.values() ]
    if not sets:
        return {}
    common = sorted(set.intersection(*sets)) if len(sets) > 1 else sorted(sets[0])
    aligned: dict[str, list[Bar]] = {}
    for symbol, bars in bars_by_symbol.items():
        lookup = {bar.ts: bar for bar in bars}
        aligned[symbol] = [lookup[ts] for ts in common]
    return aligned


def _equity(cash: float, book: Book, prices: dict[str, float]) -> float:
    value = cash
    for symbol, price in prices.items():
        value += book.qty(symbol) * price
    return value


def _unrealized(book: Book, prices: dict[str, float]) -> float:
    total = 0.0
    for symbol, lots in book.lots.items():
        price = prices.get(symbol)
        if price is None:
            continue
        for lot in lots:
            total += (price - lot.price) * lot.qty
    return total


def _current_weights(book: Book, prices: dict[str, float], equity: float) -> dict[str, float]:
    if equity <= 0:
        return {symbol: 0.0 for symbol in prices}
    return {symbol: (book.qty(symbol) * prices[symbol]) / equity for symbol in prices}


def _stop_symbols(strategy: Strategy, book: Book, prices: dict[str, float]) -> dict[str, str]:
    forced: dict[str, str] = {}
    for symbol, price in prices.items():
        avg = book.avg_price(symbol)
        quantity = book.qty(symbol)
        if avg is None or abs(quantity) < 1e-12 or avg <= 0:
            continue
        change = price / avg - 1.0
        if quantity > 0:
            if strategy.stop_loss_bps and change <= -strategy.stop_loss_bps / 10_000:
                forced[symbol] = "stop_loss"
            elif strategy.take_profit_bps and change >= strategy.take_profit_bps / 10_000:
                forced[symbol] = "take_profit"
        else:
            if strategy.stop_loss_bps and change >= strategy.stop_loss_bps / 10_000:
                forced[symbol] = "stop_loss"
            elif strategy.take_profit_bps and change <= -strategy.take_profit_bps / 10_000:
                forced[symbol] = "take_profit"
    return forced


def _clamp_weights(weights: dict[str, float], strategy: Strategy) -> dict[str, float]:
    clamped: dict[str, float] = {}
    for symbol, weight in weights.items():
        value = weight
        if not symbol.endswith("-PERP"):
            value = max(0.0, value)
        if not strategy.allow_short:
            value = max(0.0, value)
        clamped[symbol] = value
    gross = sum(abs(value) for value in clamped.values())
    cap = max(strategy.max_leverage, 0.0)
    if gross > cap > 0:
        scale = cap / gross
        clamped = {symbol: value * scale for symbol, value in clamped.items()}
    elif cap == 0:
        clamped = {symbol: 0.0 for symbol in clamped}
    return clamped


def _rebalance(
    book: Book,
    cash: float,
    weights: dict[str, float],
    prices: dict[str, float],
    equity: float,
    fee_bps: float,
    slippage_bps: float,
    band: float,
    bar_index: int,
    ts: int,
    reason: str,
    strategy: Strategy,
) -> tuple[float, float, list[dict]]:
    current = _current_weights(book, prices, equity)
    deltas: list[tuple[str, float]] = []
    for symbol, weight in weights.items():
        price = prices[symbol]
        if price <= 0:
            continue
        current_weight = current.get(symbol, 0.0)
        if abs(weight - current_weight) < band and abs(weight) > 1e-9:
            continue
        if abs(weight) <= 1e-9 and abs(book.qty(symbol)) < 1e-12:
            continue
        target_qty = weight * equity / price
        delta = target_qty - book.qty(symbol)
        if abs(delta * price) < max(1.0, equity * 0.001):
            continue
        deltas.append((symbol, delta))
    deltas.sort(key=lambda item: item[1])  # sells (negative) first
    trades: list[dict] = []
    fees_paid = 0.0
    for symbol, delta in deltas:
        price = prices[symbol]
        slip = slippage_bps / 10_000
        if delta > 0 and not symbol.endswith("-PERP"):
            unit = price * (1 + slip)
            fee_rate = fee_bps / 10_000
            affordable = cash / (unit * (1 + fee_rate)) if unit > 0 else 0
            if affordable <= 0:
                continue
            delta = min(delta, affordable)
        fill = price * (1 + slip) if delta > 0 else price * (1 - slip)
        notional = abs(delta) * fill
        fee = notional * fee_bps / 10_000
        if notional < 1:
            continue
        increasing = abs(book.qty(symbol) + delta) > abs(book.qty(symbol)) + 1e-12
        if increasing:
            projected = {s: book.qty(s) for s in prices}
            projected[symbol] = book.qty(symbol) + delta
            gross = sum(abs(projected[s]) * prices[s] for s in prices)
            equity_est = equity - fee
            if equity_est <= 0 or gross / equity_est > strategy.max_leverage + 0.05:
                continue
        realized = book.apply(symbol, delta, fill, bar_index)
        cash -= delta * fill
        cash -= fee
        fees_paid += fee
        trades.append(
            {
                "symbol": symbol,
                "side": "buy" if delta > 0 else "sell",
                "quantity": round(abs(delta), 8),
                "price": round(fill, 8),
                "fee": round(fee, 8),
                "realized_pnl": round(realized, 8),
                "reason": reason,
                "bar_index": bar_index,
                "timestamp": ts,
                "venue": "perp" if symbol.endswith("-PERP") else "spot",
            }
        )
    return cash, fees_paid, trades


def _should_liquidate(book: Book, prices: dict[str, float], equity: float) -> bool:
    gross = 0.0
    for symbol, price in prices.items():
        if symbol.endswith("-PERP"):
            gross += abs(book.qty(symbol) * price)
    if gross <= 1:
        return False
    return equity <= gross * 0.05


def _flatten(book, cash, prices, fee_bps, slippage_bps, bar_index, ts, reason):
    trades = []
    fees = 0.0
    for symbol in list(prices):
        quantity = book.qty(symbol)
        if abs(quantity) < 1e-12:
            continue
        delta = -quantity
        price = prices[symbol]
        slip = slippage_bps / 10_000
        fill = price * (1 + slip) if delta > 0 else price * (1 - slip)
        fee = abs(delta) * fill * fee_bps / 10_000
        realized = book.apply(symbol, delta, fill, bar_index)
        cash -= delta * fill
        cash -= fee
        fees += fee
        trades.append(
            {
                "symbol": symbol,
                "side": "buy" if delta > 0 else "sell",
                "quantity": round(abs(delta), 8),
                "price": round(fill, 8),
                "fee": round(fee, 8),
                "realized_pnl": round(realized, 8),
                "reason": reason,
                "bar_index": bar_index,
                "timestamp": ts,
                "venue": "perp" if symbol.endswith("-PERP") else "spot",
            }
        )
    return cash, fees, trades


def _metrics(
    capital: float,
    ending: float,
    equity: list[float],
    trades: list[dict],
    closed: list[dict],
    realized: float,
    unrealized: float,
    fees: float,
    funding: float,
    bars: list[Bar],
    benchmark_symbol: str,
    liquidations: int,
    timeframe: str,
) -> dict:
    pnls = [event["pnl"] for event in closed]
    wins = [pnl for pnl in pnls if pnl > 0]
    holding = [event["bars_held"] for event in closed]
    bench = _buy_hold(bars, capital)
    periods = {"1d": 365, "1h": 365 * 24, "15m": 365 * 24 * 4}.get(timeframe, 365)
    return {
        "total_return": (ending / capital - 1.0) if capital else None,
        "starting_equity": round(capital, 2),
        "ending_equity": round(ending, 2),
        "realized_pnl": round(realized, 2),
        "unrealized_pnl": round(unrealized, 2),
        "fees": round(fees, 2),
        "funding": round(funding, 2),
        "max_drawdown": max_drawdown(equity),
        "sharpe": sharpe_ratio(equity_returns(equity), periods),
        "win_rate": (len(wins) / len(pnls)) if pnls else None,
        "profit_factor": profit_factor(pnls),
        "total_trades": len(trades),
        "round_trips": len(pnls),
        "avg_holding_period_bars": (sum(holding) / len(holding)) if holding else None,
        "benchmark_return": bench,
        "benchmark_symbol": benchmark_symbol,
        "liquidations": liquidations,
        "origin": "backtest",
    }


def _buy_hold(bars: list[Bar], capital: float) -> float | None:
    if len(bars) < 2 or bars[0].open <= 0:
        return None
    fee = 10 / 10_000
    qty = (capital * (1 - fee)) / bars[0].open
    ending = qty * bars[-1].close
    return ending / capital - 1.0


def _empty_metrics(capital: float) -> dict:
    return {
        "total_return": 0.0,
        "starting_equity": capital,
        "ending_equity": capital,
        "realized_pnl": 0.0,
        "unrealized_pnl": 0.0,
        "fees": 0.0,
        "funding": 0.0,
        "max_drawdown": 0.0,
        "sharpe": None,
        "win_rate": None,
        "profit_factor": None,
        "total_trades": 0,
        "round_trips": 0,
        "avg_holding_period_bars": None,
        "benchmark_return": None,
        "benchmark_symbol": None,
        "liquidations": 0,
        "origin": "backtest",
    }
