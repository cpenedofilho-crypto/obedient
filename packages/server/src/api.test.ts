// SPDX-License-Identifier: AGPL-3.0-only
//
// A API do app de ponta a ponta, sem navegador: um autenticador de software cadastra a passkey,
// entra, reautentica; o painel mostra o que o motor tem; as ações passam pelo motor e pela RLS.

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { ManualClock } from "@obedient/core";
import { comoOperador, comoUsuario, memoriaNaTransacao, missoesNaTransacao, motorNaTransacao } from "@obedient/store-postgres";
import { bancoDeTeste, type BancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { AutenticadorDeTeste } from "./autenticador-de-teste.ts";
import { COOKIE, criarApi, lerCookie, type Pedido } from "./api.ts";
import { arquivoEstatico, servidorHttp } from "./http.ts";
import { Passkeys } from "./passkeys.ts";
import { ENVIAR_WHATSAPP, FINALIDADE_WHATSAPP, SISTEMA_WHATSAPP } from "./whatsapp-piloto.ts";
import { processarMissoes } from "./processador.ts";
import { Cofre, lerChaves } from "@obedient/integrations";
import { GoogleFalso } from "../../integrations/src/google-falso.ts";

const ORIGIN = "https://obedient.exemplo.test";
const RP_ID = "obedient.exemplo.test";
const T0 = new Date("2026-11-03T12:00:00Z");
const H = 3_600_000;

let banco: BancoDeTeste;
let clock: ManualClock;
let api: ReturnType<typeof criarApi>;
before(async () => {
  banco = await bancoDeTeste();
  clock = new ManualClock(T0);
  api = criarApi(banco.db, { rpName: "OBEDIENT", rpId: RP_ID, origin: ORIGIN }, clock);
});
after(() => banco.fechar());

let n = 0;
const usuario = (nome: string) => `${nome}-${++n}`;
let op = 0;
const opId = () => `op-${Date.now().toString(36)}-${++op}`;

function post(path: string, corpo: unknown, cookie?: string, extra: Record<string, string> = {}): Pedido {
  return {
    method: "POST",
    path,
    headers: { origin: ORIGIN, "x-obedient": "1", "content-type": "application/json", ...(cookie ? { cookie: `${COOKIE}=${cookie}` } : {}), ...extra },
    body: JSON.stringify(corpo),
  };
}
const get = (path: string, cookie?: string): Pedido => ({ method: "GET", path, headers: cookie ? { cookie: `${COOKIE}=${cookie}` } : {}, body: "" });
const corpo = <T = Record<string, unknown>>(r: { body: string }) => JSON.parse(r.body) as T;

/** Convite + cadastro da passkey: devolve o autenticador e o cookie da sessão. */
async function cadastrar(u: string) {
  const { codigo } = await Passkeys.criarConvite(banco.db, u, clock);
  const aut = new AutenticadorDeTeste(ORIGIN, RP_ID);
  const opcoes = await api(post("/api/convite/opcoes", { codigo }));
  assert.equal(opcoes.status, 200, opcoes.body);
  const fim = await api(post("/api/convite/concluir", { codigo, resposta: aut.cadastrar(corpo(opcoes)) }));
  assert.equal(fim.status, 200, fim.body);
  const token = lerCookie(fim.headers["set-cookie"]?.split(";")[0], COOKIE);
  assert.ok(token);
  return { aut, codigo, token: token! };
}

/** O agente pede algo pelo motor (o que o runtime fará em produção). */
const motorDe = <T>(u: string, fn: (m: ReturnType<typeof motorNaTransacao>) => Promise<T>) => comoUsuario(banco.db, u, (tx) => fn(motorNaTransacao(tx, { clock })));
async function grantEPedidos(u: string) {
  const g = await motorDe(u, (m) =>
    m.grants.grant(
      { userId: u, agentId: "obedient", systemId: "mail", capability: "mail.*", purpose: "cuidar do e-mail de trabalho", limits: { maxRisk: "CRITICAL", autonomousUpTo: "LOW", maxAmount: null, amountField: null }, expiresAt: new Date(T0.getTime() + 8 * H) },
      u,
    ),
  );
  const alto = await motorDe(u, (m) => m.authorize({ userId: u, agentId: "obedient", systemId: "mail", tool: "mail.send", risk: "HIGH", category: "COMMUNICATION", args: { para: "equipe@exemplo.org", assunto: "Resumo da semana" } }));
  clock.advance(1000); // ordem dos cartões: o mais antigo primeiro
  const critico = await motorDe(u, (m) => m.authorize({ userId: u, agentId: "obedient", systemId: "mail", tool: "mail.delete_all", risk: "LOW", category: "DESTRUCTIVE", args: { pasta: "Arquivo" } }));
  assert.equal(alto.outcome, "approval_required");
  assert.equal(critico.outcome, "approval_required");
  return { g, alto: alto.outcome === "approval_required" ? alto.proposal : null!, critico: critico.outcome === "approval_required" ? critico.proposal : null! };
}

describe("entrada por passkey", () => {
  it("convite cadastra a passkey uma vez só e já entra", async () => {
    const u = usuario("ana");
    const { codigo, token } = await cadastrar(u);
    assert.equal((await api(get("/api/painel", token))).status, 200);
    const de_novo = await api(post("/api/convite/opcoes", { codigo }));
    assert.equal(de_novo.status, 401);
    assert.equal(corpo(de_novo).erro, "UNAUTHENTICATED");
  });

  it("entrar com a passkey; página falsa, desafio repetido e contador repetido são recusados", async () => {
    const u = usuario("ana");
    const { aut } = await cadastrar(u);
    const o1 = corpo<{ challenge: string }>(await api(post("/api/entrar/opcoes", {})));
    const ok = await api(post("/api/entrar", { resposta: aut.entrar(o1) }));
    assert.equal(ok.status, 200, ok.body);
    assert.equal(corpo(ok).usuario, u);
    const aceito = aut.contador;
    // o mesmo desafio de novo
    assert.equal((await api(post("/api/entrar", { resposta: aut.entrar(o1) }))).status, 401, "desafio repetido");
    // site falso: o aparelho assina com a origem de quem pediu
    const o2 = corpo<{ challenge: string }>(await api(post("/api/entrar/opcoes", {})));
    assert.equal((await api(post("/api/entrar", { resposta: aut.entrar(o2, { origin: "https://obedient-exemplo.test.golpe" }) }))).status, 401, "origem falsa");
    // contador igual ao último aceito: passkey copiada
    const o3 = corpo<{ challenge: string }>(await api(post("/api/entrar/opcoes", {})));
    assert.equal((await api(post("/api/entrar", { resposta: aut.entrar(o3, { contador: aceito }) }))).status, 401, "contador repetido");
    // com o contador avançando, a mesma passkey entra de novo
    const o5 = corpo<{ challenge: string }>(await api(post("/api/entrar/opcoes", {})));
    assert.equal((await api(post("/api/entrar", { resposta: aut.entrar(o5, { contador: aceito + 5 }) }))).status, 200, "contador avançou");
    // passkey que o servidor não conhece
    const o4 = corpo<{ challenge: string }>(await api(post("/api/entrar/opcoes", {})));
    assert.equal((await api(post("/api/entrar", { resposta: new AutenticadorDeTeste(ORIGIN, RP_ID).entrar(o4) }))).status, 401);
  });

  it("passkey sem contador (sincronizada) entra normalmente", async () => {
    const u = usuario("ana");
    const { codigo } = await Passkeys.criarConvite(banco.db, u, clock);
    const aut = new AutenticadorDeTeste(ORIGIN, RP_ID, false);
    const o = corpo<{ challenge: string; rp: { id: string } }>(await api(post("/api/convite/opcoes", { codigo })));
    assert.equal((await api(post("/api/convite/concluir", { codigo, resposta: aut.cadastrar(o) }))).status, 200);
    for (let i = 0; i < 2; i++) {
      const oe = corpo<{ challenge: string }>(await api(post("/api/entrar/opcoes", {})));
      assert.equal((await api(post("/api/entrar", { resposta: aut.entrar(oe) }))).status, 200);
    }
  });

  it("sem sessão, nada; pedido de fora do app não muda nada (CSRF)", async () => {
    assert.equal((await api(get("/api/painel"))).status, 401);
    assert.equal((await api(get("/api/painel", "x".repeat(43)))).status, 401);
    const { token } = await cadastrar(usuario("ana"));
    for (const h of [{ origin: "https://outro.site" }, { "x-obedient": "" }, { "content-type": "text/plain" }] as Record<string, string>[])
      assert.equal((await api(post("/api/acoes", { opId: opId(), tipo: "parar" }, token, h))).status, 403, JSON.stringify(h));
    const semOrigem = post("/api/acoes", { opId: opId(), tipo: "parar" }, token);
    delete semOrigem.headers.origin;
    assert.equal((await api(semOrigem)).status, 403);
  });

  it("sair encerra a sessão", async () => {
    const { token } = await cadastrar(usuario("ana"));
    const r = await api(post("/api/sair", {}, token));
    assert.match(r.headers["set-cookie"] ?? "", /Max-Age=0/);
    assert.equal((await api(get("/api/painel", token))).status, 401);
  });
});

describe("painel e ações", () => {
  it("o painel mostra pedidos, autorizações e atividade em português", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    await grantEPedidos(u);
    const p = corpo<{
      pedidos: { acao: string; agente: string; exigeReautenticacao: boolean; detalhes: { campo: string; valor: string }[] }[];
      autorizacoes: { finalidade: string }[];
      atividade: { texto: string }[];
      parada: null;
    }>(await api(get("/api/painel", token)));
    assert.deepEqual(p.pedidos.map((c) => [c.acao, c.agente, c.exigeReautenticacao]), [["mail.send", "obedient", false], ["mail.delete_all", "obedient", true]]);
    assert.deepEqual(p.pedidos[0]!.detalhes, [{ campo: "assunto", valor: "Resumo da semana" }, { campo: "para", valor: "equipe@exemplo.org" }]);
    assert.equal(p.autorizacoes[0]!.finalidade, "cuidar do e-mail de trabalho");
    assert.match(p.atividade[0]!.texto, /pediu sua aprovação para mail\.delete_all em mail/);
    assert.equal(p.parada, null);
  });

  it("aprovar: uma vez só, a mesma ação reenviada devolve o mesmo resultado", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    const { alto } = await grantEPedidos(u);
    const acao = { opId: opId(), tipo: "aprovar", propostaId: alto.id, hash: alto.payloadHash };
    const r1 = corpo<{ resultado: { ok: boolean }; repetida: boolean }>(await api(post("/api/acoes", acao, token)));
    assert.deepEqual(r1, { resultado: { ok: true, tipo: "aprovar" }, repetida: false });
    const r2 = corpo<{ resultado: { ok: boolean }; repetida: boolean }>(await api(post("/api/acoes", acao, token)));
    assert.deepEqual(r2, { resultado: { ok: true, tipo: "aprovar" }, repetida: true });
    // Outra ação, mesmo pedido: já decidido.
    const r3 = corpo<{ resultado: { ok: boolean; codigo: string; mensagem: string } }>(await api(post("/api/acoes", { ...acao, opId: opId() }, token)));
    assert.equal(r3.resultado.codigo, "PROPOSAL_NOT_PENDING");
    assert.match(r3.resultado.mensagem, /já tinha sido decidido/);
    assert.equal((await motorDe(u, (m) => m.approvals.get(alto.id)))?.status, "approved");
  });

  it("a mesma ação chegando várias vezes ao mesmo tempo é feita uma vez", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    const { alto } = await grantEPedidos(u);
    const acao = { opId: opId(), tipo: "aprovar", propostaId: alto.id, hash: alto.payloadHash };
    const rs = await Promise.all(Array.from({ length: 4 }, () => api(post("/api/acoes", acao, token))));
    assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.body).join("\n"));
    const resultados = rs.map((r) => corpo<{ resultado: { ok: boolean } }>(r).resultado.ok);
    assert.ok(resultados.every((x) => x === true));
    const trilha = await motorDe(u, (m) => m.audit.forUser(u));
    assert.equal(trilha.filter((e) => e.event === "proposal.approve" && e.outcome === "approved").length, 1);
  });

  it("aprovar com o cartão adulterado é recusado (o hash é o do que a pessoa viu)", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    const { alto } = await grantEPedidos(u);
    const r = corpo<{ resultado: { codigo: string } }>(await api(post("/api/acoes", { opId: opId(), tipo: "aprovar", propostaId: alto.id, hash: "a".repeat(64) }, token)));
    assert.equal(r.resultado.codigo, "PAYLOAD_MISMATCH");
  });

  it("ação CRITICAL: exige reautenticação recente com a passkey; depois de 5 minutos, de novo", async () => {
    const u = usuario("ana");
    const { aut, token } = await cadastrar(u);
    const { critico } = await grantEPedidos(u);
    // A sessão nasceu forte no cadastro; passados 5 minutos, já não é.
    clock.advance(6 * 60 * 1000);
    const aprovar = () => api(post("/api/acoes", { opId: opId(), tipo: "aprovar", propostaId: critico.id, hash: critico.payloadHash }, token));
    const sem = corpo<{ resultado: { codigo: string; mensagem: string } }>(await aprovar());
    assert.equal(sem.resultado.codigo, "STRONG_AUTH_REQUIRED");
    assert.match(sem.resultado.mensagem, /confirme que é você/);
    assert.equal(corpo(await api(get("/api/painel", token))).reautenticado, false);

    const o = corpo<{ challenge: string; allowCredentials: { id: string }[] }>(await api(post("/api/reautenticar/opcoes", {}, token)));
    assert.deepEqual(o.allowCredentials.map((c) => c.id), [aut.id]);
    assert.equal((await api(post("/api/reautenticar", { resposta: aut.entrar(o) }, token))).status, 200);
    assert.equal(corpo(await api(get("/api/painel", token))).reautenticado, true);
    assert.equal(corpo<{ resultado: { ok: boolean } }>(await aprovar()).resultado.ok, true);
  });

  it("reautenticar com a passkey de outra pessoa não vale", async () => {
    const ana = usuario("ana");
    const bia = usuario("bia");
    const { token } = await cadastrar(ana);
    const { aut: daBia } = await cadastrar(bia);
    const o = corpo<{ challenge: string }>(await api(post("/api/reautenticar/opcoes", {}, token)));
    assert.equal((await api(post("/api/reautenticar", { resposta: daBia.entrar(o) }, token))).status, 401);
  });

  it("parar: o agente é barrado na hora; liberar volta; a parada geral só o operador libera", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    await grantEPedidos(u);
    assert.equal(corpo<{ resultado: { ok: boolean } }>(await api(post("/api/acoes", { opId: opId(), tipo: "parar" }, token))).resultado.ok, true);
    const p = corpo<{ parada: { global: boolean; motivo: string }; pedidos: unknown[] }>(await api(get("/api/painel", token)));
    assert.deepEqual([p.parada.global, p.parada.motivo], [false, "acionada pela pessoa no app"]);
    assert.equal(p.pedidos.length, 0, "a parada cancela o que esperava aprovação");
    const ler = () => motorDe(u, (m) => m.authorize({ userId: u, agentId: "obedient", systemId: "mail", tool: "mail.list", risk: "LOW", category: "READ", args: {} }));
    assert.equal((await ler()).outcome, "denied");
    assert.equal(corpo<{ resultado: { ok: boolean } }>(await api(post("/api/acoes", { opId: opId(), tipo: "liberar" }, token))).resultado.ok, true);
    assert.equal((await ler()).outcome, "allowed");
    assert.match(corpo<{ atividade: { texto: string }[] }>(await api(get("/api/painel", token))).atividade.map((a) => a.texto).join("\n"), /Parada liberada/);

    await comoOperador(banco.db, (tx) => motorNaTransacao(tx, { clock }).stop.engage({ kind: "global" }, "op-1", "manutenção"));
    try {
      assert.equal(corpo<{ parada: { global: boolean } }>(await api(get("/api/painel", token))).parada.global, true);
      const r = corpo<{ resultado: { codigo: string; mensagem: string } }>(await api(post("/api/acoes", { opId: opId(), tipo: "liberar" }, token)));
      assert.equal(r.resultado.codigo, "EMERGENCY_STOP");
      assert.match(r.resultado.mensagem, /só pode ser liberada pelo operador/);
    } finally {
      await comoOperador(banco.db, (tx) => motorNaTransacao(tx, { clock, operators: new Set(["op-1"]) }).stop.release({ kind: "global" }, "op-1", "operator"));
    }
  });

  it("tirar uma autorização: some do painel e o agente perde o acesso", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    const { g } = await grantEPedidos(u);
    assert.equal(corpo<{ resultado: { ok: boolean } }>(await api(post("/api/acoes", { opId: opId(), tipo: "revogar", autorizacaoId: g.id }, token))).resultado.ok, true);
    const p = corpo<{ autorizacoes: unknown[]; atividade: { texto: string }[] }>(await api(get("/api/painel", token)));
    assert.equal(p.autorizacoes.length, 0);
    assert.match(p.atividade[0]!.texto, /tirou uma autorização/);
  });

  it("ação malformada é recusada antes do banco", async () => {
    const { token } = await cadastrar(usuario("ana"));
    for (const a of [{ tipo: "parar" }, { opId: "curto", tipo: "parar" }, { opId: opId(), tipo: "dar_acesso_total" }, { opId: opId(), tipo: "aprovar", propostaId: "x", hash: "nao-e-hash" }])
      assert.equal((await api(post("/api/acoes", a, token))).status, 400, JSON.stringify(a));
  });
});

