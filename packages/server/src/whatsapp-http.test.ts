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
