import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, money, num } from '../api';
import { LineChart } from '../components/Chart';
import { ErrorState, LoadingState, OriginBadge, PageHeader } from '../components/ui';

export function PortfolioDetailPage() {
  const { id } = useParams();
  const [data, setData] = useState<any>(null);
  const [dash, setDash] = useState<any>(null);
  const [error, setError] = useState('');

  function load() {
    Promise.all([api(`/api/portfolios/${id}`), api('/api/dashboard')])
      .then(([portfolio, dashboard]) => {
        setData(portfolio);
        setDash(dashboard);
      })
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, [id]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState />;

  return (
    <div>
      <PageHeader title={data.portfolio.name} subtitle="Target versus actual weights on the paper book." action={<OriginBadge origin="paper" />} />
      <div className="grid gap-4 md:grid-cols-3">
        <div className="card">
          <div className="text-xs text-mute">Equity</div>
          <div className="mt-1 text-2xl font-semibold">{money(data.portfolio.equity)}</div>
        </div>
        <div className="card">
          <div className="text-xs text-mute">Cash</div>
          <div className="mt-1 text-2xl font-semibold">{money(data.portfolio.cash)}</div>
        </div>
        <div className="card">
          <div className="text-xs text-mute">Automation</div>
          <div className="mt-1 text-2xl font-semibold">{data.portfolio.automationPaused ? 'Paused' : 'Active'}</div>
        </div>
      </div>
      <div className="mt-4 card">
        <h2 className="mb-3 font-semibold">Paper performance</h2>
        {dash?.equityCurve?.length > 1 ? <LineChart points={dash.equityCurve.map((point: { t: number; equity: number }) => ({ t: point.t, value: point.equity }))} /> : <p className="text-sm text-mute">No curve yet.</p>}
      </div>
      <div className="mt-4 card overflow-x-auto">
        <h2 className="font-semibold">Drift</h2>
        <table className="mt-3 w-full text-left text-sm">
          <thead className="text-mute">
            <tr>
              <th className="py-2">Symbol</th>
              <th>Target</th>
              <th>Actual</th>
              <th>Drift</th>
            </tr>
          </thead>
          <tbody>
            {data.targets.map((row: { symbol: string; targetBps: number; actualBps: number; driftBps: number }) => (
              <tr key={row.symbol} className="border-t border-line">
                <td className="py-2">{row.symbol}</td>
                <td>{(row.targetBps / 100).toFixed(1)}%</td>
                <td>{(row.actualBps / 100).toFixed(1)}%</td>
                <td className={Math.abs(row.driftBps) > 500 ? 'text-warn' : ''}>{(row.driftBps / 100).toFixed(1)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.targets.length === 0 ? <p className="mt-2 text-sm text-mute">No target allocations on this portfolio.</p> : null}
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="card">
          <h2 className="font-semibold">Positions</h2>
          {data.positions.length === 0 ? <p className="mt-2 text-sm text-mute">Flat.</p> : null}
          <ul className="mt-3 space-y-2 text-sm">
            {data.positions.map((position: { symbol: string; quantity: number; marketValue: number }) => (
              <li key={position.symbol} className="flex justify-between border-t border-line pt-2">
                <span>{position.symbol}</span>
                <span>
                  {num(position.quantity, 4)} · {money(position.marketValue)}
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div className="card">
          <h2 className="font-semibold">Risk limits</h2>
          <pre className="mt-3 overflow-x-auto text-xs text-mute">{JSON.stringify(data.riskLimits, null, 2)}</pre>
          <h3 className="mt-4 font-semibold">Assigned agents</h3>
          {data.deployments.length === 0 ? <p className="mt-2 text-sm text-mute">None assigned.</p> : null}
          <ul className="mt-2 space-y-1 text-sm">
            {data.deployments.map((row: { id: number; agent_id: number; status: string; mode: string }) => (
              <li key={row.id}>
                Agent {row.agent_id} · {row.mode} · {row.status}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
