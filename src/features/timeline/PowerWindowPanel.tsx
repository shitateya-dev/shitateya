import {
  ArrowLeftRight,
  BookmarkPlus,
  ClipboardCopy,
  ClipboardPaste,
  Download,
  Eye,
  FlipHorizontal2,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  arePowerWindowConfigsEqual,
  arePowerWindowCoreConfigsEqual,
  buildPowerWindowPresetConfig,
  clonePowerWindowConfig,
  countPowerWindowDiffFields,
  createDefaultPowerWindowConfig,
  getPowerWindowShapeLabel,
  isPowerWindowDefault,
  MAX_POWER_WINDOW_FEATHER,
  MAX_POWER_WINDOW_RADIUS,
  MIN_POWER_WINDOW_FEATHER,
  MIN_POWER_WINDOW_RADIUS,
  matchPowerWindowPresetId,
  POWER_WINDOW_PRESETS,
  POWER_WINDOW_SHAPE_OPTIONS,
  type PowerWindowConfig,
  type PowerWindowGrade,
  type PowerWindowPresetId,
  type PowerWindowShape,
} from "./powerWindowEngine";
import {
  exportPowerWindowPresetPackJson,
  filterPowerWindowPresets,
  POWER_WINDOW_UNDO_LIMIT,
  type PowerWindowCustomPreset,
  type PowerWindowDuplicateMode,
  powerWindowPresetActions,
  usePowerWindowPresetStore,
} from "./powerWindowPresetStore";

export interface PowerWindowPanelProps {
  readonly config: PowerWindowConfig;
  readonly disabled?: boolean;
  readonly clipScopeKey?: string;
  readonly onChange: (next: PowerWindowConfig) => void;
  readonly onApplyPreset?: (presetId: PowerWindowPresetId) => void;
  readonly onReset: () => void;
}

