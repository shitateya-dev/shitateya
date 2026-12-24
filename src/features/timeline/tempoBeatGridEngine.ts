/**
 * Pure TypeScript music-time calculation engine for Variable Tempo Map,
 * Time Signature Changes, Swing Beat Grid & Beat-Sync Cue Sheet Studio (Issue #1331).
 *
 * Strictly side-effect free (zero React / DOM / storage / Tauri I/O).
 *
 * Closed-form mathematical contract:
 * - Tempo segments connect consecutive TempoNodes (first node at beatPosition === 0).
 * - `step`: constant BPM = bpm0 -> Δt = Δb * 60 / bpm0; inverse Δb = Δt * bpm0 / 60.
 * - `ramp`: linear BPM(u) = bpm0 + k * u, where k = (bpm1 - bpm0) / Δb, d = bpm1 - bpm0.
 *   Uses `Math.log1p` and `Math.expm1` to prevent catastrophic cancellation when |d / bpm0| is tiny:
 *   - Forward: Δt = 60 * Δb * ln(1 + d / bpm0) / d
 *   - Inverse: u = (bpm0 / k) * expm1(k * t / 60)
 *   Both fall back smoothly to the constant-BPM formula when |d / bpm0| < 1e-12 or |k * t / 60| < 1e-12.
 * - Swing phase resets at EVERY bar head (downbeat) so odd meters (7/8, 3/4, 5/4) never drift.
 *   Disabled (effective 50%, zero shift) for `"1/8T"` (triplet) and `"1/1"` (whole note).
 */

export const PPQ = 480;
export const MIN_BEAT_POSITION = 0;
export const MAX_BEAT_POSITION = 2048;
export const MIN_BPM = 40;
export const MAX_BPM = 240;
export const MAX_TEMPO_NODES = 32;
export const MIN_BAR_NUMBER = 1;
export const MAX_BAR_NUMBER = 512;
export const MAX_TIME_SIGNATURE_NODES = 16;
export const MIN_SWING_PCT = 50;
export const MAX_SWING_PCT = 75;
export const MIN_OFFSET_MS = -5000;
export const MAX_OFFSET_MS = 5000;
export const MIN_DURATION_SEC = 1;
export const MAX_DURATION_SEC = 600;
export const MAX_TEMPO_LABEL_LEN = 48;
export const MAX_TEMPO_ID_LEN = 64;
export const MAX_GRID_TICKS = 16_000;

export const MAX_TEMPO_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_TEMPO_PACK_NODES = 10_000; // JSON AST nodes
export const MAX_TEMPO_JSON_DEPTH = 16;

export const TEMPO_SIMULATION_LABEL = "ローカル設計スタジオ（タイムライン再生自動非連動）";

export const ALLOWED_NUMERATORS = [2, 3, 4, 5, 6, 7] as const;
export const ALLOWED_DENOMINATORS = [4, 8] as const;
export const ALLOWED_SUBDIVISIONS = ["1/1", "1/2", "1/4", "1/8", "1/16", "1/8T"] as const;
export const ALLOWED_FPS_OPTIONS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const;
export const ALLOWED_TRANSITIONS = ["step", "ramp"] as const;

export type TempoTransition = (typeof ALLOWED_TRANSITIONS)[number];
export type TimeSignatureNumerator = (typeof ALLOWED_NUMERATORS)[number];
export type TimeSignatureDenominator = (typeof ALLOWED_DENOMINATORS)[number];
export type GridSubdivision = (typeof ALLOWED_SUBDIVISIONS)[number];
export type TempoFpsOption = (typeof ALLOWED_FPS_OPTIONS)[number];
export type TempoPresetId =
  | "pop_128_steady"
  | "anime_op_halftime"
  | "waltz_accelerando"
  | "lofi_swung_88"
  | "edm_drop_ramp"
  | "odd_meter_7_8"
  | "custom";

export interface TempoNode {
  readonly id: string;
  readonly beatPosition: number; // 0..2048
  readonly bpm: number; // 40..240
  readonly transition: TempoTransition;
  readonly label: string;
  readonly locked: boolean;
}

export interface TimeSignatureNode {
  readonly id: string;
  readonly barNumber: number; // 1..512 integer
  readonly numerator: TimeSignatureNumerator;
  readonly denominator: TimeSignatureDenominator;
  readonly locked: boolean;
}

export interface TempoBeatGridParams {
  readonly presetId: TempoPresetId;
  readonly tempoNodes: readonly TempoNode[];
  readonly timeSignatures: readonly TimeSignatureNode[];
  readonly subdivision: GridSubdivision;
  readonly swingPct: number; // 50..75
  readonly offsetMs: number; // -5000..5000
  readonly durationSec: number; // 1..600
  readonly fps: TempoFpsOption;
  readonly probeTimeSec: number; // 0..durationSec
}

export interface TempoPresetDefinition {
  readonly id: Exclude<TempoPresetId, "custom">;
  readonly labelJa: string;
  readonly descriptionJa: string;
  readonly params: TempoBeatGridParams;
}

export interface BarBeatTick {
  readonly bar: number; // 1-based
  readonly beat: number; // 1-based (in denominator units)
  readonly tick: number; // 0..479 (den=4) or 0..239 (den=8)
  readonly numerator: TimeSignatureNumerator;
  readonly denominator: TimeSignatureDenominator;
}

export interface TempoGridTick {
  readonly index: number;
  readonly beatPosition: number;
  readonly timeSec: number;
  readonly timecode: string;
  readonly frame: number;
  readonly bbt: BarBeatTick;
  readonly bbtLabel: string;
  readonly bpm: number;
  readonly isDownbeat: boolean;
  readonly isQuarterBeat: boolean;
  readonly isSwung: boolean;
}

export interface ProbeSnapResult {
  readonly probeTimeSec: number;
  readonly nearestTick: TempoGridTick | null;
  readonly nearestTimeSec: number;
  readonly nearestBeat: number;
  readonly nearestBbt: BarBeatTick;
  readonly nearestBbtLabel: string;
  readonly nearestFrame: number;
  readonly snapDeltaMs: number; // probeTimeSec - nearestTimeSec (ms)
  readonly isPreroll: boolean;
}

export interface TempoCurveSample {
  readonly timeSec: number;
  readonly beatPosition: number;
  readonly bpm: number;
}

export interface TempoBeatGridMetrics {
  readonly totalBars: number;
  readonly totalTicks: number;
  readonly totalBeatsInWindow: number;
  readonly averageBpm: number; // time-weighted effective BPM
  readonly minBpm: number;
  readonly maxBpm: number;
  readonly effectiveSwingPct: number;
  readonly swingDisabledBySubdivision: boolean;
  readonly snapDeltaMs: number;
  readonly durationSec: number;
  readonly offsetMs: number;
}

export interface TempoBeatGridComputation {
  readonly ticks: readonly TempoGridTick[];
  readonly barDownbeats: readonly TempoGridTick[];
  readonly curveSamples: readonly TempoCurveSample[];
  readonly probeSnap: ProbeSnapResult;
  readonly metrics: TempoBeatGridMetrics;
}

export interface StrictJsonScanLimits {
  readonly maxBytes?: number;
  readonly maxNodes?: number;
  readonly maxDepth?: number;
  readonly allowQuarantinedKey?: boolean;
}

export interface StrictJsonScanResult {
  readonly ok: boolean;
  readonly byteLength: number;
  readonly nodeCount: number;
  readonly maxDepth: number;
  readonly error: string | null;
}

export interface ValidationResult<T> {
  readonly ok: boolean;
  readonly value: T | null;
  readonly error: string | null;
}

export interface TempoSvgPalette {
  readonly bg: string;
  readonly panel: string;
  readonly grid: string;
  readonly barLine: string;
  readonly beatLine: string;
  readonly textPrimary: string;
  readonly textMuted: string;
  readonly curve: string;
  readonly curveFill: string;
  readonly nodeStep: string;
  readonly nodeRamp: string;
  readonly probe: string;
}

// ---------------------------------------------------------------------------
// Core numeric & UTF-8 helpers
// ---------------------------------------------------------------------------

export const POLLUTED_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
]);

const EPS = 1e-9;
const TAYLOR_EPS = 1e-12;

export function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function normalizeFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return normalizeZero(fallback);
  return normalizeZero(value);
}

export function clampFinite(value: number, min: number, max: number, fallback = min): number {
  if (!Number.isFinite(value)) return normalizeZero(fallback);
  if (value < min) return normalizeZero(min);
  if (value > max) return normalizeZero(max);
  return normalizeZero(value);
}

export function formatFiniteOrDash(value: number, digits = 2): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const rounded = normalizeZero(Number(value.toFixed(digits)));
  return rounded.toFixed(digits);
}

export function getUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

export function getRationalFps(fps: TempoFpsOption): number {
  if (fps === 23.976) return 24000 / 1001;
  if (fps === 29.97) return 30000 / 1001;
  if (fps === 59.94) return 60000 / 1001;
  return fps;
}

export function timeSecToFrame(timeSec: number, fps: TempoFpsOption): number {
  const safe = normalizeFiniteNumber(timeSec, 0);
  const r = getRationalFps(fps);
  return normalizeZero(Math.round(safe * r));
}

export function frameToTimeSec(frame: number, fps: TempoFpsOption): number {
  const safe = normalizeFiniteNumber(frame, 0);
  const r = getRationalFps(fps);
  return normalizeZero(safe / r);
}

