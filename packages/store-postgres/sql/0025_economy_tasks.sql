-- SPDX-License-Identifier: AGPL-3.0-only
create table if not exists obedient.economy_tasks (
 user_id text not null, tenant_id text not null, task_id text not null,
 priority integer not null, due_at bigint not null check(due_at >= 0),
 state text not null default 'queued' check(state in ('queued','claimed','completed')),
 claim_token text,
 primary key(user_id,tenant_id,task_id),
 check ((state='queued' and claim_token is null) or (state<>'queued' and claim_token is not null))
);
create index if not exists economy_tasks_queue on obedient.economy_tasks(user_id,tenant_id,priority desc,due_at,task_id) where state='queued';
alter table obedient.economy_tasks enable row level security;
alter table obedient.economy_tasks force row level security;
create policy economy_task_owner on obedient.economy_tasks to obedient_app
 using(user_id=obedient.current_user_id()) with check(user_id=obedient.current_user_id());
grant select,insert on obedient.economy_tasks to obedient_app;
grant update(state,claim_token) on obedient.economy_tasks to obedient_app;
