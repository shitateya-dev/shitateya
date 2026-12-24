export type CornerKey = "tl" | "tr" | "br" | "bl";

export interface CornerPinPoint {
  readonly x: number;
  readonly y: number;
}

export interface CornerPinQuad {
  readonly tl: CornerPinPoint;
  readonly tr: CornerPinPoint;
  readonly br: CornerPinPoint;
  readonly bl: CornerPinPoint;
}

export type QuadValidationKind =
  | "ok"
  | "non_finite"
  | "out_of_range"
  | "self_intersecting"
  | "collinear"
  | "inverted_winding"
  | "concave"
  | "area_too_small";

export interface QuadValidationResult {
  readonly valid: boolean;
  readonly kind: QuadValidationKind;
  readonly area: number;
  readonly message?: string;
}

export type HomographyMatrix3x3 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface HomographyResult {
  readonly h: HomographyMatrix3x3;
  readonly inverseH: HomographyMatrix3x3;
  readonly determinant: number;
  readonly conditionProxy: number;
}

export type PlanarEasing = "linear" | "ease_in" | "ease_out" | "ease_in_out" | "hold";

export interface PlanarKeyframe {
  readonly id: string;
  readonly timeMs: number;
  readonly seq: number;
  readonly quad: CornerPinQuad;
  readonly easing: PlanarEasing;
}

export type PlanarSurfaceColorToken = "blue" | "emerald" | "amber" | "purple" | "neutral";

export interface PlanarCompositeSettings {
  readonly enabled: boolean;
  readonly showGrid: boolean;
  readonly showHandles: boolean;
  readonly featherPx: number;
  readonly opacity: number;
  readonly glareDimming: number;
  readonly surfaceLabel: string;
  readonly surfaceColorToken: PlanarSurfaceColorToken;
  readonly compWidth: number;
  readonly compHeight: number;
  readonly fps: number;
}

export interface PlanarCornerPinState {
  readonly version: 1;
  readonly durationMs: number;
  readonly activePresetId: PlanarPresetId | null;
  readonly settings: PlanarCompositeSettings;
  readonly keyframes: readonly PlanarKeyframe[];
}

export interface PlanarSharePack {
  readonly format: "shitateya-planar-corner-pin-pack";
  readonly version: 1;
  readonly durationMs: number;
  readonly activePresetId: PlanarPresetId | null;
  readonly settings: PlanarCompositeSettings;
  readonly keyframes: readonly PlanarKeyframe[];
}

export type PlanarPresetId = "smartphone" | "billboard" | "laptop" | "poster" | "book_cover";

export interface PlanarPresetDefinition {
  readonly id: PlanarPresetId;
  readonly name: string;
  readonly note: string;
  readonly quad: CornerPinQuad;
  readonly settings: Partial<PlanarCompositeSettings>;
}

export interface EvaluatedPlanarFrame {
  readonly timeMs: number;
  readonly quad: CornerPinQuad;
  readonly validation: QuadValidationResult;
  readonly homography: HomographyResult | null;
  readonly prevKeyframeId: string;
  readonly nextKeyframeId: string | null;
  readonly held: boolean;
  readonly easing: PlanarEasing;
}

export interface PerspectiveGridLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly kind: "horizontal" | "vertical";
  readonly index: number;
}

export interface JsonSafetyLimits {
  readonly maxUtf8Bytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export interface ValidationResult<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: string;
}

export interface StorageScanResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly cleanScopeEntries: Map<string, string>;
  readonly quarantinedScopeKeys: Set<string>;
}

export const PLANAR_STORAGE_KEY = "shitateya:planarCornerPin:v1";
export const PLANAR_PACK_FORMAT = "shitateya-planar-corner-pin-pack" as const;
export const PLANAR_VERSION = 1 as const;

export const MAX_PLANAR_KEYFRAMES = 64;
export const MAX_PLANAR_HISTORY_STEPS = 50;
export const MIN_DURATION_MS = 100;
export const MAX_DURATION_MS = 600_000;
export const DEFAULT_DURATION_MS = 5000;

export const QUAD_MIN_AREA = 0.002;
export const QUAD_VERTEX_EPS = 1e-6;
export const QUAD_COLLINEAR_EPS = 1e-5;
export const HOMOGRAPHY_PIVOT_EPS = 1e-10;
export const HOMOGRAPHY_MAX_COND_PROXY = 1e8;
export const HOMOGRAPHY_DET_EPS = 1e-12;
export const HOMOGRAPHY_W_EPS = 1e-9;

export const FEATHER_MIN_PX = 0;
export const FEATHER_MAX_PX = 32;
export const OPACITY_MIN = 0;
export const OPACITY_MAX = 1;
export const GLARE_MIN = 0;
export const GLARE_MAX = 1;
export const MAX_SURFACE_LABEL_LEN = 48;
export const COMP_WIDTH_MIN = 64;
export const COMP_WIDTH_MAX = 7680;
export const COMP_HEIGHT_MIN = 64;
export const COMP_HEIGHT_MAX = 4320;
export const FPS_MIN = 1;
export const FPS_MAX = 120;

export const MAX_PACK_UTF8_BYTES = 1_048_576; // 1 MiB
export const MAX_PACK_NODES = 10_000;
export const MAX_PACK_DEPTH = 16;

export const MAX_STORAGE_UTF8_BYTES = 4_194_304; // 4 MiB
export const MAX_STORAGE_NODES = 100_000;
export const MAX_STORAGE_DEPTH = 16;

export const PACK_JSON_LIMITS: JsonSafetyLimits = {
  maxUtf8Bytes: MAX_PACK_UTF8_BYTES,
  maxNodes: MAX_PACK_NODES,
  maxDepth: MAX_PACK_DEPTH,
};

export const STORAGE_JSON_LIMITS: JsonSafetyLimits = {
  maxUtf8Bytes: MAX_STORAGE_UTF8_BYTES,
  maxNodes: MAX_STORAGE_NODES,
  maxDepth: MAX_STORAGE_DEPTH,
};

export const CORNER_KEYS: readonly CornerKey[] = ["tl", "tr", "br", "bl"];

export const CORNER_LABELS: Record<CornerKey, string> = {
  tl: "左上",
  tr: "右上",
  br: "右下",
  bl: "左下",
};

export const AE_CORNER_NAMES: Record<CornerKey, string> = {
  tl: "Upper Left",
  tr: "Upper Right",
  br: "Lower Right",
  bl: "Lower Left",
};

export const PLANAR_EASING_OPTIONS: readonly {
  readonly id: PlanarEasing;
  readonly label: string;
}[] = [
  { id: "linear", label: "線形" },
  { id: "ease_in", label: "イーズイン" },
  { id: "ease_out", label: "イーズアウト" },
  { id: "ease_in_out", label: "イーズインアウト" },
  { id: "hold", label: "ホールド" },
];

export const SURFACE_COLOR_OPTIONS: readonly {
  readonly id: PlanarSurfaceColorToken;
  readonly label: string;
  readonly cssBg: string;
  readonly cssBorder: string;
  readonly cssFg: string;
  readonly exportHexBg: string;
  readonly exportHexBorder: string;
  readonly exportHexFg: string;
}[] = [
  {
    id: "blue",
    label: "ブルー",
    cssBg: "var(--tone-blue-bg-strong)",
    cssBorder: "var(--tone-blue-border)",
    cssFg: "var(--tone-blue-fg)",
    exportHexBg: "#1e3a5f",
    exportHexBorder: "#4b8df8",
    exportHexFg: "#dbeafe",
  },
  {
    id: "emerald",
    label: "エメラルド",
    cssBg: "var(--tone-emerald-bg-strong)",
    cssBorder: "var(--tone-emerald-border)",
    cssFg: "var(--tone-emerald-fg)",
    exportHexBg: "#064e3b",
    exportHexBorder: "#10b981",
    exportHexFg: "#d1fae5",
  },
  {
    id: "amber",
    label: "アンバー",
    cssBg: "var(--tone-amber-bg-strong)",
    cssBorder: "var(--tone-amber-border)",
    cssFg: "var(--tone-amber-fg)",
    exportHexBg: "#78350f",
    exportHexBorder: "#f59e0b",
    exportHexFg: "#fef3c7",
  },
  {
    id: "purple",
    label: "パープル",
    cssBg: "var(--tone-purple-bg-strong)",
    cssBorder: "var(--tone-purple-border)",
    cssFg: "var(--tone-purple-fg)",
    exportHexBg: "#3b0764",
    exportHexBorder: "#a855f7",
    exportHexFg: "#f3e8ff",
  },
  {
    id: "neutral",
    label: "ニュートラル",
    cssBg: "var(--bg-active)",
    cssBorder: "var(--border-default)",
    cssFg: "var(--text-primary)",
    exportHexBg: "#2d333d",
    exportHexBorder: "#94a3b8",
    exportHexFg: "#f8fafc",
  },
];