describe("isolamento pela sessão", () => {
  it("a sessão da Bia não vê nem decide o que é da Ana, mesmo com o id certo", async () => {
    const ana = usuario("ana");
    const bia = usuario("bia");
    await cadastrar(ana);
    const { token: daBia } = await cadastrar(bia);
    const { alto, g } = await grantEPedidos(ana);
    const p = corpo<{ pedidos: unknown[]; autorizacoes: unknown[]; atividade: unknown[] }>(await api(get("/api/painel", daBia)));
    assert.deepEqual([p.pedidos.length, p.autorizacoes.length, p.atividade.length], [0, 0, 0]);
    const r = corpo<{ resultado: { codigo: string } }>(await api(post("/api/acoes", { opId: opId(), tipo: "aprovar", propostaId: alto.id, hash: alto.payloadHash }, daBia)));
    assert.equal(r.resultado.codigo, "PROPOSAL_NOT_FOUND");
    const rv = corpo<{ resultado: { codigo: string } }>(await api(post("/api/acoes", { opId: opId(), tipo: "revogar", autorizacaoId: g.id }, daBia)));
    assert.equal(rv.resultado.codigo, "GRANT_NOT_FOUND");
    assert.equal((await motorDe(ana, (m) => m.approvals.get(alto.id)))?.status, "pending");
    // O mesmo opId em pessoas diferentes não colide.
    const mesmo = opId();
    for (const t of [daBia, (await cadastrar(usuario("caio"))).token])
      assert.equal(corpo<{ repetida: boolean }>(await api(post("/api/acoes", { opId: mesmo, tipo: "parar" }, t))).repetida, false);
  });
});

