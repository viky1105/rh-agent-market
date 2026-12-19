"""Bundled market data, synthetic fallback, and a public live fetcher.

Bundled files live under data/{timeframe}/{SYMBOL}.csv. When a file is
missing, or a live request fails, the loader builds a deterministic series
so research and tests still run offline. Live candles are never required.
"""

from __future__ import annotations

import csv
import json
import math
import random
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path


DATA_DIR = Path(__file__).resolve().parent.parent / "data"

BINANCE_SPOT = "https://api.binance.com/api/v3/klines"
BINANCE_PERP = "https://fapi.binance.com/fapi/v1/klines"
YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval={interval}&range={range}"

# End the synthetic clock the day before the product's reference date so
# offline candles stay inside a known window. Live fetches replace these.
SYNTHETIC_END = datetime(2026, 12, 18, tzinfo=timezone.utc)

ASSETS: dict[str, dict] = {
    "BTC-USD": {"kind": "crypto", "start": 42000.0, "mu": 0.18, "sigma": 0.55, "seed": 4663, "binance": "BTCUSDT"},
    "ETH-USD": {"kind": "crypto", "start": 2200.0, "mu": 0.16, "sigma": 0.70, "seed": 46630, "binance": "ETHUSDT"},
    "SOL-USD": {"kind": "crypto", "start": 100.0, "mu": 0.20, "sigma": 0.95, "seed": 701, "binance": "SOLUSDT"},
    "ARB-USD": {"kind": "crypto", "start": 1.2, "mu": 0.05, "sigma": 0.90, "seed": 808, "binance": "ARBUSDT"},
    "AAPL": {"kind": "stock", "start": 175.0, "mu": 0.12, "sigma": 0.24, "seed": 11, "yahoo": "AAPL"},
    "MSFT": {"kind": "stock", "start": 340.0, "mu": 0.14, "sigma": 0.22, "seed": 12, "yahoo": "MSFT"},
    "NVDA": {"kind": "stock", "start": 480.0, "mu": 0.28, "sigma": 0.48, "seed": 13, "yahoo": "NVDA"},
    "TSLA": {"kind": "stock", "start": 240.0, "mu": 0.10, "sigma": 0.60, "seed": 14, "yahoo": "TSLA"},
    "BTC-PERP": {"kind": "perp", "underlying": "BTC-USD", "binance": "BTCUSDT", "seed": 9001},
    "ETH-PERP": {"kind": "perp", "underlying": "ETH-USD", "binance": "ETHUSDT", "seed": 9002},
}


@dataclass(frozen=True)
class Bar:
    ts: int
    open: float
    high: float
    low: float
    close: float
    volume: float

    def as_dict(self) -> dict:
        return {
            "ts": self.ts,
            "open": self.open,
            "high": self.high,
            "low": self.low,
            "close": self.close,
            "volume": self.volume,
        }


def timeframe_seconds(timeframe: str) -> int:
    return {"15m": 900, "1h": 3600, "1d": 86400}[timeframe]


def list_symbols() -> list[dict]:
    rows = []
    for symbol, meta in ASSETS.items():
        if meta["kind"] == "crypto":
            venue = "crypto_spot"
        elif meta["kind"] == "stock":
            venue = "tokenized_stock"
        else:
            venue = "perp"
        rows.append({"symbol": symbol, "venue": venue, "kind": meta["kind"]})
    return rows


def load_bars(
    symbol: str,
    timeframe: str = "1d",
    limit: int | None = None,
    data_dir: Path | None = None,
    allow_synthetic: bool = True,
) -> tuple[list[Bar], str]:
    if symbol not in ASSETS:
        raise KeyError(f"unknown symbol {symbol}")
    if timeframe not in {"15m", "1h", "1d"}:
        raise ValueError("timeframe must be 15m, 1h, or 1d")
    root = data_dir or DATA_DIR
    path = root / timeframe / f"{symbol}.csv"
    source = _bundled_source(root, symbol, timeframe)
    if path.exists():
        bars = _read_csv(path)
    elif allow_synthetic:
        bars = synthetic_bars(symbol, timeframe)
        source = "synthetic"
    else:
        raise FileNotFoundError(path)
    bars = clean_bars(bars)
    if limit is not None and limit > 0:
        bars = bars[-limit:]
    return bars, source


def clean_bars(bars: list[Bar]) -> tuple[list[Bar], int] | list[Bar]:
    """Forward-fill missing or non-positive closes and repair OHLC bounds.

    Returns a list. The forward-fill count is available via clean_bars_report.
    """
    cleaned, _filled = clean_bars_report(bars)
    return cleaned


