// Builds the social card at public/og.png (1200 x 630).
// Run: npx tsx scripts/og-card.tsx   (needs Google Chrome; set CHROME_PATH to use another build)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import React, { type ReactElement } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Calendar03Icon, CheckListIcon, Clock01Icon, Location01Icon, Mail01Icon, Message01Icon, SmileIcon,
  SparklesIcon, StarIcon, ThumbsUpIcon, Ticket01Icon, Upload04Icon, UserIcon,
} from '@hugeicons/core-free-icons';
import { GoogleFormsLogo, PlannedProviderLogo, TypeformLogo } from '../src/web/components/ProviderLogos.tsx';

const INK = '#171614';
const ORANGE = '#ff5a1e';

type Bubble = { x: number; y: number; d: number; bg: string; fg?: string; art: ReactElement; ring?: boolean };

const icon = (glyph: typeof StarIcon) => <HugeiconsIcon icon={glyph} size="50%" strokeWidth={1.8} />;
// The wordmark is about 5.2 times wider than tall; size it to 62% of the circle so it never spills.
const typeform = (d: number) => <TypeformLogo height={Math.round((d * 0.62) / 5.2)} tone="mono" label={null} tight />;
const mono = (name: Parameters<typeof PlannedProviderLogo>[0]['name']) => <PlannedProviderLogo name={name} size="44%" />;

// The mark used in the site header, drawn large on the dark app tile.
const intakeMark = (
  <svg width="58%" height="58%" viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="17" r="8" fill={ORANGE} />
    <rect x="14" y="32" width="36" height="8.5" rx="4.25" fill="#fff" />
    <rect x="14" y="46" width="22" height="8.5" rx="4.25" fill="#fff" opacity=".5" />
  </svg>
);

// Live providers keep their brand colour; roadmap marks stay mono and muted (see ProviderLogos.tsx).
const bubbles: Bubble[] = [
  { x: 585, y: 378, d: 62, bg: '#fff', fg: '#7d7a75', art: mono('surveymonkey'), ring: true },
  { x: 688, y: 358, d: 94, bg: '#7248B9', fg: '#fff', art: <GoogleFormsLogo size="48%" tone="mono" label={null} /> },
  { x: 790, y: 336, d: 56, bg: INK, fg: '#fff', art: icon(Message01Icon) },
  { x: 872, y: 352, d: 94, bg: ORANGE, fg: '#fff', art: icon(CheckListIcon) },
  { x: 945, y: 296, d: 70, bg: INK, fg: '#fff', art: typeform(70) },
  { x: 1040, y: 318, d: 94, bg: '#ffcebc', fg: '#b23714', art: icon(StarIcon) },
  { x: 1146, y: 272, d: 92, bg: ORANGE, fg: '#fff', art: icon(SmileIcon) },
  { x: 1110, y: 352, d: 48, bg: '#fff', fg: '#7d7a75', art: mono('n8n'), ring: true },
  { x: 965, y: 386, d: 72, bg: '#fff', fg: INK, art: icon(Calendar03Icon), ring: true },
  { x: 1150, y: 410, d: 74, bg: '#ffcebc', fg: '#b23714', art: icon(Ticket01Icon) },
  { x: 786, y: 416, d: 62, bg: '#ffe7dd', fg: ORANGE, art: icon(Mail01Icon) },
  { x: 878, y: 462, d: 94, bg: '#fff', fg: '#7248B9', art: <GoogleFormsLogo size="46%" label={null} />, ring: true },
  { x: 716, y: 446, d: 54, bg: '#fff', fg: '#7d7a75', art: mono('googlesheets'), ring: true },
  { x: 1058, y: 428, d: 62, bg: ORANGE, fg: '#fff', art: icon(ThumbsUpIcon) },
  { x: 972, y: 468, d: 50, bg: '#fff', fg: '#7d7a75', art: mono('jira'), ring: true },
  { x: 528, y: 466, d: 92, bg: '#ff8760', fg: '#fff', art: icon(UserIcon) },
  { x: 628, y: 466, d: 78, bg: INK, fg: '#fff', art: typeform(78) },
  { x: 426, y: 492, d: 54, bg: INK, fg: '#fff', art: icon(Clock01Icon) },
  { x: 774, y: 516, d: 66, bg: '#fff', fg: ORANGE, art: icon(Upload04Icon), ring: true },
  { x: 1050, y: 506, d: 40, bg: '#ffe7dd', fg: '#b23714', art: icon(StarIcon) },
  { x: 1134, y: 492, d: 60, bg: '#ffad8f', fg: INK, art: icon(Location01Icon) },
  { x: 500, y: 548, d: 52, bg: '#fff', fg: INK, art: icon(Mail01Icon), ring: true },
  { x: 586, y: 578, d: 94, bg: '#7248B9', fg: '#fff', art: <GoogleFormsLogo size="48%" tone="mono" label={null} /> },
  { x: 676, y: 540, d: 92, bg: '#2b2826', fg: '#fff', art: intakeMark },
  { x: 744, y: 590, d: 56, bg: INK, fg: '#fff', art: icon(CheckListIcon) },
  { x: 844, y: 574, d: 94, bg: '#ffcebc', fg: '#b23714', art: icon(Calendar03Icon) },
  { x: 950, y: 558, d: 94, bg: INK, fg: '#fff', art: typeform(94) },
  { x: 1040, y: 584, d: 70, bg: '#fff', fg: '#7d7a75', art: mono('googlesheets'), ring: true },
  { x: 1138, y: 568, d: 94, bg: ORANGE, fg: '#fff', art: icon(SmileIcon) },
  { x: 420, y: 588, d: 72, bg: '#ffe7dd', fg: ORANGE, art: icon(ThumbsUpIcon) },
];

