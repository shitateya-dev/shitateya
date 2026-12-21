import { useSyncExternalStore } from "react";
import type {
  MediaAssetDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import {
  DEFAULT_MULTICAM_ANGLE_COLORS,
  MAX_MULTICAM_ANGLES,
  type MulticamAngle,
  type MulticamAngleIndex,
  type MulticamAudioMode,
  type MulticamCut,
  type MulticamGroup,
  normalizeMulticamCuts,
  resolveDefaultAngle,
} from "./multicamEngine";

export type MonitorViewMode = "program" | "multicam";

export interface MulticamProjectSnapshot {
  readonly viewMode: MonitorViewMode;
  readonly group: MulticamGroup | null;
}

export interface MulticamStoreState extends MulticamProjectSnapshot {
  readonly projectId: string;
}

export const MULTICAM_STORAGE_KEY_PREFIX = "shitateya:multicam:v1";
export const DEFAULT_MULTICAM_PROJECT_ID = "default";
export const DEFAULT_VIDEO_ANGLE_DURATION_MS = 10_000;
export const DEFAULT_IMAGE_ANGLE_DURATION_MS = 5_000;
const MAX_PERSISTED_WAVEFORM_BINS = 2048;

export function getMulticamStorageKey(projectId: string = DEFAULT_MULTICAM_PROJECT_ID): string {
  const normalizedId = projectId.trim() || DEFAULT_MULTICAM_PROJECT_ID;
  return `${MULTICAM_STORAGE_KEY_PREFIX}:${normalizedId}`;
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isValidAngleIndex(value: unknown): value is MulticamAngleIndex {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

function isValidAudioMode(value: unknown): value is MulticamAudioMode {
  return value === "follow_video" || value === "lock_cam1";
}

function isValidViewMode(value: unknown): value is MonitorViewMode {
  return value === "program" || value === "multicam";
}

function sanitizeWaveformPeaks(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const cleaned: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const val = raw[i];
    cleaned.push(typeof val === "number" && Number.isFinite(val) ? val : 0);
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function trimPeaksForStorage(peaks: readonly number[] | undefined): number[] | undefined {
  if (!peaks || peaks.length === 0) return undefined;
  if (peaks.length <= MAX_PERSISTED_WAVEFORM_BINS) {
    return Array.from(peaks);
  }
  const sampled: number[] = [];
  const step = peaks.length / MAX_PERSISTED_WAVEFORM_BINS;
  for (let i = 0; i < MAX_PERSISTED_WAVEFORM_BINS; i += 1) {
    sampled.push(peaks[Math.floor(i * step)] ?? 0);
  }
  return sampled;
}

function resolveAssetDurationMs(asset: MediaAssetDto_Serialize): number {
  if (
    typeof asset.durationMs === "number" &&
    Number.isFinite(asset.durationMs) &&
    asset.durationMs > 0
  ) {
    return Math.max(1, Math.round(asset.durationMs));
  }
  return asset.kind === "image" ? DEFAULT_IMAGE_ANGLE_DURATION_MS : DEFAULT_VIDEO_ANGLE_DURATION_MS;
}

/**
 * メディアプール素材に加え、タイムライン上の映像クリップ参照も補完して
 * マルチカム割当候補の素材一覧を組み立てる。
 */
export function collectMulticamSourceAssets(
  mediaAssets: readonly MediaAssetDto_Serialize[],
  timeline?: TimelineSnapshotDto_Serialize | null,
): MediaAssetDto_Serialize[] {
  if (!timeline) {
    return [...mediaAssets];
  }
  const merged: MediaAssetDto_Serialize[] = [...mediaAssets];
  const seenPaths = new Set(mediaAssets.map((asset) => asset.path));
  const seenIds = new Set(mediaAssets.map((asset) => asset.id));

  for (const track of timeline.tracks) {
    if (track.kind !== "video") continue;
    for (const clip of track.clips) {
      if (!clip.sourcePath || seenPaths.has(clip.sourcePath)) continue;
      const syntheticId = seenIds.has(clip.id) ? `tl_asset_${clip.id}` : clip.id;
      seenPaths.add(clip.sourcePath);
      seenIds.add(syntheticId);
      merged.push({
        id: syntheticId,
        name: clip.name,
        path: clip.sourcePath,
        kind: "video",
        width: null,
        height: null,
        durationMs: clip.durationMs,
        fps: timeline.fps,
        waveformPeaks: [],
        fileSizeBytes: null,
        thumbnailUri: "",
      });
    }
  }
  return merged;
}

/**
 * プロジェクトのメディア資産からマルチカムアングルへ割り当て可能な映像・画像素材のみを返す。
 * 動画素材を先頭、画像素材を後続にして、実収録カメラ素材が優先的にカメラ1〜4へ入る順序にする。
 */
export function getMulticamEligibleAssets(
  mediaAssets: readonly MediaAssetDto_Serialize[],
): MediaAssetDto_Serialize[] {
  const videos: MediaAssetDto_Serialize[] = [];
  const images: MediaAssetDto_Serialize[] = [];
  for (const asset of mediaAssets) {
    if (asset.kind === "video") {
      videos.push(asset);
    } else if (asset.kind === "image") {
      images.push(asset);
    }
  }
  return [...videos, ...images];
}

export function buildMulticamAngleFromAsset(
  asset: MediaAssetDto_Serialize,
  index: MulticamAngleIndex,
  existing?: Partial<Pick<MulticamAngle, "label" | "syncOffsetMs" | "audioFollowsVideo">>,
): MulticamAngle {
  const waveformPeaks = sanitizeWaveformPeaks(asset.waveformPeaks);
  return {
    id: `cam${index}`,
    index,
    label: existing?.label?.trim() || `カメラ${index}`,
    assetId: asset.id,
    assetName: asset.name,
    durationMs: resolveAssetDurationMs(asset),
    syncOffsetMs:
      existing?.syncOffsetMs !== undefined && Number.isFinite(existing.syncOffsetMs)
        ? Math.round(existing.syncOffsetMs)
        : 0,
    audioFollowsVideo: existing?.audioFollowsVideo ?? true,
    colorHex: DEFAULT_MULTICAM_ANGLE_COLORS[index - 1],
    ...(waveformPeaks ? { waveformPeaks } : {}),
  };
}

export function buildDefaultMulticamGroupFromAssets(
  mediaAssets: readonly MediaAssetDto_Serialize[],
  projectName?: string,
): MulticamGroup {
  const eligible = getMulticamEligibleAssets(mediaAssets).slice(0, MAX_MULTICAM_ANGLES);
  const angles: MulticamAngle[] = eligible.map((asset, idx) =>
    buildMulticamAngleFromAsset(asset, (idx + 1) as MulticamAngleIndex),
  );
  const firstAngle = resolveDefaultAngle(angles);
  return {
    id: "mc_main",
    name: projectName?.trim() ? `${projectName.trim()} マルチカム` : "マルチカム 1",
    angles,
    cuts: firstAngle ? [{ id: `mcut_0_${firstAngle.id}`, startMs: 0, angleId: firstAngle.id }] : [],
    audioMode: "follow_video",
    referenceAngleId: firstAngle?.id,
  };
}

/**
 * 既存のマルチカムグループに最新メディア資産のメタデータ（名称・尺・波形）を反映し、
 * 手動解除されていない空きカメラ枠（1〜4）へ未割当の映像・画像素材を自動で補完する。
 * グループ未作成またはアングルが空の場合はプロジェクト素材から自動初期化する。
 */
export function reconcileMulticamGroupWithAssets(
  group: MulticamGroup | null,
  mediaAssets: readonly MediaAssetDto_Serialize[],
  projectName?: string,
): MulticamGroup {
  if (!group) {
    return buildDefaultMulticamGroupFromAssets(mediaAssets, projectName);
  }
  const manuallyCleared = new Set<MulticamAngleIndex>(group.manuallyClearedSlots ?? []);
  if (group.angles.length === 0 && manuallyCleared.size === 0) {
    const eligible = getMulticamEligibleAssets(mediaAssets);
    if (eligible.length > 0) {
      return buildDefaultMulticamGroupFromAssets(mediaAssets, projectName);
    }
    return group;
  }

  const assetMap = new Map(mediaAssets.map((asset) => [asset.id, asset]));
  let changed = false;
  const nextAngles: MulticamAngle[] = group.angles.map((angle) => {
    const liveAsset = assetMap.get(angle.assetId);
    if (!liveAsset) return angle;
    const liveDuration = resolveAssetDurationMs(liveAsset);
    const livePeaks = sanitizeWaveformPeaks(liveAsset.waveformPeaks);
    const shouldUpdatePeaks =
      (!angle.waveformPeaks || angle.waveformPeaks.length === 0) &&
      livePeaks !== undefined &&
      livePeaks.length > 0;
    if (
      angle.assetName === liveAsset.name &&
      angle.durationMs === liveDuration &&
      !shouldUpdatePeaks
    ) {
      return angle;
    }
    changed = true;
    return {
      ...angle,
      assetName: liveAsset.name,
      durationMs: liveDuration,
      ...(shouldUpdatePeaks
        ? { waveformPeaks: livePeaks }
        : angle.waveformPeaks
          ? { waveformPeaks: angle.waveformPeaks }
          : {}),
    };
  });

  // 後から追加された素材を、手動で未割当にしていない空きカメラ枠（1〜4）へ自動割当する
  if (nextAngles.length < MAX_MULTICAM_ANGLES) {
    const usedSlots = new Set<MulticamAngleIndex>(nextAngles.map((angle) => angle.index));
    const usedAssetIds = new Set(nextAngles.map((angle) => angle.assetId));
    const unassignedEligible = getMulticamEligibleAssets(mediaAssets).filter(
      (asset) => !usedAssetIds.has(asset.id),
    );
    let candidateIdx = 0;
    const allSlots: readonly MulticamAngleIndex[] = [1, 2, 3, 4];
    for (const slot of allSlots) {
      if (usedSlots.has(slot) || manuallyCleared.has(slot)) continue;
      const nextAsset = unassignedEligible[candidateIdx];
      if (!nextAsset) break;
      candidateIdx += 1;
      nextAngles.push(
        buildMulticamAngleFromAsset(nextAsset, slot, {
          audioFollowsVideo: group.audioMode === "follow_video",
        }),
      );
      usedSlots.add(slot);
      usedAssetIds.add(nextAsset.id);
      changed = true;
    }
  }

  if (!changed) return group;

  nextAngles.sort((a, b) => a.index - b.index);
  const validAngleIds = new Set(nextAngles.map((angle) => angle.id));
  const defaultAngle = resolveDefaultAngle(nextAngles);
  const nextReferenceAngleId =
    group.referenceAngleId && validAngleIds.has(group.referenceAngleId)
      ? group.referenceAngleId
      : defaultAngle?.id;
  const nextCuts =
    group.cuts.length > 0
      ? group.cuts
      : defaultAngle
        ? [{ id: `mcut_0_${defaultAngle.id}`, startMs: 0, angleId: defaultAngle.id }]
        : [];

  return {
    ...group,
    angles: nextAngles,
    cuts: nextCuts,
    referenceAngleId: nextReferenceAngleId,
  };
}

/**
 * 指定カメラ枠 (1〜4) へプロジェクト素材を割り当てる（null で割当解除）。
 * カット点と基準カメラ ID は破綻しないよう自動で正規化する。
 */
export function assignMulticamAngleAsset(
  group: MulticamGroup,
  slot: MulticamAngleIndex,
  asset: MediaAssetDto_Serialize | null,
): MulticamGroup {
  const existing = group.angles.find((angle) => angle.index === slot);
  const others = group.angles.filter((angle) => angle.index !== slot);
  const clearedSet = new Set<MulticamAngleIndex>(group.manuallyClearedSlots ?? []);

  let nextAngles: MulticamAngle[];
  if (!asset) {
    nextAngles = others;
    clearedSet.add(slot);
  } else {
    clearedSet.delete(slot);
    const isSameAsset = existing?.assetId === asset.id;
    const nextAngle = buildMulticamAngleFromAsset(asset, slot, {
      label: existing?.label,
      syncOffsetMs: isSameAsset ? existing.syncOffsetMs : 0,
      audioFollowsVideo: group.audioMode === "follow_video",
    });
    nextAngles = [...others, nextAngle].sort((a, b) => a.index - b.index);
  }

  const validAngleIds = new Set(nextAngles.map((angle) => angle.id));
  const defaultAngle = resolveDefaultAngle(nextAngles);
  const nextReferenceAngleId =
    group.referenceAngleId && validAngleIds.has(group.referenceAngleId)
      ? group.referenceAngleId
      : defaultAngle?.id;

  const filteredCuts = group.cuts.filter((cut) => validAngleIds.has(cut.angleId));
  const normalizedCuts = defaultAngle
    ? normalizeMulticamCuts(
        filteredCuts.length > 0
          ? filteredCuts
          : [{ id: `mcut_0_${defaultAngle.id}`, startMs: 0, angleId: defaultAngle.id }],
        { defaultAngleId: defaultAngle.id },
      )
    : [];
  const nextManuallyCleared = Array.from(clearedSet).sort((a, b) => a - b);

  return {
    ...group,
    angles: nextAngles,
    cuts: normalizedCuts,
    referenceAngleId: nextReferenceAngleId,
    ...(nextManuallyCleared.length > 0
      ? { manuallyClearedSlots: nextManuallyCleared }
      : { manuallyClearedSlots: undefined }),
  };
}

/**
 * マルチカムグループの総尺 (ms) を算出する。
 * タイムラインが空の段階でも収録アングルの最長尺からカット割り・確定配置ができるようにする。
 */
export function computeMulticamTotalDurationMs(
  group: MulticamGroup,
  timelineTotalDurationMs: number,
): number {
  let maxAngleMs = 0;
  for (const angle of group.angles) {
    if (Number.isFinite(angle.durationMs) && angle.durationMs > maxAngleMs) {
      maxAngleMs = Math.round(angle.durationMs);
    }
  }
  if (maxAngleMs > 0) {
    return maxAngleMs;
  }
  return Math.max(
    0,
    Math.round(Number.isFinite(timelineTotalDurationMs) ? timelineTotalDurationMs : 0),
  );
}

export function resolveMulticamWaveformMsPerBin(group: MulticamGroup): number {
  const refAngle =
    (group.referenceAngleId
      ? group.angles.find((angle) => angle.id === group.referenceAngleId)
      : undefined) ?? resolveDefaultAngle(group.angles);
  if (refAngle?.waveformPeaks && refAngle.waveformPeaks.length > 0 && refAngle.durationMs > 0) {
    return refAngle.durationMs / refAngle.waveformPeaks.length;
  }
  return 10;
}

function sanitizeAngle(raw: unknown): MulticamAngle | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (!isValidAngleIndex(rec.index)) return null;
  const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `cam${rec.index}`;
  const assetId = typeof rec.assetId === "string" ? rec.assetId.trim() : "";
  if (!assetId) return null;
  const assetName =
    typeof rec.assetName === "string" && rec.assetName.trim() ? rec.assetName.trim() : assetId;
  const label =
    typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : `カメラ${rec.index}`;
  const durationMs =
    typeof rec.durationMs === "number" && Number.isFinite(rec.durationMs) && rec.durationMs > 0
      ? Math.round(rec.durationMs)
      : DEFAULT_VIDEO_ANGLE_DURATION_MS;
  const syncOffsetMs =
    typeof rec.syncOffsetMs === "number" && Number.isFinite(rec.syncOffsetMs)
      ? Math.round(rec.syncOffsetMs)
      : 0;
  const audioFollowsVideo =
    typeof rec.audioFollowsVideo === "boolean" ? rec.audioFollowsVideo : true;
  const colorHex =
    typeof rec.colorHex === "string" && rec.colorHex.trim()
      ? rec.colorHex.trim()
      : DEFAULT_MULTICAM_ANGLE_COLORS[rec.index - 1];
  const waveformPeaks = sanitizeWaveformPeaks(rec.waveformPeaks);

  return {
    id,
    index: rec.index,
    label,
    assetId,
    assetName,
    durationMs,
    syncOffsetMs,
    audioFollowsVideo,
    colorHex,
    ...(waveformPeaks ? { waveformPeaks } : {}),
  };
}

function sanitizeCuts(
  raw: unknown,
  validAngleIds: Set<string>,
  defaultAngleId?: string,
): MulticamCut[] {
  if (!Array.isArray(raw)) return [];
  const cuts: MulticamCut[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : "";
    const angleId = typeof rec.angleId === "string" ? rec.angleId.trim() : "";
    const startMs =
      typeof rec.startMs === "number" && Number.isFinite(rec.startMs)
        ? Math.max(0, Math.round(rec.startMs))
        : -1;
    if (!id || !angleId || startMs < 0 || !validAngleIds.has(angleId)) continue;
    cuts.push({ id, startMs, angleId });
  }
  return normalizeMulticamCuts(cuts, { defaultAngleId });
}

function sanitizeGroup(raw: unknown): MulticamGroup | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : "mc_main";
  const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "マルチカム 1";
  const audioMode: MulticamAudioMode = isValidAudioMode(rec.audioMode)
    ? rec.audioMode
    : "follow_video";

  const seenSlots = new Set<MulticamAngleIndex>();
  const angles: MulticamAngle[] = [];
  if (Array.isArray(rec.angles)) {
    for (const item of rec.angles) {
      const sanitized = sanitizeAngle(item);
      if (sanitized && !seenSlots.has(sanitized.index)) {
        seenSlots.add(sanitized.index);
        angles.push(sanitized);
      }
    }
  }
  angles.sort((a, b) => a.index - b.index);

  const validAngleIds = new Set(angles.map((angle) => angle.id));
  const defaultAngle = resolveDefaultAngle(angles);
  const cuts = sanitizeCuts(rec.cuts, validAngleIds, defaultAngle?.id);
  const referenceAngleId =
    typeof rec.referenceAngleId === "string" && validAngleIds.has(rec.referenceAngleId)
      ? rec.referenceAngleId
      : defaultAngle?.id;

  const manuallyClearedSlots: MulticamAngleIndex[] = [];
  if (Array.isArray(rec.manuallyClearedSlots)) {
    const seenCleared = new Set<MulticamAngleIndex>();
    for (const slot of rec.manuallyClearedSlots) {
      if (isValidAngleIndex(slot) && !seenSlots.has(slot) && !seenCleared.has(slot)) {
        seenCleared.add(slot);
        manuallyClearedSlots.push(slot);
      }
    }
    manuallyClearedSlots.sort((a, b) => a - b);
  }

  return {
    id,
    name,
    angles,
    cuts,
    audioMode,
    referenceAngleId,
    ...(manuallyClearedSlots.length > 0 ? { manuallyClearedSlots } : {}),
  };
}

function createDefaultSnapshot(): MulticamProjectSnapshot {
  return {
    viewMode: "program",
    group: null,
  };
}

function readPersistedSnapshotOrNull(projectId: string): MulticamProjectSnapshot | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(getMulticamStorageKey(projectId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const rec = parsed as Record<string, unknown>;
    return {
      viewMode: isValidViewMode(rec.viewMode) ? rec.viewMode : "program",
      group: sanitizeGroup(rec.group),
    };
  } catch {
    return null;
  }
}

export function readPersistedMulticamSnapshot(
  projectId: string = DEFAULT_MULTICAM_PROJECT_ID,
): MulticamProjectSnapshot {
  return readPersistedSnapshotOrNull(projectId) ?? createDefaultSnapshot();
}

function persistSnapshot(projectId: string, snapshot: MulticamProjectSnapshot): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const serializableGroup = snapshot.group
      ? {
          ...snapshot.group,
          angles: snapshot.group.angles.map((angle) => ({
            ...angle,
            waveformPeaks: trimPeaksForStorage(angle.waveformPeaks),
          })),
        }
      : null;
    storage.setItem(
      getMulticamStorageKey(projectId),
      JSON.stringify({
        viewMode: snapshot.viewMode,
        group: serializableGroup,
      }),
    );
  } catch {
    // ストレージ容量超過や制限環境ではインメモリ状態のみを維持する
  }
}

