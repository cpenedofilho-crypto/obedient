# OBEDIENT: Me mostra a tela

Prova isolada de GPT-Live-1.2. Não muda o aplicativo publicado, não substitui a voz do ElevenLabs e não conecta IGA, WhatsApp, automações ou controle de desktop. O agente apenas orienta por voz. O código não registra áudio, imagens nem transcrições; a configuração `store: false` desabilita o armazenamento de sessão para fork na API, não é uma promessa sobre toda retenção do provedor.

## Executar localmente

Node.js 22+. No diretório raiz, rode `node apps/live-pilot/server.mjs` e abra `http://127.0.0.1:4182`. Assim é possível inspecionar o painel sem enviar nada à OpenAI. Para uma sessão real, execute a partir de um shell privado:

```bash
read -rs -p 'Chave do projeto OpenAI de teste: ' OBEDIENT_LIVE_PILOT_OPENAI_KEY; echo
# A non-existing file in a private, durable directory; never remove the receipt to retry.
OBEDIENT_LIVE_PILOT_RECEIPT="$HOME/ob-piloto-autorizacao-unica.jsonl" \
OBEDIENT_LIVE_PILOT=1 OBEDIENT_LIVE_PILOT_OPENAI_KEY="$OBEDIENT_LIVE_PILOT_OPENAI_KEY" node apps/live-pilot/server.mjs
unset OBEDIENT_LIVE_PILOT_OPENAI_KEY
```

**Não execute com chave real enquanto os gates remotos abaixo não forem atendidos.** O piloto continua estritamente local, desligado por padrão. A reserva local atômica de US$ 1 precede qualquer envio, e fica bloqueada inclusive diante de falha incerta ou reinício. O servidor tenta estabelecer o canal sideband antes de liberar o SDP, pede encerramento aos 90 segundos desde o despacho (incluindo inicialização), e aguarda o evento final. O cliente encerra se o controle deixar de responder. O recibo registra somente estados e uso agregado validado, não mídia, transcrições, chave ou ID da sessão. Não há retentativa automática. O custo estimado não é a cobrança reconciliada.

**Gates para um teste real no Android:** autenticação forte e grant específico usando o Ethics Engine, reserva durável do Intelligence Economy (o arquivo local não substitui PostgreSQL), serviço de homologação dedicado e HTTPS, chave de projeto de teste segregada com limite de gastos configurado, verificação da negociação WebRTC/sideband na API. Limites do provedor podem ter atraso de aplicação; a reserva local e o timer não constituem teto contratual da fatura. Se o encerramento remoto não for confirmado, manter a missão bloqueada. Sem configuração e evidência dos gates, não abrir túnel, não publicar este servidor e não tentar uma sessão real. Nenhuma alteração no ElevenLabs.

1. Autorize e inicie a chamada. O microfone só é solicitado ao iniciar e o vídeo vem desligado.
2. Escolha **Mostrar painel fictício**. Pergunte o total, alterne o frete e pergunte o que mudou. Meça tempo de conexão, tempo até a primeira resposta audível e acerto da leitura.
3. Pare o vídeo. Pergunte o que o agente vê agora: ele não deve descrever como atual um quadro anterior.
4. Encerre a chamada. Confirme que microfone e vídeo desligaram e que chegou a confirmação de fechamento.
5. **Compartilhar tela** depende do navegador; não assuma suporte à tela inteira no Android. O painel fictício usa um canvas, não captura o restante do dispositivo. A câmera é uma fonte opcional. Valide o Android físico antes de afirmar suporte.

[Contrato WebRTC oficial](https://developers.openai.com/api/docs/guides/voice-webrtc) · [Modelo e preços](https://developers.openai.com/api/docs/models/gpt-live-1.2)

## Testes locais sem cobrança

```bash
node --test apps/live-pilot/controle.test.mjs apps/live-pilot/pilot.test.mjs
# Com Chromium do Playwright instalado:
node --test --test-timeout=40000 apps/live-pilot/browser.e2e.mjs
```

O teste de navegador usa sinalização WebRTC simulada e captura real do canvas no Chromium. Não substitui uma chamada real nem a homologação no Android.

Referências: [Controle pelo servidor](https://developers.openai.com/api/docs/guides/voice-server-controls) · [Limites do projeto](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform).
