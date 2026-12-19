export type Venue = 'crypto_spot' | 'tokenized_stock' | 'perp';

export interface RiskLimits {
  maxDailyLoss: number;
  maxDrawdownBps: number;
  maxTradeUsd: number;
  maxAssetExposureBps: number;
  maxLeverage: number;
  maxConcentrationBps: number;
  maxTradesPerDay: number;
  stalePriceMs: number;
}

export interface SessionView {
  revoked: boolean;
  expiresAt: number | null;
  maxTradeUsd: number;
  maxDailySpendUsd: number;
  spentTodayUsd: number;
  approvedAssets: string[];
  maxAllocationBps: number;
  maxLeverage: number;
}

export interface RiskInput {
  mode: string;
  intent: 'trade' | 'withdraw' | 'emergency_flatten';
  side: 'buy' | 'sell';
  symbol: string;
  venue: Venue;
  quantity: number;
  price: number;
  priceAsOf: number;
  now: number;
  cash: number;
  equity: number;
  peakEquity: number;
  dailyPnl: number;
  positionQty: number;
  exposureNotional: number;
  grossNotional: number;
  leverage: number;
  tradesToday: number;
  limits: RiskLimits;
  emergencyStop: boolean;
  globalHalt: boolean;
  session?: SessionView;
  allocationBps?: number;
}

export type RiskDecision = { ok: true } | { ok: false; code: string; message: string };

export const DEFAULT_LIMITS: RiskLimits = {
  maxDailyLoss: 5000,
  maxDrawdownBps: 2000,
  maxTradeUsd: 25000,
  maxAssetExposureBps: 6000,
  maxLeverage: 2,
  maxConcentrationBps: 7000,
  maxTradesPerDay: 40,
  stalePriceMs: 48 * 60 * 60 * 1000,
};

function reject(code: string, message: string): RiskDecision {
  return { ok: false, code, message };
}

function increasesRisk(input: RiskInput): boolean {
  const signed = input.side === 'buy' ? input.quantity : -input.quantity;
  const next = input.positionQty + signed;
  return Math.abs(next) > Math.abs(input.positionQty) + 1e-12;
}

