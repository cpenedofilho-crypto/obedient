// SPDX-License-Identifier: AGPL-3.0-only
const ROTA = "/api/identidade-digital";
const LADO = 96;
/** @typedef {{modo: "original" | "digital_self", nome: string | null, avatarRgb: string | null}} Perfil */

const form = /** @type {HTMLFormElement} */ (document.getElementById("f-identidade-digital"));
const modo = /** @type {HTMLSelectElement} */ (document.getElementById("d-modo"));
const nome = /** @type {HTMLInputElement} */ (document.getElementById("d-nome"));
const arquivo = /** @type {HTMLInputElement} */ (document.getElementById("d-foto"));
const consentimento = /** @type {HTMLInputElement} */ (document.getElementById("d-consentimento"));
const campos = /** @type {HTMLFieldSetElement} */ (document.getElementById("d-campos"));
const status = /** @type {HTMLElement} */ (document.getElementById("d-status"));
const label = /** @type {HTMLElement} */ (document.getElementById("d-nome-ativo"));
const painel = /** @type {HTMLElement} */ (document.getElementById("d-identidade-painel"));
const nomePainel = /** @type {HTMLElement} */ (document.getElementById("d-nome-painel"));
const retratoPainel = /** @type {HTMLCanvasElement} */ (document.getElementById("d-retrato-painel"));
const marca = /** @type {HTMLElement} */ (document.getElementById("d-marca-original"));
const retrato = /** @type {HTMLCanvasElement} */ (document.getElementById("d-retrato"));
const previa = /** @type {HTMLCanvasElement} */ (document.getElementById("d-previa"));
const excluir = /** @type {HTMLButtonElement} */ (document.getElementById("d-excluir"));
const removerFoto = /** @type {HTMLButtonElement} */ (document.getElementById("d-remover-foto"));

let versao = 0;
/** @type {string | null} */
let avatarNovo = null;
let ocupado = false;
let carregando = false;
let vinculo = "";

/** @param {HTMLCanvasElement} canvas @param {string | null} rgb */
function desenhar(canvas, rgb) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, LADO, LADO);
  canvas.hidden = !rgb;
  if (!rgb) return;
  const pixels = atob(rgb);
  if (pixels.length !== LADO * LADO * 3) { canvas.hidden = true; return; }
  const imagem = ctx.createImageData(LADO, LADO);
  for (let i = 0, j = 0; i < imagem.data.length; i += 4, j += 3) {
    imagem.data[i] = pixels.charCodeAt(j);
    imagem.data[i + 1] = pixels.charCodeAt(j + 1);
    imagem.data[i + 2] = pixels.charCodeAt(j + 2);
    imagem.data[i + 3] = 255;
  }
  ctx.putImageData(imagem, 0, 0);
}

/** @param {File} foto */
async function criarRetrato(foto) {
  if (foto.size > 8 * 1024 * 1024) throw new Error("foto grande");
  const cabecalho = Array.from(new Uint8Array(await foto.slice(0, 8).arrayBuffer())).join(",");
  if (!((foto.type === "image/png" && cabecalho === "137,80,78,71,13,10,26,10") ||
        (foto.type === "image/jpeg" && cabecalho.startsWith("255,216,255,")))) throw new Error("formato");
  const img = await createImageBitmap(foto);
  try {
    if (img.width * img.height > 40_000_000) throw new Error("resolução");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = LADO;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("canvas");
    const lado = Math.min(img.width, img.height);
    ctx.fillStyle = "#334155";
    ctx.fillRect(0, 0, LADO, LADO);
    ctx.drawImage(img, (img.width - lado) / 2, (img.height - lado) / 2, lado, lado, 0, 0, LADO, LADO);
    const { data } = ctx.getImageData(0, 0, LADO, LADO);
    let rgb = "";
    // Retrato em tons de prata/azul, com faixas discretas de luminosidade.
    for (let i = 0; i < data.length; i += 4) {
      const l = Math.round(((data[i] ?? 0) * .2126 + (data[i + 1] ?? 0) * .7152 + (data[i + 2] ?? 0) * .0722) / 16) * 16;
      rgb += String.fromCharCode(Math.round(20 + l * .87), Math.round(28 + l * .86), Math.round(49 + l * .80));
    }
    return btoa(rgb);
  } finally {
    img.close();
  }
}

function limparPrevia() {
  avatarNovo = null;
  arquivo.value = "";
  consentimento.checked = false;
  desenhar(previa, null);
}

