import * as THREE from "three";
import { EXAMPLE_SOURCES } from "./example-sources.js";

export interface GeometryBuildParams {
  bevelScale?: number;
}

export interface GalleryPreset {
  id: string;
  name: string;
  subtitle: string;
  materialLabel: string;
  sourceFile: string;
  sourceCode: string;
  /** 可选的预生成 glTF 二进制地址（展厅模式直接载入真实 Sculta 导出的相机/灯光/顶点色） */
  glbUrl?: string;
  /** 是否支持浏览器端实时参数化倒角重建 */
  supportsBevel?: boolean;
  build: (params?: GeometryBuildParams) => THREE.Group;
}

function createRoundedRectShape(
  width: number,
  height: number,
  radius: number,
): THREE.Shape {
  const w = width / 2;
  const h = height / 2;
  const r = Math.min(radius, w, h);
  const shape = new THREE.Shape();
  shape.moveTo(-w + r, -h);
  shape.lineTo(w - r, -h);
  shape.quadraticCurveTo(w, -h, w, -h + r);
  shape.lineTo(w, h - r);
  shape.quadraticCurveTo(w, h, w - r, h);
  shape.lineTo(-w + r, h);
  shape.quadraticCurveTo(-w, h, -w, h - r);
  shape.lineTo(-w, -h + r);
  shape.quadraticCurveTo(-w, -h, -w + r, -h);
  return shape;
}

function createCirclePath(cx: number, cy: number, r: number): THREE.Path {
  const path = new THREE.Path();
  path.absarc(cx, cy, r, 0, Math.PI * 2, true);
  return path;
}

function createRingExtrude(
  outerR: number,
  innerR: number,
  depth: number,
  bevelSize = 0.7,
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outerR, 0, Math.PI * 2, false);
  if (innerR > 0) {
    shape.holes.push(createCirclePath(0, 0, innerR));
  }
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevelSize > 0,
    bevelThickness: bevelSize,
    bevelSize,
    bevelSegments: 3,
    curveSegments: 48,
  });
  geo.rotateX(-Math.PI / 2);
  return geo;
}

// 1. 拉丝不锈钢 CNC 法兰（对应 examples/flange.sculta，带中心通孔、凸台与四角沉孔）
export function buildMountingFlange(params?: {
  boreRadius?: number;
  boltRadius?: number;
  bossHeight?: number;
  bevelScale?: number;
}): THREE.Group {
  const boreR = params?.boreRadius ?? 18;
  const boltR = params?.boltRadius ?? 4.8;
  const bossH = params?.bossHeight ?? 12;
  const bevelK = Math.min(2, Math.max(0, params?.bevelScale ?? 1));

  const group = new THREE.Group();
  group.name = "CNC_Mounting_Flange";

  const steel = new THREE.MeshStandardMaterial({
    name: "brushed_steel",
    color: 0xc2ccd8,
    metalness: 0.92,
    roughness: 0.24,
  });

  const darkAccent = new THREE.MeshStandardMaterial({
    name: "oxide_collar",
    color: 0x3a4654,
    metalness: 0.85,
    roughness: 0.34,
  });

  const baseShape = createRoundedRectShape(96, 64, 10);
  baseShape.holes.push(createCirclePath(0, 0, boreR));
  for (const [x, y] of [
    [-34, -20],
    [-34, 20],
    [34, -20],
    [34, 20],
  ] as const) {
    baseShape.holes.push(createCirclePath(x, y, boltR));
  }

  const plateGeo = new THREE.ExtrudeGeometry(baseShape, {
    depth: 11,
    bevelEnabled: bevelK > 0.02,
    bevelThickness: 1.5 * bevelK,
    bevelSize: 1.5 * bevelK,
    bevelSegments: bevelK > 0.02 ? 4 : 1,
    curveSegments: 40,
  });
  plateGeo.rotateX(-Math.PI / 2);
  const plate = new THREE.Mesh(plateGeo, steel);
  plate.name = "Flange_Base_Plate";
  plate.position.y = 1.5 * bevelK;
  plate.castShadow = true;
  plate.receiveShadow = true;
  group.add(plate);

  // 中央加强凸台（带内台阶孔，剖切时清晰展现壁厚与台阶）
  const bossOuter = Math.max(boreR + 8, 24);
  const bossGeo = createRingExtrude(bossOuter, boreR, bossH, 1.0 * bevelK);
  const boss = new THREE.Mesh(bossGeo, steel);
  boss.name = "Central_Boss_Collar";
  boss.position.y = 11 + 2.5 * bevelK;
  boss.castShadow = true;
  boss.receiveShadow = true;
  group.add(boss);

  const collarGeo = createRingExtrude(
    Math.max(boreR + 4.5, 20),
    Math.max(boreR - 2, 10),
    4.5,
    0.5 * bevelK,
  );
  const collar = new THREE.Mesh(collarGeo, darkAccent);
  collar.name = "Oxide_Seal_Ring";
  collar.position.y = 11 + 3.0 * bevelK + bossH;
  collar.castShadow = true;
  collar.receiveShadow = true;
  group.add(collar);

  // 四个螺栓定位套环
  const bushingGeo = createRingExtrude(boltR + 2.6, boltR, 3.2, 0.4 * bevelK);
  const corners: ReadonlyArray<[number, number, string]> = [
    [-34, -20, "Bolt_Bushing_FL"],
    [-34, 20, "Bolt_Bushing_RL"],
    [34, -20, "Bolt_Bushing_FR"],
    [34, 20, "Bolt_Bushing_RR"],
  ];
  for (const [x, z, name] of corners) {
    const bushing = new THREE.Mesh(bushingGeo, darkAccent);
    bushing.name = name;
    bushing.position.set(x, 11 + 3.0 * bevelK, z);
    bushing.castShadow = true;
    bushing.receiveShadow = true;
    group.add(bushing);
  }

  return group;
}

