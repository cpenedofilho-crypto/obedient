// SPDX-License-Identifier: AGPL-3.0-only
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { bancoDeTeste, type BancoDeTeste } from "./banco-de-teste.ts";
import { comoUsuario, comoOperador } from "./sessao.ts";
import { PgEconomyBudget } from "./economia.ts";

let banco: BancoDeTeste;
before(async()=>{banco=await bancoDeTeste()});
after(async()=>{await banco?.fechar()});
const exec = <T>(u: string, fn: (b: PgEconomyBudget)=>Promise<T>) =>
  comoUsuario(banco.db,u,tx=>fn(new PgEconomyBudget(tx)));

test("persistent economy budgets are isolated by authenticated user and tenant",async()=>{
  await exec("eco-ana",b=>b.configure("a",100));
  await exec("eco-ana",b=>b.configure("b",100));
  await exec("eco-bia",b=>b.configure("a",100));
  await exec("eco-ana",b=>b.reserve("a","hold",70));
  await assert.rejects(exec("eco-ana",b=>b.reserve("a","over",31)),/denied/);
  assert.equal(await exec("eco-ana",b=>b.remaining("b")),100);
  assert.equal(await exec("eco-bia",b=>b.remaining("a")),100);
  await assert.rejects(exec("eco-bia",b=>b.settle("a","hold",1)),/Unknown/);
  await exec("eco-ana",b=>b.settle("a","hold",80));
  assert.equal(await exec("eco-ana",b=>b.remaining("a")),20);
  await exec("eco-ana",b=>b.reserve("a","next",20));
  await exec("eco-ana",b=>b.release("a","next"));
  assert.equal(await exec("eco-ana",b=>b.remaining("a")),20);
});

test("budget reservations serialize between independent transactions",async()=>{
  await exec("eco-race",b=>b.configure("a",100));
  const outcomes=await Promise.allSettled(
    Array.from({length:4},(_,i)=>exec("eco-race",b=>b.reserve("a",String(i),40)))
  );
  assert.equal(outcomes.filter(x=>x.status==="fulfilled").length,2);
  assert.equal(await exec("eco-race",b=>b.remaining("a")),20);
});

test("overspend is recorded, blocking additional positive reservations",async()=>{
  await exec("eco-overrun",b=>b.configure("a",10));
  await exec("eco-overrun",b=>b.reserve("a","initial",10));
  await exec("eco-overrun",b=>b.settle("a","initial",12));
  assert.equal(await exec("eco-overrun",b=>b.remaining("a")),0);
  await assert.rejects(exec("eco-overrun",b=>b.reserve("a","blocked",1)),/denied/);
});

test("anonymous and operator roles cannot access tenant budgets",async()=>{
  await assert.rejects(comoOperador(banco.db,async tx=>new PgEconomyBudget(tx).configure("a",10)),/Authenticated user required|permission denied/);
  const rows=await banco.db.query<{ user_id: string }>("select user_id from obedient.economy_budgets");
  assert.ok(rows.rows.length >= 1, "owner fixture can inspect rows; operator cannot");
});
