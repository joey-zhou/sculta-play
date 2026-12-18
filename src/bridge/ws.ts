import { createHash } from "node:crypto";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import type { ClientMessage, ServerMessage } from "./protocol.js";

// 零外部依赖的 RFC 6455 WebSocket 服务端实现，用于 127.0.0.1 本地桥二进制与 JSON 推送
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD_BYTES = 128 * 1024 * 1024; // 128 MiB 防护上限

export const WS_OPCODE = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
} as const;

export interface WsDecodedFrame {
  fin: boolean;
  opcode: number;
  masked: boolean;
  payload: Buffer;
}

export function computeAcceptKey(secWebSocketKey: string): string {
  return createHash("sha1")
    .update(secWebSocketKey.trim() + WS_GUID)
    .digest("base64");
}

export function encodeWsFrame(
  opcode: number,
  payload: Uint8Array,
  fin = true,
): Buffer {
  const len = payload.byteLength;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) {
    headerLen = 4;
  } else if (len > 0xffff) {
    headerLen = 10;
  }

  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);

  if (len < 126) {
    out[1] = len;
  } else if (len <= 0xffff) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }

  if (len > 0) {
    Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(
      out,
      headerLen,
    );
  }
  return out;
}

export function decodeWsFrames(buffer: Buffer): {
  frames: WsDecodedFrame[];
  remainder: Buffer;
} {
  const frames: WsDecodedFrame[] = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const first = buffer[offset]!;
    const second = buffer[offset + 1]!;
    const fin = (first & 0x80) !== 0;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let payloadLen = second & 0x7f;
    let headerEnd = offset + 2;

    if (payloadLen === 126) {
      if (offset + 4 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(offset + 2);
      headerEnd = offset + 4;
    } else if (payloadLen === 127) {
      if (offset + 10 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(offset + 2);
      if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
        throw new Error(`WebSocket frame exceeds limit (${bigLen.toString()} bytes)`);
      }
      payloadLen = Number(bigLen);
      headerEnd = offset + 10;
    }

    if (payloadLen > MAX_PAYLOAD_BYTES) {
      throw new Error(`WebSocket frame exceeds limit (${payloadLen} bytes)`);
    }

    const maskLen = masked ? 4 : 0;
    const frameEnd = headerEnd + maskLen + payloadLen;
    if (frameEnd > buffer.length) break;

    let payload: Buffer;
    if (masked) {
      const maskStart = headerEnd;
      const dataStart = headerEnd + 4;
      payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = buffer[dataStart + i]! ^ buffer[maskStart + (i & 3)]!;
      }
    } else {
      payload = Buffer.from(buffer.subarray(headerEnd, frameEnd));
    }

    frames.push({ fin, opcode, masked, payload });
    offset = frameEnd;
  }

  return {
    frames,
    remainder: offset === 0 ? buffer : buffer.subarray(offset),
  };
}

export interface WsClient {
  readonly id: number;
  sendJson(message: ServerMessage): void;
  sendBinary(payload: Uint8Array): void;
  close(code?: number): void;
}

export interface WsServerHandlers {
  onConnect?: (client: WsClient) => void;
  onMessage?: (client: WsClient, message: ClientMessage) => void;
  onDisconnect?: (client: WsClient) => void;
}

export class WsBridgeServer {
  private readonly clients = new Set<WsClientImpl>();
  private nextClientId = 1;
  private readonly heartbeat: NodeJS.Timeout;
  private readonly upgradeListener: (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => void;

  constructor(
    private readonly httpServer: HttpServer,
    private readonly wsPath: string,
    private readonly handlers: WsServerHandlers = {},
  ) {
    this.upgradeListener = (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    };
    this.httpServer.on("upgrade", this.upgradeListener);
    this.heartbeat = setInterval(() => {
      for (const client of this.clients) {
        client.ping();
      }
    }, 25_000);
    this.heartbeat.unref();
  }

  get clientCount(): number {
    return this.clients.size;
  }

  broadcastJson(message: ServerMessage): void {
    const encoded = encodeWsFrame(
      WS_OPCODE.TEXT,
      Buffer.from(JSON.stringify(message), "utf8"),
    );
    for (const client of this.clients) {
      client.writeRaw(encoded);
    }
  }

  broadcastBinary(payload: Uint8Array): void {
    const encoded = encodeWsFrame(WS_OPCODE.BINARY, payload);
    for (const client of this.clients) {
      client.writeRaw(encoded);
    }
  }

  close(): void {
    clearInterval(this.heartbeat);
    this.httpServer.off("upgrade", this.upgradeListener);
    for (const client of this.clients) {
      client.close(1001);
    }
    this.clients.clear();
  }

  private handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const urlPath = (req.url ?? "/").split("?")[0];
    if (urlPath !== this.wsPath) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const upgrade = req.headers.upgrade?.toLowerCase();
    const key = req.headers["sec-websocket-key"];
    if (upgrade !== "websocket" || typeof key !== "string" || key.length === 0) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const accept = computeAcceptKey(key);
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n"),
    );

