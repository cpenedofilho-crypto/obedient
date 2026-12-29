// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
// @ts-check
//
// O app. Três regras que governam a tela:
//   1. a tela nunca espera a rede: a ação vai para a fila do aparelho e a tela já mostra o desfecho
//      provável ("aprovado, enviando…"); quando o servidor responde, mostra o desfecho real;
//   2. tudo o que veio do agente (argumentos, motivos) entra como TEXTO (textContent), nunca como
//      HTML: é conteúdo de terceiros;
//   3. três toques no máximo: abrir, aprovar e, se a ação for sensível, a passkey.

import { copiaDoPainel, armazemIdb } from "./armazem-idb.js";
import { ArmazemEmMemoria, Fila } from "./fila.js";
import { criar, temPasskey, usar } from "./passkey.js";

/** @typedef {import("./fila.js").Op} Op */

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

/**
 * @param {string} tag
 * @param {{ classe?: string, texto?: string, atributos?: Record<string, string> }} [o]
 * @param {(Node | null | false | undefined)[]} [filhos]
 */
function el(tag, o = {}, filhos = []) {
  const e = document.createElement(tag);
  if (o.classe) e.className = o.classe;
  if (o.texto !== undefined) e.textContent = o.texto;
  for (const [k, v] of Object.entries(o.atributos ?? {})) e.setAttribute(k, v);
  for (const f of filhos) if (f) e.append(f);
  return e;
}

/**
 * @param {string} texto
 * @param {() => void} acao
 * @param {string} [classe]
 * @param {string} [rotulo] nome acessível quando o texto sozinho não diz do quê
 */
function botao(texto, acao, classe = "botao", rotulo) {
  const b = /** @type {HTMLButtonElement} */ (el("button", { classe, texto, atributos: { type: "button", ...(rotulo ? { "aria-label": rotulo } : {}) } }));
  b.addEventListener("click", acao);
  return b;
}

