import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMAIL_TEMPLATES, renderEmail, templateFor, escapeHtml,
} from '../src/modules/email/templates.ts';
import { createEmailLogger, sanitizeEmailLogFields } from '../src/modules/email/logging.ts';
import { maskEmail } from '../src/modules/email/types.ts';

const APP = {
  appName: 'Intake',
  dashboardUrl: 'https://intake.example/dashboard',
  securityUrl: 'https://intake.example/account/security',
  connectionsUrl: 'https://intake.example/account/connections',
  supportUrl: 'https://intake.example/support',
  timestamp: '5 October 2026, 14:03 WAT',
};

const VARIABLES = {
  otp: { otpCode: '482913', expiryMinutes: 10 },
  password_reset: { resetUrl: 'https://intake.example/reset?token=abc', expiryMinutes: 60 },
  welcome: { userName: 'Ada', dashboardUrl: APP.dashboardUrl, dailyCredits: '20' },
  waitlist_welcome: {},
  launch_announcement: { marketingUrl: 'https://intake.example' },
  launch_note: { marketingUrl: 'https://intake.example' },
  security_password_changed: { timestamp: APP.timestamp, securityUrl: APP.securityUrl },
  security_email_changed: { timestamp: APP.timestamp, securityUrl: APP.securityUrl, newEmail: 'ada@new.test', previousEmail: 'ada@example.com' },
  security_new_sign_in: { timestamp: APP.timestamp, securityUrl: APP.securityUrl, method: 'Password · Chrome on macOS' },
  security_google_connected: { timestamp: APP.timestamp, securityUrl: APP.securityUrl },
  security_google_disconnected: { timestamp: APP.timestamp, securityUrl: APP.securityUrl },
  provider_connection_added: { providerName: 'Google Forms', accountLabel: 'ada@example.com', connectionsUrl: APP.connectionsUrl, timestamp: APP.timestamp },
  provider_connection_removed: { providerName: 'Microsoft Forms', accountLabel: 'ada@work.test', connectionsUrl: APP.connectionsUrl, timestamp: APP.timestamp },
  credits_low: { detail: '42 credits left', resetAt: '1 November 2026', dashboardUrl: APP.dashboardUrl },
  dev_answers_received: { projectName: 'Checkout app', formName: 'Waitlist', answerCount: '3', sinceLast: '28 October 2026', dashboardUrl: 'https://intake.example/app/developers' },
  billing_subscription_started: { planLabel: 'Pro', interval: 'monthly', amount: '$7.99', subscriptionCredits: '1,000', dailyCredits: '10', periodStart: '1 Oct 2026', periodEnd: '1 Nov 2026', dashboardUrl: 'https://intake.example/app' },
  billing_subscription_renewed: { amount: '$7.99', periodStart: '1 Nov 2026', periodEnd: '1 Dec 2026', subscriptionCredits: '1,000', dashboardUrl: 'https://intake.example/app' },
  billing_subscription_canceled: { canceledAt: '5 October 2026', dashboardUrl: 'https://intake.example/app' },
  billing_subscription_ending: { periodEnd: '1 November 2026', dashboardUrl: 'https://intake.example/app' },
  billing_subscription_ended: { dashboardUrl: 'https://intake.example/app' },
  billing_payment_success: { amount: '$7.99', description: 'Intake Pro subscription', timestamp: '5 October 2026', referenceId: 'txn_abc123', dashboardUrl: 'https://intake.example/app' },
  billing_payment_failed: { description: 'Intake Pro subscription', timestamp: '5 October 2026', dashboardUrl: 'https://intake.example/app' },
  billing_credit_pack_purchased: { packLabel: 'Standard', credits: '500', amount: '$5.99', timestamp: '5 October 2026', dashboardUrl: 'https://intake.example/app' },
  billing_renewal_reminder: { renewalDate: '1 November 2026', amount: '$7.99', planLabel: 'Pro', dashboardUrl: 'https://intake.example/app' },
  admin_message: {
    adminSubject: 'A small change to your account',
    adminBody: 'Hi Ada,\n\nWe tidied the dashboard this week, so recent forms sit at the top.',
    adminButtonLabel: 'Open the dashboard',
    dashboardUrl: 'https://intake.example/app',
    userName: 'Ada',
  },
};

