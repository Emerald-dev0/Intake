import { FORM_PROVIDER_LABELS, type FormProvider, type ProviderId } from '../../../shared/connections.ts';

export function ProviderMark({ provider }: { provider: ProviderId | FormProvider | string }) {
  const label = provider === 'google' ? 'G' : provider === 'typeform' ? 'T' : '⊞';
  return <span className={`provider-mark provider-mark--${provider}`} aria-hidden>{label}</span>;
}

export function ProviderBadge({ provider, note }: { provider: FormProvider; note?: string }) {
  return <span className={`provider-badge provider-badge--${provider}`}>
    <ProviderMark provider={provider} />
    <span className="provider-badge__text">
      {FORM_PROVIDER_LABELS[provider]}
      {note && <small>{note}</small>}
    </span>
  </span>;
}
