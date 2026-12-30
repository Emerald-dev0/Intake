import type { EditCapability, FormEditItem, FormEditPlan, FormEditSnapshot, NewEditQuestion } from '../../../../shared/form-edit.ts';
import type { QuestionType } from '../../specification.ts';
import { safeFormUrl } from '../../../../shared/forms.ts';
import { editLimitText } from '../../../../shared/edit-limits.ts';
import type { TypeformField, TypeformFormResource, TypeformFieldType, TypeformLogic, TypeformSettings, TypeformWelcomeScreen, TypeformThankYouScreen } from './client.ts';
import { validateFormEditPlan, type ExpectedFormState } from '../../edit-validation.ts';

// Typeform has no per-question API and PATCH only reaches form-level properties, so an edit is a
// full PUT. A PUT deletes every omitted field with its answers and resets an omitted theme, so the
// payload is a deep copy of the live form changing only what the plan names.
// Refused: deleting a question (no responses:read scope to check for answers), changing a type
// (Typeform cannot retype in place), and reordering while logic jumps exist (jumps depend on order).

const EDITABLE_TYPES: ReadonlySet<string> = new Set(['short_text', 'long_text', 'email', 'number', 'date', 'multiple_choice', 'dropdown', 'picture_choice', 'yes_no', 'rating', 'opinion_scale', 'website']);

const CHOICE_TYPES: ReadonlySet<string> = new Set(['multiple_choice', 'dropdown', 'picture_choice']);

const UNTITLED_TYPES: ReadonlySet<string> = new Set(['group', 'payment', 'calendly']);

const CREATABLE: Record<Exclude<QuestionType, 'email'>, TypeformFieldType> = {
  short_text: 'short_text',
  long_text: 'long_text',
  multiple_choice: 'multiple_choice',
  dropdown: 'dropdown',
  checkboxes: 'multiple_choice',
};

export interface TypeformEditCompilation {
  // Never contains ids, links, timestamps or workspaces. The expected end state is the
  // validator's, never a snapshot of this payload: verifying against our own output would
  // report success for a payload that edited the wrong question.
  payload: TypeformEditPayload;
}

