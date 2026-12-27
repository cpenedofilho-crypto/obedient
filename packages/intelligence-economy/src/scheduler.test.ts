// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { TaskScheduler } from "./scheduler.ts";
test("scheduler claims only due tasks of the requested tenant, highest priority first",()=>{
  const s=new TaskScheduler();
  s.enqueue({tenant:"a",id:"low",priority:1,dueAt:1});
  s.enqueue({tenant:"a",id:"high",priority:2,dueAt:2});
  s.enqueue({tenant:"a",id:"future",priority:3,dueAt:10});
  s.enqueue({tenant:"b",id:"high",priority:9,dueAt:1});
  assert.equal(s.claim("a",2)?.id,"high");
  assert.equal(s.claim("a",2)?.id,"low");
  assert.equal(s.claim("a",2),undefined);
  assert.equal(s.claim("b",2)?.id,"high");
  assert.equal(s.claim("a",10)?.id,"future");
});
test("scheduler rejects duplicates and invalid timestamps",()=>{
  const s=new TaskScheduler();
  const t={tenant:"a",id:"x",priority:1,dueAt:0};
  s.enqueue(t);
  assert.throws(()=>s.enqueue(t),/Duplicate/);
  assert.throws(()=>s.enqueue({...t,id:"y",dueAt:-1}),/Invalid/);
  assert.throws(()=>s.claim("a",NaN),/Invalid/);
});
