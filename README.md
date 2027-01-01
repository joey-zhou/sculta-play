<div align="center">

# sculta-play

**60fps Metallic PBR WebGL2 Live Playground, Interactive Cross-Section Slicer & `--watch` Hot-Reload Viewport for [`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta)**

[English](./README.md) | [简体中文](./README_CN.md) | [Architecture](./docs/ARCHITECTURE.md)

[![npm](https://img.shields.io/npm/v/sculta-play.svg)](https://www.npmjs.com/package/sculta-play)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6.svg)](https://www.typescriptlang.org/)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL2-black.svg)](https://threejs.org/)
[![Vite](https://img.shields.io/badge/Vite-7.3-646CFF.svg)](https://vite.dev/)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-339933.svg)](https://nodejs.org/)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-38bdf8.svg)](https://joey-zhou.github.io/sculta-play/)

**▶ [Launch Zero-Install Live 3D Playground (GitHub Pages)](https://joey-zhou.github.io/sculta-play/)** — inspect 5 built-in metallic CAD parts with **Studio Softbox PBR** reflections, ground contact shadows, real-time parametric bevel/scale/material controls, live X/Y/Z slicing, `Sculta-Pipe` source drawer, dimensioned `.svg` blueprints, and one-click `1270×760` showcase PNG export right in your browser (relative `./assets/...` build also ready for Hugging Face Static Spaces such as `zzq980308/sculta-play`).

![sculta-play live PBR hot-reload, X/Y/Z cross-section slicer, orthographic SVG blueprint, and 3MF export demo](https://raw.githubusercontent.com/joey-zhou/sculta-play/main/docs/demo.gif)

</div>

---

## Why `sculta-play`?

[`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta) is a blazing-fast pure-Rust headless 3D modeling engine built for AI agents—evaluating `Sculta-Pipe` scripts into watertight `.glb`, `.3mf`, `.step`, and `.svg` models in milliseconds.

Because Sculta is intentionally **headless**, inspecting geometry while coding agents (Claude Code, Codex, Cursor, OpenCode) iterate on a part means repeatedly opening static quad-view PNGs or manually reloading files in a heavy desktop CAD tool.

**`sculta-play`** closes that visual loop with a zero-backend browser viewport and local `--watch` hot-reload bridge:

| Capability | Stock Headless `sculta` CLI / MCP | `sculta-play` (Live Visual Viewport) |
| :--- | :--- | :--- |
| **Visual Feedback** | Static 4-view PNG snapshots per run | **60fps orbitable Three.js WebGL2 PBR studio** with environment lighting, wireframe toggle, and camera bookmarks |
| **Agent Iteration Loop** | Re-run command and inspect output files manually | **`npx sculta-play --watch model.sculta`** auto-rebuilds on every agent file save and swaps the live 3D mesh in `<50ms` |
| **Internal Wall Inspection** | Text-only `section(part, z)` area queries | **Interactive X/Y/Z clipping-plane slider** slicing models live in 3D to visually inspect bores, ribs, and wall thickness |
| **Print & CAD Handoff** | Separate CLI flags per output format | **One-click export** (`1270×760` showcase `.png`, Z-up mm `.3mf`/`.stl`, `.step`, visible-filtered `.glb`, `.svg`, and vector `.pdf` blueprints) |
| **Scene & Material Fidelity** | Basic single-preview rendering | **Studio Softbox / Room / Contrast** env presets, **Ground Contact Shadow** toggle, embedded glTF `cameras` & `KHR_lights_punctual` lights, `vertexColors`, `emissiveMap`, and deterministic **SHA-256** output hash |
| **Zero-Install Exploration** | Local CLI setup required | **Static GitHub Pages / HF Static Space playground** with live bevel/scale/finish/metalness/roughness panel, split-pane `Sculta-Pipe` source drawer, and `.glb` drop support |