test('every email type in the catalogue has a template, and vice versa', () => {
  assert.equal(EMAIL_TEMPLATES.length, Object.keys(VARIABLES).length);
  for (const [type] of Object.entries(VARIABLES)) {
    assert.equal(templateFor(type).id, type);
  }
  for (const template of EMAIL_TEMPLATES) {
    assert.ok(VARIABLES[template.id], `${template.id} is missing from the test catalogue`);
    assert.match(template.alias, /^[a-z0-9-]{1,100}$/, `${template.id} alias must be a Calder-safe alias`);
  }
});

const RENDER = { visuals: { assetBaseUrl: 'https://intake.example' }, unsubscribeUrl: 'https://intake.example/unsubscribe?token=t' };
const render = (type, extra = {}, options) => renderEmail(type, { ...APP, ...VARIABLES[type], ...extra }, options);

test('every template renders a document and plaintext, shows the mark, and links only to Intake', () => {
  for (const type of Object.keys(VARIABLES)) {
    const rendered = render(type, {}, { visuals: RENDER.visuals });
    assert.ok(rendered.subject.length > 0 && rendered.subject.length <= 120, `${type} subject length`);
    assert.match(rendered.html, /^<!doctype html>/i, `${type} html must be a document`);
    assert.ok(rendered.html.length > 400, `${type} html looks empty`);
    assert.ok(rendered.text.length > 80, `${type} plaintext looks empty`);
    assert.ok(!rendered.text.includes('<'), `${type} plaintext must not contain markup`);
    assert.match(rendered.html, /src="https:\/\/intake\.example\/brand\/intake-mark\.png"/, `${type} must show the Intake mark`);
    assert.match(rendered.html, /alt="Intake"/, `${type} mark needs alt text for clients that block images`);
    for (const part of [rendered.html, rendered.text]) assert.doesNotMatch(part, /x\.com|twitter\.com/, `${type} must not link to a social account`);
    for (const [, href] of rendered.html.matchAll(/href="([^"]+)"/g)) {
      assert.ok(['intake.example', 'intake.calder.click'].includes(new URL(href).hostname), `${type} links must point at Intake, not ${href}`);
    }
  }
});

test('account mail carries support contact and the disclaimer; list mail explains itself and can be left', () => {
  for (const type of Object.keys(VARIABLES)) {
    const rendered = render(type, {}, RENDER);
    if (templateFor(type).channel === 'list') {
      assert.match(rendered.html, /joined the Intake wait-list/, `${type} says why the reader is on the list`);
      assert.match(rendered.html, /href="https:\/\/intake\.example\/unsubscribe\?token=t"/, `${type} carries a working unsubscribe link`);
      assert.match(rendered.text, /Unsubscribe: https:\/\/intake\.example\/unsubscribe\?token=t/, `${type} plaintext carries it too`);
      assert.doesNotMatch(rendered.html, /required to keep your account secure/, `${type} is not an account notice`);
    } else {
      assert.match(rendered.html, /support@intake\.calder\.click/, `${type} footer names the support address`);
      assert.match(rendered.text, /support@intake\.calder\.click/, `${type} plaintext footer names the support address`);
      assert.match(rendered.html, /required to keep your account secure/, `${type} keeps the transactional disclaimer`);
      assert.doesNotMatch(rendered.html, /unsubscribe/i, `${type} is not a subscription`);
    }
  }
  assert.deepEqual(['waitlist_welcome', 'launch_announcement', 'launch_note'].map(type => templateFor(type).channel), ['list', 'list', 'list']);
});

test('an operator-composed note is escaped, greeted once, and button-less when no link was given', () => {
  const withButton = renderEmail('admin_message', {
    ...APP, adminSubject: 'A small change', adminBody: 'Hi {{name}} & friends,\n\nLine one.\nLine two.',
    adminButtonLabel: 'Open Intake', dashboardUrl: 'https://intake.example/app', userName: 'Ada',
  });
  assert.match(withButton.html, /&amp; friends/);
  assert.match(withButton.html, /Line one\.<br \/>Line two\./);
  assert.match(withButton.html, /href="https:\/\/intake\.example\/app"/);
  assert.match(withButton.text, /Open Intake: https:\/\/intake\.example\/app/);
  assert.equal(withButton.text.match(/Hi Ada/g)?.length ?? 0, 0, 'the template adds no greeting of its own');

  const plain = renderEmail('admin_message', { ...APP, adminSubject: 'A small change', adminBody: 'Just two sentences, no button at all.', dashboardUrl: '' });
  assert.doesNotMatch(plain.html, /<a href=/, 'no link was given, so no button is rendered');
  assert.doesNotMatch(plain.text, /Open Intake:/);
});

