export type GradientPatternBlendMode = "normal" | "multiply" | "screen" | "overlay" | "soft_light";

export type GradientFillKind = "linear" | "radial" | "conic";

export type PatternFillKind =
  "dots" | "diagonal_stripes" | "checker" | "film_grain" | "grid" | "asanoha_lattice";

export type GradientPatternTabMode = "gradient" | "pattern";

export type GradientPresetId =
  | "sunset_cinema"
  | "neon_cyber"
  | "studio_vignette"
  | "gold_metallic"
  | "mint_sky"
  | "thumbnail_crimson_black";

export type PatternPresetId = PatternFillKind;

export interface GradientStop {
  readonly offset: number;
  readonly color: string;
  readonly opacity: number;
}

export interface GradientFillSpec {
  readonly enabled: boolean;
  readonly kind: GradientFillKind;
  readonly angleDeg: number;
  readonly scalePercent: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly opacity: number;
  readonly blendMode: GradientPatternBlendMode;
  readonly reverse: boolean;
  readonly stops: readonly GradientStop[];
}

export interface PatternFillSpec {
  readonly enabled: boolean;
  readonly kind: PatternFillKind;
  readonly scalePx: number;
  readonly angleDeg: number;
  readonly opacity: number;
  readonly foregroundColor: string;
  readonly backgroundColor: string | null;
  readonly blendMode: GradientPatternBlendMode;
}

export interface LayerGradientPatternConfig {
  readonly activeTab: GradientPatternTabMode;
  readonly gradient: GradientFillSpec;
  readonly pattern: PatternFillSpec;
}

export interface GradientFillPreset {
  readonly id: GradientPresetId;
  readonly label: string;
  readonly description: string;
  readonly spec: Omit<GradientFillSpec, "enabled">;
}

export interface PatternFillPreset {
  readonly id: PatternPresetId;
  readonly label: string;
  readonly description: string;
  readonly spec: Omit<PatternFillSpec, "enabled">;
}

