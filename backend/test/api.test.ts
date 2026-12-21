import fs from 'node:fs';
import { Wallet, getAddress } from 'ethers';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { getDb } from '../src/db';

const app = createApp();

async function walletSession(wallet = Wallet.createRandom()) {
  const nonce = await request(app).post('/api/auth/wallet/nonce').send({ address: wallet.address });
  expect(nonce.status).toBe(200);
  const signature = await wallet.signMessage(nonce.body.message);
  const verify = await request(app).post('/api/auth/wallet/verify').send({
    address: wallet.address,
    signature,
    nonce: nonce.body.nonce,
  });
  return { wallet, nonce, signature, verify };
}

async function register() {
  const session = await walletSession();
  expect([200, 201]).toContain(session.verify.status);
  return session.verify.body as { token: string; user: { id: number }; portfolioId: number; walletAddress: string };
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

  it('reports early access mode and records waitlist handles', async () => {
    const previous = process.env.EARLY_ACCESS_MODE;
    delete process.env.EARLY_ACCESS_MODE;
    const off = await request(app).get('/api/config');
    expect(off.status).toBe(200);
    expect(off.body.earlyAccessMode).toBe(false);
    process.env.EARLY_ACCESS_MODE = 'true';
    const on = await request(app).get('/api/config');
    expect(on.body.earlyAccessMode).toBe(true);
    if (previous === undefined) delete process.env.EARLY_ACCESS_MODE;
    else process.env.EARLY_ACCESS_MODE = previous;

    const created = await request(app).post('/api/early-access').send({ xHandle: '@Victor_Wait', followedX: false });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ ok: true, alreadyRegistered: false, xHandle: 'victor_wait' });

    const duplicate = await request(app).post('/api/early-access').send({ xHandle: 'VICTOR_WAIT', followedX: true });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body).toEqual({ ok: true, alreadyRegistered: true, xHandle: 'victor_wait' });

    const db = await getDb();
    const row = await db.get<{ x_handle: string; followed_x: number }>('select x_handle, followed_x from early_access_waitlist where x_handle = ?', [
      'victor_wait',
    ]);
    expect(row?.x_handle).toBe('victor_wait');
    expect(Number(row?.followed_x)).toBe(1);

    const invalid = await request(app).post('/api/early-access').send({ xHandle: 'bad-handle!' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toMatch(/valid X handle/i);

    const tooLong = await request(app).post('/api/early-access').send({ xHandle: 'a'.repeat(16) });
    expect(tooLong.status).toBe(400);

    const hidden = await request(app).get('/api/early-access');
    expect(hidden.status).toBe(404);
  });

  it('disables email login and signs wallets in with a nonce', async () => {
    const emailLogin = await request(app).post('/api/auth/login').send({ email: 'user@example.com', password: 'password123' });
    expect(emailLogin.status).toBe(410);
    const emailRegister = await request(app).post('/api/auth/register').send({
      email: 'user@example.com',
      password: 'password123',
      displayName: 'Test User',
    });
    expect(emailRegister.status).toBe(410);

    const wallet = Wallet.createRandom();
    const checksum = getAddress(wallet.address);
    const nonce = await request(app).post('/api/auth/wallet/nonce').send({ address: checksum });
    expect(nonce.status).toBe(200);
    expect(nonce.body.address).toBe(wallet.address.toLowerCase());
    expect(nonce.body.message).toContain(checksum);
    expect(nonce.body.nonce).toHaveLength(32);

    const signature = await wallet.signMessage(nonce.body.message);
    const created = await request(app).post('/api/auth/wallet/verify').send({
      address: checksum,
      signature,
      nonce: nonce.body.nonce,
    });
    expect(created.status).toBe(201);
    expect(created.body.created).toBe(true);
    expect(created.body.walletAddress).toBe(wallet.address.toLowerCase());
    expect(created.body.user.email).toBe(`${wallet.address.toLowerCase()}@wallet.vhand.app`);
    expect(created.body.token).toBeTruthy();

    const db = await getDb();
    const user = await db.get<{ id: number; email: string; password_hash: string | null }>(
      'select id, email, password_hash from users where id = ?',
      [created.body.user.id],
    );
    expect(user?.email).toBe(`${wallet.address.toLowerCase()}@wallet.vhand.app`);
    expect(user?.password_hash).toBeTruthy();
    const linked = await db.get<{ address: string; chain_id: number }>(
      'select address, chain_id from connected_wallets where user_id = ?',
      [created.body.user.id],
    );
    expect(linked?.address).toBe(wallet.address.toLowerCase());
    expect(Number(linked?.chain_id)).toBe(46630);
    const portfolio = await db.get<{ cash: string; starting_cash: string }>('select cash, starting_cash from portfolios where id = ?', [
      created.body.portfolioId,
    ]);
    expect(Number(portfolio?.cash)).toBe(100000);
    expect(Number(portfolio?.starting_cash)).toBe(100000);
    const profile = await db.get('select id from user_profiles where user_id = ?', [created.body.user.id]);
    const limits = await db.get('select id from risk_limits where user_id = ?', [created.body.user.id]);
    expect(profile).toBeTruthy();
    expect(limits).toBeTruthy();

    const reused = await request(app).post('/api/auth/wallet/verify').send({
      address: wallet.address,
      signature,
      nonce: nonce.body.nonce,
    });
    expect(reused.status).toBe(401);

    const againNonce = await request(app).post('/api/auth/wallet/nonce').send({ address: wallet.address });
    const againSignature = await wallet.signMessage(againNonce.body.message);
    const returning = await request(app).post('/api/auth/wallet/verify').send({
      address: wallet.address,
      signature: againSignature,
      nonce: againNonce.body.nonce,
    });
    expect(returning.status).toBe(200);
    expect(returning.body.created).toBe(false);
    expect(returning.body.user.id).toBe(created.body.user.id);
    expect(returning.body.portfolioId).toBe(created.body.portfolioId);

    const other = Wallet.createRandom();
    const badNonce = await request(app).post('/api/auth/wallet/nonce').send({ address: wallet.address });
    const badSignature = await other.signMessage(badNonce.body.message);
    const rejected = await request(app).post('/api/auth/wallet/verify').send({
      address: wallet.address,
      signature: badSignature,
      nonce: badNonce.body.nonce,
    });
    expect(rejected.status).toBe(401);

    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${returning.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.walletAddress).toBe(wallet.address.toLowerCase());

    const forbidden = await request(app).get('/api/developer/keys').set('Authorization', `Bearer ${returning.body.token}`);
    expect(forbidden.status).toBe(403);
    const promoted = await request(app).post('/api/developer/register').set('Authorization', `Bearer ${returning.body.token}`);
    expect(promoted.status).toBe(200);
    const keys = await request(app).get('/api/developer/keys').set('Authorization', `Bearer ${returning.body.token}`);
    expect(keys.status).toBe(200);
  });

  it('creates, deploys, and lists an agent', async () => {
    const user = await register();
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
    const user = await register();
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
    const user = await register();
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