export function formatTimeMsMmSsMmm(timeSec: number): string {
  if (!Number.isFinite(timeSec)) return "—";
  const negative = timeSec < 0;
  const absMs = Math.round(Math.abs(timeSec) * 1000);
  const minutes = Math.floor(absMs / 60_000);
  const seconds = Math.floor((absMs % 60_000) / 1000);
  const ms = absMs % 1000;
  const sign = negative && absMs > 0 ? "-" : "";
  return `${sign}${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

export function formatBbtLabel(bbt: BarBeatTick): string {
  return `${bbt.bar}:${bbt.beat}:${String(bbt.tick).padStart(3, "0")}`;
}

export function hasControlOrLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0xfeff) {
      return true;
    }
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= str.length) return true;
      const low = str.charCodeAt(i + 1);
      if (low < 0xdc00 || low > 0xdfff) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function getSubdivisionStepBeats(subdivision: GridSubdivision): number {
  switch (subdivision) {
    case "1/1":
      return 4;
    case "1/2":
      return 2;
    case "1/4":
      return 1;
    case "1/8":
      return 0.5;
    case "1/16":
      return 0.25;
    case "1/8T":
      return 1 / 3;
  }
}

export function isSwingDisabledForSubdivision(subdivision: GridSubdivision): boolean {
  return subdivision === "1/8T" || subdivision === "1/1";
}

export function getEffectiveSwingPct(swingPct: number, subdivision: GridSubdivision): number {
  if (isSwingDisabledForSubdivision(subdivision)) return 50;
  return clampFinite(swingPct, MIN_SWING_PCT, MAX_SWING_PCT, 50);
}

export function getBeatsPerBar(
  numerator: TimeSignatureNumerator,
  denominator: TimeSignatureDenominator,
): number {
  return numerator * (4 / denominator);
}

export function getTicksPerDisplayBeat(denominator: TimeSignatureDenominator): number {
  return denominator === 8 ? PPQ / 2 : PPQ;
}

// ---------------------------------------------------------------------------
// 6 Music Arrangement Presets
// ---------------------------------------------------------------------------

export const TEMPO_PRESETS: readonly TempoPresetDefinition[] = [
  {
    id: "pop_128_steady",
    labelJa: "ポップ定番 128",
    descriptionJa: "128 BPM・4/4 一定の標準グリッド",
    params: {
      presetId: "pop_128_steady",
      tempoNodes: [
        {
          id: "tn_0",
          beatPosition: 0,
          bpm: 128,
          transition: "step",
          label: "イントロ",
          locked: false,
        },
      ],
      timeSignatures: [{ id: "ts_1", barNumber: 1, numerator: 4, denominator: 4, locked: false }],
      subdivision: "1/8",
      swingPct: 50,
      offsetMs: 0,
      durationSec: 30,
      fps: 30,
      probeTimeSec: 2.0,
    },
  },
  {
    id: "anime_op_halftime",
    labelJa: "アニメOP ハーフタイム",
    descriptionJa: "176 BPM からサビ前で 88 BPM へ瞬間切替",
    params: {
      presetId: "anime_op_halftime",
      tempoNodes: [
        {
          id: "tn_0",
          beatPosition: 0,
          bpm: 176,
          transition: "step",
          label: "Aメロ疾走",
          locked: false,
        },
        {
          id: "tn_1",
          beatPosition: 16,
          bpm: 88,
          transition: "step",
          label: "サビ前ハーフ",
          locked: false,
        },
        {
          id: "tn_2",
          beatPosition: 24,
          bpm: 176,
          transition: "step",
          label: "サビ突入",
          locked: false,
        },
      ],
      timeSignatures: [{ id: "ts_1", barNumber: 1, numerator: 4, denominator: 4, locked: false }],
      subdivision: "1/8",
      swingPct: 50,
      offsetMs: 0,
      durationSec: 30,
      fps: 24,
      probeTimeSec: 6.0,
    },
  },
  {
    id: "waltz_accelerando",
    labelJa: "ワルツ加速 3/4",
    descriptionJa: "3/4 拍子で 110→144 BPM へ連続加速ランプ",
    params: {
      presetId: "waltz_accelerando",
      tempoNodes: [
        {
          id: "tn_0",
          beatPosition: 0,
          bpm: 110,
          transition: "ramp",
          label: "開始加速",
          locked: false,
        },
        {
          id: "tn_1",
          beatPosition: 24,
          bpm: 144,
          transition: "step",
          label: "頂点到達",
          locked: false,
        },
      ],
      timeSignatures: [{ id: "ts_1", barNumber: 1, numerator: 3, denominator: 4, locked: false }],
      subdivision: "1/4",
      swingPct: 50,
      offsetMs: 0,
      durationSec: 30,
      fps: 24,
      probeTimeSec: 5.5,
    },
  },
  {
    id: "lofi_swung_88",
    labelJa: "ローファイ 88 スウィング",
    descriptionJa: "88 BPM・4/4・1/8 分割・スウィング 62%",
    params: {
      presetId: "lofi_swung_88",
      tempoNodes: [
        {
          id: "tn_0",
          beatPosition: 0,
          bpm: 88,
          transition: "step",
          label: "チルビート",
          locked: false,
        },
      ],
      timeSignatures: [{ id: "ts_1", barNumber: 1, numerator: 4, denominator: 4, locked: false }],
      subdivision: "1/8",
      swingPct: 62,
      offsetMs: 0,
      durationSec: 30,
      fps: 30,
      probeTimeSec: 1.8,
    },
  },
  {
    id: "edm_drop_ramp",
    labelJa: "EDM ドロップ加速",
    descriptionJa: "124→140 BPM ビルドアップ加速＆ドロップ固定",
    params: {
      presetId: "edm_drop_ramp",
      tempoNodes: [
        {
          id: "tn_0",
          beatPosition: 0,
          bpm: 124,
          transition: "ramp",
          label: "ビルド開始",
          locked: false,
        },
        {
          id: "tn_1",
          beatPosition: 16,
          bpm: 140,
          transition: "step",
          label: "ドロップ",
          locked: false,
        },
      ],
      timeSignatures: [{ id: "ts_1", barNumber: 1, numerator: 4, denominator: 4, locked: false }],
      subdivision: "1/16",
      swingPct: 50,
      offsetMs: 0,
      durationSec: 30,
      fps: 60,
      probeTimeSec: 7.3,
    },
  },
  {
    id: "odd_meter_7_8",
    labelJa: "変拍子 7/8→4/4",
    descriptionJa: "132 BPM で 7/8→4/4→5/4 拍子展開",
    params: {
      presetId: "odd_meter_7_8",
      tempoNodes: [
        {
          id: "tn_0",
          beatPosition: 0,
          bpm: 132,
          transition: "step",
          label: "メインテーマ",
          locked: false,
        },
      ],
      timeSignatures: [
        { id: "ts_1", barNumber: 1, numerator: 7, denominator: 8, locked: false },
        { id: "ts_2", barNumber: 5, numerator: 4, denominator: 4, locked: false },
        { id: "ts_3", barNumber: 9, numerator: 5, denominator: 4, locked: false },
      ],
      subdivision: "1/8",
      swingPct: 50,
      offsetMs: 0,
      durationSec: 30,
      fps: 29.97,
      probeTimeSec: 4.5,
    },
  },
];

export function cloneTempoParams(params: TempoBeatGridParams): TempoBeatGridParams {
  return {
    presetId: params.presetId,
    tempoNodes: params.tempoNodes.map((n) => ({ ...n })),
    timeSignatures: params.timeSignatures.map((t) => ({ ...t })),
    subdivision: params.subdivision,
    swingPct: normalizeZero(params.swingPct),
    offsetMs: normalizeZero(params.offsetMs),
    durationSec: normalizeZero(params.durationSec),
    fps: params.fps,
    probeTimeSec: normalizeZero(params.probeTimeSec),
  };
}

export function getTempoPreset(id: Exclude<TempoPresetId, "custom">): TempoPresetDefinition {
  return TEMPO_PRESETS.find((p) => p.id === id) ?? TEMPO_PRESETS[0];
}

export function createDefaultTempoParams(): TempoBeatGridParams {
  return cloneTempoParams(TEMPO_PRESETS[0].params);
}

export function tempoParamsEqual(a: TempoBeatGridParams, b: TempoBeatGridParams): boolean {
  if (
    a.presetId !== b.presetId ||
    a.subdivision !== b.subdivision ||
    normalizeZero(a.swingPct) !== normalizeZero(b.swingPct) ||
    normalizeZero(a.offsetMs) !== normalizeZero(b.offsetMs) ||
    normalizeZero(a.durationSec) !== normalizeZero(b.durationSec) ||
    a.fps !== b.fps ||
    normalizeZero(a.probeTimeSec) !== normalizeZero(b.probeTimeSec) ||
    a.tempoNodes.length !== b.tempoNodes.length ||
    a.timeSignatures.length !== b.timeSignatures.length
  ) {
    return false;
  }
  for (let i = 0; i < a.tempoNodes.length; i += 1) {
    const x = a.tempoNodes[i];
    const y = b.tempoNodes[i];
    if (
      x.id !== y.id ||
      normalizeZero(x.beatPosition) !== normalizeZero(y.beatPosition) ||
      normalizeZero(x.bpm) !== normalizeZero(y.bpm) ||
      x.transition !== y.transition ||
      x.label !== y.label ||
      x.locked !== y.locked
    ) {
      return false;
    }
  }
  for (let i = 0; i < a.timeSignatures.length; i += 1) {
    const x = a.timeSignatures[i];
    const y = b.timeSignatures[i];
    if (
      x.id !== y.id ||
      x.barNumber !== y.barNumber ||
      x.numerator !== y.numerator ||
      x.denominator !== y.denominator ||
      x.locked !== y.locked
    ) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Strict domain validators
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const ALLOWED_TEMPO_NODE_KEYS = new Set([
  "id",
  "beatPosition",
  "bpm",
  "transition",
  "label",
  "locked",
]);
const ALLOWED_TIME_SIG_KEYS = new Set(["id", "barNumber", "numerator", "denominator", "locked"]);
const ALLOWED_PARAMS_KEYS = new Set([
  "presetId",
  "tempoNodes",
  "timeSignatures",
  "subdivision",
  "swingPct",
  "offsetMs",
  "durationSec",
  "fps",
  "probeTimeSec",
]);

const ALLOWED_PRESET_IDS = new Set<string>([...TEMPO_PRESETS.map((p) => p.id), "custom"]);

export function validateTempoNodes(raw: unknown): ValidationResult<TempoNode[]> {
  if (!Array.isArray(raw)) {
    return { ok: false, value: null, error: "テンポノード一覧は配列である必要があります。" };
  }
  if (raw.length < 1 || raw.length > MAX_TEMPO_NODES) {
    return {
      ok: false,
      value: null,
      error: `テンポノード数は 1〜${MAX_TEMPO_NODES} 件の範囲である必要があります。`,
    };
  }
  const seenIds = new Set<string>();
  const out: TempoNode[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainRecord(item)) {
      return { ok: false, value: null, error: `テンポノード #${i + 1} が不正な形式です。` };
    }
    for (const k of Object.keys(item)) {
      if (!ALLOWED_TEMPO_NODE_KEYS.has(k)) {
        return { ok: false, value: null, error: `テンポノードに未知の項目 (${k}) があります。` };
      }
    }
    if (
      !Object.hasOwn(item, "id") ||
      !Object.hasOwn(item, "beatPosition") ||
      !Object.hasOwn(item, "bpm") ||
      !Object.hasOwn(item, "transition") ||
      !Object.hasOwn(item, "label") ||
      !Object.hasOwn(item, "locked")
    ) {
      return {
        ok: false,
        value: null,
        error: `テンポノード #${i + 1} の必須項目が不足しています。`,
      };
    }
    if (typeof item.id !== "string" || item.id.length === 0 || item.id.length > MAX_TEMPO_ID_LEN) {
      return { ok: false, value: null, error: `テンポノード #${i + 1} の ID が不正です。` };
    }
    if (hasControlOrLoneSurrogate(item.id) || item.id.trim().length === 0) {
      return {
        ok: false,
        value: null,
        error: `テンポノード #${i + 1} の ID に無効文字が含まれます。`,
      };
    }
    if (seenIds.has(item.id)) {
      return { ok: false, value: null, error: `テンポノード ID (${item.id}) が重複しています。` };
    }
    seenIds.add(item.id);

    if (typeof item.beatPosition !== "number" || !Number.isFinite(item.beatPosition)) {
      return {
        ok: false,
        value: null,
        error: `テンポノード #${i + 1} の拍位置が有限数値ではありません。`,
      };
    }
    const beatPosition = normalizeZero(item.beatPosition);
    if (beatPosition < MIN_BEAT_POSITION || beatPosition > MAX_BEAT_POSITION) {
      return {
        ok: false,
        value: null,
        error: `テンポノードの拍位置は ${MIN_BEAT_POSITION}〜${MAX_BEAT_POSITION} の範囲で指定してください。`,
      };
    }
    if (i === 0 && beatPosition !== 0) {
      return {
        ok: false,
        value: null,
        error: "先頭のテンポノードは拍位置 0 である必要があります。",
      };
    }
    if (i > 0 && beatPosition <= out[i - 1].beatPosition) {
      return {
        ok: false,
        value: null,
        error: "テンポノードの拍位置は重複せず厳密昇順である必要があります。",
      };
    }

    if (typeof item.bpm !== "number" || !Number.isFinite(item.bpm)) {
      return {
        ok: false,
        value: null,
        error: `テンポノード #${i + 1} の BPM が有限数値ではありません。`,
      };
    }
    const bpm = normalizeZero(item.bpm);
    if (bpm < MIN_BPM || bpm > MAX_BPM) {
      return {
        ok: false,
        value: null,
        error: `BPM は ${MIN_BPM}〜${MAX_BPM} の範囲で指定してください。`,
      };
    }

    if (item.transition !== "step" && item.transition !== "ramp") {
      return { ok: false, value: null, error: `テンポノード #${i + 1} の遷移種別が不正です。` };
    }

    if (typeof item.label !== "string") {
      return {
        ok: false,
        value: null,
        error: `テンポノード #${i + 1} のラベルは文字列である必要があります。`,
      };
    }
    if (hasControlOrLoneSurrogate(item.label)) {
      return {
        ok: false,
        value: null,
        error: `テンポノード #${i + 1} のラベルに制御文字または孤立サロゲートが含まれます。`,
      };
    }
    const trimmedLabel = item.label.trim();
    if (trimmedLabel.length > MAX_TEMPO_LABEL_LEN) {
      return {
        ok: false,
        value: null,
        error: `テンポノードのラベルは ${MAX_TEMPO_LABEL_LEN} 文字以内で指定してください。`,
      };
    }

    if (typeof item.locked !== "boolean") {
      return {
        ok: false,
        value: null,
        error: `テンポノード #${i + 1} の locked が真偽値ではありません。`,
      };
    }

    out.push({
      id: item.id,
      beatPosition,
      bpm,
      transition: item.transition,
      label: trimmedLabel,
      locked: item.locked,
    });
  }
  return { ok: true, value: out, error: null };
}

