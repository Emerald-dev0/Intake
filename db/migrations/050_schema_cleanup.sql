-- intake:no-transaction
-- Index and table cleanup from docs/DATABASE.md. Runs one statement at a time so indexes are built and
-- dropped CONCURRENTLY and the live site never waits on a lock. Every statement is safe to run twice.

-- New indexes first, so no query is ever left without one.
CREATE INDEX CONCURRENTLY IF NOT EXISTS site_events_created_brin_idx ON site_events USING brin (created_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS form_draft_user_updated_idx ON form_draft (user_id, updated_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS form_edit_draft_form_record_idx ON form_edit_draft (form_record_id) WHERE form_record_id IS NOT NULL;
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS billing_payment_provider_txn_unique ON billing_payment (provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;

DROP INDEX CONCURRENTLY IF EXISTS ai_operation_outcome_idx;
DROP INDEX CONCURRENTLY IF EXISTS ai_operation_operation_created_idx;
DROP INDEX CONCURRENTLY IF EXISTS ai_operation_outcome_created_idx;
DROP INDEX CONCURRENTLY IF EXISTS ai_operation_model_created_idx;
DROP INDEX CONCURRENTLY IF EXISTS ai_operation_user_idx;

DROP INDEX CONCURRENTLY IF EXISTS site_events_day_idx;
DROP INDEX CONCURRENTLY IF EXISTS site_events_kind_day_idx;
DROP INDEX CONCURRENTLY IF EXISTS site_events_country_day_idx;

DROP INDEX CONCURRENTLY IF EXISTS provider_connection_status_idx;
DROP INDEX CONCURRENTLY IF EXISTS provider_connection_authorized_idx;
DROP INDEX CONCURRENTLY IF EXISTS provider_connection_status_updated_idx;

DROP INDEX CONCURRENTLY IF EXISTS credit_ledger_user_idx;
DROP INDEX CONCURRENTLY IF EXISTS credit_ledger_purchased_idx;

DROP INDEX CONCURRENTLY IF EXISTS billing_customer_user_idx;
DROP INDEX CONCURRENTLY IF EXISTS billing_subscription_status_idx;
DROP INDEX CONCURRENTLY IF EXISTS billing_payment_status_idx;
DROP INDEX CONCURRENTLY IF EXISTS billing_payment_purpose_idx;
DROP INDEX CONCURRENTLY IF EXISTS billing_payment_provider_txn_idx;
DROP INDEX CONCURRENTLY IF EXISTS billing_credit_purchase_status_idx;
DROP INDEX CONCURRENTLY IF EXISTS billing_webhook_event_provider_event_idx;
DROP INDEX CONCURRENTLY IF EXISTS billing_webhook_event_created_idx;

DROP INDEX CONCURRENTLY IF EXISTS email_delivery_type_created_idx;
DROP INDEX CONCURRENTLY IF EXISTS email_webhook_event_received_idx;
DROP INDEX CONCURRENTLY IF EXISTS form_updated_at_idx;
DROP INDEX CONCURRENTLY IF EXISTS form_draft_user_created_idx;
DROP INDEX CONCURRENTLY IF EXISTS form_edit_draft_user_created_idx;

DROP INDEX CONCURRENTLY IF EXISTS release_status_idx;
DROP INDEX CONCURRENTLY IF EXISTS release_published_idx;
DROP INDEX CONCURRENTLY IF EXISTS release_author_idx;

DROP INDEX CONCURRENTLY IF EXISTS dev_form_version_form_idx;
DROP INDEX CONCURRENTLY IF EXISTS dev_form_source_operation_idx;
DROP INDEX CONCURRENTLY IF EXISTS dev_usage_daily_day_idx;

DROP INDEX CONCURRENTLY IF EXISTS waitlist_launch_send_campaign_idx;
DROP INDEX CONCURRENTLY IF EXISTS admin_mail_send_created_idx;

DROP TABLE IF EXISTS billing_reminder;

-- Migration 008 copied every legacy row into ai_operation. Drop the old table only when that holds.
DO $$
BEGIN
  IF to_regclass('public.ai_operation_legacy_phase12') IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM ai_operation_legacy_phase12 legacy
    WHERE NOT EXISTS (
      SELECT 1 FROM ai_operation a
      WHERE a.user_id = legacy.user_id
        AND a.operation_key = 'legacy_' || md5(COALESCE(legacy.request_id, legacy.id::text))
    )
  ) THEN
    RAISE NOTICE 'ai_operation_legacy_phase12 kept: some of its rows are not in ai_operation.';
  ELSE
    DROP TABLE ai_operation_legacy_phase12;
  END IF;
END $$;

-- The CHECK constraint already proves no row is null, so Postgres sets NOT NULL without scanning.
DO $$
DECLARE
  redundant text;
BEGIN
  ALTER TABLE credit_ledger ALTER COLUMN bucket SET NOT NULL;
  FOR redundant IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'credit_ledger'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) = 'CHECK ((bucket IS NOT NULL))'
  LOOP
    EXECUTE format('ALTER TABLE credit_ledger DROP CONSTRAINT %I', redundant);
  END LOOP;
END $$;

-- Money records outlive the account: deleting a person clears them from the record instead.
DO $$
DECLARE
  target text;
  existing text;
BEGIN
  FOREACH target IN ARRAY ARRAY['billing_payment', 'billing_credit_purchase'] LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN user_id DROP NOT NULL', target);
    FOR existing IN
      SELECT con.conname FROM pg_constraint con
      JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY(con.conkey)
      WHERE con.conrelid = target::regclass AND con.contype = 'f'
        AND con.confrelid = '"user"'::regclass AND att.attname = 'user_id'
    LOOP
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', target, existing);
    END LOOP;
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE SET NULL',
      target, target || '_user_id_fkey'
    );
  END LOOP;
END $$;
