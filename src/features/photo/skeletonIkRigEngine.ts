/**
 * Pure 2D Skeleton Inverse Kinematics (IK) Rigging Engine (Issue #1333).
 *
 * ZERO-RUST front-end domain module:
 * - 6 character rigging samples (arm reach, grounded leg squat, 5-joint tail,
 *   ribbon wave, clamped robot arm, elastic stretch punch)
 * - 2 real IK solvers:
 *   1. two_bone_analytic: Exact Law of Cosines 2-bone solver with pole direction
 *      ("cw" | "ccw"), angle limits, locked bone handling, singularity safety,
 *      and optional stretch.
 *   2. fabrik_multi: Iterative angle-constrained FABRIK (2..8 bones) with root
 *      pinning, bone-length preservation, locked bone coupling, and optional stretch.
 * - FK/IK shortest-arc wrap-around blending (0..100%)
 * - 2-pose target morphing (0..100%) with linear / ease_in_out / ease_out_back
 * - Strict pre-parse JSON scanner (UTF-8 budget before BOM check, short-escape /
 *   control / lone-surrogate / duplicate / polluted / __quarantined / overflow rejection)
 * - Hardened 4-format exporters: JSON / CSV / Markdown / SVG (HEX-resolved, XML-escaped)
 */

export const IK_RIG_FORMAT = "shitateya.skeletonIkRig";
export const IK_RIG_SCHEMA_VERSION = 1;

export const IK_SINGLE_MAX_UTF8_BYTES = 1_048_576; // 1 MiB
export const IK_SINGLE_MAX_NODES = 10_000;
export const IK_STORAGE_MAX_UTF8_BYTES = 4_194_304; // 4 MiB
export const IK_STORAGE_MAX_NODES = 100_000;
export const IK_MAX_DEPTH = 16;

export const IK_MIN_BONES = 2;
export const IK_MAX_BONES = 8;
export const IK_BONE_LENGTH_MIN = 10;
export const IK_BONE_LENGTH_MAX = 200;
export const IK_ANGLE_MIN = -180;
export const IK_ANGLE_MAX = 180;
export const IK_STRETCH_MIN = 1;
export const IK_STRETCH_MAX = 2;
export const IK_ITERATIONS_MIN = 1;
export const IK_ITERATIONS_MAX = 60;
export const IK_TOLERANCE_PX = 0.05;
export const IK_COORD_MIN = -400;
export const IK_COORD_MAX = 800;
export const IK_PCT_MIN = 0;
export const IK_PCT_MAX = 100;
export const IK_LABEL_MAX_CHARS = 48;
export const IK_SVG_WIDTH = 360;
export const IK_SVG_HEIGHT = 280;

export type IkSolverMode = "two_bone_analytic" | "fabrik_multi";
export type IkPoleDirection = "cw" | "ccw";
export type IkEasingId = "linear" | "ease_in_out" | "ease_out_back";
export type IkSampleId =
  | "character_arm_reach"
  | "grounded_leg_squat"
  | "tail_5joint_chain"
  | "ribbon_wave_chain"
  | "robot_arm_clamped"
  | "elastic_stretch_punch";

export interface IkBoneSpec {
  readonly id: string;
  readonly label: string;
  readonly lengthPx: number;
  readonly fkAngleDeg: number;
  readonly minAngleDeg: number;
  readonly maxAngleDeg: number;
  readonly locked: boolean;
}

export interface IkRigConfig {
  readonly sampleId: IkSampleId | null;
  readonly solverMode: IkSolverMode;
  readonly rootX: number;
  readonly rootY: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly poseBTargetX: number;
  readonly poseBTargetY: number;
  readonly poseMorphPct: number;
  readonly easing: IkEasingId;
  readonly poleDirection: IkPoleDirection;
  readonly fkIkBlendPct: number;
  readonly allowStretch: boolean;
  readonly maxStretchRatio: number;
  readonly maxIterations: number;
  readonly showFkGhost: boolean;
  readonly showAngleLimits: boolean;
  readonly showReachCircle: boolean;
  readonly bones: readonly IkBoneSpec[];
}

export interface IkPoint {
  readonly x: number;
  readonly y: number;
}

export interface IkSolvedBone {
  readonly id: string;
  readonly label: string;
  readonly startX: number;
  readonly startY: number;
  readonly endX: number;
  readonly endY: number;
  readonly restLengthPx: number;
  readonly effectiveLengthPx: number;
  readonly fkRelativeAngleDeg: number;
  readonly ikRelativeAngleDeg: number;
  readonly relativeAngleDeg: number;
  readonly worldAngleDeg: number;
  readonly minAngleDeg: number;
  readonly maxAngleDeg: number;
  readonly locked: boolean;
  readonly clamped: boolean;
}

export interface IkRigMetrics {
  readonly endEffectorErrorPx: number;
  readonly totalChainLengthPx: number;
  readonly effectiveStretchRatio: number;
  readonly clampedJointCount: number;
  readonly iterationsUsed: number;
  readonly fkIkTipDeltaPx: number;
  readonly easedMorphFactor: number;
  readonly targetDistancePx: number;
}

export interface IkRigSolution {
  readonly effectiveTarget: IkPoint;
  readonly fkJoints: readonly IkPoint[];
  readonly ikJoints: readonly IkPoint[];
  readonly joints: readonly IkPoint[];
  readonly bones: readonly IkSolvedBone[];
  readonly metrics: IkRigMetrics;
  readonly poleCrossProduct: number;
}

export interface IkSampleSpec {
  readonly id: IkSampleId;
  readonly label: string;
  readonly summary: string;
  readonly config: IkRigConfig;
}

export const IK_SOLVER_OPTIONS: readonly { readonly id: IkSolverMode; readonly label: string }[] =
  Object.freeze([
    { id: "two_bone_analytic", label: "2関節解析IK" },
    { id: "fabrik_multi", label: "多関節FABRIK" },
  ]);

export const IK_POLE_OPTIONS: readonly { readonly id: IkPoleDirection; readonly label: string }[] =
  Object.freeze([
    { id: "cw", label: "時計回り (CW)" },
    { id: "ccw", label: "反時計回り (CCW)" },
  ]);

export const IK_EASING_OPTIONS: readonly { readonly id: IkEasingId; readonly label: string }[] =
  Object.freeze([
    { id: "linear", label: "等速直線" },
    { id: "ease_in_out", label: "緩急滑らか" },
    { id: "ease_out_back", label: "弾み戻し" },
  ]);

export const IK_POLLUTED_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);

export function isPollutedKey(key: string): boolean {
  return IK_POLLUTED_KEYS.has(key);
}

const QUARANTINED_KEY = "__quarantined";

export function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

export function normalizeFinite(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const num = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(num)) {
    const safeFb = Number.isFinite(fallback) ? fallback : min;
    return normalizeZero(Math.min(max, Math.max(min, safeFb)));
  }
  return normalizeZero(Math.min(max, Math.max(min, num)));
}

export function normalizeInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = normalizeFinite(value, fallback, min, max);
  const rounded = Math.round(num);
  return normalizeZero(Math.min(max, Math.max(min, rounded)));
}

export function normalizeRound(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return normalizeZero(Math.round(value * factor) / factor);
}

export function wrapAngleDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let w = ((((deg + 180) % 360) + 360) % 360) - 180;
  if (w === -180 && deg > 0) w = 180;
  return normalizeZero(w);
}

export function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  if (!Number.isFinite(fromDeg) || !Number.isFinite(toDeg)) return 0;
  return normalizeZero(((((toDeg - fromDeg + 540) % 360) + 360) % 360) - 180);
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

function clampNum(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return normalizeZero(Math.min(max, Math.max(min, value)));
}

export function hasControlOrLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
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

export function validateBoneLabel(
  raw: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "ボーン名は文字列で入力してください。" };
  }
  if (hasControlOrLoneSurrogate(raw)) {
    return { ok: false, error: "ボーン名に使用できない制御文字または不正文字が含まれています。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "ボーン名を入力してください（空白のみは不可）。" };
  }
  if (Array.from(trimmed).length > IK_LABEL_MAX_CHARS) {
    return {
      ok: false,
      error: `ボーン名は${IK_LABEL_MAX_CHARS}文字以内で入力してください。`,
    };
  }
  return { ok: true, value: trimmed };
}

export function validateSafeId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (hasControlOrLoneSurrogate(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  if (isPollutedKey(trimmed) || trimmed === QUARANTINED_KEY) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(trimmed)) return null;
  return trimmed;
}

export function isValidSolverMode(raw: unknown): raw is IkSolverMode {
  return raw === "two_bone_analytic" || raw === "fabrik_multi";
}

export function isValidPoleDirection(raw: unknown): raw is IkPoleDirection {
  return raw === "cw" || raw === "ccw";
}

export function isValidEasingId(raw: unknown): raw is IkEasingId {
  return raw === "linear" || raw === "ease_in_out" || raw === "ease_out_back";
}

export function isValidSampleId(raw: unknown): raw is IkSampleId {
  return (
    raw === "character_arm_reach" ||
    raw === "grounded_leg_squat" ||
    raw === "tail_5joint_chain" ||
    raw === "ribbon_wave_chain" ||
    raw === "robot_arm_clamped" ||
    raw === "elastic_stretch_punch"
  );
}

function makeBone(spec: IkBoneSpec): IkBoneSpec {
  const minA = normalizeRound(
    normalizeFinite(spec.minAngleDeg, -180, IK_ANGLE_MIN, IK_ANGLE_MAX),
    2,
  );
  const maxA = normalizeRound(normalizeFinite(spec.maxAngleDeg, 180, minA, IK_ANGLE_MAX), 2);
  return Object.freeze({
    id: spec.id,
    label: spec.label,
    lengthPx: normalizeRound(
      normalizeFinite(spec.lengthPx, 60, IK_BONE_LENGTH_MIN, IK_BONE_LENGTH_MAX),
      2,
    ),
    fkAngleDeg: normalizeRound(normalizeFinite(spec.fkAngleDeg, 0, IK_ANGLE_MIN, IK_ANGLE_MAX), 2),
    minAngleDeg: minA,
    maxAngleDeg: maxA,
    locked: Boolean(spec.locked),
  });
}

