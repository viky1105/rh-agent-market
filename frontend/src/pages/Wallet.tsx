import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { ErrorState, LoadingState, PageHeader } from '../components/ui';
import { shortenAddress, TESTNET_CHAIN_ID } from '../wallet';

export function WalletPage() {
  const { walletAddress, chainId, switchToTestnet, wallets } = useAuth();
  const [data, setData] = useState<any>(null);
  const [deployments, setDeployments] = useState<any[]>([]);
  const [balance, setBalance] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  function load() {
    Promise.all([api('/api/wallets'), api<{ deployments: any[] }>('/api/deployments')])
      .then(([walletsResponse, deps]) => {
        setData(walletsResponse);
        setDeployments(deps.deployments);
      })
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    const provider = wallets[0]?.provider || window.ethereum;
    const address = walletAddress;
    if (!provider || !address) return;
    void provider
      .request({ method: 'eth_getBalance', params: [address, 'latest'] })
      .then((raw) => setBalance((Number.parseInt(String(raw), 16) / 1e18).toFixed(6)))
      .catch(() => setBalance(''));
  }, [walletAddress, chainId, wallets]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState />;

  const address = walletAddress || data.wallets[0]?.address || '';

  return (
    <div>
      <PageHeader title="Wallet settings" subtitle="Robinhood Chain testnet 46630. Private keys and seed phrases are never stored." />
      <div className="card flex flex-wrap gap-2">
        <button className="btn-primary" onClick={() => void switchToTestnet()} type="button">
          Switch or add testnet 46630
        </button>
        <button
          className="btn-secondary"
          onClick={() =>
            void api('/api/wallets/demo', { method: 'POST' }).then((result: any) => {
              setMessage(result.note);
              load();
            })
          }
          type="button"
        >
          Create paper address
        </button>
      </div>
      {message ? <p className="mt-3 text-sm text-mute">{message}</p> : null}
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <div className="card">
          <div className="text-xs text-mute">Address</div>
          <div className="mt-1 break-all text-sm">{address ? shortenAddress(address) : 'Not connected'}</div>
          {address ? <div className="mt-1 break-all text-xs text-mute">{address}</div> : null}
        </div>
        <div className="card">
          <div className="text-xs text-mute">Network</div>
          <div className="mt-1 text-sm">{chainId === TESTNET_CHAIN_ID ? 'Robinhood Chain Testnet (46630)' : chainId ? `Chain ${chainId}` : `stored chain ${data.chainId}`}</div>
        </div>
        <div className="card">
          <div className="text-xs text-mute">Balance</div>
          <div className="mt-1 text-sm">{balance ? `${balance} ETH` : 'Connect a wallet to read ETH'}</div>
        </div>
      </div>
      <div className="mt-4 card">
        <h2 className="font-semibold">Smart accounts</h2>
        {data.smartAccounts.length === 0 ? <p className="mt-2 text-sm text-mute">A local ERC-4337 preview address is created with the signed-in wallet.</p> : null}
        <ul className="mt-3 space-y-2 text-sm">
          {data.smartAccounts.map((account: { id: number; address: string; deployed: number }) => (
            <li key={account.id} className="break-all border-t border-line pt-2">
              {account.address} · {account.deployed ? 'deployed' : 'undeployed preview'}
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-4 card">
        <h2 className="font-semibold">Session-key permissions</h2>
        {deployments.length === 0 ? <p className="mt-2 text-sm text-mute">Deploy an agent to issue session permissions.</p> : null}
        <ul className="mt-3 space-y-3 text-sm">
          {deployments.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
              <span>
                {row.agentName} · {row.permission?.revokedAt ? 'revoked' : 'active'} · max {row.permission?.maxTradeUsd ?? '—'} USD
              </span>
              <button className="btn-danger" onClick={() => void api(`/api/deployments/${row.id}/permissions/revoke`, { method: 'POST' }).then(load)}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
