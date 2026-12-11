import type { ProviderId } from '../../shared/connections.ts';
import type { FormStage } from '../../shared/forms.ts';
import type { FormSpecification } from './specification.ts';

export type FormStatus = 'created' | 'incomplete';
export type FormSource = 'created' | 'imported';

// `create` never leaves behind a form Intake knows about.
export type IncompleteStage = Extract<FormStage, 'add_questions' | 'configure_logic' | 'publish'>;

export interface FormRecord {
  id: string;
  userId: string;
  provider: ProviderId;
  // Server only.
  externalAccountId: string;
  providerFormId: string;
  title: string;
  description: string | null;
  status: FormStatus;
  editUrl: string | null;
  // Always null for an incomplete form: it does not accept responses.
  responderUrl: string | null;
  failureStage: IncompleteStage | null;
  requestId: string;
  specification: FormSpecification | null;
  specificationVersion: number;
  source: FormSource;
  lastSyncedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type NewFormRecord = Omit<FormRecord, 'createdAt' | 'updatedAt'>;

// No specification, account id or request id.
export type FormSummaryRecord = Pick<FormRecord, 'id' | 'provider' | 'providerFormId' | 'title' | 'status' | 'failureStage' | 'editUrl' | 'responderUrl' | 'createdAt'>;

export interface FormLibraryRecord extends FormSummaryRecord {
  description: string | null;
  source: FormSource;
  lastSyncedAt: Date | null;
  archivedAt: Date | null;
  updatedAt: Date;
}

export interface FormLibraryFilter {
  query?: string;
  provider?: ProviderId | 'all';
  source?: FormSource | 'all';
  archived?: boolean | 'all';
  sort?: 'newest' | 'oldest' | 'title_asc' | 'title_desc' | 'updated' | 'synced';
  limit?: number;
}

// Scoped by the session user id, never the request body. There is no way to read another user's forms.
export interface FormStore {
  save(input: NewFormRecord, now: Date): Promise<FormRecord>;
  listForUser(userId: string, limit: number): Promise<FormSummaryRecord[]>;
  listLibrary(userId: string, filter?: FormLibraryFilter): Promise<FormLibraryRecord[]>;
  getForUser(userId: string, id: string): Promise<FormRecord | null>;
  getByProviderFormId(userId: string, provider: ProviderId, providerFormId: string): Promise<FormRecord | null>;
  // Only safe display metadata, after a provider-confirmed edit.
  updateMetadata(input: { userId: string; id: string; providerFormId: string; externalAccountId: string; title: string; editUrl: string; responderUrl: string | null; description?: string | null }, now: Date): Promise<boolean>;
  archive(userId: string, id: string, archived: boolean, now: Date): Promise<boolean>;
  remove(userId: string, id: string): Promise<boolean>;
  touchSync(userId: string, id: string, metadata: { title: string; description: string | null; editUrl: string | null; responderUrl: string | null }, now: Date): Promise<boolean>;
}
