import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  buildMedianCutPalette,
  buildStoredZip,
  computeCrc32,
  computeShowcaseBadgeLayout,
  encodeAnimatedGif,
  exportObjectTo3mf,
  exportObjectToStl,
  generateOrthographicBlueprintSvg,
  lzwCompress,
  SHOWCASE_PNG_HEIGHT,
  SHOWCASE_PNG_WIDTH,
} from "../src/ui/index.js";
import { disposeObject3D, GALLERY_PRESETS } from "../src/viewport/index.js";

describe("Client 3MF / STL exporters & orthographic SVG blueprint generator", () => {
  it("computes IEEE 802.3 CRC-32 and writes valid PKZIP headers", () => {
    const sample = new TextEncoder().encode("123456789");
    expect(computeCrc32(sample)).toBe(0xcbf43926);

    const zip = buildStoredZip([
      { name: "hello.txt", data: new TextEncoder().encode("sculta-play") },
    ]);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // Local file header signature "PK\x03\x04"
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // EOCD signature "PK\x05\x06" at tail
    expect(view.getUint32(zip.byteLength - 22, true)).toBe(0x06054b50);
    expect(view.getUint16(zip.byteLength - 12, true)).toBe(1);
  });

  it("exports Three.js geometry into spec-compliant millimeter 3MF and binary STL", () => {
    const root = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(20, 10, 6),
      new THREE.MeshStandardMaterial(),
    );
    box.position.set(0, 5, 0);
    root.add(box);

    const bytes3mf = exportObjectTo3mf(root, "TestBlock");
    const view3mf = new DataView(
      bytes3mf.buffer,
      bytes3mf.byteOffset,
      bytes3mf.byteLength,
    );
    expect(view3mf.getUint32(0, true)).toBe(0x04034b50);
    // 3 entries: [Content_Types].xml, _rels/.rels, 3D/3dmodel.model
    expect(view3mf.getUint16(bytes3mf.byteLength - 12, true)).toBe(3);

    const decodedText = new TextDecoder("utf-8").decode(bytes3mf);
    expect(decodedText).toContain("[Content_Types].xml");
    expect(decodedText).toContain("3D/3dmodel.model");
    expect(decodedText).toContain('unit="millimeter"');
    expect(decodedText).toContain('name="TestBlock"');
    // 立方体有 12 个三角面
    expect(decodedText.match(/<triangle /g)).toHaveLength(12);
    // 底面应贴齐打印床 z="0"
    expect(decodedText).toContain('z="0"');

    // Binary STL: 80-byte header + 4-byte tri count + 50 bytes per triangle
    const stl = exportObjectToStl(root);
    expect(stl.byteLength).toBe(84 + 12 * 50);
    const stlView = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    expect(stlView.getUint32(80, true)).toBe(12);

    // 验证优化后的 Z-up 毫米缩放与隐藏零件过滤，不修改原始 Three.js 场景对象
    const hidden = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial(),
    );
    hidden.visible = false;
    root.add(hidden);
    const optStl = exportObjectToStl(root, {
      scaleToMm: 1000,
      zUp: true,
      onlyVisible: true,
    });
    const optView = new DataView(optStl.buffer, optStl.byteOffset, optStl.byteLength);
    expect(optView.getUint32(80, true)).toBe(12);
    // 验证 Z 坐标已缩放至毫米并贴齐打印床 Z >= 0
    const zCoord = optView.getFloat32(84 + 20, true);
    expect(zCoord).toBeGreaterThanOrEqual(-0.001);
    expect(box.position.y).toBe(5);

    const badge = computeShowcaseBadgeLayout(SHOWCASE_PNG_WIDTH, SHOWCASE_PNG_HEIGHT);
    expect(badge.maxWidth).toBeLessThan(SHOWCASE_PNG_WIDTH);
    expect(badge.titleSize).toBeGreaterThan(badge.subSize);

    disposeObject3D(root);
  });

  it("generates dimensioned 3-view + isometric SVG blueprint from studio presets", () => {
    const flange = GALLERY_PRESETS[0]!.build();
    const svg = generateOrthographicBlueprintSvg(flange, {
      label: "CNC Mounting Flange",
      unit: "mm",
      triCount: 2048,
    });

    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg.endsWith("</svg>")).toBe(true);
    expect(svg).toContain("TOP (X-Z)");
    expect(svg).toContain("FRONT (X-Y)");
    expect(svg).toContain("RIGHT (Z-Y)");
    expect(svg).toContain("ISOMETRIC");
    expect(svg).toContain("CNC Mounting Flange");
    expect(svg).toContain("mm");
    expect(svg).toContain('class="bp-edge" d="M');

    disposeObject3D(flange);
  });

  it("encodes valid GIF89a multi-frame animations with Median-Cut palette and LZW compression", () => {
    const w = 16;
    const h = 12;
    const frameA = new Uint8Array(w * h * 4);
    const frameB = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const off = i * 4;
      frameA[off] = (i * 7) & 255;
      frameA[off + 1] = 140;
      frameA[off + 2] = 220;
      frameA[off + 3] = 255;

      frameB[off] = 230;
      frameB[off + 1] = (i * 11) & 255;
      frameB[off + 2] = 60;
      frameB[off + 3] = 255;
    }

    const palette = buildMedianCutPalette(frameA, 256);
    expect(palette.length).toBe(768);

    const compressed = lzwCompress(new Uint8Array(w * h).fill(3), 8);
    expect(compressed[0]).toBe(8);
    expect(compressed[compressed.length - 1]).toBe(0);

    const gif = encodeAnimatedGif(
      [
        { rgba: frameA, delayMs: 40 },
        { rgba: frameB, delayMs: 40 },
      ],
      { width: w, height: h, loopCount: 0, dither: true },
    );

    const head = new TextDecoder("ascii").decode(gif.subarray(0, 6));
    expect(head).toBe("GIF89a");
    const view = new DataView(gif.buffer, gif.byteOffset, gif.byteLength);
    expect(view.getUint16(6, true)).toBe(w);
    expect(view.getUint16(8, true)).toBe(h);
    // NETSCAPE2.0 无限循环扩展与 0x3B 结尾符
    expect(new TextDecoder("ascii").decode(gif.subarray(16, 27))).toBe(
      "NETSCAPE2.0",
    );
    expect(gif[gif.length - 1]).toBe(0x3b);
  });
});
