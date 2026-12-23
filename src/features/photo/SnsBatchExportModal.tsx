import {
  Archive,
  CheckCircle2,
  Download,
  FileImage,
  LayoutGrid,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import { renderPhotoProToCanvas } from "./photoProRenderer";
import {
  getPhotoProState,
  type PhotoProState,
  resolveProjectHslMixer,
  resolveProjectLevels,
  resolveProjectSmartFilters,
  usePhotoProState,
} from "./photoProStore";
import {
  buildSnsVariantFilename,
  buildZipArchive,
  clampSnsBlurRadius,
  clampSnsFocal,
  computeSnsVariantLayout,
  createDefaultSnsVariants,
  DEFAULT_SNS_BACKGROUND_HEX,
  formatSnsAspectLabel,
  getSnsFitModeMeta,
  loadCustomSnsVariants,
  removeCustomSnsVariant,
  renderSnsVariantToCanvas,
  SNS_FIT_MODE_OPTIONS,
  SNS_SOLID_FILL_SWATCHES,
  type SnsBatchDeliveryMode,
  type SnsExportImageFormat,
  type SnsFitMode,
  type SnsRgbaBuffer,
  type SnsVariantConfig,
  sanitizeSnsBaseName,
  saveCustomSnsVariants,
  snsFormatMimeType,
  validateAndCreateCustomSnsVariant,
} from "./snsBatchExportEngine";

export interface SnsBatchExportedFile {
  readonly name: string;
  readonly variantId: string;
  readonly labelJa: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
}

export interface SnsBatchExportResult {
  readonly format: SnsExportImageFormat;
  readonly quality: number;
  readonly deliveryMode: SnsBatchDeliveryMode;
  readonly archiveFileName: string | null;
  readonly zipBytes: Uint8Array | null;
  readonly files: readonly SnsBatchExportedFile[];
  readonly totalBytes: number;
}

export interface SnsBatchExportModalProps {
  open: boolean;
  studio: StudioStateController;
  onClose: () => void;
  initialFormat?: SnsExportImageFormat;
  initialQuality?: number;
  initialVariants?: readonly SnsVariantConfig[];
  sourceBufferOverride?: SnsRgbaBuffer | null;
  onBatchExportComplete?: (result: SnsBatchExportResult) => void;
}

function hashRgbaFast(data: Uint8ClampedArray): string {
  let h = 2166136261;
  const step = Math.max(1, Math.floor(data.length / 4096));
  for (let i = 0; i < data.length; i += step) {
    h ^= data[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function capturePhotoCompositeRgba(
  studio: StudioStateController,
  proState: PhotoProState,
  maxEdge: number | null,
): SnsRgbaBuffer | null {
  const project = studio.project;
  if (!project || typeof document === "undefined") {
    return null;
  }

  const docW = Math.max(1, Math.round(project.canvas.width || 1920));
  const docH = Math.max(1, Math.round(project.canvas.height || 1080));
  let targetW = docW;
  let targetH = docH;
  if (maxEdge && maxEdge > 0) {
    const scale = Math.min(1, maxEdge / Math.max(docW, docH));
    targetW = Math.max(64, Math.round(docW * scale));
    targetH = Math.max(64, Math.round(docH * scale));
  }

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;

  const activeLevels = resolveProjectLevels(proState, project.id);
  const activeHslMixer = resolveProjectHslMixer(proState, project.id);
  const activeSmartFilters = resolveProjectSmartFilters(proState, project.id);

  // In Tauri mode, if the viewport already loaded the Rust composite preview image, reuse it
  const existingTauriPreview =
    studio.clientMode === "tauri"
      ? (document.querySelector<HTMLImageElement>('[data-testid="photo-tauri-preview-img"]') ??
        null)
      : null;

  renderPhotoProToCanvas(canvas, project, studio.loadedImages, {
    bypassAdjustment: false,
    toneCurve: proState.toneCurve,
    levels: activeLevels,
    hslMixer: activeHslMixer,
    smartFilters: activeSmartFilters,
    activeLayerId: studio.selectedLayerId,
    strokes: proState.strokes,
    healingPatches: proState.healingPatches,
    cloneStrokes: proState.cloneStrokes,
    isTauriMode: studio.clientMode === "tauri",
    tauriPreviewImage: existingTauriPreview,
  });

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return {
      width: imgData.width,
      height: imgData.height,
      data: new Uint8ClampedArray(imgData.data),
    };
  } catch {
    return null;
  }
}

async function encodeCanvasToBytes(
  canvas: HTMLCanvasElement,
  format: SnsExportImageFormat,
  qualityPct: number,
): Promise<Uint8Array> {
  const mime = snsFormatMimeType(format);
  const qualityArg = format === "png" ? undefined : Math.max(0.1, Math.min(1, qualityPct / 100));

  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob((result) => resolve(result), mime, qualityArg);
    } catch {
      resolve(null);
    }
  });
  if (blob) {
    const buffer = await blob.arrayBuffer();
    return new Uint8Array(buffer);
  }

  // Fallback via data URL if toBlob is unavailable in a given environment
  const dataUrl = canvas.toDataURL(mime, qualityArg);
  const commaIdx = dataUrl.indexOf(",");
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = fileName;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 1500);
  }
}