describe("servidor HTTP", () => {
  it("arquivo fora de public/ não existe; o app sai com política de conteúdo estrita", async () => {
    for (const c of ["/../package.json", "/%2e%2e/package.json", "/..%2f..%2fpackage.json", "/src/api.ts"]) assert.equal(await arquivoEstatico(c), null, c);
    const srv = servidorHttp(api).listen(0);
    try {
      const porta = (srv.address() as AddressInfo).port;
      const h = await new Promise<Record<string, unknown>>((ok, falha) => request({ port: porta, path: "/api/painel" }, (r) => (r.resume(), ok(r.headers))).on("error", falha).end());
      assert.match(String(h["content-security-policy"]), /script-src 'self'; style-src 'self'/);
      assert.doesNotMatch(String(h["content-security-policy"]), /unsafe/);
      assert.equal(h["x-content-type-options"], "nosniff");
      assert.equal(h["cache-control"], "no-store");
    } finally {
      srv.close();
    }
  });
});

describe("memória e direitos pelo app (Arts. 10 e 13)", () => {
  const acao = (token: string, a: Record<string, unknown>) => api(post("/api/acoes", { opId: opId(), ...a }, token)).then((r) => corpo<{ resultado: { ok: boolean; codigo?: string; mensagem?: string } }>(r).resultado);
  const painel = (token: string) =>
    api(get("/api/painel", token)).then((r) =>
      corpo<{
        aprendizado: { categorias: { id: string; ligada: boolean }[]; licoes: { id: string; texto: string; categoriaNome: string }[] };
        contestacoes: { seq: number; status: string }[];
        atividade: { seq: number; texto: string; contestavel: boolean }[];
        autorizacoes: unknown[];
        pedidos: unknown[];
      }>(r),
    );
  const memoriaDe = <T>(u: string, fn: (mem: ReturnType<typeof memoriaNaTransacao>) => Promise<T>) =>
    comoUsuario(banco.db, u, (tx) => fn(memoriaNaTransacao(tx, motorNaTransacao(tx, { clock }), clock)));

  it("ligar, ver o que foi aprendido, apagar uma lição, desligar", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    assert.ok((await painel(token)).aprendizado.categorias.every((c) => !c.ligada), "tudo nasce desligado");
    assert.equal((await acao(token, { tipo: "ligar_aprendizado", categoria: "agenda" })).ok, true);
    await memoriaDe(u, (m) => m.lembrar(u, "obedient", "agenda", "academia às 7h"));
    await memoriaDe(u, (m) => m.lembrar(u, "obedient", "agenda", "almoço às 12h"));
    const p = await painel(token);
    assert.deepEqual(p.aprendizado.licoes.map((l) => l.categoriaNome), ["Rotina e agenda", "Rotina e agenda"]);
    assert.match(p.atividade.map((a) => a.texto).join("\n"), /obedient aprendeu algo sobre rotina e agenda/);
    assert.equal((await acao(token, { tipo: "esquecer", licaoId: p.aprendizado.licoes[0]!.id })).ok, true);
    const de_novo = await acao(token, { tipo: "esquecer", licaoId: p.aprendizado.licoes[0]!.id });
    assert.equal(de_novo.mensagem, "Essa lição já tinha sido apagada.");
    assert.equal((await acao(token, { tipo: "desligar_aprendizado", categoria: "agenda" })).ok, true);
    assert.deepEqual((await painel(token)).aprendizado.licoes, []);
  });

  it("categoria sensível só com consentimento específico; categoria inventada é recusada", async () => {
    const { token } = await cadastrar(usuario("ana"));
    assert.equal((await acao(token, { tipo: "ligar_aprendizado", categoria: "health" })).ok, false);
    assert.equal((await acao(token, { tipo: "ligar_aprendizado", categoria: "health", especifico: true })).ok, true);
    assert.equal((await acao(token, { tipo: "ligar_aprendizado", categoria: "astrologia" })).ok, false);
  });

  it("contestar uma ação do agente; só a própria trilha", async () => {
    const ana = usuario("ana");
    const bia = usuario("bia");
    const { token } = await cadastrar(ana);
    const { token: daBia } = await cadastrar(bia);
    await grantEPedidos(ana);
    const p = await painel(token);
    const alvo = p.atividade.find((a) => a.contestavel)!;
    assert.ok(alvo);
    assert.equal(p.atividade.filter((a) => !a.contestavel).length, 0, "nada aqui é ação da própria pessoa");
    assert.equal((await acao(token, { tipo: "contestar", seq: alvo.seq, motivo: "não reconheço este pedido" })).ok, true);
    assert.deepEqual((await painel(token)).contestacoes.map((c) => [c.seq, c.status]), [[alvo.seq, "aberta"]]);
    // A Bia aponta para o mesmo número de entrada: na trilha dela, a entrada não existe (ou é dela).
    const r = await acao(daBia, { tipo: "contestar", seq: 999, motivo: "x" });
    assert.equal(r.mensagem, "Essa entrada não existe na sua trilha.");
  });

  it("baixar meus dados: um arquivo aberto com tudo, a trilha íntegra, nada de outra pessoa", async () => {
    const ana = usuario("ana");
    const bia = usuario("bia");
    const { token } = await cadastrar(ana);
    await cadastrar(bia);
    await grantEPedidos(ana);
    await grantEPedidos(bia);
    await acao(token, { tipo: "ligar_aprendizado", categoria: "trabalho" });
    await memoriaDe(ana, (m) => m.lembrar(ana, "obedient", "trabalho", "fornecedor é a Taberna Ipê"));
    const r = await api(get("/api/meus-dados", token));
    assert.equal(r.status, 200);
    assert.match(r.headers["content-disposition"] ?? "", /^attachment; filename="obedient-ana-\d+-\d{4}-\d{2}-\d{2}\.json"$/);
    const d = corpo<{ formato: string; usuario: string; trilhaIntegra: boolean; trilha: { userId: string }[]; pedidos: unknown[]; aprendizado: { licoes: { texto: string }[] }; consentimentos: unknown[] }>(r);
    assert.equal(d.formato, "obedient-exportacao/1");
    assert.equal(d.trilhaIntegra, true);
    assert.ok(d.trilha.every((e) => e.userId === ana));
    assert.equal(d.pedidos.length, 2);
    assert.deepEqual(d.aprendizado.licoes.map((l) => l.texto), ["fornecedor é a Taberna Ipê"]);
    assert.doesNotMatch(r.body, new RegExp(bia));
    assert.equal((await api(get("/api/meus-dados"))).status, 401);
  });

  it("apagar tudo: um passo, e o painel e a exportação mostram o resultado", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    await grantEPedidos(u);
    await acao(token, { tipo: "ligar_aprendizado", categoria: "preferencias" });
    await memoriaDe(u, (m) => m.lembrar(u, "obedient", "preferencias", "gosta de resumo curto"));
    assert.equal((await acao(token, { tipo: "apagar_tudo" })).ok, true);
    const p = await painel(token);
    assert.deepEqual([p.pedidos.length, p.autorizacoes.length, p.aprendizado.licoes.length], [0, 0, 0]);
    assert.ok(p.aprendizado.categorias.every((c) => !c.ligada));
    assert.match(p.atividade[0]!.texto, /Você apagou o que o OBEDIENT sabia sobre você/);
    const d = corpo<{ trilhaIntegra: boolean; pedidos: { payload: unknown }[] }>(await api(get("/api/meus-dados", token)));
    assert.equal(d.trilhaIntegra, true);
    assert.ok(d.pedidos.every((x) => JSON.stringify(x.payload) === "{}"));
    assert.doesNotMatch(JSON.stringify(d), /resumo curto|Resumo da semana/);
  });
});

