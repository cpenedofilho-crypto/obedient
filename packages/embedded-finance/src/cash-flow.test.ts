import { test } from "node:test";
import assert from "node:assert/strict";
import { assessCashFlow } from "./cash-flow.js";
test("identifies reserve shortfall", () => {
  assert.deepEqual(assessCashFlow({cash:10000,inflows:5000,outflows:12000,reserve:5000}), {projected:3000,gap:2000,simulation:true,requiresHumanApproval:true});
});
test("no gap when reserve covered", () => {
  assert.equal(assessCashFlow({cash:10000,inflows:0,outflows:0,reserve:5000}).gap,0);
});
test("rejects invalid amounts", () => {
  assert.throws(() => assessCashFlow({cash:-1,inflows:0,outflows:0,reserve:0}),RangeError);
});
