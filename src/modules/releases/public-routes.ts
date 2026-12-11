// Unpublished releases answer 404, not 403, so a slug cannot be probed.

import { Router, type Request, type Response } from 'express';
import type { RateLimitStore } from '../security/rate-limit.ts';
import { requestNetworkSubject, setRateLimitHeaders } from '../security/rate-limit.ts';
import type { ReleaseStore } from './contracts.ts';
import { applyPageMeta, changelogMeta, fallbackPage, llmsTxt, releaseMeta, robotsTxt, sitemapXml, type PageMeta } from './documents.ts';

const MAX_BODY_BYTES = 16 * 1024;
const READ_LIMIT = { limit: 120, windowSeconds: 60 };

export interface PublicReleaseRouterDeps {
  store: ReleaseStore;
  /** A limiter that cannot answer fails closed. */
  rateLimiter?: RateLimitStore;
  siteUrl: string;
  pageShell: () => Promise<string | null>;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function createPublicReleaseRouter(deps: PublicReleaseRouterDeps): Router {
  const router = Router();

  async function allow(req: Request, res: Response): Promise<boolean> {
    if (!deps.rateLimiter) return true;
    try {
      const decision = await deps.rateLimiter.consume('releases.public', `network:${requestNetworkSubject(req)}`, READ_LIMIT);
      if (decision.allowed) return true;
      setRateLimitHeaders(res, decision.retryAfterSeconds);
      res.status(429).json({ error: 'Too many requests. Wait briefly and try again.' });
      return false;
    } catch {
      res.status(503).json({ error: 'releases_unavailable', message: 'The changelog is temporarily unavailable.' });
      return false;
    }
  }

  router.get('/api/releases', async (req: Request, res: Response) => {
    if (!await allow(req, res)) return;
    try {
      const result = await deps.store.listPublished({ limit: 200, offset: 0 });
      res.json({ releases: result.items, total: result.total });
    } catch {
      res.status(503).json({ error: 'releases_unavailable', message: 'The changelog is temporarily unavailable.' });
    }
  });

  router.get('/api/releases/:slug', async (req: Request, res: Response) => {
    if (!await allow(req, res)) return;
    const slug = String(req.params.slug ?? '').slice(0, 80);
    if (!SLUG.test(slug)) {
      return res.status(404).json({ error: 'not_found', message: 'No such release.' });
    }
    try {
      const release = await deps.store.getPublishedBySlug(slug);
      if (!release) return res.status(404).json({ error: 'not_found', message: 'No such release.' });
      res.json({ release });
    } catch {
      res.status(503).json({ error: 'releases_unavailable', message: 'The changelog is temporarily unavailable.' });
    }
  });

  async function sendPage(res: Response, meta: PageMeta, status = 200): Promise<void> {
    const shell = await deps.pageShell();
    res.status(status).type('html').set('Cache-Control', 'public, max-age=300');
    res.send(shell ? applyPageMeta(shell, meta) : fallbackPage(meta));
  }

  async function published() {
    return (await deps.store.listPublished({ limit: 200, offset: 0 })).items;
  }

  router.get('/api/pages/changelog', async (req: Request, res: Response) => {
    if (!await allow(req, res)) return;
    try {
      await sendPage(res, changelogMeta(deps.siteUrl, await published()));
    } catch {
      await sendPage(res, changelogMeta(deps.siteUrl, []));
    }
  });

  router.get('/api/pages/changelog/:slug', async (req: Request, res: Response) => {
    if (!await allow(req, res)) return;
    const slug = String(req.params.slug ?? '').slice(0, 80);
    try {
      const release = SLUG.test(slug) ? await deps.store.getPublishedBySlug(slug) : null;
      if (release) return await sendPage(res, releaseMeta(deps.siteUrl, release));
      await sendPage(res, changelogMeta(deps.siteUrl, []), 404);
    } catch {
      await sendPage(res, changelogMeta(deps.siteUrl, []));
    }
  });

  router.get('/api/site/robots.txt', (_req: Request, res: Response) => {
    res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(robotsTxt(deps.siteUrl));
  });

  router.get('/api/site/sitemap.xml', async (req: Request, res: Response) => {
    if (!await allow(req, res)) return;
    try {
      res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(sitemapXml(deps.siteUrl, await published()));
    } catch {
      res.status(503).type('text/plain').send('The sitemap is not available right now. Try again in a moment.');
    }
  });

  router.get('/api/site/llms.txt', async (req: Request, res: Response) => {
    if (!await allow(req, res)) return;
    try {
      res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(llmsTxt(deps.siteUrl, await published()));
    } catch {
      res.status(503).type('text/plain').send('This page is not available right now. Try again in a moment.');
    }
  });

  return router;
}

export const RELEASE_BODY_LIMIT = MAX_BODY_BYTES;
