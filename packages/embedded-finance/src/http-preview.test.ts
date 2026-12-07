import { test } from "node:test";
import assert from "node:assert/strict";
import { createFinanceGateway, requestDigest } from "./gateway.js";
import { createPreviewGrantStore } from "./grant-store.js";
import { createFinanceHttpPreview } from "./http-preview.js";

test("HTTP preview requires an exact single-use grant", async () => {
  const store = createPreviewGrantStore();
  const handler = createFinanceHttpPreview(createFinanceGateway(store));
  const rpc = {jsonrpc:"2.0" as const,id:1,method:"tools/call",params:{name:"finance.ronda.preview",arguments:{}}};
  const token = store.issue({principalId:"fictional-user",scopes:["finance:simulate"],expiresAt:Date.now()+60000,approvedRequestDigest:requestDigest(rpc)});
  const send = (auth?: string) => handler(new Request("https://preview.invalid/mcp",{method:"POST",headers:{"content-type":"application/json",...(auth ? {authorization:"Bearer "+auth} : {})},body:JSON.stringify(rpc)}));
  assert.equal((await send()).status,401);
  const response = await send(token);
  assert.equal(response.status,200);
  assert.match(await response.text(),/simulation/);
  assert.equal((await send(token)).status,403);
});
