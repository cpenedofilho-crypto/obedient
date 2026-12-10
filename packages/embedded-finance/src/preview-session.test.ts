import {test} from "node:test";
import assert from "node:assert/strict";
import {createFinancePreviewSession} from "./preview-session.js";

test("host-approved fictional Ronda session returns forecast and rejects replay",async()=>{
  const session=createFinancePreviewSession();
  const context={principalId:"demo",scopes:["finance:simulate"],approvedByHuman:true};
  assert.throws(()=>session.approveRonda({...context,approvedByHuman:false},"demo"));
  const {request,token}=session.approveRonda(context,"demo");
  const send=()=>session.handle(new Request("https://preview.invalid/mcp",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(request)}));
  const response=await send();
  assert.equal(response.status,200);
  const body=await response.json() as {result:{content:{text:string}[]}};
  const forecast=JSON.parse(body.result.content[0]!.text);
  assert.equal(forecast.projected,340000);
  assert.equal(forecast.gap,160000);
  assert.equal(forecast.simulation,true);
  assert.equal(forecast.requiresHumanApproval,true);
  assert.equal((await send()).status,403);
});
