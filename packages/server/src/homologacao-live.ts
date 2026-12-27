// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
//
// Subida do ambiente isolado do Live (docs/operations/live-piloto.md). Só homologação.
//
//   node --import tsx packages/server/src/homologacao-live.ts preparar   antes de cada deploy: migrations,
//        papel do servidor, orçamento de US$ 1 (uma vez) e o convite, se houver
//   node --import tsx packages/server/src/homologacao-live.ts servir     o servidor, com o papel sem posse
//
// A única credencial de banco no ambiente é a do dono, gerada pela hospedagem. A do servidor sai dela
// por HMAC, então ninguém precisa criar, copiar nem ver senha. Sem a chave da OpenAI o servidor sobe com
// o Live desligado: nem a tela nem as rotas existem.

import { createHmac } from "node:crypto";
import { setTimeout as esperar } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { type Database, PgLive, comoUsuario, fromPgPool, migrate } from "@obedient/store-postgres";
import { MODELO_LIVE } from "./live-controle.ts";
import { TETO_PILOTO_MICROS, tenantDoLive } from "./live.ts";

type Ambiente = Record<string, string | undefined>;
const PAPEL = "obedient_live_servidor";

/** Recusa qualquer destino que não seja o banco privado do ambiente de homologação. */
export function conferirDestino(env: Ambiente): URL {
  if (env.RAILWAY_ENVIRONMENT_NAME !== "homologacao" || env.OBEDIENT_AMBIENTE !== "homologacao") throw new Error("isto só roda no ambiente homologacao");
  let dono: URL;
  try {
    dono = new URL(env.OBEDIENT_OWNER_DATABASE_URL ?? "");
  } catch {
    throw new Error("OBEDIENT_OWNER_DATABASE_URL ausente ou inválida");
  }
  if (!dono.hostname.endsWith(".railway.internal") || !dono.password) throw new Error("o banco tem de ser o da rede privada deste ambiente");
  return dono;
}

const senhaDoServidor = (dono: URL) => createHmac("sha256", decodeURIComponent(dono.password)).update("obedient-live:servidor").digest("hex");

export function urlDoServidor(dono: URL): string {
  const u = new URL(dono);
  u.username = PAPEL;
  u.password = senhaDoServidor(dono);
  return u.href;
}

/** O ambiente do processo do servidor: sem a credencial do dono e, sem chave da OpenAI, sem Live. */
export function ambienteDoServidor(env: Ambiente): Ambiente {
  const dono = conferirDestino(env);
  if (!env.RAILWAY_PUBLIC_DOMAIN) throw new Error("falta o domínio público do serviço");
  const { OBEDIENT_OWNER_DATABASE_URL: _dono, OBEDIENT_LIVE: _live, ...resto } = env;
  return { ...resto, OBEDIENT_DATABASE_URL: urlDoServidor(dono), OBEDIENT_ORIGIN: `https://${env.RAILWAY_PUBLIC_DOMAIN}`, ...(env.OBEDIENT_LIVE_OPENAI_KEY?.trim() ? { OBEDIENT_LIVE: "ligado" } : {}) };
}

/**
 * A chave vale e o projeto enxerga o modelo? Consulta o cadastro do modelo (GET /v1/models/{modelo}), que
 * não cria sessão nem consome. Só o status sai daqui: a mensagem de erro do provedor pode trazer parte da chave.
 */
export async function conferirChave(chave: string | undefined, base = "https://api.openai.com"): Promise<string> {
  if (!chave?.trim()) return "chave da OpenAI: ausente, Live desligado";
  let status: number;
  try {
    const r = await fetch(`${base}/v1/models/${MODELO_LIVE}`, { headers: { authorization: `Bearer ${chave.trim()}` }, redirect: "error", signal: AbortSignal.timeout(10_000) });
    status = r.status;
    await r.body?.cancel();
  } catch {
    return "chave da OpenAI: sem resposta do provedor, não deu para conferir";
  }
  if (status === 200) return `chave da OpenAI: aceita, e o projeto enxerga o ${MODELO_LIVE}`;
  if (status === 401) return "chave da OpenAI: RECUSADA (401)";
  if (status === 403) return "chave da OpenAI: sem permissão para consultar modelos (403), não deu para conferir o acesso";
  if (status === 404) return `chave da OpenAI: aceita, mas o projeto NÃO enxerga o ${MODELO_LIVE} (404)`;
  return `chave da OpenAI: resposta ${status}, não deu para conferir`;
}

