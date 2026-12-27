-- SPDX-License-Identifier: AGPL-3.0-only
-- Intelligence Economy: atomic, tenant-scoped budget reservations. Owner migration only.
create table if not exists obedient.economy_budgets (
  user_id text not null,
  tenant_id text not null,
  limit_micros bigint not null check (limit_micros >= 0 and limit_micros <= 9007199254740991),
  spent_micros bigint not null default 0 check (spent_micros >= 0 and spent_micros <= 9007199254740991),
  primary key (user_id, tenant_id),
  check (length(tenant_id) between 1 and 128)
);

create table if not exists obedient.economy_reservations (
  user_id text not null,
  tenant_id text not null,
  reservation_id text not null,
  amount_micros bigint not null check (amount_micros >= 0 and amount_micros <= 9007199254740991),
  primary key (user_id, tenant_id, reservation_id),
  foreign key (user_id, tenant_id) references obedient.economy_budgets(user_id, tenant_id) on delete cascade,
  check (length(reservation_id) between 1 and 128)
);

alter table obedient.economy_budgets enable row level security;
alter table obedient.economy_budgets force row level security;
alter table obedient.economy_reservations enable row level security;
alter table obedient.economy_reservations force row level security;

drop policy if exists economy_budgets_owner on obedient.economy_budgets;
create policy economy_budgets_owner on obedient.economy_budgets to obedient_app
  using (user_id = obedient.current_user_id())
  with check (user_id = obedient.current_user_id());
drop policy if exists economy_reservations_owner on obedient.economy_reservations;
create policy economy_reservations_owner on obedient.economy_reservations to obedient_app
  using (user_id = obedient.current_user_id())
  with check (user_id = obedient.current_user_id());

grant select, insert, update, delete on obedient.economy_budgets to obedient_app;
grant select, insert, update, delete on obedient.economy_reservations to obedient_app;
