/**
 * Pure TypeScript 2D Motion Tracking (SAD/NCC Template Matching + Subpixel Parabolic Interpolation),
 * Follow-Target Offset / Timeline Keyframe Baking, and Video Stabilization Engine
 * (Moving Average / Gaussian Smoothing, Camera Lock, Auto-Crop Zoom, FFmpeg vidstab).
 */

import type { EasingKindDto, KeyframePropertyDto, KeyframeSpecDto } from "../../generated/bindings";

export interface RgbaFrame {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
  /** Optional frame timestamp in milliseconds */
  readonly timeMs?: number;
}

export interface TrackingRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type TrackingDirection = "forward" | "backward" | "bidirectional";

export type TrackingMatchMetric = "hybrid" | "ncc" | "sad";

export type TrackingFollowTargetKind = "caption" | "mosaic_blur" | "sticker_image";

export type MotionTrackOverrideMode = "relative_offset" | "absolute_offset";

export interface MotionTrackOverrideKeyframe {
  readonly timeMs: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

export interface MotionTrackManualOverride {
  readonly id: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly mode: MotionTrackOverrideMode;
  readonly keyframes: readonly MotionTrackOverrideKeyframe[];
  readonly featherMs: number;
  readonly enabled: boolean;
  readonly label: string;
}

export interface TrackPoint {
  readonly frameIndex: number;
  readonly timeMs: number;
  /** Top-left X coordinate of tracked box in pixels (subpixel refined) */
  readonly x: number;
  /** Top-left Y coordinate of tracked box in pixels (subpixel refined) */
  readonly y: number;
  /** Center X coordinate of tracked box in pixels */
  readonly centerX: number;
  /** Center Y coordinate of tracked box in pixels */
  readonly centerY: number;
  /** Displacement X in pixels relative to the reference start frame */
  readonly dx: number;
  /** Displacement Y in pixels relative to the reference start frame */
  readonly dy: number;
  /** Match confidence in [0..1] */
  readonly confidence: number;
  /** Normalized Sum of Absolute Differences in [0..1] (lower is better) */
  readonly sad: number;
  /** Normalized Cross-Correlation in [-1..1] (higher is better) */
  readonly ncc: number;
  /** True when confidence fell below minConfidence */
  readonly lost: boolean;
}

export interface TrackRegionOptions {
  /** Frame index where `initialRegion` is anchored (defaults to 0 for forward, last frame for backward) */
  readonly startFrameIndex?: number;
  /** Tracking traversal direction */
  readonly direction?: TrackingDirection;
  /** Local search window radius around previous position in pixels (default 18) */
  readonly searchRadius?: number;
  /** Matching score metric (default "hybrid") */
  readonly metric?: TrackingMatchMetric;
  /** Frame rate used when frames do not carry explicit `timeMs` (default 30) */
  readonly fps?: number;
  /** Apply 3-point parabolic interpolation around best integer peak (default true) */
  readonly subpixelRefinement?: boolean;
  /** Minimum confidence before marking a frame as lost (default 0.35) */
  readonly minConfidence?: number;
  /** Adaptive template blending ratio in [0..0.5]; 0 keeps initial template to prevent drift (default 0) */
  readonly templateAdaptRate?: number;
}

export interface TrackRegionResult {
  readonly points: readonly TrackPoint[];
  readonly initialRegion: TrackingRegion;
  readonly startFrameIndex: number;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly direction: TrackingDirection;
  readonly metric: TrackingMatchMetric;
  readonly averageConfidence: number;
  readonly minConfidence: number;
  readonly lostFrameCount: number;
}

export interface TrackingFollowAttachment {
  readonly targetKind: TrackingFollowTargetKind;
  /** Optional pinned overlay clip ID when targetKind is "sticker_image" or "caption" */
  readonly targetClipId?: string | null;
  /** Horizontal offset from tracked region center in pixels */
  readonly offsetX: number;
  /** Vertical offset from tracked region center in pixels */
  readonly offsetY: number;
  /** Scale multiplier applied to the tracked region box (useful for mosaic/blur padding) */
  readonly scaleMultiplier: number;
  /** Blur radius in pixels when targetKind is "mosaic_blur" */
  readonly blurRadiusPx: number;
  /** Mosaic block size in pixels when targetKind is "mosaic_blur" */
  readonly mosaicBlockPx: number;
  /** Lock horizontal tracking */
  readonly lockX: boolean;
  /** Lock vertical tracking */
  readonly lockY: boolean;
}

export interface FollowTargetPlacement {
  readonly frameIndex: number;
  readonly timeMs: number;
  readonly targetKind: TrackingFollowTargetKind;
  /** Center X of the attached overlay in pixels */
  readonly centerX: number;
  /** Center Y of the attached overlay in pixels */
  readonly centerY: number;
  /** Top-left X of the attached overlay box in pixels */
  readonly boxX: number;
  /** Top-left Y of the attached overlay box in pixels */
  readonly boxY: number;
  /** Overlay width in pixels */
  readonly boxWidth: number;
  /** Overlay height in pixels */
  readonly boxHeight: number;
  /** Normalized pan offset X relative to frame width (compatible with timeline `pan_x`) */
  readonly normalizedPanX: number;
  /** Normalized pan offset Y relative to frame height (compatible with timeline `pan_y`) */
  readonly normalizedPanY: number;
  readonly confidence: number;
}

export interface TrackingKeyframeEntry {
  readonly id: string;
  readonly property: Extract<KeyframePropertyDto, "pan_x" | "pan_y">;
  readonly timeMs: number;
  /** Timeline keyframe value (normalized pan when coordinateSpace="normalized", pixels when "pixel") */
  readonly value: number;
  /** Raw pixel coordinate / displacement corresponding to this keyframe */
  readonly pixelValue: number;
  readonly easing: EasingKindDto;
  readonly frameIndex: number;
  readonly confidence: number;
}

export interface TrackPathToKeyframesOptions {
  /** Frame width in pixels (used for normalized timeline pan conversion) */
  readonly frameWidth: number;
  /** Frame height in pixels (used for normalized timeline pan conversion) */
  readonly frameHeight: number;
  /** Coordinate space for `value` field: "normalized" fits timeline pan_x/pan_y [-2..2] (default) */
  readonly coordinateSpace?: "normalized" | "pixel";
  /** Keyframe easing kind (default "linear") */
  readonly easing?: EasingKindDto;
  /** Keyframe ID prefix (default "track_kf") */
  readonly idPrefix?: string;
  /** Skip frames whose confidence is below this threshold (default 0.25) */
  readonly minConfidence?: number;
  /** Optional simplification tolerance in pixels to prune redundant linear frames (default 0 = keep all) */
  readonly simplifyTolerancePx?: number;
  /** Optional follow-target attachment settings (applies offset and axis locks) */
  readonly attachment?: Partial<TrackingFollowAttachment>;
  /** Reference region size for computing follow-target overlay boxes */
  readonly regionSize?: { readonly width: number; readonly height: number };
  /** Optional non-destructive manual overrides applied over base tracking points */
  readonly manualOverrides?: readonly MotionTrackManualOverride[];
}

export interface BakedTrackingKeyframes {
  readonly positionX: readonly TrackingKeyframeEntry[];
  readonly positionY: readonly TrackingKeyframeEntry[];
  /** Combined timeline-ready KeyframeSpecDto array (pan_x + pan_y) */
  readonly keyframes: readonly KeyframeSpecDto[];
  /** Per-frame overlay placements for captions, mosaic/blur masks, or stickers */
  readonly placements: readonly FollowTargetPlacement[];
  readonly coordinateSpace: "normalized" | "pixel";
  readonly targetKind: TrackingFollowTargetKind;
}

export type StabilizationMode = "perspective" | "translation" | "camera_lock";

export type StabilizationSmoothingKernel = "gaussian" | "moving_average";

export interface CameraMotionSample {
  readonly frameIndex: number;
  readonly timeMs: number;
  /** Cumulative camera horizontal position / shake displacement in pixels */
  readonly x: number;
  /** Cumulative camera vertical position / shake displacement in pixels */
  readonly y: number;
  /** Optional camera roll angle in degrees */
  readonly rotationDeg?: number;
  /** Optional relative zoom factor (1.0 = neutral) */
  readonly scale?: number;
}

export interface StabilizationConfig {
  readonly enabled: boolean;
  /** DaVinci-style stabilization model: perspective / translation / camera_lock */
  readonly mode: StabilizationMode;
  /** Temporal filter kernel */
  readonly smoothingKernel: StabilizationSmoothingKernel;
  /** Smoothing strength [0..100] */
  readonly strength: number;
  /** Lock camera to a steady reference position regardless of drift */
  readonly cameraLock: boolean;
  /** Automatically scale frame to hide black borders caused by stabilization shifts */
  readonly autoCrop: boolean;
  /** Upper bound for auto-crop zoom multiplier [1.0..2.5] */
  readonly maxZoom: number;
  /** Frame width in pixels (used for auto-crop zoom calculation) */
  readonly frameWidth: number;
  /** Frame height in pixels (used for auto-crop zoom calculation) */
  readonly frameHeight: number;
}

export interface StabilizationFrameOffset {
  readonly frameIndex: number;
  readonly timeMs: number;
  readonly rawX: number;
  readonly rawY: number;
  readonly smoothX: number;
  readonly smoothY: number;
  /** Compensation shift X to apply to the frame (smoothX - rawX) in pixels */
  readonly correctionX: number;
  /** Compensation shift Y to apply to the frame (smoothY - rawY) in pixels */
  readonly correctionY: number;
  readonly rawRotationDeg: number;
  readonly smoothRotationDeg: number;
  readonly correctionRotationDeg: number;
}

export interface StabilizationResult {
  readonly config: StabilizationConfig;
  readonly offsets: readonly StabilizationFrameOffset[];
  /** Detrended raw displacement variance (px^2) */
  readonly rawVariance: number;
  /** Detrended stabilized displacement variance (px^2) */
  readonly stabilizedVariance: number;
  /** Variance reduction ratio in percent [0..100] */
  readonly varianceReductionPercent: number;
  /** Frame-to-frame jitter variance before stabilization (px^2) */
  readonly rawJitterVariance: number;
  /** Frame-to-frame jitter variance after stabilization (px^2) */
  readonly stabilizedJitterVariance: number;
  /** Minimum uniform zoom factor >= 1.0 needed to eliminate black borders */
  readonly requiredZoom: number;
  /** Effective zoom factor after applying autoCrop toggle and maxZoom cap */
  readonly appliedZoom: number;
  /** Peak absolute horizontal shift in pixels */
  readonly maxCorrectionX: number;
  /** Peak absolute vertical shift in pixels */
  readonly maxCorrectionY: number;
  /** Peak absolute rotational correction in degrees */
  readonly maxCorrectionRotationDeg: number;
  /** True when requiredZoom exceeds config.maxZoom */
  readonly clippedByMaxZoom: boolean;
  /** FFmpeg pass-1 vidstabdetect filter expression */
  readonly ffmpegDetectFilter: string;
  /** FFmpeg pass-2 vidstabtransform filter expression */
  readonly ffmpegTransformFilter: string;
  /** Combined human-readable 2-pass filter pipeline */
  readonly ffmpegFilterChain: string;
}

export interface FfmpegStabilizationOptions {
  readonly transformsFile?: string;
  readonly includeUnsharp?: boolean;
}

export const FOLLOW_TARGET_DEFAULTS: Readonly<
  Record<
    TrackingFollowTargetKind,
    {
      readonly label: string;
      readonly description: string;
      readonly defaultOffsetX: number;
      readonly defaultOffsetY: number;
      readonly defaultScaleMultiplier: number;
    }
  >
> = {
  caption: {
    label: "テロップ",
    description: "被写体の上部に吹き出し・字幕テロップを追従配置",
    defaultOffsetX: 0,
    defaultOffsetY: -44,
    defaultScaleMultiplier: 1.0,
  },
  mosaic_blur: {
    label: "モザイク・ぼかし",
    description: "人物の顔やナンバープレートにモザイク／ぼかしマスクを追従",
    defaultOffsetX: 0,
    defaultOffsetY: 0,
    defaultScaleMultiplier: 1.15,
  },
  sticker_image: {
    label: "画像・スタンプ",
    description: "ロゴ・アイコン・装飾スタンプを被写体へ自動追従",
    defaultOffsetX: 28,
    defaultOffsetY: -24,
    defaultScaleMultiplier: 1.0,
  },
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function createDefaultFollowAttachment(
  targetKind: TrackingFollowTargetKind = "mosaic_blur",
): TrackingFollowAttachment {
  const preset = FOLLOW_TARGET_DEFAULTS[targetKind];
  return {
    targetKind,
    offsetX: preset.defaultOffsetX,
    offsetY: preset.defaultOffsetY,
    scaleMultiplier: preset.defaultScaleMultiplier,
    blurRadiusPx: 14,
    mosaicBlockPx: 12,
    lockX: false,
    lockY: false,
  };
}

export function normalizeFollowAttachment(
  partial?: Partial<TrackingFollowAttachment>,
): TrackingFollowAttachment {
  const targetKind: TrackingFollowTargetKind =
    partial?.targetKind === "caption" ||
    partial?.targetKind === "mosaic_blur" ||
    partial?.targetKind === "sticker_image"
      ? partial.targetKind
      : "mosaic_blur";
  const base = createDefaultFollowAttachment(targetKind);
  return {
    targetKind,
    targetClipId: partial?.targetClipId ?? null,
    offsetX: clamp(partial?.offsetX ?? base.offsetX, -2000, 2000),
    offsetY: clamp(partial?.offsetY ?? base.offsetY, -2000, 2000),
    scaleMultiplier: clamp(partial?.scaleMultiplier ?? base.scaleMultiplier, 0.2, 4.0),
    blurRadiusPx: clamp(partial?.blurRadiusPx ?? base.blurRadiusPx, 0, 80),
    mosaicBlockPx: Math.round(clamp(partial?.mosaicBlockPx ?? base.mosaicBlockPx, 2, 64)),
    lockX: Boolean(partial?.lockX ?? base.lockX),
    lockY: Boolean(partial?.lockY ?? base.lockY),
  };
}

export function createDefaultStabilizationConfig(): StabilizationConfig {
  return {
    enabled: true,
    mode: "perspective",
    smoothingKernel: "gaussian",
    strength: 65,
    cameraLock: false,
    autoCrop: true,
    maxZoom: 1.25,
    frameWidth: 1920,
    frameHeight: 1080,
  };
}

export function normalizeStabilizationConfig(
  partial?: Partial<StabilizationConfig>,
): StabilizationConfig {
  const defaults = createDefaultStabilizationConfig();
  const mode: StabilizationMode =
    partial?.mode === "perspective" ||
    partial?.mode === "translation" ||
    partial?.mode === "camera_lock"
      ? partial.mode
      : defaults.mode;
  const smoothingKernel: StabilizationSmoothingKernel =
    partial?.smoothingKernel === "moving_average" || partial?.smoothingKernel === "gaussian"
      ? partial.smoothingKernel
      : defaults.smoothingKernel;
  return {
    enabled: partial?.enabled ?? defaults.enabled,
    mode,
    smoothingKernel,
    strength: clamp(partial?.strength ?? defaults.strength, 0, 100),
    cameraLock: partial?.cameraLock ?? (mode === "camera_lock" ? true : defaults.cameraLock),
    autoCrop: partial?.autoCrop ?? defaults.autoCrop,
    maxZoom: clamp(partial?.maxZoom ?? defaults.maxZoom, 1.0, 2.5),
    frameWidth: Math.max(16, Math.round(partial?.frameWidth ?? defaults.frameWidth)),
    frameHeight: Math.max(16, Math.round(partial?.frameHeight ?? defaults.frameHeight)),
  };
}

function clampRegionToFrame(
  region: TrackingRegion,
  frameWidth: number,
  frameHeight: number,
): TrackingRegion {
  const width = Math.max(2, Math.min(frameWidth, Math.round(region.width)));
  const height = Math.max(2, Math.min(frameHeight, Math.round(region.height)));
  const x = Math.round(clamp(region.x, 0, Math.max(0, frameWidth - width)));
  const y = Math.round(clamp(region.y, 0, Math.max(0, frameHeight - height)));
  return { x, y, width, height };
}

interface TemplatePatch {
  readonly width: number;
  readonly height: number;
  /** RGB values flattened in [0..255], length = width * height * 3 */
  readonly rgb: Float32Array;
  readonly mean: number;
  readonly energy: number;
}

function extractTemplatePatch(
  frame: RgbaFrame,
  rx: number,
  ry: number,
  width: number,
  height: number,
): TemplatePatch {
  const count = width * height * 3;
  const rgb = new Float32Array(count);
  let sum = 0;
  let dst = 0;

  for (let py = 0; py < height; py += 1) {
    const sy = ry + py;
    const rowOffset = sy * frame.width;
    for (let px = 0; px < width; px += 1) {
      const srcIdx = (rowOffset + rx + px) * 4;
      const r = frame.data[srcIdx];
      const g = frame.data[srcIdx + 1];
      const b = frame.data[srcIdx + 2];
      rgb[dst] = r;
      rgb[dst + 1] = g;
      rgb[dst + 2] = b;
      sum += r + g + b;
      dst += 3;
    }
  }

  const mean = count > 0 ? sum / count : 0;
  let energy = 0;
  for (let i = 0; i < count; i += 1) {
    const diff = rgb[i] - mean;
    energy += diff * diff;
  }

  return { width, height, rgb, mean, energy };
}

function blendTemplatePatch(
  base: TemplatePatch,
  observed: TemplatePatch,
  adaptRate: number,
): TemplatePatch {
  const rate = clamp(adaptRate, 0, 0.5);
  if (rate <= 0 || base.rgb.length !== observed.rgb.length) {
    return base;
  }
  const count = base.rgb.length;
  const rgb = new Float32Array(count);
  const keep = 1 - rate;
  let sum = 0;
  for (let i = 0; i < count; i += 1) {
    const val = base.rgb[i] * keep + observed.rgb[i] * rate;
    rgb[i] = val;
    sum += val;
  }
  const mean = count > 0 ? sum / count : 0;
  let energy = 0;
  for (let i = 0; i < count; i += 1) {
    const d = rgb[i] - mean;
    energy += d * d;
  }
  return {
    width: base.width,
    height: base.height,
    rgb,
    mean,
    energy,
  };
}

interface CandidateMatchScore {
  readonly score: number;
  readonly sad: number;
  readonly ncc: number;
  readonly confidence: number;
}

function evaluateCandidatePatch(
  frame: RgbaFrame,
  template: TemplatePatch,
  candX: number,
  candY: number,
  metric: TrackingMatchMetric,
): CandidateMatchScore {
  const { width, height, rgb, mean: tplMean, energy: tplEnergy } = template;
  const count = width * height * 3;
  if (count === 0) {
    return { score: 0, sad: 1, ncc: 0, confidence: 0 };
  }

  let absDiffSum = 0;
  let patchSum = 0;
  let patchSqSum = 0;
  let crossSum = 0;
  let tplIdx = 0;

  for (let py = 0; py < height; py += 1) {
    const rowBase = (candY + py) * frame.width + candX;
    for (let px = 0; px < width; px += 1) {
      const srcIdx = (rowBase + px) * 4;
      const r = frame.data[srcIdx];
      const g = frame.data[srcIdx + 1];
      const b = frame.data[srcIdx + 2];

      const tr = rgb[tplIdx];
      const tg = rgb[tplIdx + 1];
      const tb = rgb[tplIdx + 2];
      tplIdx += 3;

      absDiffSum += Math.abs(r - tr) + Math.abs(g - tg) + Math.abs(b - tb);
      patchSum += r + g + b;
      patchSqSum += r * r + g * g + b * b;
      crossSum += r * tr + g * tg + b * tb;
    }
  }

  const normalizedSad = clamp(absDiffSum / (count * 255), 0, 1);
  const sadScore = 1 - normalizedSad;

  const patchMean = patchSum / count;
  const patchEnergy = Math.max(0, patchSqSum - count * patchMean * patchMean);
  const denom = Math.sqrt(tplEnergy * patchEnergy);

  let ncc: number;
  if (denom > 1e-6) {
    const covariance = crossSum - count * tplMean * patchMean;
    ncc = clamp(covariance / denom, -1, 1);
  } else {
    // Low-texture / uniform patch fallback: agree when SAD is close to 0
    ncc = 1 - 2 * normalizedSad;
  }

  const nccScore = clamp((ncc + 1) * 0.5, 0, 1);

  let score: number;
  if (metric === "sad") {
    score = sadScore;
  } else if (metric === "ncc") {
    score = denom > 1e-6 ? nccScore : sadScore;
  } else {
    // Hybrid combines brightness-invariant NCC with absolute appearance SAD
    score = denom > 1e-6 ? 0.65 * nccScore + 0.35 * sadScore : sadScore;
  }

  const confidence = clamp(score, 0, 1);
  return {
    score,
    sad: normalizedSad,
    ncc,
    confidence,
  };
}

/**
 * 3-point parabolic subpixel peak refinement.
 * Given scores (left, center, right) around an integer maximum, returns offset in [-0.5, 0.5].
 */
export function computeParabolicSubpixelOffset(
  leftScore: number,
  centerScore: number,
  rightScore: number,
): number {
  const denom = leftScore - 2 * centerScore + rightScore;
  // Peak must be strictly concave (denom < 0)
  if (!Number.isFinite(denom) || denom >= -1e-9) {
    return 0;
  }
  const delta = (0.5 * (leftScore - rightScore)) / denom;
  if (!Number.isFinite(delta)) {
    return 0;
  }
  return clamp(delta, -0.5, 0.5);
}

interface FrameTrackMatch {
  readonly x: number;
  readonly y: number;
  readonly intX: number;
  readonly intY: number;
  readonly confidence: number;
  readonly sad: number;
  readonly ncc: number;
}

function matchTemplateInSearchWindow(
  frame: RgbaFrame,
  template: TemplatePatch,
  expectedX: number,
  expectedY: number,
  searchRadius: number,
  metric: TrackingMatchMetric,
  subpixelRefinement: boolean,
): FrameTrackMatch {
  const maxX = Math.max(0, frame.width - template.width);
  const maxY = Math.max(0, frame.height - template.height);
  const centerX = Math.round(clamp(expectedX, 0, maxX));
  const centerY = Math.round(clamp(expectedY, 0, maxY));

  const minSearchX = Math.max(0, centerX - searchRadius);
  const maxSearchX = Math.min(maxX, centerX + searchRadius);
  const minSearchY = Math.max(0, centerY - searchRadius);
  const maxSearchY = Math.min(maxY, centerY + searchRadius);

  const gridW = maxSearchX - minSearchX + 1;
  const gridH = maxSearchY - minSearchY + 1;
  const scores = new Float32Array(gridW * gridH);

  let bestScore = -Infinity;
  let bestX = centerX;
  let bestY = centerY;
  let bestMatch: CandidateMatchScore = { score: 0, sad: 1, ncc: 0, confidence: 0 };

  for (let y = minSearchY; y <= maxSearchY; y += 1) {
    const gy = y - minSearchY;
    for (let x = minSearchX; x <= maxSearchX; x += 1) {
      const gx = x - minSearchX;
      const result = evaluateCandidatePatch(frame, template, x, y, metric);
      scores[gy * gridW + gx] = result.score;
      if (result.score > bestScore) {
        bestScore = result.score;
        bestX = x;
        bestY = y;
        bestMatch = result;
      }
    }
  }

  let refinedX = bestX;
  let refinedY = bestY;

  if (subpixelRefinement) {
    const gx = bestX - minSearchX;
    const gy = bestY - minSearchY;
    if (gx > 0 && gx < gridW - 1) {
      const left = scores[gy * gridW + (gx - 1)];
      const center = scores[gy * gridW + gx];
      const right = scores[gy * gridW + (gx + 1)];
      refinedX = clamp(bestX + computeParabolicSubpixelOffset(left, center, right), 0, maxX);
    }
    if (gy > 0 && gy < gridH - 1) {
      const top = scores[(gy - 1) * gridW + gx];
      const center = scores[gy * gridW + gx];
      const bottom = scores[(gy + 1) * gridW + gx];
      refinedY = clamp(bestY + computeParabolicSubpixelOffset(top, center, bottom), 0, maxY);
    }
  }

  return {
    x: roundTo(refinedX, 3),
    y: roundTo(refinedY, 3),
    intX: bestX,
    intY: bestY,
    confidence: roundTo(bestMatch.confidence, 4),
    sad: roundTo(bestMatch.sad, 4),
    ncc: roundTo(bestMatch.ncc, 4),
  };
}

function resolveFrameTimeMs(frame: RgbaFrame, frameIndex: number, fps: number): number {
  if (typeof frame.timeMs === "number" && Number.isFinite(frame.timeMs)) {
    return Math.round(frame.timeMs);
  }
  return Math.round((frameIndex * 1000) / Math.max(1, fps));
}

/**
 * Tracks a rectangular image region across a sequence of RGBA frames using
 * 2D SAD/NCC template matching with parabolic subpixel refinement.
 */
export function trackRegionAcrossFrames(
  frames: readonly RgbaFrame[],
  initialRegion: TrackingRegion,
  options: TrackRegionOptions = {},
): TrackRegionResult {
  const direction: TrackingDirection = options.direction ?? "forward";
  const metric: TrackingMatchMetric = options.metric ?? "hybrid";
  const fps = clamp(options.fps ?? 30, 1, 240);
  const searchRadius = Math.round(clamp(options.searchRadius ?? 18, 2, 128));
  const subpixelRefinement = options.subpixelRefinement ?? true;
  const minConfidence = clamp(options.minConfidence ?? 0.35, 0, 1);
  const templateAdaptRate = clamp(options.templateAdaptRate ?? 0, 0, 0.5);

  if (frames.length === 0) {
    return {
      points: [],
      initialRegion,
      startFrameIndex: 0,
      frameWidth: 0,
      frameHeight: 0,
      direction,
      metric,
      averageConfidence: 0,
      minConfidence: 0,
      lostFrameCount: 0,
    };
  }

  const defaultStart = direction === "backward" ? frames.length - 1 : 0;
  const startFrameIndex = Math.round(
    clamp(options.startFrameIndex ?? defaultStart, 0, frames.length - 1),
  );
  const anchorFrame = frames[startFrameIndex];
  const clampedRegion = clampRegionToFrame(initialRegion, anchorFrame.width, anchorFrame.height);
  const baseTemplate = extractTemplatePatch(
    anchorFrame,
    clampedRegion.x,
    clampedRegion.y,
    clampedRegion.width,
    clampedRegion.height,
  );

  const halfW = clampedRegion.width * 0.5;
  const halfH = clampedRegion.height * 0.5;
  const anchorTimeMs = resolveFrameTimeMs(anchorFrame, startFrameIndex, fps);

  const pointMap = new Map<number, TrackPoint>();
  const anchorPoint: TrackPoint = {
    frameIndex: startFrameIndex,
    timeMs: anchorTimeMs,
    x: clampedRegion.x,
    y: clampedRegion.y,
    centerX: roundTo(clampedRegion.x + halfW, 3),
    centerY: roundTo(clampedRegion.y + halfH, 3),
    dx: 0,
    dy: 0,
    confidence: 1,
    sad: 0,
    ncc: 1,
    lost: false,
  };
  pointMap.set(startFrameIndex, anchorPoint);

  const runPass = (step: 1 | -1) => {
    let activeTemplate = baseTemplate;
    let prevX = clampedRegion.x;
    let prevY = clampedRegion.y;
    let velX = 0;
    let velY = 0;

    for (let idx = startFrameIndex + step; idx >= 0 && idx < frames.length; idx += step) {
      const frame = frames[idx];
      const predictedX = prevX + velX;
      const predictedY = prevY + velY;

      const match = matchTemplateInSearchWindow(
        frame,
        activeTemplate,
        predictedX,
        predictedY,
        searchRadius,
        metric,
        subpixelRefinement,
      );

      const lost = match.confidence < minConfidence;
      const dx = roundTo(match.x - clampedRegion.x, 3);
      const dy = roundTo(match.y - clampedRegion.y, 3);

      pointMap.set(idx, {
        frameIndex: idx,
        timeMs: resolveFrameTimeMs(frame, idx, fps),
        x: match.x,
        y: match.y,
        centerX: roundTo(match.x + halfW, 3),
        centerY: roundTo(match.y + halfH, 3),
        dx,
        dy,
        confidence: match.confidence,
        sad: match.sad,
        ncc: match.ncc,
        lost,
      });

      if (!lost) {
        velX = clamp(match.x - prevX, -searchRadius * 0.6, searchRadius * 0.6);
        velY = clamp(match.y - prevY, -searchRadius * 0.6, searchRadius * 0.6);
        prevX = match.x;
        prevY = match.y;

        if (templateAdaptRate > 0 && match.confidence >= 0.75) {
          const observed = extractTemplatePatch(
            frame,
            match.intX,
            match.intY,
            clampedRegion.width,
            clampedRegion.height,
          );
          activeTemplate = blendTemplatePatch(activeTemplate, observed, templateAdaptRate);
        }
      } else {
        // Damp velocity when target is temporarily occluded
        velX *= 0.25;
        velY *= 0.25;
      }
    }
  };

  if (direction === "forward" || direction === "bidirectional") {
    runPass(1);
  }
  if (direction === "backward" || direction === "bidirectional") {
    runPass(-1);
  }

  const sortedPoints = Array.from(pointMap.values()).sort((a, b) => a.frameIndex - b.frameIndex);

  let confSum = 0;
  let minConf = 1;
  let lostCount = 0;
  for (const pt of sortedPoints) {
    confSum += pt.confidence;
    if (pt.confidence < minConf) minConf = pt.confidence;
    if (pt.lost) lostCount += 1;
  }

  return {
    points: sortedPoints,
    initialRegion: clampedRegion,
    startFrameIndex,
    frameWidth: anchorFrame.width,
    frameHeight: anchorFrame.height,
    direction,
    metric,
    averageConfidence: sortedPoints.length > 0 ? roundTo(confSum / sortedPoints.length, 4) : 0,
    minConfidence: sortedPoints.length > 0 ? roundTo(minConf, 4) : 0,
    lostFrameCount: lostCount,
  };
}

/**
 * Computes overlay placement (box + center + normalized pan) for a caption,
 * mosaic/blur mask, or sticker attached to a tracked point.
 */
export function computeFollowTargetPlacement(
  point: TrackPoint,
  frameWidth: number,
  frameHeight: number,
  attachment: TrackingFollowAttachment,
  regionSize: { readonly width: number; readonly height: number } = { width: 48, height: 48 },
): FollowTargetPlacement {
  const safeW = Math.max(1, frameWidth);
  const safeH = Math.max(1, frameHeight);
  const effectiveDx = attachment.lockX ? 0 : point.dx;
  const effectiveDy = attachment.lockY ? 0 : point.dy;

  const anchorCenterX = point.centerX - point.dx;
  const anchorCenterY = point.centerY - point.dy;
  const centerX = roundTo(anchorCenterX + effectiveDx + attachment.offsetX, 3);
  const centerY = roundTo(anchorCenterY + effectiveDy + attachment.offsetY, 3);

  const boxWidth = roundTo(Math.max(4, regionSize.width * attachment.scaleMultiplier), 2);
  const boxHeight = roundTo(Math.max(4, regionSize.height * attachment.scaleMultiplier), 2);
  const boxX = roundTo(centerX - boxWidth * 0.5, 3);
  const boxY = roundTo(centerY - boxHeight * 0.5, 3);

  const normalizedPanX = roundTo(clamp((effectiveDx + attachment.offsetX) / safeW, -2, 2), 5);
  const normalizedPanY = roundTo(clamp((effectiveDy + attachment.offsetY) / safeH, -2, 2), 5);

  return {
    frameIndex: point.frameIndex,
    timeMs: point.timeMs,
    targetKind: attachment.targetKind,
    centerX,
    centerY,
    boxX,
    boxY,
    boxWidth,
    boxHeight,
    normalizedPanX,
    normalizedPanY,
    confidence: point.confidence,
  };
}

function simplifyTrackPoints(
  points: readonly TrackPoint[],
  tolerancePx: number,
): readonly TrackPoint[] {
  if (tolerancePx <= 0 || points.length <= 2) {
    return points;
  }

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const pair = stack.pop();
    if (!pair) break;
    const [startIdx, endIdx] = pair;
    if (endIdx - startIdx <= 1) continue;

    const a = points[startIdx];
    const b = points[endIdx];
    const spanTime = Math.max(1, b.timeMs - a.timeMs);

    let maxErr = -1;
    let splitIdx = -1;

    for (let i = startIdx + 1; i < endIdx; i += 1) {
      const p = points[i];
      const t = (p.timeMs - a.timeMs) / spanTime;
      const interpX = a.dx + (b.dx - a.dx) * t;
      const interpY = a.dy + (b.dy - a.dy) * t;
      const err = Math.hypot(p.dx - interpX, p.dy - interpY);
      if (err > maxErr) {
        maxErr = err;
        splitIdx = i;
      }
    }

    if (maxErr > tolerancePx && splitIdx > startIdx && splitIdx < endIdx) {
      keep[splitIdx] = 1;
      stack.push([startIdx, splitIdx], [splitIdx, endIdx]);
    }
  }

  return points.filter((_, idx) => keep[idx] === 1);
}

export function normalizeManualOverride(
  partial: Partial<MotionTrackManualOverride> & { readonly id: string },
  maxDurationMs?: number,
): MotionTrackManualOverride {
  const maxTime =
    typeof maxDurationMs === "number" && Number.isFinite(maxDurationMs) && maxDurationMs > 0
      ? maxDurationMs
      : 3_600_000;
  const rawStart = clamp(partial.startMs ?? 0, 0, maxTime);
  const rawEnd = clamp(partial.endMs ?? rawStart, 0, maxTime);
  const startMs = Math.min(rawStart, rawEnd);
  const endMs = Math.max(rawStart, rawEnd);
  const mode: MotionTrackOverrideMode =
    partial.mode === "absolute_offset" ? "absolute_offset" : "relative_offset";
  const keyframes = (partial.keyframes ?? [])
    .filter(
      (kf) =>
        Number.isFinite(kf.timeMs) && Number.isFinite(kf.offsetX) && Number.isFinite(kf.offsetY),
    )
    .map((kf) => ({
      timeMs: clamp(kf.timeMs, startMs, endMs),
      offsetX: clamp(kf.offsetX, -4000, 4000),
      offsetY: clamp(kf.offsetY, -4000, 4000),
    }))
    .sort((a, b) => a.timeMs - b.timeMs);

  return {
    id: partial.id.trim() || `ov_${Math.round(startMs)}_${Math.round(endMs)}`,
    startMs: roundTo(startMs, 2),
    endMs: roundTo(endMs, 2),
    offsetX: roundTo(clamp(partial.offsetX ?? 0, -4000, 4000), 3),
    offsetY: roundTo(clamp(partial.offsetY ?? 0, -4000, 4000), 3),
    mode,
    keyframes,
    featherMs: roundTo(clamp(partial.featherMs ?? 0, 0, Math.max(0, (endMs - startMs) * 0.5)), 2),
    enabled: partial.enabled ?? true,
    label: (partial.label ?? "").trim(),
  };
}

function interpolateTrackPointTs(
  points: readonly TrackPoint[],
  localTimeMs: number,
): TrackPoint | null {
  if (points.length === 0) return null;
  const first = points[0];
  if (points.length === 1 || localTimeMs <= first.timeMs) {
    return { ...first };
  }
  const last = points[points.length - 1];
  if (localTimeMs >= last.timeMs) {
    return { ...last };
  }
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].timeMs < localTimeMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo === 0) return { ...first };
  const a = points[lo - 1];
  const b = points[lo];
  const span = b.timeMs - a.timeMs;
  if (span <= 1e-9) return { ...b };
  const u = clamp((localTimeMs - a.timeMs) / span, 0, 1);
  return {
    frameIndex: a.frameIndex,
    timeMs: localTimeMs,
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    centerX: a.centerX + (b.centerX - a.centerX) * u,
    centerY: a.centerY + (b.centerY - a.centerY) * u,
    dx: a.dx + (b.dx - a.dx) * u,
    dy: a.dy + (b.dy - a.dy) * u,
    confidence: a.confidence + (b.confidence - a.confidence) * u,
    sad: a.sad + (b.sad - a.sad) * u,
    ncc: a.ncc + (b.ncc - a.ncc) * u,
    lost: a.lost && b.lost,
  };
}

