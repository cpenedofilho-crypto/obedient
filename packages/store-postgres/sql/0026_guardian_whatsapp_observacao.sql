-- SPDX-License-Identifier: AGPL-3.0-only
-- Índice estreito para a janela móvel. Não armazena corpo, destino ou credenciais.
create index if not exists audit_guardian_whatsapp_janela
  on obedient.audit_log (user_id, (entry->>'event'), (entry->>'at'))
  where entry->>'event' = 'guardian.whatsapp.rajada'
    or (entry->>'event' = 'proposal.execute' and entry->>'systemId' = 'whatsapp_piloto'
      and entry->>'tool' = 'whatsapp_piloto.enviar' and entry->>'outcome' = 'executed');
