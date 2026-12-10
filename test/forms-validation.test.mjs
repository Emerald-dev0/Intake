import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FormEngineError } from '../src/modules/forms/errors.ts';
import { QUESTION_TYPES, SPEC_LIMITS } from '../src/modules/forms/specification.ts';
import { ensureValidatedSpecification, isValidatedSpecification, parseFormSpecification } from '../src/modules/forms/validation.ts';
import { EXAMPLE_SPECIFICATION } from '../src/shared/forms.ts';

const text = (id = 'name', extra = {}) => ({ id, type: 'short_text', title: `Question ${id}`, ...extra });
const spec = (questions, extra = {}) => ({ title: 'Registration', questions, ...extra });
const choice = { id: 'need', type: 'multiple_choice', title: 'Need?', options: ['Yes', 'No'] };
const when = (equals, question = 'need') => ({ visibility: { when: { question, equals } } });
const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));

function issuesOf(input) {
  const result = parseFormSpecification(input);
  assert.equal(result.ok, false, `expected the specification to be rejected: ${JSON.stringify(input)?.slice(0, 200)}`);
  return result.issues;
}

function assertIssue(issues, code, path) {
  const found = issues.find(issue => issue.code === code && (path === undefined || issue.path === path));
  assert.ok(found, `expected ${code}${path ? ` at ${path}` : ''}, got ${JSON.stringify(issues.map(i => [i.code, i.path]))}`);
  return found;
}

test('valid specifications are accepted and normalized', () => {
  const result = parseFormSpecification({ title: '  Contact  us ', description: ' Say hello. ', questions: [{ id: 'name', type: 'short_text', title: 'Full name', required: true }] });
  assert.equal(result.ok, true);
  assert.deepEqual(result.specification, { title: 'Contact us', description: 'Say hello.', questions: [{ id: 'name', title: 'Full name', type: 'short_text', required: true }] });

  const level = parseFormSpecification(spec([{ id: 'level', type: 'multiple_choice', title: 'Level', options: ['100', '200'] }]));
  assert.deepEqual(level.specification.questions[0].options, ['100', '200']);
  assert.equal(level.specification.questions[0].required, false, 'required defaults to false and is always explicit');

  assert.deepEqual([...QUESTION_TYPES], ['short_text', 'long_text', 'email', 'multiple_choice', 'dropdown', 'checkboxes']);
  const everyType = spec([
    text('a'), { id: 'b', type: 'long_text', title: 'B', description: 'Tell us more' }, { id: 'c', type: 'email', title: 'C' },
    { id: 'd', type: 'multiple_choice', title: 'D', options: ['x'] }, { id: 'e', type: 'dropdown', title: 'E', options: ['x', 'y'] },
    { id: 'f', type: 'checkboxes', title: 'F', options: ['x', 'y'] },
  ]);
  for (const [name, input] of [
    ['every supported type', everyType],
    ['the workspace example', EXAMPLE_SPECIFICATION],
    ['a valid condition', spec([choice, text('detail', when('Yes'))])],
    ['null optional fields', { title: 'T', description: null, questions: [{ id: 'a', type: 'short_text', title: 'A', description: null, options: null, visibility: null, required: null }] }],
  ]) assert.equal(parseFormSpecification(input).ok, true, name);

  const tolerated = parseFormSpecification(spec([{ id: 'q', type: 'email', title: 'Email', options: [] }]));
  assert.equal(tolerated.ok, true, 'an empty options list from generated output is tolerated on text questions');
  assert.equal('options' in tolerated.specification.questions[0], false);
});