describe("limite de taxa", () => {
  it("pedir missão para depois do limite; parar o agente nunca espera; a janela passa e volta", async () => {
    const apiL = criarApi(banco.db, { rpName: "OBEDIENT", rpId: RP_ID, origin: ORIGIN, limites: { missoes: { maximo: 2, janelaMs: H } } }, clock);
    const u = usuario("lia");
    const { token } = await cadastrar(u);
    const pedir = () => apiL(post("/api/acoes", { opId: opId(), tipo: "criar_missao", objetivo: "Resumir a semana" }, token));
    assert.equal((await pedir()).status, 200);
    assert.equal((await pedir()).status, 200);
    const barrado = await pedir();
    assert.equal(barrado.status, 429);
    assert.ok(Number(barrado.headers["retry-after"]) > 0);
    const parar = await apiL(post("/api/acoes", { opId: opId(), tipo: "parar" }, token));
    assert.equal(parar.status, 200, "o que tira poder do agente nunca é limitado");
    assert.equal(corpo<{ resultado: { ok: boolean } }>(parar).resultado.ok, true);
    await apiL(post("/api/acoes", { opId: opId(), tipo: "liberar" }, token));
    clock.advance(H + 1000);
    assert.equal((await pedir()).status, 200, "passada a janela, pede de novo");
  });

  it("entrada e convite: limite global, o mesmo para todos", async () => {
    const apiL = criarApi(banco.db, { rpName: "OBEDIENT", rpId: RP_ID, origin: ORIGIN, limites: { entrada: { maximo: 3, janelaMs: 60_000 } } }, clock);
    for (let i = 0; i < 3; i++) assert.equal((await apiL(post("/api/entrar/opcoes", {}))).status, 200);
    assert.equal((await apiL(post("/api/convite/opcoes", { codigo: "QUALQUER1" }))).status, 429, "convite conta junto com a entrada");
  });
});

