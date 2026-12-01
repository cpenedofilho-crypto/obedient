// SPDX-License-Identifier: AGPL-3.0-only
// Antiestagnação integrada à missão (Autonomous Loop Engine V1): a evidência de progresso vem do
// registro (store), nunca do resultado que o executor devolve; a troca de estratégia não amplia nada.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { AuditTrail, EthicsEngine, InMemoryAuditSink } from "@obedient/ethics-engine";
import { ESTRATEGIAS_AUTORIZADAS, type Executor, InMemoryMissionStore, Missoes, type ResultadoTentativa, evidenciaDeProgresso, intervaloDepois } from "./index.ts";

const T0 = new Date("2026-12-01T12:00:00Z");

function setup() {
  const clock = new ManualClock(T0);
  const sink = new InMemoryAuditSink();
  const motor = new EthicsEngine({ clock, audit: new AuditTrail(sink, clock) });
  const store = new InMemoryMissionStore();
  const missoes = new Missoes(store, motor, clock);
  return { clock, store, missoes, sink };
}

/** Uma tentativa que falha de passagem; `efeito` simula o que o REGISTRO viu nela (não o que o agente disse). */
function tentativas(store: InMemoryMissionStore, efeitos: (string | null)[], extra: Partial<ResultadoTentativa> = {}) {
  let i = 0;
  const exec: Executor & { estrategias: string[]; rodadas: unknown[] } = Object.assign(
    async (m: Parameters<Executor>[0]) => {
      exec.estrategias.push(m.estrategia);
      exec.rodadas.push(m.rodada);
      const e = efeitos[Math.min(i++, efeitos.length - 1)];
      if (e) store.registrarEfeito(m.id, e, m.tentativas);
      return { tipo: "falha_temporaria", erro: "teste falhou", custoCentavos: 1, rodada: { conversa: i }, ...extra } as ResultadoTentativa;
    },
    { estrategias: [] as string[], rodadas: [] as unknown[] },
  );
  return exec;
}

async function rodar(missoes: Missoes, clock: ManualClock, id: string, exec: Executor, n: number) {
  let m = await missoes.get(id);
  for (let k = 0; k < n; k++) {
    m = await missoes.avancar(id, exec);
    if (m.estado !== "retrying") break;
    clock.advance(intervaloDepois(m.tentativas) + 1);
  }
  return m!;
}

describe("antiestagnação na missão", () => {
  it("repetição sem efeito novo: troca para a próxima estratégia autorizada e começa conversa nova", async () => {
    const { clock, store, missoes, sink } = setup();
    const m = await missoes.criar("ana", "obedient", "Corrigir o teste que falha", { maxTentativas: 5 });
    const exec = tentativas(store, [null]);
    const depois = await rodar(missoes, clock, m.id, exec, 3);
    assert.deepEqual(exec.estrategias, ["direta", "direta", "diagnosticar"]);
    assert.equal(exec.rodadas[2], null, "a estratégia nova não herda a conversa que não andou");
    assert.equal(depois.historicoEstrategia.length, 3);
    assert.ok(sink.all().some((r) => r.event === "mission.strategy_changed" && (r.reasons ?? []).includes("direta → diagnosticar")));
  });

  it("progresso real (efeito novo confirmado a cada tentativa): continua na mesma estratégia", async () => {
    const { clock, store, missoes } = setup();
    const m = await missoes.criar("ana", "obedient", "Migrar três arquivos", { maxTentativas: 5 });
    const exec = tentativas(store, ["escrita:a", "escrita:b", "escrita:c", "escrita:d"]);
    const depois = await rodar(missoes, clock, m.id, exec, 4);
    assert.deepEqual(exec.estrategias, ["direta", "direta", "direta", "direta"]);
    assert.ok(depois.historicoEstrategia.every((p) => p.evidencia?.startsWith("efeitos:")));
    assert.equal(depois.estrategia, "direta");
    assert.equal(depois.estado, "retrying");
  });

  it("o mesmo efeito repetido não é progresso", async () => {
    const { clock, store, missoes } = setup();
    const m = await missoes.criar("ana", "obedient", "Atualizar o cadastro", { maxTentativas: 5 });
    const exec = tentativas(store, ["escrita:a", "escrita:a", "escrita:a"]);
    await rodar(missoes, clock, m.id, exec, 4);
    // 1ª tentativa: efeito novo; 2ª e 3ª repetem o mesmo efeito → duas falhas sem progresso → troca.
    assert.deepEqual(exec.estrategias, ["direta", "direta", "direta", "diagnosticar"]);
  });

  it("sem efeito em nenhuma tentativa: passa pelas três abordagens e para no teto, dizendo por quê", async () => {
    const { clock, store, missoes } = setup();
    const m = await missoes.criar("ana", "obedient", "Publicar o relatório", { maxTentativas: 5 });
    const exec = tentativas(store, [null]);
    const fim = await rodar(missoes, clock, m.id, exec, 20);
    assert.equal(fim.estado, "blocked");
    assert.deepEqual(exec.estrategias, ["direta", "direta", "diagnosticar", "diagnosticar", "decompor"]);
    assert.match(fim.impedimento!, /Nenhuma tentativa produziu efeito novo confirmado \(3 abordagem\(ns\)\)/);
    clock.advance(10 * 3_600_000);
    await missoes.avancar(m.id, exec);
    assert.equal(exec.estrategias.length, 5, "parada, não tenta mais sozinha");
  });

  it("trocar de estratégia não amplia mandato, teto, tentativas nem a lista de estratégias", async () => {
    const { clock, store, missoes } = setup();
    const m = await missoes.criar("ana", "obedient", "Organizar a agenda", { maxTentativas: 5, tetoCustoCentavos: 500, mandato: { ferramentas: ["google/calendar.list_events"] } });
    const exec = tentativas(store, [null]);
    const depois = await rodar(missoes, clock, m.id, exec, 5);
    assert.deepEqual(depois.mandato.ferramentas, ["google/calendar.list_events"]);
    assert.equal(depois.tetoCustoCentavos, 500);
    assert.equal(depois.maxTentativas, 5);
    for (const e of exec.estrategias) assert.ok((ESTRATEGIAS_AUTORIZADAS as readonly string[]).includes(e));
  });

  it("o resultado do executor não fabrica progresso: só o registro conta", async () => {
    const { clock, store, missoes } = setup();
    const m = await missoes.criar("ana", "obedient", "Enviar a proposta", { maxTentativas: 5 });
    // O executor diz que avançou (campo inventado); o registro não tem efeito nenhum.
    const exec = tentativas(store, [null], { progresso: "efeitos:fabricado" } as never);
    await rodar(missoes, clock, m.id, exec, 3);
    assert.equal(exec.estrategias[2], "diagnosticar");
  });

  it("tentar de novo, pela pessoa, recomeça da estratégia inicial e com histórico vazio", async () => {
    const { clock, store, missoes } = setup();
    const m = await missoes.criar("ana", "obedient", "Publicar o relatório", { maxTentativas: 5 });
    const fim = await rodar(missoes, clock, m.id, tentativas(store, [null]), 20);
    assert.equal(fim.estado, "blocked");
    const de_novo = await missoes.tentarDeNovo("ana", m.id);
    assert.equal(de_novo.estrategia, "direta");
    assert.deepEqual(de_novo.historicoEstrategia, []);
  });

  it("missões não se misturam: o efeito de uma não conta como progresso da outra", async () => {
    const { clock, store, missoes } = setup();
    const a = await missoes.criar("ana", "obedient", "Missão A", { maxTentativas: 5 });
    const b = await missoes.criar("bia", "obedient", "Missão B", { maxTentativas: 5 });
    store.registrarEfeito(a.id, "escrita:x", 1);
    store.registrarEfeito(a.id, "escrita:y", 2);
    const exec = tentativas(store, [null]);
    await rodar(missoes, clock, b.id, exec, 3);
    assert.deepEqual(exec.estrategias, ["direta", "direta", "diagnosticar"]);
  });
});