/** @param {Perfil | null} perfil */
function mostrarPerfil(perfil) {
  limparPrevia();
  modo.value = perfil?.modo ?? "original";
  nome.value = perfil?.nome ?? "";
  removerFoto.hidden = !perfil?.avatarRgb;
  excluir.hidden = !perfil?.nome;
  const ativo = perfil?.modo === "digital_self";
  label.textContent = ativo ? (perfil.nome ?? "") + " · Digital Self" : "";
  label.hidden = !ativo;
  painel.hidden = !ativo;
  nomePainel.textContent = label.textContent;
  desenhar(retratoPainel, ativo ? perfil.avatarRgb : null);
  desenhar(retrato, ativo ? perfil.avatarRgb : null);
  marca.hidden = !retrato.hidden;
}

export function limparIdentidade() {
  versao++;
  ocupado = false;
  carregando = false;
  vinculo = "";
  mostrarPerfil(null);
  campos.disabled = true;
  status.textContent = "";
}

export async function carregarIdentidade() {
  // Atualizações do painel nunca descartam a edição de identidade em andamento.
  if (carregando || vinculo) return;
  carregando = true;
  const v = versao;
  try {
    const r = await fetch(ROTA, { cache: "no-store" });
    if (!r.ok) throw new Error();
    const p = await r.json();
    if (v !== versao) return;
    vinculo = p.vinculo;
    mostrarPerfil(p);
    campos.disabled = false;
  } catch {
    if (v === versao) status.textContent = "Identidade indisponível. Reabra o app com internet para tentar novamente.";
  } finally {
    if (v === versao) carregando = false;
  }
}

/** @param {Record<string, unknown>} mudanca */
async function salvar(mudanca) {
  if (ocupado || campos.disabled) return;
  const v = versao;
  ocupado = true;
  campos.disabled = true;
  status.textContent = "Salvando…";
  try {
    const r = await fetch(ROTA, { method: "POST", cache: "no-store",
      headers: { "content-type": "application/json", "x-obedient": "1", "x-obedient-identidade": vinculo }, body: JSON.stringify(mudanca) });
    if (r.status === 401 || r.status === 409) {
      if (v === versao) { limparIdentidade(); status.textContent = "Sua sessão mudou. Reabra o app antes de alterar o perfil."; }
      return;
    }
    if (!r.ok) throw new Error();
    const p = await r.json();
    if (v !== versao) return;
    mostrarPerfil(p);
    document.dispatchEvent(new Event("obedient:identidade-salva"));
    status.textContent = mudanca.acao === "excluir" ? "Identidade digital excluída." :
      mudanca.acao === "remover_foto" ? "Retrato removido." : "Identidade salva.";
  } catch {
    if (v === versao) status.textContent = "Não foi possível confirmar a alteração. Confira o estado antes de tentar novamente.";
  } finally {
    if (v === versao) { ocupado = false; campos.disabled = false; }
  }
}

arquivo.addEventListener("change", async () => {
  const f = arquivo.files?.[0];
  limparPrevia();
  if (!f) return;
  const v = versao;
  campos.disabled = true;
  try {
    const rgb = await criarRetrato(f);
    if (v !== versao) return;
    avatarNovo = rgb;
    desenhar(previa, rgb);
    modo.value = "digital_self";
    status.textContent = "Confira o retrato e autorize o uso para salvar.";
  } catch {
    if (v === versao) status.textContent = "Use uma foto JPG ou PNG de até 8 MB e 40 megapixels.";
  } finally {
    if (v === versao) campos.disabled = false;
  }
});
form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  if (modo.value === "original" && !nome.value.trim() && excluir.hidden) { status.textContent = "O OBEDIENT Original já está ativo."; return; }
  if (!nome.value.trim()) { status.textContent = "Digite o nome do avatar."; nome.focus(); return; }
  if (avatarNovo && modo.value === "digital_self" && !consentimento.checked) {
    status.textContent = "Autorize o uso do retrato para salvar."; consentimento.focus(); return;
  }
  void salvar({ acao: "salvar", modo: modo.value, nome: nome.value,
    ...(avatarNovo && modo.value === "digital_self" ? { avatarRgb: avatarNovo, consentimentoFoto: true } : {}) });
});
removerFoto.addEventListener("click", () => { if (confirm("Remover o retrato salvo?")) void salvar({ acao: "remover_foto" }); });
excluir.addEventListener("click", () => { if (confirm("Excluir nome e retrato e voltar ao OBEDIENT Original?")) void salvar({ acao: "excluir" }); });
window.addEventListener("pagehide", limparIdentidade);
window.addEventListener("pageshow", (ev) => {
  if (ev.persisted && !document.getElementById("tela-painel")?.hidden) void carregarIdentidade();
});