export const PLANAR_BUILTIN_PRESETS: readonly PlanarPresetDefinition[] = [
  {
    id: "smartphone",
    name: "スマホ画面",
    note: "手持ち縦型スマホの斜め画面差し替え",
    quad: {
      tl: { x: 0.36, y: 0.14 },
      tr: { x: 0.61, y: 0.19 },
      br: { x: 0.56, y: 0.87 },
      bl: { x: 0.3, y: 0.81 },
    },
    settings: {
      surfaceLabel: "APP SCREEN",
      surfaceColorToken: "blue",
      featherPx: 2,
      opacity: 0.96,
      glareDimming: 0.18,
    },
  },
  {
    id: "billboard",
    name: "街頭看板",
    note: "広角で見上げた屋外ワイド看板",
    quad: {
      tl: { x: 0.11, y: 0.16 },
      tr: { x: 0.89, y: 0.08 },
      br: { x: 0.84, y: 0.62 },
      bl: { x: 0.16, y: 0.72 },
    },
    settings: {
      surfaceLabel: "BRAND BILLBOARD",
      surfaceColorToken: "amber",
      featherPx: 3,
      opacity: 0.94,
      glareDimming: 0.24,
    },
  },
  {
    id: "laptop",
    name: "ノートPCモニター",
    note: "デスク上の斜めノートPC画面",
    quad: {
      tl: { x: 0.22, y: 0.18 },
      tr: { x: 0.79, y: 0.13 },
      br: { x: 0.76, y: 0.74 },
      bl: { x: 0.2, y: 0.69 },
    },
    settings: {
      surfaceLabel: "DASHBOARD UI",
      surfaceColorToken: "emerald",
      featherPx: 2,
      opacity: 0.95,
      glareDimming: 0.2,
    },
  },
  {
    id: "poster",
    name: "壁面ポスター",
    note: "通路の壁に貼られた縦長ポスター",
    quad: {
      tl: { x: 0.29, y: 0.09 },
      tr: { x: 0.69, y: 0.15 },
      br: { x: 0.68, y: 0.9 },
      bl: { x: 0.27, y: 0.84 },
    },
    settings: {
      surfaceLabel: "EVENT POSTER",
      surfaceColorToken: "purple",
      featherPx: 4,
      opacity: 0.92,
      glareDimming: 0.15,
    },
  },
  {
    id: "book_cover",
    name: "本の表紙",
    note: "テーブルに斜め置きされた書籍カバー",
    quad: {
      tl: { x: 0.34, y: 0.2 },
      tr: { x: 0.81, y: 0.31 },
      br: { x: 0.66, y: 0.89 },
      bl: { x: 0.17, y: 0.72 },
    },
    settings: {
      surfaceLabel: "BOOK COVER",
      surfaceColorToken: "neutral",
      featherPx: 3,
      opacity: 0.93,
      glareDimming: 0.28,
    },
  },
];

const VALID_EASINGS = new Set<PlanarEasing>(PLANAR_EASING_OPTIONS.map((o) => o.id));
const VALID_COLORS = new Set<PlanarSurfaceColorToken>(SURFACE_COLOR_OPTIONS.map((o) => o.id));
const VALID_PRESETS = new Set<PlanarPresetId>(PLANAR_BUILTIN_PRESETS.map((p) => p.id));
const FORBIDDEN_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);
const QUARANTINE_KEY = "__quarantined";
const UTF8_ENCODER = new TextEncoder();

export function normalizeZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

export function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return normalizeZero(Math.min(max, Math.max(min, value)));
}

export function clampIntFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return normalizeZero(Math.min(max, Math.max(min, Math.round(value))));
}

export function getUtf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

export function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function stripXmlInvalidChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += text[i];
  }
  return out;
}

export function countCodePoints(text: string): number {
  return Array.from(text).length;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveSurfaceColorOption(token: PlanarSurfaceColorToken) {
  return SURFACE_COLOR_OPTIONS.find((o) => o.id === token) ?? SURFACE_COLOR_OPTIONS[0];
}

export function validateSurfaceLabel(raw: string): ValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "表面ラベルは文字列で入力してください。" };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "表面ラベルに不正な文字が含まれています。" };
  }
  if (hasControlChar(raw)) {
    return { ok: false, error: "表面ラベルに制御文字は使用できません。" };
  }
  const trimmed = raw.trim();
  if (countCodePoints(trimmed) > MAX_SURFACE_LABEL_LEN) {
    return { ok: false, error: `表面ラベルは最大${MAX_SURFACE_LABEL_LEN}文字までです。` };
  }
  return { ok: true, value: trimmed };
}

export function clonePoint(p: CornerPinPoint): CornerPinPoint {
  return { x: normalizeZero(p.x), y: normalizeZero(p.y) };
}

export function cloneQuad(q: CornerPinQuad): CornerPinQuad {
  return {
    tl: clonePoint(q.tl),
    tr: clonePoint(q.tr),
    br: clonePoint(q.br),
    bl: clonePoint(q.bl),
  };
}

export function cloneSettings(s: PlanarCompositeSettings): PlanarCompositeSettings {
  return { ...s };
}

export function cloneKeyframe(kf: PlanarKeyframe): PlanarKeyframe {
  return {
    id: kf.id,
    timeMs: normalizeZero(kf.timeMs),
    seq: kf.seq,
    quad: cloneQuad(kf.quad),
    easing: kf.easing,
  };
}

export function clonePlanarState(state: PlanarCornerPinState): PlanarCornerPinState {
  return {
    version: PLANAR_VERSION,
    durationMs: state.durationMs,
    activePresetId: state.activePresetId,
    settings: cloneSettings(state.settings),
    keyframes: state.keyframes.map(cloneKeyframe),
  };
}

export function quadsEqual(a: CornerPinQuad, b: CornerPinQuad): boolean {
  return (
    a.tl.x === b.tl.x &&
    a.tl.y === b.tl.y &&
    a.tr.x === b.tr.x &&
    a.tr.y === b.tr.y &&
    a.br.x === b.br.x &&
    a.br.y === b.br.y &&
    a.bl.x === b.bl.x &&
    a.bl.y === b.bl.y
  );
}

export function planarStatesEqual(a: PlanarCornerPinState, b: PlanarCornerPinState): boolean {
  if (a.durationMs !== b.durationMs || a.activePresetId !== b.activePresetId) return false;
  const sa = a.settings;
  const sb = b.settings;
  if (
    sa.enabled !== sb.enabled ||
    sa.showGrid !== sb.showGrid ||
    sa.showHandles !== sb.showHandles ||
    sa.featherPx !== sb.featherPx ||
    sa.opacity !== sb.opacity ||
    sa.glareDimming !== sb.glareDimming ||
    sa.surfaceLabel !== sb.surfaceLabel ||
    sa.surfaceColorToken !== sb.surfaceColorToken ||
    sa.compWidth !== sb.compWidth ||
    sa.compHeight !== sb.compHeight ||
    sa.fps !== sb.fps
  ) {
    return false;
  }
  if (a.keyframes.length !== b.keyframes.length) return false;
  for (let i = 0; i < a.keyframes.length; i += 1) {
    const ka = a.keyframes[i];
    const kb = b.keyframes[i];
    if (
      ka.id !== kb.id ||
      ka.timeMs !== kb.timeMs ||
      ka.seq !== kb.seq ||
      ka.easing !== kb.easing ||
      !quadsEqual(ka.quad, kb.quad)
    ) {
      return false;
    }
  }
  return true;
}

export function createDefaultSettings(): PlanarCompositeSettings {
  return {
    enabled: true,
    showGrid: true,
    showHandles: true,
    featherPx: 2,
    opacity: 0.95,
    glareDimming: 0.18,
    surfaceLabel: "REPLACED SCREEN",
    surfaceColorToken: "blue",
    compWidth: 1920,
    compHeight: 1080,
    fps: 30,
  };
}

export function createDefaultQuad(): CornerPinQuad {
  return cloneQuad(PLANAR_BUILTIN_PRESETS[0].quad);
}

export function createDefaultPlanarState(): PlanarCornerPinState {
  const preset = PLANAR_BUILTIN_PRESETS[0];
  return {
    version: PLANAR_VERSION,
    durationMs: DEFAULT_DURATION_MS,
    activePresetId: preset.id,
    settings: {
      ...createDefaultSettings(),
      ...preset.settings,
    },
    keyframes: [
      {
        id: "kf-0",
        timeMs: 0,
        seq: 0,
        quad: cloneQuad(preset.quad),
        easing: "linear",
      },
    ],
  };
}

export function buildScopeKey(
  projectId: string | null | undefined,
  clipId: string | null | undefined,
): string {
  const p = projectId && projectId.trim().length > 0 ? projectId.trim() : "__default__";
  const c = clipId && clipId.trim().length > 0 ? clipId.trim() : "__default__";
  return `${encodeURIComponent(p)}::${encodeURIComponent(c)}`;
}

// ---------- Geometry validation ----------

function cross2D(a: CornerPinPoint, b: CornerPinPoint, c: CornerPinPoint): number {
  return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
}

function orient2D(a: CornerPinPoint, b: CornerPinPoint, c: CornerPinPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function pointOnSegment(a: CornerPinPoint, b: CornerPinPoint, p: CornerPinPoint): boolean {
  return (
    p.x >= Math.min(a.x, b.x) - QUAD_VERTEX_EPS &&
    p.x <= Math.max(a.x, b.x) + QUAD_VERTEX_EPS &&
    p.y >= Math.min(a.y, b.y) - QUAD_VERTEX_EPS &&
    p.y <= Math.max(a.y, b.y) + QUAD_VERTEX_EPS
  );
}

function segmentsIntersect(
  a: CornerPinPoint,
  b: CornerPinPoint,
  c: CornerPinPoint,
  d: CornerPinPoint,
): boolean {
  const o1 = orient2D(a, b, c);
  const o2 = orient2D(a, b, d);
  const o3 = orient2D(c, d, a);
  const o4 = orient2D(c, d, b);

  const eps = 1e-12;
  if ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) {
    if ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps)) {
      return true;
    }
  }

  if (Math.abs(o1) <= eps && pointOnSegment(a, b, c)) return true;
  if (Math.abs(o2) <= eps && pointOnSegment(a, b, d)) return true;
  if (Math.abs(o3) <= eps && pointOnSegment(c, d, a)) return true;
  if (Math.abs(o4) <= eps && pointOnSegment(c, d, b)) return true;

  return false;
}