function normalizeProjectId(projectId?: string | null): string {
  return projectId?.trim() || DEFAULT_MULTICAM_PROJECT_ID;
}

function createInitialState(projectId: string = DEFAULT_MULTICAM_PROJECT_ID): MulticamStoreState {
  const normalizedId = normalizeProjectId(projectId);
  const persisted = readPersistedMulticamSnapshot(normalizedId);
  return {
    projectId: normalizedId,
    viewMode: persisted.viewMode,
    group: persisted.group,
  };
}

let currentState: MulticamStoreState = createInitialState();
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitState(next: MulticamStoreState, shouldPersist: boolean): MulticamStoreState {
  currentState = next;
  if (shouldPersist) {
    persistSnapshot(next.projectId, {
      viewMode: next.viewMode,
      group: next.group,
    });
  }
  emitChange();
  return next;
}

/**
 * レンダー時（SSR を含む）に対象プロジェクトのマルチカム状態とグループを安全に解決する。
 */
export function resolveMulticamProjectState(
  state: MulticamStoreState,
  projectId: string | null | undefined,
  mediaAssets: readonly MediaAssetDto_Serialize[],
  projectName?: string,
): { readonly viewMode: MonitorViewMode; readonly group: MulticamGroup } {
  const normalizedId = normalizeProjectId(projectId);
  let snapshot: MulticamProjectSnapshot;
  if (state.projectId === normalizedId) {
    snapshot = { viewMode: state.viewMode, group: state.group };
  } else {
    const persisted = readPersistedSnapshotOrNull(normalizedId);
    snapshot = persisted ?? createDefaultSnapshot();
  }
  return {
    viewMode: snapshot.viewMode,
    group: reconcileMulticamGroupWithAssets(snapshot.group, mediaAssets, projectName),
  };
}

