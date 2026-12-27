// SPDX-License-Identifier: AGPL-3.0-only
import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import {bancoDeTeste,type BancoDeTeste} from "./banco-de-teste.ts";
import {PgRoiTracker} from "./economia-roi.ts";
let db:BancoDeTeste;
before(async()=>{db=await bancoDeTeste()});
after(async()=>{await db?.fechar()});
test("persistent ROI is idempotent, isolated and exact",async()=>{
 const a=new PgRoiTracker(db.db,"roi-a"),b=new PgRoiTracker(db.db,"roi-b");
 const outcome={id:"one",costMicros:100,realizedValueMicros:250};
 await Promise.all([a.record("t",outcome),a.record("t",outcome)]);
 await assert.rejects(a.record("t",{...outcome,costMicros:101}),/Conflicting/);
 const restarted=new PgRoiTracker(db.db,"roi-a");
 assert.deepEqual(await restarted.summary("t"),{count:1,costMicros:100n,realizedValueMicros:250n,netMicros:150n,roiBasisPoints:15000n});
 assert.equal((await b.summary("t")).count,0);
 assert.equal((await a.summary("other")).roiBasisPoints,null);
});
