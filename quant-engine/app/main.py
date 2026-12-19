"""FastAPI service. The backend calls it with X-Quant-Api-Key.

Nothing in this process signs or broadcasts a transaction.
"""

from __future__ import annotations

import os
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from . import __version__
from .catalog import CATALOG, CATEGORIES, get_catalog_item
from .data import Bar, candles_auto, clean_bars_report, list_symbols
from .dsl import IndicatorSpec, compute_indicators, validate_spec
from .indicators import last_valid
from .paper import PaperReject, funding_payment, simulate_fill
from .strategies import BUILTIN_TEMPLATES, build_strategy
from .backtest import run_splits

API_KEY = os.environ.get("QUANT_API_KEY", "dev-quant-key")

app = FastAPI(title="vhand Quant Engine", version=__version__)


def require_key(x_quant_api_key: str = Header(default="")) -> None:
    if x_quant_api_key != API_KEY:
        raise HTTPException(status_code=401, detail="invalid quant api key")


class CandleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ts: int
    open: float
    high: float
    low: float
    close: float
    volume: float = 0


class BacktestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    template: str
    symbols: list[str] = Field(min_length=1, max_length=8)
    timeframe: str = "1d"
    capital: float = Field(default=100_000, gt=0, le=100_000_000)
    fee_bps: float = Field(default=10, ge=0, le=100)
    slippage_bps: float = Field(default=5, ge=0, le=200)
    params: dict[str, Any] = Field(default_factory=dict)
    risk: dict[str, Any] = Field(default_factory=dict)
    spec: dict[str, Any] | None = None
    catalog_id: str | None = None
    start: int | None = None
    end: int | None = None
    limit: int | None = Field(default=None, ge=30, le=5000)
    prefer: str = "bundled"


class SignalIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    template: str
    symbols: list[str] = Field(min_length=1, max_length=8)
    candles: dict[str, list[CandleIn]]
    params: dict[str, Any] = Field(default_factory=dict)
    risk: dict[str, Any] = Field(default_factory=dict)
    spec: dict[str, Any] | None = None


class IndicatorIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    candles: list[CandleIn]
    indicators: list[dict[str, Any]]


class ValidateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    spec: dict[str, Any]


class FillIn(BaseModel):
    model_config = ConfigDict(extra="allow")
    side: str
    quantity: float
    price: float
    venue: str = "crypto_spot"
    mode: str = "paper"


def _bars_from_payload(rows: list[CandleIn]) -> list[Bar]:
    draft = [
        Bar(ts=row.ts, open=row.open, high=row.high, low=row.low, close=row.close, volume=row.volume)
        for row in rows
    ]
    cleaned, _filled = clean_bars_report(draft)
    return cleaned


def _load_request_bars(body: BacktestIn) -> tuple[dict[str, list[Bar]], str]:
    loaded: dict[str, list[Bar]] = {}
    sources: list[str] = []
    for symbol in body.symbols:
        bars, source = candles_auto(symbol, body.timeframe, body.limit or 5000, body.prefer)
        if body.start is not None:
            bars = [bar for bar in bars if bar.ts >= body.start]
        if body.end is not None:
            bars = [bar for bar in bars if bar.ts <= body.end]
        loaded[symbol] = bars
        sources.append(source)
    unique = sorted(set(sources))
    if unique == ["live"]:
        return loaded, "live"
    if len(unique) == 1:
        return loaded, unique[0]
    return loaded, "mixed:" + ",".join(unique)


def _strategy_from(body: dict) -> Any:
    if body.get("catalog_id"):
        item = get_catalog_item(body["catalog_id"])
        if item is None:
            raise HTTPException(404, "unknown catalog id")
        merged = {
            "template": item["template"],
            "symbols": body.get("symbols") or item["symbols"],
            "params": {**item.get("params", {}), **body.get("params", {})},
            "risk": {**item.get("risk", {}), **body.get("risk", {})},
            "spec": body.get("spec") or item.get("spec"),
        }
        return build_strategy(merged)
    return build_strategy(body)


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "service": "quant-engine", "version": __version__, "real_money": False}


@app.get("/templates", dependencies=[Depends(require_key)])
def templates() -> dict:
    return {"builtin": list(BUILTIN_TEMPLATES), "categories": CATEGORIES, "catalog": CATALOG}


@app.get("/market/symbols", dependencies=[Depends(require_key)])
def market_symbols() -> dict:
    return {"symbols": list_symbols()}


