export const VBO_PACK_SCHEMA = "shitateya.vectorBooleanOffset.v1";
export const VBO_STORAGE_SCHEMA = "shitateya.vectorBooleanOffsetStorage.v1";
export const VBO_UNDO_LIMIT = 50;
export const VBO_MAX_LABEL_LEN = 80;
export const VBO_MAX_IMPORT_BYTES = 1_048_576; // 1 MiB UTF-8
export const VBO_MAX_JSON_NODES = 10_000;
export const VBO_MAX_JSON_DEPTH = 16;
export const VBO_MAX_STORAGE_BYTES = 4 * 1024 * 1024; // 4 MiB UTF-8
export const VBO_MAX_STORAGE_NODES = 100_000;
export const VBO_MAX_STORAGE_DEPTH = 16;
export const VBO_CSV_BOM = "\uFEFF";

export const VBO_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
]);

export type VectorBooleanOp = "union" | "subtract" | "intersect" | "exclude";
export type VectorFillRule = "nonzero" | "evenodd";
export type VectorShapeKind =
  "rounded_rect" | "ellipse" | "star" | "polygon" | "speech_tail" | "diamond";
export type VectorLineCap = "butt" | "round" | "square";
export type VectorLineJoin = "miter" | "round" | "bevel";
export type VectorBooleanPresetId =
  | "sns_badge_cutout"
  | "manga_speech_bubble"
  | "logo_exclude_mark"
  | "sticker_double_offset"
  | "icon_intersect_lens"
  | "stamp_dashed_frame";

export interface VectorShapeParams {
  readonly kind: VectorShapeKind;
  readonly cx: number; // 0..100
  readonly cy: number; // 0..100
  readonly width: number; // 4..96
  readonly height: number; // 4..96
  readonly rotationDeg: number; // -180..180
  readonly cornerRadiusPct: number; // 0..50
  readonly sides: number; // 3..12 (integer)
  readonly innerRadiusPct: number; // 20..85
}

export interface VectorBooleanOffsetConfig {
  readonly label: string;
  readonly op: VectorBooleanOp;
  readonly fillRule: VectorFillRule;
  readonly baseShape: VectorShapeParams;
  readonly opShape: VectorShapeParams;
  readonly offsetPx: number; // -24..24
  readonly strokeWidthPx: number; // 0..24
  readonly dashLengthPx: number; // 0..32
  readonly dashGapPx: number; // 0..32
  readonly dashOffsetPx: number; // -64..64
  readonly lineCap: VectorLineCap;
  readonly lineJoin: VectorLineJoin;
  readonly miterLimit: number; // 1..10
  readonly showSourceGuides: boolean;
  readonly fillColor: string;
  readonly strokeColor: string;
  readonly offsetStrokeColor: string;
  readonly backgroundColor: string;
  readonly presetId: VectorBooleanPresetId | null;
}

export interface VectorBooleanPresetDefinition {
  readonly id: VectorBooleanPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly config: VectorBooleanOffsetConfig;
}

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface VectorBooleanMetrics {
  readonly baseArea: number;
  readonly opArea: number;
  readonly intersectArea: number;
  readonly resultArea: number;
  readonly unionArea: number;
  readonly subtractArea: number;
  readonly excludeArea: number;
  readonly perimeter: number;
  readonly vertexCount: number;
  readonly contourCount: number;
  readonly holeCount: number;
  readonly offsetArea: number;
  readonly offsetContourCount: number;
}

export interface VectorBooleanEvalResult {
  readonly basePolygon: readonly Point2D[];
  readonly opPolygon: readonly Point2D[];
  readonly resultContours: readonly (readonly Point2D[])[];
  readonly offsetContours: readonly (readonly Point2D[])[];
  readonly resultPathD: string;
  readonly offsetPathD: string;
  readonly basePathD: string;
  readonly opPathD: string;
  readonly strokeDasharray: string | null;
  readonly metrics: VectorBooleanMetrics;
  readonly viewBox: { readonly width: number; readonly height: number };
}

export interface VectorBooleanPack {
  readonly schema: typeof VBO_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly config: VectorBooleanOffsetConfig;
}

export type ValidationResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

export interface JsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantined?: boolean;
}

export const VBO_SHAPE_NUMERIC_BOUNDS = {
  cx: { min: 0, max: 100, integer: false, label: "中心 X" },
  cy: { min: 0, max: 100, integer: false, label: "中心 Y" },
  width: { min: 4, max: 96, integer: false, label: "幅" },
  height: { min: 4, max: 96, integer: false, label: "高さ" },
  rotationDeg: { min: -180, max: 180, integer: false, label: "回転角" },
  cornerRadiusPct: { min: 0, max: 50, integer: false, label: "角丸率" },
  sides: { min: 3, max: 12, integer: true, label: "辺数" },
  innerRadiusPct: { min: 20, max: 85, integer: false, label: "内半径率" },
} as const;

export const VBO_STYLE_NUMERIC_BOUNDS = {
  offsetPx: { min: -24, max: 24, integer: false, label: "オフセット量" },
  strokeWidthPx: { min: 0, max: 24, integer: false, label: "線幅" },
  dashLengthPx: { min: 0, max: 32, integer: false, label: "破線長" },
  dashGapPx: { min: 0, max: 32, integer: false, label: "破線間隔" },
  dashOffsetPx: { min: -64, max: 64, integer: false, label: "破線オフセット" },
  miterLimit: { min: 1, max: 10, integer: false, label: "マイター上限" },
} as const;

export type VboShapeNumericField = keyof typeof VBO_SHAPE_NUMERIC_BOUNDS;
export type VboStyleNumericField = keyof typeof VBO_STYLE_NUMERIC_BOUNDS;

const VALID_OPS = new Set<string>(["union", "subtract", "intersect", "exclude"]);
const VALID_FILL_RULES = new Set<string>(["nonzero", "evenodd"]);
const VALID_SHAPE_KINDS = new Set<string>([
  "rounded_rect",
  "ellipse",
  "star",
  "polygon",
  "speech_tail",
  "diamond",
]);
const VALID_LINE_CAPS = new Set<string>(["butt", "round", "square"]);
const VALID_LINE_JOINS = new Set<string>(["miter", "round", "bevel"]);
const VALID_PRESET_IDS = new Set<string>([
  "sns_badge_cutout",
  "manga_speech_bubble",
  "logo_exclude_mark",
  "sticker_double_offset",
  "icon_intersect_lens",
  "stamp_dashed_frame",
]);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const textEncoder = new TextEncoder();

export const VBO_SHAPE_KIND_LABELS: Record<VectorShapeKind, string> = {
  rounded_rect: "角丸四角",
  ellipse: "楕円・円",
  star: "星形",
  polygon: "多角形",
  speech_tail: "吹き出し",
  diamond: "ひし形",
};

export const VBO_OP_LABELS: Record<VectorBooleanOp, string> = {
  union: "合体",
  subtract: "型抜き",
  intersect: "交差",
  exclude: "中マド",
};

export const VBO_LINE_CAP_LABELS: Record<VectorLineCap, string> = {
  butt: "平端",
  round: "丸端",
  square: "突出",
};

export const VBO_LINE_JOIN_LABELS: Record<VectorLineJoin, string> = {
  miter: "マイター",
  round: "ラウンド",
  bevel: "ベベル",
};

export function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

export function roundTo(v: number, digits = 2): number {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return normalizeZero(r);
}

export function clampFinite(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return normalizeZero(fallback);
  if (v < min) return normalizeZero(min);
  if (v > max) return normalizeZero(max);
  return normalizeZero(v);
}

export function isForbiddenVboKey(key: string): boolean {
  return VBO_FORBIDDEN_KEYS.has(key);
}

export function buildVboScopeKey(projectId?: string | null, layerName?: string | null): string {
  const normP =
    typeof projectId === "string" && projectId.trim().length > 0 ? projectId.trim() : "__default__";
  const normL =
    typeof layerName === "string" && layerName.trim().length > 0 ? layerName.trim() : "__default__";
  const safeP = isForbiddenVboKey(normP) ? "__default__" : normP;
  const safeL = isForbiddenVboKey(normL) ? "__default__" : normL;
  return JSON.stringify([safeP, safeL]);
}

export function normalizeVboScopeParts(
  projectId?: string | null,
  layerName?: string | null,
): { readonly projectId: string; readonly layerName: string; readonly scopeKey: string } {
  const normP =
    typeof projectId === "string" && projectId.trim().length > 0 ? projectId.trim() : "__default__";
  const normL =
    typeof layerName === "string" && layerName.trim().length > 0 ? layerName.trim() : "__default__";
  const safeP = isForbiddenVboKey(normP) ? "__default__" : normP;
  const safeL = isForbiddenVboKey(normL) ? "__default__" : normL;
  return {
    projectId: safeP,
    layerName: safeL,
    scopeKey: JSON.stringify([safeP, safeL]),
  };
}

export function cloneShape(s: VectorShapeParams): VectorShapeParams {
  return {
    kind: s.kind,
    cx: normalizeZero(s.cx),
    cy: normalizeZero(s.cy),
    width: normalizeZero(s.width),
    height: normalizeZero(s.height),
    rotationDeg: normalizeZero(s.rotationDeg),
    cornerRadiusPct: normalizeZero(s.cornerRadiusPct),
    sides: normalizeZero(s.sides),
    innerRadiusPct: normalizeZero(s.innerRadiusPct),
  };
}

export function cloneVboConfig(cfg: VectorBooleanOffsetConfig): VectorBooleanOffsetConfig {
  return {
    ...cfg,
    baseShape: cloneShape(cfg.baseShape),
    opShape: cloneShape(cfg.opShape),
    offsetPx: normalizeZero(cfg.offsetPx),
    strokeWidthPx: normalizeZero(cfg.strokeWidthPx),
    dashLengthPx: normalizeZero(cfg.dashLengthPx),
    dashGapPx: normalizeZero(cfg.dashGapPx),
    dashOffsetPx: normalizeZero(cfg.dashOffsetPx),
    miterLimit: normalizeZero(cfg.miterLimit),
  };
}

export function areShapesEqual(a: VectorShapeParams, b: VectorShapeParams): boolean {
  return (
    a.kind === b.kind &&
    a.cx === b.cx &&
    a.cy === b.cy &&
    a.width === b.width &&
    a.height === b.height &&
    a.rotationDeg === b.rotationDeg &&
    a.cornerRadiusPct === b.cornerRadiusPct &&
    a.sides === b.sides &&
    a.innerRadiusPct === b.innerRadiusPct
  );
}

export function areVboConfigsEqual(
  a: VectorBooleanOffsetConfig,
  b: VectorBooleanOffsetConfig,
): boolean {
  return (
    a.label === b.label &&
    a.op === b.op &&
    a.fillRule === b.fillRule &&
    areShapesEqual(a.baseShape, b.baseShape) &&
    areShapesEqual(a.opShape, b.opShape) &&
    a.offsetPx === b.offsetPx &&
    a.strokeWidthPx === b.strokeWidthPx &&
    a.dashLengthPx === b.dashLengthPx &&
    a.dashGapPx === b.dashGapPx &&
    a.dashOffsetPx === b.dashOffsetPx &&
    a.lineCap === b.lineCap &&
    a.lineJoin === b.lineJoin &&
    a.miterLimit === b.miterLimit &&
    a.showSourceGuides === b.showSourceGuides &&
    a.fillColor === b.fillColor &&
    a.strokeColor === b.strokeColor &&
    a.offsetStrokeColor === b.offsetStrokeColor &&
    a.backgroundColor === b.backgroundColor &&
    a.presetId === b.presetId
  );
}

