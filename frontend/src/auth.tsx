import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';

export type User = {
  id: number;
  email: string;
  role: string;
  displayName: string;
  emergencyStop: boolean;
};

type AuthState = {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, displayName: string) => Promise<void>;
  demo: () => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  async function refresh() {
    if (!localStorage.getItem('vireo_token')) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const data = await api<{ user: User }>('/api/auth/me');
      setUser(data.user);
    } catch {
      localStorage.removeItem('vireo_token');
      setUser(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      refresh,
      logout: () => {
        localStorage.removeItem('vireo_token');
        setUser(null);
      },
      login: async (email, password) => {
        const data = await api<{ token: string; user: User }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        localStorage.setItem('vireo_token', data.token);
        setUser(data.user);
      },
      register: async (email, password, displayName) => {
        const data = await api<{ token: string; user: User }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ email, password, displayName }),
        });
        localStorage.setItem('vireo_token', data.token);
        setUser(data.user);
      },
      demo: async () => {
        const data = await api<{ token: string; user: User }>('/api/auth/demo', { method: 'POST' });
        localStorage.setItem('vireo_token', data.token);
        setUser(data.user);
      },
    }),
    [user, loading],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('AuthProvider missing');
  return value;
}
