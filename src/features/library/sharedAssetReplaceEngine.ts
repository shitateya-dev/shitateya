import type {
  AssetLibraryEntryDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import {
  type BibleEntryRevision,
  type BibleVersionDocument,
  createEntryRevision,
  type EpisodeAdoptionRecord,
  getAdoptionsForEntry,
  getEntryRevisions,
} from "../bible/bibleVersionEngine";
import type { WorldBibleEntry } from "../bible/worldBibleEngine";

export const SHARED_ASSET_REPLACE_STORAGE_KEY = "shitateya.shared_asset_replace.v1";

export interface AssetVersionRecord {
  readonly versionId: string;
  readonly assetId: string;
  readonly versionNumber: number;
  readonly label: string;
  readonly sourcePath: string;
  readonly displayName: string;
  readonly changeReason: string;
  readonly createdAtIso: string;
}

export interface AssetUsageBindingState {
  readonly adoptedVersionId: string;
  readonly pinned: boolean;
  readonly updatedAtIso: string;
  readonly updatedReason: string;
}

export interface AssetReplaceHistoryEntry {
  readonly id: string;
  readonly projectId: string;
  readonly assetId: string;
  readonly assetTitle: string;
  readonly targetVersionId: string;
  readonly targetVersionLabel: string;
  readonly reason: string;
  readonly createdAtIso: string;
  readonly affectedUsageKeys: readonly string[];
  readonly affectedUsageLabels: readonly string[];
  readonly beforeVersionByUsage: Readonly<Record<string, string>>;
  readonly afterVersionByUsage: Readonly<Record<string, string>>;
  readonly beforeSourceByUsage: Readonly<Record<string, string>>;
  readonly afterSourceByUsage: Readonly<Record<string, string>>;
  readonly reverted: boolean;
  readonly revertedAtIso: string | null;
}

export interface SharedAssetReplaceProjectDoc {
  readonly versionsByAsset: Record<string, AssetVersionRecord[]>;
  readonly bindingsByUsage: Record<string, AssetUsageBindingState>;
  readonly history: AssetReplaceHistoryEntry[];
}

export interface SharedAssetReplaceStoreDoc {
  readonly version: 1;
  readonly projects: Record<string, SharedAssetReplaceProjectDoc>;
}

export interface DiscoveredAssetUsage {
  readonly usageKey: string;
  readonly scope: "top_level" | "compound";
  readonly projectId: string;
  readonly trackId: string;
  readonly trackName: string;
  readonly clipId: string;
  readonly clipName: string;
  readonly compoundId: string | null;
  readonly compoundName: string | null;
  readonly episodeLabel: string;
  readonly sceneLabel: string;
  readonly displayLabel: string;
  readonly sourcePath: string;
  readonly adoptedVersionId: string;
  readonly adoptedVersionLabel: string;
  readonly pinned: boolean;
  readonly updatedReason: string;
}

export interface AssetClipSourcePatch {
  readonly usageKey: string;
  readonly displayLabel: string;
  readonly scope: "top_level" | "compound";
  readonly compoundId: string | null;
  readonly trackId: string;
  readonly clipId: string;
  readonly prevSourcePath: string;
  readonly nextSourcePath: string;
}

export interface OutputCombinationRow {
  readonly usageKey: string;
  readonly displayLabel: string;
  readonly episodeLabel: string;
  readonly sourcePath: string;
  readonly versionLabel: string;
  readonly pinned: boolean;
}

export interface BibleSampleImpactItem {
  readonly entryId: string;
  readonly entryTitle: string;
  readonly currentVersionLabel: string;
  readonly sampleRoleLabel: string;
  readonly adoptions: readonly {
    readonly recordId: string;
    readonly scopeTitle: string;
    readonly adoptedVersionLabel: string;
    readonly approved: boolean;
    readonly pinned: boolean;
    readonly statusLabel: string;
  }[];
}

export interface AssetReplaceStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

let memoryDoc: SharedAssetReplaceStoreDoc = { version: 1, projects: {} };

export function createEmptySharedAssetReplaceDoc(): SharedAssetReplaceStoreDoc {
  return { version: 1, projects: {} };
}

export function createEmptyProjectReplaceDoc(): SharedAssetReplaceProjectDoc {
  return { versionsByAsset: {}, bindingsByUsage: {}, history: [] };
}

function getProjectDoc(
  doc: SharedAssetReplaceStoreDoc,
  projectId: string,
): SharedAssetReplaceProjectDoc {
  return doc.projects[projectId] ?? createEmptyProjectReplaceDoc();
}

function setProjectDoc(
  doc: SharedAssetReplaceStoreDoc,
  projectId: string,
  nextProject: SharedAssetReplaceProjectDoc,
): SharedAssetReplaceStoreDoc {
  return {
    version: 1,
    projects: {
      ...doc.projects,
      [projectId]: nextProject,
    },
  };
}

function resolveStorage(explicit?: AssetReplaceStorageLike | null): AssetReplaceStorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to memory
  }
  return null;
}

