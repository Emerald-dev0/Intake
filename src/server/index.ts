import 'dotenv/config';
import express from 'express';
import { toNodeHandler, fromNodeHeaders } from 'better-auth/node';
import { auth, googleSignInEnabled, pool, RESET_TOKEN_SECONDS, serverConfig } from '../modules/auth/auth.ts';
import { isTestCredential } from '../modules/email/config.ts';
import { createTokenCipher } from '../modules/providers/crypto.ts';
import { createProviderHttp } from '../modules/providers/http.ts';
import { createProviderRouter } from '../modules/providers/routes.ts';
import { isProviderConfigured, supportedProviders } from '../modules/providers/registry.ts';
import { createPostgresStore } from '../modules/providers/postgres-store.ts';
import { createProviderService, useProviderService, type SessionUser } from '../modules/providers/service.ts';
import { createFormEngine } from '../modules/forms/engine.ts';
import { createPostgresFormStore } from '../modules/forms/postgres-store.ts';
import { createFormsProviders } from '../modules/forms/providers/index.ts';
import { createPostgresFormEditDraftStore } from '../modules/forms/edit-postgres-store.ts';
import { createFormEditRouter } from '../modules/forms/edit-routes.ts';
import { createInterpretationLimiter } from '../modules/forms/interpretation/routes.ts';
import { createFormsRouter } from '../modules/forms/routes.ts';
import { createDevRouter } from '../modules/dev/routes.ts';
import { createPublicDevRouter } from '../modules/dev/public-routes.ts';
import { createPostgresUserDirectory } from '../modules/email/notifications.ts';
import { createDevInsightModel } from '../modules/dev/insights.ts';
import { createDevFormComposer } from '../modules/dev/compose.ts';
import { createDevNotifier } from '../modules/dev/notifications.ts';
import { DEV_INSIGHTS_COST } from '../modules/credits/pricing.ts';
import { DevService } from '../modules/dev/service.ts';
import { createPostgresDevStore } from '../modules/dev/store.ts';
import { createInsightsRouter } from '../modules/forms/insights/routes.ts';
import { createGoogleFormsClient } from '../modules/forms/providers/google/client.ts';
import { createGoogleSheetsClient } from '../modules/forms/sheets/client.ts';
import { createSheetsRouter } from '../modules/forms/sheets/routes.ts';
import { readPickerConfig } from '../modules/forms/sheets/picker.ts';
import { createPostgresSheetsSyncStore } from '../modules/forms/sheets/store.ts';
import { createSheetsWorker } from '../modules/forms/sheets/worker.ts';
import { getProviderConnection } from '../modules/providers/service.ts';
import { getOGPNG } from '../modules/og/social-image.ts';
import { createPostgresDraftStore } from '../modules/forms/draft-postgres-store.ts';
import { aiProviderLabel, resolveAiProvider } from '../modules/ai/registry.ts';
import { createAiOperationRunner } from '../modules/ai/operations.ts';
import { createCreditService } from '../modules/credits/service.ts';
import { createPostgresCreditStore } from '../modules/credits/ledger.ts';
import { createCreditRouter } from '../modules/credits/routes.ts';
import { createFormEditInterpreter, createFormInterpreter } from '../modules/forms/interpretation/provider-interpreter.ts';
import { createFormDraftRouter } from '../modules/forms/interpretation/routes.ts';
import { createPostgresRateLimitStore } from '../modules/security/rate-limit.ts';
import { createWaitlistRouter } from '../modules/waitlist/routes.ts';
import { createPostgresLaunchStore, unsubscribeUrl } from '../modules/waitlist/launch.ts';
import { createUnsubscribeRouter } from '../modules/waitlist/unsubscribe.ts';
import { createPostgresWaitlistStore } from '../modules/waitlist/store.ts';
import { createWaitlistDelivery } from '../modules/waitlist/delivery.ts';
import { createSignInRouter } from '../modules/auth/routes.ts';
import { readAuthenticationMethods } from '../modules/auth/account-methods.ts';
import { logSafe } from '../modules/providers/oauth.ts';
import { newRequestId } from '../modules/forms/logging.ts';
import { createAdminRouter } from '../modules/admin/routes.ts';
import { createPostgresAdminStore } from '../modules/admin/postgres-store.ts';
import { createMailService } from '../modules/admin/mail.ts';
import { createPostgresMailStore } from '../modules/admin/mail-postgres.ts';
import { createHmac } from 'node:crypto';
import { setAuthEmailHooks } from '../modules/email/bridge.ts';
import { createAccountEmailRouter } from '../modules/email/routes.ts';
import { createEmailRuntime } from '../modules/email/runtime.ts';
import { calderWebhookHandler } from '../modules/email/webhooks.ts';
import { createBillingRuntime, createBillingRouter, createBachsWebhookRouter, bindBillingSettingsStore, billingSettings, createPostgresBillingSettingsStore } from '../modules/billing/index.ts';
import { createAnalyticsRouter } from '../modules/analytics/routes.ts';
import { createPostgresAnalyticsStore } from '../modules/analytics/store.ts';
import { createUpdatesRouter } from '../modules/updates/routes.ts';
import { createPostgresUpdatesStore } from '../modules/updates/store.ts';
import { createReleaseService } from '../modules/releases/service.ts';
import { createPostgresReleaseStore } from '../modules/releases/store.ts';
import { createPublicReleaseRouter } from '../modules/releases/public-routes.ts';
import { createPageShell } from '../modules/releases/documents.ts';
import { createChangelogCardRouter } from '../modules/og/routes.ts';
import { githubWebhookHandler } from '../modules/releases/webhooks.ts';
import { readGitHubConfig } from '../modules/releases/github.ts';
const app = express();
app.disable('x-powered-by');
if (serverConfig.trustProxyHops > 0) app.set('trust proxy', serverConfig.trustProxyHops);
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Cross-Origin-Resource-Policy', 'same-origin');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (serverConfig.production) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (!res.get('X-Request-Id')) res.set('X-Request-Id', newRequestId());
  next();
});
// `?deep=1` probes PostgreSQL. Opt-in so a database blip never makes Render recycle a healthy process.
// Never returns credentials, hostnames or versions.
app.get('/api/health', async (req, res) => {
  if (req.query.deep !== '1') return res.json({ ok: true });
  const started = Date.now();
  try {
    await Promise.race([
      pool.query('SELECT 1'),
      new Promise((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Database health probe timed out')), 4_000);
        timer.unref?.();
      }),
    ]);
    return res.json({ ok: true, database: 'ok', latencyMs: Date.now() - started });
  } catch (error) {
    logSafe('Database health probe failed', error);
    return res.status(503).json({ ok: false, database: 'unavailable' });
  }
});
app.get('/api/og', getOGPNG);
// Must be mounted before the API 404 below.
app.use('/api/sign-in', createSignInRouter({ env: process.env }));
// Must precede body middleware. Better Auth's Node adapter re-serializes req.body.
const authHandler = toNodeHandler(auth);
const authJson = express.json({ limit: '64kb', strict: true, type: ['application/json', 'application/*+json'] });
const authForm = express.urlencoded({ limit: '64kb', extended: false, parameterLimit: 100 });
app.all('/api/auth/*', (req, res, next) => {
  const declared = Number(req.get('content-length'));
  if (Number.isFinite(declared) && declared > 64 * 1024) return res.status(413).json({ error: 'Authentication request is too large.' });
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && (declared > 0 || Boolean(req.get('transfer-encoding')));
  if (hasBody && !req.is('application/json') && !req.is('application/*+json') && !req.is('application/x-www-form-urlencoded')) {
    return res.status(415).json({ error: 'Authentication requests must use JSON or form encoding.' });
  }
  return authJson(req, res, error => error ? next(error) : authForm(req, res, error => error ? next(error) : Promise.resolve(authHandler(req, res)).catch(next)));
});

