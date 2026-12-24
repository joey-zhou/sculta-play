import * as THREE from "three";

export type LightingMode = "studio" | "scene";

export interface EmbeddedCameraInfo {
  id: string;
  name: string;
  type: "perspective" | "orthographic";
  fov?: number;
  near: number;
  far: number;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  target: [number, number, number];
}

export interface MaterialFidelitySummary {
  vertexColorMeshes: number;
  emissiveMapMaterials: number;
  emissiveMaterials: number;
}

// 修正 v0.4.8 GLB 材质特性：确保 COLOR_0 启用 vertexColors、emissiveMap 走 sRGB 且不被零因子遮蔽
export function normalizeMaterialFidelity(
  root: THREE.Object3D,
): MaterialFidelitySummary {
  let vertexColorMeshes = 0;
  const seenEmissiveMaps = new Set<THREE.Material>();
  const seenEmissive = new Set<THREE.Material>();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const hasVertexColor = Boolean(obj.geometry.attributes.color);
    if (hasVertexColor) vertexColorMeshes += 1;

    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      let dirty = false;

      if (hasVertexColor && "vertexColors" in mat && !mat.vertexColors) {
        mat.vertexColors = true;
        dirty = true;
      }

      if (mat instanceof THREE.MeshStandardMaterial) {
        if (mat.emissiveMap) {
          seenEmissiveMaps.add(mat);
          if (mat.emissiveMap.colorSpace !== THREE.SRGBColorSpace) {
            mat.emissiveMap.colorSpace = THREE.SRGBColorSpace;
            mat.emissiveMap.needsUpdate = true;
          }
          // glTF 省略 emissiveFactor 时默认为黑色，会乘零吞掉整张发光贴图
          if (
            mat.emissive.r === 0 &&
            mat.emissive.g === 0 &&
            mat.emissive.b === 0
          ) {
            mat.emissive.setHex(0xffffff);
            dirty = true;
          }
          if (mat.emissiveIntensity <= 0) {
            mat.emissiveIntensity = 1;
            dirty = true;
          }
        }
        if (
          mat.emissiveMap ||
          mat.emissive.r > 0 ||
          mat.emissive.g > 0 ||
          mat.emissive.b > 0
        ) {
          seenEmissive.add(mat);
        }
      }

      if (dirty) {
        mat.needsUpdate = true;
      }
    }
  });

  return {
    vertexColorMeshes,
    emissiveMapMaterials: seenEmissiveMaps.size,
    emissiveMaterials: seenEmissive.size,
  };
}

// 从已挂载的 GLB 场景树中提取内嵌相机节点，并沿视轴推算 OrbitControls 合理聚焦点
export function extractEmbeddedCameras(
  root: THREE.Object3D,
  bounds: THREE.Box3,
  extraCameras: readonly THREE.Camera[] = [],
): EmbeddedCameraInfo[] {
  root.updateMatrixWorld(true);
  const found: Array<THREE.PerspectiveCamera | THREE.OrthographicCamera> = [];
  const seen = new Set<THREE.Camera>();

  root.traverse((obj) => {
    if (obj instanceof THREE.PerspectiveCamera || obj instanceof THREE.OrthographicCamera) {
      if (!seen.has(obj)) {
        seen.add(obj);
        found.push(obj);
      }
    }
  });
  for (const cam of extraCameras) {
    if (
      (cam instanceof THREE.PerspectiveCamera || cam instanceof THREE.OrthographicCamera) &&
      !seen.has(cam)
    ) {
      seen.add(cam);
      found.push(cam);
    }
  }

  const center = bounds.isEmpty()
    ? new THREE.Vector3()
    : bounds.getCenter(new THREE.Vector3());
  const size = bounds.isEmpty()
    ? new THREE.Vector3(1, 1, 1)
    : bounds.getSize(new THREE.Vector3());
  const fallbackDist = Math.max(size.length() * 1.1, 0.05);

  const worldPos = new THREE.Vector3();
  const worldQuat = new THREE.Quaternion();
  const worldScale = new THREE.Vector3();
  const forward = new THREE.Vector3();

  return found.map((cam, idx) => {
    cam.updateMatrixWorld(true);
    cam.matrixWorld.decompose(worldPos, worldQuat, worldScale);
    forward.set(0, 0, -1).applyQuaternion(worldQuat).normalize();

    const toCenter = center.clone().sub(worldPos);
    const projected = toCenter.dot(forward);
    const focusDist = projected > 1e-4 ? projected : fallbackDist;
    const target = worldPos.clone().addScaledVector(forward, focusDist);

    const rawName =
      cam.name?.trim() ||
      (cam.parent && cam.parent !== root ? cam.parent.name?.trim() : "") ||
      `Camera ${idx + 1}`;

    const info: EmbeddedCameraInfo = {
      id: `cam-${idx}`,
      name: rawName,
      type: cam instanceof THREE.OrthographicCamera ? "orthographic" : "perspective",
      ...(cam instanceof THREE.PerspectiveCamera ? { fov: cam.fov } : {}),
      near: cam.near,
      far: cam.far,
      position: [worldPos.x, worldPos.y, worldPos.z],
      quaternion: [worldQuat.x, worldQuat.y, worldQuat.z, worldQuat.w],
      target: [target.x, target.y, target.z],
    };
    return info;
  });
}

export function extractEmbeddedLights(root: THREE.Object3D): THREE.Light[] {
  const lights: THREE.Light[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Light) {
      lights.push(obj);
    }
  });
  return lights;
}

// 切换「工作室 HDRI / 场景原生光」；无内嵌灯光时自动回落至 studio 避免黑屏
export function applyLightingMode(
  requested: LightingMode,
  studioLights: readonly THREE.Light[],
  scene: THREE.Scene,
  embeddedLights: readonly THREE.Light[],
): LightingMode {
  const effective: LightingMode =
    requested === "scene" && embeddedLights.length > 0 ? "scene" : "studio";

  const useStudio = effective === "studio";
  for (const light of studioLights) {
    light.visible = useStudio;
  }
  for (const light of embeddedLights) {
    light.visible = !useStudio;
  }

  // 场景原生光模式下保留低强度环境反射，避免高金属度曲面背光处死黑
  scene.environmentIntensity = useStudio ? 1.0 : 0.22;
  return effective;
}
