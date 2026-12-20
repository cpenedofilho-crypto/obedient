// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Model } from "../../intelligence-economy/src/index.ts";
import { EconomyReconciliationRequired } from "../../store-postgres/src/economia-execution.ts";
import { type PortasEconomia, processarTarefaEconomica } from "./economia-tarefa.ts";

const scope = { userId: "ana", tenant: "empresa" };
const model: Model = { id: "synthetic", provider: "openai", authorized: true, quality: 8,
  capabilities: ["text"], inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 1_000_000 };
function rig() {
  let state = "queued";
  let balance = 500;
  const events: string[] = [];
  const ports: PortasEconomia = {
    fila: {
      async claim(tenant, now) {
        assert.equal(tenant, scope.tenant);
        if (state !== "queued" || now < 10) return undefined;
        state = "claimed";
        return { tenant, id: "task", dueAt: 10, priority: 1, token: "claim-token" };
      },
      async complete(tenant, id, token) {
        assert.deepEqual([tenant, id, token], [scope.tenant, "task", "claim-token"]);
        assert.equal(state, "claimed");
        events.push("complete");
        state = "completed";
      },
    },
    autorizacao: {
      async reserve(request) {
        assert.deepEqual([request.tenant, request.reservation, request.capability], [scope.tenant, "task", "text"]);
        events.push("reserve");
        balance -= request.usage.input + request.usage.output;
        return model;
      },
      async settle(tenant, reservation, selected, usage) {
        assert.deepEqual([tenant, reservation, selected.id], [scope.tenant, "task", model.id]);
        balance += 288 - usage.input - usage.output;
        events.push("settle");
      },
      async release(tenant, reservation, modelId) {
        assert.deepEqual([tenant, reservation, modelId], [scope.tenant, "task", model.id]);
        balance += 288;
        events.push("release");
      },
    },
    async verificarParada() { return false; },
    async carregar(s, task) {
      assert.deepEqual(s, scope);
      assert.equal(task.id, "task");
      return { prompt: "synthetic", minQuality: 1, maxMicros: 500, usage: { input: 256, output: 32 } };
    },
    async autorizar(s, task, pedido, selected) {
      assert.deepEqual(s, scope);
      assert.equal(task.id, "task");
      assert.equal(pedido.prompt, "synthetic");
      assert.equal(selected.id, model.id);
      events.push("authorize");
      return true;
    },
    async guardarResultado(s, task, result) {
      assert.deepEqual(s, scope);
      assert.equal(task.id, "task");
      assert.equal(result, "ok");
      events.push("persist");
    },
    apiKey: "synthetic-key",
    modelos: [model.id],
    async fetcher(input, init) {
      assert.equal(input, "https://api.openai.com/v1/chat/completions");
      assert.equal(balance, 212);
      assert.equal(JSON.parse(String(init?.body)).max_completion_tokens, 32);
      events.push("dispatch");
      return Response.json({ usage: { prompt_tokens: 12, completion_tokens: 3 }, choices: [{ message: { content: "ok" } }] });
    },
  };
  return { ports, events, state: () => state, balance: () => balance };
}
test("a fresh worker claims one due task and settles before saving and completing", async () => {
  const r = rig();
  assert.equal(await processarTarefaEconomica(scope, 9, r.ports), "vazia");
  const results = await Promise.all([processarTarefaEconomica(scope, 10, r.ports), processarTarefaEconomica(scope, 10, r.ports)]);
  assert.deepEqual(results.sort(), ["concluida", "vazia"]);
  assert.deepEqual(r.events, ["reserve", "authorize", "dispatch", "settle", "persist", "complete"]);
  assert.equal(r.balance(), 485);
  assert.equal(r.state(), "completed");
});
test("revoked authorization releases budget, never dispatches and leaves the claim for review", async () => {
  const r = rig();
  r.ports.autorizar = async () => false;
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /not authorized/);
  assert.deepEqual(r.events, ["reserve", "release"]);
  assert.equal(r.balance(), 500);
  assert.equal(r.state(), "claimed");
  assert.equal(await processarTarefaEconomica(scope, 10, r.ports), "vazia");
});
test("emergency stop before claim leaves task queued; stop before dispatch releases both holds", async () => {
  const r = rig();
  r.ports.verificarParada = async () => true;
  assert.equal(await processarTarefaEconomica(scope, 10, r.ports), "parada");
  assert.equal(r.state(), "queued");
  let checks = 0;
  r.ports.verificarParada = async () => ++checks > 1;
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /not authorized/);
  assert.deepEqual(r.events, ["reserve", "authorize", "release"]);
});
test("denied budget never dispatches", async () => {
  const r = rig();
  r.ports.autorizacao.reserve = async () => { throw new Error("budget denied"); };
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /budget denied/);
  assert.deepEqual(r.events, []);
  assert.equal(r.state(), "claimed");
});
test("uncertain network outcome retains the financial reservation and durable claim", async () => {
  const r = rig();
  r.ports.fetcher = async () => { r.events.push("dispatch"); throw new Error("timeout"); };
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), EconomyReconciliationRequired);
  assert.equal(await processarTarefaEconomica(scope, 10, r.ports), "vazia");
  assert.deepEqual(r.events, ["reserve", "authorize", "dispatch"]);
  assert.equal(r.balance(), 212);
  assert.equal(r.state(), "claimed");
});
test("failed result persistence cannot redispatch a settled charge", async () => {
  const r = rig();
  r.ports.guardarResultado = async () => { throw new Error("database unavailable"); };
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /database unavailable/);
  assert.equal(await processarTarefaEconomica(scope, 10, r.ports), "vazia");
  assert.deepEqual(r.events, ["reserve", "authorize", "dispatch", "settle"]);
  assert.equal(r.balance(), 485);
  assert.equal(r.state(), "claimed");
});
test("cross-tenant claim is rejected before payload or reservation", async () => {
  const r = rig();
  r.ports.fila.claim = async () => ({ tenant: "other", id: "task", priority: 1, dueAt: 10, token: "x" });
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /scope mismatch/);
  assert.deepEqual(r.events, []);
});

