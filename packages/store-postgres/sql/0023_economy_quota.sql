-- SPDX-License-Identifier: AGPL-3.0-only
create table if not exists obedient.economy_quotas (
 user_id text not null, tenant_id text not null, model_id text not null,
 limit_units bigint not null check (limit_units between 0 and 9007199254740991),
 used_units bigint not null default 0 check (used_units between 0 and 9007199254740991),
 window_ms bigint not null check (window_ms between 1 and 9007199254740991),
 window_start bigint not null check (window_start between 0 and 9007199254740991),
 primary key(user_id,tenant_id,model_id)
);
create table if not exists obedient.economy_quota_holds (
 user_id text not null, tenant_id text not null, model_id text not null, reservation_id text not null,
 units bigint not null check (units between 0 and 9007199254740991),
 primary key(user_id,tenant_id,model_id,reservation_id),
 foreign key(user_id,tenant_id,model_id) references obedient.economy_quotas on delete cascade
);
alter table obedient.economy_quotas enable row level security;
alter table obedient.economy_quotas force row level security;
alter table obedient.economy_quota_holds enable row level security;
alter table obedient.economy_quota_holds force row level security;
drop policy if exists quota_owner on obedient.economy_quotas;
create policy quota_owner on obedient.economy_quotas to obedient_app using (user_id=obedient.current_user_id()) with check (user_id=obedient.current_user_id());
drop policy if exists quota_hold_owner on obedient.economy_quota_holds;
create policy quota_hold_owner on obedient.economy_quota_holds to obedient_app using (user_id=obedient.current_user_id()) with check (user_id=obedient.current_user_id());
grant select,insert,update on obedient.economy_quotas to obedient_app;
grant select,insert,delete on obedient.economy_quota_holds to obedient_app;
