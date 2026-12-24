import {
  decodeGlbFrame,
  type ClientMessage,
  type ServerMessage,
} from "../bridge/protocol.js";

export type BridgeConnectionState =
  | "standalone"
  | "connecting"
  | "connected"
  | "reconnecting";

export type MeshMetaMessage = Extract<ServerMessage, { type: "mesh" }>;
export type ErrorServerMessage = Extract<ServerMessage, { type: "error" }>;
export type HelloServerMessage = Extract<ServerMessage, { type: "hello" }>;
export type SvgServerMessage = Extract<ServerMessage, { type: "svg" }>;
export type SourceServerMessage = Extract<ServerMessage, { type: "source" }>;

export interface BridgeWsClientCallbacks {
  onStateChange: (state: BridgeConnectionState) => void;
  onHello: (msg: HelloServerMessage) => void;
  onEvaluating: (file: string, seq: number) => void;
  onMesh: (meta: MeshMetaMessage, glbBuffer: ArrayBuffer) => void;
  onSvg?: (msg: SvgServerMessage) => void;
  onSource?: (msg: SourceServerMessage) => void;
  onError: (msg: ErrorServerMessage) => void;
}

export function resolveBridgeWsUrl(loc: Location = window.location): string | null {
  const params = new URLSearchParams(loc.search);
  const explicit = params.get("ws");
  if (explicit && /^wss?:\/\//i.test(explicit)) {
    return explicit;
  }
  const isLoopback =
    loc.hostname === "127.0.0.1" ||
    loc.hostname === "localhost" ||
    loc.hostname === "[::1]";
  if (!isLoopback) {
    return null;
  }
  const proto = loc.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${loc.host}/ws`;
}

export class BridgeWsClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private retryDelayMs = 450;
  private disposed = false;
  private readonly pendingMeta = new Map<number, MeshMetaMessage>();
  private latestMeta: MeshMetaMessage | null = null;

  constructor(
    private readonly wsUrl: string,
    private readonly callbacks: BridgeWsClientCallbacks,
  ) {}

  connect(): void {
    if (this.disposed) return;
    this.callbacks.onStateChange("connecting");
    this.openSocket();
  }

  send(message: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }

  private openSocket(): void {
    if (this.disposed) return;
    const ws = new WebSocket(this.wsUrl);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.disposed) return;
      this.retryDelayMs = 450;
      this.callbacks.onStateChange("connected");
    });

    ws.addEventListener("message", (event) => {
      if (this.disposed) return;
      if (typeof event.data === "string") {
        this.handleText(event.data);
      } else if (event.data instanceof ArrayBuffer) {
        this.handleBinary(event.data);
      }
    });

    ws.addEventListener("close", () => {
      if (this.disposed) return;
      this.ws = null;
      this.callbacks.onStateChange("reconnecting");
      this.scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      // close 事件会接管重连，避免重复调度
    });
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(this.retryDelayMs * 1.6, 3000);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private handleText(raw: string): void {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }
    switch (msg.type) {
      case "hello":
        this.callbacks.onHello(msg);
        break;
      case "evaluating":
        this.callbacks.onEvaluating(msg.file, msg.seq);
        break;
      case "mesh":
        this.latestMeta = msg;
        this.pendingMeta.set(msg.seq, msg);
        // 清理过期元数据键
        if (this.pendingMeta.size > 16) {
          const oldest = this.pendingMeta.keys().next().value;
          if (oldest !== undefined) this.pendingMeta.delete(oldest);
        }
        break;
      case "svg":
        this.callbacks.onSvg?.(msg);
        break;
      case "source":
        this.callbacks.onSource?.(msg);
        break;
      case "error":
        this.callbacks.onError(msg);
        break;
      default:
        break;
    }
  }

  private handleBinary(raw: ArrayBuffer): void {
    let decoded: { seq: number; glb: Uint8Array };
    try {
      decoded = decodeGlbFrame(raw);
    } catch {
      return;
    }
    const meta = this.pendingMeta.get(decoded.seq) ?? this.latestMeta;
    this.pendingMeta.delete(decoded.seq);
    if (!meta) return;

    // 复制独立 ArrayBuffer 供 GLTFLoader.parse 安全读取
    const glbCopy = decoded.glb.slice().buffer;
    this.callbacks.onMesh(meta, glbCopy);
  }
}
