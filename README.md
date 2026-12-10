<p align="center">
  <img src="public/og.png" alt="Intake: describe the form you need, then create it in Google Forms or Typeform" width="720">
</p>

<p align="center">
  <a href="https://intake-six-blue.vercel.app"><img alt="Visit Intake" src="https://img.shields.io/badge/intake-try_it_free-FF5A1F?style=for-the-badge"></a>
</p>

<p align="center">
  <a href="https://github.com/Emerald-dev0/Intake/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Emerald-dev0/Intake/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white">
  <img alt="Express" src="https://img.shields.io/badge/Express-000000?logo=express&logoColor=white">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-Neon-4169E1?logo=postgresql&logoColor=white">
  <img alt="Node 22" src="https://img.shields.io/badge/Node-22-5FA04E?logo=nodedotjs&logoColor=white">
</p>

<p align="center"><b>Describe the form you need. Intake builds it.</b></p>

Intake turns a sentence like "RSVP for our dinner: name, headcount, dietary needs" into a real Google Form or Typeform in your own account. You see the questions first, change anything in plain words, and nothing is created until you confirm. Intake can also edit Google Forms you already own, the same way.

## Quick start

```bash
npm install
cp .env.example .env
npm run dev
npm run dev:api
```

Open **http://localhost:5173**. The site runs on Vite and calls the API on port 3001.

Signing in, the database, AI and Google need a few settings: see **[.env.example](.env.example)** and **[docs/LAUNCH.md](docs/LAUNCH.md)**.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Runs the site with live reload |
| `npm run dev:api` | Runs the API and restarts it when code changes |
| `npm run typecheck` | Checks the types for the site and the API |
| `npm test` | Builds the site, then runs the tests |
| `npm run build` | Builds the site for production |
| `npm start` | Runs the API in production |
| `npm run db:migrate` | Creates the sign-in tables |
| `npm run db:migrate:intake` | Applies Intake's own migrations in `db/migrations` |
| `npm run preflight` | Checks the server settings without printing any secret |

## How it's built

One app, one repo. **Vite, React and TypeScript** for the site, **Express** for the API under `/api`, **PostgreSQL** for data and **Better Auth** for sign-in. The AI only proposes a form: every proposal is checked by Intake's own validators before anything reaches Google or Typeform, and the AI never sees anyone's tokens.

The API is TypeScript that Node runs directly, with no build step.

```text
src/
├── server/    starts the API and wires the modules together
├── modules/   the API, one folder per area (auth, forms, providers, ai, credits, billing, email…)
├── shared/    types and rules the site and the API both use
└── web/       the site and the signed-in app
db/            migrations
test/          tests
docs/          setup, deployment and provider guides
```

The site is hosted on Vercel and the API on Render. A form you create lives in your own Google or Typeform account, not in Intake.

## Contributing

1. Read **[RULE.md](RULE.md)**.
2. Create a branch named after the problem: `git switch -c fix/draft-retry-after-timeout`.
3. Commit short and sharp: `fix: stop a draft being created twice`.
4. Push and open a pull request. Never push to `main`.

## Docs

| | |
|---|---|
| [RULE.md](RULE.md) | The project rules (start here) |
| [docs/LAUNCH.md](docs/LAUNCH.md) | First deployment, step by step |
| [docs/PRODUCTION.md](docs/PRODUCTION.md) | Running it safely in production |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Vercel and Render settings |
| [docs/PROVIDERS.md](docs/PROVIDERS.md) | Connecting Google and Typeform |
| [docs/oauth-scope-audit.md](docs/oauth-scope-audit.md) | Every permission Intake asks for, and why |
| [docs/MAIL.md](docs/MAIL.md) | Email sending |
| [docs/release-manager.md](docs/release-manager.md) | Publishing the changelog |
| [db/README.md](db/README.md) | The database and its migrations |