export function loadSharedAssetReplaceDoc(
  storage?: AssetReplaceStorageLike | null,
): SharedAssetReplaceStoreDoc {
  const target = resolveStorage(storage);
  if (!target) return structuredClone(memoryDoc);
  try {
    const raw = target.getItem(SHARED_ASSET_REPLACE_STORAGE_KEY);
    if (!raw) return createEmptySharedAssetReplaceDoc();
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return createEmptySharedAssetReplaceDoc();
    const obj = parsed as Record<string, unknown>;
    if (!obj.projects || typeof obj.projects !== "object" || Array.isArray(obj.projects)) {
      return createEmptySharedAssetReplaceDoc();
    }
    const projects: Record<string, SharedAssetReplaceProjectDoc> = {};
    for (const [pid, rawProj] of Object.entries(obj.projects as Record<string, unknown>)) {
      if (!rawProj || typeof rawProj !== "object") continue;
      const p = rawProj as Record<string, unknown>;
      projects[pid] = {
        versionsByAsset:
          p.versionsByAsset && typeof p.versionsByAsset === "object"
            ? (p.versionsByAsset as Record<string, AssetVersionRecord[]>)
            : {},
        bindingsByUsage:
          p.bindingsByUsage && typeof p.bindingsByUsage === "object"
            ? (p.bindingsByUsage as Record<string, AssetUsageBindingState>)
            : {},
        history: Array.isArray(p.history) ? (p.history as AssetReplaceHistoryEntry[]) : [],
      };
    }
    return { version: 1, projects };
  } catch {
    return createEmptySharedAssetReplaceDoc();
  }
}

