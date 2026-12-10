import { GoogleFormsApiError } from './client.ts';

export interface RetryOptions {
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const DEFAULTS = { attempts: 3, baseDelayMs: 400, maxDelayMs: 4000 };

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// A 4xx answer will not change on retry. A 429, 5xx, network error or timeout might.
interface ApiErrorInfo {
  kind?: string;
  httpStatus?: number;
  retryAfterSeconds?: number;
}

// Structural on purpose: importing the Sheets error class would make this helper depend on a caller.
function apiInfo(error: unknown): ApiErrorInfo | null {
  if (error instanceof GoogleFormsApiError) return error.info;
  if (error && typeof error === 'object' && 'info' in error) {
    const info = (error as { info?: unknown }).info;
    if (info && typeof info === 'object' && typeof (info as ApiErrorInfo).kind === 'string') return info as ApiErrorInfo;
  }
  return null;
}

export function isRetryable(error: unknown): boolean {
  const info = apiInfo(error);
  if (!info) return false;
  const { kind, httpStatus } = info;
  if (kind === 'network' || kind === 'timeout') return true;
  if (kind !== 'http') return false;
  return httpStatus === 429 || httpStatus === 408 || (typeof httpStatus === 'number' && httpStatus >= 500);
}

export function retryDelayMs(failed: number, retryAfterSeconds: number | undefined, options: RetryOptions = {}): number {
  const { baseDelayMs, maxDelayMs } = { ...DEFAULTS, ...options };
  const random = options.random ?? Math.random;
  if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0) {
    return Math.min(retryAfterSeconds * 1000, maxDelayMs!);
  }
  const exponential = Math.min(baseDelayMs! * 2 ** Math.max(0, failed - 1), maxDelayMs!);
  // Jitter, so exports that failed together do not retry together.
  return exponential + Math.floor(random() * 250);
}

export async function withRetry<T>(run: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? DEFAULTS.attempts);
  const sleep = options.sleep ?? defaultSleep;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === attempts) throw error;
      const retryAfter = apiInfo(error)?.retryAfterSeconds;
      await sleep(retryDelayMs(attempt, retryAfter, options));
    }
  }
  throw lastError;
}
