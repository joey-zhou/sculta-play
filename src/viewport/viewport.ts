import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { SectionSlicer, type AxisSliceState, type SliceAxis, type SlicerState } from "../slicer/slicer.js";
import { disposeObject3D, type DisposalStats } from "./disposal.js";
import { bakeEnvironmentTexture, type EnvPreset } from "./environment.js";
import {
  clampParam,
  resolveParametricMaterial,
  type MaterialBaseline,
  type ParametricState,
} from "./parametric.js";
import {
  applyLightingMode,
  extractEmbeddedCameras,
  extractEmbeddedLights,
  normalizeMaterialFidelity,
  type EmbeddedCameraInfo,
  type LightingMode,
  type MaterialFidelitySummary,
} from "./scene-nodes.js";

export type CameraPresetKey = "1" | "2" | "3" | "4" | "5" | "6" | "fit";
export type ViewportTheme = "dark" | "light";
export type LengthUnit = "mm" | "m";

export interface ViewportModelStats {
  label: string;
  triCount: number;
  meshCount: number;
  bboxSize: [number, number, number];
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  /** 1 个场景坐标单位对应的毫米数（标准 glTF 2.0 米制模型为 1000，内置毫米模型为 1） */
  mmPerUnit: number;
  reloadCount: number;
  lastDisposed: DisposalStats;
  gpuGeometries: number;
  gpuTextures: number;
  embeddedCameras: EmbeddedCameraInfo[];
  embeddedLightCount: number;
  lightingMode: LightingMode;
  materialFidelity: MaterialFidelitySummary;
}

export interface ViewportTelemetry {
  fps: number;
  gpuGeometries: number;
  gpuTextures: number;
}

export interface AssemblyPartNode {
  id: string;
  name: string;
  materialName: string;
  triCount: number;
  visible: boolean;
  highlighted: boolean;
}

interface PartEntry {
  id: string;
  name: string;
  materialName: string;
  triCount: number;
  mesh: THREE.Mesh;
  edgeLine: THREE.LineSegments;
  interiorMesh: THREE.Mesh;
  highlightMesh: THREE.Mesh;
}

export interface StudioViewportOptions {
  container: HTMLElement;
  theme?: ViewportTheme;
  unit?: LengthUnit;
  onTelemetry?: (telemetry: ViewportTelemetry) => void;
  onSlicerChange?: (state: SlicerState) => void;
}

const THEME_PALETTE: Record<
  ViewportTheme,
  {
    bg: number;
    gridMajor: number;
    gridMinor: number;
    edgeColor: number;
    shadowOpacity: number;
    contactOpacity: number;
  }
