import {
  ArrowLeftRight,
  BookmarkPlus,
  Box,
  Code2,
  Copy,
  Download,
  Eye,
  FileUp,
  Film,
  Image as ImageIcon,
  Layers,
  Music,
  Redo2,
  Scale,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { AssetLibraryEntryDto_Serialize, AssetLibraryKindDto } from "../../generated/bindings";
import {
  type AssetComparisonImportPolicy,
  type AssetComparisonShareFormat,
  addComparisonMemo,
  COMPARISON_VERDICT_OPTIONS,
  type ComparisonDraftState,
  type ComparisonHistoryStack,
  type ComparisonMemoRecord,
  type ComparisonVerdict,
  createEmptyComparisonHistory,
  deleteComparisonMemo,
  exportAssetComparisonByFormat,
  filterAndSortComparisonMemos,
  getComparisonVerdictLabel,
  importAssetComparisonJson,
  loadComparisonMemos,
  pushComparisonHistory,
  redoComparisonHistory,
  saveComparisonMemos,
  toggleComparisonMemoFavorite,
  undoComparisonHistory,
} from "./assetComparisonExport";
import { ASSET_KIND_META } from "./assetLibraryClient";
import {
  type AssetComparisonSideSummary,
  buildAssetComparisonReport,
} from "./assetLibraryStyleBible";

export interface AssetComparisonPanelProps {
  pickedEntries: readonly AssetLibraryEntryDto_Serialize[];
  candidateEntries: readonly AssetLibraryEntryDto_Serialize[];
  mutating: boolean;
  projectName: string;
  resolveThumbSrc: (entry: AssetLibraryEntryDto_Serialize) => string;
  onThumbError: (entryId: string) => void;
  onImportEntry: (entry: AssetLibraryEntryDto_Serialize) => void;
  onOpenDetail: (entryId: string) => void;
  onSwapPair: (leftId: string, rightId: string) => void;
  onOpenStyleBible: () => void;
  onQuickPickTopTwo: () => void;
}

function CompareKindIcon({ kind }: { kind: AssetLibraryKindDto }) {
  switch (kind) {
    case "model3d":
      return <Box className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />;
    case "video":
      return <Film className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />;
    case "audio":
      return <Music className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />;
    default:
      return <ImageIcon className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />;
  }
}

interface SideCardProps {
  sideLabel: string;
  sideKey: "left" | "right";
  entry: AssetLibraryEntryDto_Serialize;
  summary: AssetComparisonSideSummary;
  uniqueTags: readonly string[];
  isHigherRated: boolean;
  mutating: boolean;
  thumbSrc: string;
  onThumbError: (entryId: string) => void;
  onImportEntry: (entry: AssetLibraryEntryDto_Serialize) => void;
  onOpenDetail: (entryId: string) => void;
}

function ComparisonSideColumn({
  sideLabel,
  sideKey,
  entry,
  summary,
  uniqueTags,
  isHigherRated,
  mutating,
  thumbSrc,
  onThumbError,
  onImportEntry,
  onOpenDetail,
}: SideCardProps) {
  const kindMeta = ASSET_KIND_META[summary.kind];
  return (
    <div
      data-testid={`asset-library-compare-${sideKey}`}
      className="flex min-w-0 flex-col justify-between gap-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
    >
      <div className="space-y-2">
        {/* Column Header */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 rounded-[3px] border border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
              {sideLabel}
            </span>
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold"
              style={{
                backgroundColor: kindMeta.badgeBg,
                borderColor: kindMeta.badgeBorder,
                color: kindMeta.badgeText,
              }}
            >
              <CompareKindIcon kind={summary.kind} />
              <span>{summary.kindLabelJa}</span>
            </span>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-0.5 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
              isHigherRated
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--status-warn)]"
            }`}
          >
            <Star className="h-2.5 w-2.5 fill-current" />
            <span>{summary.rating}/5</span>
          </span>
        </div>

        {/* Thumbnail */}
        <div className="relative h-[112px] w-full overflow-hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] xl:h-[136px]">
          <img
            src={thumbSrc}
            alt={summary.title}
            onError={() => onThumbError(entry.id)}
            className="h-full w-full object-cover"
          />
          {summary.geometryBadge && (
            <span className="absolute bottom-1 right-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)]">
              {summary.geometryBadge}
            </span>
          )}
        </div>

        {/* Title & File Meta */}
        <div>
          <h4 className="line-clamp-2 text-[12px] font-semibold leading-snug text-[var(--text-primary)]">
            {summary.title}
          </h4>
          <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
            <span className="truncate font-mono text-[var(--text-secondary)]">
              {summary.originalFilename}
            </span>
            <span className="shrink-0 tabular-nums">{summary.fileSizeLabel}</span>
          </div>
        </div>

        {/* Style Summary */}
        <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
          <div className="text-[10px] font-semibold text-[var(--text-secondary)]">テイスト要約</div>
          <p className="mt-0.5 break-words text-[10.5px] leading-relaxed text-[var(--text-primary)]">
            {summary.styleSummary || "未記入"}
          </p>
        </div>

        {/* Quality Notes */}
        <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
          <div className="text-[10px] font-semibold text-[var(--text-secondary)]">品質メモ</div>
          <p className="mt-0.5 break-words text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
            {summary.qualityNotes || "未記入"}
          </p>
        </div>

        {/* Unique Tags */}
        <div className="space-y-1">
          <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
            この素材のみのタグ（{uniqueTags.length}件）
          </div>
          {uniqueTags.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {uniqueTags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full border border-[var(--accent-focus)]/45 bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                >
                  #{tag}
                </span>
              ))}
            </div>
          ) : (
            <span className="text-[10px] text-[var(--text-secondary)]">差分タグなし</span>
          )}
        </div>

        {/* Prompt & Script Overview */}
        <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-[10px]">
          <div className="flex items-center justify-between gap-1 text-[var(--text-secondary)]">
            <span>プロンプト</span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {summary.hasPrompt ? `あり (${summary.promptLength}文字)` : "未登録"}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-1 text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1">
              <Code2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span>生成スクリプト</span>
            </span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {summary.hasScript
                ? `${summary.scriptLanguage ?? "python"} · ${summary.scriptLineCount}行`
                : "未登録"}
            </span>
          </div>
          {summary.boundsLabel && (
            <div className="mt-1 flex items-center justify-between gap-1 text-[var(--text-secondary)]">
              <span>3D 寸法</span>
              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                {summary.boundsLabel}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Per-Side Actions */}
      <div className="flex flex-col gap-1.5 pt-1">
        <button
          type="button"
          data-testid={`asset-library-compare-import-${sideKey}`}
          disabled={mutating}
          onClick={() => onImportEntry(entry)}
          className="flex h-[28px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[4px] border border-transparent bg-[var(--accent-focus)] px-2 text-[11px] font-semibold text-[var(--accent-on-solid)] transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Download className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
          <span>こちらをタイムライン／写真へ配置</span>
        </button>
        <button
          type="button"
          data-testid={`asset-library-compare-detail-${sideKey}`}
          onClick={() => onOpenDetail(entry.id)}
          className="flex h-[26px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Eye className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span>こちらを詳細表示</span>
        </button>
      </div>
    </div>
  );
}

export function AssetComparisonPanel({
  pickedEntries,
  candidateEntries,
  mutating,
  projectName,
  resolveThumbSrc,
  onThumbError,
  onImportEntry,
  onOpenDetail,
  onSwapPair,
  onOpenStyleBible,
  onQuickPickTopTwo,
}: AssetComparisonPanelProps) {
  const [memos, setMemos] = useState<ComparisonMemoRecord[]>(() => loadComparisonMemos());
  const [draft, setDraft] = useState<ComparisonDraftState>({
    title: "",
    verdict: "hold",
    note: "",
  });
  const [swapCount, setSwapCount] = useState(0);
  const [history, setHistory] = useState<ComparisonHistoryStack>(() =>
    createEmptyComparisonHistory(),
  );
  const [memoSearch, setMemoSearch] = useState("");
  const [memoError, setMemoError] = useState<string | null>(null);
  const [memoNotice, setMemoNotice] = useState<string | null>(null);
  const [showMemoDrawer, setShowMemoDrawer] = useState(false);
  const [showShareDrawer, setShowShareDrawer] = useState(false);
  const [shareFormat, setShareFormat] = useState<AssetComparisonShareFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<AssetComparisonImportPolicy>("skip");
  const [importDraft, setImportDraft] = useState("");
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const importFileInputRef = useRef<HTMLInputElement>(null);

  const filteredMemos = useMemo(
    () => filterAndSortComparisonMemos(memos, memoSearch),
    [memos, memoSearch],
  );

  const leftEntry = pickedEntries[0] ?? null;
  const rightEntry = pickedEntries[1] ?? null;

  const shareExportText = useMemo(
    () =>
      showShareDrawer && leftEntry && rightEntry
        ? exportAssetComparisonByFormat(shareFormat, leftEntry, rightEntry, draft, memos)
        : "",
    [showShareDrawer, shareFormat, leftEntry, rightEntry, draft, memos],
  );

  if (!leftEntry || !rightEntry) {
    const canQuickPick = candidateEntries.length >= 2;
    return (
      <div
        data-testid="asset-library-compare-empty"
        className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--accent-focus)]">
          <Scale className="h-5 w-5" strokeWidth={1.6} />
        </div>
        <div className="space-y-1">
          <p className="text-[12.5px] font-semibold text-[var(--text-primary)]">
            2 件の候補素材を選択すると並べて比較できます
          </p>
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            左の素材カードの「選択」チェックボックスで 2 件以上選んでください（現在{" "}
            {pickedEntries.length} / 2 件）。
          </p>
        </div>
        {canQuickPick && (
          <button
            type="button"
            data-testid="asset-library-compare-quick-pick-btn"
            onClick={onQuickPickTopTwo}
            className="rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
          >
            表示中の上位 2 件を選択して比較
          </button>
        )}
      </div>
    );
  }

  const report = buildAssetComparisonReport(leftEntry, rightEntry);
  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  const recordHistory = () => {
    setHistory((prev) => pushComparisonHistory(prev, { draft, memos, swapCount }));
  };

  const handleSwapWithHistory = () => {
    recordHistory();
    setSwapCount((prev) => prev + 1);
    onSwapPair(leftEntry.id, rightEntry.id);
    setMemoNotice("候補 A と候補 B を入れ替えました。");
  };

  const handleUndo = () => {
    if (!canUndo) return;
    const res = undoComparisonHistory(history, { draft, memos, swapCount });
    if (!res.snapshot) return;
    const shouldSwap = res.snapshot.swapCount % 2 !== swapCount % 2;
    setHistory(res.stack);
    setDraft(res.snapshot.draft);
    setMemos([...res.snapshot.memos]);
    saveComparisonMemos(res.snapshot.memos);
    setSwapCount(res.snapshot.swapCount);
    if (shouldSwap) onSwapPair(leftEntry.id, rightEntry.id);
    setMemoNotice("直前の比較操作を取り消しました。");
  };

  const handleRedo = () => {
    if (!canRedo) return;
    const res = redoComparisonHistory(history, { draft, memos, swapCount });
    if (!res.snapshot) return;
    const shouldSwap = res.snapshot.swapCount % 2 !== swapCount % 2;
    setHistory(res.stack);
    setDraft(res.snapshot.draft);
    setMemos([...res.snapshot.memos]);
    saveComparisonMemos(res.snapshot.memos);
    setSwapCount(res.snapshot.swapCount);
    if (shouldSwap) onSwapPair(leftEntry.id, rightEntry.id);
    setMemoNotice("取り消した比較操作をやり直しました。");
  };

  const handleSaveMemo = () => {
    setMemoError(null);
    setMemoNotice(null);
    const defaultTitle =
      draft.title.trim() || `${report.left.title} vs ${report.right.title}`.slice(0, 60);
    const res = addComparisonMemo(memos, {
      title: defaultTitle,
      leftTitle: report.left.title,
      rightTitle: report.right.title,
      leftFilename: report.left.originalFilename,
      rightFilename: report.right.originalFilename,
      verdict: draft.verdict,
      note: draft.note,
      favorite: false,
    });
    if (!res.ok || !res.memo) {
      setMemoError(
        res.reason === "empty_title"
          ? "控えタイトルを入力してください。"
          : "同じタイトルの比較控えがすでに登録されています。",
      );
      return;
    }
    recordHistory();
    setMemos(res.memos);
    saveComparisonMemos(res.memos);
    setDraft((prev) => ({ ...prev, title: "" }));
    setMemoNotice(`比較控え「${res.memo.title}」を保存しました。`);
  };

  const handleToggleMemoFavorite = (memoId: string) => {
    recordHistory();
    const next = toggleComparisonMemoFavorite(memos, memoId);
    setMemos(next);
    saveComparisonMemos(next);
  };

  const handleDeleteMemo = (memoId: string) => {
    recordHistory();
    const next = deleteComparisonMemo(memos, memoId);
    setMemos(next);
    saveComparisonMemos(next);
    setMemoNotice("比較控えを削除しました。");
  };

  const handleCopyShareExport = async () => {
    setShareError(null);
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareExportText);
        setShareNotice("クリップボードへコピーしました。");
      } else {
        setShareNotice("プレビュー欄から手動でコピーしてください。");
      }
    } catch {
      setShareError("クリップボードへのコピーに失敗しました。");
    }
  };

  const handleDownloadShareExport = () => {
    setShareError(null);
    try {
      const ext = shareFormat === "markdown" ? "md" : shareFormat === "csv" ? "csv" : "json";
      const mime =
        shareFormat === "markdown"
          ? "text/markdown;charset=utf-8"
          : shareFormat === "csv"
            ? "text/csv;charset=utf-8"
            : "application/json;charset=utf-8";
      const blob = new Blob([shareExportText], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `asset-comparison.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setShareNotice(`asset-comparison.${ext} を保存しました。`);
    } catch {
      setShareError("ファイルの保存に失敗しました。");
    }
  };

  const handleApplyJsonImport = () => {
    setShareError(null);
    setShareNotice(null);
    const res = importAssetComparisonJson(memos, importDraft, importPolicy);
    if (!res.ok) {
      setShareError(res.error ?? "共有 JSON を読み込めませんでした。");
      return;
    }
    if (res.addedCount + res.overwrittenCount + res.renamedCount > 0) {
      recordHistory();
      setMemos([...res.memos]);
      saveComparisonMemos(res.memos);
    }
    const parts = [
      `追加 ${res.addedCount}`,
      `上書き ${res.overwrittenCount}`,
      `別名 ${res.renamedCount}`,
      `見送り ${res.skippedCount}`,
    ];
    if (res.sanitizedCount > 0) parts.push(`補正 ${res.sanitizedCount}`);
    setShareNotice(`取り込み完了（${parts.join(" / ")}）`);
    setImportDraft("");
  };

  const handlePickImportFile = async (file: File | null) => {
    if (!file) return;
    setShareError(null);
    try {
      const text = await file.text();
      setImportDraft(text);
      setShareNotice("共有ファイルを読み込み欄へ反映しました。「読込」で確定します。");
    } catch {
      setShareError("ファイルの読み込みに失敗しました。");
    }
  };

  return (
    <div
      data-testid="asset-library-compare-view"
      className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col overflow-hidden"
    >
      {/* Compare Header Bar */}
      <div className="flex w-full min-w-0 max-w-full shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Scale className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.8} />
          <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
            2 素材の並べて比較
          </span>
          <span
            data-testid="asset-library-compare-rating-verdict"
            className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
          >
            {report.ratingVerdictJa}
          </span>
          {pickedEntries.length > 2 && (
            <span className="text-[10px] text-[var(--text-secondary)]">
              （選択中 {pickedEntries.length} 件の先頭 2 件を表示）
            </span>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="asset-compare-undo-btn"
            disabled={!canUndo}
            onClick={handleUndo}
            title="直前の比較操作を取り消し"
            aria-label="比較操作を取り消し"
            className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-3 w-3" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="asset-compare-redo-btn"
            disabled={!canRedo}
            onClick={handleRedo}
            title="取り消した比較操作をやり直し"
            aria-label="比較操作をやり直し"
            className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-3 w-3" />
            <span>進む</span>
          </button>
          <button
            type="button"
            data-testid="asset-compare-memo-toggle-btn"
            aria-expanded={showMemoDrawer}
            onClick={() => {
              setShowMemoDrawer((prev) => !prev);
              setMemoError(null);
            }}
            className={`flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border px-2 text-[10px] font-medium ${
              showMemoDrawer
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <BookmarkPlus className="h-3 w-3" />
            <span>控え ({memos.length})</span>
          </button>
          <button
            type="button"
            data-testid="asset-compare-share-toggle-btn"
            aria-expanded={showShareDrawer}
            onClick={() => {
              setShowShareDrawer((prev) => !prev);
              setShareNotice(null);
              setShareError(null);
            }}
            className={`flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border px-2 text-[10px] font-medium ${
              showShareDrawer
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Download className="h-3 w-3" />
            <span>共有</span>
          </button>
          <button
            type="button"
            data-testid="asset-library-compare-swap-btn"
            onClick={handleSwapWithHistory}
            className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeftRight className="h-3 w-3" />
            <span>左右入替</span>
          </button>
        </div>
      </div>

      {/* Collapsible Comparison Memo & Archive Drawer */}
      {showMemoDrawer && (
        <div
          data-testid="asset-compare-memo-drawer"
          className="w-full min-w-0 max-w-full shrink-0 space-y-2 overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <input
              type="text"
              data-testid="asset-compare-memo-title-input"
              value={draft.title}
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, title: e.target.value }));
                setMemoError(null);
              }}
              placeholder="控えタイトル（省略時は 2 素材名）"
              className="h-[24px] min-w-[140px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <select
              data-testid="asset-compare-verdict-select"
              aria-label="採否判断"
              value={draft.verdict}
              onChange={(e) => {
                recordHistory();
                setDraft((prev) => ({ ...prev, verdict: e.target.value as ComparisonVerdict }));
              }}
              className="h-[24px] shrink-0 rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
            >
              {COMPARISON_VERDICT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.labelJa}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="asset-compare-memo-save-btn"
              onClick={handleSaveMemo}
              className="h-[24px] shrink-0 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              控えを保存
            </button>
          </div>
          <input
            type="text"
            data-testid="asset-compare-memo-note-input"
            value={draft.note}
            onChange={(e) => {
              recordHistory();
              setDraft((prev) => ({ ...prev, note: e.target.value }));
            }}
            placeholder="採否理由・確認メモ（例: 発色が落ち着いており背景と馴染む）"
            className="h-[24px] w-full min-w-0 max-w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          {memoError && (
            <p
              role="alert"
              data-testid="asset-compare-memo-error"
              className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {memoError}
            </p>
          )}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <input
                type="search"
                data-testid="asset-compare-memo-search-input"
                value={memoSearch}
                onChange={(e) => setMemoSearch(e.target.value)}
                placeholder="比較控えを検索..."
                className="h-[22px] min-w-[120px] max-w-[240px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              {memoSearch.trim().length > 0 && (
                <button
                  type="button"
                  data-testid="asset-compare-memo-search-clear-btn"
                  onClick={() => setMemoSearch("")}
                  className="h-[22px] shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  解除
                </button>
              )}
            </div>
            <span
              data-testid="asset-compare-memo-count"
              className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              表示 {filteredMemos.length} / {memos.length} 件
            </span>
          </div>
          {filteredMemos.length === 0 ? (
            <p
              data-testid="asset-compare-memo-empty"
              className="rounded-[3px] border border-dashed border-[var(--border-subtle)] px-2 py-1.5 text-center text-[10px] text-[var(--text-secondary)]"
            >
              {memos.length === 0
                ? "比較控えはまだありません。「控えを保存」で登録できます。"
                : "条件に一致する比較控えがありません。"}
            </p>
          ) : (
            <div className="max-h-[96px] space-y-1 overflow-y-auto">
              {filteredMemos.map((m, idx) => (
                <div
                  key={m.id}
                  data-testid={`asset-compare-memo-row-${idx}`}
                  className="flex min-w-0 items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px]"
                >
                  <button
                    type="button"
                    data-testid={`asset-compare-memo-fav-${idx}`}
                    aria-pressed={m.favorite}
                    aria-label={`${m.title}を${m.favorite ? "お気に入り解除" : "お気に入り登録"}`}
                    onClick={() => handleToggleMemoFavorite(m.id)}
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border ${
                      m.favorite
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <Star className={`h-2.5 w-2.5 ${m.favorite ? "fill-current" : ""}`} />
                  </button>
                  <div className="min-w-0 flex-1 truncate">
                    <span className="font-semibold text-[var(--text-primary)]">{m.title}</span>
                    <span className="ml-1.5 text-[var(--text-secondary)]">
                      [{getComparisonVerdictLabel(m.verdict)}] {m.note}
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid={`asset-compare-memo-delete-${idx}`}
                    aria-label={`${m.title}を削除`}
                    onClick={() => handleDeleteMemo(m.id)}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Collapsible 3-Format Share & JSON Import Drawer */}
      {showShareDrawer && (
        <div
          data-testid="asset-compare-share-drawer"
          className="w-full min-w-0 max-w-full shrink-0 space-y-1.5 overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex shrink-0 items-center gap-1">
              {(
                [
                  { id: "markdown", label: "Markdown" },
                  { id: "csv", label: "CSV" },
                  { id: "json", label: "JSON" },
                ] as const
              ).map((fmt) => (
                <button
                  key={fmt.id}
                  type="button"
                  data-testid={`asset-compare-export-format-${fmt.id}`}
                  onClick={() => setShareFormat(fmt.id)}
                  className={`h-[24px] shrink-0 rounded-[3px] border px-2 text-[10px] font-medium ${
                    shareFormat === fmt.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {fmt.label}
                </button>
              ))}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="asset-compare-export-copy-btn"
                onClick={() => void handleCopyShareExport()}
                className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3 w-3" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                data-testid="asset-compare-export-download-btn"
                onClick={handleDownloadShareExport}
                className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3 w-3" />
                <span>保存</span>
              </button>
              <button
                type="button"
                aria-label="共有パネルを閉じる"
                onClick={() => setShowShareDrawer(false)}
                className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>

          <pre
            data-testid="asset-compare-export-preview"
            className="max-h-[84px] w-full min-w-0 max-w-full overflow-auto break-all whitespace-pre-wrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-secondary)]"
          >
            {shareExportText}
          </pre>

          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex shrink-0 items-center gap-1.5">
              <label
                htmlFor="asset-compare-import-policy"
                className="shrink-0 text-[10px] font-medium text-[var(--text-secondary)]"
              >
                重複時
              </label>
              <select
                id="asset-compare-import-policy"
                data-testid="asset-compare-import-policy"
                value={importPolicy}
                onChange={(e) => setImportPolicy(e.target.value as AssetComparisonImportPolicy)}
                className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
              >
                <option value="skip">無視</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名追加</option>
              </select>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <input
                ref={importFileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  void handlePickImportFile(file);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                data-testid="asset-compare-import-file-btn"
                onClick={() => importFileInputRef.current?.click()}
                className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <FileUp className="h-3 w-3" />
                <span>ファイル</span>
              </button>
              <button
                type="button"
                data-testid="asset-compare-import-apply-btn"
                onClick={handleApplyJsonImport}
                className="h-[24px] shrink-0 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                読込
              </button>
            </div>
          </div>

          <textarea
            data-testid="asset-compare-import-textarea"
            value={importDraft}
            onChange={(e) => {
              setImportDraft(e.target.value);
              setShareError(null);
            }}
            rows={2}
            placeholder="共有 JSON データを貼り付けて「読込」を押してください"
            className="w-full min-w-0 max-w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />

          {shareNotice && (
            <p
              role="status"
              data-testid="asset-compare-share-notice"
              className="rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
            >
              {shareNotice}
            </p>
          )}
          {shareError && (
            <p
              role="alert"
              data-testid="asset-compare-share-error"
              className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {shareError}
            </p>
          )}
        </div>
      )}

      {memoNotice && (
        <div
          role="status"
          data-testid="asset-compare-notice"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-3 py-1 text-[10px] text-[var(--tone-blue-fg)]"
        >
          <span className="truncate">{memoNotice}</span>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={() => setMemoNotice(null)}
            className="shrink-0 hover:text-[var(--text-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Scrollable Comparison Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {/* Two Side-by-Side Candidate Columns */}
        <div className="grid grid-cols-2 gap-2.5">
          <ComparisonSideColumn
            sideLabel="候補 A"
            sideKey="left"
            entry={leftEntry}
            summary={report.left}
            uniqueTags={report.leftOnlyTags}
            isHigherRated={report.ratingDiff > 0}
            mutating={mutating}
            thumbSrc={resolveThumbSrc(leftEntry)}
            onThumbError={onThumbError}
            onImportEntry={onImportEntry}
            onOpenDetail={onOpenDetail}
          />
          <ComparisonSideColumn
            sideLabel="候補 B"
            sideKey="right"
            entry={rightEntry}
            summary={report.right}
            uniqueTags={report.rightOnlyTags}
            isHigherRated={report.ratingDiff < 0}
            mutating={mutating}
            thumbSrc={resolveThumbSrc(rightEntry)}
            onThumbError={onThumbError}
            onImportEntry={onImportEntry}
            onOpenDetail={onOpenDetail}
          />
        </div>

        {/* Shared Tags & Diff Summary */}
        <div
          data-testid="asset-library-compare-summary"
          className="space-y-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
              <Layers className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>共通タグ・比較要点</span>
            </span>
            <span className="text-[10px] text-[var(--text-secondary)]">
              配置先: <strong className="text-[var(--text-primary)]">{projectName}</strong>
            </span>
          </div>

          {/* Common Tags */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-medium text-[var(--text-secondary)]">共通タグ:</span>
            {report.commonTags.length > 0 ? (
              report.commonTags.map((tag) => (
                <span
                  key={tag}
                  data-testid={`asset-library-compare-common-tag-${tag}`}
                  className="rounded-full border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-emerald-fg)]"
                >
                  #{tag}
                </span>
              ))
            ) : (
              <span className="text-[10.5px] text-[var(--text-secondary)]">共通タグなし</span>
            )}
          </div>

          {/* Script & Prompt Comparison Strip */}
          <div className="space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[10.5px]">
            <div className="text-[var(--text-secondary)]">
              <span className="font-semibold text-[var(--text-primary)]">スクリプト比較: </span>
              <span>{report.scriptComparisonSummaryJa}</span>
            </div>
            <div className="text-[var(--text-secondary)]">
              <span className="font-semibold text-[var(--text-primary)]">プロンプト比較: </span>
              <span>{report.promptComparisonSummaryJa}</span>
            </div>
            {report.geometryComparison && (
              <div className="text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)]">3D 造形比較: </span>
                <span>{report.geometryComparison.summaryJa}</span>
              </div>
            )}
          </div>

          {/* Commonalities vs Differences */}
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
              <div className="mb-1 text-[10px] font-semibold text-[var(--status-ok)]">共通点</div>
              {report.commonalities.length > 0 ? (
                <ul className="space-y-0.5 text-[10.5px] leading-snug text-[var(--text-secondary)]">
                  {report.commonalities.map((item) => (
                    <li key={item}>・{item}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-[10px] text-[var(--text-secondary)]">特筆すべき共通点なし</p>
              )}
            </div>
            <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
              <div className="mb-1 text-[10px] font-semibold text-[var(--status-warn)]">相違点</div>
              {report.differences.length > 0 ? (
                <ul className="space-y-0.5 text-[10.5px] leading-snug text-[var(--text-secondary)]">
                  {report.differences.map((item) => (
                    <li key={item}>・{item}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-[10px] text-[var(--text-secondary)]">主な仕様は一致</p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Footer CTA to jump to Unified Style Bible */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
        <span className="truncate text-[10.5px] text-[var(--text-secondary)]">
          選択中の {pickedEntries.length} 件をお手本にして統一指示書を作成できます
        </span>
        <button
          type="button"
          data-testid="asset-library-compare-to-bible-btn"
          onClick={onOpenStyleBible}
          className="flex h-[28px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
        >
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span>統一制作レシピを作成</span>
        </button>
      </div>
    </div>
  );
}
