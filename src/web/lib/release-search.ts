import type { PublicRelease, ReleaseCategory } from '../../shared/releases.ts';

export type ReleaseCategoryFilter = ReleaseCategory | 'all';

export function releaseSearchText(release: PublicRelease): string {
  return [
    release.title,
    release.summary,
    release.audience ?? '',
    release.slug.replace(/-/g, ' '),
    ...(release.highlights ?? []),
    release.body,
  ]
    .join('\n')
    .toLowerCase();
}

const TOKEN = /[a-z0-9]+/g;

function tokens(text: string): string[] {
  return text.toLowerCase().match(TOKEN) ?? [];
}

function matchesWords(haystack: string[], words: string[]): boolean {
  return words.every(word => haystack.some(token => token.startsWith(word)));
}

export function filterReleases(releases: PublicRelease[], text: string, category: ReleaseCategoryFilter = 'all'): PublicRelease[] {
  const words = tokens(text);
  return releases.filter(release => {
    if (category !== 'all' && !(release.categories ?? []).includes(category)) return false;
    if (!words.length) return true;
    return matchesWords(tokens(releaseSearchText(release)), words);
  });
}

export function groupReleasesByDate(releases: PublicRelease[]): { date: string; releases: PublicRelease[] }[] {
  const groups = new Map<string, PublicRelease[]>();
  for (const release of releases) {
    const date = release.releaseDate ?? 'undated';
    const group = groups.get(date);
    if (group) group.push(release);
    else groups.set(date, [release]);
  }
  return [...groups.entries()]
    .sort(([first], [second]) => second.localeCompare(first))
    .map(([date, entries]) => ({ date, releases: entries }));
}
