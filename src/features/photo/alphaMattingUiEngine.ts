export type AlphaMattingSampleId =
  | "portrait_hair"
  | "soft_fur"
  | "sheer_veil"
  | "greenscreen_decontam"
  | "magenta_rim_spill"
  | "glass_product";

export type AlphaMattingViewMode =
  "checkerboard" | "alpha_matte" | "red_overlay" | "on_black" | "on_white" | "on_navy";

export interface AlphaMattingConfig {
  readonly sampleId: AlphaMattingSampleId;
  readonly useSourceImage: boolean;
  readonly radiusPx: number;
  readonly epsilonExp: number;
  readonly iterations: number;
  readonly edgeShiftPct: number;
  readonly featherPx: number;
  readonly contrastBoostPct: number;
  readonly decontaminateStrengthPct: number;
  readonly trimapBandWidthPx: number;
  readonly viewMode: AlphaMattingViewMode;
  readonly wipePositionPct: number;
  readonly label: string;
}

export type AlphaMattingNumericField =
  | "radiusPx"
  | "epsilonExp"
  | "iterations"
  | "edgeShiftPct"
  | "featherPx"
  | "contrastBoostPct"
  | "decontaminateStrengthPct"
  | "trimapBandWidthPx"
  | "wipePositionPct";

export interface AlphaMattingBounds {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly integer: boolean;
  readonly unit: string;
  readonly label: string;
}

export interface AlphaMattingMetrics {
  readonly semiTransparentPixels: number;
  readonly definiteFgPct: number;
  readonly definiteBgPct: number;
  readonly spillReductionPct: number;
  readonly edgeSmoothnessScore: number;
  readonly meanUnknownAlpha: number;
  readonly estimatedPsnrDb: number | null;
}

export interface AlphaMattingSourceInput {
  readonly rgba: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

export interface AlphaMattingSpan {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly fill: string;
}

export interface AlphaMattingEvalResult {
  readonly width: number;
  readonly height: number;
  readonly sourceKind: "live_photo" | "synthetic_plate";
  readonly sampleId: AlphaMattingSampleId;
  readonly viewMode: AlphaMattingViewMode;
  readonly wipePositionPct: number;
  readonly bgRgb: readonly [number, number, number];
  readonly outputRgba: Uint8ClampedArray;
  readonly beforeRgba: Uint8ClampedArray;
  readonly alphaFloat: Float32Array;
  readonly beforeAlphaFloat: Float32Array;
  readonly trimap: Uint8Array; // 0=bg, 1=unknown, 2=fg
  readonly metrics: AlphaMattingMetrics;
  readonly beforeProfile: readonly number[];
  readonly afterProfile: readonly number[];
  readonly beforeSpans: readonly AlphaMattingSpan[];
  readonly afterSpans: readonly AlphaMattingSpan[];
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

export const ALPHA_MATTING_FORMAT = "shitateya.alpha-matting-studio";
export const ALPHA_MATTING_SCHEMA_VERSION = 1;
export const ALPHA_MATTING_STORAGE_SCHEMA = 1;
export const ALPHA_MATTING_MAX_PACK_BYTES = 1_048_576; // 1 MiB
export const ALPHA_MATTING_MAX_PACK_NODES = 10_000;
export const ALPHA_MATTING_MAX_STORAGE_BYTES = 4_194_304; // 4 MiB
export const ALPHA_MATTING_MAX_STORAGE_NODES = 100_000;
export const ALPHA_MATTING_MAX_DEPTH = 16;
export const ALPHA_MATTING_UNDO_LIMIT = 50;
export const ALPHA_MATTING_MAX_LABEL_LENGTH = 80;
export const ALPHA_MATTING_MAX_SOURCE_PIXELS = 4096;
export const ALPHA_MATTING_PREVIEW_MAX_SIDE = 64;

const PLATE_W = 48;
const PLATE_H = 34;

const textEncoder = new TextEncoder();

export const ALPHA_MATTING_FORBIDDEN_KEYS: readonly string[] = [
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
] as const;

const FORBIDDEN_KEY_SET = new Set<string>(ALPHA_MATTING_FORBIDDEN_KEYS);

export function isForbiddenAmKey(key: string): boolean {
  return FORBIDDEN_KEY_SET.has(key);
}

export const ALPHA_MATTING_SAMPLE_IDS: readonly AlphaMattingSampleId[] = [
  "portrait_hair",
  "soft_fur",
  "sheer_veil",
  "greenscreen_decontam",
  "magenta_rim_spill",
  "glass_product",
] as const;

export const ALPHA_MATTING_SAMPLE_LABELS: Readonly<Record<AlphaMattingSampleId, string>> = {
  portrait_hair: "人物ヘア切り抜き",
  soft_fur: "毛皮フワフワ境界",
  sheer_veil: "半透明レース／ベール",
  greenscreen_decontam: "グリーンバック色かぶり除去",
  magenta_rim_spill: "マゼンタ照明フリンジ除去",
  glass_product: "商品ガラス透過",
};

export const ALPHA_MATTING_VIEW_MODES: readonly AlphaMattingViewMode[] = [
  "checkerboard",
  "alpha_matte",
  "red_overlay",
  "on_black",
  "on_white",
  "on_navy",
] as const;

export const ALPHA_MATTING_VIEW_MODE_LABELS: Readonly<Record<AlphaMattingViewMode, string>> = {
  checkerboard: "透過市松",
  alpha_matte: "マット白黒",
  red_overlay: "赤オーバーレイ",
  on_black: "黒背景",
  on_white: "白背景",
  on_navy: "暗紺背景",
};

export const ALPHA_MATTING_NUMERIC_BOUNDS: Readonly<
  Record<AlphaMattingNumericField, AlphaMattingBounds>
> = {
  radiusPx: { min: 1, max: 16, step: 1, integer: true, unit: "px", label: "ガイド半径" },
  epsilonExp: { min: -6, max: -1, step: 0.5, integer: false, unit: "exp", label: "正則化指数" },
  iterations: { min: 1, max: 8, step: 1, integer: true, unit: "回", label: "反復回数" },
  trimapBandWidthPx: {
    min: 2,
    max: 20,
    step: 1,
    integer: true,
    unit: "px",
    label: "トリマップ帯幅",
  },
  edgeShiftPct: { min: -100, max: 100, step: 1, integer: true, unit: "%", label: "境界シフト" },
  featherPx: { min: 0, max: 16, step: 0.5, integer: false, unit: "px", label: "フェザー" },
  contrastBoostPct: {
    min: 0,
    max: 100,
    step: 1,
    integer: true,
    unit: "%",
    label: "コントラスト強調",
  },
  decontaminateStrengthPct: {
    min: 0,
    max: 100,
    step: 1,
    integer: true,
    unit: "%",
    label: "色かぶり除去強度",
  },
  wipePositionPct: {
    min: 0,
    max: 100,
    step: 1,
    integer: true,
    unit: "%",
    label: "前後分割ワイプ",
  },
};

export const ALPHA_MATTING_SAMPLE_PRESETS: Readonly<
  Record<AlphaMattingSampleId, Partial<AlphaMattingConfig>>
> = {
  portrait_hair: {
    sampleId: "portrait_hair",
    radiusPx: 4,
    epsilonExp: -3,
    iterations: 2,
    edgeShiftPct: 0,
    featherPx: 1,
    contrastBoostPct: 15,
    decontaminateStrengthPct: 70,
    trimapBandWidthPx: 6,
    label: "人物ヘア切り抜き",
  },
  soft_fur: {
    sampleId: "soft_fur",
    radiusPx: 6,
    epsilonExp: -2.5,
    iterations: 3,
    edgeShiftPct: 10,
    featherPx: 2,
    contrastBoostPct: 10,
    decontaminateStrengthPct: 65,
    trimapBandWidthPx: 8,
    label: "毛皮フワフワ境界",
  },
  sheer_veil: {
    sampleId: "sheer_veil",
    radiusPx: 5,
    epsilonExp: -2,
    iterations: 2,
    edgeShiftPct: -5,
    featherPx: 1.5,
    contrastBoostPct: 5,
    decontaminateStrengthPct: 50,
    trimapBandWidthPx: 10,
    label: "半透明レース／ベール",
  },
  greenscreen_decontam: {
    sampleId: "greenscreen_decontam",
    radiusPx: 4,
    epsilonExp: -3.5,
    iterations: 3,
    edgeShiftPct: -10,
    featherPx: 1,
    contrastBoostPct: 25,
    decontaminateStrengthPct: 85,
    trimapBandWidthPx: 7,
    label: "グリーンバック色かぶり除去",
  },
  magenta_rim_spill: {
    sampleId: "magenta_rim_spill",
    radiusPx: 4,
    epsilonExp: -3,
    iterations: 3,
    edgeShiftPct: -5,
    featherPx: 1,
    contrastBoostPct: 20,
    decontaminateStrengthPct: 85,
    trimapBandWidthPx: 7,
    label: "マゼンタ照明フリンジ除去",
  },
  glass_product: {
    sampleId: "glass_product",
    radiusPx: 3,
    epsilonExp: -2.5,
    iterations: 2,
    edgeShiftPct: 0,
    featherPx: 0.5,
    contrastBoostPct: 15,
    decontaminateStrengthPct: 60,
    trimapBandWidthPx: 8,
    label: "商品ガラス透過",
  },
};

export function createDefaultAlphaMattingConfig(): AlphaMattingConfig {
  return {
    sampleId: "portrait_hair",
    useSourceImage: true,
    radiusPx: 4,
    epsilonExp: -3,
    iterations: 2,
    edgeShiftPct: 0,
    featherPx: 1,
    contrastBoostPct: 15,
    decontaminateStrengthPct: 70,
    trimapBandWidthPx: 6,
    viewMode: "checkerboard",
    wipePositionPct: 50,
    label: "人物ヘア切り抜き",
  };
}

export function cloneAlphaMattingConfig(cfg: AlphaMattingConfig): AlphaMattingConfig {
  return { ...cfg };
}

export function areAlphaMattingConfigsEqual(a: AlphaMattingConfig, b: AlphaMattingConfig): boolean {
  return (
    a.sampleId === b.sampleId &&
    a.useSourceImage === b.useSourceImage &&
    a.radiusPx === b.radiusPx &&
    a.epsilonExp === b.epsilonExp &&
    a.iterations === b.iterations &&
    a.edgeShiftPct === b.edgeShiftPct &&
    a.featherPx === b.featherPx &&
    a.contrastBoostPct === b.contrastBoostPct &&
    a.decontaminateStrengthPct === b.decontaminateStrengthPct &&
    a.trimapBandWidthPx === b.trimapBandWidthPx &&
    a.viewMode === b.viewMode &&
    a.wipePositionPct === b.wipePositionPct &&
    a.label === b.label
  );
}

export function normalizeZero(v: number): number {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

export function roundTo(v: number, digits = 2): number {
  if (!Number.isFinite(v)) return 0;
  const factor = 10 ** digits;
  return normalizeZero(Math.round(v * factor) / factor);
}

export function clampFinite(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return normalizeZero(fallback);
  if (v < min) return normalizeZero(min);
  if (v > max) return normalizeZero(max);
  return normalizeZero(v);
}

export function measureUtf8Bytes(text: string): number {
  return textEncoder.encode(text).byteLength;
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

export function hasDisallowedAmControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
  }
  return false;
}

/** Rejects control characters and lone surrogates BEFORE trimming. */
export function validateStrictAmLabel(raw: unknown): ValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "ラベルは文字列である必要があります。" };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "ラベルに不正な文字（孤立サロゲート）が含まれています。" };
  }
  if (hasDisallowedAmControlChars(raw)) {
    return { ok: false, error: "ラベルに制御文字は使用できません。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "ラベルを入力してください。" };
  }
  if (trimmed.length > ALPHA_MATTING_MAX_LABEL_LENGTH) {
    return {
      ok: false,
      error: `ラベルは ${ALPHA_MATTING_MAX_LABEL_LENGTH} 文字以内で入力してください。`,
    };
  }
  return { ok: true, value: trimmed };
}

