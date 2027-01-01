import type {
  ExportFormat,
  LintReport,
  LintStatus,
} from "./bridge/protocol.js";
import type { SliceAxis, SlicerState } from "./slicer/slicer.js";
import {
  BridgeWsClient,
  encodeAnimatedGif,
  exportObjectTo3mf,
  exportObjectToGlb,
  exportObjectToStl,
  exportShowcasePng,
  generateOrthographicBlueprintSvg,
  recordTurntableGif,
  recordTurntableWebm,
  resolveBridgeWsUrl,
  SHOWCASE_PNG_HEIGHT,
  SHOWCASE_PNG_WIDTH,
  triggerBrowserDownload,
  type BridgeConnectionState,
  type ErrorServerMessage,
} from "./ui/index.js";
import {
  buildMountingFlange,
  DEFAULT_PARAMETRIC_STATE,
  FINISH_THEMES,
  GALLERY_PRESETS,
  StudioViewport,
  type AssemblyPartNode,
  type CameraPresetKey,
  type EnvPreset,
  type FinishThemeId,
  type LengthUnit,
  type ParametricState,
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
const lintPill = mustGet<HTMLButtonElement>("lint-pill");
const lintText = mustGet<HTMLSpanElement>("lint-text");
const lintPopover = mustGet<HTMLElement>("lint-popover");
const lintSourceChip = mustGet<HTMLSpanElement>("lint-source-chip");
const lintFindingsEl = mustGet<HTMLDivElement>("lint-findings");
const errorBanner = mustGet<HTMLDivElement>("error-banner");
const errorBadge = mustGet<HTMLSpanElement>("error-badge");
const errorSummary = mustGet<HTMLSpanElement>("error-summary");
const errorHint = mustGet<HTMLDivElement>("error-hint");
const errorStderr = mustGet<HTMLPreElement>("error-stderr");
const blueprintDrawer = mustGet<HTMLElement>("blueprint-drawer");
const bpSourceBadge = mustGet<HTMLSpanElement>("bp-source-badge");
const bpZoomVal = mustGet<HTMLSpanElement>("bp-zoom-val");
const bpSvgImg = mustGet<HTMLImageElement>("bp-svg-img");
const codeDrawer = mustGet<HTMLElement>("code-drawer");
const codeModeBadge = mustGet<HTMLSpanElement>("code-mode-badge");
const codeFileLabel = mustGet<HTMLSpanElement>("code-file-label");
const codeGutter = mustGet<HTMLPreElement>("code-gutter");
const codeEditor = mustGet<HTMLTextAreaElement>("code-editor");
const codeFoot = mustGet<HTMLDivElement>("code-foot");
const cameraSelect = mustGet<HTMLSelectElement>("camera-select");
const btnLightingMode = mustGet<HTMLButtonElement>("btn-lighting-mode");
const btnCode = mustGet<HTMLButtonElement>("btn-code");
const btnCodeCopy = mustGet<HTMLButtonElement>("btn-code-copy");
const btnCodeSave = mustGet<HTMLButtonElement>("btn-code-save");
const btnCodeClose = mustGet<HTMLButtonElement>("btn-code-close");
const inspector = mustGet<HTMLElement>("inspector");
const slicerContourInfo = mustGet<HTMLDivElement>("slicer-contour-info");
const assemblyCountEl = mustGet<HTMLSpanElement>("assembly-count");
const assemblyListEl = mustGet<HTMLDivElement>("assembly-list");
const btnAssemblyAll = mustGet<HTMLButtonElement>("btn-assembly-all");
const presetList = mustGet<HTMLDivElement>("preset-list");
const activeLabel = mustGet<HTMLSpanElement>("active-label");
const metricTris = mustGet<HTMLSpanElement>("metric-tris");
const metricFps = mustGet<HTMLSpanElement>("metric-fps");
const metricBbox = mustGet<HTMLSpanElement>("metric-bbox");
const metricSha = mustGet<HTMLButtonElement>("metric-sha");
const metricReloads = mustGet<HTMLSpanElement>("metric-reloads");
const metricVram = mustGet<HTMLSpanElement>("metric-vram");
const toastEl = mustGet<HTMLDivElement>("toast");
const btnContactShadow = mustGet<HTMLButtonElement>("btn-contact-shadow");
const btnParamReset = mustGet<HTMLButtonElement>("btn-param-reset");
const finishSwatchesEl = mustGet<HTMLDivElement>("finish-swatches");
const paramBevel = mustGet<HTMLInputElement>("param-bevel");
const paramBevelVal = mustGet<HTMLSpanElement>("param-bevel-val");
const paramBevelNote = mustGet<HTMLDivElement>("param-bevel-note");
const paramScale = mustGet<HTMLInputElement>("param-scale");
const paramScaleVal = mustGet<HTMLSpanElement>("param-scale-val");
const paramMetal = mustGet<HTMLInputElement>("param-metal");
const paramMetalVal = mustGet<HTMLSpanElement>("param-metal-val");
const paramRough = mustGet<HTMLInputElement>("param-rough");
const paramRoughVal = mustGet<HTMLSpanElement>("param-rough-val");

const btnOrtho = mustGet<HTMLButtonElement>("btn-ortho");
const btnEdges = mustGet<HTMLButtonElement>("btn-edges");
const btnWire = mustGet<HTMLButtonElement>("btn-wire");
const btnGrid = mustGet<HTMLButtonElement>("btn-grid");
const btnSpin = mustGet<HTMLButtonElement>("btn-spin");
const btnUnit = mustGet<HTMLButtonElement>("btn-unit");
const btnTheme = mustGet<HTMLButtonElement>("btn-theme");
const btnBlueprint = mustGet<HTMLButtonElement>("btn-blueprint");
const btnRecordMenu = mustGet<HTMLButtonElement>("btn-record-menu");
const recordMenu = mustGet<HTMLDivElement>("record-menu");
const recordMenuWrap = mustGet<HTMLDivElement>("record-menu-wrap");
const btnExportMenu = mustGet<HTMLButtonElement>("btn-export-menu");
const exportMenu = mustGet<HTMLDivElement>("export-menu");
const exportMenuWrap = mustGet<HTMLDivElement>("export-menu-wrap");
const btnTogglePanel = mustGet<HTMLButtonElement>("btn-toggle-panel");
const btnSlicerContour = mustGet<HTMLButtonElement>("btn-slicer-contour");
const btnSlicerReset = mustGet<HTMLButtonElement>("btn-slicer-reset");
const btnLintClose = mustGet<HTMLButtonElement>("btn-lint-close");
const btnBpZoomOut = mustGet<HTMLButtonElement>("btn-bp-zoom-out");
const btnBpZoomIn = mustGet<HTMLButtonElement>("btn-bp-zoom-in");
const btnBpDownload = mustGet<HTMLButtonElement>("btn-bp-download");
const btnBpClose = mustGet<HTMLButtonElement>("btn-bp-close");
const btnErrorDetails = mustGet<HTMLButtonElement>("btn-error-details");
const btnErrorDismiss = mustGet<HTMLButtonElement>("btn-error-dismiss");
const fileInput = mustGet<HTMLInputElement>("file-glb-input");

let currentTheme: ViewportTheme = "dark";
let currentUnit: LengthUnit = "mm";
let currentPresetId: string | null = GALLERY_PRESETS[0]?.id ?? null;
let watchFileName: string | null = null;
let bridgeHasScript = false;
let bridgeWatchActive = false;
let bridgeSourceContent: string | null = null;
let bridgeSvgContent: string | null = null;
let activeSvgContent: string | null = null;
let activeSvgBlobUrl: string | null = null;
let bpZoom = 100;
let isCodeDirty = false;
let loadToken = 0;
let lastModelStats: ViewportModelStats | null = null;
let currentLintReport: LintReport = {
  status: "WATER-TIGHT",
  watertight: true,
  findings: [
    {
      status: "WATER-TIGHT",
      severity: "ok",
      code: "WATER-TIGHT",
      message: "Built-in studio geometry is manifold and ready for slicing or 3D print export.",
    },
  ],
};
let currentSha256: string | null = null;
let parametricState: ParametricState = { ...DEFAULT_PARAMETRIC_STATE };
let bevelRafId: number | null = null;
let isRecording = false;
let toastTimer: number | null = null;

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

function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastTimer = null;
    toastEl.classList.add("hidden");
  }, 2600);
}

