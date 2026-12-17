// SPDX-License-Identifier: AGPL-3.0-only
// Bounded local semantic cache. Only explicitly cacheable, read-only responses.
// Scope includes authenticated user, tenant, authorization/policy revision and model.
export interface CacheScope { user: string; tenant: string; policyRevision: string; model: string }
interface Entry { scope: string; vector: number[]; value: string; expires: number }
function scopeKey(s: CacheScope): string {
  const fields=[s.user,s.tenant,s.policyRevision,s.model];
  if(fields.some(x=>!x.trim())) throw new Error("Incomplete cache scope");
  return JSON.stringify(fields);
}
function normalized(v: readonly number[]): number[] {
  if(!v.length || v.length>4096 || v.some(x=>!Number.isFinite(x))) throw new Error("Invalid embedding");
  // Scale first to avoid overflow and subnormal rounding during normalization.
  const scale=Math.max(...v.map(x=>Math.abs(x)));
  if(scale===0) throw new Error("Invalid embedding norm");
  const scaled=v.map(x=>x/scale);
  const norm=Math.hypot(...scaled);
  return scaled.map(x=>x/norm);
}
export class SemanticCache {
  private entries=new Map<string,Entry>();
  constructor(private readonly capacity: number,private readonly ttlMs: number,private readonly threshold=0.99,private readonly now=Date.now) {
    if(!Number.isSafeInteger(capacity)||capacity<1||capacity>10000||!Number.isSafeInteger(ttlMs)||ttlMs<1||!Number.isFinite(threshold)||threshold<0.95||threshold>1) throw new Error("Invalid cache configuration");
  }
  private time(): number {
    const t=this.now();
    if(!Number.isSafeInteger(t)||t<0||!Number.isSafeInteger(t+this.ttlMs)) throw new Error("Invalid cache clock");
    return t;
  }
  put(scope: CacheScope,id: string,embedding: readonly number[],value: string,cacheable: boolean): void {
    if(!cacheable) return;
    if(!id.trim()||value.length>100000) throw new Error("Invalid cache entry");
    const key=scopeKey(scope), vector=normalized(embedding), now=this.time();
    const k=JSON.stringify([key,id]);
    // Expired entries must not evict live entries when capacity is reached.
    for(const [id,e] of this.entries) if(e.expires<=now) this.entries.delete(id);
    this.entries.delete(k);
    this.entries.set(k,{scope:key,vector,value,expires:now+this.ttlMs});
    while(this.entries.size>this.capacity) {
      const oldest=this.entries.keys().next();
      if(!oldest.done) this.entries.delete(oldest.value);
    }
  }
  get(scope: CacheScope,embedding: readonly number[],cacheable: boolean): string | undefined {
    if(!cacheable) return undefined;
    const key=scopeKey(scope), vector=normalized(embedding), now=this.time();
    let best: Entry|undefined, score=-Infinity;
    for(const [id,e] of this.entries) {
      if(e.expires<=now){this.entries.delete(id);continue;}
      if(e.scope!==key||e.vector.length!==vector.length) continue;
      const similarity=Math.max(-1,Math.min(1,e.vector.reduce((sum,x,i)=>sum+x*vector[i]!,0)));
      if(similarity>=this.threshold&&similarity>score){best=e;score=similarity;}
    }
    return best?.value;
  }
  invalidate(scope: CacheScope): void {
    const key=scopeKey(scope);
    for(const [id,e] of this.entries) if(e.scope===key) this.entries.delete(id);
  }
}
