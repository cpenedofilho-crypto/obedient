# OBEDIENT — configuração de operador, conversa para o titular

A conversa é a interface principal. **Não** é um painel de integrações: a pessoa escreve a missão e recebe o que o motor realmente retornou, com status, impedimentos, custo e verificação. Cada solicitação cria uma missão isolada no motor já existente, sem inventar memória conversacional ou resultado. O histórico exibe as missões abertas e as últimas dez encerradas fornecidas pelo painel. Uma decisão pendente aparece como aviso discreto e abre a revisão original, inclusive passkey. O botão de parada continua acessível.

## Operação no backend

Use a configuração já existente, sem segundo registro de sistemas ou novo executor:

- Growth OS / Casa de IA: variáveis `OBEDIENT_GROWTH_OS_*`, A2A e autorização específica de leitura.
- Motor IGA/Bia, Recupera OS, Ronda/MEP, Repique: catálogo `OBEDIENT_MCP_SERVIDORES` quando houver endpoint Streamable HTTP autorizado, usuário e lista fechada de ferramentas. Consultar [Integrações](../architecture/integracoes.md) para contratos e OAuth do Recupera; não presumir que todos os endpoints já existem.
- Google: OAuth individual com cofre, escopos mínimos e consentimento da pessoa.
- Deploys: projetos explicitamente listados e leitura; não é autorização de deploy.

O inventário local de configuração usa os próprios parsers do runtime, sem rede, banco, grant, token impresso ou chamada de modelo:

```bash
node --import tsx packages/server/src/cli.ts configuracao verificar
```

`configurado` indica presença e forma local; não prova credenciais, acesso ou operação. `incompleto` ou `invalido` exige correção, `desligado` indica ausência. A saída só imprime identificadores de sistemas, modalidade e contagens, nunca URLs, usuários, token ou conteúdo. Código de retorno 1 comunica configuração incompleta/inválida.

Para preparar uma integração de máquina, configure a entrada JSON com o ID e URL **confirmados**, identidade do titular, ambiente de homologação, lista fechada de nomes de ferramentas confirmados, e o **nome** da variável de segredo (não o valor). Exemplo ilustrativo, não ativar em produção:

```json
[{"id":"motor_iga","nome":"Motor IGA","url":"https://example.invalid/mcp","token_env":"OBEDIENT_MCP_MOTOR_IGA_TOKEN","usuarios":["usuario-homologacao"],"ferramentas":["motor_quem_sou_eu"],"ambiente":"homologacao"}]
```

Veja a documentação de integrações para o OAuth por usuário e cabeçalhos de escopo do Recupera. Não crie grants com a rotina de inventário. Quando o operador recebe autorização explícita e valida o servidor, pode usar os comandos existentes `mcp conceder <servidor> <usuario>` ou `growth-os conceder <usuario>` (leitura e prazo de 30 dias), ou o fluxo de consentimento OAuth. Retirada ou expiração invalida o acesso. Toda ferramenta segue o Ethics Engine; escrita, dados sensíveis, custo, ações destrutivas e aprovações continuam governados. O pedido em linguagem natural jamais amplia o grant ou liga conexões.

## Controles fora do fluxo principal
O titular pode abrir Configurações pelo ícone discreto para consultar/revogar, revisar gastos, definir limites opcionais da próxima missão, conectar via consentimento OAuth, acompanhar trilha, memória e dados. Nada disso precisa ser preenchido para enviar uma missão com os padrões existentes. O orçamento efetivo fica informado na caixa da conversa para não haver custo oculto. **Não** ligar todos os sistemas automaticamente: o backend escolhe ferramentas dentro do escopo existente. A configuração e os segredos de operação permanecem no backend.
