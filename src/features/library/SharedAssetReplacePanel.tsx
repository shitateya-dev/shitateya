import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Unlock,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  AssetLibraryEntryDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import type { BibleVersionDocument } from "../bible/bibleVersionEngine";
import { bibleVersionActions } from "../bible/bibleVersionStore";
import type { WorldBibleEntry } from "../bible/worldBibleEngine";
import {
  type AssetClipSourcePatch,
  applyAssetVersionToSelectedUsages,
  applyClipSourcePatchesToTimeline,
  computeOutputAssetCombination,
  createAssetRevision,
  discoverAssetUsages,
  findLinkedBibleImpactForAsset,
  getAssetVersions,
  loadSharedAssetReplaceDoc,
  replaceSampleViaNewBibleRevision,
  revertAssetReplaceHistoryEntry,
  type SharedAssetReplaceStoreDoc,
  saveSharedAssetReplaceDoc,
  setUsagePinned,
} from "./sharedAssetReplaceEngine";

export interface SharedAssetReplacePanelProps {
  asset: AssetLibraryEntryDto_Serialize;
  allAssets: readonly AssetLibraryEntryDto_Serialize[];
  studio: StudioStateController;
  bibleEntries: readonly WorldBibleEntry[];
  bibleVersionDoc: BibleVersionDocument;
  onTimelineUpdated?: (nextTimeline: TimelineSnapshotDto_Serialize) => void;
}

async function syncPatchesToStudioTimeline(
  studio: StudioStateController,
  projectId: string,
  patches: readonly AssetClipSourcePatch[],
  onTimelineUpdated?: (nextTimeline: TimelineSnapshotDto_Serialize) => void,
): Promise<TimelineSnapshotDto_Serialize | null> {
  const currentTimeline = studio.timeline;
  if (!currentTimeline || patches.length === 0) return currentTimeline;

  // Compute updated snapshot for immediate output/preview consistency
  const nextSnapshot = applyClipSourcePatchesToTimeline(currentTimeline, patches);

  // Update compound nested clips through existing API when available
  for (const patch of patches) {
    if (patch.scope === "compound" && patch.compoundId && studio.updateCompoundNestedClip) {
      await studio.updateCompoundNestedClip(patch.compoundId, patch.trackId, patch.clipId, {
        sourcePath: patch.nextSourcePath,
      });
    }
  }

  // In browser mode, persist top-level & nested sourcePath changes directly via existing client helper if exposed
  const maybeClient = (
    studio as unknown as {
      client?: {
        replaceBrowserTimeline?: (
          projectId: string,
          nextTimeline: TimelineSnapshotDto_Serialize,
          summary?: string,
        ) => TimelineSnapshotDto_Serialize | null;
      };
    }
  ).client;
  if (maybeClient?.replaceBrowserTimeline) {
    maybeClient.replaceBrowserTimeline(projectId, nextSnapshot, "共通素材の版差し替え");
  }

  onTimelineUpdated?.(nextSnapshot);
  return nextSnapshot;
}

