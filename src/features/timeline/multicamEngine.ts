export type MulticamAngleIndex = 1 | 2 | 3 | 4;

export type MulticamAudioMode = "follow_video" | "lock_cam1";

export interface MulticamAngle {
  readonly id: string;
  readonly index: MulticamAngleIndex;
  readonly label: string;
  readonly assetId: string;
  readonly assetName: string;
  readonly durationMs: number;
  /**
   * マスタータイムライン基準の開始オフセット (ms)。
   * 正の値: このカメラが基準より遅れて収録開始した（sourceMs = timelineMs - syncOffsetMs）。
   * 負の値: このカメラが基準より早く収録開始した（sourceMs = timelineMs - syncOffsetMs）。
   */
  readonly syncOffsetMs: number;
  readonly audioFollowsVideo: boolean;
  readonly colorHex: string;
  readonly waveformPeaks?: readonly number[];
}

export interface MulticamCut {
  readonly id: string;
  readonly startMs: number;
  readonly angleId: string;
}

export interface MulticamSegment {
  readonly cutId: string | null;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly angleId: string;
  readonly angleIndex: MulticamAngleIndex;
  readonly angleLabel: string;
  readonly colorHex: string;
  readonly sourceInMs: number;
  readonly sourceOutMs: number;
  readonly assetId: string;
  readonly assetName: string;
}

export interface MulticamGroup {
  readonly id: string;
  readonly name: string;
  readonly angles: readonly MulticamAngle[];
  readonly cuts: readonly MulticamCut[];
  readonly audioMode: MulticamAudioMode;
  readonly referenceAngleId?: string;
  /** 利用者が手動で「未割当」にしたカメラ枠。素材追加時の自動補完で上書きしないために保持する。 */
  readonly manuallyClearedSlots?: readonly MulticamAngleIndex[];
}

export interface AudioSyncEstimate {
  readonly offsetMs: number;
  readonly confidence: number;
  readonly peakCorrelation: number;
  readonly lagBins: number;
}

export interface AutoSyncAnglesResult {
  readonly angles: MulticamAngle[];
  readonly referenceAngleId: string | null;
  readonly estimates: Record<string, AudioSyncEstimate>;
}

export interface CompiledMulticamTimelineClip {
  readonly id: string;
  readonly trackId: string;
  readonly assetId: string;
  readonly assetName: string;
  readonly name: string;
  readonly angleId: string;
  readonly angleIndex: MulticamAngleIndex;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly sourceInMs: number;
  readonly sourceOutMs: number;
  readonly audioMuted: boolean;
  readonly audioSourceAngleId: string;
  readonly audioSourceAssetId: string;
  readonly audioSourceInMs: number;
  readonly audioSourceOutMs: number;
  readonly colorHex: string;
}

export const MIN_MULTICAM_ANGLES = 2;
export const MAX_MULTICAM_ANGLES = 4;

export const DEFAULT_MULTICAM_ANGLE_COLORS: readonly [string, string, string, string] = [
  "#4b8df8",
  "#10b981",
  "#f59e0b",
  "#a855f7",
];

export const MULTICAM_OFFSET_NUDGE_STEPS_MS = [-100, -10, 10, 100] as const;

const MIN_CORRELATION_OVERLAP_BINS = 8;
const VARIANCE_EPSILON = 1e-12;

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function sanitizePeaks(peaks: readonly number[]): Float64Array {
  const sanitized = new Float64Array(peaks.length);
  for (let i = 0; i < peaks.length; i += 1) {
    const raw = peaks[i];
    sanitized[i] = Number.isFinite(raw) ? raw : 0;
  }
  return sanitized;
}

