import bcrypt from 'bcryptjs';
import { config } from './config';
import { getDb, nowIso } from './db';
import { quantGet, quantPost } from './quant';

const CATALOG_FALLBACK = [
  { id: 'momentum-btc', template: 'momentum', name: 'Momentum Agent', category: 'Momentum', tagline: 'BTC momentum with an EMA and rate-of-change filter.', symbols: ['BTC-USD'], timeframe: '1d', params: { fast: 12, slow: 26, roc_period: 20, target_weight: 0.95 }, risk: { stop_loss_bps: 800, max_leverage: 1, allow_short: false, rebalance_band: 0.08 } },
];

export async function seedIfEmpty() {
  if (!config.seedDemo) return { seeded: false };
  const db = await getDb();
  const existing = await db.get<{ n: number }>('select count(*) as n from users');
  if (existing && Number(existing.n) > 0) {
    const halt = await db.get("select key from platform_settings where key = 'global_halt'");
    if (!halt) {
      await db.run("insert into platform_settings (key, value, updated_at) values ('global_halt', ?, ?)", [
        JSON.stringify({ halted: false }),
        nowIso(),
      ]);
    }
    return { seeded: false };
  }

  const stamp = nowIso();
  const password = await bcrypt.hash(config.demoPassword, 10);
  const demo = await db.run(
    'insert into users (email, password_hash, role, display_name, emergency_stop, created_at, updated_at) values (?, ?, ?, ?, 0, ?, ?)',
    ['demo@vireo.app', password, 'user', 'Demo Trader', stamp, stamp],
  );
  const developer = await db.run(
    'insert into users (email, password_hash, role, display_name, emergency_stop, created_at, updated_at) values (?, ?, ?, ?, 0, ?, ?)',
    ['dev@vireo.app', await bcrypt.hash('DevPaper123!', 10), 'developer', 'Demo Developer', stamp, stamp],
  );
  await db.run(
    'insert into users (email, password_hash, role, display_name, emergency_stop, created_at, updated_at) values (?, ?, ?, ?, 0, ?, ?)',
    ['admin@vireo.app', await bcrypt.hash('AdminPaper123!', 10), 'admin', 'Demo Admin', stamp, stamp],
  );
  for (const userId of [demo.id, developer.id]) {
    await db.run(
      'insert into user_profiles (user_id, bio, timezone, totp_enabled, created_at, updated_at) values (?, ?, ?, 0, ?, ?)',
      [userId, 'Paper-trading workspace.', 'UTC', stamp, stamp],
    );
    await db.run(
      `insert into risk_limits (user_id, portfolio_id, max_daily_loss, max_drawdown_bps, max_trade_usd, max_asset_exposure_bps, max_leverage, max_concentration_bps, max_trades_per_day, stale_price_ms, updated_at)
       values (?, null, '5000', 2000, '25000', 6000, '2', 7000, 40, ?, ?)`,
      [userId, 48 * 60 * 60 * 1000, stamp],
    );
  }
  const portfolio = await db.run(
    `insert into portfolios (user_id, name, base_currency, starting_cash, cash, status, automation_paused, created_at, updated_at)
     values (?, ?, 'USD', '100000', '100000', 'active', 0, ?, ?)`,
    [demo.id, 'Paper portfolio', stamp, stamp],
  );
  await db.run(
    'insert into transactions (user_id, portfolio_id, kind, amount, mode, metadata, created_at) values (?, ?, ?, ?, ?, ?, ?)',
    [demo.id, portfolio.id, 'paper_credit', '100000', 'paper', JSON.stringify({ note: 'Opening paper balance. Not a deposit of real funds.' }), stamp],
  );

  let catalog = CATALOG_FALLBACK as Array<Record<string, unknown>>;
  try {
    const remote = await quantGet<{ catalog: Array<Record<string, unknown>> }>('/templates');
    if (remote.catalog?.length) catalog = remote.catalog;
  } catch {
    // The fallback catalog still lets the marketplace render. Backtests retry later.
  }

  let featuredId = 0;
  for (const item of catalog) {
    const slug = String(item.id);
    const agent = await db.run(
      `insert into agents (owner_id, name, slug, description, category, visibility, status, template, created_at, updated_at)
       values (?, ?, ?, ?, ?, 'marketplace', 'published', ?, ?, ?)`,
      [developer.id, String(item.name), slug, String(item.description || item.tagline || ''), String(item.category), String(item.template), stamp, stamp],
    );
    const spec = {
      catalogId: item.id,
      template: item.template,
      symbols: item.symbols,
      timeframe: item.timeframe || '1d',
      params: item.params || {},
      risk: item.risk || {},
      spec: item.spec,
    };
    const version = await db.run(
      'insert into agent_versions (agent_id, version, spec, changelog, created_at) values (?, 1, ?, ?, ?)',
      [agent.id, JSON.stringify(spec), 'Initial published version', stamp],
    );
    await db.run(
      'insert into agent_configurations (agent_id, version_id, assets, timeframe, risk, created_at) values (?, ?, ?, ?, ?, ?)',
      [agent.id, version.id, JSON.stringify(item.symbols || []), String(item.timeframe || '1d'), JSON.stringify(item.risk || {}), stamp],
    );
    await db.run(
      'insert into marketplace_listings (agent_id, tagline, fee_bps, min_allocation_usd, featured, published_at) values (?, ?, ?, ?, ?, ?)',
      [agent.id, String(item.tagline || ''), 0, '100', item.category === 'Momentum' ? 1 : 0, stamp],
    );
    await db.run(
      'insert into strategies (agent_id, developer_id, name, category, spec, status, created_at) values (?, ?, ?, ?, ?, ?, ?)',
      [agent.id, developer.id, String(item.name), String(item.category), JSON.stringify(spec), 'approved', stamp],
    );
    try {
      const backtest = await quantPost<{ data_source: string; splits: Record<string, { metrics: unknown; equity: unknown; trades: unknown }> }>('/backtest', {
        template: item.template,
        symbols: item.symbols,
        timeframe: item.timeframe || '1d',
        catalog_id: item.id,
        capital: 100000,
        fee_bps: 10,
        slippage_bps: 5,
        prefer: 'bundled',
      });
      const stored = await db.run(
        'insert into backtests (user_id, agent_id, config, status, data_source, created_at, finished_at) values (?, ?, ?, ?, ?, ?, ?)',
        [developer.id, agent.id, JSON.stringify(spec), 'succeeded', backtest.data_source, stamp, nowIso()],
      );
      for (const [split, result] of Object.entries(backtest.splits)) {
        await db.run(
          'insert into backtest_results (backtest_id, split, metrics, equity, trades) values (?, ?, ?, ?, ?)',
          [stored.id, split, JSON.stringify(result.metrics), JSON.stringify(result.equity), JSON.stringify(result.trades)],
        );
      }
      const full = backtest.splits.full?.metrics || {};
      await db.run(
        'insert into agent_performance (agent_id, origin, as_of, metrics) values (?, ?, ?, ?)',
        [agent.id, 'backtest', nowIso(), JSON.stringify({ ...(full as object), dataSource: backtest.data_source, origin: 'backtest' })],
      );
    } catch (error) {
      await db.run(
        'insert into backtests (user_id, agent_id, config, status, data_source, error, created_at) values (?, ?, ?, ?, ?, ?, ?)',
        [developer.id, agent.id, JSON.stringify(spec), 'failed', 'unavailable', String(error), stamp],
      );
    }
    if (slug === 'momentum-btc') featuredId = agent.id;
  }

  if (featuredId) {
    const version = await db.get<{ id: number }>('select id from agent_versions where agent_id = ? order by version desc limit 1', [featuredId]);
    const deployment = await db.run(
      `insert into agent_deployments (agent_id, user_id, portfolio_id, mode, status, version_id, created_at, updated_at)
       values (?, ?, ?, 'paper', 'paused', ?, ?, ?)`,
      [featuredId, demo.id, portfolio.id, version?.id ?? null, stamp, stamp],
    );
    await db.run(
      `insert into agent_permissions (deployment_id, session_public_address, approved_assets, approved_targets, max_trade_usd, max_daily_spend_usd, max_allocation_bps, max_leverage, expires_at, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [deployment.id, null, JSON.stringify(['BTC-USD']), JSON.stringify([]), '10000', '20000', 5000, '1', null, stamp],
    );
    await db.run(
      'insert into subscriptions (user_id, agent_id, plan, status, price_usd, period_start, created_at) values (?, ?, ?, ?, ?, ?, ?)',
      [demo.id, featuredId, 'free', 'active', '0', stamp, stamp],
    );
  }

  await db.run('insert into notifications (user_id, kind, title, body, created_at) values (?, ?, ?, ?, ?)', [
    demo.id,
    'system',
    'Paper trading only',
    'This workspace uses paper balances and Robinhood Chain testnet settings. Real-money automated execution is disabled.',
    stamp,
  ]);
  await db.run(
    "insert into platform_settings (key, value, updated_at) values ('global_halt', ?, ?)",
    [JSON.stringify({ halted: false }), stamp],
  );
  return { seeded: true, demoUserId: demo.id, portfolioId: portfolio.id };
}