export function validateTimeSignatures(raw: unknown): ValidationResult<TimeSignatureNode[]> {
  if (!Array.isArray(raw)) {
    return { ok: false, value: null, error: "拍子変更一覧は配列である必要があります。" };
  }
  if (raw.length < 1 || raw.length > MAX_TIME_SIGNATURE_NODES) {
    return {
      ok: false,
      value: null,
      error: `拍子変更数は 1〜${MAX_TIME_SIGNATURE_NODES} 件の範囲である必要があります。`,
    };
  }
  const seenIds = new Set<string>();
  const out: TimeSignatureNode[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainRecord(item)) {
      return { ok: false, value: null, error: `拍子変更 #${i + 1} が不正な形式です。` };
    }
    for (const k of Object.keys(item)) {
      if (!ALLOWED_TIME_SIG_KEYS.has(k)) {
        return { ok: false, value: null, error: `拍子変更に未知の項目 (${k}) があります。` };
      }
    }
    if (
      !Object.hasOwn(item, "id") ||
      !Object.hasOwn(item, "barNumber") ||
      !Object.hasOwn(item, "numerator") ||
      !Object.hasOwn(item, "denominator") ||
      !Object.hasOwn(item, "locked")
    ) {
      return { ok: false, value: null, error: `拍子変更 #${i + 1} の必須項目が不足しています。` };
    }
    if (typeof item.id !== "string" || item.id.length === 0 || item.id.length > MAX_TEMPO_ID_LEN) {
      return { ok: false, value: null, error: `拍子変更 #${i + 1} の ID が不正です。` };
    }
    if (hasControlOrLoneSurrogate(item.id) || item.id.trim().length === 0) {
      return { ok: false, value: null, error: `拍子変更 #${i + 1} の ID に無効文字が含まれます。` };
    }
    if (seenIds.has(item.id)) {
      return { ok: false, value: null, error: `拍子変更 ID (${item.id}) が重複しています。` };
    }
    seenIds.add(item.id);

    if (
      typeof item.barNumber !== "number" ||
      !Number.isFinite(item.barNumber) ||
      !Number.isInteger(item.barNumber)
    ) {
      return {
        ok: false,
        value: null,
        error: `拍子変更 #${i + 1} の小節番号は整数である必要があります。`,
      };
    }
    const barNumber = normalizeZero(item.barNumber);
    if (barNumber < MIN_BAR_NUMBER || barNumber > MAX_BAR_NUMBER) {
      return {
        ok: false,
        value: null,
        error: `小節番号は ${MIN_BAR_NUMBER}〜${MAX_BAR_NUMBER} の範囲で指定してください。`,
      };
    }
    if (i === 0 && barNumber !== 1) {
      return { ok: false, value: null, error: "先頭の拍子変更は小節番号 1 である必要があります。" };
    }
    if (i > 0 && barNumber <= out[i - 1].barNumber) {
      return {
        ok: false,
        value: null,
        error: "拍子変更の小節番号は重複せず厳密昇順である必要があります。",
      };
    }

    if (
      typeof item.numerator !== "number" ||
      !(ALLOWED_NUMERATORS as readonly number[]).includes(item.numerator)
    ) {
      return { ok: false, value: null, error: `拍子変更 #${i + 1} の分子が許可範囲外です。` };
    }
    if (item.denominator !== 4 && item.denominator !== 8) {
      return { ok: false, value: null, error: `拍子変更 #${i + 1} の分母は 4 または 8 のみです。` };
    }
    if (typeof item.locked !== "boolean") {
      return {
        ok: false,
        value: null,
        error: `拍子変更 #${i + 1} の locked が真偽値ではありません。`,
      };
    }

    out.push({
      id: item.id,
      barNumber,
      numerator: item.numerator as TimeSignatureNumerator,
      denominator: item.denominator as TimeSignatureDenominator,
      locked: item.locked,
    });
  }
  return { ok: true, value: out, error: null };
}

export function validateTempoParams(raw: unknown): ValidationResult<TempoBeatGridParams> {
  if (!isPlainRecord(raw)) {
    return { ok: false, value: null, error: "設定パラメータがオブジェクト形式ではありません。" };
  }
  for (const k of Object.keys(raw)) {
    if (!ALLOWED_PARAMS_KEYS.has(k)) {
      return { ok: false, value: null, error: `設定パラメータに未知の項目 (${k}) があります。` };
    }
  }
  for (const req of ALLOWED_PARAMS_KEYS) {
    if (!Object.hasOwn(raw, req)) {
      return { ok: false, value: null, error: `必須項目 (${req}) が不足しています。` };
    }
  }
  if (typeof raw.presetId !== "string" || !ALLOWED_PRESET_IDS.has(raw.presetId)) {
    return { ok: false, value: null, error: "見本 ID が不正です。" };
  }
  const tempoRes = validateTempoNodes(raw.tempoNodes);
  if (!tempoRes.ok || !tempoRes.value) {
    return { ok: false, value: null, error: tempoRes.error };
  }
  const tsRes = validateTimeSignatures(raw.timeSignatures);
  if (!tsRes.ok || !tsRes.value) {
    return { ok: false, value: null, error: tsRes.error };
  }
  if (
    typeof raw.subdivision !== "string" ||
    !(ALLOWED_SUBDIVISIONS as readonly string[]).includes(raw.subdivision)
  ) {
    return { ok: false, value: null, error: "分割グリッド種別が不正です。" };
  }
  if (
    typeof raw.swingPct !== "number" ||
    !Number.isFinite(raw.swingPct) ||
    raw.swingPct < MIN_SWING_PCT ||
    raw.swingPct > MAX_SWING_PCT
  ) {
    return {
      ok: false,
      value: null,
      error: `スウィング量は ${MIN_SWING_PCT}〜${MAX_SWING_PCT}% の範囲で指定してください。`,
    };
  }
  if (
    typeof raw.offsetMs !== "number" ||
    !Number.isFinite(raw.offsetMs) ||
    raw.offsetMs < MIN_OFFSET_MS ||
    raw.offsetMs > MAX_OFFSET_MS
  ) {
    return {
      ok: false,
      value: null,
      error: `開始オフセットは ${MIN_OFFSET_MS}〜${MAX_OFFSET_MS} ms の範囲で指定してください。`,
    };
  }
  if (
    typeof raw.durationSec !== "number" ||
    !Number.isFinite(raw.durationSec) ||
    raw.durationSec < MIN_DURATION_SEC ||
    raw.durationSec > MAX_DURATION_SEC
  ) {
    return {
      ok: false,
      value: null,
      error: `総尺は ${MIN_DURATION_SEC}〜${MAX_DURATION_SEC} 秒の範囲で指定してください。`,
    };
  }
  if (
    typeof raw.fps !== "number" ||
    !Number.isFinite(raw.fps) ||
    !(ALLOWED_FPS_OPTIONS as readonly number[]).includes(raw.fps)
  ) {
    return { ok: false, value: null, error: "FPS 設定が許可範囲外です。" };
  }
  if (
    typeof raw.probeTimeSec !== "number" ||
    !Number.isFinite(raw.probeTimeSec) ||
    raw.probeTimeSec < 0 ||
    raw.probeTimeSec > raw.durationSec
  ) {
    return { ok: false, value: null, error: "プローブ時刻が総尺の範囲外です。" };
  }

  return {
    ok: true,
    value: {
      presetId: raw.presetId as TempoPresetId,
      tempoNodes: tempoRes.value,
      timeSignatures: tsRes.value,
      subdivision: raw.subdivision as GridSubdivision,
      swingPct: normalizeZero(raw.swingPct),
      offsetMs: normalizeZero(raw.offsetMs),
      durationSec: normalizeZero(raw.durationSec),
      fps: raw.fps as TempoFpsOption,
      probeTimeSec: normalizeZero(raw.probeTimeSec),
    },
    error: null,
  };
}

// ---------------------------------------------------------------------------
// Node mutation helpers (return ValidationResult with immutable next params)
// ---------------------------------------------------------------------------

function makeUniqueId(prefix: string, existingIds: ReadonlySet<string>): string {
  let n = existingIds.size + 1;
  while (existingIds.has(`${prefix}_${n}`)) n += 1;
  return `${prefix}_${n}`;
}

export function addTempoNode(
  params: TempoBeatGridParams,
  draft: { beatPosition: number; bpm: number; transition: TempoTransition; label: string },
): ValidationResult<TempoBeatGridParams> {
  if (params.tempoNodes.length >= MAX_TEMPO_NODES) {
    return { ok: false, value: null, error: `テンポノードは最大 ${MAX_TEMPO_NODES} 件までです。` };
  }
  if (typeof draft.label !== "string" || hasControlOrLoneSurrogate(draft.label)) {
    return {
      ok: false,
      value: null,
      error: "ラベルに制御文字または孤立サロゲートは使用できません。",
    };
  }
  const id = makeUniqueId("tn", new Set(params.tempoNodes.map((n) => n.id)));
  const candidate: TempoNode = {
    id,
    beatPosition: draft.beatPosition,
    bpm: draft.bpm,
    transition: draft.transition,
    label: draft.label,
    locked: false,
  };
  if (!Number.isFinite(draft.beatPosition)) {
    return { ok: false, value: null, error: "拍位置は有限数値で入力してください。" };
  }
  if (params.tempoNodes.some((n) => n.beatPosition === normalizeZero(draft.beatPosition))) {
    return { ok: false, value: null, error: "同じ拍位置のテンポノードがすでに存在します。" };
  }
  const sorted = [...params.tempoNodes, candidate].sort((a, b) => a.beatPosition - b.beatPosition);
  const check = validateTempoNodes(sorted);
  if (!check.ok || !check.value) return { ok: false, value: null, error: check.error };
  return {
    ok: true,
    value: { ...cloneTempoParams(params), presetId: "custom", tempoNodes: check.value },
    error: null,
  };
}