function makeConfig(cfg: IkRigConfig): IkRigConfig {
  return Object.freeze({
    sampleId: cfg.sampleId,
    solverMode: cfg.solverMode,
    rootX: normalizeRound(normalizeFinite(cfg.rootX, 80, IK_COORD_MIN, IK_COORD_MAX), 2),
    rootY: normalizeRound(normalizeFinite(cfg.rootY, 140, IK_COORD_MIN, IK_COORD_MAX), 2),
    targetX: normalizeRound(normalizeFinite(cfg.targetX, 210, IK_COORD_MIN, IK_COORD_MAX), 2),
    targetY: normalizeRound(normalizeFinite(cfg.targetY, 110, IK_COORD_MIN, IK_COORD_MAX), 2),
    poseBTargetX: normalizeRound(
      normalizeFinite(cfg.poseBTargetX, 175, IK_COORD_MIN, IK_COORD_MAX),
      2,
    ),
    poseBTargetY: normalizeRound(
      normalizeFinite(cfg.poseBTargetY, 65, IK_COORD_MIN, IK_COORD_MAX),
      2,
    ),
    poseMorphPct: normalizeRound(normalizeFinite(cfg.poseMorphPct, 0, IK_PCT_MIN, IK_PCT_MAX), 1),
    easing: cfg.easing,
    poleDirection: cfg.poleDirection,
    fkIkBlendPct: normalizeRound(normalizeFinite(cfg.fkIkBlendPct, 100, IK_PCT_MIN, IK_PCT_MAX), 1),
    allowStretch: Boolean(cfg.allowStretch),
    maxStretchRatio: normalizeRound(
      normalizeFinite(cfg.maxStretchRatio, 1, IK_STRETCH_MIN, IK_STRETCH_MAX),
      2,
    ),
    maxIterations: normalizeInt(cfg.maxIterations, 24, IK_ITERATIONS_MIN, IK_ITERATIONS_MAX),
    showFkGhost: Boolean(cfg.showFkGhost),
    showAngleLimits: Boolean(cfg.showAngleLimits),
    showReachCircle: Boolean(cfg.showReachCircle),
    bones: Object.freeze(cfg.bones.map(makeBone)),
  });
}

export const IK_SAMPLES: readonly IkSampleSpec[] = Object.freeze([
  Object.freeze({
    id: "character_arm_reach",
    label: "キャラクター腕リーチ",
    summary: "2関節解析IK・ひじ曲げ・角度制限付きリーチ姿勢",
    config: makeConfig({
      sampleId: "character_arm_reach",
      solverMode: "two_bone_analytic",
      rootX: 84,
      rootY: 146,
      targetX: 212,
      targetY: 108,
      poseBTargetX: 168,
      poseBTargetY: 58,
      poseMorphPct: 0,
      easing: "ease_in_out",
      poleDirection: "cw",
      fkIkBlendPct: 100,
      allowStretch: false,
      maxStretchRatio: 1,
      maxIterations: 20,
      showFkGhost: true,
      showAngleLimits: true,
      showReachCircle: true,
      bones: [
        makeBone({
          id: "upper_arm",
          label: "上腕",
          lengthPx: 88,
          fkAngleDeg: 18,
          minAngleDeg: -135,
          maxAngleDeg: 120,
          locked: false,
        }),
        makeBone({
          id: "forearm",
          label: "前腕",
          lengthPx: 76,
          fkAngleDeg: -42,
          minAngleDeg: -145,
          maxAngleDeg: 145,
          locked: false,
        }),
      ],
    }),
  }),
  Object.freeze({
    id: "grounded_leg_squat",
    label: "接地脚しゃがみ",
    summary: "2関節解析IK・ポール反転による膝方向切替",
    config: makeConfig({
      sampleId: "grounded_leg_squat",
      solverMode: "two_bone_analytic",
      rootX: 180,
      rootY: 58,
      targetX: 184,
      targetY: 222,
      poseBTargetX: 168,
      poseBTargetY: 164,
      poseMorphPct: 0,
      easing: "ease_in_out",
      poleDirection: "ccw",
      fkIkBlendPct: 100,
      allowStretch: false,
      maxStretchRatio: 1,
      maxIterations: 20,
      showFkGhost: true,
      showAngleLimits: true,
      showReachCircle: true,
      bones: [
        makeBone({
          id: "thigh",
          label: "大腿",
          lengthPx: 98,
          fkAngleDeg: 82,
          minAngleDeg: -150,
          maxAngleDeg: 165,
          locked: false,
        }),
        makeBone({
          id: "shin",
          label: "下腿",
          lengthPx: 94,
          fkAngleDeg: 14,
          minAngleDeg: -150,
          maxAngleDeg: 150,
          locked: false,
        }),
      ],
    }),
  }),
  Object.freeze({
    id: "tail_5joint_chain",
    label: "5関節尻尾しなり",
    summary: "FABRIK 5ボーン・滑らかな弧を描く尻尾チェーン",
    config: makeConfig({
      sampleId: "tail_5joint_chain",
      solverMode: "fabrik_multi",
      rootX: 58,
      rootY: 170,
      targetX: 256,
      targetY: 88,
      poseBTargetX: 222,
      poseBTargetY: 208,
      poseMorphPct: 0,
      easing: "ease_in_out",
      poleDirection: "ccw",
      fkIkBlendPct: 100,
      allowStretch: false,
      maxStretchRatio: 1,
      maxIterations: 50,
      showFkGhost: true,
      showAngleLimits: false,
      showReachCircle: true,
      bones: [
        makeBone({
          id: "tail_1",
          label: "尻尾1",
          lengthPx: 48,
          fkAngleDeg: 12,
          minAngleDeg: -65,
          maxAngleDeg: 65,
          locked: false,
        }),
        makeBone({
          id: "tail_2",
          label: "尻尾2",
          lengthPx: 46,
          fkAngleDeg: 8,
          minAngleDeg: -65,
          maxAngleDeg: 65,
          locked: false,
        }),
        makeBone({
          id: "tail_3",
          label: "尻尾3",
          lengthPx: 44,
          fkAngleDeg: -10,
          minAngleDeg: -70,
          maxAngleDeg: 70,
          locked: false,
        }),
        makeBone({
          id: "tail_4",
          label: "尻尾4",
          lengthPx: 42,
          fkAngleDeg: -18,
          minAngleDeg: -75,
          maxAngleDeg: 75,
          locked: false,
        }),
        makeBone({
          id: "tail_5",
          label: "尻尾5",
          lengthPx: 40,
          fkAngleDeg: -22,
          minAngleDeg: -80,
          maxAngleDeg: 80,
          locked: false,
        }),
      ],
    }),
  }),
  Object.freeze({
    id: "ribbon_wave_chain",
    label: "リボンの波打ち",
    summary: "FABRIK 6ボーン・緩やかな角度制限で揺らぎ追従",
    config: makeConfig({
      sampleId: "ribbon_wave_chain",
      solverMode: "fabrik_multi",
      rootX: 46,
      rootY: 112,
      targetX: 274,
      targetY: 158,
      poseBTargetX: 244,
      poseBTargetY: 74,
      poseMorphPct: 0,
      easing: "ease_out_back",
      poleDirection: "cw",
      fkIkBlendPct: 100,
      allowStretch: false,
      maxStretchRatio: 1,
      maxIterations: 56,
      showFkGhost: true,
      showAngleLimits: false,
      showReachCircle: true,
      bones: [
        makeBone({
          id: "rib_1",
          label: "リボン1",
          lengthPx: 42,
          fkAngleDeg: -10,
          minAngleDeg: -85,
          maxAngleDeg: 85,
          locked: false,
        }),
        makeBone({
          id: "rib_2",
          label: "リボン2",
          lengthPx: 42,
          fkAngleDeg: 18,
          minAngleDeg: -85,
          maxAngleDeg: 85,
          locked: false,
        }),
        makeBone({
          id: "rib_3",
          label: "リボン3",
          lengthPx: 40,
          fkAngleDeg: -20,
          minAngleDeg: -85,
          maxAngleDeg: 85,
          locked: false,
        }),
        makeBone({
          id: "rib_4",
          label: "リボン4",
          lengthPx: 40,
          fkAngleDeg: 22,
          minAngleDeg: -85,
          maxAngleDeg: 85,
          locked: false,
        }),
        makeBone({
          id: "rib_5",
          label: "リボン5",
          lengthPx: 38,
          fkAngleDeg: -18,
          minAngleDeg: -85,
          maxAngleDeg: 85,
          locked: false,
        }),
        makeBone({
          id: "rib_6",
          label: "リボン6",
          lengthPx: 36,
          fkAngleDeg: 12,
          minAngleDeg: -85,
          maxAngleDeg: 85,
          locked: false,
        }),
      ],
    }),
  }),
  Object.freeze({
    id: "robot_arm_clamped",
    label: "ロボットアーム角度制限",
    summary: "厳格な関節リミットで機械的逆折れを防止",
    config: makeConfig({
      sampleId: "robot_arm_clamped",
      solverMode: "fabrik_multi",
      rootX: 74,
      rootY: 196,
      targetX: 186,
      targetY: 262,
      poseBTargetX: 112,
      poseBTargetY: 54,
      poseMorphPct: 0,
      easing: "linear",
      poleDirection: "cw",
      fkIkBlendPct: 100,
      allowStretch: false,
      maxStretchRatio: 1,
      maxIterations: 40,
      showFkGhost: true,
      showAngleLimits: true,
      showReachCircle: true,
      bones: [
        makeBone({
          id: "mech_1",
          label: "基部ブーム",
          lengthPx: 74,
          fkAngleDeg: -50,
          minAngleDeg: -75,
          maxAngleDeg: 10,
          locked: false,
        }),
        makeBone({
          id: "mech_2",
          label: "中間アーム",
          lengthPx: 66,
          fkAngleDeg: 24,
          minAngleDeg: -20,
          maxAngleDeg: 55,
          locked: false,
        }),
        makeBone({
          id: "mech_3",
          label: "手首リンク",
          lengthPx: 50,
          fkAngleDeg: 15,
          minAngleDeg: -45,
          maxAngleDeg: 45,
          locked: false,
        }),
      ],
    }),
  }),
  Object.freeze({
    id: "elastic_stretch_punch",
    label: "ストレッチ弾性パンチ",
    summary: "到達距離超過時に最大1.5倍まで伸縮追従",
    config: makeConfig({
      sampleId: "elastic_stretch_punch",
      solverMode: "two_bone_analytic",
      rootX: 64,
      rootY: 146,
      targetX: 298,
      targetY: 132,
      poseBTargetX: 156,
      poseBTargetY: 162,
      poseMorphPct: 0,
      easing: "ease_out_back",
      poleDirection: "cw",
      fkIkBlendPct: 100,
      allowStretch: true,
      maxStretchRatio: 1.5,
      maxIterations: 24,
      showFkGhost: true,
      showAngleLimits: true,
      showReachCircle: true,
      bones: [
        makeBone({
          id: "punch_1",
          label: "上腕",
          lengthPx: 80,
          fkAngleDeg: 25,
          minAngleDeg: -145,
          maxAngleDeg: 145,
          locked: false,
        }),
        makeBone({
          id: "punch_2",
          label: "前腕拳",
          lengthPx: 76,
          fkAngleDeg: -52,
          minAngleDeg: -155,
          maxAngleDeg: 155,
          locked: false,
        }),
      ],
    }),
  }),
]);

