// SPDX-License-Identifier: AGPL-3.0-only
import { fetchSeguro } from "./fetch-seguro.ts";

const FONTE_BCB = "https://dadosabertos.bcb.gov.br/dataset/432-taxa-de-juros---meta-selic-definida-pelo-copom";
const FONTE_IBGE = "https://servicodados.ibge.gov.br/api/docs/localidades";
const ENDPOINT_BCB = "https://api.bcb.gov.br/dados/serie/bcdata.sgs.432/dados/ultimos/1?formato=json";
const BASE_IBGE = "https://servicodados.ibge.gov.br/api/v1/localidades/estados";
const UFS = Object.freeze({
  RO: 11, AC: 12, AM: 13, RR: 14, PA: 15, AP: 16, TO: 17, MA: 21, PI: 22, CE: 23,
  RN: 24, PB: 25, PE: 26, AL: 27, SE: 28, BA: 29, MG: 31, ES: 32, RJ: 33, SP: 35,
  PR: 41, SC: 42, RS: 43, MS: 50, MT: 51, GO: 52, DF: 53,
});

export type UFPublica = keyof typeof UFS;
export type ConsultaDadosPublicos = { tipo: "meta_selic" } | { tipo: "municipios_por_uf"; uf: UFPublica };
export type ResultadoDadosPublicos =
  | { tipo: "meta_selic"; fonte: string; data: string; percentualAoAno: number }
  | { tipo: "municipios_por_uf"; fonte: string; uf: UFPublica; municipios: { codigo: number; nome: string }[] };

export class ErroDadosPublicos extends Error {
  constructor(readonly motivo: "argumentos" | "transporte" | "http" | "conteudo" | "limite", readonly status?: number) {
    super(`consulta de dados públicos recusada: ${motivo}`);
    this.name = "ErroDadosPublicos";
  }
}
const falhar = (m: ErroDadosPublicos["motivo"]): never => { throw new ErroDadosPublicos(m); };
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

async function lerJson(consulta: typeof fetch, url: string, limite: number): Promise<unknown> {
  const signal = AbortSignal.timeout(8_000);
  let r: Response;
  try {
    r = await consulta(url, { method: "GET", headers: { accept: "application/json" }, redirect: "error", signal });
  } catch {
    return falhar("transporte");
  }
  try {
    if (!r.ok) throw new ErroDadosPublicos("http", r.status);
    if (!/^application\/json(?:\s*;|$)/i.test(r.headers.get("content-type") ?? "")) return falhar("conteudo");
    const tamanho = Number(r.headers.get("content-length") ?? "0");
    if (!Number.isSafeInteger(tamanho) || tamanho < 0 || tamanho > limite) return falhar("limite");
    if (!r.body) return falhar("conteudo");
    const reader = r.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        bytes += item.value.byteLength;
        if (bytes > limite) return falhar("limite");
        chunks.push(item.value);
      }
    } finally {
      try { void reader.cancel().catch(() => {}); } finally { reader.releaseLock(); }
    }
    try {
      const valor: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes)));
      return valor;
    } catch {
      return falhar("conteudo");
    }
  } catch (e) {
    if (e instanceof ErroDadosPublicos) throw e;
    return falhar("transporte");
  } finally {
    if (r.body && !r.body.locked) void r.body.cancel().catch(() => {});
  }
}

function dataIso(x: unknown): string {
  if (typeof x !== "string" || !/^\d{2}\/\d{2}\/\d{4}$/.test(x)) return falhar("conteudo");
  const [d, m, a] = x.split("/");
  const iso = `${a}-${m}-${d}`;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== iso) return falhar("conteudo");
  return iso;
}

/**
 * Transporte para operadores e testes de contrato. Não registra ferramenta nem concede permissão.
 * Um chamador futuro do agente deverá passar pelo Ethics Engine e reservar cota antes de invocar.
 */
export async function consultarDadosPublicos(p: ConsultaDadosPublicos, http: typeof fetch = fetchSeguro): Promise<ResultadoDadosPublicos> {
  if (!obj(p)) return falhar("argumentos");
  if (p.tipo === "meta_selic" && Object.keys(p).length === 1) {
    const v = await lerJson(http, ENDPOINT_BCB, 4096);
    if (!Array.isArray(v) || v.length !== 1 || !obj(v[0])) return falhar("conteudo");
    const d = v[0];
    if (typeof d.valor !== "string" || !/^\d{1,3}\.\d{1,6}$/.test(d.valor)) return falhar("conteudo");
    return { tipo: p.tipo, fonte: FONTE_BCB, data: dataIso(d.data), percentualAoAno: Number(d.valor) };
  }
  if (p.tipo !== "municipios_por_uf" || Object.keys(p).length !== 2 ||
      typeof p.uf !== "string" || !Object.hasOwn(UFS, p.uf)) return falhar("argumentos");

  const uf = p.uf;
  const prefixo = UFS[uf];
  const v = await lerJson(http, `${BASE_IBGE}/${uf}/municipios`, 2_000_000);
  if (!Array.isArray(v) || v.length < 1 || v.length > 900) return falhar("conteudo");
  const codigos = new Set<number>();
  const municipios = v.map(m => {
    if (!obj(m) || typeof m.id !== "number" || !Number.isSafeInteger(m.id) ||
        Math.floor(m.id / 100_000) !== prefixo || codigos.has(m.id) ||
        typeof m.nome !== "string" || !m.nome.trim() || m.nome.length > 128 ||
        /[\u0000-\u001f\u007f-\u009f]/.test(m.nome)) return falhar("conteudo");
    codigos.add(m.id);
    return { codigo: m.id, nome: m.nome };
  });
  return { tipo: p.tipo, fonte: FONTE_IBGE, uf, municipios };
}
