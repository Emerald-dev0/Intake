/**
 * The public landing page.
 *
 * This is `src/marketing/MarketingHome.tsx`: the page that was live before the redesign. The
 * redesigned page is kept in `src/landing/` and is no longer routed; bringing it back is one line
 * here, plus its stylesheet in `main.tsx`. Its own stylesheets (`hero.css`, `home.css`) are
 * imported by `main.tsx` alongside this route, because without them the page has no layout at all.
 */
export { default } from './marketing/MarketingHome';
