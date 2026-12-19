import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';

export function LoginPage() {
  const { user, wallets, walletsReady, phase, connectError, connectWallet } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (user) navigate('/app', { replace: true });
  }, [user, navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-4">
      <div className="card w-full max-w-md">
        <Link to="/" className="mb-6 flex items-center gap-3">
          <img src="/logo.jpg" alt="vhand" className="h-10 w-10 object-contain" />
          <span className="font-semibold">vhand</span>
        </Link>
        <h1 className="text-2xl font-semibold">Connect Wallet</h1>
        <p className="mt-1 text-sm text-mute">
          Sign in or create a paper-trading account with your wallet. The first signature opens a $100,000 paper portfolio.
        </p>

        {phase === 'connecting' ? <p className="mt-5 text-sm text-ink">Connecting wallet…</p> : null}
        {phase === 'signing' ? <p className="mt-5 text-sm text-ink">Sign message in your wallet to continue</p> : null}

        {wallets.length > 0 ? (
          <div className="mt-5 space-y-2">
            {wallets.map((wallet) => (
              <button
                key={wallet.uuid}
                className="btn-secondary w-full justify-start"
                disabled={phase !== 'idle'}
                onClick={() => void connectWallet(wallet).then(() => navigate('/app')).catch(() => undefined)}
                type="button"
              >
                {wallet.icon ? <img src={wallet.icon} alt="" className="h-5 w-5 rounded" /> : null}
                {wallet.name}
              </button>
            ))}
          </div>
        ) : null}

        {walletsReady && wallets.length === 0 ? (
          <div className="mt-5 rounded-2xl border border-line bg-white p-4 text-sm text-mute">
            <p className="font-medium text-ink">No browser wallet detected</p>
            <p className="mt-2">Install a wallet extension, then refresh this page.</p>
            <div className="mt-3 flex flex-wrap gap-3">
              <a className="text-brand" href="https://metamask.io/download/" target="_blank" rel="noreferrer">
                MetaMask
              </a>
              <a className="text-brand" href="https://rabby.io/" target="_blank" rel="noreferrer">
                Rabby
              </a>
            </div>
          </div>
        ) : null}

        {!walletsReady && wallets.length === 0 ? <p className="mt-5 text-sm text-mute">Looking for wallets…</p> : null}

        {connectError ? <p className="mt-4 text-sm text-danger">{connectError}</p> : null}
        <p className="mt-5 text-xs text-mute">Signing proves wallet ownership. It does not authorize a transaction or a withdrawal.</p>
      </div>
    </div>
  );
}
