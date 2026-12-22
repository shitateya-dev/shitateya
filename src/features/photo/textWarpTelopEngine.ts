import type { TextLayerSpecDto_Serialize } from "../../generated/bindings";

export type TextWarpKind = "none" | "arch" | "arc_upper" | "arc_lower" | "wave" | "flag" | "bulge";

export interface TextWarpKindMeta {
  readonly id: TextWarpKind;
  readonly label: string;
}

export const TEXT_WARP_KINDS: readonly TextWarpKindMeta[] = [
  { id: "none", label: "なし" },
  { id: "arch", label: "アーチ" },
  { id: "arc_upper", label: "上弧" },
  { id: "arc_lower", label: "下弧" },
  { id: "wave", label: "波型" },
  { id: "flag", label: "旗型" },
  { id: "bulge", label: "ふくらみ" },
];

export interface TextWarpStyle {
  readonly kind: TextWarpKind;
  /** -100..100 (0 = 変形なし) */
  readonly bendPercent: number;
  /** -50..50 */
  readonly horizontalDistort: number;
  /** -50..50 */
  readonly verticalDistort: number;
}

export interface TextWarpDisplacement {
  /** 正規化水平変位量 (テキスト領域幅に対する比率) */
  readonly dx: number;
  /** 正規化垂直変位量 (テキスト領域高さに対する比率) */
  readonly dy: number;
}

export type TelopStrokeSlotId = "inner" | "middle" | "outer";

export interface TelopStrokeSpec {
  readonly id: TelopStrokeSlotId;
  readonly label: string;
  readonly enabled: boolean;
  readonly color: string;
  /** 0..32 px (ドキュメント基準太さ) */
  readonly widthPx: number;
}

export interface TextGradientStop {
  /** 0..1 */
  readonly offset: number;
  readonly color: string;
}

export interface TextGradientFillSpec {
  readonly enabled: boolean;
  /** 0..360 度 (90 = 上から下の縦グラデーション) */
  readonly angleDeg: number;
  readonly stops: readonly TextGradientStop[];
}

export interface TelopShadowSpec {
  readonly enabled: boolean;
  readonly color: string;
  /** -40..40 px */
  readonly offsetX: number;
  /** -40..40 px */
  readonly offsetY: number;
  /** 0..48 px */
  readonly blurPx: number;
  /** 0..1 */
  readonly opacity: number;
}

export type TelopPresetId =
  | "youtube_shock_gold"
  | "variety_red_white"
  | "cyber_neon_glow"
  | "cinema_silver_arch"
  | "news_breaking_yellow"
  | "soft_pop_pastel";

export interface TextWarpTelopConfig {
  readonly enabled: boolean;
  readonly presetId: TelopPresetId | null;
  readonly warp: TextWarpStyle;
  readonly outlines: readonly [TelopStrokeSpec, TelopStrokeSpec, TelopStrokeSpec];
  readonly gradientFill: TextGradientFillSpec;
  readonly shadow: TelopShadowSpec;
}

export interface TelopStylePreset {
  readonly id: TelopPresetId;
  readonly label: string;
  readonly description: string;
  readonly previewBgCss: string;
  readonly previewTextGradientCss: string;
  readonly previewStrokeColor: string;
  readonly config: TextWarpTelopConfig;
}

export interface TextWarpBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WarpedTelopRenderBox {
  readonly width: number;
  readonly height: number;
  readonly docWidth: number;
  readonly fallbackText?: string;
}

export interface WarpedTelopRenderOptions {
  readonly createOffscreenCanvas?: (width: number, height: number) => HTMLCanvasElement | null;
}

const VALID_WARP_KINDS = new Set<TextWarpKind>(TEXT_WARP_KINDS.map((item) => item.id));

const HEX_COLOR_RE = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function normalizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return fallback;
  if (trimmed.length === 4) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

function hexToRgbTuple(hex: string): readonly [number, number, number] {
  const safe = normalizeHexColor(hex, "#000000");
  return [
    Number.parseInt(safe.slice(1, 3), 16),
    Number.parseInt(safe.slice(3, 5), 16),
    Number.parseInt(safe.slice(5, 7), 16),
  ];
}

export function createDefaultTextWarpStyle(): TextWarpStyle {
  return {
    kind: "none",
    bendPercent: 0,
    horizontalDistort: 0,
    verticalDistort: 0,
  };
}

export function createDefaultTelopOutlines(): readonly [
  TelopStrokeSpec,
  TelopStrokeSpec,
  TelopStrokeSpec,
] {
  return [
    { id: "inner", label: "内側縁取り", enabled: false, color: "#111111", widthPx: 6 },
    { id: "middle", label: "中間縁取り", enabled: false, color: "#ffffff", widthPx: 5 },
    { id: "outer", label: "外側縁取り", enabled: false, color: "#b91c1c", widthPx: 4 },
  ];
}

