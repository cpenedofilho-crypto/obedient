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
  return natural(Number((total + 999999n) / 1000000n));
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
    return Math.max(0,a.limit-a.spent-[...a.holds.values()].reduce((x,y)=>x+y,0));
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
    a.spent = natural(a.spent+actual);
    a.holds.delete(id);
  }
  release(tenant: string,id: string): void {
    if (!this.account(tenant).holds.delete(id)) throw new Error('Unknown reservation');
  }
}