export function normalizeAmScopeParts(
  rawProjectId?: string | null,
  rawLayerName?: string | null,
): ValidationResult<{ projectId: string; layerName: string; scopeKey: string }> {
  const projectId =
    rawProjectId === undefined || rawProjectId === null ? "default-project" : rawProjectId;
  const layerName =
    rawLayerName === undefined || rawLayerName === null ? "active-layer" : rawLayerName;
  if (typeof projectId !== "string" || typeof layerName !== "string") {
    return { ok: false, error: "スコープ識別子は文字列である必要があります。" };
  }
  if (hasLoneSurrogate(projectId) || hasLoneSurrogate(layerName)) {
    return { ok: false, error: "スコープ識別子に孤立サロゲートは使用できません。" };
  }
  if (hasDisallowedAmControlChars(projectId) || hasDisallowedAmControlChars(layerName)) {
    return { ok: false, error: "スコープ識別子に制御文字は使用できません。" };
  }
  const p = projectId.trim() || "default-project";
  const l = layerName.trim() || "active-layer";
  // Bijective JSON tuple encoding eliminates delimiter collision ("a:b"+"c" vs "a"+"b:c")
  return {
    ok: true,
    value: { projectId: p, layerName: l, scopeKey: JSON.stringify([p, l]) },
  };
}

export function validateAmNumericField(
  field: AlphaMattingNumericField,
  raw: unknown,
): ValidationResult<number> {
  const bounds = ALPHA_MATTING_NUMERIC_BOUNDS[field];
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: `${bounds.label}は有限な数値である必要があります。` };
  }
  if (bounds.integer && !Number.isInteger(raw)) {
    return { ok: false, error: `${bounds.label}は整数で入力してください。` };
  }
  if (raw < bounds.min || raw > bounds.max) {
    return {
      ok: false,
      error: `${bounds.label}は ${bounds.min}〜${bounds.max} の範囲で指定してください。`,
    };
  }
  return { ok: true, value: normalizeZero(raw) };
}

export function parseAmNumericDraft(
  field: AlphaMattingNumericField,
  rawText: string,
): ValidationResult<number> {
  const bounds = ALPHA_MATTING_NUMERIC_BOUNDS[field];
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: `${bounds.label}を入力してください。` };
  }
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    return { ok: false, error: `${bounds.label}には有効な数値を入力してください。` };
  }
  const num = Number(trimmed);
  return validateAmNumericField(field, num);
}

const ALLOWED_CONFIG_KEYS = new Set<string>([
  "sampleId",
  "useSourceImage",
  "radiusPx",
  "epsilonExp",
  "iterations",
  "edgeShiftPct",
  "featherPx",
  "contrastBoostPct",
  "decontaminateStrengthPct",
  "trimapBandWidthPx",
  "viewMode",
  "wipePositionPct",
  "label",
]);

export function validateAlphaMattingConfig(raw: unknown): ValidationResult<AlphaMattingConfig> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "設定データはオブジェクトである必要があります。" };
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (isForbiddenAmKey(key)) {
      return { ok: false, error: `禁止キー（${key}）が含まれています。` };
    }
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `未知の設定キー（${key}）が含まれています。` };
    }
  }
  if (
    typeof obj.sampleId !== "string" ||
    !(ALPHA_MATTING_SAMPLE_IDS as readonly string[]).includes(obj.sampleId)
  ) {
    return { ok: false, error: "被写体見本の指定が不正です。" };
  }
  if (typeof obj.useSourceImage !== "boolean") {
    return { ok: false, error: "実画像優先フラグが不正です。" };
  }
  if (
    typeof obj.viewMode !== "string" ||
    !(ALPHA_MATTING_VIEW_MODES as readonly string[]).includes(obj.viewMode)
  ) {
    return { ok: false, error: "表示モードの指定が不正です。" };
  }

  const numKeys: readonly AlphaMattingNumericField[] = [
    "radiusPx",
    "epsilonExp",
    "iterations",
    "edgeShiftPct",
    "featherPx",
    "contrastBoostPct",
    "decontaminateStrengthPct",
    "trimapBandWidthPx",
    "wipePositionPct",
  ];
  const nums: Record<string, number> = Object.create(null);
  for (const k of numKeys) {
    const res = validateAmNumericField(k, obj[k]);
    if (!res.ok) return res;
    nums[k] = res.value;
  }

  const labelRes = validateStrictAmLabel(obj.label);
  if (!labelRes.ok) return labelRes;

  return {
    ok: true,
    value: {
      sampleId: obj.sampleId as AlphaMattingSampleId,
      useSourceImage: obj.useSourceImage,
      radiusPx: nums.radiusPx,
      epsilonExp: nums.epsilonExp,
      iterations: nums.iterations,
      edgeShiftPct: nums.edgeShiftPct,
      featherPx: nums.featherPx,
      contrastBoostPct: nums.contrastBoostPct,
      decontaminateStrengthPct: nums.decontaminateStrengthPct,
      trimapBandWidthPx: nums.trimapBandWidthPx,
      viewMode: obj.viewMode as AlphaMattingViewMode,
      wipePositionPct: nums.wipePositionPct,
      label: labelRes.value,
    },
  };
}

