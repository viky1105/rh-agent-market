import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, num } from '../api';
import { EmptyState, ErrorState, LoadingState, OriginBadge, PageHeader } from '../components/ui';

const CATEGORIES = [
  'Momentum',
  'Mean Reversion',
  'Trend Following',
  'Arbitrage',
  'Portfolio Rebalancing',
  'Correlation Trading',
  'Hedging',
  'Long/Short',
  'Volatility Strategies',
  'Custom Strategies',
];

type Agent = {
  id: number;
  name: string;
  category: string;
  description: string;
  listing: { tagline: string } | null;
  performance: Array<{ origin: string; metrics: Record<string, number | null> }>;
};

export function MarketplacePage() {
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [sort, setSort] = useState('return');
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [compare, setCompare] = useState<Agent[] | null>(null);

  function load() {
    setError('');
    const params = new URLSearchParams({ q, category, sort });
    api<{ agents: Agent[] }>(`/api/marketplace?${params}`)
      .then((data) => setAgents(data.agents))
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, [q, category, sort]);

  const selectedAgents = useMemo(() => agents?.filter((agent) => selected.includes(agent.id)) ?? [], [agents, selected]);

  async function runCompare() {
    if (selected.length < 2) return;
    const data = await api<{ agents: Agent[] }>(`/api/agents/compare?ids=${selected.join(',')}`);
    setCompare(data.agents);
  }

  return (
    <div>
      <PageHeader title="Agent marketplace" subtitle="Rankings use stored backtest metrics. They are not live trading results." action={<OriginBadge origin="backtest" />} />
      <div className="card grid gap-3 md:grid-cols-3">
        <input className="field" placeholder="Search agents" value={q} onChange={(event) => setQ(event.target.value)} />
        <select className="field" value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="">All strategies</option>
          {CATEGORIES.map((item) => (
            <option key={item}>{item}</option>
          ))}
        </select>
        <select className="field" value={sort} onChange={(event) => setSort(event.target.value)}>
          <option value="return">Sort by backtest return</option>
          <option value="sharpe">Sort by Sharpe</option>
          <option value="drawdown">Sort by drawdown</option>
        </select>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button className="btn-secondary" disabled={selected.length < 2} onClick={() => void runCompare()}>
          Compare selected
        </button>
        <span className="self-center text-xs text-mute">{selectedAgents.length} selected</span>
      </div>
      {error ? <div className="mt-4"><ErrorState message={error} onRetry={load} /></div> : null}
      {!agents && !error ? <div className="mt-4"><LoadingState /></div> : null}
      {agents && agents.length === 0 ? <div className="mt-4"><EmptyState title="No agents match" body="Clear the search or choose another strategy category." /></div> : null}
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {agents?.map((agent) => {
          const metrics = agent.performance.find((row) => row.origin === 'backtest')?.metrics;
          const checked = selected.includes(agent.id);
          return (
            <div key={agent.id} className="card">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-brand">{agent.category}</div>
                  <Link to={`/app/agents/${agent.id}`} className="mt-1 block text-lg font-semibold hover:text-brand">
                    {agent.name}
                  </Link>
                </div>
                <label className="flex items-center gap-2 text-xs text-mute">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => setSelected((current) => (checked ? current.filter((id) => id !== agent.id) : [...current, agent.id].slice(-4)))}
                  />
                  Compare
                </label>
              </div>
              <p className="mt-2 text-sm text-mute">{agent.listing?.tagline || agent.description}</p>
              <div className="mt-4 grid grid-cols-3 gap-2 text-sm">
                <div>
                  <div className="text-xs text-mute">Return</div>
                  <div className="font-semibold">{metrics?.total_return == null ? '—' : `${(Number(metrics.total_return) * 100).toFixed(2)}%`}</div>
                </div>
                <div>
                  <div className="text-xs text-mute">Sharpe</div>
                  <div className="font-semibold">{metrics?.sharpe == null ? '—' : num(metrics.sharpe)}</div>
                </div>
                <div>
                  <div className="text-xs text-mute">Max DD</div>
                  <div className="font-semibold">{metrics?.max_drawdown == null ? '—' : `${(Number(metrics.max_drawdown) * 100).toFixed(2)}%`}</div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {compare ? (
        <div className="mt-6 card overflow-x-auto">
          <h2 className="font-semibold">Side-by-side backtest comparison</h2>
          <table className="mt-3 w-full text-left text-sm">
            <thead>
              <tr className="text-mute">
                <th className="py-2">Metric</th>
                {compare.map((agent) => (
                  <th key={agent.id}>{agent.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {['total_return', 'sharpe', 'max_drawdown', 'win_rate', 'total_trades'].map((key) => (
                <tr key={key} className="border-t border-line">
                  <td className="py-2">{key}</td>
                  {compare.map((agent) => {
                    const value = agent.performance.find((row) => row.origin === 'backtest')?.metrics?.[key];
                    return <td key={agent.id}>{value == null ? '—' : num(value, 4)}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