export function createDefaultTextGradientFill(): TextGradientFillSpec {
  return {
    enabled: false,
    angleDeg: 90,
    stops: [
      { offset: 0, color: "#fff7b2" },
      { offset: 0.5, color: "#ffbe1a" },
      { offset: 1, color: "#c96a00" },
    ],
  };
}

export function createDefaultTelopShadow(): TelopShadowSpec {
  return {
    enabled: false,
    color: "#000000",
    offsetX: 4,
    offsetY: 6,
    blurPx: 10,
    opacity: 0.85,
  };
}

export function createDefaultTextWarpTelopConfig(): TextWarpTelopConfig {
  return {
    enabled: false,
    presetId: null,
    warp: createDefaultTextWarpStyle(),
    outlines: createDefaultTelopOutlines(),
    gradientFill: createDefaultTextGradientFill(),
    shadow: createDefaultTelopShadow(),
  };
}

export const TELOP_STYLE_PRESETS: readonly TelopStylePreset[] = [
  {
    id: "youtube_shock_gold",
    label: "衝撃ゴールド袋文字",
    description: "黄金グラデ＋黒白二重縁取り＋赤影＋緩やかアーチ",
    previewBgCss: "linear-gradient(135deg, #2b130a 0%, #451a03 100%)",
    previewTextGradientCss: "linear-gradient(180deg, #fff7b2 0%, #ffbe1a 52%, #c96a00 100%)",
    previewStrokeColor: "#ffffff",
    config: {
      enabled: true,
      presetId: "youtube_shock_gold",
      warp: { kind: "arch", bendPercent: 22, horizontalDistort: 0, verticalDistort: 0 },
      outlines: [
        { id: "inner", label: "内側縁取り", enabled: true, color: "#141414", widthPx: 6 },
        { id: "middle", label: "中間縁取り", enabled: true, color: "#ffffff", widthPx: 5 },
        { id: "outer", label: "外側縁取り", enabled: false, color: "#991b1b", widthPx: 4 },
      ],
      gradientFill: {
        enabled: true,
        angleDeg: 90,
        stops: [
          { offset: 0, color: "#fff7b2" },
          { offset: 0.5, color: "#ffbe1a" },
          { offset: 1, color: "#c96a00" },
        ],
      },
      shadow: {
        enabled: true,
        color: "#dc2626",
        offsetX: 4,
        offsetY: 6,
        blurPx: 10,
        opacity: 0.9,
      },
    },
  },
  {
    id: "variety_red_white",
    label: "バラエティ赤白三重",
    description: "鮮烈レッド＋白・濃紺の三重袋文字＋波型ウェーブ",
    previewBgCss: "linear-gradient(135deg, #0f172a 0%, #1e293b 100%)",
    previewTextGradientCss: "linear-gradient(180deg, #ff6b6b 0%, #e11d2e 55%, #990012 100%)",
    previewStrokeColor: "#f8fafc",
    config: {
      enabled: true,
      presetId: "variety_red_white",
      warp: { kind: "wave", bendPercent: 28, horizontalDistort: 0, verticalDistort: 0 },
      outlines: [
        { id: "inner", label: "内側縁取り", enabled: true, color: "#ffffff", widthPx: 5 },
        { id: "middle", label: "中間縁取り", enabled: true, color: "#1e3a8a", widthPx: 5 },
        { id: "outer", label: "外側縁取り", enabled: true, color: "#0b1120", widthPx: 4 },
      ],
      gradientFill: {
        enabled: true,
        angleDeg: 90,
        stops: [
          { offset: 0, color: "#ff6b6b" },
          { offset: 0.5, color: "#e11d2e" },
          { offset: 1, color: "#990012" },
        ],
      },
      shadow: {
        enabled: true,
        color: "#020617",
        offsetX: 3,
        offsetY: 5,
        blurPx: 6,
        opacity: 0.85,
      },
    },
  },
  {
    id: "cyber_neon_glow",
    label: "ネオン発光タイトル",
    description: "シアン〜マゼンタ＋暗色縁取り＋発光グロー",
    previewBgCss: "linear-gradient(135deg, #090d1f 0%, #1e1038 100%)",
    previewTextGradientCss: "linear-gradient(90deg, #22d3ee 0%, #a855f7 52%, #f43f5e 100%)",
    previewStrokeColor: "#22d3ee",
    config: {
      enabled: true,
      presetId: "cyber_neon_glow",
      warp: { kind: "flag", bendPercent: 18, horizontalDistort: 0, verticalDistort: 0 },
      outlines: [
        { id: "inner", label: "内側縁取り", enabled: true, color: "#0f172a", widthPx: 5 },
        { id: "middle", label: "中間縁取り", enabled: true, color: "#38bdf8", widthPx: 3 },
        { id: "outer", label: "外側縁取り", enabled: false, color: "#c026d3", widthPx: 3 },
      ],
      gradientFill: {
        enabled: true,
        angleDeg: 15,
        stops: [
          { offset: 0, color: "#22d3ee" },
          { offset: 0.5, color: "#a855f7" },
          { offset: 1, color: "#f43f5e" },
        ],
      },
      shadow: {
        enabled: true,
        color: "#22d3ee",
        offsetX: 0,
        offsetY: 0,
        blurPx: 22,
        opacity: 0.95,
      },
    },
  },
  {
    id: "cinema_silver_arch",
    label: "シネマ銀アーチ",
    description: "銀メタリック＋チャコール縁取り＋重厚アーチ",
    previewBgCss: "linear-gradient(135deg, #111827 0%, #334155 100%)",
    previewTextGradientCss: "linear-gradient(180deg, #ffffff 0%, #cbd5e1 52%, #475569 100%)",
    previewStrokeColor: "#94a3b8",
    config: {
      enabled: true,
      presetId: "cinema_silver_arch",
      warp: { kind: "arch", bendPercent: 34, horizontalDistort: 0, verticalDistort: 0 },
      outlines: [
        { id: "inner", label: "内側縁取り", enabled: true, color: "#1e293b", widthPx: 5 },
        { id: "middle", label: "中間縁取り", enabled: true, color: "#94a3b8", widthPx: 2 },
        { id: "outer", label: "外側縁取り", enabled: false, color: "#0f172a", widthPx: 3 },
      ],
      gradientFill: {
        enabled: true,
        angleDeg: 90,
        stops: [
          { offset: 0, color: "#ffffff" },
          { offset: 0.5, color: "#cbd5e1" },
          { offset: 1, color: "#475569" },
        ],
      },
      shadow: {
        enabled: true,
        color: "#020617",
        offsetX: 0,
        offsetY: 6,
        blurPx: 14,
        opacity: 0.8,
      },
    },
  },
  {
    id: "news_breaking_yellow",
    label: "速報イエロー強調",
    description: "鮮やかイエロー＋黒・深紅・白の三重枠＋上弧",
    previewBgCss: "linear-gradient(135deg, #450a0a 0%, #7f1d1d 100%)",
    previewTextGradientCss: "linear-gradient(180deg, #fef9c3 0%, #facc15 55%, #eab308 100%)",
    previewStrokeColor: "#dc2626",
    config: {
      enabled: true,
      presetId: "news_breaking_yellow",
      warp: { kind: "arc_upper", bendPercent: 20, horizontalDistort: 0, verticalDistort: 0 },
      outlines: [
        { id: "inner", label: "内側縁取り", enabled: true, color: "#09090b", widthPx: 6 },
        { id: "middle", label: "中間縁取り", enabled: true, color: "#dc2626", widthPx: 6 },
        { id: "outer", label: "外側縁取り", enabled: true, color: "#ffffff", widthPx: 3 },
      ],
      gradientFill: {
        enabled: true,
        angleDeg: 90,
        stops: [
          { offset: 0, color: "#fef9c3" },
          { offset: 0.5, color: "#facc15" },
          { offset: 1, color: "#eab308" },
        ],
      },
      shadow: {
        enabled: true,
        color: "#000000",
        offsetX: 4,
        offsetY: 5,
        blurPx: 6,
        opacity: 0.85,
      },
    },
  },
  {
    id: "soft_pop_pastel",
    label: "ポップ丸文字パステル",
    description: "桃色パステルグラデ＋極太白フチ＋ふくらみ変形",
    previewBgCss: "linear-gradient(135deg, #4c1d45 0%, #7c2d52 100%)",
    previewTextGradientCss: "linear-gradient(180deg, #fbcfe8 0%, #f472b6 55%, #fb923c 100%)",
    previewStrokeColor: "#ffffff",
    config: {
      enabled: true,
      presetId: "soft_pop_pastel",
      warp: { kind: "bulge", bendPercent: 32, horizontalDistort: 0, verticalDistort: 0 },
      outlines: [
        { id: "inner", label: "内側縁取り", enabled: true, color: "#ffffff", widthPx: 8 },
        { id: "middle", label: "中間縁取り", enabled: true, color: "#f43f5e", widthPx: 3 },
        { id: "outer", label: "外側縁取り", enabled: false, color: "#fdf2f8", widthPx: 3 },
      ],
      gradientFill: {
        enabled: true,
        angleDeg: 90,
        stops: [
          { offset: 0, color: "#fbcfe8" },
          { offset: 0.5, color: "#f472b6" },
          { offset: 1, color: "#fb923c" },
        ],
      },
      shadow: {
        enabled: true,
        color: "#be185d",
        offsetX: 0,
        offsetY: 5,
        blurPx: 10,
        opacity: 0.55,
      },
    },
  },
];

