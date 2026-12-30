# Database review

A full read of every migration in `db/migrations` (001 to 049) and every query in the code. The index and table changes ship in `050_schema_cleanup.sql`. It was tested on a local Postgres 16 copy of the full migration chain, run twice in a row, but it hasn't been applied to production yet.

## What's there

- **38 Intake tables** plus Better Auth's 4 (`user`, `session`, `account`, `verification`).
- **73 indexes** on top of the primary keys and unique constraints.
- **50 migration files.** 20 of them only insert or rewrite changelog text, and one (`007_ai_operations.sql`) is `SELECT 1`.

| Area | Tables |
|---|---|
| Providers | `provider_connection`, `provider_oauth_transaction` |
| Forms | `form`, `form_draft`, `form_edit_draft`, `form_sheet_sync`, `form_sheet_row` |
| Credits and AI | `user_entitlement`, `credit_ledger`, `ai_operation` |
| Billing (not live) | `billing_customer`, `billing_subscription`, `billing_payment`, `billing_credit_purchase`, `billing_webhook_event`, `billing_reminder`, `billing_settings` |
| Email | `email_delivery`, `email_suppression`, `email_webhook_event`, `user_sign_in_marker` |
| Waitlist and updates | `waitlist`, `waitlist_launch_send`, `update_subscription` |
| Releases | `release`, `release_source`, `release_audit`, `release_checklist_item`, `release_webhook_event` |
| Developer platform | `dev_project`, `dev_form`, `dev_form_version`, `dev_submission`, `dev_usage_daily`, `dev_notification_preference` |
| Admin and site | `admin_mail_send`, `site_events`, `api_rate_limit` |

## The big problems

1. **Too many indexes on the busiest tables.** Every index is written on every insert and update, so it costs latency and storage on every request, not only on reads.
   - `ai_operation` has 7 indexes. Every AI call writes all 7, but only 2 serve a real query.
   - `site_events` gets a row on every page view and has 3 indexes on `day`. Every query filters on `created_at`, so none of the 3 is used and each dashboard query scans the whole table.
2. **Tables that grow forever.** Nothing ever deletes old rows from `site_events`, `email_delivery`, `email_webhook_event`, `billing_webhook_event`, `release_webhook_event`, `form_draft` or `form_edit_draft`. Every AI interpretation leaves a draft with the full form in it.
3. **No way to delete an account.** No code deletes a user. Email addresses also stay in `email_delivery` after they're no longer needed.
4. **Two sources of truth for a person's plan.** `user_entitlement` and `billing_subscription` both say what plan someone is on. Lumo keeps one subscription row per person.
5. **Money records are deleted with the account.** `billing_payment` and `billing_credit_purchase` use `ON DELETE CASCADE`. Lumo keeps payments when an account is deleted and only clears the person from them (`ON DELETE SET NULL`).

## Indexes: keep, drop, add

The rule we use: an index stays only if a real query in the code uses it, or if it's needed to make deletes fast on a foreign key. Small tables (a few hundred rows) get no extra indexes, because Postgres reads them faster without one.

**Drop (34), because no query uses them or another index already covers them:**

| Table | Indexes to drop | Why |
|---|---|---|
| `ai_operation` | `outcome_idx`, `operation_created_idx`, `outcome_created_idx`, `model_created_idx`, `user_idx` | Admin filters on a few hundred rows a day. `created_at_idx` and the unique `(user_id, operation_key)` cover every query. |
| `site_events` | `day_idx`, `kind_day_idx`, `country_day_idx` | No query filters on `day`. Replaced by one small BRIN index (below). |
| `provider_connection` | `status_idx`, `authorized_idx`, `status_updated_idx` | At most 3 rows per person. The unique `(user_id, provider)` covers every app query. |
| `credit_ledger` | `user_idx`, `purchased_idx` | `balance_idx` starts with `user_id` and covers both. |
| `billing_*` | `customer_user_idx`, `subscription_status_idx`, `payment_status_idx`, `payment_purpose_idx`, `credit_purchase_status_idx`, `webhook_event_provider_event_idx`, `webhook_event_created_idx`, `reminder_user_idx` | Two copy a unique constraint exactly; the rest no query uses. |
| `email_delivery` | `type_created_idx` | The type report filters on `created_at` and uses `created_idx`. |
| `email_webhook_event` | `received_idx` | Only a support script reads this table, and it reads all of it. |
| `form` | `updated_at_idx` | Written on every form update for one admin feed. |
| `release` | `status_idx`, `published_idx`, `author_idx` | Under 100 rows. `published_idx` also doesn't match the query's sort, so it was never used. |
| `dev_form_version` | `form_idx` | Same columns as the unique `(form_id, version)`. |
| `dev_form` | `source_operation_idx` | No query looks rows up by it. |
| `dev_usage_daily` | `day_idx` | The primary key `(project_id, day)` covers the queries. |
| `waitlist_launch_send` | `campaign_idx` | The query looks up by `(waitlist_id, campaign)`, which is the primary key. |
| `admin_mail_send` | `created_idx` | A handful of rows. |
| `form_draft` | `user_created_idx` | The list sorts by `updated_at`, so this one is never used (replaced below). |
| `form_edit_draft` | `user_created_idx` | Lookups are by id (replaced below). |

