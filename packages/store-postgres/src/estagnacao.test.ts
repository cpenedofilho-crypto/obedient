// SPDX-License-Identifier: AGPL-3.0-only
//
// Antiestagnação no banco (Autonomous Loop Engine V1): a evidência de progresso sai de mission_steps
// e mission_tasks (o que o banco viu), a estratégia e o histórico persistem na missão, a lista de
// estratégias é fechada também no banco, e a RLS separa as pessoas.

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { intervaloDepois } from "@obedient/missions";
import { bancoDeTeste, type BancoDeTeste } from "./banco-de-teste.ts";
import { PgMissionStore, comoUsuario, missoesNaTransacao, motorNaTransacao, passosNaTransacao } from "./index.ts";

const T0 = new Date("2026-12-01T12:00:00Z");
let banco: BancoDeTeste;
const clock = new ManualClock(T0);
before(async () => {
  banco = await bancoDeTeste();
});
after(() => banco.fechar());

let n = 0;
const usuario = (nome: string) => `${nome}-e${++n}`;
const missoes = <T>(u: string, fn: (m: ReturnType<typeof missoesNaTransacao>) => Promise<T>) => comoUsuario(banco.db, u, (tx) => fn(missoesNaTransacao(tx, motorNaTransacao(tx, { clock }), clock)));
const passos = <T>(u: string, fn: (p: ReturnType<typeof passosNaTransacao>) => Promise<T>) => comoUsuario(banco.db, u, (tx) => fn(passosNaTransacao(tx)));
const progresso = (u: string, id: string, t: number) => comoUsuario(banco.db, u, (tx) => new PgMissionStore(tx).progressoDaTentativa(id, t));
const H = (c: string) => c.repeat(64);

/** Uma chamada de ferramenta registrada como o executor registra: início com categoria e hash, depois o fim. */
async function chamada(u: string, missionId: string, tentativa: number, categoria: "READ" | "WRITE", hash: string, status = "succeeded") {
  const { seq } = await passos(u, (p) => p.registrar({ missionId, userId: u, tentativa, cerca: 0, criadoEm: clock.now(), tipo: "inicio", status: "chamando", ferramenta: "x/ferramenta", categoria, hashArgumentos: hash }));
  await passos(u, (p) => p.registrar({ missionId, userId: u, tentativa, cerca: 0, criadoEm: clock.now(), tipo: "ferramenta", status, fecha: { tentativa, seq } }));
}

describe("antiestagnação no banco", () => {
  it("progresso = escrita concluída nova; leitura, falha e efeito repetido não contam", async () => {
    const ana = usuario("ana");
    const m = await missoes(ana, (x) => x.criar(ana, "obedient", "Corrigir o teste"));
    await chamada(ana, m.id, 1, "WRITE", H("a"));
    const p1 = await progresso(ana, m.id, 1);
    assert.match(p1!, /^efeitos:[0-9a-f]{64}$/);
    await chamada(ana, m.id, 2, "READ", H("b"));
    await chamada(ana, m.id, 2, "WRITE", H("c"), "failed");
    assert.equal(await progresso(ana, m.id, 2), null, "leitura e escrita que falhou não são progresso");
    await chamada(ana, m.id, 3, "WRITE", H("a"));
    assert.equal(await progresso(ana, m.id, 3), null, "o mesmo efeito de antes não é progresso");
    await chamada(ana, m.id, 4, "WRITE", H("d"));
    const p4 = await progresso(ana, m.id, 4);
    assert.ok(p4 && p4 !== p1);
  });

  it("com plano aprovado (soTarefas), escrita não conta; tarefa feita conta", async () => {
    const ana = usuario("ana");
    const m = await missoes(ana, (x) => x.criar(ana, "obedient", "Com plano", { planejar: true }));
    await chamada(ana, m.id, 1, "WRITE", H("f"));
    assert.ok(await progresso(ana, m.id, 1), "sem a opção, a escrita conta");
    assert.equal(await comoUsuario(banco.db, ana, (tx) => new PgMissionStore(tx).progressoDaTentativa(m.id, 1, { soTarefas: true })), null);
  });

  it("RLS: outra pessoa não enxerga os efeitos da missão (progresso nulo, nada vaza)", async () => {
    const ana = usuario("ana");
    const bia = usuario("bia");
    const m = await missoes(ana, (x) => x.criar(ana, "obedient", "Missão da Ana"));
    await chamada(ana, m.id, 1, "WRITE", H("e"));
    assert.equal(await progresso(bia, m.id, 1), null);
    assert.ok(await progresso(ana, m.id, 1));
  });

  it("estratégia e histórico persistem; duas falhas sem efeito trocam a estratégia gravada", async () => {
    const ana = usuario("ana");
    const m = await missoes(ana, (x) => x.criar(ana, "obedient", "Publicar o relatório"));
    for (let k = 0; k < 2; k++) {
      const r = await missoes(ana, (x) => x.reservar(m.id, "teste"));
      assert.equal(r.reservada, true);
      const depois = await missoes(ana, (x) => x.concluir(r.missao, { tipo: "falha_temporaria", erro: "teste falhou", custoCentavos: 1 }));
      clock.advance(intervaloDepois(depois.tentativas) + 1);
    }
    const lida = await missoes(ana, (x) => x.get(m.id));
    assert.equal(lida!.estrategia, "diagnosticar");
    assert.deepEqual(lida!.historicoEstrategia, [{ estrategia: "direta", evidencia: null }, { estrategia: "direta", evidencia: null }]);
  });

  it("o banco recusa estratégia fora da lista e histórico que não é lista", async () => {
    const ana = usuario("ana");
    const m = await missoes(ana, (x) => x.criar(ana, "obedient", "Qualquer coisa"));
    await assert.rejects(comoUsuario(banco.db, ana, (tx) => tx.query("update obedient.missions set estrategia = 'sem_limites' where id = $1", [m.id])), /check constraint/);
    await assert.rejects(comoUsuario(banco.db, ana, (tx) => tx.query("update obedient.missions set historico_estrategia = '{}'::jsonb where id = $1", [m.id])), /check constraint/);
  });
});

describe("RLS nos catálogos (0019)", () => {
  it("as duas tabelas têm RLS; o app lê o catálogo de transições e não escreve nele; a troca de estado segue funcionando", async () => {
    const r = await banco.db.query<{ relname: string; relrowsecurity: boolean }>(
      "select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'obedient' and c.relname in ('mission_transitions', 'schema_migrations') order by 1",
    );
    assert.deepEqual(r.rows.map((x) => [x.relname, x.relrowsecurity]), [["mission_transitions", true], ["schema_migrations", true]]);
    const ana = usuario("ana");
    const pares = await comoUsuario(banco.db, ana, (tx) => tx.query<{ n: number }>("select count(*)::int as n from obedient.mission_transitions"));
    assert.ok(pares.rows[0]!.n > 10, "o app ainda lê o catálogo");
    await assert.rejects(comoUsuario(banco.db, ana, (tx) => tx.query("insert into obedient.mission_transitions (de, para) values ('completed', 'running')")), /permission denied/);
    await assert.rejects(comoUsuario(banco.db, ana, (tx) => tx.query("select 1 from obedient.schema_migrations")), /permission denied/);
    const m = await missoes(ana, (x) => x.criar(ana, "obedient", "Troca de estado com RLS no catálogo"));
    const r1 = await missoes(ana, (x) => x.reservar(m.id, "teste"));
    assert.equal(r1.reservada, true, "created → running passou pelo gatilho que lê o catálogo");
  });
});
