import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildInitialBatch, buildRoutingBatch, countQuestions, hasDeferredRouting, planGoogleForm } from '../src/modules/forms/providers/google/plan.ts';
import { parseFormSpecification } from '../src/modules/forms/validation.ts';
import { answerCombinations, expectedVisibleTitles, simulateRespondent } from './helpers/google-forms-fake.mjs';
import { createGoogleForm, createWorld, form, shortText, when, yesNo } from './helpers/forms-harness.mjs';

function parse(input) {
  const parsed = parseFormSpecification(input);
  assert.equal(parsed.ok, true, `fixture should be a valid specification: ${JSON.stringify(parsed.issues ?? [])}`);
  return parsed.specification;
}

function planOf(input) {
  const planned = planGoogleForm(parse(input));
  assert.equal(planned.ok, true, 'expected Google to accept this form');
  return planned.plan;
}

function planIssues(input) {
  const planned = planGoogleForm(parse(input));
  assert.equal(planned.ok, false, 'expected Google to be unable to express this form');
  return planned.issues;
}

async function build(input) {
  const world = createWorld();
  await world.connect('user-a');
  await createGoogleForm(world, input);
  return world.fake.lastForm();
}

const createdItems = plan => buildInitialBatch(plan).requests.filter(request => request.createItem);
const MIDDLE = 'a conditional group in the middle of the form (Yes goes in, No skips to the rest)';
const END = 'a conditional group at the end of the form (No submits)';
const LAYOUTS = {
  [MIDDLE]: form([
    shortText('name', { required: true }),
    yesNo(),
    shortText('nights', { title: 'How many nights?', ...when('need', 'Yes') }),
    shortText('budget', { title: 'Budget?', ...when('need', 'Yes') }),
    shortText('contact', { title: 'Contact number' }),
  ]),
  [END]: form([shortText('name'), yesNo(), shortText('nights', { title: 'How many nights?', ...when('need', 'Yes') })]),
  'a dropdown with three answers where only one shows the group': form([
    { id: 'attending', type: 'dropdown', title: 'Attending?', options: ['Yes', 'No', 'Maybe'], required: true },
    shortText('guest', { title: 'Guest name', ...when('attending', 'Yes') }),
    shortText('diet', { title: 'Dietary needs' }),
  ]),
  'two independent conditional groups': form([
    yesNo({ id: 'first', title: 'First?' }),
    shortText('a', { title: 'A', ...when('first', 'Yes') }),
    shortText('between', { title: 'Between' }),
    yesNo({ id: 'second', title: 'Second?' }),
    shortText('b', { title: 'B', ...when('second', 'Yes') }),
    shortText('end', { title: 'End' }),
  ]),
  'questions that share a page with the controlling question': form([
    yesNo(),
    shortText('always', { title: 'Always on that page' }),
    shortText('extra', { title: 'Extra', ...when('need', 'Yes') }),
    shortText('after', { title: 'After' }),
  ]),
  'a trigger answer that is not the first option': form([
    { id: 'kind', type: 'multiple_choice', title: 'Kind?', options: ['Other', 'Student', 'Staff'], required: true },
    shortText('id', { title: 'Student id', ...when('kind', 'Student') }),
    shortText('done', { title: 'Done' }),
  ]),
  'the controlling question is the very first question': form([yesNo(), shortText('a', { title: 'A', ...when('need', 'Yes') }), shortText('b', { title: 'B' })]),
  'no conditions at all': form([shortText('a', { title: 'A' }), yesNo({ id: 'b', title: 'B' }), { id: 'c', type: 'checkboxes', title: 'C', options: ['x', 'y'] }]),
};

