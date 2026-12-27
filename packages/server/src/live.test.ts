// SPDX-License-Identifier: AGPL-3.0-only
//
// OBEDIENT Live pela API do app, com a OpenAI de mentira (openai-falsa.ts) num servidor local: HTTP e
// WebSocket de verdade, banco de verdade (PGlite aqui, Postgres 17 no job "postgres"). Nenhuma chamada paga.

import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { ManualClock, payloadHash } from "@obedient/core";
import { type Database, PgLive, Sessoes, comoUsuario, motorNaTransacao } from "@obedient/store-postgres";
import { bancoDeTeste, type BancoDeTeste } from "../../store-postgres/src/banco-de-teste.ts";
import { AGENTE } from "@obedient/integrations";
import { COOKIE, criarApi, type Pedido } from "./api.ts";
import { servidorHttp } from "./http.ts";
import { FERRAMENTA_LIVE, LIMITES, type ModoLive, SISTEMA_LIVE, TETO_MENSAL_MICROS, TETO_PILOTO_MICROS, configLiveDoAmbiente, criarLive, problemaDaOferta, tenantDoLive } from "./live.ts";
import { MODELO_LIVE, PRAZO_MS, PRECO_PAUSADO, type Tempos, custoDoUso, custoEstimado, lerUso, pedidoDeSessao, provedorOpenAI } from "./live-controle.ts";
import { CHAVE_FALSA, OpenAIFalsa, SDP_RESPOSTA } from "./openai-falsa.ts";

const ORIGIN = "https://obedient.exemplo.test";
const OFERTA = ["v=0", "s=-", "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=rtpmap:111 opus/48000/2", "a=sendrecv", "m=video 9 UDP/TLS/RTP/SAVPF 102", "a=rtpmap:102 H264/90000", "a=sendonly", "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", ""].join("\r\n");
const RAPIDO: Partial<Tempos> = { anexarMs: 400, fecharMs: 250, desligarMs: 150, vigiaMs: 40, semSinalMs: 5_000, insistirMs: 60_000 };

let banco: BancoDeTeste;
let falsa: OpenAIFalsa;
let clock: ManualClock;
before(async () => {
  banco = await bancoDeTeste();
  clock = new ManualClock(new Date("2026-12-27T18:00:00Z"));
});
after(() => banco.fechar());
const falsas: OpenAIFalsa[] = [];
async function subirFalsa() {
  falsa = await new OpenAIFalsa().subir();
  falsas.push(falsa);
}
const abertos: ReturnType<typeof criarLive>[] = [];
afterEach(async () => {
  for (const f of falsas) f.fecha = true;
  await Promise.all(abertos.splice(0).map((l) => l.encerrarTudo()));
  await Promise.all(falsas.splice(0).map((f) => f.descer()));
});

let n = 0;
interface Opcoes {
  tempos?: Partial<Tempos>;
  orcamento?: number | null;
  organizacao?: string;
  usuario?: string;
  db?: Database;
  chave?: string;
  modo?: ModoLive;
}
type Corpo = Record<string, any>;
async function montar(o: Opcoes = {}) {
  if (!o.usuario) await subirFalsa();
  const usuario = o.usuario ?? `juca-${++n}`;
  const organizacao = o.organizacao ?? "casa-de-ia";
  const modo = o.modo ?? "piloto";
  const eventos: Record<string, unknown>[] = [];
  const db = o.db ?? banco.db;
  const live = criarLive(db, { modo, usuario, organizacao, provedor: provedorOpenAI(o.chave ?? CHAVE_FALSA, falsa.base), tempos: { ...RAPIDO, ...o.tempos } }, { clock }, clock, (e) => eventos.push(e));
  abertos.push(live);
  const api = criarApi(db, { rpName: "OBEDIENT", rpId: "obedient.exemplo.test", origin: ORIGIN, live }, clock);
  if (o.orcamento !== null && (modo === "piloto" || o.orcamento !== undefined)) await comoUsuario(banco.db, usuario, (tx) => new PgLive(tx, usuario).abrirOrcamento(tenantDoLive(organizacao, modo, clock.now()), o.orcamento ?? TETO_PILOTO_MICROS));
  const entrar = async (u = usuario, forte = true) => (await new Sessoes(banco.db, clock).emitir(u, { strongAuth: forte })).token;
  const pedir = async (metodo: string, rota: string, token: string | null, corpo?: unknown, extra: Record<string, string> = {}) => {
    const p: Pedido = {
      method: metodo,
      path: `/api/live/${rota}`,
      headers: { ...(metodo === "POST" ? { origin: ORIGIN, "x-obedient": "1", "content-type": "application/json" } : {}), ...(token ? { cookie: `${COOKIE}=${token}` } : {}), ...extra },
      body: corpo === undefined ? "" : JSON.stringify(corpo),
    };
    const r = await api(p);
    return { status: r.status, j: JSON.parse(r.body) as Corpo, bruto: r.body };
  };
  const token = await entrar();
  const estado = async (t = token) => (await pedir("GET", "estado", t)).j;
  const liberar = async (t = token) => pedir("POST", "liberar", t, { aceito: true, hash: (await estado(t)).hash });
  const iniciar = async (t = token) => {
    const l = await liberar(t);
    assert.equal(l.status, 200, l.bruto);
    return pedir("POST", "iniciar", t, { liberacao: l.j.liberacao, hash: l.j.hash, sdp: OFERTA });
  };
  const chamadas = () => comoUsuario(banco.db, usuario, (tx) => new PgLive(tx, usuario).listar());
  const orcamento = () => comoUsuario(banco.db, usuario, (tx) => new PgLive(tx, usuario).lerOrcamento(tenantDoLive(organizacao, modo, clock.now())));
  const motor = <T>(fn: (m: ReturnType<typeof motorNaTransacao>) => Promise<T>) => comoUsuario(banco.db, usuario, (tx) => fn(motorNaTransacao(tx, { clock })));
  return { usuario, organizacao, live, api, eventos, token, entrar, pedir, estado, liberar, iniciar, chamadas, orcamento, motor };
}
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function ate(cond: () => Promise<boolean> | boolean, ms = 4_000) {
  const fim = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > fim) assert.fail("não aconteceu a tempo");
    await espera(15);
  }
}

