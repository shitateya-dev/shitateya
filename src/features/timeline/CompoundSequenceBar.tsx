import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  Copy,
  CopyPlus,
  Film,
  FolderOpen,
  Layers,
  Link2,
  Pencil,
  Plus,
  Smartphone,
  Trash2,
  Ungroup,
  Unlink,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  type CompoundUsageSummary,
  compoundSequenceStoreActions,
  getActiveEditableContext,
  getCompoundUsageSummary,
  type ProjectSequenceSpec,
  type ProjectSequencesState,
  SEQUENCE_PRESETS,
  type SequenceClipRef,
  type SequencePresetId,
  useCompoundSequenceState,
} from "./compoundSequenceStore";

export interface CompoundSequenceBarProps {
  /** 外部制御するシーケンス状態（省略時は compoundSequenceStore の状態を使用） */
  state?: ProjectSequencesState;
  /** 現在タイムラインで選択されているクリップ一覧 */
  selectedClips?: readonly SequenceClipRef[];
  /** 単一選択中の複合クリップ ID（未選択時は null） */
  selectedCompoundClipId?: string | null;
  /** 単一選択中の複合クリッププロキシインスタンス情報 */
  selectedProxyClip?: { trackId: string; clipId: string; compoundId: string } | null;
  /** 選択中または編集中の複合クリップの使用箇所・影響話サマリー */
  compoundUsageSummary?: CompoundUsageSummary | null;
  /** 循環参照などのエラー通知メッセージ */
  compoundErrorMessage?: string | null;
  onDismissCompoundError?: () => void;
  /** プリセットドロップダウンの初期開閉（SSR 確認やストーリー向け） */
  initialPresetMenuOpen?: boolean;
  onSwitchSequence?: (sequenceId: string) => void;
  onCreateSequence?: (presetId: SequencePresetId) => void;
  onDuplicateSequence?: (sequenceId: string) => void;
  onRenameSequence?: (sequenceId: string, nextName: string) => void;
  onDeleteSequence?: (sequenceId: string) => void;
  onReframeToShort?: (sourceSequenceId: string) => void;
  onOpenTimelineInterchange?: (triggerEl: HTMLElement | null) => void;
  onCreateCompoundClip?: (selectedClips: readonly SequenceClipRef[]) => void;
  onOpenCompoundClip?: (compoundId: string) => void;
  onDecomposeCompoundClip?: (compoundId: string) => void;
  onPlaceLinkedCompound?: (compoundId: string) => void;
  onDuplicateIndependentCompound?: (compoundId: string, sourceClipId?: string) => void;
  onUnlinkCompoundInstance?: (trackId: string, clipId: string) => void;
  onExitCompoundClip?: () => void;
  onExitToBreadcrumbDepth?: (depth: number) => void;
}

function getAspectBadgeTone(presetId: SequencePresetId): string {
  switch (presetId) {
    case "vertical_9_16":
      return "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]";
    case "square_1_1":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "uhd_4k_16_9":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    case "landscape_16_9":
      return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
  }
}

function formatResolutionLabel(seq: Pick<ProjectSequenceSpec, "width" | "height">): string {
  return `${seq.width}×${seq.height}`;
}