function interpolateOverrideKeyframesTs(
  keyframes: readonly MotionTrackOverrideKeyframe[],
  localTimeMs: number,
): { readonly ox: number; readonly oy: number } {
  let prev: MotionTrackOverrideKeyframe | null = null;
  let next: MotionTrackOverrideKeyframe | null = null;
  let minKf: MotionTrackOverrideKeyframe | null = null;
  for (const kf of keyframes) {
    if (!minKf || kf.timeMs < minKf.timeMs) {
      minKf = kf;
    }
    if (kf.timeMs <= localTimeMs && (!prev || kf.timeMs >= prev.timeMs)) {
      prev = kf;
    }
    if (kf.timeMs >= localTimeMs && (!next || kf.timeMs <= next.timeMs)) {
      next = kf;
    }
  }
  if (prev && next) {
    const span = next.timeMs - prev.timeMs;
    if (span <= 1e-9) {
      return { ox: prev.offsetX, oy: prev.offsetY };
    }
    const u = clamp((localTimeMs - prev.timeMs) / span, 0, 1);
    return {
      ox: prev.offsetX + (next.offsetX - prev.offsetX) * u,
      oy: prev.offsetY + (next.offsetY - prev.offsetY) * u,
    };
  }
  if (next) return { ox: next.offsetX, oy: next.offsetY };
  if (prev) return { ox: prev.offsetX, oy: prev.offsetY };
  if (minKf) return { ox: minKf.offsetX, oy: minKf.offsetY };
  return { ox: 0, oy: 0 };
}

