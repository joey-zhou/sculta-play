import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeAcceptKey,
  computeSha256Hex,
  DebouncedFileWatcher,
  decodeGlbFrame,
  decodeWsFrames,
  encodeGlbFrame,
  encodeWsFrame,
  extractNodeScriptFromCmdShim,
  inspectGlbStats,
  isUnsupportedPdfDrawError,
  parseScultaDiagnostics,
  parseScultaLint,
  ScultaRunner,
  startBridgeServer,
  WS_OPCODE,
  type ServerMessage,
} from "../src/bridge/index.js";

// 构造合法的最小 glTF 2.0 二进制 GLB（单三角形），用于协议与桥接集成测试
function buildMinimalGlb(scale = 1): Buffer {
  const json = JSON.stringify({
    asset: { version: "2.0" },
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0 },
            indices: 1,
            mode: 4,
          },
        ],
      },
    ],
    accessors: [
      {
        count: 3,
        min: [0, 0, 0],
        max: [10 * scale, 20 * scale, 5 * scale],
      },
      {
        count: 6,
      },
    ],
  });
  const jsonBuf = Buffer.from(json, "utf8");
  const pad = (4 - (jsonBuf.length % 4)) % 4;
  const paddedJson = Buffer.concat([jsonBuf, Buffer.alloc(pad, 0x20)]);
  const totalLen = 12 + 8 + paddedJson.length;
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0); // glTF
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);
  header.writeUInt32LE(paddedJson.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16); // JSON
  return Buffer.concat([header, paddedJson]);
}

// 构造客户端掩码帧以验证服务端 RFC 6455 解码
function buildMaskedClientFrame(opcode: number, payload: Buffer): Buffer {
  const mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    masked[i] = payload[i]! ^ mask[i & 3]!;
  }
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | len]);
  } else if (len <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, mask, masked]);
}

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "sculta-play-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("Bridge protocol & RFC 6455 WebSocket framing", () => {
  it("computes RFC 6455 Sec-WebSocket-Accept correctly", () => {
    expect(computeAcceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe(
      "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
    );
  });

  it("round-trips SGLB binary frame and rejects corrupted frames", () => {
    const glb = buildMinimalGlb(2);
    const packet = encodeGlbFrame(42, glb);
    const decoded = decodeGlbFrame(packet);
    expect(decoded.seq).toBe(42);
    expect(Buffer.from(decoded.glb)).toEqual(glb);

    const stats = inspectGlbStats(decoded.glb);
    expect(stats).toEqual({
      triCount: 2,
      bbox: { min: [0, 0, 0], max: [20, 40, 10], size: [20, 40, 10] },
    });

    expect(() => decodeGlbFrame(packet.subarray(0, 8))).toThrow(/too short/);
    expect(() => decodeGlbFrame(packet.subarray(0, packet.length - 1))).toThrow(
      /length mismatch/,
    );
  });

  it("encodes and decodes 7-bit, 16-bit, and 64-bit WS frames plus partial chunks", () => {
    const small = encodeWsFrame(WS_OPCODE.TEXT, Buffer.from("hello"));
    const mediumPayload = Buffer.alloc(1024, 0xab);
    const medium = encodeWsFrame(WS_OPCODE.BINARY, mediumPayload);
    const largePayload = Buffer.alloc(70_000, 0xcd);
    const large = encodeWsFrame(WS_OPCODE.BINARY, largePayload);

    const combined = Buffer.concat([small, medium, large]);
    // 故意从中间拆包，验证 remainder 拼接逻辑
    const splitAt = small.length + 10;
    const firstPass = decodeWsFrames(combined.subarray(0, splitAt));
    expect(firstPass.frames).toHaveLength(1);
    expect(firstPass.frames[0]!.payload.toString("utf8")).toBe("hello");

    const secondPass = decodeWsFrames(
      Buffer.concat([firstPass.remainder, combined.subarray(splitAt)]),
    );
    expect(secondPass.frames).toHaveLength(2);
    expect(secondPass.frames[0]!.payload).toEqual(mediumPayload);
    expect(secondPass.frames[1]!.payload).toEqual(largePayload);
    expect(secondPass.remainder.length).toBe(0);

    // 验证客户端掩码帧解码
    const maskedFrame = buildMaskedClientFrame(
      WS_OPCODE.TEXT,
      Buffer.from('{"type":"ping","t":123}'),
    );
    const unmasked = decodeWsFrames(maskedFrame);
    expect(unmasked.frames).toHaveLength(1);
    expect(unmasked.frames[0]!.masked).toBe(true);
    expect(unmasked.frames[0]!.payload.toString("utf8")).toBe(
      '{"type":"ping","t":123}',
    );
  });
});

