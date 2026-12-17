// SPDX-License-Identifier: AGPL-3.0-only
import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import {bancoDeTeste,type BancoDeTeste} from "./banco-de-teste.ts";
import {PgEconomyScheduler} from "./economia-scheduler.ts";
let db:BancoDeTeste;
before(async()=>{db=await bancoDeTeste()});
after(async()=>{await db?.fechar()});
test("durable claims isolate users and tenants and prevent duplicate dispatch",async()=>{
 const a=new PgEconomyScheduler(db.db,"scheduler-a"), b=new PgEconomyScheduler(db.db,"scheduler-b");
 await a.enqueue({id:"r",tenant:"t",priority:1,dueAt:10});
 assert.equal(await b.claim("t",10),undefined);
 assert.equal(await a.claim("other",10),undefined);
 assert.equal(await a.claim("t",9),undefined);
 const restarted=new PgEconomyScheduler(db.db,"scheduler-a");
 const claims=await Promise.all([a.claim("t",10),restarted.claim("t",10)]);
 assert.equal(claims.filter(Boolean).length,1);
 const claim=claims.find(c=>c!==undefined)!;
 assert.deepEqual(await restarted.claimed("t"),[{id:"r",tenant:"t",priority:1,dueAt:10}]);
 assert.deepEqual(await b.claimed("t"),[]);
 assert.deepEqual(await restarted.claimed("other"),[]);
 await assert.rejects(b.complete("t","r",claim.token),/Unknown/);
 await assert.rejects(a.complete("t","r","wrong"),/Unknown/);
 await restarted.complete("t","r",claim.token);
 assert.deepEqual(await restarted.claimed("t"),[]);
 await assert.rejects(a.enqueue({id:"r",tenant:"t",priority:1,dueAt:10}));
 assert.equal(await a.claim("t",10),undefined);
});