export interface GradientPatternPixelBufferLike {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface ApplyGradientPatternOptions {
  /**
   * When true (default), composites only where the target layer already has non-zero alpha
   * so shapes, text, and masked subjects keep their transparency silhouette.
   * Set to false when painting a standalone full-bleed preview canvas.
   */
  readonly respectLayerAlpha?: boolean;
}

export const GRADIENT_FILL_KINDS: ReadonlyArray<{
  readonly id: GradientFillKind;
  readonly label: string;
}> = [
  { id: "linear", label: "線形" },
  { id: "radial", label: "放射" },
  { id: "conic", label: "角度" },
];

export const GRADIENT_PATTERN_BLEND_MODES: ReadonlyArray<{
  readonly id: GradientPatternBlendMode;
  readonly label: string;
}> = [
  { id: "normal", label: "通常" },
  { id: "multiply", label: "乗算" },
  { id: "screen", label: "スクリーン" },
  { id: "overlay", label: "オーバーレイ" },
  { id: "soft_light", label: "ソフトライト" },
];

export const GRADIENT_FILL_PRESETS: readonly GradientFillPreset[] = [
  {
    id: "sunset_cinema",
    label: "夕焼けシネマ",
    description: "暖色の夕陽から深い紫へ溶け込む映画調グラデーション",
    spec: {
      kind: "linear",
      angleDeg: 135,
      scalePercent: 100,
      centerX: 0.5,
      centerY: 0.5,
      opacity: 0.72,
      blendMode: "overlay",
      reverse: false,
      stops: [
        { offset: 0, color: "#ff5f6d", opacity: 1 },
        { offset: 0.52, color: "#ffc371", opacity: 0.95 },
        { offset: 1, color: "#2b1e4a", opacity: 1 },
      ],
    },
  },
  {
    id: "neon_cyber",
    label: "ネオンサイバー",
    description: "シアンから紫・マゼンタへ抜ける発光感のある近未来配色",
    spec: {
      kind: "linear",
      angleDeg: 45,
      scalePercent: 100,
      centerX: 0.5,
      centerY: 0.5,
      opacity: 0.68,
      blendMode: "screen",
      reverse: false,
      stops: [
        { offset: 0, color: "#00f5d4", opacity: 1 },
        { offset: 0.5, color: "#7b2cbf", opacity: 0.95 },
        { offset: 1, color: "#ff006e", opacity: 1 },
      ],
    },
  },
  {
    id: "studio_vignette",
    label: "スタジオビネット",
    description: "中央を明るく残し四隅を締める放射状スタジオ周辺減光",
    spec: {
      kind: "radial",
      angleDeg: 0,
      scalePercent: 120,
      centerX: 0.5,
      centerY: 0.5,
      opacity: 0.85,
      blendMode: "multiply",
      reverse: false,
      stops: [
        { offset: 0, color: "#ffffff", opacity: 0 },
        { offset: 0.45, color: "#1c202c", opacity: 0.25 },
        { offset: 1, color: "#07090e", opacity: 0.96 },
      ],
    },
  },
  {
    id: "gold_metallic",
    label: "ゴールドメタリック",
    description: "角度に沿って輝く金属光沢のラグジュアリーゴールド",
    spec: {
      kind: "conic",
      angleDeg: 35,
      scalePercent: 100,
      centerX: 0.5,
      centerY: 0.5,
      opacity: 0.78,
      blendMode: "overlay",
      reverse: false,
      stops: [
        { offset: 0, color: "#fff3b0", opacity: 1 },
        { offset: 0.28, color: "#d4af37", opacity: 1 },
        { offset: 0.55, color: "#7c4d03", opacity: 1 },
        { offset: 0.82, color: "#f8e27a", opacity: 1 },
        { offset: 1, color: "#fff3b0", opacity: 1 },
      ],
    },
  },
  {
    id: "mint_sky",
    label: "爽やかミント空",
    description: "透明感のある青空とミントが柔らかく広がる清潔感カラー",
    spec: {
      kind: "linear",
      angleDeg: 180,
      scalePercent: 100,
      centerX: 0.5,
      centerY: 0.5,
      opacity: 0.65,
      blendMode: "soft_light",
      reverse: false,
      stops: [
        { offset: 0, color: "#38bdf8", opacity: 1 },
        { offset: 0.55, color: "#5eead4", opacity: 0.9 },
        { offset: 1, color: "#fef9c3", opacity: 0.85 },
      ],
    },
  },
  {
    id: "thumbnail_crimson_black",
    label: "サムネ強調赤黒",
    description: "見出し文字を強烈に引き立てる深紅から漆黒への高コントラスト塗り",
    spec: {
      kind: "linear",
      angleDeg: 160,
      scalePercent: 100,
      centerX: 0.5,
      centerY: 0.5,
      opacity: 0.82,
      blendMode: "normal",
      reverse: false,
      stops: [
        { offset: 0, color: "#ef233c", opacity: 0.95 },
        { offset: 0.48, color: "#7f1d1d", opacity: 0.95 },
        { offset: 1, color: "#09090b", opacity: 1 },
      ],
    },
  },
];

export const PATTERN_FILL_PRESETS: readonly PatternFillPreset[] = [
  {
    id: "dots",
    label: "ハーフトーンドット",
    description: "コミックやポスター調の質感を重ねる規則的な円形ドット模様",
    spec: {
      kind: "dots",
      scalePx: 18,
      angleDeg: 0,
      opacity: 0.55,
      foregroundColor: "#ffffff",
      backgroundColor: null,
      blendMode: "overlay",
    },
  },
  {
    id: "diagonal_stripes",
    label: "斜めストライプ",
    description: "サムネイル背景や帯装飾に映えるシャープな斜め縞模様",
    spec: {
      kind: "diagonal_stripes",
      scalePx: 20,
      angleDeg: 0,
      opacity: 0.5,
      foregroundColor: "#f8fafc",
      backgroundColor: null,
      blendMode: "soft_light",
    },
  },
  {
    id: "checker",
    label: "市松チェック",
    description: "モダンなグラフィック演出に使える均等な市松模様",
    spec: {
      kind: "checker",
      scalePx: 24,
      angleDeg: 0,
      opacity: 0.45,
      foregroundColor: "#ffffff",
      backgroundColor: "#0f172a",
      blendMode: "overlay",
    },
  },
  {
    id: "film_grain",
    label: "フィルム粒子",
    description: "写真にアナログ銀塩の有機的な粒状感を足す微細ノイズ模様",
    spec: {
      kind: "film_grain",
      scalePx: 16,
      angleDeg: 0,
      opacity: 0.42,
      foregroundColor: "#e2e8f0",
      backgroundColor: "#0f172a",
      blendMode: "soft_light",
    },
  },
  {
    id: "grid",
    label: "方眼グリッド",
    description: "設計図やテック系バナーに合う精細な方眼ライン模様",
    spec: {
      kind: "grid",
      scalePx: 24,
      angleDeg: 0,
      opacity: 0.52,
      foregroundColor: "#38bdf8",
      backgroundColor: null,
      blendMode: "screen",
    },
  },
  {
    id: "asanoha_lattice",
    label: "和モダン格子",
    description: "麻の葉に着想を得た幾何学的な和モダン星形格子模様",
    spec: {
      kind: "asanoha_lattice",
      scalePx: 32,
      angleDeg: 0,
      opacity: 0.58,
      foregroundColor: "#f5d07a",
      backgroundColor: null,
      blendMode: "overlay",
    },
  },
];

const VALID_GRADIENT_KINDS = new Set<GradientFillKind>(["linear", "radial", "conic"]);
const VALID_PATTERN_KINDS = new Set<PatternFillKind>([
  "dots",
  "diagonal_stripes",
  "checker",
  "film_grain",
  "grid",
  "asanoha_lattice",
]);
const VALID_BLEND_MODES = new Set<GradientPatternBlendMode>([
  "normal",
  "multiply",
  "screen",
  "overlay",
  "soft_light",
]);

const HEX_COLOR_RE = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;
const TWO_PI = Math.PI * 2;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

export function normalizeHexColor(value: unknown, fallback = "#ffffff"): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  const match = HEX_COLOR_RE.exec(trimmed);
  if (!match) return fallback;
  const raw = match[1].toLowerCase();
  if (raw.length === 3) {
    return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`;
  }
  return `#${raw}`;
}

export function parseHexToRgb(hex: string): readonly [number, number, number] {
  const normalized = normalizeHexColor(hex, "#ffffff");
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);
  return [r, g, b];
}

function normalizeGradientStops(raw: unknown, fallback: readonly GradientStop[]): GradientStop[] {
  if (!Array.isArray(raw)) {
    return fallback.map((s) => ({ ...s }));
  }
  const cleaned: GradientStop[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const offset = clamp01(typeof record.offset === "number" ? record.offset : 0);
    const color = normalizeHexColor(record.color, "#ffffff");
    const opacity = clamp01(typeof record.opacity === "number" ? record.opacity : 1);
    cleaned.push({ offset, color, opacity });
    if (cleaned.length >= 5) break;
  }
  if (cleaned.length < 2) {
    return fallback.map((s) => ({ ...s }));
  }
  cleaned.sort((a, b) => a.offset - b.offset);
  return cleaned;
}

export function createDefaultGradientFillSpec(): GradientFillSpec {
  const base = GRADIENT_FILL_PRESETS[0].spec;
  return {
    enabled: false,
    kind: base.kind,
    angleDeg: base.angleDeg,
    scalePercent: base.scalePercent,
    centerX: base.centerX,
    centerY: base.centerY,
    opacity: base.opacity,
    blendMode: base.blendMode,
    reverse: base.reverse,
    stops: base.stops.map((stop) => ({ ...stop })),
  };
}

