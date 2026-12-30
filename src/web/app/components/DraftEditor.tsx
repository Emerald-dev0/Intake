import { useState, type ChangeEvent } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon, ArrowDown01Icon, ArrowUp01Icon, Cancel01Icon, CheckmarkSquare02Icon, Copy01Icon,
  Delete02Icon, ListViewIcon, Mail01Icon, ParagraphIcon, RadioButtonIcon, TextIcon,
} from '@hugeicons/core-free-icons';
import {
  CHOICE_TYPES, QUESTION_TYPES, SPEC_LIMITS,
  type QuestionType, type QuestionSpecification, type FormSpecification,
} from '../../../shared/specification.ts';

const TYPE_LABELS: Record<QuestionType, string> = {
  short_text: 'Short answer',
  long_text: 'Paragraph',
  email: 'Email',
  multiple_choice: 'Multiple choice',
  dropdown: 'Dropdown',
  checkboxes: 'Checkboxes',
};

const TYPE_ICONS: Record<QuestionType, typeof TextIcon> = {
  short_text: TextIcon,
  long_text: ParagraphIcon,
  email: Mail01Icon,
  multiple_choice: RadioButtonIcon,
  dropdown: ListViewIcon,
  checkboxes: CheckmarkSquare02Icon,
};

export type EditorSaveState = 'saved' | 'unsaved' | 'saving' | 'error';

interface DraftEditorProps {
  /** The local copy being edited. It changes on every keystroke, saved or not. */
  spec: FormSpecification;
  saveState: EditorSaveState;
  saveError: string | null;
  onChange: (spec: FormSpecification) => void;
  onSave: () => void;
  onCancel: () => void;
  disabled?: boolean;
}

