'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkDateRange } = require('../src/report-window');

const TODAY = '2026-11-30';

test('checkDateRange rejects missing or empty dates', () => {
  assert.deepEqual(checkDateRange(undefined, TODAY), { error: 'Enter both dates.' });
  assert.deepEqual(checkDateRange(null, TODAY), { error: 'Enter both dates.' });
  assert.deepEqual(checkDateRange({}, TODAY), { error: 'Enter both dates.' });
  assert.deepEqual(checkDateRange({ from: '', to: '2026-11-10' }, TODAY), { error: 'Enter both dates.' });
  assert.deepEqual(checkDateRange({ from: '2026-11-10', to: '   ' }, TODAY), { error: 'Enter both dates.' });
});

test('checkDateRange rejects invalid calendar dates and malformed strings', () => {
  assert.deepEqual(checkDateRange({ from: '2026-02-30', to: '2026-03-01' }, TODAY), { error: 'Use a real date.' });
  assert.deepEqual(checkDateRange({ from: '2026-11-01', to: '2026-04-31' }, TODAY), { error: 'Use a real date.' });
  assert.deepEqual(checkDateRange({ from: '2026/11/01', to: '2026-11-10' }, TODAY), { error: 'Use a real date.' });
});

test('checkDateRange rejects dates after today', () => {
  assert.deepEqual(checkDateRange({ from: '2026-12-01', to: '2026-12-02' }, TODAY), { error: 'Choose today or an earlier date.' });
  assert.deepEqual(checkDateRange({ from: '2026-11-15', to: '2026-12-01' }, TODAY), { error: 'Choose today or an earlier date.' });
});

test('checkDateRange rejects reversed ranges', () => {
  assert.deepEqual(checkDateRange({ from: '2026-11-20', to: '2026-11-10' }, TODAY), { error: 'The end date must be on or after the start date.' });
});

test('checkDateRange accepts valid ranges and trims whitespace', () => {
  assert.deepEqual(checkDateRange({ from: '2026-11-01', to: '2026-11-30' }, TODAY), { range: { from: '2026-11-01', to: '2026-11-30' } });
  assert.deepEqual(checkDateRange({ from: ' 2026-11-15 ', to: ' 2026-11-15 ' }, TODAY), { range: { from: '2026-11-15', to: '2026-11-15' } });
});