interface PanelFeedback {
  readonly tone: "ok" | "error";
  readonly text: string;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const ACTION_BTN_CLASS = `flex h-[22px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`;

const DUP_MODE_OPTIONS: readonly {
  readonly id: PowerWindowDuplicateMode;
  readonly label: string;
}[] = [
  { id: "skip", label: "スキップ" },
  { id: "overwrite", label: "上書き" },
  { id: "rename", label: "別名追加" },
] as const;

function PowerWindowMiniPreview({ config }: { readonly config: PowerWindowConfig }) {
  const cx = config.centerX * 160;
  const cy = config.centerY * 90;
  const rx = config.radiusX * 160;
  const ry = config.radiusY * 90;
  const strokeOpacity = config.enabled ? 0.92 : 0.45;
  const fillOpacity = config.enabled ? 0.2 : 0.08;

  return (
    <div
      data-testid="power-window-mini-preview"
      className="relative overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[#0f1116]"
    >
      <svg
        viewBox="0 0 160 90"
        className="block h-[62px] w-full"
        aria-hidden="true"
        preserveAspectRatio="xMidYMid meet"
      >
        <rect x="0" y="0" width="160" height="90" fill={config.invert ? "#1b2840" : "#11141b"} />
        <line x1="80" y1="0" x2="80" y2="90" stroke="#222733" strokeWidth="0.6" />
        <line x1="0" y1="45" x2="160" y2="45" stroke="#222733" strokeWidth="0.6" />
        <g transform={`translate(${cx}, ${cy}) rotate(${config.rotationDeg})`}>
          {config.shape === "oval" && (
            <>
              <ellipse
                cx="0"
                cy="0"
                rx={rx * (1 + config.feather * 0.45)}
                ry={ry * (1 + config.feather * 0.45)}
                fill="none"
                stroke="#4b8df8"
                strokeWidth="0.8"
                strokeDasharray="2 2"
                strokeOpacity={strokeOpacity * 0.6}
              />
              <ellipse
                cx="0"
                cy="0"
                rx={rx}
                ry={ry}
                fill={config.invert ? "#11141b" : "#4b8df8"}
                fillOpacity={config.invert ? 0.72 : fillOpacity}
                stroke="#4b8df8"
                strokeWidth="1.2"
                strokeOpacity={strokeOpacity}
              />
            </>
          )}
          {config.shape === "rectangle" && (
            <>
              <rect
                x={-rx * (1 + config.feather * 0.45)}
                y={-ry * (1 + config.feather * 0.45)}
                width={rx * 2 * (1 + config.feather * 0.45)}
                height={ry * 2 * (1 + config.feather * 0.45)}
                fill="none"
                stroke="#4b8df8"
                strokeWidth="0.8"
                strokeDasharray="2 2"
                strokeOpacity={strokeOpacity * 0.6}
              />
              <rect
                x={-rx}
                y={-ry}
                width={rx * 2}
                height={ry * 2}
                fill={config.invert ? "#11141b" : "#4b8df8"}
                fillOpacity={config.invert ? 0.72 : fillOpacity}
                stroke="#4b8df8"
                strokeWidth="1.2"
                strokeOpacity={strokeOpacity}
              />
            </>
          )}
          {config.shape === "linear" && (
            <>
              <rect
                x="-220"
                y="-160"
                width="440"
                height="160"
                fill={config.invert ? "#11141b" : "#4b8df8"}
                fillOpacity={config.invert ? 0.72 : fillOpacity}
              />
              <line
                x1="-200"
                y1={-config.feather * 45}
                x2="200"
                y2={-config.feather * 45}
                stroke="#4b8df8"
                strokeWidth="0.8"
                strokeDasharray="2 2"
                strokeOpacity={strokeOpacity * 0.65}
              />
              <line
                x1="-200"
                y1="0"
                x2="200"
                y2="0"
                stroke="#4b8df8"
                strokeWidth="1.3"
                strokeOpacity={strokeOpacity}
              />
              <line
                x1="-200"
                y1={config.feather * 45}
                x2="200"
                y2={config.feather * 45}
                stroke="#4b8df8"
                strokeWidth="0.8"
                strokeDasharray="2 2"
                strokeOpacity={strokeOpacity * 0.65}
              />
            </>
          )}
          <circle cx="0" cy="0" r="2.2" fill="#e6e8ec" fillOpacity={strokeOpacity} />
        </g>
      </svg>
    </div>
  );
}

export function PowerWindowPanel({
  config,
  disabled = false,
  clipScopeKey,
  onChange,
  onApplyPreset,
  onReset,
}: PowerWindowPanelProps) {
  const isDefault = isPowerWindowDefault(config);
  const activePresetId = useMemo(() => matchPowerWindowPresetId(config), [config]);
  const presetStore = usePowerWindowPresetStore();

  const [undoPast, setUndoPast] = useState<readonly PowerWindowConfig[]>([]);
  const [undoFuture, setUndoFuture] = useState<readonly PowerWindowConfig[]>([]);
  const [slotA, setSlotA] = useState<PowerWindowConfig | null>(null);
  const [slotB, setSlotB] = useState<PowerWindowConfig | null>(null);
  const [activeSlot, setActiveSlot] = useState<"a" | "b" | null>(null);

  const [presetNameInput, setPresetNameInput] = useState<string>("");
  const [presetNoteInput, setPresetNoteInput] = useState<string>("");
  const [presetSearch, setPresetSearch] = useState<string>("");
  const [favoritesOnly, setFavoritesOnly] = useState<boolean>(false);
  const [shareOpen, setShareOpen] = useState<boolean>(false);
  const [shareText, setShareText] = useState<string>("");
  const [duplicateMode, setDuplicateMode] = useState<PowerWindowDuplicateMode>("skip");
  const [feedback, setFeedback] = useState<PanelFeedback | null>(null);

  const lastEmittedConfigRef = useRef<PowerWindowConfig | null>(null);
  const latestConfigRef = useRef<PowerWindowConfig>(config);
  const prevScopeKeyRef = useRef<string | undefined>(clipScopeKey);
  const renderPrevScopeKeyRef = useRef<string | undefined>(clipScopeKey);
  const scopeEpochRef = useRef(0);
  if (renderPrevScopeKeyRef.current !== clipScopeKey) {
    renderPrevScopeKeyRef.current = clipScopeKey;
    scopeEpochRef.current += 1;
  }
  const gestureBaseRef = useRef<PowerWindowConfig | null>(null);
  const gestureEpochRef = useRef<number | null>(null);
  latestConfigRef.current = config;

  const pushHistory = useCallback((before: PowerWindowConfig, after: PowerWindowConfig) => {
    if (arePowerWindowCoreConfigsEqual(before, after)) return;
    setUndoPast((prev) => {
      const next = [...prev, clonePowerWindowConfig(before)];
      if (next.length > POWER_WINDOW_UNDO_LIMIT) {
        next.splice(0, next.length - POWER_WINDOW_UNDO_LIMIT);
      }
      return next;
    });
    setUndoFuture([]);
  }, []);

  // Isolate clip-scoped Undo/Redo and A/B snapshots without modifying parent ColorWheelsPanel.
  useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== clipScopeKey;
    prevScopeKeyRef.current = clipScopeKey;

    if (scopeChanged) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      setPresetNameInput("");
      setPresetNoteInput("");
      setPresetSearch("");
      setFavoritesOnly(false);
      setShareOpen(false);
      setShareText("");
      setDuplicateMode("skip");
      setFeedback(null);
      gestureBaseRef.current = null;
      gestureEpochRef.current = null;
      lastEmittedConfigRef.current = clonePowerWindowConfig(config);
      return;
    }

