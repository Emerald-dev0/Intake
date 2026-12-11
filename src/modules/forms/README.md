# Form creation engine

Turns a structured **form specification** into a real form in the user's own Google account.

```text
FormSpecification (JSON)
        │  validation.ts        pure, no network: every problem listed, AI-readable
        ▼
FormsProvider.createForm(userId, spec)
        │  providers/google/    plan.ts → adapter.ts → client.ts
        ▼
getProviderConnection(userId, "google")     existing provider service: decrypts, refreshes tokens
        ▼
Google Forms API   forms.create → forms.batchUpdate → forms.setPublishSettings
        ▼
real, published Google Form  →  { providerFormId, editUrl, responderUrl }
```

This engine remains **independent of the model**. Phase 6's server-side interpreter produces a validated
`FormSpecification` in a user-owned draft; only after explicit confirmation does it hand the specification to this
same engine. See [interpretation/README.md](./interpretation/README.md). Google stays the source of truth for the form and
for every response; Intake hosts no form renderer, no responder page and no response collection.

**Status.** Everything here is verified locally with a stateful emulator of the Google Forms API at the `fetch`
boundary, not against real Google, Neon or Vercel (see [Testing](#testing) and
[Verify against a real account](#verify-against-a-real-account)). Microsoft Forms has a slot in the architecture and no
implementation, because Microsoft publishes no supported Forms API.

## Files

| Path | Role |
| --- | --- |
| `specification.ts` → `../../shared/specification.ts` | Shared `FormSpecification` types, question types and limits. Provider independent; server still owns validation. |
| `validation.ts` | `parseFormSpecification`: strict, pure validation with structured issues. |
| `provider.ts` | `FormsProvider`, `CreatedForm`, and the pending-provider used for Microsoft. |
| `providers/index.ts` | The provider slots: `google` and `typeform` (real), `microsoft` (refuses, no request). |
| `providers/google/plan.ts` | Pure translation of a specification into Google requests, and the Google layout rules. |
| `providers/google/client.ts` | The only code that talks to `forms.googleapis.com`. Hardened `fetch`, error mapping. |
| `providers/google/adapter.ts` | `GoogleFormsProvider`: connection, create/publish and fresh-read/revision-checked edit operations. |
| `providers/typeform/plan.ts` | Pure translation of a specification into Typeform fields, welcome/thank-you screens, settings and logic jumps. |
| `providers/typeform/client.ts` | The only code that talks to `api.typeform.com` (including the EU hosts for `eu_`/`tfp_` tokens). Bounded, timeout-bound requests. |
| `providers/typeform/adapter.ts` | `TypeformFormsProvider`: connection, one-request creation, and read-only form retrieval. Editing is deliberately absent. |
| `engine.ts`, `edit-engine.ts` | Creation and existing-form edit orchestration, ownership, validation, persistence and logging. |
| `routes.ts`, `edit-routes.ts` | Creation routes plus edit inspect, interpret, revise, load, discard and confirm routes. |
| `store.ts`, `memory-store.ts`, `postgres-store.ts` | Ownership records (`form` table) and safe metadata refresh. |
| `edit-store.ts`, `edit-memory-store.ts`, `edit-postgres-store.ts` | Server-owned edit snapshots and optimistic one-shot confirmation state. |
| `edit-validation.ts`, `interpretation/edit-interpreter.ts` | Semantic validation against actual provider item/question IDs and declared capabilities. |
| `providers/google/client.ts` | The only code that talks to `forms.googleapis.com`, including bounded `forms.get` parsing. |
| `errors.ts`, `edit-errors.ts`, `logging.ts` | Structured errors with HTTP statuses; secret-safe logging and request ids. |
| `../../shared/forms.ts`, `../../shared/form-edit.ts` | Browser-safe contracts and defensive parsers for creation, edit review and library records. |
| `../../web/app/FormLibrary.tsx`, `../../web/app/pages/LibraryPage.tsx` | Dedicated Form Library with search, filtering, sorting, details drawer, live verification, archive/restore, and import modal. |
| `../../web/app/FormEditWorkspace.tsx` | Existing-form selection, fresh-state preview, conversational revision and explicit confirmation UI. |
| `../../db/migrations/002_forms.sql`, `../../db/migrations/004_form_edit_drafts.sql`, `../../db/migrations/005_form_library.sql` | Owned form records, durable edit-draft state, and library metadata. |

## The form specification

```jsonc
{
  "title": "Final Year Project Registration",          // required, ≤ 200 characters
  "description": "Register for the showcase.",          // optional, ≤ 2000
  "questions": [                                        // required, 1–100, in the order respondents see them
    { "id": "full_name", "type": "short_text", "title": "Full name", "required": true },
    { "id": "department", "type": "dropdown", "title": "Department", "options": ["Science", "Arts"] },
    { "id": "need_accommodation", "type": "multiple_choice", "title": "Do you need accommodation?",
      "required": true, "options": ["Yes", "No"] },
    { "id": "accommodation_type", "type": "dropdown", "title": "What type?", "required": true,
      "options": ["On campus", "Off campus"],
      "visibility": { "when": { "question": "need_accommodation", "equals": "Yes" } } }
  ]
}
```

It describes intent, not Google's schema. Deliberately small:

| Question field | Meaning |
| --- | --- |
| `id` | Stable reference for `visibility`. Starts with a letter; letters, digits, `_`, `-`; ≤ 64; unique. |
| `title` | The question as respondents read it (≤ 500). |
| `description` | Optional help text (≤ 1000). |
| `type` | One of the six types below. |
| `required` | Optional boolean; default not required. |
| `options` | Required for choice types (1–100 distinct, each ≤ 200); not allowed for the others. |
| `visibility` | Optional `{ when: { question, equals } }`. See [Conditional logic](#conditional-logic). |

### Supported question types

| `type` | Respondent sees | Google Forms question |
| --- | --- | --- |
| `short_text` | One line | short answer |
| `long_text` | Paragraph | paragraph |
| `email` | One line, for an email address | short answer, plus the warning `email_validation_unavailable` (the API cannot turn on email validation) |
| `multiple_choice` | **One** answer from a list | multiple choice (radio) |
| `dropdown` | One answer from a menu | dropdown |
| `checkboxes` | **Several** answers | checkboxes |

Vocabulary note: `multiple_choice` means one answer. The landing-page demo in `src/web/lib/types.ts` uses `single_choice` and
calls checkboxes `multiple_choice`; this engine does not. Sending `single_choice` returns a validation issue with a hint.

Not supported (rejected, not approximated): phone, number, date, time, rating, file upload, grids, sections written by
hand, validation rules, quizzes, confirmation messages, custom themes.

## Validation

`parseFormSpecification(input)` is pure: no network, no time, no randomness. It returns either the normalized,
frozen specification or **every** problem it found (up to 50), each shaped for a person or a model to repair:

```json
{ "code": "options_required", "path": "questions[3].options",
  "message": "\"dropdown\" question \"department\" needs at least one option.",
  "hint": "Add an \"options\" array such as [\"Option A\", \"Option B\"]." }
```

It is strict: unknown properties are rejected (so a credential-shaped key can never ride along), `null` counts as
absent, and text is trimmed with control characters removed (titles and options become single-line; descriptions keep
their line breaks).

| Code | Raised when |
| --- | --- |
| `specification_invalid`, `invalid_type` | The input, or a field, has the wrong JSON type. |
| `unknown_property` | A property that is not part of the schema. |
| `title_required`, `title_too_long`, `description_too_long` | Form title or description. |
| `questions_required`, `too_many_questions`, `question_invalid` | The question list or one of its entries. |
| `question_id_required`, `question_id_invalid`, `duplicate_question_id` | Question ids. |
| `question_title_required`, `question_title_too_long` | Question text. |
| `question_type_required`, `unsupported_question_type` | Type missing or not one of the six. |
| `options_required`, `options_not_allowed`, `too_many_options`, `option_invalid`, `duplicate_option` | Options on choice types (and on non-choice types). |
| `visibility_invalid`, `unsupported_condition_operator` | Malformed rule, or an operator other than `equals`. |
| `unknown_question_reference`, `self_reference`, `forward_reference` | The controlling question does not exist, is the question itself, or comes later. |
| `unsupported_condition_source` | The controlling question is not `multiple_choice` or `dropdown`. |
| `unknown_option_reference` | `equals` is not one of the controlling question's options (exact match). |
| `too_many_issues` | More than 49 problems; fix these and validate again. |

A validated specification is registered internally. `createForm` on a provider re-validates anything that is not
registered, so **no provider request can follow an invalid specification**, whichever code path calls the adapter.

## Provider adapters

```ts
interface FormsProvider {
  readonly id: 'google' | 'typeform' | 'microsoft';
  readonly capabilities: { createForm: boolean; note?: string; editForm?: boolean; editNote?: string };
  createForm(userId: string, specification: FormSpecification, context?: { requestId: string; log: FormLogger }): Promise<CreatedForm>;
  retrieveForm?(userId: string, providerFormId: string, context?: FormEditProviderContext): Promise<LoadedEditableForm>;
  applyEditPlan?(userId: string, input: { base: FormEditSnapshot; plan: FormEditPlan; expectedAccountId: string }, context?: FormEditProviderContext): Promise<LoadedEditableForm>;
}

interface CreatedForm {            // what adapters return; raw provider responses never leave the adapter
  provider: 'google' | 'typeform' | 'microsoft';
  providerFormId: string;
  title: string;
  editUrl?: string;
  responderUrl?: string;           // only ever a URL Google itself returned, and only if it passes safeFormUrl
  published: boolean;
  warnings: { code: string; questionId?: string; message: string }[];
  externalAccountId: string;       // server-only: completes the ownership chain, never sent to the browser
}
```

The creation and edit engines depend on this interface; the edit interpreter uses a **separate** model boundary and
checks each proposal against a fresh provider snapshot and the adapter's declared capabilities. Supporting another provider
would require its documented read/update API, capability plan, provider registry entry and corresponding draft-route/UI
target support. Microsoft editing stays explicitly unavailable.

### The Microsoft limitation

Microsoft publishes no supported API for creating or editing Forms. `OrgSettings-Forms.ReadWrite.All` only changes
tenant settings. The `forms.office.com/formapi` surface the Forms website uses is undocumented, and this code does not
call it, scrape it or imitate it. Microsoft records are rejected by the edit engine, and its provider advertises
`editForm: false`. The Microsoft slot is `createPendingProvider`: it reports
`provider_not_supported` ("Microsoft Forms creation is not available yet…"), HTTP 501, and makes **no** network request
and reads **no** connection. The workspace shows the option disabled with that reason. A Microsoft *connection* still
works (Phase 4); it records which account was authorized and nothing more.

## The Typeform flow

Typeform is a creation target beside Google, not a fallback. The adapter is
`providers/typeform/adapter.ts`; the pure translation lives in `providers/typeform/plan.ts`.

1. **Plan, don't approximate.** `planTypeform(specification)` maps every supported question type to a
   Typeform field (`short_text`, `long_text`, `email`, `multiple_choice`, `dropdown`, with `checkboxes`
   expressed as a multiple-choice field that allows several answers). Visibility rules become Typeform
   logic jumps, with each field carrying a stable `ref`. Anything the planner cannot express is
   refused as `unsupported_by_provider` before a network request, exactly like Google's layout refusals.
2. **One request, one form.** Typeform's Create API accepts the whole definition at once: title,
   fields, settings, theme, welcome and thank-you screens and logic. There is no separate "add
   questions then publish" sequence, so there is no partial-build stage to recover from.
3. **Connection.** `getProviderConnection(userId, 'typeform')` decrypts the user's own grant and
   requires the `forms:write` scope. The token never leaves the server, and one user can never reach
   another user's Typeform account.
4. **Result.** The record stores `provider: 'typeform'`, the returned form id, Typeform's display link
   (only if it is an `https://form.typeform.com/to/…` URL) and the edit link built as
   `https://admin.typeform.com/form/{id}/edit`.
5. **Reading.** `retrieveForm` maps a Typeform back into the shared snapshot shape, which is what
   library import and live status checks use. **Editing is not implemented**: the adapter reports
   `editForm: false`, and the edit engine refuses a Typeform record with a plain explanation instead of
   building a replacement.

Live Typeform creation has not been exercised against a real account from this checkout; the tests use
a stateful fake at the HTTP boundary.

## The Google flow

Checked against the Google Forms API Discovery document (revision 20260922) and the Forms API guides. Scope: `forms.body`
only, which is already requested and required by the connect flow (`FORMS_BODY_SCOPE` is asserted equal to the registry).

1. **Connection.** `getProviderConnection(userId, 'google')` (the existing service). It decrypts the user's own grant and
   refreshes an expired access token itself. The adapter contains **no OAuth or token logic**. It refuses a result that
   belongs to another user, is not Google, or lacks `forms.body`.
2. **`POST /v1/forms?unpublished=true`** with `{ info: { title, documentTitle } }`. `forms.create` copies only the title,
   so nothing else is sent. `unpublished=true` means a half-built form can never accept responses. The response gives
   `formId` and `responderUri`.
3. **`POST /v1/forms/{id}:batchUpdate`** with ordered requests: `updateFormInfo` (description, with
   `updateMask: "description"`) if there is one, then one `createItem` per question and section break, each with an
   explicit `location.index` starting at `0`. Section breaks are `pageBreakItem: {}`. Routing options use
   `goToAction` (`NEXT_SECTION`, `SUBMIT_FORM`) or `goToSectionId`. The API reference does not establish that a batch is
   atomic; Intake treats a rejected/uncertain batch as potentially partial and does not automatically create a replacement.
4. **Second `batchUpdate`, only when needed.** A routing option can only name a section that already exists, and
   `batchUpdate` validates requests one at a time. When a question must route to a *later* section, batch 1 creates the
   whole final structure with that question in place but plain. Batch 2 creates the routed version at the same position and
   deletes the plain copy (`createItem` then `deleteItem`), using only those two basic requests.
5. **`POST /v1/forms/{id}:setPublishSettings`** with
   `{ publishSettings: { publishState: { isPublished: true, isAcceptingResponses: true } } }` and no update mask.
   Forms created through the API after 30 June 2026 are unpublished until this call. If the reply explicitly says the form
   is not published or not accepting responses, that is treated as a failure, not a success.
6. **Result.** `editUrl` is `https://docs.google.com/forms/d/{formId}/edit` (built from the validated id; the API does not
   return one). `responderUrl` is Google's `responderUri` from step 2, kept only if it is an `https://docs.google.com/forms/…`
   URL with no credentials or port.

Every request goes to `https://forms.googleapis.com` with `Authorization: Bearer …` (the header is set only inside
`client.ts`), `redirect: 'error'`, and a 20-second timeout. Form ids and section ids read from Google's replies are
checked against a strict pattern before they are used in a URL or a request body. Nothing is retried automatically:
`batchUpdate` is not idempotent and `forms.create` would make a duplicate.

Worst case is four sequential calls (about 20 s each on a bad day; usually about a second each). A proxy in front of Intake
may cut the browser's connection sooner. The server keeps going and records the result, and the form then appears under
**Recent forms**.

### What the API cannot do (and Intake therefore does not claim)

- Turn on email validation for a question (hence the `email` warning).
- Configure section-level "after this section, go to…" navigation.
- Delete a form, share it, or change who can access it (those are Drive API operations; no Drive scope is requested).
- Read responses (needs `forms.responses.readonly`, not requested).

## Editing an existing Google Form

Editing uses the existing `forms.body` OAuth grant; no scope is added or silently expanded. There is no Drive-wide
search or permission grant in this workflow. A user can select a form already listed under **Recent forms**, or paste a
standard `https://docs.google.com/forms/d/{formId}/edit` (or `/viewform`) URL they already know. Intake parses the URL
locally and sends only the validated ID to `forms.get`; it never fetches or follows the submitted URL. The provider read is
authorized by Google's current user token. Intake does not claim to discover every form in Drive.

The edit workflow is deliberately separate from creation:

1. **Inspect and interpret.** The server resolves a user-owned Intake record or a known Google Forms URL, calls `forms.get`,
   and sanitizes the current title, description, item/question IDs, types, required flags, options, routing and capabilities.
   The model can return only a typed proposal. Intake validates all targets against real current question IDs and rejects
   unsupported, duplicate, conflicting, ambiguous or no-op operations. Unknown question references ask for clarification.
2. **Review and revise.** A ready plan is stored server-side with the fresh provider revision and account id. The UI shows a
   human-readable preview, including destructive actions. Conversational revision replaces that plan; it does not apply it.
   No client-supplied user id, provider token or executable plan is accepted.
3. **Explicit confirmation.** Only a separate explicit confirm applies. The server claims the draft once, re-checks the
   connected Google account, calls `forms.get` again, revalidates the target IDs and capabilities, and sends
   `writeControl.requiredRevisionId` with supported `batchUpdate` requests. This protects against changes made in Google
   after review. It never creates a replacement form.
4. **Verify and report.** Intake reads the original form again and compares the final state with the proposal. A single
   bounded read retry is allowed because `forms.get` is safe; update requests, especially `createItem`, are never blindly
   retried. On uncertain batches Intake re-fetches to distinguish applied, not-applied, partial and unknown outcomes. A
   partial or unknown result is locked and the latest readable snapshot is retained for review.

Supported edit operations are form title/description changes; question title/description/required changes; question type or
choice changes only where the item is simple and its existing settings can be preserved; and adding, deleting or moving
questions when the form's structure permits it. Intake disables structural quiz/grading edits and refuses branching,
section, unsupported item and other capability edge cases instead of approximating them. Each supported `batchUpdate`
request uses documented `updateFormInfo`, `updateItem`, `createItem`, `moveItem` or `deleteItem` fields and masks. The Forms
reference does not establish that a multi-request batch is atomic, so the application treats a failed or timed-out batch as
potentially partial and re-fetches before reporting; it does not rely on rollback.

Routes are `POST /api/forms/edit/inspect`, `POST /api/forms/edit/interpret`, `POST /api/forms/edit/revise`,
`GET /api/forms/edit/draft/:id`, `DELETE /api/forms/edit/draft/:id`, and `POST /api/forms/edit/confirm`. Migration
`004_form_edit_drafts.sql` stores only a normalized provider snapshot, a typed plan and the one-shot outcome; it stores no
credential or respondent data. The successful update retains the original Google `formId` and Google's responder URI. For
an Intake `incomplete` record, metadata refresh keeps the stored responder URL null to preserve the database constraint.

## Conditional logic

The specification says *what should appear when*; the adapter translates it to what Google can actually do.

```json
{ "id": "accommodation_type", "type": "dropdown", "options": ["On campus", "Off campus"],
  "visibility": { "when": { "question": "need_accommodation", "equals": "Yes" } } }
```

Provider-independent rules (validator): the controlling question must be **earlier**, must be `multiple_choice` or
`dropdown`, and `equals` must be one of its options exactly. Checkboxes can never control anything, and there are no
other operators: no `not`, `any of`, or numeric comparisons.

Google implements this only as **section routing** on multiple-choice and dropdown answers. There is no per-question
show/hide. So the adapter puts the conditional questions in their own section and routes to it (trigger answer) or past it
(every other answer). Consecutive questions that share the same condition share one section. Layouts the routing model
cannot express are **refused with an explanation** (HTTP 422 `unsupported_by_provider`, nothing created) rather than built
in a way that behaves differently from what was asked:

| Code | Refused because | Fix |
| --- | --- | --- |
| `google_condition_source_not_required` | A respondent could skip the controlling question, and Google would then have no answer to route on. | Mark the controlling question `"required": true`. |
| `google_nested_condition` | The controlling question is itself conditional. | Ask the second question in an unconditional section, or drop the nesting. |
| `google_condition_placement` | The conditional group is not directly after the group holding its controlling question, or two conditional groups sit back to back (for example `Yes` and `No` branches together). | Keep each conditional group directly after its controlling question, with an always-shown question between different groups. |

The behaviour of every layout the adapter accepts is tested by walking the built form as a respondent for every
combination of answers and comparing what they see with what the specification says they should see.

## HTTP API

All forms routes require a signed-in Intake user. The user comes from the session and **nowhere else**. Mutating routes require an Intake `Origin` (or `Referer`) before reading their JSON bodies.

### `POST /api/forms` (disabled in production)

`src/server/index.ts` configures this route with `allowDirectCreation: false`; deployed requests receive HTTP 405 `review_required`. The contract below exists only for isolated engine/backward-compatibility tests. Do not enable it in production because it bypasses the persisted review draft and durable one-shot confirmation claim.

Compatibility request (JSON, ≤ 100 KB, must come from the Intake origin):

```json
{ "provider": "google" | "typeform", "specification": { "title": "…", "questions": [ … ] } }
```

Only those two properties are accepted. `accessToken`, `userId`, `connectionId`, `providerAccountId` and anything else are
rejected with `invalid_request` and `unknown_property` issues; their values are never echoed or logged. The connection is
always derived from the session user and the provider.

`201`:

```json
{ "requestId": "req_…",
  "form": { "id": "…", "provider": "google", "providerFormId": "…", "title": "…",
            "editUrl": "https://docs.google.com/forms/d/…/edit", "responderUrl": "https://docs.google.com/forms/d/e/…/viewform",
            "published": true, "createdAt": "…" },
  "warnings": [ { "code": "email_validation_unavailable", "questionId": "email", "message": "…" } ] }
```

`form.id` is `null` if the form was created but Intake could not save its record; the links are still valid.

Failures share one shape: `{ error, code, requestId, issues?, provider?, stage?, outcome?, retryable?, retryAfterSeconds?, partialForm? }`. Free-form provider messages are never part of the public contract.
`X-Request-Id` carries the same id.

| `code` | HTTP | Meaning |
| --- | --- | --- |
| `not_authenticated` | 401 | No Intake session. The only 401: provider problems are never 401. |
| `forbidden` | 403 | Request did not come from the Intake origin. |
| `invalid_request` | 400 (413 if too large) | Not JSON, wrong shape, unknown property. |
| `unsupported_provider` | 400 | `provider` is not `"google"` or `"microsoft"`. |
| `validation_failed` | 422 | The specification is invalid. `issues` lists every problem. |
| `unsupported_by_provider` | 422 | Valid, but Google cannot express it. `issues` explains why. |
| `provider_not_supported` | 501 | Microsoft. |
| `provider_not_connected` | 409 | No connection for this user. UI: **Connect Google Forms**. |
| `provider_reauthorization_required` | 409 | Expired, revoked, or missing scope. UI: **Reconnect Google**. |
| `provider_not_configured` | 503 | Google OAuth is not configured on this server (needed to renew a token). |
| `provider_unavailable`, `provider_error` | 503, 502 | Google unreachable, timed out, or failed. |
| `provider_permission_denied` | 502 | Google refused (for example the Forms API is not enabled for the Cloud project). |
| `provider_rejected` | 502 | Google rejected the request as invalid; Intake returns a fixed safe message and request id, not Google's free-form message. |
| `provider_rate_limited` | 429 | Google is limiting requests. |
| `rate_limited`, `creation_in_progress` | 429, 409 | Intake's own limits: one creation at a time per user, 12 per 10 minutes. |
| `storage_unavailable` | 503 | Session or database unavailable. |
| `internal_error` | 500 | A bug. No stack, message or internals are returned. |

### `GET /api/forms`

`{ requestId, forms: [{ id, provider, providerFormId, title, status, failureStage, editUrl, responderUrl, createdAt }] }`
for the signed-in user only, newest first, at most 20. No specification, account id or request id.

### Existing-form edit request shapes

The edit routes accept JSON bodies up to 64 KB. A target is exactly one of `{ "formRecordId": "…" }` (an Intake record
owned by the signed-in user) or `{ "formUrl": "https://docs.google.com/forms/d/…/edit" }` (a known standard URL); it is
wrapped as `{ "target": … }` on inspect/interpret. `interpret` also needs a natural-language `request`; `revise` accepts
`draftId`, `version` and a new `request`. The server sends the existing plan as context to the interpreter. It never accepts a
client-supplied plan. `POST /api/forms/edit/confirm` requires `{ "draftId": "…", "version": 1, "confirm": true }`; false,
missing or extra values are rejected before a provider write. Draft `GET` and `DELETE` are user-scoped, and DELETE can only
remove a still-ready proposal.

## Partial failure

Google has no transaction across these calls, and Intake does not pretend to. Every failure says exactly what exists:

| Stage | Failure | `outcome` | What exists in the user's Google account | Retry |
| --- | --- | --- | --- | --- |
| `connection` | not connected, needs reauthorization, not configured, storage | `not_created` | nothing | after fixing the cause |
| `create` | Google rejects the request (4xx) | `not_created` | nothing | yes (`retryable: true` for 429) |
| `create` | 5xx, timeout, network drop, unusable reply | `unknown` | **maybe** a form: Intake cannot know | no; check Google Forms first |
| `add_questions` | any | `partial` | an **unpublished** form; the question batch may have applied none, some or all requests | no: inspect the existing form first; a retry makes a second form |
| `configure_logic` | any | `partial` | **unpublished**; questions or routing changes may be partly applied | no: inspect the existing form first |
| `publish` | rejected | `partial`, `partialForm.state: "unpublished"` | complete but unpublished | publish it in Google, or discard |
| `publish` | timeout or network drop | `partial`, `partialForm.state: "publish_unconfirmed"` | complete; publish state unknown | check in Google |

A `partial` failure returns `partialForm: { providerFormId, editUrl, state }` and the workspace links it. The engine also
saves an `incomplete` record (never with a responder link) so the form can be found later, because Intake has no Drive scope
with which to delete it. A Google 401 marks the connection `reauthorization_required` so the next attempt does not reach
Google with a token it just rejected.

## Persistence

Migration `db/migrations/002_forms.sql` (apply with `npm run db:migrate:intake`) adds the `form` table:

`id`, `user_id` → `"user"(id)` `ON DELETE CASCADE`, `provider`, `external_account_id`, `provider_form_id`, `title`,
`status` (`created` or `incomplete`), `edit_url`, `responder_url`, `failure_stage`, `request_id`, `specification` (jsonb),
`specification_version`, `created_at`, `updated_at`; `UNIQUE (provider, provider_form_id)`; index on
`(user_id, created_at DESC)`.

It completes the ownership chain **Intake user → provider connection → provider account → form**. The provider remains the
source of truth; the table stores no respondent data and no credentials. Every read is scoped by the session's user id. The
save happens after the provider work and is best effort: if it fails, the request still succeeds (the form exists),
`form.id` is `null`, and `form.create.persist_failed` logs the provider form id for an operator.

Migration `db/migrations/004_form_edit_drafts.sql` adds `form_edit_draft`, whose owner-scoped rows bind a draft to its
Google provider form ID and account, an Intake form record when available, a normalized fresh snapshot, a typed plan,
version/status and the final outcome. Atomic compare-and-swap updates protect revision and confirmation; `applying` is a
one-shot claim, so a process interruption never replays a possibly non-idempotent batch. It stores neither credentials nor
respondent data. Apply all migrations in numeric order before using edit routes; a missing `004` makes edit-draft storage
unavailable without changing any Google form.

## Logging

One JSON object per line. Every line for an operation carries the same `requestId`, which is also returned to the caller.

| Event | Level | When |
| --- | --- | --- |
| `form.create.started` | info | A request reached the engine. |
| `form.create.validation_failed` | warn | The specification is invalid, or Google cannot express it. `issueCount`, `codes`. |
| `form.create.provider_request` | info | Before each Google call: `operation`, `stage`, `formId`. |
| `form.create.provider_failed` | error | A Google step failed: `stage`, `operation`, `httpStatus`, `googleStatus`, `reason`, `outcome`, `code`. |
| `form.create.completed` | info | `formId`, `questionCount`, `published`, `recorded`, `warningCount`, `durationMs`. |
| `form.create.rejected` | warn | Refused before any provider work (bad request, origin, limits). Property names only, never values. |
| `form.create.persist_failed` | error | The form exists but its record could not be saved. |

Never logged or returned to a user: access or refresh tokens, client secrets, authorization codes, ciphertext, request
bodies, stack traces, raw provider responses, Google's free-form error message, or what the user wrote into the form (titles,
descriptions, options, email addresses). Fields whose key looks like a credential are masked, and every logged string is
capped at 300 characters and passed through the same `redact` used by the provider code. The Intake user id is logged so an
operator can follow a request. Provider failures use fixed user-facing copy plus the request id; internal logs retain only
bounded HTTP status and normalized reason codes needed to diagnose service configuration, never Google's message text.

## Security notes

- **Authorization:** session user only; provider and specification are the only inputs; ownership re-checked in the adapter.
- **CSRF:** the `POST` requires an `Origin` (or `Referer`) equal to `BETTER_AUTH_URL`, checked before the body is read.
- **SSRF:** the host is fixed; only ids that match a strict pattern reach a URL path; `redirect: 'error'`; no URL from the
  browser or from a model is ever fetched.
- **Link injection:** `responderUrl` and `editUrl` are checked on the server and again in the browser (`safeFormUrl`:
  `https`, `docs.google.com`, `/forms/…`, no credentials, no port). Anything else is dropped and never rendered as a link.
- **Error leakage:** Google free-form messages and response bodies are discarded. Only bounded HTTP status and normalized
  reason codes enter internal diagnostics; user-facing failures use fixed copy, a stable code and a request id. The route
  tests verify messages, tokens, ciphertext and the provider account id do not reach a response or log. Responses are built
  by copying named fields, never by spreading provider data.
- **Abuse controls:** atomic draft claims prevent duplicate confirmation; PostgreSQL-backed user/network ceilings cover AI, provider reads, confirmed creation/editing, and OAuth. The process-local creation/model guards remain defense in depth. Exact non-billing limits and failure behavior are in [`PRODUCTION.md`](../../../docs/PRODUCTION.md).
- **Model independence:** the engine accepts only a typed specification.

## Form Library & Management (Phase 8)

The Form Library provides a unified view of all forms owned by the user, whether created through Intake or imported from their connected Google account.

### Endpoints

| Method & Path | Auth & CSRF | Purpose |
| --- | --- | --- |
| `GET /api/forms/library` | Session only | Lists library forms for the authenticated user. Supports `query`, `source` (`'all' \| 'created' \| 'imported'`), `archived` (`'false' \| 'true' \| 'all'`), `sort` (`'newest' \| 'oldest' \| 'title_asc' \| 'title_desc' \| 'updated' \| 'synced'`), and `limit`. |
| `GET /api/forms/library/:id` | Session only | Returns detailed metadata for a specific owned form record. |
| `POST /api/forms/library/:id/refresh` | Session + CSRF | Verifies live provider status and syncs current title, description, and URLs without altering ownership. |
| `POST /api/forms/library/:id/archive` | Session + CSRF | Archives the form in Intake; hides it from active listings. |
| `POST /api/forms/library/:id/unarchive` | Session + CSRF | Restores an archived form back to the active library. |
| `DELETE /api/forms/library/:id` | Session + CSRF | Removes the Intake library reference. **Never** calls external deletion on Google Forms. |
| `POST /api/forms/library/import` | Session + CSRF | Imports an existing Google Form by edit URL (`https://docs.google.com/forms/d/FORM_ID/edit`), verifying provider accessibility and preventing duplicate records. |

### Core Guarantees

- **Ownership:** Every library query and mutation enforces `WHERE user_id = $1`. Users can never view, update, archive, or remove another user's forms.
- **Provider Connection Resilience:** Local records are never deleted when a provider is disconnected or tokens expire. Disconnected states are flagged with actionable reconnection guidance.
- **Live Provider Verification:** Distinguishes between `accessible`, `missing` (404 in Google Forms), `unavailable` (transient Google outage or rate limit), and `reconnection_required` (expired or revoked OAuth grant). Transient errors never mark forms as deleted.
- **Removal Semantics:** Intake requests only `https://www.googleapis.com/auth/forms.body` (not full Drive scope). Intake cannot and does not delete external Google Forms. Removal removes only the local library reference and requires explicit confirmation.
- **No Fake Analytics:** Intake displays only substantiated timestamps (`createdAt`, `updatedAt`, `lastSyncedAt`). No fake response counts, fake completion percentages, or simulated engagement metrics are generated.

## Testing

`npm test` (builds the client first). Nothing needs a Google or Microsoft account, OAuth credentials, Neon, or Vercel.

| File | Covers |
| --- | --- |
| `test/helpers/google-forms-fake.mjs` | A stateful emulator of the Forms API used at the `fetch` boundary. It checks documented request shapes and ordered locations, supports fresh reads/revisions, and can inject external changes, partial batches and lost responses. Those failure injections ensure callers do not rely on batch atomicity. It also contains a respondent simulator. |
| `test/helpers/forms-harness.mjs` | The real provider service and memory store, the real adapter and client, and the emulator, wired together. |
| `forms-validation.test.mjs` | Valid short-text and multiple-choice specs; missing title; missing options; invalid type; duplicate ids; bad branching references; strictness. |
| `forms-google-plan.test.mjs` | Type mapping, batch shapes, and behavioural equivalence: every layout is built and walked as a respondent for every answer combination. Refusal rules. |
| `forms-google-adapter.test.mjs` | Call order, headers, bodies; result mapping; every connection failure; each stage failing with its outcome; token refresh through the real service; user isolation; no secrets; zero requests for invalid input. |
| `forms-routes.test.mjs` | Authentication, CSRF, forbidden keys, ownership and isolation, partial failures, persistence failure, concurrency and limits, logging, no secrets or user content in logs. |
| `forms-storage.test.mjs` | The `form` table migration, Postgres and memory ownership stores, and the incomplete-record responder-URL constraint during metadata refresh. |
| `forms-edit.test.mjs` | Fresh `forms.get`, known-URL selection, real item-ID targeting, review/revision, explicit confirmation, account/revision rechecks, same-ID and responder-URL retention, partial/lost responses, and no blind retries. |
| `forms-edit-storage.test.mjs` | Memory and Postgres edit-draft owner isolation, optimistic claims and refreshed-snapshot persistence. |
| `forms-engine.test.mjs` | The logger (masking, bounds, event names), request ids, the error-code/status table, the engine turning a bug into a safe `internal_error`, and rejected-token reporting. |
| `forms-contract.test.mjs` | The browser-side parsers and link checks in `src/shared/forms.ts`: unknown fields dropped, unsafe links become `null`, unreadable bodies never read as success. |
| `forms-page.test.mjs` | The workspace page under jsdom: every state, safe links, no sign-in redirect on provider problems, invalid JSON never sent. |
| `forms-library-storage.test.mjs` | The `005_form_library.sql` migration, Postgres and memory store library queries, filtering, sorting, indexing, archive, removal, and touchSync. |
| `forms-library-routes.test.mjs` | Library API routes: user isolation, CSRF enforcement, search/filter query parameters, archive/unarchive, removal without provider deletion, live status verification, and URL import validation. |
| `forms-library-page.test.mjs` | The library page under jsdom: cards, badges, search, filter, details drawer, live verification, confirmation modals, archive/restore, and transitioning to edit workspace. |
| `frontend.test.mjs`, `routes.test.mjs` | `/app/forms` route ownership and rendering; the real server process failing closed without a database. |

Database: `npm test` checks the migration text and the store against a fake pool. As a one-off, outside the repository and
not part of `npm test` (it would need a new dev dependency), `002_forms.sql` and `postgres-store.ts` were also run against an
in-process PostgreSQL (PGlite): the migration applies after `001`, re-applies harmlessly, and the real store's save and list,
every `CHECK`, the `UNIQUE` and foreign-key rules, the cascade on user deletion and the jsonb round trip behaved as
documented. That is PostgreSQL semantics, not Neon: the migration has not been applied to a real Neon database.

The emulator encodes Google's documented behaviour as understood from its reference; it cannot prove Google agrees. It was
also used to find a real bug during development (a page break as the first item), which is why batch 1 builds the complete
final structure. As a check that the tests are not vacuous, realistic bugs were injected one at a time (CSRF check removed,
wrong user's token, form published before its questions, account id leaked, form title logged, and others) and each was caught.

## Verify against a real account

Not done in this repository's environment. To do it:

1. In the Google Cloud project that owns the OAuth client, **enable the Google Forms API**. Without it the workspace shows
   "The Google Forms API is not enabled…" (`SERVICE_DISABLED`).
2. Ensure the consent screen includes `https://www.googleapis.com/auth/forms.body`, and the account is a test user while the
   app is in testing.
3. Apply migrations: `npm run db:migrate` then `npm run db:migrate:intake`.
4. Sign in, open **Connections**, connect Google. Open **Forms**, click **Create form** with the prefilled example.
5. Confirm in Google Forms: the form exists with all questions, is published and accepting responses, the Yes/No question
   routes as expected, and **Open form** / **Edit form** open the right pages. Submit a test response.
6. Confirm the `form` row and that `GET /api/forms` lists it. Confirm logs show the creation events with one `requestId`.
7. In **Edit existing form**, select the Recent form (or paste a standard Google Forms edit URL), inspect its current
   questions, ask for a safe title/question change, revise it conversationally, and verify that no change occurs before
   explicit confirmation. Confirm the original Google form ID and responder URL are unchanged afterward. Also try a stale
   proposal and a simple edit on an existing non-Intake form the connected account can edit.
8. Confirm the applied `form_edit_draft` and refreshed form metadata. In a non-production test form, safely induce a rejected
   or interrupted batch and verify the report matches Google's actual final state before taking any further action.
9. Revoke Intake in the Google account and inspect again: the workspace should offer **Reconnect Google**.

Things this checklist would confirm that mocks cannot: that `forms.body` alone is accepted for create, read and update;
that the returned `responderUri` opens the live form; that Google preserves question IDs and accepts the documented update
masks, `writeControl` precondition and structural requests; that incomplete or timeout outcomes are reported as expected;
and the real latency. The emulator does not prove Google's behavior or batch atomicity.

## Known limitations

- Editing Google Forms in place only. Typeform editing and Microsoft Forms editing remain unavailable without a verified supported API, and Intake says so instead of writing a replacement form.
- No Drive-wide form discovery. Choose an Intake Recent form or provide a known standard Google Forms URL; Google still
  enforces the connected account's access.
- Existing-form edits are limited to the operations/capabilities above. Quiz/scoring, branching/section structural changes,
  unsupported question types and unsafe settings are refused rather than approximated.
- Intake cannot delete a whole form, share it, or change who can access it (those are Drive operations; no Drive scope is
  requested), and it cannot read responses.
- The legacy direct `POST /api/forms` compatibility path has no durable idempotency key and is disabled by production composition. Creation uses an atomic draft claim at `POST /api/forms/confirm` and replays terminal results.
- Technical abuse ceilings are PostgreSQL-backed across API instances. One-in-flight model suppression and token-refresh coalescing are still process-local; there is no cross-instance refresh lease. See [`PRODUCTION.md`](../../../docs/PRODUCTION.md).
- Email questions cannot be validated by Google's API and are created as short answer with a warning.
- The list shows the 20 most recent forms; there is no pagination.
