// drive.file covers files the user picks with the Picker, so no new scope is needed.
// The API key ships to the browser, so restrict it by HTTP referrer in the Cloud console or anyone
// can spend the quota. Only a short-lived access token reaches the page, never the refresh token.

// Loaded through the API Loader, not imported as a module.
export const PICKER_SCRIPT_URL = 'https://apis.google.com/js/api.js';

export const PICKER_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export interface PickerConfig {
  available: boolean;
  apiKey: string | null;
  appId: string | null;
  problem: string | null;
}

const API_KEY = /^AIza[0-9A-Za-z_-]{35}$/;

// A project number, not a project id.
const APP_ID = /^\d{6,20}$/;

export function readPickerConfig(env: NodeJS.ProcessEnv = process.env): PickerConfig {
  const apiKey = env.GOOGLE_PICKER_API_KEY?.trim() ?? '';
  const appId = env.GOOGLE_PICKER_APP_ID?.trim() ?? '';

  if (!apiKey) {
    return {
      available: false,
      apiKey: null,
      appId: null,
      problem: 'Choosing an existing spreadsheet needs GOOGLE_PICKER_API_KEY (a browser API key for the Google Picker API). Creating a new spreadsheet still works.',
    };
  }
  if (!API_KEY.test(apiKey)) {
    return {
      available: false,
      apiKey: null,
      appId: null,
      problem: 'GOOGLE_PICKER_API_KEY is not a Google API key (they start with AIza and are 39 characters long).',
    };
  }
  if (appId && !APP_ID.test(appId)) {
    return {
      available: false,
      apiKey: null,
      appId: null,
      problem: 'GOOGLE_PICKER_APP_ID must be the Google Cloud project number, not its name.',
    };
  }

  return { available: true, apiKey, appId: appId || null, problem: null };
}

// Never the whole environment or the OAuth client secret.
export interface PickerPublicConfig {
  apiKey: string;
  appId: string | null;
  tokenExpiresAt: string;
  accessToken: string;
}

// The same drive.file grant the server holds, so no escalation. The refresh token stays on the server.
export function publicPickerConfig(config: PickerConfig, token: { accessToken: string; expiresAt: string }): PickerPublicConfig {
  if (!config.available || !config.apiKey) throw new Error('picker_unavailable');
  return {
    apiKey: config.apiKey,
    appId: config.appId,
    accessToken: token.accessToken,
    tokenExpiresAt: token.expiresAt,
  };
}
