// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
//
// OBEDIENT Live: conversa por voz, com a câmera só quando a pessoa liga. Opcional e isolado: não muda a
// voz do modo normal, não dá ferramenta ao modelo e não existe sem configuração do dono do servidor.
//
// O caminho de uma chamada, todo dentro do que já existe:
//   passkey recente → grant de 10 min + consentimento de voz → pedido CRITICAL → aprovação com passkey
//     → execução única (claim) + reserva do orçamento + registro, no MESMO commit → só então o provedor
//     → supervisão pelo servidor → uso confirmado vira gasto; sem confirmação, a reserva fica presa.
//
// Falha fechada em cada passo. Nada tenta de novo sozinho.

import { type Clock, ObedientError, payloadHash, uuid } from "@obedient/core";
import { CONSTITUTION_VERSION, type EthicsEngine } from "@obedient/ethics-engine";
import { type ChamadaLive, type Database, type OpcoesMotor, PgLive, type Sessao, Sessoes, comoUsuario, motorNaTransacao } from "@obedient/store-postgres";
import { AGENTE } from "@obedient/integrations";
import { type FimLive, MODELO_LIVE, PRAZO_MS, type ProvedorLive, type Supervisao, TEMPOS, type Tempos, custoDoUso, custoEstimado, provedorOpenAI, supervisionar } from "./live-controle.ts";

export const ROTA_LIVE = "/api/live/";
export const SISTEMA_LIVE = "openai_live";
export const FERRAMENTA_LIVE = "live.iniciar_chamada";
export const FINALIDADE_LIVE = "conversa ao vivo";
/** US$ 1 para o piloto inteiro. O ambiente não aumenta: é constante de propósito. */
export const TETO_PILOTO_MICROS = 1_000_000;
/** US$ 5 por mês na produção (decisão do responsável, 27/12/2026). Também não vem do ambiente. */
export const TETO_MENSAL_MICROS = 5_000_000;

export type ModoLive = "piloto" | "mensal";
/**
 * `livreMinimoMicros`: menos que isto livre e não começa outra. Uma chamada inteira (3 min), o fechamento e
 * os 60 s até a pausa automática custam até US$ 0,29; o resto cobre a sessão em espera enquanto o servidor
 * insiste em encerrar (10 min no mensal, 25 min no piloto). Por isso o teto não acaba no meio de uma chamada.
 */
export const LIMITES: Record<ModoLive, { tetoMicros: number; livreMinimoMicros: number }> = {
  piloto: { tetoMicros: TETO_PILOTO_MICROS, livreMinimoMicros: 800_000 },
  mensal: { tetoMicros: TETO_MENSAL_MICROS, livreMinimoMicros: 500_000 },
};
/** Quanto tempo a pessoa tem para iniciar depois de liberar. */
const VALIDADE_MS = 10 * 60_000;
/** A sessão mais longa do provedor, medida em 27/12/2026 (2 h), para quando ele não disser a dele. */
const SESSAO_MAXIMA_MS = 2 * 60 * 60_000;

/** De onde sai o dinheiro: o orçamento do piloto, único, ou o do mês corrente (no fuso das pessoas). */
export function tenantDoLive(organizacao: string, modo: ModoLive = "piloto", agora = new Date(), fuso = "America/Sao_Paulo"): string {
  if (modo === "piloto") return `live:${organizacao}`;
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: fuso, year: "numeric", month: "2-digit" }).formatToParts(agora);
  const de = (t: string) => p.find((x) => x.type === t)!.value;
  return `live:${organizacao}:${de("year")}-${de("month")}`;
}

export interface ConfigLive {
  modo: ModoLive;
  /** A única pessoa que usa o Live e a organização dela: do ambiente, nunca do pedido. */
  usuario: string;
  organizacao: string;
  provedor: ProvedorLive;
  tempos?: Partial<Tempos>;
}

/**
 * Homologação é sempre o piloto de US$ 1, mesmo com o resto da configuração de produção. O orçamento mensal
 * só existe no ambiente de produção da hospedagem. Em qualquer outro lugar, o Live não liga.
 */
export function modoDoAmbiente(env: Record<string, string | undefined> = process.env): ModoLive {
  const producao = env.RAILWAY_ENVIRONMENT_NAME?.trim() === "production";
  const homologacao = env.OBEDIENT_AMBIENTE?.trim() === "homologacao";
  if (homologacao && !producao) return "piloto";
  if (producao && !homologacao) return "mensal";
  throw new Error("OBEDIENT_LIVE só liga na produção ou em homologação (OBEDIENT_AMBIENTE=homologacao)");
}