export interface TypeformEditPayload {
  title: string;
  fields: TypeformField[];
  settings: TypeformSettings;
  theme?: { href: string };
  welcome_screens: TypeformWelcomeScreen[];
  thankyou_screens: TypeformThankYouScreen[];
  logic: TypeformLogic[];
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isChoiceType(type: string): boolean {
  return CHOICE_TYPES.has(type);
}

// Typeform keeps the visible description on the welcome screen, not the form.
function welcomeDescription(resource: TypeformFormResource): string | undefined {
  const description = resource.welcomeScreens?.[0]?.properties?.description;
  return typeof description === 'string' && description.length > 0 ? description : undefined;
}

function itemIdOf(field: TypeformField, index: number): string {
  return field.ref ?? field.id ?? `field_${index}`;
}

export function typeformEditSnapshot(resource: TypeformFormResource): FormEditSnapshot {
  const editUrl = `https://admin.typeform.com/form/${encodeURIComponent(resource.id)}/edit`;
  const responderUrl = safeFormUrl(resource._links?.display);
  const hasLogic = Array.isArray(resource.logic) && resource.logic.length > 0;
  const items: FormEditItem[] = (resource.fields ?? []).map((field, index) => {
    const type = String(field.type);
    const editable = EDITABLE_TYPES.has(type);
    const capabilities: EditCapability[] = [];
    if (!UNTITLED_TYPES.has(type)) capabilities.push('update_title', 'update_description');
    if (editable) capabilities.push('update_required');
    if (isChoiceType(type)) capabilities.push('update_options');
    // Delete and retype are never offered, and a move is only safe while nothing depends on order.
    if (!hasLogic) capabilities.push('move');
    const choices = Array.isArray(field.properties?.choices)
      ? (field.properties!.choices as Array<{ label?: unknown }>).map(choice => String(choice?.label ?? ''))
      : undefined;
    const description = typeof field.properties?.description === 'string' ? field.properties.description : undefined;
    return {
      itemId: itemIdOf(field, index),
      questionId: itemIdOf(field, index),
      index,
      sectionIndex: 0,
      kind: 'question',
      title: typeof field.title === 'string' ? field.title : '',
      ...(description ? { description } : {}),
      questionType: mapTypeToEditor(type),
      required: field.validations?.required === true,
      ...(choices && choices.length > 0 ? { options: choices } : {}),
      hasRouting: hasLogic && (resource.logic ?? []).some(entry => entry.ref === itemIdOf(field, index)),
      capabilities,
    };
  });
  return {
    providerFormId: resource.id,
    revisionId: String(resource.updatedAt ?? ''),
    title: resource.title ?? '',
    ...(welcomeDescription(resource) ? { description: welcomeDescription(resource)! } : {}),
    editUrl,
    responderUrl,
    items,
    hasSections: false,
    hasBranching: hasLogic,
    isQuiz: false,
  };
}

function mapTypeToEditor(type: string): FormEditItem['questionType'] {
  if (type === 'multiple_choice' || type === 'dropdown') return type;
  if (type === 'picture_choice' || type === 'yes_no') return 'multiple_choice';
  if (type === 'number') return 'short_text';
  if (type === 'website') return 'short_text';
  if (type === 'opinion_scale' || type === 'rating') return 'rating';
  if (type === 'short_text' || type === 'long_text' || type === 'email' || type === 'date') return type;
  return 'unknown';
}

// Compared field by field: `updatedAt` can match across two fast edits.
export function typeformUnchanged(base: FormEditSnapshot, fresh: FormEditSnapshot): boolean {
  if (base.providerFormId !== fresh.providerFormId || base.revisionId !== fresh.revisionId || base.title !== fresh.title ||
      (base.description ?? '') !== (fresh.description ?? '') || base.items.length !== fresh.items.length ||
      base.hasBranching !== fresh.hasBranching) return false;
  return base.items.every((item, index) => {
    const other = fresh.items[index];
    return !!other && item.itemId === other.itemId && item.title === other.title &&
      (item.description ?? '') === (other.description ?? '') && item.questionType === other.questionType &&
      (item.required ?? false) === (other.required ?? false) &&
      JSON.stringify(item.options ?? []) === JSON.stringify(other.options ?? []);
  });
}

export function typeformFingerprint(resource: TypeformFormResource): string {
  return JSON.stringify({
    id: resource.id,
    updatedAt: resource.updatedAt,
    title: resource.title,
    fields: (resource.fields ?? []).map(field => ({
      id: field.id, ref: field.ref, title: field.title, type: field.type,
      required: field.validations?.required === true,
      choices: (field.properties?.choices as unknown) ?? null,
      description: field.properties?.description ?? null,
    })),
    logic: resource.logic ?? [],
    settings: resource.settings ?? null,
    welcome: resource.welcomeScreens ?? null,
    thankyou: resource.thankYouScreens ?? null,
  });
}

// Called with the live resource so the refusal reflects the form as it is now.
export function refuseUnsafeTypeformOperation(resource: TypeformFormResource, plan: FormEditPlan): string | null {
  const byId = new Map<string, TypeformField>();
  (resource.fields ?? []).forEach((field, index) => byId.set(itemIdOf(field, index), field));
  const hasLogic = (resource.logic ?? []).length > 0;
  for (const operation of plan.operations) {
    if (operation.type === 'delete_question') return editLimitText('typeform', 'delete')!;
    if (operation.type === 'update_question' && operation.changes.type !== undefined) return editLimitText('typeform', 'retype')!;
    if (operation.type === 'move_question' && hasLogic) return editLimitText('typeform', 'reorder')!;
    if ('questionId' in operation && !byId.has(operation.questionId)) {
      return 'That question no longer exists on the form. Nothing was changed; review the current Typeform and prepare a new proposal.';
    }
  }
  return null;
}

export function compileTypeformEdit(resource: TypeformFormResource, plan: FormEditPlan): TypeformEditCompilation {
  const refusal = refuseUnsafeTypeformOperation(resource, plan);
  if (refusal) throw new Error(refusal);
  const validation = validateFormEditPlan(typeformEditSnapshot(resource), { summary: plan.summary, operations: plan.operations });
  if (!validation.ok) throw new Error(validation.issues[0]?.message ?? 'This proposal does not pass validation. Nothing was changed.');

  const fields: TypeformField[] = clone(resource.fields ?? []);
  const indexById = new Map<string, number>();
  // Add and move shift every field after them. The index is rebuilt after each structural
  // operation, or a later update lands on whichever question now sits at the old index.
  const rebuildIndex = () => {
    indexById.clear();
    fields.forEach((field, index) => indexById.set(itemIdOf(field, index), index));
  };
  rebuildIndex();

  let title = resource.title ?? '';
  let description = welcomeDescription(resource);

  for (const operation of plan.operations) {
    if (operation.type === 'update_title') {
      title = operation.title;
      continue;
    }
    if (operation.type === 'update_description') {
      description = operation.description;
      continue;
    }
    if (operation.type === 'add_question') {
      const field = newField(operation.question);
      const position = operation.position ?? fields.length;
      if (position < 0 || position > fields.length) throw new Error('That position does not exist on the current form.');
      fields.splice(position, 0, field);
      rebuildIndex();
      continue;
    }
    if (operation.type === 'move_question') {
      const from = indexById.get(operation.questionId);
      if (from === undefined) throw new Error('That question no longer exists on the form.');
      const [moved] = fields.splice(from, 1);
      // Position is the final index after removal, the same meaning the validator gives it.
      if (operation.position < 0 || operation.position > fields.length) throw new Error('That position does not exist on the current form.');
      fields.splice(operation.position, 0, moved);
      rebuildIndex();
      continue;
    }
    if (operation.type !== 'update_question') throw new Error('That change is not supported on Typeform.');
    const at = indexById.get(operation.questionId);
    if (at === undefined) throw new Error('That question no longer exists on the form.');
    const field = fields[at];
    const changes = operation.changes;
    if (changes.title !== undefined) field.title = changes.title;
    if (changes.description !== undefined) {
      const properties = { ...(field.properties ?? {}) };
      if (changes.description) properties.description = changes.description;
      else delete properties.description;
      field.properties = properties;
    }
    if (changes.required !== undefined) field.validations = { ...(field.validations ?? {}), required: changes.required };
    if (changes.options !== undefined) {
      if (!isChoiceType(String(field.type))) throw new Error('Only choice questions have an option list to change.');
      const existing = Array.isArray(field.properties?.choices) ? (field.properties!.choices as Array<Record<string, unknown>>) : [];
      field.properties = {
        ...(field.properties ?? {}),
        // Keep each surviving choice object (attachments, ids) and relabel it.
        choices: changes.options.map((label: string, index: number) => (existing[index] ? { ...existing[index], label } : { label })),
      };
    }
  }

  const welcomeScreens = clone(resource.welcomeScreens ?? []);
  if (description !== welcomeDescription(resource) && welcomeScreens.length > 0) {
    welcomeScreens[0] = {
      ...welcomeScreens[0],
      properties: { ...welcomeScreens[0].properties, description: description ?? '' },
    };
  }

  const themeHref = resource.theme?.href ?? (resource.theme?.id ? `https://api.typeform.com/themes/${resource.theme.id}` : undefined);
  const payload: TypeformEditPayload = {
    title,
    fields,
    settings: clone(resource.settings ?? ({} as TypeformSettings)),
    ...(themeHref ? { theme: { href: themeHref } } : {}),
    welcome_screens: welcomeScreens,
    thankyou_screens: clone(resource.thankYouScreens ?? []),
    logic: clone(resource.logic ?? []),
  };

  // Refuse to send a payload that does not already match the validated end state, so a
  // compiler mistake is caught before the PUT, not reported as success after it.
  const verdict = verifyTypeformEdit(resource, { ...resource, title, welcomeScreens, fields }, validation.expected);
  if (!verdict.ok) throw new Error('This proposal could not be built exactly as validated. Nothing was changed.');
  return { payload };
}

function newField(question: NewEditQuestion): TypeformField {
  const type = CREATABLE[question.type];
  const field: TypeformField = {
    title: question.title,
    type,
    properties: {},
    validations: { required: question.required === true },
  };
  if (question.description) field.properties = { ...field.properties, description: question.description };
  if (isChoiceType(type)) {
    field.properties = {
      ...field.properties,
      choices: (question.options ?? []).map(label => ({ label })),
      ...(question.type === 'checkboxes' ? { allow_multiple_selection: true } : {}),
    };
  }
  return field;
}

function survivingIds(resource: TypeformFormResource): string[] {
  return (resource.fields ?? []).map((field, index) => itemIdOf(field, index));
}

export type TypeformVerification =
  | { ok: true }
  | { ok: false; reason: 'missing_fields'; detail: string }
  | { ok: false; reason: 'changed_fields'; detail: string }
  | { ok: false; reason: 'value_mismatch'; detail: string };

// A vanished field (Typeform deleted data) is reported apart from an unchanged value, because
// the caller blocks on it. The comparison is positional against the validator's expected
// state: every question must be the one the proposal named, in the proposed order, with the
// proposed values. Comparing against a snapshot of our own payload would pass a payload
// that edited the wrong question.
export function verifyTypeformEdit(before: TypeformFormResource, after: TypeformFormResource, expected: ExpectedFormState): TypeformVerification {
  const kept = survivingIds(before);
  const afterIds = survivingIds(after);
  for (const id of kept) {
    if (!afterIds.includes(id)) return { ok: false, reason: 'missing_fields', detail: 'A question that was on the form is missing after the update.' };
  }
  const actual = typeformEditSnapshot(after);
  if (actual.items.length !== expected.items.length) {
    return { ok: false, reason: 'changed_fields', detail: `Typeform returned ${actual.items.length} questions; the proposal expected ${expected.items.length}.` };
  }
  if (actual.title !== expected.title) return { ok: false, reason: 'value_mismatch', detail: 'The form title did not change as proposed.' };
  if ((actual.description ?? '') !== expected.description) return { ok: false, reason: 'value_mismatch', detail: 'The form description did not change as proposed.' };
  for (const [index, want] of expected.items.entries()) {
    const got = actual.items[index];
    if (want.existingItem) {
      if (got.questionId !== want.existingItem.questionId) {
        return { ok: false, reason: 'changed_fields', detail: 'The questions are not in the proposed order.' };
      }
      const title = want.question?.title ?? want.existingItem.title;
      const description = want.question ? (want.question.description ?? '') : (want.existingItem.description ?? '');
      const required = want.question?.required ?? want.existingItem.required ?? false;
      const options = want.question?.options ?? want.existingItem.options ?? [];
      if (got.title !== title) return { ok: false, reason: 'value_mismatch', detail: `The title of “${title}” did not change as proposed.` };
      if ((got.description ?? '') !== description) return { ok: false, reason: 'value_mismatch', detail: `The description of “${title}” did not change as proposed.` };
      if ((got.required ?? false) !== required) return { ok: false, reason: 'value_mismatch', detail: `The required setting of “${title}” did not change as proposed.` };
      if (JSON.stringify(got.options ?? []) !== JSON.stringify(options)) return { ok: false, reason: 'value_mismatch', detail: `The options of “${title}” did not change as proposed.` };
      continue;
    }
    const added = want.question;
    if (!added || (got.questionId !== undefined && kept.includes(got.questionId))) {
      return { ok: false, reason: 'changed_fields', detail: 'A proposed new question is not where the proposal put it.' };
    }
    const type = added.type === 'checkboxes' ? 'multiple_choice' : added.type;
    if (got.title !== added.title || got.questionType !== type ||
        (got.required ?? false) !== added.required ||
        (got.description ?? '') !== (added.description ?? '') ||
        JSON.stringify(got.options ?? []) !== JSON.stringify(added.options ?? [])) {
      return { ok: false, reason: 'value_mismatch', detail: `The new question “${added.title}” did not arrive as proposed.` };
    }
  }
  return { ok: true };
}

export const TYPEFORM_EDIT_NOTE = 'Typeform forms are edited by rewriting the whole form from a fresh read: Intake preserves logic, settings, screens and every untouched question, and refuses changes Typeform cannot make safely (deleting a question, changing its type, reordering a form with logic).';