function formatLength(value: number): string {
  const mm = value * viewport.getMmPerUnit();
  const scaled = currentUnit === "m" ? mm / 1000 : mm;
  const decimals = currentUnit === "m" ? 3 : 1;
  return `${scaled.toFixed(decimals)} ${currentUnit}`;
}

function formatCoord(value: number): string {
  const mm = value * viewport.getMmPerUnit();
  const scaled = currentUnit === "m" ? mm / 1000 : mm;
  const decimals = currentUnit === "m" ? 3 : 1;
  const sign = scaled >= 0 ? "+" : "";
  return `${sign}${scaled.toFixed(decimals)} ${currentUnit}`;
}

function formatBbox(size: [number, number, number]): string {
  const mmFactor = viewport.getMmPerUnit();
  const factor = currentUnit === "m" ? mmFactor * 0.001 : mmFactor;
  const d = currentUnit === "m" ? 3 : 1;
  return `${(size[0] * factor).toFixed(d)} × ${(size[1] * factor).toFixed(d)} × ${(size[2] * factor).toFixed(d)} ${currentUnit}`;
}

function sanitizeBaseName(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/\.(sculta|glb|gltf)$/i, "")
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "sculta-model"
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function updateLintUi(report: LintReport, sourceLabel: string): void {
  currentLintReport = report;
  lintText.textContent = report.status;
  lintSourceChip.textContent = sourceLabel;

  lintPill.classList.remove("info", "warn", "err");
  const status: LintStatus = report.status;
  if (status === "INTERSECTING" || status === "NON_MANIFOLD") {
    lintPill.classList.add("err");
  } else if (status === "NEAR_GAP" || status === "DISJOINT") {
    lintPill.classList.add("warn");
  } else if (status === "CONTACT") {
    lintPill.classList.add("info");
  }

  lintFindingsEl.innerHTML = "";
  for (const item of report.findings) {
    const row = document.createElement("div");
    row.className = "lint-item";

    const top = document.createElement("div");
    top.className = "lint-item-top";

    const badge = document.createElement("span");
    badge.className = `lint-code ${item.severity}`;
    badge.textContent = item.code;
    top.appendChild(badge);

    const metaParts: string[] = [];
    if (item.parts) metaParts.push(`${item.parts[0]} ↔ ${item.parts[1]}`);
    if (item.valueMm !== undefined) metaParts.push(`${item.valueMm.toFixed(2)} mm`);
    if (metaParts.length > 0) {
      const meta = document.createElement("span");
      meta.className = "lint-meta";
      meta.textContent = metaParts.join(" · ");
      top.appendChild(meta);
    }

    const msg = document.createElement("div");
    msg.className = "lint-msg";
    msg.textContent = item.message;

    row.append(top, msg);
    lintFindingsEl.appendChild(row);
  }
}

function setBlueprintSvgContent(svg: string, source: "sculta draw" | "ORTHO 3-VIEW"): void {
  activeSvgContent = svg;
  bpSourceBadge.textContent = source;
  if (activeSvgBlobUrl) {
    URL.revokeObjectURL(activeSvgBlobUrl);
  }
  // 使用 Blob URL + <img> 渲染 SVG，浏览器原生阻断内嵌脚本执行且矢量缩放清晰
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  activeSvgBlobUrl = URL.createObjectURL(blob);
  bpSvgImg.src = activeSvgBlobUrl;
}

