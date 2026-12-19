import { REAL_MONEY_EXECUTION_ENABLED } from './config';
import type { Venue } from './risk';

export interface FillRequest {
  mode: string;
  venue: Venue;
  side: 'buy' | 'sell';
  quantity: number;
  price: number;
  feeBps: number;
  slippageBps: number;
  leverage: number;
}

export interface FillResult {
  fillPrice: number;
  fee: number;
  notional: number;
  mode: 'paper';
  adapter: string;
}

export class ExecutionError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function assertPaper(mode: string): void {
  if (REAL_MONEY_EXECUTION_ENABLED) {
    throw new ExecutionError('REAL_MONEY_DISABLED', 'Real-money execution cannot be enabled.');
  }
  if (mode === 'live' || mode === 'real') {
    throw new ExecutionError('REAL_MONEY_DISABLED', 'Real-money execution is disabled.');
  }
}

function fill(adapter: string, request: FillRequest): FillResult {
  assertPaper(request.mode);
  if (request.quantity <= 0 || request.price <= 0) {
    throw new ExecutionError('INVALID_ORDER', 'Quantity and price must be positive.');
  }
  const slip = request.slippageBps / 10000;
  const fillPrice = request.side === 'buy' ? request.price * (1 + slip) : request.price * (1 - slip);
  const notional = request.quantity * fillPrice;
  const fee = notional * (request.feeBps / 10000);
  return {
    fillPrice: round8(fillPrice),
    fee: round8(fee),
    notional: round8(notional),
    mode: 'paper',
    adapter,
  };
}

export function executeCryptoSpot(request: FillRequest): FillResult {
  if (request.venue !== 'crypto_spot') throw new ExecutionError('VENUE', 'Crypto spot adapter rejected the venue.');
  if (request.leverage !== 1) throw new ExecutionError('LEVERAGE', 'Crypto spot is unlevered.');
  return fill('crypto_spot', request);
}

export function executeTokenizedStock(request: FillRequest): FillResult {
  if (request.venue !== 'tokenized_stock') throw new ExecutionError('VENUE', 'Tokenized stock adapter rejected the venue.');
  if (request.leverage !== 1) throw new ExecutionError('LEVERAGE', 'Tokenized stocks are unlevered.');
  return fill('tokenized_stock', request);
}

export function executePerp(request: FillRequest): FillResult {
  if (request.venue !== 'perp') throw new ExecutionError('VENUE', 'Perp adapter rejected the venue.');
  if (request.leverage < 1 || request.leverage > 3) {
    throw new ExecutionError('LEVERAGE', 'Perp leverage must be between 1 and 3.');
  }
  const move = 1 / request.leverage - 0.05;
  const distanceBps = Math.abs(move) * 10000;
  if (distanceBps < 400) {
    throw new ExecutionError('LIQUIDATION_DISTANCE', 'Perp liquidation distance is too small.');
  }
  return fill('perp', request);
}

export function executePaper(request: FillRequest): FillResult {
  if (request.venue === 'crypto_spot') return executeCryptoSpot(request);
  if (request.venue === 'tokenized_stock') return executeTokenizedStock(request);
  if (request.venue === 'perp') return executePerp(request);
  throw new ExecutionError('VENUE', 'Unknown venue.');
}

export function fundingPayment(quantitySigned: number, price: number, rate: number): number {
  return round8(quantitySigned * price * rate);
}

export function round8(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}