    const client = new WsClientImpl(
      this.nextClientId++,
      socket,
      (msg) => this.handlers.onMessage?.(client, msg),
      () => {
        if (this.clients.delete(client)) {
          this.handlers.onDisconnect?.(client);
        }
      },
    );
    this.clients.add(client);
    if (head.length > 0) {
      client.ingest(head);
    }
    this.handlers.onConnect?.(client);
  }
}

class WsClientImpl implements WsClient {
  private buffer: Buffer = Buffer.alloc(0);
  private fragOpcode: number | null = null;
  private fragChunks: Buffer[] = [];
  private closed = false;

  constructor(
    public readonly id: number,
    private readonly socket: Duplex,
    private readonly onMessage: (message: ClientMessage) => void,
    private readonly onClosed: () => void,
  ) {
    socket.on("data", (chunk: Buffer) => this.ingest(chunk));
    socket.on("error", () => this.cleanup());
    socket.on("close", () => this.cleanup());
    socket.on("end", () => this.cleanup());
  }

  sendJson(message: ServerMessage): void {
    this.writeRaw(
      encodeWsFrame(WS_OPCODE.TEXT, Buffer.from(JSON.stringify(message), "utf8")),
    );
  }

  sendBinary(payload: Uint8Array): void {
    this.writeRaw(encodeWsFrame(WS_OPCODE.BINARY, payload));
  }

  ping(): void {
    this.writeRaw(encodeWsFrame(WS_OPCODE.PING, Buffer.alloc(0)));
  }

  writeRaw(frame: Buffer): void {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(frame);
    } catch {
      this.cleanup();
    }
  }

  close(code = 1000): void {
    if (this.closed) return;
    const body = Buffer.allocUnsafe(2);
    body.writeUInt16BE(code, 0);
    this.writeRaw(encodeWsFrame(WS_OPCODE.CLOSE, body));
    this.cleanup();
    this.socket.end();
  }

  ingest(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer =
      this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    try {
      const { frames, remainder } = decodeWsFrames(this.buffer);
      this.buffer = remainder;
      for (const frame of frames) {
        this.handleFrame(frame);
      }
    } catch {
      this.close(1009);
    }
  }

  private handleFrame(frame: WsDecodedFrame): void {
    if (frame.opcode === WS_OPCODE.CLOSE) {
      this.close(1000);
      return;
    }
    if (frame.opcode === WS_OPCODE.PING) {
      this.writeRaw(encodeWsFrame(WS_OPCODE.PONG, frame.payload));
      return;
    }
    if (frame.opcode === WS_OPCODE.PONG) {
      return;
    }

    if (frame.opcode === WS_OPCODE.CONTINUATION) {
      if (this.fragOpcode === null) return;
      this.fragChunks.push(frame.payload);
      if (frame.fin) {
        const merged = Buffer.concat(this.fragChunks);
        const op = this.fragOpcode;
        this.fragOpcode = null;
        this.fragChunks = [];
        if (op === WS_OPCODE.TEXT) {
          this.dispatchText(merged.toString("utf8"));
        }
      }
      return;
    }

    if (!frame.fin) {
      this.fragOpcode = frame.opcode;
      this.fragChunks = [frame.payload];
      return;
    }

    if (frame.opcode === WS_OPCODE.TEXT) {
      this.dispatchText(frame.payload.toString("utf8"));
    }
  }

  private dispatchText(text: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || !("type" in parsed)) return;
    const msg = parsed as ClientMessage;
    if (msg.type === "ping" && typeof msg.t === "number") {
      this.sendJson({ type: "pong", t: msg.t });
      return;
    }
    if (msg.type === "request-reload" || msg.type === "request-svg") {
      this.onMessage(msg);
    }
  }

  private cleanup(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClosed();
  }
}
