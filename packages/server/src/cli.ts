// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
//
// Linha de comando do dono do servidor.
//
//   node --import tsx packages/server/src/cli.ts migrar
//   node --import tsx packages/server/src/cli.ts convite <usuario>
//   node --import tsx packages/server/src/cli.ts servir
//   node --import tsx packages/server/src/cli.ts chave       (gera uma chave nova para o cofre)
//   node --import tsx packages/server/src/cli.ts growth-os conceder|retirar <usuario>
//   node --import tsx packages/server/src/cli.ts growth-os conceder-codigo|retirar-codigo <usuario>   (M6: pedir código, sempre com aprovação)
//   node --import tsx packages/server/src/cli.ts mcp conceder|retirar <servidor> <usuario>
//   node --import tsx packages/server/src/cli.ts parada ver | ligar <motivo> | liberar   (parada geral: nenhum agente chama ferramenta)
//   node --import tsx packages/server/src/cli.ts deploys conceder|retirar <usuario>   (M7: ver deploys na Vercel, só leitura)
//   node --import tsx packages/server/src/cli.ts live orcamento|ver   (Live: abre o teto de US$ 1 do piloto, uma vez; mostra as chamadas)
//   node --import tsx packages/server/src/cli.ts live conciliar <chamada> <valor em US$ da fatura>
//
// Variáveis:
//   OBEDIENT_DATABASE_URL        conexão do SERVIDOR (papel de login membro de obedient_app/_operator/_auth)
//   OBEDIENT_OWNER_DATABASE_URL  conexão do DONO do schema (só migrar e convite)
//   OBEDIENT_ORIGIN              origem exata do app, ex.: https://obedient.exemplo.org
//   OBEDIENT_RP_ID               domínio das passkeys, ex.: obedient.exemplo.org (padrão: o host da origem)
//   OBEDIENT_PORT                porta (padrão 3010)
//   OBEDIENT_GOOGLE_CLIENT_ID     } cliente OAuth do Google (opcional: sem eles, as integrações ficam desligadas).
//   OBEDIENT_GOOGLE_CLIENT_SECRET }   Redirect cadastrado no Google: <OBEDIENT_ORIGIN>/api/conexoes/retorno
//   OBEDIENT_CHAVES_COFRE        chaves do cofre de credenciais, "id:base64,…" (gere com: cli.ts chave)
//   OBEDIENT_AGENTE              "ligado" para o servidor executar as missões com o modelo (padrão: desligado).
//                                A credencial da Anthropic vem do ambiente, como o SDK lê (ANTHROPIC_API_KEY).
//   OBEDIENT_MODELO              modelo do executor (padrão claude-opus-5-5; precisa estar na tabela de preços)
//   OBEDIENT_MODELO_PLANEJADOR   modelo do planejador (padrão claude-sonnet-5-5, decisão D28; idem)
//   OBEDIENT_ESFORCO             low | medium | high | xhigh | max (padrão high)
//   OBEDIENT_FALLBACK            "desligado" para não refazer no servidor o que os classificadores recusarem
//   OBEDIENT_CENTAVOS_POR_DOLAR  câmbio para o teto de custo das missões (padrão 600, isto é, R$ 6,00: a mais)
//   OBEDIENT_FUSO                fuso das pessoas (padrão America/Sao_Paulo)
//   OBEDIENT_GROWTH_OS_*         Growth OS por A2A (growth-os.ts), todas ou nenhuma:
//     _CARD_URL                  https://<growth-os>/.well-known/agent-card.json
//     _TOKEN_URL                 token endpoint do WorkOS (client_credentials)
//     _CLIENT_ID                 client_id da aplicação M2M (não é segredo)
//     _SEGREDO                   client secret da aplicação M2M (segredo do ambiente; nunca no repositório)
//     _USUARIOS                  quem pode receber a autoridade, ids separados por vírgula
//   OBEDIENT_MCP_SERVIDORES      servidores MCP de fora, em JSON (mcp-servidores.ts):
//                                [{"id":"motor_iga","nome":"Motor IGA","url":"https://…/mcp",
//                                  "token_env":"OBEDIENT_MCP_MOTOR_IGA_TOKEN","usuarios":["Juca"],
//                                  "ferramentas":["motor_quem_sou_eu", …]}]
//   OBEDIENT_MCP_<…>_TOKEN       o token de cada servidor (segredo do ambiente; o JSON só diz o NOME)
//   OBEDIENT_VERCEL_TOKEN        token da Vercel, de LEITURA, criado pela pessoa (segredo do ambiente)    } deploys.ts,
//   OBEDIENT_VERCEL_TIME         time da Vercel (team_…), se os projetos forem de um time (opcional)     } todas ou
//   OBEDIENT_DEPLOYS_PROJETOS    [{"id":"recupera_os","nome":"Recupera OS","projeto":"prj_…",           } nenhuma
//                                  "saude":"https://…/api/health"}]
//   OBEDIENT_DEPLOYS_USUARIOS    quem pode receber a autoridade, ids separados por vírgula
//   OBEDIENT_LIVE                "ligado" para a conversa por voz e câmera (live.ts). Sem ela, desligado. Exige as
//                                três abaixo. Na produção do Railway vale US$ 5 por mês; com
//                                OBEDIENT_AMBIENTE=homologacao, US$ 1 no total. Em outro lugar não liga
//   OBEDIENT_LIVE_USUARIO        a única pessoa que pode iniciar chamada
//   OBEDIENT_LIVE_ORGANIZACAO    a organização dela (separa o orçamento)
//   OBEDIENT_LIVE_OPENAI_KEY     chave do projeto da OpenAI só do Live (uma por ambiente; segredo do ambiente; nunca no repositório)
//   OBEDIENT_VERSAO              versão mostrada no /health (hex de 7 a 40; padrão: RAILWAY_GIT_COMMIT_SHA)
//   OBEDIENT_OPERADOR            nome de quem roda os comandos de conceder (padrão "cli"); a trilha grava
//                                o grant como concedido por "operador:<nome>", nunca como se fosse a pessoa