/**
 * Evaluates a tracked position at `localTimeMs` by layering independent non-destructive
 * `manualOverrides` on top of immutable automatic tracking `points` (1:1 parity with Rust
 * `evaluate_tracked_position_with_overrides`). Strictly untouched outside `[startMs, endMs]`.
 */
export function evaluateTrackedPositionWithOverrides(
  points: readonly TrackPoint[],
  overrides: readonly MotionTrackManualOverride[],
  localTimeMs: number,
): TrackPoint | null {
  const base = interpolateTrackPointTs(points, localTimeMs);
  if (!base || overrides.length === 0) {
    return base;
  }
  let x = base.x;
  let y = base.y;
  let centerX = base.centerX;
  let centerY = base.centerY;
  let dx = base.dx;
  let dy = base.dy;
  let lost = base.lost;

  for (const ov of overrides) {
    if (!ov.enabled || localTimeMs < ov.startMs || localTimeMs > ov.endMs) {
      continue;
    }
    let weight = 1;
    if (ov.featherMs > 1e-6) {
      const halfSpan = Math.max(0, ov.endMs - ov.startMs) * 0.5;
      const effFeather = Math.min(ov.featherMs, halfSpan);
      if (effFeather > 1e-6) {
        const wIn = clamp((localTimeMs - ov.startMs) / effFeather, 0, 1);
        const wOut = clamp((ov.endMs - localTimeMs) / effFeather, 0, 1);
        weight = Math.min(wIn, wOut);
      }
    }
    if (weight <= 0) continue;

    const { ox, oy } =
      ov.keyframes.length > 0
        ? interpolateOverrideKeyframesTs(ov.keyframes, localTimeMs)
        : { ox: ov.offsetX, oy: ov.offsetY };

    const deltaX = ov.mode === "absolute_offset" ? (ox - dx) * weight : ox * weight;
    const deltaY = ov.mode === "absolute_offset" ? (oy - dy) * weight : oy * weight;
    dx += deltaX;
    dy += deltaY;
    x += deltaX;
    y += deltaY;
    centerX += deltaX;
    centerY += deltaY;
    lost = false;
  }

  return {
    ...base,
    x,
    y,
    centerX,
    centerY,
    dx,
    dy,
    lost,
  };
}

