/**
 * Pure 2D Puppet Pin & Triangular Mesh Cage Deformation Engine (Issue #1313).
 *
 * ZERO-RUST front-end domain module:
 * - Deterministic triangular grid mesh (gridCols: 4..16, gridRows: 4..16)
 * - Up to 24 puppet pins (position / bend_rotate / starch / overlap)
 * - Stiffness-weighted Inverse-Distance Rigid-Blend 2D solver with Starch attenuation
 * - Z-Overlap deterministic triangle depth sorting
 * - Keyframe interpolation (0..100%) with 4 easings (linear / ease_in_out / ease_out_back / spring_wave)
 * - Real mesh quality metrics (vertices, triangles, max displacement, avg distortion,
 *   area retention, Jacobian inverted triangles, starch protection %, overlap depth range)
 * - Strict JSON scanner (pre-parse UTF-8 byte / node / depth / duplicate / prototype pollution checks)
 * - Safe 4-format exporters: JSON / CSV / Markdown / SVG (HEX-resolved, XML-escaped, no var(--))
 */

export const PUPPET_MESH_FORMAT = "shitateya.puppetMeshDeform";
export const PUPPET_MESH_SCHEMA_VERSION = 1;

export const PUPPET_MESH_SINGLE_MAX_UTF8_BYTES = 1_048_576; // 1 MiB
export const PUPPET_MESH_SINGLE_MAX_NODES = 10_000;
export const PUPPET_MESH_STORAGE_MAX_UTF8_BYTES = 4_194_304; // 4 MiB
export const PUPPET_MESH_STORAGE_MAX_NODES = 100_000;
export const PUPPET_MESH_MAX_DEPTH = 16;

export const PUPPET_GRID_MIN = 4;
export const PUPPET_GRID_MAX = 16;
export const PUPPET_MAX_PINS = 24;
export const PUPPET_LABEL_MAX_CHARS = 48;
export const PUPPET_ROTATION_MIN = -180;
export const PUPPET_ROTATION_MAX = 180;
export const PUPPET_SCALE_MIN = 0.25;
export const PUPPET_SCALE_MAX = 2.5;
export const PUPPET_STARCH_MIN = 0;
export const PUPPET_STARCH_MAX = 100;
export const PUPPET_OVERLAP_MIN = -100;
export const PUPPET_OVERLAP_MAX = 100;
export const PUPPET_RADIUS_MIN = 0.05;
export const PUPPET_RADIUS_MAX = 0.8;
export const PUPPET_PROGRESS_MIN = 0;
export const PUPPET_PROGRESS_MAX = 100;

export type PuppetPinKind = "position" | "bend_rotate" | "starch" | "overlap";
export type PuppetEasingId = "linear" | "ease_in_out" | "ease_out_back" | "spring_wave";
export type PuppetSampleId =
  | "character_pose"
  | "hair_wind"
  | "arm_bow"
  | "cloth_flutter"
  | "logo_elastic"
  | "perspective_bend";

export interface PuppetPin {
  readonly id: string;
  readonly label: string;
  readonly kind: PuppetPinKind;
  readonly restX: number;
  readonly restY: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly rotationDeg: number;
  readonly scaleFactor: number;
  readonly starchStrengthPct: number;
  readonly overlapDepth: number;
  readonly influenceRadius: number;
  readonly locked: boolean;
}

export interface PuppetMeshConfig {
  readonly sampleId: PuppetSampleId | null;
  readonly gridCols: number;
  readonly gridRows: number;
  readonly easing: PuppetEasingId;
  readonly timelineProgressPct: number;
  readonly showRestMesh: boolean;
  readonly showStarchHeatmap: boolean;
  readonly showOverlapShading: boolean;
  readonly pins: readonly PuppetPin[];
}

export interface PuppetMeshVertex {
  readonly index: number;
  readonly col: number;
  readonly row: number;
  readonly restX: number;
  readonly restY: number;
  readonly x: number;
  readonly y: number;
  readonly displacement: number;
  readonly starchWeight: number;
  readonly overlapDepth: number;
}

export interface PuppetMeshTriangle {
  readonly index: number;
  readonly v0: number;
  readonly v1: number;
  readonly v2: number;
  readonly restSignedArea: number;
  readonly deformedSignedArea: number;
  readonly areaRatio: number;
  readonly distortionPct: number;
  readonly inverted: boolean;
  readonly starchWeight: number;
  readonly overlapDepth: number;
  readonly drawOrder: number;
}

export interface PuppetMeshMetrics {
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly maxDisplacementPct: number;
  readonly avgDistortionPct: number;
  readonly areaRetentionPct: number;
  readonly invertedTriangles: number;
  readonly starchProtectionPct: number;
  readonly overlapDepthMin: number;
  readonly overlapDepthMax: number;
  readonly easedProgress: number;
}

export interface PuppetMeshEvaluation {
  readonly vertices: readonly PuppetMeshVertex[];
  readonly triangles: readonly PuppetMeshTriangle[];
  readonly sortedTriangles: readonly PuppetMeshTriangle[];
  readonly metrics: PuppetMeshMetrics;
  readonly effectivePins: readonly {
    readonly pin: PuppetPin;
    readonly currentX: number;
    readonly currentY: number;
    readonly currentRotationDeg: number;
    readonly currentScaleFactor: number;
  }[];
}

export interface PuppetSampleSpec {
  readonly id: PuppetSampleId;
  readonly label: string;
  readonly summary: string;
  readonly config: PuppetMeshConfig;
}

export const PUPPET_PIN_KIND_OPTIONS: readonly {
  readonly id: PuppetPinKind;
  readonly label: string;
}[] = Object.freeze([
  { id: "position", label: "位置" },
  { id: "bend_rotate", label: "回転・曲げ" },
  { id: "starch", label: "剛性保護" },
  { id: "overlap", label: "重なり深度" },
]);

export const PUPPET_EASING_OPTIONS: readonly {
  readonly id: PuppetEasingId;
  readonly label: string;
}[] = Object.freeze([
  { id: "linear", label: "等速直線" },
  { id: "ease_in_out", label: "緩急滑らか" },
  { id: "ease_out_back", label: "弾み戻し" },
  { id: "spring_wave", label: "バネ揺れ" },
]);

const POLLUTED_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);

export function isPollutedKey(key: string): boolean {
  return POLLUTED_KEYS.has(key);
}

/**
 * Normalize `-0` to `+0`, reject non-finite numbers by falling back, and clamp to [min, max].
 */
export function normalizeFinite(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const num = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(num)) {
    const safeFb = Number.isFinite(fallback) ? fallback : min;
    const clampedFb = Math.min(max, Math.max(min, safeFb));
    return Object.is(clampedFb, -0) ? 0 : clampedFb;
  }
  const clamped = Math.min(max, Math.max(min, num));
  return Object.is(clamped, -0) ? 0 : clamped;
}

export function normalizeInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = normalizeFinite(value, fallback, min, max);
  const rounded = Math.round(num);
  const clamped = Math.min(max, Math.max(min, rounded));
  return Object.is(clamped, -0) ? 0 : clamped;
}

export function normalizeRound(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  const out = Math.round(value * factor) / factor;
  return Object.is(out, -0) ? 0 : out;
}

export function hasControlOrLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      } else {
        return true;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function validatePinLabel(
  raw: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "ピン名は文字列で入力してください。" };
  }
  if (hasControlOrLoneSurrogate(raw)) {
    return { ok: false, error: "ピン名に使用できない制御文字または不正文字が含まれています。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "ピン名を入力してください（空白のみは不可）。" };
  }
  if (Array.from(trimmed).length > PUPPET_LABEL_MAX_CHARS) {
    return {
      ok: false,
      error: `ピン名は${PUPPET_LABEL_MAX_CHARS}文字以内で入力してください。`,
    };
  }
  return { ok: true, value: trimmed };
}

export function validateSafeId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (hasControlOrLoneSurrogate(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  if (isPollutedKey(trimmed)) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(trimmed)) return null;
  return trimmed;
}

export function isValidPinKind(raw: unknown): raw is PuppetPinKind {
  return raw === "position" || raw === "bend_rotate" || raw === "starch" || raw === "overlap";
}

export function isValidEasingId(raw: unknown): raw is PuppetEasingId {
  return (
    raw === "linear" || raw === "ease_in_out" || raw === "ease_out_back" || raw === "spring_wave"
  );
}

export function isValidSampleId(raw: unknown): raw is PuppetSampleId {
  return (
    raw === "character_pose" ||
    raw === "hair_wind" ||
    raw === "arm_bow" ||
    raw === "cloth_flutter" ||
    raw === "logo_elastic" ||
    raw === "perspective_bend"
  );
}