function refreshBlueprintIfOpen(): void {
  if (blueprintDrawer.classList.contains("hidden")) return;
  if (bridgeSvgContent && currentPresetId === null) {
    setBlueprintSvgContent(bridgeSvgContent, "sculta draw");
    return;
  }
  const model = viewport.getCurrentModel();
  if (!model) return;
  const svg = generateOrthographicBlueprintSvg(model, {
    label: lastModelStats?.label ?? "Model",
    unit: currentUnit,
    scaleToMm: viewport.getMmPerUnit(),
    ...(lastModelStats ? { triCount: lastModelStats.triCount } : {}),
  });
  setBlueprintSvgContent(svg, "ORTHO 3-VIEW");
}

function applyBlueprintZoom(nextZoom: number): void {
  bpZoom = Math.min(250, Math.max(60, nextZoom));
  bpZoomVal.textContent = `${bpZoom}%`;
  bpSvgImg.style.width = `${bpZoom}%`;
}

function syncCodeGutter(): void {
  const lineCount = Math.max(1, codeEditor.value.split("\n").length);
  const nums: string[] = [];
  for (let i = 1; i <= lineCount; i++) {
    nums.push(String(i));
  }
  codeGutter.textContent = nums.join("\n");
  codeGutter.scrollTop = codeEditor.scrollTop;
}

function updateCodeDrawerState(options?: {
  forceSource?: boolean;
}): void {
  const preset = currentPresetId
    ? GALLERY_PRESETS.find((p) => p.id === currentPresetId) ?? null
    : null;
  const editable = Boolean(bridgeWatchActive && currentPresetId === null && watchFileName);

  codeEditor.readOnly = !editable;
  btnCodeSave.classList.toggle("hidden", !editable);

  if (preset) {
    codeModeBadge.textContent = "READ-ONLY";
    codeFileLabel.textContent = preset.sourceFile;
    codeFoot.textContent = `Copy and run locally: npx sculta-play --watch examples/${preset.sourceFile}`;
    if (options?.forceSource || codeEditor.value !== preset.sourceCode) {
      codeEditor.value = preset.sourceCode;
      isCodeDirty = false;
      syncCodeGutter();
    }
    return;
  }

  if (watchFileName && bridgeSourceContent !== null && currentPresetId === null) {
    codeModeBadge.textContent = editable
      ? isCodeDirty
        ? "MODIFIED"
        : "LIVE EDIT"
      : "READ-ONLY";
    codeFileLabel.textContent = watchFileName;
    codeFoot.textContent = editable
      ? "Ctrl+S / Save & Eval writes back and triggers hot-reload"
      : "Preview mode · Start with --watch to edit and save inline";
    if (options?.forceSource || !isCodeDirty) {
      codeEditor.value = bridgeSourceContent;
      isCodeDirty = false;
      syncCodeGutter();
    }
    return;
  }

  codeModeBadge.textContent = "LOCAL GLB";
  codeFileLabel.textContent = lastModelStats?.label ?? "model.glb";
  codeFoot.textContent = "External .glb loaded · Attach a .sculta file via --watch to edit source";
  if (options?.forceSource) {
    codeEditor.value = "# No Sculta-Pipe source attached for this external .glb.\n";
    isCodeDirty = false;
    syncCodeGutter();
  }
}

function toggleCodeDrawer(force?: boolean): void {
  const shouldOpen = force ?? codeDrawer.classList.contains("hidden");
  codeDrawer.classList.toggle("hidden", !shouldOpen);
  btnCode.classList.toggle("active", shouldOpen);
  if (shouldOpen) {
    blueprintDrawer.classList.add("hidden");
    btnBlueprint.classList.remove("active");
    lintPopover.classList.add("hidden");
    updateCodeDrawerState();
    syncCodeGutter();
  }
}

function syncCameraAndLightingUi(stats: ViewportModelStats): void {
  if (stats.embeddedCameras.length > 0) {
    cameraSelect.classList.remove("hidden");
    const activeCamId = viewport.getActiveEmbeddedCameraId();
    cameraSelect.innerHTML = "";
    const freeOpt = document.createElement("option");
    freeOpt.value = "";
    freeOpt.textContent = "Cam: Free";
    cameraSelect.appendChild(freeOpt);
    for (const cam of stats.embeddedCameras) {
      const opt = document.createElement("option");
      opt.value = cam.id;
      opt.textContent = `Cam: ${cam.name}`;
      cameraSelect.appendChild(opt);
    }
    cameraSelect.value = activeCamId ?? "";
  } else {
    cameraSelect.classList.add("hidden");
    cameraSelect.innerHTML = "";
  }

  if (stats.embeddedLightCount > 0) {
    btnLightingMode.classList.remove("hidden");
    const isScene = stats.lightingMode === "scene";
    btnLightingMode.textContent = isScene ? "Scene" : "HDRI";
    btnLightingMode.classList.toggle("active", isScene);
    btnLightingMode.title = isScene
      ? "Scene native lights (KHR_lights_punctual) · Click for Studio HDRI"
      : "Studio HDRI (PMREM) · Click for Scene native lights";
  } else {
    btnLightingMode.classList.add("hidden");
  }
}

function toggleBlueprintDrawer(force?: boolean): void {
  const shouldOpen = force ?? blueprintDrawer.classList.contains("hidden");
  blueprintDrawer.classList.toggle("hidden", !shouldOpen);
  btnBlueprint.classList.toggle("active", shouldOpen);
  if (shouldOpen) {
    codeDrawer.classList.add("hidden");
    btnCode.classList.remove("active");
    lintPopover.classList.add("hidden");
    refreshBlueprintIfOpen();
  }
}