/**
 * Non-destructively evaluates every base track point with `overrides` applied.
 * Never mutates the input `points` array.
 */
export function applyManualOverridesToTrackPoints(
  points: readonly TrackPoint[],
  overrides: readonly MotionTrackManualOverride[],
): readonly TrackPoint[] {
  if (overrides.length === 0 || !overrides.some((ov) => ov.enabled)) {
    return points;
  }
  return points.map((pt) => {
    const evaluated = evaluateTrackedPositionWithOverrides(points, overrides, pt.timeMs);
    return evaluated ? { ...evaluated, frameIndex: pt.frameIndex, timeMs: pt.timeMs } : pt;
  });
}

/**
 * Converts a tracked motion path into timeline-compatible `positionX` / `positionY`
 * keyframe series (`pan_x` / `pan_y` KeyframeSpecDto) plus per-frame follow-target placements.
 */
export function trackPathToKeyframes(
  points: readonly TrackPoint[],
  options: TrackPathToKeyframesOptions,
): BakedTrackingKeyframes {
  const coordinateSpace = options.coordinateSpace ?? "normalized";
  const easing: EasingKindDto = options.easing ?? "linear";
  const idPrefix = options.idPrefix ?? "track_kf";
  const minConfidence = clamp(options.minConfidence ?? 0.25, 0, 1);
  const simplifyTolerancePx = Math.max(0, options.simplifyTolerancePx ?? 0);
  const attachment = normalizeFollowAttachment(options.attachment);
  const safeW = Math.max(1, options.frameWidth);
  const safeH = Math.max(1, options.frameHeight);
  const regionSize = options.regionSize ?? { width: 48, height: 48 };
  const evaluatedPoints =
    options.manualOverrides && options.manualOverrides.length > 0
      ? applyManualOverridesToTrackPoints(points, options.manualOverrides)
      : points;

  const validPoints = evaluatedPoints.filter((pt) => pt.confidence >= minConfidence || !pt.lost);
  const sourcePoints = validPoints.length > 0 ? validPoints : evaluatedPoints;
  const keptPoints = simplifyTrackPoints(sourcePoints, simplifyTolerancePx);

  const positionX: TrackingKeyframeEntry[] = [];
  const positionY: TrackingKeyframeEntry[] = [];
  const keyframes: KeyframeSpecDto[] = [];
  const placements: FollowTargetPlacement[] = [];

  for (const pt of keptPoints) {
    const placement = computeFollowTargetPlacement(pt, safeW, safeH, attachment, regionSize);
    placements.push(placement);

    const pixelDx = roundTo((attachment.lockX ? 0 : pt.dx) + attachment.offsetX, 3);
    const pixelDy = roundTo((attachment.lockY ? 0 : pt.dy) + attachment.offsetY, 3);
    const valueX =
      coordinateSpace === "pixel" ? pixelDx : roundTo(clamp(pixelDx / safeW, -2, 2), 5);
    const valueY =
      coordinateSpace === "pixel" ? pixelDy : roundTo(clamp(pixelDy / safeH, -2, 2), 5);

    const idX = `${idPrefix}_pan_x_${pt.frameIndex}`;
    const idY = `${idPrefix}_pan_y_${pt.frameIndex}`;

    positionX.push({
      id: idX,
      property: "pan_x",
      timeMs: pt.timeMs,
      value: valueX,
      pixelValue: pixelDx,
      easing,
      frameIndex: pt.frameIndex,
      confidence: pt.confidence,
    });

    positionY.push({
      id: idY,
      property: "pan_y",
      timeMs: pt.timeMs,
      value: valueY,
      pixelValue: pixelDy,
      easing,
      frameIndex: pt.frameIndex,
      confidence: pt.confidence,
    });

    keyframes.push(
      {
        id: idX,
        property: "pan_x",
        timeMs: pt.timeMs,
        value: valueX,
        easing,
      },
      {
        id: idY,
        property: "pan_y",
        timeMs: pt.timeMs,
        value: valueY,
        easing,
      },
    );
  }

  return {
    positionX,
    positionY,
    keyframes,
    placements,
    coordinateSpace,
    targetKind: attachment.targetKind,
  };
}

