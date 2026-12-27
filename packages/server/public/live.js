// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
// @ts-check
//
// A tela do OBEDIENT Live. Três regras:
//   1. microfone só ao iniciar, e câmera só depois do toque da pessoa E do sim do servidor;
//   2. na dúvida, desliga a mídia do aparelho primeiro e avisa depois. Quem encerra a cobrança é o
//      servidor, com ou sem esta página aberta;
//   3. uma chamada por liberação. Nada aqui tenta de novo sozinho.

import { usar } from "./passkey.js";

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const b = (/** @type {string} */ id) => /** @type {HTMLButtonElement} */ ($(id));
const aceite = /** @type {HTMLInputElement} */ ($("aceite"));
const voz = /** @type {HTMLAudioElement} */ ($("voz"));
const previa = /** @type {HTMLVideoElement} */ ($("previa"));
const quadro = /** @type {HTMLCanvasElement} */ ($("quadro"));

/**
 * @typedef {{ peer: RTCPeerConnection, inicio: number, aborto: AbortController, id: string | null, mic: MediaStream | null,
 *   video: RTCRtpTransceiver | null, fonte: MediaStream | null, qual: "camera" | "painel" | null, pronta: boolean, mexendo: boolean,
 *   fechando: boolean, conexaoMs: number | null, respostasMs: number[], relogios: number[], som: AudioContext | null, eventos: RTCDataChannel | null }} Chamada
 */
/** @type {Chamada | null} */
let atual = null;
/** @type {any} */
let estado = null;
/** @type {{ liberacao: string, hash: string, venceEm: string } | null} */
let liberada = null;
let ocupado = false;

