# Autonomous Loop Engine V1: checkpoint

Documento de retomada do PR #80 (`feat/autonomous-loop-engine-v1`). Quem continuar este trabalho começa
por aqui. Só entra o que foi conferido: commit, teste rodado ou consulta feita.

## Estado atual (01/12/2026)

- **Base:** `main` em `e4a8311`. O PR estava 3 commits à frente, no HEAD `12104d1`, com a CI #239 verde.
- **Status: PARCIAL.** A antiestagnação está ligada ao executor real, a prova de conceito roda com o
  motor real, a entrada autenticada de eventos externos existe e a falha injetada durante a persistência
  está coberta. Ainda faltam a reação a eventos externos, que depende de decisão do dono, e a homologação
  isolada.
- **Produção e `main` não foram alteradas.** As migrations `0018` e `0019` não foram aplicadas em lugar
  nenhum fora dos bancos descartáveis de teste.

## O que já existia e foi reaproveitado (não refeito)

| Engine | Onde mora | O que já garante |
|---|---|---|
| Mission State | `packages/missions/src/index.ts` (`TRANSICOES`), gatilho da `0009` | Uma tabela de transições, conferida também no banco. Terminal não sai. Troca de estado atômica pela versão |
| Time / Recovery | `Missoes.reservar`/`concluir`, `processador.ts`, `agendador.ts`, `0007`/`0012` | Reserva com prazo e cerca. Intervalo crescente de 30 s a 1 h. Retomada depois da queda, com a interrupção registrada. Resultado tardio é descartado |
| Turn | `executor.ts` + `agent-orchestrator` | Registro de passos durável (`0008`). O início é gravado antes de cada chamada governada. Passo sem fim vira "incerto", e escrita incerta para a missão |
| Goal | plano (`plano.ts`, `0014`) | Tarefas em DAG, aprovação do plano pelo hash e "feito" só com todas as tarefas feitas |
| Evidence | `verificacao.ts`, `0010` | Missão termina passando por `verifying`, com as evidências gravadas. Afirmação do modelo não conta |
| Budget | teto por missão, teto do mês (D21), passos, tokens e prazo por tentativa | Conferido antes e depois de cada tentativa |
| Policy / Ethics | `ethics-engine`, mandato (`0011`), grants e consentimentos | Aprovação com passkey, revalidação na hora de executar, parada de emergência |
| Proactive (interno) | `event-bus` + `agendador.ts` | Entrega assinada, idempotente e com RLS dos eventos da própria missão |

## O que este PR acrescentou

1. **Antiestagnação no executor real** (commit `18e800b`):
   - `decidirEstrategia` passou a decidir em toda falha passageira, em `Missoes.concluir`, entre continuar, trocar de estratégia ou bloquear.
   - A lista de estratégias é fechada: `direta`, `diagnosticar` e `decompor`.
   - A evidência de progresso é calculada pelo **store**, a partir de `mission_steps` (escrita concluída, identificada por ferramenta e hash dos argumentos) e de `mission_tasks` (tarefa marcada feita), descontando o que já tinha acontecido antes. Leitura, falha e efeito repetido não contam. Nada do que o modelo ou o executor afirma entra na conta.
   - Trocar de estratégia muda só a instrução do agente e começa uma conversa nova. Ferramentas, grants, mandato e tetos continuam os mesmos.
   - "Tentar de novo", pela pessoa, zera a estratégia e o histórico.
   - Migration `0018`: o banco aceita só as três estratégias, e o histórico é uma lista de no máximo 50 entradas.
2. **RLS em `mission_transitions` e `schema_migrations`** (migration `0019`):
   - O catálogo de transições continua legível para todos os papéis, porque o gatilho de troca de estado roda com o papel de quem troca.
   - `schema_migrations` só é lida por `obedient_metrics`, pelo `/ready`. Sem a política dela, o `/ready` daria 503: o teste de saúde pegou isso antes do commit.
   - Diagnóstico corrigido: nenhuma das duas tabelas tem dado de pessoa. A mudança só fecha o alerta do Supabase.
