import type { TimelineClipDto_Serialize } from "../../generated/bindings";

export interface SilenceDetectionParams {
  /** 無音と判定する音量しきい値（dB、-50..-10） */
  readonly thresholdDb: number;
  /** 無音区間として採用する最短継続時間（ms、150..2000） */
  readonly minSilenceMs: number;
  /** 発話の頭切れ・語尾切れを防ぐ前後余白（ms、0..300） */
  readonly paddingMs: number;
  /** ノイズ断片を除去するための最短発話時間（ms、100..1000） */
  readonly minSpeechMs: number;
}

export const SILENCE_DETECTION_LIMITS = {
  thresholdDb: { min: -50, max: -10, defaultValue: -32 },
  minSilenceMs: { min: 150, max: 2000, defaultValue: 450 },
  paddingMs: { min: 0, max: 300, defaultValue: 80 },
  minSpeechMs: { min: 100, max: 1000, defaultValue: 200 },
} as const;

export const DEFAULT_SILENCE_DETECTION_PARAMS: SilenceDetectionParams = {
  thresholdDb: SILENCE_DETECTION_LIMITS.thresholdDb.defaultValue,
  minSilenceMs: SILENCE_DETECTION_LIMITS.minSilenceMs.defaultValue,
  paddingMs: SILENCE_DETECTION_LIMITS.paddingMs.defaultValue,
  minSpeechMs: SILENCE_DETECTION_LIMITS.minSpeechMs.defaultValue,
};

export interface AudioEnvelopeSample {
  readonly offsetMs: number;
  readonly durationMs: number;
  readonly peak: number;
  readonly rms: number;
  readonly db: number;
}

export interface SpeechSegment {
  readonly id: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly peakDb: number;
  readonly avgDb: number;
}

export interface SilenceSegment {
  readonly id: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly avgDb: number;
}

export type SilenceAnalysisSourceMode =
  "webaudio" | "pcm" | "waveform_peaks" | "deterministic_fallback";

export interface SilenceDetectionInput {
  readonly durationMs: number;
  readonly envelope?: readonly AudioEnvelopeSample[];
  readonly peaks?: readonly number[];
  readonly pcm?: {
    readonly samples: Float32Array | readonly number[];
    readonly sampleRate: number;
    readonly windowMs?: number;
  };
  readonly sourceMode?: SilenceAnalysisSourceMode;
}

export interface SilenceDetectionResult {
  readonly clipDurationMs: number;
  readonly params: SilenceDetectionParams;
  readonly envelope: readonly AudioEnvelopeSample[];
  readonly speechSegments: readonly SpeechSegment[];
  readonly silenceSegments: readonly SilenceSegment[];
  readonly totalSpeechMs: number;
  readonly totalSavedMs: number;
  readonly savedPercent: number;
  readonly sourceMode: SilenceAnalysisSourceMode;
}

export interface PlannedSpeechClip {
  readonly id: string;
  readonly name: string;
  readonly sourcePath: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly sourceInMs: number;
  readonly sourceOffsetStartMs: number;
  readonly sourceOffsetEndMs: number;
}

export interface PlannedDownstreamShift {
  readonly clipId: string;
  readonly fromStartMs: number;
  readonly toStartMs: number;
  readonly deltaMs: number;
}

export interface SilenceRippleCutPlan {
  readonly targetClipId: string;
  readonly originalStartMs: number;
  readonly originalDurationMs: number;
  readonly replacementClips: readonly PlannedSpeechClip[];
  readonly downstreamShifts: readonly PlannedDownstreamShift[];
  readonly totalKeptMs: number;
  readonly totalSavedMs: number;
  readonly savedPercent: number;
  readonly hasChanges: boolean;
}

export type SilenceCutClipInput = Pick<
  TimelineClipDto_Serialize,
  "id" | "name" | "sourcePath" | "startMs" | "durationMs" | "sourceInMs"
> & {
  readonly effects?: TimelineClipDto_Serialize["effects"];
  readonly speed?: number;
};

export type DownstreamClipInput = Pick<TimelineClipDto_Serialize, "id" | "startMs" | "durationMs">;

export interface FrameLumaHistogram {
  readonly offsetMs: number;
  readonly lumaBins: readonly number[];
  readonly meanLuma: number;
  readonly colorBins?: readonly number[];
}

export interface SceneCutDetectionParams {
  /** シーン切替の検出感度（0.1..0.95、値が大きいほど細かな変化を検出） */
  readonly sensitivity: number;
  /** 連続誤検出を防ぐ最短カット長（ms、250..3000） */
  readonly minShotMs: number;
}

export const SCENE_CUT_LIMITS = {
  sensitivity: { min: 0.1, max: 0.95, defaultValue: 0.55 },
  minShotMs: { min: 250, max: 3000, defaultValue: 600 },
} as const;

export const DEFAULT_SCENE_CUT_PARAMS: SceneCutDetectionParams = {
  sensitivity: SCENE_CUT_LIMITS.sensitivity.defaultValue,
  minShotMs: SCENE_CUT_LIMITS.minShotMs.defaultValue,
};

export interface SceneCutScoreSample {
  readonly offsetMs: number;
  readonly score: number;
  readonly isCut: boolean;
}

export interface DetectedSceneCut {
  readonly id: string;
  readonly offsetMs: number;
  readonly confidence: number;
  readonly score: number;
  readonly lumaJump: number;
  readonly histogramDelta: number;
  readonly enabled: boolean;
}

export type SceneAnalysisSourceMode = "video_frames" | "histograms" | "deterministic_fallback";

