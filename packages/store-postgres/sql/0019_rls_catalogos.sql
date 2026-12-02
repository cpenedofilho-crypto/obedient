-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 Cláudio Penedo.
--
-- RLS nas duas tabelas do schema que estavam sem (alerta do Supabase). Idempotente e sem nenhum DROP:
-- as políticas só são criadas quando faltam.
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
do $$
begin
  if not exists (select from pg_policies where schemaname = 'obedient' and tablename = 'mission_transitions' and policyname = 'mission_transitions_leitura') then
    create policy mission_transitions_leitura on obedient.mission_transitions for select using (true);
  end if;
end $$;

alter table obedient.schema_migrations enable row level security;
do $$
begin
  if not exists (select from pg_policies where schemaname = 'obedient' and tablename = 'schema_migrations' and policyname = 'schema_migrations_metricas') then
    create policy schema_migrations_metricas on obedient.schema_migrations for select to obedient_metrics using (true);
  end if;
end $$;