3. **Prova de conceito com o motor real** (`packages/server/src/poc-loop.test.ts`).
4. **Entrada de eventos externos** (`packages/server/src/eventos-externos.ts`):
   - rota `POST /api/eventos/externos/<fonte>`;
   - assinatura HMAC-SHA256 de `<timestamp>.<corpo>` com o segredo da fonte, lido pelo nome da variável e comparado em tempo constante;
   - janela de 5 min contra replay tardio, e o mesmo id vira duplicado (sem gravar de novo) ou conflito pelo barramento;
   - escopo por fonte: só as pessoas que o dono listou para ela;
   - formato fechado, com o conteúdo entrando como dado (`metadata.nao_confiavel`);
   - não executa nada nem amplia poder;
   - configuração: `OBEDIENT_EVENTOS_EXTERNOS="<fonte>:<NOME_DA_VARIAVEL>:<pessoa>|<pessoa>"`. Sem ela, a rota não existe.

## Travas contra parar em silêncio e andar sem avançar (pedido de 01/12, ordem 5, 4, 1, 2, 3)

| # | Risco | O que foi feito | Teste |
|---|---|---|---|
| 5 | Agendador parado com o servidor vivo | Alerta `devidas_atrasadas`: missão devida, sem reserva, com a hora vencida há mais de 15 min (`0020`). O vigia já transforma o alerta em issue | `saude.test.ts` |
| 4 | Missão parada esperando a pessoa sem ninguém saber | Alerta `esperando_pessoa_um_dia`: `blocked` ou `waiting_approval` sem mudar há mais de 24 h. Uma missão já acende (`0020`) | `saude.test.ts` |
| 1 | Espera que dura dias sem nada mudar | A espera grava se algo mudou: efeito novo, ou hash diferente da situação devolvida pela ferramenta de status. Com 6 esperas seguidas sem mudança, ou 48 h, a missão para (`0021`) | `espera.test.ts` (5), `growth-os.test.ts` |
| 2 | Escritas novas que não levam ao objetivo | Com plano aprovado, só tarefa concluída conta como progresso | `missions/estagnacao.test.ts`, `store-postgres/estagnacao.test.ts` |
| 3 | Variar os argumentos escapa da trava de repetição | `sem_novidade`: mais de 6 leituras ou erros seguidos com resultado já visto encerram a tentativa como sem progresso. Escrita concluída zera a contagem | `rodada.test.ts` (4) |

Observações:
- A recomendação de que missão com várias tentativas ou com escrita **nasça com plano** é decisão de produto e não foi aplicada.
- A cópia travada do OBEDIENT que o Growth OS usa (`vendor/`) não foi atualizada. Isso é outro PR, no outro repositório.

## Prova de conceito

- **Ambiente:** PGlite no job `check` e Postgres 17 no job `postgres` da CI, com modelo roteirizado sintético.
- **Isolamento:** sem rede e sem dado real.
- **Comando:** `POC_LOG=1 node --import tsx --test packages/server/src/poc-loop.test.ts`

Saída de 01/12/2026, sem conteúdo de pessoa:

```
criada: estado=created tentativa=0/5 estrategia=direta historico=- tarefas_feitas=- cerca=0
plano proposto: estado=waiting_approval tentativa=1/5 estrategia=direta historico=- tarefas_feitas=- cerca=1
dependência fora do ar: estado=retrying tentativa=2/5 estrategia=direta historico=direta:nada tarefas_feitas=- cerca=2
falha proposital (estratégia trocada): estado=retrying tentativa=3/5 estrategia=diagnosticar historico=direta:nada,direta:nada tarefas_feitas=- cerca=3
processo caiu (resultado não concluído): estado=running tentativa=4/5 estrategia=diagnosticar historico=direta:nada,direta:nada tarefas_feitas=implementar cerca=4
retomada por outro processo: estado=completed tentativa=5/5 estrategia=diagnosticar historico=direta:nada,direta:nada tarefas_feitas=implementar,verificar cerca=5
trilha: mission.created → mission.plan_proposed → mission.plan_approved → mission.attempt_failed → mission.attempt_failed → mission.strategy_changed → mission.attempt_interrupted → mission.verifying → mission.feito → mission.result_discarded
```

O que o teste confere:
- a estratégia nova chega à instrução do agente;
- `implementar` continua gravada com a tentativa 4, mesmo que o agente a marque de novo na 5;
- `plano_completo` dá "2 de 2", e todas as evidências estão ok;
- o resultado tardio do processo que caiu é descartado.

## Os 12 cenários obrigatórios

