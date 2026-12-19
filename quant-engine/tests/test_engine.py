from __future__ import annotations

import math
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.backtest import Decision, Strategy, simulate
from app.data import Bar, clean_bars_report, synthetic_bars
from app.dsl import validate_spec
from app.indicators import (
    atr,
    bollinger,
    ema,
    macd,
    max_drawdown,
    momentum,
    pearson,
    profit_factor,
    rolling_correlation,
    rolling_volatility,
    rsi,
    sharpe_ratio,
    sma,
    target_quantities,
    volume_analysis,
    vwap,
)
from app.main import app
from app.paper import PaperReject, liquidation_price, simulate_fill
from app.strategies import BUILTIN_TEMPLATES, build_strategy

client = TestClient(app)
KEY = {"X-Quant-Api-Key": "dev-quant-key"}


def bars_from_closes(closes: list[float], start: float | None = None) -> list[Bar]:
    bars: list[Bar] = []
    previous = start if start is not None else closes[0]
    for i, close in enumerate(closes):
        opened = previous
        high = max(opened, close) * 1.001
        low = min(opened, close) * 0.999
        bars.append(Bar(1_700_000_000 + i * 86_400, opened, high, low, close, 1_000 + i))
        previous = close
    return bars


def test_sma_ema_and_momentum_values():
    values = [1, 2, 3, 4, 5]
    assert sma(values, 3) == [None, None, 2, 3, 4]
    averaged = ema(values, 3)
    assert averaged[2] == pytest.approx(2)
    assert averaged[3] == pytest.approx(3)
    assert momentum(values, 2)[2] == pytest.approx(3 / 1 - 1)


def test_rsi_bounds_and_all_gains():
    rising = [float(i) for i in range(1, 40)]
    values = rsi(rising, 14)
    assert values[14] == pytest.approx(100)
    assert all(value is None or 0 <= value <= 100 for value in values)


def test_macd_histogram_and_bollinger_mid():
    values = [float(i) for i in range(1, 80)]
    result = macd(values, 12, 26, 9)
    for line, signal, hist in zip(result["line"], result["signal"], result["histogram"]):
        if line is not None and signal is not None:
            assert hist == pytest.approx(line - signal)
    bands = bollinger(values, 20, 2)
    assert bands["mid"][19] == pytest.approx(sma(values, 20)[19])
    assert bands["upper"][19] > bands["mid"][19] > bands["lower"][19]


def test_atr_vwap_volume_and_volatility_are_finite():
    high = [10, 11, 12, 13, 14, 15]
    low = [9, 10, 11, 12, 13, 14]
    close = [9.5, 10.5, 11.5, 12.5, 13.5, 14.5]
    volume = [5, 5, 5, 5, 5, 5]
    assert all(value is None or value > 0 for value in atr(high, low, close, 3))
    average = vwap(high, low, close, volume)
    # Equal volume makes cumulative VWAP the mean of typical prices.
    typical = [(h + l + c) / 3 for h, l, c in zip(high, low, close)]
    assert average[-1] == pytest.approx(sum(typical) / len(typical))
    assert volume_analysis(volume, 3)["relative"][-1] == pytest.approx(1)
    vol = rolling_volatility(close, 3)
    assert vol[-1] is not None and vol[-1] > 0


def test_correlation_sharpe_drawdown_profit_factor_and_allocation():
    assert pearson([1, 2, 3, 4], [2, 4, 6, 8]) == pytest.approx(1)
    assert pearson([1, 2, 3, 4], [4, 3, 2, 1]) == pytest.approx(-1)
    left = [100 * (1.01 ** i) for i in range(40)]
    right = [50 * (1.01 ** i) for i in range(40)]
    corr = rolling_correlation(left, right, 10)
    assert corr[-1] == pytest.approx(1)
    returns = [0.01, 0.02]
    mean = 0.015
    std = math.sqrt(((0.01 - mean) ** 2 + (0.02 - mean) ** 2) / 1)
    assert sharpe_ratio(returns, 252) == pytest.approx((mean / std) * math.sqrt(252))
    assert sharpe_ratio([0.0, 0.0]) == 0
    assert max_drawdown([100, 120, 90, 90]) == pytest.approx(0.25)
    assert profit_factor([10, -5, 5]) == pytest.approx(3)
    assert profit_factor([10, 5]) is None
    assert target_quantities(1000, {"BTC-USD": 0.5}, {"BTC-USD": 100})["BTC-USD"] == pytest.approx(5)