export function saveSharedAssetReplaceDoc(
  doc: SharedAssetReplaceStoreDoc,
  storage?: AssetReplaceStorageLike | null,
): void {
  memoryDoc = structuredClone(doc);
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(SHARED_ASSET_REPLACE_STORAGE_KEY, JSON.stringify(doc));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function clearSharedAssetReplaceDoc(storage?: AssetReplaceStorageLike | null): void {
  memoryDoc = createEmptySharedAssetReplaceDoc();
  const target = resolveStorage(storage);
  if (!target?.removeItem) return;
  try {
    target.removeItem(SHARED_ASSET_REPLACE_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function makeUsageKey(
  scope: "top_level" | "compound",
  compoundId: string | null,
  trackId: string,
  clipId: string,
): string {
  return scope === "compound"
    ? `compound::${compoundId ?? ""}::${trackId}::${clipId}`
    : `top::${trackId}::${clipId}`;
}

function makeVersionId(assetId: string, num: number): string {
  return `av_${assetId}_v${num}`;
}

function formatVerLabel(num: number): string {
  return `v${num}`;
}

export function getAssetVersions(
  doc: SharedAssetReplaceStoreDoc,
  projectId: string,
  asset: Pick<
    AssetLibraryEntryDto_Serialize,
    "id" | "storedRelPath" | "originalFilename" | "title" | "createdAtIso"
  >,
): AssetVersionRecord[] {
  const existing = getProjectDoc(doc, projectId).versionsByAsset[asset.id];
  if (existing && existing.length > 0) return existing;
  return [
    {
      versionId: makeVersionId(asset.id, 1),
      assetId: asset.id,
      versionNumber: 1,
      label: "v1",
      sourcePath: asset.storedRelPath || asset.originalFilename,
      displayName: asset.originalFilename || asset.title,
      changeReason: "初期登録版",
      createdAtIso: asset.createdAtIso,
    },
  ];
}

export function ensureAssetBaselineVersion(
  doc: SharedAssetReplaceStoreDoc,
  projectId: string,
  asset: Pick<
    AssetLibraryEntryDto_Serialize,
    "id" | "storedRelPath" | "originalFilename" | "title" | "createdAtIso"
  >,
): { doc: SharedAssetReplaceStoreDoc; baseline: AssetVersionRecord } {
  const proj = getProjectDoc(doc, projectId);
  const existing = proj.versionsByAsset[asset.id];
  if (existing && existing.length > 0) {
    return { doc, baseline: existing[0] };
  }
  const baseline: AssetVersionRecord = {
    versionId: makeVersionId(asset.id, 1),
    assetId: asset.id,
    versionNumber: 1,
    label: "v1",
    sourcePath: asset.storedRelPath || asset.originalFilename,
    displayName: asset.originalFilename || asset.title,
    changeReason: "初期登録版",
    createdAtIso: asset.createdAtIso,
  };
  return {
    doc: setProjectDoc(doc, projectId, {
      ...proj,
      versionsByAsset: {
        ...proj.versionsByAsset,
        [asset.id]: [baseline],
      },
    }),
    baseline,
  };
}

/**
 * 新しい素材版を追加する。どの場面の採用版も変更しない。
 */
export function createAssetRevision(
  doc: SharedAssetReplaceStoreDoc,
  projectId: string,
  asset: Pick<
    AssetLibraryEntryDto_Serialize,
    "id" | "storedRelPath" | "originalFilename" | "title" | "createdAtIso"
  >,
  input: {
    sourcePath: string;
    displayName?: string;
    changeReason?: string;
    nowIso?: string;
  },
):
  | { ok: true; doc: SharedAssetReplaceStoreDoc; version: AssetVersionRecord }
  | { ok: false; error: string } {
  const cleanPath = input.sourcePath.trim();
  if (!cleanPath) {
    return { ok: false, error: "新しい版のファイル場所を入力してください。" };
  }
  const ensured = ensureAssetBaselineVersion(doc, projectId, asset);
  const proj = getProjectDoc(ensured.doc, projectId);
  const existing = proj.versionsByAsset[asset.id] ?? [ensured.baseline];
  const nextNum = (existing[existing.length - 1]?.versionNumber ?? 0) + 1;
  const version: AssetVersionRecord = {
    versionId: makeVersionId(asset.id, nextNum),
    assetId: asset.id,
    versionNumber: nextNum,
    label: formatVerLabel(nextNum),
    sourcePath: cleanPath,
    displayName: input.displayName?.trim() || cleanPath.split(/[\\/]/).pop() || cleanPath,
    changeReason: input.changeReason?.trim() || `${formatVerLabel(nextNum)} 差し替え版`,
    createdAtIso: input.nowIso ?? new Date().toISOString(),
  };
  const nextDoc = setProjectDoc(ensured.doc, projectId, {
    ...proj,
    versionsByAsset: {
      ...proj.versionsByAsset,
      [asset.id]: [...existing, version],
    },
  });
  return { ok: true, doc: nextDoc, version };
}

function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, "/");
}

function clipMatchesAsset(
  clip: TimelineClipDto_Serialize,
  knownPaths: ReadonlySet<string>,
): boolean {
  const p = normalizePath(clip.sourcePath);
  if (!p) return false;
  return knownPaths.has(p);
}

/**
 * タイムライン直下および複合クリップ（まとめた場面）内の使用箇所を一覧化する。
 */
export function discoverAssetUsages(
  asset: Pick<
    AssetLibraryEntryDto_Serialize,
    "id" | "storedRelPath" | "originalFilename" | "title" | "createdAtIso"
  >,
  timeline: TimelineSnapshotDto_Serialize | null,
  doc: SharedAssetReplaceStoreDoc,
  projectId: string,
): DiscoveredAssetUsage[] {
  if (!timeline) return [];
  const proj = getProjectDoc(doc, projectId);
  const versions = getAssetVersions(doc, projectId, asset);
  const versionById = new Map(versions.map((v) => [v.versionId, v]));
  const versionByPath = new Map(versions.map((v) => [normalizePath(v.sourcePath), v]));
  const knownPaths = new Set<string>();
  for (const v of versions) {
    const np = normalizePath(v.sourcePath);
    if (np) knownPaths.add(np);
  }
  const orig = normalizePath(asset.originalFilename || "");
  if (orig) knownPaths.add(orig);
  const rel = normalizePath(asset.storedRelPath || "");
  if (rel) knownPaths.add(rel);

  const usages: DiscoveredAssetUsage[] = [];
  const compoundMeta = timeline.compoundInstanceMetadata ?? {};
  const compoundDefs = timeline.compoundDefinitions ?? {};

  // Build episode label lookup for compound references
  const compoundEpisodeLabels = new Map<string, string>();
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      if (clip.compoundClipId) {
        const meta = compoundMeta[clip.id];
        if (meta?.episodeLabel && !compoundEpisodeLabels.has(clip.compoundClipId)) {
          compoundEpisodeLabels.set(clip.compoundClipId, meta.episodeLabel);
        }
      }
    }
  }

  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      if (clip.compoundClipId) continue;
      if (!clipMatchesAsset(clip, knownPaths)) continue;
      const usageKey = makeUsageKey("top_level", null, track.id, clip.id);
      const binding = proj.bindingsByUsage[usageKey];
      const matchedVer =
        (binding ? versionById.get(binding.adoptedVersionId) : undefined) ??
        versionByPath.get(normalizePath(clip.sourcePath)) ??
        versions[0];
      const meta = compoundMeta[clip.id];
      const episodeLabel = meta?.episodeLabel?.trim() || "本編";
      const sceneLabel = meta?.usageLabel?.trim() || clip.name;
      usages.push({
        usageKey,
        scope: "top_level",
        projectId,
        trackId: track.id,
        trackName: track.name,
        clipId: clip.id,
        clipName: clip.name,
        compoundId: null,
        compoundName: null,
        episodeLabel,
        sceneLabel,
        displayLabel: `${episodeLabel}・${sceneLabel}`,
        sourcePath: clip.sourcePath,
        adoptedVersionId: matchedVer.versionId,
        adoptedVersionLabel: matchedVer.label,
        pinned: Boolean(binding?.pinned),
        updatedReason: binding?.updatedReason ?? "初期登録版",
      });
    }
  }

  // Nested clips inside compound definitions (1-level)
  for (const [compoundId, def] of Object.entries(compoundDefs)) {
    const episodeLabel = compoundEpisodeLabels.get(compoundId)?.trim() || "共通場面";
    for (const track of def.tracks) {
      for (const clip of track.clips) {
        if (!clipMatchesAsset(clip, knownPaths)) continue;
        const usageKey = makeUsageKey("compound", compoundId, track.id, clip.id);
        const binding = proj.bindingsByUsage[usageKey];
        const matchedVer =
          (binding ? versionById.get(binding.adoptedVersionId) : undefined) ??
          versionByPath.get(normalizePath(clip.sourcePath)) ??
          versions[0];
        usages.push({
          usageKey,
          scope: "compound",
          projectId,
          trackId: track.id,
          trackName: track.name,
          clipId: clip.id,
          clipName: clip.name,
          compoundId,
          compoundName: def.name,
          episodeLabel,
          sceneLabel: `${def.name} › ${clip.name}`,
          displayLabel: `${episodeLabel} › ${def.name}の中（${clip.name}）`,
          sourcePath: clip.sourcePath,
          adoptedVersionId: matchedVer.versionId,
          adoptedVersionLabel: matchedVer.label,
          pinned: Boolean(binding?.pinned),
          updatedReason: binding?.updatedReason ?? "初期登録版",
        });
      }
    }
  }

  return usages;
}