const hora = (/** @type {string | number} */ iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
function falta(/** @type {string} */ iso) {
  const min = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  if (min <= 0) return "venceu";
  if (min < 60) return `vence em ${min} min`;
  return `vence às ${hora(iso)}`;
}

// ------------------------------------------------------------------------------------- servidor

const POST = { method: "POST", credentials: /** @type {const} */ ("same-origin"), headers: { "content-type": "application/json", "x-obedient": "1" } };
/** @param {string} url @param {unknown} [corpo] */
async function enviarJson(url, corpo = {}) {
  const r = await fetch(url, { ...POST, body: JSON.stringify(corpo) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j };
}

const armazem = typeof indexedDB !== "undefined" ? armazemIdb : new ArmazemEmMemoria();
const fila = new Fila(armazem, async (op) => {
  let r;
  try {
    r = await fetch("/api/acoes", { ...POST, body: JSON.stringify({ opId: op.opId, ...op.acao }) });
  } catch {
    return { tipo: "temporaria" };
  }
  if (r.status === 200) return { tipo: "resultado", resultado: (await r.json()).resultado };
  if (r.status === 401) return { tipo: "sessao" };
  // Pedido malformado ou de fora do app: não adianta reenviar.
  if (r.status === 400 || r.status === 403) return { tipo: "resultado", resultado: { ok: false, tipo: op.acao.tipo, codigo: "invalido", mensagem: "O app não conseguiu enviar esta ação. Atualize a página." } };
  return { tipo: "temporaria" };
});

// ---------------------------------------------------------------------------------------- estado

/** @type {any} */
let painel = null;
/** @type {number | null} */
let painelDe = null; // hora da cópia local, quando o painel não veio agora do servidor
let online = navigator.onLine;
/** "confirmar liberar" aberto */
let confirmandoLiberar = false;
/** categoria sensível esperando a confirmação explícita */
let confirmandoSensivel = /** @type {string | null} */ (null);
/** "apagar tudo" esperando confirmação */
let confirmandoApagar = false;
/** entrada da trilha com o formulário de contestação aberto */
let contestando = /** @type {number | null} */ (null);

function mostrar(/** @type {"entrada" | "painel"} */ tela) {
  $("tela-entrada").hidden = tela !== "entrada";
  $("tela-painel").hidden = tela !== "painel";
}

function avisoDeConexao(/** @type {Op[]} */ pendentes) {
  const partes = [];
  if (!online) partes.push(painelDe ? `Sem internet. Mostrando o que veio às ${hora(painelDe)}.` : "Sem internet.");
  if (pendentes.length) partes.push(pendentes.length === 1 ? "1 ação esperando para enviar." : `${pendentes.length} ações esperando para enviar.`);
  $("conexao").textContent = partes.join(" ");
}

// ---------------------------------------------------------------------------------------- render

async function render() {
  if (!painel) return;
  const ops = await armazem.all();
  const pendentes = ops.filter((o) => o.estado === "pendente");
  const daProposta = (/** @type {string} */ id) => ops.filter((o) => "propostaId" in o.acao && o.acao.propostaId === id).sort((a, b) => b.criadaEm - a.criadaEm)[0];
  const daAutorizacao = (/** @type {string} */ id) => ops.filter((o) => o.acao.tipo === "revogar" && o.acao.autorizacaoId === id).sort((a, b) => b.criadaEm - a.criadaEm)[0];
  avisoDeConexao(pendentes);
  renderParada(ops);

  const lista = $("pedidos");
  lista.replaceChildren(...painel.pedidos.map((/** @type {any} */ c) => cartao(c, daProposta(c.id))));
  $("sem-pedidos").hidden = painel.pedidos.length > 0;

  renderAcessos(ops);
  const auts = $("autorizacoes");
  auts.replaceChildren(...painel.autorizacoes.map((/** @type {any} */ a) => autorizacao(a, daAutorizacao(a.id))));
  $("sem-autorizacoes").hidden = painel.autorizacoes.length > 0;

  const contestadas = new Set(painel.contestacoes.map((/** @type {any} */ c) => c.seq));
  $("atividade").replaceChildren(...painel.atividade.map((/** @type {any} */ a) => itemAtividade(a, contestadas.has(a.seq))));

  renderAprendizado(ops);
  renderDados(ops);
  renderMissoes(ops);
  renderConexoes(ops);
}

const dia = (/** @type {string} */ iso) => new Date(iso).toLocaleDateString("pt-BR");

/** Leituras liberadas pelo servidor que venceram ou vencem logo. As que a pessoa conecta aparecem em Sistemas integrados. */
function renderAcessos(/** @type {Op[]} */ ops) {
  const avisos = (painel.acessos ?? []).filter((/** @type {any} */ a) => a.via === "operador" && (a.estado === "venceu" || a.estado === "vence_logo"));
  $("acessos").hidden = !avisos.length;
  $("acessos").replaceChildren(
    ...avisos.map((/** @type {any} */ a) => {
      const op = ops.filter((o) => o.acao.tipo === "renovar" && o.acao.autorizacaoId === a.renovarId).sort((x, y) => y.criadaEm - x.criadaEm)[0];
      /** @type {(Node | null)[]} */
      const filhos = [
        el("p", {}, [el("strong", { texto: a.nome }), document.createTextNode(a.estado === "venceu" ? ` · venceu em ${dia(a.venceEm)}` : ` · vence em ${dia(a.venceEm)}`)]),
        a.finalidade ? el("p", { classe: "meta", texto: `Para: ${a.finalidade}` }) : null,
      ];
      if (!a.renovarId) filhos.push(el("p", { classe: "ajuda", texto: "Para liberar de novo, fale com quem cuida do servidor." }));
      else if (op?.estado === "pendente") filhos.push(el("p", { classe: "estado", texto: "Renovando…" }));
      else {
        if (op?.estado === "recusada" && op.resultado && !op.resultado.ok) filhos.push(el("p", { classe: "erro", texto: op.resultado.mensagem, atributos: { role: "alert" } }));
        filhos.push(
          el("p", { classe: "ajuda", texto: "Renovar repete a mesma leitura por mais 30 dias. O aparelho vai pedir para confirmar que é você." }),
          online ? botao("Renovar", () => renovar(a.renovarId), "botao principal", `Renovar ${a.nome}`) : el("p", { classe: "ajuda", texto: "Renovar precisa de internet." }),
        );
      }
      return el("li", { classe: "autorizacao" }, /** @type {Node[]} */ (filhos.filter(Boolean)));
    }),
  );
}

/** @param {Op[]} ops */
function renderConexoes(ops) {
  const saindo = new Set(ops.filter((o) => o.estado === "pendente" && o.acao.tipo === "desconectar").map((o) => /** @type {any} */ (o.acao).integracao));
  $("conexoes").replaceChildren(
    ...(painel.conexoes ?? []).map((/** @type {any} */ c) => {
      /** @type {Node[]} */
      const filhos = [
        el("p", {}, [el("strong", { texto: c.nome }), document.createTextNode(c.conectada && !saindo.has(c.id) ? " · conectado" : "")]),
        el("p", { classe: "meta", texto: c.explicacao }),
      ];
      const acesso = (painel.acessos ?? []).find((/** @type {any} */ a) => a.id === c.id);
      if (c.conectada && acesso?.estado === "venceu") filhos.push(el("p", { classe: "impedimento", texto: `A autorização venceu em ${dia(acesso.venceEm)}. Conecte de novo para o agente voltar a usar.` }));
      else if (c.conectada && acesso?.estado === "vence_logo") filhos.push(el("p", { classe: "meta", texto: `A autorização vence em ${dia(acesso.venceEm)}. Conectar de novo renova por 30 dias.` }));
      else if (!c.conectada && acesso?.estado === "desconectado" && acesso.desde) filhos.push(el("p", { classe: "meta", texto: `Desconectado em ${dia(acesso.desde)}.` }));
      const renovarConexao = c.conectada && (acesso?.estado === "venceu" || acesso?.estado === "vence_logo") && c.disponivel && online;
      if (renovarConexao && !saindo.has(c.id)) filhos.push(botao("Conectar de novo", () => conectar(c.id), "botao principal", `Conectar de novo: ${c.nome}`));
      if (saindo.has(c.id)) filhos.push(el("p", { classe: "estado", texto: "Desconectando…" }));
      else if (c.conectada) filhos.push(botao("Desconectar", () => agir({ tipo: "desconectar", integracao: c.id }), "botao", `Desconectar ${c.nome}`));
      else if (!c.disponivel) filhos.push(el("p", { classe: "ajuda", texto: "Este servidor ainda não tem conexão com o Google configurada." }));
      else if (!online) filhos.push(el("p", { classe: "ajuda", texto: "Conectar precisa de internet." }));
      else filhos.push(botao("Conectar", () => conectar(c.id), "botao principal", `Conectar ${c.nome}`));
      return el("li", { classe: `autorizacao sistema${c.conectada && !saindo.has(c.id) ? " ligado" : ""}` }, filhos);
    }),
  );
}

/** Vai para o Google; a volta cai em /api/conexoes/retorno e depois aqui, com o desfecho na URL. */
async function conectar(/** @type {string} */ integracao) {
  const r = await enviarJson("/api/conexoes/iniciar", { integracao }).catch(() => ({ status: 0, j: {} }));
  // Só vai para a tela de autorização da própria conexão: https, na origem que o painel declarou para ela.
  const origem = (painel?.conexoes ?? []).find((/** @type {any} */ c) => c.id === integracao)?.autorizaEm;
  let destino = null;
  try { destino = typeof r.j.url === "string" ? new URL(r.j.url) : null; } catch { destino = null; }
  if (r.status === 200 && destino && destino.protocol === "https:" && typeof origem === "string" && destino.origin === origem) location.assign(destino.toString());
  else avisar("Não deu para começar a conexão. Tente de novo.");
}

/** Desfecho da conexão que o servidor pôs na URL ao voltar do Google. */
function lerVoltaDoGoogle() {
  const q = new URLSearchParams(location.search);
  const status = q.get("conexao");
  if (!status) return;
  const aviso = $("aviso-conexao");
  aviso.hidden = false;
  aviso.textContent = status === "ok" ? "Conectado." : `Não conectou: ${q.get("motivo") ?? "tente de novo"}.`;
  aviso.className = status === "ok" ? "estado bom" : "erro";
  history.replaceState(null, "", "/#configuracoes");
  dispatchEvent(new HashChangeEvent("hashchange"));
}

/** @param {string} objetivo @param {Node[]} filhos @param {boolean} [erro] */
function turnoConversa(objetivo, filhos, erro = false) {
  return el("li", { classe: "turno-conversa" }, [
    el("div", { classe: "mensagem-pessoa" }, [
      el("span", { classe: "visualmente-oculto", texto: "Você" }),
      el("p", { classe: "mensagem-texto", texto: objetivo }),
    ]),
    el("div", { classe: `mensagem-agente${erro ? " mensagem-impedida" : ""}` }, [
      el("p", { classe: "mensagem-rotulo", texto: "OBEDIENT" }),
      ...filhos,
    ]),
  ]);
}

/** @param {Op[]} ops */
function renderMissoes(ops) {
  const pendentes = ops.filter((o) => o.estado === "pendente");
  const novas = ops.filter((o) => o.acao.tipo === "criar_missao" && (o.estado === "pendente" || o.estado === "recusada")).sort((a, b) => a.criadaEm - b.criadaEm);
  const mexendo = new Set(pendentes.filter((o) => ["cancelar_missao", "tentar_de_novo", "aprovar_plano", "recusar_plano"].includes(o.acao.tipo)).map((o) => /** @type {any} */ (o.acao).missaoId));
  /** @type {Node[]} */
  const itens = [];
  for (const m of [...painel.missoes].sort((a, b) => new Date(a.criadaEm).getTime() - new Date(b.criadaEm).getTime())) {
    /** @type {Node[]} */
    const filhos = [el("p", { classe: "resposta-situacao", texto: m.situacao })];
    const detalhes = [el("p", { classe: "meta", texto: `Gastou ${m.custo} de ${m.teto}` })];
    const limites = [];
    if (m.ferramentas) limites.push(`só pode usar: ${m.ferramentas.map((/** @type {string} */ f) => f.replace(/\/\*$/, "")).join(", ")}`);
    if (m.ambientes) limites.push(`só em: ${m.ambientes.map((/** @type {string} */ a) => ({ producao: "produção", homologacao: "homologação", teste: "teste" })[a] ?? a).join(", ")}`);
    if (m.prazoFinalEm) limites.push(`até ${new Date(m.prazoFinalEm).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}`);
    if (limites.length) detalhes.push(el("p", { classe: "meta", texto: limites.join(" · ") }));
    if (m.impedimento) filhos.push(el("p", { classe: "impedimento", texto: m.impedimento }));
    // Plano (M5): o texto das tarefas é do planejador; vai como texto, nunca como HTML.
    if (m.plano) {
      const feitas = m.plano.tarefas.filter((/** @type {any} */ t) => t.feita).length;
      filhos.push(el("p", { classe: "meta", texto: m.plano.aprovado ? `Plano: ${feitas} de ${m.plano.tarefas.length} tarefa(s) feita(s)` : "O plano que o agente propôs:" }));
      filhos.push(
        el(
          "ol",
          { classe: "plano" },
          m.plano.tarefas.map((/** @type {any} */ t) => el("li", { classe: t.feita ? "feita" : "", texto: `${t.feita ? "✓ " : ""}${t.titulo}${t.dependeDe.length ? ` (depois de: ${t.dependeDe.join(", ")})` : ""}` })),
        ),
      );
    }
    if (m.desfecho) filhos.push(el("p", { classe: "estado", texto: m.desfecho.explicacao }));
    if (m.verificacao) {
      const semCriterio = m.verificacao.resumo.startsWith("Sem critério de conclusão:");
      filhos.push(el("p", { classe: "meta verificacao", texto: semCriterio ? "Resultado não verificado" : m.verificacao.resumo }));
      if (semCriterio) detalhes.push(el("p", { classe: "meta", texto: m.verificacao.resumo }));
    }
    const detalhesAbertos = Array.from($("missoes").querySelectorAll("details[data-missao]")).some(d => d.getAttribute("data-missao") === m.id && d.hasAttribute("open"));
    filhos.push(el("details", { classe: "detalhes-missao", atributos: { "data-missao": m.id, ...(detalhesAbertos ? { open: "" } : {}) } }, [
      el("summary", { texto: `Detalhes · ${m.custo}` }), ...detalhes
    ]));
    if (mexendo.has(m.id)) filhos.push(el("p", { classe: "estado", texto: "Enviando…" }));
    else if (!["completed", "failed", "cancelled"].includes(m.estado)) {
      /** @type {Node[]} */
      const acoes = [];
      if (m.plano?.esperandoVoce) {
        acoes.push(botao("Aprovar o plano", () => agir({ tipo: "aprovar_plano", missaoId: m.id, hash: m.plano.hash }), "botao principal", `Aprovar o plano: ${m.objetivo}`));
        acoes.push(botao("Recusar o plano", () => agir({ tipo: "recusar_plano", missaoId: m.id }), "botao", `Recusar o plano: ${m.objetivo}`));
      }
      if (m.estado === "blocked") {
        const teto = /teto de custo/.test(m.impedimento ?? "");
        const novo = Math.min(m.tetoCentavos * 2, 10000);
        acoes.push(
          teto
            ? botao(`Tentar de novo com até ${(novo / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}`, () => agir({ tipo: "tentar_de_novo", missaoId: m.id, novoTetoCentavos: novo }), "botao principal", `Tentar de novo: ${m.objetivo}`)
            : botao("Tentar de novo", () => agir({ tipo: "tentar_de_novo", missaoId: m.id }), "botao principal", `Tentar de novo: ${m.objetivo}`),
        );
      }
      acoes.push(botao("Cancelar", () => agir({ tipo: "cancelar_missao", missaoId: m.id }), "botao", `Cancelar a missão: ${m.objetivo}`));
      filhos.push(el("div", { classe: "acoes" }, acoes));
    }
    const recusa = ops.filter((o) => o.estado === "recusada" && "missaoId" in o.acao && /** @type {any} */ (o.acao).missaoId === m.id).sort((a, b) => b.criadaEm - a.criadaEm)[0];
    if (recusa?.resultado && !recusa.resultado.ok) filhos.push(el("p", { classe: "erro", texto: recusa.resultado.mensagem, atributos: { role: "alert" } }));
    itens.push(turnoConversa(m.objetivo, filhos, m.estado === "blocked" || m.estado === "failed"));
  }
  for (const op of novas) {
    if (op.acao.tipo !== "criar_missao") continue;
    const falha = op.estado === "recusada";
    const mensagem = falha && op.resultado && !op.resultado.ok ? op.resultado.mensagem : "Pedido. Enviando…";
    itens.push(turnoConversa(op.acao.objetivo, [el("p", { classe: falha ? "erro" : "resposta-situacao", texto: mensagem })], falha));
  }
  const scroll = $("conversa-scroll");
  const pertoDoFim = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120;
  $("conversa-vazia").hidden = itens.length > 0;
  $("missoes").replaceChildren(...itens);
  if (pertoDoFim) scroll.scrollTop = scroll.scrollHeight;


  // Gasto do mês (D21): o teto vale para todas as missões juntas.
  const g = painel.gastoDoMes;
  const gasto = $("gasto-mes");
  if (g) {
    gasto.textContent = g.esgotado
      ? `As missões já gastaram ${g.valor} este mês, o teto de ${g.teto}. Nenhuma tentativa nova começa até o mês virar.`
      : `Missões este mês: ${g.valor} de ${g.teto}.${g.aviso ? " Passou de 80% do teto do mês." : ""}`;
    gasto.className = g.aviso ? "impedimento" : "meta";
  }
  // "Pode usar": só os sistemas conectados (o mandato estreita, nunca amplia).
  const usar = /** @type {HTMLSelectElement} */ ($("m-usar"));
  const escolhido = usar.value;
  usar.replaceChildren(
    el("option", { texto: "Tudo o que está conectado", atributos: { value: "" } }),
    ...(painel.conexoes ?? []).filter((/** @type {any} */ c) => c.conectada).map((/** @type {any} */ c) => el("option", { texto: `Só ${c.nome}`, atributos: { value: c.id } })),
  );
  if ([...usar.options].some((o) => o.value === escolhido)) usar.value = escolhido;
  /** @type {HTMLInputElement} */ ($("m-conferir")).disabled = !usar.value;

  const campo = /** @type {HTMLInputElement} */ ($("i-texto"));
  if (document.activeElement !== campo) campo.value = painel.identificacao ?? "";
  $("sem-identificacao").hidden = !!painel.identificacao;
}

/** @param {any} a @param {boolean} jaContestada */
function itemAtividade(a, jaContestada) {
  /** @type {Node[]} */
  const filhos = [el("time", { texto: hora(a.quando), atributos: { datetime: a.quando } }), el("span", { texto: a.texto })];
  if (jaContestada) filhos.push(el("span", { classe: "selo", texto: "Contestada" }));
  else if (a.contestavel && contestando === a.seq) {
    const caixa = /** @type {HTMLTextAreaElement} */ (el("textarea", { atributos: { id: `motivo-${a.seq}`, maxlength: "1000", rows: "3", required: "" } }));
    const form = el("form", { classe: "formulario contestar" }, [
      el("label", { texto: "O que está errado?", atributos: { for: `motivo-${a.seq}` } }),
      caixa,
      el("div", { classe: "acoes" }, [
        el("button", { classe: "botao principal", texto: "Enviar contestação", atributos: { type: "submit" } }),
        botao("Cancelar", () => ((contestando = null), render()), "botao discreto"),
      ]),
    ]);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const motivo = caixa.value.trim();
      if (!motivo) return;
      contestando = null;
      void agir({ tipo: "contestar", seq: a.seq, motivo });
    });
    filhos.push(form);
    queueMicrotask(() => caixa.focus());
  } else if (a.contestavel) filhos.push(botao("Contestar", () => ((contestando = a.seq), render()), "botao discreto pequeno", `Contestar: ${a.texto}`));
  return el("li", { classe: `item ${a.tom}` }, filhos);
}

