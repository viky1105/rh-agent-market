import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '../components/ui';

type Deployment = {
  id: number;
  agentId: number;
  agentName: string;
  category: string;
  mode: string;
  status: string;
  permission: {
    approvedAssets: string[];
    maxTradeUsd: number;
    maxDailySpendUsd: number;
    maxAllocationBps: number;
    maxLeverage: number;
    revokedAt: string | null;
  } | null;
};

export function MyAgentsPage() {
  const [rows, setRows] = useState<Deployment[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [maxTrade, setMaxTrade] = useState(10000);

  function load() {
    api<{ deployments: Deployment[] }>('/api/deployments')
      .then((data) => setRows(data.deployments))
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, []);

  async function action(id: number, name: string) {
    await api(`/api/deployments/${id}/${name}`, { method: 'POST' });
    load();
  }

  async function savePermissions(row: Deployment) {
    await api(`/api/deployments/${row.id}/permissions`, {
      method: 'PUT',
      body: JSON.stringify({
        approvedAssets: row.permission?.approvedAssets || [],
        maxTradeUsd: maxTrade,
        maxDailySpendUsd: Math.max(maxTrade, row.permission?.maxDailySpendUsd || maxTrade),
        maxAllocationBps: row.permission?.maxAllocationBps || 5000,
        maxLeverage: row.permission?.maxLeverage || 1,
      }),
    });
    setEditing(null);
    load();
  }

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!rows) return <LoadingState />;

  return (
    <div>
      <PageHeader title="My agents" subtitle="Pause, resume, stop, or revoke the paper session permissions for each deployment." />
      {rows.length === 0 ? (
        <EmptyState title="No deployed agents" body="Deploy an agent from the marketplace or the creation studio." action={<Link className="btn-primary" to="/app/marketplace">Explore agents</Link>} />
      ) : null}
      <div className="space-y-3">
        {rows.map((row) => (
          <div key={row.id} className="card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <Link to={`/app/agents/${row.agentId}`} className="font-semibold hover:text-brand">
                  {row.agentName}
                </Link>
                <p className="text-sm text-mute">
                  {row.category} · {row.mode} · {row.status}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button className="btn-secondary" onClick={() => void action(row.id, 'pause')}>
                  Pause
                </button>
                <button className="btn-secondary" onClick={() => void action(row.id, 'resume')}>
                  Resume
                </button>
                <button className="btn-secondary" onClick={() => void action(row.id, 'stop')}>
                  Stop
                </button>
                <button className="btn-secondary" onClick={() => setEditing(row.id)}>
                  Permissions
                </button>
                <button
                  className="btn-danger"
                  onClick={() => void api(`/api/deployments/${row.id}/permissions/revoke`, { method: 'POST' }).then(load)}
                >
                  Revoke session
                </button>
              </div>
            </div>
            <p className="mt-3 text-sm text-mute">
              Assets: {(row.permission?.approvedAssets || []).join(', ') || 'none'} · max trade {row.permission?.maxTradeUsd ?? '—'} ·{' '}
              {row.permission?.revokedAt ? 'session revoked' : 'session active'}
            </p>
            {editing === row.id ? (
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <label>
                  <span className="label">Max trade USD</span>
                  <input className="field" type="number" value={maxTrade} onChange={(event) => setMaxTrade(Number(event.target.value))} />
                </label>
                <button className="btn-primary" onClick={() => void savePermissions(row)}>
                  Save permissions
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
