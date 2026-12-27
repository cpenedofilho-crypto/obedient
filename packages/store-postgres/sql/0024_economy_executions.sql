-- SPDX-License-Identifier: AGPL-3.0-only
create table if not exists obedient.economy_executions (
 user_id text not null, tenant_id text not null, reservation_id text not null,
 model_id text not null, provider text not null, model_snapshot jsonb not null,
 state text not null default 'pending' check (state in ('pending','settled','released')),
 created_at timestamptz not null default now(),
 primary key(user_id,tenant_id,reservation_id)
);
alter table obedient.economy_executions enable row level security;
alter table obedient.economy_executions force row level security;
drop policy if exists economy_execution_owner on obedient.economy_executions;
create policy economy_execution_owner on obedient.economy_executions to obedient_app
 using(user_id=obedient.current_user_id()) with check(user_id=obedient.current_user_id());
grant select,insert on obedient.economy_executions to obedient_app;
grant update(state) on obedient.economy_executions to obedient_app;
