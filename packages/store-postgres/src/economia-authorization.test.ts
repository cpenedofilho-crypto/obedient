// SPDX-License-Identifier: AGPL-3.0-only
import { before,after,test } from "node:test";
import assert from "node:assert/strict";
import { bancoDeTeste,type BancoDeTeste } from "./banco-de-teste.ts";
import { comoUsuario } from "./sessao.ts";
import { PgEconomyBudget } from "./economia.ts";
import { PgEconomyQuota } from "./economia-quota.ts";
import { EconomyAuthorization } from "./economia-authorization.ts";
import type { Model } from "../../intelligence-economy/src/index.ts";
let banco:BancoDeTeste;
before(async()=>{banco=await bancoDeTeste()});
after(async()=>{await banco?.fechar()});
const model:Model={id:"cheap",provider:"official",authorized:true,quality:8,capabilities:["text"],inputMicrosPerMillion:1000000,outputMicrosPerMillion:1000000};
const next={...model,id:"next",inputMicrosPerMillion:2000000};
const request={tenant:"t",reservation:"r",capability:"text",minQuality:5,usage:{input:10,output:0},maxMicros:30};
async function setup(u:string){
 await comoUsuario(banco.db,u,async tx=>{
  await new PgEconomyBudget(tx).configure("t",100);
  const q=new PgEconomyQuota(tx);
  await q.configure("t","cheap",5,600000);
  await q.configure("t","next",100,600000);
 });
 return new EconomyAuthorization(banco.db,u,[model,next]);
}
test("selects eligible fallback and reserves budget and quota together",async()=>{
 const a=await setup("auth-a");
 const chosen=await a.reserve(request);
 assert.equal(chosen.id,"next");
 await comoUsuario(banco.db,"auth-a",async tx=>{
  assert.equal(await new PgEconomyBudget(tx).remaining("t"),80);
  assert.equal(await new PgEconomyQuota(tx).remaining("t","next"),90);
 });
 await assert.rejects(a.settle("t","r",model,{input:1,output:0}),/Unknown or finalized execution/);
 await a.settle("t","r",chosen,{input:8,output:0});
 await comoUsuario(banco.db,"auth-a",async tx=>{
  assert.equal(await new PgEconomyBudget(tx).remaining("t"),84);
  assert.equal(await new PgEconomyQuota(tx).remaining("t","next"),92);
 });
});
test("denial and release leave consistent balances",async()=>{
 const a=await setup("auth-b");
 await assert.rejects(a.reserve({...request,maxMicros:10}),/No authorized model/);
 const chosen=await a.reserve(request);
 await a.release("t","r",chosen.id);
 await comoUsuario(banco.db,"auth-b",async tx=>{
  assert.equal(await new PgEconomyBudget(tx).remaining("t"),100);
  assert.equal(await new PgEconomyQuota(tx).remaining("t","next"),100);
 });
});

test("execution identity survives settlement and prevents replay",async()=>{
 const a=await setup("auth-replay");
 const chosen=await a.reserve(request);
 await a.settle("t","r",{...chosen,inputMicrosPerMillion:0},{input:8,output:0});
 await assert.rejects(a.reserve(request));
 await assert.rejects(a.settle("t","r",chosen,{input:8,output:0}),/finalized/);
 await comoUsuario(banco.db,"auth-replay",async tx=>{
  assert.equal(await new PgEconomyBudget(tx).remaining("t"),84);
  const {rows}=await tx.query<{state:string}>("select state from obedient.economy_executions");
  assert.deepEqual(rows.map(r=>r.state),["settled"]);
 });
 await comoUsuario(banco.db,"auth-other",async tx=>{
  assert.equal((await tx.query("select * from obedient.economy_executions")).rows.length,0);
 });
});

test("pending reconciliation inventory is scoped, bounded and excludes finalized executions",async()=>{
 const a=await setup("auth-pending");
 const b=await setup("auth-pending-other");
 const chosen=await a.reserve(request);
 await b.reserve({...request,reservation:"other"});
 assert.deepEqual((await a.pending("t",1)).map(r=>r.reservation_id),["r"]);
 assert.deepEqual(await a.pending("other"),[]);
 await assert.rejects(a.pending("t",0),/Invalid reconciliation limit/);
 await a.release("t","r",chosen.id);
 assert.deepEqual(await a.pending("t"),[]);
 assert.deepEqual((await b.pending("t")).map(r=>r.reservation_id),["other"]);
});

test("concurrent authorization cannot overcommit the shared tenant budget",async()=>{
 const a=await setup("auth-race");
 const requests=Array.from({length:8},(_,i)=>({...request,reservation:"race-"+i}));
 const results=await Promise.allSettled(requests.map(r=>a.reserve(r)));
 assert.equal(results.filter(r=>r.status==="fulfilled").length,5);
 assert.equal(results.filter(r=>r.status==="rejected").length,3);
 await comoUsuario(banco.db,"auth-race",async tx=>{
  assert.equal(await new PgEconomyBudget(tx).remaining("t"),0);
  assert.equal(await new PgEconomyQuota(tx).remaining("t","next"),50);
 });
 assert.equal((await a.pending("t")).length,5);
});

test("authorization snapshots mutable request and model prices before asynchronous work",async()=>{
 const u="auth-snapshot";
 await setup(u);
 const mutableModel={...next,capabilities:["text"]};
 const a=new EconomyAuthorization(banco.db,u,[mutableModel]);
 const mutableRequest={...request,usage:{...request.usage}};
 const pending=a.reserve(mutableRequest);
 mutableRequest.tenant="other";
 mutableRequest.reservation="changed";
 mutableRequest.usage.input=99;
 mutableModel.inputMicrosPerMillion=0;
 mutableModel.capabilities.length=0;
 const chosen=await pending;
 assert.equal(chosen.id,"next");
 assert.equal(chosen.inputMicrosPerMillion,2000000);
 assert.deepEqual(chosen.capabilities,["text"]);
 assert.deepEqual((await a.pending("t")).map(r=>r.reservation_id),["r"]);
 await comoUsuario(banco.db,u,async tx=>{
  assert.equal(await new PgEconomyBudget(tx).remaining("t"),80);
  assert.equal(await new PgEconomyQuota(tx).remaining("t","next"),90);
 });
 await a.settle("t","r",chosen,{input:8,output:0});
});
