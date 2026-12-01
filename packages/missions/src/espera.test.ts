// SPDX-License-Identifier: AGPL-3.0-only
//
// Espera por sistema externo (D20, M6): a missão dorme sem gastar tentativa, dentro de 5 min a 6 h e
// do prazo final, até MAX_ESPERAS; depois, para e pede a pessoa.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { AuditTrail, EthicsEngine, InMemoryAuditSink } from "@obedient/ethics-engine";
import { ESPERA_MAXIMA_MS, ESPERA_MINIMA_MS, ESPERA_SEM_MUDANCA_MAXIMA_MS, InMemoryMissionStore, MAX_ESPERAS, MAX_ESPERAS_SEM_MUDANCA, Missoes } from "./index.ts";

const T0 = new Date("2026-11-20T12:00:00Z");
const setup = () => {
  const clock = new ManualClock(T0);
  const sink = new InMemoryAuditSink();
  return { clock, sink, missoes: new Missoes(new InMemoryMissionStore(), new EthicsEngine({ clock, audit: new AuditTrail(sink, clock) }), clock) };
};
const esperar = (ms: number, rodada: unknown = { conversa: 1 }) => async () => ({ tipo: "aguardando_externo" as const, ate: new Date(T0.getTime() + ms), motivo: "o Growth OS espera uma pessoa", rodada, custoCentavos: 1 });

describe("espera por sistema externo (D20, M6)", () => {
  it("dorme até a hora pedida, sem gastar tentativa, guardando a conversa; antes da hora, não anda", async () => {
    const { missoes, sink, clock } = setup();
    const m = await missoes.criar("ana", "obedient", "x", { maxTentativas: 1 });
    const d = await missoes.avancar(m.id, esperar(60 * 60_000));
    assert.deepEqual([d.estado, d.tentativas, d.esperas, d.proximaTentativaEm?.getTime(), d.rodada], ["retrying", 0, 1, T0.getTime() + 3_600_000, { conversa: 1 }]);
    assert.ok((await sink.entries("ana")).some((e) => e.event === "mission.waiting_external"));
    assert.equal((await missoes.reservar(m.id)).reservada, false, "antes da hora");
    clock.advance(3_600_000);
    const r = await missoes.reservar(m.id);
    assert.ok(r.reservada, "com 1 tentativa só, a espera não a consumiu");
    assert.deepEqual([r.missao.tentativas, r.missao.rodada], [1, { conversa: 1 }]);
  });

  it("a hora pedida fica entre 5 min e 6 h, e nunca depois do prazo final", async () => {
    const { missoes } = setup();
    const a = await missoes.criar("ana", "obedient", "a");
    assert.equal((await missoes.avancar(a.id, esperar(1_000))).proximaTentativaEm!.getTime(), T0.getTime() + ESPERA_MINIMA_MS);
    const b = await missoes.criar("ana", "obedient", "b");
    assert.equal((await missoes.avancar(b.id, esperar(48 * 3_600_000))).proximaTentativaEm!.getTime(), T0.getTime() + ESPERA_MAXIMA_MS);
    const prazo = new Date(T0.getTime() + 30 * 60_000);
    const c = await missoes.criar("ana", "obedient", "c", { mandato: { prazoFinalEm: prazo } });
    assert.equal((await missoes.avancar(c.id, esperar(3_600_000))).proximaTentativaEm!.getTime(), prazo.getTime());
  });

  it("depois de MAX_ESPERAS, para e pede a pessoa; tentar de novo zera as esperas", async () => {
    const { missoes, clock } = setup();
    const m = await missoes.criar("ana", "obedient", "x");
    let fim = m;
    for (let i = 0; i <= MAX_ESPERAS; i++) {
      // O outro sistema anda a cada espera (situação nova): só o teto de esperas para a missão.
      const situacao = i.toString(16).padStart(64, "0");
      fim = await missoes.avancar(m.id, async () => ({ tipo: "aguardando_externo", ate: new Date(clock.now().getTime() + ESPERA_MINIMA_MS), motivo: "x", custoCentavos: 0, situacao }));
      clock.advance(ESPERA_MINIMA_MS);
    }
    assert.equal(fim.estado, "blocked");
    assert.match(fim.impedimento!, new RegExp(`Esperou o outro sistema ${MAX_ESPERAS} vezes`));
    const de = await missoes.tentarDeNovo("ana", m.id);
    assert.equal(de.esperas, 0);
  });

  it("o planejador não espera: vira falha passageira", async () => {
    const { missoes } = setup();
    const m = await missoes.criar("ana", "obedient", "x", { planejar: true });
    const f = await missoes.avancar(m.id, esperar(3_600_000));
    assert.deepEqual([f.estado, f.esperas], ["retrying", 0]);
  });
});

