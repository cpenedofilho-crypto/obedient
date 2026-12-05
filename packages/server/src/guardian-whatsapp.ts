// SPDX-License-Identifier: AGPL-3.0-only
import type { Clock } from "@obedient/core";
import { CONSTITUTION_VERSION } from "@obedient/ethics-engine";
import { comoUsuario, motorNaTransacao, type Database } from "@obedient/store-postgres";
import { SISTEMA_WHATSAPP } from "./whatsapp-piloto.ts";

export const EVENTO_RAJADA_WHATSAPP = "guardian.whatsapp.rajada";
export const JANELA_RAJADA_MS = 5 * 60_000;
export const LIMIAR_RAJADA = 3;

export function observacaoWhatsAppAtiva(env: NodeJS.ProcessEnv, temPilotoMeta: boolean): boolean {
  return env.OBEDIENT_AMBIENTE === "homologacao" &&
    env.OBEDIENT_GUARDIAN_WHATSAPP === "observacao" && temPilotoMeta;
}

/** Observa metadados do motor, nunca chamadas ao WhatsApp ou mudanças de permissão. */
export async function observarRajadaWhatsApp(db: Database, titular: string, clock: Clock): Promise<boolean> {
  return comoUsuario(db, titular, async tx => {
    await tx.query("set local statement_timeout = '2s'");
    const trava = await tx.query<{ ok: boolean }>("select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as ok", [`guardian:whatsapp:v1:${titular}`]);
    if (!trava.rows[0]?.ok) return false;
    const agora = clock.now();
    const janela = [titular, new Date(agora.getTime() - JANELA_RAJADA_MS).toISOString(), agora.toISOString()];
    // ISO UTC gerado pelo AuditTrail; o intervalo (início, fim] evita repetir uma amostra expirada.
    const { rows } = await tx.query<{ total: number; recente: boolean }>(`
      select (select count(*)::int from (
        select distinct entry->>'proposalId' as proposta from obedient.audit_log
        where user_id = $1 and entry->>'event' = 'proposal.execute'
          and entry->>'systemId' = 'whatsapp_piloto' and entry->>'tool' = 'whatsapp_piloto.enviar'
          and entry->>'outcome' = 'executed' and entry->>'proposalId' is not null
          and entry->>'at' > $2 and entry->>'at' <= $3
        limit ${LIMIAR_RAJADA}
      ) e) as total,
      exists (select 1 from obedient.audit_log
        where user_id = $1 and entry->>'event' = 'guardian.whatsapp.rajada'
          and entry->>'at' > $2) as recente`, janela);
    if (!rows[0] || rows[0].recente || rows[0].total < LIMIAR_RAJADA) return false;
    await motorNaTransacao(tx, { clock: { now: () => agora } }).audit.record({
      userId: titular, actor: "system:guardian", event: EVENTO_RAJADA_WHATSAPP, outcome: "info",
      systemId: SISTEMA_WHATSAPP, constitutionVersion: CONSTITUTION_VERSION,
    });
    return true;
  });
}