/** @param {string} rota @param {unknown} [corpo] @param {{ manter?: boolean, sinal?: AbortSignal }} [o] */
async function pedir(rota, corpo = {}, o = {}) {
  const r = await fetch(`/api/live/${rota}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", "x-obedient": "1" },
    body: JSON.stringify(corpo),
    ...(o.manter ? { keepalive: true } : {}),
    ...(o.sinal ? { signal: o.sinal } : {}),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status !== 200) throw new Error(j.mensagem ?? "Não deu certo. Confira a internet.");
  return j;
}

const usd = (/** @type {number | null | undefined} */ micros) => (micros === null || micros === undefined ? "não confirmado" : `US$ ${(micros / 1e6).toLocaleString("pt-BR", { minimumFractionDigits: 3, maximumFractionDigits: 3 })}`);
const relogio = (/** @type {number} */ ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const situar = (/** @type {string} */ t) => void ($("status").textContent = t);
const errar = (/** @type {string} */ t) => void ($("erro").textContent = t);
const parar = (/** @type {MediaStream | null | undefined} */ s) => s?.getTracks().forEach((t) => t.stop());

// ------------------------------------------------------------------------------- painel fictício

let total = 20;
function desenhar() {
  const c = quadro.getContext("2d");
  if (!c) return;
  c.fillStyle = "#132945";
  c.fillRect(0, 0, 640, 310);
  c.fillStyle = "#fff";
  c.font = "bold 38px sans-serif";
  c.fillText("Pedido fictício", 42, 62);
  c.font = "bold 96px sans-serif";
  c.fillText(`R$ ${total}`, 42, 200);
  c.font = "30px sans-serif";
  c.fillText("Total a pagar", 42, 262);
  quadro.setAttribute("aria-label", `Pedido fictício de R$ ${total}`);
  b("trocar").textContent = `Mudar o total para R$ ${total === 20 ? 25 : 20}`;
}

// --------------------------------------------------------------------------------------- tela

const MOTIVOS = /** @type {Record<string, string>} */ ({
  pela_pessoa: "você encerrou",
  prazo: "chegou ao tempo máximo da chamada",
  sem_sinal_do_aparelho: "o aparelho parou de responder",
  autorizacao_retirada: "a autorização acabou ou foi retirada",
  controle_perdido: "o servidor perdeu o controle da chamada",
  encerrada_no_aparelho: "encerrada pelo aparelho",
});

function mostrar() {
  // O painel fictício é só do teste.
  const piloto = estado?.termos.orcamento === "piloto";
  $("fixo").hidden = !piloto;
  b("painel").hidden = !piloto;
  const emChamada = !!atual;
  $("antes").hidden = emChamada || !estado;
  $("durante").hidden = !emChamada;
  const venceu = !!liberada && new Date(liberada.venceEm) <= new Date();
  if (venceu) liberada = null;
  const livre = !!estado && !estado.impedimento && !ocupado && !emChamada && aceite.checked;
  b("liberar").disabled = !livre || !!liberada;
  b("iniciar").disabled = !livre || !liberada;
  const c = atual;
  const manda = !!c?.pronta && !c.fechando;
  b("mic").disabled = !manda;
  const podeVideo = manda && !c.mexendo && c.video?.currentDirection === "sendonly";
  for (const [id, qual, ligar, desligar] of /** @type {const} */ ([
    ["camera", "camera", "Ligar a câmera", "Desligar a câmera"],
    ["painel", "painel", "Mostrar o painel fictício", "Parar de mostrar o painel"],
  ])) {
    const ligada = c?.qual === qual;
    b(id).disabled = !podeVideo || (!!c?.qual && !ligada);
    b(id).setAttribute("aria-pressed", String(ligada));
    b(id).textContent = ligada ? desligar : ligar;
  }
  b("encerrar").disabled = !!c?.fechando;
}

/** @param {any} ch */
function mostrarResultado(ch) {
  $("depois").hidden = !ch;
  if (!ch) return;
  const linhas = [
    ["Como terminou", ch.estado === "incerta" ? "sem o consumo confirmado" : (MOTIVOS[ch.motivo] ?? "encerrada")],
    ["Custo estimado", usd(ch.estimadoMicros)],
    ["Custo confirmado", usd(ch.confirmadoMicros)],
    ...(ch.conexaoMs ? [["Conexão", `${(ch.conexaoMs / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s`]] : []),
    ...(ch.respostasMs?.length ? [["Tempo até a resposta", ch.respostasMs.map((/** @type {number} */ x) => `${(x / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s`).join(", ")]] : []),
  ];
  $("resultado").replaceChildren(
    ...linhas.map(([k, v]) => {
      const d = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = k ?? "";
      dd.textContent = v ?? "";
      d.append(dt, dd);
      return d;
    }),
  );
}

async function carregar() {
  const r = await fetch("/api/live/estado", { credentials: "same-origin", cache: "no-store" }).catch(() => null);
  if (r?.status === 401) {
    $("entrar").hidden = false;
    return situar("Entre no app com a sua passkey e volte aqui.");
  }
  if (r?.status !== 200) return situar("O modo ao vivo não está disponível para você neste servidor.");
  estado = await r.json();
  const t = estado.termos;
  $("condicoes").replaceChildren(
    ...[
      `Até ${t.duracao_maxima_s / 60} minutos por chamada, ou ${usd(t.custo_por_chamada_micros)}; o servidor encerra sozinho.`,
      `Teto de ${usd(t.custo_maximo_micros)} ${t.orcamento === "mensal" ? "por mês" : "para o teste inteiro"}. Restam ${usd(estado.orcamento?.disponivelMicros ?? 0)}.`,
      `Modelo ${t.modelo}, da ${t.destino}, sem acesso a nenhuma ferramenta.`,
      "Câmera desligada até você ligar. O OBEDIENT não grava áudio, vídeo nem transcrição.",
    ].map((texto) => Object.assign(document.createElement("li"), { textContent: texto })),
  );
  if (!atual) situar(estado.impedimento ?? "Pronto para liberar.");
  mostrar();
}

// ------------------------------------------------------------------------------------- chamada

async function liberar() {
  if (ocupado || liberada) return;
  ocupado = true;
  errar("");
  mostrar();
  try {
    // Sempre confirma na hora: liberar gasta dinheiro e abre o microfone para fora.
    const post = async (/** @type {string} */ url, /** @type {unknown} */ corpo) => {
      const r = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-obedient": "1" }, body: JSON.stringify(corpo) });
      if (r.status !== 200) throw new Error("Não deu para confirmar que é você.");
      return r.json();
    };
    await post("/api/reautenticar", { resposta: await usar(await post("/api/reautenticar/opcoes", {})) });
    liberada = await pedir("liberar", { aceito: aceite.checked, hash: estado.hash });
    situar("Liberada. Você tem 10 minutos para iniciar.");
  } catch (e) {
    errar(e instanceof DOMException ? "Não deu para confirmar que é você. Nada foi liberado." : /** @type {Error} */ (e).message);
  }
  ocupado = false;
  mostrar();
}

/** Desliga tudo o que é do aparelho. @param {Chamada} c @param {string} texto */
function soltar(c, texto) {
  if (atual !== c) return;
  atual = null;
  c.aborto.abort();
  for (const r of c.relogios) clearInterval(r);
  parar(c.mic);
  parar(c.fonte);
  c.peer.close();
  void c.som?.close().catch(() => {});
  voz.srcObject = null;
  previa.srcObject = null;
  previa.hidden = true;
  $("video-status").textContent = "Vídeo desligado.";
  situar(texto);
  mostrar();
}

/** @param {Chamada} c @param {string} texto */
async function encerrar(c, texto) {
  if (atual !== c || c.fechando) return;
  c.fechando = true;
  parar(c.mic);
  parar(c.fonte);
  situar("Encerrando. Microfone e câmera já desligados.");
  mostrar();
  const { id, conexaoMs, respostasMs } = c;
  /** @type {any} */
  let ch = null;
  if (id) {
    // O servidor espera a confirmação do provedor; a conexão de mídia fica de pé até lá.
    ch = await pedir("encerrar", { chamada: id }, { manter: true, sinal: AbortSignal.timeout(15_000) }).then((r) => r.chamada, () => null);
    // O servidor não respondeu ou não conseguiu confirmar: o aparelho manda a OpenAI encerrar, direto. É o único comando que ele tem.
    if ((!ch || ch.estado === "incerta") && c.eventos?.readyState === "open") {
      try {
        c.eventos.send(JSON.stringify({ type: "session.close" }));
        await new Promise((ok) => setTimeout(ok, 500));
      } catch {
        // a conexão também caiu: o servidor cuida
      }
    }
    if (conexaoMs !== null) void pedir("medidas", { chamada: id, conexaoMs, respostasMs }).catch(() => {});
  }
  soltar(c, texto);
  if (ch) mostrarResultado({ ...ch, conexaoMs, respostasMs });
  await carregar();
  situar(ch?.estado === "incerta" ? "Encerrada, mas sem o consumo confirmado. O servidor continua conferindo com a OpenAI; outra só começa depois disso." : texto);
}

/** @param {RTCPeerConnection} peer @param {AbortSignal} aborto @returns {Promise<void>} */
function esperarRede(peer, aborto) {
  return new Promise((ok, nao) => {
    const fim = (/** @type {Error | null} */ e) => {
      clearTimeout(r);
      peer.removeEventListener("icegatheringstatechange", ver);
      e ? nao(e) : ok();
    };
    const ver = () => peer.iceGatheringState === "complete" && fim(null);
    const r = setTimeout(() => fim(new Error("A rede demorou demais. Nada foi gasto.")), 7000);
    aborto.addEventListener("abort", () => fim(new Error("Chamada interrompida.")), { once: true });
    peer.addEventListener("icegatheringstatechange", ver);
    ver();
  });
}

/** Tempo entre a pessoa parar de falar e a voz do OBEDIENT começar, medido no aparelho. @param {Chamada} c @param {MediaStream} dele */
function medirRespostas(c, dele) {
  try {
    const som = (c.som = new AudioContext());
    const nivel = (/** @type {MediaStream} */ s) => {
      const a = som.createAnalyser();
      a.fftSize = 512;
      som.createMediaStreamSource(s).connect(a);
      const d = new Float32Array(a.fftSize);
      return () => (a.getFloatTimeDomainData(d), Math.sqrt(d.reduce((x, y) => x + y * y, 0) / d.length));
    };
    const eu = nivel(/** @type {MediaStream} */ (c.mic));
    const ele = nivel(dele);
    let falei = 0;
    let falouEm = 0;
    c.relogios.push(
      window.setInterval(() => {
        const t = performance.now();
        const eleFala = ele() > 0.01;
        if (eleFala) {
          // Só conta o começo de uma fala dele (400 ms de silêncio antes), depois de uma fala minha.
          if (falei && t - falouEm > 400 && c.respostasMs.length < 50) c.respostasMs.push(t - falei);
          falei = 0;
          falouEm = t;
        } else if (eu() > 0.03) falei = t;
      }, 40),
    );
  } catch {
    // sem medida: a chamada segue
  }
}

async function iniciar() {
  const l = liberada;
  if (atual || !l || !aceite.checked) return;
  errar("");
  $("depois").hidden = true;
  if (typeof RTCPeerConnection !== "function" || !navigator.mediaDevices?.getUserMedia) return errar("Este navegador não faz chamada de voz. Use o Chrome atualizado.");
  const codecs = RTCRtpSender.getCapabilities?.("video")?.codecs ?? [];
  const h264 = codecs.filter((x) => x.mimeType.toLowerCase() === "video/h264");
  if (!h264.length) return errar("Este aparelho não oferece vídeo H.264, que o modelo exige. Nada foi gasto.");
  /** @type {Chamada} */
  const c = { peer: new RTCPeerConnection(), inicio: performance.now(), aborto: new AbortController(), id: null, mic: null, video: null, fonte: null, qual: null, pronta: false, mexendo: false, fechando: false, conexaoMs: null, respostasMs: [], relogios: [], som: null, eventos: null };
  atual = c;
  situar("Pedindo o microfone…");
  $("tempo").textContent = "0:00";
  $("custo").textContent = usd(0);
  mostrar();
  try {
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
    if (atual !== c || c.fechando) return parar(mic);
    c.mic = mic;
    b("mic").textContent = "Microfone ligado";
    b("mic").setAttribute("aria-pressed", "true");
    for (const t of mic.getAudioTracks()) {
      c.peer.addTrack(t, mic);
      t.addEventListener("ended", () => void encerrar(c, "O microfone foi desligado, então a chamada acabou."), { once: true });
    }
    // O vídeo é negociado agora, sem câmera nenhuma: ligar depois não pede outra sessão.
    c.video = c.peer.addTransceiver("video", { direction: "sendonly" });
    c.video.setCodecPreferences?.([...h264, ...codecs.filter((x) => /rtx|red|ulpfec/i.test(x.mimeType))]);
    const eventos = (c.eventos = c.peer.createDataChannel("oai-events"));
    eventos.addEventListener("message", ({ data }) => {
      if (atual !== c || typeof data !== "string") return;
      let tipo;
      try {
        tipo = JSON.parse(data).type;
      } catch {
        return;
      }
      if (tipo === "session.started" && !c.pronta && !c.fechando) {
        c.pronta = true;
        c.conexaoMs = performance.now() - c.inicio;
        situar("Conectado. Pode falar.");
        mostrar();
      }
      if (tipo === "session.closed") void encerrar(c, "Chamada encerrada.");
    });
    c.peer.addEventListener("connectionstatechange", () => {
      if (["failed", "closed"].includes(c.peer.connectionState)) void encerrar(c, "A conexão caiu e a chamada foi encerrada.");
    });
    c.peer.addEventListener("track", ({ track }) => {
      if (atual !== c || c.fechando || track.kind !== "audio") return;
      const dele = new MediaStream([track]);
      voz.srcObject = dele;
      void voz.play().catch(() => {});
      medirRespostas(c, dele);
    });
    situar("Conectando…");
    await c.peer.setLocalDescription(await c.peer.createOffer());
    await esperarRede(c.peer, c.aborto.signal);
    if (atual !== c || c.fechando) return;
    // A liberação se gasta aqui, dê certo ou não.
    liberada = null;
    const r = await pedir("iniciar", { liberacao: l.liberacao, hash: l.hash, sdp: c.peer.localDescription?.sdp });
    c.id = r.chamada;
    if (atual !== c || c.fechando) return void pedir("encerrar", { chamada: r.chamada }, { manter: true }).catch(() => {});
    void acompanhar(c);
    await c.peer.setRemoteDescription({ type: "answer", sdp: r.sdp });
    mostrar();
  } catch (e) {
    const texto = e instanceof DOMException ? "O microfone não foi liberado. Nada foi gasto." : /** @type {Error} */ (e).message;
    if (c.id) await encerrar(c, "Não deu para completar a chamada.");
    else soltar(c, "A chamada não começou.");
    errar(texto);
    await carregar();
  }
}

/** Uma vez por segundo: diz ao servidor que este aparelho está aqui e mostra tempo e custo dele. @param {Chamada} c */
async function acompanhar(c) {
  let falhas = 0;
  while (atual === c && !c.fechando) {
    try {
      const s = await pedir("sinal", { chamada: c.id }, { sinal: AbortSignal.timeout(2500) });
      if (atual !== c || c.fechando) return;
      if (!s.ativa) return void encerrar(c, "Chamada encerrada.");
      falhas = 0;
      $("tempo").textContent = `${relogio(s.decorridoMs)} de ${relogio(s.decorridoMs + s.restaMs)}`;
      $("custo").textContent = usd(s.estimadoMicros);
    } catch {
      if (++falhas >= 2) return void encerrar(c, "O servidor parou de responder, então desliguei a chamada.");
    }
    await new Promise((ok) => setTimeout(ok, 1000));
  }
}

/** @param {Chamada} c */
async function desligarVideo(c) {
  if (atual !== c || !c.qual) return;
  const fonte = c.fonte;
  c.fonte = null;
  c.qual = null;
  c.mexendo = true;
  parar(fonte);
  previa.srcObject = null;
  previa.hidden = true;
  $("video-status").textContent = "Vídeo desligado.";
  mostrar();
  await c.video?.sender.replaceTrack(null).catch(() => {});
  await pedir("camera", { chamada: c.id, ligar: false }).catch(() => {});
  c.mexendo = false;
  mostrar();
}

/** @param {"camera" | "painel"} qual */
async function ligarVideo(qual) {
  const c = atual;
  if (!c?.pronta || c.fechando || c.mexendo || c.qual) return;
  c.mexendo = true;
  mostrar();
  /** @type {MediaStream | null} */
  let fonte = null;
  try {
    fonte = qual === "camera" ? await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false }) : quadro.captureStream(5);
    const [faixa] = fonte.getVideoTracks();
    if (!faixa) throw new Error("sem vídeo");
    // Nenhum quadro sai antes de o servidor registrar o consentimento.
    await pedir("camera", { chamada: c.id, ligar: true });
    if (atual !== c || c.fechando) return parar(fonte);
    c.fonte = fonte;
    c.qual = qual;
    await c.video?.sender.replaceTrack(faixa);
    faixa.addEventListener("ended", () => c.fonte === fonte && void desligarVideo(c), { once: true });
    previa.srcObject = fonte;
    previa.hidden = false;
    $("video-status").textContent = qual === "camera" ? "Câmera ligada: ele está vendo isto." : "Mostrando só o painel fictício.";
  } catch {
    parar(fonte);
    c.fonte = null;
    c.qual = null;
    if (atual === c) $("video-status").textContent = "O vídeo não foi ligado. A conversa continua por voz.";
  } finally {
    c.mexendo = false;
    mostrar();
  }
}

// ----------------------------------------------------------------------------------------- início

desenhar();
// O canvas parado não gera quadro novo: redesenhar mantém o painel fictício vivo no vídeo.
setInterval(() => atual?.qual === "painel" && desenhar(), 200);
b("trocar").addEventListener("click", () => {
  total = total === 20 ? 25 : 20;
  desenhar();
});
aceite.addEventListener("change", () => {
  if (!aceite.checked && atual) void encerrar(atual, "Você retirou o aceite, então a chamada acabou.");
  mostrar();
});
b("liberar").addEventListener("click", () => void liberar());
b("iniciar").addEventListener("click", () => void iniciar());
b("encerrar").addEventListener("click", () => atual && void encerrar(atual, "Chamada encerrada."));
b("mic").addEventListener("click", () => {
  const faixas = atual?.mic?.getAudioTracks() ?? [];
  const ligar = !faixas[0]?.enabled;
  for (const t of faixas) t.enabled = ligar;
  b("mic").textContent = ligar ? "Microfone ligado" : "Microfone desligado";
  b("mic").setAttribute("aria-pressed", String(ligar));
});
for (const qual of /** @type {const} */ (["camera", "painel"])) b(qual).addEventListener("click", () => void (atual?.qual === qual ? desligarVideo(atual) : ligarVideo(qual)));
// Fora da tela, nada continua ouvindo nem vendo.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && atual?.id) void encerrar(atual, "A chamada acabou porque você saiu da tela.");
});
addEventListener("pagehide", () => atual && void encerrar(atual, "Chamada encerrada."));
void carregar();