export function applyAlphaMattingSamplePreset(
  current: AlphaMattingConfig,
  sampleId: AlphaMattingSampleId,
): AlphaMattingConfig {
  const preset = ALPHA_MATTING_SAMPLE_PRESETS[sampleId];
  return {
    ...current,
    ...preset,
    sampleId,
    useSourceImage: false,
  };
}

// ---------------------------------------------------------------------------
// Strict JSON Scanner (UTF-8 1 MiB/4 MiB before BOM, no short key escapes,
// no C0/C1/0xFEFF, no lone surrogates, no duplicate decoded keys, no polluted
// keys, optional __quarantined rejection, no ±1e309 overflow)
// ---------------------------------------------------------------------------

export interface AmJsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantined: boolean;
}

export function scanStrictAmJson(
  raw: string,
  limits: AmJsonScanLimits,
): ValidationResult<Record<string, unknown>> {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON データは文字列である必要があります。" };
  }
  // Check UTF-8 byte length BEFORE stripping any BOM
  const utf8Bytes = measureUtf8Bytes(raw);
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
  // Reject leading/embedded BOM outright (0xFEFF)
  const content = raw;
  if (content.charCodeAt(0) === 0xfeff) {
    return { ok: false, error: "JSON 先頭の BOM（U+FEFF）は許可されていません。" };
  }

  let i = 0;
  let nodes = 0;
  const len = content.length;
  const fail = (msg: string): { ok: false; error: string } => ({ ok: false, error: msg });

  const skipWs = () => {
    while (i < len) {
      const c = content.charCodeAt(i);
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
    const slice = content.slice(i, i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(slice)) return null;
    i += 4;
    return Number.parseInt(slice, 16);
  };

  const isDisallowed = (code: number): boolean =>
    code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0xfeff;

  const parseString = (isKey: boolean): ValidationResult<string> => {
    if (content.charCodeAt(i) !== 0x22) return fail("JSON 文字列の開始引用符がありません。");
    i += 1;
    let out = "";
    while (i < len) {
      const c = content.charCodeAt(i);
      if (c === 0x22) {
        i += 1;
        return { ok: true, value: out };
      }
      if (isDisallowed(c)) {
        return fail("JSON 文字列内に許可されていない制御文字が含まれています。");
      }
      if (c === 0x5c) {
        i += 1;
        if (i >= len) return fail("JSON 文字列のエスケープが途中で終了しています。");
        const esc = content.charCodeAt(i);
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
          if (isDisallowed(code)) {
            return fail("JSON 内に許可されていない制御文字エスケープが含まれています。");
          }
          if (code >= 0xd800 && code <= 0xdbff) {
            if (content.charCodeAt(i) !== 0x5c || content.charCodeAt(i + 1) !== 0x75) {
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
        out += content[i];
        i += 1;
      }
    }
    return fail("JSON 文字列が閉じられていません。");
  };

  const parseNumber = (): string | null => {
    const start = i;
    if (content.charCodeAt(i) === 0x2d) i += 1;
    if (i >= len) return "JSON 数値が不正です。";
    const first = content.charCodeAt(i);
    if (first === 0x30) {
      i += 1;
    } else if (first >= 0x31 && first <= 0x39) {
      i += 1;
      while (i < len && content.charCodeAt(i) >= 0x30 && content.charCodeAt(i) <= 0x39) i += 1;
    } else {
      return "JSON 数値が不正です。";
    }
    if (i < len && content.charCodeAt(i) === 0x2e) {
      i += 1;
      const fracStart = i;
      while (i < len && content.charCodeAt(i) >= 0x30 && content.charCodeAt(i) <= 0x39) i += 1;
      if (i === fracStart) return "JSON 小数部が不正です。";
    }
    if (i < len && (content.charCodeAt(i) === 0x65 || content.charCodeAt(i) === 0x45)) {
      i += 1;
      if (i < len && (content.charCodeAt(i) === 0x2b || content.charCodeAt(i) === 0x2d)) i += 1;
      const expStart = i;
      while (i < len && content.charCodeAt(i) >= 0x30 && content.charCodeAt(i) <= 0x39) i += 1;
      if (i === expStart) return "JSON 指数部が不正です。";
    }
    const token = content.slice(start, i);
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

    const c = content.charCodeAt(i);
    if (c === 0x7b) {
      if (depth + 1 > limits.maxDepth) {
        return `JSON の入れ子深さが上限（${limits.maxDepth}）を超えています。`;
      }
      i += 1;
      skipWs();
      if (i < len && content.charCodeAt(i) === 0x7d) {
        i += 1;
        return null;
      }
      const seenKeys: Record<string, true> = Object.create(null);
      while (i < len) {
        skipWs();
        if (i >= len || content.charCodeAt(i) !== 0x22) {
          return "JSON オブジェクトのキーが不正です。";
        }
        const keyRes = parseString(true);
        if (!keyRes.ok) return keyRes.error;
        const decodedKey = keyRes.value;
        if (isForbiddenAmKey(decodedKey)) {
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
        if (i >= len || content.charCodeAt(i) !== 0x3a)
          return "JSON オブジェクトに ':' がありません。";
        i += 1;
        const valErr = scanValue(depth + 1);
        if (valErr) return valErr;
        skipWs();
        if (i >= len) return "JSON オブジェクトが閉じられていません。";
        const sep = content.charCodeAt(i);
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
      if (i < len && content.charCodeAt(i) === 0x5d) {
        i += 1;
        return null;
      }
      while (i < len) {
        const valErr = scanValue(depth + 1);
        if (valErr) return valErr;
        skipWs();
        if (i >= len) return "JSON 配列が閉じられていません。";
        const sep = content.charCodeAt(i);
        if (sep === 0x5d) {
          i += 1;
          return null;
        }
        if (sep !== 0x2c) return "JSON 配列の区切り文字が不正です。";
        i += 1;
        skipWs();
        if (i < len && content.charCodeAt(i) === 0x5d) {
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
    if (content.startsWith("true", i)) {
      i += 4;
      return null;
    }
    if (content.startsWith("false", i)) {
      i += 5;
      return null;
    }
    if (content.startsWith("null", i)) {
      i += 4;
      return null;
    }
    return "JSON に不正なトークンが含まれています。";
  };

  skipWs();
  if (i >= len || content.charCodeAt(i) !== 0x7b) {
    return fail("JSON のルートはオブジェクトである必要があります。");
  }
  const rootErr = scanValue(0);
  if (rootErr) return fail(rootErr);
  skipWs();
  if (i !== len) return fail("JSON データの末尾に余分な文字があります。");

  try {
    const parsed = JSON.parse(content) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fail("JSON のルートはオブジェクトである必要があります。");
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return fail("JSON の解析に失敗しました。");
  }
}

// ---------------------------------------------------------------------------
// Deterministic Synthetic Test Plates & Real Source Resampler
// ---------------------------------------------------------------------------

interface WorkingPlate {
  readonly width: number;
  readonly height: number;
  readonly sourceKind: "live_photo" | "synthetic_plate";
  readonly rgba: Uint8ClampedArray;
  readonly trueAlpha: Float32Array | null;
  readonly trueFgRgb: Float32Array | null;
  readonly trimap: Uint8Array; // 0=bg, 1=unknown, 2=fg
  readonly bgRgb: readonly [number, number, number];
  readonly spillMode: "green" | "magenta" | "neutral";
}

function isValidSourceInput(
  src: AlphaMattingSourceInput | null | undefined,
): src is AlphaMattingSourceInput {
  if (!src) return false;
  if (!Number.isInteger(src.width) || !Number.isInteger(src.height)) return false;
  if (src.width <= 0 || src.height <= 0) return false;
  return src.rgba instanceof Uint8ClampedArray && src.rgba.length >= src.width * src.height * 4;
}

function clampByte(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function rgbDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

function buildTrimapFromSource(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  bgRgb: readonly [number, number, number],
  bandWidthPx: number,
): Uint8Array {
  const count = w * h;
  const dist = new Float32Array(count);
  const trimap = new Uint8Array(count);
  let maxDist = 1;
  for (let i = 0; i < count; i += 1) {
    const p = i * 4;
    const d = rgbDist(rgba[p], rgba[p + 1], rgba[p + 2], bgRgb[0], bgRgb[1], bgRgb[2]);
    dist[i] = d;
    if (d > maxDist) maxDist = d;
  }
  const lowThresh = Math.max(18, maxDist * 0.18);
  const highThresh = Math.max(lowThresh + 24, maxDist * 0.62);
  const margin = Math.max(
    1,
    Math.min(Math.floor(Math.min(w, h) * 0.2), Math.round(bandWidthPx * 0.4)),
  );
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      const onBorder = x < margin || y < margin || x >= w - margin || y >= h - margin;
      if (onBorder && dist[i] < highThresh) {
        trimap[i] = 0;
      } else if (dist[i] <= lowThresh) {
        trimap[i] = 0;
      } else if (dist[i] >= highThresh && rgba[i * 4 + 3] >= 245) {
        trimap[i] = 2;
      } else {
        trimap[i] = 1;
      }
    }
  }
  return trimap;
}

function resampleSourcePlate(src: AlphaMattingSourceInput, bandWidthPx: number): WorkingPlate {
  const scale =
    src.width * src.height > ALPHA_MATTING_MAX_SOURCE_PIXELS ||
    Math.max(src.width, src.height) > ALPHA_MATTING_PREVIEW_MAX_SIDE
      ? Math.min(
          ALPHA_MATTING_PREVIEW_MAX_SIDE / Math.max(src.width, src.height),
          Math.sqrt(ALPHA_MATTING_MAX_SOURCE_PIXELS / (src.width * src.height)),
        )
      : 1;
  const w = Math.max(4, Math.min(ALPHA_MATTING_PREVIEW_MAX_SIDE, Math.round(src.width * scale)));
  const h = Math.max(4, Math.min(ALPHA_MATTING_PREVIEW_MAX_SIDE, Math.round(src.height * scale)));
  const rgba = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y += 1) {
    const sy = ((y + 0.5) / h) * src.height - 0.5;
    const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(src.height - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < w; x += 1) {
      const sx = ((x + 0.5) / w) * src.width - 0.5;
      const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(src.width - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));
      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;
      const out = (y * w + x) * 4;
      for (let c = 0; c < 4; c += 1) {
        const top = src.rgba[i00 + c] * (1 - fx) + src.rgba[i10 + c] * fx;
        const bot = src.rgba[i01 + c] * (1 - fx) + src.rgba[i11 + c] * fx;
        rgba[out + c] = clampByte(top * (1 - fy) + bot * fy);
      }
    }
  }

  // Estimate background color from outer border average
  let br = 0;
  let bg = 0;
  let bb = 0;
  let bCount = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        const p = (y * w + x) * 4;
        br += rgba[p];
        bg += rgba[p + 1];
        bb += rgba[p + 2];
        bCount += 1;
      }
    }
  }
  const bgRgb: [number, number, number] =
    bCount > 0
      ? [Math.round(br / bCount), Math.round(bg / bCount), Math.round(bb / bCount)]
      : [240, 240, 240];
  const spillMode: "green" | "magenta" | "neutral" =
    bgRgb[1] - Math.max(bgRgb[0], bgRgb[2]) > 40
      ? "green"
      : Math.min(bgRgb[0], bgRgb[2]) - bgRgb[1] > 40
        ? "magenta"
        : "neutral";
  const trimap = buildTrimapFromSource(rgba, w, h, bgRgb, bandWidthPx);

  return {
    width: w,
    height: h,
    sourceKind: "live_photo",
    rgba,
    trueAlpha: null,
    trueFgRgb: null,
    trimap,
    bgRgb,
    spillMode,
  };
}

function buildSyntheticPlate(sampleId: AlphaMattingSampleId, bandWidthPx: number): WorkingPlate {
  const w = PLATE_W;
  const h = PLATE_H;
  const count = w * h;
  const rgba = new Uint8ClampedArray(count * 4);
  const trueAlpha = new Float32Array(count);
  const trueFgRgb = new Float32Array(count * 3);
  const trimap = new Uint8Array(count);

  const bgPalette: Readonly<Record<AlphaMattingSampleId, readonly [number, number, number]>> = {
    portrait_hair: [212, 224, 238],
    soft_fur: [42, 118, 116],
    sheer_veil: [38, 46, 62],
    greenscreen_decontam: [16, 198, 78],
    magenta_rim_spill: [218, 42, 168],
    glass_product: [224, 212, 196],
  };
  const spillMap: Readonly<Record<AlphaMattingSampleId, "green" | "magenta" | "neutral">> = {
    portrait_hair: "neutral",
    soft_fur: "neutral",
    sheer_veil: "neutral",
    greenscreen_decontam: "green",
    magenta_rim_spill: "magenta",
    glass_product: "neutral",
  };
  const bgRgb = bgPalette[sampleId];
  const spillMode = spillMap[sampleId];
  const cx = w * 0.5;
  const cy = h * 0.52;
  const bandNorm = Math.max(0.06, Math.min(0.45, bandWidthPx / 28));

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      const dx = (x - cx) / (w * 0.28);
      const dy = (y - cy) / (h * 0.36);
      const r = Math.hypot(dx, dy);
      const theta = Math.atan2(dy, dx);

      let alpha = 0;
      let fr = 120;
      let fg = 90;
      let fb = 72;

      if (sampleId === "portrait_hair") {
        const strand = 0.22 * Math.sin(theta * 11) + 0.12 * Math.cos(theta * 19 + r * 3);
        const coreR = 0.62;
        const outerR = 0.96 + Math.max(0, strand);
        if (r <= coreR) alpha = 1;
        else if (r >= outerR) alpha = 0;
        else alpha = clampFinite(1 - (r - coreR) / Math.max(0.08, outerR - coreR), 0, 1, 0);
        // Warm skin center, rich dark-brown hair strands
        if (r < 0.42 && dy > -0.1) {
          fr = 216;
          fg = 172;
          fb = 144;
        } else {
          fr = 62 + Math.round(16 * Math.sin(theta * 7));
          fg = 44 + Math.round(10 * Math.cos(theta * 9));
          fb = 36;
        }
      } else if (sampleId === "soft_fur") {
        const tuft = 0.28 * Math.abs(Math.sin(theta * 9)) ** 0.7;
        const coreR = 0.56;
        const outerR = 0.9 + tuft;
        if (r <= coreR) alpha = 1;
        else if (r >= outerR) alpha = 0;
        else
          alpha = clampFinite((1 - (r - coreR) / Math.max(0.08, outerR - coreR)) ** 1.3, 0, 1, 0);
        fr = 196 - Math.round(45 * r);
        fg = 148 - Math.round(32 * r);
        fb = 88 - Math.round(20 * r);
      } else if (sampleId === "sheer_veil") {
        const weave = 0.5 + 0.5 * Math.sin(x * 1.4) * Math.sin(y * 1.4);
        const coreR = 0.34;
        const outerR = 1.15;
        if (r <= coreR) alpha = 1;
        else if (r >= outerR) alpha = 0;
        else {
          const base = 1 - (r - coreR) / (outerR - coreR);
          alpha = clampFinite(base * (0.28 + 0.52 * weave), 0, 0.92, 0.4);
        }
        fr = 238;
        fg = 236;
        fb = 246;
      } else if (sampleId === "greenscreen_decontam") {
        const hairWave = 0.18 * Math.sin(theta * 13);
        const coreR = 0.58;
        const outerR = 0.98 + Math.max(0, hairWave);
        if (r <= coreR) alpha = 1;
        else if (r >= outerR) alpha = 0;
        else alpha = clampFinite(1 - (r - coreR) / Math.max(0.08, outerR - coreR), 0, 1, 0);
        fr = 188 - Math.round(70 * Math.max(0, r - 0.35));
        fg = 112 - Math.round(42 * Math.max(0, r - 0.35));
        fb = 88 - Math.round(30 * Math.max(0, r - 0.35));
      } else if (sampleId === "magenta_rim_spill") {
        const rimWave = 0.14 * Math.cos(theta * 10);
        const coreR = 0.6;
        const outerR = 0.96 + Math.max(0, rimWave);
        if (r <= coreR) alpha = 1;
        else if (r >= outerR) alpha = 0;
        else alpha = clampFinite(1 - (r - coreR) / Math.max(0.08, outerR - coreR), 0, 1, 0);
        fr = 54 + Math.round(28 * (1 - Math.min(1, r)));
        fg = 62 + Math.round(22 * (1 - Math.min(1, r)));
        fb = 78 + Math.round(30 * (1 - Math.min(1, r)));
      } else {
        // glass_product: bottle silhouette with translucent body & bright specular edges
        const inNeck = Math.abs(dx) < 0.24 && dy > -1.05 && dy <= -0.35;
        const inBody = Math.abs(dx) < 0.58 && dy > -0.35 && dy < 0.95;
        const edgeDist = inNeck
          ? 0.24 - Math.abs(dx)
          : inBody
            ? Math.min(0.58 - Math.abs(dx), 0.95 - dy)
            : -1;
        if (edgeDist >= 0) {
          const isRim = edgeDist < 0.14;
          const isSpec = Math.abs(dx + 0.24) < 0.12 && dy > -0.25 && dy < 0.85;
          alpha = isSpec ? 1 : isRim ? 0.82 : 0.42;
          fr = isSpec ? 250 : 62;
          fg = isSpec ? 252 : 124;
          fb = isSpec ? 255 : 178;
        } else {
          alpha = 0;
          fr = 62;
          fg = 124;
          fb = 178;
        }
      }

      trueAlpha[i] = alpha;
      trueFgRgb[i * 3] = fr;
      trueFgRgb[i * 3 + 1] = fg;
      trueFgRgb[i * 3 + 2] = fb;

      // Inject realistic spill on semi-transparent boundary pixels
      const spillAmt =
        alpha > 0 && alpha < 1
          ? sampleId === "greenscreen_decontam"
            ? (1 - alpha) * 0.72
            : sampleId === "magenta_rim_spill"
              ? (1 - alpha) * 0.7
              : (1 - alpha) * 0.25
          : 0;
      const effFr = fr * (1 - spillAmt) + bgRgb[0] * spillAmt;
      const effFg = fg * (1 - spillAmt) + bgRgb[1] * spillAmt;
      const effFb = fb * (1 - spillAmt) + bgRgb[2] * spillAmt;

      const compR = effFr * alpha + bgRgb[0] * (1 - alpha);
      const compG = effFg * alpha + bgRgb[1] * (1 - alpha);
      const compB = effFb * alpha + bgRgb[2] * (1 - alpha);

      const p = i * 4;
      rgba[p] = clampByte(compR);
      rgba[p + 1] = clampByte(compG);
      rgba[p + 2] = clampByte(compB);
      rgba[p + 3] = 255;

      // Trimap responds to trimapBandWidthPx
      const fgCut = Math.max(0.18, 0.56 - bandNorm * 0.65);
      const bgCut = Math.min(1.38, 0.92 + bandNorm * 0.85);
      if (sampleId === "glass_product") {
        if (alpha >= 0.99) trimap[i] = 2;
        else if (alpha <= 0.01 && (Math.abs(dx) > 0.72 || dy < -1.12 || dy > 1.05)) trimap[i] = 0;
        else trimap[i] = 1;
      } else if (alpha >= 0.99 && r < fgCut + 0.14) trimap[i] = 2;
      else if (alpha <= 0.01 && r > bgCut - 0.1) trimap[i] = 0;
      else trimap[i] = 1;
    }
  }

  return {
    width: w,
    height: h,
    sourceKind: "synthetic_plate",
    rgba,
    trueAlpha,
    trueFgRgb,
    trimap,
    bgRgb,
    spillMode,
  };
}