// 2. 阳极氧化铝散热器 + 紫铜导热芯
function buildAnodizedHeatsink(params?: GeometryBuildParams): THREE.Group {
  const bevelK = Math.min(2, Math.max(0, params?.bevelScale ?? 1));
  const group = new THREE.Group();
  group.name = "Anodized_Heatsink";

  const alu = new THREE.MeshStandardMaterial({
    name: "anodized_aluminum",
    color: 0x3b4859,
    metalness: 0.86,
    roughness: 0.3,
  });

  const copper = new THREE.MeshStandardMaterial({
    name: "machined_copper",
    color: 0xd6845c,
    metalness: 0.94,
    roughness: 0.2,
  });

  const baseShape = createRoundedRectShape(84, 84, 6);
  baseShape.holes.push(createCirclePath(0, 0, 14));
  for (const [x, y] of [
    [-34, -34],
    [-34, 34],
    [34, -34],
    [34, 34],
  ] as const) {
    baseShape.holes.push(createCirclePath(x, y, 3.2));
  }

  const baseGeo = new THREE.ExtrudeGeometry(baseShape, {
    depth: 7,
    bevelEnabled: bevelK > 0.02,
    bevelThickness: 0.8 * bevelK,
    bevelSize: 0.8 * bevelK,
    bevelSegments: bevelK > 0.02 ? 3 : 1,
    curveSegments: 32,
  });
  baseGeo.rotateX(-Math.PI / 2);
  const base = new THREE.Mesh(baseGeo, alu);
  base.name = "Heatsink_Base_Plate";
  base.position.y = 0.8 * bevelK;
  base.castShadow = true;
  base.receiveShadow = true;
  group.add(base);

  // 11 片精密散热鳍片，中心区域按紫铜导热芯外径自动左右避让分段，杜绝穿模
  const fullSpan = 82;
  const halfSpan = fullSpan / 2;
  const coreClearR = 15.6;
  const finCount = 11;
  const fullFinGeo = new THREE.BoxGeometry(fullSpan, 24, 2.2);

  for (let i = 0; i < finCount; i++) {
    const z = -35 + i * 7;
    const tag = String(i + 1).padStart(2, "0");
    if (Math.abs(z) + 1.1 >= coreClearR) {
      const fin = new THREE.Mesh(fullFinGeo, alu);
      fin.name = `Cooling_Fin_${tag}`;
      fin.position.set(0, 20.5, z);
      fin.castShadow = true;
      fin.receiveShadow = true;
      group.add(fin);
    } else {
      const innerX = Math.sqrt(Math.max(coreClearR * coreClearR - z * z, 0)) + 0.6;
      const segLen = Math.max(halfSpan - innerX, 2);
      const segGeo = new THREE.BoxGeometry(segLen, 24, 2.2);
      const centerX = innerX + segLen / 2;
      for (const [side, suffix] of [
        [-1, "L"],
        [1, "R"],
      ] as const) {
        const seg = new THREE.Mesh(segGeo, alu);
        seg.name = `Cooling_Fin_${tag}_${suffix}`;
        seg.position.set(side * centerX, 20.5, z);
        seg.castShadow = true;
        seg.receiveShadow = true;
        group.add(seg);
      }
    }
  }

  // 中心空心紫铜均热柱（剖切可见内腔壁厚）
  const coreProfile = [
    new THREE.Vector2(9.5, 0),
    new THREE.Vector2(14.5, 0),
    new THREE.Vector2(14.5, 8.6),
    new THREE.Vector2(13.2, 29),
    new THREE.Vector2(11.8, 31),
    new THREE.Vector2(9.5, 31),
    new THREE.Vector2(9.5, 18),
    new THREE.Vector2(7.5, 15),
    new THREE.Vector2(7.5, 4),
    new THREE.Vector2(9.5, 0),
  ];
  const coreGeo = new THREE.LatheGeometry(coreProfile, 48);
  const core = new THREE.Mesh(coreGeo, copper);
  core.name = "Copper_Thermal_Core";
  core.castShadow = true;
  core.receiveShadow = true;
  group.add(core);

  return group;
}

