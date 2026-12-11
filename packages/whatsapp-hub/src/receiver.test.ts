import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Database } from "../../store-postgres/src/db.js";
import { createReceiver } from "./receiver.js";

test("receiver authenticates, persists and deduplicates synthetic requests", async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../sql/inbox.sql", import.meta.url), "utf8"));
    await db.exec("insert into whatsapp_hub.bindings values ('a','w1','p1'); create role hub_runtime nologin; grant usage on schema whatsapp_hub to hub_runtime; grant select on whatsapp_hub.bindings to hub_runtime; grant select,insert on whatsapp_hub.inbox to hub_runtime; set role hub_runtime");
    const database: Database = {
      query: (sql, params) => db.query(sql, params),
      exec: sql => db.exec(sql),
      transaction: fn => db.transaction(tx => fn({query: (sql, params) => tx.query(sql, params), exec: sql => tx.exec(sql)})),
    };
    const handler = createReceiver({appSecret:"synthetic-secret",verifyToken:"synthetic-token",bindings:[{tenantId:"a",wabaId:"w1",phoneId:"p1"}],db:database});
    const url = "https://example.invalid/webhook";
    const challenge = await handler(new Request(url+"?hub.mode=subscribe&hub.verify_token=synthetic-token&hub.challenge=123"));
    assert.equal(challenge.status,200);
    assert.equal(await challenge.text(),"123");
    assert.equal((await handler(new Request(url))).status,403);
    const body = JSON.stringify({object:"whatsapp_business_account",entry:[{id:"w1",changes:[{field:"messages",value:{metadata:{phone_number_id:"p1"},messages:[{id:"m1",from:"synthetic",timestamp:"1",type:"text"}]}}]}]});
    const signature = "sha256="+createHmac("sha256","synthetic-secret").update(body).digest("hex");
    const post = (sig: string, payload=body) => handler(new Request(url,{method:"POST",body:payload,headers:{"x-hub-signature-256":sig}}));
    assert.equal((await post("invalid")).status,401);
    assert.equal((await post(signature)).status,200);
    assert.equal((await post(signature)).status,200);
    assert.equal((await post(signature,"x".repeat(1024*1024+1))).status,413);
    await db.exec("reset role");
    await db.exec("select set_config('whatsapp_hub.tenant_id','a',false)");
    assert.equal((await db.query("select * from whatsapp_hub.inbox")).rows.length,1);
  } finally { await db.close(); }
});