export function createDefaultPatternFillSpec(): PatternFillSpec {
  const base = PATTERN_FILL_PRESETS[0].spec;
  return {
    enabled: false,
    kind: base.kind,
    scalePx: base.scalePx,
    angleDeg: base.angleDeg,
    opacity: base.opacity,
    foregroundColor: base.foregroundColor,
    backgroundColor: base.backgroundColor,
    blendMode: base.blendMode,
  };
}

export function createDefaultLayerGradientPatternConfig(): LayerGradientPatternConfig {
  return {
    activeTab: "gradient",
    gradient: createDefaultGradientFillSpec(),
    pattern: createDefaultPatternFillSpec(),
  };
}

export function normalizeGradientFillSpec(raw: unknown): GradientFillSpec {
  const defaults = createDefaultGradientFillSpec();
  if (!raw || typeof raw !== "object") return defaults;
  const record = raw as Record<string, unknown>;
  const kind =
    typeof record.kind === "string" && VALID_GRADIENT_KINDS.has(record.kind as GradientFillKind)
      ? (record.kind as GradientFillKind)
      : defaults.kind;
  const blendMode =
    typeof record.blendMode === "string" &&
    VALID_BLEND_MODES.has(record.blendMode as GradientPatternBlendMode)
      ? (record.blendMode as GradientPatternBlendMode)
      : defaults.blendMode;
  return {
    enabled: typeof record.enabled === "boolean" ? record.enabled : defaults.enabled,
    kind,
    angleDeg: Math.round(
      clamp(typeof record.angleDeg === "number" ? record.angleDeg : defaults.angleDeg, 0, 360),
    ),
    scalePercent: Math.round(
      clamp(
        typeof record.scalePercent === "number" ? record.scalePercent : defaults.scalePercent,
        20,
        300,
      ),
    ),
    centerX: clamp01(typeof record.centerX === "number" ? record.centerX : defaults.centerX),
    centerY: clamp01(typeof record.centerY === "number" ? record.centerY : defaults.centerY),
    opacity: clamp01(typeof record.opacity === "number" ? record.opacity : defaults.opacity),
    blendMode,
    reverse: typeof record.reverse === "boolean" ? record.reverse : defaults.reverse,
    stops: normalizeGradientStops(record.stops, defaults.stops),
  };
}

export function normalizePatternFillSpec(raw: unknown): PatternFillSpec {
  const defaults = createDefaultPatternFillSpec();
  if (!raw || typeof raw !== "object") return defaults;
  const record = raw as Record<string, unknown>;
  const kind =
    typeof record.kind === "string" && VALID_PATTERN_KINDS.has(record.kind as PatternFillKind)
      ? (record.kind as PatternFillKind)
      : defaults.kind;
  const blendMode =
    typeof record.blendMode === "string" &&
    VALID_BLEND_MODES.has(record.blendMode as GradientPatternBlendMode)
      ? (record.blendMode as GradientPatternBlendMode)
      : defaults.blendMode;
  const backgroundColor =
    record.backgroundColor === null
      ? null
      : typeof record.backgroundColor === "string" && record.backgroundColor.trim() !== ""
        ? normalizeHexColor(record.backgroundColor, "#0f172a")
        : defaults.backgroundColor;
  return {
    enabled: typeof record.enabled === "boolean" ? record.enabled : defaults.enabled,
    kind,
    scalePx: Math.round(
      clamp(typeof record.scalePx === "number" ? record.scalePx : defaults.scalePx, 6, 96),
    ),
    angleDeg: Math.round(
      clamp(typeof record.angleDeg === "number" ? record.angleDeg : defaults.angleDeg, -180, 180),
    ),
    opacity: clamp01(typeof record.opacity === "number" ? record.opacity : defaults.opacity),
    foregroundColor: normalizeHexColor(record.foregroundColor, defaults.foregroundColor),
    backgroundColor,
    blendMode,
  };
}

export function normalizeLayerGradientPatternConfig(raw: unknown): LayerGradientPatternConfig {
  if (!raw || typeof raw !== "object") {
    return createDefaultLayerGradientPatternConfig();
  }
  const record = raw as Record<string, unknown>;
  const activeTab: GradientPatternTabMode = record.activeTab === "pattern" ? "pattern" : "gradient";
  return {
    activeTab,
    gradient: normalizeGradientFillSpec(record.gradient),
    pattern: normalizePatternFillSpec(record.pattern),
  };
}

export function hasActiveGradientFill(spec: GradientFillSpec | null | undefined): boolean {
  return Boolean(spec?.enabled && spec.opacity > 0 && spec.stops.length >= 2);
}

export function hasActivePatternFill(spec: PatternFillSpec | null | undefined): boolean {
  return Boolean(spec?.enabled && spec.opacity > 0);
}

export function hasActiveGradientPattern(
  config: LayerGradientPatternConfig | null | undefined,
): boolean {
  if (!config) return false;
  return hasActiveGradientFill(config.gradient) || hasActivePatternFill(config.pattern);
}

