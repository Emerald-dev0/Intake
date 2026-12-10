/** Security: sign-in credentials grant identity only, never Google Forms access. */
import { isPlaceholderValue } from '../config/config.ts';

export interface GoogleSignInConfig {
  clientId: string;
  clientSecret: string;
}

export interface GoogleSocialProviders {
  google: GoogleSignInConfig;
}

const MAX_CREDENTIAL = 512;

/** A half-configured provider fails at startup. Blank values mean not configured. */
export function readGoogleSignInConfig(env: NodeJS.ProcessEnv = process.env): GoogleSignInConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim() ?? '';
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) {
    throw new Error('Google sign-in is half configured: set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither. These are sign-in credentials and are unrelated to GOOGLE_OAUTH_CLIENT_ID.');
  }
  if (clientId.length > MAX_CREDENTIAL || clientSecret.length > MAX_CREDENTIAL || /\s/.test(clientId) || /\s/.test(clientSecret)) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be single credential values without whitespace.');
  }
  if (isPlaceholderValue(clientId) || isPlaceholderValue(clientSecret)) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must not be placeholder values.');
  }
  if (clientId === clientSecret) {
    throw new Error('GOOGLE_CLIENT_SECRET must be the Google OAuth client secret, not a copy of the client id.');
  }
  return { clientId, clientSecret };
}

export function googleSocialProviders(env: NodeJS.ProcessEnv = process.env): GoogleSocialProviders | undefined {
  const config = readGoogleSignInConfig(env);
  if (!config) return undefined;
  // Identity only: no accessType, no consent prompt, no Forms scope.
  return { google: { clientId: config.clientId, clientSecret: config.clientSecret } };
}

/**
 * Security: only Google is trusted. Intake has no email verification, so trusting email-password
 * would let someone register another person's address and take over their Google-linked account.
 */
export const ACCOUNT_LINKING_POLICY: {
  enabled: boolean;
  trustedProviders: string[];
  allowDifferentEmails: boolean;
  requireLocalEmailVerified: boolean;
} = {
  enabled: true,
  trustedProviders: ['google'],
  allowDifferentEmails: false,
  requireLocalEmailVerified: true,
};

/** Contains no ids, secrets or URLs. */
export function publicSignInConfig(env: NodeJS.ProcessEnv = process.env): { providers: { google: boolean } } {
  return { providers: { google: readGoogleSignInConfig(env) !== null } };
}
