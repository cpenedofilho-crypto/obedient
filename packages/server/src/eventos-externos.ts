// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
//
// Entrada de eventos de sistemas externos (Autonomous Loop Engine V1, laço proativo).
//
// POST /api/eventos/externos/<fonte>, sem sessão, sem cookie. Quem prova é a fonte:
//   • cabeçalhos x-obedient-timestamp (segundos Unix) e x-obedient-assinatura ("sha256=<hex>"), o
//     HMAC-SHA256 de "<timestamp>.<corpo>" com o segredo da fonte, comparado em tempo constante;
//   • segredo pelo NOME da variável (nunca o valor na configuração); fonte sem segredo, ou com segredo
//     curto, não existe (falha fechada);
//   • fora de JANELA_S do relógio do servidor: recusado (replay tardio); dentro da janela, o mesmo id
//     de evento é o mesmo evento: o barramento devolve "duplicado" e não grava de novo; o mesmo id com
//     outro conteúdo é conflito;
//   • escopo: a fonte só publica para as pessoas que o dono listou para ELA;
//   • o evento entra como DADO (integration.event.received, metadata nao_confiavel): não executa nada,
//     não concede nada, não muda missão, grant, mandato nem teto. Quem quiser reagir assina o
//     barramento e continua passando pelo Ethics Engine.
// O log nunca leva o corpo nem a pessoa.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { Clock } from "@obedient/core";
import { VOCABULARIO_OBEDIENT } from "@obedient/event-bus";
import { BarramentoPostgres, type Database, comoUsuario } from "@obedient/store-postgres";

export const ROTA_EVENTOS_EXTERNOS = "/api/eventos/externos/";
export const JANELA_S = 300;
export const MAX_CORPO_EVENTO = 16_384;
const MIN_SEGREDO = 32;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NOME_VAR = /^[A-Z][A-Z0-9_]{2,80}$/;
const ID_EVENTO = /^[A-Za-z0-9_.:-]{1,100}$/;
const FATO = /^[a-z0-9]+([._][a-z0-9]+)*$/;
const PESSOA = /^[A-Za-z0-9_.:@-]{1,200}$/;

export interface FonteExterna {
  fonte: string;
  segredo: string;
  pessoas: ReadonlySet<string>;
}

/**
 * OBEDIENT_EVENTOS_EXTERNOS="<fonte>:<NOME_DA_VARIAVEL_DO_SEGREDO>:<pessoa>|<pessoa>,..." Entrada fora
 * do formato, segredo ausente ou curto: a fonte fica de fora (e o motivo vai para `avisos`, sem valores).
 */
