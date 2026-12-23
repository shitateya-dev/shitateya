export type PerspectiveMode = "off" | "one_point" | "two_point" | "three_point";
export type SymmetryMode = "line" | "radial";
export type RulerColorTokenId = "accent" | "cyan" | "amber" | "purple" | "emerald";
export type GoldenSpiralOrientation = "tl" | "tr" | "bl" | "br";
export type MangaBindingSide = "right" | "left";
export type CompositionGuideId =
  "thirds" | "phi_grid" | "golden_spiral" | "diagonal" | "baroque" | "manga_b4" | "manga_a4";

export type RulerPresetDuplicateMode = "skip" | "rename" | "overwrite";

export interface NormalizedPoint {
  readonly x: number;
  readonly y: number;
}

export interface PerspectiveRulerConfig {
  readonly mode: PerspectiveMode;
  readonly vp1: NormalizedPoint;
  readonly vp2: NormalizedPoint;
  readonly vp3: NormalizedPoint;
  readonly horizonAngleDeg: number;
  readonly rayDensity: number;
  readonly opacity: number;
  readonly colorToken: RulerColorTokenId;
}

export interface SymmetryRulerConfig {
  readonly enabled: boolean;
  readonly mode: SymmetryMode;
  readonly center: NormalizedPoint;
  readonly baseAngleDeg: number;
  readonly divisions: number;
  readonly mirror: boolean;
  readonly showSamplePreview: boolean;
}

export interface CompositionGuidesConfig {
  readonly activeGuides: readonly CompositionGuideId[];
  readonly spiralOrientation: GoldenSpiralOrientation;
  readonly mangaBindingSide: MangaBindingSide;
}

export interface PerspectiveRulerSettings {
  readonly enabled: boolean;
  readonly visible: boolean;
  readonly snapEnabled: boolean;
  readonly locked: boolean;
  readonly perspective: PerspectiveRulerConfig;
  readonly symmetry: SymmetryRulerConfig;
  readonly guides: CompositionGuidesConfig;
}

export interface PerspectiveRulerPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly builtin: boolean;
  readonly settings: PerspectiveRulerSettings;
}

export interface PerspectiveRulerProjectData {
  readonly version: 1;
  readonly settings: PerspectiveRulerSettings;
  readonly customPresets: readonly PerspectiveRulerPreset[];
}

export interface SnapAxisSegment {
  readonly id: string;
  readonly label: string;
  readonly kind: "vp1" | "vp2" | "vp3" | "horizon" | "vertical";
  readonly p0: NormalizedPoint;
  readonly p1: NormalizedPoint;
}

export interface PerspectiveSnapResult {
  readonly snapped: boolean;
  readonly point: NormalizedPoint;
  readonly axisId: string | null;
  readonly axisLabel: string | null;
  readonly axisKind: SnapAxisSegment["kind"] | null;
  readonly distancePx: number;
  readonly segment: SnapAxisSegment | null;
}

export interface SymmetryStrokeCopy {
  readonly index: number;
  readonly sector: number;
  readonly mirrored: boolean;
  readonly points: readonly NormalizedPoint[];
}

export interface SymmetryAxisLine {
  readonly index: number;
  readonly angleDeg: number;
  readonly primary: boolean;
  readonly p0: NormalizedPoint;
  readonly p1: NormalizedPoint;
}

export interface GoldenSpiralArc {
  readonly index: number;
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly center: NormalizedPoint;
  readonly radius: number;
  readonly startPoint: NormalizedPoint;
  readonly endPoint: NormalizedPoint;
  readonly svgArcCommand: string;
}

export interface GoldenSpiralGeometry {
  readonly orientation: GoldenSpiralOrientation;
  readonly focusPoint: NormalizedPoint;
  readonly arcs: readonly GoldenSpiralArc[];
  readonly pathD: string;
}

export interface MangaFrameRectPx {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MangaFrameGeometry {
  readonly guideId: "manga_b4" | "manga_a4";
  readonly label: string;
  readonly bindingSide: MangaBindingSide;
  readonly scalePxPerMm: number;
  readonly paperPx: MangaFrameRectPx;
  readonly bleedPx: MangaFrameRectPx;
  readonly trimPx: MangaFrameRectPx;
  readonly innerPx: MangaFrameRectPx;
  readonly gutterPx: MangaFrameRectPx;
}

export interface PerspectiveRulerSharePack {
  readonly format: "shitateya-perspective-ruler-pack";
  readonly version: 1;
  readonly activeSettings: PerspectiveRulerSettings;
  readonly presets: readonly PerspectiveRulerPreset[];
}

export interface ParseSharePackResult {
  readonly ok: boolean;
  readonly pack?: PerspectiveRulerSharePack;
  readonly error?: string;
}

export interface MergeSharePackResult {
  readonly ok: boolean;
  readonly nextData?: PerspectiveRulerProjectData;
  readonly importedCount: number;
  readonly overwrittenCount: number;
  readonly skippedCount: number;
  readonly activeSettingsApplied: boolean;
  readonly error?: string;
}

export interface ValidationResult<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: string;
}

export const PERSPECTIVE_RULER_STORAGE_PREFIX = "shitateya:perspectiveRuler:v1:";
export const PERSPECTIVE_RULER_PACK_FORMAT = "shitateya-perspective-ruler-pack";
export const PERSPECTIVE_RULER_VERSION = 1 as const;

export const VP_MIN = -2.5;
export const VP_MAX = 3.5;
export const SYM_CENTER_MIN = -1.0;
export const SYM_CENTER_MAX = 2.0;
export const HORIZON_ANGLE_MIN_DEG = -45;
export const HORIZON_ANGLE_MAX_DEG = 45;
export const RAY_DENSITY_MIN = 4;
export const RAY_DENSITY_MAX = 36;
export const OPACITY_MIN = 0.05;
export const OPACITY_MAX = 1.0;
export const SYM_DIVISIONS_MIN = 2;
export const SYM_DIVISIONS_MAX = 16;
export const MAX_CUSTOM_PRESETS = 64;
export const MAX_HISTORY_STEPS = 50;
export const MAX_PRESET_NAME_LEN = 48;
export const MAX_PRESET_NOTE_LEN = 160;
export const DIRECTION_WEIGHT_PX = 80;
export const GOLDEN_RATIO = (1 + Math.sqrt(5)) / 2;
export const PHI_INV = 1 / GOLDEN_RATIO; // ≈ 0.61803398875
export const PHI_COMPLEMENT = 1 - PHI_INV; // ≈ 0.38196601125

export const MAX_PACK_UTF8_BYTES = 1_048_576; // 1 MiB
export const MAX_PACK_DEPTH = 16;
export const MAX_PACK_NODES = 10_000;

export const COLOR_TOKEN_OPTIONS: readonly {
  readonly id: RulerColorTokenId;
  readonly label: string;
  readonly strokeVar: string;
  readonly softVar: string;
  readonly bgVar: string;
  readonly fgVar: string;
}[] = [
  {
    id: "accent",
    label: "ブルー",
    strokeVar: "var(--accent-focus)",
    softVar: "var(--tone-blue-border)",
    bgVar: "var(--tone-blue-bg)",
    fgVar: "var(--tone-blue-fg)",
  },
  {
    id: "cyan",
    label: "シアン",
    strokeVar: "var(--tone-cyan-border)",
    softVar: "var(--tone-cyan-fg)",
    bgVar: "var(--tone-cyan-bg)",
    fgVar: "var(--tone-cyan-fg)",
  },
  {
    id: "amber",
    label: "アンバー",
    strokeVar: "var(--tone-amber-border)",
    softVar: "var(--tone-amber-fg)",
    bgVar: "var(--tone-amber-bg)",
    fgVar: "var(--tone-amber-fg)",
  },
  {
    id: "purple",
    label: "パープル",
    strokeVar: "var(--tone-purple-border)",
    softVar: "var(--tone-purple-fg)",
    bgVar: "var(--tone-purple-bg)",
    fgVar: "var(--tone-purple-fg)",
  },
  {
    id: "emerald",
    label: "エメラルド",
    strokeVar: "var(--tone-emerald-border)",
    softVar: "var(--tone-emerald-fg)",
    bgVar: "var(--tone-emerald-bg)",
    fgVar: "var(--tone-emerald-fg)",
  },
];

export const COMPOSITION_GUIDE_META: readonly {
  readonly id: CompositionGuideId;
  readonly label: string;
  readonly shortLabel: string;
}[] = [
  { id: "thirds", label: "三分割", shortLabel: "三分割" },
  { id: "phi_grid", label: "黄金比", shortLabel: "黄金比" },
  { id: "golden_spiral", label: "黄金螺旋", shortLabel: "螺旋" },
  { id: "diagonal", label: "対角線", shortLabel: "対角" },
  { id: "baroque", label: "バロック対角", shortLabel: "バロック" },
  { id: "manga_b4", label: "漫画 B4 商業誌", shortLabel: "B4枠" },
  { id: "manga_a4", label: "漫画 A4 同人誌", shortLabel: "A4枠" },
];

const VALID_PERSPECTIVE_MODES = new Set<PerspectiveMode>([
  "off",
  "one_point",
  "two_point",
  "three_point",
]);
const VALID_SYMMETRY_MODES = new Set<SymmetryMode>(["line", "radial"]);
const VALID_COLOR_TOKENS = new Set<RulerColorTokenId>(COLOR_TOKEN_OPTIONS.map((c) => c.id));
const VALID_SPIRAL_ORIENTATIONS = new Set<GoldenSpiralOrientation>(["tl", "tr", "bl", "br"]);
const VALID_BINDING_SIDES = new Set<MangaBindingSide>(["right", "left"]);
const VALID_GUIDE_IDS = new Set<CompositionGuideId>(COMPOSITION_GUIDE_META.map((g) => g.id));
const FORBIDDEN_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);
function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function stripControlCharsKeepNewlineTab(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code !== 0x7f)) {
      out += text[i];
    }
  }
  return out;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

