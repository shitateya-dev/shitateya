import type { FrameInterpolationMode } from "./speedRampCurve";

export const OPTICAL_FLOW_FPS_PRESETS = [23.976, 24, 25, 29.97, 30, 60] as const;
export type OpticalFlowFps = (typeof OPTICAL_FLOW_FPS_PRESETS)[number];

export type OpticalFlowInterpolationMode =
  "nearest_hold" | "frame_blend" | "optical_flow_standard" | "optical_flow_enhanced";

export type OpticalFlowPresetId =
  | "cinema-24-to-60"
  | "action-4x-super-slow"
  | "anime-24fps-inbetween"
  | "documentary-natural"
  | "hardcut-safe-montage";

export const OPTICAL_FLOW_MODES: readonly {
  readonly id: OpticalFlowInterpolationMode;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}[] = [
  {
    id: "nearest_hold",
    label: "コマ保持",
    shortLabel: "保持",
    description: "最近傍フレームをそのまま維持（残像なし・カクつき注意）",
  },
  {
    id: "frame_blend",
    label: "フレームブレンド",
    shortLabel: "ブレンド",
    description: "前後フレームを加重重ね合わせ（軽量・二重残像あり）",
  },
  {
    id: "optical_flow_standard",
    label: "オプティカルフロー標準",
    shortLabel: "OF標準",
    description: "双方向動き補償で残像を抑えた滑らかな補間",
  },
  {
    id: "optical_flow_enhanced",
    label: "オプティカルフロー高精度",
    shortLabel: "OF高精度",
    description: "多段ピラミッド＋エッジ保護平滑化による最高品質補間",
  },
] as const;

export const MIN_SPEED_FACTOR = 0.1;
export const MAX_SPEED_FACTOR = 8.0;
export const MIN_INPUT_FRAMES = 1;
export const MAX_INPUT_FRAMES = 10_000;
export const MAX_RETIME_OUTPUT_FRAMES = 1_000_000;
export const SNAP_EPS = 1e-12;

export const MIN_PYRAMID_LEVELS = 0;
export const MAX_PYRAMID_LEVELS = 8;
export const MIN_SMOOTHING_ITERATIONS = 0;
export const MAX_SMOOTHING_ITERATIONS = 5;
export const MIN_OCCLUSION_THRESHOLD_PX = 0.1;
export const MAX_OCCLUSION_THRESHOLD_PX = 64.0;
export const DEFAULT_OCCLUSION_THRESHOLD_PX = 1.5;
export const MIN_SCENE_CUT_THRESHOLD = 0.05;
export const MAX_SCENE_CUT_THRESHOLD = 2.0;
export const DEFAULT_SCENE_CUT_THRESHOLD = 0.42;
export const MIN_SHUTTER_ANGLE_DEG = 0;
export const MAX_SHUTTER_ANGLE_DEG = 360;
export const DEFAULT_SHUTTER_ANGLE_DEG = 180;
export const MAX_NOTE_LENGTH = 160;

export const CADENCE_STRIP_MAX_SEGMENTS = 120;
export const CADENCE_TABLE_PREVIEW_MAX_ROWS = 64;
export const CSV_UTF8_BOM = "\uFEFF" as const;

export const OPTICAL_FLOW_PACK_SCHEMA = "shitateya.opticalFlowRetimePack.v1" as const;
export const OPTICAL_FLOW_PACK_VERSION = 1 as const;

export const MAX_PACK_JSON_BYTES = 1_048_576;
export const MAX_PACK_JSON_NODES = 10_000;
export const MAX_STORAGE_JSON_BYTES = 4 * 1024 * 1024;
export const MAX_STORAGE_JSON_NODES = 100_000;
export const MAX_JSON_DEPTH = 16;

const VALID_MODES: ReadonlySet<string> = new Set(OPTICAL_FLOW_MODES.map((m) => m.id));
const VALID_FPS: ReadonlySet<number> = new Set(OPTICAL_FLOW_FPS_PRESETS);
const DANGEROUS_JSON_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const QUARANTINE_MARKER_KEY = "__quarantined";

export interface OpticalFlowRetimeSettings {
  readonly mode: OpticalFlowInterpolationMode;
  readonly inputFps: OpticalFlowFps;
  readonly outputFps: OpticalFlowFps;
  readonly speedFactor: number;
  readonly inputFrameCount: number;
  readonly pyramidLevels: number;
  readonly smoothingIterations: number;
  readonly occlusionThresholdPx: number;
  readonly sceneCutThreshold: number;
  readonly shutterAngleDeg: number;
  readonly note: string;
}

export interface OpticalFlowPresetDefinition {
  readonly id: OpticalFlowPresetId;
  readonly label: string;
  readonly description: string;
  readonly settings: OpticalFlowRetimeSettings;
}

export interface RetimeFrameSample {
  readonly outputFrameIndex: number;
  readonly frameAIdx: number;
  readonly frameBIdx: number;
  readonly t: number;
  readonly isOriginalHold: boolean;
}

export interface CadenceStripSegment {
  readonly index: number;
  readonly startOutputFrame: number;
  readonly endOutputFrame: number;
  readonly holdRatio: number;
  readonly interpolatedRatio: number;
  readonly meanT: number;
  readonly dominantKind: "hold" | "interpolated" | "mixed";
}

export interface CadenceWarning {
  readonly code: "extreme_speed" | "extreme_fps_ratio" | "cut_sensitive" | "cut_loose" | "limit";
  readonly severity: "warn" | "info";
  readonly message: string;
}