const PRESET_BY_ID = new Map<TelopPresetId, TelopStylePreset>(
  TELOP_STYLE_PRESETS.map((preset) => [preset.id, preset]),
);

function cloneConfig(config: TextWarpTelopConfig): TextWarpTelopConfig {
  return {
    enabled: config.enabled,
    presetId: config.presetId,
    warp: { ...config.warp },
    outlines: [{ ...config.outlines[0] }, { ...config.outlines[1] }, { ...config.outlines[2] }],
    gradientFill: {
      enabled: config.gradientFill.enabled,
      angleDeg: config.gradientFill.angleDeg,
      stops: config.gradientFill.stops.map((stop) => ({ ...stop })),
    },
    shadow: { ...config.shadow },
  };
}

export function applyTelopStylePreset(presetId: TelopPresetId): TextWarpTelopConfig {
  const found = PRESET_BY_ID.get(presetId);
  if (!found) {
    return createDefaultTextWarpTelopConfig();
  }
  return cloneConfig(found.config);
}

export function normalizeTextWarpStyle(raw: unknown): TextWarpStyle {
  const defaults = createDefaultTextWarpStyle();
  if (!raw || typeof raw !== "object") return defaults;
  const record = raw as Record<string, unknown>;
  const kind = VALID_WARP_KINDS.has(record.kind as TextWarpKind)
    ? (record.kind as TextWarpKind)
    : defaults.kind;
  return {
    kind,
    bendPercent: Math.round(clampNumber(Number(record.bendPercent), -100, 100, 0)),
    horizontalDistort: Math.round(clampNumber(Number(record.horizontalDistort), -50, 50, 0)),
    verticalDistort: Math.round(clampNumber(Number(record.verticalDistort), -50, 50, 0)),
  };
}

