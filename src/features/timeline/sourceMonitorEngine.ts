import type {
  MediaAssetKindDto,
  TimelineClipDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";

export type SourceMonitorDisplayMode = "program" | "source" | "dual";

export type SourceAssetKind = "video" | "image" | "audio";

export type ThreePointEditMode = "insert" | "overwrite";

export const DEFAULT_SOURCE_VIDEO_DURATION_MS = 10_000;
export const DEFAULT_SOURCE_IMAGE_DURATION_MS = 4_000;
export const DEFAULT_SOURCE_AUDIO_DURATION_MS = 15_000;
export const MIN_SOURCE_RANGE_DURATION_MS = 100;

export interface SourceMonitorState {
  readonly assetId: string | null;
  readonly assetName: string;
  readonly assetKind: SourceAssetKind;
  readonly sourcePath: string;
  readonly durationMs: number;
  readonly playheadMs: number;
  readonly inMs: number | null;
  readonly outMs: number | null;
  readonly isPlaying: boolean;
  readonly loopRange: boolean;
  readonly rangePlaybackActive: boolean;
}

export interface SourceSelectionRange {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly hasExplicitIn: boolean;
  readonly hasExplicitOut: boolean;
}

export interface ThreePointTrackClip {
  readonly id: string;
  readonly name: string;
  readonly sourcePath: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly sourceInMs: number;
  readonly speed?: number;
}

export interface ThreePointEditSource {
  readonly assetId: string;
  readonly assetName: string;
  readonly assetKind: SourceAssetKind;
  readonly sourcePath: string;
  readonly inMs: number;
  readonly outMs: number;
}

export interface ThreePointNewClipPlan {
  readonly assetId: string;
  readonly name: string;
  readonly sourcePath: string;
  readonly assetKind: SourceAssetKind;
  readonly timelineStartMs: number;
  readonly durationMs: number;
  readonly sourceInMs: number;
  readonly sourceOutMs: number;
}

export interface ThreePointSplitOperation {
  readonly clipId: string;
  readonly splitAtMs: number;
  readonly expectedRightClipId: string;
}

export interface ThreePointMoveOperation {
  readonly clipId: string;
  readonly fromStartMs: number;
  readonly toStartMs: number;
}

export interface ThreePointTrimOperation {
  readonly clipId: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly sourceInMs: number;
}

export interface ThreePointEnclosingSplitTrimOperation {
  readonly clipId: string;
  readonly splitAtMs: number;
  readonly expectedRightClipId: string;
  readonly rightTrimStartMs: number;
  readonly rightTrimDurationMs: number;
  readonly rightTrimSourceInMs: number;
}

export interface PlannedResultTrackClip {
  readonly id: string;
  readonly name: string;
  readonly sourcePath: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly sourceInMs: number;
  readonly isInsertedClip?: boolean;
}

export interface ThreePointInsertPlan {
  readonly mode: "insert";
  readonly playheadMs: number;
  readonly shiftMs: number;
  readonly split: ThreePointSplitOperation | null;
  /** 右側（startMs 降順）から順に実行すると重複衝突なしで安全に移動できる */
  readonly downstreamMoves: readonly ThreePointMoveOperation[];
  readonly newClip: ThreePointNewClipPlan;
  readonly resultingClips: readonly PlannedResultTrackClip[];
}

export interface ThreePointOverwritePlan {
  readonly mode: "overwrite";
  readonly playheadMs: number;
  readonly overwriteStartMs: number;
  readonly overwriteEndMs: number;
  readonly removeClipIds: readonly string[];
  readonly trimOperations: readonly ThreePointTrimOperation[];
  readonly enclosingSplitTrim: ThreePointEnclosingSplitTrimOperation | null;
  readonly newClip: ThreePointNewClipPlan;
  readonly resultingClips: readonly PlannedResultTrackClip[];
}

export type ThreePointEditPlan = ThreePointInsertPlan | ThreePointOverwritePlan;

export function createInitialSourceMonitorState(): SourceMonitorState {
  return {
    assetId: null,
    assetName: "",
    assetKind: "video",
    sourcePath: "",
    durationMs: 0,
    playheadMs: 0,
    inMs: null,
    outMs: null,
    isPlaying: false,
    loopRange: false,
    rangePlaybackActive: false,
  };
}

export function mapMediaKindToSourceAssetKind(
  kind: MediaAssetKindDto | "composite" | "photo" | "video" | "audio" | "model3d" | "transition",
): SourceAssetKind {
  if (kind === "audio") return "audio";
  if (kind === "image" || kind === "photo" || kind === "composite") return "image";
  return "video";
}

export function resolveSourceAssetDurationMs(
  kind: SourceAssetKind,
  rawDurationMs?: number | null,
  defaultImageDurationMs: number = DEFAULT_SOURCE_IMAGE_DURATION_MS,
): number {
  if (typeof rawDurationMs === "number" && Number.isFinite(rawDurationMs) && rawDurationMs > 0) {
    return Math.max(1, Math.round(rawDurationMs));
  }
  if (kind === "image") {
    return Math.max(MIN_SOURCE_RANGE_DURATION_MS, Math.round(defaultImageDurationMs));
  }
  if (kind === "audio") {
    return DEFAULT_SOURCE_AUDIO_DURATION_MS;
  }
  return DEFAULT_SOURCE_VIDEO_DURATION_MS;
}

export function clampSourcePlayheadMs(ms: number, durationMs: number): number {
  const safeDuration = Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : 0;
  if (safeDuration <= 0 || !Number.isFinite(ms)) return 0;
  return Math.max(0, Math.min(safeDuration, Math.round(ms)));
}

function resolveMinimumSpanMs(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return Math.min(MIN_SOURCE_RANGE_DURATION_MS, Math.max(1, Math.round(durationMs)));
}

/**
 * ソースモニターの IN/OUT 設定から安全な選択範囲 [startMs, endMs) を解決する。
 * inMs < outMs を常に保証し、範囲外の値も [0, durationMs] へ安全にクランプする。
 */
export function resolveSourceSelectionRange(
  state: Pick<SourceMonitorState, "durationMs" | "inMs" | "outMs">,
): SourceSelectionRange {
  const safeDuration =
    Number.isFinite(state.durationMs) && state.durationMs > 0 ? Math.round(state.durationMs) : 0;
  if (safeDuration <= 0) {
    return {
      startMs: 0,
      endMs: 0,
      durationMs: 0,
      hasExplicitIn: false,
      hasExplicitOut: false,
    };
  }

  const minSpan = resolveMinimumSpanMs(safeDuration);
  const hasExplicitIn = state.inMs !== null && Number.isFinite(state.inMs);
  const hasExplicitOut = state.outMs !== null && Number.isFinite(state.outMs);

  let startMs = hasExplicitIn ? clampSourcePlayheadMs(state.inMs as number, safeDuration) : 0;
  let endMs = hasExplicitOut
    ? clampSourcePlayheadMs(state.outMs as number, safeDuration)
    : safeDuration;

  if (startMs >= endMs) {
    if (hasExplicitIn && !hasExplicitOut) {
      startMs = Math.max(0, safeDuration - minSpan);
      endMs = safeDuration;
    } else if (!hasExplicitIn && hasExplicitOut) {
      startMs = 0;
      endMs = Math.min(safeDuration, Math.max(minSpan, endMs));
    } else {
      // IN >= OUT の場合は安全な最小スパンへ補正する
      endMs = Math.min(safeDuration, startMs + minSpan);
      if (endMs <= startMs) {
        startMs = Math.max(0, safeDuration - minSpan);
        endMs = safeDuration;
      }
    }
  }

  return {
    startMs,
    endMs,
    durationMs: Math.max(0, endMs - startMs),
    hasExplicitIn,
    hasExplicitOut,
  };
}

/**
 * 現在のソース再生ヘッド（または指定時刻）に IN 点を打つ。
 * 既存の OUT 点が IN 以下になる場合は OUT 点を解除して末尾まで有効にする。
 */
export function markInAtPlayhead(
  state: SourceMonitorState,
  explicitMs?: number,
): SourceMonitorState {
  if (state.durationMs <= 0) return state;
  const minSpan = resolveMinimumSpanMs(state.durationMs);
  const rawTarget = explicitMs !== undefined ? explicitMs : state.playheadMs;
  const maxIn = Math.max(0, state.durationMs - minSpan);
  const nextIn = Math.max(0, Math.min(maxIn, clampSourcePlayheadMs(rawTarget, state.durationMs)));
  const nextOut = state.outMs !== null && state.outMs <= nextIn ? null : state.outMs;
  return {
    ...state,
    inMs: nextIn,
    outMs: nextOut,
  };
}

/**
 * 現在のソース再生ヘッド（または指定時刻）に OUT 点を打つ。
 * 既存の IN 点が OUT 以上になる場合は IN 点を解除して先頭から有効にする。
 */
export function markOutAtPlayhead(
  state: SourceMonitorState,
  explicitMs?: number,
): SourceMonitorState {
  if (state.durationMs <= 0) return state;
  const minSpan = resolveMinimumSpanMs(state.durationMs);
  const rawTarget = explicitMs !== undefined ? explicitMs : state.playheadMs;
  const nextOut = Math.max(
    minSpan,
    Math.min(state.durationMs, clampSourcePlayheadMs(rawTarget, state.durationMs)),
  );
  const nextIn = state.inMs !== null && state.inMs >= nextOut ? null : state.inMs;
  return {
    ...state,
    inMs: nextIn,
    outMs: nextOut,
  };
}

/**
 * IN / OUT の範囲指定をすべて解除して素材全体を選択状態に戻す。
 */
export function clearInOut(state: SourceMonitorState): SourceMonitorState {
  if (state.inMs === null && state.outMs === null) return state;
  return {
    ...state,
    inMs: null,
    outMs: null,
  };
}

/**
 * 静止画素材など長さを変更したい場合にソース尺を更新し、IN/OUT と再生位置を安全に再クランプする。
 */
export function updateSourceMonitorDuration(
  state: SourceMonitorState,
  nextDurationMs: number,
): SourceMonitorState {
  const safeDuration = Math.max(
    MIN_SOURCE_RANGE_DURATION_MS,
    Math.round(Number.isFinite(nextDurationMs) ? nextDurationMs : state.durationMs),
  );
  if (safeDuration === state.durationMs) return state;
  const minSpan = resolveMinimumSpanMs(safeDuration);
  const nextPlayhead = clampSourcePlayheadMs(state.playheadMs, safeDuration);
  const nextIn =
    state.inMs !== null ? Math.min(Math.max(0, safeDuration - minSpan), state.inMs) : null;
  let nextOut =
    state.outMs !== null ? Math.min(safeDuration, Math.max(minSpan, state.outMs)) : null;
  if (nextIn !== null && nextOut !== null && nextOut <= nextIn) {
    nextOut = null;
  }
  return {
    ...state,
    durationMs: safeDuration,
    playheadMs: nextPlayhead,
    inMs: nextIn,
    outMs: nextOut,
  };
}

/**
 * ソースモニター再生時の再生ヘッド進行を計算する。
 * 範囲再生中（rangeOnly=true）は選択範囲 [startMs, endMs] 内で停止またはループする。
 */
export function advanceSourceMonitorPlayhead(
  state: SourceMonitorState,
  deltaMs: number,
  options?: { readonly rangeOnly?: boolean },
): { readonly nextMs: number; readonly shouldStop: boolean } {
  if (state.durationMs <= 0 || !Number.isFinite(deltaMs) || deltaMs <= 0) {
    return { nextMs: clampSourcePlayheadMs(state.playheadMs, state.durationMs), shouldStop: true };
  }

  const rangeOnly = options?.rangeOnly ?? state.rangePlaybackActive;
  const range = resolveSourceSelectionRange(state);
  const boundStart = rangeOnly ? range.startMs : 0;
  const boundEnd = rangeOnly ? range.endMs : state.durationMs;
  const span = Math.max(1, boundEnd - boundStart);

  const baseMs =
    state.playheadMs < boundStart || state.playheadMs >= boundEnd ? boundStart : state.playheadMs;
  const candidate = baseMs + deltaMs;

  if (candidate >= boundEnd) {
    if (state.loopRange) {
      const wrapped = boundStart + ((candidate - boundStart) % span);
      return { nextMs: Math.round(wrapped), shouldStop: false };
    }
    return { nextMs: boundEnd, shouldStop: true };
  }

  return { nextMs: Math.round(candidate), shouldStop: false };
}

/**
 * ソース尺・選択尺を `MM:SS.cc`（例: `00:03.20`）形式でフォーマットする。
 */
export function formatSourceDurationShort(ms: number): string {
  const clamped = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const minutes = Math.floor(clamped / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1_000);
  const centiseconds = Math.floor((clamped % 1_000) / 10);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}`;
}

function normalizeTrackClips(clips: readonly ThreePointTrackClip[]): ThreePointTrackClip[] {
  return clips
    .map((clip) => ({
      ...clip,
      startMs: Math.max(0, Math.round(clip.startMs)),
      durationMs: Math.max(1, Math.round(clip.durationMs)),
      sourceInMs: Math.max(0, Math.round(clip.sourceInMs)),
      speed:
        typeof clip.speed === "number" && Number.isFinite(clip.speed) && clip.speed > 0
          ? clip.speed
          : 1,
    }))
    .sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.id.localeCompare(b.id)));
}

function normalizeThreePointSource(source: ThreePointEditSource): {
  readonly inMs: number;
  readonly outMs: number;
  readonly durationMs: number;
} {
  const safeIn = Math.max(0, Math.round(Number.isFinite(source.inMs) ? source.inMs : 0));
  const safeOut = Math.max(
    safeIn,
    Math.round(Number.isFinite(source.outMs) ? source.outMs : safeIn),
  );
  return {
    inMs: safeIn,
    outMs: safeOut,
    durationMs: safeOut - safeIn,
  };
}

function allocateUniqueClipId(baseId: string, existingIds: ReadonlySet<string>): string {
  if (!existingIds.has(baseId)) return baseId;
  let suffix = 2;
  while (existingIds.has(`${baseId}_${suffix}`)) {
    suffix += 1;
  }
  return `${baseId}_${suffix}`;
}

function sortPlannedResultClips(clips: PlannedResultTrackClip[]): PlannedResultTrackClip[] {
  return clips.sort((a, b) =>
    a.startMs !== b.startMs ? a.startMs - b.startMs : a.id.localeCompare(b.id),
  );
}

/**
 * 3点編集 — 割り込み挿入（Ripple Insert）プランを純粋に算出する。
 *
 * - playheadMs が既存クリップの途中に落ちる場合、その位置で左右に分割する。
 * - playheadMs 以降（分割後の右半身を含む）の全クリップを +rangeDurationMs シフトする。
 * - 空いた区間 [playheadMs, playheadMs + rangeDurationMs) に選択ソース範囲を配置する。
 */
export function planThreePointInsertEdit(params: {
  readonly existingClips: readonly ThreePointTrackClip[];
  readonly playheadMs: number;
  readonly source: ThreePointEditSource;
  readonly insertedClipId?: string;
}): ThreePointInsertPlan {
  const sortedClips = normalizeTrackClips(params.existingClips);
  const safePlayheadMs = Math.max(
    0,
    Math.round(Number.isFinite(params.playheadMs) ? params.playheadMs : 0),
  );
  const range = normalizeThreePointSource(params.source);

  const usedIds = new Set(sortedClips.map((clip) => clip.id));
  const newClipId = allocateUniqueClipId(
    params.insertedClipId?.trim() || `src_ins_${params.source.assetId}`,
    usedIds,
  );
  usedIds.add(newClipId);

  const newClipPlan: ThreePointNewClipPlan = {
    assetId: params.source.assetId,
    name: params.source.assetName,
    sourcePath: params.source.sourcePath,
    assetKind: params.source.assetKind,
    timelineStartMs: safePlayheadMs,
    durationMs: range.durationMs,
    sourceInMs: range.inMs,
    sourceOutMs: range.outMs,
  };

  if (range.durationMs <= 0) {
    return {
      mode: "insert",
      playheadMs: safePlayheadMs,
      shiftMs: 0,
      split: null,
      downstreamMoves: [],
      newClip: newClipPlan,
      resultingClips: sortedClips.map((clip) => ({
        id: clip.id,
        name: clip.name,
        sourcePath: clip.sourcePath,
        startMs: clip.startMs,
        durationMs: clip.durationMs,
        sourceInMs: clip.sourceInMs,
      })),
    };
  }

  let splitOp: ThreePointSplitOperation | null = null;
  const workingClips: PlannedResultTrackClip[] = [];

  for (const clip of sortedClips) {
    const clipEnd = clip.startMs + clip.durationMs;
    if (safePlayheadMs > clip.startMs && safePlayheadMs < clipEnd) {
      const leftDuration = safePlayheadMs - clip.startMs;
      const rightDuration = clipEnd - safePlayheadMs;
      const speed = clip.speed ?? 1;
      const sourceAdvance = Math.round(leftDuration * speed);
      const rightClipId = allocateUniqueClipId(`${clip.id}_r`, usedIds);
      usedIds.add(rightClipId);

      splitOp = {
        clipId: clip.id,
        splitAtMs: safePlayheadMs,
        expectedRightClipId: rightClipId,
      };

      workingClips.push({
        id: clip.id,
        name: clip.name,
        sourcePath: clip.sourcePath,
        startMs: clip.startMs,
        durationMs: leftDuration,
        sourceInMs: clip.sourceInMs,
      });
      workingClips.push({
        id: rightClipId,
        name: `${clip.name} (Part 2)`,
        sourcePath: clip.sourcePath,
        startMs: safePlayheadMs,
        durationMs: rightDuration,
        sourceInMs: clip.sourceInMs + sourceAdvance,
      });
    } else {
      workingClips.push({
        id: clip.id,
        name: clip.name,
        sourcePath: clip.sourcePath,
        startMs: clip.startMs,
        durationMs: clip.durationMs,
        sourceInMs: clip.sourceInMs,
      });
    }
  }

  const downstreamMoves: ThreePointMoveOperation[] = [];
  const shiftedClips: PlannedResultTrackClip[] = workingClips.map((clip) => {
    if (clip.startMs >= safePlayheadMs) {
      const toStartMs = clip.startMs + range.durationMs;
      downstreamMoves.push({
        clipId: clip.id,
        fromStartMs: clip.startMs,
        toStartMs,
      });
      return {
        ...clip,
        startMs: toStartMs,
      };
    }
    return clip;
  });

  // 右側から順番に移動することで、既存クリップ同士の衝突を防ぐ
  downstreamMoves.sort((a, b) =>
    b.fromStartMs !== a.fromStartMs
      ? b.fromStartMs - a.fromStartMs
      : b.clipId.localeCompare(a.clipId),
  );

  shiftedClips.push({
    id: newClipId,
    name: params.source.assetName,
    sourcePath: params.source.sourcePath,
    startMs: safePlayheadMs,
    durationMs: range.durationMs,
    sourceInMs: range.inMs,
    isInsertedClip: true,
  });

  return {
    mode: "insert",
    playheadMs: safePlayheadMs,
    shiftMs: range.durationMs,
    split: splitOp,
    downstreamMoves,
    newClip: newClipPlan,
    resultingClips: sortPlannedResultClips(shiftedClips),
  };
}

/**
 * 3点編集 — 上書き配置（Overwrite）プランを純粋に算出する。
 *
 * - 後続クリップの位置は一切ずらさない（尺・タイミング維持）。
 * - [playheadMs, playheadMs + rangeDurationMs) と重なる既存クリップを次の 4 パターンで処理する:
 *   1. 完全包含されるクリップ -> 削除
 *   2. 両側をはみ出す包含クリップ -> 左を残し、右側を切り出して ovEnd 開始へトリム
 *   3. 左側部分重複 -> 末尾を ovStart へトリム
 *   4. 右側部分重複 -> 先頭を ovEnd へ移動し sourceInMs を前進トリム
 */
export function planThreePointOverwriteEdit(params: {
  readonly existingClips: readonly ThreePointTrackClip[];
  readonly playheadMs: number;
  readonly source: ThreePointEditSource;
  readonly insertedClipId?: string;
}): ThreePointOverwritePlan {
  const sortedClips = normalizeTrackClips(params.existingClips);
  const safePlayheadMs = Math.max(
    0,
    Math.round(Number.isFinite(params.playheadMs) ? params.playheadMs : 0),
  );
  const range = normalizeThreePointSource(params.source);
  const ovStart = safePlayheadMs;
  const ovEnd = safePlayheadMs + range.durationMs;

  const usedIds = new Set(sortedClips.map((clip) => clip.id));
  const newClipId = allocateUniqueClipId(
    params.insertedClipId?.trim() || `src_ovw_${params.source.assetId}`,
    usedIds,
  );
  usedIds.add(newClipId);

  const newClipPlan: ThreePointNewClipPlan = {
    assetId: params.source.assetId,
    name: params.source.assetName,
    sourcePath: params.source.sourcePath,
    assetKind: params.source.assetKind,
    timelineStartMs: ovStart,
    durationMs: range.durationMs,
    sourceInMs: range.inMs,
    sourceOutMs: range.outMs,
  };

  if (range.durationMs <= 0) {
    return {
      mode: "overwrite",
      playheadMs: safePlayheadMs,
      overwriteStartMs: ovStart,
      overwriteEndMs: ovEnd,
      removeClipIds: [],
      trimOperations: [],
      enclosingSplitTrim: null,
      newClip: newClipPlan,
      resultingClips: sortedClips.map((clip) => ({
        id: clip.id,
        name: clip.name,
        sourcePath: clip.sourcePath,
        startMs: clip.startMs,
        durationMs: clip.durationMs,
        sourceInMs: clip.sourceInMs,
      })),
    };
  }

  const removeClipIds: string[] = [];
  const trimOperations: ThreePointTrimOperation[] = [];
  let enclosingSplitTrim: ThreePointEnclosingSplitTrimOperation | null = null;
  const resultingClips: PlannedResultTrackClip[] = [];

  for (const clip of sortedClips) {
    const cStart = clip.startMs;
    const cEnd = clip.startMs + clip.durationMs;
    const speed = clip.speed ?? 1;

    // 重なりなし
    if (cEnd <= ovStart || cStart >= ovEnd) {
      resultingClips.push({
        id: clip.id,
        name: clip.name,
        sourcePath: clip.sourcePath,
        startMs: clip.startMs,
        durationMs: clip.durationMs,
        sourceInMs: clip.sourceInMs,
      });
      continue;
    }

    // 1. 完全に上書き区間に覆われる -> 削除
    if (cStart >= ovStart && cEnd <= ovEnd) {
      removeClipIds.push(clip.id);
      continue;
    }

    // 2. 上書き区間を両側からはさみ込む包含クリップ -> 左右 2 クリップへ分割し中抜き
    if (cStart < ovStart && cEnd > ovEnd) {
      const leftDuration = ovStart - cStart;
      const rightDuration = cEnd - ovEnd;
      const rightSourceAdvance = Math.round((ovEnd - cStart) * speed);
      const rightClipId = allocateUniqueClipId(`${clip.id}_r`, usedIds);
      usedIds.add(rightClipId);

      enclosingSplitTrim = {
        clipId: clip.id,
        splitAtMs: ovStart,
        expectedRightClipId: rightClipId,
        rightTrimStartMs: ovEnd,
        rightTrimDurationMs: rightDuration,
        rightTrimSourceInMs: clip.sourceInMs + rightSourceAdvance,
      };

      resultingClips.push({
        id: clip.id,
        name: clip.name,
        sourcePath: clip.sourcePath,
        startMs: cStart,
        durationMs: leftDuration,
        sourceInMs: clip.sourceInMs,
      });
      resultingClips.push({
        id: rightClipId,
        name: `${clip.name} (Part 2)`,
        sourcePath: clip.sourcePath,
        startMs: ovEnd,
        durationMs: rightDuration,
        sourceInMs: clip.sourceInMs + rightSourceAdvance,
      });
      continue;
    }

    // 3. 左側部分重複（クリップ前半が残り、後半が削られる）
    if (cStart < ovStart && cEnd > ovStart) {
      const nextDuration = ovStart - cStart;
      trimOperations.push({
        clipId: clip.id,
        startMs: cStart,
        durationMs: nextDuration,
        sourceInMs: clip.sourceInMs,
      });
      resultingClips.push({
        id: clip.id,
        name: clip.name,
        sourcePath: clip.sourcePath,
        startMs: cStart,
        durationMs: nextDuration,
        sourceInMs: clip.sourceInMs,
      });
      continue;
    }

    // 4. 右側部分重複（クリップ前半が削られ、後半が残る）
    const trimDelta = ovEnd - cStart;
    const nextDuration = cEnd - ovEnd;
    const nextSourceIn = clip.sourceInMs + Math.round(trimDelta * speed);
    trimOperations.push({
      clipId: clip.id,
      startMs: ovEnd,
      durationMs: nextDuration,
      sourceInMs: nextSourceIn,
    });
    resultingClips.push({
      id: clip.id,
      name: clip.name,
      sourcePath: clip.sourcePath,
      startMs: ovEnd,
      durationMs: nextDuration,
      sourceInMs: nextSourceIn,
    });
  }

  resultingClips.push({
    id: newClipId,
    name: params.source.assetName,
    sourcePath: params.source.sourcePath,
    startMs: ovStart,
    durationMs: range.durationMs,
    sourceInMs: range.inMs,
    isInsertedClip: true,
  });

  return {
    mode: "overwrite",
    playheadMs: safePlayheadMs,
    overwriteStartMs: ovStart,
    overwriteEndMs: ovEnd,
    removeClipIds,
    trimOperations,
    enclosingSplitTrim,
    newClip: newClipPlan,
    resultingClips: sortPlannedResultClips(resultingClips),
  };
}

/**
 * タイムラインの DTO クリップ配列から 3点編集プランナー用の純粋入力へ変換する。
 */
export function extractThreePointTrackClips(
  clips: readonly TimelineClipDto_Serialize[],
): ThreePointTrackClip[] {
  return clips.map((clip) => {
    const speedFx = clip.effects.find((fx) => fx.enabled && fx.kind === "speed");
    const rawIntensity = speedFx?.intensity;
    const speed =
      typeof rawIntensity === "number" && Number.isFinite(rawIntensity) && rawIntensity > 0
        ? rawIntensity
        : 1;
    return {
      id: clip.id,
      name: clip.name,
      sourcePath: clip.sourcePath,
      startMs: clip.startMs,
      durationMs: clip.durationMs,
      sourceInMs: clip.sourceInMs,
      speed,
    };
  });
}

/**
 * ソース素材の種別（映像・静止画 vs 音声）と選択中トラックから、
 * 3点編集の配置先トラックを安全に解決する。
 */
export function resolveThreePointTargetTrack(
  tracks: readonly TimelineTrackDto_Serialize[],
  assetKind: SourceAssetKind,
  selectedTrackId?: string | null,
): TimelineTrackDto_Serialize | null {
  const isAudioAsset = assetKind === "audio";
  const isCompatible = (track: TimelineTrackDto_Serialize): boolean => {
    if (track.kind === "subtitle") return false;
    return isAudioAsset ? track.kind !== "video" : track.kind === "video";
  };

  if (selectedTrackId) {
    const selected = tracks.find((track) => track.id === selectedTrackId && isCompatible(track));
    if (selected) return selected;
  }

  return tracks.find(isCompatible) ?? null;
}
