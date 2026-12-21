// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { RoiTracker } from "./roi.ts";
test("ROI uses realized value, isolates tenants and deduplicates outcomes", () => {
  const r = new RoiTracker();
  const x = { id: "a", costMicros: 100, realizedValueMicros: 150 };
  r.record("one", x); r.record("one", x);
  assert.deepEqual(r.summary("one"), {count:1,costMicros:100n,realizedValueMicros:150n,netMicros:50n,roiBasisPoints:5000n});
  assert.equal(r.summary("two").roiBasisPoints, null);
  assert.throws(() => r.record("one", {...x, costMicros:101}), /Conflicting/);
});
test("ROI handles losses, zero cost and totals above safe integer", () => {
  const r = new RoiTracker();
  r.record("one", {id:"a",costMicros:100,realizedValueMicros:0});
  assert.equal(r.summary("one").roiBasisPoints,-10000n);
  r.record("two",{id:"a",costMicros:0,realizedValueMicros:10});
  assert.equal(r.summary("two").roiBasisPoints,null);
  for (const id of ["a","b"]) r.record("three",{id,costMicros:Number.MAX_SAFE_INTEGER,realizedValueMicros:0});
  assert.equal(r.summary("three").costMicros,2n*BigInt(Number.MAX_SAFE_INTEGER));
  assert.throws(()=>r.record("one",{id:"bad",costMicros:-1,realizedValueMicros:0}));
});
