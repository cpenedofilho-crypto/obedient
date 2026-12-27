// SPDX-License-Identifier: AGPL-3.0-only
import type { Model, Usage } from "../../intelligence-economy/src/index.ts";
import type { EconomyTask } from "../../intelligence-economy/src/scheduler.ts";
import type { EconomyAuthorization, EconomyRequest } from "../../store-postgres/src/economia-authorization.ts";
import { executeEconomy } from "../../store-postgres/src/economia-execution.ts";
import { openAITextProvider } from "../../store-postgres/src/economia-openai.ts";
import type { PgEconomyScheduler } from "../../store-postgres/src/economia-scheduler.ts";

export interface EscopoEconomia {
  readonly userId: string;
  readonly tenant: string;
}
export interface TarefaEconomicaTexto {
  readonly prompt: string;
  readonly usage: Usage;
  readonly minQuality: number;
  readonly maxMicros: number;
}
export interface PoliticaTarefaEconomica {
  // Server-owned lookup in the durable, authorized source of task payloads.
  carregar(escopo: EscopoEconomia, tarefa: Readonly<EconomyTask>): Promise<TarefaEconomicaTexto | null>;
  // Must recheck the live mandate, grant, consent, deadline and payload, immediately before dispatch.
  autorizar(escopo: EscopoEconomia, tarefa: Readonly<EconomyTask>, pedido: Readonly<TarefaEconomicaTexto>, modelo: Readonly<Model>): Promise<boolean>;
  // Persist the result durably/idempotently by (userId, tenant, task.id), without performing another paid call.
  guardarResultado(escopo: EscopoEconomia, tarefa: Readonly<EconomyTask>, resultado: string): Promise<void>;
}

export interface PortasEconomia extends PoliticaTarefaEconomica {
  fila: Pick<PgEconomyScheduler, "claim" | "complete">;
  autorizacao: Pick<EconomyAuthorization, "reserve" | "settle" | "release">;
  verificarParada(): Promise<boolean>;
  apiKey: string;
  modelos: readonly string[];
  fetcher?: typeof fetch;
}

// One durable claim per invocation. No automatic replay: even a crash after settlement but
// before completion must leave the task claimed for reconciliation, not send another request.
// Scope and task identity are assigned by the server/queue, never by the payload loader.
export async function processarTarefaEconomica(
  escopo: EscopoEconomia, agora: number, portas: PortasEconomia,
): Promise<"vazia" | "parada" | "concluida"> {
  const contexto = Object.freeze({ ...escopo });
  if (!contexto.userId.trim() || !contexto.tenant.trim() ||
      !Number.isSafeInteger(agora) || agora < 0) throw new Error("Invalid economy scope or clock");
  if (await portas.verificarParada() !== false) return "parada";
  const claimed = await portas.fila.claim(contexto.tenant, agora);
  if (!claimed) return "vazia";
  if (claimed.tenant !== contexto.tenant) throw new Error("Economy claim scope mismatch");
  if (!claimed.id.trim() || !claimed.token.trim() || !Number.isSafeInteger(claimed.dueAt) ||
      claimed.dueAt < 0 || claimed.dueAt > agora) throw new Error("Invalid economy claim");
  const tarefa = Object.freeze({ id: claimed.id, tenant: claimed.tenant, priority: claimed.priority, dueAt: claimed.dueAt });
  const token = claimed.token;
  const carregado = await portas.carregar(contexto, tarefa);
  if (!carregado) throw new Error("Economy task payload unavailable; claim retained");
  const pedido = Object.freeze({
    prompt: carregado.prompt,
    usage: Object.freeze({ ...carregado.usage }),
    minQuality: carregado.minQuality,
    maxMicros: carregado.maxMicros,
  });
  const request: EconomyRequest = {
    tenant: contexto.tenant, reservation: tarefa.id, capability: "text",
    usage: pedido.usage, minQuality: pedido.minQuality, maxMicros: pedido.maxMicros,
  };
  const provider = openAITextProvider({
    apiKey: portas.apiKey, prompt: pedido.prompt, allowedModels: portas.modelos, fetcher: portas.fetcher,
  });
  const resultado = await executeEconomy(portas.autorizacao, new Map([["openai", {
    execute: provider.execute.bind(provider),
    async validateBeforeDispatch(model: Model, req: EconomyRequest) {
      await provider.validateBeforeDispatch?.(model, req);
      if (await portas.autorizar(contexto, tarefa, pedido, model) !== true || await portas.verificarParada() !== false)
        throw new Error("Economy dispatch not authorized");
    },
  }]]), request);
  // A failure persisting the result or completing the claim is never a reason to send again.
  await portas.guardarResultado(contexto, tarefa, resultado);
  await portas.fila.complete(contexto.tenant, tarefa.id, token);
  return "concluida";
}
