# Provider connections

Intake login and provider authorization are different questions.

| Question | Mechanism | Storage |
| --- | --- | --- |
| Who is this Intake user? | Better Auth email/password session | `user`, `session`, `account` |
| Which external account may Intake operate? | Explicit OAuth grant, started by the signed-in user | `provider_connection` |

Signing in with an email, or any future social login, does **not** grant Forms access. A Better Auth `account` row is never treated as a provider connection.

This layer stores authorization. It does not create, edit, or pretend to create forms. The form engine in `src/modules/forms/` does that, using this layer and nothing else for credentials.

Google Forms and Typeform are the providers that can create forms today; Microsoft records identity
only, because no supported Forms API exists. The public roadmap (SurveyMonkey, Google Sheets, Jira,
n8n) is maintained in [`../../docs/PROVIDERS.md`](../../../docs/PROVIDERS.md), together with the checklist
a new provider has to clear before it may be described as live anywhere on the site.

## Flow

1. An authenticated user opens **Connections**.
2. They choose Connect Google or Connect Microsoft. The button is a same-origin `POST` so a cross-site page cannot start the grant with a Lax session cookie, and the server also checks `Origin`.
3. The server stores a single-use transaction: hashed `state`, hashed `nonce`, and an encrypted PKCE verifier. The redirect URI is derived only from `BETTER_AUTH_URL`.
4. The browser goes to the provider. Tokens are never put in the browser by Intake.
5. The provider redirects to `/api/providers/:provider/callback` with a code, not a token.
6. Every callback outcome, including denial and cancellation, first requires the same Intake session and a matching unexpired single-use state bound to that user/provider. A success also requires PKCE and token exchange. Forged error callbacks are reported as invalid state, not trusted as user cancellation. The code is never written to the next URL (`Referrer-Policy: no-referrer`).
7. The connection is stored for that user only. A different external account than the one already connected is a conflict; disconnect first.
8. Disconnect deletes the Intake row. Google revocation is attempted at `https://oauth2.googleapis.com/revoke`. Microsoft has no supported per-app token revocation endpoint, so the UI says so and links to the account permissions pages.

### Incremental authorization (adding one permission to an existing grant)

`POST /api/providers/:provider/extend?capability=responses` starts the same OAuth handshake as connect, but with one optional permission added to the request. It is reached from Response Insights in the library and from the Manage panel on Connections. The permission is named by capability, never by scope string, so the route cannot ask for a scope that Intake does not offer.

Two rules make an incremental grant safe to repeat:

- **A grant only grows.** The scopes stored after the callback are the union of the scopes stored before and the scopes Google actually granted in the token response, normalized and de-duplicated. Google is asked to merge scopes (`include_granted_scopes`), so declining leaves the previous grant untouched and the stored permissions are never reduced.
- **What Google granted is what counts.** The stored set comes from the token response, not from the request. Only when the response carries no `scope` field at all does the transaction's recorded request stand in for it.

The refresh token is treated the same way. Google does not always issue one. A refresh token that is already stored stays stored; only a new refresh token may replace it. An incremental grant therefore cannot silently cost the connection its ability to renew.

The transaction records the scopes that were requested and the page to return to (`requested_scopes`, `return_to`, migration `042`), so the callback knows where to send the person and what the request asked for. `return_to` is a path on this site only.

A deployment that runs before migration `042` still works: the store checks whether the two columns exist, does not write them when they do not, and the callback falls back to the provider's base scopes and the default landing page. The grant itself and the scope union do not depend on the migration.

Form operations call `getProviderConnection(userId, provider)` from `src/modules/providers/service.ts`. That helper is server-only. It refreshes an expired access token when a refresh token exists, and it never has an HTTP route. Concurrent reads for one user/provider are coalesced within one API process so a rotating refresh token is not submitted twice locally. There is no cross-instance refresh lease; horizontally scaled instances can still race, and the loser may require reconnection. A rejected refresh is marked `reauthorization_required` and the ciphertext is cleared.

When a provider API rejects the access token that helper returned (for example Google answers a Forms request with 401), the caller reports it with `reportProviderAuthorizationRejected(userId, provider)`. That marks the same user's connection `reauthorization_required` through the same store method a rejected refresh uses, so the next request asks the user to reconnect instead of sending a token the provider already refused. `src/modules/forms/` is the only caller today.