/** @param {Op[]} ops */
function renderAprendizado(ops) {
  const pendente = (/** @type {(o: Op) => boolean} */ f) => ops.some((o) => o.estado === "pendente" && f(o));
  $("categorias").replaceChildren(
    ...painel.aprendizado.categorias.map((/** @type {any} */ c) => {
      const enviando = pendente((o) => (o.acao.tipo === "ligar_aprendizado" || o.acao.tipo === "desligar_aprendizado") && o.acao.categoria === c.id);
      const nome = el("p", {}, [el("strong", { texto: c.nome }), c.sensivel ? document.createTextNode(" (dado sensível)") : null]);
      const estado = el("p", { classe: "meta", texto: enviando ? "Enviando…" : c.ligada ? "Ele pode aprender sobre isso." : "Ele não aprende sobre isso." });
      /** @type {Node} */
      let controle;
      if (enviando) controle = el("span");
      else if (c.ligada) controle = botao("Parar de aprender", () => agir({ tipo: "desligar_aprendizado", categoria: c.id }), "botao", `Parar de aprender sobre ${c.nome}`);
      else if (c.sensivel && confirmandoSensivel === c.id)
        controle = el("div", {}, [
          el("p", { classe: "ajuda", texto: `É um dado sensível. Confirme que o agente pode aprender sobre ${c.nome.toLowerCase()}.` }),
          el("div", { classe: "acoes" }, [
            botao("Sim, pode aprender", () => ((confirmandoSensivel = null), agir({ tipo: "ligar_aprendizado", categoria: c.id, especifico: true })), "botao principal"),
            botao("Não", () => ((confirmandoSensivel = null), render()), "botao discreto"),
          ]),
        ]);
      else
        controle = botao(
          "Deixar aprender",
          () => (c.sensivel ? ((confirmandoSensivel = c.id), render()) : agir({ tipo: "ligar_aprendizado", categoria: c.id })),
          "botao",
          `Deixar aprender sobre ${c.nome}`,
        );
      return el("li", { classe: "autorizacao" }, [nome, estado, controle]);
    }),
  );
  const apagando = new Set(ops.filter((o) => o.estado === "pendente" && o.acao.tipo === "esquecer").map((o) => /** @type {any} */ (o.acao).licaoId));
  const licoes = painel.aprendizado.licoes.filter((/** @type {any} */ l) => !apagando.has(l.id));
  $("licoes").replaceChildren(
    ...licoes.map((/** @type {any} */ l) =>
      el("li", { classe: "autorizacao" }, [
        el("p", { texto: l.texto }),
        el("p", { classe: "meta", texto: `${l.categoriaNome} · aprendido por ${l.agente} em ${new Date(l.quando).toLocaleDateString("pt-BR")}` }),
        botao("Apagar", () => agir({ tipo: "esquecer", licaoId: l.id }), "botao", `Apagar: ${l.texto}`),
      ]),
    ),
  );
  $("sem-licoes").hidden = licoes.length > 0;
}