export type CadencePlanResult =
  | {
      readonly ok: true;
      readonly outCount: number;
      readonly originalHoldCount: number;
      readonly interpolatedCount: number;
      readonly originalRatio: number;
      readonly interpolatedRatio: number;
      readonly outputDurationSec: number;
      readonly meanPhaseAll: number;
      readonly meanPhaseInterpolated: number;
      readonly expansionRatio: number;
      readonly stripSegments: readonly CadenceStripSegment[];
      readonly previewRows: readonly RetimeFrameSample[];
      readonly warnings: readonly CadenceWarning[];
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

export interface InterpolationComparisonMetrics {
  readonly mode: OpticalFlowInterpolationMode;
  readonly ghostingIndex: number;
  readonly sharpnessScore: number;
  readonly blurStrength: number;
  readonly relativeComputeCost: number;
  readonly occlusionRiskPct: number;
  readonly cutProtectionMargin: number;
  readonly motionArrowStrength: number;
  readonly cutFallbackTriggeredDemo: boolean;
}

export interface JsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export const PACK_JSON_LIMITS: JsonScanLimits = {
  maxBytes: MAX_PACK_JSON_BYTES,
  maxNodes: MAX_PACK_JSON_NODES,
  maxDepth: MAX_JSON_DEPTH,
};

export const STORAGE_JSON_LIMITS: JsonScanLimits = {
  maxBytes: MAX_STORAGE_JSON_BYTES,
  maxNodes: MAX_STORAGE_JSON_NODES,
  maxDepth: MAX_JSON_DEPTH,
};

export function createDefaultOpticalFlowSettings(): OpticalFlowRetimeSettings {
  return {
    mode: "optical_flow_standard",
    inputFps: 24,
    outputFps: 60,
    speedFactor: 1.0,
    inputFrameCount: 24,
    pyramidLevels: 0,
    smoothingIterations: 2,
    occlusionThresholdPx: DEFAULT_OCCLUSION_THRESHOLD_PX,
    sceneCutThreshold: DEFAULT_SCENE_CUT_THRESHOLD,
    shutterAngleDeg: DEFAULT_SHUTTER_ANGLE_DEG,
    note: "",
  };
}

export const OPTICAL_FLOW_PRESETS: readonly OpticalFlowPresetDefinition[] = [
  {
    id: "cinema-24-to-60",
    label: "24→60fps シネマ滑らか",
    description: "24fps 映画素材を自然な 180° シャッターで 60fps へ滑らかに変換",
    settings: {
      mode: "optical_flow_enhanced",
      inputFps: 24,
      outputFps: 60,
      speedFactor: 1.0,
      inputFrameCount: 48,
      pyramidLevels: 0,
      smoothingIterations: 3,
      occlusionThresholdPx: 1.4,
      sceneCutThreshold: 0.42,
      shutterAngleDeg: 180,
      note: "24fps から 60fps へのシネマ変換基準",
    },
  },
  {
    id: "action-4x-super-slow",
    label: "4x アクションスーパースロー",
    description: "高速被写体の破綻を抑える高精度多段ピラミッド＆強ブラー",
    settings: {
      mode: "optical_flow_enhanced",
      inputFps: 60,
      outputFps: 60,
      speedFactor: 0.25,
      inputFrameCount: 60,
      pyramidLevels: 5,
      smoothingIterations: 4,
      occlusionThresholdPx: 1.1,
      sceneCutThreshold: 0.36,
      shutterAngleDeg: 270,
      note: "4倍スローモーション用の動き補償強化",
    },
  },
  {
    id: "anime-24fps-inbetween",
    label: "アニメ 24fps 中割り",
    description: "線画の二重残像を避けるため 90° シャッター＆厳格な隠れ領域保護",
    settings: {
      mode: "optical_flow_standard",
      inputFps: 24,
      outputFps: 24,
      speedFactor: 0.5,
      inputFrameCount: 24,
      pyramidLevels: 3,
      smoothingIterations: 1,
      occlusionThresholdPx: 0.9,
      sceneCutThreshold: 0.3,
      shutterAngleDeg: 90,
      note: "アニメ作画の輪郭維持を優先した中割り",
    },
  },
  {
    id: "documentary-natural",
    label: "ドキュメンタリー自然",
    description: "処理負荷を抑えつつ 29.97→30fps 近傍や緩やかな減速を自然に接続",
    settings: {
      mode: "frame_blend",
      inputFps: 29.97,
      outputFps: 30,
      speedFactor: 0.8,
      inputFrameCount: 90,
      pyramidLevels: 2,
      smoothingIterations: 2,
      occlusionThresholdPx: 2.0,
      sceneCutThreshold: 0.5,
      shutterAngleDeg: 180,
      note: "実写素材向けの軽量自然なフレーム変換",
    },
  },
  {
    id: "hardcut-safe-montage",
    label: "ハードカット安全モンタージュ",
    description: "カット境界での残像混入を防ぐ厳格カット検出＆コマ保持寄り設定",
    settings: {
      mode: "nearest_hold",
      inputFps: 30,
      outputFps: 60,
      speedFactor: 1.5,
      inputFrameCount: 60,
      pyramidLevels: 1,
      smoothingIterations: 0,
      occlusionThresholdPx: 0.8,
      sceneCutThreshold: 0.18,
      shutterAngleDeg: 0,
      note: "速いカット割りで残像を発生させない安全設定",
    },
  },
] as const;

export function getOpticalFlowModeMeta(mode: OpticalFlowInterpolationMode) {
  return OPTICAL_FLOW_MODES.find((item) => item.id === mode) ?? OPTICAL_FLOW_MODES[2];
}

export function mapStudioModeToBaseInterpolation(
  mode: OpticalFlowInterpolationMode,
): FrameInterpolationMode {
  if (mode === "nearest_hold") return "nearest";
  if (mode === "frame_blend") return "frame_blend";
  return "optical_flow";
}

export function mapBaseInterpolationToStudioMode(
  base: FrameInterpolationMode,
  current: OpticalFlowInterpolationMode,
): OpticalFlowInterpolationMode {
  if (base === "nearest") return "nearest_hold";
  if (base === "frame_blend") return "frame_blend";
  if (current === "optical_flow_enhanced") return "optical_flow_enhanced";
  return "optical_flow_standard";
}

export function areOpticalFlowSettingsEqual(
  a: OpticalFlowRetimeSettings,
  b: OpticalFlowRetimeSettings,
): boolean {
  return (
    a.mode === b.mode &&
    a.inputFps === b.inputFps &&
    a.outputFps === b.outputFps &&
    Math.abs(a.speedFactor - b.speedFactor) <= 1e-12 &&
    a.inputFrameCount === b.inputFrameCount &&
    a.pyramidLevels === b.pyramidLevels &&
    a.smoothingIterations === b.smoothingIterations &&
    Math.abs(a.occlusionThresholdPx - b.occlusionThresholdPx) <= 1e-12 &&
    Math.abs(a.sceneCutThreshold - b.sceneCutThreshold) <= 1e-12 &&
    Math.abs(a.shutterAngleDeg - b.shutterAngleDeg) <= 1e-12 &&
    a.note === b.note
  );
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function hasSingleLineControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f ||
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

function hasLoneSurrogate(text: string): boolean {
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

export function hasInvalidJsonControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

/**
 * Exact TypeScript parity implementation of Rust `optical_flow::plan_retime_frames`.
 * Returns the full sample array for small/oracle queries, guarding MAX_RETIME_OUTPUT_FRAMES.
 */
export function planRetimeFrames(
  inputFrameCount: number,
  inputFps: number,
  outputFps: number,
  speedFactor: number,
):
  | { readonly ok: true; readonly samples: readonly RetimeFrameSample[] }
  | { readonly ok: false; readonly message: string } {
  if (!Number.isInteger(inputFrameCount) || inputFrameCount < 1) {
    return { ok: false, message: "入力フレーム数は 1 以上の整数で指定してください。" };
  }
  if (!Number.isFinite(inputFps) || inputFps <= 0) {
    return { ok: false, message: "入力 FPS は正の有限数で指定してください。" };
  }
  if (!Number.isFinite(outputFps) || outputFps <= 0) {
    return { ok: false, message: "出力 FPS は正の有限数で指定してください。" };
  }
  if (!Number.isFinite(speedFactor) || speedFactor <= 0) {
    return { ok: false, message: "速度倍率は正の有限数で指定してください。" };
  }

  const denom = inputFps * speedFactor;
  if (!Number.isFinite(denom) || denom <= 0) {
    return { ok: false, message: "入力 FPS と速度倍率の積が不正です。" };
  }
  const rawCount = inputFrameCount * (outputFps / denom);
  if (!Number.isFinite(rawCount) || rawCount <= 0) {
    return { ok: false, message: "出力フレーム数の計算結果が不正です。" };
  }
  const roundedCount = Math.max(1, Math.round(rawCount));
  if (!Number.isSafeInteger(roundedCount) || roundedCount > MAX_RETIME_OUTPUT_FRAMES) {
    return {
      ok: false,
      message: `出力フレーム数が上限（${MAX_RETIME_OUTPUT_FRAMES.toLocaleString()} コマ）を超えています（算出: ${Math.round(rawCount).toLocaleString()}）。`,
    };
  }

  const step = denom / outputFps;
  if (!Number.isFinite(step) || step <= 0) {
    return { ok: false, message: "フレーム進行ステップの計算結果が不正です。" };
  }

  const maxIdx = inputFrameCount - 1;
  const samples: RetimeFrameSample[] = [];
  for (let i = 0; i < roundedCount; i += 1) {
    const rawPos = i * step;
    if (!Number.isFinite(rawPos)) {
      return { ok: false, message: `出力コマ ${i} の参照位置が非有限です。` };
    }
    const srcPos = Math.max(0, Math.min(maxIdx, rawPos));
    let frameAIdx = Math.floor(srcPos);
    const rawT = srcPos - frameAIdx;
    let frameBIdx: number;
    let t: number;

    if (frameAIdx >= maxIdx) {
      frameAIdx = maxIdx;
      frameBIdx = maxIdx;
      t = 0;
    } else if (rawT <= SNAP_EPS) {
      frameBIdx = frameAIdx;
      t = 0;
    } else if (1.0 - rawT <= SNAP_EPS) {
      frameAIdx = Math.min(frameAIdx + 1, maxIdx);
      frameBIdx = frameAIdx;
      t = 0;
    } else {
      frameBIdx = frameAIdx + 1;
      t = rawT;
    }

    samples.push({
      outputFrameIndex: i,
      frameAIdx,
      frameBIdx,
      t,
      isOriginalHold: frameAIdx === frameBIdx && t === 0,
    });
  }

  return { ok: true, samples };
}

/**
 * Computes full cadence statistics + downsampled SVG strip segments (<= 120) and preview rows (<= 64)
 * in O(outCount) without materializing huge arrays for legal large plans (e.g. 250,250 frames).
 */
export function computeCadencePlan(settings: OpticalFlowRetimeSettings): CadencePlanResult {
  const { inputFrameCount, inputFps, outputFps, speedFactor, sceneCutThreshold } = settings;
  if (
    !Number.isInteger(inputFrameCount) ||
    inputFrameCount < MIN_INPUT_FRAMES ||
    inputFrameCount > MAX_INPUT_FRAMES
  ) {
    return {
      ok: false,
      message: `入力フレーム数は ${MIN_INPUT_FRAMES}〜${MAX_INPUT_FRAMES} の整数で指定してください。`,
    };
  }
  if (
    !Number.isFinite(inputFps) ||
    !VALID_FPS.has(inputFps) ||
    !Number.isFinite(outputFps) ||
    !VALID_FPS.has(outputFps)
  ) {
    return {
      ok: false,
      message: "入出力 FPS は許可値（23.976 / 24 / 25 / 29.97 / 30 / 60）で指定してください。",
    };
  }
  if (
    !Number.isFinite(speedFactor) ||
    speedFactor < MIN_SPEED_FACTOR ||
    speedFactor > MAX_SPEED_FACTOR
  ) {
    return {
      ok: false,
      message: `速度倍率は ${MIN_SPEED_FACTOR}〜${MAX_SPEED_FACTOR} の範囲で指定してください。`,
    };
  }

  const denom = inputFps * speedFactor;
  if (!Number.isFinite(denom) || denom <= 0) {
    return { ok: false, message: "入力 FPS と速度倍率の積が不正です。" };
  }
  const expansionRatio = outputFps / denom;
  const rawCount = inputFrameCount * expansionRatio;
  if (!Number.isFinite(rawCount) || rawCount <= 0 || !Number.isFinite(expansionRatio)) {
    return { ok: false, message: "出力フレーム数の計算結果が不正です。" };
  }
  const outCount = Math.max(1, Math.round(rawCount));
  if (!Number.isSafeInteger(outCount) || outCount > MAX_RETIME_OUTPUT_FRAMES) {
    return {
      ok: false,
      message: `出力フレーム数が上限（${MAX_RETIME_OUTPUT_FRAMES.toLocaleString()} コマ）を超えています。速度倍率・FPS・入力フレーム数を調整してください。`,
    };
  }
  const step = denom / outputFps;
  if (!Number.isFinite(step) || step <= 0) {
    return { ok: false, message: "フレーム進行ステップが不正です。" };
  }

  const maxIdx = inputFrameCount - 1;
  const stripCount = Math.min(outCount, CADENCE_STRIP_MAX_SEGMENTS);
  const segHolds = new Float64Array(stripCount);
  const segTotals = new Float64Array(stripCount);
  const segSumT = new Float64Array(stripCount);
  const segStart = new Int32Array(stripCount);
  const segEnd = new Int32Array(stripCount);
  for (let s = 0; s < stripCount; s += 1) {
    segStart[s] = -1;
    segEnd[s] = -1;
  }

  const previewRowCount = Math.min(outCount, CADENCE_TABLE_PREVIEW_MAX_ROWS);
  const previewIndices = new Set<number>();
  if (outCount <= CADENCE_TABLE_PREVIEW_MAX_ROWS) {
    for (let i = 0; i < outCount; i += 1) previewIndices.add(i);
  } else {
    for (let k = 0; k < previewRowCount; k += 1) {
      const idx = Math.round((k * (outCount - 1)) / (previewRowCount - 1));
      previewIndices.add(idx);
    }
  }

  let originalHoldCount = 0;
  let interpolatedCount = 0;
  let sumTAll = 0;
  let sumTInterp = 0;
  const previewRows: RetimeFrameSample[] = [];

  for (let i = 0; i < outCount; i += 1) {
    const rawPos = i * step;
    if (!Number.isFinite(rawPos)) {
      return { ok: false, message: `出力コマ ${i} の参照位置が非有限です。` };
    }
    const srcPos = Math.max(0, Math.min(maxIdx, rawPos));
    let frameAIdx = Math.floor(srcPos);
    const rawT = srcPos - frameAIdx;
    let frameBIdx: number;
    let t: number;

    if (frameAIdx >= maxIdx) {
      frameAIdx = maxIdx;
      frameBIdx = maxIdx;
      t = 0;
    } else if (rawT <= SNAP_EPS) {
      frameBIdx = frameAIdx;
      t = 0;
    } else if (1.0 - rawT <= SNAP_EPS) {
      frameAIdx = Math.min(frameAIdx + 1, maxIdx);
      frameBIdx = frameAIdx;
      t = 0;
    } else {
      frameBIdx = frameAIdx + 1;
      t = rawT;
    }

    const isOriginalHold = frameAIdx === frameBIdx && t === 0;
    if (isOriginalHold) {
      originalHoldCount += 1;
    } else {
      interpolatedCount += 1;
      sumTInterp += t;
    }
    sumTAll += t;

    const bucket = Math.min(stripCount - 1, Math.floor((i * stripCount) / outCount));
    segTotals[bucket] += 1;
    if (isOriginalHold) segHolds[bucket] += 1;
    segSumT[bucket] += t;
    if (segStart[bucket] === -1) segStart[bucket] = i;
    segEnd[bucket] = i;

    if (previewIndices.has(i)) {
      previewRows.push({
        outputFrameIndex: i,
        frameAIdx,
        frameBIdx,
        t,
        isOriginalHold,
      });
    }
  }

  const stripSegments: CadenceStripSegment[] = [];
  for (let s = 0; s < stripCount; s += 1) {
    const total = segTotals[s] > 0 ? segTotals[s] : 1;
    const holdRatio = segHolds[s] / total;
    const interpolatedRatio = 1 - holdRatio;
    const dominantKind =
      holdRatio >= 0.999 ? "hold" : holdRatio <= 0.001 ? "interpolated" : "mixed";
    stripSegments.push({
      index: s,
      startOutputFrame: Math.max(0, segStart[s]),
      endOutputFrame: Math.max(0, segEnd[s]),
      holdRatio,
      interpolatedRatio,
      meanT: segSumT[s] / total,
      dominantKind,
    });
  }

  const warnings: CadenceWarning[] = [];
  if (speedFactor < 0.25 || speedFactor > 4.0) {
    warnings.push({
      code: "extreme_speed",
      severity: "warn",
      message: `極端な速度倍率（${speedFactor.toFixed(2)}x）です。破綻防止のためオクルージョン保護とピラミッド段数を確認してください。`,
    });
  }
  if (expansionRatio > 4.0 || expansionRatio < 0.25) {
    warnings.push({
      code: "extreme_fps_ratio",
      severity: "warn",
      message: `フレーム展開比が極端（${expansionRatio.toFixed(2)}x）です。残像やフレーム欠落が目立ちやすくなります。`,
    });
  }
  if (Number.isFinite(sceneCutThreshold) && sceneCutThreshold < 0.25) {
    warnings.push({
      code: "cut_sensitive",
      severity: "info",
      message:
        "カット保護閾値が低いため、激しいカメラパンで誤検知（一時的なコマ保持）が増える可能性があります。",
    });
  } else if (Number.isFinite(sceneCutThreshold) && sceneCutThreshold > 1.2) {
    warnings.push({
      code: "cut_loose",
      severity: "warn",
      message:
        "カット保護閾値が高いため、ハードカット境界をまたいだ二重残像が発生する恐れがあります。",
    });
  }

  const originalRatio = originalHoldCount / outCount;
  const interpolatedRatio = interpolatedCount / outCount;
  const outputDurationSec = outCount / outputFps;
  const meanPhaseAll = sumTAll / outCount;
  const meanPhaseInterpolated = interpolatedCount > 0 ? sumTInterp / interpolatedCount : 0;

  return {
    ok: true,
    outCount,
    originalHoldCount,
    interpolatedCount,
    originalRatio,
    interpolatedRatio,
    outputDurationSec,
    meanPhaseAll,
    meanPhaseInterpolated,
    expansionRatio,
    stripSegments,
    previewRows,
    warnings,
  };
}

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function computeInterpolationComparison(
  settings: OpticalFlowRetimeSettings,
): InterpolationComparisonMetrics {
  const mode = settings.mode;
  const shutter = clampFinite(settings.shutterAngleDeg, 0, 360, DEFAULT_SHUTTER_ANGLE_DEG);
  const smooth = clampFinite(settings.smoothingIterations, 0, 5, 2);
  const pyramid = clampFinite(settings.pyramidLevels, 0, 8, 0);
  const effectivePyramid = pyramid === 0 ? 4 : pyramid;
  const occ = clampFinite(settings.occlusionThresholdPx, 0.1, 64, DEFAULT_OCCLUSION_THRESHOLD_PX);
  const cut = clampFinite(settings.sceneCutThreshold, 0.05, 2, DEFAULT_SCENE_CUT_THRESHOLD);
  const speed = clampFinite(settings.speedFactor, MIN_SPEED_FACTOR, MAX_SPEED_FACTOR, 1.0);

  const blurStrength = Number(((shutter / 360) * 100).toFixed(2));
  const occNorm = Math.min(1, occ / 8);
  const smoothNorm = smooth / 5;
  const speedStress =
    speed < 1 ? Math.min(1, (1 - speed) * 0.9) : Math.min(0.6, (speed - 1) * 0.08);
  const pyramidGain = effectivePyramid / 8;

  let baseGhost = 0;
  let baseSharp = 0;
  let baseCost = 1;
  let arrowScale = 0;

  if (mode === "nearest_hold") {
    baseGhost = 4;
    baseSharp = 96;
    baseCost = 1.0;
    arrowScale = 0.0;
  } else if (mode === "frame_blend") {
    baseGhost = 74;
    baseSharp = 48;
    baseCost = 2.1;
    arrowScale = 0.35;
  } else if (mode === "optical_flow_standard") {
    baseGhost = 24;
    baseSharp = 82;
    baseCost = 5.4;
    arrowScale = 0.78;
  } else {
    baseGhost = 14;
    baseSharp = 90;
    baseCost = 9.2;
    arrowScale = 1.0;
  }

  const ghostAdjust =
    mode === "frame_blend"
      ? speedStress * 12 + smoothNorm * 4
      : mode === "nearest_hold"
        ? 0
        : (1 - smoothNorm) * 6 + (1 - pyramidGain) * 5 + occNorm * 6 + speedStress * 8;
  const ghostingIndex = clampFinite(
    Number(
      (baseGhost + ghostAdjust - (mode === "nearest_hold" ? 0 : blurStrength * 0.02)).toFixed(1),
    ),
    0,
    100,
    baseGhost,
  );

  const sharpnessScore = clampFinite(
    Number(
      (baseSharp - blurStrength * 0.14 + (mode === "nearest_hold" ? 0 : smoothNorm * 3)).toFixed(1),
    ),
    0,
    100,
    baseSharp,
  );

  const relativeComputeCost = Number(
    (
      baseCost +
      (mode === "nearest_hold" || mode === "frame_blend"
        ? 0
        : effectivePyramid * 0.45 + smooth * 0.55)
    ).toFixed(2),
  );

  const occlusionRiskPct = clampFinite(
    Number(
      (
        (mode === "nearest_hold" ? 2 : 10 + speedStress * 35) *
        (0.55 + occNorm * 0.9) *
        (mode === "optical_flow_enhanced" ? 0.72 : 1.0)
      ).toFixed(1),
    ),
    0,
    100,
    0,
  );

  const cutProtectionMargin = clampFinite(Number(((2.0 - cut) * 50).toFixed(1)), 0, 100, 50);

  const sampleSceneCutScore = 0.35;
  const cutFallbackTriggeredDemo = sampleSceneCutScore >= cut;

  return {
    mode,
    ghostingIndex,
    sharpnessScore,
    blurStrength,
    relativeComputeCost,
    occlusionRiskPct,
    cutProtectionMargin,
    motionArrowStrength: Number(arrowScale.toFixed(2)),
    cutFallbackTriggeredDemo,
  };
}

// ============================================================================
// Strict Pre-JSON.parse Lexer/Parser Scanner (RFC 8259 + security invariants)
// ============================================================================

interface ScannerState {
  readonly src: string;
  pos: number;
  nodes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

function skipWs(st: ScannerState): void {
  while (st.pos < st.src.length) {
    const ch = st.src.charCodeAt(st.pos);
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
      st.pos += 1;
    } else {
      break;
    }
  }
}

function parseHex4(
  st: ScannerState,
): { readonly ok: true; readonly code: number } | { readonly ok: false; readonly message: string } {
  if (st.pos + 4 > st.src.length) {
    return { ok: false, message: "JSON の Unicode エスケープが途中で切れています。" };
  }
  let value = 0;
  for (let i = 0; i < 4; i += 1) {
    const c = st.src.charCodeAt(st.pos + i);
    let digit: number;
    if (c >= 0x30 && c <= 0x39) digit = c - 0x30;
    else if (c >= 0x41 && c <= 0x46) digit = c - 0x41 + 10;
    else if (c >= 0x61 && c <= 0x66) digit = c - 0x61 + 10;
    else return { ok: false, message: "JSON の Unicode エスケープに不正な文字が含まれています。" };
    value = (value << 4) | digit;
  }
  st.pos += 4;
  return { ok: true, code: value };
}

function readJsonString(
  st: ScannerState,
  isKey: boolean,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string } {
  if (st.src.charCodeAt(st.pos) !== 0x22) {
    return { ok: false, message: "JSON 文字列の開始引用符がありません。" };
  }
  st.pos += 1;
  let out = "";
  while (st.pos < st.src.length) {
    const code = st.src.charCodeAt(st.pos);
    if (code === 0x22) {
      st.pos += 1;
      if (isKey && (hasSingleLineControlChar(out) || DANGEROUS_JSON_KEYS.has(out))) {
        return {
          ok: false,
          message: DANGEROUS_JSON_KEYS.has(out)
            ? "JSON に安全でないキー名が含まれています。"
            : "JSON のキー名に制御文字・改行は使用できません。",
        };
      }
      return { ok: true, value: out };
    }
    if (code === 0x5c) {
      st.pos += 1;
      if (st.pos >= st.src.length) {
        return { ok: false, message: "JSON のエスケープシーケンスが途中で切れています。" };
      }
      const esc = st.src.charCodeAt(st.pos);
      st.pos += 1;
      switch (esc) {
        case 0x22:
          out += '"';
          break;
        case 0x5c:
          out += "\\";
          break;
        case 0x2f:
          out += "/";
          break;
        case 0x62:
          out += "\b";
          break;
        case 0x66:
          out += "\f";
          break;
        case 0x6e:
          out += "\n";
          break;
        case 0x72:
          out += "\r";
          break;
        case 0x74:
          out += "\t";
          break;
        case 0x75: {
          const h1 = parseHex4(st);
          if (!h1.ok) return h1;
          if (h1.code >= 0xd800 && h1.code <= 0xdbff) {
            if (st.src.charCodeAt(st.pos) !== 0x5c || st.src.charCodeAt(st.pos + 1) !== 0x75) {
              return { ok: false, message: "JSON に孤立した上位サロゲートが含まれています。" };
            }
            st.pos += 2;
            const h2 = parseHex4(st);
            if (!h2.ok) return h2;
            if (h2.code < 0xdc00 || h2.code > 0xdfff) {
              return { ok: false, message: "JSON に不正なサロゲートペアが含まれています。" };
            }
            out += String.fromCharCode(h1.code, h2.code);
          } else if (h1.code >= 0xdc00 && h1.code <= 0xdfff) {
            return { ok: false, message: "JSON に孤立した下位サロゲートが含まれています。" };
          } else if (h1.code === 0x7f || (h1.code >= 0x80 && h1.code <= 0x9f)) {
            return { ok: false, message: "JSON 文字列に制御文字（DEL/C1）が含まれています。" };
          } else {
            out += String.fromCharCode(h1.code);
          }
          break;
        }
        default:
          return { ok: false, message: "JSON に不正なエスケープ文字が含まれています。" };
      }
      continue;
    }
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      return { ok: false, message: "JSON 文字列に未エスケープの制御文字が含まれています。" };
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      if (st.pos + 1 >= st.src.length) {
        return { ok: false, message: "JSON に孤立した上位サロゲートが含まれています。" };
      }
      const next = st.src.charCodeAt(st.pos + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        return { ok: false, message: "JSON に孤立した上位サロゲートが含まれています。" };
      }
      out += st.src[st.pos] + st.src[st.pos + 1];
      st.pos += 2;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return { ok: false, message: "JSON に孤立した下位サロゲートが含まれています。" };
    }
    out += st.src[st.pos];
    st.pos += 1;
  }
  return { ok: false, message: "JSON 文字列が閉じられていません。" };
}

function readJsonNumber(
  st: ScannerState,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  const start = st.pos;
  if (st.src[st.pos] === "-") st.pos += 1;
  if (st.pos >= st.src.length) {
    return { ok: false, message: "JSON の数値が不正です。" };
  }
  if (st.src[st.pos] === "0") {
    st.pos += 1;
    const next = st.src[st.pos];
    if (next !== undefined && next >= "0" && next <= "9") {
      return { ok: false, message: "JSON の数値に先頭ゼロは使用できません。" };
    }
  } else if (st.src[st.pos] >= "1" && st.src[st.pos] <= "9") {
    while (st.pos < st.src.length && st.src[st.pos] >= "0" && st.src[st.pos] <= "9") {
      st.pos += 1;
    }
  } else {
    return { ok: false, message: "JSON の数値形式が不正です。" };
  }
  if (st.src[st.pos] === ".") {
    st.pos += 1;
    const fracStart = st.pos;
    while (st.pos < st.src.length && st.src[st.pos] >= "0" && st.src[st.pos] <= "9") {
      st.pos += 1;
    }
    if (st.pos === fracStart) {
      return { ok: false, message: "JSON の小数部が不正です。" };
    }
  }
  if (st.src[st.pos] === "e" || st.src[st.pos] === "E") {
    st.pos += 1;
    if (st.src[st.pos] === "+" || st.src[st.pos] === "-") st.pos += 1;
    const expStart = st.pos;
    while (st.pos < st.src.length && st.src[st.pos] >= "0" && st.src[st.pos] <= "9") {
      st.pos += 1;
    }
    if (st.pos === expStart) {
      return { ok: false, message: "JSON の指数部が不正です。" };
    }
  }
  const numStr = st.src.slice(start, st.pos);
  const value = Number(numStr);
  if (!Number.isFinite(value)) {
    return { ok: false, message: "JSON 内に非有限の数値が含まれています。" };
  }
  return { ok: true, value };
}

type ParserFrame =
  | {
      readonly kind: "object";
      readonly obj: Record<string, unknown>;
      readonly seenKeys: Set<string>;
      expect: "first_key_or_end" | "key" | "value" | "comma_or_end";
      pendingKey: string;
    }
  | {
      readonly kind: "array";
      readonly arr: unknown[];
      expect: "first_value_or_end" | "value" | "comma_or_end";
    };

/**
 * Iterative strict RFC 8259 JSON parser executed BEFORE JSON.parse (in fact replaces it),
 * enforcing UTF-8 byte cap, node cap, entry depth cap, decoded duplicate keys, decoded
 * dangerous keys, trailing commas, unclosed containers, lone surrogates, control chars,
 * and finite numbers.
 */
export function validateAndParseStrictJson(
  rawJson: string,
  limits: JsonScanLimits,
):
  | { readonly ok: true; readonly value: unknown; readonly nodes: number }
  | { readonly ok: false; readonly message: string } {
  if (typeof rawJson !== "string" || rawJson.length === 0 || rawJson.trim().length === 0) {
    return { ok: false, message: "JSON データが空です。" };
  }
  if (utf8ByteLength(rawJson) > limits.maxBytes) {
    const label = limits.maxBytes === MAX_PACK_JSON_BYTES ? "1 MiB" : "4 MiB";
    return { ok: false, message: `JSON データが上限サイズ（${label}）を超えています。` };
  }
  if (hasInvalidJsonControlChars(rawJson)) {
    return { ok: false, message: "JSON に使用できない制御文字が含まれています。" };
  }
  if (hasLoneSurrogate(rawJson)) {
    return { ok: false, message: "JSON に孤立したサロゲートが含まれています。" };
  }

  const st: ScannerState = {
    src: rawJson,
    pos: 0,
    nodes: 0,
    maxNodes: limits.maxNodes,
    maxDepth: limits.maxDepth,
  };

  const stack: ParserFrame[] = [];
  let hasRoot = false;
  let rootValue: unknown;

  const bumpNode = (): boolean => {
    st.nodes += 1;
    return st.nodes <= st.maxNodes;
  };

  const assignValue = (
    val: unknown,
  ): { readonly ok: true } | { readonly ok: false; readonly message: string } => {
    if (stack.length === 0) {
      if (hasRoot) {
        return { ok: false, message: "JSON のルート要素が複数存在します。" };
      }
      hasRoot = true;
      rootValue = val;
      return { ok: true };
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object") {
      top.obj[top.pendingKey] = val;
      top.pendingKey = "";
      top.expect = "comma_or_end";
      return { ok: true };
    }
    top.arr.push(val);
    top.expect = "comma_or_end";
    return { ok: true };
  };

  const parseValueStart = ():
    | { readonly ok: true }
    | { readonly ok: false; readonly message: string } => {
    skipWs(st);
    if (st.pos >= st.src.length) {
      return { ok: false, message: "JSON が途中で終了しています。" };
    }
    if (!bumpNode()) {
      return {
        ok: false,
        message: `JSON の項目数が上限（${st.maxNodes.toLocaleString()} 件）を超えています。`,
      };
    }
    const ch = st.src[st.pos];
    if (ch === "{") {
      if (stack.length + 1 > st.maxDepth) {
        return {
          ok: false,
          message: `JSON の入れ子が上限（${st.maxDepth} 階層）を超えています。`,
        };
      }
      st.pos += 1;
      stack.push({
        kind: "object",
        obj: Object.create(null) as Record<string, unknown>,
        seenKeys: new Set(),
        expect: "first_key_or_end",
        pendingKey: "",
      });
      return { ok: true };
    }
    if (ch === "[") {
      if (stack.length + 1 > st.maxDepth) {
        return {
          ok: false,
          message: `JSON の入れ子が上限（${st.maxDepth} 階層）を超えています。`,
        };
      }
      st.pos += 1;
      stack.push({
        kind: "array",
        arr: [],
        expect: "first_value_or_end",
      });
      return { ok: true };
    }
    if (ch === '"') {
      const str = readJsonString(st, false);
      if (!str.ok) return str;
      return assignValue(str.value);
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const num = readJsonNumber(st);
      if (!num.ok) return num;
      return assignValue(num.value);
    }
    if (st.src.startsWith("true", st.pos)) {
      st.pos += 4;
      return assignValue(true);
    }
    if (st.src.startsWith("false", st.pos)) {
      st.pos += 5;
      return assignValue(false);
    }
    if (st.src.startsWith("null", st.pos)) {
      st.pos += 4;
      return assignValue(null);
    }
    return { ok: false, message: "JSON の構文が正しくありません。" };
  };

  const initial = parseValueStart();
  if (!initial.ok) return initial;

  while (stack.length > 0) {
    skipWs(st);
    if (st.pos >= st.src.length) {
      return { ok: false, message: "JSON の括弧が閉じられていません。" };
    }
    const top = stack[stack.length - 1];
    const ch = st.src[st.pos];

    if (top.kind === "object") {
      if (top.expect === "first_key_or_end") {
        if (ch === "}") {
          st.pos += 1;
          stack.pop();
          const res = assignValue(top.obj);
          if (!res.ok) return res;
          continue;
        }
        if (ch !== '"') {
          return { ok: false, message: "JSON オブジェクトのキーが不正です。" };
        }
        const keyRes = readJsonString(st, true);
        if (!keyRes.ok) return keyRes;
        if (top.seenKeys.has(keyRes.value)) {
          return { ok: false, message: "JSON に重複したキーが含まれています。" };
        }
        top.seenKeys.add(keyRes.value);
        skipWs(st);
        if (st.src[st.pos] !== ":") {
          return { ok: false, message: "JSON オブジェクトにコロンがありません。" };
        }
        st.pos += 1;
        top.pendingKey = keyRes.value;
        top.expect = "value";
        const valRes = parseValueStart();
        if (!valRes.ok) return valRes;
        continue;
      }
      if (top.expect === "key") {
        if (ch !== '"') {
          return {
            ok: false,
            message: "JSON オブジェクトの末尾カンマまたは不正なキーがあります。",
          };
        }
        const keyRes = readJsonString(st, true);
        if (!keyRes.ok) return keyRes;
        if (top.seenKeys.has(keyRes.value)) {
          return { ok: false, message: "JSON に重複したキーが含まれています。" };
        }
        top.seenKeys.add(keyRes.value);
        skipWs(st);
        if (st.src[st.pos] !== ":") {
          return { ok: false, message: "JSON オブジェクトにコロンがありません。" };
        }
        st.pos += 1;
        top.pendingKey = keyRes.value;
        top.expect = "value";
        const valRes = parseValueStart();
        if (!valRes.ok) return valRes;
        continue;
      }
      if (top.expect === "comma_or_end") {
        if (ch === ",") {
          st.pos += 1;
          top.expect = "key";
          continue;
        }
        if (ch === "}") {
          st.pos += 1;
          stack.pop();
          const res = assignValue(top.obj);
          if (!res.ok) return res;
          continue;
        }
        return { ok: false, message: "JSON オブジェクトの区切り文字が不正です。" };
      }
      return { ok: false, message: "JSON オブジェクトの値が不正です。" };
    }

    // array frame
    if (top.expect === "first_value_or_end") {
      if (ch === "]") {
        st.pos += 1;
        stack.pop();
        const res = assignValue(top.arr);
        if (!res.ok) return res;
        continue;
      }
      top.expect = "value";
      const valRes = parseValueStart();
      if (!valRes.ok) return valRes;
      continue;
    }
    if (top.expect === "value") {
      if (ch === "]") {
        return { ok: false, message: "JSON 配列に末尾カンマが含まれています。" };
      }
      const valRes = parseValueStart();
      if (!valRes.ok) return valRes;
      continue;
    }
    if (top.expect === "comma_or_end") {
      if (ch === ",") {
        st.pos += 1;
        top.expect = "value";
        continue;
      }
      if (ch === "]") {
        st.pos += 1;
        stack.pop();
        const res = assignValue(top.arr);
        if (!res.ok) return res;
        continue;
      }
      return { ok: false, message: "JSON 配列の区切り文字が不正です。" };
    }
  }

  skipWs(st);
  if (st.pos !== st.src.length) {
    return { ok: false, message: "JSON の末尾に余分な文字が含まれています。" };
  }
  if (!hasRoot) {
    return { ok: false, message: "JSON のルート要素がありません。" };
  }
  return { ok: true, value: rootValue, nodes: st.nodes };
}

function containsQuarantineKeyDeep(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i += 1) stack.push(cur[i]);
      continue;
    }
    const rec = cur as Record<string, unknown>;
    const keys = Object.keys(rec);
    for (let i = 0; i < keys.length; i += 1) {
      if (keys[i] === QUARANTINE_MARKER_KEY) return true;
      stack.push(rec[keys[i]]);
    }
  }
  return false;
}