def test_clean_bars_forward_fills_missing_close():
    dirty = [
        Bar(1, 10, 11, 9, 10, 5),
        Bar(2, 0, 0, 0, 0, -1),
        Bar(3, 12, 11, 13, 12.5, 4),
    ]
    cleaned, filled = clean_bars_report(dirty)
    assert filled >= 1
    assert cleaned[1].close == pytest.approx(10)
    assert cleaned[1].volume == 0
    assert cleaned[2].high >= cleaned[2].close
    assert cleaned[2].low <= min(cleaned[2].open, cleaned[2].close)


def test_builtin_template_registry():
    assert set(BUILTIN_TEMPLATES) == {
        "momentum",
        "mean_reversion",
        "portfolio_rebalancing",
        "correlation_hedging",
        "trend_following",
    }


def test_momentum_trades_on_an_uptrend_and_respects_accounting():
    closes = [100 * (1.004 ** i) for i in range(180)]
    bars = bars_from_closes(closes)
    strategy = build_strategy(
        {
            "template": "momentum",
            "symbols": ["BTC-USD"],
            "params": {"fast": 8, "slow": 18, "roc_period": 5, "target_weight": 0.9},
            "risk": {"max_leverage": 1, "allow_short": False, "rebalance_band": 0.1},
        }
    )
    result = simulate({"BTC-USD": bars}, strategy, capital=10_000, fee_bps=10, slippage_bps=5)
    assert result.metrics["total_trades"] >= 1
    assert result.metrics["ending_equity"] > 0
    assert result.trades[0]["bar_index"] >= 1
    assert result.metrics["max_drawdown"] >= 0


def test_each_builtin_strategy_runs():
    samples = {
        "momentum": (["BTC-USD"], synthetic_bars("BTC-USD", "1d", 220)),
        "mean_reversion": (["ETH-USD"], synthetic_bars("ETH-USD", "1d", 220)),
        "trend_following": (["SOL-USD"], synthetic_bars("SOL-USD", "1d", 260)),
        "portfolio_rebalancing": (["BTC-USD", "ETH-USD"], None),
        "correlation_hedging": (["ETH-USD", "BTC-USD"], None),
    }
    for template, (symbols, single) in samples.items():
        bars = {}
        if single is not None:
            bars[symbols[0]] = single
        else:
            for symbol in symbols:
                bars[symbol] = synthetic_bars(symbol, "1d", 220)
        strategy = build_strategy({"template": template, "symbols": symbols, "risk": {"max_leverage": 1}})
        result = simulate(bars, strategy, capital=50_000)
        assert result.metrics["ending_equity"] > 0
        assert result.metrics["origin"] == "backtest"


def test_mean_reversion_trades_on_a_swing():
    closes = [100 + 20 * math.sin(i / 2.2) for i in range(220)]
    bars = bars_from_closes([max(5, price) for price in closes])
    strategy = build_strategy(
        {
            "template": "mean_reversion",
            "symbols": ["ETH-USD"],
            "params": {"period": 7, "entry": 35, "exit": 65, "target_weight": 0.8},
            "risk": {"rebalance_band": 0.05, "max_leverage": 1},
        }
    )
    result = simulate({"ETH-USD": bars}, strategy, capital=20_000, fee_bps=0, slippage_bps=0)
    assert result.metrics["total_trades"] >= 1


def test_anti_lookahead_fills_on_the_next_bar():
    closes = [90, 95, 110, 120, 130, 140]
    bars = bars_from_closes(closes, start=90)
    spec = {
        "name": "Above 100",
        "symbol": "ETH-USD",
        "timeframe": "1d",
        "indicators": [{"id": "px", "type": "close"}],
        "entry": {"all": [{"left": "px", "op": "gt", "right": 100}]},
        "exit": {"all": [{"left": "px", "op": "lt", "right": 0}]},
        "target_weight": 0.5,
        "risk": {},
    }
    strategy = build_strategy({"template": "custom", "symbols": ["ETH-USD"], "spec": spec, "risk": {"rebalance_band": 0.01}})
    result = simulate({"ETH-USD": bars}, strategy, capital=10_000, fee_bps=0, slippage_bps=0)
    assert result.trades, "expected the entry to fill after the signal bar"
    assert min(trade["bar_index"] for trade in result.trades) == 3
    assert all(trade["bar_index"] != 2 for trade in result.trades)