export function computeQuadArea(quad: CornerPinQuad): number {
  const pts = [quad.tl, quad.tr, quad.br, quad.bl];
  let sum = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

export function validateQuadGeometry(quad: CornerPinQuad): QuadValidationResult {
  const pts = [quad.tl, quad.tr, quad.br, quad.bl];

  // 1. Finite check
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return {
        valid: false,
        kind: "non_finite",
        area: 0,
        message: "四隅座標に無効な数値が含まれています。",
      };
    }
  }

  // 2. Range [0, 1] check
  for (const p of pts) {
    if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) {
      return {
        valid: false,
        kind: "out_of_range",
        area: 0,
        message: "四隅座標は 0.0〜1.0 の範囲内で指定してください。",
      };
    }
  }

  // 3a. Duplicate vertices / zero-length edges check (prevents degenerate intersection checks)
  for (let i = 0; i < 4; i += 1) {
    for (let j = i + 1; j < 4; j += 1) {
      const dist = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
      if (dist < QUAD_VERTEX_EPS) {
        return {
          valid: false,
          kind: "collinear",
          area: 0,
          message: "四隅の頂点が重なっています。各コーナーを離して配置してください。",
        };
      }
    }
  }

  // 3b. Self-intersection (opposite edge crossing or collinear overlap: bow-tie / twisted)
  if (
    segmentsIntersect(quad.tl, quad.tr, quad.br, quad.bl) ||
    segmentsIntersect(quad.tr, quad.br, quad.bl, quad.tl)
  ) {
    return {
      valid: false,
      kind: "self_intersecting",
      area: computeQuadArea(quad),
      message: "四隅が交差（蝶ネクタイ型）しています。左上→右上→右下→左下の順にしてください。",
    };
  }

  // 4. Collinearity check (unnormalized 2D cross product of consecutive triples)
  const crosses = [
    cross2D(pts[0], pts[1], pts[2]),
    cross2D(pts[1], pts[2], pts[3]),
    cross2D(pts[2], pts[3], pts[0]),
    cross2D(pts[3], pts[0], pts[1]),
  ];
  for (const c of crosses) {
    if (Math.abs(c) <= QUAD_COLLINEAR_EPS) {
      return {
        valid: false,
        kind: "collinear",
        area: computeQuadArea(quad),
        message: "3 点以上が同一直線上に並んでいます。四隅で凸四角形を作ってください。",
      };
    }
  }

  // 5. Winding check (screen coords: x right+, y down+ => CW positive, CCW negative/inverted)
  const allNeg = crosses.every((c) => c < 0);
  if (allNeg) {
    return {
      valid: false,
      kind: "inverted_winding",
      area: computeQuadArea(quad),
      message: "四隅が裏返っています。左上→右上→右下→左下の時計回り順に配置してください。",
    };
  }

  // 6. Concavity check (mixed signs)
  const allPos = crosses.every((c) => c > 0);
  if (!allPos) {
    return {
      valid: false,
      kind: "concave",
      area: computeQuadArea(quad),
      message: "四角形が内側に凹んでいます。すべての内角が 180° 未満になるよう調整してください。",
    };
  }

  // 7. Minimum area check
  const area = computeQuadArea(quad);
  if (!Number.isFinite(area) || area < QUAD_MIN_AREA) {
    return {
      valid: false,
      kind: "area_too_small",
      area: Number.isFinite(area) ? area : 0,
      message: "平面の面積が小さすぎます。四隅の間隔を広げてください。",
    };
  }

  return {
    valid: true,
    kind: "ok",
    area,
  };
}

// ---------- 3x3 Projective Homography ----------

function determinant3x3(h: HomographyMatrix3x3): number {
  return (
    h[0] * (h[4] * h[8] - h[5] * h[7]) -
    h[1] * (h[3] * h[8] - h[5] * h[6]) +
    h[2] * (h[3] * h[7] - h[4] * h[6])
  );
}

function invertMatrix3x3(h: HomographyMatrix3x3): HomographyMatrix3x3 | null {
  const det = determinant3x3(h);
  if (!Number.isFinite(det) || Math.abs(det) < HOMOGRAPHY_DET_EPS) return null;
  const invDet = 1 / det;
  const inv: HomographyMatrix3x3 = [
    (h[4] * h[8] - h[5] * h[7]) * invDet,
    (h[2] * h[7] - h[1] * h[8]) * invDet,
    (h[1] * h[5] - h[2] * h[4]) * invDet,
    (h[5] * h[6] - h[3] * h[8]) * invDet,
    (h[0] * h[8] - h[2] * h[6]) * invDet,
    (h[2] * h[3] - h[0] * h[5]) * invDet,
    (h[3] * h[7] - h[4] * h[6]) * invDet,
    (h[1] * h[6] - h[0] * h[7]) * invDet,
    (h[0] * h[4] - h[1] * h[3]) * invDet,
  ];
  return inv.every((v) => Number.isFinite(v)) ? inv : null;
}

/**
 * Solve 8x8 linear system A * x = b via Gaussian elimination with partial pivoting.
 */
function solveLinearSystem8x8(
  matrix: number[][],
  rhs: number[],
): { readonly solution: number[]; readonly conditionProxy: number } | null {
  const n = 8;
  const aug = matrix.map((row, idx) => [...row, rhs[idx]]);
  let maxPivot = 0;
  let minPivot = Number.POSITIVE_INFINITY;

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let pivotAbs = Math.abs(aug[col][col]);
    for (let r = col + 1; r < n; r += 1) {
      const candidate = Math.abs(aug[r][col]);
      if (candidate > pivotAbs) {
        pivotAbs = candidate;
        pivotRow = r;
      }
    }
    if (!Number.isFinite(pivotAbs) || pivotAbs < HOMOGRAPHY_PIVOT_EPS) {
      return null;
    }
    if (pivotAbs > maxPivot) maxPivot = pivotAbs;
    if (pivotAbs < minPivot) minPivot = pivotAbs;

    if (pivotRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivotRow];
      aug[pivotRow] = tmp;
    }

    const pivotVal = aug[col][col];
    for (let r = col + 1; r < n; r += 1) {
      const factor = aug[r][col] / pivotVal;
      if (!Number.isFinite(factor)) return null;
      aug[r][col] = 0;
      for (let c = col + 1; c <= n; c += 1) {
        aug[r][c] -= factor * aug[col][c];
      }
    }
  }

  const conditionProxy = minPivot > 0 ? maxPivot / minPivot : Number.POSITIVE_INFINITY;
  if (!Number.isFinite(conditionProxy) || conditionProxy > HOMOGRAPHY_MAX_COND_PROXY) {
    return null;
  }

  const sol = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r -= 1) {
    let sum = aug[r][n];
    for (let c = r + 1; c < n; c += 1) {
      sum -= aug[r][c] * sol[c];
    }
    const diag = aug[r][r];
    if (!Number.isFinite(diag) || Math.abs(diag) < HOMOGRAPHY_PIVOT_EPS) return null;
    const val = sum / diag;
    if (!Number.isFinite(val)) return null;
    sol[r] = normalizeZero(val);
  }

  return { solution: sol, conditionProxy };
}

export function computeUnitSquareToQuadHomography(quad: CornerPinQuad): HomographyResult | null {
  const validation = validateQuadGeometry(quad);
  if (!validation.valid) return null;

  const src: readonly CornerPinPoint[] = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
  const dst: readonly CornerPinPoint[] = [quad.tl, quad.tr, quad.br, quad.bl];

  const mat: number[][] = [];
  const rhs: number[] = [];

  for (let i = 0; i < 4; i += 1) {
    const u = src[i].x;
    const v = src[i].y;
    const x = dst[i].x;
    const y = dst[i].y;
    mat.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    rhs.push(x);
    mat.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    rhs.push(y);
  }

  const solved = solveLinearSystem8x8(mat, rhs);
  if (!solved) return null;

  const [h00, h01, h02, h10, h11, h12, h20, h21] = solved.solution;
  const h: HomographyMatrix3x3 = [h00, h01, h02, h10, h11, h12, h20, h21, 1];
  const det = determinant3x3(h);
  if (!Number.isFinite(det) || Math.abs(det) < HOMOGRAPHY_DET_EPS) return null;

  const inverseH = invertMatrix3x3(h);
  if (!inverseH) return null;

  return { h, inverseH, determinant: det, conditionProxy: solved.conditionProxy };
}

export function projectPoint(h: HomographyMatrix3x3, u: number, v: number): CornerPinPoint | null {
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  const w = h[6] * u + h[7] * v + h[8];
  if (!Number.isFinite(w) || Math.abs(w) < HOMOGRAPHY_W_EPS) return null;
  const x = (h[0] * u + h[1] * v + h[2]) / w;
  const y = (h[3] * u + h[4] * v + h[5]) / w;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: normalizeZero(x), y: normalizeZero(y) };
}

export function unprojectPoint(
  inverseH: HomographyMatrix3x3,
  x: number,
  y: number,
): CornerPinPoint | null {
  return projectPoint(inverseH, x, y);
}

/**
 * Convert normalized unit-square->quad homography H to CSS matrix3d() in pixel space.
 */
