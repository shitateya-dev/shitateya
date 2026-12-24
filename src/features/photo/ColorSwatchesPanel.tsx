import {
  ArrowLeftRight,
  ChevronRight,
  Copy,
  Download,
  Palette,
  Plus,
  Search,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import type { StudioStateController } from "../../app/useStudioState";
import type { LayerDto_Serialize, ProjectSnapshotDto_Serialize } from "../../generated/bindings";
import { ColorHarmonyCudStudioPanel } from "./ColorHarmonyCudStudioPanel";
import {
  BUILTIN_COLOR_PALETTES,
  type BuiltinColorPaletteId,
  type ContrastReadabilityTone,
  type ExternalPaletteFormat,
  evaluateContrastReadability,
  exportPaletteToCss,
  exportPaletteToGpl,
  exportPaletteToJson,
  extractDominantPaletteFromRgba,
  filterAndSortSwatches,
  findBuiltinPalette,
  generateColorHarmonies,
  hexToRgb,
  normalizeSwatchHex,
  parseExternalPalette,
  SWATCH_SORT_OPTIONS,
  type SwatchSortOrder,
  suggestReadableForeground,
} from "./colorSwatchesEngine";
import {
  type ColorSwatchesTabId,
  colorSwatchesActions,
  useColorSwatchesState,
} from "./colorSwatchesStore";

export type SwatchApplyTarget =
  | "text_color"
  | "text_outline"
  | "shape_fill"
  | "shape_stroke"
  | "solid_fill"
  | "foreground"
  | "contrast_bg";

export interface ExtractedRgbaSample {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly sourceLabel?: string;
}

export interface ColorSwatchesPanelProps {
  studio: StudioStateController;
  layer: LayerDto_Serialize | null;
  disabled?: boolean;
  initialOpen?: boolean;
  hasTextTarget?: boolean;
  hasShapeTarget?: boolean;
  shapeIsLine?: boolean;
  hasSolidFillTarget?: boolean;
  currentLayerColorHex?: string | null;
  onApplyColorToTarget?: (target: SwatchApplyTarget, hex: string) => void;
  onExtractSampleRgba?: () => ExtractedRgbaSample | null;
}

interface TargetOption {
  readonly id: SwatchApplyTarget;
  readonly label: string;
}

export function resolveNextSwatchApplyTarget(params: {
  readonly prevTarget: SwatchApplyTarget;
  readonly prevLayerId: string | null;
  readonly prevDefaultTarget: SwatchApplyTarget;
  readonly nextLayerId: string | null;
  readonly nextDefaultTarget: SwatchApplyTarget;
  readonly nextTargetOptions: readonly { readonly id: SwatchApplyTarget }[];
}): SwatchApplyTarget {
  if (
    params.prevLayerId !== params.nextLayerId ||
    params.prevDefaultTarget !== params.nextDefaultTarget
  ) {
    return params.nextDefaultTarget;
  }
  return params.nextTargetOptions.some((opt) => opt.id === params.prevTarget)
    ? params.prevTarget
    : params.nextDefaultTarget;
}

function buildTargetOptions(
  hasTextTarget: boolean,
  hasShapeTarget: boolean,
  shapeIsLine: boolean,
  hasSolidFillTarget: boolean,
): TargetOption[] {
  const options: TargetOption[] = [];
  if (hasTextTarget) {
    options.push({ id: "text_color", label: "文字色" });
    options.push({ id: "text_outline", label: "縁取り" });
  } else if (hasShapeTarget) {
    if (!shapeIsLine) {
      options.push({ id: "shape_fill", label: "図形塗り" });
    }
    options.push({ id: "shape_stroke", label: "枠線色" });
  } else if (hasSolidFillTarget) {
    options.push({ id: "solid_fill", label: "単色塗り" });
  }
  options.push({ id: "foreground", label: "前景色" });
  options.push({ id: "contrast_bg", label: "背景比較" });
  return options;
}

function hasOpaquePixels(data: Uint8ClampedArray): boolean {
  for (let i = 3; i < data.length; i += 16) {
    if (data[i] >= 128) return true;
  }
  return false;
}

function sampleDrawableToRgba(
  source: HTMLCanvasElement | HTMLImageElement,
  naturalWidth: number,
  naturalHeight: number,
  sourceLabel: string,
): ExtractedRgbaSample | null {
  if (typeof document === "undefined" || naturalWidth <= 0 || naturalHeight <= 0) {
    return null;
  }
  const maxDim = 160;
  const scale = Math.min(1, maxDim / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  try {
    const offscreen = document.createElement("canvas");
    offscreen.width = width;
    offscreen.height = height;
    const ctx = offscreen.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    if (!hasOpaquePixels(imageData.data)) return null;
    return {
      data: imageData.data,
      width,
      height,
      sourceLabel,
    };
  } catch {
    return null;
  }
}

function buildFallbackProjectRgba(
  project: ProjectSnapshotDto_Serialize | null,
): ExtractedRgbaSample | null {
  if (!project) return null;
  const paletteColors: string[] = [];
  if (project.canvas?.backgroundHex) {
    paletteColors.push(normalizeSwatchHex(project.canvas.backgroundHex, "#141518"));
  }
  for (const item of project.layers) {
    if (!item.visible) continue;
    if (item.fillHex) paletteColors.push(normalizeSwatchHex(item.fillHex, "#262A33"));
    if (item.shapeSpec?.fillHex) {
      paletteColors.push(normalizeSwatchHex(item.shapeSpec.fillHex, "#4B8DF8"));
    }
    if (item.shapeSpec?.strokeHex) {
      paletteColors.push(normalizeSwatchHex(item.shapeSpec.strokeHex, "#E6E8EC"));
    }
    if (item.textSpec?.colorHex) {
      paletteColors.push(normalizeSwatchHex(item.textSpec.colorHex, "#F4F6FA"));
    }
    if (item.textSpec?.outlineColorHex) {
      paletteColors.push(normalizeSwatchHex(item.textSpec.outlineColorHex, "#141518"));
    }
  }
  if (paletteColors.length === 0) return null;

  const width = 48;
  const height = 24;
  const data = new Uint8ClampedArray(width * height * 4);
  const bandWidth = Math.max(1, Math.floor(width / paletteColors.length));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const colorIdx = Math.min(paletteColors.length - 1, Math.floor(x / bandWidth));
      const rgb = hexToRgb(paletteColors[colorIdx]);
      const offset = (y * width + x) * 4;
      data[offset] = rgb.r;
      data[offset + 1] = rgb.g;
      data[offset + 2] = rgb.b;
      data[offset + 3] = 255;
    }
  }
  return {
    data,
    width,
    height,
    sourceLabel: "レイヤー構成カラー",
  };
}