export function isDefaultGradientPatternConfig(config: LayerGradientPatternConfig): boolean {
  const def = createDefaultLayerGradientPatternConfig();
  if (config.gradient.enabled || config.pattern.enabled) return false;
  return (
    config.gradient.kind === def.gradient.kind &&
    config.gradient.angleDeg === def.gradient.angleDeg &&
    config.gradient.scalePercent === def.gradient.scalePercent &&
    Math.abs(config.gradient.centerX - def.gradient.centerX) < 1e-4 &&
    Math.abs(config.gradient.centerY - def.gradient.centerY) < 1e-4 &&
    Math.abs(config.gradient.opacity - def.gradient.opacity) < 1e-4 &&
    config.gradient.blendMode === def.gradient.blendMode &&
    config.gradient.reverse === def.gradient.reverse &&
    config.gradient.stops.length === def.gradient.stops.length &&
    config.gradient.stops.every(
      (s, idx) =>
        Math.abs(s.offset - def.gradient.stops[idx].offset) < 1e-4 &&
        s.color.toLowerCase() === def.gradient.stops[idx].color.toLowerCase() &&
        Math.abs(s.opacity - def.gradient.stops[idx].opacity) < 1e-4,
    ) &&
    config.pattern.kind === def.pattern.kind &&
    config.pattern.scalePx === def.pattern.scalePx &&
    config.pattern.angleDeg === def.pattern.angleDeg &&
    Math.abs(config.pattern.opacity - def.pattern.opacity) < 1e-4 &&
    config.pattern.foregroundColor.toLowerCase() === def.pattern.foregroundColor.toLowerCase() &&
    (config.pattern.backgroundColor?.toLowerCase() ?? null) ===
      (def.pattern.backgroundColor?.toLowerCase() ?? null) &&
    config.pattern.blendMode === def.pattern.blendMode
  );
}

export function applyGradientPreset(
  presetId: GradientPresetId,
  current?: LayerGradientPatternConfig,
): LayerGradientPatternConfig {
  const base = current ?? createDefaultLayerGradientPatternConfig();
  const preset =
    GRADIENT_FILL_PRESETS.find((item) => item.id === presetId) ?? GRADIENT_FILL_PRESETS[0];
  return {
    ...base,
    activeTab: "gradient",
    gradient: {
      enabled: true,
      kind: preset.spec.kind,
      angleDeg: preset.spec.angleDeg,
      scalePercent: preset.spec.scalePercent,
      centerX: preset.spec.centerX,
      centerY: preset.spec.centerY,
      opacity: preset.spec.opacity,
      blendMode: preset.spec.blendMode,
      reverse: preset.spec.reverse,
      stops: preset.spec.stops.map((stop) => ({ ...stop })),
    },
  };
}

export function applyPatternPreset(
  presetId: PatternPresetId,
  current?: LayerGradientPatternConfig,
): LayerGradientPatternConfig {
  const base = current ?? createDefaultLayerGradientPatternConfig();
  const preset =
    PATTERN_FILL_PRESETS.find((item) => item.id === presetId) ?? PATTERN_FILL_PRESETS[0];
  return {
    ...base,
    activeTab: "pattern",
    pattern: {
      enabled: true,
      kind: preset.spec.kind,
      scalePx: preset.spec.scalePx,
      angleDeg: preset.spec.angleDeg,
      opacity: preset.spec.opacity,
      foregroundColor: preset.spec.foregroundColor,
      backgroundColor: preset.spec.backgroundColor,
      blendMode: preset.spec.blendMode,
    },
  };
}

export function detectActiveGradientPreset(spec: GradientFillSpec): GradientPresetId | null {
  if (!spec.enabled) return null;
  for (const preset of GRADIENT_FILL_PRESETS) {
    const p = preset.spec;
    if (
      spec.kind === p.kind &&
      spec.angleDeg === p.angleDeg &&
      spec.scalePercent === p.scalePercent &&
      Math.abs(spec.centerX - p.centerX) < 1e-3 &&
      Math.abs(spec.centerY - p.centerY) < 1e-3 &&
      spec.blendMode === p.blendMode &&
      spec.reverse === p.reverse &&
      spec.stops.length === p.stops.length &&
      spec.stops.every(
        (stop, index) =>
          Math.abs(stop.offset - p.stops[index].offset) < 1e-3 &&
          stop.color.toLowerCase() === p.stops[index].color.toLowerCase() &&
          Math.abs(stop.opacity - p.stops[index].opacity) < 1e-3,
      )
    ) {
      return preset.id;
    }
  }
  return null;
}

export function detectActivePatternPreset(spec: PatternFillSpec): PatternPresetId | null {
  if (!spec.enabled) return null;
  const matched = PATTERN_FILL_PRESETS.find((item) => item.id === spec.kind);
  return matched ? matched.id : null;
}

// ---------------------------------------------------------------------------
// カスタムグラデーションプリセット保存・削除・JSON 共有（Issue #671）
// ---------------------------------------------------------------------------

export interface CustomGradientPreset {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly spec: Omit<GradientFillSpec, "enabled">;
}

export const MAX_CUSTOM_GRADIENT_PRESETS = 32;

const BUILTIN_GRADIENT_LABELS = new Set<string>(
  GRADIENT_FILL_PRESETS.map((preset) => preset.label.trim().toLowerCase()),
);

let customGradientIdSeq = 1;

function stripGradientEnabled(spec: GradientFillSpec): Omit<GradientFillSpec, "enabled"> {
  const normalized = normalizeGradientFillSpec(spec);
  return {
    kind: normalized.kind,
    angleDeg: normalized.angleDeg,
    scalePercent: normalized.scalePercent,
    centerX: normalized.centerX,
    centerY: normalized.centerY,
    opacity: normalized.opacity,
    blendMode: normalized.blendMode,
    reverse: normalized.reverse,
    stops: normalized.stops.map((stop) => ({ ...stop })),
  };
}

