import { getDb, json, nowIso, num } from './db';
import { executePaper, round8 } from './execution';
import { getQuote, marketClock, venueFor } from './market';
import { DEFAULT_LIMITS, evaluateOrder, type RiskLimits, type SessionView, type Venue } from './risk';
import { broadcast } from './hub';

export interface OrderInput {
  userId: number;
  portfolioId: number;
  deploymentId?: number | null;
  symbol: string;
  side: 'buy' | 'sell';
  orderType: 'market' | 'limit';
  quantity: number;
  limitPrice?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  leverage?: number;
  mode?: string;
  idempotencyKey?: string | null;
  intent?: 'trade' | 'emergency_flatten';
  ip?: string;
}

async function limitsFor(userId: number, portfolioId: number): Promise<RiskLimits> {
  const db = await getDb();
  const row =
    (await db.get<Record<string, unknown>>(
      'select * from risk_limits where user_id = ? and portfolio_id = ?',
      [userId, portfolioId],
    )) ||
    (await db.get<Record<string, unknown>>('select * from risk_limits where user_id = ? and portfolio_id is null', [userId]));
  if (!row) return DEFAULT_LIMITS;
  return {
    maxDailyLoss: num(row.max_daily_loss),
    maxDrawdownBps: num(row.max_drawdown_bps),
    maxTradeUsd: num(row.max_trade_usd),
    maxAssetExposureBps: num(row.max_asset_exposure_bps),
    maxLeverage: num(row.max_leverage),
    maxConcentrationBps: num(row.max_concentration_bps),
    maxTradesPerDay: num(row.max_trades_per_day),
    stalePriceMs: num(row.stale_price_ms),
  };
}

export async function portfolioSnapshot(portfolioId: number) {
  const db = await getDb();
  const portfolio = await db.get<Record<string, unknown>>('select * from portfolios where id = ?', [portfolioId]);
  if (!portfolio) throw new Error('Portfolio not found');
  const positions = await db.all<Record<string, unknown>>('select * from positions where portfolio_id = ?', [portfolioId]);
  let marketValue = 0;
  let gross = 0;
  const exposure: Record<string, number> = {};
  const marked = [];
  for (const position of positions) {
    const quote = await getQuote(String(position.symbol));
    const qty = num(position.quantity);
    const signed = position.side === 'short' ? -qty : qty;
    const value = signed * quote.price;
    marketValue += value;
    gross += Math.abs(qty * quote.price);
    exposure[String(position.symbol)] = (exposure[String(position.symbol)] || 0) + Math.abs(qty * quote.price);
    marked.push({
      ...position,
      symbol: String(position.symbol),
      side: String(position.side),
      quantity: qty,
      avgPrice: num(position.avg_price),
      mark: quote.price,
      marketValue: round8(value),
      unrealizedPnl: round8((quote.price - num(position.avg_price)) * signed),
      source: quote.source,
    });
  }
  const cash = num(portfolio.cash);
  const equity = cash + marketValue;
  return { portfolio, positions: marked, cash, equity, gross, exposure, marketValue };
}

async function sessionFor(deploymentId: number | null | undefined): Promise<SessionView | undefined> {
  if (!deploymentId) return undefined;
  const db = await getDb();
  const row = await db.get<Record<string, unknown>>(
    'select * from agent_permissions where deployment_id = ? order by id desc limit 1',
    [deploymentId],
  );
  if (!row) return undefined;
  return {
    revoked: Boolean(row.revoked_at),
    expiresAt: row.expires_at ? Date.parse(String(row.expires_at)) : null,
    maxTradeUsd: num(row.max_trade_usd),
    maxDailySpendUsd: num(row.max_daily_spend_usd),
    spentTodayUsd: 0,
    approvedAssets: json<string[]>(row.approved_assets, []),
    maxAllocationBps: num(row.max_allocation_bps),
    maxLeverage: num(row.max_leverage),
  };
}

async function log(userId: number, deploymentId: number | null | undefined, stage: string, decision: string, detail: unknown) {
  const db = await getDb();
  await db.run(
    'insert into execution_logs (deployment_id, user_id, stage, decision, detail, created_at) values (?, ?, ?, ?, ?, ?)',
    [deploymentId ?? null, userId, stage, decision, JSON.stringify(detail), nowIso()],
  );
}

