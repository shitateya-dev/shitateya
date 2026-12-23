import {
  Bookmark,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  Layers,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { DEFAULT_SUBTITLE_STYLE } from "../../app/studioTypes";
import type { SubtitleCueDto, SubtitleStyleDto } from "../../generated/bindings";
import {
  buildSubtitleOutlineShadow,
  evaluateKaraokeCueState,
  hexColorToRgba,
  isKaraokeSubtitleConfigActive,
  KARAOKE_MODE_OPTIONS,
  KARAOKE_STYLE_PRESETS,
  type KaraokeMode,
  type KaraokePresetId,
  type KaraokeSubtitleConfig,
  type SubtitleBroadcastStylePreset,
} from "./karaokeSubtitleEngine";
import {
  countKaraokeParamDiffs,
  createKaraokeHistory,
  createKaraokeRecipe,
  deleteKaraokeRecipe,
  extractKaraokeStyleParams,
  filterAndSortKaraokeRecipes,
  formatKaraokeCsv,
  formatKaraokeJsonPack,
  formatKaraokeMarkdown,
  formatKaraokeRecipeSummary,
  importKaraokeJsonPack,
  type KaraokeAbSlot,
  type KaraokeAbState,
  type KaraokeCustomRecipe,
  type KaraokeDuplicatePolicy,
  type KaraokeExportFormat,
  type KaraokeHistoryState,
  type KaraokePresetStyleParams,
  listKaraokeParamDiffLabels,
  loadCustomKaraokeRecipes,
  loadFavoriteKaraokeRecipeIds,
  loadKaraokeAbSlots,
  loadKaraokeClipboard,
  pushKaraokeHistory,
  redoKaraokeHistory,
  saveCustomKaraokeRecipes,
  saveFavoriteKaraokeRecipeIds,
  saveKaraokeAbSlots,
  saveKaraokeClipboard,
  toggleFavoriteKaraokeRecipe,
  undoKaraokeHistory,
} from "./karaokeSubtitlePresetStore";

export interface KaraokeSubtitlePanelProps {
  readonly config: KaraokeSubtitleConfig;
  readonly selectedCue: SubtitleCueDto | null;
  readonly cueCount: number;
  readonly playheadMs: number;
  readonly busy?: boolean;
  readonly statusMessage?: string | null;
  readonly onSelectPreset: (presetId: KaraokePresetId) => void;
  readonly onPatchConfig: (patch: Partial<KaraokeSubtitleConfig>) => void;
  readonly onApplyToSelected: () => void;
  readonly onApplyToAll: () => void;
  readonly onReset: () => void;
}

function resolveFontFamilyCss(fontFamily: string): string {
  return fontFamily === "Sans" ? '"Noto Sans JP", "Inter", system-ui, sans-serif' : fontFamily;
}

export function isDarkHexColor(hex: string): boolean {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(clean)) return false;
  const full =
    clean.length === 3 ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2] : clean;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 70;
}

function PresetMiniSwatch({ preset }: { readonly preset: SubtitleBroadcastStylePreset }) {
  const tokens = preset.sampleText.includes("|")
    ? preset.sampleText.split("|").slice(0, 3)
    : [preset.sampleText.slice(0, 2), preset.sampleText.slice(2, 5), preset.sampleText.slice(5, 7)];
  const outlineShadow = buildSubtitleOutlineShadow(
    preset.outlineColor,
    Math.min(1.5, preset.outlineWidth * 0.35),
    null,
  );
  const activeUsesPill = preset.karaokeMode !== "off" && preset.activePillOpacity > 0.05;
  const activeShadow =
    activeUsesPill && isDarkHexColor(preset.activeHighlightColor) ? "none" : outlineShadow;

  return (
    <div
      aria-hidden="true"
      className="flex h-[28px] w-full items-center justify-center overflow-hidden rounded-[2px] bg-[#0b0d12] px-1"
    >
      <span
        className="inline-flex max-w-full items-center gap-0.5 truncate px-1.5 py-0.5 text-[10px] leading-tight"
        style={{
          fontFamily: resolveFontFamilyCss(preset.fontFamily),
          fontWeight: preset.fontWeight,
          letterSpacing: `${Math.min(0.04, preset.letterSpacingEm)}em`,
          backgroundColor:
            preset.boxBackgroundOpacity > 0.01
              ? hexColorToRgba(preset.boxBackground, preset.boxBackgroundOpacity)
              : "transparent",
          border: preset.boxBorderColor ? `1px solid ${preset.boxBorderColor}` : undefined,
          borderRadius: `${Math.min(6, preset.boxBorderRadiusPx)}px`,
        }}
      >
        <span style={{ color: preset.passedColor, textShadow: outlineShadow }}>{tokens[0]}</span>
        <span
          className="rounded-[2px] px-0.5"
          style={{
            color: preset.activeHighlightColor,
            textShadow: activeShadow,
            backgroundColor: activeUsesPill
              ? hexColorToRgba(preset.activePillColor, preset.activePillOpacity)
              : "transparent",
          }}
        >
          {tokens[1] || "強調"}
        </span>
        <span
          style={{
            color: preset.textColor,
            opacity: preset.unreachedOpacity,
            textShadow: outlineShadow,
          }}
        >
          {tokens[2] || ""}
        </span>
      </span>
    </div>
  );
}