export function validateOpticalFlowSettingsObject(
  raw: unknown,
  options?: { readonly rejectQuarantined?: boolean },
):
  | { readonly ok: true; readonly settings: OpticalFlowRetimeSettings }
  | { readonly ok: false; readonly message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "補間設定データがオブジェクト形式ではありません。" };
  }
  if (options?.rejectQuarantined && containsQuarantineKeyDeep(raw)) {
    return { ok: false, message: "隔離マーカーを含むデータは単一パックとして取り込めません。" };
  }
  const rec = raw as Record<string, unknown>;

  if (typeof rec.mode !== "string" || !VALID_MODES.has(rec.mode)) {
    return { ok: false, message: "補間方式の指定が許可値以外です。" };
  }
  if (
    typeof rec.inputFps !== "number" ||
    !Number.isFinite(rec.inputFps) ||
    !VALID_FPS.has(rec.inputFps)
  ) {
    return { ok: false, message: "入力 FPS が許可値以外です。" };
  }
  if (
    typeof rec.outputFps !== "number" ||
    !Number.isFinite(rec.outputFps) ||
    !VALID_FPS.has(rec.outputFps)
  ) {
    return { ok: false, message: "出力 FPS が許可値以外です。" };
  }
  if (
    typeof rec.speedFactor !== "number" ||
    !Number.isFinite(rec.speedFactor) ||
    rec.speedFactor < MIN_SPEED_FACTOR ||
    rec.speedFactor > MAX_SPEED_FACTOR
  ) {
    return {
      ok: false,
      message: `速度倍率は ${MIN_SPEED_FACTOR}〜${MAX_SPEED_FACTOR} の数値である必要があります。`,
    };
  }
  if (
    typeof rec.inputFrameCount !== "number" ||
    !Number.isInteger(rec.inputFrameCount) ||
    rec.inputFrameCount < MIN_INPUT_FRAMES ||
    rec.inputFrameCount > MAX_INPUT_FRAMES
  ) {
    return {
      ok: false,
      message: `入力フレーム数は ${MIN_INPUT_FRAMES}〜${MAX_INPUT_FRAMES} の整数である必要があります。`,
    };
  }
  if (
    typeof rec.pyramidLevels !== "number" ||
    !Number.isInteger(rec.pyramidLevels) ||
    rec.pyramidLevels < MIN_PYRAMID_LEVELS ||
    rec.pyramidLevels > MAX_PYRAMID_LEVELS
  ) {
    return {
      ok: false,
      message: `ピラミッド段数は ${MIN_PYRAMID_LEVELS}〜${MAX_PYRAMID_LEVELS} の整数である必要があります。`,
    };
  }
  if (
    typeof rec.smoothingIterations !== "number" ||
    !Number.isInteger(rec.smoothingIterations) ||
    rec.smoothingIterations < MIN_SMOOTHING_ITERATIONS ||
    rec.smoothingIterations > MAX_SMOOTHING_ITERATIONS
  ) {
    return {
      ok: false,
      message: `滑らかさ反復は ${MIN_SMOOTHING_ITERATIONS}〜${MAX_SMOOTHING_ITERATIONS} の整数である必要があります。`,
    };
  }
  if (
    typeof rec.occlusionThresholdPx !== "number" ||
    !Number.isFinite(rec.occlusionThresholdPx) ||
    rec.occlusionThresholdPx < MIN_OCCLUSION_THRESHOLD_PX ||
    rec.occlusionThresholdPx > MAX_OCCLUSION_THRESHOLD_PX
  ) {
    return {
      ok: false,
      message: `オクルージョン保護閾値は ${MIN_OCCLUSION_THRESHOLD_PX}〜${MAX_OCCLUSION_THRESHOLD_PX} px の範囲である必要があります。`,
    };
  }
  if (
    typeof rec.sceneCutThreshold !== "number" ||
    !Number.isFinite(rec.sceneCutThreshold) ||
    rec.sceneCutThreshold < MIN_SCENE_CUT_THRESHOLD ||
    rec.sceneCutThreshold > MAX_SCENE_CUT_THRESHOLD
  ) {
    return {
      ok: false,
      message: `カット保護閾値は ${MIN_SCENE_CUT_THRESHOLD}〜${MAX_SCENE_CUT_THRESHOLD} の範囲である必要があります。`,
    };
  }
  if (
    typeof rec.shutterAngleDeg !== "number" ||
    !Number.isFinite(rec.shutterAngleDeg) ||
    rec.shutterAngleDeg < MIN_SHUTTER_ANGLE_DEG ||
    rec.shutterAngleDeg > MAX_SHUTTER_ANGLE_DEG
  ) {
    return {
      ok: false,
      message: `シャッター角は ${MIN_SHUTTER_ANGLE_DEG}〜${MAX_SHUTTER_ANGLE_DEG} 度の範囲である必要があります。`,
    };
  }
  const noteRaw = rec.note === undefined ? "" : rec.note;
  if (typeof noteRaw !== "string") {
    return { ok: false, message: "メモ欄は文字列である必要があります。" };
  }
  if (hasSingleLineControlChar(noteRaw)) {
    return { ok: false, message: "メモ欄に制御文字・改行は使用できません。" };
  }
  if (Array.from(noteRaw).length > MAX_NOTE_LENGTH) {
    return { ok: false, message: `メモ欄は ${MAX_NOTE_LENGTH} 文字以内である必要があります。` };
  }

  const outCount = Math.max(
    1,
    Math.round(rec.inputFrameCount * (rec.outputFps / (rec.inputFps * rec.speedFactor))),
  );
  if (!Number.isSafeInteger(outCount) || outCount > MAX_RETIME_OUTPUT_FRAMES) {
    return {
      ok: false,
      message: `展開後の出力フレーム数が上限（${MAX_RETIME_OUTPUT_FRAMES.toLocaleString()} コマ）を超えます。`,
    };
  }

  return {
    ok: true,
    settings: {
      mode: rec.mode as OpticalFlowInterpolationMode,
      inputFps: rec.inputFps as OpticalFlowFps,
      outputFps: rec.outputFps as OpticalFlowFps,
      speedFactor: rec.speedFactor,
      inputFrameCount: rec.inputFrameCount,
      pyramidLevels: rec.pyramidLevels,
      smoothingIterations: rec.smoothingIterations,
      occlusionThresholdPx: rec.occlusionThresholdPx,
      sceneCutThreshold: rec.sceneCutThreshold,
      shutterAngleDeg: rec.shutterAngleDeg,
      note: noteRaw,
    },
  };
}

