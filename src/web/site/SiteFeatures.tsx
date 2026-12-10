import type { ReactNode } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowRight01Icon, Calendar03Icon, Cancel01Icon, CheckmarkCircle02Icon, ComputerTerminal01Icon, GitBranchIcon,
  LockIcon, Mail01Icon, PlusSignIcon, SquareLock02Icon, UserIcon,
} from '@hugeicons/core-free-icons';
import { GoogleFormsLogo, TypeformLogo } from '../components/ProviderLogos.tsx';

function Win({ url, className, children }: { url: string; className?: string; children: ReactNode }) {
  return (
    <div className={`hw-win ft-win${className ? ` ${className}` : ''}`}>
      <div className="hw-win__bar">
        <span className="hw-lights"><i /><i /><i /></span>
        <span className="hw-win__url"><HugeiconsIcon icon={SquareLock02Icon} size={11} /> {url}</span>
      </div>
      <div className="hw-win__body">{children}</div>
    </div>
  );
}

function EditArt() {
  return (
    <div className="ft-art ft-art--warm">
      <Win url="intake.calder.click/app/edit">
        <p className="hw-kicker">Change to Team offsite</p>
        <p className="ft-ask">"Add a dietary question and make phone optional."</p>
        <ul className="ft-diff">
          <li className="is-add"><HugeiconsIcon icon={PlusSignIcon} size={13} strokeWidth={2.4} /> Any dietary needs? <span>Checkboxes</span></li>
          <li className="is-change"><HugeiconsIcon icon={ArrowRight01Icon} size={13} strokeWidth={2.4} /> Phone number <span>Required → Optional</span></li>
        </ul>
        <div className="ft-edit-foot">
          <span className="hw-button">Update this form</span>
          <span className="ft-same"><GoogleFormsLogo size={14} label={null} /> Same form, same link</span>
        </div>
      </Win>
    </div>
  );
}

function BranchArt() {
  return (
    <div className="ft-art ft-art--pad">
      <div className="ft-panel">
        <p className="ft-panel__q">Are you coming?</p>
        <div className="ft-branch">
          <span className="ft-choice">Yes</span>
          <HugeiconsIcon icon={ArrowRight01Icon} size={14} />
          <span className="ft-section">Section 2 · Travel details</span>
        </div>
        <div className="ft-branch">
          <span className="ft-choice">No</span>
          <HugeiconsIcon icon={ArrowRight01Icon} size={14} />
          <span className="ft-section is-end">Submit form</span>
        </div>
        <span className="ft-chip"><HugeiconsIcon icon={GitBranchIcon} size={13} /> Google sections or Typeform logic</span>
      </div>
    </div>
  );
}

const CHOICES = [['Saturday', 62], ['Sunday', 27], ['Either', 11]] as const;

function InsightsArt() {
  return (
    <div className="ft-art ft-art--pad">
      <div className="ft-panel">
        <div className="ft-panel__head"><span>Which day works?</span><b>48 answers</b></div>
        <div className="ft-bars">
          {CHOICES.map(([label, share]) => (
            <div key={label} className="ft-bar">
              <span>{label}</span>
              <i><em style={{ width: `${share}%` }} /></i>
              <b>{share}%</b>
            </div>
          ))}
        </div>
        <p className="ft-phrases"><span>"parking"</span><span>"kids welcome?"</span><span>"vegan"</span></p>
      </div>
    </div>
  );
}

const ROWS = [['Ada', '2', 'None'], ['Tunde', '4', 'Nuts'], ['Mei', '1', 'Vegan']] as const;

