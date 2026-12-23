import type { SubtitleCueDto_Serialize } from "../../generated/bindings";
import {
  areQcThresholdsEqual,
  BUILTIN_DELIVERY_QC_PROFILES,
  cloneQcProfile,
  DELIVERY_QC_MAX_CUSTOM_PROFILES,
  type DeliveryQcProfile,
  type DeliveryQcThresholds,
  isBuiltInQcPresetId,
  isBuiltInQcPresetName,
  prevalidateJsonSafety,
  sanitizeQcText,
  sanitizeThresholdsStrict,
} from "./deliveryQcEngine";

export const DELIVERY_QC_STORAGE_PREFIX = "shitateya.deliveryQc.v1." as const;
export const DELIVERY_QC_HISTORY_LIMIT = 50;

export interface QcStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface DeliveryQcPersistedState {
  readonly version: 1;
  readonly activeProfileId: string;
  readonly customProfiles: readonly DeliveryQcProfile[];
}

export interface LoadQcStateResult {
  readonly state: DeliveryQcPersistedState;
  readonly recovered: boolean;
  readonly warning: string | null;
  readonly persisted: boolean;
}

export interface SaveQcStateResult {
  readonly ok: boolean;
  readonly rollbackFailed: boolean;
  readonly error: string | null;
}

export interface QcHistorySnapshot {
  readonly activeProfileId: string;
  readonly customProfiles: readonly DeliveryQcProfile[];
  readonly draftThresholds: DeliveryQcThresholds;
}

export interface QcHistoryState {
  readonly past: readonly QcHistorySnapshot[];
  readonly present: QcHistorySnapshot;
  readonly future: readonly QcHistorySnapshot[];
}

export type AutoFixRollbackItem =
  | {
      readonly kind: "clip_trim";
      readonly trackId: string;
      readonly clipId: string;
      readonly prevDurationMs: number;
    }
  | {
      readonly kind: "clip_move";
      readonly trackId: string;
      readonly clipId: string;
      readonly prevStartMs: number;
    }
  | {
      readonly kind: "clip_mute";
      readonly trackId: string;
      readonly clipId: string;
      readonly prevMuted: boolean;
    }
  | {
      readonly kind: "clip_audio_mix";
      readonly trackId: string;
      readonly clipId: string;
      readonly prevAudioGainDb: number;
      readonly prevFadeInMs: number;
      readonly prevFadeOutMs: number;
    }
  | {
      readonly kind: "subtitle_cue";
      readonly trackId: string;
      readonly cueId: string;
      readonly prevCue: SubtitleCueDto_Serialize;
    };

export interface AutoFixRollbackBatch {
  readonly projectId: string;
  readonly label: string;
  readonly appliedAtIso: string;
  readonly items: readonly AutoFixRollbackItem[];
}

let profileSeq = 0;

function nextCustomProfileId(): string {
  profileSeq += 1;
  return `qc_prof_${Date.now().toString(36)}_${profileSeq}`;
}

function defaultBrowserStorage(): QcStorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function resolveQcStorageKey(projectId: string | null | undefined): string | null {
  if (typeof projectId !== "string") return null;
  const trimmed = projectId.trim();
  if (trimmed.length === 0) return null;
  const safeId = trimmed.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96);
  if (safeId.length === 0) return null;
  return `${DELIVERY_QC_STORAGE_PREFIX}${safeId}`;
}

export function createDefaultPersistedQcState(): DeliveryQcPersistedState {
  return {
    version: 1,
    activeProfileId: BUILTIN_DELIVERY_QC_PROFILES[0].id,
    customProfiles: [],
  };
}

