import type { StudioViewport } from "../viewport/viewport.js";
import { encodeAnimatedGif, type GifFrameInput } from "./gif-encoder.js";

export interface TurntableGifOptions {
  width?: number;
  height?: number;
  frames?: number;
  fps?: number;
  onProgress?: (ratio: number) => void;
}

export interface TurntableWebmOptions {
  durationMs?: number;
  fps?: number;
  onProgress?: (ratio: number) => void;
}

// 确定性步进 360° 渲染并编码为无限循环 GIF89a，保证零掉帧且不依赖外部工具
export async function recordTurntableGif(
  viewport: StudioViewport,
  options: TurntableGifOptions = {},
): Promise<Uint8Array> {
  const width = options.width ?? 640;
  const height = options.height ?? 360;
  const frameCount = options.frames ?? 60;
  const fps = options.fps ?? 24;
  const delayMs = Math.round(1000 / fps);

  const offscreen = document.createElement("canvas");
  offscreen.width = width;
  offscreen.height = height;
  const ctx = offscreen.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("2D canvas context unavailable for GIF recording.");
  }

  const savedCamera = viewport.getCameraSnapshot();
  const prevTurntable = viewport.isTurntableEnabled();
  viewport.setTurntable(false);

  const frames: GifFrameInput[] = [];
  const stepAngle = (Math.PI * 2) / frameCount;

  try {
    for (let i = 0; i < frameCount; i++) {
      viewport.renderOnce();
      const src = viewport.getCanvas();
      // 保持纵横比居中裁切/缩放铺满目标 16:9 画布
      const srcAspect = src.width / Math.max(src.height, 1);
      const dstAspect = width / height;
      let sx = 0;
      let sy = 0;
      let sw = src.width;
      let sh = src.height;
      if (srcAspect > dstAspect) {
        sw = Math.round(src.height * dstAspect);
        sx = Math.round((src.width - sw) / 2);
      } else {
        sh = Math.round(src.width / dstAspect);
        sy = Math.round((src.height - sh) / 2);
      }
      ctx.drawImage(src, sx, sy, sw, sh, 0, 0, width, height);
      const img = ctx.getImageData(0, 0, width, height);
      frames.push({
        rgba: new Uint8Array(img.data.buffer),
        delayMs,
      });

      viewport.orbitCameraBy(stepAngle);
      options.onProgress?.((i + 1) / (frameCount + 4));
      // 每 4 帧让出一次主线程以刷新录制进度条
      if ((i & 3) === 3) {
        await new Promise<void>((r) => window.setTimeout(r, 0));
      }
    }
  } finally {
    viewport.restoreCameraSnapshot(savedCamera);
    viewport.setTurntable(prevTurntable);
  }

  const gif = encodeAnimatedGif(frames, {
    width,
    height,
    loopCount: 0,
    dither: true,
  });
  options.onProgress?.(1);
  return gif;
}

// 基于浏览器原生 MediaRecorder 录制 60fps 360° 转盘高清 WebM 视频
export async function recordTurntableWebm(
  viewport: StudioViewport,
  options: TurntableWebmOptions = {},
): Promise<Uint8Array> {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("MediaRecorder is not supported in this browser.");
  }

  const durationMs = options.durationMs ?? 5000;
  const fps = options.fps ?? 60;
  const canvas = viewport.getCanvas();
  const stream = canvas.captureStream(fps);

  const mimeCandidates = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  const mimeType =
    mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(
    stream,
    mimeType ? { mimeType, videoBitsPerSecond: 6_000_000 } : undefined,
  );
  recorder.addEventListener("dataavailable", (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  });

  const stopped = new Promise<Uint8Array>((resolve, reject) => {
    recorder.addEventListener("stop", () => {
      const blob = new Blob(chunks, { type: mimeType || "video/webm" });
      void blob
        .arrayBuffer()
        .then((buf) => resolve(new Uint8Array(buf)))
        .catch(reject);
    });
    recorder.addEventListener("error", () => {
      reject(new Error("WebM recording failed."));
    });
  });

  const savedCamera = viewport.getCameraSnapshot();
  const prevTurntable = viewport.isTurntableEnabled();
  viewport.setTurntable(false);

  recorder.start(100);
  const startedAt = performance.now();
  let lastProgress = 0;

  try {
    await new Promise<void>((resolve) => {
      const step = (now: number) => {
        const progress = Math.min((now - startedAt) / durationMs, 1);
        const deltaAngle = (progress - lastProgress) * Math.PI * 2;
        lastProgress = progress;
        if (deltaAngle > 0) {
          viewport.orbitCameraBy(deltaAngle);
          viewport.renderOnce();
        }
        options.onProgress?.(progress);
        if (progress >= 1) {
          resolve();
        } else {
          requestAnimationFrame(step);
        }
      };
      requestAnimationFrame(step);
    });
  } finally {
    recorder.stop();
    for (const track of stream.getTracks()) track.stop();
    viewport.restoreCameraSnapshot(savedCamera);
    viewport.setTurntable(prevTurntable);
  }

  return stopped;
}
