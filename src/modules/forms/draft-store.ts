import type { FormWarning, CreateFormResult } from '../../shared/forms.ts';
import type { FormProvider } from '../../shared/connections.ts';
import type { FormSpecification } from './specification.ts';

export type DraftStatus = 'ready' | 'creating' | 'created' | 'blocked';

// Never holds a chat transcript or OAuth credentials.
export interface DraftRecord {
  id: string;
  userId: string;
  provider: FormProvider;
  version: number;
  status: DraftStatus;
  specification: FormSpecification;
  assumptions: string[];
  warnings: FormWarning[];
  // A blocked attempt is never sent to the provider again.
  result: CreateFormResult | null;
  createdAt: Date;
  updatedAt: Date;
}

export type NewDraft = Pick<DraftRecord, 'id' | 'userId' | 'provider' | 'specification' | 'assumptions' | 'warnings'>;

export interface DraftStore {
  create(input: NewDraft, now: Date): Promise<DraftRecord>;
  get(userId: string, id: string): Promise<DraftRecord | null>;
  // Cannot overwrite a newer revision or a draft already claimed for creation.
  revise(userId: string, id: string, version: number, changes: Pick<NewDraft, 'specification' | 'assumptions' | 'warnings'>, now: Date): Promise<DraftRecord | null>;
  update(userId: string, id: string, version: number, changes: Pick<NewDraft, 'specification' | 'assumptions' | 'warnings'>, now: Date): Promise<DraftRecord | null>;
  listForUser(userId: string): Promise<DraftRecord[]>;
  // Atomic: only one request, across processes, may reach the provider per draft.
  claim(userId: string, id: string, version: number, now: Date): Promise<DraftRecord | null>;
  // The claim stays locked if this write fails. An ambiguous operation is never retried automatically.
  finish(userId: string, id: string, status: Extract<DraftStatus, 'ready' | 'created' | 'blocked'>, result: CreateFormResult, now: Date): Promise<boolean>;
  discard(userId: string, id: string): Promise<boolean>;
}
