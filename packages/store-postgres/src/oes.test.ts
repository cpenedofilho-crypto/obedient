// SPDX-License-Identifier: AGPL-3.0-only

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Executor } from "./db.ts";
import { lerOesPiloto } from "./oes.ts";

const inicio = new Date("2026-12-01T00:00:00Z");
const fim = new Date("2026-12-02T00:00:00Z");

const executor = (r: Record<string, unknown>, observar?: (sql: string, params: unknown[]) => void): Executor => ({
  query: async <R>(sql: string, params: unknown[] = []) => {
    observar?.(sql, params);
    return { rows: [r as R] };
  },
  exec: async () => assert.fail("O OES não deve escrever"),
});

test("sem amostra é ausência de dados, não nota zero", async () => {
  const r = await lerOesPiloto(executor({ encerradas: "0", feitas: "0", verificadas: "0", canceladas: "0" }), inicio, fim);
  assert.equal(r.status, "sem_amostra");
  assert.equal(r.oes, null);
  assert.equal(r.conclusao.percentual, null);
  assert.equal(r.conclusoesComProva.percentual, null);
});

test("proporções mantêm os denominadores e não inventam nota composta", async () => {
  const r = await lerOesPiloto(executor({ encerradas: "7", feitas: "3", verificadas: "2", canceladas: "1" }, (sql, params) => {
    assert.match(sql, /user_id = obedient\.current_user_id\(\)/);
    assert.deepEqual(params, [inicio, fim]);
  }), inicio, fim);
  assert.deepEqual(r.conclusao, { numerador: 3, denominador: 7, percentual: 42.9, pesoProposto: 30 });
  assert.deepEqual(r.conclusoesComProva, { numerador: 2, denominador: 3, percentual: 66.7 });
  assert.equal(r.canceladas, 1);
  assert.equal(r.oes, null);
  assert.equal(r.status, "formula_incompleta");
});

test("recusa janelas inválidas antes de consultar", async () => {
  const nunca = executor({}, () => assert.fail("não consultar janela inválida"));
  for (const limite of [inicio, new Date("invalida"), new Date("2027-04-01T00:00:00Z")]) {
    await assert.rejects(lerOesPiloto(nunca, inicio, limite), RangeError);
  }
});

test("recusa agregados incoerentes", async () => {
  await assert.rejects(lerOesPiloto(executor({ encerradas: 2, feitas: 1, verificadas: 2, canceladas: 0 }), inicio, fim), /inconsistentes/);
});