function SheetsArt() {
  return (
    <div className="ft-art ft-art--pad">
      <div className="ft-panel ft-sheet">
        <p className="ft-sheet__name">Birthday RSVP · Intake Responses</p>
        <table>
          <thead><tr><th /><th>Name</th><th>Guests</th><th>Allergies</th></tr></thead>
          <tbody>
            {ROWS.map(([name, guests, allergies], index) => (
              <tr key={name} className={index === ROWS.length - 1 ? 'is-new' : undefined}>
                <td>{index + 2}</td><td>{name}</td><td>{guests}</td><td>{allergies}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <span className="ft-chip"><HugeiconsIcon icon={CheckmarkCircle02Icon} size={13} /> New row added</span>
      </div>
    </div>
  );
}

function LibraryArt() {
  return (
    <div className="ft-art ft-art--pad">
      <div className="ft-panel ft-library">
        <div className="ft-library__row"><span><GoogleFormsLogo size={18} label={null} /></span><span>Birthday RSVP</span><b>48</b></div>
        <div className="ft-library__row"><span><TypeformLogo height={14} label={null} /></span><span>Customer feedback</span><b>212</b></div>
        <div className="ft-library__row"><span><GoogleFormsLogo size={18} label={null} /></span><span>Team offsite</span><b>17</b></div>
        <div className="ft-library__row is-muted"><span><TypeformLogo height={14} label={null} /></span><span>Job application</span><b>Imported</b></div>
      </div>
    </div>
  );
}

function McpArt() {
  return (
    <div className="ft-art ft-art--warm">
      <div className="hw-win ft-win ft-term">
        <div className="hw-win__bar">
          <span className="hw-lights"><i /><i /><i /></span>
          <span className="hw-win__url"><HugeiconsIcon icon={ComputerTerminal01Icon} size={11} /> your coding agent</span>
        </div>
        <div className="ft-term__body">
          <p><span className="ft-term__you">&gt;</span> make a google form for hackathon sign-ups</p>
          <p className="ft-term__tool">● intake · create_form</p>
          <p className="ft-term__dim">  6 questions · team size, skills, t-shirt size</p>
          <p className="ft-term__ok">✓ Created in your Google account</p>
          <p className="ft-term__link">  docs.google.com/forms/d/1hX…/viewform</p>
        </div>
      </div>
    </div>
  );
}

const ACCESS = [
  { icon: <GoogleFormsLogo size={15} label={null} />, label: 'Your Google Forms', ok: true },
  { icon: <HugeiconsIcon icon={UserIcon} size={15} />, label: 'Name and email', ok: true },
  { icon: <HugeiconsIcon icon={Mail01Icon} size={15} />, label: 'Gmail', ok: false },
  { icon: <HugeiconsIcon icon={Calendar03Icon} size={15} />, label: 'Calendar and contacts', ok: false },
];

function AccessArt() {
  return (
    <div className="ft-art ft-art--pad">
      <div className="ft-panel">
        <div className="ft-panel__head"><span>What Intake can see</span><HugeiconsIcon icon={LockIcon} size={15} /></div>
        <ul className="ft-access">
          {ACCESS.map(item => (
            <li key={item.label} className={item.ok ? undefined : 'is-off'}>
              {item.icon}<span>{item.label}</span>
              <HugeiconsIcon icon={item.ok ? CheckmarkCircle02Icon : Cancel01Icon} size={15} />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const FEATURES = [
  { span: 7, title: 'Edit forms in place', line: 'Ask for a change. Intake updates the same Google Form.', art: <EditArt /> },
  { span: 5, title: 'Branching', line: 'Send people to the right section based on their answers.', art: <BranchArt /> },
  { span: 4, title: 'Response summaries', tag: 'Pro', line: 'See what people chose and what they keep saying.', art: <InsightsArt /> },
  { span: 4, title: 'Answers in Google Sheets', tag: 'Pro', line: 'New responses land in your sheet within a minute or two.', art: <SheetsArt /> },
  { span: 4, title: 'One library', line: 'Every form you made or imported, Google Forms and Typeform.', art: <LibraryArt /> },
  { span: 7, title: 'Intake MCP', tag: 'Pro · Coming soon', line: "Ask your coding agent for a form. It's made in your account.", art: <McpArt /> },
  { span: 5, title: 'Only the access it needs', line: 'One permission per tool, asked for when you connect it.', art: <AccessArt /> },
];

export function SiteFeatures() {
  return (
    <section className="site-section" id="features" aria-labelledby="features-title">
      <header className="ft-head">
        <div>
          <p className="site-label">Features</p>
          <h2 id="features-title" className="site-section__title">Everything after<br />the first draft.</h2>
        </div>
        <p className="ft-head__sub">Make it, change it, read the answers.</p>
      </header>
      <div className="ft-grid">
        {FEATURES.map(feature => (
          <article key={feature.title} className={`ft-card ft-span-${feature.span}`}>
            <div aria-hidden="true">{feature.art}</div>
            <div className="ft-copy">
              <h3>{feature.title}{feature.tag && <span className="ft-tag">{feature.tag}</span>}</h3>
              <p>{feature.line}</p>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
