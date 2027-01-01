import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { STLExporter } from "three/examples/jsm/exporters/STLExporter.js";

// 标准 IEEE 802.3 CRC-32 查找表（用于零依赖 3MF ZIP 打包）
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

// 零外部依赖 PKZIP Store (method 0) 打包器，生成 Bambu Studio / PrusaSlicer / Cura 可直接读取的标准 3MF 压缩包
export function buildStoredZip(entries: readonly ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const prepared = entries.map((entry) => ({
    nameBytes: encoder.encode(entry.name),
    data: entry.data,
    crc: computeCrc32(entry.data),
  }));

  let localTotal = 0;
  let centralTotal = 0;
  for (const item of prepared) {
    localTotal += 30 + item.nameBytes.length + item.data.length;
    centralTotal += 46 + item.nameBytes.length;
  }

  const out = new Uint8Array(localTotal + centralTotal + 22);
  const view = new DataView(out.buffer);
  const offsets: number[] = [];
  let pos = 0;

  for (const item of prepared) {
    offsets.push(pos);
    view.setUint32(pos, 0x04034b50, true); // Local file header signature
    view.setUint16(pos + 4, 20, true); // Version needed (2.0)
    view.setUint16(pos + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(pos + 8, 0, true); // Compression: Store (0)
    view.setUint16(pos + 10, 0, true); // Mod time
    view.setUint16(pos + 12, 0x5421, true); // Mod date
    view.setUint32(pos + 14, item.crc, true);
    view.setUint32(pos + 18, item.data.length, true);
    view.setUint32(pos + 22, item.data.length, true);
    view.setUint16(pos + 26, item.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true); // Extra length
    out.set(item.nameBytes, pos + 30);
    pos += 30 + item.nameBytes.length;
    out.set(item.data, pos);
    pos += item.data.length;
  }

  const centralOffset = pos;
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i]!;
    view.setUint32(pos, 0x02014b50, true); // Central directory signature
    view.setUint16(pos + 4, 20, true); // Version made by
    view.setUint16(pos + 6, 20, true); // Version needed
    view.setUint16(pos + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(pos + 10, 0, true); // Store
    view.setUint16(pos + 12, 0, true);
    view.setUint16(pos + 14, 0x5421, true);
    view.setUint32(pos + 16, item.crc, true);
    view.setUint32(pos + 20, item.data.length, true);
    view.setUint32(pos + 24, item.data.length, true);
    view.setUint16(pos + 28, item.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0, true);
    view.setUint32(pos + 42, offsets[i]!, true);
    out.set(item.nameBytes, pos + 46);
    pos += 46 + item.nameBytes.length;
  }

  // End of central directory record (EOCD)
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralTotal, true);
  view.setUint32(pos + 16, centralOffset, true);
  view.setUint16(pos + 20, 0, true);

  return out;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtNum(n: number): string {
  const clean = Math.abs(n) < 1e-6 ? 0 : n;
  return clean.toFixed(4).replace(/\.?0+$/, "");
}

// 将 Three.js 场景导出为 3D 打印标准 .3mf（支持米制 glTF 自动缩放为毫米、Y-up 转 Z-up 且底面贴齐 Z=0）
export function exportObjectTo3mf(
  root: THREE.Object3D,
  partName = "sculta-part",
  scaleToMm = 1,
): Uint8Array {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const floorY = box.isEmpty() ? 0 : box.min.y;

  const vertexXml: string[] = [];
  const triangleXml: string[] = [];
  const v = new THREE.Vector3();
  let baseVertexOffset = 0;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
    const pos = obj.geometry.attributes.position;
    if (!pos || pos.count === 0) return;

    const worldMat = obj.matrixWorld;
    // 判断负缩放行列式以保证三角面绕序外法线一致
    const flipWinding = worldMat.determinant() < 0;

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(worldMat);
      // 坐标映射：Three.js (x, y, z) -> 3MF 打印床 Z-up (x, -z, y - floorY)，按 scaleToMm 转为真实毫米
      vertexXml.push(
        `<vertex x="${fmtNum(v.x * scaleToMm)}" y="${fmtNum(-v.z * scaleToMm)}" z="${fmtNum((v.y - floorY) * scaleToMm)}"/>`,
      );
    }

    const index = obj.geometry.index;
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
    for (let t = 0; t < triCount; t++) {
      const a = baseVertexOffset + (index ? index.getX(t * 3) : t * 3);
      const b = baseVertexOffset + (index ? index.getX(t * 3 + 1) : t * 3 + 1);
      const c = baseVertexOffset + (index ? index.getX(t * 3 + 2) : t * 3 + 2);
      if (flipWinding) {
        triangleXml.push(`<triangle v1="${a}" v2="${c}" v3="${b}"/>`);
      } else {
        triangleXml.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
      }
    }

    baseVertexOffset += pos.count;
  });

  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Application">sculta-play</metadata>
  <resources>
    <object id="1" type="model" name="${escapeXml(partName)}">
      <mesh>
        <vertices>
          ${vertexXml.join("\n          ")}
        </vertices>
        <triangles>
          ${triangleXml.join("\n          ")}
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1"/>
  </build>
