import { AlertTriangle, BookOpen, Library, Plus, Redo2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo } from "react";
import type { AssetLibraryEntryDto_Serialize } from "../../generated/bindings";
import { buildAssetThumbnailDataUri } from "../library/assetLibraryClient";
import { assetLibraryActions, useAssetLibraryState } from "../library/assetLibraryStore";
import { WorldBibleEditor } from "./WorldBibleEditor";
import { WorldBibleSidebar } from "./WorldBibleSidebar";
import {
  countMissingSamplesForEntry,
  countWorldBibleEntriesByKind,
  detectDuplicateBibleEntryTitles,
  filterWorldBibleEntries,
  isEntryVisibleInContext,
  WORLD_BIBLE_KIND_META,
  type WorldBibleContext,
  type WorldBibleEntryKind,
} from "./worldBibleEngine";
import { useWorldBibleState, worldBibleActions } from "./worldBibleStore";

export interface WorldBibleWorkspaceProps {
  context: WorldBibleContext;
  onOpenAssetLibrary?: (assetId?: string | null) => void;
  className?: string;
}

export function WorldBibleWorkspace({
  context,
  onOpenAssetLibrary,
  className = "",
}: WorldBibleWorkspaceProps) {
  const bibleState = useWorldBibleState();
  const libraryState = useAssetLibraryState();

  const { projectId, projectTitle, seriesId, seriesTitle, sharedScopeId } = context;

  useEffect(() => {
    worldBibleActions.syncContext({
      projectId,
      projectTitle,
      seriesId,
      seriesTitle,
      sharedScopeId,
    });
  }, [projectId, projectTitle, seriesId, seriesTitle, sharedScopeId]);

  useEffect(() => {
    if (!libraryState.initialized && !libraryState.loading) {
      void assetLibraryActions.loadEntries();
    }
  }, [libraryState.initialized, libraryState.loading]);

  const effectiveContext = bibleState.initialized ? bibleState.context : context;

  const allVisibleEntries = useMemo(
    () => bibleState.entries.filter((entry) => isEntryVisibleInContext(entry, effectiveContext)),
    [bibleState.entries, effectiveContext],
  );

  const kindCounts = useMemo(
    () => countWorldBibleEntriesByKind(allVisibleEntries),
    [allVisibleEntries],
  );

  const duplicateTitleKeys = useMemo(
    () => detectDuplicateBibleEntryTitles(allVisibleEntries),
    [allVisibleEntries],
  );

  const missingEntryCount = useMemo(
    () =>
      allVisibleEntries.filter(
        (entry) => countMissingSamplesForEntry(entry, libraryState.entries) > 0,
      ).length,
    [allVisibleEntries, libraryState.entries],
  );

  const totalLinkedSamples = useMemo(
    () => allVisibleEntries.reduce((acc, entry) => acc + entry.linkedSamples.length, 0),
    [allVisibleEntries],
  );

  const filteredEntries = useMemo(
    () =>
      filterWorldBibleEntries(bibleState.entries, {
        context: effectiveContext,
        scopeFilter: bibleState.scopeFilter,
        kindFilter: bibleState.kindFilter,
        searchText: bibleState.searchText,
        onlyWithMissingSamples: bibleState.onlyWithMissingSamples,
        libraryEntries: libraryState.entries,
      }),
    [
      bibleState.entries,
      bibleState.kindFilter,
      bibleState.onlyWithMissingSamples,
      bibleState.scopeFilter,
      bibleState.searchText,
      effectiveContext,
      libraryState.entries,
    ],
  );

  const selectedEntry = useMemo(() => {
    if (bibleState.selectedEntryId) {
      const exact = allVisibleEntries.find((e) => e.entryId === bibleState.selectedEntryId);
      if (exact) return exact;
    }
    return filteredEntries[0] ?? allVisibleEntries[0] ?? null;
  }, [allVisibleEntries, bibleState.selectedEntryId, filteredEntries]);

  const sameTitleEntries = useMemo(() => {
    if (!selectedEntry) return [];
    const key = selectedEntry.title.trim().toLowerCase();
    if (!key) return [];
    return allVisibleEntries.filter((e) => e.title.trim().toLowerCase() === key);
  }, [allVisibleEntries, selectedEntry]);

  const resolveAssetThumbUrl = useCallback((asset: AssetLibraryEntryDto_Serialize): string => {
    if (asset.thumbnailUri) return asset.thumbnailUri;
    try {
      const url = assetLibraryActions.getClient().resolveThumbnailUrl(asset);
      if (url) return url;
    } catch {
      // Fall back to deterministic studio SVG
    }
    return buildAssetThumbnailDataUri(asset);
  }, []);

  const handleCreateEntry = useCallback((kind: WorldBibleEntryKind) => {
    const meta = WORLD_BIBLE_KIND_META[kind];
    worldBibleActions.addEntry({
      kind,
      title: `新しい${meta.shortLabelJa}`,
      summary: "",
      rules: [],
      details: "",
    });
  }, []);

  const handleOpenLibraryAsset = useCallback(
    (assetId: string) => {
      assetLibraryActions.selectEntry(assetId);
      onOpenAssetLibrary?.(assetId);
    },
    [onOpenAssetLibrary],
  );

  return (
    <div
      data-testid="world-bible-studio-workspace"
      className={`flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] ${className}`}
    >
      {/* Top Action Bar */}
      <div className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex shrink-0 items-center gap-1.5 font-semibold text-[var(--text-primary)]">
            <BookOpen
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
              strokeWidth={1.7}
            />
            <span>設定資料</span>
          </div>
          <span className="h-3.5 w-[1px] shrink-0 bg-[var(--border-default)]" />
          <span
            data-testid="world-bible-summary-badge"
            className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] tabular-nums text-[var(--text-primary)]"
          >
            設定 {allVisibleEntries.length} 件 · 見本リンク {totalLinkedSamples} 件
          </span>
          {missingEntryCount > 0 && (
            <span
              data-testid="world-bible-header-missing-badge"
              className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--badge-warn-fg)]"
            >
              <AlertTriangle className="h-3 w-3" />
              <span>見本未検出 {missingEntryCount} 件</span>
            </span>
          )}
          <span
            data-testid="world-bible-status-message"
            className="hidden min-w-0 truncate text-[10px] text-[var(--text-secondary)] lg:inline"
          >
            {bibleState.statusMessage}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              data-testid="world-bible-undo-btn"
              disabled={bibleState.past.length === 0}
              onClick={() => worldBibleActions.undo()}
              title="設定資料の変更を元に戻す"
              aria-label="設定資料を元に戻す"
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="world-bible-redo-btn"
              disabled={bibleState.future.length === 0}
              onClick={() => worldBibleActions.redo()}
              title="設定資料の変更をやり直す"
              aria-label="設定資料をやり直す"
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            data-testid="world-bible-toolbar-add-btn"
            onClick={() =>
              handleCreateEntry(
                bibleState.kindFilter !== "all" ? bibleState.kindFilter : "character",
              )
            }
            className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>設定を追加</span>
          </button>

          {onOpenAssetLibrary && (
            <button
              type="button"
              data-testid="world-bible-open-library-btn"
              onClick={() => onOpenAssetLibrary(null)}
              className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Library className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>共有ライブラリーを開く</span>
            </button>
          )}
        </div>
      </div>

      {/* Main 2-Pane Split: Left Filter/Browser + Right Editor & Sample Links */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <WorldBibleSidebar
          context={effectiveContext}
          allVisibleEntries={allVisibleEntries}
          filteredEntries={filteredEntries}
          selectedEntryId={selectedEntry?.entryId ?? null}
          duplicateTitleKeys={duplicateTitleKeys}
          kindCounts={kindCounts}
          missingEntryCount={missingEntryCount}
          scopeFilter={bibleState.scopeFilter}
          kindFilter={bibleState.kindFilter}
          searchText={bibleState.searchText}
          onlyWithMissingSamples={bibleState.onlyWithMissingSamples}
          libraryEntries={libraryState.entries}
          onSelectEntry={(id) => worldBibleActions.selectEntry(id)}
          onChangeScopeFilter={(scope) => worldBibleActions.setScopeFilter(scope)}
          onChangeKindFilter={(kind) => worldBibleActions.setKindFilter(kind)}
          onChangeSearchText={(text) => worldBibleActions.setSearchText(text)}
          onToggleOnlyMissing={() =>
            worldBibleActions.setOnlyWithMissingSamples(!bibleState.onlyWithMissingSamples)
          }
          onClearFilters={() => worldBibleActions.clearFilters()}
          onCreateEntry={handleCreateEntry}
          onLoadStarterEntries={() => worldBibleActions.loadStarterEntriesForCurrentContext()}
        />

        <WorldBibleEditor
          entry={selectedEntry}
          context={effectiveContext}
          isDuplicateTitle={
            selectedEntry ? duplicateTitleKeys.has(selectedEntry.title.trim().toLowerCase()) : false
          }
          sameTitleEntries={sameTitleEntries}
          libraryEntries={libraryState.entries}
          resolveAssetThumbUrl={resolveAssetThumbUrl}
          onUpdateEntry={(entryId, patch, label) =>
            worldBibleActions.updateEntry(entryId, patch, label)
          }
          onRemoveEntry={(entryId) => worldBibleActions.removeEntry(entryId)}
          onSelectEntry={(entryId) => worldBibleActions.selectEntry(entryId)}
          onLinkSample={(entryId, asset, roleLabel, note) =>
            worldBibleActions.linkSample(entryId, { asset, roleLabel, note })
          }
          onUpdateSampleMeta={(entryId, assetId, patch) =>
            worldBibleActions.updateSampleMeta(entryId, assetId, patch)
          }
          onUnlinkSample={(entryId, assetId) => worldBibleActions.unlinkSample(entryId, assetId)}
          onRebindSample={(entryId, oldAssetId, newAsset) =>
            worldBibleActions.rebindSample(entryId, oldAssetId, newAsset)
          }
          onOpenLibraryAsset={handleOpenLibraryAsset}
          onCreateEntry={handleCreateEntry}
        />
      </div>
    </div>
  );
}