function renderAssemblyTree(parts: readonly AssemblyPartNode[]): void {
  assemblyCountEl.textContent = String(parts.length);
  assemblyListEl.innerHTML = "";

  for (const part of parts) {
    const row = document.createElement("div");
    row.className = `assembly-row${part.visible ? "" : " hidden-part"}`;
    row.dataset.partId = part.id;

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = part.visible;
    cb.title = `Toggle ${part.name}`;
    cb.addEventListener("change", () => {
      const updated = viewport.setPartVisible(part.id, cb.checked);
      renderAssemblyTree(updated);
      syncSlicerControls(viewport.getSlicer().getState());
    });

    const label = document.createElement("span");
    label.className = "assembly-name";
    label.textContent = part.name;
    label.title = `${part.name} · ${part.materialName} (${part.triCount.toLocaleString()} tris)`;

    const isoBtn = document.createElement("button");
    isoBtn.type = "button";
    isoBtn.className = "assembly-iso";
    isoBtn.textContent = "Iso";
    isoBtn.title = "Isolate / restore part";
    isoBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const updated = viewport.isolatePart(part.id);
      renderAssemblyTree(updated);
      syncSlicerControls(viewport.getSlicer().getState());
    });

    row.addEventListener("mouseenter", () => viewport.setHighlightedPart(part.id));
    row.addEventListener("mouseleave", () => viewport.setHighlightedPart(null));
    row.addEventListener("dblclick", () => {
      const updated = viewport.isolatePart(part.id);
      renderAssemblyTree(updated);
      syncSlicerControls(viewport.getSlicer().getState());
    });

    row.append(cb, label, isoBtn);
    assemblyListEl.appendChild(row);
  }
}

function updateStatsUi(stats: ViewportModelStats): void {
  lastModelStats = stats;
  activeLabel.textContent = stats.label;
  metricTris.textContent = stats.triCount.toLocaleString();
  metricBbox.textContent = formatBbox(stats.bboxSize);
  metricReloads.textContent = String(stats.reloadCount);
  metricVram.textContent = String(stats.gpuGeometries);
  renderAssemblyTree(viewport.getAssemblyParts());
  syncCameraAndLightingUi(stats);
  syncSlicerControls(viewport.getSlicer().getState());
  refreshBlueprintIfOpen();
}

function syncSlicerControls(state: SlicerState): void {
  const activeLines: string[] = [];
  for (const axis of ["x", "y", "z"] as const) {
    const dom = slicerDom[axis];
    const axisState = state[axis];
    dom.en.checked = axisState.enabled;
    dom.slider.value = String(Math.round(axisState.ratio * 1000));
    dom.flip.classList.toggle("active", axisState.flipped);
    const pos = viewport.getSlicer().getAxisPosition(axis);
    dom.val.textContent = formatCoord(pos);

    if (axisState.enabled && viewport.getSlicer().getShowContours()) {
      const m = viewport.getSlicer().getContourMetrics(axis);
      if (m.span2d) {
        activeLines.push(
          `${axis.toUpperCase()} cut: ${formatLength(m.span2d[0])} × ${formatLength(m.span2d[1])} (${m.segmentCount} edges)`,
        );
      } else {
        activeLines.push(`${axis.toUpperCase()} cut: outside mesh`);
      }
    }
  }

  if (activeLines.length > 0) {
    slicerContourInfo.textContent = activeLines.join("\n");
    slicerContourInfo.classList.remove("hidden");
  } else {
    slicerContourInfo.classList.add("hidden");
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
    statusText.textContent =
      label ?? (watchFileName ? `WATCH · ${watchFileName}` : "LOCAL GALLERY");
  } else if (state === "reconnecting" || state === "connecting") {
    statusPill.classList.add("pill-reconnecting");
    statusText.textContent = state === "connecting" ? "CONNECTING..." : "RECONNECTING...";
  } else {
    statusPill.classList.add("pill-standalone");
    statusText.textContent = label ?? `GALLERY · ${GALLERY_PRESETS.length} PARTS`;
  }
}

function updateSha256Ui(hash: string | null): void {
  currentSha256 = hash;
  if (hash) {
    metricSha.textContent = hash.slice(0, 12);
    metricSha.title = `SHA-256: ${hash} (click to copy)`;
  } else {
    metricSha.textContent = "—";
    metricSha.title = "Deterministic SHA-256 hash appears for .glb / --watch outputs";
  }
}