## Data model

`provider_connection`: one row per Intake user per provider (`google` or `microsoft`):

- owner `user_id`
- external account id, email, and label when the provider verified them
- status: `connected`, `expired`, or `reauthorization_required`
- granted scopes
- encrypted access and refresh tokens, plus access-token expiry
- created, updated, last authorized, last refreshed

`provider_oauth_transaction`: short-lived authorization attempts. The raw state and verifier are not stored. Transactions expire after 10 minutes and are single-use. A state that belongs to another user is consumed and rejected so it cannot be attached to the wrong Intake account.

Apply with `npm run db:migrate:intake` after Better Auth's migration. See `db/README.md`.

## Credentials at rest

Tokens are encrypted with AES-256-GCM before insert. The associated data is `user id + provider + field`, so a ciphertext cannot be moved to another user or column and still decrypt.

Key material, in order:

1. `PROVIDER_TOKEN_KEY` if set (recommended in production). Generate with `openssl rand -base64 32`.
2. Otherwise an HKDF-SHA256 key derived from `BETTER_AUTH_SECRET` (salt `intake-provider-tokens`, info `v1`).

Changing the key makes existing tokens unreadable. Intake then marks the connection as needing reauthorization and clears the ciphertext. Rotating `BETTER_AUTH_SECRET` has the same effect unless a dedicated `PROVIDER_TOKEN_KEY` is set. Neon disk encryption is additional; it is not a substitute for this.

Access tokens, refresh tokens, authorization codes, PKCE verifiers, and client secrets are not written to logs. Log lines pass through a redactor, but new logs must still avoid those values. OAuth token, identity, and JWKS responses are capped at 1 MB and redirects are rejected so credentials are not forwarded to another host. OAuth lifecycle endpoints also use the shared PostgreSQL abuse limiter described in [`PRODUCTION.md`](../../../docs/PRODUCTION.md).

## Environment

See `.env.example`. Do not commit real values. Empty variables mean **not configured**. The connect button is not shown, and the server will not redirect to the provider or invent a connection.

| Variable | Required | Purpose |
| --- | --- | --- |
| `GOOGLE_OAUTH_CLIENT_ID` | For Google connect | Web client id from Google Cloud |
| `GOOGLE_OAUTH_CLIENT_SECRET` | For Google connect | Web client secret |
| `TYPEFORM_OAUTH_CLIENT_ID` | For Typeform connect | Client id from a Typeform app (`admin.typeform.com/tool/app`) |
| `TYPEFORM_OAUTH_CLIENT_SECRET` | For Typeform connect | Typeform app client secret |
| `MICROSOFT_OAUTH_CLIENT_ID` | For Microsoft connect | Entra application (client) id |
| `MICROSOFT_OAUTH_CLIENT_SECRET` | For Microsoft connect | Entra client secret |
| `MICROSOFT_OAUTH_TENANT` | No | `common` (default), `organizations`, `consumers`, or a tenant GUID |
| `PROVIDER_TOKEN_KEY` | No | Dedicated encryption key. Recommended before production |
| `BETTER_AUTH_URL` | Yes | Public origin. Redirect URIs are built only from this |
| `BETTER_AUTH_SECRET` | Yes | Session secret. Also the fallback encryption input |

Redirect URIs to register, with no trailing slash on the origin:

- `{BETTER_AUTH_URL}/api/providers/google/callback`
- `{BETTER_AUTH_URL}/api/providers/typeform/callback`
- `{BETTER_AUTH_URL}/api/providers/microsoft/callback`

Typeform requests `accounts:read` (read `GET /me` so the connection can show which account it is),
`forms:read` (import and inspect an existing Typeform), `forms:write` (create one) and `offline`.
`offline` is not a permission: Typeform only issues a refresh token when it is requested, and its
access tokens last one week, so omitting it would make every connection expire. Typeform does not
expose a token-revocation endpoint to third-party apps, so disconnecting deletes Intake's stored
grant and tells the user to remove the app from their Typeform account; Intake never claims a
revocation it did not perform.

