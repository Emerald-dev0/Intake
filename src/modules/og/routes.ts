import { Router } from 'express';
import type { Request, Response } from 'express';
import { renderChangelogCard, renderChangelogIndexCard, type CardRelease } from './changelog-card.ts';

// A card must never break a link preview: when the database is down, send the general card, cached briefly.

export interface ChangelogCardDeps {
  listPublished: () => Promise<CardRelease[]>;
}

export function createChangelogCardRouter(deps: ChangelogCardDeps): Router {
  const router = Router();

  router.get('/api/og/changelog/:slug', async (req: Request, res: Response) => {
    const slug = String(req.params.slug ?? '').slice(0, 80);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      res.status(404).json({ error: 'not_found', message: 'No such release.' });
      return;
    }

    let release: CardRelease | undefined;
    try {
      const releases = await deps.listPublished();
      release = releases.find(entry => entry.slug === slug);
    } catch {
      send(res, renderChangelogIndexCard([]), SHORT_CACHE);
      return;
    }

    if (!release) {
      res.status(404).json({ error: 'not_found', message: 'No such release.' });
      return;
    }

    send(res, renderChangelogCard(release));
  });

  router.get('/api/og/changelog', async (_req: Request, res: Response) => {
    try {
      send(res, renderChangelogIndexCard(await deps.listPublished()));
    } catch {
      send(res, renderChangelogIndexCard([]), SHORT_CACHE);
    }
  });

  return router;
}

const LONG_CACHE = 'public, max-age=86400, stale-while-revalidate=604800';
const SHORT_CACHE = 'public, max-age=60';

function send(res: Response, png: Buffer, cacheControl = LONG_CACHE): void {
  res.type('png');
  res.set('Cache-Control', cacheControl);
  res.set('Content-Length', String(png.length));
  res.send(png);
}