export function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.min(max, Math.max(min, value));
  return normalizeZero(clamped);
}

export function normalizeAngle360(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const mod = ((deg % 360) + 360) % 360;
  return normalizeZero(mod);
}

export function sanitizePoint(
  pt: { x?: unknown; y?: unknown } | null | undefined,
  min: number,
  max: number,
  fallback: NormalizedPoint,
): NormalizedPoint {
  const x = typeof pt?.x === "number" ? clampFinite(pt.x, min, max, fallback.x) : fallback.x;
  const y = typeof pt?.y === "number" ? clampFinite(pt.y, min, max, fallback.y) : fallback.y;
  return { x, y };
}

export function resolveColorTokenMeta(token: RulerColorTokenId) {
  return COLOR_TOKEN_OPTIONS.find((c) => c.id === token) ?? COLOR_TOKEN_OPTIONS[0];
}

export function createDefaultSettings(): PerspectiveRulerSettings {
  return {
    enabled: false,
    visible: true,
    snapEnabled: true,
    locked: false,
    perspective: {
      mode: "two_point",
      vp1: { x: -0.25, y: 0.48 },
      vp2: { x: 1.25, y: 0.48 },
      vp3: { x: 0.5, y: -0.85 },
      horizonAngleDeg: 0,
      rayDensity: 12,
      opacity: 0.72,
      colorToken: "cyan",
    },
    symmetry: {
      enabled: false,
      mode: "line",
      center: { x: 0.5, y: 0.5 },
      baseAngleDeg: 90,
      divisions: 8,
      mirror: true,
      showSamplePreview: true,
    },
    guides: {
      activeGuides: [],
      spiralOrientation: "tr",
      mangaBindingSide: "right",
    },
  };
}

export function createDefaultProjectData(): PerspectiveRulerProjectData {
  return {
    version: PERSPECTIVE_RULER_VERSION,
    settings: createDefaultSettings(),
    customPresets: [],
  };
}

export function cloneSettings(settings: PerspectiveRulerSettings): PerspectiveRulerSettings {
  return {
    enabled: settings.enabled,
    visible: settings.visible,
    snapEnabled: settings.snapEnabled,
    locked: settings.locked,
    perspective: {
      mode: settings.perspective.mode,
      vp1: { x: settings.perspective.vp1.x, y: settings.perspective.vp1.y },
      vp2: { x: settings.perspective.vp2.x, y: settings.perspective.vp2.y },
      vp3: { x: settings.perspective.vp3.x, y: settings.perspective.vp3.y },
      horizonAngleDeg: settings.perspective.horizonAngleDeg,
      rayDensity: settings.perspective.rayDensity,
      opacity: settings.perspective.opacity,
      colorToken: settings.perspective.colorToken,
    },
    symmetry: {
      enabled: settings.symmetry.enabled,
      mode: settings.symmetry.mode,
      center: { x: settings.symmetry.center.x, y: settings.symmetry.center.y },
      baseAngleDeg: settings.symmetry.baseAngleDeg,
      divisions: settings.symmetry.divisions,
      mirror: settings.symmetry.mirror,
      showSamplePreview: settings.symmetry.showSamplePreview,
    },
    guides: {
      activeGuides: [...settings.guides.activeGuides],
      spiralOrientation: settings.guides.spiralOrientation,
      mangaBindingSide: settings.guides.mangaBindingSide,
    },
  };
}

export function cloneProjectData(data: PerspectiveRulerProjectData): PerspectiveRulerProjectData {
  return {
    version: PERSPECTIVE_RULER_VERSION,
    settings: cloneSettings(data.settings),
    customPresets: data.customPresets.map((p) => ({
      ...p,
      settings: cloneSettings(p.settings),
    })),
  };
}

export function settingsEqual(a: PerspectiveRulerSettings, b: PerspectiveRulerSettings): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export const BUILTIN_PRESETS: readonly PerspectiveRulerPreset[] = [
  {
    id: "one_point_interior",
    name: "1点室内パース",
    note: "正面奥の1点消失点と水平・垂直基準線",
    builtin: true,
    settings: {
      enabled: true,
      visible: true,
      snapEnabled: true,
      locked: false,
      perspective: {
        mode: "one_point",
        vp1: { x: 0.5, y: 0.48 },
        vp2: { x: 1.25, y: 0.48 },
        vp3: { x: 0.5, y: -0.9 },
        horizonAngleDeg: 0,
        rayDensity: 12,
        opacity: 0.72,
        colorToken: "cyan",
      },
      symmetry: {
        enabled: false,
        mode: "line",
        center: { x: 0.5, y: 0.5 },
        baseAngleDeg: 90,
        divisions: 8,
        mirror: false,
        showSamplePreview: true,
      },
      guides: {
        activeGuides: [],
        spiralOrientation: "tr",
        mangaBindingSide: "right",
      },
    },
  },
  {
    id: "two_point_street",
    name: "2点街並みパース",
    note: "キャンバス外に左右VPを配した標準的な街並み構図",
    builtin: true,
    settings: {
      enabled: true,
      visible: true,
      snapEnabled: true,
      locked: false,
      perspective: {
        mode: "two_point",
        vp1: { x: -0.35, y: 0.52 },
        vp2: { x: 1.35, y: 0.52 },
        vp3: { x: 0.5, y: -1.1 },
        horizonAngleDeg: 0,
        rayDensity: 12,
        opacity: 0.72,
        colorToken: "cyan",
      },
      symmetry: {
        enabled: false,
        mode: "line",
        center: { x: 0.5, y: 0.5 },
        baseAngleDeg: 90,
        divisions: 8,
        mirror: false,
        showSamplePreview: true,
      },
      guides: {
        activeGuides: ["thirds"],
        spiralOrientation: "tr",
        mangaBindingSide: "right",
      },
    },
  },
  {
    id: "three_point_worm",
    name: "3点見上げアオリ",
    note: "上空に第3消失点を置く迫力のある見上げ構図",
    builtin: true,
    settings: {
      enabled: true,
      visible: true,
      snapEnabled: true,
      locked: false,
      perspective: {
        mode: "three_point",
        vp1: { x: -0.45, y: 0.78 },
        vp2: { x: 1.45, y: 0.78 },
        vp3: { x: 0.5, y: -0.85 },
        horizonAngleDeg: 0,
        rayDensity: 10,
        opacity: 0.74,
        colorToken: "accent",
      },
      symmetry: {
        enabled: false,
        mode: "line",
        center: { x: 0.5, y: 0.5 },
        baseAngleDeg: 90,
        divisions: 8,
        mirror: false,
        showSamplePreview: true,
      },
      guides: {
        activeGuides: [],
        spiralOrientation: "tr",
        mangaBindingSide: "right",
      },
    },
  },
  {
    id: "line_symmetry_char",
    name: "左右線対称キャラ",
    note: "中央垂直軸の線対称定規（人物・正面造形向け）",
    builtin: true,
    settings: {
      enabled: true,
      visible: true,
      snapEnabled: true,
      locked: false,
      perspective: {
        mode: "off",
        vp1: { x: 0.5, y: 0.5 },
        vp2: { x: 1.25, y: 0.5 },
        vp3: { x: 0.5, y: -0.85 },
        horizonAngleDeg: 0,
        rayDensity: 12,
        opacity: 0.72,
        colorToken: "purple",
      },
      symmetry: {
        enabled: true,
        mode: "line",
        center: { x: 0.5, y: 0.5 },
        baseAngleDeg: 90,
        divisions: 2,
        mirror: true,
        showSamplePreview: true,
      },
      guides: {
        activeGuides: [],
        spiralOrientation: "tr",
        mangaBindingSide: "right",
      },
    },
  },
  {
    id: "radial_kaleidoscope_8",
    name: "8分割万華鏡",
    note: "放射8分割＋鏡像折り返し（計16本の紋様プレビュー）",
    builtin: true,
    settings: {
      enabled: true,
      visible: true,
      snapEnabled: true,
      locked: false,
      perspective: {
        mode: "off",
        vp1: { x: 0.5, y: 0.5 },
        vp2: { x: 1.25, y: 0.5 },
        vp3: { x: 0.5, y: -0.85 },
        horizonAngleDeg: 0,
        rayDensity: 12,
        opacity: 0.75,
        colorToken: "amber",
      },
      symmetry: {
        enabled: true,
        mode: "radial",
        center: { x: 0.5, y: 0.5 },
        baseAngleDeg: 0,
        divisions: 8,
        mirror: true,
        showSamplePreview: true,
      },
      guides: {
        activeGuides: [],
        spiralOrientation: "tr",
        mangaBindingSide: "right",
      },
    },
  },
  {
    id: "manga_b4_thirds",
    name: "商業漫画 B4 原稿枠＋三分割",
    note: "B4商業誌の裁ち落とし・仕上がり・基本内枠・ノド余白と三分割",
    builtin: true,
    settings: {
      enabled: true,
      visible: true,
      snapEnabled: true,
      locked: false,
      perspective: {
        mode: "off",
        vp1: { x: 0.5, y: 0.5 },
        vp2: { x: 1.25, y: 0.5 },
        vp3: { x: 0.5, y: -0.85 },
        horizonAngleDeg: 0,
        rayDensity: 12,
        opacity: 0.8,
        colorToken: "emerald",
      },
      symmetry: {
        enabled: false,
        mode: "line",
        center: { x: 0.5, y: 0.5 },
        baseAngleDeg: 90,
        divisions: 8,
        mirror: false,
        showSamplePreview: true,
      },
      guides: {
        activeGuides: ["manga_b4", "thirds"],
        spiralOrientation: "tr",
        mangaBindingSide: "right",
      },
    },
  },
];

