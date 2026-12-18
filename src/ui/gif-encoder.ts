// 零外部依赖 GIF89a 动画编码器（Median-Cut 256 色自适应调色板 + 2x2 Bayer 有序抖动 + 可变长 LZW 压缩）

export interface GifFrameInput {
  /** RGBA 8-bit 像素数据（长度 = width * height * 4） */
  rgba: Uint8Array;
  /** 帧延迟毫秒（GIF 精度为 10ms） */
  delayMs: number;
}

export interface GifEncodeOptions {
  width: number;
  height: number;
  /** 0 表示无限循环 */
  loopCount?: number;
  dither?: boolean;
}

interface ColorBox {
  rMin: number;
  rMax: number;
  gMin: number;
  gMax: number;
  bMin: number;
  bMax: number;
  indices: number[];
  count: number;
}

// 2x2 Bayer 矩阵，让金属 PBR 高光渐变在 256 色调色板下无明显色带断层
const BAYER_2X2 = [
  [-6, 4],
  [2, -2],
] as const;

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : n;
}

// 5-5-5 位色盒直方图 + Median-Cut 聚类提取 256 色自适应调色板
export function buildMedianCutPalette(
  rgba: Uint8Array,
  maxColors = 256,
): Uint8Array {
  const hist = new Uint32Array(32768);
  const pixelCount = rgba.length >>> 2;
  const stride = pixelCount > 240_000 ? 4 : pixelCount > 80_000 ? 2 : 1;

  for (let p = 0; p < pixelCount; p += stride) {
    const off = p << 2;
    const r5 = rgba[off]! >> 3;
    const g5 = rgba[off + 1]! >> 3;
    const b5 = rgba[off + 2]! >> 3;
    const bin = (r5 << 10) | (g5 << 5) | b5;
    hist[bin] = hist[bin]! + 1;
  }

  const nonEmpty: number[] = [];
  let totalCount = 0;
  for (let i = 0; i < 32768; i++) {
    const c = hist[i]!;
    if (c > 0) {
      nonEmpty.push(i);
      totalCount += c;
    }
  }

  const makeBox = (indices: number[]): ColorBox => {
    let rMin = 31;
    let rMax = 0;
    let gMin = 31;
    let gMax = 0;
    let bMin = 31;
    let bMax = 0;
    let count = 0;
    for (let i = 0; i < indices.length; i++) {
      const bin = indices[i]!;
      const r = (bin >> 10) & 31;
      const g = (bin >> 5) & 31;
      const b = bin & 31;
      if (r < rMin) rMin = r;
      if (r > rMax) rMax = r;
      if (g < gMin) gMin = g;
      if (g > gMax) gMax = g;
      if (b < bMin) bMin = b;
      if (b > bMax) bMax = b;
      count += hist[bin]!;
    }
    return { rMin, rMax, gMin, gMax, bMin, bMax, indices, count };
  };

  const boxes: ColorBox[] = nonEmpty.length > 0 ? [makeBox(nonEmpty)] : [];

  while (boxes.length > 0 && boxes.length < maxColors) {
    // 选取跨度最大且像素数 > 1 的盒子做切分
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]!;
      if (b.indices.length <= 1) continue;
      const span = Math.max(b.rMax - b.rMin, b.gMax - b.gMin, b.bMax - b.bMin);
      const score = span * Math.sqrt(b.count);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;

    const target = boxes[bestIdx]!;
    const rSpan = target.rMax - target.rMin;
    const gSpan = target.gMax - target.gMin;
    const bSpan = target.bMax - target.bMin;

    if (gSpan >= rSpan && gSpan >= bSpan) {
      target.indices.sort((a, b) => ((a >> 5) & 31) - ((b >> 5) & 31));
    } else if (rSpan >= bSpan) {
      target.indices.sort((a, b) => ((a >> 10) & 31) - ((b >> 10) & 31));
    } else {
      target.indices.sort((a, b) => (a & 31) - (b & 31));
    }

    const half = target.count / 2;
    let acc = 0;
    let split = 1;
    for (let i = 0; i < target.indices.length - 1; i++) {
      acc += hist[target.indices[i]!]!;
      if (acc >= half) {
        split = i + 1;
        break;
      }
    }

    const left = makeBox(target.indices.slice(0, split));
    const right = makeBox(target.indices.slice(split));
    boxes.splice(bestIdx, 1, left, right);
  }

  const palette = new Uint8Array(256 * 3);
  if (totalCount === 0) return palette;

  for (let i = 0; i < boxes.length && i < 256; i++) {
    const box = boxes[i]!;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let wSum = 0;
    for (let j = 0; j < box.indices.length; j++) {
      const bin = box.indices[j]!;
      const w = hist[bin]!;
      rSum += (((bin >> 10) & 31) * 255 / 31) * w;
      gSum += (((bin >> 5) & 31) * 255 / 31) * w;
      bSum += ((bin & 31) * 255 / 31) * w;
      wSum += w;
    }
    const pOff = i * 3;
    palette[pOff] = Math.round(rSum / wSum);
    palette[pOff + 1] = Math.round(gSum / wSum);
    palette[pOff + 2] = Math.round(bSum / wSum);
  }

  return palette;
}

