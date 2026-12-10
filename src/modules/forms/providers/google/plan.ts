import type { FormWarning, ValidationIssue } from '../../../../shared/forms.ts';
import type { FormSpecification, QuestionSpecification } from '../../specification.ts';

// Google has no per-question show/hide, only section routing from radio or dropdown options, so
// visibility rules compile to sections and layouts routing cannot express are refused.
// batchUpdate validates sub-requests in order, so an option can only name a section that already
// exists. The first batch builds the final structure without that routing; a second batch recreates
// each routed question at the same position and deletes the plain copy.

export type GoogleOption = {
  value: string;
  goToAction?: 'NEXT_SECTION' | 'SUBMIT_FORM';
  goToSectionId?: string;
};

export interface GoogleItem {
  itemId?: string;
  title?: string;
  description?: string;
  pageBreakItem?: Record<string, never>;
  questionItem?: {
    question: {
      questionId?: string;
      required?: boolean;
      textQuestion?: { paragraph: boolean };
      choiceQuestion?: { type: 'RADIO' | 'CHECKBOX' | 'DROP_DOWN'; options: GoogleOption[]; shuffle?: boolean };
    };
  };
}

export type GoogleRequest =
  | { updateFormInfo: { info: { title?: string; description?: string }; updateMask: string } }
  | { createItem: { item: GoogleItem; location: { index: number } } }
  | { updateItem: { item: GoogleItem; location: { index: number }; updateMask: string } }
  | { moveItem: { originalLocation: { index: number }; newLocation: { index: number } } }
  | { deleteItem: { location: { index: number } } };

export type RouteTarget = { type: 'next' } | { type: 'submit' } | { type: 'section'; key: string };

export interface PlannedRoute {
  value: string;
  target: RouteTarget;
}

export interface PlannedSection {
  kind: 'section';
  key: string;
}

export interface PlannedQuestion {
  kind: 'question';
  key: string;
  question: QuestionSpecification;
  routes?: PlannedRoute[];
}

export type PlannedItem = PlannedSection | PlannedQuestion;

export interface GoogleFormPlan {
  title: string;
  description?: string;
  items: PlannedItem[];
  warnings: FormWarning[];
}

export type PlanResult = { ok: true; plan: GoogleFormPlan } | { ok: false; issues: ValidationIssue[] };

interface Run {
  start: number;
  end: number;
  key: string | null;
  condition: { question: string; equals: string } | null;
}

function label(question: QuestionSpecification): string {
  return `"${question.id}"`;
}

export function planGoogleForm(specification: FormSpecification): PlanResult {
  const questions = specification.questions;
  const indexById = new Map<string, number>();
  questions.forEach((question, index) => indexById.set(question.id, index));

  const sourceOf = (question: QuestionSpecification): number => {
    if (!question.visibility) return -1;
    const found = indexById.get(question.visibility.when.question);
    if (found === undefined) throw new Error('planGoogleForm requires a validated specification');
    return found;
  };

  const runs: Run[] = [];
  questions.forEach((question, index) => {
    const condition = question.visibility?.when ?? null;
    const key = condition ? `${condition.question}\u0000${condition.equals}` : null;
    const last = runs[runs.length - 1];
    if (last && last.key === key) last.end = index + 1;
    else runs.push({ start: index, end: index + 1, key, condition });
  });

  const issues: ValidationIssue[] = [];

  // Conditions cannot be chained: the controlling question must always be shown.
  questions.forEach((question, index) => {
    const source = sourceOf(question);
    if (source < 0) return;
    if (questions[source].visibility) {
      issues.push({
        code: 'google_nested_condition',
        path: `questions[${index}].visibility`,
        message: `${label(question)} depends on ${label(questions[source])}, which is itself conditional. Google Forms cannot chain conditions this way, so the question that controls other questions must always be shown.`,
        hint: `Remove the visibility rule from "${questions[source].id}", or make "${question.id}" depend on a question that is always shown.`,
      });
    }
  });

  // A conditional group must directly follow the always-shown questions that hold its controller.
  runs.forEach((run, position) => {
    if (!run.condition) return;
    const first = questions[run.start];
    const source = sourceOf(first);
    const previous = runs[position - 1];
    if (!previous) return;
    if (previous.condition) {
      issues.push({
        code: 'google_condition_placement',
        path: `questions[${run.start}].visibility`,
        message: `${label(first)} starts a conditional group right after another conditional group. Google Forms can only skip a section from the question that leads into it, so two conditional groups cannot sit back to back.`,
        hint: `Put the controlling question "${questions[source].id}" directly before this group, after the earlier group's questions, or give both groups the same condition.`,
      });
    } else if (source < previous.start || source >= previous.end) {
      issues.push({
        code: 'google_condition_placement',
        path: `questions[${run.start}].visibility`,
        message: `${label(first)} depends on "${questions[source].id}", but other questions sit between them. In Google Forms a conditional group must come directly after the always-shown questions that contain its controlling question.`,
        hint: `Move "${first.id}" (and any questions with the same condition) so they follow the group that contains "${questions[source].id}" without another conditional group in between.`,
      });
    }
  });

  // Skipping only works if an unanswered controlling question cannot slip through to the group.
  const checkedSources = new Set<number>();
  questions.forEach(question => {
    const source = sourceOf(question);
    if (source < 0 || checkedSources.has(source)) return;
    checkedSources.add(source);
    if (!questions[source].required) {
      issues.push({
        code: 'google_condition_source_not_required',
        path: `questions[${source}].required`,
        message: `"${questions[source].id}" controls which questions appear, so it must be required in Google Forms. If it were optional, a respondent who skipped it would still be sent to the conditional questions.`,
        hint: `Set "required": true on "${questions[source].id}".`,
      });
    }
  });

  if (issues.length > 0) return { ok: false, issues };

  const sectionKey = (position: number): string => `section_${position}`;
  const items: PlannedItem[] = [];
  const byQuestionId = new Map<string, PlannedQuestion>();
  runs.forEach((run, position) => {
    if (position > 0) items.push({ kind: 'section', key: sectionKey(position) });
    for (let index = run.start; index < run.end; index += 1) {
      const question = questions[index];
      const planned: PlannedQuestion = { kind: 'question', key: `question:${question.id}`, question };
      byQuestionId.set(question.id, planned);
      items.push(planned);
    }
  });

  runs.forEach((run, position) => {
    if (!run.condition) return;
    const controller = byQuestionId.get(run.condition.question);
    const source = questions[indexById.get(run.condition.question) as number];
    if (!controller || !source.options) return;
    const join = runs[position + 1];
    controller.routes = source.options.map(value => ({
      value,
      target: value === run.condition!.equals ? { type: 'next' } : join ? { type: 'section', key: sectionKey(position + 1) } : { type: 'submit' },
    }));
  });

  const warnings: FormWarning[] = [];
  for (const question of questions) {
    if (question.type === 'email') {
      warnings.push({
        code: 'email_validation_unavailable',
        questionId: question.id,
        message: `"${question.title}" was created as a short-answer question. The Google Forms API cannot turn on email validation, so Google will not check the format. Add it in Google Forms if you need it.`,
      });
    }
  }

  return { ok: true, plan: { title: specification.title, ...(specification.description ? { description: specification.description } : {}), items, warnings } };
}