// ---------------------------------------------------------------------------
// Isotropic coordinate conversion & Perspective Math
// ---------------------------------------------------------------------------

function safeCanvasDim(dim: number): number {
  return Number.isFinite(dim) && dim > 0 ? dim : 1;
}

export function normToPx(pt: NormalizedPoint, canvasW: number, canvasH: number): NormalizedPoint {
  return { x: pt.x * safeCanvasDim(canvasW), y: pt.y * safeCanvasDim(canvasH) };
}

export function pxToNorm(pt: NormalizedPoint, canvasW: number, canvasH: number): NormalizedPoint {
  return {
    x: normalizeZero(pt.x / safeCanvasDim(canvasW)),
    y: normalizeZero(pt.y / safeCanvasDim(canvasH)),
  };
}

/**
 * Returns unit vectors (horizontal u, orthogonal vertical v) rotated by horizonAngleDeg
 * in isotropic document pixel space. Both SVG rendering and snap projection share this frame.
 */
export function getHorizonBasis(horizonAngleDeg: number): {
  readonly u: NormalizedPoint;
  readonly v: NormalizedPoint;
} {
  const rad =
    (clampFinite(horizonAngleDeg, HORIZON_ANGLE_MIN_DEG, HORIZON_ANGLE_MAX_DEG, 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    u: { x: normalizeZero(cos), y: normalizeZero(sin) },
    v: { x: normalizeZero(-sin), y: normalizeZero(cos) },
  };
}

/**
 * Returns horizon anchor point in normalized space (passes through VP1 in 1pt/2pt/3pt,
 * or midpoint between VP1/VP2 when 2pt horizon line is tilted by angle).
 */
export function getHorizonAnchor(config: PerspectiveRulerConfig): NormalizedPoint {
  if (config.mode === "two_point" || config.mode === "three_point") {
    return {
      x: normalizeZero((config.vp1.x + config.vp2.x) * 0.5),
      y: normalizeZero((config.vp1.y + config.vp2.y) * 0.5),
    };
  }
  return { x: config.vp1.x, y: config.vp1.y };
}

/**
 * Returns the active vanishing points for the selected perspective mode.
 */
export function getActiveVanishingPoints(config: PerspectiveRulerConfig): readonly {
  readonly id: "vp1" | "vp2" | "vp3";
  readonly label: string;
  readonly point: NormalizedPoint;
}[] {
  if (config.mode === "one_point") {
    return [{ id: "vp1", label: "VP1", point: config.vp1 }];
  }
  if (config.mode === "two_point") {
    return [
      { id: "vp1", label: "VP1", point: config.vp1 },
      { id: "vp2", label: "VP2", point: config.vp2 },
    ];
  }
  if (config.mode === "three_point") {
    return [
      { id: "vp1", label: "VP1", point: config.vp1 },
      { id: "vp2", label: "VP2", point: config.vp2 },
      { id: "vp3", label: "VP3", point: config.vp3 },
    ];
  }
  return [];
}

/**
 * Builds an infinite line clipped to an expanded viewport box [-pad, 1+pad] in normalized space.
 * Returns null for degenerate zero-direction inputs.
 */
export function buildClippedLinePx(
  originPx: NormalizedPoint,
  dirPx: NormalizedPoint,
  canvasW: number,
  canvasH: number,
  padNorm = 0.25,
): { readonly p0: NormalizedPoint; readonly p1: NormalizedPoint } | null {
  const len = Math.hypot(dirPx.x, dirPx.y);
  if (!Number.isFinite(len) || len <= 1e-9) return null;
  const dx = dirPx.x / len;
  const dy = dirPx.y / len;

  const minX = -padNorm * canvasW;
  const maxX = (1 + padNorm) * canvasW;
  const minY = -padNorm * canvasH;
  const maxY = (1 + padNorm) * canvasH;

  let tMin = -Infinity;
  let tMax = Infinity;

  if (Math.abs(dx) > 1e-9) {
    const t1 = (minX - originPx.x) / dx;
    const t2 = (maxX - originPx.x) / dx;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
  } else if (originPx.x < minX || originPx.x > maxX) {
    return null;
  }

  if (Math.abs(dy) > 1e-9) {
    const t1 = (minY - originPx.y) / dy;
    const t2 = (maxY - originPx.y) / dy;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
  } else if (originPx.y < minY || originPx.y > maxY) {
    return null;
  }

  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax < tMin) return null;

  return {
    p0: pxToNorm({ x: originPx.x + dx * tMin, y: originPx.y + dy * tMin }, canvasW, canvasH),
    p1: pxToNorm({ x: originPx.x + dx * tMax, y: originPx.y + dy * tMax }, canvasW, canvasH),
  };
}

export interface PerspectiveOverlayGeometry {
  readonly horizonLine: { readonly p0: NormalizedPoint; readonly p1: NormalizedPoint } | null;
  readonly verticalGuides: readonly {
    readonly p0: NormalizedPoint;
    readonly p1: NormalizedPoint;
  }[];
  readonly vpRays: readonly {
    readonly vpId: "vp1" | "vp2" | "vp3";
    readonly p0: NormalizedPoint;
    readonly p1: NormalizedPoint;
  }[];
  readonly handleMarkers: readonly {
    readonly id: "vp1" | "vp2" | "vp3";
    readonly label: string;
    readonly actual: NormalizedPoint;
    readonly display: NormalizedPoint;
    readonly offCanvas: boolean;
  }[];
}

export function computePerspectiveOverlayGeometry(
  config: PerspectiveRulerConfig,
  canvasW: number,
  canvasH: number,
): PerspectiveOverlayGeometry {
  if (config.mode === "off") {
    return { horizonLine: null, verticalGuides: [], vpRays: [], handleMarkers: [] };
  }
  const w = safeCanvasDim(canvasW);
  const h = safeCanvasDim(canvasH);
  const basis = getHorizonBasis(config.horizonAngleDeg);
  const anchorPx = normToPx(getHorizonAnchor(config), w, h);
  const horizonLine = buildClippedLinePx(anchorPx, basis.u, w, h, 0.25);

  const density = Math.round(clampFinite(config.rayDensity, RAY_DENSITY_MIN, RAY_DENSITY_MAX, 12));
  const vps = getActiveVanishingPoints(config);
  const vpRays: {
    vpId: "vp1" | "vp2" | "vp3";
    p0: NormalizedPoint;
    p1: NormalizedPoint;
  }[] = [];

  for (const vp of vps) {
    const vpPx = normToPx(vp.point, w, h);
    for (let i = 0; i < density; i += 1) {
      const angle = (i * Math.PI) / density;
      const dir = { x: Math.cos(angle), y: Math.sin(angle) };
      const seg = buildClippedLinePx(vpPx, dir, w, h, 0.15);
      if (seg) {
        vpRays.push({ vpId: vp.id, p0: seg.p0, p1: seg.p1 });
      }
    }
  }

  const verticalGuides: { p0: NormalizedPoint; p1: NormalizedPoint }[] = [];
  if (config.mode === "one_point" || config.mode === "two_point") {
    const steps = 4;
    for (let i = 1; i < steps; i += 1) {
      const ptPx = normToPx({ x: i / steps, y: 0.5 }, w, h);
      const seg = buildClippedLinePx(ptPx, basis.v, w, h, 0.1);
      if (seg) verticalGuides.push(seg);
    }
  }

  // Clamp off-canvas VP indicator chips onto the stage perimeter so overflow-hidden never clips them
  const handleMarkers = vps.map((vp) => {
    const offCanvas = vp.point.x < 0 || vp.point.x > 1 || vp.point.y < 0 || vp.point.y > 1;
    const display: NormalizedPoint = {
      x: clampFinite(vp.point.x, 0.03, 0.97, 0.5),
      y: clampFinite(vp.point.y, 0.05, 0.95, 0.5),
    };
    return {
      id: vp.id,
      label: vp.label,
      actual: vp.point,
      display,
      offCanvas,
    };
  });

  return { horizonLine, verticalGuides, vpRays, handleMarkers };
}

/**
 * Projects a pointer coordinate in normalized canvas space onto the best matching perspective axis
 * (vanishing point rays + horizon-rotated local horizontal/vertical axes) in isotropic pixel space.
 */
