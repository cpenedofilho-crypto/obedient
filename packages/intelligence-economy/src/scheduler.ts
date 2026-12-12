// SPDX-License-Identifier: AGPL-3.0-only
// In-process reference scheduler. No provider calls or durable job claims.
export interface EconomyTask {
  id: string;
  tenant: string;
  priority: number;
  dueAt: number;
}
export class TaskScheduler {
  private readonly tasks = new Map<string, EconomyTask>();
  private key(tenant: string, id: string): string {
    if (!tenant.trim() || !id.trim()) throw new Error("Invalid task identity");
    return JSON.stringify([tenant,id]);
  }
  enqueue(task: EconomyTask): void {
    const key=this.key(task.tenant,task.id);
    if (!Number.isSafeInteger(task.priority) || !Number.isSafeInteger(task.dueAt) || task.dueAt<0) throw new Error("Invalid task");
    if (this.tasks.has(key)) throw new Error("Duplicate task");
    this.tasks.set(key,{...task});
  }
  claim(tenant: string, now: number): EconomyTask | undefined {
    if (!tenant.trim() || !Number.isSafeInteger(now) || now<0) throw new Error("Invalid claim");
    const task=[...this.tasks.values()].filter(t=>t.tenant===tenant && t.dueAt<=now)
      .sort((a,b)=>b.priority-a.priority || a.dueAt-b.dueAt || a.id.localeCompare(b.id))[0];
    if (!task) return undefined;
    this.tasks.delete(this.key(tenant,task.id));
    return {...task};
  }
}