/** @param {Op[]} ops */
function renderDados(ops) {
  const apagandoTudo = ops.some((o) => o.estado === "pendente" && o.acao.tipo === "apagar_tudo");
  /** @type {Node[]} */
  let apagar;
  if (apagandoTudo) apagar = [el("p", { classe: "estado", texto: "Apagando…" })];
  else if (confirmandoApagar)
    apagar = [
      el("p", { texto: "Isto apaga o que o agente aprendeu, esvazia o conteúdo dos pedidos, tira todas as autorizações e desliga todo o aprendizado. Não dá para desfazer." }),
      el("p", { classe: "ajuda", texto: "Fica guardado: o registro do que aconteceu (sem o conteúdo), o registro de que você tinha dado permissão e as suas contestações." }),
      el("div", { classe: "acoes" }, [
        botao("Sim, apagar tudo", () => ((confirmandoApagar = false), agir({ tipo: "apagar_tudo" })), "botao perigo"),
        botao("Não apagar", () => ((confirmandoApagar = false), render()), "botao discreto"),
      ]),
    ];
  else apagar = [botao("Apagar o que o OBEDIENT sabe sobre mim", () => ((confirmandoApagar = true), render()), "botao")];
  $("apagar").replaceChildren(...apagar);

  $("contestacoes").replaceChildren(
    ...painel.contestacoes.map((/** @type {any} */ c) =>
      el("li", { classe: "autorizacao" }, [
        el("p", { texto: c.motivo }),
        el("p", { classe: "meta", texto: `${c.status === "aberta" ? "Aberta" : "Respondida"} · ${new Date(c.quando).toLocaleDateString("pt-BR")}` }),
        c.resposta ? el("p", { texto: `Resposta: ${c.resposta}` }) : null,
      ]),
    ),
  );
  $("sem-contestacoes").hidden = painel.contestacoes.length > 0;
}

