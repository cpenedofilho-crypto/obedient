import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHmac } from "node:crypto";
import { servidorHttp, PUBLICO } from "./http.ts";
import { verifyWebhook } from "../../whatsapp-hub/src/webhook.js";

test("dedicated webhook preserves raw bytes and bypasses ordinary API only when configured", async () => {
  let apiCalls = 0;
  const api = async () => { apiCalls++; return {status: 200, headers: {}, body: "api"}; };
  const raw = Buffer.from([0x7b, 0xff, 0x7d]);
  const signature = "sha256=" + createHmac("sha256", "synthetic").update(raw).digest("hex");
  const server = servidorHttp(api, PUBLICO, async request => {
    if (request.method === "GET") return new Response(new URL(request.url).searchParams.get("hub.challenge"));
    return new Response(null, {status: verifyWebhook(new Uint8Array(await request.arrayBuffer()), request.headers.get("x-hub-signature-256"), "synthetic") ? 200 : 401});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = "http://127.0.0.1:" + address.port;
    const url = base + "/api/whatsapp/webhook";
    assert.equal(await (await fetch(url+"?hub.challenge=123")).text(), "123");
    assert.equal((await fetch(url,{method:"POST",body:raw,headers:{"x-hub-signature-256":signature}})).status,200);
    assert.equal((await fetch(url,{method:"POST",body:raw})).status,401);
    assert.equal(apiCalls,0);
    assert.equal(await (await fetch(base+"/api/other")).text(),"api");
    assert.equal(apiCalls,1);
  } finally { server.close(); await once(server,"close"); }
});

test("webhook is disabled by default", async () => {
  const server = servidorHttp(async () => { throw new Error("must not call API"); });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    assert.equal((await fetch("http://127.0.0.1:"+address.port+"/api/whatsapp/webhook")).status,404);
  } finally { server.close(); await once(server,"close"); }
});

test("HTTP receiver resolves newly registered numbers without restart using restricted database roles", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { readFile } = await import("node:fs/promises");
  const { createReceiver } = await import("../../whatsapp-hub/src/receiver.js");
  const { postgresBindingResolver } = await import("../../whatsapp-hub/src/binding-resolver.js");
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../../whatsapp-hub/sql/inbox.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../../whatsapp-hub/sql/routing-role.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../../whatsapp-hub/sql/router-guard-upgrade.sql", import.meta.url), "utf8"));
    await db.exec("create role hub_http_runtime nologin; grant usage on schema whatsapp_hub to hub_http_runtime; grant select on whatsapp_hub.bindings to hub_http_runtime; grant select,insert on whatsapp_hub.inbox to hub_http_runtime");
    // Emulate separate restricted connections with transaction-local roles.
    const scoped = (role: "whatsapp_hub_router" | "hub_http_runtime"): import("../../store-postgres/src/db.js").Database => ({
      query: () => { throw new Error("transaction required"); },
      exec: () => { throw new Error("transaction required"); },
      transaction: fn => db.transaction(async tx => {
        await tx.exec("set local role " + role);
        return fn({query: (sql, params) => tx.query(sql, params), exec: sql => tx.exec(sql)});
      }),
    });
    const handler = createReceiver({appSecret:"synthetic", verifyToken:"synthetic-token", bindings:postgresBindingResolver(scoped("whatsapp_hub_router")), db:scoped("hub_http_runtime")});
    const server = servidorHttp(async () => { throw new Error("unexpected API"); }, PUBLICO, handler);
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const url = "http://127.0.0.1:"+address.port+"/api/whatsapp/webhook";
      const post = async (waba: string, phone: string, id: string, valid = true) => {
        const body = JSON.stringify({object:"whatsapp_business_account",entry:[{id:waba,changes:[{field:"messages",value:{metadata:{phone_number_id:phone},messages:[{id,from:"synthetic",timestamp:"1",type:"text",text:{body:"test"}}]}}]}]});
        const signature = "sha256="+createHmac("sha256","synthetic").update(body).digest("hex");
        return (await fetch(url,{method:"POST",body,headers:{"x-hub-signature-256":valid?signature:"invalid"}})).status;
      };
      assert.equal(await post("123","456","m1"),403);
      await db.exec("insert into whatsapp_hub.bindings values ('a','123','456'), ('b','789','999'), ('a','123','555')");
      assert.equal(await post("123","456","m1",false),401);
      assert.equal(await post("789","456","m1"),403);
      assert.equal(await post("123","456","m1"),200);
      assert.equal(await post("123","456","m1"),200);
      assert.equal(await post("789","999","m1"),200);
      // Concurrent redelivery must not create additional rows.
      assert.deepEqual(await Promise.all([post("123","456","m1"), post("789","999","m1")]), [200,200]);
      assert.equal(await post("123","999","m2"),403);
      await db.exec("delete from whatsapp_hub.bindings where phone_id='555'");
      assert.equal(await post("123","555","m2"),403);
      for (const tenant of ["a","b"]) {
        await db.transaction(async tx => {
          await tx.exec("set local role hub_http_runtime");
          await tx.query("select set_config('whatsapp_hub.tenant_id',$1,true)",[tenant]);
          assert.deepEqual((await tx.query("select tenant_id, text_body from whatsapp_hub.inbox")).rows,[{tenant_id:tenant,text_body:"test"}]);
        });
      }
    } finally { server.close(); await once(server,"close"); }
  } finally { await db.close(); }
});
