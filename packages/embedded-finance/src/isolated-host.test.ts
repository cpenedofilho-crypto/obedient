import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createAuthenticatedFinancePreview } from "./authenticated-preview.js";

test("isolated preview verifies signed session credentials and rejects tampering", async () => {
  // Ephemeral fixture key; never used by production or persisted.
  const key = randomBytes(32);
  const sign = (principal: string) => createHmac("sha256", key).update(principal).digest("hex");
  const host = createAuthenticatedFinancePreview(async request => {
    const credential = request.headers.get("x-preview-session") ?? "";
    const parts = credential.split(".");
    if (parts.length !== 2) return null;
    const [principal, signature] = parts;
    if (!principal || !signature || !/^[a-f0-9]{64}$/.test(signature)) return null;
    return timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(sign(principal), "hex")) ? principal : null;
  });
  const context = {principalId:"alice", scopes:["finance:simulate"], approvedByHuman:true};
  const {request, token} = host.approveRonda(context, "signed-fixture");
  host.approveRonda({...context, principalId:"bob"}, "other-fixture");
  const send = (session: string) => host.handle(new Request("https://preview.invalid/mcp", {
    method:"POST", headers:{"content-type":"application/json", authorization:"Bearer "+token, "x-preview-session":session},
    body:JSON.stringify(request),
  }));
  assert.equal((await send("alice."+sign("bob"))).status,401);
  assert.equal((await send("bob."+sign("bob"))).status,403);
  const response = await send("alice."+sign("alice"));
  assert.equal(response.status,200);
  const body = await response.json() as {result:{content:{text:string}[]}};
  assert.equal(JSON.parse(body.result.content[0]!.text).simulation,true);
  assert.equal((await send("alice."+sign("alice"))).status,403);
});
