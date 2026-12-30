export const DEV_FORM_STATUSES = ['draft', 'published', 'paused', 'closed', 'archived'] as const;
export type DevFormStatus = typeof DEV_FORM_STATUSES[number];

export const DEV_FIELD_TYPES = [
  'short_text',
  'long_text',
  'email',
  'number',
  'dropdown',
  'single_choice',
  'multiple_choice',
  'checkbox',
  'date',
] as const;
export type DevFieldType = typeof DEV_FIELD_TYPES[number];

export const CHOICE_FIELD_TYPES: DevFieldType[] = ['dropdown', 'single_choice', 'multiple_choice'];

export const DEV_FIELD_LIMIT = 60;
export const DEV_OPTION_LIMIT = 40;

export interface DevField {
  id: string;
  type: DevFieldType;
  label: string;
  description: string | null;
  required: boolean;
  options: string[];
  placeholder: string | null;
}

export interface DevTheme {
  mode: 'light' | 'dark' | 'system';
  primary: string;
  background: string;
  text: string;
  border: string;
  fontFamily: string | null;
  radius: number;
  transparentBackground: boolean;
}

export interface DevFormDefinition {
  fields: DevField[];
  theme: DevTheme;
  submitLabel: string | null;
  successMessage: string | null;
}

export const DEV_PROJECT_STATUSES = ['active', 'archived'] as const;
export type DevProjectStatus = typeof DEV_PROJECT_STATUSES[number];

export interface DevProject {
  id: string;
  userId: string;
  name: string;
  slug: string;
  description: string | null;
  status: DevProjectStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface DevForm {
  id: string;
  projectId: string;
  name: string;
  slug: string;
  status: DevFormStatus;
  // Lets a retried AI proposal reuse this form instead of creating a copy.
  sourceOperationKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type DevFormVersionState = 'draft' | 'published' | 'superseded';

export interface DevFormVersion {
  id: string;
  formId: string;
  version: number;
  definition: DevFormDefinition;
  state: DevFormVersionState;
  createdAt: Date;
  publishedAt: Date | null;
}

export interface DevFormDetail {
  form: DevForm;
  project: DevProject;
  publishedVersion: DevFormVersion | null;
  draftVersion: DevFormVersion | null;
  versions: DevFormVersion[];
}

export interface DevProjectDetail {
  project: DevProject;
  forms: DevForm[];
}

export const DEV_FORM_ACTIONS = ['publish', 'pause', 'resume', 'close', 'reopen', 'archive', 'restore'] as const;
export type DevFormAction = typeof DEV_FORM_ACTIONS[number];

export interface DevSubmission {
  id: string;
  formId: string;
  formVersionId: string;
  projectId: string;
  answers: Record<string, string | number | boolean | string[]>;
  source: { referrer?: string; userAgent?: string };
  idempotencyKey: string | null;
  submittedAt: Date;
}

export interface DevUsageDay {
  projectId: string;
  day: string;
  accepted: number;
  rejected: number;
  bytes: number;
}

export interface DevUsageDelta {
  projectId: string;
  accepted?: number;
  rejected?: number;
  bytes?: number;
  day: Date;
}

export type DevNotifyMode = 'off' | 'threshold' | 'digest';

export interface DevNotifyPreference {
  id: string;
  userId: string;
  projectId: string;
  mode: DevNotifyMode;
  threshold: number;
  pending: number;
  lastSentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A uniqueness rule the database (or the memory store) enforced at insert time. */
export class DevStoreConflictError extends Error {
  readonly code: 'source_operation_key_conflict' | 'slug_conflict';
  constructor(code: 'source_operation_key_conflict' | 'slug_conflict') {
    super(code);
    this.code = code;
    this.name = 'DevStoreConflictError';
  }
}

export interface DevStore {
  listProjects(userId: string): Promise<DevProject[]>;
  getProject(userId: string, projectId: string): Promise<DevProject | null>;
  // Unique across all accounts, not per user.
  getProjectBySlug(slug: string): Promise<DevProject | null>;
  createProject(project: DevProject): Promise<DevProject>;
  updateProject(projectId: string, patch: Partial<DevProject>): Promise<DevProject | null>;

  listForms(projectId: string): Promise<DevForm[]>;
  getForm(formId: string): Promise<DevForm | null>;
  getFormBySlug(projectId: string, slug: string): Promise<DevForm | null>;
  getFormBySourceOperationKey(sourceOperationKey: string): Promise<DevForm | null>;
  createForm(form: DevForm): Promise<DevForm>;
  // Form and its first version in one write, so a proposal is never a form with no questions.
  // Throws DevStoreConflictError when the slug or the source operation key is already taken.
  createFormWithVersion(form: DevForm, version: DevFormVersion): Promise<DevForm>;
  updateForm(formId: string, patch: Partial<DevForm>): Promise<DevForm | null>;

  listVersions(formId: string): Promise<DevFormVersion[]>;
  getVersion(versionId: string): Promise<DevFormVersion | null>;
  getPublishedVersion(formId: string): Promise<DevFormVersion | null>;
  getDraftVersion(formId: string): Promise<DevFormVersion | null>;
  createVersion(version: DevFormVersion): Promise<DevFormVersion>;
  updateVersion(versionId: string, patch: Partial<DevFormVersion>): Promise<DevFormVersion | null>;

  // Also deletes the versions and answers. The service decides whether deletion is allowed.
  deleteForm(formId: string): Promise<void>;

  createSubmission(submission: DevSubmission): Promise<DevSubmission>;
  getSubmissionByIdempotencyKey(formId: string, key: string): Promise<DevSubmission | null>;

  getNotificationPreference(userId: string, projectId: string): Promise<DevNotifyPreference | null>;
  saveNotificationPreference(preference: DevNotifyPreference): Promise<DevNotifyPreference>;
  addPendingAnswers(projectId: string, count: number): Promise<DevNotifyPreference | null>;

  recordUsage(delta: DevUsageDelta): Promise<void>;
  listUsage(input: { projectId?: string; since?: Date; until?: Date }): Promise<DevUsageDay[]>;

  listSubmissions(input: DevSubmissionQuery): Promise<DevSubmissionPage>;
  getSubmission(submissionId: string): Promise<DevSubmission | null>;
}

export interface DevSubmissionQuery {
  // The ownership boundary for every read.
  projectId: string;
  formId?: string;
  search?: string;
  since?: Date;
  until?: Date;
  limit: number;
  offset: number;
}

export interface DevSubmissionPage {
  items: DevSubmission[];
  total: number;
  perDay: Array<{ day: string; count: number }>;
}
