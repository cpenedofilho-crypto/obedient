import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("legacy router guard upgrade is repeatable and isolates tenants", async () => {
  const db = new PGlite();
  try {
    const sql = (name: string) => readFile(new URL("../sql/" + name, import.meta.url), "utf8");
    await db.exec(await sql("inbox.sql"));
    await db.exec(await sql("routing-role.sql"));
    await db.exec("drop policy bindings_router_guard on whatsapp_hub.bindings");
    await db.exec("insert into whatsapp_hub.bindings values ('a','w1','p1'),('b','w2','p2')");
    const upgrade = await sql("router-guard-upgrade.sql");
    await db.exec(upgrade);
    await db.exec(upgrade);
    await db.exec("set role whatsapp_hub_router; set whatsapp_hub.tenant_id = 'a'; set whatsapp_hub.lookup_waba = 'w2'; set whatsapp_hub.lookup_phone = 'p2'");
    assert.deepEqual((await db.query("select phone_id from whatsapp_hub.bindings")).rows, [{phone_id:"p2"}]);
    // A valid WABA and a valid phone from different bindings must never match.
    await db.exec("set whatsapp_hub.lookup_waba = 'w1'; set whatsapp_hub.lookup_phone = 'p2'");
    assert.deepEqual((await db.query("select phone_id from whatsapp_hub.bindings")).rows, []);
    await db.exec("set whatsapp_hub.lookup_waba = 'w2'; set whatsapp_hub.lookup_phone = 'p1'");
    assert.deepEqual((await db.query("select phone_id from whatsapp_hub.bindings")).rows, []);
    await db.exec("set whatsapp_hub.lookup_phone = 'p2'");
    assert.deepEqual((await db.query("select phone_id from whatsapp_hub.bindings")).rows, [{phone_id:"p2"}]);
    await db.exec("reset whatsapp_hub.lookup_phone");
    assert.deepEqual((await db.query("select phone_id from whatsapp_hub.bindings")).rows, []);
    await db.exec("set whatsapp_hub.lookup_phone = 'p2'");
    await db.exec("reset whatsapp_hub.lookup_waba");
    assert.deepEqual((await db.query("select phone_id from whatsapp_hub.bindings")).rows, []);
  } finally { await db.close(); }
});
