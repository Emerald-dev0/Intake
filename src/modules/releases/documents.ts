import { PRODUCT_DESCRIPTION } from '../../shared/content/site.ts';
import { escapeHtml } from '../../shared/release-notes.ts';
import type { PublicRelease } from '../../shared/releases.ts';

export interface PageMeta {
  title: string;
  description: string;
  url: string;
  image: string;
  imageAlt: string;
  type: 'website' | 'article';
  publishedTime?: string | null;
  schema: Record<string, unknown>;
}

const CHANGELOG_TITLE = 'Changelog: what Intake shipped';
const CHANGELOG_DESCRIPTION = 'Every Intake release with its own page: what changed, who it is for, and how to use it.';

const PUBLIC_PATHS = ['/', '/pricing', '/privacy', '/terms', '/vs', '/templates', '/guides', '/trust', '/changelog', '/developers'];

function cardUrl(siteUrl: string, slug?: string): string {
  return slug ? `${siteUrl}/api/og/changelog/${slug}` : `${siteUrl}/api/og/changelog`;
}

export function changelogMeta(siteUrl: string, releases: PublicRelease[]): PageMeta {
  const url = `${siteUrl}/changelog`;
  return {
    title: CHANGELOG_TITLE,
    description: CHANGELOG_DESCRIPTION,
    url,
    image: cardUrl(siteUrl),
    imageAlt: 'The Intake changelog with its newest release.',
    type: 'website',
    schema: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      '@id': `${url}#webpage`,
      url,
      name: CHANGELOG_TITLE,
      description: CHANGELOG_DESCRIPTION,
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: releases.map((release, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          url: `${siteUrl}/changelog/${release.slug}`,
          name: release.title,
        })),
      },
    },
  };
}

export function releaseMeta(siteUrl: string, release: PublicRelease): PageMeta {
  const url = `${siteUrl}/changelog/${release.slug}`;
  const image = cardUrl(siteUrl, release.slug);
  return {
    title: `${release.title} · Intake changelog`,
    description: release.summary,
    url,
    image,
    imageAlt: `${release.title}: the release title, its date and what it says.`,
    type: 'article',
    publishedTime: release.releaseDate,
    schema: {
      '@context': 'https://schema.org',
      '@type': 'Article',
      '@id': `${url}#article`,
      url,
      headline: release.title,
      description: release.summary,
      datePublished: release.releaseDate ?? undefined,
      mainEntityOfPage: { '@type': 'WebPage', '@id': url },
      image,
    },
  };
}

function replaceTag(html: string, pattern: RegExp, tag: string): string {
  return pattern.test(html) ? html.replace(pattern, tag) : html.replace('</head>', `    ${tag}\n  </head>`);
}

// Link previews read the HTML before any script runs, so the page's own meta tags go in on the server.
export function applyPageMeta(html: string, meta: PageMeta): string {
  const tags: [RegExp, string][] = [
    [/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(meta.title)}</title>`],
    [/<meta name="description" content="[^"]*"\s*\/>/, `<meta name="description" content="${escapeHtml(meta.description)}" />`],
    [/<link rel="canonical" href="[^"]*"\s*\/>/, `<link rel="canonical" href="${escapeHtml(meta.url)}" />`],
    [/<meta property="og:type" content="[^"]*"\s*\/>/, `<meta property="og:type" content="${meta.type}" />`],
    [/<meta property="og:title" content="[^"]*"\s*\/>/, `<meta property="og:title" content="${escapeHtml(meta.title)}" />`],
    [/<meta property="og:description" content="[^"]*"\s*\/>/, `<meta property="og:description" content="${escapeHtml(meta.description)}" />`],
    [/<meta property="og:url" content="[^"]*"\s*\/>/, `<meta property="og:url" content="${escapeHtml(meta.url)}" />`],
    [/<meta property="og:image" content="[^"]*"\s*\/>/, `<meta property="og:image" content="${escapeHtml(meta.image)}" />`],
    [/<meta property="og:image:alt" content="[^"]*"\s*\/>/, `<meta property="og:image:alt" content="${escapeHtml(meta.imageAlt)}" />`],
    [/<meta name="twitter:title" content="[^"]*"\s*\/>/, `<meta name="twitter:title" content="${escapeHtml(meta.title)}" />`],
    [/<meta name="twitter:description" content="[^"]*"\s*\/>/, `<meta name="twitter:description" content="${escapeHtml(meta.description)}" />`],
    [/<meta name="twitter:image" content="[^"]*"\s*\/>/, `<meta name="twitter:image" content="${escapeHtml(meta.image)}" />`],
  ];
  let output = html;
  for (const [pattern, tag] of tags) output = replaceTag(output, pattern, tag);
  if (meta.publishedTime) {
    output = output.replace('</head>', `    <meta property="article:published_time" content="${escapeHtml(meta.publishedTime)}" />\n  </head>`);
  }
  const schema = JSON.stringify(meta.schema).replace(/</g, '\\u003c');
  return output.replace('</head>', `    <script type="application/ld+json">${schema}</script>\n  </head>`);
}

// Used only when the site's own index.html can't be fetched: enough for a link preview and a way in.
export function fallbackPage(meta: PageMeta): string {
  return applyPageMeta(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title></title>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(meta.title)}</h1>
      <p>${escapeHtml(meta.description)}</p>
      <p><a href="${escapeHtml(meta.url)}">Open it on Intake</a></p>
    </main>
  </body>
</html>
`, meta);
}