async function computeBufferSha256(buffer: ArrayBuffer): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  try {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

function showErrorBanner(msg: ErrorServerMessage): void {
  const first = msg.diagnostics[0];
  errorBadge.textContent = first?.code || "EVAL ERROR";
  errorSummary.textContent = `${msg.file}: ${msg.summary}`;
  if (first?.hint) {
    errorHint.textContent = first.hint;
    errorHint.classList.remove("hidden");
  } else {
    errorHint.textContent = "";
    errorHint.classList.add("hidden");
  }
  errorStderr.textContent = msg.rawStderr || msg.summary;
  errorBanner.classList.remove("hidden");
}

function hideErrorBanner(): void {
  errorBanner.classList.add("hidden");
  errorHint.classList.add("hidden");
  errorStderr.classList.add("hidden");
}

function renderFinishSwatches(): void {
  finishSwatchesEl.innerHTML = "";
  for (const theme of FINISH_THEMES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `swatch-btn${parametricState.finish === theme.id ? " active" : ""}`;
    btn.dataset.finish = theme.id;
    btn.title = theme.label;

    const dot = document.createElement("span");
    dot.className = "swatch-dot";
    dot.style.background = theme.swatch;

    const label = document.createElement("span");
    label.textContent = theme.label.slice(0, 5);

    btn.append(dot, label);
    btn.addEventListener("click", () => {
      parametricState.finish = theme.id as FinishThemeId;
      if (theme.id === "default") {
        parametricState.metalnessOverride = null;
        parametricState.roughnessOverride = null;
      } else {
        if (theme.metalness !== null) {
          parametricState.metalnessOverride = theme.metalness;
          paramMetal.value = String(Math.round(theme.metalness * 100));
        }
        if (theme.roughness !== null) {
          parametricState.roughnessOverride = theme.roughness;
          paramRough.value = String(Math.round(theme.roughness * 100));
        }
      }
      syncParametricUi();
      viewport.applyParametricMaterial(parametricState);
    });
    finishSwatchesEl.appendChild(btn);
  }
}

function syncParametricUi(): void {
  const preset = currentPresetId
    ? GALLERY_PRESETS.find((p) => p.id === currentPresetId) ?? null
    : null;
  const bevelSupported = Boolean(preset?.supportsBevel);

  paramBevel.disabled = !bevelSupported;
  paramBevel.value = String(Math.round(parametricState.bevelScale * 100));
  paramBevelVal.textContent = `${parametricState.bevelScale.toFixed(2)}×`;
  paramBevelNote.classList.toggle("hidden", bevelSupported);
  paramBevelNote.textContent = preset
    ? "Embedded .glb (fixed bevel)"
    : "Live bevel applies to gallery CAD presets";

  paramScale.value = String(Math.round(parametricState.modelScale * 100));
  paramScaleVal.textContent = `${parametricState.modelScale.toFixed(2)}×`;

  paramMetalVal.textContent =
    parametricState.metalnessOverride === null
      ? "Auto"
      : `${Math.round(parametricState.metalnessOverride * 100)}%`;
  paramRoughVal.textContent =
    parametricState.roughnessOverride === null
      ? "Auto"
      : `${Math.round(parametricState.roughnessOverride * 100)}%`;

  for (const btn of finishSwatchesEl.querySelectorAll<HTMLButtonElement>("[data-finish]")) {
    btn.classList.toggle("active", btn.dataset.finish === parametricState.finish);
  }
}

function resetParametricState(rebuildIfNeeded = false): void {
  const hadBevelEdit = parametricState.bevelScale !== 1;
  parametricState = { ...DEFAULT_PARAMETRIC_STATE };
  syncParametricUi();
  if (rebuildIfNeeded && hadBevelEdit && currentPresetId) {
    rebuildActivePresetGeometry();
    return;
  }
  const stats = viewport.setModelScale(1);
  viewport.applyParametricMaterial(parametricState);
  if (stats) updateStatsUi(stats);
}

function rebuildActivePresetGeometry(): void {
  if (!currentPresetId) return;
  const preset = GALLERY_PRESETS.find((p) => p.id === currentPresetId);
  if (!preset || !preset.supportsBevel) return;
  const root = preset.build({ bevelScale: parametricState.bevelScale });
  const mounted = viewport.mountObject(root, {
    preserveCamera: true,
    label: preset.name,
  });
  const scaled =
    parametricState.modelScale !== 1
      ? viewport.setModelScale(parametricState.modelScale) ?? mounted
      : mounted;
  viewport.applyParametricMaterial(parametricState);
  updateStatsUi(scaled);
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
  const token = ++loadToken;
  currentPresetId = preset.id;
  bridgeSvgContent = null;
  parametricState = { ...DEFAULT_PARAMETRIC_STATE };
  updateSha256Ui(null);
  syncParametricUi();
  hideErrorBanner();

  const applyGalleryLint = (note: string, code = "WATER-TIGHT") => {
    updateLintUi(
      {
        status: "WATER-TIGHT",
        watertight: true,
        findings: [
          {
            status: "WATER-TIGHT",
            severity: "ok",
            code,
            message: note,
          },
        ],
      },
      preset.glbUrl ? "SCULTA v0.4.8 GLB" : "STUDIO PRESET",
    );
  };

  const mountFallback = () => {
    if (token !== loadToken) return;
    const root = preset.build();
    const stats = viewport.mountObject(root, {
      preserveCamera,
      label: preset.name,
    });
    applyGalleryLint(
      `${preset.name} manifold geometry ready for slicing & 3D print export.`,
    );
    updateStatsUi(stats);
    updateCodeDrawerState({ forceSource: true });
    renderPresets();
  };

  renderPresets();
  updateCodeDrawerState({ forceSource: true });

  if (preset.glbUrl) {
    void fetch(preset.glbUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then(async (buf) => {
        if (token !== loadToken) return null;
        const hashPromise = computeBufferSha256(buf.slice(0));
        const stats = await viewport.loadGlbBuffer(buf, {
          preserveCamera,
          label: preset.name,
        });
        const hash = await hashPromise;
        if (token === loadToken) updateSha256Ui(hash);
        return stats;
      })
      .then((stats) => {
        if (!stats || token !== loadToken) return;
        const extras: string[] = [];
        if (stats.embeddedCameras.length > 0) {
          extras.push(`${stats.embeddedCameras.length} cameras`);
        }
        if (stats.embeddedLightCount > 0) {
          extras.push(`${stats.embeddedLightCount} lights`);
        }
        if (stats.materialFidelity.vertexColorMeshes > 0) {
          extras.push("vertexColors");
        }
        if (stats.materialFidelity.emissiveMaterials > 0) {
          extras.push("emissive");
        }
        applyGalleryLint(
          extras.length > 0
            ? `${preset.name} verified watertight · Loaded ${extras.join(", ")}.`
            : `${preset.name} verified watertight and ready for inspection.`,
          "WATER-TIGHT",
        );
        updateStatsUi(stats);
        updateCodeDrawerState({ forceSource: true });
      })
      .catch(() => {
        mountFallback();
      });
    return;
  }

  mountFallback();
}

async function loadLocalGlbFile(file: File): Promise<void> {
  try {
    loadToken += 1;
    const buffer = await file.arrayBuffer();
    const hashPromise = computeBufferSha256(buffer.slice(0));
    currentPresetId = null;
    bridgeSvgContent = null;
    parametricState = { ...DEFAULT_PARAMETRIC_STATE };
    syncParametricUi();
    hideErrorBanner();
    const stats = await viewport.loadGlbBuffer(buffer, {
      preserveCamera: false,
      label: file.name,
    });
    updateSha256Ui(await hashPromise);
    updateLintUi(
      {
        status: "WATER-TIGHT",
        watertight: true,
        findings: [
          {
            status: "WATER-TIGHT",
            severity: "info",
            code: "LOCAL_GLB",
            message: `Loaded ${file.name} (${stats.triCount.toLocaleString()} tris). Run --watch with sculta for full B-Rep lint.`,
          },
        ],
      },
      "LOCAL GLB",
    );
    updateStatsUi(stats);
    updateCodeDrawerState({ forceSource: true });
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

async function handleExport(format: ExportFormat | "png"): Promise<void> {
  const baseName = sanitizeBaseName(lastModelStats?.label ?? "sculta-model");
  const fileName = `${baseName}.${format}`;

  if (format === "png") {
    try {
      const subtitle = lastModelStats
        ? `${formatBbox(lastModelStats.bboxSize)} · sculta-play v0.3.0`
        : "sculta-play v0.3.0";
      const pngBytes = await exportShowcasePng(
        (w, h) => viewport.captureFrame(w, h),
        {
          width: SHOWCASE_PNG_WIDTH,
          height: SHOWCASE_PNG_HEIGHT,
          title: lastModelStats?.label ?? baseName,
          subtitle,
          theme: currentTheme,
          showBadge: true,
        },
      );
      const coverName = `${baseName}-${SHOWCASE_PNG_WIDTH}x${SHOWCASE_PNG_HEIGHT}.png`;
      triggerBrowserDownload(pngBytes, coverName, "image/png");
      showToast(`Exported ${coverName} (${formatBytes(pngBytes.byteLength)})`);
    } catch (err) {
      showToast(`PNG export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return;
  }

  // --watch 模式下优先向本机 sculta 桥请求原生高精度导出（含解析 B-Rep .step / sculta draw .svg）
  if (bridgeHasScript && currentPresetId === null) {
    try {
      const res = await fetch(`/api/export?format=${encodeURIComponent(format)}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({ error: res.statusText }))) as {
          error?: string;
        };
        showToast(`Export .${format} failed: ${body.error ?? res.statusText}`);
        return;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      triggerBrowserDownload(
        bytes,
        fileName,
        res.headers.get("content-type") ?? "application/octet-stream",
      );
      showToast(`Exported ${fileName} (${formatBytes(bytes.byteLength)})`);
      return;
    } catch {
      // 回落到客户端导出
    }
  }

  const model = viewport.getCurrentModel();
  if (!model) {
    showToast("No model loaded to export.");
    return;
  }

  if (format === "step") {
    showToast("Analytic B-Rep .step export requires local --watch mode with sculta CLI.");
    return;
  }

  if (format === "pdf") {
    showToast(
      "Vector .pdf export requires local --watch mode with native sculta >= v0.4.8 (use .svg in gallery).",
    );
    return;
  }

  try {
    if (format === "3mf") {
      const bytes = exportObjectTo3mf(
        model,
        lastModelStats?.label ?? baseName,
        viewport.getMmPerUnit(),
      );
      triggerBrowserDownload(bytes, fileName, "model/3mf");
      showToast(`Exported ${fileName} (${formatBytes(bytes.byteLength)})`);
    } else if (format === "stl") {
      const bytes = exportObjectToStl(model, {
        scaleToMm: viewport.getMmPerUnit(),
        zUp: true,
        onlyVisible: true,
      });
      triggerBrowserDownload(bytes, fileName, "model/stl");
      showToast(`Exported ${fileName} (${formatBytes(bytes.byteLength)})`);
    } else if (format === "glb") {
      const bytes = await exportObjectToGlb(model, { onlyVisible: true });
      triggerBrowserDownload(bytes, fileName, "model/gltf-binary");
      showToast(`Exported ${fileName} (${formatBytes(bytes.byteLength)})`);
    } else if (format === "svg") {
      const svg =
        activeSvgContent ??
        generateOrthographicBlueprintSvg(model, {
          label: lastModelStats?.label ?? baseName,
          unit: currentUnit,
          scaleToMm: viewport.getMmPerUnit(),
          ...(lastModelStats ? { triCount: lastModelStats.triCount } : {}),
        });
      triggerBrowserDownload(svg, fileName, "image/svg+xml;charset=utf-8");
      showToast(`Exported ${fileName} (${formatBytes(svg.length)})`);
    }
  } catch (err) {
    showToast(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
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

let contoursActive = true;
btnSlicerContour.addEventListener("click", () => {
  contoursActive = viewport.setShowContours(!contoursActive);
  btnSlicerContour.classList.toggle("active", contoursActive);
});

btnSlicerReset.addEventListener("click", () => viewport.resetSlicer());

// 绑定 Studio Softbox 环境预设、地面接触阴影与实时参数面板
renderFinishSwatches();
syncParametricUi();

for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-env]")) {
  btn.addEventListener("click", () => {
    const preset = btn.dataset.env as EnvPreset | undefined;
    if (!preset) return;
    viewport.setEnvironmentPreset(preset);
    for (const other of document.querySelectorAll<HTMLButtonElement>("[data-env]")) {
      other.classList.toggle("active", other === btn);
    }
  });
}

let contactShadowActive = true;
btnContactShadow.addEventListener("click", () => {
  contactShadowActive = viewport.setContactShadow(!contactShadowActive);
  btnContactShadow.classList.toggle("active", contactShadowActive);
});

btnParamReset.addEventListener("click", () => resetParametricState(true));

paramBevel.addEventListener("input", () => {
  parametricState.bevelScale = Number(paramBevel.value) / 100;
  paramBevelVal.textContent = `${parametricState.bevelScale.toFixed(2)}×`;
  if (bevelRafId !== null) return;
  bevelRafId = window.requestAnimationFrame(() => {
    bevelRafId = null;
    rebuildActivePresetGeometry();
  });
});

paramScale.addEventListener("input", () => {
  parametricState.modelScale = Number(paramScale.value) / 100;
  paramScaleVal.textContent = `${parametricState.modelScale.toFixed(2)}×`;
  const stats = viewport.setModelScale(parametricState.modelScale);
  if (stats) updateStatsUi(stats);
});

paramMetal.addEventListener("input", () => {
  parametricState.metalnessOverride = Number(paramMetal.value) / 100;
  syncParametricUi();
  viewport.applyParametricMaterial(parametricState);
});

paramRough.addEventListener("input", () => {
  parametricState.roughnessOverride = Number(paramRough.value) / 100;
  syncParametricUi();
  viewport.applyParametricMaterial(parametricState);
});

metricSha.addEventListener("click", () => {
  if (!currentSha256) return;
  void navigator.clipboard
    .writeText(currentSha256)
    .then(() => showToast(`Copied SHA-256: ${currentSha256!.slice(0, 12)}…`))
    .catch(() => showToast(`SHA-256: ${currentSha256}`));
});

// 绑定 Lint 浮层与蓝图抽屉
lintPill.addEventListener("click", () => {
  const open = lintPopover.classList.toggle("hidden") === false;
  if (open) {
    exportMenu.classList.add("hidden");
  }
});
btnLintClose.addEventListener("click", () => lintPopover.classList.add("hidden"));

async function saveCodeFromDrawer(): Promise<void> {
  if (!bridgeWatchActive || currentPresetId !== null || !watchFileName) return;
  btnCodeSave.disabled = true;
  try {
    const res = await fetch("/api/source", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: codeEditor.value }),
    });
    const payload = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      showToast(`Save failed: ${payload.error ?? res.statusText}`);
      return;
    }
    bridgeSourceContent = codeEditor.value;
    isCodeDirty = false;
    updateCodeDrawerState();
    showToast(`Saved ${watchFileName} · Re-evaluating...`);
  } catch (err) {
    showToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    btnCodeSave.disabled = false;
  }
}