interface SnsVariantPreviewCardProps {
  variant: SnsVariantConfig;
  sourceBuffer: SnsRgbaBuffer | null;
  baseFileName: string;
  format: SnsExportImageFormat;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onUpdate: (variantId: string, patch: Partial<SnsVariantConfig>) => void;
}

function SnsVariantPreviewCard({
  variant,
  sourceBuffer,
  baseFileName,
  format,
  disabled,
  sliderDrafts,
  onUpdate,
}: SnsVariantPreviewCardProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [canvasHash, setCanvasHash] = useState<string>("");

  const aspectLabel = useMemo(
    () => formatSnsAspectLabel(variant.width, variant.height),
    [variant.height, variant.width],
  );

  const layoutInfo = useMemo(() => {
    const sw = sourceBuffer?.width ?? 1920;
    const sh = sourceBuffer?.height ?? 1080;
    return computeSnsVariantLayout(sw, sh, variant.width, variant.height, variant);
  }, [sourceBuffer?.height, sourceBuffer?.width, variant]);

  const previewFileName = useMemo(
    () => buildSnsVariantFilename(baseFileName, variant, format),
    [baseFileName, format, variant],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !sourceBuffer) return;
    const rendered = renderSnsVariantToCanvas(canvas, sourceBuffer, variant, {
      previewMaxEdge: 320,
    });
    if (rendered) {
      setCanvasHash(hashRgbaFast(rendered.data));
    }
  }, [sourceBuffer, variant]);

  const fitMeta = getSnsFitModeMeta(variant.fitMode);
  const focalXPct = Math.round(
    sliderDrafts.getValue(`focalX:${variant.id}`, clampSnsFocal(variant.focalX) * 100),
  );
  const focalYPct = Math.round(
    sliderDrafts.getValue(`focalY:${variant.id}`, clampSnsFocal(variant.focalY) * 100),
  );
  const blurRadiusValue = clampSnsBlurRadius(
    sliderDrafts.getValue(`blur:${variant.id}`, variant.blurRadiusPx),
  );
  const focalXBinding = disabled
    ? undefined
    : sliderDrafts.bindRange(
        `focalX:${variant.id}`,
        Math.round(clampSnsFocal(variant.focalX) * 100),
        undefined,
        (nextPct) => onUpdate(variant.id, { focalX: nextPct / 100 }),
      );
  const focalYBinding = disabled
    ? undefined
    : sliderDrafts.bindRange(
        `focalY:${variant.id}`,
        Math.round(clampSnsFocal(variant.focalY) * 100),
        undefined,
        (nextPct) => onUpdate(variant.id, { focalY: nextPct / 100 }),
      );
  const blurBinding = disabled
    ? undefined
    : sliderDrafts.bindRange(`blur:${variant.id}`, variant.blurRadiusPx, undefined, (nextBlur) =>
        onUpdate(variant.id, { blurRadiusPx: clampSnsBlurRadius(nextBlur) }),
      );

  return (
    <article
      data-testid="sns-preview-card"
      data-sns-card-id={variant.id}
      data-sns-card-fit={variant.fitMode}
      className="flex min-w-0 flex-col rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 shadow-sm"
    >
      {/* Card Header */}
      <div className="mb-2 flex items-start justify-between gap-1.5">
        <div className="min-w-0">
          <div className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
            {variant.labelJa}
          </div>
          <div
            title={previewFileName}
            className="truncate font-mono text-[10px] text-[var(--text-muted)]"
          >
            {previewFileName}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-0.5 tabular-nums">
          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-primary)]">
            {aspectLabel}
          </span>
          <span className="text-[10px] text-[var(--text-secondary)]">
            {variant.width}×{variant.height}
          </span>
        </div>
      </div>

      {/* Real-Pixel Preview Stage (true aspect ratio) */}
      <div className="checkerboard-bg relative mb-2.5 flex h-[154px] w-full items-center justify-center overflow-hidden rounded-[3px] border border-[var(--border-subtle)] p-2">
        <canvas
          ref={canvasRef}
          data-testid={`sns-preview-canvas-${variant.id}`}
          data-sns-preview-canvas={variant.id}
          data-fit-mode={variant.fitMode}
          data-focal-x={variant.focalX.toFixed(2)}
          data-focal-y={variant.focalY.toFixed(2)}
          data-canvas-hash={canvasHash}
          aria-label={`${variant.labelJa} (${variant.width}×${variant.height}) 実ピクセルプレビュー`}
          className="max-h-full max-w-full rounded-[2px] shadow-[0_2px_10px_rgba(0,0,0,0.55)] ring-1 ring-[var(--border-default)]"
          style={{
            aspectRatio: `${variant.width} / ${variant.height}`,
          }}
        />
        <span className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--canvas-hud-fg)] tabular-nums">
          {fitMeta.shortLabelJa}
          {variant.fitMode === "cover_crop" && layoutInfo.isCropped
            ? ` · 表示 ${layoutInfo.visibleAreaPct}%`
            : ""}
        </span>
      </div>

      {/* Per-Card Reframe Controls */}
      <div className="space-y-2">
        <label className="block space-y-1">
          <span className="text-[10px] font-medium text-[var(--text-secondary)]">収め方</span>
          <select
            aria-label={`${variant.labelJa} の収め方`}
            data-testid={`sns-card-fit-select-${variant.id}`}
            data-sns-card-fit-select={variant.id}
            disabled={disabled}
            value={variant.fitMode}
            onChange={(e) => {
              const nextMode = e.target.value as SnsFitMode;
              if (nextMode !== variant.fitMode) {
                onUpdate(variant.id, { fitMode: nextMode });
              }
            }}
            className="w-full rounded-[3px] border border-[var(--select-border)] px-2 py-1 text-[11px] font-medium outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            {SNS_FIT_MODE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.labelJa}
              </option>
            ))}
          </select>
        </label>

        {/* Focal Point Sliders */}
        <div className="grid grid-cols-2 gap-2">
          <label className="block space-y-0.5">
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-[var(--text-secondary)]">横位置</span>
              <span className="tabular-nums text-[var(--text-primary)]">{focalXPct}%</span>
            </div>
            <input
              type="range"
              disabled={disabled}
              aria-label={`${variant.labelJa} の横位置`}
              data-testid={`sns-card-focal-x-${variant.id}`}
              data-sns-card-focal-x={variant.id}
              min={0}
              max={100}
              step={1}
              value={focalXPct}
              {...focalXBinding}
              onChange={(e) => focalXBinding?.onChange(e)}
              className="st-range w-full disabled:cursor-not-allowed disabled:opacity-100"
            />
          </label>
          <label className="block space-y-0.5">
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-[var(--text-secondary)]">縦位置</span>
              <span className="tabular-nums text-[var(--text-primary)]">{focalYPct}%</span>
            </div>
            <input
              type="range"
              disabled={disabled}
              aria-label={`${variant.labelJa} の縦位置`}
              data-testid={`sns-card-focal-y-${variant.id}`}
              data-sns-card-focal-y={variant.id}
              min={0}
              max={100}
              step={1}
              value={focalYPct}
              {...focalYBinding}
              onChange={(e) => focalYBinding?.onChange(e)}
              className="st-range w-full disabled:cursor-not-allowed disabled:opacity-100"
            />
          </label>
        </div>

        {/* Mode-specific secondary control */}
        {variant.fitMode === "blur_fill" && (
          <label className="block space-y-0.5 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-[var(--text-secondary)]">背景ぼかし強さ</span>
              <span className="tabular-nums text-[var(--text-primary)]">{blurRadiusValue} px</span>
            </div>
            <input
              type="range"
              disabled={disabled}
              aria-label={`${variant.labelJa} の背景ぼかし強さ`}
              data-testid={`sns-card-blur-${variant.id}`}
              min={8}
              max={48}
              step={2}
              value={blurRadiusValue}
              {...blurBinding}
              onChange={(e) => blurBinding?.onChange(e)}
              className="st-range w-full disabled:cursor-not-allowed disabled:opacity-100"
            />
          </label>
        )}

        {variant.fitMode === "solid_fill" && (
          <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-1.5">
            <span className="text-[10px] text-[var(--text-secondary)]">余白色</span>
            <div className="flex items-center gap-1">
              {SNS_SOLID_FILL_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  disabled={disabled}
                  title={`余白色を ${hex} に設定`}
                  aria-label={`${variant.labelJa} の余白色 ${hex}`}
                  onClick={() => onUpdate(variant.id, { backgroundColor: hex })}
                  className={`h-4 w-4 rounded-[2px] border disabled:cursor-not-allowed disabled:opacity-100 ${
                    variant.backgroundColor.toUpperCase() === hex
                      ? "border-[var(--accent-focus)] ring-1 ring-[var(--accent-focus)]"
                      : "border-[var(--border-default)]"
                  }`}
                  style={{ backgroundColor: hex }}
                />
              ))}
              <input
                type="color"
                disabled={disabled}
                aria-label={`${variant.labelJa} の余白カラー選択`}
                data-testid={`sns-card-bg-${variant.id}`}
                value={variant.backgroundColor}
                onChange={(e) => onUpdate(variant.id, { backgroundColor: e.target.value })}
                className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-100"
              />
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

