import { useEffect, useState } from 'react';
import { api } from '../api';
import { ErrorState, LoadingState, PageHeader } from '../components/ui';

const TESTNET = {
  chainId: '0xb626',
  chainName: 'Robinhood Chain Testnet',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: ['https://rpc.testnet.chain.robinhood.com'],
  blockExplorerUrls: ['https://explorer.testnet.chain.robinhood.com'],
};

export function WalletPage() {
  const [data, setData] = useState<any>(null);
  const [deployments, setDeployments] = useState<any[]>([]);
  const [address, setAddress] = useState('');
  const [chainId, setChainId] = useState('');
  const [balance, setBalance] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  function load() {
    Promise.all([api('/api/wallets'), api<{ deployments: any[] }>('/api/deployments')])
      .then(([wallets, deps]) => {
        setData(wallets);
        setDeployments(deps.deployments);
      })
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, []);

  async function connect() {
    setMessage('');
    if (!window.ethereum) {
      setMessage('No injected wallet found. Use demo wallet mode instead.');
      return;
    }
    const accounts = (await window.ethereum.request({ method: 'eth_requestAccounts' })) as string[];
    const next = accounts[0];
    setAddress(next);
    const chain = (await window.ethereum.request({ method: 'eth_chainId' })) as string;
    setChainId(chain);
    const raw = (await window.ethereum.request({ method: 'eth_getBalance', params: [next, 'latest'] })) as string;
    setBalance((Number.parseInt(raw, 16) / 1e18).toFixed(6));
    await api('/api/wallets', { method: 'POST', body: JSON.stringify({ address: next, chainId: Number.parseInt(chain, 16) || 46630, walletType: 'injected' }) });
    load();
  }

  async function switchNetwork() {
    if (!window.ethereum) {
      setMessage('No injected wallet found.');
      return;
    }
    try {
      await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: TESTNET.chainId }] });
    } catch {
      await window.ethereum.request({ method: 'wallet_addEthereumChain', params: [TESTNET] });
    }
    const chain = (await window.ethereum.request({ method: 'eth_chainId' })) as string;
    setChainId(chain);
  }

  async function signIn() {
    if (!window.ethereum || !address) return;
    const nonce = await api<{ nonce: string; message: string }>('/api/auth/wallet/nonce', { method: 'POST', body: JSON.stringify({ address }) });
    const signature = (await window.ethereum.request({ method: 'personal_sign', params: [nonce.message, address] })) as string;
    await api('/api/auth/wallet/verify', { method: 'POST', body: JSON.stringify({ address, signature, nonce: nonce.nonce }) });
    setMessage('Wallet signature verified.');
  }

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState />;

  return (
    <div>
      <PageHeader title="Wallet settings" subtitle="Robinhood Chain testnet 46630. Private keys and seed phrases are never stored." />
      <div className="card flex flex-wrap gap-2">
        <button className="btn-primary" onClick={() => void connect()}>
          Connect MetaMask
        </button>
        <button className="btn-secondary" onClick={() => void switchNetwork()}>
          Switch to testnet 46630
        </button>
        <button className="btn-secondary" onClick={() => void signIn()}>
          Sign wallet message
        </button>
        <button
          className="btn-secondary"
          onClick={() =>
            void api('/api/wallets/demo', { method: 'POST' }).then((result: any) => {
              setMessage(result.note);
              load();
            })
          }
        >
          Create demo wallet
        </button>
      </div>
      {message ? <p className="mt-3 text-sm text-mute">{message}</p> : null}
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <div className="card"><div className="text-xs text-mute">Address</div><div className="mt-1 break-all text-sm">{address || data.wallets[0]?.address || 'Not connected'}</div></div>
        <div className="card"><div className="text-xs text-mute">Network</div><div className="mt-1 text-sm">{chainId || `stored chain ${data.chainId}`}</div></div>
        <div className="card"><div className="text-xs text-mute">Balance</div><div className="mt-1 text-sm">{balance ? `${balance} ETH` : 'Connect a wallet to read testnet ETH'}</div></div>
      </div>
      <div className="mt-4 card">
        <h2 className="font-semibold">Smart accounts</h2>
        {data.smartAccounts.length === 0 ? <p className="mt-2 text-sm text-mute">Connect a wallet to create a local ERC-4337 preview address.</p> : null}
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
