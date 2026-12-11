# Design

The landing page follows hush's layouts (hero, call to action) and Lumo's header, FAQ and page order, in Intake's own colours and Lumo's font. Words live in [TEXT.md](TEXT.md).

## Fonts

- Satoshi for everything, as in Lumo. It loads from Fontshare in `index.html`.
- Headlines are Satoshi bold with tight letter spacing, with one phrase in orange at most. No italics.
- Geist Mono for small labels.
- Never Fraunces or Inter. `scripts/check.ts` refuses Fraunces.

## Colours

Two ramps, built in OKLCH with even lightness steps and checked for contrast. Intake's orange is stop 500, unchanged. The orange warms toward yellow as it lightens and toward red as it darkens, so light tints never turn pink. The neutral is a warm grey taken from Intake's paper colour.

| Stop | Orange | Neutral |
|---|---|---|
| 50 | `#fff4f0` | `#fcfaf6` |
| 100 | `#ffe7dd` | `#f6f1e9` |
| 200 | `#ffcebc` | `#e9e4dc` |
| 300 | `#ffad8f` | `#d5d0c9` |
| 400 | `#ff8760` | `#a8a49e` |
| 500 | `#ff5a1e` | `#7d7a75` |
| 600 | `#d94719` | `#5d5a57` |
| 700 | `#b23714` | `#44423f` |
| 800 | `#8a2a13` | `#2b2826` |
| 900 | `#661f10` | `#171614` |
| 950 | `#3e1007` | `#0d0c0b` |

The tokens are `--orange-50` to `--orange-950` and `--neutral-50` to `--neutral-950` in `src/web/styles/base.css`. Components use the role tokens below, never the ramp directly.

| Role | Token | Value | Contrast |
|---|---|---|---|
| Page | `--site-bg` | neutral-50 | |
| Card | `--site-surface` | white | |
| Line | `--site-line` | neutral-200 | |
| Headline | `--site-ink` | neutral-950 | 19.6 on white |
| Body | `--site-body` | neutral-700 | 10.0 on white |
| Quiet text | `--site-muted` | neutral-600 | 6.8 on white |
| Button | `--site-brand` | orange-500 | |
| Text on button | `--site-on-brand` | neutral-950 | 6.3 |
| Orange text | `--site-accent-text` | orange-700 | 6.1 on white |
| Dark footer | `--site-dark` | neutral-950 | |
| Text on dark | `--site-on-dark` | neutral-100 | 17.4 |
| Quiet on dark | `--site-on-dark-muted` | neutral-400 | 7.9 |

Rules:
- White text never sits on orange-500 (3.1). Buttons use near-black text.
- Small orange text uses orange-700. Orange-600 is for headline words only (4.3, large text).
- neutral-500 (4.3 on white) is for large or decorative text, never body copy.

## Buttons

- Primary: pill, orange-500, near-black text, a faint light inner glow at the bottom (hush), 52px tall in the hero, 44px in the header.
- Secondary: pill, 1.5px border in neutral-950 at 70%, no fill.

## Layout and mobile

- Page width 1200px. Header 64px, full width, blends into the hero until you scroll.
- Pictures scale down as one piece on phones. Nothing is hidden or rearranged (hush).
- The phone menu opens full screen.
- Hero buttons stack full width on phones, side by side from 640px.
- Motion: elements rise in once, `cubic-bezier(0.22, 1, 0.36, 1)`, and everything stops under reduced motion.
