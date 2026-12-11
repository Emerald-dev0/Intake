import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowRight01Icon, Books02Icon, CodeIcon, CreditCardIcon, Home01Icon, LinkSquare02Icon, Logout01Icon, Menu01Icon,
  Moon02Icon, PencilEdit02Icon, Search01Icon, Settings01Icon, Shield01Icon, SidebarLeftIcon, Sun03Icon, UnfoldMoreIcon,
  File01Icon, Cancel01Icon,
} from '@hugeicons/core-free-icons';
import { LogoMark } from '../../components/LogoMark.tsx';
import { authClient as client } from '../../lib/auth.ts';
import { useTheme, useWorkspaceTheme, type Theme } from '../../lib/theme.ts';
import { parseDraftList, type PublicDraft } from '../../lib/drafts.ts';
import { useSession } from '../hooks/useSession.tsx';
import { useProviders } from '../Connections.tsx';
import { CreditsProvider, useCredits, useCreditsSource } from '../hooks/useCredits.tsx';
import { resetLabel } from '../../../shared/credits.ts';
import { CommandPalette, useCommandPalette, type PaletteDestination } from '../components/CommandPalette.tsx';

type Icon = typeof Home01Icon;

// Shown only when /api/admin/access returns 200. The server decides.
function useOperatorAccess() {
  const [isOperator, setIsOperator] = useState(false);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch('/api/admin/access', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
        if (active) setIsOperator(response.ok);
      } catch {
        if (active) setIsOperator(false);
      }
    })();
    return () => { active = false; };
  }, []);
  return isOperator;
}

/** Saved chats for the sidebar list. Refetched when the page changes, so a new chat shows up without a reload. */
function useRecentChats(pathname: string) {
  const [chats, setChats] = useState<PublicDraft[] | null>(null);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch('/api/forms/drafts', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
        const list = response.ok ? parseDraftList(await response.json()) : null;
        if (active) setChats(list ? [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 30) : []);
      } catch {
        if (active) setChats(current => current ?? []);
      }
    })();
    return () => { active = false; };
  }, [pathname]);
  return chats;
}

const COLLAPSE_KEY = 'intake-sidebar-collapsed';
function useCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try { return window.localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; }
  });
  const toggle = useCallback(() => setCollapsed(value => {
    try { window.localStorage.setItem(COLLAPSE_KEY, value ? '0' : '1'); } catch { /* the choice lasts this visit */ }
    return !value;
  }), []);
  return [collapsed, toggle];
}

interface NavItem { to: string; label: string; icon: Icon; match: (path: string) => boolean }

const NAV: NavItem[] = [
  { to: '/app', label: 'Home', icon: Home01Icon, match: path => path === '/app' || path === '/app/' },
  { to: '/app/forms', label: 'New form', icon: PencilEdit02Icon, match: path => path === '/app/forms' },
  { to: '/app/forms/edit', label: 'Update a form', icon: File01Icon, match: path => path === '/app/forms/edit' },
  { to: '/app/library', label: 'Library', icon: Books02Icon, match: path => path.startsWith('/app/library') },
  { to: '/app/developers', label: 'Developers', icon: CodeIcon, match: path => path.startsWith('/app/developers') },
];

const DESTINATIONS: PaletteDestination[] = [
  { label: 'New form', hint: 'Start a form from a sentence', to: '/app/forms', shortcut: '＋' },
  { label: 'Update a form', hint: 'Change a Google Form you own', to: '/app/forms/edit' },
  { label: 'Library', hint: '/app/library', to: '/app/library' },
  { label: 'Developers', hint: '/app/developers', to: '/app/developers' },
  { label: 'Settings', hint: 'Account, plan and connections', to: '/app/settings' },
  { label: 'Connections', hint: 'Google Forms and Typeform', to: '/app/settings/connections' },
  { label: 'Plan and billing', hint: 'Credits and plan', to: '/app/settings/billing' },
  { label: 'Pricing', hint: 'Plans and credits', to: '/pricing' },
];

function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  const options: { value: Theme; label: string; icon: Icon }[] = [
    { value: 'light', label: 'Light theme', icon: Sun03Icon },
    { value: 'dark', label: 'Dark theme', icon: Moon02Icon },
  ];
  return (
    <div className="ws-theme" role="group" aria-label="Theme">
      {options.map(option => (
        <button key={option.value} type="button" aria-label={option.label} aria-pressed={theme === option.value} onClick={() => setTheme(option.value)}>
          <HugeiconsIcon icon={option.icon} size={14} strokeWidth={1.8} />
        </button>
      ))}
    </div>
  );
}

