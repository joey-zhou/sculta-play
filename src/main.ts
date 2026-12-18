import type { SliceAxis, SlicerState } from "./slicer/slicer.js";
import {
  BridgeWsClient,
  resolveBridgeWsUrl,
  type BridgeConnectionState,
  type ErrorServerMessage,
} from "./ui/ws-client.js";
import {
  GALLERY_PRESETS,
  StudioViewport,
  type CameraPresetKey,
  type LengthUnit,
  type ViewportModelStats,
  type ViewportTheme,
} from "./viewport/index.js";

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required DOM element: #${id}`);
  return el as T;
}

const stageEl = mustGet<HTMLDivElement>("viewport-stage");
const canvasHost = mustGet<HTMLDivElement>("viewport-canvas");
const dropOverlay = mustGet<HTMLDivElement>("drop-overlay");
const statusPill = mustGet<HTMLDivElement>("status-pill");
const statusText = mustGet<HTMLSpanElement>("status-text");
const evalPill = mustGet<HTMLDivElement>("eval-pill");
const evalMsEl = mustGet<HTMLSpanElement>("eval-ms");
const lintPill = mustGet<HTMLDivElement>("lint-pill");
const lintText = mustGet<HTMLSpanElement>("lint-text");
const errorBanner = mustGet<HTMLDivElement>("error-banner");
const errorSummary = mustGet<HTMLSpanElement>("error-summary");
const errorStderr = mustGet<HTMLPreElement>("error-stderr");
const inspector = mustGet<HTMLElement>("inspector");
const presetList = mustGet<HTMLDivElement>("preset-list");
const activeLabel = mustGet<HTMLSpanElement>("active-label");
const metricTris = mustGet<HTMLSpanElement>("metric-tris");
const metricFps = mustGet<HTMLSpanElement>("metric-fps");
const metricBbox = mustGet<HTMLSpanElement>("metric-bbox");
const metricReloads = mustGet<HTMLSpanElement>("metric-reloads");
const metricVram = mustGet<HTMLSpanElement>("metric-vram");

const btnOrtho = mustGet<HTMLButtonElement>("btn-ortho");
const btnEdges = mustGet<HTMLButtonElement>("btn-edges");
const btnWire = mustGet<HTMLButtonElement>("btn-wire");
const btnGrid = mustGet<HTMLButtonElement>("btn-grid");
const btnSpin = mustGet<HTMLButtonElement>("btn-spin");
const btnUnit = mustGet<HTMLButtonElement>("btn-unit");
const btnTheme = mustGet<HTMLButtonElement>("btn-theme");
const btnExportGlb = mustGet<HTMLButtonElement>("btn-export-glb");
const btnTogglePanel = mustGet<HTMLButtonElement>("btn-toggle-panel");
const btnSlicerReset = mustGet<HTMLButtonElement>("btn-slicer-reset");
const btnErrorDetails = mustGet<HTMLButtonElement>("btn-error-details");
const btnErrorDismiss = mustGet<HTMLButtonElement>("btn-error-dismiss");
const fileInput = mustGet<HTMLInputElement>("file-glb-input");

let currentTheme: ViewportTheme = "dark";
let currentUnit: LengthUnit = "mm";
let currentPresetId: string | null = GALLERY_PRESETS[0]?.id ?? null;
let watchFileName: string | null = null;
let lastModelStats: ViewportModelStats | null = null;

const viewport = new StudioViewport({
  container: canvasHost,
  theme: currentTheme,
  unit: currentUnit,
  onTelemetry: (telemetry) => {
    metricFps.textContent = `${telemetry.fps} fps`;
    metricVram.textContent = String(telemetry.gpuGeometries);
  },
  onSlicerChange: (state) => {
    syncSlicerControls(state);
  },
});

const slicerDom: Record<
  SliceAxis,
  {
    en: HTMLInputElement;
    slider: HTMLInputElement;
    val: HTMLSpanElement;
    flip: HTMLButtonElement;
  }
