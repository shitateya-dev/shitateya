import {
  BookmarkPlus,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Download,
  Layers,
  Trash2,
  Upload,
} from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import type { ColorGradeClipboard } from "./colorWheelsModel";
import {
  DEFAULT_GRADE_PASTE_MASK,
  type GradePasteMask,
  getPowerGradeCategoryLabel,
  hasAnyGradePasteMaskSelected,
  POWER_GRADE_CATEGORIES,
  type PowerGradeCategory,
  type PowerGradeStill,
  serializePowerGradesJson,
} from "./powerGradesEngine";

export type PowerGradeFilterCategory = "all" | PowerGradeCategory;

export interface PowerGradesGalleryPanelProps {
  selectedClip: TimelineClipDto_Serialize | null;
  trackLabel?: string | null;
  trackClipCount: number;
  stills: readonly PowerGradeStill[];
  clipboard: ColorGradeClipboard | null;
  pasteMask: GradePasteMask;
  initialCategory?: PowerGradeFilterCategory;
  statusMessage?: string | null;
  importError?: string | null;
  onTogglePasteMask: (key: keyof GradePasteMask) => void;
  onGrabStill: (name: string, category: PowerGradeCategory) => void;
  onCopyGrade: () => void;
  onPasteGrade: () => void;
  onBatchApplyCurrentToTrack: () => void;
  onApplyStill: (still: PowerGradeStill) => void;
  onApplyStillToTrack: (still: PowerGradeStill) => void;
  onDuplicateStill: (still: PowerGradeStill) => void;
  onDeleteStill: (stillId: string) => void;
  onExportJson?: (json: string) => void;
  onImportJsonText: (rawJson: string) => { readonly ok: boolean; readonly error?: string };
}

const FILTER_TABS: readonly { readonly id: PowerGradeFilterCategory; readonly label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "cinema", label: "シネマ" },
  { id: "portrait", label: "人物" },
  { id: "night", label: "夜景" },
  { id: "vlog", label: "Vlog" },
  { id: "custom", label: "カスタム" },
] as const;

const MASK_PILLS: readonly {
  readonly key: keyof GradePasteMask;
  readonly label: string;
  readonly title: string;
}[] = [
  { key: "wheels", label: "ホイール", title: "Lift / Gamma / Gain ホイールを貼り付け" },
  { key: "tone", label: "トーン", title: "露出・コントラスト・彩度を貼り付け" },
  { key: "whiteBalance", label: "WB", title: "色温度・ティント・自動ホワイトバランスを貼り付け" },
  { key: "lut", label: "LUT", title: "3D LUT (.cube) と適用強度を貼り付け" },
] as const;

function formatMaskSummary(mask: GradePasteMask): string {
  const active = MASK_PILLS.filter((pill) => mask[pill.key]).map((pill) => pill.label);
  if (active.length === MASK_PILLS.length) return "全項目";
  if (active.length === 0) return "未選択";
  return active.join("+");
}

