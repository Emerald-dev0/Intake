import { useState } from 'react';
import { Link } from 'react-router-dom';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Archive02Icon, CheckmarkBadge01Icon, CodeIcon, SpamIcon, DashboardSquare01Icon, Database01Icon, PaintBoardIcon, Tick02Icon,
} from '@hugeicons/core-free-icons';
import { SitePage } from '../site/SitePage.tsx';
import { usePageMeta } from './usePageMeta.ts';
import { usePublicSession } from './usePublicSession.ts';
import { useSiteAnalytics } from '../lib/analytics.ts';
import { SITE_URL } from '../../shared/content/site.ts';

type CapabilityStatus = 'shipping' | 'building' | 'not-promised';

interface Capability {
  name: string;
  status: CapabilityStatus;
  detail: string;
}

const STATUS_LABEL: Record<CapabilityStatus, string> = {
  shipping: 'Shipping',
  building: 'Building',
  'not-promised': 'Not promised',
};

const CAPABILITIES: Capability[] = [
  {
    name: 'Projects, forms and versions',
    status: 'shipping',
    detail: 'A project holds forms; a form holds versions. Editing a published form never rewrites the form your respondents already answered.',
  },
  {
    name: 'A hosted form page and an embed snippet',
    status: 'shipping',
    detail: 'Every published form gets a stable URL and a snippet you paste into your page. The form renders on its own, so it does not inherit anything from your CSS by accident.',
  },
  {
    name: 'Describe the form in a sentence',
    status: 'shipping',
    detail: 'The same AI that writes provider forms can write the questions of a form Intake hosts: you write a sentence, it drafts the questions, and you read and edit them before anything is published. It uses the same 20 daily credits (a small form costs two), and a failed request costs nothing.',
  },
  {
    name: 'The field types developers actually use',
    status: 'shipping',
    detail: 'Short and long text, email, number, dropdown, single and multiple choice, checkbox and date, with required flags, descriptions and sensible validation.',
  },
  {
    name: 'Submissions validated on the server',
    status: 'shipping',
    detail: 'Values are checked against the published version of the form, payloads are size-limited, requests are rate-limited, and a retry does not create a second response. The answers are stored; reading them comes with the inbox.',
  },
  {
    name: 'A response inbox with search, filters and CSV export',
    status: 'shipping',
    detail: 'Read responses without building an admin panel. The count comes from the database, not from a model, and the export has the same columns as the table.',
  },
  {
    name: 'Pause, close, reopen, archive and delete without a redeploy',
    status: 'shipping',
    detail: 'The public endpoint enforces the state of the form, so you can stop collecting answers from the console and leave your site untouched. A form that is still live has to be closed before it can be deleted, and deleting one asks you to type its address first.',
  },
  {
    name: 'AI summaries on the credits you already have',
    status: 'shipping',
    detail: 'Summarising a set of responses uses the same 20 daily credits as the rest of Intake, at three credits a summary. There is no second wallet and no separate currency, and the cost is shown before you run it.',
  },
  {
    name: 'Per-project usage you can look at',
    status: 'shipping',
    detail: 'Accepted submissions, rejected requests and payload sizes, per project and per period, so the cost of the workload is a number you can read.',
  },
  {
    name: 'Answer notices on your terms',
    status: 'shipping',
    detail: 'Ask to be emailed when a project has new answers: every N answers, or a daily digest. It is off until you turn it on, and it only ever goes to you.',
  },
  {
    name: 'A paid tier for developers',
    status: 'building',
    detail: 'The billing path is built (checkout, verified webhooks and the whole subscription lifecycle), but it is switched off. Nothing is charged today and no price is promised; if it opens, this page and the changelog will say so first.',
  },
  {
    name: 'Webhooks to your own backend',
    status: 'not-promised',
    detail: 'Signed delivery, retries and a delivery log do not exist. Nothing on this page should be read as a promise of a webhook endpoint, and there is no date to plan around.',
  },
  {
    name: 'A JavaScript SDK and API keys',
    status: 'not-promised',
    detail: 'The plain embed is the interface. An SDK would follow it, not replace it, and there is no API key to issue today.',
  },
];

