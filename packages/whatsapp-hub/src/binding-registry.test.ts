import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Database } from "../../store-postgres/src/db.js";
import { PostgresBindingRegistry } from "./binding-registry.js";

test("number claim is unique across tenants and context does not leak", async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../sql/inbox.sql", import.meta.url), "utf8"));
    await db.exec("create role hub_claim nologin; grant usage on schema whatsapp_hub to hub_claim; grant select,insert on whatsapp_hub.bindings to hub_claim; set role hub_claim");
    const database: Database = {
      query: (sql, params) => db.query(sql, params),
      exec: sql => db.exec(sql),
      transaction: fn => db.transaction(tx => fn({query: (sql, params) => tx.query(sql, params), exec: sql => tx.exec(sql)})),
    };
    const registry = new PostgresBindingRegistry(database);
    const a = {tenantId:"a",wabaId:"123",phoneId:"456"};
    assert.equal(await registry.claim(a),true);
    assert.equal(await registry.claim({...a,tenantId:"b"}),false);
    assert.equal(await registry.claim(a),false);
    assert.equal(await registry.claim({...a,phoneId:"invalid"}),false);
    assert.equal(await registry.claim({...a,tenantId:"b",phoneId:"789"}),true);
    assert.equal((await db.query("select * from whatsapp_hub.bindings")).rows.length,0);
    await assert.rejects(db.query("insert into whatsapp_hub.bindings values ('a','123','999')"));
    await db.exec("reset role");
    assert.deepEqual((await db.query("select tenant_id,phone_id from whatsapp_hub.bindings order by phone_id")).rows,
      [{tenant_id:"a",phone_id:"456"},{tenant_id:"b",phone_id:"789"}]);
  } finally { await db.close(); }
});
