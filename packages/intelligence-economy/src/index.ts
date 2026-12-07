export interface Model {
  id: string;
  provider: string;
  inputMicrosPerMillion: number;
  outputMicrosPerMillion: number;
  quality: number;
  capabilities: readonly string[];
  authorized: boolean;
}
export interface Usage { input: number; output: number }
function natural(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid nonnegative integer');
  return n;
}
// USD microdollars; round upward to avoid under-reserving.
export function cost(model: Model, usage: Usage): number {
  const total = BigInt(natural(model.inputMicrosPerMillion)) * BigInt(natural(usage.input)) +
    BigInt(natural(model.outputMicrosPerMillion)) * BigInt(natural(usage.output));
  const result = (total + 999999n) / 1000000n;
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Cost overflow');
  return Number(result);
}
export function route(models: readonly Model[], request: { capability: string; minQuality: number; usage: Usage; maxMicros: number }): Model[] {
  natural(request.maxMicros);
  if (!Number.isFinite(request.minQuality)) throw new Error('Invalid quality');
  return models.filter(m => m.authorized && Number.isFinite(m.quality) && m.quality >= request.minQuality &&
    m.capabilities.includes(request.capability) && cost(m, request.usage) <= request.maxMicros)
    .sort((a,b) => cost(a,request.usage)-cost(b,request.usage) || a.id.localeCompare(b.id));
}
interface Account { limit: number; spent: number; holds: Map<string,number> }
// Single-process reference implementation. Production requires transactional persistence.
export class BudgetGuardian {
  private accounts = new Map<string,Account>();
  configure(tenant: string, limit: number): void {
    if (!tenant.trim()) throw new Error('Tenant required');
    natural(limit);
    if (this.accounts.has(tenant)) throw new Error('Already configured');
    this.accounts.set(tenant,{limit,spent:0,holds:new Map()});
  }
  private account(tenant: string): Account {
    const a = this.accounts.get(tenant);
    if (!a) throw new Error('Unknown tenant');
    return a;
  }
  remaining(tenant: string): number {
    const a = this.account(tenant);
    const holds = [...a.holds.values()].reduce((x,y)=>x+BigInt(y),0n);
    const rest = BigInt(a.limit)-BigInt(a.spent)-holds;
    return rest > 0n ? Number(rest) : 0;
  }
  reserve(tenant: string, id: string, amount: number): void {
    const a = this.account(tenant);
    natural(amount);
    if (!id.trim() || a.holds.has(id) || amount > this.remaining(tenant)) throw new Error('Reservation denied');
    a.holds.set(id,amount);
  }
  settle(tenant: string,id: string,actual: number): void {
    const a = this.account(tenant);
    natural(actual);
    if (!a.holds.has(id)) throw new Error('Unknown reservation');
    // Record actual charges even if the provider exceeded the estimate.
    const next = BigInt(a.spent)+BigInt(actual);
    if (next > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Spend overflow');
    a.spent = Number(next);
    a.holds.delete(id);
  }
  release(tenant: string,id: string): void {
    if (!this.account(tenant).holds.delete(id)) throw new Error('Unknown reservation');
  }
}

interface Quota { limit: number; windowStart: number; used: number; holds: Map<string,number> }
// Reference implementation: single Node.js process only. Distributed concurrency requires an atomic backend.
export class QuotaManager {
  private quotas = new Map<string, Quota>();
  constructor(private readonly windowMs: number, private readonly now: () => number = Date.now) {
    if (!Number.isSafeInteger(windowMs) || windowMs <= 0) throw new Error('Invalid window');
  }
  private key(tenant: string, modelId: string): string {
    if (!tenant.trim() || !modelId.trim()) throw new Error('Tenant and model required');
    return JSON.stringify([tenant,modelId]);
  }
  configure(tenant: string, modelId: string, limit: number): void {
    natural(limit);
    const key=this.key(tenant,modelId);
    if (this.quotas.has(key)) throw new Error('Already configured');
    this.quotas.set(key,{limit,windowStart:this.timestamp(),used:0,holds:new Map()});
  }
  private timestamp(): number {
    const t=this.now();
    if (!Number.isSafeInteger(t) || t < 0) throw new Error('Invalid clock');
    return t;
  }
  private entry(tenant: string, modelId: string): Quota {
    const quota=this.quotas.get(this.key(tenant,modelId));
    if (!quota) throw new Error('Unknown quota');
    const now=this.timestamp();
    if (now < quota.windowStart) throw new Error('Clock moved backwards');
    // Active reservations must finish or release before the time window can roll over.
    if (now-quota.windowStart >= this.windowMs && quota.holds.size===0) {
      quota.used=0;
      quota.windowStart=now;
    }
    return quota;
  }
  remaining(tenant: string, modelId: string): number {
    const q=this.entry(tenant,modelId);
    const held=[...q.holds.values()].reduce((s,n)=>s+BigInt(n),0n);
    const available=BigInt(q.limit)-BigInt(q.used)-held;
    return available>0n?Number(available):0;
  }
  reserve(tenant: string, modelId: string, id: string, units: number): void {
    const q=this.entry(tenant,modelId);
    natural(units);
    if (!id.trim() || q.holds.has(id) || units>this.remaining(tenant,modelId)) throw new Error('Quota reservation denied');
    q.holds.set(id,units);
  }
  settle(tenant: string, modelId: string, id: string, units: number): void {
    const q=this.entry(tenant,modelId);
    natural(units);
    if (!q.holds.has(id)) throw new Error('Unknown quota reservation');
    const total=BigInt(q.used)+BigInt(units);
    if (total>BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Quota overflow');
    q.used=Number(total);
    q.holds.delete(id);
  }
  release(tenant: string, modelId: string, id: string): void {
    if (!this.entry(tenant,modelId).holds.delete(id)) throw new Error('Unknown quota reservation');
  }
}

export interface FallbackOptions {
  maxAttempts: number;
  // Only explicitly retryable failures can advance to the next authorized provider.
  retryable: (error: unknown) => boolean;
}
// Callers must guarantee idempotency before retrying operations with external side effects.
export async function withFallback<T>(models: readonly Model[], execute: (model: Model) => Promise<T>, options: FallbackOptions): Promise<T> {
  if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts < 1) throw new Error('Invalid attempts');
  let lastError: unknown;
  for (const model of models.filter(m=>m.authorized).slice(0,options.maxAttempts)) {
    try { return await execute(model); }
    catch(error) {
      if (!options.retryable(error)) throw error;
      lastError=error;
    }
  }
  if (lastError !== undefined) throw lastError;
  throw new Error('No authorized fallback available');
}

export * from "./scheduler.ts";

export * from "./roi.ts";

export * from "./cache.ts";
