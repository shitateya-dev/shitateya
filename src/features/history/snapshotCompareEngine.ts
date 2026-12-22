import type { HistoryWorkspaceKind } from "./historyStore";

export type SnapshotWorkspaceKind = HistoryWorkspaceKind;

export interface SnapshotMetricsSummary {
  readonly layerCount: number;
  readonly clipCount: number;
  readonly trackCount: number;
  readonly subtitleCueCount: number;
  readonly mediaAssetCount: number;
  readonly durationMs: number;
  readonly resolutionLabel: string;
}

export interface SnapshotColorAdjustment {
  readonly exposure?: number | null;
  readonly contrast?: number | null;
  readonly saturation?: number | null;
  readonly temperature?: number | null;
  readonly tint?: number | null;
  readonly highlights?: number | null;
  readonly shadows?: number | null;
  readonly vignette?: number | null;
  readonly sharpness?: number | null;
  readonly [key: string]: unknown;
}

export interface ProjectSnapshotPayload {
  readonly studioMode?: SnapshotWorkspaceKind;
  readonly projectRevision?: number;
  readonly canvasWidth?: number;
  readonly canvasHeight?: number;
  readonly fps?: number;
  readonly layerCount?: number;
  readonly mediaAssetCount?: number;
  readonly masterAdjustment?: SnapshotColorAdjustment | null;
  readonly crop?: Record<string, unknown> | null;
  readonly projectSnapshot?: Record<string, unknown> | null;
  readonly timeline?: Record<string, unknown> | null;
  readonly audioChains?: Record<string, unknown> | null;
  readonly activeAudioTargetId?: string | null;
  readonly scene3d?: Record<string, unknown> | null;
  readonly projectSettings?: Record<string, unknown> | null;
  readonly extra?: Record<string, unknown>;
}

export interface ProjectSnapshotRecord {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly note: string;
  readonly workspace: SnapshotWorkspaceKind;
  readonly createdAtIso: string;
  readonly summary: SnapshotMetricsSummary;
  readonly payload: ProjectSnapshotPayload;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface PersistedSnapshotStoreEnvelope {
  readonly version: 1;
  readonly projectId: string;
  readonly snapshots: readonly ProjectSnapshotRecord[];
  readonly slotAId: string | null;
  readonly slotBId: string | null;
  readonly activeSlot: "A" | "B" | null;
  readonly lastRestoredSnapshotId: string | null;
}

export interface PersistSnapshotsResult {
  readonly ok: boolean;
  readonly compacted: boolean;
  readonly trimmedCount: number;
  readonly warning: string | null;
}

const VALID_WORKSPACES: ReadonlySet<string> = new Set(["photo", "timeline", "audio", "scene3d"]);
const INLINE_DATA_URL_MAX_LENGTH = 8_192;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readFiniteNonNegativeNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

function readPositiveDimension(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.round(value);
}

export function safeDeepClone<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // Fallback to JSON-safe cloning below
    }
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return cloneWithCycleGuard(value, new WeakSet<object>()) as T;
  }
}

function cloneWithCycleGuard(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined || typeof value !== "object") {
    return typeof value === "function" || typeof value === "symbol" ? undefined : value;
  }
  if (seen.has(value)) {
    return undefined;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => cloneWithCycleGuard(item, seen));
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const cloned = cloneWithCycleGuard(entry, seen);
    if (cloned !== undefined) {
      result[key] = cloned;
    }
  }
  return result;
}