export function normalizeTextWarpTelopConfig(raw: unknown): TextWarpTelopConfig {
  const defaults = createDefaultTextWarpTelopConfig();
  if (!raw || typeof raw !== "object") return defaults;
  const record = raw as Record<string, unknown>;

  const rawOutlines = Array.isArray(record.outlines) ? record.outlines : [];
  const outlines = defaults.outlines.map((fallbackStroke, index) => {
    const candidate = rawOutlines[index];
    if (!candidate || typeof candidate !== "object") {
      return { ...fallbackStroke };
    }
    const c = candidate as Record<string, unknown>;
    return {
      id: fallbackStroke.id,
      label: fallbackStroke.label,
      enabled: Boolean(c.enabled),
      color: normalizeHexColor(c.color, fallbackStroke.color),
      widthPx: Math.round(clampNumber(Number(c.widthPx), 0, 32, fallbackStroke.widthPx)),
    };
  }) as unknown as readonly [TelopStrokeSpec, TelopStrokeSpec, TelopStrokeSpec];

  const rawGrad =
    record.gradientFill && typeof record.gradientFill === "object"
      ? (record.gradientFill as Record<string, unknown>)
      : null;
  const rawStops = rawGrad && Array.isArray(rawGrad.stops) ? rawGrad.stops : [];
  const normalizedStops: TextGradientStop[] =
    rawStops.length >= 2
      ? rawStops.slice(0, 5).map((entry, idx) => {
          const s = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
          const fallbackOffset = rawStops.length > 1 ? idx / (rawStops.length - 1) : 0;
          const fallbackColor = defaults.gradientFill.stops[Math.min(idx, 2)].color;
          return {
            offset: clampNumber(Number(s.offset), 0, 1, fallbackOffset),
            color: normalizeHexColor(s.color, fallbackColor),
          };
        })
      : defaults.gradientFill.stops.map((stop) => ({ ...stop }));
  normalizedStops.sort((a, b) => a.offset - b.offset);

  const rawShadow =
    record.shadow && typeof record.shadow === "object"
      ? (record.shadow as Record<string, unknown>)
      : null;
  const shadow: TelopShadowSpec = rawShadow
    ? {
        enabled: Boolean(rawShadow.enabled),
        color: normalizeHexColor(rawShadow.color, defaults.shadow.color),
        offsetX: Math.round(
          clampNumber(Number(rawShadow.offsetX), -40, 40, defaults.shadow.offsetX),
        ),
        offsetY: Math.round(
          clampNumber(Number(rawShadow.offsetY), -40, 40, defaults.shadow.offsetY),
        ),
        blurPx: Math.round(clampNumber(Number(rawShadow.blurPx), 0, 48, defaults.shadow.blurPx)),
        opacity: clampNumber(Number(rawShadow.opacity), 0, 1, defaults.shadow.opacity),
      }
    : { ...defaults.shadow };

  const presetCandidate =
    typeof record.presetId === "string" && PRESET_BY_ID.has(record.presetId as TelopPresetId)
      ? (record.presetId as TelopPresetId)
      : null;

  return {
    enabled: Boolean(record.enabled),
    presetId: presetCandidate,
    warp: normalizeTextWarpStyle(record.warp),
    outlines,
    gradientFill: {
      enabled: Boolean(rawGrad?.enabled),
      angleDeg: Math.round(
        clampNumber(Number(rawGrad?.angleDeg), 0, 360, defaults.gradientFill.angleDeg),
      ),
      stops: normalizedStops,
    },
    shadow,
  };
}

export function hasActiveTextWarp(warp: TextWarpStyle | null | undefined): boolean {
  if (!warp || warp.kind === "none") return false;
  return (
    Math.abs(warp.bendPercent) >= 0.5 ||
    Math.abs(warp.horizontalDistort) >= 0.5 ||
    Math.abs(warp.verticalDistort) >= 0.5
  );
}

