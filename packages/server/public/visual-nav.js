// SPDX-License-Identifier: AGPL-3.0-only
// Navegação da conversa. A configuração e decisões são vistas separadas, não permissões.
// @ts-check
const $ = (/** @type {string} */ id) => document.getElementById(id);
const conversa = $("conversa");
const decisoes = $("decisoes-view");
const configuracoes = $("configuracoes-view");
const painel = $("tela-painel");
const linksConfig = new Set(["configuracoes", "t-conexoes", "t-autorizacoes", "t-atividade", "t-aprendizado", "t-dados", "t-preferencias"]);

/** @param {boolean} navegar */
function sincronizarVista(navegar = false) {
  let id = location.hash.slice(1);
  try { id = decodeURIComponent(id); } catch { id = ""; }
  const config = linksConfig.has(id);
  const decisao = id === "t-pedidos" || id === "decisoes";
  if (!conversa || !decisoes || !configuracoes || !painel) return;
  conversa.hidden = config || decisao;
  decisoes.hidden = !decisao;
  configuracoes.hidden = !config;
  painel.classList.toggle("obedient-view-conversa", !config && !decisao);
  if (navegar) {
    window.scrollTo(0, 0);
    const alvo = $(config ? (id === "configuracoes" ? "t-configuracoes" : id) : decisao ? "t-decisoes" : "m-objetivo");
    if (alvo) {
      if (!alvo.hasAttribute("tabindex") && alvo.tagName !== "TEXTAREA") alvo.tabIndex = -1;
      alvo.focus({ preventScroll: true });
      if (config && id !== "configuracoes") alvo.scrollIntoView({ block: "start" });
    }
  }
}

window.addEventListener("hashchange", () => sincronizarVista(true));
sincronizarVista();

const pedidos = $("pedidos");
function sincronizarDecisoes() {
  const n = pedidos?.children.length ?? 0;
  const atalho = $("decisoes-atalho");
  const contagem = $("decisoes-contagem");
  if (atalho && contagem) {
    atalho.hidden = n === 0;
    atalho.setAttribute("aria-label", n === 1 ? "1 decisão pendente" : `${n} decisões pendentes`);
    contagem.textContent = String(n);
  }
}
if (pedidos) new MutationObserver(sincronizarDecisoes).observe(pedidos, { childList: true });
sincronizarDecisoes();

const saudacao = $("saudacao");
if (saudacao) {
  const h = new Date().getHours();
  saudacao.textContent = h < 5 ? "Boa noite" : h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
}

function resumirOpcoes() {
  const usar = /** @type {HTMLSelectElement | null} */ ($("m-usar"));
  const prazo = /** @type {HTMLSelectElement | null} */ ($("m-prazo"));
  const teto = /** @type {HTMLSelectElement | null} */ ($("m-teto"));
  const plano = /** @type {HTMLInputElement | null} */ ($("m-planejar"));
  const conferir = /** @type {HTMLInputElement | null} */ ($("m-conferir"));
  const resumo = $("resumo-opcoes");
  const limite = $("limite-resumo");
  if (teto && limite) limite.textContent = `Limite por missão: ${teto.selectedOptions[0]?.textContent ?? "R$ 15,00"}`;
  if (!usar || !prazo || !plano || !conferir || !resumo) return;
  resumo.textContent = [usar.value ? usar.selectedOptions[0]?.textContent ?? "Sistema selecionado" : "Sistemas permitidos",
    prazo.selectedOptions[0]?.textContent ?? "Sem prazo", ...(plano.checked ? ["Revisar plano"] : []),
    ...(usar.value && conferir.checked ? ["Conferir uso"] : [])].join(" · ");
}
configuracoes?.addEventListener("change", resumirOpcoes);
const seletorSistemas = $("m-usar");
if (seletorSistemas) new MutationObserver(resumirOpcoes).observe(seletorSistemas, { childList: true });
resumirOpcoes();