const providerEnv = process.env;
const abuseLimiter = createPostgresRateLimitStore(pool, serverConfig.authSecret);
const emailRuntime = createEmailRuntime({ pool, env: providerEnv, secret: serverConfig.authSecret });
const waitlistStore = createPostgresWaitlistStore(pool);
const waitlistDelivery = createWaitlistDelivery({
  store: waitlistStore, emails: emailRuntime.emails, onError: label => logSafe(label),
  unsubscribe: id => unsubscribeUrl(emailRuntime.config.appOrigin, id, serverConfig.authSecret),
});
app.use('/api/waitlist', createWaitlistRouter({
  store: waitlistStore, rateLimiter: abuseLimiter, onJoin: () => { void waitlistDelivery.flush(); },
}));
app.use('/api/waitlist/unsubscribe', createUnsubscribeRouter({
  store: createPostgresLaunchStore(pool), secret: serverConfig.authSecret,
}));

// Unparsed route: the HMAC covers the raw bytes.
app.post('/api/webhooks/calder', calderWebhookHandler({ store: emailRuntime.store, config: emailRuntime.config }));
const providerService = createProviderService({
  store: createPostgresStore(pool),
  http: createProviderHttp(),
  cipher: createTokenCipher({ authSecret: serverConfig.authSecret, dedicatedKey: process.env.PROVIDER_TOKEN_KEY }),
  env: providerEnv,
  onConnectionChange: event => {
    const notifier = emailRuntime.notifier;
    void (event.type === 'connected'
      ? notifier.providerConnected(event.userId, event.provider, event.accountLabel ?? '')
      : notifier.providerDisconnected(event.userId, event.provider, event.accountLabel ?? ''));
  },
});
useProviderService(providerService);
const getSession = async (req: express.Request): Promise<SessionUser | null> => {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session?.user?.id) return null;
  return { id: session.user.id, email: session.user.email, name: session.user.name };
};
const adminStore = createPostgresAdminStore(pool, providerEnv);
bindBillingSettingsStore(createPostgresBillingSettingsStore(pool));
const adminMail = createMailService({
  store: createPostgresMailStore(pool),
  config: emailRuntime.config,
  send: request => emailRuntime.emails.send(request),
  log: (label, detail) => logSafe(label, undefined, detail ? JSON.stringify(detail) : ''),
});
const releaseStore = createPostgresReleaseStore(pool);
const releaseService = createReleaseService({ store: releaseStore });
const githubConfig = readGitHubConfig(providerEnv);
app.use('/api/admin', createAdminRouter({
  store: adminStore, getSession, rateLimiter: abuseLimiter, env: providerEnv,
  settings: billingSettings, waitlist: waitlistStore, mail: adminMail,
  releases: {
    service: releaseService,
    rateLimiter: abuseLimiter,
    env: providerEnv,
    publicOrigin: serverConfig.publicOrigin,
    github: githubConfig,
  },
}));
// The service checks ownership on every call; the console is not the boundary.
const devStore = createPostgresDevStore(pool);
const devService = new DevService({ store: devStore });
const devInsightModel = createDevInsightModel({ env: providerEnv });
const devFormComposer = createDevFormComposer({ env: providerEnv });
const devNotifier = createDevNotifier({
  store: devStore,
  emails: emailRuntime.emails,
  user: async userId => {
    const found = await createPostgresUserDirectory(pool).getById(userId);
    return found ? { id: found.id, email: found.email, name: found.name } : null;
  },
  publicOrigin: serverConfig.publicOrigin,
  log: (label, detail) => logSafe(label, undefined, detail ? JSON.stringify(detail) : ''),
});
// Before the workspace router, whose session check would 401 a published form.
app.use('/api/dev/public', createPublicDevRouter({ store: devStore, rateLimiter: abuseLimiter, notify: input => devNotifier.answersReceived(input) }));
app.use(createPublicReleaseRouter({
  store: releaseStore,
  rateLimiter: abuseLimiter,
  siteUrl: serverConfig.publicOrigin,
  pageShell: createPageShell({ siteUrl: serverConfig.publicOrigin }),
}));
app.use(createChangelogCardRouter({
  listPublished: async () => {
    const result = await releaseStore.listPublished({ limit: 200, offset: 0 });
    return result.items.map(release => ({
      slug: release.slug,
      title: release.title,
      summary: release.summary,
      releaseDate: release.releaseDate,
      categories: release.categories,
    }));
  },
}));
// Unparsed route: the signature covers the raw bytes.
app.post('/api/webhooks/github', githubWebhookHandler({
  store: releaseStore,
  service: releaseService,
  secret: githubConfig.webhookSecret,
  autoPublish: (providerEnv.RELEASE_AUTO_PUBLISH_AFTER_DEPLOYMENT ?? '').trim().toLowerCase() === 'true',
  onError: (label, error) => logSafe(label, error),
}));
app.use('/api/analytics', createAnalyticsRouter({ store: createPostgresAnalyticsStore(pool), rateLimiter: abuseLimiter }));
app.use('/api/updates', createUpdatesRouter({ store: createPostgresUpdatesStore(pool), rateLimiter: abuseLimiter }));
app.use('/api/providers', createProviderRouter({ service: providerService, env: providerEnv, getSession, abuseLimiter }));