export function hasActiveTelopOutlines(
  outlines: readonly TelopStrokeSpec[] | null | undefined,
): boolean {
  if (!outlines) return false;
  return outlines.some((stroke) => stroke.enabled && stroke.widthPx > 0);
}

export function hasActiveTextWarpTelop(config: TextWarpTelopConfig | null | undefined): boolean {
  if (!config?.enabled) return false;
  if (hasActiveTextWarp(config.warp)) return true;
  if (hasActiveTelopOutlines(config.outlines)) return true;
  if (config.gradientFill.enabled && config.gradientFill.stops.length >= 2) return true;
  if (config.shadow.enabled && config.shadow.opacity > 0.01) return true;
  return false;
}

export function isDefaultTextWarpTelopConfig(config: TextWarpTelopConfig): boolean {
  const def = createDefaultTextWarpTelopConfig();
  return (
    config.enabled === def.enabled &&
    config.presetId === def.presetId &&
    config.warp.kind === def.warp.kind &&
    config.warp.bendPercent === def.warp.bendPercent &&
    config.warp.horizontalDistort === def.warp.horizontalDistort &&
    config.warp.verticalDistort === def.warp.verticalDistort &&
    config.gradientFill.enabled === def.gradientFill.enabled &&
    config.shadow.enabled === def.shadow.enabled &&
    config.outlines.every((stroke, idx) => stroke.enabled === def.outlines[idx].enabled)
  );
}

export function buildTextGradientCss(gradientFill: TextGradientFillSpec): string {
  const stops =
    gradientFill.stops.length >= 2 ? gradientFill.stops : createDefaultTextGradientFill().stops;
  const cssAngle = (gradientFill.angleDeg + 90) % 360;
  const stopParts = stops.map(
    (stop) => `${normalizeHexColor(stop.color, "#ffffff")} ${Math.round(stop.offset * 100)}%`,
  );
  return `linear-gradient(${cssAngle}deg, ${stopParts.join(", ")})`;
}

/**
 * 純粋なテキストワープ変位場評価関数。
 * u, v ∈ [-1, 1]（テキスト外接領域の中心を原点とする正規化座標）に対して
 * 順方向ワープ変位 { dx, dy } を返す。
 * kind === "none" または bend=0 & distort=0 の場合は厳密な恒等変換 { dx: 0, dy: 0 } を返す。
 */
export function computeTextWarpOffset(
  u: number,
  v: number,
  warp: TextWarpStyle,
): TextWarpDisplacement {
  if (warp.kind === "none") {
    return { dx: 0, dy: 0 };
  }
  const bend = clampNumber(warp.bendPercent, -100, 100, 0) / 100;
  const hDistort = clampNumber(warp.horizontalDistort, -50, 50, 0) / 100;
  const vDistort = clampNumber(warp.verticalDistort, -50, 50, 0) / 100;

  if (Math.abs(bend) < 1e-4 && Math.abs(hDistort) < 1e-4 && Math.abs(vDistort) < 1e-4) {
    return { dx: 0, dy: 0 };
  }

  const cu = clampNumber(u, -1.5, 1.5, 0);
  const cv = clampNumber(v, -1.5, 1.5, 0);

  let dx = 0;
  let dy = 0;

  switch (warp.kind) {
    case "arch": {
      // 中央が持ち上がり左右が下がる対称アーチ（字高を維持）
      dy = bend * (cu * cu - 0.5) * 0.55;
      break;
    }
    case "arc_upper": {
      // 上辺のみ弧を描き、下辺 (v = +1) は水平を維持
      const topWeight = Math.max(0, (1 - cv) * 0.5);
      dy = -bend * (1 - cu * cu) * topWeight * 0.65;
      break;
    }
    case "arc_lower": {
      // 下辺のみ弧を描き、上辺 (v = -1) は水平を維持
      const bottomWeight = Math.max(0, (1 + cv) * 0.5);
      dy = bend * (1 - cu * cu) * bottomWeight * 0.65;
      break;
    }
    case "wave": {
      // 1.5周期の波打ち＋わずかな横方向のうねり
      dy = Math.cos(cu * Math.PI * 1.5) * bend * 0.34;
      dx = Math.sin(cu * Math.PI) * cv * bend * 0.08;
      break;
    }
    case "flag": {
      // 旗のはためき（純粋な1周期サイン波、縦画は垂直維持）
      dy = Math.sin(cu * Math.PI) * bend * 0.36;
      break;
    }
    case "bulge": {
      // 中央が上下・左右に膨らむ（負値でくびれ）
      dy = cv * (1 - cu * cu) * bend * 0.45;
      dx = cu * (1 - cv * cv) * bend * 0.12;
      break;
    }
  }

  if (Math.abs(hDistort) >= 1e-4) {
    dy += cv * cu * hDistort * 0.55;
    dx += (1 - cu * cu) * hDistort * 0.2;
  }
  if (Math.abs(vDistort) >= 1e-4) {
    dx += cu * cv * vDistort * 0.55;
    dy += (1 - cv * cv) * vDistort * 0.2;
  }

  return {
    dx: dx === 0 ? 0 : dx,
    dy: dy === 0 ? 0 : dy,
  };
}