function makePin(pin: PuppetPin): PuppetPin {
  return Object.freeze({
    id: pin.id,
    label: pin.label,
    kind: pin.kind,
    restX: normalizeRound(normalizeFinite(pin.restX, 0.5, 0, 1), 4),
    restY: normalizeRound(normalizeFinite(pin.restY, 0.5, 0, 1), 4),
    targetX: normalizeRound(normalizeFinite(pin.targetX, pin.restX, 0, 1), 4),
    targetY: normalizeRound(normalizeFinite(pin.targetY, pin.restY, 0, 1), 4),
    rotationDeg: normalizeRound(
      normalizeFinite(pin.rotationDeg, 0, PUPPET_ROTATION_MIN, PUPPET_ROTATION_MAX),
      2,
    ),
    scaleFactor: normalizeRound(
      normalizeFinite(pin.scaleFactor, 1, PUPPET_SCALE_MIN, PUPPET_SCALE_MAX),
      3,
    ),
    starchStrengthPct: normalizeRound(
      normalizeFinite(pin.starchStrengthPct, 0, PUPPET_STARCH_MIN, PUPPET_STARCH_MAX),
      1,
    ),
    overlapDepth: normalizeRound(
      normalizeFinite(pin.overlapDepth, 0, PUPPET_OVERLAP_MIN, PUPPET_OVERLAP_MAX),
      1,
    ),
    influenceRadius: normalizeRound(
      normalizeFinite(pin.influenceRadius, 0.28, PUPPET_RADIUS_MIN, PUPPET_RADIUS_MAX),
      3,
    ),
    locked: Boolean(pin.locked),
  });
}

export const PUPPET_SAMPLES: readonly PuppetSampleSpec[] = Object.freeze([
  {
    id: "character_pose",
    label: "立ち絵の姿勢微調整",
    summary: "胴体を剛性保護しつつ頭部・肩・裾の姿勢を自然にしなやかに微調整します。",
    config: Object.freeze({
      sampleId: "character_pose",
      gridCols: 8,
      gridRows: 10,
      easing: "ease_in_out",
      timelineProgressPct: 75,
      showRestMesh: true,
      showStarchHeatmap: true,
      showOverlapShading: true,
      pins: Object.freeze([
        makePin({
          id: "pin-head",
          label: "頭部傾き",
          kind: "bend_rotate",
          restX: 0.5,
          restY: 0.18,
          targetX: 0.54,
          targetY: 0.19,
          rotationDeg: 10,
          scaleFactor: 1.0,
          starchStrengthPct: 15,
          overlapDepth: 20,
          influenceRadius: 0.28,
          locked: false,
        }),
        makePin({
          id: "pin-torso",
          label: "胴体軸保護",
          kind: "starch",
          restX: 0.5,
          restY: 0.48,
          targetX: 0.5,
          targetY: 0.48,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 88,
          overlapDepth: 0,
          influenceRadius: 0.3,
          locked: true,
        }),
        makePin({
          id: "pin-hem",
          label: "裾バランス",
          kind: "position",
          restX: 0.5,
          restY: 0.82,
          targetX: 0.47,
          targetY: 0.82,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 0,
          overlapDepth: -10,
          influenceRadius: 0.34,
          locked: false,
        }),
        makePin({
          id: "pin-front-arm",
          label: "手前袖の前後",
          kind: "overlap",
          restX: 0.72,
          restY: 0.46,
          targetX: 0.69,
          targetY: 0.42,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 20,
          overlapDepth: 65,
          influenceRadius: 0.25,
          locked: false,
        }),
      ]),
    }),
  },
  {
    id: "hair_wind",
    label: "髪の風揺れ",
    summary: "頭頂部を固定し、毛先にかけてバネ揺れイージングで流れる風表現を作ります。",
    config: Object.freeze({
      sampleId: "hair_wind",
      gridCols: 10,
      gridRows: 10,
      easing: "spring_wave",
      timelineProgressPct: 68,
      showRestMesh: true,
      showStarchHeatmap: true,
      showOverlapShading: true,
      pins: Object.freeze([
        makePin({
          id: "pin-root",
          label: "つむじ固定",
          kind: "starch",
          restX: 0.46,
          restY: 0.16,
          targetX: 0.46,
          targetY: 0.16,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 95,
          overlapDepth: 15,
          influenceRadius: 0.24,
          locked: true,
        }),
        makePin({
          id: "pin-mid-hair",
          label: "中段なびき",
          kind: "bend_rotate",
          restX: 0.52,
          restY: 0.46,
          targetX: 0.63,
          targetY: 0.44,
          rotationDeg: -14,
          scaleFactor: 1.02,
          starchStrengthPct: 0,
          overlapDepth: 30,
          influenceRadius: 0.34,
          locked: false,
        }),
        makePin({
          id: "pin-tip-hair",
          label: "毛先ふわり",
          kind: "position",
          restX: 0.48,
          restY: 0.8,
          targetX: 0.68,
          targetY: 0.72,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 0,
          overlapDepth: 45,
          influenceRadius: 0.36,
          locked: false,
        }),
        makePin({
          id: "pin-back-lock",
          label: "後ろ髪レイヤー",
          kind: "overlap",
          restX: 0.32,
          restY: 0.56,
          targetX: 0.42,
          targetY: 0.55,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 10,
          overlapDepth: -55,
          influenceRadius: 0.3,
          locked: false,
        }),
      ]),
    }),
  },
  {
    id: "arm_bow",
    label: "腕のおじぎ",
    summary: "肩関節を守り、前腕を胴体の前面へ重ねながら礼儀正しいおじぎ軌道を再現します。",
    config: Object.freeze({
      sampleId: "arm_bow",
      gridCols: 8,
      gridRows: 8,
      easing: "ease_out_back",
      timelineProgressPct: 80,
      showRestMesh: true,
      showStarchHeatmap: true,
      showOverlapShading: true,
      pins: Object.freeze([
        makePin({
          id: "pin-shoulder",
          label: "肩関節保護",
          kind: "starch",
          restX: 0.28,
          restY: 0.3,
          targetX: 0.28,
          targetY: 0.3,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 92,
          overlapDepth: 0,
          influenceRadius: 0.26,
          locked: true,
        }),
        makePin({
          id: "pin-elbow",
          label: "肘の曲げ回転",
          kind: "bend_rotate",
          restX: 0.52,
          restY: 0.48,
          targetX: 0.56,
          targetY: 0.54,
          rotationDeg: 28,
          scaleFactor: 1.0,
          starchStrengthPct: 25,
          overlapDepth: 40,
          influenceRadius: 0.28,
          locked: false,
        }),
        makePin({
          id: "pin-hand",
          label: "手首の前重ね",
          kind: "overlap",
          restX: 0.78,
          restY: 0.38,
          targetX: 0.7,
          targetY: 0.64,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 0,
          overlapDepth: 85,
          influenceRadius: 0.28,
          locked: false,
        }),
        makePin({
          id: "pin-torso-back",
          label: "胴体背面",
          kind: "overlap",
          restX: 0.42,
          restY: 0.68,
          targetX: 0.42,
          targetY: 0.68,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 60,
          overlapDepth: -60,
          influenceRadius: 0.32,
          locked: false,
        }),
      ]),
    }),
  },
  {
    id: "cloth_flutter",
    label: "布のはためき",
    summary: "上端を留めたマントや旗に、細密メッシュで立体的なうねりと前後重なりを付けます。",
    config: Object.freeze({
      sampleId: "cloth_flutter",
      gridCols: 12,
      gridRows: 8,
      easing: "spring_wave",
      timelineProgressPct: 62,
      showRestMesh: true,
      showStarchHeatmap: true,
      showOverlapShading: true,
      pins: Object.freeze([
        makePin({
          id: "pin-pole-top",
          label: "留め具上",
          kind: "starch",
          restX: 0.16,
          restY: 0.22,
          targetX: 0.16,
          targetY: 0.22,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 96,
          overlapDepth: 10,
          influenceRadius: 0.22,
          locked: true,
        }),
        makePin({
          id: "pin-ridge",
          label: "波峰フロント",
          kind: "overlap",
          restX: 0.5,
          restY: 0.36,
          targetX: 0.54,
          targetY: 0.28,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 0,
          overlapDepth: 70,
          influenceRadius: 0.3,
          locked: false,
        }),
        makePin({
          id: "pin-valley",
          label: "波谷バック",
          kind: "overlap",
          restX: 0.52,
          restY: 0.68,
          targetX: 0.48,
          targetY: 0.74,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 0,
          overlapDepth: -70,
          influenceRadius: 0.3,
          locked: false,
        }),
        makePin({
          id: "pin-tail",
          label: "先端うねり",
          kind: "bend_rotate",
          restX: 0.84,
          restY: 0.52,
          targetX: 0.88,
          targetY: 0.4,
          rotationDeg: -18,
          scaleFactor: 1.05,
          starchStrengthPct: 0,
          overlapDepth: 35,
          influenceRadius: 0.32,
          locked: false,
        }),
      ]),
    }),
  },
  {
    id: "logo_elastic",
    label: "ロゴ弾性カーブ",
    summary: "中央シンボルを剛性保護しながら左右タイポグラフィに弾むアーチ変形を加えます。",
    config: Object.freeze({
      sampleId: "logo_elastic",
      gridCols: 10,
      gridRows: 6,
      easing: "ease_out_back",
      timelineProgressPct: 85,
      showRestMesh: true,
      showStarchHeatmap: true,
      showOverlapShading: false,
      pins: Object.freeze([
        makePin({
          id: "pin-logo-left",
          label: "左端持ち上げ",
          kind: "bend_rotate",
          restX: 0.16,
          restY: 0.5,
          targetX: 0.16,
          targetY: 0.38,
          rotationDeg: -12,
          scaleFactor: 1.06,
          starchStrengthPct: 10,
          overlapDepth: 10,
          influenceRadius: 0.32,
          locked: false,
        }),
        makePin({
          id: "pin-logo-core",
          label: "中央マーク保護",
          kind: "starch",
          restX: 0.5,
          restY: 0.5,
          targetX: 0.5,
          targetY: 0.5,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 90,
          overlapDepth: 25,
          influenceRadius: 0.24,
          locked: true,
        }),
        makePin({
          id: "pin-logo-right",
          label: "右端しなり",
          kind: "bend_rotate",
          restX: 0.84,
          restY: 0.5,
          targetX: 0.84,
          targetY: 0.38,
          rotationDeg: 12,
          scaleFactor: 1.06,
          starchStrengthPct: 10,
          overlapDepth: 10,
          influenceRadius: 0.32,
          locked: false,
        }),
      ]),
    }),
  },
  {
    id: "perspective_bend",
    label: "遠近しなり",
    summary: "手前を大きく奥を絞った遠近しなりで、看板やロゴ遠近しなりを直感的に演出します。",
    config: Object.freeze({
      sampleId: "perspective_bend",
      gridCols: 8,
      gridRows: 8,
      easing: "linear",
      timelineProgressPct: 100,
      showRestMesh: true,
      showStarchHeatmap: true,
      showOverlapShading: true,
      pins: Object.freeze([
        makePin({
          id: "pin-near-top",
          label: "手前拡大アンカー",
          kind: "bend_rotate",
          restX: 0.2,
          restY: 0.5,
          targetX: 0.16,
          targetY: 0.5,
          rotationDeg: -6,
          scaleFactor: 1.28,
          starchStrengthPct: 0,
          overlapDepth: 80,
          influenceRadius: 0.42,
          locked: false,
        }),
        makePin({
          id: "pin-far-end",
          label: "奥収束アンカー",
          kind: "bend_rotate",
          restX: 0.82,
          restY: 0.5,
          targetX: 0.8,
          targetY: 0.46,
          rotationDeg: 8,
          scaleFactor: 0.72,
          starchStrengthPct: 0,
          overlapDepth: -80,
          influenceRadius: 0.42,
          locked: false,
        }),
        makePin({
          id: "pin-horizon",
          label: "中心軸安定",
          kind: "starch",
          restX: 0.5,
          restY: 0.5,
          targetX: 0.5,
          targetY: 0.5,
          rotationDeg: 0,
          scaleFactor: 1.0,
          starchStrengthPct: 50,
          overlapDepth: 0,
          influenceRadius: 0.2,
          locked: false,
        }),
      ]),
    }),
  },
]);