function renderParada(/** @type {Op[]} */ ops) {
  const caixa = $("parada");
  const ultima = ops.filter((o) => o.acao.tipo === "parar" || o.acao.tipo === "liberar").sort((a, b) => b.criadaEm - a.criadaEm)[0];
  const pendente = ultima?.estado === "pendente" ? ultima.acao.tipo : null;
  const p = painel.parada;
  /** @type {Node[]} */
  let conteudo;
  if (pendente === "parar" || (p && pendente !== "liberar")) {
    const desligados = (painel.acessos ?? []).some((/** @type {any} */ a) => a.estado === "desconectado" && a.desde && p && Math.abs(new Date(a.desde).getTime() - new Date(p.desde).getTime()) < 60_000);
    const titulo = pendente === "parar" && !p ? "Parada registrada" : "O agente está parado";
    const detalhe =
      pendente === "parar" && !p
        ? online
          ? "Enviando ao servidor…"
          : "Vai chegar ao servidor assim que este aparelho tiver internet. Enquanto isso, o agente ainda não sabe."
        : p.global
          ? `Parada geral do serviço desde ${hora(p.desde)}. Só o operador libera.`
          : `Desde ${hora(p.desde)}. Nada que ele pedir será feito até você liberar.${desligados ? ` Parar também desconectou sistemas: depois de liberar, conecte de novo em "Sistemas integrados".` : ""}`;
    conteudo = [el("p", { classe: "parada-titulo", texto: titulo }), el("p", { texto: detalhe })];
    if (p && !p.global && !pendente)
      conteudo.push(
        confirmandoLiberar
          ? el("div", { classe: "acoes" }, [
              botao("Sim, liberar o agente", () => agir({ tipo: "liberar" }).then(() => (confirmandoLiberar = false))),
              botao("Não, manter parado", () => ((confirmandoLiberar = false), render()), "botao discreto"),
            ])
          : botao("Liberar o agente", () => ((confirmandoLiberar = true), render()), "botao"),
      );
    caixa.className = "parada ativa";
  } else {
    const ligados = (painel.conexoes ?? []).filter((/** @type {any} */ c) => c.conectada).map((/** @type {any} */ c) => c.nome);
    const efeito = ligados.length ? `Pedidos esperando são cancelados e ele perde a conexão com ${ligados.join(", ")}; para voltar, você conecta de novo.` : "Pedidos esperando são cancelados.";
    const parar = botao("Parar", () => agir({ tipo: "parar" }), "botao parar", "Parar o agente agora");
    parar.title = `Parar o agente agora. ${efeito}`;
    parar.setAttribute("aria-describedby", "parada-efeito");
    conteudo = [parar, el("p", { classe: "visualmente-oculto", texto: efeito, atributos: { id: "parada-efeito" } })];
    if (pendente === "liberar") conteudo.unshift(el("p", { texto: "Liberação enviando…" }));
    caixa.className = "parada";
  }
  caixa.replaceChildren(...conteudo);
}

