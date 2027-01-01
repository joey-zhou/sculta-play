import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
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
  cacheDir?: string;
}

export interface EvalSuccess {
  ok: true;
  evalMs: number;
  glb: Buffer;
  glbSha256: string;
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
  | {
      ok: false;
      summary: string;
      exitCode: number | null;
      timedOut: boolean;
      unsupported?: boolean;
    };

// 识别旧版 sculta 或 npm WASM 封装对 --draw <out>.pdf 不支持的错误，供导出优雅降级提示
export function isUnsupportedPdfDrawError(output: string): boolean {
  return (
    /--draw\s+expects\s+a\s+\.svg/i.test(output) ||
    /\.pdf[^\r\n]*(?:not supported|unsupported|unknown)/i.test(output) ||
    /(?:unsupported|unknown)[^\r\n]*(?:\.pdf|pdf)/i.test(output)
  );
}

export interface ResolvedExecutable {
  command: string;
  argsPrefix: string[];
}

// 从 Windows npm/pnpm .cmd shim 安全提取其包装的 .mjs/.js 入口路径，全程保持 shell: false 零注入风险
export function extractNodeScriptFromCmdShim(
  shimContent: string,
  shimDir: string,
): string | null {
  const patterns = [
    /"%dp0%\\([^"\r\n]+\.(?:mjs|cjs|js))"/i,
    /"%~dp0\\([^"\r\n]+\.(?:mjs|cjs|js))"/i,
    /"%_prog%"\s+"([^"\r\n]+\.(?:mjs|cjs|js))"/i,
  ];
  for (const re of patterns) {
    const match = re.exec(shimContent);
    if (!match?.[1]) continue;
    const rel = match[1].replace(/\\/g, path.sep);
    const candidate = path.isAbsolute(rel) ? rel : path.resolve(shimDir, rel);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function findOnPathWin32(commandName: string): string | null {
  const pathEnv = process.env.PATH ?? process.env.Path ?? "";
  const dirs = pathEnv.split(path.delimiter).filter((d) => d.length > 0);
  const hasExt = path.extname(commandName).length > 0;
  const exts = hasExt ? [""] : [".exe", ".cmd", ".bat", ".mjs", ".js"];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${commandName}${ext}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

// 安全解析可执行文件：支持原生 sculta 二进制、.mjs/.js 入口与 Windows 全局 npm sculta.cmd shim
export function resolveScultaExecutable(
  bin: string,
  prefix: readonly string[] = [],
): ResolvedExecutable {
  const ext = path.extname(bin).toLowerCase();
  if (ext === ".mjs" || ext === ".cjs" || ext === ".js") {
    return {
      command: process.execPath,
      argsPrefix: [bin, ...prefix],
    };
  }

  if (process.platform !== "win32") {
    return { command: bin, argsPrefix: [...prefix] };
  }

  if (ext === ".exe" || ext === ".com") {
    return { command: bin, argsPrefix: [...prefix] };
  }

  const looksLikePath = bin.includes("\\") || bin.includes("/");
  let resolvedPath: string | null = null;
  if (looksLikePath) {
    if (existsSync(bin)) {
      resolvedPath = bin;
    }
  } else {
    resolvedPath = findOnPathWin32(bin);
    // 默认命令名 "sculta" 未命中时兼容检查同源 "sculta-3d"
    if (!resolvedPath && bin === "sculta") {
      resolvedPath = findOnPathWin32("sculta-3d");
    }
  }

  if (!resolvedPath) {
    return { command: bin, argsPrefix: [...prefix] };
  }

  const resolvedExt = path.extname(resolvedPath).toLowerCase();
  if (resolvedExt === ".mjs" || resolvedExt === ".cjs" || resolvedExt === ".js") {
    return {
      command: process.execPath,
      argsPrefix: [resolvedPath, ...prefix],
    };
  }
  if (resolvedExt === ".cmd" || resolvedExt === ".bat") {
    try {
      const content = readFileSync(resolvedPath, "utf8");
      const targetScript = extractNodeScriptFromCmdShim(
        content,
        path.dirname(resolvedPath),
      );
      if (targetScript) {
        return {
          command: process.execPath,
          argsPrefix: [targetScript, ...prefix],
        };
      }
    } catch {
      // ignore read failure and fall through
    }
  }

  return { command: resolvedPath, argsPrefix: [...prefix] };
}

// 针对 sculta v0.6.0 严格模式布尔与确定性错误码提供结构化排障提示
const SCULTA_ERROR_HINTS: Record<string, string> = {
  SCULTA_BOOLEAN_APPROXIMATE:
    "Strict mode rejected an approximate boolean fallback. Slightly adjust coplanar face offsets (e.g. +0.01 mm) or avoid tangent overlaps.",
  SCULTA_BOOLEAN_FAILED:
    "Boolean operation could not produce a valid solid. Check for self-intersecting profiles, zero-thickness walls, or coincident faces.",
  SCULTA_NON_MANIFOLD:
    "Output mesh has open boundary or non-manifold edges. Verify closed 2D profiles and solid overlap before subtracting.",
  SCULTA_DETERMINISM_MISMATCH:
    "Output hash diverged between evaluations. Remove non-deterministic ordering or unseeded values from the script.",
  STRICT_MANIFOLD:
    "Strict manifold check failed (exit code 3). Inspect open edges or degenerate faces before exporting.",
};

export function getScultaErrorHint(code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  return SCULTA_ERROR_HINTS[code.trim().toUpperCase()];
}

export function computeSha256Hex(data: Buffer | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

// 解析 sculta --json 错误与 Rust/CLI 风格 stderr 中的行列号及 SCULTA_* 严格错误码
export function parseScultaDiagnostics(
  rawOutput: string,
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

  // 优先解析 sculta --json 的 {"ok":false,"code":"SCULTA_...","error":"line 1: ...","hint":"..."} 输出
  let normalizedText = rawOutput;
  let jsonCode: string | null = null;
  let jsonHint: string | undefined;
  const trimmed = rawOutput.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        ok?: unknown;
        error?: unknown;
        code?: unknown;
        error_code?: unknown;
        hint?: unknown;
      };
      if (parsed.ok === false && typeof parsed.error === "string") {
        normalizedText = parsed.error;
      }
      if (typeof parsed.code === "string" && parsed.code.trim().length > 0) {
        jsonCode = parsed.code.trim();
      } else if (
        typeof parsed.error_code === "string" &&
        parsed.error_code.trim().length > 0
      ) {
        jsonCode = parsed.error_code.trim();
      }
      if (typeof parsed.hint === "string" && parsed.hint.trim().length > 0) {
        jsonHint = parsed.hint.trim();
      }
    } catch {
      // 非单对象 JSON，继续走文本行解析
    }
  }

  const lines = normalizedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const diagnostics: DiagnosticIssue[] = [];
  const seen = new Set<string>();

  const pushIssue = (issue: DiagnosticIssue): void => {
    const resolvedCode =
      issue.code ??
      /\b(SCULTA_[A-Z0-9_]+)\b/.exec(issue.message)?.[1] ??
      jsonCode;
    const resolvedHint =
      issue.hint ?? jsonHint ?? getScultaErrorHint(resolvedCode);
    const enriched: DiagnosticIssue = {
      ...issue,
      code: resolvedCode ?? null,
      ...(resolvedHint ? { hint: resolvedHint } : {}),
    };
    const key = `${enriched.line ?? ""}:${enriched.column ?? ""}:${enriched.code ?? ""}:${enriched.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      diagnostics.push(enriched);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!;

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

    const prefixedError = /^(error|warning|err)(?:\[([^\]]+)\])?:\s*(.+)$/i.exec(
      lineText,
    );
    if (prefixedError) {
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
    const embeddedCode =
      jsonCode ??
      /\b(SCULTA_[A-Z0-9_]+)\b/.exec(normalizedText)?.[1] ??
      (exitCode === 3 ? "STRICT_MANIFOLD" : null);
    const fallback =
      exitCode === 3 && !lines[0]
        ? "Strict manifold check failed (exit code 3): geometry is non-watertight."
        : (lines[0] ?? `Sculta exited with code ${exitCode ?? "unknown"}.`);
    pushIssue({
      severity: "error",
      message: fallback,
      line: null,
      column: null,
      code: embeddedCode,
      ...(jsonHint ? { hint: jsonHint } : {}),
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
  if (
    upper === "INTERSECTING" ||
    upper === "OVERLAP" ||
    upper === "PART_INTERSECTION"
  ) {
    return "INTERSECTING";
  }
  if (upper === "NEAR_GAP" || upper === "NEARGAP") return "NEAR_GAP";
  if (upper === "CONTACT" || upper === "FLUSHCONTACT" || upper === "FLUSH_CONTACT") {
    return "CONTACT";
  }
  if (upper === "DISJOINT") return "DISJOINT";
  if (
    upper === "NON_MANIFOLD" ||
    upper === "NONMANIFOLD" ||
    upper === "OPEN_SHELL"
  ) {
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

function parsePartPair(raw: unknown): [string, string] | undefined {
  if (Array.isArray(raw) && raw.length >= 2) {
    return [String(raw[0]), String(raw[1])];
  }
  if (typeof raw === "string") {
    const m = /([a-zA-Z0-9_.-]+)\s*(?:<->|↔|--|vs)\s*([a-zA-Z0-9_.-]+)/.exec(raw);
    if (m?.[1] && m[2]) return [m[1], m[2]];
  }
  return undefined;
}

interface ScultaJsonEvalMeta {
  elapsedMs: number | null;
  triCount: number | null;
}

function extractScultaJsonMeta(stdout: string): ScultaJsonEvalMeta {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{")) return { elapsedMs: null, triCount: null };
  try {
    const doc = JSON.parse(trimmed) as {
      ok?: unknown;
      elapsed_ms?: unknown;
      parts?: Record<string, { tris?: unknown }>;
    };
    if (doc.ok !== true) return { elapsedMs: null, triCount: null };
    const elapsedMs =
      typeof doc.elapsed_ms === "number" && Number.isFinite(doc.elapsed_ms)
        ? Math.round(doc.elapsed_ms * 10) / 10
        : null;
    let triCount: number | null = null;
    if (doc.parts && typeof doc.parts === "object") {
      let sum = 0;
      let sawAny = false;
      for (const part of Object.values(doc.parts)) {
        if (typeof part?.tris === "number" && Number.isFinite(part.tris)) {
          sum += part.tris;
          sawAny = true;
        }
      }
      if (sawAny) triCount = sum;
    }
    return { elapsedMs, triCount };
  } catch {
    return { elapsedMs: null, triCount: null };
  }
}

// 兼容解析 sculta v0.4+ --json --critique 嵌套 JSON 结构、扁平 JSON 与纯文本输出
export function parseScultaLint(
  stdout: string,
  stderr = "",
  fallbackWatertight = true,
): LintReport {
  const findings: LintFinding[] = [];
  let watertight = fallbackWatertight;
  let cleanFlag: boolean | null = null;
  let parsedJson = false;

  const trimmed = stdout.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown> | unknown[];
      parsedJson = true;
      const root = Array.isArray(parsed) ? { findings: parsed } : parsed;

      // 1. 检查 sculta eval --json 的 parts 字典水密状态
      if (root.parts && typeof root.parts === "object" && !Array.isArray(root.parts)) {
        for (const [partName, info] of Object.entries(
          root.parts as Record<string, Record<string, unknown>>,
        )) {
          if (info && info.watertight === false) {
            watertight = false;
            findings.push({
              status: "NON_MANIFOLD",
              severity: "error",
              code: "NON_MANIFOLD",
              message: `Part "${partName}" is not watertight (non-manifold edges: ${String(info.non_manifold_edges ?? "?")}).`,
            });
          }
        }
      }

      if (typeof root.watertight === "boolean") {
        watertight = root.watertight;
        if (!watertight) {
          findings.push({
            status: "NON_MANIFOLD",
            severity: "error",
            code: "NON_MANIFOLD",
            message: "Mesh contains open boundary or non-manifold edges.",
          });
        }
      }

      // 2. 支持真实 sculta --critique --json 嵌套 lint 对象与扁平顶层 findings
      const lintNode =
        root.lint && typeof root.lint === "object" && !Array.isArray(root.lint)
          ? (root.lint as Record<string, unknown>)
          : root;

      if (typeof lintNode.clean === "boolean") {
        cleanFlag = lintNode.clean;
      }

      const rawFindings = Array.isArray(lintNode.findings)
        ? lintNode.findings
        : Array.isArray(lintNode.lints)
          ? lintNode.lints
          : Array.isArray(lintNode.issues)
            ? lintNode.issues
            : [];

      const seenFindingKeys = new Set<string>();
      for (const item of rawFindings) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const rawCode = String(rec.status ?? rec.kind ?? rec.type ?? rec.code ?? "");
        const status = normalizeLintToken(rawCode);
        const message =
          typeof rec.message === "string" && rec.message.trim().length > 0
            ? rec.message.trim()
            : `${rawCode || "LINT"} detected`;
        const effectiveStatus: LintStatus =
          status !== "UNKNOWN"
            ? status
            : String(rec.severity ?? "").toLowerCase() === "error"
              ? "INTERSECTING"
              : "NEAR_GAP";
        const finding: LintFinding = {
          status: effectiveStatus,
          severity: severityForStatus(effectiveStatus),
          code: rawCode.trim() || effectiveStatus,
          message,
        };
        const pair =
          parsePartPair(rec.parts) ??
          parsePartPair(rec.part) ??
          (typeof rec.a === "string" && typeof rec.b === "string"
            ? [rec.a, rec.b]
            : undefined);
        if (pair) finding.parts = pair;
        const mmVal =
          rec.distance_mm ??
          rec.gap_mm ??
          rec.min_distance ??
          rec.valueMm ??
          rec.clearance_mm;
        if (typeof mmVal === "number" && Number.isFinite(mmVal)) {
          finding.valueMm = mmVal;
        }
        const key = `${finding.status}:${finding.parts?.join(",") ?? ""}:${finding.message}`;
        seenFindingKeys.add(key);
        findings.push(finding);
      }

      // 3. 解析 sculta lint.contacts（FlushContact / Intersecting / NearGap / Disjoint）
      const rawContacts = Array.isArray(lintNode.contacts)
        ? lintNode.contacts
        : Array.isArray(lintNode.relations)
          ? lintNode.relations
          : [];
      for (const item of rawContacts) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const status = normalizeLintToken(String(rec.kind ?? rec.status ?? ""));
        if (status === "UNKNOWN") continue;
        const pair =
          typeof rec.a === "string" && typeof rec.b === "string"
            ? ([rec.a, rec.b] as [string, string])
            : parsePartPair(rec.parts);
        // 若 findings 已包含同对零件的干涉/间隙告警，避免重复条目
        const alreadyReported =
          pair &&
          findings.some(
            (f) =>
              f.status === status &&
              f.parts &&
              f.parts[0] === pair[0] &&
              f.parts[1] === pair[1],
          );
        if (alreadyReported) continue;

        const minDist =
          typeof rec.min_distance === "number" && Number.isFinite(rec.min_distance)
            ? rec.min_distance
            : undefined;
        const labelPair = pair ? `${pair[0]} ↔ ${pair[1]}` : "Assembly parts";
        const message =
          status === "CONTACT"
            ? `${labelPair}: flush mating contact.`
            : status === "INTERSECTING"
              ? `${labelPair}: volumetric intersection detected.`
              : status === "NEAR_GAP"
                ? `${labelPair}: narrow clearance gap detected.`
                : `${labelPair}: ${status.toLowerCase()}.`;

        const finding: LintFinding = {
          status,
          severity: severityForStatus(status),
          code: status,
          message,
          ...(pair ? { parts: pair } : {}),
          ...(minDist !== undefined && minDist > 0 ? { valueMm: minDist } : {}),
        };
        const key = `${finding.status}:${finding.parts?.join(",") ?? ""}:${finding.message}`;
        if (!seenFindingKeys.has(key)) {
          seenFindingKeys.add(key);
          findings.push(finding);
        }
      }
    } catch {
      // 非合法 JSON，降级走文本行解析
    }
  }

  if (!parsedJson && findings.length === 0) {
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
      const pair = parsePartPair(line);
      if (pair) finding.parts = pair;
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

  // 顶栏主徽章按最严重问题优先；clean=true 且仅有良性 FlushContact 时保持绿色 WATER-TIGHT
  let topStatus: LintStatus = watertight ? "WATER-TIGHT" : "NON_MANIFOLD";
  for (const f of findings) {
    if (cleanFlag === true && f.status === "CONTACT") continue;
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
  if (/\bINTERSECTING\b|\bPART_INTERSECTION\b/i.test(combined)) return "INTERSECTING";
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

    const resolved = resolveScultaExecutable(
      this.options.scultaBin,
      this.options.scultaArgsPrefix ?? [],
    );

    // 对齐真实 sculta v0.4+ 单次求值命令：同步产出多零件装配体 GLB + 三视图 SVG + JSON Critique 诊断
    const args: string[] = [
      ...resolved.argsPrefix,
      "eval",
      "--scene",
      "--strict",
      "--critique",
      "--json",
      "--out",
      glbPath,
    ];
    if (drawBlueprint) {
      args.push("--draw", svgPath);
    }
    args.push("-");

    const startedAt = performance.now();

    try {
      const execResult = await this.spawnIsolated(
        resolved.command,
        args,
        scriptSource,
        timeoutMs,
        cwd,
      );
      const wallEvalMs = Math.round((performance.now() - startedAt) * 10) / 10;

      if (execResult.spawnError) {
        const isNotFound =
          (execResult.spawnError as NodeJS.ErrnoException).code === "ENOENT";
        const message = isNotFound
          ? `Cannot find sculta executable "${this.options.scultaBin}". Install sculta (e.g. \`npm i -g sculta-3d\`) or pass --sculta-bin <path>.`
          : `Failed to start "${this.options.scultaBin}": ${execResult.spawnError.message}`;
        return {
          ok: false,
          evalMs: wallEvalMs,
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
        const combinedErr = execResult.stderr.trim()
          ? execResult.stderr
          : execResult.stdout;
        const parsed = parseScultaDiagnostics(
          combinedErr,
          execResult.exitCode,
          execResult.timedOut,
        );
        return {
          ok: false,
          evalMs: wallEvalMs,
          exitCode: execResult.exitCode,
          timedOut: execResult.timedOut,
          summary: parsed.summary,
          diagnostics: parsed.diagnostics,
          rawStderr: combinedErr,
        };
      }

      let glb: Buffer;
      try {
        glb = await readFile(glbPath);
      } catch {
        const message = `Sculta exited 0 but did not produce expected GLB output at ${path.basename(glbPath)}.`;
        return {
          ok: false,
          evalMs: wallEvalMs,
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
      const glbSha256 = computeSha256Hex(glb);
      const jsonMeta = extractScultaJsonMeta(execResult.stdout);
      const lintReport = parseScultaLint(execResult.stdout, execResult.stderr, true);

      return {
        ok: true,
        evalMs: jsonMeta.elapsedMs ?? wallEvalMs,
        glb,
        glbSha256,
        svg,
        triCount: jsonMeta.triCount ?? stats?.triCount ?? null,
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

  // 隔离调用本机 sculta CLI 导出完整装配体 3mf / stl / step / glb / svg / pdf
  async exportArtifact(
    scriptSource: string,
    format: ExportFormat,
    cwd?: string,
  ): Promise<ExportResult> {
    const cacheDir = await this.ensureCacheDir();
    const runId = ++this.evalCounter;
    const outPath = path.join(cacheDir, `export-${runId}.${format}`);
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS;

    const resolved = resolveScultaExecutable(
      this.options.scultaBin,
      this.options.scultaArgsPrefix ?? [],
    );

    const drawFlag = format === "svg" || format === "pdf" ? "--draw" : "--out";
    const args: string[] = [
      ...resolved.argsPrefix,
      "eval",
      "--scene",
      "--strict",
      drawFlag,
      outPath,
      "-",
    ];

    const startedAt = performance.now();
    try {
      const res = await this.spawnIsolated(
        resolved.command,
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
        const rawErr = res.stderr.trim() ? res.stderr : res.stdout;
        if (format === "pdf" && !res.timedOut && isUnsupportedPdfDrawError(rawErr)) {
          return {
            ok: false,
            summary:
              "Vector PDF export requires native sculta >= v0.4.8 (this sculta binary only supports .svg for --draw). Export .svg instead or upgrade native sculta.",
            exitCode: res.exitCode,
            timedOut: false,
            unsupported: true,
          };
        }
        const parsed = parseScultaDiagnostics(
          rawErr,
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
      if (
        format === "pdf" &&
        (data.byteLength < 5 || data.subarray(0, 5).toString("ascii") !== "%PDF-")
      ) {
        return {
          ok: false,
          summary:
            "Installed sculta did not emit valid PDF bytes for --draw. Upgrade to native sculta >= v0.4.8 or export .svg instead.",
          exitCode: res.exitCode,
          timedOut: false,
          unsupported: true,
        };
      }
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