> = {
  x: {
    en: mustGet<HTMLInputElement>("slice-x-en"),
    slider: mustGet<HTMLInputElement>("slice-x-slider"),
    val: mustGet<HTMLSpanElement>("slice-x-val"),
    flip: mustGet<HTMLButtonElement>("slice-x-flip"),
  },
  y: {
    en: mustGet<HTMLInputElement>("slice-y-en"),
    slider: mustGet<HTMLInputElement>("slice-y-slider"),
    val: mustGet<HTMLSpanElement>("slice-y-val"),
    flip: mustGet<HTMLButtonElement>("slice-y-flip"),
  },
  z: {
    en: mustGet<HTMLInputElement>("slice-z-en"),
    slider: mustGet<HTMLInputElement>("slice-z-slider"),
    val: mustGet<HTMLSpanElement>("slice-z-val"),
    flip: mustGet<HTMLButtonElement>("slice-z-flip"),
  },
};

function formatCoord(value: number): string {
  const scaled = currentUnit === "m" ? value / 1000 : value;
  const decimals = currentUnit === "m" ? 3 : 1;
  const sign = scaled >= 0 ? "+" : "";
  return `${sign}${scaled.toFixed(decimals)} ${currentUnit}`;
}

function formatBbox(size: [number, number, number]): string {
  const factor = currentUnit === "m" ? 0.001 : 1;
  const d = currentUnit === "m" ? 3 : 1;
  return `${(size[0] * factor).toFixed(d)} × ${(size[1] * factor).toFixed(d)} × ${(size[2] * factor).toFixed(d)} ${currentUnit}`;
}

function updateStatsUi(stats: ViewportModelStats): void {
  lastModelStats = stats;
  activeLabel.textContent = stats.label;
  metricTris.textContent = stats.triCount.toLocaleString();
  metricBbox.textContent = formatBbox(stats.bboxSize);
  metricReloads.textContent = String(stats.reloadCount);
  metricVram.textContent = String(stats.gpuGeometries);
  syncSlicerControls(viewport.getSlicer().getState());
}

function syncSlicerControls(state: SlicerState): void {
  for (const axis of ["x", "y", "z"] as const) {
    const dom = slicerDom[axis];
    const axisState = state[axis];
    dom.en.checked = axisState.enabled;
    dom.slider.value = String(Math.round(axisState.ratio * 1000));
    dom.flip.classList.toggle("active", axisState.flipped);
    const pos = viewport.getSlicer().getAxisPosition(axis);
    dom.val.textContent = formatCoord(pos);
  }
}

function setStatusBadge(state: BridgeConnectionState, label?: string): void {
  statusPill.classList.remove(
    "pill-standalone",
    "pill-connected",
    "pill-reconnecting",
  );
  if (state === "connected") {
    statusPill.classList.add("pill-connected");
    statusText.textContent = label ?? (watchFileName ? `WATCH · ${watchFileName}` : "BRIDGE LIVE");
  } else if (state === "reconnecting" || state === "connecting") {
    statusPill.classList.add("pill-reconnecting");
    statusText.textContent = state === "connecting" ? "CONNECTING..." : "RECONNECTING...";
  } else {
    statusPill.classList.add("pill-standalone");
    statusText.textContent = label ?? "GALLERY · 4 PARTS";
  }
}

function showErrorBanner(msg: ErrorServerMessage): void {
  errorSummary.textContent = `${msg.file}: ${msg.summary}`;
  errorStderr.textContent = msg.rawStderr || msg.summary;
  errorBanner.classList.remove("hidden");
}

function hideErrorBanner(): void {
  errorBanner.classList.add("hidden");
  errorStderr.classList.add("hidden");
}

function renderPresets(): void {
  presetList.innerHTML = "";
  for (const preset of GALLERY_PRESETS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `preset-card${preset.id === currentPresetId ? " active" : ""}`;
    btn.dataset.presetId = preset.id;
    btn.innerHTML = `
      <div class="preset-top">
        <span class="preset-name">${preset.name}</span>
        <span class="preset-mat">${preset.materialLabel}</span>
      </div>
      <div class="preset-sub">${preset.subtitle}</div>
    `;
    btn.addEventListener("click", () => loadPreset(preset.id));
    presetList.appendChild(btn);
  }
}

