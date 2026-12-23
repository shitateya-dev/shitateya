import type { KeyframePropertyDto, KeyframeSpecDto } from "../../generated/bindings";
import {
  clampKeyframePropertyValue,
  evaluateKeyframeSeries,
  getKeyframePropertyMeta,
  isHoldEasing,
  type KeyframeBezierHandles,
  normalizeKeyframesForProperty,
} from "./keyframeCurveMath";
import { DEFAULT_BPM, MAX_BPM, MIN_BPM } from "./timelineMarkersBeat";

export type ExpressionRuleKind = "wiggle" | "loop_out" | "beat_pulse" | "audio_reactive";
export type LoopOutMode = "cycle" | "pingpong" | "offset" | "continue";
export type BeatPulseWaveform = "sine" | "triangle" | "exp" | "square" | "punch";
export type ExpressionBakeFps = 24 | 30 | 60;

export const EXPRESSION_BAKE_FPS_OPTIONS: readonly ExpressionBakeFps[] = [24, 30, 60] as const;
export const DEFAULT_BAKE_FPS: ExpressionBakeFps = 30;
export const MAX_BAKED_KEYFRAMES_PER_PROPERTY = 240;

export const MAX_ENVELOPE_TEXT_BYTES = 64 * 1024;
export const MAX_ENVELOPE_SAMPLES = 4096;

export const MIN_WIGGLE_FREQ_HZ = 0.05;
export const MAX_WIGGLE_FREQ_HZ = 20;
export const MIN_WIGGLE_OCTAVES = 1;
export const MAX_WIGGLE_OCTAVES = 6;
export const MAX_PULSE_MS = 5000;
export const MAX_PHASE_OFFSET_MS = 60_000;
export const MIN_THRESHOLD_DB = -96;
export const MAX_THRESHOLD_DB = 0;

export interface WiggleRule {
  readonly kind: "wiggle";
  readonly freqHz: number;
  readonly amplitude: number;
  readonly octaves: number;
  readonly seed: number;
}

export interface LoopOutRule {
  readonly kind: "loop_out";
  readonly mode: LoopOutMode;
  readonly numKeyframes: number;
}

export interface BeatPulseRule {
  readonly kind: "beat_pulse";
  readonly bpm: number;
  readonly phaseMs: number;
  readonly attackMs: number;
  readonly decayMs: number;
  readonly amplitude: number;
  readonly waveform: BeatPulseWaveform;
  /** Optional timeline-absolute beat/marker timestamps (ms). Converted via clipStartMs. */
  readonly customBeatTimesAbsMs?: readonly number[];
}

export interface AudioReactiveRule {
  readonly kind: "audio_reactive";
  readonly envelopeSamples: readonly number[];
  readonly thresholdDb: number;
  readonly smoothingMs: number;
  readonly attackMs: number;
  readonly releaseMs: number;
  readonly minVal: number;
  readonly maxVal: number;
}

export type ExpressionRule = WiggleRule | LoopOutRule | BeatPulseRule | AudioReactiveRule;

export interface ExpressionRuleEntry {
  readonly property: KeyframePropertyDto;
  readonly rule: ExpressionRule;
  readonly bakeFps: ExpressionBakeFps;
}

export interface ExpressionPresetTemplate {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly defaultProperty: KeyframePropertyDto;
  readonly rule: ExpressionRule;
  readonly bakeFps: ExpressionBakeFps;
}

export interface ExpressionSamplePoint {
  readonly timeMs: number;
  readonly value: number;
}

export interface BakeExpressionParams {
  readonly property: KeyframePropertyDto;
  readonly rule: ExpressionRule;
  readonly clipDurationMs: number;
  readonly clipStartMs?: number;
  readonly baseValue: number;
  readonly baseKeyframes?: readonly KeyframeSpecDto[];
  readonly baseHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>;
  readonly fps?: number;
  readonly hasActiveGaussianBlur?: boolean;
}

export type BakeExpressionResult =
  | {
      readonly ok: true;
      readonly keyframes: KeyframeSpecDto[];
      readonly rawSampleCount: number;
      readonly thinnedCount: number;
      readonly downsampled: boolean;
      readonly warning: string | null;
      readonly sanitizedRule: ExpressionRule;
      readonly swappedAudioBounds: boolean;
      readonly bakeFps: ExpressionBakeFps;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly sanitizedRule: ExpressionRule;
    };

export type EnvelopeSampleParseResult =
  | {
      readonly ok: true;
      readonly samples: number[];
      readonly clampedCount: number;
      readonly ignoredCount: number;
      readonly truncated: boolean;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

/** Deterministic 120 BPM-like demo audio envelope (32 steps over clip duration). */
export const DEMO_AUDIO_ENVELOPE_SAMPLES: readonly number[] = [
  0.04, 0.92, 0.56, 0.22, 0.08, 0.78, 0.41, 0.14, 0.05, 0.98, 0.62, 0.28, 0.1, 0.72, 0.34, 0.12,
  0.04, 0.88, 0.51, 0.2, 0.09, 0.81, 0.44, 0.16, 0.06, 1.0, 0.68, 0.32, 0.14, 0.66, 0.29, 0.07,
] as const;

export function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? normalizeZero(value) : normalizeZero(fallback);
}

export function clampNum(value: number, min: number, max: number, fallback: number): number {
  const safe = finiteOr(value, fallback);
  return normalizeZero(Math.max(min, Math.min(max, safe)));
}

export function clampInt(value: number, min: number, max: number, fallback: number): number {
  const safe = Math.floor(finiteOr(value, fallback));
  return normalizeZero(Math.max(min, Math.min(max, safe)));
}

