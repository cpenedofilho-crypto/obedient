# Defense Factory v0.2 — homologação sintética

**Estado:** núcleo v0.1 integrado (#75); v0.2 oferece uma entrada de triagem autenticada apenas para homologação explícita. Não é defesa de produção. Não há scanner, acesso externo, comandos, credenciais, modelo, ação de contenção nem remediação automática nesta versão. Nenhuma migration.

## Fluxo

1. O servidor de homologação injeta um catálogo fechado de snapshots **sintéticos**, por usuário, repositório e SHA de 40 caracteres. O runtime normal não configura o catálogo; a rota também fica desligada com `NODE_ENV=production`.
2. `POST /api/defesa/homologacao/triagem` usa o cookie da sessão, proteção de origem/CSRF e limite de taxa existentes. O corpo aceita apenas `repository` e `revision`. Não recebe identidade, escopo, URL, comandos ou achados.
3. Com identidade da sessão e RLS dentro de `comoUsuario`, o catálogo precisa conter o snapshot **daquela pessoa**, repo e SHA, sem fallback. O Ethics Engine exige grant vigente de `defense.read_findings`, para o agente `obedient` e o sistema `defense:<owner/repo>`, categoria READ, risco LOW. Parada e revogação prevalecem. Sem autorização, não há triagem; uma política que exigir aprovação não executa nesta versão.
4. Reutiliza `@obedient/defense-factory`: deduplica por referência e conserva a maior severidade. Referências derivadas de digest, escopo e commit; nenhum conteúdo bruto sai. Um hash vincula o snapshot normalizado ao resultado, registrado na auditoria encadeada com grant e política. Em erro, falha fechada.
5. Resultado sempre marcado `synthetic`. Alerta simulado quando há achado high/critical. Não dispara notificações externas, não para serviços, não abre issue. Snapshot vazio não é atestado de segurança e digest não comprova veracidade externa.

## Modelo de ameaças e limites

Escopo inventado, identidade de outro usuário, revisão móvel, campos adicionais/injeção, falsa evidência, fonte não sintética, autorização revogada/expirada, ambiente produtivo, vazamento de dados e degradação da trilha. Catálogo fechado e congelado; limite de 256 achados/snapshot; tipos de regras e severidades enumerados. Sem material de exploração, payload de ataque ou dados de clientes. Rota de API retorna erro genérico para scope/autoridade negados. Auditoria por usuário existente, sem registrar texto de evidência. Uma autorização que requer aprovação não executa pela rota: eventual proposta não oferece execução de ferramenta nesta fase.

## Gates antes de qualquer expansão

- Provar via testes do endpoint: autenticação/CSRF, dois usuários, mesmo repo com snapshots próprios, repo alheio, grant ausente/revogado/expirado, parada de emergência, dedup, catálogo inválido, trilha e produção desativada.
- Próxima fase: coletores **somente leitura** explicitamente autorizados de metadados existentes (CI/dependências, logs minimizados, mudanças de permissões), prova de origem independente de modelo, persistência e deduplicação entre execuções. Não conectar coleta real até revisar escopo, tokens mínimos, privacidade/RLS, limites e testes.
- Integrar alertas ao Vigia e ao painel existente somente após validação. Achados ainda são candidatos a revisão humana, não incidentes comprovados.
- Corrigir código por branch isolada e revisar o diff. Remediação de produção exige aprovação vinculada ao payload/commit, plano de rollback e testes de autorização. A política de divulgação segue SECURITY.md.

## Piloto de evidência real do CI (v0.3, homologação)

O endpoint POST `/api/defesa/homologacao/ci` é separado da fixture sintética. Lê uma página limitada de execuções públicas de push de um único commit, exclusivamente no repositório oficial OBEDIENT. Sem tokens, logs, conteúdo de usuários, scanner, notificações ou alterações. CI com falha é um candidato a revisão operacional, não uma vulnerabilidade confirmada; ausência de execução, CI incompleto e erros são distinguíveis de CI aprovado. A fonte e o hash são registrados após autorização.

O servidor normal não ativa o módulo. Somente o ambiente Railway chamado `homologacao` cujo ID coincida com `OBEDIENT_DEFESA_CI_ENV_ID`, com `OBEDIENT_DEFESA_CI=ligado`, `OBEDIENT_DEFESA_CI_USUARIO` e `OBEDIENT_DEFESA_CI_REVISAO` (SHA exato) recebe a configuração. Não configurar em produção. O operador humano, após autorização explícita da pessoa, pode executar `cli.ts defesa-ci conceder <usuario>` (grant específico de 24h, revogável); apenas o próprio usuário revoga no app. Não concede na subida. A sessão, origem, escopo, grant, parada, rate limit e auditoria existentes continuam obrigatórios. Alterar o commit exige configuração explícita e nova autorização; não é monitoramento contínuo.

Aceite: teste de endpoint autenticado em ambiente isolado, verificação de leitura real, zero chamadas em negação, indisponibilidade ou resposta inválida tratada sem falso verde, CI e revisão da configuração de implantação. Desligar a variável de ativação e reimplantar; revogar grant é imediato e não precisa de rede. Não reusar credenciais ou banco de produção.
