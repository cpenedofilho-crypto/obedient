// SPDX-License-Identifier: AGPL-3.0-only
// Pure decision helper; never grants authority or executes tools.
import { createHash } from "node:crypto";
export type Progresso = Readonly<{ estrategia: string; evidencia: string | null }>;
export type Decisao = { tipo: "continuar" | "alternar"; estrategia: string } | { tipo: "bloquear" };
/** Evidence identifiers must originate from a trusted verifier, not model output. */
export function decidirEstrategia(historico: readonly Progresso[], permitidas: readonly string[], limite = 2): Decisao {
  if (!Number.isSafeInteger(limite) || limite < 1) throw new RangeError("limite inválido");
  const opcoes = [...new Set(permitidas)];
  const atual = historico.at(-1)?.estrategia;
  if (!atual || !opcoes.includes(atual)) return opcoes[0] ? { tipo: "alternar", estrategia: opcoes[0] } : { tipo: "bloquear" };
  const vistas = new Set<string>();
  const falhas = new Map<string, number>();
  for (const passo of historico) {
    if (passo.evidencia && !vistas.has(passo.evidencia)) {
      vistas.add(passo.evidencia);
      falhas.clear();
    } else {
      falhas.set(passo.estrategia, (falhas.get(passo.estrategia) ?? 0) + 1);
    }
  }
  if ((falhas.get(atual) ?? 0) < limite) return { tipo: "continuar", estrategia: atual };
  const alternativa = opcoes.find(e => e !== atual && (falhas.get(e) ?? 0) < limite);
  return alternativa ? { tipo: "alternar", estrategia: alternativa } : { tipo: "bloquear" };
}

/**
 * As abordagens que uma tentativa pode usar, em ordem. Trocar de estratégia muda SÓ a instrução do
 * agente: ferramentas, grants, mandato, teto de custo e tentativas são os mesmos. O banco tem a mesma
 * lista (0018).
 */
export const ESTRATEGIAS_AUTORIZADAS = ["direta", "diagnosticar", "decompor"] as const;
export type Estrategia = (typeof ESTRATEGIAS_AUTORIZADAS)[number];
export const ESTRATEGIA_INICIAL: Estrategia = "direta";
/** Falhas sem progresso numa mesma estratégia antes de trocar. */
export const FALHAS_POR_ESTRATEGIA = 2;
/** Entradas guardadas no histórico (o banco limita em 50). */
export const MAX_HISTORICO = 50;

export function estrategiaConhecida(v: unknown): v is Estrategia {
  return typeof v === "string" && (ESTRATEGIAS_AUTORIZADAS as readonly string[]).includes(v);
}

/**
 * A evidência de progresso de uma tentativa: o hash dos efeitos NOVOS que ela produziu, vistos no
 * registro (nunca o que o modelo afirmou). `efeitos` vem do store: um identificador estável por efeito
 * (ferramenta + hash dos argumentos, ou a tarefa do plano) e a tentativa em que aconteceu. Efeito que
 * já tinha acontecido antes não conta; sem efeito novo, null.
 */
export function evidenciaDeProgresso(efeitos: readonly { efeito: string; tentativa: number }[], tentativa: number): string | null {
  const antes = new Set(efeitos.filter((e) => e.tentativa < tentativa).map((e) => e.efeito));
  const novos = [...new Set(efeitos.filter((e) => e.tentativa === tentativa && !antes.has(e.efeito)).map((e) => e.efeito))].sort();
  return novos.length ? `efeitos:${createHash("sha256").update(novos.join("\n")).digest("hex")}` : null;
}