describe("Live: uma chamada inteira (OpenAI simulada)", () => {
  it("libera com passkey, inicia, liga a câmera, encerra, e o uso confirmado vira gasto", async () => {
    const t = await montar();
    assert.equal((await t.estado()).impedimento, null);
    const r = await t.iniciar();
    assert.equal(r.status, 200, r.bruto);
    assert.equal(r.j.sdp, SDP_RESPOSTA);
    // O corpo é exatamente o combinado, com a oferta do aparelho.
    assert.deepEqual(falsa.corpos, [pedidoDeSessao(OFERTA)]);
    // Enquanto o custo não é conhecido, o orçamento inteiro está reservado.
    assert.deepEqual(await t.orcamento(), { limiteMicros: 1_000_000, gastoMicros: 0, disponivelMicros: 0 });
    const s = await t.pedir("POST", "sinal", t.token, { chamada: r.j.chamada });
    assert.equal(s.j.ativa, true);
    assert.ok(s.j.restaMs <= 180_000 && s.j.restaMs > 170_000 && s.j.estimadoMicros >= custoEstimado(0));
    assert.equal((await t.pedir("POST", "camera", t.token, { chamada: r.j.chamada, ligar: true })).status, 200);
    assert.equal((await t.pedir("POST", "camera", t.token, { chamada: r.j.chamada, ligar: false })).status, 200);
    const fim = await t.pedir("POST", "encerrar", t.token, { chamada: r.j.chamada });
    assert.equal(fim.j.chamada.estado, "encerrada");
    assert.equal(fim.j.chamada.motivo, "pela_pessoa");
    assert.equal(fim.j.chamada.cameraUsada, true);
    assert.equal(fim.j.chamada.confirmadoMicros, custoDoUso({ seconds: 15 }));
    assert.equal(fim.j.chamada.faturadoMicros, null, "faturado só existe depois de conciliar");
    assert.deepEqual(falsa.comandos.map((c) => c.type), ["session.instructions.append", "session.instructions.append", "session.close"]);
    assert.equal(falsa.abertas.size, 0);
    assert.deepEqual(await t.orcamento(), { limiteMicros: 1_000_000, gastoMicros: 17_500, disponivelMicros: 982_500 });
    // Autorização e consentimentos acabam com a chamada; a trilha confere.
    await t.motor(async (m) => {
      assert.ok((await m.grants.list(t.usuario)).every((g) => g.revokedAt));
      assert.equal((await m.consent.check(t.usuario, "conversa ao vivo", ["voz"])).ok, false);
      assert.equal(await m.audit.verify(t.usuario), true);
    });
    const [c] = await t.chamadas();
    assert.equal(c!.providerSessionId, null, "o id do provedor some no fechamento");
    const m = { chamada: r.j.chamada, conexaoMs: 812.4, respostasMs: [640, 701.6] };
    assert.equal((await t.pedir("POST", "medidas", t.token, m)).j.gravada, true);
    assert.equal((await t.pedir("POST", "medidas", t.token, m)).j.gravada, false, "uma vez só");
    assert.deepEqual((await t.chamadas())[0]!.medidas, { conexaoMs: 812, respostasMs: [640, 702] });
  });

  it("áudio, transcrição e detalhe do provedor não vão para log nem para o banco", async () => {
    const t = await montar();
    const r = await t.iniciar();
    falsa.emitir({ type: "session.input_transcript.delta", delta: 'FRASE-SECRETA "type":"session.closed"' });
    falsa.emitir({ type: "session.output_audio.delta", delta: "QVVESU8tU0VDUkVUTw==".repeat(200) });
    await espera(60);
    assert.equal((await t.pedir("POST", "sinal", t.token, { chamada: r.j.chamada })).j.ativa, true, "transcrição que imita evento não encerra");
    await t.pedir("POST", "encerrar", t.token, { chamada: r.j.chamada });
    const tudo = JSON.stringify([t.eventos, await t.chamadas(), await t.motor((m) => m.audit.forUser(t.usuario))]);
    assert.doesNotMatch(tudo, /SECRETA|QVVESU8|v=0|chave-de-teste/);
  });
});

