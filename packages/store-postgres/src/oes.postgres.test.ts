// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { VOCABULARIO_OBEDIENT } from "@obedient/event-bus";
import { bancoDeTeste } from "./banco-de-teste.ts";
import { BarramentoPostgres, comoUsuario, missoesNaTransacao, motorNaTransacao, PgMissionStore } from "./index.ts";
import { lerOesPiloto } from "./oes.ts";

test("OES agrega outbox e provas sem duplicar missões nem cruzar pessoas", async () => {
  const banco = await bancoDeTeste();
  try {
    const inicio = new Date("2026-12-01T00:00:00Z");
    const fim = new Date("2026-12-02T00:00:00Z");
    const clock = new ManualClock(inicio);
    const ana = "oes-ana";
    const bia = "oes-bia";
    const contexto = (organizationId: string) => ({ organizationId, source: "obedient", ator: { tipo: "system" as const } });
    const evento = (type: string, entityId: string, desfecho: string, tentativa = 1) => ({
      type, entityType: "mission", entityId, payload: { desfecho, tentativa },
    });
    await comoUsuario(banco.db, ana, async tx => {
      const ms = missoesNaTransacao(tx, motorNaTransacao(tx, { clock }), clock);
      const m = await ms.criar(ana, "obedient", "Objetivo sigiloso");
      const n = await ms.criar(ana, "obedient", "Concluiu sem critério");
      const store = new PgMissionStore(tx);
      await store.gravarEvidencias({ ...m, tentativas: 1 }, [
        { criterio: 0, tipo: "ferramenta_ok", ok: true, referencia: "1:3", detalhe: "Detalhe sigiloso" },
      ]);
      await store.gravarEvidencias({ ...n, tentativas: 1 }, [
        { criterio: null, tipo: "sem_criterio", ok: true, referencia: "1:1", detalhe: "Sem critério" },
      ]);
      const bus = new BarramentoPostgres(tx, VOCABULARIO_OBEDIENT, clock);
      await bus.publicar(contexto(ana), [
        evento("mission.completed", m.id, "feito"),
        evento("mission.completed", m.id, "feito"),
        evento("mission.completed", n.id, "feito"),
        evento("mission.completed", randomUUID(), "nao_sei"),
        evento("mission.failed", randomUUID(), "nao_consegui"),
        evento("mission.cancelled", randomUUID(), "cancelado"),
      ]);
    });
    await comoUsuario(banco.db, bia, (tx) => new BarramentoPostgres(tx, VOCABULARIO_OBEDIENT, clock)
      .publicar(contexto(bia), [evento("mission.completed", randomUUID(), "feito")]));
    await comoUsuario(banco.db, ana, (tx) => new BarramentoPostgres(tx, VOCABULARIO_OBEDIENT, new ManualClock(fim))
      .publicar(contexto(ana), [evento("mission.completed", randomUUID(), "feito")]));
    const r = await comoUsuario(banco.db, ana, (tx) => lerOesPiloto(tx, inicio, fim));
    assert.deepEqual(r.conclusao, { numerador: 2, denominador: 4, percentual: 50, pesoProposto: 30 });
    assert.deepEqual(r.conclusoesComProva, { numerador: 1, denominador: 2, percentual: 50 });
    assert.equal(r.canceladas, 1);
    assert.equal(r.oes, null);
    assert.doesNotMatch(JSON.stringify(r), /sigiloso/);
    const outra = await comoUsuario(banco.db, bia, (tx) => lerOesPiloto(tx, inicio, fim));
    assert.equal(outra.conclusao.denominador, 1);
    assert.equal(outra.conclusoesComProva.numerador, 0);
  } finally {
    await banco.fechar();
  }
});
