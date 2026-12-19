import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money, num } from '../api';
import { LineChart } from '../components/Chart';
import { EmptyState, ErrorState, LoadingState, OriginBadge, PageHeader, Stat } from '../components/ui';

type Dashboard = {
  equity: number;
  cash: number;
  pnl: number;
  pnlPct: number;
  dailyPnl: number;
  activeAgents: number;
  emergencyStop: boolean;
  riskExposure: number;
  positions: Array<{ symbol: string; quantity: number; marketValue: number; unrealizedPnl: number }>;
  trades: Array<Record<string, unknown>>;
  logs: Array<Record<string, unknown>>;
  allocation: Array<{ symbol: string; pct: number }>;
  equityCurve: Array<{ t: number; equity: number }>;
  deployments: Array<{ id: number; agent_name: string; status: string; mode: string }>;
};

export function DashboardPage() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function load() {
    setError('');
    api<Dashboard>('/api/dashboard')
      .then(setData)
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
    const token = localStorage.getItem('vireo_token');
    if (!token) return;
    const apiOrigin = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
    const wsOrigin = apiOrigin
      ? apiOrigin.replace(/^http/, 'ws')
      : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
    const socket = new WebSocket(`${wsOrigin}/ws?token=${token}`);
    socket.onmessage = () => load();
    return () => socket.close();
  }, []);

  async function stop() {
    setBusy(true);
    try {
      await api('/api/account/emergency-stop', { method: 'POST' });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Emergency stop failed');
    } finally {
      setBusy(false);
    }
  }

  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState label="Loading paper dashboard" />;

  return (
    <div>
      <PageHeader
        title="Dashboard"
        subtitle="Paper portfolio value and agent activity. Figures are not live brokerage performance."
        action={
          <button className="btn-danger" disabled={busy || data.emergencyStop} onClick={() => void stop()}>
            {data.emergencyStop ? 'Emergency stop active' : 'Emergency stop'}
          </button>
        }
      />
      <div className="mb-4">
        <OriginBadge origin="paper" />
      </div>
      {error ? <p className="mb-4 text-sm text-danger">{error}</p> : null}
      <div className="grid gap-4 md:grid-cols-4">
        <Stat label="Portfolio value" value={money(data.equity)} hint="Paper equity" />
        <Stat label="PnL" value={money(data.pnl)} hint={`${(data.pnlPct * 100).toFixed(2)}% vs starting paper cash`} />
        <Stat label="Daily performance" value={money(data.dailyPnl)} hint="Change versus the prior day on the paper curve" />
        <Stat label="Active agents" value={String(data.activeAgents)} hint={`Gross exposure ${(data.riskExposure * 100).toFixed(2)}% of equity`} />
      </div>

      <div className="mt-4 card">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Paper equity</h2>
          <span className="text-xs text-mute">Reconstructed from paper trades and current marks</span>
        </div>
        {data.equityCurve.length > 1 ? (
          <LineChart points={data.equityCurve.map((point) => ({ t: point.t, value: point.equity }))} />
        ) : (
          <EmptyState title="No paper history yet" body="Place a paper trade or deploy an agent to start the equity curve." />
        )}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="card">
          <h2 className="font-semibold">Open positions</h2>
          {data.positions.length === 0 ? (
            <p className="mt-3 text-sm text-mute">No open paper positions.</p>
          ) : (
            <table className="mt-3 w-full text-left text-sm">
              <thead className="text-mute">
                <tr>
                  <th className="py-2 font-medium">Symbol</th>
                  <th className="font-medium">Qty</th>
                  <th className="font-medium">Value</th>
                </tr>
              </thead>
              <tbody>
                {data.positions.map((position) => (
                  <tr key={position.symbol} className="border-t border-line">
                    <td className="py-2">{position.symbol}</td>
                    <td>{num(position.quantity, 4)}</td>
                    <td>{money(position.marketValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="card">
          <h2 className="font-semibold">Asset allocation</h2>
          <div className="mt-3 space-y-2">
            {data.allocation.map((row) => (
              <div key={row.symbol}>
                <div className="flex justify-between text-sm">
                  <span>{row.symbol}</span>
                  <span>{(row.pct * 100).toFixed(1)}%</span>
                </div>
                <div className="mt-1 h-2 rounded-full bg-line">
                  <div className="h-2 rounded-full bg-brand" style={{ width: `${Math.min(100, row.pct * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="card">
          <h2 className="font-semibold">Recent transactions</h2>
          {data.trades.length === 0 ? <p className="mt-3 text-sm text-mute">No paper fills yet.</p> : null}
          <ul className="mt-3 space-y-2 text-sm">
            {data.trades.map((trade) => (
              <li key={String(trade.id)} className="flex justify-between border-t border-line pt-2">
                <span>
                  {String(trade.side)} {String(trade.symbol)}
                </span>
                <span>{money(Number(trade.price))}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="card">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Agent activity</h2>
            <Link to="/app/agents" className="text-sm text-brand">
              Manage
            </Link>
          </div>
          {data.deployments.length === 0 ? <p className="mt-3 text-sm text-mute">No agents deployed.</p> : null}
          <ul className="mt-3 space-y-2 text-sm">
            {data.deployments.map((deployment) => (
              <li key={deployment.id} className="flex justify-between border-t border-line pt-2">
                <span>{deployment.agent_name}</span>
                <span className="text-mute">
                  {deployment.mode} · {deployment.status}
                </span>
              </li>
            ))}
          </ul>
          {data.logs.length > 0 ? (
            <ul className="mt-4 space-y-2 text-xs text-mute">
              {data.logs.map((log) => (
                <li key={String(log.id)}>
                  {String(log.stage)} · {String(log.decision)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </div>
  );
}