test('each malformed specification is reported with its code and path', () => {
  const dropdown = { id: 'q', type: 'dropdown', title: 'Pick' };
  const cases = [
    // shape
    ...[null, undefined, 'text', 7, [], true].map(input => [input, 'specification_invalid', '']),
    [{ title: 'T' }, 'questions_required', 'questions'],
    [{ title: 'T', questions: [] }, 'questions_required', 'questions'],
    [{ title: 'T', questions: 'nope' }, 'questions_required', 'questions'],
    [{ title: 'T', questions: ['not an object'] }, 'question_invalid', 'questions[0]'],
    [{ title: 'T', questions: many(SPEC_LIMITS.maxQuestions + 1, i => text(`q${i}`)) }, 'too_many_questions', 'questions'],
    [{ questions: [text()] }, 'title_required', 'title'],
    // options
    [spec([{ id: 'q', type: 'short_text', title: 'Name', options: ['a'] }]), 'options_not_allowed', 'questions[0].options'],
    [spec([{ ...dropdown, options: ['a', 3] }]), 'option_invalid', 'questions[0].options[1]'],
    [spec([{ ...dropdown, options: ['a', '  '] }]), 'option_invalid', 'questions[0].options[1]'],
    [spec([{ ...dropdown, options: ['Yes', 'yes'] }]), 'duplicate_option', 'questions[0].options[1]'],
    [spec([{ ...dropdown, options: 'Yes,No' }]), 'invalid_type', 'questions[0].options'],
    [spec([{ ...dropdown, options: many(SPEC_LIMITS.maxOptions + 1, i => `o${i}`) }]), 'too_many_options'],
    // types
    [spec([{ id: 'q', title: 'No type' }]), 'question_type_required', 'questions[0].type'],
    [spec([{ id: 'q', type: 7, title: 'Numeric type' }]), 'unsupported_question_type', 'questions[0].type'],
    ...['phone', 'number', 'date', 'time', 'rating'].map(type => [spec([{ id: 'q', type, title: 'x' }]), 'unsupported_question_type']),
    // ids
    [spec([text('Email'), text('email')]), 'duplicate_question_id', 'questions[1].id'],
    [spec([{ type: 'short_text', title: 'x' }]), 'question_id_required', 'questions[0].id'],
    ...['1abc', 'has space', '', 'a'.repeat(SPEC_LIMITS.maxIdLength + 1), 'semi;colon'].map(id => [spec([text(id)]), 'question_id_invalid', 'questions[0].id']),
    // conditions
    [spec([text('detail', when('Yes')), choice]), 'forward_reference'],
    [spec([{ ...choice, ...when('Yes') }]), 'self_reference'],
    [spec([{ ...choice, type: 'checkboxes' }, text('detail', when('Yes'))]), 'unsupported_condition_source'],
    [spec([{ id: 'need', type: 'short_text', title: 'Need?' }, text('detail', when('Yes'))]), 'unsupported_condition_source'],
    [spec([choice, text('detail', when('Maybe'))]), 'unknown_option_reference'],
    ...['includes', 'lessThan', 'notEquals'].map(op => [spec([choice, text('detail', { visibility: { when: { question: 'need', [op]: 'Yes' } } })]), 'unsupported_condition_operator', `questions[1].visibility.when.${op}`]),
    [spec([choice, text('detail', { visibility: 'need' })]), 'visibility_invalid', 'questions[1].visibility'],
    [spec([choice, text('detail', { visibility: {} })]), 'visibility_invalid', 'questions[1].visibility.when'],
    [spec([choice, text('detail', { visibility: { when: { equals: 'Yes' } } })]), 'visibility_invalid', 'questions[1].visibility.when.question'],
    // text bounds
    [{ title: 'x'.repeat(SPEC_LIMITS.maxFormTitle + 1), questions: [text()] }, 'title_too_long', 'title'],
    [spec([text('a', { title: '  ' })]), 'question_title_required', 'questions[0].title'],
    [spec([text('a', { title: 'x'.repeat(SPEC_LIMITS.maxQuestionTitle + 1) })]), 'question_title_too_long', 'questions[0].title'],
    [spec([text('a', { description: 'x'.repeat(SPEC_LIMITS.maxQuestionDescription + 1) })]), 'description_too_long', 'questions[0].description'],
    [spec([text('a', { required: 'yes' })]), 'invalid_type', 'questions[0].required'],
    [{ title: 'T', sections: [], questions: [text()] }, 'unknown_property', 'sections'],
  ];
  for (const [input, code, path] of cases) assertIssue(issuesOf(input), code, path);
});

test('a missing, empty or non-text title is rejected with a structured issue', () => {
  for (const title of [undefined, null, '', '   ', '\n\t', 42, {}]) {
    const issue = issuesOf({ title, questions: [text()] }).find(item => item.path === 'title');
    assert.ok(issue, `title ${JSON.stringify(title)} should be reported`);
    assert.ok(['title_required', 'invalid_type'].includes(issue.code));
    assert.equal(typeof issue.message, 'string');
  }
});

test('choice questions need options, and the issue names the type with a hint', () => {
  for (const type of ['multiple_choice', 'dropdown', 'checkboxes']) {
    const issue = assertIssue(issuesOf(spec([{ id: 'q', type, title: 'Pick' }])), 'options_required', 'questions[0].options');
    assert.match(issue.message, new RegExp(type));
    assert.ok(issue.hint);
    for (const options of [[], null]) assertIssue(issuesOf(spec([{ id: 'q', type, title: 'Pick', options }])), 'options_required', 'questions[0].options');
  }
});

