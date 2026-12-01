// SPDX-License-Identifier: AGPL-3.0-only
// Falha durante a persistência (Recovery, Autonomous Loop Engine V1): o banco cai na hora de gravar a
// conclusão da tentativa. A missão não fica perdida nem conclui pela metade: continua reservada, volta a
// ser devida quando a reserva vence, a interrupção fica registrada, e o efeito que já tinha acontecido não
// conta de novo nem é refeito.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { AuditTrail, EthicsEngine, InMemoryAuditSink } from "@obedient/ethics-engine";
import { type Executor, InMemoryMissionStore, type Missao, Missoes, PRAZO_RESERVA_MS } from "./index.ts";

class StoreQueCai extends InMemoryMissionStore {
  falharNoProximoUpdate = false;
  override async update(m: Missao, versaoLida: number) {
    if (this.falharNoProximoUpdate) {
      this.falharNoProximoUpdate = false;
      throw new Error("conexão com o banco perdida no commit");
    }
    return super.update(m, versaoLida);
  }
}

describe("falha durante a persistência da conclusão", () => {
  it("a missão continua reservada, é retomada depois do prazo e não refaz nem recontabiliza o efeito", async () => {
    const clock = new ManualClock(new Date("2026-12-01T12:00:00Z"));
    const sink = new InMemoryAuditSink();
    const motor = new EthicsEngine({ clock, audit: new AuditTrail(sink, clock) });
    const store = new StoreQueCai();
    const missoes = new Missoes(store, motor, clock);
    const m = await missoes.criar("ana", "obedient", "Atualizar o relatório", { maxTentativas: 5 });

    let efeitosFeitos = 0;
    const exec: Executor = async (x) => {
      // O efeito é idempotente pela identidade: só acontece se ainda não aconteceu (como a tarefa do plano).
      if (efeitosFeitos === 0) {
        efeitosFeitos++;
        store.registrarEfeito(x.id, "escrita:relatorio", x.tentativas);
      }
      return { tipo: "falha_temporaria", erro: "verificação ainda vermelha", custoCentavos: 1 };
    };

    store.falharNoProximoUpdate = false;
    const r = await missoes.reservar(m.id, "worker-1");
    assert.equal(r.reservada, true);
    if (!r.reservada) return;
    const resultado = await exec(r.missao);
    store.falharNoProximoUpdate = true;
    await assert.rejects(missoes.concluir(r.missao, resultado), /conexão com o banco perdida/);

    const parada = (await missoes.get(m.id))!;
    assert.equal(parada.estado, "running", "nada foi gravado pela metade: a missão segue como estava na reserva");
    assert.deepEqual(parada.historicoEstrategia, []);

    clock.advance(PRAZO_RESERVA_MS + 1);
    const retomada = await missoes.avancar(m.id, exec);
    assert.equal(retomada.estado, "retrying");
    assert.equal(retomada.tentativas, 2);
    assert.equal(efeitosFeitos, 1, "o efeito não foi refeito");
    assert.deepEqual(retomada.historicoEstrategia.map((p) => p.evidencia === null), [true], "o efeito da tentativa perdida não conta como progresso da seguinte");
    assert.ok(sink.all().some((e) => e.event === "mission.attempt_interrupted"));
  });
});