function buildSmoothingWeights(
  radius: number,
  kernel: StabilizationSmoothingKernel,
): readonly number[] {
  const size = radius * 2 + 1;
  const weights = new Array<number>(size);
  if (kernel === "moving_average") {
    const w = 1 / size;
    for (let i = 0; i < size; i += 1) {
      weights[i] = w;
    }
    return weights;
  }

  // Gaussian kernel with sigma proportional to radius
  const sigma = Math.max(0.75, radius * 0.55);
  const invTwoSigmaSq = 1 / (2 * sigma * sigma);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const g = Math.exp(-(i * i) * invTwoSigmaSq);
    weights[i + radius] = g;
    sum += g;
  }
  for (let i = 0; i < size; i += 1) {
    weights[i] /= sum;
  }
  return weights;
}

function reflectIndex(index: number, length: number): number {
  if (length <= 1) return 0;
  let i = index;
  while (i < 0 || i >= length) {
    if (i < 0) i = -i;
    if (i >= length) i = 2 * length - 2 - i;
  }
  return i;
}

function smoothSeries1D(
  values: readonly number[],
  radius: number,
  kernel: StabilizationSmoothingKernel,
): number[] {
  const n = values.length;
  if (n <= 1 || radius <= 0) {
    return [...values];
  }
  const weights = buildSmoothingWeights(radius, kernel);
  const out = new Array<number>(n);

  for (let i = 0; i < n; i += 1) {
    let acc = 0;
    for (let k = -radius; k <= radius; k += 1) {
      const sampleIdx = reflectIndex(i + k, n);
      acc += values[sampleIdx] * weights[k + radius];
    }
    out[i] = acc;
  }
  return out;
}

