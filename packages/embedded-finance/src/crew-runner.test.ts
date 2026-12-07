import {test} from "node:test";
import assert from "node:assert/strict";
import {runCrewPreview} from "./crew-runner.js";
const context={principalId:"demo",scopes:["finance:simulate"],approvedByHuman:true};
test("passes only aggregated simulation to runtime",async()=>{
 const result=await runCrewPreview(context,async scenario=>{
  assert.deepEqual(Object.keys(scenario).sort(),["currency","gap","simulation"]);
  return "review_cash_flow";
 });
 assert.equal(result.requiresHumanApproval,true);
});
test("denies before runtime invocation",async()=>{
 await assert.rejects(runCrewPreview({...context,approvedByHuman:false},async()=>{assert.fail("runtime invoked");}),/NOT_AUTHORIZED/);
});
test("rejects unexpected runtime output",async()=>{
 await assert.rejects(runCrewPreview(context,async()=>({transfer:true})),/INVALID_CREW_RESULT/);
});
