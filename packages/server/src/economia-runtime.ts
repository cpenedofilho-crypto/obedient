// SPDX-License-Identifier: AGPL-3.0-only
import type { Model } from "../../intelligence-economy/src/index.ts";
import { type Database, EconomyAuthorization, PgEconomyScheduler, PgStopStore, comoUsuario } from "@obedient/store-postgres";
import { type EscopoEconomia, type PoliticaTarefaEconomica, processarTarefaEconomica } from "./economia-tarefa.ts";

export interface ConfigEconomiaAgendada extends PoliticaTarefaEconomica {
  // Explicit server configuration only; never infer scopes from unauthenticated input.
  readonly escopos: readonly EscopoEconomia[];
  readonly catalogo: readonly Model[];
  readonly apiKey: string;
  readonly fetcher?: typeof fetch;
}

/** Binds the existing persistent queue and financial executor to a trusted server context. */
export function processarEconomiaAgendada(db: Database, escopo: EscopoEconomia, agora: number, cfg: ConfigEconomiaAgendada) {
  const contexto = Object.freeze({ ...escopo });
  if (!cfg.escopos.some(s => s.userId === contexto.userId && s.tenant === contexto.tenant))
    throw new Error("Economy scope not configured");
  const catalogo = cfg.catalogo.filter(m => m.authorized && m.provider === "openai" && m.capabilities.includes("text"))
    .map(m => Object.freeze({ ...m, capabilities: Object.freeze([...m.capabilities]) }));
  if (!catalogo.length || !cfg.apiKey.trim()) throw new Error("Economy provider not configured");
  const fila = new PgEconomyScheduler(db, contexto.userId);
  return processarTarefaEconomica(contexto, agora, {
    fila,
    autorizacao: new EconomyAuthorization(db, contexto.userId, catalogo),
    verificarParada: () => comoUsuario(db, contexto.userId, async tx => {
      const stop = new PgStopStore(tx);
      return !!(await stop.get({ kind: "global" })) || !!(await stop.get({ kind: "user", userId: contexto.userId }));
    }),
    apiKey: cfg.apiKey,
    modelos: catalogo.map(m => m.id),
    fetcher: cfg.fetcher,
    carregar: cfg.carregar.bind(cfg),
    autorizar: cfg.autorizar.bind(cfg),
    guardarResultado: cfg.guardarResultado.bind(cfg),
  });
}
