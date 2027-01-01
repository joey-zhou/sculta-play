// 浏览器与本地桥共享的协议定义与二进制 GLB 帧编解码（零 Node 专有依赖）

export type Vec3Tuple = [number, number, number];

export interface BBox3D {
  min: Vec3Tuple;
  max: Vec3Tuple;
  size: Vec3Tuple;
}

export interface DiagnosticIssue {
  severity: "error" | "warning";
  message: string;
  line: number | null;
  column: number | null;
  code: string | null;
  hint?: string;
}

export type LintStatus =
  | "WATER-TIGHT"
  | "INTERSECTING"
  | "CONTACT"
  | "NEAR_GAP"
  | "DISJOINT"
  | "NON_MANIFOLD"
  | "UNKNOWN";

export interface LintFinding {
  status: LintStatus;
  severity: "ok" | "info" | "warning" | "error";
  code: string;
  message: string;
  parts?: [string, string];
  valueMm?: number;
}

export interface LintReport {
  status: LintStatus;
  watertight: boolean;
  findings: LintFinding[];
}

export type ExportFormat = "3mf" | "stl" | "step" | "glb" | "svg" | "pdf";

export const SUPPORTED_EXPORT_FORMATS: readonly ExportFormat[] = [
  "3mf",
  "stl",
  "step",
  "glb",
  "svg",
  "pdf",
];

export type ServerMessage =
  | {
      type: "hello";
      version: string;
      mode: "watch" | "preview";
      file: string | null;
      watchActive: boolean;
      exportFormats: ExportFormat[];
    }
  | {
      type: "evaluating";
      seq: number;
      file: string;
      timestamp: number;
    }
  | {
      type: "mesh";
      seq: number;
      file: string;
      evalMs: number;
      glbBytes: number;
      glbSha256?: string;
      triCount: number | null;
      bbox: BBox3D | null;
      hasSvg: boolean;
      lint: LintStatus;
      lintReport: LintReport;
      timestamp: number;
    }
  | {
      type: "error";
      seq: number;
      file: string;
      evalMs: number;
      exitCode: number | null;
      timedOut: boolean;
      summary: string;
      diagnostics: DiagnosticIssue[];
      rawStderr: string;
      timestamp: number;
    }
  | {
      type: "svg";
      seq: number;
      file: string;
      svg: string;
    }
  | {
      type: "source";
      seq: number;
      file: string;
      source: string;
    }
  | {
      type: "pong";
      t: number;
    };

export type ClientMessage =
  | { type: "request-reload" }
  | { type: "request-svg" }
  | { type: "ping"; t: number };

// 二进制帧头：16 字节对齐（"SGLB" + version/flags + seq + payloadLength）
export const GLB_FRAME_MAGIC = 0x53474c42; // "SGLB"
export const GLB_FRAME_VERSION = 1;
export const GLB_FRAME_HEADER_BYTES = 16;

export interface DecodedGlbFrame {
  seq: number;
  glb: Uint8Array;
}

export function encodeGlbFrame(seq: number, glb: Uint8Array): Uint8Array {
  if (!Number.isInteger(seq) || seq < 0 || seq > 0xffffffff) {
    throw new RangeError(`Invalid GLB frame sequence number: ${seq}`);
  }
  const out = new Uint8Array(GLB_FRAME_HEADER_BYTES + glb.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, GLB_FRAME_MAGIC, false);
  view.setUint8(4, GLB_FRAME_VERSION);
  view.setUint8(5, 0);
  view.setUint16(6, 0, false);
  view.setUint32(8, seq, false);
  view.setUint32(12, glb.byteLength, false);
  out.set(glb, GLB_FRAME_HEADER_BYTES);
  return out;
}