export function exportOpticalFlowPackJson(settings: OpticalFlowRetimeSettings):
  | {
      readonly ok: true;
      readonly content: string;
      readonly filename: string;
    }
  | { readonly ok: false; readonly message: string } {
  const plan = computeCadencePlan(settings);
  if (!plan.ok) return plan;
  const metrics = computeInterpolationComparison(settings);
  const scrubbedNote = Array.from(stripLocalAbsolutePaths(settings.note))
    .slice(0, MAX_NOTE_LENGTH)
    .join("");
  const payload = {
    schema: OPTICAL_FLOW_PACK_SCHEMA,
    version: OPTICAL_FLOW_PACK_VERSION,
    settings: {
      ...settings,
      note: scrubbedNote,
    },
    summary: {
      outCount: plan.outCount,
      originalHoldCount: plan.originalHoldCount,
      interpolatedCount: plan.interpolatedCount,
      outputDurationSec: Number(plan.outputDurationSec.toFixed(6)),
      ghostingIndex: metrics.ghostingIndex,
      relativeComputeCost: metrics.relativeComputeCost,
      blurStrength: metrics.blurStrength,
    },
  };
  return {
    ok: true,
    content: JSON.stringify(payload, null, 2),
    filename: "optical-flow-retime-plan.json",
  };
}