export function snapPointToPerspectiveRuler(
  settings: PerspectiveRulerSettings,
  inputPoint: NormalizedPoint,
  canvasW: number,
  canvasH: number,
  direction?: NormalizedPoint | null,
): PerspectiveSnapResult {
  const safeFallback: NormalizedPoint = {
    x: Number.isFinite(inputPoint?.x) ? normalizeZero(inputPoint.x) : 0.5,
    y: Number.isFinite(inputPoint?.y) ? normalizeZero(inputPoint.y) : 0.5,
  };

  if (
    !inputPoint ||
    !Number.isFinite(inputPoint.x) ||
    !Number.isFinite(inputPoint.y) ||
    !settings.enabled ||
    !settings.snapEnabled ||
    settings.perspective.mode === "off"
  ) {
    return {
      snapped: false,
      point: safeFallback,
      axisId: null,
      axisLabel: null,
      axisKind: null,
      distancePx: 0,
      segment: null,
    };
  }

  const w = safeCanvasDim(canvasW);
  const h = safeCanvasDim(canvasH);
  const pPx = normToPx(inputPoint, w, h);
  const basis = getHorizonBasis(settings.perspective.horizonAngleDeg);
  const mode = settings.perspective.mode;

  // Direction vector in isotropic pixel space
  let dirUnit: NormalizedPoint | null = null;
  let validDirection: NormalizedPoint | null = null;
  if (direction && Number.isFinite(direction.x) && Number.isFinite(direction.y)) {
    const dirPxX = direction.x * w;
    const dirPxY = direction.y * h;
    const dirLen = Math.hypot(dirPxX, dirPxY);
    if (Number.isFinite(dirLen) && dirLen >= 1) {
      dirUnit = { x: dirPxX / dirLen, y: dirPxY / dirLen };
      validDirection = direction;
    }
  }

  interface Candidate {
    id: string;
    label: string;
    kind: SnapAxisSegment["kind"];
    originPx: NormalizedPoint;
    unitDirPx: NormalizedPoint;
    projPx: NormalizedPoint;
    distancePx: number;
    score: number;
  }

  const candidates: Candidate[] = [];
  const seenVpPx: NormalizedPoint[] = [];

  const pushLineCandidate = (
    id: string,
    label: string,
    kind: SnapAxisSegment["kind"],
    originPx: NormalizedPoint,
    rawDirPx: NormalizedPoint,
  ) => {
    const len = Math.hypot(rawDirPx.x, rawDirPx.y);
    if (!Number.isFinite(len) || len <= 1e-6) return;
    const ux = rawDirPx.x / len;
    const uy = rawDirPx.y / len;

    // Perpendicular projection in isotropic pixel space
    const relX = pPx.x - originPx.x;
    const relY = pPx.y - originPx.y;
    const t = relX * ux + relY * uy;
    const projX = originPx.x + t * ux;
    const projY = originPx.y + t * uy;
    const distancePx = Math.hypot(pPx.x - projX, pPx.y - projY);

    let score = distancePx;
    if (dirUnit) {
      const absCos = Math.min(1, Math.abs(dirUnit.x * ux + dirUnit.y * uy));
      score = distancePx + (1 - absCos) * DIRECTION_WEIGHT_PX;
    }

    candidates.push({
      id,
      label,
      kind,
      originPx,
      unitDirPx: { x: ux, y: uy },
      projPx: { x: projX, y: projY },
      distancePx,
      score,
    });
  };

  // Deduplicated active VP rays
  const vps = getActiveVanishingPoints(settings.perspective);
  for (const vp of vps) {
    const vpPx = normToPx(vp.point, w, h);
    const isDuplicate = seenVpPx.some(
      (prev) => Math.hypot(prev.x - vpPx.x, prev.y - vpPx.y) <= 1e-4,
    );
    if (isDuplicate) continue;
    seenVpPx.push(vpPx);

    // Degenerate case: pointer coincides with vanishing point -> skip VP ray (zero-div safe)
    const distToVp = Math.hypot(pPx.x - vpPx.x, pPx.y - vpPx.y);
    if (distToVp <= 1e-6) continue;

    // Candidate ray direction connects VP to anchor point (or direction vector if provided).
    // When snapping a stroke point moving along `direction`, we evaluate the ray passing through
    // the point itself toward VP vs rays from VP to a fixed grid.
    const rayDir = { x: pPx.x - vpPx.x, y: pPx.y - vpPx.y };
    if (validDirection) {
      const anchorPx = {
        x: pPx.x - validDirection.x * w,
        y: pPx.y - validDirection.y * h,
      };
      const anchorToVp = { x: anchorPx.x - vpPx.x, y: anchorPx.y - vpPx.y };
      if (Math.hypot(anchorToVp.x, anchorToVp.y) > 1e-6) {
        pushLineCandidate(vp.id, `${vp.label} 放射線`, vp.id, vpPx, anchorToVp);
      } else {
        pushLineCandidate(vp.id, `${vp.label} 放射線`, vp.id, vpPx, rayDir);
      }
    } else {
      // Without direction vector: evaluate nearest discrete grid ray radiating from this VP
      const density = Math.round(
        clampFinite(settings.perspective.rayDensity, RAY_DENSITY_MIN, RAY_DENSITY_MAX, 12),
      );
      const stepRad = Math.PI / density;
      const angle = Math.atan2(rayDir.y, rayDir.x);
      const nearestIndex = Math.round(angle / stepRad);
      const snappedAngle = nearestIndex * stepRad;
      pushLineCandidate(`${vp.id}-ray-${nearestIndex}`, `${vp.label} 放射線`, vp.id, vpPx, {
        x: Math.cos(snappedAngle),
        y: Math.sin(snappedAngle),
      });
    }
  }

  // Horizon-rotated local horizontal axis (1pt mode, plus horizon line itself when near it)
  if (mode === "one_point") {
    const anchor = validDirection
      ? { x: pPx.x - validDirection.x * w, y: pPx.y - validDirection.y * h }
      : normToPx(getHorizonAnchor(settings.perspective), w, h);
    pushLineCandidate("horizon", "水平軸", "horizon", anchor, basis.u);
    pushLineCandidate("vertical", "垂直軸", "vertical", anchor, basis.v);
  } else if (mode === "two_point") {
    if (validDirection) {
      const anchor = { x: pPx.x - validDirection.x * w, y: pPx.y - validDirection.y * h };
      pushLineCandidate("vertical", "垂直軸", "vertical", anchor, basis.v);
    } else {
      // Match rendered vertical guides (x = 1/4, 2/4, 3/4) so VP1/VP2 rays are genuinely reachable
      for (const frac of [0.25, 0.5, 0.75] as const) {
        const gAnchor = normToPx({ x: frac, y: 0.5 }, w, h);
        pushLineCandidate(`vertical-${frac}`, "垂直軸", "vertical", gAnchor, basis.v);
      }
    }
  }

  if (candidates.length === 0) {
    return {
      snapped: false,
      point: safeFallback,
      axisId: null,
      axisLabel: null,
      axisKind: null,
      distancePx: 0,
      segment: null,
    };
  }

  candidates.sort((a, b) => a.score - b.score);
  const best = candidates[0];
  const clipped = buildClippedLinePx(best.originPx, best.unitDirPx, w, h, 0.2);
  const segment: SnapAxisSegment | null = clipped
    ? {
        id: best.id,
        label: best.label,
        kind: best.kind,
        p0: clipped.p0,
        p1: clipped.p1,
      }
    : null;

  return {
    snapped: true,
    point: pxToNorm(best.projPx, w, h),
    axisId: best.id,
    axisLabel: best.label,
    axisKind: best.kind,
    distancePx: normalizeZero(best.distancePx),
    segment,
  };
}

// ---------------------------------------------------------------------------
// Symmetry Ruler Math (Line & Radial / Kaleidoscope)
// ---------------------------------------------------------------------------

/**
 * Reflects a point in isotropic pixel space across a line passing through `centerPx`
 * at angle `axisRad`. Applying twice recovers the original point (<= 1e-6 error).
 */
export function reflectPointPx(
  ptPx: NormalizedPoint,
  centerPx: NormalizedPoint,
  axisRad: number,
): NormalizedPoint {
  const dx = ptPx.x - centerPx.x;
  const dy = ptPx.y - centerPx.y;
  const c = Math.cos(2 * axisRad);
  const s = Math.sin(2 * axisRad);
  return {
    x: normalizeZero(centerPx.x + dx * c + dy * s),
    y: normalizeZero(centerPx.y + dx * s - dy * c),
  };
}

export function rotatePointPx(
  ptPx: NormalizedPoint,
  centerPx: NormalizedPoint,
  deltaRad: number,
): NormalizedPoint {
  const dx = ptPx.x - centerPx.x;
  const dy = ptPx.y - centerPx.y;
  const c = Math.cos(deltaRad);
  const s = Math.sin(deltaRad);
  return {
    x: normalizeZero(centerPx.x + dx * c - dy * s),
    y: normalizeZero(centerPx.y + dx * s + dy * c),
  };
}

export function computeSymmetryAxes(
  config: SymmetryRulerConfig,
  canvasW: number,
  canvasH: number,
): readonly SymmetryAxisLine[] {
  if (!config.enabled) return [];
  const w = safeCanvasDim(canvasW);
  const h = safeCanvasDim(canvasH);
  const centerPx = normToPx(config.center, w, h);
  const baseDeg = normalizeAngle360(config.baseAngleDeg);
  const count =
    config.mode === "line"
      ? 1
      : Math.round(clampFinite(config.divisions, SYM_DIVISIONS_MIN, SYM_DIVISIONS_MAX, 8));

  const lines: SymmetryAxisLine[] = [];
  for (let i = 0; i < count; i += 1) {
    const angleDeg = normalizeAngle360(baseDeg + (i * 180) / count);
    const rad = (angleDeg * Math.PI) / 180;
    const clipped = buildClippedLinePx(
      centerPx,
      { x: Math.cos(rad), y: Math.sin(rad) },
      w,
      h,
      0.15,
    );
    if (clipped) {
      lines.push({
        index: i,
        angleDeg,
        primary: i === 0,
        p0: clipped.p0,
        p1: clipped.p1,
      });
    }
  }
  return lines;
}

/**
 * Deterministically transforms an input polyline into 2..32 symmetry stroke copies
 * in isotropic document pixel space, filtering out any non-finite points.
 */
