// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
//
// Ethics Engine: o único caminho entre "o modelo escolheu uma ferramenta" e "a ferramenta roda".
//
//   parada de emergência → grant que cobre → limites do grant → consentimento
//     → risco efetivo → Policy Engine → allow | approval_required | denied → auditoria
//
// Nada aqui lê texto do modelo. Agente, sistema, ferramenta, categoria e risco chegam do
// registro de ferramentas e da autenticação; o modelo só escolhe QUAL ferramenta e com quais
// argumentos. Qualquer exceção vira negação (fail-closed, Art. 6º).
//
// O sistema de destino (Recupera, Motor, calendário...) continua aplicando a PRÓPRIA política
// depois disto: o OBEDIENT pode restringir um agente, nunca ampliar o que o destino recusa.

import { type Clock, ObedientError, type RiskLevel, type ToolCategory, payloadHash, riskRank, systemClock } from "@obedient/core";
import { type Action, type Decision, type Defaults, type Policy, SYSTEM_DEFAULTS, amountOf, decide, effectiveRisk } from "@obedient/policy-engine";
import { ApprovalGateway, type ApproverIdentity, type Proposal, type ProposalPayload } from "./approvals.ts";
import { AuditTrail } from "./audit.ts";
import { ConsentManager } from "./consent.ts";
import { CONSTITUTION_VERSION } from "./constitution.ts";
import { EmergencyStop } from "./emergency-stop.ts";
import { type Grant, GrantRegistry } from "./grants.ts";

export interface ActionRequest {
  userId: string;
  agentId: string;
  systemId: string;
  tool: string;
  /** Do registro da ferramenta. */
  risk: RiskLevel;
  category?: string;
  args: Record<string, unknown>;
  context?: Action["context"];
  /** Categorias de dado pessoal que a ferramenta toca (do registro). */
  dataCategories?: readonly string[];
  /** Finalidade declarada da missão, para conferir consentimento. */
  purpose?: string;
  correlationId?: string;
}

/**
 * O que o registro da ferramenta diz dela, repassado na execução aprovada para as regras que valem
 * no momento de executar, não só no de pedir (a proposta guarda só o payload).
 */
export interface ContextoExecucao {
  category?: string;
  /** Risco que o registro da ferramenta dá (nunca o modelo). Com ele, o teto de risco do grant é conferido de novo. */
  risk?: RiskLevel;
  dataCategories?: readonly string[];
  purpose?: string;
}

export type Authorization =
  | { outcome: "allowed"; grantId: string; decision: Decision; inputHash: string }
  | { outcome: "approval_required"; grantId: string; decision: Decision; proposal: Proposal }
  | { outcome: "denied"; reasons: string[]; decision: Decision | null; grantId: string | null };

export interface EthicsEngineDeps {
  grants?: GrantRegistry;
  consent?: ConsentManager;
  approvals?: ApprovalGateway;
  stop?: EmergencyStop;
  audit?: AuditTrail;
  clock?: Clock;
  /** Políticas do usuário (dados). Lidas a cada chamada. */
  policiesFor?: (userId: string) => readonly Policy[];
  /**
   * Art. 5º: a identificação que a pessoa configurou para mensagens enviadas em nome dela. Com esta
   * função, ferramenta de categoria COMMUNICATION só passa se `args.identificacao` for exatamente
   * esse texto; sem identificação configurada, não passa. Sem a função, a regra fica desligada (uso
   * do motor fora do servidor).
   */
  identificacaoDe?: (userId: string) => Promise<string | null> | string | null;
  defaultsFor?: (userId: string) => Defaults;
}

const RISKS_UP_TO = (r: RiskLevel): RiskLevel[] => (["LOW", "MEDIUM", "HIGH", "CRITICAL"] as RiskLevel[]).filter((x) => riskRank(x) <= riskRank(r));

