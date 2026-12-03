# Piloto OBEDIENT por voz para consultoras do IGA

Bia continua qualificando, distribuindo e fazendo handoff. O Motor é fonte de agenda, carteira e atribuição.
O OBEDIENT é a interface da consultora: voz, aprovações e avisos. O perfil do fundador e seus canais são
outro escopo de acesso. Não entram na sessão do IGA.

## Primeira fatia

O roteador em `packages/integrations/src/iga-voz.ts` recebe texto já transcrito e mapeia frases
fechadas para `motor.minha_carteira` ou `motor.minha_agenda`. Não envia mensagens nem decide identidade.
O teste usa um Motor falso. Ainda não existe gravação, rota, autenticação entre serviços ou rollout do piloto.

## Integração do piloto

1. Usar o PWA existente com sessão individual, botão de falar em primeiro plano e entrada por texto
   como alternativa. Confirmar a transcrição antes de qualquer futura ação externa.
2. Criar vínculo autorizado entre sessão OBEDIENT e identidade da consultora no Motor; recusar se
   ausente ou revogado. A consulta deve chamar o MCP do Motor com a identidade delegada, sem receber
   tenant, consultora ou números no texto. Validar isolamento com duas contas de homologação.
3. Notificar handoff novo e retorno vencendo com link para a carteira. Deduplicar por evento e
   consultora; não incluir conteúdo de lead na tela bloqueada. Proatividade vem do Motor, não de
   escuta permanente no celular.
4. Começar o WhatsApp em modo rascunho. Antes de habilitar envio, validar em homologação a Coexistência
   de **uma linha comercial**, o vínculo linha-consultora, a janela/modelos aplicáveis e a gravação sem
   duplicidade do que saiu pelo app ou pela API. Aprovação deve vincular canal, destinatário e texto;
   se a consultora responder manualmente ou o lead trocar de carteira, reavaliar o rascunho pendente.
   Não enviar por conta pessoal, por um número alternativo, nem voltar para Z-API ou introduzir n8n.
5. Conectar Gmail empresarial e demais sistemas separadamente por papel e autorizações revogáveis.
   Começar com consulta/rascunho, sem compartilhar caixa postal nem credencial entre consultoras.

## Fora do piloto

Controlar toda a tela do aparelho, ler apps pessoais ou automatizar toques no WhatsApp. O controle
móvel atual é de emulador (D17). A política da Google Play restringe ações autônomas pela API de
acessibilidade: https://support.google.com/googleplay/android-developer/answer/10964491.
