import { Link } from 'react-router-dom';
import { ShoelaceFooter } from '../marketing/ShoelaceFooter.tsx';
import { CREATOR } from '../../shared/content/site.ts';
import { Wordmark, startHref } from './SiteHeader.tsx';

const COLUMNS = [
  { heading: 'Product', links: [['How it works', '/#how-it-works'], ['Pricing', '/pricing'], ['Changelog', '/changelog'], ['Developers', '/developers']] },
  { heading: 'Help', links: [['Trust and permissions', '/trust'], ['Contact', 'mailto:support@intake.calder.click'], ['GitHub', CREATOR.github]] },
  { heading: 'Legal', links: [['Privacy', '/privacy'], ['Terms', '/terms']] },
] as const;

function Cta({ authenticated }: { authenticated: boolean }) {
  return (
    <>
      <p className="site-label">Free while we launch</p>
      <h2 className="site-cta__title">Your next form is <em>one sentence</em> away.</h2>
      <p className="site-cta__line">20 credits a day. No card.</p>
      <div className="site-cta__actions">
        <Link className="site-button site-button--primary site-button--lg" to={startHref(authenticated)}>{authenticated ? 'Open Intake' : 'Start free'}</Link>
        <Link className="site-button site-button--outline site-button--lg" to="/pricing">See pricing</Link>
      </div>
    </>
  );
}

export function SiteFooter({ authenticated }: { authenticated: boolean }) {
  return (
    <ShoelaceFooter cta={<Cta authenticated={authenticated} />}>
      <div className="site-footer">
        <div className="site-footer__lead">
          <Wordmark />
          <p>Describe it. Check it. It lands in your account.</p>
        </div>
        {COLUMNS.map(column => (
          <nav key={column.heading} className="site-footer__column" aria-label={column.heading}>
            <h2>{column.heading}</h2>
            {column.links.map(([label, href]) => href.startsWith('/') && !href.includes('#')
              ? <Link key={label} to={href}>{label}</Link>
              : <a key={label} href={href}>{label}</a>)}
          </nav>
        ))}
        <div className="site-footer__bottom">
          <span>© {new Date().getFullYear()} Intake</span>
        </div>
      </div>
    </ShoelaceFooter>
  );
}