// ---------------------------------------------------------------------------
// 2D Integral-Image (Summed-Area Table) Box Filter & Guided Filter
// ---------------------------------------------------------------------------

function boxFilter2D(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return new Float32Array(src);
  const satW = w + 1;
  const sat = new Float64Array((w + 1) * (h + 1));

  for (let y = 0; y < h; y += 1) {
    let rowSum = 0;
    const rowOff = (y + 1) * satW;
    const prevOff = y * satW;
    const srcOff = y * w;
    for (let x = 0; x < w; x += 1) {
      rowSum += src[srcOff + x];
      sat[rowOff + x + 1] = sat[prevOff + x + 1] + rowSum;
    }
  }

  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r) + 1;
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r) + 1;
      const area = (x1 - x0) * (y1 - y0);
      const sum =
        sat[y1 * satW + x1] - sat[y0 * satW + x1] - sat[y1 * satW + x0] + sat[y0 * satW + x0];
      out[y * w + x] = area > 0 ? sum / area : 0;
    }
  }
  return out;
}

function guidedFilterPass(
  guide: Float32Array,
  input: Float32Array,
  w: number,
  h: number,
  radius: number,
  eps: number,
): Float32Array {
  const count = w * h;
  const ip = new Float32Array(count);
  const ii = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const g = guide[i];
    ip[i] = g * input[i];
    ii[i] = g * g;
  }
  const meanI = boxFilter2D(guide, w, h, radius);
  const meanP = boxFilter2D(input, w, h, radius);
  const meanIp = boxFilter2D(ip, w, h, radius);
  const meanIi = boxFilter2D(ii, w, h, radius);

  const a = new Float32Array(count);
  const b = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const covIp = meanIp[i] - meanI[i] * meanP[i];
    const varI = Math.max(0, meanIi[i] - meanI[i] * meanI[i]);
    const ai = covIp / (varI + eps);
    a[i] = ai;
    b[i] = meanP[i] - ai * meanI[i];
  }
  const meanA = boxFilter2D(a, w, h, radius);
  const meanB = boxFilter2D(b, w, h, radius);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = clampFinite(meanA[i] * guide[i] + meanB[i], 0, 1, input[i]);
  }
  return out;
}

