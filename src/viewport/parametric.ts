export type FinishThemeId =
  | "default"
  | "steel"
  | "titanium"
  | "brass"
  | "copper"
  | "anodized";

export interface FinishThemeSpec {
  id: FinishThemeId;
  label: string;
  swatch: string;
  color: number | null;
  metalness: number | null;
  roughness: number | null;
}

export const FINISH_THEMES: readonly FinishThemeSpec[] = [
  { id: "default", label: "Native", swatch: "linear-gradient(135deg,#94a3b8,#e0b85c)", color: null, metalness: null, roughness: null },
  { id: "steel", label: "Steel", swatch: "#c2ccd8", color: 0xc2ccd8, metalness: 0.92, roughness: 0.24 },
  { id: "titanium", label: "Titanium", swatch: "#a7b1bc", color: 0xa7b1bc, metalness: 0.88, roughness: 0.30 },
  { id: "brass", label: "Brass", swatch: "#d9b563", color: 0xd9b563, metalness: 0.94, roughness: 0.20 },
  { id: "copper", label: "Copper", swatch: "#d6845c", color: 0xd6845c, metalness: 0.94, roughness: 0.22 },
  { id: "anodized", label: "Anodized", swatch: "#36506b", color: 0x36506b, metalness: 0.82, roughness: 0.34 },
];

export interface ParametricState {
  bevelScale: number;
  modelScale: number;
  finish: FinishThemeId;
  metalnessOverride: number | null;
  roughnessOverride: number | null;
}

export const DEFAULT_PARAMETRIC_STATE: ParametricState = {
  bevelScale: 1,
  modelScale: 1,
  finish: "default",
  metalnessOverride: null,
  roughnessOverride: null,
};

export interface MaterialBaseline {
  colorHex: number;
  metalness: number;
  roughness: number;
  vertexColors: boolean;
  isEmissive: boolean;
}

export interface ResolvedMaterialValues {
  colorHex: number;
  metalness: number;
  roughness: number;
  vertexColors: boolean;
}

export function clampParam(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function getFinishTheme(id: FinishThemeId): FinishThemeSpec {
  return FINISH_THEMES.find((t) => t.id === id) ?? FINISH_THEMES[0]!;
}

// 计算参数化材质目标值：保留原生自发光环不受配色覆盖干扰，且切回 Native 时无损恢复原始顶点色
export function resolveParametricMaterial(
  baseline: MaterialBaseline,
  state: Pick<ParametricState, "finish" | "metalnessOverride" | "roughnessOverride">,
): ResolvedMaterialValues {
  if (baseline.isEmissive) {
    return {
      colorHex: baseline.colorHex,
      metalness: baseline.metalness,
      roughness: baseline.roughness,
      vertexColors: baseline.vertexColors,
    };
  }

  const theme = getFinishTheme(state.finish);
  const useThemeColor = theme.color !== null;
  const targetMetalness =
    state.metalnessOverride !== null
      ? clampParam(state.metalnessOverride, 0, 1, baseline.metalness)
      : theme.metalness !== null
        ? theme.metalness
        : baseline.metalness;
  const targetRoughness =
    state.roughnessOverride !== null
      ? clampParam(state.roughnessOverride, 0.05, 1, baseline.roughness)
      : theme.roughness !== null
        ? theme.roughness
        : baseline.roughness;

  return {
    colorHex: useThemeColor ? theme.color! : baseline.colorHex,
    metalness: targetMetalness,
    roughness: targetRoughness,
    vertexColors: useThemeColor ? false : baseline.vertexColors,
  };
}