export function createDefaultVboConfig(): VectorBooleanOffsetConfig {
  return {
    label: "SNSバッジ型抜き",
    op: "subtract",
    fillRule: "evenodd",
    baseShape: {
      kind: "rounded_rect",
      cx: 48,
      cy: 50,
      width: 60,
      height: 46,
      rotationDeg: 0,
      cornerRadiusPct: 24,
      sides: 6,
      innerRadiusPct: 50,
    },
    opShape: {
      kind: "ellipse",
      cx: 74,
      cy: 30,
      width: 28,
      height: 28,
      rotationDeg: 0,
      cornerRadiusPct: 0,
      sides: 6,
      innerRadiusPct: 50,
    },
    offsetPx: 0,
    strokeWidthPx: 2,
    dashLengthPx: 0,
    dashGapPx: 0,
    dashOffsetPx: 0,
    lineCap: "round",
    lineJoin: "round",
    miterLimit: 4,
    showSourceGuides: true,
    fillColor: "#4b8df8",
    strokeColor: "#e6e8ec",
    offsetStrokeColor: "#ebb65a",
    backgroundColor: "#141518",
    presetId: "sns_badge_cutout",
  };
}

export const VBO_PRESETS: readonly VectorBooleanPresetDefinition[] = [
  {
    id: "sns_badge_cutout",
    label: "SNSバッジ型抜き",
    shortLabel: "バッジ型抜き",
    description: "角丸プレートの右上を円形で切り欠いた通知バッジ",
    config: createDefaultVboConfig(),
  },
  {
    id: "manga_speech_bubble",
    label: "漫画吹き出し合体",
    shortLabel: "吹き出し合体",
    description: "楕円と吹き出ししっぽを滑らかに合体したセリフ枠",
    config: {
      label: "漫画吹き出し合体",
      op: "union",
      fillRule: "nonzero",
      baseShape: {
        kind: "ellipse",
        cx: 50,
        cy: 42,
        width: 68,
        height: 44,
        rotationDeg: 0,
        cornerRadiusPct: 0,
        sides: 6,
        innerRadiusPct: 50,
      },
      opShape: {
        kind: "speech_tail",
        cx: 40,
        cy: 64,
        width: 28,
        height: 30,
        rotationDeg: -8,
        cornerRadiusPct: 18,
        sides: 6,
        innerRadiusPct: 50,
      },
      offsetPx: 2,
      strokeWidthPx: 2.5,
      dashLengthPx: 0,
      dashGapPx: 0,
      dashOffsetPx: 0,
      lineCap: "round",
      lineJoin: "round",
      miterLimit: 4,
      showSourceGuides: true,
      fillColor: "#e6e8ec",
      strokeColor: "#25282e",
      offsetStrokeColor: "#4b8df8",
      backgroundColor: "#141518",
      presetId: "manga_speech_bubble",
    },
  },
  {
    id: "logo_exclude_mark",
    label: "ロゴ中マド",
    shortLabel: "ロゴ中マド",
    description: "重なり部分をくり抜いて表現する幾何ロゴマーク",
    config: {
      label: "ロゴ中マド",
      op: "exclude",
      fillRule: "evenodd",
      baseShape: {
        kind: "diamond",
        cx: 42,
        cy: 50,
        width: 52,
        height: 52,
        rotationDeg: 0,
        cornerRadiusPct: 8,
        sides: 4,
        innerRadiusPct: 50,
      },
      opShape: {
        kind: "diamond",
        cx: 58,
        cy: 50,
        width: 52,
        height: 52,
        rotationDeg: 0,
        cornerRadiusPct: 8,
        sides: 4,
        innerRadiusPct: 50,
      },
      offsetPx: 0,
      strokeWidthPx: 1.5,
      dashLengthPx: 0,
      dashGapPx: 0,
      dashOffsetPx: 0,
      lineCap: "butt",
      lineJoin: "miter",
      miterLimit: 4,
      showSourceGuides: true,
      fillColor: "#6ba5ff",
      strokeColor: "#e6e8ec",
      offsetStrokeColor: "#ebb65a",
      backgroundColor: "#141518",
      presetId: "logo_exclude_mark",
    },
  },
  {
    id: "sticker_double_offset",
    label: "二重枠ステッカー",
    shortLabel: "二重枠",
    description: "星形と円を合体し外側へ大きくオフセットした縁取り",
    config: {
      label: "二重枠ステッカー",
      op: "union",
      fillRule: "nonzero",
      baseShape: {
        kind: "star",
        cx: 50,
        cy: 50,
        width: 56,
        height: 56,
        rotationDeg: 0,
        cornerRadiusPct: 0,
        sides: 5,
        innerRadiusPct: 48,
      },
      opShape: {
        kind: "ellipse",
        cx: 50,
        cy: 50,
        width: 40,
        height: 40,
        rotationDeg: 0,
        cornerRadiusPct: 0,
        sides: 6,
        innerRadiusPct: 50,
      },
      offsetPx: 6,
      strokeWidthPx: 2,
      dashLengthPx: 0,
      dashGapPx: 0,
      dashOffsetPx: 0,
      lineCap: "round",
      lineJoin: "round",
      miterLimit: 3,
      showSourceGuides: true,
      fillColor: "#ebb65a",
      strokeColor: "#f3f5f8",
      offsetStrokeColor: "#4fd18b",
      backgroundColor: "#141518",
      presetId: "sticker_double_offset",
    },
  },
  {
    id: "icon_intersect_lens",
    label: "アイコン交差",
    shortLabel: "レンズ交差",
    description: "2つの円が重なったレンズ領域だけを残す抽出図形",
    config: {
      label: "アイコン交差",
      op: "intersect",
      fillRule: "nonzero",
      baseShape: {
        kind: "ellipse",
        cx: 38,
        cy: 50,
        width: 58,
        height: 58,
        rotationDeg: 0,
        cornerRadiusPct: 0,
        sides: 6,
        innerRadiusPct: 50,
      },
      opShape: {
        kind: "ellipse",
        cx: 62,
        cy: 50,
        width: 58,
        height: 58,
        rotationDeg: 0,
        cornerRadiusPct: 0,
        sides: 6,
        innerRadiusPct: 50,
      },
      offsetPx: 0,
      strokeWidthPx: 2,
      dashLengthPx: 0,
      dashGapPx: 0,
      dashOffsetPx: 0,
      lineCap: "round",
      lineJoin: "round",
      miterLimit: 4,
      showSourceGuides: true,
      fillColor: "#3fb97a",
      strokeColor: "#e6e8ec",
      offsetStrokeColor: "#6ba5ff",
      backgroundColor: "#141518",
      presetId: "icon_intersect_lens",
    },
  },
  {
    id: "stamp_dashed_frame",
    label: "破線スタンプ枠",
    shortLabel: "破線枠",
    description: "内側を型抜きした多角形フレームに破線仕上げを適用",
    config: {
      label: "破線スタンプ枠",
      op: "subtract",
      fillRule: "evenodd",
      baseShape: {
        kind: "polygon",
        cx: 50,
        cy: 50,
        width: 68,
        height: 68,
        rotationDeg: 0,
        cornerRadiusPct: 10,
        sides: 6,
        innerRadiusPct: 50,
      },
      opShape: {
        kind: "polygon",
        cx: 50,
        cy: 50,
        width: 44,
        height: 44,
        rotationDeg: 0,
        cornerRadiusPct: 10,
        sides: 6,
        innerRadiusPct: 50,
      },
      offsetPx: 2,
      strokeWidthPx: 2,
      dashLengthPx: 5,
      dashGapPx: 3,
      dashOffsetPx: 0,
      lineCap: "square",
      lineJoin: "bevel",
      miterLimit: 4,
      showSourceGuides: true,
      fillColor: "#d9a441",
      strokeColor: "#f3f5f8",
      offsetStrokeColor: "#f07171",
      backgroundColor: "#141518",
      presetId: "stamp_dashed_frame",
    },
  },
];

export function applyVboPreset(presetId: VectorBooleanPresetId): VectorBooleanOffsetConfig {
  const found = VBO_PRESETS.find((p) => p.id === presetId);
  return found ? cloneVboConfig(found.config) : createDefaultVboConfig();
}

export function resolveSafeHexColor(raw: string, fallback: string): string {
  const candidate = typeof raw === "string" ? raw.trim() : "";
  if (HEX_COLOR_RE.test(candidate)) return candidate.toLowerCase();
  return HEX_COLOR_RE.test(fallback) ? fallback.toLowerCase() : "#4b8df8";
}

export function resolveVboPalette(config: VectorBooleanOffsetConfig): {
  readonly fillHex: string;
  readonly strokeHex: string;
  readonly offsetStrokeHex: string;
  readonly bgHex: string;
} {
  return {
    fillHex: resolveSafeHexColor(config.fillColor, "#4b8df8"),
    strokeHex: resolveSafeHexColor(config.strokeColor, "#e6e8ec"),
    offsetStrokeHex: resolveSafeHexColor(config.offsetStrokeColor, "#ebb65a"),
    bgHex: resolveSafeHexColor(config.backgroundColor, "#141518"),
  };
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) return true;
      const next = text.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function hasDisallowedVboControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

export function validateStrictVboLabel(raw: unknown): ValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "ラベルは文字列で指定してください。" };
  }
  // Check BEFORE trim() so leading/trailing control chars or lone surrogates are rejected
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "ラベルに不正な文字コード（孤立サロゲート）が含まれています。" };
  }
  if (hasDisallowedVboControlChars(raw)) {
    return { ok: false, error: "ラベルに使用できない制御文字が含まれています。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length > VBO_MAX_LABEL_LEN) {
    return {
      ok: false,
      error: `ラベルは ${VBO_MAX_LABEL_LEN} 文字以内で入力してください（現在 ${trimmed.length} 文字）。`,
    };
  }
  return { ok: true, value: trimmed };
}

function validateNumericBound(
  rawValue: string | number,
  spec: {
    readonly min: number;
    readonly max: number;
    readonly integer: boolean;
    readonly label: string;
  },
): ValidationResult<number> {
  if (typeof rawValue === "string" && rawValue.trim() === "") {
    return { ok: false, error: `${spec.label}を入力してください。` };
  }
  const num = typeof rawValue === "number" ? rawValue : Number(rawValue);
  if (!Number.isFinite(num)) {
    return { ok: false, error: `${spec.label}は有限な数値で入力してください。` };
  }
  if (spec.integer && !Number.isInteger(num)) {
    return { ok: false, error: `${spec.label}は整数で入力してください。` };
  }
  if (num < spec.min || num > spec.max) {
    return {
      ok: false,
      error: `${spec.label}は ${spec.min}〜${spec.max} の範囲で入力してください。`,
    };
  }
  return { ok: true, value: spec.integer ? normalizeZero(num) : roundTo(num, 2) };
}

