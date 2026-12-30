import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withPage, describe, draft, ready, created, json, failure, SPEC, ID, act, dom } from './support/forms-page-harness.mjs';

const PATCH_URL = `/api/forms/draft/${ID}`;

async function typeInput(element, value) {
  assert.ok(element, 'expected input');
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}

async function wait(page, predicate, message) {
  for (let attempt = 0; attempt < 300 && !predicate(); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  assert.ok(predicate(), `${message}\n--- page ---\n${page.text()}`);
}

const patches = page => page.calls.filter(call => call.method === 'PATCH' && call.url === PATCH_URL);
const patchBody = page => JSON.parse(patches(page).at(-1).init.body);

/** A PATCH endpoint that behaves like the real one: version checks in, version + 1 out. */
function patchEndpoint(state = { version: 1 }) {
  return init => {
    const body = JSON.parse(init.body);
    assert.equal(body.version, state.version, 'save sends the current draft version');
    state.version += 1;
    return json({ requestId: 'req_patch1', draft: draft(body.specification, { version: state.version }) });
  };
}

async function openEditor(page) {
  await describe(page);
  await page.click(page.button('Edit questions'));
  await page.until(() => page.$('#form-title'), 'manual editor is shown');
}

test('typing the form title shows at once, saves once after a pause, and stays in the editor', () => {
  const state = { version: 1 };
  return withPage({ handlers: {
    'POST /api/forms/interpret': () => ready(),
    [`PATCH ${PATCH_URL}`]: patchEndpoint(state),
  } }, async page => {
    await openEditor(page);
    for (const value of ['Final Year Project Registration!', 'Final Year Project Registration 2027']) {
      await typeInput(page.$('#form-title'), value);
      assert.equal(page.$('#form-title').value, value, 'typed text appears before any save returns');
    }
    assert.equal(patches(page).length, 0, 'no save per keystroke');
    assert.match(page.text(), /Unsaved changes/);
    await wait(page, () => page.text().includes('All changes saved'), 'debounced save completes');
    assert.equal(patches(page).length, 1, 'one save for the burst of typing');
    assert.equal(patchBody(page).specification.title, 'Final Year Project Registration 2027');
    assert.ok(page.$('#form-title'), 'still in the editor after saving');
    assert.equal(page.$('#form-title').value, 'Final Year Project Registration 2027');
    assert.ok(page.button('Create form →'), 'create is still offered from the editor');
  });
});

test('editing a question title saves and keeps the question open for more typing', () => {
  const state = { version: 1 };
  return withPage({ handlers: {
    'POST /api/forms/interpret': () => ready(),
    [`PATCH ${PATCH_URL}`]: patchEndpoint(state),
  } }, async page => {
    await openEditor(page);
    await page.click(page.$$('.question-preview')[0]);
    const title = page.$('#question-title-full_name');
    assert.ok(title, 'question editor opens');
    await typeInput(title, 'Your full name');
    assert.equal(page.$('#question-title-full_name').value, 'Your full name');
    await wait(page, () => page.text().includes('All changes saved'), 'question edit saves');
    assert.equal(patchBody(page).specification.questions[0].title, 'Your full name');
    assert.ok(page.$('#question-title-full_name'), 'question stays open after saving');
    assert.equal(page.$('#question-title-full_name').value, 'Your full name');
  });
});

test('typing while a save is in flight is kept and saved next, not dropped', async () => {
  const state = { version: 1 };
  const resolvers = [];
  const bodies = [];
  return withPage({ handlers: {
    'POST /api/forms/interpret': () => ready(),
    [`PATCH ${PATCH_URL}`]: init => new Promise(resolve => {
      bodies.push(JSON.parse(init.body));
      resolvers.push(() => {
        state.version += 1;
        resolve(json({ requestId: 'req_patch1', draft: draft(bodies.at(-1).specification, { version: state.version }) }));
      });
    }),
  } }, async page => {
    await openEditor(page);
    await typeInput(page.$('#form-title'), 'Registration draft one');
    await page.click(page.button('Save changes'));
    await wait(page, () => patches(page).length === 1, 'first save starts');
    assert.match(page.text(), /Saving/);
    assert.equal(page.$('#form-title').disabled, false, 'input stays usable while saving');
    await typeInput(page.$('#form-title'), 'Registration draft two');
    assert.equal(page.$('#form-title').value, 'Registration draft two', 'typing during the save shows at once');
    await act(async () => { resolvers[0](); });
    await wait(page, () => patches(page).length === 2, 'the newer edit is saved after the first save');
    assert.equal(bodies[1].specification.title, 'Registration draft two');
    assert.equal(bodies[1].version, 2, 'the second save uses the version the first save returned');
    await act(async () => { resolvers[1](); });
    await wait(page, () => page.text().includes('All changes saved'), 'both saves settle');
    assert.equal(page.$('#form-title').value, 'Registration draft two');
  });
});

test('Create is blocked while a new question has no title, then flushes the save before creating', () => {
  const state = { version: 1 };
  return withPage({ handlers: {
    'POST /api/forms/interpret': () => ready(),
    [`PATCH ${PATCH_URL}`]: patchEndpoint(state),
    'POST /api/forms/confirm': init => {
      const body = JSON.parse(init.body);
      assert.equal(body.version, state.version, 'create uses the version that includes the manual edits');
      return json({ ...created(), draft: draft(SPEC, { version: state.version, status: 'created', result: { ok: true, ...created() } }) }, 201);
    },
  } }, async page => {
    await openEditor(page);
    await page.click(page.button('Add question'));
    await page.click(page.button('Add this question'));
    await page.until(() => page.$('.question-editor'), 'new question opens for editing');
    await page.click(page.button('Create form →'));
    assert.equal(page.posts('/confirm').length, 0, 'nothing is created while the new question is unfinished');
    assert.match(page.text(), /needs a title/i, 'a plain message says what to fix first');
    assert.ok(page.$('#form-title'), 'still in the editor');
    const newTitle = page.$('.question-editor input[type="text"]');
    await typeInput(newTitle, 'Anything else we should know?');
    // Create straight away, before the debounced save would fire.
    await page.click(page.button('Create form →'));
    await wait(page, () => page.text().includes('Form created.'), 'create succeeds after saving the edits');
    assert.equal(patches(page).length, 1, 'the edits were saved first');
    assert.equal(patchBody(page).specification.questions.at(-1).title, 'Anything else we should know?',
      'the new question is in the saved draft that gets created');
    assert.equal(page.posts('/confirm').length, 1);
  });
});

test('a save that does not go through keeps the edits, blocks Create, and can be retried', () => {
  const state = { version: 1 };
  let saveWorks = false;
  const save = patchEndpoint(state);
  return withPage({ handlers: {
    'POST /api/forms/interpret': () => ready(),
    [`PATCH ${PATCH_URL}`]: init => saveWorks
      ? save(init)
      : failure({ error: 'Intake could not save your changes. Nothing was changed. Please try again.', code: 'storage_unavailable', outcome: 'not_created' }, 500),
    'POST /api/forms/confirm': () => json({ ...created(), draft: draft(SPEC, { version: state.version, status: 'created', result: { ok: true, ...created() } }) }, 201),
  } }, async page => {
    await openEditor(page);
    await typeInput(page.$('#form-title'), 'Registration, second try');
    await page.click(page.button('Save changes'));
    await wait(page, () => /could not save/i.test(page.text()), 'the save problem is shown in plain words');
    assert.equal(page.$('#form-title').value, 'Registration, second try', 'the edit is still there');
    await page.click(page.button('Create form →'));
    await wait(page, () => /could not save/i.test(page.text()), 'create explains why it is waiting');
    assert.equal(page.posts('/confirm').length, 0, 'the old draft is not created behind the unsaved edit');
    saveWorks = true;
    await page.click(page.button('Save changes'));
    await wait(page, () => page.text().includes('All changes saved'), 'retry saves the same edit');
    assert.equal(patchBody(page).specification.title, 'Registration, second try');
    await page.click(page.button('Create form →'));
    await wait(page, () => page.text().includes('Form created.'), 'create works once the edit is saved');
  });
});

test('options can be edited and added locally, and an empty option blocks saving until it has text', () => {
  const state = { version: 1 };
  return withPage({ handlers: {
    'POST /api/forms/interpret': () => ready(),
    [`PATCH ${PATCH_URL}`]: patchEndpoint(state),
  } }, async page => {
    await openEditor(page);
    await page.click(page.$$('.question-preview')[3]); // Level, multiple choice
    await page.until(() => page.$$('.option-row input').length === 5, 'options are shown');
    await typeInput(page.$$('.option-row input')[0], '100 level');
    assert.equal(page.$$('.option-row input')[0].value, '100 level');
    await page.click(page.button('Add option'));
    assert.equal(page.$$('.option-row input').length, 6, 'the new option row appears at once');
    await page.click(page.button('Save changes'));
    assert.equal(patches(page).length, 0, 'an empty option is not sent to the server');
    assert.match(page.text(), /every option needs text/i);
    await typeInput(page.$$('.option-row input')[5], '600 level');
    await page.click(page.button('Save changes'));
    await wait(page, () => page.text().includes('All changes saved'), 'options save once complete');
    const level = patchBody(page).specification.questions.find(question => question.id === 'level');
    assert.deepEqual(level.options, ['100 level', '200', '300', '400', '500', '600 level']);
  });
});

test('Back to chat saves first, and will not leave unfinished edits behind', () => {
  const state = { version: 1 };
  return withPage({ handlers: {
    'POST /api/forms/interpret': () => ready(),
    [`PATCH ${PATCH_URL}`]: patchEndpoint(state),
  } }, async page => {
    await openEditor(page);
    await page.click(page.button('Add question'));
    await page.click(page.button('Add this question'));
    await page.until(() => page.$('.question-editor'), 'new question opens');
    await page.click(page.button('Back to chat'));
    assert.ok(page.$('#form-title'), 'unfinished edits keep the editor open');
    assert.match(page.text(), /needs a title/i);
    await typeInput(page.$('.question-editor input[type="text"]'), 'Anything else?');
    await page.click(page.button('Back to chat'));
    await wait(page, () => page.$('#review-title'), 'review returns after saving');
    assert.equal(patches(page).length, 1, 'leaving saved the edits first');
    assert.match(page.text(), /Anything else\?/, 'the review shows the question that was added by hand');
  });
});
