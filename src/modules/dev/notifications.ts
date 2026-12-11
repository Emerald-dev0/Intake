import type { DevStore } from './contracts.ts';
import type { EmailService } from '../email/service.ts';

export interface DevNotifyUser {
  id: string;
  email: string;
  name: string | null;
}

export interface DevNotifierDeps {
  store: DevStore;
  emails: Pick<EmailService, 'send'>;
  user: (userId: string) => Promise<DevNotifyUser | null>;
  publicOrigin: string;
  now?: () => Date;
  log?: (label: string, detail?: unknown) => void;
}

export interface DevNotifier {
  // Never throws: a failed notice must not fail the answer that triggered it.
  answersReceived(input: { projectId: string; userId: string; projectName: string; formName: string }): Promise<boolean>;
}

export function createDevNotifier(deps: DevNotifierDeps): DevNotifier {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => undefined);

  return {
    async answersReceived(input): Promise<boolean> {
      try {
        const preference = await deps.store.getNotificationPreference(input.userId, input.projectId);
        if (!preference || preference.mode === 'off') return false;

        const counted = await deps.store.addPendingAnswers(input.projectId, 1);
        const current = counted ?? preference;
        if (current.mode === 'off') return false;

        const stamp = now();
        let due = false;
        if (current.mode === 'threshold') {
          due = current.pending >= current.threshold;
        } else if (current.mode === 'digest') {
          const last = current.lastSentAt ? current.lastSentAt.getTime() : 0;
          due = stamp.getTime() - last >= 24 * 60 * 60 * 1000;
        }
        if (!due) return false;

        const user = await deps.user(input.userId);
        if (!user) return false;

        // The event id includes the reported count, so a repeated trigger cannot send it twice.
        const reported = current.pending;
        const eventId = `dev-answers:${input.projectId}:${reported}`;
        const outcome = await deps.emails.send({
          type: 'dev_answers_received',
          to: user.email,
          eventId,
          userId: user.id,
          variables: {
            userName: user.name ?? '',
            projectName: input.projectName,
            formName: input.formName,
            answerCount: String(reported),
            sinceLast: current.lastSentAt ? current.lastSentAt.toISOString().slice(0, 10) : '',
            dashboardUrl: `${deps.publicOrigin}/app/developers`,
          },
        });
        if (outcome.status !== 'sent') {
          log('dev notification skipped', { projectId: input.projectId, reason: outcome.status === 'skipped' ? outcome.reason : outcome.errorCode });
          return false;
        }

        // Reset the counter only after the notice was really sent.
        await deps.store.saveNotificationPreference({
          ...current,
          pending: 0,
          lastSentAt: stamp,
          updatedAt: stamp,
        });
        return true;
      } catch (error) {
        log('dev notification failed', error);
        return false;
      }
    },
  };
}