test("missing durable payload retains claim without reserving or dispatching", async () => {
  const r = rig();
  r.ports.carregar = async () => null;
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /payload unavailable/);
  assert.equal(r.state(), "claimed");
  assert.equal(r.balance(), 500);
  assert.deepEqual(r.events, []);
  assert.equal(await processarTarefaEconomica(scope, 10, r.ports), "vazia");
});
test("unavailable emergency stop store fails closed before claim", async () => {
  const r = rig();
  r.ports.verificarParada = async () => { throw new Error("stop store unavailable"); };
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /stop store unavailable/);
  assert.equal(r.state(), "queued");
  assert.equal(r.balance(), 500);
  assert.deepEqual(r.events, []);
});
test("policy lookup failure releases reservation without dispatch", async () => {
  const r = rig();
  r.ports.autorizar = async () => { throw new Error("policy unavailable"); };
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /policy unavailable/);
  assert.deepEqual(r.events, ["reserve", "release"]);
  assert.equal(r.balance(), 500);
  assert.equal(r.state(), "claimed");
});

test("invalid user scope fails before claiming or reserving", async () => {
  const r = rig();
  await assert.rejects(processarTarefaEconomica({ ...scope, userId: " " }, 10, r.ports), /Invalid economy scope/);
  assert.equal(r.state(), "queued");
  assert.equal(r.balance(), 500);
  assert.deepEqual(r.events, []);
});
test("emergency stop lookup failure after reservation releases budget", async () => {
  const r = rig();
  let checks = 0;
  r.ports.verificarParada = async () => {
    if (++checks > 1) throw new Error("stop store unavailable");
    return false;
  };
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /stop store unavailable/);
  assert.deepEqual(r.events, ["reserve", "authorize", "release"]);
  assert.equal(r.balance(), 500);
  assert.equal(r.state(), "claimed");
});

test("invalid tenant and clock fail before claiming or reserving", async () => {
  const r = rig();
  let claims = 0;
  r.ports.fila.claim = async () => { claims++; return undefined; };
  await assert.rejects(processarTarefaEconomica({ ...scope, tenant: " " }, 10, r.ports), /Invalid economy scope/);
  for (const clock of [-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(processarTarefaEconomica(scope, clock, r.ports), /Invalid economy scope/);
  }
  assert.equal(claims, 0);
  assert.equal(r.balance(), 500);
  assert.deepEqual(r.events, []);
});
test("completion failure after durable result does not replay paid dispatch", async () => {
  const r = rig();
  r.ports.fila.complete = async () => { throw new Error("completion unavailable"); };
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /completion unavailable/);
  assert.equal(await processarTarefaEconomica(scope, 10, r.ports), "vazia");
  assert.deepEqual(r.events, ["reserve", "authorize", "dispatch", "settle", "persist"]);
  assert.equal(r.balance(), 485);
  assert.equal(r.state(), "claimed");
});

test("payload exceeding reserved input ceiling releases budget before dispatch", async () => {
  const r = rig();
  r.ports.carregar = async () => ({
    prompt: "é".repeat(100), minQuality: 1, maxMicros: 500,
    usage: { input: 256, output: 32 },
  });
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /token ceiling rejected/);
  assert.deepEqual(r.events, ["reserve", "release"]);
  assert.equal(r.balance(), 500);
  assert.equal(r.state(), "claimed");
});
test("model outside official adapter allowlist releases budget without dispatch", async () => {
  const r = rig();
  r.ports.modelos = ["different-model"];
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /Unauthorized OpenAI model/);
  assert.deepEqual(r.events, ["reserve", "release"]);
  assert.equal(r.balance(), 500);
  assert.equal(r.state(), "claimed");
});

test("invalid or premature queue claims never load payload or reserve budget", async () => {
  for (const patch of [{ id: " " }, { token: " " }, { dueAt: 11 }, { dueAt: NaN }, { dueAt: -1 }]) {
    const r = rig();
    r.ports.fila.claim = async () => ({ tenant: scope.tenant, id: "task", priority: 1, dueAt: 10, token: "x", ...patch });
    r.ports.carregar = async () => { throw new Error("unexpected payload lookup"); };
    await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /Invalid economy claim/);
    assert.deepEqual(r.events, []);
    assert.equal(r.balance(), 500);
  }
});

test("authorization must explicitly return true before any paid dispatch", async () => {
  const r = rig();
  r.ports.autorizar = async () => undefined as unknown as boolean;
  await assert.rejects(processarTarefaEconomica(scope, 10, r.ports), /not authorized/);
  assert.deepEqual(r.events, ["reserve", "release"]);
  assert.equal(r.balance(), 500);
  assert.equal(r.state(), "claimed");
});

test("ambiguous emergency stop response fails closed before claim", async () => {
  const r = rig();
  r.ports.verificarParada = async () => undefined as unknown as boolean;
  assert.equal(await processarTarefaEconomica(scope, 10, r.ports), "parada");
  assert.equal(r.state(), "queued");
  assert.deepEqual(r.events, []);
  assert.equal(r.balance(), 500);
});