describe("missões e identificação pelo app (Arts. 5º, 7º e 9º)", () => {
  const acao = (token: string, a: Record<string, unknown>) => api(post("/api/acoes", { opId: opId(), ...a }, token)).then((r) => corpo<{ resultado: { ok: boolean; codigo?: string; mensagem?: string } }>(r).resultado);
  type M = { id: string; objetivo: string; situacao: string; estado: string; impedimento: string | null; desfecho: { tipo: string; explicacao: string } | null; teto: string };
  const missoesDoPainel = async (token: string) => corpo<{ missoes: M[]; identificacao: string | null; atividade: { texto: string }[] }>(await api(get("/api/painel", token)));
  const processar = (u: string, exec: Parameters<typeof processarMissoes>[2]) => processarMissoes(banco.db, u, exec, {}, clock);

  it("a pessoa pede; o agente diz que não sabe; o painel mostra a explicação", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    assert.equal((await acao(token, { tipo: "criar_missao", objetivo: "Descobrir o horário do dentista" })).ok, true);
    let p = await missoesDoPainel(token);
    assert.deepEqual(p.missoes.map((m) => [m.objetivo, m.situacao]), [["Descobrir o horário do dentista", "Trabalhando nisso"]]);
    await processar(u, async () => ({ tipo: "nao_sei", explicacao: "Não achei na agenda nem nos e-mails.", custoCentavos: 3 }));
    p = await missoesDoPainel(token);
    assert.equal(p.missoes[0]!.situacao, "Não soube responder");
    assert.equal(p.missoes[0]!.desfecho?.explicacao, "Não achei na agenda nem nos e-mails.");
    assert.match(p.atividade.map((a) => a.texto).join("\n"), /disse que não sabe responder/);
  });

  it("critérios de conclusão (M3): inválidos são recusados na entrada; o painel mostra o que o verificador conferiu", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    const ruim = await api(post("/api/acoes", { opId: opId(), tipo: "criar_missao", objetivo: "x", criterios: [{ tipo: "o_agente_disse" }] }, token));
    assert.equal(ruim.status, 400);
    assert.match(JSON.stringify(corpo(ruim)), /critérios inválidos/);
    assert.equal((await acao(token, { tipo: "criar_missao", objetivo: "Mandar o resumo", criterios: [{ tipo: "ferramenta_ok", ferramenta: "gmail/*" }] })).ok, true);
    type V = { verificacao: { resumo: string; itens: { ok: boolean; detalhe: string }[] } | null; estado: string };
    let [m] = corpo<{ missoes: V[] }>(await api(get("/api/painel", token))).missoes;
    assert.equal(m!.verificacao, null, "nada verificado ainda");
    // O executor diz "feito" sem prova: a missão confere (sem passos, não há gmail) e para.
    await processar(u, async () => ({ tipo: "feito", explicacao: "Mandei.", custoCentavos: 1 }));
    [m] = corpo<{ missoes: V[] }>(await api(get("/api/painel", token))).missoes;
    assert.equal(m!.estado, "blocked");
    assert.equal(m!.verificacao?.resumo, "Conferido: 0 de 1 critério(s)");
    assert.deepEqual(m!.verificacao?.itens.map((i) => i.ok), [false]);
  });

  it("plano (M5): pedir com 'planejar', ver o plano, aprovar pelo hash (o errado é recusado) e ver as tarefas", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    const ruim = await api(post("/api/acoes", { opId: opId(), tipo: "criar_missao", objetivo: "x", planejar: "sim" }, token));
    assert.equal(ruim.status, 400);
    assert.equal((await acao(token, { tipo: "criar_missao", objetivo: "Resumir os e-mails", planejar: true })).ok, true);
    const tarefas = [{ chave: "ler", titulo: "Ler os e-mails de hoje", dependeDe: [] }, { chave: "resumir", titulo: "Resumir para você", dependeDe: ["ler"] }];
    await processar(u, async () => ({ tipo: "plano", tarefas, custoCentavos: 1 }));
    type P = { id: string; situacao: string; plano: { hash: string; aprovado: boolean; esperandoVoce: boolean; tarefas: { chave: string; titulo: string; feita: boolean }[] } | null };
    const ver = async () => corpo<{ missoes: P[] }>(await api(get("/api/painel", token))).missoes[0]!;
    let m = await ver();
    assert.equal(m.situacao, "Esperando você aprovar o plano");
    assert.deepEqual([m.plano?.esperandoVoce, m.plano?.aprovado, m.plano?.tarefas.map((t) => t.titulo)], [true, false, ["Ler os e-mails de hoje", "Resumir para você"]]);
    const errado = await acao(token, { tipo: "aprovar_plano", missaoId: m.id, hash: "f".repeat(64) });
    assert.deepEqual([errado.ok, errado.mensagem], [false, "O plano mudou desde que você o viu. Confira de novo."]);
    assert.equal((await acao(token, { tipo: "aprovar_plano", missaoId: m.id, hash: m.plano!.hash })).ok, true);
    m = await ver();
    assert.deepEqual([m.plano?.esperandoVoce, m.plano?.aprovado], [false, true]);
    const outra = await acao(token, { tipo: "recusar_plano", missaoId: m.id });
    assert.deepEqual([outra.ok, outra.mensagem], [false, "Esse plano não está mais esperando você."]);
  });

  it("mandato (M4): forma inválida é recusada na entrada, prazo no passado vira recusa da missão, e o painel mostra mandato e gasto do mês", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    for (const mandato of [{ ferramentas: ["*"] }, { ferramentas: "gmail/*" }, { prazoFinalEm: "amanhã" }, { outra: 1 }]) {
      const ruim = await api(post("/api/acoes", { opId: opId(), tipo: "criar_missao", objetivo: "x", mandato }, token));
      assert.equal(ruim.status, 400, JSON.stringify(mandato));
      assert.match(JSON.stringify(corpo(ruim)), /mandato inválido/);
    }
    const passado = await acao(token, { tipo: "criar_missao", objetivo: "x", mandato: { prazoFinalEm: "2020-01-01T00:00:00Z" } });
    assert.equal(passado.ok, false);
    const prazo = new Date(clock.now().getTime() + 2 * 24 * 3_600_000).toISOString();
    assert.equal((await acao(token, { tipo: "criar_missao", objetivo: "Ver a agenda", mandato: { ferramentas: ["google_agenda/*"], prazoFinalEm: prazo } })).ok, true);
    type V = { ferramentas: string[] | null; prazoFinalEm: string | null };
    const p = corpo<{ missoes: V[]; gastoDoMes: { centavos: number; tetoCentavos: number; aviso: boolean; esgotado: boolean; teto: string } }>(await api(get("/api/painel", token)));
    assert.deepEqual([p.missoes[0]!.ferramentas, p.missoes[0]!.prazoFinalEm], [["google_agenda/*"], prazo]);
    assert.deepEqual([p.gastoDoMes.centavos, p.gastoDoMes.tetoCentavos, p.gastoDoMes.aviso, p.gastoDoMes.esgotado], [0, 30_000, false, false]);
    assert.match(p.gastoDoMes.teto, /300,00/);
  });

  it("falhou até o teto: impedimento explicado; a pessoa manda tentar de novo ou cancela", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    await acao(token, { tipo: "criar_missao", objetivo: "Confirmar a reserva", tetoCentavos: 100 });
    const falha = async () => ({ tipo: "falha_temporaria" as const, erro: "o site do restaurante não abriu", custoCentavos: 10 });
    for (let i = 0; i < 3; i++) {
      await processar(u, falha);
      clock.advance(10 * 60_000);
    }
    let [m] = (await missoesDoPainel(token)).missoes;
    assert.equal(m!.situacao, "Parou e precisa de você");
    assert.match(m!.impedimento!, /Tentou 3 vez\(es\).*o site do restaurante não abriu/);
    assert.equal((await acao(token, { tipo: "tentar_de_novo", missaoId: m!.id })).ok, true);
    [m] = (await missoesDoPainel(token)).missoes;
    assert.equal(m!.situacao, "Vai tentar de novo em breve");
    assert.equal((await acao(token, { tipo: "cancelar_missao", missaoId: m!.id })).ok, true);
    const outra = await acao(token, { tipo: "cancelar_missao", missaoId: m!.id });
    assert.equal(outra.mensagem, "Essa missão já tinha terminado.");
  });

  it("parar pelo app cancela as missões no mesmo commit", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    await acao(token, { tipo: "criar_missao", objetivo: "x" });
    await acao(token, { tipo: "parar" });
    assert.equal((await missoesDoPainel(token)).missoes[0]!.situacao, "Cancelada");
    let chamou = false;
    await processar(u, async () => ((chamou = true), { tipo: "feito", explicacao: "x", custoCentavos: 1 }));
    assert.equal(chamou, false);
  });

  it("cancelada durante a tentativa: o resultado que chega depois não vale", async () => {
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    await acao(token, { tipo: "criar_missao", objetivo: "Mandar o resumo" });
    const [m] = (await missoesDoPainel(token)).missoes;
    await processar(u, async () => {
      // Enquanto o agente trabalha (fora do banco), a pessoa cancela pelo app.
      await acao(token, { tipo: "cancelar_missao", missaoId: m!.id });
      return { tipo: "feito", explicacao: "enviado", custoCentavos: 2 };
    });
    const [depois] = (await missoesDoPainel(token)).missoes;
    assert.deepEqual([depois!.situacao, depois!.desfecho], ["Cancelada", null]);
  });

  it("identificação: a pessoa configura; texto curto demais é recusado", async () => {
    const { token } = await cadastrar(usuario("ana"));
    assert.equal((await missoesDoPainel(token)).identificacao, null);
    assert.equal((await acao(token, { tipo: "identificacao", texto: "ok" })).ok, false);
    assert.equal((await acao(token, { tipo: "identificacao", texto: "Enviada pelo assistente da Ana" })).ok, true);
    assert.equal((await missoesDoPainel(token)).identificacao, "Enviada pelo assistente da Ana");
  });

  it("uma pessoa não cancela a missão de outra", async () => {
    const ana = usuario("ana");
    const bia = usuario("bia");
    const { token } = await cadastrar(ana);
    const { token: daBia } = await cadastrar(bia);
    await acao(token, { tipo: "criar_missao", objetivo: "segredo da Ana" });
    const [m] = (await missoesDoPainel(token)).missoes;
    assert.equal((await acao(daBia, { tipo: "cancelar_missao", missaoId: m!.id })).mensagem, "Essa missão não existe mais.");
    assert.equal((await missoesDoPainel(daBia)).missoes.length, 0);
    assert.equal((await missoesDoPainel(token)).missoes[0]!.situacao, "Trabalhando nisso");
  });
});

