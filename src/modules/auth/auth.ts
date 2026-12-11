import 'dotenv/config';
import { betterAuth } from 'better-auth';
import { Pool } from 'pg';
import { readCoreServerConfig } from '../config/config.ts';
import { ACCOUNT_LINKING_POLICY, googleSocialProviders } from './google.ts';
import { safeHook } from '../email/bridge.ts';

// Security: provider OAuth grants live in provider_connection and must never be inferred from these accounts.
export const serverConfig = readCoreServerConfig();

// Sign-in credentials are identity-only, separate from the Google Forms ones.
const socialProviders = googleSocialProviders(process.env);
export const googleSignInEnabled = socialProviders !== undefined;

/** Shared with the reset email copy so the two cannot disagree. */
export const RESET_TOKEN_SECONDS = 30 * 60;

export const pool = new Pool({ connectionString: serverConfig.databaseUrl, max: 10 });
export const auth = betterAuth({
  database: pool,
  baseURL: serverConfig.publicOrigin,
  secret: serverConfig.authSecret,
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    // 30 minutes: enough to act, short enough to limit exposure.
    resetPasswordTokenExpiresIn: RESET_TOKEN_SECONDS,
    // Security: a reset signs out every other session.
    revokeSessionsOnPasswordReset: true,
    /** Security: the only place a reset link is emailed, and the link points at Intake. */
    sendResetPassword: async ({ user, token }) => {
      await safeHook('sendPasswordReset', hooks => hooks.sendPasswordReset({
        userId: user.id,
        email: user.email,
        name: user.name ?? null,
        token,
      }));
    },
    onPasswordReset: async ({ user }) => {
      await safeHook('onPasswordReset', hooks => hooks.onPasswordReset(user.id));
    },
  },
  databaseHooks: {
    // A delivery failure must never block authentication.
    user: {
      create: {
        // The verify endpoint re-fires this. The welcome:{userId} event id makes that a no-op.
        after: async user => {
          await safeHook('onUserCreated', hooks => hooks.onUserCreated(user.id));
        },
      },
    },
    session: {
      create: {
        after: async session => {
          await safeHook('onNewSession', hooks => hooks.onNewSession({
            userId: session.userId,
            networkSubject: typeof session.ipAddress === 'string' ? session.ipAddress : 'unknown',
          }));
        },
      },
    },
    account: {
      create: {
        after: async account => {
          if (account.providerId !== 'google') return;
          await safeHook('onAccountLinked', hooks => hooks.onAccountLinked({ userId: account.userId, providerId: 'google' }));
        },
      },
      delete: {
        after: async account => {
          if (account.providerId !== 'google') return;
          await safeHook('onAccountUnlinked', hooks => hooks.onAccountUnlinked({ userId: account.userId, providerId: 'google' }));
        },
      },
    },
  },
  // Set explicitly so production does not depend on a NODE_ENV default.
  rateLimit: { enabled: true, window: 60, max: 100 },
  trustedOrigins: [serverConfig.publicOrigin],
  // Omitted when unconfigured so no provider is advertised without credentials.
  ...(socialProviders ? { socialProviders } : {}),
  // Security: password accounts are never silently merged into a Google sign-in.
  account: { accountLinking: ACCOUNT_LINKING_POLICY },
});