/** A autonomia que o usuário deu no grant vira política de dados (nunca alcança CRITICAL: regra fixa). */
function autonomyPolicy(g: Grant): Policy | null {
  if (!g.limits.autonomousUpTo) return null;
  return {
    id: `grant:${g.id}:autonomy`,
    effect: "allow_autonomous",
    systemId: g.systemId,
    toolPattern: g.capability,
    principalId: g.agentId,
    riskLevels: RISKS_UP_TO(g.limits.autonomousUpTo),
    eventTypes: null,
    entityTypes: null,
    roles: null,
    contextMatch: null,
    amountField: null,
    amountAbove: null,
    expiresAt: g.expiresAt,
    active: true,
  };
}

export class EthicsEngine {
  readonly grants: GrantRegistry;
  readonly consent: ConsentManager;
  readonly approvals: ApprovalGateway;
  readonly stop: EmergencyStop;
  readonly audit: AuditTrail;
  private readonly clock: Clock;
  private readonly policiesFor: (userId: string) => readonly Policy[];
  private readonly defaultsFor: (userId: string) => Defaults;
  private readonly identificacaoDe: EthicsEngineDeps["identificacaoDe"];

  constructor(deps: EthicsEngineDeps = {}) {
    this.clock = deps.clock ?? systemClock;
    this.grants = deps.grants ?? new GrantRegistry(undefined, this.clock);
    this.consent = deps.consent ?? new ConsentManager(this.clock);
    this.approvals = deps.approvals ?? new ApprovalGateway(this.clock);
    this.stop = deps.stop ?? new EmergencyStop(this.clock);
    this.audit = deps.audit ?? new AuditTrail(undefined, this.clock);
    this.policiesFor = deps.policiesFor ?? (() => []);
    this.defaultsFor = deps.defaultsFor ?? (() => SYSTEM_DEFAULTS);
    this.identificacaoDe = deps.identificacaoDe;

    // Parada de emergência cancela o que estava esperando aprovação e fica registrada.
    this.stop.onEngage(async (scope, state) => {
      if (scope.kind === "user") await this.approvals.cancelAll(scope.userId);
      await this.audit.record({
        userId: scope.kind === "user" ? scope.userId : "*",
        actor: state.engagedBy,
        event: "emergency_stop.engaged",
        outcome: "stopped",
        reasons: [state.reason],
        constitutionVersion: CONSTITUTION_VERSION,
      });
    });
  }