function quantizeFramePixels(
  rgba: Uint8Array,
  width: number,
  height: number,
  palette: Uint8Array,
  dither: boolean,
): Uint8Array {
  // 5-5-5 查表缓存，避免逐像素遍历 256 色调色板
  const lut = new Int16Array(32768).fill(-1);
  const out = new Uint8Array(width * height);

  const findNearest = (r5: number, g5: number, b5: number): number => {
    const bin = (r5 << 10) | (g5 << 5) | b5;
    const cached = lut[bin]!;
    if (cached >= 0) return cached;

    const r = (r5 << 3) | (r5 >> 2);
    const g = (g5 << 3) | (g5 >> 2);
    const b = (b5 << 3) | (b5 >> 2);
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < 256; i++) {
      const po = i * 3;
      const dr = r - palette[po]!;
      const dg = g - palette[po + 1]!;
      const db = b - palette[po + 2]!;
      // 人眼绿色通道权重稍高
      const dist = dr * dr * 2 + dg * dg * 4 + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
        if (dist === 0) break;
      }
    }
    lut[bin] = bestIdx;
    return bestIdx;
  };

  for (let y = 0; y < height; y++) {
    const bayerRow = BAYER_2X2[y & 1]!;
    const rowBase = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowBase + x;
      const off = idx << 2;
      const bias = dither ? bayerRow[x & 1]! : 0;
      const r5 = clampByte(rgba[off]! + bias) >> 3;
      const g5 = clampByte(rgba[off + 1]! + bias) >> 3;
      const b5 = clampByte(rgba[off + 2]! + bias) >> 3;
      out[idx] = findNearest(r5, g5, b5);
    }
  }
  return out;
}

