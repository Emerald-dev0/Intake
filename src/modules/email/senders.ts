/** Calder sends from an unknown address unattributed instead of refusing it, so compare its sender list with ours. */

export type SenderRole = 'system' | 'team' | 'personal';

export interface ConfiguredSender {
  role: SenderRole;
  email: string;
  name: string;
}

export interface RegisteredSender {
  email: string;
  displayName: string | null;
  status: string;
}

export type SenderGap =
  | { kind: 'unregistered'; role: SenderRole; email: string }
  | { kind: 'not-ready'; role: SenderRole; email: string; status: string }
  | { kind: 'name-differs'; role: SenderRole; email: string; configuredName: string; providerName: string };

const USABLE = new Set(['verified', 'connected']);

const normalise = (value: string) => value.trim().toLowerCase();

const ROLE_LABEL: Record<SenderRole, string> = {
  system: 'system',
  team: 'team',
  personal: 'personal',
};

export function roleLabel(role: SenderRole): string {
  return ROLE_LABEL[role];
}

/** Deduplicated first: `team` falls back to the system address. */
export function senderGaps(
  configured: readonly ConfiguredSender[],
  registered: readonly RegisteredSender[],
): SenderGap[] {
  const byEmail = new Map<string, RegisteredSender>();
  for (const sender of registered) byEmail.set(normalise(sender.email), sender);

  const seen = new Set<string>();
  const gaps: SenderGap[] = [];

  for (const sender of configured) {
    const email = normalise(sender.email);
    if (!email || seen.has(email)) continue;
    seen.add(email);

    const match = byEmail.get(email);
    if (!match) {
      gaps.push({ kind: 'unregistered', role: sender.role, email });
      continue;
    }
    if (!USABLE.has(match.status)) {
      gaps.push({ kind: 'not-ready', role: sender.role, email, status: match.status });
      continue;
    }
    if (match.displayName && normalise(match.displayName) !== normalise(sender.name)) {
      gaps.push({
        kind: 'name-differs',
        role: sender.role,
        email,
        configuredName: sender.name,
        providerName: match.displayName,
      });
    }
  }

  return gaps;
}

export function configuredSenders(config: {
  fromEmail: string;
  fromName: string;
  announcementFromEmail: string;
  announcementFromName: string;
  welcomeFromEmail: string;
  welcomeFromName: string;
}): ConfiguredSender[] {
  return [
    { role: 'system', email: config.fromEmail, name: config.fromName },
    { role: 'team', email: config.announcementFromEmail || config.fromEmail, name: config.announcementFromName },
    { role: 'personal', email: config.welcomeFromEmail, name: config.welcomeFromName },
  ];
}
