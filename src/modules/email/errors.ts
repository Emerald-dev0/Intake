import type { EmailErrorCode } from './types.ts';

/** The only error type that crosses the provider boundary, so no Calder string reaches a route, log or browser. */
export class EmailError extends Error {
  readonly code: EmailErrorCode;
  readonly retryable: boolean;
  /** Never exposed to the browser. */
  readonly providerStatus: number | null;
  /** Logs and admin aggregation only. */
  readonly providerCode: string | null;

  constructor(
    code: EmailErrorCode,
    message: string,
    options: { retryable?: boolean; providerStatus?: number | null; providerCode?: string | null } = {},
  ) {
    super(message);
    this.name = 'EmailError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.providerStatus = options.providerStatus ?? null;
    this.providerCode = options.providerCode ?? null;
  }
}

const RETRYABLE: ReadonlySet<EmailErrorCode> = new Set<EmailErrorCode>([
  'email_provider_rate_limited',
  'email_provider_unavailable',
  'email_timeout',
  'email_idempotency_conflict',
  'email_internal_error',
]);

export function isRetryableEmailError(error: unknown): boolean {
  return error instanceof EmailError && RETRYABLE.has(error.code);
}

export function emailUserMessage(code: EmailErrorCode): string {
  switch (code) {
    case 'email_provider_not_configured':
      return 'Email delivery is not switched on for this Intake server yet.';
    case 'email_invalid_recipient':
      return 'That email address does not look valid. Check it and try again.';
    case 'email_suppressed':
      return 'This address previously bounced or reported mail as spam, so Intake stopped sending to it.';
    case 'email_provider_rate_limited':
      return 'Too many emails were requested just now. Wait a minute and try again.';
    case 'email_timeout':
    case 'email_provider_unavailable':
    case 'email_internal_error':
      return 'Intake could not reach its email provider. Try again shortly.';
    case 'email_quota_exceeded':
      return 'Intake has reached its email sending allowance. Try again later.';
    default:
      return 'Intake could not send this email. Try again shortly.';
  }
}

/**
 * Order matters: a machine-readable code outranks the HTTP status. A quota or sender error on a
 * 429/403 is permanent, so it is not retried.
 */
export function mapCalderError(status: number, code: string | undefined, message: string): EmailError {
  switch (code) {
    case 'organization_sending_unavailable':
      return new EmailError('email_provider_unavailable', message, { retryable: true, providerStatus: status, providerCode: code });
    case 'plan_limit_reached':
      return new EmailError('email_quota_exceeded', message, { providerStatus: status, providerCode: code });
    case 'domain_not_verified':
    case 'sender_not_ready':
      return new EmailError('email_sender_not_verified', message, { providerStatus: status, providerCode: code });
    case 'suppressed':
      return new EmailError('email_suppressed', message, { providerStatus: status, providerCode: code });
    case 'idempotency_conflict':
    case 'conflict':
      return new EmailError('email_idempotency_conflict', message, { retryable: true, providerStatus: status, providerCode: code });
    case 'authentication_error':
    case 'authorization_error':
      return new EmailError('email_provider_authentication_failed', message, { providerStatus: status, providerCode: code });
    case 'rate_limit_error':
      return new EmailError('email_provider_rate_limited', message, { retryable: true, providerStatus: status, providerCode: code });
    case 'validation_error':
      return /recipient|to\b/i.test(message)
        ? new EmailError('email_invalid_recipient', message, { providerStatus: status, providerCode: code })
        : new EmailError('email_validation_error', message, { providerStatus: status, providerCode: code });
    case 'not_found':
      return new EmailError('email_template_error', message, { providerStatus: status, providerCode: code });
    // Retryable because Calder's transport may recover, but never treated as success.
    case 'provider_error':
    case 'internal_error':
      return new EmailError('email_provider_unavailable', message, { retryable: true, providerStatus: status, providerCode: code });
    default:
      break;
  }
  if (status === 409) {
    return new EmailError('email_idempotency_conflict', message, { retryable: true, providerStatus: status, providerCode: code ?? null });
  }
  if (status === 422) {
    return new EmailError('email_validation_error', message, { providerStatus: status, providerCode: code ?? null });
  }
  if (status === 404) {
    return new EmailError('email_template_error', message, { providerStatus: status, providerCode: code ?? null });
  }
  if (status === 429) {
    return new EmailError('email_provider_rate_limited', message, { retryable: true, providerStatus: status, providerCode: code ?? null });
  }
  if (status === 400) {
    return new EmailError('email_validation_error', message, { providerStatus: status, providerCode: code ?? null });
  }
  if (status === 401 || status === 403) {
    return new EmailError('email_provider_authentication_failed', message, { providerStatus: status, providerCode: code ?? null });
  }
  if (status >= 500) {
    return new EmailError('email_provider_unavailable', message, { retryable: true, providerStatus: status, providerCode: code ?? null });
  }
  // Fail closed: an unclassified failure is never success.
  return new EmailError('email_provider_unavailable', message, { providerStatus: status, providerCode: code ?? null });
}