// GIF89a 变长 LZW 压缩（minCodeSize=8，Clear=256，EOI=257，表满 4096 时发射 Clear 重置）
export function lzwCompress(indexed: Uint8Array, minCodeSize = 8): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  const maxTableSize = 4096;

  // 紧凑哈希字典：key = (prefix << 8) | suffix -> code
  const hashSize = 8192;
  const keys = new Int32Array(hashSize).fill(-1);
  const vals = new Int16Array(hashSize);

  const bytesOut: number[] = [minCodeSize];
  const blockBuf = new Uint8Array(255);
  let blockLen = 0;

  let bitBuf = 0;
  let bitCount = 0;

  const flushBlock = (): void => {
    if (blockLen === 0) return;
    bytesOut.push(blockLen);
    for (let i = 0; i < blockLen; i++) bytesOut.push(blockBuf[i]!);
    blockLen = 0;
  };

  const emitCode = (code: number, size: number): void => {
    bitBuf |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      blockBuf[blockLen++] = bitBuf & 0xff;
      if (blockLen === 255) flushBlock();
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;

  const resetTable = (): void => {
    keys.fill(-1);
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  };

  emitCode(clearCode, codeSize);

  if (indexed.length > 0) {
    let prefix = indexed[0]!;
    for (let i = 1; i < indexed.length; i++) {
      const k = indexed[i]!;
      const composite = (prefix << 8) | k;
      let slot = ((composite * 2654435761) >>> 19) & (hashSize - 1);
      let found = -1;
      while (keys[slot] !== -1) {
        if (keys[slot] === composite) {
          found = vals[slot]!;
          break;
        }
        slot = (slot + 1) & (hashSize - 1);
      }

      if (found !== -1) {
        prefix = found;
      } else {
        emitCode(prefix, codeSize);
        if (nextCode < maxTableSize) {
          keys[slot] = composite;
          vals[slot] = nextCode;
          if (nextCode === 1 << codeSize && codeSize < 12) {
            codeSize += 1;
          }
          nextCode += 1;
        } else {
          emitCode(clearCode, codeSize);
          resetTable();
        }
        prefix = k;
      }
    }
    emitCode(prefix, codeSize);
  }

  emitCode(eoiCode, codeSize);
  if (bitCount > 0) {
    blockBuf[blockLen++] = bitBuf & 0xff;
  }
  flushBlock();
  bytesOut.push(0); // Sub-block terminator
  return new Uint8Array(bytesOut);
}

export function encodeAnimatedGif(
  frames: readonly GifFrameInput[],
  options: GifEncodeOptions,
): Uint8Array {
  const { width, height } = options;
  if (width <= 0 || height <= 0 || frames.length === 0) {
    throw new Error("GIF requires positive dimensions and at least one frame.");
  }

  const loopCount = options.loopCount ?? 0;
  const dither = options.dither ?? true;
  const chunks: Uint8Array[] = [];

  // 1. Header + Logical Screen Descriptor（不写全局表，每帧携带自适应 256 色局部表保证色彩精准）
  const header = new Uint8Array(13);
  header.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // "GIF89a"
  const hv = new DataView(header.buffer);
  hv.setUint16(6, width, true);
  hv.setUint16(8, height, true);
  header[10] = 0x70; // Color resolution 8-bit, no GCT
  header[11] = 0;
  header[12] = 0;
  chunks.push(header);

  // 2. NETSCAPE2.0 循环扩展
  const netscape = new Uint8Array([
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
    0x03, 0x01,
    loopCount & 0xff, (loopCount >> 8) & 0xff,
    0x00,
  ]);
  chunks.push(netscape);

  // 3. 逐帧写入 GCE + Image Descriptor + Local Color Table + LZW 数据
  for (const frame of frames) {
    if (frame.rgba.length !== width * height * 4) {
      throw new Error(
        `Frame RGBA length mismatch: expected ${width * height * 4}, got ${frame.rgba.length}`,
      );
    }
    const delayCs = Math.max(2, Math.round(frame.delayMs / 10));
    const gce = new Uint8Array([
      0x21, 0xf9, 0x04,
      0x04, // Disposal: do not dispose
      delayCs & 0xff, (delayCs >> 8) & 0xff,
      0x00,
      0x00,
    ]);
    chunks.push(gce);

    const imgDesc = new Uint8Array(10);
    imgDesc[0] = 0x2c;
    const iv = new DataView(imgDesc.buffer);
    iv.setUint16(1, 0, true);
    iv.setUint16(3, 0, true);
    iv.setUint16(5, width, true);
    iv.setUint16(7, height, true);
    imgDesc[9] = 0x87; // Local Color Table flag + 256 colors (2^(7+1))
    chunks.push(imgDesc);

    const palette = buildMedianCutPalette(frame.rgba, 256);
    chunks.push(palette);

    const indexed = quantizeFramePixels(frame.rgba, width, height, palette, dither);
    chunks.push(lzwCompress(indexed, 8));
  }

  // 4. GIF Trailer
  chunks.push(new Uint8Array([0x3b]));

  let totalBytes = 0;
  for (const c of chunks) totalBytes += c.byteLength;
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
