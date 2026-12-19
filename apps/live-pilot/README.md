# OBEDIENT: Me mostra a tela

Prova isolada de GPT-Live-1.2. Não muda o aplicativo publicado, não substitui a voz do ElevenLabs e não conecta IGA, WhatsApp, automações ou controle de desktop. O agente apenas orienta por voz. O código não registra áudio, imagens nem transcrições; a configuração `store: false` desabilita o armazenamento de sessão para fork na API, não é uma promessa sobre toda retenção do provedor.

## Executar localmente

Node.js 22+. No diretório raiz, rode `node apps/live-pilot/server.mjs` e abra `http://127.0.0.1:4182`. Assim é possível inspecionar o painel sem enviar nada à OpenAI. Para uma sessão real, execute a partir de um shell privado:

```bash
read -rs -p 'Chave do projeto OpenAI de teste: ' OBEDIENT_LIVE_PILOT_OPENAI_KEY; echo
OBEDIENT_LIVE_PILOT=1 OBEDIENT_LIVE_PILOT_OPENAI_KEY="$OBEDIENT_LIVE_PILOT_OPENAI_KEY" node apps/live-pilot/server.mjs
unset OBEDIENT_LIVE_PILOT_OPENAI_KEY
```

Use um projeto de teste autorizado com faturamento e acesso ao GPT-Live. Nunca cole a chave num chat. O piloto escuta só no loopback, é desligado por padrão, aceita uma única tentativa por processo e encerra a captura no cliente após até 90 s de conversa. Isso não constitui um limite contratual de cobrança: se a conexão cair antes do evento final, o encerramento remoto e o uso podem ficar sem confirmação. Não abra túnel nem exponha o piloto. Antes de homologação remota, integre autenticação/autorização, controles de custo e encerramento no servidor, revogação e auditoria sem mídia.

1. Autorize e inicie a chamada. O microfone só é solicitado ao iniciar e o vídeo vem desligado.
2. Escolha **Mostrar painel fictício**. Pergunte o total, alterne o frete e pergunte o que mudou. Meça tempo de conexão, tempo até a primeira resposta audível e acerto da leitura.
3. Pare o vídeo. Pergunte o que o agente vê agora: ele não deve descrever como atual um quadro anterior.
4. Encerre a chamada. Confirme que microfone e vídeo desligaram e que chegou a confirmação de fechamento.
5. **Compartilhar tela** depende do navegador; não assuma suporte à tela inteira no Android. O painel fictício usa um canvas, não captura o restante do dispositivo. A câmera é uma fonte opcional. Valide o Android físico antes de afirmar suporte.

[Contrato WebRTC oficial](https://developers.openai.com/api/docs/guides/voice-webrtc) · [Modelo e preços](https://developers.openai.com/api/docs/models/gpt-live-1.2)

## Testes locais sem cobrança

```bash
node --test apps/live-pilot/pilot.test.mjs
# Com Chromium do Playwright instalado:
node --test --test-timeout=40000 apps/live-pilot/browser.e2e.mjs
```

O teste de navegador usa sinalização WebRTC simulada e captura real do canvas no Chromium. Não substitui uma chamada real nem a homologação no Android.