function KaraokeInlinePreview({
  config,
  previewCue,
  previewPlayheadMs,
  baseStyle,
}: {
  readonly config: KaraokeSubtitleConfig;
  readonly previewCue: Pick<SubtitleCueDto, "id" | "startMs" | "endMs" | "text">;
  readonly previewPlayheadMs: number;
  readonly baseStyle: SubtitleStyleDto;
}) {
  const evaluation = useMemo(
    () => evaluateKaraokeCueState(previewCue, previewPlayheadMs, config),
    [config, previewCue, previewPlayheadMs],
  );
  const outlineShadow = buildSubtitleOutlineShadow(
    baseStyle.outlineColorHex || "#000000",
    Math.min(2.5, (baseStyle.outlineWidth ?? 2) * 0.45),
    null,
  );
  const activeShadow =
    config.activePillOpacity > 0.5 && isDarkHexColor(config.activeHighlightColor)
      ? "none"
      : buildSubtitleOutlineShadow(
          baseStyle.outlineColorHex || "#000000",
          Math.min(2.5, (baseStyle.outlineWidth ?? 2) * 0.45),
          config.activeGlowColor,
        );
  const boxBg =
    (baseStyle.backgroundOpacity ?? 0) > 0.01
      ? hexColorToRgba(baseStyle.backgroundHex || "#000000", baseStyle.backgroundOpacity ?? 0.45)
      : "transparent";

  return (
    <div
      data-testid="karaoke-inline-preview"
      data-karaoke-mode={config.karaokeMode}
      data-karaoke-active-index={String(evaluation.activeTokenIndex)}
      className="flex min-h-[44px] w-full items-center justify-center overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[#0c0e13] px-2 py-2"
    >
      <div
        className="inline-flex max-w-full flex-col items-center gap-0.5 px-2 py-1 text-center text-[13px] leading-snug"
        style={{
          fontFamily: resolveFontFamilyCss(baseStyle.fontFamily),
          fontWeight: config.fontWeight,
          letterSpacing: `${config.letterSpacingEm}em`,
          backgroundColor: boxBg,
          border: config.boxBorderColor ? `1px solid ${config.boxBorderColor}` : undefined,
          borderRadius: `${config.boxBorderRadiusPx}px`,
        }}
      >
        {config.karaokeMode === "off" ? (
          <span
            className="whitespace-pre-wrap"
            style={{
              color: baseStyle.colorHex || "#ffffff",
              textShadow: outlineShadow,
            }}
          >
            {evaluation.displayText}
          </span>
        ) : config.karaokeMode === "sweep" ? (
          evaluation.lines.map((line) => {
            const clipRightPct = Math.max(0, Math.min(100, (1 - line.sweepProgress) * 100));
            return (
              <span key={line.lineIndex} className="relative inline-block whitespace-pre">
                <span
                  style={{
                    color: baseStyle.colorHex || "#ffffff",
                    opacity: config.unreachedOpacity,
                    textShadow: outlineShadow,
                  }}
                >
                  {line.text}
                </span>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    color: config.activeHighlightColor,
                    textShadow: activeShadow,
                    clipPath: `inset(0 ${clipRightPct.toFixed(2)}% 0 0)`,
                  }}
                >
                  {line.text}
                </span>
              </span>
            );
          })
        ) : (
          evaluation.lines.map((line) => (
            <span
              key={line.lineIndex}
              className="inline-flex flex-wrap items-baseline justify-center"
            >
              {line.tokens.map((item) => {
                const isActive = item.phase === "active";
                const isPassed = item.phase === "passed";
                const pillBg =
                  isActive && config.activePillOpacity > 0.01
                    ? hexColorToRgba(config.activePillColor, config.activePillOpacity)
                    : "transparent";
                return (
                  <span
                    key={item.token.index}
                    data-preview-phase={item.phase}
                    className="inline-block rounded-[2px] transition-transform duration-75"
                    style={{
                      marginLeft: item.token.leadingSpace ? "0.28em" : undefined,
                      paddingInline:
                        isActive && config.activePillOpacity > 0.01 ? "3px" : undefined,
                      color: isActive
                        ? config.activeHighlightColor
                        : isPassed
                          ? config.passedColor
                          : baseStyle.colorHex || "#ffffff",
                      opacity: item.phase === "upcoming" ? config.unreachedOpacity : 1,
                      backgroundColor: pillBg,
                      textShadow: isActive ? activeShadow : outlineShadow,
                      transform:
                        isActive && config.activeScale > 1.001
                          ? `scale(${config.activeScale.toFixed(2)})`
                          : undefined,
                    }}
                  >
                    {item.token.text}
                  </span>
                );
              })}
            </span>
          ))
        )}
      </div>
    </div>
  );
}

