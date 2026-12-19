import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { PageHeader } from '../components/ui';

const TEMPLATES = [
  ['momentum', 'Momentum', 'Momentum'],
  ['mean_reversion', 'Mean Reversion', 'Mean Reversion'],
  ['trend_following', 'Trend Following', 'Trend Following'],
  ['portfolio_rebalancing', 'Portfolio Rebalancing', 'Portfolio Rebalancing'],
  ['correlation_hedging', 'Correlation Trading', 'Correlation Trading'],
  ['custom', 'Custom Strategies', 'Custom Strategies'],
];

const DEFAULT_SPEC = `{
  "name": "Custom RSI",
  "symbol": "ETH-USD",
  "timeframe": "1d",
  "indicators": [{ "id": "rsi14", "type": "rsi", "period": 14 }],
  "entry": { "all": [{ "left": "rsi14", "op": "lt", "right": 32 }] },
  "exit": { "any": [{ "left": "rsi14", "op": "gt", "right": 58 }] },
  "target_weight": 0.7,
  "risk": { "stop_loss_bps": 500, "max_leverage": 1, "allow_short": false }
}`;

export function StudioPage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<'simple' | 'advanced'>('simple');
  const [name, setName] = useState('My paper agent');
  const [template, setTemplate] = useState('momentum');
  const [symbols, setSymbols] = useState('BTC-USD');
  const [timeframe, setTimeframe] = useState('1d');
  const [stopLoss, setStopLoss] = useState(800);
  const [takeProfit, setTakeProfit] = useState(0);
  const [maxPosition, setMaxPosition] = useState(0.25);
  const [maxDailyLoss, setMaxDailyLoss] = useState(500);
  const [allocation, setAllocation] = useState(50);
  const [specText, setSpecText] = useState(DEFAULT_SPEC);
  const [message, setMessage] = useState('');
  const [backtest, setBacktest] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  function payload() {
    const category = TEMPLATES.find((item) => item[0] === template)?.[2] || 'Custom Strategies';
    const symbolList = symbols.split(',').map((item) => item.trim()).filter(Boolean);
    const spec = mode === 'advanced' ? JSON.parse(specText) : undefined;
    return {
      name,
      description: 'Created in the Vireo studio. Declarative rules only.',
      category,
      template: mode === 'advanced' ? 'custom' : template,
      symbols: mode === 'advanced' ? [String(spec.symbol || symbolList[0])] : symbolList,
      timeframe,
      params: { target_weight: maxPosition },
      risk: {
        stop_loss_bps: stopLoss || null,
        take_profit_bps: takeProfit || null,
        max_leverage: 1,
        allow_short: false,
        max_daily_loss: maxDailyLoss,
        allocation_bps: allocation * 100,
      },
      spec,
    };
  }

  async function runBacktest() {
    setBusy(true);
    setMessage('');
    try {
      const body = payload();
      const result = await api('/api/backtests', {
        method: 'POST',
        body: JSON.stringify({ ...body, capital: 100000, feeBps: 10, slippageBps: 5 }),
      });
      setBacktest(result);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Backtest failed');
    } finally {
      setBusy(false);
    }
  }

  async function save(deploy: boolean) {
    setBusy(true);
    setMessage('');
    try {
      const created = await api<{ agent: { id: number } }>('/api/agents', { method: 'POST', body: JSON.stringify(payload()) });
      if (deploy) {
        const portfolios = await api<{ portfolios: Array<{ id: number }> }>('/api/portfolios');
        await api(`/api/agents/${created.agent.id}/deploy`, {
          method: 'POST',
          body: JSON.stringify({ portfolioId: portfolios.portfolios[0].id, mode: 'paper' }),
        });
      }
      navigate(deploy ? '/app/agents' : `/app/agents/${created.agent.id}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not save agent');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <PageHeader title="Agent creation studio" subtitle="Simple controls or a declarative JSON spec. The server never executes arbitrary code." />
      <div className="mb-4 flex gap-2">
        <button className={mode === 'simple' ? 'btn-primary' : 'btn-secondary'} onClick={() => setMode('simple')}>
          Simple
        </button>
        <button className={mode === 'advanced' ? 'btn-primary' : 'btn-secondary'} onClick={() => setMode('advanced')}>
          Advanced JSON
        </button>
      </div>
      <div className="card grid gap-4 md:grid-cols-2">
        <label>
          <span className="label">Name</span>
          <input className="field" value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          <span className="label">Timeframe</span>
          <select className="field" value={timeframe} onChange={(event) => setTimeframe(event.target.value)}>
            <option>15m</option>
            <option>1h</option>
            <option>1d</option>
          </select>
        </label>
        {mode === 'simple' ? (
          <>
            <label>
              <span className="label">Strategy</span>
              <select className="field" value={template} onChange={(event) => setTemplate(event.target.value)}>
                {TEMPLATES.map((item) => (
                  <option key={item[0]} value={item[0]}>
                    {item[1]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="label">Assets</span>
              <input className="field" value={symbols} onChange={(event) => setSymbols(event.target.value)} />
            </label>
          </>
        ) : (
          <label className="md:col-span-2">
            <span className="label">Strategy spec</span>
            <textarea className="field min-h-56 font-mono text-xs" value={specText} onChange={(event) => setSpecText(event.target.value)} />
          </label>
        )}
        <label>
          <span className="label">Stop loss (bps)</span>
          <input className="field" type="number" value={stopLoss} onChange={(event) => setStopLoss(Number(event.target.value))} />
        </label>
        <label>
          <span className="label">Take profit (bps)</span>
          <input className="field" type="number" value={takeProfit} onChange={(event) => setTakeProfit(Number(event.target.value))} />
        </label>
        <label>
          <span className="label">Max position weight</span>
          <input className="field" type="number" step="0.05" value={maxPosition} onChange={(event) => setMaxPosition(Number(event.target.value))} />
        </label>
        <label>
          <span className="label">Max daily loss (USD)</span>
          <input className="field" type="number" value={maxDailyLoss} onChange={(event) => setMaxDailyLoss(Number(event.target.value))} />
        </label>
        <label>
          <span className="label">Allocation (%)</span>
          <input className="field" type="number" value={allocation} onChange={(event) => setAllocation(Number(event.target.value))} />
        </label>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button className="btn-secondary" disabled={busy} onClick={() => void runBacktest()}>
          Run backtest
        </button>
        <button className="btn-secondary" disabled={busy} onClick={() => void save(false)}>
          Save agent
        </button>
        <button className="btn-primary" disabled={busy} onClick={() => void save(true)}>
          Save and deploy paper
        </button>
      </div>
      {message ? <p className="mt-3 text-sm text-danger">{message}</p> : null}
      {backtest ? (
        <div className="mt-4 card">
          <h2 className="font-semibold">Inline backtest</h2>
          <p className="mt-1 text-sm text-mute">Origin: backtest · {backtest.dataSource}</p>
          <p className="mt-2 text-sm">
            Full-sample return{' '}
            {backtest.splits?.full?.metrics?.total_return == null
              ? '—'
              : `${(Number(backtest.splits.full.metrics.total_return) * 100).toFixed(2)}%`}
          </p>
        </div>
      ) : null}
    </div>
  );
}