export function updateTempoNode(
  params: TempoBeatGridParams,
  nodeId: string,
  patch: Partial<Pick<TempoNode, "beatPosition" | "bpm" | "transition" | "label" | "locked">>,
): ValidationResult<TempoBeatGridParams> {
  const idx = params.tempoNodes.findIndex((n) => n.id === nodeId);
  if (idx < 0) return { ok: false, value: null, error: "対象のテンポノードが見つかりません。" };
  const target = params.tempoNodes[idx];

  // Lock toggle alone is always allowed
  const onlyLockToggle =
    Object.keys(patch).length === 1 &&
    Object.hasOwn(patch, "locked") &&
    typeof patch.locked === "boolean";
  if (target.locked && !onlyLockToggle) {
    return {
      ok: false,
      value: null,
      error: "ロック中のテンポノードは編集できません。先に解除してください。",
    };
  }
  if (idx === 0 && patch.beatPosition !== undefined && normalizeZero(patch.beatPosition) !== 0) {
    return { ok: false, value: null, error: "先頭のテンポノードの拍位置は 0 から移動できません。" };
  }
  if (
    patch.label !== undefined &&
    (typeof patch.label !== "string" || hasControlOrLoneSurrogate(patch.label))
  ) {
    return {
      ok: false,
      value: null,
      error: "ラベルに制御文字または孤立サロゲートは使用できません。",
    };
  }
  const nextNode: TempoNode = {
    id: target.id,
    beatPosition: patch.beatPosition !== undefined ? patch.beatPosition : target.beatPosition,
    bpm: patch.bpm !== undefined ? patch.bpm : target.bpm,
    transition: patch.transition !== undefined ? patch.transition : target.transition,
    label: patch.label !== undefined ? patch.label : target.label,
    locked: patch.locked !== undefined ? patch.locked : target.locked,
  };
  const replaced = params.tempoNodes.map((n, i) => (i === idx ? nextNode : { ...n }));
  const sorted = replaced.sort((a, b) => a.beatPosition - b.beatPosition);
  const check = validateTempoNodes(sorted);
  if (!check.ok || !check.value) return { ok: false, value: null, error: check.error };
  return {
    ok: true,
    value: { ...cloneTempoParams(params), presetId: "custom", tempoNodes: check.value },
    error: null,
  };
}

export function removeTempoNode(
  params: TempoBeatGridParams,
  nodeId: string,
): ValidationResult<TempoBeatGridParams> {
  const idx = params.tempoNodes.findIndex((n) => n.id === nodeId);
  if (idx < 0) return { ok: false, value: null, error: "対象のテンポノードが見つかりません。" };
  const target = params.tempoNodes[idx];
  if (target.beatPosition === 0 || idx === 0) {
    return { ok: false, value: null, error: "先頭（拍位置 0）のテンポノードは削除できません。" };
  }
  if (target.locked) {
    return {
      ok: false,
      value: null,
      error: "ロック中のテンポノードは削除できません。先に解除してください。",
    };
  }
  const next = params.tempoNodes.filter((n) => n.id !== nodeId).map((n) => ({ ...n }));
  return {
    ok: true,
    value: { ...cloneTempoParams(params), presetId: "custom", tempoNodes: next },
    error: null,
  };
}

export function addTimeSignatureNode(
  params: TempoBeatGridParams,
  draft: {
    barNumber: number;
    numerator: TimeSignatureNumerator;
    denominator: TimeSignatureDenominator;
  },
): ValidationResult<TempoBeatGridParams> {
  if (params.timeSignatures.length >= MAX_TIME_SIGNATURE_NODES) {
    return {
      ok: false,
      value: null,
      error: `拍子変更は最大 ${MAX_TIME_SIGNATURE_NODES} 件までです。`,
    };
  }
  if (!Number.isFinite(draft.barNumber) || !Number.isInteger(draft.barNumber)) {
    return { ok: false, value: null, error: "小節番号は整数で入力してください。" };
  }
  if (params.timeSignatures.some((t) => t.barNumber === normalizeZero(draft.barNumber))) {
    return { ok: false, value: null, error: "同じ小節番号の拍子変更がすでに存在します。" };
  }
  const id = makeUniqueId("ts", new Set(params.timeSignatures.map((t) => t.id)));
  const sorted = [
    ...params.timeSignatures,
    {
      id,
      barNumber: draft.barNumber,
      numerator: draft.numerator,
      denominator: draft.denominator,
      locked: false,
    },
  ].sort((a, b) => a.barNumber - b.barNumber);
  const check = validateTimeSignatures(sorted);
  if (!check.ok || !check.value) return { ok: false, value: null, error: check.error };
  return {
    ok: true,
    value: { ...cloneTempoParams(params), presetId: "custom", timeSignatures: check.value },
    error: null,
  };
}

export function updateTimeSignatureNode(
  params: TempoBeatGridParams,
  nodeId: string,
  patch: Partial<Pick<TimeSignatureNode, "barNumber" | "numerator" | "denominator" | "locked">>,
): ValidationResult<TempoBeatGridParams> {
  const idx = params.timeSignatures.findIndex((t) => t.id === nodeId);
  if (idx < 0) return { ok: false, value: null, error: "対象の拍子変更が見つかりません。" };
  const target = params.timeSignatures[idx];
  const onlyLockToggle =
    Object.keys(patch).length === 1 &&
    Object.hasOwn(patch, "locked") &&
    typeof patch.locked === "boolean";
  if (target.locked && !onlyLockToggle) {
    return {
      ok: false,
      value: null,
      error: "ロック中の拍子変更は編集できません。先に解除してください。",
    };
  }
  if (idx === 0 && patch.barNumber !== undefined && normalizeZero(patch.barNumber) !== 1) {
    return { ok: false, value: null, error: "先頭の拍子変更の小節番号は 1 から移動できません。" };
  }
  const nextNode: TimeSignatureNode = {
    id: target.id,
    barNumber: patch.barNumber !== undefined ? patch.barNumber : target.barNumber,
    numerator: patch.numerator !== undefined ? patch.numerator : target.numerator,
    denominator: patch.denominator !== undefined ? patch.denominator : target.denominator,
    locked: patch.locked !== undefined ? patch.locked : target.locked,
  };
  const replaced = params.timeSignatures.map((t, i) => (i === idx ? nextNode : { ...t }));
  const sorted = replaced.sort((a, b) => a.barNumber - b.barNumber);
  const check = validateTimeSignatures(sorted);
  if (!check.ok || !check.value) return { ok: false, value: null, error: check.error };
  return {
    ok: true,
    value: { ...cloneTempoParams(params), presetId: "custom", timeSignatures: check.value },
    error: null,
  };
}

export function removeTimeSignatureNode(
  params: TempoBeatGridParams,
  nodeId: string,
): ValidationResult<TempoBeatGridParams> {
  const idx = params.timeSignatures.findIndex((t) => t.id === nodeId);
  if (idx < 0) return { ok: false, value: null, error: "対象の拍子変更が見つかりません。" };
  const target = params.timeSignatures[idx];
  if (target.barNumber === 1 || idx === 0) {
    return { ok: false, value: null, error: "先頭（1 小節目）の拍子変更は削除できません。" };
  }
  if (target.locked) {
    return {
      ok: false,
      value: null,
      error: "ロック中の拍子変更は削除できません。先に解除してください。",
    };
  }
  const next = params.timeSignatures.filter((t) => t.id !== nodeId).map((t) => ({ ...t }));
  return {
    ok: true,
    value: { ...cloneTempoParams(params), presetId: "custom", timeSignatures: next },
    error: null,
  };
}

// ---------------------------------------------------------------------------
// Closed-form Tempo Integral (beat <-> timeSec) with log1p / expm1 stability
// ---------------------------------------------------------------------------

function segmentDurationSec(
  db: number,
  bpm0: number,
  bpm1: number,
  transition: TempoTransition,
): number {
  if (db <= 0) return 0;
  if (transition === "step" || bpm0 === bpm1) {
    return (db * 60) / bpm0;
  }
  const d = bpm1 - bpm0;
  const u = d / bpm0;
  if (Math.abs(u) < TAYLOR_EPS) {
    return (db * 60) / bpm0;
  }
  return (60 * db * Math.log1p(u)) / d;
}

function segmentTimeToDeltaBeat(
  dt: number,
  db: number,
  bpm0: number,
  bpm1: number,
  transition: TempoTransition,
): number {
  if (dt <= 0) return 0;
  if (transition === "step" || bpm0 === bpm1 || db <= 0) {
    return (dt * bpm0) / 60;
  }
  const d = bpm1 - bpm0;
  const k = d / db;
  const x = (k * dt) / 60;
  if (Math.abs(x) < TAYLOR_EPS) {
    return (dt * bpm0) / 60;
  }
  return (bpm0 / k) * Math.expm1(x);
}

/**
 * Exact closed-form beat position -> timeline time (seconds), including offsetMs.
 */
export function beatToTimeSec(
  beatPosition: number,
  params: Pick<TempoBeatGridParams, "tempoNodes" | "offsetMs">,
): number {
  const nodes = params.tempoNodes;
  const offsetSec = clampFinite(params.offsetMs, MIN_OFFSET_MS, MAX_OFFSET_MS, 0) / 1000;
  if (nodes.length === 0) return normalizeZero(offsetSec);
  const bTarget = clampFinite(beatPosition, MIN_BEAT_POSITION, MAX_BEAT_POSITION, 0);
  let elapsed = 0;

  for (let i = 0; i < nodes.length - 1; i += 1) {
    const cur = nodes[i];
    const next = nodes[i + 1];
    if (bTarget <= cur.beatPosition) break;
    const segEnd = Math.min(bTarget, next.beatPosition);
    const segDb = segEnd - cur.beatPosition;
    const totalDb = next.beatPosition - cur.beatPosition;
    const endBpm =
      cur.transition === "ramp" && totalDb > 0
        ? cur.bpm + ((next.bpm - cur.bpm) * segDb) / totalDb
        : cur.bpm;
    elapsed += segmentDurationSec(segDb, cur.bpm, endBpm, cur.transition);
    if (bTarget <= next.beatPosition) {
      return normalizeZero(offsetSec + elapsed);
    }
  }

  const last = nodes[nodes.length - 1];
  if (bTarget > last.beatPosition) {
    elapsed += ((bTarget - last.beatPosition) * 60) / last.bpm;
  }
  return normalizeZero(offsetSec + elapsed);
}

/**
 * Exact closed-form timeline time (seconds) -> beat position (inverse of beatToTimeSec).
 */