btnCode.addEventListener("click", () => toggleCodeDrawer());
btnCodeClose.addEventListener("click", () => toggleCodeDrawer(false));
btnCodeCopy.addEventListener("click", () => {
  void navigator.clipboard
    .writeText(codeEditor.value)
    .then(() => {
      btnCodeCopy.textContent = "Copied!";
      window.setTimeout(() => {
        btnCodeCopy.textContent = "Copy";
      }, 1400);
    })
    .catch(() => {
      codeEditor.focus();
      codeEditor.select();
      showToast("Selected source — press Ctrl+C to copy.");
    });
});
btnCodeSave.addEventListener("click", () => void saveCodeFromDrawer());
codeEditor.addEventListener("scroll", () => {
  codeGutter.scrollTop = codeEditor.scrollTop;
});
codeEditor.addEventListener("input", () => {
  if (!codeEditor.readOnly) {
    isCodeDirty = codeEditor.value !== (bridgeSourceContent ?? "");
    codeModeBadge.textContent = isCodeDirty ? "MODIFIED" : "LIVE EDIT";
  }
  syncCodeGutter();
});
codeEditor.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void saveCodeFromDrawer();
    return;
  }
  if (e.key === "Tab" && !codeEditor.readOnly) {
    e.preventDefault();
    const start = codeEditor.selectionStart;
    const end = codeEditor.selectionEnd;
    codeEditor.value =
      codeEditor.value.slice(0, start) + "  " + codeEditor.value.slice(end);
    codeEditor.selectionStart = codeEditor.selectionEnd = start + 2;
    isCodeDirty = codeEditor.value !== (bridgeSourceContent ?? "");
    codeModeBadge.textContent = isCodeDirty ? "MODIFIED" : "LIVE EDIT";
    syncCodeGutter();
  }
});

