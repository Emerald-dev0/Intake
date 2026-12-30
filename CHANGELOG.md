# Changelog

What changed in the code, in plain words. The product changelog people read lives on the site.

## Unreleased

- Fixed the audit ship blockers. The Bachs webhook now refuses everything until Bachs is configured with a signing secret, and oversized webhook bodies are turned away before signature checks. AI operation keys are bound to the account, operation type and request content, so a paid key cannot be reused for different work free. Developer form proposals charge before the form is saved and one proposal can only make one form, even on concurrent retries (migration `052`). Manual editing keeps a local copy with debounced saving, stays open after saving, and Create saves first or stops with a plain message instead of shipping the old draft. Typeform edit drafts can save (migration `051`), credits are charged only after the draft saves, and the Typeform edit compiler rebuilds its index after adds and moves and checks the result against the planned state. Insights and Sheets routes are reachable with their own JSON parsing and origin checks, and the spreadsheet chooser is off until it can run without sending a Google token to the browser; creating a new spreadsheet still works. Credit packs now grant spendable credits that do not expire, subscriptions stop counting at period end or when past due or canceled, refunds revoke what they paid for, and repeated billing webhooks cannot extend Pro or grant twice (migration `053`). Paid billing stays off.
- Rebuilt the workspace frame after Beyond Social: a floating sidebar that narrows to icons, with search, New form, Update a form, Library, Developers, your saved chats, a credits card and an account menu with the theme switch. Phones get a drawer.
- Create and update are now separate pages (`/app/forms` and `/app/forms/edit`) instead of tabs.
- Account, Plan and billing, and Connections moved into Settings (`/app/settings/...`). The old addresses redirect and keep their query string, so emails, OAuth and checkout returns still land.
- Dark mode now only applies inside the workspace and admin. The landing and other public pages are always light. A test checks both the first-paint script and the workspace hook.
- Moved the app from `apps/landing` to the repo root and split it into layers: `src/server`, `src/modules` (one folder per area), `src/shared` and `src/web`. Imports only go one way, and there are no circular imports between modules.
- The API now runs on plain Node, which reads TypeScript directly. `tsx` is only used by the tests.
- Removed the demo video, music files, an agent brief for another repo, old phase reports, agent planning docs, the unrouted landing redesign, the demo-reel recorder, unused HTML pages and generated email previews.
- Added `RULE.md`, `CLAUDE.md`, git hooks and `scripts/check.ts`, which CI also runs.
- Cut comments from about 6,800 lines to about 850. What's left explains a security reason, an outside API's quirk or a workaround. No code changed.
- Broke the circular imports: plan settings moved to `src/modules/plans`, server settings to `src/modules/config`, and the AI request context to `src/modules/ai`.
- Removed the `as any` casts on billing requests. The subscription renewal no longer passes a `plan` field that both stores ignored.
- `scripts/create-reviewer` is TypeScript now, no longer closes the database twice, and no longer logs whole error objects.
- Two analytics regexes had raw control bytes in the source; they are written as escapes now.
- Rewrote the README to be short, with setup, scripts and the code map.
- Reviewed the whole database (`docs/DATABASE.md`). Migration `050_schema_cleanup.sql` drops 34 indexes that no query used, adds 4 that match real queries (a BRIN index for page views), drops the unused `billing_reminder` table and the leftover legacy AI table, makes `credit_ledger.bucket` NOT NULL, and keeps payment records when an account is deleted. AI calls now write 2 indexes instead of 7.
- `db/migrate.ts` can run a migration one statement at a time (first line `-- intake:no-transaction`), so indexes are built and dropped without locking the live site.
- One HTML page, `index.html`, with its title and descriptions written out like Lumo's. `pricing.html` and `private.html` are gone: the pricing page sets its own title, and private pages get `noindex` from a Vercel header. The fonts load once, from the bundled packages, not also from Google Fonts. The Vite config went from 362 lines to 33. `index.html` also pointed at the pre-move `/src/main.tsx`, which is fixed.
- The database is the only copy of the changelog. The 835-line list of releases in code and the build-time page generator are gone. The API serves each release page (the site's `index.html` with that release's title, description and card), `sitemap.xml`, `robots.txt` and `llms.txt`, so a release published today shows up in previews and the sitemap without a rebuild.
- No em dashes anywhere outside the applied migrations: about 550 replaced across code, emails, AI prompts, docs and tests. `npm run check:rules` now fails on a new one in any text file.
- Removed tests for code that no longer exists and tests that read source files as text. The sign-in client's "never store tokens" test became a `check.ts` rule.
- `npm test` builds the site itself instead of relying on a `pretest` hook, so it also works where npm runs with `ignore-scripts` on.
- The developer usage route took its time from the real clock while the service used its own, so the 30-day window and the counts could disagree. Both now use the service's clock.
- Four more error classes used `constructor(readonly x)`, which plain Node can't run. The compiler now catches it (`erasableSyntaxOnly`), and so does `check.ts`.
- `tsconfig.server.json` now type-checks `scripts/git` and the TypeScript tests too.
- New route tests for the release pages, sitemap, robots and `llms.txt`.
- Trimmed the tests from 1,161 to 876 and about 25,000 to 18,000 lines: duplicates merged into tables, repeated setup moved into small helpers, wording-only checks dropped. Every security, ownership, idempotency and data-loss test stays. No covered line was lost.
- New landing page in `src/web/site`: Lumo's header, hush's hero (a picture that shrinks as one piece on phones), and a footer where the call to action is laced to the footer with a real-looking shoelace. The lace only moves while you hold it. Words are in `docs/TEXT.md`; colours, two OKLCH ramps checked for contrast, are in `docs/DESIGN.md`.
- The old home page sections are no longer on `/`. Their files stay until the next sections (problem, how it works, features, pricing, FAQ) are rebuilt.
- The home page no longer shows a loader when it opens: it loads with the first page instead of separately.
- New FAQ section on the home page, styled after Lumo: seven short questions, one answer open at a time.
- New pricing section on the home page, styled after Lumo: Free, Pro and credit packs. Prices and credit amounts come from the shared plan list, so they can't drift from the pricing page.
- New How it works section on the home page, styled after Lumo: three steps, each with a real-looking product screen (an iPhone with the prompt, the draft, and the finished Google Form).
- The site now uses Satoshi, Lumo's font, for all text. Fraunces and Geist (sans) are removed, and `scripts/check.ts` refuses Fraunces.
- How it works pictures now share one top line, as in Lumo.
- New Features section on the home page, styled after Lumo: seven real features with product screens, including Intake MCP marked Pro and coming soon.
- Sign-in, sign-up, password reset and email check pages now use Lumo's auth layout: wordmark top left, one centred 400px column, 48px fields and buttons, show/hide password. The old dark two-column auth styles are removed.
- New Problem and solution section after the hero, from ECOVEST, quoting Daniel's own words from his waitlist letter. A test keeps the quote word for word.
- Auth pages load with the site (no wait), Continue with Google always shows, and the main auth button text is white.
- Fields and buttons no longer change their corner shape when focused. `scripts/check.ts` now refuses focus styles that set border-radius.
- Auth fields get a thin 1px light-orange rim when focused, and the note under Continue with Google is removed.
- Text on orange buttons is white across the site. RULE.md UI-1 and `scripts/check.ts` now require it.
- Moving between the home page, Log in, Create an account and Forgot password no longer reloads the page (no blink). `scripts/check.ts` refuses plain links between app pages there.
- Terms, Privacy, Trust, Pricing, Changelog and Developers now use Lumo's page layout: the site header, a warm title band, one reading column with an "On this page" box on the legal pages, and the same shoelace footer as the home page. The old dark page wrapper and `pricing.css` are removed, and the Pro email sign-up form is gone from Pricing.
- New social card (`public/og.png`): the headline on the left with the Intake app tile, and a cluster of round Google Forms, Typeform and form-type icons on the right. Roadmap tools (Google Sheets, SurveyMonkey, Jira, n8n) stay grey. Rebuild it with `npx tsx scripts/og-card.tsx`.
- The Developers page is rebuilt in the new page style: short cards for what you stop building, a real embed snippet, a status board grouped into works today, being built and not promised, and the questions. A stray `cta=` that showed as text on the page is gone.
- Removed the old home page code nothing loaded anymore (`MarketingHome`, `HomeSections`, `HeroFlow`, `MarketingChrome`, `MarketingIndex`, `MobileActionBar`, `NotifyForm`, `ThemeSwitch`, `useSmoothScroll` and unused hooks), plus about 3,200 lines of their CSS (`hero.css`, `home.css`, `privacy.css` and half of `marketing.css`). A new test, `test/no-dead-web-files.test.mjs`, fails when any file in `src/web` is not loaded by the app.
