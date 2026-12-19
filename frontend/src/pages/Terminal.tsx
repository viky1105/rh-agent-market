import { useEffect, useMemo, useState } from 'react';
import { api, money, num } from '../api';
import { CandleChart } from '../components/Chart';
import { ErrorState, LoadingState, OriginBadge, PageHeader } from '../components/ui';

type SymbolRow = { symbol: string; venue: string };

export function TerminalPage() {
  const [symbols, setSymbols] = useState<SymbolRow[]>([]);
  const [venue, setVenue] = useState('crypto_spot');
  const [symbol, setSymbol] = useState('BTC-USD');
  const [timeframe, setTimeframe] = useState('1h');
  const [candles, setCandles] = useState<Array<{ ts: number; open: number; high: number; low: number; close: number }>>([]);
  const [source, setSource] = useState('');
  const [quote, setQuote] = useState<{ price: number; source: string } | null>(null);
  const [portfolioId, setPortfolioId] = useState<number | null>(null);
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [orderType, setOrderType] = useState<'market' | 'limit'>('market');
  const [quantity, setQuantity] = useState(0.01);
  const [limitPrice, setLimitPrice] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [leverage, setLeverage] = useState(1);
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [positions, setPositions] = useState<Array<Record<string, unknown>>>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const visible = useMemo(() => symbols.filter((row) => row.venue === venue), [symbols, venue]);

  async function refreshBook() {
    const [orderData, positionData] = await Promise.all([
      api<{ orders: Array<Record<string, unknown>> }>('/api/orders'),
      api<{ positions: Array<Record<string, unknown>> }>('/api/positions'),
    ]);
    setOrders(orderData.orders);
    setPositions(positionData.positions);
  }

  useEffect(() => {
    api<{ symbols: SymbolRow[] }>('/api/markets')
      .then((data) => setSymbols(data.symbols))
      .catch((err: Error) => setError(err.message));
    api<{ portfolios: Array<{ id: number }> }>('/api/portfolios').then((data) => setPortfolioId(data.portfolios[0]?.id ?? null));
    void refreshBook();
  }, []);

  useEffect(() => {
    if (visible.length && !visible.some((row) => row.symbol === symbol)) setSymbol(visible[0].symbol);
  }, [venue, visible, symbol]);

  useEffect(() => {
    setError('');
    Promise.all([
      api<{ candles: typeof candles; source: string }>(`/api/markets/${symbol}/candles?timeframe=${timeframe}&limit=300`),
      api<{ price: number; source: string }>(`/api/markets/${symbol}/quote`),
    ])
      .then(([candleData, quoteData]) => {
        setCandles(candleData.candles);
        setSource(candleData.source);
        setQuote(quoteData);
      })
      .catch((err: Error) => setError(err.message));
  }, [symbol, timeframe]);

  async function submit() {
    if (!portfolioId) return;
    setMessage('');
    try {
      const result = await api<Record<string, unknown>>('/api/orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({
          portfolioId,
          symbol,
          side,
          orderType,
          quantity,
          limitPrice: limitPrice ? Number(limitPrice) : null,
          stopLoss: stopLoss ? Number(stopLoss) : null,
          takeProfit: takeProfit ? Number(takeProfit) : null,
          leverage: venue === 'perp' ? leverage : 1,
          mode: 'paper',
        }),
      });
      setMessage(`Paper order ${String(result.status || 'submitted')}`);
      await refreshBook();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Order rejected');
    }
  }

  if (error && candles.length === 0) return <ErrorState message={error} />;
  if (!symbols.length && !error) return <LoadingState label="Loading markets" />;

  return (
    <div>
      <PageHeader title="Trading terminal" subtitle="Paper orders only. Quotes come from bundled or public market data, not a live brokerage." action={<OriginBadge origin="paper" />} />
      <div className="mb-4 flex flex-wrap gap-2">
        {[
          ['crypto_spot', 'Crypto spot'],
          ['tokenized_stock', 'Tokenized stocks'],
          ['perp', 'Perpetuals'],
        ].map(([id, label]) => (
          <button key={id} className={venue === id ? 'btn-primary' : 'btn-secondary'} onClick={() => setVenue(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-[1.4fr_0.8fr]">
        <div className="card">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <select className="field max-w-40" value={symbol} onChange={(event) => setSymbol(event.target.value)}>
              {visible.map((row) => (
                <option key={row.symbol}>{row.symbol}</option>
              ))}
            </select>
            <select className="field max-w-28" value={timeframe} onChange={(event) => setTimeframe(event.target.value)}>
              <option>15m</option>
              <option>1h</option>
              <option>1d</option>
            </select>
            <span className="text-sm text-mute">
              {quote ? money(quote.price) : '—'} · {source}
            </span>
          </div>
          {candles.length ? <CandleChart candles={candles} /> : <p className="text-sm text-mute">No candles for this series.</p>}
        </div>
        <div className="card space-y-3">
          <h2 className="font-semibold">Paper order</h2>
          <div className="flex gap-2">
            <button className={side === 'buy' ? 'btn-primary' : 'btn-secondary'} onClick={() => setSide('buy')}>
              Buy
            </button>
            <button className={side === 'sell' ? 'btn-danger' : 'btn-secondary'} onClick={() => setSide('sell')}>
              Sell
            </button>
          </div>
          <select className="field" value={orderType} onChange={(event) => setOrderType(event.target.value as 'market' | 'limit')}>
            <option value="market">Market</option>
            <option value="limit">Limit</option>
          </select>
          <label>
            <span className="label">Quantity</span>
            <input className="field" type="number" value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} />
          </label>
          {orderType === 'limit' ? (
            <label>
              <span className="label">Limit price</span>
              <input className="field" value={limitPrice} onChange={(event) => setLimitPrice(event.target.value)} />
            </label>
          ) : null}
          <label>
            <span className="label">Stop loss</span>
            <input className="field" value={stopLoss} onChange={(event) => setStopLoss(event.target.value)} />
          </label>
          <label>
            <span className="label">Take profit</span>
            <input className="field" value={takeProfit} onChange={(event) => setTakeProfit(event.target.value)} />
          </label>
          {venue === 'perp' ? (
            <label>
              <span className="label">Leverage</span>
              <input className="field" type="number" min={1} max={2} value={leverage} onChange={(event) => setLeverage(Number(event.target.value))} />
            </label>
          ) : null}
          <button className="btn-primary w-full" onClick={() => void submit()}>
            Submit paper order
          </button>
          {message ? <p className="text-sm text-mute">{message}</p> : null}
        </div>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="card">
          <h2 className="font-semibold">Open positions</h2>
          {positions.length === 0 ? <p className="mt-2 text-sm text-mute">No positions.</p> : null}
          <ul className="mt-3 space-y-2 text-sm">
            {positions.map((position) => (
              <li key={`${position.portfolioId}-${position.symbol}`} className="flex justify-between border-t border-line pt-2">
                <span>
                  {String(position.symbol)} {String(position.side)}
                </span>
                <span>{num(position.quantity, 4)}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="card">
          <h2 className="font-semibold">Orders</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {orders.slice(0, 12).map((order) => (
              <li key={String(order.id)} className="flex items-center justify-between border-t border-line pt-2">
                <span>
                  {String(order.side)} {String(order.symbol)} · {String(order.status)}
                </span>
                {order.status === 'open' ? (
                  <button className="text-brand" onClick={() => void api(`/api/orders/${order.id}`, { method: 'DELETE' }).then(refreshBook)}>
                    Cancel
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