export function KaraokeSubtitlePanel({
  config,
  selectedCue,
  cueCount,
  playheadMs,
  busy = false,
  statusMessage = null,
  onSelectPreset,
  onPatchConfig,
  onApplyToSelected,
  onApplyToAll,
  onReset,
}: KaraokeSubtitlePanelProps) {
  const [manualPreviewPct, setManualPreviewPct] = useState<number | null>(null);
  const scrubberDrafts = useStudioRangeSliderDrafts();
  const prevCueIdRef = useRef<string | null>(selectedCue?.id ?? null);

  // 独自スタイルレシピ・コピー貼付・2案A/B比較・専用50段階履歴・3形式共有
  const currentStyleParams: KaraokePresetStyleParams = useMemo(
    () => extractKaraokeStyleParams(config),
    [config],
  );
  const [historyState, setHistoryState] = useState<KaraokeHistoryState>(() =>
    createKaraokeHistory(extractKaraokeStyleParams(config)),
  );
  const [customRecipes, setCustomRecipes] = useState<readonly KaraokeCustomRecipe[]>(() =>
    loadCustomKaraokeRecipes(),
  );
  const [favoriteIds, setFavoriteIds] = useState<readonly string[]>(() =>
    loadFavoriteKaraokeRecipeIds(),
  );
  const [clipboardParams, setClipboardParams] = useState<KaraokePresetStyleParams | null>(() =>
    loadKaraokeClipboard(),
  );
  const [abState, setAbState] = useState<KaraokeAbState>(() => loadKaraokeAbSlots());
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [recipeNameInput, setRecipeNameInput] = useState("");
  const [recipeMemoInput, setRecipeMemoInput] = useState("");
  const [recipeSearchQuery, setRecipeSearchQuery] = useState("");
  const [exportFormat, setExportFormat] = useState<KaraokeExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<KaraokeDuplicatePolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [feedback, setFeedback] = useState<{
    readonly note: string;
    readonly isError: boolean;
  } | null>(null);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  const patchConfigWithHistory = (patch: Partial<KaraokeSubtitleConfig>) => {
    const nextParams = extractKaraokeStyleParams({ ...config, ...patch });
    setHistoryState((prev) => pushKaraokeHistory(prev, nextParams));
    onPatchConfig(patch);
  };

  const applyFullParamsWithHistory = (params: KaraokePresetStyleParams) => {
    setHistoryState((prev) => pushKaraokeHistory(prev, params));
    onPatchConfig({
      karaokeMode: params.karaokeMode,
      activeHighlightColor: params.activeHighlightColor,
      activePillColor: params.activePillColor,
      passedColor: params.passedColor,
      activePillOpacity: params.activePillOpacity,
      unreachedOpacity: params.unreachedOpacity,
      activeScale: params.activeScale,
    });
  };

  const recipeListView = useMemo(
    () => filterAndSortKaraokeRecipes(customRecipes, favoriteIds, recipeSearchQuery),
    [customRecipes, favoriteIds, recipeSearchQuery],
  );
  const abDiffCount = useMemo(
    () => countKaraokeParamDiffs(abState.slotA, abState.slotB),
    [abState.slotA, abState.slotB],
  );
  const abDiffLabels = useMemo(
    () => listKaraokeParamDiffLabels(abState.slotA, abState.slotB),
    [abState.slotA, abState.slotB],
  );
  const canUndo = historyState.past.length > 0;
  const canRedo = historyState.future.length > 0;

  const sharePreview = useMemo(() => {
    const payload = {
      params: currentStyleParams,
      customRecipes,
      cueName: selectedCue?.text,
    };
    if (exportFormat === "markdown") {
      return {
        text: formatKaraokeMarkdown(payload),
        canExport: true,
        guardReason: null as string | null,
      };
    }
    if (exportFormat === "csv") {
      return {
        text: formatKaraokeCsv(payload),
        canExport: true,
        guardReason: null as string | null,
      };
    }
    const jsonRes = formatKaraokeJsonPack(customRecipes, favoriteIds);
    if (!jsonRes.ok) {
      return { text: "", canExport: false, guardReason: jsonRes.error };
    }
    return { text: jsonRes.text, canExport: true, guardReason: null as string | null };
  }, [currentStyleParams, customRecipes, exportFormat, favoriteIds, selectedCue?.text]);

  const handleUndo = () => {
    if (busy || !canUndo) return;
    const nextHist = undoKaraokeHistory(historyState);
    setHistoryState(nextHist);
    onPatchConfig({ ...nextHist.present });
    setFeedback({
      note: `スタイルを1段階戻しました（残り ${nextHist.past.length} 段）。`,
      isError: false,
    });
  };

  const handleRedo = () => {
    if (busy || !canRedo) return;
    const nextHist = redoKaraokeHistory(historyState);
    setHistoryState(nextHist);
    onPatchConfig({ ...nextHist.present });
    setFeedback({ note: "スタイルをやり直しました。", isError: false });
  };

  const handleCopyStyle = () => {
    if (busy) return;
    setClipboardParams(currentStyleParams);
    saveKaraokeClipboard(currentStyleParams);
    setFeedback({ note: "現在のカラオケスタイルをコピーしました。", isError: false });
  };

  const handlePasteStyle = () => {
    if (busy || !clipboardParams) return;
    applyFullParamsWithHistory(clipboardParams);
    setFeedback({ note: "コピーしたスタイルを貼り付けました。", isError: false });
  };

  const handleRecordAb = (slot: KaraokeAbSlot) => {
    if (busy) return;
    const next: KaraokeAbState =
      slot === "A"
        ? { ...abState, slotA: currentStyleParams, activeSlot: "A" }
        : { ...abState, slotB: currentStyleParams, activeSlot: "B" };
    setAbState(next);
    saveKaraokeAbSlots(next);
    setFeedback({ note: `${slot}案に現在のスタイルを記録しました。`, isError: false });
  };

  const handleApplyAb = (slot: KaraokeAbSlot) => {
    if (busy) return;
    const target = slot === "A" ? abState.slotA : abState.slotB;
    if (!target) return;
    applyFullParamsWithHistory(target);
    const next: KaraokeAbState = { ...abState, activeSlot: slot };
    setAbState(next);
    saveKaraokeAbSlots(next);
    setFeedback({ note: `${slot}案のスタイルを適用しました。`, isError: false });
  };

  const handleSaveRecipe = () => {
    if (busy) return;
    const res = createKaraokeRecipe(customRecipes, {
      name: recipeNameInput,
      memo: recipeMemoInput,
      params: currentStyleParams,
    });
    if (!res.ok) {
      setFeedback({ note: res.error, isError: true });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomKaraokeRecipes(res.recipes);
    setRecipeNameInput("");
    setRecipeMemoInput("");
    setFeedback({ note: `独自レシピ「${res.recipe.name}」を保存しました。`, isError: false });
  };

  const handleApplyRecipe = (recipe: KaraokeCustomRecipe) => {
    if (busy) return;
    applyFullParamsWithHistory(recipe.params);
    setFeedback({ note: `レシピ「${recipe.name}」を適用しました。`, isError: false });
  };

  const handleToggleFavorite = (recipeId: string) => {
    if (busy) return;
    const next = toggleFavoriteKaraokeRecipe(favoriteIds, recipeId);
    setFavoriteIds(next);
    saveFavoriteKaraokeRecipeIds(next);
  };

  const handleDeleteRecipe = (recipe: KaraokeCustomRecipe) => {
    if (busy) return;
    const res = deleteKaraokeRecipe(customRecipes, recipe.id);
    if (!res.ok) {
      setFeedback({ note: res.error, isError: true });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomKaraokeRecipes(res.recipes);
    if (favoriteIds.includes(recipe.id)) {
      const nextFavs = favoriteIds.filter((id) => id !== recipe.id);
      setFavoriteIds(nextFavs);
      saveFavoriteKaraokeRecipeIds(nextFavs);
    }
    setFeedback({ note: `独自レシピ「${recipe.name}」を削除しました。`, isError: false });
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
    link.download = `karaoke-subtitle-styles.${ext}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setFeedback({
      note: `スタイル仕様表（${ext.toUpperCase()}）を書き出しました。`,
      isError: false,
    });
  };

  const handleImportJson = () => {
    if (busy) return;
    const res = importKaraokeJsonPack(importJsonText, customRecipes, favoriteIds, importPolicy);
    if (!res.ok) {
      setFeedback({ note: res.error ?? "JSON の取り込みに失敗しました。", isError: true });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomKaraokeRecipes(res.recipes);
    setFavoriteIds(res.importedFavorites);
    saveFavoriteKaraokeRecipeIds(res.importedFavorites);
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

  useEffect(() => {
    const currentId = selectedCue?.id ?? null;
    if (prevCueIdRef.current !== currentId) {
      prevCueIdRef.current = currentId;
      scrubberDrafts.cancelActive(undefined, false);
      setManualPreviewPct(null);
    }
  }, [scrubberDrafts, selectedCue?.id]);

  useEffect(() => {
    if (busy) {
      scrubberDrafts.cancelActive(undefined, false);
    }
  }, [busy, scrubberDrafts]);

  const activePreset = useMemo(
    () => KARAOKE_STYLE_PRESETS.find((item) => item.id === config.presetId) ?? null,
    [config.presetId],
  );

  const previewCue = useMemo(() => {
    if (selectedCue) {
      return selectedCue;
    }
    return {
      id: "karaoke_preview_sample",
      startMs: 0,
      endMs: 3000,
      text: activePreset?.sampleText ?? "今夜|この街で|歌おう",
      style: DEFAULT_SUBTITLE_STYLE,
    };
  }, [activePreset?.sampleText, selectedCue]);

  const cueDurationMs = Math.max(1, previewCue.endMs - previewCue.startMs);
  const liveProgressPct =
    playheadMs >= previewCue.startMs && playheadMs <= previewCue.endMs
      ? Math.round(((playheadMs - previewCue.startMs) / cueDurationMs) * 100)
      : 48;
  const committedPreviewPct = manualPreviewPct ?? liveProgressPct;
  const effectivePreviewPct = Math.max(
    0,
    Math.min(100, Math.round(scrubberDrafts.getValue("karaoke-preview", committedPreviewPct))),
  );
  const previewScrubberBinding = scrubberDrafts.bindRange(
    "karaoke-preview",
    committedPreviewPct,
    undefined,
    (nextVal) => {
      if (busy) return;
      if (Number.isFinite(nextVal)) {
        setManualPreviewPct(Math.max(0, Math.min(100, Math.round(nextVal))));
      }
    },
  );
  const previewPlayheadMs =
    previewCue.startMs + Math.round((effectivePreviewPct / 100) * cueDurationMs);

  const tokenPreview = useMemo(
    () =>
      evaluateKaraokeCueState(
        previewCue,
        previewPlayheadMs,
        config.karaokeMode === "off" ? { ...config, karaokeMode: "word" } : config,
      ).tokens,
    [config, previewCue, previewPlayheadMs],
  );

  const baseStyle: SubtitleStyleDto = selectedCue?.style ?? DEFAULT_SUBTITLE_STYLE;
  const isActive = isKaraokeSubtitleConfigActive(config);

  return (
    <div
      data-testid="karaoke-subtitle-panel"
      className="min-w-0 max-w-full space-y-2.5 text-[10px] text-[var(--text-primary)]"
    >
      {/* 専用履歴・コピー貼付・2案比較・レシピ・共有コンパクト操作バー */}
      <div className="min-w-0 max-w-full space-y-1">
        <div className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1.25fr)_minmax(0,0.95fr)_minmax(0,0.95fr)] gap-1">
          <button
            type="button"
            data-testid="karaoke-undo-btn"
            aria-label="スタイルを1段階戻す"
            disabled={busy || !canUndo}
            onClick={handleUndo}
            className="flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="karaoke-redo-btn"
            aria-label="スタイルをやり直す"
            disabled={busy || !canRedo}
            onClick={handleRedo}
            className="flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            <span>やり直し</span>
          </button>
          <button
            type="button"
            data-testid="karaoke-recipes-toggle-btn"
            aria-expanded={recipesOpen}
            disabled={busy}
            onClick={() => setRecipesOpen((prev) => !prev)}
            className={`flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              recipesOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Bookmark className="h-2.5 w-2.5 shrink-0" />
            <span>レシピ</span>
          </button>
          <button
            type="button"
            data-testid="karaoke-share-toggle-btn"
            aria-expanded={shareOpen}
            disabled={busy}
            onClick={() => setShareOpen((prev) => !prev)}
            className={`flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span>共有</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            data-testid="karaoke-copy-style-btn"
            disabled={busy}
            onClick={handleCopyStyle}
            className="flex h-[22px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Copy className="h-2.5 w-2.5 shrink-0" />
            <span>スタイルをコピー</span>
          </button>
          <button
            type="button"
            data-testid="karaoke-paste-style-btn"
            disabled={busy || !clipboardParams}
            onClick={handlePasteStyle}
            className="flex h-[22px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            <span>貼付</span>
          </button>
        </div>

        <div
          data-testid="karaoke-ab-bar"
          className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_auto] items-center gap-1"
        >
          <button
            type="button"
            data-testid="karaoke-ab-apply-a"
            aria-label="A案のスタイルへ切替"
            disabled={busy || !abState.slotA}
            onClick={() => handleApplyAb("A")}
            className={`flex h-[22px] min-w-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              abState.activeSlot === "A" && abState.slotA
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            A案
          </button>
          <button
            type="button"
            data-testid="karaoke-ab-record-a"
            aria-label="現在のスタイルをA案へ記録"
            disabled={busy}
            onClick={() => handleRecordAb("A")}
            className="flex h-[22px] shrink-0 items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            記録
          </button>
          <button
            type="button"
            data-testid="karaoke-ab-apply-b"
            aria-label="B案のスタイルへ切替"
            disabled={busy || !abState.slotB}
            onClick={() => handleApplyAb("B")}
            className={`flex h-[22px] min-w-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              abState.activeSlot === "B" && abState.slotB
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            B案
          </button>
          <button
            type="button"
            data-testid="karaoke-ab-record-b"
            aria-label="現在のスタイルをB案へ記録"
            disabled={busy}
            onClick={() => handleRecordAb("B")}
            className="flex h-[22px] shrink-0 items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            記録
          </button>
          <span
            data-testid="karaoke-ab-diff-badge"
            title={
              abDiffLabels.length > 0 ? `差分項目: ${abDiffLabels.join(" / ")}` : "A/B 差分なし"
            }
            className={`flex h-[22px] shrink-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium tabular-nums ${
              abDiffCount > 0
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            }`}
          >
            差分 {abDiffCount}
          </span>
        </div>
      </div>

      {feedback && (
        <p
          role={feedback.isError ? "alert" : "status"}
          data-testid="karaoke-preset-feedback"
          className={`rounded-[2px] border px-2 py-1 text-[10px] ${
            feedback.isError
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--tone-cyan-fg)]"
          }`}
        >
          {feedback.note}
        </p>
      )}

      {/* 独自スタイルレシピ引き出し */}
      {recipesOpen && (
        <div
          data-testid="karaoke-recipe-drawer"
          className="min-w-0 max-w-full space-y-1.5 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="space-y-1">
            <input
              type="text"
              data-testid="karaoke-recipe-name-input"
              disabled={busy}
              value={recipeNameInput}
              onChange={(e) => setRecipeNameInput(e.target.value)}
              placeholder="レシピ名（例: ライブMVサビ）"
              aria-label="保存するスタイルレシピ名"
              className="h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:opacity-100"
            />
            <div className="flex min-w-0 gap-1">
              <input
                type="text"
                data-testid="karaoke-recipe-memo-input"
                disabled={busy}
                value={recipeMemoInput}
                onChange={(e) => setRecipeMemoInput(e.target.value)}
                placeholder="メモ（任意）"
                aria-label="スタイルレシピのメモ"
                className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:opacity-100"
              />
              <button
                type="button"
                data-testid="karaoke-recipe-save-btn"
                disabled={busy}
                onClick={handleSaveRecipe}
                className="h-[24px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                保存
              </button>
            </div>
          </div>

          <div className="flex min-w-0 items-center gap-1">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
              <input
                type="text"
                data-testid="karaoke-recipe-search-input"
                disabled={busy}
                value={recipeSearchQuery}
                onChange={(e) => setRecipeSearchQuery(e.target.value)}
                placeholder="レシピを検索"
                aria-label="スタイルレシピを検索"
                className="h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-5 pl-5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:opacity-100"
              />
              {recipeSearchQuery && (
                <button
                  type="button"
                  data-testid="karaoke-recipe-search-clear"
                  aria-label="検索をクリア"
                  onClick={() => setRecipeSearchQuery("")}
                  className="absolute top-1/2 right-1 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <span
              data-testid="karaoke-recipe-count"
              className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)] tabular-nums"
            >
              表示 {recipeListView.items.length} / {recipeListView.totalCount} 件
            </span>
          </div>

          <div
            data-testid="karaoke-recipe-list"
            className="max-h-[160px] space-y-1 overflow-y-auto pr-0.5"
          >
            {recipeListView.items.length === 0 ? (
              <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]">
                一致するレシピが見つかりませんでした。
              </p>
            ) : (
              recipeListView.items.map((recipe) => {
                const isFav = favoriteIds.includes(recipe.id);
                return (
                  <div
                    key={recipe.id}
                    data-testid={`karaoke-recipe-item-${recipe.id}`}
                    className="min-w-0 space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        data-testid={`karaoke-recipe-fav-${recipe.id}`}
                        aria-label={`${recipe.name}をお気に入り${isFav ? "解除" : "登録"}`}
                        aria-pressed={isFav}
                        disabled={busy}
                        onClick={() => handleToggleFavorite(recipe.id)}
                        className={`shrink-0 rounded-[2px] p-0.5 disabled:cursor-not-allowed disabled:opacity-100 ${
                          isFav
                            ? "text-[var(--tone-amber-fg)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className="h-3 w-3" fill={isFav ? "currentColor" : "none"} />
                      </button>
                      <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                        {recipe.name}
                      </span>
                      {recipe.builtin && (
                        <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                          既定
                        </span>
                      )}
                      <button
                        type="button"
                        data-testid={`karaoke-recipe-delete-${recipe.id}`}
                        aria-label={
                          recipe.builtin ? `${recipe.name}は削除保護中` : `${recipe.name}を削除`
                        }
                        disabled={busy || recipe.builtin}
                        onClick={() => handleDeleteRecipe(recipe)}
                        className="shrink-0 rounded-[2px] border border-transparent p-0.5 text-[var(--btn-danger-fg)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="flex min-w-0 items-center gap-1">
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-[1px] border border-[var(--border-default)]"
                        style={{ backgroundColor: recipe.params.activeHighlightColor }}
                      />
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-[1px] border border-[var(--border-default)]"
                        style={{ backgroundColor: recipe.params.activePillColor }}
                      />
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-[1px] border border-[var(--border-default)]"
                        style={{ backgroundColor: recipe.params.passedColor }}
                      />
                      <span className="min-w-0 flex-1 truncate text-[10px] text-[var(--text-secondary)] tabular-nums">
                        {formatKaraokeRecipeSummary(recipe.params)}
                      </span>
                    </div>
                    {recipe.memo && (
                      <p className="truncate text-[10px] text-[var(--text-secondary)]">
                        {recipe.memo}
                      </p>
                    )}
                    <button
                      type="button"
                      data-testid={`karaoke-recipe-apply-${recipe.id}`}
                      disabled={busy}
                      onClick={() => handleApplyRecipe(recipe)}
                      className="flex h-[20px] w-full items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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

      {/* 3形式スタイル仕様表・レシピパック共有引き出し */}
      {shareOpen && (
        <div
          data-testid="karaoke-share-drawer"
          className="min-w-0 max-w-full space-y-1.5 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5"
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
                data-testid={`karaoke-share-fmt-${fmt}`}
                aria-pressed={exportFormat === fmt}
                onClick={() => setExportFormat(fmt)}
                className={`h-[22px] whitespace-nowrap rounded-[2px] border text-[10px] font-medium ${
                  exportFormat === fmt
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {sharePreview.guardReason ? (
            <p
              role="alert"
              data-testid="karaoke-share-guard"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {sharePreview.guardReason}
            </p>
          ) : (
            <textarea
              readOnly
              rows={4}
              data-testid="karaoke-share-preview"
              aria-label="書き出しプレビュー"
              value={sharePreview.text}
              className="w-full min-w-0 resize-none rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          )}

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="karaoke-share-copy-btn"
              disabled={!sharePreview.canExport}
              onClick={() => void handleCopyShareText()}
              className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Copy className="h-3 w-3 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              data-testid="karaoke-share-download-btn"
              disabled={!sharePreview.canExport}
              onClick={handleDownloadShareText}
              className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Download className="h-3 w-3 shrink-0" />
              <span>書出</span>
            </button>
          </div>

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div
              data-testid="karaoke-import-policy-row"
              className="flex min-w-0 items-center justify-between gap-1.5"
            >
              <label
                htmlFor="karaoke-import-policy"
                className="shrink-0 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]"
              >
                重複時
              </label>
              <select
                id="karaoke-import-policy"
                data-testid="karaoke-import-policy-select"
                disabled={busy}
                value={importPolicy}
                onChange={(e) => setImportPolicy(e.target.value as KaraokeDuplicatePolicy)}
                className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] disabled:opacity-100"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名保存</option>
              </select>
            </div>

            <textarea
              rows={3}
              data-testid="karaoke-import-textarea"
              disabled={busy}
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              placeholder="取り込む JSON パックを貼り付け"
              aria-label="取り込む JSON データ"
              className="w-full min-w-0 resize-none rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:opacity-100"
            />

            <input
              ref={importFileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportFileSelect}
              className="hidden"
            />

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-testid="karaoke-import-file-btn"
                disabled={busy}
                onClick={() => importFileInputRef.current?.click()}
                className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>ファイル</span>
              </button>
              <button
                type="button"
                data-testid="karaoke-import-apply-btn"
                disabled={busy}
                onClick={handleImportJson}
                className="flex h-[22px] items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                取込実行
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 6 Broadcast & Karaoke Style Preset Cards */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <span className="flex items-center gap-1 whitespace-nowrap font-semibold">
            <Sparkles className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
            <span>テロップ装飾プリセット（6種）</span>
          </span>
          {activePreset && (
            <span
              data-testid="karaoke-active-preset-label"
              className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)]"
            >
              {activePreset.shortLabel}
            </span>
          )}
        </div>

        <div data-testid="karaoke-preset-grid" className="grid grid-cols-2 gap-1.5">
          {KARAOKE_STYLE_PRESETS.map((preset) => {
            const selected = config.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={busy}
                data-testid={`karaoke-preset-${preset.id}`}
                aria-pressed={selected}
                title={preset.description}
                onClick={() => {
                  if (busy) return;
                  scrubberDrafts.cancelActive(undefined, false);
                  setManualPreviewPct(null);
                  setHistoryState((prev) =>
                    pushKaraokeHistory(prev, {
                      karaokeMode: preset.karaokeMode,
                      activeHighlightColor: preset.activeHighlightColor,
                      activePillColor: preset.activePillColor,
                      passedColor: preset.passedColor,
                      activePillOpacity: preset.activePillOpacity,
                      unreachedOpacity: preset.unreachedOpacity,
                      activeScale: preset.activeScale,
                    }),
                  );
                  onSelectPreset(preset.id);
                }}
                className={`flex flex-col gap-1 rounded-[3px] border p-1 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] hover:border-[var(--accent-focus)]/70 hover:bg-[var(--bg-hover)]"
                }`}
              >
                <PresetMiniSwatch preset={preset} />
                <div className="flex items-center justify-between gap-0.5 px-0.5">
                  <span className="min-w-0 truncate whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                    {preset.name}
                  </span>
                  <span className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                    {preset.category}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Karaoke Highlight Mode Selector */}
      <div className="space-y-1">
        <span className="block whitespace-nowrap text-[10px] font-semibold text-[var(--text-secondary)]">
          カラオケ進行方式
        </span>
        <fieldset
          aria-label="カラオケ進行方式"
          data-testid="karaoke-mode-selector"
          className="m-0 grid grid-cols-2 gap-1 border-0 p-0"
        >
          {KARAOKE_MODE_OPTIONS.map((option) => {
            const selected = config.karaokeMode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                disabled={busy}
                data-testid={`karaoke-mode-${option.id}`}
                aria-pressed={selected}
                title={option.description}
                onClick={() => {
                  if (busy) return;
                  if (config.karaokeMode === option.id) return;
                  patchConfigWithHistory({ karaokeMode: option.id as KaraokeMode });
                }}
                className={`flex h-[24px] items-center justify-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)]/60 hover:text-[var(--text-primary)]"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* Live Inline Mini-Preview Bar + Interactive Scrub Slider */}
      <div className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <span className="whitespace-nowrap font-medium">ライブ進行プレビュー</span>
          <span className="shrink-0 whitespace-nowrap font-mono text-[var(--text-secondary)] tabular-nums">
            {effectivePreviewPct}%
          </span>
        </div>
        <KaraokeInlinePreview
          config={config}
          previewCue={previewCue}
          previewPlayheadMs={previewPlayheadMs}
          baseStyle={baseStyle}
        />
        <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
          <span className="shrink-0 whitespace-nowrap">再生位置</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            disabled={busy}
            aria-label="カラオケプレビュー進行位置"
            data-testid="karaoke-preview-scrubber"
            value={effectivePreviewPct}
            onPointerDown={busy ? undefined : previewScrubberBinding.onPointerDown}
            onChange={busy ? undefined : previewScrubberBinding.onChange}
            onPointerUp={previewScrubberBinding.onPointerUp}
            onPointerCancel={previewScrubberBinding.onPointerCancel}
            onLostPointerCapture={previewScrubberBinding.onLostPointerCapture}
            onKeyDown={(e) => {
              if (busy) return;
              previewScrubberBinding.onKeyDown(e);
            }}
            className="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
      </div>

      {/* Highlight Colors & Passed/Upcoming Contrast Controls */}
      <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 p-1.5">
        <div className="grid grid-cols-3 gap-1.5 text-[10px]">
          <label className="flex flex-col gap-0.5">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
              強調文字色
            </span>
            <input
              type="color"
              disabled={busy}
              aria-label="カラオケ強調文字色"
              data-testid="karaoke-highlight-color"
              value={config.activeHighlightColor}
              onChange={(e) => {
                if (busy) return;
                patchConfigWithHistory({ activeHighlightColor: e.target.value });
              }}
              className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
              強調背景帯
            </span>
            <input
              type="color"
              disabled={busy}
              aria-label="カラオケ強調背景帯色"
              data-testid="karaoke-pill-color"
              value={config.activePillColor}
              onChange={(e) => {
                if (busy) return;
                patchConfigWithHistory({ activePillColor: e.target.value });
              }}
              className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
              進行済み色
            </span>
            <input
              type="color"
              disabled={busy}
              aria-label="カラオケ進行済み文字色"
              data-testid="karaoke-passed-color"
              value={config.passedColor}
              onChange={(e) => {
                if (busy) return;
                patchConfigWithHistory({ passedColor: e.target.value });
              }}
              className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
            />
          </label>
        </div>

        <PrecisionSlider
          label="強調背景帯の濃さ"
          value={Math.round(config.activePillOpacity * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={85}
          precision={0}
          unit="%"
          disabled={busy}
          onChange={(pct) => {
            if (busy) return;
            patchConfigWithHistory({ activePillOpacity: pct / 100 });
          }}
        />

        <PrecisionSlider
          label="未到来テキストの濃さ"
          value={Math.round(config.unreachedOpacity * 100)}
          min={20}
          max={100}
          step={1}
          defaultValue={62}
          precision={0}
          unit="%"
          disabled={busy}
          onChange={(pct) => {
            if (busy) return;
            patchConfigWithHistory({ unreachedOpacity: pct / 100 });
          }}
        />

        <PrecisionSlider
          label="強調語句の拡大率"
          value={Math.round(config.activeScale * 100)}
          min={100}
          max={125}
          step={1}
          defaultValue={105}
          precision={0}
          unit="%"
          disabled={busy}
          onChange={(pct) => {
            if (busy) return;
            patchConfigWithHistory({ activeScale: pct / 100 });
          }}
        />
      </div>

      {/* Custom `|` Split Hint & Token Preview */}
      <div
        data-testid="karaoke-split-hint"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1.5 text-[10px]"
      >
        <div className="flex items-center justify-between gap-1 text-[var(--text-secondary)]">
          <span className="whitespace-nowrap font-medium">文節区切りプレビュー</span>
          <span className="shrink-0 whitespace-nowrap text-[var(--text-secondary)] tabular-nums">
            {tokenPreview.length} ブロック
          </span>
        </div>
        <p className="leading-relaxed text-[var(--text-secondary)]">
          字幕テキストに「|」を入れると任意の区切りでハイライトできます（例: 今夜|この街で|歌おう）
        </p>
        {tokenPreview.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {tokenPreview.slice(0, 12).map((item) => (
              <span
                key={item.token.index}
                className={`rounded-[2px] border px-1 py-0.5 text-[10px] leading-none ${
                  item.phase === "active"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                {item.token.text}
              </span>
            ))}
            {tokenPreview.length > 12 && (
              <span className="px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
                +{tokenPreview.length - 12}
              </span>
            )}
          </div>
        )}
      </div>

      {statusMessage && (
        <div
          role="status"
          data-testid="karaoke-status-message"
          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--accent-focus)]"
        >
          {statusMessage}
        </div>
      )}

      {/* Single / Batch Apply & Reset Actions */}
      <div className="space-y-1">
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            disabled={busy || !selectedCue}
            data-testid="karaoke-apply-selected-btn"
            onClick={() => {
              if (busy || !selectedCue) return;
              onApplyToSelected();
            }}
            className="flex h-[24px] min-w-[116px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Check className="h-3 w-3 shrink-0 text-[var(--tone-emerald-fg)]" />
            <span>選択中の字幕へ適用</span>
          </button>
          <button
            type="button"
            disabled={busy || cueCount === 0}
            data-testid="karaoke-apply-all-btn"
            onClick={() => {
              if (busy || cueCount === 0) return;
              onApplyToAll();
            }}
            className="flex h-[24px] min-w-[116px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-1.5 text-[10px] font-medium text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Layers className="h-3 w-3 shrink-0" />
            <span>全字幕へ一括適用</span>
          </button>
        </div>

        <button
          type="button"
          disabled={busy || !isActive}
          data-testid="karaoke-reset-btn"
          onClick={() => {
            if (busy || !isActive) return;
            onReset();
          }}
          className="flex h-[22px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>標準字幕へ戻す</span>
        </button>
      </div>
    </div>
  );
}

export function formatKaraokeSummaryBadge(config: KaraokeSubtitleConfig): {
  readonly label: string | null;
  readonly active: boolean;
} {
  const active = isKaraokeSubtitleConfigActive(config);
  if (!active) return { label: null, active: false };
  const preset = KARAOKE_STYLE_PRESETS.find((item) => item.id === config.presetId);
  const modeOption = KARAOKE_MODE_OPTIONS.find((item) => item.id === config.karaokeMode);
  if (preset && config.karaokeMode !== "off") {
    return { label: `${preset.shortLabel}・${modeOption?.label ?? ""}`, active: true };
  }
  if (preset) {
    return { label: preset.shortLabel, active: true };
  }
  return { label: modeOption?.label ?? "有効", active: true };
}

export const KARAOKE_PANEL_ICON = Wand2;