function findNonTransparentBounds(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): TextWarpBounds | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (data[rowOffset + x * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX + 1),
    height: Math.max(1, maxY - minY + 1),
  };
}

function sampleBilinearRgba(
  srcData: Uint8ClampedArray,
  width: number,
  height: number,
  sx: number,
  sy: number,
): readonly [number, number, number, number] {
  if (sx < -0.5 || sy < -0.5 || sx > width - 0.5 || sy > height - 0.5) {
    return [0, 0, 0, 0];
  }
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const fx = sx - x0;
  const fy = sy - y0;

  const sampleAt = (px: number, py: number): readonly [number, number, number, number] => {
    if (px < 0 || py < 0 || px >= width || py >= height) return [0, 0, 0, 0];
    const idx = (py * width + px) * 4;
    return [srcData[idx], srcData[idx + 1], srcData[idx + 2], srcData[idx + 3]];
  };

  const c00 = sampleAt(x0, y0);
  const c10 = sampleAt(x0 + 1, y0);
  const c01 = sampleAt(x0, y0 + 1);
  const c11 = sampleAt(x0 + 1, y0 + 1);

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const a = c00[3] * w00 + c10[3] * w10 + c01[3] * w01 + c11[3] * w11;
  if (a <= 0.5) {
    return [0, 0, 0, 0];
  }

  // 透過エッジでの黒ずみを防ぐためアルファ重み付き補間
  const a00 = c00[3] * w00;
  const a10 = c10[3] * w10;
  const a01 = c01[3] * w01;
  const a11 = c11[3] * w11;
  const invA = 1 / a;

  return [
    Math.round((c00[0] * a00 + c10[0] * a10 + c01[0] * a01 + c11[0] * a11) * invA),
    Math.round((c00[1] * a00 + c10[1] * a10 + c01[1] * a01 + c11[1] * a11) * invA),
    Math.round((c00[2] * a00 + c10[2] * a10 + c01[2] * a01 + c11[2] * a11) * invA),
    Math.round(Math.min(255, a)),
  ];
}

/**
 * RGBA ピクセルバッファに対してテキストワープ変形（逆写像＋バイリニア補間）を適用する。
 */
export function warpRgbaBufferWithTextWarp(
  srcData: Uint8ClampedArray,
  width: number,
  height: number,
  warp: TextWarpStyle,
  explicitBounds?: TextWarpBounds | null,
): Uint8ClampedArray {
  if (!hasActiveTextWarp(warp) || width <= 0 || height <= 0) {
    return new Uint8ClampedArray(srcData);
  }

  const bounds = explicitBounds ?? findNonTransparentBounds(srcData, width, height);
  if (!bounds) {
    return new Uint8ClampedArray(srcData);
  }

  const out = new Uint8ClampedArray(width * height * 4);
  const halfW = Math.max(1, bounds.width * 0.5);
  const halfH = Math.max(1, bounds.height * 0.5);
  const centerX = bounds.x + halfW;
  const centerY = bounds.y + halfH;

  // ワープによって移動し得る範囲を余裕を持って走査
  const padX = Math.ceil(bounds.width * 0.35 + 8);
  const padY = Math.ceil(bounds.height * 0.85 + 12);
  const minY = Math.max(0, Math.floor(bounds.y - padY));
  const maxY = Math.min(height - 1, Math.ceil(bounds.y + bounds.height + padY));
  const minX = Math.max(0, Math.floor(bounds.x - padX));
  const maxX = Math.min(width - 1, Math.ceil(bounds.x + bounds.width + padX));

  for (let py = minY; py <= maxY; py += 1) {
    const vDst = (py - centerY) / halfH;
    for (let px = minX; px <= maxX; px += 1) {
      const uDst = (px - centerX) / halfW;

      // 3回の固定点反復で順写像 (uSrc + dx, vSrc + dy) = (uDst, vDst) の逆写像を解く
      let uSrc = uDst;
      let vSrc = vDst;
      for (let iter = 0; iter < 3; iter += 1) {
        const off = computeTextWarpOffset(uSrc, vSrc, warp);
        uSrc = uDst - off.dx;
        vSrc = vDst - off.dy;
      }

      const sx = centerX + uSrc * halfW;
      const sy = centerY + vSrc * halfH;
      if (sx < bounds.x - 2 || sx > bounds.x + bounds.width + 2) continue;
      if (sy < bounds.y - 2 || sy > bounds.y + bounds.height + 2) continue;

      const [r, g, b, a] = sampleBilinearRgba(srcData, width, height, sx, sy);
      if (a <= 0) continue;

      const dstIdx = (py * width + px) * 4;
      out[dstIdx] = r;
      out[dstIdx + 1] = g;
      out[dstIdx + 2] = b;
      out[dstIdx + 3] = a;
    }
  }

  return out;
}

