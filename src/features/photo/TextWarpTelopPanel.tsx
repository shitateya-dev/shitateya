import {
  ArrowLeftRight,
  BookmarkPlus,
  ClipboardCopy,
  ClipboardPaste,
  Download,
  Eye,
  EyeOff,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  applyTelopStylePreset,
  buildTextGradientCss,
  createDefaultTextWarpTelopConfig,
  hasActiveTextWarpTelop,
  isDefaultTextWarpTelopConfig,
  TELOP_STYLE_PRESETS,
  TEXT_WARP_KINDS,
  type TelopPresetId,
  type TelopStrokeSlotId,
  type TelopStrokeSpec,
  type TextWarpKind,
  type TextWarpTelopConfig,
} from "./textWarpTelopEngine";
import {
  areTelopConfigsEqual,
  cloneTelopConfig,
  copyTelopConfigToClipboard,
  countTelopConfigDiff,
  deleteTelopPreset,
  detectActiveTelopPresetId,
  exportTelopPackJson,
  filterTelopPresets,
  importTelopPackJson,
  loadTelopPresets,
  readTelopConfigFromClipboard,
  saveTelopPreset,
  TELOP_UNDO_LIMIT,
  type TelopImportDuplicatePolicy,
  type TelopStyleEntry,
  toggleTelopFavorite,
} from "./textWarpTelopPresetStore";