function computeNormalizedCrossCorrelationAtLag(
  ref: Float64Array,
  target: Float64Array,
  lagBins: number,
  minOverlap: number,
): { correlation: number; overlap: number } | null {
  const startI = Math.max(0, lagBins);
  const endI = Math.min(ref.length, target.length + lagBins);
  const overlap = endI - startI;
  if (overlap < minOverlap) {
    return null;
  }

  let sumRef = 0;
  let sumTarget = 0;
  for (let i = startI; i < endI; i += 1) {
    sumRef += ref[i];
    sumTarget += target[i - lagBins];
  }
  const meanRef = sumRef / overlap;
  const meanTarget = sumTarget / overlap;

  let numerator = 0;
  let varianceRef = 0;
  let varianceTarget = 0;
  for (let i = startI; i < endI; i += 1) {
    const dr = ref[i] - meanRef;
    const dt = target[i - lagBins] - meanTarget;
    numerator += dr * dt;
    varianceRef += dr * dr;
    varianceTarget += dt * dt;
  }

  if (varianceRef <= VARIANCE_EPSILON || varianceTarget <= VARIANCE_EPSILON) {
    return { correlation: 0, overlap };
  }

  const denominator = Math.sqrt(varianceRef * varianceTarget);
  const correlation = clampNumber(numerator / denominator, -1, 1);
  return { correlation, overlap };
}

/**
 * 基準カメラと対象カメラの音声波形ピーク列からゼロ平均正規化相互相関 (ZNCC) を計算し、
 * 対象カメラの開始ズレ (offsetMs) と信頼度 (0..1) を推定する。
 *
 * 符号規約:
 * `reference[i]` と `target[i - lagBins]` を照合する。
 * 対象カメラが基準より +400ms 遅れて収録開始した場合、`offsetMs = +400` を返し、
 * タイムライン時刻 `t` における対象カメラの元映像時刻は `t - offsetMs` となる。
 */
export function estimateAudioSyncOffsetMs(
  referencePeaks: readonly number[],
  targetPeaks: readonly number[],
  msPerBin: number,
  maxShiftMs?: number,
): AudioSyncEstimate {
  if (
    referencePeaks.length === 0 ||
    targetPeaks.length === 0 ||
    !Number.isFinite(msPerBin) ||
    msPerBin <= 0
  ) {
    return { offsetMs: 0, confidence: 0, peakCorrelation: 0, lagBins: 0 };
  }

  const ref = sanitizePeaks(referencePeaks);
  const target = sanitizePeaks(targetPeaks);
  const shorterLen = Math.min(ref.length, target.length);
  const minOverlap = Math.max(
    1,
    Math.min(shorterLen, Math.max(MIN_CORRELATION_OVERLAP_BINS, Math.floor(shorterLen * 0.25))),
  );

  const maxFeasibleLagBins = Math.max(0, Math.max(ref.length, target.length) - minOverlap);
  const requestedLagBins =
    maxShiftMs !== undefined && Number.isFinite(maxShiftMs) && maxShiftMs >= 0
      ? Math.floor(maxShiftMs / msPerBin)
      : Math.floor(shorterLen * 0.5);
  const searchRadiusBins = Math.min(maxFeasibleLagBins, Math.max(0, requestedLagBins));

  const correlationsByLag = new Map<number, number>();
  let bestLag = 0;
  let bestCorrelation = Number.NEGATIVE_INFINITY;
  let bestOverlap = 0;

  for (let lag = -searchRadiusBins; lag <= searchRadiusBins; lag += 1) {
    const evaluated = computeNormalizedCrossCorrelationAtLag(ref, target, lag, minOverlap);
    if (!evaluated) {
      continue;
    }
    correlationsByLag.set(lag, evaluated.correlation);
    const isBetter =
      evaluated.correlation > bestCorrelation + 1e-9 ||
      (Math.abs(evaluated.correlation - bestCorrelation) <= 1e-9 &&
        Math.abs(lag) < Math.abs(bestLag));
    if (isBetter) {
      bestCorrelation = evaluated.correlation;
      bestLag = lag;
      bestOverlap = evaluated.overlap;
    }
  }

  if (!Number.isFinite(bestCorrelation) || bestCorrelation <= 0) {
    return { offsetMs: 0, confidence: 0, peakCorrelation: 0, lagBins: 0 };
  }

  // サブビン放物線補間（左右対称ピークでは delta = 0 になり整数ビンに完全一致する）
  let fractionalBinDelta = 0;
  const leftCorr = correlationsByLag.get(bestLag - 1);
  const rightCorr = correlationsByLag.get(bestLag + 1);
  if (leftCorr !== undefined && rightCorr !== undefined) {
    const denom = leftCorr - 2 * bestCorrelation + rightCorr;
    if (Math.abs(denom) > 1e-9) {
      fractionalBinDelta = clampNumber((0.5 * (leftCorr - rightCorr)) / denom, -0.5, 0.5);
    }
  }

  const overlapRatio = shorterLen > 0 ? clampNumber((bestOverlap / shorterLen) * 2, 0, 1) : 0;
  const confidence = Number(clampNumber(bestCorrelation * overlapRatio, 0, 1).toFixed(4));
  const offsetMs = Math.round((bestLag + fractionalBinDelta) * msPerBin);

  return {
    offsetMs: Object.is(offsetMs, -0) ? 0 : offsetMs,
    confidence,
    peakCorrelation: Number(bestCorrelation.toFixed(4)),
    lagBins: bestLag,
  };
}

