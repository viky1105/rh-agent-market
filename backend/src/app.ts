import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import { legacyWalletEmails, normalizeAddress, recoverSigner, walletPlaceholderEmail, walletSignInMessage } from './walletAuth';
import { z } from 'zod';
import { config, earlyAccessModeEnabled, REAL_MONEY_EXECUTION_ENABLED } from './config';
import { flag, getDb, json, nowIso, num } from './db';
import { getCandles, getQuote, listSymbols } from './market';
import { runOrchestrator } from './orchestrator';
import { quantHealthy, quantPost } from './quant';
import { emergencyStop, matchOpenOrders, placeOrder, portfolioSnapshot, rebalancePortfolio } from './trading';

export interface AuthedRequest extends Request {
  user?: { id: number; email: string; role: string; displayName: string };
}

const CATEGORIES = [
  'Momentum',
  'Mean Reversion',
  'Trend Following',
  'Arbitrage',
  'Portfolio Rebalancing',
  'Correlation Trading',
  'Hedging',
  'Long/Short',
  'Volatility Strategies',
  'Custom Strategies',
];

function sign(user: { id: number; email: string; role: string }) {
  return jwt.sign({ sub: user.id, email: user.email, role: user.role }, config.jwtSecret, { expiresIn: '7d' });
}

async function audit(userId: number | null, action: string, entity: string, entityId: string | null, ip: string | undefined, metadata: unknown) {
  const db = await getDb();
  await db.run(
    'insert into audit_logs (user_id, action, entity, entity_id, ip, metadata, created_at) values (?, ?, ?, ?, ?, ?, ?)',
    [userId, action, entity, entityId, ip || null, JSON.stringify(metadata ?? {}), nowIso()],
  );
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    const payload = jwt.verify(token, config.jwtSecret) as unknown as { sub: number };
    const db = await getDb();
    const user = await db.get<Record<string, unknown>>('select * from users where id = ?', [Number(payload.sub)]);
    if (!user) return res.status(401).json({ error: 'Authentication required' });
    req.user = {
      id: Number(user.id),
      email: String(user.email),
      role: String(user.role),
      displayName: String(user.display_name),
    };
    next();
  } catch {
    return res.status(401).json({ error: 'Authentication required' });
  }
}

function requireRole(...roles: string[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) return res.status(403).json({ error: 'Insufficient role' });
    next();
  };
}

function asyncHandler(fn: (req: AuthedRequest, res: Response) => Promise<unknown>) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

async function withIdempotency(req: AuthedRequest, res: Response, handler: () => Promise<{ status: number; body: unknown }>) {
  const key = String(req.header('Idempotency-Key') || '');
  if (!key || !req.user) {
    const result = await handler();
    return res.status(result.status).json(result.body);
  }
  const db = await getDb();
  const existing = await db.get<Record<string, unknown>>(
    'select * from idempotency_keys where user_id = ? and idempotency_key = ?',
    [req.user.id, key],
  );
  if (existing) {
    res.setHeader('Idempotency-Replayed', 'true');
    return res.status(Number(existing.status_code)).json(json(existing.response, {}));
  }
  const result = await handler();
  await db.run(
    'insert into idempotency_keys (user_id, idempotency_key, request_hash, status_code, response, created_at) values (?, ?, ?, ?, ?, ?)',
    [req.user.id, key, crypto.createHash('sha256').update(JSON.stringify(req.body ?? {})).digest('hex'), result.status, JSON.stringify(result.body), nowIso()],
  );
  return res.status(result.status).json(result.body);
}

function publicUser(user: Record<string, unknown>, walletAddress?: string | null) {
  return {
    id: Number(user.id),
    email: String(user.email),
    role: String(user.role),
    displayName: String(user.display_name),
    emergencyStop: flag(user.emergency_stop),
    walletAddress: walletAddress || null,
  };
}

async function walletForUser(userId: number): Promise<string | null> {
  const db = await getDb();
  const row = await db.get<{ address: string }>(
    'select address from connected_wallets where user_id = ? order by is_primary desc, id asc limit 1',
    [userId],
  );
  return row?.address ? String(row.address).toLowerCase() : null;
}

async function findUserByWallet(address: string) {
  const db = await getDb();
  const linked = await db.get<Record<string, unknown>>(
    `select u.* from connected_wallets w
     join users u on u.id = w.user_id
     where lower(w.address) = ?
     order by w.id asc limit 1`,
    [address],
  );
  if (linked) return linked;
  for (const email of legacyWalletEmails(address)) {
    const user = await db.get<Record<string, unknown>>('select * from users where email = ?', [email]);
    if (user) return user;
  }
  return undefined;
}

async function ensureWalletWorkspace(userId: number, address: string) {
  const db = await getDb();
  const stamp = nowIso();
  const profile = await db.get('select id from user_profiles where user_id = ?', [userId]);
  if (!profile) {
    await db.run(
      'insert into user_profiles (user_id, bio, timezone, totp_enabled, created_at, updated_at) values (?, ?, ?, 0, ?, ?)',
      [userId, '', 'UTC', stamp, stamp],
    );
  }
  const limits = await db.get('select id from risk_limits where user_id = ?', [userId]);
  if (!limits) {
    await db.run(
      `insert into risk_limits (user_id, max_daily_loss, max_drawdown_bps, max_trade_usd, max_asset_exposure_bps, max_leverage, max_concentration_bps, max_trades_per_day, stale_price_ms, updated_at)
       values (?, '5000', 2000, '25000', 6000, '2', 7000, 40, ?, ?)`,
      [userId, 48 * 60 * 60 * 1000, stamp],
    );
  }
  let portfolio = await db.get<{ id: number }>('select id from portfolios where user_id = ? order by id asc limit 1', [userId]);
  if (!portfolio) {
    const created = await db.run(
      `insert into portfolios (user_id, name, base_currency, starting_cash, cash, status, automation_paused, created_at, updated_at)
       values (?, 'Paper portfolio', 'USD', '100000', '100000', 'active', 0, ?, ?)`,
      [userId, stamp, stamp],
    );
    portfolio = { id: created.id };
  }
  await db.run(
    `insert into connected_wallets (user_id, address, chain_id, wallet_type, is_primary, created_at)
     values (?, ?, 46630, 'injected', 1, ?)
     on conflict (user_id, address, chain_id) do nothing`,
    [userId, address, stamp],
  );
  return portfolio.id;
}

async function ensureWalletAccount(address: string) {
  const db = await getDb();
  const existing = await findUserByWallet(address);
  if (existing) {
    const portfolioId = await ensureWalletWorkspace(Number(existing.id), address);
    return { user: existing, created: false, portfolioId };
  }

  const stamp = nowIso();
  const email = walletPlaceholderEmail(address);
  let createdId = 0;
  try {
    const created = await db.run(
      'insert into users (email, password_hash, role, display_name, emergency_stop, created_at, updated_at) values (?, ?, ?, ?, 0, ?, ?)',
      [email, await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10), 'user', `${address.slice(0, 6)}…${address.slice(-4)}`, stamp, stamp],
    );
    createdId = created.id;
  } catch {
    const raced = await findUserByWallet(address);
    if (!raced) throw new Error('Unable to create wallet account');
    const portfolioId = await ensureWalletWorkspace(Number(raced.id), address);
    return { user: raced, created: false, portfolioId };
  }
  const portfolioId = await ensureWalletWorkspace(createdId, address);
  const user = await db.get<Record<string, unknown>>('select * from users where id = ?', [createdId]);
  return { user: user!, created: true, portfolioId };
}