export function clonePin(pin: PuppetPin): PuppetPin {
  return makePin(pin);
}

export function clonePuppetMeshConfig(config: PuppetMeshConfig): PuppetMeshConfig {
  return {
    sampleId: config.sampleId !== null && isValidSampleId(config.sampleId) ? config.sampleId : null,
    gridCols: normalizeInt(config.gridCols, 8, PUPPET_GRID_MIN, PUPPET_GRID_MAX),
    gridRows: normalizeInt(config.gridRows, 8, PUPPET_GRID_MIN, PUPPET_GRID_MAX),
    easing: isValidEasingId(config.easing) ? config.easing : "linear",
    timelineProgressPct: normalizeFinite(
      config.timelineProgressPct,
      0,
      PUPPET_PROGRESS_MIN,
      PUPPET_PROGRESS_MAX,
    ),
    showRestMesh: Boolean(config.showRestMesh),
    showStarchHeatmap: Boolean(config.showStarchHeatmap),
    showOverlapShading: Boolean(config.showOverlapShading),
    pins: Array.isArray(config.pins) ? config.pins.slice(0, PUPPET_MAX_PINS).map(clonePin) : [],
  };
}

export function getSampleSpec(id: PuppetSampleId): PuppetSampleSpec {
  const found = PUPPET_SAMPLES.find((s) => s.id === id);
  return found ?? PUPPET_SAMPLES[0];
}

export function createDefaultPuppetMeshConfig(): PuppetMeshConfig {
  return clonePuppetMeshConfig(PUPPET_SAMPLES[0].config);
}

export function arePinsEqual(a: PuppetPin, b: PuppetPin): boolean {
  return (
    a.id === b.id &&
    a.label === b.label &&
    a.kind === b.kind &&
    a.restX === b.restX &&
    a.restY === b.restY &&
    a.targetX === b.targetX &&
    a.targetY === b.targetY &&
    a.rotationDeg === b.rotationDeg &&
    a.scaleFactor === b.scaleFactor &&
    a.starchStrengthPct === b.starchStrengthPct &&
    a.overlapDepth === b.overlapDepth &&
    a.influenceRadius === b.influenceRadius &&
    a.locked === b.locked
  );
}

export function areConfigsEqual(a: PuppetMeshConfig, b: PuppetMeshConfig): boolean {
  if (
    a.sampleId !== b.sampleId ||
    a.gridCols !== b.gridCols ||
    a.gridRows !== b.gridRows ||
    a.easing !== b.easing ||
    a.timelineProgressPct !== b.timelineProgressPct ||
    a.showRestMesh !== b.showRestMesh ||
    a.showStarchHeatmap !== b.showStarchHeatmap ||
    a.showOverlapShading !== b.showOverlapShading ||
    a.pins.length !== b.pins.length
  ) {
    return false;
  }
  for (let i = 0; i < a.pins.length; i += 1) {
    if (!arePinsEqual(a.pins[i], b.pins[i])) return false;
  }
  return true;
}

/**
 * Evaluate easing curve for progress t in [0, 1].
 * - linear: t
 * - ease_in_out: cubic smoothstep
 * - ease_out_back: overshoots > 1.0 mid-transition, ends at 1.0
 * - spring_wave: exact 0 at t=0, exact 1 at t=1, non-monotonic damped oscillation mid-way
 */
export function evaluatePuppetEasing(easing: PuppetEasingId, progressPct: number): number {
  const safePct = normalizeFinite(progressPct, 0, PUPPET_PROGRESS_MIN, PUPPET_PROGRESS_MAX);
  const t = safePct / 100;
  if (t === 0) return 0;
  if (t === 1) return 1;
  switch (easing) {
    case "linear":
      return Object.is(t, -0) ? 0 : t;
    case "ease_in_out": {
      const v = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      return Object.is(v, -0) ? 0 : v;
    }
    case "ease_out_back": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      const v = 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
      return Object.is(v, -0) ? 0 : v;
    }
    case "spring_wave": {
      const base = 1 - Math.exp(-5 * t) * Math.cos(t * Math.PI * 3.5);
      const endCorrection = t * (1 - (1 - Math.exp(-5) * Math.cos(Math.PI * 3.5)));
      const v = base + endCorrection;
      return Object.is(v, -0) ? 0 : v;
    }
  }
}

function signedTriangleArea(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  // SVG Y-down coordinate system: determinant = (x1 - x0)*(y2 - y0) - (y1 - y0)*(x2 - x0)
  return 0.5 * ((x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0));
}

function gaussianFalloff(dist: number, radius: number): number {
  const safeR = Math.max(PUPPET_RADIUS_MIN, radius);
  const norm = dist / safeR;
  return Math.exp(-2.2 * norm * norm);
}

/**
 * Stiffness-weighted Inverse-Distance Rigid-Blend 2D mesh deformation solver.
 */
