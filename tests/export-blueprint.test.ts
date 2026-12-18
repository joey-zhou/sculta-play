import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  buildStoredZip,
  computeCrc32,
  exportObjectTo3mf,
  exportObjectToStl,
  generateOrthographicBlueprintSvg,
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
});
