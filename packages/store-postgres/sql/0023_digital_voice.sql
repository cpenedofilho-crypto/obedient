-- SPDX-License-Identifier: AGPL-3.0-only
-- Só uma referência de voz autorizada. Nenhum áudio, texto de fala ou credencial.
alter table obedient.digital_identities add column if not exists voice_ref text
  check (voice_ref ~ '^[A-Za-z0-9]{10,64}$');