export function normalizeBakeFps(fps: number | undefined): ExpressionBakeFps {
  if (fps === 24 || fps === 30 || fps === 60) return fps;
  return DEFAULT_BAKE_FPS;
}

export function buildDeterministicExpressionKeyframeId(
  property: KeyframePropertyDto,
  timeMs: number,
): string {
  const safeTime = Math.max(0, Math.round(finiteOr(timeMs, 0)));
  return `kf_expr_${property}_${safeTime}`;
}

export function roundAndClampPropertyValue(property: KeyframePropertyDto, value: number): number {
  const meta = getKeyframePropertyMeta(property);
  const safe = finiteOr(value, meta.defaultValue);
  return normalizeZero(clampKeyframePropertyValue(property, safe));
}

export function getPropertyAmplitudeMax(property: KeyframePropertyDto): number {
  const meta = getKeyframePropertyMeta(property);
  return normalizeZero(Math.max(0.01, meta.max - meta.min));
}

export function createDefaultRuleForKind(
  kind: ExpressionRuleKind,
  property: KeyframePropertyDto,
): ExpressionRule {
  const meta = getKeyframePropertyMeta(property);
  switch (kind) {
    case "wiggle":
      return {
        kind: "wiggle",
        freqHz: 2.5,
        amplitude:
          property === "rotation"
            ? 4
            : property === "opacity"
              ? 0.15
              : property === "blur_radius"
                ? 3
                : property === "zoom"
                  ? 0.08
                  : 0.06,
        octaves: 2,
        seed: 1224,
      };
    case "loop_out":
      return {
        kind: "loop_out",
        mode: "pingpong",
        numKeyframes: 0,
      };
    case "beat_pulse":
      return {
        kind: "beat_pulse",
        bpm: DEFAULT_BPM,
        phaseMs: 0,
        attackMs: 30,
        decayMs: 220,
        amplitude:
          property === "rotation"
            ? 6
            : property === "opacity"
              ? 0.35
              : property === "blur_radius"
                ? 6
                : property === "zoom"
                  ? 0.18
                  : 0.12,
        waveform: "punch",
      };
    case "audio_reactive": {
      const span = meta.max - meta.min;
      const defaultMin =
        property === "zoom"
          ? 1
          : property === "opacity"
            ? 0.35
            : property === "blur_radius"
              ? 0
              : meta.defaultValue;
      const defaultMax =
        property === "zoom"
          ? 1.3
          : property === "opacity"
            ? 1
            : property === "blur_radius"
              ? 8
              : property === "rotation"
                ? 10
                : clampKeyframePropertyValue(property, meta.defaultValue + span * 0.15);
      return {
        kind: "audio_reactive",
        envelopeSamples: [...DEMO_AUDIO_ENVELOPE_SAMPLES],
        thresholdDb: -32,
        smoothingMs: 60,
        attackMs: 25,
        releaseMs: 180,
        minVal: normalizeZero(defaultMin),
        maxVal: normalizeZero(defaultMax),
      };
    }
  }
}

export const BUILTIN_EXPRESSION_PRESETS: readonly ExpressionPresetTemplate[] = [
  {
    id: "handheld_camera",
    name: "手持ちカメラ揺れ",
    description: "自然な低周波の微振動（シード固定で再現可能）",
    defaultProperty: "pan_x",
    rule: { kind: "wiggle", freqHz: 1.8, amplitude: 0.05, octaves: 3, seed: 42 },
    bakeFps: 30,
  },
  {
    id: "logo_heartbeat",
    name: "ロゴ鼓動（120BPM）",
    description: "BGM の拍に合わせてロゴをシャープに弾ませるズーム",
    defaultProperty: "zoom",
    rule: {
      kind: "beat_pulse",
      bpm: 120,
      phaseMs: 0,
      attackMs: 25,
      decayMs: 210,
      amplitude: 0.2,
      waveform: "punch",
    },
    bakeFps: 30,
  },
  {
    id: "bgm_zoom",
    name: "BGM 連動ズーム",
    description: "音声エンベロープのピークに合わせて滑らかに寄る演出",
    defaultProperty: "zoom",
    rule: {
      kind: "audio_reactive",
      envelopeSamples: [...DEMO_AUDIO_ENVELOPE_SAMPLES],
      thresholdDb: -30,
      smoothingMs: 50,
      attackMs: 20,
      releaseMs: 180,
      minVal: 1.0,
      maxVal: 1.32,
    },
    bakeFps: 30,
  },
  {
    id: "infinite_pingpong",
    name: "無限ピンポン",
    description: "既存キーフレーム区間をクリップ終端まで滑らかに往復",
    defaultProperty: "zoom",
    rule: { kind: "loop_out", mode: "pingpong", numKeyframes: 0 },
    bakeFps: 30,
  },
  {
    id: "cycle_rhythm",
    name: "定周期サイクル",
    description: "既存キーフレーム区間を先頭から終端まで繰り返し反復",
    defaultProperty: "rotation",
    rule: { kind: "loop_out", mode: "cycle", numKeyframes: 0 },
    bakeFps: 30,
  },
  {
    id: "micro_flicker",
    name: "ネオン揺らぎ発光",
    description: "不透明度を細かく揺らして有機的な点灯感を演出",
    defaultProperty: "opacity",
    rule: { kind: "wiggle", freqHz: 6.0, amplitude: 0.18, octaves: 2, seed: 777 },
    bakeFps: 30,
  },
] as const;