describe("conexões com o Google pelo app (Fase 7)", () => {
  const SEGREDO = "segredo-google-de-teste";
  const google = new GoogleFalso(SEGREDO);
  const cofre = new Cofre(lerChaves(`k1:${Cofre.novaChave()}`));
  const apiG = () => criarApi(banco.db, { rpName: "OBEDIENT", rpId: RP_ID, origin: ORIGIN, google: { cofre, cliente: { clientId: "id", clientSecret: SEGREDO, redirectUri: `${ORIGIN}/api/conexoes/retorno` }, fetch: google.fetch as typeof fetch } }, clock);
  const acaoG = (a: ReturnType<typeof apiG>, token: string, x: Record<string, unknown>) => a(post("/api/acoes", { opId: opId(), ...x }, token)).then((r) => corpo<{ resultado: { ok: boolean; mensagem?: string } }>(r).resultado);
  const conexoesDo = async (a: ReturnType<typeof apiG>, token: string) => corpo<{ conexoes: { id: string; conectada: boolean; disponivel: boolean; ferramentas: { risco: string }[] }[] }>(await a(get("/api/painel", token))).conexoes;

  /** O caminho do navegador: Conectar → Google → retorno com o cookie Lax do nonce. */
  async function conectarPeloApp(a: ReturnType<typeof apiG>, token: string, integracao: string, opts: { semCookie?: boolean } = {}) {
    const ini = await a(post("/api/conexoes/iniciar", { integracao }, token));
    assert.equal(ini.status, 200, ini.body);
    const cookie = ini.headers["set-cookie"]!;
    assert.match(cookie, /^__Host-obedient-oauth=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=600$/);
    const { state, code } = google.autorizar(corpo<{ url: string }>(ini).url);
    const nonce = cookie.split(";")[0]!.split("=")[1]!;
    return a({ method: "GET", path: `/api/conexoes/retorno?state=${state}&code=${code}`, headers: opts.semCookie ? {} : { cookie: `__Host-obedient-oauth=${nonce}` }, body: "" });
  }

  it("conectar: o retorno do Google cria a conexão e volta ao app; o painel mostra, sem credencial", async () => {
    const a = apiG();
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    const r = await conectarPeloApp(a, token, "google_agenda");
    assert.equal(r.status, 303);
    assert.equal(r.headers.location, "/?conexao=ok&integracao=google_agenda");
    assert.match(r.headers["set-cookie"] ?? "", /Max-Age=0/);
    const c = await conexoesDo(a, token);
    assert.deepEqual(c.map((x) => [x.id, x.conectada]), [["google_agenda", true], ["google_gmail", false], ["google_drive", false]]);
    assert.equal(c.find((x) => x.id === "google_agenda")!.ferramentas.at(-1)!.risco, "crítico", "apagar compromisso conta como crítico");
    const painel = (await a(get("/api/painel", token))).body + (await a(get("/api/meus-dados", token))).body;
    assert.doesNotMatch(painel, /refresh-|acesso-|cifra/);
  });

  it("retorno sem o cookie do navegador que começou não conecta nada", async () => {
    const a = apiG();
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    const r = await conectarPeloApp(a, token, "google_gmail", { semCookie: true });
    assert.equal(r.status, 303);
    assert.match(r.headers.location ?? "", /^\/\?conexao=erro&motivo=/);
    assert.ok((await conexoesDo(a, token)).every((x) => !x.conectada));
  });

  it("a pessoa recusou no Google: volta ao app explicando", async () => {
    const r = await apiG()({ method: "GET", path: "/api/conexoes/retorno?error=access_denied&state=x", headers: {}, body: "" });
    assert.equal(r.headers.location, `/?${new URLSearchParams({ conexao: "erro", motivo: "você não autorizou no Google" })}`);
  });

  it("desconectar e parar tiram a conexão e revogam no Google", async () => {
    const a = apiG();
    const u = usuario("ana");
    const { token } = await cadastrar(u);
    await conectarPeloApp(a, token, "google_agenda");
    await conectarPeloApp(a, token, "google_drive");
    const autorizacoes = async () => corpo<{ autorizacoes: { escopo: string; finalidade: string }[] }>(await a(get("/api/painel", token))).autorizacoes;
    assert.deepEqual((await autorizacoes()).map((x) => x.escopo).sort(), ["as ações de Google Agenda que essa conexão permite", "as ações de Google Drive que essa conexão permite"]);
    const antes = google.revogados.length;
    assert.equal((await acaoG(a, token, { tipo: "desconectar", integracao: "google_drive" })).ok, true);
    assert.deepEqual((await autorizacoes()).map((x) => x.escopo), ["as ações de Google Agenda que essa conexão permite"], "desconectar tira a autorização");
    assert.equal((await acaoG(a, token, { tipo: "desconectar", integracao: "google_drive" })).mensagem, "Essa conexão já tinha sido desfeita.");
    await acaoG(a, token, { tipo: "parar" });
    assert.ok((await conexoesDo(a, token)).every((x) => !x.conectada), "parar tira todas");
    assert.deepEqual(await autorizacoes(), [], "e as autorizações delas");
    await new Promise((ok) => setTimeout(ok, 50)); // a revogação roda depois do commit
    assert.equal(google.revogados.length - antes, 2);
  });

  it("servidor sem integração configurada: o painel mostra, mas não conecta", async () => {
    const { token } = await cadastrar(usuario("ana"));
    const c = corpo<{ conexoes: { disponivel: boolean }[] }>(await api(get("/api/painel", token))).conexoes;
    assert.ok(c.every((x) => !x.disponivel));
    assert.equal((await api(post("/api/conexoes/iniciar", { integracao: "google_agenda" }, token))).status, 400);
  });
});