export function homographyToCssMatrix3d(
  h: HomographyMatrix3x3 | null,
  widthPx: number,
  heightPx: number,
): string | null {
  if (!h) return null;
  if (!Number.isFinite(widthPx) || !Number.isFinite(heightPx) || widthPx <= 0 || heightPx <= 0) {
    return null;
  }
  const h00 = h[0];
  const h01 = (h[1] * widthPx) / heightPx;
  const h02 = h[2] * widthPx;
  const h10 = (h[3] * heightPx) / widthPx;
  const h11 = h[4];
  const h12 = h[5] * heightPx;
  const h20 = h[6] / widthPx;
  const h21 = h[7] / heightPx;
  const h22 = h[8];

  const vals = [h00, h10, 0, h20, h01, h11, 0, h21, 0, 0, 1, 0, h02, h12, 0, h22];
  if (!vals.every((v) => Number.isFinite(v))) return null;

  const formatted = vals.map((v) => {
    const clean = normalizeZero(v);
    return Number(clean.toFixed(6)).toString();
  });
  return `matrix3d(${formatted.join(", ")})`;
}

export function buildPerspectiveGridLines(
  h: HomographyMatrix3x3,
  divisions = 4,
): readonly PerspectiveGridLine[] {
  const count = clampIntFinite(divisions, 1, 12, 4);
  const lines: PerspectiveGridLine[] = [];

  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    const hStart = projectPoint(h, 0, t);
    const hEnd = projectPoint(h, 1, t);
    if (hStart && hEnd) {
      lines.push({
        x1: hStart.x,
        y1: hStart.y,
        x2: hEnd.x,
        y2: hEnd.y,
        kind: "horizontal",
        index: i,
      });
    }
    const vStart = projectPoint(h, t, 0);
    const vEnd = projectPoint(h, t, 1);
    if (vStart && vEnd) {
      lines.push({
        x1: vStart.x,
        y1: vStart.y,
        x2: vEnd.x,
        y2: vEnd.y,
        kind: "vertical",
        index: i,
      });
    }
  }
  return lines;
}

// ---------- Keyframe sorting & interpolation ----------

export function sortKeyframesStable(keyframes: readonly PlanarKeyframe[]): PlanarKeyframe[] {
  return [...keyframes].map(cloneKeyframe).sort((a, b) => {
    if (a.timeMs !== b.timeMs) return a.timeMs - b.timeMs;
    return a.seq - b.seq;
  });
}

export function applyEasingCurve(uRaw: number, easing: PlanarEasing): number {
  const u = clampFinite(uRaw, 0, 1, 0);
  switch (easing) {
    case "hold":
      return 0;
    case "ease_in":
      return u * u;
    case "ease_out":
      return 1 - (1 - u) * (1 - u);
    case "ease_in_out":
      return u * u * (3 - 2 * u);
    default:
      return u;
  }
}

function lerpPoint(a: CornerPinPoint, b: CornerPinPoint, t: number): CornerPinPoint {
  return {
    x: normalizeZero(a.x + (b.x - a.x) * t),
    y: normalizeZero(a.y + (b.y - a.y) * t),
  };
}

function lerpQuad(a: CornerPinQuad, b: CornerPinQuad, t: number): CornerPinQuad {
  return {
    tl: lerpPoint(a.tl, b.tl, t),
    tr: lerpPoint(a.tr, b.tr, t),
    br: lerpPoint(a.br, b.br, t),
    bl: lerpPoint(a.bl, b.bl, t),
  };
}

export function evaluatePlanarStateAtTime(
  state: PlanarCornerPinState,
  queryTimeMs: number,
): EvaluatedPlanarFrame {
  const sorted = sortKeyframesStable(state.keyframes);
  const safeQuery = Number.isFinite(queryTimeMs)
    ? clampFinite(queryTimeMs, 0, state.durationMs, 0)
    : 0;

  if (sorted.length === 0) {
    const fallbackQuad = createDefaultQuad();
    const validation = validateQuadGeometry(fallbackQuad);
    return {
      timeMs: safeQuery,
      quad: fallbackQuad,
      validation,
      homography: computeUnitSquareToQuadHomography(fallbackQuad),
      prevKeyframeId: "",
      nextKeyframeId: null,
      held: true,
      easing: "hold",
    };
  }

  // Before first keyframe: clamp to first
  if (safeQuery < sorted[0].timeMs) {
    const q = cloneQuad(sorted[0].quad);
    const validation = validateQuadGeometry(q);
    return {
      timeMs: safeQuery,
      quad: q,
      validation,
      homography: validation.valid ? computeUnitSquareToQuadHomography(q) : null,
      prevKeyframeId: sorted[0].id,
      nextKeyframeId: sorted.length > 1 ? sorted[1].id : null,
      held: true,
      easing: sorted[0].easing,
    };
  }

  // Find last keyframe with timeMs <= safeQuery, and first with timeMs > safeQuery
  let prevIdx = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i].timeMs <= safeQuery) {
      prevIdx = i;
    } else {
      break;
    }
  }
  const prev = sorted[prevIdx];
  const next = prevIdx + 1 < sorted.length ? sorted[prevIdx + 1] : null;

  // At or after last keyframe
  if (!next) {
    const q = cloneQuad(prev.quad);
    const validation = validateQuadGeometry(q);
    return {
      timeMs: safeQuery,
      quad: q,
      validation,
      homography: validation.valid ? computeUnitSquareToQuadHomography(q) : null,
      prevKeyframeId: prev.id,
      nextKeyframeId: null,
      held: true,
      easing: prev.easing,
    };
  }

  // Hold interpolation preserves prev.quad strictly until next.timeMs
  if (prev.easing === "hold" || next.timeMs <= prev.timeMs) {
    const q = cloneQuad(prev.quad);
    const validation = validateQuadGeometry(q);
    return {
      timeMs: safeQuery,
      quad: q,
      validation,
      homography: validation.valid ? computeUnitSquareToQuadHomography(q) : null,
      prevKeyframeId: prev.id,
      nextKeyframeId: next.id,
      held: true,
      easing: prev.easing,
    };
  }

  const u = (safeQuery - prev.timeMs) / (next.timeMs - prev.timeMs);
  const eased = applyEasingCurve(u, prev.easing);
  const q = lerpQuad(prev.quad, next.quad, eased);
  const validation = validateQuadGeometry(q);
  return {
    timeMs: safeQuery,
    quad: q,
    validation,
    homography: validation.valid ? computeUnitSquareToQuadHomography(q) : null,
    prevKeyframeId: prev.id,
    nextKeyframeId: next.id,
    held: false,
    easing: prev.easing,
  };
}

export function applyPresetToState(
  current: PlanarCornerPinState,
  presetId: PlanarPresetId,
): ValidationResult<PlanarCornerPinState> {
  const preset = PLANAR_BUILTIN_PRESETS.find((p) => p.id === presetId);
  if (!preset) {
    return { ok: false, error: "指定されたプリセットが見つかりません。" };
  }
  const quad = cloneQuad(preset.quad);
  const qv = validateQuadGeometry(quad);
  if (!qv.valid) {
    return { ok: false, error: qv.message ?? "プリセットの四隅が無効です。" };
  }
  return {
    ok: true,
    value: {
      version: PLANAR_VERSION,
      durationMs: current.durationMs,
      activePresetId: preset.id,
      settings: {
        ...cloneSettings(current.settings),
        ...preset.settings,
      },
      keyframes: [
        {
          id: "kf-0",
          timeMs: 0,
          seq: 0,
          quad,
          easing: "linear",
        },
      ],
    },
  };
}

// ---------- Strict JSON safety scanner ----------

function isJsonWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function isHexDigit(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}

interface ScannerState {
  readonly raw: string;
  readonly limits: JsonSafetyLimits;
  readonly rejectQuarantineKey: boolean;
  pos: number;
  nodes: number;
}

function skipWs(s: ScannerState): void {
  while (s.pos < s.raw.length && isJsonWhitespace(s.raw[s.pos])) {
    s.pos += 1;
  }
}

function scanJsonString(
  s: ScannerState,
): ValidationResult<{ start: number; end: number; decoded: string }> {
  if (s.raw[s.pos] !== '"') {
    return { ok: false, error: "文字列の開始引用符がありません。" };
  }
  const start = s.pos;
  s.pos += 1;

  while (s.pos < s.raw.length) {
    const ch = s.raw[s.pos];
    const code = s.raw.charCodeAt(s.pos);

    if (ch === '"') {
      s.pos += 1;
      const token = s.raw.slice(start, s.pos);
      let decoded: string;
      try {
        decoded = JSON.parse(token) as string;
      } catch {
        return { ok: false, error: "不正な文字列エスケープが含まれています。" };
      }
      if (hasControlChar(decoded)) {
        return { ok: false, error: "文字列に制御文字は使用できません。" };
      }
      if (hasLoneSurrogate(decoded)) {
        return { ok: false, error: "文字列に孤立サロゲートは使用できません。" };
      }
      return { ok: true, value: { start, end: s.pos, decoded } };
    }

    if (code <= 0x1f || code === 0x7f) {
      return { ok: false, error: "文字列に生制御文字は使用できません。" };
    }

    if (code >= 0xd800 && code <= 0xdbff) {
      const next = s.raw.charCodeAt(s.pos + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return { ok: false, error: "文字列に生の孤立サロゲートが含まれています。" };
      }
      s.pos += 2;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return { ok: false, error: "文字列に生の孤立サロゲートが含まれています。" };
    }

    if (ch === "\\") {
      const esc = s.raw[s.pos + 1];
      if (!esc) {
        return { ok: false, error: "不完全なエスケープシーケンスです。" };
      }
      if (esc === "u") {
        const hex = s.raw.slice(s.pos + 2, s.pos + 6);
        if (hex.length !== 4 || !Array.from(hex).every(isHexDigit)) {
          return { ok: false, error: "不正な \\u エスケープです。" };
        }
        const unit = Number.parseInt(hex, 16);
        if (unit <= 0x1f || unit === 0x7f) {
          return { ok: false, error: "エスケープされた制御文字は使用できません。" };
        }
        if (unit >= 0xd800 && unit <= 0xdbff) {
          if (s.raw[s.pos + 6] !== "\\" || s.raw[s.pos + 7] !== "u") {
            return { ok: false, error: "孤立上位サロゲートエスケープは使用できません。" };
          }
          const lowHex = s.raw.slice(s.pos + 8, s.pos + 12);
          if (lowHex.length !== 4 || !Array.from(lowHex).every(isHexDigit)) {
            return { ok: false, error: "不正な下位サロゲートエスケープです。" };
          }
          const low = Number.parseInt(lowHex, 16);
          if (!(low >= 0xdc00 && low <= 0xdfff)) {
            return { ok: false, error: "孤立上位サロゲートエスケープは使用できません。" };
          }
          s.pos += 12;
          continue;
        }
        if (unit >= 0xdc00 && unit <= 0xdfff) {
          return { ok: false, error: "孤立下位サロゲートエスケープは使用できません。" };
        }
        s.pos += 6;
        continue;
      }
      if (!'"\\/bfnrt'.includes(esc)) {
        return { ok: false, error: "未対応のエスケープ文字が含まれています。" };
      }
      if (esc === "b" || esc === "f" || esc === "n" || esc === "r" || esc === "t") {
        return { ok: false, error: "文字列に制御文字エスケープは使用できません。" };
      }
      s.pos += 2;
      continue;
    }

    s.pos += 1;
  }

  return { ok: false, error: "閉じられていない文字列があります。" };
}

