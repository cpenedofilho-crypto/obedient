// SPDX-License-Identifier: AGPL-3.0-only
// Pure accounting reference; no inferred revenue or external side effects.
export interface Outcome { id: string; costMicros: number; realizedValueMicros: number }
export class RoiTracker {
  private readonly records = new Map<string, Map<string, Outcome>>();
  record(tenant: string, outcome: Outcome): void {
    if (!tenant.trim() || !outcome.id.trim()) throw new Error("Invalid identity");
    for (const n of [outcome.costMicros, outcome.realizedValueMicros])
      if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid amount");
    const entries = this.records.get(tenant) ?? new Map<string, Outcome>();
    const prior = entries.get(outcome.id);
    if (prior) {
      if (prior.costMicros !== outcome.costMicros || prior.realizedValueMicros !== outcome.realizedValueMicros)
        throw new Error("Conflicting outcome");
      return;
    }
    entries.set(outcome.id, { ...outcome });
    this.records.set(tenant, entries);
  }
  summary(tenant: string): { count: number; costMicros: bigint; realizedValueMicros: bigint; netMicros: bigint; roiBasisPoints: bigint | null } {
    if (!tenant.trim()) throw new Error("Invalid identity");
    const entries = this.records.get(tenant);
    let costMicros = 0n, realizedValueMicros = 0n;
    for (const row of entries?.values() ?? []) {
      costMicros += BigInt(row.costMicros);
      realizedValueMicros += BigInt(row.realizedValueMicros);
    }
    const netMicros = realizedValueMicros - costMicros;
    return { count: entries?.size ?? 0, costMicros, realizedValueMicros, netMicros,
      roiBasisPoints: costMicros === 0n ? null : netMicros * 10000n / costMicros };
  }
}