export function sanitizeCustomGradientPreset(
  raw: unknown,
  fallbackIndex: number,
): CustomGradientPreset | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.name !== "string") return null;
  const name = rec.name.trim().slice(0, 40);
  if (!name) return null;
  if (!rec.spec || typeof rec.spec !== "object") return null;
  const specObj = rec.spec as Record<string, unknown>;
  if (!Array.isArray(specObj.stops) || specObj.stops.length < 2) return null;
  const id =
    typeof rec.id === "string" && rec.id.trim().length > 0
      ? rec.id.trim()
      : `grad_custom_${fallbackIndex}`;
  const createdAt =
    typeof rec.createdAt === "string" && rec.createdAt.trim().length > 0
      ? rec.createdAt
      : new Date(0).toISOString();
  return {
    id,
    name,
    createdAt,
    spec: stripGradientEnabled(normalizeGradientFillSpec(rec.spec)),
  };
}

export function validateAndCreateCustomGradientPreset(
  rawName: string,
  spec: GradientFillSpec,
  existing: readonly CustomGradientPreset[],
): { ok: true; preset: CustomGradientPreset } | { ok: false; error: string } {
  const name = rawName.trim().slice(0, 40);
  if (!name) {
    return { ok: false, error: "プリセット名を入力してください" };
  }
  const lower = name.toLowerCase();
  if (BUILTIN_GRADIENT_LABELS.has(lower)) {
    return { ok: false, error: `「${name}」は定番プリセット名のため使用できません` };
  }
  if (existing.some((item) => item.name.trim().toLowerCase() === lower)) {
    return { ok: false, error: `「${name}」は既に登録されています` };
  }
  if (existing.length >= MAX_CUSTOM_GRADIENT_PRESETS) {
    return {
      ok: false,
      error: `カスタムプリセットは最大 ${MAX_CUSTOM_GRADIENT_PRESETS} 件まで保存できます`,
    };
  }
  const preset: CustomGradientPreset = {
    id: `grad_custom_${Date.now().toString(36)}_${customGradientIdSeq++}`,
    name,
    createdAt: new Date().toISOString(),
    spec: stripGradientEnabled(spec),
  };
  return { ok: true, preset };
}

export function applyCustomGradientPreset(
  preset: CustomGradientPreset,
  current?: LayerGradientPatternConfig,
): LayerGradientPatternConfig {
  const base = current ?? createDefaultLayerGradientPatternConfig();
  return {
    ...base,
    activeTab: "gradient",
    gradient: {
      enabled: true,
      kind: preset.spec.kind,
      angleDeg: preset.spec.angleDeg,
      scalePercent: preset.spec.scalePercent,
      centerX: preset.spec.centerX,
      centerY: preset.spec.centerY,
      opacity: preset.spec.opacity,
      blendMode: preset.spec.blendMode,
      reverse: preset.spec.reverse,
      stops: preset.spec.stops.map((stop) => ({ ...stop })),
    },
  };
}

export function removeCustomGradientPresetById(
  presets: readonly CustomGradientPreset[],
  id: string,
): CustomGradientPreset[] {
  return presets.filter((item) => item.id !== id);
}

export function exportCustomGradientsJson(presets: readonly CustomGradientPreset[]): string {
  return JSON.stringify(
    {
      version: 1,
      presets: presets.map((preset) => ({
        name: preset.name,
        spec: {
          kind: preset.spec.kind,
          angleDeg: preset.spec.angleDeg,
          scalePercent: preset.spec.scalePercent,
          centerX: preset.spec.centerX,
          centerY: preset.spec.centerY,
          opacity: preset.spec.opacity,
          blendMode: preset.spec.blendMode,
          reverse: preset.spec.reverse,
          stops: preset.spec.stops.map((stop) => ({
            offset: stop.offset,
            color: stop.color,
            opacity: stop.opacity,
          })),
        },
      })),
    },
    null,
    2,
  );
}

export function importCustomGradientsJson(
  rawJson: string,
  existing: readonly CustomGradientPreset[],
):
  | {
      ok: true;
      presets: CustomGradientPreset[];
      addedCount: number;
      skippedDuplicateCount: number;
      invalidCount: number;
    }
  | { ok: false; error: string } {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, error: "JSON テキストが空です" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "JSON の構文が正しくありません" };
  }

  let list: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === "object") {
    const rec = parsed as Record<string, unknown>;
    if (Array.isArray(rec.presets)) {
      list = rec.presets;
    }
  }
  if (!list) {
    return {
      ok: false,
      error: "JSON は配列または presets 配列を含むオブジェクトにしてください",
    };
  }

  const next = [...existing];
  const seenNames = new Set<string>(existing.map((item) => item.name.trim().toLowerCase()));
  let addedCount = 0;
  let skippedDuplicateCount = 0;
  let invalidCount = 0;

  for (let i = 0; i < list.length; i += 1) {
    const sanitized = sanitizeCustomGradientPreset(list[i], i + 1);
    if (!sanitized) {
      invalidCount += 1;
      continue;
    }
    const lower = sanitized.name.trim().toLowerCase();
    if (seenNames.has(lower) || BUILTIN_GRADIENT_LABELS.has(lower)) {
      skippedDuplicateCount += 1;
      continue;
    }
    if (next.length >= MAX_CUSTOM_GRADIENT_PRESETS) {
      skippedDuplicateCount += 1;
      continue;
    }
    seenNames.add(lower);
    next.push({
      ...sanitized,
      id: `grad_custom_${Date.now().toString(36)}_${customGradientIdSeq++}`,
    });
    addedCount += 1;
  }

  if (addedCount === 0 && skippedDuplicateCount === 0) {
    return { ok: false, error: "有効なカスタムグラデーションが見つかりませんでした" };
  }

  return {
    ok: true,
    presets: next,
    addedCount,
    skippedDuplicateCount,
    invalidCount,
  };
}