export function timeSecToBeat(
  timeSec: number,
  params: Pick<TempoBeatGridParams, "tempoNodes" | "offsetMs">,
): number {
  const nodes = params.tempoNodes;
  if (nodes.length === 0) return 0;
  const offsetSec = clampFinite(params.offsetMs, MIN_OFFSET_MS, MAX_OFFSET_MS, 0) / 1000;
  const safeT = normalizeFiniteNumber(timeSec, 0) - offsetSec;
  if (safeT <= 0) return 0;

  let rem = safeT;
  for (let i = 0; i < nodes.length - 1; i += 1) {
    const cur = nodes[i];
    const next = nodes[i + 1];
    const totalDb = next.beatPosition - cur.beatPosition;
    const segDt = segmentDurationSec(totalDb, cur.bpm, next.bpm, cur.transition);
    if (rem <= segDt) {
      const u = segmentTimeToDeltaBeat(rem, totalDb, cur.bpm, next.bpm, cur.transition);
      return normalizeZero(
        clampFinite(cur.beatPosition + u, MIN_BEAT_POSITION, MAX_BEAT_POSITION, 0),
      );
    }
    rem -= segDt;
  }

  const last = nodes[nodes.length - 1];
  const extraBeat = (rem * last.bpm) / 60;
  return normalizeZero(
    clampFinite(last.beatPosition + extraBeat, MIN_BEAT_POSITION, MAX_BEAT_POSITION, 0),
  );
}

export function evaluateBpmAtBeat(beatPosition: number, tempoNodes: readonly TempoNode[]): number {
  if (tempoNodes.length === 0) return 120;
  const b = clampFinite(beatPosition, MIN_BEAT_POSITION, MAX_BEAT_POSITION, 0);
  for (let i = 0; i < tempoNodes.length - 1; i += 1) {
    const cur = tempoNodes[i];
    const next = tempoNodes[i + 1];
    if (b >= cur.beatPosition && b < next.beatPosition) {
      if (cur.transition === "step") return normalizeZero(cur.bpm);
      const db = next.beatPosition - cur.beatPosition;
      if (db <= 0) return normalizeZero(cur.bpm);
      const ratio = (b - cur.beatPosition) / db;
      return normalizeZero(cur.bpm + (next.bpm - cur.bpm) * ratio);
    }
  }
  return normalizeZero(tempoNodes[tempoNodes.length - 1].bpm);
}

// ---------------------------------------------------------------------------
// Bar:Beat:Tick <-> Absolute Beat conversions (480 PPQ)
// ---------------------------------------------------------------------------

function resolveTimeSigAtBar(
  bar: number,
  timeSignatures: readonly TimeSignatureNode[],
): TimeSignatureNode {
  let active = timeSignatures[0] ?? {
    id: "ts_default",
    barNumber: 1,
    numerator: 4 as TimeSignatureNumerator,
    denominator: 4 as TimeSignatureDenominator,
    locked: false,
  };
  for (let i = 1; i < timeSignatures.length; i += 1) {
    if (timeSignatures[i].barNumber <= bar) active = timeSignatures[i];
    else break;
  }
  return active;
}

export function beatToBarBeatTick(
  beatPosition: number,
  timeSignatures: readonly TimeSignatureNode[],
): BarBeatTick {
  const safeBeat = Math.max(0, normalizeFiniteNumber(beatPosition, 0));
  let totalTicks = Math.round(safeBeat * PPQ);
  let bar = 1;

  for (let guard = 0; guard < 10_000; guard += 1) {
    const ts = resolveTimeSigAtBar(bar, timeSignatures);
    const beatTicks = getTicksPerDisplayBeat(ts.denominator);
    const barTicks = ts.numerator * beatTicks;
    if (totalTicks < barTicks) {
      const beatIdx = Math.floor(totalTicks / beatTicks);
      const tick = totalTicks - beatIdx * beatTicks;
      return {
        bar,
        beat: beatIdx + 1,
        tick,
        numerator: ts.numerator,
        denominator: ts.denominator,
      };
    }
    totalTicks -= barTicks;
    bar += 1;
  }
  const fallbackTs = resolveTimeSigAtBar(bar, timeSignatures);
  return {
    bar,
    beat: 1,
    tick: 0,
    numerator: fallbackTs.numerator,
    denominator: fallbackTs.denominator,
  };
}

export function barBeatTickToBeat(
  bar: number,
  beat: number,
  tick: number,
  timeSignatures: readonly TimeSignatureNode[],
): ValidationResult<number> {
  if (!Number.isFinite(bar) || !Number.isInteger(bar) || bar < 1 || bar > MAX_BAR_NUMBER) {
    return {
      ok: false,
      value: null,
      error: `小節番号は 1〜${MAX_BAR_NUMBER} の整数で入力してください。`,
    };
  }
  const ts = resolveTimeSigAtBar(bar, timeSignatures);
  if (!Number.isFinite(beat) || !Number.isInteger(beat) || beat < 1 || beat > ts.numerator) {
    return {
      ok: false,
      value: null,
      error: `この小節（${ts.numerator}/${ts.denominator}）の拍は 1〜${ts.numerator} の整数で入力してください。`,
    };
  }
  const maxTick = getTicksPerDisplayBeat(ts.denominator) - 1;
  if (!Number.isFinite(tick) || !Number.isInteger(tick) || tick < 0 || tick > maxTick) {
    return {
      ok: false,
      value: null,
      error: `ティックは 0〜${maxTick} の整数で入力してください。`,
    };
  }

  let accTicks = 0;
  for (let curBar = 1; curBar < bar; curBar += 1) {
    const curTs = resolveTimeSigAtBar(curBar, timeSignatures);
    accTicks += curTs.numerator * getTicksPerDisplayBeat(curTs.denominator);
  }
  const beatTicks = getTicksPerDisplayBeat(ts.denominator);
  accTicks += (beat - 1) * beatTicks + tick;
  const beatPosition = normalizeZero(accTicks / PPQ);
  if (beatPosition > MAX_BEAT_POSITION) {
    return {
      ok: false,
      value: null,
      error: `変換後の絶対拍（${beatPosition.toFixed(2)}）が上限 ${MAX_BEAT_POSITION} を超えています。`,
    };
  }
  return { ok: true, value: beatPosition, error: null };
}

// ---------------------------------------------------------------------------
// Full Grid, Swing (bar-head phase reset), Probe Snap & Metrics computation
// ---------------------------------------------------------------------------

export function computeTempoBeatGrid(params: TempoBeatGridParams): TempoBeatGridComputation {
  const durationSec = clampFinite(params.durationSec, MIN_DURATION_SEC, MAX_DURATION_SEC, 30);
  const offsetMs = clampFinite(params.offsetMs, MIN_OFFSET_MS, MAX_OFFSET_MS, 0);
  const offsetSec = offsetMs / 1000;
  const probeTimeSec = clampFinite(params.probeTimeSec, 0, durationSec, 0);
  const stepBeats = getSubdivisionStepBeats(params.subdivision);
  const swingDisabledBySubdivision = isSwingDisabledForSubdivision(params.subdivision);
  const effectiveSwingPct = getEffectiveSwingPct(params.swingPct, params.subdivision);
  const swingShiftRatio = effectiveSwingPct / 50 - 1; // 0 at 50%, 0.5 at 75%

  const endBeatRaw = timeSecToBeat(durationSec, params);
  const ticks: TempoGridTick[] = [];
  const barDownbeats: TempoGridTick[] = [];
  let barStartBeat = 0;
  let barNumber = 1;
  let ticksInWindow = 0;
  let totalBars = 0;

  while (
    barStartBeat <= endBeatRaw + EPS &&
    barStartBeat <= MAX_BEAT_POSITION + EPS &&
    ticks.length < MAX_GRID_TICKS &&
    barNumber <= 2048
  ) {
    const ts = resolveTimeSigAtBar(barNumber, params.timeSignatures);
    const beatsPerBar = getBeatsPerBar(ts.numerator, ts.denominator);
    const barEndBeat = barStartBeat + beatsPerBar;
    const barTimeSec = beatToTimeSec(barStartBeat, params);
    let barHasVisibleTick = false;

    const maxSubCount = Math.floor((beatsPerBar + EPS) / stepBeats) + 1;
    for (let idx = 0; idx < maxSubCount && ticks.length < MAX_GRID_TICKS; idx += 1) {
      const baseOffset = idx * stepBeats;
      if (baseOffset >= beatsPerBar - EPS) break;

      const pairFitsInBar = (idx + 1) * stepBeats <= beatsPerBar + EPS;
      const isSwung =
        !swingDisabledBySubdivision && swingShiftRatio > 0 && idx % 2 === 1 && pairFitsInBar;
      const swingOffset = isSwung ? swingShiftRatio * stepBeats : 0;
      const absBeat = barStartBeat + baseOffset + swingOffset;
      if (absBeat > MAX_BEAT_POSITION + EPS) break;

      const timeSec = beatToTimeSec(absBeat, params);
      if (timeSec < -EPS) continue;
      if (timeSec > durationSec + EPS) break;

      const clampedBeat = normalizeZero(Math.min(MAX_BEAT_POSITION, Math.max(0, absBeat)));
      const clampedTime = normalizeZero(Math.min(durationSec, Math.max(0, timeSec)));
      const bbt = beatToBarBeatTick(clampedBeat, params.timeSignatures);
      const isDownbeat = idx === 0;
      const fracQuarter = Math.abs(baseOffset - Math.round(baseOffset));
      const isQuarterBeat = !isSwung && fracQuarter < 1e-6;
      const tickObj: TempoGridTick = {
        index: ticks.length,
        beatPosition: clampedBeat,
        timeSec: clampedTime,
        timecode: formatTimeMsMmSsMmm(clampedTime),
        frame: timeSecToFrame(clampedTime, params.fps),
        bbt,
        bbtLabel: formatBbtLabel(bbt),
        bpm: evaluateBpmAtBeat(clampedBeat, params.tempoNodes),
        isDownbeat,
        isQuarterBeat,
        isSwung,
      };
      ticks.push(tickObj);
      if (isDownbeat) barDownbeats.push(tickObj);
      barHasVisibleTick = true;
      ticksInWindow += 1;
    }

    if (barHasVisibleTick || (barTimeSec >= -EPS && barTimeSec <= durationSec + EPS)) {
      totalBars += 1;
    }
    if (barTimeSec > durationSec + EPS && barStartBeat > endBeatRaw + EPS) break;
    barStartBeat = barEndBeat;
    barNumber += 1;
  }

  // Probe snap calculation (handles preroll cleanly when offsetMs > 0)
  const isPreroll = offsetSec > 0 && probeTimeSec < offsetSec;
  let probeSnap: ProbeSnapResult;
  if (isPreroll || ticks.length === 0) {
    const beat0Time = normalizeZero(offsetSec);
    const bbt0 = beatToBarBeatTick(0, params.timeSignatures);
    probeSnap = {
      probeTimeSec,
      nearestTick: ticks[0] ?? null,
      nearestTimeSec: beat0Time,
      nearestBeat: 0,
      nearestBbt: bbt0,
      nearestBbtLabel: formatBbtLabel(bbt0),
      nearestFrame: timeSecToFrame(beat0Time, params.fps),
      snapDeltaMs: normalizeZero((probeTimeSec - beat0Time) * 1000),
      isPreroll: offsetSec > 0 && probeTimeSec < offsetSec,
    };
  } else {
    // Binary search nearest tick by timeSec
    let lo = 0;
    let hi = ticks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ticks[mid].timeSec < probeTimeSec) lo = mid + 1;
      else hi = mid;
    }
    let best = ticks[lo];
    if (lo > 0) {
      const prev = ticks[lo - 1];
      if (Math.abs(probeTimeSec - prev.timeSec) < Math.abs(probeTimeSec - best.timeSec)) {
        best = prev;
      }
    }
    probeSnap = {
      probeTimeSec,
      nearestTick: best,
      nearestTimeSec: best.timeSec,
      nearestBeat: best.beatPosition,
      nearestBbt: best.bbt,
      nearestBbtLabel: best.bbtLabel,
      nearestFrame: best.frame,
      snapDeltaMs: normalizeZero((probeTimeSec - best.timeSec) * 1000),
      isPreroll: false,
    };
  }

  // Time-weighted effective average BPM & min/max BPM over the active window
  const activeStartSec = Math.max(0, offsetSec);
  const maxReachableSec = Math.min(durationSec, beatToTimeSec(MAX_BEAT_POSITION, params));
  const effectiveDurationSec = maxReachableSec - activeStartSec;
  const totalBeatsInWindow =
    effectiveDurationSec > EPS
      ? Math.max(0, timeSecToBeat(maxReachableSec, params) - timeSecToBeat(activeStartSec, params))
      : 0;
  const averageBpm =
    effectiveDurationSec > EPS && totalBeatsInWindow > 0
      ? normalizeZero((totalBeatsInWindow * 60) / effectiveDurationSec)
      : normalizeZero(params.tempoNodes[0]?.bpm ?? 120);

  // Sample curve densely for smooth SVG rendering (handles step jumps & exponential ramp curves!)
  const curveSamples: TempoCurveSample[] = [];
  const startBeat = timeSecToBeat(activeStartSec, params);
  const endBeat = timeSecToBeat(maxReachableSec, params);
  let minBpm = Number.POSITIVE_INFINITY;
  let maxBpm = Number.NEGATIVE_INFINITY;

  const pushSample = (beat: number, bpm: number) => {
    const t = clampFinite(beatToTimeSec(beat, params), 0, durationSec, 0);
    const safeBpm = clampFinite(bpm, MIN_BPM, MAX_BPM, 120);
    curveSamples.push({ timeSec: t, beatPosition: normalizeZero(beat), bpm: safeBpm });
    if (safeBpm < minBpm) minBpm = safeBpm;
    if (safeBpm > maxBpm) maxBpm = safeBpm;
  };

  if (effectiveDurationSec <= EPS) {
    const firstBpm = params.tempoNodes[0]?.bpm ?? 120;
    curveSamples.push({ timeSec: 0, beatPosition: 0, bpm: firstBpm });
    curveSamples.push({ timeSec: durationSec, beatPosition: 0, bpm: firstBpm });
    minBpm = firstBpm;
    maxBpm = firstBpm;
  } else {
    for (let i = 0; i < params.tempoNodes.length; i += 1) {
      const node = params.tempoNodes[i];
      if (node.beatPosition > endBeat + EPS) break;
      if (i > 0) {
        const prev = params.tempoNodes[i - 1];
        if (prev.transition === "ramp" && prev.bpm !== node.bpm) {
          const segStart = Math.max(prev.beatPosition, startBeat);
          const segEnd = Math.min(node.beatPosition, endBeat);
          if (segEnd > segStart + EPS) {
            const steps = 12;
            for (let s = 1; s < steps; s += 1) {
              const midBeat = segStart + ((segEnd - segStart) * s) / steps;
              pushSample(midBeat, evaluateBpmAtBeat(midBeat, params.tempoNodes));
            }
          }
        }
        if (node.beatPosition >= startBeat - EPS && prev.transition === "step") {
          pushSample(node.beatPosition, prev.bpm);
        }
      }
      if (node.beatPosition >= startBeat - EPS) {
        pushSample(node.beatPosition, node.bpm);
      } else if (
        i === params.tempoNodes.length - 1 ||
        params.tempoNodes[i + 1].beatPosition > startBeat
      ) {
        pushSample(startBeat, evaluateBpmAtBeat(startBeat, params.tempoNodes));
      }
    }
    pushSample(endBeat, evaluateBpmAtBeat(endBeat, params.tempoNodes));
  }

  if (!Number.isFinite(minBpm) || !Number.isFinite(maxBpm)) {
    const fallbackBpm = params.tempoNodes[0]?.bpm ?? 120;
    minBpm = fallbackBpm;
    maxBpm = fallbackBpm;
  }

  curveSamples.sort((a, b) =>
    a.timeSec !== b.timeSec ? a.timeSec - b.timeSec : a.beatPosition - b.beatPosition,
  );

  return {
    ticks,
    barDownbeats,
    curveSamples,
    probeSnap,
    metrics: {
      totalBars,
      totalTicks: ticksInWindow,
      totalBeatsInWindow: normalizeZero(totalBeatsInWindow),
      averageBpm: normalizeZero(averageBpm),
      minBpm: normalizeZero(minBpm),
      maxBpm: normalizeZero(maxBpm),
      effectiveSwingPct,
      swingDisabledBySubdivision,
      snapDeltaMs: probeSnap.snapDeltaMs,
      durationSec,
      offsetMs,
    },
  };
}

