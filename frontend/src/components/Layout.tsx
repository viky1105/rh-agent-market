import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Activity,
  Bell,
  BookOpen,
  Bot,
  Briefcase,
  CandlestickChart,
  Code2,
  CreditCard,
  FlaskConical,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  Store,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../auth';

const NAV = [
  { to: '/app', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/app/marketplace', label: 'Marketplace', icon: Store },
  { to: '/app/agents', label: 'My agents', icon: Bot, end: true },
  { to: '/app/studio', label: 'Create agent', icon: Activity },
  { to: '/app/portfolios', label: 'Portfolios', icon: Briefcase, end: true },
  { to: '/app/terminal', label: 'Terminal', icon: CandlestickChart },
  { to: '/app/backtests', label: 'Backtests', icon: FlaskConical },
  { to: '/app/history', label: 'History', icon: History },
  { to: '/app/notifications', label: 'Notifications', icon: Bell },
  { to: '/app/wallet', label: 'Wallet', icon: Wallet },
  { to: '/app/subscriptions', label: 'Subscriptions', icon: CreditCard },
  { to: '/app/developer', label: 'Developer', icon: Code2 },
  { to: '/app/docs', label: 'Docs', icon: BookOpen },
  { to: '/app/account', label: 'Account', icon: Settings },
];

const MOBILE = NAV.slice(0, 4);

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  return (
    <div className="min-h-screen bg-canvas">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-line bg-white lg:flex lg:flex-col">
        <NavLink to="/" className="flex items-center gap-3 px-5 py-5">
          <img src="/logo.jpg" alt="Vireo" className="h-9 w-9 rounded-lg object-contain" />
          <div>
            <div className="text-sm font-semibold text-ink">Vireo</div>
            <div className="text-xs text-mute">Paper trading</div>
          </div>
        </NavLink>
        <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-4">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition ${
                  isActive ? 'bg-brand-tint text-brand' : 'text-ink hover:bg-canvas'
                }`
              }
            >
              <item.icon size={18} />
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-line p-4">
          <div className="truncate text-sm font-medium text-ink">{user?.displayName}</div>
          <div className="truncate text-xs text-mute">{user?.email}</div>
          <button
            className="mt-3 flex items-center gap-2 text-sm text-mute hover:text-ink"
            onClick={() => {
              logout();
              navigate('/');
            }}
          >
            <LogOut size={16} /> Sign out
          </button>
        </div>
      </aside>

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex items-center justify-between border-b border-line bg-white px-4 py-3 lg:hidden">
          <NavLink to="/app" className="flex items-center gap-2">
            <img src="/logo.jpg" alt="Vireo" className="h-8 w-8 object-contain" />
            <span className="text-sm font-semibold">Vireo</span>
          </NavLink>
          <button className="rounded-full border border-line p-2" onClick={() => setOpen(true)} aria-label="Open menu">
            <Menu size={18} />
          </button>
        </header>
        <div className="border-b border-line bg-white px-4 py-2 text-xs text-mute lg:px-8">
          Paper trading and Robinhood Chain testnet only. Real-money automated execution is disabled.
        </div>
        <main className="px-4 py-6 pb-24 lg:px-8 lg:pb-10">
          <Outlet />
        </main>
      </div>

      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-white lg:hidden">
        {MOBILE.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) => `flex flex-col items-center gap-1 py-2 text-[11px] ${isActive ? 'text-brand' : 'text-mute'}`}
          >
            <item.icon size={18} />
            {item.label}
          </NavLink>
        ))}
        <button className="flex flex-col items-center gap-1 py-2 text-[11px] text-mute" onClick={() => setOpen(true)}>
          <Menu size={18} />
          More
        </button>
      </nav>

      {open ? (
        <div className="fixed inset-0 z-40 bg-ink/30 lg:hidden" onClick={() => setOpen(false)}>
          <div className="absolute inset-y-0 right-0 w-72 bg-white p-4" onClick={(event) => event.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <span className="font-semibold">Menu</span>
              <button onClick={() => setOpen(false)} aria-label="Close menu">
                <X size={18} />
              </button>
            </div>
            <div className="space-y-1">
              {NAV.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  onClick={() => setOpen(false)}
                  className={({ isActive }) =>
                    `flex items-center gap-3 rounded-xl px-3 py-2 text-sm ${isActive ? 'bg-brand-tint text-brand' : 'text-ink'}`
                  }
                >
                  <item.icon size={18} />
                  {item.label}
                </NavLink>
              ))}
            </div>
            <button
              className="mt-4 flex items-center gap-2 text-sm text-mute"
              onClick={() => {
                logout();
                setOpen(false);
                navigate('/');
              }}
            >
              <LogOut size={16} /> Sign out
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
