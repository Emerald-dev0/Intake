import { useState } from 'react';
import { Link } from 'react-router-dom';
import { HugeiconsIcon } from '@hugeicons/react';
import { Tick02Icon } from '@hugeicons/core-free-icons';
import { SitePage } from '../../site/SitePage.tsx';
import { usePublicSession } from '../../marketing/usePublicSession.ts';
import { PRICING_DESCRIPTION, PRICING_TITLE, pricingFaqEntries } from '../../../shared/content/pricing.ts';
import { usePageMeta } from '../../marketing/usePageMeta.ts';
import { PLAN_CATALOG, formatUsd } from '../../../shared/plans.ts';
import { comparePlanPrices, useBillingPlans } from '../../lib/useBillingPlans.ts';
import { useSiteAnalytics } from '../../lib/analytics.ts';

type BillingCadence = 'month' | 'year';

export function PricingPage() {
  const authenticated = usePublicSession();
  useSiteAnalytics('/pricing');
  usePageMeta({ title: PRICING_TITLE, description: PRICING_DESCRIPTION, path: '/pricing' });
  const plans = useBillingPlans();
  const [cadence, setCadence] = useState<BillingCadence>(() =>
    new URLSearchParams(window.location.search).get('billing') === 'annual' ? 'year' : 'month',
  );
  const comparison = comparePlanPrices(plans.proMonthlyCents, plans.proAnnualCents);
  const amount = cadence === 'month' ? comparison.monthlyCents : comparison.annualCents;
  const freeFeatures = [
    `${plans.freeDailyCredits} credits refreshed each day at 00:00 UTC`,
    'Create Google Forms or Typeforms from a description',
    'Check and change every question before it is created',
    'Make changes to forms you already have',
    'A private library of everything you make',
  ];
  const proFeatures = [
    `${plans.proDailyCredits} daily credits, plus ${plans.proMonthlyCredits} monthly credits`,
    'Everything on Free, unchanged',
    'Daily credits are used first, then the monthly reserve',
    'Monthly credits refresh each period and do not roll over',
  ];
  const faqs = pricingFaqEntries({
    freeDailyCredits: plans.freeDailyCredits,
    proDailyCredits: plans.proDailyCredits,
    proMonthlyCredits: plans.proMonthlyCredits,
    monthlyCents: comparison.monthlyCents,
    annualCents: comparison.annualCents,
  });

  const Check = () => <span className="site-plan__check" aria-hidden="true"><HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={2.8} /></span>;

  return (
    <SitePage
      wide
      title="Free while we launch"
      intro={`Everyone gets ${plans.freeDailyCredits} credits a day, refreshed at 00:00 UTC. Pro and credit packs open later, and everything you make comes with you.`}
    >
      <div className="spp-cadence-wrap">
        <div className="pricing-cadence spp-cadence" role="group" aria-label="Choose how to display Pro pricing">
          <button type="button" aria-pressed={cadence === 'month'} className={cadence === 'month' ? 'selected' : ''} onClick={() => setCadence('month')}>Monthly</button>
          <button type="button" aria-pressed={cadence === 'year'} className={cadence === 'year' ? 'selected' : ''} onClick={() => setCadence('year')}>Annual</button>
        </div>
        <span className="spp-savings" aria-live="polite">{cadence === 'year' ? `Save ${comparison.annualSavingsPercent}%, ${formatUsd(comparison.annualSavingsCents)} a year` : 'Switch to annual to compare'}</span>
      </div>

      <section className="spp-plans" aria-label="Intake plans">
        <article className="site-plan is-live pricing-plan-card" aria-labelledby="free-plan-title">
          <div className="site-plan__head">
            <h2 id="free-plan-title" className="site-plan__name">{PLAN_CATALOG.free.label}</h2>
            <span className="site-plan__pill">Available now</span>
          </div>
          <p className="site-plan__price pricing-amount"><span className="site-plan__amount">$0</span><span className="site-plan__period">forever</span></p>
          <p className="site-plan__line">Everything you need to build forms from a sentence. No card needed.</p>
          <ul className="site-plan__list">{freeFeatures.map(feature => <li key={feature}><Check />{feature}</li>)}</ul>
          <Link className="site-button site-button--primary site-plan__button pricing-plan-action" to={authenticated ? '/app' : '/auth/sign-up'}>{authenticated ? 'Open Intake' : 'Start free'}</Link>
        </article>

        <article className="site-plan pricing-plan-card is-pro" aria-labelledby="pro-plan-title">
          <div className="site-plan__head">
            <h2 id="pro-plan-title" className="site-plan__name">{PLAN_CATALOG.pro.label}</h2>
            <span className="site-plan__pill">Coming soon</span>
          </div>
          {plans.paidBillingEnabled ? (
            <p className="site-plan__price pricing-amount" aria-live="polite" aria-atomic="true"><span className="site-plan__amount">{formatUsd(amount)}</span><span className="site-plan__period">/{cadence === 'month' ? 'month' : 'year'}</span></p>
          ) : (
            <p className="site-plan__price pricing-amount" aria-live="polite" aria-atomic="true"><span className="site-plan__amount">{formatUsd(amount)}</span><span className="site-plan__period">/{cadence === 'month' ? 'month' : 'year'} at launch</span></p>
          )}
          <p className="site-plan__line">
            {cadence === 'year'
              ? `${formatUsd(comparison.monthlyEquivalentCents)} a month, billed yearly.`
              : 'A bigger monthly credit reserve for the months you build a lot.'}
          </p>
          <ul className="site-plan__list">{proFeatures.map(feature => <li key={feature}><Check />{feature}</li>)}</ul>
        </article>
      </section>

      <section className="spp-block" aria-labelledby="packs-title">
        <h2 id="packs-title" className="spp-h2">Credit packs</h2>
        <p className="spp-sub">Not on sale yet. The daily credits carry you until they open, and bought credits never expire.</p>
        <div className="spp-packs">
          {plans.packs.map(pack => (
            <article key={pack.id} className="spp-pack" aria-labelledby={`pack-${pack.id}`}>
              <h3 id={`pack-${pack.id}`}>{pack.label}</h3>
              <p className="spp-pack__credits">{pack.credits} credits</p>
              <p className="spp-pack__price">{formatUsd(pack.priceCents)}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="spp-block spp-narrow sp-prose" aria-labelledby="pricing-limits-title">
        <h2 id="pricing-limits-title">Credits and limits</h2>
        <ul>
          <li><strong>You see the cost first.</strong> Intake works out what a request costs before anything is applied, and your balance and reset times are always visible in the workspace.</li>
          <li><strong>Unused credits do not roll over.</strong> Daily credits refresh at 00:00 UTC. When Pro opens, its monthly credits refresh at the reset shown in your account.</li>
          <li><strong>Bought credits never expire.</strong> When packs open, they are used after daily and subscription credits.</li>
          <li><strong>Same limits on both plans.</strong> Google's and Typeform's own limits apply the same way on Free and Pro.</li>
          <li><strong>Review before apply.</strong> Creating a form in Google Forms or Typeform, or editing a Google Form, waits for your confirmation.</li>
        </ul>
      </section>

      <section className="spp-block spp-narrow" id="faq" aria-labelledby="pricing-faq-title">
        <h2 id="pricing-faq-title" className="spp-h2">Questions</h2>
        <div className="spp-faq">{faqs.map(({ question, answer }) => (
          <details key={question} className="spp-faq__item"><summary>{question}</summary><p>{answer}</p></details>
        ))}</div>
      </section>
    </SitePage>
  );
}
