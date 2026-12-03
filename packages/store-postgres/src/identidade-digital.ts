// SPDX-License-Identifier: AGPL-3.0-only
import type { Executor } from "./db.ts";

type Modo = "original" | "digital_self";
interface Linha {
  mode: Modo;
  name: string;
  avatar_rgb: Uint8Array | null;
  voice_ref: string | null;
  photo_consent_at: Date | string | null;
}
export type MudancaIdentidade =
  | { acao: "salvar"; modo: Modo; nome: string; foto?: Buffer }
  | { acao: "excluir" | "remover_foto" };

export async function lerIdentidadeDigital(tx: Executor, userId: string) {
  const { rows: [r] } = await tx.query<Linha>(
    "select mode, name, avatar_rgb, photo_consent_at, voice_ref from obedient.digital_identities where user_id = $1", [userId],
  );
  return r ? {
    modo: r.mode, nome: r.name, vozReferencia: r.voice_ref,
    avatarRgb: r.avatar_rgb ? Buffer.from(r.avatar_rgb).toString("base64") : null,
    consentimentoFotoEm: r.photo_consent_at ? new Date(r.photo_consent_at).toISOString() : null,
  } : { modo: "original" as const, nome: null, vozReferencia: null, avatarRgb: null, consentimentoFotoEm: null };
}

export async function alterarIdentidadeDigital(tx: Executor, userId: string, mudanca: MudancaIdentidade, agora: Date) {
  if (mudanca.acao === "excluir") return excluirIdentidadeDigital(tx, userId);
  if (mudanca.acao === "remover_foto") {
    await tx.query("update obedient.digital_identities set avatar_rgb = null, photo_consent_at = null where user_id = $1", [userId]);
    return;
  }
  if (mudanca.acao !== "salvar") return;
  await tx.query(`insert into obedient.digital_identities (user_id, mode, name, avatar_rgb, photo_consent_at)
    values ($1, $2, $3, $4, $5)
    on conflict (user_id) do update set mode = excluded.mode, name = excluded.name,
      voice_ref = case when excluded.mode = 'original' then null else digital_identities.voice_ref end,
      avatar_rgb = coalesce(excluded.avatar_rgb, digital_identities.avatar_rgb),
      photo_consent_at = coalesce(excluded.photo_consent_at, digital_identities.photo_consent_at)`,
    [userId, mudanca.modo, mudanca.nome, mudanca.foto ?? null, mudanca.foto ? agora : null]);
}

export async function excluirIdentidadeDigital(tx: Executor, userId: string) {
  await tx.query("delete from obedient.digital_identities where user_id = $1", [userId]);
}