export function computeSymmetryStrokeCopies(
  config: SymmetryRulerConfig,
  inputPoints: readonly NormalizedPoint[],
  canvasW: number,
  canvasH: number,
): readonly SymmetryStrokeCopy[] {
  const validNorm = inputPoints.filter(
    (p) => Boolean(p) && Number.isFinite(p.x) && Number.isFinite(p.y),
  );
  if (!config.enabled || validNorm.length === 0) return [];

  const w = safeCanvasDim(canvasW);
  const h = safeCanvasDim(canvasH);
  const centerPx = normToPx(config.center, w, h);
  const baseRad = (normalizeAngle360(config.baseAngleDeg) * Math.PI) / 180;
  const ptsPx = validNorm.map((p) => normToPx(p, w, h));

  if (config.mode === "line") {
    const mirroredPts = ptsPx.map((p) => pxToNorm(reflectPointPx(p, centerPx, baseRad), w, h));
    return [
      { index: 0, sector: 0, mirrored: false, points: validNorm },
      { index: 1, sector: 0, mirrored: true, points: mirroredPts },
    ];
  }

  const divisions = Math.round(
    clampFinite(config.divisions, SYM_DIVISIONS_MIN, SYM_DIVISIONS_MAX, 8),
  );
  const copies: SymmetryStrokeCopy[] = [];
  let copyIdx = 0;

  for (let sector = 0; sector < divisions; sector += 1) {
    const sectorRad = (sector * 2 * Math.PI) / divisions;
    const rotatedPx = ptsPx.map((p) => rotatePointPx(p, centerPx, sectorRad));
    copies.push({
      index: copyIdx++,
      sector,
      mirrored: false,
      points: rotatedPx.map((p) => pxToNorm(p, w, h)),
    });

    if (config.mirror) {
      // True reflection across the sector's base axis (not 360/(2N) rotation!)
      const axisRad = baseRad + sectorRad;
      const reflectedPx = rotatedPx.map((p) => reflectPointPx(p, centerPx, axisRad));
      copies.push({
        index: copyIdx++,
        sector,
        mirrored: true,
        points: reflectedPx.map((p) => pxToNorm(p, w, h)),
      });
    }
  }

  return copies;
}

export function buildSymmetrySampleStroke(config: SymmetryRulerConfig): readonly NormalizedPoint[] {
  const rad = (normalizeAngle360(config.baseAngleDeg) * Math.PI) / 180;
  const c = config.center;
  const samples = [
    { r: 0.14, a: rad + 0.12 },
    { r: 0.2, a: rad + 0.24 },
    { r: 0.25, a: rad + 0.19 },
    { r: 0.29, a: rad + 0.34 },
  ];
  return samples.map((s) => ({
    x: normalizeZero(c.x + Math.cos(s.a) * s.r),
    y: normalizeZero(c.y + Math.sin(s.a) * s.r),
  }));
}

// ---------------------------------------------------------------------------
// Composition & Manga Frame Guides Geometry
// ---------------------------------------------------------------------------

export function computePhiGridLines(): {
  readonly ratios: readonly [number, number];
} {
  return {
    ratios: [PHI_COMPLEMENT, PHI_INV],
  };
}

/**
 * Generates an exact Golden Spiral (nested squares + contiguous quarter-circle arcs)
 * with radius ratio r_{i+1}/r_i === 1/φ across all 4 orientations (tl, tr, bl, br).
 */
export function computeGoldenSpiralGeometry(
  orientation: GoldenSpiralOrientation,
  canvasW: number,
  canvasH: number,
  iterations = 7,
): GoldenSpiralGeometry {
  const w = safeCanvasDim(canvasW);
  const h = safeCanvasDim(canvasH);

  // Build canonical spiral inside unit [0, 1] x [0, 1] aspect-aware box oriented toward bottom-right
  // Wait: to keep true circular quarter-arcs with exact 1/φ radius ratio in normalized/pixel space,
  // we construct the golden rectangle inscribed inside the canvas (aspect φ:1 or 1:φ).
  const isLandscape = w >= h;
  let rectW = isLandscape ? w : h * GOLDEN_RATIO;
  let rectH = isLandscape ? w / GOLDEN_RATIO : h;
  if (rectW > w) {
    const k = w / rectW;
    rectW *= k;
    rectH *= k;
  }
  if (rectH > h) {
    const k = h / rectH;
    rectW *= k;
    rectH *= k;
  }
  const offX = (w - rectW) / 2;
  const offY = (h - rectH) / 2;

  const flipX = orientation === "tl" || orientation === "bl";
  const flipY = orientation === "tl" || orientation === "tr";

  const mapPt = (px: number, py: number): NormalizedPoint => {
    const lx = flipX ? offX + rectW - (px - offX) : px;
    const ly = flipY ? offY + rectH - (py - offY) : py;
    return pxToNorm({ x: lx, y: ly }, w, h);
  };

  let rx = offX;
  let ry = offY;
  let rw = rectW;
  let rh = rectH;

  const arcs: GoldenSpiralArc[] = [];
  const pathParts: string[] = [];

  for (let i = 0; i < iterations; i += 1) {
    const side = Math.min(rw, rh);
    const dir = i % 4;
    let sx = rx;
    let sy = ry;
    let ex = rx;
    let ey = ry;
    let cx = rx;
    let cy = ry;
    let sqX = rx;
    let sqY = ry;

    if (dir === 0) {
      // Left square (start bottom-left -> end top-right)
      sqX = rx;
      sqY = ry;
      cx = rx + side;
      cy = ry + side;
      sx = rx;
      sy = ry + side;
      ex = rx + side;
      ey = ry;
      rx += side;
      rw -= side;
    } else if (dir === 1) {
      // Top square (start top-left -> end bottom-right)
      sqX = rx;
      sqY = ry;
      cx = rx;
      cy = ry + side;
      sx = rx;
      sy = ry;
      ex = rx + side;
      ey = ry + side;
      ry += side;
      rh -= side;
    } else if (dir === 2) {
      // Right square (start top-right -> end bottom-left)
      sqX = rx + rw - side;
      sqY = ry;
      cx = sqX;
      cy = sqY;
      sx = sqX + side;
      sy = sqY;
      ex = sqX;
      ey = sqY + side;
      rw -= side;
    } else {
      // Bottom square (start bottom-right -> end top-left)
      sqX = rx;
      sqY = ry + rh - side;
      cx = sqX + side;
      cy = sqY;
      sx = sqX + side;
      sy = sqY + side;
      ex = sqX;
      ey = sqY;
      rh -= side;
    }

    const startPoint = mapPt(sx, sy);
    const endPoint = mapPt(ex, ey);
    const center = mapPt(cx, cy);
    const sweepFlag = flipX !== flipY ? 0 : 1;
    const rxNorm = side / w;
    const ryNorm = side / h;
    const cmd = `A ${rxNorm.toFixed(6)} ${ryNorm.toFixed(6)} 0 0 ${sweepFlag} ${endPoint.x.toFixed(6)} ${endPoint.y.toFixed(6)}`;

    if (i === 0) {
      pathParts.push(`M ${startPoint.x.toFixed(6)} ${startPoint.y.toFixed(6)}`);
    }
    pathParts.push(cmd);

    const rectTopLeft = mapPt(sqX, sqY);
    const rectBotRight = mapPt(sqX + side, sqY + side);

    arcs.push({
      index: i,
      rect: {
        x: Math.min(rectTopLeft.x, rectBotRight.x),
        y: Math.min(rectTopLeft.y, rectBotRight.y),
        width: Math.abs(rectBotRight.x - rectTopLeft.x),
        height: Math.abs(rectBotRight.y - rectTopLeft.y),
      },
      center,
      radius: side,
      startPoint,
      endPoint,
      svgArcCommand: cmd,
    });
  }

  const focusPoint = mapPt(rx + rw * 0.5, ry + rh * 0.5);
  return {
    orientation,
    focusPoint,
    arcs,
    pathD: pathParts.join(" "),
  };
}

const MANGA_SPECS = {
  manga_b4: {
    label: "B4 商業誌",
    paperW: 257,
    paperH: 364,
    bleedW: 230,
    bleedH: 320,
    trimW: 220,
    trimH: 310,
    innerW: 180,
    innerH: 270,
    gutterMm: 20,
  },
  manga_a4: {
    label: "A4 同人誌 (B5仕上)",
    paperW: 210,
    paperH: 297,
    bleedW: 188,
    bleedH: 263,
    trimW: 182,
    trimH: 257,
    innerW: 150,
    innerH: 220,
    gutterMm: 16,
  },
} as const;

export function computeMangaFrameGeometry(
  guideId: "manga_b4" | "manga_a4",
  bindingSide: MangaBindingSide,
  canvasW: number,
  canvasH: number,
): MangaFrameGeometry {
  const spec = MANGA_SPECS[guideId];
  const w = safeCanvasDim(canvasW);
  const h = safeCanvasDim(canvasH);
  const scalePxPerMm = Math.min(w / spec.paperW, h / spec.paperH);

  const centerRect = (mmW: number, mmH: number): MangaFrameRectPx => {
    const rw = mmW * scalePxPerMm;
    const rh = mmH * scalePxPerMm;
    return {
      x: normalizeZero((w - rw) / 2),
      y: normalizeZero((h - rh) / 2),
      width: normalizeZero(rw),
      height: normalizeZero(rh),
    };
  };

  const paperPx = centerRect(spec.paperW, spec.paperH);
  const bleedPx = centerRect(spec.bleedW, spec.bleedH);
  const trimPx = centerRect(spec.trimW, spec.trimH);
  const innerPx = centerRect(spec.innerW, spec.innerH);
  const gutterW = spec.gutterMm * scalePxPerMm;
  const gutterPx: MangaFrameRectPx = {
    x: bindingSide === "right" ? normalizeZero(trimPx.x + trimPx.width - gutterW) : trimPx.x,
    y: trimPx.y,
    width: normalizeZero(gutterW),
    height: trimPx.height,
  };

  return {
    guideId,
    label: spec.label,
    bindingSide,
    scalePxPerMm,
    paperPx,
    bleedPx,
    trimPx,
    innerPx,
    gutterPx,
  };
}

