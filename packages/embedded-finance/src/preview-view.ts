import { previewRondaFinance, RONDA_DEMO } from "./ronda.js";

const brl = (cents: number) => new Intl.NumberFormat("pt-BR", {style:"currency",currency:"BRL"}).format(cents / 100);

// Static read-only preview; no tokens, external requests or approval controls.
export function renderFinancePreview(): string {
  const result = previewRondaFinance();
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OBEDIENT | Finanças simuladas</title><style>body{font:1rem system-ui;max-width:42rem;margin:2rem auto;padding:1rem;color:#182230;background:#f5f7fa}main{background:white;padding:1.5rem;border-radius:1rem}dt{margin-top:1rem}dd{margin:0;font-size:1.5rem;font-weight:600}</style></head><body><main><h1>OBEDIENT — Finanças</h1><p role="status">Simulação com dados fictícios. Nenhuma transação real.</p><h2>Ronda — restaurante fictício</h2><dl><dt>Saldo projetado</dt><dd>${brl(result.projected)}</dd><dt>Reserva desejada</dt><dd>${brl(RONDA_DEMO.reserve)}</dd><dt>Necessidade de capital</dt><dd>${brl(result.gap)}</dd></dl><p>Qualquer operação financeira exigiria aprovação humana. Este painel não executa operações.</p></main></body></html>`;
}
