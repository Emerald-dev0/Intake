import type { AiFailureCode } from '../../ai/provider.ts';
import type { FormWarning, ValidationIssue } from '../../../shared/forms.ts';
import type { FormSpecification } from '../specification.ts';
import type { AiOperationContext } from '../../ai/operation-records.ts';
import type { FormProvider } from '../../../shared/connections.ts';
import { planGoogleForm } from '../providers/google/plan.ts';
import { planTypeform } from '../providers/typeform/plan.ts';
import { parseFormSpecification } from '../validation.ts';

// Typeform has no section routing and fewer field types; Google has ordering rules on
// conditional sections.
function planFor(provider: FormProvider, specification: FormSpecification):
  { ok: true; warnings: FormWarning[] } | { ok: false; issues: ValidationIssue[] } {
  if (provider === 'typeform') {
    const planned = planTypeform(specification);
    return planned.ok ? { ok: true, warnings: planned.plan.warnings } : { ok: false, issues: planned.issues };
  }
  const planned = planGoogleForm(specification);
  return planned.ok ? { ok: true, warnings: planned.plan.warnings } : { ok: false, issues: planned.issues };
}

const REPAIRABLE_CODES = ['google_condition_placement', 'google_nested_condition', 'google_condition_source_not_required'];
const FRIENDLY_CODES = ['google_condition_placement', 'google_nested_condition'];

export function placementIssues(value: unknown, provider: FormProvider = 'google'): ValidationIssue[] {
  if (!record(value) || value.status !== 'ready' || !record(value.specification)) return [];
  let specification: FormSpecification;
  try {
    const parsed = parseFormSpecification(value.specification);
    if (!parsed.ok) return [];
    specification = parsed.specification;
  } catch {
    return [];
  }
  const planned = planFor(provider, specification);
  return planned.ok ? [] : planned.issues;
}

export function isRepairablePlacement(issues: ValidationIssue[]): boolean {
  return issues.length > 0 && issues.every(issue => REPAIRABLE_CODES.includes(issue.code));
}

export function friendlyPlacementExplanation(): string {
  return 'Some follow-up questions branch in a way Google Forms cannot lay out: two conditional groups cannot sit back to back, conditions cannot chain, and a question that controls others must always be shown. Intake already tried reshuffling once. Try folding the second follow-up into the first group, splitting this into two forms, or answering the clarifying question so Intake can restructure it with you.';
}

// The model only proposes data. It cannot authorize, save or run a provider operation.
export interface InterpretationInput {
  mode: 'new' | 'revise';
  request: string;
  clarification?: string;
  // The server's own user-owned draft, never a client-supplied specification.
  specification?: FormSpecification;
  // Chosen by the user, never by the model.
  provider: FormProvider;
  telemetry?: AiOperationContext;
}

export interface FormInterpreter {
  interpret(input: InterpretationInput): Promise<unknown>;
}

// `reply` is optional so a provider that omits it degrades instead of failing. The schema and
// prompt still require it.
export type InterpretationResult = (
  | { status: 'ready'; specification: FormSpecification; assumptions: string[]; warnings: FormWarning[] }
  | { status: 'needs_clarification'; question: string }
  | { status: 'unsupported'; explanation: string }
) & { reply?: string };

export type InterpretationErrorCode = AiFailureCode;

export class InterpretationError extends Error {
  readonly code: InterpretationErrorCode;
  constructor(code: InterpretationErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'InterpretationError';
  }
}

const invalid = () => new InterpretationError('model_invalid_output', 'Intake could not validate the interpretation. Your draft was not changed. Try again or rephrase your request.');
const keys = ['status', 'specification', 'assumptions', 'question', 'explanation'];
const replyKey = 'reply';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactly(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const present = Object.keys(value).filter(key => key !== replyKey);
  return present.length === allowed.length && allowed.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

// Null, absent or blank means no reply. A non-string or over-long value fails closed.
function readReply(value: unknown): { valid: boolean; reply?: string } {
  if (value === undefined || value === null) return { valid: true };
  if (typeof value !== 'string') return { valid: false };
  const reply = value.replace(/\s+/g, ' ').trim();
  if (!reply) return { valid: true };
  if (reply.length > 400) return { valid: false };
  return { valid: true, reply };
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
}

// A ready result must pass the strict validator and the target planner. Provider limits become
// an unsupported result, never an approximated draft.
export function assessInterpretation(value: unknown, provider: FormProvider = 'google'): InterpretationResult {
  if (!record(value) || !exactly(value, keys) || !Array.isArray(value.assumptions) || value.assumptions.length > 6 ||
      !value.assumptions.every(item => text(item, 240))) throw invalid();
  const spoken = readReply(value.reply);
  if (!spoken.valid) throw invalid();
  const reply = spoken.reply ? { reply: spoken.reply } : {};

  if (value.status === 'needs_clarification') {
    if (value.specification !== null || value.explanation !== null || value.assumptions.length !== 0 || !text(value.question, 400)) throw invalid();
    return { status: 'needs_clarification', question: value.question.trim(), ...reply };
  }
  if (value.status === 'unsupported') {
    if (value.specification !== null || value.question !== null || value.assumptions.length !== 0 || !text(value.explanation, 500)) throw invalid();
    return { status: 'unsupported', explanation: value.explanation.trim(), ...reply };
  }
  if (value.status !== 'ready' || value.question !== null || value.explanation !== null) throw invalid();

  const parsed = parseFormSpecification(value.specification);
  if (!parsed.ok) throw invalid();
  const planned = planFor(provider, parsed.specification);
  if (!planned.ok) {
    if (planned.issues.length > 0 && planned.issues.every(issue => FRIENDLY_CODES.includes(issue.code))) {
      return { status: 'unsupported', explanation: friendlyPlacementExplanation(), ...reply };
    }
    const explanation = planned.issues.slice(0, 2).map(issue => issue.message).join(' ');
    return { status: 'unsupported', explanation: explanation.length > 500 ? `${explanation.slice(0, 497)}…` : explanation, ...reply };
  }
  return { status: 'ready', specification: parsed.specification, assumptions: value.assumptions.map(item => (item as string).trim()), warnings: planned.warnings, ...reply };
}
