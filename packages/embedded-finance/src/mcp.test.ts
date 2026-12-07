import {test} from "node:test";
import assert from "node:assert/strict";
import {handleFinanceMcp} from "./mcp.js";
const ctx = {principalId:"operator-demo",scopes:["finance:simulate"],approvedByHuman:true};
test("lists only simulation tools", () => {
  const response = handleFinanceMcp({jsonrpc:"2.0",id:1,method:"tools/list"},ctx);
  assert.ok(response && "result" in response);
  assert.equal((response?.result as {tools:unknown[]}).tools.length,2);
});
test("blocks calls without trusted authorization", () => {
  const response = handleFinanceMcp({jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"finance.ronda.preview",arguments:{}}},{...ctx,approvedByHuman:false});
  assert.deepEqual(response?.error,{code:-32001,message:"Not authorized"});
});
test("executes fictional scenario under approved context", () => {
  const response = handleFinanceMcp({jsonrpc:"2.0",id:3,method:"tools/call",params:{name:"finance.ronda.preview",arguments:{}}},ctx);
  assert.ok(response?.result);
  const blocks=(response.result as {content:{text:string}[]}).content;
  assert.equal(JSON.parse(blocks[0]!.text).gap,160000);
});
test("rejects invalid tool arguments", () => {
  const response=handleFinanceMcp({jsonrpc:"2.0",id:4,method:"tools/call",params:{name:"finance.cash_flow.preview",arguments:{cash:"2"}}},ctx);
  assert.equal(response?.error?.code,-32602);
});