function measurePixelSpill(
  r: number,
  g: number,
  b: number,
  bgRgb: readonly [number, number, number],
  spillMode: "green" | "magenta" | "neutral",
): number {
  if (spillMode === "green") {
    return Math.max(0, g - Math.max(r, b));
  }
  if (spillMode === "magenta") {
    return Math.max(0, Math.min(r, b) - g);
  }
  const dFgBg = Math.hypot(bgRgb[0] - 128, bgRgb[1] - 128, bgRgb[2] - 128);
  if (dFgBg < 1) return 0;
  // Color similarity toward border background chroma
  const bgL = (bgRgb[0] + bgRgb[1] + bgRgb[2]) / 3;
  const pxL = (r + g + b) / 3;
  return Math.max(
    0,
    30 -
      Math.hypot(
        r - pxL - (bgRgb[0] - bgL),
        g - pxL - (bgRgb[1] - bgL),
        b - pxL - (bgRgb[2] - bgL),
      ) *
        0.4,
  );
}

function hexFromRgb(r: number, g: number, b: number): string {
  const h = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function compositePixelToHex(
  r: number,
  g: number,
  b: number,
  aByte: number,
  x: number,
  y: number,
  viewMode: AlphaMattingViewMode,
): string {
  if (viewMode === "alpha_matte") {
    return hexFromRgb(aByte, aByte, aByte);
  }
  const a = aByte / 255;
  if (viewMode === "red_overlay") {
    // Original-ish tint with strong red mask on transparent regions
    const ov = 1 - a;
    return hexFromRgb(r * a + 220 * ov, g * a + 38 * ov, b * a + 38 * ov);
  }
  let br = 30;
  let bg = 32;
  let bb = 38;
  if (viewMode === "checkerboard") {
    const dark = ((x >> 1) + (y >> 1)) % 2 === 0;
    br = dark ? 44 : 68;
    bg = dark ? 47 : 72;
    bb = dark ? 54 : 80;
  } else if (viewMode === "on_black") {
    br = 12;
    bg = 13;
    bb = 16;
  } else if (viewMode === "on_white") {
    br = 246;
    bg = 248;
    bb = 252;
  } else if (viewMode === "on_navy") {
    br = 20;
    bg = 34;
    bb = 66;
  }
  return hexFromRgb(r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a));
}