export function validateShapeNumericField(
  field: VboShapeNumericField,
  rawValue: string | number,
): ValidationResult<number> {
  return validateNumericBound(rawValue, VBO_SHAPE_NUMERIC_BOUNDS[field]);
}

export function validateStyleNumericField(
  field: VboStyleNumericField,
  rawValue: string | number,
): ValidationResult<number> {
  return validateNumericBound(rawValue, VBO_STYLE_NUMERIC_BOUNDS[field]);
}

function validateShapeParams(raw: unknown, label: string): ValidationResult<VectorShapeParams> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: `${label}の形式が不正です。` };
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (isForbiddenVboKey(key)) {
      return { ok: false, error: `${label}に禁止キーが含まれています。` };
    }
  }
  if (typeof obj.kind !== "string" || !VALID_SHAPE_KINDS.has(obj.kind)) {
    return { ok: false, error: `${label}の種別が不正です。` };
  }
  const cx = validateShapeNumericField("cx", obj.cx as number);
  if (!cx.ok) return cx;
  const cy = validateShapeNumericField("cy", obj.cy as number);
  if (!cy.ok) return cy;
  const width = validateShapeNumericField("width", obj.width as number);
  if (!width.ok) return width;
  const height = validateShapeNumericField("height", obj.height as number);
  if (!height.ok) return height;
  const rotationDeg = validateShapeNumericField("rotationDeg", obj.rotationDeg as number);
  if (!rotationDeg.ok) return rotationDeg;
  const cornerRadiusPct = validateShapeNumericField(
    "cornerRadiusPct",
    obj.cornerRadiusPct as number,
  );
  if (!cornerRadiusPct.ok) return cornerRadiusPct;
  const sides = validateShapeNumericField("sides", obj.sides as number);
  if (!sides.ok) return sides;
  const innerRadiusPct = validateShapeNumericField("innerRadiusPct", obj.innerRadiusPct as number);
  if (!innerRadiusPct.ok) return innerRadiusPct;

  return {
    ok: true,
    value: {
      kind: obj.kind as VectorShapeKind,
      cx: cx.value,
      cy: cy.value,
      width: width.value,
      height: height.value,
      rotationDeg: rotationDeg.value,
      cornerRadiusPct: cornerRadiusPct.value,
      sides: sides.value,
      innerRadiusPct: innerRadiusPct.value,
    },
  };
}

export function validateVboConfig(raw: unknown): ValidationResult<VectorBooleanOffsetConfig> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "ベクターパス設定の形式が不正です。" };
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (isForbiddenVboKey(key)) {
      return { ok: false, error: "不正なキーが含まれています。" };
    }
  }
  const labelRes = validateStrictVboLabel(obj.label);
  if (!labelRes.ok) return labelRes;
  if (typeof obj.op !== "string" || !VALID_OPS.has(obj.op)) {
    return { ok: false, error: "演算種別が不正です。" };
  }
  if (typeof obj.fillRule !== "string" || !VALID_FILL_RULES.has(obj.fillRule)) {
    return { ok: false, error: "塗りルールが不正です。" };
  }
  if (typeof obj.lineCap !== "string" || !VALID_LINE_CAPS.has(obj.lineCap)) {
    return { ok: false, error: "線端形状が不正です。" };
  }
  if (typeof obj.lineJoin !== "string" || !VALID_LINE_JOINS.has(obj.lineJoin)) {
    return { ok: false, error: "角結合が不正です。" };
  }
  if (typeof obj.showSourceGuides !== "boolean") {
    return { ok: false, error: "ガイド表示フラグが不正です。" };
  }

  const baseRes = validateShapeParams(obj.baseShape, "基準シェイプ");
  if (!baseRes.ok) return baseRes;
  const opRes = validateShapeParams(obj.opShape, "演算シェイプ");
  if (!opRes.ok) return opRes;

  const offsetPx = validateStyleNumericField("offsetPx", obj.offsetPx as number);
  if (!offsetPx.ok) return offsetPx;
  const strokeWidthPx = validateStyleNumericField("strokeWidthPx", obj.strokeWidthPx as number);
  if (!strokeWidthPx.ok) return strokeWidthPx;
  const dashLengthPx = validateStyleNumericField("dashLengthPx", obj.dashLengthPx as number);
  if (!dashLengthPx.ok) return dashLengthPx;
  const dashGapPx = validateStyleNumericField("dashGapPx", obj.dashGapPx as number);
  if (!dashGapPx.ok) return dashGapPx;
  const dashOffsetPx = validateStyleNumericField("dashOffsetPx", obj.dashOffsetPx as number);
  if (!dashOffsetPx.ok) return dashOffsetPx;
  const miterLimit = validateStyleNumericField("miterLimit", obj.miterLimit as number);
  if (!miterLimit.ok) return miterLimit;

  const checkHex = (v: unknown, name: string): ValidationResult<string> => {
    if (typeof v !== "string" || !HEX_COLOR_RE.test(v)) {
      return { ok: false, error: `${name}は #RRGGBB 形式で指定してください。` };
    }
    return { ok: true, value: v.toLowerCase() };
  };
  const fillColor = checkHex(obj.fillColor, "塗り色");
  if (!fillColor.ok) return fillColor;
  const strokeColor = checkHex(obj.strokeColor, "線色");
  if (!strokeColor.ok) return strokeColor;
  const offsetStrokeColor = checkHex(obj.offsetStrokeColor, "オフセット線色");
  if (!offsetStrokeColor.ok) return offsetStrokeColor;
  const backgroundColor = checkHex(obj.backgroundColor, "背景色");
  if (!backgroundColor.ok) return backgroundColor;

  let presetId: VectorBooleanPresetId | null = null;
  if (obj.presetId !== null && obj.presetId !== undefined) {
    if (typeof obj.presetId !== "string" || !VALID_PRESET_IDS.has(obj.presetId)) {
      return { ok: false, error: "見本識別子が不正です。" };
    }
    presetId = obj.presetId as VectorBooleanPresetId;
  }

  return {
    ok: true,
    value: {
      label: labelRes.value,
      op: obj.op as VectorBooleanOp,
      fillRule: obj.fillRule as VectorFillRule,
      baseShape: baseRes.value,
      opShape: opRes.value,
      offsetPx: offsetPx.value,
      strokeWidthPx: strokeWidthPx.value,
      dashLengthPx: dashLengthPx.value,
      dashGapPx: dashGapPx.value,
      dashOffsetPx: dashOffsetPx.value,
      lineCap: obj.lineCap as VectorLineCap,
      lineJoin: obj.lineJoin as VectorLineJoin,
      miterLimit: miterLimit.value,
      showSourceGuides: obj.showSourceGuides,
      fillColor: fillColor.value,
      strokeColor: strokeColor.value,
      offsetStrokeColor: offsetStrokeColor.value,
      backgroundColor: backgroundColor.value,
      presetId,
    },
  };
}

// ---------------------------------------------------------------------------
// Strict JSON Scanner
// - Rejects shortened escapes (\b,\f,\n,\r,\t) in object keys
// - Rejects decoded 0x00..0x1F, 0x7F..0x9F, 0xFEFF in strings & keys
// - Rejects lone surrogates, duplicate decoded keys, 6 forbidden keys,
//   __quarantined (incl. escaped), non-finite numbers (e.g. 1e309)
// - Allows ordinary string VALUES like "__proto__"
// ---------------------------------------------------------------------------