// ---------------------------------------------------------------------------
// Validation & Normalization
// ---------------------------------------------------------------------------

export function validatePresetName(
  rawName: string,
  existingPresets: readonly PerspectiveRulerPreset[],
  ignoreId?: string,
): ValidationResult<string> {
  if (typeof rawName !== "string") {
    return { ok: false, error: "プリセット名は文字列で入力してください。" };
  }
  if (hasControlChar(rawName)) {
    return { ok: false, error: "プリセット名に制御文字は使用できません。" };
  }
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "プリセット名を入力してください。" };
  }
  if (trimmed.length > MAX_PRESET_NAME_LEN) {
    return {
      ok: false,
      error: `プリセット名は${MAX_PRESET_NAME_LEN}文字以内で入力してください。`,
    };
  }
  const normKey = trimmed.toLocaleLowerCase("ja");
  const dup = existingPresets.find(
    (p) => p.id !== ignoreId && p.name.trim().toLocaleLowerCase("ja") === normKey,
  );
  if (dup) {
    return { ok: false, error: `同じ名前のプリセット「${dup.name}」がすでに存在します。` };
  }
  return { ok: true, value: trimmed };
}

export function sanitizeNoteText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return stripControlCharsKeepNewlineTab(raw).slice(0, MAX_PRESET_NOTE_LEN);
}

export function sanitizeSettingsStrict(raw: unknown): ValidationResult<PerspectiveRulerSettings> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "設定データの形式が不正です。" };
  }
  const r = raw as Record<string, unknown>;
  if (
    typeof r.enabled !== "boolean" ||
    typeof r.visible !== "boolean" ||
    typeof r.snapEnabled !== "boolean" ||
    typeof r.locked !== "boolean"
  ) {
    return { ok: false, error: "基本フラグの形式が不正です。" };
  }
  const p = r.perspective;
  if (!p || typeof p !== "object" || Array.isArray(p)) {
    return { ok: false, error: "透視定規設定が欠落しています。" };
  }
  const po = p as Record<string, unknown>;
  if (typeof po.mode !== "string" || !VALID_PERSPECTIVE_MODES.has(po.mode as PerspectiveMode)) {
    return { ok: false, error: "透視モードが不正です。" };
  }
  if (
    typeof po.colorToken !== "string" ||
    !VALID_COLOR_TOKENS.has(po.colorToken as RulerColorTokenId)
  ) {
    return { ok: false, error: "ガイド色トークンが不正です。" };
  }
  const checkPt = (
    val: unknown,
    min: number,
    max: number,
    label: string,
  ): NormalizedPoint | null => {
    if (!val || typeof val !== "object" || Array.isArray(val)) return null;
    const pt = val as Record<string, unknown>;
    if (
      typeof pt.x !== "number" ||
      typeof pt.y !== "number" ||
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y) ||
      pt.x < min ||
      pt.x > max ||
      pt.y < min ||
      pt.y > max
    ) {
      void label;
      return null;
    }
    return { x: normalizeZero(pt.x), y: normalizeZero(pt.y) };
  };

  const vp1 = checkPt(po.vp1, VP_MIN, VP_MAX, "VP1");
  const vp2 = checkPt(po.vp2, VP_MIN, VP_MAX, "VP2");
  const vp3 = checkPt(po.vp3, VP_MIN, VP_MAX, "VP3");
  if (!vp1 || !vp2 || !vp3) {
    return { ok: false, error: `消失点座標は ${VP_MIN}〜${VP_MAX} の有限数値で指定してください。` };
  }
  if (
    typeof po.horizonAngleDeg !== "number" ||
    !Number.isFinite(po.horizonAngleDeg) ||
    po.horizonAngleDeg < HORIZON_ANGLE_MIN_DEG ||
    po.horizonAngleDeg > HORIZON_ANGLE_MAX_DEG
  ) {
    return { ok: false, error: "水平線角度が範囲外です。" };
  }
  if (
    typeof po.rayDensity !== "number" ||
    !Number.isFinite(po.rayDensity) ||
    !Number.isInteger(po.rayDensity) ||
    po.rayDensity < RAY_DENSITY_MIN ||
    po.rayDensity > RAY_DENSITY_MAX
  ) {
    return { ok: false, error: "放射線本数は4〜36の整数で指定してください。" };
  }
  if (
    typeof po.opacity !== "number" ||
    !Number.isFinite(po.opacity) ||
    po.opacity < OPACITY_MIN ||
    po.opacity > OPACITY_MAX
  ) {
    return { ok: false, error: "ガイド不透明度が範囲外です。" };
  }

  const s = r.symmetry;
  if (!s || typeof s !== "object" || Array.isArray(s)) {
    return { ok: false, error: "対称定規設定が欠落しています。" };
  }
  const so = s as Record<string, unknown>;
  if (
    typeof so.enabled !== "boolean" ||
    typeof so.mirror !== "boolean" ||
    typeof so.showSamplePreview !== "boolean" ||
    typeof so.mode !== "string" ||
    !VALID_SYMMETRY_MODES.has(so.mode as SymmetryMode)
  ) {
    return { ok: false, error: "対称定規の形式が不正です。" };
  }
  const center = checkPt(so.center, SYM_CENTER_MIN, SYM_CENTER_MAX, "中心");
  if (!center) {
    return { ok: false, error: "対称中心座標が範囲外です。" };
  }
  if (
    typeof so.baseAngleDeg !== "number" ||
    !Number.isFinite(so.baseAngleDeg) ||
    so.baseAngleDeg < 0 ||
    so.baseAngleDeg > 360
  ) {
    return { ok: false, error: "対称基準角度が範囲外です。" };
  }
  if (
    typeof so.divisions !== "number" ||
    !Number.isFinite(so.divisions) ||
    !Number.isInteger(so.divisions) ||
    so.divisions < SYM_DIVISIONS_MIN ||
    so.divisions > SYM_DIVISIONS_MAX
  ) {
    return { ok: false, error: "分割数は2〜16の整数で指定してください。" };
  }

  const g = r.guides;
  if (!g || typeof g !== "object" || Array.isArray(g)) {
    return { ok: false, error: "構図ガイド設定が欠落しています。" };
  }
  const go = g as Record<string, unknown>;
  if (!Array.isArray(go.activeGuides)) {
    return { ok: false, error: "構図ガイド一覧が配列ではありません。" };
  }
  const dedupGuides: CompositionGuideId[] = [];
  const seenGuides = new Set<CompositionGuideId>();
  for (const item of go.activeGuides) {
    if (typeof item !== "string" || !VALID_GUIDE_IDS.has(item as CompositionGuideId)) {
      return { ok: false, error: "未知の構図ガイドIDが含まれています。" };
    }
    const gid = item as CompositionGuideId;
    if (!seenGuides.has(gid)) {
      seenGuides.add(gid);
      dedupGuides.push(gid);
    }
  }
  if (
    typeof go.spiralOrientation !== "string" ||
    !VALID_SPIRAL_ORIENTATIONS.has(go.spiralOrientation as GoldenSpiralOrientation)
  ) {
    return { ok: false, error: "黄金螺旋の向きが不正です。" };
  }
  if (
    typeof go.mangaBindingSide !== "string" ||
    !VALID_BINDING_SIDES.has(go.mangaBindingSide as MangaBindingSide)
  ) {
    return { ok: false, error: "漫画原稿の綴じ側指定が不正です。" };
  }

  return {
    ok: true,
    value: {
      enabled: r.enabled,
      visible: r.visible,
      snapEnabled: r.snapEnabled,
      locked: r.locked,
      perspective: {
        mode: po.mode as PerspectiveMode,
        vp1,
        vp2,
        vp3,
        horizonAngleDeg: normalizeZero(po.horizonAngleDeg),
        rayDensity: po.rayDensity,
        opacity: normalizeZero(po.opacity),
        colorToken: po.colorToken as RulerColorTokenId,
      },
      symmetry: {
        enabled: so.enabled,
        mode: so.mode as SymmetryMode,
        center,
        baseAngleDeg: normalizeAngle360(so.baseAngleDeg),
        divisions: so.divisions,
        mirror: so.mirror,
        showSamplePreview: so.showSamplePreview,
      },
      guides: {
        activeGuides: dedupGuides,
        spiralOrientation: go.spiralOrientation as GoldenSpiralOrientation,
        mangaBindingSide: go.mangaBindingSide as MangaBindingSide,
      },
    },
  };
}

