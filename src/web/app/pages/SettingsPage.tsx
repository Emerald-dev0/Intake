import { Link, NavLink, Navigate, Outlet, useLocation, useOutletContext } from 'react-router-dom';
import { HugeiconsIcon } from '@hugeicons/react';
import { ArrowLeft01Icon, ArrowRight01Icon, CreditCardIcon, Plug01Icon, UserCircleIcon } from '@hugeicons/core-free-icons';

// One list for the rail, the phone list and the redirects, so a section can't appear in one place and not another.
export const SETTINGS_SECTIONS = [
  { href: '/app/settings/account', label: 'Account', description: 'Your name, email, password and sign-in methods.', icon: UserCircleIcon },
  { href: '/app/settings/billing', label: 'Plan and billing', description: 'Your plan, credits and what things cost.', icon: CreditCardIcon },
  { href: '/app/settings/connections', label: 'Connections', description: 'The Google and Typeform accounts your forms are created in.', icon: Plug01Icon },
] as const;

/** Settings frame: a section rail on desktop; on a phone each section is its own screen with a back link. */
export function SettingsLayout() {
  const { pathname } = useLocation();
  const inSection = pathname !== '/app/settings';
  // Pass the workspace data (providers, credits, user) through to each section.
  const workspace = useOutletContext();
  return (
    <div className="st">
      <h1 className="st-title st-title--desk">Settings</h1>
      <div className="st-frame">
        <nav className="st-rail" aria-label="Settings sections">
          <ul>
            {SETTINGS_SECTIONS.map(section => (
              <li key={section.href}>
                <NavLink to={section.href} className={({ isActive }) => `st-rail__link${isActive ? ' is-active' : ''}`}>
                  <HugeiconsIcon icon={section.icon} size={17} strokeWidth={1.6} />
                  <span>{section.label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="st-body">
          {inSection && <Link to="/app/settings" className="st-back"><HugeiconsIcon icon={ArrowLeft01Icon} size={16} strokeWidth={1.8} /> Settings</Link>}
          <Outlet context={workspace} />
        </div>
      </div>
    </div>
  );
}

/** The section list. On a phone this is the settings screen; on desktop it is the overview beside the rail. */
export function SettingsIndexPage() {
  return (
    <>
      <h1 className="st-title st-title--phone">Settings</h1>
      <ul className="st-list">
        {SETTINGS_SECTIONS.map(section => (
          <li key={section.href}>
            <Link to={section.href}>
              <HugeiconsIcon icon={section.icon} size={20} strokeWidth={1.6} className="st-list__icon" />
              <span className="st-list__text"><strong>{section.label}</strong><span>{section.description}</span></span>
              <HugeiconsIcon icon={ArrowRight01Icon} size={16} strokeWidth={1.8} className="st-list__chev" />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Old addresses (emails, OAuth and checkout returns) land on the new section with their query string intact. */
export function MovedToSettings({ section }: { section: 'account' | 'billing' | 'connections' }) {
  const { search, hash } = useLocation();
  return <Navigate to={`/app/settings/${section}${search}${hash}`} replace />;
}
