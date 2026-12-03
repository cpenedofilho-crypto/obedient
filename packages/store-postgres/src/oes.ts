// SPDX-License-Identifier: AGPL-3.0-only

import type { Executor } from "./db.ts";

const MAX_INTERVALO_MS = 90 * 24 * 60 * 60 * 1000;

interface TotaisOes {
  encerradas: number | string;
  feitas: number | string;
  verificadas: number | string;
  canceladas: number | string;
}
interface TaxaOes {
  numerador: number;
  denominador: number;
  percentual: number | null;
}

const taxa = (numerador: number, denominador: number): TaxaOes => ({
  numerador,
  denominador,
  percentual: denominador ? Math.round(1000 * (numerador / denominador)) / 10 : null,
});

// Só uma linha por missão. Usa created_at (registro no outbox, indexado), não datas fornecidas pelo modelo.
// Não retorna identificadores, texto da missão, detalhes da evidência ou payload bruto.
const CONSULTA = `
with terminais as (
  select distinct on (entity_id) user_id, entity_id, type,
         case when entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           then entity_id::uuid end as mission_id,
         payload->>'desfecho' as desfecho, payload->>'tentativa' as tentativa, created_at
  from obedient.events
  where user_id = obedient.current_user_id()
    and source = 'obedient' and entity_type = 'mission'
    and type in ('mission.completed', 'mission.failed', 'mission.cancelled')
    and created_at >= $1 and created_at < $2
  order by entity_id, created_at desc, id desc
), contagem as (
  select count(*) filter (where t.type <> 'mission.cancelled') as encerradas,
         count(*) filter (where t.type = 'mission.completed' and t.desfecho = 'feito') as feitas,
         count(*) filter (
           where t.type = 'mission.completed' and t.desfecho = 'feito'
             and exists (
               select 1 from obedient.mission_evidence e
               where e.user_id = t.user_id and e.mission_id = t.mission_id
                 and e.tentativa::text = t.tentativa and e.criado_em <= t.created_at
                 and e.ok and nullif(trim(e.referencia), '') is not null
                 and e.tipo in ('ferramenta_ok','resultado_conforme','plano_completo','pull_request')
             )
         ) as verificadas,
         count(*) filter (where t.type = 'mission.cancelled') as canceladas
  from terminais t
)
select * from contagem
`;

/** Ler dentro de comoUsuario, com o usuário vindo da sessão autenticada; nunca recebe um usuário por parâmetro. */
export async function lerOesPiloto(tx: Executor, inicio: Date, fim: Date) {
  const intervalo = fim.getTime() - inicio.getTime();
  if (!Number.isFinite(intervalo) || intervalo <= 0 || intervalo > MAX_INTERVALO_MS) {
    throw new RangeError("Janela do OES deve ser positiva e de até 90 dias");
  }
  const { rows } = await tx.query<TotaisOes>(CONSULTA, [inicio, fim]);
  const r = rows[0];
  if (!r) throw new Error("Consulta do OES não retornou os agregados");
  const [encerradas, feitas, verificadas, canceladas] = [Number(r.encerradas), Number(r.feitas), Number(r.verificadas), Number(r.canceladas)] as const;
  if ([encerradas, feitas, verificadas, canceladas].some(n => !Number.isSafeInteger(n) || n < 0) ||
      verificadas > feitas || feitas > encerradas) throw new Error("Agregados inconsistentes no OES");
  return {
    versao: "oes-obedient-piloto-v1" as const,
    inicio: inicio.toISOString(),
    fimExclusivo: fim.toISOString(),
    conclusao: { ...taxa(feitas, encerradas), pesoProposto: 30 },
    conclusoesComProva: taxa(verificadas, feitas),
    canceladas,
    oes: null,
    status: encerradas ? "formula_incompleta" as const : "sem_amostra" as const,
  };
}