export function resolveDefaultAngle(angles: readonly MulticamAngle[]): MulticamAngle | null {
  if (angles.length === 0) return null;
  return angles.find((angle) => angle.index === 1) ?? angles[0];
}

export function autoSyncMulticamAngles(
  angles: readonly MulticamAngle[],
  msPerBin: number,
  options?: {
    readonly referenceAngleId?: string;
    readonly maxShiftMs?: number;
    readonly minConfidenceToApply?: number;
  },
): AutoSyncAnglesResult {
  const reference =
    (options?.referenceAngleId
      ? angles.find((angle) => angle.id === options.referenceAngleId)
      : undefined) ?? resolveDefaultAngle(angles);

  if (!reference?.waveformPeaks || reference.waveformPeaks.length === 0) {
    return {
      angles: [...angles],
      referenceAngleId: reference?.id ?? null,
      estimates: {},
    };
  }

  const minConfidence = options?.minConfidenceToApply ?? 0.15;
  const estimates: Record<string, AudioSyncEstimate> = {
    [reference.id]: {
      offsetMs: 0,
      confidence: 1,
      peakCorrelation: 1,
      lagBins: 0,
    },
  };

  const nextAngles = angles.map((angle) => {
    if (angle.id === reference.id) {
      return angle.syncOffsetMs === 0 ? angle : { ...angle, syncOffsetMs: 0 };
    }
    if (!angle.waveformPeaks || angle.waveformPeaks.length === 0) {
      return angle;
    }
    const estimate = estimateAudioSyncOffsetMs(
      reference.waveformPeaks ?? [],
      angle.waveformPeaks,
      msPerBin,
      options?.maxShiftMs,
    );
    estimates[angle.id] = estimate;
    if (estimate.confidence < minConfidence) {
      return angle;
    }
    return {
      ...angle,
      syncOffsetMs: estimate.offsetMs,
    };
  });

  return {
    angles: nextAngles,
    referenceAngleId: reference.id,
    estimates,
  };
}

export function setAngleSyncOffset(
  angles: readonly MulticamAngle[],
  angleId: string,
  offsetMs: number,
): MulticamAngle[] {
  const normalized = Number.isFinite(offsetMs) ? Math.round(offsetMs) : 0;
  return angles.map((angle) =>
    angle.id === angleId ? { ...angle, syncOffsetMs: normalized } : angle,
  );
}

export function nudgeAngleSyncOffset(
  angles: readonly MulticamAngle[],
  angleId: string,
  deltaMs: number,
): MulticamAngle[] {
  const safeDelta = Number.isFinite(deltaMs) ? Math.round(deltaMs) : 0;
  return angles.map((angle) =>
    angle.id === angleId
      ? { ...angle, syncOffsetMs: Math.round(angle.syncOffsetMs + safeDelta) }
      : angle,
  );
}

function createCutId(
  startMs: number,
  angleId: string,
  existingCuts: readonly MulticamCut[],
): string {
  const base = `mcut_${Math.max(0, Math.round(startMs))}_${angleId}`;
  const usedIds = new Set(existingCuts.map((cut) => cut.id));
  if (!usedIds.has(base)) {
    return base;
  }
  let suffix = 2;
  while (usedIds.has(`${base}_${suffix}`)) {
    suffix += 1;
  }
  return `${base}_${suffix}`;
}

