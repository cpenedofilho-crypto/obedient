import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('persistent budget rejects oversubscription and isolates tenants', async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL('./budget-storage.sql', import.meta.url), 'utf8'));
    await db.exec("INSERT INTO intelligence_economy.budget_accounts(tenant_id,limit_micros) VALUES ('a',100),('b',100)");
    const reserve = (tenant: string, id: string, amount: number) =>
      db.query('SELECT intelligence_economy.reserve_budget($1,$2,$3)', [tenant,id,amount]);
    const finish = (tenant: string, id: string, amount: number | null) =>
      db.query('SELECT intelligence_economy.finish_budget($1,$2,$3)', [tenant,id,amount]);
    await reserve('a','same',70);
    await assert.rejects(reserve('a','other',31));
    await reserve('b','same',100);
    await finish('a','same',80);
    await finish('a','same',80);
    await assert.rejects(finish('a','same',81));
    await assert.rejects(reserve('a','other',21));
    await reserve('a','other',20);
    await finish('a','other',null);
    await finish('a','other',null);
    await reserve('a','next',20);
    const rows = await db.query<{tenant_id:string; spent:string}>(
      'SELECT tenant_id, spent_micros::text AS spent FROM intelligence_economy.budget_accounts ORDER BY tenant_id');
    assert.deepEqual(rows.rows,[{tenant_id:'a',spent:'80'},{tenant_id:'b',spent:'0'}]);
    await assert.rejects(finish('b','next',0));
  } finally {
    await db.close();
  }
});

test('budget storage denies public access and rejects invalid amounts', async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL('./budget-storage.sql', import.meta.url), 'utf8'));
    await db.exec("INSERT INTO intelligence_economy.budget_accounts(tenant_id,limit_micros) VALUES ('a',100)");
    await db.exec('CREATE ROLE budget_untrusted');
    await db.exec('SET ROLE budget_untrusted');
    try {
      await assert.rejects(db.query("SELECT intelligence_economy.reserve_budget('a','unauthorized',1)"));
      await assert.rejects(db.query('SELECT * FROM intelligence_economy.budget_accounts'));
    } finally {
      await db.exec('RESET ROLE');
    }
    for (const amount of [-1, null, '9007199254740992']) {
      await assert.rejects(db.query('SELECT intelligence_economy.reserve_budget($1,$2,$3)', ['a','invalid',amount]));
    }
    await db.query("SELECT intelligence_economy.reserve_budget('a','valid',100)");
    await assert.rejects(db.query("SELECT intelligence_economy.reserve_budget('a','valid',0)"));
    await assert.rejects(db.query("SELECT intelligence_economy.finish_budget('a','valid',-1)"));
    await db.query("SELECT intelligence_economy.finish_budget('a','valid',100)");
    const result = await db.query<{spent:string}>("SELECT spent_micros::text AS spent FROM intelligence_economy.budget_accounts WHERE tenant_id='a'");
    assert.deepEqual(result.rows, [{ spent: '100' }]);
  } finally {
    await db.close();
  }
});
