// SPDX-License-Identifier: AGPL-3.0-only
// Pure decision helper; never grants authority or executes tools.
export type Progresso = Readonly<{ estrategia: string; evidencia: string | null }>;
export type Decisao = { tipo: "continuar" | "alternar"; estrategia: string } | { tipo: "bloquear" };
/** Evidence identifiers must originate from a trusted verifier, not model output. */
export function decidirEstrategia(historico: readonly Progresso[], permitidas: readonly string[], limite = 2): Decisao {
  if (!Number.isSafeInteger(limite) || limite < 1) throw new RangeError("limite inválido");
  const opcoes = [...new Set(permitidas)];
  const atual = historico.at(-1)?.estrategia;
  if (!atual || !opcoes.includes(atual)) return opcoes[0] ? { tipo: "alternar", estrategia: opcoes[0] } : { tipo: "bloquear" };
  const vistas = new Set<string>();
  const falhas = new Map<string, number>();
  for (const passo of historico) {
    if (passo.evidencia && !vistas.has(passo.evidencia)) {
      vistas.add(passo.evidencia);
      falhas.clear();
    } else {
      falhas.set(passo.estrategia, (falhas.get(passo.estrategia) ?? 0) + 1);
    }
  }
  if ((falhas.get(atual) ?? 0) < limite) return { tipo: "continuar", estrategia: atual };
  const alternativa = opcoes.find(e => e !== atual && (falhas.get(e) ?? 0) < limite);
  return alternativa ? { tipo: "alternar", estrategia: alternativa } : { tipo: "bloquear" };
}
