import { useEffect, useState } from 'react';
import { api, money } from '../api';
import { useAuth } from '../auth';
import { ErrorState, LoadingState, PageHeader } from '../components/ui';

export function DeveloperPage() {
  const { user, refresh } = useAuth();
  const [keys, setKeys] = useState<Array<Record<string, unknown>>>([]);
  const [strategies, setStrategies] = useState<Array<Record<string, unknown>>>([]);
  const [revenue, setRevenue] = useState<any>(null);
  const [adminRows, setAdminRows] = useState<Array<Record<string, unknown>>>([]);
  const [name, setName] = useState('Studio key');
  const [strategyName, setStrategyName] = useState('Submitted RSI spec');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);

  async function load() {
    setError('');
    try {
      if (user?.role === 'developer' || user?.role === 'admin') {
        const [keyData, strategyData, revenueData] = await Promise.all([
          api<{ keys: Array<Record<string, unknown>> }>('/api/developer/keys'),
          api<{ strategies: Array<Record<string, unknown>> }>('/api/developer/strategies'),
          api('/api/developer/revenue'),
        ]);
        setKeys(keyData.keys);
        setStrategies(strategyData.strategies);
        setRevenue(revenueData);
      }
      if (user?.role === 'admin') {
        const admin = await api<{ strategies: Array<Record<string, unknown>> }>('/api/admin/strategies');
        setAdminRows(admin.strategies);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load developer data');
    } finally {
      setReady(true);
    }
  }

  useEffect(() => {
    void load();
  }, [user?.role]);

  if (!ready) return <LoadingState />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;

  return (
    <div>
      <PageHeader title="Developer dashboard" subtitle="Register, manage API keys, submit declarative strategies, and track paper creator revenue." />
      {user?.role === 'user' ? (
        <button
          className="btn-primary"
          onClick={() =>
            void api('/api/developer/register', { method: 'POST' }).then(async () => {
              await refresh();
            })
          }
        >
          Register as developer
        </button>
      ) : null}
      {user?.role !== 'user' ? (
        <>
          <div className="card mt-4">
            <h2 className="font-semibold">API keys</h2>
            <div className="mt-3 flex gap-2">
              <input className="field" value={name} onChange={(event) => setName(event.target.value)} />
              <button
                className="btn-primary"
                onClick={() =>
                  void api<{ key: string }>('/api/developer/keys', { method: 'POST', body: JSON.stringify({ name }) }).then((result) => {
                    setSecret(result.key);
                    void load();
                  })
                }
              >
                Create key
              </button>
            </div>
            {secret ? <p className="mt-3 break-all text-sm">Copy now: {secret}</p> : null}
            <ul className="mt-3 space-y-2 text-sm">
              {keys.map((key) => (
                <li key={String(key.id)} className="flex justify-between border-t border-line pt-2">
                  <span>
                    {String(key.name)} · {String(key.prefix)} · {key.revoked ? 'revoked' : 'active'}
                  </span>
                  <button className="text-danger" onClick={() => void api(`/api/developer/keys/${key.id}`, { method: 'DELETE' }).then(() => load())}>
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="card mt-4">
            <h2 className="font-semibold">Strategy submission</h2>
            <div className="mt-3 flex gap-2">
              <input className="field" value={strategyName} onChange={(event) => setStrategyName(event.target.value)} />
              <button
                className="btn-primary"
                onClick={() =>
                  void api('/api/developer/strategies', {
                    method: 'POST',
                    body: JSON.stringify({
                      name: strategyName,
                      category: 'Custom Strategies',
                      spec: { template: 'custom', symbol: 'ETH-USD', note: 'Declarative submission' },
                    }),
                  }).then(() => load())
                }
              >
                Submit for review
              </button>
            </div>
            <ul className="mt-3 space-y-2 text-sm">
              {strategies.map((row) => (
                <li key={String(row.id)} className="border-t border-line pt-2">
                  {String(row.name)} · {String(row.status)} · version tracked by review status
                </li>
              ))}
            </ul>
          </div>
          <div className="card mt-4">
            <h2 className="font-semibold">Creator revenue</h2>
            <p className="mt-2 text-sm text-mute">{revenue?.note}</p>
            <p className="mt-2 text-xl font-semibold">{money(revenue?.accruedUsd || 0)}</p>
          </div>
        </>
      ) : null}
      {user?.role === 'admin' ? (
        <div className="card mt-4">
          <h2 className="font-semibold">Review queue</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {adminRows.map((row) => (
              <li key={String(row.id)} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
                <span>
                  {String(row.name)} · {String(row.status)}
                </span>
                <span className="flex gap-2">
                  <button className="btn-secondary" onClick={() => void api(`/api/admin/strategies/${row.id}/approve`, { method: 'POST' }).then(() => load())}>
                    Approve
                  </button>
                  <button className="btn-secondary" onClick={() => void api(`/api/admin/strategies/${row.id}/reject`, { method: 'POST' }).then(() => load())}>
                    Reject
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
