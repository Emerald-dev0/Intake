export const SHARE_MAX_LENGTH = 280;

export interface ShareCopyInput {
  title: string;
  summary: string;
  url: string;
}

export interface ShareCopy {
  text: string;
  withinLimit: boolean;
  length: number;
}

function firstSentence(value: string): string {
  const cleaned = value.replace(/\s+/g, ' ').trim();
  const match = cleaned.match(/^(.+?[.!?])(\s|$)/);
  if (match) return match[1].trim();
  return cleaned;
}

export function buildShareCopy(input: ShareCopyInput): ShareCopy {
  const title = input.title.replace(/\s+/g, ' ').trim();
  const benefit = firstSentence(input.summary);
  const url = input.url.trim();

  const parts = [title];
  if (benefit && benefit.toLowerCase() !== title.toLowerCase()) parts.push(benefit);
  parts.push(url);
  const text = parts.join('\n\n');

  return { text, withinLimit: text.length <= SHARE_MAX_LENGTH, length: text.length };
}

export function buildShareCopyWithinLimit(input: ShareCopyInput): ShareCopy {
  const copy = buildShareCopy(input);
  if (copy.withinLimit) return copy;
  const suffix = `\n\n${input.url.trim()}`;
  const title = input.title.replace(/\s+/g, ' ').trim();
  const benefit = firstSentence(input.summary);
  const budget = SHARE_MAX_LENGTH - suffix.length - title.length - 2;
  if (budget <= 0) {
    const trimmed = `${title}${suffix}`;
    return { text: trimmed, withinLimit: trimmed.length <= SHARE_MAX_LENGTH, length: trimmed.length };
  }
  const words = benefit.split(' ');
  let kept = '';
  for (const word of words) {
    const candidate = kept ? `${kept} ${word}` : word;
    if (candidate.length > budget) break;
    kept = candidate;
  }
  const trimmed = kept ? `${title}\n\n${kept}${suffix}` : `${title}${suffix}`;
  return { text: trimmed, withinLimit: trimmed.length <= SHARE_MAX_LENGTH, length: trimmed.length };
}
