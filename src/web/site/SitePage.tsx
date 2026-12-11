import { useEffect, type ReactNode } from 'react';
import { usePublicSession } from '../marketing/usePublicSession.ts';
import { SiteHeader } from './SiteHeader.tsx';
import { SiteFooter } from './SiteFooter.tsx';

/** Lumo's page shell for the pages the landing links to: header, a warm title band, one reading column, the shoelace footer. */
export function SitePage({ title, intro, updated, actions, wide = false, children }: {
  title: ReactNode; intro?: ReactNode; updated?: string; actions?: ReactNode; wide?: boolean; children: ReactNode;
}) {
  const authenticated = usePublicSession();
  useEffect(() => { window.scrollTo(0, 0); }, []);
  return (
    <div className="site">
      <a className="site-skip" href="#main">Skip to content</a>
      <SiteHeader authenticated={authenticated} />
      <header className="sp-hero">
        <div className="sp-hero__inner">
          <h1 className="sp-title">{title}</h1>
          {intro && <p className="sp-intro">{intro}</p>}
          {updated && <p className="sp-updated">Last updated {updated}</p>}
          {actions && <div className="sp-actions">{actions}</div>}
        </div>
      </header>
      <main id="main" tabIndex={-1} className={`sp-main${wide ? ' sp-main--wide' : ''}`}>{children}</main>
      <SiteFooter authenticated={authenticated} />
    </div>
  );
}

/** "On this page" box, as in Lumo's legal pages. */
export function SiteToc({ items }: { items: { id: string; label: string }[] }) {
  return (
    <nav className="sp-toc" aria-label="On this page">
      <p className="sp-toc__title">On this page</p>
      <ol>{items.map(item => <li key={item.id}><a href={`#${item.id}`}>{item.label}</a></li>)}</ol>
    </nav>
  );
}
