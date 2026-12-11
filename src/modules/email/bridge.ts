/**
 * auth.ts cannot import the email runtime (it would be an import cycle), so it calls these hooks.
 * Every hook is best-effort: email must never break sign-in, a reset or an account link.
 */

export interface AuthEmailHooks {
  sendPasswordReset(input: { userId: string; email: string; name: string | null; token: string }): Promise<void>;
  onPasswordReset(userId: string): Promise<void>;
  onUserCreated(userId: string): Promise<void>;
  /** `networkSubject` is already derived from the trusted proxy. */
  onNewSession(input: { userId: string; networkSubject: string }): Promise<void>;
  onAccountLinked(input: { userId: string; providerId: string }): Promise<void>;
  onAccountUnlinked(input: { userId: string; providerId: string }): Promise<void>;
}

let hooks: AuthEmailHooks | null = null;

export function setAuthEmailHooks(next: AuthEmailHooks): void {
  hooks = next;
}

export function clearAuthEmailHooks(): void {
  hooks = null;
}

export function authEmailHooks(): AuthEmailHooks | null {
  return hooks;
}

/** Never throws: authentication must not depend on email health. */
export async function safeHook<T>(name: keyof AuthEmailHooks, run: (hooks: AuthEmailHooks) => Promise<T>): Promise<void> {
  const current = hooks;
  if (!current) return;
  try {
    await run(current);
  } catch (error) {
    console.warn(JSON.stringify({
      time: new Date().toISOString(),
      level: 'warn',
      event: 'email.hook.failed',
      hook: String(name),
      error: error instanceof Error ? error.message : 'unknown',
    }));
  }
}
