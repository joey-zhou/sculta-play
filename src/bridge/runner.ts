import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  inspectGlbStats,
  type BBox3D,
  type DiagnosticIssue,
  type LintStatus,
} from "./protocol.js";

export const DEFAULT_EVAL_TIMEOUT_MS = 15_000;

export interface RunnerOptions {
  scultaBin: string;
  /** 内部测试或包装器可用的前置参数，仍严格通过 shell: false 传递 */
  scultaArgsPrefix?: readonly string[];
  timeoutMs?: number;
  drawBlueprint?: boolean;
  cacheDir?: string;
}

export interface EvalSuccess {
  ok: true;
  evalMs: number;
  glb: Buffer;
  svg: string | null;
  triCount: number | null;
  bbox: BBox3D | null;
  lint: LintStatus;
  stdout: string;
  stderr: string;
}

export interface EvalFailure {
  ok: false;
  evalMs: number;
  exitCode: number | null;
  timedOut: boolean;
  summary: string;
  diagnostics: DiagnosticIssue[];
  rawStderr: string;
}

export type EvalResult = EvalSuccess | EvalFailure;

// 解析 sculta / Rust 风格错误中的行列号与说明，供前端红色错误浮条定位
export function parseScultaDiagnostics(
  stderr: string,
  exitCode: number | null,
  timedOut = false,
): { summary: string; diagnostics: DiagnosticIssue[] } {
  if (timedOut) {
    const summary = "Sculta evaluation timed out and was terminated.";
    return {
      summary,
      diagnostics: [
        {
          severity: "error",
          message: summary,
          line: null,
          column: null,
          code: "ETIMEDOUT",
        },
      ],
    };
  }

  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const diagnostics: DiagnosticIssue[] = [];
  const seen = new Set<string>();

  const pushIssue = (issue: DiagnosticIssue): void => {
    const key = `${issue.line ?? ""}:${issue.column ?? ""}:${issue.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      diagnostics.push(issue);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!;

    // 匹配 "--> file.sculta:12:5" 或 "file.sculta:12:5: unexpected token"
    const arrowMatch = /^-->\s+[^:\r\n]+:(\d+)(?::(\d+))?$/.exec(lineText);
    if (arrowMatch) {
      const prev = i > 0 ? lines[i - 1]! : "Evaluation error";
      pushIssue({
        severity: /^warn/i.test(prev) ? "warning" : "error",
        message: prev.replace(/^(?:error|warning)(?:\[([^\]]+)\])?:\s*/i, ""),
        line: Number(arrowMatch[1]),
        column: arrowMatch[2] ? Number(arrowMatch[2]) : null,
        code: /\[([^\]]+)\]/.exec(prev)?.[1] ?? null,
      });
      continue;
    }

    const fileLineMatch =
      /^(?:error|warning)?(?:\[([^\]]+)\])?:?\s*[^\s:]+\.sculta:(\d+)(?::(\d+))?:\s*(.+)$/i.exec(
        lineText,
      );
    if (fileLineMatch) {
      pushIssue({
        severity: /^warn/i.test(lineText) ? "warning" : "error",
        message: fileLineMatch[4]!.trim(),
        line: Number(fileLineMatch[2]),
        column: fileLineMatch[3] ? Number(fileLineMatch[3]) : null,
        code: fileLineMatch[1] ?? null,
      });
      continue;
    }

    const inlineLineMatch =
      /(?:at\s+)?line\s+(\d+)(?:[,\s]+(?:col(?:umn)?\s+)?(\d+))?[:\s-]*(.*)$/i.exec(
        lineText,
      );
    if (inlineLineMatch) {
      const msg = inlineLineMatch[3]?.trim() || lineText;
      pushIssue({
        severity: /^warn/i.test(lineText) ? "warning" : "error",
        message: msg.replace(/^(?:error|warning):\s*/i, ""),
        line: Number(inlineLineMatch[1]),
        column: inlineLineMatch[2] ? Number(inlineLineMatch[2]) : null,
        code: null,
      });
      continue;
    }

    const prefixedError = /^(error|warning)(?:\[([^\]]+)\])?:\s*(.+)$/i.exec(
      lineText,
    );
    if (prefixedError) {
      // 如果下一行是 "--> file:line:col"，交给下一轮合并行列信息
      const next = lines[i + 1];
      if (next && /^-->\s+/.test(next)) continue;
      pushIssue({
        severity:
          prefixedError[1]!.toLowerCase() === "warning" ? "warning" : "error",
        message: prefixedError[3]!.trim(),
        line: null,
        column: null,
        code: prefixedError[2] ?? null,
      });
    }
  }

  if (diagnostics.length === 0) {
    const fallback =
      exitCode === 3
        ? "Strict manifold check failed (exit code 3): geometry is non-watertight."
        : (lines[0] ?? `Sculta exited with code ${exitCode ?? "unknown"}.`);
    diagnostics.push({
      severity: "error",
      message: fallback,
      line: null,
      column: null,
      code: exitCode === 3 ? "STRICT_MANIFOLD" : null,
    });
  }

  const first = diagnostics[0]!;
  const loc =
    first.line !== null
      ? ` (line ${first.line}${first.column !== null ? `:${first.column}` : ""})`
      : "";
  return {
    summary: `${first.message}${loc}`,
    diagnostics,
  };
}

export function detectLintStatus(stdout: string, stderr: string): LintStatus {
  const combined = `${stdout}\n${stderr}`;
  if (/\bINTERSECTING\b/i.test(combined)) return "INTERSECTING";
  if (/\bNEAR_GAP\b/i.test(combined)) return "NEAR_GAP";
  if (/\bCONTACT\b/i.test(combined)) return "CONTACT";
  if (/\bWATER[-_ ]?TIGHT\b|\bWT=ok\b/i.test(combined)) return "WATER-TIGHT";
  return "UNKNOWN";
}

export class ScultaRunner {
  private cacheDirPromise: Promise<string> | null = null;
  private ownedCacheDir: string | null = null;
  private activeChild: ChildProcess | null = null;
  private evalCounter = 0;

  constructor(private readonly options: RunnerOptions) {}

  async evaluate(scriptSource: string, cwd?: string): Promise<EvalResult> {
    const cacheDir = await this.ensureCacheDir();
    const runId = ++this.evalCounter;
    const glbPath = path.join(cacheDir, `model-${runId}.glb`);
    const svgPath = path.join(cacheDir, `model-${runId}.svg`);
    const drawBlueprint = this.options.drawBlueprint ?? true;
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS;

    const args: string[] = [
      ...(this.options.scultaArgsPrefix ?? []),
      "eval",
      "--strict",
      "--out",
      glbPath,
    ];
    if (drawBlueprint) {
      args.push("--draw", svgPath);
    }

    const startedAt = performance.now();

    try {
      const execResult = await this.spawnIsolated(
        this.options.scultaBin,
        args,
        scriptSource,
        timeoutMs,
        cwd,
      );
      const evalMs = Math.round((performance.now() - startedAt) * 10) / 10;

      if (execResult.spawnError) {
        const isNotFound =
          (execResult.spawnError as NodeJS.ErrnoException).code === "ENOENT";
        const message = isNotFound
          ? `Cannot find sculta executable "${this.options.scultaBin}". Install sculta or pass --sculta-bin <path>.`
          : `Failed to start "${this.options.scultaBin}": ${execResult.spawnError.message}`;
        return {
          ok: false,
          evalMs,
          exitCode: null,
          timedOut: false,
          summary: message,
          diagnostics: [
            {
              severity: "error",
              message,
              line: null,
              column: null,
              code: isNotFound ? "ENOENT" : "SPAWN_ERROR",
            },
          ],
          rawStderr: execResult.stderr || message,
        };
      }

      if (execResult.timedOut || execResult.exitCode !== 0) {
        const parsed = parseScultaDiagnostics(
          execResult.stderr || execResult.stdout,
          execResult.exitCode,
          execResult.timedOut,
        );
        return {
          ok: false,
          evalMs,
          exitCode: execResult.exitCode,
          timedOut: execResult.timedOut,
          summary: parsed.summary,
          diagnostics: parsed.diagnostics,
          rawStderr: execResult.stderr,
        };
      }

      let glb: Buffer;
      try {
        glb = await readFile(glbPath);
      } catch {
        const message = `Sculta exited 0 but did not produce expected GLB output at ${path.basename(glbPath)}.`;
        return {
          ok: false,
          evalMs,
          exitCode: 0,
          timedOut: false,
          summary: message,
          diagnostics: [
            {
              severity: "error",
              message,
              line: null,
              column: null,
              code: "MISSING_GLB",
            },
          ],
          rawStderr: execResult.stderr,
        };
      }

      let svg: string | null = null;
      if (drawBlueprint) {
        try {
          svg = await readFile(svgPath, "utf8");
        } catch {
          svg = null;
        }
      }

      const stats = inspectGlbStats(glb);
      const lint = detectLintStatus(execResult.stdout, execResult.stderr);

      return {
        ok: true,
        evalMs,
        glb,
        svg,
        triCount: stats?.triCount ?? null,
        bbox: stats?.bbox ?? null,
        lint: lint === "UNKNOWN" ? "WATER-TIGHT" : lint,
        stdout: execResult.stdout,
        stderr: execResult.stderr,
      };
    } finally {
      // 每次求值完毕立即回收临时文件，防止连续编辑残留大量 .glb
      void rm(glbPath, { force: true }).catch(() => {});
      void rm(svgPath, { force: true }).catch(() => {});
    }
  }

  abortActive(): void {
    const child = this.activeChild;
    if (!child || child.killed) return;
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }

  async dispose(): Promise<void> {
    this.abortActive();
    if (this.ownedCacheDir) {
      await rm(this.ownedCacheDir, { recursive: true, force: true }).catch(
        () => {},
      );
      this.ownedCacheDir = null;
      this.cacheDirPromise = null;
    }
  }

  private ensureCacheDir(): Promise<string> {
    if (this.options.cacheDir) {
      return Promise.resolve(this.options.cacheDir);
    }
    if (!this.cacheDirPromise) {
      this.cacheDirPromise = mkdtemp(path.join(tmpdir(), "sculta-play-")).then(
        (dir) => {
          this.ownedCacheDir = dir;
          return dir;
        },
      );
    }
    return this.cacheDirPromise;
  }

  private spawnIsolated(
    bin: string,
    args: readonly string[],
    stdinText: string,
    timeoutMs: number,
    cwd?: string,
  ): Promise<{
    exitCode: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    spawnError: Error | null;
  }> {
    return new Promise((resolve) => {
      // 安全与许可红线：强制 shell: false 隔离调用，杜绝命令注入
      const child = spawn(bin, args, {
        shell: false,
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      this.activeChild = child;

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let settled = false;
      let timedOut = false;
      let killEscalation: NodeJS.Timeout | null = null;

      const finish = (
        exitCode: number | null,
        spawnError: Error | null,
      ): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (killEscalation) clearTimeout(killEscalation);
        if (this.activeChild === child) {
          this.activeChild = null;
        }
        resolve({
          exitCode,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          timedOut,
          spawnError,
        });
      };

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        killEscalation = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          finish(null, null);
        }, 500);
        killEscalation.unref();
      }, timeoutMs);
      timer.unref();

      child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

      child.on("error", (err) => finish(null, err));
      child.on("close", (code) => finish(code, null));

      if (child.stdin) {
        child.stdin.on("error", () => {
          // 子进程提前退出关闭 stdin 属于正常竞态
        });
        child.stdin.end(stdinText, "utf8");
      }
    });
  }
}
