// SPDX-License-Identifier: AGPL-3.0-only
const ROTA = "/api/voz-digital";
const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const objetivo = /** @type {HTMLTextAreaElement} */ ($("m-objetivo"));
const ditar = /** @type {HTMLButtonElement} */ ($("voz-ditar"));
const ditadoStatus = $("voz-ditado-status");
const painel = $("voz-config");
const status = $("voz-status");
const ouvir = /** @type {HTMLButtonElement} */ ($("voz-ouvir"));
const escolher = /** @type {HTMLButtonElement} */ ($("voz-escolher"));
const audio = /** @type {HTMLAudioElement} */ ($("voz-audio"));
const audioRecibo = /** @type {HTMLAudioElement} */ ($("voz-recibo-audio"));
const statusRecibo = $("voz-recibo-status");
let pedidoRecibo = 0;
let gerandoRecibo = false;

/** @typedef {{lang: string, processLocally: boolean, continuous: boolean, interimResults: boolean, onresult: ((e: {results: ArrayLike<ArrayLike<{transcript: string}>>}) => void) | null, onerror: (() => void) | null, onend: (() => void) | null, start():void, abort():void}} Reconhecimento */
/** @typedef {{new(): Reconhecimento, available?: (o: {langs: string[], processLocally: boolean}) => Promise<string>}} Reconhecedor */
/** @type {Reconhecimento | null} */ let reconhecendo = null;
/** @type {number | undefined} */ let timer;
let sessao = 0;
let vinculo = "";
let ativa = false;
let disponivel = false;
let ocupado = false;
let preparando = false;

function pararDitado() {
  const r = reconhecendo;
  reconhecendo = null;
  clearTimeout(timer);
  if (r) try { r.abort(); } catch {}
  ditar.textContent = "Ditar no aparelho";
}
export function limparVoz() {
  sessao++;
  limparAudioRecibo();
  preparando = false;
  ditar.disabled = false;
  pararDitado();
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  audio.hidden = true;
  painel.hidden = true;
  status.textContent = "";
  ditadoStatus.textContent = "";
  vinculo = "";
  ativa = disponivel = ocupado = false;
}

function botoes() {
  ouvir.disabled = ocupado || !disponivel;
  escolher.disabled = ocupado || !disponivel;
  escolher.textContent = ativa ? "Desativar voz do Digital Self" : "Usar esta voz no Digital Self";
}

export async function carregarVoz() {
  const v = sessao;
  try {
    const r = await fetch(ROTA, { cache: "no-store" });
    if (!r.ok) { if (v === sessao) painel.hidden = true; return; }
    const dados = await r.json();
    if (v !== sessao) return;
    vinculo = dados.vinculo;
    ativa = dados.ativa === true;
    disponivel = dados.disponivel === true;
    $("voz-nome").textContent = dados.nome;
    painel.hidden = false;
    if (!disponivel) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audio.hidden = true;
      status.textContent = "Salve seu perfil no modo Digital Self antes de escolher a voz.";
    }
    botoes();
  } catch {
    if (v === sessao) painel.hidden = true;
  }
}

