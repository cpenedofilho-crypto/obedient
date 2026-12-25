// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
//
// O que o agente alcança agora e, do que não alcança, POR QUÊ. Serve a duas telas:
//   • às instruções do agente (executor.ts), para ele dizer o motivo certo ("a autorização venceu em
//     09/12") em vez de "não tenho acesso", e indicar só um caminho que existe;
//   • ao app (painel.acessos), para avisar antes de vencer e oferecer a renovação.
//
// Nada aqui autoriza coisa alguma: quem autoriza é o Ethics Engine, a cada chamada. A lista de sistemas
// vem da configuração do DONO do servidor, e os motivos são de uma lista fechada (nunca texto de fora).
//
// Renovar (Art. 3º) é ato da PESSOA, no app, com a passkey, e repete exatamente a autorização que ela
// já tinha: mesma capacidade, mesma finalidade, mesmos limites, mais 30 dias. Só vale para leitura de
// risco baixo, sem valor, dada direto a este agente, que venceu ou vence logo. O que foi retirado, o que
// age, gasta ou pede código continua exigindo o ato original.

import { ObedientError } from "@obedient/core";
import type { EthicsEngine, Grant } from "@obedient/ethics-engine";
import { AGENTE, INTEGRACOES, PRAZO_DO_GRANT_MS } from "@obedient/integrations";
import { SISTEMA_DEPLOYS } from "./deploys.ts";
import { SISTEMA_GROWTH_OS, SISTEMA_GROWTH_OS_CODIGO, SISTEMA_GROWTH_OS_COMPRAS, SISTEMA_GROWTH_OS_MARKETING } from "./growth-os.ts";
import type { ServidorMcp } from "./mcp-servidores.ts";

/** Quanto tempo antes de vencer o app começa a avisar e a renovação aparece. */
export const AVISO_DE_VENCIMENTO_MS = 7 * 24 * 3600 * 1000;

/** Um sistema que este servidor tem configurado para a pessoa. */
export interface SistemaDoServidor {
  id: string;
  nome: string;
  /** "app": a pessoa conecta em Sistemas integrados. "operador": liberado pela linha de comando. */
  via: "app" | "operador";
}

/** O que o servidor tem ligado (a mesma configuração que o executor usa). */
export interface FontesDeAcesso {
  google: boolean;
  mcp?: readonly Pick<ServidorMcp, "id" | "nome" | "usuarios" | "oauth">[];
  growthOs?: ReadonlySet<string> | null;
  deploys?: ReadonlySet<string> | null;
}

export type EstadoDeAcesso = "vigente" | "vence_logo" | "venceu" | "retirado" | "desconectado" | "nunca";

export interface Acesso extends SistemaDoServidor {
  estado: EstadoDeAcesso;
  /** Vencimento da autorização (vigente, vence_logo, venceu). */
  venceEm: Date | null;
  /** Quando foi retirada ou desconectada. */
  desde: Date | null;
  /** A autorização que a pessoa pode renovar no app; null quando renovar não é o caminho. */
  renovavel: Grant | null;
}

export function sistemasDaPessoa(f: FontesDeAcesso, userId: string): SistemaDoServidor[] {
  const noGrowth = f.growthOs?.has(userId) ?? false;
  return [
    ...(f.google ? INTEGRACOES.map((i) => ({ id: i.id as string, nome: i.nome, via: "app" as const })) : []),
    ...(f.mcp ?? []).filter((s) => s.usuarios.has(userId)).map((s) => ({ id: s.id, nome: s.nome, via: s.oauth ? ("app" as const) : ("operador" as const) })),
    ...(noGrowth
      ? [
          { id: SISTEMA_GROWTH_OS, nome: "Growth OS, resumo da operação", via: "operador" as const },
          { id: SISTEMA_GROWTH_OS_MARKETING, nome: "Growth OS, marketing", via: "operador" as const },
          { id: SISTEMA_GROWTH_OS_CODIGO, nome: "Growth OS, pedidos de código", via: "operador" as const },
          { id: SISTEMA_GROWTH_OS_COMPRAS, nome: "Growth OS, compras no marketplace", via: "operador" as const },
        ]
      : []),
    ...(f.deploys?.has(userId) ? [{ id: SISTEMA_DEPLOYS, nome: "Deploys na Vercel", via: "operador" as const }] : []),
  ];
}

/** Leitura de risco baixo, sem valor e dada direto a este agente: a única que a pessoa renova no app. */
const soLeitura = (g: Grant) => !g.parentId && g.limits.maxRisk === "LOW" && g.limits.maxAmount === null;

