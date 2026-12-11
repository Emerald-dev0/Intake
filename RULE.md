# RULE.md

The rules for everyone who works on Intake: people and coding agents alike. Read this before your first change. Every pull request is reviewed against it.

**How rules work**
- Each rule has a stable id like `SEC-3`. Ids are never reused or renumbered. A retired rule is marked *Retired* and stays in place.
- To add or change a rule, open a pull request that edits this file and says why. The project owner approves rule changes.
- When rules seem to conflict, ask. Don't pick one quietly.
- If a script can catch a mistake, add the check to `scripts/check.ts` (or a type or a test) instead of only writing a rule.

---

## WORK: How we work

- **WORK-1** Ask before product, architecture or design decisions. Never quietly decide something unclear. Show the real trade-offs.
- **WORK-2** Do only what the task asks. No extra features, no drive-by refactors in the same change.
- **WORK-3** Confirm before anything hard to undo: breaking an API, a URL or data, deleting things, production changes.
- **WORK-4** If you're blocked or unsure, say so early. A question costs less than a wrong build.
- **WORK-5** When you finish, say what changed, what you tested, and what you didn't do or couldn't check.

## GIT: Branches, commits and reviews

- **GIT-1** Never commit or push to `main`. Always branch, commit, push and open a pull request.
- **GIT-2** Every change reaches `main` through a pull request with a green CI run and an approving review from someone who didn't write it.
- **GIT-3** Name the branch after the problem: `type/what-it-fixes`, lowercase words joined by dashes, at most 50 characters (`fix/draft-retry-after-timeout`). Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `security`.
- **GIT-4** Never name a branch after a tool, a person or a session (`claude/...`, `arena/...`, `codex-...`, `agent-...`), and never vague (`fix/update`, `wip`).
- **GIT-5** Commit messages are `type: what changed`, at most 72 characters, no full stop. Add a body after a blank line only when the why isn't obvious.
- **GIT-6** Never add an AI tool or agent as author or co-author. No `Co-authored-by` lines for any AI or bot and no "Generated with" footers, in commits or pull requests. The person who opens the pull request owns the change.
- **GIT-7** Pull requests are squash merged, so the title follows GIT-5. Delete the branch after.
- **GIT-8** Keep pull requests small and about one thing. If the description needs the word "also", it's probably two.
- **GIT-9** Never commit secrets, `.env` files, build output (`dist/`) or local tool state (`.vercel/`, `*.tsbuildinfo`).
- **GIT-10** Never force push to `main` or a shared branch. Never skip the hooks with `--no-verify`; if a check is wrong, fix the check.

## DOC: Changelog and documentation

- **DOC-1** Every piece of work gets an entry in `CHANGELOG.md` under "Unreleased": what changed and why, in plain words.
- **DOC-2** When an API, a data format or a setting changes, update its doc in the same pull request.
- **DOC-3** New environment variables go in `.env.example` with a one-line note, and in `render.yaml` when the API needs them.
- **DOC-4** Keep docs true. If you notice one is wrong, fix it or flag it. Never commit agent briefs, scratch plans or generated previews to `docs/`.
- **DOC-5** Keep this file current. A correction from the owner, a new kind of review finding or a lasting decision becomes a rule in the same pull request. `CLAUDE.md` stays short and points here.

## TEXT: Writing

- **TEXT-1** Text a person reads is plain, warm and short. No em dashes, no hype words ("seamless", "unlock", "elevate"), no filler.
- **TEXT-2** People using Intake never see how it works inside: no internal roles, pipelines, model or vendor names.
- **TEXT-3** Use the same word for the same thing everywhere ("form", "draft", "provider", "credit").

## ERR: Errors

- **ERR-1** Every error a person sees says what happened and what to do next, in one or two plain sentences. Never blame the person; avoid "invalid", "failed", "denied".
- **ERR-2** Never show raw errors: no stack traces, SQL, status codes, file paths, provider names or internal ids.
- **ERR-3** The API returns errors as `{ ok: false, error: "machine_code", message: "Plain sentence." }`.
- **ERR-4** Mask every error from Google, Typeform, the AI provider, email or the database at the module boundary. The API has a catch-all so nothing unhandled leaks.
- **ERR-5** Log the technical detail on the server as one JSON line with a request id. Log error names and codes, never error messages (database errors repeat emails and token hashes). Never log secrets, tokens, codes or form contents.
- **ERR-6** Sign-in and reset messages never reveal whether an account exists.

## ARCH: Architecture

- **ARCH-1** Intake is a modular monolith: one codebase, one API deploy and one site deploy. No microservices without approval.
- **ARCH-2** The code has four layers, and imports only go one way:
  - `src/shared/` holds types, parsers and rules both sides use. It imports nothing from the other layers.
  - `src/modules/<area>/` is the API, one folder per business area (auth, forms, providers, ai, credits, billing, email, ...). It never imports `src/web`.
  - `src/server/` starts the API and wires the modules together.
  - `src/web/` is the site and the signed-in app. It never imports `src/modules` or `src/server`.
- **ARCH-3** No circular imports between modules. When two modules need the same thing, it moves down into a smaller module (like `plans`) or into `src/shared`.
- **ARCH-4** Business logic stays out of React components and route handlers.
- **ARCH-5** Every AI call goes through `src/modules/ai`. The model only proposes: its output passes Intake's validators and the target provider's planner before anything is created, and it never sees OAuth tokens.
- **ARCH-6** Content that changes (releases, plans, prices) comes from the database, not from code. Code holds defaults only.
- **ARCH-7** Follow the existing patterns before adding a new one. No abstraction without a real use.

## CODE: Code quality