export function lerFontesExternas(env: Record<string, string | undefined>): { fontes: FonteExterna[]; avisos: string[] } {
  const fontes: FonteExterna[] = [];
  const avisos: string[] = [];
  for (const item of (env.OBEDIENT_EVENTOS_EXTERNOS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [fonte, nome, lista] = item.split(":");
    if (!fonte || !SLUG.test(fonte) || !nome || !NOME_VAR.test(nome) || !lista) {
      avisos.push(`entrada fora do formato: ${fonte && SLUG.test(fonte) ? fonte : "(fonte inválida)"}`);
      continue;
    }
    const segredo = (env[nome] ?? "").trim();
    if (segredo.length < MIN_SEGREDO) {
      avisos.push(`${fonte}: segredo ausente ou com menos de ${MIN_SEGREDO} caracteres em ${nome}`);
      continue;
    }
    const pessoas = new Set(lista.split("|").map((s) => s.trim()).filter((s) => PESSOA.test(s)));
    if (!pessoas.size || fontes.some((f) => f.fonte === fonte)) {
      avisos.push(`${fonte}: sem pessoa válida ou fonte repetida`);
      continue;
    }
    fontes.push({ fonte, segredo, pessoas });
  }
  return { fontes, avisos };
}

/** A assinatura que a fonte manda: "sha256=" + HMAC-SHA256(segredo, "<timestamp>.<corpo>"). */
export function assinarEvento(segredo: string, timestamp: string, corpo: string): string {
  return `sha256=${createHmac("sha256", segredo).update(`${timestamp}.${corpo}`).digest("hex")}`;
}

function assinaturaConfere(esperada: string, recebida: string): boolean {
  const a = Buffer.from(esperada);
  const b = Buffer.from(recebida);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface RespostaEvento {
  status: number;
  dados: Record<string, unknown>;
}

const recusa = (status: number, erro: string): RespostaEvento => ({ status, dados: { erro } });

/**
 * Confere e publica. Todas as recusas de autenticação têm a mesma resposta (401), para não dizer a quem
 * tenta qual parte falhou nem quais fontes existem.
 */
export async function receberEventoExterno(
  db: Database,
  fontes: readonly FonteExterna[],
  clock: Clock,
  p: { fonte: string; headers: Record<string, string | undefined>; body: string },
  log: (e: Record<string, unknown>) => void = () => {},
): Promise<RespostaEvento> {
  const nao = (motivo: string) => {
    log({ evento: "eventos_externos.recusado", motivo });
    return recusa(401, "nao_autenticado");
  };
  const f = fontes.find((x) => x.fonte === p.fonte);
  if (!f) return nao("fonte");
  const ts = p.headers["x-obedient-timestamp"] ?? "";
  const assinatura = p.headers["x-obedient-assinatura"] ?? "";
  if (!/^\d{9,11}$/.test(ts) || !/^sha256=[0-9a-f]{64}$/.test(assinatura)) return nao("cabecalhos");
  if (Math.abs(clock.now().getTime() / 1000 - Number(ts)) > JANELA_S) return nao("fora_da_janela");
  if (p.body.length > MAX_CORPO_EVENTO) return recusa(413, "corpo_grande_demais");
  if (!assinaturaConfere(assinarEvento(f.segredo, ts, p.body), assinatura)) return nao("assinatura");

  let corpo: unknown;
  try {
    corpo = JSON.parse(p.body);
  } catch {
    return recusa(400, "json_invalido");
  }
  const c = corpo as { id?: unknown; pessoa?: unknown; fato?: unknown; dados?: unknown };
  const extras = corpo && typeof corpo === "object" && !Array.isArray(corpo) ? Object.keys(corpo).filter((k) => !["id", "pessoa", "fato", "dados"].includes(k)) : ["?"];
  if (extras.length) return recusa(400, "campo_nao_previsto");
  if (typeof c.id !== "string" || !ID_EVENTO.test(c.id)) return recusa(400, "id_invalido");
  if (typeof c.fato !== "string" || c.fato.length > 60 || !FATO.test(c.fato)) return recusa(400, "fato_invalido");
  if (c.dados !== undefined && (c.dados === null || typeof c.dados !== "object" || Array.isArray(c.dados))) return recusa(400, "dados_invalidos");
  // Escopo: só as pessoas que o dono listou para esta fonte. Mesma resposta de "pessoa inexistente".
  if (typeof c.pessoa !== "string" || !f.pessoas.has(c.pessoa)) {
    log({ evento: "eventos_externos.fora_do_escopo", fonte: f.fonte });
    return recusa(403, "fora_do_escopo");
  }

  try {
    const [r] = await comoUsuario(db, c.pessoa, (tx) =>
      new BarramentoPostgres(tx, VOCABULARIO_OBEDIENT, clock).publicar({ organizationId: c.pessoa as string, source: "integration", ator: { tipo: "system", id: `fonte:${f.fonte}` } }, [
        {
          type: "integration.event.received",
          entityType: "integration",
          entityExternalId: `${f.fonte}:${c.id}`,
          payload: { fonte: f.fonte, fato: c.fato, dados: (c.dados as Record<string, unknown> | undefined) ?? {} },
          metadata: { nao_confiavel: true, assinatura_conferida: true },
          idempotencyKey: `externo:${f.fonte}:${c.id}`,
        },
      ]),
    );
    log({ evento: "eventos_externos.recebido", fonte: f.fonte, duplicado: r!.duplicate });
    return { status: r!.duplicate ? 200 : 201, dados: { id: r!.id, duplicado: r!.duplicate } };
  } catch (e) {
    const codigo = (e as { codigo?: string }).codigo;
    if (codigo === "conflito_idempotencia") return recusa(409, "id_reusado_com_outro_conteudo");
    if (codigo === "evento_invalido") return recusa(400, "evento_invalido");
    throw e;
  }
}
