import {
  ClipboardCopy,
  ClipboardPaste,
  Download,
  Eye,
  FlipHorizontal2,
  FolderCog,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  areHslQualifierConfigsEqual,
  buildHslQualifierPresetConfig,
  cloneHslQualifierConfig,
  computeHueSpectrumSegments,
  createDefaultHslQualifierConfig,
  diffHslQualifierFields,
  HSL_QUALIFIER_PRESETS,
  type HslQualifierConfig,
  type HslQualifierGrade,
  type HslQualifierPresetId,
  isHslQualifierDefault,
  MAX_HSL_GRADE_EXPOSURE,
  MAX_HSL_GRADE_HUE_SHIFT_DEG,
  MAX_HSL_HUE_SOFTNESS_DEG,
  MAX_HSL_HUE_WIDTH_DEG,
  MIN_HSL_GRADE_EXPOSURE,
  MIN_HSL_GRADE_HUE_SHIFT_DEG,
  MIN_HSL_HUE_SOFTNESS_DEG,
  MIN_HSL_HUE_WIDTH_DEG,
  matchHslQualifierPresetId,
  normalizeHueDeg,
} from "./hslQualifierEngine";
import {
  filterAndSortHslQualifierPresets,
  HSL_QUALIFIER_PRESET_NAME_MAX,
  HSL_QUALIFIER_PRESET_NOTE_MAX,
  type HslQualifierConflictPolicy,
  type HslQualifierCustomPreset,
  hslQualifierPresetActions,
  useHslQualifierPresetStore,
} from "./hslQualifierPresetStore";

export interface HslQualifierPanelProps {
  readonly config: HslQualifierConfig;
  readonly disabled?: boolean;
  readonly onChange: (next: HslQualifierConfig) => void;
  readonly onApplyPreset?: (presetId: HslQualifierPresetId) => void;
  readonly onReset: () => void;
  /** Optional clip identifier to isolate Undo/Redo and A/B snapshots across clips */
  readonly clipScopeKey?: string;
  /** Optional initial expanded state for the JSON share/exchange drawer */
  readonly defaultExchangeOpen?: boolean;
}

const MAX_UNDO_STEPS = 50;
const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const RAINBOW_SPECTRUM_GRADIENT =
  "linear-gradient(to right, hsl(0, 88%, 52%) 0%, hsl(60, 88%, 48%) 16.67%, hsl(120, 82%, 44%) 33.33%, hsl(180, 84%, 45%) 50%, hsl(240, 88%, 58%) 66.67%, hsl(300, 84%, 52%) 83.33%, hsl(360, 88%, 52%) 100%)";

function stripMatteForHistory(config: HslQualifierConfig): HslQualifierConfig {
  return {
    ...cloneHslQualifierConfig(config),
    showMatteOverlay: false,
  };
}

function mergeWithCurrentMatte(
  target: HslQualifierConfig,
  currentShowMatte: boolean,
): HslQualifierConfig {
  return {
    ...cloneHslQualifierConfig(target),
    showMatteOverlay: currentShowMatte,
  };
}

