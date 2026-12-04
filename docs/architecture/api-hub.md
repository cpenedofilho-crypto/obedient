# API Hub: catálogo e triagem para homologação

O catálogo de 20 candidatas continua sendo apenas descoberta. Nenhuma revisão de provedor é
incluída, nenhuma candidata muda para “ativa” e não há cliente HTTP nem registro de ferramentas.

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
autorizar efeitos concorrentes. Antes de conectar uma API real, implementar adaptador com contrato
fixo de rede, passar pelo Ethics Engine (grants e revogação vigentes, parada, consentimento e
auditoria) e reservar cota/orçamento de forma atômica e persistente. Não conectar em produção.
