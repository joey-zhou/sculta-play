import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  inspectGlbStats,
  type BBox3D,
  type DiagnosticIssue,
  type ExportFormat,
  type LintFinding,
  type LintReport,
  type LintStatus,
} from "./protocol.js";

export const DEFAULT_EVAL_TIMEOUT_MS = 15_000;

export interface RunnerOptions {
  scultaBin: string;
  /** 内部测试或包装器可用的前置参数，仍严格通过 shell: false 传递 */
  scultaArgsPrefix?: readonly string[];
  timeoutMs?: number;
  drawBlueprint?: boolean;
  runInspectLint?: boolean;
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
  lintReport: LintReport;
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

export type ExportResult =
  | { ok: true; data: Buffer; evalMs: number }
  | { ok: false; summary: string; exitCode: number | null; timedOut: boolean };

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

const LINT_PRIORITY: Record<LintStatus, number> = {
  NON_MANIFOLD: 6,
  INTERSECTING: 5,
  NEAR_GAP: 4,
  DISJOINT: 3,
  CONTACT: 2,
  "WATER-TIGHT": 1,
  UNKNOWN: 0,
};

function normalizeLintToken(raw: string): LintStatus {
  const upper = raw.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (upper === "WATER_TIGHT" || upper === "WATERTIGHT" || upper === "WT_OK") {
    return "WATER-TIGHT";
  }
  if (upper === "INTERSECTING" || upper === "OVERLAP") return "INTERSECTING";
  if (upper === "NEAR_GAP" || upper === "NEARGAP") return "NEAR_GAP";
  if (upper === "CONTACT") return "CONTACT";
  if (upper === "DISJOINT") return "DISJOINT";
  if (upper === "NON_MANIFOLD" || upper === "NONMANIFOLD" || upper === "OPEN_SHELL") {
    return "NON_MANIFOLD";
  }
  return "UNKNOWN";
}

function severityForStatus(status: LintStatus): LintFinding["severity"] {
  if (status === "INTERSECTING" || status === "NON_MANIFOLD") return "error";
  if (status === "NEAR_GAP" || status === "DISJOINT") return "warning";
  if (status === "CONTACT") return "info";
  return "ok";
}

// 兼容解析 sculta inspect --lint 的 JSON 输出或结构化文本输出
export function parseScultaLint(
  stdout: string,
  stderr = "",
  fallbackWatertight = true,
): LintReport {
  const findings: LintFinding[] = [];
  let watertight = fallbackWatertight;

  const trimmed = stdout.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown> | unknown[];
      const obj = Array.isArray(parsed) ? { findings: parsed } : parsed;
      if (typeof obj.watertight === "boolean") {
        watertight = obj.watertight;
        if (!watertight) {
          findings.push({
            status: "NON_MANIFOLD",
            severity: "error",
            code: "NON_MANIFOLD",
            message: "Mesh contains open boundary or non-manifold edges.",
          });
        }
      }
      const list = Array.isArray(obj.findings)
        ? obj.findings
        : Array.isArray(obj.lints)
          ? obj.lints
          : Array.isArray(obj.issues)
            ? obj.issues
            : Array.isArray(obj.relations)
              ? obj.relations
              : [];
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const rawKind = String(rec.status ?? rec.kind ?? rec.type ?? rec.code ?? "");
        const status = normalizeLintToken(rawKind);
        if (status === "UNKNOWN") continue;
        const message =
          typeof rec.message === "string" && rec.message.trim().length > 0
            ? rec.message.trim()
            : `${status} detected`;
        const finding: LintFinding = {
          status,
          severity: severityForStatus(status),
          code: status,
          message,
        };
        if (Array.isArray(rec.parts) && rec.parts.length >= 2) {
          finding.parts = [String(rec.parts[0]), String(rec.parts[1])];
        } else if (typeof rec.a === "string" && typeof rec.b === "string") {
          finding.parts = [rec.a, rec.b];
        }
        const mmVal = rec.distance_mm ?? rec.gap_mm ?? rec.valueMm ?? rec.clearance_mm;
        if (typeof mmVal === "number" && Number.isFinite(mmVal)) {
          finding.valueMm = mmVal;
        }
        findings.push(finding);
      }
    } catch {
      // 非合法 JSON，降级走文本行解析
    }
  }

  if (findings.length === 0) {
    const combined = `${stdout}\n${stderr}`;
    const lines = combined
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    for (const line of lines) {
      const tokenMatch =
        /\b(INTERSECTING|NEAR_GAP|CONTACT|DISJOINT|NON[-_ ]?MANIFOLD|WATER[-_ ]?TIGHT|WT=ok|WT=fail)\b/i.exec(
          line,
        );
      if (!tokenMatch) continue;

      const rawTok = tokenMatch[1]!;
      const status: LintStatus = /^wt=fail$/i.test(rawTok)
        ? "NON_MANIFOLD"
        : /^wt=ok$/i.test(rawTok)
          ? "WATER-TIGHT"
          : normalizeLintToken(rawTok);
      if (status === "UNKNOWN") continue;
      if (status === "NON_MANIFOLD") watertight = false;
      if (status === "WATER-TIGHT") watertight = true;

      const finding: LintFinding = {
        status,
        severity: severityForStatus(status),
        code: status,
        message: line,
      };
      const pairMatch = /([a-zA-Z0-9_.-]+)\s*(?:<->|↔|--|vs)\s*([a-zA-Z0-9_.-]+)/.exec(
        line,
      );
      if (pairMatch) {
        finding.parts = [pairMatch[1]!, pairMatch[2]!];
      }
      const distMatch = /([0-9]+(?:\.[0-9]+)?)\s*mm\b/i.exec(line);
      if (distMatch) {
        finding.valueMm = Number(distMatch[1]);
      }
      findings.push(finding);
    }
  }

  if (findings.length === 0) {
    findings.push({
      status: watertight ? "WATER-TIGHT" : "NON_MANIFOLD",
      severity: watertight ? "ok" : "error",
      code: watertight ? "WATER-TIGHT" : "NON_MANIFOLD",
      message: watertight
        ? "Manifold verified (strict eval passed)."
        : "Geometry is not watertight.",
    });
  }

  // 顶栏主徽章按最严重问题优先展示
  let topStatus: LintStatus = watertight ? "WATER-TIGHT" : "NON_MANIFOLD";
  for (const f of findings) {
    if (LINT_PRIORITY[f.status] > LINT_PRIORITY[topStatus]) {
      topStatus = f.status;
    }
  }

  return {
    status: topStatus,
    watertight,
    findings,
  };
}

