#!/usr/bin/env node

import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_EVAL_TIMEOUT_MS,
  startBridgeServer,
} from "./bridge/index.js";

// 轻量 CLI 入口：零外部依赖参数解析，启动 127.0.0.1 本地 HTTP/WS 桥接与隔离 sculta 子进程
export const VERSION = "0.1.1";

export interface CliOptions {
  targetFile: string | null;
  watch: boolean;
  port: number;
  scultaBin: string;
  timeoutMs: number;
  debounceMs: number;
  showHelp: boolean;
  showVersion: boolean;
}

export function parseArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {
    targetFile: null,
    watch: false,
    port: 4173,
    scultaBin: "sculta",
    timeoutMs: DEFAULT_EVAL_TIMEOUT_MS,
    debounceMs: DEFAULT_DEBOUNCE_MS,
    showHelp: false,
    showVersion: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.showHelp = true;
    } else if (arg === "-v" || arg === "--version") {
      opts.showVersion = true;
    } else if (arg === "-w" || arg === "--watch") {
      opts.watch = true;
    } else if (arg === "-p" || arg === "--port") {
      const next = argv[++i];
      if (!next || !/^\d+$/.test(next)) {
        throw new Error(`Invalid port value: ${next ?? "(missing)"}`);
      }
      const parsed = Number(next);
      if (parsed > 65535) {
        throw new Error(`Port out of range (0-65535): ${parsed}`);
      }
      opts.port = parsed;
    } else if (arg === "--sculta-bin") {
      const next = argv[++i];
      if (!next) {
        throw new Error("Missing path after --sculta-bin");
      }
      opts.scultaBin = next;
    } else if (arg === "--timeout") {
      const next = argv[++i];
      if (!next || !/^\d+$/.test(next) || Number(next) < 100) {
        throw new Error(`Invalid timeout value (ms >= 100): ${next ?? "(missing)"}`);
      }
      opts.timeoutMs = Number(next);
    } else if (arg === "--debounce") {
      const next = argv[++i];
      if (!next || !/^\d+$/.test(next)) {
        throw new Error(`Invalid debounce value (ms): ${next ?? "(missing)"}`);
      }
      opts.debounceMs = Number(next);
    } else if (arg && !arg.startsWith("-") && opts.targetFile === null) {
      opts.targetFile = arg;
    } else if (arg) {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function printHelp(): void {
  console.log(`sculta-play v${VERSION}
Live 60fps PBR WebGL2 viewport, cross-section slicer, and --watch bridge for Sculta.

Usage:
  sculta-play [file.sculta] [options]

Options:
  -w, --watch              Watch script changes and push updated .glb/.svg over WebSocket
  -p, --port <number>      Local viewport HTTP/WS port on 127.0.0.1 (default: 4173)
      --sculta-bin <path>  Path to your local sculta executable (default: sculta)
      --timeout <ms>       Subprocess eval kill timeout in ms (default: 15000)
      --debounce <ms>      File watcher debounce delay in ms (default: 40)
  -v, --version            Show version
  -h, --help               Show this help message
`);
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
): Promise<number> {
  try {
    const opts = parseArgs(argv);
    if (opts.showHelp) {
      printHelp();
      return 0;
    }
    if (opts.showVersion) {
      console.log(`sculta-play ${VERSION}`);
      return 0;
    }

    if (opts.watch && !opts.targetFile) {
      throw new Error("--watch requires a target .sculta script path.");
    }
    if (opts.targetFile) {
      const resolved = path.resolve(opts.targetFile);
      if (!existsSync(resolved)) {
        throw new Error(`Target file does not exist: ${resolved}`);
      }
    }

    const handle = await startBridgeServer({
      version: VERSION,
      port: opts.port,
      targetFile: opts.targetFile,
      watch: opts.watch,
      scultaBin: opts.scultaBin,
      timeoutMs: opts.timeoutMs,
      debounceMs: opts.debounceMs,
      runInspectLint: true,
      onLog: (line) => console.log(line),
    });

    const mode = opts.watch ? "watch" : "preview";
    console.log(`[sculta-play v${VERSION}] ${handle.url} (mode=${mode}, host=127.0.0.1)`);
    if (opts.targetFile) {
      console.log(`  target: ${path.resolve(opts.targetFile)}`);
      console.log(`  sculta: ${opts.scultaBin} (isolated subprocess, shell=false)`);
    } else {
      console.log("  mode:   standalone gallery / drag-and-drop .glb");
    }
    console.log("  Press Ctrl+C to stop.");

    await new Promise<void>((resolve) => {
      let shuttingDown = false;
      const shutdown = () => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log("\n[sculta-play] Shutting down bridge and cleaning cache...");
        void handle.close().finally(resolve);
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    });

    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    return 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
