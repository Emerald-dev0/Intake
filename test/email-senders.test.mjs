// Calder resolves a bare `from` address to a sender identity and, when there is none, sends the
// message unattributed instead of refusing it. This check exists to catch that silent failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configuredSenders, senderGaps } from '../src/modules/email/senders.ts';

const config = {
  fromEmail: 'hello@intake.calder.click',
  fromName: 'The Intake Team',
  announcementFromEmail: 'hello@intake.calder.click',
  announcementFromName: 'The Intake Team',
  welcomeFromEmail: 'daniel@intake.calder.click',
  welcomeFromName: 'Daniel from Intake',
};
const hello = { email: 'hello@intake.calder.click', displayName: 'The Intake Team', status: 'verified' };
const daniel = { email: 'daniel@intake.calder.click', displayName: 'Daniel from Intake', status: 'verified' };
const gapsFor = (registered, overrides = {}) => senderGaps(configuredSenders({ ...config, ...overrides }), registered);

test('matching, unnamed, case-different and Gmail-connected senders report nothing', () => {
  for (const [registered, label] of [
    [[hello, daniel], 'all registered and named correctly'],
    [[{ ...hello, displayName: null }, { ...daniel, displayName: null }], 'no display name is not a mismatch'],
    [[{ ...hello, email: ' HELLO@Intake.Calder.Click ' }, { ...daniel, email: 'Daniel@Intake.calder.click' }], 'case and whitespace are ignored'],
    [[{ ...hello, status: 'connected' }, { ...daniel, status: 'connected' }], 'a connected Gmail sender is usable'],
  ]) assert.deepEqual(gapsFor(registered), [], label);
});

test('a missing, unverified or misnamed sender is reported as its own kind of gap', () => {
  const [missing] = gapsFor([daniel]);
  assert.deepEqual({ kind: missing.kind, role: missing.role, email: missing.email }, { kind: 'unregistered', role: 'system', email: 'hello@intake.calder.click' });

  const pending = gapsFor([{ ...hello, status: 'pending' }, daniel]);
  assert.equal(pending.length, 1);
  assert.deepEqual({ kind: pending[0].kind, status: pending[0].status }, { kind: 'not-ready', status: 'pending' });

  const misnamed = gapsFor([hello, { ...daniel, displayName: 'Daniel from Calder' }]);
  assert.equal(misnamed.length, 1);
  assert.deepEqual(
    { kind: misnamed[0].kind, providerName: misnamed[0].providerName, configuredName: misnamed[0].configuredName },
    { kind: 'name-differs', providerName: 'Daniel from Calder', configuredName: 'Daniel from Intake' },
  );
  assert.equal(gapsFor([daniel]).length, 1, 'one unregistered address is one gap');
});

test('team falling back to the system address is one sender, not two reports', () => {
  const gaps = gapsFor([daniel], { announcementFromEmail: '' });
  assert.equal(gaps.filter(gap => gap.email === 'hello@intake.calder.click').length, 1);
});
