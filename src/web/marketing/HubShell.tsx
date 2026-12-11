import { useEffect, type ReactNode } from 'react';
import { SiteHeader } from '../site/SiteHeader.tsx';
import { SiteFooter } from '../site/SiteFooter.tsx';
import { usePageMeta, webPageSchema } from './usePageMeta.ts';
import { usePublicSession } from './usePublicSession.ts';
import { useSiteAnalytics } from '../lib/analytics.ts';
import type { AnalyticsPath } from '../lib/analytics.ts';

export function HubShell({ path, title, description, eyebrow, heading, lede, children, analyticsPath, article, schema, image, cta }: {
  path: string;
  title: string;
  description: string;
  eyebrow: string;
  heading: ReactNode;
  lede: string;
  children: ReactNode;
  analyticsPath?: AnalyticsPath;
  article?: { publishedTime: string | null; modifiedTime?: string | null };
  schema?: Record<string, unknown>;
  image?: string | null;
  cta?: ReactNode;
}) {
  const authenticated = usePublicSession();
  useEffect(() => { window.scrollTo(0, 0); }, [path]);
  if (analyticsPath) useSiteAnalytics(analyticsPath);
  usePageMeta({
    title,
    description,
    path,
    schema: schema ?? webPageSchema(path, title, description),
    article,
    image,
  });
  return (
    <div className="site">
      <a className="site-skip" href="#main-content">Skip to content</a>
      <SiteHeader authenticated={authenticated} />
      <header className="sp-hero">
        <div className="sp-hero__inner">
          <h1 id="mk-hub-title" className="sp-title">{heading}</h1>
          <p className="sp-intro">{lede}</p>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="marketing-page mk-on-site" aria-label={eyebrow.toLowerCase()}>
        {children}
        {cta}
      </main>
      <SiteFooter authenticated={authenticated} />
    </div>
  );
}
