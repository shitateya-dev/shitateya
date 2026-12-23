import {
  Check,
  Columns2,
  Contrast,
  Copy,
  Crosshair,
  Eye,
  Maximize2,
  Paintbrush,
  Plus,
  RotateCcw,
  Rows2,
  Ruler,
  Scissors,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  isImeComposingStudioKey,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import type { StudioStateController } from "../../app/useStudioState";
import type { ShapeKindDto, TextAlignDto } from "../../generated/bindings";
import { AlignDistributePopover } from "./AlignDistributePopover";
import { CanvasSizeModal } from "./CanvasSizeModal";
import { getActiveDraftCrop, setActiveDraftCrop } from "./cropGeometry";
import {
  photoCompareEyedropperActions,
  usePhotoCompareEyedropperState,
} from "./photoCompareEyedropperStore";
import {
  executeAddShapeLayer,
  executeAddTextLayer,
  executeSetLayerTransform,
} from "./photoLayerCommands";
import { DEFAULT_LAYER_MASK_DISPLAY_STATE } from "./photoLayerMaskEngine";
import {
  type ExtendedPhotoToolId,
  isDefaultMagicWandConfig,
  photoProActions,
  resolveEffectiveLayerTransform,
  resolveProjectMagicWand,
  useEffectivePhotoProject,
  useEffectivePhotoTool,
  usePhotoProState,
} from "./photoProStore";
import {
  createResetLayerTransform,
  executeClearSelection,
  executeInvertSelection,
  isDefaultLayerTransform,
  useSelectionInverted,
} from "./photoTransformHandles";
import {
  cycleSplitCompareMode,
  getSplitCompareModeMeta,
  type SplitCompareMode,
} from "./toneBalanceEyedropper";

export interface PhotoOptionBarProps {
  studio: StudioStateController;
  initialGuidesPopoverOpen?: boolean;
  initialCanvasSizeModalOpen?: boolean;
}

const CROP_RATIOS: { label: string; ratio: number | null }[] = [
  { label: "自由", ratio: null },
  { label: "1:1", ratio: 1 },
  { label: "4:5", ratio: 4 / 5 },
  { label: "16:9", ratio: 16 / 9 },
  { label: "9:16", ratio: 9 / 16 },
];

const SHAPE_KIND_OPTIONS: readonly { id: ShapeKindDto; label: string }[] = [
  { id: "rectangle", label: "矩形" },
  { id: "ellipse", label: "楕円" },
  { id: "rounded_rect", label: "角丸" },
  { id: "line", label: "直線" },
];

const TEXT_ALIGN_OPTIONS: readonly { id: TextAlignDto; label: string }[] = [
  { id: "left", label: "左" },
  { id: "center", label: "中" },
  { id: "right", label: "右" },
];

export function normalizeOptionBarColorHex(
  raw: string | null | undefined,
  fallback: string,
): string {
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

export function parseOptionBarIntegerDraft(raw: string, min: number, max: number): number | null {
  const normalized = raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/－/g, "-");
  if (!normalized) return null;
  if (!/^-?\d+$/.test(normalized)) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return null;
  if (min >= 0 && parsed < 0) return null;
  return Math.max(min, Math.min(max, parsed));
}

interface OptionBarIntegerInputProps {
  ariaLabel: string;
  labelPrefix?: string;
  labelSuffix?: string;
  value: number;
  min: number;
  max: number;
  className: string;
  onCommit: (nextValue: number) => void;
}

export function OptionBarIntegerInput({
  ariaLabel,
  labelPrefix,
  labelSuffix,
  value,
  min,
  max,
  className,
  onCommit,
}: OptionBarIntegerInputProps) {
  const inputId = useId();
  const [draft, setDraft] = useState(() => String(value));
  const [isFocused, setIsFocused] = useState(false);
  const skipBlurCommitRef = useRef(false);

  useEffect(() => {
    if (!isFocused) {
      setDraft(String(value));
    }
  }, [isFocused, value]);

  const commitDraft = () => {
    const parsed = parseOptionBarIntegerDraft(draft, min, max);
    if (parsed === null) {
      setDraft(String(value));
      return;
    }
    setDraft(String(parsed));
    if (parsed !== value) {
      onCommit(parsed);
    }
  };

  return (
    <label htmlFor={inputId} className="flex items-center gap-1 text-[10px]">
      {labelPrefix && <span className="text-[var(--text-muted)]">{labelPrefix}</span>}
      <input
        id={inputId}
        type="text"
        inputMode="numeric"
        aria-label={ariaLabel}
        value={isFocused ? draft : String(value)}
        onFocus={() => {
          skipBlurCommitRef.current = false;
          setDraft(String(value));
          setIsFocused(true);
        }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (isImeComposingStudioKey(e)) return;
          if (e.key === "Enter") {
            if (e.repeat) return;
            e.preventDefault();
            commitDraft();
            skipBlurCommitRef.current = true;
            e.currentTarget.blur();
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setDraft(String(value));
            skipBlurCommitRef.current = true;
            e.currentTarget.blur();
          }
        }}
        onBlur={() => {
          setIsFocused(false);
          if (skipBlurCommitRef.current) {
            skipBlurCommitRef.current = false;
            return;
          }
          commitDraft();
        }}
        className={className}
      />
      {labelSuffix && <span className="text-[var(--text-muted)]">{labelSuffix}</span>}
    </label>
  );
}

