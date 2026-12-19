// SPDX-License-Identifier: AGPL-3.0-only
import type { Database } from "@obedient/store-postgres";
import { postgresBindingResolver } from "../../whatsapp-hub/src/binding-resolver.js";
import { createReceiver } from "../../whatsapp-hub/src/receiver.js";

const ROUTER_DB = "OBEDIENT_WHATSAPP_PILOT_ROUTER_DATABASE_URL";
const INBOX_DB = "OBEDIENT_WHATSAPP_PILOT_INBOX_DATABASE_URL";
type Env = Record<string, string | undefined>;

function required(env: Env, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`defina ${key}`);
  return value;
}

function databaseUrl(env: Env, key: string): URL {
  try {
    const url = new URL(required(env, key));
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.username ||
      !url.hostname.endsWith(".railway.internal") || url.pathname !== "/obedient_piloto") throw new Error();
    return url;
  } catch {
    throw new Error(`${key} precisa apontar para o banco privado obedient_piloto`);
  }
}

/** Recepção de uma única linha, opt-in em homologação. Sem cadastro público nem envio. */
export function whatsappPilotInbound(env: Env, open: (key: string) => Database) {
  if (env.OBEDIENT_WHATSAPP_PILOT_INBOUND !== "ligado") return undefined;
  const expectedEnvironment = required(env, "OBEDIENT_WHATSAPP_PILOT_ENVIRONMENT_ID");
  if (env.RAILWAY_ENVIRONMENT_NAME !== "homologacao" || env.RAILWAY_ENVIRONMENT_ID !== expectedEnvironment) {
    throw new Error("WhatsApp piloto só pode iniciar no ambiente de homologação configurado");
  }
  const router = databaseUrl(env, ROUTER_DB);
  const inbox = databaseUrl(env, INBOX_DB);
  if (router.host !== inbox.host || router.username !== "hub_piloto_router" || inbox.username !== "hub_piloto_inbox") {
    throw new Error("WhatsApp piloto requer duas contas restritas distintas no mesmo banco isolado");
  }
  const wabaId = required(env, "OBEDIENT_WHATSAPP_PILOT_WABA_ID");
  const phoneId = required(env, "OBEDIENT_WHATSAPP_PILOT_PHONE_ID");
  const tenantId = required(env, "OBEDIENT_WHATSAPP_PILOT_TENANT_ID");
  const senderId = required(env, "OBEDIENT_WHATSAPP_PILOT_SENDER_ID");
  const testText = required(env, "OBEDIENT_WHATSAPP_PILOT_TEST_TEXT");
  if (!/^\d{1,32}$/.test(wabaId) || !/^\d{1,32}$/.test(phoneId) || !/^\d{6,20}$/.test(senderId) || tenantId.length > 128 || testText.length > 128) {
    throw new Error("identidade da linha piloto inválida");
  }
  const appSecret = required(env, "OBEDIENT_WHATSAPP_PILOT_APP_SECRET");
  const verifyToken = required(env, "OBEDIENT_WHATSAPP_PILOT_VERIFY_TOKEN");
  const resolve = postgresBindingResolver(open(ROUTER_DB));
  return createReceiver({
    appSecret, verifyToken, db: open(INBOX_DB),
    shouldPersist: event => event.sender === senderId && event.kind === "text" && event.textBody === testText,
    bindings: async (waba, phone) => {
      if (waba !== wabaId || phone !== phoneId) return [];
      return (await resolve(waba, phone)).filter(b => b.tenantId === tenantId);
    },
  });
}