export function sanitizeAudioReactiveRule(
  rule: AudioReactiveRule,
  property: KeyframePropertyDto,
): { rule: AudioReactiveRule; swappedBounds: boolean } {
  const meta = getKeyframePropertyMeta(property);
  const rawSamples = Array.isArray(rule.envelopeSamples)
    ? rule.envelopeSamples.slice(0, MAX_ENVELOPE_SAMPLES)
    : [];
  const safeSamples = rawSamples.map((v) => clampNum(v, 0, 1, 0));

  const clampedMin = clampKeyframePropertyValue(property, finiteOr(rule.minVal, meta.defaultValue));
  const clampedMax = clampKeyframePropertyValue(property, finiteOr(rule.maxVal, meta.defaultValue));
  const swappedBounds = clampedMin > clampedMax;
  const minVal = normalizeZero(swappedBounds ? clampedMax : clampedMin);
  const maxVal = normalizeZero(swappedBounds ? clampedMin : clampedMax);

  return {
    rule: {
      kind: "audio_reactive",
      envelopeSamples: safeSamples,
      thresholdDb: clampNum(rule.thresholdDb, MIN_THRESHOLD_DB, MAX_THRESHOLD_DB, -32),
      smoothingMs: clampNum(rule.smoothingMs, 0, MAX_PULSE_MS, 0),
      attackMs: clampNum(rule.attackMs, 0, MAX_PULSE_MS, 0),
      releaseMs: clampNum(rule.releaseMs, 0, MAX_PULSE_MS, 0),
      minVal,
      maxVal,
    },
    swappedBounds,
  };
}

export function sanitizeExpressionRule(
  rule: ExpressionRule,
  property: KeyframePropertyDto,
): ExpressionRule {
  switch (rule.kind) {
    case "wiggle":
      return {
        kind: "wiggle",
        freqHz: clampNum(rule.freqHz, MIN_WIGGLE_FREQ_HZ, MAX_WIGGLE_FREQ_HZ, 2.5),
        amplitude: clampNum(rule.amplitude, 0, getPropertyAmplitudeMax(property), 0),
        octaves: clampInt(rule.octaves, MIN_WIGGLE_OCTAVES, MAX_WIGGLE_OCTAVES, 2),
        seed: clampInt(rule.seed, -2_147_483_647, 2_147_483_647, 1224),
      };
    case "loop_out": {
      const validMode: LoopOutMode =
        rule.mode === "cycle" ||
        rule.mode === "pingpong" ||
        rule.mode === "offset" ||
        rule.mode === "continue"
          ? rule.mode
          : "pingpong";
      const safeNum =
        Number.isFinite(rule.numKeyframes) && rule.numKeyframes > 0
          ? Math.floor(rule.numKeyframes)
          : 0;
      return {
        kind: "loop_out",
        mode: validMode,
        numKeyframes: normalizeZero(Math.min(10_000, safeNum)),
      };
    }
    case "beat_pulse": {
      const validWave: BeatPulseWaveform =
        rule.waveform === "sine" ||
        rule.waveform === "triangle" ||
        rule.waveform === "exp" ||
        rule.waveform === "square" ||
        rule.waveform === "punch"
          ? rule.waveform
          : "punch";
      const sanitizedCustom = Array.isArray(rule.customBeatTimesAbsMs)
        ? Array.from(
            new Set(
              rule.customBeatTimesAbsMs
                .filter((t) => Number.isFinite(t) && t >= 0 && t <= 86_400_000)
                .map((t) => normalizeZero(Math.round(t))),
            ),
          )
            .sort((a, b) => a - b)
            .slice(0, 2000)
        : undefined;
      return {
        kind: "beat_pulse",
        bpm: clampNum(rule.bpm, MIN_BPM, MAX_BPM, DEFAULT_BPM),
        phaseMs: clampNum(rule.phaseMs, -MAX_PHASE_OFFSET_MS, MAX_PHASE_OFFSET_MS, 0),
        attackMs: clampNum(rule.attackMs, 0, MAX_PULSE_MS, 30),
        decayMs: clampNum(rule.decayMs, 0, MAX_PULSE_MS, 220),
        amplitude: clampNum(
          rule.amplitude,
          -getPropertyAmplitudeMax(property),
          getPropertyAmplitudeMax(property),
          0,
        ),
        waveform: validWave,
        ...(sanitizedCustom && sanitizedCustom.length > 0
          ? { customBeatTimesAbsMs: sanitizedCustom }
          : {}),
      };
    }
    case "audio_reactive":
      return sanitizeAudioReactiveRule(rule, property).rule;
  }
}

