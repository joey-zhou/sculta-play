import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

export type EnvPreset = "softbox" | "studio" | "contrast";

export interface EnvPresetMeta {
  id: EnvPreset;
  label: string;
  description: string;
}

export const ENV_PRESETS: readonly EnvPresetMeta[] = [
  { id: "softbox", label: "Softbox", description: "Calibrated studio softbox panels" },
  { id: "studio", label: "Room", description: "Neutral architectural room HDRI" },
  { id: "contrast", label: "Contrast", description: "High-contrast dark-room strips" },
];

function addLightCard(
  scene: THREE.Scene,
  width: number,
  height: number,
  color: number,
  intensity: number,
  position: [number, number, number],
  lookAt: [number, number, number] = [0, 0, 0],
): void {
  const geo = new THREE.PlaneGeometry(width, height);
  const mat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(color).multiplyScalar(intensity),
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(...position);
  mesh.lookAt(...lookAt);
  scene.add(mesh);
}

// 构建纯 Three.js 程序化环境场景，零外部 HDRI 依赖即可切换 Softbox / Room / Contrast 反射风格
export function buildEnvironmentScene(preset: EnvPreset): THREE.Scene {
  if (preset === "studio") {
    return new RoomEnvironment();
  }

  const scene = new THREE.Scene();

  if (preset === "softbox") {
    // 柔和摄影棚围墙底光，确保高金属度曲面暗部过渡自然不断层
    const shell = new THREE.Mesh(
      new THREE.SphereGeometry(28, 24, 16),
      new THREE.MeshBasicMaterial({
        color: 0x262f3d,
        side: THREE.BackSide,
      }),
    );
    scene.add(shell);

    // 顶置主柔光箱 + 右前暖白主面板 + 左后冷蓝轮廓灯条 + 地面漫反射板
    addLightCard(scene, 20, 12, 0xffffff, 2.8, [0, 14, 0], [0, 0, 0]);
    addLightCard(scene, 14, 9, 0xfff5e4, 3.6, [13, 6.5, 11], [0, 0, 0]);
    addLightCard(scene, 10, 12, 0xbae6fd, 2.7, [-14, 5.5, -10], [0, 0, 0]);
    addLightCard(scene, 18, 4.5, 0xe2e8f0, 1.5, [-11, 2.5, 12], [0, 0, 0]);
    addLightCard(scene, 24, 24, 0x334155, 0.85, [0, -10, 0], [0, 0, 0]);
    return scene;
  }

  // Contrast：暗棚窄灯带高光，突出 CNC 倒角、硬边与阳极氧化质感
  const darkShell = new THREE.Mesh(
    new THREE.SphereGeometry(28, 24, 16),
    new THREE.MeshBasicMaterial({
      color: 0x0b0f16,
      side: THREE.BackSide,
    }),
  );
  scene.add(darkShell);

  addLightCard(scene, 22, 3.2, 0xffffff, 5.2, [0, 13, 2], [0, 0, 0]);
  addLightCard(scene, 4.2, 13, 0xfff4df, 6.0, [13, 4.5, 10], [0, 0, 0]);
  addLightCard(scene, 3.4, 14, 0x7dd3fc, 4.4, [-13, 5, -9], [0, 0, 0]);
  addLightCard(scene, 14, 2.0, 0xe2e8f0, 2.1, [-6, 1.5, 14], [0, 0, 0]);
  addLightCard(scene, 18, 18, 0x1e293b, 0.45, [0, -10, 0], [0, 0, 0]);
  return scene;
}

export function disposeEnvironmentScene(scene: THREE.Scene): void {
  scene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        m.dispose();
      }
    }
  });
  scene.clear();
}

export function bakeEnvironmentTexture(
  renderer: THREE.WebGLRenderer,
  preset: EnvPreset,
): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = buildEnvironmentScene(preset);
  try {
    const blur = preset === "contrast" ? 0.018 : preset === "softbox" ? 0.032 : 0.04;
    return pmrem.fromScene(envScene, blur);
  } finally {
    disposeEnvironmentScene(envScene);
    pmrem.dispose();
  }
}