The Typeform flow is plain OAuth 2.0 as Typeform documents it: `client_id`, `redirect_uri`, `scope`,
`state`, then a code exchange with `client_id`/`client_secret`/`redirect_uri`. Intake therefore sends
**no** PKCE challenge or OIDC `nonce` to Typeform (`pkce: false`, `oidcNonce: false` in the registry),
and sends no `code_verifier`. Google and Microsoft still use both. A token response with no `scope`
field is accepted, because Typeform documents no such field; the requested scopes are stored instead.

## Typeform setup (manual)

1. Sign in at `https://admin.typeform.com/`. In the organization drop-down (top left) choose
   **Developer Apps** → **Register a new app**.
2. App name `Intake`, app website your production origin, and **Redirect URI(s)** exactly
   `{BETTER_AUTH_URL}/api/providers/typeform/callback`. Register the app.
3. Copy the **client ID**, and copy the **client secret** from the one-time dialog (regenerate it if
   you missed it) into `TYPEFORM_OAUTH_CLIENT_ID` / `TYPEFORM_OAUTH_CLIENT_SECRET` on the API service.
   Never in a `VITE_` variable and never in git.
4. Restart the API. The Connections page stops showing "Setup required" for Typeform.
5. Sign in to Intake, open **Connections**, press **Connect Typeform**, and approve the consent screen.
   Intake reads `GET /me` to label the account, then stores the encrypted access and refresh tokens.

EU data-residency accounts are handled without configuration: the API client walks `api.typeform.eu`
(for `eu_` tokens) and `api.eu.typeform.com` (for `tfp_` tokens) ahead of `api.typeform.com`.

Scopes requested: `accounts:read`, `forms:read`, `forms:write`, `offline`. Intake never requests
`responses:*`, `webhooks:*`, `workspaces:*`, `themes:*` or `images:*`.

Local development uses `http://localhost:5173`. A cloud preview or production host must use its exact HTTPS origin in `BETTER_AUTH_URL` **and** in the provider console. `localhost` and `127.0.0.1` are different origins. A changed domain requires new redirect URIs and a restart.

This repository does not contain OAuth client secrets. The cloud agent cannot create a Google Cloud project or an Entra app registration. Until those consoles are configured, Connections shows **Setup required**.

## Google Cloud setup (manual)

1. Create or choose a Google Cloud project.
2. Enable the **Google Forms API**.
3. Configure the OAuth consent screen. Add the scopes below. While the app is in testing, add each Google account that will connect as a test user.
4. Create an OAuth client ID of type **Web application**.
5. Add the Google redirect URI above as an authorized redirect URI.
6. Put the client id and secret in the server environment. Never in `VITE_` variables, source, or git.

Scopes requested:

- `openid`
- `email`
- `https://www.googleapis.com/auth/forms.body`: create and edit the user's Google Forms

Not requested on connect: Gmail, Drive, Calendar, Contacts, or Sheets. `forms.responses.readonly` is also not requested on connect. It is a separate, optional permission that is only requested when the user opens Response Insights and chooses to allow it, and Google merges it into the grant they already gave. `forms.body` is a sensitive scope. A public production app may need Google verification before users outside the test-user list can consent. That verification is a Google Cloud console step, not something this repository can complete.

The authorization URL uses PKCE (`S256`), `access_type=offline`, and `prompt=consent select_account` so the user picks a Google account explicitly and Intake can receive a refresh token. The Intake email is not sent as `login_hint`.

## Microsoft Entra setup (manual)

1. Register an application in Microsoft Entra.
2. Supported account types: any organizational directory and personal Microsoft accounts, if `MICROSOFT_OAUTH_TENANT` stays `common`. A single-tenant app must set `MICROSOFT_OAUTH_TENANT` to that tenant GUID.
3. Add a **Web** redirect URI matching the Microsoft callback above.
4. Create a client secret and put it in the environment. Secrets expire; rotate them in Entra and the environment together.
5. Do not add Microsoft Graph application permissions. This flow uses only the delegated OIDC scopes `openid`, `profile`, `email`, and `offline_access`.