/** @param {any} c cartão do servidor @param {Op | undefined} op última ação local sobre ele */
function cartao(c, op) {
  const titulo = el("p", { classe: "cartao-titulo" }, [el("strong", { texto: c.agente }), document.createTextNode(" quer "), el("strong", { texto: c.acao }), document.createTextNode(` em ${c.sistema}`)]);
  const detalhes = el(
    "dl",
    { classe: "detalhes" },
    c.detalhes.flatMap((/** @type {{ campo: string, valor: string }} */ d) => [el("dt", { texto: d.campo }), el("dd", { texto: d.valor })]),
  );
  const meta = el("p", { classe: "meta" }, [el("span", { texto: c.motivo }), document.createTextNode(" · "), el("span", { texto: falta(c.venceEm) })]);
  const rotulo = `${c.acao} em ${c.sistema}`;
  /** @type {Node} */
  let rodape;
  if (op?.estado === "pendente") rodape = el("p", { classe: "estado", texto: op.acao.tipo === "aprovar" ? "Aprovado. Enviando…" : "Recusado. Enviando…" });
  else if (op?.estado === "feita") rodape = el("p", { classe: "estado bom", texto: op.acao.tipo === "aprovar" ? "Aprovado." : "Recusado." });
  else {
    const acoes = el("div", { classe: "acoes" }, [
      botao(c.exigeReautenticacao ? "Aprovar com passkey" : "Aprovar", () => aprovar(c), "botao principal", `Aprovar ${rotulo}`),
      botao("Recusar", () => agir({ tipo: "recusar", propostaId: c.id }), "botao", `Recusar ${rotulo}`),
    ]);
    rodape = el("div", {}, [
      op?.estado === "recusada" && op.resultado && !op.resultado.ok ? el("p", { classe: "erro", texto: op.resultado.mensagem, atributos: { role: "alert" } }) : null,
      c.exigeReautenticacao ? el("p", { classe: "ajuda", texto: "Ação sensível: o aparelho vai pedir para confirmar que é você." }) : null,
      acoes,
    ]);
  }
  return el("li", { classe: `cartao${c.exigeReautenticacao ? " sensivel" : ""}` }, [titulo, detalhes, meta, rodape]);
}

