-- vhand initial schema for Supabase PostgreSQL.
-- The 28 required tables are created first. Supporting tables follow.
-- Private keys and seed phrases are never stored. Session keys are public
-- addresses plus spending limits only.
--
-- The Express API connects with a role that bypasses RLS (Supabase service
-- role or the database owner) and enforces ownership in application code.
-- RLS below protects the Data API: anon can read published marketplace
-- rows, authenticated users can read their own rows, and writes stay closed
-- to anon/authenticated so a leaked anon key cannot mutate balances.

create extension if not exists pgcrypto;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'auth' and p.proname = 'uid'
  ) then
    create schema if not exists auth;
    execute $fn$
      create function auth.uid() returns uuid
      language sql stable
      as $body$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $body$
    $fn$;
  end if;
end $$;

create schema if not exists private;

-- 1. users
create table if not exists public.users (
  id bigint generated always as identity primary key,
  email text not null unique,
  password_hash text,
  role text not null default 'user' check (role in ('user', 'developer', 'admin')),
  display_name text not null default '',
  emergency_stop smallint not null default 0 check (emergency_stop in (0, 1)),
  auth_user_id uuid unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. user_profiles
create table if not exists public.user_profiles (
  id bigint generated always as identity primary key,
  user_id bigint not null unique references public.users(id) on delete cascade,
  bio text not null default '',
  timezone text not null default 'UTC',
  totp_enabled smallint not null default 0 check (totp_enabled in (0, 1)),
  totp_secret_encrypted text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. connected_wallets
create table if not exists public.connected_wallets (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  address text not null check (address ~ '^0x[0-9a-fA-F]{40}$'),
  chain_id bigint not null check (chain_id in (4663, 46630)),
  wallet_type text not null check (wallet_type in ('injected', 'demo')),
  is_primary smallint not null default 0 check (is_primary in (0, 1)),
  created_at timestamptz not null default now(),
  unique (user_id, address, chain_id)
);

-- 4. smart_accounts
create table if not exists public.smart_accounts (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  wallet_id bigint references public.connected_wallets(id) on delete set null,
  address text not null check (address ~ '^0x[0-9a-fA-F]{40}$'),
  factory_address text,
  salt text not null,
  entry_point text not null,
  chain_id bigint not null check (chain_id = 46630),
  deployed smallint not null default 0 check (deployed in (0, 1)),
  created_at timestamptz not null default now(),
  unique (chain_id, address)
);

-- 5. agents
create table if not exists public.agents (
  id bigint generated always as identity primary key,
  owner_id bigint not null references public.users(id) on delete cascade,
  name text not null,
  slug text not null unique,
  description text not null default '',
  category text not null check (category in (
    'Momentum', 'Mean Reversion', 'Trend Following', 'Arbitrage',
    'Portfolio Rebalancing', 'Correlation Trading', 'Hedging', 'Long/Short',
    'Volatility Strategies', 'Custom Strategies'
  )),
  visibility text not null default 'private' check (visibility in ('private', 'marketplace')),
  status text not null default 'draft' check (status in ('draft', 'pending_review', 'published', 'rejected')),
  template text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 6. agent_versions
create table if not exists public.agent_versions (
  id bigint generated always as identity primary key,
  agent_id bigint not null references public.agents(id) on delete cascade,
  version integer not null check (version >= 1),
  spec jsonb not null default '{}'::jsonb,
  changelog text not null default '',
  created_at timestamptz not null default now(),
  unique (agent_id, version)
);

-- 7. agent_configurations
create table if not exists public.agent_configurations (
  id bigint generated always as identity primary key,
  agent_id bigint not null references public.agents(id) on delete cascade,
  version_id bigint not null references public.agent_versions(id) on delete cascade,
  assets jsonb not null default '[]'::jsonb,
  timeframe text not null default '1d' check (timeframe in ('15m', '1h', '1d')),
  risk jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- 12. portfolios (created before deployments that reference it)
create table if not exists public.portfolios (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  name text not null,
  base_currency text not null default 'USD',
  starting_cash numeric(38, 8) not null check (starting_cash >= 0),
  cash numeric(38, 8) not null,
  status text not null default 'active' check (status in ('active', 'paused')),
  automation_paused smallint not null default 0 check (automation_paused in (0, 1)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 9. agent_deployments. Live mode cannot be stored.
create table if not exists public.agent_deployments (
  id bigint generated always as identity primary key,
  agent_id bigint not null references public.agents(id) on delete cascade,
  user_id bigint not null references public.users(id) on delete cascade,
  portfolio_id bigint not null references public.portfolios(id) on delete cascade,
  mode text not null default 'paper' check (mode in ('paper', 'backtest')),
  status text not null default 'active' check (status in ('active', 'paused', 'stopped')),
  version_id bigint references public.agent_versions(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 8. agent_permissions. Public session address only.
create table if not exists public.agent_permissions (
  id bigint generated always as identity primary key,
  deployment_id bigint not null references public.agent_deployments(id) on delete cascade,
  session_public_address text check (session_public_address is null or session_public_address ~ '^0x[0-9a-fA-F]{40}$'),
  approved_assets jsonb not null default '[]'::jsonb,
  approved_targets jsonb not null default '[]'::jsonb,
  max_trade_usd numeric(38, 8) not null check (max_trade_usd >= 0),
  max_daily_spend_usd numeric(38, 8) not null check (max_daily_spend_usd >= 0),
  max_allocation_bps integer not null check (max_allocation_bps between 0 and 10000),
  max_leverage numeric(10, 4) not null check (max_leverage >= 1 and max_leverage <= 20),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- 10. strategies
create table if not exists public.strategies (
  id bigint generated always as identity primary key,
  agent_id bigint references public.agents(id) on delete set null,
  developer_id bigint not null references public.users(id) on delete cascade,
  name text not null,
  category text not null,
  spec jsonb not null default '{}'::jsonb,
  status text not null default 'pending_review' check (status in ('draft', 'pending_review', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);

-- 11. strategy_parameters
create table if not exists public.strategy_parameters (
  id bigint generated always as identity primary key,
  strategy_id bigint not null references public.strategies(id) on delete cascade,
  param_key text not null,
  param_value text not null,
  created_at timestamptz not null default now(),
  unique (strategy_id, param_key)
);

-- 13. portfolio_assets
create table if not exists public.portfolio_assets (
  id bigint generated always as identity primary key,
  portfolio_id bigint not null references public.portfolios(id) on delete cascade,
  symbol text not null,
  target_bps integer not null check (target_bps between 0 and 10000),
  venue text not null check (venue in ('crypto_spot', 'tokenized_stock', 'perp')),
  created_at timestamptz not null default now(),
  unique (portfolio_id, symbol, venue)
);

-- 14. positions
create table if not exists public.positions (
  id bigint generated always as identity primary key,
  portfolio_id bigint not null references public.portfolios(id) on delete cascade,
  deployment_id bigint references public.agent_deployments(id) on delete set null,
  symbol text not null,
  venue text not null check (venue in ('crypto_spot', 'tokenized_stock', 'perp')),
  side text not null check (side in ('long', 'short')),
  quantity numeric(38, 8) not null check (quantity >= 0),
  avg_price numeric(38, 8) not null check (avg_price >= 0),
  realized_pnl numeric(38, 8) not null default 0,
  opened_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (portfolio_id, symbol, venue, side)
);

-- 15. orders
create table if not exists public.orders (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  portfolio_id bigint not null references public.portfolios(id) on delete cascade,
  deployment_id bigint references public.agent_deployments(id) on delete set null,
  idempotency_key text,
  client_order_id text,
  symbol text not null,
  venue text not null check (venue in ('crypto_spot', 'tokenized_stock', 'perp')),
  side text not null check (side in ('buy', 'sell')),
  order_type text not null check (order_type in ('market', 'limit')),
  quantity numeric(38, 8) not null check (quantity > 0),
  limit_price numeric(38, 8) check (limit_price is null or limit_price > 0),
  stop_loss numeric(38, 8) check (stop_loss is null or stop_loss > 0),
  take_profit numeric(38, 8) check (take_profit is null or take_profit > 0),
  status text not null check (status in ('pending', 'open', 'filled', 'rejected', 'cancelled')),
  mode text not null default 'paper' check (mode in ('paper', 'backtest', 'testnet_simulated')),
  reject_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists orders_user_idempotency_uidx
  on public.orders (user_id, idempotency_key)
  where idempotency_key is not null;

-- 16. trades
create table if not exists public.trades (
  id bigint generated always as identity primary key,
  order_id bigint not null references public.orders(id) on delete cascade,
  portfolio_id bigint not null references public.portfolios(id) on delete cascade,
  deployment_id bigint references public.agent_deployments(id) on delete set null,
  user_id bigint not null references public.users(id) on delete cascade,
  symbol text not null,
  side text not null check (side in ('buy', 'sell')),
  quantity numeric(38, 8) not null check (quantity > 0),
  price numeric(38, 8) not null check (price > 0),
  fee numeric(38, 8) not null check (fee >= 0),
  realized_pnl numeric(38, 8) not null default 0,
  venue text not null,
  mode text not null check (mode in ('paper', 'backtest', 'testnet_simulated')),
  executed_at timestamptz not null default now()
);

-- 17. transactions
create table if not exists public.transactions (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  portfolio_id bigint references public.portfolios(id) on delete set null,
  kind text not null check (kind in ('fill', 'fee', 'funding', 'rebalance', 'deposit', 'paper_credit')),
  amount numeric(38, 8) not null,
  symbol text,
  tx_hash text,
  mode text not null check (mode in ('paper', 'backtest', 'testnet_simulated')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- 18. market_data
create table if not exists public.market_data (
  id bigint generated always as identity primary key,
  symbol text not null,
  venue text not null,
  price numeric(38, 8) not null check (price > 0),
  bid numeric(38, 8),
  ask numeric(38, 8),
  volume numeric(38, 8) not null default 0,
  source text not null,
  as_of timestamptz not null,
  unique (symbol, venue)
);

-- 19. price_history
create table if not exists public.price_history (
  id bigint generated always as identity primary key,
  symbol text not null,
  timeframe text not null check (timeframe in ('15m', '1h', '1d')),
  ts timestamptz not null,
  open numeric(38, 8) not null check (open > 0),
  high numeric(38, 8) not null check (high > 0),
  low numeric(38, 8) not null check (low > 0),
  close numeric(38, 8) not null check (close > 0),
  volume numeric(38, 8) not null default 0,
  source text not null,
  unique (symbol, timeframe, ts)
);

-- 20. backtests
create table if not exists public.backtests (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  agent_id bigint references public.agents(id) on delete set null,
  config jsonb not null default '{}'::jsonb,
  status text not null check (status in ('queued', 'running', 'succeeded', 'failed')),
  data_source text,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

-- 21. backtest_results
create table if not exists public.backtest_results (
  id bigint generated always as identity primary key,
  backtest_id bigint not null references public.backtests(id) on delete cascade,
  split text not null check (split in ('full', 'train', 'validation', 'out_of_sample')),
  metrics jsonb not null default '{}'::jsonb,
  equity jsonb not null default '[]'::jsonb,
  trades jsonb not null default '[]'::jsonb,
  unique (backtest_id, split)
);

-- 22. agent_performance. Live origin is not allowed.
create table if not exists public.agent_performance (
  id bigint generated always as identity primary key,
  agent_id bigint not null references public.agents(id) on delete cascade,
  origin text not null check (origin in ('backtest', 'paper')),
  as_of timestamptz not null default now(),
  metrics jsonb not null default '{}'::jsonb
);

-- 23. subscriptions
create table if not exists public.subscriptions (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  agent_id bigint not null references public.agents(id) on delete cascade,
  plan text not null check (plan in ('free', 'premium')),
  status text not null check (status in ('active', 'cancelled', 'past_due')),
  price_usd numeric(38, 8) not null default 0 check (price_usd >= 0),
  period_start timestamptz not null default now(),
  period_end timestamptz,
  created_at timestamptz not null default now()
);

-- 24. marketplace_listings
create table if not exists public.marketplace_listings (
  id bigint generated always as identity primary key,
  agent_id bigint not null unique references public.agents(id) on delete cascade,
  tagline text not null default '',
  fee_bps integer not null default 0 check (fee_bps between 0 and 10000),
  min_allocation_usd numeric(38, 8) not null default 0 check (min_allocation_usd >= 0),
  featured smallint not null default 0 check (featured in (0, 1)),
  published_at timestamptz not null default now()
);

-- 25. execution_logs
create table if not exists public.execution_logs (
  id bigint generated always as identity primary key,
  deployment_id bigint references public.agent_deployments(id) on delete set null,
  user_id bigint references public.users(id) on delete set null,
  backtest_id bigint references public.backtests(id) on delete set null,
  stage text not null check (stage in ('data', 'proposal', 'risk', 'execution', 'portfolio')),
  decision text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- 26. risk_limits
create table if not exists public.risk_limits (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  portfolio_id bigint references public.portfolios(id) on delete cascade,
  max_daily_loss numeric(38, 8) not null check (max_daily_loss >= 0),
  max_drawdown_bps integer not null check (max_drawdown_bps between 0 and 10000),
  max_trade_usd numeric(38, 8) not null check (max_trade_usd > 0),
  max_asset_exposure_bps integer not null check (max_asset_exposure_bps between 0 and 10000),
  max_leverage numeric(10, 4) not null check (max_leverage >= 1),
  max_concentration_bps integer not null check (max_concentration_bps between 0 and 10000),
  max_trades_per_day integer not null check (max_trades_per_day > 0),
  stale_price_ms bigint not null check (stale_price_ms > 0),
  updated_at timestamptz not null default now()
);

create unique index if not exists risk_limits_user_default_uidx
  on public.risk_limits (user_id)
  where portfolio_id is null;

create unique index if not exists risk_limits_portfolio_uidx
  on public.risk_limits (user_id, portfolio_id)
  where portfolio_id is not null;

-- 27. notifications
create table if not exists public.notifications (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  kind text not null check (kind in ('risk', 'trade', 'system')),
  title text not null,
  body text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

-- 28. audit_logs
create table if not exists public.audit_logs (
  id bigint generated always as identity primary key,
  user_id bigint references public.users(id) on delete set null,
  action text not null,
  entity text not null,
  entity_id text,
  ip text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Supporting tables used by the API. They are not a substitute for the 28 above.
create table if not exists public.idempotency_keys (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  idempotency_key text not null,
  request_hash text not null,
  status_code integer not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);

create table if not exists public.auth_nonces (
  id bigint generated always as identity primary key,
  address text not null,
  nonce text not null unique,
  expires_at timestamptz not null,
  used smallint not null default 0 check (used in (0, 1)),
  created_at timestamptz not null default now()
);

create table if not exists public.platform_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.api_keys (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  name text not null,
  prefix text not null,
  key_hash text not null unique,
  revoked smallint not null default 0 check (revoked in (0, 1)),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create table if not exists public.billing_events (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  subscription_id bigint references public.subscriptions(id) on delete set null,
  amount_usd numeric(38, 8) not null,
  status text not null check (status in ('recorded', 'waived', 'failed')),
  adapter text not null,
  reference text not null,
  created_at timestamptz not null default now()
);

-- Foreign-key and lookup indexes.
create index if not exists user_profiles_user_id_idx on public.user_profiles (user_id);
create index if not exists connected_wallets_user_id_idx on public.connected_wallets (user_id);
create index if not exists smart_accounts_user_id_idx on public.smart_accounts (user_id);
create index if not exists smart_accounts_wallet_id_idx on public.smart_accounts (wallet_id);
create index if not exists agents_owner_id_idx on public.agents (owner_id);
create index if not exists agents_status_category_idx on public.agents (status, category);
create index if not exists agent_versions_agent_id_idx on public.agent_versions (agent_id);
create index if not exists agent_configurations_agent_id_idx on public.agent_configurations (agent_id);
create index if not exists agent_configurations_version_id_idx on public.agent_configurations (version_id);
create index if not exists portfolios_user_id_idx on public.portfolios (user_id);
create index if not exists agent_deployments_agent_id_idx on public.agent_deployments (agent_id);
create index if not exists agent_deployments_user_id_idx on public.agent_deployments (user_id);
create index if not exists agent_deployments_portfolio_id_idx on public.agent_deployments (portfolio_id);
create index if not exists agent_deployments_version_id_idx on public.agent_deployments (version_id);
create index if not exists agent_permissions_deployment_id_idx on public.agent_permissions (deployment_id);
create index if not exists strategies_agent_id_idx on public.strategies (agent_id);
create index if not exists strategies_developer_id_idx on public.strategies (developer_id);
create index if not exists strategy_parameters_strategy_id_idx on public.strategy_parameters (strategy_id);
create index if not exists portfolio_assets_portfolio_id_idx on public.portfolio_assets (portfolio_id);
create index if not exists positions_portfolio_id_idx on public.positions (portfolio_id);
create index if not exists positions_deployment_id_idx on public.positions (deployment_id);
create index if not exists orders_user_id_idx on public.orders (user_id);
create index if not exists orders_portfolio_id_idx on public.orders (portfolio_id);
create index if not exists orders_deployment_id_idx on public.orders (deployment_id);
create index if not exists orders_status_idx on public.orders (status);
create index if not exists trades_order_id_idx on public.trades (order_id);
create index if not exists trades_portfolio_id_idx on public.trades (portfolio_id);
create index if not exists trades_user_id_idx on public.trades (user_id);
create index if not exists trades_deployment_id_idx on public.trades (deployment_id);
create index if not exists transactions_user_id_idx on public.transactions (user_id);
create index if not exists transactions_portfolio_id_idx on public.transactions (portfolio_id);
create index if not exists price_history_symbol_tf_idx on public.price_history (symbol, timeframe, ts);
create index if not exists backtests_user_id_idx on public.backtests (user_id);
create index if not exists backtests_agent_id_idx on public.backtests (agent_id);
create index if not exists backtest_results_backtest_id_idx on public.backtest_results (backtest_id);
create index if not exists agent_performance_agent_id_idx on public.agent_performance (agent_id);
create index if not exists subscriptions_user_id_idx on public.subscriptions (user_id);
create index if not exists subscriptions_agent_id_idx on public.subscriptions (agent_id);
create index if not exists execution_logs_deployment_id_idx on public.execution_logs (deployment_id);
create index if not exists execution_logs_user_id_idx on public.execution_logs (user_id);
create index if not exists execution_logs_backtest_id_idx on public.execution_logs (backtest_id);
create index if not exists risk_limits_user_id_idx on public.risk_limits (user_id);
create index if not exists risk_limits_portfolio_id_idx on public.risk_limits (portfolio_id);
create index if not exists notifications_user_id_idx on public.notifications (user_id, created_at desc);
create index if not exists audit_logs_user_id_idx on public.audit_logs (user_id);
create index if not exists idempotency_keys_user_id_idx on public.idempotency_keys (user_id);
create index if not exists api_keys_user_id_idx on public.api_keys (user_id);
create index if not exists billing_events_user_id_idx on public.billing_events (user_id);
create index if not exists billing_events_subscription_id_idx on public.billing_events (subscription_id);
create index if not exists users_auth_user_id_idx on public.users (auth_user_id);

-- RLS
do $$
declare
  t text;
begin
  foreach t in array array[
    'users','user_profiles','connected_wallets','smart_accounts','agents','agent_versions',
    'agent_configurations','agent_permissions','agent_deployments','strategies','strategy_parameters',
    'portfolios','portfolio_assets','positions','orders','trades','transactions','market_data',
    'price_history','backtests','backtest_results','agent_performance','subscriptions',
    'marketplace_listings','execution_logs','risk_limits','notifications','audit_logs',
    'idempotency_keys','auth_nonces','platform_settings','api_keys','billing_events'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

grant usage on schema public to anon, authenticated;
grant select on public.agents, public.marketplace_listings, public.agent_performance, public.agent_versions to anon, authenticated;
grant select on public.users, public.user_profiles, public.connected_wallets, public.smart_accounts,
  public.agents, public.agent_versions, public.agent_configurations, public.agent_permissions,
  public.agent_deployments, public.strategies, public.strategy_parameters, public.portfolios,
  public.portfolio_assets, public.positions, public.orders, public.trades, public.transactions,
  public.market_data, public.price_history, public.backtests, public.backtest_results,
  public.agent_performance, public.subscriptions, public.marketplace_listings, public.execution_logs,
  public.risk_limits, public.notifications, public.audit_logs, public.api_keys, public.billing_events
  to authenticated;

-- Defined after public.users exists. A SQL function body is checked at creation,
-- so this cannot run before the users table.
create or replace function private.current_user_id()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select u.id
  from public.users u
  where u.auth_user_id = (select auth.uid())
$$;

revoke all on function private.current_user_id() from public;
grant execute on function private.current_user_id() to authenticated;

drop policy if exists users_select_own on public.users;
create policy users_select_own on public.users
  for select to authenticated
  using (auth_user_id = (select auth.uid()));

drop policy if exists profiles_select_own on public.user_profiles;
create policy profiles_select_own on public.user_profiles
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists wallets_select_own on public.connected_wallets;
create policy wallets_select_own on public.connected_wallets
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists smart_accounts_select_own on public.smart_accounts;
create policy smart_accounts_select_own on public.smart_accounts
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists agents_public_read on public.agents;
create policy agents_public_read on public.agents
  for select to anon, authenticated
  using (visibility = 'marketplace' and status = 'published');

drop policy if exists agents_owner_read on public.agents;
create policy agents_owner_read on public.agents
  for select to authenticated
  using (owner_id = (select private.current_user_id()));

drop policy if exists versions_public_or_owner on public.agent_versions;
create policy versions_public_or_owner on public.agent_versions
  for select to anon, authenticated
  using (
    agent_id in (
      select a.id from public.agents a
      where (a.visibility = 'marketplace' and a.status = 'published')
         or a.owner_id = (select private.current_user_id())
    )
  );

drop policy if exists configurations_owner on public.agent_configurations;
create policy configurations_owner on public.agent_configurations
  for select to authenticated
  using (
    agent_id in (select a.id from public.agents a where a.owner_id = (select private.current_user_id()))
  );

drop policy if exists deployments_owner on public.agent_deployments;
create policy deployments_owner on public.agent_deployments
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists permissions_owner on public.agent_permissions;
create policy permissions_owner on public.agent_permissions
  for select to authenticated
  using (
    deployment_id in (
      select d.id from public.agent_deployments d where d.user_id = (select private.current_user_id())
    )
  );

drop policy if exists strategies_owner on public.strategies;
create policy strategies_owner on public.strategies
  for select to authenticated
  using (developer_id = (select private.current_user_id()));

drop policy if exists strategy_parameters_owner on public.strategy_parameters;
create policy strategy_parameters_owner on public.strategy_parameters
  for select to authenticated
  using (
    strategy_id in (
      select s.id from public.strategies s where s.developer_id = (select private.current_user_id())
    )
  );

drop policy if exists portfolios_owner on public.portfolios;
create policy portfolios_owner on public.portfolios
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists portfolio_assets_owner on public.portfolio_assets;
create policy portfolio_assets_owner on public.portfolio_assets
  for select to authenticated
  using (
    portfolio_id in (select p.id from public.portfolios p where p.user_id = (select private.current_user_id()))
  );

drop policy if exists positions_owner on public.positions;
create policy positions_owner on public.positions
  for select to authenticated
  using (
    portfolio_id in (select p.id from public.portfolios p where p.user_id = (select private.current_user_id()))
  );

drop policy if exists orders_owner on public.orders;
create policy orders_owner on public.orders
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists trades_owner on public.trades;
create policy trades_owner on public.trades
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists transactions_owner on public.transactions;
create policy transactions_owner on public.transactions
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists market_data_read on public.market_data;
create policy market_data_read on public.market_data
  for select to authenticated
  using (true);

drop policy if exists price_history_read on public.price_history;
create policy price_history_read on public.price_history
  for select to authenticated
  using (true);

drop policy if exists backtests_owner on public.backtests;
create policy backtests_owner on public.backtests
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists backtest_results_owner on public.backtest_results;
create policy backtest_results_owner on public.backtest_results
  for select to authenticated
  using (
    backtest_id in (select b.id from public.backtests b where b.user_id = (select private.current_user_id()))
  );

drop policy if exists performance_public on public.agent_performance;
create policy performance_public on public.agent_performance
  for select to anon, authenticated
  using (
    origin = 'backtest'
    and agent_id in (
      select a.id from public.agents a
      where a.visibility = 'marketplace' and a.status = 'published'
    )
  );

drop policy if exists performance_owner on public.agent_performance;
create policy performance_owner on public.agent_performance
  for select to authenticated
  using (
    agent_id in (select a.id from public.agents a where a.owner_id = (select private.current_user_id()))
  );

drop policy if exists subscriptions_owner on public.subscriptions;
create policy subscriptions_owner on public.subscriptions
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists listings_public on public.marketplace_listings;
create policy listings_public on public.marketplace_listings
  for select to anon, authenticated
  using (
    agent_id in (
      select a.id from public.agents a
      where a.visibility = 'marketplace' and a.status = 'published'
    )
  );

drop policy if exists execution_logs_owner on public.execution_logs;
create policy execution_logs_owner on public.execution_logs
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists risk_limits_owner on public.risk_limits;
create policy risk_limits_owner on public.risk_limits
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists notifications_owner on public.notifications;
create policy notifications_owner on public.notifications
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists audit_logs_owner on public.audit_logs;
create policy audit_logs_owner on public.audit_logs
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists api_keys_owner on public.api_keys;
create policy api_keys_owner on public.api_keys
  for select to authenticated
  using (user_id = (select private.current_user_id()));

drop policy if exists billing_owner on public.billing_events;
create policy billing_owner on public.billing_events
  for select to authenticated
  using (user_id = (select private.current_user_id()));

-- No policies on idempotency_keys, auth_nonces, or platform_settings.
-- With RLS forced and no policy, anon and authenticated see nothing.