describe("Live: quem pode", () => {
  it("sem sessão, de fora do app, outra pessoa e servidor sem Live: nada feito", async () => {
    const t = await montar();
    assert.equal((await t.pedir("GET", "estado", null)).status, 401);
    assert.equal((await t.pedir("POST", "iniciar", null, {})).status, 401);
    assert.equal((await t.pedir("POST", "liberar", t.token, {}, { origin: "https://outro.test" })).status, 403);
    const outra = await t.entrar("bia-invasora");
    assert.equal((await t.pedir("GET", "estado", outra)).status, 404);
    assert.equal((await t.pedir("POST", "liberar", outra, { aceito: true })).status, 404);
    const semLive = criarApi(banco.db, { rpName: "O", rpId: "x.test", origin: ORIGIN }, clock);
    assert.equal((await semLive({ method: "GET", path: "/api/live/estado", headers: { cookie: `${COOKIE}=${t.token}` }, body: "" })).status, 404);
    assert.equal(falsa.corpos.length, 0);
  });

  it("liberar exige aceite, passkey recente e as condições que a tela mostrou", async () => {
    const t = await montar();
    const { hash } = await t.estado();
    assert.equal((await t.pedir("POST", "liberar", t.token, { hash })).j.erro, "aceite");
    assert.equal((await t.pedir("POST", "liberar", t.token, { aceito: true, hash: "0".repeat(64) })).j.erro, "termos");
    const fraca = await t.entrar(t.usuario, false);
    assert.equal((await t.pedir("POST", "liberar", fraca, { aceito: true, hash })).j.erro, "passkey");
    assert.equal((await t.motor((m) => m.grants.list(t.usuario))).length, 0);
  });

  it("a liberação serve uma vez só, também com dois pedidos ao mesmo tempo", async () => {
    const t = await montar();
    const l = (await t.liberar()).j;
    const corpo = { liberacao: l.liberacao, hash: l.hash, sdp: OFERTA };
    const rs = await Promise.all([1, 2, 3, 4].map(() => t.pedir("POST", "iniciar", t.token, corpo)));
    assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => r.j)));
    assert.equal(falsa.corpos.length, 1);
    await t.pedir("POST", "encerrar", t.token, { chamada: rs.find((r) => r.status === 200)!.j.chamada });
    assert.equal((await t.pedir("POST", "iniciar", t.token, corpo)).j.erro, "liberacao");
    assert.equal(falsa.corpos.length, 1);
  });

  it("liberação vencida, retirada, trocada por outra ou com hash diferente não inicia", async () => {
    const t = await montar();
    const tentar = (l: Corpo, hash = l.hash) => t.pedir("POST", "iniciar", t.token, { liberacao: l.liberacao, hash, sdp: OFERTA });
    const a = (await t.liberar()).j;
    assert.equal((await tentar(a, "0".repeat(64))).j.erro, "liberacao");
    const b = (await t.liberar()).j;
    assert.equal((await tentar(a)).j.erro, "liberacao", "a antiga não pega carona na nova");
    await t.motor(async (m) => {
      for (const g of await m.grants.list(t.usuario)) if (!g.revokedAt) await m.grants.revoke(g.id, t.usuario);
    });
    assert.equal((await tentar(b)).j.erro, "liberacao");
    const c = (await t.liberar()).j;
    await t.motor((m) => m.consent.revokePurpose(t.usuario, "conversa ao vivo"));
    assert.equal((await tentar(c)).j.erro, "liberacao", "sem consentimento de voz");
    const d = (await t.liberar()).j;
    clock.advance(10 * 60_000);
    assert.equal((await tentar(d)).j.erro, "liberacao");
    assert.equal(falsa.corpos.length, 0);
    assert.equal((await t.orcamento())!.disponivelMicros, TETO_PILOTO_MICROS);
  });

  it("agente parado não libera nem inicia", async () => {
    const t = await montar();
    const l = (await t.liberar()).j;
    await t.motor((m) => m.stop.engage({ kind: "user", userId: t.usuario }, t.usuario, "teste"));
    assert.equal((await t.pedir("POST", "iniciar", t.token, { liberacao: l.liberacao, hash: l.hash, sdp: OFERTA })).j.erro, "parado");
    assert.equal((await t.liberar()).j.erro, "parado");
    assert.equal(falsa.corpos.length, 0);
  });

  it("o agente não consegue liberar nem executar a chamada sozinho", async () => {
    const t = await montar();
    await t.liberar();
    await t.motor(async (m) => {
      const a = await m.authorize({ userId: t.usuario, agentId: AGENTE, systemId: SISTEMA_LIVE, tool: FERRAMENTA_LIVE, risk: "CRITICAL", args: { custo_maximo_micros: TETO_PILOTO_MICROS } });
      assert.equal(a.outcome, "approval_required");
      const caro = await m.authorize({ userId: t.usuario, agentId: AGENTE, systemId: SISTEMA_LIVE, tool: FERRAMENTA_LIVE, risk: "CRITICAL", args: { custo_maximo_micros: TETO_PILOTO_MICROS + 1 } });
      assert.equal(caro.outcome, "denied");
      if (a.outcome === "approval_required") await assert.rejects(m.approve(a.proposal.id, { id: t.usuario, kind: "user", strongAuth: false }, a.proposal.payloadHash), /reautenticação/);
    });
  });

  it("outra pessoa ou outra organização não vê, não encerra e não usa o orçamento", async () => {
    const a = await montar();
    const r = await a.iniciar();
    const b = await montar({ usuario: `vizinha-${n}`, organizacao: "outra-org" });
    assert.equal((await b.pedir("POST", "sinal", b.token, { chamada: r.j.chamada })).j.ativa, false);
    assert.equal((await b.pedir("POST", "encerrar", b.token, { chamada: r.j.chamada })).status, 404);
    assert.equal((await b.pedir("POST", "camera", b.token, { chamada: r.j.chamada, ligar: true })).status, 409);
    assert.deepEqual((await b.estado()).chamadas, []);
    assert.equal((await b.orcamento())!.disponivelMicros, TETO_PILOTO_MICROS);
    assert.equal(falsa.abertas.size, 1, "a chamada da primeira continua");
    // A mesma pessoa não soma tetos abrindo outro orçamento com outra organização.
    await assert.rejects(comoUsuario(banco.db, a.usuario, (tx) => new PgLive(tx, a.usuario).abrirOrcamento(tenantDoLive("segunda"), 1)), /live_um_piloto_por_pessoa/);
    const orgErrada = await montar({ usuario: a.usuario, organizacao: "segunda", orcamento: null });
    await a.pedir("POST", "encerrar", a.token, { chamada: r.j.chamada });
    assert.match((await orgErrada.estado()).impedimento, /orçamento do Live ainda não foi aberto/);
  });
});

