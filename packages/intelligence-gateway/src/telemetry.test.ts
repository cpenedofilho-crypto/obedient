import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RequestBudget } from './budget.js';
import { GatewayTelemetry, extractTokenUsage } from './telemetry.js';
import { completeSynthetic } from './free-llm.js';
const input = { classification: 'synthetic' as const, model: 'test', prompt: 'Synthetic example' };
function config(telemetry: GatewayTelemetry) {
  return { enabled: true, budget: new RequestBudget(5), telemetry, endpoint: 'http://127.0.0.1:3001', apiKey: 'test-only', allowedModels: ['test'] };
}
test('successful completion records token usage without storing prompts', async () => {
  const telemetry = new GatewayTelemetry(2);
  const mock: typeof fetch = async () => new Response(JSON.stringify({ usage: { prompt_tokens: 12, completion_tokens: 7 } }), { status: 200 });
  await completeSynthetic(config(telemetry), input, mock);
  const metrics = telemetry.snapshot();
  assert.equal(metrics.length, 1);
  assert.equal(metrics[0].status, 'success');
  assert.equal(metrics[0].inputTokens, 12);
  assert.equal(metrics[0].outputTokens, 7);
  assert.ok(metrics[0].latencyMs >= 0);
  assert.ok(!JSON.stringify(metrics).includes(input.prompt));
});
test('http errors are measured without response body', async () => {
  const telemetry = new GatewayTelemetry();
  const mock: typeof fetch = async () => new Response('private-body', { status: 429 });
  await assert.rejects(completeSynthetic(config(telemetry), input, mock), /429/);
  assert.equal(telemetry.snapshot()[0].status, 'http_error');
  assert.ok(!JSON.stringify(telemetry.snapshot()).includes('private-body'));
});
test('invalid usage is unknown rather than zero', () => {
  assert.deepEqual(extractTokenUsage({ usage: { prompt_tokens: -1, completion_tokens: '20' } }), { inputTokens: null, outputTokens: null });
  assert.deepEqual(extractTokenUsage({}), { inputTokens: null, outputTokens: null });
});
test('bounded telemetry evicts oldest events and defensive copies records', () => {
  const telemetry = new GatewayTelemetry(1);
  const item = { model: 'test', status: 'success' as const, latencyMs: 1, inputTokens: 1, outputTokens: 2 };
  telemetry.record(item);
  item.model = 'modified';
  assert.equal(telemetry.snapshot()[0].model, 'test');
  telemetry.record({ ...item });
  assert.equal(telemetry.snapshot().length, 1);
  assert.throws(() => new GatewayTelemetry(-1), /capacity/);
});
