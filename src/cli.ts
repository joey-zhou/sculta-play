#!/usr/bin/env node

import { pathToFileURL } from "node:url";

// 轻量 CLI 占位入口：零外部依赖，负责解析参数并调度本地 sculta 子进程与热重载视口。
const VERSION = "0.1.0";

export interface CliOptions {
  targetFile: string | null;
  watch: boolean;
  port: number;
  scultaBin: string;
  showHelp: boolean;
  showVersion: boolean;
}

export function parseArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {
    targetFile: null,
    watch: false,
    port: 4173,
    scultaBin: "sculta",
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
      opts.port = Number(next);
    } else if (arg === "--sculta-bin") {
      const next = argv[++i];
      if (!next) {
        throw new Error("Missing path after --sculta-bin");
      }
      opts.scultaBin = next;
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
  -p, --port <number>      Local viewport HTTP/WS port (default: 4173)
      --sculta-bin <path>  Path to your local sculta executable (default: sculta)
  -v, --version            Show version
  -h, --help               Show this help message
`);
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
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
    const mode = opts.watch ? "watch" : "preview";
    const fileLabel = opts.targetFile ?? "(interactive scratchpad)";
    console.log(
      `[sculta-play v${VERSION}] Scaffold ready (mode=${mode}, target=${fileLabel}, port=${opts.port}, bin=${opts.scultaBin}).`
    );
    console.log("Milestone 1 live Three.js WebGL2 viewport & WebSocket hot-reload bridge are under active development.");
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
