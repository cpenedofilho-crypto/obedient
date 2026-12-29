// SPDX-License-Identifier: AGPL-3.0-only
// Inventário local para o operador: não cria conexões, grants, nem consulta terceiros.
import { servidoresMcpDoAmbiente } from "./mcp-servidores.ts";
import { configGrowthOsDoAmbiente } from "./growth-os.ts";
import { configDeploysDoAmbiente } from "./deploys.ts";

type Estado = "desligado" | "configurado" | "incompleto" | "invalido";
type Item = { sistema: string; estado: Estado; forma?: "oauth" | "servidor"; ferramentas?: number };

export function verificarConfiguracaoDoAgente(env: Record<string, string | undefined> = process.env) {
  const tem = (nome: string) => Boolean(env[nome]?.trim());
  const items: Item[] = [];
  const google = ["OBEDIENT_GOOGLE_CLIENT_ID","OBEDIENT_GOOGLE_CLIENT_SECRET","OBEDIENT_CHAVES_COFRE"];
  const googlePresente = google.slice(0, 2).some(tem);
  items.push({ sistema: "google", forma: "oauth", estado: !googlePresente ? "desligado" : google.every(tem) ? "configurado" : "incompleto" });
  try {
    const mcp = servidoresMcpDoAmbiente(env);
    if (!mcp.length) items.push({ sistema: "mcp", estado: "desligado" });
    for (const s of mcp) items.push({
      sistema: s.id,
      forma: s.oauth ? "oauth" : "servidor",
      estado: s.oauth ? (tem("OBEDIENT_CHAVES_COFRE") ? "configurado" : "incompleto") : (s.tokenEnv && tem(s.tokenEnv) ? "configurado" : "incompleto"),
      ferramentas: s.ferramentas.length,
    });
  } catch { items.push({ sistema: "mcp", estado: "invalido" }); }
  try { items.push({ sistema: "growth_os", forma: "servidor", estado: configGrowthOsDoAmbiente(env) ? "configurado" : "desligado" }); }
  catch { items.push({ sistema: "growth_os", estado: "invalido" }); }
  try { items.push({ sistema: "deploys", forma: "servidor", estado: configDeploysDoAmbiente(env) ? "configurado" : "desligado" }); }
  catch { items.push({ sistema: "deploys", estado: "invalido" }); }
  return { ok: !items.some(i => i.estado === "invalido" || i.estado === "incompleto"), itens: items,
    observacao: "Apenas configuração local. Credenciais, grant vigente e disponibilidade ainda exigem homologação; nenhuma autorização foi concedida." };
}
