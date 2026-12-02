import { RequestBudget } from './budget.js';
export interface GatewayConfig {
  enabled: boolean;
  budget: RequestBudget;
  endpoint: string;
  apiKey: string;
  allowedModels: readonly string[];
}
export async function completeSynthetic(
  config: GatewayConfig,
  input: { classification: 'synthetic'; prompt: string; model: string },
  transport: typeof fetch = fetch,
): Promise<unknown> {
  if (!config.enabled) throw new Error('Gateway disabled');
  if (input.classification !== 'synthetic') throw new Error('Data classification denied');
  if (!config.allowedModels.includes(input.model)) throw new Error('Model denied');
  if (!config.apiKey || !input.prompt || input.prompt.length > 16000) throw new Error('Invalid request');
  const url = new URL(config.endpoint);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Only isolated loopback gateway allowed');
  config.budget.reserve();
  const response = await transport(new URL('/v1/chat/completions', url), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + config.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: input.model, messages: [{ role: 'user', content: input.prompt }], max_tokens: 512, stream: false }),
  });
  if (!response.ok) throw new Error('Gateway request failed: ' + response.status);
  return response.json();
}