export function parseOpticalFlowPackJson(
  rawJson: string,
):
  | { readonly ok: true; readonly settings: OpticalFlowRetimeSettings }
  | { readonly ok: false; readonly message: string } {
  const scanned = validateAndParseStrictJson(rawJson, PACK_JSON_LIMITS);
  if (!scanned.ok) return scanned;
  if (!scanned.value || typeof scanned.value !== "object" || Array.isArray(scanned.value)) {
    return { ok: false, message: "取り込む JSON のルートはオブジェクトである必要があります。" };
  }
  if (containsQuarantineKeyDeep(scanned.value)) {
    return { ok: false, message: "隔離マーカーを含むデータは取り込めません。" };
  }
  const root = scanned.value as Record<string, unknown>;
  if (root.schema !== OPTICAL_FLOW_PACK_SCHEMA || root.version !== OPTICAL_FLOW_PACK_VERSION) {
    return {
      ok: false,
      message: "オプティカルフロー変換計画パックの形式または版数が一致しません。",
    };
  }
  return validateOpticalFlowSettingsObject(root.settings, { rejectQuarantined: true });
}

// ============================================================================
// Export Sanitization (CSV / Markdown / SVG)
// ============================================================================

/**
 * Removes machine-local absolute paths and file:// URIs while preserving
 * http:// / https:// URLs and ordinary tokens like `v1.0` or `1/2`.
 */