> **Independent Community Project & License Notice**: `sculta-play` is an independent community companion project built for [`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta) (not affiliated with the Sculta authors). Upstream `wrong-nebula/sculta` switched from GPL-3.0 to the **MIT** license starting with **`v0.6.0`** (2026-12-28). `sculta-play` itself is **MIT**-licensed and continues to invoke your locally installed `sculta` CLI as an isolated subprocess (`shell: false`)—preserving zero-bundled-binary purity as well as clean license isolation for users running legacy GPL-licensed `sculta < v0.6.0` releases.

---

## Architecture Overview

```mermaid
flowchart LR
    Agent["Coding Agent / Editor\n(Claude Code / Codex / Cursor / VS Code)"] -->|Writes .sculta| FS["Local File Watcher\n(sculta-play --watch)"]
    FS -->|Isolated Subprocess| CLI["User's Local sculta CLI\n(eval --strict --out .glb/.svg)"]
    CLI -->|GLB + SVG + Diagnostics| Bridge["Local HTTP + WebSocket Server\n(127.0.0.1:4173)"]
    Bridge -->|Binary Mesh Push| Studio["Browser 60fps PBR Viewport\n(Three.js WebGL2 + PMREM Studio Light)"]
    Studio --> Slicer["Live X/Y/Z Section Slicer\n& Wall-Thickness HUD"]
    Studio --> Export["One-Click Export\n(.3mf / .step / .stl / .svg)"]
```

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the local WebSocket protocol, Three.js PBR material pipeline, clipping-plane cap rendering, and subprocess license boundary details.

---

## Key Features (`v0.3.0`)

- **Studio PBR Softbox Reflections & Ground Contact Shadows (`sculta v0.5.1`+ Visual Alignment)**
  - Switch between procedural **Softbox** (default), **Room**, and **Contrast** PMREM environment presets with zero GPU leaks on swap, plus an independent **Ground Contact Shadow** toggle (radial AO contact decal + soft directional shadow floor) decoupled from the grid toggle for clean studio captures.
  - Preserves full `sculta` glTF fidelity: `vertexColors` (`COLOR_0`), `emissiveMap`, embedded `cameras` switcher, and `KHR_lights_punctual` Studio HDRI / Scene Lights toggle. All geometries, materials, textures, and light shadow maps are disposed cleanly on every hot-reload.
- **Deterministic SHA-256 Builds & Strict Boolean Diagnostics (`sculta v0.6.0` Alignment)**
  - Displays the deterministic **SHA-256** output hash in Telemetry (one-click copy; sourced from the bridge `glbSha256` / `X-Content-SHA256` header or WebCrypto for gallery/dropped `.glb` files).
  - Extracts structured error codes and renders actionable troubleshooting hints inside the error banner for strict-mode boolean and determinism diagnostics such as `SCULTA_BOOLEAN_APPROXIMATE`, `SCULTA_BOOLEAN_FAILED`, `SCULTA_NON_MANIFOLD`, and `SCULTA_DETERMINISM_MISMATCH`.
- **Interactive Parametric Studio & `1270×760` Showcase PNG Export**
  - Adjust **Finish Theme** (`Native`, `Steel`, `Titanium`, `Brass`, `Copper`, `Anodized`), **Bevel** (`0.0×–2.0×` live rebuild on procedural gallery presets), **Scale** (`0.5×–1.8×`), **Metalness**, and **Roughness** right in the browser while preserving emissive accents and lossless `Native` restoration.
  - Export razor-sharp **`1270×760` PNG showcase covers** (Product Hunt / OG aspect ratio), print-ready **Z-up millimeter `.3mf` & `.stl`**, visible-filtered `.glb`, `.step`, `.svg`, and vector `.pdf` blueprints (`sculta eval --draw <out>.pdf`).
- **Sub-50ms `--watch` Agent Hot-Reload, Section Slicer & Source Drawer**
  - Point `sculta-play --watch gear-drive.sculta` at your script, open the collapsible **Code** drawer (`C`) to copy or edit/save inline (`Ctrl+S`), drag X/Y/Z clipping planes with cut-contour highlights, inspect clickable `sculta inspect --lint` diagnostics, toggle assembly tree parts, and record 360° turntable `.gif`/`.webm` loops (`Rec ▾`).

---

## Quick Start

```bash
# 1. Install Sculta CLI locally (native binary or npm `sculta-3d`, optional for Gallery / .glb drop mode)
npm i -g sculta-3d   # or install the native Rust binary from wrong-nebula/sculta
sculta --version

# 2. Launch live hot-reload against any of the 5 verified example scripts
npx sculta-play --watch examples/gear-drive.sculta
# Also included (verified watertight against sculta v0.4.7 / v0.4.8):
#   examples/flange.sculta | examples/heatsink.sculta | examples/bearing-housing.sculta | examples/valve-block.sculta

# 3. Or start the standalone local gallery without installing Sculta
npx sculta-play

# 4. Local development & verification
git clone https://github.com/joey-zhou/sculta-play.git
cd sculta-play
pnpm install
pnpm run dev        # Open standalone PBR gallery & drag-and-drop .glb studio
pnpm run typecheck && pnpm test && pnpm run build
```

### Requirements

- **Node.js 22+** (LTS)
- A locally installed [`sculta`](https://github.com/wrong-nebula/sculta) binary on `PATH` (or passed via `--sculta-bin`)
- Any modern WebGL2-capable browser (Chrome, Edge, Firefox, Safari)

---

## Roadmap

- [x] **M0 — Repository Scaffold & Architecture**: MIT TypeScript/Vite/Three.js skeleton, zero-dependency CLI argument parser, and subprocess isolation spec.
- [x] **M1 — 60fps PBR Viewport, Section Slicer & `--watch` Hot-Reload Bridge**: Local `127.0.0.1` HTTP/WS bridge, 40ms debounced watcher, isolated `sculta` subprocess runner (`shell: false`, 15s timeout), binary WebSocket `.glb` streaming, PMREM metallic studio lighting, VRAM disposal hygiene, persistent camera state, live X/Y/Z cross-section slicer, and static GitHub Pages gallery with 4 built-in metallic parts + drag-and-drop `.glb`.
- [x] **M2 — Interactive Section Slicer, Lint HUD & Blueprints**: Real-time X/Y/Z clipping planes with geometric cut-contour edge highlighting, `sculta inspect --lint` diagnostic popover, side-by-side zoomable `.svg` engineering blueprint drawer (`sculta draw` or client 3-view projection), and one-click `.3mf`/`.stl`/`.step`/`.glb`/`.svg` export.
- [x] **M3 — Static GitHub Pages Playground, Assembly Tree & 360° Recorder**: Hosted zero-install browser gallery workflow (`dist/web`), interactive multi-part Assembly Tree (hide/highlight/isolate), drag-and-drop `.glb` inspection, and built-in zero-dependency 360° turntable `.gif` / `.webm` recorder.
- [x] **v0.2.0 — `sculta v0.4.8` Full Fidelity, Vector PDF & Split-Pane Source Drawer**: Embedded glTF `cameras` switcher & `KHR_lights_punctual` Studio HDRI / Scene Lights toggle, `vertexColors` + `emissiveMap` rendering & disposal hygiene, vector `.pdf` blueprint export via `sculta eval --draw <out>.pdf` (with graceful fallback), collapsible `Sculta-Pipe` source drawer (copy in Gallery / live edit & save in `--watch`), and verified `examples/gear-drive.sculta` + pre-generated `public/models/gear-drive.glb`.
- [x] **v0.3.0 — `sculta v0.6.0` MIT / Determinism, Studio Softbox PBR & Parametric Gallery**: Updated MIT license alignment for upstream `sculta >= v0.6.0` (keeping subprocess isolation for older GPL installs), deterministic SHA-256 build hash telemetry & headers, structured strict-mode boolean error hints (`SCULTA_BOOLEAN_APPROXIMATE`, etc.), switchable Studio Softbox / Room / Contrast environments + Ground Contact Shadow toggle, interactive gallery bevel/scale/finish/metalness/roughness controls, Z-up millimeter `.stl` & visible-filtered `.glb` exports, and one-click `1270×760` Product Hunt / OG showcase PNG export.

---

## Sculta Community Ecosystem

- **[`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta)** — The pure-Rust headless B-rep 3D modeling engine & MCP server that `sculta-play` pairs with.
- **[`ScultOMattic 3DVM`](https://github.com/soulclayDj/scultomatic)** ([Live App](https://soulclaydj.github.io/scultomatic/)) — A retro-futuristic browser vending machine built on Sculta WASM for turning live parameter dials and dispensing `.glb`, `.stl`, `.3mf`, `.step`, and `.svg` parts.

## Contributing

Issues and pull requests are welcome. Please keep the `sculta` engine integration decoupled via subprocess execution or external runtime interfaces so `sculta-play` stays lightweight, self-contained, and cleanly compatible across both `sculta >= v0.6.0` (MIT) and legacy `sculta < v0.6.0` (GPL-3.0).

## License

Licensed under the [MIT License](./LICENSE). Copyright (c) 2026 JoeyZhou.