function compressRowsToSpans(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  viewMode: AlphaMattingViewMode,
): AlphaMattingSpan[] {
  const spans: AlphaMattingSpan[] = [];
  for (let y = 0; y < h; y += 1) {
    let runStart = 0;
    let runColor = compositePixelToHex(
      rgba[y * w * 4],
      rgba[y * w * 4 + 1],
      rgba[y * w * 4 + 2],
      rgba[y * w * 4 + 3],
      0,
      y,
      viewMode,
    );
    for (let x = 1; x < w; x += 1) {
      const p = (y * w + x) * 4;
      const color = compositePixelToHex(
        rgba[p],
        rgba[p + 1],
        rgba[p + 2],
        rgba[p + 3],
        x,
        y,
        viewMode,
      );
      if (color !== runColor) {
        spans.push({ x: runStart, y, w: x - runStart, fill: runColor });
        runStart = x;
        runColor = color;
      }
    }
    spans.push({ x: runStart, y, w: w - runStart, fill: runColor });
  }
  return spans;
}

export function evaluateAlphaMattingPreview(
  config: AlphaMattingConfig,
  sourceInput?: AlphaMattingSourceInput | null,
): AlphaMattingEvalResult {
  const safeCfg = validateAlphaMattingConfig(config).ok
    ? config
    : createDefaultAlphaMattingConfig();
  const useLive = safeCfg.useSourceImage && isValidSourceInput(sourceInput);
  const plate = useLive
    ? resampleSourcePlate(sourceInput as AlphaMattingSourceInput, safeCfg.trimapBandWidthPx)
    : buildSyntheticPlate(safeCfg.sampleId, safeCfg.trimapBandWidthPx);

  const w = plate.width;
  const h = plate.height;
  const count = w * h;
  const [bgR, bgG, bgB] = plate.bgRgb;

  // Estimate mean definite foreground color for initial projection
  let fgSumR = 0;
  let fgSumG = 0;
  let fgSumB = 0;
  let fgCount = 0;
  for (let i = 0; i < count; i += 1) {
    if (plate.trimap[i] === 2) {
      const p = i * 4;
      fgSumR += plate.rgba[p];
      fgSumG += plate.rgba[p + 1];
      fgSumB += plate.rgba[p + 2];
      fgCount += 1;
    }
  }
  const fgR = fgCount > 0 ? fgSumR / fgCount : 255 - bgR;
  const fgG = fgCount > 0 ? fgSumG / fgCount : 255 - bgG;
  const fgB = fgCount > 0 ? fgSumB / fgCount : 255 - bgB;

  const dirR = fgR - bgR;
  const dirG = fgG - bgG;
  const dirB = fgB - bgB;
  const dirNorm2 = Math.max(1, dirR * dirR + dirG * dirG + dirB * dirB);

  const guide = new Float32Array(count);
  const coarseAlpha = new Float32Array(count);
  const beforeAlphaFloat = new Float32Array(count);
  const beforeRgba = new Uint8ClampedArray(count * 4);

  for (let i = 0; i < count; i += 1) {
    const p = i * 4;
    const r = plate.rgba[p];
    const g = plate.rgba[p + 1];
    const b = plate.rgba[p + 2];
    guide[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

    const proj = clampFinite(
      ((r - bgR) * dirR + (g - bgG) * dirG + (b - bgB) * dirB) / dirNorm2,
      0,
      1,
      0.5,
    );
    const tri = plate.trimap[i];
    if (tri === 2) coarseAlpha[i] = 1;
    else if (tri === 0) coarseAlpha[i] = 0;
    else coarseAlpha[i] = proj;

    // "Before" naive binary cutout
    const hardA = proj >= 0.52 ? 1 : 0;
    beforeAlphaFloat[i] = hardA;
    if (hardA === 0) {
      beforeRgba[p] = 0;
      beforeRgba[p + 1] = 0;
      beforeRgba[p + 2] = 0;
      beforeRgba[p + 3] = 0;
    } else {
      beforeRgba[p] = r;
      beforeRgba[p + 1] = g;
      beforeRgba[p + 2] = b;
      beforeRgba[p + 3] = 255;
    }
  }

  // Iterative 2D integral-image guided filter with hard trimap constraints
  const eps = 10 ** safeCfg.epsilonExp;
  let alpha: Float32Array<ArrayBufferLike> = new Float32Array(coarseAlpha);
  for (let it = 0; it < safeCfg.iterations; it += 1) {
    alpha = guidedFilterPass(guide, alpha, w, h, safeCfg.radiusPx, eps);
    for (let i = 0; i < count; i += 1) {
      if (plate.trimap[i] === 2) alpha[i] = 1;
      else if (plate.trimap[i] === 0) alpha[i] = 0;
    }
  }

  // Feather pass in unknown band
  if (safeCfg.featherPx > 0) {
    const feathered = boxFilter2D(alpha, w, h, Math.max(1, Math.round(safeCfg.featherPx * 0.5)));
    const mix = Math.min(1, safeCfg.featherPx / 6);
    for (let i = 0; i < count; i += 1) {
      if (plate.trimap[i] === 1) {
        alpha[i] = clampFinite(alpha[i] * (1 - mix) + feathered[i] * mix, 0, 1, alpha[i]);
      }
    }
  }

  // Edge shift (monotonic bias in unknown band) + contrast boost
  const shift = safeCfg.edgeShiftPct / 200; // [-0.5, +0.5]
  const contrastGain = 1 + (safeCfg.contrastBoostPct / 100) * 3.2;
  for (let i = 0; i < count; i += 1) {
    if (plate.trimap[i] === 1) {
      let a = clampFinite(alpha[i] + shift, 0, 1, alpha[i]);
      if (safeCfg.contrastBoostPct > 0) {
        a = clampFinite((a - 0.5) * contrastGain + 0.5, 0, 1, a);
      }
      alpha[i] = a;
    }
  }

  // Foreground decontamination + straight alpha normalization
  const outputRgba = new Uint8ClampedArray(count * 4);
  const decontam = safeCfg.decontaminateStrengthPct / 100;
  let semiTransparentPixels = 0;
  let fgPx = 0;
  let bgPx = 0;
  let unknownAlphaSum = 0;
  let unknownCount = 0;
  let rawSpillSum = 0;
  let cleanSpillSum = 0;
  let psnrMseSum = 0;
  let gradSum = 0;
  let gradCount = 0;

  for (let i = 0; i < count; i += 1) {
    const p = i * 4;
    const origR = plate.rgba[p];
    const origG = plate.rgba[p + 1];
    const origB = plate.rgba[p + 2];
    const tri = plate.trimap[i];
    const a = tri === 2 ? 1 : tri === 0 ? 0 : alpha[i];
    const aByte = clampByte(a * 255);

    if (tri === 1) {
      unknownAlphaSum += a;
      unknownCount += 1;
    }

    if (aByte === 0) {
      // Straight Alpha zero normalization
      outputRgba[p] = 0;
      outputRgba[p + 1] = 0;
      outputRgba[p + 2] = 0;
      outputRgba[p + 3] = 0;
      bgPx += 1;
    } else if (tri === 2) {
      // Definite foreground interior strictly non-destructive
      outputRgba[p] = origR;
      outputRgba[p + 1] = origG;
      outputRgba[p + 2] = origB;
      outputRgba[p + 3] = 255;
      fgPx += 1;
    } else {
      if (aByte < 255) semiTransparentPixels += 1;
      else fgPx += 1;

      const spillBefore = measurePixelSpill(origR, origG, origB, plate.bgRgb, plate.spillMode);
      rawSpillSum += spillBefore;

      let outR = origR;
      let outG = origG;
      let outB = origB;
      if (decontam > 0 && aByte < 255) {
        // Inverse matte unmix + targeted spill suppression
        const invDenom = Math.max(0.18, a);
        const unmixR = clampByte((origR - (1 - a) * bgR) / invDenom);
        const unmixG = clampByte((origG - (1 - a) * bgG) / invDenom);
        const unmixB = clampByte((origB - (1 - a) * bgB) / invDenom);
        let supR = unmixR;
        let supG = unmixG;
        let supB = unmixB;
        if (plate.spillMode === "green") {
          const cap = Math.max(supR, supB);
          if (supG > cap) supG = Math.round(cap * 0.92 + supG * 0.08);
        } else if (plate.spillMode === "magenta") {
          const cap = Math.min(255, Math.max(0, supG + 14));
          if (supR > cap && supB > cap) {
            supR = Math.round(cap * 0.8 + supR * 0.2);
            supB = Math.round(cap * 0.8 + supB * 0.2);
          }
        }
        outR = clampByte(origR * (1 - decontam) + supR * decontam);
        outG = clampByte(origG * (1 - decontam) + supG * decontam);
        outB = clampByte(origB * (1 - decontam) + supB * decontam);
      }

      const spillAfter = measurePixelSpill(outR, outG, outB, plate.bgRgb, plate.spillMode);
      cleanSpillSum += spillAfter;

      outputRgba[p] = outR;
      outputRgba[p + 1] = outG;
      outputRgba[p + 2] = outB;
      outputRgba[p + 3] = aByte;
    }

    if (plate.trueAlpha) {
      const diffA = a - plate.trueAlpha[i];
      psnrMseSum += diffA * diffA;
    }
  }

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w - 1; x += 1) {
      const i = y * w + x;
      if (plate.trimap[i] === 1 || plate.trimap[i + 1] === 1) {
        gradSum += Math.abs(alpha[i + 1] - alpha[i]);
        gradCount += 1;
      }
    }
  }

  const spillReductionPct =
    decontam === 0 || rawSpillSum <= 1e-6
      ? 0
      : roundTo(clampFinite(((rawSpillSum - cleanSpillSum) / rawSpillSum) * 100, 0, 100, 0), 1);

  const edgeSmoothnessScore =
    gradCount > 0 ? roundTo(clampFinite((1 - gradSum / gradCount) * 100, 0, 100, 0), 1) : 100;
  const meanUnknownAlpha =
    unknownCount > 0 ? roundTo(clampFinite(unknownAlphaSum / unknownCount, 0, 1, 0), 4) : 0;

  let estimatedPsnrDb: number | null = null;
  if (plate.trueAlpha) {
    const mse = psnrMseSum / count;
    estimatedPsnrDb = mse <= 1e-10 ? 60 : roundTo(Math.min(60, 10 * Math.log10(1 / mse)), 2);
  }

  // Horizontal center-row alpha profile for the profile curve chart
  const midY = Math.floor(h * 0.5);
  const beforeProfile: number[] = [];
  const afterProfile: number[] = [];
  for (let x = 0; x < w; x += 1) {
    const i = midY * w + x;
    beforeProfile.push(roundTo(beforeAlphaFloat[i], 3));
    afterProfile.push(roundTo(outputRgba[i * 4 + 3] / 255, 3));
  }

  return {
    width: w,
    height: h,
    sourceKind: plate.sourceKind,
    sampleId: safeCfg.sampleId,
    viewMode: safeCfg.viewMode,
    wipePositionPct: safeCfg.wipePositionPct,
    bgRgb: plate.bgRgb,
    outputRgba,
    beforeRgba,
    alphaFloat: alpha,
    beforeAlphaFloat,
    trimap: plate.trimap,
    metrics: {
      semiTransparentPixels,
      definiteFgPct: roundTo((fgPx / count) * 100, 1),
      definiteBgPct: roundTo((bgPx / count) * 100, 1),
      spillReductionPct,
      edgeSmoothnessScore,
      meanUnknownAlpha,
      estimatedPsnrDb,
    },
    beforeProfile,
    afterProfile,
    beforeSpans: compressRowsToSpans(beforeRgba, w, h, safeCfg.viewMode),
    afterSpans: compressRowsToSpans(outputRgba, w, h, safeCfg.viewMode),
  };
}