export async function placeOrder(input: OrderInput) {
  const db = await getDb();
  const mode = input.mode || 'paper';
  if (input.idempotencyKey) {
    const existing = await db.get<Record<string, unknown>>(
      'select * from orders where user_id = ? and idempotency_key = ?',
      [input.userId, input.idempotencyKey],
    );
    if (existing) return { replayed: true, order: existing };
  }

  const portfolio = await db.get<Record<string, unknown>>('select * from portfolios where id = ? and user_id = ?', [
    input.portfolioId,
    input.userId,
  ]);
  if (!portfolio) throw Object.assign(new Error('Portfolio not found'), { status: 404 });

  const quote = await getQuote(input.symbol);
  const venue = (quote.venue || venueFor(input.symbol)) as Venue;
  const snap = await portfolioSnapshot(input.portfolioId);
  const position = snap.positions.find((row) => row.symbol === input.symbol);
  const signedQty = position ? (position.side === 'short' ? -num(position.quantity) : num(position.quantity)) : 0;
  const user = await db.get<Record<string, unknown>>('select * from users where id = ?', [input.userId]);
  const halt = await db.get<Record<string, unknown>>("select value from platform_settings where key = 'global_halt'");
  const limits = await limitsFor(input.userId, input.portfolioId);
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const tradeCount = await db.get<{ n: number }>(
    'select count(*) as n from trades where user_id = ? and executed_at >= ?',
    [input.userId, startOfDay.toISOString()],
  );
  const dayTrades = await db.all<Record<string, unknown>>(
    'select realized_pnl, fee from trades where portfolio_id = ? and executed_at >= ?',
    [input.portfolioId, startOfDay.toISOString()],
  );
  const dailyPnl = dayTrades.reduce((sum, row) => sum + num(row.realized_pnl) - num(row.fee), 0);
  const peak = Math.max(num(portfolio.starting_cash), snap.equity);
  const leverage = input.leverage || 1;
  const session = await sessionFor(input.deploymentId);
  const decision = evaluateOrder({
    mode,
    intent: input.intent || 'trade',
    side: input.side,
    symbol: input.symbol,
    venue,
    quantity: input.quantity,
    price: quote.price,
    priceAsOf: quote.asOf,
    now: marketClock(quote),
    cash: snap.cash,
    equity: snap.equity,
    peakEquity: peak,
    dailyPnl,
    positionQty: signedQty,
    exposureNotional: snap.exposure[input.symbol] || 0,
    grossNotional: snap.gross,
    leverage,
    tradesToday: num(tradeCount?.n),
    limits,
    emergencyStop: Boolean(user && (user.emergency_stop === 1 || user.emergency_stop === true)),
    globalHalt: Boolean(halt && json<{ halted?: boolean }>(halt.value, {}).halted),
    session,
    allocationBps: snap.equity > 0 ? Math.round(((input.quantity * quote.price) / snap.equity) * 10000) : 0,
  });

  const created = nowIso();
  if (!decision.ok) {
    const inserted = await db.run(
      `insert into orders (user_id, portfolio_id, deployment_id, idempotency_key, symbol, venue, side, order_type, quantity, limit_price, stop_loss, take_profit, status, mode, reject_reason, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'rejected', ?, ?, ?, ?)`,
      [
        input.userId,
        input.portfolioId,
        input.deploymentId ?? null,
        input.idempotencyKey ?? null,
        input.symbol,
        venue,
        input.side,
        input.orderType,
        String(input.quantity),
        input.limitPrice != null ? String(input.limitPrice) : null,
        input.stopLoss != null ? String(input.stopLoss) : null,
        input.takeProfit != null ? String(input.takeProfit) : null,
        mode === 'live' ? 'paper' : mode,
        decision.code,
        created,
        created,
      ],
    );
    await log(input.userId, input.deploymentId, 'risk', 'rejected', decision);
    await db.run(
      'insert into notifications (user_id, kind, title, body, created_at) values (?, ?, ?, ?, ?)',
      [input.userId, 'risk', 'Order rejected', `${input.symbol}: ${decision.message}`, created],
    );
    return { replayed: false, rejected: true, code: decision.code, message: decision.message, orderId: inserted.id };
  }

  const marketable =
    input.orderType === 'market' ||
    (input.side === 'buy' && (input.limitPrice || 0) >= quote.price) ||
    (input.side === 'sell' && (input.limitPrice || 0) <= quote.price);

  if (!marketable) {
    const inserted = await db.run(
      `insert into orders (user_id, portfolio_id, deployment_id, idempotency_key, symbol, venue, side, order_type, quantity, limit_price, stop_loss, take_profit, status, mode, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 'paper', ?, ?)`,
      [
        input.userId,
        input.portfolioId,
        input.deploymentId ?? null,
        input.idempotencyKey ?? null,
        input.symbol,
        venue,
        input.side,
        input.orderType,
        String(input.quantity),
        input.limitPrice != null ? String(input.limitPrice) : null,
        input.stopLoss != null ? String(input.stopLoss) : null,
        input.takeProfit != null ? String(input.takeProfit) : null,
        created,
        created,
      ],
    );
    await log(input.userId, input.deploymentId, 'execution', 'resting', { orderId: inserted.id });
    return { replayed: false, orderId: inserted.id, status: 'open' };
  }

  const fill = executePaper({
    mode: 'paper',
    venue,
    side: input.side,
    quantity: input.quantity,
    price: quote.price,
    feeBps: 10,
    slippageBps: 5,
    leverage,
  });

  const inserted = await db.run(
    `insert into orders (user_id, portfolio_id, deployment_id, idempotency_key, symbol, venue, side, order_type, quantity, limit_price, stop_loss, take_profit, status, mode, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'filled', 'paper', ?, ?)`,
    [
      input.userId,
      input.portfolioId,
      input.deploymentId ?? null,
      input.idempotencyKey ?? null,
      input.symbol,
      venue,
      input.side,
      input.orderType,
      String(input.quantity),
      input.limitPrice != null ? String(input.limitPrice) : null,
      input.stopLoss != null ? String(input.stopLoss) : null,
      input.takeProfit != null ? String(input.takeProfit) : null,
      created,
      created,
    ],
  );

  const realized = await applyFill({
    portfolioId: input.portfolioId,
    deploymentId: input.deploymentId ?? null,
    symbol: input.symbol,
    venue,
    side: input.side,
    quantity: input.quantity,
    price: fill.fillPrice,
    fee: fill.fee,
    leverage,
  });

  await db.run(
    `insert into trades (order_id, portfolio_id, deployment_id, user_id, symbol, side, quantity, price, fee, realized_pnl, venue, mode, executed_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paper', ?)`,
    [
      inserted.id,
      input.portfolioId,
      input.deploymentId ?? null,
      input.userId,
      input.symbol,
      input.side,
      String(input.quantity),
      String(fill.fillPrice),
      String(fill.fee),
      String(realized),
      venue,
      created,
    ],
  );
  await db.run(
    `insert into transactions (user_id, portfolio_id, kind, amount, symbol, mode, metadata, created_at)
     values (?, ?, 'fill', ?, ?, 'paper', ?, ?)`,
    [input.userId, input.portfolioId, String(fill.notional), input.symbol, JSON.stringify({ fee: fill.fee, adapter: fill.adapter }), created],
  );
  await log(input.userId, input.deploymentId, 'execution', 'filled', { orderId: inserted.id, fill });
  await db.run('insert into notifications (user_id, kind, title, body, created_at) values (?, ?, ?, ?, ?)', [
    input.userId,
    'trade',
    'Paper fill',
    `${input.side} ${input.quantity} ${input.symbol} at ${fill.fillPrice}`,
    created,
  ]);
  await db.run(
    'insert into audit_logs (user_id, action, entity, entity_id, ip, metadata, created_at) values (?, ?, ?, ?, ?, ?, ?)',
    [input.userId, 'order.fill', 'order', String(inserted.id), input.ip || null, JSON.stringify({ symbol: input.symbol, mode: 'paper' }), created],
  );
  broadcast(input.userId, { type: 'trade.filled', payload: { orderId: inserted.id, symbol: input.symbol, price: fill.fillPrice } });
  return { replayed: false, orderId: inserted.id, status: 'filled', fill, realizedPnl: realized };
}