function triggerJsonFileDownload(jsonText: string, fileName: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    return;
  }
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function PowerGradesGalleryPanel({
  selectedClip,
  trackLabel,
  trackClipCount,
  stills,
  clipboard,
  pasteMask = DEFAULT_GRADE_PASTE_MASK,
  initialCategory = "all",
  statusMessage,
  importError,
  onTogglePasteMask,
  onGrabStill,
  onCopyGrade,
  onPasteGrade,
  onBatchApplyCurrentToTrack,
  onApplyStill,
  onApplyStillToTrack,
  onDuplicateStill,
  onDeleteStill,
  onExportJson,
  onImportJsonText,
}: PowerGradesGalleryPanelProps) {
  const [stillName, setStillName] = useState("");
  const [stillCategory, setStillCategory] = useState<PowerGradeCategory>("custom");
  const [activeFilter, setActiveFilter] = useState<PowerGradeFilterCategory>(initialCategory);
  const [localFeedback, setLocalFeedback] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const maskHasAny = hasAnyGradePasteMaskSelected(pasteMask);
  const maskSummary = formatMaskSummary(pasteMask);

  const filteredStills = useMemo(() => {
    if (activeFilter === "all") return stills;
    return stills.filter((still) => still.category === activeFilter);
  }, [stills, activeFilter]);

  const visibleStatus = statusMessage ?? localFeedback;
  const visibleError = importError ?? localError;
  const effectiveTrackBadge =
    trackClipCount > 0 ? `${trackLabel ? `${trackLabel} · ` : ""}${trackClipCount}件` : "0件";

  const handleGrabClick = () => {
    if (!selectedClip) return;
    const resolvedName = stillName.trim() || `${selectedClip.name} スチル`;
    onGrabStill(resolvedName, stillCategory);
    setStillName("");
    setLocalError(null);
    setLocalFeedback(`スチル「${resolvedName}」を保存しました`);
  };

  const handleExportClick = () => {
    const customOnly = stills.filter((s) => !s.builtIn);
    const json = serializePowerGradesJson(customOnly.length > 0 ? customOnly : stills, {
      includeBuiltIns: customOnly.length === 0,
    });
    triggerJsonFileDownload(json, "shitateya-powergrades.json");
    onExportJson?.(json);
    setLocalError(null);
    setLocalFeedback(
      customOnly.length > 0
        ? `カスタムスチル ${customOnly.length} 件を JSON 書き出ししました`
        : `PowerGrades ${stills.length} 件を JSON 書き出ししました`,
    );
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    void file.text().then((rawText) => {
      const outcome = onImportJsonText(rawText);
      if (outcome.ok) {
        setLocalError(null);
        setLocalFeedback(`「${file.name}」から PowerGrades を読み込みました`);
      } else {
        setLocalError(outcome.error ?? "PowerGrades JSON の読み込みに失敗しました。");
      }
    });
  };

  return (
    <div
      data-testid="powergrades-gallery-panel"
      className="flex min-w-0 flex-col gap-1.5 overflow-hidden text-[10px] text-[var(--text-primary)]"
    >
      {/* Grab Still Compact Form (Editable Name + Category) */}
      <div className="flex min-w-0 items-center gap-1">
        <input
          type="text"
          value={stillName}
          disabled={!selectedClip}
          data-testid="powergrades-still-name-input"
          aria-label="保存するスチル名"
          placeholder={selectedClip ? `${selectedClip.name} スチル` : "スチル名を入力"}
          onChange={(e) => setStillName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && selectedClip) {
              e.preventDefault();
              handleGrabClick();
            }
          }}
          className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:opacity-45"
        />
        <select
          value={stillCategory}
          disabled={!selectedClip}
          data-testid="powergrades-still-category-select"
          aria-label="スチルカテゴリ"
          onChange={(e) => setStillCategory(e.target.value as PowerGradeCategory)}
          className="h-[22px] w-[68px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:opacity-45"
        >
          {POWER_GRADE_CATEGORIES.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.label}
            </option>
          ))}
        </select>
      </div>

      {/* Top Action Bar: Grab Still / Copy / Paste */}
      <div className="grid min-w-0 grid-cols-3 gap-1">
        <button
          type="button"
          disabled={!selectedClip}
          data-testid="powergrades-grab-still-btn"
          onClick={handleGrabClick}
          title="現在のクリップの色調・LUT・WB をスチル保存"
          className="flex h-[24px] min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)]/70 bg-[var(--accent-tint)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25 disabled:cursor-not-allowed disabled:border-[var(--border-default)] disabled:bg-[var(--bg-panel)] disabled:text-[var(--text-muted)] disabled:opacity-45"
        >
          <BookmarkPlus className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">スチル保存</span>
        </button>

        <button
          type="button"
          disabled={!selectedClip}
          data-testid="powergrades-copy-grade-btn"
          onClick={onCopyGrade}
          title="選択クリップの色調レシピをコピー"
          className="flex h-[24px] min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Copy className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">コピー</span>
        </button>

        <button
          type="button"
          disabled={!selectedClip || !clipboard || !maskHasAny}
          data-testid="powergrades-paste-grade-btn"
          onClick={onPasteGrade}
          title={
            clipboard
              ? `${clipboard.sourceClipName} の色調を選択項目 (${maskSummary}) のみ貼り付け`
              : "先にクリップの色調をコピーしてください"
          }
          className="flex h-[24px] min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ClipboardPaste className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">貼り付け</span>
        </button>
      </div>

      {/* Selective Paste Attribute Pills: ホイール / トーン / WB / LUT */}
      <div
        data-testid="powergrades-paste-mask"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1"
      >
        <div className="flex items-center justify-between gap-1 px-0.5 text-[9px] text-[var(--text-muted)]">
          <span className="truncate">適用・貼り付け対象</span>
          <span
            data-testid="powergrades-mask-summary"
            className="shrink-0 font-mono text-[var(--text-secondary)]"
          >
            {maskSummary}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1">
          {MASK_PILLS.map((pill) => {
            const active = pasteMask[pill.key];
            return (
              <button
                key={pill.key}
                type="button"
                aria-pressed={active}
                data-testid={`powergrades-mask-${pill.key}`}
                title={pill.title}
                onClick={() => onTogglePasteMask(pill.key)}
                className={`h-[20px] min-w-0 truncate rounded-[2px] border px-1 text-[9px] font-medium transition-colors ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Batch Apply Current Clip Grade to Entire Active Track */}
      <button
        type="button"
        disabled={!selectedClip || trackClipCount === 0 || !maskHasAny}
        data-testid="powergrades-batch-track-btn"
        onClick={onBatchApplyCurrentToTrack}
        title={`現在のクリップの色調 (${maskSummary}) を同トラック全 ${trackClipCount} クリップへ一括適用`}
        className="flex h-[24px] w-full min-w-0 items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <span className="flex min-w-0 items-center gap-1">
          <Layers className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">トラック全体へ適用</span>
        </span>
        <span
          data-testid="powergrades-track-clip-count"
          className="shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1 py-0.5 font-mono text-[9px] text-[var(--text-secondary)] tabular-nums"
        >
          {effectiveTrackBadge}
        </span>
      </button>

      {/* Status / Confirmation Feedback */}
      {visibleStatus && (
        <div
          data-testid="powergrades-status"
          className="truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[9px] text-[var(--text-secondary)]"
          title={visibleStatus}
        >
          {visibleStatus}
        </div>
      )}

      {/* Import Error Alert */}
      {visibleError && (
        <div
          role="alert"
          data-testid="powergrades-import-error"
          className="rounded-[2px] border border-[var(--status-danger)]/60 bg-[var(--status-danger)]/10 px-1.5 py-1 text-[9px] leading-snug text-[#fecaca]"
        >
          {visibleError}
        </div>
      )}

      {/* Category Filter Pills */}
      <fieldset
        data-testid="powergrades-category-filter"
        className="m-0 flex flex-wrap gap-1 border-0 p-0 pt-0.5"
        aria-label="PowerGrades カテゴリ絞り込み"
      >
        {FILTER_TABS.map((tab) => {
          const active = activeFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={active}
              data-testid={`powergrades-filter-${tab.id}`}
              onClick={() => setActiveFilter(tab.id)}
              className={`h-[20px] rounded-[2px] border px-1.5 text-[9px] font-medium transition-colors ${
                active
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </fieldset>

      {/* 2-Column Gallery Grid of PowerGrade Still Cards */}
      {filteredStills.length === 0 ? (
        <div
          data-testid="powergrades-empty-state"
          className="rounded-[3px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 px-2 py-3 text-center text-[9px] text-[var(--text-muted)]"
        >
          このカテゴリにスチルはまだありません。「スチル保存」で現在のルックを登録できます。
        </div>
      ) : (
        <div data-testid="powergrades-gallery-grid" className="grid min-w-0 grid-cols-2 gap-1.5">
          {filteredStills.map((still) => (
            <div
              key={still.id}
              data-testid={`powergrade-card-${still.id}`}
              data-built-in={still.builtIn ? "true" : "false"}
              data-category={still.category}
              className="flex min-w-0 flex-col overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
            >
              {/* 3-Stop Lift / Gamma / Gain Flat Color Swatch Bar */}
              <div
                role="img"
                data-testid={`powergrade-swatches-${still.id}`}
                className="grid h-[14px] w-full grid-cols-3 border-b border-[#0f1013]"
                aria-label={`${still.name} カラーパレット`}
              >
                <span
                  title={`暗部 Lift (${still.swatches[0]})`}
                  style={{ backgroundColor: still.swatches[0] }}
                  className="block h-full w-full border-r border-black/25"
                />
                <span
                  title={`中間 Gamma (${still.swatches[1]})`}
                  style={{ backgroundColor: still.swatches[1] }}
                  className="block h-full w-full border-r border-black/25"
                />
                <span
                  title={`明部 Gain (${still.swatches[2]})`}
                  style={{ backgroundColor: still.swatches[2] }}
                  className="block h-full w-full"
                />
              </div>

              {/* Still Metadata & Actions */}
              <div className="flex min-w-0 flex-1 flex-col gap-1 p-1.5">
                <div
                  className="truncate text-[10px] font-medium leading-tight text-[var(--text-primary)]"
                  title={still.name}
                >
                  {still.name}
                </div>

                <div className="flex min-w-0 items-center justify-between gap-1">
                  <span className="truncate rounded-[2px] bg-[var(--bg-surface)] px-1 py-[1px] text-[8px] text-[var(--text-muted)]">
                    {getPowerGradeCategoryLabel(still.category)}
                  </span>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      data-testid={`powergrade-duplicate-${still.id}`}
                      onClick={() => onDuplicateStill(still)}
                      title={`「${still.name}」をカスタムとして複製`}
                      aria-label={`${still.name} を複製`}
                      className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <CopyPlus className="h-2.5 w-2.5" />
                    </button>

                    {!still.builtIn && (
                      <button
                        type="button"
                        data-testid={`powergrade-delete-${still.id}`}
                        onClick={() => onDeleteStill(still.id)}
                        title={`「${still.name}」を削除`}
                        aria-label={`${still.name} を削除`}
                        className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--status-danger)]/20 hover:text-[#f87171]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="mt-auto grid grid-cols-2 gap-1 pt-0.5">
                  <button
                    type="button"
                    disabled={!selectedClip || !maskHasAny}
                    data-testid={`powergrade-apply-${still.id}`}
                    onClick={() => onApplyStill(still)}
                    title={`「${still.name}」を選択クリップへ適用 (${maskSummary})`}
                    className="h-[20px] min-w-0 truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[9px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--accent-tint)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    適用
                  </button>
                  <button
                    type="button"
                    disabled={trackClipCount === 0 || !maskHasAny}
                    data-testid={`powergrade-apply-track-${still.id}`}
                    onClick={() => onApplyStillToTrack(still)}
                    title={`「${still.name}」をアクティブトラック全 ${trackClipCount} クリップへ適用`}
                    className="h-[20px] min-w-0 truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 text-[9px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    トラック全体
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Compact JSON Export / Import Share Row */}
      <div
        data-testid="powergrades-json-actions"
        className="flex min-w-0 items-center justify-between gap-1 border-t border-[var(--border-subtle)] pt-1.5"
      >
        <span className="truncate text-[9px] text-[var(--text-muted)]">ルック共有 (JSON)</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="powergrades-export-json-btn"
            onClick={handleExportClick}
            title="PowerGrades を JSON ファイルとして書き出し"
            className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[9px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
          >
            <Download className="h-2.5 w-2.5" />
            <span>書き出し</span>
          </button>

          <button
            type="button"
            data-testid="powergrades-import-json-btn"
            onClick={() => fileInputRef.current?.click()}
            title="JSON ファイルから PowerGrades を読み込み"
            className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[9px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
          >
            <Upload className="h-2.5 w-2.5" />
            <span>読み込み</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            data-testid="powergrades-import-file-input"
            aria-label="PowerGrades JSON ファイル読み込み"
            onChange={handleFileChange}
            className="hidden"
          />
        </div>
      </div>
    </div>
  );
}