export function loadDeliveryQcState(
  projectId: string | null | undefined,
  storage?: QcStorageLike | null,
): LoadQcStateResult {
  const key = resolveQcStorageKey(projectId);
  if (!key) {
    return {
      state: createDefaultPersistedQcState(),
      recovered: false,
      warning: null,
      persisted: false,
    };
  }
  const target = storage !== undefined ? storage : defaultBrowserStorage();
  if (!target) {
    return {
      state: createDefaultPersistedQcState(),
      recovered: false,
      warning: null,
      persisted: false,
    };
  }
  let raw: string | null = null;
  try {
    raw = target.getItem(key);
  } catch {
    return {
      state: createDefaultPersistedQcState(),
      recovered: true,
      warning: "保存済み納品前 QC 基準の読み込みに失敗したため、既定状態で起動しました。",
      persisted: false,
    };
  }
  if (raw === null) {
    return {
      state: createDefaultPersistedQcState(),
      recovered: false,
      warning: null,
      persisted: true,
    };
  }

  const safety = prevalidateJsonSafety(raw);
  if (!safety.ok) {
    return {
      state: createDefaultPersistedQcState(),
      recovered: true,
      warning: "保存済み納品前 QC 基準が破損していたため、既定状態へ復旧しました。",
      persisted: true,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(safety.cleanText);
  } catch {
    return {
      state: createDefaultPersistedQcState(),
      recovered: true,
      warning: "保存済み納品前 QC 基準が破損していたため、既定状態へ復旧しました。",
      persisted: true,
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      state: createDefaultPersistedQcState(),
      recovered: true,
      warning: "保存済み納品前 QC 基準の形式が不正なため、既定状態へ復旧しました。",
      persisted: true,
    };
  }

  const root = parsed as Record<string, unknown>;
  const rawList = Array.isArray(root.customProfiles) ? root.customProfiles : [];
  const validProfiles: DeliveryQcProfile[] = [];
  let droppedCount = 0;

  for (const item of rawList) {
    if (validProfiles.length >= DELIVERY_QC_MAX_CUSTOM_PROFILES) {
      droppedCount += 1;
      continue;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      droppedCount += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? sanitizeQcText(rec.id, 64) : "";
    const name = typeof rec.name === "string" ? sanitizeQcText(rec.name, 80, true) : "";
    if (!id || !name || isBuiltInQcPresetId(id) || isBuiltInQcPresetName(name)) {
      droppedCount += 1;
      continue;
    }
    const thRes = sanitizeThresholdsStrict(rec.thresholds);
    if (!thRes.ok) {
      droppedCount += 1;
      continue;
    }
    validProfiles.push({
      id,
      name,
      shortLabel: sanitizeQcText(rec.shortLabel, 24, true) || name.slice(0, 24),
      description: sanitizeQcText(rec.description, 200, true),
      isBuiltIn: false,
      favorite: Boolean(rec.favorite),
      thresholds: thRes.value,
    });
  }

  const rawActiveId =
    typeof root.activeProfileId === "string"
      ? root.activeProfileId
      : BUILTIN_DELIVERY_QC_PROFILES[0].id;
  const activeExists =
    isBuiltInQcPresetId(rawActiveId) || validProfiles.some((p) => p.id === rawActiveId);
  const activeProfileId = activeExists ? rawActiveId : BUILTIN_DELIVERY_QC_PROFILES[0].id;

  return {
    state: {
      version: 1,
      activeProfileId,
      customProfiles: validProfiles,
    },
    recovered: droppedCount > 0,
    warning:
      droppedCount > 0
        ? `保存済み基準のうち破損していた ${droppedCount} 件を除外して復旧しました。`
        : null,
    persisted: true,
  };
}

/**
 * Persists state with read-back verification and automatic rollback on failure.
 * Returns explicit rollbackFailed=true when double failure occurs.
 */
export function saveDeliveryQcState(
  projectId: string | null | undefined,
  state: DeliveryQcPersistedState,
  storage?: QcStorageLike | null,
): SaveQcStateResult {
  const key = resolveQcStorageKey(projectId);
  if (!key) {
    return {
      ok: true,
      rollbackFailed: false,
      error: null,
    };
  }
  const target = storage !== undefined ? storage : defaultBrowserStorage();
  if (!target) {
    return {
      ok: false,
      rollbackFailed: false,
      error: "ブラウザ保存領域が利用できないため、変更はメモリ上のみに保持されています。",
    };
  }

  let previousRaw: string | null = null;
  try {
    previousRaw = target.getItem(key);
  } catch {
    previousRaw = null;
  }

  const serialized = JSON.stringify({
    version: 1,
    activeProfileId: state.activeProfileId,
    customProfiles: state.customProfiles.map(cloneQcProfile),
  });

  const attemptRollback = (): boolean => {
    try {
      if (previousRaw === null) {
        target.removeItem(key);
        return target.getItem(key) === null;
      }
      target.setItem(key, previousRaw);
      return target.getItem(key) === previousRaw;
    } catch {
      return false;
    }
  };

  try {
    target.setItem(key, serialized);
    const readBack = target.getItem(key);
    if (readBack !== serialized) {
      const rolledBack = attemptRollback();
      return {
        ok: false,
        rollbackFailed: !rolledBack,
        error: rolledBack
          ? "保存結果の読み戻し検証に失敗したため、直前の保存状態へ戻しました。"
          : "保存・復旧の両方に失敗しました（現在画面上のメモリ状態とは一致していません）。",
      };
    }
    return { ok: true, rollbackFailed: false, error: null };
  } catch {
    const rolledBack = attemptRollback();
    return {
      ok: false,
      rollbackFailed: !rolledBack,
      error: rolledBack
        ? "保存容量不足または書込エラーのため、直前の保存状態へ戻しました。"
        : "保存・復旧の両方に失敗しました（現在画面上のメモリ状態とは一致していません）。",
    };
  }
}

export function createCustomQcProfile(
  existing: readonly DeliveryQcProfile[],
  input: {
    readonly name: string;
    readonly shortLabel?: string;
    readonly description?: string;
    readonly thresholds: DeliveryQcThresholds;
  },
):
  | { ok: true; profile: DeliveryQcProfile; nextProfiles: readonly DeliveryQcProfile[] }
  | { ok: false; error: string } {
  if (existing.length >= DELIVERY_QC_MAX_CUSTOM_PROFILES) {
    return {
      ok: false,
      error: `独自基準は最大 ${DELIVERY_QC_MAX_CUSTOM_PROFILES} 件まで保存できます。不要な基準を削除してください。`,
    };
  }
  const name = sanitizeQcText(input.name, 80, true);
  if (!name) {
    return { ok: false, error: "独自基準名を入力してください。" };
  }
  if (isBuiltInQcPresetName(name)) {
    return { ok: false, error: `既定基準名「${name}」と同じ名前は使用できません。` };
  }
  if (existing.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, error: `同じ名前の独自基準「${name}」が既に存在します。` };
  }
  const thRes = sanitizeThresholdsStrict(input.thresholds);
  if (!thRes.ok) {
    return { ok: false, error: thRes.error };
  }
  const profile: DeliveryQcProfile = {
    id: nextCustomProfileId(),
    name,
    shortLabel: sanitizeQcText(input.shortLabel ?? name, 24, true) || name.slice(0, 24),
    description: sanitizeQcText(input.description ?? "", 200, true),
    isBuiltIn: false,
    favorite: false,
    thresholds: thRes.value,
  };
  return {
    ok: true,
    profile,
    nextProfiles: [...existing, profile],
  };
}

export function updateCustomQcProfile(
  existing: readonly DeliveryQcProfile[],
  profileId: string,
  patch: {
    readonly name?: string;
    readonly shortLabel?: string;
    readonly description?: string;
    readonly thresholds?: DeliveryQcThresholds;
  },
): { ok: true; nextProfiles: readonly DeliveryQcProfile[] } | { ok: false; error: string } {
  if (isBuiltInQcPresetId(profileId)) {
    return {
      ok: false,
      error: "既定基準は直接上書きできません。別名で独自基準として保存してください。",
    };
  }
  const idx = existing.findIndex((p) => p.id === profileId);
  if (idx < 0) {
    return { ok: false, error: "更新対象の独自基準が見つかりません。" };
  }
  const current = existing[idx];
  const nextName = patch.name !== undefined ? sanitizeQcText(patch.name, 80, true) : current.name;
  if (!nextName) {
    return { ok: false, error: "独自基準名を入力してください。" };
  }
  if (isBuiltInQcPresetName(nextName)) {
    return { ok: false, error: `既定基準名「${nextName}」と同じ名前は使用できません。` };
  }
  if (existing.some((p, i) => i !== idx && p.name.toLowerCase() === nextName.toLowerCase())) {
    return { ok: false, error: `同じ名前の独自基準「${nextName}」が既に存在します。` };
  }
  const nextThresholds = patch.thresholds ? patch.thresholds : current.thresholds;
  const thRes = sanitizeThresholdsStrict(nextThresholds);
  if (!thRes.ok) {
    return { ok: false, error: thRes.error };
  }
  const next = existing.map((p, i) =>
    i === idx
      ? {
          ...p,
          name: nextName,
          shortLabel:
            patch.shortLabel !== undefined
              ? sanitizeQcText(patch.shortLabel, 24, true) || nextName.slice(0, 24)
              : p.shortLabel,
          description:
            patch.description !== undefined
              ? sanitizeQcText(patch.description, 200, true)
              : p.description,
          thresholds: thRes.value,
        }
      : p,
  );
  return { ok: true, nextProfiles: next };
}

export function deleteCustomQcProfile(
  existing: readonly DeliveryQcProfile[],
  profileId: string,
): { ok: true; nextProfiles: readonly DeliveryQcProfile[] } | { ok: false; error: string } {
  if (isBuiltInQcPresetId(profileId)) {
    return { ok: false, error: "既定基準は削除できません。" };
  }
  const next = existing.filter((p) => p.id !== profileId);
  if (next.length === existing.length) {
    return { ok: false, error: "削除対象の独自基準が見つかりません。" };
  }
  return { ok: true, nextProfiles: next };
}

export function duplicateQcProfile(
  existing: readonly DeliveryQcProfile[],
  source: DeliveryQcProfile,
):
  | { ok: true; profile: DeliveryQcProfile; nextProfiles: readonly DeliveryQcProfile[] }
  | { ok: false; error: string } {
  const taken = new Set<string>([
    ...BUILTIN_DELIVERY_QC_PROFILES.map((p) => p.name.toLowerCase()),
    ...existing.map((p) => p.name.toLowerCase()),
  ]);
  const base = source.name.slice(0, 70);
  let candidate = `${base} コピー`;
  for (let n = 2; taken.has(candidate.toLowerCase()) && n < 10_000; n += 1) {
    candidate = `${base} コピー (${n})`;
  }
  return createCustomQcProfile(existing, {
    name: candidate,
    shortLabel: source.shortLabel.slice(0, 24),
    description: source.description,
    thresholds: source.thresholds,
  });
}

export function toggleCustomQcProfileFavorite(
  existing: readonly DeliveryQcProfile[],
  profileId: string,
): readonly DeliveryQcProfile[] {
  return existing.map((p) => (p.id === profileId ? { ...p, favorite: !p.favorite } : p));
}

export function filterAndSortQcProfiles(
  builtIn: readonly DeliveryQcProfile[],
  custom: readonly DeliveryQcProfile[],
  query: string,
  favoriteOnly = false,
): DeliveryQcProfile[] {
  const normalizedQuery = query
    .replace(/\u3000/g, " ")
    .trim()
    .toLowerCase();
  const matches = (p: DeliveryQcProfile) => {
    if (favoriteOnly && !p.favorite) return false;
    if (!normalizedQuery) return true;
    return (
      p.name.toLowerCase().includes(normalizedQuery) ||
      p.shortLabel.toLowerCase().includes(normalizedQuery) ||
      p.description.toLowerCase().includes(normalizedQuery)
    );
  };
  const customFiltered = custom
    .filter(matches)
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name, "ja"));
  const builtInFiltered = builtIn.filter(matches);
  return [...customFiltered, ...builtInFiltered];
}