// ---------------------------------------------------------------------------
// Exporters (JSON / CSV / Markdown / SVG) & Security Defenses
// ---------------------------------------------------------------------------

const MARKER_PATH_REMOVED = "[ローカルパス除去]";
const MARKER_SCHEME_BLOCKED = "[危険スキーム遮断]";

const SINGLE_PASS_LOCAL_PATH_RE =
  /https?:\/\/[^\s"'<>|)\]、。，．」』）]+|file:\/\/(?:localhost)?\/[^\s"'<>|)\]、。，．」』）]+|\\\\[A-Za-z0-9._-]+\\[^\s"'<>|)\]、。，．」』）]+|(?<![A-Za-z0-9_])[A-Za-z]:(?:\\|\/(?!\/))(?:[^\\\s"'<>|)\]、。，．」』）]+(?:\\|\/))*[^\\\s"'<>|)\]、。，．」』）]*|(?<!\w)\/(?:Users|home|private\/var|var\/folders|tmp|opt|etc|mnt|media|Volumes)\/[^\s"'<>|)\]、。，．」』）]+/gi;

export function redactAmLocalPathsSinglePass(text: string): string {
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
    // Do NOT skip \t (0x09) or \r (0x0d) — always trigger formula neutralization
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

export function escapeAmCsvCell(raw: string): string {
  const noBom = raw.replace(/\uFEFF/g, "");
  const isPlainNumber = /^-?\d+(?:\.\d+)?$/.test(noBom);
  const safe = !isPlainNumber && hasCsvFormulaPrefix(raw) ? `'${noBom}` : noBom;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const MD_NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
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

const MD_DANGEROUS_SCHEME_TEST_RE = /(?:javascript|vbscript|data|file):/i;
const MD_ENTITY_RE = /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|colon|tab|newline|nbsp));?/gi;

function decodeMdEntitiesAndStripInvisible(raw: string): { decoded: string; changed: boolean } {
  let changed = false;
  const decoded = raw.replace(MD_ENTITY_RE, (_m, dec: string, hex: string, named: string) => {
    changed = true;
    if (dec) {
      const cp = Number.parseInt(dec, 10);
      if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
        return String.fromCodePoint(cp);
      }
      return "";
    }
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
        return String.fromCodePoint(cp);
      }
      return "";
    }
    if (named) {
      return MD_NAMED_ENTITIES[named.toLowerCase()] ?? "";
    }
    return "";
  });
  let stripped = "";
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (isMarkdownInvisibleCode(code)) {
      if (code !== 0x20) changed = true;
      continue;
    }
    stripped += decoded[i];
  }
  return { decoded: stripped, changed };
}

