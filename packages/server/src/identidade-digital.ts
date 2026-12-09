// SPDX-License-Identifier: AGPL-3.0-only
import { ObedientError } from "@obedient/core";
import type { MudancaIdentidade } from "@obedient/store-postgres";

const invalido = () => new ObedientError("INVALID_PAYLOAD", "Configuração de identidade ou retrato inválido.");
const RGB_BYTES = 96 * 96 * 3;

/** Entrada limitada: pixels opacos e fixos, nunca arquivos, SVG, EXIF ou URL. */
export function lerMudancaIdentidade(raw: unknown): MudancaIdentidade {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalido();
  const o = raw as Record<string, unknown>;
  if (o.acao === "excluir" || o.acao === "remover_foto") {
    if (Object.keys(o).length !== 1) throw invalido();
    return { acao: o.acao };
  }
  if (o.acao !== "salvar" || (o.modo !== "original" && o.modo !== "digital_self") ||
      typeof o.nome !== "string" || Object.keys(o).some(k => !["acao", "modo", "nome", "avatarRgb", "consentimentoFoto"].includes(k))) throw invalido();
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(o.nome)) throw invalido();
  const nome = o.nome.normalize("NFC").trim();
  if (!nome || nome.length > 64) throw invalido();
  const dados: Extract<MudancaIdentidade, { acao: "salvar" }> = { acao: "salvar", modo: o.modo, nome };
  if (!Object.hasOwn(o, "avatarRgb") && !Object.hasOwn(o, "consentimentoFoto")) return dados;
  if (o.modo !== "digital_self" || o.consentimentoFoto !== true || typeof o.avatarRgb !== "string" ||
      o.avatarRgb.length !== RGB_BYTES * 4 / 3 || /[^A-Za-z0-9+/]/.test(o.avatarRgb)) throw invalido();
  const foto = Buffer.from(o.avatarRgb, "base64");
  if (foto.length !== RGB_BYTES) throw invalido();
  return { ...dados, foto };
}
