import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cost, route, BudgetGuardian } from './index.ts';
import type { Model } from './index.ts';
const model: Model = {id:'a',provider:'official',inputMicrosPerMillion:1000000,outputMicrosPerMillion:2000000,quality:8,capabilities:['text'],authorized:true};
test('integer microdollar cost and validation',()=>{
  assert.equal(cost(model,{input:10,output:5}),20);
  assert.throws(()=>cost(model,{input:-1,output:0}));
  assert.equal(cost({...model,inputMicrosPerMillion:1},{input:1,output:0}),1);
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
