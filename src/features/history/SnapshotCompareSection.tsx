import { ArrowLeftRight, Camera, Check, Clock, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { HISTORY_WORKSPACE_META, type HistoryWorkspaceKind } from "./historyStore";
import {
  buildDefaultSnapshotName,
  computeSnapshotDiffSummary,
  formatSnapshotDurationSec,
  formatSnapshotTimestamp,
  type ProjectSnapshotPayload,
  type ProjectSnapshotRecord,
} from "./snapshotCompareEngine";
import {
  type CompareSlotId,
  type SnapshotCompareStore,
  useSnapshotCompareState,
} from "./snapshotCompareStore";

export interface SnapshotCompareSectionProps {
  store: SnapshotCompareStore;
  activeWorkspace: HistoryWorkspaceKind;
  getCurrentPayload: () => ProjectSnapshotPayload;
  onRestoreSnapshot?: (
    record: ProjectSnapshotRecord,
    reason: "restore" | "ab_compare",
    slot?: CompareSlotId,
  ) => void;
}

function SnapshotWorkspaceTag({ workspace }: { workspace: HistoryWorkspaceKind }) {
  const meta = HISTORY_WORKSPACE_META[workspace];
  return (
    <span
      data-snapshot-workspace={workspace}
      className="inline-flex h-[16px] shrink-0 items-center rounded-[2px] border px-1 text-[9px] font-semibold leading-none tracking-[0.02em] whitespace-nowrap"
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

export function SnapshotCompareSection({
  store,
  activeWorkspace,
  getCurrentPayload,
  onRestoreSnapshot,
}: SnapshotCompareSectionProps) {
  const state = useSnapshotCompareState(store);

  const [nameDraft, setNameDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editNameDraft, setEditNameDraft] = useState("");
  const [editNoteDraft, setEditNoteDraft] = useState("");

  const suggestedName = useMemo(
    () => buildDefaultSnapshotName(state.snapshots.length),
    [state.snapshots.length],
  );

  const slotASnapshot = useMemo(
    () => (state.slotAId ? (state.snapshots.find((s) => s.id === state.slotAId) ?? null) : null),
    [state.slotAId, state.snapshots],
  );
  const slotBSnapshot = useMemo(
    () => (state.slotBId ? (state.snapshots.find((s) => s.id === state.slotBId) ?? null) : null),
    [state.slotBId, state.snapshots],
  );

  const diffBullets = useMemo(() => {
    if (!slotASnapshot || !slotBSnapshot) {
      return null;
    }
    return computeSnapshotDiffSummary(slotASnapshot, slotBSnapshot);
  }, [slotASnapshot, slotBSnapshot]);

  const handleCapture = () => {
    const payload = getCurrentPayload();
    store.captureSnapshot(nameDraft, noteDraft, activeWorkspace, payload);
    setNameDraft("");
    setNoteDraft("");
  };

  const handleRestore = (id: string) => {
    const restored = store.markRestored(id);
    if (restored) {
      onRestoreSnapshot?.(restored, "restore");
    }
  };

  const handleToggleAB = () => {
    const toggled = store.toggleActiveCompareSlot();
    if (toggled) {
      onRestoreSnapshot?.(toggled.snapshot, "ab_compare", toggled.slot);
    }
  };

  const handleStartEdit = (record: ProjectSnapshotRecord) => {
    setEditingId(record.id);
    setEditNameDraft(record.name);
    setEditNoteDraft(record.note);
  };

  const handleSaveEdit = () => {
    if (!editingId) return;
    const updated = store.renameSnapshot(editingId, editNameDraft, editNoteDraft);
    if (updated) {
      setEditingId(null);
      setEditNameDraft("");
      setEditNoteDraft("");
    }
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditNameDraft("");
    setEditNoteDraft("");
  };

  const handleDelete = (id: string) => {
    if (editingId === id) {
      handleCancelEdit();
    }
    store.deleteSnapshot(id);
  };

  const canToggleAB = Boolean(slotASnapshot || slotBSnapshot);

  return (
    <div
      data-testid="snapshot-compare-section"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-panel)]"
    >
      {/* Quick Capture Form */}
      <div
        data-testid="snapshot-capture-form"
        className="shrink-0 space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-canvas)]/70 p-2"
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5 text-[10px] font-semibold tracking-[0.02em] text-[var(--text-secondary)]">
            <Camera className="h-3 w-3 shrink-0 text-[var(--status-ok)]" strokeWidth={1.8} />
            <span className="truncate">節目のスナップショットを保存</span>
          </div>
          <SnapshotWorkspaceTag workspace={activeWorkspace} />
        </div>

        <input
          type="text"
          data-testid="snapshot-name-input"
          value={nameDraft}
          onChange={(e) => setNameDraft(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              handleCapture();
            } else if (e.key === "Escape") {
              setNameDraft("");
            }
          }}
          placeholder={`スナップショット名（例: ${suggestedName}）`}
          aria-label="スナップショット名"
          className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
        />

        <input
          type="text"
          data-testid="snapshot-note-input"
          value={noteDraft}
          onChange={(e) => setNoteDraft(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              handleCapture();
            } else if (e.key === "Escape") {
              setNoteDraft("");
            }
          }}
          placeholder="メモ（任意: 例 暖色トーン・書き出し前）"
          aria-label="スナップショットメモ"
          className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
        />

        <button
          type="button"
          data-testid="snapshot-capture-button"
          onClick={handleCapture}
          className="flex h-[26px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[11px] font-semibold whitespace-nowrap text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-active)]"
        >
          <Camera className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.8} />
          <span>現在の状態を保存</span>
        </button>

        {state.storageWarning && (
          <div
            data-testid="snapshot-storage-warning"
            role="status"
            className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--tone-amber-fg)]"
          >
            {state.storageWarning}
          </div>
        )}
      </div>

      {/* A/B One-Click Compare Bar & Diff Summary */}
      <div
        data-testid="snapshot-ab-compare-bar"
        className="shrink-0 space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)]/80 p-2"
      >
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-[10px] font-semibold tracking-[0.02em] text-[var(--text-secondary)]">
            A/B 比較バー
          </span>
          {state.activeSlot && (
            <span
              data-testid="snapshot-active-slot-badge"
              className="rounded-[2px] border border-[var(--accent-focus)]/70 bg-[var(--accent-tint)] px-1.5 py-0.5 text-[9px] font-semibold leading-none whitespace-nowrap text-[var(--text-primary)]"
            >
              表示中: 案 {state.activeSlot}
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <div
            data-testid="snapshot-slot-a-pill"
            data-active={state.activeSlot === "A" ? "true" : "false"}
            className={`flex min-w-0 items-center justify-between gap-1 rounded-[2px] border px-1.5 py-1 text-[10px] ${
              state.activeSlot === "A"
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            <div className="flex min-w-0 items-center gap-1">
              <span className="inline-flex h-[15px] shrink-0 items-center rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 text-[9px] font-bold text-[var(--tone-blue-fg)]">
                案 A
              </span>
              <span className="min-w-0 truncate font-medium">
                {slotASnapshot ? slotASnapshot.name : "未選択"}
              </span>
            </div>
            {slotASnapshot && (
              <button
                type="button"
                onClick={() => store.setCompareSlotA(null)}
                aria-label="案Aのピンを解除"
                title="案Aのピンを解除"
                className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-2.5 w-2.5" strokeWidth={2} />
              </button>
            )}
          </div>

          <div
            data-testid="snapshot-slot-b-pill"
            data-active={state.activeSlot === "B" ? "true" : "false"}
            className={`flex min-w-0 items-center justify-between gap-1 rounded-[2px] border px-1.5 py-1 text-[10px] ${
              state.activeSlot === "B"
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            <div className="flex min-w-0 items-center gap-1">
              <span className="inline-flex h-[15px] shrink-0 items-center rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 text-[9px] font-bold text-[var(--tone-amber-fg)]">
                案 B
              </span>
              <span className="min-w-0 truncate font-medium">
                {slotBSnapshot ? slotBSnapshot.name : "未選択"}
              </span>
            </div>
            {slotBSnapshot && (
              <button
                type="button"
                onClick={() => store.setCompareSlotB(null)}
                aria-label="案Bのピンを解除"
                title="案Bのピンを解除"
                className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-2.5 w-2.5" strokeWidth={2} />
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          data-testid="snapshot-ab-toggle-button"
          disabled={!canToggleAB}
          onClick={handleToggleAB}
          className="flex h-[24px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-semibold whitespace-nowrap text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ArrowLeftRight
            className="h-3 w-3 shrink-0 text-[var(--accent-focus)]"
            strokeWidth={1.8}
          />
          <span>A ↔ B 切替</span>
        </button>

        {diffBullets ? (
          <div
            data-testid="snapshot-diff-summary"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5"
          >
            <div className="mb-1 text-[9px] font-semibold tracking-[0.02em] text-[var(--text-secondary)]">
              差分サマリー（案 A → 案 B）
            </div>
            <ul className="m-0 list-none space-y-0.5 p-0 text-[10px] leading-snug text-[var(--text-primary)]">
              {diffBullets.map((bullet) => (
                <li key={bullet} className="flex items-start gap-1">
                  <span aria-hidden="true" className="text-[var(--accent-focus)]">
                    •
                  </span>
                  <span className="min-w-0 flex-1 break-words">{bullet}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-2 py-1 text-[10px] leading-snug text-[var(--text-muted)]">
            一覧から「案A」「案B」を指定すると差分サマリーとワンクリック切替が使えます。
          </div>
        )}
      </div>

      {/* Saved Snapshots List */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 py-1 text-[10px] text-[var(--text-secondary)]">
        <span className="font-semibold">保存済みスナップショット</span>
        <span
          data-testid="snapshot-compare-count"
          className="tabular-nums text-[var(--text-muted)]"
        >
          {state.snapshots.length} 件
        </span>
      </div>

      <ul
        data-testid="snapshot-compare-list"
        aria-label="保存済みスナップショット一覧"
        className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0"
      >
        {state.snapshots.length === 0 ? (
          <li className="px-3 py-5 text-center text-[10px] leading-relaxed text-[var(--text-muted)]">
            保存済みスナップショットはまだありません。
            <br />
            色調変更前や別構成の案を名前付きで残しておけます。
          </li>
        ) : (
          state.snapshots.map((snap) => {
            const isSlotA = state.slotAId === snap.id;
            const isSlotB = state.slotBId === snap.id;
            const isLastRestored = state.lastRestoredSnapshotId === snap.id;
            const isEditing = editingId === snap.id;

            return (
              <li
                key={snap.id}
                data-snapshot-record-id={snap.id}
                data-snapshot-restored={isLastRestored ? "true" : "false"}
                className={`space-y-1.5 border-b border-[var(--border-subtle)] px-2 py-2 transition-colors ${
                  isLastRestored
                    ? "border-l-2 border-l-[var(--accent-focus)] bg-[var(--accent-tint)]/70"
                    : "hover:bg-[var(--bg-hover)]/45"
                }`}
              >
                {isEditing ? (
                  <div data-testid="snapshot-inline-edit-form" className="space-y-1.5">
                    <input
                      type="text"
                      data-testid="snapshot-edit-name-input"
                      value={editNameDraft}
                      onChange={(e) => setEditNameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") {
                          handleSaveEdit();
                        } else if (e.key === "Escape") {
                          handleCancelEdit();
                        }
                      }}
                      aria-label="新しいスナップショット名"
                      className="h-[22px] w-full rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
                    />
                    <input
                      type="text"
                      data-testid="snapshot-edit-note-input"
                      value={editNoteDraft}
                      onChange={(e) => setEditNoteDraft(e.target.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") {
                          handleSaveEdit();
                        } else if (e.key === "Escape") {
                          handleCancelEdit();
                        }
                      }}
                      placeholder="メモ（任意）"
                      aria-label="新しいスナップショットメモ"
                      className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                    />
                    <div className="flex items-center justify-end gap-1">
                      <button
                        type="button"
                        data-testid="snapshot-edit-cancel-btn"
                        onClick={handleCancelEdit}
                        className="h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] whitespace-nowrap text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      >
                        キャンセル
                      </button>
                      <button
                        type="button"
                        data-testid="snapshot-edit-save-btn"
                        disabled={!editNameDraft.trim()}
                        onClick={handleSaveEdit}
                        className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold whitespace-nowrap text-[var(--text-primary)] hover:bg-[var(--bg-active)] disabled:opacity-40"
                      >
                        <Check className="h-2.5 w-2.5" strokeWidth={2} />
                        <span>保存</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Row 1: Workspace + Name + Timestamp */}
                    <div className="flex items-center gap-1.5">
                      <SnapshotWorkspaceTag workspace={snap.workspace} />
                      <span
                        data-testid="snapshot-record-name"
                        title={snap.name}
                        className="min-w-0 flex-1 truncate text-[11px] font-semibold text-[var(--text-primary)]"
                      >
                        {snap.name}
                      </span>
                      <span className="font-timecode inline-flex shrink-0 items-center gap-0.5 text-[9px] text-[var(--text-muted)]">
                        <Clock className="h-2.5 w-2.5 opacity-60" strokeWidth={1.6} />
                        <span>{formatSnapshotTimestamp(snap.createdAtIso)}</span>
                      </span>
                    </div>

                    {/* Row 2: Optional Note */}
                    {snap.note && (
                      <div
                        data-testid="snapshot-record-note"
                        className="break-words text-[10px] leading-snug text-[var(--text-secondary)]"
                      >
                        {snap.note}
                      </div>
                    )}

                    {/* Row 3: Compact Metrics Badges */}
                    <div className="flex flex-wrap items-center gap-1 text-[9px] tabular-nums text-[var(--text-muted)]">
                      <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 whitespace-nowrap">
                        レイヤー {snap.summary.layerCount}
                      </span>
                      <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 whitespace-nowrap">
                        クリップ {snap.summary.clipCount}
                      </span>
                      <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 whitespace-nowrap">
                        字幕 {snap.summary.subtitleCueCount}
                      </span>
                      {snap.summary.durationMs > 0 && (
                        <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 whitespace-nowrap">
                          {formatSnapshotDurationSec(snap.summary.durationMs)}
                        </span>
                      )}
                      {snap.summary.resolutionLabel !== "未設定" && (
                        <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 whitespace-nowrap">
                          {snap.summary.resolutionLabel}
                        </span>
                      )}
                    </div>

                    {/* Row 4: Action Buttons (compact, single-row, zero wrap/clip) */}
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="snapshot-restore-btn"
                        onClick={() => handleRestore(snap.id)}
                        title={`「${snap.name}」の状態へ復元`}
                        className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium whitespace-nowrap text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                      >
                        <RotateCcw
                          className="h-2.5 w-2.5 text-[var(--status-ok)]"
                          strokeWidth={1.8}
                        />
                        <span>復元</span>
                      </button>

                      <button
                        type="button"
                        data-testid="snapshot-pin-a-btn"
                        aria-pressed={isSlotA}
                        onClick={() => store.setCompareSlotA(isSlotA ? null : snap.id)}
                        title={isSlotA ? "案Aの指定を解除" : "案Aとして比較に固定"}
                        className={`inline-flex h-[22px] shrink-0 items-center rounded-[2px] border px-1.5 text-[10px] font-semibold whitespace-nowrap transition-colors ${
                          isSlotA
                            ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--tone-blue-border)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        案A
                      </button>

                      <button
                        type="button"
                        data-testid="snapshot-pin-b-btn"
                        aria-pressed={isSlotB}
                        onClick={() => store.setCompareSlotB(isSlotB ? null : snap.id)}
                        title={isSlotB ? "案Bの指定を解除" : "案Bとして比較に固定"}
                        className={`inline-flex h-[22px] shrink-0 items-center rounded-[2px] border px-1.5 text-[10px] font-semibold whitespace-nowrap transition-colors ${
                          isSlotB
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--tone-amber-border)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        案B
                      </button>

                      <button
                        type="button"
                        data-testid="snapshot-rename-btn"
                        onClick={() => handleStartEdit(snap)}
                        title="名前・メモを変更"
                        className="inline-flex h-[22px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] whitespace-nowrap text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Pencil className="h-2.5 w-2.5" strokeWidth={1.7} />
                        <span>名前変更</span>
                      </button>

                      <button
                        type="button"
                        data-testid="snapshot-delete-btn"
                        onClick={() => handleDelete(snap.id)}
                        title="このスナップショットを削除"
                        aria-label={`スナップショット ${snap.name} を削除`}
                        className="ml-auto inline-flex h-[22px] shrink-0 items-center gap-0.5 rounded-[2px] border border-transparent px-1.5 text-[10px] whitespace-nowrap text-[var(--text-muted)] transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" strokeWidth={1.7} />
                        <span>削除</span>
                      </button>
                    </div>
                  </>
                )}
              </li>
            );
          })
        )}
      </ul>
    </div>
  );
}