function scanJsonNumber(s: ScannerState): ValidationResult<number> {
  const start = s.pos;
  if (s.raw[s.pos] === "-") s.pos += 1;
  if (s.pos >= s.raw.length) return { ok: false, error: "不正な数値です。" };

  if (s.raw[s.pos] === "0") {
    s.pos += 1;
  } else if (s.raw[s.pos] >= "1" && s.raw[s.pos] <= "9") {
    while (s.pos < s.raw.length && s.raw[s.pos] >= "0" && s.raw[s.pos] <= "9") {
      s.pos += 1;
    }
  } else {
    return { ok: false, error: "不正な数値書式です。" };
  }

  if (s.raw[s.pos] === ".") {
    s.pos += 1;
    if (!(s.raw[s.pos] >= "0" && s.raw[s.pos] <= "9")) {
      return { ok: false, error: "小数部がありません。" };
    }
    while (s.pos < s.raw.length && s.raw[s.pos] >= "0" && s.raw[s.pos] <= "9") {
      s.pos += 1;
    }
  }

  if (s.raw[s.pos] === "e" || s.raw[s.pos] === "E") {
    s.pos += 1;
    if (s.raw[s.pos] === "+" || s.raw[s.pos] === "-") s.pos += 1;
    if (!(s.raw[s.pos] >= "0" && s.raw[s.pos] <= "9")) {
      return { ok: false, error: "指数部がありません。" };
    }
    while (s.pos < s.raw.length && s.raw[s.pos] >= "0" && s.raw[s.pos] <= "9") {
      s.pos += 1;
    }
  }

  const token = s.raw.slice(start, s.pos);
  const parsed = Number(token);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: "非有限数またはオーバーフローする数値が含まれています。" };
  }
  return { ok: true, value: parsed };
}

function bumpNode(s: ScannerState): string | null {
  s.nodes += 1;
  if (s.nodes > s.limits.maxNodes) {
    return `JSON の要素数が上限（${s.limits.maxNodes}）を超えています。`;
  }
  return null;
}

function scanJsonValue(s: ScannerState, depth: number): ValidationResult<null> {
  skipWs(s);
  if (s.pos >= s.raw.length) {
    return { ok: false, error: "JSON が途中で終了しています。" };
  }
  const nodeErr = bumpNode(s);
  if (nodeErr) return { ok: false, error: nodeErr };

  const ch = s.raw[s.pos];
  if (ch === "{") {
    if (depth + 1 > s.limits.maxDepth) {
      return { ok: false, error: `JSON の階層が上限（${s.limits.maxDepth}）を超えています。` };
    }
    s.pos += 1;
    skipWs(s);
    if (s.raw[s.pos] === "}") {
      s.pos += 1;
      return { ok: true, value: null };
    }
    const seen = new Set<string>();
    while (s.pos < s.raw.length) {
      skipWs(s);
      const keyRes = scanJsonString(s);
      if (!keyRes.ok || !keyRes.value) return { ok: false, error: keyRes.error };
      const key = keyRes.value.decoded;
      if (FORBIDDEN_KEYS.has(key) || (s.rejectQuarantineKey && key === QUARANTINE_KEY)) {
        return { ok: false, error: `使用できないキー "${key}" が含まれています。` };
      }
      if (seen.has(key)) {
        return { ok: false, error: `重複するキー "${key}" が含まれています。` };
      }
      seen.add(key);

      skipWs(s);
      if (s.raw[s.pos] !== ":") {
        return { ok: false, error: "オブジェクトキーの後にコロンがありません。" };
      }
      s.pos += 1;

      const valRes = scanJsonValue(s, depth + 1);
      if (!valRes.ok) return valRes;

      skipWs(s);
      if (s.raw[s.pos] === ",") {
        s.pos += 1;
        skipWs(s);
        if (s.raw[s.pos] === "}") {
          return { ok: false, error: "末尾の余分なカンマは許可されません。" };
        }
        continue;
      }
      if (s.raw[s.pos] === "}") {
        s.pos += 1;
        return { ok: true, value: null };
      }
      return { ok: false, error: "オブジェクト構文が不正です。" };
    }
    return { ok: false, error: "閉じられていないオブジェクトがあります。" };
  }

  if (ch === "[") {
    if (depth + 1 > s.limits.maxDepth) {
      return { ok: false, error: `JSON の階層が上限（${s.limits.maxDepth}）を超えています。` };
    }
    s.pos += 1;
    skipWs(s);
    if (s.raw[s.pos] === "]") {
      s.pos += 1;
      return { ok: true, value: null };
    }
    while (s.pos < s.raw.length) {
      const itemRes = scanJsonValue(s, depth + 1);
      if (!itemRes.ok) return itemRes;
      skipWs(s);
      if (s.raw[s.pos] === ",") {
        s.pos += 1;
        skipWs(s);
        if (s.raw[s.pos] === "]") {
          return { ok: false, error: "配列末尾の余分なカンマは許可されません。" };
        }
        continue;
      }
      if (s.raw[s.pos] === "]") {
        s.pos += 1;
        return { ok: true, value: null };
      }
      return { ok: false, error: "配列構文が不正です。" };
    }
    return { ok: false, error: "閉じられていない配列があります。" };
  }

  if (ch === '"') {
    const strRes = scanJsonString(s);
    return strRes.ok ? { ok: true, value: null } : { ok: false, error: strRes.error };
  }

  if (ch === "-" || (ch >= "0" && ch <= "9")) {
    const numRes = scanJsonNumber(s);
    return numRes.ok ? { ok: true, value: null } : { ok: false, error: numRes.error };
  }

  if (s.raw.startsWith("true", s.pos)) {
    s.pos += 4;
    return { ok: true, value: null };
  }
  if (s.raw.startsWith("false", s.pos)) {
    s.pos += 5;
    return { ok: true, value: null };
  }
  if (s.raw.startsWith("null", s.pos)) {
    s.pos += 4;
    return { ok: true, value: null };
  }

  return { ok: false, error: "不正な JSON トークンが含まれています。" };
}

