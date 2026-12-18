import * as THREE from "three";
import { disposeObject3D } from "../viewport/disposal.js";

export type SliceAxis = "x" | "y" | "z";

export interface AxisSliceState {
  enabled: boolean;
  /** 归一化位置 [0, 1]，对应包围盒最小到最大坐标 */
  ratio: number;
  /** false 保留 <= 切面一侧，true 保留 >= 切面一侧 */
  flipped: boolean;
}

export type SlicerState = Record<SliceAxis, AxisSliceState>;

export interface PlaneSpec {
  normal: [number, number, number];
  constant: number;
  position: number;
}

export interface SliceBounds {
  min: [number, number, number];
  max: [number, number, number];
}

const AXES: readonly SliceAxis[] = ["x", "y", "z"];

const AXIS_INDEX: Record<SliceAxis, 0 | 1 | 2> = {
  x: 0,
  y: 1,
  z: 2,
};

const AXIS_COLORS: Record<SliceAxis, number> = {
  x: 0xf97316,
  y: 0x22c55e,
  z: 0x38bdf8,
};

export function createDefaultSlicerState(): SlicerState {
  return {
    x: { enabled: false, ratio: 0.5, flipped: false },
    y: { enabled: false, ratio: 0.5, flipped: false },
    z: { enabled: false, ratio: 0.5, flipped: false },
  };
}

export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.min(1, Math.max(0, ratio));
}

// 计算硬件裁剪平面方程（normal · p + constant >= 0 保留），边缘预留微小余量避免边界 Z-fighting
export function computeAxisPlaneSpec(
  axis: SliceAxis,
  state: AxisSliceState,
  bounds: SliceBounds,
): PlaneSpec {
  const idx = AXIS_INDEX[axis];
  const minVal = bounds.min[idx];
  const maxVal = bounds.max[idx];
  const span = Math.max(0, maxVal - minVal);
  const margin = Math.max(span * 0.008, 0.02);
  const clamped = clampRatio(state.ratio);
  const start = minVal - margin;
  const end = maxVal + margin;
  const position = start + clamped * (end - start);

  const normal: [number, number, number] = [0, 0, 0];
  normal[idx] = state.flipped ? 1 : -1;
  const constant = state.flipped ? -position : position;

  return { normal, constant, position };
}