export function getIkSampleSpec(id: IkSampleId): IkSampleSpec {
  return IK_SAMPLES.find((s) => s.id === id) ?? IK_SAMPLES[0];
}

export function cloneIkBone(bone: IkBoneSpec): IkBoneSpec {
  return {
    id: bone.id,
    label: bone.label,
    lengthPx: bone.lengthPx,
    fkAngleDeg: bone.fkAngleDeg,
    minAngleDeg: bone.minAngleDeg,
    maxAngleDeg: bone.maxAngleDeg,
    locked: bone.locked,
  };
}

export function cloneIkRigConfig(config: IkRigConfig): IkRigConfig {
  return {
    sampleId: config.sampleId,
    solverMode: config.solverMode,
    rootX: config.rootX,
    rootY: config.rootY,
    targetX: config.targetX,
    targetY: config.targetY,
    poseBTargetX: config.poseBTargetX,
    poseBTargetY: config.poseBTargetY,
    poseMorphPct: config.poseMorphPct,
    easing: config.easing,
    poleDirection: config.poleDirection,
    fkIkBlendPct: config.fkIkBlendPct,
    allowStretch: config.allowStretch,
    maxStretchRatio: config.maxStretchRatio,
    maxIterations: config.maxIterations,
    showFkGhost: config.showFkGhost,
    showAngleLimits: config.showAngleLimits,
    showReachCircle: config.showReachCircle,
    bones: config.bones.map(cloneIkBone),
  };
}

export function createDefaultIkRigConfig(): IkRigConfig {
  return cloneIkRigConfig(IK_SAMPLES[0].config);
}

export function areBonesEqual(a: IkBoneSpec, b: IkBoneSpec): boolean {
  return (
    a.id === b.id &&
    a.label === b.label &&
    a.lengthPx === b.lengthPx &&
    a.fkAngleDeg === b.fkAngleDeg &&
    a.minAngleDeg === b.minAngleDeg &&
    a.maxAngleDeg === b.maxAngleDeg &&
    a.locked === b.locked
  );
}

export function areIkConfigsEqual(a: IkRigConfig, b: IkRigConfig): boolean {
  if (
    a.sampleId !== b.sampleId ||
    a.solverMode !== b.solverMode ||
    a.rootX !== b.rootX ||
    a.rootY !== b.rootY ||
    a.targetX !== b.targetX ||
    a.targetY !== b.targetY ||
    a.poseBTargetX !== b.poseBTargetX ||
    a.poseBTargetY !== b.poseBTargetY ||
    a.poseMorphPct !== b.poseMorphPct ||
    a.easing !== b.easing ||
    a.poleDirection !== b.poleDirection ||
    a.fkIkBlendPct !== b.fkIkBlendPct ||
    a.allowStretch !== b.allowStretch ||
    a.maxStretchRatio !== b.maxStretchRatio ||
    a.maxIterations !== b.maxIterations ||
    a.showFkGhost !== b.showFkGhost ||
    a.showAngleLimits !== b.showAngleLimits ||
    a.showReachCircle !== b.showReachCircle ||
    a.bones.length !== b.bones.length
  ) {
    return false;
  }
  for (let i = 0; i < a.bones.length; i += 1) {
    if (!areBonesEqual(a.bones[i], b.bones[i])) return false;
  }
  return true;
}

export function evaluateIkEasing(easing: IkEasingId, morphPct: number): number {
  const t = clampNum(morphPct, IK_PCT_MIN, IK_PCT_MAX) / 100;
  if (t === 0) return 0;
  if (t === 1) return 1;
  switch (easing) {
    case "linear":
      return normalizeZero(t);
    case "ease_in_out":
      return normalizeZero(t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
    case "ease_out_back": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return normalizeZero(1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2);
    }
  }
}

function computeJointsFromRelativeAngles(
  rootX: number,
  rootY: number,
  lengths: readonly number[],
  relAnglesDeg: readonly number[],
): IkPoint[] {
  const pts: IkPoint[] = [{ x: normalizeZero(rootX), y: normalizeZero(rootY) }];
  let worldDeg = 0;
  let cx = rootX;
  let cy = rootY;
  for (let i = 0; i < lengths.length; i += 1) {
    worldDeg += relAnglesDeg[i] ?? 0;
    const rad = degToRad(worldDeg);
    const len = lengths[i] ?? 0;
    cx += Math.cos(rad) * len;
    cy += Math.sin(rad) * len;
    pts.push({ x: normalizeZero(cx), y: normalizeZero(cy) });
  }
  return pts;
}

function solveTwoBoneAnalytic(
  bones: readonly IkBoneSpec[],
  rootX: number,
  rootY: number,
  targetX: number,
  targetY: number,
  poleDirection: IkPoleDirection,
  allowStretch: boolean,
  maxStretchRatio: number,
): {
  ikRelAngles: number[];
  effectiveLengths: number[];
  stretchRatio: number;
  clampedFlags: boolean[];
  iterationsUsed: number;
  poleCrossProduct: number;
} {
  const n = bones.length;
  const ikRelAngles = bones.map((b) => b.fkAngleDeg);
  const effectiveLengths = bones.map((b) => b.lengthPx);
  const clampedFlags = bones.map(() => false);

  const idxA = n - 2;
  const idxB = n - 1;
  const boneA = bones[idxA];
  const boneB = bones[idxB];

  // Upper bones (if n > 2) stay at FK angles
  let baseX = rootX;
  let baseY = rootY;
  let baseWorldDeg = 0;
  for (let i = 0; i < idxA; i += 1) {
    baseWorldDeg += bones[i].fkAngleDeg;
    const rad = degToRad(baseWorldDeg);
    baseX += Math.cos(rad) * bones[i].lengthPx;
    baseY += Math.sin(rad) * bones[i].lengthPx;
  }

  const L1 = boneA.lengthPx;
  const L2 = boneB.lengthPx;
  const dx = targetX - baseX;
  const dy = targetY - baseY;
  const dist = Math.hypot(dx, dy);

  let stretchRatio = 1;
  if (!boneA.locked && !boneB.locked && allowStretch && dist > L1 + L2 && L1 + L2 > 0) {
    stretchRatio = clampNum(dist / (L1 + L2), 1, maxStretchRatio);
  }
  const sL1 = L1 * stretchRatio;
  const sL2 = L2 * stretchRatio;
  effectiveLengths[idxA] = sL1;
  effectiveLengths[idxB] = sL2;

  const sign = poleDirection === "cw" ? 1 : -1;

  if (boneA.locked && boneB.locked) {
    // Both locked: strictly preserve FK angles
    ikRelAngles[idxA] = boneA.fkAngleDeg;
    ikRelAngles[idxB] = boneB.fkAngleDeg;
  } else if (boneA.locked) {
    // boneA locked: aim boneB from elbow toward target
    const relA = boneA.fkAngleDeg;
    const wA = baseWorldDeg + relA;
    const elbowX = baseX + Math.cos(degToRad(wA)) * sL1;
    const elbowY = baseY + Math.sin(degToRad(wA)) * sL1;
    const edx = targetX - elbowX;
    const edy = targetY - elbowY;
    const rawW2 = Math.hypot(edx, edy) > 1e-9 ? radToDeg(Math.atan2(edy, edx)) : wA;
    const rawRelB = wrapAngleDeg(rawW2 - wA);
    const clampedB = clampNum(rawRelB, boneB.minAngleDeg, boneB.maxAngleDeg);
    ikRelAngles[idxA] = relA;
    ikRelAngles[idxB] = clampedB;
    clampedFlags[idxB] = Math.abs(clampedB - rawRelB) > 1e-9;
  } else if (boneB.locked) {
    // boneB locked: rotate rigid triangle (boneA + fixed elbow bend boneB) to aim at target
    const relB = boneB.fkAngleDeg;
    const radB = degToRad(relB);
    const localTipX = sL1 + Math.cos(radB) * sL2;
    const localTipY = Math.sin(radB) * sL2;
    const localAngle = Math.atan2(localTipY, localTipX);
    const targetDir = dist > 1e-9 ? Math.atan2(dy, dx) : degToRad(baseWorldDeg + boneA.fkAngleDeg);
    const rawW1 = targetDir - localAngle;
    const rawRelA = wrapAngleDeg(radToDeg(rawW1) - baseWorldDeg);
    const clampedA = clampNum(rawRelA, boneA.minAngleDeg, boneA.maxAngleDeg);
    ikRelAngles[idxA] = clampedA;
    ikRelAngles[idxB] = relB;
    clampedFlags[idxA] = Math.abs(clampedA - rawRelA) > 1e-9;
  } else {
    // Both unlocked: exact Law of Cosines
    const maxReach = sL1 + sL2;
    const minReach = Math.abs(sL1 - sL2);
    const targetDir = dist > 1e-9 ? Math.atan2(dy, dx) : degToRad(baseWorldDeg + boneA.fkAngleDeg);

    let rawRelA: number;
    let rawRelB: number;

    if (dist < 1e-9) {
      rawRelA =
        sL1 >= sL2
          ? wrapAngleDeg(radToDeg(targetDir) - baseWorldDeg)
          : wrapAngleDeg(radToDeg(targetDir + Math.PI) - baseWorldDeg);
      rawRelB = 180;
    } else if (dist >= maxReach - 1e-12) {
      rawRelA = wrapAngleDeg(radToDeg(targetDir) - baseWorldDeg);
      rawRelB = 0;
    } else if (dist <= minReach + 1e-12) {
      rawRelA =
        sL1 >= sL2
          ? wrapAngleDeg(radToDeg(targetDir) - baseWorldDeg)
          : wrapAngleDeg(radToDeg(targetDir + Math.PI) - baseWorldDeg);
      rawRelB = 180;
    } else {
      const cosAlpha = clampNum((sL1 * sL1 + dist * dist - sL2 * sL2) / (2 * sL1 * dist), -1, 1);
      const cosBeta = clampNum((sL1 * sL1 + sL2 * sL2 - dist * dist) / (2 * sL1 * sL2), -1, 1);
      const alpha = Math.acos(cosAlpha);
      const beta = Math.acos(cosBeta);
      const w1 = targetDir + sign * alpha;
      rawRelA = wrapAngleDeg(radToDeg(w1) - baseWorldDeg);
      rawRelB = wrapAngleDeg(radToDeg(-sign * (Math.PI - beta)));
    }

    const clampedA = clampNum(rawRelA, boneA.minAngleDeg, boneA.maxAngleDeg);
    const clampedB = clampNum(rawRelB, boneB.minAngleDeg, boneB.maxAngleDeg);
    ikRelAngles[idxA] = clampedA;
    ikRelAngles[idxB] = clampedB;
    clampedFlags[idxA] = Math.abs(clampedA - rawRelA) > 1e-9;
    clampedFlags[idxB] = Math.abs(clampedB - rawRelB) > 1e-9;
  }

  const wA = baseWorldDeg + ikRelAngles[idxA];
  const elbowX = baseX + Math.cos(degToRad(wA)) * sL1;
  const elbowY = baseY + Math.sin(degToRad(wA)) * sL1;
  const cross = normalizeZero((elbowX - baseX) * dy - (elbowY - baseY) * dx);

  return {
    ikRelAngles,
    effectiveLengths,
    stretchRatio,
    clampedFlags,
    iterationsUsed: 1,
    poleCrossProduct: cross,
  };
}

