import {
  AlertTriangle,
  ArrowLeft,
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
import { useState } from "react";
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
      return "border-[#a855f7]/50 bg-[#a855f7]/15 text-[#d8b4fe]";
    case "square_1_1":
      return "border-[#10b981]/50 bg-[#10b981]/15 text-[#6ee7b7]";
    case "uhd_4k_16_9":
      return "border-[#f59e0b]/50 bg-[#f59e0b]/15 text-[#fde68a]";
    case "landscape_16_9":
      return "border-[#4b8df8]/50 bg-[#4b8df8]/15 text-[#93c5fd]";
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
  const [renamingSequenceId, setRenamingSequenceId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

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
    setRenamingSequenceId(seq.id);
    setRenameDraft(seq.name);
  };

  const handleCommitRename = () => {
    if (!renamingSequenceId) return;
    const trimmed = renameDraft.trim();
    if (trimmed) {
      if (onRenameSequence) {
        onRenameSequence(renamingSequenceId, trimmed);
      } else {
        compoundSequenceStoreActions.renameSequence(renamingSequenceId, trimmed);
      }
    }
    setRenamingSequenceId(null);
    setRenameDraft("");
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
      className="relative flex flex-col border-b border-[var(--border-default)] bg-[#191b1f] text-[11px] text-[var(--text-primary)] select-none"
    >
      {/* Top Row: DaVinci Resolve style Sequence Tabs + Quick Preset & 9:16 Reframe + Compound Actions */}
      <div className="flex min-h-[30px] items-center justify-between gap-2 px-2 py-0.5">
        {/* Left: Sequence Tabs & Add Preset Dropdown */}
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          <div
            role="tablist"
            aria-label="プロジェクト内シーケンス一覧"
            className="flex min-w-0 items-center gap-1"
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
                      type="text"
                      value={renameDraft}
                      aria-label="シーケンス名を変更"
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onBlur={handleCommitRename}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") handleCommitRename();
                        if (event.key === "Escape") {
                          setRenamingSequenceId(null);
                          setRenameDraft("");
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
                        className={`rounded-[2px] border px-1 py-px text-[9px] font-semibold tracking-tight tabular-nums ${getAspectBadgeTone(seq.presetId)}`}
                      >
                        {seq.aspectLabel}
                      </span>
                      <span className="text-[9px] text-[var(--text-muted)] tabular-nums">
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
          <div className="relative shrink-0">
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
          </div>

          {/* One-click 16:9 -> 9:16 Vertical Short Reframe Button */}
          <button
            type="button"
            data-testid="reframe-vertical-short-btn"
            onClick={handleReframeToShort}
            title="現在のシーケンスを 9:16 縦型ショート (1080×1920) へ自動リフレーム複製"
            className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[#a855f7]/50 bg-[#a855f7]/12 px-2 text-[10px] font-medium text-[#e9d5ff] hover:border-[#c084fc] hover:bg-[#a855f7]/22"
          >
            <Smartphone className="h-3 w-3 text-[#c084fc]" />
            <span>9:16 ショート複製</span>
          </button>
        </div>

        {/* Right: Compound Clip Actions (Nest / Open / Decompose) */}
        <div className="flex shrink-0 items-center gap-1">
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
            className={`flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              canNestSelection
                ? "border-[#8b5cf6] bg-[#8b5cf6]/20 text-[#ede9fe] hover:bg-[#8b5cf6]/30"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            <Layers className="h-3 w-3 text-[#a78bfa]" />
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
                  ? "border-[#38bdf8]/55 bg-[#0c4a6e]/40 text-[#bae6fd]"
                  : "border-[#10b981]/50 bg-[#064e3b]/35 text-[#a7f3d0]"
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
              className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[#1e3a5f]/70 px-2 text-[10px] font-medium text-[#e0f2fe] hover:bg-[#4b8df8]/35"
            >
              <FolderOpen className="h-3 w-3 text-[#7dd3fc]" />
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
                className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[#38bdf8]/60 bg-[#0c4a6e]/35 px-2 text-[10px] font-medium text-[#e0f2fe] hover:border-[#7dd3fc] hover:bg-[#0c4a6e]/55"
              >
                <Link2 className="h-3 w-3 text-[#7dd3fc]" />
                <span>共有配置（連動）</span>
              </button>

              <button
                type="button"
                data-testid="duplicate-independent-compound-btn"
                onClick={handleDuplicateIndependent}
                title="予告用など個別に直せる独立した写し（別定義）を作成して配置"
                className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[#10b981]/60 bg-[#064e3b]/35 px-2 text-[10px] font-medium text-[#d1fae5] hover:border-[#34d399] hover:bg-[#064e3b]/55"
              >
                <CopyPlus className="h-3 w-3 text-[#6ee7b7]" />
                <span>独立した写し</span>
              </button>

              {effectiveUsageSummary?.isShared && selectedProxyClip && (
                <button
                  type="button"
                  data-testid="unlink-compound-instance-btn"
                  onClick={handleUnlinkInstance}
                  title="この配置箇所だけ共有連動を解除して独立化"
                  className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[#f59e0b]/55 bg-[#78350f]/35 px-2 text-[10px] font-medium text-[#fef3c7] hover:border-[#fbbf24] hover:bg-[#78350f]/55"
                >
                  <Unlink className="h-3 w-3 text-[#fbbf24]" />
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
            className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--status-warn)] hover:text-[#fde68a] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Ungroup className="h-3 w-3" />
            <span>展開（分解）</span>
          </button>
        </div>
      </div>

      {/* Quick Preset Dropdown Menu */}
      {presetMenuOpen && (
        <div
          role="menu"
          data-testid="sequence-preset-dropdown"
          aria-label="新規シーケンスプリセット"
          className="absolute top-[30px] left-2 z-30 w-[290px] rounded-[3px] border border-[var(--border-default)] bg-[#1c1f24] p-1 shadow-xl"
        >
          <div className="px-2 py-1 text-[9px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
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
                <div className="truncate text-[9px] text-[var(--text-muted)]">
                  {preset.description}
                </div>
              </div>
              <span
                className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[9px] font-semibold tabular-nums ${getAspectBadgeTone(preset.id)}`}
              >
                {preset.aspectLabel}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Compound Clip Breadcrumb Navigation Row (shown when editing inside a nested compound clip) */}
      {isInsideCompound && (
        <nav
          data-testid="compound-breadcrumb-nav"
          aria-label="複合クリップ階層パンくず"
          className="flex h-[26px] items-center justify-between gap-2 border-t border-[#8b5cf6]/35 bg-[#221d33] px-2.5 text-[10px]"
        >
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
            <span className="shrink-0 rounded-[2px] border border-[#8b5cf6]/60 bg-[#8b5cf6]/20 px-1.5 py-px text-[9px] font-semibold text-[#ddd6fe]">
              ネスト編集中
            </span>

            <button
              type="button"
              data-testid="breadcrumb-root-btn"
              onClick={() => handleExitToDepth(0)}
              className="shrink-0 rounded-[2px] px-1 py-0.5 font-medium text-[#cbd5e1] hover:bg-white/10 hover:text-white"
            >
              {`${activeSequence.name} ${activeSequence.aspectLabel}`}
            </button>

            {state.breadcrumbStack.map((entry, index) => {
              const isCurrent = index === state.breadcrumbStack.length - 1;
              return (
                <div key={entry.compoundId} className="flex shrink-0 items-center gap-1">
                  <ChevronRight className="h-3 w-3 text-[#a78bfa]" aria-hidden="true" />
                  <span aria-hidden="true" className="sr-only">
                    ›
                  </span>
                  {isCurrent ? (
                    <span
                      data-testid={`breadcrumb-current-${entry.compoundId}`}
                      className="font-semibold text-[#f5f3ff]"
                    >
                      {`複合クリップ: ${entry.name}`}
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid={`breadcrumb-depth-${index + 1}`}
                      onClick={() => handleExitToDepth(index + 1)}
                      className="rounded-[2px] px-1 py-0.5 font-medium text-[#ddd6fe] hover:bg-white/10 hover:text-white"
                    >
                      {`複合クリップ: ${entry.name}`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {effectiveUsageSummary && (
              <span
                data-testid="compound-breadcrumb-impact-badge"
                className={`rounded-[2px] border px-1.5 py-px text-[9px] font-medium tabular-nums ${
                  effectiveUsageSummary.isShared
                    ? "border-[#38bdf8]/60 bg-[#0c4a6e]/45 text-[#bae6fd]"
                    : "border-[#10b981]/50 bg-[#064e3b]/40 text-[#a7f3d0]"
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
              className="flex h-[20px] shrink-0 items-center gap-1 rounded-[2px] border border-[#a78bfa]/60 bg-[#312650] px-2 text-[10px] font-medium text-[#f5f3ff] hover:border-[#c4b5fd] hover:bg-[#3f3168]"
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
          className="flex items-center justify-between gap-2 border-t border-[#f43f5e]/55 bg-[#4c0519]/90 px-2.5 py-1 text-[10px] text-[#ffe4e6]"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#fb7185]" />
            <span className="truncate font-medium">{compoundErrorMessage}</span>
          </div>
          {onDismissCompoundError && (
            <button
              type="button"
              aria-label="エラー通知を閉じる"
              onClick={onDismissCompoundError}
              className="rounded-[2px] p-0.5 text-[#fecdd3] hover:bg-white/10"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}
    </section>
  );
}
