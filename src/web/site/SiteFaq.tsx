import { useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Add01Icon, Remove01Icon } from '@hugeicons/core-free-icons';

export const SITE_FAQ = [
  {
    q: 'What is Intake?',
    a: 'You describe the form you need. Intake writes the questions, you check them, and it creates the form in your Google Forms or Typeform account.',
  },
  {
    q: 'Which tools does it work with?',
    a: 'Google Forms and Typeform. You can create forms in both and edit the Google Forms you already own. SurveyMonkey, Google Sheets, Jira and n8n are planned, not live yet.',
  },
  {
    q: 'Can I change the questions first?',
    a: 'Yes. Nothing is created until you confirm, so rewrite, add, drop or reorder questions as often as you like.',
  },
  {
    q: 'Can I edit a form I already have?',
    a: "Yes, for Google Forms. Intake reads the form, suggests your change and updates that same form when you confirm. Editing a Typeform isn't ready yet.",
  },
  {
    q: 'What can Intake see in my accounts?',
    a: 'Signing in only uses your name and email. Creating forms needs one permission per tool, asked for when you connect it, and Intake never asks for Gmail, Calendar or Contacts.',
  },
  {
    q: 'Where do the responses go?',
    a: 'Into your own form, the same as always. Intake only reads them when you ask, and keeps no copy of the answers.',
  },
  {
    q: 'What does it cost?',
    a: "It's free while we launch: 20 credits a day, no card. A standard form costs 2 credits and a simple edit costs 1.",
  },
] as const;

export function SiteFaq() {
  const [openIndex, setOpenIndex] = useState(0);

  return (
    <section className="site-section" id="faq" aria-labelledby="faq-title">
      <div className="site-faq">
        <div className="site-faq__side">
          <p className="site-label">FAQ</p>
          <h2 id="faq-title" className="site-section__title">Questions,<br />answered.</h2>
          <p className="site-faq__sub">Something else? <a href="mailto:support@intake.calder.click">Write to us</a></p>
        </div>
        <div className="site-faq__list">
          {SITE_FAQ.map((item, index) => {
            const open = openIndex === index;
            return (
              <div key={item.q} className={`site-faq__item${open ? ' is-open' : ''}`}>
                <h3 className="site-faq__heading">
                  <button
                    type="button"
                    id={`faq-q-${index}`}
                    className="site-faq__q"
                    aria-expanded={open}
                    aria-controls={`faq-a-${index}`}
                    onClick={() => setOpenIndex(open ? -1 : index)}
                  >
                    <span>{item.q}</span>
                    <span className="site-faq__icon" aria-hidden="true">
                      <HugeiconsIcon icon={open ? Remove01Icon : Add01Icon} size={15} strokeWidth={2.2} />
                    </span>
                  </button>
                </h3>
                {open && (
                  <div id={`faq-a-${index}`} role="region" aria-labelledby={`faq-q-${index}`} className="site-faq__a">
                    <p>{item.a}</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