// ---------------------------------------------------------------------------
// Export Sanitizers (CSV, Markdown, XML/SVG) & Strict O(N) JSON Scanner
// ---------------------------------------------------------------------------

const PATH_AND_URL_REGEX =
  /(https?:\/\/[^\s"'<>]+)|(file:\/\/(?:localhost)?\/[^\s"'<>]+|\/(?:Users|home|etc|var|tmp|opt|mnt|Volumes)\/[^\s"'<>]+|[A-Za-z]:[\\/][^\s"'<>]+|\\\\[A-Za-z0-9_.-]+[\\/][^\s"'<>]+)/g;

export function stripLocalAbsolutePaths(text: string): string {
  return text.replace(PATH_AND_URL_REGEX, (match, httpUrl?: string) => {
    if (httpUrl) return httpUrl;
    return match ? "[ローカルパス除外]" : "";
  });
}

function isInvisibleLeadingCsvChar(ch: string): boolean {
  const c = ch.charCodeAt(0);
  // NEVER skip '\t' (0x09) or '\r' (0x0d) so leading invisible chars followed by tab/CR are flagged.
  if (ch === "\t" || ch === "\r") return false;
  return (
    ch === " " ||
    ch === "\n" ||
    ch === "\u00a0" ||
    ch === "\u3000" ||
    ch === "\ufeff" ||
    (c >= 0x200b && c <= 0x200d) ||
    c <= 0x1f ||
    (c >= 0x7f && c <= 0x9f)
  );
}

const STRICT_PURE_NEGATIVE_RE = /^-\d+(?:\.\d+)?$/;

export function sanitizeCsvCell(value: unknown): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "—";
    return String(normalizeZero(value));
  }
  const raw = typeof value === "string" ? value : String(value ?? "");
  const stripped = stripLocalAbsolutePaths(raw.replaceAll("\ufeff", ""));
  if (STRICT_PURE_NEGATIVE_RE.test(stripped)) {
    return stripped;
  }
  let start = 0;
  while (start < stripped.length && isInvisibleLeadingCsvChar(stripped[start])) {
    start += 1;
  }
  const firstVisible = start < stripped.length ? stripped[start] : "";
  const firstRaw = stripped.length > 0 ? stripped[0] : "";
  const isFormulaRisk =
    firstVisible === "=" ||
    firstVisible === "+" ||
    firstVisible === "-" ||
    firstVisible === "@" ||
    firstVisible === "|" ||
    firstVisible === "\t" ||
    firstVisible === "\r" ||
    firstRaw === "\t" ||
    firstRaw === "\r" ||
    firstRaw === "=" ||
    firstRaw === "+" ||
    firstRaw === "-" ||
    firstRaw === "@" ||
    firstRaw === "|";

  const safe = isFormulaRisk ? `'${stripped}` : stripped;
  if (
    safe.includes(",") ||
    safe.includes('"') ||
    safe.includes("\n") ||
    safe.includes("\r") ||
    isFormulaRisk
  ) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

const NAMED_HTML_ENTITY_MAP: Readonly<Record<string, string>> = Object.assign(Object.create(null), {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
  semi: ";",
  sol: "/",
  bsol: "\\",
  lpar: "(",
  rpar: ")",
  lsqb: "[",
  rsqb: "]",
  vert: "|",
  grave: "`",
  ast: "*",
  lowbar: "_",
});

function isMdInvisibleCode(c: number): boolean {
  return (
    c <= 0x1f ||
    (c >= 0x7f && c <= 0x9f) ||
    c === 0x00a0 ||
    c === 0x00ad ||
    c === 0x034f ||
    c === 0x1680 ||
    c === 0x180e ||
    (c >= 0x200b && c <= 0x200d) ||
    (c >= 0x202a && c <= 0x202f) ||
    c === 0x205f ||
    (c >= 0x2061 && c <= 0x2064) ||
    c === 0xfeff
  );
}

function stripMdInvisibleChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    if (isMdInvisibleCode(c)) continue;
    out += input[i];
  }
  return out;
}

function decodeHtmlEntitiesOnce(input: string): string {
  return input.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g,
    (m, hex?: string, dec?: string, name?: string) => {
      if (hex) {
        const cp = Number.parseInt(hex, 16);
        if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
          return cp <= 0xffff ? String.fromCharCode(cp) : String.fromCodePoint(cp);
        }
        return m;
      }
      if (dec) {
        const cp = Number.parseInt(dec, 10);
        if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
          return cp <= 0xffff ? String.fromCharCode(cp) : String.fromCodePoint(cp);
        }
        return m;
      }
      if (name) {
        const key = name.toLowerCase();
        if (Object.hasOwn(NAMED_HTML_ENTITY_MAP, key)) {
          return NAMED_HTML_ENTITY_MAP[key];
        }
      }
      return m;
    },
  );
}

const DANGEROUS_SCHEME_TEST_RE = /(?:javascript|data|vbscript|file)\s*:/i;
const MD_ESCAPE_RE = /[\\|<>[\]()\x60*_]/g;

export function sanitizeMarkdownText(value: unknown): string {
  if (typeof value === "number") {
    return formatFiniteOrDash(value, 2);
  }
  const raw = typeof value === "string" ? value : String(value ?? "");
  // 1. Strip local absolute paths first
  let cur = stripLocalAbsolutePaths(raw).replace(/[\r\n]+/g, " ");

  // 2. Iteratively decode HTML entities + strip invisible chars up to 8 iterations (fail-closed)
  let converged = false;
  for (let iter = 0; iter < 8; iter += 1) {
    const decoded = decodeHtmlEntitiesOnce(cur);
    const cleaned = stripMdInvisibleChars(decoded);
    if (DANGEROUS_SCHEME_TEST_RE.test(cleaned)) {
      return "[blocked]";
    }
    if (cleaned === cur) {
      converged = true;
      break;
    }
    cur = cleaned;
  }
  if (!converged || DANGEROUS_SCHEME_TEST_RE.test(cur)) {
    return "[blocked]";
  }
  // 3. Single-pass Markdown escape (no double escaping of internal markers)
  return cur.replace(MD_ESCAPE_RE, (ch) => `\\${ch}`);
}

export function sanitizeXmlText(value: unknown): string {
  const raw = typeof value === "string" ? value : String(value ?? "");
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code !== 0x7f)) {
      cleaned += raw[i];
    }
  }
  return stripLocalAbsolutePaths(cleaned)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Strict iterative O(N) JSON scanner running BEFORE `JSON.parse`.
 */