@app.get("/market/candles", dependencies=[Depends(require_key)])
def market_candles(symbol: str, timeframe: str = "1d", limit: int = 300, prefer: str = "auto") -> dict:
    if limit < 1 or limit > 5000:
        raise HTTPException(400, "limit must be 1..5000")
    try:
        bars, source = candles_auto(symbol, timeframe, limit, prefer)
    except KeyError:
        raise HTTPException(404, "unknown symbol") from None
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {
        "symbol": symbol,
        "timeframe": timeframe,
        "source": source,
        "candles": [bar.as_dict() for bar in bars],
    }


@app.post("/indicators", dependencies=[Depends(require_key)])
def indicators(body: IndicatorIn) -> dict:
    if len(body.candles) > 5000:
        raise HTTPException(400, "too many candles")
    specs = []
    for raw in body.indicators:
        try:
            specs.append(IndicatorSpec.model_validate(raw))
        except Exception as exc:  # noqa: BLE001 - return a client error
            raise HTTPException(400, f"invalid indicator: {exc}") from exc
    bars = _bars_from_payload(body.candles)
    series = compute_indicators(bars, specs)
    tail = 400
    return {
        "bars": len(bars),
        "last": {key: last_valid(values) for key, values in series.items()},
        "series": {key: values[-tail:] for key, values in series.items()},
    }


@app.post("/strategy/validate", dependencies=[Depends(require_key)])
def strategy_validate(body: ValidateIn) -> dict:
    spec, errors = validate_spec(body.spec)
    return {"ok": spec is not None and not errors, "errors": errors}


@app.post("/backtest", dependencies=[Depends(require_key)])
def backtest(body: BacktestIn) -> dict:
    try:
        strategy = _strategy_from(body.model_dump())
    except (KeyError, ValueError, TypeError) as exc:
        raise HTTPException(400, str(exc)) from exc
    bars, source = _load_request_bars(body)
    missing = [symbol for symbol, rows in bars.items() if len(rows) < 30]
    if missing:
        raise HTTPException(400, f"not enough bars for {', '.join(missing)}")
    report = run_splits(bars, strategy, body.capital, body.fee_bps, body.slippage_bps, body.timeframe)
    return {
        "origin": "backtest",
        "data_source": source,
        "template": body.template,
        "symbols": body.symbols,
        "timeframe": body.timeframe,
        "lookahead_policy": "signal_on_prior_closes_fill_next_open",
        "splits": report,
    }


@app.post("/strategy/signal", dependencies=[Depends(require_key)])
def signal(body: SignalIn) -> dict:
    try:
        strategy = _strategy_from(body.model_dump())
    except (KeyError, ValueError, TypeError) as exc:
        raise HTTPException(400, str(exc)) from exc
    parsed = {symbol: _bars_from_payload(rows) for symbol, rows in body.candles.items()}
    if any(symbol not in parsed for symbol in strategy.symbols):
        raise HTTPException(400, "candles are missing a strategy symbol")
    if any(len(parsed[symbol]) < 2 for symbol in strategy.symbols):
        return {"hold": True, "weights": None, "reason": "not enough closed bars", "reference_prices": {}}
    history = {symbol: parsed[symbol][:-1] for symbol in strategy.symbols}
    decision = strategy.decide(history)
    reference = {symbol: parsed[symbol][-1].open for symbol in strategy.symbols}
    decision_through = {symbol: parsed[symbol][-2].ts for symbol in strategy.symbols}
    return {
        "hold": decision.weights is None,
        "weights": decision.weights,
        "reason": decision.reason,
        "indicators": decision.indicators,
        "reference_prices": reference,
        "decision_through": decision_through,
        "fill_policy": "next_bar_open",
        "real_money": False,
    }


@app.post("/paper/fill", dependencies=[Depends(require_key)])
def paper_fill(body: FillIn) -> dict:
    try:
        return simulate_fill(body.model_dump())
    except PaperReject as exc:
        raise HTTPException(status_code=422, detail={"code": exc.code, "message": exc.message}) from exc


@app.post("/paper/funding", dependencies=[Depends(require_key)])
def paper_funding(quantity: float, price: float, funding_rate: float = 0.0001) -> dict:
    if price <= 0:
        raise HTTPException(400, "price must be positive")
    payment = funding_payment(quantity, price, funding_rate)
    return {"payment": payment, "payer": "long" if payment > 0 else "short" if payment < 0 else "none", "mode": "paper"}


@app.post("/paper/run", dependencies=[Depends(require_key)])
def paper_run(body: BacktestIn) -> dict:
    """A paper session uses the same anti-lookahead engine and is labeled paper."""
    result = backtest(body)
    result["origin"] = "paper_simulation"
    result["mode"] = "paper"
    result["real_money"] = False
    for split in result["splits"].values():
        split["metrics"]["origin"] = "paper_simulation"
    return result