// 3. 阶梯轴承座（钛合金外壳 + 淬火钢内环）
function buildBearingHousing(params?: GeometryBuildParams): THREE.Group {
  const bevelK = Math.min(2, Math.max(0, params?.bevelScale ?? 1));
  const group = new THREE.Group();
  group.name = "Stepped_Bearing_Housing";

  const titanium = new THREE.MeshStandardMaterial({
    name: "satin_titanium",
    color: 0xb1bac4,
    metalness: 0.88,
    roughness: 0.28,
  });

  const chromeSteel = new THREE.MeshStandardMaterial({
    name: "bearing_steel",
    color: 0xe2e9f2,
    metalness: 0.96,
    roughness: 0.14,
  });

  const footShape = createRoundedRectShape(76, 76, 12);
  footShape.holes.push(createCirclePath(0, 0, 20));
  for (const [x, y] of [
    [-26, -26],
    [-26, 26],
    [26, -26],
    [26, 26],
  ] as const) {
    footShape.holes.push(createCirclePath(x, y, 4.2));
  }
  const footGeo = new THREE.ExtrudeGeometry(footShape, {
    depth: 9,
    bevelEnabled: bevelK > 0.02,
    bevelThickness: 1.2 * bevelK,
    bevelSize: 1.2 * bevelK,
    bevelSegments: bevelK > 0.02 ? 3 : 1,
    curveSegments: 36,
  });
  footGeo.rotateX(-Math.PI / 2);
  const foot = new THREE.Mesh(footGeo, titanium);
  foot.name = "Mounting_Flange_Foot";
  foot.position.y = 1.2 * bevelK;
  foot.castShadow = true;
  foot.receiveShadow = true;
  group.add(foot);

  // 回转体阶梯轴承筒（内部带轴承止口台阶与油槽）
  const bodyProfile = [
    new THREE.Vector2(20, 10),
    new THREE.Vector2(30, 10),
    new THREE.Vector2(30, 18),
    new THREE.Vector2(27.5, 20),
    new THREE.Vector2(27.5, 28),
    new THREE.Vector2(29.5, 29),
    new THREE.Vector2(29.5, 34),
    new THREE.Vector2(27, 36),
    new THREE.Vector2(27, 45),
    new THREE.Vector2(25, 47),
    new THREE.Vector2(17, 47),
    new THREE.Vector2(17, 36),
    new THREE.Vector2(15, 34),
    new THREE.Vector2(15, 24),
    new THREE.Vector2(20, 22),
    new THREE.Vector2(20, 10),
  ];
  const bodyGeo = new THREE.LatheGeometry(bodyProfile, 56);
  const body = new THREE.Mesh(bodyGeo, titanium);
  body.name = "Titanium_Housing_Body";
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // 内部高精度轴承座环
  const raceGeo = createRingExtrude(16.8, 12.2, 9.5, 0.5 * bevelK);
  const race = new THREE.Mesh(raceGeo, chromeSteel);
  race.name = "Hardened_Inner_Race";
  race.position.y = 36.2;
  race.castShadow = true;
  race.receiveShadow = true;
  group.add(race);

  return group;
}