function captureLiveViewportRgba(studio: StudioStateController): ExtractedRgbaSample | null {
  if (typeof document !== "undefined") {
    const stageCanvas = document.querySelector<HTMLCanvasElement>(
      '[data-testid="photo-canvas-stage"] canvas',
    );
    if (stageCanvas && stageCanvas.width > 0 && stageCanvas.height > 0) {
      const sampled = sampleDrawableToRgba(
        stageCanvas,
        stageCanvas.width,
        stageCanvas.height,
        `キャンバス (${stageCanvas.width}×${stageCanvas.height})`,
      );
      if (sampled) return sampled;
    }

    const stageImg = document.querySelector<HTMLImageElement>(
      '[data-testid="photo-canvas-stage"] img',
    );
    if (stageImg?.complete && stageImg.naturalWidth > 0 && stageImg.naturalHeight > 0) {
      const sampled = sampleDrawableToRgba(
        stageImg,
        stageImg.naturalWidth,
        stageImg.naturalHeight,
        `プレビュー画像 (${stageImg.naturalWidth}×${stageImg.naturalHeight})`,
      );
      if (sampled) return sampled;
    }
  }

  for (const [, img] of studio.loadedImages) {
    if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const sampled = sampleDrawableToRgba(
        img,
        img.naturalWidth,
        img.naturalHeight,
        `読み込み画像 (${img.naturalWidth}×${img.naturalHeight})`,
      );
      if (sampled) return sampled;
    }
  }

  return buildFallbackProjectRgba(studio.project);
}