// Routing to a section can only be added after the section exists.
function isDeferred(item: PlannedItem): item is PlannedQuestion {
  return item.kind === 'question' && !!item.routes?.some(route => route.target.type === 'section');
}

export function hasDeferredRouting(plan: GoogleFormPlan): boolean {
  return plan.items.some(isDeferred);
}

function buildItem(item: PlannedItem, sectionIds: ReadonlyMap<string, string> | null): GoogleItem {
  if (item.kind === 'section') return { pageBreakItem: {} };
  const { question } = item;
  const routes = sectionIds === null && isDeferred(item) ? undefined : item.routes;
  const google: GoogleItem = { title: question.title };
  if (question.description) google.description = question.description;
  const base = question.required ? { required: true } : {};
  if (question.type === 'short_text' || question.type === 'email') {
    google.questionItem = { question: { ...base, textQuestion: { paragraph: false } } };
  } else if (question.type === 'long_text') {
    google.questionItem = { question: { ...base, textQuestion: { paragraph: true } } };
  } else {
    const type = question.type === 'multiple_choice' ? 'RADIO' : question.type === 'dropdown' ? 'DROP_DOWN' : 'CHECKBOX';
    const options: GoogleOption[] = (question.options ?? []).map(value => {
      const route = routes?.find(candidate => candidate.value === value);
      if (!route) return { value };
      if (route.target.type === 'next') return { value, goToAction: 'NEXT_SECTION' };
      if (route.target.type === 'submit') return { value, goToAction: 'SUBMIT_FORM' };
      const sectionId = sectionIds?.get(route.target.key);
      if (!sectionId) throw new Error('A section id is required before its routing question can be created');
      return { value, goToSectionId: sectionId };
    });
    google.questionItem = { question: { ...base, choiceQuestion: { type, options } } };
  }
  return google;
}

export function buildGoogleQuestionItem(question: QuestionSpecification): GoogleItem {
  return buildItem({ kind: 'question', key: `question:${question.id}`, question }, null);
}

export interface InitialBatch {
  requests: GoogleRequest[];
  keys: (string | null)[];
}

// Indexes are consecutive from zero because requests apply in order.
export function buildInitialBatch(plan: GoogleFormPlan): InitialBatch {
  const requests: GoogleRequest[] = [];
  const keys: (string | null)[] = [];
  if (plan.description) {
    requests.push({ updateFormInfo: { info: { description: plan.description }, updateMask: 'description' } });
    keys.push(null);
  }
  plan.items.forEach((item, index) => {
    requests.push({ createItem: { item: buildItem(item, null), location: { index } } });
    keys.push(item.key);
  });
  return { requests, keys };
}

// Creating the routed copy pushes the plain copy down one place; deleting it leaves every later
// position where it was.
export function buildRoutingBatch(plan: GoogleFormPlan, sectionIds: ReadonlyMap<string, string>): GoogleRequest[] {
  const requests: GoogleRequest[] = [];
  plan.items.forEach((item, finalIndex) => {
    if (!isDeferred(item)) return;
    requests.push({ createItem: { item: buildItem(item, sectionIds), location: { index: finalIndex } } });
    requests.push({ deleteItem: { location: { index: finalIndex + 1 } } });
  });
  return requests;
}

export function countQuestions(plan: GoogleFormPlan): number {
  return plan.items.filter(item => item.kind === 'question').length;
}
