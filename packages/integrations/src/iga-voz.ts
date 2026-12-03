// SPDX-License-Identifier: AGPL-3.0-only

export type ConsultaIga = "motor.minha_carteira" | "motor.minha_agenda";

const COMANDOS: ReadonlyMap<string, ConsultaIga> = new Map([
  ["meus leads", "motor.minha_carteira"],
  ["quais sao meus leads", "motor.minha_carteira"],
  ["quais leads eu preciso atender", "motor.minha_carteira"],
  ["quem eu preciso atender hoje", "motor.minha_carteira"],
  ["minha agenda", "motor.minha_agenda"],
  ["o que tenho para hoje", "motor.minha_agenda"],
  ["quais sao meus retornos de hoje", "motor.minha_agenda"],
]);

/** O texto vindo da voz só escolhe uma operação de leitura. Não identifica a pessoa nem carrega argumentos. */
export function identificarConsultaIga(transcricao: string): ConsultaIga | null {
  if (transcricao.length > 160) return null;
  const frase = transcricao.normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase().trim().replace(/[?.!]+$/, "").trim().replace(/\s+/g, " ");
  return COMANDOS.get(frase) ?? null;
}

/**
 * Porta fornecida pelo servidor, vinculada à sessão da consultora pelo Motor.
 * O Motor continua responsável por autorizar cada consulta; aqui não se cria nem amplia identidade.
 */
export interface MotorIgaDaSessao {
  consultar(ferramenta: ConsultaIga): Promise<unknown>;
}

export type ResultadoConsultaIga =
  | { estado: "nao_suportado" }
  | { estado: "sem_conexao" }
  | { estado: "consultado"; ferramenta: ConsultaIga; dados: unknown };

export async function consultarIgaPorTexto(
  transcricao: string,
  motorDaSessao: MotorIgaDaSessao | null,
): Promise<ResultadoConsultaIga> {
  const ferramenta = identificarConsultaIga(transcricao);
  if (!ferramenta) return { estado: "nao_suportado" };
  if (!motorDaSessao) return { estado: "sem_conexao" };
  return { estado: "consultado", ferramenta, dados: await motorDaSessao.consultar(ferramenta) };
}
