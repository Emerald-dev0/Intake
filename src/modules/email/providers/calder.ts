import { randomUUID } from 'node:crypto';
import { EmailError, mapCalderError } from '../errors.ts';
import type { EmailConfig } from '../config.ts';
import type { EmailMessage, EmailProvider, EmailStatusSnapshot, ProviderSendResult } from '../types.ts';

/**
 * The only file that knows Calder's HTTP API. 202 means queued, not delivered; 200 is an idempotent
 * replay; 409 means the first request is still in flight.
 */

const USER_AGENT = 'Intake-Email/1.0 (+https://intake.calder.click)';

export interface CalderProviderOptions {
  config: EmailConfig;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Jitter so retries do not synchronise. */
  random?: () => number;
}

interface CalderErrorBody {
  error?: { code?: string; message?: string };
}

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && 'error' in body) {
    const error = (body as CalderErrorBody).error;
    if (error && typeof error.message === 'string' && error.message) return error.message;
  }
  return fallback;
}

function errorCode(body: unknown): string | undefined {
  if (body && typeof body === 'object' && 'error' in body) {
    const code = (body as CalderErrorBody).error?.code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

function backoffMs(attempt: number, random: () => number): number {
  const base = Math.min(2_000, 250 * 2 ** (attempt - 1));
  return Math.round(base * (0.7 + random() * 0.6));
}

/** Bounded so a hostile Retry-After cannot stall a request. */
function retryAfterMs(response: Response): number | null {
  const raw = response.headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.min(5_000, Math.round(seconds * 1_000));
}

export function createCalderProvider(options: CalderProviderOptions): EmailProvider {
  const { config } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;

  async function request(path: string, init: RequestInit, timeoutMs: number): Promise<{ response: Response; body: string }> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new EmailError('email_timeout', `Calder did not respond within ${timeoutMs} ms.`, { retryable: true }));
      }, timeoutMs);
    });
    try {
      // fetch resolves at the headers, so the deadline must also cover the body, or a stalled body holds the request open.
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(`${config.baseUrl}${path}`, { ...init, signal: controller.signal });
          return { response, body: await response.text() };
        })(),
        deadline,
      ]);
    } catch (error) {
      if (error instanceof EmailError) throw error;
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        throw new EmailError('email_timeout', `Calder did not respond within ${timeoutMs} ms.`, { retryable: true });
      }
      throw new EmailError('email_provider_unavailable', 'Calder could not be reached.', { retryable: true });
    } finally {
      clearTimeout(timer!);
    }
  }

  async function send(message: EmailMessage): Promise<ProviderSendResult> {
    // A sender id is a complete sender, so an address is only needed without one.
    if (!config.apiKey || !(config.senderId || config.fromEmail)) {
      throw new EmailError('email_provider_not_configured', 'Calder is not configured on this server.');
    }
    // Calder's send schema takes only a bare address or sender id. Display names live on sender identities.
    const body: Record<string, unknown> = {
      from: message.from || config.senderId || config.fromEmail,
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      stream: message.stream,
    };
    if (message.replyTo ?? config.replyTo) body.reply_to = message.replyTo ?? config.replyTo;
    if (message.tags?.length) body.tags = message.tags;
    if (message.metadata) body.metadata = message.metadata;
    // Intake's own html/text are still sent, so a missing Calder template can never stop an auth email.
    if (message.template) {
      body.template = message.template;
      body.variables = message.variables ?? {};
    }

    const started = now();
    let attempts = 0;
    let lastError: EmailError | null = null;

    while (attempts < config.maxAttempts) {
      attempts += 1;
      let response: Response;
      let text: string;
      try {
        ({ response, body: text } = await request('/v1/emails', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.apiKey}`,
            'content-type': 'application/json',
            'idempotency-key': message.idempotencyKey,
            'user-agent': USER_AGENT,
          },
          body: JSON.stringify(body),
        }, config.timeoutMs));
      } catch (error) {
        lastError = error instanceof EmailError ? error : new EmailError('email_provider_unavailable', 'Calder request failed.', { retryable: true });
        if (lastError.retryable && attempts < config.maxAttempts) await sleep(backoffMs(attempts, random));
        continue;
      }

      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }

      if (response.status === 200 || response.status === 202) {
        const id = parsed && typeof parsed === 'object' && 'id' in parsed ? String((parsed as { id: unknown }).id) : '';
        if (!id) throw new EmailError('email_internal_error', 'Calder accepted the email but returned no id.', { providerStatus: response.status });
        const status = parsed && typeof parsed === 'object' && 'status' in parsed ? String((parsed as { status: unknown }).status) : 'queued';
        return {
          providerMessageId: id,
          status,
          replayed: response.status === 200,
          latencyMs: Math.max(0, now() - started),
          attempts,
        };
      }

      const code = errorCode(parsed);
      const mapped = mapCalderError(response.status, code, errorMessage(parsed, `Calder returned HTTP ${response.status}`));
      lastError = mapped;
      // Terminal failures are not retried: that would burn quota and delay the truth.
      if (!mapped.retryable) throw mapped;
      if (attempts < config.maxAttempts) {
        const pause = retryAfterMs(response) ?? backoffMs(attempts, random);
        await sleep(pause);
      }
    }

    throw lastError ?? new EmailError('email_provider_unavailable', 'Calder request did not complete.');
  }

  async function getStatus(providerMessageId: string): Promise<EmailStatusSnapshot | null> {
    if (!providerMessageId.startsWith('em_')) return null;
    const result = await request(
      `/v1/emails/${encodeURIComponent(providerMessageId)}`,
      { method: 'GET', headers: { authorization: `Bearer ${config.apiKey}`, 'user-agent': USER_AGENT } },
      config.timeoutMs,
    ).catch(() => null);
    if (!result?.response.ok) return null;
    let payload: { data?: Record<string, unknown> } | null;
    try { payload = JSON.parse(result.body) as typeof payload; } catch { return null; }
    const data = payload?.data;
    if (!data || typeof data.status !== 'string') return null;
    return {
      providerMessageId,
      status: data.status,
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
    };
  }

  return { id: 'calder', send, getStatus };
}

export interface MemoryEmailProvider extends EmailProvider {
  readonly sent: Array<EmailMessage & { result: ProviderSendResult }>;
  failWith(error: EmailError | null): void;
  failTimes(count: number, error: EmailError): void;
  clear(): void;
}

export function createMemoryEmailProvider(options: { id?: string; now?: () => number } = {}): MemoryEmailProvider {
  const sent: Array<EmailMessage & { result: ProviderSendResult }> = [];
  const id = options.id ?? 'memory';
  const now = options.now ?? (() => Date.now());
  let forced: EmailError | null = null;
  let remainingFailures = 0;
  let sequence = 0;
  return {
    id,
    sent,
    clear() {
      sent.length = 0;
      forced = null;
      remainingFailures = 0;
    },
    failWith(error) {
      forced = error;
    },
    failTimes(count, error) {
      remainingFailures = count;
      forced = error;
    },
    async send(message) {
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw forced ?? new EmailError('email_provider_unavailable', 'simulated failure', { retryable: true });
      }
      if (forced) throw forced;
      sequence += 1;
      const result: ProviderSendResult = {
        providerMessageId: `em_memory_${randomUUID().replace(/-/g, '').slice(0, 20)}${sequence}`,
        status: 'queued',
        replayed: false,
        latencyMs: 1,
        attempts: 1,
      };
      sent.push({ ...message, result });
      return result;
    },
    async getStatus(providerMessageId) {
      return { providerMessageId, status: 'queued', updatedAt: new Date(now()).toISOString() };
    },
  };
}