describe("Sculta stderr parser, isolated runner & debounced watcher", () => {
  it("extracts line/column diagnostics from Rust-style and inline sculta stderr", () => {
    const rustStyle = parseScultaDiagnostics(
      "error[E012]: unknown primitive 'cylndr'\n  --> flange.sculta:7:11\n",
      1,
    );
    expect(rustStyle.diagnostics[0]).toMatchObject({
      severity: "error",
      line: 7,
      column: 11,
      code: "E012",
    });
    expect(rustStyle.summary).toContain("line 7:11");

    const inlineStyle = parseScultaDiagnostics(
      "flange.sculta:12:4: expected numeric radius",
      1,
    );
    expect(inlineStyle.diagnostics[0]).toMatchObject({
      line: 12,
      column: 4,
      message: "expected numeric radius",
    });

    const strictFail = parseScultaDiagnostics("", 3);
    expect(strictFail.diagnostics[0]?.code).toBe("STRICT_MANIFOLD");

    // 真实 sculta v0.4 --json 错误格式
    const jsonErr = parseScultaDiagnostics(
      JSON.stringify({
        ok: false,
        error: "line 3: unknown operator 'bevell'",
      }),
      1,
    );
    expect(jsonErr.diagnostics[0]).toMatchObject({
      line: 3,
      message: "unknown operator 'bevell'",
    });

    // sculta v0.6.0 严格模式布尔错误码结构化提示提取
    const approxErr = parseScultaDiagnostics(
      JSON.stringify({
        ok: false,
        code: "SCULTA_BOOLEAN_APPROXIMATE",
        error: "line 9: boolean difference required approximate fallback",
      }),
      4,
    );
    expect(approxErr.diagnostics[0]?.code).toBe("SCULTA_BOOLEAN_APPROXIMATE");
    expect(approxErr.diagnostics[0]?.line).toBe(9);
    expect(approxErr.diagnostics[0]?.hint).toMatch(/coplanar/i);

    // 文本中嵌入错误码或上游显式 hint 字段均应保留
    const explicitHint = parseScultaDiagnostics(
      JSON.stringify({
        ok: false,
        code: "SCULTA_BOOLEAN_FAILED",
        error: "boolean failed",
        hint: "Custom upstream hint",
      }),
      4,
    );
    expect(explicitHint.diagnostics[0]?.hint).toBe("Custom upstream hint");

    const textCode = parseScultaDiagnostics(
      "error[SCULTA_DETERMINISM_MISMATCH]: build hash mismatch\n",
      5,
    );
    expect(textCode.diagnostics[0]?.code).toBe("SCULTA_DETERMINISM_MISMATCH");
    expect(textCode.diagnostics[0]?.hint).toMatch(/hash/i);
  });

  it("parses real sculta v0.4 nested --json --critique lint reports and Windows .cmd shims", async () => {
    // 真实 sculta --critique --json：仅含 FlushContact 且 clean=true 时主状态保持 WATER-TIGHT
    const cleanNested = parseScultaLint(
      JSON.stringify({
        ok: true,
        elapsed_ms: 12.4,
        parts: {
          plate: { tris: 736, watertight: true },
          boss: { tris: 256, watertight: true },
        },
        lint: {
          clean: true,
          contacts: [
            { a: "boss", b: "plate", kind: "FlushContact", min_distance: 0 },
          ],
          findings: [],
        },
      }),
    );
    expect(cleanNested.status).toBe("WATER-TIGHT");
    expect(cleanNested.watertight).toBe(true);
    expect(cleanNested.findings[0]).toMatchObject({
      status: "CONTACT",
      parts: ["boss", "plate"],
    });

    // clean=true 且 contacts/findings 均为空时不得泄露原始 JSON 到 findings 文本
    const emptyCleanJson = parseScultaLint(
      JSON.stringify({
        ok: true,
        text: "OK parts=2 WT=ok",
        lint: { clean: true, contacts: [], findings: [] },
      }),
    );
    expect(emptyCleanJson.status).toBe("WATER-TIGHT");
    expect(emptyCleanJson.findings).toHaveLength(1);
    expect(emptyCleanJson.findings[0]?.message).not.toContain("{");

    // 真实 sculta --critique --json 干涉报告
    const clashNested = parseScultaLint(
      JSON.stringify({
        ok: true,
        lint: {
          clean: false,
          contacts: [{ a: "a", b: "b", kind: "Intersecting", min_distance: 0 }],
          findings: [
            {
              code: "PART_INTERSECTION",
              message: "parts volumetrically interpenetrate",
              part: "a<->b",
              severity: "warn",
            },
          ],
        },
      }),
    );
    expect(clashNested.status).toBe("INTERSECTING");
    expect(clashNested.findings).toHaveLength(1);
    expect(clashNested.findings[0]?.parts).toEqual(["a", "b"]);

    // 验证 Windows npm .cmd shim 安全解析（全程保持 shell: false）
    const dir = await makeTempDir();
    const targetMjs = path.join(dir, "sculta.mjs");
    await writeFile(targetMjs, "export {};", "utf8");
    const fakeShim = `@ECHO off\r\n"%_prog%"  "%dp0%\\sculta.mjs" %*\r\n`;
    expect(extractNodeScriptFromCmdShim(fakeShim, dir)).toBe(targetMjs);
  });

  it("parses JSON and text sculta lint reports with severity prioritization", () => {
    const jsonReport = parseScultaLint(
      JSON.stringify({
        watertight: true,
        findings: [
          { status: "CONTACT", parts: ["flange", "collar"], message: "Flush contact" },
          {
            status: "NEAR_GAP",
            parts: ["bolt", "wall"],
            distance_mm: 0.12,
            message: "Clearance below 0.2mm",
          },
          {
            status: "INTERSECTING",
            parts: ["rib", "bore"],
            message: "Rib penetrates central bore",
          },
        ],
      }),
    );
    expect(jsonReport.status).toBe("INTERSECTING");
    expect(jsonReport.watertight).toBe(true);
    expect(jsonReport.findings).toHaveLength(3);
    expect(jsonReport.findings[1]).toMatchObject({
      status: "NEAR_GAP",
      parts: ["bolt", "wall"],
      valueMm: 0.12,
    });

    const textReport = parseScultaLint(
      "WT=ok\nNEAR_GAP housing <-> sleeve 0.18mm\n",
    );
    expect(textReport.status).toBe("NEAR_GAP");
    expect(textReport.findings[1]?.parts).toEqual(["housing", "sleeve"]);
    expect(textReport.findings[1]?.valueMm).toBeCloseTo(0.18, 4);

    const nonManifold = parseScultaLint("WT=fail open edge detected\n");
    expect(nonManifold.status).toBe("NON_MANIFOLD");
    expect(nonManifold.watertight).toBe(false);
  });

  it("executes isolated subprocess, enforces timeout kill, and parses outputs", async () => {
    const dir = await makeTempDir();
    const mockScript = path.join(dir, "mock-sculta.mjs");
    await writeFile(
      mockScript,
      `
import fs from "node:fs";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const outIdx = process.argv.indexOf("--out");
const drawIdx = process.argv.indexOf("--draw");
if (input.includes("HANG")) {
  setTimeout(() => {}, 10000);
} else if (input.includes("FAIL")) {
  fs.writeSync(2, "error[E001]: bad radius\\n  --> flange.sculta:4:9\\n");
  process.exitCode = 1;
} else if (drawIdx !== -1 && process.argv[drawIdx + 1]?.endsWith(".pdf")) {
  if (input.includes("LEGACY_SCULTA")) {
    fs.writeSync(2, "ERR: --draw expects a .svg path\\n");
    process.exitCode = 2;
  } else {
    fs.writeFileSync(process.argv[drawIdx + 1], "%PDF-1.4\\n%mock\\n%%EOF\\n");
  }
} else {
  const json = JSON.stringify({
    asset: { version: "2.0" },
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [{ count: 3, min: [-10, -5, -2], max: [10, 5, 2] }, { count: 9 }]
  });
  const jb = Buffer.from(json, "utf8");
  const pad = (4 - (jb.length % 4)) % 4;
  const pj = Buffer.concat([jb, Buffer.alloc(pad, 0x20)]);
  const h = Buffer.alloc(20);
  h.writeUInt32LE(0x46546c67, 0);
  h.writeUInt32LE(2, 4);
  h.writeUInt32LE(20 + pj.length, 8);
  h.writeUInt32LE(pj.length, 12);
  h.writeUInt32LE(0x4e4f534a, 16);
  fs.writeFileSync(process.argv[outIdx + 1], Buffer.concat([h, pj]));
  if (drawIdx !== -1) {
    fs.writeFileSync(process.argv[drawIdx + 1], "<svg/>");
  }
  process.stdout.write("WT=ok\\n");
}
`,
      "utf8",
    );

    const runner = new ScultaRunner({
      scultaBin: process.execPath,
      scultaArgsPrefix: [mockScript],
      timeoutMs: 5000,
    });
    const shortTimeoutRunner = new ScultaRunner({
      scultaBin: process.execPath,
      scultaArgsPrefix: [mockScript],
      timeoutMs: 250,
    });

    try {
      const ok = await runner.evaluate("box(20, 10, 4)");
      expect(ok.ok).toBe(true);
      if (ok.ok) {
        expect(ok.triCount).toBe(3);
        expect(ok.bbox?.size).toEqual([20, 10, 4]);
        expect(ok.glbSha256).toBe(computeSha256Hex(ok.glb));
        expect(ok.glbSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(ok.svg).toBe("<svg/>");
        expect(ok.lint).toBe("WATER-TIGHT");
      }

      const fail = await runner.evaluate("FAIL");
      expect(fail.ok).toBe(false);
      if (!fail.ok) {
        expect(fail.exitCode).toBe(1);
        expect(fail.diagnostics[0]?.line).toBe(4);
      }

      const timedOut = await shortTimeoutRunner.evaluate("HANG");
      expect(timedOut.ok).toBe(false);
      if (!timedOut.ok) {
        expect(timedOut.timedOut).toBe(true);
      }

      // 验证矢量 PDF 导出走 --draw <out>.pdf 且对旧版 / WASM 封装优雅降级
      expect(isUnsupportedPdfDrawError("ERR: --draw expects a .svg path")).toBe(true);
      expect(isUnsupportedPdfDrawError("syntax error at line 3")).toBe(false);

      const pdfOk = await runner.exportArtifact("box(20, 10, 4)", "pdf");
      expect(pdfOk.ok).toBe(true);
      if (pdfOk.ok) {
        expect(pdfOk.data.subarray(0, 5).toString("ascii")).toBe("%PDF-");
      }

      const pdfLegacy = await runner.exportArtifact("LEGACY_SCULTA", "pdf");
      expect(pdfLegacy.ok).toBe(false);
      if (!pdfLegacy.ok) {
        expect(pdfLegacy.unsupported).toBe(true);
        expect(pdfLegacy.summary).toContain("v0.4.8");
      }
    } finally {
      await runner.dispose();
      await shortTimeoutRunner.dispose();
    }
  });

  it("debounces rapid edits and suppresses duplicate identical saves", async () => {
    const dir = await makeTempDir();
    const target = path.join(dir, "part.sculta");
    await writeFile(target, "v1", "utf8");

    const seen: string[] = [];
    const watcher = new DebouncedFileWatcher({
      filePath: target,
      debounceMs: 35,
      onChange: (content) => {
        seen.push(content);
      },
    });

    try {
      watcher.start(true);
      await new Promise((r) => setTimeout(r, 60));
      expect(seen).toEqual(["v1"]);

      // 连续快速写入应折叠为最后一次内容
      await writeFile(target, "v2", "utf8");
      await writeFile(target, "v3", "utf8");
      await new Promise((r) => setTimeout(r, 120));
      expect(seen).toEqual(["v1", "v3"]);

      // 写入相同内容不应重复求值
      await writeFile(target, "v3", "utf8");
      await new Promise((r) => setTimeout(r, 90));
      expect(seen).toEqual(["v1", "v3"]);
    } finally {
      watcher.close();
    }
  });
});

describe("127.0.0.1 HTTP/WS watch bridge integration", () => {
  it("streams initial GLB, pushes hot-reload updates, and preserves last valid model on error", async () => {
    const dir = await makeTempDir();
    const target = path.join(dir, "flange.sculta");
    const mockScript = path.join(dir, "mock-sculta.mjs");

    await writeFile(target, "scale=1", "utf8");
    await writeFile(
      mockScript,
      `
import fs from "node:fs";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const outIdx = process.argv.indexOf("--out");
const drawIdx = process.argv.indexOf("--draw");
if (input.includes("SYNTAX_ERR")) {
  fs.writeSync(2, "flange.sculta:2:1: unexpected token\\n");
  process.exitCode = 1;
} else if (drawIdx !== -1 && process.argv[drawIdx + 1]?.endsWith(".pdf")) {
  if (input.includes("NO_PDF")) {
    fs.writeSync(2, "ERR: --draw expects a .svg path\\n");
    process.exitCode = 2;
  } else {
    fs.writeFileSync(process.argv[drawIdx + 1], "%PDF-1.4\\n%bridge\\n%%EOF\\n");
  }
} else {
const scale = Number(/scale=(\\d+)/.exec(input)?.[1] ?? "1");
const json = JSON.stringify({
  asset: { version: "2.0" },
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  accessors: [{ count: 3, min: [0, 0, 0], max: [10 * scale, 10 * scale, 2] }, { count: 3 * scale }]
});
const jb = Buffer.from(json, "utf8");
const pad = (4 - (jb.length % 4)) % 4;
const pj = Buffer.concat([jb, Buffer.alloc(pad, 0x20)]);
const h = Buffer.alloc(20);
h.writeUInt32LE(0x46546c67, 0);
h.writeUInt32LE(2, 4);
h.writeUInt32LE(20 + pj.length, 8);
h.writeUInt32LE(pj.length, 12);
h.writeUInt32LE(0x4e4f534a, 16);
fs.writeFileSync(process.argv[outIdx + 1], Buffer.concat([h, pj]));
}
`,
      "utf8",
    );

    const server = await startBridgeServer({
      version: "0.1.0",
      port: 0,
      targetFile: target,
      watch: true,
      scultaBin: process.execPath,
      scultaArgsPrefix: [mockScript],
      debounceMs: 25,
    });

    const receivedJson: ServerMessage[] = [];
    const receivedBinary: Array<{ seq: number; bytes: number }> = [];
    const ws = new WebSocket(server.wsUrl);
    ws.binaryType = "arraybuffer";

    try {
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve());
        ws.addEventListener("error", (e) => reject(e));
      });

      ws.addEventListener("message", (event) => {
        if (typeof event.data === "string") {
          receivedJson.push(JSON.parse(event.data) as ServerMessage);
        } else if (event.data instanceof ArrayBuffer) {
          const decoded = decodeGlbFrame(event.data);
          receivedBinary.push({ seq: decoded.seq, bytes: decoded.glb.byteLength });
        }
      });

      const waitUntil = async (pred: () => boolean, timeoutMs = 4000) => {
        const deadline = Date.now() + timeoutMs;
        while (!pred()) {
          if (Date.now() > deadline) throw new Error("Timed out waiting for WS state");
          await new Promise((r) => setTimeout(r, 20));
        }
      };

      await waitUntil(() => receivedBinary.length >= 1);
      expect(receivedJson.some((m) => m.type === "hello")).toBe(true);
      expect(receivedJson.some((m) => m.type === "mesh" && m.triCount === 1)).toBe(
        true,
      );

      // 触发热重载修改
      await writeFile(target, "scale=4", "utf8");
      await waitUntil(() =>
        receivedJson.some((m) => m.type === "mesh" && m.triCount === 4),
      );
      expect(receivedBinary.length).toBeGreaterThanOrEqual(2);

      // 触发语法错误：应收到 error 帧且 /api/model.glb 仍保留上一帧有效模型
      await writeFile(target, "SYNTAX_ERR", "utf8");
      await waitUntil(() => receivedJson.some((m) => m.type === "error"));

      const modelRes = await fetch(`${server.url}/api/model.glb`);
      expect(modelRes.status).toBe(200);
      const glbBuf = new Uint8Array(await modelRes.arrayBuffer());
      expect(inspectGlbStats(glbBuf)?.triCount).toBe(4);

      const healthRes = await fetch(`${server.url}/api/health`);
      const health = (await healthRes.json()) as {
        ok: boolean;
        hasModel: boolean;
        glbSha256: string | null;
        lastError: string | null;
      };
      expect(health.ok).toBe(true);
      expect(health.hasModel).toBe(true);
      expect(health.glbSha256).toBe(computeSha256Hex(glbBuf));
      expect(health.lastError).toContain("line 2:1");

      // 验证 /api/export 格式白名单与隔离导出（3mf/stl/step/glb/svg）
      const badFmt = await fetch(`${server.url}/api/export?format=exe`);
      expect(badFmt.status).toBe(400);

      const glbExport = await fetch(`${server.url}/api/export?format=glb`);
      expect(glbExport.status).toBe(200);
      expect(glbExport.headers.get("content-disposition")).toContain("flange.glb");
      expect(glbExport.headers.get("x-content-sha256")).toBe(computeSha256Hex(glbBuf));

      const stepExport = await fetch(`${server.url}/api/export?format=step`);
      expect(stepExport.status).toBe(200);
      expect(stepExport.headers.get("content-type")).toBe("application/step");
      expect(stepExport.headers.get("content-disposition")).toContain("flange.step");

      const pdfExport = await fetch(`${server.url}/api/export?format=pdf`);
      expect(pdfExport.status).toBe(200);
      expect(pdfExport.headers.get("content-type")).toBe("application/pdf");
      const pdfBytes = new Uint8Array(await pdfExport.arrayBuffer());
      expect(new TextDecoder("ascii").decode(pdfBytes.subarray(0, 5))).toBe("%PDF-");

      // 验证 /api/source 跨站拒绝 + 同源回写触发热重载 + 旧版 PDF 501 降级
      const csrfRes = await fetch(`${server.url}/api/source`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example",
        },
        body: JSON.stringify({ source: "scale=9" }),
      });
      expect(csrfRes.status).toBe(403);

      const getSrc = await fetch(`${server.url}/api/source`);
      expect(getSrc.status).toBe(200);
      const srcJson = (await getSrc.json()) as { file: string; source: string; writable: boolean };
      expect(srcJson.writable).toBe(true);
      expect(srcJson.file).toBe("flange.sculta");

      const putRes = await fetch(`${server.url}/api/source`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: server.url,
        },
        body: JSON.stringify({ source: "scale=6\n# NO_PDF" }),
      });
      expect(putRes.status).toBe(200);
      await waitUntil(() =>
        receivedJson.some((m) => m.type === "mesh" && m.triCount === 6),
      );
      expect(
        receivedJson.some((m) => m.type === "source" && m.source.includes("scale=6")),
      ).toBe(true);

      const unsupportedPdf = await fetch(`${server.url}/api/export?format=pdf`);
      expect(unsupportedPdf.status).toBe(501);
      const unsupportedBody = (await unsupportedPdf.json()) as { unsupported?: boolean };
      expect(unsupportedBody.unsupported).toBe(true);
    } finally {
      ws.close();
      await server.close();
    }
  });
});
