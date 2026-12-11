import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { PostgresInbox } from "./postgres.js";

test("database deduplicates and enforces tenant isolation", async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../sql/inbox.sql", import.meta.url), "utf8"));
    await db.exec("insert into whatsapp_hub.bindings values ('a','w1','p1'),('b','w2','p2'); create role hub_test nologin; grant usage on schema whatsapp_hub to hub_test; grant select on whatsapp_hub.bindings to hub_test; grant select,insert on whatsapp_hub.inbox to hub_test; set role hub_test");
    const store = new PostgresInbox(db);
    const a = {tenantId:"a",wabaId:"w1",phoneId:"p1",messageId:"m",sender:"synthetic",timestamp:"1",kind:"text",textBody:"synthetic A"};
    const b = {...a,tenantId:"b",wabaId:"w2",phoneId:"p2",textBody:"synthetic B"};
    await db.exec("set whatsapp_hub.tenant_id = 'a'");
    assert.equal(await store.insertOnce(a),true);
    assert.equal(await store.insertOnce({...a,textBody:"replay"}),false);
    assert.deepEqual((await db.query("select text_body from whatsapp_hub.inbox")).rows,[{text_body:"synthetic A"}]);
    await assert.rejects(store.insertOnce(b));
    await assert.rejects(store.insertOnce({...a,phoneId:"p2",messageId:"other"}));
    await db.exec("set whatsapp_hub.tenant_id = 'b'");
    assert.equal(await store.insertOnce(b),true);
    assert.deepEqual((await db.query("select tenant_id,text_body from whatsapp_hub.inbox")).rows,[{tenant_id:"b",text_body:"synthetic B"}]);
    await db.exec("reset whatsapp_hub.tenant_id");
    assert.equal((await db.query("select * from whatsapp_hub.inbox")).rows.length,0);
  } finally { await db.close(); }
});
