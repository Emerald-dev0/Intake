// The Picker needs an OAuth token in the page, but Intake's Google grant merges forms.body with
// drive.file (include_granted_scopes), so the server's access token is the whole grant, not
// drive.file only. SEC-4: provider tokens never reach the browser. The chooser therefore stays off
// until Daniel approves a separate drive.file-only grant (for example a browser token client with
// its own consent, whose token the server never sees or stores). Creating a new spreadsheet does
// not need the Picker and keeps working.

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

export const PICKER_DISABLED_PROBLEM =
  'Choosing an existing spreadsheet is not available right now. Creating a new spreadsheet still works.';
