// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Cláudio Penedo.
//
// Uma OpenAI de mentira, SÓ PARA TESTE: servidor local com as três rotas do Live (criar, canal de
// controle, desligar), falando HTTP e WebSocket de verdade. Permite provar o cliente inteiro sem rede,
// sem chave e sem custo. Não prova nada sobre a API real: latência, qualidade e cobrança só na chamada
// de verdade.

import { createHash } from "node:crypto";
import { type IncomingMessage, type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

export const CHAVE_FALSA = "chave-de-teste-nao-e-segredo";
export const SDP_RESPOSTA = "v=0\r\ns=resposta-falsa\r\n";

/** Uma mensagem de texto do servidor (sem máscara). */
function quadro(texto: string, opcode = 1): Buffer {
  const b = Buffer.from(texto, "utf8");
  const cab = b.length < 126 ? Buffer.from([0x80 | opcode, b.length]) : b.length < 65536 ? Buffer.from([0x80 | opcode, 126, b.length >> 8, b.length & 255]) : null;
  if (!cab) throw new Error("quadro grande demais para o teste");
  return Buffer.concat([cab, b]);
}

/** Lê os quadros do cliente (sempre mascarados). */
function leitor(aoTexto: (t: string) => void, aoFechar: () => void) {
  let resto = Buffer.alloc(0);
  return (pedaco: Buffer) => {
    resto = Buffer.concat([resto, pedaco]);
    for (;;) {
      if (resto.length < 2) return;
      const op = resto[0]! & 15;
      let n = resto[1]! & 127;
      let i = 2;
      if (n === 126) {
        if (resto.length < 4) return;
        n = resto.readUInt16BE(2);
        i = 4;
      }
      if (resto.length < i + 4 + n) return;
      const mascara = resto.subarray(i, i + 4);
      const dados = Buffer.from(resto.subarray(i + 4, i + 4 + n)).map((x, k) => x ^ mascara[k % 4]!);
      resto = resto.subarray(i + 4 + n);
      if (op === 8) aoFechar();
      else if (op === 1) aoTexto(Buffer.from(dados).toString("utf8"));
    }
  };
}

export class OpenAIFalsa {
  criacao: "ok" | "recusa" | "erro" | "cai" | "sem_sdp" = "ok";
  /** O canal de controle aceita conexão? */
  controle = true;
  /** Responde ao session.close? */
  fecha = true;
  /** O uso no fechamento; undefined = calcula pelo relógio. */
  uso: unknown = undefined;
  readonly corpos: Record<string, any>[] = [];
  readonly comandos: Record<string, any>[] = [];
  desligamentos = 0;
  anexos = 0;
  readonly abertas = new Map<string, number>();
  private readonly canais = new Set<Duplex>();
  private srv: Server | null = null;
  base = "";

  async subir(): Promise<this> {
    this.srv = createServer(async (req, res) => {
      const partes: Buffer[] = [];
      for await (const c of req) partes.push(c as Buffer);
      const responder = (status: number, j: unknown) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(j)));
      if (req.headers.authorization !== `Bearer ${CHAVE_FALSA}`) return responder(401, {});
      if (req.method === "POST" && req.url === "/v1/live/sessions") {
        this.corpos.push(JSON.parse(Buffer.concat(partes).toString("utf8")));
        if (this.criacao === "recusa") return responder(403, { error: { message: "detalhe do provedor" } });
        if (this.criacao === "erro") return responder(500, {});
        const id = `live_${this.corpos.length}`;
        this.abertas.set(id, Date.now());
        if (this.criacao === "cai") return req.socket.destroy();
        return responder(201, { session: { id }, transport: this.criacao === "sem_sdp" ? null : { type: "webrtc", sdp: SDP_RESPOSTA } });
      }
      if (req.method === "POST" && /^\/v1\/live\/sessions\/live_\d+\/hangup$/.test(req.url ?? "")) {
        this.desligamentos++;
        return responder(200, {});
      }
      responder(404, {});
    });
    this.srv.on("upgrade", (req: IncomingMessage, s: Duplex) => {
      const id = /^\/v1\/live\/sessions\/(live_\d+)\/attach$/.exec(req.url ?? "")?.[1];
      s.on("error", () => {});
      if (!this.controle || !id || !this.abertas.has(id) || req.headers.authorization !== `Bearer ${CHAVE_FALSA}`) return s.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      this.anexos++;
      const aceite = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      s.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${aceite}\r\n\r\n`);
      this.canais.add(s);
      s.on("close", () => this.canais.delete(s));
      this.emitir({ type: "session.started", event_id: "e1", session: { id, status: "active", expires_at: Math.floor(Date.now() / 1000) + 1800 } });
      s.on(
        "data",
        leitor(
          (t) => {
            const c = JSON.parse(t) as Record<string, any>;
            this.comandos.push(c);
            if (c.type === "session.close" && this.fecha) this.fechar(id);
          },
          () => s.end(),
        ),
      );
    });
    await new Promise<void>((ok) => this.srv!.listen(0, "127.0.0.1", ok));
    this.base = `http://127.0.0.1:${(this.srv.address() as AddressInfo).port}`;
    return this;
  }

  emitir(e: unknown): void {
    for (const s of this.canais) s.write(quadro(JSON.stringify(e)));
  }

  fechar(id: string, reason = "close_requested"): void {
    const desde = this.abertas.get(id);
    if (desde === undefined) return;
    this.abertas.delete(id);
    const s = Math.max(15, Math.ceil((Date.now() - desde) / 1000));
    this.emitir({ type: "session.closed", event_id: "fim", reason, session: { id }, usage: this.uso === undefined ? { seconds: s, active_seconds: s, paused_seconds: 0 } : this.uso });
  }

  /** A rede entre o servidor e o provedor cai. */
  derrubarCanais(): void {
    for (const s of this.canais) s.destroy();
  }

  async descer(): Promise<void> {
    this.derrubarCanais();
    this.srv?.closeAllConnections();
    await new Promise((ok) => (this.srv ? this.srv.close(ok) : ok(null)));
  }
}