export function computeOutputAssetCombination(
  usages: readonly DiscoveredAssetUsage[],
): OutputCombinationRow[] {
  return usages.map((u) => ({
    usageKey: u.usageKey,
    displayLabel: u.displayLabel,
    episodeLabel: u.episodeLabel,
    sourcePath: u.sourcePath,
    versionLabel: u.adoptedVersionLabel,
    pinned: u.pinned,
  }));
}

export function setUsagePinned(
  doc: SharedAssetReplaceStoreDoc,
  projectId: string,
  usage: Pick<DiscoveredAssetUsage, "usageKey" | "adoptedVersionId">,
  pinned: boolean,
  nowIso = new Date().toISOString(),
): SharedAssetReplaceStoreDoc {
  const proj = getProjectDoc(doc, projectId);
  const existing = proj.bindingsByUsage[usage.usageKey];
  return setProjectDoc(doc, projectId, {
    ...proj,
    bindingsByUsage: {
      ...proj.bindingsByUsage,
      [usage.usageKey]: {
        adoptedVersionId: existing?.adoptedVersionId ?? usage.adoptedVersionId,
        pinned,
        updatedAtIso: nowIso,
        updatedReason: pinned ? "承認済みのため固定" : "固定を解除",
      },
    },
  });
}

export type ApplyAssetReplaceResult =
  | {
      ok: true;
      doc: SharedAssetReplaceStoreDoc;
      patches: AssetClipSourcePatch[];
      skippedPinnedLabels: string[];
      historyEntry: AssetReplaceHistoryEntry;
    }
  | {
      ok: false;
      error: string;
      skippedPinnedLabels: string[];
    };