import pg from "pg";
import Anthropic from "@anthropic-ai/sdk";
import { systemClock } from "@obedient/core";
import { ehOperador } from "@obedient/ethics-engine";
import type { Esforco } from "@obedient/agent-orchestrator";
import { ModeloAnthropic } from "@obedient/modelo-anthropic";

/** Modelo padrão do planejador (decisão D28, 20/11/2026). */
export const MODELO_PLANEJADOR = "claude-sonnet-5-5";
import { fromPgPool, migrate } from "@obedient/store-postgres";
import { agendarMissoes } from "./agendador.ts";
import { executorDeMissoes } from "./executor.ts";
import { criarApi } from "./api.ts";
import { lerFontesExternas } from "./eventos-externos.ts";
import { servidorHttp } from "./http.ts";
import { versaoDoAmbiente } from "./saude.ts";
import { liberarParadaGeral, ligarParadaGeral, verParadaGeral } from "./parada.ts";
import { Passkeys } from "./passkeys.ts";
import { Cofre, Conexoes, lerChaves } from "@obedient/integrations";
import { PgLive, comoUsuario, motorNaTransacao } from "@obedient/store-postgres";
import { clienteGrowthOs, concederCodigoGrowthOs, concederComprasGrowthOs, concederGrowthOs, concederMarketingGrowthOs, retirarCodigoGrowthOs, retirarComprasGrowthOs, configGrowthOsDoAmbiente, retirarGrowthOs, retirarMarketingGrowthOs } from "./growth-os.ts";
import { TETO_PILOTO_MICROS, configLiveDoAmbiente, criarLive, modoDoAmbiente, tenantDoLive } from "./live.ts";
import { concederDeploys, configDeploysDoAmbiente, retirarDeploys } from "./deploys.ts";
import { type ServidorMcp, concederMcp, conexaoMcp, retirarMcp, servidoresMcpDoAmbiente, tokenDoAmbiente } from "./mcp-servidores.ts";
import { ConexoesMcp, comOAuth } from "./mcp-oauth.ts";

