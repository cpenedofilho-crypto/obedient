// SPDX-License-Identifier: AGPL-3.0-only
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { bancoDeTeste, type BancoDeTeste } from "./banco-de-teste.ts";
import { comoUsuario } from "./sessao.ts";
import { PgEconomyBudget } from "./economia.ts";
import { PgEconomyQuota } from "./economia-quota.ts";
import { EconomyAuthorization } from "./economia-authorization.ts";
import { executeEconomy, EconomyReconciliationRequired, EconomyUsageLimitExceeded } from "./economia-execution.ts";
import { openAITextProvider } from "./economia-openai.ts";
import type { Model } from "../../intelligence-economy/src/index.ts";

let db: BancoDeTeste;
before(async () => { db = await bancoDeTeste(); });
after(async () => { await db?.fechar(); });
const model: Model = { id: "test-model", provider: "openai", authorized: true, quality: 8,
  capabilities: ["text"], inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 1_000_000 };
const request = { tenant: "synthetic", reservation: "r1", capability: "text", minQuality: 0,
  maxMicros: 500, usage: { input: 256, output: 32 } };

async function rig(actor: string, fake: () => Response | Promise<Response>) {
  await comoUsuario(db.db, actor, async tx => {
    await new PgEconomyBudget(tx).configure(request.tenant, 500);
    await new PgEconomyQuota(tx).configure(request.tenant, model.id, 1_000, 600_000);
  });
  const auth = new EconomyAuthorization(db.db, actor, [model]);
  const count = { fetch: 0, release: 0, settle: 0 };
  const fetcher: typeof fetch = async () => { count.fetch++; return fake(); };
  const providers = new Map([["openai", openAITextProvider({
    apiKey: "synthetic-key", prompt: "Olá", allowedModels: [model.id], fetcher,
  })]]);
  const execute = (input = request) => executeEconomy({
    reserve: auth.reserve.bind(auth),
    release: async (...args) => { count.release++; await auth.release(...args); },
    settle: async (...args) => { count.settle++; await auth.settle(...args); },
  }, providers, input);
  const ledger = () => comoUsuario(db.db, actor, async tx => ({
    budget: await new PgEconomyBudget(tx).remaining(request.tenant),
    quota: await new PgEconomyQuota(tx).remaining(request.tenant, model.id),
    executions: (await tx.query<{ state: string }>("select state from obedient.economy_executions")).rows.map(r => r.state),
  }));
  return { execute, count, ledger };
}

test("local UTF-8 rejection never dispatches and releases both holds exactly once", async () => {
  const r = await rig("econ-preflight", () => { throw new Error("unexpected fetch"); });
  const err = await r.execute({ ...request, usage: { input: 131, output: 32 } }).catch(e => e);
  assert.deepEqual(r.count, { fetch: 0, release: 1, settle: 0 });
  assert.match(String(err), /OpenAI token ceiling rejected/);
  assert.deepEqual(await r.ledger(), { budget: 500, quota: 1_000, executions: ["released"] });
});

for (const [name, reply] of [
  ["timeout", () => { throw new Error("synthetic timeout"); }],
  ["missing usage", () => Response.json({ choices: [] })],
] as const) {
  test("uncertain dispatched outcome is retained without retries: " + name, async () => {
    const r = await rig("econ-uncertain-" + name.replaceAll(" ", "-"), reply);
    await assert.rejects(r.execute(), EconomyReconciliationRequired);
    await assert.rejects(r.execute());
    assert.deepEqual(r.count, { fetch: 1, release: 0, settle: 0 });
    assert.deepEqual(await r.ledger(), { budget: 212, quota: 712, executions: ["pending"] });
  });
}

test("request over budget does not dispatch or touch the balance", async () => {
  const r = await rig("econ-no-funds", () => { throw new Error("unexpected fetch"); });
  await assert.rejects(r.execute({ ...request, maxMicros: 287 }));
  assert.deepEqual(r.count, { fetch: 0, release: 0, settle: 0 });
  assert.deepEqual(await r.ledger(), { budget: 500, quota: 1_000, executions: [] });
});

test("confirmed usage settles once and duplicated execution never redispatches", async () => {
  const r = await rig("econ-confirmed", () => Response.json({
    usage: { prompt_tokens: 12, completion_tokens: 3 },
    choices: [{ message: { content: "ok" } }],
  }));
  assert.equal(await r.execute(), "ok");
  await assert.rejects(r.execute());
  assert.deepEqual(r.count, { fetch: 1, release: 0, settle: 1 });
  assert.deepEqual(await r.ledger(), { budget: 485, quota: 985, executions: ["settled"] });
});

test("concurrent duplicate OpenAI execution dispatches at most once", async () => {
  const r = await rig("econ-concurrent-openai", () => Response.json({
    usage: { prompt_tokens: 12, completion_tokens: 3 },
    choices: [{ message: { content: "ok" } }],
  }));
  const outcomes = await Promise.allSettled([r.execute(), r.execute()]);
  assert.equal(outcomes.filter(o => o.status === "fulfilled").length, 1);
  assert.deepEqual(r.count, { fetch: 1, release: 0, settle: 1 });
  assert.deepEqual(await r.ledger(), { budget: 485, quota: 985, executions: ["settled"] });
});

test("identical tenant and reservation identifiers remain isolated across actors", async () => {
  const reply = () => Response.json({
    usage: { prompt_tokens: 12, completion_tokens: 3 },
    choices: [{ message: { content: "ok" } }],
  });
  const a = await rig("econ-isolation-a", reply);
  const b = await rig("econ-isolation-b", reply);
  assert.deepEqual(await Promise.all([a.execute(), b.execute()]), ["ok", "ok"]);
  await assert.rejects(a.execute());
  await assert.rejects(b.execute());
  for (const r of [a, b]) {
    assert.deepEqual(r.count, { fetch: 1, release: 0, settle: 1 });
    assert.deepEqual(await r.ledger(), { budget: 485, quota: 985, executions: ["settled"] });
  }
});

test("confirmed over-ceiling usage is charged and never redispatched", async () => {
  const r = await rig("econ-over-ceiling", () => Response.json({
    usage: { prompt_tokens: 12, completion_tokens: 33 },
    choices: [{ message: { content: "unexpected" } }],
  }));
  await assert.rejects(r.execute(), EconomyUsageLimitExceeded);
  await assert.rejects(r.execute());
  assert.deepEqual(r.count, { fetch: 1, release: 0, settle: 1 });
  assert.deepEqual(await r.ledger(), { budget: 455, quota: 955, executions: ["settled"] });
});
