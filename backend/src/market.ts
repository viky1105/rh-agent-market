import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { quantGet } from './quant';

export interface Candle {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Quote {
  symbol: string;
  venue: string;
  price: number;
  asOf: number;
  source: string;
}

const VENUES: Record<string, string> = {
  'BTC-USD': 'crypto_spot',
  'ETH-USD': 'crypto_spot',
  'SOL-USD': 'crypto_spot',
  'ARB-USD': 'crypto_spot',
  AAPL: 'tokenized_stock',
  MSFT: 'tokenized_stock',
  NVDA: 'tokenized_stock',
  TSLA: 'tokenized_stock',
  'BTC-PERP': 'perp',
  'ETH-PERP': 'perp',
};

export function venueFor(symbol: string): string {
  return VENUES[symbol] || 'crypto_spot';
}

export function listSymbols() {
  return Object.entries(VENUES).map(([symbol, venue]) => ({ symbol, venue }));
}

function readCsv(symbol: string, timeframe: string): Candle[] {
  const file = path.join(config.dataDir, timeframe, `${symbol}.csv`);
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').slice(1);
  return lines.map((line) => {
    const [ts, open, high, low, close, volume] = line.split(',');
    return {
      ts: Number(ts),
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: Number(close),
      volume: Number(volume),
    };
  });
}

function bundledSource(symbol: string, timeframe: string): string {
  const manifest = path.join(config.dataDir, 'manifest.json');
  if (!fs.existsSync(manifest)) return 'bundled';
  try {
    const payload = JSON.parse(fs.readFileSync(manifest, 'utf8')) as {
      symbols?: Record<string, { source?: string }>;
    };
    const source = payload.symbols?.[`${timeframe}:${symbol}`]?.source;
    if (source === 'live') return 'bundled_live_snapshot';
    if (source === 'synthetic') return 'bundled_synthetic';
  } catch {
    return 'bundled';
  }
  return 'bundled';
}

export async function getCandles(symbol: string, timeframe: string, limit: number, prefer = 'auto') {
  if (prefer !== 'bundled') {
    try {
      const remote = await quantGet<{ candles: Candle[]; source: string }>(
        `/market/candles?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}&limit=${limit}&prefer=${prefer}`,
      );
      if (remote.candles?.length) return remote;
    } catch {
      // Fall through to the bundled files so paper trading still works offline.
    }
  }
  const candles = readCsv(symbol, timeframe).slice(-limit);
  return { symbol, timeframe, source: bundledSource(symbol, timeframe), candles };
}

export async function getQuote(symbol: string): Promise<Quote> {
  const { candles, source } = await getCandles(symbol, '1h', 2, 'auto');
  const last = candles[candles.length - 1];
  if (!last) throw new Error(`No market data for ${symbol}`);
  return {
    symbol,
    venue: venueFor(symbol),
    price: last.close,
    asOf: last.ts * 1000,
    source,
  };
}

export function marketClock(quote: Quote): number {
  if (quote.source === 'live') return Date.now();
  return quote.asOf;
}
