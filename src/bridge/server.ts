import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  encodeGlbFrame,
  SUPPORTED_EXPORT_FORMATS,
  type ExportFormat,
  type ServerMessage,
} from "./protocol.js";
import { ScultaRunner, type EvalFailure, type EvalSuccess } from "./runner.js";
import { DebouncedFileWatcher } from "./watcher.js";
import { WsBridgeServer, type WsClient } from "./ws.js";

const LOOPBACK_HOST = "127.0.0.1";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const EXPORT_CONTENT_TYPES: Record<ExportFormat, string> = {
  "3mf": "model/3mf",
  stl: "model/stl",
  step: "application/step",
  glb: "model/gltf-binary",
  svg: "image/svg+xml; charset=utf-8",
  pdf: "application/pdf",
};

const MAX_SOURCE_BYTES = 1024 * 1024;

function isLoopbackOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

async function readRequestBodyUtf8(
  req: IncomingMessage,
  maxBytes: number,
): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error(`Request body exceeds ${maxBytes} bytes limit.`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface BridgeServerOptions {
  version: string;
  port: number;
  targetFile: string | null;
  watch: boolean;
  scultaBin: string;
  scultaArgsPrefix?: readonly string[];
  debounceMs?: number;
  timeoutMs?: number;
  webRootDir?: string;
  onLog?: (line: string) => void;
}

export interface BridgeServerHandle {
  readonly url: string;
  readonly wsUrl: string;
  readonly port: number;
  triggerEval(): void;
  close(): Promise<void>;
}

interface LastGoodState {
  seq: number;
  file: string;
  source: string;
  evalMs: number;
  glb: Buffer;
  glbSha256: string;
  svg: string | null;
  triCount: number | null;
  bbox: EvalSuccess["bbox"];
  lint: EvalSuccess["lint"];
  lintReport: EvalSuccess["lintReport"];
  timestamp: number;
}

function defaultWebRootDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  // 编译后位于 dist/bridge/server.js，静态前端产物位于 dist/web
  return path.resolve(currentDir, "..", "web");
}

function isExportFormat(value: string | null): value is ExportFormat {
  return value !== null && (SUPPORTED_EXPORT_FORMATS as readonly string[]).includes(value);
}

