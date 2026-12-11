import type { EditOutCome, FormEditErrorCode, FormEditFailure } from '../../shared/form-edit.ts';
import type { FormEditSnapshot } from '../../shared/form-edit.ts';
import type { EditPlanIssue } from './edit-validation.ts';

export interface FormEditErrorInfo {
  code: FormEditErrorCode;
  message: string;
  outcome?: EditOutCome;
  retryable?: boolean;
  retryAfterSeconds?: number;
  issues?: EditPlanIssue[];
  // Server only, never serialized to clients.
  current?: FormEditSnapshot;
}

export class FormEditError extends Error {
  readonly info: FormEditErrorInfo;
  constructor(info: FormEditErrorInfo) {
    super(info.message);
    this.info = info;
    this.name = 'FormEditError';
  }
}

export function toFormEditFailure(info: FormEditErrorInfo, requestId: string): FormEditFailure {
  return {
    error: info.message,
    code: info.code,
    requestId,
    ...(info.outcome ? { outcome: info.outcome } : {}),
    ...(typeof info.retryable === 'boolean' ? { retryable: info.retryable } : {}),
    ...(Number.isSafeInteger(info.retryAfterSeconds) && (info.retryAfterSeconds as number) > 0 ? { retryAfterSeconds: info.retryAfterSeconds } : {}),
    ...(info.issues?.length ? { issues: info.issues } : {}),
  };
}