/** @param {any} a @param {Op | undefined} op */
function autorizacao(a, op) {
  const escopo = a.escopo;
  const limites = [
    a.semPerguntarAte ? `faz sozinho até risco ${a.semPerguntarAte}` : "sempre pergunta antes",
    `nunca acima de risco ${a.riscoMaximo}`,
    a.limiteDeValor !== null ? `até ${a.limiteDeValor.toLocaleString("pt-BR")}` : null,
    `vale até ${new Date(a.venceEm).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`,
    a.concedidaPeloOperador ? "dada pelo responsável pelo servidor, não por você" : null,
  ].filter(Boolean);
  const rodape =
    op?.estado === "pendente"
      ? el("p", { classe: "estado", texto: "Retirada. Enviando…" })
      : op?.estado === "recusada" && op.resultado && !op.resultado.ok
        ? el("p", { classe: "erro", texto: op.resultado.mensagem, atributos: { role: "alert" } })
        : botao("Tirar", () => agir({ tipo: "revogar", autorizacaoId: a.id }), "botao", `Tirar a autorização de ${a.agente} para ${escopo}`);
  return el("li", { classe: "autorizacao" }, [
    el("p", {}, [el("strong", { texto: a.agente }), document.createTextNode(` pode ${escopo}`)]),
    el("p", { classe: "meta", texto: `Para: ${a.finalidade}` }),
    el("p", { classe: "meta", texto: limites.join(" · ") }),
    rodape,
  ]);
}

// ---------------------------------------------------------------------------------------- ações

/** @param {import("./fila.js").Acao} acao */
async function agir(acao) {
  await fila.registrar(acao);
  await render();
  void drenar();
}

async function drenar() {
  const r = await fila.drenar();
  if (r.parouPor === "sessao") return mostrarEntrada("Entre de novo para enviar o que ficou na fila.");
  if (r.enviadas) await atualizar();
  else await render();
}

/** O aparelho confirma que é a pessoa (passkey). Lança erro se não deu. */
async function confirmarQueSouEu() {
  const o = await enviarJson("/api/reautenticar/opcoes");
  if (o.status !== 200) throw new Error(o.j.mensagem ?? "não deu para confirmar");
  const r = await enviarJson("/api/reautenticar", { resposta: await usar(o.j) });
  if (r.status !== 200) throw new Error(r.j.mensagem ?? "não deu para confirmar");
  painel.reautenticado = true;
}

/** Renovar dá autoridade ao agente: sempre confirma com a passkey, mesmo com a sessão recente. */
async function renovar(/** @type {string} */ autorizacaoId) {
  try {
    await confirmarQueSouEu();
  } catch {
    return avisar("Não deu para confirmar que é você. Nada foi renovado.");
  }
  await agir({ tipo: "renovar", autorizacaoId });
}

/** @param {any} c */
async function aprovar(c) {
  if (c.exigeReautenticacao && !painel.reautenticado) {
    if (!online) return avisar("Para aprovar uma ação sensível, este aparelho precisa de internet para confirmar que é você.");
    try {
      await confirmarQueSouEu();
    } catch {
      return avisar("Não deu para confirmar que é você. O pedido continua esperando.");
    }
  }
  await agir({ tipo: "aprovar", propostaId: c.id, hash: c.hash });
}

