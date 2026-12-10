import { test } from "node:test";
import assert from "node:assert/strict";
import { createAuthenticatedFinancePreview } from "./authenticated-preview.js";

test("isolated host rejects unauthenticated and cross-principal grants without consuming them", async () => {
  // Fictional credentials only; production authentication is not implemented here.
  const host = createAuthenticatedFinancePreview(async req => {
    const credential = req.headers.get("x-test-session");
    return credential === "fixture-a" ? "alice" : credential === "fixture-b" ? "bob" : null;
  });
  const context = {principalId:"alice",scopes:["finance:simulate"],approvedByHuman:true};
  const {request,token} = host.approveRonda(context,"a");
  host.approveRonda({...context,principalId:"bob"},"b");
  const send = (credential: string) => host.handle(new Request("https://preview.invalid/mcp", {
    method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token,"x-test-session":credential},body:JSON.stringify(request),
  }));
  assert.equal((await send("")).status,401);
  assert.equal((await send("fixture-b")).status,403);
  assert.equal((await send("fixture-a")).status,200);
  assert.equal((await send("fixture-a")).status,403);
  host.revokePrincipal("alice");
  assert.equal((await send("fixture-a")).status,401);
});
