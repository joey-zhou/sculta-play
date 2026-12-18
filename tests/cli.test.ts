import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli.js";

describe("CLI parseArgs", () => {
  it("applies defaults when invoked with no arguments", () => {
    expect(parseArgs([])).toEqual({
      targetFile: null,
      watch: false,
      port: 4173,
      scultaBin: "sculta",
      timeoutMs: 15_000,
      debounceMs: 40,
      showHelp: false,
      showVersion: false,
    });
  });

  it("parses watch target, custom port, sculta binary, timeout and debounce", () => {
    const opts = parseArgs([
      "--watch",
      "examples/flange.sculta",
      "-p",
      "8080",
      "--sculta-bin",
      "/usr/local/bin/sculta",
      "--timeout",
      "5000",
      "--debounce",
      "25",
    ]);
    expect(opts).toMatchObject({
      targetFile: "examples/flange.sculta",
      watch: true,
      port: 8080,
      scultaBin: "/usr/local/bin/sculta",
      timeoutMs: 5000,
      debounceMs: 25,
    });
  });

  it("parses help and version flags", () => {
    expect(parseArgs(["-h"]).showHelp).toBe(true);
    expect(parseArgs(["--version"]).showVersion).toBe(true);
  });

  it("rejects invalid ports, missing option values, and unknown flags", () => {
    expect(() => parseArgs(["--port", "abc"])).toThrow(/Invalid port/);
    expect(() => parseArgs(["--port", "70000"])).toThrow(/out of range/);
    expect(() => parseArgs(["--sculta-bin"])).toThrow(/Missing path/);
    expect(() => parseArgs(["--timeout", "50"])).toThrow(/Invalid timeout/);
    expect(() => parseArgs(["--unknown"])).toThrow(/Unknown argument/);
    expect(() => parseArgs(["a.sculta", "b.sculta"])).toThrow(/Unknown argument/);
  });
});
