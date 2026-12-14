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
  const [metric] = metrics;
  assert.ok(metric, 'a successful completion must record a metric');
  assert.equal(metric.status, 'success');
  assert.equal(metric.inputTokens, 12);
  assert.equal(metric.outputTokens, 7);
  assert.ok(metric.latencyMs >= 0);
  assert.ok(!JSON.stringify(metrics).includes(input.prompt));
});
test('http errors are measured without response body', async () => {
  const telemetry = new GatewayTelemetry();
  const mock: typeof fetch = async () => new Response('private-body', { status: 429 });
  await assert.rejects(completeSynthetic(config(telemetry), input, mock), /429/);
  const metrics = telemetry.snapshot();
  assert.equal(metrics.length, 1);
  const [metric] = metrics;
  assert.ok(metric, 'an HTTP error must record a metric');
  assert.equal(metric.status, 'http_error');
  assert.ok(!JSON.stringify(metrics).includes('private-body'));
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
  const [first] = telemetry.snapshot();
  assert.ok(first, 'recording must leave a metric in the buffer');
  assert.equal(first.model, 'test');
  telemetry.record({ ...item });
  assert.equal(telemetry.snapshot().length, 1);
  assert.throws(() => new GatewayTelemetry(-1), /capacity/);
});
