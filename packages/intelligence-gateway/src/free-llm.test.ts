import { RequestBudget } from './budget.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completeSynthetic } from './free-llm.js';
const config = { budget: new RequestBudget(10), enabled: true, endpoint: 'http://127.0.0.1:3001', apiKey: 'test-only', allowedModels: ['test'] };
const input = { classification: 'synthetic' as const, prompt: 'Synthetic example', model: 'test' };
test('disabled gateway does not send requests', async () => {
  await assert.rejects(completeSynthetic({ ...config, enabled: false }, input), /disabled/);
});
test('remote endpoints are denied', async () => {
  await assert.rejects(completeSynthetic({ ...config, endpoint: 'https://example.com' }, input), /loopback/);
});
test('unapproved model is denied', async () => {
  await assert.rejects(completeSynthetic(config, { ...input, model: 'other' }), /Model denied/);
});
test('synthetic request uses bounded output and no redirects', async () => {
  const mock: typeof fetch = async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:3001/v1/chat/completions');
    assert.equal(init?.redirect, 'error');
    assert.equal(JSON.parse(String(init?.body)).max_tokens, 512);
    return new Response(JSON.stringify({ choices: [] }), { status: 200 });
  };
  assert.deepEqual(await completeSynthetic(config, input, mock), { choices: [] });
});

test('exhausted budget prevents network call', async () => {
  const mock: typeof fetch = async () => { throw new Error('unexpected network'); };
  await assert.rejects(completeSynthetic({ ...config, budget: new RequestBudget(0) }, input, mock), /budget exhausted/);
});
test('budget reserves synchronously and rejects invalid limits', () => {
  const budget = new RequestBudget(1);
  budget.reserve();
  assert.equal(budget.remaining, 0);
  assert.throws(() => budget.reserve(), /exhausted/);
  assert.throws(() => new RequestBudget(-1), /Invalid/);
});
