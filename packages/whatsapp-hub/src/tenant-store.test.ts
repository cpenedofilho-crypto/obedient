import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Database } from "../../store-postgres/src/db.js";
import { TenantInbox } from "./tenant-store.js";

test("trusted registry and transaction-local context isolate mixed tenant writes", async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../sql/inbox.sql", import.meta.url), "utf8"));
    await db.exec("insert into whatsapp_hub.bindings values ('a','w1','p1'),('b','w2','p2'); create role hub_runtime nologin; grant usage on schema whatsapp_hub to hub_runtime; grant select on whatsapp_hub.bindings to hub_runtime; grant select,insert on whatsapp_hub.inbox to hub_runtime; set role hub_runtime");
    const database: Database = {
      query: (sql, params) => db.query(sql, params),
      exec: sql => db.exec(sql),
      transaction: fn => db.transaction(tx => fn({query: (sql, params) => tx.query(sql, params), exec: sql => tx.exec(sql)})),
    };
    const a = {tenantId:"a",wabaId:"w1",phoneId:"p1",messageId:"m",sender:"synthetic",timestamp:"1",kind:"text"};
    const b = {...a,tenantId:"b",wabaId:"w2",phoneId:"p2"};
    const stale = {...a,phoneId:"missing"};
    const store = new TenantInbox(database,[a,b,stale]);
    assert.equal(await store.insertOnce(a),true);
    assert.equal(await store.insertOnce(b),true);
    assert.equal(await store.insertOnce(a),false);
    await assert.rejects(store.insertOnce({...a,tenantId:"b"}), /Unauthorized/);
    await assert.rejects(store.insertOnce(stale), /Inactive/);
    assert.equal((await db.query("select * from whatsapp_hub.inbox")).rows.length,0);
    assert.equal((await db.query("select * from whatsapp_hub.bindings")).rows.length,0);
    assert.equal(await store.insertOnce({...b,messageId:"next"}),true);
    assert.equal((await db.query("select * from whatsapp_hub.inbox")).rows.length,0);
  } finally { await db.close(); }
});
