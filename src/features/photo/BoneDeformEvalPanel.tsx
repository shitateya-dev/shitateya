import {
  Bone,
  Check,
  Copy,
  Download,
  GitCompare,
  Maximize2,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { BoneDeformArmCanvasSvg, BoneDeformEvalStudioModal } from "./BoneDeformEvalStudioModal";
import {
  BONE_METHOD_META,
  BONE_METHOD_ORDER,
  BONE_MOTION_PRESETS,
  type BoneDeformMethod,
  type BoneMotionPresetId,
  buildBoneEvaluationReport,
  evaluateBoneDeformation,
} from "./boneDeformEvalEngine";
import {
  boneDeformEvalActions,
  resolveProjectBoneDeformEval,
  useBoneDeformEvalState,
} from "./boneDeformEvalStore";
import {
  BONE_METHOD_LABELS_JA,
  BONE_MOTION_LABELS_JA,
  type BoneInlineComparisonState,
  type BoneInlineDuplicatePolicy,
  type BoneInlineHistoryState,
  type BoneInlinePreset,
  type BoneInlineShareFormat,
  type BoneInlineSnapshot,
  countBoneComparisonDiffs,
  createCustomBonePreset,
  createInitialBoneHistory,
  deleteBonePreset,
  describeBoneComparisonDiff,
  filterBonePresets,
  formatBoneEvalCsv,
  formatBoneEvalJson,
  formatBoneEvalMarkdown,
  importBoneInlinePack,
  loadBoneInlinePresets,
  pushBoneHistory,
  redoBoneHistory,
  saveBoneInlinePresets,
  toggleFavoriteBonePreset,
  undoBoneHistory,
} from "./boneDeformInlinePresetStore";
import { SkeletonIkRigStudioPanel } from "./SkeletonIkRigStudioPanel";

export interface BoneDeformEvalPanelProps {
  readonly projectId: string | null;
  readonly disabled?: boolean;
}

const DISABLED_BTN_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

/**
 * Photo Studio 右インスペクタの「切り絵ボーン・メッシュ変形評価」入口パネル（Issue #501）。
 * 狭いサイドバーでも検証基準保存・専用履歴・2案比較・3形式共有まで完結でき、
 * 3方式の並置比較・姿勢再利用・衣装違い比較・採否評価は広画面スタジオモーダルへ誘導する。
 */
export function BoneDeformEvalPanel({ projectId, disabled = false }: BoneDeformEvalPanelProps) {
  const storeState = useBoneDeformEvalState();
  const projectState = resolveProjectBoneDeformEval(storeState, projectId);
  const activeCostume = projectState.costumeCatalog[projectState.activeCostumeId];

  const [presetLoadState] = useState(() => loadBoneInlinePresets());
  const [savedPresets, setSavedPresets] = useState<BoneInlinePreset[]>(presetLoadState.presets);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetNoteDraft, setPresetNoteDraft] = useState("");
  const [presetSearch, setPresetSearch] = useState("");
  const [shareFormat, setShareFormat] = useState<BoneInlineShareFormat>("markdown");
  const [duplicatePolicy, setDuplicatePolicy] = useState<BoneInlineDuplicatePolicy>("skip");
  const [importJsonDraft, setImportJsonDraft] = useState("");
  const [copiedFlag, setCopiedFlag] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(
    presetLoadState.recovered
      ? { tone: "error", text: "保存済み検証基準が破損していたため既定へ復旧しました" }
      : null,
  );
  const [historyState, setHistoryState] = useState<BoneInlineHistoryState | null>(null);
  const [comparison, setComparison] = useState<BoneInlineComparisonState>({
    activeSlot: "A",
    slotA: null,
    slotB: null,
  });

  const activeGeometry = useMemo(
    () =>
      evaluateBoneDeformation(projectState.activeMethod, activeCostume, projectState.liveAngles),
    [projectState.activeMethod, activeCostume, projectState.liveAngles],
  );

  const report = useMemo(() => buildBoneEvaluationReport(projectState), [projectState]);
  const activeRow =
    report.methods.find((m) => m.method === projectState.activeMethod) ?? report.methods[0];

  const normalizedMotionPreset: BoneMotionPresetId =
    projectState.activeMotionPreset === "custom" ? "rest" : projectState.activeMotionPreset;

  const currentSnapshot: BoneInlineSnapshot = useMemo(
    () => ({
      method: projectState.activeMethod,
      motionPreset: normalizedMotionPreset,
      verdictLabel: activeRow.verdictLabelJa,
      timeReductionPercent: activeRow.timeReductionPercent,
      totalMinutes: activeRow.totalMinutes,
      actualReuseCount: projectState.actualReuseCount,
      baseArtworkMatchPercent: report.invariants.baseArtworkMatchPercent,
      costumeMismatchCount: report.invariants.costumeMismatchCount,
    }),
    [
      projectState.activeMethod,
      normalizedMotionPreset,
      projectState.actualReuseCount,
      activeRow.verdictLabelJa,
      activeRow.timeReductionPercent,
      activeRow.totalMinutes,
      report.invariants.baseArtworkMatchPercent,
      report.invariants.costumeMismatchCount,
    ],
  );

  const activeHistory = useMemo(
    () =>
      historyState ??
      createInitialBoneHistory(currentSnapshot.method, currentSnapshot.motionPreset),
    [historyState, currentSnapshot.method, currentSnapshot.motionPreset],
  );

  const canUndo = !disabled && activeHistory.index > 0;
  const canRedo = !disabled && activeHistory.index < activeHistory.entries.length - 1;
  const diffCount = countBoneComparisonDiffs(comparison.slotA, comparison.slotB);
  const diffSummary = describeBoneComparisonDiff(comparison.slotA, comparison.slotB);

  const filteredPresets = useMemo(
    () => filterBonePresets(savedPresets, presetSearch),
    [savedPresets, presetSearch],
  );
  const customPresetCount = useMemo(
    () => savedPresets.filter((p) => !p.builtIn).length,
    [savedPresets],
  );

  const sharePreview = useMemo(() => {
    if (shareFormat === "csv") return formatBoneEvalCsv(currentSnapshot, savedPresets);
    if (shareFormat === "json") return formatBoneEvalJson(currentSnapshot, savedPresets);
    return formatBoneEvalMarkdown(currentSnapshot, savedPresets);
  }, [shareFormat, currentSnapshot, savedPresets]);

  const jsonExportBlocked = shareFormat === "json" && customPresetCount === 0;

  function applyMethodAndMotion(
    method: BoneDeformMethod,
    motionPreset: BoneMotionPresetId,
    recordHistory: boolean,
  ): void {
    if (disabled) return;
    if (recordHistory) {
      setHistoryState((prev) =>
        pushBoneHistory(
          prev ?? createInitialBoneHistory(currentSnapshot.method, currentSnapshot.motionPreset),
          method,
          motionPreset,
        ),
      );
    }
    if (projectState.activeMethod !== method) {
      boneDeformEvalActions.setActiveMethod(method, projectId);
    }
    if (projectState.activeMotionPreset !== motionPreset) {
      boneDeformEvalActions.applyMotionPreset(motionPreset, projectId);
    }
  }

  function persistPresets(next: BoneInlinePreset[]): void {
    setSavedPresets(next);
    saveBoneInlinePresets(next);
  }

  function handleUndo(): void {
    if (!canUndo) return;
    const next = undoBoneHistory(activeHistory);
    setHistoryState(next);
    const entry = next.entries[next.index];
    if (entry) {
      applyMethodAndMotion(entry.method, entry.motionPreset, false);
      setNotice({
        tone: "ok",
        text: `履歴を戻しました (${next.index + 1}/${next.entries.length})`,
      });
    }
  }

  function handleRedo(): void {
    if (!canRedo) return;
    const next = redoBoneHistory(activeHistory);
    setHistoryState(next);
    const entry = next.entries[next.index];
    if (entry) {
      applyMethodAndMotion(entry.method, entry.motionPreset, false);
      setNotice({
        tone: "ok",
        text: `履歴をやり直しました (${next.index + 1}/${next.entries.length})`,
      });
    }
  }

  function handleSlotClick(slot: "A" | "B"): void {
    if (disabled) return;
    const existing = slot === "A" ? comparison.slotA : comparison.slotB;
    if (!existing) {
      setComparison((prev) => ({
        ...prev,
        activeSlot: slot,
        slotA: slot === "A" ? currentSnapshot : prev.slotA,
        slotB: slot === "B" ? currentSnapshot : prev.slotB,
      }));
      setNotice({ tone: "ok", text: `${slot}案に現在の評価条件を記録しました` });
      return;
    }
    setComparison((prev) => ({ ...prev, activeSlot: slot }));
    applyMethodAndMotion(existing.method, existing.motionPreset, true);
    setNotice({ tone: "ok", text: `${slot}案の条件へ切り替えました` });
  }

  function handleSlotOverwrite(slot: "A" | "B"): void {
    if (disabled) return;
    setComparison((prev) => ({
      ...prev,
      activeSlot: slot,
      slotA: slot === "A" ? currentSnapshot : prev.slotA,
      slotB: slot === "B" ? currentSnapshot : prev.slotB,
    }));
    setNotice({ tone: "ok", text: `${slot}案を現在の評価条件で上書きしました` });
  }

  function handleSavePreset(): void {
    if (disabled) return;
    const res = createCustomBonePreset({
      name: presetNameDraft,
      note: presetNoteDraft,
      method: currentSnapshot.method,
      motionPreset: currentSnapshot.motionPreset,
      existingPresets: savedPresets,
    });
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    persistPresets(res.presets);
    setPresetNameDraft("");
    setPresetNoteDraft("");
    setNotice({ tone: "ok", text: res.message });
  }

  function handleApplyPreset(preset: BoneInlinePreset): void {
    if (disabled) return;
    applyMethodAndMotion(preset.method, preset.motionPreset, true);
    setNotice({ tone: "ok", text: `「${preset.name}」を適用しました` });
  }

  function handleDeletePreset(id: string): void {
    if (disabled) return;
    const res = deleteBonePreset(savedPresets, id);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    persistPresets(res.presets);
    setNotice({ tone: "ok", text: res.message });
  }

  async function handleCopyShare(): Promise<void> {
    if (disabled || jsonExportBlocked || !sharePreview) return;
    try {
      await navigator.clipboard.writeText(sharePreview);
      setCopiedFlag(true);
      setNotice({ tone: "ok", text: "共有内容をクリップボードへコピーしました" });
      setTimeout(() => setCopiedFlag(false), 1800);
    } catch {
      setNotice({ tone: "error", text: "クリップボードへのコピーに失敗しました" });
    }
  }

  function handleDownloadShare(): void {
    if (disabled || jsonExportBlocked || !sharePreview) return;
    const ext = shareFormat === "csv" ? "csv" : shareFormat === "json" ? "json" : "md";
    const mime =
      shareFormat === "csv"
        ? "text/csv;charset=utf-8"
        : shareFormat === "json"
          ? "application/json;charset=utf-8"
          : "text/markdown;charset=utf-8";
    const blob = new Blob([sharePreview], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bone-deform-eval.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setNotice({ tone: "ok", text: `共有ファイル (.${ext}) を書き出しました` });
  }

  function handleImportJson(): void {
    if (disabled) return;
    const res = importBoneInlinePack({
      rawJson: importJsonDraft,
      existingPresets: savedPresets,
      policy: duplicatePolicy,
    });
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    persistPresets(res.presets);
    setImportJsonDraft("");
    setNotice({ tone: "ok", text: res.message });
  }

  return (
    <div
      data-testid="bone-deform-eval-panel"
      className="flex min-w-0 flex-col gap-2 bg-[var(--bg-panel)] px-2.5 py-2 text-[11px] text-[var(--text-primary)]"
    >
      {/* ローカル完結・非破壊保護表示 + 広画面スタジオ起動 */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div
          data-testid="bone-panel-safety-notice"
          className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
          <span className="min-w-0 leading-snug">
            ローカル完結評価（元の絵・採用姿勢・元衣装を分離保護）
          </span>
        </div>
        <button
          type="button"
          data-testid="bone-open-studio-btn"
          disabled={disabled}
          onClick={() => boneDeformEvalActions.setStudioModalOpen(true)}
          className={`flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2 py-1.5 text-[10.5px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLS}`}
        >
          <Maximize2 className="h-3.5 w-3.5 shrink-0" />
          <span>広画面で切り絵ボーン比較スタジオを開く</span>
        </button>
      </div>

      {/* 操作バー（専用 Undo/Redo・検証基準・3形式共有） */}
      <div
        data-testid="bone-inline-ops-bar"
        className="flex min-w-0 items-center justify-between gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1"
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="bone-inline-undo-btn"
            aria-label="検証条件の変更を戻す"
            title={`戻す (${activeHistory.index + 1}/${activeHistory.entries.length})`}
            disabled={!canUndo}
            onClick={handleUndo}
            className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            <RotateCcw className="h-3 w-3 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="bone-inline-redo-btn"
            aria-label="検証条件の変更をやり直し"
            title={`やり直し (${activeHistory.index + 1}/${activeHistory.entries.length})`}
            disabled={!canRedo}
            onClick={handleRedo}
            className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            <Redo2 className="h-3 w-3 shrink-0" />
            <span>やり直し</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="bone-inline-presets-toggle"
            aria-expanded={presetsOpen}
            disabled={disabled}
            onClick={() => {
              setPresetsOpen((prev) => !prev);
              setShareOpen(false);
            }}
            className={`flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_BTN_CLS} ${
              presetsOpen
                ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Star className="h-3 w-3 shrink-0" />
            <span>基準</span>
          </button>
          <button
            type="button"
            data-testid="bone-inline-share-toggle"
            aria-expanded={shareOpen}
            disabled={disabled}
            onClick={() => {
              setShareOpen((prev) => !prev);
              setPresetsOpen(false);
            }}
            className={`flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_BTN_CLS} ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Share2 className="h-3 w-3 shrink-0" />
            <span>共有</span>
          </button>
        </div>
      </div>

      {/* 2案（A/B）検証比較バー */}
      <div data-testid="bone-inline-ab-bar" className="flex min-w-0 items-center gap-1">
        {(["A", "B"] as const).map((slot) => {
          const recorded = slot === "A" ? Boolean(comparison.slotA) : Boolean(comparison.slotB);
          const active = comparison.activeSlot === slot;
          return (
            <button
              key={slot}
              type="button"
              data-testid={`bone-inline-slot-${slot.toLowerCase()}-btn`}
              disabled={disabled}
              title={`${slot}案に現在の評価条件を記録／切替（右クリックで上書き）`}
              onClick={() => handleSlotClick(slot)}
              onContextMenu={(e) => {
                e.preventDefault();
                handleSlotOverwrite(slot);
              }}
              className={`min-w-0 flex-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${DISABLED_BTN_CLS} ${
                active
                  ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
              }`}
            >
              {slot}案{recorded ? "●" : ""}
            </button>
          );
        })}
        <span
          data-testid="bone-inline-diff-badge"
          title={diffSummary}
          className={`flex shrink-0 items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${
            diffCount > 0
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
          }`}
        >
          <GitCompare className="h-3 w-3 shrink-0" />
          <span>差分 {diffCount}</span>
        </span>
      </div>

      {/* 通知バナー */}
      {notice && (
        <div
          data-testid="bone-inline-notice"
          className={`flex items-start justify-between gap-1.5 rounded-[3px] border px-2 py-1 text-[10px] leading-snug ${
            notice.tone === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          <span className="min-w-0 break-words">{notice.text}</span>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={() => setNotice(null)}
            className="shrink-0 rounded-[2px] p-0.5 enabled:hover:bg-[var(--bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* 独自検証基準管理ドロワー */}
      {presetsOpen && (
        <div
          data-testid="bone-inline-presets-drawer"
          className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex min-w-0 items-center gap-1">
            <input
              type="text"
              data-testid="bone-inline-preset-name-input"
              aria-label="保存する検証基準名"
              placeholder="基準名 (例: 袖口折れ確認)"
              disabled={disabled}
              value={presetNameDraft}
              onChange={(e) => setPresetNameDraft(e.target.value)}
              className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
            />
            <button
              type="button"
              data-testid="bone-inline-preset-save-btn"
              disabled={disabled}
              onClick={handleSavePreset}
              className={`shrink-0 rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLS}`}
            >
              保存
            </button>
          </div>
          <input
            type="text"
            data-testid="bone-inline-preset-note-input"
            aria-label="検証基準の確認メモ"
            placeholder="確認メモ（任意: 破綻点や合否基準）"
            disabled={disabled}
            value={presetNoteDraft}
            onChange={(e) => setPresetNoteDraft(e.target.value)}
            className="min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
          />
          <div className="flex min-w-0 items-center gap-1">
            <div className="relative flex min-w-0 flex-1 items-center">
              <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-secondary)]" />
              <input
                type="text"
                data-testid="bone-inline-preset-search-input"
                aria-label="検証基準を検索"
                placeholder="基準を検索"
                disabled={disabled}
                value={presetSearch}
                onChange={(e) => setPresetSearch(e.target.value)}
                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] py-0.5 pr-5 pl-5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
              />
              {presetSearch && (
                <button
                  type="button"
                  aria-label="検索をクリア"
                  onClick={() => setPresetSearch("")}
                  className="absolute right-1 text-[var(--text-secondary)] enabled:hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <span
              data-testid="bone-inline-preset-count"
              className="shrink-0 text-[10px] text-[var(--text-secondary)]"
            >
              表示 {filteredPresets.length} / {savedPresets.length} 件
            </span>
          </div>

          <div className="flex max-h-[156px] flex-col gap-1 overflow-y-auto pr-0.5">
            {filteredPresets.length === 0 ? (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]">
                該当する検証基準がありません
              </div>
            ) : (
              filteredPresets.map((preset) => (
                <div
                  key={preset.id}
                  data-testid={`bone-inline-preset-item-${preset.id}`}
                  className="flex min-w-0 items-start gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1"
                >
                  <button
                    type="button"
                    aria-label={`${preset.name}をお気に入り${preset.favorite ? "解除" : "登録"}`}
                    disabled={disabled}
                    onClick={() =>
                      persistPresets(toggleFavoriteBonePreset(savedPresets, preset.id))
                    }
                    className={`mt-0.5 shrink-0 ${
                      preset.favorite
                        ? "text-[var(--tone-amber-fg)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    <Star className="h-3 w-3" fill={preset.favorite ? "currentColor" : "none"} />
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => handleApplyPreset(preset)}
                    title={preset.note || preset.name}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                        {preset.name}
                      </span>
                      <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                        {preset.builtIn ? "既定" : "独自"}
                      </span>
                    </div>
                    <div className="truncate text-[10px] text-[var(--text-secondary)]">
                      {BONE_METHOD_LABELS_JA[preset.method]} ·{" "}
                      {BONE_MOTION_LABELS_JA[preset.motionPreset]}
                      {preset.note ? ` · ${preset.note}` : ""}
                    </div>
                  </button>
                  {!preset.builtIn && (
                    <button
                      type="button"
                      data-testid={`bone-inline-preset-delete-${preset.id}`}
                      aria-label={`${preset.name}を削除`}
                      disabled={disabled}
                      onClick={() => handleDeletePreset(preset.id)}
                      className={`mt-0.5 shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-0.5 text-[var(--btn-danger-fg)] enabled:hover:brightness-110 ${DISABLED_BTN_CLS}`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* 3形式共有・安全読込ドロワー */}
      {shareOpen && (
        <div
          data-testid="bone-inline-share-drawer"
          className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                ["markdown", "Markdown"],
                ["csv", "CSV"],
                ["json", "JSON"],
              ] as const
            ).map(([fmt, label]) => (
              <button
                key={fmt}
                type="button"
                data-testid={`bone-inline-share-tab-${fmt}`}
                disabled={disabled}
                onClick={() => setShareFormat(fmt)}
                className={`rounded-[2px] border px-1 py-0.5 text-[10px] font-semibold ${DISABLED_BTN_CLS} ${
                  shareFormat === fmt
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {jsonExportBlocked ? (
            <div
              data-testid="bone-inline-share-empty-guard"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1.5 text-[10px] leading-snug text-[var(--tone-amber-fg)]"
            >
              独自検証基準が 0 件のため JSON パックは書き出せません。先に基準を保存してください。
            </div>
          ) : (
            <textarea
              readOnly
              rows={4}
              data-testid="bone-inline-share-preview"
              aria-label="共有内容プレビュー"
              value={sharePreview}
              className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] leading-[1.35] text-[var(--text-primary)]"
            />
          )}

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="bone-inline-share-copy-btn"
              disabled={disabled || jsonExportBlocked || !sharePreview}
              onClick={handleCopyShare}
              className={`flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              {copiedFlag ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              <span>{copiedFlag ? "コピー済" : "コピー"}</span>
            </button>
            <button
              type="button"
              data-testid="bone-inline-share-download-btn"
              disabled={disabled || jsonExportBlocked || !sharePreview}
              onClick={handleDownloadShare}
              className={`flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              <Download className="h-3 w-3" />
              <span>書出</span>
            </button>
          </div>

          <div
            data-testid="bone-inline-duplicate-policy-row"
            className="flex min-w-0 items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] pt-1.5"
          >
            <label
              htmlFor="bone-inline-dup-policy"
              className="shrink-0 text-[10px] font-semibold text-[var(--text-secondary)]"
            >
              重複時
            </label>
            <select
              id="bone-inline-dup-policy"
              data-testid="bone-inline-duplicate-policy-select"
              disabled={disabled}
              value={duplicatePolicy}
              onChange={(e) => setDuplicatePolicy(e.target.value as BoneInlineDuplicatePolicy)}
              className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-primary)]"
            >
              <option value="skip">スキップ</option>
              <option value="rename">別名保存</option>
              <option value="overwrite">上書き</option>
            </select>
          </div>

          <textarea
            rows={2}
            data-testid="bone-inline-import-textarea"
            aria-label="取り込むJSONパック"
            placeholder="取り込む検証基準 JSON パックを貼り付け"
            disabled={disabled}
            value={importJsonDraft}
            onChange={(e) => setImportJsonDraft(e.target.value)}
            className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
          />
          <button
            type="button"
            data-testid="bone-inline-import-btn"
            disabled={disabled}
            onClick={handleImportJson}
            className={`flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            <Upload className="h-3 w-3" />
            <span>取込実行</span>
          </button>
        </div>
      )}

      {/* 変形方式クイック切替 */}
      <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
          <Bone className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>変形方式の比較対象</span>
        </span>
        <div className="grid grid-cols-3 gap-1">
          {BONE_METHOD_ORDER.map((method) => {
            const active = projectState.activeMethod === method;
            return (
              <button
                key={method}
                type="button"
                data-testid={`bone-panel-method-${method}`}
                disabled={disabled}
                onClick={() => {
                  if (disabled || projectState.activeMethod === method) return;
                  applyMethodAndMotion(method, normalizedMotionPreset, true);
                }}
                className={`rounded-[3px] border px-1 py-1 text-center text-[10px] font-semibold transition-colors ${DISABLED_BTN_CLS} ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--text-primary)]"
                }`}
              >
                {BONE_METHOD_META[method].shortLabelJa}
              </button>
            );
          })}
        </div>
      </div>

      {/* 動作クイック切替 + コンパクト実キャンバス */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="grid grid-cols-3 gap-1">
          {BONE_MOTION_PRESETS.map((preset) => {
            const active = projectState.activeMotionPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`bone-panel-preset-${preset.id}`}
                disabled={disabled}
                onClick={() => {
                  if (disabled || projectState.activeMotionPreset === preset.id) return;
                  applyMethodAndMotion(projectState.activeMethod, preset.id, true);
                }}
                className={`rounded-[3px] border px-1.5 py-1 text-[10px] font-medium ${DISABLED_BTN_CLS} ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
                }`}
              >
                {preset.labelJa}
              </button>
            );
          })}
        </div>

        <BoneDeformArmCanvasSvg
          geometry={activeGeometry}
          costume={activeCostume}
          baseTorsoContour={projectState.baseArtwork.baseTorsoContour}
          labelJa={BONE_METHOD_META[projectState.activeMethod].labelJa}
          subLabelJa={activeCostume.shortLabelJa}
          showBoneOverlay={projectState.showBoneOverlay}
          showMeshGrid={projectState.showMeshGrid}
          showDefectOverlay={projectState.showDefectOverlay}
          compact
          testId="bone-panel-preview-canvas"
        />
      </div>

      {/* 再利用・保護・採否サマリー */}
      <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]">
        <div className="flex flex-wrap items-center justify-between gap-1 font-semibold">
          <span className="min-w-0 text-[var(--text-secondary)]">現在の方式評価</span>
          <span className="min-w-0 text-[var(--text-primary)]">{activeRow.verdictLabelJa}</span>
        </div>
        <div className="grid grid-cols-2 gap-1 text-[10px] text-[var(--text-secondary)]">
          <span>実再利用: {projectState.actualReuseCount}回</span>
          <span>
            合計: {activeRow.totalMinutes}分 ({activeRow.timeReductionPercent >= 0 ? "+" : ""}
            {activeRow.timeReductionPercent}%)
          </span>
          <span>元絵保護: {report.invariants.baseArtworkMatchPercent}%</span>
          <span>衣装取り違え: {report.invariants.costumeMismatchCount}件</span>
        </div>
      </div>

      <BoneDeformEvalStudioModal
        open={storeState.studioModalOpen}
        projectId={projectId}
        onClose={() => boneDeformEvalActions.setStudioModalOpen(false)}
      />
      <SkeletonIkRigStudioPanel projectId={projectId} disabled={disabled} />
    </div>
  );
}
