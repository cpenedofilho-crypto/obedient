// SPDX-License-Identifier: AGPL-3.0-only
//
// A tela do Live num Chromium de celular, com o servidor de verdade (passkey, Ethics Engine, orçamento,
// supervisão) e a OpenAI de mentira. O transporte WebRTC é SIMULADO: nenhuma mídia sai do navegador e
// nenhuma chamada é paga. Isto não é a homologação: voz, visão, latência e aparelho só na chamada real.

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { type Browser, type Page, chromium } from "playwright";
import { type Dev, subirDev } from "../packages/server/src/dev.ts";
import { problemaDaOferta } from "../packages/server/src/live.ts";

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
let dev: Dev;
let navegador: Browser;
let p: Page;
const erros: string[] = [];

/** Roda na página, antes de qualquer script dela. */
function simularMidia() {
  if (!navigator.mediaDevices) return; // about:blank
  const w = window as unknown as Record<string, any>;
  const v = (w.__v = { mic: 0, camera: 0, negarCamera: false, enviados: [] as (MediaStreamTrack | null)[], fechado: 0, trilhas: [] as MediaStreamTrack[], comandos: [] as string[], canal: null as any });
  navigator.mediaDevices.getUserMedia = async (c) => {
    let s: MediaStream;
    if (c?.video) {
      v.camera++;
      if (v.negarCamera) throw new DOMException("negada", "NotAllowedError");
      const tela = document.createElement("canvas");
      tela.getContext("2d");
      s = tela.captureStream(5);
    } else {
      v.mic++;
      s = new AudioContext().createMediaStreamDestination().stream;
    }
    v.trilhas.push(...s.getTracks());
    return s;
  };
  const linhas = ["v=0", "s=-", "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=sendrecv", "m=video 9 UDP/TLS/RTP/SAVPF 102", "a=rtpmap:102 H264/90000", "a=sendonly", "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", ""];
  w.RTCRtpSender.getCapabilities = () => ({ codecs: [{ mimeType: "video/H264", clockRate: 90000 }], headerExtensions: [] });
  class Canal extends EventTarget {
    readyState = "open";
    send(dados: string) {
      v.comandos.push(dados);
    }
    emitir(type: string) {
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type }) }));
    }
  }
  w.RTCPeerConnection = class extends EventTarget {
    iceGatheringState = "complete";
    connectionState = "new";
    localDescription: unknown = null;
    addTrack() {}
    addTransceiver(tipo: string, o: { direction: string }) {
      if (tipo !== "video" || o.direction !== "sendonly") throw new Error("negociação errada");
      return { currentDirection: "sendonly", setCodecPreferences() {}, sender: { replaceTrack: async (t: MediaStreamTrack | null) => void v.enviados.push(t) } };
    }
    createDataChannel(nome: string) {
      if (nome !== "oai-events") throw new Error("canal errado");
      return (v.canal = new Canal());
    }
    createOffer = async () => ({ type: "offer", sdp: linhas.join("\r\n") });
    async setLocalDescription(d: unknown) {
      this.localDescription = d;
    }
    async setRemoteDescription(d: { sdp: string }) {
      if (!d.sdp.includes("resposta-falsa")) throw new Error("resposta errada");
      v.canal.emitir("session.started");
    }
    close() {
      v.fechado++;
    }
  };
}
const v = <T>(f: string) => p.evaluate(`(() => { const v = window.__v; return ${f}; })()`) as Promise<T>;
const botao = (nome: string) => p.getByRole("button", { name: nome, exact: true });
async function axe() {
  await p.addScriptTag({ content: AXE });
  return p.evaluate(async () => {
    const r = await (window as unknown as { axe: { run(): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe.run();
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
}
async function comecar() {
  await p.goto(`${dev.url}/live.html`);
  await p.getByText("Pronto para liberar.").waitFor();
  await p.getByRole("checkbox").check();
  await botao("Liberar uma chamada").click();
  await p.getByText("Liberada. Você tem 10 minutos para iniciar.").waitFor();
  await botao("Iniciar chamada").click();
  await p.waitForFunction(() => /Conectado/.test(document.getElementById("status")!.textContent!) || document.getElementById("erro")!.textContent);
  assert.deepEqual([await p.locator("#status").textContent(), await p.locator("#erro").textContent()], ["Conectado. Pode falar.", ""]);
}

before(async () => {
  dev = await subirDev(0, "ana.praca", { live: { semSinalMs: 4_000 } });
  navegador = await chromium.launch();
  const ctx = await navegador.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: "pt-BR", bypassCSP: true });
  p = await ctx.newPage();
  p.on("pageerror", (e) => erros.push(e.message));
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
});
after(async () => {
  await navegador?.close();
  await dev?.fechar();
});

describe("Live no celular (transporte simulado)", () => {
  it("a oferta de um Chromium de verdade passa na conferência do servidor (trocado só o codec)", async () => {
    await p.goto(dev.url);
    const sdp = await p.evaluate(async () => {
      const peer = new RTCPeerConnection();
      peer.addTrack(new AudioContext().createMediaStreamDestination().stream.getAudioTracks()[0]!);
      peer.addTransceiver("video", { direction: "sendonly" });
      peer.createDataChannel("oai-events");
      const o = await peer.createOffer();
      peer.close();
      return o.sdp!;
    });
    // O Chromium do teste pode não trazer H.264 (licença); o Chrome do Android traz. O resto é real.
    assert.equal(problemaDaOferta(sdp.replace(/VP8\/90000/, "H264/90000")), null);
  });

  it("sem entrar, a tela manda para o app; depois, o atalho aparece no menu", async () => {
    // O tsx embrulha funções nomeadas em __name(), que não existe dentro da página.
    await p.addInitScript({ content: `(() => { const __name = (f) => f; (${simularMidia})(); })()` });
    await p.goto(`${dev.url}/live.html`);
    await p.getByText("Entre no app com a sua passkey").waitFor();
    await p.goto(dev.url);
    await p.getByText("Tenho um convite").click();
    await p.getByLabel("Código do convite").fill(dev.convite);
    await botao("Cadastrar este aparelho").click();
    await p.locator("#tela-painel").waitFor();
    await p.waitForFunction(() => !document.getElementById("live-atalho")!.hidden);
  });

  it("nada liga antes do aceite e da liberação com passkey", async () => {
    await p.goto(`${dev.url}/live.html`);
    await p.getByText("Pronto para liberar.").waitFor();
    assert.ok(await botao("Liberar uma chamada").isDisabled());
    assert.ok(await botao("Iniciar chamada").isDisabled());
    assert.deepEqual(await axe(), []);
    await p.getByRole("checkbox").check();
    assert.ok(await botao("Iniciar chamada").isDisabled());
    assert.equal(await v<number>("v.mic"), 0);
    assert.equal(dev.openai!.corpos.length, 0);
  });

  it("chamada inteira: câmera desligada por padrão, liga no toque, muda o painel, desliga e encerra", async () => {
    await comecar();
    assert.deepEqual(await v("[v.mic, v.camera, v.enviados.length]"), [1, 0, 0]);
    await p.getByText(/^US\$ 0,0\d+$/).first().waitFor();
    await p.getByText(/^0:0\d de 3:00$/).waitFor();
    assert.deepEqual(await axe(), []);
    const pequenos = await p.locator("button, input, a").evaluateAll((es) => es.filter((e) => (e as HTMLElement).offsetParent).map((e) => e.getBoundingClientRect()).filter((r) => r.height < 44 || r.width < 44).length);
    assert.equal(pequenos, 0);

    await botao("Ligar a câmera").click();
    await p.getByText("Câmera ligada: ele está vendo isto.").waitFor();
    assert.ok(await botao("Mostrar o painel fictício").isDisabled(), "uma fonte de vídeo por vez");
    await botao("Desligar a câmera").click();
    await p.getByText("Vídeo desligado.").waitFor();
    await botao("Mostrar o painel fictício").click();
    await p.getByText("Mostrando só o painel fictício.").waitFor();
    await botao("Mudar o total para R$ 25").click();
    await p.getByRole("img", { name: "Pedido fictício de R$ 25" }).waitFor();
    await botao("Parar de mostrar o painel").click();
    await p.getByText("Vídeo desligado.").waitFor();
    assert.deepEqual(await v("v.enviados.map((t) => t && t.readyState)"), ["ended", null, "ended", null]);
    await botao("Microfone ligado").click();
    assert.equal(await v<boolean>("v.trilhas[0].enabled"), false);

    await botao("Encerrar").click();
    await p.getByText("Custo confirmado").waitFor();
    await p.getByText("você encerrou").waitFor();
    assert.deepEqual(await v("[v.fechado, v.trilhas.every((t) => t.readyState === 'ended')]"), [1, true]);
    assert.equal(dev.openai!.corpos.length, 1);
    assert.equal(dev.openai!.abertas.size, 0);
    assert.deepEqual(dev.openai!.comandos.map((c) => c.type), [...Array(4).fill("session.instructions.append"), "session.close"]);
    assert.deepEqual(await axe(), []);
  });

  it("câmera negada: a conversa continua; fechar a página encerra no servidor", async () => {
    await comecar();
    await p.evaluate("window.__v.negarCamera = true");
    await botao("Ligar a câmera").click();
    await p.getByText("O vídeo não foi ligado. A conversa continua por voz.").waitFor();
    assert.equal(dev.openai!.abertas.size, 1);
    await p.goto("about:blank");
    for (let i = 0; i < 100 && dev.openai!.abertas.size; i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(dev.openai!.abertas.size, 0);
  });

  it("servidor sem responder ao encerrar: o aparelho manda o provedor encerrar, e o servidor encerra por falta de sinal", async () => {
    await comecar();
    await p.route("**/api/live/encerrar", (r) => r.abort());
    await botao("Encerrar").click();
    await p.waitForFunction("window.__v.fechado === 1");
    assert.deepEqual(await v("v.comandos"), ['{"type":"session.close"}']);
    await p.unroute("**/api/live/encerrar");
    for (let i = 0; i < 100 && dev.openai!.abertas.size; i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(dev.openai!.abertas.size, 0);
  });

  it("o orçamento mostra o gasto das três chamadas, e a página não teve erro", async () => {
    await p.goto(`${dev.url}/live.html`);
    await p.waitForFunction(() => !/Carregando/.test(document.getElementById("status")!.textContent ?? ""));
    const livre = await p.evaluate(async () => (await (await fetch("/api/live/estado")).json()).orcamento.disponivelMicros as number);
    assert.equal(livre, 1_000_000 - 3 * 17_500);
    assert.deepEqual(erros, []);
  });
});