describe("Live: dinheiro", () => {
  it("sem orçamento aberto, com teto maior que o do piloto ou com pouco livre: não começa", async () => {
    const sem = await montar({ orcamento: null });
    assert.equal((await sem.liberar()).j.erro, "orcamento");
    const maior = await montar({ usuario: `maior-${n}`, orcamento: TETO_PILOTO_MICROS + 1 });
    assert.equal((await maior.liberar()).j.erro, "orcamento");
    const pouco = await montar({ usuario: `pouco-${n}`, orcamento: 799_999 });
    assert.equal((await pouco.liberar()).j.erro, "orcamento");
    assert.equal(falsa.corpos.length, 0);
  });

  it("oferta fora do combinado (sem H.264, vídeo nos dois sentidos, extra) é recusada antes de gastar", async () => {
    const t = await montar();
    const l = (await t.liberar()).j;
    for (const sdp of [OFERTA.replace("H264", "VP8"), OFERTA.replace("a=sendonly", "a=sendrecv"), `${OFERTA}m=video 9 X 1\r\n`, "x", OFERTA + "a=x".repeat(20_000), 7])
      assert.notEqual((await t.pedir("POST", "iniciar", t.token, { liberacao: l.liberacao, hash: l.hash, sdp })).status, 200);
    assert.equal(falsa.corpos.length, 0);
    assert.equal(problemaDaOferta(OFERTA), null);
    assert.equal((await t.pedir("POST", "iniciar", t.token, { liberacao: l.liberacao, hash: l.hash, sdp: OFERTA })).status, 200, "a liberação não se gastou");
  });

  it("recusa certa do provedor devolve a reserva e não mostra o detalhe dele", async () => {
    const t = await montar();
    falsa.criacao = "recusa";
    const r = await t.iniciar();
    assert.equal(r.status, 502);
    assert.doesNotMatch(r.bruto, /detalhe do provedor/);
    assert.equal((await t.chamadas())[0]!.estado, "recusada");
    assert.equal((await t.orcamento())!.disponivelMicros, TETO_PILOTO_MICROS);
    assert.equal(falsa.corpos.length, 1, "não tenta de novo");
  });

  for (const modo of ["erro", "cai"] as const)
    it(`resposta ambígua na criação (${modo}): reserva presa, sem nova tentativa, até conciliar`, async () => {
      const t = await montar();
      falsa.criacao = modo;
      assert.equal((await t.iniciar()).j.erro, "incerta");
      falsa.criacao = "ok";
      assert.equal((await t.liberar()).j.erro, "conciliar");
      assert.equal(falsa.corpos.length, 1);
      const [c] = await t.chamadas();
      assert.equal(c!.estado, "incerta");
      assert.equal(c!.confirmadoMicros, null);
      assert.equal((await t.orcamento())!.disponivelMicros, 0);
      // O operador digita a fatura: solta a reserva e guarda os três números separados.
      const k = await comoUsuario(banco.db, t.usuario, (tx) => new PgLive(tx, t.usuario).conciliar(c!.id, 105_000, "operador:teste", clock.now()));
      assert.deepEqual([k.estado, k.confirmadoMicros, k.faturadoMicros], ["encerrada", null, 105_000]);
      assert.equal((await t.orcamento())!.gastoMicros, 105_000);
      await assert.rejects(comoUsuario(banco.db, t.usuario, (tx) => new PgLive(tx, t.usuario).conciliar(c!.id, 1, "operador:teste", clock.now())), /já conciliada/);
      assert.equal((await t.iniciar()).status, 200, "conciliada, com saldo: pode outra, com outra liberação");
    });

  it("conciliar uma chamada confirmada só pode aumentar o gasto", async () => {
    const t = await montar();
    const conciliar = (id: string, v: number) => comoUsuario(banco.db, t.usuario, (tx) => new PgLive(tx, t.usuario).conciliar(id, v, "operador:teste", clock.now()));
    const a = (await t.iniciar()).j.chamada;
    await t.pedir("POST", "encerrar", t.token, { chamada: a });
    await conciliar(a, 10_000);
    assert.equal((await t.orcamento())!.gastoMicros, 17_500);
    const b = (await t.iniciar()).j.chamada;
    await t.pedir("POST", "encerrar", t.token, { chamada: b });
    await conciliar(b, 60_000);
    assert.equal((await t.orcamento())!.gastoMicros, 77_500);
  });

  it("uso final ilegível ou canal que não confirma: incerta, nunca zero", async () => {
    const t = await montar();
    const r = await t.iniciar();
    falsa.uso = { seconds: 20, active_seconds: 3, paused_seconds: 3 };
    await t.pedir("POST", "encerrar", t.token, { chamada: r.j.chamada });
    assert.equal((await t.chamadas())[0]!.estado, "incerta");
    const u = await montar();
    const q = await u.iniciar();
    falsa.fecha = false;
    const f = await u.pedir("POST", "encerrar", u.token, { chamada: q.j.chamada });
    assert.equal(f.j.chamada.estado, "incerta");
    assert.ok(falsa.comandos.filter((c) => c.type === "session.close").length >= 2, "insistiu em encerrar");
    assert.equal(falsa.desligamentos, 1);
    assert.equal(falsa.corpos.length, 1);
    assert.equal((await u.orcamento())!.disponivelMicros, 0);
  });

  it("o banco recusa reabrir chamada terminada e segunda chamada aberta, mesmo por fora do serviço", async () => {
    const t = await montar();
    const r = await t.iniciar();
    const naConta = (sql: string) => comoUsuario(banco.db, t.usuario, (tx) => tx.query(sql));
    await assert.rejects(naConta(`insert into obedient.live_sessions (id, user_id, tenant_id, grant_id, proposal_id, modelo, estado, despachada_em, reservado_micros) values ('x${n}', '${t.usuario}', 't', 'g${n}', 'p${n}', 'm', 'despachada', now(), 1)`), /live_uma_em_aberto/);
    await t.pedir("POST", "encerrar", t.token, { chamada: r.j.chamada });
    await assert.rejects(naConta("update obedient.live_sessions set estado = 'ativa', terminada_em = null"), /transição de chamada inválida/);
    await assert.rejects(naConta("update obedient.live_sessions set reservado_micros = 1"), /permission denied/);
    await assert.rejects(naConta("delete from obedient.live_sessions"), /permission denied/);
  });
});

