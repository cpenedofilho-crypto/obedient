import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCrewSimulation, interpretCrewResult } from "./crew-bridge.js";
const context = {principalId:"demo", scopes:["finance:simulate"], approvedByHuman:true};
test("only fictional aggregate crosses crew boundary", () => {
  assert.deepEqual(buildCrewSimulation(context), {currency:"BRL",gap:160000,simulation:true});
});
test("crew boundary denies unauthorized context", () => {
  assert.throws(() => buildCrewSimulation({...context,approvedByHuman:false}));
});
test("crew output cannot request a transaction", () => {
  assert.throws(() => interpretCrewResult("transfer_money"));
  assert.equal(interpretCrewResult("review_cash_flow"),"review_cash_flow");
});
