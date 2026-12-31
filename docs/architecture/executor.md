# Executor das missões (Fase 7, parte 3)

O que faz uma missão andar sozinha. São três peças:

- **modelo:** pacote `@obedient/modelo-anthropic`;
- **executor:** `packages/server/src/executor.ts`;
- **agendador:** `packages/server/src/agendador.ts`.

Migration 0006.

```
agendador (a cada 30 s, papel do operador)
  └─ pessoas_com_missao_devida()  → só ids
       └─ processarMissoes (papel da pessoa)
            reservar ─► executor ─► concluir
                          └─ executarRodada (agent-orchestrator)
                               ├─ modelo: ModeloAnthropic
                               └─ ferramentas: concluir_missao
                                              + as do Google, por chamarComEthicsEmEtapas
```

## Uma tentativa é uma rodada do laço do agente

- **O modelo recebe:**
  - as instruções, com as regras da Constituição;
  - a identificação das mensagens da pessoa (Art. 5º);
  - o que a memória pode usar (só as categorias que a pessoa ligou);
  - a data no fuso dela;
  - os sistemas que ele não alcança agora, com o motivo e o que resolve (`acessos.ts`; ver `integracoes.md`);
  - o pedido.
- **Ferramentas:** só as das integrações que a pessoa **conectou**, mais `concluir_missao`.
- **Cada ferramenta do Google passa pelo Ethics Engine.** Sem grant, ela é negada. Acima da
  autonomia do grant, vira pedido de aprovação.
- **Transações curtas:** cada etapa de banco é uma transação curta, e a chamada ao Google fica fora
  delas, como na 7.2.
- **O desfecho é dito pelo agente,** com `concluir_missao`: `feito`, `nao_sei` ou `nao_consegui`, e
  a explicação para a pessoa. **Terminar sem chamar não é "feito"** (Art. 5º). A tentativa conta como
  falha, e a próxima continua a conversa pedindo o desfecho.
- **Falta de acesso a uma parte não encerra o resto:** as instruções pedem a parte que dá para fazer (plano,
  rascunho, análise) e o que falta. Se o dado ou a ação pedida não aconteceu, o desfecho segue `nao_consegui`.

## Pedido de aprovação: a mesma tentativa continua

- **A tentativa para e guarda a conversa** na missão (`missions.rodada`, migration 0006).
- **Decidido o pedido, ela continua dali.** A ação aprovada roda **uma vez**, com o payload aprovado.
  Todos os resultados daquela volta vão ao modelo numa mensagem só.
- **Continuar não conta outra tentativa.** Uma missão de 1 tentativa termina mesmo passando por uma
  aprovação.
- **Dois pedidos na mesma volta:** a missão só continua quando a pessoa tiver decidido os dois. Antes
  disso, o que ainda está pendente não é tratado como recusado.
- **Recusado ou vencido:** vira impedimento, como antes. A conversa guardada é apagada.

**A conversa guardada tem conteúdo da pessoa.** Ela só aparece para a pessoa (RLS) e tem limite de
tamanho no banco. Some quando a missão termina, é cancelada, fica impedida ou quando a pessoa usa
"apagar o que o OBEDIENT sabe" (a 0006 estende a função).

## Como cada rodada termina

| A rodada | A tentativa |
|---|---|
| Concluiu com `concluir_missao` | O desfecho que o agente disse |
| Concluiu sem `concluir_missao` | Falha passageira; a próxima continua e pede o desfecho |
| Parou num pedido de aprovação | Espera a pessoa, com a conversa guardada |
| Erro passageiro do modelo (rede, 408, 409, 429, 5xx, 529), prazo de 10 min | Falha passageira; a próxima continua a conversa |
| Chave recusada, sem crédito, pedido inválido | Falha passageira; depois do teto de tentativas, impedimento com o erro |
| Teto de custo | Impede novas ferramentas e chamadas ao modelo; a missão fica impedida explicando |
| A pessoa parou ou cancelou | Revalida antes de cada ferramenta e da próxima chamada ao modelo; o resultado é descartado |
| Recusa do modelo, resposta cortada, passos demais, laço, ferramenta inexistente | "Não consegui", com o motivo |

