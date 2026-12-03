# Digital Self: identidade V1

No painel web móvel, OBEDIENT Original permanece o padrão. No Digital Self, o titular pode escolher outro nome e usar um retrato opcional. O nome de exibição não é identidade de login, não muda a assinatura externa nem concede ferramentas ou acesso a outros perfis.

- JPEG/PNG da galeria é decodificado no navegador. Após recorte central e estilização local, envia-se um retrato RGB fixo (96×96, 27.648 bytes antes de base64), não o arquivo, metadados ou URL. Não há biometria, reconhecimento facial ou provedor externo de imagem. HEIC deve ser convertido no aparelho. O titular confirma o uso antes do primeiro envio e de cada substituição.
- GET/POST autenticados em `/api/identidade-digital` usam sessão, RLS, origem verificada em POST e vínculo da tela com a sessão atual. A rota é separada do painel para não guardar retrato na fila, no cache do app ou no IndexedDB. A trilha guarda o tipo de mudança, nunca nome ou pixels.
- Modo Original oculta o retrato, mas permite voltar ao Digital Self sem reenviar a foto. Remover retrato apaga os pixels e o consentimento ativo. Excluir identidade apaga a configuração e restaura o Original. A exportação inclui o perfil (`rgb24-base64-96x96`); o fluxo geral de exclusão remove o perfil na mesma transação.
- Migration aditiva `0022_digital_identity.sql`. Não mudar migrations anteriores. Rollback operacional: usar a versão anterior do servidor e manter a tabela, evitando perder dados; apagar dados só no fluxo explícito do titular. Backups seguem a retenção operacional do ambiente.
- Critério desta fatia: dois perfis independentes; salvar foto fictícia, recarregar, alternar modo e excluir; nenhuma imagem original, nome ou pixels em auditoria ou cache offline. Foto real do fundador só no piloto privado, com consentimento na tela.
- Fora desta fatia: ElevenLabs/voz personalizada, estados reais do agente e envio por WhatsApp. Não substituir a integração de voz sem localizar sua implementação e seu ambiente; o catálogo desta identidade não amplia permissões.

## Voz: piloto fechado

- O botão **Ditar no aparelho** só inicia reconhecimento se o navegador conseguir usar um pacote local `pt-BR`. Sem suporte, mantém o campo digitável e oferece o microfone do teclado como alternativa. Não há fallback silencioso para serviço remoto. Nada é enviado ao agente pelo ditado: a transcrição vai ao campo de objetivo, onde a pessoa revisa e decide se envia.
- O operador habilita o piloto só para um titular de homologação via `OBEDIENT_VOZ_TITULAR`, `OBEDIENT_VOZ_ID`, `OBEDIENT_VOZ_NOME` e `ELEVENLABS_API_KEY` no servidor. Voz precisa estar licenciada para esse uso. Nenhuma variável é necessária para o restante do app.
- A prévia usa uma única frase de teste, sem dados pessoais ou texto arbitrário. Após clicar para gerar, a pessoa reproduz a amostra. Há limite de 3 gerações/minuto e timeout. A escolha é explícita e revogável. Modo Original, excluir perfil e apagar tudo desvinculam a voz.
- Este piloto não cria clones, não envia gravações a fornecedores, não processa respostas de missões com ElevenLabs e não usa a voz para contatar terceiros. Não ativar em produção antes de validar conta, ID/licença da voz, custo e operação em homologação.