export interface SceneCutDetectionResult {
  readonly clipDurationMs: number;
  readonly params: SceneCutDetectionParams;
  readonly thresholdScore: number;
  readonly scoreSeries: readonly SceneCutScoreSample[];
  readonly cuts: readonly DetectedSceneCut[];
  readonly sourceMode: SceneAnalysisSourceMode;
}

export interface PlannedShotRange {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
}

export interface BatchSceneSplitPlan {
  readonly clipId: string;
  readonly splitTimestampsAscMs: readonly number[];
  readonly splitTimestampsDescMs: readonly number[];
  readonly resultingClipCount: number;
  readonly shotRangesMs: readonly PlannedShotRange[];
}

const MIN_FLOOR_DB = -96;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function hashSeed(seedText: string): number {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    h ^= seedText.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createPrng(seed: number): () => number {
  let state = seed || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

export function linearAmplitudeToDb(amplitude: number): number {
  const safe = Math.abs(Number.isFinite(amplitude) ? amplitude : 0);
  if (safe <= 1e-5) return MIN_FLOOR_DB;
  const db = 20 * Math.log10(Math.min(1, safe));
  return Number(clamp(db, MIN_FLOOR_DB, 0).toFixed(2));
}

export function dbToLinearAmplitude(db: number): number {
  if (!Number.isFinite(db) || db <= MIN_FLOOR_DB) return 0;
  return clamp(10 ** (db / 20), 0, 1);
}

export function normalizeSilenceDetectionParams(
  input?: Partial<SilenceDetectionParams>,
): SilenceDetectionParams {
  return {
    thresholdDb: Number(
      clamp(
        input?.thresholdDb ?? DEFAULT_SILENCE_DETECTION_PARAMS.thresholdDb,
        SILENCE_DETECTION_LIMITS.thresholdDb.min,
        SILENCE_DETECTION_LIMITS.thresholdDb.max,
      ).toFixed(1),
    ),
    minSilenceMs: Math.round(
      clamp(
        input?.minSilenceMs ?? DEFAULT_SILENCE_DETECTION_PARAMS.minSilenceMs,
        SILENCE_DETECTION_LIMITS.minSilenceMs.min,
        SILENCE_DETECTION_LIMITS.minSilenceMs.max,
      ),
    ),
    paddingMs: Math.round(
      clamp(
        input?.paddingMs ?? DEFAULT_SILENCE_DETECTION_PARAMS.paddingMs,
        SILENCE_DETECTION_LIMITS.paddingMs.min,
        SILENCE_DETECTION_LIMITS.paddingMs.max,
      ),
    ),
    minSpeechMs: Math.round(
      clamp(
        input?.minSpeechMs ?? DEFAULT_SILENCE_DETECTION_PARAMS.minSpeechMs,
        SILENCE_DETECTION_LIMITS.minSpeechMs.min,
        SILENCE_DETECTION_LIMITS.minSpeechMs.max,
      ),
    ),
  };
}

export function normalizeSceneCutParams(
  input?: Partial<SceneCutDetectionParams>,
): SceneCutDetectionParams {
  return {
    sensitivity: Number(
      clamp(
        input?.sensitivity ?? DEFAULT_SCENE_CUT_PARAMS.sensitivity,
        SCENE_CUT_LIMITS.sensitivity.min,
        SCENE_CUT_LIMITS.sensitivity.max,
      ).toFixed(2),
    ),
    minShotMs: Math.round(
      clamp(
        input?.minShotMs ?? DEFAULT_SCENE_CUT_PARAMS.minShotMs,
        SCENE_CUT_LIMITS.minShotMs.min,
        SCENE_CUT_LIMITS.minShotMs.max,
      ),
    ),
  };
}

export function computeEnvelopeFromPcm(
  samples: Float32Array | readonly number[],
  sampleRate: number,
  durationMs?: number,
  windowMs = 20,
): AudioEnvelopeSample[] {
  const safeRate = Math.max(1000, Math.round(sampleRate || 48000));
  const totalSamples = samples.length;
  if (totalSamples === 0) return [];

  const computedDurationMs =
    durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0
      ? Math.round(durationMs)
      : Math.round((totalSamples / safeRate) * 1000);
  if (computedDurationMs <= 0) return [];

  const safeWindowMs = clamp(windowMs, 10, 100);
  const samplesPerWindow = Math.max(1, Math.round((safeRate * safeWindowMs) / 1000));
  const binCount = Math.max(1, Math.ceil(totalSamples / samplesPerWindow));
  const envelope: AudioEnvelopeSample[] = [];

  for (let i = 0; i < binCount; i += 1) {
    const startIdx = i * samplesPerWindow;
    const endIdx = Math.min(totalSamples, startIdx + samplesPerWindow);
    let peak = 0;
    let sumSq = 0;
    const count = Math.max(1, endIdx - startIdx);

    for (let s = startIdx; s < endIdx; s += 1) {
      const val = Math.abs(samples[s] ?? 0);
      if (val > peak) peak = val;
      sumSq += val * val;
    }

    const rms = Math.sqrt(sumSq / count);
    const offsetMs = Math.round((i / binCount) * computedDurationMs);
    const nextOffsetMs = Math.round(((i + 1) / binCount) * computedDurationMs);
    const binDurationMs = Math.max(1, nextOffsetMs - offsetMs);
    const level = rms > 0 ? rms : peak;

    envelope.push({
      offsetMs,
      durationMs: binDurationMs,
      peak: Number(clamp(peak, 0, 1).toFixed(4)),
      rms: Number(clamp(rms, 0, 1).toFixed(4)),
      db: linearAmplitudeToDb(level),
    });
  }

  return envelope;
}

export function computeEnvelopeFromPeaks(
  peaks: readonly number[],
  durationMs: number,
): AudioEnvelopeSample[] {
  const safeDuration = Math.max(0, Math.round(durationMs));
  if (safeDuration <= 0 || peaks.length === 0) return [];

  const count = peaks.length;
  const envelope: AudioEnvelopeSample[] = [];
  for (let i = 0; i < count; i += 1) {
    const peak = clamp(Math.abs(peaks[i] ?? 0), 0, 1);
    const rms = Number((peak * 0.85).toFixed(4));
    const offsetMs = Math.round((i / count) * safeDuration);
    const nextOffsetMs = Math.round(((i + 1) / count) * safeDuration);
    envelope.push({
      offsetMs,
      durationMs: Math.max(1, nextOffsetMs - offsetMs),
      peak: Number(peak.toFixed(4)),
      rms,
      db: linearAmplitudeToDb(peak),
    });
  }
  return envelope;
}

/**
 * ブラウザオフライン検証・メディア未デコード時向けの決定的な発話＋無音エンベロープを生成する。
 */
export function buildDeterministicSpeechEnvelope(
  seedText: string,
  durationMs: number,
  binCount = 120,
): AudioEnvelopeSample[] {
  const safeDuration = Math.max(0, Math.round(durationMs));
  if (safeDuration <= 0) return [];

  const safeBins = Math.max(24, Math.min(240, Math.round(binCount)));
  const rand = createPrng(hashSeed(`silence:${seedText}:${safeDuration}`));

  // 2〜4 個の自然な無音ポーズ区間を配置（発話の合間に 10%〜15% 程度ずつ）
  const pauseCount = safeDuration >= 9000 ? 3 : safeDuration >= 4500 ? 2 : 1;
  const pauses: Array<{ startRatio: number; endRatio: number }> = [];
  const step = 1 / (pauseCount + 1);

  for (let i = 0; i < pauseCount; i += 1) {
    const center = step * (i + 1) + (rand() - 0.5) * 0.06;
    const widthRatio = Math.max(0.08, Math.min(0.15, 900 / Math.max(safeDuration, 2000)));
    const startRatio = clamp(center - widthRatio / 2, 0.08, 0.86);
    const endRatio = clamp(startRatio + widthRatio, startRatio + 0.06, 0.94);
    pauses.push({ startRatio, endRatio });
  }

  const envelope: AudioEnvelopeSample[] = [];
  for (let i = 0; i < safeBins; i += 1) {
    const ratio = (i + 0.5) / safeBins;
    const inPause = pauses.some((p) => ratio >= p.startRatio && ratio <= p.endRatio);
    const offsetMs = Math.round((i / safeBins) * safeDuration);
    const nextOffsetMs = Math.round(((i + 1) / safeBins) * safeDuration);
    const binDurationMs = Math.max(1, nextOffsetMs - offsetMs);

    let peak: number;
    if (inPause) {
      // 無音区間: -54dB 〜 -42dB 付近
      const db = -54 + rand() * 11;
      peak = dbToLinearAmplitude(db);
    } else {
      // 発話区間: 抑揚のある -20dB 〜 -7dB 付近
      const syllableWave = 0.5 + 0.5 * Math.sin(i * 0.85 + rand() * 0.6);
      const db = -20 + syllableWave * 12 + (rand() - 0.5) * 3;
      peak = dbToLinearAmplitude(db);
    }

    const rms = Number((peak * 0.82).toFixed(4));
    envelope.push({
      offsetMs,
      durationMs: binDurationMs,
      peak: Number(clamp(peak, 0, 1).toFixed(4)),
      rms,
      db: linearAmplitudeToDb(rms > 0 ? rms : peak),
    });
  }

  return envelope;
}

function isFetchableMediaUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  return /^(?:https?:|blob:|data:|shitateya-media:)/i.test(url.trim());
}

const browserMediaBlobUrls = new Map<string, string>();

export function registerBrowserMediaBlobUrl(sourcePath: string, blobUrl: string): void {
  if (!sourcePath.trim() || !blobUrl.trim()) return;
  const previous = browserMediaBlobUrls.get(sourcePath);
  if (previous && previous !== blobUrl && typeof URL !== "undefined") {
    try {
      URL.revokeObjectURL(previous);
    } catch {
      // ignore revoke error in restricted environments
    }
  }
  browserMediaBlobUrls.set(sourcePath, blobUrl);
}

export function resolveBrowserMediaBlobUrl(sourcePath: string | null | undefined): string | null {
  if (!sourcePath) return null;
  return browserMediaBlobUrls.get(sourcePath) ?? null;
}

function mixAudioBufferToMono(audioBuffer: AudioBuffer): Float32Array {
  const length = audioBuffer.length;
  const channels = Math.max(1, audioBuffer.numberOfChannels);
  if (channels === 1) {
    return audioBuffer.getChannelData(0);
  }
  const mono = new Float32Array(length);
  for (let c = 0; c < channels; c += 1) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < length; i += 1) {
      mono[i] += data[i] / channels;
    }
  }
  return mono;
}

