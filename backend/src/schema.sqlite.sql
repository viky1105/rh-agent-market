-- SQLite fallback schema. Column names match supabase/migrations/001_initial_schema.sql.
-- Numeric values are stored as decimal strings. Timestamps are ISO-8601 text.
-- Flags are 0/1. JSON is text. Private keys and seed phrases are never stored.

create table if not exists users (
  id integer primary key autoincrement,
  email text not null unique,
  password_hash text,
  role text not null default 'user' check (role in ('user', 'developer', 'admin')),
  display_name text not null default '',
  emergency_stop integer not null default 0 check (emergency_stop in (0, 1)),
  auth_user_id text unique,
  created_at text not null,
  updated_at text not null
);

create table if not exists user_profiles (
  id integer primary key autoincrement,
  user_id integer not null unique references users(id) on delete cascade,
  bio text not null default '',
  timezone text not null default 'UTC',
  totp_enabled integer not null default 0 check (totp_enabled in (0, 1)),
  totp_secret_encrypted text,
  created_at text not null,
  updated_at text not null
);

create table if not exists connected_wallets (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  address text not null,
  chain_id integer not null,
  wallet_type text not null check (wallet_type in ('injected', 'demo')),
  is_primary integer not null default 0,
  created_at text not null,
  unique (user_id, address, chain_id)
);

create table if not exists smart_accounts (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  wallet_id integer references connected_wallets(id) on delete set null,
  address text not null,
  factory_address text,
  salt text not null,
  entry_point text not null,
  chain_id integer not null,
  deployed integer not null default 0,
  created_at text not null,
  unique (chain_id, address)
);

create table if not exists agents (
  id integer primary key autoincrement,
  owner_id integer not null references users(id) on delete cascade,
  name text not null,
  slug text not null unique,
  description text not null default '',
  category text not null,
  visibility text not null default 'private',
  status text not null default 'draft',
  template text not null,
  created_at text not null,
  updated_at text not null
);

create table if not exists agent_versions (
  id integer primary key autoincrement,
  agent_id integer not null references agents(id) on delete cascade,
  version integer not null,
  spec text not null default '{}',
  changelog text not null default '',
  created_at text not null,
  unique (agent_id, version)
);

create table if not exists agent_configurations (
  id integer primary key autoincrement,
  agent_id integer not null references agents(id) on delete cascade,
  version_id integer not null references agent_versions(id) on delete cascade,
  assets text not null default '[]',
  timeframe text not null default '1d',
  risk text not null default '{}',
  created_at text not null
);

create table if not exists portfolios (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  name text not null,
  base_currency text not null default 'USD',
  starting_cash text not null,
  cash text not null,
  status text not null default 'active',
  automation_paused integer not null default 0,
  created_at text not null,
  updated_at text not null
);

create table if not exists agent_deployments (
  id integer primary key autoincrement,
  agent_id integer not null references agents(id) on delete cascade,
  user_id integer not null references users(id) on delete cascade,
  portfolio_id integer not null references portfolios(id) on delete cascade,
  mode text not null default 'paper' check (mode in ('paper', 'backtest')),
  status text not null default 'active',
  version_id integer references agent_versions(id) on delete set null,
  created_at text not null,
  updated_at text not null
);

create table if not exists agent_permissions (
  id integer primary key autoincrement,
  deployment_id integer not null references agent_deployments(id) on delete cascade,
  session_public_address text,
  approved_assets text not null default '[]',
  approved_targets text not null default '[]',
  max_trade_usd text not null,
  max_daily_spend_usd text not null,
  max_allocation_bps integer not null,
  max_leverage text not null,
  expires_at text,
  revoked_at text,
  created_at text not null
);

create table if not exists strategies (
  id integer primary key autoincrement,
  agent_id integer references agents(id) on delete set null,
  developer_id integer not null references users(id) on delete cascade,
  name text not null,
  category text not null,
  spec text not null default '{}',
  status text not null default 'pending_review',
  created_at text not null
);

create table if not exists strategy_parameters (
  id integer primary key autoincrement,
  strategy_id integer not null references strategies(id) on delete cascade,
  param_key text not null,
  param_value text not null,
  created_at text not null,
  unique (strategy_id, param_key)
);

create table if not exists portfolio_assets (
  id integer primary key autoincrement,
  portfolio_id integer not null references portfolios(id) on delete cascade,
  symbol text not null,
  target_bps integer not null,
  venue text not null,
  created_at text not null,
  unique (portfolio_id, symbol, venue)
);

create table if not exists positions (
  id integer primary key autoincrement,
  portfolio_id integer not null references portfolios(id) on delete cascade,
  deployment_id integer references agent_deployments(id) on delete set null,
  symbol text not null,
  venue text not null,
  side text not null check (side in ('long', 'short')),
  quantity text not null,
  avg_price text not null,
  realized_pnl text not null default '0',
  opened_at text not null,
  updated_at text not null,
  unique (portfolio_id, symbol, venue, side)
);

create table if not exists orders (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  portfolio_id integer not null references portfolios(id) on delete cascade,
  deployment_id integer references agent_deployments(id) on delete set null,
  idempotency_key text,
  client_order_id text,
  symbol text not null,
  venue text not null,
  side text not null,
  order_type text not null,
  quantity text not null,
  limit_price text,
  stop_loss text,
  take_profit text,
  status text not null,
  mode text not null default 'paper' check (mode in ('paper', 'backtest', 'testnet_simulated')),
  reject_reason text,
  created_at text not null,
  updated_at text not null
);