function solveFabrikMulti(
  bones: readonly IkBoneSpec[],
  rootX: number,
  rootY: number,
  targetX: number,
  targetY: number,
  allowStretch: boolean,
  maxStretchRatio: number,
  maxIterations: number,
): {
  ikRelAngles: number[];
  effectiveLengths: number[];
  stretchRatio: number;
  clampedFlags: boolean[];
  iterationsUsed: number;
  poleCrossProduct: number;
} {
  const n = bones.length;
  const allLocked = bones.every((b) => b.locked);
  const fkRel = bones.map((b) => b.fkAngleDeg);
  const baseLens = bones.map((b) => b.lengthPx);

  if (allLocked) {
    const pts = computeJointsFromRelativeAngles(rootX, rootY, baseLens, fkRel);
    const cross =
      n >= 2
        ? normalizeZero(
            (pts[1].x - pts[0].x) * (targetY - pts[0].y) -
              (pts[1].y - pts[0].y) * (targetX - pts[0].x),
          )
        : 0;
    return {
      ikRelAngles: fkRel,
      effectiveLengths: baseLens,
      stretchRatio: 1,
      clampedFlags: bones.map(() => false),
      iterationsUsed: 0,
      poleCrossProduct: cross,
    };
  }

  const totalLen = baseLens.reduce((acc, l) => acc + l, 0);
  const dxRoot = targetX - rootX;
  const dyRoot = targetY - rootY;
  const distToTarget = Math.hypot(dxRoot, dyRoot);

  let stretchRatio = 1;
  if (allowStretch && distToTarget > totalLen && totalLen > 0) {
    stretchRatio = clampNum(distToTarget / totalLen, 1, maxStretchRatio);
  }
  const segLens = baseLens.map((l) => l * stretchRatio);

  // Initialize from FK pose
  const pts: { x: number; y: number }[] = computeJointsFromRelativeAngles(
    rootX,
    rootY,
    segLens,
    fkRel,
  ).map((p) => ({ x: p.x, y: p.y }));

  const ikRelAngles = [...fkRel];
  const clampedFlags = bones.map(() => false);
  let iterationsUsed = 0;

  for (let iter = 1; iter <= maxIterations; iter += 1) {
    iterationsUsed = iter;

    // Backward pass (tip -> root)
    pts[n] = { x: targetX, y: targetY };
    for (let i = n - 1; i >= 0; i -= 1) {
      const vx = pts[i].x - pts[i + 1].x;
      const vy = pts[i].y - pts[i + 1].y;
      const d = Math.hypot(vx, vy);
      const len = segLens[i];
      if (d > 1e-9) {
        pts[i] = {
          x: pts[i + 1].x + (vx / d) * len,
          y: pts[i + 1].y + (vy / d) * len,
        };
      } else {
        const fallbackRad = degToRad(ikRelAngles[i] + 180);
        pts[i] = {
          x: pts[i + 1].x + Math.cos(fallbackRad) * len,
          y: pts[i + 1].y + Math.sin(fallbackRad) * len,
        };
      }
    }

    // Forward pass (root -> tip) with strict root pinning, locked preservation & angle clamping
    pts[0] = { x: rootX, y: rootY };
    let parentWorldDeg = 0;
    for (let i = 0; i < n; i += 1) {
      const bone = bones[i];
      const len = segLens[i];
      if (bone.locked) {
        const rel = bone.fkAngleDeg;
        ikRelAngles[i] = rel;
        clampedFlags[i] = false;
        const w = parentWorldDeg + rel;
        const rad = degToRad(w);
        pts[i + 1] = {
          x: pts[i].x + Math.cos(rad) * len,
          y: pts[i].y + Math.sin(rad) * len,
        };
        parentWorldDeg = w;
      } else {
        const vx = pts[i + 1].x - pts[i].x;
        const vy = pts[i + 1].y - pts[i].y;
        const d = Math.hypot(vx, vy);
        const rawWorldDeg =
          d > 1e-9 ? radToDeg(Math.atan2(vy, vx)) : parentWorldDeg + ikRelAngles[i];
        const rawRel = wrapAngleDeg(rawWorldDeg - parentWorldDeg);
        const clampedRel = clampNum(rawRel, bone.minAngleDeg, bone.maxAngleDeg);
        ikRelAngles[i] = clampedRel;
        clampedFlags[i] = Math.abs(clampedRel - rawRel) > 1e-9;
        const w = parentWorldDeg + clampedRel;
        const rad = degToRad(w);
        pts[i + 1] = {
          x: pts[i].x + Math.cos(rad) * len,
          y: pts[i].y + Math.sin(rad) * len,
        };
        parentWorldDeg = w;
      }
    }

    const err = Math.hypot(pts[n].x - targetX, pts[n].y - targetY);
    if (err <= IK_TOLERANCE_PX) {
      break;
    }
  }

  const cross =
    n >= 2
      ? normalizeZero(
          (pts[1].x - pts[0].x) * (targetY - pts[0].y) -
            (pts[1].y - pts[0].y) * (targetX - pts[0].x),
        )
      : 0;

  return {
    ikRelAngles,
    effectiveLengths: segLens,
    stretchRatio,
    clampedFlags,
    iterationsUsed,
    poleCrossProduct: cross,
  };
}