export function scanStrictVboJson(
  raw: string,
  limits: JsonScanLimits,
): ValidationResult<Record<string, unknown>> {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON データは文字列である必要があります。" };
  }
  const utf8Bytes = textEncoder.encode(raw).byteLength;
  if (utf8Bytes === 0) {
    return { ok: false, error: "JSON データが空です。" };
  }
  if (utf8Bytes > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes.toLocaleString("ja-JP")} B）を超えています。`,
    };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "JSON 内に孤立サロゲートが含まれています。" };
  }

  let i = 0;
  let nodes = 0;
  const len = raw.length;
  const fail = (msg: string): { ok: false; error: string } => ({ ok: false, error: msg });

  const skipWs = () => {
    while (i < len) {
      const c = raw.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i += 1;
      else break;
    }
  };

  const countNode = (): string | null => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      return `JSON 値ノード数が上限（${limits.maxNodes.toLocaleString("ja-JP")}）を超えています。`;
    }
    return null;
  };

  const parseHex4 = (): number | null => {
    if (i + 4 > len) return null;
    const slice = raw.slice(i, i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(slice)) return null;
    i += 4;
    return Number.parseInt(slice, 16);
  };

  const isDisallowedDecodedChar = (code: number): boolean =>
    code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0xfeff;

  const parseString = (isKey: boolean): ValidationResult<string> => {
    if (raw.charCodeAt(i) !== 0x22) return fail("JSON 文字列の開始引用符がありません。");
    i += 1;
    let out = "";
    while (i < len) {
      const c = raw.charCodeAt(i);
      if (c === 0x22) {
        i += 1;
        return { ok: true, value: out };
      }
      if (isDisallowedDecodedChar(c)) {
        return fail("JSON 文字列内に許可されていない制御文字が含まれています。");
      }
      if (c === 0x5c) {
        i += 1;
        if (i >= len) return fail("JSON 文字列のエスケープが途中で終了しています。");
        const esc = raw.charCodeAt(i);
        i += 1;
        if (esc === 0x22) out += '"';
        else if (esc === 0x5c) out += "\\";
        else if (esc === 0x2f) out += "/";
        else if (esc === 0x62 || esc === 0x66 || esc === 0x6e || esc === 0x72 || esc === 0x74) {
          if (isKey) {
            return fail("JSON オブジェクトのキーに短縮制御エスケープは使用できません。");
          }
          if (esc === 0x62) out += "\b";
          else if (esc === 0x66) out += "\f";
          else if (esc === 0x6e) out += "\n";
          else if (esc === 0x72) out += "\r";
          else out += "\t";
        } else if (esc === 0x75) {
          const code = parseHex4();
          if (code === null) return fail("JSON の \\u エスケープが不正です。");
          if (isDisallowedDecodedChar(code)) {
            return fail("JSON 内に許可されていない制御文字エスケープが含まれています。");
          }
          if (code >= 0xd800 && code <= 0xdbff) {
            if (raw.charCodeAt(i) !== 0x5c || raw.charCodeAt(i + 1) !== 0x75) {
              return fail("JSON 内に孤立サロゲートエスケープが含まれています。");
            }
            i += 2;
            const low = parseHex4();
            if (low === null || low < 0xdc00 || low > 0xdfff) {
              return fail("JSON 内に不正なサロゲートペアが含まれています。");
            }
            out += String.fromCharCode(code, low);
          } else if (code >= 0xdc00 && code <= 0xdfff) {
            return fail("JSON 内に孤立下位サロゲートが含まれています。");
          } else {
            out += String.fromCharCode(code);
          }
        } else {
          return fail("JSON 文字列に不正なエスケープシーケンスがあります。");
        }
      } else {
        out += raw[i];
        i += 1;
      }
    }
    return fail("JSON 文字列が閉じられていません。");
  };

  const parseNumber = (): string | null => {
    const start = i;
    if (raw.charCodeAt(i) === 0x2d) i += 1;
    if (i >= len) return "JSON 数値が不正です。";
    const first = raw.charCodeAt(i);
    if (first === 0x30) {
      i += 1;
    } else if (first >= 0x31 && first <= 0x39) {
      i += 1;
      while (i < len && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
    } else {
      return "JSON 数値が不正です。";
    }
    if (i < len && raw.charCodeAt(i) === 0x2e) {
      i += 1;
      const fracStart = i;
      while (i < len && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
      if (i === fracStart) return "JSON 小数部が不正です。";
    }
    if (i < len && (raw.charCodeAt(i) === 0x65 || raw.charCodeAt(i) === 0x45)) {
      i += 1;
      if (i < len && (raw.charCodeAt(i) === 0x2b || raw.charCodeAt(i) === 0x2d)) i += 1;
      const expStart = i;
      while (i < len && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
      if (i === expStart) return "JSON 指数部が不正です。";
    }
    const token = raw.slice(start, i);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return "JSON 内に非有限数（Infinity / NaN / オーバーフロー）があります。";
    }
    return null;
  };

  const scanValue = (depth: number): string | null => {
    skipWs();
    if (i >= len) return "JSON 値が途中で終了しています。";
    const nodeErr = countNode();
    if (nodeErr) return nodeErr;

    const c = raw.charCodeAt(i);
    if (c === 0x7b) {
      if (depth + 1 > limits.maxDepth) {
        return `JSON の入れ子深さが上限（${limits.maxDepth}）を超えています。`;
      }
      i += 1;
      skipWs();
      if (i < len && raw.charCodeAt(i) === 0x7d) {
        i += 1;
        return null;
      }
      const seenKeys: Record<string, true> = Object.create(null);
      while (i < len) {
        skipWs();
        if (i >= len || raw.charCodeAt(i) !== 0x22) {
          return "JSON オブジェクトのキーが不正です。";
        }
        const keyRes = parseString(true);
        if (!keyRes.ok) return keyRes.error;
        const decodedKey = keyRes.value;
        if (isForbiddenVboKey(decodedKey)) {
          return `JSON に禁止キー（${decodedKey}）が含まれています。`;
        }
        if (limits.rejectQuarantined && decodedKey === "__quarantined") {
          return "JSON に内部隔離マーカー（__quarantined）を含めることはできません。";
        }
        if (Object.hasOwn(seenKeys, decodedKey)) {
          return `JSON オブジェクト内に重複キー（${decodedKey}）があります。`;
        }
        seenKeys[decodedKey] = true;
        skipWs();
        if (i >= len || raw.charCodeAt(i) !== 0x3a) return "JSON オブジェクトに ':' がありません。";
        i += 1;
        const valErr = scanValue(depth + 1);
        if (valErr) return valErr;
        skipWs();
        if (i >= len) return "JSON オブジェクトが閉じられていません。";
        const sep = raw.charCodeAt(i);
        if (sep === 0x7d) {
          i += 1;
          return null;
        }
        if (sep !== 0x2c) return "JSON オブジェクトの区切り文字が不正です。";
        i += 1;
      }
      return "JSON オブジェクトが閉じられていません。";
    }
    if (c === 0x5b) {
      if (depth + 1 > limits.maxDepth) {
        return `JSON の入れ子深さが上限（${limits.maxDepth}）を超えています。`;
      }
      i += 1;
      skipWs();
      if (i < len && raw.charCodeAt(i) === 0x5d) {
        i += 1;
        return null;
      }
      while (i < len) {
        const valErr = scanValue(depth + 1);
        if (valErr) return valErr;
        skipWs();
        if (i >= len) return "JSON 配列が閉じられていません。";
        const sep = raw.charCodeAt(i);
        if (sep === 0x5d) {
          i += 1;
          return null;
        }
        if (sep !== 0x2c) return "JSON 配列の区切り文字が不正です。";
        i += 1;
        skipWs();
        if (i < len && raw.charCodeAt(i) === 0x5d) {
          return "JSON 配列に末尾カンマがあります。";
        }
      }
      return "JSON 配列が閉じられていません。";
    }
    if (c === 0x22) {
      const sRes = parseString(false);
      return sRes.ok ? null : sRes.error;
    }
    if (c === 0x2d || (c >= 0x30 && c <= 0x39)) {
      return parseNumber();
    }
    if (raw.startsWith("true", i)) {
      i += 4;
      return null;
    }
    if (raw.startsWith("false", i)) {
      i += 5;
      return null;
    }
    if (raw.startsWith("null", i)) {
      i += 4;
      return null;
    }
    return "JSON に不正なトークンが含まれています。";
  };

  skipWs();
  if (i >= len || raw.charCodeAt(i) !== 0x7b) {
    return fail("JSON のルートはオブジェクトである必要があります。");
  }
  const rootErr = scanValue(0);
  if (rootErr) return fail(rootErr);
  skipWs();
  if (i !== len) return fail("JSON データの末尾に余分な文字があります。");

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fail("JSON のルートはオブジェクトである必要があります。");
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return fail("JSON の解析に失敗しました。");
  }
}

// ---------------------------------------------------------------------------
// 2D Geometry & Exact Planar Arrangement Boolean Engine
// ---------------------------------------------------------------------------

const SNAP_EPS = 1e-6;
const PARALLEL_EPS = 1e-10;
const FACE_AREA_EPS = 1e-5;

function dist2(a: Point2D, b: Point2D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function polygonSignedArea(pts: readonly Point2D[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return normalizeZero(sum * 0.5);
}

export function polygonPerimeter(pts: readonly Point2D[]): number {
  const n = pts.length;
  if (n < 2) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return normalizeZero(sum);
}

function ensureCCW(pts: readonly Point2D[]): Point2D[] {
  const clean = cleanPolygonVertices(pts);
  if (clean.length < 3) return clean;
  return polygonSignedArea(clean) < 0 ? clean.reverse() : clean;
}

function cleanPolygonVertices(pts: readonly Point2D[]): Point2D[] {
  const dedup: Point2D[] = [];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (dedup.length === 0 || dist2(dedup[dedup.length - 1], p) > SNAP_EPS * SNAP_EPS) {
      dedup.push({ x: normalizeZero(p.x), y: normalizeZero(p.y) });
    }
  }
  while (dedup.length >= 2 && dist2(dedup[0], dedup[dedup.length - 1]) <= SNAP_EPS * SNAP_EPS) {
    dedup.pop();
  }
  // Remove collinear intermediate points
  let changed = true;
  let curr = dedup;
  while (changed && curr.length >= 3) {
    changed = false;
    const next: Point2D[] = [];
    for (let i = 0; i < curr.length; i += 1) {
      const prev = curr[(i - 1 + curr.length) % curr.length];
      const p = curr[i];
      const nxt = curr[(i + 1) % curr.length];
      const ux = p.x - prev.x;
      const uy = p.y - prev.y;
      const vx = nxt.x - p.x;
      const vy = nxt.y - p.y;
      const lenU = Math.hypot(ux, uy);
      const lenV = Math.hypot(vx, vy);
      if (lenU <= SNAP_EPS || lenV <= SNAP_EPS) {
        changed = true;
        continue;
      }
      const cross = Math.abs(ux * vy - uy * vx) / (lenU * lenV);
      const dot = (ux * vx + uy * vy) / (lenU * lenV);
      if (cross < 1e-6 && dot > 0) {
        changed = true;
        continue;
      }
      next.push(p);
    }
    curr = next;
  }
  return curr;
}

function roundPolygonCorners(pts: readonly Point2D[], radiusPct: number): Point2D[] {
  const rPct = clampFinite(radiusPct, 0, 50, 0);
  if (rPct <= 0.1 || pts.length < 3) return [...pts];
  const out: Point2D[] = [];
  const n = pts.length;
  const arcSteps = 5;
  for (let i = 0; i < n; i += 1) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 <= SNAP_EPS || l2 <= SNAP_EPS) {
      out.push(curr);
      continue;
    }
    const maxDist = Math.min(l1, l2) * (rPct / 100);
    const u1x = v1x / l1;
    const u1y = v1y / l1;
    const u2x = v2x / l2;
    const u2y = v2y / l2;
    const pStart = { x: curr.x + u1x * maxDist, y: curr.y + u1y * maxDist };
    const pEnd = { x: curr.x + u2x * maxDist, y: curr.y + u2y * maxDist };
    for (let s = 0; s <= arcSteps; s += 1) {
      const t = s / arcSteps;
      const omt = 1 - t;
      out.push({
        x: omt * omt * pStart.x + 2 * omt * t * curr.x + t * t * pEnd.x,
        y: omt * omt * pStart.y + 2 * omt * t * curr.y + t * t * pEnd.y,
      });
    }
  }
  return out;
}

export function buildShapePolygon(rawShape: VectorShapeParams): Point2D[] {
  const cx = clampFinite(rawShape.cx, 0, 100, 50);
  const cy = clampFinite(rawShape.cy, 0, 100, 50);
  const w = clampFinite(rawShape.width, 4, 96, 40);
  const h = clampFinite(rawShape.height, 4, 96, 40);
  const rot = (clampFinite(rawShape.rotationDeg, -180, 180, 0) * Math.PI) / 180;
  const cornerPct = clampFinite(rawShape.cornerRadiusPct, 0, 50, 0);
  const sides = Math.round(clampFinite(rawShape.sides, 3, 12, 6));
  const innerPct = clampFinite(rawShape.innerRadiusPct, 20, 85, 50) / 100;

  const hw = w * 0.5;
  const hh = h * 0.5;
  let localPts: Point2D[] = [];

  if (rawShape.kind === "rounded_rect") {
    const baseRect: Point2D[] = [
      { x: -hw, y: -hh },
      { x: hw, y: -hh },
      { x: hw, y: hh },
      { x: -hw, y: hh },
    ];
    localPts = cornerPct > 0.1 ? roundPolygonCorners(baseRect, cornerPct) : baseRect;
  } else if (rawShape.kind === "diamond") {
    const baseDiamond: Point2D[] = [
      { x: 0, y: -hh },
      { x: hw, y: 0 },
      { x: 0, y: hh },
      { x: -hw, y: 0 },
    ];
    localPts = cornerPct > 0.1 ? roundPolygonCorners(baseDiamond, cornerPct) : baseDiamond;
  } else if (rawShape.kind === "ellipse") {
    const segs = 36;
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      localPts.push({ x: Math.cos(a) * hw, y: Math.sin(a) * hh });
    }
  } else if (rawShape.kind === "polygon") {
    const rawPoly: Point2D[] = [];
    for (let i = 0; i < sides; i += 1) {
      const a = (i / sides) * Math.PI * 2 - Math.PI * 0.5;
      rawPoly.push({ x: Math.cos(a) * hw, y: Math.sin(a) * hh });
    }
    localPts = cornerPct > 0.1 ? roundPolygonCorners(rawPoly, cornerPct) : rawPoly;
  } else if (rawShape.kind === "star") {
    const count = sides * 2;
    for (let i = 0; i < count; i += 1) {
      const a = (i / count) * Math.PI * 2 - Math.PI * 0.5;
      const rScale = i % 2 === 0 ? 1 : innerPct;
      localPts.push({ x: Math.cos(a) * hw * rScale, y: Math.sin(a) * hh * rScale });
    }
  } else if (rawShape.kind === "speech_tail") {
    // Upper rounded base overlapping bubble + downward triangular comic tail
    localPts = [
      { x: -hw * 0.65, y: -hh },
      { x: hw * 0.85, y: -hh },
      { x: hw * 0.25, y: hh * 0.18 },
      { x: -hw * 0.72, y: hh },
      { x: -hw * 0.48, y: -hh * 0.05 },
    ];
    if (cornerPct > 0.1) {
      localPts = roundPolygonCorners(localPts, Math.min(25, cornerPct));
    }
  }

  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const world = localPts.map((p) => ({
    x: normalizeZero(cx + p.x * cosR - p.y * sinR),
    y: normalizeZero(cy + p.x * sinR + p.y * cosR),
  }));
  return ensureCCW(world);
}

/** Winding number or ray-casting even-odd membership test. */
export function isPointInPolygon(
  pt: Point2D,
  poly: readonly Point2D[],
  fillRule: VectorFillRule,
): boolean {
  const n = poly.length;
  if (n < 3) return false;
  if (fillRule === "evenodd") {
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
      const xi = poly[i].x;
      const yi = poly[i].y;
      const xj = poly[j].x;
      const yj = poly[j].y;
      const intersects =
        yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
      if (intersects) inside = !inside;
    }
    return inside;
  }
  let winding = 0;
  for (let i = 0; i < n; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if (a.y <= pt.y) {
      if (b.y > pt.y && (b.x - a.x) * (pt.y - a.y) - (pt.x - a.x) * (b.y - a.y) > 0) {
        winding += 1;
      }
    } else if (b.y <= pt.y && (b.x - a.x) * (pt.y - a.y) - (pt.x - a.x) * (b.y - a.y) < 0) {
      winding -= 1;
    }
  }
  return winding !== 0;
}

function isPointInContours(
  pt: Point2D,
  contours: readonly (readonly Point2D[])[],
  fillRule: VectorFillRule,
): boolean {
  if (fillRule === "evenodd") {
    let parity = false;
    for (const c of contours) {
      if (isPointInPolygon(pt, c, "evenodd")) parity = !parity;
    }
    return parity;
  }
  let winding = 0;
  for (const c of contours) {
    const n = c.length;
    for (let i = 0; i < n; i += 1) {
      const a = c[i];
      const b = c[(i + 1) % n];
      if (a.y <= pt.y) {
        if (b.y > pt.y && (b.x - a.x) * (pt.y - a.y) - (pt.x - a.x) * (b.y - a.y) > 0) {
          winding += 1;
        }
      } else if (b.y <= pt.y && (b.x - a.x) * (pt.y - a.y) - (pt.x - a.x) * (b.y - a.y) < 0) {
        winding -= 1;
      }
    }
  }
  return winding !== 0;
}

function distToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 <= 1e-18) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

function findInteriorPointOfFace(
  outerLoop: readonly Point2D[],
  holes: readonly (readonly Point2D[])[],
): Point2D {
  const n = outerLoop.length;
  // Build candidate points along edges nudged slightly inward along the CCW left normal
  const allLoops = [outerLoop, ...holes];
  let bestPt: Point2D | null = null;
  let bestClearance = -1;

  for (let i = 0; i < n; i += 1) {
    const a = outerLoop[i];
    const b = outerLoop[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len <= SNAP_EPS) continue;
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    // Left normal for CCW loop points into the face
    const nx = -dy / len;
    const ny = dx / len;
    // Find nearest distance from midpoint to any OTHER segment
    let minOther = len;
    for (let li = 0; li < allLoops.length; li += 1) {
      const loop = allLoops[li];
      for (let j = 0; j < loop.length; j += 1) {
        if (li === 0 && j === i) continue;
        const p1 = loop[j];
        const p2 = loop[(j + 1) % loop.length];
        // Skip segments sharing endpoints unless they create a narrow pinch
        const d = distToSegment({ x: mx, y: my }, p1, p2);
        if (d > SNAP_EPS * 2 && d < minOther) {
          minOther = d;
        }
      }
    }
    const step = Math.min(minOther * 0.35, Math.max(len * 0.25, 1e-4));
    for (const frac of [0.5, 0.2, 0.05, 0.01]) {
      const s = step * frac;
      const cand = { x: mx + nx * s, y: my + ny * s };
      if (!isPointInPolygon(cand, outerLoop, "evenodd")) continue;
      let inHole = false;
      for (const h of holes) {
        if (isPointInPolygon(cand, h, "evenodd")) {
          inHole = true;
          break;
        }
      }
      if (inHole) continue;
      if (s > bestClearance) {
        bestClearance = s;
        bestPt = cand;
      }
      break;
    }
  }

  if (bestPt) return bestPt;
  // Fallback centroid
  let sx = 0;
  let sy = 0;
  for (const p of outerLoop) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / Math.max(1, n), y: sy / Math.max(1, n) };
}

interface RawSegment {
  a: Point2D;
  b: Point2D;
  splits: number[];
}

function addSegmentSplit(seg: RawSegment, t: number): void {
  if (t > 1e-7 && t < 1 - 1e-7) {
    seg.splits.push(t);
  }
}

function intersectSegmentsIntoSplits(s1: RawSegment, s2: RawSegment): void {
  const dx1 = s1.b.x - s1.a.x;
  const dy1 = s1.b.y - s1.a.y;
  const dx2 = s2.b.x - s2.a.x;
  const dy2 = s2.b.y - s2.a.y;
  const denom = dx1 * dy2 - dy1 * dx2;
  const len1 = Math.hypot(dx1, dy1);
  const len2 = Math.hypot(dx2, dy2);
  if (len1 <= SNAP_EPS || len2 <= SNAP_EPS) return;

  if (Math.abs(denom) <= PARALLEL_EPS * len1 * len2) {
    // Check collinearity & project endpoints onto each other
    const cross = (s2.a.x - s1.a.x) * dy1 - (s2.a.y - s1.a.y) * dx1;
    if (Math.abs(cross) <= SNAP_EPS * len1) {
      const l1sq = len1 * len1;
      const l2sq = len2 * len2;
      addSegmentSplit(s1, ((s2.a.x - s1.a.x) * dx1 + (s2.a.y - s1.a.y) * dy1) / l1sq);
      addSegmentSplit(s1, ((s2.b.x - s1.a.x) * dx1 + (s2.b.y - s1.a.y) * dy1) / l1sq);
      addSegmentSplit(s2, ((s1.a.x - s2.a.x) * dx2 + (s1.a.y - s2.a.y) * dy2) / l2sq);
      addSegmentSplit(s2, ((s1.b.x - s2.a.x) * dx2 + (s1.b.y - s2.a.y) * dy2) / l2sq);
    }
    return;
  }

  const rx = s2.a.x - s1.a.x;
  const ry = s2.a.y - s1.a.y;
  const t = (rx * dy2 - ry * dx2) / denom;
  const u = (rx * dy1 - ry * dx1) / denom;
  if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
    addSegmentSplit(s1, t);
    addSegmentSplit(s2, u);
  }
}

interface ArrangementFace {
  id: number;
  outerLoop: Point2D[];
  outerArea: number;
  holes: Point2D[][];
  netArea: number;
  inA: boolean;
  inB: boolean;
  selected: boolean;
}

interface HalfEdge {
  id: number;
  from: number;
  to: number;
  twin: number;
  next: number;
  face: number; // -1 for exterior unbounded
  angle: number;
}

function buildPlanarBoolean(
  polyA: readonly Point2D[],
  polyB: readonly Point2D[],
  op: VectorBooleanOp,
  fillRule: VectorFillRule,
): {
  contours: Point2D[][];
  areaA: number;
  areaB: number;
  intersectArea: number;
  unionArea: number;
  subtractArea: number;
  excludeArea: number;
  resultArea: number;
  holeCount: number;
} {
  const segs: RawSegment[] = [];
  for (let i = 0; i < polyA.length; i += 1) {
    segs.push({ a: polyA[i], b: polyA[(i + 1) % polyA.length], splits: [0, 1] });
  }
  for (let i = 0; i < polyB.length; i += 1) {
    segs.push({ a: polyB[i], b: polyB[(i + 1) % polyB.length], splits: [0, 1] });
  }

  for (let i = 0; i < segs.length; i += 1) {
    for (let j = i + 1; j < segs.length; j += 1) {
      intersectSegmentsIntoSplits(segs[i], segs[j]);
    }
  }

  const verts: Point2D[] = [];
  const getVertId = (p: Point2D): number => {
    for (let k = 0; k < verts.length; k += 1) {
      if (dist2(verts[k], p) <= SNAP_EPS * SNAP_EPS) return k;
    }
    verts.push({ x: normalizeZero(p.x), y: normalizeZero(p.y) });
    return verts.length - 1;
  };

  const edgeSet = new Set<string>();
  const undirectedEdges: [number, number][] = [];
  for (const s of segs) {
    s.splits.sort((a, b) => a - b);
    for (let i = 0; i < s.splits.length - 1; i += 1) {
      const t0 = s.splits[i];
      const t1 = s.splits[i + 1];
      if (t1 - t0 <= 1e-7) continue;
      const p0 = { x: s.a.x + (s.b.x - s.a.x) * t0, y: s.a.y + (s.b.y - s.a.y) * t0 };
      const p1 = { x: s.a.x + (s.b.x - s.a.x) * t1, y: s.a.y + (s.b.y - s.a.y) * t1 };
      const u = getVertId(p0);
      const v = getVertId(p1);
      if (u === v) continue;
      const a = Math.min(u, v);
      const b = Math.max(u, v);
      const key = `${a}:${b}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        undirectedEdges.push([a, b]);
      }
    }
  }

  const halfEdges: HalfEdge[] = [];
  const outgoing: number[][] = Array.from({ length: verts.length }, () => []);
  for (const [u, v] of undirectedEdges) {
    const h1 = halfEdges.length;
    const h2 = h1 + 1;
    halfEdges.push({
      id: h1,
      from: u,
      to: v,
      twin: h2,
      next: -1,
      face: -1,
      angle: Math.atan2(verts[v].y - verts[u].y, verts[v].x - verts[u].x),
    });
    halfEdges.push({
      id: h2,
      from: v,
      to: u,
      twin: h1,
      next: -1,
      face: -1,
      angle: Math.atan2(verts[u].y - verts[v].y, verts[u].x - verts[v].x),
    });
    outgoing[u].push(h1);
    outgoing[v].push(h2);
  }

  // Sort outgoing half-edges CCW at each vertex
  for (let v = 0; v < verts.length; v += 1) {
    outgoing[v].sort((a, b) => halfEdges[a].angle - halfEdges[b].angle);
  }

  // Wire `next` so each face sits to the LEFT of its CCW boundary half-edges
  for (const h of halfEdges) {
    const outs = outgoing[h.to];
    const twinIdx = outs.indexOf(h.twin);
    const prevIdx = (twinIdx - 1 + outs.length) % outs.length;
    h.next = outs[prevIdx];
  }

  // Trace all cycles
  const visited = new Uint8Array(halfEdges.length);
  const posCycles: { heIds: number[]; pts: Point2D[]; area: number }[] = [];
  const negCycles: { heIds: number[]; pts: Point2D[]; area: number }[] = [];

  for (let i = 0; i < halfEdges.length; i += 1) {
    if (visited[i]) continue;
    const heIds: number[] = [];
    const pts: Point2D[] = [];
    let cur = i;
    let guard = 0;
    while (!visited[cur] && guard <= halfEdges.length + 2) {
      visited[cur] = 1;
      heIds.push(cur);
      pts.push(verts[halfEdges[cur].from]);
      cur = halfEdges[cur].next;
      guard += 1;
    }
    const area = polygonSignedArea(pts);
    if (area > FACE_AREA_EPS) {
      posCycles.push({ heIds, pts, area });
    } else if (area < -FACE_AREA_EPS) {
      negCycles.push({ heIds, pts, area });
    }
  }

  // Create positive faces
  const faces: ArrangementFace[] = posCycles.map((c, idx) => {
    for (const heId of c.heIds) halfEdges[heId].face = idx;
    return {
      id: idx,
      outerLoop: c.pts,
      outerArea: c.area,
      holes: [],
      netArea: c.area,
      inA: false,
      inB: false,
      selected: false,
    };
  });

  // Attach negative outer cycles (from inner disconnected components like B strictly inside A)
  // to the smallest positive face containing them
  for (const nc of negCycles) {
    const samplePt = nc.pts[0];
    let parentFaceId = -1;
    let bestArea = Number.POSITIVE_INFINITY;
    for (const f of faces) {
      if (f.outerArea <= Math.abs(nc.area) + FACE_AREA_EPS) continue;
      if (f.outerArea < bestArea && isPointInPolygon(samplePt, f.outerLoop, "evenodd")) {
        bestArea = f.outerArea;
        parentFaceId = f.id;
      }
    }
    if (parentFaceId >= 0) {
      faces[parentFaceId].holes.push(nc.pts);
      faces[parentFaceId].netArea += nc.area; // nc.area is negative
      for (const heId of nc.heIds) halfEdges[heId].face = parentFaceId;
    } else {
      for (const heId of nc.heIds) halfEdges[heId].face = -1;
    }
  }

  // Evaluate membership for every atomic face
  let areaA = 0;
  let areaB = 0;
  let intersectArea = 0;
  let unionArea = 0;
  let subtractArea = 0;
  let excludeArea = 0;

  for (const f of faces) {
    if (f.netArea <= FACE_AREA_EPS) continue;
    const pt = findInteriorPointOfFace(f.outerLoop, f.holes);
    f.inA = isPointInPolygon(pt, polyA, fillRule);
    f.inB = isPointInPolygon(pt, polyB, fillRule);

    if (f.inA) areaA += f.netArea;
    if (f.inB) areaB += f.netArea;
    if (f.inA && f.inB) intersectArea += f.netArea;
    if (f.inA || f.inB) unionArea += f.netArea;
    if (f.inA && !f.inB) subtractArea += f.netArea;
    if (f.inA !== f.inB) excludeArea += f.netArea;

    if (op === "union") f.selected = f.inA || f.inB;
    else if (op === "subtract") f.selected = f.inA && !f.inB;
    else if (op === "intersect") f.selected = f.inA && f.inB;
    else f.selected = f.inA !== f.inB;
  }

  const isSelected = (faceId: number): boolean => (faceId >= 0 ? faces[faceId].selected : false);

  // Extract boundary directed half-edges (selected interior on LEFT, unselected on RIGHT)
  const boundaryOutgoing = new Map<number, number[]>();
  const boundaryEdges: number[] = [];
  for (const h of halfEdges) {
    if (isSelected(h.face) && !isSelected(halfEdges[h.twin].face)) {
      boundaryEdges.push(h.id);
      const list = boundaryOutgoing.get(h.from) ?? [];
      list.push(h.id);
      boundaryOutgoing.set(h.from, list);
    }
  }

  // Sort boundary outgoing edges CCW for deterministic tight turns
  for (const list of boundaryOutgoing.values()) {
    list.sort((a, b) => halfEdges[a].angle - halfEdges[b].angle);
  }

  const usedB = new Set<number>();
  const contours: Point2D[][] = [];
  for (const startId of boundaryEdges) {
    if (usedB.has(startId)) continue;
    const rawPts: Point2D[] = [];
    let curId = startId;
    let guard = 0;
    while (!usedB.has(curId) && guard <= boundaryEdges.length + 2) {
      usedB.add(curId);
      const h = halfEdges[curId];
      rawPts.push(verts[h.from]);
      const outs = boundaryOutgoing.get(h.to) ?? [];
      const unused = outs.filter((eid) => !usedB.has(eid));
      if (unused.length === 0) break;
      if (unused.length === 1) {
        curId = unused[0];
      } else {
        // Choose the outgoing edge turning most tightly LEFT relative to incoming direction
        const backAngle = halfEdges[h.twin].angle;
        let best = unused[0];
        let bestDelta = Number.POSITIVE_INFINITY;
        for (const eid of unused) {
          let delta = backAngle - halfEdges[eid].angle;
          while (delta <= 0) delta += Math.PI * 2;
          if (delta < bestDelta) {
            bestDelta = delta;
            best = eid;
          }
        }
        curId = best;
      }
      guard += 1;
    }
    const simplified = cleanPolygonVertices(rawPts);
    if (simplified.length >= 3 && Math.abs(polygonSignedArea(simplified)) > FACE_AREA_EPS) {
      contours.push(simplified);
    }
  }

  let holeCount = 0;
  for (const c of contours) {
    if (polygonSignedArea(c) < 0) holeCount += 1;
  }

  const resultArea =
    op === "union"
      ? unionArea
      : op === "subtract"
        ? subtractArea
        : op === "intersect"
          ? intersectArea
          : excludeArea;

  return {
    contours,
    areaA: Math.max(0, areaA),
    areaB: Math.max(0, areaB),
    intersectArea: Math.max(0, intersectArea),
    unionArea: Math.max(0, unionArea),
    subtractArea: Math.max(0, subtractArea),
    excludeArea: Math.max(0, excludeArea),
    resultArea: Math.max(0, resultArea),
    holeCount,
  };
}