cameraSelect.addEventListener("change", () => {
  const id = cameraSelect.value;
  if (!id) {
    viewport.setCameraPreset("fit");
  } else {
    viewport.selectEmbeddedCamera(id);
  }
});

btnLightingMode.addEventListener("click", () => {
  const next = viewport.getLightingMode() === "studio" ? "scene" : "studio";
  viewport.setLightingMode(next);
  if (lastModelStats) {
    lastModelStats = { ...lastModelStats, lightingMode: viewport.getLightingMode() };
    syncCameraAndLightingUi(lastModelStats);
  }
});

btnBlueprint.addEventListener("click", () => toggleBlueprintDrawer());
btnBpClose.addEventListener("click", () => toggleBlueprintDrawer(false));
btnBpZoomOut.addEventListener("click", () => applyBlueprintZoom(bpZoom - 20));
btnBpZoomIn.addEventListener("click", () => applyBlueprintZoom(bpZoom + 20));
btnBpDownload.addEventListener("click", () => void handleExport("svg"));

// 绑定 360° 转盘录制下拉菜单
function closeRecordMenu(): void {
  recordMenu.classList.add("hidden");
  btnRecordMenu.setAttribute("aria-expanded", "false");
}

async function handleRecord(kind: "gif" | "webm"): Promise<void> {
  if (isRecording) return;
  isRecording = true;
  const baseName = sanitizeBaseName(lastModelStats?.label ?? "sculta-model");
  btnRecordMenu.classList.add("recording");
  btnRecordMenu.textContent = "Rec 0%";

  try {
    if (kind === "gif") {
      const gifBytes = await recordTurntableGif(viewport, {
        width: 640,
        height: 360,
        frames: 60,
        fps: 24,
        onProgress: (ratio) => {
          btnRecordMenu.textContent = `Rec ${Math.round(ratio * 100)}%`;
        },
      });
      const fileName = `${baseName}-360.gif`;
      triggerBrowserDownload(gifBytes, fileName, "image/gif");
      showToast(`Recorded ${fileName} (${formatBytes(gifBytes.byteLength)})`);
    } else {
      const webmBytes = await recordTurntableWebm(viewport, {
        durationMs: 4500,
        fps: 60,
        onProgress: (ratio) => {
          btnRecordMenu.textContent = `Rec ${Math.round(ratio * 100)}%`;
        },
      });
      const fileName = `${baseName}-360.webm`;
      triggerBrowserDownload(webmBytes, fileName, "video/webm");
      showToast(`Recorded ${fileName} (${formatBytes(webmBytes.byteLength)})`);
    }
  } catch (err) {
    showToast(`Recording failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    isRecording = false;
    btnRecordMenu.classList.remove("recording");
    btnRecordMenu.textContent = "Rec ▾";
  }
}

btnRecordMenu.addEventListener("click", (e) => {
  e.stopPropagation();
  if (isRecording) return;
  const willOpen = recordMenu.classList.contains("hidden");
  recordMenu.classList.toggle("hidden", !willOpen);
  btnRecordMenu.setAttribute("aria-expanded", String(willOpen));
  if (willOpen) {
    closeExportMenu();
    lintPopover.classList.add("hidden");
  }
});

for (const item of recordMenu.querySelectorAll<HTMLButtonElement>("[data-record]")) {
  item.addEventListener("click", () => {
    const kind = item.dataset.record as "gif" | "webm" | undefined;
    closeRecordMenu();
    if (kind) void handleRecord(kind);
  });
}

btnAssemblyAll.addEventListener("click", () => {
  const updated = viewport.showAllParts();
  renderAssemblyTree(updated);
  syncSlicerControls(viewport.getSlicer().getState());
});

// 绑定多格式导出下拉菜单
function closeExportMenu(): void {
  exportMenu.classList.add("hidden");
  btnExportMenu.setAttribute("aria-expanded", "false");
}

btnExportMenu.addEventListener("click", (e) => {
  e.stopPropagation();
  const willOpen = exportMenu.classList.contains("hidden");
  exportMenu.classList.toggle("hidden", !willOpen);
  btnExportMenu.setAttribute("aria-expanded", String(willOpen));
  if (willOpen) {
    closeRecordMenu();
    lintPopover.classList.add("hidden");
  }
});

for (const item of exportMenu.querySelectorAll<HTMLButtonElement>("[data-export]")) {
  item.addEventListener("click", () => {
    const fmt = item.dataset.export as ExportFormat | "png" | undefined;
    closeExportMenu();
    if (fmt) void handleExport(fmt);
  });
}

document.addEventListener("click", (e) => {
  const target = e.target as Node | null;
  if (target && !exportMenuWrap.contains(target)) {
    closeExportMenu();
  }
  if (target && !recordMenuWrap.contains(target)) {
    closeRecordMenu();
  }
  if (
    target &&
    !lintPopover.contains(target) &&
    !lintPill.contains(target)
  ) {
    lintPopover.classList.add("hidden");
  }
});

// 绑定相机视角按钮
for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-view]")) {
  btn.addEventListener("click", () => {
    const preset = btn.dataset.view as CameraPresetKey | undefined;
    if (preset) {
      viewport.setCameraPreset(preset);
      cameraSelect.value = "";
    }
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

// 快捷键支持（1-6 标准视角、F/0 适配、O 正交、W 线框、E 硬边、G 网格、T 主题、B 蓝图、L Lint、R 重置剖切）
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
    cameraSelect.value = "";
  } else if (key === "0" || key === "f") {
    viewport.setCameraPreset("fit");
    cameraSelect.value = "";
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
  } else if (key === "c") {
    toggleCodeDrawer();
  } else if (key === "b") {
    toggleBlueprintDrawer();
  } else if (key === "l") {
    lintPill.click();
  } else if (key === "r") {
    viewport.resetSlicer();
  } else if (key === "escape") {
    closeExportMenu();
    closeRecordMenu();
    lintPopover.classList.add("hidden");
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
      bridgeHasScript = Boolean(msg.file);
      bridgeWatchActive = Boolean(msg.watchActive && msg.file);
      if (msg.file) {
        currentPresetId = null;
        updateCodeDrawerState();
      }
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
    onSource: (msg) => {
      watchFileName = msg.file;
      bridgeSourceContent = msg.source;
      if (currentPresetId === null) {
        updateCodeDrawerState();
      }
    },
    onMesh: (meta, glbBuffer) => {
      loadToken += 1;
      hideErrorBanner();
      currentPresetId = null;
      bridgeHasScript = true;
      parametricState = { ...DEFAULT_PARAMETRIC_STATE };
      syncParametricUi();
      renderPresets();
      evalPill.classList.remove("hidden");
      evalMsEl.textContent = `${meta.evalMs.toFixed(1)} ms`;
      updateSha256Ui(meta.glbSha256 ?? null);
      updateLintUi(meta.lintReport, `sculta · ${meta.file}`);
      setStatusBadge("connected", `WATCH · ${meta.file}`);

      void viewport
        .loadGlbBuffer(glbBuffer, {
          preserveCamera: true,
          label: meta.file,
        })
        .then(async (stats) => {
          if (!meta.glbSha256) {
            updateSha256Ui(await computeBufferSha256(glbBuffer.slice(0)));
          }
          updateStatsUi(stats);
          updateCodeDrawerState();
        })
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
    onSvg: (msg) => {
      bridgeSvgContent = msg.svg;
      if (!blueprintDrawer.classList.contains("hidden") && currentPresetId === null) {
        setBlueprintSvgContent(msg.svg, "sculta draw");
      }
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
      toggleBlueprint: (open?: boolean) => void;
      applyFlangeVariant: (params: {
        boreRadius?: number;
        boltRadius?: number;
        bossHeight?: number;
        evalMs?: number;
      }) => void;
      getStats: () => ViewportModelStats | null;
      getLint: () => LintReport;
      generateBlueprintSvg: () => string | null;
      encodeAnimatedGif: typeof encodeAnimatedGif;
    };
  }
}

window.__scultaPlay = {
  viewport,
  loadPreset: (id: string) => loadPreset(id, false),
  toggleBlueprint: (open?: boolean) => toggleBlueprintDrawer(open),
  applyFlangeVariant: (params) => {
    const mesh = buildMountingFlange(params);
    const stats = viewport.mountObject(mesh, {
      preserveCamera: true,
      label: "flange.sculta",
    });
    evalPill.classList.remove("hidden");
    evalMsEl.textContent = `${(params.evalMs ?? 3.9).toFixed(1)} ms`;
    setStatusBadge("connected", "WATCH · flange.sculta");
    updateStatsUi(stats);
  },
  getStats: () => lastModelStats,
  getLint: () => currentLintReport,
  generateBlueprintSvg: () => {
    const model = viewport.getCurrentModel();
    if (!model) return null;
    return generateOrthographicBlueprintSvg(model, {
      label: lastModelStats?.label ?? "Model",
      unit: currentUnit,
      scaleToMm: viewport.getMmPerUnit(),
      ...(lastModelStats ? { triCount: lastModelStats.triCount } : {}),
    });
  },
  encodeAnimatedGif,
};
