# OBEDIENT Live: voz e visão ao vivo

Conversa por voz com o `gpt-live-1.2`, com a câmera só quando a pessoa liga. Opcional e isolado: não muda
a voz do modo normal, não dá ferramenta ao modelo e não existe sem configuração.

**Estado (27/12/2026):** integrado, testado com uma OpenAI simulada e com **duas chamadas reais** num Android
físico, dentro do orçamento. Voz e câmera funcionaram. A leitura de valores (R$ 20 para R$ 25) **não foi
testada**; ver o resultado abaixo. Os limites de uso normal (3 minutos por chamada, US$ 5 por mês) estão no
código e passaram nos testes simulados; **em produção, nada foi ligado**.

## Resultado das chamadas reais (27/12/2026)

| O que os registros mostram | 1ª | 2ª |
|---|---|---|
| Início (Brasília) e duração | 17:09:51, 44 s | 17:13:05, 39 s |
| Encerramento | pela pessoa, confirmado pelo provedor | pela pessoa, confirmado pelo provedor |
| Câmera | ligada | ligada |
| Custo estimado | US$ 0,0516 | US$ 0,0456 |
| Custo confirmado | US$ 0,0478 | US$ 0,0420 |
| Conexão, do toque até poder falar | 5,3 s (com a permissão do microfone) | 2,1 s |
| Fim da fala até a voz dele | 1,6 a 2,4 s; mediana 1,8 s | 1,4 a 1,7 s; duas leituras de 0,08 s são provável eco ou fala por cima, e não contam |

Total confirmado: **US$ 0,0898**; livre: US$ 0,9102 de US$ 1. Nenhuma chamada aberta, nenhuma incerta, nenhum erro
nos registros. **Falta conferir na fatura.** O confirmado usa o preço com vídeo para todo o tempo; a fatura
pode vir um pouco menor.

**Relato do responsável:** "Deu tudo certo", em resposta a quatro perguntas: reconheceu o objeto (um copo de
café) e a mudança, respondeu rápido e em bom português, parou quando ele falou por cima e disse que não via
nada com a câmera desligada. Sobre a segunda chamada, disse que "deu certo". Sem detalhe por item, e o OBEDIENT não grava a conversa para conferir.

**Não testado com o provedor de verdade:** leitura de valores e a troca de R$ 20 para R$ 25; o corte pelo tempo;
queda da internet, autorização retirada e reinício do servidor no meio da chamada (só simulados).

## Como uma chamada acontece

1. A pessoa entra no app, abre `/live.html`, aceita enviar a voz e confirma com a passkey.
2. O servidor dá 10 minutos para iniciar (grant e consentimento de voz), e o Ethics Engine trata a chamada como
   CRITICAL: a aprovação exige passkey recente e vale para aqueles termos (hash).
3. Num commit só: a aprovação é consumida (uma vez), **tudo o que resta** do orçamento é reservado
   (Intelligence Economy, `PgEconomyBudget`) e a chamada é registrada. Só depois disso sai o pedido.
4. O canal de controle do servidor abre antes de o aparelho receber a resposta de mídia.
5. A cada segundo o servidor confere sessão, grant, consentimento e parada, e o sinal do aparelho.
6. O fechamento só vale com `session.closed` e o uso final. Aí a reserva vira gasto. Sem isso, a chamada
   fica **incerta**: a reserva continua presa, nenhuma outra começa, e o servidor manda encerrar de novo a cada
   30 s, até o provedor confirmar o uso ou o prazo dele passar (2 h). Se passar, só a fatura resolve.

A câmera tem consentimento próprio, registrado antes de o primeiro quadro sair.

| O que encerra | Prazo |
|---|---|
| 3 minutos desde o pedido de criação | na hora |
| Pessoa toca em Encerrar, sai da tela ou retira o aceite | na hora |
| Aparelho sem dar sinal | 8 s |
| Grant ou consentimento retirado, parada de emergência, saída do app, banco fora do ar | até 1 s (4 s sem banco) |
| Canal de controle caiu | reconecta uma vez, só para encerrar |
| Servidor parou ou reiniciou | encerra ao sair; na subida, encerra o que ficou aberto |