/**
 * Computes detrended displacement variance (removes linear constant-velocity camera pan
 * so intentional pan does not distort shake variance, while stationary shake equals full variance).
 */
function computeDetrendedVariance1D(values: readonly number[]): number {
  const n = values.length;
  if (n <= 1) return 0;

  let sumT = 0;
  let sumY = 0;
  for (let i = 0; i < n; i += 1) {
    sumT += i;
    sumY += values[i];
  }
  const meanT = sumT / n;
  const meanY = sumY / n;

  let cov = 0;
  let varT = 0;
  for (let i = 0; i < n; i += 1) {
    const dt = i - meanT;
    cov += dt * (values[i] - meanY);
    varT += dt * dt;
  }
  const slope = varT > 1e-9 ? cov / varT : 0;
  const intercept = meanY - slope * meanT;

  let residualSq = 0;
  for (let i = 0; i < n; i += 1) {
    const predicted = intercept + slope * i;
    const err = values[i] - predicted;
    residualSq += err * err;
  }
  return residualSq / n;
}

function computeFrameDeltaVariance1D(values: readonly number[]): number {
  const n = values.length;
  if (n <= 2) return 0;
  const deltas: number[] = [];
  let sum = 0;
  for (let i = 1; i < n; i += 1) {
    const d = values[i] - values[i - 1];
    deltas.push(d);
    sum += d;
  }
  const mean = sum / deltas.length;
  let acc = 0;
  for (const d of deltas) {
    const diff = d - mean;
    acc += diff * diff;
  }
  return acc / deltas.length;
}

function computeRequiredAutoCropZoom(
  frameWidth: number,
  frameHeight: number,
  maxShiftX: number,
  maxShiftY: number,
  maxRotationDeg: number,
): number {
  const safeW = Math.max(16, frameWidth);
  const safeH = Math.max(16, frameHeight);

  // Prevent division by zero even under extreme shake
  const clampedShiftX = Math.min(maxShiftX, safeW * 0.42);
  const clampedShiftY = Math.min(maxShiftY, safeH * 0.42);

  const zoomX = safeW / Math.max(1, safeW - 2 * clampedShiftX);
  const zoomY = safeH / Math.max(1, safeH - 2 * clampedShiftY);
  let zoom = Math.max(1, zoomX, zoomY);

  const absRad = (Math.abs(maxRotationDeg) * Math.PI) / 180;
  if (absRad > 1e-5) {
    const cosA = Math.cos(absRad);
    const sinA = Math.sin(absRad);
    const rotZoomW = cosA + (safeH / safeW) * sinA;
    const rotZoomH = cosA + (safeW / safeH) * sinA;
    zoom *= Math.max(1, rotZoomW, rotZoomH);
  }

  return roundTo(zoom, 4);
}

/**
 * Generates FFmpeg 2-pass vidstabdetect + vidstabtransform filter expressions
 * matching the current stabilization settings.
 */
export function buildFfmpegStabilizationFilters(
  config: StabilizationConfig,
  options: FfmpegStabilizationOptions = {},
): {
  readonly detect: string;
  readonly transform: string;
  readonly chain: string;
} {
  const normalized = normalizeStabilizationConfig(config);
  const transformsFile = options.transformsFile ?? "transforms.trf";
  const isLocked = normalized.cameraLock || normalized.mode === "camera_lock";
  const tripod = isLocked ? 1 : 0;

  const shakiness = Math.round(clamp(3 + (normalized.strength / 100) * 7, 1, 10));
  const smoothingFrames = isLocked
    ? 0
    : Math.round(clamp(2 + (normalized.strength / 100) * 43, 0, 60));
  const optalgo = normalized.smoothingKernel === "gaussian" ? "gauss" : "avg";
  const maxangle = normalized.mode === "translation" ? "0" : "-1";
  const optzoom = normalized.autoCrop ? 2 : 0;
  const zoomPercent = normalized.autoCrop
    ? roundTo((normalized.maxZoom - 1) * 100, 1).toFixed(1)
    : "0.0";

  const detect = `vidstabdetect=shakiness=${shakiness}:accuracy=15:stepsize=6:mincontrast=0.25:tripod=${tripod}:result=${transformsFile}`;
  const baseTransform = `vidstabtransform=input=${transformsFile}:smoothing=${smoothingFrames}:optalgo=${optalgo}:maxshift=-1:maxangle=${maxangle}:crop=black:zoom=${zoomPercent}:optzoom=${optzoom}:interpol=bicubic:tripod=${tripod}`;
  const transform = options.includeUnsharp
    ? `${baseTransform},unsharp=5:5:0.8:3:3:0.4`
    : baseTransform;

  return {
    detect,
    transform,
    chain: `[pass1] ${detect} | [pass2] ${transform}`,
  };
}

