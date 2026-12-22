import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  EyeOff,
  GitPullRequest,
  Lock,
  RefreshCw,
  Send,
  ShieldAlert,
  Undo2,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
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
      sourceLabel: "外部連携 / CLI・MCP",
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
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-[var(--bg-app)] p-3 text-[12px] text-[var(--text-primary)]"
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

      {/* メイン 2 カラム（幅 1366px 以上でも横はみ出し 0px） */}
      <div className="grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-2">
        {/* セクション 1: 場面の有効設定・採用版（CLI / MCP と同一） */}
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
          {effectiveContext.entries.length === 0 ? (
            <p className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-[11px] text-[var(--text-secondary)]">
              この範囲で公開可能な設定資料はまだありません。設定資料タブから登録してください。
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {effectiveContext.entries.map((entry) => (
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

        {/* セクション 3: 外部送信の範囲選択（既定オフ・送信前プレビュー） */}
        <section
          aria-label="外部送信の範囲選択"
          className="flex min-w-0 flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
              3. 外部送信の範囲選択（既定オフ・自動送信なし）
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

      {/* セクション 2: 変更提案キュー（差分確認・採用・却下・取り消し・競合再確認） */}
      <section
        aria-label="変更提案キュー"
        className="flex min-w-0 flex-col gap-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
            2. 変更提案キュー（差分確認・採用・却下・取り消し・競合再確認）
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
