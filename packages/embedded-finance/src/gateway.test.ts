import { test } from "node:test";
import assert from "node:assert/strict";
import { createFinanceGateway, requestDigest } from "./gateway.js";
const req = {jsonrpc:"2.0" as const,id:1,method:"tools/call",params:{name:"finance.ronda.preview",arguments:{}}};
const token = "fictional-test-token-not-a-real-secret-123";
const grant = {principalId:"demo",scopes:["finance:simulate"],expiresAt:200,approvedRequestDigest:requestDigest(req)};
test("approved grant permits one simulated request", async () => {
  let used = false;
  const gateway = createFinanceGateway({now:()=>100,consumeGrant:async()=>{if(used)return null;used=true;return grant;}});
  const response = await gateway(token,req);
  assert.ok(response && "result" in response && response.result);
  assert.equal((await gateway(token,req))?.error?.code,-32001);
});
test("expired grant and altered request are denied", async () => {
  const expired = createFinanceGateway({now:()=>200,consumeGrant:async()=>grant});
  assert.equal((await expired(token,req))?.error?.code,-32001);
  const gateway = createFinanceGateway({now:()=>100,consumeGrant:async()=>grant});
  assert.equal((await gateway(token,{...req,id:2}))?.error?.code,-32001);
});
test("missing scope and short token are denied", async () => {
  const gateway = createFinanceGateway({now:()=>100,consumeGrant:async()=>({...grant,scopes:[]})});
  assert.equal((await gateway(token,req))?.error?.code,-32001);
  assert.equal((await gateway("short",req))?.error?.code,-32001);
});