export function sanitizeProjectDataForLoad(raw: unknown): PerspectiveRulerProjectData {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return createDefaultProjectData();
  }
  const obj = raw as Record<string, unknown>;
  const settingsRes = sanitizeSettingsStrict(obj.settings);
  const settings =
    settingsRes.ok && settingsRes.value ? settingsRes.value : createDefaultSettings();
  const customPresets: PerspectiveRulerPreset[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();

  if (Array.isArray(obj.customPresets)) {
    for (const entry of obj.customPresets) {
      if (customPresets.length >= MAX_CUSTOM_PRESETS) break;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.id !== "string" || !e.id.trim() || hasControlChar(e.id)) continue;
      if (typeof e.name !== "string" || hasControlChar(e.name)) continue;
      const name = e.name.trim();
      if (!name || name.length > MAX_PRESET_NAME_LEN) continue;
      const normName = name.toLocaleLowerCase("ja");
      if (seenIds.has(e.id) || seenNames.has(normName)) continue;
      const sr = sanitizeSettingsStrict(e.settings);
      if (!sr.ok || !sr.value) continue;
      seenIds.add(e.id);
      seenNames.add(normName);
      customPresets.push({
        id: e.id.trim(),
        name,
        note: sanitizeNoteText(e.note),
        builtin: false,
        settings: sr.value,
      });
    }
  }

  return {
    version: PERSPECTIVE_RULER_VERSION,
    settings,
    customPresets,
  };
}

// ---------------------------------------------------------------------------
// Strict Pre-JSON.parse Raw Text Lexical Scanner (Security & Bounds)
// ---------------------------------------------------------------------------

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function decodeJsonStringLiteral(
  raw: string,
  startQuoteIdx: number,
): {
  readonly ok: boolean;
  readonly decoded?: string;
  readonly endIdx?: number;
  readonly error?: string;
} {
  let out = "";
  let i = startQuoteIdx + 1;
  while (i < raw.length) {
    const ch = raw[i];
    const code = raw.charCodeAt(i);
    if (code < 0x20) {
      return { ok: false, error: "JSON文字列内に生の制御文字が含まれています。" };
    }
    if (ch === '"') {
      return { ok: true, decoded: out, endIdx: i };
    }
    if (ch === "\\") {
      if (i + 1 >= raw.length) {
        return { ok: false, error: "JSONエスケープが途中で終了しています。" };
      }
      const esc = raw[i + 1];
      if (esc === '"' || esc === "\\" || esc === "/") {
        out += esc;
        i += 2;
      } else if (esc === "b") {
        out += "\b";
        i += 2;
      } else if (esc === "f") {
        out += "\f";
        i += 2;
      } else if (esc === "n") {
        out += "\n";
        i += 2;
      } else if (esc === "r") {
        out += "\r";
        i += 2;
      } else if (esc === "t") {
        out += "\t";
        i += 2;
      } else if (esc === "u") {
        const hex = raw.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          return { ok: false, error: "不正なUnicodeエスケープが含まれています。" };
        }
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 6;
      } else {
        return { ok: false, error: "未知のJSONエスケープが含まれています。" };
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return { ok: false, error: "JSON文字列が閉じられていません。" };
}

/**
 * Scans raw JSON text BEFORE `JSON.parse`:
 * - UTF-8 byte length <= 1 MiB
 * - max nesting depth <= 16
 * - total JSON value nodes <= 10,000
 * - rejects polluted keys (__proto__, constructor, prototype) and control-char keys
 *   INCLUDING \uXXXX-escaped forms, strictly in object KEY positions (never false-positives string values)
 */
export function validateRawJsonTextSafety(rawText: string): ValidationResult<true> {
  if (typeof rawText !== "string") {
    return { ok: false, error: "JSONテキストが文字列ではありません。" };
  }
  const bytes = utf8ByteLength(rawText);
  if (bytes > MAX_PACK_UTF8_BYTES) {
    return {
      ok: false,
      error: `JSONサイズが上限（1 MiB）を超えています（${bytes.toLocaleString()} bytes）。`,
    };
  }
  if (rawText.trim().length === 0) {
    return { ok: false, error: "JSONテキストが空です。" };
  }

  let depth = 0;
  let nodes = 0;
  const containerStack: Array<{ type: "obj" | "arr"; expectKey: boolean }> = [];

  let i = 0;
  const n = rawText.length;

  const skipWs = () => {
    while (i < n) {
      const c = rawText.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i += 1;
      else break;
    }
  };

  const countNode = (): boolean => {
    nodes += 1;
    return nodes <= MAX_PACK_NODES;
  };

  while (i < n) {
    skipWs();
    if (i >= n) break;
    const ch = rawText[i];
    const top = containerStack[containerStack.length - 1];

    if (ch === "{") {
      depth += 1;
      if (depth > MAX_PACK_DEPTH) {
        return { ok: false, error: `JSONのネスト深さが上限（${MAX_PACK_DEPTH}）を超えています。` };
      }
      if (!countNode()) {
        return {
          ok: false,
          error: `JSONのノード数が上限（${MAX_PACK_NODES.toLocaleString()}）を超えています。`,
        };
      }
      containerStack.push({ type: "obj", expectKey: true });
      i += 1;
      continue;
    }
    if (ch === "[") {
      depth += 1;
      if (depth > MAX_PACK_DEPTH) {
        return { ok: false, error: `JSONのネスト深さが上限（${MAX_PACK_DEPTH}）を超えています。` };
      }
      if (!countNode()) {
        return {
          ok: false,
          error: `JSONのノード数が上限（${MAX_PACK_NODES.toLocaleString()}）を超えています。`,
        };
      }
      containerStack.push({ type: "arr", expectKey: false });
      i += 1;
      continue;
    }
    if (ch === "}" || ch === "]") {
      depth -= 1;
      if (depth < 0) return { ok: false, error: "JSONの括弧対応が不正です。" };
      containerStack.pop();
      i += 1;
      continue;
    }
    if (ch === ":") {
      if (top && top.type === "obj") top.expectKey = false;
      i += 1;
      continue;
    }
    if (ch === ",") {
      if (top && top.type === "obj") top.expectKey = true;
      i += 1;
      continue;
    }
    if (ch === '"') {
      const dec = decodeJsonStringLiteral(rawText, i);
      if (!dec.ok || dec.decoded === undefined || dec.endIdx === undefined) {
        return { ok: false, error: dec.error ?? "JSON文字列の解析に失敗しました。" };
      }
      if (top && top.type === "obj" && top.expectKey) {
        // Object KEY position
        if (FORBIDDEN_KEYS.has(dec.decoded)) {
          return { ok: false, error: `禁止された汚染キー「${dec.decoded}」が含まれています。` };
        }
        if (hasControlChar(dec.decoded)) {
          return { ok: false, error: "オブジェクトキーに制御文字が含まれています。" };
        }
        top.expectKey = false;
      } else {
        // String VALUE position (counted as a JSON value node; never rejected for key-like text)
        if (!countNode()) {
          return {
            ok: false,
            error: `JSONのノード数が上限（${MAX_PACK_NODES.toLocaleString()}）を超えています。`,
          };
        }
      }
      i = dec.endIdx + 1;
      continue;
    }

    // Number / true / false / null
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      if (!countNode()) {
        return {
          ok: false,
          error: `JSONのノード数が上限（${MAX_PACK_NODES.toLocaleString()}）を超えています。`,
        };
      }
      while (i < n && /[0-9eE.+-]/.test(rawText[i])) i += 1;
      continue;
    }
    if (rawText.startsWith("true", i) || rawText.startsWith("null", i)) {
      if (!countNode()) {
        return {
          ok: false,
          error: `JSONのノード数が上限（${MAX_PACK_NODES.toLocaleString()}）を超えています。`,
        };
      }
      i += 4;
      continue;
    }
    if (rawText.startsWith("false", i)) {
      if (!countNode()) {
        return {
          ok: false,
          error: `JSONのノード数が上限（${MAX_PACK_NODES.toLocaleString()}）を超えています。`,
        };
      }
      i += 5;
      continue;
    }

    return { ok: false, error: "JSON構文が不正です。" };
  }

  if (depth !== 0) {
    return { ok: false, error: "JSONの括弧が閉じられていません。" };
  }
  return { ok: true, value: true };
}

export function exportSharePackJson(data: PerspectiveRulerProjectData): string {
  const pack: PerspectiveRulerSharePack = {
    format: PERSPECTIVE_RULER_PACK_FORMAT,
    version: PERSPECTIVE_RULER_VERSION,
    activeSettings: cloneSettings(data.settings),
    presets: data.customPresets.map((p) => ({
      id: p.id,
      name: p.name,
      note: p.note,
      builtin: false,
      settings: cloneSettings(p.settings),
    })),
  };
  return JSON.stringify(pack, null, 2);
}

export function parseSharePackJson(rawText: string): ParseSharePackResult {
  const safe = validateRawJsonTextSafety(rawText);
  if (!safe.ok) {
    return { ok: false, error: safe.error };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "JSONの構文解析に失敗しました。" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "共有パックはJSONオブジェクトである必要があります。" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== PERSPECTIVE_RULER_PACK_FORMAT || obj.version !== PERSPECTIVE_RULER_VERSION) {
    return { ok: false, error: "対応していない共有パック形式またはバージョンです。" };
  }

  const activeRes = sanitizeSettingsStrict(obj.activeSettings);
  if (!activeRes.ok || !activeRes.value) {
    return { ok: false, error: `アクティブ定規設定が不正です: ${activeRes.error}` };
  }

  if (!Array.isArray(obj.presets)) {
    return { ok: false, error: "presets フィールドが配列ではありません。" };
  }

  const validPresets: PerspectiveRulerPreset[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();

  for (const item of obj.presets) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "プリセットエントリの形式が不正です。" };
    }
    const e = item as Record<string, unknown>;
    if (typeof e.id !== "string" || !e.id.trim() || hasControlChar(e.id)) {
      return { ok: false, error: "プリセットIDが不正です。" };
    }
    const id = e.id.trim();
    if (seenIds.has(id)) {
      return { ok: false, error: `共有パック内に重複ID「${id}」が含まれています。` };
    }
    if (typeof e.name !== "string" || hasControlChar(e.name)) {
      return { ok: false, error: "プリセット名に不正な文字が含まれています。" };
    }
    const name = e.name.trim();
    if (!name || name.length > MAX_PRESET_NAME_LEN) {
      return { ok: false, error: "プリセット名の長さが不正です。" };
    }
    const normName = name.toLocaleLowerCase("ja");
    if (seenNames.has(normName)) {
      return { ok: false, error: `共有パック内に重複名「${name}」が含まれています。` };
    }
    const sr = sanitizeSettingsStrict(e.settings);
    if (!sr.ok || !sr.value) {
      return { ok: false, error: `プリセット「${name}」の設定が不正です: ${sr.error}` };
    }
    seenIds.add(id);
    seenNames.add(normName);
    validPresets.push({
      id,
      name,
      note: sanitizeNoteText(e.note),
      builtin: false,
      settings: sr.value,
    });
  }

  // Reject empty or 0-valid preset packs cleanly when presets array was supplied empty
  if (validPresets.length === 0) {
    return { ok: false, error: "有効なプリセットが0件のため取り込みを中止しました。" };
  }

  return {
    ok: true,
    pack: {
      format: PERSPECTIVE_RULER_PACK_FORMAT,
      version: PERSPECTIVE_RULER_VERSION,
      activeSettings: activeRes.value,
      presets: validPresets,
    },
  };
}

