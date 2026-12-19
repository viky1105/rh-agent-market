export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;
  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function token(): string | null {
  return localStorage.getItem('vireo_token');
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) headers.set('Content-Type', 'application/json');
  const auth = token();
  if (auth) headers.set('Authorization', `Bearer ${auth}`);
  const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
  const response = await fetch(`${base}${path}`, { ...init, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof body?.error === 'string' ? body.error : `Request failed (${response.status})`;
    throw new ApiError(response.status, message, body?.code, body?.details || body);
  }
  return body as T;
}

export function money(value: number | string | null | undefined, digits = 2): string {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) return '—';
  return amount.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: digits });
}

export function pct(value: number | string | null | undefined, digits = 2): string {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) return '—';
  return `${(amount * (Math.abs(amount) <= 2 ? 100 : 1)).toFixed(digits)}%`;
}

export function num(value: unknown, digits = 2): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '—';
  return amount.toLocaleString('en-US', { maximumFractionDigits: digits });
}