/**
 * Web Audio API で実メディア URL の音声波形エンベロープを抽出する。
 * デコード不可・オフライン時は waveformPeaks または決定的なフォールバックへ安全にフォールバックする。
 */
export async function extractEnvelopeFromMediaUrl(options: {
  readonly mediaUrl?: string | null;
  readonly waveformPeaks?: readonly number[];
  readonly seedText: string;
  readonly durationMs: number;
  readonly sourceInMs?: number;
  readonly windowMs?: number;
}): Promise<{
  readonly envelope: readonly AudioEnvelopeSample[];
  readonly sourceMode: SilenceAnalysisSourceMode;
}> {
  const safeDuration = Math.max(0, Math.round(options.durationMs));
  if (safeDuration <= 0) {
    return { envelope: [], sourceMode: "deterministic_fallback" };
  }

  if (
    isFetchableMediaUrl(options.mediaUrl) &&
    typeof fetch === "function" &&
    typeof window !== "undefined"
  ) {
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      let ctx: AudioContext | null = null;
      try {
        const res = await fetch(options.mediaUrl);
        if (res.ok) {
          const arrayBuffer = await res.arrayBuffer();
          ctx = new AudioCtx();
          const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
          const mono = mixAudioBufferToMono(decoded);
          const startSample = Math.max(
            0,
            Math.min(
              mono.length,
              Math.round(((options.sourceInMs ?? 0) / 1000) * decoded.sampleRate),
            ),
          );
          const endSample = Math.max(
            startSample + 1,
            Math.min(
              mono.length,
              startSample + Math.round((safeDuration / 1000) * decoded.sampleRate),
            ),
          );
          const sliced = mono.subarray(startSample, endSample);
          if (sliced.length > 0) {
            return {
              envelope: computeEnvelopeFromPcm(
                sliced,
                decoded.sampleRate,
                safeDuration,
                options.windowMs ?? 25,
              ),
              sourceMode: "webaudio",
            };
          }
        }
      } catch {
        // ブラウザのメディア未ロード・CORS・非音声メディア時はフォールバックへ進む
      } finally {
        if (ctx) {
          await ctx.close().catch(() => {});
        }
      }
    }
  }

  const validPeaks = options.waveformPeaks?.filter((v) => Number.isFinite(v) && v >= 0) ?? [];
  if (validPeaks.length >= 8) {
    const minPeak = Math.min(...validPeaks);
    const maxPeak = Math.max(...validPeaks);
    if (maxPeak - minPeak > 0.01) {
      return {
        envelope: computeEnvelopeFromPeaks(validPeaks, safeDuration),
        sourceMode: "waveform_peaks",
      };
    }
  }

  return {
    envelope: buildDeterministicSpeechEnvelope(options.seedText, safeDuration),
    sourceMode: "deterministic_fallback",
  };
}

