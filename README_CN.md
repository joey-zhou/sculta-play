<div align="center">

# sculta-play

**面向 [`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta) 的 60fps 金属 PBR WebGL2 实时 3D 工作台、交互式剖面切片与 `--watch` 热重载预览器**

[English](./README.md) | [简体中文](./README_CN.md) | [架构设计](./docs/ARCHITECTURE.md)

[![npm](https://img.shields.io/npm/v/sculta-play.svg)](https://www.npmjs.com/package/sculta-play)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6.svg)](https://www.typescriptlang.org/)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL2-black.svg)](https://threejs.org/)
[![Vite](https://img.shields.io/badge/Vite-7.3-646CFF.svg)](https://vite.dev/)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-339933.svg)](https://nodejs.org/)
[![在线体验](https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%E4%BD%93%E9%AA%8C-GitHub%20Pages-38bdf8.svg)](https://joey-zhou.github.io/sculta-play/)

**▶ [立即打开免安装在线 3D 展厅（GitHub Pages）](https://joey-zhou.github.io/sculta-play/)** — 浏览器直接体验 5 个金属 PBR 机械零件（含全新 `sculta v0.4.8` 斜齿轮-锥齿轮传动组件，内置相机、灯光、顶点色与自发光环）、X/Y/Z 实时剖面切片、可折叠 `Sculta-Pipe` 源码抽屉、矢量三视图蓝图与本地 `.glb` 拖放预览。

![sculta-play 实时金属 PBR 热重载、X/Y/Z 剖面切片、矢量工程蓝图与 3MF 导出演示](./docs/demo.gif)

</div>

---

## 为什么需要 `sculta-play`？

[`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta) 是一款专为 AI 智能体打造的纯 Rust 极速无头 3D 建模引擎，可在毫秒级将 `Sculta-Pipe` 脚本求值为水密 `.glb`、`.3mf`、`.step` 与工程蓝图 `.svg`。

但正因为 Sculta 本身主打**无头（Headless）**，当 Claude Code / Codex / Cursor 等编程智能体反复迭代 3D 零件脚本时，开发者往往只能反复查看静态四视图 PNG，或手工把导出文件拖进笨重的桌面 CAD 软件。

**`sculta-play`** 用零后端浏览器视口 + 本机 `--watch` 热重载桥补齐可视化调试闭环：

| 对比维度 | 原生无头 `sculta` CLI / MCP | `sculta-play`（实时可视化工作台） |
| :--- | :--- | :--- |
| **视觉反馈** | 每次运行输出静态四视图 PNG | **60fps 可旋转 Three.js WebGL2 金属 PBR 工作室**，支持环境反射、线框叠加与标准视角快捷键 |
| **Agent 联调闭环** | 手动重复执行命令并翻看输出文件 | **`npx sculta-play --watch model.sculta`** 监听脚本保存，`<50ms` 无刷新热替换 3D 网格且保持相机视角不变 |
| **内部结构与壁厚排查** | 仅文本输出 `section(part, z)` 截面面积 | **实时 X/Y/Z 交互式剖面切片滑块**，拖拽切开零件直观看孔位、筋位、螺纹与薄壁 |
| **打印与 CAD 导出** | 需手工拼接多组 CLI 导出参数 | **工具栏一键导出**（3D 打印 `.3mf` / `.stl`、参数化 `.step`、`.glb`、`.svg` 与矢量 `.pdf` 工程图） |
| **场景节点与材质保真** | 仅基础静态单视图预览 | **自动识别 `.glb` 内嵌 `cameras` 视角切换**、**`KHR_lights_punctual` 工作室 HDRI / 场景原生光开关**，完整渲染 `vertexColors` 与 `emissiveMap` 并彻底回收显存 |
| **免安装体验** | 需本地安装配置 CLI | **纯静态 GitHub Pages 在线展厅**，支持分屏 `Sculta-Pipe` 源码抽屉（展厅一键复制 / `--watch` 内联编辑保存）与 `.glb` 拖放预览 |