const MD_ESCAPE_WITH_MARKERS_RE = /\[ローカルパス除去\]|\[危険スキーム遮断\]|[\\|<>[\]()`*_]/g;

export function escapeAmMarkdownCell(raw: string): string {
  // 1) Local path redaction first
  const noPaths = redactAmLocalPathsSinglePass(raw);
  // 2) Up to 8 passes of HTML entity decode + invisible/control char strip
  let probe = noPaths;
  let converged = false;
  for (let pass = 0; pass < 8; pass += 1) {
    const step = decodeMdEntitiesAndStripInvisible(probe);
    if (MD_DANGEROUS_SCHEME_TEST_RE.test(step.decoded)) {
      return MARKER_SCHEME_BLOCKED;
    }
    probe = step.decoded;
    if (!step.changed) {
      converged = true;
      break;
    }
  }
  // Fail-closed if non-convergent after 8 passes or scheme remains
  if (!converged || MD_DANGEROUS_SCHEME_TEST_RE.test(probe)) {
    return MARKER_SCHEME_BLOCKED;
  }
  // 3) Neutralize newlines & single-pass escape (without double-escaping markers)
  const oneLine = noPaths.replace(/[\r\n]+/g, " / ").replace(/\t/g, " ");
  return oneLine.replace(MD_ESCAPE_WITH_MARKERS_RE, (token) => {
    if (token === MARKER_PATH_REMOVED || token === MARKER_SCHEME_BLOCKED) {
      return token;
    }
    return `\\${token}`;
  });
}

function formatFiniteOrDash(v: number | null): string {
  return v !== null && Number.isFinite(v) ? String(normalizeZero(v)) : "—";
}

export function stripAmXmlControls(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) continue;
    // Strip lone surrogates for strict XML 1.0 safety
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < raw.length) {
        const next = raw.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += raw[i] + raw[i + 1];
          i += 1;
        }
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    out += raw[i];
  }
  return out;
}

export function escapeAmXml(raw: string): string {
  const clean = stripAmXmlControls(raw);
  let out = "";
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&#39;";
    else out += ch;
  }
  return out;
}

export function exportAlphaMattingJson(config: AlphaMattingConfig): string {
  const valid = validateAlphaMattingConfig(config);
  const safeCfg = valid.ok ? valid.value : createDefaultAlphaMattingConfig();
  return JSON.stringify(
    {
      format: ALPHA_MATTING_FORMAT,
      schemaVersion: ALPHA_MATTING_SCHEMA_VERSION,
      config: safeCfg,
    },
    null,
    2,
  );
}

const ALLOWED_PACK_KEYS = new Set<string>(["format", "schemaVersion", "config"]);

export function importAlphaMattingJson(rawJson: string): ValidationResult<AlphaMattingConfig> {
  const scanRes = scanStrictAmJson(rawJson, {
    maxBytes: ALPHA_MATTING_MAX_PACK_BYTES,
    maxNodes: ALPHA_MATTING_MAX_PACK_NODES,
    maxDepth: ALPHA_MATTING_MAX_DEPTH,
    rejectQuarantined: true,
  });
  if (!scanRes.ok) return scanRes;
  const root = scanRes.value;
  for (const key of Object.keys(root)) {
    if (!ALLOWED_PACK_KEYS.has(key)) {
      return { ok: false, error: `未知のトップレベルキー（${key}）が含まれています。` };
    }
  }
  if (root.format !== ALPHA_MATTING_FORMAT) {
    return { ok: false, error: "ファイル形式識別子が一致しません。" };
  }
  if (root.schemaVersion !== ALPHA_MATTING_SCHEMA_VERSION) {
    return { ok: false, error: "未対応のスキーマバージョンです。" };
  }
  return validateAlphaMattingConfig(root.config);
}

export function exportAlphaMattingCsv(
  config: AlphaMattingConfig,
  evalRes?: AlphaMattingEvalResult,
): string {
  const res = evalRes ?? evaluateAlphaMattingPreview(config);
  const rows: [string, string][] = [
    ["項目", "値"],
    ["ラベル", redactAmLocalPathsSinglePass(config.label)],
    ["被写体見本", ALPHA_MATTING_SAMPLE_LABELS[config.sampleId]],
    ["表示モード", ALPHA_MATTING_VIEW_MODE_LABELS[config.viewMode]],
    ["ガイド半径(px)", formatFiniteOrDash(config.radiusPx)],
    ["正則化指数(10^x)", formatFiniteOrDash(config.epsilonExp)],
    ["反復回数", formatFiniteOrDash(config.iterations)],
    ["トリマップ帯幅(px)", formatFiniteOrDash(config.trimapBandWidthPx)],
    ["境界シフト(%)", formatFiniteOrDash(config.edgeShiftPct)],
    ["フェザー(px)", formatFiniteOrDash(config.featherPx)],
    ["コントラスト強調(%)", formatFiniteOrDash(config.contrastBoostPct)],
    ["色かぶり除去強度(%)", formatFiniteOrDash(config.decontaminateStrengthPct)],
    ["前後分割ワイプ(%)", formatFiniteOrDash(config.wipePositionPct)],
    ["半透明境界画素数", formatFiniteOrDash(res.metrics.semiTransparentPixels)],
    ["確定前景比率(%)", formatFiniteOrDash(res.metrics.definiteFgPct)],
    ["確定背景比率(%)", formatFiniteOrDash(res.metrics.definiteBgPct)],
    ["色かぶり低減率(%)", formatFiniteOrDash(res.metrics.spillReductionPct)],
    ["エッジ滑らかさ", formatFiniteOrDash(res.metrics.edgeSmoothnessScore)],
    ["未知帯平均アルファ", formatFiniteOrDash(res.metrics.meanUnknownAlpha)],
    ["推定PSNR(dB)", formatFiniteOrDash(res.metrics.estimatedPsnrDb)],
  ];
  const body = rows.map(([k, v]) => `${escapeAmCsvCell(k)},${escapeAmCsvCell(v)}`).join("\r\n");
  return `\uFEFF${body}`;
}

export function exportAlphaMattingMarkdown(
  config: AlphaMattingConfig,
  evalRes?: AlphaMattingEvalResult,
): string {
  const res = evalRes ?? evaluateAlphaMattingPreview(config);
  const lines = [
    "# ガイド付きマット抽出・境界色かぶり除去 仕様書",
    "",
    "| 項目 | 値 |",
    "| --- | --- |",
    `| ラベル | ${escapeAmMarkdownCell(config.label)} |`,
    `| 被写体見本 | ${escapeAmMarkdownCell(ALPHA_MATTING_SAMPLE_LABELS[config.sampleId])} |`,
    `| 評価入力 | ${res.sourceKind === "live_photo" ? "実画像サンプル" : "決定論的テストプレート"} |`,
    `| 表示モード | ${escapeAmMarkdownCell(ALPHA_MATTING_VIEW_MODE_LABELS[config.viewMode])} |`,
    `| ガイド半径 | ${formatFiniteOrDash(config.radiusPx)} px |`,
    `| 正則化指数 | 10^${formatFiniteOrDash(config.epsilonExp)} |`,
    `| 反復回数 | ${formatFiniteOrDash(config.iterations)} 回 |`,
    `| トリマップ帯幅 | ${formatFiniteOrDash(config.trimapBandWidthPx)} px |`,
    `| 境界シフト | ${formatFiniteOrDash(config.edgeShiftPct)} % |`,
    `| フェザー | ${formatFiniteOrDash(config.featherPx)} px |`,
    `| コントラスト強調 | ${formatFiniteOrDash(config.contrastBoostPct)} % |`,
    `| 色かぶり除去強度 | ${formatFiniteOrDash(config.decontaminateStrengthPct)} % |`,
    `| 前後分割ワイプ | ${formatFiniteOrDash(config.wipePositionPct)} % |`,
    `| 半透明境界画素数 | ${formatFiniteOrDash(res.metrics.semiTransparentPixels)} px |`,
    `| 確定前景比率 | ${formatFiniteOrDash(res.metrics.definiteFgPct)} % |`,
    `| 確定背景比率 | ${formatFiniteOrDash(res.metrics.definiteBgPct)} % |`,
    `| 色かぶり低減率 | ${formatFiniteOrDash(res.metrics.spillReductionPct)} % |`,
    `| エッジ滑らかさ | ${formatFiniteOrDash(res.metrics.edgeSmoothnessScore)} |`,
    `| 未知帯平均アルファ | ${formatFiniteOrDash(res.metrics.meanUnknownAlpha)} |`,
    `| 推定PSNR | ${res.metrics.estimatedPsnrDb !== null && Number.isFinite(res.metrics.estimatedPsnrDb) ? `${formatFiniteOrDash(res.metrics.estimatedPsnrDb)} dB` : "—"} |`,
  ];
  return lines.join("\n");
}

export function exportAlphaMattingSvg(
  config: AlphaMattingConfig,
  evalRes?: AlphaMattingEvalResult,
): string {
  const res = evalRes ?? evaluateAlphaMattingPreview(config);
  const w = Math.max(1, Math.round(res.width));
  const h = Math.max(1, Math.round(res.height));
  const wipeX = roundTo((w * clampFinite(config.wipePositionPct, 0, 100, 50)) / 100, 2);
  const safeLabel = redactAmLocalPathsSinglePass(config.label);
  const titleText = escapeAmXml(
    `${safeLabel} - ${ALPHA_MATTING_SAMPLE_LABELS[config.sampleId]} (${ALPHA_MATTING_VIEW_MODE_LABELS[config.viewMode]})`,
  );
  // Clip spans directly to [0, wipeX] and [wipeX, w] so SVG has zero <defs>/<clipPath>/url()
  const beforeRects: string[] = [];
  for (const s of res.beforeSpans) {
    const x0 = Math.max(0, s.x);
    const x1 = Math.min(wipeX, s.x + s.w);
    const spanW = roundTo(x1 - x0, 2);
    if (spanW > 0) {
      beforeRects.push(
        `<rect x="${roundTo(x0, 2)}" y="${s.y}" width="${spanW}" height="1" fill="${s.fill}"/>`,
      );
    }
  }
  const afterRects: string[] = [];
  for (const s of res.afterSpans) {
    const x0 = Math.max(wipeX, s.x);
    const x1 = Math.min(w, s.x + s.w);
    const spanW = roundTo(x1 - x0, 2);
    if (spanW > 0) {
      afterRects.push(
        `<rect x="${roundTo(x0, 2)}" y="${s.y}" width="${spanW}" height="1" fill="${s.fill}"/>`,
      );
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w * 8}" height="${h * 8}">`,
    `<title>${titleText}</title>`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="#141518"/>`,
    `<g>${beforeRects.join("")}</g>`,
    `<g>${afterRects.join("")}</g>`,
    `<line x1="${wipeX}" y1="0" x2="${wipeX}" y2="${h}" stroke="#4b8df8" stroke-width="0.4"/>`,
    `</svg>`,
  ].join("");
}