    if (lastEmittedConfigRef.current === null) {
      lastEmittedConfigRef.current = clonePowerWindowConfig(config);
      return;
    }

    if (!arePowerWindowConfigsEqual(config, lastEmittedConfigRef.current)) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      gestureBaseRef.current = null;
      lastEmittedConfigRef.current = clonePowerWindowConfig(config);
    }
  }, [clipScopeKey, config]);

  const flushSliderGesture = useCallback(() => {
    const before = gestureBaseRef.current;
    const startEpoch = gestureEpochRef.current;
    gestureBaseRef.current = null;
    gestureEpochRef.current = null;
    if (!before || startEpoch === null || startEpoch !== scopeEpochRef.current) return;
    pushHistory(before, latestConfigRef.current);
  }, [pushHistory]);

  useEffect(() => {
    window.addEventListener("pointerup", flushSliderGesture);
    window.addEventListener("pointercancel", flushSliderGesture);
    return () => {
      window.removeEventListener("pointerup", flushSliderGesture);
      window.removeEventListener("pointercancel", flushSliderGesture);
    };
  }, [flushSliderGesture]);

  const emitChange = (next: PowerWindowConfig, recordUndo = true) => {
    const before = latestConfigRef.current;
    lastEmittedConfigRef.current = clonePowerWindowConfig(next);
    if (recordUndo) {
      pushHistory(before, next);
    }
    onChange(next);
  };

  const patchConfig = (patch: Partial<PowerWindowConfig>, fromContinuousSlider = false) => {
    const next: PowerWindowConfig = {
      ...config,
      ...patch,
      grade: { ...config.grade },
    };
    const isGestureActive = fromContinuousSlider && gestureBaseRef.current !== null;
    emitChange(next, !isGestureActive);
  };

  const patchGrade = (patch: Partial<PowerWindowGrade>) => {
    const next: PowerWindowConfig = {
      ...config,
      enabled: true,
      grade: {
        ...config.grade,
        ...patch,
      },
    };
    const isGestureActive = gestureBaseRef.current !== null;
    emitChange(next, !isGestureActive);
  };

  const handleSliderSectionPointerDown = () => {
    if (disabled) return;
    if (gestureBaseRef.current === null) {
      gestureBaseRef.current = clonePowerWindowConfig(latestConfigRef.current);
      gestureEpochRef.current = scopeEpochRef.current;
    }
  };

  const handleToggleMaskOverlay = () => {
    // View-only helper toggle: never push Undo entry or touch A/B snapshots.
    emitChange(
      {
        ...config,
        enabled: true,
        showMaskOverlay: !config.showMaskOverlay,
        grade: { ...config.grade },
      },
      false,
    );
  };

  const handleSelectShape = (shape: PowerWindowShape) => {
    emitChange(
      {
        ...config,
        enabled: true,
        shape,
        grade: { ...config.grade },
      },
      true,
    );
  };

  const handlePresetClick = (presetId: PowerWindowPresetId) => {
    const before = latestConfigRef.current;
    const target = buildPowerWindowPresetConfig(presetId);
    const merged: PowerWindowConfig = {
      ...target,
      showMaskOverlay: before.showMaskOverlay,
    };
    lastEmittedConfigRef.current = clonePowerWindowConfig(onApplyPreset ? target : merged);
    pushHistory(before, onApplyPreset ? target : merged);
    if (onApplyPreset) {
      onApplyPreset(presetId);
      return;
    }
    onChange(merged);
  };

  const handleResetClick = () => {
    const before = latestConfigRef.current;
    const defaults = createDefaultPowerWindowConfig();
    lastEmittedConfigRef.current = clonePowerWindowConfig(defaults);
    pushHistory(before, defaults);
    onReset();
    setFeedback({ tone: "ok", text: "部分色補正ウィンドウを初期状態に戻しました。" });
  };

  const handleUndo = () => {
    if (disabled || undoPast.length === 0) return;
    const target = undoPast[undoPast.length - 1];
    setUndoPast((prev) => prev.slice(0, -1));
    setUndoFuture((prev) =>
      [clonePowerWindowConfig(config), ...prev].slice(0, POWER_WINDOW_UNDO_LIMIT),
    );
    const restored: PowerWindowConfig = {
      ...clonePowerWindowConfig(target),
      showMaskOverlay: config.showMaskOverlay,
    };
    lastEmittedConfigRef.current = clonePowerWindowConfig(restored);
    onChange(restored);
    setFeedback({ tone: "ok", text: "直前のマスク設定に戻しました。" });
  };

  const handleRedo = () => {
    if (disabled || undoFuture.length === 0) return;
    const target = undoFuture[0];
    setUndoFuture((prev) => prev.slice(1));
    setUndoPast((prev) =>
      [...prev, clonePowerWindowConfig(config)].slice(-POWER_WINDOW_UNDO_LIMIT),
    );
    const restored: PowerWindowConfig = {
      ...clonePowerWindowConfig(target),
      showMaskOverlay: config.showMaskOverlay,
    };
    lastEmittedConfigRef.current = clonePowerWindowConfig(restored);
    onChange(restored);
    setFeedback({ tone: "ok", text: "取り消したマスク設定をやり直しました。" });
  };

  const handleCopy = () => {
    if (disabled) return;
    powerWindowPresetActions.copyConfig(config);
    setFeedback({ tone: "ok", text: "現在のマスク設定をコピーしました。" });
  };

  const handlePaste = () => {
    if (disabled || !presetStore.clipboard) return;
    const pasted: PowerWindowConfig = {
      ...clonePowerWindowConfig(presetStore.clipboard.config),
      showMaskOverlay: config.showMaskOverlay,
    };
    const unchanged = arePowerWindowCoreConfigsEqual(config, pasted);
    emitChange(pasted, !unchanged);
    setFeedback({ tone: "ok", text: "コピー済みのマスク設定を貼り付けました。" });
  };

  const handleCaptureSlotA = () => {
    if (disabled) return;
    setSlotA(clonePowerWindowConfig(config));
    setSlotB(null);
    setActiveSlot("a");
    setFeedback({ tone: "ok", text: "現在のマスク設定を案Aとして控えました。" });
  };

  const handleToggleAb = () => {
    if (disabled || !slotA) return;
    if (activeSlot === "a") {
      if (slotB) {
        setActiveSlot("b");
        const target: PowerWindowConfig = {
          ...clonePowerWindowConfig(slotB),
          showMaskOverlay: config.showMaskOverlay,
        };
        emitChange(target, true);
        setFeedback({ tone: "ok", text: "案Bを表示中です。" });
        return;
      }
      if (arePowerWindowCoreConfigsEqual(slotA, config)) {
        setFeedback({ tone: "ok", text: "案Aと現在の設定に差分がありません。" });
        return;
      }
      setSlotB(clonePowerWindowConfig(config));
      setActiveSlot("a");
      const target: PowerWindowConfig = {
        ...clonePowerWindowConfig(slotA),
        showMaskOverlay: config.showMaskOverlay,
      };
      emitChange(target, true);
      setFeedback({ tone: "ok", text: "案Aを表示中です。" });
      return;
    }
    setSlotB(clonePowerWindowConfig(config));
    setActiveSlot("a");
    const target: PowerWindowConfig = {
      ...clonePowerWindowConfig(slotA),
      showMaskOverlay: config.showMaskOverlay,
    };
    emitChange(target, true);
    setFeedback({ tone: "ok", text: "案Aを表示中です。" });
  };

  const handleClearAb = () => {
    if (disabled) return;
    setSlotA(null);
    setSlotB(null);
    setActiveSlot(null);
    setFeedback({ tone: "ok", text: "2案比較の控えを解除しました。" });
  };

  const handleSavePreset = () => {
    if (disabled) return;
    const result = powerWindowPresetActions.savePreset(presetNameInput, presetNoteInput, config);
    if (!result.ok || !result.preset) {
      setFeedback({ tone: "error", text: result.error ?? "設定を保存できませんでした。" });
      return;
    }
    setPresetNameInput("");
    setPresetNoteInput("");
    setFeedback({ tone: "ok", text: `自作設定「${result.preset.name}」を保存しました。` });
  };

  const handleApplyCustomPreset = (preset: PowerWindowCustomPreset) => {
    if (disabled) return;
    const next: PowerWindowConfig = {
      enabled: true,
      showMaskOverlay: config.showMaskOverlay,
      ...preset.params,
      grade: { ...preset.params.grade },
    };
    emitChange(next, true);
    setFeedback({ tone: "ok", text: `自作設定「${preset.name}」を適用しました。` });
  };

  const handleToggleFavorite = (preset: PowerWindowCustomPreset) => {
    if (disabled) return;
    const fav = powerWindowPresetActions.toggleFavorite(preset.id);
    setFeedback({
      tone: "ok",
      text: fav
        ? `「${preset.name}」をお気に入りに固定しました。`
        : `「${preset.name}」のお気に入りを解除しました。`,
    });
  };

  const handleDeletePreset = (preset: PowerWindowCustomPreset) => {
    if (disabled) return;
    if (powerWindowPresetActions.deletePreset(preset.id)) {
      setFeedback({ tone: "ok", text: `自作設定「${preset.name}」を削除しました。` });
    }
  };

  const handleExportPack = () => {
    if (disabled) return;
    const exported = exportPowerWindowPresetPackJson(presetStore.presets);
    if (!exported.ok || !exported.json) {
      setFeedback({ tone: "error", text: exported.error ?? "書き出しに失敗しました。" });
      return;
    }
    setShareText(exported.json);
    setFeedback({
      tone: "ok",
      text: `自作設定 ${exported.count ?? 0}件を共有用データに書き出しました。`,
    });
  };

  const handleImportPack = () => {
    if (disabled) return;
    const result = powerWindowPresetActions.importPresetPackJson(shareText, duplicateMode);
    setFeedback({
      tone: result.ok ? "ok" : "error",
      text: result.message,
    });
  };

  const filteredPresets = useMemo(
    () => filterPowerWindowPresets(presetStore.presets, presetSearch, favoritesOnly),
    [favoritesOnly, presetSearch, presetStore.presets],
  );

  const abDiffCount = useMemo(() => {
    if (!slotA) return 0;
    if (activeSlot === "a" && slotB) {
      return countPowerWindowDiffFields(slotA, slotB);
    }
    return countPowerWindowDiffFields(slotA, config);
  }, [activeSlot, config, slotA, slotB]);

  const hasClipboard = presetStore.clipboard !== null;

  return (
    <div
      data-testid="power-window-panel"
      className="space-y-2 text-[10px] text-[var(--text-primary)]"
    >
      {/* Top Bar: Enable Toggle + Single Reset Button */}
      <div className="flex items-center justify-between gap-1.5">
        <label
          className={`flex items-center gap-1.5 select-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
        >
          <input
            type="checkbox"
            data-testid="power-window-enabled-toggle"
            checked={config.enabled}
            disabled={disabled}
            onChange={(e) => patchConfig({ enabled: e.target.checked })}
            className="h-3.5 w-3.5 rounded-[2px] accent-[var(--accent-focus)]"
          />
          <span className="text-[10px] font-medium text-[var(--text-primary)]">部分補正を有効</span>
        </label>

        <button
          type="button"
          data-testid="power-window-reset-btn"
          disabled={disabled || isDefault}
          onClick={handleResetClick}
          title="部分色補正ウィンドウの設定を既定値へ戻す"
          className={`flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>リセット</span>
        </button>
      </div>

      {/* Compact History / Copy-Paste / A-B Compare / Share Toolbar */}
      <div
        data-testid="power-window-ops-toolbar"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
      >
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            data-testid="power-window-undo-btn"
            disabled={disabled || undoPast.length === 0}
            title="直前のマスク設定に戻す"
            onClick={handleUndo}
            className={ACTION_BTN_CLASS}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="power-window-redo-btn"
            disabled={disabled || undoFuture.length === 0}
            title="取り消したマスク設定をやり直す"
            onClick={handleRedo}
            className={ACTION_BTN_CLASS}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            <span>進む</span>
          </button>
          <button
            type="button"
            data-testid="power-window-copy-btn"
            disabled={disabled}
            title="現在のマスク設定をコピー"
            onClick={handleCopy}
            className={ACTION_BTN_CLASS}
          >
            <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
            <span>コピー</span>
          </button>
          <button
            type="button"
            data-testid="power-window-paste-btn"
            disabled={disabled || !hasClipboard}
            title={hasClipboard ? "コピーしたマスク設定を貼り付け" : "先に設定をコピーしてください"}
            onClick={handlePaste}
            className={ACTION_BTN_CLASS}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            <span>貼付</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="power-window-ab-capture-a-btn"
            disabled={disabled}
            onClick={handleCaptureSlotA}
            className={`min-w-0 flex-1 ${ACTION_BTN_CLASS}`}
          >
            <BookmarkPlus className="h-2.5 w-2.5 shrink-0" />
            <span>案A控え</span>
          </button>
          <button
            type="button"
            data-testid="power-window-ab-switch-btn"
            disabled={disabled || !slotA}
            aria-pressed={activeSlot === "b"}
            onClick={handleToggleAb}
            className={`flex h-[22px] min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-semibold transition-colors ${
              slotA
                ? activeSlot === "b"
                  ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
            <span>{slotA ? (activeSlot === "a" ? "案A中" : "案B中") : "A/B"}</span>
          </button>
          <button
            type="button"
            data-testid="power-window-share-toggle-btn"
            aria-expanded={shareOpen}
            disabled={disabled}
            onClick={() => setShareOpen((prev) => !prev)}
            className={`flex h-[22px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
              shareOpen
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span>共有</span>
          </button>
        </div>

        {slotA && (
          <div className="flex items-center justify-between gap-1 pt-0.5">
            <span
              data-testid="power-window-ab-diff-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-[1px] text-[10px] font-semibold text-[var(--tone-amber-fg)]"
            >
              差分 {abDiffCount}項目
            </span>
            <button
              type="button"
              data-testid="power-window-ab-clear-btn"
              disabled={disabled}
              onClick={handleClearAb}
              className={`h-[18px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              控え解除
            </button>
          </div>
        )}
      </div>

      {feedback && (
        <output
          data-testid="power-window-feedback"
          className={`block rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
            feedback.tone === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          {feedback.text}
        </output>
      )}

      {shareOpen && (
        <div
          data-testid="power-window-exchange-drawer"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
              マスク設定パック共有
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="power-window-export-pack-btn"
                disabled={disabled}
                onClick={handleExportPack}
                className={ACTION_BTN_CLASS}
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>書出</span>
              </button>
              <button
                type="button"
                data-testid="power-window-import-pack-btn"
                disabled={disabled}
                onClick={handleImportPack}
                className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-1.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
              >
                <Upload className="h-2.5 w-2.5 shrink-0" />
                <span>取込</span>
              </button>
            </div>
          </div>

          <fieldset
            className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            aria-label="取り込み重複時の扱い"
          >
            <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">重複時:</span>
            {DUP_MODE_OPTIONS.map((mode) => {
              const selected = duplicateMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  data-testid={`power-window-dup-mode-${mode.id}`}
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => setDuplicateMode(mode.id)}
                  className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] text-[10px] font-medium transition-colors ${
                    selected
                      ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  {mode.label}
                </button>
              );
            })}
          </fieldset>

          <textarea
            data-testid="power-window-exchange-textarea"
            value={shareText}
            disabled={disabled}
            rows={4}
            onChange={(e) => setShareText(e.currentTarget.value)}
            placeholder="共有用データを貼付、または「書出」で生成"
            aria-label="部分色補正ウィンドウ共有データ"
            className={`w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
          />
        </div>
      )}

      {/* Miniature Window Guide Preview */}
      <PowerWindowMiniPreview config={config} />

      {/* Studio Quick Presets (4 concise untruncated Japanese presets) */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span>プリセット</span>
        </div>
        <div data-testid="power-window-presets" className="grid grid-cols-2 gap-1">
          {POWER_WINDOW_PRESETS.map((preset) => {
            const active = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`power-window-preset-${preset.id}`}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => handlePresetClick(preset.id)}
                title={preset.description}
                className={`min-h-[24px] rounded-[2px] border px-1.5 py-1 text-center text-[10px] font-medium leading-tight transition-colors ${DISABLED_BTN_CLASS} ${
                  active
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

      {/* Shape Selector: 楕円 / 矩形 / 線形 */}
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-muted)]">形状</div>
        <div data-testid="power-window-shape-selector" className="grid grid-cols-3 gap-1">
          {POWER_WINDOW_SHAPE_OPTIONS.map((option) => {
            const active = config.shape === option.id;
            return (
              <button
                key={option.id}
                type="button"
                data-testid={`power-window-shape-${option.id}`}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => handleSelectShape(option.id)}
                className={`h-[22px] rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Invert & Mask Overlay Toggles */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          data-testid="power-window-invert-btn"
          aria-pressed={config.invert}
          disabled={disabled}
          onClick={() => patchConfig({ enabled: true, invert: !config.invert })}
          title="ウィンドウの内側と外側の補正対象を反転します"
          className={`flex min-h-[24px] items-center justify-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
            config.invert
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <FlipHorizontal2 className="h-3 w-3 shrink-0" />
          <span>外側を補正（反転）</span>
        </button>

        <button
          type="button"
          data-testid="power-window-mask-overlay-btn"
          aria-pressed={config.showMaskOverlay}
          disabled={disabled}
          onClick={handleToggleMaskOverlay}
          title="プレビュー上で有効マスク範囲と境界を強調表示します"
          className={`flex min-h-[24px] items-center justify-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight transition-colors ${DISABLED_BTN_CLASS} ${
            config.showMaskOverlay
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Eye className="h-3 w-3 shrink-0" />
          <span>マスク範囲を表示</span>
        </button>
      </div>

      {/* Window Geometry Sliders */}
      <div
        onPointerDownCapture={handleSliderSectionPointerDown}
        className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5"
      >
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">範囲と境界</div>
        <PrecisionSlider
          label="中心 X"
          value={Math.round(config.centerX * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={50}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchConfig({ enabled: true, centerX: pct / 100 }, true)}
        />
        <PrecisionSlider
          label="中心 Y"
          value={Math.round(config.centerY * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={50}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchConfig({ enabled: true, centerY: pct / 100 }, true)}
        />
        <PrecisionSlider
          label="幅"
          value={Math.round(config.radiusX * 100)}
          min={Math.round(MIN_POWER_WINDOW_RADIUS * 100)}
          max={Math.round(MAX_POWER_WINDOW_RADIUS * 100)}
          step={1}
          defaultValue={28}
          unit="%"
          precision={0}
          disabled={disabled || config.shape === "linear"}
          onChange={(pct) => patchConfig({ enabled: true, radiusX: pct / 100 }, true)}
        />
        <PrecisionSlider
          label="高さ"
          value={Math.round(config.radiusY * 100)}
          min={Math.round(MIN_POWER_WINDOW_RADIUS * 100)}
          max={Math.round(MAX_POWER_WINDOW_RADIUS * 100)}
          step={1}
          defaultValue={28}
          unit="%"
          precision={0}
          disabled={disabled || config.shape === "linear"}
          onChange={(pct) => patchConfig({ enabled: true, radiusY: pct / 100 }, true)}
        />
        <PrecisionSlider
          label="角度"
          value={config.rotationDeg}
          min={-180}
          max={180}
          step={1}
          defaultValue={0}
          unit="°"
          bipolar
          precision={0}
          disabled={disabled}
          onChange={(rotationDeg) => patchConfig({ enabled: true, rotationDeg }, true)}
        />
        <PrecisionSlider
          label="ぼかし"
          value={Math.round(config.feather * 100)}
          min={Math.round(MIN_POWER_WINDOW_FEATHER * 100)}
          max={Math.round(MAX_POWER_WINDOW_FEATHER * 100)}
          step={1}
          defaultValue={25}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchConfig({ enabled: true, feather: pct / 100 }, true)}
        />
      </div>

      {/* Selective Grade Sliders */}
      <div
        onPointerDownCapture={handleSliderSectionPointerDown}
        className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5"
      >
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">対象範囲の色調補正</div>
        <PrecisionSlider
          label="露出"
          value={config.grade.exposure}
          min={-2}
          max={2}
          step={0.05}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(exposure) => patchGrade({ exposure })}
        />
        <PrecisionSlider
          label="コントラスト"
          value={config.grade.contrast}
          min={-1}
          max={1}
          step={0.02}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(contrast) => patchGrade({ contrast })}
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
          onChange={(saturation) => patchGrade({ saturation })}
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
          onChange={(temperature) => patchGrade({ temperature })}
        />
      </div>

      {/* Custom Power Window Presets */}
      <div
        data-testid="power-window-custom-presets-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
      >
        <div className="flex items-center justify-between gap-1">
          <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
            自作マスク設定
          </span>
          <span
            data-testid="power-window-custom-count"
            className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
          >
            {presetStore.presets.length} 件
          </span>
        </div>

        <div className="space-y-1">
          <input
            type="text"
            data-testid="power-window-save-name-input"
            value={presetNameInput}
            disabled={disabled}
            onChange={(e) => setPresetNameInput(e.currentTarget.value)}
            placeholder="設定名（例: 対談・左人物スポット）"
            aria-label="保存するマスク設定名"
            className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
          />
          <input
            type="text"
            data-testid="power-window-save-note-input"
            value={presetNoteInput}
            disabled={disabled}
            onChange={(e) => setPresetNoteInput(e.currentTarget.value)}
            placeholder="用途メモ（例: スタジオ引き構図）"
            aria-label="保存するマスク設定メモ"
            className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
          />
          <button
            type="button"
            data-testid="power-window-save-preset-btn"
            disabled={disabled}
            onClick={handleSavePreset}
            className={`flex h-[22px] w-full items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
          >
            現在の設定を保存
          </button>
        </div>

        <div className="flex items-center gap-1">
          <label className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-1.5 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-muted)]"
              aria-hidden="true"
            />
            <input
              type="text"
              data-testid="power-window-preset-search"
              value={presetSearch}
              disabled={disabled}
              onChange={(e) => setPresetSearch(e.currentTarget.value)}
              placeholder="名前・メモ検索"
              aria-label="自作マスク設定を検索"
              className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-5 pr-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
            />
          </label>
          <button
            type="button"
            data-testid="power-window-favorites-filter-btn"
            aria-pressed={favoritesOnly}
            disabled={disabled}
            onClick={() => setFavoritesOnly((prev) => !prev)}
            className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
              favoritesOnly
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Star className="h-2.5 w-2.5 shrink-0" />
            <span>★のみ</span>
          </button>
        </div>

        {filteredPresets.length === 0 ? (
          <p
            data-testid="power-window-custom-empty"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5 text-[10px] text-[var(--text-muted)]"
          >
            {presetStore.presets.length === 0
              ? "自作設定はまだありません。名前とメモを付けて保存できます。"
              : "条件に一致する自作設定はありません。"}
          </p>
        ) : (
          <div data-testid="power-window-custom-list" className="space-y-1">
            {filteredPresets.map((preset) => (
              <div
                key={preset.id}
                data-testid="power-window-custom-card"
                className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
              >
                <div className="flex min-w-0 items-center gap-1">
                  {preset.favorite && (
                    <Star
                      className="h-2.5 w-2.5 shrink-0 fill-current text-[var(--tone-amber-fg)]"
                      aria-label="お気に入り"
                    />
                  )}
                  <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                    {preset.name}
                  </span>
                </div>
                {preset.note && (
                  <p className="truncate text-[10px] text-[var(--text-secondary)]">{preset.note}</p>
                )}
                <div className="flex items-center justify-between gap-1">
                  <span className="min-w-0 truncate font-timecode text-[10px] text-[var(--text-muted)]">
                    {getPowerWindowShapeLabel(preset.params.shape)}
                    {preset.params.invert ? "(反転)" : ""} · 露出
                    {preset.params.grade.exposure >= 0 ? "+" : ""}
                    {preset.params.grade.exposure.toFixed(2)}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid="power-window-custom-apply-btn"
                      disabled={disabled}
                      onClick={() => handleApplyCustomPreset(preset)}
                      className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      data-testid="power-window-custom-fav-btn"
                      aria-pressed={preset.favorite}
                      aria-label={`${preset.name}をお気に入り切り替え`}
                      disabled={disabled}
                      onClick={() => handleToggleFavorite(preset)}
                      className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                        preset.favorite
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      } ${DISABLED_BTN_CLASS}`}
                    >
                      <Star className={`h-2.5 w-2.5 ${preset.favorite ? "fill-current" : ""}`} />
                    </button>
                    <button
                      type="button"
                      data-testid="power-window-custom-delete-btn"
                      aria-label={`${preset.name}を削除`}
                      disabled={disabled}
                      onClick={() => handleDeletePreset(preset)}
                      className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
