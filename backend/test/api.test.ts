import fs from 'node:fs';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { getDb } from '../src/db';

const app = createApp();

async function register(email: string) {
  const response = await request(app).post('/api/auth/register').send({
    email,
    password: 'password123',
    displayName: 'Test User',
  });
  expect(response.status).toBe(201);
  return response.body as { token: string; user: { id: number }; portfolioId: number };
}

describe('api', () => {
  beforeAll(async () => {
    fs.rmSync('/tmp/vhand-backend-test.db', { force: true });
    await getDb();
  });

  it('reports health and rejects unauthenticated access', async () => {
    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.realMoney).toBe(false);
    const ready = await request(app).get('/health/ready');
    expect(ready.status).toBe(200);
    const denied = await request(app).get('/api/dashboard');
    expect(denied.status).toBe(401);
  });

  it('registers, logs in, and enforces roles', async () => {
    const user = await register('user@example.com');
    const login = await request(app).post('/api/auth/login').send({ email: 'user@example.com', password: 'password123' });
    expect(login.status).toBe(200);
    const forbidden = await request(app).get('/api/developer/keys').set('Authorization', `Bearer ${user.token}`);
    expect(forbidden.status).toBe(403);
    const promoted = await request(app).post('/api/developer/register').set('Authorization', `Bearer ${user.token}`);
    expect(promoted.status).toBe(200);
    const keys = await request(app).get('/api/developer/keys').set('Authorization', `Bearer ${user.token}`);
    expect(keys.status).toBe(200);
  });

  it('creates, deploys, and lists an agent', async () => {
    const user = await register('agent@example.com');
    const created = await request(app)
      .post('/api/agents')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        name: 'My Momentum',
        description: 'Paper agent',
        category: 'Momentum',
        template: 'momentum',
        symbols: ['BTC-USD'],
        timeframe: '1d',
        params: { fast: 12, slow: 26 },
        risk: { max_leverage: 1 },
      });
    expect(created.status).toBe(201);
    const agentId = created.body.agent.id;
    const deployed = await request(app)
      .post(`/api/agents/${agentId}/deploy`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ portfolioId: user.portfolioId, mode: 'paper' });
    expect(deployed.status).toBe(201);
    const live = await request(app)
      .post(`/api/agents/${agentId}/deploy`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ portfolioId: user.portfolioId, mode: 'live' });
    expect(live.status).toBe(400);
    const list = await request(app).get('/api/deployments').set('Authorization', `Bearer ${user.token}`);
    expect(list.body.deployments.length).toBe(1);
    const paused = await request(app).post(`/api/deployments/${deployed.body.deploymentId}/pause`).set('Authorization', `Bearer ${user.token}`);
    expect(paused.body.status).toBe('paused');
  });

  it('paper trades, replays idempotent orders, and rejects oversized risk', async () => {
    const user = await register('trader@example.com');
    const first = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'order-1')
      .send({ portfolioId: user.portfolioId, symbol: 'BTC-USD', side: 'buy', orderType: 'market', quantity: 0.01, mode: 'paper' });
    expect(first.status).toBe(201);
    expect(first.body.status).toBe('filled');
    const replay = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'order-1')
      .send({ portfolioId: user.portfolioId, symbol: 'BTC-USD', side: 'buy', orderType: 'market', quantity: 0.01, mode: 'paper' });
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    const trades = await request(app).get('/api/trades').set('Authorization', `Bearer ${user.token}`);
    expect(trades.body.trades.length).toBe(1);

    const live = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ portfolioId: user.portfolioId, symbol: 'ETH-USD', side: 'buy', orderType: 'market', quantity: 0.01, mode: 'live' });
    expect(live.status).toBe(422);
    expect(live.body.code).toBe('REAL_MONEY_DISABLED');

    const db = await getDb();
    await db.run("update risk_limits set max_trade_usd = '1' where user_id = ?", [user.user.id]);
    const oversized = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ portfolioId: user.portfolioId, symbol: 'ETH-USD', side: 'buy', orderType: 'market', quantity: 1, mode: 'paper' });
    expect(oversized.status).toBe(422);
    expect(oversized.body.code).toBe('MAX_TRADE_SIZE');
  });

  it('rebalances a portfolio and honors emergency stop', async () => {
    const user = await register('rebalance@example.com');
    const created = await request(app)
      .post('/api/portfolios')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        name: 'Core',
        startingCash: 50000,
        targets: [
          { symbol: 'BTC-USD', targetBps: 5000, venue: 'crypto_spot' },
          { symbol: 'ETH-USD', targetBps: 5000, venue: 'crypto_spot' },
        ],
      });
    expect(created.status).toBe(201);
    const rebalance = await request(app)
      .post(`/api/portfolios/${created.body.portfolioId}/rebalance`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(rebalance.status).toBe(200);
    expect(rebalance.body.results.length).toBeGreaterThan(0);

    const stopped = await request(app).post('/api/account/emergency-stop').set('Authorization', `Bearer ${user.token}`);
    expect(stopped.status).toBe(200);
    expect(stopped.body.halted).toBe(true);
    const blocked = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ portfolioId: user.portfolioId, symbol: 'SOL-USD', side: 'buy', orderType: 'market', quantity: 0.1, mode: 'paper' });
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe('EMERGENCY_STOP');
  });
});
