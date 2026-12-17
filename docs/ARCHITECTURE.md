# Architecture Design — `sculta-play`

## 1. Core Design Philosophy

`sculta-play` is a **zero-backend, browser-rendered 3D visual playground and local hot-reload companion** for [`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta).

Key architectural principles:
1. **Strict Subprocess & License Isolation**: `sculta-play` is MIT-licensed and does not statically link or bundle GPL-3.0 `sculta` source/binaries into its distribution. In local `--watch` mode, `sculta-play` spawns the user's installed `sculta` executable as a child process (`sculta eval --strict --out <tmp.glb>`) and streams the resulting standard glTF 2.0 (`.glb`) / SVG artifacts to the browser over `127.0.0.1`.
2. **Sub-50ms Agent Iteration Loop**: Coding agents write `.sculta` files frequently. Debounced filesystem watching (`~40ms`), temporary atomic artifact writes, and binary WebSocket delivery keep edit-to-frame latency imperceptible while preserving user camera orbit state.
3. **Game-Grade 60fps PBR Viewport**: Built on Three.js WebGL2 with pre-filtered studio environment maps (`PMREMGenerator`), tone-mapped metallic/roughness rendering, edge-crease highlighting, and hardware clipping planes (`renderer.localClippingEnabled = true`).
4. **100% Self-Contained Build**: Standard TypeScript + Vite + Three.js dependencies resolved exclusively from public npmjs—clone, install, and build with zero private dependencies.

---

## 2. Layered Module Topology

| Module | Path | Responsibilities |
| :--- | :--- | :--- |
| **CLI Entry** | `src/cli.ts` | Zero-dependency argument parsing (`--watch`, `--port`, `--sculta-bin`), lifecycle management, graceful Ctrl+C cleanup |
| **Local Watch Bridge** | `src/bridge/` | Debounced `.sculta` file watcher, isolated `sculta` subprocess runner with timeout protection, structured stderr/lint parser, `127.0.0.1` HTTP + WebSocket server |
| **PBR Viewport** | `src/viewport/` | Three.js WebGL2 canvas, `GLTFLoader` binary buffer swap, `OrbitControls` state preservation, PMREM studio lighting, wireframe/edges overlay, unit grid (`mm`/`m`) |
| **Section Slicer** | `src/slicer/` | Real-time X/Y/Z clipping planes with stencil cross-section cap visualization and numeric plane coordinate readout |
| **Inspector & Export** | `src/ui/` | Split-pane SVG technical blueprint viewer (`sculta draw`), `sculta lint` diagnostic badges, one-click `.3mf`/`.stl`/`.step`/`.glb` export trigger, camera presets |

---

## 3. `--watch` Hot-Reload Data Flow

1. **Agent Saves Script**: An AI coding agent or editor updates `model.sculta`.
2. **Debounced Subprocess Eval**: `bridge` waits ~40ms for rapid writes to settle, then executes `sculta eval --strict --out <cache>/model.glb --draw <cache>/model.svg` with a bounded timeout and captures JSON diagnostics (`sculta inspect --lint`).
3. **Atomic Binary Push**: On exit code `0`, `bridge` sends a JSON metadata frame (`{ type: "mesh", evalMs, triCount, lint }`) followed by the raw binary `.glb` payload over WebSocket on `127.0.0.1`. On non-zero exit, it sends a structured error frame without clearing the last valid 3D model.
4. **Zero-Jank Buffer Swap**: `viewport` parses the `.glb` in memory, disposes previous geometries/materials cleanly to prevent GPU VRAM leaks, and mounts the new scene while keeping the exact camera position and clipping-plane offsets intact.

---

## 4. Security & Performance Budgets

- **Loopback Binding Only**: The local HTTP/WebSocket bridge binds strictly to `127.0.0.1` by default and never executes arbitrary shell strings—arguments are passed to `spawn(scultaBin, args, { shell: false })`.
- **VRAM Hygiene**: Every hot-reload cycle explicitly calls `.dispose()` on replaced `BufferGeometry`, `Material`, and `Texture` instances so hundreds of consecutive agent edits never bloat browser GPU memory.
- **Frame Budget**: Target steady **60fps** (`<16.6ms` frame time) for meshes up to 500k triangles on integrated and discrete GPUs.