/** Deterministic integer hash -> [-1, 1] gradient. Purely seed-driven. */
function hashGradient1D(lattice: number, seed: number): number {
  let h = (Math.imul(lattice | 0, 374761393) + Math.imul(seed | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  h = h ^ (h >>> 16);
  return (h & 0x7fffffff) / 0x3fffffff - 1;
}

function fadeQuintic(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Deterministic 1D gradient noise in roughly [-1, 1]. */
function gradientNoise1D(x: number, seed: number): number {
  const i0 = Math.floor(x);
  const f = x - i0;
  const g0 = hashGradient1D(i0, seed);
  const g1 = hashGradient1D(i0 + 1, seed);
  const d0 = g0 * f;
  const d1 = g1 * (f - 1);
  const u = fadeQuintic(f);
  // 1D gradient noise max magnitude is 0.5; multiply by 2.0 to normalize near [-1, 1].
  return Math.max(-1, Math.min(1, (d0 + (d1 - d0) * u) * 2.0));
}

export function evaluateWiggle(
  rule: WiggleRule,
  property: KeyframePropertyDto,
  timeMs: number,
  baseValue: number,
): number {
  const safeRule = sanitizeExpressionRule(rule, property) as WiggleRule;
  const safeTimeSec = Math.max(0, finiteOr(timeMs, 0)) / 1000;
  const safeBase = finiteOr(baseValue, getKeyframePropertyMeta(property).defaultValue);

  if (safeRule.amplitude <= 0) {
    return roundAndClampPropertyValue(property, safeBase);
  }

  let total = 0;
  let norm = 0;
  let freq = safeRule.freqHz;
  let gain = 1;
  for (let oct = 0; oct < safeRule.octaves; oct += 1) {
    total += gradientNoise1D(safeTimeSec * freq, safeRule.seed + oct * 1013) * gain;
    norm += gain;
    freq *= 2;
    gain *= 0.5;
  }
  const offset = norm > 0 ? (total / norm) * safeRule.amplitude : 0;
  return roundAndClampPropertyValue(property, safeBase + offset);
}

export function resolveLoopOutSlice<T>(
  nodes: readonly T[],
  requestedNumKeyframes: number,
): readonly T[] | null {
  if (nodes.length < 2) return null;
  const count =
    Number.isFinite(requestedNumKeyframes) && requestedNumKeyframes > 0
      ? Math.floor(requestedNumKeyframes)
      : nodes.length;
  if (count <= 0 || count >= nodes.length) {
    return nodes;
  }
  const effective = Math.max(2, count);
  return nodes.slice(nodes.length - effective);
}

export function evaluateLoopOut(
  rule: LoopOutRule,
  property: KeyframePropertyDto,
  timeMs: number,
  baseKeyframes: readonly KeyframeSpecDto[],
  baseHandlesById: Readonly<Record<string, KeyframeBezierHandles>> | undefined,
  fallbackValue: number,
): number {
  const safeRule = sanitizeExpressionRule(rule, property) as LoopOutRule;
  const safeTime = Math.max(0, finiteOr(timeMs, 0));
  const safeFallback = finiteOr(fallbackValue, getKeyframePropertyMeta(property).defaultValue);
  const nodes = normalizeKeyframesForProperty(baseKeyframes, property, baseHandlesById);
  if (nodes.length < 2) {
    const singleVal = nodes.length === 1 ? nodes[0].value : safeFallback;
    return roundAndClampPropertyValue(property, singleVal);
  }

  // Always preserve segment before/at first keyframe and inside original range.
  const lastNode = nodes[nodes.length - 1];
  if (safeTime <= lastNode.timeMs) {
    const res = evaluateKeyframeSeries(nodes, safeTime, safeFallback);
    return roundAndClampPropertyValue(property, res.value);
  }

  const slice = resolveLoopOutSlice(nodes, safeRule.numKeyframes);
  if (!slice || slice.length < 2) {
    return roundAndClampPropertyValue(property, lastNode.value);
  }

  const startNode = slice[0];
  const endNode = slice[slice.length - 1];
  const loopDur = endNode.timeMs - startNode.timeMs;

  if (loopDur <= 0) {
    return roundAndClampPropertyValue(property, endNode.value);
  }

  const elapsedAfter = safeTime - endNode.timeMs;

  if (safeRule.mode === "continue") {
    const prevNode = nodes[nodes.length - 2];
    const segDt = endNode.timeMs - prevNode.timeMs;
    if (isHoldEasing(prevNode.easing) || segDt <= 0) {
      return roundAndClampPropertyValue(property, endNode.value);
    }
    const probeDt = Math.min(10, segDt * 0.01);
    const vEnd = evaluateKeyframeSeries(nodes, endNode.timeMs, safeFallback).value;
    const vPrev = evaluateKeyframeSeries(nodes, endNode.timeMs - probeDt, safeFallback).value;
    const rawSlopePerMs = probeDt > 0 ? (vEnd - vPrev) / probeDt : 0;
    const safeSlopePerMs = Number.isFinite(rawSlopePerMs)
      ? Math.max(-100, Math.min(100, rawSlopePerMs))
      : 0;
    return roundAndClampPropertyValue(property, vEnd + safeSlopePerMs * elapsedAfter);
  }

  const cyclesFloat = elapsedAfter / loopDur;
  const completedLoops = Math.floor(cyclesFloat);
  const modMs = elapsedAfter - completedLoops * loopDur;

  if (safeRule.mode === "cycle") {
    const sampleTime = startNode.timeMs + modMs;
    const val = evaluateKeyframeSeries(nodes, sampleTime, safeFallback).value;
    return roundAndClampPropertyValue(property, val);
  }

  if (safeRule.mode === "pingpong") {
    // Immediately after endNode (completedLoops=0) goes backwards from endNode -> startNode.
    const isBackward = completedLoops % 2 === 0;
    const sampleTime = isBackward ? endNode.timeMs - modMs : startNode.timeMs + modMs;
    const val = evaluateKeyframeSeries(nodes, sampleTime, safeFallback).value;
    return roundAndClampPropertyValue(property, val);
  }

  // offset mode: accumulate (endValue - startValue) per completed loop + 1
  const deltaPerLoop = endNode.value - startNode.value;
  const sampleTime = startNode.timeMs + modMs;
  const baseSample = evaluateKeyframeSeries(nodes, sampleTime, safeFallback).value;
  const accumulated = baseSample + deltaPerLoop * (completedLoops + 1);
  return roundAndClampPropertyValue(property, accumulated);
}

function shapeBeatPulse(
  deltaMs: number,
  attackMs: number,
  decayMs: number,
  waveform: BeatPulseWaveform,
): number {
  if (deltaMs < 0) return 0;
  const safeAttack = Math.max(0, attackMs);
  const safeDecay = Math.max(0, decayMs);
  const totalWindow = safeAttack + safeDecay;

  if (totalWindow <= 0) {
    return deltaMs === 0 ? 1 : 0;
  }
  if (deltaMs > totalWindow) return 0;

  // Attack phase
  if (safeAttack > 0 && deltaMs < safeAttack) {
    const p = deltaMs / safeAttack;
    if (waveform === "square") return 1;
    if (waveform === "sine") return Math.sin(p * Math.PI * 0.5);
    return p;
  }

  // Decay phase
  if (safeDecay <= 0) return 0;
  const d = (deltaMs - safeAttack) / safeDecay; // 0..1
  if (d >= 1) return 0;

  switch (waveform) {
    case "sine":
      return Math.cos(d * Math.PI * 0.5);
    case "triangle":
      return 1 - d;
    case "square":
      return d < 0.5 ? 1 : 0;
    case "exp":
      return Math.exp(-d * 4.5) * (1 - d);
    case "punch":
      return (1 - d) ** 2.4;
  }
}

export function resolveLocalBeatTimesMs(
  rule: BeatPulseRule,
  clipStartMs: number,
  clipDurationMs: number,
): number[] {
  const safeStart = finiteOr(clipStartMs, 0);
  const safeDur = Math.max(0, finiteOr(clipDurationMs, 0));
  if (safeDur <= 0) return [];

  if (rule.customBeatTimesAbsMs && rule.customBeatTimesAbsMs.length > 0) {
    const locals: number[] = [];
    for (const absMs of rule.customBeatTimesAbsMs) {
      if (!Number.isFinite(absMs)) continue;
      const localMs = normalizeZero(Math.round(absMs + rule.phaseMs - safeStart));
      if (localMs >= 0 && localMs <= safeDur) {
        locals.push(localMs);
      }
    }
    return Array.from(new Set(locals)).sort((a, b) => a - b);
  }

  const bpm = clampNum(rule.bpm, MIN_BPM, MAX_BPM, DEFAULT_BPM);
  const intervalMs = 60_000 / bpm;
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return [];

  const phase = clampNum(rule.phaseMs, -MAX_PHASE_OFFSET_MS, MAX_PHASE_OFFSET_MS, 0);
  const firstIndex = Math.floor(-phase / intervalMs) - 1;
  const lastIndex = Math.ceil((safeDur - phase) / intervalMs) + 1;
  const out: number[] = [];
  const cap = 2000;
  for (let i = firstIndex; i <= lastIndex && out.length < cap; i += 1) {
    const t = phase + i * intervalMs;
    if (t >= 0 && t <= safeDur) {
      out.push(normalizeZero(t));
    }
  }
  return out;
}

export function evaluateBeatPulse(
  rule: BeatPulseRule,
  property: KeyframePropertyDto,
  timeMs: number,
  baseValue: number,
  clipStartMs = 0,
  clipDurationMs = 5000,
): number {
  const safeRule = sanitizeExpressionRule(rule, property) as BeatPulseRule;
  const safeTime = Math.max(0, finiteOr(timeMs, 0));
  const safeBase = finiteOr(baseValue, getKeyframePropertyMeta(property).defaultValue);

  if (safeRule.amplitude === 0) {
    return roundAndClampPropertyValue(property, safeBase);
  }

  const beats = resolveLocalBeatTimesMs(safeRule, clipStartMs, Math.max(clipDurationMs, safeTime));

  // Use maximum pulse across nearby beats so overlapping decay tails stay smooth and bounded.
  let env = 0;
  for (let i = 0; i < beats.length; i += 1) {
    const delta = safeTime - beats[i];
    if (delta < 0) break;
    const p = shapeBeatPulse(delta, safeRule.attackMs, safeRule.decayMs, safeRule.waveform);
    if (p > env) env = p;
  }

  return roundAndClampPropertyValue(property, safeBase + env * safeRule.amplitude);
}

function linearToDb(amp: number): number {
  if (!Number.isFinite(amp) || amp <= 1e-7) return -140;
  return 20 * Math.log10(amp);
}

export function parseAudioEnvelopeText(raw: string): EnvelopeSampleParseResult {
  const text = raw ?? "";
  const byteLen = new TextEncoder().encode(text).length;
  if (byteLen > MAX_ENVELOPE_TEXT_BYTES) {
    return {
      ok: false,
      error: `音声エンベロープデータが上限（${Math.round(MAX_ENVELOPE_TEXT_BYTES / 1024)} KB）を超えています。`,
    };
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: "音声エンベロープの数値列を入力してください（JSON 配列またはカンマ区切り）。",
    };
  }

  let rawValues: unknown[];
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        error: "JSON 配列の形式が不正です（例: [0.1, 0.8, 0.3, 0.0]）。",
      };
    }
    if (!Array.isArray(parsed)) {
      return { ok: false, error: "JSON 配列（[...]）形式で入力してください。" };
    }
    rawValues = parsed;
  } else {
    rawValues = trimmed.split(/[\s,;]+/).filter((token) => token.length > 0);
  }

  let clampedCount = 0;
  let ignoredCount = 0;
  const samples: number[] = [];

  for (const token of rawValues) {
    if (samples.length >= MAX_ENVELOPE_SAMPLES) {
      break;
    }
    const num =
      typeof token === "number"
        ? token
        : typeof token === "string" &&
            /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token.trim())
          ? Number(token.trim())
          : Number.NaN;
    if (!Number.isFinite(num)) {
      ignoredCount += 1;
      continue;
    }
    let norm = normalizeZero(num);
    if (norm < 0) {
      norm = 0;
      clampedCount += 1;
    } else if (norm > 1) {
      norm = 1;
      clampedCount += 1;
    }
    samples.push(norm);
  }

  if (samples.length === 0) {
    return {
      ok: false,
      error: "有効な数値が見つかりません（0〜1 のリニア振幅を 1 件以上入力してください）。",
    };
  }

  const truncated = rawValues.length > MAX_ENVELOPE_SAMPLES;
  return {
    ok: true,
    samples,
    clampedCount,
    ignoredCount,
    truncated,
  };
}

