// SPDX-License-Identifier: AGPL-3.0-only
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { systemClock } from "@obedient/core";
import { PgEconomyBudget, PgEconomyQuota, PgEconomyScheduler, comoUsuario } from "@obedient/store-postgres";
import { bancoDeTeste, type BancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { agendarMissoes } from "./agendador.ts";
import { type ConfigEconomiaAgendada, processarEconomiaAgendada } from "./economia-runtime.ts";

let banco: BancoDeTeste;
before(async () => { banco = await bancoDeTeste(); });
after(async () => { await banco?.fechar(); });
const tenant = "synthetic";
const modelId = "test-text";
async function preparar(userId: string) {
  await comoUsuario(banco.db, userId, async tx => {
    await new PgEconomyBudget(tx).configure(tenant, 500);
    await new PgEconomyQuota(tx).configure(tenant, modelId, 1_000, 600_000);
  });
  await new PgEconomyScheduler(banco.db, userId).enqueue({ id: "job-1", tenant, priority: 1, dueAt: 0 });
}
function config(userId: string) {
  let calls = 0;
  const results: string[] = [];
  const cfg: ConfigEconomiaAgendada = {
    escopos: [{ userId, tenant }],
    apiKey: "synthetic-key",
    catalogo: [{ id: modelId, provider: "openai", authorized: true, quality: 8,
      capabilities: ["text"], inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 1_000_000 }],
    async carregar(scope, task) {
      assert.deepEqual(scope, { userId, tenant });
      assert.equal(task.id, "job-1");
      return { prompt: "texto sintético", minQuality: 1, maxMicros: 500, usage: { input: 256, output: 32 } };
    },
    async autorizar(scope, task) {
      return scope.userId === userId && scope.tenant === tenant && task.id === "job-1";
    },
    async guardarResultado(scope, task, text) {
      assert.equal(scope.userId, userId);
      assert.equal(task.id, "job-1");
      results.push(text);
    },
    async fetcher() {
      calls++;
      return Response.json({ usage: { prompt_tokens: 12, completion_tokens: 3 }, choices: [{ message: { content: "ok" } }] });
    },
  };
  return { cfg, results, calls: () => calls };
}
async function ledger(userId: string) {
  return comoUsuario(banco.db, userId, async tx => ({
    budget: await new PgEconomyBudget(tx).remaining(tenant),
    quota: await new PgEconomyQuota(tx).remaining(tenant, modelId),
    tasks: (await tx.query<{state: string}>("select state from obedient.economy_tasks")).rows.map(r => r.state),
    executions: (await tx.query<{state: string}>("select state from obedient.economy_executions")).rows.map(r => r.state),
  }));
}
test("existing server scheduler processes configured durable economy queue exactly once", async () => {
  const userId = "runtime-queue";
  await preparar(userId);
  const r = config(userId);
  const scheduled = agendarMissoes({
    db: banco.db, clock: systemClock, executar: async () => { throw new Error("unexpected mission"); },
    log: () => {}, economia: r.cfg, intervaloMs: 60_000,
  });
  try {
    await scheduled.volta();
    await scheduled.volta();
  } finally { scheduled.parar(); }
  assert.equal(r.calls(), 1);
  assert.deepEqual(r.results, ["ok"]);
  assert.deepEqual(await ledger(userId), { budget: 485, quota: 985, tasks: ["completed"], executions: ["settled"] });
});
test("durable queue survives worker recreation, rejects other tenants and concurrent duplicate calls", async () => {
  const userId = "runtime-concurrent";
  await preparar(userId);
  const r = config(userId);
  await assert.rejects(async () => processarEconomiaAgendada(banco.db, { userId, tenant: "other" }, 1, r.cfg), /scope not configured/);
  await assert.rejects(async () => processarEconomiaAgendada(banco.db, { userId: "other-user", tenant }, 1, r.cfg), /scope not configured/);
  const outcomes = await Promise.all([
    processarEconomiaAgendada(banco.db, { userId, tenant }, 1, r.cfg),
    processarEconomiaAgendada(banco.db, { userId, tenant }, 1, r.cfg),
  ]);
  assert.deepEqual(outcomes.sort(), ["concluida", "vazia"]);
  assert.equal(r.calls(), 1);
  assert.deepEqual(await ledger(userId), { budget: 485, quota: 985, tasks: ["completed"], executions: ["settled"] });
});
test("live authorization denial leaves claim retained and releases both persistent holds", async () => {
  const userId = "runtime-revoked";
  await preparar(userId);
  const r = config(userId);
  r.cfg.autorizar = async () => false;
  await assert.rejects(processarEconomiaAgendada(banco.db, { userId, tenant }, 1, r.cfg), /not authorized/);
  assert.equal(await processarEconomiaAgendada(banco.db, { userId, tenant }, 1, r.cfg), "vazia");
  assert.equal(r.calls(), 0);
  assert.deepEqual(await ledger(userId), { budget: 500, quota: 1000, tasks: ["claimed"], executions: ["released"] });
});

test("server scheduler without opt-in leaves economy tasks untouched", async () => {
  const userId = "runtime-disabled";
  await preparar(userId);
  const scheduled = agendarMissoes({
    db: banco.db, clock: systemClock, executar: async () => { throw new Error("unexpected mission"); },
    log: () => {}, intervaloMs: 60_000,
  });
  try { await scheduled.volta(); } finally { scheduled.parar(); }
  assert.deepEqual(await ledger(userId), { budget: 500, quota: 1000, tasks: ["queued"], executions: [] });
});

test("result persistence failure retains settled claim and never repeats paid dispatch", async () => {
  const userId = "runtime-persistence-failure";
  await preparar(userId);
  const r = config(userId);
  r.cfg.guardarResultado = async () => { throw new Error("synthetic persistence failure"); };
  await assert.rejects(processarEconomiaAgendada(banco.db, { userId, tenant }, 1, r.cfg), /synthetic persistence failure/);
  assert.equal(await processarEconomiaAgendada(banco.db, { userId, tenant }, 1, r.cfg), "vazia");
  assert.equal(r.calls(), 1);
  assert.deepEqual(await ledger(userId), { budget: 485, quota: 985, tasks: ["claimed"], executions: ["settled"] });
});

test("two opted-in users sharing tenant and task id settle independently under concurrency", async () => {
  const first = "runtime-shared-first";
  const second = "runtime-shared-second";
  await preparar(first);
  await preparar(second);
  const a = config(first);
  const b = config(second);
  const outcomes = await Promise.all([
    processarEconomiaAgendada(banco.db, { userId: first, tenant }, 1, a.cfg),
    processarEconomiaAgendada(banco.db, { userId: second, tenant }, 1, b.cfg),
  ]);
  assert.deepEqual(outcomes, ["concluida", "concluida"]);
  assert.equal(a.calls(), 1);
  assert.equal(b.calls(), 1);
  assert.deepEqual(a.results, ["ok"]);
  assert.deepEqual(b.results, ["ok"]);
  for (const userId of [first, second]) {
    assert.deepEqual(await ledger(userId), { budget: 485, quota: 985, tasks: ["completed"], executions: ["settled"] });
  }
});

test("unconfigured provider cannot claim tasks or reserve funds", async () => {
  const userId = "runtime-provider-disabled";
  await preparar(userId);
  const r = config(userId);
  const scope = { userId, tenant };
  await assert.rejects(async () => processarEconomiaAgendada(banco.db, scope, 1,
    { ...r.cfg, apiKey: " " }), /provider not configured/);
  await assert.rejects(async () => processarEconomiaAgendada(banco.db, scope, 1,
    { ...r.cfg, catalogo: r.cfg.catalogo.map(m => ({ ...m, authorized: false })) }), /provider not configured/);
  assert.equal(r.calls(), 0);
  assert.deepEqual(r.results, []);
  assert.deepEqual(await ledger(userId), { budget: 500, quota: 1000, tasks: ["queued"], executions: [] });
});
