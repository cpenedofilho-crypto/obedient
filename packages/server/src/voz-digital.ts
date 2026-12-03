// SPDX-License-Identifier: AGPL-3.0-only

export interface ConfigVozDigital {
  titular: string;
  voiceId: string;
  nome: string;
  apiKey: string;
  fetch?: typeof fetch;
}

const ROTA = "https://api.elevenlabs.io/v1/text-to-speech";
const FRASE = "Olá. Sou o avatar de inteligência artificial do OBEDIENT. Esta é uma prévia da minha voz.";
const LIMITE_AUDIO = 512 * 1024;

export function configurarVozDigital(env: NodeJS.ProcessEnv): ConfigVozDigital | undefined {
  const titular = env.OBEDIENT_VOZ_TITULAR?.trim();
  const voiceId = env.OBEDIENT_VOZ_ID?.trim();
  const nome = env.OBEDIENT_VOZ_NOME?.trim();
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  if (!titular || !voiceId || !nome || !apiKey) return undefined;
  if (!/^[A-Za-z0-9]{10,64}$/.test(voiceId) || nome.length > 64) throw new Error("Configuração inválida de voz digital");
  return { titular, voiceId, nome, apiKey };
}

/** Prévia sem dado pessoal: não aceita texto do navegador, URL, nem voz fornecida pela requisição. */
export function gerarPreviaVoz(c: ConfigVozDigital): Promise<string> {
  return sintetizar(c, FRASE);
}

const FRASES_RECIBO = {
  reservado: "O envio pelo WhatsApp ainda não foi confirmado.",
  aceito: "A mensagem foi aceita, mas o envio pelo WhatsApp ainda não foi confirmado.",
  enviado: "O WhatsApp confirmou o envio. A entrega ainda não foi confirmada.",
  entregue: "O WhatsApp confirmou a entrega da mensagem.",
  falhou: "O envio da mensagem pelo WhatsApp não foi confirmado.",
  incerto: "Não consegui confirmar o envio pelo WhatsApp. Confira antes de tentar novamente.",
} as const;

export function gerarVozRecibo(c: ConfigVozDigital, estado: keyof typeof FRASES_RECIBO): Promise<string> {
  return sintetizar(c, FRASES_RECIBO[estado]);
}

async function sintetizar(c: ConfigVozDigital, texto: string): Promise<string> {
  if (!/^[A-Za-z0-9]{10,64}$/.test(c.voiceId)) throw new Error("voz inválida");
  const r = await (c.fetch ?? fetch)(`${ROTA}/${c.voiceId}?output_format=mp3_44100_128`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: { "xi-api-key": c.apiKey, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({ text: texto, model_id: "eleven_multilingual_v2" }),
  });
  const leitor = r.body?.getReader();
  if (!leitor) throw new Error("áudio ausente");
  try {
    if (!r.ok || r.headers.get("content-type")?.split(";")[0]?.trim() !== "audio/mpeg") throw new Error("áudio inválido");
    const partes: Uint8Array[] = [];
    let tamanho = 0;
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      tamanho += value.length;
      if (tamanho > LIMITE_AUDIO) throw new Error("áudio excede limite");
      partes.push(value);
    }
    if (!tamanho) throw new Error("áudio vazio");
    return Buffer.concat(partes, tamanho).toString("base64");
  } finally {
    await leitor.cancel().catch(() => {});
    leitor.releaseLock();
  }
}
