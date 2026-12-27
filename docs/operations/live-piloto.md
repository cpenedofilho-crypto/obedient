# OBEDIENT Live: piloto de voz e visão

Conversa por voz com o `gpt-live-1.2`, com a câmera só quando a pessoa liga. Opcional e isolado: não muda
a voz do modo normal, não dá ferramenta ao modelo e não existe sem configuração.

**Estado (27/12/2026):** integrado, testado com uma OpenAI simulada e com **uma chamada real** num Android
físico, dentro do orçamento. Voz e câmera funcionaram. A leitura de valores (R$ 20 para R$ 25) **não foi
testada**; ver o resultado abaixo.

## Resultado da chamada real (27/12/2026)

| O que os registros mostram | |
|---|---|
| Chamadas | 1, das 17:09:51 às 17:10:35 (Brasília), 44 s; nenhuma aberta, nenhuma incerta |
| Encerramento | pela pessoa; confirmado pelo provedor (`session.closed` com o uso final) em menos de 1 s |
| Conexão, do toque até poder falar | 5,3 s, contando o tempo da permissão do microfone |
| Fim da fala até a voz dele, 5 respostas | 1,6 a 2,4 s; mediana 1,8 s |
| Câmera | ligada uma vez, cerca de 20 s depois do início |
| Uso do provedor | 41 s ativos, 0 s em pausa |
| Custo estimado / confirmado / faturado | US$ 0,0516 / US$ 0,0478 / **falta conferir na fatura** |
| Orçamento | US$ 0,9522 livre de US$ 1 |
| Erros | nenhum nos registros do servidor |

O confirmado usa o preço com vídeo para todo o tempo; a fatura pode vir um pouco menor.

**Relato do responsável:** "Deu tudo certo", em resposta a quatro perguntas: reconheceu o objeto (um copo de
café) e a mudança, respondeu rápido e em bom português, parou quando ele falou por cima e disse que não via
nada com a câmera desligada. Sem detalhe por item, e o OBEDIENT não grava a conversa para conferir.

**Não testado com o provedor de verdade:** leitura de valores e a troca de R$ 20 para R$ 25; o corte aos 90 s;
queda da internet, autorização retirada e reinício do servidor no meio da chamada (só simulados).

## Como uma chamada acontece

1. A pessoa entra no app, abre `/live.html`, aceita enviar a voz e confirma com a passkey.
2. O servidor cria um grant de 10 minutos e o consentimento de voz, e o Ethics Engine trata a chamada como
   CRITICAL: a aprovação exige passkey recente e vale para aqueles termos (hash).
3. Num commit só: a aprovação é consumida (uma vez), **tudo o que resta** do orçamento é reservado
   (Intelligence Economy, `PgEconomyBudget`) e a chamada é registrada. Só depois disso sai o pedido.
4. O canal de controle do servidor abre antes de o aparelho receber a resposta de mídia.
5. A cada segundo o servidor confere sessão, grant, consentimento e parada, e o sinal do aparelho.
6. O fechamento só vale com `session.closed` e o uso final. Aí a reserva vira gasto. Sem isso, a chamada
   fica **incerta**: a reserva continua presa e nenhuma outra começa até conciliar.

A câmera tem consentimento próprio, registrado antes de o primeiro quadro sair.

| O que encerra | Prazo |
|---|---|
| 90 s desde o pedido de criação | na hora |
| Pessoa toca em Encerrar, sai da tela ou retira o aceite | na hora |
| Aparelho sem dar sinal | 8 s |
| Grant ou consentimento retirado, parada de emergência, saída do app, banco fora do ar | até 1 s (4 s sem banco) |
| Canal de controle caiu | reconecta uma vez, só para encerrar |
| Servidor parou ou reiniciou | encerra ao sair; na subida, encerra o que ficou aberto |

## Dinheiro

Preço público: US$ 0,07/min ativo com vídeo, US$ 0,05/min só voz, US$ 0,02/min em espera. Criar a sessão já
cobra 15 s, abatidos do uso. Uma chamada de 90 s custa no máximo **US$ 0,105**.

- Teto do piloto: US$ 1, constante no código. O orçamento abre uma vez por pessoa e não se renova.
- Outra chamada só começa com US$ 0,80 livres. Isso cobre o pior caso com o encerramento falhando: 90 s,
  o fechamento, 60 s até a pausa automática e meia hora em espera.
- Três números separados: **estimado** (relógio do servidor), **confirmado** (uso final do provedor, no
  preço mais caro) e **faturado** (o que está na fatura, digitado em `live conciliar`).
- O provedor informa `seconds`, `active_seconds` e `paused_seconds`. Não informa segundos de vídeo; por
  isso todo tempo ativo conta como vídeo.

**O que o US$ 1 não garante.** O limite daqui impede chamada nova, mas não desliga uma sessão no
provedor se TODAS as formas de encerrar falharem. A chamada real mostrou o limite do provedor, que a
documentação não informa: `expires_at` veio **2 horas** depois do início. No pior caso teórico, duas horas
ativas com vídeo custariam US$ 8,40, e não US$ 1. Por isso o limite de gasto no projeto da OpenAI é
obrigatório, não opcional.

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

O servidor se recusa a subir com o Live ligado fora de homologação.

## Checklist da homologação (Android, com o celular na mão)

- [ ] CI verde no commit publicado; `/ready` responde `pronto: true`; `live ver` mostra US$ 1,00 livre.
- [ ] Projeto da OpenAI com limite de gasto e acesso ao `gpt-live-1.2`.
- [ ] No Chrome do Android: abrir o endereço, cadastrar a passkey com o convite, menu, **Ao vivo (teste)**.
- [ ] Aceitar, **Liberar uma chamada**, **Iniciar chamada**, permitir o microfone. Anotar a conexão.
- [ ] "O que você está vendo?" com o vídeo desligado: ele diz que não vê.
- [ ] Mostrar o painel fictício (ou apontar a câmera para ele em outra tela). "Qual é o total?": R$ 20.
- [ ] Mudar para R$ 25. "Mudou alguma coisa?": R$ 25, por voz.
- [ ] Interromper no meio de uma fala: ele para e escuta.
- [ ] Desligar o vídeo e perguntar de novo: ele não descreve o quadro antigo como atual.
- [ ] Encerrar. A tela mostra o custo confirmado e os tempos de resposta.
- [ ] `live ver`: estado `encerrada`, uso e medidas gravados.
- [ ] Conferir a fatura do projeto e rodar `live conciliar <chamada> <valor>`.

Cabe em 90 s se as perguntas forem seguidas. Se a chamada terminar **incerta**, parar e conciliar.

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