test('the call to action survives in plaintext: reset link, code, security link, credit allowance', () => {
  const cases = [
    ['password_reset', /intake\.example\/reset\?token=abc/],
    ['otp', /482913/],
    ['security_new_sign_in', /intake\.example\/account\/security/],
    ['welcome', /20 credits every day/],
  ];
  for (const [type, pattern] of cases) {
    const rendered = render(type);
    assert.match(rendered.html, pattern, `${type} html`);
    assert.match(rendered.text, pattern, `${type} plaintext`);
  }
  assert.match(render('launch_announcement').html, /href="https:\/\/intake\.example"/, 'the team letter links to the site it was sent from');
});

test('user-supplied text is escaped, so a name cannot inject markup', () => {
  // Rendered without dailyCredits on purpose, which exercises the allowance fallback.
  const rendered = renderEmail('welcome', { ...APP, userName: '<script>alert(1)</script> & "quoted" \'single\'', dashboardUrl: APP.dashboardUrl });
  assert.ok(!rendered.html.includes('<script>'), 'no live script tag may reach an inbox');
  assert.ok(rendered.html.includes('&lt;script&gt;'), 'the name still appears, escaped');
  assert.ok(rendered.html.includes('&#39;') || rendered.html.includes('&quot;'));
  assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(escapeHtml('plain'), 'plain');
});

test('the launch letters do not promise a plan, a price or a capability the product lacks', () => {
  for (const type of ['launch_announcement', 'launch_note']) {
    const rendered = render(type);
    const blob = `${rendered.html} ${rendered.text}`.toLowerCase();
    for (const claim of ['microsoft forms', 'unlimited', 'free forever', 'guaranteed', 'instant results', 'no coding']) {
      assert.ok(!blob.includes(claim), `${type} must not claim "${claim}"`);
    }
  }
});

test('the logger never emits a secret, an OTP or a whole recipient address', () => {
  const lines = [];
  const log = createEmailLogger(line => lines.push(line));
  log('email.otp.started', {
    otp: '482913', code: '482913', apiKey: 'calder_sk_live_supersecret', authorization: 'Bearer calder_sk_live_x',
    recipient: 'ada.lovelace@example.com', to: 'ada.lovelace@example.com', userId: 'user-1', purpose: 'verify_email',
  });

  const raw = lines.join('\n');
  assert.ok(raw.length > 0, 'the logger must actually write something');
  for (const secret of ['482913', 'calder_sk_live_supersecret', 'calder_sk_live_x']) {
    assert.ok(!raw.includes(secret), `${secret} must never be logged`);
  }
  assert.ok(!raw.includes('ada.lovelace@'), 'addresses are masked, not printed');
  assert.match(raw, /a\*\*[\s\S]*@example\.com|\[redacted\]/, 'the masked address keeps its domain for debugging');
  assert.match(raw, /user-1/);
});

test('log fields are sanitised even when a caller passes something hostile', () => {
  const safe = sanitizeEmailLogFields({
    token: 'reset-token-value', secret: 'whsec_value', password: 'hunter2', apiKey: 'calder_sk_x', api_key: 'y',
    otp: '123456', code: '123456', credential: 'c', cookie: 'k', note: 'line one\nline two\u0000end', count: 3, nothing: undefined,
  });
  for (const value of Object.values(safe)) {
    const text = String(value);
    assert.ok(!text.includes('\n') && !text.includes(' '), 'control characters are stripped from log lines');
  }
  assert.equal(safe.token, '[redacted]');
  assert.equal(safe.count, 3);
  assert.equal('nothing' in safe, false);
});

test('maskEmail keeps an address recognisable to an operator and useless to a scraper', () => {
  assert.equal(maskEmail('ada@example.com'), 'a**@example.com');
  assert.equal(maskEmail('a@example.com'), 'a*@example.com');
  assert.equal(maskEmail('not-an-email'), '***');
});
