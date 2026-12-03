-- SPDX-License-Identifier: AGPL-3.0-only
-- IDs do contato e da mensagem são HMACs, nunca números ou conteúdo.
alter table obedient.whatsapp_pilot_dispatches
  add column if not exists operation_key text,
  add column if not exists contact_key text,
  add column if not exists message_key text,
  add column if not exists webhook_key text,
  add column if not exists webhook_status text check (webhook_status in ('enviado','entregue','falhou'));
create unique index if not exists wa_pilot_operation on obedient.whatsapp_pilot_dispatches(user_id, operation_key);
grant update (operation_key, contact_key, message_key, webhook_key, webhook_status) on obedient.whatsapp_pilot_dispatches to obedient_app;

create table if not exists obedient.whatsapp_pilot_opt_in (
  user_id text not null,
  contact_key text not null,
  last_inbound timestamptz not null,
  allowed boolean not null,
  primary key(user_id, contact_key)
);
alter table obedient.whatsapp_pilot_opt_in enable row level security;
alter table obedient.whatsapp_pilot_opt_in force row level security;
drop policy if exists whatsapp_opt_in_own on obedient.whatsapp_pilot_opt_in;
create policy whatsapp_opt_in_own on obedient.whatsapp_pilot_opt_in to obedient_app
  using (user_id = obedient.current_user_id()) with check (user_id = obedient.current_user_id());
revoke all on obedient.whatsapp_pilot_opt_in from public, obedient_auth, obedient_operator, obedient_app;
grant select, insert, delete on obedient.whatsapp_pilot_opt_in to obedient_app;
grant update (last_inbound, allowed) on obedient.whatsapp_pilot_opt_in to obedient_app;
