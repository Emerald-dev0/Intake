import { SiteLegal } from '../../site/SiteLegal.tsx';
import { PRIVACY_CONTACT_EMAIL, PRIVACY_DESCRIPTION, PRIVACY_EFFECTIVE_DATE, PRIVACY_SECTIONS } from '../../../shared/content/privacy.ts';

export function PrivacyPage() {
  return <SiteLegal title="Privacy Policy" intro={PRIVACY_DESCRIPTION} updated={PRIVACY_EFFECTIVE_DATE} email={PRIVACY_CONTACT_EMAIL} sections={PRIVACY_SECTIONS} />;
}