function cloneHistorySnapshot(snap: QcHistorySnapshot): QcHistorySnapshot {
  return {
    activeProfileId: snap.activeProfileId,
    customProfiles: snap.customProfiles.map(cloneQcProfile),
    draftThresholds: { ...snap.draftThresholds },
  };
}

function areHistorySnapshotsEqual(a: QcHistorySnapshot, b: QcHistorySnapshot): boolean {
  if (a.activeProfileId !== b.activeProfileId) return false;
  if (!areQcThresholdsEqual(a.draftThresholds, b.draftThresholds)) return false;
  if (a.customProfiles.length !== b.customProfiles.length) return false;
  for (let i = 0; i < a.customProfiles.length; i += 1) {
    const pa = a.customProfiles[i];
    const pb = b.customProfiles[i];
    if (
      pa.id !== pb.id ||
      pa.name !== pb.name ||
      pa.shortLabel !== pb.shortLabel ||
      pa.description !== pb.description ||
      pa.favorite !== pb.favorite ||
      !areQcThresholdsEqual(pa.thresholds, pb.thresholds)
    ) {
      return false;
    }
  }
  return true;
}

export function createQcHistory(initial: QcHistorySnapshot): QcHistoryState {
  return {
    past: [],
    present: cloneHistorySnapshot(initial),
    future: [],
  };
}

