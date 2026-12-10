// `multiple_choice` is one answer; several answers is `checkboxes`.

export const QUESTION_TYPES = ['short_text', 'long_text', 'email', 'multiple_choice', 'dropdown', 'checkboxes'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const CHOICE_TYPES: readonly QuestionType[] = ['multiple_choice', 'dropdown', 'checkboxes'];

/** Only single-answer types can drive visibility: no provider routes on several answers. */
export const SINGLE_ANSWER_CHOICE_TYPES: readonly QuestionType[] = ['multiple_choice', 'dropdown'];

export interface VisibilityRule {
  when: { question: string; equals: string };
}

export interface QuestionSpecification {
  id: string;
  title: string;
  description?: string;
  type: QuestionType;
  required?: boolean;
  options?: string[];
  visibility?: VisibilityRule;
}

export interface FormSpecification {
  title: string;
  description?: string;
  questions: QuestionSpecification[];
}

/** Intake's own conservative limits, not Google's. */
export const SPEC_LIMITS = {
  maxQuestions: 100,
  maxFormTitle: 200,
  maxFormDescription: 2000,
  maxQuestionTitle: 500,
  maxQuestionDescription: 1000,
  maxOptions: 100,
  maxOptionLength: 200,
  maxIdLength: 64,
} as const;

export const SPEC_VERSION = 1;