/**
 * 固定済み場面を確実に除外したうえで、選択した使用箇所だけを新しい版へ更新する。
 * 返す `patches` を実タイムラインクリップへ適用することで書き出し入力と一致させる。
 */
export function applyAssetVersionToSelectedUsages(
  doc: SharedAssetReplaceStoreDoc,
  projectId: string,
  asset: Pick<
    AssetLibraryEntryDto_Serialize,
    "id" | "storedRelPath" | "originalFilename" | "title" | "createdAtIso"
  >,
  usages: readonly DiscoveredAssetUsage[],
  selectedUsageKeys: readonly string[],
  targetVersionId: string,
  reason: string,
  nowIso = new Date().toISOString(),
): ApplyAssetReplaceResult {
  if (selectedUsageKeys.length === 0) {
    return { ok: false, error: "更新する場面を選んでください。", skippedPinnedLabels: [] };
  }
  const versions = getAssetVersions(doc, projectId, asset);
  const targetVersion = versions.find(
    (v) => v.versionId === targetVersionId && v.assetId === asset.id,
  );
  if (!targetVersion) {
    return {
      ok: false,
      error: "指定された版が見つからないか、別素材の版です。",
      skippedPinnedLabels: [],
    };
  }

  const usageMap = new Map(usages.map((u) => [u.usageKey, u]));
  const selectedSet = new Set(selectedUsageKeys);
  const skippedPinnedLabels: string[] = [];
  const toUpdate: DiscoveredAssetUsage[] = [];

  for (const key of selectedSet) {
    const usage = usageMap.get(key);
    if (!usage) continue;
    if (usage.pinned) {
      skippedPinnedLabels.push(usage.displayLabel);
      continue;
    }
    if (
      usage.adoptedVersionId === targetVersion.versionId &&
      normalizePath(usage.sourcePath) === normalizePath(targetVersion.sourcePath)
    ) {
      continue;
    }
    toUpdate.push(usage);
  }

  if (toUpdate.length === 0) {
    if (skippedPinnedLabels.length > 0) {
      return {
        ok: false,
        error: `選択した場面は固定済みのため更新しません（${skippedPinnedLabels.join("、")}）。`,
        skippedPinnedLabels,
      };
    }
    return {
      ok: false,
      error: "変更はありません（すでに同じ版を採用済みか、対象が見つかりません）。",
      skippedPinnedLabels: [],
    };
  }

  const proj = getProjectDoc(doc, projectId);
  const nextBindings = { ...proj.bindingsByUsage };
  const beforeVersionByUsage: Record<string, string> = {};
  const afterVersionByUsage: Record<string, string> = {};
  const beforeSourceByUsage: Record<string, string> = {};
  const afterSourceByUsage: Record<string, string> = {};
  const patches: AssetClipSourcePatch[] = [];
  const cleanReason = reason.trim() || `${targetVersion.label} へ差し替え`;

  for (const u of toUpdate) {
    beforeVersionByUsage[u.usageKey] = u.adoptedVersionId;
    afterVersionByUsage[u.usageKey] = targetVersion.versionId;
    beforeSourceByUsage[u.usageKey] = u.sourcePath;
    afterSourceByUsage[u.usageKey] = targetVersion.sourcePath;
    nextBindings[u.usageKey] = {
      adoptedVersionId: targetVersion.versionId,
      pinned: false,
      updatedAtIso: nowIso,
      updatedReason: cleanReason,
    };
    patches.push({
      usageKey: u.usageKey,
      displayLabel: u.displayLabel,
      scope: u.scope,
      compoundId: u.compoundId,
      trackId: u.trackId,
      clipId: u.clipId,
      prevSourcePath: u.sourcePath,
      nextSourcePath: targetVersion.sourcePath,
    });
  }

  const historyEntry: AssetReplaceHistoryEntry = {
    id: `arh_${Date.now()}_${proj.history.length + 1}`,
    projectId,
    assetId: asset.id,
    assetTitle: asset.title,
    targetVersionId: targetVersion.versionId,
    targetVersionLabel: targetVersion.label,
    reason: cleanReason,
    createdAtIso: nowIso,
    affectedUsageKeys: toUpdate.map((u) => u.usageKey),
    affectedUsageLabels: toUpdate.map((u) => u.displayLabel),
    beforeVersionByUsage,
    afterVersionByUsage,
    beforeSourceByUsage,
    afterSourceByUsage,
    reverted: false,
    revertedAtIso: null,
  };

  return {
    ok: true,
    doc: setProjectDoc(doc, projectId, {
      ...proj,
      bindingsByUsage: nextBindings,
      history: [historyEntry, ...proj.history],
    }),
    patches,
    skippedPinnedLabels,
    historyEntry,
  };
}