function hasContourSelfIntersection(pts: readonly Point2D[]): boolean {
  const n = pts.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i += 1) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    const dx1 = a2.x - a1.x;
    const dy1 = a2.y - a1.y;
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      const dx2 = b2.x - b1.x;
      const dy2 = b2.y - b1.y;
      const denom = dx1 * dy2 - dy1 * dx2;
      if (Math.abs(denom) <= PARALLEL_EPS) continue;
      const rx = b1.x - a1.x;
      const ry = b1.y - a1.y;
      const t = (rx * dy2 - ry * dx2) / denom;
      const u = (rx * dy1 - ry * dx1) / denom;
      if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) {
        return true;
      }
    }
  }
  return false;
}

/** Miter-limited normal offset for a closed contour (right normal expands CCW outer & shrinks CW hole when d > 0). */
function offsetSingleContour(
  contour: readonly Point2D[],
  offsetDist: number,
  miterLimit: number,
): Point2D[] {
  const n = contour.length;
  if (n < 3 || Math.abs(offsetDist) < 1e-6) return contour.map((p) => ({ x: p.x, y: p.y }));
  const origArea = polygonSignedArea(contour);
  const origSign = Math.sign(origArea);
  if (origSign === 0) return [];

  const isShrinking = (origSign > 0 && offsetDist < 0) || (origSign < 0 && offsetDist > 0);
  if (isShrinking) {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const p of contour) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const minSpan = Math.min(maxX - minX, maxY - minY);
    if (minSpan <= 2 * Math.abs(offsetDist) + SNAP_EPS) {
      return [];
    }
  }

  const normals: Point2D[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = contour[i];
    const b = contour[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len <= SNAP_EPS) {
      normals.push({ x: 0, y: 0 });
    } else {
      // Right normal: expands CCW outer contours outward & shrinks CW holes inward when offsetDist > 0
      normals.push({ x: dy / len, y: -dx / len });
    }
  }

  const maxMiterLen = Math.abs(offsetDist) * clampFinite(miterLimit, 1, 10, 4);
  const out: Point2D[] = [];
  for (let i = 0; i < n; i += 1) {
    const nPrev = normals[(i - 1 + n) % n];
    const nNext = normals[i];
    let bx = nPrev.x + nNext.x;
    let by = nPrev.y + nNext.y;
    const blen = Math.hypot(bx, by);
    if (blen < 1e-6) {
      out.push({
        x: normalizeZero(contour[i].x + nNext.x * offsetDist),
        y: normalizeZero(contour[i].y + nNext.y * offsetDist),
      });
      continue;
    }
    bx /= blen;
    by /= blen;
    const dot = Math.max(0.1, bx * nNext.x + by * nNext.y);
    let dist = offsetDist / dot;
    if (Math.abs(dist) > maxMiterLen) {
      dist = Math.sign(dist) * maxMiterLen;
    }
    out.push({
      x: normalizeZero(contour[i].x + bx * dist),
      y: normalizeZero(contour[i].y + by * dist),
    });
  }

  // Reject over-shrunk inverted contours (even when both X and Y cross the center so signed area stays same sign)
  if (isShrinking) {
    let forwardEdges = 0;
    let flippedEdges = 0;
    for (let i = 0; i < n; i += 1) {
      const a0 = contour[i];
      const b0 = contour[(i + 1) % n];
      const a1 = out[i];
      const b1 = out[(i + 1) % n];
      const dotEdge = (b0.x - a0.x) * (b1.x - a1.x) + (b0.y - a0.y) * (b1.y - a1.y);
      if (dotEdge > SNAP_EPS) forwardEdges += 1;
      else if (dotEdge < -SNAP_EPS) flippedEdges += 1;
    }
    if (forwardEdges === 0 || flippedEdges > forwardEdges) {
      return [];
    }
  }

  const cleaned = cleanPolygonVertices(out);
  if (cleaned.length < 3) return [];
  const newArea = polygonSignedArea(cleaned);
  if (Math.sign(newArea) !== origSign || Math.abs(newArea) <= FACE_AREA_EPS) {
    return [];
  }
  if (isShrinking && Math.abs(newArea) >= Math.abs(origArea) - FACE_AREA_EPS) {
    return [];
  }
  if (isShrinking && hasContourSelfIntersection(cleaned)) {
    return [];
  }
  return cleaned;
}