function HueSpectrumBar({ config }: { readonly config: HslQualifierConfig }) {
  const centerDeg = Math.round(normalizeHueDeg(config.hueCenterDeg));
  const halfWidth = config.hueWidthDeg * 0.5;
  const outerHalf = halfWidth + config.hueSoftnessDeg;
  const coreSegments = computeHueSpectrumSegments(centerDeg, halfWidth);
  const softSegments = computeHueSpectrumSegments(centerDeg, outerHalf);
  const centerPct = (centerDeg / 360) * 100;
  const activeOpacity = config.enabled ? 1 : 0.45;

  return (
    <div
      data-testid="hsl-qualifier-spectrum-bar"
      className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
    >
      <div className="flex items-center justify-between gap-1 text-[10px]">
        <span className="flex items-center gap-1 text-[var(--text-muted)]">
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-white/40"
            style={{ backgroundColor: `hsl(${centerDeg}, 85%, 52%)` }}
          />
          <span>色相スペクトル</span>
        </span>
        <span className="font-mono text-[var(--text-secondary)] tabular-nums">
          {centerDeg}°（幅 {Math.round(config.hueWidthDeg)}°）
        </span>
      </div>

      <div
        className="relative h-[18px] w-full overflow-hidden rounded-[2px] border border-[var(--border-default)]"
        style={{ background: RAINBOW_SPECTRUM_GRADIENT, opacity: activeOpacity }}
      >
        {/* Dim layer outside selection band (or inside when inverted) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundColor: config.invert ? "rgba(15, 17, 22, 0.18)" : "rgba(15, 17, 22, 0.62)",
          }}
        />

        {/* Soft feathering band */}
        {softSegments.map((seg) => (
          <div
            key={`soft-${seg.startDeg}-${seg.endDeg}`}
            data-testid="hsl-qualifier-soft-band"
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 top-0 border-x border-dashed border-white/55"
            style={{
              left: `${(seg.startDeg / 360) * 100}%`,
              width: `${((seg.endDeg - seg.startDeg) / 360) * 100}%`,
              background: config.invert ? "rgba(15, 17, 22, 0.42)" : "rgba(255, 255, 255, 0.14)",
            }}
          />
        ))}

        {/* Active core hue selection band */}
        {coreSegments.map((seg) => (
          <div
            key={`core-${seg.startDeg}-${seg.endDeg}`}
            data-testid="hsl-qualifier-core-band"
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 top-0 border-x border-white/95"
            style={{
              left: `${(seg.startDeg / 360) * 100}%`,
              width: `${((seg.endDeg - seg.startDeg) / 360) * 100}%`,
              background: config.invert ? "rgba(15, 17, 22, 0.72)" : "rgba(255, 255, 255, 0.18)",
              boxShadow: config.invert ? "none" : "inset 0 0 0 1px rgba(255, 255, 255, 0.45)",
            }}
          />
        ))}

        {/* Hue center marker */}
        <span
          data-testid="hsl-qualifier-center-marker"
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 top-0 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_3px_rgba(0,0,0,0.9)]"
          style={{ left: `${centerPct}%` }}
        />
      </div>
    </div>
  );
}