</model>`;

  const enc = new TextEncoder();
  return buildStoredZip([
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rels) },
    { name: "3D/3dmodel.model", data: enc.encode(modelXml) },
  ]);
}

export interface StlExportOptions {
  scaleToMm?: number;
  zUp?: boolean;
  onlyVisible?: boolean;
}

export interface GlbExportOptions {
  onlyVisible?: boolean;
}

export const SHOWCASE_PNG_WIDTH = 1270;
export const SHOWCASE_PNG_HEIGHT = 760;

export interface ShowcasePngOptions {
  width?: number;
  height?: number;
  title?: string;
  subtitle?: string;
  theme?: "dark" | "light";
  showBadge?: boolean;
}

export function computeShowcaseBadgeLayout(width: number, height: number): {
  marginX: number;
  marginY: number;
  maxWidth: number;
  titleSize: number;
  subSize: number;
} {
  const scale = Math.max(0.6, Math.min(2, width / SHOWCASE_PNG_WIDTH));
  return {
    marginX: Math.round(32 * scale),
    marginY: Math.round(28 * scale),
    maxWidth: Math.round(width * 0.58),
    titleSize: Math.round(20 * scale),
    subSize: Math.round(13 * scale),
  };
}

// 导出打印就绪二进制 STL：可选毫米缩放、Z-up 底面贴齐 Z=0 与可见零件过滤，不修改实时场景网格
export function exportObjectToStl(
  root: THREE.Object3D,
  options?: StlExportOptions,
): Uint8Array {
  const exporter = new STLExporter();
  const useTransform = Boolean(
    options?.zUp ||
      (options?.scaleToMm !== undefined && options.scaleToMm !== 1) ||
      options?.onlyVisible,
  );

  if (!useTransform) {
    const dataView = exporter.parse(root, { binary: true });
    return new Uint8Array(
      dataView.buffer,
      dataView.byteOffset,
      dataView.byteLength,
    );
  }

  root.updateMatrixWorld(true);
  const scaleToMm = options?.scaleToMm ?? 1;
  const zUp = Boolean(options?.zUp);
  const onlyVisible = options?.onlyVisible ?? false;
  const box = new THREE.Box3().setFromObject(root);
  const floorY = box.isEmpty() ? 0 : box.min.y;

  const tempGroup = new THREE.Group();
  const tempGeos: THREE.BufferGeometry[] = [];
  const tempMat = new THREE.MeshBasicMaterial();
  const v = new THREE.Vector3();

  try {
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (onlyVisible && !obj.visible) return;
      const sourceGeo = obj.geometry;
      const srcPos = sourceGeo.attributes.position;
      if (!srcPos || srcPos.count === 0) return;

      const geo = sourceGeo.clone();
      const posAttr = geo.attributes.position as THREE.BufferAttribute;
      const worldMat = obj.matrixWorld;
      const flipWinding = worldMat.determinant() < 0;

      for (let i = 0; i < posAttr.count; i++) {
        v.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
        if (zUp) {
          posAttr.setXYZ(
            i,
            v.x * scaleToMm,
            -v.z * scaleToMm,
            (v.y - floorY) * scaleToMm,
          );
        } else {
          posAttr.setXYZ(i, v.x * scaleToMm, v.y * scaleToMm, v.z * scaleToMm);
        }
      }
      posAttr.needsUpdate = true;

      if (flipWinding) {
        if (geo.index) {
          const idx = geo.index;
          for (let t = 0; t + 2 < idx.count; t += 3) {
            const b = idx.getX(t + 1);
            const c = idx.getX(t + 2);
            idx.setX(t + 1, c);
            idx.setX(t + 2, b);
          }
          idx.needsUpdate = true;
        } else {
          for (let t = 0; t + 2 < posAttr.count; t += 3) {
            const x1 = posAttr.getX(t + 1);
            const y1 = posAttr.getY(t + 1);
            const z1 = posAttr.getZ(t + 1);
            posAttr.setXYZ(t + 1, posAttr.getX(t + 2), posAttr.getY(t + 2), posAttr.getZ(t + 2));
            posAttr.setXYZ(t + 2, x1, y1, z1);
          }
        }
      }

      geo.computeVertexNormals();
      tempGeos.push(geo);
      tempGroup.add(new THREE.Mesh(geo, tempMat));
    });

    const dataView = exporter.parse(tempGroup, { binary: true });
    return new Uint8Array(
      dataView.buffer,
      dataView.byteOffset,
      dataView.byteLength,
    );
  } finally {
    for (const g of tempGeos) g.dispose();
    tempMat.dispose();
    tempGroup.clear();
  }
}

export function exportObjectToGlb(
  root: THREE.Object3D,
  options?: GlbExportOptions,
): Promise<Uint8Array> {
  const exporter = new GLTFExporter();
  return new Promise<Uint8Array>((resolve, reject) => {
    exporter.parse(
      root,
      (result) => {
        if (result instanceof ArrayBuffer) {
          resolve(new Uint8Array(result));
        } else {
          reject(new Error("Expected binary GLB output from GLTFExporter."));
        }
      },
      (err) => reject(err instanceof Error ? err : new Error(String(err))),
      {
        binary: true,
        onlyVisible: options?.onlyVisible ?? false,
      },
    );
  });
}

// 导出 1270×760 高清展厅 PNG（Product Hunt / OG 封面比例），并叠加轻量水印铭牌
export async function exportShowcasePng(
  captureFrame: (width: number, height: number) => HTMLCanvasElement,
  options?: ShowcasePngOptions,
): Promise<Uint8Array> {
  const width = options?.width ?? SHOWCASE_PNG_WIDTH;
  const height = options?.height ?? SHOWCASE_PNG_HEIGHT;
  const canvas = captureFrame(width, height);
  const showBadge = options?.showBadge ?? true;

  if (showBadge && options?.title) {
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const layout = computeShowcaseBadgeLayout(width, height);
      const isLight = options.theme === "light";
      const padX = 16;
      const padY = 11;
      ctx.font = `700 ${layout.titleSize}px "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      const titleW = ctx.measureText(options.title).width;
      const subText = options.subtitle ?? "sculta-play";
      ctx.font = `500 ${layout.subSize}px "JetBrains Mono", Consolas, monospace`;
      const subW = ctx.measureText(subText).width;
      const boxW = Math.min(layout.maxWidth, Math.max(titleW, subW) + padX * 2);
      const boxH = padY * 2 + layout.titleSize + layout.subSize + 6;
      const bx = layout.marginX;
      const by = height - layout.marginY - boxH;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 10);
      ctx.fillStyle = isLight ? "rgba(255, 255, 255, 0.84)" : "rgba(13, 17, 23, 0.80)";
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.14)" : "rgba(148, 163, 184, 0.25)";
      ctx.stroke();

      ctx.fillStyle = isLight ? "#0f172a" : "#e6edf3";
      ctx.font = `700 ${layout.titleSize}px "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.fillText(options.title, bx + padX, by + padY + layout.titleSize - 2, boxW - padX * 2);

      ctx.fillStyle = isLight ? "#0284c7" : "#38bdf8";
      ctx.font = `500 ${layout.subSize}px "JetBrains Mono", Consolas, monospace`;
      ctx.fillText(subText, bx + padX, by + boxH - padY - 1, boxW - padX * 2);
      ctx.restore();
    }
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("PNG encoding returned empty blob."))),
      "image/png",
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

export function triggerBrowserDownload(
  data: Uint8Array | string,
  fileName: string,
  mimeType: string,
): void {
  const blobPart: BlobPart =
    typeof data === "string" ? data : new Uint8Array(data);
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
