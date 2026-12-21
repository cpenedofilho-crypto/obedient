-- SPDX-License-Identifier: AGPL-3.0-only
create table if not exists obedient.economy_roi (
 user_id text not null, tenant_id text not null, outcome_id text not null,
 cost_micros bigint not null check(cost_micros >= 0),
 realized_value_micros bigint not null check(realized_value_micros >= 0),
 primary key(user_id,tenant_id,outcome_id)
);
alter table obedient.economy_roi enable row level security;
alter table obedient.economy_roi force row level security;
create policy economy_roi_owner on obedient.economy_roi to obedient_app
 using(user_id=obedient.current_user_id()) with check(user_id=obedient.current_user_id());
grant select,insert on obedient.economy_roi to obedient_app;
