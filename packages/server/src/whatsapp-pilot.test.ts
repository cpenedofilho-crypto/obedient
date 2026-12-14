// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { ManualClock } from "@obedient/core";
import { PGlite } from "@electric-sql/pglite";
import { dePglite } from "../../store-postgres/src/banco-de-teste.ts";
import { migrate } from "../../store-postgres/src/migrate.ts";
import type { Database } from "../../store-postgres/src/db.js";
import { postgresBindingResolver } from "../../whatsapp-hub/src/binding-resolver.js";
import { createPostgresOnboarding } from "../../whatsapp-hub/src/onboarding-postgres.js";
import { createReceiver } from "../../whatsapp-hub/src/receiver.js";
import { AutenticadorDeTeste } from "./autenticador-de-teste.ts";
import { criarApi } from "./api.ts";
import { PUBLICO, servidorHttp } from "./http.ts";
import { Passkeys } from "./passkeys.ts";

test("synthetic WhatsApp pilot: authenticated registration feeds a deduplicated HTTP inbox", async () => {
  const lite = new PGlite();
  const db = dePglite(lite);
  const origin = "https://obedient.exemplo.test";
  const rpId = "obedient.exemplo.test";
  const clock = new ManualClock(new Date("2026-11-03T12:00:00Z"));
  const actorId = "whatsapp-pilot-operator";
  const binding = { tenantId: "synthetic-school", wabaId: "123", phoneId: "456" };
  const configSecret = "synthetic-hub-test";
  try {
    await migrate(db);
    for (const file of ["inbox.sql", "routing-role.sql", "router-guard-upgrade.sql"]) {
      await db.exec(await readFile(new URL("../../whatsapp-hub/sql/" + file, import.meta.url), "utf8"));
    }
    // Database roles are local to the disposable PGlite fixture used for this test.
    await db.exec("create role hub_pilot_runtime nologin; grant usage on schema whatsapp_hub to hub_pilot_runtime; grant select,insert on whatsapp_hub.bindings,whatsapp_hub.inbox to hub_pilot_runtime");
    const scoped = (role: "whatsapp_hub_router" | "hub_pilot_runtime"): Database => ({
      query: () => { throw new Error("transaction required"); },
      exec: () => { throw new Error("transaction required"); },
      transaction: fn => db.transaction(async tx => {
        await tx.exec("set local role " + role);
        return fn(tx);
      }),
    });
    const runtime = scoped("hub_pilot_runtime");
    let providerChecks = 0;
    const onboarding = createPostgresOnboarding({
      db: runtime,
      authorize: async (actor, tenant) => actor === actorId && tenant === binding.tenantId,
      graphVersion: "v23.0",
      resolveToken: async () => "synthetic-token",
      request: async (input, init) => {
        providerChecks++;
        assert.equal(new URL(String(input)).hostname, "graph.facebook.com");
        assert.equal(init?.method, "GET");
        return Response.json({ data: [{ id: binding.phoneId }] });
      },
    });
    const receiver = createReceiver({
      appSecret: configSecret, verifyToken: "synthetic-verification", db: runtime,
      bindings: postgresBindingResolver(scoped("whatsapp_hub_router")),
    });
    const api = criarApi(db, { rpName: "OBEDIENT", rpId, origin, whatsappOnboarding: onboarding }, clock);
    const server = servidorHttp(api, PUBLICO, receiver);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const base = "http://127.0.0.1:" + address.port;
      const post = (path: string, body: unknown, cookie?: string) => fetch(base + path, {
        method: "POST", body: JSON.stringify(body),
        headers: { origin, "x-obedient": "1", "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      });
      const { codigo } = await Passkeys.criarConvite(db, actorId, clock);
      const options = await post("/api/convite/opcoes", { codigo });
      assert.equal(options.status, 200);
      const aut = new AutenticadorDeTeste(origin, rpId);
      const login = await post("/api/convite/concluir", { codigo, resposta: aut.cadastrar(await options.json()) });
      assert.equal(login.status, 200);
      const cookie = login.headers.get("set-cookie")?.split(";")[0];
      assert.ok(cookie);
      const register = () => post("/api/whatsapp/numbers", binding, cookie);
      assert.equal((await register()).status, 200);
      assert.equal((await register()).status, 409);
      assert.equal(providerChecks, 2);
      assert.deepEqual((await db.query("select tenant_id, waba_id, phone_id from whatsapp_hub.bindings")).rows, [
        { tenant_id: binding.tenantId, waba_id: binding.wabaId, phone_id: binding.phoneId },
      ]);

      const body = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: binding.wabaId, changes: [{ field: "messages", value: {
          metadata: { phone_number_id: binding.phoneId },
          messages: [{ id: "synthetic-message", from: "synthetic-sender", timestamp: "1", type: "text", text: { body: "synthetic hello" } }],
        } }] }],
      });
      const sig = "sha256=" + createHmac("sha256", configSecret).update(body).digest("hex");
      const receive = () => fetch(base + "/api/whatsapp/webhook", { method: "POST", body, headers: { "x-hub-signature-256": sig } });
      assert.equal((await receive()).status, 200);
      assert.equal((await receive()).status, 200);
      assert.deepEqual((await db.query("select tenant_id, phone_id, message_id, text_body from whatsapp_hub.inbox")).rows, [
        { tenant_id: binding.tenantId, phone_id: binding.phoneId, message_id: "synthetic-message", text_body: "synthetic hello" },
      ]);
      assert.equal(providerChecks, 2, "inbound never makes a provider call");
    } finally {
      server.close();
      await once(server, "close");
    }
  } finally {
    await lite.close();
  }
});
