-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 Cláudio Penedo.
--
-- Antiestagnação (Autonomous Loop Engine V1). Idempotente.
--
--   • missions.estrategia: a abordagem da tentativa, de uma lista FECHADA (a mesma do código,
--     ESTRATEGIAS_AUTORIZADAS). Trocar de estratégia muda só a instrução do agente: as ferramentas,
--     os grants, o mandato e o teto de custo são os mesmos;
--   • missions.historico_estrategia: uma entrada por falha passageira, {estrategia, evidencia}. A
--     evidência é o hash dos EFEITOS NOVOS que o banco viu naquela tentativa (passos de escrita
--     concluídos, por ferramenta e hash dos argumentos, e tarefas do plano marcadas feitas), nunca o
--     que o modelo disse. Leitura não é progresso; repetir o mesmo efeito também não. Sem conteúdo da
--     pessoa: só nomes de estratégia e hashes.

alter table obedient.missions add column if not exists estrategia text not null default 'direta';
alter table obedient.missions add column if not exists historico_estrategia jsonb not null default '[]'::jsonb;
do $$
begin
  if not exists (select from pg_constraint where conname = 'missions_estrategia_conhecida') then
    alter table obedient.missions add constraint missions_estrategia_conhecida check (estrategia in ('direta', 'diagnosticar', 'decompor'));
  end if;
  if not exists (select from pg_constraint where conname = 'missions_historico_estrategia_lista') then
    alter table obedient.missions add constraint missions_historico_estrategia_lista
      check (jsonb_typeof(historico_estrategia) = 'array' and jsonb_array_length(historico_estrategia) <= 50);
  end if;
end $$;
grant update (estrategia, historico_estrategia) on obedient.missions to obedient_app;