describe("antiestagnação com plano aprovado", () => {
  it("escrita que não fecha tarefa não é progresso; tarefa concluída é", async () => {
    const { clock, store, missoes } = setup();
    const m = await missoes.criar("ana", "obedient", "Organizar a semana", { maxTentativas: 5, planejar: true });
    const plano: Executor = async () => ({ tipo: "plano", tarefas: [{ chave: "ler", titulo: "Ler a agenda", dependeDe: [] }, { chave: "avisar", titulo: "Avisar", dependeDe: ["ler"] }], custoCentavos: 0 });
    const proposta = await missoes.avancar(m.id, plano);
    await missoes.aprovarPlano("ana", m.id, proposta.plano!.hash);
    // Duas tentativas com escritas diferentes, nenhuma tarefa fechada: sem progresso → troca de estratégia.
    const escritas = tentativas(store, ["escrita:a", "escrita:b", null]);
    let d = await missoes.avancar(m.id, escritas);
    clock.advance(intervaloDepois(d.tentativas) + 1);
    d = await missoes.avancar(m.id, escritas);
    assert.equal(d.estrategia, "diagnosticar", "escrever coisas novas sem fechar tarefa não engana a antiestagnação");
    // Agora fecha uma tarefa: é progresso.
    clock.advance(intervaloDepois(d.tentativas) + 1);
    const fecha: Executor = async (x) => {
      await missoes.marcarTarefaFeita(x, "ler");
      return { tipo: "falha_temporaria", erro: "falta avisar", custoCentavos: 0 };
    };
    d = await missoes.avancar(m.id, fecha);
    assert.ok(d.historicoEstrategia.at(-1)!.evidencia, "tarefa concluída conta");
  });

  it("sem plano, escrita nova continua contando como progresso", async () => {
    const { clock, store, missoes } = setup();
    const m = await missoes.criar("ana", "obedient", "Sem plano", { maxTentativas: 5 });
    const d = await rodar(missoes, clock, m.id, tentativas(store, ["escrita:a", "escrita:b", "escrita:c"]), 3);
    assert.equal(d.estrategia, "direta");
  });
});

describe("evidência de progresso", () => {
  it("só efeitos novos da tentativa; hash estável e independente da ordem", () => {
    const e1 = evidenciaDeProgresso([{ efeito: "b", tentativa: 2 }, { efeito: "a", tentativa: 2 }], 2);
    const e2 = evidenciaDeProgresso([{ efeito: "a", tentativa: 2 }, { efeito: "b", tentativa: 2 }, { efeito: "b", tentativa: 2 }], 2);
    assert.equal(e1, e2);
    assert.match(e1!, /^efeitos:[0-9a-f]{64}$/);
    assert.equal(evidenciaDeProgresso([{ efeito: "a", tentativa: 1 }, { efeito: "a", tentativa: 2 }], 2), null, "efeito já visto antes");
    assert.equal(evidenciaDeProgresso([], 3), null);
  });
});
