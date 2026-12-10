import type { ReactNode } from 'react';

export function PageHeader({
  kicker,
  title,
  description,
  actions,
  children,
}: {
  kicker?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="ui-head">
      <div className="ui-head__text">
        {kicker && <span className="ui-kicker">{kicker}</span>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="ui-head__actions">{actions}</div>}
      {children && <div className="ui-head__extra">{children}</div>}
    </header>
  );
}

export function Section({
  title,
  eyebrow,
  description,
  actions,
  id,
  children,
  tone = 'plain',
}: {
  title: string;
  eyebrow?: string;
  description?: string;
  actions?: ReactNode;
  id?: string;
  children: ReactNode;
  tone?: 'plain' | 'quiet';
}) {
  const titleId = id ? `${id}-title` : undefined;
  return (
    <section className={`ui-section ${tone === 'quiet' ? 'is-quiet' : ''}`} aria-labelledby={titleId} id={id}>
      <div className="ui-section__head">
        <div>
          {eyebrow && <span className="ui-section__eyebrow">{eyebrow}</span>}
          <h2 id={titleId}>{title}</h2>
          {description && <p>{description}</p>}
        </div>
        {actions && <div className="ui-section__actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

// Only for a request that succeeded with nothing. Use ErrorState for failures.
export function EmptyState({
  title,
  detail,
  action,
  icon,
}: {
  title: string;
  detail?: string;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="ui-empty">
      {icon && <div className="ui-empty__icon" aria-hidden>{icon}</div>}
      <strong>{title}</strong>
      {detail && <p>{detail}</p>}
      {action && <div className="ui-empty__action">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title,
  detail,
  onRetry,
  retryLabel = 'Try again',
}: {
  title: string;
  detail: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="ui-error" role="alert">
      <strong>{title}</strong>
      <p>{detail}</p>
      {onRetry && <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>{retryLabel}</button>}
    </div>
  );
}

// Screen readers get one "Loading" announcement, not one per bar.
export function Skeleton({
  lines = 3,
  label = 'Loading…',
  variant = 'text',
}: {
  lines?: number;
  label?: string;
  variant?: 'text' | 'card' | 'rows';
}) {
  if (variant === 'card') {
    return <div className="ui-skeleton ui-skeleton--card" role="status" aria-label={label}><span /><span /><span /></div>;
  }
  if (variant === 'rows') {
    return (
      <div className="ui-skeleton ui-skeleton--rows" role="status" aria-label={label}>
        {Array.from({ length: Math.max(1, lines) }, (_value, index) => <span key={index} />)}
      </div>
    );
  }
  return (
    <div className="ui-skeleton" role="status" aria-label={label}>
      {Array.from({ length: Math.max(1, lines) }, (_value, index) => <span key={index} style={{ width: `${100 - index * 12}%` }} />)}
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="ui-note">{children}</p>;
}

// Only for inert copy. Never put actions in here.
export function Disclosure({
  summary,
  detail,
  id,
  children,
}: {
  summary: string;
  detail?: string;
  id?: string;
  children: ReactNode;
}) {
  return (
    <details className="ui-disclosure" id={id}>
      <summary>
        <span className="ui-disclosure__summary">{summary}</span>
        {detail && <span className="ui-disclosure__detail">{detail}</span>}
      </summary>
      <div className="ui-disclosure__body">{children}</div>
    </details>
  );
}