const formsProviders = createFormsProviders({ env: providerEnv });
const formStore = createPostgresFormStore(pool);
const formsEngine = createFormEngine({ providers: formsProviders, store: formStore });
const aiProvider = resolveAiProvider({ env: providerEnv });
const formInterpreter = createFormInterpreter({ provider: aiProvider });
const formEditInterpreter = createFormEditInterpreter({ provider: aiProvider });
// Credits are server-owned: the browser never submits a user, plan, price or balance.
const creditService = createCreditService({
  store: createPostgresCreditStore(pool),
  onError: (label, error) => logSafe(label, error),
  onLowBalance: input => { void emailRuntime.notifier.creditsLow(input.userId, input.remaining, input.nextDailyReset); },
});
const aiOperations = createAiOperationRunner({ credits: creditService, onError: (label, error) => logSafe(label, error) });
app.use('/api/dev', createDevRouter({
  service: devService,
  store: devStore,
  getSession,
  insights: { runner: aiOperations, model: devInsightModel, cost: DEV_INSIGHTS_COST },
  compose: { runner: aiOperations, model: devFormComposer },
}));

const billingRuntime = createBillingRuntime({ pool, credits: creditService, notifier: emailRuntime.notifier, env: providerEnv });

const interpretationLimiter = createInterpretationLimiter();
app.use('/api/forms', createFormDraftRouter({
  store: createPostgresDraftStore(pool),
  interpreter: formInterpreter,
  engine: formsEngine,
  getSession,
  env: providerEnv,
  limiter: interpretationLimiter,
  abuseLimiter,
  operations: aiOperations,
}));
app.use('/api/forms', createFormEditRouter({
  providers: formsProviders,
  forms: formStore,
  drafts: createPostgresFormEditDraftStore(pool),
  interpreter: formEditInterpreter,
  getSession,
  env: providerEnv,
  limiter: interpretationLimiter,
  abuseLimiter,
  operations: aiOperations,
}));
app.use('/api/credits', createCreditRouter({ credits: creditService, getSession }));
// Billing reads JSON fields (plan, pack, immediate); parse them here, bounded, before the router.
// The Bachs webhook below is a different path and keeps its raw body for signature checks.
app.use('/api/billing', express.json({ limit: '16kb', strict: true }), createBillingRouter({
  billing: billingRuntime.service,
  store: billingRuntime.store,
  paymentProvider: billingRuntime.provider,
  getSession,
}));
app.use('/api/webhooks/bachs', createBachsWebhookRouter({
  billing: billingRuntime.service,
  paymentProvider: billingRuntime.provider,
}));
app.use('/api/account/email', createAccountEmailRouter({
  emails: emailRuntime.emails,
  otp: emailRuntime.otp,
  notifier: emailRuntime.notifier,
  config: emailRuntime.config,
  getSession,
  users: emailRuntime.users,
  requestPasswordReset: email => requestPasswordReset(email),
  abuseLimiter,
  hashKey: serverConfig.authSecret,
}));
// Insights and Sheets mount before the forms router, whose catch-all would otherwise swallow
// their two-segment paths. The forms catch-all also passes those paths on, so order alone is
// not the only guard.
app.use('/api/forms', createInsightsRouter({
  getSession,
  getForm: (userId, id) => formsEngine.getForm(userId, id).then(outcome => (outcome.ok ? { ok: true as const, form: outcome.form } : { ok: false as const })),
  entitlement: userId => creditService.entitlement(userId),
  getConnection: (userId, provider) => getProviderConnection(userId, provider),
  abuseLimiter,
}));
const sheetsSyncStore = createPostgresSheetsSyncStore(pool);
const sheetsClient = createGoogleSheetsClient();
app.use('/api/forms', createSheetsRouter({
  getSession,
  getForm: (userId, id) => formsEngine.getForm(userId, id).then(outcome => (outcome.ok ? { ok: true as const, form: outcome.form } : { ok: false as const })),
  entitlement: userId => creditService.entitlement(userId),
  getConnection: (userId, provider) => getProviderConnection(userId, provider),
  syncs: sheetsSyncStore,
  google: createGoogleFormsClient(),
  sheets: sheetsClient,
  picker: readPickerConfig(),
  abuseLimiter,
  env: providerEnv,
}));
app.use('/api/forms', createFormsRouter({ engine: formsEngine, getSession, env: providerEnv, abuseLimiter, allowDirectCreation: false }));

