/** Security: prices are server-side and deterministic. Neither the model nor the browser sets a price. */

export interface CreationComplexity {
  questionCount: number;
  conditionalCount: number;
}

export interface EditComplexity {
  operationCount: number;
  structuralCount: number;
  touchedQuestions: number;
}

import type { PublicCreditCostGuide } from '../../shared/credits.ts';

export const MIN_CREATION_COST = 2;
export const MAX_CREATION_COST = 5;
export const MIN_EDIT_COST = 1;
export const MAX_EDIT_COST = 5;

export function costForFormCreation(input: CreationComplexity): number {
  const questions = Math.max(0, Math.trunc(input.questionCount));
  const conditions = Math.max(0, Math.trunc(input.conditionalCount));
  const score = questions + 3 * conditions;
  if (score <= 8) return 2;
  if (score <= 14) return 3;
  if (score <= 24) return 4;
  return 5;
}

/** Thresholds never depend on model output. */
export function costForFormEdit(input: EditComplexity): number {
  const operations = Math.max(0, Math.trunc(input.operationCount));
  const structural = Math.max(0, Math.trunc(input.structuralCount));
  const touched = Math.max(0, Math.trunc(input.touchedQuestions));
  if (operations <= 1) return 1;
  if (operations <= 3) return structural >= 2 ? 3 : 2;
  if (operations <= 6) return 3;
  if (operations <= 12) return touched >= 5 ? 5 : 4;
  return 5;
}

export function creationComplexity(specification: { questions: readonly { visibility?: unknown }[] }): CreationComplexity {
  return {
    questionCount: specification.questions.length,
    conditionalCount: specification.questions.filter(question => question.visibility !== undefined && question.visibility !== null).length,
  };
}

const STRUCTURAL_OPERATIONS = new Set(['add_question', 'delete_question', 'move_question']);

export function editComplexity(plan: { operations: readonly { type: string; questionId?: string }[] }): EditComplexity {
  const touched = new Set<string>();
  let structural = 0;
  for (const operation of plan.operations) {
    if (STRUCTURAL_OPERATIONS.has(operation.type)) structural += 1;
    if (operation.questionId) touched.add(operation.questionId);
  }
  return { operationCount: plan.operations.length, structuralCount: structural, touchedQuestions: touched.size };
}

export const DEV_INSIGHTS_COST = 3;

/** Uses the same classifiers that charge, so estimates match. */
export function publicCreditCostGuide(): PublicCreditCostGuide {
  return {
    formCreate: {
      min: MIN_CREATION_COST,
      max: MAX_CREATION_COST,
      standard: costForFormCreation({ questionCount: 6, conditionalCount: 0 }),
      complexMin: costForFormCreation({ questionCount: 9, conditionalCount: 0 }),
    },
    formEdit: {
      min: MIN_EDIT_COST,
      max: MAX_EDIT_COST,
      singleChange: costForFormEdit({ operationCount: 1, structuralCount: 0, touchedQuestions: 1 }),
      majorMin: costForFormEdit({ operationCount: 4, structuralCount: 2, touchedQuestions: 3 }),
    },
  };
}
