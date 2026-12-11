import { test } from "node:test";
import assert from "node:assert/strict";
import { MetaCloud } from "./meta.js";
const binding = { tenantId: "synthetic", wabaId: "123", phoneId: "456" };
test("verifies WABA membership with read-only requests and safe pagination", async () => {
  let calls = 0;
  const api = new MetaCloud("v23.0", async b => { assert.deepEqual(b, binding); return "synthetic-token"; }, async (input, init) => {
    calls++;
    const url = new URL(String(input));
    assert.equal(url.origin, "https://graph.facebook.com");
    assert.equal(url.pathname, "/v23.0/123/phone_numbers");
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer synthetic-token");
    assert.ok(!url.href.includes("synthetic-token"));
    return Response.json(calls === 1 ? { data: [{id:"999"}], paging:{next:"https://invalid.example",cursors:{after:"abc"}} } : {data:[{id:"456"}]});
  });
  assert.equal(await api.verifyBinding(binding), true);
  assert.equal(calls, 2);
});
test("rejects unknown numbers, invalid IDs and sanitizes provider errors", async () => {
  const api = new MetaCloud("v23.0", async () => "synthetic-token", async () => Response.json({data:[]}));
  assert.equal(await api.verifyBinding(binding), false);
  assert.equal(await api.verifyBinding({...binding,wabaId:"../other"}), false);
  const failing = new MetaCloud("v23.0", async () => "synthetic-token", async () => {throw new Error("secret detail");});
  await assert.rejects(failing.verifyBinding(binding), /^Error: Meta binding verification failed$/);
});