const FAQ: Array<{ question: string; answer: string }> = [
  {
    question: 'Does this replace my backend?',
    answer: 'No. Intake collects and stores the responses; your application still does whatever it does with them. Today that means reading them in the response inbox and exporting them as CSV. A webhook to your own backend is planned and is not available yet.',
  },
  {
    question: 'Will the embedded form look like my website?',
    answer: 'You set the colours, the background, the text colour, the border, the typeface and the corner radius as tokens on the form, and the embed uses them. What a cross-origin iframe cannot do is read your page’s CSS: an iframe pointing at intake.example cannot inherit your stylesheet, your fonts or your variables. That is a browser rule, not a setting, which is why the tokens exist.',
  },
  {
    question: 'What happens to a form I want to stop collecting from?',
    answer: 'You pause or close it in the console. The public endpoint enforces the state, so the form stops accepting submissions the moment you say so: no deployment, no change to your code.',
  },
  {
    question: 'Do you have an uptime guarantee?',
    answer: 'No. We are a small product and we would rather say so than print a number we cannot hold. What we do publish is the changelog, and what is in it is what actually shipped.',
  },
  {
    question: 'Can the AI write the form for me?',
    answer: 'Yes. In the developer console, “Describe it” takes one sentence and returns a draft form with the questions written for you: the labels, the types, the required flags and the choices. You read them, change what you want, and publish when they are right. It is the same AI and the same credits as the rest of Intake, a small form costs two credits, a clarifying question is free, and nothing is published until you say so.',
  },
  {
    question: 'How are the AI summaries billed?',
    answer: 'With Intake’s own credits: 20 a day on the Free plan, refreshed at 00:00 UTC, and a Pro reserve on top. A summary that fails does not cost anything, and the cost is shown before you run it.',
  },
  {
    question: 'Is there a paid plan for the developer side?',
    answer: 'Not yet. The billing path is built and tested (checkout, verified webhooks, the whole subscription lifecycle), but it is switched off, so every developer is on the same Free plan with 20 credits a day and nothing is charged today. If it ever opens, this page and the changelog will say so first, and no price is promised here before that.',
  },
  {
    question: 'Is this the same Intake I already use for Google Forms?',
    answer: 'Same product, same account, same credits: just a second capability. Intake still creates and edits forms in the Google Forms and Typeform accounts you connect. Intake for Developers is the hosted side: forms that live in Intake and are embedded in your own product.',
  },
];

const COSTS = [
  { icon: PaintBoardIcon, title: 'A renderer', detail: 'Every field, state and error, on every screen size.' },
  { icon: CheckmarkBadge01Icon, title: 'Server validation', detail: 'The client is a convenience. The server has to agree.' },
  { icon: Database01Icon, title: 'Storage and deletion', detail: 'Who sent what, and how they ask for it to be removed.' },
  { icon: SpamIcon, title: 'Spam control', detail: 'Rate limits, honeypots and retries that do not double up.' },
  { icon: DashboardSquare01Icon, title: 'An inbox and exports', detail: 'Search, filters, CSV and counts that are right.' },
  { icon: Archive02Icon, title: 'A lifecycle', detail: 'Pause or close a form without a deploy.' },
];

const EMBED_POINTS = [
  'The address stays the same for the life of the form.',
  'Colours, type and corner radius are settings on the form. An iframe cannot read your CSS.',
  'Loading, closed, missing and offline each get their own screen, never an empty box.',
];

const TITLE = 'Intake for Developers · embed a form without building a form system';
const DESCRIPTION = 'What developers stop building when a form is hosted by Intake: the renderer, the validation, the storage, the spam control, the exports. What exists today, what is being built, and what is not promised.';

function StatusChip({ status }: { status: CapabilityStatus }) {
  return <span className={`mk-dev__status mk-dev__status--${status} dv-status dv-status--${status}`}>{STATUS_LABEL[status]}</span>;
}

