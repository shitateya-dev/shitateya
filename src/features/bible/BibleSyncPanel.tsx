import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  CheckCircle2,
  Copy,
  Download,
  EyeOff,
  FileDown,
  GitCompare,
  GitPullRequest,
  Lock,
  Redo2,
  RefreshCw,
  Search,
  Send,
  Share2,
  ShieldAlert,
  Star,
  Trash2,
  Undo2,
  Upload,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BIBLE_PROPOSAL_OP_LABEL_JA,
  BIBLE_PROPOSAL_STATUS_LABEL_JA,
  BIBLE_VISIBILITY_LABEL_JA,
  type BibleExternalSendPreview,
  type BibleSyncEntrySnapshot,
  type BibleSyncProposal,
  type BibleVisibility,
  buildBibleSyncContext,
  buildExternalSendPreview,
  isEntryInActiveScope,
  resolveVisibilityForEntry,
} from "./bibleSyncEngine";
import {
  addBibleSyncScope,
  type BibleSyncAbSnapshot,
  type BibleSyncExportFormat,
  type BibleSyncHistoryState,
  type BibleSyncImportPolicy,
  type BibleSyncScopePayload,
  type BibleSyncScopePreset,
  type BibleSyncVisibilityFilter,
  buildBibleSyncCsvLedger,
  buildBibleSyncJsonPack,
  buildBibleSyncMarkdownLedger,
  captureBibleSyncSnapshot,
  computeBibleSyncAbDiff,
  createBibleSyncHistory,
  createInitialBibleSyncScopes,
  deleteBibleSyncScope,
  filterAndSortBibleSyncScopes,
  filterBibleSyncEntries,
  formatBibleSyncScopeSummary,
  importBibleSyncJsonPack,
  isBibleSyncPayloadEqual,
  loadBibleSyncScopes,
  MAX_BIBLE_SYNC_HISTORY,
  MAX_BIBLE_SYNC_MEMO_LEN,
  MAX_BIBLE_SYNC_NAME_LEN,
  pushBibleSyncHistory,
  redoBibleSyncHistory,
  saveBibleSyncScopes,
  toggleFavoriteBibleSyncScope,
  undoBibleSyncHistory,
} from "./bibleSyncPresetStore";
import { bibleSyncActions, useBibleSyncState } from "./bibleSyncStore";
import type { BibleVersionDocument } from "./bibleVersionEngine";
import type { WorldBibleContext, WorldBibleEntry } from "./worldBibleEngine";

export interface BibleSyncPanelProps {
  context: WorldBibleContext;
  allEntries: readonly WorldBibleEntry[];
  versionDocument: BibleVersionDocument;
  onApplyEntryUpdate?: (
    entryId: string,
    patch: { title?: string; summary?: string; details?: string; rules?: readonly string[] },
  ) => void;
  onJumpToArticle?: (entryId: string) => void;
}