export function evaluateOrder(input: RiskInput): RiskDecision {
  if (input.mode === 'live' || input.mode === 'real') {
    return reject('REAL_MONEY_DISABLED', 'Real-money execution is disabled.');
  }
  if (input.intent === 'withdraw') {
    return reject('WITHDRAWAL_BLOCKED', 'Agents and automated flows cannot withdraw user funds.');
  }
  if (input.quantity <= 0 || input.price <= 0) {
    return reject('INVALID_ORDER', 'Quantity and price must be positive.');
  }
  if (input.intent === 'emergency_flatten') {
    if (input.now - input.priceAsOf > input.limits.stalePriceMs) {
      return reject('STALE_PRICE', 'Price is stale.');
    }
    return { ok: true };
  }
  if (input.emergencyStop || input.globalHalt) {
    return reject('EMERGENCY_STOP', 'Trading is halted by an emergency stop.');
  }
  if (input.session) {
    if (input.session.revoked) return reject('SESSION_REVOKED', 'Session key has been revoked.');
    if (input.session.expiresAt != null && input.now > input.session.expiresAt) {
      return reject('SESSION_EXPIRED', 'Session key has expired.');
    }
    if (!input.session.approvedAssets.includes(input.symbol)) {
      return reject('ASSET_NOT_APPROVED', 'Session key is not approved for this asset.');
    }
  }
  if (input.now - input.priceAsOf > input.limits.stalePriceMs) {
    return reject('STALE_PRICE', 'Price is stale.');
  }
  if (input.venue !== 'perp' && input.leverage > 1) {
    return reject('LEVERAGE', 'Spot and tokenized-stock venues are unlevered.');
  }
  if (input.leverage > input.limits.maxLeverage) {
    return reject('LEVERAGE', 'Leverage exceeds the portfolio cap.');
  }
  if (input.session && input.leverage > input.session.maxLeverage) {
    return reject('LEVERAGE', 'Leverage exceeds the session-key cap.');
  }
  if (input.venue !== 'perp' && input.side === 'sell' && input.quantity - input.positionQty > 1e-8) {
    return reject('SHORT_DISABLED', 'Spot venues cannot open a short.');
  }
  if (input.venue === 'perp' && input.side === 'sell' && input.positionQty <= 0 && input.leverage > input.limits.maxLeverage) {
    return reject('LEVERAGE', 'Short leverage exceeds the cap.');
  }

  const notional = input.quantity * input.price;
  if (notional > input.limits.maxTradeUsd) {
    return reject('MAX_TRADE_SIZE', 'Order notional exceeds the max trade size.');
  }
  if (input.session && notional > input.session.maxTradeUsd) {
    return reject('MAX_TRADE_SIZE', 'Order notional exceeds the session-key trade cap.');
  }
  if (input.session && input.session.spentTodayUsd + notional > input.session.maxDailySpendUsd) {
    return reject('DAILY_SPEND', 'Session-key daily spend would be exceeded.');
  }
  if (input.session && input.allocationBps != null && input.allocationBps > input.session.maxAllocationBps) {
    return reject('ALLOCATION', 'Allocation exceeds the session-key cap.');
  }

  const riskUp = increasesRisk(input);
  if (input.venue !== 'perp' && input.side === 'buy' && notional * 1.002 > input.cash + 1e-6) {
    return reject('INSUFFICIENT_BALANCE', 'Paper cash cannot cover this order.');
  }
  if (input.venue === 'perp' && riskUp) {
    const margin = notional / Math.max(input.leverage, 1);
    if (margin > input.cash + 1e-6) {
      return reject('INSUFFICIENT_BALANCE', 'Paper cash cannot cover the required margin.');
    }
    const distance = liquidationDistanceBps(input.price, input.leverage, input.side);
    if (distance < 400) {
      return reject('LIQUIDATION_DISTANCE', 'Liquidation is inside the 400 bp safety floor.');
    }
  }

  if (!riskUp) return { ok: true };

  if (input.dailyPnl <= -input.limits.maxDailyLoss) {
    return reject('MAX_DAILY_LOSS', 'Daily loss limit has been reached.');
  }
  if (input.peakEquity > 0) {
    const drawdownBps = ((input.peakEquity - input.equity) / input.peakEquity) * 10000;
    if (drawdownBps >= input.limits.maxDrawdownBps) {
      return reject('MAX_DRAWDOWN', 'Portfolio drawdown limit has been reached.');
    }
  }
  if (input.equity > 0) {
    const nextExposure = input.exposureNotional + notional;
    const exposureBps = (nextExposure / input.equity) * 10000;
    if (exposureBps > input.limits.maxAssetExposureBps + 1) {
      return reject('MAX_EXPOSURE', 'Asset exposure would exceed the cap.');
    }
    const concentrationBps = (nextExposure / input.equity) * 10000;
    if (concentrationBps > input.limits.maxConcentrationBps + 1) {
      return reject('CONCENTRATION', 'Position concentration would exceed the cap.');
    }
    const nextGross = input.grossNotional + notional;
    if (nextGross / input.equity > input.limits.maxLeverage + 0.01) {
      return reject('LEVERAGE', 'Gross exposure would exceed the leverage cap.');
    }
  }
  if (input.tradesToday >= input.limits.maxTradesPerDay) {
    return reject('TRADE_FREQUENCY', 'Daily trade count limit has been reached.');
  }
  return { ok: true };
}

export function liquidationDistanceBps(price: number, leverage: number, side: 'buy' | 'sell', maintenance = 0.05): number {
  const move = 1 / Math.max(leverage, 1) - maintenance;
  const liq = side === 'buy' ? price * (1 - move) : price * (1 + move);
  return (Math.abs(price - liq) / price) * 10000;
}