const sheetsWorker = createSheetsWorker({
  store: sheetsSyncStore,
  deps: {
    syncs: sheetsSyncStore,
    google: createGoogleFormsClient(),
    sheets: sheetsClient,
    getConnection: userId => getProviderConnection(userId, 'google'),
    getForm: (userId, id) => formsEngine.getForm(userId, id).then(outcome => (outcome.ok ? { ok: true as const, form: outcome.form } : { ok: false as const })),
    onError: label => logSafe(label),
  },
});

// The idempotency key hashes the token so it never reaches the delivery table or logs.
async function requestPasswordReset(email: string): Promise<void> {
  const response = await auth.api.requestPasswordReset({
    body: { email },
    headers: new Headers({ origin: serverConfig.publicOrigin }),
    asResponse: false,
  }).catch(error => {
    logSafe('Password reset request failed', error);
    return null;
  });
  if (!response) throw new Error('Password reset could not be started.');
}

setAuthEmailHooks({
  async sendPasswordReset({ userId, email, name, token }) {
    const tokenRef = createHmac('sha256', serverConfig.authSecret).update(`intake-reset:v1:${token}`).digest('hex').slice(0, 32);
    await emailRuntime.emails.send({
      type: 'password_reset',
      to: email,
      eventId: `password-reset:${tokenRef}`,
      userId,
      variables: {
        userName: name ?? '',
        expiryMinutes: String(Math.round(RESET_TOKEN_SECONDS / 60)),
        resetUrl: `${serverConfig.publicOrigin}/auth/reset-password?token=${encodeURIComponent(token)}`,
      },
    });
  },
  async onPasswordReset(userId) {
    await emailRuntime.notifier.passwordChanged(userId);
  },
  async onUserCreated(userId) {
    await emailRuntime.notifier.welcome(userId).catch(() => undefined);
  },
  async onNewSession({ userId, networkSubject }) {
    await emailRuntime.notifier.newSignIn(userId, networkSubject);
  },
  async onAccountLinked({ userId }) {
    await emailRuntime.notifier.googleConnected(userId);
  },
  async onAccountUnlinked({ userId }) {
    await emailRuntime.notifier.googleDisconnected(userId);
  },
});

