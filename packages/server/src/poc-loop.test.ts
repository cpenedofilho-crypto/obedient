// SPDX-License-Identifier: AGPL-3.0-only
//
// Prova de conceito do Autonomous Loop Engine V1, com o MOTOR REAL (Missoes + PgMissionStore +
// executorDeMissoes + processarMissoes) num banco descartável (PGlite no job "check", Postgres 17 no
// job "postgres") e um modelo roteirizado sintético. Nada sai para a rede; nenhum dado real.
//
// Roteiro: a missão começa sozinha (planejamento), a pessoa aprova o plano; a 1ª tentativa de execução
// encontra a dependência fora do ar; a 2ª lê e falha de novo (falha proposital); sem efeito novo em duas
// tentativas, a estratégia troca para "diagnosticar"; a 3ª implementa uma tarefa e o processo cai antes
// de concluir; vencida a reserva, outro processo retoma do registro, não repete a tarefa feita, faz a
// que falta e conclui com evidência verificada; o resultado tardio do processo que caiu é descartado.
// Com POC_LOG=1, imprime os estados (sem conteúdo de pessoa).

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { PRAZO_RESERVA_MS } from "@obedient/missions";
import { ErroModelo, type PedidoModelo, type RespostaModelo } from "@obedient/agent-orchestrator";
import { comoUsuario, missoesNaTransacao, motorNaTransacao } from "@obedient/store-postgres";
import { bancoDeTeste, type BancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { CONCLUIR, CONCLUIR_TAREFA, PROPOR_PLANO, executorDeMissoes, type ModeloComGasto } from "./executor.ts";
import { processarMissoes } from "./processador.ts";

const T0 = new Date("2026-12-01T12:00:00Z");
let banco: BancoDeTeste;
before(async () => {
  banco = await bancoDeTeste();
});
after(() => banco.fechar());

type Passo = (p: PedidoModelo) => RespostaModelo;
const resposta = (content: RespostaModelo["content"], stopReason: string): RespostaModelo => ({ content, stopReason, model: "sintetico", usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 } });
const usar = (id: string, name: string, input: Record<string, unknown>): Passo => () => resposta([{ type: "tool_use", id, name, input }], "tool_use");
const encerrar: Passo = () => resposta([{ type: "text", text: "Pronto." }], "end_turn");
const foraDoAr: Passo = () => {
  throw new ErroModelo("indisponivel", "dependência indisponível (529)", true);
};

/** Um modelo sintético: consome os passos em ordem, em todas as tentativas, e guarda os pedidos. */
function roteiro(...passos: Passo[]) {
  const pedidos: PedidoModelo[] = [];
  let i = 0;
  const novo = (): ModeloComGasto => ({
    gastoEmDolares: 0,
    async responder(p: PedidoModelo) {
      pedidos.push(structuredClone({ ...p, signal: undefined }) as unknown as PedidoModelo);
      const passo = passos[i++];
      if (!passo) throw new Error("roteiro acabou");
      return passo(p);
    },
  });
  return { novo, pedidos, chamadas: () => i };
}