function buildContoursOffset(
  contours: readonly (readonly Point2D[])[],
  offsetPx: number,
  miterLimit: number,
  fillRule: VectorFillRule,
): { contours: Point2D[][]; area: number } {
  const safeOffset = clampFinite(offsetPx, -24, 24, 0);
  if (Math.abs(safeOffset) < 1e-6) {
    const copy = contours.map((c) => c.map((p) => ({ x: p.x, y: p.y })));
    let area = 0;
    for (const c of copy) area += polygonSignedArea(c);
    return { contours: copy, area: Math.max(0, area) };
  }

  const shifted: Point2D[][] = [];
  for (const c of contours) {
    const s = offsetSingleContour(c, safeOffset, miterLimit);
    if (s.length >= 3) shifted.push(s);
  }
  if (shifted.length === 0) return { contours: [], area: 0 };

  // Compute net non-negative area respecting outer (+) vs hole (-) and clipping impossible negative collapse
  let outerArea = 0;
  let holeArea = 0;
  for (const c of shifted) {
    const a = polygonSignedArea(c);
    if (a > 0) outerArea += a;
    else holeArea += Math.abs(a);
  }
  // Verify positive area using hole containment when needed
  let netArea = outerArea - holeArea;
  if (netArea <= FACE_AREA_EPS) {
    // If holes expanded larger than outer (negative offset on thin frame), cleanly collapse
    return { contours: [], area: 0 };
  }
  // Extra guard: if fillRule is evenodd and outer collapsed past inner hole
  if (fillRule === "evenodd" && shifted.length >= 2) {
    const check = shifted.find((c) => polygonSignedArea(c) > 0);
    if (check && !isPointInContours(findInteriorPointOfFace(check, []), shifted, "evenodd")) {
      netArea = Math.max(0, netArea);
    }
  }
  return { contours: shifted, area: Math.max(0, netArea) };
}