test('issues point to the fix: supported types, the right type, the first duplicate and near-miss ids and options', () => {
  const unsupported = assertIssue(issuesOf(spec([{ id: 'q', type: 'signature', title: 'Sign' }])), 'unsupported_question_type', 'questions[0].type');
  for (const type of QUESTION_TYPES) assert.match(unsupported.message, new RegExp(type));
  assert.match(assertIssue(issuesOf(spec([{ id: 'q', type: 'single_choice', title: 'Pick', options: ['a'] }])), 'unsupported_question_type').hint, /multiple_choice/);
  assert.match(assertIssue(issuesOf(spec([text('name'), text('name')])), 'duplicate_question_id', 'questions[1].id').message, /questions\[0\]/);

  const ghost = assertIssue(issuesOf(spec([{ ...choice, required: true }, text('detail', when('Yes', 'ghost'))])), 'unknown_question_reference', 'questions[1].visibility.when.question');
  assert.match(ghost.hint, /need/, 'the hint names the real ids');
  assert.match(assertIssue(issuesOf(spec([choice, text('detail', when('Yes', 'Need'))])), 'unknown_question_reference').hint, /Did you mean "need"/);
  assert.match(assertIssue(issuesOf(spec([choice, text('detail', when('yes'))])), 'unknown_option_reference', 'questions[1].visibility.when.equals').hint, /Did you mean "Yes"/);
});

test('unknown properties are rejected, so credentials and provider fields cannot ride along', () => {
  const issues = issuesOf({ title: 'T', accessToken: 'SECRET', providerAccountId: 'x', questions: [{ ...text(), label: 'Old name', refreshToken: 'SECRET' }] });
  for (const path of ['accessToken', 'providerAccountId', 'questions[0].refreshToken']) assertIssue(issues, 'unknown_property', path);
  assert.match(assertIssue(issues, 'unknown_property', 'questions[0].label').hint, /title/);
  assert.doesNotMatch(JSON.stringify(issues), /SECRET/, 'values are never echoed');
});

test('a __proto__ key from JSON is reported, not merged', () => {
  const hostile = JSON.parse('{"title":"T","questions":[{"id":"a","type":"short_text","title":"A","__proto__":{"polluted":true}}],"__proto__":{"polluted":true}}');
  assertIssue(issuesOf(hostile), 'unknown_property');
  assert.equal({}.polluted, undefined);
});

test('whitespace and control characters are normalized without changing meaning', () => {
  const result = parseFormSpecification({
    title: 'Line\none\u0000  two',
    description: 'First line\r\n\r\n\r\n\r\nSecond\u0007 line  ',
    questions: [{ id: 'a', type: 'dropdown', title: ' Pick\tone ', description: '   ', options: [' A  b ', 'C'] }],
  });
  assert.equal(result.ok, true);
  assert.equal(result.specification.title, 'Line one two');
  assert.equal(result.specification.description, 'First line\n\nSecond line');
  assert.equal(result.specification.questions[0].title, 'Pick one');
  assert.equal('description' in result.specification.questions[0], false);
  assert.deepEqual(result.specification.questions[0].options, ['A b', 'C']);
});

test('validation is pure: the input is not modified and the output is frozen and registered', () => {
  const input = spec([{ id: 'a', type: 'dropdown', title: ' A ', options: ['x', 'y'] }]);
  const before = JSON.stringify(input);
  const result = parseFormSpecification(input);
  assert.equal(JSON.stringify(input), before);
  assert.equal(result.ok, true);
  assert.equal(Object.isFrozen(result.specification), true);
  assert.equal(Object.isFrozen(result.specification.questions[0].options), true);
  assert.equal(isValidatedSpecification(result.specification), true);
  assert.equal(isValidatedSpecification({ ...result.specification }), false, 'a copy is not registered');
  assert.equal(isValidatedSpecification(input), false);
  assert.deepEqual(parseFormSpecification(input), parseFormSpecification(input));
});

test('every issue is machine-readable and the list is bounded', () => {
  const result = parseFormSpecification({ title: 'T', questions: many(80, i => ({ id: `q${i}`, type: 'nope', title: `Q${i}` })) });
  assert.equal(result.ok, false);
  assert.ok(result.issues.length <= 50);
  assert.equal(result.issues.at(-1).code, 'too_many_issues');
  for (const issue of result.issues) {
    assert.equal(typeof issue.code, 'string');
    assert.equal(typeof issue.path, 'string');
    assert.ok(typeof issue.message === 'string' && issue.message.length > 0);
  }
  assert.doesNotThrow(() => JSON.stringify(result));
});

test('ensureValidatedSpecification throws a structured error for invalid input and passes validated input through', () => {
  assert.throws(
    () => ensureValidatedSpecification({ title: '', questions: [] }),
    error => error instanceof FormEngineError && error.info.code === 'validation_failed' && error.info.outcome === 'not_created' && error.info.issues.length > 0,
  );
  const parsed = parseFormSpecification(spec([text()]));
  assert.equal(ensureValidatedSpecification(parsed.specification), parsed.specification);
  assert.equal(isValidatedSpecification(ensureValidatedSpecification(spec([text()]))), true);
});