export function addGradientStop(spec: GradientFillSpec): GradientFillSpec {
  if (spec.stops.length >= 5) return spec;
  const sorted = [...spec.stops].sort((a, b) => a.offset - b.offset);
  // Insert midway in the largest gap between consecutive stops
  let bestIndex = 0;
  let maxGap = -1;
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const gap = sorted[i + 1].offset - sorted[i].offset;
    if (gap > maxGap) {
      maxGap = gap;
      bestIndex = i;
    }
  }
  const left = sorted[bestIndex];
  const right = sorted[bestIndex + 1];
  const midOffset = Number(((left.offset + right.offset) * 0.5).toFixed(2));
  const [lr, lg, lb] = parseHexToRgb(left.color);
  const [rr, rg, rb] = parseHexToRgb(right.color);
  const mr = Math.round((lr + rr) * 0.5);
  const mg = Math.round((lg + rg) * 0.5);
  const mb = Math.round((lb + rb) * 0.5);
  const midHex = `#${mr.toString(16).padStart(2, "0")}${mg.toString(16).padStart(2, "0")}${mb.toString(16).padStart(2, "0")}`;
  const midOpacity = Number(((left.opacity + right.opacity) * 0.5).toFixed(2));
  const nextStops = [...sorted, { offset: midOffset, color: midHex, opacity: midOpacity }].sort(
    (a, b) => a.offset - b.offset,
  );
  return {
    ...spec,
    enabled: true,
    stops: nextStops,
  };
}

export function removeGradientStop(spec: GradientFillSpec, index: number): GradientFillSpec {
  if (spec.stops.length <= 2 || index < 0 || index >= spec.stops.length) {
    return spec;
  }
  return {
    ...spec,
    stops: spec.stops.filter((_, i) => i !== index),
  };
}

export function updateGradientStop(
  spec: GradientFillSpec,
  index: number,
  patch: Partial<GradientStop>,
): GradientFillSpec {
  if (index < 0 || index >= spec.stops.length) return spec;
  const nextStops = spec.stops.map((stop, i) => {
    if (i !== index) return stop;
    return {
      offset: patch.offset !== undefined ? clamp01(patch.offset) : stop.offset,
      color: patch.color !== undefined ? normalizeHexColor(patch.color, stop.color) : stop.color,
      opacity: patch.opacity !== undefined ? clamp01(patch.opacity) : stop.opacity,
    };
  });
  nextStops.sort((a, b) => a.offset - b.offset);
  return {
    ...spec,
    enabled: true,
    stops: nextStops,
  };
}

function blendChannel(base: number, overlay: number, mode: GradientPatternBlendMode): number {
  switch (mode) {
    case "multiply":
      return base * overlay;
    case "screen":
      return 1 - (1 - base) * (1 - overlay);
    case "overlay":
      return base < 0.5 ? 2 * base * overlay : 1 - 2 * (1 - base) * (1 - overlay);
    case "soft_light": {
      if (overlay <= 0.5) {
        return base - (1 - 2 * overlay) * base * (1 - base);
      }
      const d = base <= 0.25 ? ((16 * base - 12) * base + 4) * base : Math.sqrt(base);
      return base + (2 * overlay - 1) * (d - base);
    }
    default:
      return overlay;
  }
}

interface ParsedStop {
  readonly offset: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function parseStops(stops: readonly GradientStop[]): ParsedStop[] {
  const sorted = [...stops].sort((a, b) => a.offset - b.offset);
  return sorted.map((stop) => {
    const [r, g, b] = parseHexToRgb(stop.color);
    return {
      offset: clamp01(stop.offset),
      r,
      g,
      b,
      a: clamp01(stop.opacity),
    };
  });
}

function sampleParsedStops(
  t: number,
  stops: readonly ParsedStop[],
  out: [number, number, number, number],
): void {
  const last = stops.length - 1;
  if (t <= stops[0].offset) {
    out[0] = stops[0].r;
    out[1] = stops[0].g;
    out[2] = stops[0].b;
    out[3] = stops[0].a;
    return;
  }
  if (t >= stops[last].offset) {
    out[0] = stops[last].r;
    out[1] = stops[last].g;
    out[2] = stops[last].b;
    out[3] = stops[last].a;
    return;
  }
  for (let i = 0; i < last; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a.offset && t <= b.offset) {
      const span = b.offset - a.offset;
      const f = span > 1e-6 ? (t - a.offset) / span : 0;
      out[0] = a.r + (b.r - a.r) * f;
      out[1] = a.g + (b.g - a.g) * f;
      out[2] = a.b + (b.b - a.b) * f;
      out[3] = a.a + (b.a - a.a) * f;
      return;
    }
  }
  out[0] = stops[last].r;
  out[1] = stops[last].g;
  out[2] = stops[last].b;
  out[3] = stops[last].a;
}

function evaluateGradientParameter(
  u: number,
  v: number,
  spec: GradientFillSpec,
  cosA: number,
  sinA: number,
  angleRad: number,
  scale: number,
): number {
  const dx = u - spec.centerX;
  const dy = v - spec.centerY;
  let t: number;
  if (spec.kind === "radial") {
    t = clamp01(Math.hypot(dx, dy) / (0.5 * scale));
  } else if (spec.kind === "conic") {
    const rawAngle = Math.atan2(dy, dx) - angleRad;
    const normalized = (((rawAngle % TWO_PI) + TWO_PI) % TWO_PI) / TWO_PI;
    const scaled = normalized / scale;
    t = scaled - Math.floor(scaled);
  } else {
    const proj = dx * cosA + dy * sinA;
    t = clamp01(0.5 + proj / scale);
  }
  return spec.reverse ? 1 - t : t;
}

