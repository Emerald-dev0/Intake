import type { ProviderId } from '../../shared/connections.ts';
import type { FormWarning } from '../../shared/forms.ts';
import { FormEngineError } from './errors.ts';
import type { FormLogger } from './logging.ts';
import type { FormSpecification } from './specification.ts';
import type { FormEditPlan, FormEditSnapshot } from '../../shared/form-edit.ts';

// Adapters copy out the few fields Intake needs, never a raw provider response.
export interface CreatedForm {
  provider: ProviderId;
  providerFormId: string;
  title: string;
  editUrl?: string;
  // Only ever a URL the provider itself returned.
  responderUrl?: string;
  published: boolean;
  warnings: FormWarning[];
  // Server only, never sent to the browser.
  externalAccountId: string;
}

export interface FormOperationContext {
  requestId: string;
  log: FormLogger;
}

export interface FormsProviderCapabilities {
  createForm: boolean;
  note?: string;
  editForm?: boolean;
  editNote?: string;
}

export interface FormEditProviderContext {
  requestId: string;
  log: FormLogger;
}

export interface LoadedEditableForm {
  current: FormEditSnapshot;
  // Server only. Binds a draft to the Google account that loaded it.
  externalAccountId: string;
}

// `createForm` validates the specification itself, so a caller cannot skip validation.
export interface FormsProvider {
  readonly id: ProviderId;
  readonly capabilities: FormsProviderCapabilities;
  createForm(userId: string, specification: FormSpecification, context?: FormOperationContext): Promise<CreatedForm>;
  retrieveForm?(userId: string, providerFormId: string, context?: FormEditProviderContext): Promise<LoadedEditableForm>;
  // Only validated, user-confirmed operations.
  applyEditPlan?(userId: string, input: { base: FormEditSnapshot; plan: FormEditPlan; expectedAccountId: string }, context?: FormEditProviderContext): Promise<LoadedEditableForm>;
}

export type FormsProviders = Record<ProviderId, FormsProvider>;

// Refuses explicitly and makes no network request. Microsoft uses this until it publishes a
// supported Forms API.
export function createPendingProvider(id: ProviderId, note: string, editNote = note): FormsProvider {
  return {
    id,
    capabilities: { createForm: false, note, editForm: false, editNote },
    async createForm() {
      throw new FormEngineError({ code: 'provider_not_supported', message: note, provider: id, outcome: 'not_created', retryable: false });
    },
  };
}
