import * as THREE from "three";

export interface BlueprintOptions {
  label: string;
  unit?: "mm" | "m";
  /** 1 个场景单位对应的毫米数（glTF 米制为 1000，内置预设为 1） */
  scaleToMm?: number;
  triCount?: number;
  edgeAngleDeg?: number;
}

interface Segment3D {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
}

interface ViewBoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDim(val: number, unit: "mm" | "m"): string {
  const scaled = unit === "m" ? val / 1000 : val;
  const digits = unit === "m" ? 3 : 1;
  return `${scaled.toFixed(digits)} ${unit}`;
}

function collectHardEdgeSegments(
  root: THREE.Object3D,
  edgeAngleDeg: number,
  maxSegments = 4500,
): Segment3D[] {
  root.updateMatrixWorld(true);
  const segments: Segment3D[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();

  root.traverse((obj) => {
    if (segments.length >= maxSegments) return;
    if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
    const edges = new THREE.EdgesGeometry(obj.geometry, edgeAngleDeg);
    const pos = edges.attributes.position;
    if (pos) {
      const mat = obj.matrixWorld;
      for (let i = 0; i + 1 < pos.count && segments.length < maxSegments; i += 2) {
        a.fromBufferAttribute(pos, i).applyMatrix4(mat);
        b.fromBufferAttribute(pos, i + 1).applyMatrix4(mat);
        segments.push({
          ax: a.x,
          ay: a.y,
          az: a.z,
          bx: b.x,
          by: b.y,
          bz: b.z,
        });
      }
    }
    edges.dispose();
  });

  return segments;
}

function projectSegmentsToPath(
  segments: readonly Segment3D[],
  project: (x: number, y: number, z: number) => [number, number],
  rect: ViewBoxRect,
  fixedScale?: number,
): {
  pathData: string;
  scale: number;
  screenMinX: number;
  screenMaxX: number;
  screenMinY: number;
  screenMaxY: number;
} {
  if (segments.length === 0) {
    return {
      pathData: "",
      scale: 1,
      screenMinX: rect.x,
      screenMaxX: rect.x + rect.w,
      screenMinY: rect.y,
      screenMaxY: rect.y + rect.h,
    };
  }

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const projected: Array<[number, number, number, number]> = [];

  for (const s of segments) {
    const [u1, v1] = project(s.ax, s.ay, s.az);
    const [u2, v2] = project(s.bx, s.by, s.bz);
    projected.push([u1, v1, u2, v2]);
    if (u1 < minU) minU = u1;
    if (u1 > maxU) maxU = u1;
    if (u2 < minU) minU = u2;
    if (u2 > maxU) maxU = u2;
    if (v1 < minV) minV = v1;
    if (v1 > maxV) maxV = v1;
    if (v2 < minV) minV = v2;
    if (v2 > maxV) maxV = v2;
  }

  const spanU = Math.max(maxU - minU, 1e-3);
  const spanV = Math.max(maxV - minV, 1e-3);
  const pad = 28;
  const availW = Math.max(rect.w - pad * 2, 20);
  const availH = Math.max(rect.h - pad * 2, 20);
  const scale = fixedScale ?? Math.min(availW / spanU, availH / spanV);

  const midU = (minU + maxU) / 2;
  const midV = (minV + maxV) / 2;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;

  const seen = new Set<string>();
  const cmds: string[] = [];

  for (const [u1, v1, u2, v2] of projected) {
    const x1 = cx + (u1 - midU) * scale;
    const y1 = cy - (v1 - midV) * scale;
    const x2 = cx + (u2 - midU) * scale;
    const y2 = cy - (v2 - midV) * scale;
    const dx = x2 - x1;
    const dy = y2 - y1;
    if (dx * dx + dy * dy < 0.09) continue; // 剔除投影重合退化短线

    const rx1 = Math.round(x1 * 10) / 10;
    const ry1 = Math.round(y1 * 10) / 10;
    const rx2 = Math.round(x2 * 10) / 10;
    const ry2 = Math.round(y2 * 10) / 10;
    const key =
      rx1 < rx2 || (rx1 === rx2 && ry1 <= ry2)
        ? `${rx1},${ry1},${rx2},${ry2}`
        : `${rx2},${ry2},${rx1},${ry1}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cmds.push(`M${rx1} ${ry1}L${rx2} ${ry2}`);
  }

  return {
    pathData: cmds.join(""),
    scale,
    screenMinX: cx - (spanU * scale) / 2,
    screenMaxX: cx + (spanU * scale) / 2,
    screenMinY: cy - (spanV * scale) / 2,
    screenMaxY: cy + (spanV * scale) / 2,
  };
}

function renderHorizontalDim(
  x1: number,
  x2: number,
  y: number,
  label: string,
): string {
  const mid = (x1 + x2) / 2;
  return `
    <g class="bp-dim">
      <line x1="${x1.toFixed(1)}" y1="${(y - 7).toFixed(1)}" x2="${x1.toFixed(1)}" y2="${(y + 4).toFixed(1)}"/>
      <line x1="${x2.toFixed(1)}" y1="${(y - 7).toFixed(1)}" x2="${x2.toFixed(1)}" y2="${(y + 4).toFixed(1)}"/>
      <line x1="${x1.toFixed(1)}" y1="${y.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y.toFixed(1)}" marker-start="url(#arrow)" marker-end="url(#arrow)"/>
      <text x="${mid.toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="middle">${escapeXml(label)}</text>
    </g>`;
}

function renderVerticalDim(
  x: number,
  y1: number,
  y2: number,
  label: string,
): string {
  const mid = (y1 + y2) / 2;
  return `
    <g class="bp-dim">
      <line x1="${(x - 7).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(x + 4).toFixed(1)}" y2="${y1.toFixed(1)}"/>
      <line x1="${(x - 7).toFixed(1)}" y1="${y2.toFixed(1)}" x2="${(x + 4).toFixed(1)}" y2="${y2.toFixed(1)}"/>
      <line x1="${x.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x.toFixed(1)}" y2="${y2.toFixed(1)}" marker-start="url(#arrow)" marker-end="url(#arrow)"/>
      <text x="${(x + 12).toFixed(1)}" y="${mid.toFixed(1)}" text-anchor="middle" transform="rotate(-90 ${(x + 12).toFixed(1)} ${mid.toFixed(1)})">${escapeXml(label)}</text>
    </g>`;
}

// 纯客户端正交三视图 + 等轴测矢量尺寸工程图生成器（免安装展厅与本地 .glb 拖放均可用）
export function generateOrthographicBlueprintSvg(
  root: THREE.Object3D,
  options: BlueprintOptions,
): string {
  const unit = options.unit ?? "mm";
  const scaleToMm = options.scaleToMm ?? 1;
  const box = new THREE.Box3().setFromObject(root);
  const size = box.isEmpty()
    ? new THREE.Vector3(100, 50, 50)
    : box.getSize(new THREE.Vector3());
  const sizeMm = size.clone().multiplyScalar(scaleToMm);

  const segments = collectHardEdgeSegments(root, options.edgeAngleDeg ?? 24);

  const topRect: ViewBoxRect = { x: 26, y: 34, w: 416, h: 268, title: "TOP (X-Z)" };
  const isoRect: ViewBoxRect = { x: 468, y: 34, w: 426, h: 268, title: "ISOMETRIC" };
  const frontRect: ViewBoxRect = { x: 26, y: 326, w: 416, h: 244, title: "FRONT (X-Y)" };
  const rightRect: ViewBoxRect = { x: 468, y: 326, w: 426, h: 244, title: "RIGHT (Z-Y)" };

  // 三视图使用统一比例尺，保持严格工程对齐比例
  const orthoScale = Math.min(
    (topRect.w - 76) / Math.max(size.x, 1e-3),
    (topRect.h - 70) / Math.max(size.z, 1e-3),
    (frontRect.h - 68) / Math.max(size.y, 1e-3),
    (rightRect.w - 76) / Math.max(size.z, 1e-3),
  );

  const topProj = projectSegmentsToPath(
    segments,
    (x, _y, z) => [x, -z],
    topRect,
    orthoScale,
  );
  const frontProj = projectSegmentsToPath(
    segments,
    (x, y, _z) => [x, y],
    frontRect,
    orthoScale,
  );
  const rightProj = projectSegmentsToPath(
    segments,
    (_x, y, z) => [-z, y],
    rightRect,
    orthoScale,
  );
  const isoProj = projectSegmentsToPath(
    segments,
    (x, y, z) => [(x - z) * 0.8660254, y + (x + z) * 0.42],
    isoRect,
  );

  const dimsSvg = [
    renderHorizontalDim(
      topProj.screenMinX,
      topProj.screenMaxX,
      topProj.screenMaxY + 18,
      fmtDim(sizeMm.x, unit),
    ),
    renderVerticalDim(
      topProj.screenMaxX + 18,
      topProj.screenMinY,
      topProj.screenMaxY,
      fmtDim(sizeMm.z, unit),
    ),
    renderHorizontalDim(
      frontProj.screenMinX,
      frontProj.screenMaxX,
      frontProj.screenMaxY + 18,
      fmtDim(sizeMm.x, unit),
    ),
    renderVerticalDim(
      frontProj.screenMaxX + 18,
      frontProj.screenMinY,
      frontProj.screenMaxY,
      fmtDim(sizeMm.y, unit),
    ),
    renderHorizontalDim(
      rightProj.screenMinX,
      rightProj.screenMaxX,
      rightProj.screenMaxY + 18,
      fmtDim(sizeMm.z, unit),
    ),
  ].join("");

  const viewFrames = [topRect, isoRect, frontRect, rightRect]
    .map(
      (r) => `
      <rect class="bp-frame" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="4"/>
      <text class="bp-label" x="${r.x + 10}" y="${r.y + 17}">${r.title}</text>`,
    )
    .join("");

  const triLabel =
    options.triCount !== undefined ? `${options.triCount.toLocaleString()} tris` : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 640" width="920" height="640">
  <defs>
    <pattern id="bp-grid" width="20" height="20" patternUnits="userSpaceOnUse">
      <path d="M 20 0 L 0 0 0 20" fill="none" stroke="rgba(148,163,184,0.12)" stroke-width="0.6"/>
    </pattern>
    <marker id="arrow" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 1 L 8 4 L 0 7 z" fill="#38bdf8"/>
    </marker>
  </defs>
  <style>
    .bp-bg { fill: #0b1220; }
    .bp-border { fill: none; stroke: #334155; stroke-width: 1.5; }
    .bp-frame { fill: rgba(15,23,42,0.45); stroke: rgba(148,163,184,0.22); stroke-width: 1; }
    .bp-label { fill: #94a3b8; font: 600 10px "JetBrains Mono", Consolas, monospace; letter-spacing: 0.08em; }
    .bp-edge { fill: none; stroke: #e2e8f0; stroke-width: 1.05; stroke-linecap: round; stroke-linejoin: round; }
    .bp-iso { fill: none; stroke: #7dd3fc; stroke-width: 1; stroke-linecap: round; stroke-linejoin: round; }
    .bp-dim line { stroke: #38bdf8; stroke-width: 0.85; }
    .bp-dim text { fill: #7dd3fc; font: 600 10px "JetBrains Mono", Consolas, monospace; }
    .bp-title-box { fill: rgba(15,23,42,0.86); stroke: #334155; stroke-width: 1; }
    .bp-title-main { fill: #f8fafc; font: 700 12px "JetBrains Mono", Consolas, monospace; }
    .bp-title-sub { fill: #94a3b8; font: 500 10px "JetBrains Mono", Consolas, monospace; }
  </style>
  <rect class="bp-bg" width="920" height="640"/>
  <rect width="920" height="640" fill="url(#bp-grid)"/>
  <rect class="bp-border" x="12" y="12" width="896" height="616" rx="6"/>
  ${viewFrames}
  <path class="bp-edge" d="${topProj.pathData}"/>
  <path class="bp-iso" d="${isoProj.pathData}"/>
  <path class="bp-edge" d="${frontProj.pathData}"/>
  <path class="bp-edge" d="${rightProj.pathData}"/>
  ${dimsSvg}
  <g transform="translate(26, 580)">
    <rect class="bp-title-box" width="868" height="38" rx="4"/>
    <text class="bp-title-main" x="14" y="23">${escapeXml(options.label)}</text>
    <text class="bp-title-sub" x="340" y="23">SIZE: ${escapeXml(fmtDim(sizeMm.x, unit))} × ${escapeXml(fmtDim(sizeMm.y, unit))} × ${escapeXml(fmtDim(sizeMm.z, unit))}</text>
    <text class="bp-title-sub" x="660" y="23">${escapeXml(triLabel)}</text>
    <text class="bp-title-sub" x="765" y="23">ORTHO · 1:1</text>
  </g>
</svg>`;
}