export function getMulticamStoreState(): MulticamStoreState {
  return currentState;
}

export function subscribeMulticamStoreState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMulticamStoreState(): MulticamStoreState {
  return useSyncExternalStore(
    subscribeMulticamStoreState,
    getMulticamStoreState,
    getMulticamStoreState,
  );
}

export const multicamStoreActions = {
  setActiveProject(
    projectId: string | null | undefined,
    mediaAssets?: readonly MediaAssetDto_Serialize[],
    projectName?: string,
  ): MulticamStoreState {
    const normalizedId = normalizeProjectId(projectId);
    const persisted =
      currentState.projectId === normalizedId
        ? { viewMode: currentState.viewMode, group: currentState.group }
        : readPersistedMulticamSnapshot(normalizedId);
    const reconciledGroup = mediaAssets
      ? reconcileMulticamGroupWithAssets(persisted.group, mediaAssets, projectName)
      : persisted.group;
    if (
      currentState.projectId === normalizedId &&
      currentState.viewMode === persisted.viewMode &&
      currentState.group === reconciledGroup
    ) {
      return currentState;
    }
    return commitState(
      {
        projectId: normalizedId,
        viewMode: persisted.viewMode,
        group: reconciledGroup,
      },
      false,
    );
  },

  setViewMode(
    viewMode: MonitorViewMode,
    projectId?: string | null,
    mediaAssets?: readonly MediaAssetDto_Serialize[],
    projectName?: string,
  ): MulticamStoreState {
    const normalizedId = projectId ? normalizeProjectId(projectId) : currentState.projectId;
    const base =
      currentState.projectId === normalizedId
        ? { viewMode: currentState.viewMode, group: currentState.group }
        : readPersistedMulticamSnapshot(normalizedId);
    const nextGroup = mediaAssets
      ? reconcileMulticamGroupWithAssets(base.group, mediaAssets, projectName)
      : base.group;
    return commitState(
      {
        projectId: normalizedId,
        viewMode,
        group: nextGroup,
      },
      true,
    );
  },

  toggleViewMode(
    projectId?: string | null,
    mediaAssets?: readonly MediaAssetDto_Serialize[],
    projectName?: string,
  ): MulticamStoreState {
    const normalizedId = projectId ? normalizeProjectId(projectId) : currentState.projectId;
    const base =
      currentState.projectId === normalizedId
        ? { viewMode: currentState.viewMode, group: currentState.group }
        : readPersistedMulticamSnapshot(normalizedId);
    const nextMode: MonitorViewMode = base.viewMode === "multicam" ? "program" : "multicam";
    return this.setViewMode(nextMode, normalizedId, mediaAssets, projectName);
  },

  setGroup(group: MulticamGroup, projectId?: string | null): MulticamStoreState {
    const normalizedId = projectId ? normalizeProjectId(projectId) : currentState.projectId;
    const base =
      currentState.projectId === normalizedId
        ? { viewMode: currentState.viewMode, group: currentState.group }
        : readPersistedMulticamSnapshot(normalizedId);
    return commitState(
      {
        projectId: normalizedId,
        viewMode: base.viewMode,
        group,
      },
      true,
    );
  },

  assignAngleAsset(
    slot: MulticamAngleIndex,
    asset: MediaAssetDto_Serialize | null,
    mediaAssets: readonly MediaAssetDto_Serialize[],
    projectId?: string | null,
    projectName?: string,
  ): MulticamStoreState {
    const normalizedId = projectId ? normalizeProjectId(projectId) : currentState.projectId;
    const resolved = resolveMulticamProjectState(
      currentState,
      normalizedId,
      mediaAssets,
      projectName,
    );
    const nextGroup = assignMulticamAngleAsset(resolved.group, slot, asset);
    return commitState(
      {
        projectId: normalizedId,
        viewMode: resolved.viewMode,
        group: nextGroup,
      },
      true,
    );
  },

  hydrateFromStorage(projectId?: string | null): MulticamStoreState {
    const normalizedId = projectId ? normalizeProjectId(projectId) : currentState.projectId;
    const persisted = readPersistedMulticamSnapshot(normalizedId);
    return commitState(
      {
        projectId: normalizedId,
        viewMode: persisted.viewMode,
        group: persisted.group,
      },
      false,
    );
  },

  reset(options?: {
    readonly projectId?: string | null;
    readonly clearStorage?: boolean;
  }): MulticamStoreState {
    const normalizedId = normalizeProjectId(options?.projectId ?? currentState.projectId);
    const clearStorage = options?.clearStorage ?? true;
    if (clearStorage) {
      const storage = getStorage();
      try {
        storage?.removeItem(getMulticamStorageKey(normalizedId));
      } catch {
        // ignore storage errors
      }
    }
    return commitState(
      {
        projectId: normalizedId,
        viewMode: "program",
        group: null,
      },
      false,
    );
  },
};