function createWorkingCanvas(
  width: number,
  height: number,
  factory?: (width: number, height: number) => HTMLCanvasElement | null,
): HTMLCanvasElement | null {
  try {
    const canvas = factory
      ? factory(width, height)
      : typeof document !== "undefined" && typeof document.createElement === "function"
        ? document.createElement("canvas")
        : null;
    if (!canvas) return null;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    return canvas;
  } catch {
    return null;
  }
}

/**
 * 描画済みテキストキャンバスに滑らかなワープ変形（アーチ・上弧・下弧・波型・旗型・ふくらみ）を適用する。
 */
export function warpTextCanvas2D(
  sourceCanvas: HTMLCanvasElement,
  warp: TextWarpStyle,
  options?: WarpedTelopRenderOptions,
): HTMLCanvasElement {
  if (!hasActiveTextWarp(warp)) {
    return sourceCanvas;
  }
  const width = Math.max(1, Math.round(sourceCanvas.width));
  const height = Math.max(1, Math.round(sourceCanvas.height));
  const destCanvas = createWorkingCanvas(width, height, options?.createOffscreenCanvas);
  if (!destCanvas) {
    return sourceCanvas;
  }
  const srcCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const dstCtx = destCanvas.getContext("2d", { willReadFrequently: true });
  if (!srcCtx || !dstCtx) {
    return sourceCanvas;
  }

  try {
    const srcImage = srcCtx.getImageData(0, 0, width, height);
    const warpedRgba = warpRgbaBufferWithTextWarp(srcImage.data, width, height, warp);
    const outImage =
      typeof dstCtx.createImageData === "function"
        ? dstCtx.createImageData(width, height)
        : ({
            width,
            height,
            data: new Uint8ClampedArray(width * height * 4),
          } as unknown as ImageData);
    outImage.data.set(warpedRgba);
    dstCtx.putImageData(outImage, 0, 0);
    return destCanvas;
  } catch {
    // getImageData 制限時は細幅縦ストリップ分割描画でフォールバック
    const stripWidth = Math.max(1, Math.min(3, Math.floor(width / 120) || 1));
    for (let x = 0; x < width; x += stripWidth) {
      const u = (x / Math.max(1, width - 1)) * 2 - 1;
      const off = computeTextWarpOffset(u, 0, warp);
      dstCtx.drawImage(
        sourceCanvas,
        x,
        0,
        stripWidth,
        height,
        x + off.dx * width * 0.5,
        off.dy * height * 0.5,
        stripWidth,
        height,
      );
    }
    return destCanvas;
  }
}

function buildLineFillStyle(
  ctx: CanvasRenderingContext2D,
  fallbackColor: string,
  gradientFill: TextGradientFillSpec,
  centerX: number,
  lineY: number,
  lineWidthPx: number,
  fontSizePx: number,
): string | CanvasGradient {
  if (!gradientFill.enabled || gradientFill.stops.length < 2) {
    return fallbackColor;
  }
  const rad = (gradientFill.angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const halfSpanX = Math.max(fontSizePx * 0.5, lineWidthPx * 0.5);
  const halfSpanY = Math.max(fontSizePx * 0.58, 8);
  const x0 = centerX - cos * halfSpanX;
  const y0 = lineY - sin * halfSpanY;
  const x1 = centerX + cos * halfSpanX;
  const y1 = lineY + sin * halfSpanY;

  const grad = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const stop of gradientFill.stops) {
    grad.addColorStop(
      clampNumber(stop.offset, 0, 1, 0),
      normalizeHexColor(stop.color, fallbackColor),
    );
  }
  return grad;
}

