// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { bancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { AutenticadorDeTeste } from "./autenticador-de-teste.ts";
import { COOKIE, criarApi, lerCookie, type Pedido } from "./api.ts";
import { Passkeys } from "./passkeys.ts";

test("WhatsApp onboarding uses authenticated actor and rejects unsafe requests", async () => {
  const banco = await bancoDeTeste();
  try {
    const origin = "https://obedient.exemplo.test";
    const rpId = "obedient.exemplo.test";
    const clock = new ManualClock(new Date("2026-11-03T12:00:00Z"));
    const cfg = { rpName: "OBEDIENT", rpId, origin };
    const calls: unknown[] = [];
    let outcome: "registered" | "denied" | "conflict" = "registered";
    let fail = false;
    const api = criarApi(banco.db, { ...cfg, whatsappOnboarding: {
      async register(actorId, binding) {
        calls.push({ actorId, binding });
        if (fail) throw new Error("synthetic-private-detail");
        return outcome;
      }
    } }, clock);
    const post = (path: string, body: unknown, token?: string, extra: Record<string,string> = {}): Pedido => ({
      method: "POST", path, body: JSON.stringify(body),
      headers: { origin, "x-obedient": "1", "content-type": "application/json",
        ...(token ? { cookie: COOKIE + "=" + token } : {}), ...extra }
    });
    const actor = "whatsapp-test-actor";
    const { codigo } = await Passkeys.criarConvite(banco.db, actor, clock);
    const aut = new AutenticadorDeTeste(origin, rpId);
    const options = await api(post("/api/convite/opcoes", { codigo }));
    assert.equal(options.status, 200);
    const login = await api(post("/api/convite/concluir", { codigo, resposta: aut.cadastrar(JSON.parse(options.body)) }));
    assert.equal(login.status, 200);
    const token = lerCookie(login.headers["set-cookie"]?.split(";")[0], COOKIE);
    assert.ok(token);
    const path = "/api/whatsapp/numbers";
    const binding = { tenantId: "synthetic-tenant", wabaId: "123", phoneId: "456" };
    assert.equal((await api(post(path, binding))).status, 401);
    assert.equal((await api(post(path, binding, token, { origin: "https://foreign.test" }))).status, 403);
    assert.equal((await api(post(path, binding, token, { "x-obedient": "" }))).status, 403);
    assert.equal((await api(post(path, { ...binding, phoneId: "invalid" }, token))).status, 400);
    assert.equal((await criarApi(banco.db, cfg, clock)(post(path, binding, token))).status, 404);
    assert.equal(calls.length, 0);
    assert.equal((await api(post(path, { ...binding, actorId: "forged" }, token))).status, 200);
    assert.deepEqual(calls, [{ actorId: actor, binding }]);
    outcome = "denied";
    assert.equal((await api(post(path, binding, token))).status, 403);
    outcome = "conflict";
    assert.equal((await api(post(path, binding, token))).status, 409);
    fail = true;
    const error = await api(post(path, binding, token));
    assert.equal(error.status, 503);
    assert.ok(!error.body.includes("synthetic-private-detail"));
  } finally {
    await banco.fechar();
  }
});