function avisar(/** @type {string} */ m) {
  $("conexao").textContent = m;
}

// --------------------------------------------------------------------------------------- painel

async function atualizar() {
  try {
    const r = await fetch("/api/painel", { credentials: "same-origin" });
    if (r.status === 401) return mostrarEntrada();
    if (!r.ok) throw new Error(String(r.status));
    painel = await r.json();
    painelDe = null;
    online = true;
    await copiaDoPainel.gravar(painel).catch(() => {});
    await fila.limpar();
  } catch {
    online = false;
    if (!painel) {
      const c = await copiaDoPainel.ler().catch(() => undefined);
      if (!c) return mostrarEntrada("Sem internet. Abra o app com internet uma vez para ele funcionar sem.");
      painel = c.painel;
      painelDe = c.em;
    }
  }
  mostrar("painel");
  await render();
}

function mostrarEntrada(/** @type {string} */ m = "") {
  mostrar("entrada");
  $("erro-entrada").textContent = m;
  if (!temPasskey()) $("erro-entrada").textContent = "Este navegador não tem passkey. Use um navegador atualizado.";
}

async function entrar() {
  $("erro-entrada").textContent = "";
  try {
    const o = await enviarJson("/api/entrar/opcoes");
    const r = await enviarJson("/api/entrar", { resposta: await usar(o.j) });
    if (r.status !== 200) throw new Error();
    await atualizar();
    void drenar();
  } catch {
    $("erro-entrada").textContent = "Não deu para entrar. Tente de novo, ou use o convite se este aparelho for novo.";
  }
}

async function convite(/** @type {SubmitEvent} */ ev) {
  ev.preventDefault();
  const codigo = /** @type {HTMLInputElement} */ ($("c-codigo")).value.trim();
  $("erro-entrada").textContent = "";
  try {
    const o = await enviarJson("/api/convite/opcoes", { codigo });
    if (o.status !== 200) throw new Error();
    const r = await enviarJson("/api/convite/concluir", { codigo, resposta: await criar(o.j) });
    if (r.status !== 200) throw new Error();
    await atualizar();
  } catch {
    $("erro-entrada").textContent = "Esse convite não serviu. Confira o código ou peça um novo.";
  }
}

async function sair() {
  await enviarJson("/api/sair").catch(() => {});
  await copiaDoPainel.apagar().catch(() => {});
  painel = null;
  history.replaceState(null, "", "/#conversa");
  dispatchEvent(new HashChangeEvent("hashchange"));
  mostrarEntrada();
}

// ----------------------------------------------------------------------------------------- início

$("b-entrar").addEventListener("click", entrar);
$("f-convite").addEventListener("submit", convite);
$("b-sair").addEventListener("click", sair);
$("f-missao").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const campo = /** @type {HTMLTextAreaElement} */ ($("m-objetivo"));
  const objetivo = campo.value.trim();
  if (!objetivo) return;
  const teto = Number(/** @type {HTMLSelectElement} */ ($("m-teto")).value);
  const usar = /** @type {HTMLSelectElement} */ ($("m-usar")).value;
  const dias = Number(/** @type {HTMLSelectElement} */ ($("m-prazo")).value);
  /** @type {{ ferramentas?: string[]; prazoFinalEm?: string }} */
  const mandato = {};
  if (usar) mandato.ferramentas = [`${usar}/*`];
  if (dias) mandato.prazoFinalEm = new Date(Date.now() + dias * 24 * 3_600_000).toISOString();
  // Critério de conclusão (M3): conferido pelo registro de passos, não pelo que o agente disser.
  const conferir = usar && /** @type {HTMLInputElement} */ ($("m-conferir")).checked;
  const planejar = /** @type {HTMLInputElement} */ ($("m-planejar")).checked;
  campo.value = "";
  $("conversa-scroll").scrollTop = $("conversa-scroll").scrollHeight;
  void agir({
    tipo: "criar_missao",
    objetivo,
    tetoCentavos: teto,
    ...(usar || dias ? { mandato } : {}),
    ...(conferir ? { criterios: [{ tipo: "ferramenta_ok", ferramenta: `${usar}/*` }] } : {}),
    ...(planejar ? { planejar: true } : {}),
  });
});
$("m-usar").addEventListener("change", () => {
  const conferir = /** @type {HTMLInputElement} */ ($("m-conferir"));
  conferir.disabled = !(/** @type {HTMLSelectElement} */ ($("m-usar")).value);
  if (conferir.disabled) conferir.checked = false;
});
$("f-identificacao").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const texto = /** @type {HTMLInputElement} */ ($("i-texto")).value.trim();
  if (texto.length >= 3) void agir({ tipo: "identificacao", texto });
});
addEventListener("online", () => {
  online = true;
  void drenar().then(atualizar);
});
addEventListener("offline", () => {
  online = false;
  void render();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void drenar().then(atualizar);
});
setInterval(() => {
  if (document.visibilityState === "visible") void drenar().then(atualizar);
}, 20000);

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
lerVoltaDoGoogle();
void atualizar().then(drenar);