test('every layout Google builds is structurally sound and behaves like the specification for every combination of answers', async () => {
  for (const [name, input] of Object.entries(LAYOUTS)) {
    const specification = parse(input);
    const kinds = createdItems(planOf(input)).map(request => (request.createItem.item.pageBreakItem ? 'break' : 'question'));
    assert.equal(kinds[0], 'question', `${name}: the first batch starts with a question`);
    assert.equal(kinds.at(-1), 'question', `${name}: the first batch ends with a question`);
    assert.equal(kinds.join(',').includes('break,break'), false, `${name}: no empty section`);
    const indexes = createdItems(planOf(input)).map(request => request.createItem.location.index);
    assert.deepEqual(indexes, indexes.map((_, position) => position), `${name}: positions start at 0 and are consecutive`);

    const { items } = await build(input);
    assert.equal(items[0].pageBreakItem, undefined, `${name}: the first item is a question`);
    assert.equal(new Set(items.map(item => item.itemId)).size, items.length, `${name}: item ids are unique`);
    assert.deepEqual(items.filter(item => item.questionItem).map(item => item.title), specification.questions.map(question => question.title), `${name}: same questions, same order, none duplicated`);
    const headers = new Set(items.filter(item => item.pageBreakItem).map(item => item.itemId));
    for (const item of items) {
      const choice = item.questionItem?.question?.choiceQuestion;
      for (const option of choice?.options ?? []) {
        if (option.goToSectionId) assert.ok(headers.has(option.goToSectionId), `${name}: routes only to sections that exist`);
        if (option.goToSectionId || option.goToAction) assert.notEqual(choice.type, 'CHECKBOX', `${name}: checkboxes never route`);
      }
    }
    const combinations = answerCombinations(specification);
    assert.ok(combinations.length >= 1, name);
    for (const answers of combinations) {
      assert.deepEqual(simulateRespondent(items, answers), expectedVisibleTitles(specification, answers), `${name}: answers ${JSON.stringify(answers)}`);
    }
  }
});

test('index 0 survives JSON serialization of the first batch', () => {
  assert.match(JSON.stringify(buildInitialBatch(planOf(LAYOUTS['two independent conditional groups'])).requests[0]), /"location":\{"index":0\}/);
});

test('a group at the end of the form routes with actions only, in a single batch', () => {
  const plan = planOf(LAYOUTS[END]);
  assert.equal(hasDeferredRouting(plan), false);
  const options = buildInitialBatch(plan).requests.map(request => request.createItem?.item.questionItem?.question.choiceQuestion?.options).find(Boolean);
  assert.deepEqual(options, [{ value: 'Yes', goToAction: 'NEXT_SECTION' }, { value: 'No', goToAction: 'SUBMIT_FORM' }]);
});

test('a group in the middle builds the whole structure first, then swaps in the routed question', () => {
  const plan = planOf(LAYOUTS[MIDDLE]);
  assert.equal(hasDeferredRouting(plan), true);
  // Batch 1 must not route: the section the question names does not exist until it is applied.
  const first = buildInitialBatch(plan);
  const created = createdItems(plan).map(request => request.createItem.item);
  assert.equal(created.length, plan.items.length);
  assert.equal(JSON.stringify(first.requests).includes('goTo'), false, 'nothing routes before the sections exist');
  assert.deepEqual(created.find(item => item.title === 'Do you need accommodation?').questionItem.question.choiceQuestion.options, [{ value: 'Yes' }, { value: 'No' }]);

  // Batch 2 creates the routed copy at the same index (pushing the plain one down), then deletes the plain one.
  const second = buildRoutingBatch(plan, new Map([['section_1', 'aaaa1111'], ['section_2', 'bbbb2222']]));
  assert.equal(second.length, 2);
  assert.equal(second[0].createItem.location.index, 1);
  assert.deepEqual(second[0].createItem.item.questionItem.question.choiceQuestion.options, [
    { value: 'Yes', goToAction: 'NEXT_SECTION' },
    { value: 'No', goToSectionId: 'bbbb2222' },
  ]);
  assert.deepEqual(second[1], { deleteItem: { location: { index: 2 } } });
});

