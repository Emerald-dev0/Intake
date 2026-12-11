import { SiteLegal } from '../../site/SiteLegal.tsx';
import { TERMS_CONTACT_EMAIL, TERMS_DESCRIPTION, TERMS_EFFECTIVE_DATE, TERMS_SECTIONS } from '../../../shared/content/terms.ts';

export function TermsPage() {
  return <SiteLegal title="Terms of Service" intro={TERMS_DESCRIPTION} updated={TERMS_EFFECTIVE_DATE} email={TERMS_CONTACT_EMAIL} sections={TERMS_SECTIONS} />;
}