export function pushQcHistory(
  history: QcHistoryState,
  next: QcHistorySnapshot,
  limit = DELIVERY_QC_HISTORY_LIMIT,
): QcHistoryState {
  const clean = cloneHistorySnapshot(next);
  if (areHistorySnapshotsEqual(history.present, clean)) return history;
  const safeLimit = Math.max(1, Math.round(limit));
  const past = [...history.past, cloneHistorySnapshot(history.present)];
  return {
    past: past.length > safeLimit ? past.slice(past.length - safeLimit) : past,
    present: clean,
    future: [],
  };
}

export function undoQcHistory(
  history: QcHistoryState,
): { history: QcHistoryState; value: QcHistorySnapshot } | null {
  if (history.past.length === 0) return null;
  const previous = cloneHistorySnapshot(history.past[history.past.length - 1]);
  return {
    history: {
      past: history.past.slice(0, -1),
      present: previous,
      future: [cloneHistorySnapshot(history.present), ...history.future].slice(
        0,
        DELIVERY_QC_HISTORY_LIMIT,
      ),
    },
    value: previous,
  };
}

export function redoQcHistory(
  history: QcHistoryState,
): { history: QcHistoryState; value: QcHistorySnapshot } | null {
  if (history.future.length === 0) return null;
  const next = cloneHistorySnapshot(history.future[0]);
  return {
    history: {
      past: [...history.past, cloneHistorySnapshot(history.present)].slice(
        -DELIVERY_QC_HISTORY_LIMIT,
      ),
      present: next,
      future: history.future.slice(1),
    },
    value: next,
  };
}
