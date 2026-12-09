// SPDX-License-Identifier: AGPL-3.0-only
import { apiCatalog } from "./api-catalog.ts";
import { ordemRisco, RISCOS, type Principal, type Risco } from "./tipos.ts";

/** Registro interno de revisão humana; nunca montar a partir de um pedido do agente. */
export interface RevisaoApi {
  readonly apiId: string;
  readonly capacidade: string;
  readonly responsavel: string;
  readonly revisadoEmMs: number;
  readonly expiraEmMs: number;
  readonly usoComercial: "permitido" | "vedado" | "nao-verificado";
  readonly termosUrl: string;
  readonly limitesUrl: string;
  readonly disponivelEmHomologacao: boolean;
  readonly dados: "somente-publicos" | "pessoais" | "nao-verificado";
  readonly metodo: "GET";
  readonly risco: "LOW" | "MEDIUM";
  readonly maxChamadasPorMinuto: number;
  readonly custoMaximoPorChamadaCentavos: number;
  readonly orcamentoMissaoCentavos: number;
}

/** Fotografia das cotas tomada pelo servidor. Não é uma reserva contábil nem um grant. */
export interface ContextoTriagemApi {
  readonly ambiente: "homologacao" | "production";
  readonly agoraMs: number;
  readonly principal: Principal;
  readonly uso: {
    readonly organizationId: string;
    readonly principalId: string;
    readonly apiId: string;
    readonly capacidade: string;
    readonly missaoId: string;
    readonly minuto: number;
    readonly chamadasNoMinuto: number;
    readonly gastoMissaoCentavos: number;
  };
}

export type MotivoTriagemApi =
  | "candidata_desconhecida" | "somente_homologacao" | "revisao_pendente"
  | "revisao_invalida" | "uso_comercial_nao_confirmado" | "dados_ou_metodo_nao_permitidos"
  | "disponibilidade_nao_confirmada" | "sem_permissao_especifica" | "risco_acima_do_limite"
  | "cotas_invalidas" | "limite_de_chamadas" | "limite_de_custo";

export type TriagemApi =
  | { readonly estado: "bloqueada"; readonly motivo: MotivoTriagemApi; readonly executavel: false }
  | {
      readonly estado: "elegivel_homologacao";
      readonly executavel: false;
      readonly permissao: string;
      readonly risco: Risco;
    };

const bloquear = (motivo: MotivoTriagemApi): TriagemApi =>
  ({ estado: "bloqueada", motivo, executavel: false });
const inteiroNaoNegativo = (n: number) => Number.isSafeInteger(n) && n >= 0;
const preenchido = (s: string) => typeof s === "string" && !!s.trim();
function evidenciaHttps(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * Triagem offline. Mesmo um resultado elegível não registra ferramentas, não concede autonomia e
 * não é executável. Um adaptador futuro ainda terá de usar o Ethics Engine e reservar cota de
 * forma atômica antes de qualquer efeito. Nenhuma URL recebida é consultada aqui.
 */
export function triarApiCandidata(
  pedido: { readonly apiId: string; readonly capacidade: string; readonly missaoId: string },
  revisao: RevisaoApi | null,
  ctx: ContextoTriagemApi,
): TriagemApi {
  const { apiId, capacidade, missaoId } = pedido;
  if (!apiCatalog.some(api => api.id === apiId && api.capabilities.includes(capacidade))) {
    return bloquear("candidata_desconhecida");
  }
  if (ctx.ambiente !== "homologacao") return bloquear("somente_homologacao");
  if (!revisao) return bloquear("revisao_pendente");
  if (revisao.apiId !== apiId || revisao.capacidade !== capacidade ||
      !preenchido(revisao.responsavel) || !inteiroNaoNegativo(ctx.agoraMs) ||
      !inteiroNaoNegativo(revisao.revisadoEmMs) || !inteiroNaoNegativo(revisao.expiraEmMs) ||
      revisao.revisadoEmMs > ctx.agoraMs || revisao.expiraEmMs <= ctx.agoraMs ||
      !evidenciaHttps(revisao.termosUrl) || !evidenciaHttps(revisao.limitesUrl)) {
    return bloquear("revisao_invalida");
  }
  if (revisao.usoComercial !== "permitido") return bloquear("uso_comercial_nao_confirmado");
  if (revisao.dados !== "somente-publicos" || revisao.metodo !== "GET") {
    return bloquear("dados_ou_metodo_nao_permitidos");
  }
  if (revisao.disponivelEmHomologacao !== true) return bloquear("disponibilidade_nao_confirmada");

  const permissao = `api-hub:${apiId}:${capacidade}:read`;
  const { principal, uso } = ctx;
  if (!principal || !preenchido(principal.id) || !preenchido(principal.organizationId) ||
      !Array.isArray(principal.permissoes) ||
      !principal.permissoes.includes(permissao)) return bloquear("sem_permissao_especifica");
  if ((revisao.risco !== "LOW" && revisao.risco !== "MEDIUM") ||
      !RISCOS.includes(principal.riscoMaximo) || ordemRisco(revisao.risco) > ordemRisco(principal.riscoMaximo)) {
    return bloquear("risco_acima_do_limite");
  }
  if (!uso || uso.organizationId !== principal.organizationId || uso.principalId !== principal.id ||
      uso.apiId !== apiId || uso.capacidade !== capacidade || !preenchido(missaoId) ||
      uso.missaoId !== missaoId || uso.minuto !== Math.floor(ctx.agoraMs / 60_000) ||
      !inteiroNaoNegativo(uso.chamadasNoMinuto) || !inteiroNaoNegativo(uso.gastoMissaoCentavos) ||
      !inteiroNaoNegativo(revisao.maxChamadasPorMinuto) || revisao.maxChamadasPorMinuto < 1 ||
      !inteiroNaoNegativo(revisao.custoMaximoPorChamadaCentavos) || !inteiroNaoNegativo(revisao.orcamentoMissaoCentavos)) {
    return bloquear("cotas_invalidas");
  }
  if (uso.chamadasNoMinuto >= revisao.maxChamadasPorMinuto) return bloquear("limite_de_chamadas");
  if (uso.gastoMissaoCentavos > revisao.orcamentoMissaoCentavos ||
      revisao.custoMaximoPorChamadaCentavos > revisao.orcamentoMissaoCentavos - uso.gastoMissaoCentavos) {
    return bloquear("limite_de_custo");
  }
  return { estado: "elegivel_homologacao", executavel: false, permissao, risco: revisao.risco };
}