export function evaluatePuppetMeshDeform(rawConfig: PuppetMeshConfig): PuppetMeshEvaluation {
  const cols = normalizeInt(rawConfig.gridCols, 8, PUPPET_GRID_MIN, PUPPET_GRID_MAX);
  const rows = normalizeInt(rawConfig.gridRows, 8, PUPPET_GRID_MIN, PUPPET_GRID_MAX);
  const easing = isValidEasingId(rawConfig.easing) ? rawConfig.easing : "linear";
  const progressPct = normalizeFinite(
    rawConfig.timelineProgressPct,
    0,
    PUPPET_PROGRESS_MIN,
    PUPPET_PROGRESS_MAX,
  );
  const eased = evaluatePuppetEasing(easing, progressPct);

  const safePins = rawConfig.pins.slice(0, PUPPET_MAX_PINS).map(makePin);
  const effectivePins = safePins.map((pin) => {
    const dx = pin.targetX - pin.restX;
    const dy = pin.targetY - pin.restY;
    const currentX = normalizeFinite(pin.restX + dx * eased, pin.restX, -0.5, 1.5);
    const currentY = normalizeFinite(pin.restY + dy * eased, pin.restY, -0.5, 1.5);
    const currentRotationDeg =
      pin.kind === "bend_rotate" ? normalizeFinite(pin.rotationDeg * eased, 0, -360, 360) : 0;
    const currentScaleFactor =
      pin.kind === "bend_rotate"
        ? normalizeFinite(1 + (pin.scaleFactor - 1) * eased, 1, 0.1, 4)
        : 1;
    return {
      pin,
      currentX,
      currentY,
      currentRotationDeg,
      currentScaleFactor,
    };
  });

  const vertices: PuppetMeshVertex[] = [];
  const margin = 0.08;
  const span = 1 - margin * 2;
  const stride = cols + 1;

  for (let row = 0; row <= rows; row += 1) {
    const restY = margin + (row / rows) * span;
    for (let col = 0; col <= cols; col += 1) {
      const restX = margin + (col / cols) * span;
      const index = row * stride + col;

      let starchAccum = 0;
      let starchMax = 0;
      let depthNum = 0;
      let depthDen = 0;
      let dispNumX = 0;
      let dispNumY = 0;
      let dispDen = 0;

      for (const ep of effectivePins) {
        const pin = ep.pin;
        const rx = restX - pin.restX;
        const ry = restY - pin.restY;
        const dist = Math.hypot(rx, ry);
        const radius = Math.max(PUPPET_RADIUS_MIN, pin.influenceRadius);
        const wGauss = gaussianFalloff(dist, radius);
        const wIdw = 1 / (dist * dist + radius * radius * 0.12);
        const weight = wGauss * wIdw;

        if (pin.kind === "starch" || pin.starchStrengthPct > 0) {
          const sStrength = (pin.starchStrengthPct / 100) * (pin.kind === "starch" ? 1 : 0.65);
          const sLocal = Math.min(1, sStrength * wGauss * (pin.kind === "starch" ? 1.15 : 1));
          starchAccum = Math.min(1, starchAccum + sLocal * 0.65);
          if (sLocal > starchMax) starchMax = sLocal;
        }

        if (pin.kind === "overlap" || pin.overlapDepth !== 0) {
          const depthBoost = pin.kind === "overlap" ? 1.4 : 0.45;
          depthNum += pin.overlapDepth * weight * depthBoost;
          depthDen += weight * depthBoost;
        }

        if (pin.kind === "position" || pin.kind === "bend_rotate" || pin.kind === "overlap") {
          const translateX = ep.currentX - pin.restX;
          const translateY = ep.currentY - pin.restY;
          let targetLocalX = restX + translateX;
          let targetLocalY = restY + translateY;

          if (pin.kind === "bend_rotate") {
            const rad = (ep.currentRotationDeg * Math.PI) / 180;
            const cosR = Math.cos(rad);
            const sinR = Math.sin(rad);
            const scaledX = rx * ep.currentScaleFactor;
            const scaledY = ry * ep.currentScaleFactor;
            const rotX = scaledX * cosR - scaledY * sinR;
            const rotY = scaledX * sinR + scaledY * cosR;
            targetLocalX = ep.currentX + rotX;
            targetLocalY = ep.currentY + rotY;
          }

          dispNumX += (targetLocalX - restX) * weight;
          dispNumY += (targetLocalY - restY) * weight;
          dispDen += weight;
        }
      }

      const starchWeight = normalizeRound(
        normalizeFinite(Math.max(starchMax, starchAccum * 0.85), 0, 0, 1),
        4,
      );
      const overlapDepth =
        depthDen > 1e-9
          ? normalizeRound(
              normalizeFinite(depthNum / depthDen, 0, PUPPET_OVERLAP_MIN, PUPPET_OVERLAP_MAX),
              2,
            )
          : 0;

      const restXRounded = normalizeRound(restX, 4);
      const restYRounded = normalizeRound(restY, 4);
      let outX = restXRounded;
      let outY = restYRounded;
      let displacement = 0;
      if (eased !== 0) {
        let targetX = restX;
        let targetY = restY;
        if (dispDen > 1e-9) {
          const attenuation = 1 - starchWeight * 0.92;
          targetX = restX + (dispNumX / dispDen) * attenuation;
          targetY = restY + (dispNumY / dispDen) * attenuation;
        }
        outX = normalizeRound(normalizeFinite(targetX, restXRounded, -0.5, 1.5), 4);
        outY = normalizeRound(normalizeFinite(targetY, restYRounded, -0.5, 1.5), 4);
        displacement = normalizeRound(Math.hypot(outX - restXRounded, outY - restYRounded), 4);
      }

      vertices.push({
        index,
        col,
        row,
        restX: restXRounded,
        restY: restYRounded,
        x: outX,
        y: outY,
        displacement,
        starchWeight,
        overlapDepth,
      });
    }
  }

  const triangles: PuppetMeshTriangle[] = [];
  let triIdx = 0;
  let distortionSum = 0;
  let invertedTriangles = 0;

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const a = row * stride + col;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;

      // Deterministic diagonal split per cell (alternating check creates balanced anisotropy)
      const pairs: readonly (readonly [number, number, number])[] =
        (row + col) % 2 === 0
          ? [
              [a, b, d],
              [a, d, c],
            ]
          : [
              [a, b, c],
              [b, d, c],
            ];

      for (const [v0, v1, v2] of pairs) {
        const p0 = vertices[v0];
        const p1 = vertices[v1];
        const p2 = vertices[v2];
        const restArea = signedTriangleArea(
          p0.restX,
          p0.restY,
          p1.restX,
          p1.restY,
          p2.restX,
          p2.restY,
        );
        const defArea = signedTriangleArea(p0.x, p0.y, p1.x, p1.y, p2.x, p2.y);
        const absRest = Math.max(1e-9, Math.abs(restArea));
        const ratio = defArea / (restArea === 0 ? 1e-9 : restArea);
        const inverted = restArea * defArea < -1e-9 || ratio < -1e-4;
        if (inverted) invertedTriangles += 1;
        const distortionPct = Math.abs(Math.abs(defArea) / absRest - 1) * 100;
        distortionSum += distortionPct;
        const avgStarch = (p0.starchWeight + p1.starchWeight + p2.starchWeight) / 3;
        const avgDepth = (p0.overlapDepth + p1.overlapDepth + p2.overlapDepth) / 3;

        triangles.push({
          index: triIdx,
          v0,
          v1,
          v2,
          restSignedArea: normalizeRound(restArea, 6),
          deformedSignedArea: normalizeRound(defArea, 6),
          areaRatio: normalizeRound(normalizeFinite(ratio, 1, -100, 100), 4),
          distortionPct: normalizeRound(normalizeFinite(distortionPct, 0, 0, 10_000), 2),
          inverted,
          starchWeight: normalizeRound(avgStarch, 4),
          overlapDepth: normalizeRound(avgDepth, 2),
          drawOrder: 0,
        });
        triIdx += 1;
      }
    }
  }

  const sortedTriangles = [...triangles]
    .sort((t1, t2) => {
      if (t1.overlapDepth !== t2.overlapDepth) return t1.overlapDepth - t2.overlapDepth;
      return t1.index - t2.index;
    })
    .map((tri, order) => ({ ...tri, drawOrder: order }));

  let maxDisp = 0;
  let protectedVerts = 0;
  let depthMin = Number.POSITIVE_INFINITY;
  let depthMax = Number.NEGATIVE_INFINITY;
  for (const v of vertices) {
    if (v.displacement > maxDisp) maxDisp = v.displacement;
    if (v.starchWeight >= 0.25) protectedVerts += 1;
    if (v.overlapDepth < depthMin) depthMin = v.overlapDepth;
    if (v.overlapDepth > depthMax) depthMax = v.overlapDepth;
  }

  const hasOverlapPins = safePins.some((p) => p.kind === "overlap" || p.overlapDepth !== 0);
  if (!hasOverlapPins || !Number.isFinite(depthMin) || !Number.isFinite(depthMax)) {
    depthMin = 0;
    depthMax = 0;
  }

  const avgDistortionPct =
    triangles.length > 0 ? normalizeRound(distortionSum / triangles.length, 2) : 0;
  const areaRetentionPct = normalizeRound(
    normalizeFinite(Math.max(0, 100 - avgDistortionPct), 100, 0, 100),
    2,
  );
  const starchProtectionPct =
    vertices.length > 0 ? normalizeRound((protectedVerts / vertices.length) * 100, 1) : 0;

  return {
    vertices,
    triangles,
    sortedTriangles,
    metrics: {
      vertexCount: vertices.length,
      triangleCount: triangles.length,
      maxDisplacementPct: normalizeRound(maxDisp * 100, 2),
      avgDistortionPct,
      areaRetentionPct,
      invertedTriangles,
      starchProtectionPct,
      overlapDepthMin: normalizeRound(depthMin, 1),
      overlapDepthMax: normalizeRound(depthMax, 1),
      easedProgress: normalizeRound(eased, 4),
    },
    effectivePins,
  };
}

// =============================================================================
// Strict UTF-8 Byte Counting & Pre-Parse JSON Scanner
// =============================================================================