function summarizeRangeDb(
  envelope: readonly AudioEnvelopeSample[],
  startMs: number,
  endMs: number,
): { readonly peakDb: number; readonly avgDb: number } {
  let peakDb = MIN_FLOOR_DB;
  let sumDb = 0;
  let count = 0;

  for (const frame of envelope) {
    const frameEnd = frame.offsetMs + frame.durationMs;
    if (frameEnd <= startMs || frame.offsetMs >= endMs) continue;
    if (frame.db > peakDb) peakDb = frame.db;
    sumDb += frame.db;
    count += 1;
  }

  if (count === 0) {
    return { peakDb: MIN_FLOOR_DB, avgDb: MIN_FLOOR_DB };
  }
  return {
    peakDb: Number(peakDb.toFixed(1)),
    avgDb: Number((sumDb / count).toFixed(1)),
  };
}

/**
 * 音声エンベロープから無音区間と発話区間を検出し、発話前後余白（paddingMs）を守った
 * ジャンプカット用の発話セグメント・無音セグメント・短縮見込み時間を返す。
 */
export function detectSilenceAndSpeechSegments(
  input: SilenceDetectionInput,
  rawParams?: Partial<SilenceDetectionParams>,
): SilenceDetectionResult {
  const params = normalizeSilenceDetectionParams(rawParams);
  const clipDurationMs = Math.max(0, Math.round(input.durationMs));

  let envelope: readonly AudioEnvelopeSample[] = [];
  let sourceMode: SilenceAnalysisSourceMode = input.sourceMode ?? "waveform_peaks";

  if (input.envelope && input.envelope.length > 0) {
    envelope = input.envelope;
  } else if (input.pcm && input.pcm.samples.length > 0) {
    envelope = computeEnvelopeFromPcm(
      input.pcm.samples,
      input.pcm.sampleRate,
      clipDurationMs,
      input.pcm.windowMs,
    );
    sourceMode = input.sourceMode ?? "pcm";
  } else if (input.peaks && input.peaks.length > 0) {
    envelope = computeEnvelopeFromPeaks(input.peaks, clipDurationMs);
    sourceMode = input.sourceMode ?? "waveform_peaks";
  }

  if (clipDurationMs <= 0 || envelope.length === 0) {
    return {
      clipDurationMs,
      params,
      envelope,
      speechSegments: [],
      silenceSegments: [],
      totalSpeechMs: 0,
      totalSavedMs: 0,
      savedPercent: 0,
      sourceMode,
    };
  }

  // 1. しきい値未満の連続無音ランを抽出
  const rawSilentRuns: Array<{ startMs: number; endMs: number }> = [];
  let runStartMs: number | null = null;
  let runEndMs = 0;

  for (const frame of envelope) {
    const frameStart = clamp(frame.offsetMs, 0, clipDurationMs);
    const frameEnd = clamp(frame.offsetMs + frame.durationMs, frameStart, clipDurationMs);
    const isSilent = frame.db < params.thresholdDb;

    if (isSilent) {
      if (runStartMs === null) {
        runStartMs = frameStart;
      }
      runEndMs = frameEnd;
    } else if (runStartMs !== null) {
      rawSilentRuns.push({ startMs: runStartMs, endMs: runEndMs });
      runStartMs = null;
    }
  }
  if (runStartMs !== null) {
    rawSilentRuns.push({ startMs: runStartMs, endMs: clipDurationMs });
  }

  // 2. 最短無音時間以上のみ採用し、発話の前後余白（paddingMs）を削り込んで保護する
  const paddedCuts: Array<{ startMs: number; endMs: number }> = [];
  for (const run of rawSilentRuns) {
    const rawDur = run.endMs - run.startMs;
    if (rawDur < params.minSilenceMs) continue;

    const touchesStart = run.startMs <= 0;
    const touchesEnd = run.endMs >= clipDurationMs;

    const cutStart = touchesStart ? 0 : Math.min(clipDurationMs, run.startMs + params.paddingMs);
    const cutEnd = touchesEnd ? clipDurationMs : Math.max(0, run.endMs - params.paddingMs);

    if (cutEnd > cutStart) {
      paddedCuts.push({ startMs: Math.round(cutStart), endMs: Math.round(cutEnd) });
    }
  }

  // 3. カット区間の補集合から発話候補区間を組み立て、minSpeechMs 未満のノイズ断片を除外
  const candidateSpeech: Array<{ startMs: number; endMs: number }> = [];
  let cursor = 0;
  for (const cut of paddedCuts) {
    if (cut.startMs > cursor) {
      candidateSpeech.push({ startMs: cursor, endMs: cut.startMs });
    }
    cursor = Math.max(cursor, cut.endMs);
  }
  if (cursor < clipDurationMs) {
    candidateSpeech.push({ startMs: cursor, endMs: clipDurationMs });
  }

  const keptSpeechRaw = candidateSpeech.filter(
    (seg) => seg.endMs - seg.startMs >= params.minSpeechMs,
  );

  // 4. 確定した発話区間から、重なりも隙間もない完全分割の無音区間を再構築する
  const speechSegments: SpeechSegment[] = keptSpeechRaw.map((seg, idx) => {
    const stats = summarizeRangeDb(envelope, seg.startMs, seg.endMs);
    return {
      id: `speech_${idx + 1}`,
      startMs: seg.startMs,
      endMs: seg.endMs,
      durationMs: seg.endMs - seg.startMs,
      peakDb: stats.peakDb,
      avgDb: stats.avgDb,
    };
  });

  const silenceSegments: SilenceSegment[] = [];
  let silCursor = 0;
  for (const seg of speechSegments) {
    if (seg.startMs > silCursor) {
      const stats = summarizeRangeDb(envelope, silCursor, seg.startMs);
      silenceSegments.push({
        id: `silence_${silenceSegments.length + 1}`,
        startMs: silCursor,
        endMs: seg.startMs,
        durationMs: seg.startMs - silCursor,
        avgDb: stats.avgDb,
      });
    }
    silCursor = seg.endMs;
  }
  if (silCursor < clipDurationMs) {
    const stats = summarizeRangeDb(envelope, silCursor, clipDurationMs);
    silenceSegments.push({
      id: `silence_${silenceSegments.length + 1}`,
      startMs: silCursor,
      endMs: clipDurationMs,
      durationMs: clipDurationMs - silCursor,
      avgDb: stats.avgDb,
    });
  }

  const totalSpeechMs = speechSegments.reduce((acc, seg) => acc + seg.durationMs, 0);
  const totalSavedMs = Math.max(0, clipDurationMs - totalSpeechMs);
  const savedPercent =
    clipDurationMs > 0 ? Number(((totalSavedMs / clipDurationMs) * 100).toFixed(1)) : 0;

  return {
    clipDurationMs,
    params,
    envelope,
    speechSegments,
    silenceSegments,
    totalSpeechMs,
    totalSavedMs,
    savedPercent,
    sourceMode,
  };
}