const providerSetup = supportedProviders(providerEnv).map(provider => `${provider.id} ${isProviderConfigured(provider, providerEnv) ? 'configured' : 'not configured'}`).join(', ');
console.log(`Sign-in: email/password enabled, google ${googleSignInEnabled ? 'configured' : 'not configured'}`);
console.log(`Provider connections: ${providerSetup}`);
console.log('Form creation: google and typeform enabled');
console.log(`Form interpretation: ${aiProviderLabel(providerEnv)}`);
console.log(`Transactional email: ${emailRuntime.config.configured ? `calder (${isTestCredential(emailRuntime.config) ? 'test key' : 'live key'}, ${emailRuntime.config.fromEmail || emailRuntime.config.senderId || 'sender id'})` : 'not configured'}`);
console.log(`Billing: ${billingRuntime.config.configured ? 'bachs configured' : 'not configured (checkout disabled)'}`);
console.log(`Release Manager: ${githubConfig.configured ? `github linked (${githubConfig.repository})` : 'github integration not configured (manual drafting only)'}`);

app.get('/api/me', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session?.user?.id) return res.status(401).json({ error: 'Not authenticated' });
    // Copy only the browser contract so new Better Auth fields are not exposed by accident.
    const authenticationMethods = await readAuthenticationMethods(pool, session.user.id).catch(error => {
      logSafe('Authentication method summary unavailable', error);
      return { available: false, methods: [] };
    });
    return res.json({
      user: { id: session.user.id, name: session.user.name, email: session.user.email, image: session.user.image ?? null },
      authenticationMethods,
    });
  } catch (error) {
    logSafe('Session lookup failed', error);
    return res.status(503).json({ error: 'Session temporarily unavailable' });
  }
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found' }));