/**
 * Computes the smoothed, thresholded audio-reactive envelope series mapped across [0, durationMs].
 */
export function buildAudioReactiveSeries(
  rule: AudioReactiveRule,
  property: KeyframePropertyDto,
  durationMs: number,
  sampleTimesMs: readonly number[],
): number[] {
  const { rule: safe } = sanitizeAudioReactiveRule(rule, property);
  const safeDur = Math.max(0, finiteOr(durationMs, 0));
  const samples = safe.envelopeSamples;

  if (sampleTimesMs.length === 0) return [];
  if (samples.length === 0) {
    return sampleTimesMs.map(() => roundAndClampPropertyValue(property, safe.minVal));
  }

  // Linearly interpolate raw amplitude mapped evenly across [0, safeDur]
  const sampleRawAt = (tMs: number): number => {
    if (samples.length === 1 || safeDur <= 0) return samples[0];
    const ratio = Math.max(0, Math.min(1, tMs / safeDur));
    const idxFloat = ratio * (samples.length - 1);
    const i0 = Math.floor(idxFloat);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = idxFloat - i0;
    return samples[i0] + (samples[i1] - samples[i0]) * frac;
  };

  // Map amplitude through dB threshold -> normalized [0, 1]
  const thresholdLinear = safe.thresholdDb <= MIN_THRESHOLD_DB ? 0 : 10 ** (safe.thresholdDb / 20);
  const denom = Math.max(1e-6, 1 - thresholdLinear);
  const mapLevel = (rawAmp: number): number => {
    if (!Number.isFinite(rawAmp) || rawAmp <= 0) return 0;
    const db = linearToDb(rawAmp);
    if (!Number.isFinite(db) || db < safe.thresholdDb) return 0;
    return Math.max(0, Math.min(1, (rawAmp - thresholdLinear) / denom));
  };

  let follower = mapLevel(sampleRawAt(sampleTimesMs[0]));
  let smooth = follower;
  const out: number[] = [];

  for (let i = 0; i < sampleTimesMs.length; i += 1) {
    const t = sampleTimesMs[i];
    const prevT = i > 0 ? sampleTimesMs[i - 1] : t;
    const dt = Math.max(0, t - prevT);
    const target = mapLevel(sampleRawAt(t));

    if (i > 0 && dt > 0) {
      const tc = target > follower ? safe.attackMs : safe.releaseMs;
      if (tc <= 0) {
        follower = target;
      } else {
        const alpha = 1 - Math.exp(-dt / tc);
        follower += (target - follower) * alpha;
      }

      if (safe.smoothingMs <= 0) {
        smooth = follower;
      } else {
        const sAlpha = 1 - Math.exp(-dt / safe.smoothingMs);
        smooth += (follower - smooth) * sAlpha;
      }
    } else {
      follower = target;
      smooth = target;
    }

    const mapped = safe.minVal + (safe.maxVal - safe.minVal) * Math.max(0, Math.min(1, smooth));
    out.push(roundAndClampPropertyValue(property, mapped));
  }

  return out;
}