export function contoursToSvgPathD(contours: readonly (readonly Point2D[])[]): string {
  if (contours.length === 0) return "";
  const parts: string[] = [];
  for (const c of contours) {
    if (c.length < 3) continue;
    const coords = c.map((p) => `${roundTo(p.x, 3).toString()} ${roundTo(p.y, 3).toString()}`);
    parts.push(`M ${coords[0]} L ${coords.slice(1).join(" L ")} Z`);
  }
  return parts.join(" ");
}

/** Parse SVG path M/L/Z commands back into contours and compute net signed area (for round-trip geometry verification). */
export function computeSvgPathNetArea(pathD: string): number {
  if (!pathD?.trim()) return 0;
  const subpaths = pathD.split(/M\s+/i).filter((s) => s.trim().length > 0);
  let total = 0;
  for (const sub of subpaths) {
    const numMatches = sub.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi);
    if (!numMatches || numMatches.length < 6) continue;
    const pts: Point2D[] = [];
    for (let i = 0; i + 1 < numMatches.length; i += 2) {
      const x = Number(numMatches[i]);
      const y = Number(numMatches[i + 1]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        pts.push({ x, y });
      }
    }
    if (pts.length >= 3) {
      total += polygonSignedArea(pts);
    }
  }
  return Math.max(0, roundTo(total, 2));
}

export function resolveStrokeDasharray(dashLengthPx: number, dashGapPx: number): string | null {
  const len = clampFinite(dashLengthPx, 0, 32, 0);
  const gap = clampFinite(dashGapPx, 0, 32, 0);
  if (len <= 0 || gap <= 0) return null;
  return `${normalizeZero(roundTo(len, 2))} ${normalizeZero(roundTo(gap, 2))}`;
}

export function evaluateVectorBoolean(config: VectorBooleanOffsetConfig): VectorBooleanEvalResult {
  const basePolygon = buildShapePolygon(config.baseShape);
  const opPolygon = buildShapePolygon(config.opShape);
  const op: VectorBooleanOp = VALID_OPS.has(config.op) ? config.op : "union";
  const fillRule: VectorFillRule = VALID_FILL_RULES.has(config.fillRule)
    ? config.fillRule
    : "nonzero";
  const miterLimit = clampFinite(config.miterLimit, 1, 10, 4);
  const offsetPx = clampFinite(config.offsetPx, -24, 24, 0);

  const res = buildPlanarBoolean(basePolygon, opPolygon, op, fillRule);
  const off = buildContoursOffset(res.contours, offsetPx, miterLimit, fillRule);

  let perimeter = 0;
  let vertexCount = 0;
  for (const c of res.contours) {
    perimeter += polygonPerimeter(c);
    vertexCount += c.length;
  }

  return {
    basePolygon,
    opPolygon,
    resultContours: res.contours,
    offsetContours: off.contours,
    resultPathD: contoursToSvgPathD(res.contours),
    offsetPathD: contoursToSvgPathD(off.contours),
    basePathD: contoursToSvgPathD([basePolygon]),
    opPathD: contoursToSvgPathD([opPolygon]),
    strokeDasharray: resolveStrokeDasharray(config.dashLengthPx, config.dashGapPx),
    metrics: {
      baseArea: roundTo(res.areaA, 2),
      opArea: roundTo(res.areaB, 2),
      intersectArea: roundTo(res.intersectArea, 2),
      resultArea: roundTo(res.resultArea, 2),
      unionArea: roundTo(res.unionArea, 2),
      subtractArea: roundTo(res.subtractArea, 2),
      excludeArea: roundTo(res.excludeArea, 2),
      perimeter: roundTo(perimeter, 2),
      vertexCount: normalizeZero(vertexCount),
      contourCount: normalizeZero(res.contours.length),
      holeCount: normalizeZero(res.holeCount),
      offsetArea: roundTo(off.area, 2),
      offsetContourCount: normalizeZero(off.contours.length),
    },
    viewBox: { width: 100, height: 100 },
  };
}

// ---------------------------------------------------------------------------
// Exporters (SVG / JSON / CSV / Markdown) & Security Defenses
// ---------------------------------------------------------------------------

function escapeXml(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) continue;
    const ch = raw[i];
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&#39;";
    else out += ch;
  }
  return out;
}

/** Single-pass regex redacting local paths (incl. `file://localhost/...` and extensionless) while preserving `https?://` and trailing `v1.0` / `1/2`. */
const SINGLE_PASS_LOCAL_PATH_RE =
  /https?:\/\/[^\s"'<>|)\]、。，．」』）]+|file:\/\/(?:localhost)?\/[^\s"'<>|)\]、。，．」』）]+|\\\\[A-Za-z0-9._-]+\\[^\s"'<>|)\]、。，．」』）]+|(?<![A-Za-z0-9_])[A-Za-z]:(?:\\|\/(?!\/))(?:[^\\\s"'<>|)\]、。，．」』）]+(?:\\|\/))*[^\\\s"'<>|)\]、。，．」』）]*|(?<!\w)\/(?:Users|home|private\/var|var\/folders|tmp|opt|etc|mnt|media|Volumes)\/[^\s"'<>|)\]、。，．」』）]+/gi;

const MARKER_PATH_REMOVED = "[ローカルパス除去]";
const MARKER_SCHEME_BLOCKED = "[危険スキーム遮断]";

export function redactVboLocalPathsSinglePass(text: string): string {
  if (!text) return "";
  return text.replace(SINGLE_PASS_LOCAL_PATH_RE, (match) =>
    /^https?:\/\//i.test(match) ? match : MARKER_PATH_REMOVED,
  );
}

