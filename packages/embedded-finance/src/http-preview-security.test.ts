import { test } from "node:test";
import assert from "node:assert/strict";
import { createFinanceGateway, requestDigest } from "./gateway.js";
import { createPreviewGrantStore } from "./grant-store.js";
import { createFinanceHttpPreview } from "./http-preview.js";

test("HTTP preview rejects oversized payloads and malformed authorization", async () => {
  const store = createPreviewGrantStore();
  const preview = createFinanceHttpPreview(createFinanceGateway(store));
  const payload = {jsonrpc:"2.0" as const,id:2,method:"tools/call",params:{name:"finance.ronda.preview",arguments:{}}};
  const token = store.issue({principalId:"demo-host",scopes:["finance:simulate"],expiresAt:Date.now()+30_000,approvedRequestDigest:requestDigest(payload)});
  const request = (body: string, bearer: string) => new Request("https://preview.invalid/mcp",{
    method:"POST",headers:{"authorization":bearer,"content-type":"application/json"},body,
  });
  assert.equal((await preview(request(JSON.stringify(payload),"Bearer invalid"))).status,401);
  assert.equal((await preview(request("x".repeat(16_385),"Bearer "+token))).status,413);
  const valid = await preview(request(JSON.stringify(payload),"Bearer "+token));
  assert.equal(valid.status,200,"invalid requests must not consume a valid grant");
  assert.equal((await preview(request(JSON.stringify(payload),"Bearer "+token))).status,403);
});

test("HTTP preview rejects unsupported method and content type", async () => {
  const preview = createFinanceHttpPreview(createFinanceGateway(createPreviewGrantStore()));
  assert.equal((await preview(new Request("https://preview.invalid/mcp"))).status,405);
  assert.equal((await preview(new Request("https://preview.invalid/mcp",{method:"POST",headers:{authorization:"Bearer "+"a".repeat(64),"content-type":"text/plain"},body:"{}"}))).status,415);
});

test("HTTP preview bounds stalled body reads without consuming a grant", async () => {
  const store = createPreviewGrantStore();
  const preview = createFinanceHttpPreview(createFinanceGateway(store), 20);
  const payload = {jsonrpc:"2.0" as const,id:2,method:"tools/call",params:{name:"finance.ronda.preview",arguments:{}}};
  const token = store.issue({principalId:"demo-host",scopes:["finance:simulate"],expiresAt:Date.now()+30_000,approvedRequestDigest:requestDigest(payload)});
  const headers = {authorization:"Bearer "+token,"content-type":"application/json"};
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode("{")); },
    cancel() { cancelled = true; },
  });
  const init = {method:"POST",headers,body,duplex:"half"} as RequestInit;
  const response = await preview(new Request("https://preview.invalid/mcp",init));
  assert.equal(response.status,408);
  assert.equal(cancelled,true);
  assert.equal((await preview(new Request("https://preview.invalid/mcp",{method:"POST",headers,body:JSON.stringify(payload)}))).status,200);
});