test('question types map to the Google question kinds that behave the same', async () => {
  const googleForm = await build(form([
    { id: 'a', type: 'short_text', title: 'Short', required: true, description: 'Help text' },
    { id: 'b', type: 'long_text', title: 'Long' },
    { id: 'c', type: 'email', title: 'Email' },
    { id: 'd', type: 'multiple_choice', title: 'Radio', options: ['x', 'y'] },
    { id: 'e', type: 'dropdown', title: 'Drop', options: ['x', 'y'] },
    { id: 'f', type: 'checkboxes', title: 'Boxes', options: ['x', 'y'], required: true },
  ], { description: 'About this form' }));
  const [short, long, email, radio, drop, boxes] = googleForm.items.map(item => item.questionItem.question);
  assert.deepEqual(short.textQuestion, { paragraph: false });
  assert.equal(short.required, true);
  assert.equal(googleForm.items[0].description, 'Help text');
  assert.deepEqual(long.textQuestion, { paragraph: true });
  assert.equal(long.required, undefined, 'optional questions send no required flag');
  assert.deepEqual(email.textQuestion, { paragraph: false });
  assert.deepEqual([radio, drop, boxes].map(question => question.choiceQuestion.type), ['RADIO', 'DROP_DOWN', 'CHECKBOX']);
  assert.deepEqual(boxes.choiceQuestion.options, [{ value: 'x' }, { value: 'y' }]);
  assert.deepEqual([googleForm.info.title, googleForm.info.description], ['Registration', 'About this form']);
});

test('email questions are created as short answer and the loss of validation is reported', () => {
  const plan = planOf(form([{ id: 'mail', type: 'email', title: 'Your email' }]));
  assert.deepEqual(plan.warnings.map(warning => [warning.code, warning.questionId]), [['email_validation_unavailable', 'mail']]);
  assert.match(plan.warnings[0].message, /Google Forms API cannot turn on email validation/);
});

test('the description is set with an update mask, and only when there is one', () => {
  assert.deepEqual(buildInitialBatch(planOf(form([shortText('a')], { description: 'Hello' }))).requests[0], { updateFormInfo: { info: { description: 'Hello' }, updateMask: 'description' } });
  const without = planOf(form([shortText('a')]));
  assert.equal(buildInitialBatch(without).requests.some(request => request.updateFormInfo), false);
  assert.equal(countQuestions(without), 1);
});

test('planning is pure: same result every time, and the specification is not touched', () => {
  const specification = parse(LAYOUTS[MIDDLE]);
  assert.deepEqual(planGoogleForm(specification), planGoogleForm(specification));
  assert.equal(Object.isFrozen(specification), true, 'planning ran on a frozen specification without throwing');
});

test('layouts Google routing cannot express are refused with a plain explanation, not built differently', () => {
  const cases = [
    ['nested condition', form([yesNo(), { id: 'kind', type: 'multiple_choice', title: 'Kind?', options: ['A', 'B'], ...when('need', 'Yes') }, shortText('detail', when('kind', 'A'))]), 'google_nested_condition', 'questions[2].visibility'],
    ['both branches', form([yesNo(), shortText('a', when('need', 'Yes')), shortText('b', when('need', 'No'))]), 'google_condition_placement', 'questions[2].visibility', /same condition|directly before/],
    ['separated group', form([yesNo(), shortText('a', when('need', 'Yes')), shortText('middle'), shortText('b', when('need', 'Yes'))]), 'google_condition_placement', 'questions[3].visibility'],
    ['optional source', form([yesNo({ required: false }), shortText('a', when('need', 'Yes'))]), 'google_condition_source_not_required', 'questions[0].required', /"required": true/],
  ];
  for (const [name, input, code, path, hint] of cases) {
    const issues = planIssues(input);
    const issue = issues.find(entry => entry.code === code && entry.path === path);
    assert.ok(issue, `${name}: ${code} at ${path}`);
    if (hint) assert.match(issue.hint, hint, name);
    for (const each of issues) {
      assert.ok(each.message.length > 40, `${name}: ${each.message}`);
      assert.ok(each.hint && each.hint.length > 10, `${name}: has a hint`);
      assert.match(each.path, /^questions\[\d+\]\./, name);
    }
  }
});

test('planning requires a validated specification and does not guess', () => {
  assert.throws(() => planGoogleForm({ title: 'T', questions: [{ id: 'a', type: 'short_text', title: 'A', required: false, visibility: { when: { question: 'ghost', equals: 'x' } } }] }), /validated specification/);
});
