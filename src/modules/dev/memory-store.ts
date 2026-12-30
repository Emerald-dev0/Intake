import {
  DevStoreConflictError,
  type DevForm, type DevFormVersion, type DevNotifyPreference, type DevProject, type DevStore,
  type DevSubmission, type DevSubmissionPage, type DevSubmissionQuery, type DevUsageDay, type DevUsageDelta,
} from './contracts.ts';

export interface MemoryDevStore extends DevStore {
  dump(): { projects: DevProject[]; forms: DevForm[]; versions: DevFormVersion[]; submissions: DevSubmission[]; usage: DevUsageDay[]; preferences: DevNotifyPreference[] };
}

export function createMemoryDevStore(): MemoryDevStore {
  const projects: DevProject[] = [];
  const forms: DevForm[] = [];
  const versions: DevFormVersion[] = [];
  const submissions: DevSubmission[] = [];
  const usage: DevUsageDay[] = [];
  const preferences: DevNotifyPreference[] = [];

  // structuredClone keeps Dates as Dates. A JSON round trip turns them into strings.
  const copy = <T>(value: T): T => (value === undefined || value === null ? value : structuredClone(value));

  const assertFormInsertable = (form: DevForm): void => {
    if (form.sourceOperationKey && forms.some(entry => entry.sourceOperationKey === form.sourceOperationKey)) {
      throw new DevStoreConflictError('source_operation_key_conflict');
    }
    if (forms.some(entry => entry.projectId === form.projectId && entry.slug === form.slug)) {
      throw new DevStoreConflictError('slug_conflict');
    }
  };

  return {
    async listProjects(userId: string) {
      return projects.filter(project => project.userId === userId).map(copy);
    },

    async getProject(userId: string, projectId: string) {
      const project = projects.find(entry => entry.id === projectId && entry.userId === userId);
      return project ? copy(project) : null;
    },

    async getProjectBySlug(slug: string) {
      const project = projects.find(entry => entry.slug === slug);
      return project ? copy(project) : null;
    },

    async createProject(project: DevProject) {
      projects.push(copy(project));
      return copy(project);
    },

    async updateProject(projectId: string, patch: Partial<DevProject>) {
      const project = projects.find(entry => entry.id === projectId);
      if (!project) return null;
      Object.assign(project, patch);
      return copy(project);
    },

    async listForms(projectId: string) {
      return forms.filter(form => form.projectId === projectId).map(copy);
    },

    async getForm(formId: string) {
      const form = forms.find(entry => entry.id === formId);
      return form ? copy(form) : null;
    },

    async getFormBySlug(projectId: string, slug: string) {
      const form = forms.find(entry => entry.projectId === projectId && entry.slug === slug);
      return form ? copy(form) : null;
    },

    async getFormBySourceOperationKey(sourceOperationKey: string) {
      const form = forms.find(entry => entry.sourceOperationKey === sourceOperationKey);
      return form ? copy(form) : null;
    },

    async createForm(form: DevForm) {
      assertFormInsertable(form);
      forms.push(copy(form));
      return copy(form);
    },

    async createFormWithVersion(form: DevForm, version: DevFormVersion) {
      // No awaits between the check and the writes, so concurrent retries cannot both insert.
      assertFormInsertable(form);
      forms.push(copy(form));
      versions.push(copy(version));
      return copy(form);
    },

    async updateForm(formId: string, patch: Partial<DevForm>) {
      const form = forms.find(entry => entry.id === formId);
      if (!form) return null;
      Object.assign(form, patch);
      return copy(form);
    },

    async deleteForm(formId: string) {
      const index = forms.findIndex(entry => entry.id === formId);
      if (index >= 0) forms.splice(index, 1);
      for (let i = versions.length - 1; i >= 0; i -= 1) {
        if (versions[i].formId === formId) versions.splice(i, 1);
      }
      for (let i = submissions.length - 1; i >= 0; i -= 1) {
        if (submissions[i].formId === formId) submissions.splice(i, 1);
      }
    },

    async listVersions(formId: string) {
      return versions
        .filter(version => version.formId === formId)
        .sort((a, b) => b.version - a.version)
        .map(copy);
    },

    async getVersion(versionId: string) {
      const version = versions.find(entry => entry.id === versionId);
      return version ? copy(version) : null;
    },

    async getPublishedVersion(formId: string) {
      const version = versions.find(entry => entry.formId === formId && entry.state === 'published');
      return version ? copy(version) : null;
    },

    async getDraftVersion(formId: string) {
      const version = versions
        .filter(entry => entry.formId === formId && entry.state === 'draft')
        .sort((a, b) => b.version - a.version)[0];
      return version ? copy(version) : null;
    },

    async createVersion(version: DevFormVersion) {
      versions.push(copy(version));
      return copy(version);
    },

    async updateVersion(versionId: string, patch: Partial<DevFormVersion>) {
      const version = versions.find(entry => entry.id === versionId);
      if (!version) return null;
      Object.assign(version, patch);
      return copy(version);
    },

    async createSubmission(submission: DevSubmission) {
      submissions.push(copy(submission));
      return copy(submission);
    },

    async getNotificationPreference(userId: string, projectId: string) {
      const preference = preferences.find(entry => entry.userId === userId && entry.projectId === projectId);
      return preference ? copy(preference) : null;
    },

    async saveNotificationPreference(preference: DevNotifyPreference) {
      const existing = preferences.find(entry => entry.userId === preference.userId && entry.projectId === preference.projectId);
      if (existing) {
        Object.assign(existing, copy(preference));
        return copy(existing);
      }
      preferences.push(copy(preference));
      return copy(preference);
    },

    async addPendingAnswers(projectId: string, count: number) {
      const preference = preferences.find(entry => entry.projectId === projectId && entry.mode !== 'off');
      if (!preference) return null;
      preference.pending += count;
      return copy(preference);
    },

    async recordUsage(delta: DevUsageDelta) {
      const day = delta.day.toISOString().slice(0, 10);
      const row = usage.find(entry => entry.projectId === delta.projectId && entry.day === day);
      if (row) {
        row.accepted += delta.accepted ?? 0;
        row.rejected += delta.rejected ?? 0;
        row.bytes += delta.bytes ?? 0;
        return;
      }
      usage.push({
        projectId: delta.projectId,
        day,
        accepted: delta.accepted ?? 0,
        rejected: delta.rejected ?? 0,
        bytes: delta.bytes ?? 0,
      });
    },

    async listUsage(input: { projectId?: string; since?: Date; until?: Date }): Promise<DevUsageDay[]> {
      return usage
        .filter(entry => !input.projectId || entry.projectId === input.projectId)
        .filter(entry => !input.since || entry.day >= input.since.toISOString().slice(0, 10))
        .filter(entry => !input.until || entry.day <= input.until.toISOString().slice(0, 10))
        .sort((a, b) => b.day.localeCompare(a.day) || a.projectId.localeCompare(b.projectId))
        .map(copy);
    },

    async listSubmissions(query: DevSubmissionQuery): Promise<DevSubmissionPage> {
      const matching = submissions.filter(entry => {
        if (entry.projectId !== query.projectId) return false;
        if (query.formId && entry.formId !== query.formId) return false;
        if (query.since && entry.submittedAt < query.since) return false;
        if (query.until && entry.submittedAt >= query.until) return false;
        if (query.search) {
          const haystack = JSON.stringify(entry.answers).toLowerCase();
          if (!haystack.includes(query.search.toLowerCase())) return false;
        }
        return true;
      });
      const perDay = new Map<string, number>();
      for (const entry of matching) {
        const day = entry.submittedAt.toISOString().slice(0, 10);
        perDay.set(day, (perDay.get(day) ?? 0) + 1);
      }
      return {
        items: matching
          .slice()
          .sort((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime() || b.id.localeCompare(a.id))
          .slice(query.offset, query.offset + query.limit)
          .map(copy),
        total: matching.length,
        perDay: [...perDay.entries()].map(([day, count]) => ({ day, count })).sort((a, b) => a.day.localeCompare(b.day)),
      };
    },

    async getSubmission(submissionId: string) {
      const submission = submissions.find(entry => entry.id === submissionId);
      return submission ? copy(submission) : null;
    },

    async getSubmissionByIdempotencyKey(formId: string, key: string) {
      const submission = submissions.find(entry => entry.formId === formId && entry.idempotencyKey === key);
      return submission ? copy(submission) : null;
    },

    dump() {
      return { projects: copy(projects), forms: copy(forms), versions: copy(versions), submissions: copy(submissions), usage: copy(usage), preferences: copy(preferences) };
    },
  };
}
