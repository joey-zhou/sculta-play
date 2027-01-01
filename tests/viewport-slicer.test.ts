import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  clampRatio,
  computeAxisPlaneSpec,
  extractSectionContours,
  SectionSlicer,
  type SliceBounds,
} from "../src/slicer/index.js";
import { disposeObject3D } from "../src/viewport/disposal.js";
import {
  buildEnvironmentScene,
  disposeEnvironmentScene,
  ENV_PRESETS,
} from "../src/viewport/environment.js";
import { resolveParametricMaterial } from "../src/viewport/parametric.js";
import { GALLERY_PRESETS } from "../src/viewport/presets.js";
import {
  applyLightingMode,
  extractEmbeddedCameras,
  extractEmbeddedLights,
  normalizeMaterialFidelity,
} from "../src/viewport/scene-nodes.js";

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

  it("extracts exact geometric cross-section contour segments and 2D span from sliced meshes", () => {
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(40, 20, 10),
      new THREE.MeshStandardMaterial(),
    );
    const group = new THREE.Group();
    group.add(box);

    // Z=0 平面垂直切开 40x20x10 立方体，应得到精确的 40x20 截面矩形边界
    const midPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    const hit = extractSectionContours(group, midPlane);
    expect(hit.segmentCount).toBeGreaterThanOrEqual(4);
    expect(hit.span2d?.[0]).toBeCloseTo(40, 3);
    expect(hit.span2d?.[1]).toBeCloseTo(20, 3);

    // 切面完全位于模型外部时交线段数为 0
    const missPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), -50);
    const miss = extractSectionContours(group, missPlane);
    expect(miss.segmentCount).toBe(0);
    expect(miss.span2d).toBeNull();

    // 验证 SectionSlicer 轮廓更新与重置释放
    const slicer = new SectionSlicer();
    slicer.setBoundsFromBox(new THREE.Box3().setFromObject(group));
    slicer.setAxis("z", { enabled: true, ratio: 0.5 });
    slicer.updateContoursFromModel(group);
    expect(slicer.getContourMetrics("z").segmentCount).toBeGreaterThanOrEqual(4);
    slicer.reset();
    expect(slicer.getContourMetrics("z").segmentCount).toBe(0);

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

  it("builds and cleanly disposes all 5 built-in metallic gallery presets", () => {
    expect(GALLERY_PRESETS).toHaveLength(5);
    expect(GALLERY_PRESETS[0]?.id).toBe("gear-drive");
    for (const preset of GALLERY_PRESETS) {
      expect(preset.sourceCode.length).toBeGreaterThan(20);
      const root = preset.build();
      const box = new THREE.Box3().setFromObject(root);
      expect(box.isEmpty()).toBe(false);
      const stats = disposeObject3D(root);
      expect(stats.geometries).toBeGreaterThan(0);
      expect(stats.materials).toBeGreaterThan(0);
    }
  });

  it("normalizes vertexColors/emissiveMap materials and disposes emissiveMap + embedded light shadows", () => {
    const group = new THREE.Group();

    const vcGeo = new THREE.BoxGeometry(10, 10, 10);
    const count = vcGeo.attributes.position.count;
    vcGeo.setAttribute(
      "color",
      new THREE.BufferAttribute(new Float32Array(count * 3).fill(0.8), 3),
    );
    const vcMat = new THREE.MeshStandardMaterial({ vertexColors: false });
    group.add(new THREE.Mesh(vcGeo, vcMat));

    const emissiveTex = new THREE.DataTexture(new Uint8Array([0, 255, 255, 255]), 1, 1);
    emissiveTex.colorSpace = THREE.NoColorSpace;
    const emissiveMat = new THREE.MeshStandardMaterial({
      color: 0x111111,
      emissive: 0x000000,
      emissiveIntensity: 0,
      emissiveMap: emissiveTex,
    });
    group.add(new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4), emissiveMat));

    const summary = normalizeMaterialFidelity(group);
    expect(summary).toEqual({
      vertexColorMeshes: 1,
      emissiveMapMaterials: 1,
      emissiveMaterials: 1,
    });
    expect(vcMat.vertexColors).toBe(true);
    expect(emissiveTex.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(emissiveMat.emissive.getHex()).toBe(0xffffff);
    expect(emissiveMat.emissiveIntensity).toBe(1);

    const pointLight = new THREE.PointLight(0xffcc88, 0.25);
    const fakeShadowMap = { dispose: vi.fn() };
    (pointLight.shadow as unknown as { map: { dispose: () => void } | null }).map =
      fakeShadowMap;
    const lightDisposeSpy = vi.spyOn(pointLight, "dispose");
    const emissiveTexSpy = vi.spyOn(emissiveTex, "dispose");
    group.add(pointLight);

    const disposed = disposeObject3D(group);
    expect(disposed).toEqual({ geometries: 2, materials: 2, textures: 1 });
    expect(emissiveTexSpy).toHaveBeenCalledTimes(1);
    expect(fakeShadowMap.dispose).toHaveBeenCalledTimes(1);
    expect(pointLight.shadow.map).toBeNull();
    expect(lightDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it("extracts embedded glTF cameras/lights and switches studio vs scene lighting safely", () => {
    const root = new THREE.Group();
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(20, 20, 20),
      new THREE.MeshStandardMaterial(),
    );
    const cam = new THREE.PerspectiveCamera(36, 1.5, 0.01, 100);
    cam.name = "Hero 3/4";
    cam.position.set(0, 0, 50);
    cam.lookAt(0, 0, 0);

    const key = new THREE.PointLight(0xffaa66, 0.4);
    key.name = "Warm Key";
    root.add(mesh, cam, key);

    const box = new THREE.Box3().setFromObject(mesh);
    const cams = extractEmbeddedCameras(root, box);
    expect(cams).toHaveLength(1);
    expect(cams[0]).toMatchObject({
      id: "cam-0",
      name: "Hero 3/4",
      type: "perspective",
      fov: 36,
    });
    expect(cams[0]!.target[2]).toBeCloseTo(0, 3);

    const lights = extractEmbeddedLights(root);
    expect(lights).toHaveLength(1);

    const scene = new THREE.Scene();
    const studioKey = new THREE.DirectionalLight(0xffffff, 1.5);
    const studioRim = new THREE.DirectionalLight(0x93c5fd, 0.7);
    const studioRig = [studioKey, studioRim];

    expect(applyLightingMode("scene", studioRig, scene, lights)).toBe("scene");
    expect(studioKey.visible).toBe(false);
    expect(key.visible).toBe(true);
    expect(scene.environmentIntensity).toBeCloseTo(0.22, 3);

    expect(applyLightingMode("studio", studioRig, scene, lights)).toBe("studio");
    expect(studioKey.visible).toBe(true);
    expect(key.visible).toBe(false);
    expect(scene.environmentIntensity).toBeCloseTo(1.0, 3);

    // 模型无内嵌灯光时请求 scene 自动回落至 studio 避免黑屏
    expect(applyLightingMode("scene", studioRig, scene, [])).toBe("studio");
    expect(studioKey.visible).toBe(true);

    disposeObject3D(root);
    studioKey.dispose();
    studioRim.dispose();
  });

  it("builds/disposes procedural Studio Softbox presets and resolves parametric materials safely", () => {
    for (const meta of ENV_PRESETS) {
      const envScene = buildEnvironmentScene(meta.id);
      expect(envScene.children.length).toBeGreaterThan(0);
      disposeEnvironmentScene(envScene);
      expect(envScene.children).toHaveLength(0);
    }

    const nativeVc = {
      colorHex: 0xffffff,
      metalness: 0.9,
      roughness: 0.25,
      vertexColors: true,
      isEmissive: false,
    };
    const brass = resolveParametricMaterial(nativeVc, {
      finish: "brass",
      metalnessOverride: 1.5,
      roughnessOverride: 0.01,
    });
    expect(brass).toEqual({
      colorHex: 0xd9b563,
      metalness: 1,
      roughness: 0.05,
      vertexColors: false,
    });

    const restored = resolveParametricMaterial(nativeVc, {
      finish: "default",
      metalnessOverride: null,
      roughnessOverride: null,
    });
    expect(restored.vertexColors).toBe(true);
    expect(restored.colorHex).toBe(0xffffff);

    const emissiveBase = {
      colorHex: 0x1494e6,
      metalness: 0.2,
      roughness: 0.2,
      vertexColors: false,
      isEmissive: true,
    };
    expect(
      resolveParametricMaterial(emissiveBase, {
        finish: "copper",
        metalnessOverride: 1,
        roughnessOverride: 0.9,
      }),
    ).toEqual({
      colorHex: 0x1494e6,
      metalness: 0.2,
      roughness: 0.2,
      vertexColors: false,
    });

    // 验证支持实时倒角重建的 4 个展厅预设在 0x / 2x 边界下均合法且可完整释放
    for (const preset of GALLERY_PRESETS.filter((p) => p.supportsBevel)) {
      for (const bevelScale of [0, 2]) {
        const built = preset.build({ bevelScale });
        expect(new THREE.Box3().setFromObject(built).isEmpty()).toBe(false);
        disposeObject3D(built);
      }
    }
  });
});
