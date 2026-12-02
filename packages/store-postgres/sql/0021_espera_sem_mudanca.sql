-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 Cláudio Penedo.
--
-- Espera que não muda nada (Autonomous Loop Engine V1). Idempotente. A espera por outro sistema não
-- gasta tentativa; agora ela para a missão quando nem a situação lida lá nem o registro daqui mudam
-- por MAX_ESPERAS_SEM_MUDANCA esperas seguidas ou por 48 h (o limite é do código; o banco guarda o
-- estado e impede valor absurdo). espera_situacao é só um hash, sem conteúdo do outro sistema.

alter table obedient.missions add column if not exists espera_desde timestamptz;
alter table obedient.missions add column if not exists espera_situacao text;
alter table obedient.missions add column if not exists esperas_sem_mudanca integer not null default 0;
do $$
begin
  if not exists (select from pg_constraint where conname = 'missions_espera_situacao_hash') then
    alter table obedient.missions add constraint missions_espera_situacao_hash check (espera_situacao is null or espera_situacao ~ '^[0-9a-f]{64}$');
  end if;
  if not exists (select from pg_constraint where conname = 'missions_esperas_sem_mudanca_positiva') then
    alter table obedient.missions add constraint missions_esperas_sem_mudanca_positiva check (esperas_sem_mudanca >= 0);
  end if;
end $$;
grant update (espera_desde, espera_situacao, esperas_sem_mudanca) on obedient.missions to obedient_app;
