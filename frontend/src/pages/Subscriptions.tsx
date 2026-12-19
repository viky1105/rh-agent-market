import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money } from '../api';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '../components/ui';

export function SubscriptionsPage() {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');

  function load() {
    api('/api/subscriptions')
      .then(setData)
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, []);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState />;

  return (
    <div>
      <PageHeader title="Subscriptions" subtitle="Free and premium agent plans. The billing adapter records paper events and does not charge a card." />
      <div className="card">
        <p className="text-sm text-mute">
          Adapter: {data.adapter}. Live charges: {data.liveCharges ? 'on' : 'off'}.
        </p>
        <Link to="/app/marketplace" className="btn-primary mt-3">
          Browse agents
        </Link>
      </div>
      {data.subscriptions.length === 0 ? <div className="mt-4"><EmptyState title="No subscriptions" body="Subscribe from an agent profile." /></div> : null}
      <div className="mt-4 space-y-3">
        {data.subscriptions.map((row: Record<string, unknown>) => (
          <div key={String(row.id)} className="card flex justify-between text-sm">
            <span>
              {String(row.agent_name)} · {String(row.plan)} · {String(row.status)}
            </span>
            <span>{money(Number(row.price_usd))}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 card">
        <h2 className="font-semibold">Billing history</h2>
        {data.billing.length === 0 ? <p className="mt-2 text-sm text-mute">No billing events.</p> : null}
        <ul className="mt-3 space-y-2 text-sm">
          {data.billing.map((row: Record<string, unknown>) => (
            <li key={String(row.id)} className="flex justify-between border-t border-line pt-2">
              <span>
                {String(row.adapter)} · {String(row.status)}
              </span>
              <span>{money(Number(row.amount_usd))}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
