# Database workflow

Better Auth manages the Intake login schema on Neon PostgreSQL. Provider connections are separate tables and are not login accounts.

From the repo root, with a real `DATABASE_URL` and the other required auth variables:

1. `npm run db:migrate`: Better Auth creates or updates `user`, `session`, `account` (email credentials), and `verification`.
2. `npm run db:migrate:intake`: applies `db/migrations/*.sql` after the `"user"` table exists. It is idempotent: each file is applied once, in order, inside a transaction, and recorded.
   - `001_provider_connections.sql` creates `provider_connection` and `provider_oauth_transaction`.
   - `002_forms.sql` creates `form`: one row per form Intake created in a connected provider account.
   - `003_form_drafts.sql` creates `form_draft`: a validated, user-owned current specification, optimistic revision version and atomic one-shot creation claim. No conversation transcript or credentials.
   - `004_form_edit_drafts.sql` creates `form_edit_draft`: server-owned edit snapshots and optimistic one-shot confirmation state for existing-form revisions.
   - `005_form_library.sql` extends `form` with `description`, `source` (`'created'` or `'imported'`), `last_synced_at`, `archived_at`, relaxes NOT NULL on `specification` for imported forms, and adds `form_user_library_idx`.
   - `006_production_hardening.sql` creates hashed-subject distributed abuse counters and enforces that an edit draft's referenced form record belongs to the same user. It is additive but deliberately validates historical ownership; use the read-only preflight in [`../PRODUCTION.md`](../docs/PRODUCTION.md) before release.
   - `007_ai_credits.sql` creates `user_entitlement` (plan, subscription status, billing period), `credit_ledger` (the immutable source of truth for grants and consumption, with partial unique indexes for one grant per period and one charge per operation and bucket) and `ai_operation` (one usage row per logical AI operation: provider, model, tokens, latency, outcome, error category, credits charged). It is additive and creates no rows for existing users; the first credit read or operation issues that period's grants.

