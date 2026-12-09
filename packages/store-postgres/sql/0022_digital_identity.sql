-- SPDX-License-Identifier: AGPL-3.0-only
-- Um perfil por pessoa. Apenas o retrato RGB já estilizado, sem arquivo original.
create table if not exists obedient.digital_identities (
  user_id text primary key,
  mode text not null check (mode in ('original', 'digital_self')),
  name text not null check (char_length(name) between 1 and 64),
  avatar_rgb bytea check (octet_length(avatar_rgb) = 27648),
  photo_consent_at timestamptz,
  check ((avatar_rgb is null) = (photo_consent_at is null))
);
alter table obedient.digital_identities enable row level security;
alter table obedient.digital_identities force row level security;
drop policy if exists digital_identity_own on obedient.digital_identities;
create policy digital_identity_own on obedient.digital_identities to obedient_app
  using (user_id = obedient.current_user_id()) with check (user_id = obedient.current_user_id());
revoke all on obedient.digital_identities from public, obedient_app, obedient_auth, obedient_operator;
grant select, insert, update, delete on obedient.digital_identities to obedient_app;