create unique index if not exists orders_user_idempotency_uidx
  on orders (user_id, idempotency_key)
  where idempotency_key is not null;

create table if not exists trades (
  id integer primary key autoincrement,
  order_id integer not null references orders(id) on delete cascade,
  portfolio_id integer not null references portfolios(id) on delete cascade,
  deployment_id integer references agent_deployments(id) on delete set null,
  user_id integer not null references users(id) on delete cascade,
  symbol text not null,
  side text not null,
  quantity text not null,
  price text not null,
  fee text not null,
  realized_pnl text not null default '0',
  venue text not null,
  mode text not null,
  executed_at text not null
);

create table if not exists transactions (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  portfolio_id integer references portfolios(id) on delete set null,
  kind text not null,
  amount text not null,
  symbol text,
  tx_hash text,
  mode text not null,
  metadata text not null default '{}',
  created_at text not null
);

create table if not exists market_data (
  id integer primary key autoincrement,
  symbol text not null,
  venue text not null,
  price text not null,
  bid text,
  ask text,
  volume text not null default '0',
  source text not null,
  as_of text not null,
  unique (symbol, venue)
);

create table if not exists price_history (
  id integer primary key autoincrement,
  symbol text not null,
  timeframe text not null,
  ts text not null,
  open text not null,
  high text not null,
  low text not null,
  close text not null,
  volume text not null default '0',
  source text not null,
  unique (symbol, timeframe, ts)
);

create table if not exists backtests (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  agent_id integer references agents(id) on delete set null,
  config text not null default '{}',
  status text not null,
  data_source text,
  error text,
  created_at text not null,
  finished_at text
);

create table if not exists backtest_results (
  id integer primary key autoincrement,
  backtest_id integer not null references backtests(id) on delete cascade,
  split text not null,
  metrics text not null default '{}',
  equity text not null default '[]',
  trades text not null default '[]',
  unique (backtest_id, split)
);

create table if not exists agent_performance (
  id integer primary key autoincrement,
  agent_id integer not null references agents(id) on delete cascade,
  origin text not null check (origin in ('backtest', 'paper')),
  as_of text not null,
  metrics text not null default '{}'
);

create table if not exists subscriptions (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  agent_id integer not null references agents(id) on delete cascade,
  plan text not null,
  status text not null,
  price_usd text not null default '0',
  period_start text not null,
  period_end text,
  created_at text not null
);

create table if not exists marketplace_listings (
  id integer primary key autoincrement,
  agent_id integer not null unique references agents(id) on delete cascade,
  tagline text not null default '',
  fee_bps integer not null default 0,
  min_allocation_usd text not null default '0',
  featured integer not null default 0,
  published_at text not null
);

create table if not exists execution_logs (
  id integer primary key autoincrement,
  deployment_id integer references agent_deployments(id) on delete set null,
  user_id integer references users(id) on delete set null,
  backtest_id integer references backtests(id) on delete set null,
  stage text not null,
  decision text not null,
  detail text not null default '{}',
  created_at text not null
);

create table if not exists risk_limits (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  portfolio_id integer references portfolios(id) on delete cascade,
  max_daily_loss text not null,
  max_drawdown_bps integer not null,
  max_trade_usd text not null,
  max_asset_exposure_bps integer not null,
  max_leverage text not null,
  max_concentration_bps integer not null,
  max_trades_per_day integer not null,
  stale_price_ms integer not null,
  updated_at text not null
);

create table if not exists notifications (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  kind text not null,
  title text not null,
  body text not null,
  read_at text,
  created_at text not null
);

create table if not exists audit_logs (
  id integer primary key autoincrement,
  user_id integer references users(id) on delete set null,
  action text not null,
  entity text not null,
  entity_id text,
  ip text,
  metadata text not null default '{}',
  created_at text not null
);

create table if not exists idempotency_keys (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  idempotency_key text not null,
  request_hash text not null,
  status_code integer not null,
  response text not null,
  created_at text not null,
  unique (user_id, idempotency_key)
);

create table if not exists auth_nonces (
  id integer primary key autoincrement,
  address text not null,
  nonce text not null unique,
  expires_at text not null,
  used integer not null default 0,
  created_at text not null
);

create table if not exists platform_settings (
  key text primary key,
  value text not null,
  updated_at text not null
);

create table if not exists early_access_waitlist (
  id text primary key,
  x_handle text not null unique,
  followed_x integer not null default 0,
  source text not null default 'vhand.xyz',
  created_at text not null
);

create table if not exists api_keys (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  name text not null,
  prefix text not null,
  key_hash text not null unique,
  revoked integer not null default 0,
  created_at text not null,
  last_used_at text
);

create table if not exists billing_events (
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  subscription_id integer references subscriptions(id) on delete set null,
  amount_usd text not null,
  status text not null,
  adapter text not null,
  reference text not null,
  created_at text not null
);

create index if not exists agents_owner_id_idx on agents (owner_id);
create index if not exists portfolios_user_id_idx on portfolios (user_id);
create index if not exists orders_user_id_idx on orders (user_id);
create index if not exists trades_user_id_idx on trades (user_id);
create index if not exists notifications_user_id_idx on notifications (user_id);
create index if not exists positions_portfolio_id_idx on positions (portfolio_id);
create index if not exists agent_deployments_user_id_idx on agent_deployments (user_id);