`credit_ledger` is append-only: every `daily_grant`, `monthly_grant`, `ai_consumption`, `manual_adjustment` and `expiration` row is signed and keeps its bucket and period key, consumption rows keep the operation key and type, and there is no update or delete path in the store. A charge locks the user's `user_entitlement` row in one transaction, so concurrent requests cannot race a read-modify-write or drive a balance negative. `ai_operation` stores no prompt text, no model output and no provider credentials, only which operation ran, how it went and what it cost. The browser reads the five-field projection from `GET /api/credits`; it never selects these tables. See `src/modules/credits/README.md`.

   - `022_release_manager.sql` creates the Release Manager schema: `release` (one public announcement, with a permanent slug), `release_source` (the pull request, commit, release or deployment a release came from), `release_audit` (append-only record of administrative actions), `release_checklist_item` (the administrator's answers to the manual readiness checks) and `release_webhook_event` (processed GitHub delivery ids, so a repeated delivery is ignored). It also seeds the releases that predate the Release Manager, so every shipped entry has a permanent URL. It is additive and safe to roll back by dropping those five tables; the public changelog then falls back to the notes bundled with the site.

   - `023_release_depth.sql` gives a release two more columns, `highlights` (what changed, in a few lines) and `audience` (one line naming who it is for), and rewrites the shipped release notes so the stored copy matches the copy the site ships. Both columns are optional; a release without them renders as it did before.
   - `024_release_developers_page.sql` seeds the changelog entry for the public Developers page, so the page and the changelog agree from the first request.
   - `025`–`026` create the developer workspace: `dev_project`, `dev_form`, `dev_form_version` and `dev_submission`, with the ownership, the published version and the submission limits the server enforces. `027`–`030` add the form builder, the response inbox and the release summaries. `031`–`035` add the usage counters, the notification preferences and the remaining changelog entries.
   - `036_release_changelog_card.sql` seeds the changelog entry for the changelog cards and documents, so the page and the changelog agree from the first request.
   - `037_release_the_mail_reads.sql` seeds the changelog entry for the email changes: no social row, a provider notice that names the provider, and a card whose details line up.
   - `038_release_intake_for_developers.sql` seeds the single release that covers the whole developer platform shipped today: the problem, the solution and how to use it.
   - `039_dev_form_source_operation_key.sql` adds one nullable column to `dev_form`: `source_operation_key`, the AI operation that wrote the form. It makes a retried proposal land on the same form instead of a second copy of it. Forms made by hand, and every form made before this migration, keep a null value and behave exactly as they did. Rollback: `ALTER TABLE dev_form DROP COLUMN source_operation_key;`.
   - `040_release_describe_a_form_in_a_sentence.sql` seeds the changelog entry for writing a hosted form from one sentence.
   - `041_release_every_release_opens.sql` seeds the changelog entry for the changelog answering at every address a release is served from.
   - `042_provider_oauth_transaction_context.sql` adds two nullable columns to `provider_oauth_transaction`: `requested_scopes` (the scopes an in-flight authorization asked for) and `return_to` (the page the person is sent back to). Both are additive: an authorization started before this migration simply has neither, and the callback falls back to the provider's base scopes and the default landing page. No connection, grant or scope changes. Rollback: `ALTER TABLE provider_oauth_transaction DROP COLUMN requested_scopes, DROP COLUMN return_to;`.
   - `043_release_ask_for_response_reading.sql` seeds the changelog entry for the optional response permission and the one button that grants it.
   - `044_release_plainer_words.sql` rewrites the existing changelog entry that read like a release note written by a machine.
   - `045_form_sheet_sync.sql` creates the two tables the Google Sheets sync needs: `form_sheet_sync` (one row per form: destination, tab id and title, header signature, status, cursor, counters, last error, schedule and lease) and `form_sheet_row` (`sync_id`, `response_id`, and nothing else). Neither holds an answer, a respondent email or a token; both are deleted with the form. They are coordination state, not a response store: the spreadsheet is the record of what has been written, and every run reads the destination's Response ID column before appending. Rollback: `DROP TABLE form_sheet_row; DROP TABLE form_sheet_sync;`. No form, response or spreadsheet is touched.
   - `046_release_sheets_sync.sql` seeds the changelog entry for spreadsheet syncing.
   - `047_sheet_sync_destination.sql` adds two columns to `form_sheet_sync`: `destination` (`created`, the file Intake made, or `selected`, one the person picked in Google's chooser; NOT NULL, default `created`, so every Phase C row is correctly labelled without being touched) and `spreadsheet_title` (nullable, 1–200 characters; a display name only). Both are additive and no other table changes: a selected destination is the same row, the same cursor and the same ledger, so there is still exactly one destination per form. Rollback: `ALTER TABLE form_sheet_sync DROP COLUMN spreadsheet_title, DROP COLUMN destination;`. The sync keeps running on the spreadsheet it already has, and the panel simply stops distinguishing the two kinds.

   - `050_schema_cleanup.sql` drops 34 unused indexes, adds 4, drops `billing_reminder` and the legacy AI table, and makes payment records survive account deletion. It starts with `-- intake:no-transaction`, so the runner sends it one statement at a time and indexes change `CONCURRENTLY`. It is safe to rerun. See [`../docs/DATABASE.md`](../docs/DATABASE.md).

**Deployment order for 039, 040, 041, 042, 045, 046 and 047.** Apply 045 then 047 before the
deployment that ships spreadsheet syncing (047 requires 045; the routes answer `503` without the
tables, and connecting an existing spreadsheet writes `destination` and `spreadsheet_title`).
Apply 045 before the deployment that ships spreadsheet syncing: the routes answer `503` until the tables exist, and the worker does not
start without them. Apply 046 whenever the changelog entry should exist in the database rather than
only in the notes bundled with the site. Apply 039 before or with the deployment that introduces the
AI proposal endpoint, and 040 and 041 whenever the changelog entries should exist in the database
rather than only in the notes bundled with the site. Apply 042 before or with the deployment that
adds the optional Google response-reading permission, so an authorization started by that deployment
records what it asked for and where to return. The server does not depend on the order: it
checks for `dev_form.source_operation_key` at runtime and writes the column only when it is there, so a
deployment that runs before 039 forgets the operation key instead of failing, and a deployment that
runs before 040 or 041 still serves those entries from the bundled notes. A deployment that runs before
042 still grants the permission and unions the scopes; only the requested-scope record and the
return trip fall back to their defaults. Apply 039 as soon as possible
so a retried proposal lands on the same form.

`npm run db:generate` writes a reviewable Better Auth SQL snapshot to `db/auth.sql`. It does not apply it, and it does not include Intake provider tables. Do not point Better Auth at the provider tables.

No migration was applied in the cloud agent environment: no Neon connection was provided. Do not claim the database is initialized until both commands succeed against the real project.

Provider tokens are stored only as application-level ciphertext (`access_token_ciphertext`, `refresh_token_ciphertext`). Queries that serve the browser must not select those columns into a client response. Ownership is `user_id` referencing `"user"(id)` with `ON DELETE CASCADE`, and one connection per provider per user (`UNIQUE (user_id, provider)`).

Forms are recorded in `form`: `user_id` references `"user"(id)` with `ON DELETE CASCADE` (ownership), with the provider, the external account id, the provider form id (`UNIQUE (provider, provider_form_id)`), title, edit and responder URLs, status (`created` or `incomplete`), the request id, and the specification that produced the form. The provider stays the source of truth: the table holds no credentials and no respondent data. Queries that list forms for the browser select named summary columns only, never the specification or the external account id. Deleting a user removes their `form` rows but not the forms in Google; Intake has no Drive scope with which to delete them. See `src/modules/forms/README.md`.

Proposed forms are in `form_draft` under the same Intake user id. The draft API returns **that user's** specification for review, but never exposes another user's draft, connection or provider account id. Revision and confirmation use `user_id` plus version/status predicates. A successful or ambiguous attempt is never reset for a blind retry; an unfinished `creating` state after a crash needs manual investigation. See `src/modules/forms/interpretation/README.md`.
