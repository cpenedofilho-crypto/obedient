import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Database } from "../../store-postgres/src/db.js";
import { postgresBindingResolver } from "./binding-resolver.js";

test("router sees new bindings without restart and cannot access inbox", async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../sql/inbox.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../sql/routing-role.sql", import.meta.url), "utf8"));
    const database: Database = {
      query: (sql, params) => db.query(sql, params),
      exec: sql => db.exec(sql),
      transaction: fn => db.transaction(tx => fn({query: (sql, params) => tx.query(sql, params), exec: sql => tx.exec(sql)})),
    };
    const resolve = postgresBindingResolver(database);
    await db.exec("set role whatsapp_hub_router");
    assert.deepEqual(await resolve("123","456"), []);
    await db.exec("reset role");
    await db.exec("insert into whatsapp_hub.bindings values ('a','123','456'), ('b','789','999')");
    await db.exec("set role whatsapp_hub_router");
    assert.deepEqual(await resolve("123","456"), [{tenantId:"a",wabaId:"123",phoneId:"456"}]);
    assert.deepEqual(await resolve("789","456"), []);
    assert.deepEqual(await resolve("789","999"), [{tenantId:"b",wabaId:"789",phoneId:"999"}]);
    assert.deepEqual(await resolve("invalid","456"), []);
    assert.equal((await db.query("select * from whatsapp_hub.bindings")).rows.length,0);
    await assert.rejects(db.query("select * from whatsapp_hub.inbox"));
    await assert.rejects(db.query("insert into whatsapp_hub.bindings values ('a','123','888')"));
    await db.exec("reset role");
    await db.exec("delete from whatsapp_hub.bindings where phone_id='456'");
    await db.exec("set role whatsapp_hub_router");
    assert.deepEqual(await resolve("123","456"), []);
  } finally { await db.close(); }
});
