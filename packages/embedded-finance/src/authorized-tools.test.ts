import { test } from "node:test";
import assert from "node:assert/strict";
import { invokeFinancialTool } from "./authorized-tools.js";

const allowed = { principalId: "tester", scopes: ["finance:simulate"], approvedByHuman: true };
test("denies use without explicit human approval", () => {
  assert.throws(() => invokeFinancialTool("finance.ronda.preview", { ...allowed, approvedByHuman: false }), /NOT_AUTHORIZED/);
});
test("denies use without authorization scope", () => {
  assert.throws(() => invokeFinancialTool("finance.ronda.preview", { ...allowed, scopes: [] }), /NOT_AUTHORIZED/);
});
test("demo Ronda uses fictional data only", () => {
  const result = invokeFinancialTool("finance.ronda.preview", allowed);
  assert.equal(result.simulation, true);
  assert.ok("source" in result && result.source === "fictional-ronda-demo");
  assert.equal(result.gap, 160000);
});
test("cash flow rejects malformed inputs", () => {
  assert.throws(() => invokeFinancialTool("finance.cash_flow.preview", allowed, {cash: Number.NaN, inflows:0, outflows:0,reserve:0}), RangeError);
});
