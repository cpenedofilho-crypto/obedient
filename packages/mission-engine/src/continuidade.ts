// SPDX-License-Identifier: AGPL-3.0-only
// Uma decisão pura de continuidade: não concede autoridade nem executa ferramentas.
export type EvidenciaCiclo = {
  readonly referencia: string;
  readonly tipo: "commit" | "teste_aprovado" | "deploy_homologacao" | "entrega";
};
export type EstadoCiclo = {
  readonly falhasConsecutivas: number;
  readonly ultimoHead: string;
};
export type ObservacaoCiclo = {
  readonly head: string;
  readonly ci: "success" | "failure" | "pending" | "unknown";
  readonly evidencias: readonly EvidenciaCiclo[];
  readonly bloqueio?: string;
};
export type DecisaoCiclo = {
  readonly falhasConsecutivas: number;
  readonly progressoComprovado: boolean;
  readonly acao: "corrigir_ci" | "avancar_independente" | "diagnosticar_bloqueio";
  readonly motivo: string;
};

/**
 * Um ciclo só conta progresso com referência verificável. O chamador deve
 * conferir a referência no provedor; esta função não valida URLs, SHAs ou CI.
 * CI pendente não equivale a aprovação. A decisão nunca autoriza deploy/merge.
 */
export function decidirContinuidade(anterior: EstadoCiclo, atual: ObservacaoCiclo): DecisaoCiclo {
  if (!Number.isSafeInteger(anterior.falhasConsecutivas) || anterior.falhasConsecutivas < 0)
    throw new Error("Contador de falhas inválido");
  if (!atual.head.trim() || !anterior.ultimoHead.trim()) throw new Error("HEAD obrigatório");
  const progressoComprovado = atual.evidencias.some(e => e.referencia.trim().length > 0);
  const falhasConsecutivas = progressoComprovado ? 0 : Math.min(anterior.falhasConsecutivas + 1, 2);
  if (atual.ci === "failure")
    return { falhasConsecutivas, progressoComprovado, acao: "corrigir_ci", motivo: "CI reprovada: ler logs e corrigir antes de publicar." };
  if (falhasConsecutivas >= 2)
    return { falhasConsecutivas, progressoComprovado, acao: "diagnosticar_bloqueio", motivo: atual.bloqueio?.trim() || "Duas rodadas sem evidência: diagnosticar causa e mudar estratégia." };
  return { falhasConsecutivas, progressoComprovado, acao: "avancar_independente", motivo: "Avançar somente tarefas autorizadas; CI pendente ou desconhecida não libera publicação." };
}
