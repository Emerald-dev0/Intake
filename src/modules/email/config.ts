import { isPlaceholderValue } from '../config/config.ts';

/** Server-only. A CALDER_* variable must never have a VITE_ prefix; preflight fails if one does. */

export interface EmailConfig {
  provider: 'calder' | 'memory' | 'none';
  baseUrl: string;
  apiKey: string;
  fromEmail: string;
  fromName: string;
  replyTo: string | null;
  welcomeFromEmail: string;
  welcomeFromName: string;
  announcementFromEmail: string;
  announcementFromName: string;
  /** Must be fetchable by a mail client. */
  assetBaseUrl: string;
  /** Calder fails a `campaign` stream until a broadcast route exists, so list mail stays on `transactional` until this is set. */
  broadcastEnabled: boolean;
  welcomeReplyTo: string | null;
  senderId: string | null;
  /** Bounded so an email can never hang a request. */
  timeoutMs: number;
  maxAttempts: number;
  webhookSecret: string;
  templateAliases: Record<string, string>;
  /** Never a Calder URL: links always point at Intake. */
  appOrigin: string;
  marketingOrigin: string;
  configured: boolean;
}

const DEFAULT_BASE_URL = 'https://api.calder.click';
const DEFAULT_WELCOME_FROM_EMAIL = 'daniel@intake.calder.click';
const DEFAULT_WELCOME_FROM_NAME = 'Daniel from Intake';
const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]{2,}$/;
const ALIAS = /^[a-z0-9-]{1,100}$/;

function integer(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (!value?.trim()) return fallback;
  if (!/^\d+$/.test(value.trim())) throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  return parsed;
}

function httpsUrl(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute https URL.`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))) {
    throw new Error(`${name} must use https.`);
  }
  return url.origin;
}

function origin(value: string | undefined, fallback: string, name: string): string {
  const raw = value?.trim() || fallback;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an absolute origin.`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`${name} must be an http(s) origin.`);
  return url.origin;
}

function readTemplateAliases(env: NodeJS.ProcessEnv): Record<string, string> {
  const aliases: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith('CALDER_TEMPLATE_') || !value?.trim()) continue;
    const name = key.slice('CALDER_TEMPLATE_'.length).toLowerCase().replace(/_/g, '-');
    if (!ALIAS.test(value.trim())) throw new Error(`${key} must be a lowercase Calder template alias (a-z, 0-9 and hyphens).`);
    aliases[name] = value.trim();
  }
  return aliases;
}

