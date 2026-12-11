import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { Suspense, act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { routes } from '../src/web/app/routes.tsx';
import { CREDIT_PACK_CATALOG, PLAN_CATALOG } from '../src/shared/plans.ts';

// `pretendToBeVisual` gives jsdom a requestAnimationFrame, which the reveal and progress effects use.
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const click = node => act(async () => { node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
const UNFINISHED_OR_AI_WORDING = [/not available yet/i, /not implemented/i, /display-only/i, /AI-powered/i, /AI credits/i, /AI-assisted/i, /natural[- ]language/i, /control layer/i];

async function waitFor(selector) {
  for (let attempt = 0; attempt < 200 && !document.querySelector(selector); attempt += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  return document.querySelector(selector);
}

/** Renders a public route and keeps it mounted until the test ends. */
async function renderRoute(t, path, selector) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'not_authenticated' }), { status: 401 });
  const container = document.getElementById('root');
  const root = createRoot(container);
  t.after(async () => { await act(async () => { root.unmount(); }); globalThis.fetch = original; });
  await act(async () => {
    root.render(React.createElement(Suspense, { fallback: 'Loading' }, React.createElement(RouterProvider, { router: createMemoryRouter(routes, { initialEntries: [path] }) })));
  });
  assert.ok(await waitFor(selector), `${path} rendered`);
  return { text: () => container.textContent ?? '' };
}
const renderHome = t => renderRoute(t, '/', '.site-hero');

test('the pricing page sends Pro to a real next step instead of an unfinished checkout', async t => {
  const page = await renderRoute(t, '/pricing', '.pricing-plan-action');
  const actions = [...document.querySelectorAll('.pricing-plan-action')];
  assert.equal(actions.length, 1, 'the free plan has exactly one action');
  assert.equal(actions[0].getAttribute('href'), '/auth/sign-up');
  assert.equal(document.getElementById('payment-status'), null, 'the old payment notice is gone');

  const proCard = document.querySelector('.pricing-plan-card.is-pro');
  assert.equal(proCard.querySelector('form'), null, 'Pro has no sign-up form while it is not on sale');
  assert.equal(proCard.querySelector('a.button, a.btn'), null, 'Pro never links to a checkout that does not exist');
  // During the free launch "coming soon" is allowed here, but no billing-status or AI-marker wording.
  for (const phrase of [...UNFINISHED_OR_AI_WORDING, /does not take payments/i, /not on this page/i]) assert.doesNotMatch(page.text(), phrase);

  const annual = [...document.querySelectorAll('.pricing-cadence button')].find(button => /Annual/.test(button.textContent));
  await click(annual);
  assert.match(document.querySelector('.pricing-plan-card.is-pro .pricing-amount').textContent, /\$69\.00/);
});

test('the homepage names only live providers, carries no unfinished wording and no personal name', async t => {
  const home = await renderHome(t);
  const tiles = [...document.querySelectorAll('.site-tile [role="img"]')].map(node => node.getAttribute('aria-label'));
  for (const provider of ['Google Forms', 'Typeform']) assert.ok(tiles.includes(provider), `the hero shows ${provider}`);
  for (const planned of [/SurveyMonkey/i, /Jira/i, /n8n/i]) assert.doesNotMatch(home.text(), planned, 'a planned provider is never shown as live');
  for (const phrase of UNFINISHED_OR_AI_WORDING) assert.doesNotMatch(home.text(), phrase);
  assert.doesNotMatch(home.text(), /Oluwadare|Back to top/);
  assert.equal(document.querySelectorAll('h1').length, 1, 'one headline per page');
});

test('the FAQ opens one answer at a time and every answer is tied to its question', async t => {
  await renderHome(t);
  const questions = [...document.querySelectorAll('#faq .site-faq__q')];
  assert.equal(questions.length, 7);
  assert.deepEqual(questions.map(q => q.getAttribute('aria-expanded')), ['true', 'false', 'false', 'false', 'false', 'false', 'false']);
  await click(questions[3]);
  assert.deepEqual(questions.map(q => q.getAttribute('aria-expanded')), ['false', 'false', 'false', 'true', 'false', 'false', 'false']);
  const answer = document.getElementById(questions[3].getAttribute('aria-controls'));
  assert.equal(answer?.getAttribute('aria-labelledby'), questions[3].id);
  await click(questions[3]);
  assert.equal(document.querySelectorAll('#faq [role="region"]').length, 0, 'clicking an open question closes it');
});

test('home pricing shows the catalogue prices, sells only Free as live, and starts Free at sign-up', async t => {
  await renderHome(t);
  const plans = [...document.querySelectorAll('#pricing .site-plan')];
  assert.deepEqual(plans.map(plan => plan.querySelector('h3').textContent), ['Free', 'Pro', 'Credit packs']);
  assert.deepEqual(plans.map(plan => plan.querySelector('.site-plan__pill').textContent), ['Available now', 'Coming soon', 'Coming soon']);
  const money = cents => `$${(cents / 100).toFixed(2).replace(/\.00$/, '')}`;
  assert.equal(plans[1].querySelector('.site-plan__amount').textContent, money(PLAN_CATALOG.pro.prices.month));
  assert.match(plans[1].textContent, new RegExp(`${PLAN_CATALOG.pro.monthlyCredits.toLocaleString('en-US')} extra credits`));
  assert.equal(plans[2].querySelector('.site-plan__amount').textContent, `from ${money(Math.min(...CREDIT_PACK_CATALOG.map(pack => pack.priceCents)))}`);
  assert.match(plans[2].textContent, /100, 500 or 1,500 credits/);
  assert.deepEqual(plans.map(plan => plan.querySelector('a').getAttribute('href')), ['/auth/sign-up', '/pricing', '/pricing']);
});

test('How it works has three steps, its links land on it, and the product shots are hidden from screen readers', async t => {
  await renderHome(t);
  const section = document.getElementById('how-it-works');
  assert.ok(section, 'the header and hero links have a target');
  assert.deepEqual([...section.querySelectorAll('.hw-step h3')].map(node => node.textContent), ['Describe it', 'Check every question', 'It lands in your account']);
  for (const tile of section.querySelectorAll('.hw-tile')) assert.equal(tile.getAttribute('aria-hidden'), 'true');
  assert.equal(section.querySelector('.hw-iphone__frame')?.getAttribute('src'), '/devices/iphone-frame.webp');
});

test('Features lists the real features, marks Pro ones, and never shows Intake MCP as live', async t => {
  await renderHome(t);
  const cards = [...document.querySelectorAll('#features .ft-card')];
  const titles = cards.map(card => card.querySelector('h3').firstChild.textContent);
  assert.deepEqual(titles, ['Edit forms in place', 'Branching', 'Response summaries', 'Answers in Google Sheets', 'One library', 'Intake MCP', 'Only the access it needs']);
  const tag = title => cards[titles.indexOf(title)].querySelector('.ft-tag')?.textContent;
  assert.equal(tag('Response summaries'), 'Pro');
  assert.equal(tag('Answers in Google Sheets'), 'Pro');
  assert.match(tag('Intake MCP'), /Coming soon/);
  for (const card of cards) assert.equal(card.firstElementChild.getAttribute('aria-hidden'), 'true', 'product screens are decoration');
});