export class SectionSlicer {
  private readonly state: SlicerState = createDefaultSlicerState();
  private readonly planes: Record<SliceAxis, THREE.Plane> = {
    x: new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0),
    y: new THREE.Plane(new THREE.Vector3(0, -1, 0), 0),
    z: new THREE.Plane(new THREE.Vector3(0, 0, -1), 0),
  };
  private bounds: SliceBounds = {
    min: [-50, 0, -50],
    max: [50, 50, 50],
  };

  readonly helperGroup = new THREE.Group();
  private readonly guides: Record<SliceAxis, THREE.Group>;
  private readonly onChange: (() => void) | undefined;

  constructor(onChange?: () => void) {
    this.onChange = onChange;
    this.helperGroup.name = "SectionSlicerHelpers";
    this.guides = {
      x: this.createAxisGuide("x"),
      y: this.createAxisGuide("y"),
      z: this.createAxisGuide("z"),
    };
    this.helperGroup.add(this.guides.x, this.guides.y, this.guides.z);
    this.syncPlanesAndGuides();
  }

  getState(): SlicerState {
    return {
      x: { ...this.state.x },
      y: { ...this.state.y },
      z: { ...this.state.z },
    };
  }

  getBounds(): SliceBounds {
    return {
      min: [...this.bounds.min],
      max: [...this.bounds.max],
    };
  }

  hasActiveSlice(): boolean {
    return this.state.x.enabled || this.state.y.enabled || this.state.z.enabled;
  }

  getActivePlanes(): THREE.Plane[] {
    const active: THREE.Plane[] = [];
    for (const axis of AXES) {
      if (this.state[axis].enabled) {
        active.push(this.planes[axis]);
      }
    }
    return active;
  }

  getAxisPosition(axis: SliceAxis): number {
    return computeAxisPlaneSpec(axis, this.state[axis], this.bounds).position;
  }

  setBoundsFromBox(box: THREE.Box3): void {
    if (box.isEmpty()) return;
    this.bounds = {
      min: [box.min.x, box.min.y, box.min.z],
      max: [box.max.x, box.max.y, box.max.z],
    };
    this.syncPlanesAndGuides();
  }

  setAxis(axis: SliceAxis, patch: Partial<AxisSliceState>): void {
    const target = this.state[axis];
    if (patch.enabled !== undefined) target.enabled = patch.enabled;
    if (patch.ratio !== undefined) target.ratio = clampRatio(patch.ratio);
    if (patch.flipped !== undefined) target.flipped = patch.flipped;
    this.syncPlanesAndGuides();
    this.onChange?.();
  }

  toggleAxis(axis: SliceAxis): boolean {
    const next = !this.state[axis].enabled;
    this.setAxis(axis, { enabled: next });
    return next;
  }

  flipAxis(axis: SliceAxis): boolean {
    const next = !this.state[axis].flipped;
    this.setAxis(axis, { flipped: next });
    return next;
  }

  reset(): void {
    const defaults = createDefaultSlicerState();
    for (const axis of AXES) {
      this.state[axis] = defaults[axis];
    }
    this.syncPlanesAndGuides();
    this.onChange?.();
  }

  applyToObject(root: THREE.Object3D): void {
    const activePlanes = this.getActivePlanes();
    root.traverse((obj) => {
      const mat = (obj as { material?: unknown }).material;
      const list = Array.isArray(mat) ? mat : mat ? [mat] : [];
      for (const item of list) {
        if (!(item instanceof THREE.Material)) continue;
        item.clippingPlanes = activePlanes;
        item.clipShadows = activePlanes.length > 0;
        item.needsUpdate = true;
      }
    });
  }

  dispose(): void {
    disposeObject3D(this.helperGroup);
  }

  private createAxisGuide(axis: SliceAxis): THREE.Group {
    const group = new THREE.Group();
    group.name = `SliceGuide-${axis}`;
    group.visible = false;

    const color = AXIS_COLORS[axis];
    const planeGeo = new THREE.PlaneGeometry(1, 1);
    const fillMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.08,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const fillMesh = new THREE.Mesh(planeGeo, fillMat);
    fillMesh.renderOrder = 2;

    const edgesGeo = new THREE.EdgesGeometry(planeGeo);
    const borderMat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
    });
    const border = new THREE.LineSegments(edgesGeo, borderMat);
    border.renderOrder = 3;

    group.add(fillMesh, border);

    if (axis === "x") {
      group.rotation.y = Math.PI / 2;
    } else if (axis === "y") {
      group.rotation.x = Math.PI / 2;
    }
    return group;
  }

  private syncPlanesAndGuides(): void {
    const cx = (this.bounds.min[0] + this.bounds.max[0]) / 2;
    const cy = (this.bounds.min[1] + this.bounds.max[1]) / 2;
    const cz = (this.bounds.min[2] + this.bounds.max[2]) / 2;
    const sx = Math.max(this.bounds.max[0] - this.bounds.min[0], 1) * 1.18;
    const sy = Math.max(this.bounds.max[1] - this.bounds.min[1], 1) * 1.18;
    const sz = Math.max(this.bounds.max[2] - this.bounds.min[2], 1) * 1.18;

    for (const axis of AXES) {
      const spec = computeAxisPlaneSpec(axis, this.state[axis], this.bounds);
      this.planes[axis].normal.set(spec.normal[0], spec.normal[1], spec.normal[2]);
      this.planes[axis].constant = spec.constant;

      const guide = this.guides[axis];
      guide.visible = this.state[axis].enabled;
      if (axis === "x") {
        guide.position.set(spec.position, cy, cz);
        guide.scale.set(sz, sy, 1);
      } else if (axis === "y") {
        guide.position.set(cx, spec.position, cz);
        guide.scale.set(sx, sz, 1);
      } else {
        guide.position.set(cx, cy, spec.position);
        guide.scale.set(sx, sy, 1);
      }
    }
  }
}