export function extractSnapshotMetricsSummary(
  payload: ProjectSnapshotPayload,
  overrides?: Partial<SnapshotMetricsSummary>,
): SnapshotMetricsSummary {
  const projectSnap = isRecord(payload.projectSnapshot) ? payload.projectSnapshot : null;
  const timelineSnap = isRecord(payload.timeline) ? payload.timeline : null;
  const projectSettings = isRecord(payload.projectSettings) ? payload.projectSettings : null;
  const canvas = projectSnap && isRecord(projectSnap.canvas) ? projectSnap.canvas : null;

  const layers = projectSnap && Array.isArray(projectSnap.layers) ? projectSnap.layers : null;
  const layerCount =
    overrides?.layerCount ??
    (layers ? layers.length : (readFiniteNonNegativeNumber(payload.layerCount) ?? 0));

  const tracks = timelineSnap && Array.isArray(timelineSnap.tracks) ? timelineSnap.tracks : [];
  const trackCount = overrides?.trackCount ?? tracks.length;

  let computedClipCount = 0;
  let computedSubtitleCount = 0;
  let maxClipEndMs = 0;

  for (const rawTrack of tracks) {
    if (!isRecord(rawTrack)) continue;
    if (Array.isArray(rawTrack.clips)) {
      computedClipCount += rawTrack.clips.length;
      for (const rawClip of rawTrack.clips) {
        if (!isRecord(rawClip)) continue;
        const startMs = readFiniteNonNegativeNumber(rawClip.startMs) ?? 0;
        const durationMs = readFiniteNonNegativeNumber(rawClip.durationMs) ?? 0;
        maxClipEndMs = Math.max(maxClipEndMs, startMs + durationMs);
      }
    }
    if (Array.isArray(rawTrack.subtitleCues)) {
      computedSubtitleCount += rawTrack.subtitleCues.length;
      for (const rawCue of rawTrack.subtitleCues) {
        if (!isRecord(rawCue)) continue;
        const endMs = readFiniteNonNegativeNumber(rawCue.endMs) ?? 0;
        maxClipEndMs = Math.max(maxClipEndMs, endMs);
      }
    }
  }

  const clipCount = overrides?.clipCount ?? computedClipCount;
  const subtitleCueCount = overrides?.subtitleCueCount ?? computedSubtitleCount;

  const mediaPool =
    projectSnap && Array.isArray(projectSnap.mediaPool) ? projectSnap.mediaPool : null;
  const mediaAssetCount =
    overrides?.mediaAssetCount ??
    (mediaPool ? mediaPool.length : (readFiniteNonNegativeNumber(payload.mediaAssetCount) ?? 0));

  const timelineDurationMs = timelineSnap
    ? readFiniteNonNegativeNumber(timelineSnap.totalDurationMs)
    : null;
  const resolvedDurationMs =
    overrides?.durationMs ??
    Math.round(
      timelineDurationMs !== null && timelineDurationMs > 0 ? timelineDurationMs : maxClipEndMs,
    );

  const width =
    readPositiveDimension(projectSettings?.width) ??
    readPositiveDimension(canvas?.width) ??
    readPositiveDimension(timelineSnap?.width) ??
    readPositiveDimension(payload.canvasWidth);
  const height =
    readPositiveDimension(projectSettings?.height) ??
    readPositiveDimension(canvas?.height) ??
    readPositiveDimension(timelineSnap?.height) ??
    readPositiveDimension(payload.canvasHeight);

  const resolutionLabel =
    overrides?.resolutionLabel ?? (width && height ? `${width}×${height}` : "未設定");

  return {
    layerCount: Math.max(0, Math.round(layerCount)),
    clipCount: Math.max(0, Math.round(clipCount)),
    trackCount: Math.max(0, Math.round(trackCount)),
    subtitleCueCount: Math.max(0, Math.round(subtitleCueCount)),
    mediaAssetCount: Math.max(0, Math.round(mediaAssetCount)),
    durationMs: Math.max(0, Math.round(resolvedDurationMs)),
    resolutionLabel,
  };
}

function formatSignedDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : `${delta}`;
}

export function formatSnapshotDurationSec(durationMs: number): string {
  const safeMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  return `${(safeMs / 1000).toFixed(1)}秒`;
}

export function computeSnapshotDiffSummary(
  a: ProjectSnapshotRecord,
  b: ProjectSnapshotRecord,
): string[] {
  const bullets: string[] = [];

  if (a.summary.layerCount !== b.summary.layerCount) {
    const delta = b.summary.layerCount - a.summary.layerCount;
    bullets.push(
      `レイヤー数: ${a.summary.layerCount} → ${b.summary.layerCount} (${formatSignedDelta(delta)})`,
    );
  }

  if (a.summary.clipCount !== b.summary.clipCount) {
    const delta = b.summary.clipCount - a.summary.clipCount;
    bullets.push(
      `クリップ数: ${a.summary.clipCount} → ${b.summary.clipCount} (${formatSignedDelta(delta)})`,
    );
  }

  if (a.summary.trackCount !== b.summary.trackCount) {
    const delta = b.summary.trackCount - a.summary.trackCount;
    bullets.push(
      `トラック数: ${a.summary.trackCount} → ${b.summary.trackCount} (${formatSignedDelta(delta)})`,
    );
  }

  if (a.summary.subtitleCueCount !== b.summary.subtitleCueCount) {
    const delta = b.summary.subtitleCueCount - a.summary.subtitleCueCount;
    bullets.push(
      `字幕数: ${a.summary.subtitleCueCount} → ${b.summary.subtitleCueCount} (${formatSignedDelta(delta)})`,
    );
  }

  if (a.summary.mediaAssetCount !== b.summary.mediaAssetCount) {
    const delta = b.summary.mediaAssetCount - a.summary.mediaAssetCount;
    bullets.push(
      `素材数: ${a.summary.mediaAssetCount} → ${b.summary.mediaAssetCount} (${formatSignedDelta(delta)})`,
    );
  }

  if (a.summary.durationMs !== b.summary.durationMs) {
    bullets.push(
      `総尺: ${formatSnapshotDurationSec(a.summary.durationMs)} → ${formatSnapshotDurationSec(b.summary.durationMs)}`,
    );
  }

  if (a.summary.resolutionLabel !== b.summary.resolutionLabel) {
    bullets.push(`解像度: ${a.summary.resolutionLabel} → ${b.summary.resolutionLabel}`);
  }

  if (bullets.length === 0) {
    return ["構成数値に差分なし（細部調整のみ）"];
  }

  return bullets;
}