def clean_bars_report(bars: list[Bar]) -> tuple[list[Bar], int]:
    cleaned: list[Bar] = []
    last_close: float | None = None
    filled = 0
    for bar in bars:
        close = bar.close
        opened = bar.open
        high = bar.high
        low = bar.low
        volume = bar.volume
        used_fill = False
        if close is None or close <= 0 or math.isnan(close):
            if last_close is None:
                continue
            close = last_close
            used_fill = True
        if opened is None or opened <= 0 or math.isnan(opened):
            opened = last_close or close
            used_fill = True
        if high is None or high <= 0 or math.isnan(high):
            high = max(opened, close)
            used_fill = True
        if low is None or low <= 0 or math.isnan(low):
            low = min(opened, close)
            used_fill = True
        high = max(high, opened, close)
        low = min(low, opened, close)
        if low <= 0:
            low = min(opened, close)
        if volume is None or volume < 0 or math.isnan(volume):
            volume = 0.0
            used_fill = True
        if used_fill:
            filled += 1
        cleaned.append(
            Bar(
                ts=int(bar.ts),
                open=float(opened),
                high=float(high),
                low=float(low),
                close=float(close),
                volume=float(volume),
            )
        )
        last_close = float(close)
    cleaned.sort(key=lambda item: item.ts)
    dedup: list[Bar] = []
    for bar in cleaned:
        if dedup and dedup[-1].ts == bar.ts:
            dedup[-1] = bar
        else:
            dedup.append(bar)
    return dedup, filled


def synthetic_bars(symbol: str, timeframe: str, count: int | None = None) -> list[Bar]:
    meta = ASSETS[symbol]
    if meta["kind"] == "perp":
        underlying = synthetic_bars(meta["underlying"], timeframe, count)
        return _with_basis(underlying, meta["seed"])
    step = timeframe_seconds(timeframe)
    if count is None:
        count = {"1d": 1100, "1h": 1000, "15m": 1000}[timeframe]
    dt = step / (365.0 * 24.0 * 3600.0)
    rng = random.Random(meta["seed"] + step)
    price = float(meta["start"])
    end = int(SYNTHETIC_END.timestamp())
    start = end - step * (count - 1)
    mu = float(meta["mu"])
    sigma = float(meta["sigma"])
    bars: list[Bar] = []
    for i in range(count):
        opened = price
        shock = rng.gauss(0.0, 1.0)
        price = max(0.01, price * math.exp((mu - 0.5 * sigma * sigma) * dt + sigma * math.sqrt(dt) * shock))
        wick_up = abs(rng.gauss(0.0, 0.0025))
        wick_down = abs(rng.gauss(0.0, 0.0025))
        high = max(opened, price) * (1 + wick_up)
        low = min(opened, price) * (1 - wick_down)
        low = max(low, 0.01)
        volume = abs(rng.gauss(1_000_000, 150_000))
        bars.append(
            Bar(
                ts=start + i * step,
                open=round(opened, 8),
                high=round(high, 8),
                low=round(low, 8),
                close=round(price, 8),
                volume=round(volume, 2),
            )
        )
    return bars


def _with_basis(underlying: list[Bar], seed: int) -> list[Bar]:
    """Perp price = spot * (1 + slow sine basis). The basis crosses typical
    cash-and-carry thresholds so the arbitrage template has a real signal
    on the offline series. Live perp candles replace this when fetched."""
    rng = random.Random(seed)
    out: list[Bar] = []
    for i, bar in enumerate(underlying):
        basis = 0.004 * math.sin(i / 18.0) + rng.uniform(-0.0004, 0.0004)
        scale = 1.0 + basis

        def adj(value: float) -> float:
            return round(max(0.01, value * scale), 8)

        out.append(
            Bar(
                ts=bar.ts,
                open=adj(bar.open),
                high=adj(bar.high),
                low=adj(bar.low),
                close=adj(bar.close),
                volume=bar.volume,
            )
        )
    return out


def fetch_live(symbol: str, timeframe: str, limit: int = 500) -> list[Bar] | None:
    meta = ASSETS.get(symbol)
    if meta is None:
        return None
    try:
        if meta["kind"] in {"crypto", "perp"}:
            return _fetch_binance(symbol, timeframe, limit)
        if meta["kind"] == "stock" and timeframe == "1d":
            return _fetch_yahoo(meta["yahoo"], limit)
    except (urllib.error.URLError, TimeoutError, ValueError, KeyError, json.JSONDecodeError):
        return None
    return None