**Add (4):**

| Table | Index | Why |
|---|---|---|
| `site_events` | BRIN on `created_at` | Rows arrive in time order, so a BRIN index is a few kilobytes, costs almost nothing to write, and serves every dashboard range query. |
| `form_draft` | `(user_id, updated_at DESC)` | Matches the draft list query exactly. |
| `form_edit_draft` | `(form_record_id)` where not null | Deleting a form has to find its edit drafts to clear the link. |
| `billing_payment` | unique `provider_transaction_id` | Replaces a plain index. A payment from the provider must be recorded once. |

Result: **73 indexes become 43.** AI calls write 2 indexes instead of 7, and page views write 1 tiny one instead of 3.

## Tables

| Table | Change | Why |
|---|---|---|
| `billing_reminder` | Drop | No code reads or writes it. |
| `ai_operation_legacy_phase12` | Drop if it exists | Left over from an old rename. Migration 008 already copied its rows into `ai_operation`. |
| `update_subscription` | Merge into `waitlist`? | Both are email lists of people who want news. **Your call.** |
| Billing tables | Keep, but fold `user_entitlement` into `billing_subscription` | Billing isn't live (`PAID_BILLING_ENABLED = false`), so this is the cheapest moment to have one source of truth. **Your call.** |

## Smaller fixes

- `credit_ledger.bucket` is nullable with a separate `CHECK (bucket IS NOT NULL)`. Make the column `NOT NULL`.
- `billing_payment` and `billing_credit_purchase`: `user_id` becomes nullable with `ON DELETE SET NULL`, so money records survive an account deletion (Lumo's rule).
- Every growing table gets a daily cleanup:

  | Data | Keep for |
  |---|---|
  | Webhook event ids | 30 days |
  | Finished drafts | 30 days |
  | Email delivery rows | 90 days |
  | Raw page views | 13 months |

  **Your call on the periods.**
- `provider` checks still allow `microsoft`. Microsoft isn't built.
- Two migrations are numbered `007`. The runner tracks migrations by file name, so it still works, but it confuses people.
- Changelog text has been shipped through 20 migrations. Releases now live in the Release Manager, so new release text never goes in a migration again (a new rule in `RULE.md`).

## Found in the code while reading the queries (fixed later, in the code pass)

- Every admin request first runs 3 `information_schema` queries to check that tables exist, and the provider and dev stores check columns at runtime. That's extra database round trips on every request, for migrations that are already applied.
- `PAID_BILLING_ENABLED` is defined twice, in `src/shared/plans.ts` and `src/modules/plans/plans.ts`.
- Searching dev form answers runs `answers::text ILIKE '%...%'`, which reads every submission of the form. That's fine for now, worth watching.

## How the fix ships

There is production data, so migrations 001 to 049 stay exactly as they are and `050_schema_cleanup.sql` makes the changes:

- It starts with `-- intake:no-transaction`, so `db/migrate.ts` runs it one statement at a time. Indexes are built and dropped `CONCURRENTLY`, and the live site never waits on a lock.
- Every statement is safe to run twice. If a run stops halfway, run `npm run db:migrate:intake` again: the runner first drops any half-built (invalid) index the file creates, then carries on.
- The legacy AI table is dropped only if every one of its rows is already in `ai_operation`. Otherwise it stays, and the migration prints a notice.
- Run it against Neon's **direct** connection string, not the pooled one, like every migration (`docs/LAUNCH.md`).

**Done in 050:** the 34 index drops, the 4 new indexes, `billing_reminder` and the legacy AI table, `credit_ledger.bucket NOT NULL`, and payment records that survive an account deletion.

**Left for the code pass**, because they need code, not schema:

- The daily cleanup jobs, with the periods above.
- Removing the per-request `information_schema` checks.
- The single `PAID_BILLING_ENABLED`.
- Account deletion.
- `billing_payment.userId` becomes nullable in the TypeScript types, to match the column.

**Still your call:** merging `update_subscription` into `waitlist`, folding `user_entitlement` into `billing_subscription`, and taking `microsoft` out of the provider checks.

## Migrations 051 to 053 (audit fixes, not applied to production yet)

- `051_form_edit_drafts_typeform.sql` widens `form_edit_draft` so Typeform edit drafts can save, matching `form_draft`. Transactional constraint swap. The add takes a brief lock and scans the table to validate, so apply in a quiet window if drafts have piled up, and before or with the code that proposes Typeform edits.
- `052_dev_proposal_operation_key.sql` adds a unique partial index on `dev_form (source_operation_key)` so one AI proposal makes one hosted form across processes, and drops the plain lookup index it covers. No-transaction, concurrent, safe to rerun. It fails if duplicate keys already exist; the header has the check query. Apply with or before the deploy that relies on it.
- `053_credit_purchase_unique.sql` adds partial unique indexes so a credit pack grant and its refund reversal each land once in `credit_ledger`. No-transaction, concurrent, safe to rerun. It fails if duplicate grant rows already exist; the header has the check query.
