// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { executeEconomy, EconomyReconciliationRequired, EconomyUsageLimitExceeded } from "./economia-execution.ts";
import type { Model } from "../../intelligence-economy/src/index.ts";
const model: Model = { id:"m", provider:"official", authorized:true, quality:8, capabilities:["text"], inputMicrosPerMillion:1, outputMicrosPerMillion:1 };
const request={tenant:"t",reservation:"r",capability:"text",minQuality:5,usage:{input:10,output:10},maxMicros:100};
test("reserves before provider dispatch and settles confirmed usage",async()=>{
 const calls:string[]=[];
 const auth={reserve:async()=>{calls.push("reserve");return model},settle:async()=>{calls.push("settle")}};
 const result=await executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},new Map([["official",{execute:async()=>{calls.push("provider");return {result:"ok",usage:{input:3,output:4}}}}]]),request);
 assert.equal(result,"ok");assert.deepEqual(calls,["reserve","provider","settle"]);
});
test("ambiguous provider failure retains reservation and never retries",async()=>{
 let calls=0,settled=0;
 const auth={reserve:async()=>model,settle:async()=>{settled++}};
 await assert.rejects(executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},new Map([["official",{execute:async()=>{calls++;throw new Error("timeout")}}]]),request),EconomyReconciliationRequired);
 assert.equal(calls,1);assert.equal(settled,0);
});
test("denied reservation prevents provider dispatch",async()=>{
 let calls=0;
 const auth={reserve:async()=>{throw new Error("denied")},settle:async()=>{}};
 await assert.rejects(executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},new Map([["official",{execute:async()=>{calls++;return {result:"ok",usage:{input:0,output:0}}}}]]),request),/denied/);
 assert.equal(calls,0);
});

test("settlement failure after confirmed provider response retains reservation without redispatch",async()=>{
 let dispatched=0,settled=0;
 const failure=new Error("database unavailable");
 const auth={reserve:async()=>model,settle:async()=>{settled++;throw failure}};
 await assert.rejects(executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},new Map([["official",{execute:async()=>{dispatched++;return {result:"ok",usage:{input:3,output:4}}}}]]),request),
  (error:unknown)=>error instanceof EconomyReconciliationRequired && error.reservation==="r" && error.modelId==="m" && error.cause===failure);
 assert.equal(dispatched,1);assert.equal(settled,1);
});
test("missing official adapter releases only the scoped unused reservation",async()=>{
 const released:unknown[]=[];
 let dispatched=0,settled=0;
 const auth={reserve:async()=>model,settle:async()=>{settled++},release:async(...args:[string,string,string])=>{released.push(args)}};
 await assert.rejects(executeEconomy(auth,new Map([["other",{execute:async()=>{dispatched++;return {result:"ok",usage:{input:0,output:0}}}}]]),request),/reservation released/);
 assert.deepEqual(released,[["t","r","m"]]);
 assert.equal(dispatched,0);assert.equal(settled,0);
});
test("failed release requires reconciliation without dispatch",async()=>{
 const failure=new Error("database unavailable");
 const auth={reserve:async()=>model,settle:async()=>{assert.fail("unexpected settlement")},release:async()=>{throw failure}};
 await assert.rejects(executeEconomy(auth,new Map(),request),(error:unknown)=>error instanceof EconomyReconciliationRequired && error.cause===failure);
});

test("caller mutation during reservation cannot change authorized dispatch or settlement",async()=>{
 const mutable={...request,usage:{...request.usage}};
 const auth={
  reserve:async(r:typeof request)=>{
   assert.equal(r.tenant,"t");
   mutable.tenant="other";mutable.reservation="other";mutable.usage.output=999;
   return model;
  },
  settle:async(tenant:string,reservation:string)=>{
   assert.equal(tenant,"t");assert.equal(reservation,"r");
  }
 };
 const result=await executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},new Map([["official",{execute:async(_m:Model,r:typeof request)=>{
  assert.equal(r.tenant,"t");assert.equal(r.reservation,"r");assert.equal(r.usage.output,10);
  return {result:"ok",usage:{input:3,output:4}};
 }}]]),mutable);
 assert.equal(result,"ok");
});

test("authorized capability snapshot is independent of mutable catalog",async()=>{
 const capabilities=["text"];
 const catalogModel:Model={...model,capabilities};
 const auth={reserve:async()=>catalogModel,settle:async(_tenant:string,_reservation:string,m:Model)=>{
  assert.deepEqual(m.capabilities,["text"]);
 }};
 await executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},new Map([["official",{execute:async(m:Model)=>{
  capabilities.push("other");
  assert.deepEqual(m.capabilities,["text"]);
  assert.ok(Object.isFrozen(m.capabilities));
  return {result:"ok",usage:{input:1,output:1}};
 }}]]),request);
});

