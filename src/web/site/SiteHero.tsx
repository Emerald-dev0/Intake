import { Link } from 'react-router-dom';
import type { CSSProperties, ReactNode } from 'react';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { Analytics01Icon, Coins01Icon, FolderLibraryIcon, PencilEdit02Icon, Table01Icon } from '@hugeicons/core-free-icons';
import { LogoMark } from '../components/LogoMark.tsx';
import { GoogleFormsLogo, TypeformLogo } from '../components/ProviderLogos.tsx';
import { startHref } from './SiteHeader.tsx';

// The lines, centre mark and tiles are one picture on a 1440 × 600 stage. Everything is placed in
// percent of that stage, so on phones the whole picture shrinks as a unit instead of rearranging.
const STAGE_W = 1440;
const STAGE_H = 600;
const STAGE_TOP = 350;
const STAGE_WIDTH_CSS = 'min(1440px, 130.91vw)';
const pctX = (px: number) => `${(px / STAGE_W) * 100}%`;
const pctY = (layoutY: number) => `${((layoutY - STAGE_TOP) / STAGE_H) * 100}%`;
const CENTER = { y: 767, s: 92 };

interface TileSpec { x: number; y: number; s: number; label: string; content: ReactNode }

function FeatureIcon({ icon }: { icon: IconSvgElement }) {
  return <HugeiconsIcon icon={icon} size={24} strokeWidth={1.5} className="site-tile__icon" />;
}

const TILES: TileSpec[] = [
  { x: 17.2, y: 611, s: 68, label: 'Sheets sync', content: <FeatureIcon icon={Table01Icon} /> },
  { x: 32.8, y: 762, s: 80, label: 'Google Forms', content: <GoogleFormsLogo size={30} label={null} /> },
  { x: 16.5, y: 860, s: 68, label: 'Response insights', content: <FeatureIcon icon={Analytics01Icon} /> },
  { x: 67.0, y: 762, s: 80, label: 'Typeform', content: <TypeformLogo height="13%" tight label={null} /> },
  { x: 84.6, y: 605, s: 68, label: 'Your form library', content: <FeatureIcon icon={FolderLibraryIcon} /> },
  { x: 85.3, y: 880, s: 68, label: 'Edit forms in place', content: <FeatureIcon icon={PencilEdit02Icon} /> },
];

function linePaths(): string[] {
  const cy = CENTER.y - STAGE_TOP;
  return Array.from({ length: 16 }, (_, i) => {
    const y0 = 40 + (i * 660) / 15;
    const endY = cy + (y0 - cy) * 0.02;
    return `M -20 ${y0.toFixed(1)} C 380 ${y0.toFixed(1)}, 540 ${(cy + (y0 - cy) * 0.1).toFixed(1)}, 720 ${endY.toFixed(1)}`;
  });
}
const PATHS = linePaths();

function FlowLines() {
  return (
    <svg aria-hidden="true" className="site-stage__lines" viewBox={`0 0 ${STAGE_W} ${STAGE_H}`} preserveAspectRatio="none">
      <defs>
        <linearGradient id="site-line" x1="0" x2="720" y1="0" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--orange-500)" stopOpacity="0" />
          <stop offset="0.55" stopColor="var(--orange-500)" stopOpacity="0.4" />
          <stop offset="1" stopColor="var(--orange-500)" stopOpacity="0.85" />
        </linearGradient>
      </defs>
      <g fill="none" stroke="url(#site-line)" strokeWidth="1.25">
        {PATHS.map((d, i) => <path key={`l${i}`} d={d} vectorEffect="non-scaling-stroke" />)}
      </g>
      <g fill="none" stroke="url(#site-line)" strokeWidth="1.25" transform={`translate(${STAGE_W} 0) scale(-1 1)`}>
        {PATHS.map((d, i) => <path key={`r${i}`} d={d} vectorEffect="non-scaling-stroke" />)}
      </g>
    </svg>
  );
}

const place = (x: string, y: number, size: number) => ({
  left: x,
  '--ty': pctY(y),
  '--tw': pctX(size),
  '--ty-d': `${y - STAGE_TOP}px`,
  '--tw-d': `${size}px`,
}) as CSSProperties;

function Stage() {
  return (
    <div className="site-stage" style={{ '--stage-w': STAGE_WIDTH_CSS, '--tuck': `calc(${STAGE_WIDTH_CSS} * ${(60 / STAGE_W).toFixed(4)})` } as CSSProperties}>
      <FlowLines />
      <div aria-hidden="true" className="site-stage__glow" style={place('50%', CENTER.y + 20, 420)} />
      <div className="site-stage__mark" style={place('50%', CENTER.y, CENTER.s)}>
        <LogoMark size={64} />
      </div>
      {TILES.map(tile => (
        <div key={tile.label} className="site-tile" style={place(`${tile.x}%`, tile.y, tile.s)} title={tile.label}>
          <div className="site-tile__inner" role="img" aria-label={tile.label}>{tile.content}</div>
        </div>
      ))}
    </div>
  );
}

export function SiteHero({ authenticated }: { authenticated: boolean }) {
  return (
    <section id="top" className="site-hero">
      <div className="site-hero__copy">
        <p className="site-badge">
          <HugeiconsIcon icon={Coins01Icon} size={15} strokeWidth={1.75} />
          <span><strong>20 free credits a day</strong> · no card</span>
        </p>
        <h1 className="site-hero__title">Describe the form. <em>Intake builds it.</em></h1>
        <p className="site-hero__line">Check every question, then it lands in Google Forms or Typeform.</p>
        <div className="site-hero__actions">
          <Link className="site-button site-button--primary site-button--lg" to={startHref(authenticated)}>
            {authenticated ? 'Open Intake' : 'Start free'}
          </Link>
          <a className="site-button site-button--outline site-button--lg" href="#how-it-works">See how it works</a>
        </div>
      </div>
      <div className="site-hero__picture">
        <Stage />
      </div>
    </section>
  );
}
