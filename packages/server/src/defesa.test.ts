// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ManualClock } from "@obedient/core";
import { comoUsuario, motorNaTransacao } from "@obedient/store-postgres";
import { bancoDeTeste, type BancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { AutenticadorDeTeste } from "./autenticador-de-teste.ts";
import { COOKIE, criarApi, lerCookie, type Pedido } from "./api.ts";
import { Passkeys } from "./passkeys.ts";
import { AGENTE_DEFESA, FERRAMENTA_DEFESA, ROTA_DEFESA, prepararCatalogoDefesa, sistemaDefesa, type SnapshotDefesa } from "./defesa.ts";

const ORIGIN = "https://defesa.example.test", RP_ID = "defesa.example.test";
const clock = new ManualClock(new Date("2026-12-25T12:00:00Z"));
const repository = "example/obedient", revision = "a".repeat(40);
const pedido = { repository, revision };
const artifactDigest = "b".repeat(64);
const snapshot = (userId: string, findings: SnapshotDefesa["achados"], overrides: Partial<SnapshotDefesa> = {}): SnapshotDefesa =>
  ({ userId, fonte: "synthetic", repository, revision, achados: findings, ...overrides });
const fixtures = [
  snapshot("defesa-ana", [
    { rule: "dependency_alert", severity: "low", artifactDigest },
    { rule: "dependency_alert", severity: "high", artifactDigest },
    { rule: "audit_integrity", severity: "medium", artifactDigest: "c".repeat(64) },
  ]),
  snapshot("defesa-beto", [{ rule: "tenant_isolation", severity: "low", artifactDigest }]),
  snapshot("defesa-ana", [], { revision: "d".repeat(40) }),
];
let banco: BancoDeTeste;
let api: ReturnType<typeof criarApi>;
let ana: string, beto: string, carla: string;
const cfg = { rpName: "OBEDIENT", rpId: RP_ID, origin: ORIGIN };
const post = (path: string, data: unknown, token?: string, extra: Record<string,string> = {}): Pedido => ({
  method: "POST", path, headers: { origin: ORIGIN, "x-obedient": "1", "content-type": "application/json", ...(token ? { cookie: `${COOKIE}=${token}` } : {}), ...extra }, body: JSON.stringify(data),
});
const corpo = (r: { body: string }) => JSON.parse(r.body);
async function cadastrar(user: string) {
  const { codigo } = await Passkeys.criarConvite(banco.db, user, clock);
  const aut = new AutenticadorDeTeste(ORIGIN, RP_ID);
  const opcoes = await api(post("/api/convite/opcoes", { codigo }));
  assert.equal(opcoes.status, 200);
  const r = await api(post("/api/convite/concluir", { codigo, resposta: aut.cadastrar(corpo(opcoes)) }));
  assert.equal(r.status, 200);
  const token = lerCookie(r.headers["set-cookie"]?.split(";")[0], COOKIE);
  assert.ok(token);
  return token;
}
const motorDe = <T>(user: string, fn: (motor: ReturnType<typeof motorNaTransacao>) => Promise<T>) =>
  comoUsuario(banco.db, user, tx => fn(motorNaTransacao(tx, { clock })));
const darGrant = (user: string, systemId = sistemaDefesa(repository), expiresAt = new Date(clock.now().getTime() + 3600000)) =>
  motorDe(user, m => m.grants.grant({
    userId: user, agentId: AGENTE_DEFESA, systemId, capability: FERRAMENTA_DEFESA, purpose: "triagem defensiva sintética",
    limits: { maxRisk: "LOW", autonomousUpTo: "LOW", maxAmount: null, amountField: null }, expiresAt,
  }, user));

before(async () => {
  banco = await bancoDeTeste();
  api = criarApi(banco.db, { ...cfg, defesaHomologacao: { snapshots: fixtures } }, clock);
  ana = await cadastrar("defesa-ana");
  beto = await cadastrar("defesa-beto");
  carla = await cadastrar("defesa-carla");
});
after(async () => { if (banco) await banco.fechar(); });

describe("Defense Factory v0.2: entrada autenticada, RLS e escopo de homologação", () => {
  it("rota desativada por padrão; sem sessão e origem legítima não há triagem", async () => {
    const desligada = criarApi(banco.db, cfg, clock);
    assert.equal((await desligada(post(ROTA_DEFESA, pedido, ana))).status, 404);
    assert.equal((await api(post(ROTA_DEFESA, pedido))).status, 401);
    assert.equal((await api(post(ROTA_DEFESA, pedido, ana, { origin: "https://other.example.test" }))).status, 403);
  });
  it("em produção a rota continua desligada mesmo com catálogo injetado", async () => {
    const anterior = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      const prod = criarApi(banco.db, { ...cfg, defesaHomologacao: { snapshots: fixtures } }, clock);
      assert.equal((await prod(post(ROTA_DEFESA, pedido, ana))).status, 404);
    } finally {
      if (anterior === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = anterior;
    }
  });
  it("nega sem grant vigente e sem snapshot próprio, mesmo com grant de outro repo", async () => {
    assert.equal((await api(post(ROTA_DEFESA, pedido, ana))).status, 403);
    await darGrant("defesa-ana", sistemaDefesa("example/other"));
    assert.equal((await api(post(ROTA_DEFESA, pedido, ana))).status, 403);
    await darGrant("defesa-carla");
    assert.equal((await api(post(ROTA_DEFESA, pedido, carla))).status, 403);
  });
  it("não aceita ator, escopo, evidências ou revisão móvel vindos do cliente", async () => {
    for (const input of [{ ...pedido, userId: "defesa-beto" }, {...pedido, achados: []}, {...pedido, scope: [repository]}, {...pedido, revision: "main"}, {...pedido, repository: "https://example.test/foo"}, null]) {
      assert.equal((await api(post(ROTA_DEFESA, input, ana))).status, 400);
    }
  });
  it("autoriza por usuário e repo, deduplica e vincula fonte sintética sem expor digest bruto", async () => {
    const grant = await darGrant("defesa-ana");
    await darGrant("defesa-beto");
    const r = await api(post(ROTA_DEFESA, pedido, ana));
    assert.equal(r.status, 200, r.body);
    const a = corpo(r);
    assert.equal(a.fonte, "synthetic");
    assert.equal(a.alertaSimulado, true);
    assert.equal(a.achados.length, 2);
    assert.equal(a.achados[0].severity, "high");
    assert.match(a.achados[0].evidenceId, /^[a-f0-9]{64}$/);
    assert.match(a.snapshotHash, /^[a-f0-9]{64}$/);
    assert.ok(!r.body.includes(artifactDigest));
    assert.equal(corpo(await api(post(ROTA_DEFESA, pedido, ana))).snapshotHash, a.snapshotHash);
    const b = corpo(await api(post(ROTA_DEFESA, pedido, beto)));
    assert.equal(b.achados.length, 1);
    assert.equal(b.achados[0].rule, "tenant_isolation");
    assert.equal(b.alertaSimulado, false);
    assert.notEqual(b.snapshotHash, a.snapshotHash);
    const audit = await motorDe("defesa-ana", async m => {
      assert.equal(await m.audit.verify("defesa-ana"), true);
      return m.audit.forUser("defesa-ana");
    });
    assert.ok(audit.some(x => x.event === "defense.triage.synthetic" && x.grantId === grant.id && x.inputHash === a.snapshotHash));
    const own = await motorDe("defesa-beto", m => m.audit.forUser("defesa-beto"));
    assert.ok(!own.some(x => x.inputHash === a.snapshotHash));
    // Snapshot vazio é uma execução sintética sem achados, não atestado de segurança.
    const empty = await api(post(ROTA_DEFESA, { repository, revision: "d".repeat(40) }, ana));
    assert.equal(empty.status, 200);
    assert.deepEqual(corpo(empty).achados, []);
  });
  it("revisão não cadastrada e repo não cadastrado são negados", async () => {
    assert.equal((await api(post(ROTA_DEFESA, { repository, revision: "f".repeat(40) }, ana))).status, 403);
    assert.equal((await api(post(ROTA_DEFESA, { repository: "example/other", revision }, ana))).status, 403);
  });
  it("parada de emergência e revogação são respeitadas nas próximas chamadas", async () => {
    await motorDe("defesa-ana", m => m.stop.engage({ kind: "user", userId: "defesa-ana" }, "defesa-ana", "teste sintético"));
    assert.equal((await api(post(ROTA_DEFESA, pedido, ana))).status, 403);
    assert.equal((await api(post(ROTA_DEFESA, pedido, beto))).status, 200);
    const grants = await motorDe("defesa-beto", m => m.grants.list("defesa-beto"));
    for (const g of grants) await motorDe("defesa-beto", m => m.grants.revoke(g.id, "defesa-beto"));
    assert.equal((await api(post(ROTA_DEFESA, pedido, beto))).status, 403);
  });
  it("grant expirado não executa triagem", async () => {
    await darGrant("defesa-beto", sistemaDefesa(repository), new Date(clock.now().getTime() + 1000));
    clock.advance(2000);
    assert.equal((await api(post(ROTA_DEFESA, pedido, beto))).status, 403);
  });
});
describe("catálogo defensivo", () => {
  it("rejeita dados externos, campos livres e duplicatas", () => {
    const f = fixtures[0]!;
    assert.throws(() => prepararCatalogoDefesa({ snapshots: [f, f] }));
    assert.throws(() => prepararCatalogoDefesa({ snapshots: [{ ...f, fonte: "live" } as unknown as SnapshotDefesa] }));
    assert.throws(() => prepararCatalogoDefesa({ snapshots: [{ ...f, achados: [{ rule: "audit_integrity", severity: "high", artifactDigest: "secret" }] }] }));
    assert.throws(() => prepararCatalogoDefesa({ snapshots: [{ ...f, achados: [{ ...f.achados[0]!, raw: "secret" } as SnapshotDefesa["achados"][number]] }] }));
  });
  it("copia e congela o catálogo; mutação externa não muda o escopo", () => {
    const f = structuredClone(fixtures[0]!);
    const c = prepararCatalogoDefesa({ snapshots: [f] });
    (f as { userId: string }).userId = "defesa-beto";
    assert.equal(c[0]?.userId, "defesa-ana");
    assert.ok(Object.isFrozen(c[0]?.achados[0]));
  });
});
