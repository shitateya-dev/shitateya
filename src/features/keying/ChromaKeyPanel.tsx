import {
  ClipboardCopy,
  ClipboardPaste,
  Contrast,
  Download,
  Eye,
  FlipHorizontal2,
  FolderCog,
  Layers,
  Pipette,
  Power,
  Redo2,
  RotateCcw,
  Save,
  ScanEye,
  Search,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  CHROMA_KEY_PRESET_NAME_MAX,
  CHROMA_KEY_PRESET_NOTE_MAX,
  type ChromaKeyPresetConflictPolicy,
  type CustomKeyerPreset,
  chromaKeyPresetActions,
  filterAndSortCustomPresets,
  useChromaKeyPresetStore,
} from "./chromaKeyPresetStore";
import {
  applyKeyerParamsPreservingView,
  applyKeyerPreset,
  applyKeyerToImageData,
  areKeyerConfigsEqual,
  buildSampleStudioPlate,
  createDefaultKeyerConfig,
  diffKeyerConfigFields,
  KEY_COLOR_SWATCHES,
  KEYER_PRESETS,
  type KeyerBackgroundFill,
  type KeyerConfig,
  type KeyerMode,
  type KeyerParams,
  type KeyerPresetId,
  type KeyerViewMode,
  type LumaKeyMode,
  normalizeHexColor,
  normalizeKeyerConfig,
  pickKeyerParams,
  type RgbaImageData,
  rgbToHex,
} from "./keyerMath";

export type PreviewBackdropId = "checkerboard" | "studio_plate" | "navy" | "amber";

const MAX_KEYER_UNDO_STEPS = 50;
const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

export interface ChromaKeyPanelProps {
  /** Controlled keyer configuration */
  value?: KeyerConfig;
  /** Initial configuration for uncontrolled usage */
  defaultValue?: Partial<KeyerConfig>;
  /** Optional clip identifier to isolate Undo/Redo history across clips */
  clipScopeKey?: string;
  /** Initial expanded state for the JSON share/exchange drawer */
  defaultExchangeOpen?: boolean;
  /** Fires on every slider/toggle adjustment */
  onChange?: (next: KeyerConfig) => void;
  /** Fires when a control gesture commits (pointer up / preset click) */
  onCommit?: (next: KeyerConfig) => void;
  /** Optional live source frame for interactive preview */
  sourceImage?: RgbaImageData | null;
  /** Optional live background frame for composite preview */
  backgroundImage?: RgbaImageData | null;
  disabled?: boolean;
  className?: string;
}

const VIEW_MODE_OPTIONS: readonly {
  readonly id: KeyerViewMode;
  readonly label: string;
  readonly description: string;
}[] = [
  { id: "composite", label: "合成", description: "背景と合成した最終結果" },
  { id: "matte", label: "マット", description: "アルファマット白黒表示" },
  { id: "status", label: "診断", description: "黒=完全透過 / 灰=半透明境界 / 白=完全不透明" },
];

const LUMA_MODE_OPTIONS: readonly {
  readonly id: LumaKeyMode;
  readonly label: string;
}[] = [
  { id: "black", label: "黒背景抜き" },
  { id: "white", label: "白背景抜き" },
  { id: "band", label: "帯域指定" },
];

const BACKDROP_OPTIONS: readonly {
  readonly id: PreviewBackdropId;
  readonly label: string;
  readonly swatch: string;
}[] = [
  { id: "checkerboard", label: "透過格子", swatch: "checker" },
  { id: "studio_plate", label: "夕景合成", swatch: "#475987" },
  { id: "navy", label: "濃紺", swatch: "#13213c" },
  { id: "amber", label: "暖色", swatch: "#cc6b3d" },
];

function formatPercent(ratio: number): string {
  return `${(Math.max(0, Math.min(1, ratio)) * 100).toFixed(1)}%`;
}

function detectActivePreset(config: KeyerConfig): KeyerPresetId | null {
  if (config.mode === "chroma") {
    if (config.keyColorHex === "#00b140") return "green_screen";
    if (config.keyColorHex === "#0047bb") return "blue_screen";
    return null;
  }
  if (config.lumaMode === "black") return "black_luma";
  if (config.lumaMode === "white") return "white_luma";
  return null;
}

function formatKeyerStatusSummary(config: KeyerConfig): string {
  if (!config.enabled) {
    return "バイパス中（透過オフ・元の映像を表示）";
  }
  if (config.mode === "chroma") {
    const spillPct = Math.round(config.spillSuppression * 100);
    return `クロマキー有効 · キー色 ${config.keyColorHex.toUpperCase()} · スピル抑制 ${spillPct}%`;
  }
  const lumaLabel =
    LUMA_MODE_OPTIONS.find((opt) => opt.id === config.lumaMode)?.label ?? "黒背景抜き";
  return `ルマキー有効 · ${lumaLabel}`;
}