export function evaluateAudioReactive(
  rule: AudioReactiveRule,
  property: KeyframePropertyDto,
  timeMs: number,
  durationMs: number,
): number {
  const safeDur = Math.max(0, finiteOr(durationMs, 0));
  const safeTime = Math.max(0, Math.min(safeDur, finiteOr(timeMs, 0)));
  const stepMs = 1000 / DEFAULT_BAKE_FPS;
  const times: number[] = [];
  if (safeDur <= 0) {
    times.push(0);
  } else {
    for (let t = 0; t < safeTime; t += stepMs) {
      times.push(t);
    }
    times.push(safeTime);
  }
  const values = buildAudioReactiveSeries(rule, property, safeDur, times);
  return values[values.length - 1] ?? roundAndClampPropertyValue(property, rule.minVal);
}

/** Generate uniform sample timeline across [0, durationMs] for preview & baking. */
export function buildSampleTimesMs(durationMs: number, fps: ExpressionBakeFps): number[] {
  const safeDur = Math.max(0, Math.round(finiteOr(durationMs, 0)));
  if (safeDur <= 0) return [];
  const stepMs = 1000 / fps;
  const raw: number[] = [0];
  for (let i = 1; ; i += 1) {
    const t = Math.round(i * stepMs);
    if (t >= safeDur) break;
    if (t > raw[raw.length - 1]) {
      raw.push(t);
    }
  }
  if (raw[raw.length - 1] !== safeDur) {
    raw.push(safeDur);
  }
  return raw;
}

function perpendicularValueError(
  start: ExpressionSamplePoint,
  end: ExpressionSamplePoint,
  point: ExpressionSamplePoint,
): number {
  const spanT = end.timeMs - start.timeMs;
  const interp =
    spanT > 0
      ? start.value + ((end.value - start.value) * (point.timeMs - start.timeMs)) / spanT
      : start.value;
  return Math.abs(point.value - interp);
}

/**
 * Douglas-Peucker simplification with mandatory retention of endpoints and strict local extrema.
 * Guarantees every omitted sample deviates by at most `epsilon` from the linear segment connecting
 * its enclosing kept samples.
 */