export function measureUtf8Bytes(input: string): number {
  let bytes = 0;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export interface JsonScanLimits {
  readonly maxUtf8Bytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export type StrictJsonParseResult =
  | {
      readonly ok: true;
      readonly value: unknown;
      readonly nodes: number;
      readonly utf8Bytes: number;
    }
  | { readonly ok: false; readonly error: string };

/**
 * Strict pre-parse JSON scanner:
 * - Enforces UTF-8 byte budget, node count, and nesting depth (depth + 1 > maxDepth on '{'/'[')
 * - Rejects trailing garbage, unclosed structures, trailing commas, control chars / 0x7F
 * - Rejects raw and \uXXXX lone surrogates
 * - Rejects decoded duplicate keys and decoded prototype pollution keys (ONLY in object key positions;
 *   string values like `"__proto__"` are explicitly allowed!)
 * - Rejects non-finite numbers and overflowed numeric tokens
 */
export function scanAndParseStrictJson(raw: string, limits: JsonScanLimits): StrictJsonParseResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSONデータは文字列である必要があります。" };
  }
  if (raw.length === 0) {
    return { ok: false, error: "JSONデータが空です。" };
  }
  const utf8Bytes = measureUtf8Bytes(raw);
  if (utf8Bytes > limits.maxUtf8Bytes) {
    return {
      ok: false,
      error: `JSONサイズが上限（${limits.maxUtf8Bytes.toLocaleString("en-US")} B）を超えています。`,
    };
  }

  let pos = 0;
  let nodes = 0;
  const len = raw.length;

  function skipWs(): void {
    while (pos < len) {
      const ch = raw.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1;
      } else {
        break;
      }
    }
  }

  function bumpNode(): string | null {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      return `JSONの要素数が上限（${limits.maxNodes.toLocaleString("en-US")}）を超えています。`;
    }
    return null;
  }

  function scanString(isKey: boolean): { ok: true; value: string } | { ok: false; error: string } {
    if (raw.charCodeAt(pos) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符が不足しています。" };
    }
    pos += 1;
    const out: string[] = [];
    while (pos < len) {
      const ch = raw.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        const decoded = out.join("");
        if (isKey && isPollutedKey(decoded)) {
          return { ok: false, error: `禁止されたキー「${decoded}」が含まれています。` };
        }
        return { ok: true, value: decoded };
      }
      if (ch <= 0x1f || ch === 0x7f) {
        return { ok: false, error: "文字列内に禁止された制御文字が含まれています。" };
      }
      if (ch >= 0xd800 && ch <= 0xdbff) {
        const next = pos + 1 < len ? raw.charCodeAt(pos + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) {
          out.push(raw.slice(pos, pos + 2));
          pos += 2;
          continue;
        }
        return { ok: false, error: "文字列内に孤立サロゲートが含まれています。" };
      }
      if (ch >= 0xdc00 && ch <= 0xdfff) {
        return { ok: false, error: "文字列内に孤立サロゲートが含まれています。" };
      }
      if (ch === 0x5c) {
        pos += 1;
        if (pos >= len) {
          return { ok: false, error: "エスケープシーケンスが途中で終了しています。" };
        }
        const esc = raw.charCodeAt(pos);
        pos += 1;
        switch (esc) {
          case 0x22:
            out.push('"');
            break;
          case 0x5c:
            out.push("\\");
            break;
          case 0x2f:
            out.push("/");
            break;
          case 0x62:
            out.push("\b");
            break;
          case 0x66:
            out.push("\f");
            break;
          case 0x6e:
            out.push("\n");
            break;
          case 0x72:
            out.push("\r");
            break;
          case 0x74:
            out.push("\t");
            break;
          case 0x75: {
            if (pos + 4 > len) {
              return { ok: false, error: "\\u エスケープが4桁未満です。" };
            }
            const hex = raw.slice(pos, pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              return { ok: false, error: "\\u エスケープに不正な16進文字があります。" };
            }
            const code = Number.parseInt(hex, 16);
            pos += 4;
            if (code >= 0xd800 && code <= 0xdbff) {
              if (
                pos + 6 <= len &&
                raw.charCodeAt(pos) === 0x5c &&
                raw.charCodeAt(pos + 1) === 0x75
              ) {
                const hex2 = raw.slice(pos + 2, pos + 6);
                if (/^[0-9a-fA-F]{4}$/.test(hex2)) {
                  const low = Number.parseInt(hex2, 16);
                  if (low >= 0xdc00 && low <= 0xdfff) {
                    out.push(String.fromCharCode(code, low));
                    pos += 6;
                    break;
                  }
                }
              }
              return { ok: false, error: "\\u エスケープの孤立サロゲートは許可されていません。" };
            }
            if (code >= 0xdc00 && code <= 0xdfff) {
              return { ok: false, error: "\\u エスケープの孤立サロゲートは許可されていません。" };
            }
            out.push(String.fromCharCode(code));
            break;
          }
          default:
            return { ok: false, error: "不正なエスケープ文字が含まれています。" };
        }
      } else {
        out.push(raw[pos]);
        pos += 1;
      }
    }
    return { ok: false, error: "文字列が閉じられていません。" };
  }

  function scanNumber(): { ok: true; value: number } | { ok: false; error: string } {
    const start = pos;
    if (raw.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) return { ok: false, error: "数値が途中で終了しています。" };
    if (raw.charCodeAt(pos) === 0x30) {
      pos += 1;
    } else if (raw.charCodeAt(pos) >= 0x31 && raw.charCodeAt(pos) <= 0x39) {
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    } else {
      return { ok: false, error: "数値の書式が不正です。" };
    }
    if (pos < len && raw.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len || raw.charCodeAt(pos) < 0x30 || raw.charCodeAt(pos) > 0x39) {
        return { ok: false, error: "小数部の数字が不足しています。" };
      }
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    }
    if (pos < len && (raw.charCodeAt(pos) === 0x65 || raw.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (raw.charCodeAt(pos) === 0x2b || raw.charCodeAt(pos) === 0x2d)) pos += 1;
      if (pos >= len || raw.charCodeAt(pos) < 0x30 || raw.charCodeAt(pos) > 0x39) {
        return { ok: false, error: "指数部の数字が不足しています。" };
      }
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    }
    const token = raw.slice(start, pos);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: "非有限の数値は許可されていません。" };
    }
    return { ok: true, value: Object.is(num, -0) ? 0 : num };
  }

  function scanValue(depth: number): { ok: true; value: unknown } | { ok: false; error: string } {
    skipWs();
    if (pos >= len) return { ok: false, error: "JSON値が途中で終了しています。" };
    const ch = raw.charCodeAt(pos);

    if (ch === 0x7b) {
      // '{'
      if (depth + 1 > limits.maxDepth) {
        return { ok: false, error: `JSONのネスト深さが上限（${limits.maxDepth}）を超えています。` };
      }
      const nodeErr = bumpNode();
      if (nodeErr) return { ok: false, error: nodeErr };
      pos += 1;
      const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      const seenKeys = new Set<string>();
      skipWs();
      if (pos < len && raw.charCodeAt(pos) === 0x7d) {
        pos += 1;
        return { ok: true, value: obj };
      }
      while (pos < len) {
        skipWs();
        const keyRes = scanString(true);
        if (!keyRes.ok) return keyRes;
        if (seenKeys.has(keyRes.value)) {
          return { ok: false, error: `重複キー「${keyRes.value}」が検出されました。` };
        }
        seenKeys.add(keyRes.value);
        skipWs();
        if (pos >= len || raw.charCodeAt(pos) !== 0x3a) {
          return { ok: false, error: "オブジェクトキー後のコロンが不足しています。" };
        }
        pos += 1;
        const valRes = scanValue(depth + 1);
        if (!valRes.ok) return valRes;
        obj[keyRes.value] = valRes.value;
        skipWs();
        if (pos >= len) return { ok: false, error: "オブジェクトが閉じられていません。" };
        const sep = raw.charCodeAt(pos);
        if (sep === 0x7d) {
          pos += 1;
          return { ok: true, value: obj };
        }
        if (sep !== 0x2c) {
          return { ok: false, error: "オブジェクト区切りのカンマが不正です。" };
        }
        pos += 1;
        skipWs();
        if (pos < len && raw.charCodeAt(pos) === 0x7d) {
          return { ok: false, error: "末尾カンマは許可されていません。" };
        }
      }
      return { ok: false, error: "オブジェクトが閉じられていません。" };
    }

    if (ch === 0x5b) {
      // '['
      if (depth + 1 > limits.maxDepth) {
        return { ok: false, error: `JSONのネスト深さが上限（${limits.maxDepth}）を超えています。` };
      }
      const nodeErr = bumpNode();
      if (nodeErr) return { ok: false, error: nodeErr };
      pos += 1;
      const arr: unknown[] = [];
      skipWs();
      if (pos < len && raw.charCodeAt(pos) === 0x5d) {
        pos += 1;
        return { ok: true, value: arr };
      }
      while (pos < len) {
        const valRes = scanValue(depth + 1);
        if (!valRes.ok) return valRes;
        arr.push(valRes.value);
        skipWs();
        if (pos >= len) return { ok: false, error: "配列が閉じられていません。" };
        const sep = raw.charCodeAt(pos);
        if (sep === 0x5d) {
          pos += 1;
          return { ok: true, value: arr };
        }
        if (sep !== 0x2c) {
          return { ok: false, error: "配列区切りのカンマが不正です。" };
        }
        pos += 1;
        skipWs();
        if (pos < len && raw.charCodeAt(pos) === 0x5d) {
          return { ok: false, error: "末尾カンマは許可されていません。" };
        }
      }
      return { ok: false, error: "配列が閉じられていません。" };
    }

    if (ch === 0x22) {
      const nodeErr = bumpNode();
      if (nodeErr) return { ok: false, error: nodeErr };
      return scanString(false);
    }

    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      const nodeErr = bumpNode();
      if (nodeErr) return { ok: false, error: nodeErr };
      return scanNumber();
    }

    if (raw.startsWith("true", pos)) {
      const nodeErr = bumpNode();
      if (nodeErr) return { ok: false, error: nodeErr };
      pos += 4;
      return { ok: true, value: true };
    }
    if (raw.startsWith("false", pos)) {
      const nodeErr = bumpNode();
      if (nodeErr) return { ok: false, error: nodeErr };
      pos += 5;
      return { ok: true, value: false };
    }
    if (raw.startsWith("null", pos)) {
      const nodeErr = bumpNode();
      if (nodeErr) return { ok: false, error: nodeErr };
      pos += 4;
      return { ok: true, value: null };
    }
    return { ok: false, error: "不正なJSONトークンが含まれています。" };
  }

  const rootRes = scanValue(0);
  if (!rootRes.ok) return rootRes;
  skipWs();
  if (pos !== len) {
    return { ok: false, error: "JSONの末尾に余分な文字が含まれています。" };
  }
  return { ok: true, value: rootRes.value, nodes, utf8Bytes };
}

