import { test } from "node:test";
import assert from "node:assert/strict";
import { createPreviewGrantStore } from "./grant-store.js";
import { createFinanceGateway, requestDigest } from "./gateway.js";
const req = {jsonrpc:"2.0" as const,id:1,method:"tools/call",params:{name:"finance.ronda.preview",arguments:{}}};
const grant = {principalId:"demo",scopes:["finance:simulate"],expiresAt:200,approvedRequestDigest:requestDigest(req)};
test("concurrent requests consume only one grant", async () => {
  const store = createPreviewGrantStore();
  const token = store.issue(grant,100);
  const gateway = createFinanceGateway({consumeGrant:store.consumeGrant,now:()=>100});
  const responses = await Promise.all([gateway(token,req),gateway(token,req)]);
  assert.equal(responses.filter(r=>r && "result" in r && r.result).length,1);
  assert.equal(responses.filter(r=>r?.error?.code===-32001).length,1);
});
test("wrong request does not consume the approved grant", async () => {
  const store = createPreviewGrantStore();
  const token = store.issue(grant,100);
  const gateway = createFinanceGateway({consumeGrant:store.consumeGrant,now:()=>100});
  assert.equal((await gateway(token,{...req,id:2}))?.error?.code,-32001);
  const response = await gateway(token,req);
  assert.ok(response && "result" in response && response.result);
});
test("expired or excessive lifetime grants are rejected", () => {
  const store = createPreviewGrantStore();
  assert.throws(()=>store.issue(grant,200));
  assert.throws(()=>store.issue({...grant,expiresAt:400000},100));
});
