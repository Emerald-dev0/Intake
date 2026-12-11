// Privacy: IP, user agent, query string and cookies are never stored.

import express, { Router } from 'express';
import type { RateLimitStore } from '../security/rate-limit.ts';
import { requestNetworkSubject, setRateLimitHeaders } from '../security/rate-limit.ts';
import type { AnalyticsStore, SiteEventKind } from './store.ts';
import { resolveCountry } from './countries.ts';

export interface AnalyticsRouterDeps {
  store: AnalyticsStore;
  rateLimiter?: RateLimitStore;
}

const PATHS = ['/', '/pricing', '/vs', '/templates', '/guides', '/trust', '/changelog', '/waitlist'];
const KINDS: SiteEventKind[] = ['pageview', 'click'];

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  if (!clean || clean.length > max) return null;
  if (/[\x00-\x1f\x7f]/.test(clean)) return null;
  return clean;
}

/** Truncated, never rejected: analytics must never break a page. */
function tag(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/[\x00-\x1f\x7f]/g, '').slice(0, max);
}

export function referrerHost(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.hostname.toLowerCase().slice(0, 120);
  } catch {
    return '';
  }
}

export function createAnalyticsRouter(deps: AnalyticsRouterDeps): Router {
  const router = Router();

  router.post('/event', express.json({ limit: '4kb', strict: true }), (req, res, next) => {
    void (async () => {
      if (deps.rateLimiter) {
        try {
          const decision = await deps.rateLimiter.consume(
            'analytics.event.network', `network:${requestNetworkSubject(req)}`, { limit: 120, windowSeconds: 600 },
          );
          if (!decision.allowed) {
            setRateLimitHeaders(res, decision.retryAfterSeconds);
            res.status(429).json({ error: 'Too many requests. Wait briefly and try again.' });
            return;
          }
        } catch {
          res.status(503).json({ error: 'Analytics is temporarily unavailable.' });
          return;
        }
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const kind = body.kind;
      if (kind !== 'pageview' && kind !== 'click') return res.status(400).json({ error: 'Invalid analytics event.' });
      const path = text(body.path, 200);
      if (!path || !PATHS.includes(path)) return res.status(400).json({ error: 'Invalid analytics event.' });
      const label = kind === 'click' ? text(body.label, 120) : '';
      if (kind === 'click' && !label) return res.status(400).json({ error: 'Invalid analytics event.' });
      const utmSource = tag(body.utmSource, 60);
      const utmMedium = tag(body.utmMedium, 60);
      const utmCampaign = tag(body.utmCampaign, 60);
      const geo = resolveCountry({
        headers: { 'cf-ipcountry': req.headers['cf-ipcountry'], 'x-vercel-ip-country': req.headers['x-vercel-ip-country'] },
        timeZone: body.timeZone,
      });
      try {
        await deps.store.record({
          kind,
          path,
          label: label ?? '',
          referrerHost: referrerHost(body.referrer),
          utmSource,
          utmMedium,
          utmCampaign,
          country: geo.country,
          timeZone: geo.timeZone,
          countryPrecise: geo.precise,
        });
      } catch {
        // Analytics must never break the page or leak storage state.
        return res.status(202).json({ received: true });
      }
      res.set('Cache-Control', 'no-store');
      res.status(202).json({ received: true });
    })().catch(next);
  });

  return router;
}

export { PATHS as ANALYTICS_PATHS, KINDS as ANALYTICS_KINDS };