describe("Live: o servidor encerra sozinho", () => {
  const encerraSozinha = async (o: Opcoes, provocar: (t: Awaited<ReturnType<typeof montar>>, chamada: string) => Promise<unknown> | unknown, motivo: string, estado = "encerrada") => {
    const t = await montar(o);
    const r = await t.iniciar();
    assert.equal(r.status, 200, r.bruto);
    await provocar(t, r.j.chamada);
    await ate(async () => !!(await t.chamadas())[0]!.terminadaEm);
    const [c] = await t.chamadas();
    assert.deepEqual([c!.motivo, c!.estado], [motivo, estado]);
    assert.equal((await t.pedir("POST", "sinal", t.token, { chamada: r.j.chamada })).j.ativa, false);
    return t;
  };
  it("no prazo, com o aparelho ainda dando sinal", async () => {
    let i: NodeJS.Timeout | undefined;
    await encerraSozinha({ tempos: { prazoMs: 500 } }, (t, chamada) => void (i = setInterval(() => void t.pedir("POST", "sinal", t.token, { chamada }), 30)), "prazo");
    clearInterval(i);
    assert.equal(falsa.abertas.size, 0);
  });
  it("sem sinal do aparelho", () => encerraSozinha({ tempos: { semSinalMs: 120 } }, () => {}, "sem_sinal_do_aparelho").then(() => {}));
  it("autorização retirada no app", () =>
    encerraSozinha({}, (t) => t.motor(async (m) => { for (const g of await m.grants.list(t.usuario)) if (!g.revokedAt) await m.grants.revoke(g.id, t.usuario); }), "autorizacao_retirada").then(() => {}));
  it("parada de emergência", () => encerraSozinha({}, (t) => t.motor((m) => m.stop.engage({ kind: "user", userId: t.usuario }, t.usuario, "teste")), "autorizacao_retirada").then(() => {}));
  it("saiu do app (sessão encerrada)", async () => {
    const t = await montar();
    await t.iniciar();
    await new Sessoes(banco.db, clock).encerrar(t.token);
    await ate(async () => (await t.chamadas())[0]!.motivo === "autorizacao_retirada");
  });
  it("liberação que vence no meio", () => encerraSozinha({}, () => clock.advance(13 * 60_000), "autorizacao_retirada").then(() => {}));
  it("liberada no começo, iniciada no último minuto: a conversa não é cortada pela validade", async () => {
    const t = await montar();
    const l = (await t.liberar()).j;
    clock.advance(10 * 60_000 - 1_000);
    const r = await t.pedir("POST", "iniciar", t.token, { liberacao: l.liberacao, hash: l.hash, sdp: OFERTA });
    assert.equal(r.status, 200, r.bruto);
    clock.advance(170_000);
    await espera(150);
    assert.equal((await t.pedir("POST", "sinal", t.token, { chamada: r.j.chamada })).j.ativa, true);
  });
  it("canal de controle cai: reconecta só para encerrar, e o uso é confirmado", async () => {
    await encerraSozinha({}, () => falsa.derrubarCanais(), "controle_perdido");
    assert.equal(falsa.anexos, 2);
    assert.equal(falsa.corpos.length, 1);
  });
  it("canal de controle cai e não volta: incerta", async () => {
    await encerraSozinha({}, () => { falsa.controle = false; falsa.derrubarCanais(); }, "controle_perdido", "incerta");
    assert.equal(falsa.desligamentos, 1);
  });
  it("o provedor encerra por conta dele", () => encerraSozinha({}, () => falsa.fechar("live_1", "connection_lost"), "conexao_perdida").then(() => {}));
  it("banco fora do ar durante a chamada: encerra no provedor e grava quando volta", async () => {
    let fora = false;
    const db: Database = { ...banco.db, query: (...a) => banco.db.query(...a), exec: (s) => banco.db.exec(s), transaction: (fn) => (fora ? Promise.reject(new Error("banco fora")) : banco.db.transaction(fn)) };
    const t = await montar({ db });
    await t.iniciar();
    fora = true;
    await ate(() => falsa.abertas.size === 0);
    fora = false;
    await ate(async () => (await t.chamadas())[0]!.estado === "encerrada");
  });
  it("sem controle desde o começo: o aparelho não recebe a resposta de mídia", async () => {
    const t = await montar();
    falsa.controle = false;
    const r = await t.iniciar();
    assert.equal(r.j.erro, "controle");
    assert.doesNotMatch(r.bruto, /v=0/);
    await ate(async () => (await t.chamadas())[0]!.estado === "incerta");
  });
  it("criada sem resposta de mídia: encerra e cobra o confirmado", async () => {
    const t = await montar();
    falsa.criacao = "sem_sdp";
    assert.equal((await t.iniciar()).status, 502);
    await ate(async () => (await t.chamadas())[0]!.estado === "encerrada");
    assert.equal(falsa.abertas.size, 0);
  });
});