function generateId(): string {
  return `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function getDefaultOptions(type: QuestionType): string[] {
  return CHOICE_TYPES.includes(type) ? ['Option 1', 'Option 2'] : [];
}

/** Plain reasons this local copy cannot be saved yet, in the order a person would fix them. */
export function editorProblems(spec: FormSpecification): string[] {
  const problems: string[] = [];
  if (!spec.title.trim()) problems.push('Give your form a title before saving.');
  if (spec.questions.length === 0) problems.push('Add at least one question before saving.');
  if (spec.questions.length > SPEC_LIMITS.maxQuestions) {
    problems.push(`A form can have up to ${SPEC_LIMITS.maxQuestions} questions. Remove a few before saving.`);
  }
  spec.questions.forEach((_question, index) => {
    const problem = questionProblem(spec, index);
    if (problem) problems.push(problem);
  });
  return problems;
}

function questionProblem(spec: FormSpecification, index: number): string | null {
  const question = spec.questions[index];
  const label = `Question ${index + 1}`;
  if (!question.title.trim()) return `${label} needs a title before saving.`;
  if (CHOICE_TYPES.includes(question.type)) {
    const options = question.options ?? [];
    if (options.length === 0 || options.some(option => !option.trim())) {
      return `${label}: every option needs text before saving.`;
    }
    const seen = new Set<string>();
    for (const option of options) {
      const key = option.trim().toLowerCase();
      if (seen.has(key)) return `${label} has the same option twice. Make each option different before saving.`;
      seen.add(key);
    }
  }
  const rule = question.visibility?.when;
  if (rule) {
    const controllerIndex = spec.questions.findIndex(candidate => candidate.id === rule.question);
    const controller = spec.questions[controllerIndex];
    const stillMatches = controllerIndex >= 0 && controllerIndex < index &&
      (controller.type === 'multiple_choice' || controller.type === 'dropdown') &&
      (controller.options ?? []).some(option => option.trim().toLowerCase() === rule.equals.trim().toLowerCase());
    if (!stillMatches) {
      return `${label} only shows for an earlier answer that has changed. Put that answer back, or remove this question, before saving.`;
    }
  }
  return null;
}

const SAVE_LABEL: Record<EditorSaveState, string> = {
  saved: 'All changes saved.',
  unsaved: 'Unsaved changes. They save on their own in a moment.',
  saving: 'Saving your changes...',
  error: 'Your changes are not saved yet.',
};

export function DraftEditor({ spec, saveState, saveError, onChange, onSave, onCancel, disabled }: DraftEditorProps) {
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [newQuestionType, setNewQuestionType] = useState<QuestionType>('short_text');
  const questions = spec.questions;

  const changeQuestions = (next: QuestionSpecification[]) => onChange({ ...spec, questions: next });

  const updateQuestion = (index: number, updates: Partial<QuestionSpecification>) => {
    changeQuestions(questions.map((question, at) => {
      if (at !== index) return question;
      const next = { ...question, ...updates };
      if (updates.options === undefined && 'options' in updates) delete next.options;
      return next;
    }));
  };

  const addQuestion = () => {
    const question: QuestionSpecification = {
      id: generateId(),
      title: '',
      type: newQuestionType,
      required: false,
      ...(CHOICE_TYPES.includes(newQuestionType) ? { options: getDefaultOptions(newQuestionType) } : {}),
    };
    changeQuestions([...questions, question]);
    setShowAddDialog(false);
    setEditingIndex(questions.length);
  };

  const removeQuestion = (index: number) => {
    changeQuestions(questions.filter((_, at) => at !== index));
    setEditingIndex(current => current === null || current === index ? null : current > index ? current - 1 : current);
  };

  const moveQuestion = (fromIndex: number, toIndex: number) => {
    const next = [...questions];
    const [item] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, item);
    changeQuestions(next);
    setEditingIndex(current => current === fromIndex ? toIndex : current);
  };

  const duplicateQuestion = (index: number) => {
    const original = questions[index];
    const duplicated: QuestionSpecification = {
      ...original,
      id: generateId(),
      title: `${original.title} (copy)`.slice(0, SPEC_LIMITS.maxQuestionTitle),
      ...(original.options ? { options: [...original.options] } : {}),
    };
    const next = [...questions];
    next.splice(index + 1, 0, duplicated);
    changeQuestions(next);
  };

  return (
    <section className="draft-editor" aria-labelledby="editor-title">
      <div className="draft-editor-header">
        <div>
          <span className="forms-legend">02 / EDIT QUESTIONS DIRECTLY</span>
          <h2 id="editor-title">Review and refine your form</h2>
          <p className="draft-editor-hint">Click any question to edit it. Changes save on their own, and you can keep typing while they do.</p>
          <p className="draft-editor-hint" role="status">
            {saveState === 'error' && saveError ? saveError : SAVE_LABEL[saveState]}
          </p>
        </div>
        <div className="draft-editor-actions" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {saveState !== 'saved' && (
            <button type="button" className="btn btn-accent" onClick={onSave} disabled={disabled || saveState === 'saving'}>
              Save changes
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={disabled}>
            Back to chat
          </button>
        </div>
      </div>

      <div className="draft-editor-form">
        <div className="form-meta">
          <label htmlFor="form-title">Form title</label>
          <input
            id="form-title"
            type="text"
            value={spec.title}
            onChange={(event: ChangeEvent<HTMLInputElement>) => onChange({ ...spec, title: event.target.value })}
            maxLength={SPEC_LIMITS.maxFormTitle}
            disabled={disabled}
            required
          />
          {!spec.title.trim() && <p className="field-error" role="alert">Give your form a title before saving.</p>}
          <label htmlFor="form-description">Description (optional)</label>
          <textarea
            id="form-description"
            value={spec.description ?? ''}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>) => onChange({ ...spec, description: event.target.value })}
            maxLength={SPEC_LIMITS.maxFormDescription}
            rows={2}
            disabled={disabled}
          />
        </div>

        <div className="questions-list" role="list" aria-label="Form questions">
          {questions.length === 0 ? (
            <div className="questions-empty">
              <p>No questions yet. Add your first question to get started.</p>
              <button type="button" className="btn btn-accent" onClick={() => setShowAddDialog(true)} disabled={disabled}>
                <HugeiconsIcon icon={Add01Icon} size={16} strokeWidth={1.8} aria-hidden /> Add question
              </button>
            </div>
          ) : (
            questions.map((question, index) => (
              <QuestionItem
                key={question.id}
                index={index}
                question={question}
                isEditing={editingIndex === index}
                onEdit={() => setEditingIndex(index)}
                onClose={() => setEditingIndex(null)}
                onUpdate={updates => updateQuestion(index, updates)}
                onRemove={() => removeQuestion(index)}
                onDuplicate={() => duplicateQuestion(index)}
                onMoveUp={() => index > 0 && moveQuestion(index, index - 1)}
                onMoveDown={() => index < questions.length - 1 && moveQuestion(index, index + 1)}
                error={questionProblem(spec, index)}
                disabled={disabled}
                totalQuestions={questions.length}
              />
            ))
          )}
        </div>

        {questions.length > 0 && (
          <div className="questions-footer">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setShowAddDialog(true)}
              disabled={disabled || questions.length >= SPEC_LIMITS.maxQuestions}
            >
              <HugeiconsIcon icon={Add01Icon} size={16} strokeWidth={1.8} aria-hidden /> Add question
            </button>
            <span className="question-count">{questions.length} question{questions.length !== 1 ? 's' : ''}</span>
          </div>
        )}
      </div>

      {showAddDialog && (
        <div className="modal-backdrop" onClick={() => setShowAddDialog(false)} role="dialog" aria-modal="true" aria-labelledby="add-question-title">
          <div className="modal" onClick={event => event.stopPropagation()}>
            <h3 id="add-question-title">Add a new question</h3>
            <p>Choose the question type, then write it in the editor.</p>
            <div className="question-type-grid">
              {QUESTION_TYPES.map(type => (
                <button
                  key={type}
                  type="button"
                  className={`question-type-option ${newQuestionType === type ? 'selected' : ''}`}
                  onClick={() => setNewQuestionType(type)}
                  disabled={disabled}
                >
                  <span className="type-icon"><HugeiconsIcon icon={TYPE_ICONS[type]} size={22} strokeWidth={1.6} aria-hidden /></span>
                  <span className="type-label">{TYPE_LABELS[type]}</span>
                </button>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setShowAddDialog(false)}>Cancel</button>
              <button type="button" className="btn btn-accent" onClick={addQuestion} disabled={disabled}>Add this question</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

interface QuestionItemProps {
  index: number;
  question: QuestionSpecification;
  isEditing: boolean;
  onEdit: () => void;
  onClose: () => void;
  onUpdate: (updates: Partial<QuestionSpecification>) => void;
  onRemove: () => void;
  onDuplicate: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  error: string | null;
  disabled?: boolean;
  totalQuestions: number;
}

function QuestionItem({
  index, question, isEditing, onEdit, onClose, onUpdate, onRemove, onDuplicate,
  onMoveUp, onMoveDown, error, disabled, totalQuestions,
}: QuestionItemProps) {
  const isChoiceType = CHOICE_TYPES.includes(question.type);
  const options = question.options ?? [];

  const handleTypeChange = (newType: QuestionType) => {
    if (CHOICE_TYPES.includes(newType)) {
      onUpdate({ type: newType, options: isChoiceType && options.length > 0 ? options : getDefaultOptions(newType) });
    } else {
      onUpdate({ type: newType, options: undefined });
    }
  };

  return (
    <article className={`question-item ${isEditing ? 'editing' : ''} ${error ? 'has-error' : ''}`} role="listitem">
      <div className="question-handle" aria-hidden="true">
        <span className="question-number">{index + 1}</span>
      </div>

      {!isEditing ? (
        <div
          className="question-preview"
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-label={`Edit question ${index + 1}: ${question.title || 'untitled question'}`}
          onClick={() => { if (!disabled) onEdit(); }}
          onKeyDown={event => {
            if (!disabled && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onEdit(); }
          }}
        >
          <div className="question-preview-main">
            <h3>{question.title || 'Untitled question'}</h3>
            <div className="question-preview-meta">
              <span className={`question-type-badge ${question.type}`}>{TYPE_LABELS[question.type]}</span>
              <span className={question.required ? 'required-badge' : 'optional-badge'}>
                {question.required ? 'Required' : 'Optional'}
              </span>
            </div>
            {error && <p className="field-error" role="alert">{error}</p>}
          </div>
          <div className="question-preview-actions">
            <button
              type="button" className="icon-btn" title="Duplicate" aria-label={`Duplicate question ${index + 1}`}
              onClick={event => { event.stopPropagation(); onDuplicate(); }} disabled={disabled}
            >
              <HugeiconsIcon icon={Copy01Icon} size={16} strokeWidth={1.6} aria-hidden />
            </button>
            <button
              type="button" className="icon-btn" title="Delete" aria-label={`Delete question ${index + 1}`}
              onClick={event => { event.stopPropagation(); onRemove(); }} disabled={disabled}
            >
              <HugeiconsIcon icon={Delete02Icon} size={16} strokeWidth={1.6} aria-hidden />
            </button>
          </div>
        </div>
      ) : (
        <div className="question-editor">
          <div className="editor-header">
            <select
              value={question.type}
              onChange={event => handleTypeChange(event.target.value as QuestionType)}
              disabled={disabled}
              aria-label="Question type"
            >
              {QUESTION_TYPES.map(type => <option key={type} value={type}>{TYPE_LABELS[type]}</option>)}
            </select>
            <div className="editor-header-actions">
              <label className="required-toggle">
                <input
                  type="checkbox"
                  checked={question.required ?? false}
                  onChange={event => onUpdate({ required: event.target.checked })}
                  disabled={disabled}
                />
                <span>Required</span>
              </label>
              <button type="button" className="icon-btn" onClick={onClose} title="Done editing" aria-label="Done editing this question" disabled={disabled}>
                <HugeiconsIcon icon={Cancel01Icon} size={16} strokeWidth={1.6} aria-hidden />
              </button>
            </div>
          </div>

          <label htmlFor={`question-title-${question.id}`} className="sr-only">Question text</label>
          <input
            id={`question-title-${question.id}`}
            type="text"
            value={question.title}
            onChange={event => onUpdate({ title: event.target.value })}
            placeholder="Enter your question"
            maxLength={SPEC_LIMITS.maxQuestionTitle}
            disabled={disabled}
            autoFocus
          />
          <label htmlFor={`question-desc-${question.id}`} className="sr-only">Help text (optional)</label>
          <textarea
            id={`question-desc-${question.id}`}
            value={question.description ?? ''}
            onChange={event => onUpdate({ description: event.target.value })}
            placeholder="Help text (optional)"
            maxLength={SPEC_LIMITS.maxQuestionDescription}
            rows={2}
            disabled={disabled}
          />

          {isChoiceType && (
            <div className="options-editor">
              <span className="forms-legend">Answer options</span>
              {options.map((option, optionIndex) => (
                <div key={optionIndex} className="option-row">
                  <input
                    type="text"
                    value={option}
                    onChange={event => onUpdate({ options: options.map((at, i) => i === optionIndex ? event.target.value : at) })}
                    placeholder={`Option ${optionIndex + 1}`}
                    maxLength={SPEC_LIMITS.maxOptionLength}
                    disabled={disabled}
                    aria-label={`Option ${optionIndex + 1} for question ${index + 1}`}
                  />
                  <button
                    type="button"
                    className="icon-btn option-remove"
                    onClick={() => onUpdate({ options: options.filter((_, i) => i !== optionIndex) })}
                    disabled={disabled || options.length <= 1}
                    aria-label={`Remove option ${optionIndex + 1}`}
                  >
                    <HugeiconsIcon icon={Cancel01Icon} size={15} strokeWidth={1.6} aria-hidden />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="btn btn-ghost btn-sm add-option"
                onClick={() => onUpdate({ options: [...options, ''] })}
                disabled={disabled || options.length >= SPEC_LIMITS.maxOptions}
              >
                <HugeiconsIcon icon={Add01Icon} size={14} strokeWidth={1.8} aria-hidden /> Add option
              </button>
              <p className="options-hint">
                {question.type === 'checkboxes' ? 'People can choose more than one answer.' : 'People choose one answer.'}
              </p>
            </div>
          )}

          {error && <p className="field-error" role="alert">{error}</p>}

          <div className="editor-footer">
            <div className="move-controls">
              <button type="button" className="icon-btn" onClick={onMoveUp} disabled={disabled || index === 0} title="Move up" aria-label={`Move question ${index + 1} up`}>
                <HugeiconsIcon icon={ArrowUp01Icon} size={16} strokeWidth={1.6} aria-hidden />
              </button>
              <button type="button" className="icon-btn" onClick={onMoveDown} disabled={disabled || index === totalQuestions - 1} title="Move down" aria-label={`Move question ${index + 1} down`}>
                <HugeiconsIcon icon={ArrowDown01Icon} size={16} strokeWidth={1.6} aria-hidden />
              </button>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}
