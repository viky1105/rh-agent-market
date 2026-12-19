import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from './api';
import {
  isUserRejection,
  startWalletDiscovery,
  switchOrAddTestnet,
  utf8ToHex,
  type DiscoveredWallet,
  type Eip1193Provider,
} from './wallet';

export type User = {
  id: number;
  email: string;
  role: string;
  displayName: string;
  emergencyStop: boolean;
  walletAddress: string | null;
};

export type ConnectPhase = 'idle' | 'connecting' | 'signing';

type AuthState = {
  user: User | null;
  loading: boolean;
  wallets: DiscoveredWallet[];
  walletsReady: boolean;
  walletAddress: string | null;
  chainId: number | null;
  phase: ConnectPhase;
  connectError: string;
  connectWallet: (wallet: DiscoveredWallet) => Promise<void>;
  switchToTestnet: () => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [wallets, setWallets] = useState<DiscoveredWallet[]>([]);
  const [walletsReady, setWalletsReady] = useState(false);
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [phase, setPhase] = useState<ConnectPhase>('idle');
  const [connectError, setConnectError] = useState('');
  const providerRef = useRef<Eip1193Provider | null>(null);
  const sessionAddressRef = useRef<string | null>(null);

  function clearSession() {
    localStorage.removeItem('vhand_token');
    sessionAddressRef.current = null;
    setUser(null);
    setWalletAddress(null);
  }

  async function refresh() {
    if (!localStorage.getItem('vhand_token')) {
      clearSession();
      setLoading(false);
      return;
    }
    try {
      const data = await api<{ user: User }>('/api/auth/me');
      setUser(data.user);
      const address = data.user.walletAddress?.toLowerCase() || null;
      sessionAddressRef.current = address;
      setWalletAddress(address);
    } catch {
      clearSession();
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    return startWalletDiscovery((next, ready) => {
      setWallets(next);
      setWalletsReady(ready);
    });
  }, []);

  useEffect(() => {
    const provider = providerRef.current || wallets[0]?.provider || window.ethereum || null;
    if (!provider) return;
    providerRef.current = provider;

    const onAccounts = (...args: never[]) => {
      const accounts = (args[0] as string[] | undefined) || [];
      const next = accounts[0]?.toLowerCase() || null;
      const session = sessionAddressRef.current;
      if (!session) return;
      if (!next || next !== session) clearSession();
    };
    const onChain = (...args: never[]) => {
      const hex = String(args[0] || '');
      const parsed = Number.parseInt(hex, 16);
      setChainId(Number.isFinite(parsed) ? parsed : null);
    };

    provider.on?.('accountsChanged', onAccounts);
    provider.on?.('chainChanged', onChain);
    void provider
      .request({ method: 'eth_chainId' })
      .then((value) => {
        const parsed = Number.parseInt(String(value), 16);
        if (Number.isFinite(parsed)) setChainId(parsed);
      })
      .catch(() => undefined);
    void provider
      .request({ method: 'eth_accounts' })
      .then((value) => {
        const accounts = (value as string[]) || [];
        const next = accounts[0]?.toLowerCase() || null;
        const session = sessionAddressRef.current;
        if (session && next && next !== session) clearSession();
      })
      .catch(() => undefined);

    return () => {
      provider.removeListener?.('accountsChanged', onAccounts);
      provider.removeListener?.('chainChanged', onChain);
    };
  }, [wallets, user?.id]);

  async function connectWallet(wallet: DiscoveredWallet) {
    setConnectError('');
    setPhase('connecting');
    providerRef.current = wallet.provider;
    try {
      const accounts = (await wallet.provider.request({ method: 'eth_requestAccounts' })) as string[];
      const address = accounts[0];
      if (!address) throw new Error('No wallet account was returned.');
      const chainHex = (await wallet.provider.request({ method: 'eth_chainId' })) as string;
      const parsed = Number.parseInt(chainHex, 16);
      setChainId(Number.isFinite(parsed) ? parsed : null);
      setPhase('signing');
      const nonce = await api<{ nonce: string; message: string; address: string }>('/api/auth/wallet/nonce', {
        method: 'POST',
        body: JSON.stringify({ address }),
      });
      let signature = '';
      try {
        signature = (await wallet.provider.request({
          method: 'personal_sign',
          params: [utf8ToHex(nonce.message), address],
        })) as string;
      } catch (error) {
        if (isUserRejection(error)) throw new Error('Signature request was rejected in your wallet.');
        throw error;
      }
      const session = await api<{ token: string; user: User; walletAddress: string }>('/api/auth/wallet/verify', {
        method: 'POST',
        body: JSON.stringify({ address: nonce.address, signature, nonce: nonce.nonce }),
      });
      localStorage.setItem('vhand_token', session.token);
      sessionAddressRef.current = session.walletAddress.toLowerCase();
      setUser(session.user);
      setWalletAddress(session.walletAddress.toLowerCase());
    } catch (error) {
      if (isUserRejection(error)) setConnectError('Wallet connection was rejected.');
      else setConnectError(error instanceof Error ? error.message : 'Unable to connect wallet');
      throw error;
    } finally {
      setPhase('idle');
    }
  }

  async function switchToTestnet() {
    const provider = providerRef.current || wallets[0]?.provider || window.ethereum;
    if (!provider) {
      setConnectError('No browser wallet is available to switch networks.');
      return;
    }
    try {
      const next = await switchOrAddTestnet(provider);
      setChainId(next);
    } catch (error) {
      if (isUserRejection(error)) setConnectError('Network switch was rejected in your wallet.');
      else setConnectError(error instanceof Error ? error.message : 'Unable to switch network');
    }
  }

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      wallets,
      walletsReady,
      walletAddress,
      chainId,
      phase,
      connectError,
      connectWallet,
      switchToTestnet,
      logout: clearSession,
      refresh,
    }),
    [user, loading, wallets, walletsReady, walletAddress, chainId, phase, connectError],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('AuthProvider missing');
  return value;
}