describe("Live: reinício do servidor", () => {
  /** Chamada aberta por um processo que caiu: a linha existe, ninguém supervisiona. */
  async function orfa(comId: boolean) {
    const t = await montar();
    const l = (await t.liberar()).j;
    await comoUsuario(banco.db, t.usuario, async (tx) => {
      const m = motorNaTransacao(tx, { clock });
      const p = (await m.approvals.get(l.liberacao))!;
      await m.claimApproved(l.liberacao, l.hash);
      const live = new PgLive(tx, t.usuario);
      await live.despachar({ id: `orfa-${n}-chamada`, tenant: tenantDoLive(t.organizacao), grantId: p.grantId!, proposalId: p.id, modelo: MODELO_LIVE, reservaMicros: TETO_PILOTO_MICROS, em: clock.now() });
      if (comId) await live.identificar(`orfa-${n}-chamada`, "live_1");
    });
    if (comId) falsa.abertas.set("live_1", Date.now());
    return t;
  }
  it("com o id do provedor: encerra lá e cobra o uso confirmado", async () => {
    const t = await orfa(true);
    assert.equal((await t.liberar()).j.erro, "em_andamento", "até recuperar, nada novo começa");
    assert.equal(await t.live.recuperar(), 1);
    assert.equal(falsa.abertas.size, 0);
    const [c] = await t.chamadas();
    assert.deepEqual([c!.estado, c!.motivo, c!.confirmadoMicros], ["encerrada", "servidor_reiniciou", 17_500]);
    assert.equal(falsa.corpos.length, 0);
    assert.equal(await t.live.recuperar(), 0);
  });
  it("sem o id (caiu durante a criação): incerta", async () => {
    const t = await orfa(false);
    assert.equal(await t.live.recuperar(), 1);
    assert.equal((await t.chamadas())[0]!.estado, "incerta");
    assert.equal(await t.live.recuperar(), 0, "sem o id não há o que encerrar: espera a fatura");
  });
  it("desligar o servidor encerra a chamada antes de sair", async () => {
    const t = await montar();
    await t.iniciar();
    await t.live.encerrarTudo();
    assert.deepEqual([(await t.chamadas())[0]!.estado, (await t.chamadas())[0]!.motivo], ["encerrada", "servidor_parou"]);
  });
});

describe("Live: orçamento do mês (produção)", () => {
  it("abre sozinho com US$ 5, gasta, e renova na virada do mês pelo fuso de Brasília", async () => {
    const t = await montar({ modo: "mensal" });
    const e = await t.estado();
    assert.deepEqual([e.impedimento, e.orcamento.disponivelMicros, e.termos.orcamento, e.termos.custo_maximo_micros, e.termos.custo_por_chamada_micros], [null, TETO_MENSAL_MICROS, "mensal", 5_000_000, 210_000]);
    const r = await t.iniciar();
    assert.equal(r.status, 200, r.bruto);
    await t.pedir("POST", "encerrar", t.token, { chamada: r.j.chamada });
    assert.equal((await t.orcamento())!.disponivelMicros, 4_982_500);
    assert.equal((await t.estado()).orcamento.disponivelMicros, 4_982_500, "ler de novo não enche");
    assert.equal(tenantDoLive("x", "mensal", new Date("2027-01-01T02:59:00Z")), "live:x:2026-12");
    assert.equal(tenantDoLive("x", "mensal", new Date("2027-01-01T03:00:00Z")), "live:x:2027-01");
  });

  it("sem dinheiro para uma chamada inteira não começa; no mês seguinte, começa", async () => {
    const t = await montar({ modo: "mensal" });
    await t.estado();
    await comoUsuario(banco.db, t.usuario, (tx) => tx.query("update obedient.economy_budgets set spent_micros = 4500001 where user_id = $1", [t.usuario]));
    assert.match((await t.liberar()).j.mensagem, /renova no dia 1º/);
    assert.equal(falsa.corpos.length, 0);
    const antes = clock.now();
    clock.advance(new Date("2027-01-05T12:00:00Z").getTime() - antes.getTime());
    try {
      const token = await t.entrar();
      assert.equal((await t.estado(token)).orcamento.disponivelMicros, TETO_MENSAL_MICROS);
      assert.equal((await t.liberar(token)).status, 200);
    } finally {
      clock.advance(antes.getTime() - clock.now().getTime());
    }
  });

  it("um orçamento por mês e por pessoa: outra organização não soma, e o teto gravado maior bloqueia", async () => {
    const t = await montar({ modo: "mensal" });
    await Promise.all([t.estado(), t.estado(), t.estado()]);
    const outra = await montar({ modo: "mensal", usuario: t.usuario, organizacao: "segunda" });
    assert.match((await outra.estado()).impedimento, /ainda não foi aberto/);
    const maior = await montar({ modo: "mensal", usuario: `rica-${n}`, orcamento: TETO_MENSAL_MICROS + 1 });
    assert.match((await maior.estado()).impedimento, /passa do teto/);
  });

  it("o orçamento do piloto e o do mês não se misturam", async () => {
    const p = await montar();
    const m = await montar({ usuario: p.usuario, modo: "mensal" });
    assert.equal((await m.estado()).orcamento.limiteMicros, TETO_MENSAL_MICROS);
    assert.equal((await p.estado()).orcamento.limiteMicros, TETO_PILOTO_MICROS);
  });
});