export function stripLocalAbsolutePaths(raw: string): string {
  if (typeof raw !== "string") return "";
  // 1) file:// URIs including file://localhost/... (stop before whitespace/quotes/brackets so trailing normal words stay intact)
  let out = raw.replace(/\bfile:\/\/[^\s"'<>)\]]+/gi, "[path]");
  // 2) Windows absolute paths e.g. C:\dir\file.mp4 or D:/dir/file.mov
  out = out.replace(/\b[A-Za-z]:[\\/][^\s"'<>)\]]+/g, "[path]");
  // 3) Known Unix absolute local roots — protect http(s):// by checking preceding char
  out = out.replace(
    /(^|[\s"'([])\/(?:Users|home|tmp|var|private|opt|etc|mnt|media|Volumes)\/[^\s"'<>)\]]+/g,
    "$1[path]",
  );
  return out;
}

function isDangerousFormulaLead(ch: string): boolean {
  return ch === "=" || ch === "+" || ch === "-" || ch === "@" || ch === "\t" || ch === "\r";
}

function isSkippableCsvPrefix(code: number): boolean {
  // Intentionally does NOT skip \t (0x09) or \r (0x0d) because spreadsheet apps treat them as formula leads.
  return (
    code === 0x20 ||
    code === 0x0a ||
    code === 0xa0 ||
    code === 0x3000 ||
    code === 0xfeff ||
    (code >= 0x00 && code <= 0x08) ||
    code === 0x0b ||
    code === 0x0c ||
    (code >= 0x0e && code <= 0x1f) ||
    (code >= 0x7f && code <= 0x9f)
  );
}

export function sanitizeCsvCell(raw: unknown): string {
  const text =
    typeof raw === "number"
      ? Number.isFinite(raw)
        ? String(raw)
        : ""
      : typeof raw === "string"
        ? raw
        : raw === null || raw === undefined
          ? ""
          : String(raw);
  const scrubbed = stripLocalAbsolutePaths(text).replaceAll("\uFEFF", "");
  // Strip unsafe control chars except \t, \r, \n so formula check sees real prefix
  let cleaned = "";
  for (let i = 0; i < scrubbed.length; i += 1) {
    const code = scrubbed.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f))
    ) {
      cleaned += scrubbed[i];
    }
  }
  let idx = 0;
  while (idx < cleaned.length && isSkippableCsvPrefix(cleaned.charCodeAt(idx))) {
    idx += 1;
  }
  const firstRaw = cleaned[0] ?? "";
  const firstSignificant = cleaned[idx] ?? "";
  const needsPrefix = isDangerousFormulaLead(firstRaw) || isDangerousFormulaLead(firstSignificant);
  const neutralized = needsPrefix ? `'${cleaned}` : cleaned;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replaceAll('"', '""')}"`;
  }
  return neutralized;
}

export function sanitizeMarkdownCell(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(raw) : "—";
  }
  if (typeof raw !== "string") {
    return raw === null || raw === undefined ? "—" : sanitizeMarkdownCell(String(raw));
  }
  // 1) Scrub local paths FIRST before escaping so URLs/normal words stay intact
  let s = stripLocalAbsolutePaths(raw);
  // 2) Strip BOM / zero-width chars and flatten line breaks/tabs BEFORE scheme check
  s = s.replace(/[\uFEFF\u200B-\u200D\u2060]/g, "");
  s = s.replace(/[\r\n\t]+/g, "");
  // 3) Single-pass scheme neutralization + Markdown/HTML escaping
  s = s.replace(/(?:javascript|vbscript|data)\s*:/gi, "[blocked-scheme]:");
  s = s.replace(/[&<>\\|`*[\]_]/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "\\":
        return "\\\\";
      case "|":
        return "\\|";
      case "`":
        return "\\`";
      case "*":
        return "\\*";
      case "[":
        return "\\[";
      case "]":
        return "\\]";
      case "_":
        return "\\_";
      default:
        return ch;
    }
  });
  return s.trim() === "NaN" ? "—" : s;
}

