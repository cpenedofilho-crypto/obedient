# API Hub: catálogo e triagem para homologação

O catálogo de 20 candidatas continua sendo apenas descoberta. Nenhuma revisão de provedor é
incluída e nenhuma candidata muda para “ativa” pelo catálogo.

A triagem do Integration Gateway avalia um registro interno de revisão humana com prazo, fontes
HTTPS para termos e limites, indicação de que o uso comercial foi verificado e de que a candidata
está disponível para homologação. Os testes usam somente registros sintéticos. A triagem não
interpreta termos legais, não faz sondagem de disponibilidade e não valida a origem das fontes por
si só: essas verificações cabem à revisão humana antes de qualquer integração real.

A primeira etapa admite apenas GET de dados públicos em homologação, risco baixo ou médio e
permissão explícita por API e capacidade (curingas não bastam). As cotas examinadas precisam
corresponder à organização, ao principal, à API, à capacidade, à missão e ao minuto corrente.
No limite de requisições ou quando a próxima ação ultrapassaria o orçamento, a triagem bloqueia.

`elegivel_homologacao` significa que a candidata pode avançar para a avaliação do adaptador.
O resultado sempre tem `executavel: false`. A fotografia da cota não é uma reserva e não pode
autorizar efeitos concorrentes. O executor de piloto não usa essa fotografia como autorização: confere o Ethics Engine, o grant exato
e a parada e reserva a cota atomicamente na trilha, antes de transmitir. Não conectar em produção.

## Primeiros adaptadores de dados públicos

- **Recupera OS:** consulta somente à Meta Selic (série SGS 432, um ponto) do [Banco Central](https://dadosabertos.bcb.gov.br/dataset/432-taxa-de-juros---meta-selic-definida-pelo-copom). Retorna data, percentual anual e fonte; não calcula juros de contratos, não altera cobranças, não usa cadastro de cliente. O metadado oficial informa ODbL. Rever requisitos de atribuição e redistribuição antes de armazenar ou republicar dados.
- **Growth OS:** consulta à lista de municípios por UF do [IBGE](https://servicodados.ibge.gov.br/api/docs/localidades), com código e nome do município e fonte. O argumento é uma das 27 siglas brasileiras, não um endereço ou lead. Produção aguarda validação dos termos aplicáveis.

Os adaptadores usam o transporte protegido já existente, destinos HTTPS fixos, sem autenticação,
redirect, retries nem texto livre na URL. Aceitam apenas JSON dentro dos limites definidos, validam
e projetam os campos; a origem acompanha o resultado, que continua sendo dado externo.

A verificação funcional usou consultas às fontes oficiais sem dados privados e validou o formato
obtido no parser. A rede restrita do ambiente de desenvolvimento impediu o transporte nativo via
DNS direto; não há teste de rede do serviço Railway nem foi feito deploy desta branch. As ferramentas só entram no catálogo quando o servidor de homologação receber configuração
interna, titular e revisão explícitos; o CLI não as habilita automaticamente. A execução passa
pelo Ethics Engine, exige grant exato para a ação e revalida a parada e o grant ao reservar a
cota. A trilha registra a reserva com o grant e a missão, sem payload ou resposta. O piloto
admite apenas custo de provedor zero, até três chamadas por minuto por pessoa e ferramenta e
quatro por missão. Falha de rede consome a reserva. Municípios saem em páginas de até 50.

Para habilitar no ambiente isolado, fornecer a configuração de revisões a partir de fonte
interna confiável, conceder os grants específicos ao titular e verificar rede e portão de controle
do Railway. A validação nesta fatia usa transporte simulado para a chamada governada. Obter
aprovação separada para disponibilizar aos consumidores ou alterar produção.