async function agentPayload(agentId: number) {
  const db = await getDb();
  const agent = await db.get<Record<string, unknown>>('select * from agents where id = ?', [agentId]);
  if (!agent) return null;
  const listing = await db.get<Record<string, unknown>>('select * from marketplace_listings where agent_id = ?', [agentId]);
  const performance = await db.all<Record<string, unknown>>(
    'select * from agent_performance where agent_id = ? order by id desc',
    [agentId],
  );
  const version = await db.get<Record<string, unknown>>('select * from agent_versions where agent_id = ? order by version desc limit 1', [agentId]);
  const backtest = await db.get<Record<string, unknown>>(
    "select * from backtests where agent_id = ? and status = 'succeeded' order by id desc limit 1",
    [agentId],
  );
  const results = backtest
    ? await db.all<Record<string, unknown>>('select split, metrics, equity, trades from backtest_results where backtest_id = ?', [Number(backtest.id)])
    : [];
  return {
    id: Number(agent.id),
    ownerId: Number(agent.owner_id),
    name: agent.name,
    slug: agent.slug,
    description: agent.description,
    category: agent.category,
    visibility: agent.visibility,
    status: agent.status,
    template: agent.template,
    listing: listing
      ? {
          tagline: listing.tagline,
          feeBps: num(listing.fee_bps),
          minAllocationUsd: num(listing.min_allocation_usd),
          featured: flag(listing.featured),
        }
      : null,
    spec: version ? json(version.spec, {}) : {},
    version: version ? Number(version.version) : null,
    performance: performance.map((row) => ({
      origin: row.origin,
      asOf: row.as_of,
      metrics: json(row.metrics, {}),
    })),
    backtest: backtest
      ? {
          id: Number(backtest.id),
          dataSource: backtest.data_source,
          origin: 'backtest',
          splits: Object.fromEntries(
            results.map((row) => [
              row.split,
              { metrics: json(row.metrics, {}), equity: json(row.equity, []), trades: json(row.trades, []) },
            ]),
          ),
        }
      : null,
  };
}

async function paperEquityCurve(userId: number, starting: number, currentEquity: number) {
  const db = await getDb();
  const portfolios = await db.all<Record<string, unknown>>('select created_at from portfolios where user_id = ? order by id', [userId]);
  const trades = await db.all<Record<string, unknown>>(
    'select symbol, side, quantity, price, fee, executed_at from trades where user_id = ? order by executed_at, id',
    [userId],
  );
  const startTs = portfolios[0]?.created_at ? Math.floor(Date.parse(String(portfolios[0].created_at)) / 1000) : Math.floor(Date.now() / 1000);
  const points: Array<{ t: number; equity: number }> = [{ t: startTs, equity: starting }];
  let cash = starting;
  const qty = new Map<string, number>();
  const mark = new Map<string, number>();
  for (const trade of trades) {
    const symbol = String(trade.symbol);
    const quantity = num(trade.quantity);
    const price = num(trade.price);
    const fee = num(trade.fee);
    const signed = trade.side === 'sell' ? -quantity : quantity;
    cash += trade.side === 'sell' ? quantity * price - fee : -(quantity * price + fee);
    qty.set(symbol, (qty.get(symbol) || 0) + signed);
    mark.set(symbol, price);
    let equity = cash;
    for (const [held, amount] of qty) equity += amount * (mark.get(held) || 0);
    const t = Math.floor(Date.parse(String(trade.executed_at)) / 1000);
    if (Number.isFinite(t)) points.push({ t, equity });
  }
  const now = Math.floor(Date.now() / 1000);
  const last = points[points.length - 1];
  if (!last || last.t !== now || Math.abs(last.equity - currentEquity) > 0.01) {
    points.push({ t: Math.max(now, (last?.t || now) + 1), equity: currentEquity });
  }
  return points;
}

