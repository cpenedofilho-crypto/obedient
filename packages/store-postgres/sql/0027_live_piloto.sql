-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 Cláudio Penedo.
--
-- Piloto OBEDIENT Live (voz e visão ao vivo). Idempotente. O número pula 0023 a 0026, que são do
-- Intelligence Economy (PR #94); daqui só se usa a 0022 (orçamento e reserva).
--
-- Uma linha por chamada. O banco garante o que não pode depender do processo:
--   • uma autorização e um pedido aprovado servem para UMA chamada (chaves únicas);
--   • uma pessoa tem no máximo uma chamada em aberto. "incerta" conta como em aberto: enquanto o
--     consumo não for conciliado, não existe chamada nova;
--   • chamada terminada não volta a abrir;
--   • um orçamento de Live por pessoa (não dá para somar tetos trocando de organização).
-- Nunca guarda áudio, imagem, transcrição, SDP nem chave. O id da sessão no provedor fica só enquanto a
-- chamada está em aberto (é ele que permite encerrar depois de um reinício) e some no fechamento.

create table if not exists obedient.live_sessions (
  id text primary key,
  user_id text not null,
  tenant_id text not null check (length(tenant_id) between 1 and 128),
  grant_id text not null unique,
  proposal_id text not null unique,
  modelo text not null check (length(modelo) between 1 and 64),
  estado text not null check (estado in ('despachada', 'ativa', 'encerrada', 'recusada', 'incerta')),
  motivo text check (motivo is null or motivo ~ '^[a-z_]{1,40}$'),
  provider_session_id text check (provider_session_id is null or length(provider_session_id) between 1 and 256),
  provider_expira_em timestamptz,
  despachada_em timestamptz not null,
  ativa_em timestamptz,
  terminada_em timestamptz,
  camera_usada boolean not null default false,
  -- Três números que não se misturam: a conta do relógio daqui, o uso que o provedor confirmou ao
  -- fechar (com o preço mais caro) e o que veio na fatura, digitado por quem concilia.
  reservado_micros bigint not null check (reservado_micros > 0),
  estimado_micros bigint check (estimado_micros is null or estimado_micros >= 0),
  confirmado_micros bigint check (confirmado_micros is null or confirmado_micros >= 0),
  faturado_micros bigint check (faturado_micros is null or faturado_micros >= 0),
  uso jsonb check (uso is null or jsonb_typeof(uso) = 'object'),
  medidas jsonb check (medidas is null or jsonb_typeof(medidas) = 'object'),
  conciliada_em timestamptz,
  conciliada_por text,
  check ((estado in ('despachada', 'ativa')) = (terminada_em is null)),
  check (estado in ('despachada', 'ativa', 'incerta') or provider_session_id is null)
);

create unique index if not exists live_uma_em_aberto on obedient.live_sessions (user_id)
  where estado in ('despachada', 'ativa', 'incerta');
create unique index if not exists live_um_orcamento_por_pessoa on obedient.economy_budgets (user_id)
  where tenant_id like 'live:%';

create or replace function obedient.live_transicao() returns trigger language plpgsql
  set search_path = obedient, pg_temp as $$
begin
  if new.estado <> old.estado and not (
    (old.estado = 'despachada' and new.estado in ('ativa', 'encerrada', 'recusada', 'incerta')) or
    (old.estado = 'ativa' and new.estado in ('encerrada', 'incerta')) or
    (old.estado = 'incerta' and new.estado = 'encerrada' and new.faturado_micros is not null)
  ) then
    raise exception 'transição de chamada inválida: % para %', old.estado, new.estado;
  end if;
  return new;
end $$;
drop trigger if exists live_transicao on obedient.live_sessions;
create trigger live_transicao before update on obedient.live_sessions
  for each row execute function obedient.live_transicao();

alter table obedient.live_sessions enable row level security;
alter table obedient.live_sessions force row level security;
revoke all on obedient.live_sessions from public, obedient_app, obedient_operator, obedient_auth, obedient_eraser;
drop policy if exists live_owner on obedient.live_sessions;
create policy live_owner on obedient.live_sessions to obedient_app
  using (user_id = obedient.current_user_id())
  with check (user_id = obedient.current_user_id());
grant select, insert on obedient.live_sessions to obedient_app;
grant update (estado, motivo, provider_session_id, provider_expira_em, ativa_em, terminada_em, camera_usada,
  estimado_micros, confirmado_micros, faturado_micros, uso, medidas, conciliada_em, conciliada_por)
  on obedient.live_sessions to obedient_app;