- **CODE-1** TypeScript only. No `.js`, `.mjs` or `.jsx` files in `src/`, `db/` or `scripts/`.
- **CODE-2** TypeScript stays strict. Never `any`, `as any`, `@ts-ignore` or `@ts-nocheck` to make something compile.
- **CODE-3** Node runs the API's TypeScript directly, so: relative imports end in `.ts` or `.tsx`, type-only imports use `import type`, and no syntax that needs compiling (enums, namespaces, `constructor(readonly x)`). `tsconfig.json` enforces this with `verbatimModuleSyntax` and `erasableSyntaxOnly`.
- **CODE-4** Comments are rare. Write one only when the code can't say it: a security reason, a non-obvious constraint, or a workaround and its cause. Never narrate what code does, never leave commented-out code.
- **CODE-5** No TODOs, placeholders, dead code or unused files in merged code.
- **CODE-6** Simple, readable code with names that explain intent. Small focused functions and files. No duplicated logic.
- **CODE-7** Source files are plain UTF-8 text. Write control characters as escapes (`\x00`), never as raw bytes.

## DATA: Dependencies, data and migrations

- **DATA-1** Never add or upgrade a dependency without approval. Prefer what Node and the existing code already give.
- **DATA-2** Validate everything from outside: requests, webhooks, OAuth replies, provider replies and AI replies.
- **DATA-3** Every database change is a new numbered file in `db/migrations`, committed with the code that needs it. Never edit a migration that has been applied anywhere.
- **DATA-4** Migrations must not break the running app: add before you remove, never drop data without approval.
- **DATA-5** Production migrations are applied on purpose, after the owner approves, and the pull request says so.
- **DATA-6** Add an index only for a real query in the code, or to keep a foreign key's deletes fast. Every index slows every write to its table. Tables of a few hundred rows get none.
- **DATA-7** Index or drop on a live table with `CREATE/DROP INDEX CONCURRENTLY`, in a migration whose first line is `-- intake:no-transaction`. Every statement in such a file must be safe to run twice (`IF EXISTS`, `IF NOT EXISTS`).
- **DATA-8** Every table that grows with traffic (events, webhooks, logs, drafts) has a cleanup that deletes old rows. Say the period in `docs/DATABASE.md`.
- **DATA-9** Money records outlive the account: payment tables reference `"user"` with `ON DELETE SET NULL`, never `CASCADE`.
- **DATA-10** Migrations change the schema. Content (release notes, copy) is written in the app, never shipped in a migration.

## SEC: Security

- **SEC-1** Secrets live in `.env` locally and in the host's secret settings in production. Never in code, logs, chat, issues or pull requests. If one leaks, rotate it and tell the owner.
- **SEC-2** Never trust the frontend. Credits, plans, prices, roles and which provider a draft targets are decided on the server.
- **SEC-3** Deny by default: every API route needs a session unless it is on the public list.
- **SEC-4** Signing in to Intake and connecting Google or Typeform are separate grants. Provider tokens are encrypted, scoped to one user, and never sent to the browser or the model.
- **SEC-5** Ask providers for the narrowest scopes that work. A new scope is added to `docs/oauth-scope-audit.md` in the same pull request.
- **SEC-6** Every public POST has an origin check, a rate limit and a body size limit. Anything expensive a visitor can trigger also has a concurrency cap.
- **SEC-7** Redirects go through one allowlist helper. Email links come from `BETTER_AUTH_URL`, never from request headers.
- **SEC-8** Webhooks verify the signature and handle each delivery once.
- **SEC-9** Outside calls (Google, Typeform, AI, email, GitHub) have timeouts and bounded response sizes.
- **SEC-10** The server refuses to start in production with missing or weak secrets (`npm run preflight` checks them).

## TEST: Testing and done

- **TEST-1** Every changed behaviour gets tests, including edge cases. A bug fix comes with a test that would have caught it.
- **TEST-2** Tests check behaviour, not the wording of source files. Never assert on a file's text with `readFile` and a regex.
- **TEST-3** Tests never call real AI providers, Google, Typeform or email, and never touch production data. Use the fakes in `test/helpers`.
- **TEST-4** Before asking for review, run `npm run check`, `npm test` and `npm run build`, and say in the pull request what ran.
- **TEST-5** Check UI changes in a real browser at phone and desktop widths.

## UI: Design

- **UI-1** One design system. Fonts are Satoshi (loaded from Fontshare, as in Lumo) and Geist Mono. Never Fraunces or Inter. Text on the orange brand colour (buttons, chips) is always white, never black (`--site-on-brand: #fff`, enforced by `scripts/check.ts`). A focus style never changes border-radius (`scripts/check.ts` enforces it). Icons are Hugeicons only: never Lucide, never another icon set, never emoji as icons. Provider logos use the provider's own mark.
- **UI-2** Use the colour tokens in `src/web/styles/base.css`; don't hardcode new colours. No purple gradients, no glassmorphism, no generic AI-looking layouts.
- **UI-3** Reuse components before creating new ones.
- **UI-4** Every screen works on phones and desktops with no sideways scrolling.
- **UI-5** Accessible: real buttons and labels, keyboard support, visible focus, enough contrast.

## AGENT: Coding agents

- **AGENT-1** Agents follow every rule in this file, the same as people.
- **AGENT-2** Agents commit, push, deploy or change production settings only when a person asks in that conversation.
- **AGENT-3** Agents never add themselves as authors (GIT-6) or name branches after themselves (GIT-4).

---

**Done means:** it follows these rules, fits the architecture, `npm run check`, the tests and the build pass, `CHANGELOG.md` and the docs are updated, and nothing unrelated is in the change.