def test_spot_cannot_go_short_and_stop_loss_exits():
    class AlwaysShort(Strategy):
        symbols = ["BTC-USD"]
        allow_short = True
        max_leverage = 1

        def decide(self, history):
            return Decision({"BTC-USD": -1}, "try short")

    closes = [100 + i for i in range(30)]
    result = simulate({"BTC-USD": bars_from_closes(closes)}, AlwaysShort(), capital=10_000)
    assert result.metrics["total_trades"] == 0

    class AlwaysLong(Strategy):
        symbols = ["BTC-USD"]
        allow_short = False
        max_leverage = 1
        stop_loss_bps = 500
        rebalance_band = 0.2

        def decide(self, history):
            return Decision({"BTC-USD": 0.8}, "stay long")

    path = [100, 100, 101, 100, 90, 85, 80, 82]
    stopped = simulate({"BTC-USD": bars_from_closes(path)}, AlwaysLong(), capital=10_000, fee_bps=0, slippage_bps=0)
    reasons = {trade["reason"] for trade in stopped.trades}
    assert "stop_loss" in reasons


def test_out_of_sample_window_is_independent():
    bars = {"BTC-USD": synthetic_bars("BTC-USD", "1d", 200)}
    strategy = build_strategy({"template": "momentum", "symbols": ["BTC-USD"]})
    from app.backtest import run_splits

    report = run_splits(bars, strategy, 25_000, 10, 5, "1d")
    assert set(report) == {"full", "train", "validation", "out_of_sample"}
    assert report["out_of_sample"]["bars"] > 0
    assert report["train"]["metrics"]["starting_equity"] == 25_000
    assert report["out_of_sample"]["metrics"]["starting_equity"] == 25_000


def test_basis_long_short_and_hedge_templates_execute():
    spot = synthetic_bars("BTC-USD", "1d", 360)
    perp = synthetic_bars("BTC-PERP", "1d", 360)
    basis = build_strategy(
        {
            "template": "basis_arbitrage",
            "symbols": ["BTC-USD", "BTC-PERP"],
            "params": {"entry": 0.002, "exit": 0.0002, "weight": 0.3},
            "risk": {"allow_short": True, "max_leverage": 1, "rebalance_band": 0.02},
        }
    )
    result = simulate({"BTC-USD": spot, "BTC-PERP": perp}, basis, capital=50_000)
    assert result.metrics["total_trades"] >= 1
    assert all(trade["symbol"] != "BTC-USD" or trade["side"] == "buy" or trade["reason"] != "open-short" for trade in result.trades)
    eth_perp = synthetic_bars("ETH-PERP", "1d", 220)
    flip = build_strategy(
        {"template": "long_short", "symbols": ["ETH-PERP"], "risk": {"allow_short": True, "max_leverage": 1}}
    )
    flipped = simulate({"ETH-PERP": eth_perp}, flip, capital=20_000)
    assert flipped.metrics["total_trades"] >= 1
    hedge = build_strategy(
        {
            "template": "downside_hedge",
            "symbols": ["BTC-USD", "BTC-PERP"],
            "params": {"trigger": -0.01, "core": 0.5, "hedge": 0.3, "lookback": 10},
            "risk": {"allow_short": True, "max_leverage": 1.2, "rebalance_band": 0.03},
        }
    )
    hedged = simulate({"BTC-USD": spot, "BTC-PERP": perp}, hedge, capital=40_000)
    assert hedged.metrics["ending_equity"] > 0


def test_volatility_template_and_rebalance_buy():
    nvda = synthetic_bars("NVDA", "1d", 300)
    vol = build_strategy({"template": "volatility_breakout", "symbols": ["NVDA"], "risk": {"max_leverage": 1}})
    assert simulate({"NVDA": nvda}, vol).metrics["ending_equity"] > 0
    symbols = ["BTC-USD", "ETH-USD", "SOL-USD", "AAPL"]
    bars = {symbol: synthetic_bars(symbol, "1d", 160) for symbol in symbols}
    reb = build_strategy(
        {
            "template": "portfolio_rebalancing",
            "symbols": symbols,
            "params": {"weights": {symbol: 0.25 for symbol in symbols}},
            "risk": {"rebalance_band": 0.05, "max_leverage": 1},
        }
    )
    result = simulate(bars, reb, capital=100_000)
    assert result.metrics["total_trades"] >= 4