export function solveSkeletonIkRig(rawConfig: IkRigConfig): IkRigSolution {
  const cfg = makeConfig(rawConfig);
  const bones = cfg.bones.length >= IK_MIN_BONES ? cfg.bones : IK_SAMPLES[0].config.bones;
  const fkLengths = bones.map((b) => b.lengthPx);
  const fkRelAngles = bones.map((b) => b.fkAngleDeg);
  const totalChainLengthPx = normalizeZero(fkLengths.reduce((acc, l) => acc + l, 0));

  const easedFactor = evaluateIkEasing(cfg.easing, cfg.poseMorphPct);
  const effectiveTarget: IkPoint = {
    x: normalizeZero(cfg.targetX + (cfg.poseBTargetX - cfg.targetX) * easedFactor),
    y: normalizeZero(cfg.targetY + (cfg.poseBTargetY - cfg.targetY) * easedFactor),
  };

  const fkJoints = computeJointsFromRelativeAngles(cfg.rootX, cfg.rootY, fkLengths, fkRelAngles);

  const solved =
    cfg.solverMode === "two_bone_analytic"
      ? solveTwoBoneAnalytic(
          bones,
          cfg.rootX,
          cfg.rootY,
          effectiveTarget.x,
          effectiveTarget.y,
          cfg.poleDirection,
          cfg.allowStretch,
          cfg.maxStretchRatio,
        )
      : solveFabrikMulti(
          bones,
          cfg.rootX,
          cfg.rootY,
          effectiveTarget.x,
          effectiveTarget.y,
          cfg.allowStretch,
          cfg.maxStretchRatio,
          cfg.maxIterations,
        );

  const ikJoints = computeJointsFromRelativeAngles(
    cfg.rootX,
    cfg.rootY,
    solved.effectiveLengths,
    solved.ikRelAngles,
  );

  const blend = clampNum(cfg.fkIkBlendPct, 0, 100) / 100;
  const blendedRelAngles: number[] = [];
  const blendedLengths: number[] = [];
  for (let i = 0; i < bones.length; i += 1) {
    if (blend === 0) {
      blendedRelAngles.push(fkRelAngles[i]);
      blendedLengths.push(fkLengths[i]);
    } else if (blend === 1) {
      blendedRelAngles.push(solved.ikRelAngles[i]);
      blendedLengths.push(solved.effectiveLengths[i]);
    } else {
      const delta = shortestAngleDeltaDeg(fkRelAngles[i], solved.ikRelAngles[i]);
      blendedRelAngles.push(wrapAngleDeg(fkRelAngles[i] + delta * blend));
      blendedLengths.push(fkLengths[i] + (solved.effectiveLengths[i] - fkLengths[i]) * blend);
    }
  }

  const joints = computeJointsFromRelativeAngles(
    cfg.rootX,
    cfg.rootY,
    blendedLengths,
    blendedRelAngles,
  );

  let worldDeg = 0;
  const solvedBones: IkSolvedBone[] = [];
  let clampedJointCount = 0;
  for (let i = 0; i < bones.length; i += 1) {
    const b = bones[i];
    worldDeg = wrapAngleDeg(worldDeg + blendedRelAngles[i]);
    const isClamped = solved.clampedFlags[i] === true;
    if (isClamped) clampedJointCount += 1;
    solvedBones.push({
      id: b.id,
      label: b.label,
      startX: joints[i].x,
      startY: joints[i].y,
      endX: joints[i + 1].x,
      endY: joints[i + 1].y,
      restLengthPx: b.lengthPx,
      effectiveLengthPx: normalizeZero(blendedLengths[i]),
      fkRelativeAngleDeg: b.fkAngleDeg,
      ikRelativeAngleDeg: normalizeZero(solved.ikRelAngles[i]),
      relativeAngleDeg: normalizeZero(blendedRelAngles[i]),
      worldAngleDeg: normalizeZero(worldDeg),
      minAngleDeg: b.minAngleDeg,
      maxAngleDeg: b.maxAngleDeg,
      locked: b.locked,
      clamped: isClamped,
    });
  }

  const fkTip = fkJoints[fkJoints.length - 1];
  const ikTip = ikJoints[ikJoints.length - 1];
  const tip = joints[joints.length - 1];

  const effectiveStretchRatio =
    blend === 0
      ? 1
      : blend === 1
        ? normalizeZero(solved.stretchRatio)
        : normalizeZero(1 + (solved.stretchRatio - 1) * blend);

  const metrics: IkRigMetrics = {
    endEffectorErrorPx: normalizeZero(
      Math.hypot(tip.x - effectiveTarget.x, tip.y - effectiveTarget.y),
    ),
    totalChainLengthPx,
    effectiveStretchRatio,
    clampedJointCount,
    iterationsUsed: solved.iterationsUsed,
    fkIkTipDeltaPx: normalizeZero(Math.hypot(fkTip.x - ikTip.x, fkTip.y - ikTip.y)),
    easedMorphFactor: normalizeZero(easedFactor),
    targetDistancePx: normalizeZero(
      Math.hypot(effectiveTarget.x - cfg.rootX, effectiveTarget.y - cfg.rootY),
    ),
  };

  return {
    effectiveTarget,
    fkJoints,
    ikJoints,
    joints,
    bones: solvedBones,
    metrics,
    poleCrossProduct: solved.poleCrossProduct,
  };
}

// =============================================================================
// Strict UTF-8 Byte Measurement & Pre-Parse JSON Scanner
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
  readonly allowQuarantinedKey?: boolean;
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
 * - Enforces UTF-8 byte budget BEFORE any BOM handling (BOM 3B counts toward limit!)
 * - Rejects object-key short escapes (\b, \f, \n, \r, \t)
 * - Rejects 0x00..0x1F, 0x7F..0x9F, and 0xFEFF in raw text and decoded strings/keys
 * - Rejects raw and \uXXXX lone surrogates
 * - Rejects duplicate decoded keys, polluted keys 6, and __quarantined (unless internal storage)
 * - Rejects 1e309 / -1e309 overflows, trailing garbage, trailing commas, depth/node overflow
 */
