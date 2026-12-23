import {
  Bookmark,
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  Redo2,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { AssetLibraryEntryDto_Serialize } from "../../generated/bindings";
import { ASSET_KIND_META } from "./assetLibraryClient";
import {
  buildMultiAssetStyleBible,
  type StyleBibleFormat,
  type StyleBibleSourceCitation,
} from "./assetLibraryStyleBible";
import {
  countStyleBibleParamDiffs,
  createStyleBibleHistory,
  createStyleBibleTemplate,
  deleteStyleBibleTemplate,
  filterAndSortStyleBibleTemplates,
  formatStyleBibleCsv,
  formatStyleBibleJsonPack,
  formatStyleBibleMarkdown,
  formatStyleBibleModeLabel,
  importStyleBibleJsonPack,
  listStyleBibleParamDiffLabels,
  loadCustomStyleBibleTemplates,
  loadFavoriteStyleBibleIds,
  loadStyleBibleAbSlots,
  pushStyleBibleHistory,
  redoStyleBibleHistory,
  type StyleBibleAbSlot,
  type StyleBibleAbState,
  type StyleBibleDuplicatePolicy,
  type StyleBibleExportFormat,
  type StyleBibleHistoryState,
  type StyleBibleTemplate,
  type StyleBibleTemplateParams,
  saveCustomStyleBibleTemplates,
  saveFavoriteStyleBibleIds,
  saveStyleBibleAbSlots,
  toggleFavoriteStyleBibleId,
  undoStyleBibleHistory,
} from "./assetStyleBiblePresetStore";

export interface AssetStyleBiblePanelProps {
  pickedEntries: readonly AssetLibraryEntryDto_Serialize[];
  candidateEntries: readonly AssetLibraryEntryDto_Serialize[];
  worldBibleCitations?: readonly StyleBibleSourceCitation[];
  targetTheme: string;
  format: StyleBibleFormat;
  copied: boolean;
  resolveThumbSrc: (entry: AssetLibraryEntryDto_Serialize) => string;
  onThumbError: (entryId: string) => void;
  onChangeTargetTheme: (theme: string) => void;
  onChangeFormat: (format: StyleBibleFormat) => void;
  onRemoveReference: (entryId: string) => void;
  onCopyBible: (markdown: string, referenceCount: number) => void;
  onQuickPickTopThree: () => void;
  onOpenBibleEntry?: (entryId: string) => void;
}

export function AssetStyleBiblePanel({
  pickedEntries,
  candidateEntries,
  worldBibleCitations = [],
  targetTheme,
  format,
  copied,
  resolveThumbSrc,
  onThumbError,
  onChangeTargetTheme,
  onChangeFormat,
  onRemoveReference,
  onCopyBible,
  onQuickPickTopThree,
  onOpenBibleEntry,
}: AssetStyleBiblePanelProps) {
  const bible = useMemo(
    () =>
      buildMultiAssetStyleBible(pickedEntries, {
        targetTheme,
        format,
        worldBibleCitations,
      }),
    [format, pickedEntries, targetTheme, worldBibleCitations],
  );

  // 独自指示書ひな形・専用50段階履歴・2案A/B比較・3形式共有
  const [historyState, setHistoryState] = useState<StyleBibleHistoryState>(() =>
    createStyleBibleHistory({ format, targetTheme }),
  );
  const [customTemplates, setCustomTemplates] = useState<readonly StyleBibleTemplate[]>(() =>
    loadCustomStyleBibleTemplates(),
  );
  const [favoriteIds, setFavoriteIds] = useState<readonly string[]>(() =>
    loadFavoriteStyleBibleIds(),
  );
  const [abState, setAbState] = useState<StyleBibleAbState>(() => loadStyleBibleAbSlots());
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [templateNameInput, setTemplateNameInput] = useState("");
  const [templateMemoInput, setTemplateMemoInput] = useState("");
  const [templateSearchQuery, setTemplateSearchQuery] = useState("");
  const [exportFormat, setExportFormat] = useState<StyleBibleExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<StyleBibleDuplicatePolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [feedback, setFeedback] = useState<{
    readonly note: string;
    readonly isError: boolean;
  } | null>(null);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  const currentParams: StyleBibleTemplateParams = useMemo(
    () => ({ format, targetTheme }),
    [format, targetTheme],
  );

  const applyParamsWithHistory = (next: StyleBibleTemplateParams) => {
    setHistoryState((prev) => pushStyleBibleHistory(prev, next));
    if (next.format !== format) onChangeFormat(next.format);
    if (next.targetTheme !== targetTheme) onChangeTargetTheme(next.targetTheme);
  };

  const templateListView = useMemo(
    () => filterAndSortStyleBibleTemplates(customTemplates, favoriteIds, templateSearchQuery),
    [customTemplates, favoriteIds, templateSearchQuery],
  );
  const abDiffCount = useMemo(
    () => countStyleBibleParamDiffs(abState.slotA, abState.slotB),
    [abState.slotA, abState.slotB],
  );
  const abDiffLabels = useMemo(
    () => listStyleBibleParamDiffLabels(abState.slotA, abState.slotB),
    [abState.slotA, abState.slotB],
  );
  const canUndo = historyState.past.length > 0;
  const canRedo = historyState.future.length > 0;

  const sharePreview = useMemo(() => {
    const payload = {
      format,
      targetTheme,
      referenceTitles: pickedEntries.map((e) => e.title),
      citationTitles: bible.citations.map((c) =>
        c.disambiguationTag ? `${c.title}（${c.disambiguationTag}）` : c.title,
      ),
      generatedMarkdown: bible.markdown,
      customTemplates,
    };
    if (exportFormat === "markdown") {
      return {
        text: formatStyleBibleMarkdown(payload),
        canExport: true,
        guardReason: null as string | null,
      };
    }
    if (exportFormat === "csv") {
      return {
        text: formatStyleBibleCsv(payload),
        canExport: true,
        guardReason: null as string | null,
      };
    }
    const jsonRes = formatStyleBibleJsonPack(customTemplates, favoriteIds);
    if (!jsonRes.ok) {
      return { text: "", canExport: false, guardReason: jsonRes.error };
    }
    return { text: jsonRes.text, canExport: true, guardReason: null as string | null };
  }, [
    bible.citations,
    bible.markdown,
    customTemplates,
    exportFormat,
    favoriteIds,
    format,
    pickedEntries,
    targetTheme,
  ]);

  const handleUndo = () => {
    if (!canUndo) return;
    const nextHist = undoStyleBibleHistory(historyState);
    setHistoryState(nextHist);
    if (nextHist.present.format !== format) onChangeFormat(nextHist.present.format);
    if (nextHist.present.targetTheme !== targetTheme) {
      onChangeTargetTheme(nextHist.present.targetTheme);
    }
    setFeedback({
      note: `指示書の設定を1段階戻しました（残り ${nextHist.past.length} 段）。`,
      isError: false,
    });
  };

  const handleRedo = () => {
    if (!canRedo) return;
    const nextHist = redoStyleBibleHistory(historyState);
    setHistoryState(nextHist);
    if (nextHist.present.format !== format) onChangeFormat(nextHist.present.format);
    if (nextHist.present.targetTheme !== targetTheme) {
      onChangeTargetTheme(nextHist.present.targetTheme);
    }
    setFeedback({ note: "指示書の設定をやり直しました。", isError: false });
  };

  const handleRecordAb = (slot: StyleBibleAbSlot) => {
    const next: StyleBibleAbState =
      slot === "A"
        ? { ...abState, slotA: currentParams, activeSlot: "A" }
        : { ...abState, slotB: currentParams, activeSlot: "B" };
    setAbState(next);
    saveStyleBibleAbSlots(next);
    setFeedback({ note: `${slot}案に現在の指示書案を記録しました。`, isError: false });
  };

  const handleApplyAb = (slot: StyleBibleAbSlot) => {
    const target = slot === "A" ? abState.slotA : abState.slotB;
    if (!target) return;
    applyParamsWithHistory(target);
    const next: StyleBibleAbState = { ...abState, activeSlot: slot };
    setAbState(next);
    saveStyleBibleAbSlots(next);
    setFeedback({ note: `${slot}案の指示書設定を適用しました。`, isError: false });
  };

  const handleSaveTemplate = () => {
    const res = createStyleBibleTemplate(customTemplates, {
      name: templateNameInput,
      memo: templateMemoInput,
      params: currentParams,
    });
    if (!res.ok) {
      setFeedback({ note: res.error, isError: true });
      return;
    }
    setCustomTemplates(res.templates);
    saveCustomStyleBibleTemplates(res.templates);
    setTemplateNameInput("");
    setTemplateMemoInput("");
    setFeedback({ note: `独自ひな形「${res.template.name}」を保存しました。`, isError: false });
  };

  const handleApplyTemplate = (template: StyleBibleTemplate) => {
    applyParamsWithHistory(template.params);
    setFeedback({ note: `ひな形「${template.name}」を適用しました。`, isError: false });
  };

  const handleToggleFavorite = (templateId: string) => {
    const next = toggleFavoriteStyleBibleId(favoriteIds, templateId);
    setFavoriteIds(next);
    saveFavoriteStyleBibleIds(next);
  };

  const handleDeleteTemplate = (template: StyleBibleTemplate) => {
    const res = deleteStyleBibleTemplate(customTemplates, template.id);
    if (!res.ok) {
      setFeedback({ note: res.error, isError: true });
      return;
    }
    setCustomTemplates(res.templates);
    saveCustomStyleBibleTemplates(res.templates);
    if (favoriteIds.includes(template.id)) {
      const nextFavs = favoriteIds.filter((id) => id !== template.id);
      setFavoriteIds(nextFavs);
      saveFavoriteStyleBibleIds(nextFavs);
    }
    setFeedback({ note: `独自ひな形「${template.name}」を削除しました。`, isError: false });
  };

  const handleCopyShareText = async () => {
    if (!sharePreview.canExport || !sharePreview.text) {
      setFeedback({
        note: sharePreview.guardReason ?? "書き出す内容がありません。",
        isError: true,
      });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sharePreview.text);
      }
      setFeedback({
        note: `${exportFormat === "markdown" ? "Markdown" : exportFormat.toUpperCase()} をコピーしました。`,
        isError: false,
      });
    } catch {
      setFeedback({ note: "クリップボードへのコピーに失敗しました。", isError: true });
    }
  };

  const handleDownloadShareText = () => {
    if (!sharePreview.canExport || !sharePreview.text) {
      setFeedback({
        note: sharePreview.guardReason ?? "書き出す内容がありません。",
        isError: true,
      });
      return;
    }
    if (typeof document === "undefined" || typeof URL === "undefined") return;
    const ext = exportFormat === "markdown" ? "md" : exportFormat;
    const mime =
      exportFormat === "csv"
        ? "text/csv;charset=utf-8"
        : exportFormat === "json"
          ? "application/json;charset=utf-8"
          : "text/markdown;charset=utf-8";
    const blob = new Blob([sharePreview.text], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `style-bible-brief.${ext}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setFeedback({ note: `指示書（${ext.toUpperCase()}）を書き出しました。`, isError: false });
  };

  const handleImportJson = () => {
    const res = importStyleBibleJsonPack(
      importJsonText,
      customTemplates,
      favoriteIds,
      importPolicy,
    );
    if (!res.ok) {
      setFeedback({ note: res.error ?? "JSON の取り込みに失敗しました。", isError: true });
      return;
    }
    setCustomTemplates(res.templates);
    saveCustomStyleBibleTemplates(res.templates);
    setFavoriteIds(res.importedFavorites);
    saveFavoriteStyleBibleIds(res.importedFavorites);
    setImportJsonText("");
    const parts = [
      `追加 ${res.addedCount}`,
      res.overwrittenCount > 0 ? `上書き ${res.overwrittenCount}` : null,
      res.renamedCount > 0 ? `別名 ${res.renamedCount}` : null,
      res.skippedCount > 0 ? `スキップ ${res.skippedCount}` : null,
      res.builtinProtectedCount > 0 ? `既定保護 ${res.builtinProtectedCount}` : null,
      res.sanitizedCount > 0 ? `補正 ${res.sanitizedCount}` : null,
    ].filter(Boolean);
    setFeedback({ note: `JSON を取り込みました（${parts.join("・")}）。`, isError: false });
  };

  const handleImportFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportJsonText(reader.result);
        setFeedback({
          note: "JSON ファイルを読み込みました。「取込実行」を押してください。",
          isError: false,
        });
      }
    };
    reader.onerror = () => {
      setFeedback({ note: "JSON ファイルの読み込みに失敗しました。", isError: true });
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  };

  if (pickedEntries.length < 2) {
    const canQuickPick = candidateEntries.length >= 2;
    return (
      <div
        data-testid="asset-library-style-bible-empty"
        className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--accent-focus)]">
          <BookOpen className="h-5 w-5" strokeWidth={1.6} />
        </div>
        <div className="space-y-1">
          <p className="text-[12.5px] font-semibold text-[var(--text-primary)]">
            2〜5 件のお手本素材を選ぶと統一制作指示書を作成できます
          </p>
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            シリーズでテイスト・品質水準を揃えたい採用済み素材を左の一覧から複数チェックしてください（現在{" "}
            {pickedEntries.length} 件選択中）。
          </p>
        </div>
        {canQuickPick && (
          <button
            type="button"
            data-testid="asset-library-bible-quick-pick-btn"
            onClick={onQuickPickTopThree}
            className="rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            表示中の上位 {Math.min(3, candidateEntries.length)} 件をお手本に選ぶ
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="asset-library-style-bible-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.8} />
          <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
            統一スタイルバイブル（AI 制作指示書）
          </span>
          <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
            お手本 {pickedEntries.length} 件 · 平均 ★{bible.averageRating}
          </span>
        </div>

        {/* Output Format Switcher */}
        <fieldset
          aria-label="指示書の出力形式"
          className="m-0 flex items-center gap-0.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px]"
        >
          <button
            type="button"
            data-testid="asset-library-bible-format-standard"
            aria-pressed={format === "standard"}
            onClick={() => applyParamsWithHistory({ format: "standard", targetTheme })}
            className={`h-[22px] whitespace-nowrap rounded-[3px] px-2 text-[10px] font-medium transition-colors ${
              format === "standard"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            標準（日英併記）
          </button>
          <button
            type="button"
            data-testid="asset-library-bible-format-compact"
            aria-pressed={format === "compact"}
            onClick={() => applyParamsWithHistory({ format: "compact", targetTheme })}
            className={`h-[22px] whitespace-nowrap rounded-[3px] px-2 text-[10px] font-medium transition-colors ${
              format === "compact"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            コンパクト版
          </button>
        </fieldset>
      </div>

      {/* Compact Workflow Ops Bar */}
      <div
        data-testid="style-bible-ops-bar"
        className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-3 py-1.5 text-[10px]"
      >
        <button
          type="button"
          data-testid="style-bible-undo-btn"
          aria-label="指示書の設定を1段階戻す"
          disabled={!canUndo}
          onClick={handleUndo}
          className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Undo2 className="h-3 w-3 shrink-0" />
          <span>戻す</span>
        </button>
        <button
          type="button"
          data-testid="style-bible-redo-btn"
          aria-label="指示書の設定をやり直す"
          disabled={!canRedo}
          onClick={handleRedo}
          className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Redo2 className="h-3 w-3 shrink-0" />
          <span>やり直し</span>
        </button>

        <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-[var(--border-default)]" />

        <div data-testid="style-bible-ab-bar" className="flex items-center gap-1">
          <button
            type="button"
            data-testid="style-bible-ab-apply-a"
            aria-label="A案の指示書へ切替"
            disabled={!abState.slotA}
            onClick={() => handleApplyAb("A")}
            className={`h-[22px] whitespace-nowrap rounded-[3px] border px-2 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              abState.activeSlot === "A" && abState.slotA
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            A案
          </button>
          <button
            type="button"
            data-testid="style-bible-ab-record-a"
            aria-label="現在の指示書をA案へ記録"
            onClick={() => handleRecordAb("A")}
            className="h-[22px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
          >
            記録
          </button>
          <button
            type="button"
            data-testid="style-bible-ab-apply-b"
            aria-label="B案の指示書へ切替"
            disabled={!abState.slotB}
            onClick={() => handleApplyAb("B")}
            className={`h-[22px] whitespace-nowrap rounded-[3px] border px-2 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              abState.activeSlot === "B" && abState.slotB
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            B案
          </button>
          <button
            type="button"
            data-testid="style-bible-ab-record-b"
            aria-label="現在の指示書をB案へ記録"
            onClick={() => handleRecordAb("B")}
            className="h-[22px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
          >
            記録
          </button>
          <span
            data-testid="style-bible-ab-diff-badge"
            title={
              abDiffLabels.length > 0 ? `差分項目: ${abDiffLabels.join(" / ")}` : "A/B 差分なし"
            }
            className={`inline-flex h-[22px] items-center whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium tabular-nums ${
              abDiffCount > 0
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            }`}
          >
            差分 {abDiffCount}
          </span>
        </div>

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            data-testid="style-bible-templates-toggle-btn"
            aria-expanded={templatesOpen}
            onClick={() => setTemplatesOpen((prev) => !prev)}
            className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] ${
              templatesOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Bookmark className="h-3 w-3 shrink-0" />
            <span>ひな形</span>
          </button>
          <button
            type="button"
            data-testid="style-bible-share-toggle-btn"
            aria-expanded={shareOpen}
            onClick={() => setShareOpen((prev) => !prev)}
            className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Share2 className="h-3 w-3 shrink-0" />
            <span>共有</span>
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {feedback && (
          <p
            role={feedback.isError ? "alert" : "status"}
            data-testid="style-bible-feedback"
            className={`rounded-[4px] border px-2.5 py-1.5 text-[10px] ${
              feedback.isError
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--tone-cyan-fg)]"
            }`}
          >
            {feedback.note}
          </p>
        )}

        {templatesOpen && (
          <div
            data-testid="style-bible-template-drawer"
            className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                data-testid="style-bible-template-name-input"
                value={templateNameInput}
                onChange={(e) => setTemplateNameInput(e.target.value)}
                placeholder="ひな形名（例: 春キャンペーン用）"
                aria-label="保存するひな形名"
                className="h-[26px] min-w-[160px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <input
                type="text"
                data-testid="style-bible-template-memo-input"
                value={templateMemoInput}
                onChange={(e) => setTemplateMemoInput(e.target.value)}
                placeholder="メモ（任意）"
                aria-label="ひな形のメモ"
                className="h-[26px] min-w-[140px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <button
                type="button"
                data-testid="style-bible-template-save-btn"
                onClick={handleSaveTemplate}
                className="h-[26px] shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                保存
              </button>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  data-testid="style-bible-template-search-input"
                  value={templateSearchQuery}
                  onChange={(e) => setTemplateSearchQuery(e.target.value)}
                  placeholder="ひな形を検索"
                  aria-label="ひな形を検索"
                  className="h-[24px] w-full rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-6 pl-6 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                {templateSearchQuery && (
                  <button
                    type="button"
                    data-testid="style-bible-template-search-clear"
                    aria-label="検索をクリア"
                    onClick={() => setTemplateSearchQuery("")}
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              <span
                data-testid="style-bible-template-count"
                className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)] tabular-nums"
              >
                表示 {templateListView.items.length} / {templateListView.totalCount} 件
              </span>
            </div>

            <div
              data-testid="style-bible-template-list"
              className="grid max-h-[168px] grid-cols-1 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-2"
            >
              {templateListView.items.length === 0 ? (
                <p className="col-span-full rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2.5 text-center text-[10px] text-[var(--text-secondary)]">
                  一致するひな形が見つかりませんでした。
                </p>
              ) : (
                templateListView.items.map((tpl) => {
                  const isFav = favoriteIds.includes(tpl.id);
                  return (
                    <div
                      key={tpl.id}
                      data-testid={`style-bible-template-item-${tpl.id}`}
                      className="flex min-w-0 flex-col gap-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
                    >
                      <div className="flex min-w-0 items-center gap-1">
                        <button
                          type="button"
                          data-testid={`style-bible-template-fav-${tpl.id}`}
                          aria-label={`${tpl.name}をお気に入り${isFav ? "解除" : "登録"}`}
                          aria-pressed={isFav}
                          onClick={() => handleToggleFavorite(tpl.id)}
                          className={`shrink-0 rounded-[2px] p-0.5 ${
                            isFav
                              ? "text-[var(--tone-amber-fg)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <Star className="h-3 w-3" fill={isFav ? "currentColor" : "none"} />
                        </button>
                        <span className="min-w-0 flex-1 truncate text-[10px] font-semibold text-[var(--text-primary)]">
                          {tpl.name}
                        </span>
                        {tpl.builtin && (
                          <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                            既定
                          </span>
                        )}
                        <button
                          type="button"
                          data-testid={`style-bible-template-delete-${tpl.id}`}
                          aria-label={tpl.builtin ? `${tpl.name}は削除保護中` : `${tpl.name}を削除`}
                          disabled={tpl.builtin}
                          onClick={() => handleDeleteTemplate(tpl)}
                          className="shrink-0 rounded-[2px] border border-transparent p-0.5 text-[var(--btn-danger-fg)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                      <p className="truncate text-[10px] text-[var(--text-secondary)]">
                        {formatStyleBibleModeLabel(tpl.params.format)}
                        {tpl.params.targetTheme ? ` · ${tpl.params.targetTheme}` : ""}
                      </p>
                      {tpl.memo && (
                        <p className="truncate text-[10px] text-[var(--text-secondary)]">
                          {tpl.memo}
                        </p>
                      )}
                      <button
                        type="button"
                        data-testid={`style-bible-template-apply-${tpl.id}`}
                        onClick={() => handleApplyTemplate(tpl)}
                        className="mt-auto flex h-[22px] w-full items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                      >
                        適用
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {shareOpen && (
          <div
            data-testid="style-bible-share-drawer"
            className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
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
                    data-testid={`style-bible-share-fmt-${fmt}`}
                    aria-pressed={exportFormat === fmt}
                    onClick={() => setExportFormat(fmt)}
                    className={`h-[24px] whitespace-nowrap rounded-[3px] border px-2.5 text-[10px] font-medium ${
                      exportFormat === fmt
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="style-bible-share-copy-btn"
                  disabled={!sharePreview.canExport}
                  onClick={() => void handleCopyShareText()}
                  className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Copy className="h-3 w-3 shrink-0" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="style-bible-share-download-btn"
                  disabled={!sharePreview.canExport}
                  onClick={handleDownloadShareText}
                  className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Download className="h-3 w-3 shrink-0" />
                  <span>書き出し</span>
                </button>
              </div>
            </div>

            {sharePreview.guardReason ? (
              <p
                role="alert"
                data-testid="style-bible-share-guard"
                className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-2 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {sharePreview.guardReason}
              </p>
            ) : (
              <textarea
                readOnly
                rows={4}
                data-testid="style-bible-share-preview"
                aria-label="書き出しプレビュー"
                value={sharePreview.text}
                className="w-full resize-none rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            )}

            <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
              <div className="flex flex-wrap items-center gap-2">
                <div
                  data-testid="style-bible-import-policy-row"
                  className="flex items-center gap-1.5"
                >
                  <label
                    htmlFor="style-bible-import-policy"
                    className="shrink-0 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]"
                  >
                    重複時
                  </label>
                  <select
                    id="style-bible-import-policy"
                    data-testid="style-bible-import-policy-select"
                    value={importPolicy}
                    onChange={(e) => setImportPolicy(e.target.value as StyleBibleDuplicatePolicy)}
                    className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[10px] text-[var(--select-fg)]"
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名保存</option>
                  </select>
                </div>

                <input
                  ref={importFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportFileSelect}
                  className="hidden"
                />

                <div className="ml-auto flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="style-bible-import-file-btn"
                    onClick={() => importFileInputRef.current?.click()}
                    className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>ファイル</span>
                  </button>
                  <button
                    type="button"
                    data-testid="style-bible-import-apply-btn"
                    onClick={handleImportJson}
                    className="inline-flex h-[24px] items-center whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    取込実行
                  </button>
                </div>
              </div>

              <textarea
                rows={2}
                data-testid="style-bible-import-textarea"
                value={importJsonText}
                onChange={(e) => setImportJsonText(e.target.value)}
                placeholder="取り込む JSON パックを貼り付け"
                aria-label="取り込む JSON データ"
                className="w-full resize-none rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>
          </div>
        )}
        {/* Selected Reference Thumbnail Strip */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10.5px]">
            <span className="font-semibold text-[var(--text-secondary)]">
              束ねたお手本素材（{pickedEntries.length} / 5 件）
            </span>
            <span className="text-[10px] text-[var(--text-secondary)]">
              推奨形式: {bible.fileExtensions.join(" / ")}
            </span>
          </div>
          <div
            data-testid="asset-library-bible-references"
            className="flex gap-2 overflow-x-auto pb-1"
          >
            {pickedEntries.map((entry, idx) => {
              const kindMeta = ASSET_KIND_META[entry.kind];
              return (
                <div
                  key={entry.id}
                  data-testid={`asset-library-bible-ref-${entry.id}`}
                  className="flex w-[156px] shrink-0 items-center gap-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="relative h-[40px] w-[46px] shrink-0 overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                    <img
                      src={resolveThumbSrc(entry)}
                      alt={entry.title}
                      onError={() => onThumbError(entry.id)}
                      className="h-full w-full object-cover"
                    />
                    <span className="absolute left-0.5 top-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-1 text-[10px] font-bold tabular-nums text-[var(--text-primary)]">
                      #{idx + 1}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[10.5px] font-semibold text-[var(--text-primary)]">
                      {entry.title}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <span style={{ color: kindMeta.badgeText }}>{kindMeta.shortLabelJa}</span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-0.5 text-[var(--status-warn)]">
                        <Star className="h-2.5 w-2.5 fill-current" />
                        {entry.recipe.rating}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`お手本から「${entry.title}」を外す`}
                    onClick={() => onRemoveReference(entry.id)}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Target Theme Input */}
        <label className="block space-y-1">
          <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
            次に作りたい素材・テーマ（任意）
          </span>
          <input
            type="text"
            data-testid="asset-library-bible-theme-input"
            value={targetTheme}
            onChange={(event) =>
              applyParamsWithHistory({ format, targetTheme: event.target.value })
            }
            placeholder="例: 同じテイストのコーヒーミル 3D モデル"
            className="h-[32px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
        </label>

        {/* Extracted Style Summary Pills */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[10px]">
          <span className="font-semibold text-[var(--text-secondary)]">共通ルール:</span>
          {bible.commonTags.length > 0 ? (
            bible.commonTags.map((tag) => (
              <span
                key={tag}
                className="rounded-full border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 font-medium text-[var(--tone-emerald-fg)]"
              >
                共通 #{tag}
              </span>
            ))
          ) : (
            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[var(--text-secondary)]">
              横断テイスト統合（タグ {bible.allTags.length} 種）
            </span>
          )}
          {bible.scriptLanguages.map((lang) => (
            <span
              key={lang}
              className="rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 font-mono text-[var(--tone-blue-fg)]"
            >
              {lang}
            </span>
          ))}
        </div>

        {/* Linked World Bible Citations */}
        {bible.citations.length > 0 && (
          <div
            data-testid="asset-library-bible-world-citations"
            className="space-y-1.5 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-2"
          >
            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <span className="flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                <BookOpen className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>出典となる設定資料（{bible.citations.length} 件を自動引用）</span>
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {bible.citations.map((cite) => (
                <button
                  key={cite.entryId}
                  type="button"
                  data-testid={`asset-library-bible-cite-${cite.entryId}`}
                  disabled={!onOpenBibleEntry}
                  onClick={() => onOpenBibleEntry?.(cite.entryId)}
                  className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-default"
                >
                  <span className="text-[var(--text-secondary)]">[{cite.kindLabelJa}]</span>
                  <span className="font-semibold">
                    {cite.title}
                    {cite.disambiguationTag ? `（${cite.disambiguationTag}）` : ""}
                  </span>
                  {onOpenBibleEntry && (
                    <ExternalLink className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Generated Markdown Preview */}
        <div className="overflow-hidden rounded-[6px] border border-[var(--tone-blue-border)] bg-[var(--bg-canvas)]">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2.5 py-1.5 text-[10px]">
            <span className="font-semibold text-[var(--tone-blue-fg)]">
              生成済み AI 制作指示書プレビュー（Markdown）
            </span>
            <span className="font-mono tabular-nums text-[var(--text-secondary)]">
              {bible.markdown.length.toLocaleString("ja-JP")} 文字
            </span>
          </div>
          <pre
            data-testid="asset-library-bible-preview"
            className="max-h-[280px] select-text overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[10.5px] leading-relaxed text-[var(--text-primary)] xl:max-h-[380px]"
          >
            {bible.markdown}
          </pre>
        </div>
      </div>

      {/* Sticky Footer CTA */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2.5">
        <span className="truncate text-[10.5px] text-[var(--text-secondary)]">
          Codex / Antigravity / Claude / Blender AI へそのまま貼り付け可能
        </span>
        <button
          type="button"
          data-testid="asset-library-copy-bible-btn"
          onClick={() => onCopyBible(bible.markdown, pickedEntries.length)}
          className="flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] bg-[var(--accent-focus)] px-3.5 text-[12px] font-semibold text-[var(--accent-on-solid)] shadow-sm transition-colors enabled:hover:brightness-110"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-[var(--accent-on-solid)]" strokeWidth={2.2} />
          ) : (
            <Copy className="h-3.5 w-3.5" strokeWidth={2} />
          )}
          <span>{copied ? "統一レシピをコピー済み" : "統一レシピをコピー"}</span>
        </button>
      </div>
    </div>
  );
}