/** OBEDIENT_LIVE=ligado e tudo o que ele exige. Faltou algo: erro na subida, não uma chamada pela metade. */
export function configLiveDoAmbiente(env: Record<string, string | undefined> = process.env): ConfigLive | null {
  const v = (k: string) => env[k]?.trim() || undefined;
  if (v("OBEDIENT_LIVE") !== "ligado") return null;
  const modo = modoDoAmbiente(env);
  const usuario = v("OBEDIENT_LIVE_USUARIO");
  const organizacao = v("OBEDIENT_LIVE_ORGANIZACAO");
  const chave = v("OBEDIENT_LIVE_OPENAI_KEY");
  if (!usuario || !organizacao || !chave) throw new Error("OBEDIENT_LIVE=ligado exige OBEDIENT_LIVE_USUARIO, OBEDIENT_LIVE_ORGANIZACAO e OBEDIENT_LIVE_OPENAI_KEY");
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(organizacao)) throw new Error("OBEDIENT_LIVE_ORGANIZACAO: letras minúsculas, números, ponto, hífen e sublinhado");
  return { modo, usuario, organizacao, provedor: provedorOpenAI(chave) };
}

export interface RespostaLive {
  status: number;
  dados: unknown;
}
const ok = (dados: unknown): RespostaLive => ({ status: 200, dados });
const nao = (status: number, erro: string, mensagem: string): RespostaLive => ({ status, dados: { erro, mensagem } });

const objeto = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const ID = /^[A-Za-z0-9-]{8,64}$/;
const HASH = /^[0-9a-f]{64}$/;

/** A oferta tem de ser a que combinamos ANTES de gastar: áudio, vídeo só de ida em H.264 e o canal de eventos. */
export function problemaDaOferta(sdp: unknown): string | null {
  if (typeof sdp !== "string" || sdp.length > 48_000 || !/^v=0\r?\n/.test(sdp)) return "oferta inválida";
  const partes = sdp.split(/\r?\n(?=m=)/).slice(1);
  const de = (tipo: string) => partes.filter((p) => p.startsWith(`m=${tipo} `));
  const [video, ...outros] = de("video");
  if (de("audio").length !== 1 || de("application").length !== 1 || !video || outros.length || partes.length !== 3) return "oferta inválida";
  if (!/^a=sendonly\r?$/m.test(video)) return "o vídeo tem de ser só de ida";
  if (!/^a=rtpmap:\d+ H264\/90000/im.test(video)) return "este navegador não oferece vídeo H.264, que o modelo exige";
  return null;
}