export type RevertAssetReplaceResult =
  | {
      ok: true;
      doc: SharedAssetReplaceStoreDoc;
      patches: AssetClipSourcePatch[];
      revertedEntry: AssetReplaceHistoryEntry;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * 更新履歴を直近順（LIFO）に 1 件戻し、実クリップの素材参照を復元するためのパッチを返す。
 */
export function revertAssetReplaceHistoryEntry(
  doc: SharedAssetReplaceStoreDoc,
  projectId: string,
  historyEntryId: string,
  usages: readonly DiscoveredAssetUsage[],
  nowIso = new Date().toISOString(),
): RevertAssetReplaceResult {
  const proj = getProjectDoc(doc, projectId);
  const idx = proj.history.findIndex((h) => h.id === historyEntryId);
  if (idx < 0) {
    return { ok: false, error: "戻す対象の更新履歴が見つかりません。" };
  }
  const entry = proj.history[idx];
  if (entry.reverted) {
    return { ok: false, error: "この更新はすでに元に戻されています。" };
  }
  const latestActive = proj.history.find((h) => !h.reverted);
  if (!latestActive || latestActive.id !== entry.id) {
    return { ok: false, error: "矛盾を防ぐため、直近の更新から順に戻してください。" };
  }

  const usageMap = new Map(usages.map((u) => [u.usageKey, u]));
  const nextBindings = { ...proj.bindingsByUsage };
  const patches: AssetClipSourcePatch[] = [];

  for (const key of entry.affectedUsageKeys) {
    const prevVerId = entry.beforeVersionByUsage[key];
    const prevSrc = entry.beforeSourceByUsage[key];
    const current = usageMap.get(key);
    if (prevVerId) {
      nextBindings[key] = {
        adoptedVersionId: prevVerId,
        pinned: current?.pinned ?? nextBindings[key]?.pinned ?? false,
        updatedAtIso: nowIso,
        updatedReason: "更新を元に戻しました",
      };
    }
    if (current && prevSrc) {
      patches.push({
        usageKey: key,
        displayLabel: current.displayLabel,
        scope: current.scope,
        compoundId: current.compoundId,
        trackId: current.trackId,
        clipId: current.clipId,
        prevSourcePath: current.sourcePath,
        nextSourcePath: prevSrc,
      });
    }
  }

  const nextHistory = proj.history.map((h) =>
    h.id === entry.id ? { ...h, reverted: true, revertedAtIso: nowIso } : h,
  );

  return {
    ok: true,
    doc: setProjectDoc(doc, projectId, {
      ...proj,
      bindingsByUsage: nextBindings,
      history: nextHistory,
    }),
    patches,
    revertedEntry: { ...entry, reverted: true, revertedAtIso: nowIso },
  };
}

/**
 * 固定された場面が採用している版は削除できない（誤削除保護）。
 */
export function canDeleteAssetVersion(
  usages: readonly DiscoveredAssetUsage[],
  versionId: string,
): { ok: true } | { ok: false; error: string; referencingLabels: string[] } {
  const pinnedRefs = usages.filter((u) => u.pinned && u.adoptedVersionId === versionId);
  if (pinnedRefs.length > 0) {
    const labels = pinnedRefs.map((u) => u.displayLabel);
    return {
      ok: false,
      error: `固定済みの場面（${labels.join("、")}）が採用しているため削除できません。`,
      referencingLabels: labels,
    };
  }
  return { ok: true };
}

/**
 * 実タイムラインスナップショットの指定クリップの素材参照（sourcePath）を書き換える純粋関数。
 * トップレベルおよび複合クリップ内の両方を対象とし、書き出し入力そのものを更新する。
 */
export function applyClipSourcePatchesToTimeline(
  timeline: TimelineSnapshotDto_Serialize,
  patches: readonly AssetClipSourcePatch[],
): TimelineSnapshotDto_Serialize {
  if (patches.length === 0) return timeline;
  const topPatches = new Map<string, string>();
  const compoundPatches = new Map<string, string>();
  for (const p of patches) {
    if (p.scope === "compound" && p.compoundId) {
      compoundPatches.set(`${p.compoundId}::${p.trackId}::${p.clipId}`, p.nextSourcePath);
    } else {
      topPatches.set(`${p.trackId}::${p.clipId}`, p.nextSourcePath);
    }
  }

  const tracks = timeline.tracks.map((track) => ({
    ...track,
    clips: track.clips.map((clip) => {
      const next = topPatches.get(`${track.id}::${clip.id}`);
      return next !== undefined ? { ...clip, sourcePath: next } : clip;
    }),
  }));

  const compoundDefinitions = timeline.compoundDefinitions
    ? Object.fromEntries(
        Object.entries(timeline.compoundDefinitions).map(([cid, def]) => [
          cid,
          {
            ...def,
            tracks: def.tracks.map((track) => ({
              ...track,
              clips: track.clips.map((clip) => {
                const next = compoundPatches.get(`${cid}::${track.id}::${clip.id}`);
                return next !== undefined ? { ...clip, sourcePath: next } : clip;
              }),
            })),
          },
        ]),
      )
    : undefined;

  return {
    ...timeline,
    tracks,
    ...(compoundDefinitions ? { compoundDefinitions } : {}),
  };
}

/**
 * この素材を見本として参照している設定資料・採用済み場面・承認固定状態を返す。
 */
export function findLinkedBibleImpactForAsset(
  assetId: string,
  bibleEntries: readonly WorldBibleEntry[],
  bibleVersionDoc: BibleVersionDocument,
): BibleSampleImpactItem[] {
  const impacts: BibleSampleImpactItem[] = [];
  for (const entry of bibleEntries) {
    const matchedSample = entry.linkedSamples.find((s) => s.assetId === assetId);
    if (!matchedSample) continue;
    const revisions: BibleEntryRevision[] = getEntryRevisions(bibleVersionDoc, entry.entryId);
    const latestRev = revisions[revisions.length - 1];
    const adoptions: EpisodeAdoptionRecord[] = getAdoptionsForEntry(bibleVersionDoc, entry.entryId);
    impacts.push({
      entryId: entry.entryId,
      entryTitle: entry.title,
      currentVersionLabel: latestRev?.label ?? "v1",
      sampleRoleLabel: matchedSample.roleLabel || "見本",
      adoptions: adoptions.map((a) => ({
        recordId: a.recordId,
        scopeTitle: a.scopeTitle,
        adoptedVersionLabel: `v${a.adoptedVersionNumber}`,
        approved: a.approved,
        pinned: a.pinned,
        statusLabel: a.statusLabel || (a.approved ? "承認済み" : "作業中"),
      })),
    });
  }
  return impacts;
}

/**
 * 見本の差し替えを設定資料の新しい版（v2...）として追加するだけにとどめ、
 * 承認済み設定・公開版・既存採用記録は 1 件も変更しない。
 */
export function replaceSampleViaNewBibleRevision(
  bibleVersionDoc: BibleVersionDocument,
  entry: WorldBibleEntry,
  oldAssetId: string,
  nextAsset: Pick<AssetLibraryEntryDto_Serialize, "id" | "title" | "kind">,
  changeReason: string,
  nowIso = new Date().toISOString(),
): { document: BibleVersionDocument; revision: BibleEntryRevision } {
  const nextSamples = entry.linkedSamples.map((s) =>
    s.assetId === oldAssetId
      ? {
          ...s,
          assetId: nextAsset.id,
          capturedTitle: nextAsset.title,
          capturedKind: nextAsset.kind,
          note: changeReason.trim() || "見本差し替え",
          linkedAtIso: nowIso,
        }
      : s,
  );
  return createEntryRevision(bibleVersionDoc, entry, {
    changeReason: changeReason.trim() || `見本を「${nextAsset.title}」へ差し替え`,
    snapshotPatch: { linkedSamples: nextSamples },
    nowIso,
  });
}
