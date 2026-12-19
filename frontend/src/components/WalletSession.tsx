import { useState } from 'react';
import { Copy, LogOut } from 'lucide-react';
import { useAuth } from '../auth';
import { shortenAddress, TESTNET_CHAIN_ID } from '../wallet';

export function WalletSession({ compact = false }: { compact?: boolean }) {
  const { user, walletAddress, chainId, switchToTestnet, logout } = useAuth();
  const [copied, setCopied] = useState(false);
  const address = walletAddress || user?.walletAddress || '';
  const onTestnet = chainId === TESTNET_CHAIN_ID;

  async function copyAddress() {
    if (!address) return;
    await navigator.clipboard.writeText(address);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className={compact ? 'flex flex-wrap items-center justify-end gap-2' : 'flex flex-wrap items-center gap-2'}>
      <div className="min-w-0">
        <div className="truncate text-sm font-medium text-ink">{address ? shortenAddress(address) : user?.displayName}</div>
        {!compact ? <div className="truncate text-xs text-mute">{user?.displayName}</div> : null}
      </div>
      {address ? (
        <button className="inline-flex items-center gap-1 text-xs text-mute hover:text-ink" onClick={() => void copyAddress()} type="button">
          <Copy size={14} />
          {copied ? 'Copied' : 'Copy'}
        </button>
      ) : null}
      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${onTestnet ? 'bg-brand-tint text-brand' : 'bg-canvas text-mute'}`}>
        {onTestnet ? 'Robinhood testnet 46630' : chainId ? `Chain ${chainId}` : 'Network unknown'}
      </span>
      {!onTestnet ? (
        <button className="btn-secondary px-3 py-1 text-xs" onClick={() => void switchToTestnet()} type="button">
          Switch to 46630
        </button>
      ) : null}
      <button className="inline-flex items-center gap-1 text-sm text-mute hover:text-ink" onClick={logout} type="button">
        <LogOut size={16} />
        Disconnect
      </button>
    </div>
  );
}
