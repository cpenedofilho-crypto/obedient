# Action Engine: piloto WhatsApp

A ação é um item do catálogo existente. Não cria outro executor nem outra tela de aprovação. A opção no painel só aparece para o titular configurado com grant explícito `whatsapp_piloto.enviar` e consentimentos vigentes de contatos e comunicações. Sem configuração o app não oferece a função. Por desenho, a missão é exclusiva para essa ferramenta, em homologação. O ditado do Digital Self pode preencher o objetivo; nunca submete ou aprova sozinho.

- A pessoa informa o código do destinatário. O modelo não recebe números nem os nomes da lista. O servidor resolve o código internamente e mostra, no cartão de aprovação, nome, final do telefone, mensagem integral, assinatura e aviso de IA. O hash vincula o conteúdo e o destino efetivo, incluindo a linha emissora; trocar um número mesmo mantendo os quatro últimos dígitos invalida o cartão antigo.
- O Ethics Engine verifica ainda grant, consentimentos, assinatura e parada. A reserva em banco acontece antes da rede e limita a um envio por missão, inclusive se surgirem duas aprovações ou houver reinício. O gateway também deve tratar `idOperacao` como chave de idempotência. Nenhuma retentativa automática de envio.
- Aceito não quer dizer enviado ou entregue. O gateway retorna comprovante autenticado, com o mesmo ID de operação e mensagem. O servidor escolhe a explicação pelo comprovante persistido, sem confiar no texto do modelo. Timeout de chamada é incerto. Comprovante ainda ausente requer consulta/reconciliação, não reenvio.
- A tabela só guarda usuário, missão, aprovação e estado. Apagar dados remove a reserva e revoga os grants no mesmo fluxo; nenhuma autorização passada pode ser reutilizada. O mapeamento de contatos e as credenciais pertencem ao ambiente de homologação, não ao repositório. Não registrar telefones, corpo ou tokens em logs.
- Conectar a porta `GatewayWhatsAppPiloto` exige contrato autenticado de envio e comprovante com a infraestrutura de Coexistência. O gateway é responsável por checar janela de atendimento, consentimento do destinatário, opt-out e a linha correta antes do envio. A rota SDR existente não é um substituto para esse contrato. Sem contrato verificado não publicar ligação em produção nem usar credenciais das consultoras, da Bia ou da Loteria.
- O Action Engine original usava um gateway fictício nos testes; o adaptador correspondente está descrito abaixo. Não são incluídos disparo em massa, templates, mensagens de campanha, leitura de chats nem confirmação de entrega por voz.

## Adaptador do piloto Meta (PR seguinte)

O conector usa o [endpoint oficial de texto](https://www.postman.com/meta/whatsapp-business-platform/request/8gvd47s/send-text-message) e [webhooks assinados da Meta](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/). É uma linha de teste isolada: não usa a rota SDR da Bia, não muda o Motor e não conecta contas das consultoras nem da Loteria. A linha deve estar previamente cadastrada na Meta; este código não executa Embedded Signup.

1. Preparar banco/app/linha de teste separados, com `OBEDIENT_AMBIENTE=homologacao`; no Railway o nome do ambiente deve ser `homologacao`. Com a flag `OBEDIENT_WHATSAPP_PILOTO=ligado`, cadastrar `OBEDIENT_WHATSAPP_GRAPH_VERSION`, `OBEDIENT_WHATSAPP_WABA_ID`, `OBEDIENT_WHATSAPP_PHONE_NUMBER_ID`, `OBEDIENT_WHATSAPP_ACCESS_TOKEN`, `OBEDIENT_WHATSAPP_APP_SECRET`, `OBEDIENT_WHATSAPP_VERIFY_TOKEN`, `OBEDIENT_WHATSAPP_TITULAR` e `OBEDIENT_WHATSAPP_CONTATO_TESTE` (E.164 só dígitos). Guardar tokens no ambiente de homologação, não na conversa.
2. Aplicar migration aditiva somente nesse banco, executar com `OBEDIENT_AGENTE=ligado`, conectar o webhook `/api/whatsapp-piloto/meta` ao app de teste, assinando `messages`. O webhook valida HMAC sobre os bytes originais e verifica WABA, linha e destinatário.
3. Titular habilita permissões limitadas por 24h no painel. Contato envia `ATIVAR PILOTO` manualmente; `PARAR PILOTO` revoga imediatamente, e replays não prolongam a janela. Sem mensagem de entrada autorizada na janela de 24h não há envio de texto. O piloto não envia mensagem inicial nem template.
4. Na missão, escolher WhatsApp (homologação), informar o contato de código `teste`, rever o cartão e aprovar. O HTTP da Meta é somente aceite. O painel só muda para enviado ou entregue via webhook válido com as mesmas chaves. Use **Atualizar comprovantes** se o evento chegar depois. Nenhuma requisição de envio é repetida automaticamente.
5. Para desligar, remover a flag e revogar o token de teste na Meta; manter a tabela para auditoria, ou excluir pelo fluxo autorizado. O banco guarda HMACs, consentimento do piloto, datas e estados, nunca corpos dos webhooks, números ou credenciais.

Validação desta fatia usa HTTP da Meta simulado, webhook assinado com segredo fictício e banco de teste. Ainda é necessário validar a configuração real e o recebimento de status nessa conta de teste. Confirmação por voz é uma entrega separada.

## Comprovante em áudio

No cartão da missão, **Ouvir comprovante** pede ao servidor o estado mais recente da própria missão. Disponível só para o titular configurado com voz ativa no Digital Self. A resposta em áudio diferencia aceite, envio, entrega e ausência de confirmação. O servidor escolhe uma frase fixa e usa o mesmo adaptador ElevenLabs da prévia: não envia nome, número, texto de chat, descrição da missão, IDs nem permite que o navegador forneça a frase. O áudio não é guardado no app ou no servidor. A leitura só ocorre por toque, com limite de 3 gerações por minuto e 20 por janela de 24h por titular e processo; sempre há o comprovante em texto. Ouvir não envia nem repete mensagem. Sem ElevenLabs, não há reprodução nesse piloto.

## Guardian em observação (homologação)

Com um único piloto Meta configurado em homologação, a flag opcional
`OBEDIENT_GUARDIAN_WHATSAPP=observacao` habilita a observação no agendador
existente (volta a cada 30 segundos). O padrão é desligado. O detector observa
a trilha do titular configurado, não lê conversas e não tem cliente da Meta.
Três propostas distintas de WhatsApp marcadas como executadas nos últimos
cinco minutos geram um alerta na seção Atividade. Isso mede volume de
execuções aceitas pelo gateway, não identifica invasão, não conta tentativas
negadas ou de resultado incerto e não confirma entrega.

O alerta fica na trilha auditável já existente, com supressão por cinco minutos
contados do último alerta (inclusive entre réplicas ou após reinício). Uma
rajada continuada pode acender um novo alerta após a supressão. Essa fatia
não envia alertas externos nem bloqueia ou altera envios, permissões ou
credenciais. Falha do observador não bloqueia o agendador de missões.

Aplicar a migração 0026 no banco de homologação com autorização antes de
ligar. Para desligar, remover a flag; o histórico auditável fica intacto.
Calibrar o limiar com dados do piloto antes de propor qualquer contenção.
