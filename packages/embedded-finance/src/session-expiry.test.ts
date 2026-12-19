import { test } from "node:test";
import assert from "node:assert/strict";
import { createAuthenticatedFinancePreview } from "./authenticated-preview.js";

test("expired preview principals release capacity and cannot reuse grants", async () => {
  let now = 1_800_000_000_000;
  const original = Date.now;
  Date.now = () => now;
  try {
    const host = createAuthenticatedFinancePreview(async request => request.headers.get("x-fixture-principal"));
    const context = { principalId: "fixture-0", scopes: ["finance:simulate"], approvedByHuman: true };
    const old = host.approveRonda(context, "old");
    for (let i = 1; i < 100; i++) host.approveRonda({...context, principalId: "fixture-"+i}, "fixture-"+i);
    assert.throws(() => host.approveRonda({...context, principalId:"overflow"}, "overflow"), /capacity/);
    now += 60_000;
    const response = await host.handle(new Request("https://preview.invalid/mcp", {
      method: "POST",
      headers: {"content-type":"application/json", authorization:"Bearer "+old.token, "x-fixture-principal":context.principalId},
      body: JSON.stringify(old.request),
    }));
    assert.equal(response.status, 401);
    for (let i = 0; i < 100; i++) host.approveRonda({...context, principalId:"new-"+i}, "new-"+i);
    assert.throws(() => host.approveRonda(context, "overflow-again"), /capacity/);
  } finally {
    Date.now = original;
  }
});
