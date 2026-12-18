import * as THREE from "three";

export interface SectionContourResult {
  positions: Float32Array;
  segmentCount: number;
  /** 切面二维跨度 [spanU, spanV]（单位与模型一致，默认 mm） */
  span2d: [number, number] | null;
}

const PLANE_EPS = 1e-5;
const DEDUP_EPS_SQ = 1e-8;

// 求取模型所有三角面与裁剪平面的精确交线段，用于高亮剖面边缘（孔位、薄壁、阶梯腔）
export function extractSectionContours(
  root: THREE.Object3D,
  plane: THREE.Plane,
  maxTriangles = 160_000,
): SectionContourResult {
  root.updateMatrixWorld(true);

  const nx = plane.normal.x;
  const ny = plane.normal.y;
  const nz = plane.normal.z;
  const c = plane.constant;

  // 判断平面主法向轴，用于计算切面二维跨度
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  const dropAxis: 0 | 1 | 2 = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;

  const coords: number[] = [];
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let processedTris = 0;

  const recordSpan = (px: number, py: number, pz: number): void => {
    const u = dropAxis === 0 ? pz : px;
    const v = dropAxis === 1 ? pz : py;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  };

  const ptsX = [0, 0, 0];
  const ptsY = [0, 0, 0];
  const ptsZ = [0, 0, 0];

  const pushUniquePoint = (
    count: number,
    px: number,
    py: number,
    pz: number,
  ): number => {
    for (let i = 0; i < count; i++) {
      const dx = px - ptsX[i]!;
      const dy = py - ptsY[i]!;
      const dz = pz - ptsZ[i]!;
      if (dx * dx + dy * dy + dz * dz <= DEDUP_EPS_SQ) {
        return count;
      }
    }
    if (count < 3) {
      ptsX[count] = px;
      ptsY[count] = py;
      ptsZ[count] = pz;
      return count + 1;
    }
    return count;
  };

  const intersectEdge = (
    count: number,
    ax0: number,
    ay0: number,
    az0: number,
    da: number,
    bx0: number,
    by0: number,
    bz0: number,
    db: number,
  ): number => {
    const aOn = Math.abs(da) <= PLANE_EPS;
    const bOn = Math.abs(db) <= PLANE_EPS;
    if (aOn) count = pushUniquePoint(count, ax0, ay0, az0);
    if (bOn) count = pushUniquePoint(count, bx0, by0, bz0);
    if (aOn || bOn) return count;
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const t = da / (da - db);
      return pushUniquePoint(
        count,
        ax0 + (bx0 - ax0) * t,
        ay0 + (by0 - ay0) * t,
        az0 + (bz0 - az0) * t,
      );
    }
    return count;
  };

  root.traverse((obj) => {
    if (processedTris >= maxTriangles) return;
    if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
    const pos = obj.geometry.attributes.position;
    if (!pos) return;

    const index = obj.geometry.index;
    const triTotal = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
    const mat = obj.matrixWorld;

    for (let t = 0; t < triTotal; t++) {
      if (processedTris >= maxTriangles) break;
      processedTris += 1;

      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

      v0.fromBufferAttribute(pos, i0).applyMatrix4(mat);
      v1.fromBufferAttribute(pos, i1).applyMatrix4(mat);
      v2.fromBufferAttribute(pos, i2).applyMatrix4(mat);

      const d0 = nx * v0.x + ny * v0.y + nz * v0.z + c;
      const d1 = nx * v1.x + ny * v1.y + nz * v1.z + c;
      const d2 = nx * v2.x + ny * v2.y + nz * v2.z + c;

      if (
        (d0 > PLANE_EPS && d1 > PLANE_EPS && d2 > PLANE_EPS) ||
        (d0 < -PLANE_EPS && d1 < -PLANE_EPS && d2 < -PLANE_EPS)
      ) {
        continue;
      }

      let count = 0;
      count = intersectEdge(count, v0.x, v0.y, v0.z, d0, v1.x, v1.y, v1.z, d1);
      count = intersectEdge(count, v1.x, v1.y, v1.z, d1, v2.x, v2.y, v2.z, d2);
      count = intersectEdge(count, v2.x, v2.y, v2.z, d2, v0.x, v0.y, v0.z, d0);

      if (count >= 2) {
        // 沿保留侧法向极微小抬升，避免交线与剖切网格表面发生 Z-fighting
        const offX = nx * 0.04;
        const offY = ny * 0.04;
        const offZ = nz * 0.04;
        const xA = ptsX[0]! + offX;
        const yA = ptsY[0]! + offY;
        const zA = ptsZ[0]! + offZ;
        const xB = ptsX[1]! + offX;
        const yB = ptsY[1]! + offY;
        const zB = ptsZ[1]! + offZ;

        coords.push(xA, yA, zA, xB, yB, zB);
        recordSpan(ptsX[0]!, ptsY[0]!, ptsZ[0]!);
        recordSpan(ptsX[1]!, ptsY[1]!, ptsZ[1]!);
      }
    }
  });

  const segmentCount = coords.length / 6;
  const span2d: [number, number] | null =
    segmentCount > 0 && Number.isFinite(minU) && Number.isFinite(minV)
      ? [Math.max(0, maxU - minU), Math.max(0, maxV - minV)]
      : null;

  return {
    positions: new Float32Array(coords),
    segmentCount,
    span2d,
  };
}
