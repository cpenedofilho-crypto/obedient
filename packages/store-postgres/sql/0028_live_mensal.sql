-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 Cláudio Penedo.
--
-- OBEDIENT Live fora do piloto. Idempotente. Só troca duas regras da 0027:
--   • além do orçamento do piloto (um por pessoa, para sempre), existe um por pessoa e por MÊS, com o mês
--     no fim do tenant: live:<organização>:AAAA-MM. Trocar de organização não abre outro no mesmo mês;
--   • uma chamada incerta também se resolve quando o provedor confirma o uso DEPOIS (o servidor insiste no
--     encerramento). Antes, só a fatura digitada pelo operador resolvia.

create unique index if not exists live_um_piloto_por_pessoa on obedient.economy_budgets (user_id)
  where tenant_id like 'live:%' and tenant_id !~ ':[0-9]{4}-[0-9]{2}$';
create unique index if not exists live_um_orcamento_por_mes on obedient.economy_budgets (user_id, right(tenant_id, 7))
  where tenant_id like 'live:%' and tenant_id ~ ':[0-9]{4}-[0-9]{2}$';
drop index if exists obedient.live_um_orcamento_por_pessoa;

create or replace function obedient.live_transicao() returns trigger language plpgsql
  set search_path = obedient, pg_temp as $$
begin
  if new.estado <> old.estado and not (
    (old.estado = 'despachada' and new.estado in ('ativa', 'encerrada', 'recusada', 'incerta')) or
    (old.estado = 'ativa' and new.estado in ('encerrada', 'incerta')) or
    (old.estado = 'incerta' and new.estado = 'encerrada'
      and (new.faturado_micros is not null or (new.confirmado_micros is not null and new.uso is not null)))
  ) then
    raise exception 'transição de chamada inválida: % para %', old.estado, new.estado;
  end if;
  return new;
end $$;
