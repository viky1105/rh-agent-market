import { config } from './config';

export async function quantGet<T>(pathname: string): Promise<T> {
  const response = await fetch(`${config.quantUrl}${pathname}`, {
    headers: { 'X-Quant-Api-Key': config.quantApiKey },
  });
  if (!response.ok) {
    throw new Error(`quant ${pathname} failed: ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function quantPost<T>(pathname: string, body: unknown): Promise<T> {
  const response = await fetch(`${config.quantUrl}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Quant-Api-Key': config.quantApiKey,
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = typeof payload === 'object' && payload && 'detail' in payload ? JSON.stringify(payload.detail) : response.statusText;
    throw new Error(detail);
  }
  return payload as T;
}

export async function quantHealthy(): Promise<boolean> {
  try {
    const response = await fetch(`${config.quantUrl}/health`);
    return response.ok;
  } catch {
    return false;
  }
}