export function thinExpressionSamples(
  samples: readonly ExpressionSamplePoint[],
  epsilon: number,
): ExpressionSamplePoint[] {
  if (samples.length <= 2) return [...samples];
  const safeEps = Math.max(0, finiteOr(epsilon, 0));
  const keep = new Uint8Array(samples.length);
  keep[0] = 1;
  keep[samples.length - 1] = 1;

  for (let i = 1; i < samples.length - 1; i += 1) {
    const prev = samples[i - 1].value;
    const curr = samples[i].value;
    const next = samples[i + 1].value;
    if ((curr > prev && curr > next) || (curr < prev && curr < next)) {
      keep[i] = 1;
    }
  }

  const anchors: number[] = [];
  for (let i = 0; i < samples.length; i += 1) {
    if (keep[i] === 1) anchors.push(i);
  }
  const stack: Array<[number, number]> = [];
  for (let a = 0; a < anchors.length - 1; a += 1) {
    stack.push([anchors[a], anchors[a + 1]]);
  }

  while (stack.length > 0) {
    const pair = stack.pop();
    if (!pair) break;
    const [startIdx, endIdx] = pair;
    if (endIdx - startIdx <= 1) continue;

    let maxErr = -1;
    let splitIdx = -1;
    const startPt = samples[startIdx];
    const endPt = samples[endIdx];
    for (let i = startIdx + 1; i < endIdx; i += 1) {
      const err = perpendicularValueError(startPt, endPt, samples[i]);
      if (err > maxErr) {
        maxErr = err;
        splitIdx = i;
      }
    }
    if (maxErr > safeEps && splitIdx > startIdx && splitIdx < endIdx) {
      keep[splitIdx] = 1;
      stack.push([startIdx, splitIdx], [splitIdx, endIdx]);
    }
  }

  const kept: ExpressionSamplePoint[] = [];
  for (let i = 0; i < samples.length; i += 1) {
    if (keep[i] === 1) kept.push(samples[i]);
  }
  return kept;
}

function downsamplePreserveEndpoints(
  samples: readonly ExpressionSamplePoint[],
  maxCount: number,
): ExpressionSamplePoint[] {
  if (samples.length <= maxCount) return [...samples];
  if (maxCount <= 2) return [samples[0], samples[samples.length - 1]];
  const out: ExpressionSamplePoint[] = [];
  const lastIdx = samples.length - 1;
  for (let i = 0; i < maxCount; i += 1) {
    const idx = Math.round((i / (maxCount - 1)) * lastIdx);
    const point = samples[idx];
    if (out.length === 0 || out[out.length - 1].timeMs !== point.timeMs) {
      out.push(point);
    }
  }
  const end = samples[lastIdx];
  if (out[out.length - 1].timeMs !== end.timeMs) {
    out[out.length - 1] = end;
  }
  return out;
}

export function evaluateExpressionSamples(
  params: BakeExpressionParams,
  sampleTimesMs: readonly number[],
): number[] {
  const {
    property,
    rule,
    clipDurationMs,
    clipStartMs = 0,
    baseValue,
    baseKeyframes = [],
    baseHandlesById,
  } = params;

  switch (rule.kind) {
    case "wiggle":
      return sampleTimesMs.map((t) => evaluateWiggle(rule, property, t, baseValue));
    case "loop_out":
      return sampleTimesMs.map((t) =>
        evaluateLoopOut(rule, property, t, baseKeyframes, baseHandlesById, baseValue),
      );
    case "beat_pulse":
      return sampleTimesMs.map((t) =>
        evaluateBeatPulse(rule, property, t, baseValue, clipStartMs, clipDurationMs),
      );
    case "audio_reactive":
      return buildAudioReactiveSeries(rule, property, clipDurationMs, sampleTimesMs);
  }
}

export function bakeExpressionToKeyframes(params: BakeExpressionParams): BakeExpressionResult {
  const {
    property,
    rule,
    clipDurationMs,
    baseKeyframes = [],
    baseHandlesById,
    hasActiveGaussianBlur = true,
  } = params;

  const bakeFps = normalizeBakeFps(params.fps);
  const safeDur = Math.round(finiteOr(clipDurationMs, 0));
  const sanitizedRule = sanitizeExpressionRule(rule, property);
  const swappedAudioBounds =
    rule.kind === "audio_reactive"
      ? sanitizeAudioReactiveRule(rule, property).swappedBounds
      : false;

  if (safeDur <= 0) {
    return {
      ok: false,
      reason: "クリップの尺が 0ms 以下のためキーフレームを生成できません。",
      sanitizedRule,
    };
  }

  if (sanitizedRule.kind === "loop_out") {
    const existingForProp = normalizeKeyframesForProperty(baseKeyframes, property, baseHandlesById);
    if (existingForProp.length < 2) {
      return {
        ok: false,
        reason: "LoopOut を適用するには、対象プロパティに 2 点以上の既存キーフレームが必要です。",
        sanitizedRule,
      };
    }
  }

  const times = buildSampleTimesMs(safeDur, bakeFps);
  // Guarantee beat onset exact times are present for beat_pulse so punchy attacks never skip.
  if (sanitizedRule.kind === "beat_pulse") {
    const beatLocals = resolveLocalBeatTimesMs(sanitizedRule, params.clipStartMs ?? 0, safeDur);
    const merged = new Set<number>(times);
    for (const bt of beatLocals) {
      const rounded = Math.round(bt);
      if (rounded >= 0 && rounded <= safeDur) {
        merged.add(rounded);
      }
    }
    times.length = 0;
    times.push(...Array.from(merged).sort((a, b) => a - b));
  }

  const values = evaluateExpressionSamples(
    { ...params, rule: sanitizedRule, clipDurationMs: safeDur },
    times,
  );
  const rawSamples: ExpressionSamplePoint[] = times.map((timeMs, idx) => ({
    timeMs: normalizeZero(Math.max(0, Math.min(safeDur, Math.round(timeMs)))),
    value: roundAndClampPropertyValue(property, values[idx]),
  }));

  // Deduplicate by timeMs deterministically (keep last value at exact same integer ms).
  const byTime = new Map<number, number>();
  for (const s of rawSamples) {
    byTime.set(s.timeMs, s.value);
  }
  const deduped: ExpressionSamplePoint[] = Array.from(byTime.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([timeMs, value]) => ({ timeMs, value }));

  const meta = getKeyframePropertyMeta(property);
  const epsilon = Math.max(meta.step * 0.1, (meta.max - meta.min) * 0.005);
  let thinned = thinExpressionSamples(deduped, epsilon);

  let downsampled = false;
  if (thinned.length > MAX_BAKED_KEYFRAMES_PER_PROPERTY) {
    thinned = downsamplePreserveEndpoints(thinned, MAX_BAKED_KEYFRAMES_PER_PROPERTY);
    downsampled = true;
  }

  const keyframes: KeyframeSpecDto[] = thinned.map((pt) => ({
    id: buildDeterministicExpressionKeyframeId(property, pt.timeMs),
    property,
    timeMs: pt.timeMs,
    value: pt.value,
    easing: "linear",
  }));

  const warnings: string[] = [];
  if (property === "blur_radius" && !hasActiveGaussianBlur) {
    warnings.push(
      "このクリップには有効なガウスぼかしエフェクトがないため、最終書き出し時はぼかし値が 0 になります。",
    );
  }
  if (swappedAudioBounds) {
    warnings.push("出力最小値が最大値より大きかったため、自動で入れ替えて正規化しました。");
  }
  if (downsampled) {
    warnings.push(
      `長尺のため上限 ${MAX_BAKED_KEYFRAMES_PER_PROPERTY} 点へ均等リサンプリングしました。`,
    );
  }

  return {
    ok: true,
    keyframes,
    rawSampleCount: rawSamples.length,
    thinnedCount: rawSamples.length - keyframes.length,
    downsampled,
    warning: warnings.length > 0 ? warnings.join(" ") : null,
    sanitizedRule,
    swappedAudioBounds,
    bakeFps,
  };
}