function DeveloperFaq() {
  const [open, setOpen] = useState<string | null>(FAQ[0]?.question ?? null);
  return (
    <div className="dv-faq">
      {FAQ.map((item, index) => {
        const expanded = open === item.question;
        const id = `dev-faq-${index}`;
        return (
          <article className={`mk-faq-item dv-faq__item${expanded ? ' is-open' : ''}`} key={item.question}>
            <h3>
              <button
                type="button"
                id={`${id}-button`}
                aria-expanded={expanded}
                aria-controls={`${id}-panel`}
                onClick={() => setOpen(expanded ? null : item.question)}
              >
                <span>{item.question}</span>
                <span className="dv-faq__icon" aria-hidden="true">{expanded ? '\u2212' : '+'}</span>
              </button>
            </h3>
            <div className="dv-faq__panel" id={`${id}-panel`} role="region" aria-labelledby={`${id}-button`} hidden={!expanded}>
              <p>{item.answer}</p>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function faqSchema(): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${SITE_URL}/developers#faq`,
    mainEntity: FAQ.map(item => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
}

const GROUPS: Array<{ status: CapabilityStatus; title: string; note: string }> = [
  { status: 'shipping', title: 'Works today', note: 'Live in the developer console now.' },
  { status: 'building', title: 'Being built', note: 'Watch the changelog.' },
  { status: 'not-promised', title: 'Not promised', note: 'Do not plan around these.' },
];

export function DevelopersPage() {
  const authenticated = usePublicSession();
  useSiteAnalytics('/developers');
  usePageMeta({ title: TITLE, description: DESCRIPTION, path: '/developers', schema: faqSchema() });
  const start = authenticated
    ? <Link className="site-button site-button--primary" to="/app/developers">Open the workspace</Link>
    : <Link className="site-button site-button--primary" to="/auth/sign-up">Sign up free</Link>;
  const host = SITE_URL.replace(/^https?:\/\//, '');

  return (
    <SitePage
      wide
      title={<>Forms for your own product</>}
      intro="Build a form in Intake and embed it in your app. The renderer, storage, spam control and inbox are already done."
      actions={<>{start}<Link className="site-button site-button--ghost" to="/changelog">See what shipped</Link></>}
    >
      <section className="dv-section" aria-labelledby="dev-cost">
        <h2 id="dev-cost" className="spp-h2">What you stop building</h2>
        <p className="spp-sub">The markup is the easy part. These arrive the first time a real person submits.</p>
        <ul className="dv-costs">
          {COSTS.map(cost => (
            <li key={cost.title}>
              <span className="dv-costs__icon" aria-hidden="true"><HugeiconsIcon icon={cost.icon} size={20} strokeWidth={1.8} /></span>
              <strong>{cost.title}</strong>
              <span>{cost.detail}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="dv-section dv-embed" aria-labelledby="dev-embed">
        <div className="dv-embed__copy">
          <h2 id="dev-embed" className="dv-h2">One URL, one snippet</h2>
          <p className="dv-lede">Publish a form and paste one line into your page. When the form changes, your page does not have to.</p>
          <ul className="dv-points">
            {EMBED_POINTS.map(point => (
              <li key={point}><span className="site-plan__check" aria-hidden="true"><HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={2.8} /></span>{point}</li>
            ))}
          </ul>
        </div>
        <figure className="dv-code" aria-label="Example embed snippet">
          <div className="dv-code__bar" aria-hidden="true"><i /><i /><i /><span><HugeiconsIcon icon={CodeIcon} size={14} strokeWidth={2} /> signup.html</span></div>
          <pre><code>
            <span className="dv-c-tag">&lt;iframe</span>{'\n'}
            {'  '}<span className="dv-c-attr">src</span>=<span className="dv-c-str">"https://{host}/embed/forms/acme/beta-signup"</span>{'\n'}
            {'  '}<span className="dv-c-attr">title</span>=<span className="dv-c-str">"Beta sign-up"</span>{'\n'}
            {'  '}<span className="dv-c-attr">style</span>=<span className="dv-c-str">"width:100%;height:640px;border:0"</span>{'\n'}
            {'  '}<span className="dv-c-attr">loading</span>=<span className="dv-c-str">"lazy"</span><span className="dv-c-tag">&gt;&lt;/iframe&gt;</span>
          </code></pre>
        </figure>
      </section>

      <section className="dv-section" aria-labelledby="dev-status">
        <h2 id="dev-status" className="spp-h2">Where everything really is</h2>
        <p className="spp-sub">A badge moves to "Shipping" only when it works.</p>
        <div className="dv-board">
          {GROUPS.map(group => {
            const items = CAPABILITIES.filter(capability => capability.status === group.status);
            return (
              <div key={group.status} className={`dv-board__group dv-board__group--${group.status}`}>
                <div className="dv-board__head">
                  <h3>{group.title} <span>{items.length}</span></h3>
                  <p>{group.note}</p>
                </div>
                <ul className="mk-dev__capabilities dv-caps">
                  {items.map(capability => (
                    <li key={capability.name}>
                      <div className="dv-caps__head">
                        <h3>{capability.name}</h3>
                        <StatusChip status={capability.status} />
                      </div>
                      <p>{capability.detail}</p>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </section>

      <section className="dv-section spp-narrow" id="faq" aria-labelledby="dev-faq">
        <h2 id="dev-faq" className="spp-h2">Questions</h2>
        <DeveloperFaq />
      </section>

    </SitePage>
  );
}
