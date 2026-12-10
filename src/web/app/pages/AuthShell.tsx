import { Link } from 'react-router-dom';
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Alert02Icon, ViewIcon, ViewOffIcon } from '@hugeicons/core-free-icons';
import { LogoMark } from '../../components/LogoMark.tsx';

/** The Lumo auth layout: wordmark top left, one centred 400px column. */
export function AuthShell({ pageTitle, heading, intro, children, footer }: {
  pageTitle: string; heading: ReactNode; intro?: ReactNode; children: ReactNode; footer?: ReactNode;
}) {
  useEffect(() => { document.title = `${pageTitle} · Intake`; }, [pageTitle]);
  useEffect(() => { window.scrollTo(0, 0); }, []);
  return (
    <div className="site au">
      <a className="au-skip" href="#auth-main">Skip to content</a>
      <header className="au-top">
        <Link className="site-wordmark" to="/" aria-label="Intake home"><LogoMark size={26} /><span>intake</span></Link>
      </header>
      <main id="auth-main" className="au-main">
        <div className="au-column">
          <span className="au-mark" aria-hidden="true"><LogoMark size={52} /></span>
          <h1 className="au-title">{heading}</h1>
          {intro && <p className="au-intro">{intro}</p>}
          {children}
          {footer && <p className="au-switch">{footer}</p>}
        </div>
      </main>
    </div>
  );
}

type FieldProps = Omit<ComponentProps<'input'>, 'id'> & { id: string; label: string; hint?: string };

export function AuthField({ id, label, hint, className, ...input }: FieldProps) {
  return (
    <div className="au-field">
      <label className="au-sr" htmlFor={id}>{label}</label>
      <input id={id} className={`au-input${className ? ` ${className}` : ''}`} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
      {hint && <p id={`${id}-hint`} className="au-hint">{hint}</p>}
    </div>
  );
}

export function AuthPasswordField({ id, label, hint, ...input }: FieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="au-field">
      <label className="au-sr" htmlFor={id}>{label}</label>
      <div className="au-password">
        <input id={id} type={visible ? 'text' : 'password'} className="au-input au-input--password" aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
        <button type="button" className="au-eye" aria-label={visible ? 'Hide password' : 'Show password'} aria-pressed={visible} onClick={() => setVisible(v => !v)}>
          <HugeiconsIcon icon={visible ? ViewOffIcon : ViewIcon} size={18} />
        </button>
      </div>
      {hint && <p id={`${id}-hint`} className="au-hint">{hint}</p>}
    </div>
  );
}

export function AuthAlert({ children, tone = 'error' }: { children: ReactNode; tone?: 'error' | 'ok' }) {
  if (tone === 'ok') return <div className="au-notice" role="status">{children}</div>;
  return <div className="au-alert" role="alert"><HugeiconsIcon icon={Alert02Icon} size={18} /><div>{children}</div></div>;
}
