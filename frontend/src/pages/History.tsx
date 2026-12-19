import { useEffect, useMemo, useState } from 'react';
import { api, money } from '../api';
import { ErrorState, LoadingState, PageHeader } from '../components/ui';

export function HistoryPage() {
  const [tab, setTab] = useState<'orders' | 'trades' | 'transactions' | 'logs'>('trades');
  const [symbol, setSymbol] = useState('');
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [trades, setTrades] = useState<Array<Record<string, unknown>>>([]);
  const [transactions, setTransactions] = useState<Array<Record<string, unknown>>>([]);
  const [logs, setLogs] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  function load() {
    setLoading(true);
    Promise.all([
      api<{ orders: Array<Record<string, unknown>> }>('/api/orders'),
      api<{ trades: Array<Record<string, unknown>> }>('/api/trades'),
      api<{ transactions: Array<Record<string, unknown>> }>('/api/transactions'),
      api<{ logs: Array<Record<string, unknown>> }>('/api/execution-logs'),
    ])
      .then(([orderData, tradeData, txData, logData]) => {
        setOrders(orderData.orders);
        setTrades(tradeData.trades);
        setTransactions(txData.transactions);
        setLogs(logData.logs);
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
  }, []);

  const rows = useMemo(() => {
    const source = tab === 'orders' ? orders : tab === 'trades' ? trades : tab === 'transactions' ? transactions : logs;
    if (!symbol) return source;
    return source.filter((row) => String(row.symbol || '').toLowerCase().includes(symbol.toLowerCase()));
  }, [tab, symbol, orders, trades, transactions, logs]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (loading) return <LoadingState />;

  return (
    <div>
      <PageHeader title="Trading history" subtitle="Paper orders, fills, simulated ledger entries, and execution logs." />
      <div className="mb-4 flex flex-wrap gap-2">
        {(['orders', 'trades', 'transactions', 'logs'] as const).map((item) => (
          <button key={item} className={tab === item ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab(item)}>
            {item}
          </button>
        ))}
        <input className="field max-w-xs" placeholder="Filter symbol" value={symbol} onChange={(event) => setSymbol(event.target.value)} />
      </div>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? <p className="text-sm text-mute">No records for this filter.</p> : null}
        <table className="w-full text-left text-sm">
          <tbody>
            {rows.map((row) => (
              <tr key={String(row.id)} className="border-t border-line">
                <td className="py-2 pr-3">{String(row.id)}</td>
                <td className="pr-3">{String(row.symbol || row.kind || row.stage || '')}</td>
                <td className="pr-3">{String(row.side || row.status || row.mode || '')}</td>
                <td className="pr-3">{row.price ? money(Number(row.price)) : String(row.amount || '')}</td>
                <td className="text-mute">{String(row.created_at || row.executed_at || '')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