export function decodeGlbFrame(raw: ArrayBuffer | Uint8Array): DecodedGlbFrame {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.byteLength < GLB_FRAME_HEADER_BYTES) {
    throw new Error(`GLB frame too short (${bytes.byteLength} bytes)`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, false);
  if (magic !== GLB_FRAME_MAGIC) {
    throw new Error(`Invalid GLB frame magic: 0x${magic.toString(16)}`);
  }
  const version = view.getUint8(4);
  if (version !== GLB_FRAME_VERSION) {
    throw new Error(`Unsupported GLB frame version: ${version}`);
  }
  const seq = view.getUint32(8, false);
  const payloadLength = view.getUint32(12, false);
  if (bytes.byteLength !== GLB_FRAME_HEADER_BYTES + payloadLength) {
    throw new Error(
      `GLB frame length mismatch: expected ${GLB_FRAME_HEADER_BYTES + payloadLength}, got ${bytes.byteLength}`,
    );
  }
  return {
    seq,
    glb: bytes.subarray(GLB_FRAME_HEADER_BYTES),
  };
}

interface GltfAccessor {
  count?: number;
  min?: number[];
  max?: number[];
}

interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  mode?: number;
}

interface GltfDocument {
  accessors?: GltfAccessor[];
  meshes?: Array<{ primitives?: GltfPrimitive[] }>;
}

const GLTF_MAGIC = 0x46546c67; // "glTF" (little-endian)
const GLTF_JSON_CHUNK = 0x4e4f534a; // "JSON" (little-endian)

// 轻量读取 glTF 2.0 二进制头中的 JSON 块，无需加载整棵渲染树即可提取三角面数与包围盒
export function inspectGlbStats(
  glb: Uint8Array,
): { triCount: number; bbox: BBox3D | null } | null {
  if (glb.byteLength < 20) return null;
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (view.getUint32(0, true) !== GLTF_MAGIC) return null;
  if (view.getUint32(4, true) !== 2) return null;
  const chunkLen = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== GLTF_JSON_CHUNK || 20 + chunkLen > glb.byteLength) return null;

  let doc: GltfDocument;
  try {
    const jsonBytes = glb.subarray(20, 20 + chunkLen);
    doc = JSON.parse(new TextDecoder("utf-8").decode(jsonBytes)) as GltfDocument;
  } catch {
    return null;
  }

  const accessors = doc.accessors ?? [];
  const meshes = doc.meshes ?? [];
  let triCount = 0;
  let hasBounds = false;
  const min: Vec3Tuple = [Infinity, Infinity, Infinity];
  const max: Vec3Tuple = [-Infinity, -Infinity, -Infinity];

  for (const mesh of meshes) {
    for (const prim of mesh.primitives ?? []) {
      const mode = prim.mode ?? 4; // 默认 TRIANGLES
      const count =
        prim.indices !== undefined
          ? (accessors[prim.indices]?.count ?? 0)
          : prim.attributes?.POSITION !== undefined
            ? (accessors[prim.attributes.POSITION]?.count ?? 0)
            : 0;
      if (mode === 4) {
        triCount += Math.floor(count / 3);
      } else if ((mode === 5 || mode === 6) && count >= 3) {
        triCount += count - 2;
      }

      const posIdx = prim.attributes?.POSITION;
      const posAcc = posIdx !== undefined ? accessors[posIdx] : undefined;
      if (posAcc?.min && posAcc.max && posAcc.min.length >= 3 && posAcc.max.length >= 3) {
        const minX = posAcc.min[0] ?? 0;
        const minY = posAcc.min[1] ?? 0;
        const minZ = posAcc.min[2] ?? 0;
        const maxX = posAcc.max[0] ?? 0;
        const maxY = posAcc.max[1] ?? 0;
        const maxZ = posAcc.max[2] ?? 0;
        min[0] = Math.min(min[0], minX);
        min[1] = Math.min(min[1], minY);
        min[2] = Math.min(min[2], minZ);
        max[0] = Math.max(max[0], maxX);
        max[1] = Math.max(max[1], maxY);
        max[2] = Math.max(max[2], maxZ);
        hasBounds = true;
      }
    }
  }

  const bbox: BBox3D | null = hasBounds
    ? {
        min,
        max,
        size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
      }
    : null;

  return { triCount, bbox };
}