export function scanAndParseStrictJson(raw: string, limits: JsonScanLimits): StrictJsonParseResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSONデータは文字列である必要があります。" };
  }
  if (raw.length === 0) {
    return { ok: false, error: "JSONデータが空です。" };
  }
  // Check UTF-8 byte size BEFORE any BOM stripping!
  const utf8Bytes = measureUtf8Bytes(raw);
  if (utf8Bytes > limits.maxUtf8Bytes) {
    return {
      ok: false,
      error: `JSONサイズが上限（${limits.maxUtf8Bytes.toLocaleString("en-US")} B）を超えています。`,
    };
  }
  // Reject raw leading or embedded BOM
  if (raw.charCodeAt(0) === 0xfeff) {
    return { ok: false, error: "JSON先頭のBOMまたは制御文字は許可されていません。" };
  }

  const allowQuarantinedKey = limits.allowQuarantinedKey === true;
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
        if (isKey) {
          if (isPollutedKey(decoded)) {
            return { ok: false, error: `禁止されたキー「${decoded}」が含まれています。` };
          }
          if (!allowQuarantinedKey && decoded === QUARANTINED_KEY) {
            return { ok: false, error: `予約キー「${decoded}」は取り込めません。` };
          }
        }
        return { ok: true, value: decoded };
      }
      if (ch <= 0x1f || (ch >= 0x7f && ch <= 0x9f) || ch === 0xfeff) {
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
          case 0x66:
          case 0x6e:
          case 0x72:
          case 0x74:
            if (isKey) {
              return { ok: false, error: "オブジェクトキー内の短縮エスケープは禁止されています。" };
            }
            if (esc === 0x62) out.push("\b");
            else if (esc === 0x66) out.push("\f");
            else if (esc === 0x6e) out.push("\n");
            else if (esc === 0x72) out.push("\r");
            else out.push("\t");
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
            if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
              return { ok: false, error: "文字列内に禁止された制御文字が含まれています。" };
            }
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
    return { ok: true, value: normalizeZero(num) };
  }

  function scanValue(depth: number): { ok: true; value: unknown } | { ok: false; error: string } {
    skipWs();
    if (pos >= len) return { ok: false, error: "JSON値が途中で終了しています。" };
    const ch = raw.charCodeAt(pos);

    if (ch === 0x7b) {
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
// Strict Bone & Config Validators
// =============================================================================

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const ALLOWED_BONE_KEYS = new Set([
  "id",
  "label",
  "lengthPx",
  "fkAngleDeg",
  "minAngleDeg",
  "maxAngleDeg",
  "locked",
]);

const ALLOWED_CONFIG_KEYS = new Set([
  "sampleId",
  "solverMode",
  "rootX",
  "rootY",
  "targetX",
  "targetY",
  "poseBTargetX",
  "poseBTargetY",
  "poseMorphPct",
  "easing",
  "poleDirection",
  "fkIkBlendPct",
  "allowStretch",
  "maxStretchRatio",
  "maxIterations",
  "showFkGhost",
  "showAngleLimits",
  "showReachCircle",
  "bones",
]);

const ALLOWED_PACK_KEYS = new Set(["format", "schemaVersion", "scopeLabel", "config"]);

function assertFiniteInRange(
  raw: unknown,
  min: number,
  max: number,
  label: string,
  integerOnly = false,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: `${label}は有限な数値である必要があります。` };
  }
  if (integerOnly && !Number.isInteger(raw)) {
    return { ok: false, error: `${label}は整数である必要があります。` };
  }
  if (raw < min || raw > max) {
    return { ok: false, error: `${label}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: normalizeZero(raw) };
}

export function validateBoneStrict(
  raw: unknown,
  index: number,
):
  | { readonly ok: true; readonly bone: IkBoneSpec }
  | { readonly ok: false; readonly error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: `ボーン #${index + 1} がオブジェクトではありません。` };
  }
  for (const key of Object.keys(raw)) {
    if (isPollutedKey(key) || !ALLOWED_BONE_KEYS.has(key)) {
      return {
        ok: false,
        error: `ボーン #${index + 1} に未知または禁止キー「${key}」があります。`,
      };
    }
  }
  const id = validateSafeId(raw.id);
  if (!id) {
    return { ok: false, error: `ボーン #${index + 1} のIDが不正です。` };
  }
  const labelRes = validateBoneLabel(raw.label);
  if (!labelRes.ok) return labelRes;
  const lenRes = assertFiniteInRange(
    raw.lengthPx,
    IK_BONE_LENGTH_MIN,
    IK_BONE_LENGTH_MAX,
    `ボーン「${labelRes.value}」の長さ`,
  );
  if (!lenRes.ok) return lenRes;
  const fkRes = assertFiniteInRange(
    raw.fkAngleDeg,
    IK_ANGLE_MIN,
    IK_ANGLE_MAX,
    `ボーン「${labelRes.value}」のFK角度`,
  );
  if (!fkRes.ok) return fkRes;
  const minRes = assertFiniteInRange(
    raw.minAngleDeg,
    IK_ANGLE_MIN,
    IK_ANGLE_MAX,
    `ボーン「${labelRes.value}」の最小角度`,
  );
  if (!minRes.ok) return minRes;
  const maxRes = assertFiniteInRange(
    raw.maxAngleDeg,
    IK_ANGLE_MIN,
    IK_ANGLE_MAX,
    `ボーン「${labelRes.value}」の最大角度`,
  );
  if (!maxRes.ok) return maxRes;
  if (minRes.value > maxRes.value) {
    return {
      ok: false,
      error: `ボーン「${labelRes.value}」の最小角度が最大角度を超えています。`,
    };
  }
  if (typeof raw.locked !== "boolean") {
    return { ok: false, error: `ボーン「${labelRes.value}」のロック指定が不正です。` };
  }

  return {
    ok: true,
    bone: {
      id,
      label: labelRes.value,
      lengthPx: normalizeRound(lenRes.value, 2),
      fkAngleDeg: normalizeRound(fkRes.value, 2),
      minAngleDeg: normalizeRound(minRes.value, 2),
      maxAngleDeg: normalizeRound(maxRes.value, 2),
      locked: raw.locked,
    },
  };
}

export function validateIkConfigStrict(
  raw: unknown,
):
  | { readonly ok: true; readonly config: IkRigConfig }
  | { readonly ok: false; readonly error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "IKリグ設定がオブジェクトではありません。" };
  }
  for (const key of Object.keys(raw)) {
    if (isPollutedKey(key) || !ALLOWED_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `設定内に未知または禁止キー「${key}」があります。` };
    }
  }

  const sampleId =
    raw.sampleId === null ? null : isValidSampleId(raw.sampleId) ? raw.sampleId : undefined;
  if (sampleId === undefined) {
    return { ok: false, error: "見本IDが不正です。" };
  }
  if (!isValidSolverMode(raw.solverMode)) {
    return { ok: false, error: "IKソルバ方式が不正です。" };
  }
  if (!isValidEasingId(raw.easing)) {
    return { ok: false, error: "イージング方式が不正です。" };
  }
  if (!isValidPoleDirection(raw.poleDirection)) {
    return { ok: false, error: "ポール曲げ方向が不正です。" };
  }

  const rootX = assertFiniteInRange(raw.rootX, IK_COORD_MIN, IK_COORD_MAX, "根元X");
  if (!rootX.ok) return rootX;
  const rootY = assertFiniteInRange(raw.rootY, IK_COORD_MIN, IK_COORD_MAX, "根元Y");
  if (!rootY.ok) return rootY;
  const targetX = assertFiniteInRange(raw.targetX, IK_COORD_MIN, IK_COORD_MAX, "目標X");
  if (!targetX.ok) return targetX;
  const targetY = assertFiniteInRange(raw.targetY, IK_COORD_MIN, IK_COORD_MAX, "目標Y");
  if (!targetY.ok) return targetY;
  const poseBTargetX = assertFiniteInRange(
    raw.poseBTargetX,
    IK_COORD_MIN,
    IK_COORD_MAX,
    "ポーズBX",
  );
  if (!poseBTargetX.ok) return poseBTargetX;
  const poseBTargetY = assertFiniteInRange(
    raw.poseBTargetY,
    IK_COORD_MIN,
    IK_COORD_MAX,
    "ポーズBY",
  );
  if (!poseBTargetY.ok) return poseBTargetY;
  const poseMorphPct = assertFiniteInRange(
    raw.poseMorphPct,
    IK_PCT_MIN,
    IK_PCT_MAX,
    "ポーズ進行度",
  );
  if (!poseMorphPct.ok) return poseMorphPct;
  const fkIkBlendPct = assertFiniteInRange(
    raw.fkIkBlendPct,
    IK_PCT_MIN,
    IK_PCT_MAX,
    "FK/IKブレンド",
  );
  if (!fkIkBlendPct.ok) return fkIkBlendPct;
  const maxStretchRatio = assertFiniteInRange(
    raw.maxStretchRatio,
    IK_STRETCH_MIN,
    IK_STRETCH_MAX,
    "最大ストレッチ倍率",
  );
  if (!maxStretchRatio.ok) return maxStretchRatio;
  const maxIterations = assertFiniteInRange(
    raw.maxIterations,
    IK_ITERATIONS_MIN,
    IK_ITERATIONS_MAX,
    "最大反復回数",
    true,
  );
  if (!maxIterations.ok) return maxIterations;

  if (
    typeof raw.allowStretch !== "boolean" ||
    typeof raw.showFkGhost !== "boolean" ||
    typeof raw.showAngleLimits !== "boolean" ||
    typeof raw.showReachCircle !== "boolean"
  ) {
    return { ok: false, error: "表示・伸縮オプションの真偽値が不正です。" };
  }

  if (!Array.isArray(raw.bones)) {
    return { ok: false, error: "ボーン配列が不正です。" };
  }
  if (raw.bones.length < IK_MIN_BONES || raw.bones.length > IK_MAX_BONES) {
    return {
      ok: false,
      error: `ボーン数は ${IK_MIN_BONES}〜${IK_MAX_BONES} 本の範囲で指定してください。`,
    };
  }

  const seenIds = new Set<string>();
  const bones: IkBoneSpec[] = [];
  for (let i = 0; i < raw.bones.length; i += 1) {
    const bRes = validateBoneStrict(raw.bones[i], i);
    if (!bRes.ok) return bRes;
    if (seenIds.has(bRes.bone.id)) {
      return { ok: false, error: `ボーンID「${bRes.bone.id}」が重複しています。` };
    }
    seenIds.add(bRes.bone.id);
    bones.push(bRes.bone);
  }

  return {
    ok: true,
    config: {
      sampleId,
      solverMode: raw.solverMode,
      rootX: normalizeRound(rootX.value, 2),
      rootY: normalizeRound(rootY.value, 2),
      targetX: normalizeRound(targetX.value, 2),
      targetY: normalizeRound(targetY.value, 2),
      poseBTargetX: normalizeRound(poseBTargetX.value, 2),
      poseBTargetY: normalizeRound(poseBTargetY.value, 2),
      poseMorphPct: normalizeRound(poseMorphPct.value, 1),
      easing: raw.easing,
      poleDirection: raw.poleDirection,
      fkIkBlendPct: normalizeRound(fkIkBlendPct.value, 1),
      allowStretch: raw.allowStretch,
      maxStretchRatio: normalizeRound(maxStretchRatio.value, 2),
      maxIterations: maxIterations.value,
      showFkGhost: raw.showFkGhost,
      showAngleLimits: raw.showAngleLimits,
      showReachCircle: raw.showReachCircle,
      bones,
    },
  };
}

export function importIkRigPackJson(
  rawJson: string,
):
  | { readonly ok: true; readonly config: IkRigConfig }
  | { readonly ok: false; readonly error: string } {
  const parsed = scanAndParseStrictJson(rawJson, {
    maxUtf8Bytes: IK_SINGLE_MAX_UTF8_BYTES,
    maxNodes: IK_SINGLE_MAX_NODES,
    maxDepth: IK_MAX_DEPTH,
    allowQuarantinedKey: false,
  });
  if (!parsed.ok) return parsed;
  if (!isPlainRecord(parsed.value)) {
    return { ok: false, error: "パックJSONのルートはオブジェクトである必要があります。" };
  }
  const root = parsed.value;
  for (const key of Object.keys(root)) {
    if (isPollutedKey(key) || !ALLOWED_PACK_KEYS.has(key)) {
      return { ok: false, error: `パックJSONに未知または禁止キー「${key}」があります。` };
    }
  }
  if (root.format !== IK_RIG_FORMAT) {
    return { ok: false, error: "IKリグパック形式が一致しません。" };
  }
  if (root.schemaVersion !== IK_RIG_SCHEMA_VERSION) {
    return { ok: false, error: "非対応のスキーマバージョンです。" };
  }
  if (
    root.scopeLabel !== undefined &&
    (typeof root.scopeLabel !== "string" || hasControlOrLoneSurrogate(root.scopeLabel))
  ) {
    return { ok: false, error: "スコープ名が不正です。" };
  }
  return validateIkConfigStrict(root.config);
}

// =============================================================================
// Bone Editing Helpers
// =============================================================================

export function createNextBoneId(existing: readonly IkBoneSpec[]): string {
  const ids = new Set(existing.map((b) => b.id));
  for (let i = 1; i <= 999; i += 1) {
    const candidate = `bone_${i}`;
    if (!ids.has(candidate)) return candidate;
  }
  return `bone_${existing.length + 1}`;
}

export function addIkBone(
  config: IkRigConfig,
):
  | { readonly ok: true; readonly config: IkRigConfig; readonly addedId: string }
  | { readonly ok: false; readonly error: string } {
  if (config.bones.length >= IK_MAX_BONES) {
    return { ok: false, error: `ボーンは最大 ${IK_MAX_BONES} 本まで追加できます。` };
  }
  const id = createNextBoneId(config.bones);
  const newBone = makeBone({
    id,
    label: `ボーン${config.bones.length + 1}`,
    lengthPx: 44,
    fkAngleDeg: 0,
    minAngleDeg: -120,
    maxAngleDeg: 120,
    locked: false,
  });
  return {
    ok: true,
    addedId: id,
    config: {
      ...cloneIkRigConfig(config),
      sampleId: null,
      bones: [...config.bones.map(cloneIkBone), newBone],
    },
  };
}

export function removeIkBone(
  config: IkRigConfig,
  boneId: string,
):
  | { readonly ok: true; readonly config: IkRigConfig }
  | { readonly ok: false; readonly error: string } {
  if (config.bones.length <= IK_MIN_BONES) {
    return { ok: false, error: `ボーンは最低 ${IK_MIN_BONES} 本必要です。` };
  }
  const nextBones = config.bones.filter((b) => b.id !== boneId).map(cloneIkBone);
  if (nextBones.length === config.bones.length) {
    return { ok: false, error: "指定されたボーンが見つかりません。" };
  }
  return {
    ok: true,
    config: {
      ...cloneIkRigConfig(config),
      sampleId: null,
      bones: nextBones,
    },
  };
}