function hashCell2d(ix: number, iy: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function smoothStep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function evaluatePatternMask(rx: number, ry: number, cell: number, kind: PatternFillKind): number {
  const fx = ((rx % cell) + cell) % cell;
  const fy = ((ry % cell) + cell) % cell;
  const tx = fx / cell;
  const ty = fy / cell;

  switch (kind) {
    case "dots": {
      const dx = fx - cell * 0.5;
      const dy = fy - cell * 0.5;
      const dist = Math.hypot(dx, dy);
      const radius = cell * 0.27;
      return 1 - smoothStep(radius - 0.85, radius + 0.85, dist);
    }
    case "diagonal_stripes": {
      const diag = (((rx + ry) % cell) + cell) % cell;
      const bandWidth = cell * 0.42;
      const edge = 0.85;
      if (diag < bandWidth) {
        return 1 - smoothStep(bandWidth - edge, bandWidth + edge, diag);
      }
      if (diag > cell - edge) {
        return smoothStep(cell - edge, cell, diag);
      }
      return 0;
    }
    case "checker": {
      const ix = Math.floor(rx / cell);
      const iy = Math.floor(ry / cell);
      return ((ix + iy) & 1) === 0 ? 1 : 0;
    }
    case "film_grain": {
      const grainCell = Math.max(1, Math.round(cell / 12));
      const gx = Math.floor(rx / grainCell);
      const gy = Math.floor(ry / grainCell);
      const n1 = hashCell2d(gx, gy);
      const n2 = hashCell2d(gx + 17, gy - 31);
      // Center-weighted Gaussian-like photographic film grain distribution
      return clamp01((n1 + n2) * 0.5);
    }
    case "grid": {
      const lineW = Math.max(1, Math.min(3, cell * 0.08));
      const distX = Math.min(fx, cell - fx);
      const distY = Math.min(fy, cell - fy);
      const minD = Math.min(distX, distY);
      return 1 - smoothStep(lineW * 0.5, lineW * 0.5 + 0.85, minD);
    }
    case "asanoha_lattice": {
      // Japanese traditional asanoha (麻の葉) geometric star-lattice struts inside each tile
      const halfStroke = Math.max(0.65, cell * 0.032);
      const dBorder = Math.min(fx, cell - fx, fy, cell - fy);
      const dCenterCross = Math.min(Math.abs(fx - cell * 0.5), Math.abs(fy - cell * 0.5));
      const dDiag1 = Math.abs(fx - fy) * Math.SQRT1_2;
      const dDiag2 = Math.abs(fx + fy - cell) * Math.SQRT1_2;
      const dDiamond =
        Math.abs(Math.abs(tx - 0.5) + Math.abs(ty - 0.5) - 0.5) * cell * Math.SQRT1_2;
      const minD = Math.min(dBorder, dCenterCross, dDiag1, dDiag2, dDiamond);
      return 1 - smoothStep(halfStroke, halfStroke + 0.9, minD);
    }
  }
}

function compositeOverlayPixel(
  out: Uint8ClampedArray,
  idx: number,
  ovR: number,
  ovG: number,
  ovB: number,
  ovA: number,
  blendMode: GradientPatternBlendMode,
  respectLayerAlpha: boolean,
): void {
  if (ovA <= 1e-4) return;
  const dstAlphaByte = out[idx + 3];
  if (respectLayerAlpha && dstAlphaByte === 0) {
    return;
  }

  if (!respectLayerAlpha && dstAlphaByte === 0) {
    out[idx] = Math.round(clamp(ovR, 0, 255));
    out[idx + 1] = Math.round(clamp(ovG, 0, 255));
    out[idx + 2] = Math.round(clamp(ovB, 0, 255));
    out[idx + 3] = Math.round(clamp01(ovA) * 255);
    return;
  }

  const baseR = out[idx] / 255;
  const baseG = out[idx + 1] / 255;
  const baseB = out[idx + 2] / 255;
  const srcR = ovR / 255;
  const srcG = ovG / 255;
  const srcB = ovB / 255;

  const blendedR = blendChannel(baseR, srcR, blendMode);
  const blendedG = blendChannel(baseG, srcG, blendMode);
  const blendedB = blendChannel(baseB, srcB, blendMode);

  const a = clamp01(ovA);
  const invA = 1 - a;
  out[idx] = Math.round(clamp((baseR * invA + blendedR * a) * 255, 0, 255));
  out[idx + 1] = Math.round(clamp((baseG * invA + blendedG * a) * 255, 0, 255));
  out[idx + 2] = Math.round(clamp((baseB * invA + blendedB * a) * 255, 0, 255));
  if (!respectLayerAlpha) {
    const dstA = dstAlphaByte / 255;
    out[idx + 3] = Math.round(clamp01(dstA + a * (1 - dstA)) * 255);
  }
}

export function applyGradientPatternToRgbaBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: LayerGradientPatternConfig | null | undefined,
  options: ApplyGradientPatternOptions = {},
): Uint8ClampedArray {
  if (!config || width <= 0 || height <= 0 || !hasActiveGradientPattern(config)) {
    return rgba;
  }

  const respectLayerAlpha = options.respectLayerAlpha ?? true;
  const out = new Uint8ClampedArray(rgba);

  if (hasActiveGradientFill(config.gradient)) {
    const grad = config.gradient;
    const stops = parseStops(grad.stops);
    const angleRad = (grad.angleDeg * Math.PI) / 180;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const scale = clamp(grad.scalePercent / 100, 0.2, 3);
    const sample: [number, number, number, number] = [0, 0, 0, 0];

    for (let y = 0; y < height; y += 1) {
      const v = (y + 0.5) / height;
      const rowOffset = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const idx = rowOffset + x * 4;
        if (respectLayerAlpha && out[idx + 3] === 0) continue;
        const u = (x + 0.5) / width;
        const t = evaluateGradientParameter(u, v, grad, cosA, sinA, angleRad, scale);
        sampleParsedStops(t, stops, sample);
        const effAlpha = sample[3] * grad.opacity;
        compositeOverlayPixel(
          out,
          idx,
          sample[0],
          sample[1],
          sample[2],
          effAlpha,
          grad.blendMode,
          respectLayerAlpha,
        );
      }
    }
  }

  if (hasActivePatternFill(config.pattern)) {
    const pat = config.pattern;
    const cell = clamp(pat.scalePx, 6, 96);
    const angleRad = (pat.angleDeg * Math.PI) / 180;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const [fgR, fgG, fgB] = parseHexToRgb(pat.foregroundColor);
    const hasBg = pat.backgroundColor !== null;
    const [bgR, bgG, bgB] = hasBg ? parseHexToRgb(pat.backgroundColor ?? "#0f172a") : [0, 0, 0];

    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const idx = rowOffset + x * 4;
        if (respectLayerAlpha && out[idx + 3] === 0) continue;
        const rx = x * cosA + y * sinA;
        const ry = -x * sinA + y * cosA;
        const mask = evaluatePatternMask(rx, ry, cell, pat.kind);
        if (hasBg) {
          const invMask = 1 - mask;
          const r = fgR * mask + bgR * invMask;
          const g = fgG * mask + bgG * invMask;
          const b = fgB * mask + bgB * invMask;
          compositeOverlayPixel(out, idx, r, g, b, pat.opacity, pat.blendMode, respectLayerAlpha);
        } else {
          compositeOverlayPixel(
            out,
            idx,
            fgR,
            fgG,
            fgB,
            mask * pat.opacity,
            pat.blendMode,
            respectLayerAlpha,
          );
        }
      }
    }
  }

  return out;
}

