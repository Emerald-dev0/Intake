import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderEmail } from '../src/modules/email/templates.ts';
import { providerLabel } from '../src/modules/providers/registry.ts';

// A real email said "typeform was disconnected from Intake": the notifier carried the raw id and
// nothing capitalised the line. Names now come from the registry and lines always start capitalised.

const VARIABLES = {
  providerName: 'Typeform',
  accountLabel: 'ada@example.com',
  timestamp: '29 October 2026, 12:55 WAT',
  connectionsUrl: 'https://intake.example/app/connections',
};

test('a provider is named the way the product names it, and an unknown one by its own id', () => {
  for (const [id, label] of [['typeform', 'Typeform'], ['google', 'Google Forms'], ['microsoft', 'Microsoft Forms'], ['surveyor', 'surveyor']]) {
    assert.equal(providerLabel(id), label, id);
  }
});

test('a provider notice names the provider with a capital in the subject and heading, whatever case it is handed', () => {
  for (const providerName of ['Typeform', 'typeform']) {
    const rendered = renderEmail('provider_connection_removed', { ...VARIABLES, providerName });
    assert.equal(rendered.subject, 'Typeform was disconnected from Intake', providerName);
    assert.match(rendered.html, /Typeform disconnected/, `${providerName}: the heading names the provider`);
  }
});