function resolveClipPlaybackSpeed(clip: SilenceCutClipInput): number {
  if (typeof clip.speed === "number" && Number.isFinite(clip.speed) && clip.speed > 0) {
    return clip.speed;
  }
  const speedEffect = clip.effects?.find((fx) => fx.enabled && fx.kind === "speed");
  const intensity = speedEffect?.intensity;
  if (typeof intensity === "number" && Number.isFinite(intensity) && intensity > 0) {
    return intensity;
  }
  return 1;
}

/**
 * 選択クリップの発話区間だけを隙間なく詰め、同一トラック上の後続クリップを
 * totalSavedMs 分だけ左へリップル移動する編集計画を純粋に生成する。
 */
export function planSilenceRippleCutEdits(
  clip: SilenceCutClipInput,
  speechSegments: readonly SpeechSegment[],
  downstreamClips: readonly DownstreamClipInput[],
): SilenceRippleCutPlan {
  const originalStartMs = Math.max(0, Math.round(clip.startMs));
  const originalDurationMs = Math.max(0, Math.round(clip.durationMs));
  const originalEndMs = originalStartMs + originalDurationMs;
  const speed = resolveClipPlaybackSpeed(clip);

  const normalizedSegments = [...speechSegments]
    .map((seg) => {
      const startMs = Math.round(clamp(seg.startMs, 0, originalDurationMs));
      const endMs = Math.round(clamp(seg.endMs, startMs, originalDurationMs));
      return { startMs, endMs };
    })
    .filter((seg) => seg.endMs > seg.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  let cursorMs = originalStartMs;
  const replacementClips: PlannedSpeechClip[] = normalizedSegments.map((seg, idx) => {
    const durationMs = seg.endMs - seg.startMs;
    const planned: PlannedSpeechClip = {
      id: `${clip.id}_cut_${idx + 1}`,
      name: normalizedSegments.length === 1 ? clip.name : `${clip.name} (${idx + 1})`,
      sourcePath: clip.sourcePath,
      startMs: cursorMs,
      durationMs,
      sourceInMs: Math.max(0, Math.round(clip.sourceInMs + seg.startMs * speed)),
      sourceOffsetStartMs: seg.startMs,
      sourceOffsetEndMs: seg.endMs,
    };
    cursorMs += durationMs;
    return planned;
  });

  const totalKeptMs = cursorMs - originalStartMs;
  const totalSavedMs = Math.max(0, originalDurationMs - totalKeptMs);
  const savedPercent =
    originalDurationMs > 0 ? Number(((totalSavedMs / originalDurationMs) * 100).toFixed(1)) : 0;

  // 後続クリップを startMs 昇順で左詰めすれば、移動中の重なりは一切発生しない
  const downstreamShifts: PlannedDownstreamShift[] =
    totalSavedMs > 0
      ? [...downstreamClips]
          .filter((other) => other.id !== clip.id && other.startMs >= originalEndMs)
          .sort((a, b) => a.startMs - b.startMs)
          .map((other) => {
            const fromStartMs = Math.max(0, Math.round(other.startMs));
            const toStartMs = Math.max(cursorMs, fromStartMs - totalSavedMs);
            return {
              clipId: other.id,
              fromStartMs,
              toStartMs,
              deltaMs: toStartMs - fromStartMs,
            };
          })
      : [];

  const isUnchangedSingleClip =
    replacementClips.length === 1 &&
    replacementClips[0].startMs === originalStartMs &&
    replacementClips[0].durationMs === originalDurationMs &&
    replacementClips[0].sourceInMs === Math.max(0, Math.round(clip.sourceInMs));

  return {
    targetClipId: clip.id,
    originalStartMs,
    originalDurationMs,
    replacementClips,
    downstreamShifts,
    totalKeptMs,
    totalSavedMs,
    savedPercent,
    hasChanges: !isUnchangedSingleClip && (totalSavedMs > 0 || replacementClips.length > 1),
  };
}

function normalizeDistribution(bins: readonly number[]): number[] {
  if (bins.length === 0) return [];
  let sum = 0;
  for (const val of bins) {
    if (Number.isFinite(val) && val > 0) sum += val;
  }
  if (sum <= 0) {
    const uniform = 1 / bins.length;
    return bins.map(() => uniform);
  }
  return bins.map((val) => (Number.isFinite(val) && val > 0 ? val / sum : 0));
}

function computeHistogramDelta(prev: FrameLumaHistogram, curr: FrameLumaHistogram): number {
  const p = normalizeDistribution(prev.lumaBins);
  const q = normalizeDistribution(curr.lumaBins);
  const len = Math.min(p.length, q.length);
  if (len === 0) return 0;

  let l1Sum = 0;
  let chiSqSum = 0;
  for (let i = 0; i < len; i += 1) {
    const diff = Math.abs(p[i] - q[i]);
    l1Sum += diff;
    const denom = p[i] + q[i];
    if (denom > 1e-6) {
      chiSqSum += (diff * diff) / denom;
    }
  }
  const l1Norm = clamp(0.5 * l1Sum, 0, 1);
  const chiSqNorm = clamp(0.5 * chiSqSum, 0, 1);

  if (prev.colorBins && curr.colorBins && prev.colorBins.length > 0 && curr.colorBins.length > 0) {
    const cp = normalizeDistribution(prev.colorBins);
    const cq = normalizeDistribution(curr.colorBins);
    const cLen = Math.min(cp.length, cq.length);
    let colorL1 = 0;
    for (let i = 0; i < cLen; i += 1) {
      colorL1 += Math.abs(cp[i] - cq[i]);
    }
    const colorNorm = clamp(0.5 * colorL1, 0, 1);
    return clamp(0.45 * chiSqNorm + 0.3 * l1Norm + 0.25 * colorNorm, 0, 1);
  }

  return clamp(0.6 * chiSqNorm + 0.4 * l1Norm, 0, 1);
}

/**
 * 連続フレームの輝度ヒストグラム差分と平均輝度ジャンプからシーン切り替わり点を検出し、
 * minShotMs による近接誤検出抑制と信頼度スコアを算出する。
 */
export function detectSceneCutsFromFrames(
  frames: readonly FrameLumaHistogram[],
  durationMs: number,
  rawParams?: Partial<SceneCutDetectionParams>,
  sourceMode: SceneAnalysisSourceMode = "histograms",
): SceneCutDetectionResult {
  const params = normalizeSceneCutParams(rawParams);
  const clipDurationMs = Math.max(0, Math.round(durationMs));
  const thresholdScore = Number(clamp(0.78 - params.sensitivity * 0.68, 0.08, 0.85).toFixed(3));

  const sortedFrames = [...frames]
    .filter((f) => Number.isFinite(f.offsetMs) && f.offsetMs >= 0 && f.offsetMs <= clipDurationMs)
    .sort((a, b) => a.offsetMs - b.offsetMs);

  if (clipDurationMs <= 0 || sortedFrames.length < 2) {
    return {
      clipDurationMs,
      params,
      thresholdScore,
      scoreSeries: [],
      cuts: [],
      sourceMode,
    };
  }

  interface RawCutCandidate {
    readonly offsetMs: number;
    readonly score: number;
    readonly lumaJump: number;
    readonly histogramDelta: number;
  }

  const rawScores: RawCutCandidate[] = [];
  for (let i = 1; i < sortedFrames.length; i += 1) {
    const prev = sortedFrames[i - 1];
    const curr = sortedFrames[i];
    const histogramDelta = computeHistogramDelta(prev, curr);
    const lumaJump = clamp(Math.abs(curr.meanLuma - prev.meanLuma), 0, 1);
    const score = clamp(0.72 * histogramDelta + 0.28 * lumaJump, 0, 1);
    rawScores.push({
      offsetMs: Math.round(curr.offsetMs),
      score: Number(score.toFixed(4)),
      lumaJump: Number(lumaJump.toFixed(4)),
      histogramDelta: Number(histogramDelta.toFixed(4)),
    });
  }

  // minShotMs デバウンス付きピーク選出（クリップ両端の極小断片も除外）
  const eligible = rawScores.filter(
    (item) =>
      item.score >= thresholdScore &&
      item.offsetMs >= params.minShotMs &&
      clipDurationMs - item.offsetMs >= params.minShotMs,
  );

  const accepted: RawCutCandidate[] = [];
  for (const candidate of eligible) {
    const prevAccepted = accepted[accepted.length - 1];
    if (!prevAccepted) {
      accepted.push(candidate);
      continue;
    }
    if (candidate.offsetMs - prevAccepted.offsetMs < params.minShotMs) {
      if (candidate.score > prevAccepted.score) {
        accepted[accepted.length - 1] = candidate;
      }
    } else {
      accepted.push(candidate);
    }
  }

  const acceptedOffsetSet = new Set(accepted.map((item) => item.offsetMs));
  const scoreSeries: SceneCutScoreSample[] = rawScores.map((item) => ({
    offsetMs: item.offsetMs,
    score: item.score,
    isCut: acceptedOffsetSet.has(item.offsetMs),
  }));

  const cuts: DetectedSceneCut[] = accepted.map((item, idx) => {
    const excessRatio = (item.score - thresholdScore) / Math.max(0.12, 1 - thresholdScore);
    const confidence = Number(clamp(0.45 + excessRatio * 0.55, 0.45, 1).toFixed(2));
    return {
      id: `scene_cut_${idx + 1}`,
      offsetMs: item.offsetMs,
      confidence,
      score: item.score,
      lumaJump: item.lumaJump,
      histogramDelta: item.histogramDelta,
      enabled: true,
    };
  });

  return {
    clipDurationMs,
    params,
    thresholdScore,
    scoreSeries,
    cuts,
    sourceMode,
  };
}

/**
 * 選択クリップに対するシーン一括分割計画を生成する。
 * `splitTimestampsDescMs` を降順に実行することで、常に元の clip.id に対して安全に連続分割できる。
 */
export function planBatchSceneSplits(
  clip: Pick<TimelineClipDto_Serialize, "id" | "startMs" | "durationMs">,
  cuts: readonly Pick<DetectedSceneCut, "offsetMs" | "enabled">[],
): BatchSceneSplitPlan {
  const startMs = Math.max(0, Math.round(clip.startMs));
  const durationMs = Math.max(0, Math.round(clip.durationMs));
  const endMs = startMs + durationMs;

  const uniqueAsc = Array.from(
    new Set(
      cuts
        .filter((cut) => cut.enabled !== false)
        .map((cut) => startMs + Math.round(cut.offsetMs))
        .filter((ts) => ts > startMs && ts < endMs),
    ),
  ).sort((a, b) => a - b);

  const desc = [...uniqueAsc].reverse();

  const shotRangesMs: PlannedShotRange[] = [];
  let cursor = startMs;
  for (const splitTs of uniqueAsc) {
    shotRangesMs.push({
      startMs: cursor,
      endMs: splitTs,
      durationMs: splitTs - cursor,
    });
    cursor = splitTs;
  }
  if (durationMs > 0) {
    shotRangesMs.push({
      startMs: cursor,
      endMs,
      durationMs: endMs - cursor,
    });
  }

  return {
    clipId: clip.id,
    splitTimestampsAscMs: uniqueAsc,
    splitTimestampsDescMs: desc,
    resultingClipCount: uniqueAsc.length + 1,
    shotRangesMs,
  };
}

function buildGaussianHistogram(
  binCount: number,
  peakCenter: number,
  spread: number,
  rand: () => number,
): number[] {
  const bins: number[] = [];
  let sum = 0;
  for (let i = 0; i < binCount; i += 1) {
    const x = (i + 0.5) / binCount;
    const dist = (x - peakCenter) / Math.max(0.05, spread);
    const val = Math.exp(-0.5 * dist * dist) + rand() * 0.035;
    bins.push(val);
    sum += val;
  }
  return bins.map((v) => Number((v / Math.max(1e-6, sum)).toFixed(4)));
}

/**
 * ブラウザオフライン検証・静止画クリップ等向けの決定的な複数ショット輝度ヒストグラム列を生成する。
 */
export function buildDeterministicSceneHistograms(
  seedText: string,
  durationMs: number,
  sampleStepMs = 200,
): FrameLumaHistogram[] {
  const safeDuration = Math.max(0, Math.round(durationMs));
  if (safeDuration <= 0) return [];

  const rand = createPrng(hashSeed(`scene:${seedText}:${safeDuration}`));
  const shotCount = safeDuration >= 9000 ? 4 : safeDuration >= 4500 ? 3 : 2;
  const boundaries: number[] = [0];
  for (let i = 1; i < shotCount; i += 1) {
    const ratio = i / shotCount + (rand() - 0.5) * 0.08;
    const boundaryMs = Math.round(clamp(ratio * safeDuration, 700, safeDuration - 700));
    if (boundaryMs - boundaries[boundaries.length - 1] >= 700) {
      boundaries.push(boundaryMs);
    }
  }
  boundaries.push(safeDuration);

  // 各ショットに明確に異なる輝度中心・色分布を割り当てる
  const shotProfiles = [
    { lumaCenter: 0.2, spread: 0.12, colorPeak: 0.18 },
    { lumaCenter: 0.78, spread: 0.11, colorPeak: 0.72 },
    { lumaCenter: 0.46, spread: 0.1, colorPeak: 0.42 },
    { lumaCenter: 0.88, spread: 0.09, colorPeak: 0.85 },
  ];

  const step = Math.max(100, Math.round(sampleStepMs));
  const frames: FrameLumaHistogram[] = [];

  for (let offsetMs = 0; offsetMs <= safeDuration; offsetMs += step) {
    let shotIdx = 0;
    for (let b = 0; b < boundaries.length - 1; b += 1) {
      if (offsetMs >= boundaries[b] && offsetMs < boundaries[b + 1]) {
        shotIdx = b;
        break;
      }
      if (offsetMs === safeDuration) {
        shotIdx = Math.max(0, boundaries.length - 2);
      }
    }
    const profile = shotProfiles[shotIdx % shotProfiles.length];
    const jitter = (rand() - 0.5) * 0.025;
    const meanLuma = Number(clamp(profile.lumaCenter + jitter, 0.04, 0.96).toFixed(4));
    frames.push({
      offsetMs,
      lumaBins: buildGaussianHistogram(16, meanLuma, profile.spread, rand),
      meanLuma,
      colorBins: buildGaussianHistogram(12, profile.colorPeak + jitter, 0.14, rand),
    });
  }

  return frames;
}

function extractHistogramFromRgba(data: Uint8ClampedArray, offsetMs: number): FrameLumaHistogram {
  const lumaBins = new Array<number>(16).fill(0);
  const colorBins = new Array<number>(24).fill(0);
  const pixelCount = Math.max(1, Math.floor(data.length / 4));
  let lumaSum = 0;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lumaSum += luma;

    const lBin = Math.min(15, Math.floor(luma * 16));
    lumaBins[lBin] += 1;

    colorBins[Math.min(7, Math.floor(r * 8))] += 1;
    colorBins[8 + Math.min(7, Math.floor(g * 8))] += 1;
    colorBins[16 + Math.min(7, Math.floor(b * 8))] += 1;
  }

  return {
    offsetMs: Math.round(offsetMs),
    lumaBins: lumaBins.map((count) => Number((count / pixelCount).toFixed(4))),
    meanLuma: Number((lumaSum / pixelCount).toFixed(4)),
    colorBins: colorBins.map((count) => Number((count / (pixelCount * 3)).toFixed(4))),
  };
}