describe("Live: insistir no encerramento", () => {
  it("o provedor não confirma: fica incerta, o servidor insiste, e quando ele confirma a reserva vira gasto", async () => {
    const t = await montar({ tempos: { insistirMs: 60 } });
    const r = await t.iniciar();
    falsa.fecha = false;
    const fim = await t.pedir("POST", "encerrar", t.token, { chamada: r.j.chamada });
    assert.equal(fim.j.chamada.estado, "incerta");
    assert.equal((await t.orcamento())!.disponivelMicros, 0, "a reserva inteira fica presa");
    assert.match((await t.liberar()).j.mensagem, /continua mandando encerrar/);
    await ate(() => falsa.desligamentos >= 2);
    assert.equal(falsa.abertas.size, 1);
    falsa.fecha = true;
    await ate(async () => (await t.chamadas())[0]!.estado === "encerrada");
    const [c] = await t.chamadas();
    assert.deepEqual([c!.motivo, c!.confirmadoMicros, c!.faturadoMicros, c!.providerSessionId], ["pela_pessoa", 17_500, null, null]);
    assert.equal((await t.orcamento())!.disponivelMicros, 982_500);
    assert.equal(falsa.corpos.length, 1, "insistir nunca cria sessão");
    assert.equal((await t.estado()).impedimento, null);
    await ate(() => t.eventos.some((e) => e.evento === "live.confirmada_depois"));
    await t.motor(async (m) => assert.equal(await m.audit.verify(t.usuario), true));
  });

  it("outro processo retoma a insistência na subida", async () => {
    const t = await montar();
    const r = await t.iniciar();
    falsa.fecha = false;
    await t.pedir("POST", "encerrar", t.token, { chamada: r.j.chamada });
    await t.live.encerrarTudo();
    falsa.fecha = true;
    const base = falsa.base;
    const novo = criarLive(banco.db, { modo: "piloto", usuario: t.usuario, organizacao: t.organizacao, provedor: provedorOpenAI(CHAVE_FALSA, base), tempos: { ...RAPIDO, insistirMs: 40 } }, { clock }, clock, () => {});
    abertos.push(novo);
    assert.equal(await novo.recuperar(), 0);
    await ate(async () => (await t.chamadas())[0]!.estado === "encerrada");
  });

  it("para quando o prazo máximo do provedor passa, e aí só a fatura resolve", async () => {
    const t = await montar({ tempos: { insistirMs: 60 } });
    const r = await t.iniciar();
    falsa.controle = false;
    falsa.derrubarCanais();
    await ate(async () => (await t.chamadas())[0]!.estado === "incerta");
    // O provedor de mentira diz a validade pelo relógio de verdade.
    clock.advance(Math.max(0, Date.now() - clock.now().getTime()) + 3 * 60 * 60_000);
    await ate(() => t.eventos.some((e) => e.evento === "live.insistencia_esgotada"));
    const token = await t.entrar();
    assert.match((await t.liberar(token)).j.mensagem, /fatura/);
    await comoUsuario(banco.db, t.usuario, (tx) => new PgLive(tx, t.usuario).conciliar(r.j.chamada, 30_000, "operador:teste", clock.now()));
    assert.equal((await t.estado(token)).impedimento, null);
  });
});