function loadPreset(presetId: string, preserveCamera = false): void {
  const preset = GALLERY_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  currentPresetId = preset.id;
  hideErrorBanner();
  const root = preset.build();
  const stats = viewport.mountObject(root, {
    preserveCamera,
    label: preset.name,
  });
  updateStatsUi(stats);
  renderPresets();
}

async function loadLocalGlbFile(file: File): Promise<void> {
  try {
    const buffer = await file.arrayBuffer();
    currentPresetId = null;
    hideErrorBanner();
    const stats = await viewport.loadGlbBuffer(buffer, {
      preserveCamera: false,
      label: file.name,
    });
    updateStatsUi(stats);
    renderPresets();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    showErrorBanner({
      type: "error",
      seq: 0,
      file: file.name,
      evalMs: 0,
      exitCode: null,
      timedOut: false,
      summary: `Failed to parse GLB: ${message}`,
      diagnostics: [],
      rawStderr: message,
      timestamp: Date.now(),
    });
  }
}

// 绑定剖面切片器控件
for (const axis of ["x", "y", "z"] as const) {
  const dom = slicerDom[axis];
  dom.en.addEventListener("change", () => {
    viewport.setSliceAxis(axis, { enabled: dom.en.checked });
  });
  dom.slider.addEventListener("input", () => {
    const ratio = Number(dom.slider.value) / 1000;
    viewport.setSliceAxis(axis, { enabled: true, ratio });
  });
  dom.flip.addEventListener("click", () => {
    const current = viewport.getSlicer().getState()[axis];
    viewport.setSliceAxis(axis, { enabled: true, flipped: !current.flipped });
  });
}

btnSlicerReset.addEventListener("click", () => viewport.resetSlicer());

// 绑定相机视角按钮
for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-view]")) {
  btn.addEventListener("click", () => {
    const preset = btn.dataset.view as CameraPresetKey | undefined;
    if (preset) viewport.setCameraPreset(preset);
  });
}

let orthoActive = false;
btnOrtho.addEventListener("click", () => {
  orthoActive = viewport.setOrthographic(!orthoActive);
  btnOrtho.classList.toggle("active", orthoActive);
});

let edgesActive = true;
btnEdges.addEventListener("click", () => {
  edgesActive = viewport.setShowEdges(!edgesActive);
  btnEdges.classList.toggle("active", edgesActive);
});

let wireActive = false;
btnWire.addEventListener("click", () => {
  wireActive = viewport.setWireframe(!wireActive);
  btnWire.classList.toggle("active", wireActive);
});

let gridActive = true;
btnGrid.addEventListener("click", () => {
  gridActive = viewport.setShowGrid(!gridActive);
  btnGrid.classList.toggle("active", gridActive);
});

let spinActive = false;
btnSpin.addEventListener("click", () => {
  spinActive = viewport.setTurntable(!spinActive);
  btnSpin.classList.toggle("active", spinActive);
});

btnUnit.addEventListener("click", () => {
  currentUnit = viewport.setUnit(currentUnit === "mm" ? "m" : "mm");
  btnUnit.textContent = currentUnit;
  if (lastModelStats) updateStatsUi(lastModelStats);
});

btnTheme.addEventListener("click", () => {
  currentTheme = viewport.setTheme(currentTheme === "dark" ? "light" : "dark");
  document.documentElement.dataset.theme = currentTheme;
  btnTheme.textContent = currentTheme === "dark" ? "Light" : "Dark";
});

btnTogglePanel.addEventListener("click", () => {
  const hidden = inspector.classList.toggle("hidden");
  btnTogglePanel.classList.toggle("active", !hidden);
});

btnErrorDetails.addEventListener("click", () => {
  errorStderr.classList.toggle("hidden");
});

btnErrorDismiss.addEventListener("click", () => hideErrorBanner());

btnExportGlb.addEventListener("click", async () => {
  try {
    const glb = await viewport.exportCurrentGlb();
    const blob = new Blob([glb], { type: "model/gltf-binary" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeName = (lastModelStats?.label || "sculta-model")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/\.glb$/i, "");
    a.href = url;
    a.download = `${safeName}.glb`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    // ignore empty scene export
  }
});

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) {
    void loadLocalGlbFile(file);
    fileInput.value = "";
  }
});

