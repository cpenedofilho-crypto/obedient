/** In-memory experimental metrics without retaining prompts, responses or secrets. */
export interface GatewayMetric {
  model: string;
  status: 'success' | 'http_error' | 'network_error' | 'invalid_response';
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
}
export class GatewayTelemetry {
  readonly #records: GatewayMetric[] = [];
  constructor(readonly capacity = 100) {
    if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > 10000) throw new Error('Invalid metric capacity');
  }
  record(metric: GatewayMetric): void {
    if (this.capacity === 0) return;
    this.#records.push({ ...metric });
    if (this.#records.length > this.capacity) this.#records.shift();
  }
  snapshot(): GatewayMetric[] { return this.#records.map(m => ({ ...m })); }
}
function tokenValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
export function extractTokenUsage(result: unknown): Pick<GatewayMetric, 'inputTokens' | 'outputTokens'> {
  if (!result || typeof result !== 'object' || !('usage' in result)) return { inputTokens: null, outputTokens: null };
  const usage = result.usage;
  if (!usage || typeof usage !== 'object') return { inputTokens: null, outputTokens: null };
  const u = usage as Record<string, unknown>;
  return { inputTokens: tokenValue(u.prompt_tokens), outputTokens: tokenValue(u.completion_tokens) };
}