  async authorize(req: ActionRequest): Promise<Authorization> {
    const inputHash = safeHash(req);
    const base = {
      userId: req.userId,
      actor: `agent:${req.agentId}`,
      event: "action.authorize",
      systemId: req.systemId,
      tool: req.tool,
      inputHash,
      constitutionVersion: CONSTITUTION_VERSION,
      ...(req.correlationId ? { correlationId: req.correlationId } : {}),
    };
    const deny = async (reasons: string[], decision: Decision | null, grantId: string | null): Promise<Authorization> => {
      await this.audit.record({ ...base, outcome: "denied", reasons, grantId, policyId: decision?.policyId ?? null });
      return { outcome: "denied", reasons, decision, grantId };
    };

    try {
      if (req.agentId === req.userId) return deny(["o agente não pode se apresentar como o usuário"], null, null);

      const stopped = await this.stop.blocking(req.userId);
      if (stopped) return deny([`parada de emergência acionada: ${stopped.reason}`], null, null);

      const grant = await this.grants.findCovering(req.userId, req.agentId, req.systemId, req.tool);
      if (!grant) return deny(["nenhum grant vigente cobre esta ferramenta (Art. 3º)"], null, null);

      const risk = effectiveRisk(req.risk, req.category);
      if (riskRank(risk) > riskRank(grant.limits.maxRisk))
        return deny([`risco ${risk} acima do máximo do grant (${grant.limits.maxRisk})`], null, grant.id);

      if (grant.limits.maxAmount !== null && grant.limits.amountField) {
        const v = amountOf(req.args, grant.limits.amountField);
        if (v === null) return deny([`valor ilegível em ${grant.limits.amountField}: sem valor, sem limite conferível`], null, grant.id);
        if (v > grant.limits.maxAmount) return deny([`valor ${v} acima do limite do grant (${grant.limits.maxAmount})`], null, grant.id);
      }

      // Art. 5º: mensagem em nome da pessoa leva a identificação que ela configurou, exatamente.
      if (req.category === "COMMUNICATION" && this.identificacaoDe) {
        const id = await this.identificacaoDe(req.userId);
        if (!id) return deny(["configure como as mensagens enviadas em seu nome se identificam (Art. 5º)"], null, grant.id);
        if (req.args.identificacao !== id) return deny(["mensagem sem a identificação que você configurou (Art. 5º)"], null, grant.id);
      }

      if (req.dataCategories?.length) {
        if (!req.purpose) return deny(["ação toca dado pessoal sem finalidade declarada (Art. 4º)"], null, grant.id);
        const c = await this.consent.check(req.userId, req.purpose, req.dataCategories);
        if (!c.ok) return deny([`sem consentimento para: ${c.missing.join(", ")} (finalidade ${req.purpose})`], null, grant.id);
      }

      const auto = autonomyPolicy(grant);
      const policies = [...this.policiesFor(req.userId), ...(auto ? [auto] : [])];
      const action: Action = {
        systemId: req.systemId,
        tool: req.tool,
        risk: req.risk,
        ...(req.category ? { category: req.category } : {}),
        principal: { kind: "agent", id: req.agentId, role: null },
        args: req.args,
        context: req.context ?? {},
      };
      const decision = decide(action, policies, this.defaultsFor(req.userId), this.clock.now());

      if (decision.effect === "deny") return deny([decision.reason], decision, grant.id);

      if (decision.effect === "allow") {
        await this.audit.record({ ...base, outcome: "allowed", grantId: grant.id, policyId: decision.policyId, reasons: [decision.reason] });
        return { outcome: "allowed", grantId: grant.id, decision, inputHash };
      }

      const proposal = await this.approvals.propose({
        userId: req.userId,
        requestedBy: `agent:${req.agentId}`,
        payload: { systemId: req.systemId, tool: req.tool, args: req.args },
        decision,
        grantId: grant.id,
      });
      await this.audit.record({
        ...base,
        outcome: "approval_required",
        grantId: grant.id,
        policyId: decision.policyId,
        proposalId: proposal.id,
        reasons: [decision.reason],
      });
      return { outcome: "approval_required", grantId: grant.id, decision, proposal };
    } catch (e) {
      return deny([`erro na avaliação, ação negada (fail-closed): ${e instanceof Error ? e.message : String(e)}`], null, null);
    }
  }

  async approve(proposalId: string, who: ApproverIdentity, shownHash: string): Promise<Proposal> {
    try {
      // Art. 9º: durante a parada (da pessoa ou global) nada é aprovado; a parada da pessoa já cancela
      // o que esperava, e a global deixa pendente, mas não aprovável, até ser liberada.
      const alvo = await this.approvals.get(proposalId);
      const stopped = alvo ? await this.stop.blocking(alvo.userId) : null;
      if (stopped) throw new ObedientError("EMERGENCY_STOP", `parada de emergência acionada: ${stopped.reason}`);
      const p = await this.approvals.approve(proposalId, who, shownHash);
      await this.audit.record({ userId: p.userId, actor: `${who.kind}:${who.id}`, event: "proposal.approve", outcome: "approved", proposalId, tool: p.payload.tool, systemId: p.payload.systemId, constitutionVersion: CONSTITUTION_VERSION });
      return p;
    } catch (e) {
      // A recusa fica na trilha do dono da proposta (ou de quem tentou, se a proposta não existe para
      // ele). Se nem isso puder ser gravado, o erro que vale é o da aprovação, não o da trilha.
      try {
        const p = await this.approvals.get(proposalId);
        await this.audit.record({ userId: p?.userId ?? who.id, actor: `${who.kind}:${who.id}`, event: "proposal.approve", outcome: "denied", proposalId, reasons: [e instanceof Error ? e.message : String(e)] });
      } catch {
        // segue para o throw abaixo
      }
      throw e;
    }
  }