const ESFORCOS: readonly Esforco[] = ["low", "medium", "high", "xhigh", "max"];

/** O executor das missões, se o dono ligou. Erro de configuração para o servidor na subida, não depois. */
function agente(db: ReturnType<typeof banco>["db"], conexoes: Conexoes | null, servidoresMcp: ServidorMcp[], conexoesMcp: ConexoesMcp | null) {
  if (env("OBEDIENT_AGENTE") !== "ligado") {
    console.log("executor das missões desligado (OBEDIENT_AGENTE=ligado para ligar)");
    return;
  }
  const esforco = (env("OBEDIENT_ESFORCO") ?? "high") as Esforco;
  if (!ESFORCOS.includes(esforco)) throw new Error(`OBEDIENT_ESFORCO precisa ser ${ESFORCOS.join(" | ")}`);
  const centavosPorDolar = Number(env("OBEDIENT_CENTAVOS_POR_DOLAR") ?? 600);
  if (!Number.isFinite(centavosPorDolar) || centavosPorDolar <= 0) throw new Error("OBEDIENT_CENTAVOS_POR_DOLAR precisa ser um número positivo");
  const cliente = new Anthropic();
  const modelo = env("OBEDIENT_MODELO");
  const fallbacks = env("OBEDIENT_FALLBACK") !== "desligado";
  // Confere o modelo agora (sem preço conhecido, não sobe).
  const teste = new ModeloAnthropic({ cliente, ...(modelo ? { modelo } : {}), esforco, fallbacks });
  // Planejador (D28): Sonnet 5.5 por padrão. Só propõe o plano, sem ferramenta, e o código e a pessoa conferem.
  const planejador = new ModeloAnthropic({ cliente, modelo: env("OBEDIENT_MODELO_PLANEJADOR") ?? MODELO_PLANEJADOR, esforco, fallbacks });
  console.log(`modelos: executor ${teste.modelo}, planejador ${planejador.modelo}`);
  const growth = configGrowthOsDoAmbiente();
  console.log(growth ? `Growth OS por A2A ligado para ${growth.usuarios.size} pessoa(s)` : "Growth OS desligado (sem OBEDIENT_GROWTH_OS_*)");
  const deploys = configDeploysDoAmbiente();
  console.log(deploys ? `deploys (só leitura) ligados: ${deploys.projetos.map((p) => p.id).join(", ")}` : "deploys desligados (sem OBEDIENT_VERCEL_TOKEN / OBEDIENT_DEPLOYS_*)");
  if (servidoresMcp.length) console.log(`servidores MCP: ${servidoresMcp.map((s) => `${s.id} (${s.ferramentas.length} ferramentas${comOAuth(s) ? ", OAuth da pessoa" : ""})`).join(", ")}`);
  // Token de máquina (variável de ambiente) ou o da PESSOA, conectado no app (mcp-oauth.ts).
  const tokenDe = (s: ServidorMcp, u: string) => (comOAuth(s) ? async () => (conexoesMcp ? conexoesMcp.tokenDeAcesso(u, s.id) : null) : tokenDoAmbiente(s));
  const executar = executorDeMissoes({
    db,
    conexoes,
    mcp: servidoresMcp.length ? { servidores: servidoresMcp, conexao: (s, u) => conexaoMcp(s, tokenDe(s, u)) } : null,
    log: (e) => console.log(JSON.stringify(e)),
    growthOs: growth ? { cliente: clienteGrowthOs(growth), usuarios: growth.usuarios } : null,
    deploys,
    novoModelo: () => new ModeloAnthropic({ cliente, modelo: teste.modelo, esforco, fallbacks }),
    novoModeloPlanejador: () => new ModeloAnthropic({ cliente, modelo: planejador.modelo, esforco, fallbacks }),
    centavosPorDolar,
    clock: systemClock,
    ...(env("OBEDIENT_FUSO") ? { fuso: env("OBEDIENT_FUSO")! } : {}),
  });
  agendarMissoes({ db, executar, clock: systemClock });
  console.log(`executor das missões ligado (${teste.modelo}, esforço ${esforco}${fallbacks ? ", com fallback" : ""})`);
}

