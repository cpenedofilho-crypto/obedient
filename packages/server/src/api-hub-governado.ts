// SPDX-License-Identifier: AGPL-3.0-only
import { chamarComEthicsEmEtapas, type ItemGovernado, type ResultadoChamada } from "@obedient/agent-orchestrator";
import { type Clock } from "@obedient/core";
import { CONSTITUTION_VERSION } from "@obedient/ethics-engine";
import { consultarDadosPublicos, triarApiCandidata, type ConsultaDadosPublicos, type RevisaoApi, type UFPublica } from "@obedient/integration-gateway";
import { comoUsuario, motorNaTransacao, type Database, type OpcoesMotor } from "@obedient/store-postgres";

export const SISTEMA_API_HUB = "api_hub_publico";
const SISTEMA = SISTEMA_API_HUB;
const EVENTO = "api_hub.consulta_reservada";
const META = "meta_selic";
const MUNICIPIOS = "municipios_por_uf";
const UFS = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");

const regras = {
  [META]: { apiId: "bcb", capacidade: "economics", descricao: "Lê a última Meta Selic oficial; não calcula juros de contrato." },
  [MUNICIPIOS]: { apiId: "ibge", capacidade: "demographics", descricao: "Lista uma página de municípios do IBGE por UF." },
} as const;

type Ferramenta = keyof typeof regras;
function item(f: Ferramenta): ItemGovernado {
  return {
    chave: `${SISTEMA}/${f}`, sistema: SISTEMA, ferramenta: f, categoria: "READ", risco: "LOW",
    definicao: {
      name: `api_hub_${f}`, description: regras[f].descricao,
      input_schema: f === META
        ? { type: "object", properties: {}, additionalProperties: false }
        : { type: "object", properties: { uf: { type: "string", enum: UFS }, pagina: { type: "integer", minimum: 1, maximum: 18 } }, required: ["uf"], additionalProperties: false },
    },
  };
}

/** Só o servidor monta essa configuração. Sem opt-in por titular/revisão, não anuncia ferramentas. */
export interface ConfigApiHubPiloto {
  ambiente: "homologacao";
  usuarios: ReadonlySet<string>;
  revisoes: readonly RevisaoApi[];
}

export function itensApiHubPiloto(cfg: ConfigApiHubPiloto | undefined, userId: string): ItemGovernado[] {
  if (cfg?.ambiente !== "homologacao" || !cfg.usuarios.has(userId) ||
      (process.env.RAILWAY_ENVIRONMENT_NAME && process.env.RAILWAY_ENVIRONMENT_NAME !== "homologacao") ||
      (process.env.OBEDIENT_AMBIENTE && process.env.OBEDIENT_AMBIENTE !== "homologacao")) return [];
  return ([META, MUNICIPIOS] as const)
    .filter(f => cfg.revisoes.some(r => r.apiId === regras[f].apiId && r.capacidade === regras[f].capacidade))
    .map(item);
}

interface Contexto {
  db: Database;
  clock: Clock;
  opcoesMotor?: OpcoesMotor;
  userId: string;
  agentId: string;
  missaoId: string;
  cfg: ConfigApiHubPiloto;
  http?: typeof fetch;
}

