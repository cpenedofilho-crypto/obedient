// SPDX-License-Identifier: AGPL-3.0-only
// Piloto defensivo somente leitura: metadados públicos de CI do próprio OBEDIENT.
// Sem credencial, logs, conteúdo de terceiros, scanner ou remediação.
import { payloadHash } from "@obedient/core";
import { CONSTITUTION_VERSION, type EthicsEngine } from "@obedient/ethics-engine";
import { triage } from "@obedient/defense-factory";
import { AGENTE_DEFESA, lerPedidoDefesa } from "./defesa.ts";

export const ROTA_DEFESA_CI = "/api/defesa/homologacao/ci";
export const REPO_DEFESA_CI = "cpenedofilho-crypto/obedient";
export const FERRAMENTA_DEFESA_CI = "defense.read_ci_metadata";
export const sistemaDefesaCi = (revision: string) => `defense:${REPO_DEFESA_CI}@${revision}`;
const SHA = /^[a-f0-9]{40}$/;
const MAX_BYTES = 1024 * 1024;
export type ConfigDefesaCi = Readonly<{ userId: string; revision: string; http?: typeof fetch }>;
type Env = Record<string, string | undefined>;

export function configDefesaCiDoAmbiente(env: Env = process.env): ConfigDefesaCi | null {
  if (env.OBEDIENT_DEFESA_CI !== "ligado") return null;
  // Mesmo um deploy com NODE_ENV=production pode ser homologação Railway.
  // A identidade do ambiente Railway precisa coincidir com o ID opt-in explícito.
  if (env.RAILWAY_ENVIRONMENT_NAME !== "homologacao" ||
      !env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_ENVIRONMENT_ID !== env.OBEDIENT_DEFESA_CI_ENV_ID)
    return null;
  const userId = env.OBEDIENT_DEFESA_CI_USUARIO;
  const revision = env.OBEDIENT_DEFESA_CI_REVISAO;
  if (!userId || userId.length > 128 || !revision || !SHA.test(revision)) throw new Error("configuração de defesa CI inválida");
  return Object.freeze({ userId, revision });
}

const objeto = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const terminal = new Set(["success", "failure", "cancelled", "timed_out", "action_required", "neutral", "skipped", "stale", "startup_failure"]);
const falhas = new Set(["failure", "timed_out", "action_required", "startup_failure"]);
const emCurso = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);

/** Uma única página limitada; não lê logs ou textos, não segue redirecionamentos. */
async function lerCi(revision: string, http: typeof fetch) {
  const url = new URL("https://api.github.com/repos/" + REPO_DEFESA_CI + "/actions/runs");
  url.search = new URLSearchParams({ head_sha: revision, event: "push", per_page: "20" }).toString();
  const resposta = await http(url, { headers: { accept: "application/vnd.github+json" }, redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!resposta.ok || !resposta.body || resposta.headers.get("link")?.includes('rel="next"')) throw Error("ci indisponível");
  const reader = resposta.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) throw Error("ci resposta excedeu limite");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const raw: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!objeto(raw) || !Array.isArray(raw.workflow_runs) || raw.workflow_runs.length > 20 ||
      raw.total_count !== raw.workflow_runs.length) throw Error("ci incompleto");
  const ids = new Set<number>();
  const runs = raw.workflow_runs.map((r: unknown) => {
    if (!objeto(r) || typeof r.id !== "number" || !Number.isSafeInteger(r.id) || r.id <= 0 ||
        ids.has(r.id) || r.head_sha !== revision || r.event !== "push" ||
        !objeto(r.repository) || r.repository.full_name !== REPO_DEFESA_CI ||
        typeof r.status !== "string" ||
        !(r.status === "completed" ? typeof r.conclusion === "string" && terminal.has(r.conclusion) : emCurso.has(r.status) && r.conclusion === null))
      throw Error("ci fora de escopo");
    ids.add(r.id);
    return { id: r.id, status: r.status, conclusion: r.conclusion as string | null };
  }).sort((a,b) => a.id-b.id);
  return runs;
}

export async function triarCi(motor: EthicsEngine, userId: string, cfg: ConfigDefesaCi, input: unknown) {
  const pedido = lerPedidoDefesa(input);
  if (!pedido) return { status: "invalid" as const };
  if (userId !== cfg.userId || pedido.repository !== REPO_DEFESA_CI || pedido.revision !== cfg.revision)
    return { status: "denied" as const };
  try {
    const systemId = sistemaDefesaCi(pedido.revision);
    const auth = await motor.authorize({ userId, agentId: AGENTE_DEFESA, systemId, tool: FERRAMENTA_DEFESA_CI, risk: "LOW", category: "READ", args: { ...pedido } });
    if (auth.outcome !== "allowed") return { status: auth.outcome };
    // Não aceitar autoridade genérica/global para este piloto.
    const grant = await motor.grants.get(auth.grantId);
    if (!grant || grant.userId !== userId || grant.systemId !== systemId || grant.capability !== FERRAMENTA_DEFESA_CI)
      return { status: "denied" as const };
    const runs = await lerCi(pedido.revision, cfg.http ?? fetch);
    const achados = triage([REPO_DEFESA_CI], runs.filter(r => r.conclusion && falhas.has(r.conclusion)).map(r => ({
      ...pedido, rule: "ci_execution_failure", severity: "medium" as const,
      evidenceId: payloadHash({ ...pedido, id: r.id, conclusion: r.conclusion }),
    })));
    const snapshotHash = payloadHash({ ...pedido, runs, achados, source: "github_actions_public" });
    await motor.audit.record({ userId, actor: `agent:${AGENTE_DEFESA}`, event: "defense.triage.ci", outcome: "executed",
      tool: FERRAMENTA_DEFESA_CI, systemId, grantId: auth.grantId, policyId: auth.decision.policyId,
      constitutionVersion: CONSTITUTION_VERSION, inputHash: snapshotHash,
      reasons: ["metadados públicos do CI; não é comprovação de vulnerabilidade ou defesa contínua"] });
    return { status: "ok" as const, fonte: "github_actions_public", revision: pedido.revision,
      estado: !runs.length ? "sem_evidencia" : runs.some(r=>r.status !== "completed") ? "pendente" : runs.every(r=>r.conclusion === "success") ? "ci_aprovado" : "revisar",
      runs, achados, snapshotHash, aviso: "Somente CI do commit autorizado; não é atestado de segurança." };
  } catch { return { status: "unavailable" as const }; }
}
