# OBEDIENT Experience — design original

A interface é um ponto de delegação de missões, não um catálogo de aplicativos. O produto conserva a identidade OBEDIENT, o símbolo próprio, a autoridade da pessoa e o motor existente. Mobile-first (320–430 px), tablet e desktop. Não inventar a disponibilidade de voz, vídeo, integrações, resultados ou estados.

## Direção visual
- Direção 03 (gelo/cobalto), escolhida pelo fundador em 29/12/2026 após comparação visual: fundo gelo #f2f5f9, painel branco #ffffff, superfície azul-gelo #e5ecf6, texto azul-marinho #17233a, secundário #4e6078, cobalto #294edb com texto branco #ffffff, realce #e0e8ff, borda de controle #71849f, separador #bfcbdb. Segurança: vermelho #b42335, sucesso #137448, atenção #78520e. Foco cobalto. Aparência clara explícita (inclusive controles nativos, PWA e ícone), símbolo original em cobalto sólido, sem copiar identidade de marca externa. Substitui a paleta off-white/laranja rejeitada.
- Tipografia do sistema, peso 650, hierarquia concentrada na pergunta e na ação. Espaço 16–26 px, alinhamento consistente, cantos 10–16 px. Uma ação primária por momento.
- Tela inicial de trabalho: saudação, atalhos, parada, compositor de missão com teto sempre visível e opções avançadas explícitas; decisões aguardando o usuário, missões e sistemas reais. Desktop acomoda composição e decisões lado a lado.
- Menu expõe as áreas reais. Aprovações, recusas, saída, revogação, memória e exportação continuam disponíveis. Parada não depende do menu e nunca é escondida por modal de confirmação.
- Sem métricas inventadas, sem copiar logos, fontes, imagens, dados ou componentes de terceiros.

## Auditoria e referências
- [Taste Skill](https://www.tasteskill.dev/) — direção visual própria, revisar margens, hierarquia e recortes em telas reais. O símbolo existente é a referência visual, sem dependência ou execução de scripts externos.
- [Vercel Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md) — semântica, foco, rótulos, teclado, alvos de toque, movimento reduzido, estado e erro honestos.
- [Awesome DESIGN.md](https://github.com/VoltAgent/awesome-design-md) — documentação persistente dos tokens, espaçamento, componentes e regras. Referência de organização visual, não reprodução de marca.
- [Playwright](https://github.com/microsoft/playwright-cli) — reutilizar Playwright já instalado e a suíte e2e com passkey virtual, banco isolado, axe e missões. A CLI adicional é opcional; não adicionar dependência desnecessária.
- Critérios: sem scroll horizontal; sem erros axe WCAG AA; campos e botões acessíveis; diálogo/menu com retorno de foco; dados de teste nunca publicados. Validar no Chromium em 390×844, 768 e desktop; não confundir simulação com S23 físico.

## Image to Code — refinamento visual 2
A captura real do primeiro candidato (CI #474, HTML/CSS em navegador a 320/390/768/1280) revelou que o botão de enviar ficava abaixo da primeira dobra em 320/390 px. A referência original [experience-mobile.svg](docs/design/experience-mobile.svg) fixa o objetivo de composição: menos altura no cabeçalho, contenção da parada sem escondê-la, orçamento na mesma linha e ação principal inteiramente visível a 320×844 e 390×844. A imagem descreve hierarquia e proporções, não substitui o HTML semântico. A implementação deve passar pelos mesmos fluxos reais e comparação de capturas, sem copiar marca de terceiro.

## Agent Workspace — revisão da composição (29/12)
O fundador aprovou a direção gelo/cobalto, mas rejeitou a aparência de página simples. O contraste visual agora se concentra no acolhimento do agente (degradê cobalto/marinho, órbita decorativa e símbolo original), no compositor em formato de superfície de mensagem e no controle de decisões. Navegação compacta com estado atual no celular; área de trabalho com trilho lateral no desktop, acesso aos sistemas e às permissões existentes. Menos cartões de mesmo peso e menos contornos decorativos. Não ocultar a parada: ela permanece acessível e explicada em faixa compacta antes da missão; a parada ativa mantém o alerta. O orçamento, o escopo e as opções mantêm a semântica e os controles reais. Não adicionar métricas, conversas, voz, agentes, ou estados de integração que o servidor não fornece. Os testes Playwright devem capturar entrada, menu e painel em 320/390/768/1280 e verificar navegação, foco, contraste e CTA na primeira dobra.

Revisão de captura: a CI inicial passou, mas a imagem desktop revelou sobreposição causada pela especificidade CSS dos seletores antigos. Corrigida a coluna do trilho e adicionado gate geométrico e hit-test dos controles de parada e envio em todos os tamanhos.
