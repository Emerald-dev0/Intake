// Checked at build time so a bad origin fails the build. `BETTER_AUTH_URL` must match the origin the browser uses.
export const DEFAULT_SITE_URL = 'https://intake-six-blue.vercel.app';

const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\])$/i;

export interface NormalizeSiteUrlOptions {
  source?: string;
  hint?: string;
}

/** Errors name the variable but never echo its value, so logs cannot leak it. */
export function normalizeSiteUrl(value: string | null | undefined, fallback: string = DEFAULT_SITE_URL, options: NormalizeSiteUrlOptions = {}): string {
  const source = options.source ?? 'VITE_SITE_URL';
  const hint = options.hint ? ` ${options.hint}` : '';
  const raw = value?.trim();
  if (!raw) return fallback;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${source} must be an absolute origin such as https://intake.example.com.${hint}`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`${source} must not contain credentials, a query string or a fragment.${hint}`);
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error(`${source} must be an origin only: no path and no trailing slash.${hint}`);
  }
  if (url.protocol !== 'https:') {
    throw new Error(`${source} must use https.${hint}`);
  }
  // Compare the raw value: `URL` lowercases the host and would hide an uppercase typo.
  if (raw !== raw.toLowerCase()) {
    throw new Error(`${source} must be lowercase.${hint}`);
  }
  return url.origin;
}

export function describeSiteUrlProblem(value: string | null | undefined): string | null {
  try {
    normalizeSiteUrl(value, DEFAULT_SITE_URL, { source: 'VITE_SITE_URL' });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'VITE_SITE_URL is invalid.';
  }
}

export function isNonPublicHost(origin: string): boolean {
  try {
    const { hostname } = new URL(origin);
    return LOOPBACK.test(hostname) || hostname === 'example.com' || hostname.endsWith('.local') || hostname.endsWith('.internal');
  } catch {
    return true;
  }
}
