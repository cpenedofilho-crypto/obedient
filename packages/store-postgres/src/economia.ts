// SPDX-License-Identifier: AGPL-3.0-only
// Budget operations must run inside an authenticated comoUsuario transaction.
// All writes lock the user's budget row to serialize reservations across processes.
import type { Executor } from "./db.ts";

const safe = (n: number): number => {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid nonnegative integer");
  return n;
};
const identifier = (value: string): string => {
  if (!value || value.length > 128 || value.trim() !== value) throw new Error("Invalid identifier");
  return value;
};
const user = async (tx: Executor): Promise<string> => {
  const { rows } = await tx.query<{ id: string | null }>("select obedient.current_user_id() as id");
  if (!rows[0]?.id) throw new Error("Authenticated user required");
  return rows[0].id;
};
const value = (n: string | number | bigint): number => {
  const parsed = BigInt(n);
  if (parsed < 0n || parsed > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Amount overflow");
  return Number(parsed);
};
const locked = async (tx: Executor, userId: string, tenant: string) => {
  const { rows } = await tx.query<{ limit_micros: string; spent_micros: string }>(
    "select limit_micros, spent_micros from obedient.economy_budgets where user_id=$1 and tenant_id=$2 for update",
    [userId, tenant],
  );
  if (!rows[0]) throw new Error("Budget not configured");
  return rows[0];
};
const held = async (tx: Executor, userId: string, tenant: string): Promise<bigint> => {
  const { rows } = await tx.query<{ held: string }>(
    "select coalesce(sum(amount_micros),0)::text as held from obedient.economy_reservations where user_id=$1 and tenant_id=$2",
    [userId,tenant],
  );
  return BigInt(rows[0]?.held ?? "0");
};

export class PgEconomyBudget {
  constructor(private readonly tx: Executor) {}
  async configure(tenant: string, limitMicros: number): Promise<void> {
    const u = await user(this.tx);
    await this.tx.query("insert into obedient.economy_budgets (user_id,tenant_id,limit_micros) values ($1,$2,$3)",[u,identifier(tenant),safe(limitMicros)]);
  }
  async remaining(tenant: string): Promise<number> {
    const u=await user(this.tx);
    const b=await locked(this.tx,u,identifier(tenant));
    const amount=BigInt(b.limit_micros)-BigInt(b.spent_micros)-await held(this.tx,u,tenant);
    return amount>0n?value(amount):0;
  }
  async reserve(tenant: string, reservationId: string, amountMicros: number): Promise<void> {
    const u=await user(this.tx), t=identifier(tenant), id=identifier(reservationId), amount=safe(amountMicros);
    const b=await locked(this.tx,u,t);
    const available=BigInt(b.limit_micros)-BigInt(b.spent_micros)-await held(this.tx,u,t);
    if (BigInt(amount)>available) throw new Error("Budget reservation denied");
    await this.tx.query(
      "insert into obedient.economy_reservations (user_id,tenant_id,reservation_id,amount_micros) values ($1,$2,$3,$4)",
      [u,t,id,amount],
    );
  }
  async settle(tenant: string, reservationId: string, actualMicros: number): Promise<void> {
    const u=await user(this.tx), t=identifier(tenant), id=identifier(reservationId), actual=safe(actualMicros);
    const b=await locked(this.tx,u,t);
    const { rows }=await this.tx.query<{ amount_micros: string }>(
      "select amount_micros from obedient.economy_reservations where user_id=$1 and tenant_id=$2 and reservation_id=$3",
      [u,t,id],
    );
    if (!rows[0]) throw new Error("Unknown budget reservation");
    if (BigInt(b.spent_micros)+BigInt(actual)>BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Spend overflow");
    // Actual provider spend may exceed reserved estimate; record it and block future spend.
    await this.tx.query("update obedient.economy_budgets set spent_micros=spent_micros+$3 where user_id=$1 and tenant_id=$2",[u,t,actual]);
    await this.tx.query("delete from obedient.economy_reservations where user_id=$1 and tenant_id=$2 and reservation_id=$3",[u,t,id]);
  }
  async release(tenant: string, reservationId: string): Promise<void> {
    const u=await user(this.tx),t=identifier(tenant),id=identifier(reservationId);
    await locked(this.tx,u,t);
    const { rows }=await this.tx.query<{ reservation_id: string }>(
      "delete from obedient.economy_reservations where user_id=$1 and tenant_id=$2 and reservation_id=$3 returning reservation_id",
      [u,t,id],
    );
    if (!rows[0]) throw new Error("Unknown budget reservation");
  }
}
