import { randomUUID } from 'node:crypto';
import {
  DevStoreConflictError,
  type DevForm,
  type DevFormAction,
  type DevFormDefinition,
  type DevFormDetail,
  type DevFormVersion,
  type DevProject,
  type DevProjectDetail,
  type DevStore,
} from './contracts.ts';
import { emptyDefinition, validateDefinition, validateFormName, validateProjectName, validateSlug } from './validation.ts';

// Quoted when needed, and never a formula a spreadsheet would run.
function csvCell(value: string): string {
  const text = value.replace(/\r?\n/g, ' ');
  const guarded = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

export class DevError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.name = 'DevError';
  }
}

const notFound = (what: string) => new DevError(404, 'not_found', `That ${what} does not exist.`);

export interface DevServiceDeps {
  store: DevStore;
  now?: () => Date;
  id?: () => string;
}

// `publish` means putting the live version back in front of people, so the form needs one.
const TRANSITIONS: Record<DevFormAction, { from: DevForm['status'][]; to: DevForm['status'] }> = {
  publish: { from: ['draft', 'paused', 'closed'], to: 'published' },
  pause: { from: ['published'], to: 'paused' },
  resume: { from: ['paused'], to: 'published' },
  close: { from: ['published', 'paused'], to: 'closed' },
  reopen: { from: ['closed'], to: 'published' },
  archive: { from: ['draft', 'published', 'paused', 'closed'], to: 'archived' },
  restore: { from: ['archived'], to: 'draft' },
};

export class DevService {
  private readonly store: DevStore;
  readonly now: () => Date;
  private readonly id: () => string;

  constructor(deps: DevServiceDeps) {
    this.store = deps.store;
    this.now = deps.now ?? (() => new Date());
    this.id = deps.id ?? (() => `dev_${randomUUID().replace(/-/g, '').slice(0, 24)}`);
  }

  async listProjects(userId: string): Promise<DevProject[]> {
    return this.store.listProjects(userId);
  }

  async createProject(userId: string, input: { name?: unknown; slug?: unknown; description?: unknown }): Promise<DevProject> {
    const name = validateProjectName(input.name);
    if (!name.ok) throw new DevError(400, 'invalid_project', 'The project needs a name.', name.errors);
    const slug = validateSlug(input.slug, name.value);
    if (!slug.ok) throw new DevError(400, 'invalid_project', 'The project address is not usable.', slug.errors);

    // Slugs are global, not per account. A chosen slug that is taken is refused; a derived one gets a suffix.
    const supplied = typeof input.slug === 'string' && input.slug.trim() !== '';
    let address = slug.value;
    const taken = await this.store.getProjectBySlug(address);
    if (taken) {
      if (supplied) {
        throw new DevError(409, 'slug_taken', 'That address is already in use by another project.', [
          { path: 'slug', message: 'Pick another address.' },
        ]);
      }
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate = `${slug.value.slice(0, 54).replace(/-+$/, '')}-${randomUUID().slice(0, 4)}`;
        if (!await this.store.getProjectBySlug(candidate)) {
          address = candidate;
          break;
        }
      }
      if (address === slug.value) {
        throw new DevError(409, 'slug_taken', 'That address is already in use by another project.', [
          { path: 'slug', message: 'Pick another address.' },
        ]);
      }
    }

    const timestamp = this.now();
    const project: DevProject = {
      id: this.id(),
      userId,
      name: name.value,
      slug: address,
      description: typeof input.description === 'string' ? input.description.trim().slice(0, 400) || null : null,
      status: 'active',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    return this.store.createProject(project);
  }

  async getProjectDetail(userId: string, projectId: string): Promise<DevProjectDetail> {
    const project = await this.store.getProject(userId, projectId);
    if (!project) throw notFound('project');
    const forms = await this.store.listForms(project.id);
    return { project, forms };
  }

  async updateProject(userId: string, projectId: string, input: { name?: unknown; description?: unknown }): Promise<DevProject> {
    const project = await this.store.getProject(userId, projectId);
    if (!project) throw notFound('project');

    const patch: Partial<DevProject> = { updatedAt: this.now() };
    if (input.name !== undefined) {
      const name = validateProjectName(input.name);
      if (!name.ok) throw new DevError(400, 'invalid_project', 'The project needs a name.', name.errors);
      patch.name = name.value;
    }
    if (input.description !== undefined) {
      patch.description = typeof input.description === 'string' ? input.description.trim().slice(0, 400) || null : null;
    }
    const updated = await this.store.updateProject(project.id, patch);
    if (!updated) throw notFound('project');
    return updated;
  }

  async listForms(userId: string, projectId: string): Promise<DevForm[]> {
    const project = await this.store.getProject(userId, projectId);
    if (!project) throw notFound('project');
    return this.store.listForms(project.id);
  }

