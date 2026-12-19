import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight, ShieldCheck, SlidersHorizontal, Workflow } from 'lucide-react';
import { api, num } from '../api';
import { useAuth } from '../auth';
import { ErrorState, LoadingState, OriginBadge } from '../components/ui';
import { shortenAddress } from '../wallet';

type Agent = {
  id: number;
  name: string;
  category: string;
  description: string;
  listing: { tagline: string; featured: boolean } | null;
  performance: Array<{ origin: string; metrics: Record<string, number | null> }>;
};

export function LandingPage() {
  const { user, walletAddress } = useAuth();
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<{ agents: Agent[] }>('/api/marketplace?sort=return')
      .then((data) => setAgents(data.agents.slice(0, 3)))
      .catch((err: Error) => setError(err.message));
  }, []);

  return (
    <div className="min-h-screen bg-white">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5">
        <Link to="/" className="flex items-center gap-3">
          <img src="/logo.jpg" alt="vhand" className="h-10 w-10 object-contain" />
          <span className="text-lg font-semibold">vhand</span>
        </Link>
        <div className="flex items-center gap-3">
          {user ? (
            <Link to="/app" className="text-sm font-medium text-ink">
              {walletAddress ? shortenAddress(walletAddress) : 'Open app'}
            </Link>
          ) : (
            <Link to="/login" className="btn-secondary">
              Connect Wallet
            </Link>
          )}
          <Link to="/app/marketplace" className="btn-primary">
            Explore Agents
          </Link>
        </div>
      </header>

      <section className="mx-auto grid max-w-6xl gap-10 px-5 py-16 lg:grid-cols-[1.2fr_0.8fr] lg:items-center">
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
          <p className="text-sm font-semibold text-brand">Robinhood Chain testnet · paper trading</p>
          <h1 className="mt-4 max-w-xl text-4xl font-semibold tracking-tight text-ink sm:text-5xl">Your portfolio. Your agents. Your strategy.</h1>
          <p className="mt-5 max-w-xl text-lg text-mute">
            Discover, deploy and manage autonomous AI agents that work within your financial goals and permissions.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/app/marketplace" className="btn-primary">
              Explore Agents <ArrowRight size={16} />
            </Link>
            <Link to="/app/studio" className="btn-secondary">
              Build Your Agent
            </Link>
          </div>
        </motion.div>
        <div className="card">
          <img src="/logo.jpg" alt="vhand mark" className="mx-auto h-40 w-40 object-contain" />
          <p className="mt-4 text-center text-sm text-mute">
            Agents propose trades. A deterministic risk engine decides whether a paper or testnet order may proceed. Agents cannot withdraw funds.
          </p>
        </div>
      </section>

      <section className="border-y border-line bg-canvas">
        <div className="mx-auto grid max-w-6xl gap-4 px-5 py-12 md:grid-cols-3">
          {[
            { icon: Workflow, title: 'Marketplace', body: 'Compare agents by backtest return, Sharpe ratio, and drawdown. Paper results stay labeled separately.' },
            { icon: SlidersHorizontal, title: 'Your limits', body: 'Set trade size, daily loss, leverage, and session-key permissions before an agent can act.' },
            { icon: ShieldCheck, title: 'Hard stop', body: 'Emergency stop pauses agents, cancels open paper orders, and revokes session permissions.' },
          ].map((item) => (
            <div key={item.title} className="card">
              <item.icon className="text-brand" size={20} />
              <h2 className="mt-3 font-semibold">{item.title}</h2>
              <p className="mt-2 text-sm text-mute">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 py-14">
        <h2 className="text-2xl font-semibold">How it works</h2>
        <ol className="mt-6 grid gap-4 md:grid-cols-4">
          {['Choose or build an agent', 'Backtest the rules', 'Deploy to a paper portfolio', 'Review every decision log'].map((step, index) => (
            <li key={step} className="card">
              <div className="text-sm font-semibold text-brand">0{index + 1}</div>
              <div className="mt-2 font-medium">{step}</div>
            </li>
          ))}
        </ol>
      </section>

      <section className="mx-auto max-w-6xl px-5 pb-16">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-2xl font-semibold">Featured agents</h2>
          <OriginBadge origin="backtest" />
        </div>
        {error ? <ErrorState message={error} /> : null}
        {!agents && !error ? <LoadingState label="Loading marketplace" /> : null}
        {agents && agents.length === 0 ? <p className="text-sm text-mute">The marketplace is still seeding. Refresh in a moment.</p> : null}
        <div className="grid gap-4 md:grid-cols-3">
          {agents?.map((agent) => {
            const metrics = agent.performance.find((row) => row.origin === 'backtest')?.metrics;
            return (
              <Link key={agent.id} to={`/agents/${agent.id}`} className="card block hover:border-brand">
                <div className="text-xs font-semibold text-brand">{agent.category}</div>
                <h3 className="mt-2 font-semibold">{agent.name}</h3>
                <p className="mt-2 text-sm text-mute">{agent.listing?.tagline || agent.description}</p>
                <div className="mt-4 flex justify-between text-sm">
                  <span className="text-mute">Backtest return</span>
                  <span className="font-semibold">{metrics?.total_return == null ? 'Pending' : `${(Number(metrics.total_return) * 100).toFixed(2)}%`}</span>
                </div>
                <div className="mt-1 flex justify-between text-sm">
                  <span className="text-mute">Sharpe</span>
                  <span>{metrics?.sharpe == null ? '—' : num(metrics.sharpe)}</span>
                </div>
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}