export function buildDefaultSnapshotName(existingCount: number, now: Date = new Date()): string {
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `案 ${Math.max(1, existingCount + 1)} (${hh}:${mm})`;
}

export function formatSnapshotTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "--:--";
  }
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function stripOversizedInlineMedia(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.startsWith("data:") && value.length > INLINE_DATA_URL_MAX_LENGTH) {
      return "";
    }
    return value;
  }
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripOversizedInlineMedia(item));
  }
  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    next[key] = stripOversizedInlineMedia(entry);
  }
  return next;
}

function compactSnapshotForQuota(record: ProjectSnapshotRecord): ProjectSnapshotRecord {
  return {
    ...record,
    payload: stripOversizedInlineMedia(safeDeepClone(record.payload)) as ProjectSnapshotPayload,
  };
}

export function persistSnapshotEnvelopeToStorage(
  storage: StorageLike | null,
  storageKey: string,
  envelope: PersistedSnapshotStoreEnvelope,
): PersistSnapshotsResult {
  if (!storage) {
    return { ok: true, compacted: false, trimmedCount: 0, warning: null };
  }

  const tryWrite = (candidate: PersistedSnapshotStoreEnvelope): boolean => {
    try {
      storage.setItem(storageKey, JSON.stringify(candidate));
      return true;
    } catch {
      return false;
    }
  };

  if (tryWrite(envelope)) {
    return { ok: true, compacted: false, trimmedCount: 0, warning: null };
  }

  // Step 1: Compact oversized inline data URLs inside payloads while preserving all metadata/state
  const compactedSnapshots = envelope.snapshots.map(compactSnapshotForQuota);
  const compactedEnvelope: PersistedSnapshotStoreEnvelope = {
    ...envelope,
    snapshots: compactedSnapshots,
  };
  if (tryWrite(compactedEnvelope)) {
    return {
      ok: true,
      compacted: true,
      trimmedCount: 0,
      warning: "保存容量を節約するため一部プレビュー画像を省略して保存しました。",
    };
  }

  // Step 2: Trim oldest unpinned snapshots until storage accepts it
  const pinnedIds = new Set<string>(
    [envelope.slotAId, envelope.slotBId].filter((id): id is string => Boolean(id)),
  );
  const working = compactedSnapshots.slice();
  let trimmedCount = 0;

  while (working.length > 1) {
    let removeIdx = -1;
    for (let i = working.length - 1; i >= 0; i -= 1) {
      if (!pinnedIds.has(working[i].id)) {
        removeIdx = i;
        break;
      }
    }
    if (removeIdx < 0) {
      removeIdx = working.length - 1;
    }
    working.splice(removeIdx, 1);
    trimmedCount += 1;

    const validIds = new Set(working.map((item) => item.id));
    const slotAId = envelope.slotAId && validIds.has(envelope.slotAId) ? envelope.slotAId : null;
    const slotBId = envelope.slotBId && validIds.has(envelope.slotBId) ? envelope.slotBId : null;
    const activeSlot =
      envelope.activeSlot === "A" && slotAId
        ? "A"
        : envelope.activeSlot === "B" && slotBId
          ? "B"
          : null;
    const lastRestoredSnapshotId =
      envelope.lastRestoredSnapshotId && validIds.has(envelope.lastRestoredSnapshotId)
        ? envelope.lastRestoredSnapshotId
        : null;

    if (
      tryWrite({
        ...envelope,
        snapshots: working,
        slotAId,
        slotBId,
        activeSlot,
        lastRestoredSnapshotId,
      })
    ) {
      return {
        ok: true,
        compacted: true,
        trimmedCount,
        warning: `ブラウザ保存容量の上限に達したため、古いスナップショット ${trimmedCount} 件を自動整理しました。`,
      };
    }
  }

  return {
    ok: false,
    compacted: true,
    trimmedCount,
    warning: "ブラウザ保存容量の上限に達したため、このセッション内のみで保持しています。",
  };
}