export function createApp() {
  const app = express();
  app.use(helmet({ contentSecurityPolicy: false }));
  const corsOrigin = config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((value) => value.trim());
  app.use(cors({ origin: corsOrigin, credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: 300,
      standardHeaders: true,
      legacyHeaders: false,
    }),
  );

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'vhand-backend',
      realMoney: REAL_MONEY_EXECUTION_ENABLED,
      paperTrading: true,
      chain: { testnet: 46630, mainnet: 4663 },
    });
  });

  app.get(
    '/health/ready',
    asyncHandler(async (_req, res) => {
      const db = await getDb();
      await db.get('select 1 as ok');
      const quant = await quantHealthy();
      res.json({ status: 'ok', db: db.dialect, quant: quant ? 'up' : 'down', realMoney: false });
    }),
  );

  app.get('/api/config', (_req, res) => {
    res.json({
      realMoney: false,
      paperTrading: true,
      testnet: {
        chainId: 46630,
        chainIdHex: '0xb626',
        name: 'Robinhood Chain Testnet',
        rpcUrl: 'https://rpc.testnet.chain.robinhood.com',
        explorer: 'https://explorer.testnet.chain.robinhood.com',
        currency: 'ETH',
        entryPointV07: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
      },
      mainnet: { chainId: 4663, rpcUrl: 'https://rpc.mainnet.chain.robinhood.com', execution: 'disabled' },
      categories: CATEGORIES,
      earlyAccessMode: earlyAccessModeEnabled(),
    });
  });

  const authLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
  const earlyAccessLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });

  app.post(
    '/api/early-access',
    earlyAccessLimit,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          xHandle: z.string(),
          followedX: z.boolean().optional(),
        })
        .parse(req.body ?? {});
      const xHandle = body.xHandle.trim().replace(/^@+/, '').toLowerCase();
      if (!/^[a-z0-9_]{1,15}$/.test(xHandle)) {
        return res.status(400).json({ error: 'Enter a valid X handle using 1 to 15 letters, numbers, or underscores.' });
      }
      const followedX = body.followedX === true;
      const db = await getDb();
      const existing = await db.get<{ x_handle: string }>('select x_handle from early_access_waitlist where lower(x_handle) = ?', [xHandle]);
      const markFollowed = async () => {
        if (db.dialect === 'postgres') {
          await db.run('update early_access_waitlist set followed_x = followed_x or ? where lower(x_handle) = ?', [followedX, xHandle]);
        } else {
          await db.run(
            'update early_access_waitlist set followed_x = case when followed_x = 1 or ? = 1 then 1 else 0 end where lower(x_handle) = ?',
            [followedX ? 1 : 0, xHandle],
          );
        }
      };
      if (existing) {
        await markFollowed();
        return res.json({ ok: true, alreadyRegistered: true, xHandle });
      }
      try {
        await db.run(
          'insert into early_access_waitlist (id, x_handle, followed_x, source, created_at) values (?, ?, ?, ?, ?)',
          [crypto.randomUUID(), xHandle, db.dialect === 'postgres' ? followedX : followedX ? 1 : 0, 'vhand.xyz', nowIso()],
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code = typeof error === 'object' && error && 'code' in error ? String((error as { code?: string }).code) : '';
        if (code !== '23505' && !/unique/i.test(message)) throw error;
        await markFollowed();
        return res.json({ ok: true, alreadyRegistered: true, xHandle });
      }
      res.status(201).json({ ok: true, alreadyRegistered: false, xHandle });
    }),
  );

  app.post('/api/auth/register', authLimit, (_req, res) => {
    res.status(410).json({ error: 'Email registration is disabled. Connect a wallet to create an account.' });
  });

  app.post('/api/auth/login', authLimit, (_req, res) => {
    res.status(410).json({ error: 'Email login is disabled. Connect a wallet to sign in.' });
  });

  app.post('/api/auth/demo', authLimit, (_req, res) => {
    res.status(410).json({ error: 'Demo password login is disabled. Connect a wallet to sign in.' });
  });

  app.post(
    '/api/auth/wallet/nonce',
    authLimit,
    asyncHandler(async (req, res) => {
      const body = z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/) }).parse(req.body);
      let address = '';
      try {
        address = normalizeAddress(body.address);
      } catch {
        return res.status(400).json({ error: 'Invalid wallet address' });
      }
      const nonce = crypto.randomBytes(16).toString('hex');
      const db = await getDb();
      const expires = new Date(Date.now() + 10 * 60_000).toISOString();
      await db.run('insert into auth_nonces (address, nonce, expires_at, used, created_at) values (?, ?, ?, 0, ?)', [
        address,
        nonce,
        expires,
        nowIso(),
      ]);
      res.json({ nonce, address, message: walletSignInMessage(address, nonce), expiresAt: expires });
    }),
  );

  app.post(
    '/api/auth/wallet/verify',
    authLimit,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
          signature: z.string().min(10),
          nonce: z.string().min(8),
        })
        .parse(req.body);
      let address = '';
      try {
        address = normalizeAddress(body.address);
      } catch {
        return res.status(400).json({ error: 'Invalid wallet address' });
      }
      const db = await getDb();
      const row = await db.get<Record<string, unknown>>('select * from auth_nonces where nonce = ? and address = ?', [body.nonce, address]);
      if (!row || flag(row.used) || Date.parse(String(row.expires_at)) < Date.now()) {
        return res.status(401).json({ error: 'Nonce is invalid or expired' });
      }
      const message = walletSignInMessage(address, body.nonce);
      let recovered = '';
      try {
        recovered = recoverSigner(message, body.signature);
      } catch {
        return res.status(401).json({ error: 'Signature could not be verified' });
      }
      if (recovered !== address) return res.status(401).json({ error: 'Signature does not match address' });
      await db.run('update auth_nonces set used = 1 where id = ? and used = 0', [Number(row.id)]);
      const account = await ensureWalletAccount(address);
      await audit(Number(account.user.id), account.created ? 'auth.wallet_signup' : 'auth.wallet_login', 'user', String(account.user.id), req.ip, {
        address,
      });
      res.status(account.created ? 201 : 200).json({
        token: sign({ id: Number(account.user.id), email: String(account.user.email), role: String(account.user.role) }),
        user: publicUser(account.user, address),
        portfolioId: account.portfolioId,
        created: account.created,
        walletAddress: address,
      });
    }),
  );

  app.get(
    '/api/auth/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const user = await db.get<Record<string, unknown>>('select * from users where id = ?', [req.user!.id]);
      res.json({ user: publicUser(user!, await walletForUser(req.user!.id)) });
    }),
  );

  app.get(
    '/api/marketplace',
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const q = String(req.query.q || '').toLowerCase();
      const category = String(req.query.category || '');
      const sort = String(req.query.sort || 'return');
      const agents = await db.all<Record<string, unknown>>(
        "select * from agents where visibility = 'marketplace' and status = 'published' order by id",
      );
      const rows: Array<NonNullable<Awaited<ReturnType<typeof agentPayload>>>> = [];
      for (const agent of agents) {
        const payload = await agentPayload(Number(agent.id));
        if (!payload) continue;
        if (category && payload.category !== category) continue;
        const hay = `${payload.name} ${payload.description} ${payload.category}`.toLowerCase();
        if (q && !hay.includes(q)) continue;
        rows.push(payload);
      }
      const metric = (row: (typeof rows)[number], key: string) => {
        const backtest = row.performance.find((item) => item.origin === 'backtest');
        const value = backtest ? (backtest.metrics as Record<string, unknown>)[key] : null;
        return typeof value === 'number' ? value : -Infinity;
      };
      rows.sort((a, b) => {
        if (sort === 'sharpe') return metric(b, 'sharpe') - metric(a, 'sharpe');
        if (sort === 'drawdown') return metric(a, 'max_drawdown') - metric(b, 'max_drawdown');
        return metric(b, 'total_return') - metric(a, 'total_return');
      });
      res.json({ origin: 'backtest', agents: rows, categories: CATEGORIES });
    }),
  );

  app.get(
    '/api/agents/compare',
    asyncHandler(async (req, res) => {
      const ids = String(req.query.ids || '')
        .split(',')
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value) && value > 0)
        .slice(0, 4);
      const agents = [];
      for (const id of ids) {
        const payload = await agentPayload(id);
        if (payload && payload.status === 'published') agents.push(payload);
      }
      res.json({ origin: 'backtest', agents });
    }),
  );

  app.get(
    '/api/agents/:id',
    asyncHandler(async (req, res) => {
      const payload = await agentPayload(Number(req.params.id));
      if (!payload) return res.status(404).json({ error: 'Agent not found' });
      if (payload.visibility !== 'marketplace' || payload.status !== 'published') {
        const header = req.headers.authorization || '';
        if (!header.startsWith('Bearer ')) return res.status(404).json({ error: 'Agent not found' });
      }
      const db = await getDb();
      const logs = await db.all<Record<string, unknown>>(
        `select l.* from execution_logs l
         left join agent_deployments d on d.id = l.deployment_id
         where d.agent_id = ? order by l.id desc limit 50`,
        [payload.id],
      );
      res.json({
        agent: payload,
        logs: logs.map((row) => ({ ...row, detail: json(row.detail, {}) })),
        live: { enabled: false, reason: 'Live trading is turned off. Real-money execution cannot be enabled in this deployment.' },
      });
    }),
  );

  app.post(
    '/api/agents',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          name: z.string().min(2).max(80),
          description: z.string().max(2000).default(''),
          category: z.enum(CATEGORIES as [string, ...string[]]),
          template: z.string().min(2),
          symbols: z.array(z.string()).min(1).max(8),
          timeframe: z.enum(['15m', '1h', '1d']).default('1d'),
          params: z.record(z.unknown()).default({}),
          risk: z.record(z.unknown()).default({}),
          spec: z.record(z.unknown()).optional(),
          publish: z.boolean().default(false),
        })
        .parse(req.body);
      if (body.template === 'custom' && body.spec) {
        const verdict = await quantPost<{ ok: boolean; errors: string[] }>('/strategy/validate', { spec: body.spec }).catch(() => ({
          ok: false,
          errors: ['Quant engine unavailable for spec validation'],
        }));
        if (!verdict.ok) return res.status(400).json({ error: 'Invalid strategy spec', details: verdict.errors });
      }
      const db = await getDb();
      const stamp = nowIso();
      const slug = `${body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
      const publish = body.publish && (req.user!.role === 'developer' || req.user!.role === 'admin');
      const agent = await db.run(
        `insert into agents (owner_id, name, slug, description, category, visibility, status, template, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          req.user!.id,
          body.name,
          slug,
          body.description,
          body.category,
          publish ? 'marketplace' : 'private',
          publish ? 'pending_review' : 'draft',
          body.template,
          stamp,
          stamp,
        ],
      );
      const spec = { template: body.template, symbols: body.symbols, timeframe: body.timeframe, params: body.params, risk: body.risk, spec: body.spec };
      const version = await db.run(
        'insert into agent_versions (agent_id, version, spec, changelog, created_at) values (?, 1, ?, ?, ?)',
        [agent.id, JSON.stringify(spec), 'Created in the studio', stamp],
      );
      await db.run(
        'insert into agent_configurations (agent_id, version_id, assets, timeframe, risk, created_at) values (?, ?, ?, ?, ?, ?)',
        [agent.id, version.id, JSON.stringify(body.symbols), body.timeframe, JSON.stringify(body.risk), stamp],
      );
      await audit(req.user!.id, 'agent.create', 'agent', String(agent.id), req.ip, { template: body.template });
      res.status(201).json({ agent: await agentPayload(agent.id) });
    }),
  );

  app.post(
    '/api/agents/:id/deploy',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z.object({ portfolioId: z.number().int().positive(), mode: z.enum(['paper', 'backtest']).default('paper') }).parse(req.body);
      if ((req.body as { mode?: string }).mode === 'live') return res.status(403).json({ error: 'Live deployment is disabled', code: 'REAL_MONEY_DISABLED' });
      const db = await getDb();
      const agent = await db.get<Record<string, unknown>>('select * from agents where id = ?', [Number(req.params.id)]);
      const portfolio = await db.get<Record<string, unknown>>('select * from portfolios where id = ? and user_id = ?', [body.portfolioId, req.user!.id]);
      if (!agent || !portfolio) return res.status(404).json({ error: 'Agent or portfolio not found' });
      const version = await db.get<{ id: number }>('select id from agent_versions where agent_id = ? order by version desc limit 1', [Number(agent.id)]);
      const stamp = nowIso();
      const deployment = await db.run(
        `insert into agent_deployments (agent_id, user_id, portfolio_id, mode, status, version_id, created_at, updated_at)
         values (?, ?, ?, ?, 'active', ?, ?, ?)`,
        [Number(agent.id), req.user!.id, body.portfolioId, body.mode, version?.id ?? null, stamp, stamp],
      );
      const spec = version
        ? json<{ symbols?: string[] }>((await db.get<Record<string, unknown>>('select spec from agent_versions where id = ?', [version.id]))?.spec, {})
        : {};
      await db.run(
        `insert into agent_permissions (deployment_id, approved_assets, approved_targets, max_trade_usd, max_daily_spend_usd, max_allocation_bps, max_leverage, created_at)
         values (?, ?, '[]', '10000', '20000', 5000, '1', ?)`,
        [deployment.id, JSON.stringify(spec.symbols || []), stamp],
      );
      await audit(req.user!.id, 'agent.deploy', 'deployment', String(deployment.id), req.ip, { mode: body.mode });
      res.status(201).json({ deploymentId: deployment.id, mode: body.mode, status: 'active' });
    }),
  );

  app.post(
    '/api/agents/:id/subscribe',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z.object({ plan: z.enum(['free', 'premium']).default('free') }).parse(req.body);
      const db = await getDb();
      const agent = await db.get('select id from agents where id = ?', [Number(req.params.id)]);
      if (!agent) return res.status(404).json({ error: 'Agent not found' });
      const stamp = nowIso();
      const price = body.plan === 'premium' ? '29' : '0';
      const sub = await db.run(
        'insert into subscriptions (user_id, agent_id, plan, status, price_usd, period_start, created_at) values (?, ?, ?, ?, ?, ?, ?)',
        [req.user!.id, Number(req.params.id), body.plan, 'active', price, stamp, stamp],
      );
      await db.run(
        'insert into billing_events (user_id, subscription_id, amount_usd, status, adapter, reference, created_at) values (?, ?, ?, ?, ?, ?, ?)',
        [req.user!.id, sub.id, price, 'recorded', 'offline_manual', `paper-${sub.id}`, stamp],
      );
      res.status(201).json({
        subscriptionId: sub.id,
        plan: body.plan,
        charged: false,
        adapter: 'offline_manual',
        note: 'No card was charged. The offline billing adapter recorded this paper subscription.',
      });
    }),
  );

  app.get(
    '/api/deployments',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all<Record<string, unknown>>(
        `select d.*, a.name as agent_name, a.category, a.template
         from agent_deployments d join agents a on a.id = d.agent_id
         where d.user_id = ? order by d.id desc`,
        [req.user!.id],
      );
      const deployments = [];
      for (const row of rows) {
        const permission = await db.get<Record<string, unknown>>(
          'select * from agent_permissions where deployment_id = ? order by id desc limit 1',
          [Number(row.id)],
        );
        deployments.push({
          id: Number(row.id),
          agentId: Number(row.agent_id),
          agentName: row.agent_name,
          category: row.category,
          template: row.template,
          portfolioId: Number(row.portfolio_id),
          mode: row.mode,
          status: row.status,
          permission: permission
            ? {
                id: Number(permission.id),
                approvedAssets: json(permission.approved_assets, []),
                maxTradeUsd: num(permission.max_trade_usd),
                maxDailySpendUsd: num(permission.max_daily_spend_usd),
                maxAllocationBps: num(permission.max_allocation_bps),
                maxLeverage: num(permission.max_leverage),
                expiresAt: permission.expires_at,
                revokedAt: permission.revoked_at,
                sessionPublicAddress: permission.session_public_address,
              }
            : null,
        });
      }
      res.json({ deployments });
    }),
  );

  app.post(
    '/api/deployments/:id/:action',
    requireAuth,
    asyncHandler(async (req, res) => {
      const action = req.params.action;
      if (!['pause', 'resume', 'stop'].includes(action)) return res.status(404).json({ error: 'Unknown action' });
      const db = await getDb();
      const row = await db.get<Record<string, unknown>>('select * from agent_deployments where id = ? and user_id = ?', [
        Number(req.params.id),
        req.user!.id,
      ]);
      if (!row) return res.status(404).json({ error: 'Deployment not found' });
      const status = action === 'pause' ? 'paused' : action === 'resume' ? 'active' : 'stopped';
      if (action === 'resume') {
        const user = await db.get<Record<string, unknown>>('select emergency_stop from users where id = ?', [req.user!.id]);
        if (flag(user?.emergency_stop)) return res.status(409).json({ error: 'Clear the emergency stop before resuming agents' });
      }
      await db.run('update agent_deployments set status = ?, updated_at = ? where id = ?', [status, nowIso(), Number(row.id)]);
      await audit(req.user!.id, `deployment.${action}`, 'deployment', String(row.id), req.ip, {});
      res.json({ id: Number(row.id), status });
    }),
  );

  app.put(
    '/api/deployments/:id/permissions',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          approvedAssets: z.array(z.string()).max(12),
          approvedTargets: z.array(z.string().regex(/^0x[0-9a-fA-F]{40}$/)).max(8).default([]),
          maxTradeUsd: z.number().positive(),
          maxDailySpendUsd: z.number().positive(),
          maxAllocationBps: z.number().int().min(0).max(10000),
          maxLeverage: z.number().min(1).max(3),
          expiresAt: z.string().datetime().nullable().optional(),
          sessionPublicAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/).nullable().optional(),
        })
        .parse(req.body);
      const db = await getDb();
      const deployment = await db.get('select id from agent_deployments where id = ? and user_id = ?', [Number(req.params.id), req.user!.id]);
      if (!deployment) return res.status(404).json({ error: 'Deployment not found' });
      const stamp = nowIso();
      await db.run('update agent_permissions set revoked_at = ? where deployment_id = ? and revoked_at is null', [stamp, Number(req.params.id)]);
      const created = await db.run(
        `insert into agent_permissions (deployment_id, session_public_address, approved_assets, approved_targets, max_trade_usd, max_daily_spend_usd, max_allocation_bps, max_leverage, expires_at, created_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          Number(req.params.id),
          body.sessionPublicAddress ?? null,
          JSON.stringify(body.approvedAssets),
          JSON.stringify(body.approvedTargets),
          String(body.maxTradeUsd),
          String(body.maxDailySpendUsd),
          body.maxAllocationBps,
          String(body.maxLeverage),
          body.expiresAt ?? null,
          stamp,
        ],
      );
      res.json({ permissionId: created.id });
    }),
  );

  app.post(
    '/api/deployments/:id/permissions/revoke',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const deployment = await db.get('select id from agent_deployments where id = ? and user_id = ?', [Number(req.params.id), req.user!.id]);
      if (!deployment) return res.status(404).json({ error: 'Deployment not found' });
      await db.run('update agent_permissions set revoked_at = ? where deployment_id = ? and revoked_at is null', [nowIso(), Number(req.params.id)]);
      await db.run("update agent_deployments set status = 'paused', updated_at = ? where id = ?", [nowIso(), Number(req.params.id)]);
      await audit(req.user!.id, 'session.revoke', 'deployment', String(req.params.id), req.ip, {});
      res.json({ revoked: true });
    }),
  );

  app.get(
    '/api/portfolios',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all<Record<string, unknown>>('select * from portfolios where user_id = ? order by id', [req.user!.id]);
      const portfolios = [];
      for (const row of rows) {
        const snap = await portfolioSnapshot(Number(row.id));
        portfolios.push({
          id: Number(row.id),
          name: row.name,
          cash: snap.cash,
          equity: snap.equity,
          status: row.status,
          automationPaused: flag(row.automation_paused),
          startingCash: num(row.starting_cash),
        });
      }
      res.json({ portfolios });
    }),
  );

  app.post(
    '/api/portfolios',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          name: z.string().min(2).max(80),
          startingCash: z.number().positive().max(10_000_000).default(100000),
          targets: z.array(z.object({ symbol: z.string(), targetBps: z.number().int().min(0).max(10000), venue: z.enum(['crypto_spot', 'tokenized_stock', 'perp']) })).default([]),
        })
        .parse(req.body);
      const total = body.targets.reduce((sum, item) => sum + item.targetBps, 0);
      if (body.targets.length && total !== 10000) return res.status(400).json({ error: 'Target allocations must sum to 10000 bps' });
      const db = await getDb();
      const stamp = nowIso();
      const created = await db.run(
        `insert into portfolios (user_id, name, base_currency, starting_cash, cash, status, automation_paused, created_at, updated_at)
         values (?, ?, 'USD', ?, ?, 'active', 0, ?, ?)`,
        [req.user!.id, body.name, String(body.startingCash), String(body.startingCash), stamp, stamp],
      );
      for (const target of body.targets) {
        await db.run(
          'insert into portfolio_assets (portfolio_id, symbol, target_bps, venue, created_at) values (?, ?, ?, ?, ?)',
          [created.id, target.symbol, target.targetBps, target.venue, stamp],
        );
      }
      res.status(201).json({ portfolioId: created.id });
    }),
  );

  app.get(
    '/api/portfolios/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const portfolio = await db.get<Record<string, unknown>>('select * from portfolios where id = ? and user_id = ?', [Number(req.params.id), req.user!.id]);
      if (!portfolio) return res.status(404).json({ error: 'Portfolio not found' });
      const snap = await portfolioSnapshot(Number(portfolio.id));
      const assets = await db.all<Record<string, unknown>>('select * from portfolio_assets where portfolio_id = ?', [Number(portfolio.id)]);
      const deployments = await db.all<Record<string, unknown>>('select * from agent_deployments where portfolio_id = ?', [Number(portfolio.id)]);
      const limits = await db.get<Record<string, unknown>>('select * from risk_limits where user_id = ? and portfolio_id is null', [req.user!.id]);
      const drift = assets.map((asset) => {
        const position = snap.positions.find((row) => row.symbol === asset.symbol);
        const actualBps = snap.equity > 0 ? Math.round((Math.abs(num(position?.marketValue)) / snap.equity) * 10000) : 0;
        return { symbol: asset.symbol, venue: asset.venue, targetBps: num(asset.target_bps), actualBps, driftBps: actualBps - num(asset.target_bps) };
      });
      res.json({
        portfolio: {
          id: Number(portfolio.id),
          name: portfolio.name,
          cash: snap.cash,
          equity: snap.equity,
          status: portfolio.status,
          automationPaused: flag(portfolio.automation_paused),
          startingCash: num(portfolio.starting_cash),
        },
        positions: snap.positions,
        targets: drift,
        deployments,
        riskLimits: limits,
        mode: 'paper',
      });
    }),
  );

  app.post(
    '/api/portfolios/:id/:action',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const portfolio = await db.get<Record<string, unknown>>('select * from portfolios where id = ? and user_id = ?', [Number(req.params.id), req.user!.id]);
      if (!portfolio) return res.status(404).json({ error: 'Portfolio not found' });
      if (req.params.action === 'pause' || req.params.action === 'resume') {
        const paused = req.params.action === 'pause' ? 1 : 0;
        await db.run('update portfolios set automation_paused = ?, status = ?, updated_at = ? where id = ?', [
          paused,
          paused ? 'paused' : 'active',
          nowIso(),
          Number(portfolio.id),
        ]);
        return res.json({ id: Number(portfolio.id), automationPaused: Boolean(paused) });
      }
      if (req.params.action === 'rebalance') {
        const result = await rebalancePortfolio(req.user!.id, Number(portfolio.id));
        return res.json(result);
      }
      return res.status(404).json({ error: 'Unknown action' });
    }),
  );

  app.get('/api/markets', (_req, res) => {
    res.json({ symbols: listSymbols(), mode: 'paper' });
  });

  app.get(
    '/api/markets/:symbol/candles',
    asyncHandler(async (req, res) => {
      const timeframe = String(req.query.timeframe || '1h');
      const limit = Math.min(Number(req.query.limit || 300), 1000);
      const data = await getCandles(req.params.symbol, timeframe, limit, String(req.query.prefer || 'auto'));
      res.json(data);
    }),
  );

  app.get(
    '/api/markets/:symbol/quote',
    asyncHandler(async (req, res) => {
      res.json(await getQuote(req.params.symbol));
    }),
  );

  app.post(
    '/api/orders',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          portfolioId: z.number().int().positive(),
          symbol: z.string(),
          side: z.enum(['buy', 'sell']),
          orderType: z.enum(['market', 'limit']).default('market'),
          quantity: z.number().positive(),
          limitPrice: z.number().positive().nullable().optional(),
          stopLoss: z.number().positive().nullable().optional(),
          takeProfit: z.number().positive().nullable().optional(),
          leverage: z.number().min(1).max(3).default(1),
          mode: z.string().default('paper'),
        })
        .parse(req.body);
      await withIdempotency(req, res, async () => {
        const result = await placeOrder({
          userId: req.user!.id,
          portfolioId: body.portfolioId,
          symbol: body.symbol,
          side: body.side,
          orderType: body.orderType,
          quantity: body.quantity,
          limitPrice: body.limitPrice,
          stopLoss: body.stopLoss,
          takeProfit: body.takeProfit,
          leverage: body.leverage,
          mode: body.mode,
          idempotencyKey: req.header('Idempotency-Key') || null,
          ip: req.ip,
        });
        if ('rejected' in result && result.rejected) return { status: 422, body: result };
        return { status: 201, body: result };
      });
    }),
  );

  app.get(
    '/api/orders',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all<Record<string, unknown>>('select * from orders where user_id = ? order by id desc limit 200', [req.user!.id]);
      res.json({ orders: rows });
    }),
  );

  app.delete(
    '/api/orders/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const order = await db.get<Record<string, unknown>>('select * from orders where id = ? and user_id = ?', [Number(req.params.id), req.user!.id]);
      if (!order) return res.status(404).json({ error: 'Order not found' });
      if (order.status !== 'open') return res.status(409).json({ error: 'Only open orders can be cancelled' });
      await db.run("update orders set status = 'cancelled', updated_at = ? where id = ?", [nowIso(), Number(order.id)]);
      res.json({ id: Number(order.id), status: 'cancelled' });
    }),
  );

  app.get(
    '/api/positions',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const portfolios = await db.all<{ id: number }>('select id from portfolios where user_id = ?', [req.user!.id]);
      const positions = [];
      for (const portfolio of portfolios) {
        const snap = await portfolioSnapshot(portfolio.id);
        positions.push(...snap.positions.map((row) => ({ ...row, portfolioId: portfolio.id })));
      }
      res.json({ positions, mode: 'paper' });
    }),
  );

  app.get(
    '/api/trades',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const symbol = String(req.query.symbol || '');
      const rows = symbol
        ? await db.all('select * from trades where user_id = ? and symbol = ? order by id desc limit 200', [req.user!.id, symbol])
        : await db.all('select * from trades where user_id = ? order by id desc limit 200', [req.user!.id]);
      res.json({ trades: rows, origin: 'paper' });
    }),
  );

  app.get(
    '/api/transactions',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all('select * from transactions where user_id = ? order by id desc limit 200', [req.user!.id]);
      res.json({ transactions: rows });
    }),
  );

  app.get(
    '/api/execution-logs',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all<Record<string, unknown>>('select * from execution_logs where user_id = ? order by id desc limit 200', [req.user!.id]);
      res.json({ logs: rows.map((row) => ({ ...row, detail: json(row.detail, {}) })) });
    }),
  );

  app.post(
    '/api/backtests',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          template: z.string(),
          symbols: z.array(z.string()).min(1),
          timeframe: z.enum(['15m', '1h', '1d']).default('1d'),
          capital: z.number().positive().default(100000),
          feeBps: z.number().min(0).max(100).default(10),
          slippageBps: z.number().min(0).max(100).default(5),
          params: z.record(z.unknown()).default({}),
          risk: z.record(z.unknown()).default({}),
          spec: z.record(z.unknown()).optional(),
          agentId: z.number().int().positive().optional(),
          catalogId: z.string().optional(),
          start: z.number().int().optional(),
          end: z.number().int().optional(),
        })
        .parse(req.body);
      const db = await getDb();
      const stamp = nowIso();
      const created = await db.run(
        'insert into backtests (user_id, agent_id, config, status, created_at) values (?, ?, ?, ?, ?)',
        [req.user!.id, body.agentId ?? null, JSON.stringify(body), 'running', stamp],
      );
      try {
        const result = await quantPost<{ data_source: string; splits: Record<string, { metrics: unknown; equity: unknown; trades: unknown }> }>('/backtest', {
          template: body.template,
          symbols: body.symbols,
          timeframe: body.timeframe,
          capital: body.capital,
          fee_bps: body.feeBps,
          slippage_bps: body.slippageBps,
          params: body.params,
          risk: body.risk,
          spec: body.spec,
          catalog_id: body.catalogId,
          start: body.start,
          end: body.end,
          prefer: 'bundled',
        });
        for (const [split, payload] of Object.entries(result.splits)) {
          await db.run('insert into backtest_results (backtest_id, split, metrics, equity, trades) values (?, ?, ?, ?, ?)', [
            created.id,
            split,
            JSON.stringify(payload.metrics),
            JSON.stringify(payload.equity),
            JSON.stringify(payload.trades),
          ]);
        }
        await db.run("update backtests set status = 'succeeded', data_source = ?, finished_at = ? where id = ?", [result.data_source, nowIso(), created.id]);
        res.status(201).json({ id: created.id, origin: 'backtest', dataSource: result.data_source, splits: result.splits });
      } catch (error) {
        await db.run("update backtests set status = 'failed', error = ?, finished_at = ? where id = ?", [String(error), nowIso(), created.id]);
        res.status(502).json({ error: 'Backtest failed', detail: String(error), id: created.id });
      }
    }),
  );

  app.get(
    '/api/my-agents',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all<Record<string, unknown>>('select id from agents where owner_id = ? order by id desc', [req.user!.id]);
      const agents = [];
      for (const row of rows) {
        const payload = await agentPayload(Number(row.id));
        if (payload) agents.push(payload);
      }
      res.json({ agents });
    }),
  );

  app.get(
    '/api/backtests',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all<Record<string, unknown>>(
        'select id, agent_id, status, data_source, error, created_at, finished_at, config from backtests where user_id = ? order by id desc limit 30',
        [req.user!.id],
      );
      res.json({
        backtests: rows.map((row) => ({ ...row, config: json(row.config, {}) })),
        origin: 'backtest',
      });
    }),
  );

  app.get(
    '/api/backtests/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const backtest = await db.get<Record<string, unknown>>('select * from backtests where id = ? and user_id = ?', [Number(req.params.id), req.user!.id]);
      if (!backtest) return res.status(404).json({ error: 'Backtest not found' });
      const results = await db.all<Record<string, unknown>>('select * from backtest_results where backtest_id = ?', [Number(backtest.id)]);
      res.json({
        backtest: { ...backtest, config: json(backtest.config, {}) },
        origin: 'backtest',
        splits: Object.fromEntries(results.map((row) => [row.split, { metrics: json(row.metrics, {}), equity: json(row.equity, []), trades: json(row.trades, []) }])),
      });
    }),
  );

  app.get(
    '/api/dashboard',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const portfolios = await db.all<Record<string, unknown>>('select * from portfolios where user_id = ?', [req.user!.id]);
      let equity = 0;
      let cash = 0;
      let starting = 0;
      let gross = 0;
      const positions = [];
      for (const portfolio of portfolios) {
        const snap = await portfolioSnapshot(Number(portfolio.id));
        equity += snap.equity;
        cash += snap.cash;
        starting += num(portfolio.starting_cash);
        gross += snap.gross;
        positions.push(...snap.positions);
      }
      const deployments = await db.all<Record<string, unknown>>(
        "select d.*, a.name as agent_name from agent_deployments d join agents a on a.id = d.agent_id where d.user_id = ? and d.status != 'stopped'",
        [req.user!.id],
      );
      const trades = await db.all('select * from trades where user_id = ? order by id desc limit 8', [req.user!.id]);
      const logs = await db.all<Record<string, unknown>>('select * from execution_logs where user_id = ? order by id desc limit 8', [req.user!.id]);
      const user = await db.get<Record<string, unknown>>('select * from users where id = ?', [req.user!.id]);
      const allocationMap = new Map<string, number>();
      for (const position of positions) {
        allocationMap.set(String(position.symbol), (allocationMap.get(String(position.symbol)) || 0) + Math.abs(num(position.marketValue)));
      }
      if (cash > 0) allocationMap.set('Cash', cash);
      const allocationTotal = [...allocationMap.values()].reduce((sum, value) => sum + value, 0) || 1;
      const equityCurve = await paperEquityCurve(req.user!.id, starting, equity);
      res.json({
        mode: 'paper',
        equity,
        cash,
        pnl: equity - starting,
        pnlPct: starting ? (equity - starting) / starting : 0,
        starting,
        emergencyStop: flag(user?.emergency_stop),
        activeAgents: deployments.filter((row) => row.status === 'active').length,
        deployments,
        positions,
        trades,
        logs: logs.map((row) => ({ ...row, detail: json(row.detail, {}) })),
        allocation: [...allocationMap.entries()].map(([symbol, value]) => ({ symbol, value, pct: value / allocationTotal })),
        riskExposure: equity > 0 ? gross / equity : 0,
        dailyPnl: (() => {
          const dayStart = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
          const prior = [...equityCurve].reverse().find((point) => point.t <= dayStart) || equityCurve[0];
          return equity - (prior?.equity ?? equity);
        })(),
        equityCurve,
      });
    }),
  );

  app.get(
    '/api/notifications',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all('select * from notifications where user_id = ? order by id desc limit 100', [req.user!.id]);
      res.json({ notifications: rows });
    }),
  );

  app.post(
    '/api/notifications/:id/read',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      await db.run('update notifications set read_at = ? where id = ? and user_id = ?', [nowIso(), Number(req.params.id), req.user!.id]);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/notifications/read-all',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      await db.run('update notifications set read_at = ? where user_id = ? and read_at is null', [nowIso(), req.user!.id]);
      res.json({ ok: true });
    }),
  );

  app.get(
    '/api/wallets',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const wallets = await db.all('select * from connected_wallets where user_id = ? order by id', [req.user!.id]);
      const accounts = await db.all('select * from smart_accounts where user_id = ? order by id', [req.user!.id]);
      res.json({ wallets, smartAccounts: accounts, chainId: 46630 });
    }),
  );

  app.post(
    '/api/wallets',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z
        .object({
          address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
          chainId: z.number().int().default(46630),
          walletType: z.enum(['injected', 'demo']).default('injected'),
        })
        .parse(req.body);
      if (body.chainId !== 46630 && body.chainId !== 4663) return res.status(400).json({ error: 'Unsupported chain' });
      const db = await getDb();
      const address = body.address.toLowerCase();
      const existing = await db.get<{ id: number }>(
        'select id from connected_wallets where user_id = ? and address = ? and chain_id = ?',
        [req.user!.id, address, body.chainId],
      );
      if (existing) {
        const account = await db.get<{ address: string }>('select address from smart_accounts where wallet_id = ?', [existing.id]);
        return res.json({ walletId: existing.id, smartAccount: account?.address ?? null, deployed: false, note: 'Wallet already linked.' });
      }
      const created = await db.run(
        'insert into connected_wallets (user_id, address, chain_id, wallet_type, is_primary, created_at) values (?, ?, ?, ?, 1, ?)',
        [req.user!.id, address, body.chainId, body.walletType, nowIso()],
      );
      const salt = crypto.createHash('sha256').update(`${req.user!.id}:${body.address.toLowerCase()}`).digest('hex');
      const predicted = `0x${crypto.createHash('sha256').update(`smart:${salt}`).digest('hex').slice(0, 40)}`;
      await db.run(
        `insert into smart_accounts (user_id, wallet_id, address, factory_address, salt, entry_point, chain_id, deployed, created_at)
         values (?, ?, ?, ?, ?, ?, 46630, 0, ?)`,
        [req.user!.id, created.id, predicted, null, salt, '0x0000000071727De22E5E9d8BAf0edAc6f37da032', nowIso()],
      );
      res.status(201).json({ walletId: created.id, smartAccount: predicted, deployed: false, note: 'Address is a local preview until the factory is deployed on testnet.' });
    }),
  );

  app.post(
    '/api/wallets/demo',
    requireAuth,
    asyncHandler(async (req, res) => {
      const address = `0x${crypto.randomBytes(20).toString('hex')}`;
      req.body = { address, chainId: 46630, walletType: 'demo' };
      const db = await getDb();
      const created = await db.run(
        'insert into connected_wallets (user_id, address, chain_id, wallet_type, is_primary, created_at) values (?, ?, 46630, ?, 1, ?)',
        [req.user!.id, address, 'demo', nowIso()],
      );
      const salt = crypto.createHash('sha256').update(`${req.user!.id}:${address}`).digest('hex');
      const predicted = `0x${crypto.createHash('sha256').update(`smart:${salt}`).digest('hex').slice(0, 40)}`;
      await db.run(
        `insert into smart_accounts (user_id, wallet_id, address, factory_address, salt, entry_point, chain_id, deployed, created_at)
         values (?, ?, ?, ?, ?, ?, 46630, 0, ?)`,
        [req.user!.id, created.id, predicted, null, salt, '0x0000000071727De22E5E9d8BAf0edAc6f37da032', nowIso()],
      );
      res.status(201).json({
        walletId: created.id,
        address,
        walletType: 'demo',
        smartAccount: predicted,
        deployed: false,
        note: 'Demo wallet stores an address only. No private key is created or saved. The smart-account address is a local preview until the factory is deployed on testnet.',
      });
    }),
  );

  app.get(
    '/api/account',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const user = await db.get<Record<string, unknown>>('select * from users where id = ?', [req.user!.id]);
      const profile = await db.get('select * from user_profiles where user_id = ?', [req.user!.id]);
      res.json({ user: publicUser(user!, await walletForUser(req.user!.id)), profile });
    }),
  );

  app.patch(
    '/api/account',
    requireAuth,
    asyncHandler(async (req, res) => {
      const body = z.object({ displayName: z.string().min(1).max(80).optional(), bio: z.string().max(500).optional(), timezone: z.string().max(64).optional() }).parse(req.body);
      const db = await getDb();
      if (body.displayName) await db.run('update users set display_name = ?, updated_at = ? where id = ?', [body.displayName, nowIso(), req.user!.id]);
      if (body.bio != null || body.timezone) {
        await db.run('update user_profiles set bio = coalesce(?, bio), timezone = coalesce(?, timezone), updated_at = ? where user_id = ?', [
          body.bio ?? null,
          body.timezone ?? null,
          nowIso(),
          req.user!.id,
        ]);
      }
      res.json({ ok: true });
    }),
  );

  app.post('/api/account/password', requireAuth, (_req, res) => {
    res.status(410).json({ error: 'Password login is disabled. This account uses wallet authentication.' });
  });

  app.post(
    '/api/account/emergency-stop',
    requireAuth,
    asyncHandler(async (req, res) => {
      const result = await emergencyStop(req.user!.id);
      res.json(result);
    }),
  );

  app.post(
    '/api/account/emergency-resume',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      await db.run('update users set emergency_stop = 0, updated_at = ? where id = ?', [nowIso(), req.user!.id]);
      await audit(req.user!.id, 'emergency_resume', 'user', String(req.user!.id), req.ip, {});
      res.json({ halted: false });
    }),
  );

  app.get(
    '/api/subscriptions',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all(
        `select s.*, a.name as agent_name from subscriptions s join agents a on a.id = s.agent_id where s.user_id = ? order by s.id desc`,
        [req.user!.id],
      );
      const billing = await db.all('select * from billing_events where user_id = ? order by id desc', [req.user!.id]);
      res.json({ subscriptions: rows, billing, adapter: 'offline_manual', liveCharges: false });
    }),
  );

  app.post(
    '/api/developer/register',
    requireAuth,
    asyncHandler(async (req, res) => {
      const db = await getDb();
      if (req.user!.role === 'user') {
        await db.run("update users set role = 'developer', updated_at = ? where id = ?", [nowIso(), req.user!.id]);
      }
      await audit(req.user!.id, 'developer.register', 'user', String(req.user!.id), req.ip, {});
      res.json({ role: 'developer' });
    }),
  );

  app.get(
    '/api/developer/keys',
    requireAuth,
    requireRole('developer', 'admin'),
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const keys = await db.all('select id, name, prefix, revoked, created_at, last_used_at from api_keys where user_id = ? order by id desc', [req.user!.id]);
      res.json({ keys });
    }),
  );

  app.post(
    '/api/developer/keys',
    requireAuth,
    requireRole('developer', 'admin'),
    asyncHandler(async (req, res) => {
      const body = z.object({ name: z.string().min(2).max(60) }).parse(req.body);
      const secret = `vhand_${crypto.randomBytes(24).toString('hex')}`;
      const db = await getDb();
      const created = await db.run(
        'insert into api_keys (user_id, name, prefix, key_hash, revoked, created_at) values (?, ?, ?, ?, 0, ?)',
        [req.user!.id, body.name, secret.slice(0, 12), crypto.createHash('sha256').update(secret).digest('hex'), nowIso()],
      );
      res.status(201).json({ id: created.id, name: body.name, key: secret, note: 'Store this key now. Only a hash is kept.' });
    }),
  );

  app.delete(
    '/api/developer/keys/:id',
    requireAuth,
    requireRole('developer', 'admin'),
    asyncHandler(async (req, res) => {
      const db = await getDb();
      await db.run('update api_keys set revoked = 1 where id = ? and user_id = ?', [Number(req.params.id), req.user!.id]);
      res.json({ revoked: true });
    }),
  );

  app.get(
    '/api/developer/strategies',
    requireAuth,
    requireRole('developer', 'admin'),
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all<Record<string, unknown>>('select * from strategies where developer_id = ? order by id desc', [req.user!.id]);
      res.json({ strategies: rows.map((row) => ({ ...row, spec: json(row.spec, {}) })) });
    }),
  );

  app.post(
    '/api/developer/strategies',
    requireAuth,
    requireRole('developer', 'admin'),
    asyncHandler(async (req, res) => {
      const body = z.object({ name: z.string().min(2), category: z.string(), spec: z.record(z.unknown()), agentId: z.number().optional() }).parse(req.body);
      const db = await getDb();
      const created = await db.run(
        'insert into strategies (agent_id, developer_id, name, category, spec, status, created_at) values (?, ?, ?, ?, ?, ?, ?)',
        [body.agentId ?? null, req.user!.id, body.name, body.category, JSON.stringify(body.spec), 'pending_review', nowIso()],
      );
      for (const [key, value] of Object.entries(body.spec)) {
        await db.run('insert into strategy_parameters (strategy_id, param_key, param_value, created_at) values (?, ?, ?, ?)', [
          created.id,
          key,
          JSON.stringify(value),
          nowIso(),
        ]);
      }
      res.status(201).json({ strategyId: created.id, status: 'pending_review' });
    }),
  );

  app.get(
    '/api/admin/strategies',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (_req, res) => {
      const db = await getDb();
      const rows = await db.all<Record<string, unknown>>('select * from strategies order by id desc limit 100');
      res.json({ strategies: rows.map((row) => ({ ...row, spec: json(row.spec, {}) })) });
    }),
  );

  app.post(
    '/api/admin/strategies/:id/:decision',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      if (!['approve', 'reject'].includes(req.params.decision)) return res.status(404).json({ error: 'Unknown decision' });
      const db = await getDb();
      const status = req.params.decision === 'approve' ? 'approved' : 'rejected';
      await db.run('update strategies set status = ? where id = ?', [status, Number(req.params.id)]);
      res.json({ status });
    }),
  );

  app.get(
    '/api/developer/revenue',
    requireAuth,
    requireRole('developer', 'admin'),
    asyncHandler(async (req, res) => {
      const db = await getDb();
      const rows = await db.all<Record<string, unknown>>(
        `select s.price_usd, s.plan, s.status, a.name
         from subscriptions s join agents a on a.id = s.agent_id
         where a.owner_id = ?`,
        [req.user!.id],
      );
      const accrued = rows.reduce((sum, row) => sum + num(row.price_usd) * 0.7, 0);
      res.json({ rows, accruedUsd: accrued, note: 'Paper billing accrual. No live payout has been sent.' });
    }),
  );

  app.post(
    '/api/orchestrator/cycle',
    requireAuth,
    asyncHandler(async (req, res) => {
      await matchOpenOrders(req.user!.id);
      const outcomes = await runOrchestrator(req.user!.id);
      res.json({ outcomes });
    }),
  );

  const frontendDist = config.frontendDist || path.resolve(__dirname, '..', '..', 'frontend', 'dist');
  if (fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/health') || req.path.startsWith('/ws')) return next();
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid request', details: error.flatten() });
    const status = typeof error === 'object' && error && 'status' in error ? Number((error as { status: number }).status) : 500;
    const message = error instanceof Error ? error.message : 'Server error';
    if (status >= 500) console.error(error);
    res.status(status || 500).json({ error: message });
  });

  return app;
}