export function mergeSharePackIntoProjectData(
  current: PerspectiveRulerProjectData,
  pack: PerspectiveRulerSharePack,
  duplicateMode: RulerPresetDuplicateMode,
): MergeSharePackResult {
  const nextPresets = current.customPresets.map((p) => ({
    ...p,
    settings: cloneSettings(p.settings),
  }));
  let importedCount = 0;
  let overwrittenCount = 0;
  let skippedCount = 0;

  const ensureUniqueName = (baseName: string, excludeIndex = -1): string => {
    const existingNames = new Set(
      nextPresets
        .filter((_, idx) => idx !== excludeIndex)
        .map((p) => p.name.trim().toLocaleLowerCase("ja")),
    );
    if (!existingNames.has(baseName.trim().toLocaleLowerCase("ja"))) return baseName.trim();
    for (let k = 2; k <= 999; k += 1) {
      const suffix = ` (${k})`;
      const candidate = `${baseName.trim().slice(0, MAX_PRESET_NAME_LEN - suffix.length)}${suffix}`;
      if (!existingNames.has(candidate.toLocaleLowerCase("ja"))) return candidate;
    }
    return baseName.trim().slice(0, MAX_PRESET_NAME_LEN);
  };

  const ensureUniqueId = (baseId: string): string => {
    const existingIds = new Set(nextPresets.map((p) => p.id));
    if (!existingIds.has(baseId)) return baseId;
    for (let k = 2; k <= 999; k += 1) {
      const candidate = `${baseId}-${k}`;
      if (!existingIds.has(candidate)) return candidate;
    }
    return `${baseId}-${Date.now().toString(36)}`;
  };

  for (const incoming of pack.presets) {
    const idxById = nextPresets.findIndex((p) => p.id === incoming.id);
    const idxByName = nextPresets.findIndex(
      (p) => p.name.trim().toLocaleLowerCase("ja") === incoming.name.trim().toLocaleLowerCase("ja"),
    );
    const dupIdx = idxById >= 0 ? idxById : idxByName;

    if (dupIdx >= 0) {
      if (duplicateMode === "skip") {
        skippedCount += 1;
        continue;
      }
      if (duplicateMode === "overwrite") {
        nextPresets[dupIdx] = {
          id: nextPresets[dupIdx].id,
          name: ensureUniqueName(incoming.name, dupIdx),
          note: incoming.note,
          builtin: false,
          settings: cloneSettings(incoming.settings),
        };
        overwrittenCount += 1;
        continue;
      }
      // rename mode
      nextPresets.push({
        id: ensureUniqueId(incoming.id),
        name: ensureUniqueName(incoming.name),
        note: incoming.note,
        builtin: false,
        settings: cloneSettings(incoming.settings),
      });
      importedCount += 1;
      continue;
    }

    nextPresets.push({
      id: ensureUniqueId(incoming.id),
      name: incoming.name,
      note: incoming.note,
      builtin: false,
      settings: cloneSettings(incoming.settings),
    });
    importedCount += 1;
  }

  if (nextPresets.length > MAX_CUSTOM_PRESETS) {
    return {
      ok: false,
      importedCount: 0,
      overwrittenCount: 0,
      skippedCount: 0,
      activeSettingsApplied: false,
      error: `カスタムプリセットの上限（${MAX_CUSTOM_PRESETS}件）を超えるため取り込みを中止しました。`,
    };
  }

  // If all items were skipped under duplicateMode="skip", preserve active settings untouched
  const activeSettingsApplied = importedCount > 0 || overwrittenCount > 0;
  return {
    ok: true,
    nextData: {
      version: PERSPECTIVE_RULER_VERSION,
      settings: activeSettingsApplied
        ? cloneSettings(pack.activeSettings)
        : cloneSettings(current.settings),
      customPresets: nextPresets,
    },
    importedCount,
    overwrittenCount,
    skippedCount,
    activeSettingsApplied,
  };
}

// ---------------------------------------------------------------------------
// Summary Export (Markdown & CSV with BOM, formula defense, path redaction)
// ---------------------------------------------------------------------------

export function stripLocalAbsolutePaths(text: string): string {
  if (typeof text !== "string") return "";
  return text
    .replace(/file:\/\/\/[^\s"'|<>)}\]]+/gi, "[ローカルパス除去]")
    .replace(
      /(?:\/Users\/|\/home\/|\/Volumes\/|\/private\/|\/tmp\/)[^\s"'|<>)}\]]+/gi,
      "[ローカルパス除去]",
    )
    .replace(/[a-zA-Z]:[\\/][^\s"'|<>)}\]]+/g, "[ローカルパス除去]");
}

export function sanitizeCsvCell(value: string): string {
  const cleaned = stripLocalAbsolutePaths(String(value ?? ""));
  const formulaNeutralized = /^[\t\r ]*[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  const escaped = formulaNeutralized.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function sanitizeMarkdownCell(value: string): string {
  return stripLocalAbsolutePaths(String(value ?? ""))
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/\|/g, "\\|");
}

function formatModeLabel(mode: PerspectiveMode): string {
  if (mode === "one_point") return "1点透視";
  if (mode === "two_point") return "2点透視";
  if (mode === "three_point") return "3点透視";
  return "OFF";
}

export function exportSummaryCsv(data: PerspectiveRulerProjectData): string {
  const rows: string[][] = [
    [
      "種別",
      "名前",
      "メモ",
      "透視モード",
      "水平角度(°)",
      "放射線本数",
      "対称モード",
      "分割数",
      "鏡像",
      "構図ガイド",
    ],
  ];

  const s = data.settings;
  rows.push([
    "現在設定",
    "アクティブ定規",
    s.locked ? "ロック中" : "操作可能",
    formatModeLabel(s.perspective.mode),
    String(s.perspective.horizonAngleDeg),
    String(s.perspective.rayDensity),
    s.symmetry.enabled ? (s.symmetry.mode === "line" ? "線対称" : "放射対称") : "OFF",
    String(s.symmetry.divisions),
    s.symmetry.mirror ? "ON" : "OFF",
    s.guides.activeGuides.join("/"),
  ]);

  for (const p of data.customPresets) {
    const ps = p.settings;
    rows.push([
      "カスタム",
      p.name,
      p.note,
      formatModeLabel(ps.perspective.mode),
      String(ps.perspective.horizonAngleDeg),
      String(ps.perspective.rayDensity),
      ps.symmetry.enabled ? (ps.symmetry.mode === "line" ? "線対称" : "放射対称") : "OFF",
      String(ps.symmetry.divisions),
      ps.symmetry.mirror ? "ON" : "OFF",
      ps.guides.activeGuides.join("/"),
    ]);
  }

  return `\uFEFF${rows.map((row) => row.map(sanitizeCsvCell).join(",")).join("\r\n")}\r\n`;
}

export function exportSummaryMarkdown(data: PerspectiveRulerProjectData): string {
  const s = data.settings;
  const lines: string[] = [
    "# 透視・対称定規＆構図ガイド 設定サマリー",
    "",
    `- 透視モード: ${formatModeLabel(s.perspective.mode)}（水平角度 ${s.perspective.horizonAngleDeg}° / 放射線 ${s.perspective.rayDensity}本）`,
    `- 対称定規: ${s.symmetry.enabled ? (s.symmetry.mode === "line" ? "線対称" : `放射対称 ${s.symmetry.divisions}分割・鏡像${s.symmetry.mirror ? "ON" : "OFF"}`) : "OFF"}`,
    `- 構図ガイド: ${s.guides.activeGuides.length > 0 ? s.guides.activeGuides.join(", ") : "なし"}`,
    "",
    "| 種別 | 名前 | メモ | 透視 | 対称 | 構図ガイド |",
    "| :--- | :--- | :--- | :--- | :--- | :--- |",
  ];

  for (const p of data.customPresets) {
    const ps = p.settings;
    const sym = ps.symmetry.enabled
      ? ps.symmetry.mode === "line"
        ? "線対称"
        : `放射${ps.symmetry.divisions}分割`
      : "OFF";
    lines.push(
      `| カスタム | ${sanitizeMarkdownCell(p.name)} | ${sanitizeMarkdownCell(p.note)} | ${formatModeLabel(ps.perspective.mode)} | ${sym} | ${sanitizeMarkdownCell(ps.guides.activeGuides.join(", "))} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}