function fmtFinite(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

function fmtCoord(value: number, fallback = 0): string {
  return Number.isFinite(value) ? value.toFixed(2) : String(fallback);
}

export function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function exportOpticalFlowCsv(
  settings: OpticalFlowRetimeSettings,
  plan: CadencePlanResult,
  metrics: InterpolationComparisonMetrics,
):
  | { readonly ok: true; readonly content: string; readonly filename: string }
  | { readonly ok: false; readonly message: string } {
  if (!plan.ok) return plan;
  const modeMeta = getOpticalFlowModeMeta(settings.mode);
  const rows: string[] = [
    ["セクション", "項目", "値", "備考"].map(sanitizeCsvCell).join(","),
    ["設定", "補間方式", modeMeta.label, settings.mode].map(sanitizeCsvCell).join(","),
    ["設定", "入力FPS", settings.inputFps, "fps"].map(sanitizeCsvCell).join(","),
    ["設定", "出力FPS", settings.outputFps, "fps"].map(sanitizeCsvCell).join(","),
    ["設定", "速度倍率", settings.speedFactor, "x"].map(sanitizeCsvCell).join(","),
    ["設定", "入力フレーム数", settings.inputFrameCount, "コマ"].map(sanitizeCsvCell).join(","),
    [
      "設定",
      "ピラミッド段数",
      settings.pyramidLevels === 0 ? "自動" : settings.pyramidLevels,
      "0=自動",
    ]
      .map(sanitizeCsvCell)
      .join(","),
    ["設定", "滑らかさ反復", settings.smoothingIterations, "回"].map(sanitizeCsvCell).join(","),
    ["設定", "オクルージョン保護閾値", settings.occlusionThresholdPx, "px"]
      .map(sanitizeCsvCell)
      .join(","),
    ["設定", "カット保護閾値", settings.sceneCutThreshold, "score"].map(sanitizeCsvCell).join(","),
    ["設定", "シャッター角", settings.shutterAngleDeg, "deg"].map(sanitizeCsvCell).join(","),
    ["設定", "メモ", settings.note, ""].map(sanitizeCsvCell).join(","),
    ["集計", "出力フレーム数", plan.outCount, "コマ"].map(sanitizeCsvCell).join(","),
    [
      "集計",
      "元フレーム保持数",
      plan.originalHoldCount,
      `${fmtFinite(plan.originalRatio * 100, 1)}%`,
    ]
      .map(sanitizeCsvCell)
      .join(","),
    [
      "集計",
      "補間生成フレーム数",
      plan.interpolatedCount,
      `${fmtFinite(plan.interpolatedRatio * 100, 1)}%`,
    ]
      .map(sanitizeCsvCell)
      .join(","),
    ["集計", "出力尺", fmtFinite(plan.outputDurationSec, 3), "秒"].map(sanitizeCsvCell).join(","),
    ["集計", "平均補間位相(全体)", fmtFinite(plan.meanPhaseAll, 4), ""]
      .map(sanitizeCsvCell)
      .join(","),
    ["集計", "平均補間位相(補間のみ)", fmtFinite(plan.meanPhaseInterpolated, 4), ""]
      .map(sanitizeCsvCell)
      .join(","),
    ["品質", "推定残像指数", metrics.ghostingIndex, ""].map(sanitizeCsvCell).join(","),
    ["品質", "シャープネス", metrics.sharpnessScore, ""].map(sanitizeCsvCell).join(","),
    ["品質", "モーションブラー強度", metrics.blurStrength, ""].map(sanitizeCsvCell).join(","),
    ["品質", "相対演算コスト", metrics.relativeComputeCost, ""].map(sanitizeCsvCell).join(","),
    ["ケイデンス", "出力コマ番号", "参照A", "参照B / 位相t"].map(sanitizeCsvCell).join(","),
  ];

  for (const row of plan.previewRows) {
    rows.push(
      [
        row.isOriginalHold ? "保持" : "補間",
        row.outputFrameIndex,
        row.frameAIdx,
        `${row.frameBIdx} / ${fmtFinite(row.t, 4)}`,
      ]
        .map(sanitizeCsvCell)
        .join(","),
    );
  }

  return {
    ok: true,
    content: `${CSV_UTF8_BOM}${rows.join("\r\n")}\r\n`,
    filename: "optical-flow-retime-plan.csv",
  };
}

export function exportOpticalFlowMarkdown(
  settings: OpticalFlowRetimeSettings,
  plan: CadencePlanResult,
  metrics: InterpolationComparisonMetrics,
):
  | { readonly ok: true; readonly content: string; readonly filename: string }
  | { readonly ok: false; readonly message: string } {
  if (!plan.ok) return plan;
  const modeMeta = getOpticalFlowModeMeta(settings.mode);
  const lines: string[] = [
    "# オプティカルフロー補間・フレームレート変換計画表",
    "",
    "| 項目 | 設定値 |",
    "| :--- | :--- |",
    `| 補間方式 | ${sanitizeMarkdownCell(modeMeta.label)} |`,
    `| 入力 / 出力 FPS | ${sanitizeMarkdownCell(settings.inputFps)} fps → ${sanitizeMarkdownCell(settings.outputFps)} fps |`,
    `| 速度倍率 | ${sanitizeMarkdownCell(fmtFinite(settings.speedFactor, 2))}x |`,
    `| 入力フレーム数 | ${sanitizeMarkdownCell(settings.inputFrameCount)} コマ |`,
    `| ピラミッド段数 | ${settings.pyramidLevels === 0 ? "自動" : sanitizeMarkdownCell(settings.pyramidLevels)} |`,
    `| 滑らかさ反復 | ${sanitizeMarkdownCell(settings.smoothingIterations)} |`,
    `| オクルージョン保護閾値 | ${sanitizeMarkdownCell(fmtFinite(settings.occlusionThresholdPx, 2))} px |`,
    `| カット保護閾値 | ${sanitizeMarkdownCell(fmtFinite(settings.sceneCutThreshold, 2))} |`,
    `| シャッター角 | ${sanitizeMarkdownCell(fmtFinite(settings.shutterAngleDeg, 0))}° |`,
    `| メモ | ${sanitizeMarkdownCell(settings.note || "—")} |`,
    "",
    "## 変換ケイデンス集計",
    "",
    "| 指標 | 値 |",
    "| :--- | :--- |",
    `| 総出力フレーム数 | ${sanitizeMarkdownCell(plan.outCount)} コマ |`,
    `| 元フレーム保持 | ${sanitizeMarkdownCell(plan.originalHoldCount)} コマ (${sanitizeMarkdownCell(fmtFinite(plan.originalRatio * 100, 1))}%) |`,
    `| 補間生成フレーム | ${sanitizeMarkdownCell(plan.interpolatedCount)} コマ (${sanitizeMarkdownCell(fmtFinite(plan.interpolatedRatio * 100, 1))}%) |`,
    `| 出力尺（秒） | ${sanitizeMarkdownCell(fmtFinite(plan.outputDurationSec, 3))} 秒 |`,
    `| 平均補間位相（全体 / 補間のみ） | ${sanitizeMarkdownCell(fmtFinite(plan.meanPhaseAll, 4))} / ${sanitizeMarkdownCell(fmtFinite(plan.meanPhaseInterpolated, 4))} |`,
    `| 推定残像指数 / シャープネス | ${sanitizeMarkdownCell(fmtFinite(metrics.ghostingIndex, 1))} / ${sanitizeMarkdownCell(fmtFinite(metrics.sharpnessScore, 1))} |`,
    `| モーションブラー強度 / 相対演算コスト | ${sanitizeMarkdownCell(fmtFinite(metrics.blurStrength, 1))}% / ${sanitizeMarkdownCell(fmtFinite(metrics.relativeComputeCost, 2))}x |`,
    "",
    "## フレーム変換サンプル（先頭・代表抜粋）",
    "",
    "| 出力コマ | 参照A | 参照B | 位相 t | 種別 |",
    "| ---: | ---: | ---: | ---: | :--- |",
  ];

  for (const row of plan.previewRows) {
    lines.push(
      `| ${sanitizeMarkdownCell(row.outputFrameIndex)} | ${sanitizeMarkdownCell(row.frameAIdx)} | ${sanitizeMarkdownCell(row.frameBIdx)} | ${sanitizeMarkdownCell(fmtFinite(row.t, 4))} | ${row.isOriginalHold ? "保持" : "補間"} |`,
    );
  }

  return {
    ok: true,
    content: `${lines.join("\n")}\n`,
    filename: "optical-flow-retime-plan.md",
  };
}

// Standalone SVG palette resolved directly from src/styles/theme.css HEX tokens.
const SVG_PALETTE_DARK = {
  bg: "#141518",
  panel: "#1e2024",
  surface: "#25282e",
  border: "#343841",
  fg: "#e6e8ec",
  muted: "#b0b6c2",
  hold: "#3fb97a",
  interp: "#4b8df8",
  mixed: "#d9a441",
  warn: "#e05a5a",
} as const;

const SVG_PALETTE_LIGHT = {
  bg: "#eef1f6",
  panel: "#f6f8fb",
  surface: "#ffffff",
  border: "#cbd5e1",
  fg: "#0f172a",
  muted: "#334155",
  hold: "#065f46",
  interp: "#1d4ed8",
  mixed: "#92400e",
  warn: "#991b1b",
} as const;

export function exportOpticalFlowSvg(
  settings: OpticalFlowRetimeSettings,
  plan: CadencePlanResult,
  metrics: InterpolationComparisonMetrics,
  theme: "dark" | "light" = "dark",
):
  | { readonly ok: true; readonly content: string; readonly filename: string }
  | { readonly ok: false; readonly message: string } {
  if (!plan.ok) return plan;
  const p = theme === "light" ? SVG_PALETTE_LIGHT : SVG_PALETTE_DARK;
  const width = 640;
  const height = 220;
  const stripX = 24;
  const stripY = 128;
  const stripW = 592;
  const stripH = 38;
  const segCount = Math.max(1, plan.stripSegments.length);
  const segW = stripW / segCount;
  const modeLabel = escapeXml(getOpticalFlowModeMeta(settings.mode).label);
  const safeNote = escapeXml(stripLocalAbsolutePaths(settings.note || "—"));

  const rects: string[] = [];
  for (let i = 0; i < plan.stripSegments.length; i += 1) {
    const seg = plan.stripSegments[i];
    const x = stripX + i * segW;
    const fill =
      seg.dominantKind === "hold"
        ? p.hold
        : seg.dominantKind === "interpolated"
          ? p.interp
          : p.mixed;
    rects.push(
      `<rect x="${fmtCoord(x)}" y="${stripY}" width="${fmtCoord(Math.max(1, segW - 0.5))}" height="${stripH}" fill="${fill}" />`,
    );
  }

  const blurRatio = clampFinite(metrics.blurStrength / 100, 0, 1, 0);
  const ghostRatio = clampFinite(metrics.ghostingIndex / 100, 0, 1, 0);
  const costRatio = clampFinite(metrics.relativeComputeCost / 18, 0, 1, 0);

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${p.bg}" />`,
    `<rect x="12" y="12" width="${width - 24}" height="${height - 24}" rx="6" fill="${p.panel}" stroke="${p.border}" stroke-width="1" />`,
    `<text x="24" y="38" fill="${p.fg}" font-family="sans-serif" font-size="14" font-weight="600">${escapeXml("オプティカルフロー変換計画")} - ${modeLabel}</text>`,
    `<text x="24" y="58" fill="${p.muted}" font-family="sans-serif" font-size="11">${escapeXml(`${settings.inputFps}fps → ${settings.outputFps}fps / ${fmtFinite(settings.speedFactor, 2)}x / ${settings.inputFrameCount}コマ → ${plan.outCount}コマ (${fmtFinite(plan.outputDurationSec, 3)}s)`)}</text>`,
    `<text x="24" y="78" fill="${p.muted}" font-family="sans-serif" font-size="11">${escapeXml(`残像指数 ${fmtFinite(metrics.ghostingIndex, 1)} / シャッター ${fmtFinite(settings.shutterAngleDeg, 0)}° / コスト ${fmtFinite(metrics.relativeComputeCost, 2)}x`)}</text>`,
    `<rect x="24" y="92" width="180" height="8" rx="2" fill="${p.surface}" /><rect x="24" y="92" width="${fmtCoord(180 * ghostRatio)}" height="8" rx="2" fill="${p.warn}" />`,
    `<rect x="220" y="92" width="180" height="8" rx="2" fill="${p.surface}" /><rect x="220" y="92" width="${fmtCoord(180 * blurRatio)}" height="8" rx="2" fill="${p.interp}" />`,
    `<rect x="416" y="92" width="180" height="8" rx="2" fill="${p.surface}" /><rect x="416" y="92" width="${fmtCoord(180 * costRatio)}" height="8" rx="2" fill="${p.mixed}" />`,
    `<text x="24" y="119" fill="${p.muted}" font-family="sans-serif" font-size="10">${escapeXml(`ケイデンス帯（保持 ${fmtFinite(plan.originalRatio * 100, 1)}% / 補間 ${fmtFinite(plan.interpolatedRatio * 100, 1)}%）`)}</text>`,
    `<rect x="${stripX}" y="${stripY}" width="${stripW}" height="${stripH}" fill="${p.surface}" stroke="${p.border}" stroke-width="1" />`,
    ...rects,
    `<text x="24" y="190" fill="${p.muted}" font-family="sans-serif" font-size="10">${escapeXml("メモ: ")}${safeNote}</text>`,
    `</svg>`,
  ].join("\n");

  return {
    ok: true,
    content: svg,
    filename: "optical-flow-retime-plan.svg",
  };
}