describe("Live: contas, configuração e tela", () => {
  it("custo: sempre para cima, com o mínimo de 15 s e preço de vídeo", () => {
    assert.equal(custoEstimado(0), 17_500);
    assert.equal(custoEstimado(90_000), 105_000);
    assert.equal(custoDoUso({ seconds: 90 }), 105_000);
    assert.equal(custoEstimado(PRAZO_MS), 210_000, "3 minutos: US$ 0,21");
    // O que tem de estar livre cobre a chamada inteira, o fechamento e a queda para espera, e ainda espera.
    for (const l of Object.values(LIMITES)) assert.ok(l.livreMinimoMicros > custoEstimado(PRAZO_MS + 10_000 + 60_000) + 10 * PRECO_PAUSADO - 10_000);
    assert.equal(custoDoUso({ seconds: 90, active_seconds: 60, paused_seconds: 30 }), 80_000);
    assert.equal(custoDoUso({ seconds: 1 }), 1_167);
    assert.deepEqual(lerUso({ seconds: 12 }), { seconds: 12 });
    assert.deepEqual(lerUso({ seconds: 12, active_seconds: 7, paused_seconds: 4, video_seconds: 3 }), { seconds: 12, active_seconds: 7, paused_seconds: 4 });
    for (const u of [null, {}, { seconds: -1 }, { seconds: "9" }, { seconds: Number.NaN }, { seconds: 9, active_seconds: 9 }, { seconds: 9, active_seconds: 5, paused_seconds: 1 }]) assert.equal(lerUso(u), null);
  });

  it("o pedido ao provedor não tem ferramenta, outro modelo nem armazenamento, e o aparelho só pode encerrar", () => {
    const p = pedidoDeSessao(OFERTA);
    assert.equal(p.session.model, "gpt-live-1.2");
    assert.equal(p.session.store, false);
    assert.deepEqual(p.session.delegation, { type: "client" });
    assert.deepEqual(p.session.client.data_channel.allowed_client_events, ["session.close"]);
    assert.doesNotMatch(JSON.stringify(p), /"tools"|"responses"|"triggers"/);
  });

  it("configuração: desligado por padrão, completa ou nada, e homologação é sempre o piloto de US$ 1", () => {
    const certo = { OBEDIENT_LIVE: "ligado", OBEDIENT_AMBIENTE: "homologacao", OBEDIENT_LIVE_USUARIO: "Juca", OBEDIENT_LIVE_ORGANIZACAO: "casa-de-ia", OBEDIENT_LIVE_OPENAI_KEY: "k" };
    assert.equal(configLiveDoAmbiente({}), null);
    assert.equal(configLiveDoAmbiente({ ...certo, OBEDIENT_LIVE: "1" }), null);
    assert.equal(configLiveDoAmbiente(certo)!.usuario, "Juca");
    assert.equal(configLiveDoAmbiente({ ...certo, RAILWAY_ENVIRONMENT_NAME: "homologacao" })!.modo, "piloto");
    const { OBEDIENT_AMBIENTE: _, ...producao } = { ...certo, RAILWAY_ENVIRONMENT_NAME: "production" };
    assert.equal(configLiveDoAmbiente(producao)!.modo, "mensal");
    assert.equal(configLiveDoAmbiente({ ...producao, OBEDIENT_LIVE: undefined }), null, "na produção, só liga se alguém ligar");
    // Sinais trocados, ou um lugar que não é nem um nem outro: não liga.
    assert.throws(() => configLiveDoAmbiente({ ...certo, RAILWAY_ENVIRONMENT_NAME: "production" }), /só liga/);
    assert.throws(() => configLiveDoAmbiente({ ...certo, OBEDIENT_AMBIENTE: "producao" }), /só liga/);
    assert.throws(() => configLiveDoAmbiente({ ...producao, RAILWAY_ENVIRONMENT_NAME: undefined }), /só liga/);
    for (const k of ["OBEDIENT_LIVE_USUARIO", "OBEDIENT_LIVE_ORGANIZACAO", "OBEDIENT_LIVE_OPENAI_KEY"]) assert.throws(() => configLiveDoAmbiente({ ...certo, [k]: " " }), /exige/);
    assert.throws(() => configLiveDoAmbiente({ ...certo, OBEDIENT_LIVE_ORGANIZACAO: "Casa de IA" }), /ORGANIZACAO/);
  });

  it("a tela só existe com o Live ligado, e só ela pode pedir câmera e microfone", async () => {
    for (const live of [false, true]) {
      const srv = servidorHttp(async () => ({ status: 404, headers: {}, body: "" }), undefined, undefined, { live });
      await new Promise<void>((k) => srv.listen(0, "127.0.0.1", k));
      const porta = (srv.address() as AddressInfo).port;
      const pegar = (path: string) => new Promise<{ status: number; h: Record<string, unknown> }>((k, e) => request({ port: porta, path }, (r) => (r.resume(), k({ status: r.statusCode!, h: r.headers }))).on("error", e).end());
      const pagina = await pegar("/live.html");
      assert.equal(pagina.status, live ? 200 : 404);
      assert.match(String(pagina.h["permissions-policy"]), live ? /camera=\(self\), microphone=\(self\)/ : /camera=\(\), microphone=\(\)/);
      assert.match(String((await pegar("/")).h["permissions-policy"]), /camera=\(\), microphone=\(\)/);
      assert.equal((await pegar("/live.js")).status, live ? 200 : 404);
      srv.closeAllConnections();
      await new Promise((k) => srv.close(k));
    }
  });

  it("os termos liberados são os do pedido: o hash muda se qualquer condição mudar", async () => {
    const t = await montar();
    const e = await t.estado();
    assert.equal(e.hash, payloadHash({ systemId: SISTEMA_LIVE, tool: FERRAMENTA_LIVE, args: e.termos }));
    assert.deepEqual([e.termos.modelo, e.termos.duracao_maxima_s, e.termos.custo_maximo_micros, e.termos.ferramentas], ["gpt-live-1.2", 180, 1_000_000, "nenhuma"]);
  });
});