export function CompoundSequenceBar({
  state: externalState,
  selectedClips = [],
  selectedCompoundClipId = null,
  selectedProxyClip = null,
  compoundUsageSummary = null,
  compoundErrorMessage = null,
  onDismissCompoundError,
  initialPresetMenuOpen = false,
  onSwitchSequence,
  onCreateSequence,
  onDuplicateSequence,
  onRenameSequence,
  onDeleteSequence,
  onReframeToShort,
  onOpenTimelineInterchange,
  onCreateCompoundClip,
  onOpenCompoundClip,
  onDecomposeCompoundClip,
  onPlaceLinkedCompound,
  onDuplicateIndependentCompound,
  onUnlinkCompoundInstance,
  onExitCompoundClip,
  onExitToBreadcrumbDepth,
}: CompoundSequenceBarProps) {
  const storeState = useCompoundSequenceState();
  const state = externalState ?? storeState;
  const context = getActiveEditableContext(state);
  const activeSequence = context.sequence;
  const isInsideCompound = context.depth > 0;

  const [presetMenuOpen, setPresetMenuOpen] = useState(initialPresetMenuOpen);
  const [presetMenuOffsetLeft, setPresetMenuOffsetLeft] = useState<number>(0);
  const [renamingSequenceId, setRenamingSequenceId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const renameCancelRef = useRef(false);
  const renameCommittedRef = useRef(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const presetMenuWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (renamingSequenceId) {
      renameInputRef.current?.focus();
    }
  }, [renamingSequenceId]);

  // アクティブシーケンス切替時は進行中の名称変更ドラフトを破棄する
  const prevActiveSequenceIdRef = useRef(activeSequence.id);
  useEffect(() => {
    if (prevActiveSequenceIdRef.current !== activeSequence.id) {
      prevActiveSequenceIdRef.current = activeSequence.id;
      renameCancelRef.current = true;
      renameCommittedRef.current = false;
      setRenamingSequenceId(null);
      setRenameDraft("");
      setPresetMenuOpen(false);
    }
  }, [activeSequence.id]);

  // プリセットメニュー展開中は Esc（LIFO 先取り）・外側クリック（capture 段階）・画面幅クランプを適用する
  useEffect(() => {
    if (!presetMenuOpen) return;
    const updateMenuOffset = () => {
      const wrap = presetMenuWrapRef.current;
      if (!wrap || typeof window === "undefined") return;
      const vw = window.innerWidth || 0;
      if (vw <= 0) return;
      const rect = wrap.getBoundingClientRect();
      const menuW = Math.min(290, vw - 16);
      const minLeft = 8;
      const maxLeft = Math.max(minLeft, vw - menuW - 8);
      const clampedViewportLeft = Math.max(minLeft, Math.min(maxLeft, rect.left));
      setPresetMenuOffsetLeft(Math.round(clampedViewportLeft - rect.left));
    };
    updateMenuOffset();
    const unregisterEscape = registerModalEscapeHandler(() => {
      setPresetMenuOpen(false);
    });
    const handlePointerDown = (event: PointerEvent) => {
      const wrap = presetMenuWrapRef.current;
      if (wrap && event.target instanceof Node && wrap.contains(event.target)) {
        return;
      }
      setPresetMenuOpen(false);
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("resize", updateMenuOffset);
    return () => {
      unregisterEscape();
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("resize", updateMenuOffset);
    };
  }, [presetMenuOpen]);

  const resolvedSelectedCompoundId =
    selectedProxyClip?.compoundId && activeSequence.compoundClips[selectedProxyClip.compoundId]
      ? selectedProxyClip.compoundId
      : selectedCompoundClipId && activeSequence.compoundClips[selectedCompoundClipId]
        ? selectedCompoundClipId
        : selectedClips.length === 1 && activeSequence.compoundClips[selectedClips[0].clipId]
          ? selectedClips[0].clipId
          : null;

  const activeUsageCompoundId = context.currentCompound?.id ?? resolvedSelectedCompoundId;
  const effectiveUsageSummary =
    compoundUsageSummary ??
    (activeUsageCompoundId ? getCompoundUsageSummary(activeSequence, activeUsageCompoundId) : null);

  const hasCompoundInSelection = selectedClips.some((ref) =>
    Boolean(activeSequence.compoundClips[ref.clipId]),
  );
  const canNestSelection =
    !isInsideCompound && !hasCompoundInSelection && selectedClips.length >= 2;
  const canDecompose = Boolean(resolvedSelectedCompoundId) || isInsideCompound;
  const decomposeTargetId = resolvedSelectedCompoundId ?? context.currentCompound?.id ?? null;

  const handlePlaceLinked = () => {
    if (!resolvedSelectedCompoundId) return;
    if (onPlaceLinkedCompound) {
      onPlaceLinkedCompound(resolvedSelectedCompoundId);
      return;
    }
    compoundSequenceStoreActions.placeCompoundReference(resolvedSelectedCompoundId);
  };

  const handleDuplicateIndependent = () => {
    if (!resolvedSelectedCompoundId) return;
    if (onDuplicateIndependentCompound) {
      onDuplicateIndependentCompound(resolvedSelectedCompoundId, selectedProxyClip?.clipId);
      return;
    }
    compoundSequenceStoreActions.duplicateCompoundIndependent(resolvedSelectedCompoundId, {
      sourceClipId: selectedProxyClip?.clipId,
    });
  };

  const handleUnlinkInstance = () => {
    if (!selectedProxyClip) return;
    if (onUnlinkCompoundInstance) {
      onUnlinkCompoundInstance(selectedProxyClip.trackId, selectedProxyClip.clipId);
      return;
    }
    compoundSequenceStoreActions.unlinkCompoundInstance(
      selectedProxyClip.trackId,
      selectedProxyClip.clipId,
    );
  };

  const handleSwitchSequence = (sequenceId: string) => {
    setPresetMenuOpen(false);
    if (onSwitchSequence) {
      onSwitchSequence(sequenceId);
      return;
    }
    compoundSequenceStoreActions.switchActiveSequence(sequenceId);
  };

  const handleCreateSequence = (presetId: SequencePresetId) => {
    setPresetMenuOpen(false);
    if (onCreateSequence) {
      onCreateSequence(presetId);
      return;
    }
    compoundSequenceStoreActions.createSequence({ presetId });
  };

  const handleDuplicateSequence = (sequenceId: string) => {
    if (onDuplicateSequence) {
      onDuplicateSequence(sequenceId);
      return;
    }
    compoundSequenceStoreActions.duplicateSequence(sequenceId);
  };

  const handleDeleteSequence = (sequenceId: string) => {
    if (onDeleteSequence) {
      onDeleteSequence(sequenceId);
      return;
    }
    compoundSequenceStoreActions.deleteSequence(sequenceId);
  };

  const handleStartRename = (seq: ProjectSequenceSpec) => {
    renameCancelRef.current = false;
    renameCommittedRef.current = false;
    setRenamingSequenceId(seq.id);
    setRenameDraft(seq.name);
  };

  const handleCancelRename = () => {
    renameCancelRef.current = true;
    renameCommittedRef.current = false;
    setRenamingSequenceId(null);
    setRenameDraft("");
  };

  const handleCommitRename = (rawOverride?: string) => {
    if (!renamingSequenceId) return;
    if (renameCancelRef.current || renameCommittedRef.current) {
      renameCancelRef.current = false;
      renameCommittedRef.current = false;
      setRenamingSequenceId(null);
      setRenameDraft("");
      return;
    }
    const targetId = renamingSequenceId;
    const targetSeq = state.sequences.find((s) => s.id === targetId);
    const trimmed = (rawOverride ?? renameDraft).trim();
    renameCommittedRef.current = true;
    setRenamingSequenceId(null);
    setRenameDraft("");
    if (trimmed && (!targetSeq || trimmed !== targetSeq.name)) {
      if (onRenameSequence) {
        onRenameSequence(targetId, trimmed);
      } else {
        compoundSequenceStoreActions.renameSequence(targetId, trimmed);
      }
    }
  };

  const handleReframeToShort = () => {
    setPresetMenuOpen(false);
    if (onReframeToShort) {
      onReframeToShort(activeSequence.id);
      return;
    }
    compoundSequenceStoreActions.reframeSequenceToVerticalShort(activeSequence.id);
  };

  const handleCreateCompound = () => {
    if (!canNestSelection) return;
    if (onCreateCompoundClip) {
      onCreateCompoundClip(selectedClips);
      return;
    }
    compoundSequenceStoreActions.nestClipsIntoCompound(selectedClips);
  };

  const handleOpenCompound = () => {
    if (!resolvedSelectedCompoundId) return;
    if (onOpenCompoundClip) {
      onOpenCompoundClip(resolvedSelectedCompoundId);
      return;
    }
    compoundSequenceStoreActions.openCompoundClip(resolvedSelectedCompoundId);
  };

  const handleDecomposeCompound = () => {
    if (!decomposeTargetId) return;
    if (onDecomposeCompoundClip) {
      onDecomposeCompoundClip(decomposeTargetId);
      return;
    }
    compoundSequenceStoreActions.decomposeCompoundClip(decomposeTargetId);
  };

  const handleExitCompound = () => {
    if (onExitCompoundClip) {
      onExitCompoundClip();
      return;
    }
    compoundSequenceStoreActions.exitCompoundClip();
  };

  const handleExitToDepth = (depth: number) => {
    if (onExitToBreadcrumbDepth) {
      onExitToBreadcrumbDepth(depth);
      return;
    }
    compoundSequenceStoreActions.exitToBreadcrumbDepth(depth);
  };

  return (
    <section
      data-testid="compound-sequence-bar"
      aria-label="シーケンスと複合クリップナビゲーション"
      className="relative flex flex-col border-b border-[var(--border-default)] bg-[var(--bg-subbar)] text-[11px] text-[var(--text-primary)] select-none"
    >
      {/* Top Row: DaVinci Resolve style Sequence Tabs + Quick Preset & 9:16 Reframe + Compound Actions */}
      <div className="flex min-h-[30px] flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2 py-1">
        {/* Left: Sequence Tabs & Add Preset Dropdown */}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
          <div
            role="tablist"
            aria-label="プロジェクト内シーケンス一覧"
            className="flex min-w-0 max-w-full items-center gap-1 overflow-x-auto"
          >
            {state.sequences.map((seq) => {
              const isActive = seq.id === activeSequence.id;
              const isRenaming = renamingSequenceId === seq.id;
              return (
                <div
                  key={seq.id}
                  data-testid={`sequence-tab-${seq.id}`}
                  data-active={isActive ? "true" : "false"}
                  className={`group flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 transition-colors ${
                    isActive
                      ? "border-[var(--accent-focus)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {isRenaming ? (
                    <input
                      ref={renameInputRef}
                      type="text"
                      value={renameDraft}
                      aria-label="シーケンス名を変更"
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onBlur={(event) => handleCommitRename(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (isImeComposingKeyEvent(event)) return;
                        if (event.key === "Enter") {
                          event.preventDefault();
                          event.stopPropagation();
                          handleCommitRename(event.currentTarget.value);
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          handleCancelRename();
                        }
                      }}
                      className="h-[18px] w-[112px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => handleSwitchSequence(seq.id)}
                      onDoubleClick={() => handleStartRename(seq)}
                      title={`${seq.name} (${seq.aspectLabel} / ${formatResolutionLabel(seq)} @ ${seq.fps}fps)`}
                      className="flex items-center gap-1.5 text-left"
                    >
                      <Film
                        className={`h-3 w-3 shrink-0 ${
                          isActive ? "text-[var(--accent-focus)]" : "text-[var(--text-muted)]"
                        }`}
                      />
                      <span className="max-w-[140px] truncate font-medium">{seq.name}</span>
                      <span
                        className={`rounded-[2px] border px-1 py-px text-[10px] font-semibold tracking-tight tabular-nums ${getAspectBadgeTone(seq.presetId)}`}
                      >
                        {seq.aspectLabel}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                        {formatResolutionLabel(seq)}
                      </span>
                    </button>
                  )}

                  {isActive && !isRenaming && (
                    <div className="ml-0.5 flex items-center gap-0.5 border-l border-[var(--border-subtle)] pl-1">
                      <button
                        type="button"
                        aria-label={`${seq.name} の名前を変更`}
                        title="シーケンス名を変更"
                        onClick={() => handleStartRename(seq)}
                        className="rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Pencil className="h-2.5 w-2.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`${seq.name} を複製`}
                        title="このシーケンスを複製"
                        onClick={() => handleDuplicateSequence(seq.id)}
                        className="rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Copy className="h-2.5 w-2.5" />
                      </button>
                      {state.sequences.length > 1 && (
                        <button
                          type="button"
                          aria-label={`${seq.name} を削除`}
                          title="このシーケンスを削除"
                          onClick={() => handleDeleteSequence(seq.id)}
                          className="rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Add Sequence Preset Dropdown Trigger */}
          <div ref={presetMenuWrapRef} className="relative shrink-0">
            <button
              type="button"
              data-testid="add-sequence-preset-btn"
              aria-expanded={presetMenuOpen}
              aria-haspopup="menu"
              onClick={() => setPresetMenuOpen((prev) => !prev)}
              title="プリセットから新しいシーケンスを追加"
              className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
            >
              <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>＋シーケンス追加</span>
              <ChevronDown className="h-2.5 w-2.5 text-[var(--text-muted)]" />
            </button>

            {/* Quick Preset Dropdown Menu (anchored to trigger & viewport-clamped horizontally) */}
            {presetMenuOpen && (
              <div
                role="menu"
                data-testid="sequence-preset-dropdown"
                aria-label="新規シーケンスプリセット"
                style={{ left: `${presetMenuOffsetLeft}px` }}
                className="absolute top-full z-30 mt-1 w-[min(290px,calc(100vw-1rem))] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-1 shadow-xl"
              >
                <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                  クイックシーケンスプリセット
                </div>
                {SEQUENCE_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    role="menuitem"
                    data-testid={`sequence-preset-option-${preset.id}`}
                    onClick={() => handleCreateSequence(preset.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-[2px] px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                        {preset.label}
                      </div>
                      <div className="truncate text-[10px] text-[var(--text-muted)]">
                        {preset.description}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${getAspectBadgeTone(preset.id)}`}
                    >
                      {preset.aspectLabel}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* One-click 16:9 -> 9:16 Vertical Short Reframe Button */}
          <button
            type="button"
            data-testid="reframe-vertical-short-btn"
            onClick={handleReframeToShort}
            title="現在のシーケンスを 9:16 縦型ショート (1080×1920) へ自動リフレーム複製"
            className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-2 text-[10px] font-medium text-[var(--tone-purple-fg)] hover:bg-[var(--tone-purple-bg-hover)]"
          >
            <Smartphone className="h-3 w-3 text-[var(--tone-purple-icon)]" />
            <span>9:16 ショート複製</span>
          </button>

          {onOpenTimelineInterchange && (
            <button
              type="button"
              data-testid="open-timeline-interchange-btn"
              onClick={(event) => onOpenTimelineInterchange(event.currentTarget)}
              title="CMX 3600 EDL・FCPXML 1.11 の書き出し／検証付き取込／差分確認スタジオを開く"
              className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2 text-[10px] font-medium text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)]"
            >
              <ArrowLeftRight className="h-3 w-3 shrink-0" />
              <span>EDL/FCPXML 交換</span>
            </button>
          )}
        </div>

        {/* Right: Compound Clip Actions (Nest / Open / Decompose) */}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="nest-compound-clip-btn"
            disabled={!canNestSelection}
            onClick={handleCreateCompound}
            title={
              canNestSelection
                ? `選択中の ${selectedClips.length} クリップを 1 本の複合クリップへネスト化`
                : "2 つ以上のクリップを選択すると複合クリップ化（ネスト）できます"
            }
            className={`flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-100 ${
              canNestSelection
                ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg-strong)] text-[var(--tone-purple-fg)] hover:bg-[var(--tone-purple-bg-hover)]"
                : "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
            }`}
          >
            <Layers
              className={`h-3 w-3 ${
                canNestSelection
                  ? "text-[var(--tone-purple-icon)]"
                  : "text-[var(--select-fg-disabled)]"
              }`}
            />
            <span>
              {canNestSelection
                ? `複合クリップ化 (${selectedClips.length})`
                : "複合クリップ化（ネスト）"}
            </span>
          </button>

          {resolvedSelectedCompoundId && !isInsideCompound && effectiveUsageSummary && (
            <span
              data-testid="compound-bar-usage-badge"
              data-compound-shared={effectiveUsageSummary.isShared ? "true" : "false"}
              title={
                effectiveUsageSummary.isShared
                  ? `同じ場面を ${effectiveUsageSummary.usageCount} か所で共有参照中（編集すると全箇所に反映）`
                  : "この 1 か所のみで使用中の独立場面"
              }
              className={`flex h-[24px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium tabular-nums ${
                effectiveUsageSummary.isShared
                  ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg-strong)] text-[var(--tone-cyan-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg-strong)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              <Link2 className="h-3 w-3 shrink-0" />
              <span>
                {effectiveUsageSummary.isShared
                  ? `共有参照（${effectiveUsageSummary.usageCount}か所で使用中）`
                  : "独立場面（1か所のみ）"}
              </span>
            </span>
          )}

          {resolvedSelectedCompoundId && (
            <button
              type="button"
              data-testid="open-compound-clip-btn"
              onClick={handleOpenCompound}
              title="選択中の複合クリップの中を開いて個別クリップを編集"
              className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg-strong)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
            >
              <FolderOpen className="h-3 w-3 text-[var(--tone-blue-fg)]" />
              <span>中身を開く</span>
            </button>
          )}

          {resolvedSelectedCompoundId && !isInsideCompound && (
            <>
              <button
                type="button"
                data-testid="place-linked-compound-btn"
                onClick={handlePlaceLinked}
                title="同じ場面を共有参照（連動）としてタイムラインへもう 1 か所配置"
                className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg-strong)] px-2 text-[10px] font-medium text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)]"
              >
                <Link2 className="h-3 w-3 text-[var(--tone-cyan-fg)]" />
                <span>共有配置（連動）</span>
              </button>

              <button
                type="button"
                data-testid="duplicate-independent-compound-btn"
                onClick={handleDuplicateIndependent}
                title="予告用など個別に直せる独立した写し（別定義）を作成して配置"
                className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg-strong)] px-2 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)]"
              >
                <CopyPlus className="h-3 w-3 text-[var(--tone-emerald-fg)]" />
                <span>独立した写し</span>
              </button>

              {effectiveUsageSummary?.isShared && selectedProxyClip && (
                <button
                  type="button"
                  data-testid="unlink-compound-instance-btn"
                  onClick={handleUnlinkInstance}
                  title="この配置箇所だけ共有連動を解除して独立化"
                  className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg-strong)] px-2 text-[10px] font-medium text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
                >
                  <Unlink className="h-3 w-3 text-[var(--tone-amber-fg)]" />
                  <span>連動解除</span>
                </button>
              )}
            </>
          )}

          <button
            type="button"
            data-testid="decompose-compound-clip-btn"
            disabled={!canDecompose}
            onClick={handleDecomposeCompound}
            title={
              canDecompose
                ? "選択中または編集中の複合クリップを元の個別クリップ群へ展開（分解）"
                : "複合クリップを選択すると展開（分解）できます"
            }
            className={`flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-100 ${
              canDecompose
                ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--status-warn)] hover:text-[var(--status-warn)]"
                : "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
            }`}
          >
            <Ungroup className="h-3 w-3" />
            <span>展開（分解）</span>
          </button>
        </div>
      </div>

      {/* Compound Clip Breadcrumb Navigation Row (shown when editing inside a nested compound clip) */}
      {isInsideCompound && (
        <nav
          data-testid="compound-breadcrumb-nav"
          aria-label="複合クリップ階層パンくず"
          className="flex min-h-[26px] flex-wrap items-center justify-between gap-2 border-t border-[var(--compound-nav-border)] bg-[var(--compound-nav-bg)] px-2.5 py-1 text-[10px]"
        >
          <div className="flex min-w-0 max-w-full items-center gap-1 overflow-x-auto">
            <span className="shrink-0 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg-strong)] px-1.5 py-px text-[10px] font-semibold text-[var(--tone-purple-fg)]">
              ネスト編集中
            </span>

            <button
              type="button"
              data-testid="breadcrumb-root-btn"
              onClick={() => handleExitToDepth(0)}
              className="shrink-0 rounded-[2px] px-1 py-0.5 font-medium text-[var(--compound-nav-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--compound-nav-fg)]"
            >
              {`${activeSequence.name} ${activeSequence.aspectLabel}`}
            </button>

            {state.breadcrumbStack.map((entry, index) => {
              const isCurrent = index === state.breadcrumbStack.length - 1;
              return (
                <div key={entry.compoundId} className="flex shrink-0 items-center gap-1">
                  <ChevronRight
                    className="h-3 w-3 text-[var(--tone-purple-icon)]"
                    aria-hidden="true"
                  />
                  <span aria-hidden="true" className="sr-only">
                    ›
                  </span>
                  {isCurrent ? (
                    <span
                      data-testid={`breadcrumb-current-${entry.compoundId}`}
                      className="font-semibold text-[var(--compound-nav-fg)]"
                    >
                      {`複合クリップ: ${entry.name}`}
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid={`breadcrumb-depth-${index + 1}`}
                      onClick={() => handleExitToDepth(index + 1)}
                      className="rounded-[2px] px-1 py-0.5 font-medium text-[var(--compound-nav-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--compound-nav-fg)]"
                    >
                      {`複合クリップ: ${entry.name}`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {effectiveUsageSummary && (
              <span
                data-testid="compound-breadcrumb-impact-badge"
                className={`rounded-[2px] border px-1.5 py-px text-[10px] font-medium tabular-nums ${
                  effectiveUsageSummary.isShared
                    ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg-strong)] text-[var(--tone-cyan-fg)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg-strong)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {effectiveUsageSummary.isShared
                  ? `連動中: ${effectiveUsageSummary.usageCount}か所${
                      effectiveUsageSummary.affectedEpisodes.length > 0
                        ? `（${effectiveUsageSummary.affectedEpisodes.join(" / ")}）`
                        : ""
                    }へ反映`
                  : "独立場面（1か所のみ更新）"}
              </span>
            )}

            <button
              type="button"
              data-testid="exit-compound-clip-btn"
              onClick={handleExitCompound}
              className="flex h-[20px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--compound-nav-btn-bg)] px-2 text-[10px] font-medium text-[var(--compound-nav-fg)] hover:bg-[var(--compound-nav-btn-bg-hover)]"
            >
              <ArrowLeft className="h-3 w-3" />
              <span>親タイムラインへ戻る</span>
            </button>
          </div>
        </nav>
      )}

      {compoundErrorMessage && (
        <div
          role="alert"
          data-testid="compound-cycle-error-banner"
          className="flex items-center justify-between gap-2 border-t border-[var(--compound-error-border)] bg-[var(--compound-error-bg)] px-2.5 py-1 text-[10px] text-[var(--compound-error-fg)]"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--compound-error-fg)]" />
            <span className="break-words font-medium">{compoundErrorMessage}</span>
          </div>
          {onDismissCompoundError && (
            <button
              type="button"
              aria-label="エラー通知を閉じる"
              onClick={onDismissCompoundError}
              className="rounded-[2px] p-0.5 text-[var(--compound-error-fg)] hover:bg-[var(--bg-hover)]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}
    </section>
  );
}
