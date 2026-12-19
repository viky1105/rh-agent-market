export const TESTNET_CHAIN_ID = 46630;
export const TESTNET_CHAIN_HEX = '0xb626';

export const TESTNET_CHAIN = {
  chainId: TESTNET_CHAIN_HEX,
  chainName: 'Robinhood Chain Testnet',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: ['https://rpc.testnet.chain.robinhood.com'],
  blockExplorerUrls: ['https://explorer.testnet.chain.robinhood.com'],
};

export type Eip1193Provider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, handler: (...args: never[]) => void) => void;
  removeListener?: (event: string, handler: (...args: never[]) => void) => void;
};

export type DiscoveredWallet = {
  uuid: string;
  name: string;
  icon?: string;
  rdns?: string;
  provider: Eip1193Provider;
};

type AnnounceDetail = {
  info?: { uuid?: string; name?: string; icon?: string; rdns?: string };
  provider?: Eip1193Provider;
};

export function shortenAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function utf8ToHex(value: string): string {
  const bytes = new TextEncoder().encode(value);
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export function isUserRejection(error: unknown): boolean {
  const code = typeof error === 'object' && error && 'code' in error ? Number((error as { code?: number }).code) : NaN;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return code === 4001 || /user rejected|user denied|rejected the request|request rejected/i.test(message);
}

export function startWalletDiscovery(onChange: (wallets: DiscoveredWallet[], ready: boolean) => void): () => void {
  const found = new Map<string, DiscoveredWallet>();
  let ready = false;

  const emit = () => onChange([...found.values()], ready);

  const onAnnounce = (event: Event) => {
    const detail = (event as CustomEvent<AnnounceDetail>).detail;
    const uuid = detail?.info?.uuid;
    if (!uuid || !detail.provider) return;
    found.set(uuid, {
      uuid,
      name: detail.info?.name || 'Browser wallet',
      icon: detail.info?.icon,
      rdns: detail.info?.rdns,
      provider: detail.provider,
    });
    emit();
  };

  window.addEventListener('eip6963:announceProvider', onAnnounce);
  window.dispatchEvent(new Event('eip6963:requestProvider'));

  const timer = window.setTimeout(() => {
    if (found.size === 0 && window.ethereum) {
      found.set('injected', {
        uuid: 'injected',
        name: 'Browser wallet',
        provider: window.ethereum,
      });
    }
    ready = true;
    emit();
  }, 400);

  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('eip6963:announceProvider', onAnnounce);
  };
}

export async function switchOrAddTestnet(provider: Eip1193Provider): Promise<number> {
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: TESTNET_CHAIN_HEX }] });
  } catch (error) {
    const code = typeof error === 'object' && error && 'code' in error ? Number((error as { code?: number }).code) : NaN;
    if (code === 4001) throw error;
    await provider.request({ method: 'wallet_addEthereumChain', params: [TESTNET_CHAIN] });
  }
  const chain = (await provider.request({ method: 'eth_chainId' })) as string;
  return Number.parseInt(chain, 16);
}
