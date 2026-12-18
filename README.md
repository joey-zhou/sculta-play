<div align="center">

# sculta-play

**60fps Metallic PBR WebGL2 Live Playground, Interactive Cross-Section Slicer & `--watch` Hot-Reload Viewport for [`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta)**

[English](./README.md) | [简体中文](./README_CN.md) | [Architecture](./docs/ARCHITECTURE.md)

[![License](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6.svg)](https://www.typescriptlang.org/)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL2-black.svg)](https://threejs.org/)
[![Vite](https://img.shields.io/badge/Vite-7.3-646CFF.svg)](https://vite.dev/)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-339933.svg)](https://nodejs.org/)
[![Status](https://img.shields.io/badge/Status-Active%20Development-yellow.svg)](#roadmap)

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
| **Print & CAD Handoff** | Separate CLI flags per output format | **One-click export** (`.3mf` for 3D printing, `.stl`, `.step`, `.glb`, and dimensioned `.svg` technical blueprints) |
| **Zero-Install Exploration** | Local CLI setup required | **Static GitHub Pages playground** (loads local `.glb` exports or user-configured evaluation bridge directly in browser) |

> **Independent Community Project & License Notice**: `sculta-play` is an independent community companion project built for [`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta) (not affiliated with the Sculta authors). `sculta-play` itself is licensed under **MIT** and never bundles GPL-licensed engine code into its distribution—it invokes your locally installed `sculta` CLI as an isolated subprocess to produce standard `.glb`/`.svg` artifacts for rendering.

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

## Planned Features

- **60fps Metallic PBR Viewport**
  - Calibrated studio HDRI reflections (PMREM) faithfully rendering `Sculta-Pipe` `mat(...)` metallic/roughness factors, crisp edge-crease overlays, grid scales in `mm` / `m`, and instant orbit/orthographic presets (`1`–`6` hotkeys).
- **Sub-50ms `--watch` Agent Hot-Reload**
  - Point `sculta-play --watch flange.sculta` at the script your AI coding agent is editing. Every save triggers debounced subprocess evaluation, diffs diagnostics, and seamlessly swaps the GPU buffer without resetting your camera angle.
- **Interactive 3D Cross-Section Slicer & Lint HUD**
  - Drag X/Y/Z clipping planes in real time to verify clearances, threaded bores, and thin walls, with inline `sculta lint` contact/gap badges (`INTERSECTING`, `CONTACT`, `NEAR_GAP`).
- **Blueprint & 3D-Print Exporter**
  - Toggle side-by-side dimensioned `.svg` technical drawings (`sculta draw`) and export print-ready `.3mf`, `.stl`, or CAD-ready `.step` directly from the toolbar.

---

## Quick Start

```bash
# 1. Make sure you have Sculta installed locally (optional for Gallery / .glb drop mode)
sculta --version

# 2. Launch the live hot-reload viewport against a Sculta script
npx sculta-play --watch examples/flange.sculta

# 3. Local development & verification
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
- [ ] **M3 — Static GitHub Pages Playground & Presets**: Hosted zero-install browser gallery with interactive sample parts, drag-and-drop `.glb` inspection, and turntable GIF/MP4 capture.

---

## Contributing

Issues and pull requests are welcome. Please keep the `sculta` engine integration strictly decoupled via subprocess execution or external runtime interfaces so `sculta-play` remains cleanly MIT-licensed.

## License

Licensed under the [MIT License](./LICENSE). Copyright (c) 2026 JoeyZhou.