def _fetch_binance(symbol: str, timeframe: str, limit: int) -> list[Bar] | None:
    meta = ASSETS[symbol]
    interval = {"15m": "15m", "1h": "1h", "1d": "1d"}[timeframe]
    base = BINANCE_PERP if meta["kind"] == "perp" else BINANCE_SPOT
    url = f"{base}?symbol={meta['binance']}&interval={interval}&limit={min(limit, 1000)}"
    payload = _http_json(url)
    if not isinstance(payload, list):
        return None
    bars: list[Bar] = []
    for row in payload:
        bars.append(
            Bar(
                ts=int(row[0] // 1000),
                open=float(row[1]),
                high=float(row[2]),
                low=float(row[3]),
                close=float(row[4]),
                volume=float(row[5]),
            )
        )
    return clean_bars(bars)


def _fetch_yahoo(symbol: str, limit: int) -> list[Bar] | None:
    url = YAHOO.format(symbol=symbol, interval="1d", range="5y")
    payload = _http_json(url)
    result = payload["chart"]["result"][0]
    timestamps = result.get("timestamp") or []
    quote = result["indicators"]["quote"][0]
    bars: list[Bar] = []
    for i, ts in enumerate(timestamps):
        opened = quote["open"][i]
        high = quote["high"][i]
        low = quote["low"][i]
        close = quote["close"][i]
        volume = quote["volume"][i]
        if None in (opened, high, low, close):
            bars.append(Bar(int(ts), 0, 0, 0, 0, volume or 0))
        else:
            bars.append(Bar(int(ts), float(opened), float(high), float(low), float(close), float(volume or 0)))
    cleaned = clean_bars(bars)
    return cleaned[-limit:]


def _http_json(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": "vhand-quant/0.1", "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=8) as response:
        return json.loads(response.read().decode())


def candles_auto(symbol: str, timeframe: str, limit: int, prefer: str = "auto") -> tuple[list[Bar], str]:
    """prefer: auto | live | bundled."""
    if prefer in {"auto", "live"}:
        live = fetch_live(symbol, timeframe, limit)
        if live:
            return live[-limit:], "live"
        if prefer == "live":
            bundled, source = load_bars(symbol, timeframe, limit)
            return bundled, f"{source}_fallback"
    bars, source = load_bars(symbol, timeframe, limit)
    return bars, source


def write_csv(path: Path, bars: list[Bar]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["ts", "open", "high", "low", "close", "volume"])
        for bar in bars:
            writer.writerow([bar.ts, bar.open, bar.high, bar.low, bar.close, bar.volume])


def _bundled_source(root: Path, symbol: str, timeframe: str) -> str:
    manifest = root / "manifest.json"
    if not manifest.exists():
        return "bundled"
    try:
        payload = json.loads(manifest.read_text())
        row = payload.get("symbols", {}).get(f"{timeframe}:{symbol}") or {}
    except json.JSONDecodeError:
        return "bundled"
    if row.get("source") == "live":
        return "bundled_live_snapshot"
    if row.get("source") == "synthetic":
        return "bundled_synthetic"
    return "bundled"


def _read_csv(path: Path) -> list[Bar]:
    bars: list[Bar] = []
    with path.open() as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            bars.append(
                Bar(
                    ts=int(float(row["ts"])),
                    open=float(row["open"]),
                    high=float(row["high"]),
                    low=float(row["low"]),
                    close=float(row["close"]),
                    volume=float(row["volume"]),
                )
            )
    return bars


def bootstrap(data_dir: Path | None = None, prefer_live: bool = True) -> dict:
    """Write bundled CSVs. Live data is stored when the public fetch succeeds."""
    root = data_dir or DATA_DIR
    manifest: dict = {"symbols": {}, "timeframes": {}}
    for timeframe in ("1d", "1h"):
        limit = 1000
        for symbol in ASSETS:
            source = "synthetic"
            bars: list[Bar]
            if prefer_live:
                live = fetch_live(symbol, timeframe, limit)
                if live and len(live) >= 50:
                    bars = live
                    source = "live"
                else:
                    bars = synthetic_bars(symbol, timeframe, count=limit if timeframe == "1h" else 1100)
            else:
                bars = synthetic_bars(symbol, timeframe, count=limit if timeframe == "1h" else 1100)
            write_csv(root / timeframe / f"{symbol}.csv", bars)
            manifest["symbols"][f"{timeframe}:{symbol}"] = {
                "source": source,
                "bars": len(bars),
                "start": bars[0].ts,
                "end": bars[-1].ts,
            }
    (root / "manifest.json").write_text(json.dumps(manifest, indent=2))
    return manifest


if __name__ == "__main__":
    print(json.dumps(bootstrap(), indent=2))
