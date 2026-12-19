import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, money, num } from '../api';
import { useAuth } from '../auth';
import { LineChart } from '../components/Chart';
import { ErrorState, LoadingState, OriginBadge, PageHeader } from '../components/ui';

type Metrics = Record<string, number | string | null>;

export function AgentProfilePage({ publicView = false }: { publicView?: boolean }) {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'backtest' | 'paper' | 'live'>('backtest');
  const [split, setSplit] = useState('full');
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [portfolioId, setPortfolioId] = useState<number | null>(null);

  function load() {
    api(`/api/agents/${id}`)
      .then(setData)
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
    if (user) {
      api<{ portfolios: Array<{ id: number }> }>('/api/portfolios')
        .then((result) => setPortfolioId(result.portfolios[0]?.id ?? null))
        .catch(() => undefined);
    }
  }, [id, user]);

  async function act(path: string, body?: unknown) {
    setMessage('');
    try {
      const result = await api<Record<string, unknown>>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
      setMessage(typeof result.note === 'string' ? result.note : 'Saved');
      load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Action failed');
    }
  }

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState label="Loading agent" />;

  const agent = data.agent;
  const backtest = agent.backtest;
  const splitData = backtest?.splits?.[split];
  const metrics: Metrics = splitData?.metrics || agent.performance.find((row: { origin: string }) => row.origin === 'backtest')?.metrics || {};
  const paper = agent.performance.find((row: { origin: string }) => row.origin === 'paper');
  const equity = (splitData?.equity || []) as Array<{ t: number; equity: number }>;

  const body = (
    <div>
      <PageHeader
        title={agent.name}
        subtitle={agent.description}
        action={<OriginBadge origin={tab === 'live' ? 'live' : tab} />}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {(['backtest', 'paper', 'live'] as const).map((item) => (
          <button key={item} className={tab === item ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab(item)}>
            {item === 'backtest' ? 'Backtest' : item === 'paper' ? 'Paper' : 'Live'}
          </button>
        ))}
      </div>
      {message ? <p className="mb-4 text-sm text-mute">{message}</p> : null}

      {tab === 'live' ? (
        <div className="card">
          <h2 className="font-semibold">Live trading is disabled</h2>
          <p className="mt-2 text-sm text-mute">{data.live.reason}</p>
        </div>
      ) : null}

      {tab === 'paper' ? (
        <div className="card">
          <h2 className="font-semibold">Paper performance</h2>
          {paper ? (
            <pre className="mt-3 overflow-x-auto text-xs">{JSON.stringify(paper.metrics, null, 2)}</pre>
          ) : (
            <p className="mt-2 text-sm text-mute">No paper track record has been recorded for this agent yet. Deploy it to a paper portfolio to start one.</p>
          )}
        </div>
      ) : null}

      {tab === 'backtest' ? (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            {['full', 'train', 'validation', 'out_of_sample'].map((item) => (
              <button key={item} className={split === item ? 'btn-primary' : 'btn-secondary'} onClick={() => setSplit(item)}>
                {item.replaceAll('_', ' ')}
              </button>
            ))}
          </div>
          <div className="grid gap-3 md:grid-cols-4">
            {[
              ['Total return', metrics.total_return == null ? '—' : `${(Number(metrics.total_return) * 100).toFixed(2)}%`],
              ['Realized PnL', money(Number(metrics.realized_pnl))],
              ['Unrealized PnL', money(Number(metrics.unrealized_pnl))],
              ['Max drawdown', metrics.max_drawdown == null ? '—' : `${(Number(metrics.max_drawdown) * 100).toFixed(2)}%`],
              ['Sharpe', metrics.sharpe == null ? '—' : num(metrics.sharpe)],
              ['Win rate', metrics.win_rate == null ? '—' : `${(Number(metrics.win_rate) * 100).toFixed(1)}%`],
              ['Profit factor', metrics.profit_factor == null ? '—' : num(metrics.profit_factor)],
              ['Avg holding', metrics.avg_holding_period_bars == null ? '—' : `${num(metrics.avg_holding_period_bars)} bars`],
              ['Fees', money(Number(metrics.fees))],
              ['Trades', String(metrics.total_trades ?? '—')],
              ['Benchmark', metrics.benchmark_return == null ? '—' : `${(Number(metrics.benchmark_return) * 100).toFixed(2)}%`],
              ['Data', String(backtest?.dataSource || 'unavailable')],
            ].map(([label, value]) => (
              <div key={label} className="card">
                <div className="text-xs text-mute">{label}</div>
                <div className="mt-1 font-semibold">{value}</div>
              </div>
            ))}
          </div>
          <div className="mt-4 card">
            <h2 className="mb-3 font-semibold">Backtest equity</h2>
            {equity.length > 1 ? <LineChart points={equity.map((point) => ({ t: point.t, value: point.equity }))} /> : <p className="text-sm text-mute">Backtest equity is not available yet.</p>}
          </div>
          <div className="mt-4 card overflow-x-auto">
            <h2 className="font-semibold">Backtest trades</h2>
            <table className="mt-3 w-full text-left text-sm">
              <thead className="text-mute">
                <tr>
                  <th className="py-2">Symbol</th>
                  <th>Side</th>
                  <th>Qty</th>
                  <th>Price</th>
                </tr>
              </thead>
              <tbody>
                {(splitData?.trades || []).slice(0, 40).map((trade: Record<string, unknown>, index: number) => (
                  <tr key={index} className="border-t border-line">
                    <td className="py-2">{String(trade.symbol)}</td>
                    <td>{String(trade.side)}</td>
                    <td>{num(trade.quantity, 4)}</td>
                    <td>{money(Number(trade.price))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <div className="mt-4 card">
        <h2 className="font-semibold">Controls</h2>
        {!user ? (
          <p className="mt-2 text-sm text-mute">
            <Link className="text-brand" to="/login">
              Connect Wallet
            </Link>{' '}
            to subscribe or deploy this agent to paper trading.
          </p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="btn-secondary" onClick={() => void act(`/api/agents/${agent.id}/subscribe`, { plan: 'free' })}>
              Subscribe free
            </button>
            <button className="btn-secondary" onClick={() => void act(`/api/agents/${agent.id}/subscribe`, { plan: 'premium' })}>
              Subscribe premium
            </button>
            <button
              className="btn-primary"
              disabled={!portfolioId}
              onClick={() => void act(`/api/agents/${agent.id}/deploy`, { portfolioId, mode: 'paper' })}
            >
              Deploy paper
            </button>
            <button className="btn-secondary" onClick={() => navigate('/app/agents')}>
              Manage deployments
            </button>
          </div>
        )}
      </div>

      <div className="mt-4 card">
        <h2 className="font-semibold">Execution logs</h2>
        {data.logs.length === 0 ? <p className="mt-2 text-sm text-mute">No execution logs for this agent yet.</p> : null}
        <ul className="mt-3 space-y-2 text-sm">
          {data.logs.map((log: Record<string, unknown>) => (
            <li key={String(log.id)} className="border-t border-line pt-2">
              {String(log.stage)} · {String(log.decision)} · {String(log.created_at)}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );

  if (publicView) {
    return (
      <div className="min-h-screen bg-canvas px-4 py-6">
        <Link to="/" className="mb-4 inline-flex items-center gap-2">
          <img src="/logo.jpg" alt="vhand" className="h-8 w-8 object-contain" />
          <span className="font-semibold">vhand</span>
        </Link>
        {body}
      </div>
    );
  }
  return body;
}
