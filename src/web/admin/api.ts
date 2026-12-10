export class AdminApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly fieldErrors: Record<string, string>;
  constructor(status: number, message = 'Admin request failed.', code: string | null = null, fieldErrors: Record<string, string> = {}) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

interface ErrorBody {
  error?: unknown;
  message?: unknown;
  fieldErrors?: unknown;
}

function fieldErrorsOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

async function failure(response: Response, fallback: string): Promise<AdminApiError> {
  const body = await response.json().catch(() => null) as ErrorBody | null;
  const message = typeof body?.message === 'string'
    ? body.message
    : typeof body?.error === 'string' ? body.error : fallback;
  const code = typeof body?.error === 'string' ? body.error : null;
  return new AdminApiError(response.status, message, code, fieldErrorsOf(body?.fieldErrors));
}

export async function adminApi<T>(path: `/api/admin${string}`): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw await failure(response, 'The admin service could not complete this request.');
  return response.json() as Promise<T>;
}

// The server validates every admin write from scratch; nothing here is trusted.
export async function adminPost<T>(path: `/api/admin${string}`, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'The admin service could not complete this request.');
  return response.json() as Promise<T>;
}

export async function adminPut<T>(path: `/api/admin${string}`, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: 'PUT',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'The admin service could not complete this request.');
  return response.json() as Promise<T>;
}