> **独立社区项目与许可声明**：`sculta-play` 是面向 [`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta) 的独立社区可视化伴生项目（与 Sculta 官方无隶属关系）。`sculta-play` 自身采用 **MIT** 开源许可，构建产物中不捆绑任何 GPL 引擎代码，仅通过独立子进程调用用户本机安装的 `sculta` CLI 产出标准 `.glb`/`.svg` 文件进行实时渲染。

---

## 总体架构

```mermaid
flowchart LR
    Agent["编程智能体 / 编辑器\n（Claude Code / Codex / Cursor / VS Code）"] -->|保存 .sculta| FS["本地文件监听\n（sculta-play --watch）"]
    FS -->|独立子进程调用| CLI["用户本机 sculta CLI\n（eval --strict --out .glb/.svg）"]
    CLI -->|GLB + SVG + 诊断信息| Bridge["本地 HTTP + WebSocket 服务\n（127.0.0.1:4173）"]
    Bridge -->|二进制网格推送| Studio["浏览器 60fps PBR 视口\n（Three.js WebGL2 + PMREM 光照）"]
    Studio --> Slicer["实时 X/Y/Z 剖面切片\n与壁厚/Lint 诊断浮层"]
    Studio --> Export["一键导出\n（.3mf / .step / .stl / .svg）"]
```

详细协议格式、Three.js PBR 渲染管线、剖面封口方案及子进程许可隔离边界请参阅 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

---

## 核心特性（`v0.2.0`）

- **60fps 金属 PBR 工作室视口（完整适配 `sculta v0.4.8`）**
  - 内置 PMREM 工作室环境贴图，精准还原 `Sculta-Pipe` `mat(...)` 金属度/粗糙度、**`vertexColors`（`COLOR_0`）** 与 **`emissiveMap`**；自动挂接 `.glb` 内嵌 **`cameras`**（顶栏下拉切换视角）与 **`KHR_lights_punctual` 灯光**（「工作室 HDRI / 场景原生光」切换开关），热重载时在 `disposal.ts` 中彻底释放几何体、材质、贴图（含 `emissiveMap`）与灯光阴影目标。
- **亚 50ms `--watch` 智能体热重载与分屏 `Sculta-Pipe` 源码抽屉**
  - 按 `C` 打开可折叠源码抽屉：展厅模式展示并一键复制当前模型的 `Sculta-Pipe` 源码；本地 `--watch` 模式下支持浏览器内直接微调保存（`Ctrl+S` / **Save & Eval**）触发隔离求值与无刷新热重载，严格锁定相机视角与剖切面。
- **交互式三维剖面切片与 Lint 诊断浮层**
  - 实时拖动 X/Y/Z 硬件剖切平面并高亮呈现切面几何交线与壁厚跨度，顶栏实时展示可点击的 `sculta inspect --lint` 诊断徽章与明细（`WATER-TIGHT`、`INTERSECTING`、`CONTACT`、`NEAR_GAP`）。
- **矢量工程蓝图（`.svg` / `.pdf`）、装配体树与一键导出 / 360° 录制**
  - 分屏缩放对照 `.svg` 矢量三视图工程图（`B`），支持通过本机子进程调用 `sculta eval --draw <out>.pdf` 导出**矢量 PDF 工程图**（旧版 `sculta` 或 WASM 封装会给出优雅降级提示），并通过装配体树隐藏/高亮/隔离零件、录制 360° 转盘 `.gif`/`.webm`（`Rec ▾`）或导出 `.3mf`、`.stl`、`.step`、`.glb`、`.svg`、`.pdf`。

---

## 快速开始

```bash
# 1. 本地安装 Sculta CLI（原生二进制或 npm `sculta-3d`；纯展厅 / 拖放 .glb 预览无需安装）
npm i -g sculta-3d   # 或从 wrong-nebula/sculta 安装原生 Rust 二进制
sculta --version

# 2. 对内置的 5 个实测水密示例脚本启动实时热重载 3D 预览
npx sculta-play --watch examples/gear-drive.sculta
# 同目录还内置（均已通过 sculta v0.4.7 / v0.4.8 水密校验）：
#   examples/flange.sculta | examples/heatsink.sculta | examples/bearing-housing.sculta | examples/valve-block.sculta

# 3. 也可零依赖直接启动纯展厅与 .glb 拖放模式
npx sculta-play

# 4. 本地开发与验证
git clone https://github.com/joey-zhou/sculta-play.git
cd sculta-play
pnpm install
pnpm run dev        # 启动免安装金属 PBR 展厅与 .glb 拖放预览
pnpm run typecheck && pnpm test && pnpm run build
```

### 运行要求

- **Node.js 22+**（LTS）
- 本机 `PATH` 中已安装 [`sculta`](https://github.com/wrong-nebula/sculta)（或通过 `--sculta-bin` 指定可执行文件路径）
- 任意支持 WebGL2 的现代浏览器（Chrome / Edge / Firefox / Safari）

---

## 路线图

- [x] **M0 — 仓库骨架与架构规范**：MIT TypeScript / Vite / Three.js 工程骨架、零依赖 CLI 参数解析与子进程隔离设计文档。
- [x] **M1 — 60fps PBR 视口、实时剖面切片与 `--watch` 热重载桥**：`127.0.0.1` 本地 HTTP/WS 服务、40ms 防抖监听、`shell: false` + 15s 超时隔离 `sculta` 子进程、二进制 WebSocket `.glb` 推送、PMREM 金属工作室光照、严格显存回收、相机视角保持、X/Y/Z 实时剖面切片与内置 4 零件静态 GitHub Pages 展厅。
- [x] **M2 — 交互式剖面切片、Lint 浮层与工程蓝图**：实时 X/Y/Z 硬件剖切与几何切面交线高亮、`sculta inspect --lint` 诊断徽章与浮层、可缩放 `.svg` 矢量三视图工程蓝图侧栏及 `.3mf`/`.stl`/`.step`/`.glb`/`.svg` 一键导出。
- [x] **M3 — 静态 GitHub Pages 展厅、装配体树与 360° 转盘录制**：免安装 GitHub Pages 部署工作流、多零件装配体隐藏/高亮/隔离树、本地 `.glb` 拖放查看及内置零依赖 360° `.gif`/`.webm` 录制器。
- [x] **v0.2.0 — `sculta v0.4.8` 场景全保真、矢量 PDF 与源码抽屉**：支持 `.glb` 内嵌 `cameras` 视角切换与 `KHR_lights_punctual` 工作室 HDRI / 场景原生光开关、`vertexColors` 与 `emissiveMap` 材质渲染及显存彻底释放、本机 `sculta eval --draw <out>.pdf` 矢量 PDF 导出（含旧版优雅降级提示）、可折叠 `Sculta-Pipe` 源码抽屉（展厅复制 / `--watch` 在线保存热重载）与 `examples/gear-drive.sculta` + 预生成 `public/models/gear-drive.glb`。

---

## Sculta 社区生态

- **[`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta)** — `sculta-play` 伴生适配的纯 Rust 无头 B-Rep 3D 建模引擎与 MCP 服务。
- **[`ScultOMattic 3DVM`](https://github.com/soulclayDj/scultomatic)**（[在线体验](https://soulclaydj.github.io/scultomatic/)）— 基于 Sculta WASM 的复古参数旋钮式浏览器 3D 零件生成器，支持实时调参并导出 `.glb`、`.stl`、`.3mf`、`.step` 与 `.svg`。

## 参与贡献

欢迎提交 Issue 与 Pull Request。请保持与 `sculta` 引擎通过独立子进程或外部运行时接口松耦合隔离，确保本仓库持续保持清晰的 MIT 许可边界。

## 开源许可

本项目采用 [MIT License](./LICENSE) 开源许可协议。Copyright (c) 2026 JoeyZhou.