def test_custom_spec_rejects_code_execution():
    ok, errors = validate_spec(
        {
            "name": "ok",
            "symbol": "ETH-USD",
            "indicators": [{"id": "rsi14", "type": "rsi", "period": 14}],
            "entry": {"all": [{"left": "rsi14", "op": "lt", "right": 30}]},
            "exit": {"not": {"left": "rsi14", "op": "lt", "right": 70}},
            "target_weight": 0.4,
        }
    )
    assert ok and errors == []
    rejected, problems = validate_spec(
        {
            "name": "bad",
            "symbol": "ETH-USD",
            "indicators": [{"id": "rsi14", "type": "rsi", "period": 14}],
            "entry": {"eval": "open('x')"},
            "exit": {"all": [{"left": "rsi14", "op": "gt", "right": 70}]},
            "target_weight": 0.4,
        }
    )
    assert rejected is None and problems
    import ast

    tree = ast.parse(Path("app/dsl.py").read_text())
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            assert node.func.id not in {"eval", "exec", "__import__"}


def test_paper_fill_guards():
    with pytest.raises(PaperReject) as live:
        simulate_fill({"side": "buy", "quantity": 1, "price": 100, "mode": "live", "equity": 10_000})
    assert live.value.code == "REAL_MONEY_DISABLED"
    with pytest.raises(PaperReject):
        simulate_fill({"side": "sell", "quantity": 1, "price": 100, "venue": "crypto_spot", "position_qty": 0, "equity": 10_000})
    with pytest.raises(PaperReject):
        simulate_fill({"side": "buy", "quantity": 1, "price": 100, "venue": "tokenized_stock", "leverage": 3, "equity": 10_000})
    with pytest.raises(PaperReject):
        simulate_fill(
            {
                "side": "buy",
                "quantity": 5,
                "price": 100,
                "venue": "crypto_spot",
                "equity": 100,
                "fee_bps": 0,
                "slippage_bps": 0,
            }
        )
    risky = simulate_fill(
        {
            "side": "buy",
            "quantity": 1,
            "price": 100,
            "venue": "perp",
            "leverage": 2,
            "equity": 10_000,
            "max_leverage": 3,
            "position_qty": 0,
        }
    )
    assert risky["mode"] == "paper"
    assert risky["real_money"] is False
    assert liquidation_price(100, 2, "buy", 0.05) == pytest.approx(100 * (1 - (0.5 - 0.05)))
    with pytest.raises(PaperReject) as distance:
        simulate_fill(
            {
                "side": "buy",
                "quantity": 1,
                "price": 100,
                "venue": "perp",
                "leverage": 20,
                "equity": 10_000,
                "max_leverage": 25,
                "min_liquidation_distance_bps": 400,
            }
        )
    assert distance.value.code == "LIQUIDATION_DISTANCE"


def test_http_health_auth_and_backtest_roundtrip():
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["real_money"] is False
    denied = client.post("/backtest", json={"template": "momentum", "symbols": ["BTC-USD"]})
    assert denied.status_code == 401
    accepted = client.post(
        "/backtest",
        headers=KEY,
        json={
            "template": "momentum",
            "symbols": ["BTC-USD"],
            "catalog_id": "momentum-btc",
            "capital": 100000,
            "prefer": "bundled",
            "limit": 320,
        },
    )
    # Bundled files may not exist yet; synthetic fallback still returns a result.
    assert accepted.status_code == 200, accepted.text
    body = accepted.json()
    assert body["lookahead_policy"] == "signal_on_prior_closes_fill_next_open"
    assert body["splits"]["out_of_sample"]["metrics"]["origin"] == "backtest"
    signal = client.post(
        "/strategy/signal",
        headers=KEY,
        json={
            "template": "momentum",
            "symbols": ["BTC-USD"],
            "candles": {
                "BTC-USD": [
                    {"ts": 1 + i, "open": 100 + i, "high": 101 + i, "low": 99 + i, "close": 100.5 + i, "volume": 10}
                    for i in range(40)
                ]
            },
            "params": {"fast": 5, "slow": 12, "roc_period": 3, "target_weight": 0.5},
        },
    )
    assert signal.status_code == 200
    assert "reference_prices" in signal.json()
    paper = client.post(
        "/paper/fill",
        headers=KEY,
        json={"side": "buy", "quantity": 0.1, "price": 100, "venue": "crypto_spot", "equity": 1000, "mode": "paper"},
    )
    assert paper.status_code == 200
    assert paper.json()["real_money"] is False
    blocked = client.post(
        "/paper/fill",
        headers=KEY,
        json={"side": "buy", "quantity": 1, "price": 10, "mode": "live", "equity": 1000},
    )
    assert blocked.status_code == 422
    assert blocked.json()["detail"]["code"] == "REAL_MONEY_DISABLED"