`offline_access` is how Microsoft issues a refresh token. It is not access to mail or files. Identity comes from a signature-checked ID token (audience, nonce, expiry, and issuer). Intake does not call Microsoft Graph.

Microsoft does not offer a supported API to revoke only this application's refresh token. `revokeSignInSessions` revokes every session for the user and is not used. Disconnect removes the Intake copy and tells the user how to remove the app at:

- personal accounts: `https://account.live.com/consent/Manage`
- work or school: `https://myapplications.microsoft.com/`

## What the Forms APIs actually allow

Checked against provider documentation on 2026-09-28, and against the Google Forms API Discovery document (revision 20260922) when the form engine was built. The Google client is implemented in `src/modules/forms/providers/google/` (see [`src/modules/forms/README.md`](../forms/README.md)); it has been run only against an emulator, not a live account. Microsoft has no form client.

### Google Forms API

Official references: [forms.create](https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/create), [Form resource](https://developers.google.com/workspace/forms/api/reference/rest/v1/forms), [API changes](https://developers.google.com/workspace/forms/api/guides/api-changes-to-google-forms).

Supported by the API with `forms.body`. The form engine uses create, `batchUpdate` (description, questions, section routing) and `setPublishSettings`:

- Create a form. Only `info.title` and `info.documentTitle` are copied on create. Description, items, and settings must be added afterward with `batchUpdate`.
- Add and update questions, including required questions. Question kinds in the REST resource include short/long text, radio, checkbox, dropdown, scale, date, time, rating, file upload, grids, and page breaks.
- Choice questions can navigate to a section (`goToSectionId` / `goToAction`) for radio and dropdown. That is section routing, not per-question show/hide. Checkboxes cannot branch.
- Read the form, including `responderUri` (the responder link) and `formId`.
- Publish. After 30 June 2026, forms created by the API are unpublished by default and do not accept responses until `forms.setPublishSettings`.

Not available with the scopes this PR requests:

- Deleting a form, changing who can access it, or updating `documentTitle` after create. The Form resource says those are Drive API operations. `drive` and `drive.file` also satisfy `forms.create`, but they are broader than Forms and are not requested. Adding sharing later means a new scope and a fresh consent.
- Reading responses. That is `forms.responses.readonly`, which is not requested when a form is connected. It is requested only when the user opens Response Insights and chooses to allow it, and it covers reading the responses to one form in order to count them.

The editor URL `https://docs.google.com/forms/d/{formId}/edit` is the conventional Docs URL, not a field the API returns.

### Microsoft Forms

There is no supported Microsoft Graph API for creating or editing Forms. `https://learn.microsoft.com/en-us/graph/api/resources/forms-overview` is not a published page. The only Forms-related Graph permission in the permissions reference is `OrgSettings-Forms.ReadWrite.All`, which reads and writes organization-wide Forms settings and requires admin consent. Intake does not request it.

An undocumented `forms.office.com/formapi` surface is used by the Forms website and by some internal scripts. It is not a supported API. This codebase does not call it and will not fake a Microsoft form.

A Microsoft connection therefore records which account the user authorized. It does not enable form creation. The Connections screen says that.

## Local development and deployment

1. Complete the Better Auth / Neon setup in the root README.
2. Run `npm run db:migrate` and then `npm run db:migrate:intake`.
3. Add provider credentials only if you have completed the console setup. Restart the server.
4. Sign in, open `/app/connections`, and connect. Use a Google account that is a test user while the consent screen is in testing.

Deployment must keep `BETTER_AUTH_URL` equal to the public HTTPS origin, serve the Express process (not the Vite `dist` folder alone), and keep client secrets in the host's environment. Redirect URIs in Google Cloud and Entra must match that origin exactly. Provider HTTP calls are server-side only.

## Form operations

Implemented for Google in `src/modules/forms/` behind the provider boundary: it calls `getProviderConnection` for a live access token, then `forms.create`, `batchUpdate` and `setPublishSettings`, and returns the responder and edit links. See [`src/modules/forms/README.md`](../forms/README.md). It requests no Drive scope: do not add one unless a change actually shares or deletes forms. Microsoft form creation stays blocked until Microsoft publishes a supported API. Do not fill that gap with the undocumented form API or a simulated form.