/** Pode rodar a cada deploy: o que já existe fica como está, e o orçamento nunca se renova. */
export async function preparar(db: Database, dono: URL, env: Ambiente): Promise<string[]> {
  const usuario = env.OBEDIENT_LIVE_USUARIO?.trim();
  const organizacao = env.OBEDIENT_LIVE_ORGANIZACAO?.trim();
  if (!usuario || !organizacao) throw new Error("defina OBEDIENT_LIVE_USUARIO e OBEDIENT_LIVE_ORGANIZACAO");
  const feito = [`migrations aplicadas: ${(await migrate(db)).length}`];
  await db.query(`do $$ begin if not exists (select from pg_roles where rolname = '${PAPEL}') then create role ${PAPEL} nologin; end if; end $$`);
  // Hexadecimal de um HMAC: não há o que escapar.
  await db.query(`alter role ${PAPEL} login nosuperuser nocreatedb nocreaterole noreplication nobypassrls inherit password '${senhaDoServidor(dono)}'`);
  await db.query(`grant obedient_app, obedient_operator, obedient_auth to ${PAPEL}`);
  const tenant = tenantDoLive(organizacao);
  await comoUsuario(db, usuario, async (tx) => {
    const l = new PgLive(tx, usuario);
    const o = await l.lerOrcamento(tenant);
    if (o) {
      const chamadas = await l.listar();
      feito.push(`orçamento: já existia, US$ ${(o.disponivelMicros / 1e6).toFixed(4)} livre de US$ ${(o.limiteMicros / 1e6).toFixed(4)}; chamadas registradas: ${chamadas.length}`);
      // O mesmo que `live ver`: tempos, custo e uso. Conteúdo da conversa não existe no banco.
      const validade = new Map((await tx.query<{ id: string; em: Date | null }>("select id, provider_expira_em as em from obedient.live_sessions where user_id = $1", [usuario])).rows.map((v) => [v.id, v.em]));
      for (const c of chamadas)
        feito.push(
          `chamada ${JSON.stringify({ id: c.id, estado: c.estado, motivo: c.motivo, inicio: c.despachadaEm, fim: c.terminadaEm, camera: c.cameraUsada, reservado: c.reservadoMicros, estimado: c.estimadoMicros, confirmado: c.confirmadoMicros, faturado: c.faturadoMicros, uso: c.uso, medidas: c.medidas, limite_do_provedor: validade.get(c.id) })}`,
        );
      return;
    }
    await l.abrirOrcamento(tenant, TETO_PILOTO_MICROS);
    feito.push("orçamento: aberto em US$ 1");
  });
  // Só o hash do convite chega aqui; o código fica com quem convidou.
  const hash = env.OBEDIENT_LIVE_CONVITE_HASH?.trim();
  if (hash) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("OBEDIENT_LIVE_CONVITE_HASH inválido");
    const { rows } = await db.query(
      `insert into obedient.invites (code_hash, user_id, created_at, expires_at)
       select $1::text, $2::text, now(), now() + interval '24 hours' where not exists (select from obedient.credentials where user_id = $2::text)
       on conflict (code_hash) do nothing returning user_id`,
      [hash, usuario],
    );
    feito.push(rows.length ? "convite: criado, vale 24 h" : "convite: nada a criar");
  }
  return feito;
}

async function main(comando: string | undefined) {
  if (comando === "servir") {
    const env = ambienteDoServidor(process.env);
    for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
    Object.assign(process.env, env);
    process.argv = [process.argv[0]!, process.argv[1]!, "servir"];
    await import("./cli.ts");
    return;
  }
  if (comando !== "preparar") throw new Error("comandos: preparar | servir");
  const dono = conferirDestino(process.env);
  const pool = new pg.Pool({ connectionString: dono.href, max: 2, connectionTimeoutMillis: 3000 });
  try {
    for (let i = 0; ; i++) {
      try {
        await pool.query("select 1");
        break;
      } catch {
        if (i === 29) throw new Error("o banco privado não respondeu");
        await esperar(2000);
      }
    }
    for (const l of await preparar(fromPgPool(pool), dono, process.env)) console.log(l);
    // Só informa: uma dúvida aqui não derruba o deploy, e nada é tentado de novo.
    console.log(await conferirChave(process.env.OBEDIENT_LIVE_OPENAI_KEY));
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv[2]).catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