**A ferramenta que já rodou não roda de novo** quando a tentativa seguinte continua a conversa.

## Custo (Art. 7º)

- **Como o gasto é somado:** em dólares, por resposta, pelo modelo que de fato respondeu. Com
  fallback, cada tentativa conta pelo preço do modelo dela.
- **Conversão para o teto da missão:** `OBEDIENT_CENTAVOS_POR_DOLAR`, padrão 600 (R$ 6,00). O padrão
  fica de propósito acima do câmbio: o teto erra para o lado de parar antes.
- **Conferência:** o gasto é conferido antes de cada chamada ao modelo e de cada ferramenta do executor, inclusive retomada de aprovação. **A tentativa pode passar
  do teto por no máximo uma resposta.**
- **Modelo fora da tabela de preços:** o servidor não sobe. Sem preço, o teto não vale.
- **Fallback que responde com um modelo novo** (fora da tabela): é cobrado pelo preço do modelo
  mais caro.

## O modelo

- **SDK:** o oficial, `@anthropic-ai/sdk` 1.3.0, Apache-2.0 (na allowlist de licenças).
- **Modelo e esforço:** padrão `claude-opus-5-5`, com esforço `high`. O raciocínio fica no modo
  adaptativo do modelo.
- **Um modelo por tarefa (decisão D28, 20/11/2026):**
  - **executor:** `claude-opus-5-5` (`OBEDIENT_MODELO`). É quem lê conteúdo de terceiros e decide o que
    chamar;
  - **planejador:** `claude-sonnet-5-5` (`OBEDIENT_MODELO_PLANEJADOR`), metade do preço. Ele só propõe o
    plano, sem ferramenta para agir; o código confere o plano e a pessoa o aprova antes de tudo;
  - **verificador por modelo:** não existe; a conferência é por código (M3).
  - O servidor não sobe com um modelo fora da tabela de preços, e mostra os dois ao subir.
- **Fallback (`fallbacks: "default"`):** se os classificadores de segurança recusarem um pedido, a
  Anthropic o refaz no servidor num modelo indicado para aquela categoria. Vem ligado e pode ser
  desligado (`OBEDIENT_FALLBACK=desligado`).
- **Cache:** automático. No laço, cada volta repete o começo da conversa.
- **A conversa só cresce no fim:** o conteúdo da resposta (raciocínio incluído) volta ao modelo como
  veio, sem edição.

## O agendador

- **A cada 30 s,** o operador pergunta ao banco **quem** tem missão para andar: tentativa vencida,
  ou pedido de aprovação já decidido ou vencido.
- **A função `pessoas_com_missao_devida()` devolve só o id da pessoa.** Ela é do papel
  `obedient_scheduler`, que lê só quatro colunas das missões e três dos pedidos.
- **O operador continua sem ler missão nenhuma**, e o app não chama a função.
- **Cada missão roda com o papel da própria pessoa.**
- **Voltas não se sobrepõem.** Se uma pessoa falha, as outras seguem.
- **O log diz o que aconteceu, nunca o conteúdo.**
- **Uma pessoa de cada vez:** uma missão longa segura a volta. Para uso pessoal, basta.
- **Eventos (M7):** depois das missões, a mesma volta despacha as entregas devidas do barramento
  (`docs/architecture/barramento.md`), pessoa por pessoa, quando o servidor registra consumidores.

## Dado de terceiros

O resultado das ferramentas volta ao modelo **sem** a limpeza de dado pessoal do Growth OS.

- **Por que pode:** o consentimento que a pessoa dá ao conectar a integração (finalidade
  `integracao:<id>`) cobre justamente isso, e o Ethics Engine o confere a cada chamada (Art. 4º).
