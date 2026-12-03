-- SPDX-License-Identifier: AGPL-3.0-only
-- Reserva de envio por missão. Não guarda telefone, nome ou corpo.
create table if not exists obedient.whatsapp_pilot_dispatches (
  user_id text not null,
  mission_id text not null references obedient.missions(id) on delete cascade,
  approval_id text not null,
  state text not null check (state in ('reservado','aceito','enviado','entregue','falhou','incerto')),
  primary key (user_id, mission_id)
);
alter table obedient.whatsapp_pilot_dispatches enable row level security;
alter table obedient.whatsapp_pilot_dispatches force row level security;
drop policy if exists whatsapp_pilot_own on obedient.whatsapp_pilot_dispatches;
create policy whatsapp_pilot_own on obedient.whatsapp_pilot_dispatches to obedient_app
  using (user_id = obedient.current_user_id()) with check (user_id = obedient.current_user_id());
revoke all on obedient.whatsapp_pilot_dispatches from public, obedient_auth, obedient_operator, obedient_app;
grant select, insert, delete on obedient.whatsapp_pilot_dispatches to obedient_app;
grant update (state) on obedient.whatsapp_pilot_dispatches to obedient_app;
