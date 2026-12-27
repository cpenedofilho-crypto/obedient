// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
// Defense Factory v0.2, exclusivamente para homologação sintética.
// A sessão e o catálogo são do servidor, jamais do corpo ou do modelo.
// Nenhum coletor de rede, comando, alteração de infraestrutura ou remediação é exposto.

import { payloadHash } from "@obedient/core";
import { CONSTITUTION_VERSION, type EthicsEngine } from "@obedient/ethics-engine";
import { triage, type Finding, type Severity } from "@obedient/defense-factory";

export const ROTA_DEFESA = "/api/defesa/homologacao/triagem";
export const FERRAMENTA_DEFESA = "defense.read_findings";
export const AGENTE_DEFESA = "obedient";
const REGRAS = ["dependency_alert", "authentication_failure", "permission_change", "agent_policy_denial", "tenant_isolation", "audit_integrity"] as const;
export type RegraDefesa = (typeof REGRAS)[number];
const SEVERIDADES = ["low", "medium", "high", "critical"] as const;
const REPO = /^[a-z0-9_.-]{1,100}\/[a-z0-9_.-]{1,100}$/;
const REVISAO = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const MAX_ACHADOS = 256;

export interface SnapshotDefesa {
  readonly userId: string;
  readonly fonte: "synthetic";
  readonly repository: string;
  readonly revision: string;
  readonly achados: readonly Readonly<{ rule: RegraDefesa; artifactDigest: string; severity: Severity }>[];
}

export interface ConfigDefesaHomologacao {
  readonly snapshots: readonly SnapshotDefesa[];
}
export interface PedidoDefesa { repository: string; revision: string }
export type ResultadoDefesa =
  | { status: "ok"; fonte: "synthetic"; snapshotHash: string; achados: Finding[]; alertaSimulado: boolean; aviso: string }
  | { status: "denied" | "approval_required" | "invalid" | "unavailable" };

export const sistemaDefesa = (repository: string) => `defense:${repository}`;

const objeto = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const exato = (x: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));

export function lerPedidoDefesa(input: unknown): PedidoDefesa | null {
  if (!objeto(input) || !exato(input, ["repository", "revision"]) ||
      typeof input.repository !== "string" || !REPO.test(input.repository) ||
      typeof input.revision !== "string" || !REVISAO.test(input.revision)) return null;
  return { repository: input.repository, revision: input.revision };
}

/** Copia e valida o catálogo na inicialização. Um snapshot é exclusivo da pessoa/repo/commit. */
export function prepararCatalogoDefesa(config: ConfigDefesaHomologacao): readonly SnapshotDefesa[] {
  if (!Array.isArray(config.snapshots) || config.snapshots.length > 1024) throw new Error("catálogo de defesa inválido");
  const chaves = new Set<string>();
  return Object.freeze(config.snapshots.map((s: SnapshotDefesa) => {
    if (!objeto(s) || !exato(s, ["userId", "fonte", "repository", "revision", "achados"]) ||
        typeof s.userId !== "string" || !s.userId || s.userId.length > 128 ||
        s.fonte !== "synthetic" || typeof s.repository !== "string" || !REPO.test(s.repository) ||
        typeof s.revision !== "string" || !REVISAO.test(s.revision) ||
        !Array.isArray(s.achados) || s.achados.length > MAX_ACHADOS) throw new Error("snapshot de defesa inválido");
    const chave = JSON.stringify([s.userId, s.repository, s.revision]);
    if (chaves.has(chave)) throw new Error("snapshot de defesa duplicado");
    chaves.add(chave);
    const achados = s.achados.map(a => {
      if (!objeto(a) || !exato(a, ["rule", "artifactDigest", "severity"]) ||
          !REGRAS.includes(a.rule as RegraDefesa) || typeof a.artifactDigest !== "string" || !DIGEST.test(a.artifactDigest) ||
          !SEVERIDADES.includes(a.severity as Severity)) throw new Error("evidência sintética inválida");
      return Object.freeze({ rule: a.rule as RegraDefesa, artifactDigest: a.artifactDigest, severity: a.severity as Severity });
    });
    return Object.freeze({ userId: s.userId, fonte: "synthetic" as const, repository: s.repository, revision: s.revision, achados: Object.freeze(achados) });
  }));
}

/** Chamado dentro de comoUsuario(), com identidade da sessão e motor da mesma transação.
 * Não recebe escopo, ator, severidade ou evidência do cliente. A única fonte é o catálogo preparado.
 */
export async function triarDefesa(
  motor: EthicsEngine, userId: string, catalogo: readonly SnapshotDefesa[], input: unknown,
): Promise<ResultadoDefesa> {
  const pedido = lerPedidoDefesa(input);
  if (!pedido) return { status: "invalid" };
  // Mesma resposta para escopo inexistente, de terceiro ou sem grant: não revela catálogo.
  const snapshot = catalogo.find(s => s.userId === userId && s.repository === pedido.repository && s.revision === pedido.revision);
  try {
    if (!snapshot) {
      await motor.audit.record({
        userId, actor: `agent:${AGENTE_DEFESA}`, event: "defense.triage.synthetic", outcome: "denied",
        tool: FERRAMENTA_DEFESA, constitutionVersion: CONSTITUTION_VERSION,
        inputHash: payloadHash(pedido), reasons: ["snapshot fora do escopo autorizado"],
      });
      return { status: "denied" };
    }
    const systemId = sistemaDefesa(pedido.repository);
    const auth = await motor.authorize({
      userId, agentId: AGENTE_DEFESA, systemId, tool: FERRAMENTA_DEFESA,
      risk: "LOW", category: "READ", args: { ...pedido, fonte: "synthetic" },
    });
    if (auth.outcome !== "allowed") return { status: auth.outcome };
    // Apenas metadados normalizados. O hash vincula uma referência ao artefato sintético e ao escopo.
    // Não atesta veracidade externa nem constitui prova de vulnerabilidade.
    const achados = triage([pedido.repository], snapshot.achados.map(a => ({
      repository: pedido.repository, revision: pedido.revision, rule: a.rule,
      evidenceId: payloadHash({ userId, fonte: snapshot.fonte, repository: pedido.repository, revision: pedido.revision, rule: a.rule, artifactDigest: a.artifactDigest }),
      severity: a.severity,
    })));
    const snapshotHash = payloadHash({ fonte: snapshot.fonte, userId, pedido, achados });
    // Não há I/O externo entre autorização, cálculo e auditoria. Se auditoria falhar, não entrega.
    await motor.audit.record({
      userId, actor: `agent:${AGENTE_DEFESA}`, event: "defense.triage.synthetic", outcome: "executed",
      systemId, tool: FERRAMENTA_DEFESA, grantId: auth.grantId,
      policyId: auth.decision.policyId, constitutionVersion: CONSTITUTION_VERSION,
      inputHash: snapshotHash, reasons: ["triagem sintética; sem verificação externa"],
    });
    return { status: "ok", fonte: "synthetic", snapshotHash, achados,
      alertaSimulado: achados.some(a => a.severity === "high" || a.severity === "critical"),
      aviso: "Homologação sintética. Referências vinculadas ao snapshot, não comprovação externa. Nenhuma ação de defesa executada." };
  } catch {
    return { status: "unavailable" };
  }
}
