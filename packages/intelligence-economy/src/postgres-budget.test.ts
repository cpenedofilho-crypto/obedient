import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { PostgresBudgetGuardian } from './postgres-budget.ts';

test('adapter validates inputs before issuing SQL', async () => {
  const calls: unknown[][] = [];
  const guardian = new PostgresBudgetGuardian({query: async (sql, params) => { calls.push([sql, params]); }});
  await assert.rejects(guardian.reserve('a','id',-1));
  await assert.rejects(guardian.reserve('a','id',Number.MAX_SAFE_INTEGER+1));
  await assert.rejects(guardian.settle('a','id',NaN));
  await assert.rejects(guardian.release('','id'));
  assert.equal(calls.length,0);
  await guardian.reserve('a',"id'quoted",10);
  assert.deepEqual(calls[0],['SELECT intelligence_economy.reserve_budget($1,$2,$3)', ['a',"id'quoted",10]]);
});

test('adapter reserves, settles and releases through persistent storage', async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL('./budget-storage.sql', import.meta.url),'utf8'));
    await db.exec("INSERT INTO intelligence_economy.budget_accounts(tenant_id,limit_micros) VALUES ('a',100),('b',100)");
    const guardian = new PostgresBudgetGuardian({query: (sql,params) => db.query(sql,params)});
    await guardian.reserve('a','one',80);
    await assert.rejects(guardian.reserve('a','two',21));
    await assert.rejects(guardian.release('b','one'));
    await guardian.settle('a','one',70);
    await guardian.settle('a','one',70);
    await guardian.reserve('a','two',30);
    await guardian.release('a','two');
    await guardian.reserve('a','three',30);
    await guardian.reserve('b','one',100);
  } finally {
    await db.close();
  }
});