app.use((_req, res) => res.sendStatus(404));
app.use((error: Error & { status?: number }, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(error);
  const clientStatus = error.status === 400 || error.status === 413 ? error.status : null;
  if (!clientStatus) logSafe('Unhandled API error', error, `${req.method} ${req.path}`);
  const status = clientStatus ?? 500;
  const message = status === 413 ? 'Request body is too large.' : status === 400 ? 'Request body is invalid.' : 'Something went wrong.';
  if (req.path.startsWith('/api/')) return res.status(status).json({ error: message, requestId: res.get('X-Request-Id') ?? '' });
  return res.status(status).send(message);
});

const port = serverConfig.port;
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`Intake listening on ${port}`);
  waitlistDelivery.start();
  sheetsWorker.start();
});
let shutdownStarted = false;
async function shutdown(reason: string, exitCode = 0): Promise<void> {
  if (shutdownStarted) return;
  shutdownStarted = true;
  process.exitCode = exitCode;
  console.log(`Intake shutdown started (${reason})`);
  const forceClose = setTimeout(() => {
    logSafe('Shutdown grace period expired');
    server.closeAllConnections();
  }, 10_000);
  forceClose.unref();
  try {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  } catch (error) {
    logSafe('HTTP server shutdown failed', error);
    process.exitCode = 1;
  }
  try {
    await waitlistDelivery.stop();
    await sheetsWorker.stop();
    await pool.end();
  } catch (error) {
    logSafe('Database pool shutdown failed', error);
    process.exitCode = 1;
  } finally {
    clearTimeout(forceClose);
  }
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { void shutdown(signal); });
}
process.once('uncaughtException', error => {
  logSafe('Uncaught process error', error);
  void shutdown('uncaughtException', 1);
});
process.once('unhandledRejection', error => {
  logSafe('Unhandled promise rejection', error);
  void shutdown('unhandledRejection', 1);
});