export function criarChamadaApiHubPiloto(c: Contexto) {
  const txUsuario = <T>(fn: (m: ReturnType<typeof motorNaTransacao>) => Promise<T>) =>
    comoUsuario(c.db, c.userId, tx => fn(motorNaTransacao(tx, { ...c.opcoesMotor, clock: c.clock })));
  const governada = chamarComEthicsEmEtapas(txUsuario, {
    userId: c.userId, agentId: c.agentId, correlationId: c.missaoId,
  }, async (sistema, ferramenta, args) => {
    if (sistema !== SISTEMA || !Object.hasOwn(regras, ferramenta)) throw new Error("api_hub_ferramenta_invalida");
    const f = ferramenta as Ferramenta;
    const regra = regras[f];
    const revisoes = c.cfg.revisoes.filter(r => r.apiId === regra.apiId && r.capacidade === regra.capacidade);
    // Sem regra de custo real, não admite APIs pagas. A página só corta a resposta; não muda o GET.
    if (revisoes.length !== 1 || revisoes[0]?.risco !== "LOW" || revisoes[0].custoMaximoPorChamadaCentavos !== 0) throw new Error("api_hub_revisao_invalida");
    let p: ConsultaDadosPublicos;
    let pagina = 1;
    if (f === META) {
      if (Object.keys(args).length) throw new Error("api_hub_argumentos_invalidos");
      p = { tipo: META };
    } else {
      if (Object.keys(args).some(k => k !== "uf" && k !== "pagina") ||
          typeof args.uf !== "string" || !UFS.includes(args.uf) ||
          (args.pagina !== undefined && (typeof args.pagina !== "number" ||
            !Number.isSafeInteger(args.pagina) || args.pagina < 1 || args.pagina > 18))) throw new Error("api_hub_argumentos_invalidos");
      pagina = (args.pagina as number | undefined) ?? 1;
      p = { tipo: MUNICIPIOS, uf: args.uf as UFPublica };
    }
    await comoUsuario(c.db, c.userId, async tx => {
      // Uma trava por titular. Conferência e reserva sobrevivem à reinicialização, sem outra tabela;
      // a chamada externa acontece depois do commit, e falha de rede não devolve a vaga.
      await tx.query("select pg_advisory_xact_lock(hashtextextended('obedient.api_hub:' || $1, 0))", [c.userId]);
      const motor = motorNaTransacao(tx, { ...c.opcoesMotor, clock: c.clock });
      if (await motor.stop.blocking(c.userId)) throw new Error("api_hub_parada");
      const grant = await motor.grants.findCovering(c.userId, c.agentId, SISTEMA, f);
      if (!grant || grant.systemId !== SISTEMA || grant.capability !== f) throw new Error("api_hub_sem_grant_exato");
      const agora = c.clock.now().getTime();
      const minuto = Math.floor(agora / 60_000);
      const { rows } = await tx.query<{ no_minuto: number; na_missao: number }>(`
        select count(*) filter (where entry->>'at' >= $4 and entry->>'tool' = $6)::int as no_minuto,
               count(*) filter (where entry->>'correlationId' = $5)::int as na_missao
          from obedient.audit_log
         where user_id = $1 and entry->>'event' = $2 and entry->>'systemId' = $3
           and (entry->>'at' >= $4 or entry->>'correlationId' = $5)
      `, [c.userId, EVENTO, SISTEMA, new Date(minuto * 60_000).toISOString(), c.missaoId, f]);
      const qtd = rows[0];
      if (!qtd || qtd.na_missao >= 4) throw new Error("api_hub_limite_por_missao");
      const revisao = { ...revisoes[0]!, maxChamadasPorMinuto: Math.min(revisoes[0]!.maxChamadasPorMinuto, 3) };
      const triagem = triarApiCandidata({ ...regra, missaoId: c.missaoId }, revisao, {
        ambiente: c.cfg.ambiente, agoraMs: agora,
        principal: { organizationId: c.userId, id: c.agentId, tipo: "agent", riscoMaximo: grant.limits.maxRisk,
          permissoes: [`api-hub:${regra.apiId}:${regra.capacidade}:read`] },
        uso: { ...regra, organizationId: c.userId, principalId: c.agentId, missaoId: c.missaoId,
          minuto, chamadasNoMinuto: qtd.no_minuto, gastoMissaoCentavos: 0 },
      });
      if (triagem.estado !== "elegivel_homologacao") throw new Error(`api_hub_${triagem.motivo}`);
      await motor.audit.record({ userId: c.userId, actor: `agent:${c.agentId}`, event: EVENTO,
        systemId: SISTEMA, tool: f, outcome: "info", grantId: grant.id, correlationId: c.missaoId,
        constitutionVersion: CONSTITUTION_VERSION });
    });
    const resultado = await consultarDadosPublicos(p, c.http);
    if (resultado.tipo === META) return resultado;
    const { municipios, ...resto } = resultado;
    return { ...resto, pagina, total: municipios.length, municipios: municipios.slice((pagina - 1) * 50, pagina * 50) };
  });

  return async (ferramenta: string, args: Record<string, unknown>, approvalId?: string): Promise<ResultadoChamada> => {
    const x = itensApiHubPiloto(c.cfg, c.userId).find(f => f.ferramenta === ferramenta);
    if (!x || !c.missaoId) return { status: "denied", motivo: "api_hub_desligado", approvalId: null, resultado: null };
    return governada(x, args, approvalId);
  };
}