/**
 * カット点一覧を昇順ソートし、同一時刻の重複を後勝ちで整理し、
 * 隣接する同一アングルを自動マージして冗長なカット点をゼロにする。
 */
export function normalizeMulticamCuts(
  cuts: readonly MulticamCut[],
  options?: {
    readonly totalDurationMs?: number;
    readonly defaultAngleId?: string;
  },
): MulticamCut[] {
  const maxMs =
    options?.totalDurationMs !== undefined && Number.isFinite(options.totalDurationMs)
      ? Math.max(0, Math.round(options.totalDurationMs))
      : Number.POSITIVE_INFINITY;

  const indexed = cuts
    .map((cut, order) => ({
      id: cut.id,
      startMs: Math.max(0, Math.round(Number.isFinite(cut.startMs) ? cut.startMs : 0)),
      angleId: cut.angleId,
      order,
    }))
    .filter(
      (cut) =>
        cut.angleId.length > 0 && (maxMs === Number.POSITIVE_INFINITY || cut.startMs < maxMs),
    );

  indexed.sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.order - b.order));

  // 同一時刻の重複は後勝ちで上書き
  const dedupedByTime: MulticamCut[] = [];
  for (const item of indexed) {
    const last = dedupedByTime[dedupedByTime.length - 1];
    if (last && last.startMs === item.startMs) {
      dedupedByTime[dedupedByTime.length - 1] = {
        id: item.id,
        startMs: item.startMs,
        angleId: item.angleId,
      };
    } else {
      dedupedByTime.push({
        id: item.id,
        startMs: item.startMs,
        angleId: item.angleId,
      });
    }
  }

  // 隣接する同一アングルを自動統合
  const merged: MulticamCut[] = [];
  for (const cut of dedupedByTime) {
    const prev = merged[merged.length - 1];
    if (prev && prev.angleId === cut.angleId) {
      continue;
    }
    if (
      !prev &&
      cut.startMs > 0 &&
      options?.defaultAngleId &&
      cut.angleId === options.defaultAngleId
    ) {
      continue;
    }
    merged.push(cut);
  }

  return merged;
}

export function switchAngleAtTime(
  cuts: readonly MulticamCut[],
  timeMs: number,
  angleId: string,
  options?: {
    readonly totalDurationMs?: number;
    readonly defaultAngleId?: string;
  },
): MulticamCut[] {
  if (!angleId) {
    return normalizeMulticamCuts(cuts, options);
  }
  const safeTimeMs = Math.max(0, Math.round(Number.isFinite(timeMs) ? timeMs : 0));
  if (
    options?.totalDurationMs !== undefined &&
    Number.isFinite(options.totalDurationMs) &&
    safeTimeMs >= Math.max(0, Math.round(options.totalDurationMs))
  ) {
    return normalizeMulticamCuts(cuts, options);
  }

  const existingAtTime = cuts.find((cut) => Math.round(cut.startMs) === safeTimeMs);
  const nextCut: MulticamCut = {
    id: existingAtTime ? existingAtTime.id : createCutId(safeTimeMs, angleId, cuts),
    startMs: safeTimeMs,
    angleId,
  };

  const withoutSameTime = cuts.filter((cut) => Math.round(cut.startMs) !== safeTimeMs);
  return normalizeMulticamCuts([...withoutSameTime, nextCut], options);
}