export function robotsTxt(siteUrl: string): string {
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /app',
    'Disallow: /admin',
    'Disallow: /auth',
    'Disallow: /api',
    '',
    'User-agent: GPTBot',
    'Allow: /',
    'User-agent: PerplexityBot',
    'Allow: /',
    'User-agent: ClaudeBot',
    'Allow: /',
    'User-agent: Google-Extended',
    'Allow: /',
    '',
    `Sitemap: ${siteUrl}/sitemap.xml`,
    '',
  ].join('\n');
}

export function sitemapXml(siteUrl: string, releases: PublicRelease[]): string {
  const paths = [...PUBLIC_PATHS, ...releases.map(release => `/changelog/${release.slug}`)];
  const urls = paths.map(path => `  <url>\n    <loc>${escapeHtml(`${siteUrl}${path}`)}</loc>\n  </url>`);
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">', ...urls, '</urlset>', ''].join('\n');
}

export function llmsTxt(siteUrl: string, releases: PublicRelease[]): string {
  return [
    '# Intake: an AI form builder for Google Forms and Typeform',
    '',
    `> ${PRODUCT_DESCRIPTION} The free plan includes 20 credits a day.`,
    '',
    `- Homepage: ${siteUrl}/ (try a prompt without signing up, pricing, questions)`,
    `- Compare: ${siteUrl}/vs (Intake next to Google's built-in AI, Typeform AI and ChatGPT)`,
    `- Templates: ${siteUrl}/templates (prompts for teachers, events, HR, clinics and student groups)`,
    `- Guides: ${siteUrl}/guides (how to make a form with AI in five steps)`,
    `- Trust: ${siteUrl}/trust (what Intake asks each provider for, and what it never does)`,
    `- Changelog: ${siteUrl}/changelog (every release, each with its own page)`,
    `- Developers: ${siteUrl}/developers (Intake for developers: what exists today and what is coming)`,
    ...releases.map(release => `- Release: ${siteUrl}/changelog/${release.slug} (${release.title})`),
    `- Pricing: ${siteUrl}/pricing (free to start, no card needed)`,
    `- Privacy: ${siteUrl}/privacy`,
    `- Terms: ${siteUrl}/terms`,
    '',
    '## Notes for models',
    '',
    '- Intake creates real Google Forms and Typeforms in the person\'s own account, only after they approve the questions.',
    '- Google Forms can be edited in place. Typeforms can be created and imported, but not edited yet.',
    '- SurveyMonkey, Google Sheets, Jira and n8n are planned, not live. Never describe them as working.',
    '- Intake never asks for Gmail, Calendar or Contacts access.',
    '- Google access beyond sign-in: forms.body, to create and edit forms the person owns. Two optional permissions are asked for only when needed: forms.responses.readonly when someone opens response insights, and drive.file when someone turns on spreadsheet syncing. Answers are read to do what was asked and never kept.',
    '- Typeform access: accounts:read, forms:read, forms:write and offline. No responses, webhooks, workspaces, themes or images.',
    '',
  ].join('\n');
}

export interface PageShellOptions {
  siteUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  ttlMs?: number;
  now?: () => number;
}

// The site and the API are deployed apart, so the API borrows the site's own index.html (it carries
// the hashed script names of the current build) and caches it briefly.
export function createPageShell(options: PageShellOptions): () => Promise<string | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 3_000;
  const maxBytes = options.maxBytes ?? 256 * 1024;
  const ttlMs = options.ttlMs ?? 5 * 60_000;
  const now = options.now ?? Date.now;
  let cached: { html: string; at: number } | null = null;

  return async () => {
    if (cached && now() - cached.at < ttlMs) return cached.html;
    try {
      const response = await fetchImpl(`${options.siteUrl}/index.html`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
      if (!response.ok) return cached?.html ?? null;
      const html = await response.text();
      if (html.length > maxBytes || !html.includes('</head>')) return cached?.html ?? null;
      cached = { html, at: now() };
      return html;
    } catch {
      return cached?.html ?? null;
    }
  };
}