export function formatPhotoOptionBarToolTitle(tool: ExtendedPhotoToolId): string {
  switch (tool) {
    case "crop":
      return "クロップ (C)";
    case "marquee":
      return "選択範囲 (R)";
    case "lasso":
      return "自由なげなわ (L)";
    case "polygonal_lasso":
      return "多角形なげなわ (Shift+L)";
    case "magic_wand":
      return "マジックワンド (W)";
    case "healing":
      return "スポット修復ブラシ (J)";
    case "clone":
      return "コピースタンプ (S)";
    case "brush":
      return "ブラシ (B)";
    case "mask":
      return "マスク塗り (M)";
    case "eyedropper":
      return "スポイト (I)";
    case "pen":
      return "ペンツール (P)";
    case "text":
      return "テキスト (T)";
    case "shape":
      return "シェイプ (U)";
    case "hand":
      return "手のひら (H)";
    case "zoom":
      return "ズーム (Z)";
    case "move":
      return "移動 (V)";
    default:
      return "選択 (V)";
  }
}

export function formatPhotoStatusBarToolLabel(tool: ExtendedPhotoToolId): string {
  switch (tool) {
    case "crop":
      return "クロップ";
    case "marquee":
      return "選択範囲";
    case "lasso":
      return "自由なげなわ";
    case "polygonal_lasso":
      return "多角形なげなわ";
    case "magic_wand":
      return "マジックワンド";
    case "healing":
      return "スポット修復";
    case "clone":
      return "コピースタンプ";
    case "brush":
      return "ブラシ";
    case "mask":
      return "マスク塗り";
    case "eyedropper":
      return "スポイト";
    case "pen":
      return "ペン";
    case "text":
      return "テキスト";
    case "shape":
      return "シェイプ";
    case "hand":
      return "手のひら";
    case "zoom":
      return "ズーム";
    case "move":
      return "移動";
    default:
      return "選択";
  }
}

