import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cost, route, BudgetGuardian, QuotaManager, withFallback } from './index.ts';
import type { Model } from './index.ts';
const model: Model = {id:'a',provider:'official',inputMicrosPerMillion:1000000,outputMicrosPerMillion:2000000,quality:8,capabilities:['text'],authorized:true};
test('integer microdollar cost and validation',()=>{
  assert.equal(cost(model,{input:10,output:5}),20);
  assert.throws(()=>cost(model,{input:-1,output:0}));
  assert.equal(cost({...model,inputMicrosPerMillion:1},{input:1,output:0}),1);
  assert.throws(()=>cost({...model,inputMicrosPerMillion:Number.MAX_SAFE_INTEGER},{input:Number.MAX_SAFE_INTEGER,output:0}),/overflow/);
});
test('routing excludes unauthorized, insufficient quality and expensive models',()=>{
  const models=[model,{...model,id:'b',authorized:false},{...model,id:'c',quality:1},{...model,id:'d',inputMicrosPerMillion:100000000}];
  assert.deepEqual(route(models,{capability:'text',minQuality:5,usage:{input:10,output:5},maxMicros:20}).map(m=>m.id),['a']);
});
test('reservations prevent overlapping overspend and isolate tenants',()=>{
  const g=new BudgetGuardian();
  g.configure('a',100);g.configure('b',100);
  g.reserve('a','x',70);
  assert.throws(()=>g.reserve('a','y',31));
  assert.throws(()=>g.settle('b','x',1));
  assert.equal(g.remaining('b'),100);
  g.settle('a','x',80);
  assert.equal(g.remaining('a'),20);
  g.reserve('a','y',20);g.release('a','y');
  assert.equal(g.remaining('a'),20);
});
test('overrun is recorded and blocks further positive spend',()=>{
  const g=new BudgetGuardian();g.configure('a',10);g.reserve('a','x',10);g.settle('a','x',11);
  assert.equal(g.remaining('a'),0);assert.throws(()=>g.reserve('a','y',1));
});
test('budget settlement overflow preserves reservation and state',()=>{
  const g=new BudgetGuardian();g.configure('a',Number.MAX_SAFE_INTEGER);
  g.reserve('a','x',Number.MAX_SAFE_INTEGER);g.settle('a','x',Number.MAX_SAFE_INTEGER);
  g.reserve('a','zero',0);
  assert.throws(()=>g.settle('a','zero',1),/overflow/);
  g.release('a','zero');
});
test('quota reserves atomically within one process and isolates tenant/model',()=>{
  let now=1000;
  const q=new QuotaManager(1000,()=>now);
  q.configure('a','m1',10);q.configure('b','m1',10);q.configure('a','m2',10);
  q.reserve('a','m1','x',8);
  assert.throws(()=>q.reserve('a','m1','y',3));
  assert.equal(q.remaining('b','m1'),10);
  assert.equal(q.remaining('a','m2'),10);
  q.settle('a','m1','x',9);
  assert.equal(q.remaining('a','m1'),1);
  now=2000;
  assert.equal(q.remaining('a','m1'),10);
});
test('quota does not silently discard outstanding reservations when window expires',()=>{
  let now=0;
  const q=new QuotaManager(100,()=>now);q.configure('a','m',5);q.reserve('a','m','x',5);
  now=200;
  assert.equal(q.remaining('a','m'),0);
  q.settle('a','m','x',5);
  assert.equal(q.remaining('a','m'),5);
});
test('fallback skips unauthorized models and stops on nonretryable errors',async()=>{
  const candidates=[{...model,id:'unauthorized',authorized:false},model,{...model,id:'next'}];
  const called:string[]=[];
  const value=await withFallback(candidates,async m=>{
    called.push(m.id);
    if(m.id==='a')throw new Error('temporary');
    return 'ok';
  },{maxAttempts:2,retryable:e=>e instanceof Error && e.message==='temporary'});
  assert.equal(value,'ok');assert.deepEqual(called,['a','next']);
  await assert.rejects(withFallback(candidates,async()=>{throw new Error('fatal')},{maxAttempts:2,retryable:()=>false}),/fatal/);
});