export function updateIkBone(
  config: IkRigConfig,
  boneId: string,
  patch: Partial<IkBoneSpec>,
):
  | { readonly ok: true; readonly config: IkRigConfig }
  | { readonly ok: false; readonly error: string } {
  const idx = config.bones.findIndex((b) => b.id === boneId);
  if (idx < 0) {
    return { ok: false, error: "指定されたボーンが見つかりません。" };
  }
  const current = config.bones[idx];
  let nextLabel = current.label;
  if (patch.label !== undefined) {
    const lRes = validateBoneLabel(patch.label);
    if (!lRes.ok) return lRes;
    nextLabel = lRes.value;
  }
  const nextLen =
    patch.lengthPx !== undefined
      ? normalizeRound(
          normalizeFinite(patch.lengthPx, current.lengthPx, IK_BONE_LENGTH_MIN, IK_BONE_LENGTH_MAX),
          2,
        )
      : current.lengthPx;
  const nextFk =
    patch.fkAngleDeg !== undefined
      ? normalizeRound(
          normalizeFinite(patch.fkAngleDeg, current.fkAngleDeg, IK_ANGLE_MIN, IK_ANGLE_MAX),
          2,
        )
      : current.fkAngleDeg;
  const nextMin =
    patch.minAngleDeg !== undefined
      ? normalizeRound(
          normalizeFinite(patch.minAngleDeg, current.minAngleDeg, IK_ANGLE_MIN, IK_ANGLE_MAX),
          2,
        )
      : current.minAngleDeg;
  const nextMax =
    patch.maxAngleDeg !== undefined
      ? normalizeRound(
          normalizeFinite(patch.maxAngleDeg, current.maxAngleDeg, IK_ANGLE_MIN, IK_ANGLE_MAX),
          2,
        )
      : current.maxAngleDeg;
  if (nextMin > nextMax) {
    return { ok: false, error: "最小角度は最大角度以下にしてください。" };
  }
  const nextLocked = patch.locked !== undefined ? Boolean(patch.locked) : current.locked;

  const updated: IkBoneSpec = {
    id: current.id,
    label: nextLabel,
    lengthPx: nextLen,
    fkAngleDeg: nextFk,
    minAngleDeg: nextMin,
    maxAngleDeg: nextMax,
    locked: nextLocked,
  };
  const nextBones = config.bones.map((b, i) => (i === idx ? updated : cloneIkBone(b)));
  return {
    ok: true,
    config: {
      ...cloneIkRigConfig(config),
      sampleId: null,
      bones: nextBones,
    },
  };
}

// =============================================================================
// Hardened 4-Format Exporters (JSON / CSV / Markdown / SVG)
// =============================================================================