export function PhotoOptionBar({
  studio,
  initialGuidesPopoverOpen = false,
  initialCanvasSizeModalOpen = false,
}: PhotoOptionBarProps) {
  const proState = usePhotoProState();
  const compareEyedropperState = usePhotoCompareEyedropperState();
  const { activeTool, selectTool } = useEffectivePhotoTool(studio);
  const [copyFeedback, setCopyFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyRequestSeqRef = useRef(0);
  const isMountedRef = useRef(true);
  const [canvasSizeOpen, setCanvasSizeOpen] = useState(initialCanvasSizeModalOpen);
  const sliderDrafts = useStudioRangeSliderDrafts();
  const { cancelActive: cancelSliderDrag } = sliderDrafts;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      copyRequestSeqRef.current += 1;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const effectiveSplitMode: SplitCompareMode =
    compareEyedropperState.splitMode !== "off"
      ? compareEyedropperState.splitMode
      : studio.compareBefore
        ? "vertical"
        : "off";
  const splitModeMeta = getSplitCompareModeMeta(effectiveSplitMode);
  const isSplitCompareActive = effectiveSplitMode !== "off";

  const handleCycleSplitCompareMode = () => {
    const nextMode = cycleSplitCompareMode(effectiveSplitMode);
    photoCompareEyedropperActions.setSplitMode(nextMode);
    studio.setCompareBefore(nextMode !== "off");
  };

  const project = useEffectivePhotoProject(studio.project, proState);
  const projectIdRef = useRef<string | null>(project?.id ?? null);
  projectIdRef.current = project?.id ?? null;
  const sampledHex = proState.sampledColor?.hex ?? null;
  const sampledHexRef = useRef<string | null>(sampledHex);
  sampledHexRef.current = sampledHex;

  const dragContextKey = `${project?.id ?? ""}|${activeTool}|${studio.selectedLayerId ?? ""}`;
  const prevDragContextKeyRef = useRef(dragContextKey);
  useEffect(() => {
    if (prevDragContextKeyRef.current !== dragContextKey) {
      prevDragContextKeyRef.current = dragContextKey;
      cancelSliderDrag(undefined, true);
    }
  }, [cancelSliderDrag, dragContextKey]);

  const prevSampledHexRef = useRef<string | null>(sampledHex);
  useEffect(() => {
    if (prevSampledHexRef.current !== sampledHex) {
      prevSampledHexRef.current = sampledHex;
      copyRequestSeqRef.current += 1;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      setCopyFeedback(null);
    }
  }, [sampledHex]);

  const isSelectionInverted = useSelectionInverted(Boolean(proState.selection));
  const selectedLayer = useMemo(() => {
    if (!project || project.layers.length === 0) return null;
    if (studio.selectedLayerId) {
      const found = project.layers.find((layer) => layer.id === studio.selectedLayerId);
      if (found) return found;
    }
    return project.layers[project.layers.length - 1] ?? null;
  }, [project, studio.selectedLayerId]);
  const selectedTransform = selectedLayer
    ? resolveEffectiveLayerTransform(selectedLayer, proState)
    : null;
  const isTransformDefault = selectedTransform ? isDefaultLayerTransform(selectedTransform) : true;
  const activeMagicWand = useMemo(
    () => resolveProjectMagicWand(proState, project?.id ?? null),
    [proState, project?.id],
  );
  const magicWandHasNonDefault = !isDefaultMagicWandConfig(activeMagicWand);

  const applyRatioCrop = (ratio: number | null) => {
    if (!project) return;
    const cw = project.canvas.width;
    const ch = project.canvas.height;
    let nextCrop: { x: number; y: number; width: number; height: number; rotationDeg: number };
    if (!ratio) {
      nextCrop = {
        x: Math.round(cw * 0.08),
        y: Math.round(ch * 0.08),
        width: Math.round(cw * 0.84),
        height: Math.round(ch * 0.84),
        rotationDeg: 0,
      };
    } else {
      let w = cw;
      let h = Math.round(cw / ratio);
      if (h > ch) {
        h = ch;
        w = Math.round(ch * ratio);
      }
      const x = Math.round((cw - w) / 2);
      const y = Math.round((ch - h) / 2);
      nextCrop = { x, y, width: w, height: h, rotationDeg: 0 };
    }
    setActiveDraftCrop(nextCrop);
    void studio.applyCrop(nextCrop);
  };

  const clearCopyTimer = () => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  };

  const scheduleCopyReset = (ms: number) => {
    clearCopyTimer();
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      if (isMountedRef.current) {
        setCopyFeedback(null);
      }
    }, ms);
  };

  const handleCopySampledHex = async () => {
    const hex = sampledHexRef.current;
    if (!hex) return;
    const reqId = ++copyRequestSeqRef.current;
    clearCopyTimer();
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      if (isMountedRef.current && copyRequestSeqRef.current === reqId) {
        setCopyFeedback({ tone: "error", text: "コピー不可" });
        scheduleCopyReset(2500);
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(hex);
      if (
        isMountedRef.current &&
        copyRequestSeqRef.current === reqId &&
        sampledHexRef.current === hex
      ) {
        setCopyFeedback({ tone: "ok", text: "コピー済" });
        scheduleCopyReset(1200);
      }
    } catch {
      if (
        isMountedRef.current &&
        copyRequestSeqRef.current === reqId &&
        sampledHexRef.current === hex
      ) {
        setCopyFeedback({ tone: "error", text: "コピー失敗" });
        scheduleCopyReset(2500);
      }
    }
  };

  const handleApplySampledToBrush = () => {
    const hex = proState.sampledColor?.hex;
    if (!hex) return;
    photoProActions.setForegroundHex(hex);
  };

  const brushRadiusDisplay = sliderDrafts.getValue(
    activeTool === "healing"
      ? "opt.healing.radius"
      : activeTool === "clone"
        ? "opt.clone.radius"
        : "opt.brush.radius",
    proState.brushRadiusPx,
  );
  const brushOpacityPctDisplay = sliderDrafts.getValue(
    activeTool === "healing"
      ? "opt.healing.opacity"
      : activeTool === "clone"
        ? "opt.clone.opacity"
        : "opt.brush.opacity",
    Math.round(proState.brushOpacity * 100),
  );
  const brushHardnessPctDisplay = sliderDrafts.getValue(
    activeTool === "healing"
      ? "opt.healing.hardness"
      : activeTool === "clone"
        ? "opt.clone.hardness"
        : "opt.brush.hardness",
    Math.round(proState.brushHardness * 100),
  );
  const magicWandToleranceDisplay = sliderDrafts.getValue(
    "opt.magicWand.tolerance",
    activeMagicWand.tolerance,
  );

  return (
    <div
      data-testid="photo-option-bar"
      className="relative z-40 flex min-h-[30px] shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-secondary)] sm:h-[30px] sm:flex-nowrap sm:px-2.5 sm:py-0"
    >
      <div className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:w-auto sm:flex-1 sm:flex-nowrap sm:overflow-x-auto sm:whitespace-nowrap">
        <span
          data-testid="photo-option-bar-tool-title"
          data-active-tool={activeTool}
          className="shrink-0 font-semibold text-[var(--text-primary)]"
        >
          {formatPhotoOptionBarToolTitle(activeTool)}
        </span>

        <span className="hidden h-3.5 w-[1px] shrink-0 bg-[var(--border-default)] sm:inline-block" />

        {activeTool === "crop" ? (
          <div className="flex flex-wrap items-center gap-1 sm:flex-nowrap">
            {CROP_RATIOS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => applyRatioCrop(preset.ratio)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                {preset.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                const liveDraft = getActiveDraftCrop();
                if (liveDraft) {
                  void studio.applyCrop(liveDraft);
                  setActiveDraftCrop(null);
                } else if (project && !project.crop) {
                  applyRatioCrop(null);
                }
                selectTool("select");
              }}
              className="ml-1 flex items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 py-0.5 font-medium text-[var(--accent-on-solid)]"
            >
              <Check className="h-3 w-3" />
              確定
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveDraftCrop(null);
                selectTool("select");
              }}
              className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3 w-3" />
              キャンセル
            </button>
            {project?.crop && (
              <button
                type="button"
                onClick={() => {
                  setActiveDraftCrop(null);
                  void studio.applyCrop(null);
                }}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
                解除
              </button>
            )}
          </div>
        ) : activeTool === "eyedropper" ? (
          <div
            data-testid="eyedropper-option-controls"
            className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
          >
            {proState.sampledColor ? (
              <>
                <span
                  role="img"
                  aria-label="採取カラーチップ"
                  className="inline-block h-4 w-4 shrink-0 rounded-[2px] border border-[var(--text-secondary)]"
                  style={{ backgroundColor: proState.sampledColor.hex }}
                />
                <span className="font-mono text-[11px] font-semibold text-[var(--text-primary)] tabular-nums">
                  {proState.sampledColor.hex}
                </span>
                <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                  RGB({proState.sampledColor.r}, {proState.sampledColor.g},{" "}
                  {proState.sampledColor.b})
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopySampledHex()}
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Copy className="h-2.5 w-2.5" />
                  <span>{copyFeedback?.tone === "ok" ? copyFeedback.text : "HEXコピー"}</span>
                </button>
                {copyFeedback?.tone === "error" && (
                  <span
                    role="alert"
                    data-testid="eyedropper-copy-error"
                    className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0 text-[10px] font-medium text-[var(--btn-danger-fg)]"
                  >
                    {copyFeedback.text}
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleApplySampledToBrush}
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Paintbrush className="h-2.5 w-2.5" />
                  <span>ブラシ色へ設定</span>
                </button>
              </>
            ) : (
              <span className="text-[var(--text-muted)]">
                キャンバスをクリックして実ピクセル色 (HEX / RGB) を採取
              </span>
            )}
          </div>
        ) : activeTool === "marquee" ? (
          <div
            data-testid="marquee-option-controls"
            className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
          >
            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  { id: "rect", label: "矩形" },
                  { id: "ellipse", label: "楕円" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={proState.marqueeShape === item.id}
                  onClick={() => photoProActions.setMarqueeShape(item.id)}
                  className={`rounded-[2px] px-1.5 py-0 text-[10px] font-medium ${
                    proState.marqueeShape === item.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <OptionBarIntegerInput
              ariaLabel="選択範囲フェザー (px)"
              labelPrefix="フェザー"
              labelSuffix="px"
              min={0}
              max={100}
              value={proState.marqueeFeatherPx}
              onCommit={(v) => photoProActions.setMarqueeFeatherPx(v)}
              className="h-[20px] w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
            />

            <button
              type="button"
              data-testid="invert-selection-button"
              aria-label="選択範囲を反転"
              aria-pressed={isSelectionInverted}
              title="選択範囲を反転 (Cmd/Ctrl+Shift+I)"
              onClick={() => {
                if (!project) return;
                void executeInvertSelection(studio, project.canvas.width, project.canvas.height);
              }}
              className={`flex h-[20px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                isSelectionInverted
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Contrast className="h-2.5 w-2.5" />
              <span>{isSelectionInverted ? "反転中" : "選択反転"}</span>
            </button>

            {proState.selection && (
              <>
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  X:{proState.selection.x} Y:{proState.selection.y} · {proState.selection.width}×
                  {proState.selection.height}
                  {isSelectionInverted ? " (反転)" : ""}
                </span>
                <button
                  type="button"
                  data-testid="clear-selection-button"
                  title="選択解除 (Cmd/Ctrl+D / Esc)"
                  onClick={() => void executeClearSelection(studio)}
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>選択解除</span>
                </button>
              </>
            )}
          </div>
        ) : activeTool === "lasso" || activeTool === "polygonal_lasso" ? (
          <div
            data-testid="lasso-option-controls"
            className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
          >
            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  { id: "lasso", label: "自由" },
                  { id: "polygonal_lasso", label: "多角形" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={activeTool === item.id}
                  onClick={() => selectTool(item.id)}
                  className={`rounded-[2px] px-1.5 py-0 text-[10px] font-medium ${
                    activeTool === item.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <OptionBarIntegerInput
              ariaLabel="なげなわフェザー (px)"
              labelPrefix="フェザー"
              labelSuffix="px"
              min={0}
              max={100}
              value={proState.pathFeatherPx}
              onCommit={(v) => photoProActions.setPathFeatherPx(v)}
              className="h-[20px] w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
            />

            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  { id: "nonzero", label: "標準" },
                  { id: "evenodd", label: "中抜き" },
                ] as const
              ).map((rule) => (
                <button
                  key={rule.id}
                  type="button"
                  aria-pressed={proState.pathFillRule === rule.id}
                  onClick={() => photoProActions.setPathFillRule(rule.id)}
                  className={`rounded-[2px] px-1.5 py-0 text-[10px] ${
                    proState.pathFillRule === rule.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {rule.label}
                </button>
              ))}
            </div>

            {proState.draftLasso && (
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  頂点 {proState.draftLasso.points.length}点
                </span>
                {proState.draftLasso.mode === "polygonal" &&
                  proState.draftLasso.points.length >= 3 && (
                    <button
                      type="button"
                      onClick={() => photoProActions.commitPolygonalLasso()}
                      className="flex h-[20px] items-center gap-0.5 rounded-[2px] bg-[var(--accent-focus)] px-1.5 text-[10px] font-medium text-[var(--accent-on-solid)]"
                    >
                      <Check className="h-2.5 w-2.5" />
                      <span>確定</span>
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => photoProActions.cancelDraftPath()}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>取消</span>
                </button>
              </div>
            )}

            {proState.committedLasso && project && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    photoProActions.convertCommittedPathToSelectionMask(
                      project.canvas.width,
                      project.canvas.height,
                    )
                  }
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] text-[var(--text-primary)]"
                >
                  <Scissors className="h-2.5 w-2.5" />
                  <span>選択範囲へ変換</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.clearVectorPaths()}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>クリア</span>
                </button>
              </div>
            )}

            {!proState.draftLasso && !proState.committedLasso && (
              <span className="hidden text-[10px] text-[var(--text-muted)] lg:inline">
                {activeTool === "lasso"
                  ? "ドラッグで自由な輪郭を描画して選択"
                  : "頂点クリックで直線選択・Enter / 始点クリックで確定"}
              </span>
            )}
          </div>
        ) : activeTool === "magic_wand" ? (
          <div
            data-testid="magic-wand-option-controls"
            className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
          >
            <span
              className={`rounded-[2px] border px-1.5 py-0 text-[10px] font-medium ${
                activeMagicWand.enabled
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
              }`}
            >
              {activeMagicWand.enabled ? "適用中" : "待機中"}
            </span>
            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">許容値</span>
              <input
                type="range"
                aria-label="マジックワンド許容値"
                min={0}
                max={255}
                value={magicWandToleranceDisplay}
                {...sliderDrafts.bindRange(
                  "opt.magicWand.tolerance",
                  activeMagicWand.tolerance,
                  undefined,
                  (val) => photoProActions.patchMagicWand({ tolerance: val }, projectIdRef.current),
                )}
                className="st-range w-16"
              />
              <span className="w-6 text-right text-[var(--text-primary)]">
                {magicWandToleranceDisplay}
              </span>
            </label>
            <label className="flex cursor-pointer items-center gap-1 text-[10px]">
              <input
                type="checkbox"
                aria-label="隣接ピクセルのみ"
                checked={activeMagicWand.contiguous}
                onChange={(e) =>
                  photoProActions.patchMagicWand(
                    { contiguous: e.target.checked },
                    project?.id ?? null,
                  )
                }
                className="h-3 w-3 accent-[var(--accent-focus)]"
              />
              <span className="text-[var(--text-secondary)]">隣接のみ</span>
            </label>
            <span className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums">
              <span
                className="inline-block h-2.5 w-2.5 rounded-[1px] border border-[var(--border-default)]"
                style={{ backgroundColor: activeMagicWand.targetColorHex }}
              />
              {activeMagicWand.targetColorHex}
            </span>
            {magicWandHasNonDefault && (
              <button
                type="button"
                onClick={() => photoProActions.resetMagicWand(project?.id ?? null)}
                className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                <span>リセット</span>
              </button>
            )}
            <span className="hidden text-[10px] text-[var(--text-muted)] xl:inline">
              写真をクリックして背景色・開始点を指定
            </span>
          </div>
        ) : activeTool === "healing" ? (
          <div
            data-testid="healing-option-controls"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 sm:flex-nowrap"
          >
            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">半径</span>
              <input
                type="range"
                aria-label="スポット修復半径"
                min={2}
                max={120}
                value={brushRadiusDisplay}
                {...sliderDrafts.bindRange(
                  "opt.healing.radius",
                  proState.brushRadiusPx,
                  undefined,
                  (val) => photoProActions.setBrushSettings({ radiusPx: val }),
                )}
                className="st-range w-14"
              />
              <span className="w-8 text-right text-[var(--text-primary)]">
                {brushRadiusDisplay}px
              </span>
              <span
                title="[ キーで縮小 / ] キーで拡大 (Shift 併用で大きく変更)"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 font-mono text-[10px] text-[var(--text-muted)]"
              >
                [ / ]
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">不透明度</span>
              <input
                type="range"
                aria-label="スポット修復不透明度"
                min={5}
                max={100}
                value={brushOpacityPctDisplay}
                {...sliderDrafts.bindRange(
                  "opt.healing.opacity",
                  Math.round(proState.brushOpacity * 100),
                  undefined,
                  (val) => photoProActions.setBrushSettings({ opacity: val / 100 }),
                )}
                className="st-range w-14"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {brushOpacityPctDisplay}%
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">硬さ</span>
              <input
                type="range"
                aria-label="スポット修復ハードネス"
                min={0}
                max={100}
                value={brushHardnessPctDisplay}
                {...sliderDrafts.bindRange(
                  "opt.healing.hardness",
                  Math.round(proState.brushHardness * 100),
                  undefined,
                  (val) => photoProActions.setBrushSettings({ hardness: val / 100 }),
                )}
                className="st-range w-12"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {brushHardnessPctDisplay}%
              </span>
            </label>

            {proState.healingPatches.length > 0 ? (
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  修復 {proState.healingPatches.length}件
                </span>
                <button
                  type="button"
                  onClick={() => photoProActions.undoHealingPatch()}
                  title="直前のスポット修復を取り消す"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Undo2 className="h-2.5 w-2.5" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.clearHealingPatches()}
                  title="全スポット修復を消去"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>消去</span>
                </button>
              </div>
            ) : (
              <span className="hidden text-[10px] text-[var(--text-muted)] lg:inline">
                ドラッグでゴミ・シミを周囲質感へなじませて非破壊消去
              </span>
            )}
          </div>
        ) : activeTool === "clone" ? (
          <div
            data-testid="clone-option-controls"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 sm:flex-nowrap"
          >
            <span
              data-testid="clone-source-status"
              className={`flex h-[20px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] tabular-nums ${
                proState.cloneSource
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
              }`}
            >
              <Crosshair className="h-2.5 w-2.5" />
              <span>
                {proState.cloneSource
                  ? `参照元 X:${Math.round(proState.cloneSource.x)} Y:${Math.round(proState.cloneSource.y)}`
                  : "Alt+クリックで参照元を指定"}
              </span>
            </span>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">半径</span>
              <input
                type="range"
                aria-label="コピースタンプ半径"
                min={2}
                max={120}
                value={brushRadiusDisplay}
                {...sliderDrafts.bindRange(
                  "opt.clone.radius",
                  proState.brushRadiusPx,
                  undefined,
                  (val) => photoProActions.setBrushSettings({ radiusPx: val }),
                )}
                className="st-range w-14"
              />
              <span className="w-8 text-right text-[var(--text-primary)]">
                {brushRadiusDisplay}px
              </span>
              <span
                title="[ キーで縮小 / ] キーで拡大 (Shift 併用で大きく変更)"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 font-mono text-[10px] text-[var(--text-muted)]"
              >
                [ / ]
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">不透明度</span>
              <input
                type="range"
                aria-label="コピースタンプ不透明度"
                min={5}
                max={100}
                value={brushOpacityPctDisplay}
                {...sliderDrafts.bindRange(
                  "opt.clone.opacity",
                  Math.round(proState.brushOpacity * 100),
                  undefined,
                  (val) => photoProActions.setBrushSettings({ opacity: val / 100 }),
                )}
                className="st-range w-14"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {brushOpacityPctDisplay}%
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">硬さ</span>
              <input
                type="range"
                aria-label="コピースタンプハードネス"
                min={0}
                max={100}
                value={brushHardnessPctDisplay}
                {...sliderDrafts.bindRange(
                  "opt.clone.hardness",
                  Math.round(proState.brushHardness * 100),
                  undefined,
                  (val) => photoProActions.setBrushSettings({ hardness: val / 100 }),
                )}
                className="st-range w-12"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {brushHardnessPctDisplay}%
              </span>
            </label>

            {proState.cloneStrokes.length > 0 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => photoProActions.undoCloneStroke()}
                  title="直前のスタンプ転写を取り消す"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Undo2 className="h-2.5 w-2.5" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.clearCloneStrokes()}
                  title="全スタンプ転写を消去"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>消去</span>
                </button>
              </div>
            )}
          </div>
        ) : activeTool === "pen" ? (
          <div
            data-testid="pen-option-controls"
            className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
          >
            <OptionBarIntegerInput
              ariaLabel="ペンパスフェザー (px)"
              labelPrefix="フェザー"
              labelSuffix="px"
              min={0}
              max={100}
              value={proState.pathFeatherPx}
              onCommit={(v) => photoProActions.setPathFeatherPx(v)}
              className="h-[20px] w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
            />

            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  { id: "nonzero", label: "標準" },
                  { id: "evenodd", label: "中抜き" },
                ] as const
              ).map((rule) => (
                <button
                  key={rule.id}
                  type="button"
                  aria-pressed={proState.pathFillRule === rule.id}
                  onClick={() => photoProActions.setPathFillRule(rule.id)}
                  className={`rounded-[2px] px-1.5 py-0 text-[10px] ${
                    proState.pathFillRule === rule.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {rule.label}
                </button>
              ))}
            </div>

            {proState.draftPenPath ? (
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  アンカー {proState.draftPenPath.anchors.length}点
                </span>
                <button
                  type="button"
                  disabled={proState.draftPenPath.anchors.length < 3}
                  onClick={() => photoProActions.commitPenPath()}
                  className="border border-transparent flex h-[20px] items-center gap-0.5 rounded-[2px] bg-[var(--accent-focus)] px-1.5 text-[10px] font-medium text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Check className="h-2.5 w-2.5" />
                  <span>パス確定</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.cancelDraftPath()}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>取消</span>
                </button>
              </div>
            ) : proState.committedPenPath && project ? (
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  確定パス {proState.committedPenPath.anchors.length}点
                </span>
                <button
                  type="button"
                  onClick={() =>
                    photoProActions.convertCommittedPathToSelectionMask(
                      project.canvas.width,
                      project.canvas.height,
                    )
                  }
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] text-[var(--text-primary)]"
                >
                  <Scissors className="h-2.5 w-2.5" />
                  <span>選択範囲へ変換</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.clearVectorPaths()}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>クリア</span>
                </button>
              </div>
            ) : (
              <span className="hidden text-[10px] text-[var(--text-muted)] lg:inline">
                クリックでアンカー追加・ドラッグで曲線・Enter / 始点クリックで確定
              </span>
            )}
          </div>
        ) : activeTool === "brush" || activeTool === "mask" ? (
          <div
            data-testid="brush-option-controls"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 sm:flex-nowrap"
          >
            {activeTool === "brush" ? (
              <label className="flex items-center gap-1 text-[10px]">
                <span className="text-[var(--text-muted)]">色</span>
                <input
                  type="color"
                  aria-label="ブラシ色"
                  value={normalizeOptionBarColorHex(proState.foregroundHex, "#e6e8ec")}
                  onChange={(e) => photoProActions.setForegroundHex(e.target.value)}
                  className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                />
                <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                  {proState.foregroundHex}
                </span>
              </label>
            ) : (
              <div className="flex items-center gap-1">
                <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
                  <button
                    type="button"
                    aria-pressed={proState.maskMode === "mask_hide"}
                    onClick={() => photoProActions.setMaskMode("mask_hide")}
                    title="塗った箇所を対象レイヤーから隠す (X キーで白黒切替)"
                    className={`rounded-[2px] px-1.5 py-0 text-[10px] ${
                      proState.maskMode === "mask_hide"
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    隠す (黒)
                  </button>
                  <button
                    type="button"
                    aria-pressed={proState.maskMode === "mask_reveal"}
                    onClick={() => photoProActions.setMaskMode("mask_reveal")}
                    title="隠した箇所を元へ塗り戻す (X キーで白黒切替)"
                    className={`rounded-[2px] px-1.5 py-0 text-[10px] ${
                      proState.maskMode === "mask_reveal"
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    表示 (白)
                  </button>
                </div>
                {(() => {
                  const targetMaskLayerId = studio.selectedLayerId;
                  const maskOpt = targetMaskLayerId
                    ? (proState.layerMaskOptions[targetMaskLayerId] ??
                      DEFAULT_LAYER_MASK_DISPLAY_STATE)
                    : DEFAULT_LAYER_MASK_DISPLAY_STATE;
                  const hasLayerMask = Boolean(
                    targetMaskLayerId &&
                      proState.strokes.some(
                        (s) =>
                          s.layerId === targetMaskLayerId &&
                          (s.mode === "mask_hide" || s.mode === "mask_reveal"),
                      ),
                  );
                  return (
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        data-testid="mask-disable-toggle-btn"
                        disabled={!hasLayerMask}
                        aria-pressed={maskOpt.disabled}
                        onClick={() =>
                          targetMaskLayerId &&
                          photoProActions.toggleLayerMaskDisabled(targetMaskLayerId)
                        }
                        title="マスクを一時無効にして元の絵と比較 (レイヤー行のマスク印クリックでも切替)"
                        className={`flex h-[20px] items-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          maskOpt.disabled
                            ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        一時無効
                      </button>
                      <button
                        type="button"
                        data-testid="mask-invert-toggle-btn"
                        disabled={!hasLayerMask}
                        aria-pressed={maskOpt.inverted}
                        onClick={() =>
                          targetMaskLayerId &&
                          photoProActions.toggleLayerMaskInverted(targetMaskLayerId)
                        }
                        title="マスクの隠す側と残す側を反転"
                        className={`flex h-[20px] items-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          maskOpt.inverted
                            ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        反転
                      </button>
                      <button
                        type="button"
                        data-testid="mask-rubylith-toggle-btn"
                        disabled={!hasLayerMask}
                        aria-pressed={maskOpt.overlayRubylith}
                        onClick={() =>
                          targetMaskLayerId &&
                          photoProActions.toggleLayerMaskRubylith(targetMaskLayerId)
                        }
                        title="隠れているマスク範囲を赤い半透明で重ね点検 (\\ キー)"
                        className={`flex h-[20px] items-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          maskOpt.overlayRubylith
                            ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        赤表示
                      </button>
                    </div>
                  );
                })()}
              </div>
            )}

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">半径</span>
              <input
                type="range"
                aria-label="ブラシ半径"
                min={2}
                max={120}
                value={brushRadiusDisplay}
                {...sliderDrafts.bindRange(
                  "opt.brush.radius",
                  proState.brushRadiusPx,
                  undefined,
                  (val) => photoProActions.setBrushSettings({ radiusPx: val }),
                )}
                className="st-range w-14"
              />
              <span className="w-8 text-right text-[var(--text-primary)]">
                {brushRadiusDisplay}px
              </span>
              <span
                data-testid="brush-size-shortcut-hint"
                title="[ キーで縮小 / ] キーで拡大 (Shift 併用で大きく変更)"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 font-mono text-[10px] text-[var(--text-muted)]"
              >
                [ / ]
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">不透明度</span>
              <input
                type="range"
                aria-label="ブラシ不透明度"
                min={5}
                max={100}
                value={brushOpacityPctDisplay}
                {...sliderDrafts.bindRange(
                  "opt.brush.opacity",
                  Math.round(proState.brushOpacity * 100),
                  undefined,
                  (val) => photoProActions.setBrushSettings({ opacity: val / 100 }),
                )}
                className="st-range w-14"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {brushOpacityPctDisplay}%
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">硬さ</span>
              <input
                type="range"
                aria-label="ブラシハードネス"
                min={0}
                max={100}
                value={brushHardnessPctDisplay}
                {...sliderDrafts.bindRange(
                  "opt.brush.hardness",
                  Math.round(proState.brushHardness * 100),
                  undefined,
                  (val) => photoProActions.setBrushSettings({ hardness: val / 100 }),
                )}
                className="st-range w-12"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {brushHardnessPctDisplay}%
              </span>
            </label>

            {proState.selection && project && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    void executeInvertSelection(studio, project.canvas.width, project.canvas.height)
                  }
                  title="選択範囲を反転 (Cmd/Ctrl+Shift+I)"
                  className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] ${
                    isSelectionInverted
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Contrast className="h-2.5 w-2.5" />
                  <span>{isSelectionInverted ? "選択反転中" : "選択反転"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void executeClearSelection(studio)}
                  title="選択解除 (Cmd/Ctrl+D)"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>解除</span>
                </button>
              </div>
            )}

            {proState.strokes.length > 0 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => photoProActions.undoBrushStroke()}
                  title="直前のストロークを取り消す"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Undo2 className="h-2.5 w-2.5" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.clearBrushStrokes()}
                  title="全ストロークを消去"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>消去</span>
                </button>
              </div>
            )}
          </div>
        ) : activeTool === "text" ? (
          <div
            data-testid="text-option-controls"
            className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap"
          >
            <input
              type="text"
              aria-label="テキスト内容"
              value={proState.textDraft.text}
              onChange={(e) => photoProActions.setTextDraft({ text: e.target.value })}
              placeholder="表示するテキスト"
              className="h-[20px] w-32 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            />
            <OptionBarIntegerInput
              ariaLabel="フォントサイズ"
              labelPrefix="サイズ"
              min={12}
              max={320}
              value={proState.textDraft.fontSize ?? 64}
              onCommit={(v) => photoProActions.setTextDraft({ fontSize: v })}
              className="h-[20px] w-12 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
            />
            <input
              type="color"
              aria-label="文字色"
              value={normalizeOptionBarColorHex(proState.textDraft.colorHex, "#f4f6fa")}
              onChange={(e) => photoProActions.setTextDraft({ colorHex: e.target.value })}
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
            />
            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {TEXT_ALIGN_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={proState.textDraft.align === opt.id}
                  onClick={() => photoProActions.setTextDraft({ align: opt.id })}
                  className={`rounded-[2px] px-1 text-[10px] ${
                    proState.textDraft.align === opt.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() =>
                void executeAddTextLayer(
                  studio,
                  proState.textDraft.text.trim() || "新規タイトルテキスト",
                  proState.textDraft,
                )
              }
              className="flex h-[20px] items-center gap-1 rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] hover:ring-1 hover:ring-inset hover:ring-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
            >
              <Plus className="h-3 w-3" />
              <span>テキストレイヤーを追加</span>
            </button>
          </div>
        ) : activeTool === "shape" ? (
          <div
            data-testid="shape-option-controls"
            className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap"
          >
            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {SHAPE_KIND_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={proState.shapeDraft.kind === opt.id}
                  onClick={() => photoProActions.setShapeDraft({ kind: opt.id })}
                  className={`rounded-[2px] px-1.5 text-[10px] ${
                    proState.shapeDraft.kind === opt.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1 text-[10px]">
              <span className="text-[var(--text-muted)]">塗り</span>
              <input
                type="color"
                aria-label="シェイプ塗り色"
                value={normalizeOptionBarColorHex(proState.shapeDraft.fillHex, "#4b8df8")}
                onChange={(e) => photoProActions.setShapeDraft({ fillHex: e.target.value })}
                className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
              />
            </label>
            <label className="flex items-center gap-1 text-[10px]">
              <span className="text-[var(--text-muted)]">枠線</span>
              <input
                type="color"
                aria-label="シェイプ枠線色"
                value={normalizeOptionBarColorHex(proState.shapeDraft.strokeHex, "#e6e8ec")}
                onChange={(e) => photoProActions.setShapeDraft({ strokeHex: e.target.value })}
                className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                const label =
                  SHAPE_KIND_OPTIONS.find((item) => item.id === proState.shapeDraft.kind)?.label ??
                  "シェイプ";
                void executeAddShapeLayer(studio, `${label}シェイプ`, proState.shapeDraft);
              }}
              className="flex h-[20px] items-center gap-1 rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] hover:ring-1 hover:ring-inset hover:ring-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
            >
              <Plus className="h-3 w-3" />
              <span>シェイプを追加</span>
            </button>
          </div>
        ) : (
          <div
            data-testid="transform-option-controls"
            className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
          >
            {selectedLayer && selectedTransform ? (
              <>
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  X:{Math.round(selectedTransform.offsetX ?? 0)} Y:
                  {Math.round(selectedTransform.offsetY ?? 0)} ·{" "}
                  {Math.round((selectedTransform.scaleX ?? 1) * 100)}%×
                  {Math.round((selectedTransform.scaleY ?? 1) * 100)}% ·{" "}
                  {Math.round(selectedTransform.rotationDeg ?? 0)}°
                </span>
                <button
                  type="button"
                  data-testid="quick-reset-transform-button"
                  aria-label="自由変形をリセット"
                  disabled={selectedLayer.locked || isTransformDefault}
                  title={
                    selectedLayer.locked
                      ? "ロック中のレイヤーは変形リセットできません"
                      : "選択レイヤーの位置・拡大縮小・回転を初期化"
                  }
                  onClick={() =>
                    void executeSetLayerTransform(
                      studio,
                      selectedLayer,
                      createResetLayerTransform(),
                    )
                  }
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  <span>変形リセット</span>
                </button>
                <span className="hidden text-[10px] text-[var(--text-muted)] xl:inline">
                  Shift: 縦横比固定 / 15°回転
                </span>
              </>
            ) : (
              <span
                data-testid="photo-option-bar-canvas-summary"
                className="truncate text-[var(--text-muted)]"
              >
                {project
                  ? `${project.canvas.width} × ${project.canvas.height} px · 32bit 高精度 非破壊合成`
                  : "プロジェクト待機中"}
              </span>
            )}
            {proState.selection && project && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="invert-selection-button"
                  aria-label="選択範囲を反転"
                  aria-pressed={isSelectionInverted}
                  title="選択範囲を反転 (Cmd/Ctrl+Shift+I)"
                  onClick={() =>
                    void executeInvertSelection(studio, project.canvas.width, project.canvas.height)
                  }
                  className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] ${
                    isSelectionInverted
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Contrast className="h-2.5 w-2.5" />
                  <span>{isSelectionInverted ? "反転中" : "選択反転"}</span>
                </button>
                <button
                  type="button"
                  data-testid="clear-selection-button"
                  title="選択解除 (Cmd/Ctrl+D)"
                  onClick={() => void executeClearSelection(studio)}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>選択解除</span>
                </button>
              </div>
            )}
            {proState.sampledColor && (
              <span className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-[1px] border border-[var(--border-default)]"
                  style={{ backgroundColor: proState.sampledColor.hex }}
                />
                {proState.sampledColor.hex}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="relative flex w-full shrink-0 flex-wrap items-center justify-end gap-1 overflow-visible sm:w-auto sm:flex-nowrap sm:justify-start">
        <button
          type="button"
          data-testid="photo-canvas-size-button"
          onClick={() => setCanvasSizeOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={canvasSizeOpen}
          title="キャンバスサイズ・余白変更（9点基準アンカー・SNSサイズ変換）"
          className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] ${
            canvasSizeOpen
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Maximize2 className="h-3 w-3 shrink-0" strokeWidth={1.6} />
          <span className="hidden sm:inline">キャンバスサイズ</span>
          <span className="sm:hidden">サイズ</span>
        </button>

        <AlignDistributePopover
          studio={studio}
          project={project}
          selectedLayer={selectedLayer}
          initialOpen={initialGuidesPopoverOpen}
        />

        <button
          type="button"
          onClick={() => studio.setShowRulers(!studio.showRulers)}
          aria-pressed={studio.showRulers}
          title="ルーラー表示切替"
          className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] ${
            studio.showRulers
              ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <Ruler className="h-3 w-3 shrink-0" strokeWidth={1.6} />
          <span className="hidden sm:inline">ルーラー</span>
        </button>

        <button
          type="button"
          data-testid="photo-split-compare-toggle"
          data-split-mode={effectiveSplitMode}
          onClick={handleCycleSplitCompareMode}
          aria-pressed={isSplitCompareActive}
          aria-label={`前後比較・比較カーテン切替 (${splitModeMeta.label})`}
          title="前後比較・比較カーテン切替（オフ → 左右分割 → 上下分割 / \ キー長押しで一時比較）"
          className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] ${
            isSplitCompareActive
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          {effectiveSplitMode === "horizontal" ? (
            <Rows2 className="h-3 w-3 shrink-0" strokeWidth={1.6} />
          ) : effectiveSplitMode === "vertical" ? (
            <Columns2 className="h-3 w-3 shrink-0" strokeWidth={1.6} />
          ) : (
            <Eye className="h-3 w-3 shrink-0" strokeWidth={1.6} />
          )}
          <span>{splitModeMeta.buttonLabel}</span>
        </button>
      </div>

      <CanvasSizeModal
        open={canvasSizeOpen}
        studio={studio}
        project={project}
        onClose={() => setCanvasSizeOpen(false)}
      />
    </div>
  );
}
