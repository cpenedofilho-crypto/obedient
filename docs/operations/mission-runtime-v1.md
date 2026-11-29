# Mission Runtime V1 — registro verificável

Estado em 29/11/2026: **implementação parcial, sem homologação**.

## Objetivo
Eliminar rodadas silenciosas e sem progresso em missões de engenharia, sem substituir o executor do OBEDIENT, sem ampliar grants, sem tocar na produção.

## Entrega desta rodada
- `packages/mission-engine/src/continuidade.ts`: decisão pura de continuidade.
- `packages/mission-engine/src/continuidade.test.ts`: cenários sintéticos declarados.
- `packages/mission-engine/src/index.ts`: exportação do contrato.
- Regra: CI falha prioriza correção; duas rodadas consecutivas sem evidência levam a diagnóstico; CI pendente não aprova publicação.

## Limites de segurança
A referência fornecida pelo agente **não é evidência validada por si só**. O executor futuro deve verificar links/SHAs no GitHub e executar autorização no Ethics Engine antes de cada efeito externo. Nenhuma permissão, deploy ou merge é concedido por este módulo.

## Próximos passos
1. Conferir CI do PR da branch e corrigir qualquer falha.
2. Persistir contadores e checkpoints no store existente, com identidade/tenant, locks, idempotência e testes Postgres; não criar armazenamento paralelo.
3. Conectar um adaptador de GitHub somente leitura para coletar status de HEAD e checks.
4. Exercitar piloto isolado: reinício, CI falha, duas rodadas sem progresso, aprovação negada, cancelamento e custo.

## Bloqueios conhecidos
- Nenhum teste foi considerado aprovado antes de a CI executar.
- O ambiente de homologação precisa ser validado antes de qualquer publicação.
- Implementação atual não é ainda um executor recorrente autônomo.

## Critério de conclusão
Contrato de continuidade integrado ao executor e ao banco existentes, testes reais e de falha verdes, políticas e revisão aprovadas, homologação isolada validada, evidências no PR. Sem isso, **não concluir** a missão.