export function scanStrictJson(raw: string, limits?: StrictJsonScanLimits): StrictJsonScanResult {
  const maxBytes = limits?.maxBytes ?? MAX_TEMPO_PACK_BYTES;
  const maxNodes = limits?.maxNodes ?? MAX_TEMPO_PACK_NODES;
  const maxDepth = limits?.maxDepth ?? MAX_TEMPO_JSON_DEPTH;
  const allowQuarantinedKey = Boolean(limits?.allowQuarantinedKey);

  if (typeof raw !== "string") {
    return {
      ok: false,
      byteLength: 0,
      nodeCount: 0,
      maxDepth: 0,
      error: "JSON が文字列ではありません。",
    };
  }
  // UTF-8 byte length check BEFORE BOM inspection/stripping
  const byteLength = getUtf8ByteLength(raw);
  if (byteLength === 0) {
    return { ok: false, byteLength: 0, nodeCount: 0, maxDepth: 0, error: "JSON データが空です。" };
  }
  if (byteLength > maxBytes) {
    return {
      ok: false,
      byteLength,
      nodeCount: 0,
      maxDepth: 0,
      error: `JSON サイズ上限（${maxBytes} B）を超えています（${byteLength} B）。`,
    };
  }
  if (raw.charCodeAt(0) === 0xfeff) {
    return {
      ok: false,
      byteLength,
      nodeCount: 0,
      maxDepth: 0,
      error: "先頭 BOM 付き JSON は受け付けません。",
    };
  }

  let pos = 0;
  const len = raw.length;
  let nodeCount = 0;
  let peakDepth = 0;

  const isWs = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
  const skipWs = () => {
    while (pos < len && isWs(raw.charCodeAt(pos))) pos += 1;
  };
  const fail = (error: string): StrictJsonScanResult => ({
    ok: false,
    byteLength,
    nodeCount,
    maxDepth: peakDepth,
    error,
  });

  const parseHex4 = (): number | null => {
    if (pos + 4 > len) return null;
    let val = 0;
    for (let i = 0; i < 4; i += 1) {
      const code = raw.charCodeAt(pos + i);
      let digit = -1;
      if (code >= 0x30 && code <= 0x39) digit = code - 0x30;
      else if (code >= 0x41 && code <= 0x46) digit = code - 0x41 + 10;
      else if (code >= 0x61 && code <= 0x66) digit = code - 0x61 + 10;
      else return null;
      val = (val << 4) | digit;
    }
    pos += 4;
    return val;
  };

  const scanString = (isKey: boolean): { ok: boolean; value: string; error: string | null } => {
    if (raw.charCodeAt(pos) !== 0x22) {
      return { ok: false, value: "", error: "文字列開始引用符がありません。" };
    }
    pos += 1;
    let out = "";
    while (pos < len) {
      const c = raw.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return { ok: true, value: out, error: null };
      }
      if (c < 0x20) {
        return { ok: false, value: "", error: "文字列内に生の制御文字が含まれています。" };
      }
      if (c >= 0xd800 && c <= 0xdbff) {
        if (pos + 1 >= len)
          return { ok: false, value: "", error: "孤立サロゲートが含まれています。" };
        const next = raw.charCodeAt(pos + 1);
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, value: "", error: "孤立サロゲートが含まれています。" };
        }
        out += raw[pos] + raw[pos + 1];
        pos += 2;
        continue;
      }
      if (c >= 0xdc00 && c <= 0xdfff) {
        return { ok: false, value: "", error: "孤立サロゲートが含まれています。" };
      }
      if (c === 0x5c) {
        pos += 1;
        if (pos >= len)
          return { ok: false, value: "", error: "エスケープが途中で終了しています。" };
        const esc = raw.charCodeAt(pos);
        pos += 1;
        if (esc === 0x22) out += '"';
        else if (esc === 0x5c) out += "\\";
        else if (esc === 0x2f) out += "/";
        else if (esc === 0x62 || esc === 0x66 || esc === 0x6e || esc === 0x72 || esc === 0x74) {
          if (isKey) {
            return {
              ok: false,
              value: "",
              error: "オブジェクトキー内に制御文字エスケープが含まれています。",
            };
          }
          if (esc === 0x62) out += "\b";
          else if (esc === 0x66) out += "\f";
          else if (esc === 0x6e) out += "\n";
          else if (esc === 0x72) out += "\r";
          else out += "\t";
        } else if (esc === 0x75) {
          const codeUnit = parseHex4();
          if (codeUnit === null)
            return { ok: false, value: "", error: "不正な \\u エスケープです。" };
          if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
            if (raw.charCodeAt(pos) !== 0x5c || raw.charCodeAt(pos + 1) !== 0x75) {
              return { ok: false, value: "", error: "孤立上位サロゲートエスケープです。" };
            }
            pos += 2;
            const low = parseHex4();
            if (low === null || low < 0xdc00 || low > 0xdfff) {
              return { ok: false, value: "", error: "不正なサロゲートペアエスケープです。" };
            }
            out += String.fromCharCode(codeUnit, low);
          } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
            return { ok: false, value: "", error: "孤立下位サロゲートエスケープです。" };
          } else {
            if (
              isKey &&
              (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f) || codeUnit === 0xfeff)
            ) {
              return {
                ok: false,
                value: "",
                error: "オブジェクトキー内に制御文字が含まれています。",
              };
            }
            out += String.fromCharCode(codeUnit);
          }
        } else {
          return { ok: false, value: "", error: "未定義のエスケープ文字が含まれています。" };
        }
        continue;
      }
      if (isKey && (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0xfeff)) {
        return { ok: false, value: "", error: "オブジェクトキー内に制御文字が含まれています。" };
      }
      out += raw[pos];
      pos += 1;
    }
    return { ok: false, value: "", error: "文字列が閉じられていません。" };
  };

  const scanNumber = (): string | null => {
    const start = pos;
    if (raw.charCodeAt(pos) === 0x2b) return "先頭 '+' 付き数値は許可されません。";
    if (raw.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) return "数値が不正です。";
    const first = raw.charCodeAt(pos);
    if (first === 0x30) {
      pos += 1;
      if (pos < len) {
        const next = raw.charCodeAt(pos);
        if (next >= 0x30 && next <= 0x39) return "先頭ゼロ付き数値は許可されません。";
      }
    } else if (first >= 0x31 && first <= 0x39) {
      pos += 1;
      while (pos < len) {
        const d = raw.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
    } else {
      return "数値が不正です。";
    }
    if (pos < len && raw.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len || raw.charCodeAt(pos) < 0x30 || raw.charCodeAt(pos) > 0x39) {
        return "小数部が不正です。";
      }
      while (pos < len) {
        const d = raw.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
    }
    if (pos < len && (raw.charCodeAt(pos) === 0x65 || raw.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (raw.charCodeAt(pos) === 0x2b || raw.charCodeAt(pos) === 0x2d)) {
        pos += 1;
      }
      if (pos >= len || raw.charCodeAt(pos) < 0x30 || raw.charCodeAt(pos) > 0x39) {
        return "指数部が不正です。";
      }
      while (pos < len) {
        const d = raw.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
    }
    const token = raw.slice(start, pos);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return "有限範囲外の数値（オーバーフロー）は許可されません。";
    }
    return null;
  };

  type Frame =
    | {
        kind: "obj";
        state: "first_or_end" | "key" | "colon" | "val" | "comma_or_end";
        keys: Set<string>;
      }
    | { kind: "arr"; state: "first_or_end" | "val" | "comma_or_end" };

  const stack: Frame[] = [];
  let expectValue = true;
  let rootDone = false;

  while (true) {
    skipWs();
    if (expectValue) {
      if (pos >= len) return fail("値が途中で終了しています。");
      nodeCount += 1;
      if (nodeCount > maxNodes) {
        return fail(`JSON AST ノード数上限（${maxNodes}）を超えています。`);
      }
      const ch = raw.charCodeAt(pos);
      if (ch === 0x7b) {
        if (stack.length + 1 > maxDepth) {
          return fail(`JSON ネスト深さ上限（${maxDepth}）を超えています。`);
        }
        pos += 1;
        stack.push({ kind: "obj", state: "first_or_end", keys: new Set() });
        if (stack.length > peakDepth) peakDepth = stack.length;
        expectValue = false;
        continue;
      }
      if (ch === 0x5b) {
        if (stack.length + 1 > maxDepth) {
          return fail(`JSON ネスト深さ上限（${maxDepth}）を超えています。`);
        }
        pos += 1;
        stack.push({ kind: "arr", state: "first_or_end" });
        if (stack.length > peakDepth) peakDepth = stack.length;
        expectValue = false;
        continue;
      }
      if (ch === 0x22) {
        const s = scanString(false);
        if (!s.ok) return fail(s.error ?? "文字列が不正です。");
      } else if (ch === 0x74) {
        if (raw.slice(pos, pos + 4) !== "true") return fail("不正なトークンです。");
        pos += 4;
      } else if (ch === 0x66) {
        if (raw.slice(pos, pos + 5) !== "false") return fail("不正なトークンです。");
        pos += 5;
      } else if (ch === 0x6e) {
        if (raw.slice(pos, pos + 4) !== "null") return fail("不正なトークンです。");
        pos += 4;
      } else if (ch === 0x2d || ch === 0x2b || (ch >= 0x30 && ch <= 0x39)) {
        const err = scanNumber();
        if (err) return fail(err);
      } else {
        return fail("不正な JSON 値です。");
      }
      expectValue = false;
      if (stack.length === 0) {
        rootDone = true;
        break;
      }
      stack[stack.length - 1].state = "comma_or_end";
      continue;
    }

    if (stack.length === 0) {
      rootDone = true;
      break;
    }

    const frame = stack[stack.length - 1];
    if (pos >= len) return fail("閉じ括弧が不足しています。");
    const ch = raw.charCodeAt(pos);

    if (frame.kind === "arr") {
      if (frame.state === "first_or_end") {
        if (ch === 0x5d) {
          pos += 1;
          stack.pop();
          if (stack.length === 0) {
            rootDone = true;
            break;
          }
          stack[stack.length - 1].state = "comma_or_end";
          continue;
        }
        frame.state = "val";
        expectValue = true;
        continue;
      }
      if (frame.state === "comma_or_end") {
        if (ch === 0x2c) {
          pos += 1;
          frame.state = "val";
          expectValue = true;
          continue;
        }
        if (ch === 0x5d) {
          pos += 1;
          stack.pop();
          if (stack.length === 0) {
            rootDone = true;
            break;
          }
          stack[stack.length - 1].state = "comma_or_end";
          continue;
        }
        return fail("配列の区切りまたは閉じ括弧が不正です。");
      }
      return fail("内部状態エラー（配列）。");
    }

    // Object frame
    if (frame.state === "first_or_end") {
      if (ch === 0x7d) {
        pos += 1;
        stack.pop();
        if (stack.length === 0) {
          rootDone = true;
          break;
        }
        stack[stack.length - 1].state = "comma_or_end";
        continue;
      }
      frame.state = "key";
    }
    if (frame.state === "key") {
      if (ch !== 0x22) return fail("オブジェクトキー（文字列）が期待されます。");
      const k = scanString(true);
      if (!k.ok) return fail(k.error ?? "キーが不正です。");
      if (POLLUTED_KEYS.has(k.value)) {
        return fail(`禁止されたキー名 (${k.value}) が含まれています。`);
      }
      if (k.value === "__quarantined" && !allowQuarantinedKey) {
        return fail("予約キー (__quarantined) はパックに含められません。");
      }
      if (frame.keys.has(k.value)) {
        return fail(`重複キー (${k.value}) が含まれています。`);
      }
      frame.keys.add(k.value);
      frame.state = "colon";
      continue;
    }
    if (frame.state === "colon") {
      if (ch !== 0x3a) return fail("キーの後に ':' が必要です。");
      pos += 1;
      frame.state = "val";
      expectValue = true;
      continue;
    }
    if (frame.state === "comma_or_end") {
      if (ch === 0x2c) {
        pos += 1;
        frame.state = "key";
        continue;
      }
      if (ch === 0x7d) {
        pos += 1;
        stack.pop();
        if (stack.length === 0) {
          rootDone = true;
          break;
        }
        stack[stack.length - 1].state = "comma_or_end";
        continue;
      }
      return fail("オブジェクトの区切りまたは閉じ括弧が不正です。");
    }
    return fail("内部状態エラー（オブジェクト）。");
  }

  if (!rootDone) return fail("JSON が途中で終了しています。");
  skipWs();
  if (pos !== len) return fail("JSON の末尾に余分なデータがあります。");
  return { ok: true, byteLength, nodeCount, maxDepth: peakDepth, error: null };
}

