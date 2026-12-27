// SPDX-License-Identifier: AGPL-3.0-only
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { bancoDeTeste, type BancoDeTeste } from "./banco-de-teste.ts";
import { comoUsuario } from "./sessao.ts";
import { PgEconomyBudget } from "./economia.ts";
import { PgEconomyQuota } from "./economia-quota.ts";
import { executeEconomy } from "./economia-execution.ts";
import { EconomyAuthorization } from "./economia-authorization.ts";
import type { Model } from "../../intelligence-economy/src/index.ts";

let banco: BancoDeTeste;
before(async () => { banco = await bancoDeTeste(); });
after(async () => { await banco?.fechar(); });
const model: Model = { id: "m", provider: "official", authorized: true, quality: 8, capabilities: ["text"], inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000 };
const request = { tenant: "a", reservation: "same", capability: "text", minQuality: 5, usage: { input: 10, output: 0 }, maxMicros: 10 };
async function configure(user: string, tenant: string, budget: number, quota: number) {
  await comoUsuario(banco.db, user, async tx => {
    await new PgEconomyBudget(tx).configure(tenant, budget);
    await new PgEconomyQuota(tx).configure(tenant, model.id, quota, 600000);
  });
}
async function balances(user: string, tenant: string) {
  return comoUsuario(banco.db, user, async tx => [
    await new PgEconomyBudget(tx).remaining(tenant),
    await new PgEconomyQuota(tx).remaining(tenant, model.id),
  ]);
}
test("concurrent authorization cannot oversubscribe either limit", async () => {
  const user = "economy-race";
  await configure(user, "a", 25, 20);
  const auth = new EconomyAuthorization(banco.db, user, [model]);
  const results = await Promise.allSettled(Array.from({length: 5}, (_, i) => auth.reserve({...request, reservation: String(i)})));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 2);
  assert.deepEqual(await balances(user, "a"), [5, 0]);
  assert.equal((await auth.pending("a")).length, 2);
});
test("duplicate concurrent reservation rolls back and cannot cross user or tenant", async () => {
  const user = "economy-isolation";
  const other = "economy-isolation-other";
  await configure(user, "a", 100, 100);
  await configure(user, "b", 100, 100);
  await configure(other, "a", 100, 100);
  const auth = new EconomyAuthorization(banco.db, user, [model]);
  const outsider = new EconomyAuthorization(banco.db, other, [model]);
  const results = await Promise.allSettled([auth.reserve(request), auth.reserve(request)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.deepEqual(await balances(user, "a"), [90, 90]);
  await assert.rejects(outsider.settle("a", "same", model, request.usage), /Unknown or finalized/);
  await assert.rejects(auth.release("b", "same", model.id), /Unknown or finalized/);
  assert.deepEqual(await balances(other, "a"), [100, 100]);
  assert.deepEqual(await balances(user, "b"), [100, 100]);
  await outsider.reserve(request);
  await auth.reserve({...request, tenant: "b"});
  await auth.settle("a", "same", model, {input: 4, output: 0});
  assert.deepEqual(await balances(user, "a"), [96, 96]);
  assert.deepEqual(await balances(other, "a"), [90, 90]);
  assert.deepEqual(await balances(user, "b"), [90, 90]);
});

test("executor dispatches only once with concurrent database-backed duplicate reservations", async () => {
  const user = "economy-executor-race";
  await configure(user, "a", 100, 100);
  const auth = new EconomyAuthorization(banco.db, user, [model]);
  let dispatched = 0;
  const providers = new Map([["official", { execute: async () => {
    dispatched++;
    return { result: "ok", usage: { input: 4, output: 0 } };
  }}]]);
  // Paid dispatch requires a positive hard output ceiling; keep the reservation
  // at ten units so the existing budget and quota assertions remain meaningful.
  const dispatchRequest = { ...request, usage: { input: 9, output: 1 } };
  const results = await Promise.allSettled([
    executeEconomy(auth, providers, dispatchRequest),
    executeEconomy(auth, providers, dispatchRequest),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(dispatched, 1);
  assert.deepEqual(await balances(user, "a"), [96, 96]);
  assert.equal((await auth.pending("a")).length, 0);
});
