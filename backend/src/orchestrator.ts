import { getDb, json, nowIso, num } from './db';
import { getCandles } from './market';
import { quantPost } from './quant';
import { placeOrder, portfolioSnapshot } from './trading';
import { broadcast } from './hub';
import { round8 } from './execution';

export async function runOrchestrator(userId?: number) {
  const db = await getDb();
  const deployments = userId
    ? await db.all<Record<string, unknown>>("select * from agent_deployments where status = 'active' and user_id = ?", [userId])
    : await db.all<Record<string, unknown>>("select * from agent_deployments where status = 'active'");
  const outcomes = [];
  for (const deployment of deployments) {
    outcomes.push(await runDeployment(deployment));
  }
  return outcomes;
}

async function runDeployment(deployment: Record<string, unknown>) {
  const db = await getDb();
  const userId = Number(deployment.user_id);
  const deploymentId = Number(deployment.id);
  const user = await db.get<Record<string, unknown>>('select emergency_stop from users where id = ?', [userId]);
  if (user && (user.emergency_stop === 1 || user.emergency_stop === true)) {
    return { deploymentId, skipped: 'emergency_stop' };
  }
  const portfolio = await db.get<Record<string, unknown>>('select * from portfolios where id = ?', [Number(deployment.portfolio_id)]);
  if (!portfolio || portfolio.status === 'paused' || portfolio.automation_paused === 1) {
    return { deploymentId, skipped: 'portfolio_paused' };
  }
  const version = await db.get<Record<string, unknown>>('select * from agent_versions where id = ?', [Number(deployment.version_id)]);
  const agent = await db.get<Record<string, unknown>>('select * from agents where id = ?', [Number(deployment.agent_id)]);
  if (!version || !agent) return { deploymentId, skipped: 'missing_version' };
  const spec = json<Record<string, unknown>>(version.spec, {});
  const symbols = (spec.symbols as string[]) || [];
  const timeframe = String(spec.timeframe || '1d');
  const candles: Record<string, unknown[]> = {};
  for (const symbol of symbols) {
    const loaded = await getCandles(symbol, timeframe, 180, 'bundled');
    candles[symbol] = loaded.candles;
  }
  await db.run(
    'insert into execution_logs (deployment_id, user_id, stage, decision, detail, created_at) values (?, ?, ?, ?, ?, ?)',
    [deploymentId, userId, 'data', 'loaded', JSON.stringify({ symbols, timeframe }), nowIso()],
  );

  let signal: { hold: boolean; weights: Record<string, number> | null; reason: string; reference_prices: Record<string, number> };
  try {
    signal = await quantPost('/strategy/signal', {
      template: spec.template || agent.template,
      symbols,
      candles,
      params: spec.params || {},
      risk: spec.risk || {},
      spec: spec.spec,
      catalog_id: spec.catalogId,
    });
  } catch (error) {
    await db.run(
      'insert into execution_logs (deployment_id, user_id, stage, decision, detail, created_at) values (?, ?, ?, ?, ?, ?)',
      [deploymentId, userId, 'proposal', 'quant_unavailable', JSON.stringify({ error: String(error) }), nowIso()],
    );
    return { deploymentId, skipped: 'quant_unavailable' };
  }

  await db.run(
    'insert into execution_logs (deployment_id, user_id, stage, decision, detail, created_at) values (?, ?, ?, ?, ?, ?)',
    [deploymentId, userId, 'proposal', signal.hold ? 'hold' : 'rebalance', JSON.stringify(signal), nowIso()],
  );
  broadcast(userId, { type: 'agent.activity', payload: { deploymentId, reason: signal.reason, hold: signal.hold } });
  if (signal.hold || !signal.weights) return { deploymentId, hold: true, reason: signal.reason };

  const snap = await portfolioSnapshot(Number(deployment.portfolio_id));
  const orders = [];
  for (const [symbol, weight] of Object.entries(signal.weights)) {
    const price = signal.reference_prices[symbol];
    if (!price) continue;
    const targetValue = snap.equity * weight;
    const current = snap.positions.find((row) => row.symbol === symbol);
    const currentValue = current ? num(current.marketValue) : 0;
    const delta = targetValue - currentValue;
    if (Math.abs(delta) < Math.max(25, snap.equity * 0.02)) continue;
    const quantity = round8(Math.abs(delta) / price);
    if (quantity <= 0) continue;
    const side = delta > 0 ? 'buy' : 'sell';
    // A negative target on a flat book is a short. Spot adapters reject that later if the venue cannot short.
    const result = await placeOrder({
      userId,
      portfolioId: Number(deployment.portfolio_id),
      deploymentId,
      symbol,
      side: weight < 0 && currentValue >= 0 && delta < 0 ? 'sell' : side,
      orderType: 'market',
      quantity,
      leverage: symbol.endsWith('-PERP') ? 1 : 1,
    });
    orders.push(result);
  }
  return { deploymentId, reason: signal.reason, orders };
}
