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

test("malformed registration never reaches authorization, provider or registry", async () => {
  const service = new NumberOnboarding(
    async () => { assert.fail("must not authorize"); },
    { verifyBinding: async () => { assert.fail("must not verify"); } },
    { claim: async () => { assert.fail("must not claim"); } },
  );
  const binding = { tenantId: "a", wabaId: "123", phoneId: "456" };
  assert.equal(await service.register("", binding), "denied");
  for (const invalid of [{ ...binding, tenantId: "" }, { ...binding, wabaId: "123/456" }, { ...binding, phoneId: "456?x=1" }]) {
    assert.equal(await service.register("a", invalid), "denied");
  }
});

test("authorization failure cannot reach provider or registry", async () => {
  const service = new NumberOnboarding(
    async () => { throw new Error("authorization unavailable"); },
    { verifyBinding: async () => { assert.fail("must not verify"); } },
    { claim: async () => { assert.fail("must not claim"); } },
  );
  await assert.rejects(service.register("a", { tenantId: "a", wabaId: "123", phoneId: "456" }), /authorization unavailable/);
});

test("signup callback rejects cross-tenant state and concurrent replay before side effects", async () => {
  let consumed = false;
  let verified = 0;
  let claimed = 0;
  const service = new NumberOnboarding(async (actor, tenant) => actor === tenant,
    { verifyBinding: async () => { verified++; return true; } },
    { claim: async () => { claimed++; return true; } });
  const sessions = { consume: async (state: string, actor: string, tenant: string) => {
    if (consumed || state !== "synthetic" || actor !== "a" || tenant !== "a") return false;
    consumed = true;
    return true;
  } };
  const binding = { tenantId: "a", wabaId: "123", phoneId: "456" };
  assert.equal(await service.registerFromSignup("b", "synthetic", { ...binding, tenantId: "b" }, sessions), "denied");
  assert.equal(verified, 0);
  const results = await Promise.all([
    service.registerFromSignup("a", "synthetic", binding, sessions),
    service.registerFromSignup("a", "synthetic", binding, sessions),
  ]);
  assert.deepEqual(results.sort(), ["denied", "registered"]);
  assert.equal(verified, 1);
  assert.equal(claimed, 1);
});