export function BibleSyncPanel({
  context,
  allEntries,
  versionDocument,
  onApplyEntryUpdate,
  onJumpToArticle,
}: BibleSyncPanelProps) {
  const syncState = useBibleSyncState();
  const [showInternalInContext, setShowInternalInContext] = useState(false);
  const [draftSummary, setDraftSummary] = useState("");
  const [draftReason, setDraftReason] = useState("");
  const [draftEntryId, setDraftEntryId] = useState<string>("");
  const [previewResult, setPreviewResult] = useState<BibleExternalSendPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);

  // Entry search & visibility filter
  const [entrySearch, setEntrySearch] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<BibleSyncVisibilityFilter>("all");

  // Saved scopes, 50-step Undo/Redo, A/B compare & 3-format ledger share
  const [scopes, setScopes] = useState<BibleSyncScopePreset[]>(() =>
    createInitialBibleSyncScopes(),
  );
  const [scopesOpen, setScopesOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [scopeName, setScopeName] = useState("");
  const [scopeMemo, setScopeMemo] = useState("");
  const [scopeSearch, setScopeSearch] = useState("");
  const [snapshotA, setSnapshotA] = useState<BibleSyncAbSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<BibleSyncAbSnapshot | null>(null);
  const [shareFormat, setShareFormat] = useState<BibleSyncExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<BibleSyncImportPolicy>("skip");
  const [shareText, setShareText] = useState("");
  const [presetFeedback, setPresetFeedback] = useState<{
    tone: "ok" | "warn" | "error";
    text: string;
  } | null>(null);

  const effectiveContext = useMemo(
    () =>
      buildBibleSyncContext({
        entries: allEntries,
        context,
        versionDoc: versionDocument,
        visibilityByEntryId: syncState.visibilityByEntryId,
        includeInternal: showInternalInContext,
      }),
    [allEntries, context, versionDocument, syncState.visibilityByEntryId, showInternalInContext],
  );

  const entryById = useMemo(() => {
    const map = new Map<string, BibleSyncEntrySnapshot>();
    for (const item of effectiveContext.entries) {
      map.set(item.entryId, item);
    }
    return map;
  }, [effectiveContext.entries]);

  const activeDraftTarget = useMemo(() => {
    if (draftEntryId && entryById.has(draftEntryId)) {
      return entryById.get(draftEntryId) ?? null;
    }
    return effectiveContext.entries[0] ?? null;
  }, [draftEntryId, effectiveContext.entries, entryById]);

  const pendingCount = syncState.proposals.filter((p) => p.status === "pending").length;
  const conflictCount = syncState.proposals.filter((p) => p.status === "conflicted").length;

  const filteredEntries = useMemo(
    () => filterBibleSyncEntries(effectiveContext.entries, entrySearch, visibilityFilter),
    [effectiveContext.entries, entrySearch, visibilityFilter],
  );

  const currentScopePayload = useMemo<BibleSyncScopePayload>(() => {
    const titles: string[] = [];
    for (const id of syncState.selectedExternalEntryIds) {
      const match = allEntries.find((e) => e.entryId === id);
      if (match) titles.push(match.title);
    }
    return {
      selectedTitles: titles,
      includeInternalNotes: syncState.includeInternalNotes,
    };
  }, [allEntries, syncState.includeInternalNotes, syncState.selectedExternalEntryIds]);

  const [history, setHistory] = useState<BibleSyncHistoryState<BibleSyncScopePayload>>(() =>
    createBibleSyncHistory(currentScopePayload),
  );
  const skipNextHistoryPushRef = useRef(false);

  useEffect(() => {
    setScopes(loadBibleSyncScopes());
  }, []);

  useEffect(() => {
    if (skipNextHistoryPushRef.current) {
      skipNextHistoryPushRef.current = false;
      return;
    }
    setHistory((prev) =>
      isBibleSyncPayloadEqual(prev.present, currentScopePayload)
        ? prev
        : pushBibleSyncHistory(prev, currentScopePayload, MAX_BIBLE_SYNC_HISTORY),
    );
  }, [currentScopePayload]);

  const filteredScopes = useMemo(
    () => filterAndSortBibleSyncScopes(scopes, scopeSearch),
    [scopes, scopeSearch],
  );
  const abDiff = useMemo(
    () => computeBibleSyncAbDiff(snapshotA, snapshotB),
    [snapshotA, snapshotB],
  );

  const pushPresetFeedback = (tone: "ok" | "warn" | "error", text: string) => {
    setPresetFeedback({ tone, text });
  };

  const applyScopePayloadSafely = (target: BibleSyncScopePayload, pushHist: boolean) => {
    skipNextHistoryPushRef.current = true;
    bibleSyncActions.setIncludeInternalNotes(target.includeInternalNotes);
    bibleSyncActions.clearExternalSelection();
    const wanted = new Set(target.selectedTitles);
    const appliedTitles: string[] = [];
    for (const entry of allEntries) {
      if (!wanted.has(entry.title)) continue;
      const inScope = isEntryInActiveScope(entry, context);
      const vis = resolveVisibilityForEntry(entry.entryId, syncState.visibilityByEntryId);
      const allowed =
        inScope && vis !== "restricted" && (vis !== "internal" || target.includeInternalNotes);
      if (allowed) {
        bibleSyncActions.toggleExternalSelection(entry.entryId, true);
        appliedTitles.push(entry.title);
      }
    }
    if (pushHist) {
      setHistory((prev) =>
        pushBibleSyncHistory(
          prev,
          { selectedTitles: appliedTitles, includeInternalNotes: target.includeInternalNotes },
          MAX_BIBLE_SYNC_HISTORY,
        ),
      );
    }
  };

  const handleUndoScope = () => {
    if (history.past.length === 0) return;
    const next = undoBibleSyncHistory(history);
    setHistory(next);
    applyScopePayloadSafely(next.present, false);
    pushPresetFeedback("ok", "送信範囲を1つ戻しました。");
  };

  const handleRedoScope = () => {
    if (history.future.length === 0) return;
    const next = redoBibleSyncHistory(history);
    setHistory(next);
    applyScopePayloadSafely(next.present, false);
    pushPresetFeedback("ok", "送信範囲を1つ進めました。");
  };

  const handleCaptureSnapshot = (slot: "A" | "B") => {
    const snap = captureBibleSyncSnapshot(`案${slot}`, currentScopePayload);
    if (slot === "A") setSnapshotA(snap);
    else setSnapshotB(snap);
    setCompareOpen(true);
    setShareOpen(false);
    pushPresetFeedback(
      "ok",
      `比較用の案${slot}（対象 ${snap.payload.selectedTitles.length}件）を記録しました。`,
    );
  };

  const handleSaveScope = () => {
    const res = addBibleSyncScope(scopes, {
      name: scopeName,
      memo: scopeMemo,
      payload: currentScopePayload,
    });
    if (!res.ok) {
      pushPresetFeedback("error", res.message);
      return;
    }
    setScopes(res.presets);
    saveBibleSyncScopes(res.presets);
    setScopeName("");
    setScopeMemo("");
    pushPresetFeedback("ok", res.message);
  };

  const handleToggleScopeFavorite = (id: string) => {
    const res = toggleFavoriteBibleSyncScope(scopes, id);
    if (!res.ok) return;
    setScopes(res.presets);
    saveBibleSyncScopes(res.presets);
    pushPresetFeedback("ok", res.message);
  };

  const handleDeleteScope = (id: string) => {
    const res = deleteBibleSyncScope(scopes, id);
    if (!res.ok) {
      pushPresetFeedback("warn", res.message);
      return;
    }
    setScopes(res.presets);
    saveBibleSyncScopes(res.presets);
    pushPresetFeedback("ok", res.message);
  };

  const handleExportLedger = (overrideFormat?: BibleSyncExportFormat) => {
    const fmt = overrideFormat ?? shareFormat;
    const input = {
      scopeLabel: context.episodeTitle || context.projectTitle || "現在の作品",
      entries: effectiveContext.entries,
      currentScope: currentScopePayload,
      proposals: syncState.proposals,
      presets: scopes,
      snapshotA,
      snapshotB,
    };
    if (fmt === "markdown") {
      setShareText(buildBibleSyncMarkdownLedger(input));
      pushPresetFeedback("ok", "外部連携台帳（Markdown）を書き出しました。");
    } else if (fmt === "csv") {
      setShareText(buildBibleSyncCsvLedger(input));
      pushPresetFeedback("ok", "外部連携台帳（CSV・BOM付）を書き出しました。");
    } else {
      const pack = buildBibleSyncJsonPack(input);
      setShareText(pack.json);
      if (pack.warning) {
        pushPresetFeedback("warn", pack.warning);
      } else {
        pushPresetFeedback("ok", `共有パック（独自 ${pack.customCount} 件）を書き出しました。`);
      }
    }
  };

  const handleCopyShareText = () => {
    if (!shareText.trim()) {
      pushPresetFeedback("warn", "先に「書出」で台帳を生成してください。");
      return;
    }
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(shareText).then(
        () => pushPresetFeedback("ok", "書き出し内容をクリップボードへコピーしました。"),
        () => pushPresetFeedback("warn", "下のテキスト欄から手動でコピーしてください。"),
      );
      return;
    }
    pushPresetFeedback("warn", "下のテキスト欄から手動でコピーしてください。");
  };

  const handleDownloadShareFile = () => {
    if (!shareText.trim()) {
      pushPresetFeedback("warn", "先に「書出」で台帳を生成してください。");
      return;
    }
    if (typeof document === "undefined" || typeof URL === "undefined") return;
    const ext = shareFormat === "markdown" ? "md" : shareFormat === "csv" ? "csv" : "json";
    const mime =
      shareFormat === "markdown"
        ? "text/markdown;charset=utf-8"
        : shareFormat === "csv"
          ? "text/csv;charset=utf-8"
          : "application/json;charset=utf-8";
    const blob = new Blob([shareText], { type: mime });
    const objectUrl = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = `bible_sync_ledger.${ext}`;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      pushPresetFeedback("ok", `bible_sync_ledger.${ext} をダウンロードしました。`);
    } finally {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
    }
  };

  const handleImportScopePack = () => {
    const res = importBibleSyncJsonPack(shareText, scopes, importPolicy);
    if (!res.ok) {
      pushPresetFeedback("error", res.message);
      return;
    }
    setScopes(res.presets);
    saveBibleSyncScopes(res.presets);
    if (res.warnings.length > 0) {
      pushPresetFeedback("warn", `${res.message}（${res.warnings[0]}）`);
    } else {
      pushPresetFeedback("ok", res.message);
    }
  };

  const handleQueueProposal = () => {
    if (!activeDraftTarget) {
      setActionFeedback("提案対象の設定項目がまだありません。先に設定資料を作成してください。");
      return;
    }
    const nextSummary = draftSummary.trim();
    if (!nextSummary) {
      setActionFeedback("変更後の要点（提案内容）を入力してください。");
      return;
    }
    const res = bibleSyncActions.proposeChange({
      operation: "update_entry",
      target: activeDraftTarget,
      targetScopeLabelJa: context.episodeTitle || context.projectTitle || "現在の作品",
      baseRevisionHash: activeDraftTarget.revisionHash,
      proposedSummary: nextSummary,
      reason: draftReason.trim() || "外部連携での改訂候補",
      sourceLabel: "外部連携ツール",
    });
    setActionFeedback(
      res.deduplicated
        ? "同じ内容の提案は既に登録済みのため、重複追加しませんでした。"
        : "変更提案を確認待ちへ追加しました（まだ反映されていません）。",
    );
  };

  const handleSimulateConflict = () => {
    if (!activeDraftTarget) {
      setActionFeedback("競合確認に使える設定項目がありません。");
      return;
    }
    bibleSyncActions.proposeChange({
      operation: "update_entry",
      target: activeDraftTarget,
      targetScopeLabelJa: context.episodeTitle || context.projectTitle || "現在の作品",
      baseRevisionHash: "stale-human-edit-check",
      proposedSummary: draftSummary.trim() || `${activeDraftTarget.summary}（旧版からの提案）`,
      reason: "人の先行編集との競合検知チェック",
      sourceLabel: "外部連携 / 旧版参照",
    });
    setActionFeedback("基準版の不一致を検出し「要再確認（競合）」として停止しました。");
  };

  const handleDecision = (
    proposal: BibleSyncProposal,
    decision: "apply" | "reject" | "undo" | "rebase_accept",
  ) => {
    const liveTarget = proposal.targetEntryId
      ? (entryById.get(proposal.targetEntryId) ?? null)
      : null;
    const outcome = bibleSyncActions.decideProposal({
      proposalId: proposal.proposalId,
      decision,
      liveTarget,
      onApplyToEntry: (p) => {
        if (p.targetEntryId && onApplyEntryUpdate && p.operation === "update_entry") {
          onApplyEntryUpdate(p.targetEntryId, {
            title: p.proposedTitle,
            summary: p.proposedSummary,
            details: p.proposedDetails,
            rules: p.proposedRules,
          });
        }
      },
      onUndoEntry: (p) => {
        if (p.targetEntryId && onApplyEntryUpdate && p.undoSnapshot) {
          onApplyEntryUpdate(p.targetEntryId, {
            title: p.undoSnapshot.previousTitle,
            summary: p.undoSnapshot.previousSummary,
            details: p.undoSnapshot.previousDetails,
            rules: p.undoSnapshot.previousRules,
          });
        }
      },
    });
    if (!outcome.ok) {
      setActionFeedback(outcome.error ?? "操作を完了できませんでした。");
    } else {
      setActionFeedback(null);
    }
  };

  const handlePreviewExternalSend = () => {
    const result = buildExternalSendPreview({
      entries: allEntries,
      context,
      versionDoc: versionDocument,
      visibilityByEntryId: syncState.visibilityByEntryId,
      selectedEntryIds: syncState.selectedExternalEntryIds,
      includeInternalNotes: syncState.includeInternalNotes,
    });
    if (result.error) {
      setPreviewError(result.error);
      setPreviewResult(null);
    } else if (result.preview) {
      setPreviewError(null);
      setPreviewResult(result.preview);
    }
  };

  const scopeBadgeLabel = context.episodeTitle
    ? `${context.projectTitle} / ${context.episodeTitle}`
    : context.projectTitle || "現在の作品";

  return (
    <div
      data-testid="bible-sync-panel"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-[var(--bg-panel)] p-3 text-[12px] text-[var(--text-primary)]"
    >
      {/* 上部サマリー帯 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <GitPullRequest className="h-4 w-4 text-[var(--accent-focus)]" />
          <span className="font-semibold text-[var(--text-primary)]">
            外部連携・変更提案（{scopeBadgeLabel}）
          </span>
          <span
            data-testid="bible-sync-filtered-badge"
            className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] tabular-nums text-[var(--text-secondary)]"
          >
            <EyeOff className="h-3 w-3" />
            <span>他作品・非公開除外 {effectiveContext.filteredOutCount} 件</span>
          </span>
          {pendingCount > 0 && (
            <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
              確認待ち {pendingCount} 件
            </span>
          )}
          {conflictCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--btn-danger-fg)]">
              <AlertTriangle className="h-3 w-3" />
              <span>要再確認 {conflictCount} 件</span>
            </span>
          )}
        </div>
        <span className="text-[11px] text-[var(--text-secondary)]" data-testid="bible-sync-status">
          {actionFeedback ?? syncState.statusMessage}
        </span>
      </div>

      {/* スコープ管理・50段履歴・A/B比較・3形式連携台帳バー */}
      <div
        data-testid="bible-sync-ops-bar"
        className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="bible-sync-undo-btn"
            disabled={history.past.length === 0}
            onClick={handleUndoScope}
            className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bg-surface)] disabled:text-[var(--text-secondary)]"
          >
            <Undo2 className="h-3 w-3" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="bible-sync-redo-btn"
            disabled={history.future.length === 0}
            onClick={handleRedoScope}
            className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bg-surface)] disabled:text-[var(--text-secondary)]"
          >
            <Redo2 className="h-3 w-3" />
            <span>進む</span>
          </button>
          <span
            data-testid="bible-sync-history-count"
            className="px-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {history.past.length}/{MAX_BIBLE_SYNC_HISTORY}
          </span>
          <span className="h-3.5 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
          <button
            type="button"
            data-testid="bible-sync-capture-a-btn"
            onClick={() => handleCaptureSnapshot("A")}
            className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium ${
              snapshotA
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            A記録
          </button>
          <button
            type="button"
            data-testid="bible-sync-capture-b-btn"
            onClick={() => handleCaptureSnapshot("B")}
            className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium ${
              snapshotB
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            B記録
          </button>
          <button
            type="button"
            data-testid="bible-sync-compare-toggle-btn"
            aria-expanded={compareOpen}
            onClick={() => {
              setCompareOpen((prev) => !prev);
              setShareOpen(false);
            }}
            className={`flex h-[22px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium ${
              compareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <GitCompare className="h-3 w-3" />
            <span>比較</span>
          </button>
          {abDiff && (
            <span
              data-testid="bible-sync-ab-diff-badge"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--tone-amber-fg)]"
            >
              差分 {abDiff.changedCount}項目
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="bible-sync-scopes-toggle-btn"
            aria-expanded={scopesOpen}
            onClick={() => {
              setScopesOpen((prev) => !prev);
              setShareOpen(false);
            }}
            className={`flex h-[22px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium ${
              scopesOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Bookmark className="h-3 w-3" />
            <span>送信スコープ ({scopes.length})</span>
          </button>
          <button
            type="button"
            data-testid="bible-sync-share-toggle-btn"
            aria-expanded={shareOpen}
            onClick={() => {
              const next = !shareOpen;
              setShareOpen(next);
              if (next) {
                setScopesOpen(false);
                setCompareOpen(false);
                if (!shareText.trim()) handleExportLedger(shareFormat);
              }
            }}
            className={`flex h-[22px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Share2 className="h-3 w-3" />
            <span>連携台帳・共有</span>
          </button>
        </div>
      </div>

      {presetFeedback && (
        <div
          data-testid="bible-sync-preset-feedback"
          role="status"
          className={`flex items-center justify-between gap-2 rounded-[3px] border px-3 py-1 text-[10px] ${
            presetFeedback.tone === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : presetFeedback.tone === "warn"
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          <span className="min-w-0 flex-1 truncate">{presetFeedback.text}</span>
          <button
            type="button"
            onClick={() => setPresetFeedback(null)}
            className="shrink-0 rounded-[2px] px-1 text-[10px] hover:underline"
          >
            閉じる
          </button>
        </div>
      )}

      {compareOpen && (
        <div
          data-testid="bible-sync-compare-drawer"
          className="space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
              <GitCompare className="h-3 w-3 text-[var(--tone-amber-fg)]" />
              2案比較（A / B）
            </span>
            {abDiff && (
              <span className="text-[10px] font-semibold tabular-nums text-[var(--tone-amber-fg)]">
                {abDiff.summary}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[10px]">
              <div className="min-w-0">
                <strong className="text-[var(--tone-blue-fg)]">案A</strong>{" "}
                <span className="text-[var(--text-secondary)]">
                  {snapshotA ? formatBibleSyncScopeSummary(snapshotA.payload) : "未記録"}
                </span>
              </div>
              {snapshotA && (
                <button
                  type="button"
                  data-testid="bible-sync-recall-a-btn"
                  onClick={() => {
                    applyScopePayloadSafely(snapshotA.payload, true);
                    pushPresetFeedback("ok", "比較案Aの送信範囲を適用しました。");
                  }}
                  className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                >
                  呼出
                </button>
              )}
            </div>
            <div className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[10px]">
              <div className="min-w-0">
                <strong className="text-[var(--tone-amber-fg)]">案B</strong>{" "}
                <span className="text-[var(--text-secondary)]">
                  {snapshotB ? formatBibleSyncScopeSummary(snapshotB.payload) : "未記録"}
                </span>
              </div>
              {snapshotB && (
                <button
                  type="button"
                  data-testid="bible-sync-recall-b-btn"
                  onClick={() => {
                    applyScopePayloadSafely(snapshotB.payload, true);
                    pushPresetFeedback("ok", "比較案Bの送信範囲を適用しました。");
                  }}
                  className="shrink-0 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
                >
                  呼出
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {scopesOpen && (
        <div
          data-testid="bible-sync-scopes-drawer"
          className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-1 flex-wrap items-center gap-1.5">
              <input
                type="text"
                data-testid="bible-sync-scope-name-input"
                aria-label="新しい送信スコープ名"
                maxLength={MAX_BIBLE_SYNC_NAME_LEN}
                value={scopeName}
                onChange={(e) => setScopeName(e.target.value)}
                placeholder="スコープ名（例: 作画チーム向け）"
                className="h-[24px] w-52 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
              <input
                type="text"
                data-testid="bible-sync-scope-memo-input"
                aria-label="送信スコープのメモ"
                maxLength={MAX_BIBLE_SYNC_MEMO_LEN}
                value={scopeMemo}
                onChange={(e) => setScopeMemo(e.target.value)}
                placeholder="用途メモ（任意・対象工程や注意点）"
                className="h-[24px] min-w-[180px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
              <button
                type="button"
                data-testid="bible-sync-scope-save-btn"
                onClick={handleSaveScope}
                className="h-[24px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                現在の範囲を保存
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5">
                <Search className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  data-testid="bible-sync-scope-search-input"
                  aria-label="送信スコープを検索"
                  value={scopeSearch}
                  onChange={(e) => setScopeSearch(e.target.value)}
                  placeholder="スコープ名・メモで検索"
                  className="h-[22px] w-40 bg-transparent text-[10px] text-[var(--text-primary)] outline-none"
                />
              </div>
              <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]">
                {filteredScopes.length} / {scopes.length} 件
              </span>
            </div>
          </div>

          {filteredScopes.length === 0 ? (
            <p className="py-1 text-center text-[10px] text-[var(--text-secondary)]">
              該当する送信スコープはありません。
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
              {filteredScopes.map((scope) => (
                <div
                  key={scope.id}
                  data-testid="bible-sync-scope-card"
                  className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        aria-label={`${scope.name}を先頭固定`}
                        onClick={() => handleToggleScopeFavorite(scope.id)}
                        className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] hover:bg-[var(--bg-hover)] ${
                          scope.favorite
                            ? "text-[var(--tone-amber-fg)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        <Star
                          className="h-2.5 w-2.5"
                          fill={scope.favorite ? "currentColor" : "none"}
                        />
                      </button>
                      <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                        {scope.name}
                      </span>
                      {scope.builtIn && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                          既定
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          applyScopePayloadSafely(scope.payload, true);
                          pushPresetFeedback("ok", `「${scope.name}」の送信範囲を適用しました。`);
                        }}
                        className="h-[18px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        適用
                      </button>
                      <button
                        type="button"
                        aria-label={`${scope.name}を削除`}
                        disabled={scope.builtIn}
                        onClick={() => handleDeleteScope(scope.id)}
                        className="flex h-[18px] w-[18px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-[var(--text-secondary)]">
                    {formatBibleSyncScopeSummary(scope.payload)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {shareOpen && (
        <div
          data-testid="bible-sync-share-drawer"
          className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                <Share2 className="h-3 w-3 text-[var(--accent-focus)]" />
                外部連携台帳の書出・共有パック読込
              </span>
              <div className="flex items-center gap-0.5">
                {(["markdown", "csv", "json"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    data-testid={`bible-sync-share-format-${fmt}`}
                    onClick={() => {
                      setShareFormat(fmt);
                      handleExportLedger(fmt);
                    }}
                    className={`h-[20px] rounded-[2px] border px-2 text-[10px] font-medium ${
                      shareFormat === fmt
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {fmt === "markdown" ? "Markdown" : fmt === "csv" ? "CSV" : "JSON"}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>重複時の扱い</span>
                <select
                  data-testid="bible-sync-import-policy-select"
                  value={importPolicy}
                  onChange={(e) => setImportPolicy(e.target.value as BibleSyncImportPolicy)}
                  className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名保存</option>
                </select>
              </label>
              <button
                type="button"
                data-testid="bible-sync-share-export-btn"
                onClick={() => handleExportLedger()}
                className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3 w-3" />
                <span>書出</span>
              </button>
              <button
                type="button"
                data-testid="bible-sync-share-copy-btn"
                onClick={handleCopyShareText}
                className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3 w-3" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                data-testid="bible-sync-share-download-btn"
                onClick={handleDownloadShareFile}
                className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <FileDown className="h-3 w-3" />
                <span>保存</span>
              </button>
              <button
                type="button"
                data-testid="bible-sync-share-import-btn"
                onClick={handleImportScopePack}
                className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-3 w-3" />
                <span>読込</span>
              </button>
            </div>
          </div>

          <textarea
            data-testid="bible-sync-share-textarea"
            rows={4}
            value={shareText}
            onChange={(e) => setShareText(e.target.value)}
            placeholder="ここに外部連携台帳・共有パックが表示されます。JSON を貼り付けて「読込」で復元できます。"
            className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1.5 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
          />
        </div>
      )}

      {/* メイン 2 カラム（幅 1366px 以上でも横はみ出し 0px） */}
      <div className="grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-2">
        {/* セクション 1: 場面の有効設定・採用版（外部連携ツールと同一結果） */}
        <section
          aria-label="有効な設定と採用版"
          className="flex min-w-0 flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
              1. 有効な設定と採用版（外部の道具と同一結果）
            </h2>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={showInternalInContext}
                onChange={(e) => setShowInternalInContext(e.target.checked)}
              />
              <span>内部メモも表示する</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex min-w-[160px] flex-1 items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5">
              <Search className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
              <input
                type="text"
                data-testid="bible-sync-entry-search-input"
                aria-label="設定資料を検索"
                value={entrySearch}
                onChange={(e) => setEntrySearch(e.target.value)}
                placeholder="タイトル・要点で検索"
                className="h-[22px] min-w-0 flex-1 bg-transparent text-[10px] text-[var(--text-primary)] outline-none"
              />
            </div>
            <select
              data-testid="bible-sync-visibility-filter-select"
              aria-label="公開区分で絞り込み"
              value={visibilityFilter}
              onChange={(e) => setVisibilityFilter(e.target.value as BibleSyncVisibilityFilter)}
              className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)]"
            >
              <option value="all">すべて</option>
              <option value="public">{BIBLE_VISIBILITY_LABEL_JA.public}</option>
              <option value="internal">{BIBLE_VISIBILITY_LABEL_JA.internal}</option>
              <option value="restricted">{BIBLE_VISIBILITY_LABEL_JA.restricted}</option>
            </select>
            <span
              data-testid="bible-sync-entry-filter-count"
              className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {filteredEntries.length} / {effectiveContext.entries.length} 件
            </span>
            {(entrySearch || visibilityFilter !== "all") && (
              <button
                type="button"
                data-testid="bible-sync-entry-filter-clear-btn"
                onClick={() => {
                  setEntrySearch("");
                  setVisibilityFilter("all");
                }}
                className="h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                クリア
              </button>
            )}
          </div>
          {effectiveContext.entries.length === 0 ? (
            <p className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-[11px] text-[var(--text-secondary)]">
              この範囲で公開可能な設定資料はまだありません。設定資料タブから登録してください。
            </p>
          ) : filteredEntries.length === 0 ? (
            <p className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-[11px] text-[var(--text-secondary)]">
              検索条件・公開区分に一致する設定資料はありません。
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {filteredEntries.map((entry) => (
                <div
                  key={entry.entryId}
                  data-testid="bible-sync-entry-row"
                  className="flex flex-col gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onJumpToArticle?.(entry.entryId)}
                        className="font-semibold text-[var(--text-primary)] hover:underline"
                      >
                        {entry.title}
                      </button>
                      {entry.disambiguationTag && (
                        <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                          {entry.disambiguationTag}
                        </span>
                      )}
                      <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--text-primary)]">
                        採用版 v{entry.adoptedVersionNumber}
                      </span>
                      <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {entry.adoptionSourceLabelJa}
                      </span>
                      {entry.pinned && (
                        <span className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
                          <Lock className="h-2.5 w-2.5" />
                          <span>承認固定</span>
                        </span>
                      )}
                    </div>
                    <select
                      aria-label={`${entry.title}の公開範囲`}
                      value={entry.visibility}
                      onChange={(e) =>
                        bibleSyncActions.setEntryVisibility(
                          entry.entryId,
                          e.target.value as BibleVisibility,
                        )
                      }
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                    >
                      <option value="public">{BIBLE_VISIBILITY_LABEL_JA.public}</option>
                      <option value="internal">{BIBLE_VISIBILITY_LABEL_JA.internal}</option>
                      <option value="restricted">{BIBLE_VISIBILITY_LABEL_JA.restricted}</option>
                    </select>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    {entry.summary || "（要点未入力）"}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* セクション 2: 外部送信の範囲選択（既定オフ・送信前プレビュー） */}
        <section
          aria-label="外部送信の範囲選択"
          className="flex min-w-0 flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
              2. 外部送信の範囲選択（既定オフ・自動送信なし）
            </h2>
            <button
              type="button"
              onClick={() => bibleSyncActions.clearExternalSelection()}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              すべて解除
            </button>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={syncState.includeInternalNotes}
              onChange={(e) => bibleSyncActions.setIncludeInternalNotes(e.target.checked)}
            />
            <span>選択済みの内部メモを送信確認に含める（未公開・制限と別作品は常に除外）</span>
          </label>
          <div className="flex flex-col gap-1.5">
            {allEntries.map((entry) => {
              const inScope = isEntryInActiveScope(entry, context);
              const vis = resolveVisibilityForEntry(entry.entryId, syncState.visibilityByEntryId);
              const blockedReason = !inScope
                ? "別作品の資料のため送信不可"
                : vis === "restricted"
                  ? "未公開・制限設定のため送信不可"
                  : vis === "internal" && !syncState.includeInternalNotes
                    ? "内部メモ除外中"
                    : null;
              const checked =
                blockedReason === null &&
                syncState.selectedExternalEntryIds.includes(entry.entryId);
              return (
                <label
                  key={entry.entryId}
                  className={`flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11px] ${
                    blockedReason ? "opacity-75" : "cursor-pointer hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={blockedReason !== null}
                      onChange={() =>
                        bibleSyncActions.toggleExternalSelection(
                          entry.entryId,
                          blockedReason === null,
                        )
                      }
                    />
                    <span className="font-medium text-[var(--text-primary)]">{entry.title}</span>
                  </span>
                  <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">
                    {blockedReason ?? BIBLE_VISIBILITY_LABEL_JA[vis]}
                  </span>
                </label>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              data-testid="bible-sync-preview-send-btn"
              onClick={handlePreviewExternalSend}
              className="inline-flex items-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
            >
              <Send className="h-3.5 w-3.5" />
              <span>送信内容を確認する（送信は実行しない）</span>
            </button>
          </div>
          {previewError && (
            <div
              data-testid="bible-sync-send-error"
              role="alert"
              className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
            >
              {previewError}
            </div>
          )}
          {previewResult && (
            <div
              data-testid="bible-sync-send-preview"
              className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[11px]"
            >
              <div className="font-semibold text-[var(--text-primary)]">
                送信候補 {previewResult.outgoingEntries.length} 件 ／ 除外{" "}
                {previewResult.excludedItems.length} 件（まだ外部へ送信していません）
              </div>
              {previewResult.outgoingEntries.length > 0 && (
                <div className="text-[var(--text-primary)]">
                  対象:{" "}
                  {previewResult.outgoingEntries
                    .map((e) => `${e.title}（v${e.adoptedVersionNumber}）`)
                    .join("、")}
                </div>
              )}
              {previewResult.excludedItems.length > 0 && (
                <div className="text-[var(--text-secondary)]">
                  除外:{" "}
                  {previewResult.excludedItems.map((e) => `${e.title}（${e.labelJa}）`).join("、")}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* セクション 3: 変更提案キュー（差分確認・採用・却下・取り消し・競合再確認） */}
      <section
        aria-label="変更提案キュー"
        className="flex min-w-0 flex-col gap-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
            3. 変更提案キュー（差分確認・採用・却下・取り消し・競合再確認）
          </h2>
          <span className="text-[11px] text-[var(--text-secondary)]">
            同じ内容の再送は自動で重複を防ぎ、人の先行編集は自動上書きせず停止します
          </span>
        </div>

        {/* 提案登録バー（動作確認・手元下書き兼用） */}
        <div className="flex flex-wrap items-end gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
          <label className="flex min-w-[140px] flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
            <span>対象の設定</span>
            <select
              aria-label="提案対象の設定"
              value={activeDraftTarget?.entryId ?? ""}
              onChange={(e) => setDraftEntryId(e.target.value)}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
            >
              {effectiveContext.entries.map((e) => (
                <option key={e.entryId} value={e.entryId}>
                  {e.title}（v{e.adoptedVersionNumber}）
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
            <span>変更後の要点（提案内容）</span>
            <input
              type="text"
              data-testid="bible-sync-proposal-summary-input"
              value={draftSummary}
              onChange={(e) => setDraftSummary(e.target.value)}
              placeholder="例: 第2話から麦わら帽子を追加する候補"
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
            />
          </label>
          <label className="flex min-w-[160px] flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
            <span>変更理由</span>
            <input
              type="text"
              value={draftReason}
              onChange={(e) => setDraftReason(e.target.value)}
              placeholder="例: 屋外カット向け"
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
            />
          </label>
          <button
            type="button"
            data-testid="bible-sync-add-proposal-btn"
            onClick={handleQueueProposal}
            className="rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
          >
            確認待ちへ追加
          </button>
          <button
            type="button"
            data-testid="bible-sync-simulate-conflict-btn"
            onClick={handleSimulateConflict}
            className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            競合検出を試す
          </button>
        </div>

        {/* 提案一覧 */}
        {syncState.proposals.length === 0 ? (
          <p className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-[11px] text-[var(--text-secondary)]">
            届いている変更提案はありません。外部の道具からの変更候補はすべてここに「確認待ち」として表示されます。
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {syncState.proposals.map((proposal) => (
              <article
                key={proposal.proposalId}
                data-testid="bible-sync-proposal-card"
                className="flex flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${
                        proposal.status === "conflicted"
                          ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                          : proposal.status === "pending"
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {proposal.status === "conflicted" && <ShieldAlert className="h-3 w-3" />}
                      {proposal.status === "applied" && <CheckCircle2 className="h-3 w-3" />}
                      <span>{BIBLE_PROPOSAL_STATUS_LABEL_JA[proposal.status]}</span>
                    </span>
                    <span className="font-semibold text-[var(--text-primary)]">
                      {proposal.targetTitle}
                    </span>
                    <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                      {BIBLE_PROPOSAL_OP_LABEL_JA[proposal.operation]}
                    </span>
                    <span className="text-[10px] text-[var(--text-secondary)]">
                      提案元: {proposal.sourceLabel} ／ 理由: {proposal.reason}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {proposal.status === "pending" && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleDecision(proposal, "apply")}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          <span>採用</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDecision(proposal, "reject")}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <XCircle className="h-3 w-3" />
                          <span>却下</span>
                        </button>
                      </>
                    )}
                    {proposal.status === "conflicted" && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleDecision(proposal, "rebase_accept")}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>最新内容で再確認</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDecision(proposal, "reject")}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <XCircle className="h-3 w-3" />
                          <span>却下</span>
                        </button>
                      </>
                    )}
                    {proposal.status === "applied" && (
                      <button
                        type="button"
                        onClick={() => handleDecision(proposal, "undo")}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Undo2 className="h-3 w-3" />
                        <span>取り消す</span>
                      </button>
                    )}
                  </div>
                </div>

                {proposal.conflictDetail && (
                  <div className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]">
                    {proposal.conflictDetail}
                  </div>
                )}

                {proposal.diffFields.length > 0 && (
                  <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[11px]">
                    {proposal.diffFields.map((diff) => (
                      <div key={diff.field} className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {diff.labelJa}:
                        </span>
                        <span className="text-[var(--text-secondary)]">
                          {diff.before || "（空）"}
                        </span>
                        <ArrowRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                        <span className="font-semibold text-[var(--text-primary)]">
                          {diff.after || "（空）"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
