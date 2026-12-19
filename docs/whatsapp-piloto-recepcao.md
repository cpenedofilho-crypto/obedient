# Piloto isolado: uma mensagem recebida

O modo é desligado por padrão. Não habilita cadastro de números, não envia
mensagens e não copia histórico. Não altere o app nem o webhook da Bia.

- Habilite apenas no serviço de homologação, com
  `OBEDIENT_WHATSAPP_PILOT_INBOUND=ligado` e
  `OBEDIENT_WHATSAPP_PILOT_ENVIRONMENT_ID` igual ao ID desse ambiente.
- Use o banco privado separado `obedient_piloto`. Provisione as tabelas
  da caixa de entrada nesse banco, não no banco de produção. As conexões
  `OBEDIENT_WHATSAPP_PILOT_ROUTER_DATABASE_URL` e
  `OBEDIENT_WHATSAPP_PILOT_INBOX_DATABASE_URL` exigem contas distintas
  `hub_piloto_router` e `hub_piloto_inbox`. Não use dono do schema nem
  conta com permissão de ignorar RLS. O roteador tem apenas acesso de
  leitura aos vínculos; a conta de entrada lê vínculos e grava entradas.
- Antes de habilitar uma linha que já opera, confirme no painel da Meta
  que ela é elegível para Coexistência sem migração de número ou
  importação do histórico. Não reconfigure um webhook compartilhado.
  Confirme a conta e o vínculo aprovados antes de configurar, sem dados
  reais em código ou testes.
- Guarde o app secret e o token de verificação em variáveis protegidas
  (`OBEDIENT_WHATSAPP_PILOT_APP_SECRET` e
  `OBEDIENT_WHATSAPP_PILOT_VERIFY_TOKEN`). Fixe WABA, ID do telefone e
  empresa em `OBEDIENT_WHATSAPP_PILOT_WABA_ID`,
  `OBEDIENT_WHATSAPP_PILOT_PHONE_ID` e
  `OBEDIENT_WHATSAPP_PILOT_TENANT_ID`.
- Para um único ensaio, `OBEDIENT_WHATSAPP_PILOT_SENDER_ID` define o
  remetente controlado e `OBEDIENT_WHATSAPP_PILOT_TEST_TEXT` define o
  texto de teste exato. O servidor não grava conversas normais que
  cheguem pelo webhook.
- Com o webhook validado, o operador envia uma única mensagem do
  remetente de teste. Confira entrega no aplicativo e exatamente uma
  entrada no banco isolado; o Hub não deve responder. Ao terminar,
  desligue o modo piloto e confira que o atendimento normal continua.