async function applyFill(args: {
  portfolioId: number;
  deploymentId: number | null;
  symbol: string;
  venue: string;
  side: 'buy' | 'sell';
  quantity: number;
  price: number;
  fee: number;
  leverage: number;
}): Promise<number> {
  const db = await getDb();
  const portfolio = await db.get<Record<string, unknown>>('select * from portfolios where id = ?', [args.portfolioId]);
  if (!portfolio) throw new Error('Portfolio missing');
  let cash = num(portfolio.cash);
  const notional = args.quantity * args.price;
  const signedDelta = args.side === 'buy' ? args.quantity : -args.quantity;

  const long = await db.get<Record<string, unknown>>(
    "select * from positions where portfolio_id = ? and symbol = ? and venue = ? and side = 'long'",
    [args.portfolioId, args.symbol, args.venue],
  );
  const short = await db.get<Record<string, unknown>>(
    "select * from positions where portfolio_id = ? and symbol = ? and venue = ? and side = 'short'",
    [args.portfolioId, args.symbol, args.venue],
  );
  let longQty = long ? num(long.quantity) : 0;
  let shortQty = short ? num(short.quantity) : 0;
  let longAvg = long ? num(long.avg_price) : 0;
  let shortAvg = short ? num(short.avg_price) : 0;
  let realized = 0;

  if (args.venue === 'perp') {
    const margin = notional / Math.max(args.leverage, 1);
    if (signedDelta > 0 && shortQty > 0) {
      const closeQty = Math.min(shortQty, signedDelta);
      realized += (shortAvg - args.price) * closeQty;
      const released = (closeQty * shortAvg) / Math.max(args.leverage, 1);
      cash += released + (shortAvg - args.price) * closeQty;
      shortQty -= closeQty;
      const leftover = signedDelta - closeQty;
      if (leftover > 0) {
        longAvg = args.price;
        longQty += leftover;
        cash -= (leftover * args.price) / Math.max(args.leverage, 1);
      }
    } else if (signedDelta < 0 && longQty > 0) {
      const closeQty = Math.min(longQty, -signedDelta);
      realized += (args.price - longAvg) * closeQty;
      const released = (closeQty * longAvg) / Math.max(args.leverage, 1);
      cash += released + (args.price - longAvg) * closeQty;
      longQty -= closeQty;
      const leftover = -signedDelta - closeQty;
      if (leftover > 0) {
        shortAvg = args.price;
        shortQty += leftover;
        cash -= (leftover * args.price) / Math.max(args.leverage, 1);
      }
    } else if (signedDelta > 0) {
      longAvg = longQty + signedDelta === 0 ? 0 : (longAvg * longQty + args.price * signedDelta) / (longQty + signedDelta);
      longQty += signedDelta;
      cash -= margin;
    } else {
      const qty = -signedDelta;
      shortAvg = shortQty + qty === 0 ? 0 : (shortAvg * shortQty + args.price * qty) / (shortQty + qty);
      shortQty += qty;
      cash -= margin;
    }
  } else if (signedDelta > 0) {
    longAvg = (longAvg * longQty + args.price * signedDelta) / (longQty + signedDelta);
    longQty += signedDelta;
    cash -= notional;
  } else {
    const qty = -signedDelta;
    realized += (args.price - longAvg) * qty;
    longQty -= qty;
    cash += notional;
  }
  cash -= args.fee;
  const stamp = nowIso();
  await db.run('update portfolios set cash = ?, updated_at = ? where id = ?', [String(round8(cash)), stamp, args.portfolioId]);
  await upsertPosition(args.portfolioId, args.deploymentId, args.symbol, args.venue, 'long', longQty, longAvg, realized, stamp);
  await upsertPosition(args.portfolioId, args.deploymentId, args.symbol, args.venue, 'short', shortQty, shortAvg, 0, stamp);
  return round8(realized);
}