/**
 * Computes smoothed camera trajectory, per-frame stabilization offsets,
 * displacement variance reduction (%), minimum auto-crop zoom factor,
 * and FFmpeg vidstab filter expressions.
 */
export function computeStabilizationPath(
  samples: readonly CameraMotionSample[],
  rawConfig?: Partial<StabilizationConfig>,
): StabilizationResult {
  const config = normalizeStabilizationConfig(rawConfig);
  const ffmpeg = buildFfmpegStabilizationFilters(config);

  if (samples.length === 0) {
    return {
      config,
      offsets: [],
      rawVariance: 0,
      stabilizedVariance: 0,
      varianceReductionPercent: 0,
      rawJitterVariance: 0,
      stabilizedJitterVariance: 0,
      requiredZoom: 1,
      appliedZoom: 1,
      maxCorrectionX: 0,
      maxCorrectionY: 0,
      maxCorrectionRotationDeg: 0,
      clippedByMaxZoom: false,
      ffmpegDetectFilter: ffmpeg.detect,
      ffmpegTransformFilter: ffmpeg.transform,
      ffmpegFilterChain: ffmpeg.chain,
    };
  }

  const rawXs = samples.map((s) => s.x);
  const rawYs = samples.map((s) => s.y);
  const rawRots = samples.map((s) => s.rotationDeg ?? 0);

  const effectiveCameraLock = config.cameraLock || config.mode === "camera_lock";
  const strengthRatio = config.enabled ? clamp(config.strength / 100, 0, 1) : 0;

  let smoothXs: number[];
  let smoothYs: number[];
  let smoothRots: number[];

  if (!config.enabled || (strengthRatio <= 0 && !effectiveCameraLock)) {
    smoothXs = [...rawXs];
    smoothYs = [...rawYs];
    smoothRots = [...rawRots];
  } else if (effectiveCameraLock) {
    // Lock camera toward mean reference coordinate so peak auto-crop shift stays minimal
    const meanX = rawXs.reduce((acc, v) => acc + v, 0) / rawXs.length;
    const meanY = rawYs.reduce((acc, v) => acc + v, 0) / rawYs.length;
    const meanRot = rawRots.reduce((acc, v) => acc + v, 0) / rawRots.length;
    // Camera lock engages strongly even at moderate strength sliders
    const lockBlend = config.enabled ? Math.max(0.95, strengthRatio) : 0;
    smoothXs = rawXs.map((v) => v + (meanX - v) * lockBlend);
    smoothYs = rawYs.map((v) => v + (meanY - v) * lockBlend);
    smoothRots =
      config.mode === "translation"
        ? [...rawRots]
        : rawRots.map((v) => v + (meanRot - v) * lockBlend);
  } else {
    // Radius scales smoothly with strength and sequence length
    const maxRadius = Math.max(2, Math.min(24, Math.floor(samples.length * 0.45)));
    const radius = Math.max(1, Math.round(1 + strengthRatio * (maxRadius - 1)));
    const filteredX = smoothSeries1D(rawXs, radius, config.smoothingKernel);
    const filteredY = smoothSeries1D(rawYs, radius, config.smoothingKernel);
    const filteredRot = smoothSeries1D(rawRots, radius, config.smoothingKernel);

    // Second pass at high strength suppresses residual medium-frequency jitter cleanly
    const targetX =
      strengthRatio >= 0.45
        ? smoothSeries1D(filteredX, Math.max(1, Math.round(radius * 0.65)), config.smoothingKernel)
        : filteredX;
    const targetY =
      strengthRatio >= 0.45
        ? smoothSeries1D(filteredY, Math.max(1, Math.round(radius * 0.65)), config.smoothingKernel)
        : filteredY;
    const targetRot =
      strengthRatio >= 0.45
        ? smoothSeries1D(
            filteredRot,
            Math.max(1, Math.round(radius * 0.65)),
            config.smoothingKernel,
          )
        : filteredRot;

    // Nonlinear blend response: mid-to-high strength applies strong smoothing while 0 stays exact raw
    const blend = strengthRatio ** 0.45;
    smoothXs = rawXs.map((v, i) => v + (targetX[i] - v) * blend);
    smoothYs = rawYs.map((v, i) => v + (targetY[i] - v) * blend);
    smoothRots =
      config.mode === "translation"
        ? [...rawRots]
        : rawRots.map((v, i) => v + (targetRot[i] - v) * blend);
  }

  let maxCorrectionX = 0;
  let maxCorrectionY = 0;
  let maxCorrectionRotationDeg = 0;

  const offsets: StabilizationFrameOffset[] = samples.map((sample, i) => {
    const corrX = smoothXs[i] - rawXs[i];
    const corrY = smoothYs[i] - rawYs[i];
    const corrRot = smoothRots[i] - rawRots[i];

    if (Math.abs(corrX) > maxCorrectionX) maxCorrectionX = Math.abs(corrX);
    if (Math.abs(corrY) > maxCorrectionY) maxCorrectionY = Math.abs(corrY);
    if (Math.abs(corrRot) > maxCorrectionRotationDeg) {
      maxCorrectionRotationDeg = Math.abs(corrRot);
    }

    return {
      frameIndex: sample.frameIndex,
      timeMs: sample.timeMs,
      rawX: roundTo(rawXs[i], 3),
      rawY: roundTo(rawYs[i], 3),
      smoothX: roundTo(smoothXs[i], 3),
      smoothY: roundTo(smoothYs[i], 3),
      correctionX: roundTo(corrX, 3),
      correctionY: roundTo(corrY, 3),
      rawRotationDeg: roundTo(rawRots[i], 3),
      smoothRotationDeg: roundTo(smoothRots[i], 3),
      correctionRotationDeg: roundTo(corrRot, 3),
    };
  });

  const rawVariance = computeDetrendedVariance1D(rawXs) + computeDetrendedVariance1D(rawYs);
  const stabilizedVariance =
    computeDetrendedVariance1D(smoothXs) + computeDetrendedVariance1D(smoothYs);

  const varianceReductionPercent =
    rawVariance > 1e-9
      ? roundTo(clamp((1 - stabilizedVariance / rawVariance) * 100, 0, 100), 2)
      : 0;

  const rawJitterVariance = computeFrameDeltaVariance1D(rawXs) + computeFrameDeltaVariance1D(rawYs);
  const stabilizedJitterVariance =
    computeFrameDeltaVariance1D(smoothXs) + computeFrameDeltaVariance1D(smoothYs);

  const requiredZoom = computeRequiredAutoCropZoom(
    config.frameWidth,
    config.frameHeight,
    maxCorrectionX,
    maxCorrectionY,
    config.mode === "translation" ? 0 : maxCorrectionRotationDeg,
  );
  const appliedZoom = config.autoCrop ? roundTo(Math.min(config.maxZoom, requiredZoom), 4) : 1;

  return {
    config,
    offsets,
    rawVariance: roundTo(rawVariance, 4),
    stabilizedVariance: roundTo(stabilizedVariance, 4),
    varianceReductionPercent,
    rawJitterVariance: roundTo(rawJitterVariance, 4),
    stabilizedJitterVariance: roundTo(stabilizedJitterVariance, 4),
    requiredZoom,
    appliedZoom,
    maxCorrectionX: roundTo(maxCorrectionX, 3),
    maxCorrectionY: roundTo(maxCorrectionY, 3),
    maxCorrectionRotationDeg: roundTo(maxCorrectionRotationDeg, 3),
    clippedByMaxZoom: requiredZoom > config.maxZoom,
    ffmpegDetectFilter: ffmpeg.detect,
    ffmpegTransformFilter: ffmpeg.transform,
    ffmpegFilterChain: ffmpeg.chain,
  };
}

/**
 * Generates a deterministic synthetic RGBA frame sequence with a textured target
 * moving smoothly across the canvas — used both for studio live preview and testing.
 */