// =============================================================================
// Strict Pin & Config Validators
// =============================================================================

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function assertFiniteInRange(
  v: unknown,
  label: string,
  min: number,
  max: number,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    return { ok: false, error: `${label}は有限の数値である必要があります。` };
  }
  if (v < min || v > max) {
    return { ok: false, error: `${label}は${min}〜${max}の範囲で指定してください。` };
  }
  return { ok: true, value: Object.is(v, -0) ? 0 : v };
}

export function validatePinStrict(
  raw: unknown,
): { readonly ok: true; readonly pin: PuppetPin } | { readonly ok: false; readonly error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "ピン定義が不正です。" };
  }
  if (Object.hasOwn(raw, "__quarantined")) {
    return { ok: false, error: "隔離マーカーを含むピンは読み込めません。" };
  }
  const id = validateSafeId(raw.id);
  if (!id) return { ok: false, error: "ピンIDの形式が不正です。" };

  const labelRes = validatePinLabel(raw.label);
  if (!labelRes.ok) return labelRes;

  if (!isValidPinKind(raw.kind)) {
    return { ok: false, error: "ピン種別が不正です。" };
  }
  const restX = assertFiniteInRange(raw.restX, "基準X座標", 0, 1);
  if (!restX.ok) return restX;
  const restY = assertFiniteInRange(raw.restY, "基準Y座標", 0, 1);
  if (!restY.ok) return restY;
  const targetX = assertFiniteInRange(raw.targetX, "目標X座標", 0, 1);
  if (!targetX.ok) return targetX;
  const targetY = assertFiniteInRange(raw.targetY, "目標Y座標", 0, 1);
  if (!targetY.ok) return targetY;
  const rotationDeg = assertFiniteInRange(
    raw.rotationDeg,
    "回転角",
    PUPPET_ROTATION_MIN,
    PUPPET_ROTATION_MAX,
  );
  if (!rotationDeg.ok) return rotationDeg;
  const scaleFactor = assertFiniteInRange(
    raw.scaleFactor,
    "倍率",
    PUPPET_SCALE_MIN,
    PUPPET_SCALE_MAX,
  );
  if (!scaleFactor.ok) return scaleFactor;
  const starchStrengthPct = assertFiniteInRange(
    raw.starchStrengthPct,
    "剛性強度",
    PUPPET_STARCH_MIN,
    PUPPET_STARCH_MAX,
  );
  if (!starchStrengthPct.ok) return starchStrengthPct;
  const overlapDepth = assertFiniteInRange(
    raw.overlapDepth,
    "重なり深度",
    PUPPET_OVERLAP_MIN,
    PUPPET_OVERLAP_MAX,
  );
  if (!overlapDepth.ok) return overlapDepth;
  const influenceRadius = assertFiniteInRange(
    raw.influenceRadius,
    "影響半径",
    PUPPET_RADIUS_MIN,
    PUPPET_RADIUS_MAX,
  );
  if (!influenceRadius.ok) return influenceRadius;

  if (typeof raw.locked !== "boolean") {
    return { ok: false, error: "ロック状態は真偽値である必要があります。" };
  }

  return {
    ok: true,
    pin: makePin({
      id,
      label: labelRes.value,
      kind: raw.kind,
      restX: restX.value,
      restY: restY.value,
      targetX: targetX.value,
      targetY: targetY.value,
      rotationDeg: rotationDeg.value,
      scaleFactor: scaleFactor.value,
      starchStrengthPct: starchStrengthPct.value,
      overlapDepth: overlapDepth.value,
      influenceRadius: influenceRadius.value,
      locked: raw.locked,
    }),
  };
}

export function validateConfigStrict(
  raw: unknown,
):
  | { readonly ok: true; readonly config: PuppetMeshConfig }
  | { readonly ok: false; readonly error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "メッシュ変形設定が不正です。" };
  }
  if (Object.hasOwn(raw, "__quarantined")) {
    return { ok: false, error: "隔離マーカーを含む設定は読み込めません。" };
  }

  const sampleIdRaw = raw.sampleId;
  let sampleId: PuppetSampleId | null = null;
  if (sampleIdRaw !== null && sampleIdRaw !== undefined) {
    if (!isValidSampleId(sampleIdRaw)) {
      return { ok: false, error: "見本IDが不正です。" };
    }
    sampleId = sampleIdRaw;
  }

  const gridColsRes = assertFiniteInRange(
    raw.gridCols,
    "横分割数",
    PUPPET_GRID_MIN,
    PUPPET_GRID_MAX,
  );
  if (!gridColsRes.ok) return gridColsRes;
  if (!Number.isInteger(gridColsRes.value)) {
    return { ok: false, error: "横分割数は整数で指定してください。" };
  }

  const gridRowsRes = assertFiniteInRange(
    raw.gridRows,
    "縦分割数",
    PUPPET_GRID_MIN,
    PUPPET_GRID_MAX,
  );
  if (!gridRowsRes.ok) return gridRowsRes;
  if (!Number.isInteger(gridRowsRes.value)) {
    return { ok: false, error: "縦分割数は整数で指定してください。" };
  }

  if (!isValidEasingId(raw.easing)) {
    return { ok: false, error: "イージング種別が不正です。" };
  }

  const progressRes = assertFiniteInRange(
    raw.timelineProgressPct,
    "キーフレーム時刻",
    PUPPET_PROGRESS_MIN,
    PUPPET_PROGRESS_MAX,
  );
  if (!progressRes.ok) return progressRes;

  if (
    typeof raw.showRestMesh !== "boolean" ||
    typeof raw.showStarchHeatmap !== "boolean" ||
    typeof raw.showOverlapShading !== "boolean"
  ) {
    return { ok: false, error: "表示切替フラグは真偽値である必要があります。" };
  }

  if (!Array.isArray(raw.pins)) {
    return { ok: false, error: "ピン一覧は配列である必要があります。" };
  }
  if (raw.pins.length > PUPPET_MAX_PINS) {
    return {
      ok: false,
      error: `ピン数は最大${PUPPET_MAX_PINS}点までです（${raw.pins.length}点は読み込めません）。`,
    };
  }

  const seenIds = new Set<string>();
  const pins: PuppetPin[] = [];
  for (const item of raw.pins) {
    const pinRes = validatePinStrict(item);
    if (!pinRes.ok) return pinRes;
    if (seenIds.has(pinRes.pin.id)) {
      return { ok: false, error: `重複するピンID「${pinRes.pin.id}」が含まれています。` };
    }
    seenIds.add(pinRes.pin.id);
    pins.push(pinRes.pin);
  }

  return {
    ok: true,
    config: {
      sampleId,
      gridCols: gridColsRes.value,
      gridRows: gridRowsRes.value,
      easing: raw.easing,
      timelineProgressPct: progressRes.value,
      showRestMesh: raw.showRestMesh,
      showStarchHeatmap: raw.showStarchHeatmap,
      showOverlapShading: raw.showOverlapShading,
      pins,
    },
  };
}

