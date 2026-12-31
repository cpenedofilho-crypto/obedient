# Agent Harness — OBEDIENT (incremento 1)

Auditoria do código em `ae40a9cec03c897625018ad807276a7e17dc93bd`. O harness é o conjunto de componentes que cerca o modelo; não é um novo modelo nem outro orquestrador. A UI continua sendo a conversa. Conexões, escopos, credenciais e políticas ficam no servidor.

| Camada | Fonte de verdade existente | Lacuna de homologação |
|---|---|---|
| Modelo | `modelo-anthropic`, `server/executor.ts` (planejador/executor, custo) | validar custo/fallback com orçamento aprovado |
| Memória longa | `memory`, `store-postgres/direitos.ts` e consentimento por categoria | provar recuperação/isolamento entre usuários após reinício |
| MCP | `integration-gateway`, `server/mcp-servidores.ts` e OAuth por pessoa | Ronda MEP em Preview com DB e identidade específicos de homologação; cliente Motor/Bia com contrato próprio |
| Loop durável | `agent-orchestrator`, `missions`, `server/agendador.ts`, checkpoints, backoff, evidências | prova ponta a ponta com reinício, prazo, orçamento e sem duplicação |
| Permissões | `policy-engine`, `ethics-engine`, grants, hash da aprovação, passkey e parada | nenhuma capacidade implícita; verificar revogação entre passos também na homologação |
| Isolamento | RLS, mandato por ambiente, Mobile/Desktop sintéticos, proteção MCP | isolamento lógico não é prova de sandbox real de Windows/Android/navegador |
| Orquestração | `mission-engine`, plano DAG, `a2a-client`, delegação por interseção | execução de tarefas independentes em paralelo ainda não comprovada; não criar outro scheduler |

## Fronteira de execução

Antes de iniciar uma ferramenta, inclusive depois de uma aprovação e entre ferramentas de uma mesma resposta do modelo, o executor confere novamente o teto de custo, prazo final/da tentativa, reserva ativa e ausência de escrita incerta. Após gravar o início de uma ferramenta externa, confere de novo antes de enviá-la. O Ethics Engine e a auditoria continuam obrigatórios. Se uma escrita expira sem resultado, nenhuma outra ferramenta é chamada naquela tentativa; a missão pede conferência. Isso não cancela uma requisição já emitida e não elimina a possibilidade de ultrapassar o teto por uma resposta de modelo (limitação descrita em `executor.md`).

Caso de regressão: a resposta do modelo que atingia o teto de R$0,50 (exemplo sintético) ainda disparava uma chamada de Agenda; agora não dispara. Testes adicionais cobrem prazo vencido enquanto o modelo pensa e duas escritas aprovadas na mesma rodada, a primeira incerta e a segunda não emitida. Nenhuma API real é chamada nesses testes.

## Contrato operacional entre sistemas

- OBEDIENT aceita a missão do usuário, registra objetivo, limites, escopos, critérios de aceite e identificador de correlação. Delega apenas a capacidade autorizada; não transfere memória pessoal automaticamente.
- Motor é autoridade para regras de negócio, roteamento, estado comercial, agendamento e deduplicação. Bia opera como agente comercial dentro dos limites do Motor; não altera sozinha preço, condições, identidade, consentimento nem permissões.
- Cada etapa informa identificador de missão/tarefa/correlação, escopo/ambiente, estado (pendente, em andamento, aguardando aprovação, concluído verificado, bloqueado, falhou, ou resultado incerto), evidência de fonte/execução, motivo verificável em caso de impedimento e contabilização de custo. O destino continua responsável por validar a identidade e autorização do pedido. Nenhum estado de sucesso é inferido do texto do modelo.
- É uma convenção de integração proposta, não uma API implementada nem um protocolo compartilhado já homologado. Adaptar os contratos tipados existentes antes de interligar serviços; não copiar dados de clientes para o agente pessoal. Não usar recusa de um serviço como justificativa para contorná-lo.

## Homologação mínima sem efeitos reais

1. **OBEDIENT/Ronda:** a missão "Prepare a comanda da próxima aula" usa somente MCP de leitura no Preview isolado, dados de teste, ficha publicada e bancadas confirmadas, resultado com evidência (kit) e link autorizado. Comparar com cálculo canônico do Ronda; simular interrupção/reinício; nenhum decremento/pedido/compra.
2. **Motor/Bia:** lead sintético, leitura de produto e contexto, definição de próxima ação, verificação contra catálogo/regra comercial, rascunho de resposta e recibo; testar recusa, timeout, duplicata, retomada e isolamento; nenhuma mensagem real, preço, reserva ou matrícula alterada.
3. Promover somente após CI/revisão, execução autenticada em homologação, prova de recuperação e aprovação explícita para produção. Medir missões verificadas, bloqueios corretamente explicados, duplicatas, custo e tempo, sem registrar conteúdo pessoal nos logs. Teste local não comprova produção nem uso no telefone.
