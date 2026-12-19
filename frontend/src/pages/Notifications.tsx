import { useEffect, useState } from 'react';
import { api } from '../api';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '../components/ui';

type Note = { id: number; kind: string; title: string; body: string; read_at: string | null; created_at: string };

export function NotificationsPage() {
  const [rows, setRows] = useState<Note[] | null>(null);
  const [error, setError] = useState('');

  function load() {
    api<{ notifications: Note[] }>('/api/notifications')
      .then((data) => setRows(data.notifications))
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, []);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!rows) return <LoadingState />;

  return (
    <div>
      <PageHeader
        title="Notifications"
        subtitle="Risk alerts, agent events, and system notices."
        action={
          <button className="btn-secondary" onClick={() => void api('/api/notifications/read-all', { method: 'POST' }).then(load)}>
            Mark all read
          </button>
        }
      />
      {rows.length === 0 ? <EmptyState title="No notifications" body="Agent and risk events will show up here." /> : null}
      <div className="space-y-3">
        {rows.map((row) => (
          <div key={row.id} className={`card ${row.read_at ? 'opacity-70' : ''}`}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase text-brand">{row.kind}</div>
                <h2 className="mt-1 font-semibold">{row.title}</h2>
                <p className="mt-1 text-sm text-mute">{row.body}</p>
              </div>
              {!row.read_at ? (
                <button className="btn-secondary" onClick={() => void api(`/api/notifications/${row.id}/read`, { method: 'POST' }).then(load)}>
                  Mark read
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
