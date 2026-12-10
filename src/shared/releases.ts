import { SITE_URL } from './content/site.ts';

export const RELEASE_CATEGORIES = ['feature', 'improvement', 'fix', 'security'] as const;
export type ReleaseCategory = typeof RELEASE_CATEGORIES[number];

export interface ReleaseLink {
  label: string;
  url: string;
}

export interface PublicRelease {
  slug: string;
  title: string;
  summary: string;
  body: string;
  categories: ReleaseCategory[];
  releaseDate: string | null;
  publishedAt: string | null;
  links: ReleaseLink[];
  heroImageUrl: string | null;
  highlights: string[];
  audience: string | null;
}

export function categoryLabel(category: ReleaseCategory): string {
  switch (category) {
    case 'feature': return 'Feature';
    case 'improvement': return 'Improvement';
    case 'fix': return 'Fix';
    case 'security': return 'Security';
    default: return category;
  }
}

export const RELEASE_HIGHLIGHT_LIMIT = 6;

export function formatReleaseDate(value: string | null): string {
  if (!value) return 'Undated';
  const parsed = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat('en', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' }).format(parsed);
}

export function changelogCardUrl(slug?: string | null): string {
  const path = slug ? `/api/og/changelog/${slug}` : '/api/og/changelog';
  return `${SITE_URL}${path}`;
}

export async function loadPublishedReleases(signal?: AbortSignal): Promise<{ releases: PublicRelease[]; live: boolean }> {
  try {
    const response = await fetch('/api/releases', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal,
    });
    if (!response.ok) return { releases: [], live: false };
    const body = await response.json() as { releases?: PublicRelease[] };
    if (!Array.isArray(body.releases)) return { releases: [], live: false };
    return { releases: body.releases, live: true };
  } catch {
    return { releases: [], live: false };
  }
}

/** `null` means not published; `undefined` means the request failed. */
export async function loadPublishedRelease(slug: string, signal?: AbortSignal): Promise<PublicRelease | null | undefined> {
  try {
    const response = await fetch(`/api/releases/${encodeURIComponent(slug)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal,
    });
    if (response.status === 404) return null;
    if (!response.ok) return undefined;
    const body = await response.json() as { release?: PublicRelease };
    return body.release ?? null;
  } catch {
    return undefined;
  }
}
