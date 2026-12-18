import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  clampRatio,
  computeAxisPlaneSpec,
  SectionSlicer,
  type SliceBounds,
} from "../src/slicer/slicer.js";
import { disposeObject3D } from "../src/viewport/disposal.js";
import { GALLERY_PRESETS } from "../src/viewport/presets.js";

describe("SectionSlicer plane mathematics & material sync", () => {
  const bounds: SliceBounds = {
    min: [-48, 0, -32],
    max: [48, 30, 32],
  };

  it("clamps ratio bounds and computes signed normals/constants for flip states", () => {
    expect(clampRatio(-0.5)).toBe(0);
    expect(clampRatio(1.8)).toBe(1);
    expect(clampRatio(Number.NaN)).toBe(0.5);

    const zMid = computeAxisPlaneSpec(
      "z",
      { enabled: true, ratio: 0.5, flipped: false },
      bounds,
    );
    expect(zMid.normal).toEqual([0, 0, -1]);
    expect(zMid.position).toBeCloseTo(0, 5);
    expect(zMid.constant).toBeCloseTo(0, 5);

    // 非翻转保留 <= position 一侧，翻转保留 >= position 一侧
    const ySlice = computeAxisPlaneSpec(
      "y",
      { enabled: true, ratio: 0.5, flipped: false },
      bounds,
    );
    const yFlipped = computeAxisPlaneSpec(
      "y",
      { enabled: true, ratio: 0.5, flipped: true },
      bounds,
    );
    expect(ySlice.position).toBeCloseTo(15, 5);
    expect(ySlice.normal).toEqual([0, -1, 0]);
    expect(ySlice.constant).toBeCloseTo(15, 5);
    expect(yFlipped.normal).toEqual([0, 1, 0]);
    expect(yFlipped.constant).toBeCloseTo(-15, 5);

    // 验证 Three.js 平面方程符号：点 (0, 5, 0) 应被非翻转保留、被翻转裁掉
    const plane = new THREE.Plane(
      new THREE.Vector3(...ySlice.normal),
      ySlice.constant,
    );
    const flippedPlane = new THREE.Plane(
      new THREE.Vector3(...yFlipped.normal),
      yFlipped.constant,
    );
    expect(plane.distanceToPoint(new THREE.Vector3(0, 5, 0))).toBeGreaterThan(0);
    expect(plane.distanceToPoint(new THREE.Vector3(0, 25, 0))).toBeLessThan(0);
    expect(flippedPlane.distanceToPoint(new THREE.Vector3(0, 25, 0))).toBeGreaterThan(0);
    expect(flippedPlane.distanceToPoint(new THREE.Vector3(0, 5, 0))).toBeLessThan(0);
  });

  it("updates active clipping planes on meshes and resets cleanly", () => {
    const slicer = new SectionSlicer();
    slicer.setBoundsFromBox(
      new THREE.Box3(new THREE.Vector3(-48, 0, -32), new THREE.Vector3(48, 30, 32)),
    );

    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(20, 20, 20),
      new THREE.MeshStandardMaterial(),
    );
    const group = new THREE.Group();
    group.add(mesh);

    expect(slicer.hasActiveSlice()).toBe(false);
    slicer.setAxis("z", { enabled: true, ratio: 0.25 });
    slicer.setAxis("x", { enabled: true, ratio: 0.75, flipped: true });
    expect(slicer.hasActiveSlice()).toBe(true);
    expect(slicer.getActivePlanes()).toHaveLength(2);

    slicer.applyToObject(group);
    expect(mesh.material.clippingPlanes).toHaveLength(2);
    expect(mesh.material.clipShadows).toBe(true);

    slicer.reset();
    slicer.applyToObject(group);
    expect(slicer.hasActiveSlice()).toBe(false);
    expect(mesh.material.clippingPlanes).toHaveLength(0);
    expect(mesh.material.clipShadows).toBe(false);

    disposeObject3D(group);
    slicer.dispose();
  });
});

describe("WebGL VRAM disposal hygiene", () => {
  it("disposes every geometry, material, and texture across 200 simulated hot-reloads", () => {
    let totalGeoDisposed = 0;
    let totalMatDisposed = 0;
    let totalTexDisposed = 0;

    for (let i = 0; i < 200; i++) {
      const group = new THREE.Group();
      const geo = new THREE.BoxGeometry(10 + i * 0.1, 10, 10);
      const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
      const roughTex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughnessMap: roughTex,
      });

      const geoSpy = vi.spyOn(geo, "dispose");
      const matSpy = vi.spyOn(mat, "dispose");
      const texSpy = vi.spyOn(tex, "dispose");
      const roughSpy = vi.spyOn(roughTex, "dispose");

      // 两个网格共享同一几何体与材质，确保去重后只 dispose 一次
      group.add(new THREE.Mesh(geo, mat), new THREE.Mesh(geo, mat));
      const stats = disposeObject3D(group);

      expect(stats).toEqual({ geometries: 1, materials: 1, textures: 2 });
      expect(geoSpy).toHaveBeenCalledTimes(1);
      expect(matSpy).toHaveBeenCalledTimes(1);
      expect(texSpy).toHaveBeenCalledTimes(1);
      expect(roughSpy).toHaveBeenCalledTimes(1);
      expect(group.children).toHaveLength(0);

      totalGeoDisposed += stats.geometries;
      totalMatDisposed += stats.materials;
      totalTexDisposed += stats.textures;
    }

    expect(totalGeoDisposed).toBe(200);
    expect(totalMatDisposed).toBe(200);
    expect(totalTexDisposed).toBe(400);
  });

  it("builds and cleanly disposes all 4 built-in metallic gallery presets", () => {
    expect(GALLERY_PRESETS).toHaveLength(4);
    for (const preset of GALLERY_PRESETS) {
      const root = preset.build();
      const box = new THREE.Box3().setFromObject(root);
      expect(box.isEmpty()).toBe(false);
      const stats = disposeObject3D(root);
      expect(stats.geometries).toBeGreaterThan(0);
      expect(stats.materials).toBeGreaterThan(0);
    }
  });
});
