import { Link } from 'react-router-dom';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { ArrowRight01Icon, Cancel01Icon, Menu01Icon } from '@hugeicons/core-free-icons';
import { LogoMark } from '../components/LogoMark.tsx';

export const SITE_LINKS = [
  { label: 'How it works', href: '/#how-it-works' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'FAQ', href: '/#faq' },
] as const;

export function Wordmark() {
  return (
    <Link className="site-wordmark" to="/" aria-label="Intake home">
      <LogoMark size={26} />
      <span>intake</span>
    </Link>
  );
}

export function startHref(authenticated: boolean): string {
  return authenticated ? '/app' : '/auth/sign-up';
}

function MobileMenu({ authenticated, onClose }: { authenticated: boolean; onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return (
    <div className="site-sheet" id="site-menu" role="dialog" aria-modal="true" aria-label="Menu">
      <div className="site-sheet__head">
        <Wordmark />
        <button ref={closeButton} type="button" className="site-menu-button" aria-label="Close menu" onClick={onClose}>
          <HugeiconsIcon icon={Cancel01Icon} size={20} strokeWidth={1.5} />
        </button>
      </div>
      <nav className="site-sheet__links" aria-label="Mobile">
        {SITE_LINKS.map(link => <a key={link.href} href={link.href} onClick={onClose}>{link.label}</a>)}
      </nav>
      <div className="site-sheet__actions">
        {!authenticated && <Link className="site-button site-button--ghost" to="/auth/sign-in" onClick={onClose}>Log in</Link>}
        <Link className="site-button site-button--primary" to={startHref(authenticated)} onClick={onClose}>
          {authenticated ? 'Open Intake' : 'Start free'}
          <HugeiconsIcon icon={ArrowRight01Icon} size={16} strokeWidth={2} />
        </Link>
      </div>
    </div>
  );
}

export function SiteHeader({ authenticated }: { authenticated: boolean }) {
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    menuButton.current?.focus();
  }, []);

  return (
    <>
      <header className={`site-nav${scrolled ? ' is-scrolled' : ''}`}>
        <Wordmark />
        <nav className="site-nav__links" aria-label="Main">
          {SITE_LINKS.map(link => <a key={link.href} className="site-nav__link" href={link.href}>{link.label}</a>)}
        </nav>
        <div className="site-nav__actions">
          {!authenticated && <Link className="site-nav__login" to="/auth/sign-in">Log in</Link>}
          <Link className="site-button site-button--primary site-button--arrow" to={startHref(authenticated)}>
            <span>{authenticated ? 'Open Intake' : 'Start free'}</span>
            <HugeiconsIcon icon={ArrowRight01Icon} size={16} strokeWidth={2} />
          </Link>
          <button
            ref={menuButton}
            type="button"
            className="site-menu-button site-nav__menu"
            aria-label="Open menu"
            aria-expanded={menuOpen}
            aria-controls="site-menu"
            onClick={() => setMenuOpen(true)}
          >
            <HugeiconsIcon icon={Menu01Icon} size={20} strokeWidth={1.5} />
          </button>
        </div>
      </header>
      {menuOpen && <MobileMenu authenticated={authenticated} onClose={closeMenu} />}
    </>
  );
}
