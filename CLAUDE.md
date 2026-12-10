# Intake

Turns a plain description into a real Google Form or Typeform in the user's own account, after they review and confirm it. Vite + React site on Vercel, Express API on Render, PostgreSQL (Neon), Better Auth.

**Read `RULE.md` before any change.** Every pull request is reviewed against it.

## Commands

- `npm run dev` and `npm run dev:api`: the site on http://localhost:5173 and the API on 3001
- `npm run check`: types plus the code rules in `scripts/check.ts` (`npm run check:rules` runs only the rules and needs no install)
- `npm test`: builds the site, then runs every test in `test/`
- `npm run build`: the production site
- `npm run db:migrate` then `npm run db:migrate:intake`: Better Auth tables, then Intake's migrations

## Map

- `src/server/`: starts the API (`index.ts`) and `preflight.ts`; settings are read in `src/modules/config`
- `src/modules/<area>/`: the API, one folder per business area. Routes, service and store live together.
- `src/shared/`: types, parsers and content both the site and the API use
- `src/web/`: the site (`marketing/`), the signed-in app (`app/`), the admin console (`admin/`), styles
- `db/migrations/`: numbered SQL, applied in order by `db/migrate.ts`
- `test/`: tests and fakes (`test/helpers/` has the Google Forms emulator)
- `scripts/check.ts`, `scripts/git/`, `.githooks/`: the rule checks and git hooks

## Traps

- Node runs the API's TypeScript directly (no build step). Relative imports need `.ts`, type-only imports need `import type`, and enums or `constructor(readonly x)` break at startup.
- `tsx` is only for tests, because some tests render React components.
- Signing in to Intake and connecting Google or Typeform are two separate grants with two separate Google Cloud clients.
- Never edit an applied migration in `db/migrations`; add the next number. To change indexes on a live table, start the file with `-- intake:no-transaction` and use `CONCURRENTLY` (RULE.md DATA-7). `docs/DATABASE.md` explains every table and index.
- The AI only proposes a form. Its output must pass the validators in `src/modules/forms` and the provider's planner.
- `GOOGLE_PICKER_API_KEY` is public by design and is served at runtime, never bundled.

## Before you finish

Run `npm run check`, `npm test` and `npm run build`. Add a `CHANGELOG.md` entry. If you fixed a kind of mistake a script could catch, add it to `scripts/check.ts`.