## Dinheiro

Preço público: US$ 0,07/min ativo com vídeo, US$ 0,05/min só voz, US$ 0,02/min em espera. Criar a sessão já
cobra 15 s, abatidos do uso. Uma chamada de 3 minutos custa no máximo **US$ 0,21**.

| | Homologação (piloto) | Produção (mensal) |
|---|---|---|
| Teto | US$ 1, uma vez, não se renova | US$ 5 por mês, renova no dia 1º (Brasília) |
| Quem abre | operador, uma vez | sozinho, no primeiro uso do mês |
| Mínimo livre para começar | US$ 0,80 | US$ 0,50 |

- Os dois tetos são constantes do código; variável de ambiente não aumenta. O ambiente de homologação usa
  sempre o piloto, mesmo com o resto da configuração de produção.
- **O teto não acaba no meio de uma chamada:** ela só começa se couber inteira, com o fechamento e folga para
  insistir no encerramento. Falta dinheiro: não começa, e a tela diz por quê.
- Uma chamada gasta do mês em que começou.
- Três números separados: **estimado** (relógio do servidor), **confirmado** (uso final do provedor, no
  preço mais caro) e **faturado** (o que está na fatura, digitado em `live conciliar`).
- O provedor informa `seconds`, `active_seconds` e `paused_seconds`. Não informa segundos de vídeo; por
  isso todo tempo ativo conta como vídeo.

**O que o teto não garante.** Ele impede chamada nova, mas não desliga uma sessão no provedor se todas as formas
de encerrar falharem. Nas chamadas reais, o provedor deu `expires_at` de **2 horas**. O que sobra de risco:

| Se falhar | Até quanto |
|---|---|
| O encerramento, por alguns minutos | cerca de US$ 0,02 por minuto em espera; na volta, o servidor encerra em até 40 s |
| O acesso à OpenAI pelas 2 horas inteiras, com o aparelho desligado | cerca de US$ 2,60 (3 min ativos, 1 min até a espera, o resto em espera) |
| O mesmo, **e** o aparelho travado mandando voz sem parar por 2 horas | US$ 8,40 |

O último caso exige três falhas juntas: o servidor não alcança a OpenAI, o comando de encerrar do próprio aparelho
não chega, e a página trava sem soltar o microfone.

