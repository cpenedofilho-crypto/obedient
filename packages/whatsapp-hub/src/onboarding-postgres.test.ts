import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Database } from "../../store-postgres/src/db.js";
import { createPostgresOnboarding } from "./onboarding-postgres.js";

test("verified onboarding persists only authorized numbers and never transfers ownership", async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../sql/inbox.sql", import.meta.url), "utf8"));
    await db.exec("create role hub_onboard nologin; grant usage on schema whatsapp_hub to hub_onboard; grant select,insert on whatsapp_hub.bindings to hub_onboard; set role hub_onboard");
    const database: Database = {
      query: (sql, params) => db.query(sql, params),
      exec: sql => db.exec(sql),
      transaction: fn => db.transaction(tx => fn({query: (sql, params) => tx.query(sql, params), exec: sql => tx.exec(sql)})),
    };
    let requests = 0;
    const service = createPostgresOnboarding({
      db: database,
      authorize: async (actor, tenant) => actor === tenant,
      graphVersion: "v23.0",
      resolveToken: async () => "synthetic-token",
      request: async () => {
        requests++;
        return Response.json({data:[{id:"456"}]});
      },
    });
    const binding = {tenantId:"a",wabaId:"123",phoneId:"456"};
    assert.equal(await service.register("b",binding),"denied");
    assert.equal(requests,0);
    assert.equal(await service.register("a",{...binding,phoneId:"999"}),"denied");
    assert.equal(await service.register("a",binding),"registered");
    assert.equal(await service.register("b",{...binding,tenantId:"b"}),"conflict");
    assert.equal((await db.query("select * from whatsapp_hub.bindings")).rows.length,0);
    await db.exec("reset role");
    assert.deepEqual((await db.query("select tenant_id,phone_id from whatsapp_hub.bindings")).rows,
      [{tenant_id:"a",phone_id:"456"}]);
  } finally { await db.close(); }
});
