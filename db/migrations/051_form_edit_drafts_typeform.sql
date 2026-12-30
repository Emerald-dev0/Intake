-- Typeform edit proposals save in form_edit_draft beside Google ones.
--
-- 004 restricted edit drafts to google because Typeform editing did not exist; 019 widened the
-- other provider checks and deliberately left this one. Typeform editing now exists, so the
-- insert of every Typeform proposal was rejected by this check, after interpretation. Widening
-- to google/typeform matches form_draft (019). Microsoft stays out: it has no edit support.
--
-- A check-constraint swap is transactional (no index work, so DATA-7 does not apply) and
-- widening cannot fail on existing rows, which are all google. ADD CONSTRAINT still takes an
-- ACCESS EXCLUSIVE lock and scans the table to validate, so on a large form_edit_draft this
-- briefly blocks reads and writes to it; apply it in a quiet window (DATA-5).
ALTER TABLE form_edit_draft DROP CONSTRAINT IF EXISTS form_edit_draft_provider_check;
ALTER TABLE form_edit_draft ADD CONSTRAINT form_edit_draft_provider_check
  CHECK (provider IN ('google', 'typeform'));
