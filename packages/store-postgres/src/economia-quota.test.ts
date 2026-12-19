// SPDX-License-Identifier: AGPL-3.0-only
import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import {bancoDeTeste,type BancoDeTeste} from "./banco-de-teste.ts";
import {comoUsuario} from "./sessao.ts";
import {PgEconomyQuota} from "./economia-quota.ts";
let db:BancoDeTeste;
before(async()=>{db=await bancoDeTeste()});
after(async()=>{await db?.fechar()});
const run=<T>(u:string,fn:(q:PgEconomyQuota)=>Promise<T>,now=0)=>comoUsuario(db.db,u,tx=>fn(new PgEconomyQuota(tx,()=>now)));
test("quota persists and serializes competing reservations",async()=>{
 await run("quota-a",q=>q.configure("t","m",10,100));
 const results=await Promise.allSettled([1,2,3].map(i=>run("quota-a",q=>q.reserve("t","m",String(i),5))));
 assert.equal(results.filter(r=>r.status==="fulfilled").length,2);
 assert.equal(await run("quota-a",q=>q.remaining("t","m")),0);
 await assert.rejects(run("quota-b",q=>q.remaining("t","m")),/Unknown quota/);
});
test("expired window preserves holds until settled and then resets",async()=>{
 await run("quota-c",q=>q.configure("t","m",10,100));
 await run("quota-c",q=>q.reserve("t","m","r",10));
 assert.equal(await run("quota-c",q=>q.remaining("t","m"),200),0);
 await run("quota-c",q=>q.settle("t","m","r",12),200);
 assert.equal(await run("quota-c",q=>q.remaining("t","m"),200),10);
});
