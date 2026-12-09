'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { estimateValue, formatValue, rateFor } = require('../src/api-prices');

test('opus-5-5 gets its own rate, not the opus-5 rate', () => {
  assert.deepStrictEqual(rateFor('opus-5-5'), { match: rateFor('opus-5-5').match, input: 4, output: 20, cacheRead: 0.20 });
  assert.strictEqual(rateFor('opus-5-5').input, 4);
  assert.strictEqual(rateFor('opus-5').input, 5);
  assert.strictEqual(rateFor('claude-opus-5-5-20250929').input, 4);
});

test('fable and mythos ids are priced', () => {
  assert.strictEqual(rateFor('fable-5-2').input, 8);
  assert.strictEqual(rateFor('mythos-5-2').output, 40);
  assert.strictEqual(rateFor('fable-5-1').input, 10);
  assert.strictEqual(rateFor('mytho5-1').input, 10);
  assert.strictEqual(rateFor('fable-5').cacheRead, 1.00);
});

test('date suffixes, [1m] and provider prefixes still match', () => {
  assert.strictEqual(rateFor('claude-sonnet-4-6-20250101').input, 3);
  assert.strictEqual(rateFor('sonnet-5-5[1m]').output, 10);
  assert.strictEqual(rateFor('anthropic/claude-haiku-5-5').output, 0.50);
  assert.strictEqual(rateFor('openrouter:claude-opus-5-5').input, 4);
});

test('cache write costs 1.25x input and reads use the per-model rate', () => {
  const allWrite = { input: 0, output: 0, cacheRead: 0, cacheCreate: 1e6 };
  assert.strictEqual(estimateValue({ 'sonnet-5-5': 1e6 }, allWrite).value, 2 * 1.25);
  const allRead = { input: 0, output: 0, cacheRead: 1e6, cacheCreate: 0 };
  assert.strictEqual(estimateValue({ 'sonnet-5-5': 1e6 }, allRead).value, 0.10);
  const mixed = { input: 1e6, output: 1e6, cacheRead: 1e6, cacheCreate: 1e6 };
  assert.strictEqual(estimateValue({ 'haiku-5-5': 4e6 }, mixed).value, (0.10 + 0.50 + 0.01 + 0.10 * 1.25) / 4 * 4);
});

test('an unknown Claude model is excluded from value and coverage', () => {
  const v = estimateValue({ 'opus-4-5': 1e6, 'sonnet-5-5': 1e6 }, { input: 2e6, output: 0, cacheRead: 0, cacheCreate: 0 });
  assert.strictEqual(v.coverage, 0.5);
  assert.strictEqual(v.value, 2);
  assert.strictEqual(estimateValue({ 'opus-4-1': 1e6 }, { input: 1e6, output: 0, cacheRead: 0, cacheCreate: 0 }).coverage, 0);
});

test('gpt and gemini rules are unchanged', () => {
  assert.deepStrictEqual([rateFor('gpt-5').input, rateFor('gpt-5').output], [2, 8]);
  assert.deepStrictEqual([rateFor('gemini-2.5').input, rateFor('gemini-2.5').output], [1.25, 5]);
});

test('empty input yields zero value and zero coverage', () => {
  assert.deepStrictEqual(estimateValue({}, { input: 0, output: 0 }), { value: 0, coverage: 0 });
  assert.deepStrictEqual(estimateValue(null, null), { value: 0, coverage: 0 });
});

test('formatValue rounds whole dollars above $100', () => {
  assert.strictEqual(formatValue(375.4), '$375');
  assert.strictEqual(formatValue(9.99), '$9.99');
  assert.strictEqual(formatValue(0), '');
  assert.strictEqual(formatValue(-1), '');
});