export function replaceSegmentAngle(
  cuts: readonly MulticamCut[],
  segmentStartMs: number,
  newAngleId: string,
  options?: {
    readonly totalDurationMs?: number;
    readonly defaultAngleId?: string;
  },
): MulticamCut[] {
  if (!newAngleId) {
    return normalizeMulticamCuts(cuts, options);
  }
  const targetStartMs = Math.max(
    0,
    Math.round(Number.isFinite(segmentStartMs) ? segmentStartMs : 0),
  );
  const normalized = normalizeMulticamCuts(cuts, options);

  const existingIndex = normalized.findIndex((cut) => cut.startMs === targetStartMs);
  if (existingIndex >= 0) {
    const updated = normalized.map((cut, idx) =>
      idx === existingIndex ? { ...cut, angleId: newAngleId } : cut,
    );
    return normalizeMulticamCuts(updated, options);
  }

  // 0ms に明示カットがない初期区間の差し替え
  if (targetStartMs === 0) {
    const initialCut: MulticamCut = {
      id: createCutId(0, newAngleId, normalized),
      startMs: 0,
      angleId: newAngleId,
    };
    return normalizeMulticamCuts([initialCut, ...normalized], options);
  }

  // 指定時刻を含む既存区間の先頭カットを差し替える
  let ownerIndex = -1;
  for (let i = 0; i < normalized.length; i += 1) {
    if (normalized[i].startMs <= targetStartMs) {
      ownerIndex = i;
    } else {
      break;
    }
  }
  if (ownerIndex >= 0) {
    const updated = normalized.map((cut, idx) =>
      idx === ownerIndex ? { ...cut, angleId: newAngleId } : cut,
    );
    return normalizeMulticamCuts(updated, options);
  }

  const fallbackCut: MulticamCut = {
    id: createCutId(0, newAngleId, normalized),
    startMs: 0,
    angleId: newAngleId,
  };
  return normalizeMulticamCuts([fallbackCut, ...normalized], options);
}

export function removeCutPoint(
  cuts: readonly MulticamCut[],
  cutId: string,
  options?: {
    readonly totalDurationMs?: number;
    readonly defaultAngleId?: string;
  },
): MulticamCut[] {
  const filtered = cuts.filter((cut) => cut.id !== cutId);
  return normalizeMulticamCuts(filtered, options);
}

export function getActiveAngleAtTime(
  angles: readonly MulticamAngle[],
  cuts: readonly MulticamCut[],
  timeMs: number,
): MulticamAngle | null {
  const defaultAngle = resolveDefaultAngle(angles);
  if (!defaultAngle) return null;

  const safeTimeMs = Math.max(0, Math.round(Number.isFinite(timeMs) ? timeMs : 0));
  const normalized = normalizeMulticamCuts(cuts, { defaultAngleId: defaultAngle.id });

  let activeAngleId = defaultAngle.id;
  for (const cut of normalized) {
    if (cut.startMs <= safeTimeMs) {
      activeAngleId = cut.angleId;
    } else {
      break;
    }
  }

  return angles.find((angle) => angle.id === activeAngleId) ?? defaultAngle;
}

function clampSourceRange(
  timelineStartMs: number,
  timelineEndMs: number,
  syncOffsetMs: number,
  angleDurationMs: number,
): { sourceInMs: number; sourceOutMs: number } {
  const maxSourceMs = Math.max(
    0,
    Math.round(Number.isFinite(angleDurationMs) ? angleDurationMs : 0),
  );
  const offset = Number.isFinite(syncOffsetMs) ? Math.round(syncOffsetMs) : 0;
  const rawIn = Math.round(timelineStartMs - offset);
  const rawOut = Math.round(timelineEndMs - offset);
  const sourceInMs = clampNumber(rawIn, 0, maxSourceMs);
  const sourceOutMs = clampNumber(rawOut, sourceInMs, maxSourceMs);
  return { sourceInMs, sourceOutMs };
}

/**
 * アングル一覧とカット点から、重なり・隙間のない連続した MulticamSegment[] を生成する。
 * 各区間の sourceInMs / sourceOutMs は [startMs - syncOffsetMs .. endMs - syncOffsetMs] を
 * [0 .. angle.durationMs] へ安全にクランプして算出する。
 */
