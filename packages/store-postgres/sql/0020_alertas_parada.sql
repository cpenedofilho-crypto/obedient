-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 Cláudio Penedo.
--
-- Missão parada em silêncio (Autonomous Loop Engine V1). Idempotente. Dois números novos em
-- obedient.metricas(), ainda só contagens somadas sobre todas as pessoas:
--
--   • devidas_atrasadas: missão que espera tentativa (created, planning, retrying, running) SEM reserva
--     e com a hora da tentativa vencida há mais de 15 min. O servidor está de pé, mas ninguém pega a
--     missão: o agendador parou. (Reserva vencida já tem o alerta reserva_vencida.)
--   • esperando_pessoa_24h: missão parada esperando a pessoa (blocked, waiting_approval) sem mudar há
--     mais de 24 h. Uma só já acende: antes, só 10 paradas ao mesmo tempo acendiam alguma coisa.

grant select (proxima_tentativa_em, atualizada_em) on obedient.missions to obedient_metrics;

create or replace function obedient.metricas(p_now timestamptz, p_inicio_mes timestamptz, p_teto_mes integer)
  returns jsonb
  language sql stable security definer
  set search_path = obedient, pg_temp
  as $$
  select jsonb_build_object(
    'missoes_por_estado', coalesce((select jsonb_object_agg(estado, n) from (select estado, count(*) as n from obedient.missions group by estado) e), '{}'::jsonb),
    'reservas_vencidas', (select count(*) from obedient.missions where estado in ('running', 'verifying') and reservada_ate is not null and reservada_ate < p_now),
    'devidas_atrasadas', (select count(*) from obedient.missions where estado in ('created', 'planning', 'retrying', 'running') and reservada_ate is null and proxima_tentativa_em < p_now - interval '15 minutes'),
    'esperando_pessoa_24h', (select count(*) from obedient.missions where estado in ('blocked', 'waiting_approval') and atualizada_em < p_now - interval '24 hours'),
    'aprovacoes_pendentes', (select count(*) from obedient.proposals where status = 'pending' and expires_at > p_now),
    'passos_24h_por_tipo', coalesce((select jsonb_object_agg(tipo, n) from (select tipo, count(*) as n from obedient.mission_steps where criado_em > p_now - interval '24 hours' group by tipo) t), '{}'::jsonb),
    'gasto_mes_centavos', (select coalesce(sum(centavos), 0) from obedient.mission_spend where em >= p_inicio_mes),
    'pessoas_no_teto_mes', (select count(*) from (select user_id from obedient.mission_spend where em >= p_inicio_mes group by user_id having sum(centavos) >= p_teto_mes) x),
    'parada_geral', exists (select 1 from obedient.emergency_stops where scope_key = 'global')
  )
$$;
alter function obedient.metricas(timestamptz, timestamptz, integer) owner to obedient_metrics;
revoke all on function obedient.metricas(timestamptz, timestamptz, integer) from public;
grant execute on function obedient.metricas(timestamptz, timestamptz, integer) to obedient_operator;