export function scanRawJsonSafety(
  raw: string,
  limits: JsonSafetyLimits = PACK_JSON_LIMITS,
  rejectQuarantineKey = true,
): ValidationResult<null> {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, error: "JSON データが空です。" };
  }
  if (getUtf8ByteLength(raw) > limits.maxUtf8Bytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxUtf8Bytes.toLocaleString("en-US")} bytes）を超えています。`,
    };
  }
  const s: ScannerState = { raw, limits, rejectQuarantineKey, pos: 0, nodes: 0 };
  skipWs(s);
  if (s.raw[s.pos] !== "{") {
    return { ok: false, error: "JSON のルートはオブジェクトである必要があります。" };
  }
  const res = scanJsonValue(s, 0);
  if (!res.ok) return res;
  skipWs(s);
  if (s.pos !== s.raw.length) {
    return { ok: false, error: "JSON の末尾に余分な文字があります。" };
  }
  return { ok: true, value: null };
}

export function scanStorageEnvelopeSafety(
  raw: string,
  limits: JsonSafetyLimits = STORAGE_JSON_LIMITS,
): StorageScanResult {
  const cleanScopeEntries = new Map<string, string>();
  const quarantinedScopeKeys = new Set<string>();

  const fail = (error: string): StorageScanResult => ({
    ok: false,
    error,
    cleanScopeEntries,
    quarantinedScopeKeys,
  });

  if (typeof raw !== "string" || raw.trim().length === 0) {
    return fail("保存データが空です。");
  }
  if (getUtf8ByteLength(raw) > limits.maxUtf8Bytes) {
    return fail("保存データサイズが上限を超えています。");
  }

  // First do a strict top-level parse of `{ version: 1, scopes: { ... } }` while tracking raw scope slices.
  const s: ScannerState = { raw, limits, rejectQuarantineKey: false, pos: 0, nodes: 0 };
  skipWs(s);
  if (s.raw[s.pos] !== "{") {
    return fail("保存データのルートが不正です。");
  }
  if (bumpNode(s)) return fail("保存データの要素数が上限を超えています。");
  if (1 > limits.maxDepth) return fail("保存データの階層が上限を超えています。");

  s.pos += 1;
  skipWs(s);
  const topSeen = new Set<string>();
  let hasVersion = false;
  let versionOk = false;
  let hasScopes = false;

  if (s.raw[s.pos] === "}") {
    return fail("保存データに必須フィールドがありません。");
  }

  let topClosed = false;
  while (s.pos < s.raw.length) {
    skipWs(s);
    const keyRes = scanJsonString(s);
    if (!keyRes.ok || !keyRes.value) return fail(keyRes.error ?? "保存データのキーが不正です。");
    const key = keyRes.value.decoded;
    if (FORBIDDEN_KEYS.has(key) || key === QUARANTINE_KEY) {
      return fail(`保存データトップレベルに不正なキー "${key}" があります。`);
    }
    if (topSeen.has(key)) return fail(`保存データトップレベルに重複キー "${key}" があります。`);
    topSeen.add(key);

    skipWs(s);
    if (s.raw[s.pos] !== ":") return fail("保存データトップレベル構文が不正です。");
    s.pos += 1;
    skipWs(s);

    if (key === "version") {
      if (bumpNode(s)) return fail("保存データの要素数が上限を超えています。");
      const numRes = scanJsonNumber(s);
      if (!numRes.ok) return fail(numRes.error ?? "保存バージョンが不正です。");
      hasVersion = true;
      versionOk = numRes.value === PLANAR_VERSION;
    } else if (key === "scopes") {
      if (s.raw[s.pos] !== "{") {
        return fail("scopes フィールドはオブジェクトである必要があります。");
      }
      if (bumpNode(s)) return fail("保存データの要素数が上限を超えています。");
      if (2 > limits.maxDepth) return fail("保存データの階層が上限を超えています。");
      hasScopes = true;
      s.pos += 1;
      skipWs(s);
      const scopeSeen = new Set<string>();

      if (s.raw[s.pos] === "}") {
        s.pos += 1;
      } else {
        let scopesClosed = false;
        while (s.pos < s.raw.length) {
          skipWs(s);
          const skRes = scanJsonString(s);
          if (!skRes.ok || !skRes.value) return fail(skRes.error ?? "スコープキーが不正です。");
          const scopeKey = skRes.value.decoded;
          if (FORBIDDEN_KEYS.has(scopeKey) || scopeKey === QUARANTINE_KEY) {
            return fail(`不正なスコープキー "${scopeKey}" が含まれています。`);
          }
          if (scopeSeen.has(scopeKey)) {
            return fail(`重複スコープキー "${scopeKey}" が含まれています。`);
          }
          scopeSeen.add(scopeKey);

          skipWs(s);
          if (s.raw[s.pos] !== ":") return fail("スコープエントリ構文が不正です。");
          s.pos += 1;
          skipWs(s);

          const entryStart = s.pos;
          const entryNodesStart = s.nodes;
          const entryRes = scanJsonValue(s, 2);
          const entryEnd = s.pos;
          if (!entryRes.ok) {
            if (s.nodes > limits.maxNodes) {
              return fail("保存データの要素数が上限を超えています。");
            }
            // If syntax itself is broken, fail top-level so raw corrupted data is preserved.
            return fail(entryRes.error ?? "スコープエントリ構文が破損しています。");
          }
          // Check entry raw slice
          const entryRaw = s.raw.slice(entryStart, entryEnd);
          if (entryNodesStart < s.nodes) {
            try {
              const parsed = JSON.parse(entryRaw) as unknown;
              if (
                isPlainObject(parsed) &&
                Object.keys(parsed).length === 1 &&
                parsed[QUARANTINE_KEY] === true
              ) {
                quarantinedScopeKeys.add(scopeKey);
              } else if (isPlainObject(parsed) && Object.hasOwn(parsed, QUARANTINE_KEY)) {
                quarantinedScopeKeys.add(scopeKey);
              } else {
                cleanScopeEntries.set(scopeKey, entryRaw);
              }
            } catch {
              quarantinedScopeKeys.add(scopeKey);
            }
          }

          skipWs(s);
          if (s.raw[s.pos] === ",") {
            s.pos += 1;
            skipWs(s);
            if (s.raw[s.pos] === "}") return fail("scopes 末尾の余分なカンマは許可されません。");
            continue;
          }
          if (s.raw[s.pos] === "}") {
            s.pos += 1;
            scopesClosed = true;
            break;
          }
          return fail("scopes 構文が不正です。");
        }
        if (!scopesClosed) return fail("閉じられていない scopes オブジェクトがあります。");
      }
    } else {
      return fail(`保存データトップレベルに未知のキー "${key}" があります。`);
    }

    skipWs(s);
    if (s.raw[s.pos] === ",") {
      s.pos += 1;
      skipWs(s);
      if (s.raw[s.pos] === "}") return fail("保存データ末尾の余分なカンマは許可されません。");
      continue;
    }
    if (s.raw[s.pos] === "}") {
      s.pos += 1;
      topClosed = true;
      break;
    }
    return fail("保存データトップレベル構文が不正です。");
  }

  if (!topClosed) return fail("閉じられていない保存データオブジェクトがあります。");
  skipWs(s);
  if (s.pos !== s.raw.length) return fail("保存データ末尾に余分な文字があります。");
  if (!hasVersion || !versionOk || !hasScopes) {
    return fail("保存データのバージョンまたは構造が不正です。");
  }

  return {
    ok: true,
    cleanScopeEntries,
    quarantinedScopeKeys,
  };
}

// ---------- Strict domain object validation ----------

function validatePointObject(raw: unknown, label: string): ValidationResult<CornerPinPoint> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: `${label} の座標がオブジェクトではありません。` };
  }
  const { x, y } = raw;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return { ok: false, error: `${label} の座標は有限数である必要があります。` };
  }
  return { ok: true, value: { x: normalizeZero(x), y: normalizeZero(y) } };
}

function validateQuadObject(raw: unknown): ValidationResult<CornerPinQuad> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "四隅データがオブジェクトではありません。" };
  }
  const tl = validatePointObject(raw.tl, "左上");
  const tr = validatePointObject(raw.tr, "右上");
  const br = validatePointObject(raw.br, "右下");
  const bl = validatePointObject(raw.bl, "左下");
  if (!tl.ok || !tl.value) return { ok: false, error: tl.error };
  if (!tr.ok || !tr.value) return { ok: false, error: tr.error };
  if (!br.ok || !br.value) return { ok: false, error: br.error };
  if (!bl.ok || !bl.value) return { ok: false, error: bl.error };
  const quad: CornerPinQuad = { tl: tl.value, tr: tr.value, br: br.value, bl: bl.value };
  const geo = validateQuadGeometry(quad);
  if (!geo.valid) {
    return { ok: false, error: geo.message ?? "四隅の形状が無効です。" };
  }
  return { ok: true, value: quad };
}

export function validatePlanarStateObject(raw: unknown): ValidationResult<PlanarCornerPinState> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "設定データ本体がオブジェクトではありません。" };
  }
  if (Object.hasOwn(raw, QUARANTINE_KEY)) {
    return { ok: false, error: "不正な隔離マーカーが含まれています。" };
  }
  if (raw.version !== PLANAR_VERSION) {
    return { ok: false, error: "未対応のバージョンです。" };
  }
  if (
    typeof raw.durationMs !== "number" ||
    !Number.isFinite(raw.durationMs) ||
    !Number.isInteger(raw.durationMs) ||
    raw.durationMs < MIN_DURATION_MS ||
    raw.durationMs > MAX_DURATION_MS
  ) {
    return {
      ok: false,
      error: `尺（durationMs）は ${MIN_DURATION_MS}〜${MAX_DURATION_MS} の整数である必要があります。`,
    };
  }
  const durationMs = raw.durationMs;

  let activePresetId: PlanarPresetId | null = null;
  if (raw.activePresetId !== null && raw.activePresetId !== undefined) {
    if (
      typeof raw.activePresetId !== "string" ||
      !VALID_PRESETS.has(raw.activePresetId as PlanarPresetId)
    ) {
      return { ok: false, error: "未知のプリセットIDが含まれています。" };
    }
    activePresetId = raw.activePresetId as PlanarPresetId;
  }

  if (!isPlainObject(raw.settings)) {
    return { ok: false, error: "合成設定（settings）が不正です。" };
  }
  const s = raw.settings;
  if (
    typeof s.enabled !== "boolean" ||
    typeof s.showGrid !== "boolean" ||
    typeof s.showHandles !== "boolean"
  ) {
    return { ok: false, error: "表示フラグが真偽値ではありません。" };
  }
  if (typeof s.featherPx !== "number" || !Number.isFinite(s.featherPx)) {
    return { ok: false, error: "境界ぼかしが不正です。" };
  }
  if (typeof s.opacity !== "number" || !Number.isFinite(s.opacity)) {
    return { ok: false, error: "不透明度が不正です。" };
  }
  if (typeof s.glareDimming !== "number" || !Number.isFinite(s.glareDimming)) {
    return { ok: false, error: "映り込み調光が不正です。" };
  }
  if (
    typeof s.surfaceColorToken !== "string" ||
    !VALID_COLORS.has(s.surfaceColorToken as PlanarSurfaceColorToken)
  ) {
    return { ok: false, error: "表面カラートークンが不正です。" };
  }
  const labelRes = validateSurfaceLabel(String(s.surfaceLabel ?? ""));
  if (typeof s.surfaceLabel !== "string" || !labelRes.ok || labelRes.value === undefined) {
    return { ok: false, error: labelRes.error ?? "表面ラベルが不正です。" };
  }
  if (
    typeof s.compWidth !== "number" ||
    !Number.isFinite(s.compWidth) ||
    typeof s.compHeight !== "number" ||
    !Number.isFinite(s.compHeight) ||
    typeof s.fps !== "number" ||
    !Number.isFinite(s.fps)
  ) {
    return { ok: false, error: "コンポジション寸法または FPS が不正です。" };
  }

  if (!Array.isArray(raw.keyframes)) {
    return { ok: false, error: "キーフレーム一覧が配列ではありません。" };
  }
  if (raw.keyframes.length === 0) {
    return { ok: false, error: "キーフレームは最低 1 点必要です。" };
  }
  if (raw.keyframes.length > MAX_PLANAR_KEYFRAMES) {
    return { ok: false, error: `キーフレームは最大 ${MAX_PLANAR_KEYFRAMES} 点までです。` };
  }

  const seenIds = new Set<string>();
  const keyframes: PlanarKeyframe[] = [];
  for (let i = 0; i < raw.keyframes.length; i += 1) {
    const item = raw.keyframes[i];
    if (!isPlainObject(item)) {
      return { ok: false, error: `キーフレーム[${i}] がオブジェクトではありません。` };
    }
    if (
      typeof item.id !== "string" ||
      item.id.trim().length === 0 ||
      hasControlChar(item.id) ||
      hasLoneSurrogate(item.id)
    ) {
      return { ok: false, error: `キーフレーム[${i}] の ID が不正です。` };
    }
    const id = item.id.trim();
    if (seenIds.has(id)) {
      return { ok: false, error: `重複するキーフレーム ID "${id}" があります。` };
    }
    seenIds.add(id);

    if (
      typeof item.timeMs !== "number" ||
      !Number.isFinite(item.timeMs) ||
      item.timeMs < 0 ||
      item.timeMs > durationMs
    ) {
      return { ok: false, error: `キーフレーム[${i}] の時刻が範囲外です。` };
    }
    if (
      typeof item.seq !== "number" ||
      !Number.isFinite(item.seq) ||
      !Number.isInteger(item.seq) ||
      item.seq < 0
    ) {
      return { ok: false, error: `キーフレーム[${i}] の順序番号が不正です。` };
    }
    if (typeof item.easing !== "string" || !VALID_EASINGS.has(item.easing as PlanarEasing)) {
      return { ok: false, error: `キーフレーム[${i}] の補間方式が不正です。` };
    }
    const quadRes = validateQuadObject(item.quad);
    if (!quadRes.ok || !quadRes.value) {
      return { ok: false, error: `キーフレーム[${i}]: ${quadRes.error}` };
    }

    keyframes.push({
      id,
      timeMs: normalizeZero(Math.round(item.timeMs)),
      seq: item.seq,
      quad: quadRes.value,
      easing: item.easing as PlanarEasing,
    });
  }

  return {
    ok: true,
    value: {
      version: PLANAR_VERSION,
      durationMs,
      activePresetId,
      settings: {
        enabled: s.enabled,
        showGrid: s.showGrid,
        showHandles: s.showHandles,
        featherPx: clampFinite(s.featherPx, FEATHER_MIN_PX, FEATHER_MAX_PX, 2),
        opacity: clampFinite(s.opacity, OPACITY_MIN, OPACITY_MAX, 0.95),
        glareDimming: clampFinite(s.glareDimming, GLARE_MIN, GLARE_MAX, 0.18),
        surfaceLabel: labelRes.value,
        surfaceColorToken: s.surfaceColorToken as PlanarSurfaceColorToken,
        compWidth: clampIntFinite(s.compWidth, COMP_WIDTH_MIN, COMP_WIDTH_MAX, 1920),
        compHeight: clampIntFinite(s.compHeight, COMP_HEIGHT_MIN, COMP_HEIGHT_MAX, 1080),
        fps: clampIntFinite(s.fps, FPS_MIN, FPS_MAX, 30),
      },
      keyframes: sortKeyframesStable(keyframes),
    },
  };
}

export function buildPlanarSharePack(state: PlanarCornerPinState): PlanarSharePack {
  const cloned = clonePlanarState(state);
  return {
    format: PLANAR_PACK_FORMAT,
    version: PLANAR_VERSION,
    durationMs: cloned.durationMs,
    activePresetId: cloned.activePresetId,
    settings: cloned.settings,
    keyframes: cloned.keyframes,
  };
}

export function exportPlanarPackJson(state: PlanarCornerPinState): string {
  return JSON.stringify(buildPlanarSharePack(state), null, 2);
}

export function parsePlanarPackJson(rawJson: string): ValidationResult<PlanarCornerPinState> {
  const scanRes = scanRawJsonSafety(rawJson, PACK_JSON_LIMITS, true);
  if (!scanRes.ok) {
    return { ok: false, error: scanRes.error };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "JSON の構文解析に失敗しました。" };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: "設定パックはオブジェクトである必要があります。" };
  }
  if (parsed.format !== PLANAR_PACK_FORMAT) {
    return { ok: false, error: `未対応のフォーマットです（期待値: ${PLANAR_PACK_FORMAT}）。` };
  }
  if (parsed.version !== PLANAR_VERSION) {
    return { ok: false, error: "未対応のパックバージョンです。" };
  }
  return validatePlanarStateObject(parsed);
}

// ---------- Export sanitizers & 4 additional formats ----------

export function escapeXml(text: string): string {
  return stripXmlInvalidChars(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function sanitizeSingleLineHeader(text: string): string {
  return stripXmlInvalidChars(text)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/End of Keyframe Data/gi, "[REDACTED_MARKER]")
    .replace(/Adobe After Effects/gi, "[REDACTED_HEADER]")
    .trim();
}

export function scrubLocalPathsForExport(text: string): string {
  // Scrub explicit local paths (file:///, UNC, /Users/, /home/, /tmp/, Windows drive paths)
  // without touching extensionless normal tokens like "v1.0" or "1/2" after plain words.
  let out = text;
  // file:///path... (stop at whitespace or quote)
  out = out.replace(/file:\/\/\/[^\s"'<>]+/gi, "[local-path]");
  // Windows UNC path \\server\share\...
  out = out.replace(/\\\\[A-Za-z0-9._-]+\\[^\s"'<>]+/g, "[local-path]");
  // Windows drive letter path C:\... or C:/...
  out = out.replace(/\b[A-Za-z]:[\\/][^\s"'<>]+/g, "[local-path]");
  // POSIX absolute sensitive prefixes
  out = out.replace(
    /(?:^|(?<=[\s"'([,;]))\/(?:Users|home|tmp|var|private|etc)\/[^\s"'<>]+/g,
    "[local-path]",
  );
  return out;
}

function stripLeadingFormulaNoise(text: string): string {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    const ch = text[idx];
    // Preserve \t (0x09) and \r (0x0D) so formula-prefix detection neutralizes them too (B2).
    if (ch === "\t" || ch === "\r") break;
    const isNoise =
      code <= 0x20 ||
      code === 0x7f ||
      ch === "\u00A0" ||
      ch === "\u3000" ||
      ch === "\u200B" ||
      ch === "\uFEFF" ||
      /\s/.test(ch);
    if (!isNoise) break;
    idx += 1;
  }
  return text.slice(idx);
}

export function sanitizeCsvCell(raw: string | number): string {
  const base =
    typeof raw === "number"
      ? Number.isFinite(raw)
        ? String(normalizeZero(raw))
        : ""
      : String(raw);
  const scrubbed = scrubLocalPathsForExport(base);
  // Strip leading invisible / whitespace / BOM / control characters solely to detect formula injection prefix
  const leadStripped = stripLeadingFormulaNoise(scrubbed);
  const isFormula = /^[=+\-@\t\r]/.test(leadStripped);
  // Preserve numeric negative literal (e.g. "-12.5") without quoting as formula
  const isPlainNumber = /^-?\d+(?:\.\d+)?$/.test(leadStripped.trim());
  const safeVal = isFormula && !isPlainNumber ? `'${scrubbed}` : scrubbed;
  return `"${safeVal.replaceAll('"', '""')}"`;
}