describe("espera que não muda nada (Autonomous Loop Engine V1)", () => {
  const H = (c: string) => c.repeat(64);
  const esperarCom = (situacao?: string) => async () => ({ tipo: "aguardando_externo" as const, ate: new Date(0), motivo: "o Growth OS espera uma pessoa", custoCentavos: 1, ...(situacao ? { situacao } : {}) });

  it("a mesma situação lida, espera após espera, para a missão em MAX_ESPERAS_SEM_MUDANCA e chama a pessoa", async () => {
    const { missoes, clock } = setup();
    const m = await missoes.criar("ana", "obedient", "Esperar o PR");
    let d = await missoes.avancar(m.id, esperarCom(H("a")));
    for (let i = 0; i < MAX_ESPERAS_SEM_MUDANCA; i++) {
      clock.advance(ESPERA_MINIMA_MS);
      d = await missoes.avancar(m.id, esperarCom(H("a")));
    }
    assert.equal(d.estado, "blocked");
    assert.equal(d.esperasSemMudanca, MAX_ESPERAS_SEM_MUDANCA);
    assert.match(d.impedimento!, /sem nenhuma mudança lá nem aqui/);
  });

  it("a situação que muda zera a contagem: a espera segue enquanto o outro lado anda", async () => {
    const { missoes, clock } = setup();
    const m = await missoes.criar("ana", "obedient", "Esperar o PR");
    let d = await missoes.avancar(m.id, esperarCom(H("0")));
    for (let i = 1; i <= MAX_ESPERAS_SEM_MUDANCA + 3; i++) {
      clock.advance(ESPERA_MINIMA_MS);
      d = await missoes.avancar(m.id, esperarCom(H(i.toString(16))));
    }
    assert.deepEqual([d.estado, d.esperasSemMudanca], ["retrying", 0]);
  });

  it("esperar sem ler a situação conta como sem mudança (não há prova de que algo andou)", async () => {
    const { missoes, clock } = setup();
    const m = await missoes.criar("ana", "obedient", "Esperar");
    let d = await missoes.avancar(m.id, esperarCom());
    for (let i = 0; i < MAX_ESPERAS_SEM_MUDANCA - 1; i++) {
      clock.advance(ESPERA_MINIMA_MS);
      d = await missoes.avancar(m.id, esperarCom());
    }
    assert.equal(d.estado, "blocked");
  });

  it("48 h sem mudança param a missão mesmo com poucas esperas (agendador atrasado)", async () => {
    const { missoes, clock } = setup();
    const m = await missoes.criar("ana", "obedient", "Esperar");
    let d = await missoes.avancar(m.id, esperarCom(H("a")));
    // O agendador atrasou (cada volta 12 h depois da hora): o tempo para antes da contagem.
    for (let i = 0; i < 9 && d.estado !== "blocked"; i++) {
      clock.advance(ESPERA_SEM_MUDANCA_MAXIMA_MS / 4);
      d = await missoes.avancar(m.id, esperarCom(H("a")));
    }
    assert.equal(d.estado, "blocked");
    assert.match(d.impedimento!, /\(48 h\)/);
    assert.ok(d.esperasSemMudanca < MAX_ESPERAS_SEM_MUDANCA, "parou pelo tempo, não pela contagem");
  });

  it("situação fora do formato de hash é ignorada (não vira prova de mudança)", async () => {
    const { missoes, clock } = setup();
    const m = await missoes.criar("ana", "obedient", "Esperar");
    let d = await missoes.avancar(m.id, esperarCom("o agente disse que mudou"));
    clock.advance(ESPERA_MINIMA_MS);
    d = await missoes.avancar(m.id, esperarCom("mudou de novo, confia"));
    assert.equal(d.esperasSemMudanca, 2);
    assert.equal(d.esperaSituacao, null);
  });
});
