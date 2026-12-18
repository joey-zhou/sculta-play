import * as THREE from "three";

export interface DisposalStats {
  geometries: number;
  materials: number;
  textures: number;
}

const TEXTURE_SLOTS = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "aoMap",
  "emissiveMap",
  "bumpMap",
  "alphaMap",
  "envMap",
  "lightMap",
  "clearcoatMap",
  "clearcoatNormalMap",
  "clearcoatRoughnessMap",
  "displacementMap",
  "sheenColorMap",
  "sheenRoughnessMap",
  "specularMap",
  "specularIntensityMap",
  "specularColorMap",
  "thicknessMap",
  "transmissionMap",
  "iridescenceMap",
  "iridescenceThicknessMap",
] as const;

// 严格递归释放 Object3D 子树内所有几何体、材质与贴图，避免连续热重载造成 WebGL 显存泄漏
export function disposeObject3D(root: THREE.Object3D): DisposalStats {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const geom = (obj as { geometry?: unknown }).geometry;
    if (geom instanceof THREE.BufferGeometry) {
      geometries.add(geom);
    }

    const mat = (obj as { material?: unknown }).material;
    const matList = Array.isArray(mat) ? mat : mat ? [mat] : [];
    for (const item of matList) {
      if (!(item instanceof THREE.Material)) continue;
      materials.add(item);
      const record = item as unknown as Record<string, unknown>;
      for (const slot of TEXTURE_SLOTS) {
        const value = record[slot];
        if (value instanceof THREE.Texture) {
          textures.add(value);
        }
      }
    }
  });

  for (const tex of textures) {
    tex.dispose();
  }
  for (const mat of materials) {
    mat.dispose();
  }
  for (const geom of geometries) {
    geom.dispose();
  }

  root.clear();

  return {
    geometries: geometries.size,
    materials: materials.size,
    textures: textures.size,
  };
}