No projeto da OpenAI, ligar **Limits, Edit spend limit, Enforce a hard limit**: sem essa opção, o valor só gera
aviso. Com ela, pedidos novos recebem 429 depois do limite, com algum atraso. A documentação **não diz** se isso
derruba uma sessão ao vivo que já esteja aberta, então ele reduz o risco, mas não o elimina.
([limites de gasto](https://developers.openai.com/api/docs/guides/spend-limits))

## Privacidade

- O OBEDIENT não grava áudio, imagem, transcrição nem SDP. O canal de controle recebe cópia de áudio e
  transcrição do provedor; o servidor descarta sem interpretar. A transcrição não chega ao navegador.
- Fica no banco: horários, custo, uso em segundos, latências, se a câmera foi usada e por que terminou.
- **Provedor** (página de controles de dados da OpenAI, 27/12/2026): `/v1/live/sessions` não é usado para
  treino por padrão; registros de monitoramento de abuso ficam por até 30 dias; sem estado guardado,
  porque o pedido leva `store: false`.

## O ambiente de homologação

Criado em 27/12/2026, com autorização do responsável: projeto **`obedient-live-homologacao`** no Railway,
separado do projeto da produção e do `obedient-piloto`. Não há variável, banco nem rede em comum.

| Peça | Como está |
|---|---|
| `obedient-live` | https://obedient-live-homologacao.up.railway.app, preso a um commit: push não publica |
| `Postgres` | só na rede privada, sem endereço público; dados fictícios |

- **Antes de cada deploy**, `homologacao-live.ts preparar`: migrations (0022 e 0027 inclusive), o papel do
  servidor sem posse do schema, o orçamento (uma vez, não se renova) e o convite.
- **O servidor**, `homologacao-live.ts servir`: tira do processo a credencial do dono do banco. A do
  servidor sai dela por HMAC; ninguém cria nem vê senha.
- **A chave da OpenAI**: variável `OBEDIENT_LIVE_OPENAI_KEY` do serviço `obedient-live`, posta pelo
  responsável no painel do Railway. Sem ela, o servidor sobe com o Live desligado: a tela e as rotas não
  existem. `OBEDIENT_LIVE` não precisa ser posta.
- **Convite novo**: gerar um código, pôr só o hash dele (`hashDoConvite`) em `OBEDIENT_LIVE_CONVITE_HASH` e
  publicar de novo. Vale 24 h e só existe enquanto a pessoa não tem passkey.
- **Apagar tudo**: no Railway, projeto `obedient-live-homologacao`, Settings, Danger, Delete Project. E
  revogar a chave no projeto da OpenAI.


## Checklist da homologação (Android, com o celular na mão)

- [ ] CI verde no commit publicado; `/ready` responde `pronto: true`; `live ver` mostra US$ 1,00 livre.
- [ ] Projeto da OpenAI com limite de gasto e acesso ao `gpt-live-1.2`.
- [ ] No Chrome do Android: abrir o endereço, cadastrar a passkey com o convite, menu, **Ao vivo**.
- [ ] Aceitar, **Liberar uma chamada**, **Iniciar chamada**, permitir o microfone. Anotar a conexão.
- [ ] "O que você está vendo?" com o vídeo desligado: ele diz que não vê.
- [ ] Mostrar o painel fictício (ou apontar a câmera para ele em outra tela). "Qual é o total?": R$ 20.
- [ ] Mudar para R$ 25. "Mudou alguma coisa?": R$ 25, por voz.
- [ ] Interromper no meio de uma fala: ele para e escuta.
- [ ] Desligar o vídeo e perguntar de novo: ele não descreve o quadro antigo como atual.
- [ ] Encerrar. A tela mostra o custo confirmado e os tempos de resposta.
- [ ] `live ver`: estado `encerrada`, uso e medidas gravados.
- [ ] Conferir a fatura do projeto e rodar `live conciliar <chamada> <valor>`.

Cabe em 3 minutos se as perguntas forem seguidas. Se a chamada terminar **incerta**, parar e conciliar.

## Antes de ir para a produção

Cada passo com autorização própria do responsável:

1. **Testes reais em homologação:** queda da internet no meio da chamada; R$ 20 para R$ 25 até o corte de 3 minutos.
2. **Banco:** `migrar` pelo runbook, a partir desta branch. Aplica a 0022, a 0027 e a 0028. Só acrescentam tabelas e
   regras do Live; não há como desaplicar.
3. **Merge**, logo depois. Publica com o Live desligado.
4. **Ligar:** no serviço `obedient` do Railway, `OBEDIENT_LIVE_OPENAI_KEY` (chave própria, de um projeto separado na
   OpenAI com o limite rígido ligado), `OBEDIENT_LIVE_USUARIO`, `OBEDIENT_LIVE_ORGANIZACAO` e
   `OBEDIENT_LIVE=ligado`. Não pôr `OBEDIENT_AMBIENTE=homologacao`. O log diz "Live ligado (produção: US$ 5 por mês)".
   Faltando algo, o app sobe normal, com o Live desligado e o motivo no log.

## Voltar atrás

Tirar `OBEDIENT_LIVE` e reiniciar: as rotas e a tela deixam de existir. As tabelas ficam, sem uso.

## Testes

```bash
node --import tsx --test packages/server/src/live.test.ts   # serviço, banco e protocolo; OpenAI simulada
npm run test:e2e                                             # tela num Chromium de celular; WebRTC simulado
```

Contrato conferido em: [modelo e preços](https://developers.openai.com/api/docs/models/gpt-live-1.2),
[WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc),
[controle pelo servidor](https://developers.openai.com/api/docs/guides/voice-server-controls),
[sessões](https://developers.openai.com/api/docs/guides/live-conversations) e nos tipos do SDK oficial
`openai@7.82.1`.