describe("identidade digital privada", () => {
  it("exige sessão, origem e consentimento; persiste, exporta, isola e exclui", async () => {
    const rota = "/api/identidade-digital";
    const { token: ana } = await cadastrar(usuario("avatar-ana"));
    const { token: bia } = await cadastrar(usuario("avatar-bia"));
    const ler = (token: string) => api(get(rota, token));
    const perfilAna = await ler(ana);
    const vinculo = (r: { body: string }) => corpo<{ vinculo: string }>(r).vinculo;
    const extra = { "x-obedient-identidade": vinculo(perfilAna) };
    const alterar = (m: unknown) => api(post(rota, m, ana, extra));
    const avatarRgb = Buffer.alloc(96 * 96 * 3, 157).toString("base64");
    const salvar = { acao: "salvar", modo: "digital_self", nome: "Avatar da Ana" };
    assert.equal((await api(get(rota))).status, 401);
    assert.equal(perfilAna.headers["cache-control"], "no-store");
    assert.equal(corpo(perfilAna).modo, "original");
    assert.equal((await api(post(rota, salvar, ana, { ...extra, origin: "https://fora.test" }))).status, 403);
    assert.equal((await api(post(rota, salvar, bia, extra))).status, 409);
    assert.equal((await alterar({ ...salvar, userId: "outra" })).status, 400);
    assert.equal((await alterar({ ...salvar, avatarRgb })).status, 400);
    assert.equal((await alterar({ ...salvar, avatarRgb: "<svg/>", consentimentoFoto: true })).status, 400);
    assert.equal((await alterar({ ...salvar, nome: "Ana\u202e" })).status, 400);
    const feita = await alterar({ ...salvar, avatarRgb, consentimentoFoto: true });
    assert.equal(feita.status, 200, feita.body.slice(0, 200));
    assert.equal(corpo(feita).avatarRgb, avatarRgb);
    assert.equal(corpo(feita).consentimentoFotoEm, clock.now().toISOString());
    assert.equal(corpo(await ler(ana)).nome, salvar.nome);
    assert.equal(corpo(await ler(bia)).avatarRgb, null);
    assert.equal(corpo(await ler(bia)).nome, null);
    assert.equal((await api(get("/api/painel", ana))).body.includes(avatarRgb), false);
    const exportada = corpo<{ identidadeDigital: { avatarRgb: string }; trilha: unknown }>(await api(get("/api/meus-dados", ana)));
    assert.equal(exportada.identidadeDigital.avatarRgb, avatarRgb);
    assert.doesNotMatch(JSON.stringify(exportada.trilha), /Avatar da Ana/);
    assert.equal(corpo(await alterar({ acao: "salvar", modo: "original", nome: "Ana atualizada" })).avatarRgb, avatarRgb);
    assert.equal(corpo(await alterar({ acao: "remover_foto" })).consentimentoFotoEm, null);
    assert.equal(corpo(await ler(ana)).nome, "Ana atualizada");
    assert.equal(corpo(await alterar({ acao: "excluir" })).nome, null);
    assert.equal((await alterar(salvar)).status, 200);
    assert.equal(corpo<{ resultado: { ok: boolean } }>(await api(post("/api/acoes", { tipo: "apagar_tudo", opId: opId() }, ana))).resultado.ok, true);
    assert.equal(corpo(await ler(ana)).nome, null);
  });

  it("RLS impede o perfil de outra pessoa mesmo sem filtro de usuário na consulta", async () => {
    const dona = usuario("dona");
    const outro = usuario("outro");
    await comoUsuario(banco.db, dona, tx => tx.query("insert into obedient.digital_identities (user_id, mode, name) values ($1,'digital_self','Privado')", [dona]));
    assert.deepEqual((await comoUsuario(banco.db, outro, tx => tx.query("delete from obedient.digital_identities returning name"))).rows, []);
    assert.deepEqual((await comoUsuario(banco.db, outro, tx => tx.query("select name from obedient.digital_identities"))).rows, []);
    await assert.rejects(comoUsuario(banco.db, outro, tx => tx.query("insert into obedient.digital_identities (user_id, mode, name) values ($1,'original','Troca')", [dona])), /row.level security/i);
  });
});

describe("piloto da voz digital", () => {
  it("só o titular configura a voz e o provedor recebe uma frase fixa, com limite", async () => {
    const titular = usuario("voz-titular");
    const { token } = await cadastrar(titular);
    const { token: outro } = await cadastrar(usuario("voz-outro"));
    let chamadas = 0;
    const vozId = "VozFicticia0001";
    const comVoz = criarApi(banco.db, { rpName: "OBEDIENT", rpId: RP_ID, origin: ORIGIN,
      vozDigital: { titular, voiceId: vozId, nome: "Voz de teste", apiKey: "chave-ficticia", fetch: async (url, opts) => {
        chamadas++;
        assert.equal(String(url), `https://api.elevenlabs.io/v1/text-to-speech/${vozId}?output_format=mp3_44100_128`);
        assert.equal(opts?.redirect, "error");
        assert.match(String(opts?.body), /prévia da minha voz/);
        assert.doesNotMatch(String(opts?.body), /Nome do Titular|chave-ficticia/);
        return new Response(new Uint8Array([73, 68, 51]), { headers: { "content-type": "audio/mpeg" } });
      } } }, clock);
    const rota = "/api/voz-digital";
    const { vinculo } = corpo<{ vinculo: string }>(await comVoz(get(rota, token)));
    const h = { "x-obedient-voz": vinculo };
    assert.equal((await api(get(rota, token))).status, 404);
    assert.equal((await comVoz(get(rota, outro))).status, 404);
    assert.equal((await comVoz(post(rota, { acao: "ativar" }, token, h))).status, 409);
    const identidade = "/api/identidade-digital";
    const id = corpo<{ vinculo: string }>(await api(get(identidade, token))).vinculo;
    const salvar = (modo: string) => api(post(identidade, { acao: "salvar", modo, nome: "Nome do Titular" }, token, { "x-obedient-identidade": id }));
    assert.equal((await salvar("digital_self")).status, 200);
    assert.equal((await comVoz(post(rota + "/previa", { acao: "ouvir_previa", texto: "não pode" }, token, h))).status, 400);
    assert.equal(chamadas, 0);
    const preview = () => comVoz(post(rota + "/previa", { acao: "ouvir_previa" }, token, h));
    assert.equal(corpo(await preview()).mp3, "SUQz");
    assert.equal((await preview()).status, 200);
    assert.equal((await preview()).status, 200);
    assert.equal((await preview()).status, 429);
    assert.equal(chamadas, 3);
    assert.equal(corpo(await comVoz(post(rota, { acao: "ativar" }, token, h))).ativa, true);
    assert.equal(corpo(await comVoz(get(rota, token))).ativa, true);
    assert.equal((await salvar("original")).status, 200);
    assert.equal((await salvar("digital_self")).status, 200);
    assert.equal(corpo(await comVoz(get(rota, token))).ativa, false);
  });
});