const env = (k: string) => process.env[k]?.trim() || undefined;

/** Quem concede pela linha de comando: o operador do servidor, registrado como tal (não como a pessoa). */
function operadorDaCli(): string {
  const por = `operador:${(env("OBEDIENT_OPERADOR") ?? "cli").toLowerCase()}`;
  if (!ehOperador(por)) throw new Error("OBEDIENT_OPERADOR: só letras minúsculas, números, ponto, hífen e sublinhado (até 64)");
  return por;
}

function banco(variavel: string) {
  const url = env(variavel);
  if (!url) throw new Error(`defina ${variavel}`);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // Conexão ociosa que o Postgres derruba (reinício, failover) emite erro no pool. Sem ouvinte, o
  // processo inteiro cai; com ele, o pool abre outra conexão no próximo pedido.
  pool.on("error", (e) => console.error(JSON.stringify({ evento: "banco.conexao_perdida", erro: e.message })));
  return { db: fromPgPool(pool), fechar: () => pool.end() };
}

async function main(argv: string[]) {
  const [comando, ...resto] = argv;
  if (comando === "migrar") {
    const { db, fechar } = banco("OBEDIENT_OWNER_DATABASE_URL");
    const feitas = await migrate(db);
    console.log(feitas.length ? `aplicadas: ${feitas.join(", ")}` : "nada a aplicar");
    return fechar();
  }
  if (comando === "convite") {
    const usuario = resto[0];
    if (!usuario) throw new Error("uso: convite <usuario>");
    const { db, fechar } = banco("OBEDIENT_OWNER_DATABASE_URL");
    const { codigo, venceEm } = await Passkeys.criarConvite(db, usuario);
    console.log(`convite para ${usuario}: ${codigo} (vale até ${venceEm.toISOString()}, uma vez só)`);
    return fechar();
  }
  if (comando === "chave") {
    console.log(`k${new Date().toISOString().slice(0, 10).replace(/-/g, "")}:${Cofre.novaChave()}`);
    return;
  }
  if (comando === "growth-os") {
    const [acao, usuario, teto] = resto;
    const acoes = ["conceder", "retirar", "conceder-compras", "retirar-compras", "conceder-codigo", "retirar-codigo", "conceder-marketing", "retirar-marketing"];
    if (!acao || !acoes.includes(acao) || !usuario) throw new Error("uso: growth-os conceder|retirar <usuario>  |  growth-os conceder-compras <usuario> <teto_em_micro_unidades>  |  growth-os retirar-compras <usuario>  |  growth-os conceder-codigo|retirar-codigo <usuario>  |  growth-os conceder-marketing|retirar-marketing <usuario>");
    const cfg = configGrowthOsDoAmbiente();
    if (!cfg) throw new Error("Growth OS desligado: defina as OBEDIENT_GROWTH_OS_*");
    const tetoMicros = Number(teto);
    if (acao === "conceder-compras" && !/^[0-9]+$/.test(teto ?? "")) throw new Error("conceder-compras pede o teto por compra, em micro-unidades (ex.: 100000)");
    const { db, fechar } = banco("OBEDIENT_DATABASE_URL");
    await comoUsuario(db, usuario, async (tx) => {
      const motor = motorNaTransacao(tx, { clock: systemClock });
      if (acao === "conceder") await concederGrowthOs(motor, cfg, usuario, systemClock.now(), operadorDaCli());
      else if (acao === "retirar") await retirarGrowthOs(motor, usuario);
      else if (acao === "conceder-compras") await concederComprasGrowthOs(motor, cfg, usuario, tetoMicros, systemClock.now(), operadorDaCli());
      else if (acao === "retirar-compras") await retirarComprasGrowthOs(motor, usuario);
      else if (acao === "conceder-codigo") await concederCodigoGrowthOs(motor, cfg, usuario, systemClock.now(), operadorDaCli());
      else if (acao === "retirar-codigo") await retirarCodigoGrowthOs(motor, usuario);
      else if (acao === "conceder-marketing") await concederMarketingGrowthOs(motor, cfg, usuario, systemClock.now(), operadorDaCli());
      else await retirarMarketingGrowthOs(motor, usuario);
    });
    console.log({
      conceder: `${usuario}: o agente pode ler o Growth OS por 30 dias (aparece no app e pode ser tirado)`,
      retirar: `${usuario}: autoridade no Growth OS retirada`,
      "conceder-compras": `${usuario}: o agente pode PROPOR compras no marketplace do Growth OS por 30 dias, até ${tetoMicros} micro-unidades cada; toda compra pede aprovação no app`,
      "retirar-compras": `${usuario}: autoridade de compra no Growth OS retirada`,
      "conceder-codigo": `${usuario}: o agente pode PROPOR tarefas de código ao Growth OS por 30 dias; cada uma pede aprovação no app, e lá passa por pessoas até o Pull Request (nunca merge)`,
      "retirar-codigo": `${usuario}: autoridade de pedir código ao Growth OS retirada`,
      "conceder-marketing": `${usuario}: o agente pode ler o marketing do Growth OS por 30 dias, só leitura (aparece no app e pode ser tirado)`,
      "retirar-marketing": `${usuario}: leitura de marketing no Growth OS retirada`,
    }[acao]);
    return fechar();
  }
  if (comando === "mcp") {
    const [acao, servidor, usuario] = resto;
    if ((acao !== "conceder" && acao !== "retirar") || !servidor || !usuario) throw new Error("uso: mcp conceder|retirar <servidor> <usuario>");
    const s = servidoresMcpDoAmbiente().find((x) => x.id === servidor);
    if (!s) throw new Error(`servidor MCP ${servidor} não está em OBEDIENT_MCP_SERVIDORES`);
    const { db, fechar } = banco("OBEDIENT_DATABASE_URL");
    await comoUsuario(db, usuario, async (tx) => {
      const motor = motorNaTransacao(tx, { clock: systemClock });
      if (acao === "conceder") await concederMcp(motor, s, usuario, systemClock.now(), operadorDaCli());
      else await retirarMcp(motor, s.id, usuario);
    });
    console.log(acao === "conceder" ? `${usuario}: o agente pode ler ${s.nome} por 30 dias (${s.ferramentas.length} ferramentas; aparece no app e pode ser tirado)` : `${usuario}: autoridade em ${s.nome} retirada`);
    return fechar();
  }
  if (comando === "parada") {
    const [acao, ...palavras] = resto;
    if (acao !== "ver" && acao !== "ligar" && acao !== "liberar") throw new Error("uso: parada ver | parada ligar <motivo> | parada liberar");
    const { db, fechar } = banco("OBEDIENT_DATABASE_URL");
    const estado = acao === "ver" ? await verParadaGeral(db, systemClock) : acao === "ligar" ? await ligarParadaGeral(db, systemClock, operadorDaCli(), palavras.join(" ")) : await liberarParadaGeral(db, systemClock, operadorDaCli());
    console.log(estado.ativa ? `PARADA GERAL LIGADA desde ${estado.desde}, por ${estado.por}: ${estado.motivo}. Nenhum agente chama ferramenta até: cli.ts parada liberar` : "parada geral desligada");
    return fechar();
  }
  if (comando === "deploys") {
    const [acao, usuario] = resto;
    if ((acao !== "conceder" && acao !== "retirar") || !usuario) throw new Error("uso: deploys conceder|retirar <usuario>");
    const cfg = configDeploysDoAmbiente();
    if (!cfg) throw new Error("deploys desligados: defina OBEDIENT_VERCEL_TOKEN, OBEDIENT_DEPLOYS_PROJETOS e OBEDIENT_DEPLOYS_USUARIOS");
    const { db, fechar } = banco("OBEDIENT_DATABASE_URL");
    await comoUsuario(db, usuario, async (tx) => {
      const motor = motorNaTransacao(tx, { clock: systemClock });
      if (acao === "conceder") await concederDeploys(motor, cfg, usuario, systemClock.now(), operadorDaCli());
      else await retirarDeploys(motor, usuario);
    });
    console.log(acao === "conceder" ? `${usuario}: o agente pode VER os deploys de ${cfg.projetos.length} projeto(s) na Vercel por 30 dias, só leitura (aparece no app e pode ser tirado)` : `${usuario}: autoridade de ver deploys retirada`);
    return fechar();
  }
  if (comando === "live") {
    const [acao, chamada, valor] = resto;
    // Não lê a chave da OpenAI: abrir orçamento e conciliar são contas do banco.
    const usuario = env("OBEDIENT_LIVE_USUARIO");
    const organizacao = env("OBEDIENT_LIVE_ORGANIZACAO");
    if (!usuario || !organizacao) throw new Error("defina OBEDIENT_LIVE_USUARIO e OBEDIENT_LIVE_ORGANIZACAO");
    const modo = modoDoAmbiente();
    const tenant = tenantDoLive(organizacao, modo, systemClock.now());
    const usd = (m: number | null) => (m === null ? "não informado" : `US$ ${(m / 1e6).toFixed(4)}`);
    if (acao !== "orcamento" && acao !== "ver" && acao !== "conciliar") throw new Error("uso: live orcamento | live ver | live conciliar <chamada> <valor em US$ da fatura>");
    if (acao === "conciliar" && (!chamada || !/^\d{1,3}(\.\d{1,6})?$/.test(valor ?? ""))) throw new Error("uso: live conciliar <chamada> <valor em US$ da fatura, ex.: 0.105>");
    if (acao === "orcamento" && modo === "mensal") throw new Error("na produção o orçamento do mês abre sozinho; o comando é só do piloto");
    const { db, fechar } = banco("OBEDIENT_DATABASE_URL");
    await comoUsuario(db, usuario, async (tx) => {
      const l = new PgLive(tx, usuario);
      if (acao === "orcamento") {
        await l.abrirOrcamento(tenant, TETO_PILOTO_MICROS);
        console.log(`orçamento do piloto aberto: ${usd(TETO_PILOTO_MICROS)}, para sempre (não se renova nem aumenta)`);
      } else if (acao === "conciliar") {
        const c = await l.conciliar(chamada!, Math.round(Number(valor) * 1e6), operadorDaCli(), systemClock.now());
        console.log(`${c.id}: conciliada. Estimado ${usd(c.estimadoMicros)}, confirmado pelo provedor ${usd(c.confirmadoMicros)}, faturado ${usd(c.faturadoMicros)}`);
      }
      const o = await l.lerOrcamento(tenant);
      console.log(o ? `teto ${usd(o.limiteMicros)}, gasto ${usd(o.gastoMicros)}, livre ${usd(o.disponivelMicros)}` : "orçamento ainda não aberto");
      if (acao === "ver") for (const c of await l.listar()) console.log(`${c.id} ${c.estado} (${c.motivo ?? "em andamento"}) ${c.despachadaEm.toISOString()} estimado ${usd(c.estimadoMicros)} confirmado ${usd(c.confirmadoMicros)} faturado ${usd(c.faturadoMicros)} uso ${JSON.stringify(c.uso)} medidas ${JSON.stringify(c.medidas)}`);
    });
    return fechar();
  }
  if (comando === "servir") {
    const origin = env("OBEDIENT_ORIGIN");
    if (!origin) throw new Error("defina OBEDIENT_ORIGIN");
    const rpId = env("OBEDIENT_RP_ID") ?? new URL(origin).hostname;
    const { db } = banco("OBEDIENT_DATABASE_URL");
    const porta = Number(env("OBEDIENT_PORT") ?? 3010);
    const idGoogle = env("OBEDIENT_GOOGLE_CLIENT_ID");
    const segredoGoogle = env("OBEDIENT_GOOGLE_CLIENT_SECRET");
    const google =
      idGoogle && segredoGoogle
        ? { cliente: { clientId: idGoogle, clientSecret: segredoGoogle, redirectUri: `${origin}/api/conexoes/retorno` }, cofre: new Cofre(lerChaves(env("OBEDIENT_CHAVES_COFRE"))) }
        : undefined;
    if (!google) console.log("integrações com o Google desligadas (sem OBEDIENT_GOOGLE_CLIENT_ID/SECRET)");
    const servidoresMcp = servidoresMcpDoAmbiente();
    const comOAuthDaPessoa = servidoresMcp.filter(comOAuth);
    if (comOAuthDaPessoa.length && !env("OBEDIENT_CHAVES_COFRE")) throw new Error("servidor MCP com oauth exige OBEDIENT_CHAVES_COFRE (a credencial da pessoa é guardada cifrada)");
    const conexoesMcp = comOAuthDaPessoa.length ? new ConexoesMcp(db, google?.cofre ?? new Cofre(lerChaves(env("OBEDIENT_CHAVES_COFRE"))), servidoresMcp, origin) : null;
    agente(db, google ? new Conexoes(db, google.cofre, google.cliente, fetch, systemClock) : null, servidoresMcp, conexoesMcp);
    const tokenMetricas = env("OBEDIENT_METRICAS_TOKEN");
    if (!tokenMetricas) console.log("métricas desligadas (sem OBEDIENT_METRICAS_TOKEN): /metrics responde 404");
    const versao = versaoDoAmbiente();
    console.log(versao ? `versão ${versao}` : "versão desconhecida (sem OBEDIENT_VERSAO nem RAILWAY_GIT_COMMIT_SHA)");
    // Eventos de sistemas externos (eventos-externos.ts): sem a variável, a rota não existe.
    const externos = lerFontesExternas(process.env);
    for (const a of externos.avisos) console.log(`eventos externos: ${a}`);
    if (externos.fontes.length) console.log(`eventos externos ligados: ${externos.fontes.map((f) => f.fonte).join(", ")}`);
    // Os mesmos sistemas que o executor oferece, para o app avisar o vencimento e renovar (acessos.ts).
    const acessos = { mcp: servidoresMcp, growthOs: configGrowthOsDoAmbiente()?.usuarios ?? null, deploys: configDeploysDoAmbiente()?.usuarios ?? null };
    // Piloto do Live: encerra antes de tudo o que um processo anterior tenha deixado aberto.
    // Configuração incompleta não derruba o resto do app: o Live fica desligado e o motivo vai para o log.
    let cfgLive: ReturnType<typeof configLiveDoAmbiente> = null;
    try {
      cfgLive = configLiveDoAmbiente();
    } catch (e) {
      console.error(`Live desligado: ${e instanceof Error ? e.message : String(e)}`);
    }
    const live = cfgLive ? criarLive(db, cfgLive, { exigirIdentificacao: true, clock: systemClock }, systemClock) : undefined;
    console.log(live ? `Live ligado (${cfgLive?.modo === "mensal" ? "produção: US$ 5 por mês" : "piloto de homologação: US$ 1 no total"})` : "Live desligado");
    if (live) {
      if (await live.recuperar()) console.log("Live: uma chamada aberta por outro processo foi encerrada");
      const sair = () => void live.encerrarTudo().finally(() => process.exit(0));
      process.once("SIGTERM", sair);
      process.once("SIGINT", sair);
    }
    servidorHttp(criarApi(db, { ...(live ? { live } : {}), rpName: "OBEDIENT", rpId, origin, versao, acessos, ...(tokenMetricas ? { tokenMetricas } : {}), ...(externos.fontes.length ? { eventosExternos: externos.fontes } : {}), ...(google ? { google } : {}), ...(conexoesMcp ? { mcp: { conexoes: conexoesMcp, servidores: servidoresMcp } } : {}) }), undefined, undefined, { live: !!live }).listen(porta, () => console.log(`OBEDIENT em ${origin} (porta ${porta})`));
    return;
  }
  throw new Error("comandos: migrar | convite <usuario> | chave | growth-os conceder|retirar <usuario> | mcp conceder|retirar <servidor> <usuario> | deploys conceder|retirar <usuario> | parada ver|ligar <motivo>|liberar | live orcamento|ver|conciliar | servir");
}

main(process.argv.slice(2)).catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
