import type { ReactNode } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowDown01Icon, CheckmarkCircle02Icon, Coins01Icon, Link01Icon, SquareLock02Icon, Tick02Icon,
} from '@hugeicons/core-free-icons';
import { LogoMark } from '../components/LogoMark.tsx';
import { GoogleFormsLogo, TypeformLogo } from '../components/ProviderLogos.tsx';

function StatusBar() {
  return (
    <div className="hw-ios-bar">
      <span>9:41</span>
      <span className="hw-ios-icons">
        <svg width="19" height="12" viewBox="0 0 19 12"><rect x="0" y="8" width="3.4" height="4" rx="1" /><rect x="5" y="5.5" width="3.4" height="6.5" rx="1" /><rect x="10" y="3" width="3.4" height="9" rx="1" /><rect x="15" y="0" width="3.4" height="12" rx="1" /></svg>
        <svg width="17" height="12" viewBox="0 0 17 12"><path d="M8.5 2.6c2.3 0 4.4.9 6 2.4l1.2-1.2A10.2 10.2 0 0 0 8.5.9 10.2 10.2 0 0 0 1.3 3.8L2.5 5a8.5 8.5 0 0 1 6-2.4Zm0 3.4c1.4 0 2.6.5 3.6 1.4l1.2-1.2A6.8 6.8 0 0 0 8.5 4.3 6.8 6.8 0 0 0 3.7 6.2l1.2 1.2c1-.9 2.2-1.4 3.6-1.4Zm0 3.4c-.5 0-1 .2-1.3.5L8.5 11.2l1.3-1.3c-.3-.3-.8-.5-1.3-.5Z" /></svg>
        <svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.6" fill="none" stroke="currentColor" opacity=".4" /><rect x="2" y="2" width="20" height="9" rx="2.2" /><path d="M25 4.5v4c.8-.3 1.4-1.1 1.4-2s-.6-1.7-1.4-2Z" opacity=".45" /></svg>
      </span>
    </div>
  );
}

function PhoneDescribe() {
  return (
    <div className="hw-iphone">
      <div className="hw-iphone__screen">
        <div className="hw-app">
          <StatusBar />
          <div className="hw-app__top">
            <LogoMark size={30} />
            <span className="hw-credits"><HugeiconsIcon icon={Coins01Icon} size={16} /> 18</span>
          </div>
          <h4 className="hw-app__title">What do you need?</h4>
          <div className="hw-prompt">
            RSVP for my birthday on 14 March. Name, how many are coming, and any food allergies.<i className="hw-caret" />
          </div>
          <p className="hw-app__kicker">Create in</p>
          <div className="hw-targets">
            <span className="hw-target is-on"><GoogleFormsLogo size={22} label={null} /> Google Forms <HugeiconsIcon icon={Tick02Icon} size={16} strokeWidth={2.6} /></span>
            <span className="hw-target"><TypeformLogo height={14} label={null} /></span>
          </div>
          <span className="hw-app__cta">Write the questions</span>
          <span className="hw-ios-home" />
        </div>
      </div>
      <img className="hw-iphone__frame" src="/devices/iphone-frame.webp" alt="" draggable={false} />
    </div>
  );
}

function Win({ url, className, children }: { url: string; className: string; children: ReactNode }) {
  return (
    <div className={`hw-win ${className}`}>
      <div className="hw-win__bar">
        <span className="hw-lights"><i /><i /><i /></span>
        <span className="hw-win__url"><HugeiconsIcon icon={SquareLock02Icon} size={11} /> {url}</span>
      </div>
      <div className="hw-win__body">{children}</div>
    </div>
  );
}

const DRAFT = [
  { q: 'Your name', type: 'Short answer', required: true },
  { q: 'How many are coming?', type: 'Dropdown', required: true },
  { q: 'Any food allergies?', type: 'Paragraph', required: false },
  { q: 'Will you need parking?', type: 'Multiple choice', required: false },
];

function DraftShot() {
  return (
    <Win url="intake.calder.click/app/new" className="hw-win--draft">
      <p className="hw-kicker">Draft · {DRAFT.length} questions</p>
      <h4 className="hw-win__title">Birthday RSVP</h4>
      <ol className="hw-draft">
        {DRAFT.map((item, index) => (
          <li key={item.q} className={index === 1 ? 'is-editing' : undefined}>
            <span className="hw-draft__n">{index + 1}</span>
            <span className="hw-draft__q">{item.q}{item.required && <b aria-hidden="true">*</b>}</span>
            <span className="hw-draft__type">{item.type}{index === 1 && <HugeiconsIcon icon={ArrowDown01Icon} size={12} />}</span>
          </li>
        ))}
      </ol>
      <div className="hw-draft__foot">
        <span className="hw-button">Create in Google Forms</span>
        <span className="hw-cost"><HugeiconsIcon icon={Coins01Icon} size={13} /> 2 credits</span>
      </div>
    </Win>
  );
}

function FormShot() {
  return (
    <>
      <Win url="docs.google.com/forms" className="hw-win--form">
        <div className="hw-gform">
          <div className="hw-gform__head">
            <GoogleFormsLogo size={18} label={null} />
            <span>Birthday RSVP</span>
            <span className="hw-gform__send">Send</span>
          </div>
          <div className="hw-gform__card hw-gform__card--title">
            <h4>Birthday RSVP</h4>
            <p>Saturday 14 March</p>
          </div>
          <div className="hw-gform__card">
            <p>Your name <b>*</b></p>
            <span className="hw-gform__line" />
          </div>
          <div className="hw-gform__card">
            <p>How many are coming? <b>*</b></p>
            <span className="hw-gform__select">Choose <HugeiconsIcon icon={ArrowDown01Icon} size={12} /></span>
          </div>
        </div>
      </Win>
      <div className="hw-toast" role="presentation">
        <span className="hw-toast__icon"><HugeiconsIcon icon={CheckmarkCircle02Icon} size={20} /></span>
        <span className="hw-toast__text"><b>Form created</b><small>In your Google account</small></span>
        <span className="hw-toast__chip"><HugeiconsIcon icon={Link01Icon} size={13} /> Copy link</span>
      </div>
    </>
  );
}

const STEPS = [
  { n: '01', title: 'Describe it', text: 'Write one sentence about what you need.', art: <PhoneDescribe />, cls: 'hw-tile--phone' },
  { n: '02', title: 'Check every question', text: "Change anything before it's made.", art: <DraftShot />, cls: 'hw-tile--draft' },
  { n: '03', title: 'It lands in your account', text: 'A real Google Form, ready to share.', art: <FormShot />, cls: 'hw-tile--form' },
];

export function SiteHowItWorks() {
  return (
    <section className="site-section" id="how-it-works" aria-labelledby="how-title">
      <header className="site-section__head">
        <p className="site-label">How it works</p>
        <h2 id="how-title" className="site-section__title">Three steps<br />to a real form.</h2>
      </header>
      <ol className="hw-steps">
        {STEPS.map(step => (
          <li key={step.n} className="hw-step">
            <div className={`hw-tile ${step.cls}`} aria-hidden="true">{step.art}</div>
            <span className="hw-step__n">{step.n}</span>
            <h3>{step.title}</h3>
            <p>{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