it("painel oferece WhatsApp só ao titular com permissões, sem expor contatos", async () => {
  const u = usuario("whats-painel");
  const { token } = await cadastrar(u);
  const { token: outro } = await cadastrar(usuario("whats-outra"));
  const app = criarApi(banco.db, { rpName: "OBEDIENT", rpId: RP_ID, origin: ORIGIN,
    whatsappPiloto: { titular: u, remetente: "linha-ficticia", destinos: [{ id: "teste", nome: "Contato oculto", e164: "+15550100000" }],
      gateway: { enviar: async () => assert.fail("painel nunca envia"), recibo: async () => assert.fail("painel nunca consulta gateway") } } }, clock);
  assert.equal(corpo(await app(get("/api/painel", token))).whatsappPiloto, false);
  await motorDe(u, async m => {
    await m.grants.grant({ userId: u, agentId: "obedient", systemId: SISTEMA_WHATSAPP, capability: ENVIAR_WHATSAPP,
      purpose: "Teste", limits: { maxRisk: "HIGH", autonomousUpTo: "LOW", maxAmount: null, amountField: null }, expiresAt: new Date(clock.now().getTime() + H) }, u);
    for (const c of ["contacts", "comunicacoes"]) await m.consent.give(u, FINALIDADE_WHATSAPP, c);
  });
  const p = await app(get("/api/painel", token));
  assert.equal(corpo(p).whatsappPiloto, true);
  assert.doesNotMatch(p.body, /15550100000|Contato oculto/);
  assert.equal(corpo(await api(get("/api/painel", token))).whatsappPiloto, false);
  assert.equal(corpo(await app(get("/api/painel", outro))).whatsappPiloto, false);
});

it("titular ativa e revoga autoridade de WhatsApp pelo app, sem conceder a outras sessões", async () => {
  const titular = usuario("whats-titular");
  const { token } = await cadastrar(titular);
  const { token: outro } = await cadastrar(usuario("whats-sem-permissao"));
  const app = criarApi(banco.db, { rpName: "OBEDIENT", rpId: RP_ID, origin: ORIGIN,
    whatsappPiloto: { titular, remetente: "teste", destinos: [{ id: "teste", nome: "Fixture", e164: "+15550100000" }],
      gateway: { enviar: async () => assert.fail("ativar não envia"), recibo: async () => null } } }, clock);
  const rota = "/api/whatsapp-piloto/autoridade";
  assert.equal((await app(post(rota, { ligar: true }, outro))).status, 404);
  assert.equal((await app(post(rota, { ligar: true }, token, { origin: "https://fora.test" }))).status, 403);
  assert.equal(corpo(await app(get("/api/painel", token))).whatsappPiloto, false);
  assert.equal((await app(post(rota, { ligar: true }, token))).status, 200);
  assert.equal(corpo(await app(get("/api/painel", token))).whatsappPiloto, true);
  assert.equal((await app(post(rota, { ligar: false }, token))).status, 200);
  assert.equal(corpo(await app(get("/api/painel", token))).whatsappPiloto, false);
});

it("voz do recibo usa a entrega persistida, só do titular e sem texto livre", async () => {
  const u = usuario("voz-recibo");
  const otherUser = usuario("voz-recibo-outra");
  const { token } = await cadastrar(u);
  const { token: outro } = await cadastrar(otherUser);
  const voiceId = "VozFicticiaRecibo";
  const falas: string[] = [];
  const app = criarApi(banco.db, { rpName: "OBEDIENT", rpId: RP_ID, origin: ORIGIN,
    whatsappPiloto: { titular: u, remetente: "fonte-teste", destinos: [],
      gateway: { enviar: async () => assert.fail("áudio não envia WhatsApp"), recibo: async () => null } },
    vozDigital: { titular: u, voiceId, nome: "Voz fictícia", apiKey: "token-ficticio", fetch: async (_url, req) => {
      const p = JSON.parse(String(req?.body));
      assert.deepEqual(Object.keys(p).sort(), ["model_id", "text"]);
      assert.doesNotMatch(JSON.stringify(p), /conteúdo sigiloso|voz-recibo|Fundador|wamid|12345/);
      falas.push(p.text);
      return new Response(new Uint8Array([73, 68, 51]), { headers: { "content-type": "audio/mpeg" } });
    } },
  }, clock);
  const criar = (dono: string) => comoUsuario(banco.db, dono, async tx => {
    const m = await missoesNaTransacao(tx, motorNaTransacao(tx, { clock }), clock).criar(dono, "obedient", "Conteúdo sigiloso");
    await tx.query("insert into obedient.whatsapp_pilot_dispatches (user_id, mission_id, approval_id, state) values ($1,$2,'teste','aceito')", [dono, m.id]);
    return m.id;
  });
  const id = await criar(u), privado = await criar(otherUser);
  const voz = "/api/voz-digital";
  const vinculo = corpo<{ vinculo: string }>(await app(get(voz, token))).vinculo;
  const h = { "x-obedient-voz": vinculo };
  const recibo = (dados: unknown, t: string = token, headers: Record<string, string> = h) => app(post(voz + "/recibo", dados, t, headers));
  assert.equal((await recibo({ missaoId: id }, outro)).status, 404);
  assert.equal((await recibo({ missaoId: id }, token, { ...h, origin: "https://fora.test" })).status, 403);
  assert.equal((await recibo({ missaoId: id }, token, { "x-obedient-voz": "stale" })).status, 409);
  assert.equal((await recibo({ missaoId: id })).status, 409);
  await comoUsuario(banco.db, u, tx => tx.query("insert into obedient.digital_identities (user_id, mode, name, voice_ref) values ($1,'digital_self','Fundador fictício',$2)", [u, voiceId]));
  assert.equal((await recibo({ missaoId: privado })).status, 404);
  assert.equal((await recibo({ missaoId: id, estado: "entregue" })).status, 400);
  assert.deepEqual(falas, []);
  const primeiro = await recibo({ missaoId: id });
  assert.equal(primeiro.headers["cache-control"], "no-store");
  assert.equal(corpo(primeiro).mp3, "SUQz");
  await comoUsuario(banco.db, u, tx => tx.query("update obedient.whatsapp_pilot_dispatches set message_key = 'a', webhook_key = 'a', webhook_status = 'enviado' where mission_id = $1", [id]));
  assert.equal((await recibo({ missaoId: id })).status, 200);
  await comoUsuario(banco.db, u, tx => tx.query("update obedient.whatsapp_pilot_dispatches set webhook_status = 'entregue' where mission_id = $1", [id]));
  assert.equal((await recibo({ missaoId: id })).status, 200);
  assert.equal((await recibo({ missaoId: id })).status, 429);
  assert.deepEqual(falas, [
    "A mensagem foi aceita, mas o envio pelo WhatsApp ainda não foi confirmado.",
    "O WhatsApp confirmou o envio. A entrega ainda não foi confirmada.",
    "O WhatsApp confirmou a entrega da mensagem.",
  ]);
  await app(post(voz, { acao: "desativar" }, token, h));
  assert.equal((await recibo({ missaoId: id })).status, 409);
});

it("mostra o alerta Guardian apenas na Atividade do titular autenticado", async () => {
  const titular = usuario("guardian");
  const outra = usuario("outra");
  const t = await cadastrar(titular);
  const o = await cadastrar(outra);
  for (const proposalId of ["um", "dois", "tres"]) {
    await motorDe(titular, m => m.audit.record({ userId: titular, actor: "agent:obedient",
      event: "proposal.execute", outcome: "executed", systemId: SISTEMA_WHATSAPP,
      tool: ENVIAR_WHATSAPP, proposalId }));
  }
  const { observarRajadaWhatsApp } = await import("./guardian-whatsapp.ts");
  assert.equal(await observarRajadaWhatsApp(banco.db, titular, clock), true);
  assert.equal((await api(get("/api/painel"))).status, 401);
  const a = await api(get("/api/painel", t.token));
  const b = await api(get("/api/painel", o.token));
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const atividade = (r: typeof a) => corpo<{ atividade: { texto: string }[] }>(r).atividade
    .filter(i => i.texto.startsWith("Guardian:"));
  assert.equal(atividade(a).length, 1);
  assert.match(atividade(a)[0]!.texto, /nenhum envio foi bloqueado/);
  assert.deepEqual(atividade(b), []);
});