const LOCAL_PATH_SINGLE_PASS_RE =
  /(https?:\/\/[^\s"'<>|)\]]+)|file:\/\/(?:localhost)?\/[^\s"'<>|)\]]*|\/(?:Users|home)\/[^\s"'<>|)\]]+|[A-Za-z]:[\\/][^\s"'<>|)\]]*/gi;

const PURE_NEGATIVE_NUM_RE = /^-(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function stripLocalPaths(input: string): string {
  return input.replace(LOCAL_PATH_SINGLE_PASS_RE, (_match, httpUrl?: string) => {
    if (httpUrl) return httpUrl;
    return "[パス非表示]";
  });
}

function isCsvInvisibleOrControlCode(code: number): boolean {
  return (
    code <= 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x00a0 ||
    code === 0x00ad ||
    code === 0x3000 ||
    (code >= 0x200b && code <= 0x200f) ||
    code === 0x2060 ||
    code === 0xfeff
  );
}

function stripLeadingInvisiblesPreservingTabCr(text: string): string {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    // NEVER skip formula-triggering tab (\t = 0x09) or carriage return (\r = 0x0d)!
    if (code === 0x09 || code === 0x0d) {
      break;
    }
    if (isCsvInvisibleOrControlCode(code) || /\s/.test(text[idx] ?? "")) {
      idx += 1;
    } else {
      break;
    }
  }
  return text.slice(idx);
}

function escapeCsvCell(raw: string | number): string {
  const strRaw =
    typeof raw === "number" ? (Number.isFinite(raw) ? String(normalizeZero(raw)) : "") : raw;
  const cleaned = stripLocalPaths(strRaw.replaceAll("\uFEFF", ""));
  let safe = cleaned;
  if (!PURE_NEGATIVE_NUM_RE.test(safe) && safe.length > 0) {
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
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

function isMdInvisibleCode(code: number): boolean {
  return (
    code <= 0x0020 ||
    (code >= 0x007f && code <= 0x00a0) ||
    code === 0x00ad ||
    code === 0x034f ||
    code === 0x1680 ||
    code === 0x180e ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202f) ||
    code === 0x205f ||
    (code >= 0x2060 && code <= 0x2064) ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function stripMdInvisibles(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    if (!isMdInvisibleCode(input.charCodeAt(i))) {
      out += input[i];
    }
  }
  return out;
}

const MD_ENTITY_RE = /&(tab|newline|nbsp|colon);|&#x([0-9a-f]+);?|&#([0-9]+);?/gi;
const DANGEROUS_SCHEME_NON_G_RE = /(?:javascript|vbscript|data|file):/i;
const MD_NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
  colon: ":",
});

function decodeAndStripForSchemeCheck(input: string): {
  readonly ok: boolean;
  readonly collapsed: string;
} {
  let current = input;
  let converged = false;
  for (let pass = 0; pass < 8; pass += 1) {
    const decoded = current.replace(
      MD_ENTITY_RE,
      (full, named?: string, hexStr?: string, decStr?: string) => {
        if (named) return MD_NAMED_ENTITIES[named.toLowerCase()] ?? "";
        if (hexStr) {
          const code = Number.parseInt(hexStr, 16);
          return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : "";
        }
        if (decStr) {
          const code = Number.parseInt(decStr, 10);
          return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : "";
        }
        return full;
      },
    );
    const stripped = stripMdInvisibles(decoded);
    if (DANGEROUS_SCHEME_NON_G_RE.test(stripped)) {
      return { ok: false, collapsed: stripped };
    }
    if (stripped === current) {
      converged = true;
      current = stripped;
      break;
    }
    current = stripped;
  }
  if (!converged) {
    // Fail-closed when entity/invisible nesting exceeds 8 iterations
    return { ok: false, collapsed: current };
  }
  return { ok: true, collapsed: current };
}

function escapeMarkdownText(raw: string): string {
  // 1) Strip local paths BEFORE entity decode / scheme check
  const pathClean = stripLocalPaths(raw.replaceAll("\uFEFF", ""));
  // 2) Iterative entity decode + invisible stripping (max 8 passes, fail-closed)
  const check = decodeAndStripForSchemeCheck(pathClean);
  if (!check.ok) {
    return "[危険スキーム遮断]";
  }
  // 3) Neutralize newlines
  const flat = pathClean.replace(/\r?\n/g, " ");
  // 4) Single-pass escape preserving internal markers without double-escaping
  return flat.replace(
    /(\[パス非表示\]|\[危険スキーム遮断\])|([\\|<>[\]()`*_])/g,
    (_m, marker?: string, ch?: string) => (marker ? marker : `\\${ch ?? ""}`),
  );
}

function formatMetricOrDash(value: number, suffix = "", digits = 2): string {
  if (!Number.isFinite(value)) return "—";
  return `${normalizeZero(value).toFixed(digits)}${suffix}`;
}

function stripXmlControls(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0xfeff
    ) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += raw.slice(i, i + 2);
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += raw[i];
  }
  return out;
}

function escapeXml(raw: string): string {
  return stripXmlControls(stripLocalPaths(raw))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function solverLabel(mode: IkSolverMode): string {
  return IK_SOLVER_OPTIONS.find((o) => o.id === mode)?.label ?? mode;
}

function poleLabel(dir: IkPoleDirection): string {
  return IK_POLE_OPTIONS.find((o) => o.id === dir)?.label ?? dir;
}

function easingLabel(easing: IkEasingId): string {
  return IK_EASING_OPTIONS.find((o) => o.id === easing)?.label ?? easing;
}

export function exportIkRigJson(config: IkRigConfig, scopeLabel: string): string {
  const safeScope = stripLocalPaths(scopeLabel.replaceAll("\uFEFF", ""));
  return JSON.stringify(
    {
      format: IK_RIG_FORMAT,
      schemaVersion: IK_RIG_SCHEMA_VERSION,
      scopeLabel: safeScope,
      config: cloneIkRigConfig(config),
    },
    null,
    2,
  );
}

export function exportIkRigCsv(config: IkRigConfig, scopeLabel: string): string {
  const sol = solveSkeletonIkRig(config);
  const header = [
    "scope",
    "solver",
    "pole",
    "fk_ik_blend_pct",
    "pose_morph_pct",
    "stretch_ratio",
    "end_effector_error_px",
    "clamped_joints",
    "iterations_used",
    "bone_id",
    "bone_label",
    "length_px",
    "effective_length_px",
    "fk_angle_deg",
    "ik_angle_deg",
    "relative_angle_deg",
    "min_angle_deg",
    "max_angle_deg",
    "locked",
    "clamped",
  ].join(",");

  const rows = sol.bones.map((b) =>
    [
      escapeCsvCell(scopeLabel),
      escapeCsvCell(solverLabel(config.solverMode)),
      escapeCsvCell(config.poleDirection),
      escapeCsvCell(config.fkIkBlendPct),
      escapeCsvCell(config.poseMorphPct),
      escapeCsvCell(normalizeRound(sol.metrics.effectiveStretchRatio, 4)),
      escapeCsvCell(normalizeRound(sol.metrics.endEffectorErrorPx, 4)),
      escapeCsvCell(sol.metrics.clampedJointCount),
      escapeCsvCell(sol.metrics.iterationsUsed),
      escapeCsvCell(b.id),
      escapeCsvCell(b.label),
      escapeCsvCell(b.restLengthPx),
      escapeCsvCell(normalizeRound(b.effectiveLengthPx, 2)),
      escapeCsvCell(b.fkRelativeAngleDeg),
      escapeCsvCell(normalizeRound(b.ikRelativeAngleDeg, 2)),
      escapeCsvCell(normalizeRound(b.relativeAngleDeg, 2)),
      escapeCsvCell(b.minAngleDeg),
      escapeCsvCell(b.maxAngleDeg),
      escapeCsvCell(b.locked ? "true" : "false"),
      escapeCsvCell(b.clamped ? "true" : "false"),
    ].join(","),
  );

  // Exactly one leading BOM
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function exportIkRigMarkdown(config: IkRigConfig, scopeLabel: string): string {
  const sol = solveSkeletonIkRig(config);
  const lines: string[] = [
    `# 2DスケルトンIKリギング仕様書 (${escapeMarkdownText(scopeLabel)})`,
    "",
    `- ソルバ: ${escapeMarkdownText(solverLabel(config.solverMode))}`,
    `- ポール曲げ方向: ${escapeMarkdownText(poleLabel(config.poleDirection))}`,
    `- FK/IKブレンド: ${formatMetricOrDash(config.fkIkBlendPct, "%", 1)}`,
    `- ポーズ進行度: ${formatMetricOrDash(config.poseMorphPct, "%", 1)} (${escapeMarkdownText(easingLabel(config.easing))})`,
    `- 先端到達誤差: ${formatMetricOrDash(sol.metrics.endEffectorErrorPx, " px", 4)}`,
    `- 総チェーン長: ${formatMetricOrDash(sol.metrics.totalChainLengthPx, " px", 2)}`,
    `- 実効ストレッチ倍率: ${formatMetricOrDash(sol.metrics.effectiveStretchRatio, "x", 3)}`,
    `- 角度制限ヒット数: ${Number.isFinite(sol.metrics.clampedJointCount) ? sol.metrics.clampedJointCount : "—"}`,
    `- 反復収束回数: ${Number.isFinite(sol.metrics.iterationsUsed) ? sol.metrics.iterationsUsed : "—"}`,
    `- FK/IK先端乖離: ${formatMetricOrDash(sol.metrics.fkIkTipDeltaPx, " px", 2)}`,
    "",
    "| ボーン | 長さ | FK角度 | IK角度 | 結果角度 | 最小〜最大 | ロック | 制限ヒット |",
    "| --- | ---: | ---: | ---: | ---: | --- | :---: | :---: |",
  ];

  for (const b of sol.bones) {
    lines.push(
      `| ${escapeMarkdownText(b.label)} | ${formatMetricOrDash(b.effectiveLengthPx, " px", 1)} | ${formatMetricOrDash(b.fkRelativeAngleDeg, "°", 1)} | ${formatMetricOrDash(b.ikRelativeAngleDeg, "°", 1)} | ${formatMetricOrDash(b.relativeAngleDeg, "°", 1)} | ${formatMetricOrDash(b.minAngleDeg, "°", 1)}〜${formatMetricOrDash(b.maxAngleDeg, "°", 1)} | ${b.locked ? "はい" : "いいえ"} | ${b.clamped ? "ヒット" : "—"} |`,
    );
  }
  return lines.join("\n");
}

function buildArcSectorPath(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number,
): string {
  const sweep = Math.max(0, Math.min(359.5, endDeg - startDeg));
  if (sweep <= 0.1) return "";
  const sRad = degToRad(startDeg);
  const eRad = degToRad(startDeg + sweep);
  const x1 = cx + Math.cos(sRad) * radius;
  const y1 = cy + Math.sin(sRad) * radius;
  const x2 = cx + Math.cos(eRad) * radius;
  const y2 = cy + Math.sin(eRad) * radius;
  const large = sweep > 180 ? 1 : 0;
  return `M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${radius.toFixed(1)} ${radius.toFixed(1)} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z`;
}

function buildBoneDiamondPoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  halfWidth = 7,
): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return "";
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const shoulder = Math.min(len * 0.25, 14);
  const sx = x1 + ux * shoulder;
  const sy = y1 + uy * shoulder;
  const hw = Math.min(halfWidth, len * 0.22);
  return `${x1.toFixed(1)},${y1.toFixed(1)} ${(sx + nx * hw).toFixed(1)},${(sy + ny * hw).toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)} ${(sx - nx * hw).toFixed(1)},${(sy - ny * hw).toFixed(1)}`;
}

export function buildIkAngleLimitArcs(
  config: IkRigConfig,
  sol: IkRigSolution,
): readonly { readonly id: string; readonly d: string; readonly clamped: boolean }[] {
  const arcs: { id: string; d: string; clamped: boolean }[] = [];
  let parentWorldDeg = 0;
  for (let i = 0; i < sol.bones.length; i += 1) {
    const b = sol.bones[i];
    const d = buildArcSectorPath(
      b.startX,
      b.startY,
      20,
      parentWorldDeg + b.minAngleDeg,
      parentWorldDeg + b.maxAngleDeg,
    );
    if (d) arcs.push({ id: b.id, d, clamped: b.clamped });
    parentWorldDeg += b.relativeAngleDeg;
  }
  if (!config.showAngleLimits) return [];
  return arcs;
}

export function buildIkBonePolygons(sol: IkRigSolution): readonly {
  readonly id: string;
  readonly points: string;
  readonly locked: boolean;
  readonly clamped: boolean;
}[] {
  return sol.bones.map((b) => ({
    id: b.id,
    points: buildBoneDiamondPoints(b.startX, b.startY, b.endX, b.endY),
    locked: b.locked,
    clamped: b.clamped,
  }));
}

export function exportIkRigSvg(config: IkRigConfig, scopeLabel: string): string {
  const sol = solveSkeletonIkRig(config);
  const w = IK_SVG_WIDTH;
  const h = IK_SVG_HEIGHT;
  const safeTitle = escapeXml(`2DスケルトンIKリギング (${scopeLabel})`);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${safeTitle}">`,
    `<title>${safeTitle}</title>`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="#141518" rx="4"/>`,
    `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" fill="none" stroke="#343841" rx="4"/>`,
  ];

  // Subtle grid
  for (let x = 40; x < w; x += 40) {
    parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#24272d" stroke-width="1"/>`);
  }
  for (let y = 40; y < h; y += 40) {
    parts.push(`<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#24272d" stroke-width="1"/>`);
  }

  // Reach circle
  if (config.showReachCircle) {
    parts.push(
      `<circle cx="${config.rootX.toFixed(1)}" cy="${config.rootY.toFixed(1)}" r="${sol.metrics.totalChainLengthPx.toFixed(1)}" fill="none" stroke="#4b8df8" stroke-dasharray="4 4" stroke-width="1"/>`,
    );
  }

  // Pose B target preview
  parts.push(
    `<line x1="${config.targetX.toFixed(1)}" y1="${config.targetY.toFixed(1)}" x2="${config.poseBTargetX.toFixed(1)}" y2="${config.poseBTargetY.toFixed(1)}" stroke="#939aa9" stroke-dasharray="3 3" stroke-width="1"/>`,
  );

  // Angle limit sector arcs
  for (const arc of buildIkAngleLimitArcs(config, sol)) {
    const stroke = arc.clamped ? "#e05a5a" : "#d9a441";
    const fill = arc.clamped ? "#3d1e22" : "#2e2618";
    parts.push(`<path d="${arc.d}" fill="${fill}" stroke="${stroke}" stroke-width="1"/>`);
  }

  // FK ghost dashed chain
  if (config.showFkGhost && sol.fkJoints.length >= 2) {
    const fkPts = sol.fkJoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    parts.push(
      `<polyline points="${fkPts}" fill="none" stroke="#939aa9" stroke-dasharray="5 3" stroke-width="2"/>`,
    );
  }

  // Bone diamond polygons
  for (const poly of buildIkBonePolygons(sol)) {
    if (!poly.points) continue;
    const fill = poly.clamped ? "#4a2024" : poly.locked ? "#2b303a" : "#1e3a5f";
    const stroke = poly.clamped ? "#e05a5a" : poly.locked ? "#d9a441" : "#6ba5ff";
    parts.push(
      `<polygon points="${poly.points}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`,
    );
  }

  // Joints
  for (let i = 0; i < sol.joints.length; i += 1) {
    const pt = sol.joints[i];
    const fill = i === 0 ? "#3fb97a" : i === sol.joints.length - 1 ? "#6ba5ff" : "#e6e8ec";
    parts.push(
      `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${i === 0 ? 4.5 : 3.5}" fill="${fill}" stroke="#141518" stroke-width="1"/>`,
    );
  }

  // Effective target crosshair
  const tx = sol.effectiveTarget.x;
  const ty = sol.effectiveTarget.y;
  parts.push(
    `<circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="7" fill="none" stroke="#e05a5a" stroke-width="1.5"/>`,
    `<line x1="${(tx - 10).toFixed(1)}" y1="${ty.toFixed(1)}" x2="${(tx + 10).toFixed(1)}" y2="${ty.toFixed(1)}" stroke="#e05a5a" stroke-width="1.2"/>`,
    `<line x1="${tx.toFixed(1)}" y1="${(ty - 10).toFixed(1)}" x2="${tx.toFixed(1)}" y2="${(ty + 10).toFixed(1)}" stroke="#e05a5a" stroke-width="1.2"/>`,
  );

  const label = escapeXml(
    `${solverLabel(config.solverMode)} / 誤差 ${formatMetricOrDash(sol.metrics.endEffectorErrorPx, "px", 2)} / 伸縮 ${formatMetricOrDash(sol.metrics.effectiveStretchRatio, "x", 2)}`,
  );
  parts.push(
    `<text x="10" y="${h - 10}" fill="#b0b6c2" font-family="sans-serif" font-size="10">${label}</text>`,
    `</svg>`,
  );
  return parts.join("\n");
}
