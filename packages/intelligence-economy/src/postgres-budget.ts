// Server-only adapter. The caller must derive tenant identity from authenticated context.
export interface BudgetSql {
  query(sql: string, params: unknown[]): Promise<unknown>;
}
export interface AsyncBudget {
  reserve(tenant: string, id: string, amount: number): Promise<void>;
  settle(tenant: string, id: string, actual: number): Promise<void>;
  release(tenant: string, id: string): Promise<void>;
}
function validate(tenant: string, id: string, amount?: number): void {
  if (!tenant.trim() || !id.trim()) throw new Error('Tenant and reservation required');
  if (amount !== undefined && (!Number.isSafeInteger(amount) || amount < 0)) {
    throw new Error('Invalid amount');
  }
}
export class PostgresBudgetGuardian implements AsyncBudget {
  constructor(private readonly db: BudgetSql) {}
  async reserve(tenant: string, id: string, amount: number): Promise<void> {
    validate(tenant,id,amount);
    if (!Number.isSafeInteger(amount)) throw new Error('Invalid amount');
    await this.db.query('SELECT intelligence_economy.reserve_budget($1,$2,$3)', [tenant,id,amount]);
  }
  async settle(tenant: string, id: string, actual: number): Promise<void> {
    validate(tenant,id,actual);
    if (!Number.isSafeInteger(actual)) throw new Error('Invalid amount');
    await this.db.query('SELECT intelligence_economy.finish_budget($1,$2,$3)', [tenant,id,actual]);
  }
  async release(tenant: string, id: string): Promise<void> {
    validate(tenant,id);
    await this.db.query('SELECT intelligence_economy.finish_budget($1,$2,$3)', [tenant,id,null]);
  }
}