export function ChromaKeyPanel({
  value,
  defaultValue,
  clipScopeKey,
  defaultExchangeOpen = false,
  onChange,
  onCommit,
  sourceImage,
  backgroundImage,
  disabled = false,
  className = "",
}: ChromaKeyPanelProps) {
  const [internalConfig, setInternalConfig] = useState<KeyerConfig>(() =>
    normalizeKeyerConfig(defaultValue),
  );
  const [backdropId, setBackdropId] = useState<PreviewBackdropId>("studio_plate");
  const [splitPercent, setSplitPercent] = useState<number>(50);
  const [eyedropperActive, setEyedropperActive] = useState<boolean>(false);
  const [hexDraft, setHexDraft] = useState<string | null>(null);

  // Dedicated per-clip Undo / Redo history & A/B snapshot slots
  const [undoPast, setUndoPast] = useState<readonly KeyerParams[]>([]);
  const [undoFuture, setUndoFuture] = useState<readonly KeyerParams[]>([]);
  const [slotA, setSlotA] = useState<KeyerParams | null>(null);
  const [slotB, setSlotB] = useState<KeyerParams | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  // Custom preset manager state
  const presetStore = useChromaKeyPresetStore();
  const [presetNameDraft, setPresetNameDraft] = useState<string>("");
  const [presetNoteDraft, setPresetNoteDraft] = useState<string>("");
  const [presetFavDraft, setPresetFavDraft] = useState<boolean>(false);
  const [presetSearchQuery, setPresetSearchQuery] = useState<string>("");
  const [favoritesOnly, setFavoritesOnly] = useState<boolean>(false);
  const [presetFeedback, setPresetFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  // JSON pack share / exchange drawer state
  const [exchangeOpen, setExchangeOpen] = useState<boolean>(defaultExchangeOpen);
  const [exportJsonText, setExportJsonText] = useState<string>("");
  const [importJsonText, setImportJsonText] = useState<string>("");
  const [importPolicy, setImportPolicy] = useState<ChromaKeyPresetConflictPolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gestureBaseRef = useRef<KeyerConfig | null>(null);
  const lastEmittedRef = useRef<KeyerConfig | null>(null);
  const prevClipScopeRef = useRef<string | undefined>(clipScopeKey);

  const config = value ? normalizeKeyerConfig(value) : internalConfig;
  const activePreset = detectActivePreset(config);

  // Reset per-clip Undo/Redo history and A/B snapshots when switching clips externally
  useEffect(() => {
    const scopeChanged = prevClipScopeRef.current !== clipScopeKey;
    prevClipScopeRef.current = clipScopeKey;

    if (scopeChanged) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      gestureBaseRef.current = null;
      lastEmittedRef.current = value ? normalizeKeyerConfig(value) : null;
      return;
    }

    if (!value) return;
    const incoming = normalizeKeyerConfig(value);
    if (
      lastEmittedRef.current !== null &&
      !areKeyerConfigsEqual(incoming, lastEmittedRef.current, { includeViewMode: true })
    ) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      gestureBaseRef.current = null;
    }
    lastEmittedRef.current = incoming;
  }, [value, clipScopeKey]);

  const emitConfig = (next: KeyerConfig, commit: boolean) => {
    const normalized = normalizeKeyerConfig(next);
    lastEmittedRef.current = normalized;
    if (!value) {
      setInternalConfig(normalized);
    }
    onChange?.(normalized);
    if (commit) {
      onCommit?.(normalized);
    }
  };

  const pushUndoSnapshot = (baseConfig: KeyerConfig, nextConfig: KeyerConfig) => {
    if (areKeyerConfigsEqual(baseConfig, nextConfig, { includeViewMode: false })) {
      return;
    }
    const snapshot = pickKeyerParams(baseConfig);
    setUndoPast((prev) => {
      const appended = [...prev, snapshot];
      return appended.length > MAX_KEYER_UNDO_STEPS
        ? appended.slice(appended.length - MAX_KEYER_UNDO_STEPS)
        : appended;
    });
    setUndoFuture([]);
  };

  const updateConfig = (patch: Partial<KeyerConfig>, commit = false) => {
    if (disabled) return;
    const next = normalizeKeyerConfig({ ...config, ...patch });
    if (!commit) {
      if (gestureBaseRef.current === null) {
        gestureBaseRef.current = config;
      }
      emitConfig(next, false);
      return;
    }
    const base = gestureBaseRef.current ?? config;
    gestureBaseRef.current = null;
    pushUndoSnapshot(base, next);
    emitConfig(next, true);
  };

  const applyWithUndo = (next: KeyerConfig, feedback?: string) => {
    if (disabled) return;
    const base = gestureBaseRef.current ?? config;
    gestureBaseRef.current = null;
    pushUndoSnapshot(base, next);
    setHexDraft(null);
    emitConfig(next, true);
    if (feedback) {
      setPresetFeedback({ kind: "ok", text: feedback });
    }
  };

  const handleSelectPreset = (presetId: KeyerPresetId) => {
    if (disabled) return;
    const next = applyKeyerPreset(config, presetId);
    applyWithUndo(next);
  };

  const handleReset = () => {
    if (disabled) return;
    const next = applyKeyerParamsPreservingView(config, createDefaultKeyerConfig());
    applyWithUndo(next, "キー設定を初期値へ戻しました。");
  };

  const handleUndo = () => {
    if (disabled || undoPast.length === 0) return;
    const targetParams = undoPast[undoPast.length - 1];
    const currentParams = pickKeyerParams(config);
    setUndoPast((prev) => prev.slice(0, -1));
    setUndoFuture((prev) => [...prev, currentParams].slice(-MAX_KEYER_UNDO_STEPS));
    gestureBaseRef.current = null;
    setHexDraft(null);
    const restored = applyKeyerParamsPreservingView(config, targetParams);
    emitConfig(restored, true);
    setPresetFeedback({ kind: "ok", text: "直前の操作を取り消しました。" });
  };

  const handleRedo = () => {
    if (disabled || undoFuture.length === 0) return;
    const targetParams = undoFuture[undoFuture.length - 1];
    const currentParams = pickKeyerParams(config);
    setUndoFuture((prev) => prev.slice(0, -1));
    setUndoPast((prev) => [...prev, currentParams].slice(-MAX_KEYER_UNDO_STEPS));
    gestureBaseRef.current = null;
    setHexDraft(null);
    const restored = applyKeyerParamsPreservingView(config, targetParams);
    emitConfig(restored, true);
    setPresetFeedback({ kind: "ok", text: "取り消した操作をやり直しました。" });
  };

  const handleCopyConfig = () => {
    if (disabled) return;
    chromaKeyPresetActions.copyConfig(config);
    setPresetFeedback({ kind: "ok", text: "現在の切り抜き設定をコピーしました。" });
  };

  const handlePasteConfig = () => {
    if (disabled) return;
    const pasted = chromaKeyPresetActions.pasteOntoConfig(config);
    if (!pasted) {
      setPresetFeedback({ kind: "error", text: "コピー済みの設定がありません。" });
      return;
    }
    applyWithUndo(pasted, "コピー済みの設定を一括貼り付けしました。");
  };

  const handleSaveSlotA = () => {
    if (disabled) return;
    setSlotA(pickKeyerParams(config));
    setActiveSlot("A");
    setPresetFeedback({ kind: "ok", text: "現在の設定を案Aに控えました。" });
  };

  const handleSaveSlotB = () => {
    if (disabled) return;
    setSlotB(pickKeyerParams(config));
    setActiveSlot("B");
    setPresetFeedback({ kind: "ok", text: "現在の設定を案Bに控えました。" });
  };

  const handleToggleAB = () => {
    if (disabled || !slotA) return;
    const currentParams = pickKeyerParams(config);
    if (!slotB) {
      // Save current adjustments into B when toggling for the first time
      setSlotB(currentParams);
      setActiveSlot("A");
      const next = applyKeyerParamsPreservingView(config, slotA);
      applyWithUndo(next, "案Aへ切り替えました（調整後を案Bに控え済み）。");
      return;
    }
    if (activeSlot === "A") {
      setActiveSlot("B");
      const next = applyKeyerParamsPreservingView(config, slotB);
      applyWithUndo(next, "案Bへ切り替えました。");
    } else {
      setActiveSlot("A");
      const next = applyKeyerParamsPreservingView(config, slotA);
      applyWithUndo(next, "案Aへ切り替えました。");
    }
  };

  const handleSaveCustomPreset = () => {
    if (disabled) return;
    const result = chromaKeyPresetActions.savePreset({
      name: presetNameDraft,
      note: presetNoteDraft,
      config,
      favorite: presetFavDraft,
    });
    if (!result.ok || !result.preset) {
      setPresetFeedback({ kind: "error", text: result.error ?? "設定を保存できませんでした。" });
      return;
    }
    setPresetNameDraft("");
    setPresetNoteDraft("");
    setPresetFavDraft(false);
    setPresetFeedback({ kind: "ok", text: `「${result.preset.name}」を保存しました。` });
  };

  const handleApplyCustomPreset = (preset: CustomKeyerPreset) => {
    if (disabled) return;
    const next = applyKeyerParamsPreservingView(config, preset.params);
    applyWithUndo(next, `「${preset.name}」を適用しました。`);
  };

  const handleExportPresetsJson = () => {
    if (disabled) return;
    const res = chromaKeyPresetActions.exportToJson();
    if (!res.ok) {
      setExportJsonText("");
      setExchangeFeedback({ kind: "error", text: res.error ?? "書き出しできませんでした。" });
      return;
    }
    setExportJsonText(res.json);
    setExchangeFeedback({
      kind: "ok",
      text: `自作設定 ${res.count}件の共有データを書き出しました。`,
    });
  };

  const handleCopyExportJson = async () => {
    if (disabled || !exportJsonText) return;
    try {
      await navigator.clipboard?.writeText(exportJsonText);
      setExchangeFeedback({ kind: "ok", text: "共有データをクリップボードへコピーしました。" });
    } catch {
      setExchangeFeedback({
        kind: "error",
        text: "クリップボードへコピーできませんでした。下の欄から選択してコピーしてください。",
      });
    }
  };

  const handleImportPresetsJson = () => {
    if (disabled) return;
    const res = chromaKeyPresetActions.importFromJson(importJsonText, importPolicy);
    if (!res.ok) {
      setExchangeFeedback({ kind: "error", text: res.error ?? res.summary });
      return;
    }
    setExchangeFeedback({ kind: "ok", text: res.summary });
  };

  const filteredCustomPresets = useMemo(
    () =>
      filterAndSortCustomPresets(
        presetStore.presets,
        presetStore.favoriteIds,
        presetSearchQuery,
        favoritesOnly,
      ),
    [presetStore.presets, presetStore.favoriteIds, presetSearchQuery, favoritesOnly],
  );

  const favoriteIdSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);

  const abDiffCount = useMemo(() => {
    if (!slotA) return null;
    const rightConfig = normalizeKeyerConfig(slotB ?? config);
    return diffKeyerConfigFields(normalizeKeyerConfig(slotA), rightConfig).length;
  }, [slotA, slotB, config]);

  const hasClipboard = presetStore.clipboard !== null;

  const samplePlate = useMemo(() => buildSampleStudioPlate(config, 160, 96), [config]);

  const activeSource = sourceImage ?? samplePlate.foreground;

  const activeBackground = useMemo<KeyerBackgroundFill>(() => {
    if (backdropId === "checkerboard") {
      return { kind: "checkerboard", cellSize: 8 };
    }
    if (backdropId === "navy") {
      return { kind: "solid", rgba: [19, 33, 60, 255] };
    }
    if (backdropId === "amber") {
      return { kind: "solid", rgba: [204, 107, 61, 255] };
    }
    return { kind: "image", image: backgroundImage ?? samplePlate.background };
  }, [backdropId, backgroundImage, samplePlate.background]);

  const previewResult = useMemo(
    () => applyKeyerToImageData(activeSource, config, activeBackground),
    [activeSource, config, activeBackground],
  );

  const statusSummary = useMemo(() => formatKeyerStatusSummary(config), [config]);

  // Paint interactive Before / After split preview onto the HTML5 canvas in browser sessions
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { width, height } = activeSource;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const splitX = Math.round((splitPercent / 100) * width);
    const out = ctx.createImageData(width, height);
    const dst = out.data;
    const srcBefore = activeSource.data;
    const srcAfter = previewResult.display.data;

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        const src = x < splitX ? srcBefore : srcAfter;
        dst[idx] = src[idx];
        dst[idx + 1] = src[idx + 1];
        dst[idx + 2] = src[idx + 2];
        dst[idx + 3] = src[idx + 3];
      }
    }

    ctx.putImageData(out, 0, 0);
  }, [activeSource, previewResult.display, splitPercent]);

  const handleCanvasClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!eyedropperActive || disabled || config.mode !== "chroma") return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const px = Math.min(
      activeSource.width - 1,
      Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * activeSource.width)),
    );
    const py = Math.min(
      activeSource.height - 1,
      Math.max(0, Math.floor(((event.clientY - rect.top) / rect.height) * activeSource.height)),
    );
    const idx = (py * activeSource.width + px) * 4;
    const sampledHex = rgbToHex(
      activeSource.data[idx] / 255,
      activeSource.data[idx + 1] / 255,
      activeSource.data[idx + 2] / 255,
    );
    setEyedropperActive(false);
    setHexDraft(null);
    updateConfig({ keyColorHex: sampledHex }, true);
  };

  const commitHexDraft = () => {
    if (hexDraft === null) return;
    const normalized = normalizeHexColor(hexDraft, config.keyColorHex);
    setHexDraft(null);
    updateConfig({ keyColorHex: normalized }, true);
  };

  const handleModeChange = (mode: KeyerMode) => {
    updateConfig({ mode }, true);
  };

  return (
    <section
      data-testid="chroma-key-panel"
      aria-label="クロマキー・ルマキー設定パネル"
      className={`flex flex-col gap-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[var(--text-primary)] ${className}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles
            className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
            strokeWidth={1.75}
          />
          <h3 className="m-0 whitespace-nowrap text-[11px] font-semibold tracking-wide text-[var(--text-primary)]">
            クロマキー / ルマキー
          </h3>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-enable-toggle"
            aria-pressed={config.enabled}
            onClick={() => updateConfig({ enabled: !config.enabled }, true)}
            title={config.enabled ? "キーイング有効（クリックでバイパス）" : "バイパス中"}
            className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.enabled
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            <Power className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
            {config.enabled ? "ON" : "OFF"}
          </button>

          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-reset-button"
            onClick={handleReset}
            title="キー設定を初期値へ戻す"
            aria-label="キー設定をリセット"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Mode Switcher */}
      <div
        role="tablist"
        aria-label="背景透過の方式"
        className="grid grid-cols-2 gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={config.mode === "chroma"}
          data-keyer-mode="chroma"
          title="クロマキー（色抜き）"
          disabled={disabled}
          onClick={() => handleModeChange("chroma")}
          className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.mode === "chroma"
              ? "border-transparent bg-[var(--bg-active)] text-[var(--text-primary)] shadow-[inset_0_-1px_0_var(--accent-focus)]"
              : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Pipette className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          クロマキー
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={config.mode === "luma"}
          data-keyer-mode="luma"
          title="ルマキー（輝度抜き）"
          disabled={disabled}
          onClick={() => handleModeChange("luma")}
          className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[11px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
            config.mode === "luma"
              ? "border-transparent bg-[var(--bg-active)] text-[var(--text-primary)] shadow-[inset_0_-1px_0_var(--accent-focus)]"
              : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Contrast className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          ルマキー
        </button>
      </div>

      {/* Quick Actions: Copy/Paste, Undo/Redo, A/B Snapshot Compare */}
      <div
        data-testid="keyer-quick-actions"
        className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-copy-button"
            onClick={handleCopyConfig}
            title="現在の背景透過設定をコピー（別クリップへ貼り付け可能）"
            className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <ClipboardCopy className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            コピー
          </button>
          <button
            type="button"
            disabled={disabled || !hasClipboard}
            data-testid="keyer-paste-button"
            onClick={handlePasteConfig}
            title={
              hasClipboard
                ? "コピー済みの切り抜き設定を一括貼り付け"
                : "先にコピーを実行してください"
            }
            className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              hasClipboard
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <ClipboardPaste className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            貼付
          </button>
          <button
            type="button"
            disabled={disabled || undoPast.length === 0}
            data-testid="keyer-undo-button"
            onClick={handleUndo}
            title="直前の背景透過調整を取り消す"
            aria-label="元に戻す"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <Undo2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            戻す
          </button>
          <button
            type="button"
            disabled={disabled || undoFuture.length === 0}
            data-testid="keyer-redo-button"
            onClick={handleRedo}
            title="取り消した背景透過調整をやり直す"
            aria-label="やり直す"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <Redo2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            やり直す
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-1.5">
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-save-a-button"
            aria-pressed={activeSlot === "A"}
            onClick={handleSaveSlotA}
            title="現在の設定を比較基準（案A）に控える"
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              activeSlot === "A"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            案A保存{slotA ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-save-b-button"
            aria-pressed={activeSlot === "B"}
            onClick={handleSaveSlotB}
            title="現在の設定を比較案（案B）に控える"
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              activeSlot === "B"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            案B保存{slotB ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="keyer-ab-toggle"
            aria-pressed={activeSlot === "B"}
            onClick={handleToggleAB}
            title={
              slotA
                ? "控えた案Aと案Bをワンクリックで切り替え比較"
                : "先に「案A保存」を実行してください"
            }
            className={`flex flex-1 items-center justify-center whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              slotA
                ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {slotA
              ? activeSlot === "A"
                ? "比較切替（案A）"
                : activeSlot === "B"
                  ? "比較切替（案B）"
                  : "A/B切替"
              : "A/B（未保存）"}
          </button>
          {abDiffCount !== null && (
            <span
              data-testid="keyer-ab-diff-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {abDiffCount === 0 ? "同一" : `差分 ${abDiffCount}項目`}
            </span>
          )}
        </div>
      </div>

      {/* One-Click Presets */}
      <div className="flex flex-col gap-1">
        <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
          定番プリセット
        </span>
        <div className="grid grid-cols-2 gap-1">
          {KEYER_PRESETS.map((preset) => {
            const isActive = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-keyer-preset={preset.id}
                title={preset.description}
                onClick={() => handleSelectPreset(preset.id)}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  isActive
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-[2px] border border-white/20"
                  style={{ backgroundColor: preset.swatchHex }}
                />
                <span>{preset.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Before / After Composite Preview */}
      <div
        data-testid="keyer-preview-stage"
        className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex items-center gap-1 whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
            <ScanEye className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            <span>透過プレビュー</span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0.5">
            {VIEW_MODE_OPTIONS.map((opt) => {
              const selected = config.viewMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  data-keyer-view={opt.id}
                  aria-pressed={selected}
                  title={opt.description}
                  onClick={() => updateConfig({ viewMode: opt.id }, true)}
                  className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    selected
                      ? "border-transparent bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Preview Stage Frame */}
        <div className="checkerboard-bg relative aspect-[5/3] w-full overflow-hidden rounded-[2px] border border-[var(--border-default)]">
          <canvas
            ref={canvasRef}
            width={activeSource.width}
            height={activeSource.height}
            data-testid="keyer-preview-canvas"
            onClick={handleCanvasClick}
            className={`h-full w-full object-cover ${
              eyedropperActive ? "cursor-crosshair" : "cursor-default"
            }`}
          />

          {/* Before / After Wipe Divider */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-[1px] bg-white/80 shadow-[0_0_4px_rgba(0,0,0,0.9)]"
            style={{ left: `${splitPercent}%` }}
          />
          <span
            data-testid="keyer-preview-before-badge"
            className="pointer-events-none absolute top-1 left-1 whitespace-nowrap rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[10px] font-medium text-[var(--canvas-hud-fg)]"
          >
            適用前
          </span>
          <span
            data-testid="keyer-preview-after-badge"
            className="pointer-events-none absolute top-1 right-1 whitespace-nowrap rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[10px] font-medium text-[var(--canvas-hud-fg)]"
          >
            適用後（{VIEW_MODE_OPTIONS.find((v) => v.id === config.viewMode)?.label}）
          </span>
        </div>

        {/* Before / After Wipe Slider & Backdrop Selector */}
        <div className="flex items-center justify-between gap-2">
          <label className="flex flex-1 items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
            <span className="shrink-0">比較</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={splitPercent}
              disabled={disabled}
              aria-label="ビフォー・アフター比較位置"
              onChange={(e) => setSplitPercent(Number(e.target.value))}
              className="st-range h-3 w-full"
            />
            <span className="w-7 text-right tabular-nums text-[var(--text-primary)]">
              {splitPercent}%
            </span>
          </label>

          {config.viewMode === "composite" && (
            <fieldset
              className="m-0 flex items-center gap-1 border-0 p-0"
              aria-label="合成背景プリセット"
            >
              {BACKDROP_OPTIONS.map((bg) => (
                <button
                  key={bg.id}
                  type="button"
                  disabled={disabled}
                  data-keyer-backdrop={bg.id}
                  title={`背景: ${bg.label}`}
                  aria-label={`背景 ${bg.label}`}
                  onClick={() => setBackdropId(bg.id)}
                  className={`h-3.5 w-3.5 rounded-[2px] border disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100 ${
                    backdropId === bg.id
                      ? "border-[var(--accent-focus)] ring-1 ring-[var(--accent-focus)]"
                      : "border-[var(--border-default)]"
                  } ${bg.swatch === "checker" ? "checkerboard-bg" : ""}`}
                  style={bg.swatch === "checker" ? undefined : { backgroundColor: bg.swatch }}
                />
              ))}
            </fieldset>
          )}
        </div>
      </div>

      {/* Mode-Specific Controls */}
      {config.mode === "chroma" ? (
        <div
          data-testid="keyer-chroma-controls"
          className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
        >
          {/* Key Color Picker & Swatches */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap text-[11px] text-[var(--text-secondary)]">
                キー色
              </span>
              <div className="flex items-center gap-1">
                <input
                  type="color"
                  disabled={disabled}
                  value={config.keyColorHex}
                  data-testid="keyer-color-picker"
                  aria-label="キー色ピッカー"
                  onChange={(e) => {
                    setHexDraft(null);
                    updateConfig({ keyColorHex: e.target.value }, true);
                  }}
                  className="h-5 w-6 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
                />
                <input
                  type="text"
                  disabled={disabled}
                  value={hexDraft ?? config.keyColorHex}
                  data-testid="keyer-color-hex-input"
                  aria-label="キー色 HEX 入力"
                  onChange={(e) => setHexDraft(e.target.value)}
                  onBlur={commitHexDraft}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitHexDraft();
                    if (e.key === "Escape") setHexDraft(null);
                  }}
                  className="font-timecode w-[68px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] uppercase text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="keyer-eyedropper-toggle"
                  aria-pressed={eyedropperActive}
                  title="プレビューからキー色をスポイト採取"
                  onClick={() => setEyedropperActive((prev) => !prev)}
                  className={`flex h-5 w-5 items-center justify-center rounded-[2px] border transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    eyedropperActive
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Pipette className="h-3 w-3" strokeWidth={1.75} />
                </button>
              </div>
            </div>

            <fieldset
              className="m-0 flex items-center gap-1 border-0 p-0"
              aria-label="キー色スウォッチ"
            >
              {KEY_COLOR_SWATCHES.map((swatch) => {
                const selected = config.keyColorHex === swatch.hex;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    disabled={disabled}
                    data-keyer-swatch={swatch.hex}
                    title={`${swatch.label} (${swatch.hex})`}
                    aria-label={swatch.label}
                    onClick={() => {
                      setHexDraft(null);
                      updateConfig({ keyColorHex: swatch.hex }, true);
                    }}
                    className={`h-4 flex-1 rounded-[2px] border transition-transform disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100 ${
                      selected
                        ? "border-white ring-1 ring-[var(--accent-focus)]"
                        : "border-black/40 hover:scale-[1.04]"
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  />
                );
              })}
            </fieldset>
          </div>

          <PrecisionSlider
            label="色の許容幅"
            value={config.similarity}
            min={0}
            max={0.8}
            step={0.01}
            defaultValue={0.28}
            precision={2}
            disabled={disabled}
            onChange={(next) => updateConfig({ similarity: next })}
            onCommit={(next) => updateConfig({ similarity: next }, true)}
          />

          <PrecisionSlider
            label="エッジフェザー"
            value={config.smoothness}
            min={0}
            max={0.5}
            step={0.01}
            defaultValue={0.07}
            precision={2}
            disabled={disabled}
            onChange={(next) => updateConfig({ smoothness: next })}
            onCommit={(next) => updateConfig({ smoothness: next }, true)}
          />

          <PrecisionSlider
            label="スピル抑制"
            value={Math.round(config.spillSuppression * 100)}
            min={0}
            max={100}
            step={1}
            defaultValue={65}
            unit="%"
            precision={0}
            disabled={disabled}
            onChange={(next) => updateConfig({ spillSuppression: next / 100 })}
            onCommit={(next) => updateConfig({ spillSuppression: next / 100 }, true)}
          />
        </div>
      ) : (
        <div
          data-testid="keyer-luma-controls"
          className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
        >
          <div className="grid grid-cols-3 gap-1">
            {LUMA_MODE_OPTIONS.map((opt) => {
              const selected = config.lumaMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  data-luma-mode={opt.id}
                  aria-pressed={selected}
                  onClick={() => updateConfig({ lumaMode: opt.id }, true)}
                  className={`whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    selected
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {(config.lumaMode === "black" || config.lumaMode === "band") && (
            <PrecisionSlider
              label="暗部しきい値"
              value={config.lumaLowThreshold}
              min={0}
              max={1}
              step={0.01}
              defaultValue={0.12}
              precision={2}
              disabled={disabled}
              onChange={(next) => updateConfig({ lumaLowThreshold: next })}
              onCommit={(next) => updateConfig({ lumaLowThreshold: next }, true)}
            />
          )}

          {(config.lumaMode === "white" || config.lumaMode === "band") && (
            <PrecisionSlider
              label="明部しきい値"
              value={config.lumaHighThreshold}
              min={0}
              max={1}
              step={0.01}
              defaultValue={0.88}
              precision={2}
              disabled={disabled}
              onChange={(next) => updateConfig({ lumaHighThreshold: next })}
              onCommit={(next) => updateConfig({ lumaHighThreshold: next }, true)}
            />
          )}

          <PrecisionSlider
            label="エッジフェザー"
            value={config.lumaSoftness}
            min={0}
            max={0.5}
            step={0.01}
            defaultValue={0.08}
            precision={2}
            disabled={disabled}
            onChange={(next) => updateConfig({ lumaSoftness: next })}
            onCommit={(next) => updateConfig({ lumaSoftness: next }, true)}
          />
        </div>
      )}

      {/* Shared Matte Refinement Controls */}
      <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
          <Layers className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          <span>マット補正</span>
        </div>

        <PrecisionSlider
          label="マット収縮・拡張"
          value={config.matteChoke}
          min={-1}
          max={1}
          step={0.05}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(next) => updateConfig({ matteChoke: next })}
          onCommit={(next) => updateConfig({ matteChoke: next }, true)}
        />

        <PrecisionSlider
          label="境界ぼかし"
          value={config.edgeFeather ?? 0}
          min={0}
          max={1}
          step={0.05}
          defaultValue={0}
          precision={2}
          disabled={disabled}
          onChange={(next) => updateConfig({ edgeFeather: next })}
          onCommit={(next) => updateConfig({ edgeFeather: next }, true)}
        />

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-1.5">
          <span className="flex items-center gap-1 whitespace-nowrap text-[11px] text-[var(--text-secondary)]">
            <FlipHorizontal2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            マット反転
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-invert-toggle"
            aria-pressed={config.invertMatte}
            onClick={() => updateConfig({ invertMatte: !config.invertMatte }, true)}
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.invertMatte
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {config.invertMatte ? "反転中" : "通常"}
          </button>
        </div>
      </div>

      {/* Matte Telemetry & User-Facing Status Summary */}
      <div
        data-testid="keyer-matte-stats"
        className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[10px]"
      >
        <div className="flex items-center justify-between gap-2 text-[var(--text-secondary)]">
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap font-medium">
            <Eye className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            マット診断
          </span>
          <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">
            {!config.enabled ? "バイパス中" : config.mode === "chroma" ? "クロマキー" : "ルマキー"}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-center tabular-nums">
          <div className="flex flex-col">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">透過</span>
            <span className="text-[10px] font-medium text-[var(--text-primary)]">
              {formatPercent(previewResult.stats.transparentRatio)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">境界</span>
            <span className="text-[10px] font-medium text-[var(--text-primary)]">
              {formatPercent(previewResult.stats.partialRatio)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">不透明</span>
            <span className="text-[10px] font-medium text-[var(--text-primary)]">
              {formatPercent(previewResult.stats.opaqueRatio)}
            </span>
          </div>
        </div>

        <div className="flex h-1.5 w-full overflow-hidden rounded-[1px] bg-[var(--bg-surface)]">
          <span
            className="bg-[var(--meter-well-bg)]"
            style={{ width: `${previewResult.stats.transparentRatio * 100}%` }}
          />
          <span
            className="bg-[var(--status-warn)]"
            style={{ width: `${previewResult.stats.partialRatio * 100}%` }}
          />
          <span
            className="bg-[var(--canvas-hud-fg)]"
            style={{ width: `${previewResult.stats.opaqueRatio * 100}%` }}
          />
        </div>

        <p
          data-testid="keyer-status-summary"
          className="m-0 border-t border-[var(--border-subtle)] pt-1 text-[10px] leading-snug text-[var(--text-secondary)]"
        >
          {statusSummary}
        </p>
      </div>

      {/* Custom Shooting-Environment Presets */}
      <div
        data-testid="keyer-custom-presets-section"
        className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
            <FolderCog className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            自作設定（{presetStore.presets.length}）
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-exchange-toggle"
            aria-expanded={exchangeOpen}
            onClick={() => setExchangeOpen((prev) => !prev)}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              exchangeOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            共有・入出力
          </button>
        </div>

        {/* Save Current Config as Custom Preset */}
        <div className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <input
              type="text"
              disabled={disabled}
              maxLength={CHROMA_KEY_PRESET_NAME_MAX}
              value={presetNameDraft}
              data-testid="keyer-preset-name-input"
              placeholder="設定名（例: スタジオ緑・髪優先）"
              aria-label="自作設定の名前"
              onChange={(e) => setPresetNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  handleSaveCustomPreset();
                }
              }}
              className={`min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="keyer-preset-draft-fav-toggle"
              aria-pressed={presetFavDraft}
              title="保存時にお気に入り固定"
              aria-label="保存時にお気に入り固定"
              onClick={() => setPresetFavDraft((prev) => !prev)}
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${DISABLED_CONTROL_CLS} ${
                presetFavDraft
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Star className="h-3 w-3" strokeWidth={1.75} />
            </button>
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <input
              type="text"
              disabled={disabled}
              maxLength={CHROMA_KEY_PRESET_NOTE_MAX}
              value={presetNoteDraft}
              data-testid="keyer-preset-note-input"
              placeholder="撮影メモ（照明条件・注意点など）"
              aria-label="撮影メモ"
              onChange={(e) => setPresetNoteDraft(e.target.value)}
              className={`min-w-0 flex-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="keyer-preset-save-button"
              onClick={handleSaveCustomPreset}
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-medium text-[var(--accent-on-solid)] transition-opacity ${DISABLED_CONTROL_CLS}`}
            >
              <Save className="h-3 w-3 shrink-0" strokeWidth={1.75} />
              保存
            </button>
          </div>
        </div>

        {presetFeedback && (
          <p
            data-testid="keyer-preset-feedback"
            role={presetFeedback.kind === "error" ? "alert" : "status"}
            className={`m-0 rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
              presetFeedback.kind === "error"
                ? "border-[var(--status-danger)] bg-[var(--status-danger)] text-[var(--status-danger-on-solid)] font-medium"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
            }`}
          >
            {presetFeedback.text}
          </p>
        )}

        {/* Search & Favorites Filter */}
        <div className="flex min-w-0 items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
              strokeWidth={1.75}
            />
            <input
              type="search"
              disabled={disabled}
              value={presetSearchQuery}
              data-testid="keyer-preset-search-input"
              placeholder="設定名・メモ・色で検索"
              aria-label="自作設定を検索"
              onChange={(e) => setPresetSearchQuery(e.target.value)}
              className={`w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1 pr-1.5 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
            />
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-preset-fav-filter"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((prev) => !prev)}
            className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              favoritesOnly
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Star className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            お気に入り
          </button>
        </div>

        {/* Custom Preset List */}
        {filteredCustomPresets.length === 0 ? (
          <p
            data-testid="keyer-custom-presets-empty"
            className="m-0 rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
          >
            {presetStore.presets.length === 0
              ? "まだ自作設定がありません。現在の調整を名前付きで保存できます。"
              : "条件に一致する自作設定はありません。"}
          </p>
        ) : (
          <ul
            data-testid="keyer-custom-presets-list"
            className="m-0 flex max-h-48 list-none flex-col gap-1 overflow-y-auto p-0"
          >
            {filteredCustomPresets.map((preset) => {
              const isFav = favoriteIdSet.has(preset.id);
              const modeBadge = preset.params.mode === "chroma" ? "クロマ" : "ルマ";
              return (
                <li
                  key={preset.id}
                  data-testid="keyer-custom-preset-item"
                  className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="h-3 w-3 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                      style={{
                        backgroundColor:
                          preset.params.mode === "chroma"
                            ? preset.params.keyColorHex
                            : preset.params.lumaMode === "white"
                              ? "var(--text-primary)"
                              : "var(--bg-canvas)",
                      }}
                    />
                    <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                      {preset.name}
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-muted)]">
                      {modeBadge}
                    </span>
                  </div>
                  {preset.note && (
                    <p className="m-0 break-words text-[10px] leading-snug text-[var(--text-muted)]">
                      {preset.note}
                    </p>
                  )}
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="keyer-custom-preset-fav-button"
                      aria-pressed={isFav}
                      title={isFav ? "お気に入り固定を解除" : "お気に入り固定する"}
                      aria-label={`${preset.name}をお気に入り切替`}
                      onClick={() => chromaKeyPresetActions.toggleFavorite(preset.id)}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border transition-colors ${DISABLED_CONTROL_CLS} ${
                        isFav
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Star className="h-2.5 w-2.5" strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="keyer-custom-preset-apply-button"
                      onClick={() => handleApplyCustomPreset(preset)}
                      className={`whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="keyer-custom-preset-delete-button"
                      title={`${preset.name}を削除`}
                      aria-label={`${preset.name}を削除`}
                      onClick={() => {
                        chromaKeyPresetActions.deletePreset(preset.id);
                        setPresetFeedback({
                          kind: "ok",
                          text: `「${preset.name}」を削除しました。`,
                        });
                      }}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] transition-colors hover:border-[var(--status-danger)] hover:bg-[var(--status-danger)] hover:text-[var(--status-danger-on-solid)] ${DISABLED_CONTROL_CLS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" strokeWidth={1.75} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* JSON Pack Export / Import Drawer */}
        {exchangeOpen && (
          <div
            data-testid="keyer-exchange-drawer"
            className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                設定集の共有データ（JSON）
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="keyer-export-json-button"
                  onClick={handleExportPresetsJson}
                  className={`flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                >
                  <Download className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  書き出し
                </button>
                <button
                  type="button"
                  disabled={disabled || !exportJsonText}
                  data-testid="keyer-copy-json-button"
                  onClick={handleCopyExportJson}
                  className={`whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                >
                  複製
                </button>
              </div>
            </div>

            {exportJsonText && (
              <textarea
                readOnly
                rows={4}
                disabled={disabled}
                value={exportJsonText}
                data-testid="keyer-export-json-textarea"
                aria-label="書き出した設定データ"
                className={`font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none ${DISABLED_CONTROL_CLS}`}
              />
            )}

            <div className="flex flex-col gap-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label
                  htmlFor="keyer-import-policy-select"
                  className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
                >
                  重複時の扱い
                </label>
                <select
                  id="keyer-import-policy-select"
                  disabled={disabled}
                  value={importPolicy}
                  data-testid="keyer-import-policy-select"
                  onChange={(e) => setImportPolicy(e.target.value as ChromaKeyPresetConflictPolicy)}
                  className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名追加</option>
                </select>
              </div>
              <textarea
                rows={3}
                disabled={disabled}
                value={importJsonText}
                data-testid="keyer-import-json-textarea"
                placeholder="受け取った JSON 設定データを貼り付け"
                aria-label="取り込む設定データ"
                onChange={(e) => setImportJsonText(e.target.value)}
                className={`font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="keyer-import-json-button"
                onClick={handleImportPresetsJson}
                className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
              >
                <Upload className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                設定を取り込む
              </button>
            </div>

            {exchangeFeedback && (
              <p
                data-testid="keyer-exchange-feedback"
                role={exchangeFeedback.kind === "error" ? "alert" : "status"}
                className={`m-0 rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                  exchangeFeedback.kind === "error"
                    ? "border-[var(--status-danger)] bg-[var(--status-danger)] text-[var(--status-danger-on-solid)] font-medium"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {exchangeFeedback.text}
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