/**
 * Rust smooth_zoom.rs-compatible linear evaluator for baked KeyframeSpecDto arrays.
 * Used to verify exact preview/export parity for baked linear series.
 */
export function evaluateLinearKeyframesCompat(
  keyframes: readonly KeyframeSpecDto[],
  property: KeyframePropertyDto,
  timeMs: number,
  fallbackValue: number,
): number {
  const safeTime = Math.max(0, finiteOr(timeMs, 0));
  const filtered = keyframes
    .filter((kf) => kf.property === property)
    .map((kf) => ({
      timeMs: Math.max(0, Math.round(finiteOr(kf.timeMs, 0))),
      value: roundAndClampPropertyValue(
        property,
        finiteOr(kf.value ?? fallbackValue, fallbackValue),
      ),
    }))
    .sort((a, b) => a.timeMs - b.timeMs);

  if (filtered.length === 0) return roundAndClampPropertyValue(property, fallbackValue);
  if (filtered.length === 1 || safeTime <= filtered[0].timeMs) return filtered[0].value;
  if (safeTime >= filtered[filtered.length - 1].timeMs) return filtered[filtered.length - 1].value;

  for (let i = 0; i < filtered.length - 1; i += 1) {
    const k0 = filtered[i];
    const k1 = filtered[i + 1];
    if (safeTime <= k1.timeMs) {
      const dt = k1.timeMs - k0.timeMs;
      if (dt <= 0) return k1.value;
      const t = (safeTime - k0.timeMs) / dt;
      return k0.value + (k1.value - k0.value) * t;
    }
  }
  return filtered[filtered.length - 1].value;
}

export function buildExpressionPreviewSvg(
  samples: readonly ExpressionSamplePoint[],
  width: number,
  height: number,
  minValue: number,
  maxValue: number,
  durationMs: number,
): { path: string; areaPath: string; yMin: number; yMax: number } {
  if (samples.length === 0 || durationMs <= 0 || width <= 0 || height <= 0) {
    return { path: "", areaPath: "", yMin: minValue, yMax: maxValue };
  }

  let dataMin = minValue;
  let dataMax = maxValue;
  for (const s of samples) {
    if (s.value < dataMin) dataMin = s.value;
    if (s.value > dataMax) dataMax = s.value;
  }
  const span = Math.max(1e-4, dataMax - dataMin);
  const pad = span * 0.12;
  const yMin = dataMin - pad;
  const yMax = dataMax + pad;
  const ySpan = Math.max(1e-4, yMax - yMin);

  const coords = samples.map((s) => {
    const x = Math.max(0, Math.min(width, (s.timeMs / durationMs) * width));
    const y = Math.max(0, Math.min(height, height - ((s.value - yMin) / ySpan) * height));
    return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
  });

  const path = coords.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x},${pt.y}`).join(" ");
  const last = coords[coords.length - 1];
  const first = coords[0];
  const areaPath = `${path} L${last.x},${height} L${first.x},${height} Z`;

  return { path, areaPath, yMin, yMax };
}

export function getExpressionRuleKindLabel(kind: ExpressionRuleKind): string {
  switch (kind) {
    case "wiggle":
      return "揺れ";
    case "loop_out":
      return "ループ";
    case "beat_pulse":
      return "ビート";
    case "audio_reactive":
      return "音声";
  }
}

export function getLoopOutModeLabel(mode: LoopOutMode): string {
  switch (mode) {
    case "cycle":
      return "反復";
    case "pingpong":
      return "往復";
    case "offset":
      return "累積";
    case "continue":
      return "継続";
  }
}