async function upsertPosition(
  portfolioId: number,
  deploymentId: number | null,
  symbol: string,
  venue: string,
  side: 'long' | 'short',
  quantity: number,
  avg: number,
  realized: number,
  stamp: string,
) {
  const db = await getDb();
  const existing = await db.get<Record<string, unknown>>(
    'select * from positions where portfolio_id = ? and symbol = ? and venue = ? and side = ?',
    [portfolioId, symbol, venue, side],
  );
  if (quantity <= 1e-10) {
    if (existing) await db.run('delete from positions where id = ?', [Number(existing.id)]);
    return;
  }
  if (existing) {
    await db.run('update positions set quantity = ?, avg_price = ?, realized_pnl = ?, deployment_id = ?, updated_at = ? where id = ?', [
      String(round8(quantity)),
      String(round8(avg)),
      String(round8(num(existing.realized_pnl) + realized)),
      deploymentId,
      stamp,
      Number(existing.id),
    ]);
  } else {
    await db.run(
      `insert into positions (portfolio_id, deployment_id, symbol, venue, side, quantity, avg_price, realized_pnl, opened_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [portfolioId, deploymentId, symbol, venue, side, String(round8(quantity)), String(round8(avg)), String(round8(realized)), stamp, stamp],
    );
  }
}

export async function rebalancePortfolio(userId: number, portfolioId: number) {
  const db = await getDb();
  const portfolio = await db.get<Record<string, unknown>>('select * from portfolios where id = ? and user_id = ?', [portfolioId, userId]);
  if (!portfolio) throw Object.assign(new Error('Portfolio not found'), { status: 404 });
  const assets = await db.all<Record<string, unknown>>('select * from portfolio_assets where portfolio_id = ?', [portfolioId]);
  const snap = await portfolioSnapshot(portfolioId);
  const results = [];
  for (const asset of assets) {
    const quote = await getQuote(String(asset.symbol));
    const targetValue = snap.equity * (num(asset.target_bps) / 10000);
    const current = snap.positions.find((row) => row.symbol === asset.symbol);
    const currentValue = current ? num(current.marketValue) : 0;
    const drift = targetValue - currentValue;
    if (Math.abs(drift) < snap.equity * 0.01) continue;
    const quantity = round8(Math.abs(drift) / quote.price);
    if (quantity <= 0) continue;
    const result = await placeOrder({
      userId,
      portfolioId,
      symbol: String(asset.symbol),
      side: drift > 0 ? 'buy' : 'sell',
      orderType: 'market',
      quantity,
      leverage: 1,
    });
    results.push(result);
  }
  await log(userId, null, 'portfolio', 'rebalance', { portfolioId, orders: results.length });
  broadcast(userId, { type: 'portfolio.updated', payload: { portfolioId } });
  return { results, equity: snap.equity };
}

export async function emergencyStop(userId: number) {
  const db = await getDb();
  const stamp = nowIso();
  await db.run('update users set emergency_stop = 1, updated_at = ? where id = ?', [stamp, userId]);
  await db.run("update agent_deployments set status = 'paused', updated_at = ? where user_id = ? and status = 'active'", [stamp, userId]);
  await db.run("update orders set status = 'cancelled', updated_at = ? where user_id = ? and status = 'open'", [stamp, userId]);
  const permissions = await db.all<Record<string, unknown>>(
    `select p.id from agent_permissions p join agent_deployments d on d.id = p.deployment_id where d.user_id = ? and p.revoked_at is null`,
    [userId],
  );
  for (const permission of permissions) {
    await db.run('update agent_permissions set revoked_at = ? where id = ?', [stamp, Number(permission.id)]);
  }
  const portfolios = await db.all<Record<string, unknown>>('select id from portfolios where user_id = ?', [userId]);
  const closed = [];
  for (const portfolio of portfolios) {
    const snap = await portfolioSnapshot(Number(portfolio.id));
    for (const position of snap.positions) {
      const result = await placeOrder({
        userId,
        portfolioId: Number(portfolio.id),
        symbol: String(position.symbol),
        side: position.side === 'short' ? 'buy' : 'sell',
        orderType: 'market',
        quantity: num(position.quantity),
        leverage: 1,
        intent: 'emergency_flatten',
      });
      closed.push(result);
    }
  }
  await db.run('insert into notifications (user_id, kind, title, body, created_at) values (?, ?, ?, ?, ?)', [
    userId,
    'risk',
    'Emergency stop',
    'Agents were paused, open orders cancelled, session keys revoked, and paper positions flattened.',
    stamp,
  ]);
  await db.run(
    'insert into audit_logs (user_id, action, entity, entity_id, metadata, created_at) values (?, ?, ?, ?, ?, ?)',
    [userId, 'emergency_stop', 'user', String(userId), JSON.stringify({ closed: closed.length }), stamp],
  );
  broadcast(userId, { type: 'risk.halt', payload: { userId } });
  return { halted: true, flattened: closed.length };
}

export async function matchOpenOrders(userId?: number) {
  const db = await getDb();
  const orders = userId
    ? await db.all<Record<string, unknown>>("select * from orders where status = 'open' and user_id = ?", [userId])
    : await db.all<Record<string, unknown>>("select * from orders where status = 'open'");
  const filled = [];
  for (const order of orders) {
    const quote = await getQuote(String(order.symbol));
    const limit = num(order.limit_price);
    const marketable =
      (order.side === 'buy' && limit >= quote.price) || (order.side === 'sell' && limit <= quote.price);
    if (!marketable) continue;
    await db.run("update orders set status = 'cancelled', updated_at = ? where id = ?", [nowIso(), Number(order.id)]);
    const result = await placeOrder({
      userId: Number(order.user_id),
      portfolioId: Number(order.portfolio_id),
      deploymentId: order.deployment_id ? Number(order.deployment_id) : null,
      symbol: String(order.symbol),
      side: order.side as 'buy' | 'sell',
      orderType: 'market',
      quantity: num(order.quantity),
      leverage: 1,
    });
    filled.push(result);
  }
  return filled;
}