// 4. 液压阀块（喷砂铝块 + 机加工黄铜接头）
function buildHydraulicManifold(params?: GeometryBuildParams): THREE.Group {
  const bevelK = Math.min(2, Math.max(0, params?.bevelScale ?? 1));
  const group = new THREE.Group();
  group.name = "Hydraulic_Valve_Manifold";

  const blastedAlu = new THREE.MeshStandardMaterial({
    name: "blasted_aluminum",
    color: 0xc9d2dc,
    metalness: 0.82,
    roughness: 0.34,
  });

  const brass = new THREE.MeshStandardMaterial({
    name: "machined_brass",
    color: 0xd9b563,
    metalness: 0.92,
    roughness: 0.21,
  });

  // 主阀体：带双主油道通孔与螺栓安装孔
  const blockShape = createRoundedRectShape(88, 52, 5);
  blockShape.holes.push(createCirclePath(-20, 0, 11));
  blockShape.holes.push(createCirclePath(20, 0, 11));
  for (const [x, y] of [
    [-36, -18],
    [-36, 18],
    [36, -18],
    [36, 18],
  ] as const) {
    blockShape.holes.push(createCirclePath(x, y, 3.4));
  }

  const blockGeo = new THREE.ExtrudeGeometry(blockShape, {
    depth: 38,
    bevelEnabled: bevelK > 0.02,
    bevelThickness: 1.5 * bevelK,
    bevelSize: 1.5 * bevelK,
    bevelSegments: bevelK > 0.02 ? 3 : 1,
    curveSegments: 36,
  });
  blockGeo.rotateX(-Math.PI / 2);
  const block = new THREE.Mesh(blockGeo, blastedAlu);
  block.name = "Aluminum_Valve_Body";
  block.position.y = 1.5 * bevelK;
  block.castShadow = true;
  block.receiveShadow = true;
  group.add(block);

  // 顶部双黄铜阶梯阀口套筒
  const portGeo = createRingExtrude(14.5, 9.5, 8.5, 0.7 * bevelK);
  for (const [x, name] of [
    [-20, "Brass_Port_Left"],
    [20, "Brass_Port_Right"],
  ] as const) {
    const port = new THREE.Mesh(portGeo, brass);
    port.name = name;
    port.position.set(x, 38 + 2.5 * bevelK, 0);
    port.castShadow = true;
    port.receiveShadow = true;
    group.add(port);
  }

  // 侧面六角黄铜堵头
  const hexGeo = new THREE.CylinderGeometry(7.2, 7.2, 6, 6);
  hexGeo.rotateZ(Math.PI / 2);
  for (const [side, name] of [
    [-1, "Brass_Hex_Plug_L"],
    [1, "Brass_Hex_Plug_R"],
  ] as const) {
    const plug = new THREE.Mesh(hexGeo, brass);
    plug.name = name;
    plug.position.set(side * 47, 21, 0);
    plug.castShadow = true;
    plug.receiveShadow = true;
    group.add(plug);
  }

  return group;
}