export function criarLive(db: Database, cfg: ConfigLive, opcoesMotor: OpcoesMotor, clock: Clock, log: (e: Record<string, unknown>) => void = (e) => console.log(JSON.stringify(e))) {
  const tempos: Tempos = { ...TEMPOS, ...cfg.tempos };
  const { tetoMicros, livreMinimoMicros } = LIMITES[cfg.modo];
  /** O orçamento de agora. Uma chamada guarda o dela: virar o mês no meio não muda de quem ela gasta. */
  const tenantAgora = () => tenantDoLive(cfg.organizacao, cfg.modo, clock.now());
  const sessoes = new Sessoes(db, clock);
  /** As chamadas supervisionadas por ESTE processo. O banco é quem decide se pode haver outra. */
  const vivas = new Map<string, { sup: Supervisao; userId: string; inicio: number; fechada: Promise<void> }>();

  const termos = Object.freeze({
    camera: "desligada até a pessoa ligar",
    custo_maximo_micros: tetoMicros,
    custo_por_chamada_micros: custoEstimado(PRAZO_MS),
    destino: "OpenAI",
    duracao_maxima_s: PRAZO_MS / 1000,
    ferramentas: "nenhuma",
    modelo: MODELO_LIVE,
    orcamento: cfg.modo,
    organizacao: cfg.organizacao,
  });
  const payload = { systemId: SISTEMA_LIVE, tool: FERRAMENTA_LIVE, args: termos as Record<string, unknown> };
  const hashDosTermos = payloadHash(payload);

  const naConta = <T>(userId: string, fn: (l: PgLive, m: EthicsEngine) => Promise<T>) => comoUsuario(db, userId, (tx) => fn(new PgLive(tx, userId), motorNaTransacao(tx, opcoesMotor)));
  const trilha = (m: EthicsEngine, userId: string, event: string, outcome: "info" | "failed" | "revoked", reasons: string[], actor = `agent:${AGENTE}`, grantId?: string) =>
    m.audit.record({ userId, actor, event, outcome, systemId: SISTEMA_LIVE, tool: FERRAMENTA_LIVE, reasons, constitutionVersion: CONSTITUTION_VERSION, ...(grantId ? { grantId } : {}) });

  /** No mensal, o orçamento do mês abre sozinho, uma vez, com o teto fixo. O do piloto só o operador abre. */
  async function orcamentoDeAgora(l: PgLive) {
    const tenant = tenantAgora();
    if (cfg.modo === "mensal") await l.garantirOrcamento(tenant, tetoMicros);
    return l.lerOrcamento(tenant);
  }

  /** Por que não dá para começar agora; null se dá. */
  async function impedimento(l: PgLive, m: EthicsEngine, userId: string): Promise<RespostaLive | null> {
    if (await m.stop.blocking(userId)) return nao(409, "parado", "O agente está parado. Libere o agente antes de iniciar uma chamada.");
    const aberta = await l.emAberto();
    if (aberta?.estado === "incerta") return nao(409, "conciliar", insistindo && aberta.providerSessionId
        ? "A última chamada terminou sem o consumo confirmado. O servidor continua mandando encerrar; outra só começa quando a OpenAI confirmar."
        : "A última chamada terminou sem o consumo confirmado. Nenhuma outra começa até o valor ser conferido na fatura.");
    if (aberta) return nao(409, "em_andamento", "Já existe uma chamada em andamento.");
    const o = await orcamentoDeAgora(l);
    if (!o) return nao(409, "orcamento", "O orçamento do Live ainda não foi aberto neste servidor.");
    if (o.limiteMicros > tetoMicros) return nao(409, "orcamento", "O orçamento gravado passa do teto do Live. Nenhuma chamada começa assim.");
    if (o.disponivelMicros < livreMinimoMicros)
      return nao(409, "orcamento", cfg.modo === "mensal" ? "O que resta do orçamento deste mês não cobre outra chamada com segurança. Ele renova no dia 1º." : "O que resta do orçamento do piloto não cobre outra chamada com segurança.");
    return null;
  }

  const resumo = (c: ChamadaLive) => ({
    id: c.id,
    estado: c.estado,
    motivo: c.motivo,
    iniciadaEm: c.despachadaEm.toISOString(),
    terminadaEm: c.terminadaEm?.toISOString() ?? null,
    cameraUsada: c.cameraUsada,
    estimadoMicros: c.estimadoMicros,
    confirmadoMicros: c.confirmadoMicros,
    faturadoMicros: c.faturadoMicros,
  });

  async function estado(s: Sessao): Promise<RespostaLive> {
    return naConta(s.userId, async (l, m) => {
      const imp = await impedimento(l, m, s.userId);
      const o = await orcamentoDeAgora(l);
      return ok({ termos, hash: hashDosTermos, reautenticado: s.strongAuth, impedimento: imp ? (imp.dados as { mensagem: string }).mensagem : null, orcamento: o, chamadas: (await l.listar()).slice(0, 5).map(resumo) });
    });
  }

  /** A pessoa libera UMA chamada: vale 10 minutos, para estes termos, e ela pode tirar quando quiser. */
  async function liberar(s: Sessao, corpo: Record<string, unknown>): Promise<RespostaLive> {
    if (corpo.aceito !== true) return nao(400, "aceite", "Confirme que sua voz será enviada à OpenAI.");
    if (corpo.hash !== hashDosTermos) return nao(409, "termos", "As condições da chamada mudaram. Atualize a página e confira de novo.");
    if (!s.strongAuth) return nao(403, "passkey", "Confirme que é você com a passkey.");
    return naConta(s.userId, async (l, m) => {
      const imp = await impedimento(l, m, s.userId);
      if (imp) return imp;
      const agora = clock.now();
      const venceEm = new Date(agora.getTime() + VALIDADE_MS);
      // A autorização dura a espera E a chamada: iniciar no último minuto não corta a conversa no meio.
      const expiresAt = new Date(venceEm.getTime() + PRAZO_MS);
      await retirar(m, s.userId, agora);
      await m.consent.give(s.userId, FINALIDADE_LIVE, "voz", { expiresAt });
      await m.grants.grant(
        {
          userId: s.userId,
          agentId: AGENTE,
          systemId: SISTEMA_LIVE,
          capability: FERRAMENTA_LIVE,
          purpose: `uma ${FINALIDADE_LIVE}, por voz, com a câmera só se eu ligar`,
          limits: { maxRisk: "CRITICAL", autonomousUpTo: null, maxAmount: tetoMicros, amountField: "custo_maximo_micros" },
          expiresAt,
        },
        s.userId,
      );
      const a = await m.authorize({ userId: s.userId, agentId: AGENTE, systemId: SISTEMA_LIVE, tool: FERRAMENTA_LIVE, risk: "CRITICAL", args: payload.args, dataCategories: ["voz"], purpose: FINALIDADE_LIVE });
      if (a.outcome !== "approval_required") return nao(403, "negado", "O Ethics Engine não autorizou a chamada.");
      const p = await m.approve(a.proposal.id, { id: s.userId, kind: "user", strongAuth: s.strongAuth }, hashDosTermos);
      return ok({ liberacao: p.id, hash: p.payloadHash, venceEm: venceEm.toISOString() });
    });
  }

  /** Tira o que estiver vigente do Live: grants e consentimentos. */
  async function retirar(m: EthicsEngine, userId: string, agora: Date): Promise<void> {
    for (const g of await m.grants.list(userId)) if (g.systemId === SISTEMA_LIVE && !g.revokedAt && g.expiresAt > agora) await m.grants.revoke(g.id, userId);
    await m.consent.revokePurpose(userId, FINALIDADE_LIVE);
  }

  async function iniciar(s: Sessao, token: string, corpo: Record<string, unknown>): Promise<RespostaLive> {
    const { liberacao, hash, sdp } = corpo;
    if (typeof liberacao !== "string" || !ID.test(liberacao) || typeof hash !== "string" || !HASH.test(hash)) return nao(400, "liberacao", "Libere a chamada antes de iniciar.");
    const problema = problemaDaOferta(sdp);
    if (problema) return nao(400, "oferta", `Não dá para iniciar: ${problema}. Nada foi gasto.`);

    const id = uuid();
    // 1. Tudo ou nada: aprovação consumida, dinheiro reservado e chamada registrada no mesmo commit.
    const negado = await naConta(s.userId, async (l, m): Promise<RespostaLive | { grantId: string }> => {
      const imp = await impedimento(l, m, s.userId);
      if (imp) return imp;
      const p = await m.approvals.get(liberacao);
      const g = p?.grantId ? await m.grants.get(p.grantId) : undefined;
      // O grant tem de ser o DESTA liberação e estar de pé: uma liberação antiga não pega carona numa nova.
      if (!p || !g || p.payload.tool !== FERRAMENTA_LIVE || g.revokedAt || g.expiresAt.getTime() - PRAZO_MS <= clock.now().getTime()) return nao(403, "liberacao", "Essa liberação não vale mais. Libere outra chamada.");
      try {
        await m.claimApproved(liberacao, hash, { risk: "CRITICAL", dataCategories: ["voz"], purpose: FINALIDADE_LIVE });
      } catch (e) {
        if (e instanceof ObedientError) return nao(403, "liberacao", "Essa liberação não vale mais. Libere outra chamada.");
        throw e;
      }
      const tenant = tenantAgora();
      const o = (await l.lerOrcamento(tenant))!;
      // Reserva TUDO o que resta: enquanto o custo desta não for conhecido, nada mais pode gastar.
      await l.despachar({ id, tenant, grantId: g.id, proposalId: p.id, modelo: MODELO_LIVE, reservaMicros: o.disponivelMicros, em: clock.now() });
      await trilha(m, s.userId, "live.started", "info", [`reserva de US$ ${(o.disponivelMicros / 1e6).toFixed(2)}`], undefined, g.id);
      return { grantId: g.id };
    }).catch((e): RespostaLive => {
      // Duas ao mesmo tempo: a segunda perde na chave única e volta inteira.
      if ((e as { code?: string }).code === "23505") return nao(409, "em_andamento", "Já existe uma chamada em andamento.");
      throw e;
    });
    if ("status" in negado) return negado;
    const { grantId } = negado;

    // 2. O provedor, uma vez só, fora da transação.
    const inicio = performance.now();
    let criada;
    try {
      criada = await cfg.provedor.criar(sdp as string);
    } catch {
      await gravarFim(s.userId, id, liberacao, hash, inicio, { motivo: "criacao_incerta", uso: null });
      return nao(502, "incerta", "A OpenAI não respondeu direito. Não sei se houve cobrança, então nenhuma chamada nova começa até conferir a fatura.");
    }
    if (criada.tipo === "recusada") {
      const { status } = criada;
      await naConta(s.userId, async (l, m) => {
        await l.recusar(id, "provedor_recusou", clock.now());
        await m.completeApproved(liberacao, hash, false, `o provedor recusou (${status})`);
        await retirar(m, s.userId, clock.now());
      });
      log({ evento: "live.recusada", status });
      return nao(502, "recusada", `A OpenAI recusou a chamada (código ${status}), e nada foi gasto. Confira a chave e o acesso do projeto ao modelo.`);
    }

    // 3. O controle do servidor abre ANTES de o aparelho receber a resposta. Sem controle, sem chamada.
    const sessao = criada;
    const sup = supervisionar({
      provedor: cfg.provedor,
      id: sessao.id,
      restaMs: tempos.prazoMs - (performance.now() - inicio),
      tempos,
      autorizada: async () => {
        if ((await sessoes.resolver(token))?.userId !== s.userId) return false;
        return naConta(s.userId, async (_l, m) => {
          const g = await m.grants.get(grantId);
          return !!g && !g.revokedAt && g.expiresAt > clock.now() && !(await m.stop.blocking(s.userId)) && (await m.consent.check(s.userId, FINALIDADE_LIVE, ["voz"])).ok;
        });
      },
      aoSaberValidade: (em) => void naConta(s.userId, (l) => l.anotarValidade(id, em)).catch(() => {}),
    });
    const fechada = sup.fim.then((f) => gravarFim(s.userId, id, liberacao, hash, inicio, f)).finally(() => vivas.delete(id));
    fechada.catch((e) => log({ evento: "live.fim_nao_gravado", erro: e instanceof Error ? e.name : "erro" }));
    vivas.set(id, { sup, userId: s.userId, inicio, fechada });
    try {
      await naConta(s.userId, (l) => l.identificar(id, sessao.id));
      await sup.pronta;
      if (!sessao.sdp) throw new Error("sem resposta de mídia");
      await naConta(s.userId, (l) => l.ativar(id, clock.now()));
      if (!sup.ativa) throw new Error("encerrada");
    } catch {
      sup.encerrar("controle_perdido");
      return nao(502, "controle", "Não deu para manter o controle da chamada, então ela foi encerrada antes de começar.");
    }
    return ok({ chamada: id, sdp: sessao.sdp, prazoMs: Math.round(tempos.prazoMs - (performance.now() - inicio)) });
  }

  /** O desfecho no banco. Repete só a GRAVAÇÃO (não cobra nada); se nem isso der, a reserva continua presa. */
  async function gravarFim(userId: string, id: string, liberacao: string, hash: string, inicio: number, f: FimLive): Promise<void> {
    const estimadoMicros = custoEstimado(performance.now() - inicio);
    for (let i = 0; ; i++) {
      try {
        await naConta(userId, async (l, m) => {
          const em = clock.now();
          if (f.uso) await l.encerrar(id, { motivo: f.motivo, em, estimadoMicros, confirmadoMicros: custoDoUso(f.uso), uso: { ...f.uso } });
          else await l.deixarIncerta(id, f.motivo, em, estimadoMicros);
          if ((await m.approvals.get(liberacao))?.status === "executing") await m.completeApproved(liberacao, hash, !!f.uso, f.uso ? undefined : "consumo não confirmado");
          await trilha(m, userId, "live.ended", f.uso ? "info" : "failed", [f.uso ? `US$ ${(custoDoUso(f.uso) / 1e6).toFixed(3)} pelo uso confirmado` : "consumo não confirmado"]);
          await retirar(m, userId, em);
        });
        break;
      } catch (e) {
        if (i === 4) throw e;
        await new Promise((r) => setTimeout(r, 200 * 2 ** i));
      }
    }
    log({ evento: "live.fim", motivo: f.motivo, confirmada: !!f.uso, estimado_micros: estimadoMicros, ...(f.uso ? { confirmado_micros: custoDoUso(f.uso) } : {}) });
    if (!f.uso) void insistir();
  }

  let insistindo = false;
  let parado = false;
  let acordar = () => {};
  /**
   * Chamada incerta com o id do provedor: a sessão pode estar aberta e cobrando. Manda encerrar de novo, a
   * cada meio minuto, até o provedor confirmar o uso ou o prazo máximo dele passar. Não abre sessão e não
   * cobra. Se o prazo passar sem confirmação, só a fatura resolve (`live conciliar`).
   */
  async function insistir(): Promise<void> {
    if (insistindo || parado) return;
    insistindo = true;
    let tentativas = 0;
    try {
      for (;;) {
        await new Promise<void>((r) => {
          const relogio = setTimeout(r, tempos.insistirMs);
          acordar = () => (clearTimeout(relogio), r());
        });
        if (parado) return;
        try {
          const c = await naConta(cfg.usuario, (l) => l.emAberto());
          if (c?.estado !== "incerta" || !c.providerSessionId) return;
          const limite = c.providerExpiraEm ?? new Date(c.despachadaEm.getTime() + SESSAO_MAXIMA_MS);
          // Uma volta depois do prazo, e chega.
          if (clock.now().getTime() > limite.getTime() + tempos.insistirMs) return log({ evento: "live.insistencia_esgotada", tentativas });
          tentativas++;
          const sup = supervisionar({ provedor: cfg.provedor, id: c.providerSessionId, restaMs: tempos.prazoMs, tempos, autorizada: async () => false });
          sup.encerrar("insistencia");
          const { uso } = await sup.fim;
          if (!uso) continue;
          await naConta(cfg.usuario, async (l, m) => {
            await l.confirmarDepois(c.id, { em: clock.now(), confirmadoMicros: custoDoUso(uso), uso: { ...uso } });
            await trilha(m, cfg.usuario, "live.ended", "info", [`US$ ${(custoDoUso(uso) / 1e6).toFixed(3)} pelo uso confirmado depois`]);
          });
          return log({ evento: "live.confirmada_depois", tentativas, confirmado_micros: custoDoUso(uso) });
        } catch (e) {
          // Banco fora do ar, ou o operador conciliou nesse meio-tempo: a próxima volta confere de novo.
          log({ evento: "live.insistencia_falhou", erro: e instanceof Error ? e.name : "erro" });
        }
      }
    } finally {
      insistindo = false;
    }
  }

  const minha = (s: Sessao, corpo: Record<string, unknown>) => {
    const v = typeof corpo.chamada === "string" ? vivas.get(corpo.chamada) : undefined;
    return v && v.userId === s.userId ? v : null;
  };

  /** Sinal de vida do aparelho. Se o servidor não reconhece a chamada, o aparelho desliga a mídia. */
  function sinal(s: Sessao, corpo: Record<string, unknown>): RespostaLive {
    const v = minha(s, corpo);
    if (!v?.sup.ativa) return ok({ ativa: false });
    v.sup.sinal();
    const ms = performance.now() - v.inicio;
    return ok({ ativa: true, decorridoMs: Math.round(ms), restaMs: Math.max(0, Math.round(tempos.prazoMs - ms)), estimadoMicros: custoEstimado(ms) });
  }

  /** Ligar a câmera é um consentimento à parte, dado na hora. O aparelho só anexa o vídeo depois deste sim. */
  async function camera(s: Sessao, corpo: Record<string, unknown>): Promise<RespostaLive> {
    const v = minha(s, corpo);
    if (!v?.sup.ativa) return nao(409, "sem_chamada", "Não há chamada em andamento.");
    if (corpo.ligar !== true && corpo.ligar !== false) return nao(400, "camera", "pedido inválido");
    const ligar = corpo.ligar;
    const id = corpo.chamada as string;
    await naConta(s.userId, async (l, m) => {
      if (ligar) {
        await m.consent.give(s.userId, FINALIDADE_LIVE, "camera", { expiresAt: new Date(clock.now().getTime() + PRAZO_MS) });
        await l.marcarCamera(id);
      } else await m.consent.revoke(s.userId, FINALIDADE_LIVE, "camera");
      await trilha(m, s.userId, "live.camera", ligar ? "info" : "revoked", [ligar ? "câmera ligada" : "câmera desligada"], `user:${s.userId}`);
    });
    v.sup.avisar(
      ligar
        ? "A pessoa ligou o vídeo agora. Use os quadros novos para descrever a cena atual. Não anuncie este aviso."
        : "A pessoa desligou o vídeo. Os quadros anteriores são passado: se perguntarem o que você vê agora, diga que o vídeo está desligado. Não anuncie este aviso.",
    );
    return ok({ camera: ligar });
  }

  async function encerrar(s: Sessao, corpo: Record<string, unknown>): Promise<RespostaLive> {
    const v = minha(s, corpo);
    if (v) {
      v.sup.encerrar("pela_pessoa");
      await v.fechada.catch(() => {});
    }
    const c = typeof corpo.chamada === "string" && ID.test(corpo.chamada) ? await naConta(s.userId, (l) => l.obter(corpo.chamada as string)) : null;
    return c ? ok({ chamada: resumo(c) }) : nao(404, "sem_chamada", "Essa chamada não existe.");
  }

  /** Latências medidas no aparelho: só números. */
  async function medir(s: Sessao, corpo: Record<string, unknown>): Promise<RespostaLive> {
    const ms = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 120_000;
    const r = corpo.respostasMs;
    if (typeof corpo.chamada !== "string" || !ID.test(corpo.chamada) || !ms(corpo.conexaoMs) || !Array.isArray(r) || r.length > 50 || !r.every(ms)) return nao(400, "medidas", "medidas inválidas");
    const id = corpo.chamada;
    const medidas = { conexaoMs: Math.round(corpo.conexaoMs), respostasMs: r.map(Math.round) };
    return ok({ gravada: await naConta(s.userId, (l) => l.medir(id, medidas)) });
  }

  return {
    usuario: cfg.usuario,
    /** Sinal, câmera e encerramento nunca esperam limite de taxa: o resto conta como ação. */
    semLimite: new Set(["sinal", "encerrar", "camera"]),
    async atender(metodo: string, rota: string, s: Sessao, token: string, corpo: unknown): Promise<RespostaLive> {
      // Quem não é a pessoa do Live recebe a mesma resposta de rota que não existe.
      if (s.userId !== cfg.usuario) return nao(404, "rota", "não existe");
      const c = objeto(corpo);
      if (metodo === "GET") return rota === "estado" ? estado(s) : nao(404, "rota", "não existe");
      switch (rota) {
        case "liberar":
          return liberar(s, c);
        case "iniciar":
          return iniciar(s, token, c);
        case "sinal":
          return sinal(s, c);
        case "camera":
          return camera(s, c);
        case "encerrar":
          return encerrar(s, c);
        case "medidas":
          return medir(s, c);
        default:
          return nao(404, "rota", "não existe");
      }
    },
    /**
     * Na subida: chamada que ficou aberta num processo que caiu. Com o id, encerra e cobra o uso
     * confirmado; sem o id (caiu durante a criação), fica incerta. Nunca abre outra.
     */
    async recuperar(): Promise<number> {
      const aberta = await naConta(cfg.usuario, (l) => l.emAberto());
      if (aberta?.estado === "incerta") void insistir();
      if (!aberta || aberta.estado === "incerta") return 0;
      // O relógio do outro processo não existe mais: a estimativa sai da hora gravada, até o prazo.
      const passou = Math.min(Math.max(0, clock.now().getTime() - aberta.despachadaEm.getTime()), tempos.prazoMs);
      const inicio = performance.now() - passou;
      let f: FimLive = { motivo: "servidor_reiniciou", uso: null };
      if (aberta.providerSessionId) {
        const sup = supervisionar({ provedor: cfg.provedor, id: aberta.providerSessionId, restaMs: tempos.prazoMs, tempos, autorizada: async () => false });
        sup.encerrar("servidor_reiniciou");
        f = await sup.fim;
      }
      await gravarFim(cfg.usuario, aberta.id, aberta.proposalId, hashDosTermos, inicio, f);
      return 1;
    },
    /** Antes de o processo sair: encerra o que estiver aberto e espera a confirmação. */
    async encerrarTudo(motivo = "servidor_parou"): Promise<void> {
      parado = true;
      acordar();
      for (const v of vivas.values()) v.sup.encerrar(motivo);
      await Promise.allSettled([...vivas.values()].map((v) => v.fechada));
    },
  };
}
export type Live = ReturnType<typeof criarLive>;
