# Changelog

All notable changes to `sculta-play` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2027-01-01

### Added
- **Aligned with `sculta v0.6.0` (MIT + deterministic builds)**:
  - Computed deterministic **SHA-256** output hash (`glbSha256`) for evaluated `.glb` artifacts across the bridge runner, WebSocket `mesh` metadata, `/api/health`, `X-Content-SHA256` response headers, and Telemetry UI (with one-click copy, plus client-side WebCrypto SHA-256 for gallery/dropped `.glb` files).
  - Structured error-code extraction and friendly troubleshooting hints (`hint`) for strict-mode boolean and determinism codes (e.g., `SCULTA_BOOLEAN_APPROXIMATE`, `SCULTA_BOOLEAN_FAILED`, `SCULTA_NON_MANIFOLD`, `SCULTA_DETERMINISM_MISMATCH`) in both the runner parser and `#error-banner`.
- **Studio PBR Softbox & Ground Contact Shadows (aligned with `sculta v0.5.1`)**:
  - Added procedural switchable environment lighting presets (**Softbox** default, **Room**, **Contrast**) in `src/viewport/environment.ts` with clean GPU disposal on switch.
  - Added an independent **Ground Contact Shadow** toggle (layered soft radial AO contact decal + directional `ShadowMaterial`), decoupled from the engineering grid toggle for clean studio captures.
- **Interactive Parametric Studio & `1270×760` Showcase PNG Export**:
  - Added real-time **Studio & Material** controls in the static browser gallery: finish theme swatches (`Native`, `Steel`, `Titanium`, `Brass`, `Copper`, `Anodized`), `Bevel` (`0.0×–2.0×` live geometry rebuild on procedural CAD presets), `Scale` (`0.5×–1.8×`), `Metal` and `Rough` overrides (preserving emissive indicator rings and lossless restore of `vertexColors` when returning to `Native`).
  - Added one-click **`1270×760` HD Showcase PNG** export (Product Hunt / OG cover aspect ratio) with native-resolution WebGL2 capture and frosted model caption badge.
- **GLB / STL Export Optimization**:
  - Added optional `scaleToMm`, `zUp` (resting flat on `Z=0`), and `onlyVisible` support to `exportObjectToStl` without mutating live scene geometry, and passed `onlyVisible: true` to `exportObjectToGlb` from the toolbar.

### Changed
- Updated `README.md`, `README_CN.md`, and `docs/ARCHITECTURE.md` to reflect upstream `wrong-nebula/sculta >= v0.6.0` transitioning to the **MIT** license (while preserving isolated subprocess execution for older GPL-licensed `sculta < v0.6.0` installs and zero-bundled-binary MIT purity).
- Bumped CLI `VERSION` and `package.json` to `0.3.0`.

## [0.2.0] - 2026-12-24

### Added
- Full `sculta v0.4.8` fidelity: embedded glTF `cameras` switcher, `KHR_lights_punctual` Studio HDRI / Scene Lights toggle, `vertexColors` (`COLOR_0`), and `emissiveMap` normalization with full disposal hygiene.
- Vector `.pdf` blueprint export via `sculta eval --draw <out>.pdf` with graceful fallback guidance on older binaries or WASM wrappers.
- Collapsible split-pane `Sculta-Pipe` source drawer (read-only copy in Gallery, live edit & `Ctrl+S` save in `--watch` mode via loopback-protected `/api/source`).
- Verified `examples/gear-drive.sculta` and pre-generated `public/models/gear-drive.glb`.

## [0.1.1] - 2026-12-21

### Added
- OIDC npm Trusted Publishing release workflow and npm package release.
- Aligned bridge runner and scale-invariant viewport with `sculta v0.4.7`, plus verified example scripts (`flange.sculta`, `heatsink.sculta`, `bearing-housing.sculta`, `valve-block.sculta`).

## [0.1.0] - 2026-12-21

### Added
- Initial public release: 60fps Three.js WebGL2 PBR studio viewport, `127.0.0.1` HTTP/WS `--watch` hot-reload bridge, X/Y/Z cross-section slicer with cut-contour highlighting, `sculta inspect --lint` diagnostics, orthographic `.svg` blueprint drawer, assembly tree, 360° turntable `.gif`/`.webm` recorder, and `.3mf`/`.stl`/`.step`/`.glb`/`.svg` export.