export function SharedAssetReplacePanel({
  asset,
  allAssets,
  studio,
  bibleEntries,
  bibleVersionDoc,
  onTimelineUpdated,
}: SharedAssetReplacePanelProps) {
  const projectId = studio.project?.id ?? "browser_project";
  const [doc, setDoc] = useState<SharedAssetReplaceStoreDoc>(() => loadSharedAssetReplaceDoc());
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [newVersionPath, setNewVersionPath] = useState("");
  const [newVersionReason, setNewVersionReason] = useState("");
  const [targetVersionId, setTargetVersionId] = useState("");
  const [replaceReason, setReplaceReason] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sampleTargetAssetId, setSampleTargetAssetId] = useState("");
  const [sampleReason, setSampleReason] = useState("");
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(
    null,
  );

  // Keep synced with localStorage on mount (parent passes key={`${projectId}:${asset.id}`})
  useEffect(() => {
    setDoc(loadSharedAssetReplaceDoc());
  }, []);

  const versions = useMemo(() => getAssetVersions(doc, projectId, asset), [doc, projectId, asset]);
  const usages = useMemo(
    () => discoverAssetUsages(asset, studio.timeline, doc, projectId),
    [asset, studio.timeline, doc, projectId],
  );
  const combination = useMemo(() => computeOutputAssetCombination(usages), [usages]);
  const projectHistory = useMemo(
    () => (doc.projects[projectId]?.history ?? []).filter((h) => h.assetId === asset.id),
    [doc, projectId, asset.id],
  );
  const latestActiveHistoryId = useMemo(
    () => (doc.projects[projectId]?.history ?? []).find((h) => !h.reverted)?.id ?? null,
    [doc, projectId],
  );
  const bibleImpacts = useMemo(
    () => findLinkedBibleImpactForAsset(asset.id, bibleEntries, bibleVersionDoc),
    [asset.id, bibleEntries, bibleVersionDoc],
  );
  const replacementSampleCandidates = useMemo(
    () => allAssets.filter((a) => a.id !== asset.id && a.kind === asset.kind),
    [allAssets, asset.id, asset.kind],
  );

  useEffect(() => {
    const latest = versions[versions.length - 1];
    if (latest && !versions.some((v) => v.versionId === targetVersionId)) {
      setTargetVersionId(latest.versionId);
    }
  }, [versions, targetVersionId]);

  const commitDoc = (next: SharedAssetReplaceStoreDoc) => {
    setDoc(next);
    saveSharedAssetReplaceDoc(next);
  };

  const handleToggleSelect = (usageKey: string, pinned: boolean) => {
    if (pinned) return;
    setSelectedKeys((prev) =>
      prev.includes(usageKey) ? prev.filter((k) => k !== usageKey) : [...prev, usageKey],
    );
  };

  const handleTogglePin = (usageKey: string, currentPinned: boolean) => {
    const usage = usages.find((u) => u.usageKey === usageKey);
    if (!usage) return;
    const nextPinned = !currentPinned;
    const nextDoc = setUsagePinned(doc, projectId, usage, nextPinned);
    commitDoc(nextDoc);
    if (nextPinned) {
      setSelectedKeys((prev) => prev.filter((k) => k !== usageKey));
      setFeedback({ tone: "ok", text: `「${usage.displayLabel}」を固定しました。` });
    } else {
      setFeedback({ tone: "ok", text: `「${usage.displayLabel}」の固定を解除しました。` });
    }
  };

  const handleCreateVersion = () => {
    const result = createAssetRevision(doc, projectId, asset, {
      sourcePath: newVersionPath,
      changeReason: newVersionReason,
    });
    if (!result.ok) {
      setFeedback({ tone: "error", text: result.error });
      return;
    }
    commitDoc(result.doc);
    setTargetVersionId(result.version.versionId);
    setNewVersionPath("");
    setNewVersionReason("");
    setFeedback({
      tone: "ok",
      text: `新しい版 ${result.version.label} を登録しました（各場面の採用は変わりません）。`,
    });
  };

  const selectedUpdatable = usages.filter((u) => selectedKeys.includes(u.usageKey) && !u.pinned);
  const pinnedExcluded = usages.filter((u) => u.pinned);
  const targetVersion = versions.find((v) => v.versionId === targetVersionId) ?? versions[0];

  const handleExecuteReplace = async () => {
    const res = applyAssetVersionToSelectedUsages(
      doc,
      projectId,
      asset,
      usages,
      selectedKeys,
      targetVersionId,
      replaceReason,
    );
    if (!res.ok) {
      setFeedback({ tone: "warn", text: res.error });
      setConfirmOpen(false);
      return;
    }
    commitDoc(res.doc);
    await syncPatchesToStudioTimeline(studio, projectId, res.patches, onTimelineUpdated);
    setSelectedKeys([]);
    setReplaceReason("");
    setConfirmOpen(false);
    const skipNote =
      res.skippedPinnedLabels.length > 0
        ? `（固定済み ${res.skippedPinnedLabels.length} か所は除外）`
        : "";
    setFeedback({
      tone: "ok",
      text: `${res.patches.length} か所を ${res.historyEntry.targetVersionLabel} へ更新しました${skipNote}。`,
    });
  };

  const handleRevertHistory = async (historyId: string) => {
    const res = revertAssetReplaceHistoryEntry(doc, projectId, historyId, usages);
    if (!res.ok) {
      setFeedback({ tone: "warn", text: res.error });
      return;
    }
    commitDoc(res.doc);
    await syncPatchesToStudioTimeline(studio, projectId, res.patches, onTimelineUpdated);
    setFeedback({
      tone: "ok",
      text: `${res.revertedEntry.targetVersionLabel} への更新を元に戻しました。`,
    });
  };

  const handleReplaceSampleAsNewRevision = (entryId: string) => {
    const entry = bibleEntries.find((e) => e.entryId === entryId);
    const nextAsset = replacementSampleCandidates.find((a) => a.id === sampleTargetAssetId);
    if (!entry || !nextAsset) {
      setFeedback({ tone: "warn", text: "差し替え先の見本素材を選んでください。" });
      return;
    }
    const created = replaceSampleViaNewBibleRevision(
      bibleVersionDoc,
      entry,
      asset.id,
      nextAsset,
      sampleReason,
    );
    bibleVersionActions.createRevision(entry, {
      changeReason: created.revision.changeReason,
      snapshotPatch: { linkedSamples: created.revision.snapshot.linkedSamples },
    });
    setSampleReason("");
    setFeedback({
      tone: "ok",
      text: `「${entry.title}」に新版 ${created.revision.label} を追加しました（承認済みの設定・公開版は変更されていません）。`,
    });
  };

  return (
    <div
      data-testid="shared-asset-replace-panel"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3.5 text-[11px] text-[var(--text-primary)]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
        <div className="min-w-0">
          <div className="text-[10px] font-medium text-[var(--text-muted)]">
            共通素材の差し替え確認
          </div>
          <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
            {asset.title}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-testid="asset-replace-usage-count"
            className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--text-primary)]"
          >
            使用箇所 {usages.length} か所
          </span>
          <span
            data-testid="asset-replace-version-count"
            className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            登録版 {versions.length} 件
          </span>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          data-testid="asset-replace-feedback"
          className={`flex items-start gap-1.5 rounded-[4px] border px-2.5 py-1.5 text-[10.5px] leading-snug ${
            feedback.tone === "error"
              ? "border-[var(--status-danger)] bg-[var(--bg-surface)] text-[var(--status-danger)]"
              : feedback.tone === "warn"
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          {feedback.tone === "ok" ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 1. Usage Locations */}
      <section className="space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="m-0 text-[11px] font-semibold text-[var(--text-primary)]">
            この素材の使用箇所（場面の中を含む）
          </h4>
          {usages.length > 0 && (
            <span className="text-[10px] text-[var(--text-muted)]">
              固定した場面は一括更新から自動除外されます
            </span>
          )}
        </div>

        {usages.length === 0 ? (
          <div
            data-testid="asset-replace-empty-usages"
            className="rounded-[3px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-3 text-center text-[10.5px] text-[var(--text-muted)]"
          >
            この素材を使っている場面はありません
          </div>
        ) : (
          <ul data-testid="asset-replace-usage-list" className="m-0 list-none space-y-1 p-0">
            {usages.map((u) => {
              const checked = selectedKeys.includes(u.usageKey) && !u.pinned;
              return (
                <li
                  key={u.usageKey}
                  data-testid="asset-replace-usage-row"
                  data-usage-pinned={u.pinned ? "true" : "false"}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-[3px] border px-2 py-1.5 ${
                    u.pinned
                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)]/50"
                      : checked
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                  }`}
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      data-testid="asset-replace-usage-checkbox"
                      disabled={u.pinned}
                      checked={checked}
                      onChange={() => handleToggleSelect(u.usageKey, u.pinned)}
                      className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-focus)] disabled:opacity-45"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                          {u.displayLabel}
                        </span>
                        <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--text-primary)]">
                          {u.adoptedVersionLabel}
                        </span>
                        {u.pinned && (
                          <span
                            data-testid="asset-replace-pinned-badge"
                            className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                          >
                            <Lock className="h-2.5 w-2.5" />
                            <span>固定</span>
                          </span>
                        )}
                      </div>
                      <div className="truncate text-[10px] text-[var(--text-muted)]">
                        {u.scope === "compound" ? "まとめた場面の中" : "タイムライン直下"}・
                        {u.updatedReason}
                      </div>
                    </div>
                  </label>
                  <button
                    type="button"
                    data-testid="asset-replace-pin-toggle"
                    aria-pressed={u.pinned}
                    onClick={() => handleTogglePin(u.usageKey, u.pinned)}
                    className={`inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                      u.pinned
                        ? "border-[var(--tone-amber-border)] bg-[var(--bg-surface)] text-[var(--tone-amber-fg)] hover:bg-[var(--bg-hover)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {u.pinned ? <Unlock className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
                    <span>{u.pinned ? "固定解除" : "固定"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 2. Register New Version & Selective Replace */}
      <section className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
        {/* New Version Form */}
        <div className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
          <h4 className="m-0 text-[11px] font-semibold text-[var(--text-primary)]">
            新しい版を登録（各場面は自動で変わらない）
          </h4>
          <input
            type="text"
            aria-label="新しい版のファイル場所"
            data-testid="asset-replace-new-path-input"
            value={newVersionPath}
            onChange={(e) => setNewVersionPath(e.target.value)}
            placeholder="例: assets/shared_logo_v2.png"
            className="h-[26px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
          />
          <input
            type="text"
            aria-label="変更理由"
            data-testid="asset-replace-new-reason-input"
            value={newVersionReason}
            onChange={(e) => setNewVersionReason(e.target.value)}
            placeholder="変更理由（例: 第2話から新ロゴへ刷新）"
            className="h-[26px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
          />
          <button
            type="button"
            data-testid="asset-replace-add-version-btn"
            onClick={handleCreateVersion}
            className="inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[10.5px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>新版として登録</span>
          </button>
        </div>

        {/* Apply Selected */}
        <div className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
          <h4 className="m-0 text-[11px] font-semibold text-[var(--text-primary)]">
            選んだ場面だけ新しい版へ更新
          </h4>
          <select
            aria-label="更新先の版"
            data-testid="asset-replace-target-version-select"
            value={targetVersionId}
            onChange={(e) => setTargetVersionId(e.target.value)}
            className="h-[26px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
          >
            {versions.map((v) => (
              <option key={v.versionId} value={v.versionId}>
                {v.label} — {v.displayName}（{v.changeReason}）
              </option>
            ))}
          </select>
          <input
            type="text"
            aria-label="更新理由"
            data-testid="asset-replace-reason-input"
            value={replaceReason}
            onChange={(e) => setReplaceReason(e.target.value)}
            placeholder="更新理由（例: ロゴ刷新のため第2話と予告を更新）"
            className="h-[26px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
          />
          <button
            type="button"
            data-testid="asset-replace-open-confirm-btn"
            disabled={selectedUpdatable.length === 0 || !targetVersion}
            onClick={() => setConfirmOpen(true)}
            className="inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-3 text-[10.5px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--border-default)] disabled:bg-[var(--bg-active)] disabled:text-[var(--text-secondary)] disabled:hover:brightness-100"
          >
            <RefreshCw className="h-3 w-3" />
            <span>
              選んだ {selectedUpdatable.length} か所を {targetVersion?.label ?? ""} へ更新
            </span>
          </button>
        </div>
      </section>

      {/* Inline Confirmation Dialog */}
      {confirmOpen && (
        <div
          role="dialog"
          aria-label="差し替え対象の確認"
          data-testid="asset-replace-confirm-panel"
          className="space-y-2 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-3"
        >
          <div className="text-[11px] font-semibold text-[var(--text-primary)]">
            次の内容で差し替えを実行しますか？
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="mb-1 text-[10px] font-semibold text-[var(--text-secondary)]">
                更新する場面（{selectedUpdatable.length} か所）
              </div>
              <ul className="m-0 list-disc space-y-0.5 pl-4 text-[10px] text-[var(--text-primary)]">
                {selectedUpdatable.map((u) => (
                  <li key={u.usageKey}>
                    {u.displayLabel}（{u.adoptedVersionLabel} → {targetVersion?.label}）
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)]/50 p-2">
              <div className="mb-1 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                更新しない固定場面（{pinnedExcluded.length} か所）
              </div>
              {pinnedExcluded.length === 0 ? (
                <div className="text-[10px] text-[var(--text-muted)]">固定場面はありません</div>
              ) : (
                <ul className="m-0 list-disc space-y-0.5 pl-4 text-[10px] text-[var(--text-primary)]">
                  {pinnedExcluded.map((u) => (
                    <li key={u.usageKey}>
                      {u.displayLabel}（{u.adoptedVersionLabel} のまま保護）
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="asset-replace-confirm-exec-btn"
              onClick={() => void handleExecuteReplace()}
              className="rounded-[3px] bg-[var(--accent-focus)] px-3 py-1 text-[10.5px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110"
            >
              差し替えを実行
            </button>
          </div>
        </div>
      )}

      {/* 3. Output Combination & History Rollback */}
      <section className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
        <div
          data-testid="asset-replace-output-combination"
          className="space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
        >
          <h4 className="m-0 text-[11px] font-semibold text-[var(--text-primary)]">
            出力される素材の組み合わせ
          </h4>
          {combination.length === 0 ? (
            <div className="text-[10px] text-[var(--text-muted)]">使用箇所がありません</div>
          ) : (
            <ul className="m-0 list-none space-y-1 p-0 text-[10px]">
              {combination.map((row) => (
                <li
                  key={row.usageKey}
                  className="flex flex-wrap items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1"
                >
                  <span className="truncate text-[var(--text-primary)]">{row.displayLabel}</span>
                  <span className="inline-flex shrink-0 items-center gap-1 font-semibold tabular-nums text-[var(--text-primary)]">
                    <ArrowRight className="h-2.5 w-2.5 text-[var(--text-muted)]" />
                    <span>{row.versionLabel}</span>
                    {row.pinned && <Lock className="h-2.5 w-2.5 text-[var(--tone-amber-fg)]" />}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div
          data-testid="asset-replace-history"
          className="space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
        >
          <h4 className="m-0 text-[11px] font-semibold text-[var(--text-primary)]">
            更新履歴・巻き戻し
          </h4>
          {projectHistory.length === 0 ? (
            <div className="text-[10px] text-[var(--text-muted)]">まだ差し替え履歴はありません</div>
          ) : (
            <ul className="m-0 list-none space-y-1 p-0 text-[10px]">
              {projectHistory.map((h) => {
                const isLatestActive = h.id === latestActiveHistoryId;
                return (
                  <li
                    key={h.id}
                    data-testid="asset-replace-history-row"
                    className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-[var(--text-primary)]">
                        {h.targetVersionLabel} へ更新（{h.affectedUsageLabels.length} か所）
                        {h.reverted && (
                          <span className="ml-1 text-[10px] text-[var(--text-muted)]">
                            （戻し済み）
                          </span>
                        )}
                      </div>
                      <div className="truncate text-[10px] text-[var(--text-muted)]">
                        {h.reason}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="asset-replace-revert-btn"
                      disabled={h.reverted || !isLatestActive}
                      onClick={() => void handleRevertHistory(h.id)}
                      className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bg-active)] disabled:text-[var(--text-secondary)] disabled:opacity-100"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                      <span>元に戻す</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* 4. Bible Sample Impact */}
      <section
        data-testid="asset-replace-bible-impact"
        className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <BookOpen className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <h4 className="m-0 text-[11px] font-semibold text-[var(--text-primary)]">
            見本として使っている設定・採用済みの場面
          </h4>
        </div>

        {bibleImpacts.length === 0 ? (
          <div className="text-[10px] text-[var(--text-muted)]">
            この素材を見本として参照している設定資料はありません。
          </div>
        ) : (
          <div className="space-y-2">
            {bibleImpacts.map((imp) => (
              <div
                key={imp.entryId}
                className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text-primary)]">
                    {imp.entryTitle}（{imp.currentVersionLabel}・{imp.sampleRoleLabel}）
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    見本を更新しても承認済みの設定や公開版は変わりません
                  </span>
                </div>
                {imp.adoptions.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {imp.adoptions.map((a) => (
                      <span
                        key={a.recordId}
                        className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                          a.approved || a.pinned
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                        }`}
                      >
                        {(a.approved || a.pinned) && <Lock className="h-2.5 w-2.5" />}
                        <span>
                          {a.scopeTitle}（{a.adoptedVersionLabel}・{a.statusLabel}）
                        </span>
                      </span>
                    ))}
                  </div>
                )}

                {replacementSampleCandidates.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <select
                      aria-label="新しい見本素材"
                      value={sampleTargetAssetId}
                      onChange={(e) => setSampleTargetAssetId(e.target.value)}
                      className="h-[24px] min-w-[160px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)]"
                    >
                      <option value="">新しい見本素材を選択...</option>
                      {replacementSampleCandidates.map((cand) => (
                        <option key={cand.id} value={cand.id}>
                          {cand.title}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      aria-label="見本差し替え理由"
                      value={sampleReason}
                      onChange={(e) => setSampleReason(e.target.value)}
                      placeholder="改訂理由"
                      className="h-[24px] w-[140px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      data-testid="asset-replace-sample-new-rev-btn"
                      onClick={() => handleReplaceSampleAsNewRevision(imp.entryId)}
                      className="h-[24px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      新版として見本差替
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