  async reject(proposalId: string, who: ApproverIdentity): Promise<Proposal> {
    const p = await this.approvals.reject(proposalId, who);
    await this.audit.record({ userId: p.userId, actor: `${who.kind}:${who.id}`, event: "proposal.reject", outcome: "rejected", proposalId });
    return p;
  }

  /**
   * Executa uma proposta aprovada. Antes de reivindicar, confere DE NOVO a parada de emergência,
   * o grant (Art. 2º), o consentimento (Art. 4º) e a identificação da mensagem (Art. 5º): revogar ou
   * mudar depois de aprovar ainda impede a execução.
   */
  async executeApproved<T>(proposalId: string, hash: string, executor: (payload: ProposalPayload) => Promise<T>, contexto: ContextoExecucao = {}): Promise<T> {
    const payload = await this.claimApproved(proposalId, hash, contexto);
    let out: T;
    try {
      out = await executor(payload);
    } catch (e) {
      await this.completeApproved(proposalId, hash, false, e instanceof Error ? e.message : String(e));
      throw e;
    }
    await this.completeApproved(proposalId, hash, true);
    return out;
  }

  /**
   * Primeira metade de executeApproved: confere a parada, o grant (que tem de existir: Art. 11), o consentimento e a identificação
   * DE NOVO e reivindica a execução (uma vez só). Separada para quem precisa executar FORA da
   * transação do banco (o servidor: a chamada ao sistema de destino pode demorar) e concluir noutra
   * transação. Recusa aqui não reivindica: a proposta fica aprovada e nada é executado.
   *
   * `contexto` vem do registro da ferramenta (nunca do modelo). A identificação é conferida também
   * sem ele quando a mensagem traz o campo `identificacao`: toda mensagem que passou pelo authorize
   * com a regra ligada traz.
   */
  async claimApproved(proposalId: string, hash: string, contexto: ContextoExecucao = {}): Promise<ProposalPayload> {
    const p = await this.approvals.get(proposalId);
    if (!p) throw new ObedientError("PROPOSAL_NOT_FOUND", "proposta inexistente");
    const stopped = await this.stop.blocking(p.userId);
    if (stopped) {
      await this.auditExecution(p, hash, "denied", ["parada de emergência acionada"]);
      throw new ObedientError("EMERGENCY_STOP", stopped.reason);
    }
    // Art. 11: ação sem grant rastreável não executa. Proposta sem grant (gravada fora do authorize)
    // pode até ter sido aprovada, mas não há de quem é a autoridade: recusa, e a recusa fica na trilha.
    if (!p.grantId) {
      await this.auditExecution(p, hash, "denied", ["pedido sem grant rastreável (Art. 11)"]);
      throw new ObedientError("GRANT_NOT_FOUND", "pedido sem grant rastreável (Art. 11)");
    }
    const g = await this.grants.get(p.grantId);
    const agentId = p.requestedBy.replace(/^agent:/, "");
    const still = await this.grants.findCovering(p.userId, agentId, p.payload.systemId, p.payload.tool);
    if (!g || !still) {
      await this.auditExecution(p, hash, "denied", ["grant revogado ou vencido depois da aprovação"]);
      throw new ObedientError("GRANT_NOT_FOUND", "grant revogado ou vencido depois da aprovação");
    }
    // Os limites valem os de AGORA (marco M4): o grant que cobre a ferramenta pode ter ficado mais
    // estreito depois da aprovação, e uma regra pode passar a negar. A aprovação já cobriu o "pedir".
    const argsAgora = p.payload.args ?? {};
    if (contexto.risk) {
      const risk = effectiveRisk(contexto.risk, contexto.category as ToolCategory | undefined);
      if (riskRank(risk) > riskRank(still.limits.maxRisk)) {
        await this.auditExecution(p, hash, "denied", [`risco ${risk} acima do máximo do grant vigente (${still.limits.maxRisk})`]);
        throw new ObedientError("INVALID_GRANT", `risco ${risk} acima do máximo do grant vigente (${still.limits.maxRisk})`);
      }
    }
    if (still.limits.maxAmount !== null && still.limits.amountField) {
      const v = amountOf(argsAgora, still.limits.amountField);
      if (v === null || v > still.limits.maxAmount) {
        const motivo = v === null ? `valor ilegível em ${still.limits.amountField}` : `valor ${v} acima do limite do grant vigente (${still.limits.maxAmount})`;
        await this.auditExecution(p, hash, "denied", [motivo]);
        throw new ObedientError("INVALID_GRANT", motivo);
      }
    }
    if (contexto.risk) {
      const acao: Action = {
        systemId: p.payload.systemId,
        tool: p.payload.tool,
        risk: contexto.risk,
        ...(contexto.category ? { category: contexto.category as ToolCategory } : {}),
        principal: { kind: "agent", id: agentId, role: null },
        args: argsAgora,
        context: {},
      };
      const auto = autonomyPolicy(still);
      const decisao = decide(acao, [...this.policiesFor(p.userId), ...(auto ? [auto] : [])], this.defaultsFor(p.userId), this.clock.now());
      if (decisao.effect === "deny") {
        await this.auditExecution(p, hash, "denied", [decisao.reason]);
        throw new ObedientError("INVALID_GRANT", decisao.reason);
      }
    }
    // Art. 5º: a mensagem sai com a identificação de AGORA (a pessoa pode ter trocado ou apagado).
    const args = p.payload.args ?? {};
    if (this.identificacaoDe && (contexto.category === "COMMUNICATION" || Object.hasOwn(args, "identificacao"))) {
      const id = await this.identificacaoDe(p.userId);
      if (!id || args.identificacao !== id) {
        await this.auditExecution(p, hash, "denied", ["identificação da mensagem diferente da configurada agora (Art. 5º)"]);
        throw new ObedientError("IDENTIFICATION_REQUIRED", "a identificação das mensagens mudou depois da aprovação (Art. 5º)");
      }
    }
    // Art. 4º: revogar o consentimento vale imediatamente, inclusive para o que já foi aprovado.
    if (contexto.dataCategories?.length) {
      if (!contexto.purpose) {
        await this.auditExecution(p, hash, "denied", ["ação toca dado pessoal sem finalidade declarada (Art. 4º)"]);
        throw new ObedientError("CONSENT_REQUIRED", "ação toca dado pessoal sem finalidade declarada (Art. 4º)");
      }
      const c = await this.consent.check(p.userId, contexto.purpose, contexto.dataCategories);
      if (!c.ok) {
        await this.auditExecution(p, hash, "denied", [`consentimento revogado depois da aprovação: ${c.missing.join(", ")} (Art. 4º)`]);
        throw new ObedientError("CONSENT_REQUIRED", `sem consentimento para: ${c.missing.join(", ")} (finalidade ${contexto.purpose})`);
      }
    }
    return this.approvals.claim(proposalId, hash);
  }

  /** Segunda metade: registra o desfecho da execução reivindicada. */
  async completeApproved(proposalId: string, hash: string, ok: boolean, erro?: string): Promise<void> {
    const p = await this.approvals.complete(proposalId, ok);
    await this.auditExecution(p, hash, ok ? "executed" : "failed", ok ? undefined : [erro ?? "falhou"]);
  }

  private auditExecution(p: Proposal, hash: string, outcome: "executed" | "failed" | "denied", reasons?: string[]) {
    return this.audit.record({ userId: p.userId, actor: p.requestedBy, event: "proposal.execute", outcome, proposalId: p.id, grantId: p.grantId, systemId: p.payload.systemId, tool: p.payload.tool, inputHash: hash, constitutionVersion: CONSTITUTION_VERSION, ...(reasons ? { reasons } : {}) });
  }

}

function safeHash(req: ActionRequest): string {
  try {
    return payloadHash({ systemId: req.systemId, tool: req.tool, args: req.args });
  } catch {
    return "unhashable";
  }
}