export function importPuppetMeshPackJson(
  raw: string,
):
  | { readonly ok: true; readonly config: PuppetMeshConfig; readonly note: string }
  | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSONデータは文字列である必要があります。" };
  }
  if (measureUtf8Bytes(raw) > PUPPET_MESH_SINGLE_MAX_UTF8_BYTES) {
    return {
      ok: false,
      error: `JSONサイズが上限（${PUPPET_MESH_SINGLE_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
    };
  }
  const stripped = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  const parsedRes = scanAndParseStrictJson(stripped, {
    maxUtf8Bytes: PUPPET_MESH_SINGLE_MAX_UTF8_BYTES,
    maxNodes: PUPPET_MESH_SINGLE_MAX_NODES,
    maxDepth: PUPPET_MESH_MAX_DEPTH,
  });
  if (!parsedRes.ok) return parsedRes;
  const root = parsedRes.value;
  if (!isPlainRecord(root)) {
    return { ok: false, error: "パック形式のJSONオブジェクトが必要です。" };
  }
  if (Object.hasOwn(root, "__quarantined")) {
    return { ok: false, error: "隔離マーカーを含む単一パックは読み込めません。" };
  }
  if (root.format !== PUPPET_MESH_FORMAT) {
    return { ok: false, error: "フォーマット識別子が一致しません。" };
  }
  if (root.schemaVersion !== PUPPET_MESH_SCHEMA_VERSION) {
    return { ok: false, error: "未対応のスキーマバージョンです。" };
  }
  const configRes = validateConfigStrict(root.config);
  if (!configRes.ok) return configRes;

  let note = "";
  if (Object.hasOwn(root, "note") && root.note !== undefined) {
    if (typeof root.note !== "string" || hasControlOrLoneSurrogate(root.note)) {
      return { ok: false, error: "メモ欄に不正な文字が含まれています。" };
    }
    note = root.note.slice(0, 200);
  }
  return { ok: true, config: configRes.config, note };
}

// =============================================================================
// 4-Format Safe Exporters (JSON / CSV / Markdown / SVG)
// =============================================================================

function isInvisibleOrControlCode(code: number): boolean {
  return (
    code <= 0x20 ||
    code === 0x7f ||
    code === 0xa0 ||
    code === 0x3000 ||
    (code >= 0x200b && code <= 0x200d) ||
    code === 0xfeff
  );
}

function stripLeadingInvisiblesPreservingTabCr(text: string): string {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    // Never skip formula-triggering tab (\t = 0x09) or carriage return (\r = 0x0d)
    if (code === 0x09 || code === 0x0d) {
      break;
    }
    if (isInvisibleOrControlCode(code) || /\s/.test(text[idx] ?? "")) {
      idx += 1;
    } else {
      break;
    }
  }
  return text.slice(idx);
}

const PURE_NEGATIVE_NUM_RE = /^-(?:0|[1-9]\d*)(?:\.\d+)?$/;
const LOCAL_PATH_SINGLE_PASS_RE =
  /(https?:\/\/[^\s"'<>|)\]]+)|file:\/\/(?:localhost)?\/[^\s"'<>|)\]]*|\/(?:Users|home)\/[^\s"'<>|)\]]+|[A-Za-z]:[\\/][^\s"'<>|)\]]*/gi;

export function stripLocalPaths(input: string): string {
  return input.replace(LOCAL_PATH_SINGLE_PASS_RE, (_match, httpUrl?: string) => {
    if (httpUrl) return httpUrl;
    return "[パス非表示]";
  });
}

function escapeCsvCell(raw: string | number): string {
  const strRaw =
    typeof raw === "number"
      ? Number.isFinite(raw)
        ? String(Object.is(raw, -0) ? 0 : raw)
        : ""
      : raw;
  // Remove embedded BOMs and strip local file paths while preserving http(s) URLs and trailing v1.0 / 1/2
  const cleaned = stripLocalPaths(strRaw.replaceAll("\uFEFF", ""));
  let safe = cleaned;
  if (!PURE_NEGATIVE_NUM_RE.test(safe)) {
    // Check first char after invisible/whitespace/control characters (without skipping \t / \r formula chars!)
    if (safe.length > 0) {
      const firstCode = safe.charCodeAt(0);
      if (firstCode === 0x09 || firstCode === 0x0d || firstCode === 0x0a) {
        safe = `'${safe}`;
      } else {
        const afterInv = stripLeadingInvisiblesPreservingTabCr(safe);
        const trigger = afterInv[0] ?? "";
        if (
          trigger === "=" ||
          trigger === "+" ||
          trigger === "-" ||
          trigger === "@" ||
          trigger === "\t" ||
          trigger === "\r" ||
          safe[0] === "=" ||
          safe[0] === "+" ||
          safe[0] === "-" ||
          safe[0] === "@"
        ) {
          safe = `'${safe}`;
        }
      }
    }
  }
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

const NAMED_HTML_ENTITY_DECODE_MAP: Readonly<Record<string, string>> = Object.freeze({
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: " ",
});

const ENTITY_TOKEN_RE = /^(?:&(colon|tab|newline|nbsp);|&#x([0-9a-f]+);?|&#([0-9]+);?)/i;
const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data|file):/gi;

function neutralizeDangerousSchemes(input: string): string {
  // Tokenize original string with decoded characters mapped back to [start, end) source spans.
  // Invisible/control/whitespace chars (literal or decoded from entities) are omitted from the
  // collapsed stream so arbitrary-length entity/invisible chains cannot evade detection.
  const collapsedChars: string[] = [];
  const startOffsets: number[] = [];
  const endOffsets: number[] = [];

  let i = 0;
  while (i < input.length) {
    let rawEnd = i + 1;
    let decodedStr = input[i];

    if (input[i] === "&") {
      const match = ENTITY_TOKEN_RE.exec(input.slice(i));
      if (match) {
        rawEnd = i + match[0].length;
        if (match[1]) {
          decodedStr = NAMED_HTML_ENTITY_DECODE_MAP[match[1].toLowerCase()] ?? "";
        } else if (match[2]) {
          const code = Number.parseInt(match[2], 16);
          decodedStr =
            Number.isFinite(code) && code >= 0 && code <= 0x10ffff
              ? String.fromCodePoint(code)
              : "";
        } else if (match[3]) {
          const code = Number.parseInt(match[3], 10);
          decodedStr =
            Number.isFinite(code) && code >= 0 && code <= 0x10ffff
              ? String.fromCodePoint(code)
              : "";
        }
      }
    }

    for (let j = 0; j < decodedStr.length; j += 1) {
      const ch = decodedStr[j];
      const code = decodedStr.charCodeAt(j);
      if (!isInvisibleOrControlCode(code) && !/\s/.test(ch)) {
        collapsedChars.push(ch);
        startOffsets.push(i);
        endOffsets.push(rawEnd);
      }
    }
    i = rawEnd;
  }

  const collapsed = collapsedChars.join("");
  DANGEROUS_SCHEME_RE.lastIndex = 0;
  const ranges: Array<{ start: number; end: number }> = [];
  let schemeMatch: RegExpExecArray | null = DANGEROUS_SCHEME_RE.exec(collapsed);
  while (schemeMatch !== null) {
    const matchStartIdx = schemeMatch.index;
    const matchEndIdx = matchStartIdx + schemeMatch[0].length - 1;
    const origStart = startOffsets[matchStartIdx];
    const origEnd = endOffsets[matchEndIdx];
    const prev = ranges[ranges.length - 1];
    if (prev && origStart <= prev.end) {
      prev.end = Math.max(prev.end, origEnd);
    } else {
      ranges.push({ start: origStart, end: origEnd });
    }
    schemeMatch = DANGEROUS_SCHEME_RE.exec(collapsed);
  }

  if (ranges.length === 0) return input;

  let out = "";
  let cursor = 0;
  for (const r of ranges) {
    out += input.slice(cursor, r.start);
    out += "[危険スキーム遮断]";
    cursor = r.end;
  }
  out += input.slice(cursor);
  return out;
}