/** Never returns or logs a secret. A placeholder key reports not configured rather than pretending to send. */
export function readEmailConfig(env: NodeJS.ProcessEnv = process.env): EmailConfig {
  const providerRaw = (env.EMAIL_PROVIDER ?? '').trim().toLowerCase() || 'calder';
  if (!['calder', 'memory', 'none'].includes(providerRaw)) {
    throw new Error('EMAIL_PROVIDER must be calder, memory, or none.');
  }
  const provider = providerRaw as EmailConfig['provider'];

  const apiKey = (env.CALDER_API_KEY ?? '').trim();
  const fromEmail = (env.CALDER_FROM_EMAIL ?? '').trim().toLowerCase();
  const fromName = (env.CALDER_FROM_NAME ?? '').trim() || 'Intake';
  const replyTo = (env.CALDER_REPLY_TO ?? '').trim().toLowerCase() || null;
  const welcomeFromEmail = (env.CALDER_WELCOME_FROM_EMAIL ?? '').trim().toLowerCase() || DEFAULT_WELCOME_FROM_EMAIL;
  const welcomeFromName = (env.CALDER_WELCOME_FROM_NAME ?? '').trim() || DEFAULT_WELCOME_FROM_NAME;
  const welcomeReplyToRaw = (env.CALDER_WELCOME_REPLY_TO ?? '').trim().toLowerCase() || null;
  const announcementFromEmail = (env.CALDER_ANNOUNCEMENT_FROM_EMAIL ?? '').trim().toLowerCase() || fromEmail;
  const announcementFromName = (env.CALDER_ANNOUNCEMENT_FROM_NAME ?? '').trim() || 'The Intake Team';
  const baseUrl = (env.CALDER_BASE_URL ?? '').trim() || DEFAULT_BASE_URL;
  const senderIdRaw = (env.CALDER_SENDER_ID ?? '').trim();

  if (provider === 'calder') {
    if (apiKey && isPlaceholderValue(apiKey)) throw new Error('CALDER_API_KEY is a placeholder value.');
    if (apiKey.startsWith('whsec_')) {
      // A webhook secret in the API key slot would fail every send, so fail loudly at startup.
      throw new Error('CALDER_API_KEY holds a webhook signing secret. Use a calder_sk_… API key.');
    }
    if (fromEmail && !EMAIL.test(fromEmail)) throw new Error('CALDER_FROM_EMAIL must be a valid email address.');
    if (replyTo && !EMAIL.test(replyTo)) throw new Error('CALDER_REPLY_TO must be a valid email address.');
    if (!EMAIL.test(welcomeFromEmail)) throw new Error('CALDER_WELCOME_FROM_EMAIL must be a valid email address.');
    if (welcomeReplyToRaw && !EMAIL.test(welcomeReplyToRaw)) throw new Error('CALDER_WELCOME_REPLY_TO must be a valid email address.');
    if (env.CALDER_ANNOUNCEMENT_FROM_EMAIL?.trim() && !EMAIL.test(announcementFromEmail)) throw new Error('CALDER_ANNOUNCEMENT_FROM_EMAIL must be a valid email address.');
    if (fromEmail && apiKey) httpsUrl(baseUrl, 'CALDER_BASE_URL');
  }

  // A sender identity id is a complete sender; otherwise an address is required.
  const configured = provider === 'calder' && Boolean(apiKey) && (Boolean(fromEmail) || Boolean(senderIdRaw));

  return {
    provider,
    baseUrl: provider === 'calder' && configured ? httpsUrl(baseUrl, 'CALDER_BASE_URL') : baseUrl,
    apiKey,
    fromEmail,
    fromName,
    replyTo,
    welcomeFromEmail,
    welcomeFromName,
    welcomeReplyTo: welcomeReplyToRaw || welcomeFromEmail,
    announcementFromEmail,
    announcementFromName,
    broadcastEnabled: (env.CALDER_BROADCAST_ENABLED ?? '').trim().toLowerCase() === 'true',
    assetBaseUrl: origin(env.INTAKE_ASSET_BASE_URL ?? env.VITE_SITE_URL, env.BETTER_AUTH_URL ?? 'http://localhost:5173', 'INTAKE_ASSET_BASE_URL'),
    senderId: senderIdRaw || null,
    timeoutMs: integer(env.EMAIL_TIMEOUT_MS, 10_000, 1_000, 30_000, 'EMAIL_TIMEOUT_MS'),
    maxAttempts: integer(env.EMAIL_MAX_ATTEMPTS, 3, 1, 5, 'EMAIL_MAX_ATTEMPTS'),
    webhookSecret: (env.CALDER_WEBHOOK_SECRET ?? '').trim(),
    templateAliases: readTemplateAliases(env),
    appOrigin: origin(env.BETTER_AUTH_URL, 'http://localhost:5173', 'BETTER_AUTH_URL'),
    marketingOrigin: origin(env.VITE_SITE_URL, env.BETTER_AUTH_URL ?? 'http://localhost:5173', 'VITE_SITE_URL'),
    configured,
  };
}

/** Unverified webhook payloads are never trusted. */
export function webhooksEnabled(config: EmailConfig): boolean {
  return Boolean(config.webhookSecret) && config.provider === 'calder';
}

/** Calder test keys never reach a real mailbox. */
export function isTestCredential(config: EmailConfig): boolean {
  return /_test_/.test(config.apiKey);
}