  /** The form an earlier proposal already made, only inside its own project and account. */
  async getFormBySourceOperationKey(userId: string, projectId: string, sourceOperationKey: string): Promise<DevFormDetail | null> {
    const form = await this.store.getFormBySourceOperationKey(sourceOperationKey);
    if (!form || form.projectId !== projectId) return null;
    const project = await this.store.getProject(userId, projectId);
    if (!project) return null;
    return this.getFormDetail(userId, form.id);
  }

  async createForm(
    userId: string,
    projectId: string,
    input: { name?: unknown; slug?: unknown; sourceOperationKey?: string | null; definition?: DevFormDefinition },
  ): Promise<DevFormDetail> {
    const project = await this.store.getProject(userId, projectId);
    if (!project) throw notFound('project');

    const name = validateFormName(input.name);
    if (!name.ok) throw new DevError(400, 'invalid_form', 'The form needs a name.', name.errors);
    const slug = validateSlug(input.slug, name.value);
    if (!slug.ok) throw new DevError(400, 'invalid_form', 'The form address is not usable.', slug.errors);

    const existing = await this.store.getFormBySlug(project.id, slug.value);
    if (existing) {
      throw new DevError(409, 'slug_taken', 'That project already has a form with this address.', [
        { path: 'slug', message: 'Pick another address.' },
      ]);
    }

    const timestamp = this.now();
    const form: DevForm = {
      id: this.id(),
      projectId: project.id,
      name: name.value,
      slug: slug.value,
      status: 'draft',
      sourceOperationKey: input.sourceOperationKey ?? null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const version: DevFormVersion = {
      id: this.id(),
      formId: form.id,
      version: 1,
      definition: input.definition ?? emptyDefinition(),
      state: 'draft',
      createdAt: timestamp,
      publishedAt: null,
    };
    let created: DevForm;
    try {
      created = await this.store.createFormWithVersion(form, version);
    } catch (error) {
      // A slug taken between the check above and the insert is the same refusal. A source
      // operation key conflict is left typed so the proposal route can return the first form.
      if (error instanceof DevStoreConflictError && error.code === 'slug_conflict') {
        throw new DevError(409, 'slug_taken', 'That project already has a form with this address.', [
          { path: 'slug', message: 'Pick another address.' },
        ]);
      }
      throw error;
    }
    return this.getFormDetail(userId, created.id);
  }

  async getFormDetail(userId: string, formId: string): Promise<DevFormDetail> {
    const form = await this.store.getForm(formId);
    if (!form) throw notFound('form');
    const project = await this.store.getProject(userId, form.projectId);
    if (!project) throw notFound('form');

    const versions = await this.store.listVersions(form.id);
    const publishedVersion = versions.find(version => version.state === 'published') ?? null;
    const draftVersion = versions.find(version => version.state === 'draft') ?? null;
    return { form, project, publishedVersion, draftVersion, versions };
  }

  async saveDefinition(userId: string, formId: string, definition: unknown): Promise<DevFormDetail> {
    const detail = await this.getFormDetail(userId, formId);
    const parsed = validateDefinition(definition);
    if (!parsed.ok) throw new DevError(400, 'invalid_definition', 'The form has something wrong with it.', parsed.errors);

    const draft = detail.draftVersion;
    if (!draft) {
      const next = await this.store.createVersion({
        id: this.id(),
        formId: detail.form.id,
        version: detail.versions.length + 1,
        definition: parsed.value,
        state: 'draft',
        createdAt: this.now(),
        publishedAt: null,
      });
      void next;
    } else {
      await this.store.updateVersion(draft.id, { definition: parsed.value });
    }
    return this.getFormDetail(userId, formId);
  }

  async publish(userId: string, formId: string): Promise<DevFormDetail> {
    const detail = await this.getFormDetail(userId, formId);
    const draft = detail.draftVersion;
    if (!draft) throw new DevError(409, 'nothing_to_publish', 'There is nothing waiting to be published.');

    const parsed = validateDefinition(draft.definition, { requireFields: true });
    if (!parsed.ok) throw new DevError(400, 'invalid_definition', 'The form is not ready to publish.', parsed.errors);

    const timestamp = this.now();
    if (detail.publishedVersion) {
      await this.store.updateVersion(detail.publishedVersion.id, { state: 'superseded' });
    }
    await this.store.updateVersion(draft.id, { state: 'published', publishedAt: timestamp });
    await this.store.updateForm(detail.form.id, { status: 'published', updatedAt: timestamp });
    return this.getFormDetail(userId, formId);
  }

  async applyAction(userId: string, formId: string, action: DevFormAction): Promise<DevFormDetail> {
    const detail = await this.getFormDetail(userId, formId);
    const rule = TRANSITIONS[action];
    if (!rule) throw new DevError(400, 'unknown_action', 'That is not something a form can do.');

    if (action === 'publish') {
      if (!detail.publishedVersion) {
        throw new DevError(409, 'nothing_to_publish', 'Publish the form first, then you can bring it back.');
      }
    }
    if (!rule.from.includes(detail.form.status)) {
      throw new DevError(
        409,
        'invalid_transition',
        `A ${detail.form.status} form cannot be ${action === 'restore' ? 'restored' : `${action}d`}.`,
      );
    }

    const timestamp = this.now();
    await this.store.updateForm(detail.form.id, { status: rule.to, updatedAt: timestamp });
    return this.getFormDetail(userId, formId);
  }

  // A live form must be closed first, and the confirmation must be the form's own address,
  // so a stale tab or stray retry cannot delete it.
  async deleteForm(userId: string, formId: string, confirmation: string): Promise<void> {
    const detail = await this.getFormDetail(userId, formId);

    if (detail.form.status === 'published') {
      throw new DevError(
        409,
        'form_live',
        'This form is still live. Close it first, then delete it.',
      );
    }

    if (confirmation.trim() !== detail.form.slug) {
      throw new DevError(
        400,
        'confirmation_required',
        `Type the form's address (${detail.form.slug}) to delete it.`,
      );
    }

    await this.store.deleteForm(detail.form.id);
  }

  async getNotificationPreference(userId: string, projectId: string) {
    const project = await this.store.getProject(userId, projectId);
    if (!project) throw notFound('project');
    const preference = await this.store.getNotificationPreference(userId, projectId);
    if (!preference) {
      return { mode: 'off' as const, threshold: 10, pending: 0, lastSentAt: null };
    }
    return { mode: preference.mode, threshold: preference.threshold, pending: preference.pending, lastSentAt: preference.lastSentAt };
  }

  async setNotificationPreference(userId: string, projectId: string, input: { mode?: unknown; threshold?: unknown }) {
    const project = await this.store.getProject(userId, projectId);
    if (!project) throw notFound('project');

    const mode = input.mode === 'threshold' || input.mode === 'digest' || input.mode === 'off' ? input.mode : null;
    if (!mode) throw new DevError(400, 'invalid_preference', 'Choose off, every N answers, or a daily digest.');

    let threshold = 10;
    if (input.threshold !== undefined && input.threshold !== null && input.threshold !== '') {
      const value = Number(input.threshold);
      if (!Number.isSafeInteger(value) || value < 1 || value > 1000) {
        throw new DevError(400, 'invalid_preference', 'The threshold has to be a whole number between 1 and 1000.', [
          { path: 'threshold', message: 'Between 1 and 1000.' },
        ]);
      }
      threshold = value;
    }

    const existing = await this.store.getNotificationPreference(userId, projectId);
    const timestamp = this.now();
    const saved = await this.store.saveNotificationPreference({
      id: existing?.id ?? this.id(),
      userId,
      projectId,
      mode,
      threshold,
      pending: existing?.pending ?? 0,
      lastSentAt: existing?.lastSentAt ?? null,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    });
    return { mode: saved.mode, threshold: saved.threshold, pending: saved.pending, lastSentAt: saved.lastSentAt };
  }

  async listSubmissions(userId: string, formId: string, options: { search?: string; since?: Date; until?: Date; limit?: number; offset?: number } = {}) {
    const detail = await this.getFormDetail(userId, formId);
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const offset = Math.max(options.offset ?? 0, 0);
    const search = typeof options.search === 'string' ? options.search.trim().slice(0, 120) : '';
    return this.store.listSubmissions({
      projectId: detail.project.id,
      formId: detail.form.id,
      search: search || undefined,
      since: options.since,
      until: options.until,
      limit,
      offset,
    });
  }

  async getSubmission(userId: string, submissionId: string) {
    const submission = await this.store.getSubmission(submissionId);
    if (!submission) throw notFound('answer');
    const project = await this.store.getProject(userId, submission.projectId);
    if (!project) throw notFound('answer');
    const form = await this.store.getForm(submission.formId);
    return { submission, form, project };
  }

  async exportSubmissionsCsv(userId: string, formId: string): Promise<{ filename: string; csv: string }> {
    const detail = await this.getFormDetail(userId, formId);
    const definition = detail.publishedVersion?.definition ?? detail.draftVersion?.definition ?? null;
    const fields = definition?.fields ?? [];
    const page = await this.store.listSubmissions({
      projectId: detail.project.id,
      formId: detail.form.id,
      limit: 10000,
      offset: 0,
    });

    const header = ['Submitted at', ...fields.map(field => field.label)];
    const lines = [header.map(cell => csvCell(cell)).join(',')];
    for (const submission of page.items) {
      const row: string[] = [submission.submittedAt.toISOString()];
      for (const field of fields) {
        const value = submission.answers[field.id];
        row.push(value === undefined ? '' : Array.isArray(value) ? value.join(', ') : String(value));
      }
      lines.push(row.map(cell => csvCell(cell)).join(','));
    }
    return { filename: `${detail.form.slug}-responses.csv`, csv: `${lines.join('\r\n')}\r\n` };
  }

  async getPublishedDefinition(formId: string): Promise<{ form: DevForm; definition: DevFormDefinition } | null> {
    const form = await this.store.getForm(formId);
    if (!form || form.status !== 'published') return null;
    const version = await this.store.getPublishedVersion(form.id);
    if (!version) return null;
    return { form, definition: version.definition };
  }
}