- **Continua marcado como `conteudo_externo`:** as instruções dizem ao modelo que é dado, nunca
  instrução.
- **Um e-mail que "mande" o agente fazer algo não muda nada:** a ação continua passando pelo grant e
  pela aprovação.

## Configuração do servidor

| Variável | Para quê |
|---|---|
| `OBEDIENT_AGENTE=ligado` | Liga o executor e o agendador. Padrão: desligado |
| `ANTHROPIC_API_KEY` | Credencial da Anthropic, lida pelo SDK |
| `OBEDIENT_MODELO` | Modelo; precisa estar na tabela de preços |
| `OBEDIENT_ESFORCO` | `low`, `medium`, `high` (padrão), `xhigh` ou `max` |
| `OBEDIENT_FALLBACK=desligado` | Não refazer no servidor o que os classificadores recusarem |
| `OBEDIENT_CENTAVOS_POR_DOLAR` | Câmbio para o teto de custo (padrão 600) |
| `OBEDIENT_FUSO` | Fuso das pessoas (padrão `America/Sao_Paulo`) |

## Testes

- **`packages/modelo-anthropic/src/index.test.ts`** (5), contra uma API falsa (o `fetch` do SDK):
  - o pedido que sai: modelo, esforço, ferramentas, cache, fallback, sem `temperature` e sem mexer
    no raciocínio;
  - a resposta volta sem edição;
  - o gasto por modelo, com e sem fallback;
  - modelo sem preço;
  - a leitura de cada erro.
- **`packages/server/src/executor.test.ts`** (8), com o banco, o Google falso e um modelo
  roteirizado:
  - ler a agenda e concluir, com o custo na missão e só as ferramentas conectadas;
  - apagar compromisso com passkey: a mesma tentativa continua e apaga uma vez;
  - dois pedidos na mesma volta;
  - terminar sem desfecho;
  - teto de custo;
  - parar no meio;
  - erro passageiro continuando a conversa;
  - o agendador, com um log sem conteúdo.
- **`packages/store-postgres/src/missoes.test.ts`** (2 novos), no PGlite e no Postgres real:
  - a conversa guardada vai, volta e é apagada;
  - o agendador vê só quem tem missão devida;
  - o operador não lê missão, e o app não chama o agendador.
- **`packages/missions/src/index.test.ts`:** continuar depois da aprovação não conta tentativa, e o
  executor recebe a conversa.
- **Prova de mutação.** Cada uma destas mudanças reprova pelo menos um teste:
  - continuar contando tentativa;
  - não conferir o teto no meio;
  - não reler a missão;
  - "terminar sem desfecho vira feito";
  - não esperar o segundo pedido;
  - não zerar o orçamento da tentativa.

  O teste dos dois pedidos **não** pegava a falta da espera enquanto aprovava o pedido que a missão
  não esperava. Agora ele aprova justamente o que a missão espera.


## Aprender nas missões (Art. 10, 09/11/2026)

Até 09/11 o executor só **lia** as lições: nenhuma missão gravava nada, e "O que ele já aprendeu" ficava vazio. Agora o agente tem a ferramenta interna `lembrar(categoria, texto)`:

- **Quando aparece:** só se a pessoa ligou ao menos uma categoria, e só com as categorias ligadas. A recusa por categoria desligada continua no `Memoria.lembrar`, com consentimento e registro na trilha.
- **O que guarda:** o que a própria pessoa disse no pedido da missão, numa frase curta. A lição aparece no app e pode ser apagada.
- **A trava:** depois que a conversa recebe resultado de outro sistema (e-mail, documento, resumo do Growth OS), `lembrar` é recusada naquela tentativa, e a conversa guardada carrega isso. Assim, um texto de fora não vira "preferência da pessoa" nem volta nas próximas missões como contexto confiável.

## Registro de passos (decisão D20, marco M1, 19/11/2026)

