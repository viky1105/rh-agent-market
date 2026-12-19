import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, evaluateOrder, type RiskInput } from '../src/risk';

function base(overrides: Partial<RiskInput> = {}): RiskInput {
  return {
    mode: 'paper',
    intent: 'trade',
    side: 'buy',
    symbol: 'BTC-USD',
    venue: 'crypto_spot',
    quantity: 0.01,
    price: 100,
    priceAsOf: 1_000,
    now: 1_500,
    cash: 10_000,
    equity: 10_000,
    peakEquity: 10_000,
    dailyPnl: 0,
    positionQty: 0,
    exposureNotional: 0,
    grossNotional: 0,
    leverage: 1,
    tradesToday: 0,
    limits: { ...DEFAULT_LIMITS, stalePriceMs: 1_000, maxTradeUsd: 5_000, maxDailyLoss: 500 },
    emergencyStop: false,
    globalHalt: false,
    ...overrides,
  };
}

describe('risk engine', () => {
  it('accepts a normal paper order', () => {
    expect(evaluateOrder(base()).ok).toBe(true);
  });

  it('rejects live mode, withdrawals, halts, stale prices, and shorts on spot', () => {
    expect(evaluateOrder(base({ mode: 'live' }))).toMatchObject({ ok: false, code: 'REAL_MONEY_DISABLED' });
    expect(evaluateOrder(base({ intent: 'withdraw' }))).toMatchObject({ ok: false, code: 'WITHDRAWAL_BLOCKED' });
    expect(evaluateOrder(base({ emergencyStop: true }))).toMatchObject({ ok: false, code: 'EMERGENCY_STOP' });
    expect(evaluateOrder(base({ globalHalt: true }))).toMatchObject({ ok: false, code: 'EMERGENCY_STOP' });
    expect(evaluateOrder(base({ now: 5_000 }))).toMatchObject({ ok: false, code: 'STALE_PRICE' });
    expect(evaluateOrder(base({ side: 'sell', quantity: 1, positionQty: 0 }))).toMatchObject({ ok: false, code: 'SHORT_DISABLED' });
  });

  it('rejects size, balance, loss, drawdown, exposure, leverage, frequency, and session failures', () => {
    expect(evaluateOrder(base({ quantity: 100, price: 100 }))).toMatchObject({ ok: false, code: 'MAX_TRADE_SIZE' });
    expect(evaluateOrder(base({ cash: 10, quantity: 1, price: 100 }))).toMatchObject({ ok: false, code: 'INSUFFICIENT_BALANCE' });
    expect(evaluateOrder(base({ dailyPnl: -500 }))).toMatchObject({ ok: false, code: 'MAX_DAILY_LOSS' });
    expect(evaluateOrder(base({ equity: 7000, peakEquity: 10000 }))).toMatchObject({ ok: false, code: 'MAX_DRAWDOWN' });
    expect(evaluateOrder(base({ quantity: 40, price: 100, limits: { ...DEFAULT_LIMITS, stalePriceMs: 1000, maxTradeUsd: 100000, maxAssetExposureBps: 1000, maxConcentrationBps: 9000 } }))).toMatchObject({
      ok: false,
      code: 'MAX_EXPOSURE',
    });
    expect(evaluateOrder(base({ leverage: 3, venue: 'perp', symbol: 'BTC-PERP' }))).toMatchObject({ ok: false, code: 'LEVERAGE' });
    expect(evaluateOrder(base({ tradesToday: 40, limits: { ...DEFAULT_LIMITS, stalePriceMs: 1000, maxTradesPerDay: 40 } }))).toMatchObject({
      ok: false,
      code: 'TRADE_FREQUENCY',
    });
    expect(
      evaluateOrder(
        base({
          session: {
            revoked: true,
            expiresAt: null,
            maxTradeUsd: 1000,
            maxDailySpendUsd: 1000,
            spentTodayUsd: 0,
            approvedAssets: ['BTC-USD'],
            maxAllocationBps: 5000,
            maxLeverage: 1,
          },
        }),
      ),
    ).toMatchObject({ ok: false, code: 'SESSION_REVOKED' });
  });

  it('still allows an emergency flatten while halted', () => {
    expect(evaluateOrder(base({ intent: 'emergency_flatten', emergencyStop: true, side: 'sell', positionQty: 1, quantity: 1 })).ok).toBe(true);
  });
});
