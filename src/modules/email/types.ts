/** Nothing here may be rendered into a browser response or carry a credential. */

/** `campaign` is for operator-written notes only. `marketing` is unused. */
export type EmailStream = 'transactional' | 'campaign' | 'marketing';

export type EmailSender = 'system' | 'team' | 'personal';

/** Provider errors map into this and are never surfaced raw. */
export type EmailErrorCode =
  | 'email_provider_not_configured'
  | 'email_provider_authentication_failed'
  | 'email_provider_rate_limited'
  | 'email_provider_unavailable'
  | 'email_invalid_recipient'
  | 'email_suppressed'
  | 'email_timeout'
  | 'email_template_error'
  | 'email_validation_error'
  | 'email_idempotency_conflict'
  | 'email_quota_exceeded'
  | 'email_sender_not_verified'
  | 'email_internal_error';

export type EmailType =
  | 'otp'
  | 'password_reset'
  | 'welcome'
  | 'waitlist_welcome'
  | 'launch_announcement'
  | 'launch_note'
  | 'security_password_changed'
  | 'security_email_changed'
  | 'security_new_sign_in'
  | 'security_google_connected'
  | 'security_google_disconnected'
  | 'provider_connection_added'
  | 'provider_connection_removed'
  | 'credits_low'
  /** Opt-in, and never sent to a respondent. */
  | 'dev_answers_received'
  | 'billing_subscription_started'
  | 'billing_subscription_renewed'
  | 'billing_subscription_canceled'
  | 'billing_subscription_ending'
  | 'billing_subscription_ended'
  | 'billing_payment_success'
  | 'billing_payment_failed'
  | 'billing_credit_pack_purchased'
  | 'billing_receipt'
  | 'billing_renewal_reminder'
  | 'admin_message';

export interface EmailTag {
  name: string;
  value: string;
}

/** Intake always renders html and text itself, so an empty Calder template can never break sending. */
export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  from?: string;
  fromName?: string;
  replyTo?: string;
  template?: string;
  variables?: Record<string, string>;
  tags?: EmailTag[];
  metadata?: Record<string, unknown>;
  stream: EmailStream;
  /** Derived from the business event, never random per attempt. */
  idempotencyKey: string;
}

export interface ProviderSendResult {
  providerMessageId: string;
  /** Never treated as delivered. */
  status: string;
  replayed: boolean;
  latencyMs: number;
  attempts: number;
}

export interface EmailStatusSnapshot {
  providerMessageId: string;
  status: string;
  updatedAt: string | null;
}

/** Implementations must never log credentials, must bound their retries, and must throw `EmailError`. */
export interface EmailProvider {
  readonly id: string;
  send(message: EmailMessage): Promise<ProviderSendResult>;
  getStatus?(providerMessageId: string): Promise<EmailStatusSnapshot | null>;
}

export type EmailDeliveryStatus =
  | 'pending'
  | 'accepted'
  | 'skipped'
  | 'failed'
  | 'queued'
  | 'sent'
  | 'delivered'
  | 'bounced'
  | 'complained'
  | 'failed_remote';

export type EmailSuppressionReason = 'bounce' | 'complaint' | 'manual';

export interface EmailDeliveryRecord {
  id: string;
  eventId: string;
  emailType: EmailType | string;
  userId: string | null;
  recipient: string;
  subject: string;
  status: EmailDeliveryStatus;
  provider: string | null;
  providerMessageId: string | null;
  idempotencyKey: string;
  attempts: number;
  errorCode: string | null;
  latencyMs: number | null;
  createdAt: Date;
  updatedAt: Date;
  lastEventAt: Date | null;
}

export interface EmailDeliveryInput {
  id: string;
  eventId: string;
  emailType: EmailType | string;
  userId: string | null;
  recipient: string;
  subject: string;
  idempotencyKey: string;
  status: EmailDeliveryStatus;
  provider: string | null;
}

export interface EmailDeliveryUpdate {
  status?: EmailDeliveryStatus;
  providerMessageId?: string | null;
  attempts?: number;
  errorCode?: string | null;
  latencyMs?: number | null;
  lastEventAt?: Date;
}

export interface EmailStats {
  sent: number;
  skipped: number;
  failed: number;
  delivered: number;
  bounced: number;
  complained: number;
  byType: Record<string, number>;
  topErrors: Array<{ code: string; count: number }>;
  suppressions: number;
}

export interface EmailStore {
  /** Returns the existing id when an earlier attempt already recorded the event. */
  createDelivery(input: EmailDeliveryInput): Promise<string>;
  findByIdempotencyKey(key: string): Promise<EmailDeliveryRecord | null>;
  updateDelivery(id: string, update: EmailDeliveryUpdate): Promise<void>;
  findByProviderMessageId(providerMessageId: string): Promise<EmailDeliveryRecord | null>;
  isSuppressed(email: string): Promise<EmailSuppressionReason | null>;
  suppress(email: string, reason: EmailSuppressionReason, source: string): Promise<void>;
  listSuppressions(limit: number): Promise<Array<{ email: string; reason: string; createdAt: Date }>>;
  recordWebhookEvent(eventId: string, type: string, providerMessageId: string | null): Promise<boolean>;
  stats(from: Date, to: Date): Promise<EmailStats>;
}

export interface SendEmailRequest {
  type: EmailType;
  to: string;
  /** Ignored when that identity is not configured. */
  sender?: EmailSender;
  eventId: string;
  userId?: string | null;
  variables: Record<string, string>;
  tags?: EmailTag[];
  metadata?: Record<string, unknown>;
}

export type EmailSendOutcome =
  | { status: 'sent'; deliveryId: string; providerMessageId: string; replayed: boolean }
  | { status: 'skipped'; deliveryId: string; reason: 'suppressed' | 'not_configured' | 'duplicate' }
  | { status: 'failed'; deliveryId: string; errorCode: EmailErrorCode; retryable: boolean };

export function maskEmail(value: string): string {
  const at = value.lastIndexOf('@');
  if (at <= 0) return '***';
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  const head = local.slice(0, 1);
  return `${head}${'*'.repeat(Math.min(3, Math.max(1, local.length - 1)))}@${domain}`;
}
