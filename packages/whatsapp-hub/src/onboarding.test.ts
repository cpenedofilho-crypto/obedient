import { test } from "node:test";
import assert from "node:assert/strict";
import { NumberOnboarding } from "./onboarding.js";
import type { Binding } from "./routing.js";

test("registration fails closed and cannot overwrite another tenant", async () => {
  const claimed = new Map<string, Binding>();
  let verified = 0;
  const service = new NumberOnboarding(
    async (actor, tenant) => actor === tenant,
    { verifyBinding: async b => { verified++; return b.wabaId === "123"; } },
    { claim: async b => { if (claimed.has(b.phoneId)) return false; claimed.set(b.phoneId, b); return true; } },
  );
  const binding = { tenantId: "a", wabaId: "123", phoneId: "456" };
  assert.equal(await service.register("b", binding), "denied");
  assert.equal(verified, 0);
  assert.equal(await service.register("a", { ...binding, wabaId: "999" }), "denied");
  assert.equal(claimed.size, 0);
  assert.equal(await service.register("a", binding), "registered");
  assert.equal(await service.register("b", { ...binding, tenantId: "b" }), "conflict");
  assert.deepEqual(claimed.get("456"), binding);
});

test("provider failure never claims a number", async () => {
  const service = new NumberOnboarding(async () => true,
    { verifyBinding: async () => { throw new Error("unavailable"); } },
    { claim: async () => { assert.fail("must not claim"); } });
  await assert.rejects(service.register("a", { tenantId: "a", wabaId: "123", phoneId: "456" }), /unavailable/);
});