export function SnsBatchExportModal({
  open,
  studio,
  onClose,
  initialFormat = "png",
  initialQuality = 90,
  initialVariants,
  sourceBufferOverride,
  onBatchExportComplete,
}: SnsBatchExportModalProps) {
  const proState = usePhotoProState();
  const [variants, setVariants] = useState<SnsVariantConfig[]>(() =>
    initialVariants
      ? initialVariants.map((item) => ({ ...item }))
      : [...createDefaultSnsVariants(), ...loadCustomSnsVariants()],
  );
  const [format, setFormat] = useState<SnsExportImageFormat>(initialFormat);
  const [quality, setQuality] = useState<number>(initialQuality);
  const [deliveryMode, setDeliveryMode] = useState<SnsBatchDeliveryMode>("zip");
  const [baseFileName, setBaseFileName] = useState<string>(
    () => studio.project?.name || "shitateya_sns",
  );
  const [bulkSolidColor, setBulkSolidColor] = useState<string>(DEFAULT_SNS_BACKGROUND_HEX);

  // Custom size form state
  const [customFormOpen, setCustomFormOpen] = useState<boolean>(false);
  const [customLabel, setCustomLabel] = useState<string>("広告バナー横長");
  const [customWidth, setCustomWidth] = useState<number>(1200);
  const [customHeight, setCustomHeight] = useState<number>(628);
  const [customError, setCustomError] = useState<string | null>(null);

  // Source composite & export state
  const [previewSource, setPreviewSource] = useState<SnsRgbaBuffer | null>(
    sourceBufferOverride ?? null,
  );
  const [exporting, setExporting] = useState<boolean>(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const scopeEpochRef = useRef(0);
  const exportRunIdRef = useRef(0);
  const backdropMouseDownRef = useRef(false);
  const [exportProgressLabel, setExportProgressLabel] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<SnsBatchExportResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const sliderDrafts = useStudioRangeSliderDrafts();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
    };
  }, []);

  const activeScopeKey = `${open ? "open" : "closed"}:${studio.project?.id ?? ""}`;
  useEffect(() => {
    if (!activeScopeKey) return;
    scopeEpochRef.current += 1;
    exportingRef.current = false;
    setExporting(false);
    setExportProgressLabel(null);
    setLastResult(null);
    setErrorMessage(null);
    setCustomFormOpen(false);
    setCustomError(null);
    backdropGuardRef.current.reset();
    sliderDrafts.cancelActive();
    if (!open) return;
    setFormat(initialFormat);
    setQuality(initialQuality);
    setBaseFileName(studio.project?.name || "shitateya_sns");
  }, [activeScopeKey, initialFormat, initialQuality, open, studio.project?.name, sliderDrafts]);

  useEffect(() => {
    if (exporting) {
      sliderDrafts.cancelActive();
    }
  }, [exporting, sliderDrafts]);

  useEffect(() => {
    if (!open) return;
    if (sourceBufferOverride) {
      setPreviewSource(sourceBufferOverride);
      return;
    }
    const captured = capturePhotoCompositeRgba(studio, proState, 960);
    setPreviewSource(captured);
  }, [open, sourceBufferOverride, studio, proState]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const exportingRef = useRef(exporting);
  exportingRef.current = exporting;
  const customFormOpenRef = useRef(customFormOpen);
  customFormOpenRef.current = customFormOpen;

  const backdropGuardRef = useRef(
    createDualBackdropCloseGuard({
      isBusy: () => exportingRef.current,
      onClose: () => {
        if (!exportingRef.current) onCloseRef.current();
      },
      onInvalidateMouseRef: () => {
        backdropMouseDownRef.current = false;
      },
    }),
  );

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (exportingRef.current) return;
      if (blurFocusedTextEntryInModal(dialogRef.current)) return;
      if (customFormOpenRef.current) {
        setCustomFormOpen(false);
        setCustomError(null);
        return;
      }
      onCloseRef.current();
    });
  }, [open]);

  useEffect(() => {
    const guard = backdropGuardRef.current;
    return () => {
      guard.reset();
    };
  }, []);

  const enabledVariants = useMemo(() => variants.filter((variant) => variant.enabled), [variants]);

  const handleUpdateVariant = useCallback((variantId: string, patch: Partial<SnsVariantConfig>) => {
    setVariants((prev) =>
      prev.map((item) => (item.id === variantId ? { ...item, ...patch } : item)),
    );
  }, []);

  const handleToggleVariant = useCallback((variantId: string) => {
    setVariants((prev) =>
      prev.map((item) => (item.id === variantId ? { ...item, enabled: !item.enabled } : item)),
    );
  }, []);

  const handleRemoveCustomVariant = useCallback(
    (variantId: string) => {
      setVariants((prev) => {
        const next = removeCustomSnsVariant(prev, variantId);
        if (!initialVariants) {
          saveCustomSnsVariants(next);
        }
        return next;
      });
    },
    [initialVariants],
  );

  const handleAddCustomVariant = () => {
    if (exportingRef.current) return;
    const result = validateAndCreateCustomSnsVariant(
      customLabel,
      customWidth,
      customHeight,
      variants,
      { backgroundColor: bulkSolidColor },
    );
    if (!result.ok) {
      setCustomError(result.error);
      return;
    }
    const next = [...variants, result.variant];
    setVariants(next);
    if (!initialVariants) {
      saveCustomSnsVariants(next);
    }
    setCustomLabel("");
    setCustomError(null);
    setCustomFormOpen(false);
  };

  const handleBulkApplyFitMode = (mode: SnsFitMode) => {
    setVariants((prev) =>
      prev.map((item) =>
        item.enabled
          ? {
              ...item,
              fitMode: mode,
              ...(mode === "solid_fill" ? { backgroundColor: bulkSolidColor } : {}),
            }
          : item,
      ),
    );
  };

  const handleResetAllFocals = () => {
    setVariants((prev) => prev.map((item) => ({ ...item, focalX: 0.5, focalY: 0.5 })));
  };

  const handleSelectPresetGroup = (mode: "all" | "core5") => {
    const coreIds = new Set([
      "youtube_thumb",
      "instagram_feed",
      "stories_reels",
      "square_post",
      "x_ogp_card",
    ]);
    setVariants((prev) =>
      prev.map((item) => ({
        ...item,
        enabled: mode === "all" ? true : coreIds.has(item.id) || Boolean(item.isCustom),
      })),
    );
  };

  const handleRunBatchExport = async () => {
    if (exportingRef.current || enabledVariants.length === 0) return;
    const epoch = scopeEpochRef.current;
    const runId = exportRunIdRef.current + 1;
    exportRunIdRef.current = runId;
    const isCurrentRun = () =>
      mountedRef.current &&
      openRef.current &&
      scopeEpochRef.current === epoch &&
      exportRunIdRef.current === runId;

    exportingRef.current = true;
    setExporting(true);
    setErrorMessage(null);
    setLastResult(null);

    try {
      const fullSource =
        sourceBufferOverride ??
        capturePhotoCompositeRgba(studio, getPhotoProState(), null) ??
        previewSource;
      if (!fullSource) {
        throw new Error(
          "キャンバスの実ピクセルを取得できませんでした。プロジェクトを開き直してください。",
        );
      }

      const exportedFiles: SnsBatchExportedFile[] = [];
      let totalBytes = 0;

      for (let i = 0; i < enabledVariants.length; i += 1) {
        if (!isCurrentRun()) return;
        const variant = enabledVariants[i];
        setExportProgressLabel(
          `書き出し中 (${i + 1}/${enabledVariants.length}): ${variant.labelJa} (${variant.width}×${variant.height})`,
        );

        const canvas = document.createElement("canvas");
        renderSnsVariantToCanvas(canvas, fullSource, variant);
        const bytes = await encodeCanvasToBytes(canvas, format, quality);
        if (!isCurrentRun()) return;
        const name = buildSnsVariantFilename(baseFileName, variant, format);
        exportedFiles.push({
          name,
          variantId: variant.id,
          labelJa: variant.labelJa,
          width: variant.width,
          height: variant.height,
          bytes,
        });
        totalBytes += bytes.length;
      }

      if (!isCurrentRun()) return;
      const safeBase = sanitizeSnsBaseName(baseFileName);
      let archiveFileName: string | null = null;
      let zipBytes: Uint8Array | null = null;

      if (deliveryMode === "zip") {
        setExportProgressLabel("ZIP アーカイブを生成中...");
        zipBytes = buildZipArchive(
          exportedFiles.map((file) => ({
            name: file.name,
            bytes: file.bytes,
          })),
        );
        if (!isCurrentRun()) return;
        archiveFileName = `${safeBase}_sns_batch.zip`;
        const zipPayload = new Uint8Array(zipBytes.byteLength);
        zipPayload.set(zipBytes);
        triggerBrowserBlobDownload(
          new Blob([zipPayload.buffer], { type: "application/zip" }),
          archiveFileName,
        );
      } else {
        const mime = snsFormatMimeType(format);
        for (const file of exportedFiles) {
          if (!isCurrentRun()) return;
          const payload = new Uint8Array(file.bytes.byteLength);
          payload.set(file.bytes);
          triggerBrowserBlobDownload(new Blob([payload.buffer], { type: mime }), file.name);
        }
      }

      if (!isCurrentRun()) return;
      const result: SnsBatchExportResult = {
        format,
        quality,
        deliveryMode,
        archiveFileName,
        zipBytes,
        files: exportedFiles,
        totalBytes,
      };
      setLastResult(result);
      setExportProgressLabel(null);
      onBatchExportComplete?.(result);
    } catch (err) {
      if (isCurrentRun()) {
        setErrorMessage(
          err instanceof Error ? err.message : "SNS 一括書き出し中にエラーが発生しました。",
        );
        setExportProgressLabel(null);
      }
    } finally {
      if (isCurrentRun()) {
        exportingRef.current = false;
        setExporting(false);
      }
    }
  };

  if (!open) {
    return null;
  }

  const docWidth = studio.project?.canvas.width ?? previewSource?.width ?? 1920;
  const docHeight = studio.project?.canvas.height ?? previewSource?.height ?? 1080;
  const qualityDisplayValue = Math.round(sliderDrafts.getValue("quality", quality));
  const qualityBinding = exporting
    ? undefined
    : sliderDrafts.bindRange("quality", quality, undefined, (nextQ) => setQuality(nextQ));

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="SNS マルチサイズ一括展開・書き出しスタジオ"
      data-testid="sns-batch-export-modal"
      onPointerDown={(event) => {
        backdropGuardRef.current.pointerDown({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerUp={(event) => {
        backdropGuardRef.current.pointerUp({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerCancel={(event) => {
        backdropGuardRef.current.pointerCancel(event.pointerId);
      }}
      onMouseDown={(event) => {
        backdropMouseDownRef.current =
          event.button === 0 && event.target === event.currentTarget && !exporting;
        backdropGuardRef.current.mouseDown({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onMouseUp={(event) => {
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (
          startedOnBackdrop &&
          event.button === 0 &&
          event.target === event.currentTarget &&
          !exporting
        ) {
          backdropGuardRef.current.mouseUp({
            button: event.button,
            isBackdropTarget: event.target === event.currentTarget,
          });
        } else {
          backdropGuardRef.current.mouseUp({
            button: event.button,
            isBackdropTarget: false,
          });
        }
      }}
    >
      <div
        ref={dialogRef}
        data-testid="sns-batch-export-dialog"
        className="flex h-[min(90vh,780px)] max-h-[calc(100vh-24px)] w-full max-w-[1160px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-primary)] shadow-2xl"
      >
        {/* Modal Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <LayoutGrid className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.7} />
            <h2 className="m-0 truncate text-[13px] font-semibold text-[var(--text-primary)]">
              SNS マルチサイズ一括展開・書き出し
            </h2>
            <span className="hidden shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums sm:inline-block">
              元キャンバス {docWidth}×{docHeight}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span
              data-testid="sns-selected-count-badge"
              className="rounded-[2px] border border-[var(--accent-focus)]/40 bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] tabular-nums"
            >
              選択中 {enabledVariants.length} サイズ
            </span>
            <button
              type="button"
              data-testid="sns-batch-close-btn"
              aria-label="閉じる"
              disabled={exporting}
              onClick={() => {
                if (!exporting) onClose();
              }}
              className="flex h-6 w-6 items-center justify-center rounded-[3px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 2-Pane Main Body */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
          {/* Left Pane: Format, Target Checklist, Custom Size, Bulk Apply */}
          <aside
            data-testid="sns-batch-left-pane"
            className="flex max-h-[45%] w-full shrink-0 flex-col gap-3 overflow-y-auto border-b border-[var(--border-default)] bg-[var(--bg-panel)] p-3 lg:max-h-none lg:w-[308px] lg:border-r lg:border-b-0"
          >
            {/* Output Base Name & Format */}
            <div className="space-y-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <label className="block space-y-1">
                <span className="text-[10.5px] font-medium text-[var(--text-secondary)]">
                  出力ベースファイル名
                </span>
                <input
                  type="text"
                  disabled={exporting}
                  aria-label="出力ベースファイル名"
                  data-testid="sns-batch-basename-input"
                  value={baseFileName}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                  onChange={(e) => setBaseFileName(e.target.value)}
                  className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
              </label>

              <div className="space-y-1">
                <span className="text-[10.5px] font-medium text-[var(--text-secondary)]">
                  画像フォーマット
                </span>
                <div className="grid grid-cols-3 gap-1">
                  {(["png", "jpeg", "webp"] as SnsExportImageFormat[]).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      disabled={exporting}
                      data-testid={`sns-format-${fmt}`}
                      data-sns-format={fmt}
                      aria-pressed={format === fmt}
                      onClick={() => setFormat(fmt)}
                      className={`rounded-[3px] border py-1 text-[11px] font-semibold uppercase transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                        format === fmt
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {fmt}
                    </button>
                  ))}
                </div>
              </div>

              {(format === "jpeg" || format === "webp") && (
                <label className="block space-y-1 pt-0.5">
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="text-[var(--text-secondary)]">圧縮画質</span>
                    <span className="tabular-nums font-medium text-[var(--text-primary)]">
                      {qualityDisplayValue}%
                    </span>
                  </div>
                  <input
                    type="range"
                    disabled={exporting}
                    aria-label="SNS 一括書き出し画質"
                    data-testid="sns-quality-slider"
                    min={10}
                    max={100}
                    step={1}
                    value={qualityDisplayValue}
                    {...qualityBinding}
                    onChange={(e) => qualityBinding?.onChange(e)}
                    className="st-range w-full disabled:cursor-not-allowed disabled:opacity-100"
                  />
                </label>
              )}

              <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
                <span className="text-[10.5px] font-medium text-[var(--text-secondary)]">
                  保存形式
                </span>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    disabled={exporting}
                    data-testid="sns-delivery-zip"
                    aria-pressed={deliveryMode === "zip"}
                    onClick={() => setDeliveryMode("zip")}
                    className={`flex items-center justify-center gap-1 rounded-[3px] border py-1 text-[10.5px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      deliveryMode === "zip"
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <Archive className="h-3 w-3 shrink-0" />
                    <span>ZIP 一括</span>
                  </button>
                  <button
                    type="button"
                    disabled={exporting}
                    data-testid="sns-delivery-individual"
                    aria-pressed={deliveryMode === "individual"}
                    onClick={() => setDeliveryMode("individual")}
                    className={`flex items-center justify-center gap-1 rounded-[3px] border py-1 text-[10.5px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      deliveryMode === "individual"
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <FileImage className="h-3 w-3 shrink-0" />
                    <span>個別ファイル</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Bulk Fit-Mode Quick Apply */}
            <div className="space-y-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-medium text-[var(--text-secondary)]">
                  収め方を一括適用
                </span>
                <input
                  type="color"
                  disabled={exporting}
                  aria-label="一括適用用の余白色"
                  title="余白カラー一括適用時の基準色"
                  value={bulkSolidColor}
                  onChange={(e) => setBulkSolidColor(e.target.value)}
                  className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-100"
                />
              </div>
              <div className="grid grid-cols-3 gap-1">
                {SNS_FIT_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={exporting}
                    data-testid={`sns-bulk-fit-${opt.id}`}
                    data-sns-bulk-fit={opt.id}
                    title={opt.descriptionJa}
                    onClick={() => handleBulkApplyFitMode(opt.id)}
                    className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)]/70 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    {opt.shortLabelJa}
                  </button>
                ))}
              </div>
            </div>

            {/* SNS Target Checklist */}
            <div className="space-y-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10.5px] font-semibold text-[var(--text-primary)]">
                  展開先 SNS サイズ
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={exporting}
                    data-testid="sns-select-core5-btn"
                    onClick={() => handleSelectPresetGroup("core5")}
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    主要5種
                  </button>
                  <button
                    type="button"
                    disabled={exporting}
                    data-testid="sns-select-all-btn"
                    onClick={() => handleSelectPresetGroup("all")}
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    全選択
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                {variants.map((variant) => {
                  const ratio = formatSnsAspectLabel(variant.width, variant.height);
                  return (
                    <div
                      key={variant.id}
                      data-testid={`sns-variant-row-${variant.id}`}
                      data-sns-variant-row={variant.id}
                      className={`flex items-center justify-between gap-1.5 rounded-[3px] border px-2 py-1.5 transition-colors ${
                        variant.enabled
                          ? "border-[var(--accent-focus)]/60 bg-[var(--accent-tint)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          disabled={exporting}
                          data-testid={`sns-variant-toggle-${variant.id}`}
                          data-sns-variant-toggle={variant.id}
                          checked={variant.enabled}
                          onChange={() => handleToggleVariant(variant.id)}
                          className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                            {variant.labelJa}
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)] tabular-nums">
                            <span>
                              {variant.width}×{variant.height}
                            </span>
                            <span className="rounded-[2px] bg-[var(--bg-surface)] px-1 font-mono text-[10px] text-[var(--text-secondary)]">
                              {ratio}
                            </span>
                          </div>
                        </div>
                      </label>
                      {variant.isCustom && (
                        <button
                          type="button"
                          disabled={exporting}
                          aria-label={`${variant.labelJa} を削除`}
                          data-testid={`sns-variant-remove-${variant.id}`}
                          onClick={() => handleRemoveCustomVariant(variant.id)}
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Custom Size Adder */}
              <div className="pt-1">
                {!customFormOpen ? (
                  <button
                    type="button"
                    disabled={exporting}
                    data-testid="sns-add-custom-toggle"
                    onClick={() => setCustomFormOpen(true)}
                    className="flex w-full items-center justify-center gap-1 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] py-1.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>カスタムサイズ追加</span>
                  </button>
                ) : (
                  <div
                    data-testid="sns-custom-size-form"
                    className="space-y-1.5 rounded-[3px] border border-[var(--accent-focus)]/50 bg-[var(--bg-panel)] p-2"
                  >
                    <input
                      type="text"
                      disabled={exporting}
                      aria-label="カスタムサイズ名称"
                      data-testid="sns-custom-label-input"
                      placeholder="例: 広告バナー横長"
                      value={customLabel}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          if (!exporting) handleAddCustomVariant();
                        }
                      }}
                      onChange={(e) => {
                        setCustomLabel(e.target.value);
                        if (customError) setCustomError(null);
                      }}
                      className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="block space-y-0.5">
                        <span className="text-[10px] text-[var(--text-secondary)]">幅 (px)</span>
                        <input
                          type="number"
                          disabled={exporting}
                          aria-label="カスタム幅"
                          data-testid="sns-custom-width-input"
                          min={64}
                          max={8192}
                          value={customWidth}
                          onKeyDown={(e) => {
                            if (isImeComposingKeyEvent(e)) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              if (!exporting) handleAddCustomVariant();
                            }
                          }}
                          onChange={(e) => {
                            setCustomWidth(Number(e.target.value));
                            if (customError) setCustomError(null);
                          }}
                          className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        />
                      </label>
                      <label className="block space-y-0.5">
                        <span className="text-[10px] text-[var(--text-secondary)]">高さ (px)</span>
                        <input
                          type="number"
                          disabled={exporting}
                          aria-label="カスタム高さ"
                          data-testid="sns-custom-height-input"
                          min={64}
                          max={8192}
                          value={customHeight}
                          onKeyDown={(e) => {
                            if (isImeComposingKeyEvent(e)) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              if (!exporting) handleAddCustomVariant();
                            }
                          }}
                          onChange={(e) => {
                            setCustomHeight(Number(e.target.value));
                            if (customError) setCustomError(null);
                          }}
                          className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        />
                      </label>
                    </div>
                    {customError && (
                      <div
                        data-testid="sns-custom-error"
                        role="alert"
                        className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-amber-fg)]"
                      >
                        {customError}
                      </div>
                    )}
                    <div className="flex justify-end gap-1 pt-0.5">
                      <button
                        type="button"
                        disabled={exporting}
                        onClick={() => {
                          if (exportingRef.current) return;
                          setCustomError(null);
                          setCustomFormOpen(false);
                        }}
                        className="rounded-[2px] border border-[var(--border-default)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        キャンセル
                      </button>
                      <button
                        type="button"
                        disabled={exporting}
                        data-testid="sns-add-custom-submit"
                        onClick={handleAddCustomVariant}
                        className="rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        追加
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </aside>

          {/* Right Pane: Side-by-Side Live Real-Pixel Preview Grid */}
          <section
            data-testid="sns-batch-preview-pane"
            className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/70 px-3 py-1.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                  仕上がり一覧プレビュー（書き出し実ピクセルと同一構図）
                </span>
              </div>
              <button
                type="button"
                disabled={exporting}
                data-testid="sns-reset-focals-btn"
                onClick={handleResetAllFocals}
                className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <RotateCcw className="h-3 w-3" />
                <span>基準位置をすべて中央へ</span>
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {enabledVariants.length === 0 ? (
                <div className="flex h-full min-h-[220px] items-center justify-center rounded-[4px] border border-dashed border-[var(--border-default)] text-[12px] text-[var(--text-secondary)]">
                  左のリストから展開したい SNS サイズを 1 つ以上選択してください。
                </div>
              ) : (
                <div
                  data-testid="sns-preview-grid"
                  className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3"
                >
                  {enabledVariants.map((variant) => (
                    <SnsVariantPreviewCard
                      key={variant.id}
                      variant={variant}
                      sourceBuffer={previewSource}
                      baseFileName={baseFileName}
                      format={format}
                      disabled={exporting}
                      sliderDrafts={sliderDrafts}
                      onUpdate={handleUpdateVariant}
                    />
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Footer */}
        <div
          data-testid="sns-batch-footer"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2"
        >
          <div
            data-testid="sns-batch-status"
            data-export-state={
              exporting ? "running" : errorMessage ? "error" : lastResult ? "completed" : "idle"
            }
            className="min-w-0 flex-1 text-[11px]"
          >
            {exportProgressLabel ? (
              <span className="font-medium text-[var(--accent-focus)]">{exportProgressLabel}</span>
            ) : errorMessage ? (
              <span role="alert" className="font-medium text-[var(--btn-danger-fg)]">
                {errorMessage}
              </span>
            ) : lastResult ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--status-ok)]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate tabular-nums">
                  {lastResult.files.length} サイズの書き出し完了
                  {lastResult.archiveFileName
                    ? `（${lastResult.archiveFileName} · ${formatByteSize(lastResult.zipBytes?.byteLength ?? lastResult.totalBytes)}）`
                    : `（計 ${formatByteSize(lastResult.totalBytes)}）`}
                </span>
              </span>
            ) : (
              <span className="text-[var(--text-secondary)] tabular-nums">
                {format.toUpperCase()}
                {format !== "png" ? ` (${quality}%)` : ""} · {enabledVariants.length} ファイル ·{" "}
                {deliveryMode === "zip" ? "ZIP 一括ダウンロード" : "個別ファイル保存"}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={exporting}
              onClick={() => {
                if (!exporting) onClose();
              }}
              className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              閉じる
            </button>
            <button
              type="button"
              data-testid="sns-batch-export-btn"
              disabled={exporting || enabledVariants.length === 0}
              onClick={() => void handleRunBatchExport()}
              className="inline-flex items-center gap-1.5 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="tabular-nums">
                {exporting
                  ? "一括書き出し中..."
                  : `選択中の ${enabledVariants.length} サイズを一括書き出し`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