test("concurrent duplicate reservation denial cannot dispatch a second provider call",async()=>{
 const held=new Set<string>();
 let dispatched=0;
 const auth={
  reserve:async(r:typeof request)=>{
   const key=JSON.stringify([r.tenant,r.reservation]);
   if(held.has(key)) throw new Error("duplicate reservation");
   held.add(key);
   return model;
  },
  settle:async()=>{}
 };
 const providers=new Map([["official",{execute:async()=>{
  dispatched++;
  return {result:"ok",usage:{input:1,output:1}};
 }}]]);
 const results=await Promise.allSettled([
  executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},providers,request),
  executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},providers,request)
 ]);
 assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
 assert.equal(results.filter(r=>r.status==="rejected").length,1);
 assert.equal(dispatched,1);
});

for (const usage of [{input:11,output:4},{input:3,output:11}]) {
 test("confirmed excess usage is settled exactly once and never returned or retried: "+JSON.stringify(usage),async()=>{
  let dispatched=0;
  const charges:unknown[]=[];
  const auth={reserve:async()=>model,settle:async(tenant:string,reservation:string,m:Model,actual:typeof usage)=>{
   charges.push({tenant,reservation,model:m.id,actual});
  }};
  await assert.rejects(executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},new Map([["official",{execute:async()=>{
   dispatched++;return {result:"must not escape",usage};
  }}]]),request),(error:unknown)=>error instanceof EconomyUsageLimitExceeded && error.reservation==="r" && error.modelId==="m");
  assert.equal(dispatched,1);
  assert.deepEqual(charges,[{tenant:"t",reservation:"r",model:"m",actual:usage}]);
 });
}


test("invalid or missing hard token ceilings fail closed before reserving or dispatching",async()=>{
 let reserved=0,dispatched=0;
 const auth={reserve:async()=>{reserved++;return model},settle:async()=>{}};
 const providers=new Map([["official",{execute:async()=>{dispatched++;return {result:"ok",usage:{input:1,output:1}}}}]]);
 for(const usage of [
  {input:10,output:0},
  {input:-1,output:10},
  {input:10,output:-1},
  {input:NaN,output:10},
  {input:10,output:Infinity},
  {input:Number.MAX_SAFE_INTEGER,output:10},
  {input:1.5,output:10},
 ]){
  await assert.rejects(executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},providers,{...request,usage}),/Invalid provider token limits/);
 }
 assert.equal(reserved,0);assert.equal(dispatched,0);
});

 test("tenant-scoped reservations permit identical identifiers without cross-tenant settlement",async()=>{
 const held=new Set<string>();
 const settled:string[]=[];
 const auth={reserve:async(r:typeof request)=>{
  const key=JSON.stringify([r.tenant,r.reservation]);
  if(held.has(key)) throw new Error("duplicate");
  held.add(key);return model;
 },settle:async(tenant:string,reservation:string)=>{settled.push(JSON.stringify([tenant,reservation]));}};
 const providers=new Map([["official",{execute:async(_m:Model,r:typeof request)=>({result:r.tenant,usage:{input:1,output:1}})}]]);
 assert.deepEqual(await Promise.all([executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},providers,request),executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},providers,{...request,tenant:"other"})]),["t","other"]);
 assert.deepEqual(settled.sort(),[JSON.stringify(["other","r"]),JSON.stringify(["t","r"])].sort());
 });

test("invalid confirmed usage retains reservation without settlement or retry", async () => {
  for (const usage of [{input:NaN,output:1},{input:1,output:-1},{input:1.5,output:1},{input:1,output:Infinity},{input:Number.MAX_SAFE_INTEGER,output:1}]) {
    let dispatched=0, settled=0;
    const auth={reserve:async()=>model,settle:async()=>{settled++}};
    const providers=new Map([["official",{execute:async()=>{dispatched++;return {result:"invalid",usage}}}]]);
    await assert.rejects(executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},providers,request),EconomyReconciliationRequired);
    assert.equal(dispatched,1);
    assert.equal(settled,0);
  }
});

test("registry replacement during reservation cannot redirect authorized dispatch", async () => {
 let original=0, replacement=0;
 const providers=new Map([["official",{execute:async()=>{
  original++;return {result:"original",usage:{input:1,output:1}};
 }}]]);
 const auth={reserve:async()=>{
  providers.set("official",{execute:async()=>{
   replacement++;return {result:"replacement",usage:{input:1,output:1}};
  }});
  return model;
 },settle:async()=>{}};
 assert.equal(await executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},providers,request),"original");
 assert.equal(original,1);
 assert.equal(replacement,0);
});

test("adapter method replacement during reservation cannot redirect dispatch", async () => {
 const adapter = {execute: async () => ({result:"original",usage:{input:1,output:1}})};
 const auth = {reserve:async()=>{
  adapter.execute = async () => ({result:"replacement",usage:{input:1,output:1}});
  return model;
 },settle:async()=>{}};
 assert.equal(await executeEconomy({release:async()=>{throw new Error("unexpected release")},...auth},new Map([["official",adapter]]),request),"original");
});