function normalizeSwatchColorInputHex(raw: string | null | undefined, fallback: string): string {
  const safeFallback = /^#[0-9a-fA-F]{6}$/.test(fallback) ? fallback.toLowerCase() : "#000000";
  if (!raw) return safeFallback;
  const trimmed = raw.trim();
  const candidate = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (/^#[0-9a-fA-F]{6}$/.test(candidate)) return candidate.toLowerCase();
  const shortMatch = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(candidate);
  if (shortMatch) {
    const [, r, g, b] = shortMatch;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return safeFallback;
}

function contrastBadgeClass(tone: ContrastReadabilityTone): string {
  switch (tone) {
    case "excellent":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "good":
      return "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]";
    case "large":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    case "poor":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
  }
}

export function ColorSwatchesPanel({
  studio,
  layer,
  disabled = false,
  initialOpen = false,
  hasTextTarget = false,
  hasShapeTarget = false,
  shapeIsLine = false,
  hasSolidFillTarget = false,
  currentLayerColorHex,
  onApplyColorToTarget,
  onExtractSampleRgba,
}: ColorSwatchesPanelProps) {
  const store = useColorSwatchesState();
  const [isOpen, setIsOpen] = useState(initialOpen);
  const [brandNameDraft, setBrandNameDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [ioOpen, setIoOpen] = useState(false);
  const [ioFormat, setIoFormat] = useState<ExternalPaletteFormat | "auto">("auto");
  const [ioText, setIoText] = useState("");
  const [ioFeedback, setIoFeedback] = useState<{
    readonly tone: "ok" | "warn";
    readonly text: string;
  } | null>(null);
  const [statusNotice, setStatusNotice] = useState<{
    readonly tone: "ok" | "warn";
    readonly text: string;
  } | null>(null);

  const layerId = layer?.id ?? null;
  const targetOptions = useMemo(
    () => buildTargetOptions(hasTextTarget, hasShapeTarget, shapeIsLine, hasSolidFillTarget),
    [hasTextTarget, hasShapeTarget, shapeIsLine, hasSolidFillTarget],
  );
  const defaultTarget = targetOptions[0]?.id ?? "foreground";
  const [targetSelection, setTargetSelection] = useState<{
    readonly layerId: string | null;
    readonly defaultTarget: SwatchApplyTarget;
    readonly target: SwatchApplyTarget;
  }>({
    layerId,
    defaultTarget,
    target: defaultTarget,
  });

  const selectedTarget = resolveNextSwatchApplyTarget({
    prevTarget: targetSelection.target,
    prevLayerId: targetSelection.layerId,
    prevDefaultTarget: targetSelection.defaultTarget,
    nextLayerId: layerId,
    nextDefaultTarget: defaultTarget,
    nextTargetOptions: targetOptions,
  });

  const handleSelectTarget = (nextTarget: SwatchApplyTarget) => {
    setTargetSelection({
      layerId,
      defaultTarget,
      target: nextTarget,
    });
  };

  const activeBuiltinPalette = useMemo(
    () => findBuiltinPalette(store.selectedBuiltinPaletteId),
    [store.selectedBuiltinPaletteId],
  );
  const favoriteHexSet = useMemo(() => new Set(store.favoriteHexes), [store.favoriteHexes]);
  const visibleBuiltinSwatches = useMemo(
    () =>
      filterAndSortSwatches(activeBuiltinPalette.swatches, {
        query: searchQuery,
        sortBy: store.sortOrder,
        favoriteHexSet,
        favoritesOnly: store.favoritesOnly,
      }),
    [
      activeBuiltinPalette.swatches,
      searchQuery,
      store.sortOrder,
      favoriteHexSet,
      store.favoritesOnly,
    ],
  );
  const visibleCustomSwatches = useMemo(
    () =>
      filterAndSortSwatches(store.customSwatches, {
        query: searchQuery,
        sortBy: store.sortOrder,
        favoriteHexSet,
        favoritesOnly: store.favoritesOnly,
      }),
    [store.customSwatches, searchQuery, store.sortOrder, favoriteHexSet, store.favoritesOnly],
  );
  const visibleExtractedSwatches = useMemo(
    () =>
      filterAndSortSwatches(store.extractedPalette, {
        query: searchQuery,
        sortBy: store.sortOrder,
        favoriteHexSet,
        favoritesOnly: store.favoritesOnly,
      }),
    [store.extractedPalette, searchQuery, store.sortOrder, favoriteHexSet, store.favoritesOnly],
  );
  const harmonies = useMemo(
    () => generateColorHarmonies(store.activeColorHex),
    [store.activeColorHex],
  );
  const contrast = useMemo(
    () => evaluateContrastReadability(store.activeColorHex, store.contrastBgHex),
    [store.activeColorHex, store.contrastBgHex],
  );
  const readableSuggestion = useMemo(
    () => suggestReadableForeground(store.contrastBgHex, store.activeColorHex),
    [store.contrastBgHex, store.activeColorHex],
  );

  const applySwatch = (rawHex: string, explicitTarget?: SwatchApplyTarget) => {
    const normalized = normalizeSwatchHex(rawHex, store.activeColorHex);
    const target = explicitTarget ?? selectedTarget;
    if (target === "contrast_bg") {
      colorSwatchesActions.setContrastBg(normalized);
      setStatusNotice({ tone: "ok", text: `背景比較色を ${normalized} に設定` });
      return;
    }
    if (target !== "foreground" && (disabled || !onApplyColorToTarget)) {
      setStatusNotice({
        tone: "warn",
        text: disabled
          ? "レイヤーがロック中のため色を適用できません"
          : "この対象には色を適用できません",
      });
      return;
    }
    colorSwatchesActions.recordRecentColor(normalized);
    onApplyColorToTarget?.(target, normalized);
    const targetLabel = targetOptions.find((opt) => opt.id === target)?.label ?? "前景色";
    setStatusNotice({ tone: "ok", text: `${targetLabel}へ ${normalized} を適用` });
  };

  const handleSaveCurrentBrandColor = () => {
    const colorToSave = currentLayerColorHex
      ? normalizeSwatchHex(currentLayerColorHex, store.activeColorHex)
      : store.activeColorHex;
    const saved = colorSwatchesActions.addCustomSwatch(colorToSave, brandNameDraft);
    setBrandNameDraft("");
    setStatusNotice({ tone: "ok", text: `「${saved.name}」(${saved.hex}) を保存しました` });
  };

  const handleExtractFromPhoto = () => {
    const sample = onExtractSampleRgba ? onExtractSampleRgba() : captureLiveViewportRgba(studio);
    if (!sample) {
      setStatusNotice({ tone: "warn", text: "抽出できる画像がキャンバスにありません" });
      return;
    }
    const extracted = extractDominantPaletteFromRgba(sample.data, sample.width, sample.height, 6);
    if (extracted.length === 0) {
      setStatusNotice({ tone: "warn", text: "有効な不透明ピクセルが見つかりませんでした" });
      return;
    }
    colorSwatchesActions.setExtractedPalette(
      extracted,
      sample.sourceLabel ?? `${sample.width}×${sample.height}`,
    );
    setStatusNotice({ tone: "ok", text: `写真から代表色 ${extracted.length} 色を抽出しました` });
  };

  const handleApplyRecommendedForeground = () => {
    const targetForText = selectedTarget === "contrast_bg" ? defaultTarget : selectedTarget;
    applySwatch(readableSuggestion.bestHex, targetForText);
  };

  const resolveExportSource = (): {
    readonly name: string;
    readonly items: readonly { readonly name: string; readonly hex: string }[];
  } => {
    if (store.activeTab === "brand" && store.customSwatches.length > 0) {
      return { name: "ブランドカラーパレット", items: store.customSwatches };
    }
    if (store.activeTab === "extracted" && store.extractedPalette.length > 0) {
      return { name: "抽出パレット", items: store.extractedPalette };
    }
    return { name: activeBuiltinPalette.label, items: activeBuiltinPalette.swatches };
  };

  const handleExportPalette = (format: "css" | "json" | "gpl") => {
    const { name, items } = resolveExportSource();
    if (items.length === 0) {
      setIoFeedback({ tone: "warn", text: "書き出せる色がありません" });
      return;
    }
    const output =
      format === "css"
        ? exportPaletteToCss(items)
        : format === "json"
          ? exportPaletteToJson(items, name)
          : exportPaletteToGpl(items, name);
    setIoText(output);
    const label = format === "css" ? "CSS 変数" : format === "json" ? "JSON" : "GIMP (.gpl)";
    setIoFeedback({
      tone: "ok",
      text: `${name} ${items.length} 色を ${label} 形式で書き出しました`,
    });
  };

  const handleCopyIoText = async () => {
    if (!ioText.trim()) {
      setIoFeedback({ tone: "warn", text: "コピーするテキストがありません" });
      return;
    }
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setIoFeedback({
        tone: "warn",
        text: "自動コピーを利用できません。出力欄を選択して手動でコピーしてください",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(ioText);
      setIoFeedback({ tone: "ok", text: "クリップボードへコピーしました" });
    } catch {
      setIoFeedback({
        tone: "warn",
        text: "コピーに失敗しました。出力欄を選択して手動でコピーしてください",
      });
    }
  };

  const handleImportPalette = () => {
    const parsed = parseExternalPalette(ioText, ioFormat);
    if (!parsed.ok) {
      const detail = parsed.invalidCount > 0 ? `（無効 ${parsed.invalidCount} 件）` : "";
      setIoFeedback({
        tone: "warn",
        text: `${parsed.error ?? "取り込みに失敗しました"}${detail}`,
      });
      return;
    }
    const { addedCount, skippedDuplicateCount } = colorSwatchesActions.importCustomSwatches(
      parsed.entries,
    );
    const totalDup = parsed.duplicateInInputCount + skippedDuplicateCount;
    const formatLabel =
      parsed.format === "css"
        ? "CSS 変数"
        : parsed.format === "json"
          ? "JSON"
          : parsed.format === "gpl"
            ? "GIMP (.gpl)"
            : "HEX";
    setIoFeedback({
      tone: addedCount > 0 ? "ok" : "warn",
      text: `${formatLabel}: 追加 ${addedCount} 件 / 重複スキップ ${totalDup} 件 / 無効 ${parsed.invalidCount} 件`,
    });
    setStatusNotice({
      tone: addedCount > 0 ? "ok" : "warn",
      text:
        addedCount > 0
          ? `外部パレットから ${addedCount} 色を取り込みました`
          : "新規追加できる色はありませんでした（重複または無効のみ）",
    });
  };

  const tabItems: readonly { id: ColorSwatchesTabId; label: string }[] = [
    { id: "builtin", label: "定番パレット" },
    {
      id: "brand",
      label:
        store.customSwatches.length > 0
          ? `ブランド色(${store.customSwatches.length})`
          : "ブランド色",
    },
    { id: "extracted", label: "写真から抽出" },
  ];

  return (
    <div className="space-y-1.5">
      <details
        data-testid="color-swatches-details"
        open={isOpen}
        onToggle={(event) => setIsOpen(event.currentTarget.open)}
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
      >
        <summary
          data-testid="color-swatches-summary"
          className="flex cursor-pointer list-none items-center justify-between gap-1.5 bg-[var(--bg-surface)] px-2 py-1.5 text-[10px] font-semibold tracking-[0.02em] text-[var(--text-primary)] select-none hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden"
        >
          <span className="flex min-w-0 items-center gap-1">
            <ChevronRight
              className={`h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform ${
                isOpen ? "rotate-90" : ""
              }`}
            />
            <Palette className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate whitespace-nowrap">スウォッチ・配色パレット</span>
          </span>
          <span className="flex shrink-0 items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-block h-3 w-3 rounded-[2px] border border-[var(--border-default)]"
              style={{ backgroundColor: store.activeColorHex }}
            />
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              {store.activeColorHex}
            </span>
            <span
              className={`rounded-[2px] border px-1 py-0 text-[10px] font-medium whitespace-nowrap ${contrastBadgeClass(contrast.tone)}`}
            >
              {contrast.grade}
            </span>
          </span>
        </summary>

        <div
          data-testid="color-swatches-panel"
          className="space-y-2 border-t border-[var(--border-subtle)] p-2"
        >
          {/* 適用先ターゲット選択 */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
              <span className="whitespace-nowrap">クリック時の適用先</span>
              {layer && <span className="truncate text-[var(--text-secondary)]">{layer.name}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {targetOptions.map((opt) => {
                const active = selectedTarget === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`color-swatches-target-${opt.id}`}
                    aria-pressed={active}
                    disabled={disabled && opt.id !== "contrast_bg" && opt.id !== "foreground"}
                    onClick={() => handleSelectTarget(opt.id)}
                    className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* パレットモード切替タブ */}
          <div
            role="tablist"
            aria-label="スウォッチ種別切替"
            className="grid grid-cols-3 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
          >
            {tabItems.map((tab) => {
              const selected = store.activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`color-swatches-tab-${tab.id}`}
                  onClick={() => colorSwatchesActions.setActiveTab(tab.id)}
                  className={`h-[22px] min-w-0 truncate rounded-[2px] px-1 text-[10px] font-medium transition-colors ${
                    selected
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* 検索・並び替え・お気に入り絞り込み */}
          <div data-testid="color-swatches-toolbar" className="flex min-w-0 items-center gap-1">
            <label className="relative flex min-w-0 flex-1 items-center">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-muted)]"
              />
              <input
                type="search"
                aria-label="スウォッチ検索"
                data-testid="color-swatches-search-input"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="色名・HEX 検索"
                className="h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-5 pr-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
            </label>
            <select
              aria-label="スウォッチ並び替え"
              data-testid="color-swatches-sort-select"
              value={store.sortOrder}
              onChange={(event) =>
                colorSwatchesActions.setSortOrder(event.target.value as SwatchSortOrder)
              }
              className="h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            >
              {SWATCH_SORT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="color-swatches-favorites-only-toggle"
              aria-pressed={store.favoritesOnly}
              aria-label="お気に入りのみ表示"
              title="お気に入りのみ絞り込み"
              onClick={() => colorSwatchesActions.setFavoritesOnly(!store.favoritesOnly)}
              className={`flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                store.favoritesOnly
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Star
                className="h-2.5 w-2.5 shrink-0"
                fill={store.favoritesOnly ? "currentColor" : "none"}
              />
              <span>お気に入り</span>
            </button>
          </div>

          {/* タブ 1: 定番パレット */}
          {store.activeTab === "builtin" && (
            <div data-testid="color-swatches-builtin-view" className="space-y-1.5">
              <label className="block space-y-1">
                <span className="sr-only">定番パレットを選択</span>
                <select
                  aria-label="定番パレット"
                  data-testid="color-swatches-palette-select"
                  value={store.selectedBuiltinPaletteId}
                  onChange={(event) =>
                    colorSwatchesActions.setSelectedBuiltinPalette(
                      event.target.value as BuiltinColorPaletteId,
                    )
                  }
                  className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                >
                  {BUILTIN_COLOR_PALETTES.map((palette) => (
                    <option key={palette.id} value={palette.id}>
                      {palette.label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-[10px] leading-snug text-[var(--text-muted)]">
                {activeBuiltinPalette.description}
              </p>
              {visibleBuiltinSwatches.length === 0 ? (
                <div
                  data-testid="color-swatches-empty-search"
                  className="rounded-[2px] border border-dashed border-[var(--border-subtle)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
                >
                  条件に一致する色が見つかりませんでした
                </div>
              ) : (
                <div className="grid grid-cols-4 gap-1">
                  {visibleBuiltinSwatches.map((swatch, idx) => {
                    const hexUpper = normalizeSwatchHex(swatch.hex, "#000000");
                    const isActive = store.activeColorHex === hexUpper;
                    const isFav = favoriteHexSet.has(hexUpper);
                    return (
                      <div
                        key={swatch.hex}
                        className={`relative flex min-w-0 flex-col rounded-[2px] border p-0.5 transition-colors ${
                          isActive
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--text-secondary)]"
                        }`}
                      >
                        <button
                          type="button"
                          data-testid={`color-swatch-builtin-${activeBuiltinPalette.id}-${idx}`}
                          data-swatch-hex={swatch.hex}
                          title={`${swatch.name} (${swatch.hex}) を適用`}
                          aria-label={`${swatch.name} ${swatch.hex}`}
                          onClick={() => applySwatch(swatch.hex)}
                          className="flex min-w-0 flex-col items-stretch text-left"
                        >
                          <span
                            aria-hidden="true"
                            className="block h-5 w-full rounded-[1px] border border-[var(--border-default)]"
                            style={{ backgroundColor: swatch.hex }}
                          />
                          <span className="mt-0.5 truncate pr-4 text-[10px] leading-tight text-[var(--text-secondary)]">
                            {swatch.name}
                          </span>
                        </button>
                        <button
                          type="button"
                          data-testid={`color-swatch-fav-${hexUpper.slice(1)}`}
                          aria-pressed={isFav}
                          aria-label={`${swatch.name}をお気に入り${isFav ? "解除" : "登録"}`}
                          title={isFav ? "お気に入り解除" : "お気に入り登録"}
                          onClick={() => colorSwatchesActions.toggleFavoriteHex(hexUpper)}
                          className={`absolute right-0.5 bottom-0.5 flex h-4 w-4 items-center justify-center rounded-[2px] ${
                            isFav
                              ? "text-[var(--tone-amber-fg)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <Star className="h-2.5 w-2.5" fill={isFav ? "currentColor" : "none"} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* タブ 2: 保存ブランド色 */}
          {store.activeTab === "brand" && (
            <div data-testid="color-swatches-brand-view" className="space-y-1.5">
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  aria-label="ブランド色の名前"
                  data-testid="color-swatches-brand-name-input"
                  value={brandNameDraft}
                  onChange={(event) => setBrandNameDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (isImeComposingStudioKey(event)) return;
                    if (event.key === "Enter") {
                      if (event.repeat) return;
                      event.preventDefault();
                      handleSaveCurrentBrandColor();
                      return;
                    }
                    if (event.key === "Escape" && brandNameDraft.length > 0) {
                      event.preventDefault();
                      event.stopPropagation();
                      setBrandNameDraft("");
                    }
                  }}
                  placeholder="色名（省略可）"
                  maxLength={32}
                  className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  data-testid="color-swatches-save-btn"
                  onClick={handleSaveCurrentBrandColor}
                  className="flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
                >
                  <Plus className="h-2.5 w-2.5 shrink-0" />
                  <span>今の色を保存</span>
                </button>
              </div>

              {store.customSwatches.length === 0 ? (
                <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]">
                  「+ 今の色を保存」または下の外部パレット取込でブランド定番色を永続登録できます
                </div>
              ) : visibleCustomSwatches.length === 0 ? (
                <div
                  data-testid="color-swatches-empty-search"
                  className="rounded-[2px] border border-dashed border-[var(--border-subtle)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
                >
                  条件に一致するブランド色が見つかりませんでした
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-1">
                  {visibleCustomSwatches.map((swatch) => {
                    const hexUpper = normalizeSwatchHex(swatch.hex, "#000000");
                    const isFav = favoriteHexSet.has(hexUpper);
                    return (
                      <div
                        key={swatch.id}
                        data-testid={`color-swatch-brand-card-${swatch.id}`}
                        className="flex min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1"
                      >
                        <button
                          type="button"
                          data-testid={`color-swatch-brand-apply-${swatch.id}`}
                          data-swatch-hex={swatch.hex}
                          title={`${swatch.name} (${swatch.hex}) を適用`}
                          onClick={() => applySwatch(swatch.hex)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <span
                            aria-hidden="true"
                            className="h-4 w-4 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                            style={{ backgroundColor: swatch.hex }}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[10px] font-medium text-[var(--text-primary)]">
                              {swatch.name}
                            </span>
                            <span className="block font-mono text-[10px] text-[var(--text-muted)]">
                              {swatch.hex}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          data-testid={`color-swatch-fav-${hexUpper.slice(1)}`}
                          aria-pressed={isFav}
                          aria-label={`${swatch.name}をお気に入り${isFav ? "解除" : "登録"}`}
                          title={isFav ? "お気に入り解除" : "お気に入り登録"}
                          onClick={() => colorSwatchesActions.toggleFavoriteHex(hexUpper)}
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] ${
                            isFav
                              ? "text-[var(--tone-amber-fg)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <Star className="h-2.5 w-2.5" fill={isFav ? "currentColor" : "none"} />
                        </button>
                        <button
                          type="button"
                          data-testid={`color-swatch-brand-delete-${swatch.id}`}
                          aria-label={`${swatch.name}を削除`}
                          title="ブランド色を削除"
                          onClick={() => colorSwatchesActions.removeCustomSwatch(swatch.id)}
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* タブ 3: 写真から代表色を抽出 */}
          {store.activeTab === "extracted" && (
            <div data-testid="color-swatches-extracted-view" className="space-y-1.5">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="color-swatches-extract-btn"
                  onClick={handleExtractFromPhoto}
                  className="flex h-[24px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
                >
                  <Sparkles className="h-3 w-3 shrink-0" />
                  <span>写真から代表色を抽出</span>
                </button>
                <button
                  type="button"
                  data-testid="color-swatches-quick-save-btn"
                  title="現在選択中の色をブランド色へ保存"
                  onClick={handleSaveCurrentBrandColor}
                  className="flex h-[24px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Plus className="h-2.5 w-2.5 shrink-0" />
                  <span>保存</span>
                </button>
              </div>

              {store.extractedPalette.length === 0 ? (
                <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]">
                  ボタンを押すとキャンバス画像から主要 5〜6 色を自動抽出します
                </div>
              ) : (
                <div className="space-y-1">
                  {store.extractedSourceLabel && (
                    <div className="truncate text-[10px] text-[var(--text-muted)]">
                      抽出元: {store.extractedSourceLabel}
                    </div>
                  )}
                  {visibleExtractedSwatches.length === 0 ? (
                    <div
                      data-testid="color-swatches-empty-search"
                      className="rounded-[2px] border border-dashed border-[var(--border-subtle)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
                    >
                      条件に一致する抽出色が見つかりませんでした
                    </div>
                  ) : (
                    <div className="grid grid-cols-3 gap-1">
                      {visibleExtractedSwatches.map((swatch, idx) => (
                        <button
                          key={swatch.hex}
                          type="button"
                          data-testid={`color-swatch-extracted-${idx}`}
                          data-swatch-hex={swatch.hex}
                          title={`${swatch.name} ${swatch.hex} (${swatch.percent}%) を適用`}
                          onClick={() => applySwatch(swatch.hex)}
                          className={`flex min-w-0 flex-col rounded-[2px] border p-1 text-left transition-colors ${
                            store.activeColorHex === swatch.hex
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                              : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--text-secondary)]"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="block h-5 w-full rounded-[1px] border border-[var(--border-default)]"
                            style={{ backgroundColor: swatch.hex }}
                          />
                          <span className="mt-0.5 flex items-center justify-between gap-0.5 text-[10px]">
                            <span className="truncate font-mono text-[var(--text-primary)]">
                              {swatch.hex}
                            </span>
                            <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                              {swatch.percent}%
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 外部パレット入出力（HEX / CSS 変数 / JSON / GIMP .gpl） */}
          <div
            data-testid="color-swatches-io-section"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
          >
            <button
              type="button"
              data-testid="color-swatches-io-toggle"
              aria-expanded={ioOpen}
              onClick={() => setIoOpen((prev) => !prev)}
              className="flex w-full items-center justify-between gap-1 text-left text-[10px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span className="flex items-center gap-1 whitespace-nowrap">
                <Download className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                <span>パレット入出力（取込 / 書出）</span>
              </span>
              <span className="text-[10px] font-normal text-[var(--text-muted)]">
                {ioOpen ? "閉じる" : "HEX・CSS・JSON・GPL"}
              </span>
            </button>

            {ioOpen && (
              <div data-testid="color-swatches-io-panel" className="space-y-1.5 pt-0.5">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="color-swatches-export-css"
                    onClick={() => handleExportPalette("css")}
                    className="h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    CSS 書出
                  </button>
                  <button
                    type="button"
                    data-testid="color-swatches-export-json"
                    onClick={() => handleExportPalette("json")}
                    className="h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    JSON 書出
                  </button>
                  <button
                    type="button"
                    data-testid="color-swatches-export-gpl"
                    onClick={() => handleExportPalette("gpl")}
                    className="h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    GPL 書出
                  </button>
                  <button
                    type="button"
                    data-testid="color-swatches-io-copy"
                    onClick={() => void handleCopyIoText()}
                    className="ml-auto flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Copy className="h-2.5 w-2.5" />
                    <span>コピー</span>
                  </button>
                </div>

                <textarea
                  aria-label="外部パレットテキスト"
                  data-testid="color-swatches-io-textarea"
                  rows={4}
                  value={ioText}
                  onChange={(event) => setIoText(event.target.value)}
                  placeholder={"#1E3A5F, #C83E2B\nまたは CSS 変数 / JSON / GIMP Palette"}
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />

                <div className="flex items-center gap-1">
                  <select
                    aria-label="取り込み形式"
                    data-testid="color-swatches-io-format-select"
                    value={ioFormat}
                    onChange={(event) =>
                      setIoFormat(event.target.value as ExternalPaletteFormat | "auto")
                    }
                    className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  >
                    <option value="auto">自動判定</option>
                    <option value="hex">HEX 一覧</option>
                    <option value="css">CSS 変数</option>
                    <option value="json">JSON</option>
                    <option value="gpl">GIMP (.gpl)</option>
                  </select>
                  <button
                    type="button"
                    data-testid="color-swatches-io-import-btn"
                    onClick={handleImportPalette}
                    className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
                  >
                    <Upload className="h-2.5 w-2.5" />
                    <span>一括取り込み</span>
                  </button>
                </div>

                {ioFeedback && (
                  <div
                    role={ioFeedback.tone === "warn" ? "alert" : "status"}
                    data-testid="color-swatches-io-feedback"
                    className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                      ioFeedback.tone === "ok"
                        ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                        : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    }`}
                  >
                    {ioFeedback.text}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 最近適用した色 */}
          {store.recentColors.length > 0 && (
            <div className="flex items-center gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
              <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
                履歴
              </span>
              <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
                {store.recentColors.slice(0, 8).map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    data-testid={`color-swatch-recent-${hex.slice(1)}`}
                    title={`最近使った色 ${hex}`}
                    aria-label={`履歴の色 ${hex}`}
                    onClick={() => applySwatch(hex)}
                    className="h-4 w-4 shrink-0 rounded-[2px] border border-[var(--border-default)] hover:scale-105"
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </div>
          )}

          {/* 配色提案（調和色：補色・類似色・トライアド・明暗） */}
          <div
            data-testid="color-swatches-harmony-section"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
          >
            <div className="flex items-center justify-between gap-1 text-[10px]">
              <span className="font-semibold whitespace-nowrap text-[var(--text-secondary)]">
                配色提案（調和色）
              </span>
              <span className="font-mono text-[var(--text-muted)]">基準 {harmonies.baseHex}</span>
            </div>

            <div className="grid grid-cols-3 gap-1 text-[10px]">
              {/* 補色 */}
              <div className="space-y-0.5">
                <div className="text-[10px] text-[var(--text-muted)]">補色</div>
                <div className="flex items-center gap-1">
                  {harmonies.complementary.map((item) => (
                    <button
                      key={item.hex}
                      type="button"
                      data-testid="color-harmony-complementary-0"
                      data-swatch-hex={item.hex}
                      title={`${item.label} (${item.hex})`}
                      aria-label={`補色 ${item.hex}`}
                      onClick={() => applySwatch(item.hex)}
                      className="h-4 flex-1 rounded-[2px] border border-[var(--border-default)]"
                      style={{ backgroundColor: item.hex }}
                    />
                  ))}
                </div>
              </div>

              {/* 類似色 */}
              <div className="space-y-0.5">
                <div className="text-[10px] text-[var(--text-muted)]">類似色</div>
                <div className="flex items-center gap-1">
                  {harmonies.analogous.map((item, idx) => (
                    <button
                      key={item.label}
                      type="button"
                      data-testid={`color-harmony-analogous-${idx}`}
                      data-swatch-hex={item.hex}
                      title={`${item.label} (${item.hex})`}
                      aria-label={`類似色 ${item.hex}`}
                      onClick={() => applySwatch(item.hex)}
                      className="h-4 flex-1 rounded-[2px] border border-[var(--border-default)]"
                      style={{ backgroundColor: item.hex }}
                    />
                  ))}
                </div>
              </div>

              {/* トライアド */}
              <div className="space-y-0.5">
                <div className="text-[10px] text-[var(--text-muted)]">トライアド</div>
                <div className="flex items-center gap-1">
                  {harmonies.triadic.map((item, idx) => (
                    <button
                      key={item.label}
                      type="button"
                      data-testid={`color-harmony-triadic-${idx}`}
                      data-swatch-hex={item.hex}
                      title={`${item.label} (${item.hex})`}
                      aria-label={`トライアド ${item.hex}`}
                      onClick={() => applySwatch(item.hex)}
                      className="h-4 flex-1 rounded-[2px] border border-[var(--border-default)]"
                      style={{ backgroundColor: item.hex }}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* 明暗バリエーション */}
            <div className="flex items-center gap-1">
              <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
                明暗
              </span>
              <div className="grid flex-1 grid-cols-4 gap-1">
                {harmonies.shadesTints.map((item, idx) => (
                  <button
                    key={item.label}
                    type="button"
                    data-testid={`color-harmony-shade-${idx}`}
                    data-swatch-hex={item.hex}
                    title={`${item.label} (${item.hex})`}
                    aria-label={`明暗バリエーション ${item.hex}`}
                    onClick={() => applySwatch(item.hex)}
                    className="h-3.5 rounded-[2px] border border-[var(--border-default)]"
                    style={{ backgroundColor: item.hex }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* WCAG 2.1 文字・背景コントラスト比チェッカー */}
          <div
            data-testid="color-swatches-contrast-section"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold whitespace-nowrap text-[var(--text-secondary)]">
                読みやすさ判定
              </span>
              <span
                data-testid="color-swatches-contrast-result"
                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums whitespace-nowrap ${contrastBadgeClass(contrast.tone)}`}
              >
                コントラスト比 {contrast.ratioLabel} · {contrast.summaryLabel}
              </span>
            </div>

            {/* プレビュー見本 + 文字色・背景色ピッカー */}
            <div className="flex items-center gap-1.5">
              <div
                data-testid="color-swatches-contrast-preview"
                className="flex h-[26px] min-w-[64px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] px-2 text-[11px] font-bold"
                style={{
                  color: contrast.foregroundHex,
                  backgroundColor: contrast.backgroundHex,
                }}
              >
                Aa 見出し
              </div>

              <label className="flex min-w-0 flex-1 items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px]">
                <span className="shrink-0 text-[var(--text-muted)]">文字</span>
                <input
                  type="color"
                  aria-label="比較用の文字色"
                  data-testid="color-swatches-contrast-fg-input"
                  value={normalizeSwatchColorInputHex(store.activeColorHex, "#ffd600")}
                  onChange={(event) => colorSwatchesActions.setActiveColor(event.target.value)}
                  className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                />
              </label>

              <label className="flex min-w-0 flex-1 items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px]">
                <span className="shrink-0 text-[var(--text-muted)]">背景</span>
                <input
                  type="color"
                  aria-label="比較用の背景色"
                  data-testid="color-swatches-contrast-bg-input"
                  value={normalizeSwatchColorInputHex(store.contrastBgHex, "#141518")}
                  onChange={(event) => colorSwatchesActions.setContrastBg(event.target.value)}
                  className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                />
              </label>

              <button
                type="button"
                data-testid="color-swatches-contrast-swap"
                aria-label="文字色と背景色を入れ替え"
                title="文字色と背景色を入れ替え"
                onClick={() => colorSwatchesActions.swapContrastColors()}
                className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ArrowLeftRight className="h-3 w-3" />
              </button>
            </div>

            <button
              type="button"
              data-testid="color-swatches-recommend-fg"
              onClick={handleApplyRecommendedForeground}
              className="flex h-[22px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Wand2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span>
                推奨文字色を適用 ({readableSuggestion.bestHex} ·{" "}
                {readableSuggestion.bestRatio.toFixed(1)}:1)
              </span>
            </button>
          </div>

          {statusNotice && (
            <div
              role={statusNotice.tone === "warn" ? "alert" : "status"}
              data-testid="color-swatches-status"
              className={`text-[10px] leading-snug ${
                statusNotice.tone === "warn"
                  ? "font-medium text-[var(--tone-amber-fg)]"
                  : "text-[var(--text-muted)]"
              }`}
            >
              {statusNotice.text}
            </div>
          )}
        </div>
      </details>
      <ColorHarmonyCudStudioPanel
        projectId={studio?.project?.id ?? "default"}
        layerName={layer?.id ?? layer?.name ?? "canvas"}
        disabled={disabled}
      />
    </div>
  );
}