function drawStyledTelopLines(
  ctx: CanvasRenderingContext2D,
  spec: TextLayerSpecDto_Serialize,
  config: TextWarpTelopConfig,
  box: WarpedTelopRenderBox,
): void {
  const { width: w, height: h, docWidth, fallbackText } = box;
  const scaleRatio = w / Math.max(1, docWidth);
  const fontSize = Math.max(12, Math.round((spec.fontSize ?? 64) * scaleRatio));
  const lineHeight = fontSize * (spec.lineHeight ?? 1.2);
  const lines = (spec.text || fallbackText || "テキスト").split("\n");

  ctx.save();
  ctx.font = `800 ${fontSize}px "${spec.fontFamily}", "Noto Sans JP", "Hiragino Kaku Gothic ProN", system-ui, sans-serif`;
  ctx.textAlign = spec.align;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.miterLimit = 2;

  const anchorX = spec.align === "left" ? w * 0.1 : spec.align === "right" ? w * 0.9 : w * 0.5;
  const totalHeight = lines.length * lineHeight;
  const startY = h * 0.5 - totalHeight / 2 + lineHeight / 2;

  // 有効な同心縁取りの累積幅（内側 → 中間 → 外側）を計算し、外側から内側へ順に描画
  const cumulativeStrokes: Array<{ color: string; lineWidthPx: number }> = [];
  let runningThickness = 0;
  for (const stroke of config.outlines) {
    if (!stroke.enabled || stroke.widthPx <= 0) continue;
    runningThickness += stroke.widthPx;
    cumulativeStrokes.push({
      color: normalizeHexColor(stroke.color, "#000000"),
      lineWidthPx: Math.max(1, runningThickness * scaleRatio * 2),
    });
  }

  // 既存テキスト仕様の標準縁取りがあり、多重縁取りが1つも有効でない場合は標準縁取りも尊重
  if (cumulativeStrokes.length === 0 && spec.outlineColorHex && (spec.outlineWidth ?? 0) > 0) {
    cumulativeStrokes.push({
      color: spec.outlineColorHex,
      lineWidthPx: Math.max(1, (spec.outlineWidth ?? 2) * scaleRatio * 2),
    });
  }

  const shadowActive = config.shadow.enabled && config.shadow.opacity > 0.01;
  const [sr, sg, sb] = hexToRgbTuple(config.shadow.color);
  const shadowRgba = `rgba(${sr}, ${sg}, ${sb}, ${clampNumber(config.shadow.opacity, 0, 1, 0.85)})`;
  const shadowOffX = config.shadow.offsetX * scaleRatio;
  const shadowOffY = config.shadow.offsetY * scaleRatio;
  const shadowBlur = Math.max(0, config.shadow.blurPx * scaleRatio);

  const applyShadow = (enable: boolean) => {
    if (enable && shadowActive) {
      ctx.shadowColor = shadowRgba;
      ctx.shadowOffsetX = shadowOffX;
      ctx.shadowOffsetY = shadowOffY;
      ctx.shadowBlur = shadowBlur;
    } else {
      ctx.shadowColor = "transparent";
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
      ctx.shadowBlur = 0;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const ly = startY + i * lineHeight;
    const measuredWidth =
      typeof ctx.measureText === "function"
        ? Math.max(fontSize, ctx.measureText(line).width)
        : Math.max(fontSize, line.length * fontSize * 0.72);
    const lineCenterX =
      spec.align === "left"
        ? anchorX + measuredWidth * 0.5
        : spec.align === "right"
          ? anchorX - measuredWidth * 0.5
          : anchorX;

    // 1. 外側 → 中間 → 内側 の順で同心縁取りを描画（最外縁のみドロップシャドウ投影）
    for (let sIdx = cumulativeStrokes.length - 1; sIdx >= 0; sIdx -= 1) {
      const stroke = cumulativeStrokes[sIdx];
      applyShadow(sIdx === cumulativeStrokes.length - 1);
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = stroke.lineWidthPx;
      ctx.strokeText(line, anchorX, ly);
    }

    // 2. 文字本体の多色グラデーション塗りまたは単色塗り（縁取りが無い場合はここで影を投影）
    applyShadow(cumulativeStrokes.length === 0);
    ctx.fillStyle = buildLineFillStyle(
      ctx,
      spec.colorHex || "#f4f6fa",
      config.gradientFill,
      lineCenterX,
      ly,
      measuredWidth,
      fontSize,
    );
    ctx.fillText(line, anchorX, ly);
  }

  applyShadow(false);
  ctx.restore();
}

/**
 * テキストレイヤーへワープ変形・二重／三重袋文字縁取り・文字グラデーション塗りを描画する純粋レンダラー。
 * styleConfig が無効または効果なしの場合は false を返し、呼び出し側の通常描画を一切変えない。
 */
export function renderWarpedTelopTextToCanvas(
  ctx: CanvasRenderingContext2D,
  textSpec: TextLayerSpecDto_Serialize,
  styleConfig: TextWarpTelopConfig | null | undefined,
  box: WarpedTelopRenderBox,
  options?: WarpedTelopRenderOptions,
): boolean {
  if (!styleConfig || !hasActiveTextWarpTelop(styleConfig)) {
    return false;
  }

  if (!hasActiveTextWarp(styleConfig.warp)) {
    drawStyledTelopLines(ctx, textSpec, styleConfig, box);
    return true;
  }

  const offWidth = Math.max(1, Math.round(box.width));
  const offHeight = Math.max(1, Math.round(box.height));
  const stagingCanvas = createWorkingCanvas(offWidth, offHeight, options?.createOffscreenCanvas);
  if (!stagingCanvas) {
    drawStyledTelopLines(ctx, textSpec, styleConfig, box);
    return true;
  }
  const stagingCtx = stagingCanvas.getContext("2d", { willReadFrequently: true });
  if (!stagingCtx) {
    drawStyledTelopLines(ctx, textSpec, styleConfig, box);
    return true;
  }

  stagingCtx.clearRect(0, 0, offWidth, offHeight);
  drawStyledTelopLines(stagingCtx, textSpec, styleConfig, box);

  const warpedCanvas = warpTextCanvas2D(stagingCanvas, styleConfig.warp, options);
  ctx.drawImage(warpedCanvas, 0, 0);
  return true;
}