export function buildSampleTrackingSequence(options?: {
  readonly frameCount?: number;
  readonly width?: number;
  readonly height?: number;
  readonly boxWidth?: number;
  readonly boxHeight?: number;
  readonly startX?: number;
  readonly startY?: number;
  readonly stepX?: number;
  readonly stepY?: number;
  readonly fps?: number;
}): {
  readonly frames: readonly RgbaFrame[];
  readonly initialRegion: TrackingRegion;
  readonly expectedPositions: readonly { readonly x: number; readonly y: number }[];
} {
  const frameCount = Math.max(2, Math.round(options?.frameCount ?? 12));
  const width = Math.max(32, Math.round(options?.width ?? 96));
  const height = Math.max(32, Math.round(options?.height ?? 64));
  const boxWidth = Math.max(6, Math.round(options?.boxWidth ?? 14));
  const boxHeight = Math.max(6, Math.round(options?.boxHeight ?? 14));
  const startX = Math.round(options?.startX ?? 12);
  const startY = Math.round(options?.startY ?? 10);
  const stepX = options?.stepX ?? 3;
  const stepY = options?.stepY ?? 2;
  const fps = options?.fps ?? 30;

  const frames: RgbaFrame[] = [];
  const expectedPositions: Array<{ x: number; y: number }> = [];

  for (let f = 0; f < frameCount; f += 1) {
    const data = new Uint8ClampedArray(width * height * 4);
    // Subtle dark gradient backdrop
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        data[idx] = (22 + (x * 16) / width) | 0;
        data[idx + 1] = (26 + (y * 18) / height) | 0;
        data[idx + 2] = (34 + ((x + y) * 10) / (width + height)) | 0;
        data[idx + 3] = 255;
      }
    }

    const posX = Math.round(clamp(startX + f * stepX, 0, width - boxWidth));
    const posY = Math.round(clamp(startY + f * stepY, 0, height - boxHeight));
    expectedPositions.push({ x: posX, y: posY });

    // Draw high-contrast multi-tone marker pattern inside the tracked subject
    for (let by = 0; by < boxHeight; by += 1) {
      for (let bx = 0; bx < boxWidth; bx += 1) {
        const px = posX + bx;
        const py = posY + by;
        const idx = (py * width + px) * 4;
        const isBorder = bx === 0 || by === 0 || bx === boxWidth - 1 || by === boxHeight - 1;
        const isCross = Math.abs(bx - boxWidth * 0.5) < 1.5 || Math.abs(by - boxHeight * 0.5) < 1.5;
        const quadX = bx < boxWidth * 0.5 ? 0 : 1;
        const quadY = by < boxHeight * 0.5 ? 0 : 1;

        if (isBorder) {
          data[idx] = 245;
          data[idx + 1] = 220;
          data[idx + 2] = 80;
        } else if (isCross) {
          data[idx] = 250;
          data[idx + 1] = 250;
          data[idx + 2] = 250;
        } else if (quadX === 0 && quadY === 0) {
          data[idx] = 230;
          data[idx + 1] = 68;
          data[idx + 2] = 74;
        } else if (quadX === 1 && quadY === 0) {
          data[idx] = 62;
          data[idx + 1] = 170;
          data[idx + 2] = 245;
        } else if (quadX === 0 && quadY === 1) {
          data[idx] = 64;
          data[idx + 1] = 198;
          data[idx + 2] = 128;
        } else {
          data[idx] = 242;
          data[idx + 1] = 148;
          data[idx + 2] = 56;
        }
        data[idx + 3] = 255;
      }
    }

    frames.push({
      width,
      height,
      data,
      timeMs: Math.round((f * 1000) / fps),
    });
  }

  return {
    frames,
    initialRegion: { x: startX, y: startY, width: boxWidth, height: boxHeight },
    expectedPositions,
  };
}

/**
 * Generates a deterministic handheld camera shake trajectory with slow pan + high-frequency jitter.
 */
export function buildSampleCameraShakePath(
  frameCount = 36,
  fps = 30,
): readonly CameraMotionSample[] {
  const count = Math.max(4, Math.round(frameCount));
  const samples: CameraMotionSample[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / Math.max(1, count - 1);
    const gentlePanX = t * 48;
    const gentlePanY = Math.sin(t * Math.PI) * 10;
    const jitterX = Math.sin(i * 1.9) * 14 + Math.cos(i * 3.1) * 7.5;
    const jitterY = Math.cos(i * 2.3) * 11 + Math.sin(i * 3.7) * 6.0;
    const jitterRot = Math.sin(i * 2.1) * 1.4 + Math.cos(i * 3.4) * 0.6;

    samples.push({
      frameIndex: i,
      timeMs: Math.round((i * 1000) / Math.max(1, fps)),
      x: roundTo(gentlePanX + jitterX, 3),
      y: roundTo(gentlePanY + jitterY, 3),
      rotationDeg: roundTo(jitterRot, 3),
      scale: 1,
    });
  }
  return samples;
}

export function isSameTrackingRegion(a: TrackingRegion, b: TrackingRegion): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function isSameFollowAttachment(
  a: TrackingFollowAttachment,
  b: TrackingFollowAttachment,
): boolean {
  return (
    a.targetKind === b.targetKind &&
    (a.targetClipId ?? null) === (b.targetClipId ?? null) &&
    Math.abs(a.offsetX - b.offsetX) <= 1e-6 &&
    Math.abs(a.offsetY - b.offsetY) <= 1e-6 &&
    a.lockX === b.lockX &&
    a.lockY === b.lockY &&
    Math.abs(a.scaleMultiplier - b.scaleMultiplier) <= 1e-6 &&
    Math.abs(a.blurRadiusPx - b.blurRadiusPx) <= 1e-6 &&
    a.mosaicBlockPx === b.mosaicBlockPx
  );
}

export function isSameStabilizationConfig(a: StabilizationConfig, b: StabilizationConfig): boolean {
  return (
    a.enabled === b.enabled &&
    a.mode === b.mode &&
    a.smoothingKernel === b.smoothingKernel &&
    Math.abs(a.strength - b.strength) <= 1e-6 &&
    Math.abs(a.maxZoom - b.maxZoom) <= 1e-6 &&
    a.cameraLock === b.cameraLock &&
    a.autoCrop === b.autoCrop
  );
}

export function isSameManualOverride(
  a: MotionTrackManualOverride,
  b: MotionTrackManualOverride,
): boolean {
  if (
    a.id !== b.id ||
    Math.abs(a.startMs - b.startMs) > 1e-6 ||
    Math.abs(a.endMs - b.endMs) > 1e-6 ||
    Math.abs(a.offsetX - b.offsetX) > 1e-6 ||
    Math.abs(a.offsetY - b.offsetY) > 1e-6 ||
    a.mode !== b.mode ||
    Math.abs(a.featherMs - b.featherMs) > 1e-6 ||
    a.enabled !== b.enabled ||
    a.label !== b.label ||
    a.keyframes.length !== b.keyframes.length
  ) {
    return false;
  }
  for (let i = 0; i < a.keyframes.length; i += 1) {
    const ka = a.keyframes[i];
    const kb = b.keyframes[i];
    if (
      Math.abs(ka.timeMs - kb.timeMs) > 1e-6 ||
      Math.abs(ka.offsetX - kb.offsetX) > 1e-6 ||
      Math.abs(ka.offsetY - kb.offsetY) > 1e-6
    ) {
      return false;
    }
  }
  return true;
}

export function isSameManualOverrideList(
  a: readonly MotionTrackManualOverride[],
  b: readonly MotionTrackManualOverride[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!isSameManualOverride(a[i], b[i])) return false;
  }
  return true;
}

export interface StabilizationCommitTracker {
  shouldEmitCommit: (nextConfig: StabilizationConfig) => boolean;
  markCommitted: (nextConfig: StabilizationConfig) => void;
  syncExternalConfig: (
    externalConfig: StabilizationConfig,
    lastEmittedLiveConfig: StabilizationConfig | null,
  ) => void;
  getLastCommitted: () => StabilizationConfig;
}

/**
 * `PrecisionSlider` のライブ `onChange` 後に同じ値で届く `onCommit` を握り潰さず、
 * 直前コミット済み設定と同値の再解放・再クリックだけを抑止する追跡器。
 */
export function createStabilizationCommitTracker(
  initialConfig: StabilizationConfig,
): StabilizationCommitTracker {
  let lastCommitted = initialConfig;

  return {
    shouldEmitCommit(nextConfig) {
      return !isSameStabilizationConfig(lastCommitted, nextConfig);
    },

    markCommitted(nextConfig) {
      lastCommitted = nextConfig;
    },

    syncExternalConfig(externalConfig, lastEmittedLiveConfig) {
      if (
        lastEmittedLiveConfig &&
        isSameStabilizationConfig(externalConfig, lastEmittedLiveConfig)
      ) {
        return;
      }
      lastCommitted = externalConfig;
    },

    getLastCommitted() {
      return lastCommitted;
    },
  };
}
