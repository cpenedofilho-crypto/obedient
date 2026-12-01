-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 Cláudio Penedo.
--
-- RLS nas duas tabelas do schema que estavam sem (alerta do Supabase). Idempotente.
--
--   • mission_transitions é o catálogo dos pares de estado permitidos (0009), sem dado de pessoa: o app
--     continua lendo tudo, agora por uma política explícita de leitura, e ninguém além do dono escreve;
--   • schema_migrations é do processo de migração (dono da tabela). Só obedient_metrics lê (nome e hash,
--     grant por coluna da 0013, usado pelo /ready): ele ganha uma política de leitura; nenhum outro papel
--     passa pela RLS, mesmo que um dia ganhe grant. Sem essa política, o /ready veria todas as
--     migrations como pendentes e o servidor sairia do ar (pego pelo teste de saúde).

-- Sem FORCE: o dono (migrações futuras que mexem no catálogo) segue como antes. A leitura vale para
-- todo papel porque o gatilho de troca de estado roda com o papel de quem troca (app, operador, parada).
alter table obedient.mission_transitions enable row level security;
drop policy if exists mission_transitions_leitura on obedient.mission_transitions;
create policy mission_transitions_leitura on obedient.mission_transitions for select using (true);

alter table obedient.schema_migrations enable row level security;
drop policy if exists schema_migrations_metricas on obedient.schema_migrations;
create policy schema_migrations_metricas on obedient.schema_migrations for select to obedient_metrics using (true);