| # | Cenário | Teste | Situação |
|---|---|---|---|
| 1 | Avanço automático entre etapas | `executor.test.ts`: "aprovado, o agente recebe o plano como dado, marca as tarefas na ordem…"; prova de conceito | passa |
| 2 | Retry após falha temporária | `executor.test.ts`: "erro passageiro do modelo…"; `index.test.ts`: "tenta de novo só depois do intervalo…" | passa |
| 3 | Troca de estratégia após estagnação | `missions/estagnacao.test.ts` (9); `executor.test.ts`: "antiestagnação: …"; `store-postgres/estagnacao.test.ts` | passa (novo) |
| 4 | Retomada de checkpoint | `store-postgres/missoes.test.ts`: "a rodada sobrevive ao reinício…"; `executor.test.ts`: "pedido pendente sobrevive ao reinício…"; prova de conceito | passa |
| 5 | Conclusão mediante evidências verificadas | `executor.test.ts` (plano: "feito" só com todas as tarefas); `verificacao.test.ts`; prova de conceito | passa |
| 6 | Bloqueio de ação não autorizada | `executor.test.ts`: "aprovado, mas vencido, com grant revogado…"; `growth-os.test.ts`: "acima do teto do grant…"; suíte constitucional | passa |
| 7 | Deduplicação e idempotência | `event-bus/barramento.test.ts`: "idempotente: mesma chave e conteúdo…"; `growth-os.test.ts`: "a resposta da compra se perde…"; prova de conceito | passa |
| 8 | Respeito ao orçamento | `executor.test.ts`: "teto de custo: …", "teto do mês (D21)…"; `index.test.ts`: "teto de custo: conferido antes e depois…" | passa |
| 9 | Encerramento e cancelamento | `executor.test.ts`: "parar no meio da tentativa…"; `index.test.ts`: "cancelada no meio da tentativa…" | passa |
| 10 | Evento autenticado aceito e evento inválido recusado | `eventos-externos.test.ts` (8): assinado aceito uma vez; assinatura errada, segredo de outra fonte, corpo adulterado e fonte desconhecida dão 401; fora da janela; replay vira duplicado ou conflito; escopo; formato; instrução no evento não amplia nada | passa (novo) |
| 11 | Consistência após reinício do worker | `index.test.ts`: "reserva com prazo: o processo cai…"; `executor.test.ts`: "reserva tomada NO MEIO da tentativa…"; prova de conceito | passa |
| 12 | Independência entre missões e pessoas | `index.test.ts`: "uma pessoa não mexe na missão de outra"; `passos.test.ts` (RLS); `estagnacao.test.ts` (progresso de uma missão não conta para outra) | passa |

Testes complementares:
- **Evidência repetida e concorrência entre workers:** `estagnacao.test.ts`, "duas reservas ao mesmo tempo…".
- **Reserva vencida:** "reserva com prazo…".
- **Injeção de instrução:** "instrução escondida num resultado não vira ação" e "depois de ler conteúdo de outro sistema…".
- **Replay:** comprovante assinado e "aprovar: uma vez só…".
- **Revogação:** "aprovado, mas vencido, com grant revogado…".
- **Parada de emergência:** "parada de emergência cancela…".
- **Falha durante a persistência:** `missions/persistencia.test.ts`. O banco cai ao gravar a conclusão. A missão segue reservada, sem gravação pela metade, e é retomada depois do prazo com a interrupção registrada. O efeito não é refeito. Escolha conservadora: o efeito da tentativa que se perdeu não conta como progresso da tentativa seguinte.

## Regressão

- `npm run typecheck`: ok.
- `npm test` em 01/12, depois da `0019`: 779 testes, 778 passaram, 0 falharam, 1 foi pulado (só roda em Postgres real).
- `npm test` em 01/12, com os eventos externos: 787 testes, 786 passaram, 0 falharam, 1 foi pulado.
- `npm test` em 01/12, com as travas 5, 4, 1, 2 e 3: 801 testes, 800 passaram, 0 falharam, 1 foi pulado.
- `npm run licenses`: ok.

## Pendências reais

1. **Reação a eventos externos.** O evento já entra no barramento. Falta um consumidor que acorde uma missão existente da pessoa: hoje nenhum consome `integration.event.received`. Isso é decisão do dono: qual evento acorda qual missão.
2. **Homologação.** O OBEDIENT roda no Railway (não na Vercel), e não há ambiente comprovadamente isolado (D25 pendente). A validação foi local, com banco descartável.
3. **Migrations `0018` a `0021`:** aplicar só por ordem do dono (D23/D30), na ordem de sempre: migrar, depois publicar.
4. **CI do HEAD final:** conferir no PR.

## Próxima ação executável

Decisão do dono sobre a pendência 1 (qual evento externo acorda qual missão). Depois disso: o consumidor de `integration.event.received`, que só torna devida uma missão já existente da mesma pessoa e passa pelo Ethics Engine como qualquer tentativa.