/**
 * HTML5 `<video>` + オフスクリーン `<canvas>` で実動画フレームをサンプリングし、
 * 輝度・色ヒストグラム列を抽出する。取得不可・オフライン時は決定的フォールバックを返す。
 */
export async function sampleVideoFrameHistograms(options: {
  readonly videoUrl?: string | null;
  readonly seedText: string;
  readonly durationMs: number;
  readonly sourceInMs?: number;
  readonly maxSamples?: number;
}): Promise<{
  readonly frames: readonly FrameLumaHistogram[];
  readonly sourceMode: SceneAnalysisSourceMode;
}> {
  const safeDuration = Math.max(0, Math.round(options.durationMs));
  if (safeDuration <= 0) {
    return { frames: [], sourceMode: "deterministic_fallback" };
  }

  if (
    isFetchableMediaUrl(options.videoUrl) &&
    typeof document !== "undefined" &&
    typeof HTMLVideoElement !== "undefined"
  ) {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.preload = "auto";
    video.playsInline = true;

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("video metadata timeout")), 2000);
        video.onloadedmetadata = () => {
          clearTimeout(timer);
          resolve();
        };
        video.onerror = () => {
          clearTimeout(timer);
          reject(new Error("video load failed"));
        };
        video.src = options.videoUrl ?? "";
      });

      const canvas = document.createElement("canvas");
      canvas.width = 32;
      canvas.height = 18;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx && video.videoWidth > 0 && video.videoHeight > 0) {
        const sampleCount = Math.max(12, Math.min(options.maxSamples ?? 48, 64));
        const sourceInSec = Math.max(0, (options.sourceInMs ?? 0) / 1000);
        const videoDurationSec = Number.isFinite(video.duration)
          ? video.duration
          : safeDuration / 1000;
        const frames: FrameLumaHistogram[] = [];

        for (let i = 0; i <= sampleCount; i += 1) {
          const offsetMs = Math.round((i / sampleCount) * safeDuration);
          const targetSec = clamp(
            sourceInSec + offsetMs / 1000,
            0,
            Math.max(0, videoDurationSec - 0.02),
          );
          await new Promise<void>((resolve, reject) => {
            const seekTimer = setTimeout(() => reject(new Error("seek timeout")), 450);
            video.onseeked = () => {
              clearTimeout(seekTimer);
              resolve();
            };
            video.currentTime = targetSec;
          });
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          frames.push(extractHistogramFromRgba(imageData.data, offsetMs));
        }

        if (frames.length >= 2) {
          return { frames, sourceMode: "video_frames" };
        }
      }
    } catch {
      // デコード不可・CORS・動画以外のアセットは決定的フォールバックへ進む
    } finally {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
  }

  return {
    frames: buildDeterministicSceneHistograms(options.seedText, safeDuration),
    sourceMode: "deterministic_fallback",
  };
}