> = {
  dark: {
    bg: 0x0d1117,
    gridMajor: 0x334155,
    gridMinor: 0x1e293b,
    edgeColor: 0x94a3b8,
    shadowOpacity: 0.38,
    contactOpacity: 0.56,
  },
  light: {
    bg: 0xedf1f5,
    gridMajor: 0x94a3b8,
    gridMinor: 0xcbd5e1,
    edgeColor: 0x1e293b,
    shadowOpacity: 0.18,
    contactOpacity: 0.34,
  },
};

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, size * 0.08, half, half, half);
    grad.addColorStop(0.0, "rgba(0, 0, 0, 0.78)");
    grad.addColorStop(0.45, "rgba(0, 0, 0, 0.34)");
    grad.addColorStop(0.75, "rgba(0, 0, 0, 0.08)");
    grad.addColorStop(1.0, "rgba(0, 0, 0, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export class StudioViewport {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly perspCamera: THREE.PerspectiveCamera;
  private readonly orthoCamera: THREE.OrthographicCamera;
  private activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private controls: OrbitControls;
  private envRT: THREE.WebGLRenderTarget;
  private envPreset: EnvPreset = "softbox";
  private readonly loader = new GLTFLoader();
  private readonly slicer: SectionSlicer;

  private readonly modelAnchor = new THREE.Group();
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly shadowFloor: THREE.Mesh;
  private readonly shadowMat: THREE.ShadowMaterial;
  private readonly contactShadowMesh: THREE.Mesh;
  private readonly contactShadowMat: THREE.MeshBasicMaterial;
  private readonly contactShadowTex: THREE.CanvasTexture;
  private contactShadowEnabled = true;
  private baseModelScale = new THREE.Vector3(1, 1, 1);
  private materialBaselines = new WeakMap<THREE.Material, MaterialBaseline>();
  private gridGroup: THREE.Group | null = null;
  private currentModel: THREE.Object3D | null = null;
  private edgeOverlay: THREE.Group | null = null;
  private interiorOverlay: THREE.Group | null = null;
  private highlightOverlay: THREE.Group | null = null;
  private partEntries: PartEntry[] = [];
  private highlightedPartId: string | null = null;
  private embeddedCameras: EmbeddedCameraInfo[] = [];
  private embeddedLights: THREE.Light[] = [];
  private activeEmbeddedCameraId: string | null = null;
  private lightingMode: LightingMode = "studio";
  private materialFidelity: MaterialFidelitySummary = {
    vertexColorMeshes: 0,
    emissiveMapMaterials: 0,
    emissiveMaterials: 0,
  };
  private mmPerUnit = 1;
  private currentBox = new THREE.Box3(
    new THREE.Vector3(-48, 0, -32),
    new THREE.Vector3(48, 30, 32),
  );
  private currentLabel = "";

  private theme: ViewportTheme;
  private unit: LengthUnit;
  private wireframe = false;
  private showEdges = true;
  private showGrid = true;
  private orthographic = false;
  private turntable = false;
  private hasInitialFrame = false;
  private reloadCount = 0;

  private rafId: number | null = null;
  private disposed = false;
  private frameCounter = 0;
  private lastFpsTime = performance.now();
  private lastFrameTime = performance.now();
  private readonly resizeObserver: ResizeObserver;
  private readonly onTelemetry: ((telemetry: ViewportTelemetry) => void) | undefined;

  constructor(options: StudioViewportOptions) {
    this.container = options.container;
    this.theme = options.theme ?? "dark";
    this.unit = options.unit ?? "mm";
    this.onTelemetry = options.onTelemetry;

    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.localClippingEnabled = true;

    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(THEME_PALETTE[this.theme].bg);

    // 默认采用 Studio Softbox 柔光箱反射预设，支持运行时无泄漏切换 Room / Contrast
    this.envRT = bakeEnvironmentTexture(this.renderer, this.envPreset);
    this.scene.environment = this.envRT.texture;

    // 三点工业摄影棚布光：主光投影 + 冷色轮廓补光 + 底部漫反射
    this.hemiLight = new THREE.HemisphereLight(0xf1f5f9, 0x1e293b, 0.45);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.55);
    this.keyLight.position.set(120, 180, 130);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 10;
    this.keyLight.shadow.camera.far = 600;
    this.keyLight.shadow.camera.left = -140;
    this.keyLight.shadow.camera.right = 140;
    this.keyLight.shadow.camera.top = 140;
    this.keyLight.shadow.camera.bottom = -140;
    this.keyLight.shadow.bias = -0.0004;
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x93c5fd, 0.75);
    this.rimLight.position.set(-140, 80, -110);
    this.scene.add(this.rimLight);

    const aspect = width / height;
    this.perspCamera = new THREE.PerspectiveCamera(36, aspect, 0.1, 20_000);
    this.perspCamera.position.set(115, 88, 125);

    const frustum = 90;
    this.orthoCamera = new THREE.OrthographicCamera(
      (-frustum * aspect) / 2,
      (frustum * aspect) / 2,
      frustum / 2,
      -frustum / 2,
      -10_000,
      20_000,
    );
    this.orthoCamera.position.copy(this.perspCamera.position);
    this.activeCamera = this.perspCamera;

    this.controls = this.createControls(this.activeCamera);

    this.shadowMat = new THREE.ShadowMaterial({
      opacity: THEME_PALETTE[this.theme].shadowOpacity,
    });
    const floorGeo = new THREE.PlaneGeometry(1, 1);
    floorGeo.rotateX(-Math.PI / 2);
    this.shadowFloor = new THREE.Mesh(floorGeo, this.shadowMat);
    this.shadowFloor.receiveShadow = true;
    this.shadowFloor.scale.set(2000, 1, 2000);
    this.shadowFloor.position.y = -0.05;
    this.scene.add(this.shadowFloor);

    // 地面柔化接触阴影（AO 渐变贴片），与网格开关解耦，关闭网格时仍保持物体落地质感
    this.contactShadowTex = createContactShadowTexture();
    this.contactShadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      opacity: THEME_PALETTE[this.theme].contactOpacity,
      depthWrite: false,
    });
    const aoGeo = new THREE.PlaneGeometry(1, 1);
    aoGeo.rotateX(-Math.PI / 2);
    this.contactShadowMesh = new THREE.Mesh(aoGeo, this.contactShadowMat);
    this.contactShadowMesh.renderOrder = -1;
    this.scene.add(this.contactShadowMesh);

    this.modelAnchor.name = "ModelAnchor";
    this.scene.add(this.modelAnchor);

    this.slicer = new SectionSlicer(() => {
      this.syncSlicingOnCurrentModel();
      options.onSlicerChange?.(this.slicer.getState());
    });
    this.scene.add(this.slicer.helperGroup);

    this.rebuildGrid();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.startLoop();
  }

  getSlicer(): SectionSlicer {
    return this.slicer;
  }

  getCurrentModel(): THREE.Object3D | null {
    return this.currentModel;
  }

  getMmPerUnit(): number {
    return this.mmPerUnit;
  }

  getCanvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  isTurntableEnabled(): boolean {
    return this.turntable;
  }

  renderOnce(): void {
    this.controls.update();
    this.renderer.render(this.scene, this.activeCamera);
  }

  orbitCameraBy(deltaAngleRad: number): void {
    const center = this.controls.target;
    const offset = this.activeCamera.position.clone().sub(center);
    offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), deltaAngleRad);
    this.activeCamera.position.copy(center).add(offset);
    this.controls.update();
  }

  restoreCameraSnapshot(snapshot: {
    position: [number, number, number];
    target: [number, number, number];
  }): void {
    this.activeCamera.position.set(...snapshot.position);
    this.controls.target.set(...snapshot.target);
    this.activeCamera.updateProjectionMatrix();
    this.controls.update();
    this.renderer.render(this.scene, this.activeCamera);
  }

  getAssemblyParts(): AssemblyPartNode[] {
    return this.partEntries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      materialName: entry.materialName,
      triCount: entry.triCount,
      visible: entry.mesh.visible,
      highlighted: entry.id === this.highlightedPartId,
    }));
  }

  setPartVisible(partId: string, visible: boolean): AssemblyPartNode[] {
    const entry = this.partEntries.find((p) => p.id === partId);
    if (!entry) return this.getAssemblyParts();
    entry.mesh.visible = visible;
    entry.edgeLine.visible = visible;
    entry.interiorMesh.visible = visible;
    if (!visible && this.highlightedPartId === partId) {
      entry.highlightMesh.visible = false;
      this.highlightedPartId = null;
    }
    this.slicer.updateContoursFromModel(this.currentModel);
    return this.getAssemblyParts();
  }

  isolatePart(partId: string): AssemblyPartNode[] {
    const target = this.partEntries.find((p) => p.id === partId);
    if (!target) return this.getAssemblyParts();
    const alreadyIsolated =
      target.mesh.visible &&
      this.partEntries.every((p) => p.id === partId || !p.mesh.visible);
    for (const p of this.partEntries) {
      const nextVis = alreadyIsolated ? true : p.id === partId;
      p.mesh.visible = nextVis;
      p.edgeLine.visible = nextVis;
      p.interiorMesh.visible = nextVis;
      if (!nextVis) p.highlightMesh.visible = false;
    }
    this.slicer.updateContoursFromModel(this.currentModel);
    return this.getAssemblyParts();
  }

  showAllParts(): AssemblyPartNode[] {
    for (const p of this.partEntries) {
      p.mesh.visible = true;
      p.edgeLine.visible = true;
      p.interiorMesh.visible = true;
    }
    this.slicer.updateContoursFromModel(this.currentModel);
    return this.getAssemblyParts();
  }

  setHighlightedPart(partId: string | null): void {
    this.highlightedPartId = partId;
    for (const p of this.partEntries) {
      p.highlightMesh.visible = p.id === partId && p.mesh.visible;
    }
  }

  setShowContours(enabled: boolean): boolean {
    const next = this.slicer.setShowContours(enabled);
    this.slicer.updateContoursFromModel(this.currentModel);
    return next;
  }

  setSliceAxis(axis: SliceAxis, patch: Partial<AxisSliceState>): void {
    this.slicer.setAxis(axis, patch);
  }

  resetSlicer(): void {
    this.slicer.reset();
  }

  getEmbeddedCameras(): EmbeddedCameraInfo[] {
    return this.embeddedCameras;
  }

  getActiveEmbeddedCameraId(): string | null {
    return this.activeEmbeddedCameraId;
  }

  getEmbeddedLightCount(): number {
    return this.embeddedLights.length;
  }

  getLightingMode(): LightingMode {
    return this.lightingMode;
  }

  setLightingMode(mode: LightingMode): LightingMode {
    this.lightingMode = applyLightingMode(
      mode,
      [this.hemiLight, this.keyLight, this.rimLight],
      this.scene,
      this.embeddedLights,
    );
    return this.lightingMode;
  }

  selectEmbeddedCamera(cameraId: string): boolean {
    const cam = this.embeddedCameras.find((c) => c.id === cameraId);
    if (!cam) return false;
    if (cam.type === "perspective" && this.orthographic) {
      this.setOrthographic(false);
    } else if (cam.type === "orthographic" && !this.orthographic) {
      this.setOrthographic(true);
    }

    const size = this.currentBox.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() * 0.5, 1e-4);

    if (
      cam.type === "perspective" &&
      this.activeCamera instanceof THREE.PerspectiveCamera &&
      typeof cam.fov === "number" &&
      Number.isFinite(cam.fov)
    ) {
      this.activeCamera.fov = cam.fov;
    }
    this.activeCamera.near = Math.max(Math.min(cam.near || radius * 0.002, radius * 0.02), 1e-5);
    this.activeCamera.far = Math.max(cam.far || 0, radius * 120, 10);
    this.activeCamera.position.set(...cam.position);
    this.controls.target.set(...cam.target);
    this.activeCamera.updateProjectionMatrix();
    this.controls.update();
    this.activeEmbeddedCameraId = cam.id;
    return true;
  }

  async loadGlbBuffer(
    buffer: ArrayBuffer,
    options?: { preserveCamera?: boolean; label?: string },
  ): Promise<ViewportModelStats> {
    const gltf = await new Promise<{ scene: THREE.Group; cameras: THREE.Camera[] }>(
      (resolve, reject) => {
        this.loader.parse(
          buffer,
          "",
          (parsed) =>
            resolve({ scene: parsed.scene, cameras: parsed.cameras ?? [] }),
          (err) => reject(err instanceof Error ? err : new Error(String(err))),
        );
      },
    );
    return this.mountObject(gltf.scene, {
      preserveCamera: options?.preserveCamera ?? this.hasInitialFrame,
      label: options?.label ?? "model.glb",
      isGltfSource: true,
      extraCameras: gltf.cameras,
    });
  }

  mountObject(
    root: THREE.Object3D,
    options?: {
      preserveCamera?: boolean;
      label?: string;
      isGltfSource?: boolean;
      mmPerUnit?: number;
      extraCameras?: readonly THREE.Camera[];
    },
  ): ViewportModelStats {
    const prevMmPerUnit = this.mmPerUnit;
    const preserveCamera = options?.preserveCamera ?? this.hasInitialFrame;
    const savedPos = this.activeCamera.position.clone();
    const savedTarget = this.controls.target.clone();
    const savedZoom = this.activeCamera.zoom;

    const lastDisposed = this.clearCurrentModel();

    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    this.materialFidelity = normalizeMaterialFidelity(root);
    this.baseModelScale.copy(root.scale);
    this.captureMaterialBaselines(root);
    this.currentModel = root;
    this.currentLabel = options?.label ?? "Model";
    this.modelAnchor.add(root);
    this.modelAnchor.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(root);
    if (!box.isEmpty()) {
      this.currentBox.copy(box);
      this.mmPerUnit =
        options?.mmPerUnit ??
        this.detectMmPerUnit(root, box, Boolean(options?.isGltfSource));
      this.slicer.setBoundsFromBox(box);
      this.syncLightingAndFloor(box);
      this.rebuildGrid();
    } else {
      this.mmPerUnit = options?.mmPerUnit ?? (options?.isGltfSource ? 1000 : 1);
    }

    this.embeddedCameras = extractEmbeddedCameras(
      root,
      this.currentBox,
      options?.extraCameras ?? [],
    );
    this.embeddedLights = extractEmbeddedLights(root);
    this.lightingMode = applyLightingMode(
      this.lightingMode,
      [this.hemiLight, this.keyLight, this.rimLight],
      this.scene,
      this.embeddedLights,
    );

    this.rebuildOverlays();
    this.applyMaterialFlags();
    this.syncSlicingOnCurrentModel();

    // 当模型从毫米预设切换至 glTF 米制（尺度突变 1000x）时自动重新聚焦相机，同尺度热重载则严格锁定视角
    const scaleChanged =
      this.hasInitialFrame &&
      Math.max(this.mmPerUnit, prevMmPerUnit) /
        Math.max(Math.min(this.mmPerUnit, prevMmPerUnit), 1e-6) >
        10;

    if (preserveCamera && this.hasInitialFrame && !scaleChanged) {
      this.activeCamera.position.copy(savedPos);
      this.controls.target.copy(savedTarget);
      this.activeCamera.zoom = savedZoom;
      this.activeCamera.updateProjectionMatrix();
      this.controls.update();
    } else {
      this.setCameraPreset("6");
      this.hasInitialFrame = true;
    }

    this.reloadCount += 1;
    return this.collectStats(lastDisposed);
  }

  setCameraPreset(preset: CameraPresetKey): void {
    this.activeEmbeddedCameraId = null;
    const center = this.currentBox.getCenter(new THREE.Vector3());
    const size = this.currentBox.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() * 0.5, 1e-4);
    const fovRad = THREE.MathUtils.degToRad(this.perspCamera.fov);
    const dist = (radius / Math.sin(fovRad / 2)) * 1.18;

    const directions: Record<CameraPresetKey, THREE.Vector3> = {
      "1": new THREE.Vector3(0, 0, 1), // Front
      "2": new THREE.Vector3(0, 0, -1), // Back
      "3": new THREE.Vector3(1, 0, 0), // Right
      "4": new THREE.Vector3(-1, 0, 0), // Left
      "5": new THREE.Vector3(0, 1, 0.001), // Top
      "6": new THREE.Vector3(0.85, 0.65, 0.92), // Iso 3/4
      fit: this.activeCamera.position
        .clone()
        .sub(this.controls.target)
        .lengthSq() > 1e-10
        ? this.activeCamera.position.clone().sub(this.controls.target)
        : new THREE.Vector3(0.85, 0.65, 0.92),
    };

    const dir = directions[preset].clone().normalize();
    this.controls.target.copy(center);
    this.activeCamera.position.copy(center).addScaledVector(dir, dist);

    if (this.activeCamera instanceof THREE.OrthographicCamera) {
      this.updateOrthoFrustum(radius * 2.3);
      this.activeCamera.zoom = 1;
      this.activeCamera.near = -radius * 80;
      this.activeCamera.far = radius * 160;
    } else {
      this.activeCamera.near = Math.max(radius * 0.002, 1e-5);
      this.activeCamera.far = Math.max(radius * 120, 10);
    }

    this.activeCamera.updateProjectionMatrix();
    this.controls.update();
  }

  setOrthographic(enabled: boolean): boolean {
    if (this.orthographic === enabled) return this.orthographic;
    const prevPos = this.activeCamera.position.clone();
    const prevTarget = this.controls.target.clone();
    const distance = Math.max(prevPos.distanceTo(prevTarget), 1);

    this.orthographic = enabled;
    this.activeCamera = enabled ? this.orthoCamera : this.perspCamera;
    this.activeCamera.position.copy(prevPos);

    if (enabled) {
      const fovRad = THREE.MathUtils.degToRad(this.perspCamera.fov);
      const visibleHeight = 2 * Math.tan(fovRad / 2) * distance;
      this.updateOrthoFrustum(visibleHeight);
      this.orthoCamera.zoom = 1;
      this.orthoCamera.updateProjectionMatrix();
    } else {
      this.perspCamera.updateProjectionMatrix();
    }

    this.controls.dispose();
    this.controls = this.createControls(this.activeCamera);
    this.controls.target.copy(prevTarget);
    this.controls.update();
    return this.orthographic;
  }

  setWireframe(enabled: boolean): boolean {
    this.wireframe = enabled;
    this.applyMaterialFlags();
    return this.wireframe;
  }

  setShowEdges(enabled: boolean): boolean {
    this.showEdges = enabled;
    if (this.edgeOverlay) {
      this.edgeOverlay.visible = enabled;
    }
    return this.showEdges;
  }

  getEnvironmentPreset(): EnvPreset {
    return this.envPreset;
  }

  setEnvironmentPreset(preset: EnvPreset): EnvPreset {
    if (this.envPreset === preset) return this.envPreset;
    const nextRT = bakeEnvironmentTexture(this.renderer, preset);
    const prevRT = this.envRT;
    this.envRT = nextRT;
    this.envPreset = preset;
    this.scene.environment = nextRT.texture;
    prevRT.dispose();
    return this.envPreset;
  }

  isContactShadowEnabled(): boolean {
    return this.contactShadowEnabled;
  }

  setContactShadow(enabled: boolean): boolean {
    this.contactShadowEnabled = enabled;
    this.shadowFloor.visible = enabled;
    this.contactShadowMesh.visible = enabled;
    return this.contactShadowEnabled;
  }

  setModelScale(scale: number): ViewportModelStats | null {
    if (!this.currentModel) return null;
    const clamped = clampParam(scale, 0.5, 1.8, 1);
    this.currentModel.scale.copy(this.baseModelScale).multiplyScalar(clamped);
    this.modelAnchor.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(this.currentModel);
    if (!box.isEmpty()) {
      this.currentBox.copy(box);
      this.slicer.setBoundsFromBox(box);
      this.syncLightingAndFloor(box);
      this.rebuildGrid();
    }
    this.rebuildOverlayTransforms();
    this.syncSlicingOnCurrentModel();
    return this.collectStats({ geometries: 0, materials: 0, textures: 0 });
  }

  applyParametricMaterial(
    state: Pick<ParametricState, "finish" | "metalnessOverride" | "roughnessOverride">,
  ): void {
    if (!this.currentModel) return;
    this.currentModel.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        const baseline = this.materialBaselines.get(mat);
        if (!baseline) continue;
        const resolved = resolveParametricMaterial(baseline, state);
        mat.color.setHex(resolved.colorHex);
        mat.metalness = resolved.metalness;
        mat.roughness = resolved.roughness;
        if (mat.vertexColors !== resolved.vertexColors) {
          mat.vertexColors = resolved.vertexColors;
          mat.needsUpdate = true;
        }
      }
    });
  }

  // 在当前 WebGL2 上下文中同步渲染指定分辨率无 UI 画面（如 1270×760 Product Hunt 封面）
  captureFrame(width: number, height: number): HTMLCanvasElement {
    const out = document.createElement("canvas");
    out.width = width;
    out.height = height;
    const ctx = out.getContext("2d");
    if (!ctx) {
      throw new Error("Unable to allocate 2D canvas for showcase snapshot.");
    }

    const prevSize = this.renderer.getSize(new THREE.Vector2());
    const prevDpr = this.renderer.getPixelRatio();
    const prevPerspAspect = this.perspCamera.aspect;
    const prevOrthoLeft = this.orthoCamera.left;
    const prevOrthoRight = this.orthoCamera.right;
    const prevOrthoHeight = this.orthoCamera.top - this.orthoCamera.bottom;

    try {
      const targetAspect = width / height;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      this.perspCamera.aspect = targetAspect;
      this.perspCamera.updateProjectionMatrix();
      this.orthoCamera.left = (-prevOrthoHeight * targetAspect) / 2;
      this.orthoCamera.right = (prevOrthoHeight * targetAspect) / 2;
      this.orthoCamera.updateProjectionMatrix();

      this.controls.update();
      this.renderer.render(this.scene, this.activeCamera);
      ctx.drawImage(this.renderer.domElement, 0, 0, width, height);
    } finally {
      this.renderer.setPixelRatio(prevDpr);
      this.renderer.setSize(Math.max(prevSize.x, 1), Math.max(prevSize.y, 1), false);
      this.perspCamera.aspect = prevPerspAspect;
      this.perspCamera.updateProjectionMatrix();
      this.orthoCamera.left = prevOrthoLeft;
      this.orthoCamera.right = prevOrthoRight;
      this.orthoCamera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.activeCamera);
    }

    return out;
  }

  setShowGrid(enabled: boolean): boolean {
    this.showGrid = enabled;
    if (this.gridGroup) {
      this.gridGroup.visible = enabled;
    }
    return this.showGrid;
  }

  setTurntable(enabled: boolean): boolean {
    this.turntable = enabled;
    return this.turntable;
  }

  setTheme(theme: ViewportTheme): ViewportTheme {
    this.theme = theme;
    const palette = THEME_PALETTE[theme];
    this.scene.background = new THREE.Color(palette.bg);
    this.shadowMat.opacity = palette.shadowOpacity;
    this.contactShadowMat.opacity = palette.contactOpacity;
    this.rebuildGrid();
    this.updateEdgeColor();
    return this.theme;
  }

  setUnit(unit: LengthUnit): LengthUnit {
    this.unit = unit;
    this.rebuildGrid();
    return this.unit;
  }

  async exportCurrentGlb(): Promise<ArrayBuffer> {
    if (!this.currentModel) {
      throw new Error("No model mounted to export.");
    }
    const exporter = new GLTFExporter();
    return new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(
        this.currentModel!,
        (result) => {
          if (result instanceof ArrayBuffer) {
            resolve(result);
          } else {
            reject(new Error("Expected binary GLB output from GLTFExporter."));
          }
        },
        (err) => reject(err instanceof Error ? err : new Error(String(err))),
        { binary: true },
      );
    });
  }

  getCameraSnapshot(): {
    position: [number, number, number];
    target: [number, number, number];
  } {
    return {
      position: [
        this.activeCamera.position.x,
        this.activeCamera.position.y,
        this.activeCamera.position.z,
      ],
      target: [
        this.controls.target.x,
        this.controls.target.y,
        this.controls.target.z,
      ],
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver.disconnect();
    this.clearCurrentModel();
    if (this.gridGroup) {
      disposeObject3D(this.gridGroup);
      this.scene.remove(this.gridGroup);
      this.gridGroup = null;
    }
    this.slicer.dispose();
    this.shadowFloor.geometry.dispose();
    this.shadowMat.dispose();
    this.contactShadowMesh.geometry.dispose();
    this.contactShadowMat.dispose();
    this.contactShadowTex.dispose();
    this.controls.dispose();
    this.envRT.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private createControls(
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  ): OrbitControls {
    const ctrl = new OrbitControls(camera, this.renderer.domElement);
    ctrl.enableDamping = true;
    ctrl.dampingFactor = 0.08;
    ctrl.rotateSpeed = 0.85;
    ctrl.panSpeed = 0.85;
    ctrl.zoomSpeed = 1.05;
    return ctrl;
  }

  private clearCurrentModel(): DisposalStats {
    let geometries = 0;
    let materials = 0;
    let textures = 0;

    for (const target of [
      this.currentModel,
      this.edgeOverlay,
      this.interiorOverlay,
      this.highlightOverlay,
    ]) {
      if (!target) continue;
      const stats = disposeObject3D(target);
      geometries += stats.geometries;
      materials += stats.materials;
      textures += stats.textures;
      this.modelAnchor.remove(target);
    }
    this.currentModel = null;
    this.edgeOverlay = null;
    this.interiorOverlay = null;
    this.highlightOverlay = null;
    this.partEntries = [];
    this.highlightedPartId = null;
    this.embeddedCameras = [];
    this.embeddedLights = [];
    this.activeEmbeddedCameraId = null;
    this.materialFidelity = {
      vertexColorMeshes: 0,
      emissiveMapMaterials: 0,
      emissiveMaterials: 0,
    };
    this.slicer.clearContours();
    return { geometries, materials, textures };
  }

  private rebuildOverlays(): void {
    if (!this.currentModel) return;
    const edgeGroup = new THREE.Group();
    edgeGroup.name = "HardEdgeOverlay";
    edgeGroup.visible = this.showEdges;

    const interiorGroup = new THREE.Group();
    interiorGroup.name = "SliceInteriorBackface";
    interiorGroup.visible = this.slicer.hasActiveSlice();

    const highlightGroup = new THREE.Group();
    highlightGroup.name = "AssemblyHighlightOverlay";

    const edgeMat = new THREE.LineBasicMaterial({
      color: THEME_PALETTE[this.theme].edgeColor,
      transparent: true,
      opacity: this.theme === "dark" ? 0.38 : 0.48,
    });

    // 剖面开启时用暖橘色渲染被切开的实体内壁，突出壁厚、孔道与腔体结构
    const interiorMat = new THREE.MeshStandardMaterial({
      color: 0xe67e3c,
      metalness: 0.22,
      roughness: 0.62,
      side: THREE.BackSide,
    });

    // 装配体悬停高亮覆盖材质：不改动原始 PBR 材质，热重载时随覆盖层统一销毁
    const highlightMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.currentModel.updateMatrixWorld(true);
    const rootInverse = this.modelAnchor.matrixWorld.clone().invert();
    const entries: PartEntry[] = [];
    let partIdx = 0;

    this.currentModel.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const relMatrix = rootInverse.clone().multiply(obj.matrixWorld);

      const edgesGeo = new THREE.EdgesGeometry(obj.geometry, 24);
      const lines = new THREE.LineSegments(edgesGeo, edgeMat);
      lines.applyMatrix4(relMatrix);
      lines.visible = obj.visible;
      edgeGroup.add(lines);

      const backMesh = new THREE.Mesh(obj.geometry.clone(), interiorMat);
      backMesh.applyMatrix4(relMatrix);
      backMesh.visible = obj.visible;
      interiorGroup.add(backMesh);

      const hlMesh = new THREE.Mesh(obj.geometry.clone(), highlightMat);
      hlMesh.applyMatrix4(relMatrix);
      hlMesh.visible = false;
      hlMesh.renderOrder = 3;
      highlightGroup.add(hlMesh);

      const geo = obj.geometry;
      const triCount = geo.index
        ? Math.floor(geo.index.count / 3)
        : geo.attributes.position
          ? Math.floor(geo.attributes.position.count / 3)
          : 0;
      const matObj = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      const materialName =
        matObj && typeof matObj.name === "string" && matObj.name.trim().length > 0
          ? matObj.name.trim()
          : "default";

      const rawName =
        obj.name?.trim() ||
        (obj.parent && obj.parent !== this.currentModel
          ? obj.parent.name?.trim()
          : "") ||
        `Part_${String(partIdx + 1).padStart(2, "0")}`;

      entries.push({
        id: `part-${partIdx}`,
        name: rawName,
        materialName,
        triCount,
        mesh: obj,
        edgeLine: lines,
        interiorMesh: backMesh,
        highlightMesh: hlMesh,
      });
      partIdx += 1;
    });

    this.edgeOverlay = edgeGroup;
    this.interiorOverlay = interiorGroup;
    this.highlightOverlay = highlightGroup;
    this.partEntries = entries;
    this.modelAnchor.add(edgeGroup, interiorGroup, highlightGroup);
  }

  private updateEdgeColor(): void {
    if (!this.edgeOverlay) return;
    const palette = THEME_PALETTE[this.theme];
    this.edgeOverlay.traverse((obj) => {
      if (obj instanceof THREE.LineSegments && obj.material instanceof THREE.LineBasicMaterial) {
        obj.material.color.setHex(palette.edgeColor);
        obj.material.opacity = this.theme === "dark" ? 0.38 : 0.48;
      }
    });
  }

  private applyMaterialFlags(): void {
    if (!this.currentModel) return;
    this.currentModel.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if ("wireframe" in m) {
          (m as THREE.MeshStandardMaterial).wireframe = this.wireframe;
        }
      }
    });
  }

  private syncSlicingOnCurrentModel(): void {
    const active = this.slicer.hasActiveSlice();
    if (this.currentModel) {
      this.slicer.applyToObject(this.currentModel);
    }
    if (this.edgeOverlay) {
      this.slicer.applyToObject(this.edgeOverlay);
    }
    if (this.interiorOverlay) {
      this.interiorOverlay.visible = active && !this.wireframe;
      this.slicer.applyToObject(this.interiorOverlay);
    }
    if (this.highlightOverlay) {
      this.slicer.applyToObject(this.highlightOverlay);
    }
    this.slicer.updateContoursFromModel(this.currentModel);
  }

  private detectMmPerUnit(
    root: THREE.Object3D,
    box: THREE.Box3,
    isGltfSource: boolean,
  ): number {
    if (!isGltfSource) return 1;
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1e-6);

    // 优先核对 Sculta 节点 extras.sculta.size（mm 导出至 glTF 米制时比值为 1000）
    let scultaDetected: number | null = null;
    root.traverse((obj) => {
      if (scultaDetected !== null) return;
      const sculta = (obj.userData as { sculta?: { size?: unknown } } | undefined)
        ?.sculta;
      if (Array.isArray(sculta?.size) && sculta.size.length >= 3) {
        const sMax = Math.max(
          Number(sculta.size[0]) || 0,
          Number(sculta.size[1]) || 0,
          Number(sculta.size[2]) || 0,
        );
        if (sMax > 0) {
          const ratio = sMax / maxDim;
          if (ratio > 200) {
            scultaDetected = 1000;
          } else if (maxDim < 5) {
            scultaDetected = 1000;
          } else {
            scultaDetected = 1;
          }
        }
      }
    });
    if (scultaDetected !== null) return scultaDetected;

    // 通用 glTF 2.0 规范默认单位为米（1 unit = 1000 mm）
    return maxDim < 5 ? 1000 : 1;
  }

  private captureMaterialBaselines(root: THREE.Object3D): void {
    this.materialBaselines = new WeakMap();
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        if (this.materialBaselines.has(mat)) continue;
        const isEmissive =
          Boolean(mat.emissiveMap) ||
          ((mat.emissive.r > 0 || mat.emissive.g > 0 || mat.emissive.b > 0) &&
            mat.emissiveIntensity > 0);
        this.materialBaselines.set(mat, {
          colorHex: mat.color.getHex(),
          metalness: mat.metalness,
          roughness: mat.roughness,
          vertexColors: mat.vertexColors,
          isEmissive,
        });
      }
    });
  }

  private rebuildOverlayTransforms(): void {
    if (!this.currentModel) return;
    this.currentModel.updateMatrixWorld(true);
    const rootInverse = this.modelAnchor.matrixWorld.clone().invert();
    for (const entry of this.partEntries) {
      const relMatrix = rootInverse.clone().multiply(entry.mesh.matrixWorld);
      for (const overlayObj of [entry.edgeLine, entry.interiorMesh, entry.highlightMesh]) {
        overlayObj.matrixAutoUpdate = false;
        overlayObj.matrix.copy(relMatrix);
        overlayObj.matrixWorldNeedsUpdate = true;
      }
    }
  }

  private syncLightingAndFloor(box: THREE.Box3): void {
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() * 0.5, 1e-4);

    this.shadowFloor.scale.set(radius * 36, 1, radius * 36);
    this.shadowFloor.position.set(center.x, box.min.y - radius * 0.0015, center.z);
    this.shadowFloor.visible = this.contactShadowEnabled;

    const aoSpanX = Math.max(size.x * 1.48, radius * 1.4);
    const aoSpanZ = Math.max(size.z * 1.48, radius * 1.4);
    this.contactShadowMesh.scale.set(aoSpanX, 1, aoSpanZ);
    this.contactShadowMesh.position.set(center.x, box.min.y - radius * 0.001, center.z);
    this.contactShadowMesh.visible = this.contactShadowEnabled;

    this.keyLight.position.set(
      center.x + radius * 2.1,
      center.y + radius * 3.1,
      center.z + radius * 2.2,
    );
    this.keyLight.target.position.copy(center);
    this.keyLight.target.updateMatrixWorld();

    const shadowBound = radius * 2.5;
    this.keyLight.shadow.camera.left = -shadowBound;
    this.keyLight.shadow.camera.right = shadowBound;
    this.keyLight.shadow.camera.top = shadowBound;
    this.keyLight.shadow.camera.bottom = -shadowBound;
    this.keyLight.shadow.camera.near = Math.max(radius * 0.1, 1e-4);
    this.keyLight.shadow.camera.far = radius * 14;
    this.keyLight.shadow.camera.updateProjectionMatrix();

    this.rimLight.position.set(
      center.x - radius * 2.4,
      center.y + radius * 1.4,
      center.z - radius * 1.9,
    );
  }

  private rebuildGrid(): void {
    if (this.gridGroup) {
      disposeObject3D(this.gridGroup);
      this.scene.remove(this.gridGroup);
      this.gridGroup = null;
    }

    const size = this.currentBox.getSize(new THREE.Vector3());
    const center = this.currentBox.getCenter(new THREE.Vector3());
    const maxSpan = Math.max(size.x, size.z, size.y * 0.5, 1e-4);
    const radius = Math.max(size.length() * 0.5, 1e-4);

    // 全尺度自适应工程步长：按 10 的幂次自动适配 5mm 米制 glTF 到 5m 大型装配体
    const rawExtent = maxSpan * 3.2;
    const magnitude = Math.pow(10, Math.floor(Math.log10(Math.max(rawExtent, 1e-5))));
    const step = rawExtent / magnitude >= 4 ? magnitude * 0.2 : magnitude * 0.1;
    const divisions = Math.min(60, Math.max(12, Math.round(rawExtent / step)));
    const gridSize = divisions * step;

    const palette = THEME_PALETTE[this.theme];
    const group = new THREE.Group();
    group.name = "AdaptiveStudioGrid";
    group.visible = this.showGrid;

    const yGrid = this.currentBox.min.y - radius * 0.0012;
    const grid = new THREE.GridHelper(
      gridSize,
      divisions,
      palette.gridMajor,
      palette.gridMinor,
    );
    grid.position.set(center.x, yGrid, center.z);
    group.add(grid);

    // 轻量 X/Z 基准坐标轴指示线
    const axisHalf = gridSize * 0.5;
    const yLevel = this.currentBox.min.y - radius * 0.0006;
    const xGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(center.x - axisHalf, yLevel, center.z),
      new THREE.Vector3(center.x + axisHalf, yLevel, center.z),
    ]);
    const zGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(center.x, yLevel, center.z - axisHalf),
      new THREE.Vector3(center.x, yLevel, center.z + axisHalf),
    ]);
    group.add(
      new THREE.Line(
        xGeo,
        new THREE.LineBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.45 }),
      ),
      new THREE.Line(
        zGeo,
        new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.45 }),
      ),
    );

    this.gridGroup = group;
    this.scene.add(group);
  }

  private collectStats(lastDisposed: DisposalStats): ViewportModelStats {
    let triCount = 0;
    let meshCount = 0;
    if (this.currentModel) {
      this.currentModel.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        meshCount += 1;
        const geo = obj.geometry;
        if (geo.index) {
          triCount += Math.floor(geo.index.count / 3);
        } else if (geo.attributes.position) {
          triCount += Math.floor(geo.attributes.position.count / 3);
        }
      });
    }

    const size = this.currentBox.getSize(new THREE.Vector3());
    return {
      label: this.currentLabel,
      triCount,
      meshCount,
      bboxSize: [size.x, size.y, size.z],
      bboxMin: [this.currentBox.min.x, this.currentBox.min.y, this.currentBox.min.z],
      bboxMax: [this.currentBox.max.x, this.currentBox.max.y, this.currentBox.max.z],
      mmPerUnit: this.mmPerUnit,
      reloadCount: this.reloadCount,
      lastDisposed,
      gpuGeometries: this.renderer.info.memory.geometries,
      gpuTextures: this.renderer.info.memory.textures,
      embeddedCameras: this.embeddedCameras,
      embeddedLightCount: this.embeddedLights.length,
      lightingMode: this.lightingMode,
      materialFidelity: this.materialFidelity,
    };
  }

  private updateOrthoFrustum(visibleHeight: number): void {
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    const aspect = width / height;
    this.orthoCamera.left = (-visibleHeight * aspect) / 2;
    this.orthoCamera.right = (visibleHeight * aspect) / 2;
    this.orthoCamera.top = visibleHeight / 2;
    this.orthoCamera.bottom = -visibleHeight / 2;
  }

  private resize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    const aspect = width / height;

    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    const currentHeight = this.orthoCamera.top - this.orthoCamera.bottom;
    this.updateOrthoFrustum(currentHeight || 90);
    this.orthoCamera.updateProjectionMatrix();

    this.renderer.setSize(width, height, false);
    this.renderer.render(this.scene, this.activeCamera);
  }

  private startLoop(): void {
    const tick = (now: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(tick);

      const dt = Math.min((now - this.lastFrameTime) / 1000, 0.1);
      this.lastFrameTime = now;

      if (this.turntable && this.currentModel) {
        const center = this.controls.target;
        const offset = this.activeCamera.position.clone().sub(center);
        offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), dt * 0.55);
        this.activeCamera.position.copy(center).add(offset);
      }

      this.controls.update();
      this.renderer.render(this.scene, this.activeCamera);

      this.frameCounter += 1;
      if (now - this.lastFpsTime >= 500) {
        const fps = Math.round((this.frameCounter * 1000) / (now - this.lastFpsTime));
        this.frameCounter = 0;
        this.lastFpsTime = now;
        this.onTelemetry?.({
          fps,
          gpuGeometries: this.renderer.info.memory.geometries,
          gpuTextures: this.renderer.info.memory.textures,
        });
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }
}