async function mudar(preview = false) {
  if (ocupado || !vinculo || !disponivel) return;
  const v = sessao;
  ocupado = true;
  botoes();
  status.textContent = preview ? "Gerando a prévia…" : "Salvando a escolha…";
  if (preview) { audio.pause(); audio.removeAttribute("src"); audio.load(); audio.hidden = true; }
  try {
    const r = await fetch(preview ? ROTA + "/previa" : ROTA, {
      method: "POST", cache: "no-store",
      headers: { "content-type": "application/json", "x-obedient": "1", "x-obedient-voz": vinculo },
      body: JSON.stringify({ acao: preview ? "ouvir_previa" : ativa ? "desativar" : "ativar" }),
    });
    if (!r.ok) throw new Error();
    const dado = await r.json();
    if (v !== sessao) return;
    if (preview) {
      audio.src = urlMp3(dado.mp3);
      audio.hidden = false;
      status.textContent = "Prévia pronta. Use o botão de reprodução abaixo.";
    } else {
      ativa = dado.ativa === true;
      if (!ativa) limparAudioRecibo();
      status.textContent = ativa ? "Voz vinculada à sua identidade digital." : "Voz desvinculada.";
    }
  } catch {
    if (v === sessao) status.textContent = "Não foi possível confirmar o pedido. Tente mais tarde.";
  } finally {
    if (v === sessao) { ocupado = false; botoes(); }
  }
}
/** @param {unknown} b64 */
function urlMp3(b64) {
  if (typeof b64 !== "string" || b64.length > 700_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Error();
  return "data:audio/mpeg;base64," + b64;
}

function limparAudioRecibo() {
  pedidoRecibo++;
  gerandoRecibo = false;
  audioRecibo.pause();
  audioRecibo.removeAttribute("src");
  audioRecibo.load();
  audioRecibo.hidden = true;
  statusRecibo.textContent = "";
}

/** @param {string} missaoId */
export async function ouvirReciboWhatsApp(missaoId) {
  if (gerandoRecibo) return;
  if (!ativa || !vinculo) {
    statusRecibo.textContent = "Ative a voz do Digital Self para ouvir. O comprovante em texto continua acima.";
    return;
  }
  limparAudioRecibo();
  const p = pedidoRecibo;
  gerandoRecibo = true;
  audio.pause();
  statusRecibo.textContent = "Buscando o comprovante atual…";
  try {
    const r = await fetch(ROTA + "/recibo", {
      method: "POST", cache: "no-store",
      headers: { "content-type": "application/json", "x-obedient": "1", "x-obedient-voz": vinculo },
      body: JSON.stringify({ missaoId }),
    });
    if (!r.ok) throw new Error();
    const dados = await r.json();
    if (p !== pedidoRecibo) return;
    audioRecibo.src = urlMp3(dados.mp3);
    audioRecibo.hidden = false;
    statusRecibo.textContent = "Comprovante em áudio pronto. Use o controle de reprodução.";
    audioRecibo.scrollIntoView({ block: "nearest" });
  } catch {
    if (p === pedidoRecibo) statusRecibo.textContent = "Não deu para carregar o áudio. Use o comprovante em texto.";
  } finally {
    if (p === pedidoRecibo) gerandoRecibo = false;
  }
}

ouvir.addEventListener("click", () => void mudar(true));
escolher.addEventListener("click", () => void mudar());
document.addEventListener("obedient:identidade-salva", () => { limparVoz(); void carregarVoz(); });

ditar.addEventListener("click", async () => {
  if (reconhecendo) { pararDitado(); ditadoStatus.textContent = "Ditado interrompido."; return; }
  if (preparando) return;
  const w = /** @type {{SpeechRecognition?: Reconhecedor, webkitSpeechRecognition?: Reconhecedor}} */ (/** @type {unknown} */ (window));
  const R = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  const alternativa = "Ditado local indisponível. Digite ou use o microfone do teclado.";
  if (!R?.available) { ditadoStatus.textContent = alternativa; return; }
  const v = sessao;
  preparando = true;
  ditar.disabled = true;
  try {
    const suporte = await R.available({ langs: ["pt-BR"], processLocally: true });
    if (v !== sessao || document.hidden) return;
    if (suporte !== "available") { ditadoStatus.textContent = alternativa; return; }
    const r = new R();
    if (!("processLocally" in r)) { ditadoStatus.textContent = alternativa; return; }
    r.lang = "pt-BR";
    r.processLocally = true;
    r.continuous = false;
    r.interimResults = false;
    r.onresult = (e) => {
      if (reconhecendo !== r) return;
      const texto = e.results[0]?.[0]?.transcript.trim();
      if (!texto) return;
      const proposto = [objetivo.value.trim(), texto].filter(Boolean).join(" ");
      if (objetivo.maxLength >= 0 && proposto.length > objetivo.maxLength) {
        ditadoStatus.textContent = "O ditado ultrapassou o limite. Encurte o objetivo e tente novamente.";
        return;
      }
      objetivo.value = proposto;
      ditadoStatus.textContent = "Ditado pronto. Revise o texto antes de pedir ao agente.";
    };
    r.onerror = () => { if (reconhecendo === r) { pararDitado(); ditadoStatus.textContent = alternativa; } };
    r.onend = () => { if (reconhecendo === r) { pararDitado(); if (ditadoStatus.textContent === "Escutando no aparelho…") ditadoStatus.textContent = "Não entendi. Tente de novo ou digite."; } };
    reconhecendo = r;
    r.start();
    ditar.textContent = "Parar ditado";
    ditadoStatus.textContent = "Escutando no aparelho…";
    timer = window.setTimeout(() => { pararDitado(); ditadoStatus.textContent = "O tempo do ditado acabou."; }, 20_000);
  } catch {
    if (v === sessao) { pararDitado(); ditadoStatus.textContent = alternativa; }
  } finally {
    if (v === sessao) { preparando = false; ditar.disabled = false; }
  }
});

window.addEventListener("pagehide", limparVoz);
window.addEventListener("pageshow", (ev) => {
  if (ev.persisted && !$("tela-painel").hidden) void carregarVoz();
});
document.addEventListener("visibilitychange", () => { if (document.hidden && reconhecendo) { pararDitado(); ditadoStatus.textContent = "Ditado interrompido."; } });
