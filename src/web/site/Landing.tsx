import { usePublicSession } from '../marketing/usePublicSession.ts';
import { useSiteAnalytics } from '../lib/analytics.ts';
import { SiteHeader } from './SiteHeader.tsx';
import { SiteHero } from './SiteHero.tsx';
import { SiteFooter } from './SiteFooter.tsx';
import { SiteFaq } from './SiteFaq.tsx';
import { SitePricing } from './SitePricing.tsx';
import { SiteHowItWorks } from './SiteHowItWorks.tsx';
import { SiteFeatures } from './SiteFeatures.tsx';
import { SiteProblem } from './SiteProblem.tsx';

export default function Landing() {
  const authenticated = usePublicSession();
  useSiteAnalytics('/');

  return (
    <div className="site">
      <a className="site-skip" href="#main">Skip to content</a>
      <SiteHeader authenticated={authenticated} />
      <main id="main" tabIndex={-1}>
        <SiteHero authenticated={authenticated} />
        <SiteProblem />
        <SiteHowItWorks />
        <SiteFeatures />
        <SitePricing authenticated={authenticated} />
        <SiteFaq />
      </main>
      <SiteFooter authenticated={authenticated} />
    </div>
  );
}
