import { Link } from 'react-router-dom';
import { HugeiconsIcon } from '@hugeicons/react';
import { Tick02Icon } from '@hugeicons/core-free-icons';
import { CREDIT_PACK_CATALOG, PLAN_CATALOG, formatUsd } from '../../shared/plans.ts';
import { startHref } from './SiteHeader.tsx';

const count = (value: number) => value.toLocaleString('en-US');
const price = (cents: number) => formatUsd(cents).replace(/\.00$/, '');
const orList = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
const free = PLAN_CATALOG.free;
const pro = PLAN_CATALOG.pro;
const proPrices = pro.prices ?? { month: 0, year: 0 };
const packs = CREDIT_PACK_CATALOG;
const cheapestPack = Math.min(...packs.map(pack => pack.priceCents));

interface Plan {
  name: string;
  live: boolean;
  amount: string;
  period: string;
  line: string;
  features: string[];
}

const PLANS: Plan[] = [
  {
    name: free.label,
    live: true,
    amount: '$0',
    period: '/ forever',
    line: 'Everything you need to make forms.',
    features: [`${free.dailyCredits} credits every day`, 'Google Forms and Typeform', 'Edit the Google Forms you own', 'No card needed'],
  },
  {
    name: pro.label,
    live: false,
    amount: price(proPrices.month),
    period: '/ month',
    line: `For busy months. Or ${price(proPrices.year)} a year.`,
    features: [`Everything in ${free.label}`, `${count(pro.monthlyCredits)} extra credits a month`, 'Response summaries and CSV export', 'Responses copied into a Google Sheet', 'Access to Intake MCP'],
  },
  {
    name: 'Credit packs',
    live: false,
    amount: `from ${price(cheapestPack)}`,
    period: '',
    line: 'Top up once, no plan.',
    features: [`${orList(packs.map(pack => count(pack.credits)))} credits`,'Never expire', 'Used after your daily credits'],
  },
];

export function SitePricing({ authenticated }: { authenticated: boolean }) {
  return (
    <section className="site-section" id="pricing" aria-labelledby="pricing-title">
      <header className="site-section__head">
        <p className="site-label">Pricing</p>
        <h2 id="pricing-title" className="site-section__title">Start free.<br />Pay only if you need more.</h2>
      </header>
      <div className="site-pricing">
        {PLANS.map(plan => (
          <article key={plan.name} className={`site-plan${plan.live ? ' is-live' : ''}`}>
            <div className="site-plan__head">
              <h3 className="site-plan__name">{plan.name}</h3>
              <span className="site-plan__pill">{plan.live ? 'Available now' : 'Coming soon'}</span>
            </div>
            <p className="site-plan__price">
              <span className="site-plan__amount">{plan.amount}</span>
              {plan.period && <span className="site-plan__period">{plan.period}</span>}
            </p>
            <p className="site-plan__line">{plan.line}</p>
            <ul className="site-plan__list">
              {plan.features.map(feature => (
                <li key={feature}>
                  <span className="site-plan__check" aria-hidden="true"><HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={2.8} /></span>
                  {feature}
                </li>
              ))}
            </ul>
            {plan.live
              ? <Link className="site-button site-button--primary site-plan__button" to={startHref(authenticated)}>{authenticated ? 'Open Intake' : 'Start free'}</Link>
              : <Link className="site-button site-button--ghost site-plan__button" to="/pricing">See full pricing</Link>}
          </article>
        ))}
      </div>
      <p className="site-pricing__note">{pro.label} and credit packs open after launch. {free.label} stays free.</p>
    </section>
  );
}