// ---------------------------------------------------------------------------
// 4 Export Formats (CSV Cue Sheet, Markdown Cue Table, SVG Curve, Palette)
// ---------------------------------------------------------------------------

export function getTempoSvgPalette(theme: "dark" | "light"): TempoSvgPalette {
  if (theme === "light") {
    return {
      bg: "#f6f8fb",
      panel: "#ffffff",
      grid: "#e2e8f0",
      barLine: "#94a3b8",
      beatLine: "#cbd5e1",
      textPrimary: "#0f172a",
      textMuted: "#475569",
      curve: "#1d4ed8",
      curveFill: "#dbeafe",
      nodeStep: "#b45309",
      nodeRamp: "#047857",
      probe: "#b91c1c",
    };
  }
  return {
    bg: "#141518",
    panel: "#1e2024",
    grid: "#2b2f37",
    barLine: "#5b6475",
    beatLine: "#343841",
    textPrimary: "#e6e8ec",
    textMuted: "#939aa9",
    curve: "#4b8df8",
    curveFill: "#1a2230",
    nodeStep: "#d9a441",
    nodeRamp: "#3fb97a",
    probe: "#e05a5a",
  };
}

export function exportTempoCueSheetCsv(
  params: TempoBeatGridParams,
  computed: TempoBeatGridComputation,
): string {
  const header = [
    "No",
    "Bar:Beat:Tick",
    "AbsoluteBeat",
    "TimeSec",
    "Timecode",
    "Frame",
    "BPM",
    "Kind",
    "Swung",
    "Note",
  ].map(sanitizeCsvCell);

  const rows: string[] = [header.join(",")];
  const nodeByBeat = new Map<number, TempoNode>();
  for (const n of params.tempoNodes) {
    nodeByBeat.set(Math.round(n.beatPosition * 1000), n);
  }

  for (let i = 0; i < computed.ticks.length; i += 1) {
    const tick = computed.ticks[i];
    const matchedNode = nodeByBeat.get(Math.round(tick.beatPosition * 1000));
    const kind = tick.isDownbeat ? "Downbeat" : tick.isQuarterBeat ? "Beat" : "Subdivision";
    rows.push(
      [
        i + 1,
        tick.bbtLabel,
        Number(tick.beatPosition.toFixed(4)),
        Number(tick.timeSec.toFixed(6)),
        tick.timecode,
        tick.frame,
        Number(tick.bpm.toFixed(2)),
        kind,
        tick.isSwung ? "yes" : "no",
        matchedNode?.label ?? "",
      ]
        .map(sanitizeCsvCell)
        .join(","),
    );
  }
  return `\ufeff${rows.join("\r\n")}`;
}

export function exportTempoCueSheetMarkdown(
  params: TempoBeatGridParams,
  computed: TempoBeatGridComputation,
  maxRows = 128,
): string {
  const lines: string[] = [
    "# 可変テンポ・拍子グリッド 音ハメキューシート",
    "",
    `- 前提: ${sanitizeMarkdownText(TEMPO_SIMULATION_LABEL)}`,
    `- 分割: ${sanitizeMarkdownText(params.subdivision)} / 実効スウィング: ${formatFiniteOrDash(computed.metrics.effectiveSwingPct, 1)}% / FPS: ${formatFiniteOrDash(params.fps, 3)} / オフセット: ${formatFiniteOrDash(params.offsetMs, 0)} ms`,
    `- 総小節: ${computed.metrics.totalBars} / 総拍点: ${computed.metrics.totalTicks} / 平均 BPM: ${formatFiniteOrDash(computed.metrics.averageBpm, 2)}（最小 ${formatFiniteOrDash(computed.metrics.minBpm, 1)} / 最大 ${formatFiniteOrDash(computed.metrics.maxBpm, 1)}）`,
    "",
    "## テンポ変化ノード",
    "",
    "| # | 拍位置 | BPM | 遷移 | ラベル | ロック |",
    "| --- | ---: | ---: | --- | --- | --- |",
  ];
  for (let i = 0; i < params.tempoNodes.length; i += 1) {
    const n = params.tempoNodes[i];
    lines.push(
      `| ${i + 1} | ${formatFiniteOrDash(n.beatPosition, 2)} | ${formatFiniteOrDash(n.bpm, 1)} | ${sanitizeMarkdownText(n.transition)} | ${sanitizeMarkdownText(n.label)} | ${n.locked ? "ON" : "OFF"} |`,
    );
  }

  lines.push("", "## 拍子変更", "", "| 小節 | 拍子 | ロック |", "| ---: | --- | --- |");
  for (const ts of params.timeSignatures) {
    lines.push(
      `| ${ts.barNumber} | ${ts.numerator}/${ts.denominator} | ${ts.locked ? "ON" : "OFF"} |`,
    );
  }

  lines.push(
    "",
    "## 音ハメキュー点",
    "",
    "| 小節:拍:Tick | 時刻 | 秒 | フレーム | BPM | 種別 |",
    "| --- | --- | ---: | ---: | ---: | --- |",
  );
  const shown = computed.ticks.slice(0, Math.max(1, maxRows));
  for (const t of shown) {
    const kind = t.isDownbeat
      ? "小節頭"
      : t.isSwung
        ? "スウィング"
        : t.isQuarterBeat
          ? "拍"
          : "細分";
    lines.push(
      `| ${sanitizeMarkdownText(t.bbtLabel)} | ${sanitizeMarkdownText(t.timecode)} | ${formatFiniteOrDash(t.timeSec, 3)} | ${t.frame} | ${formatFiniteOrDash(t.bpm, 1)} | ${kind} |`,
    );
  }
  const omitted = computed.ticks.length - shown.length;
  if (omitted > 0) {
    lines.push(
      "",
      `- ※ 全 ${computed.ticks.length} 件中先頭 ${shown.length} 件を表示（残り ${omitted} 件省略）`,
    );
  }
  return lines.join("\n");
}

export function exportTempoCurveSvg(
  params: TempoBeatGridParams,
  computed: TempoBeatGridComputation,
  theme: "dark" | "light" = "dark",
): string {
  const p = getTempoSvgPalette(theme);
  const width = 640;
  const height = 220;
  const padL = 48;
  const padR = 16;
  const padT = 26;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const duration = Math.max(
    1,
    clampFinite(params.durationSec, MIN_DURATION_SEC, MAX_DURATION_SEC, 30),
  );

  const xOf = (tSec: number) =>
    normalizeZero(padL + (clampFinite(tSec, 0, duration, 0) / duration) * plotW);
  const yOf = (bpm: number) => {
    const clamped = clampFinite(bpm, MIN_BPM, MAX_BPM, 120);
    return normalizeZero(padT + (1 - (clamped - MIN_BPM) / (MAX_BPM - MIN_BPM)) * plotH);
  };

  const curvePoints = computed.curveSamples
    .map((s) => `${xOf(s.timeSec).toFixed(2)},${yOf(s.bpm).toFixed(2)}`)
    .join(" ");

  const firstSample = computed.curveSamples[0];
  const lastSample = computed.curveSamples[computed.curveSamples.length - 1];
  const areaPoints =
    firstSample && lastSample
      ? `${xOf(firstSample.timeSec).toFixed(2)},${(padT + plotH).toFixed(2)} ${curvePoints} ${xOf(lastSample.timeSec).toFixed(2)},${(padT + plotH).toFixed(2)}`
      : "";

  const barLines: string[] = [];
  for (const db of computed.barDownbeats) {
    const x = xOf(db.timeSec).toFixed(2);
    barLines.push(
      `<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="${p.barLine}" stroke-width="1" />`,
    );
  }

  const hGridLines: string[] = [];
  for (const bpmTick of [40, 80, 120, 160, 200, 240]) {
    const y = yOf(bpmTick).toFixed(2);
    hGridLines.push(
      `<line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="${p.grid}" stroke-width="1" />`,
      `<text x="${padL - 6}" y="${(Number(y) + 4).toFixed(2)}" text-anchor="end" font-family="sans-serif" font-size="10" fill="${p.textMuted}">${bpmTick}</text>`,
    );
  }

  const nodeDots: string[] = [];
  for (const n of params.tempoNodes) {
    const t = beatToTimeSec(n.beatPosition, params);
    if (t < -EPS || t > duration + EPS) continue;
    const cx = xOf(t).toFixed(2);
    const cy = yOf(n.bpm).toFixed(2);
    const fill = n.transition === "ramp" ? p.nodeRamp : p.nodeStep;
    nodeDots.push(
      `<circle cx="${cx}" cy="${cy}" r="4.5" fill="${fill}" stroke="${p.panel}" stroke-width="1.5" />`,
    );
  }

  const probeX = xOf(computed.probeSnap.probeTimeSec).toFixed(2);
  const titleText = sanitizeXmlText(
    `Tempo Curve (${formatFiniteOrDash(computed.metrics.averageBpm, 1)} BPM avg, ${computed.metrics.totalBars} bars)`,
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${titleText}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${p.bg}" />`,
    `<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="${p.panel}" stroke="${p.grid}" stroke-width="1" />`,
    `<text x="${padL}" y="17" font-family="sans-serif" font-size="12" font-weight="600" fill="${p.textPrimary}">${titleText}</text>`,
    ...hGridLines,
    ...barLines,
    areaPoints ? `<polygon points="${areaPoints}" fill="${p.curveFill}" />` : "",
    curvePoints
      ? `<polyline points="${curvePoints}" fill="none" stroke="${p.curve}" stroke-width="2.5" stroke-linejoin="round" />`
      : "",
    `<line x1="${probeX}" y1="${padT}" x2="${probeX}" y2="${padT + plotH}" stroke="${p.probe}" stroke-width="1.5" stroke-dasharray="4 3" />`,
    ...nodeDots,
    `<text x="${padL}" y="${height - 10}" font-family="monospace" font-size="10" fill="${p.textMuted}">0.0s</text>`,
    `<text x="${padL + plotW}" y="${height - 10}" text-anchor="end" font-family="monospace" font-size="10" fill="${p.textMuted}">${formatFiniteOrDash(duration, 1)}s</text>`,
    `</svg>`,
  ]
    .filter(Boolean)
    .join("\n");
}
