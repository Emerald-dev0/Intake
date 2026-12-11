/**
 * A 202 from Calder is not delivery. Terminal states are never overwritten, and rows younger than
 * the grace period are skipped because Calder queues first and works second.
 */
import type { EmailDeliveryStatus } from './types.ts';

export const PENDING_PROVIDER_STATUSES: readonly EmailDeliveryStatus[] = ['accepted', 'queued', 'sent'];

/** Keep in step with `webhooks.ts`. */
const TERMINAL: ReadonlySet<EmailDeliveryStatus> = new Set<EmailDeliveryStatus>(['delivered', 'bounced', 'complained', 'failed_remote']);

/** Unknown statuses return null: an invented status would be reported to a user. */
export function mapProviderDeliveryStatus(status: string): EmailDeliveryStatus | null {
  switch (status.trim().toLowerCase()) {
    case 'created': return 'accepted';
    case 'queued': return 'queued';
    case 'sending': return 'queued';
    case 'sent': return 'sent';
    case 'delivered': return 'delivered';
    case 'bounced': return 'bounced';
    case 'complained': return 'complained';
    case 'failed':
    case 'failed_remote':
    case 'suppressed':
    case 'rejected': return 'failed_remote';
    default: return null;
  }
}

export interface StuckDelivery {
  id: string;
  providerMessageId: string;
  status: EmailDeliveryStatus;
  emailType: string;
  recipient: string;
  createdAt: Date;
}

export interface ReconcileResult {
  checked: number;
  updated: number;
  unchanged: number;
  unknown: number;
  unreachable: number;
  changes: Array<{ id: string; emailType: string; from: EmailDeliveryStatus; to: EmailDeliveryStatus }>;
}

export interface ReconcileDeps {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  status(providerMessageId: string): Promise<{ status: string } | null>;
  now?: () => Date;
  graceMs?: number;
}

const DEFAULT_GRACE_MS = 5 * 60_000;

export async function stuckDeliveries(deps: Pick<ReconcileDeps, 'query' | 'now' | 'graceMs'>, limit = 100): Promise<StuckDelivery[]> {
  const now = deps.now?.() ?? new Date();
  const grace = deps.graceMs ?? DEFAULT_GRACE_MS;
  const cutoff = new Date(now.getTime() - grace);
  const result = await deps.query<{
    id: string; provider_message_id: string; status: EmailDeliveryStatus;
    email_type: string; recipient: string; created_at: Date;
  }>(
    `SELECT id, provider_message_id, status, email_type, recipient, created_at
       FROM email_delivery
      WHERE status = ANY($1)
        AND provider_message_id IS NOT NULL
        AND created_at < $2
      ORDER BY created_at
      LIMIT $3`,
    [PENDING_PROVIDER_STATUSES, cutoff, Math.max(1, Math.min(500, limit))],
  );
  return result.rows.map(row => ({
    id: row.id,
    providerMessageId: row.provider_message_id,
    status: row.status,
    emailType: row.email_type,
    recipient: row.recipient,
    createdAt: row.created_at,
  }));
}

export async function reconcileDeliveries(deps: ReconcileDeps, limit = 100): Promise<ReconcileResult> {
  const rows = await stuckDeliveries(deps, limit);
  const result: ReconcileResult = { checked: rows.length, updated: 0, unchanged: 0, unknown: 0, unreachable: 0, changes: [] };
  const now = deps.now?.() ?? new Date();

  for (const row of rows) {
    let snapshot: { status: string } | null;
    try {
      snapshot = await deps.status(row.providerMessageId);
    } catch {
      snapshot = null;
    }
    if (!snapshot) {
      result.unreachable += 1;
      continue;
    }
    const next = mapProviderDeliveryStatus(snapshot.status);
    if (!next) {
      result.unknown += 1;
      continue;
    }
    if (next === row.status || TERMINAL.has(row.status)) {
      result.unchanged += 1;
      continue;
    }
    // Never walk a settled delivery backwards.
    if (next === 'sent' && row.status === 'sent') {
      result.unchanged += 1;
      continue;
    }
    await deps.query(
      `UPDATE email_delivery SET status = $2, updated_at = $3, last_event_at = $3
        WHERE id = $1 AND status = ANY($4)`,
      [row.id, next, now, PENDING_PROVIDER_STATUSES],
    );
    result.updated += 1;
    result.changes.push({ id: row.id, emailType: row.emailType, from: row.status, to: next });
  }

  return result;
}