function escapeMarkdownText(raw: string): string {
  const pathClean = stripLocalPaths(raw.replaceAll("\uFEFF", ""));
  const schemeClean = neutralizeDangerousSchemes(pathClean);
  const flat = schemeClean.replace(/\r?\n/g, " ");
  // Single-pass escape so internal markers are never double-escaped
  return flat.replace(/[\\|<>[\]()`*_]/g, (ch) => `\\${ch}`);
}

function formatMetricOrDash(value: number, suffix = "", digits = 2): string {
  if (!Number.isFinite(value)) return "—";
  const safe = Object.is(value, -0) ? 0 : value;
  return `${safe.toFixed(digits)}${suffix}`;
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function pinKindLabel(kind: PuppetPinKind): string {
  return PUPPET_PIN_KIND_OPTIONS.find((item) => item.id === kind)?.label ?? "位置";
}

function easingLabel(easing: PuppetEasingId): string {
  return PUPPET_EASING_OPTIONS.find((item) => item.id === easing)?.label ?? "等速直線";
}

export function exportPuppetMeshJson(
  config: PuppetMeshConfig,
  scopeLabel: string,
  note = "",
): string {
  const evaluation = evaluatePuppetMeshDeform(config);
  const payload = {
    format: PUPPET_MESH_FORMAT,
    schemaVersion: PUPPET_MESH_SCHEMA_VERSION,
    scope: stripLocalPaths(scopeLabel),
    note: stripLocalPaths(note),
    config: clonePuppetMeshConfig(config),
    metrics: evaluation.metrics,
  };
  return JSON.stringify(payload, null, 2);
}

export function exportPuppetMeshCsv(config: PuppetMeshConfig, scopeLabel: string): string {
  const safeCfg = clonePuppetMeshConfig(config);
  const evaluation = evaluatePuppetMeshDeform(safeCfg);
  const m = evaluation.metrics;
  const rows: (readonly (string | number)[])[] = [
    ["セクション", "項目", "種別", "値", "単位", "備考"],
    ["概要", "対象", "文字", scopeLabel, "", ""],
    ["概要", "横分割数", "整数", safeCfg.gridCols, "列", ""],
    ["概要", "縦分割数", "整数", safeCfg.gridRows, "行", ""],
    ["概要", "イージング", "文字", easingLabel(safeCfg.easing), "", safeCfg.easing],
    ["概要", "キーフレーム時刻", "数値", safeCfg.timelineProgressPct, "%", ""],
    ["指標", "頂点数", "整数", m.vertexCount, "点", ""],
    ["指標", "三角形数", "整数", m.triangleCount, "面", ""],
    ["指標", "最大変位率", "数値", m.maxDisplacementPct, "%", ""],
    ["指標", "平均歪み", "数値", m.avgDistortionPct, "%", ""],
    ["指標", "面積保存率", "数値", m.areaRetentionPct, "%", ""],
    [
      "指標",
      "反転三角形数",
      "整数",
      m.invertedTriangles,
      "面",
      m.invertedTriangles > 0 ? "警告あり" : "正常",
    ],
    ["指標", "剛性保護率", "数値", m.starchProtectionPct, "%", ""],
    ["指標", "重なり深度最小", "数値", m.overlapDepthMin, "", ""],
    ["指標", "重なり深度最大", "数値", m.overlapDepthMax, "", ""],
  ];

  for (const pin of safeCfg.pins) {
    rows.push([
      "ピン",
      pin.label,
      pinKindLabel(pin.kind),
      pin.targetX,
      "座標",
      `基準(${pin.restX},${pin.restY})→目標(${pin.targetX},${pin.targetY}) 回転${pin.rotationDeg} 倍率${pin.scaleFactor} 剛性${pin.starchStrengthPct}% 深度${pin.overlapDepth} 半径${pin.influenceRadius} ${pin.locked ? "ロック" : "編集可"}`,
    ]);
  }

  return `\uFEFF${rows.map((r) => r.map(escapeCsvCell).join(",")).join("\n")}`;
}

export function exportPuppetMeshMarkdown(config: PuppetMeshConfig, scopeLabel: string): string {
  const safeCfg = clonePuppetMeshConfig(config);
  const evaluation = evaluatePuppetMeshDeform(safeCfg);
  const m = evaluation.metrics;
  const lines: string[] = [
    "# パペット・メッシュ変形レポート",
    "",
    `- 対象: ${escapeMarkdownText(scopeLabel)}`,
    `- 分割密度: ${safeCfg.gridCols} × ${safeCfg.gridRows}`,
    `- イージング: ${escapeMarkdownText(easingLabel(safeCfg.easing))}`,
    `- キーフレーム時刻: ${formatMetricOrDash(safeCfg.timelineProgressPct, "%", 0)}`,
    "",
    "## 品質指標",
    "",
    "| 項目 | 値 |",
    "| --- | --- |",
    `| 頂点数 | ${formatMetricOrDash(m.vertexCount, "", 0)} |`,
    `| 三角形数 | ${formatMetricOrDash(m.triangleCount, "", 0)} |`,
    `| 最大変位率 | ${formatMetricOrDash(m.maxDisplacementPct, "%", 2)} |`,
    `| 平均歪み | ${formatMetricOrDash(m.avgDistortionPct, "%", 2)} |`,
    `| 面積保存率 | ${formatMetricOrDash(m.areaRetentionPct, "%", 2)} |`,
    `| 反転三角形数 | ${formatMetricOrDash(m.invertedTriangles, "", 0)} |`,
    `| 剛性保護率 | ${formatMetricOrDash(m.starchProtectionPct, "%", 1)} |`,
    `| 重なり深度範囲 | ${formatMetricOrDash(m.overlapDepthMin, "", 1)} 〜 ${formatMetricOrDash(m.overlapDepthMax, "", 1)} |`,
    "",
    "## ピン一覧",
    "",
    "| ピン名 | 種別 | 基準座標 | 目標座標 | 回転(度) | 倍率 | 剛性(%) | 深度 | 半径 | ロック |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const pin of safeCfg.pins) {
    lines.push(
      `| ${escapeMarkdownText(pin.label)} | ${escapeMarkdownText(pinKindLabel(pin.kind))} | ${formatMetricOrDash(pin.restX, "", 3)}, ${formatMetricOrDash(pin.restY, "", 3)} | ${formatMetricOrDash(pin.targetX, "", 3)}, ${formatMetricOrDash(pin.targetY, "", 3)} | ${formatMetricOrDash(pin.rotationDeg, "", 1)} | ${formatMetricOrDash(pin.scaleFactor, "", 2)} | ${formatMetricOrDash(pin.starchStrengthPct, "", 1)} | ${formatMetricOrDash(pin.overlapDepth, "", 1)} | ${formatMetricOrDash(pin.influenceRadius, "", 2)} | ${pin.locked ? "保護中" : "可"} |`,
    );
  }
  return lines.join("\n");
}

/**
 * Pure standalone HEX-resolved SVG export (zero var(--...), zero external refs, XML-escaped, finite viewBox).
 */
export function exportPuppetMeshSvg(config: PuppetMeshConfig, scopeLabel: string): string {
  const w = 320;
  const h = 240;
  const safeW = Number.isFinite(w) && w > 0 ? w : 320;
  const safeH = Number.isFinite(h) && h > 0 ? h : 240;
  const evaluation = evaluatePuppetMeshDeform(config);
  const px = (x: number) => (Number.isFinite(x) ? (x * safeW).toFixed(2) : "0.00");
  const py = (y: number) => (Number.isFinite(y) ? (y * safeH).toFixed(2) : "0.00");

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${safeW}" height="${safeH}" viewBox="0 0 ${safeW} ${safeH}" role="img" aria-label="${escapeXml(stripLocalPaths(scopeLabel))} パペット・メッシュ変形比較図">`,
    `<rect x="0" y="0" width="${safeW}" height="${safeH}" fill="#141518" />`,
  ];

  // Rest mesh overlay
  if (config.showRestMesh) {
    for (const tri of evaluation.triangles) {
      const a = evaluation.vertices[tri.v0];
      const b = evaluation.vertices[tri.v1];
      const c = evaluation.vertices[tri.v2];
      parts.push(
        `<polygon points="${px(a.restX)},${py(a.restY)} ${px(b.restX)},${py(b.restY)} ${px(c.restX)},${py(c.restY)}" fill="none" stroke="#343841" stroke-width="0.7" stroke-dasharray="2 2" />`,
      );
    }
  }

  // Deformed triangles sorted by Z-overlap depth
  for (const tri of evaluation.sortedTriangles) {
    const a = evaluation.vertices[tri.v0];
    const b = evaluation.vertices[tri.v1];
    const c = evaluation.vertices[tri.v2];
    let fill = "#25282e";
    let stroke = "#4b8df8";
    if (tri.inverted) {
      fill = "#7f1d1d";
      stroke = "#e05a5a";
    } else if (config.showStarchHeatmap && tri.starchWeight >= 0.2) {
      fill = tri.starchWeight >= 0.6 ? "#92400e" : "#78350f";
      stroke = "#d9a441";
    } else if (config.showOverlapShading) {
      fill = tri.overlapDepth > 20 ? "#1e3a5f" : tri.overlapDepth < -20 ? "#1e293b" : "#25282e";
      stroke = tri.overlapDepth > 20 ? "#60a5fa" : "#475569";
    }
    parts.push(
      `<polygon points="${px(a.x)},${py(a.y)} ${px(b.x)},${py(b.y)} ${px(c.x)},${py(c.y)}" fill="${fill}" fill-opacity="0.72" stroke="${stroke}" stroke-width="0.9" />`,
    );
  }

  // Pin markers
  for (const ep of evaluation.effectivePins) {
    const color =
      ep.pin.kind === "starch"
        ? "#d9a441"
        : ep.pin.kind === "bend_rotate"
          ? "#a78bfa"
          : ep.pin.kind === "overlap"
            ? "#38bdf8"
            : "#3fb97a";
    parts.push(
      `<line x1="${px(ep.pin.restX)}" y1="${py(ep.pin.restY)}" x2="${px(ep.currentX)}" y2="${py(ep.currentY)}" stroke="${color}" stroke-width="1.4" />`,
      `<circle cx="${px(ep.pin.restX)}" cy="${py(ep.pin.restY)}" r="2.5" fill="#141518" stroke="${color}" stroke-width="1" />`,
      `<circle cx="${px(ep.currentX)}" cy="${py(ep.currentY)}" r="4.5" fill="${color}" stroke="#f3f5f8" stroke-width="1" />`,
    );
  }

  parts.push("</svg>");
  return parts.join("");
}

/**
 * Helper to generate a safe unique pin ID not colliding with existing pins or polluted keys.
 */
export function createNextPinId(existing: readonly PuppetPin[]): string {
  const used = new Set(existing.map((p) => p.id));
  for (let i = 1; i <= 999; i += 1) {
    const candidate = `pin-node-${i}`;
    if (!used.has(candidate) && !isPollutedKey(candidate)) {
      return candidate;
    }
  }
  return `pin-node-${existing.length + 1}`;
}

export function createDefaultPin(
  existing: readonly PuppetPin[],
  kind: PuppetPinKind = "position",
): PuppetPin {
  const idx = existing.length + 1;
  const offset = ((idx - 1) % 5) * 0.08 - 0.16;
  const restX = normalizeRound(normalizeFinite(0.5 + offset, 0.5, 0.12, 0.88), 3);
  const restY = normalizeRound(
    normalizeFinite(0.5 + (idx % 2 === 0 ? 0.12 : -0.12), 0.5, 0.12, 0.88),
    3,
  );
  return makePin({
    id: createNextPinId(existing),
    label: `${pinKindLabel(kind)}ピン${idx}`,
    kind,
    restX,
    restY,
    targetX: restX,
    targetY: restY,
    rotationDeg: 0,
    scaleFactor: 1,
    starchStrengthPct: kind === "starch" ? 80 : 0,
    overlapDepth: kind === "overlap" ? 40 : 0,
    influenceRadius: 0.28,
    locked: false,
  });
}

export function sanitizeUpdatedPin(current: PuppetPin, patch: Partial<PuppetPin>): PuppetPin {
  if (current.locked) {
    // Only allow unlocking when locked:true
    if (patch.locked === false) {
      return makePin({ ...current, locked: false });
    }
    return current;
  }
  return makePin({
    ...current,
    ...patch,
    id: current.id,
  });
}
