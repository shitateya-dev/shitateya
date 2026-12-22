import {
  Bot,
  Camera,
  ChevronRight,
  Clock,
  GitCompareArrows,
  History,
  Layers,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { AutoEditTransactionsSection } from "./AutoEditTransactionsSection";
import { useAutoEditTxState } from "./autoEditTxStore";
import { HistoryBookmarkButton, HistorySearchBar } from "./HistorySearchBar";
import {
  countActiveHistoryBookmarks,
  filterHistoryEntries,
  loadHistoryBookmarks,
  saveHistoryBookmarks,
  toggleHistoryBookmark,
} from "./historyFilterEngine";
import {
  computeUndoStackSummary,
  formatHistoryTimestamp,
  HISTORY_WORKSPACE_META,
  HISTORY_WORKSPACE_ORDER,
  type HistoryEntry,
  type HistoryStore,
  type HistoryWorkspaceKind,
  unifiedHistoryStore,
} from "./historyStore";
import { SnapshotCompareSection } from "./SnapshotCompareSection";
import type { ProjectSnapshotPayload, ProjectSnapshotRecord } from "./snapshotCompareEngine";
import {
  type CompareSlotId,
  getProjectSnapshotCompareStore,
  type SnapshotCompareStore,
  useSnapshotCompareState,
} from "./snapshotCompareStore";

export type HistoryWorkspaceFilter = "all" | HistoryWorkspaceKind;

export type HistoryApplyReason = "undo" | "redo" | "jump" | "snapshot";

export type HistoryPanelTab = "history" | "snapshots" | "auto_edit";

export interface HistoryPanelProps<TSnapshot = unknown> {
  store?: HistoryStore<TSnapshot>;
  onApplyEntry?: (entry: HistoryEntry<TSnapshot>, reason: HistoryApplyReason) => void;
  onClearHistory?: () => void;
  shortcutPlatform?: "mac" | "win";
  initialWorkspaceFilter?: HistoryWorkspaceFilter;
  initialTab?: HistoryPanelTab;
  projectId?: string;
  activeWorkspace?: HistoryWorkspaceKind;
  snapshotCompareStore?: SnapshotCompareStore;
  getCurrentSnapshotPayload?: () => ProjectSnapshotPayload;
  onRestoreProjectSnapshot?: (
    record: ProjectSnapshotRecord,
    reason: "restore" | "ab_compare",
    slot?: CompareSlotId,
  ) => void;
  className?: string;
}

const WORKSPACE_FILTER_TABS: readonly { id: HistoryWorkspaceFilter; label: string }[] = [
  { id: "all", label: "すべて" },
  ...HISTORY_WORKSPACE_ORDER.map((id) => ({
    id,
    label: HISTORY_WORKSPACE_META[id].shortLabel,
  })),
];

function WorkspaceBadge({ workspace }: { workspace: HistoryWorkspaceKind }) {
  const meta = HISTORY_WORKSPACE_META[workspace];
  return (
    <span
      data-workspace-badge={workspace}
      className="inline-flex h-[16px] shrink-0 items-center rounded-[2px] border px-1 text-[10px] font-semibold leading-none tracking-[0.02em]"
      style={{
        backgroundColor: meta.badgeBg,
        color: meta.badgeText,
        borderColor: meta.badgeBorder,
      }}
    >
      {meta.shortLabel}
    </span>
  );
}

export function HistoryPanel<TSnapshot = unknown>({
  store,
  onApplyEntry,
  onClearHistory,
  shortcutPlatform = "mac",
  initialWorkspaceFilter = "all",
  initialTab = "history",
  projectId = "default",
  activeWorkspace,
  snapshotCompareStore: externalSnapshotCompareStore,
  getCurrentSnapshotPayload,
  onRestoreProjectSnapshot,
  className = "",
}: HistoryPanelProps<TSnapshot>) {
  const activeStore = (store ?? unifiedHistoryStore) as HistoryStore<TSnapshot>;
  const state = useSyncExternalStore(
    activeStore.subscribe,
    activeStore.getState,
    activeStore.getState,
  );

  const compareStore = useMemo(
    () => externalSnapshotCompareStore ?? getProjectSnapshotCompareStore(projectId),
    [externalSnapshotCompareStore, projectId],
  );
  const compareState = useSnapshotCompareState(compareStore);
  const autoEditTxState = useAutoEditTxState();

  const [activeTab, setActiveTab] = useState<HistoryPanelTab>(initialTab);
  const [snapshotDraftName, setSnapshotDraftName] = useState("");
  const [workspaceFilter, setWorkspaceFilter] =
    useState<HistoryWorkspaceFilter>(initialWorkspaceFilter);
  const [searchQuery, setSearchQuery] = useState("");
  const [bookmarksOnly, setBookmarksOnly] = useState(false);
  const [bookmarkedIds, setBookmarkedIds] = useState<string[]>(() => loadHistoryBookmarks());
  const bookmarkedIdSet = useMemo(() => new Set(bookmarkedIds), [bookmarkedIds]);

  const activeBookmarkCount = useMemo(
    () => countActiveHistoryBookmarks(state.entries, bookmarkedIdSet),
    [state.entries, bookmarkedIdSet],
  );

  const handleToggleBookmark = useCallback((entryId: string) => {
    setBookmarkedIds((prev) => {
      const next = toggleHistoryBookmark(prev, entryId);
      saveHistoryBookmarks(next);
      return next;
    });
  }, []);

  const summary = useMemo(() => computeUndoStackSummary(state), [state]);
  const resolvedWorkspace: HistoryWorkspaceKind =
    activeWorkspace ?? summary.currentWorkspace ?? "photo";

  const resolveCurrentSnapshotPayload = useCallback((): ProjectSnapshotPayload => {
    if (getCurrentSnapshotPayload) {
      return getCurrentSnapshotPayload();
    }
    const current = activeStore.getCurrentSnapshot();
    if (current && typeof current === "object" && !Array.isArray(current)) {
      return current as ProjectSnapshotPayload;
    }
    return {
      studioMode: resolvedWorkspace,
    };
  }, [activeStore, getCurrentSnapshotPayload, resolvedWorkspace]);

  const undoShortcut = shortcutPlatform === "mac" ? "⌘Z" : "Ctrl+Z";
  const redoShortcut = shortcutPlatform === "mac" ? "⇧⌘Z" : "Ctrl+Y";

  const visibleEntries = useMemo(
    () =>
      filterHistoryEntries({
        entries: state.entries,
        workspaceFilter,
        query: searchQuery,
        bookmarksOnly,
        bookmarkedIds: bookmarkedIdSet,
      }),
    [state.entries, workspaceFilter, searchQuery, bookmarksOnly, bookmarkedIdSet],
  );

  const currentStepNumber = summary.currentIndex >= 0 ? summary.currentIndex + 1 : 0;

  const handleUndo = () => {
    const restored = activeStore.undo();
    if (restored) {
      onApplyEntry?.(restored, "undo");
    }
  };

  const handleRedo = () => {
    const restored = activeStore.redo();
    if (restored) {
      onApplyEntry?.(restored, "redo");
    }
  };

  const handleJumpToEntry = (entryId: string) => {
    const restored = activeStore.jumpToEntry(entryId);
    if (restored) {
      onApplyEntry?.(restored, "jump");
    }
  };

  const handleSaveSnapshot = () => {
    const created = activeStore.createNamedSnapshot(snapshotDraftName);
    if (created) {
      setSnapshotDraftName("");
    }
  };

  const handleRestoreSnapshot = (snapshotId: string) => {
    const restored = activeStore.restoreSnapshot(snapshotId);
    if (restored) {
      onApplyEntry?.(restored, "snapshot");
    }
  };

  const handleDeleteSnapshot = (snapshotId: string) => {
    activeStore.deleteNamedSnapshot(snapshotId);
  };

  const handleClearHistory = () => {
    activeStore.clearHistory({ keepSnapshots: true });
    onClearHistory?.();
  };

  const canCreateSnapshot = state.currentIndex >= 0 && state.entries.length > 0;

  return (
    <section
      data-testid="history-panel"
      aria-label="ヒストリーパネル"
      className={`flex min-h-[220px] flex-1 flex-col overflow-hidden bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`.trim()}
    >
      {/* Panel Header: Title, Step Counter, Undo / Redo (with Shortcut Hints), Clear */}
      <header className="flex h-[32px] shrink-0 items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <History className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.7} />
          <span className="truncate text-[11px] font-semibold tracking-[0.03em] text-[var(--text-primary)]">
            ヒストリー
          </span>
          <span
            data-testid="history-step-counter"
            title={`現在位置 ${currentStepNumber} / 記録数 ${summary.totalCount}（上限 ${summary.maxEntries} 件）`}
            className="tabular-nums rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] leading-none text-[var(--text-secondary)]"
          >
            {currentStepNumber}/{summary.totalCount}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="history-undo-button"
            disabled={!summary.canUndo}
            onClick={handleUndo}
            aria-label="元に戻す"
            title={
              summary.nextUndoLabel
                ? `元に戻す: ${summary.nextUndoLabel} (${undoShortcut})`
                : `元に戻す (${undoShortcut})`
            }
            className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-3 w-3 shrink-0" strokeWidth={1.7} />
            <span className="font-timecode text-[10px] text-current">{undoShortcut}</span>
          </button>

          <button
            type="button"
            data-testid="history-redo-button"
            disabled={!summary.canRedo}
            onClick={handleRedo}
            aria-label="やり直し"
            title={
              summary.nextRedoLabel
                ? `やり直し: ${summary.nextRedoLabel} (${redoShortcut})`
                : `やり直し (${redoShortcut})`
            }
            className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-3 w-3 shrink-0" strokeWidth={1.7} />
            <span className="font-timecode text-[10px] text-current">{redoShortcut}</span>
          </button>

          <button
            type="button"
            data-testid="history-clear-button"
            disabled={summary.totalCount === 0}
            onClick={handleClearHistory}
            aria-label="履歴をクリア"
            title="操作履歴をクリア（名前付きスナップショットは保持）"
            className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border enabled:border-transparent text-[var(--text-secondary)] transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Trash2 className="h-3 w-3" strokeWidth={1.7} />
          </button>
        </div>
      </header>

      {/* Panel Mode Tabs: 操作履歴 / スナップショット・A/B比較 / 自動編集履歴 */}
      <div
        role="tablist"
        aria-label="ヒストリー表示切替"
        className="flex shrink-0 flex-wrap gap-1 border-b border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1"
      >
        <button
          type="button"
          role="tab"
          data-testid="history-tab-operations"
          aria-selected={activeTab === "history"}
          onClick={() => setActiveTab("history")}
          className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] px-2 text-[10px] font-semibold whitespace-nowrap transition-colors ${
            activeTab === "history"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
              : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <History className="h-3 w-3 shrink-0" strokeWidth={1.7} />
          <span>操作履歴</span>
        </button>

        <button
          type="button"
          role="tab"
          data-testid="history-tab-snapshots"
          aria-selected={activeTab === "snapshots"}
          onClick={() => setActiveTab("snapshots")}
          className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] px-2 text-[10px] font-semibold whitespace-nowrap transition-colors ${
            activeTab === "snapshots"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
              : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <GitCompareArrows className="h-3 w-3 shrink-0" strokeWidth={1.7} />
          <span>スナップショット・A/B比較</span>
          {compareState.snapshots.length > 0 && (
            <span className="tabular-nums rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] leading-none text-[var(--text-secondary)]">
              {compareState.snapshots.length}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          data-testid="history-tab-auto-edit"
          aria-selected={activeTab === "auto_edit"}
          onClick={() => setActiveTab("auto_edit")}
          className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] px-2 text-[10px] font-semibold whitespace-nowrap transition-colors ${
            activeTab === "auto_edit"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
              : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Layers className="h-3 w-3 shrink-0" strokeWidth={1.7} />
          <span>自動編集</span>
          {autoEditTxState.transactions.length > 0 && (
            <span className="tabular-nums rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] leading-none text-[var(--text-secondary)]">
              {autoEditTxState.transactions.length}
            </span>
          )}
        </button>
      </div>

      {activeTab === "snapshots" ? (
        <SnapshotCompareSection
          store={compareStore}
          activeWorkspace={resolvedWorkspace}
          getCurrentPayload={resolveCurrentSnapshotPayload}
          onRestoreSnapshot={onRestoreProjectSnapshot}
        />
      ) : activeTab === "auto_edit" ? (
        <AutoEditTransactionsSection />
      ) : (
        <>
          {/* Top Section: Named Snapshots (Photoshop-style persistent checkpoints) */}
          <div
            data-testid="history-snapshots-section"
            className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-canvas)]/70"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-2.5 py-1.5">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
                <Camera className="h-3 w-3 text-[var(--status-ok)]" strokeWidth={1.7} />
                <span>スナップショット ({state.snapshots.length})</span>
              </div>
              <button
                type="button"
                data-testid="history-save-snapshot-button"
                disabled={!canCreateSnapshot}
                onClick={handleSaveSnapshot}
                aria-label="現在の状態をスナップショット保存"
                title="現在の編集状態を名前付きスナップショットとして保存"
                className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Camera className="h-2.5 w-2.5 text-[var(--status-ok)]" strokeWidth={1.8} />
                <span>保存</span>
              </button>
            </div>

            {/* Optional Snapshot Name Input */}
            <div className="border-b border-[var(--border-subtle)] px-2 py-1.5">
              <input
                type="text"
                value={snapshotDraftName}
                onChange={(e) => setSnapshotDraftName(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && canCreateSnapshot) {
                    handleSaveSnapshot();
                  } else if (e.key === "Escape") {
                    setSnapshotDraftName("");
                  }
                }}
                disabled={!canCreateSnapshot}
                placeholder="スナップショット名（省略で自動採番）..."
                aria-label="スナップショット名"
                className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:placeholder:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
            </div>

            {/* Snapshot Rows */}
            {state.snapshots.length === 0 ? (
              <div className="px-2.5 py-2 text-[10px] text-[var(--text-muted)]">
                保存済みスナップショットはありません。節目の状態をワンクリックで保存できます。
              </div>
            ) : (
              <ul
                aria-label="名前付きスナップショット一覧"
                className="m-0 max-h-[124px] list-none overflow-y-auto p-0"
              >
                {state.snapshots.map((snap) => {
                  const isActive = state.activeSnapshotId === snap.id;
                  return (
                    <li
                      key={snap.id}
                      data-snapshot-id={snap.id}
                      data-snapshot-active={isActive ? "true" : "false"}
                      className={`flex items-center gap-1.5 border-b border-[var(--border-subtle)] px-2 py-1 text-[11px] last:border-b-0 ${
                        isActive
                          ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleRestoreSnapshot(snap.id)}
                        title={`「${snap.name}」の状態へ復元`}
                        aria-label={`スナップショット ${snap.name} を復元`}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <RotateCcw
                          className={`h-3 w-3 shrink-0 ${
                            isActive ? "text-[var(--accent-focus)]" : "text-[var(--status-ok)]"
                          }`}
                          strokeWidth={1.7}
                        />
                        <WorkspaceBadge workspace={snap.workspace} />
                        <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]">
                          {snap.name}
                        </span>
                        <span className="font-timecode shrink-0 text-[10px] text-[var(--text-muted)]">
                          {formatHistoryTimestamp(snap.createdAtMs)}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteSnapshot(snap.id)}
                        aria-label={`スナップショット ${snap.name} を削除`}
                        title="このスナップショットを削除"
                        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--status-danger)]"
                      >
                        <X className="h-2.5 w-2.5" strokeWidth={1.8} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Workspace Filter Bar & Undo/Redo Stack Info */}
          <div className="shrink-0 space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 px-2 py-1.5">
            <div
              role="tablist"
              aria-label="ワークスペースフィルタ"
              className="grid grid-cols-5 gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
            >
              {WORKSPACE_FILTER_TABS.map((tab) => {
                const active = workspaceFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-history-filter={tab.id}
                    onClick={() => setWorkspaceFilter(tab.id)}
                    className={`h-[20px] truncate rounded-[2px] px-1 text-[10px] font-medium transition-colors ${
                      active
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <HistorySearchBar
              query={searchQuery}
              onQueryChange={setSearchQuery}
              bookmarksOnly={bookmarksOnly}
              onToggleBookmarksOnly={() => setBookmarksOnly((v) => !v)}
              matchCount={visibleEntries.length}
              totalCount={state.entries.length}
              activeBookmarkCount={activeBookmarkCount}
            />

            <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
              <span className="tabular-nums">
                戻る可: {summary.undoCount} ／ やり直し可: {summary.redoCount}
              </span>
              <span className="tabular-nums">上限 {summary.maxEntries} 件</span>
            </div>
          </div>

          {/* Main Operation History List */}
          <ol
            data-testid="history-entries-list"
            aria-label="操作履歴一覧"
            className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0"
          >
            {state.entries.length === 0 ? (
              <li className="px-3 py-6 text-center text-[11px] text-[var(--text-muted)]">
                操作履歴はまだありません。編集を行うとここに時系列で記録されます。
              </li>
            ) : visibleEntries.length === 0 ? (
              <li
                data-testid="history-empty-filtered"
                className="space-y-1.5 px-3 py-5 text-center text-[10px] text-[var(--text-muted)]"
              >
                <div>
                  {bookmarksOnly && activeBookmarkCount === 0
                    ? "目印（ブックマーク）付きの操作履歴はありません"
                    : searchQuery.trim().length > 0
                      ? `「${searchQuery.trim()}」に一致する履歴はありません`
                      : "選択したワークスペースの操作履歴はありません"}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setWorkspaceFilter("all");
                    setSearchQuery("");
                    setBookmarksOnly(false);
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                >
                  すべて表示
                </button>
              </li>
            ) : (
              visibleEntries.map(({ entry, index }) => {
                const isCurrent = index === state.currentIndex;
                const isFuture = index > state.currentIndex;
                const status = isCurrent ? "current" : isFuture ? "future" : "past";

                return (
                  <li
                    key={entry.id}
                    data-history-entry-id={entry.id}
                    data-history-status={status}
                    data-history-workspace={entry.workspace}
                    aria-current={isCurrent ? "step" : undefined}
                    data-history-bookmarked={bookmarkedIdSet.has(entry.id) ? "true" : "false"}
                    className={`flex items-start border-b border-[var(--border-subtle)] transition-colors ${
                      isCurrent
                        ? "border-l-2 border-l-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : isFuture
                          ? "bg-[var(--bg-canvas)]/55 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleJumpToEntry(entry.id)}
                      title={
                        entry.summary
                          ? `${entry.label} — ${entry.summary}（クリックでこの時点へ移動）`
                          : `${entry.label}（クリックでこの時点へ移動）`
                      }
                      className="flex min-w-0 flex-1 items-start gap-1.5 px-2 py-1.5 text-left"
                    >
                      <span
                        aria-hidden="true"
                        className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center"
                      >
                        {isCurrent ? (
                          <ChevronRight
                            className="h-3.5 w-3.5 text-[var(--accent-focus)]"
                            strokeWidth={2.2}
                          />
                        ) : (
                          <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                            {index + 1}
                          </span>
                        )}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <WorkspaceBadge workspace={entry.workspace} />
                          {entry.origin === "agent" && (
                            <span
                              data-history-origin="agent"
                              title="AI エージェントによる操作"
                              className="inline-flex h-[15px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 text-[10px] font-semibold leading-none text-[var(--tone-amber-fg)]"
                            >
                              <Bot className="h-2.5 w-2.5" strokeWidth={1.8} />
                              <span>AI</span>
                            </span>
                          )}
                          <span
                            className={`min-w-0 flex-1 truncate text-[11px] ${
                              isCurrent
                                ? "font-semibold text-[var(--text-primary)]"
                                : isFuture
                                  ? "italic"
                                  : "font-medium"
                            }`}
                          >
                            {entry.label}
                          </span>
                          {entry.coalescedCount > 1 && (
                            <span
                              data-coalesced-count={entry.coalescedCount}
                              title={`連続操作 ${entry.coalescedCount} 回を 1 手に統合`}
                              className="tabular-nums shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]"
                            >
                              ×{entry.coalescedCount}
                            </span>
                          )}
                        </div>

                        {entry.summary && (
                          <div className="mt-0.5 truncate text-[10px] text-[var(--text-muted)]">
                            {entry.summary}
                          </div>
                        )}
                      </div>

                      <span className="font-timecode mt-0.5 inline-flex shrink-0 items-center gap-0.5 text-[10px] text-[var(--text-muted)]">
                        <Clock className="h-2.5 w-2.5 opacity-60" strokeWidth={1.6} />
                        <span>{formatHistoryTimestamp(entry.timestampMs)}</span>
                      </span>
                    </button>
                    <HistoryBookmarkButton
                      bookmarked={bookmarkedIdSet.has(entry.id)}
                      entryLabel={entry.label}
                      onToggle={() => handleToggleBookmark(entry.id)}
                    />
                  </li>
                );
              })
            )}
          </ol>
        </>
      )}
    </section>
  );
}
