import type { ReactNode } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { QuoteDownIcon } from '@hugeicons/core-free-icons';
import { LogoMark } from '../components/LogoMark.tsx';

/** Daniel's own words, verbatim from his waitlist letter; a test keeps them in sync. */
export const DANIEL_QUOTE = 'The idea is simple: you should be able to focus on what you need to get done, not spend so much time figuring out the tools you use to do it.';

function Soft({ children }: { children: ReactNode }) {
  return <span className="pb-soft">{children}</span>;
}

const SOLUTIONS = [
  { tag: 'Speed', text: <><Soft>Describe it once</Soft> and Intake writes the questions, answer types and required fields for you.</> },
  { tag: 'Control', text: <>Every form lands in <Soft>your own account</Soft>, and <Soft>nothing is created</Soft> until you confirm.</> },
];

export function SiteProblem() {
  return (
    <section className="site-section pb" id="problem" aria-labelledby="problem-title">
      <div className="pb-head">
        <p className="pb-pill">Problem and solution</p>
        <h2 id="problem-title" className="pb-title">
          Simple answers<br />for <span className="pb-mark" aria-hidden="true"><LogoMark size={30} /></span> form busywork
        </h2>
      </div>
      <div className="pb-card">
        <span className="pb-tag">Problem</span>
        <figure className="pb-quote">
          <blockquote>
            <HugeiconsIcon icon={QuoteDownIcon} size={28} strokeWidth={1.8} />
            <p>{DANIEL_QUOTE}</p>
          </blockquote>
          <figcaption>
            <span className="pb-avatar" aria-hidden="true">D</span>
            <span><b>Daniel</b><small>Founder, Intake</small></span>
          </figcaption>
        </figure>
        <div className="pb-solutions">
          {SOLUTIONS.map(solution => (
            <div key={solution.tag} className="pb-solution">
              <span className="pb-tag">Solution</span>
              <p className="pb-solution__text">{solution.text}</p>
              <p className="pb-solution__hash"><span># </span>{solution.tag}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