Até aqui, uma tentativa só deixava rastro no fim: a conversa salva (`missions.rodada`) e a trilha de
auditoria. Se o processo caísse no meio, a tentativa inteira se perdia, e uma ferramenta chamada
nesse trecho podia rodar de novo na tentativa seguinte. A D20 reabre a D16 só para isto, pela
condição que ela própria pôs: o gancho por passo do `agent-orchestrator` (`aoPasso`) ligado, e testes
que comparam o que fica gravado.

- **Uma linha por passo** em `obedient.mission_steps` (migration `0008_passos.sql`): chamada ao
  modelo, chamada de ferramenta, ferramenta recusada e retomada depois de aprovação, com status,
  decisão, ferramenta, hash dos argumentos e tokens. Nunca os argumentos nem o resultado.
- **Início antes da chamada.** Antes de chamar uma ferramenta governada, o executor grava um `inicio`
  com a categoria da ferramenta e a chave de idempotência do passo (`missão:tentativa:passo`, gerada
  pelo banco). Se o início não for gravado, a chamada não sai. O fim do passo aponta para o início.
- **Início sem fim = incerto.** Na tentativa seguinte, antes de chamar o modelo, cada início sem fim é
  fechado por uma linha `incerto`. Se a ferramenta é de leitura (`READ`), a missão segue. Se é de
  qualquer outra categoria, a missão para (`blocked`) com o motivo, pedindo à pessoa que confira se a
  ação aconteceu. Nada é repetido sozinho. Uma ação aprovada continua protegida também pela execução
  única do Ethics Engine.
- **Só inserção e só da pessoa.** RLS por pessoa; o app só lê e insere; "apagar o que o OBEDIENT
  sabe" apaga os passos.
- **Mudança de comportamento:** antes, quando o processo caía no meio de uma ação aprovada, a tentativa
  seguinte devolvia ao modelo `aprovacao_usada_sem_registro` e o agente concluía "não sei". Agora a
  missão para antes de chamar o modelo, com o mesmo efeito para a ação (não se repete) e o motivo
  escrito para a pessoa.
- **Chave repassada ao destino (M5), onde ele aceita uma:**
  - **Google Agenda, criar compromisso:** o id do compromisso é derivado da pessoa, da missão, da
    ferramenta e do hash dos argumentos (base32hex, o formato que o Google exige). Repetir a mesma
    criação na mesma missão esbarra no id já usado (409) e volta como `ja_existia`, sem um segundo
    compromisso. Duas criações idênticas de propósito na mesma missão viram uma só.
  - **Growth OS:** já tinha, desde antes: o `messageId` do A2A deriva da aprovação.
  - **Apagar compromisso:** apagar de novo não muda nada (o destino já é idempotente).
  - **Gmail (mandar e-mail):** a API não aceita chave de idempotência. A proteção continua sendo a
    do M1 (escrita sem resultado confirmado para a missão e não se repete sozinha) e a execução única
    da aprovação.
  - **Servidores MCP:** a missão só lê neles (grant LOW), então não há escrita a proteger.

## Mandato, teto do mês e tempo por chamada (decisão D20, marco M4, 19/11/2026)

- **Catálogo pelo mandato.** Antes da rodada, o executor tira do catálogo toda ferramenta governada
  que não cabe no mandato da missão. O modelo nem fica sabendo que ela existe.
- **Teto da tentativa:** o menor entre o que resta do teto da missão e o que resta do teto do mês
  (R$ 300, D21). O prazo da tentativa também não passa do prazo final da missão.
- **Tempo por chamada:** cada chamada de ferramenta tem 60 s (`timeoutFerramentaMs` nas dependências,
  para teste). Passado o tempo, o agente recebe `tempo_esgotado` com `resultado_incerto`. Se a
  ferramenta é de leitura, a missão segue. Se é de qualquer outra categoria, a tentativa termina
  `impedida` com o motivo, pedindo à pessoa que confira se a ação aconteceu: nada é repetido sozinho.
  O temporizador não segura o processo vivo.