export function buildMulticamSegments(
  angles: readonly MulticamAngle[],
  cuts: readonly MulticamCut[],
  totalDurationMs: number,
): MulticamSegment[] {
  const defaultAngle = resolveDefaultAngle(angles);
  const safeTotalMs = Math.max(
    0,
    Math.round(Number.isFinite(totalDurationMs) ? totalDurationMs : 0),
  );
  if (!defaultAngle || safeTotalMs <= 0) {
    return [];
  }

  const angleMap = new Map(angles.map((angle) => [angle.id, angle]));
  const normalized = normalizeMulticamCuts(cuts, {
    totalDurationMs: safeTotalMs,
    defaultAngleId: defaultAngle.id,
  });

  const timelineEntries: { cutId: string | null; startMs: number; angle: MulticamAngle }[] = [];

  if (normalized.length === 0 || normalized[0].startMs > 0) {
    timelineEntries.push({
      cutId: null,
      startMs: 0,
      angle: defaultAngle,
    });
  }

  for (const cut of normalized) {
    const resolvedAngle = angleMap.get(cut.angleId) ?? defaultAngle;
    const prev = timelineEntries[timelineEntries.length - 1];
    if (prev && prev.angle.id === resolvedAngle.id) {
      continue;
    }
    timelineEntries.push({
      cutId: cut.id,
      startMs: cut.startMs,
      angle: resolvedAngle,
    });
  }

  const segments: MulticamSegment[] = [];
  for (let i = 0; i < timelineEntries.length; i += 1) {
    const current = timelineEntries[i];
    const endMs = i + 1 < timelineEntries.length ? timelineEntries[i + 1].startMs : safeTotalMs;
    const durationMs = endMs - current.startMs;
    if (durationMs <= 0) {
      continue;
    }

    const { sourceInMs, sourceOutMs } = clampSourceRange(
      current.startMs,
      endMs,
      current.angle.syncOffsetMs,
      current.angle.durationMs,
    );

    segments.push({
      cutId: current.cutId,
      startMs: current.startMs,
      endMs,
      durationMs,
      angleId: current.angle.id,
      angleIndex: current.angle.index,
      angleLabel: current.angle.label,
      colorHex: current.angle.colorHex,
      sourceInMs,
      sourceOutMs,
      assetId: current.angle.assetId,
      assetName: current.angle.assetName,
    });
  }

  return segments;
}

/**
 * 確定したマルチカメラグループを、タイムラインへ直接挿入可能なクリップ配置データ列へ変換する。
 */
export function compileMulticamToTimelineClips(
  group: MulticamGroup,
  totalDurationMs: number,
  targetTrackId: string,
): CompiledMulticamTimelineClip[] {
  const segments = buildMulticamSegments(group.angles, group.cuts, totalDurationMs);
  if (segments.length === 0) {
    return [];
  }

  const cam1 = resolveDefaultAngle(group.angles);
  if (!cam1) {
    return [];
  }

  const angleMap = new Map(group.angles.map((angle) => [angle.id, angle]));

  return segments.map((segment, index) => {
    const angle = angleMap.get(segment.angleId) ?? cam1;
    const lockToCam1 = group.audioMode === "lock_cam1" || !angle.audioFollowsVideo;
    const audioAngle = lockToCam1 ? cam1 : angle;
    const audioRange = lockToCam1
      ? clampSourceRange(segment.startMs, segment.endMs, cam1.syncOffsetMs, cam1.durationMs)
      : { sourceInMs: segment.sourceInMs, sourceOutMs: segment.sourceOutMs };

    return {
      id: `${group.id}_clip_${index + 1}_cam${segment.angleIndex}_${segment.startMs}`,
      trackId: targetTrackId,
      assetId: segment.assetId,
      assetName: segment.assetName,
      name: `${segment.angleLabel} (${segment.assetName})`,
      angleId: segment.angleId,
      angleIndex: segment.angleIndex,
      startMs: segment.startMs,
      endMs: segment.endMs,
      durationMs: segment.durationMs,
      sourceInMs: segment.sourceInMs,
      sourceOutMs: segment.sourceOutMs,
      audioMuted: lockToCam1 && segment.angleId !== cam1.id,
      audioSourceAngleId: audioAngle.id,
      audioSourceAssetId: audioAngle.assetId,
      audioSourceInMs: audioRange.sourceInMs,
      audioSourceOutMs: audioRange.sourceOutMs,
      colorHex: segment.colorHex,
    };
  });
}

export function formatSyncOffsetMs(offsetMs: number): string {
  const rounded = Number.isFinite(offsetMs) ? Math.round(offsetMs) : 0;
  if (rounded > 0) return `+${rounded}ms`;
  return `${rounded}ms`;
}

export function formatMulticamTimecode(ms: number): string {
  const clamped = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const minutes = Math.floor(clamped / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(
    millis,
  ).padStart(3, "0")}`;
}