const card = (
  <html lang="en">
    <head>
      <meta charSet="utf-8" />
      <link href="https://api.fontshare.com/v2/css?f[]=satoshi@500,700&display=block" rel="stylesheet" />
      <style>{`
        * { box-sizing: border-box; margin: 0; }
        html, body { width: 1200px; height: 630px; overflow: hidden; }
        body { position: relative; background: #fcfaf6; font-family: 'Satoshi', sans-serif; color: ${INK}; }
        .site { position: absolute; left: 80px; top: 82px; font-size: 30px; font-weight: 700; color: #a8a49e; letter-spacing: -.01em; }
        .title { position: absolute; left: 80px; top: 136px; width: 960px; font-size: 52px; line-height: 1.22; font-weight: 700; letter-spacing: -.025em; color: #44423f; }
        .spark { position: absolute; left: 1000px; top: 96px; width: 62px; height: 62px; color: ${ORANGE}; }
        .tile { position: absolute; left: 80px; top: 410px; width: 140px; height: 140px; border-radius: 34px; background: ${INK};
          display: grid; place-items: center; box-shadow: 0 30px 60px -20px rgba(23,22,20,.35); }
        .b { position: absolute; display: grid; place-items: center; border-radius: 50%; transform: translate(-50%, -50%);
          box-shadow: 0 10px 24px -12px rgba(23,22,20,.35); }
        .b.ring { box-shadow: inset 0 0 0 1px #e9e4dc, 0 10px 24px -12px rgba(23,22,20,.25); }
        .b svg { display: block; }
      `}</style>
    </head>
    <body>
      <div className="site">Intake</div>
      <div className="title">Describe the form you need, and it's created for you</div>
      <div className="spark"><HugeiconsIcon icon={SparklesIcon} size={62} strokeWidth={1.8} /></div>
      <div className="tile">{intakeMark}</div>
      {bubbles.map((b, i) => (
        <div key={i} className={`b${b.ring ? ' ring' : ''}`}
          style={{ left: b.x, top: b.y, width: b.d, height: b.d, background: b.bg, color: b.fg }}>
          {b.art}
        </div>
      ))}
    </body>
  </html>
);

const dir = mkdtempSync(join(tmpdir(), 'intake-og-'));
const html = join(dir, 'og.html');
writeFileSync(html, `<!doctype html>${renderToStaticMarkup(card)}`);
const out = resolve('public/og.png');
const chrome = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
execFileSync(chrome, [
  '--headless=new', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1200,630',
  '--virtual-time-budget=5000', `--screenshot=${out}`, `file://${html}`,
], { stdio: 'ignore' });
console.log(`wrote ${out}`);