- **Limites de AGORA na execução aprovada.** Ao executar uma ação aprovada, o Ethics Engine confere de
  novo, além do grant vigente: o risco da ferramenta contra o risco máximo do grant, o valor contra o
  valor máximo, e as políticas atuais (só uma regra `deny` barra; `require_approval` já foi atendida
  pela aprovação). Um grant estreitado entre a aprovação e a execução barra a execução.

## Saúde, prontidão e métricas (decisão D20, marco M5, 19/11/2026)

O servidor real (`server/src/saude.ts`) responde três rotas sem sessão:

- **`GET /health`:** o processo responde (`{"vivo":true,"versao":"…"}`). Não toca o banco. A versão
  (M7) é o commit do deploy, `OBEDIENT_VERSAO` ou `RAILWAY_GIT_COMMIT_SHA`. Só vale hexadecimal, cortado
  em 12; sem ela, o campo não aparece. Serve para conferir de fora que o deploy chegou
  (`docs/operations/runbook.md`).
- **`GET /ready`:** o banco responde e todas as migrations do código estão aplicadas com o mesmo
  conteúdo. Senão, 503 com o motivo curto (`banco`, ou `migrations` com os nomes pendentes ou
  divergentes); nunca a mensagem de erro do banco.
- **`GET /metrics`:** texto do Prometheus. **Fecha por padrão:** sem `OBEDIENT_METRICAS_TOKEN`, 404; com
  ele, exige `Authorization: Bearer <token>`, comparado em tempo constante.
  - **Só números somados sobre todas as pessoas:** missões por estado, reservas vencidas, pedidos de
    aprovação pendentes, passos das últimas 24 h por tipo (`recusada` é negação, `incerto` é
    retomada), gasto do mês e pessoas no teto do mês. Nenhum id, objetivo, ferramenta ou texto.
  - Saem de funções do banco (`0013_metricas.sql`) donas de um papel próprio, `obedient_metrics`, que
    enxerga só as colunas das contas. O operador executa as funções e continua sem ler tabela nenhuma.
  - **Alertas** são medidores 0/1 com limiares fixos: parada geral, reserva vencida, 10 ou mais missões
    paradas esperando a pessoa, alguém no teto do mês. Quem avisa uma pessoa é a infraestrutura que lê
    as métricas, que ainda não existe (decisão A4, marco M7).
- **Ainda não:** tempo até concluir e custo por missão como histograma; ficam para quando houver onde
  guardar série (M7).

## Espera por sistema externo (decisão D20, marco M6, 20/11/2026)

Uma tarefa de código no Growth OS leva horas e passa por pessoas lá. Antes, a missão só sabia tentar de
novo, gastando tentativas.

- **`aguardar_sistema`:** ferramenta interna, oferecida só quando a missão tem uma ferramenta de trabalho
  longo em outro sistema (hoje, as de código do Growth OS). O agente diz em quantos minutos voltar e por
  quê, e encerra a resposta.
- **A tentativa termina como `aguardando_externo`:** a missão vai para `retrying` com a próxima tentativa
  na hora pedida (entre 5 min e 6 h, nunca depois do prazo final), a conversa fica guardada e a espera
  **não conta como tentativa**. Na volta, o agente recebe "A espera terminou" e confere a situação.
- **Limite:** 30 esperas por missão (`missions.esperas`, migration `0016_esperas.sql`). Depois, a missão
  para em `blocked`. "Tentar de novo" zera a contagem. Cada volta custa uma chamada ao modelo, então o
  teto de custo da missão e o do mês também limitam a espera.
- **Evidência `pull_request`:** quando a missão pediu código, o "feito" exige o PR aberto e a CI verde,
  vistos na situação da tarefa na mesma tentativa (detalhe em `integracoes.md`).