function normalizeSnapshotRecord(
  raw: unknown,
  fallbackProjectId: string,
): ProjectSnapshotRecord | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : null;
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : null;
  if (!id || !name) return null;

  const projectId =
    typeof raw.projectId === "string" && raw.projectId.trim()
      ? raw.projectId.trim()
      : fallbackProjectId;
  const note = typeof raw.note === "string" ? raw.note : "";
  const workspace: SnapshotWorkspaceKind =
    typeof raw.workspace === "string" && VALID_WORKSPACES.has(raw.workspace)
      ? (raw.workspace as SnapshotWorkspaceKind)
      : "photo";
  const createdAtIso =
    typeof raw.createdAtIso === "string" && !Number.isNaN(new Date(raw.createdAtIso).getTime())
      ? raw.createdAtIso
      : new Date(0).toISOString();
  const payload = isRecord(raw.payload) ? safeDeepClone(raw.payload as ProjectSnapshotPayload) : {};

  const rawSummary = isRecord(raw.summary) ? raw.summary : null;
  const summary: SnapshotMetricsSummary = rawSummary
    ? {
        layerCount: Math.round(readFiniteNonNegativeNumber(rawSummary.layerCount) ?? 0),
        clipCount: Math.round(readFiniteNonNegativeNumber(rawSummary.clipCount) ?? 0),
        trackCount: Math.round(readFiniteNonNegativeNumber(rawSummary.trackCount) ?? 0),
        subtitleCueCount: Math.round(readFiniteNonNegativeNumber(rawSummary.subtitleCueCount) ?? 0),
        mediaAssetCount: Math.round(readFiniteNonNegativeNumber(rawSummary.mediaAssetCount) ?? 0),
        durationMs: Math.round(readFiniteNonNegativeNumber(rawSummary.durationMs) ?? 0),
        resolutionLabel:
          typeof rawSummary.resolutionLabel === "string" && rawSummary.resolutionLabel.trim()
            ? rawSummary.resolutionLabel.trim()
            : "未設定",
      }
    : extractSnapshotMetricsSummary(payload);

  return {
    id,
    projectId,
    name,
    note,
    workspace,
    createdAtIso,
    summary,
    payload,
  };
}

export function loadSnapshotEnvelopeFromStorage(
  storage: StorageLike | null,
  storageKey: string,
  projectId: string,
): PersistedSnapshotStoreEnvelope | null {
  if (!storage) return null;
  let rawText: string | null = null;
  try {
    rawText = storage.getItem(storageKey);
  } catch {
    return null;
  }
  if (!rawText) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.snapshots)) {
    return null;
  }

  const snapshots: ProjectSnapshotRecord[] = [];
  const seenIds = new Set<string>();
  for (const item of parsed.snapshots) {
    const normalized = normalizeSnapshotRecord(item, projectId);
    if (normalized && !seenIds.has(normalized.id)) {
      seenIds.add(normalized.id);
      snapshots.push(normalized);
    }
  }

  const slotAId =
    typeof parsed.slotAId === "string" && seenIds.has(parsed.slotAId) ? parsed.slotAId : null;
  const slotBId =
    typeof parsed.slotBId === "string" && seenIds.has(parsed.slotBId) ? parsed.slotBId : null;
  const activeSlot =
    parsed.activeSlot === "A" && slotAId ? "A" : parsed.activeSlot === "B" && slotBId ? "B" : null;
  const lastRestoredSnapshotId =
    typeof parsed.lastRestoredSnapshotId === "string" && seenIds.has(parsed.lastRestoredSnapshotId)
      ? parsed.lastRestoredSnapshotId
      : null;

  return {
    version: 1,
    projectId,
    snapshots,
    slotAId,
    slotBId,
    activeSlot,
    lastRestoredSnapshotId,
  };
}