export function applyGradientPatternToImageData(
  imageData: GradientPatternPixelBufferLike,
  config: LayerGradientPatternConfig | null | undefined,
  options: ApplyGradientPatternOptions = {},
): boolean {
  if (!config || !hasActiveGradientPattern(config)) {
    return false;
  }
  const composited = applyGradientPatternToRgbaBuffer(
    imageData.data,
    imageData.width,
    imageData.height,
    config,
    options,
  );
  if (composited === imageData.data) {
    return false;
  }
  imageData.data.set(composited);
  return true;
}

export function renderGradientPatternOverlayToCanvas(
  canvas: HTMLCanvasElement,
  config: LayerGradientPatternConfig | null | undefined,
  options: ApplyGradientPatternOptions = { respectLayerAlpha: false },
): boolean {
  if (!config || !hasActiveGradientPattern(config)) {
    return false;
  }
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || canvas.width <= 0 || canvas.height <= 0) {
    return false;
  }
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const applied = applyGradientPatternToImageData(imageData, config, options);
  if (applied) {
    ctx.putImageData(imageData, 0, 0);
  }
  return applied;
}

export function buildGradientPreviewCss(
  spec: Pick<GradientFillSpec, "kind" | "angleDeg" | "reverse" | "stops">,
): string {
  const ordered = [...spec.stops].sort((a, b) => a.offset - b.offset);
  const stopList = (
    spec.reverse ? [...ordered].reverse().map((s) => ({ ...s, offset: 1 - s.offset })) : ordered
  ).map((stop) => {
    const [r, g, b] = parseHexToRgb(stop.color);
    const pct = Math.round(clamp01(stop.offset) * 100);
    return `rgba(${r}, ${g}, ${b}, ${clamp01(stop.opacity).toFixed(2)}) ${pct}%`;
  });
  const stopsStr = stopList.join(", ");
  if (spec.kind === "radial") {
    return `radial-gradient(circle at center, ${stopsStr})`;
  }
  if (spec.kind === "conic") {
    return `conic-gradient(from ${Math.round(spec.angleDeg)}deg at center, ${stopsStr})`;
  }
  return `linear-gradient(${Math.round(spec.angleDeg)}deg, ${stopsStr})`;
}

export function buildPatternPreviewCss(
  spec: Pick<PatternFillSpec, "kind" | "foregroundColor" | "backgroundColor">,
): { backgroundColor: string; backgroundImage: string; backgroundSize?: string } {
  const fg = normalizeHexColor(spec.foregroundColor, "#ffffff");
  const bg = spec.backgroundColor ? normalizeHexColor(spec.backgroundColor, "#181c24") : "#181c24";
  switch (spec.kind) {
    case "dots":
      return {
        backgroundColor: bg,
        backgroundImage: `radial-gradient(${fg} 26%, transparent 28%)`,
        backgroundSize: "8px 8px",
      };
    case "diagonal_stripes":
      return {
        backgroundColor: bg,
        backgroundImage: `repeating-linear-gradient(45deg, ${fg} 0 3px, transparent 3px 7px)`,
      };
    case "checker":
      return {
        backgroundColor: bg,
        backgroundImage: `repeating-conic-gradient(${fg} 0% 25%, transparent 0% 50%)`,
        backgroundSize: "10px 10px",
      };
    case "film_grain":
      return {
        backgroundColor: bg,
        backgroundImage: `radial-gradient(${fg} 1px, transparent 1px), radial-gradient(rgba(255,255,255,0.45) 1px, transparent 1px)`,
        backgroundSize: "5px 5px",
      };
    case "grid":
      return {
        backgroundColor: bg,
        backgroundImage: `linear-gradient(to right, ${fg} 1px, transparent 1px), linear-gradient(to bottom, ${fg} 1px, transparent 1px)`,
        backgroundSize: "8px 8px",
      };
    case "asanoha_lattice":
      return {
        backgroundColor: bg,
        backgroundImage: `linear-gradient(45deg, transparent 44%, ${fg} 45%, ${fg} 55%, transparent 56%), linear-gradient(-45deg, transparent 44%, ${fg} 45%, ${fg} 55%, transparent 56%), linear-gradient(to right, ${fg} 1px, transparent 1px)`,
        backgroundSize: "12px 12px",
      };
  }
}