export function HslQualifierPanel({
  config,
  disabled = false,
  onChange,
  onApplyPreset: _onApplyPreset,
  onReset,
  clipScopeKey,
  defaultExchangeOpen = false,
}: HslQualifierPanelProps) {
  const isDefault = isHslQualifierDefault(config);
  const matchedPresetId = useMemo(() => matchHslQualifierPresetId(config), [config]);

  // Per-clip Undo/Redo & A/B snapshot state (completely ignores showMatteOverlay)
  const [undoPast, setUndoPast] = useState<readonly HslQualifierConfig[]>([]);
  const [undoFuture, setUndoFuture] = useState<readonly HslQualifierConfig[]>([]);
  const [slotA, setSlotA] = useState<HslQualifierConfig | null>(null);
  const [slotB, setSlotB] = useState<HslQualifierConfig | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  // Custom preset store & UI state
  const presetStore = useHslQualifierPresetStore();
  const [nameDraft, setNameDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [favDraft, setFavDraft] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  // JSON share drawer state
  const [exchangeOpen, setExchangeOpen] = useState(defaultExchangeOpen);
  const [exportJsonText, setExportJsonText] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importPolicy, setImportPolicy] = useState<HslQualifierConflictPolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  const lastEmittedRef = useRef<HslQualifierConfig | null>(null);
  const prevClipScopeRef = useRef<string | undefined>(clipScopeKey);
  const renderPrevScopeRef = useRef<string | undefined>(clipScopeKey);
  const scopeEpochRef = useRef(0);
  if (renderPrevScopeRef.current !== clipScopeKey) {
    renderPrevScopeRef.current = clipScopeKey;
    scopeEpochRef.current += 1;
  }
  const mountedRef = useRef(true);
  const lastCoalesceRef = useRef<{ readonly key: string; readonly atMs: number } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset Undo/Redo & A/B ONLY on external clip changes (never on self-edits or showMatteOverlay toggle)
  useEffect(() => {
    const scopeChanged = prevClipScopeRef.current !== clipScopeKey;
    prevClipScopeRef.current = clipScopeKey;

    if (scopeChanged) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      setNameDraft("");
      setNoteDraft("");
      setFavDraft(false);
      setSearchQuery("");
      setFavoritesOnly(false);
      setFeedback(null);
      setExchangeOpen(defaultExchangeOpen);
      setExportJsonText("");
      setImportJsonText("");
      setImportPolicy("skip");
      setExchangeFeedback(null);
      lastCoalesceRef.current = null;
      lastEmittedRef.current = stripMatteForHistory(config);
      return;
    }

    if (
      lastEmittedRef.current !== null &&
      !areHslQualifierConfigsEqual(config, lastEmittedRef.current, { ignoreMatteOverlay: true })
    ) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      lastCoalesceRef.current = null;
    }
    lastEmittedRef.current = stripMatteForHistory(config);
  }, [config, clipScopeKey, defaultExchangeOpen]);

  const commitConfig = (nextRaw: HslQualifierConfig, coalesceKey?: string) => {
    if (disabled) return;
    const next = mergeWithCurrentMatte(nextRaw, config.showMatteOverlay);
    if (areHslQualifierConfigsEqual(next, config, { ignoreMatteOverlay: true })) {
      return;
    }
    const nowMs = Date.now();
    const shouldCoalesce =
      coalesceKey !== undefined &&
      lastCoalesceRef.current !== null &&
      lastCoalesceRef.current.key === coalesceKey &&
      nowMs - lastCoalesceRef.current.atMs < 700;

    if (!shouldCoalesce) {
      setUndoPast((prev) => [...prev, stripMatteForHistory(config)].slice(-MAX_UNDO_STEPS));
      setUndoFuture([]);
    }
    lastCoalesceRef.current = coalesceKey ? { key: coalesceKey, atMs: nowMs } : null;
    lastEmittedRef.current = stripMatteForHistory(next);
    onChange(next);
  };

  const patchConfig = (patch: Partial<HslQualifierConfig>, coalesceKey?: string) => {
    commitConfig(
      {
        ...config,
        ...patch,
      },
      coalesceKey,
    );
  };

  const patchGrade = (patch: Partial<HslQualifierGrade>, coalesceKey?: string) => {
    commitConfig(
      {
        ...config,
        enabled: true,
        grade: {
          ...config.grade,
          ...patch,
        },
      },
      coalesceKey,
    );
  };

  const handleToggleMatteOverlay = () => {
    if (disabled) return;
    // Non-interfering preview toggle: never pushes Undo history, never alters A/B snapshots
    lastEmittedRef.current = stripMatteForHistory(config);
    onChange({
      ...config,
      enabled: true,
      showMatteOverlay: !config.showMatteOverlay,
    });
  };

  const handlePresetClick = (presetId: HslQualifierPresetId) => {
    if (disabled) return;
    const next = buildHslQualifierPresetConfig(presetId);
    commitConfig(next);
    const label = HSL_QUALIFIER_PRESETS.find((p) => p.id === presetId)?.label ?? "";
    setFeedback({ kind: "ok", text: `「${label}」を適用しました。` });
  };

  const handleResetClick = () => {
    if (disabled || isDefault) return;
    setUndoPast((prev) => [...prev, stripMatteForHistory(config)].slice(-MAX_UNDO_STEPS));
    setUndoFuture([]);
    lastCoalesceRef.current = null;
    lastEmittedRef.current = stripMatteForHistory(createDefaultHslQualifierConfig());
    onReset();
    setFeedback({ kind: "ok", text: "特定色キー色補正を既定値へ戻しました。" });
  };

  const handleUndo = () => {
    if (disabled || undoPast.length === 0) return;
    const target = undoPast[undoPast.length - 1];
    const currentHist = stripMatteForHistory(config);
    setUndoPast((prev) => prev.slice(0, -1));
    setUndoFuture((prev) => [...prev, currentHist].slice(-MAX_UNDO_STEPS));
    lastCoalesceRef.current = null;
    const restored = mergeWithCurrentMatte(target, config.showMatteOverlay);
    lastEmittedRef.current = stripMatteForHistory(restored);
    onChange(restored);
    setFeedback({ kind: "ok", text: "直前の変更を取り消しました。" });
  };

  const handleRedo = () => {
    if (disabled || undoFuture.length === 0) return;
    const target = undoFuture[undoFuture.length - 1];
    const currentHist = stripMatteForHistory(config);
    setUndoFuture((prev) => prev.slice(0, -1));
    setUndoPast((prev) => [...prev, currentHist].slice(-MAX_UNDO_STEPS));
    lastCoalesceRef.current = null;
    const restored = mergeWithCurrentMatte(target, config.showMatteOverlay);
    lastEmittedRef.current = stripMatteForHistory(restored);
    onChange(restored);
    setFeedback({ kind: "ok", text: "取り消した変更をやり直しました。" });
  };

  const handleCopy = () => {
    if (disabled) return;
    hslQualifierPresetActions.copyConfig(config);
    setFeedback({ kind: "ok", text: "現在の特定色キー設定をコピーしました。" });
  };

  const handlePaste = () => {
    if (disabled) return;
    const pasted = hslQualifierPresetActions.pasteConfig();
    if (!pasted) {
      setFeedback({ kind: "error", text: "コピー済みの特定色キー設定がありません。" });
      return;
    }
    commitConfig(pasted);
    setFeedback({ kind: "ok", text: "コピー済みの特定色キー設定を貼り付けました。" });
  };

  const handleSaveSlotA = () => {
    if (disabled) return;
    setSlotA(stripMatteForHistory(config));
    setActiveSlot("A");
    setFeedback({ kind: "ok", text: "現在の設定を案Aに控えました。" });
  };

  const handleSaveSlotB = () => {
    if (disabled) return;
    setSlotB(stripMatteForHistory(config));
    setActiveSlot("B");
    setFeedback({ kind: "ok", text: "現在の設定を案Bに控えました。" });
  };

  const handleToggleAB = () => {
    if (disabled || !slotA) return;
    if (!slotB) {
      setSlotB(stripMatteForHistory(config));
      setActiveSlot("A");
      commitConfig(slotA);
      setFeedback({ kind: "ok", text: "案Aへ切り替えました（調整後を案Bに控え済み）。" });
      return;
    }
    if (activeSlot === "A") {
      setActiveSlot("B");
      commitConfig(slotB);
      setFeedback({ kind: "ok", text: "案Bへ切り替えました。" });
    } else {
      setActiveSlot("A");
      commitConfig(slotA);
      setFeedback({ kind: "ok", text: "案Aへ切り替えました。" });
    }
  };

  const handleSaveCustomPreset = () => {
    if (disabled) return;
    const res = hslQualifierPresetActions.savePreset({
      name: nameDraft,
      note: noteDraft,
      config,
      favorite: favDraft,
    });
    if (!res.ok || !res.preset) {
      setFeedback({ kind: "error", text: res.error ?? "設定を保存できませんでした。" });
      return;
    }
    setNameDraft("");
    setNoteDraft("");
    setFavDraft(false);
    setFeedback({ kind: "ok", text: `「${res.preset.name}」を保存しました。` });
  };

  const handleApplyCustomPreset = (preset: HslQualifierCustomPreset) => {
    if (disabled) return;
    commitConfig(preset.config);
    setFeedback({ kind: "ok", text: `「${preset.name}」を適用しました。` });
  };

  const handleExportJson = () => {
    const res = hslQualifierPresetActions.exportToJson();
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
    if (!exportJsonText) return;
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setExchangeFeedback({
        kind: "error",
        text: "この環境ではクリップボードへ複製できません。下の欄から選択してコピーしてください。",
      });
      return;
    }
    const startEpoch = scopeEpochRef.current;
    try {
      await navigator.clipboard.writeText(exportJsonText);
      if (!mountedRef.current || scopeEpochRef.current !== startEpoch) return;
      setExchangeFeedback({ kind: "ok", text: "共有データをクリップボードへ複製しました。" });
    } catch {
      if (!mountedRef.current || scopeEpochRef.current !== startEpoch) return;
      setExchangeFeedback({
        kind: "error",
        text: "クリップボードへ複製できませんでした。下の欄から選択してコピーしてください。",
      });
    }
  };

  const handleImportJson = () => {
    const res = hslQualifierPresetActions.importFromJson(importJsonText, importPolicy);
    if (!res.ok) {
      setExchangeFeedback({ kind: "error", text: res.error ?? res.summary });
      return;
    }
    setExchangeFeedback({ kind: "ok", text: res.summary });
  };

  const handleSatMinChange = (pct: number) => {
    const nextMin = pct / 100;
    patchConfig(
      {
        enabled: true,
        satMin: nextMin,
        satMax: Math.max(nextMin, config.satMax),
      },
      "satMin",
    );
  };

  const handleSatMaxChange = (pct: number) => {
    const nextMax = pct / 100;
    patchConfig(
      {
        enabled: true,
        satMin: Math.min(config.satMin, nextMax),
        satMax: nextMax,
      },
      "satMax",
    );
  };

  const handleLumMinChange = (pct: number) => {
    const nextMin = pct / 100;
    patchConfig(
      {
        enabled: true,
        lumMin: nextMin,
        lumMax: Math.max(nextMin, config.lumMax),
      },
      "lumMin",
    );
  };

  const handleLumMaxChange = (pct: number) => {
    const nextMax = pct / 100;
    patchConfig(
      {
        enabled: true,
        lumMin: Math.min(config.lumMin, nextMax),
        lumMax: nextMax,
      },
      "lumMax",
    );
  };

  const filteredPresets = useMemo(
    () =>
      filterAndSortHslQualifierPresets(
        presetStore.presets,
        presetStore.favoriteIds,
        searchQuery,
        favoritesOnly,
      ),
    [presetStore.presets, presetStore.favoriteIds, searchQuery, favoritesOnly],
  );
  const favoriteIdSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);
  const hasClipboard = presetStore.clipboard !== null;
  const abDiffCount = useMemo(() => {
    if (!slotA) return null;
    return diffHslQualifierFields(slotA, slotB ?? config, { ignoreMatteOverlay: true }).length;
  }, [slotA, slotB, config]);

  return (
    <div
      data-testid="hsl-qualifier-panel"
      className="space-y-2 text-[10px] text-[var(--text-primary)]"
    >
      {/* Top Bar: Enable Toggle + Single Reset Button */}
      <div className="flex items-center justify-between gap-1.5">
        <label
          className={`flex items-center gap-1.5 select-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
        >
          <input
            type="checkbox"
            data-testid="hsl-qualifier-enabled-toggle"
            checked={config.enabled}
            disabled={disabled}
            onChange={(e) => patchConfig({ enabled: e.target.checked })}
            className="h-3.5 w-3.5 rounded-[2px] accent-[var(--accent-focus)]"
          />
          <span className="text-[10px] font-medium text-[var(--text-primary)]">
            特定色キーを有効
          </span>
        </label>

        <button
          type="button"
          data-testid="hsl-qualifier-reset-btn"
          disabled={disabled || isDefault}
          onClick={handleResetClick}
          title="特定色キー色補正の設定を既定値へ戻す"
          className={`flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>リセット</span>
        </button>
      </div>

      {/* Quick Ops Bar: Copy / Paste / Undo / Redo / A-B Compare */}
      <div
        data-testid="hsl-qualifier-quick-ops-bar"
        className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
      >
        <button
          type="button"
          disabled={disabled}
          data-testid="hsl-qualifier-copy-btn"
          onClick={handleCopy}
          className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
        >
          <ClipboardCopy className="h-3 w-3 shrink-0" />
          <span>コピー</span>
        </button>
        <button
          type="button"
          disabled={disabled || !hasClipboard}
          data-testid="hsl-qualifier-paste-btn"
          onClick={handlePaste}
          className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
            hasClipboard && !disabled
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
          }`}
        >
          <ClipboardPaste className="h-3 w-3 shrink-0" />
          <span>貼付</span>
        </button>
        <button
          type="button"
          disabled={disabled || undoPast.length === 0}
          data-testid="hsl-qualifier-undo-btn"
          onClick={handleUndo}
          className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
        >
          <Undo2 className="h-3 w-3 shrink-0" />
          <span>戻す</span>
        </button>
        <button
          type="button"
          disabled={disabled || undoFuture.length === 0}
          data-testid="hsl-qualifier-redo-btn"
          onClick={handleRedo}
          className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
        >
          <Redo2 className="h-3 w-3 shrink-0" />
          <span>やり直す</span>
        </button>

        <div className="flex w-full flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="hsl-qualifier-save-a-btn"
            aria-pressed={activeSlot === "A"}
            onClick={handleSaveSlotA}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              activeSlot === "A"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            案A保存{slotA ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="hsl-qualifier-save-b-btn"
            aria-pressed={activeSlot === "B"}
            onClick={handleSaveSlotB}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              activeSlot === "B"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            案B保存{slotB ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="hsl-qualifier-ab-toggle"
            aria-pressed={activeSlot === "B"}
            onClick={handleToggleAB}
            className={`flex-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-center text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              slotA && !disabled
                ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {slotA
              ? activeSlot === "A"
                ? "案A中"
                : activeSlot === "B"
                  ? "案B中"
                  : "A/B切替"
              : "A/B（未保存）"}
          </button>
          {abDiffCount !== null && (
            <span
              data-testid="hsl-qualifier-ab-diff-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {abDiffCount === 0 ? "同一" : `差分 ${abDiffCount}項目`}
            </span>
          )}
        </div>
      </div>

      {/* Live Rainbow Hue Spectrum Bar */}
      <HueSpectrumBar config={config} />

      {/* 4 Studio Quick Presets (Concise Untruncated Japanese) */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span>プリセット</span>
        </div>
        <div data-testid="hsl-qualifier-presets" className="grid grid-cols-2 gap-1">
          {HSL_QUALIFIER_PRESETS.map((preset) => {
            const isActive = matchedPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={isActive}
                data-testid={`hsl-qualifier-preset-${preset.id}`}
                disabled={disabled}
                onClick={() => handlePresetClick(preset.id)}
                title={preset.description}
                className={`min-h-[24px] rounded-[2px] border px-1.5 py-1 text-center text-[10px] font-medium leading-tight transition-colors ${DISABLED_CONTROL_CLS} ${
                  isActive
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Invert & Matte Highlight Preview Toggles */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          data-testid="hsl-qualifier-invert-btn"
          aria-pressed={config.invert}
          disabled={disabled}
          onClick={() => patchConfig({ enabled: true, invert: !config.invert })}
          title="選択した特定色以外を補正対象にします（肌色保護などに有効）"
          className={`flex min-h-[24px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight transition-colors ${DISABLED_CONTROL_CLS} ${
            config.invert
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <FlipHorizontal2 className="h-3 w-3 shrink-0" />
          <span>選択外を補正</span>
        </button>

        <button
          type="button"
          data-testid="hsl-qualifier-matte-btn"
          aria-pressed={config.showMatteOverlay}
          disabled={disabled}
          onClick={handleToggleMatteOverlay}
          title="抽出された色域をフルカラー、範囲外を無彩色グレーで表示して精度を確認します"
          className={`flex min-h-[24px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight transition-colors ${DISABLED_CONTROL_CLS} ${
            config.showMatteOverlay
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Eye className="h-3 w-3 shrink-0" />
          <span>抽出範囲を確認</span>
        </button>
      </div>

      {/* Hue Selection Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">色相の抽出範囲</div>
        <PrecisionSlider
          label="色相中心"
          value={Math.round(normalizeHueDeg(config.hueCenterDeg))}
          min={0}
          max={360}
          step={1}
          defaultValue={210}
          unit="°"
          precision={0}
          disabled={disabled}
          onChange={(hueCenterDeg) => patchConfig({ enabled: true, hueCenterDeg }, "hueCenterDeg")}
        />
        <PrecisionSlider
          label="幅"
          value={Math.round(config.hueWidthDeg)}
          min={MIN_HSL_HUE_WIDTH_DEG}
          max={MAX_HSL_HUE_WIDTH_DEG}
          step={1}
          defaultValue={48}
          unit="°"
          precision={0}
          disabled={disabled}
          onChange={(hueWidthDeg) => patchConfig({ enabled: true, hueWidthDeg }, "hueWidthDeg")}
        />
        <PrecisionSlider
          label="ぼかし"
          value={Math.round(config.hueSoftnessDeg)}
          min={MIN_HSL_HUE_SOFTNESS_DEG}
          max={MAX_HSL_HUE_SOFTNESS_DEG}
          step={1}
          defaultValue={16}
          unit="°"
          precision={0}
          disabled={disabled}
          onChange={(hueSoftnessDeg) =>
            patchConfig({ enabled: true, hueSoftnessDeg }, "hueSoftnessDeg")
          }
        />
      </div>

      {/* Saturation Range Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">彩度範囲</div>
        <PrecisionSlider
          label="下限"
          value={Math.round(config.satMin * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={15}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={handleSatMinChange}
        />
        <PrecisionSlider
          label="上限"
          value={Math.round(config.satMax * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={100}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={handleSatMaxChange}
        />
        <PrecisionSlider
          label="境界ぼかし"
          value={Math.round(config.satSoftness * 100)}
          min={0}
          max={50}
          step={1}
          defaultValue={8}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchConfig({ enabled: true, satSoftness: pct / 100 }, "satSoftness")}
        />
      </div>

      {/* Luminance Range Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">明るさ範囲</div>
        <PrecisionSlider
          label="下限"
          value={Math.round(config.lumMin * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={10}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={handleLumMinChange}
        />
        <PrecisionSlider
          label="上限"
          value={Math.round(config.lumMax * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={92}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={handleLumMaxChange}
        />
        <PrecisionSlider
          label="境界ぼかし"
          value={Math.round(config.lumSoftness * 100)}
          min={0}
          max={50}
          step={1}
          defaultValue={10}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchConfig({ enabled: true, lumSoftness: pct / 100 }, "lumSoftness")}
        />
      </div>

      {/* Selective Color Grade Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">対象色の色調補正</div>
        <PrecisionSlider
          label="色相シフト"
          value={Math.round(config.grade.hueShiftDeg)}
          min={MIN_HSL_GRADE_HUE_SHIFT_DEG}
          max={MAX_HSL_GRADE_HUE_SHIFT_DEG}
          step={1}
          defaultValue={0}
          unit="°"
          bipolar
          precision={0}
          disabled={disabled}
          onChange={(hueShiftDeg) => patchGrade({ hueShiftDeg }, "grade.hueShiftDeg")}
        />
        <PrecisionSlider
          label="彩度"
          value={config.grade.saturation}
          min={-1}
          max={1}
          step={0.02}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(saturation) => patchGrade({ saturation }, "grade.saturation")}
        />
        <PrecisionSlider
          label="露出"
          value={config.grade.exposure}
          min={MIN_HSL_GRADE_EXPOSURE}
          max={MAX_HSL_GRADE_EXPOSURE}
          step={0.05}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(exposure) => patchGrade({ exposure }, "grade.exposure")}
        />
        <PrecisionSlider
          label="色温度"
          value={config.grade.temperature}
          min={-1}
          max={1}
          step={0.02}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(temperature) => patchGrade({ temperature }, "grade.temperature")}
        />
      </div>

      {/* Custom Qualifier Presets & JSON Share */}
      <div
        data-testid="hsl-qualifier-custom-presets-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
            <FolderCog className="h-3 w-3 shrink-0" />
            <span>自作設定（{presetStore.presets.length}）</span>
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="hsl-qualifier-exchange-toggle"
            aria-expanded={exchangeOpen}
            onClick={() => setExchangeOpen((prev) => !prev)}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              exchangeOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            共有・入出力
          </button>
        </div>

        <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <input
              type="text"
              disabled={disabled}
              maxLength={HSL_QUALIFIER_PRESET_NAME_MAX}
              value={nameDraft}
              data-testid="hsl-qualifier-preset-name-input"
              placeholder="設定名（例: 企業ブルー強調）"
              aria-label="自作設定の名前"
              onChange={(e) => setNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) handleSaveCustomPreset();
              }}
              className={`min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="hsl-qualifier-preset-draft-fav-toggle"
              aria-pressed={favDraft}
              aria-label="保存時にお気に入り固定"
              onClick={() => setFavDraft((prev) => !prev)}
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border ${DISABLED_CONTROL_CLS} ${
                favDraft
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Star className="h-3 w-3" />
            </button>
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <input
              type="text"
              disabled={disabled}
              maxLength={HSL_QUALIFIER_PRESET_NOTE_MAX}
              value={noteDraft}
              data-testid="hsl-qualifier-preset-note-input"
              placeholder="用途メモ（商品紹介・夕景など）"
              aria-label="用途メモ"
              onChange={(e) => setNoteDraft(e.target.value)}
              className={`min-w-0 flex-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="hsl-qualifier-preset-save-btn"
              onClick={handleSaveCustomPreset}
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-medium text-[var(--accent-on-solid)] ${DISABLED_CONTROL_CLS}`}
            >
              <Save className="h-3 w-3 shrink-0" />
              <span>保存</span>
            </button>
          </div>
        </div>

        {feedback && (
          <p
            data-testid="hsl-qualifier-preset-feedback"
            role={feedback.kind === "error" ? "alert" : "status"}
            className={`m-0 rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
              feedback.kind === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
            }`}
          >
            {feedback.text}
          </p>
        )}

        <div className="flex min-w-0 items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <input
              type="search"
              disabled={disabled}
              value={searchQuery}
              data-testid="hsl-qualifier-preset-search-input"
              placeholder="設定名・メモで検索"
              aria-label="自作設定を検索"
              onChange={(e) => setSearchQuery(e.target.value)}
              className={`w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1 pr-1.5 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
            />
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="hsl-qualifier-preset-fav-filter"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((prev) => !prev)}
            className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              favoritesOnly
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Star className="h-3 w-3 shrink-0" />
            <span>お気に入り</span>
          </button>
        </div>

        {filteredPresets.length === 0 ? (
          <p
            data-testid="hsl-qualifier-custom-presets-empty"
            className="m-0 rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
          >
            {presetStore.presets.length === 0
              ? "まだ自作設定がありません。現在の抽出範囲と補正を名前付きで保存できます。"
              : "条件に一致する自作設定はありません。"}
          </p>
        ) : (
          <ul
            data-testid="hsl-qualifier-custom-presets-list"
            className="m-0 flex max-h-44 list-none flex-col gap-1 overflow-y-auto p-0"
          >
            {filteredPresets.map((preset) => {
              const isFav = favoriteIdSet.has(preset.id);
              const hueDeg = Math.round(normalizeHueDeg(preset.config.hueCenterDeg));
              return (
                <li
                  key={preset.id}
                  data-testid="hsl-qualifier-custom-preset-item"
                  className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="flex min-w-0 items-center justify-between gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                      {preset.name}
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {hueDeg}°・幅{Math.round(preset.config.hueWidthDeg)}°
                      {preset.config.invert ? "・反転" : ""}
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
                      data-testid="hsl-qualifier-custom-preset-fav-btn"
                      aria-pressed={isFav}
                      aria-label={`${preset.name}をお気に入り切替`}
                      onClick={() => hslQualifierPresetActions.toggleFavorite(preset.id)}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border ${DISABLED_CONTROL_CLS} ${
                        isFav
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Star className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="hsl-qualifier-custom-preset-apply-btn"
                      onClick={() => handleApplyCustomPreset(preset)}
                      className={`whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="hsl-qualifier-custom-preset-delete-btn"
                      aria-label={`${preset.name}を削除`}
                      onClick={() => {
                        hslQualifierPresetActions.deletePreset(preset.id);
                        setFeedback({
                          kind: "ok",
                          text: `「${preset.name}」を削除しました。`,
                        });
                      }}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CONTROL_CLS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {exchangeOpen && (
          <div
            data-testid="hsl-qualifier-exchange-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                特定色キーの共有データ（JSON）
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="hsl-qualifier-export-json-btn"
                  onClick={handleExportJson}
                  className={`flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                >
                  <Download className="h-3 w-3 shrink-0" />
                  <span>書き出し</span>
                </button>
                <button
                  type="button"
                  disabled={disabled || !exportJsonText}
                  data-testid="hsl-qualifier-copy-json-btn"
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
                value={exportJsonText}
                data-testid="hsl-qualifier-export-json-textarea"
                aria-label="書き出した共有データ"
                className="font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none"
              />
            )}

            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label
                  htmlFor="hsl-qualifier-import-policy-select"
                  className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
                >
                  重複時の扱い
                </label>
                <select
                  id="hsl-qualifier-import-policy-select"
                  disabled={disabled}
                  value={importPolicy}
                  data-testid="hsl-qualifier-import-policy-select"
                  onChange={(e) => setImportPolicy(e.target.value as HslQualifierConflictPolicy)}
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
                data-testid="hsl-qualifier-import-json-textarea"
                placeholder="受け取った共有データを貼り付け"
                aria-label="取り込む共有データ"
                onChange={(e) => setImportJsonText(e.target.value)}
                className={`font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="hsl-qualifier-import-json-btn"
                onClick={handleImportJson}
                className={`flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>設定を取り込む</span>
              </button>
            </div>

            {exchangeFeedback && (
              <p
                data-testid="hsl-qualifier-exchange-feedback"
                role={exchangeFeedback.kind === "error" ? "alert" : "status"}
                className={`m-0 rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                  exchangeFeedback.kind === "error"
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {exchangeFeedback.text}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
