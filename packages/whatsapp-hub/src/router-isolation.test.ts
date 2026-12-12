import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("router lookup cannot be widened by stale tenant context", async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../sql/inbox.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../sql/routing-role.sql", import.meta.url), "utf8"));
    await db.exec("insert into whatsapp_hub.bindings values ('a','w1','p1'),('a','w1','p3'),('b','w2','p2'); set role whatsapp_hub_router");
    const rows = async () => (await db.query("select phone_id from whatsapp_hub.bindings order by phone_id")).rows;
    assert.deepEqual(await rows(), []);
    await db.exec("set whatsapp_hub.lookup_waba = 'w2'; set whatsapp_hub.lookup_phone = 'p2'");
    assert.deepEqual(await rows(), [{phone_id:"p2"}]);
    await db.exec("set whatsapp_hub.tenant_id = 'a'");
    assert.deepEqual(await rows(), [{phone_id:"p2"}]);
    await db.exec("reset whatsapp_hub.lookup_phone");
    assert.deepEqual(await rows(), []);
    await assert.rejects(db.query("select * from whatsapp_hub.inbox"));
  } finally { await db.close(); }
});