export function detectLintStatus(stdout: string, stderr: string): LintStatus {
  const combined = `${stdout}\n${stderr}`;
  if (/\bNON[-_ ]?MANIFOLD\b|\bWT=fail\b/i.test(combined)) return "NON_MANIFOLD";
  if (/\bINTERSECTING\b/i.test(combined)) return "INTERSECTING";
  if (/\bNEAR_GAP\b/i.test(combined)) return "NEAR_GAP";
  if (/\bDISJOINT\b/i.test(combined)) return "DISJOINT";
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
      let lintReport = parseScultaLint(execResult.stdout, execResult.stderr, true);

      // 若显式启用或 eval 输出无明确接触诊断，可尝试调用 sculta inspect --lint（不支持时安全静默降级）
      if (this.options.runInspectLint) {
        const inspected = await this.inspectLint(scriptSource, cwd);
        if (inspected) {
          lintReport = inspected;
        }
      }

      return {
        ok: true,
        evalMs,
        glb,
        svg,
        triCount: stats?.triCount ?? null,
        bbox: stats?.bbox ?? null,
        lint: lintReport.status,
        lintReport,
        stdout: execResult.stdout,
        stderr: execResult.stderr,
      };
    } finally {
      // 每次求值完毕立即回收临时文件，防止连续编辑残留大量 .glb
      void rm(glbPath, { force: true }).catch(() => {});
      void rm(svgPath, { force: true }).catch(() => {});
    }
  }

  async inspectLint(scriptSource: string, cwd?: string): Promise<LintReport | null> {
    const timeoutMs = Math.min(this.options.timeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS, 5000);
    const args: string[] = [
      ...(this.options.scultaArgsPrefix ?? []),
      "inspect",
      "--lint",
    ];
    const res = await this.spawnIsolated(
      this.options.scultaBin,
      args,
      scriptSource,
      timeoutMs,
      cwd,
      false,
    );
    if (res.spawnError || res.timedOut || res.exitCode !== 0) {
      return null;
    }
    if (!res.stdout.trim() && !res.stderr.trim()) {
      return null;
    }
    return parseScultaLint(res.stdout, res.stderr, true);
  }

  // 隔离调用本机 sculta CLI 导出 3mf / stl / step / glb / svg
  async exportArtifact(
    scriptSource: string,
    format: ExportFormat,
    cwd?: string,
  ): Promise<ExportResult> {
    const cacheDir = await this.ensureCacheDir();
    const runId = ++this.evalCounter;
    const outPath = path.join(cacheDir, `export-${runId}.${format}`);
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS;

    const args: string[] = [
      ...(this.options.scultaArgsPrefix ?? []),
      "eval",
      "--strict",
      format === "svg" ? "--draw" : "--out",
      outPath,
    ];

    const startedAt = performance.now();
    try {
      const res = await this.spawnIsolated(
        this.options.scultaBin,
        args,
        scriptSource,
        timeoutMs,
        cwd,
        false,
      );
      const evalMs = Math.round((performance.now() - startedAt) * 10) / 10;

      if (res.spawnError) {
        return {
          ok: false,
          summary: `Failed to start "${this.options.scultaBin}": ${res.spawnError.message}`,
          exitCode: null,
          timedOut: false,
        };
      }
      if (res.timedOut || res.exitCode !== 0) {
        const parsed = parseScultaDiagnostics(
          res.stderr || res.stdout,
          res.exitCode,
          res.timedOut,
        );
        return {
          ok: false,
          summary: parsed.summary,
          exitCode: res.exitCode,
          timedOut: res.timedOut,
        };
      }
      const data = await readFile(outPath);
      return { ok: true, data, evalMs };
    } catch (err) {
      return {
        ok: false,
        summary: err instanceof Error ? err.message : String(err),
        exitCode: null,
        timedOut: false,
      };
    } finally {
      void rm(outPath, { force: true }).catch(() => {});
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
    trackActive = true,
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
      if (trackActive) {
        this.activeChild = child;
      }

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
        if (trackActive && this.activeChild === child) {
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
