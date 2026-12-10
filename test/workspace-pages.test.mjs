import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// An empty result and a failed request are different claims and must not share a component.
const dom = new JSDOM('<div id="root"></div>', { url: 'https://intake.test/app', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { PageHeader, Section, EmptyState, ErrorState, Skeleton, Disclosure } = await import('../src/web/app/components/PagePrimitives.tsx');
after(() => dom.window.close());

function Sample() {
  const h = React.createElement;
  return h('div', null,
    h(PageHeader, { kicker: 'LIBRARY', title: 'Your forms', description: 'Everything you made.', actions: h('a', { className: 'btn', href: '/app/forms' }, 'New form →') }),
    h(Section, { id: 'plan', eyebrow: 'CURRENT PLAN', title: 'Free', description: 'What this account can use.', actions: h('button', { type: 'button', className: 'btn' }, 'Compare') }, h('p', null, 'Body')),
    h(EmptyState, { title: 'Nothing here yet', detail: 'Make one and it will appear.' }),
    h(ErrorState, { title: 'Could not load', detail: 'The records are unreachable.', onRetry: () => {} }),
    h(Skeleton, { label: 'Loading your library', variant: 'card' }),
    h(Disclosure, { summary: 'How credits work', detail: 'Charging and resets' }, h('p', null, 'Inert explanation.')));
}

test('the shared primitives are one heading, one section, one empty state and one error state', async t => {
  const root = createRoot(document.getElementById('root'));
  t.after(async () => { await act(async () => root.unmount()); document.getElementById('root').innerHTML = ''; });
  await act(async () => root.render(React.createElement(Sample)));

  const heading = document.querySelector('.ui-head');
  assert.equal(heading.querySelector('.ui-kicker').textContent, 'LIBRARY');
  assert.equal(heading.querySelector('h1').textContent, 'Your forms');
  assert.ok(heading.querySelector('.ui-head__actions a'), 'the page action sits in the heading row');

  const section = document.querySelector('.ui-section');
  assert.equal(section.querySelector('.ui-section__eyebrow').textContent, 'CURRENT PLAN');
  assert.equal(section.querySelector('h2').id, 'plan-title', 'the heading is addressable, so aria-labelledby works');
  assert.equal(section.getAttribute('aria-labelledby'), 'plan-title');
  assert.ok(section.querySelector('.ui-section__actions button'));

  assert.equal(document.querySelector('.ui-empty')?.getAttribute('role'), null, 'an empty state is not an alert');
  assert.equal(document.querySelector('.ui-error')?.getAttribute('role'), 'alert', 'an error is');
  assert.match(document.querySelector('.ui-error').textContent, /Could not load/);

  const skeleton = document.querySelector('.ui-skeleton');
  assert.equal(skeleton.getAttribute('role'), 'status');
  assert.equal(skeleton.getAttribute('aria-label'), 'Loading your library', 'one labelled announcement, not one per bar');

  const disclosure = document.querySelector('.ui-disclosure');
  assert.equal(disclosure.tagName, 'DETAILS');
  assert.equal(disclosure.open, false, 'collapsed by default');
  assert.match(disclosure.querySelector('summary').textContent, /How credits work.*Charging and resets/s);
  assert.match(disclosure.textContent, /Inert explanation/);
});