function isInvisibleOrSpaceExcludingTabCr(code: number): boolean {
  if (code === 0x09 || code === 0x0d) return false;
  return (
    code <= 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x00a0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x2060 ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function hasCsvFormulaPrefix(raw: string): boolean {
  let i = 0;
  while (i < raw.length) {
    const code = raw.charCodeAt(i);
    // Do NOT skip \t (0x09) or \r (0x0d) — treat them as formula triggers even after invisible prefix!
    if (code === 0x09 || code === 0x0d) {
      return true;
    }
    if (isInvisibleOrSpaceExcludingTabCr(code)) {
      i += 1;
      continue;
    }
    const ch = raw[i];
    return ch === "=" || ch === "+" || ch === "-" || ch === "@";
  }
  return false;
}

function escapeCsvCell(raw: string): string {
  const noBom = raw.replace(/\uFEFF/g, "");
  const isPlainNumber = /^-?\d+(?:\.\d+)?$/.test(noBom);
  const safe = !isPlainNumber && hasCsvFormulaPrefix(raw) ? `'${noBom}` : noBom;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const NAMED_ENTITY_MAP: Readonly<Record<string, string>> = {
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
};

function isMarkdownInvisibleCode(code: number): boolean {
  return (
    code <= 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x00a0 ||
    code === 0x00ad ||
    code === 0x034f ||
    code === 0x1680 ||
    code === 0x180e ||
    (code >= 0x2000 && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202f) ||
    code === 0x205f ||
    (code >= 0x2060 && code <= 0x2064) ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/** Decode HTML named/numeric entities and map each decoded char back to its source [start, end) span to neutralize arbitrary-length obfuscated schemes with bounded re-verification. */
function neutralizeMarkdownSchemesOnce(raw: string): { text: string; matched: boolean } {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const entityRe = /&(?:#(\d+)|#x([0-9a-fA-F]+)|(colon|tab|newline|nbsp));?/gi;
  let cursor = 0;
  for (let m = entityRe.exec(raw); m !== null; m = entityRe.exec(raw)) {
    for (let k = cursor; k < m.index; k += 1) {
      chars.push(raw[k]);
      starts.push(k);
      ends.push(k + 1);
    }
    let decoded = "";
    if (m[1]) {
      const cp = Number.parseInt(m[1], 10);
      if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) decoded = String.fromCodePoint(cp);
    } else if (m[2]) {
      const cp = Number.parseInt(m[2], 16);
      if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) decoded = String.fromCodePoint(cp);
    } else if (m[3]) {
      decoded = NAMED_ENTITY_MAP[m[3].toLowerCase()] ?? "";
    }
    for (const ch of decoded) {
      chars.push(ch);
      starts.push(m.index);
      ends.push(m.index + m[0].length);
    }
    cursor = m.index + m[0].length;
  }
  for (let k = cursor; k < raw.length; k += 1) {
    chars.push(raw[k]);
    starts.push(k);
    ends.push(k + 1);
  }

  let normStr = "";
  const nStarts: number[] = [];
  const nEnds: number[] = [];
  for (let k = 0; k < chars.length; k += 1) {
    const ch = chars[k];
    const code = ch.charCodeAt(0);
    if (isMarkdownInvisibleCode(code)) {
      continue;
    }
    normStr += ch;
    nStarts.push(starts[k]);
    nEnds.push(ends[k]);
  }

  const schemeRe = /(?:javascript|vbscript|data|file):/gi;
  const spans: [number, number][] = [];
  for (let m = schemeRe.exec(normStr); m !== null; m = schemeRe.exec(normStr)) {
    const s = nStarts[m.index];
    const e = nEnds[m.index + m[0].length - 1];
    spans.push([s, e]);
  }
  if (spans.length === 0) return { text: raw, matched: false };

  let out = raw;
  for (let sIdx = spans.length - 1; sIdx >= 0; sIdx -= 1) {
    const [s, e] = spans[sIdx];
    out = `${out.slice(0, s)}${MARKER_SCHEME_BLOCKED}:${out.slice(e)}`;
  }
  return { text: out, matched: true };
}

function neutralizeMarkdownSchemes(raw: string): string {
  let cur = raw;
  for (let pass = 0; pass < 8; pass += 1) {
    const res = neutralizeMarkdownSchemesOnce(cur);
    cur = res.text;
    if (!res.matched) break;
  }
  return cur;
}

const MD_ESCAPE_WITH_MARKERS_RE = /\[ローカルパス除去\]|\[危険スキーム遮断\]:|[\\|<>[\]()`*_]/g;

function escapeMarkdownSinglePass(raw: string): string {
  const noPaths = redactVboLocalPathsSinglePass(raw);
  const noSchemes = neutralizeMarkdownSchemes(noPaths);
  const oneLine = noSchemes.replace(/[\r\n]+/g, " / ").replace(/\t/g, " ");
  return oneLine.replace(MD_ESCAPE_WITH_MARKERS_RE, (token) => {
    if (token === MARKER_PATH_REMOVED || token === `${MARKER_SCHEME_BLOCKED}:`) {
      return token;
    }
    return `\\${token}`;
  });
}

function formatFiniteOrDash(v: number): string {
  return Number.isFinite(v) ? String(normalizeZero(v)) : "—";
}

export function exportVboSvg(config: VectorBooleanOffsetConfig): string {
  const evalRes = evaluateVectorBoolean(config);
  const fillHex = resolveSafeHexColor(config.fillColor, "#4b8df8");
  const strokeHex = resolveSafeHexColor(config.strokeColor, "#e6e8ec");
  const offsetStrokeHex = resolveSafeHexColor(config.offsetStrokeColor, "#ebb65a");
  const bgHex = resolveSafeHexColor(config.backgroundColor, "#141518");
  const vw = Math.max(1, Number.isFinite(evalRes.viewBox.width) ? evalRes.viewBox.width : 100);
  const vh = Math.max(1, Number.isFinite(evalRes.viewBox.height) ? evalRes.viewBox.height : 100);
  const strokeW = clampFinite(config.strokeWidthPx, 0, 24, 0);
  const dashOffset = clampFinite(config.dashOffsetPx, -64, 64, 0);
  const miterLimit = clampFinite(config.miterLimit, 1, 10, 4);
  const lineCap: VectorLineCap = VALID_LINE_CAPS.has(config.lineCap) ? config.lineCap : "round";
  const lineJoin: VectorLineJoin = VALID_LINE_JOINS.has(config.lineJoin)
    ? config.lineJoin
    : "round";
  const fillRule: VectorFillRule = VALID_FILL_RULES.has(config.fillRule)
    ? config.fillRule
    : "nonzero";
  const dashAttr = evalRes.strokeDasharray ? ` stroke-dasharray="${evalRes.strokeDasharray}"` : "";
  const strokeAttrs =
    strokeW > 0
      ? `stroke="${strokeHex}" stroke-width="${strokeW}"${dashAttr} stroke-dashoffset="${dashOffset}" stroke-linecap="${lineCap}" stroke-linejoin="${lineJoin}" stroke-miterlimit="${miterLimit}"`
      : `stroke="none" stroke-width="0"${dashAttr} stroke-dashoffset="${dashOffset}" stroke-linecap="${lineCap}" stroke-linejoin="${lineJoin}" stroke-miterlimit="${miterLimit}"`;

  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vw} ${vh}" width="${vw}" height="${vh}" role="img" aria-label="${escapeXml(config.label || "ベクターパス演算")}">`,
    `<rect x="0" y="0" width="${vw}" height="${vh}" fill="${bgHex}" />`,
  ];

  if (config.showSourceGuides) {
    if (evalRes.basePathD) {
      lines.push(
        `<path data-guide="base" d="${evalRes.basePathD}" fill="none" stroke="#939aa9" stroke-width="0.6" stroke-dasharray="2 2" />`,
      );
    }
    if (evalRes.opPathD) {
      lines.push(
        `<path data-guide="op" d="${evalRes.opPathD}" fill="none" stroke="#6ba5ff" stroke-width="0.6" stroke-dasharray="2 2" />`,
      );
    }
  }

  if (evalRes.resultPathD) {
    lines.push(
      `<path data-role="result" d="${evalRes.resultPathD}" fill="${fillHex}" fill-rule="${fillRule}" ${strokeAttrs} />`,
    );
  }

  if (Math.abs(config.offsetPx) > 1e-6 && evalRes.offsetPathD) {
    lines.push(
      `<path data-role="offset" d="${evalRes.offsetPathD}" fill="none" fill-rule="${fillRule}" stroke="${offsetStrokeHex}" stroke-width="${strokeW > 0 ? roundTo(Math.max(0.8, strokeW * 0.7), 2) : 0}"${dashAttr} stroke-dashoffset="${dashOffset}" stroke-linecap="${lineCap}" stroke-linejoin="${lineJoin}" stroke-miterlimit="${miterLimit}" />`,
    );
  }

  lines.push("</svg>");
  return lines.join("\n");
}

export function exportVboPackJson(
  config: VectorBooleanOffsetConfig,
  exportedAt = new Date().toISOString(),
): string {
  const pack: VectorBooleanPack = {
    schema: VBO_PACK_SCHEMA,
    exportedAt,
    config: cloneVboConfig(config),
  };
  return JSON.stringify(pack, null, 2);
}

export function exportVboCsv(config: VectorBooleanOffsetConfig): string {
  const evalRes = evaluateVectorBoolean(config);
  const m = evalRes.metrics;
  const header = [
    "label",
    "op",
    "fillRule",
    "baseKind",
    "opKind",
    "offsetPx",
    "strokeWidthPx",
    "dashLengthPx",
    "dashGapPx",
    "dashOffsetPx",
    "lineCap",
    "lineJoin",
    "miterLimit",
    "baseArea",
    "opArea",
    "intersectArea",
    "resultArea",
    "perimeter",
    "vertexCount",
    "contourCount",
    "offsetArea",
  ].join(",");

  const safeLabel = redactVboLocalPathsSinglePass(config.label);
  const row = [
    escapeCsvCell(safeLabel),
    escapeCsvCell(config.op),
    escapeCsvCell(config.fillRule),
    escapeCsvCell(config.baseShape.kind),
    escapeCsvCell(config.opShape.kind),
    escapeCsvCell(String(normalizeZero(config.offsetPx))),
    escapeCsvCell(String(normalizeZero(config.strokeWidthPx))),
    escapeCsvCell(String(normalizeZero(config.dashLengthPx))),
    escapeCsvCell(String(normalizeZero(config.dashGapPx))),
    escapeCsvCell(String(normalizeZero(config.dashOffsetPx))),
    escapeCsvCell(config.lineCap),
    escapeCsvCell(config.lineJoin),
    escapeCsvCell(String(normalizeZero(config.miterLimit))),
    escapeCsvCell(String(m.baseArea)),
    escapeCsvCell(String(m.opArea)),
    escapeCsvCell(String(m.intersectArea)),
    escapeCsvCell(String(m.resultArea)),
    escapeCsvCell(String(m.perimeter)),
    escapeCsvCell(String(m.vertexCount)),
    escapeCsvCell(String(m.contourCount)),
    escapeCsvCell(String(m.offsetArea)),
  ].join(",");

  return `${VBO_CSV_BOM}${header}\n${row}\n`;
}

export function exportVboMarkdown(config: VectorBooleanOffsetConfig): string {
  const evalRes = evaluateVectorBoolean(config);
  const m = evalRes.metrics;
  return [
    `# ${escapeMarkdownSinglePass(config.label || "ベクターパス演算")}`,
    "",
    `- 演算種別: ${escapeMarkdownSinglePass(VBO_OP_LABELS[config.op] ?? config.op)} (${escapeMarkdownSinglePass(config.op)})`,
    `- 塗りルール: ${escapeMarkdownSinglePass(config.fillRule)}`,
    `- 基準シェイプ: ${escapeMarkdownSinglePass(VBO_SHAPE_KIND_LABELS[config.baseShape.kind] ?? config.baseShape.kind)}（中心 ${formatFiniteOrDash(config.baseShape.cx)}, ${formatFiniteOrDash(config.baseShape.cy)} / ${formatFiniteOrDash(config.baseShape.width)}x${formatFiniteOrDash(config.baseShape.height)}）`,
    `- 演算シェイプ: ${escapeMarkdownSinglePass(VBO_SHAPE_KIND_LABELS[config.opShape.kind] ?? config.opShape.kind)}（中心 ${formatFiniteOrDash(config.opShape.cx)}, ${formatFiniteOrDash(config.opShape.cy)} / ${formatFiniteOrDash(config.opShape.width)}x${formatFiniteOrDash(config.opShape.height)}）`,
    `- オフセット量: ${formatFiniteOrDash(config.offsetPx)}px（オフセット後面積 ${formatFiniteOrDash(m.offsetArea)}）`,
    `- 線仕上げ: 幅 ${formatFiniteOrDash(config.strokeWidthPx)}px / 破線 ${formatFiniteOrDash(config.dashLengthPx)}-${formatFiniteOrDash(config.dashGapPx)} (offset ${formatFiniteOrDash(config.dashOffsetPx)}) / 線端 ${escapeMarkdownSinglePass(config.lineCap)} / 角結合 ${escapeMarkdownSinglePass(config.lineJoin)} (miterLimit ${formatFiniteOrDash(config.miterLimit)})`,
    `- 幾何指標: 元A面積 ${formatFiniteOrDash(m.baseArea)} / 元B面積 ${formatFiniteOrDash(m.opArea)} / 重なり面積 ${formatFiniteOrDash(m.intersectArea)} / 演算後面積 ${formatFiniteOrDash(m.resultArea)} / 周長 ${formatFiniteOrDash(m.perimeter)} / 頂点数 ${formatFiniteOrDash(m.vertexCount)} / 有効輪郭数 ${formatFiniteOrDash(m.contourCount)}`,
    "",
  ].join("\n");
}

export function importVboPackJson(rawJson: string): ValidationResult<VectorBooleanOffsetConfig> {
  if (typeof rawJson !== "string") {
    return { ok: false, error: "JSON データは文字列である必要があります。" };
  }
  // Check raw UTF-8 byte length BEFORE stripping BOM so direct API matches UI path
  const rawBytes = textEncoder.encode(rawJson).byteLength;
  if (rawBytes === 0) {
    return { ok: false, error: "JSON データが空です。" };
  }
  if (rawBytes > VBO_MAX_IMPORT_BYTES) {
    return {
      ok: false,
      error: `JSON サイズが上限（${VBO_MAX_IMPORT_BYTES.toLocaleString("ja-JP")} B）を超えています。`,
    };
  }
  const stripped = rawJson.startsWith("\uFEFF") ? rawJson.slice(1) : rawJson;
  if (stripped.trim().length === 0) {
    return { ok: false, error: "JSON データが空または空白のみです。" };
  }
  const scanRes = scanStrictVboJson(stripped, {
    maxBytes: VBO_MAX_IMPORT_BYTES,
    maxNodes: VBO_MAX_JSON_NODES,
    maxDepth: VBO_MAX_JSON_DEPTH,
    rejectQuarantined: true,
  });
  if (!scanRes.ok) return scanRes;
  const obj = scanRes.value;
  if (obj.schema !== VBO_PACK_SCHEMA) {
    return {
      ok: false,
      error: `未対応のスキーマです（期待値: ${VBO_PACK_SCHEMA}）。`,
    };
  }
  return validateVboConfig(obj.config);
}
