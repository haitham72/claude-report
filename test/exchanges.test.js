'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanAgent, sampleExchanges } = require('../src/exchanges');
const { sliceProject, buildProjectPrompt, parseReport } = require('../src/generate');
const { estimateQuickWorkload } = require('../src/quota-estimate');
const { prepareReview, projectPlan, auditProject } = require('../src/deep-review');

const at = '2026-11-11T08:00:00.000Z';
const agent = 'The reviewer placed the sample result beside a fictional blue marker.';
const prompt = { at, source: 'claude', session: 'sample', text: 'No, please rerun the targeted check first.', words: 8 };
const exchange = { at, source: 'claude', session: 'sample', agent, userPromptIndex: 0, kind: 'reply', correction: true };
const project = { name: 'Sample', prompts: [prompt], totalTokens: 0 };

test('agent evidence removes code, paths and secrets, clips the ending, and drops environment leaks', () => {
  const raw = 'before\n```js\nunwantedCode()\n```\n' + 'diff --git a/foo b/foo\n+new diff snippet\n' +
    'Source /sample/path/private/file.js used db_password=fixture-only\nFinished.';
  assert.equal(cleanAgent(raw), 'before Source [path] used [redacted] Finished.');
  assert.equal(cleanAgent('Read /sample/path/.env'), '');
  assert.ok(cleanAgent('A sample word. '.repeat(60) + 'end').length >= 590);
  assert.ok(cleanAgent('A sample word. '.repeat(60) + 'end').endsWith('end'));
  const replies = Array.from({ length: 60 }, (_, userPromptIndex) => ({ ...exchange,
    at: new Date(Date.UTC(2026, 10, 11, 8, userPromptIndex)).toISOString(), userPromptIndex, agent: 'begin ' + 'x'.repeat(850) + ' end' }));
  const picked = sampleExchanges(replies, { maxChars: 3600 });
  assert.equal(picked.length, 12);
  assert.ok(JSON.stringify(picked).length <= 3600);
  assert.ok(picked.every((item) => item.agent.length <= 300 && item.agent.endsWith('end')));
  assert.equal(sampleExchanges(replies, { count: 30, maxLength: 600 }).length, 30);
});

test('Quick includes the paired reaction under a bounded claims label and removes copied replies from output', () => {
  const input = { ...project, exchanges: [exchange] };
  const slice = sliceProject(input, { maxChars: 36000 });
  assert.equal(slice.exchanges[0].user, prompt.text);
  assert.match(buildProjectPrompt(slice), /claims about the work, not proof/);
  assert.ok(estimateQuickWorkload([input]).tokensIn > estimateQuickWorkload([project]).tokensIn);
  const output = parseReport(JSON.stringify({
    summary: 'Chased a missing check.', examples: [{ task: 'Rerun a check', basis: agent, status: 'recorded' }], promptNote: agent
  }), project.name, { exchanges: slice.exchanges });
  assert.equal(output.examples[0].basis, '');
  assert.equal(output.promptNote, undefined);
});

test('Deep validates A references against the paired batch without exporting agent excerpts', async () => {
  const review = prepareReview({ ...project, exchanges: [exchange] });
  const plan = projectPlan(review, 6500);
  const output = await auditProject({ review, plan, run: async ({ prompt: request }) => {
    assert.match(request, /claims about the work/);
    return JSON.stringify({
      summary: 'A targeted check.', strengths: [], opportunities: [], rewrite: '', contextNote: '',
      interaction: { pattern: 'The person asks for a rerun when proof is missing.', observations: [
        { id: 'A1', text: 'Asked for a specific check.' },
        { id: 'A99', text: 'This reply does not exist.' },
        { id: 'A1', text: agent }
      ] }
    });
  } });
  assert.deepEqual(output.interaction.observations, [{ id: 'A1', text: 'Asked for a specific check.' }]);
  assert.doesNotMatch(JSON.stringify(output), new RegExp(agent));
});