export async function startBridgeServer(
  options: BridgeServerOptions,
): Promise<BridgeServerHandle> {
  const webRoot = path.resolve(options.webRootDir ?? defaultWebRootDir());
  const targetAbs = options.targetFile ? path.resolve(options.targetFile) : null;
  const targetLabel = targetAbs ? path.basename(targetAbs) : null;
  const runner = new ScultaRunner({
    scultaBin: options.scultaBin,
    ...(options.scultaArgsPrefix ? { scultaArgsPrefix: options.scultaArgsPrefix } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });

  let seq = 0;
  let lastSource: string | null = null;
  let lastGood: LastGoodState | null = null;
  let lastError: (EvalFailure & { seq: number; file: string; timestamp: number }) | null = null;

  const httpServer: Server = createServer((req, res) => {
    void handleHttpRequest(req, res);
  });

  const wsServer = new WsBridgeServer(httpServer, "/ws", {
    onConnect: (client) => syncInitialState(client),
    onMessage: (client, message) => {
      if (message.type === "request-reload") {
        watcher?.triggerNow();
      } else if (message.type === "request-svg" && lastGood?.svg) {
        client.sendJson({
          type: "svg",
          seq: lastGood.seq,
          file: lastGood.file,
          svg: lastGood.svg,
        });
      }
    },
  });

  const evaluateSource = async (source: string): Promise<void> => {
    if (!targetAbs || !targetLabel) return;
    const currentSeq = ++seq;
    const startedTs = Date.now();
    lastSource = source;

    wsServer.broadcastJson({
      type: "source",
      seq: currentSeq,
      file: targetLabel,
      source,
    });
    wsServer.broadcastJson({
      type: "evaluating",
      seq: currentSeq,
      file: targetLabel,
      timestamp: startedTs,
    });

    const result = await runner.evaluate(source, path.dirname(targetAbs));
    if (result.ok) {
      lastError = null;
      lastGood = {
        seq: currentSeq,
        file: targetLabel,
        source,
        evalMs: result.evalMs,
        glb: result.glb,
        glbSha256: result.glbSha256,
        svg: result.svg,
        triCount: result.triCount,
        bbox: result.bbox,
        lint: result.lint,
        lintReport: result.lintReport,
        timestamp: Date.now(),
      };
      const meshMeta: ServerMessage = {
        type: "mesh",
        seq: lastGood.seq,
        file: lastGood.file,
        evalMs: lastGood.evalMs,
        glbBytes: lastGood.glb.byteLength,
        glbSha256: lastGood.glbSha256,
        triCount: lastGood.triCount,
        bbox: lastGood.bbox,
        hasSvg: lastGood.svg !== null,
        lint: lastGood.lint,
        lintReport: lastGood.lintReport,
        timestamp: lastGood.timestamp,
      };
      wsServer.broadcastJson(meshMeta);
      wsServer.broadcastBinary(encodeGlbFrame(lastGood.seq, lastGood.glb));
      if (lastGood.svg) {
        wsServer.broadcastJson({
          type: "svg",
          seq: lastGood.seq,
          file: lastGood.file,
          svg: lastGood.svg,
        });
      }
      options.onLog?.(
        `[eval #${lastGood.seq}] ${targetLabel} ok in ${lastGood.evalMs}ms (${lastGood.glb.byteLength} bytes, sha256=${lastGood.glbSha256.slice(0, 12)}, ${lastGood.triCount ?? "?"} tris, ${lastGood.lint})`,
      );
      return;
    }

    // 求值失败时保留 lastGood，仅推送非破坏性错误消息
    lastError = {
      ...result,
      seq: currentSeq,
      file: targetLabel,
      timestamp: Date.now(),
    };
    wsServer.broadcastJson({
      type: "error",
      seq: lastError.seq,
      file: lastError.file,
      evalMs: lastError.evalMs,
      exitCode: lastError.exitCode,
      timedOut: lastError.timedOut,
      summary: lastError.summary,
      diagnostics: lastError.diagnostics,
      rawStderr: lastError.rawStderr,
      timestamp: lastError.timestamp,
    });
    options.onLog?.(`[eval #${currentSeq}] ${targetLabel} failed: ${result.summary}`);
  };

  let watcher: DebouncedFileWatcher | null = null;
  if (targetAbs) {
    watcher = new DebouncedFileWatcher({
      filePath: targetAbs,
      ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
      onChange: evaluateSource,
      onReadError: (err) => {
        const currentSeq = ++seq;
        lastError = {
          ok: false,
          seq: currentSeq,
          file: targetLabel ?? options.targetFile ?? "unknown",
          evalMs: 0,
          exitCode: null,
          timedOut: false,
          summary: `Cannot read target file: ${err.message}`,
          diagnostics: [
            {
              severity: "error",
              message: err.message,
              line: null,
              column: null,
              code: "FS_READ_ERROR",
            },
          ],
          rawStderr: err.message,
          timestamp: Date.now(),
        };
        wsServer.broadcastJson({
          type: "error",
          seq: lastError.seq,
          file: lastError.file,
          evalMs: 0,
          exitCode: null,
          timedOut: false,
          summary: lastError.summary,
          diagnostics: lastError.diagnostics,
          rawStderr: lastError.rawStderr,
          timestamp: lastError.timestamp,
        });
      },
    });
  }

  function syncInitialState(client: WsClient): void {
    client.sendJson({
      type: "hello",
      version: options.version,
      mode: options.watch ? "watch" : "preview",
      file: targetLabel,
      watchActive: Boolean(options.watch && targetAbs),
      exportFormats: targetAbs ? [...SUPPORTED_EXPORT_FORMATS] : [],
    });
    if (lastSource !== null && targetLabel) {
      client.sendJson({
        type: "source",
        seq,
        file: targetLabel,
        source: lastSource,
      });
    }
    if (lastGood) {
      client.sendJson({
        type: "mesh",
        seq: lastGood.seq,
        file: lastGood.file,
        evalMs: lastGood.evalMs,
        glbBytes: lastGood.glb.byteLength,
        glbSha256: lastGood.glbSha256,
        triCount: lastGood.triCount,
        bbox: lastGood.bbox,
        hasSvg: lastGood.svg !== null,
        lint: lastGood.lint,
        lintReport: lastGood.lintReport,
        timestamp: lastGood.timestamp,
      });
      client.sendBinary(encodeGlbFrame(lastGood.seq, lastGood.glb));
      if (lastGood.svg) {
        client.sendJson({
          type: "svg",
          seq: lastGood.seq,
          file: lastGood.file,
          svg: lastGood.svg,
        });
      }
    }
    if (lastError) {
      client.sendJson({
        type: "error",
        seq: lastError.seq,
        file: lastError.file,
        evalMs: lastError.evalMs,
        exitCode: lastError.exitCode,
        timedOut: lastError.timedOut,
        summary: lastError.summary,
        diagnostics: lastError.diagnostics,
        rawStderr: lastError.rawStderr,
        timestamp: lastError.timestamp,
      });
    }
  }

  async function handleExportRequest(
    req: IncomingMessage,
    res: ServerResponse,
    queryString: string,
  ): Promise<void> {
    const params = new URLSearchParams(queryString);
    const fmt = params.get("format")?.toLowerCase() ?? null;
    if (!isExportFormat(fmt)) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          error: `Unsupported export format. Allowed: ${SUPPORTED_EXPORT_FORMATS.join(", ")}`,
        }),
      );
      return;
    }

    if (!lastGood || !targetAbs) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "No active evaluated .sculta model to export." }));
      return;
    }

    const baseName = lastGood.file.replace(/\.sculta$/i, "").replace(/[^a-zA-Z0-9._-]+/g, "-");
    const sendArtifact = (data: Buffer): void => {
      res.writeHead(200, {
        "Content-Type": EXPORT_CONTENT_TYPES[fmt],
        "Content-Length": String(data.byteLength),
        "Content-Disposition": `attachment; filename="${baseName}.${fmt}"`,
        "Cache-Control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : data);
    };

    if (fmt === "glb") {
      res.writeHead(200, {
        "Content-Type": EXPORT_CONTENT_TYPES[fmt],
        "Content-Length": String(lastGood.glb.byteLength),
        "Content-Disposition": `attachment; filename="${baseName}.${fmt}"`,
        "X-Content-SHA256": lastGood.glbSha256,
        "Cache-Control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : lastGood.glb);
      return;
    }
    if (fmt === "svg" && lastGood.svg) {
      sendArtifact(Buffer.from(lastGood.svg, "utf8"));
      return;
    }

    const exported = await runner.exportArtifact(
      lastGood.source,
      fmt,
      path.dirname(targetAbs),
    );
    if (!exported.ok) {
      const statusCode = exported.unsupported ? 501 : 422;
      res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          error: exported.summary,
          ...(exported.unsupported ? { unsupported: true } : {}),
        }),
      );
      return;
    }
    sendArtifact(exported.data);
  }

  async function handleSourceRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (req.method === "GET" || req.method === "HEAD") {
      if (!targetAbs || !targetLabel) {
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "No active .sculta file attached." }));
        return;
      }
      const source = lastSource ?? (await readFile(targetAbs, "utf8").catch(() => ""));
      const payload = JSON.stringify({
        file: targetLabel,
        source,
        writable: options.watch,
      });
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : payload);
      return;
    }

    if (req.method === "PUT") {
      // 安全边界：仅 --watch 模式且同源 loopback 请求允许回写目标 .sculta 脚本
      if (!isLoopbackOrigin(req.headers.origin)) {
        res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Cross-origin source writes are blocked." }));
        return;
      }
      if (!options.watch || !targetAbs || !targetLabel) {
        res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Editing requires local --watch mode." }));
        return;
      }

      let rawBody: string;
      try {
        rawBody = await readRequestBodyUtf8(req, MAX_SOURCE_BYTES);
      } catch (err) {
        res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        return;
      }

      const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
      let nextSource = rawBody;
      if (contentType.includes("application/json")) {
        try {
          const parsed = JSON.parse(rawBody) as { source?: unknown };
          if (typeof parsed.source !== "string") {
            throw new Error("Expected JSON payload with string field `source`.");
          }
          nextSource = parsed.source;
        } catch (err) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : String(err),
            }),
          );
          return;
        }
      }

      // 原子替换写入目标脚本，兼容外部编辑器与文件监听器去重
      const tmpWritePath = path.join(
        path.dirname(targetAbs),
        `.${path.basename(targetAbs)}.${process.pid}.tmp`,
      );
      try {
        await writeFile(tmpWritePath, nextSource, "utf8");
        await rename(tmpWritePath, targetAbs);
      } catch {
        await writeFile(targetAbs, nextSource, "utf8");
      }

      watcher?.triggerNow();
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ ok: true, file: targetLabel, bytes: Buffer.byteLength(nextSource, "utf8") }));
      return;
    }

    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
  }

  async function handleHttpRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const rawUrl = req.url ?? "/";
    const [rawPath = "/", queryString = ""] = rawUrl.split("?");
    const pathname = decodeURIComponent(rawPath);

    if (pathname === "/api/source") {
      await handleSourceRequest(req, res);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method Not Allowed");
      return;
    }

    if (pathname === "/api/health") {
      const payload = JSON.stringify({
        ok: true,
        version: options.version,
        mode: options.watch ? "watch" : "preview",
        file: targetLabel,
        clients: wsServer.clientCount,
        seq,
        hasModel: lastGood !== null,
        hasSvg: Boolean(lastGood?.svg),
        glbSha256: lastGood?.glbSha256 ?? null,
        lint: lastGood?.lint ?? null,
        lastError: lastError?.summary ?? null,
      });
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : payload);
      return;
    }

    if (pathname === "/api/export") {
      await handleExportRequest(req, res, queryString);
      return;
    }

    if (pathname === "/api/model.glb") {
      if (!lastGood) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("No evaluated model available yet.");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "model/gltf-binary",
        "Content-Length": String(lastGood.glb.byteLength),
        "X-Content-SHA256": lastGood.glbSha256,
        "Cache-Control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : lastGood.glb);
      return;
    }

    if (pathname === "/api/blueprint.svg") {
      if (!lastGood?.svg) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("No SVG blueprint available.");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : lastGood.svg);
      return;
    }

    // 静态前端托管：严格限制路径在 webRoot 目录内部防止越权穿越
    const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const candidate = path.resolve(webRoot, relPath);
    if (
      candidate !== webRoot &&
      !candidate.startsWith(webRoot + path.sep)
    ) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    let filePath = candidate;
    try {
      const info = await stat(filePath);
      if (info.isDirectory()) {
        filePath = path.join(filePath, "index.html");
      }
      const data = await readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
        "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=300",
      });
      res.end(req.method === "HEAD" ? undefined : data);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(
        "Static viewport bundle not found. Run `pnpm run build` first or use `pnpm run dev`.",
      );
    }
  }

  // 安全红线：强制仅绑定 127.0.0.1 回环地址
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      httpServer.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      httpServer.off("error", onError);
      resolve();
    };
    httpServer.once("error", onError);
    httpServer.once("listening", onListening);
    httpServer.listen(options.port, LOOPBACK_HOST);
  });

  const addr = httpServer.address() as AddressInfo;
  const boundPort = addr.port;

  if (watcher) {
    if (options.watch) {
      watcher.start(true);
    } else {
      // 非 --watch 模式仅执行一次求值预览
      watcher.triggerNow();
    }
  }

  return {
    url: `http://${LOOPBACK_HOST}:${boundPort}`,
    wsUrl: `ws://${LOOPBACK_HOST}:${boundPort}/ws`,
    port: boundPort,
    triggerEval: () => watcher?.triggerNow(),
    close: async () => {
      watcher?.close();
      wsServer.close();
      await runner.dispose();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    },
  };
}