// 全局拖放 .glb 支持
let dragDepth = 0;
stageEl.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragDepth += 1;
  dropOverlay.classList.remove("hidden");
});
stageEl.addEventListener("dragover", (e) => {
  e.preventDefault();
});
stageEl.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.classList.add("hidden");
});
stageEl.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.add("hidden");
  const file = e.dataTransfer?.files?.[0];
  if (file) void loadLocalGlbFile(file);
});

// 快捷键支持（1-6 标准视角、F/0 适配、O 正交、W 线框、E 硬边、G 网格、T 主题、R 重置剖切）
window.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.isContentEditable)
  ) {
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  const key = e.key.toLowerCase();
  if (key >= "1" && key <= "6") {
    viewport.setCameraPreset(key as CameraPresetKey);
  } else if (key === "0" || key === "f") {
    viewport.setCameraPreset("fit");
  } else if (key === "o") {
    btnOrtho.click();
  } else if (key === "w") {
    btnWire.click();
  } else if (key === "e") {
    btnEdges.click();
  } else if (key === "g") {
    btnGrid.click();
  } else if (key === "t") {
    btnTheme.click();
  } else if (key === "r") {
    viewport.resetSlicer();
  }
});

// 默认先挂载内置 CNC 拉丝钢法兰，零安装打开即可 60fps 交互
loadPreset(GALLERY_PRESETS[0]!.id, false);

// 本地 127.0.0.1 或显式 ?ws= 时自动连接 --watch 热重载桥
const wsUrl = resolveBridgeWsUrl();
if (wsUrl) {
  const bridgeClient = new BridgeWsClient(wsUrl, {
    onStateChange: (state) => {
      setStatusBadge(state);
    },
    onHello: (msg) => {
      watchFileName = msg.file;
      setStatusBadge(
        "connected",
        msg.watchActive && msg.file
          ? `WATCH · ${msg.file}`
          : msg.file
            ? `PREVIEW · ${msg.file}`
            : "LOCAL GALLERY",
      );
    },
    onEvaluating: (file) => {
      setStatusBadge("connected", `EVAL · ${file}`);
    },
    onMesh: (meta, glbBuffer) => {
      hideErrorBanner();
      currentPresetId = null;
      renderPresets();
      evalPill.classList.remove("hidden");
      evalMsEl.textContent = `${meta.evalMs.toFixed(1)} ms`;
      lintPill.classList.remove("hidden", "warn");
      lintText.textContent = meta.lint;
      if (meta.lint !== "WATER-TIGHT") {
        lintPill.classList.add("warn");
      }
      setStatusBadge("connected", `WATCH · ${meta.file}`);

      void viewport
        .loadGlbBuffer(glbBuffer, {
          preserveCamera: true,
          label: meta.file,
        })
        .then((stats) => updateStatsUi(stats))
        .catch((err) => {
          showErrorBanner({
            type: "error",
            seq: meta.seq,
            file: meta.file,
            evalMs: meta.evalMs,
            exitCode: null,
            timedOut: false,
            summary: `GLB render failed: ${err instanceof Error ? err.message : String(err)}`,
            diagnostics: [],
            rawStderr: String(err),
            timestamp: Date.now(),
          });
        });
    },
    onError: (msg) => {
      setStatusBadge("connected", `ERR · ${msg.file}`);
      showErrorBanner(msg);
    },
  });
  bridgeClient.connect();
} else {
  setStatusBadge("standalone");
}

// 轻量调试钩子，便于自动化端到端测试与高质量演示录制
declare global {
  interface Window {
    __scultaPlay?: {
      viewport: StudioViewport;
      loadPreset: (id: string) => void;
      getStats: () => ViewportModelStats | null;
    };
  }
}

window.__scultaPlay = {
  viewport,
  loadPreset: (id: string) => loadPreset(id, false),
  getStats: () => lastModelStats,
};
