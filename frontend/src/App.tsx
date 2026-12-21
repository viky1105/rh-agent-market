import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { useAuth } from './auth';
import { Layout } from './components/Layout';
import { LoadingState } from './components/ui';
import { AccountPage } from './pages/Account';
import { EarlyAccessPage } from './pages/EarlyAccess';
import { AgentProfilePage } from './pages/AgentProfile';
import { BacktestPage } from './pages/Backtest';
import { DashboardPage } from './pages/Dashboard';
import { DeveloperPage } from './pages/Developer';
import { DocsPage } from './pages/Docs';
import { HistoryPage } from './pages/History';
import { LandingPage } from './pages/Landing';
import { LoginPage } from './pages/Login';
import { MarketplacePage } from './pages/Marketplace';
import { MyAgentsPage } from './pages/MyAgents';
import { NotificationsPage } from './pages/Notifications';
import { PortfolioDetailPage } from './pages/PortfolioDetail';
import { PortfoliosPage } from './pages/Portfolios';
import { StudioPage } from './pages/Studio';
import { SubscriptionsPage } from './pages/Subscriptions';
import { TerminalPage } from './pages/Terminal';
import { WalletPage } from './pages/Wallet';

function Guard() {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="p-8">
        <LoadingState label="Checking session" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return <Layout />;
}

export default function App() {
  const [boot, setBoot] = useState<'loading' | 'early' | 'app' | 'error'>('loading');

  useEffect(() => {
    api<{ earlyAccessMode?: boolean }>('/api/config')
      .then((data) => setBoot(data.earlyAccessMode ? 'early' : 'app'))
      .catch(() => setBoot('error'));
  }, []);

  useEffect(() => {
    if (boot === 'app') return;
    const previous = document.body.style.background;
    document.body.style.background = '#FFFFFF';
    return () => {
      document.body.style.background = previous;
    };
  }, [boot]);

  if (boot === 'loading' || boot === 'error') return <div className="min-h-screen bg-[#FFFFFF]" aria-hidden="true" />;
  if (boot === 'early') return <EarlyAccessPage />;

  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/early-access" element={<EarlyAccessPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/agents/:id" element={<AgentProfilePage publicView />} />
      <Route path="/app" element={<Guard />}>
        <Route index element={<DashboardPage />} />
        <Route path="marketplace" element={<MarketplacePage />} />
        <Route path="agents" element={<MyAgentsPage />} />
        <Route path="agents/:id" element={<AgentProfilePage />} />
        <Route path="studio" element={<StudioPage />} />
        <Route path="portfolios" element={<PortfoliosPage />} />
        <Route path="portfolios/:id" element={<PortfolioDetailPage />} />
        <Route path="terminal" element={<TerminalPage />} />
        <Route path="backtests" element={<BacktestPage />} />
        <Route path="history" element={<HistoryPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="wallet" element={<WalletPage />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="subscriptions" element={<SubscriptionsPage />} />
        <Route path="developer" element={<DeveloperPage />} />
        <Route path="docs" element={<DocsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