// 5. 斜齿轮-锥齿轮传动组件（离线回退几何体；浏览器展厅优先加载预生成的 public/models/gear-drive.glb）
function buildGearDriveFallback(): THREE.Group {
  const group = new THREE.Group();
  group.name = "Helical_Bevel_Gear_Drive";

  const baseMat = new THREE.MeshStandardMaterial({
    name: "oxide_base",
    color: 0x2e3847,
    metalness: 0.84,
    roughness: 0.34,
  });
  const base = new THREE.Mesh(createRingExtrude(30, 10, 6, 0.4), baseMat);
  base.name = "base";
  group.add(base);

  const helicalGeo = createRingExtrude(24, 10, 16, 0.3);
  const pos = helicalGeo.attributes.position;
  if (pos) {
    const colors = new Float32Array(pos.count * 3);
    const low = new THREE.Color(0x5c8fd6);
    const high = new THREE.Color(0xe6d6b8);
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const t = Math.min(1, Math.max(0, pos.getY(i) / 16));
      tmp.copy(low).lerp(high, t);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    helicalGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  }
  const helicalMat = new THREE.MeshStandardMaterial({
    name: "tempered_steel",
    vertexColors: true,
    metalness: 0.92,
    roughness: 0.22,
  });
  const helical = new THREE.Mesh(helicalGeo, helicalMat);
  helical.name = "helical";
  helical.position.y = 6;
  group.add(helical);

  const glowMat = new THREE.MeshStandardMaterial({
    name: "telemetry_ring",
    color: 0x1494e6,
    emissive: 0x2ed1ff,
    emissiveIntensity: 2.2,
    metalness: 0.25,
    roughness: 0.2,
  });
  const glow = new THREE.Mesh(createRingExtrude(14.5, 10.2, 2.2, 0.2), glowMat);
  glow.name = "glow_ring";
  glow.position.y = 22;
  group.add(glow);

  const brassMat = new THREE.MeshStandardMaterial({
    name: "machined_brass",
    color: 0xe0b85c,
    metalness: 0.94,
    roughness: 0.19,
  });
  const bevel = new THREE.Mesh(createRingExtrude(18, 6, 5.6, 0.4), brassMat);
  bevel.name = "bevel";
  bevel.position.y = 24.2;
  group.add(bevel);

  const chromeMat = new THREE.MeshStandardMaterial({
    name: "chrome_shaft",
    color: 0xe0e8f5,
    metalness: 0.96,
    roughness: 0.14,
  });
  const shaft = new THREE.Mesh(createRingExtrude(5.8, 2.6, 36, 0.3), chromeMat);
  shaft.name = "shaft";
  group.add(shaft);

  return group;
}

export const GALLERY_PRESETS: readonly GalleryPreset[] = [
  {
    id: "gear-drive",
    name: "Helical-Bevel Gear Drive",
    subtitle: "60 × 60 × 36 mm · Cams, lights & vcolor",
    materialLabel: "v0.4.8 Showcase",
    sourceFile: "gear-drive.sculta",
    sourceCode: EXAMPLE_SOURCES["gear-drive"]!,
    glbUrl: "./models/gear-drive.glb",
    supportsBevel: false,
    build: buildGearDriveFallback,
  },
  {
    id: "flange",
    name: "CNC Mounting Flange",
    subtitle: "96 × 64 × 30 mm · 4× M9 bolt holes",
    materialLabel: "Brushed Steel",
    sourceFile: "flange.sculta",
    sourceCode: EXAMPLE_SOURCES.flange!,
    supportsBevel: true,
    build: (params) => buildMountingFlange(params),
  },
  {
    id: "heatsink",
    name: "Finned Heatsink",
    subtitle: "84 × 84 × 32 mm · Hollow copper core",
    materialLabel: "Anodized Alu + Copper",
    sourceFile: "heatsink.sculta",
    sourceCode: EXAMPLE_SOURCES.heatsink!,
    supportsBevel: true,
    build: buildAnodizedHeatsink,
  },
  {
    id: "housing",
    name: "Stepped Bearing Housing",
    subtitle: "76 × 76 × 47 mm · Internal race seat",
    materialLabel: "Satin Titanium",
    sourceFile: "bearing-housing.sculta",
    sourceCode: EXAMPLE_SOURCES.housing!,
    supportsBevel: true,
    build: buildBearingHousing,
  },
  {
    id: "manifold",
    name: "Hydraulic Valve Block",
    subtitle: "88 × 52 × 49 mm · Dual cross-bores",
    materialLabel: "Blasted Alu + Brass",
    sourceFile: "valve-block.sculta",
    sourceCode: EXAMPLE_SOURCES.manifold!,
    supportsBevel: true,
    build: buildHydraulicManifold,
  },
];
