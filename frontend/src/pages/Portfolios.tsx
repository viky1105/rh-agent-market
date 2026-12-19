import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, money } from '../api';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '../components/ui';

type Portfolio = { id: number; name: string; cash: number; equity: number; status: string; automationPaused: boolean };

export function PortfoliosPage() {
  const [rows, setRows] = useState<Portfolio[] | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('Satellite paper book');
  const [btc, setBtc] = useState(6000);
  const [eth, setEth] = useState(4000);

  function load() {
    api<{ portfolios: Portfolio[] }>('/api/portfolios')
      .then((data) => setRows(data.portfolios))
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, []);

  async function create(event: FormEvent) {
    event.preventDefault();
    await api('/api/portfolios', {
      method: 'POST',
      body: JSON.stringify({
        name,
        startingCash: 100000,
        targets: [
          { symbol: 'BTC-USD', targetBps: btc, venue: 'crypto_spot' },
          { symbol: 'ETH-USD', targetBps: eth, venue: 'crypto_spot' },
        ],
      }),
    });
    load();
  }

  async function act(id: number, action: string) {
    await api(`/api/portfolios/${id}/${action}`, { method: 'POST' });
    load();
  }

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!rows) return <LoadingState />;

  return (
    <div>
      <PageHeader title="Portfolios" subtitle="Paper books with target allocations. Rebalancing submits paper orders through the risk engine." />
      <form onSubmit={(event) => void create(event)} className="card grid gap-3 md:grid-cols-4">
        <label>
          <span className="label">Name</span>
          <input className="field" value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          <span className="label">BTC target bps</span>
          <input className="field" type="number" value={btc} onChange={(event) => setBtc(Number(event.target.value))} />
        </label>
        <label>
          <span className="label">ETH target bps</span>
          <input className="field" type="number" value={eth} onChange={(event) => setEth(Number(event.target.value))} />
        </label>
        <button className="btn-primary self-end">Create portfolio</button>
      </form>
      {rows.length === 0 ? <div className="mt-4"><EmptyState title="No portfolios" body="Create a paper portfolio to start." /></div> : null}
      <div className="mt-4 space-y-3">
        {rows.map((row) => (
          <div key={row.id} className="card flex flex-wrap items-center justify-between gap-3">
            <div>
              <Link to={`/app/portfolios/${row.id}`} className="font-semibold hover:text-brand">
                {row.name}
              </Link>
              <p className="text-sm text-mute">
                Equity {money(row.equity)} · cash {money(row.cash)} · {row.automationPaused ? 'automation paused' : row.status}
              </p>
            </div>
            <div className="flex gap-2">
              <button className="btn-secondary" onClick={() => void act(row.id, row.automationPaused ? 'resume' : 'pause')}>
                {row.automationPaused ? 'Resume' : 'Pause'}
              </button>
              <button className="btn-primary" onClick={() => void act(row.id, 'rebalance')}>
                Rebalance
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