describe("prova de conceito: Autonomous Loop Engine V1 com o motor real", () => {
  it("planeja, falha, troca de estratégia, cai no meio, retoma do registro sem repetir e conclui com evidência", async () => {
    const clock = new ManualClock(T0);
    const u = "poc-sintetico";
    const log: string[] = [];
    const missoes = <T>(fn: (ms: ReturnType<typeof missoesNaTransacao>) => Promise<T>) => comoUsuario(banco.db, u, (tx) => fn(missoesNaTransacao(tx, motorNaTransacao(tx, { clock }), clock)));
    const estado = async (rotulo: string, id: string) => {
      const m = (await missoes((ms) => ms.get(id)))!;
      const feitas = m.plano ? await missoes((ms) => ms.tarefasFeitas(m)) : [];
      log.push(`${rotulo}: estado=${m.estado} tentativa=${m.tentativas}/${m.maxTentativas} estrategia=${m.estrategia} historico=${m.historicoEstrategia.map((p) => `${p.estrategia}:${p.evidencia ? "efeito" : "nada"}`).join(",") || "-"} tarefas_feitas=${feitas.join(",") || "-"} cerca=${m.cerca}`);
      return m;
    };

    const r = roteiro(
      // Tentativa 1 (planejamento): só propor_plano existe.
      usar("p1", PROPOR_PLANO, { tarefas: [{ chave: "implementar", titulo: "Implementar a correção" }, { chave: "verificar", titulo: "Verificar o resultado", depende_de: ["implementar"] }] }),
      encerrar,
      // Tentativa 2: a dependência está fora do ar.
      foraDoAr,
      // Tentativa 3: falha proposital (o "teste" cai de novo antes de qualquer efeito).
      foraDoAr,
      // Tentativa 4 (estratégia nova): implementa e o processo cai antes de concluir (simulado abaixo).
      usar("m1", CONCLUIR_TAREFA, { chave: "implementar" }),
      encerrar,
      // Tentativa 5 (outro processo): tenta marcar de novo a feita (não duplica), faz a que falta, conclui.
      usar("m2", CONCLUIR_TAREFA, { chave: "implementar" }),
      usar("m3", CONCLUIR_TAREFA, { chave: "verificar" }),
      usar("fim", CONCLUIR, { tipo: "feito", explicacao: "Correção implementada e verificada." }),
      encerrar,
    );
    const executor = executorDeMissoes({ db: banco.db, conexoes: null, novoModelo: r.novo, centavosPorDolar: 600, clock });
    const worker = (nome: string) => processarMissoes(banco.db, u, executor, {}, clock, nome);

    const m0 = await missoes((ms) => ms.criar(u, "obedient", "Corrigir o teste que falha (missão sintética)", { planejar: true, maxTentativas: 5 }));
    await estado("criada", m0.id);

    // 1. Começa sozinha: o worker acha a missão devida e planeja.
    const [planejada] = await worker("worker-a");
    assert.equal(planejada!.estado, "waiting_approval");
    await estado("plano proposto", m0.id);
    await missoes((ms) => ms.aprovarPlano(u, m0.id, planejada!.plano!.hash));

    // 2. Dependência indisponível: falha passageira, sem efeito, volta mais tarde.
    let [m] = await worker("worker-a");
    assert.deepEqual([m!.estado, m!.estrategia], ["retrying", "direta"]);
    await estado("dependência fora do ar", m0.id);

    // 3. Falha proposital de novo, sem efeito: duas sem progresso → troca de estratégia.
    clock.advance(m!.proximaTentativaEm!.getTime() - clock.now().getTime() + 1);
    [m] = await worker("worker-a");
    assert.deepEqual([m!.estado, m!.estrategia, m!.impedimento], ["retrying", "diagnosticar", null]);
    await estado("falha proposital (estratégia trocada)", m0.id);

    // 4. O worker reserva a tentativa, o agente implementa uma tarefa, e o processo CAI antes de concluir.
    clock.advance(m!.proximaTentativaEm!.getTime() - clock.now().getTime() + 1);
    const reserva = await missoes((ms) => ms.reservar(m0.id, "worker-caiu"));
    assert.equal(reserva.reservada, true);
    if (!reserva.reservada) return;
    const resultadoPerdido = await executor(reserva.missao);
    assert.match(r.pedidos.at(-2)!.system, /Abordagem desta tentativa/, "a tentativa nova usou a estratégia trocada");
    await estado("processo caiu (resultado não concluído)", m0.id);

    // 5. Vencida a reserva, outro processo retoma do registro.
    clock.advance(PRAZO_RESERVA_MS + 1);
    [m] = await worker("worker-b");
    await estado("retomada por outro processo", m0.id);
    assert.deepEqual([m!.estado, m!.desfecho?.tipo], ["completed", "feito"]);
    const evs = await missoes((ms) => ms.evidencias(m0.id));
    assert.deepEqual(evs.filter((e) => e.tipo === "plano_completo").map((e) => [e.ok, e.referencia]), [[true, "2 de 2 tarefa(s)"]]);
    assert.ok(evs.every((e) => e.ok), "todas as evidências conferidas");

    // Sem efeito duplicado: a tarefa feita antes da queda não foi refeita.
    const linhas = await comoUsuario(banco.db, u, (tx) => tx.query<{ chave: string; feita_tentativa: number }>("select chave, feita_tentativa from obedient.mission_tasks where mission_id = $1 order by ordem", [m0.id]));
    assert.deepEqual(linhas.rows.map((x) => [x.chave, Number(x.feita_tentativa)]), [["implementar", 4], ["verificar", 5]], "implementar continua com a tentativa 4: marcar de novo na 5 não refez nem regravou");

    // 6. O resultado tardio do processo que caiu chega depois e é descartado (cerca/versão).
    const depois = await missoes((ms) => ms.concluir(reserva.missao, resultadoPerdido));
    assert.equal(depois.estado, "completed");
    const trilha = await comoUsuario(banco.db, u, (tx) => tx.query<{ event: string }>("select entry->>'event' as event from obedient.audit_log where user_id = $1 order by seq", [u]));
    const eventos = trilha.rows.map((x) => x.event);
    for (const e of ["mission.plan_proposed", "mission.plan_approved", "mission.attempt_failed", "mission.strategy_changed", "mission.attempt_interrupted", "mission.verifying", "mission.feito", "mission.result_discarded"]) assert.ok(eventos.includes(e), `trilha tem ${e}`);
    log.push(`trilha: ${eventos.filter((e) => e.startsWith("mission.")).join(" → ")}`);

    if (process.env.POC_LOG) console.log(log.map((l) => `[poc] ${l}`).join("\n"));
  });
});