export function escapeMarkdownCell(raw: string): string {
  // Scrub local paths BEFORE escaping Markdown so replacement text never leaks unescaped brackets or backslashes (N1).
  const scrubbed = scrubLocalPathsForExport(stripXmlInvalidChars(raw));
  return scrubbed
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\\|\||\*|_|`|<|>|\[|\]|!|\(|\)/g, (ch) => `\\${ch}`);
}

export function formatMarkdownNumber(value: number, digits = 4): string {
  if (!Number.isFinite(value)) return "—";
  return normalizeZero(value).toFixed(digits);
}

export function exportAfterEffectsCornerPinText(state: PlanarCornerPinState): string {
  const { compWidth, compHeight, fps } = state.settings;
  const sorted = sortKeyframesStable(state.keyframes);
  const label = sanitizeSingleLineHeader(state.settings.surfaceLabel || "Planar Surface");

  const lines: string[] = [
    "Adobe After Effects 8.0 Keyframe Data",
    "",
    `\tUnits Per Second\t${fps}`,
    `\tSource Width\t${compWidth}`,
    `\tSource Height\t${compHeight}`,
    `\tSource Pixel Aspect Ratio\t1`,
    `\tComp Pixel Aspect Ratio\t1`,
    `\tSurface Label\t${label}`,
    "",
  ];

  for (const key of CORNER_KEYS) {
    lines.push(`Effects\tCorner Pin\t${AE_CORNER_NAMES[key]}`);
    lines.push("\tFrame\tX pixels\tY pixels");
    for (const kf of sorted) {
      const frame = Math.round((kf.timeMs / 1000) * fps);
      const px = normalizeZero(kf.quad[key].x * compWidth).toFixed(3);
      const py = normalizeZero(kf.quad[key].y * compHeight).toFixed(3);
      lines.push(`\t${frame}\t${px}\t${py}`);
    }
    lines.push("");
  }

  lines.push("End of Keyframe Data");
  return `${lines.join("\n")}\n`;
}

export function exportPlanarCsv(state: PlanarCornerPinState): string {
  const header = [
    "id",
    "time_ms",
    "frame",
    "seq",
    "easing",
    "tl_x",
    "tl_y",
    "tr_x",
    "tr_y",
    "br_x",
    "br_y",
    "bl_x",
    "bl_y",
    "surface_label",
  ]
    .map((h) => sanitizeCsvCell(h))
    .join(",");

  const sorted = sortKeyframesStable(state.keyframes);
  const { fps, surfaceLabel } = state.settings;
  const rows = sorted.map((kf) => {
    const frame = Math.round((kf.timeMs / 1000) * fps);
    return [
      kf.id,
      kf.timeMs,
      frame,
      kf.seq,
      kf.easing,
      Number(kf.quad.tl.x.toFixed(6)),
      Number(kf.quad.tl.y.toFixed(6)),
      Number(kf.quad.tr.x.toFixed(6)),
      Number(kf.quad.tr.y.toFixed(6)),
      Number(kf.quad.br.x.toFixed(6)),
      Number(kf.quad.br.y.toFixed(6)),
      Number(kf.quad.bl.x.toFixed(6)),
      Number(kf.quad.bl.y.toFixed(6)),
      surfaceLabel,
    ]
      .map((cell) => sanitizeCsvCell(cell))
      .join(",");
  });

  // Exactly one UTF-8 BOM at the beginning
  return `\uFEFF${[header, ...rows].join("\r\n")}\r\n`;
}

export function exportPlanarMarkdown(state: PlanarCornerPinState, currentTimeMs = 0): string {
  const evaluated = evaluatePlanarStateAtTime(state, currentTimeMs);
  const sorted = sortKeyframesStable(state.keyframes);
  const safeLabel = escapeMarkdownCell(state.settings.surfaceLabel || "（ラベルなし）");
  const presetLabel = escapeMarkdownCell(
    PLANAR_BUILTIN_PRESETS.find((p) => p.id === state.activePresetId)?.name ?? "カスタム",
  );

  const lines: string[] = [
    "# プラナー 4 点コーナーピン 設定レポート",
    "",
    `- 表面ラベル: ${safeLabel}`,
    `- プリセット: ${presetLabel}`,
    `- 尺: ${formatMarkdownNumber(state.durationMs, 0)} ms`,
    `- 解像度 / FPS: ${formatMarkdownNumber(state.settings.compWidth, 0)} × ${formatMarkdownNumber(state.settings.compHeight, 0)} / ${formatMarkdownNumber(state.settings.fps, 0)} fps`,
    `- 境界ぼかし: ${formatMarkdownNumber(state.settings.featherPx, 1)} px`,
    `- 不透明度: ${formatMarkdownNumber(state.settings.opacity * 100, 1)}%`,
    `- 映り込み調光: ${formatMarkdownNumber(state.settings.glareDimming * 100, 1)}%`,
    `- 評価時刻: ${formatMarkdownNumber(evaluated.timeMs, 0)} ms（面積: ${formatMarkdownNumber(evaluated.validation.area, 4)}）`,
    "",
    "| ID | 時刻 (ms) | 順序 | 補間 | 左上 (x,y) | 右上 (x,y) | 右下 (x,y) | 左下 (x,y) |",
    "| :--- | ---: | ---: | :--- | :--- | :--- | :--- | :--- |",
  ];

  for (const kf of sorted) {
    lines.push(
      `| ${escapeMarkdownCell(kf.id)} | ${formatMarkdownNumber(kf.timeMs, 0)} | ${formatMarkdownNumber(kf.seq, 0)} | ${escapeMarkdownCell(kf.easing)} | (${formatMarkdownNumber(kf.quad.tl.x)}, ${formatMarkdownNumber(kf.quad.tl.y)}) | (${formatMarkdownNumber(kf.quad.tr.x)}, ${formatMarkdownNumber(kf.quad.tr.y)}) | (${formatMarkdownNumber(kf.quad.br.x)}, ${formatMarkdownNumber(kf.quad.br.y)}) | (${formatMarkdownNumber(kf.quad.bl.x)}, ${formatMarkdownNumber(kf.quad.bl.y)}) |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

export function exportPlanarSvg(state: PlanarCornerPinState, currentTimeMs = 0): string {
  const width = clampIntFinite(state.settings.compWidth, COMP_WIDTH_MIN, COMP_WIDTH_MAX, 1920);
  const height = clampIntFinite(state.settings.compHeight, COMP_HEIGHT_MIN, COMP_HEIGHT_MAX, 1080);
  const evaluated = evaluatePlanarStateAtTime(state, currentTimeMs);
  const color = resolveSurfaceColorOption(state.settings.surfaceColorToken);
  const titleText = escapeXml(state.settings.surfaceLabel || "Planar Corner Pin");

  // Guard against non-finite coordinates leaking NaN into exported SVG XML (B3).
  const safeQuad: CornerPinQuad = evaluated.validation.valid
    ? evaluated.quad
    : {
        tl: {
          x: clampFinite(evaluated.quad.tl.x, 0, 1, 0.25),
          y: clampFinite(evaluated.quad.tl.y, 0, 1, 0.25),
        },
        tr: {
          x: clampFinite(evaluated.quad.tr.x, 0, 1, 0.75),
          y: clampFinite(evaluated.quad.tr.y, 0, 1, 0.25),
        },
        br: {
          x: clampFinite(evaluated.quad.br.x, 0, 1, 0.75),
          y: clampFinite(evaluated.quad.br.y, 0, 1, 0.75),
        },
        bl: {
          x: clampFinite(evaluated.quad.bl.x, 0, 1, 0.25),
          y: clampFinite(evaluated.quad.bl.y, 0, 1, 0.75),
        },
      };

  const pt = (p: CornerPinPoint): string =>
    `${normalizeZero(clampFinite(p.x, 0, 1, 0) * width).toFixed(2)},${normalizeZero(clampFinite(p.y, 0, 1, 0) * height).toFixed(2)}`;

  const quadPoints = `${pt(safeQuad.tl)} ${pt(safeQuad.tr)} ${pt(safeQuad.br)} ${pt(safeQuad.bl)}`;
  const opacity = clampFinite(state.settings.opacity, 0, 1, 0.95).toFixed(3);
  const feather = clampFinite(state.settings.featherPx, 0, 32, 0);

  const gridLinesSvg: string[] = [];
  if (state.settings.showGrid && evaluated.homography) {
    const gridLines = buildPerspectiveGridLines(evaluated.homography.h, 4);
    for (const line of gridLines) {
      gridLinesSvg.push(
        `    <line x1="${(clampFinite(line.x1, 0, 1, 0) * width).toFixed(2)}" y1="${(clampFinite(line.y1, 0, 1, 0) * height).toFixed(2)}" x2="${(clampFinite(line.x2, 0, 1, 0) * width).toFixed(2)}" y2="${(clampFinite(line.y2, 0, 1, 0) * height).toFixed(2)}" stroke="${color.exportHexFg}" stroke-opacity="0.45" stroke-width="1.5" />`,
      );
    }
  }

  const rawCenter = evaluated.homography
    ? (projectPoint(evaluated.homography.h, 0.5, 0.5) ?? { x: 0.5, y: 0.5 })
    : {
        x: (safeQuad.tl.x + safeQuad.tr.x + safeQuad.br.x + safeQuad.bl.x) / 4,
        y: (safeQuad.tl.y + safeQuad.tr.y + safeQuad.br.y + safeQuad.bl.y) / 4,
      };
  const centerPt = {
    x: clampFinite(rawCenter.x, 0, 1, 0.5),
    y: clampFinite(rawCenter.y, 0, 1, 0.5),
  };

  const markerSvg = CORNER_KEYS.map((key) => {
    const p = safeQuad[key];
    return `    <circle cx="${(clampFinite(p.x, 0, 1, 0) * width).toFixed(2)}" cy="${(clampFinite(p.y, 0, 1, 0) * height).toFixed(2)}" r="8" fill="${color.exportHexBorder}" stroke="#ffffff" stroke-width="2" />`;
  });

  const filterDef =
    feather > 0
      ? `\n  <defs>\n    <filter id="planarFeather">\n      <feGaussianBlur stdDeviation="${(feather * 0.5).toFixed(2)}" />\n    </filter>\n  </defs>`
      : "";
  const filterAttr = feather > 0 ? ' filter="url(#planarFeather)"' : "";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `  <title>${titleText}</title>`,
    `  <rect x="0" y="0" width="${width}" height="${height}" fill="#141518" />${filterDef}`,
    `  <g opacity="${opacity}"${filterAttr}>`,
    `    <polygon points="${quadPoints}" fill="${color.exportHexBg}" stroke="${color.exportHexBorder}" stroke-width="3" />`,
    ...gridLinesSvg,
    `    <text x="${(centerPt.x * width).toFixed(2)}" y="${(centerPt.y * height).toFixed(2)}" fill="${color.exportHexFg}" font-family="sans-serif" font-size="${Math.max(18, Math.round(height * 0.036))}" font-weight="700" text-anchor="middle" dominant-baseline="middle">${titleText}</text>`,
    `  </g>`,
    `  <g>`,
    ...markerSvg,
    `  </g>`,
    `</svg>`,
    "",
  ].join("\n");
}