export interface TextWarpTelopPanelProps {
  config: TextWarpTelopConfig;
  layerName?: string;
  isTextLayer?: boolean;
  disabled?: boolean;
  onChange: (next: TextWarpTelopConfig) => void;
  onReset?: () => void;
  /** Optional layer/project scope key to reset panel-local undo/AB slots on external switch */
  scopeKey?: string;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

/**
 * YouTubeサムネイル向けの非破壊ワープ文字変形・二重／三重袋文字縁取り・文字グラデーション塗りパネル。
 * 1280×720 でも崩れない省スペース設計・純日本語表記・単一リセットボタン。
 */
export function TextWarpTelopPanel({
  config,
  layerName,
  isTextLayer = true,
  disabled = false,
  onChange,
  onReset,
  scopeKey,
}: TextWarpTelopPanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const isActive = hasActiveTextWarpTelop(config);
  const isDefault = isDefaultTextWarpTelopConfig(config);
  const matchedPresetId = useMemo(() => detectActiveTelopPresetId(config), [config]);

  // Custom styles, shared clipboard, A/B comparison, dedicated Undo/Redo & JSON share drawer
  const [presetStore, setPresetStore] = useState(() => loadTelopPresets());
  const [styleNameInput, setStyleNameInput] = useState("");
  const [styleNoteInput, setStyleNoteInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [hasClipboard, setHasClipboard] = useState(() => readTelopConfigFromClipboard() !== null);
  const [undoStack, setUndoStack] = useState<TextWarpTelopConfig[]>([]);
  const [redoStack, setRedoStack] = useState<TextWarpTelopConfig[]>([]);
  const [slotA, setSlotA] = useState<TextWarpTelopConfig | null>(null);
  const [slotB, setSlotB] = useState<TextWarpTelopConfig | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B">("B");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareJson, setShareJson] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<TelopImportDuplicatePolicy>("skip");
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const lastEmittedRef = useRef<TextWarpTelopConfig>(cloneTelopConfig(config));
  const prevScopeRef = useRef<string | undefined>(scopeKey);
  const prevLayerRef = useRef<string | undefined>(layerName);

  const warpDisabled = disabled || config.warp.kind === "none";
  const shadowSliderDisabled = disabled || !config.shadow.enabled;
  const gradientSliderDisabled = disabled || !config.gradientFill.enabled;
  const innerOutline = config.outlines[0];
  const middleOutline = config.outlines[1];
  const outerOutline = config.outlines[2];

  const prevRef = useRef({
    layerName,
    disabled,
    warpKind: config.warp.kind,
    warpDisabled,
    shadowSliderDisabled,
    gradientSliderDisabled,
    innerEnabled: innerOutline.enabled,
    middleEnabled: middleOutline.enabled,
    outerEnabled: outerOutline.enabled,
    bendPercent: config.warp.bendPercent,
    horizontalDistort: config.warp.horizontalDistort,
    verticalDistort: config.warp.verticalDistort,
    innerWidth: innerOutline.widthPx,
    middleWidth: middleOutline.widthPx,
    outerWidth: outerOutline.widthPx,
    shadowBlur: config.shadow.blurPx,
    gradientAngle: config.gradientFill.angleDeg,
  });

  useEffect(() => {
    const prev = prevRef.current;
    const disabledChanged =
      prev.warpKind !== config.warp.kind ||
      (disabled && !prev.disabled) ||
      (warpDisabled && !prev.warpDisabled) ||
      (shadowSliderDisabled && !prev.shadowSliderDisabled) ||
      (gradientSliderDisabled && !prev.gradientSliderDisabled) ||
      (sliderDrafts.isKeyDragging("outline:inner") && !innerOutline.enabled) ||
      (sliderDrafts.isKeyDragging("outline:middle") && !middleOutline.enabled) ||
      (sliderDrafts.isKeyDragging("outline:outer") && !outerOutline.enabled);
    const draggedChanged =
      prev.layerName !== layerName ||
      (sliderDrafts.isKeyDragging("warp:bend") && prev.bendPercent !== config.warp.bendPercent) ||
      (sliderDrafts.isKeyDragging("warp:hdistort") &&
        prev.horizontalDistort !== config.warp.horizontalDistort) ||
      (sliderDrafts.isKeyDragging("warp:vdistort") &&
        prev.verticalDistort !== config.warp.verticalDistort) ||
      (sliderDrafts.isKeyDragging("outline:inner") && prev.innerWidth !== innerOutline.widthPx) ||
      (sliderDrafts.isKeyDragging("outline:middle") &&
        prev.middleWidth !== middleOutline.widthPx) ||
      (sliderDrafts.isKeyDragging("outline:outer") && prev.outerWidth !== outerOutline.widthPx) ||
      (sliderDrafts.isKeyDragging("shadow:blur") && prev.shadowBlur !== config.shadow.blurPx) ||
      (sliderDrafts.isKeyDragging("gradient:angle") &&
        prev.gradientAngle !== config.gradientFill.angleDeg);
    if (disabledChanged || draggedChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    prevRef.current = {
      layerName,
      disabled,
      warpKind: config.warp.kind,
      warpDisabled,
      shadowSliderDisabled,
      gradientSliderDisabled,
      innerEnabled: innerOutline.enabled,
      middleEnabled: middleOutline.enabled,
      outerEnabled: outerOutline.enabled,
      bendPercent: config.warp.bendPercent,
      horizontalDistort: config.warp.horizontalDistort,
      verticalDistort: config.warp.verticalDistort,
      innerWidth: innerOutline.widthPx,
      middleWidth: middleOutline.widthPx,
      outerWidth: outerOutline.widthPx,
      shadowBlur: config.shadow.blurPx,
      gradientAngle: config.gradientFill.angleDeg,
    };
  }, [
    layerName,
    disabled,
    config.warp.kind,
    warpDisabled,
    shadowSliderDisabled,
    gradientSliderDisabled,
    innerOutline.enabled,
    innerOutline.widthPx,
    middleOutline.enabled,
    middleOutline.widthPx,
    outerOutline.enabled,
    outerOutline.widthPx,
    config.warp.bendPercent,
    config.warp.horizontalDistort,
    config.warp.verticalDistort,
    config.shadow.blurPx,
    config.gradientFill.angleDeg,
    sliderDrafts,
  ]);

  const displayBend = Math.round(sliderDrafts.getValue("warp:bend", config.warp.bendPercent));
  const displayHDistort = Math.round(
    sliderDrafts.getValue("warp:hdistort", config.warp.horizontalDistort),
  );
  const displayVDistort = Math.round(
    sliderDrafts.getValue("warp:vdistort", config.warp.verticalDistort),
  );
  const displayShadowBlur = Math.round(sliderDrafts.getValue("shadow:blur", config.shadow.blurPx));
  const displayGradientAngle = Math.round(
    sliderDrafts.getValue("gradient:angle", config.gradientFill.angleDeg),
  );

  const stops = config.gradientFill.stops;
  const startColor = stops[0]?.color ?? "#fff7b2";
  const midColor = stops[1]?.color ?? "#ffbe1a";
  const endColor = stops[2]?.color ?? stops[stops.length - 1]?.color ?? "#c96a00";

  // Reset panel-local undo/redo and A/B slots only on external scope/layer/config change
  useEffect(() => {
    const scopeChanged = prevScopeRef.current !== scopeKey || prevLayerRef.current !== layerName;
    const externalChanged = !areTelopConfigsEqual(config, lastEmittedRef.current);
    if (scopeChanged || externalChanged) {
      prevScopeRef.current = scopeKey;
      prevLayerRef.current = layerName;
      lastEmittedRef.current = cloneTelopConfig(config);
      setUndoStack([]);
      setRedoStack([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot("B");
    }
  }, [scopeKey, layerName, config]);

  const emitCoreChange = (nextConfig: TextWarpTelopConfig, options?: { recordUndo?: boolean }) => {
    const prevSnapshot = cloneTelopConfig(config);
    const normalizedNext: TextWarpTelopConfig = {
      ...nextConfig,
      presetId: detectActiveTelopPresetId(nextConfig),
    };
    lastEmittedRef.current = cloneTelopConfig(normalizedNext);
    if (options?.recordUndo !== false && !areTelopConfigsEqual(prevSnapshot, normalizedNext)) {
      setUndoStack((prev) => [...prev.slice(-(TELOP_UNDO_LIMIT - 1)), prevSnapshot]);
      setRedoStack([]);
    }
    onChange(normalizedNext);
  };

  const handleToggleEnabled = () => {
    if (disabled) return;
    sliderDrafts.cancelActive(undefined, false);
    emitCoreChange({
      ...config,
      enabled: !config.enabled,
    });
  };

  const handleReset = () => {
    if (disabled) return;
    sliderDrafts.cancelActive(undefined, false);
    const defaults = createDefaultTextWarpTelopConfig();
    if (onReset) {
      lastEmittedRef.current = cloneTelopConfig(defaults);
      if (!areTelopConfigsEqual(config, defaults)) {
        setUndoStack((prev) => [...prev.slice(-(TELOP_UNDO_LIMIT - 1)), cloneTelopConfig(config)]);
        setRedoStack([]);
      }
      onReset();
      return;
    }
    emitCoreChange(defaults);
  };

  const handleApplyPreset = (presetId: TelopPresetId) => {
    if (disabled || (config.enabled && matchedPresetId === presetId)) return;
    sliderDrafts.cancelActive(undefined, false);
    emitCoreChange(applyTelopStylePreset(presetId));
  };

  const handleSelectWarpKind = (kind: TextWarpKind) => {
    if (disabled) return;
    if (config.warp.kind === kind && (kind === "none" || config.enabled)) return;
    sliderDrafts.cancelActive(undefined, false);
    const nextBend =
      kind === "none" ? 0 : config.warp.bendPercent === 0 ? 25 : config.warp.bendPercent;
    emitCoreChange({
      ...config,
      enabled: kind === "none" ? config.enabled : true,
      presetId: null,
      warp: {
        ...config.warp,
        kind,
        bendPercent: nextBend,
      },
    });
  };

  const handleWarpField = (
    field: "bendPercent" | "horizontalDistort" | "verticalDistort",
    value: number,
  ) => {
    if (disabled || !Number.isFinite(value)) return;
    const rounded = Math.round(value);
    if (config.enabled && config.warp[field] === rounded) return;
    emitCoreChange({
      ...config,
      enabled: true,
      presetId: null,
      warp: {
        ...config.warp,
        [field]: rounded,
      },
    });
  };

  const handleOutlinePatch = (
    slotId: TelopStrokeSlotId,
    patch: Partial<Pick<TelopStrokeSpec, "enabled" | "color" | "widthPx">>,
  ) => {
    if (disabled) return;
    const current = config.outlines.find((stroke) => stroke.id === slotId);
    if (!current) return;
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled;
    const nextColor = patch.color !== undefined ? patch.color : current.color;
    const nextWidth = patch.widthPx !== undefined ? Math.round(patch.widthPx) : current.widthPx;
    if (
      config.enabled &&
      nextEnabled === current.enabled &&
      nextColor.toLowerCase() === current.color.toLowerCase() &&
      nextWidth === current.widthPx
    ) {
      return;
    }
    const nextOutlines = config.outlines.map((stroke) =>
      stroke.id === slotId
        ? { ...stroke, enabled: nextEnabled, color: nextColor, widthPx: nextWidth }
        : stroke,
    ) as unknown as readonly [TelopStrokeSpec, TelopStrokeSpec, TelopStrokeSpec];
    emitCoreChange({
      ...config,
      enabled: true,
      presetId: null,
      outlines: nextOutlines,
    });
  };

  const handleGradientStopColor = (stopIndex: 0 | 1 | 2, color: string) => {
    if (disabled) return;
    const nextColors: [string, string, string] = [startColor, midColor, endColor];
    if (
      config.enabled &&
      config.gradientFill.enabled &&
      nextColors[stopIndex].toLowerCase() === color.toLowerCase()
    ) {
      return;
    }
    nextColors[stopIndex] = color;
    emitCoreChange({
      ...config,
      enabled: true,
      presetId: null,
      gradientFill: {
        ...config.gradientFill,
        enabled: true,
        stops: [
          { offset: 0, color: nextColors[0] },
          { offset: 0.5, color: nextColors[1] },
          { offset: 1, color: nextColors[2] },
        ],
      },
    });
  };

  const handleUndo = () => {
    if (disabled || undoStack.length === 0) return;
    sliderDrafts.cancelActive(undefined, false);
    const target = undoStack[undoStack.length - 1];
    const currentSnapshot = cloneTelopConfig(config);
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-(TELOP_UNDO_LIMIT - 1)), currentSnapshot]);
    emitCoreChange(target, { recordUndo: false });
    setFeedback({ kind: "ok", text: "スタイル操作を元に戻しました。" });
  };

  const handleRedo = () => {
    if (disabled || redoStack.length === 0) return;
    sliderDrafts.cancelActive(undefined, false);
    const target = redoStack[redoStack.length - 1];
    const currentSnapshot = cloneTelopConfig(config);
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-(TELOP_UNDO_LIMIT - 1)), currentSnapshot]);
    emitCoreChange(target, { recordUndo: false });
    setFeedback({ kind: "ok", text: "スタイル操作をやり直しました。" });
  };

  const handleCopy = () => {
    if (disabled) return;
    copyTelopConfigToClipboard(config);
    setHasClipboard(true);
    setFeedback({ kind: "ok", text: "現在のワープ・袋文字設定をコピーしました。" });
  };

  const handlePaste = () => {
    if (disabled) return;
    const copied = readTelopConfigFromClipboard();
    if (!copied) {
      setHasClipboard(false);
      setFeedback({ kind: "error", text: "貼り付けできるコピー設定がありません。" });
      return;
    }
    sliderDrafts.cancelActive(undefined, false);
    emitCoreChange(copied);
    setFeedback({ kind: "ok", text: "コピー済みのスタイル設定を貼り付けました。" });
  };

  const handleCaptureSlotA = () => {
    if (disabled) return;
    setSlotA(cloneTelopConfig(config));
    setSlotB(null);
    setActiveSlot("B");
    setFeedback({ kind: "ok", text: "現在のデザインを案Aに記録しました。" });
  };

  const handleToggleAb = () => {
    if (disabled || !slotA) return;
    sliderDrafts.cancelActive(undefined, false);
    if (activeSlot === "B") {
      setSlotB(cloneTelopConfig(config));
      setActiveSlot("A");
      emitCoreChange(slotA, { recordUndo: false });
    } else {
      const targetB = slotB ?? config;
      setActiveSlot("B");
      emitCoreChange(targetB, { recordUndo: false });
    }
  };

  const handleClearAb = () => {
    setSlotA(null);
    setSlotB(null);
    setActiveSlot("B");
    setFeedback({ kind: "ok", text: "比較用の案A控えを解除しました。" });
  };

  const handleSaveStyle = () => {
    if (disabled) return;
    const res = saveTelopPreset(presetStore, {
      name: styleNameInput,
      note: styleNoteInput,
      config,
    });
    if (res.error || !res.savedStyle) {
      setFeedback({ kind: "error", text: res.error ?? "保存に失敗しました。" });
      return;
    }
    setPresetStore(res.nextState);
    setStyleNameInput("");
    setStyleNoteInput("");
    setFeedback({
      kind: "ok",
      text: res.updatedExisting
        ? `「${res.savedStyle.name}」を更新しました。`
        : `「${res.savedStyle.name}」を保存しました。`,
    });
  };

  const handleApplyStyle = (style: TelopStyleEntry) => {
    if (disabled) return;
    sliderDrafts.cancelActive(undefined, false);
    emitCoreChange(style.config);
    setFeedback({ kind: "ok", text: `「${style.name}」を適用しました。` });
  };

  const handleToggleFavorite = (styleId: string) => {
    if (disabled) return;
    setPresetStore((prev) => toggleTelopFavorite(prev, styleId));
  };

  const handleDeleteStyle = (style: TelopStyleEntry) => {
    if (disabled) return;
    setPresetStore((prev) => deleteTelopPreset(prev, style.id));
    setFeedback({ kind: "ok", text: `「${style.name}」を削除しました。` });
  };

  const handleExportPack = () => {
    if (disabled) return;
    const res = exportTelopPackJson(presetStore);
    if (res.error || !res.json) {
      setFeedback({ kind: "error", text: res.error ?? "書き出しに失敗しました。" });
      return;
    }
    setShareJson(res.json);
    setFeedback({ kind: "ok", text: `自作スタイル ${res.count}件を共有用に書き出しました。` });
  };

  const handleImportPack = () => {
    if (disabled) return;
    const res = importTelopPackJson(presetStore, shareJson, duplicatePolicy);
    if (res.error) {
      setFeedback({ kind: "error", text: res.error });
      return;
    }
    setPresetStore(res.nextState);
    setFeedback({ kind: "ok", text: res.summary });
  };

  const abDiffCount = useMemo(() => {
    if (!slotA) return 0;
    return activeSlot === "A"
      ? slotB
        ? countTelopConfigDiff(slotA, slotB)
        : 0
      : countTelopConfigDiff(slotA, config);
  }, [slotA, slotB, activeSlot, config]);

  const filteredStyles = useMemo(
    () => filterTelopPresets(presetStore, searchQuery, favoritesOnly),
    [presetStore, searchQuery, favoritesOnly],
  );
  const favoriteSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);

  const bendBinding = warpDisabled
    ? undefined
    : sliderDrafts.bindRange("warp:bend", config.warp.bendPercent, undefined, (nextVal) =>
        handleWarpField("bendPercent", nextVal),
      );
  const hDistortBinding = warpDisabled
    ? undefined
    : sliderDrafts.bindRange("warp:hdistort", config.warp.horizontalDistort, undefined, (nextVal) =>
        handleWarpField("horizontalDistort", nextVal),
      );
  const vDistortBinding = warpDisabled
    ? undefined
    : sliderDrafts.bindRange("warp:vdistort", config.warp.verticalDistort, undefined, (nextVal) =>
        handleWarpField("verticalDistort", nextVal),
      );
  const shadowBlurBinding = shadowSliderDisabled
    ? undefined
    : sliderDrafts.bindRange("shadow:blur", config.shadow.blurPx, undefined, (nextVal) => {
        if (!Number.isFinite(nextVal)) return;
        const rounded = Math.round(nextVal);
        if (config.enabled && config.shadow.blurPx === rounded) return;
        emitCoreChange({
          ...config,
          enabled: true,
          presetId: null,
          shadow: { ...config.shadow, blurPx: rounded },
        });
      });
  const gradientAngleBinding = gradientSliderDisabled
    ? undefined
    : sliderDrafts.bindRange(
        "gradient:angle",
        config.gradientFill.angleDeg,
        undefined,
        (nextVal) => {
          if (!Number.isFinite(nextVal)) return;
          const rounded = Math.round(nextVal);
          if (config.enabled && config.gradientFill.angleDeg === rounded) return;
          emitCoreChange({
            ...config,
            enabled: true,
            presetId: null,
            gradientFill: {
              ...config.gradientFill,
              angleDeg: rounded,
            },
          });
        },
      );

  return (
    <section
      data-testid="text-warp-telop-panel"
      aria-label="ワープ文字・多重縁取り装飾"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* ヘッダー行：対象レイヤー・状態・有効切替・リセット */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-[11px] font-semibold leading-tight">
            <span className="truncate whitespace-nowrap">ワープ・袋文字</span>
            {isActive && (
              <span
                data-testid="text-warp-telop-active-badge"
                className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] text-[var(--text-primary)]"
              >
                適用中
              </span>
            )}
          </div>
          {layerName && (
            <div className="truncate text-[10px] text-[var(--text-muted)]">{layerName}</div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="text-warp-telop-enabled-toggle"
            aria-pressed={config.enabled}
            aria-label="ワープ文字・多重縁取りの有効切替"
            onClick={handleToggleEnabled}
            className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {config.enabled ? (
              <Eye className="h-3 w-3 shrink-0" />
            ) : (
              <EyeOff className="h-3 w-3 shrink-0" />
            )}
            <span>{config.enabled ? "有効" : "無効"}</span>
          </button>

          <button
            type="button"
            disabled={disabled || isDefault}
            data-testid="text-warp-telop-reset-btn"
            aria-label="ワープ文字・多重縁取りをリセット"
            title="ワープ変形・多重縁取り・文字グラデーションを初期状態へ戻す"
            onClick={handleReset}
            className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {!isTextLayer && (
        <div
          data-testid="text-warp-telop-non-text-hint"
          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-muted)]"
        >
          テキストレイヤーを選択するとキャンバスへリアルタイム反映されます。
        </div>
      )}

      {/* 操作バー：戻す・進む・コピー・貼付・2案比較・共有 */}
      <div
        data-testid="telop-ops-bar"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={disabled || undoStack.length === 0}
            data-testid="telop-undo-btn"
            onClick={handleUndo}
            title="直前のスタイル操作を元に戻す"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            戻す
          </button>
          <button
            type="button"
            disabled={disabled || redoStack.length === 0}
            data-testid="telop-redo-btn"
            onClick={handleRedo}
            title="取り消したスタイル操作をやり直す"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            進む
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="telop-copy-btn"
            onClick={handleCopy}
            title="現在のワープ・袋文字設定をコピー"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
            コピー
          </button>
          <button
            type="button"
            disabled={disabled || !hasClipboard}
            data-testid="telop-paste-btn"
            onClick={handlePaste}
            title="コピー済みのスタイル設定を貼り付け"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            貼付
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="telop-ab-capture-a-btn"
            onClick={handleCaptureSlotA}
            className={`flex h-[22px] flex-1 items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            案A控え
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="telop-ab-toggle-btn"
            aria-pressed={slotA !== null && activeSlot === "A"}
            onClick={handleToggleAb}
            className={`flex h-[22px] flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              slotA
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
            {slotA ? (activeSlot === "A" ? "案A中" : "案B中") : "A/B"}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="telop-share-toggle-btn"
            aria-expanded={shareOpen}
            onClick={() => setShareOpen((v) => !v)}
            className={`flex h-[22px] shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            共有
          </button>
        </div>

        {slotA && (
          <div className="flex items-center justify-between gap-1.5">
            <span
              data-testid="telop-ab-diff-badge"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
            >
              差分 {abDiffCount}項目
            </span>
            <button
              type="button"
              disabled={disabled}
              data-testid="telop-ab-clear-btn"
              onClick={handleClearAb}
              className={`rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              控え解除
            </button>
          </div>
        )}

        {feedback && (
          <output
            data-testid="telop-feedback"
            className={`block rounded-[2px] border px-1.5 py-1 text-[10px] ${
              feedback.kind === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
            }`}
          >
            {feedback.text}
          </output>
        )}

        {shareOpen && (
          <div
            data-testid="telop-share-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                スタイルパック共有
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="telop-export-btn"
                  onClick={handleExportPack}
                  className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  書出
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="telop-import-btn"
                  onClick={handleImportPack}
                  className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Upload className="h-2.5 w-2.5 shrink-0" />
                  取込
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] text-[var(--text-secondary)]">重複時:</span>
              {(
                [
                  { id: "skip", label: "スキップ" },
                  { id: "overwrite", label: "上書き" },
                  { id: "rename", label: "別名追加" },
                ] as const
              ).map((opt) => {
                const selected = duplicatePolicy === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-testid={`telop-dup-policy-${opt.id}`}
                    aria-pressed={selected}
                    onClick={() => setDuplicatePolicy(opt.id)}
                    className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                      selected
                        ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <textarea
              data-testid="telop-share-textarea"
              aria-label="共有スタイルパック JSON"
              value={shareJson}
              disabled={disabled}
              onChange={(e) => setShareJson(e.currentTarget.value)}
              placeholder="書き出し結果または取り込む JSON を貼り付け"
              rows={4}
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* 定番サムネ文字スタイルプリセット（6種） */}
      <div className="space-y-1">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
          定番サムネ文字プリセット
        </div>
        <div className="grid grid-cols-2 gap-1">
          {TELOP_STYLE_PRESETS.map((preset) => {
            const selected = matchedPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`telop-preset-${preset.id}`}
                aria-pressed={selected}
                title={preset.description}
                onClick={() => handleApplyPreset(preset.id)}
                className={`flex min-w-0 items-center gap-1 overflow-hidden rounded-[2px] border px-1 py-1 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border text-[10px] font-black leading-none"
                  style={{
                    background: preset.previewBgCss,
                    borderColor: preset.previewStrokeColor,
                  }}
                >
                  <span
                    style={{
                      backgroundImage: preset.previewTextGradientCss,
                      WebkitBackgroundClip: "text",
                      backgroundClip: "text",
                      color: "transparent",
                    }}
                  >
                    あ
                  </span>
                </span>
                <span className="truncate whitespace-nowrap text-[10px] font-medium">
                  {preset.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ワープ変形 */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between text-[10px] font-semibold text-[var(--text-secondary)]">
          <span>ワープ変形</span>
          <span
            data-testid="telop-warp-bend-header-value"
            className={`tabular-nums ${
              warpDisabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
            }`}
          >
            {displayBend > 0 ? `+${displayBend}%` : `${displayBend}%`}
          </span>
        </div>

        <fieldset aria-label="ワープ形状" className="m-0 grid grid-cols-4 gap-1 border-0 p-0">
          {TEXT_WARP_KINDS.map((kind) => {
            const active = config.warp.kind === kind.id;
            return (
              <button
                key={kind.id}
                type="button"
                disabled={disabled}
                data-testid={`telop-warp-kind-${kind.id}`}
                aria-pressed={active}
                onClick={() => handleSelectWarpKind(kind.id)}
                className={`h-[22px] min-w-0 whitespace-nowrap rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="block truncate">{kind.label}</span>
              </button>
            );
          })}
        </fieldset>

        <div className="space-y-0.5">
          <div
            className={`flex items-center justify-between text-[10px] ${
              warpDisabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
            }`}
          >
            <span>曲がり強さ</span>
            <span
              data-testid="telop-warp-bend-value"
              className={`tabular-nums ${
                warpDisabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
              }`}
            >
              {displayBend}%
            </span>
          </div>
          <div className="relative flex h-4 items-center">
            <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
              <span
                aria-hidden="true"
                className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
              />
              <span
                className={`absolute top-0 h-[2px] ${
                  warpDisabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
                }`}
                style={{
                  left: `${Math.min(50, ((displayBend + 100) / 200) * 100)}%`,
                  width: `${Math.abs(((displayBend + 100) / 200) * 100 - 50)}%`,
                }}
              />
            </div>
            <input
              type="range"
              min={-100}
              max={100}
              step={1}
              disabled={warpDisabled}
              data-testid="telop-warp-bend-slider"
              aria-label="曲がり強さ"
              value={displayBend}
              onPointerDown={bendBinding?.onPointerDown}
              onChange={bendBinding?.onChange}
              onPointerUp={bendBinding?.onPointerUp}
              onPointerCancel={bendBinding?.onPointerCancel}
              onLostPointerCapture={bendBinding?.onLostPointerCapture}
              onKeyDown={bendBinding?.onKeyDown}
              className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-0.5">
            <div
              className={`flex items-center justify-between text-[10px] ${
                warpDisabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
              }`}
            >
              <span>水平歪み</span>
              <span data-testid="telop-warp-hdistort-value" className="tabular-nums">
                {displayHDistort}%
              </span>
            </div>
            <div className="relative flex h-4 items-center">
              <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
                <span
                  aria-hidden="true"
                  className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
                />
                <span
                  className={`absolute top-0 h-[2px] ${
                    warpDisabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
                  }`}
                  style={{
                    left: `${Math.min(50, ((displayHDistort + 50) / 100) * 100)}%`,
                    width: `${Math.abs(((displayHDistort + 50) / 100) * 100 - 50)}%`,
                  }}
                />
              </div>
              <input
                type="range"
                min={-50}
                max={50}
                step={1}
                disabled={warpDisabled}
                data-testid="telop-warp-hdistort-slider"
                aria-label="水平歪み"
                value={displayHDistort}
                onPointerDown={hDistortBinding?.onPointerDown}
                onChange={hDistortBinding?.onChange}
                onPointerUp={hDistortBinding?.onPointerUp}
                onPointerCancel={hDistortBinding?.onPointerCancel}
                onLostPointerCapture={hDistortBinding?.onLostPointerCapture}
                onKeyDown={hDistortBinding?.onKeyDown}
                className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
              />
            </div>
          </div>

          <div className="space-y-0.5">
            <div
              className={`flex items-center justify-between text-[10px] ${
                warpDisabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
              }`}
            >
              <span>垂直歪み</span>
              <span data-testid="telop-warp-vdistort-value" className="tabular-nums">
                {displayVDistort}%
              </span>
            </div>
            <div className="relative flex h-4 items-center">
              <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
                <span
                  aria-hidden="true"
                  className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
                />
                <span
                  className={`absolute top-0 h-[2px] ${
                    warpDisabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
                  }`}
                  style={{
                    left: `${Math.min(50, ((displayVDistort + 50) / 100) * 100)}%`,
                    width: `${Math.abs(((displayVDistort + 50) / 100) * 100 - 50)}%`,
                  }}
                />
              </div>
              <input
                type="range"
                min={-50}
                max={50}
                step={1}
                disabled={warpDisabled}
                data-testid="telop-warp-vdistort-slider"
                aria-label="垂直歪み"
                value={displayVDistort}
                onPointerDown={vDistortBinding?.onPointerDown}
                onChange={vDistortBinding?.onChange}
                onPointerUp={vDistortBinding?.onPointerUp}
                onPointerCancel={vDistortBinding?.onPointerCancel}
                onLostPointerCapture={vDistortBinding?.onLostPointerCapture}
                onKeyDown={vDistortBinding?.onKeyDown}
                className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
              />
            </div>
          </div>
        </div>
      </div>

      {/* 多重縁取り（袋文字：内側・中間・外側） */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
          多重縁取り（袋文字）
        </div>
        <div className="space-y-1.5">
          {config.outlines.map((stroke) => {
            const strokeDisabled = disabled || !stroke.enabled;
            const draftKey = `outline:${stroke.id}`;
            const displayWidth = Math.round(sliderDrafts.getValue(draftKey, stroke.widthPx));
            const widthBinding = strokeDisabled
              ? undefined
              : sliderDrafts.bindRange(draftKey, stroke.widthPx, undefined, (nextVal) =>
                  handleOutlinePatch(stroke.id, { widthPx: nextVal }),
                );
            return (
              <div
                key={stroke.id}
                data-testid={`telop-outline-row-${stroke.id}`}
                className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <label
                    className={`flex items-center gap-1 text-[10px] font-medium ${
                      disabled
                        ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
                        : "cursor-pointer text-[var(--text-primary)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={disabled}
                      data-testid={`telop-outline-toggle-${stroke.id}`}
                      checked={stroke.enabled}
                      onChange={(e) => {
                        if (disabled) return;
                        if (!e.target.checked) sliderDrafts.cancelActive(undefined, false);
                        handleOutlinePatch(stroke.id, { enabled: e.target.checked });
                      }}
                      className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                    />
                    <span className="whitespace-nowrap">{stroke.label}</span>
                  </label>

                  <div className="flex items-center gap-1.5">
                    <input
                      type="color"
                      disabled={disabled}
                      data-testid={`telop-outline-color-${stroke.id}`}
                      aria-label={`${stroke.label}の色`}
                      value={stroke.color}
                      onChange={(e) =>
                        handleOutlinePatch(stroke.id, { color: e.target.value, enabled: true })
                      }
                      className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
                    />
                    <span
                      data-testid={`telop-outline-width-value-${stroke.id}`}
                      className={`w-7 text-right tabular-nums text-[10px] ${
                        strokeDisabled
                          ? "text-[var(--select-fg-disabled)]"
                          : "text-[var(--text-muted)]"
                      }`}
                    >
                      {displayWidth}px
                    </span>
                  </div>
                </div>

                <div className="relative flex h-4 items-center">
                  <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
                    <span
                      className={`absolute top-0 left-0 h-[2px] ${
                        strokeDisabled
                          ? "bg-[var(--select-fg-disabled)]"
                          : "bg-[var(--accent-focus)]"
                      }`}
                      style={{ width: `${Math.max(0, Math.min(100, (displayWidth / 32) * 100))}%` }}
                    />
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={32}
                    step={1}
                    disabled={strokeDisabled}
                    data-testid={`telop-outline-width-${stroke.id}`}
                    aria-label={`${stroke.label}の太さ`}
                    value={displayWidth}
                    onPointerDown={widthBinding?.onPointerDown}
                    onChange={widthBinding?.onChange}
                    onPointerUp={widthBinding?.onPointerUp}
                    onPointerCancel={widthBinding?.onPointerCancel}
                    onLostPointerCapture={widthBinding?.onLostPointerCapture}
                    onKeyDown={widthBinding?.onKeyDown}
                    className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* 影（ドロップシャドウ） */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
          <label
            className={`flex items-center gap-1 text-[10px] font-medium ${
              disabled
                ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
                : "cursor-pointer text-[var(--text-secondary)]"
            }`}
          >
            <input
              type="checkbox"
              disabled={disabled}
              data-testid="telop-shadow-toggle"
              checked={config.shadow.enabled}
              onChange={(e) => {
                if (disabled || (config.enabled && e.target.checked === config.shadow.enabled)) {
                  return;
                }
                if (!e.target.checked) sliderDrafts.cancelActive(undefined, false);
                emitCoreChange({
                  ...config,
                  enabled: true,
                  presetId: null,
                  shadow: { ...config.shadow, enabled: e.target.checked },
                });
              }}
              className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
            <span className="whitespace-nowrap">影を落とす</span>
          </label>
          <div className="flex items-center gap-1.5">
            <input
              type="color"
              disabled={disabled}
              data-testid="telop-shadow-color"
              aria-label="影の色"
              value={config.shadow.color}
              onChange={(e) => {
                if (
                  disabled ||
                  (config.enabled &&
                    config.shadow.enabled &&
                    e.target.value.toLowerCase() === config.shadow.color.toLowerCase())
                ) {
                  return;
                }
                emitCoreChange({
                  ...config,
                  enabled: true,
                  presetId: null,
                  shadow: { ...config.shadow, enabled: true, color: e.target.value },
                });
              }}
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
            />
            <div className="relative flex h-4 w-16 items-center">
              <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
                <span
                  className={`absolute top-0 left-0 h-[2px] ${
                    shadowSliderDisabled
                      ? "bg-[var(--select-fg-disabled)]"
                      : "bg-[var(--accent-focus)]"
                  }`}
                  style={{
                    width: `${Math.max(0, Math.min(100, (displayShadowBlur / 32) * 100))}%`,
                  }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={32}
                step={1}
                disabled={shadowSliderDisabled}
                data-testid="telop-shadow-blur"
                aria-label="影のぼかし"
                value={displayShadowBlur}
                onPointerDown={shadowBlurBinding?.onPointerDown}
                onChange={shadowBlurBinding?.onChange}
                onPointerUp={shadowBlurBinding?.onPointerUp}
                onPointerCancel={shadowBlurBinding?.onPointerCancel}
                onLostPointerCapture={shadowBlurBinding?.onLostPointerCapture}
                onKeyDown={shadowBlurBinding?.onKeyDown}
                className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
              />
            </div>
            <span
              data-testid="telop-shadow-blur-value"
              className={`w-6 text-right tabular-nums text-[10px] ${
                shadowSliderDisabled
                  ? "text-[var(--select-fg-disabled)]"
                  : "text-[var(--text-muted)]"
              }`}
            >
              {displayShadowBlur}px
            </span>
          </div>
        </div>
      </div>

      {/* 文字グラデーション塗り */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-1.5">
          <label
            className={`flex items-center gap-1 text-[10px] font-semibold ${
              disabled
                ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
                : "cursor-pointer text-[var(--text-secondary)]"
            }`}
          >
            <input
              type="checkbox"
              disabled={disabled}
              data-testid="telop-gradient-toggle"
              checked={config.gradientFill.enabled}
              onChange={(e) => {
                if (
                  disabled ||
                  (config.enabled && e.target.checked === config.gradientFill.enabled)
                ) {
                  return;
                }
                if (!e.target.checked) sliderDrafts.cancelActive(undefined, false);
                emitCoreChange({
                  ...config,
                  enabled: true,
                  presetId: null,
                  gradientFill: {
                    ...config.gradientFill,
                    enabled: e.target.checked,
                  },
                });
              }}
              className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
            <span className="whitespace-nowrap">文字グラデーション塗り</span>
          </label>
          <span
            data-testid="telop-gradient-angle-header-value"
            className={`tabular-nums text-[10px] ${
              gradientSliderDisabled
                ? "text-[var(--select-fg-disabled)]"
                : "text-[var(--text-muted)]"
            }`}
          >
            {displayGradientAngle}°
          </span>
        </div>

        <div
          aria-hidden="true"
          data-testid="telop-gradient-preview-bar"
          className="h-2.5 w-full rounded-[2px] border border-[var(--border-default)]"
          style={{
            background: buildTextGradientCss({
              ...config.gradientFill,
              angleDeg: displayGradientAngle,
            }),
          }}
        />

        <div className="space-y-0.5">
          <div
            className={`flex items-center justify-between text-[10px] ${
              gradientSliderDisabled
                ? "text-[var(--select-fg-disabled)]"
                : "text-[var(--text-muted)]"
            }`}
          >
            <span>グラデーション角度</span>
            <span data-testid="telop-gradient-angle-value" className="tabular-nums">
              {displayGradientAngle}°
            </span>
          </div>
          <div className="relative flex h-4 items-center">
            <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
              <span
                className={`absolute top-0 left-0 h-[2px] ${
                  gradientSliderDisabled
                    ? "bg-[var(--select-fg-disabled)]"
                    : "bg-[var(--accent-focus)]"
                }`}
                style={{
                  width: `${Math.max(0, Math.min(100, (displayGradientAngle / 360) * 100))}%`,
                }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={360}
              step={5}
              disabled={gradientSliderDisabled}
              data-testid="telop-gradient-angle-slider"
              aria-label="グラデーション角度"
              value={displayGradientAngle}
              onPointerDown={gradientAngleBinding?.onPointerDown}
              onChange={gradientAngleBinding?.onChange}
              onPointerUp={gradientAngleBinding?.onPointerUp}
              onPointerCancel={gradientAngleBinding?.onPointerCancel}
              onLostPointerCapture={gradientAngleBinding?.onLostPointerCapture}
              onKeyDown={gradientAngleBinding?.onKeyDown}
              className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { idx: 0 as const, label: "開始色", color: startColor, testId: "telop-grad-start" },
              { idx: 1 as const, label: "中間色", color: midColor, testId: "telop-grad-mid" },
              { idx: 2 as const, label: "終了色", color: endColor, testId: "telop-grad-end" },
            ] as const
          ).map((item) => (
            <label
              key={item.testId}
              className={`flex min-w-0 flex-col items-center gap-0.5 rounded-[2px] border py-1 text-[10px] ${
                disabled
                  ? "cursor-not-allowed border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
              }`}
            >
              <span className="truncate whitespace-nowrap">{item.label}</span>
              <input
                type="color"
                disabled={disabled}
                data-testid={item.testId}
                aria-label={item.label}
                value={item.color}
                onChange={(e) => handleGradientStopColor(item.idx, e.target.value)}
                className="h-4 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
              />
            </label>
          ))}
        </div>
      </div>

      {/* 自作テロップスタイル管理 */}
      <div
        data-testid="telop-custom-styles-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
            自作テロップスタイル
          </span>
          <span
            data-testid="telop-custom-count"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {presetStore.styles.length} 件
          </span>
        </div>

        <div className="space-y-1">
          <input
            type="text"
            value={styleNameInput}
            disabled={disabled}
            data-testid="telop-style-name-input"
            aria-label="自作スタイル名"
            maxLength={48}
            onChange={(e) => setStyleNameInput(e.currentTarget.value)}
            placeholder="スタイル名（例: 衝撃見出し赤）"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          <input
            type="text"
            value={styleNoteInput}
            disabled={disabled}
            data-testid="telop-style-note-input"
            aria-label="用途メモ"
            maxLength={120}
            onChange={(e) => setStyleNoteInput(e.currentTarget.value)}
            placeholder="用途メモ（例: 解説サムネメイン）"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          <button
            type="button"
            disabled={disabled || !styleNameInput.trim()}
            data-testid="telop-style-save-btn"
            onClick={handleSaveStyle}
            className={`flex w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-semibold text-[var(--status-ok-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
          >
            <BookmarkPlus className="h-3 w-3 shrink-0" />
            現在のスタイルを保存
          </button>
        </div>

        <div className="flex items-center gap-1">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              disabled={disabled}
              data-testid="telop-style-search-input"
              aria-label="自作スタイルを検索"
              onChange={(e) => setSearchQuery(e.currentTarget.value)}
              placeholder="名前・メモ検索"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] py-1 pr-2 pl-6 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="telop-style-fav-filter-btn"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((v) => !v)}
            className={`flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${
              favoritesOnly
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Star className="h-2.5 w-2.5 shrink-0" />
            のみ
          </button>
        </div>

        {filteredStyles.length > 0 ? (
          <div className="space-y-1" data-testid="telop-style-list">
            {filteredStyles.map((style) => {
              const isFav = favoriteSet.has(style.id);
              const isMatched = areTelopConfigsEqual(style.config, config);
              return (
                <div
                  key={style.id}
                  data-testid="telop-style-card"
                  aria-current={isMatched ? "true" : undefined}
                  className={`space-y-1 rounded-[2px] border px-2 py-1.5 ${
                    isMatched
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                      {isFav ? "★ " : ""}
                      {style.name}
                    </div>
                    {style.note && (
                      <div className="truncate text-[10px] text-[var(--text-secondary)]">
                        {style.note}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => handleApplyStyle(style)}
                      className={`rounded-[2px] border border-[var(--status-ok)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-ok)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${style.name}のお気に入り切り替え`}
                      aria-pressed={isFav}
                      onClick={() => handleToggleFavorite(style.id)}
                      className={`flex items-center justify-center rounded-[2px] border px-1 py-0.5 text-[10px] ${
                        isFav
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      } ${DISABLED_BTN_CLASS}`}
                    >
                      <Star className="h-2.5 w-2.5 shrink-0" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${style.name}を削除`}
                      onClick={() => handleDeleteStyle(style)}
                      className={`flex items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 py-0.5 text-[10px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5 shrink-0" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[10px] text-[var(--text-muted)]">
            {presetStore.styles.length === 0
              ? "よく使う見出しデザインを保存して連作で再利用できます。"
              : "条件に一致する自作スタイルがありません。"}
          </div>
        )}
      </div>
    </section>
  );
}
