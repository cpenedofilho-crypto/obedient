# OES: primeiro recorte do OBEDIENT

O OES (Operational Efficiency Score) é uma proposta da Casa de IA. O **85,5** do simulador não é
uma medição. Nesta fatia, o código não dá nota final: só um peso (30% para conclusão) está
confirmado na proposta acessível, e ainda faltam calibrar a fórmula completa e a cobertura.

## Indicadores do piloto

- **Conclusão**: missões encerradas como `feito` / encerramentos sem cancelamento no intervalo.
  `não sei` e `não consegui` entram no denominador, nunca no numerador.
- **Conclusões com prova**: entre as encerradas como `feito`, quantas têm evidência positiva,
  com referência, na tentativa final. Isso não é uma medida de todo progresso intermediário.
  `sem_criterio` e `nao_sei` não contam como prova.
- **Canceladas**: informadas à parte. Denominador zero produz percentual nulo, não zero.

A leitura usa eventos existentes no outbox, uma ocorrência terminal por missão, e o registro de
evidências. A janela é [início, fim), de até 90 dias, pela data registrada no outbox. Missões
antigas sem evento não entram: não há retropreenchimento. Não cria evento novo, não instala
instrumentação, não coleta dados pessoais nem muda produção.

Use `lerOesPiloto` sob `comoUsuario`, com identidade resolvida no servidor. A função devolve
somente números agregados e datas. Ainda não há painel nem endpoint público para a leitura.
Antes de publicar nota, validar cobertura e calibrar pesos e indicadores em homologação.
