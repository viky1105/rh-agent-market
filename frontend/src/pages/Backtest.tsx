import { useEffect, useState } from 'react';
import { api, money, num } from '../api';
import { LineChart } from '../components/Chart';
import { ErrorState, OriginBadge, PageHeader } from '../components/ui';

export function BacktestPage() {
  const [template, setTemplate] = useState('momentum');
  const [symbols, setSymbols] = useState('BTC-USD');
  const [timeframe, setTimeframe] = useState('1d');
  const [capital, setCapital] = useState(100000);
  const [feeBps, setFeeBps] = useState(10);
  const [slippageBps, setSlippageBps] = useState(5);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [split, setSplit] = useState('full');
  const [result, setResult] = useState<any>(null);
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ backtests: Array<Record<string, unknown>> }>('/api/backtests')
      .then((data) => setHistory(data.backtests))
      .catch(() => undefined);
  }, [result]);

  async function run() {
    setBusy(true);
    setError('');
    try {
      const body: Record<string, unknown> = {
        template,
        symbols: symbols.split(',').map((item) => item.trim()).filter(Boolean),
        timeframe,
        capital,
        feeBps,
        slippageBps,
        params: {},
        risk: { max_leverage: 1, allow_short: template === 'long_short' || template === 'basis_arbitrage' },
      };
      if (start) body.start = Math.floor(new Date(start).getTime() / 1000);
      if (end) body.end = Math.floor(new Date(end).getTime() / 1000);
      const data = await api('/api/backtests', { method: 'POST', body: JSON.stringify(body) });
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest failed');
    } finally {
      setBusy(false);
    }
  }

  const splitData = result?.splits?.[split];
  const metrics = splitData?.metrics || {};

  return (
    <div>
      <PageHeader
        title="Backtesting studio"
        subtitle="Each split starts flat. Signals use prior closed candles only. Results are historical simulations."
        action={<OriginBadge origin="backtest" />}
      />
      <div className="card grid gap-3 md:grid-cols-3">
        <label>
          <span className="label">Template</span>
          <select className="field" value={template} onChange={(event) => setTemplate(event.target.value)}>
            <option value="momentum">Momentum</option>
            <option value="mean_reversion">Mean reversion</option>
            <option value="trend_following">Trend following</option>
            <option value="portfolio_rebalancing">Portfolio rebalancing</option>
            <option value="correlation_hedging">Correlation and hedging</option>
          </select>
        </label>
        <label>
          <span className="label">Symbols</span>
          <input className="field" value={symbols} onChange={(event) => setSymbols(event.target.value)} />
        </label>
        <label>
          <span className="label">Timeframe</span>
          <select className="field" value={timeframe} onChange={(event) => setTimeframe(event.target.value)}>
            <option>15m</option>
            <option>1h</option>
            <option>1d</option>
          </select>
        </label>
        <label>
          <span className="label">Starting capital</span>
          <input className="field" type="number" value={capital} onChange={(event) => setCapital(Number(event.target.value))} />
        </label>
        <label>
          <span className="label">Fees (bps)</span>
          <input className="field" type="number" value={feeBps} onChange={(event) => setFeeBps(Number(event.target.value))} />
        </label>
        <label>
          <span className="label">Slippage (bps)</span>
          <input className="field" type="number" value={slippageBps} onChange={(event) => setSlippageBps(Number(event.target.value))} />
        </label>
        <label>
          <span className="label">Start date</span>
          <input className="field" type="date" value={start} onChange={(event) => setStart(event.target.value)} />
        </label>
        <label>
          <span className="label">End date</span>
          <input className="field" type="date" value={end} onChange={(event) => setEnd(event.target.value)} />
        </label>
        <button className="btn-primary self-end" disabled={busy} onClick={() => void run()}>
          {busy ? 'Running…' : 'Run backtest'}
        </button>
      </div>
      <p className="mt-3 text-xs text-mute">Train 60% · validation 20% · out-of-sample 20%. The engine applies this split on the selected date range.</p>
      {error ? <div className="mt-4"><ErrorState message={error} /></div> : null}
      {result ? (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap gap-2">
            {['full', 'train', 'validation', 'out_of_sample'].map((item) => (
              <button key={item} className={split === item ? 'btn-primary' : 'btn-secondary'} onClick={() => setSplit(item)}>
                {item.replaceAll('_', ' ')}
              </button>
            ))}
          </div>
          <div className="grid gap-3 md:grid-cols-4">
            <div className="card"><div className="text-xs text-mute">Return</div><div className="font-semibold">{metrics.total_return == null ? '—' : `${(Number(metrics.total_return) * 100).toFixed(2)}%`}</div></div>
            <div className="card"><div className="text-xs text-mute">Sharpe</div><div className="font-semibold">{metrics.sharpe == null ? '—' : num(metrics.sharpe)}</div></div>
            <div className="card"><div className="text-xs text-mute">Max drawdown</div><div className="font-semibold">{metrics.max_drawdown == null ? '—' : `${(Number(metrics.max_drawdown) * 100).toFixed(2)}%`}</div></div>
            <div className="card"><div className="text-xs text-mute">Trades</div><div className="font-semibold">{String(metrics.total_trades ?? '—')}</div></div>
          </div>
          <div className="card">
            <h2 className="mb-3 font-semibold">Equity curve · {result.dataSource}</h2>
            <LineChart points={(splitData?.equity || []).map((point: { t: number; equity: number }) => ({ t: point.t, value: point.equity }))} />
          </div>
          <div className="card overflow-x-auto">
            <h2 className="font-semibold">Trades</h2>
            <table className="mt-3 w-full text-left text-sm">
              <thead className="text-mute"><tr><th className="py-2">Symbol</th><th>Side</th><th>Qty</th><th>Price</th><th>Fee</th></tr></thead>
              <tbody>
                {(splitData?.trades || []).slice(0, 50).map((trade: Record<string, unknown>, index: number) => (
                  <tr key={index} className="border-t border-line">
                    <td className="py-2">{String(trade.symbol)}</td>
                    <td>{String(trade.side)}</td>
                    <td>{num(trade.quantity, 4)}</td>
                    <td>{money(Number(trade.price))}</td>
                    <td>{money(Number(trade.fee))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
      <div className="mt-4 card">
        <h2 className="font-semibold">Recent backtests</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {history.map((row) => (
            <li key={String(row.id)} className="flex justify-between border-t border-line pt-2">
              <span>#{String(row.id)} · {String(row.status)}</span>
              <span className="text-mute">{String(row.data_source || '')}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