function AccountMenu({ compact, isOperator, onNavigate }: { compact: boolean; isOperator: boolean; onNavigate?: () => void }) {
  const { user, clearSession } = useSession();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState('');
  const wrap = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey); };
  }, [open]);

  async function signOut() {
    setSigningOut(true);
    setError('');
    try {
      const result = await client.signOut();
      if (result.error) throw new Error('Sign out failed');
      clearSession();
      window.location.replace('/auth/sign-in');
    } catch {
      setError('Could not sign out. Please try again.');
      setSigningOut(false);
    }
  }

  const initial = user.name.slice(0, 1).toUpperCase();
  const close = () => { setOpen(false); onNavigate?.(); };
  return (
    <div className="ws-account" ref={wrap}>
      {open && (
        <div className="ws-menu" role="menu" aria-label="Account">
          <div className="ws-menu__who">
            <span><strong>{user.name}</strong><small>{user.email}</small></span>
            <span className="ws-avatar" aria-hidden="true">{initial}</span>
          </div>
          <div className="ws-menu__group">
            <Link role="menuitem" to="/app/settings" onClick={close}>Settings <HugeiconsIcon icon={Settings01Icon} size={16} strokeWidth={1.6} /></Link>
            <Link role="menuitem" to="/app/settings/billing" onClick={close}>Plan and billing <HugeiconsIcon icon={CreditCardIcon} size={16} strokeWidth={1.6} /></Link>
            {isOperator && <a role="menuitem" href="/admin">Admin <HugeiconsIcon icon={Shield01Icon} size={16} strokeWidth={1.6} /></a>}
          </div>
          <div className="ws-menu__row">Theme <ThemeSwitch /></div>
          <div className="ws-menu__group">
            <a role="menuitem" href="/">Visit website <HugeiconsIcon icon={LinkSquare02Icon} size={16} strokeWidth={1.6} /></a>
            <button role="menuitem" type="button" disabled={signingOut} onClick={() => void signOut()}>
              {signingOut ? 'Signing out…' : 'Sign out'} <HugeiconsIcon icon={Logout01Icon} size={16} strokeWidth={1.6} />
            </button>
            {error && <p role="alert" className="ws-menu__error">{error}</p>}
          </div>
        </div>
      )}
      <button type="button" className={`ws-account__trigger${compact ? ' is-compact' : ''}`} aria-label="Account menu" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <span className="ws-avatar" aria-hidden="true">{initial}</span>
        {!compact && <>
          <span className="ws-account__text"><span>{user.name}</span><small>{user.email}</small></span>
          <HugeiconsIcon icon={UnfoldMoreIcon} size={16} strokeWidth={1.6} className="ws-soft" />
        </>}
      </button>
    </div>
  );
}