/** A situação de cada sistema, pelos grants da pessoa e pelas conexões dela. Função pura. */
export function situacaoDosAcessos(sistemas: readonly SistemaDoServidor[], grants: readonly Grant[], conectadas: ReadonlySet<string>, agora: Date): Acesso[] {
  return sistemas.map((s) => {
    const seus = grants.filter((g) => g.agentId === AGENTE && g.systemId === s.id && !g.parentId).sort((a, b) => b.grantedAt.getTime() - a.grantedAt.getTime());
    const nada = { ...s, venceEm: null, desde: null, renovavel: null };
    if (s.via === "app" && !conectadas.has(s.id)) return seus.length ? { ...nada, estado: "desconectado" as const, desde: seus[0]!.revokedAt } : { ...nada, estado: "nunca" as const };
    const ativa = seus.filter((g) => !g.revokedAt && g.expiresAt > agora).sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime())[0];
    if (ativa) {
      const logo = ativa.expiresAt.getTime() - agora.getTime() <= AVISO_DE_VENCIMENTO_MS;
      return { ...nada, estado: logo ? ("vence_logo" as const) : ("vigente" as const), venceEm: ativa.expiresAt, renovavel: logo && s.via === "operador" && soLeitura(ativa) ? ativa : null };
    }
    const ultima = seus[0];
    if (!ultima) return { ...nada, estado: "nunca" as const };
    if (ultima.revokedAt) return { ...nada, estado: "retirado" as const, desde: ultima.revokedAt };
    return { ...nada, estado: "venceu" as const, venceEm: ultima.expiresAt, renovavel: s.via === "operador" && soLeitura(ultima) ? ultima : null };
  });
}

/**
 * Renova por mais 30 dias a leitura que a pessoa já tinha, igual em tudo. A nova é concedida pela
 * própria pessoa (não pelo operador), e a trilha guarda isso. Recusa o que não é renovável.
 */
export async function renovarAcesso(motor: EthicsEngine, sistemas: readonly SistemaDoServidor[], userId: string, grantId: string, agora: Date): Promise<Grant> {
  // Conexões não importam aqui: o que é conectado no app se renova conectando de novo, nunca por este caminho.
  const acesso = situacaoDosAcessos(sistemas, await motor.grants.list(userId), new Set(), agora).find((a) => a.renovavel?.id === grantId);
  const g = acesso?.renovavel;
  if (!g) throw new ObedientError("GRANT_NOT_FOUND", "autorização não renovável");
  const nova = await motor.grants.grant(
    {
      userId,
      agentId: g.agentId,
      systemId: g.systemId,
      capability: g.capability,
      purpose: g.purpose,
      limits: { ...g.limits },
      expiresAt: new Date(agora.getTime() + PRAZO_DO_GRANT_MS),
    },
    userId,
  );
  await motor.grants.revoke(g.id, userId);
  return nova;
}

/** Por que um sistema conectado não tem ferramenta nesta missão. */
export type SemFerramenta = "fora_do_ar" | "sem_ferramenta" | "fora_do_mandato";

const TEXTO_SEM_FERRAMENTA: Record<SemFerramenta, string> = {
  fora_do_ar: "liberado, mas não respondeu agora; vale tentar de novo mais tarde",
  sem_ferramenta: "liberado, mas não ofereceu nenhuma ferramenta que este servidor permite",
  fora_do_mandato: "fora do que a pessoa deixou esta missão usar",
};

/** Uma linha por sistema sem acesso, para o agente: o motivo e o caminho que existe de verdade. */
export function linhasSemAcesso(acessos: readonly Acesso[], semFerramenta: ReadonlyMap<string, SemFerramenta>, fuso: string): string[] {
  const dia = (d: Date) => new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, dateStyle: "short" }).format(d);
  return acessos.flatMap((a) => {
    const conectar = "a pessoa conecta em Sistemas integrados, no app";
    const operador = "quem cuida do servidor precisa liberar";
    const noApp = a.via === "app" ? conectar : a.renovavel ? 'a pessoa renova em "O que os agentes podem fazer", no app' : operador;
    switch (a.estado) {
      case "nunca":
        return [`${a.nome}: nunca foi liberado; ${noApp}`];
      case "venceu":
        return [`${a.nome}: a autorização venceu em ${dia(a.venceEm!)}; ${noApp}`];
      case "retirado":
        return [`${a.nome}: a autorização foi retirada${a.desde ? ` em ${dia(a.desde)}` : ""}; ${noApp}`];
      case "desconectado":
        return [`${a.nome}: desconectado${a.desde ? ` em ${dia(a.desde)}` : ""}; ${noApp}`];
      default: {
        const m = semFerramenta.get(a.id);
        return m ? [`${a.nome}: ${TEXTO_SEM_FERRAMENTA[m]}`] : [];
      }
    }
  });
}