function SidebarBody({ collapsed, onToggle, onSearch, onNavigate, onNewForm, chats, isOperator, drawer }: {
  collapsed: boolean; onToggle?: () => void; onSearch: (opener: HTMLElement) => void; onNavigate?: () => void; onNewForm: () => void;
  chats: PublicDraft[] | null; isOperator: boolean; drawer?: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const openChat = (id: string) => { onNavigate?.(); navigate('/app/forms', { state: { draftId: id } }); };
  const activeChat = (location.state as { draftId?: unknown } | null)?.draftId;
  return (
    <>
      <div className={`ws-side__head${collapsed ? ' is-collapsed' : ''}`}>
        {!collapsed && <Link to="/app" className="ws-logo" onClick={onNavigate}><LogoMark size={24} /><span>intake</span></Link>}
        {onToggle && (
          <button type="button" className="ws-icon-btn" onClick={onToggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed}>
            <HugeiconsIcon icon={SidebarLeftIcon} size={18} strokeWidth={1.6} />
          </button>
        )}
        {drawer && <button type="button" className="ws-icon-btn" onClick={onNavigate} aria-label="Close menu"><HugeiconsIcon icon={Cancel01Icon} size={18} strokeWidth={1.6} /></button>}
      </div>

      <div className="ws-side__pad">
        <button type="button" className={`ws-search${collapsed ? ' is-collapsed' : ''}`} onClick={event => onSearch(event.currentTarget)} aria-label="Search or jump to a page" title={collapsed ? 'Search' : undefined} aria-keyshortcuts="Meta+K Control+K">
          <HugeiconsIcon icon={Search01Icon} size={17} strokeWidth={1.6} />
          {!collapsed && <><span>Search</span><kbd>⌘K</kbd></>}
        </button>
      </div>

      <nav className="ws-nav" aria-label="Workspace">
        {NAV.map(item => {
          const active = item.match(location.pathname) && !(item.to === '/app/forms' && typeof activeChat === 'string');
          return (
            <Link key={item.to} to={item.to} onClick={() => { if (item.to === '/app/forms' && location.pathname === '/app/forms') onNewForm(); onNavigate?.(); }} aria-current={active ? 'page' : undefined} title={collapsed ? item.label : undefined} className={`ws-nav__link${active ? ' is-active' : ''}${collapsed ? ' is-collapsed' : ''}`}>
              <HugeiconsIcon icon={item.icon} size={17} strokeWidth={1.6} />
              {collapsed ? <span className="ws-sr">{item.label}</span> : <span>{item.label}</span>}
            </Link>
          );
        })}
      </nav>

      {collapsed ? <div className="ws-side__fill" /> : (
        <div className="ws-chats">
          <h2>Your chats</h2>
          {chats === null
            ? <ul aria-hidden="true">{[0, 1, 2, 3].map(row => <li key={row} className="ws-chats__skeleton" />)}</ul>
            : chats.length === 0
              ? <p className="ws-chats__empty">Forms you start will show up here.</p>
              : <ul>
                {chats.map(chat => (
                  <li key={chat.id}>
                    <button type="button" className={`ws-chats__row${activeChat === chat.id ? ' is-active' : ''}`} onClick={() => openChat(chat.id)} title={chat.specification.title}>
                      <span className={`ws-chats__dot ws-chats__dot--${chat.status}`} aria-hidden="true" />
                      <span className="ws-chats__name">{chat.specification.title || 'Untitled form'}</span>
                    </button>
                  </li>
                ))}
              </ul>}
        </div>
      )}

      <UsageCard collapsed={collapsed} onNavigate={onNavigate} />
      {drawer && <div className="ws-side__foot"><AccountMenu compact={false} isOperator={isOperator} onNavigate={onNavigate} /></div>}
    </>
  );
}

function UsageCard({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const { state, reload } = useCredits();
  if (collapsed) return null;
  if (state.status === 'loading') return <div className="ws-usage"><p className="ws-usage__label">Checking credits…</p></div>;
  if (state.status !== 'ready') return <div className="ws-usage"><button type="button" className="ws-usage__retry" onClick={() => reload()}>Credits unavailable. Retry</button></div>;
  return (
    <div className="ws-usage" aria-live="polite">
      <p className="ws-usage__label">Credits</p>
      <p className="ws-usage__balance"><strong>{state.credits.availableCredits}</strong><span>credits available</span></p>
      <p className="ws-usage__reset">Daily credits {resetLabel(state.credits.nextDailyReset)}</p>
      <Link to="/app/settings/billing" className="ws-usage__link" onClick={onNavigate}>Plan and billing <HugeiconsIcon icon={ArrowRight01Icon} size={15} strokeWidth={1.8} /></Link>
    </div>
  );
}

export function WorkspaceLayout() {
  useWorkspaceTheme();
  const { user } = useSession();
  const providers = useProviders(true);
  const credits = useCreditsSource();
  const [collapsed, toggleCollapsed] = useCollapsed();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [newFormNonce, setNewFormNonce] = useState(0);
  const isOperator = useOperatorAccess();
  const palette = useCommandPalette();
  const location = useLocation();
  const chats = useRecentChats(location.pathname);
  const destinations: PaletteDestination[] = isOperator
    ? [...DESTINATIONS, { label: 'Operator console', hint: 'Internal operations', to: '/admin' }]
    : DESTINATIONS;

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setDrawerOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const body = (props: { drawer?: boolean }): ReactNode => (
    <SidebarBody
      collapsed={props.drawer ? false : collapsed}
      onToggle={props.drawer ? undefined : toggleCollapsed}
      onSearch={opener => { setDrawerOpen(false); palette.openWith(opener); }}
      onNavigate={props.drawer ? () => setDrawerOpen(false) : undefined}
      onNewForm={() => setNewFormNonce(value => value + 1)}
      chats={chats}
      isOperator={isOperator}
      drawer={props.drawer}
    />
  );

  return (
    <CreditsProvider value={{ state: credits.state, reload: credits.reload, note: credits.note }}>
      <div className={`workspace ws${collapsed ? ' is-collapsed' : ''}`}>
        <aside className="ws-side" aria-label="Sidebar">
          <div className="ws-side__card">{body({})}</div>
          <div className="ws-side__foot"><AccountMenu compact={collapsed} isOperator={isOperator} /></div>
        </aside>

        {drawerOpen && <>
          <button type="button" className="ws-shade" aria-label="Close menu" onClick={() => setDrawerOpen(false)} />
          <div className="ws-drawer" role="dialog" aria-modal="true" aria-label="Navigation">{body({ drawer: true })}</div>
        </>}

        <div className="ws-main">
          <header className="ws-top">
            <button type="button" className="ws-icon-btn" onClick={() => setDrawerOpen(true)} aria-label="Open menu"><HugeiconsIcon icon={Menu01Icon} size={20} strokeWidth={1.6} /></button>
            <Link to="/app" className="ws-logo"><LogoMark size={22} /><span>intake</span></Link>
            <button type="button" className="ws-icon-btn" onClick={event => palette.openWith(event.currentTarget)} aria-label="Search or jump to a page"><HugeiconsIcon icon={Search01Icon} size={20} strokeWidth={1.6} /></button>
          </header>
          <main className="app-content ws-content" id="main">
            <Outlet context={{ user, providers: providers.state, reloadProviders: providers.load, credits: credits.state, reloadCredits: credits.reload, noteCredits: credits.note, newChatNonce: newFormNonce }} />
          </main>
        </div>
        <CommandPalette open={palette.open} onClose={() => palette.setOpen(false)} destinations={destinations} returnFocusTo={palette.opener} />
      </div>
    </CreditsProvider>
  );
}
