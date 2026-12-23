import {
  Archive,
  Bookmark,
  CheckCircle2,
  Copy,
  Download,
  FileDown,
  FileImage,
  GitCompare,
  LayoutGrid,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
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
import {
  addSnsBundle,
  applySnsBundleToVariants,
  buildSnsCsvReport,
  buildSnsJsonPack,
  buildSnsMarkdownReport,
  captureSnsSnapshot,
  computeSnsAbDiff,
  createInitialSnsBundles,
  createSnsHistory,
  deleteSnsBundle,
  extractSnsBundlePayload,
  filterAndSortSnsBundles,
  formatSnsPayloadSummary,
  importSnsJsonPack,
  isSnsPayloadEqual,
  loadSnsBundles,
  MAX_SNS_HISTORY,
  MAX_SNS_MEMO_LEN,
  MAX_SNS_NAME_LEN,
  pushSnsHistory,
  redoSnsHistory,
  type SnsBatchAbSnapshot,
  type SnsBatchBundlePayload,
  type SnsBatchBundlePreset,
  type SnsBatchHistoryState,
  type SnsExportFormat,
  type SnsImportPolicy,
  saveSnsBundles,
  toggleFavoriteSnsBundle,
  undoSnsHistory,
} from "./snsBatchPresetStore";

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
            className="truncate font-mono text-[10px] text-[var(--text-secondary)]"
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

  // Bundle presets, 50-step Undo/Redo, A/B compare & 3-format share state
  const [bundles, setBundles] = useState<SnsBatchBundlePreset[]>(() => createInitialSnsBundles());
  const [bundlesOpen, setBundlesOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [bundleName, setBundleName] = useState("");
  const [bundleMemo, setBundleMemo] = useState("");
  const [bundleSearch, setBundleSearch] = useState("");
  const [snapshotA, setSnapshotA] = useState<SnsBatchAbSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<SnsBatchAbSnapshot | null>(null);
  const [shareFormat, setShareFormat] = useState<SnsExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<SnsImportPolicy>("skip");
  const [shareText, setShareText] = useState("");
  const [presetFeedback, setPresetFeedback] = useState<{
    tone: "ok" | "warn" | "error";
    text: string;
  } | null>(null);

  const currentBundlePayload = useMemo<SnsBatchBundlePayload>(
    () => extractSnsBundlePayload(format, quality, deliveryMode, variants),
    [format, quality, deliveryMode, variants],
  );
  const [history, setHistory] = useState<SnsBatchHistoryState<SnsBatchBundlePayload>>(() =>
    createSnsHistory(currentBundlePayload),
  );
  const skipNextHistoryPushRef = useRef(false);

  useEffect(() => {
    setBundles(loadSnsBundles());
  }, []);

  useEffect(() => {
    if (skipNextHistoryPushRef.current) {
      skipNextHistoryPushRef.current = false;
      return;
    }
    setHistory((prev) =>
      isSnsPayloadEqual(prev.present, currentBundlePayload)
        ? prev
        : pushSnsHistory(prev, currentBundlePayload, MAX_SNS_HISTORY),
    );
  }, [currentBundlePayload]);

  const filteredBundles = useMemo(
    () => filterAndSortSnsBundles(bundles, bundleSearch),
    [bundles, bundleSearch],
  );
  const abDiff = useMemo(() => computeSnsAbDiff(snapshotA, snapshotB), [snapshotA, snapshotB]);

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
    setBundlesOpen(false);
    setCompareOpen(false);
    setShareOpen(false);
    setPresetFeedback(null);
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

  const pushPresetFeedback = (tone: "ok" | "warn" | "error", text: string) => {
    setPresetFeedback({ tone, text });
  };

  const applyBundlePayload = (target: SnsBatchBundlePayload, pushHist: boolean) => {
    skipNextHistoryPushRef.current = true;
    const nextVariants = applySnsBundleToVariants(target, variants);
    setFormat(target.format);
    setQuality(target.quality);
    setDeliveryMode(target.deliveryMode);
    setVariants(nextVariants);
    if (pushHist) {
      const normalized = extractSnsBundlePayload(
        target.format,
        target.quality,
        target.deliveryMode,
        nextVariants,
      );
      setHistory((prev) => pushSnsHistory(prev, normalized, MAX_SNS_HISTORY));
    }
  };

  const handleUndoPlan = () => {
    if (exportingRef.current || history.past.length === 0) return;
    const next = undoSnsHistory(history);
    setHistory(next);
    applyBundlePayload(next.present, false);
    pushPresetFeedback("ok", "展開プランを1つ戻しました。");
  };

  const handleRedoPlan = () => {
    if (exportingRef.current || history.future.length === 0) return;
    const next = redoSnsHistory(history);
    setHistory(next);
    applyBundlePayload(next.present, false);
    pushPresetFeedback("ok", "展開プランを1つ進めました。");
  };

  const handleCapturePlanSnapshot = (slot: "A" | "B") => {
    if (exportingRef.current) return;
    const snap = captureSnsSnapshot(`案${slot}`, currentBundlePayload);
    if (slot === "A") setSnapshotA(snap);
    else setSnapshotB(snap);
    setCompareOpen(true);
    setShareOpen(false);
    const enabledCnt = snap.payload.variants.filter((v) => v.enabled).length;
    pushPresetFeedback("ok", `比較用の案${slot}（${enabledCnt}サイズ）を記録しました。`);
  };

  const handleSaveBundle = () => {
    if (exportingRef.current) return;
    const res = addSnsBundle(bundles, {
      name: bundleName,
      memo: bundleMemo,
      payload: currentBundlePayload,
    });
    if (!res.ok) {
      pushPresetFeedback("error", res.message);
      return;
    }
    setBundles(res.presets);
    saveSnsBundles(res.presets);
    setBundleName("");
    setBundleMemo("");
    pushPresetFeedback("ok", res.message);
  };

  const handleToggleBundleFavorite = (bundleId: string) => {
    if (exportingRef.current) return;
    const res = toggleFavoriteSnsBundle(bundles, bundleId);
    if (!res.ok) return;
    setBundles(res.presets);
    saveSnsBundles(res.presets);
    pushPresetFeedback("ok", res.message);
  };

  const handleDeleteBundle = (bundleId: string) => {
    if (exportingRef.current) return;
    const res = deleteSnsBundle(bundles, bundleId);
    if (!res.ok) {
      pushPresetFeedback("warn", res.message);
      return;
    }
    setBundles(res.presets);
    saveSnsBundles(res.presets);
    pushPresetFeedback("ok", res.message);
  };

  const handleExportShareText = (overrideFormat?: SnsExportFormat) => {
    const fmt = overrideFormat ?? shareFormat;
    const input = {
      baseFileName,
      payload: currentBundlePayload,
      presets: bundles,
      snapshotA,
      snapshotB,
    };
    if (fmt === "markdown") {
      setShareText(buildSnsMarkdownReport(input));
      pushPresetFeedback("ok", "SNS 納品仕様書（Markdown）を書き出しました。");
    } else if (fmt === "csv") {
      setShareText(buildSnsCsvReport(input));
      pushPresetFeedback("ok", "SNS 納品仕様書（CSV・BOM付）を書き出しました。");
    } else {
      const pack = buildSnsJsonPack(input);
      setShareText(pack.json);
      if (pack.warning) {
        pushPresetFeedback("warn", pack.warning);
      } else {
        pushPresetFeedback("ok", `共有パック（独自 ${pack.customCount} 件）を書き出しました。`);
      }
    }
  };

  const handleCopyShareText = () => {
    if (!shareText.trim()) {
      pushPresetFeedback("warn", "先に「書出」で仕様書を生成してください。");
      return;
    }
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(shareText).then(
        () => pushPresetFeedback("ok", "書き出し内容をクリップボードへコピーしました。"),
        () => pushPresetFeedback("warn", "下のテキスト欄から手動でコピーしてください。"),
      );
      return;
    }
    pushPresetFeedback("warn", "下のテキスト欄から手動でコピーしてください。");
  };

  const handleDownloadShareFile = () => {
    if (!shareText.trim()) {
      pushPresetFeedback("warn", "先に「書出」で仕様書を生成してください。");
      return;
    }
    const safeBase = sanitizeSnsBaseName(baseFileName);
    const ext = shareFormat === "markdown" ? "md" : shareFormat === "csv" ? "csv" : "json";
    const mime =
      shareFormat === "markdown"
        ? "text/markdown;charset=utf-8"
        : shareFormat === "csv"
          ? "text/csv;charset=utf-8"
          : "application/json;charset=utf-8";
    triggerBrowserBlobDownload(
      new Blob([shareText], { type: mime }),
      `${safeBase}_sns_spec.${ext}`,
    );
    pushPresetFeedback("ok", `${safeBase}_sns_spec.${ext} をダウンロードしました。`);
  };

  const handleImportBundlePack = () => {
    if (exportingRef.current) return;
    const res = importSnsJsonPack(shareText, bundles, importPolicy);
    if (!res.ok) {
      pushPresetFeedback("error", res.message);
      return;
    }
    setBundles(res.presets);
    saveSnsBundles(res.presets);
    if (res.warnings.length > 0) {
      pushPresetFeedback("warn", `${res.message}（${res.warnings[0]}）`);
    } else {
      pushPresetFeedback("ok", res.message);
    }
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

        {/* Bundle Presets, 50-step History, A/B Compare & Share Ops Bar */}
        <div
          data-testid="sns-batch-ops-bar"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-1.5"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="sns-undo-btn"
              disabled={exporting || history.past.length === 0}
              onClick={handleUndoPlan}
              className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="sns-redo-btn"
              disabled={exporting || history.future.length === 0}
              onClick={handleRedoPlan}
              className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3" />
              <span>進む</span>
            </button>
            <span
              data-testid="sns-history-count"
              className="px-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {history.past.length}/{MAX_SNS_HISTORY}
            </span>
            <span className="h-3.5 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
            <button
              type="button"
              data-testid="sns-capture-a-btn"
              disabled={exporting}
              onClick={() => handleCapturePlanSnapshot("A")}
              className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                snapshotA
                  ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              A記録
            </button>
            <button
              type="button"
              data-testid="sns-capture-b-btn"
              disabled={exporting}
              onClick={() => handleCapturePlanSnapshot("B")}
              className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                snapshotB
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              B記録
            </button>
            <button
              type="button"
              data-testid="sns-compare-toggle-btn"
              aria-expanded={compareOpen}
              disabled={exporting}
              onClick={() => {
                setCompareOpen((prev) => !prev);
                setShareOpen(false);
              }}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                compareOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <GitCompare className="h-3 w-3" />
              <span>比較</span>
            </button>
            {abDiff && (
              <span
                data-testid="sns-ab-diff-badge"
                className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--tone-amber-fg)]"
              >
                差分 {abDiff.changedCount}項目
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="sns-bundles-toggle-btn"
              aria-expanded={bundlesOpen}
              disabled={exporting}
              onClick={() => {
                setBundlesOpen((prev) => !prev);
                setShareOpen(false);
              }}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                bundlesOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Bookmark className="h-3 w-3" />
              <span>展開バンドル ({bundles.length})</span>
            </button>
            <button
              type="button"
              data-testid="sns-share-toggle-btn"
              aria-expanded={shareOpen}
              disabled={exporting}
              onClick={() => {
                const next = !shareOpen;
                setShareOpen(next);
                if (next) {
                  setBundlesOpen(false);
                  setCompareOpen(false);
                  if (!shareText.trim()) handleExportShareText(shareFormat);
                }
              }}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                shareOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Share2 className="h-3 w-3" />
              <span>納品仕様・共有</span>
            </button>
          </div>
        </div>

        {/* Feedback Banner */}
        {presetFeedback && (
          <div
            data-testid="sns-preset-feedback"
            role="status"
            className={`flex shrink-0 items-center justify-between gap-2 border-b px-3.5 py-1 text-[10px] ${
              presetFeedback.tone === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : presetFeedback.tone === "warn"
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
            }`}
          >
            <span className="min-w-0 flex-1 truncate">{presetFeedback.text}</span>
            <button
              type="button"
              onClick={() => setPresetFeedback(null)}
              className="shrink-0 rounded-[2px] px-1 text-[10px] hover:underline"
            >
              閉じる
            </button>
          </div>
        )}

        {/* 2-Plan A/B Compare Drawer */}
        {compareOpen && (
          <div
            data-testid="sns-compare-drawer"
            className="shrink-0 space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                <GitCompare className="h-3 w-3 text-[var(--tone-amber-fg)]" />
                2案比較（A / B）
              </span>
              {abDiff && (
                <span className="text-[10px] font-semibold tabular-nums text-[var(--tone-amber-fg)]">
                  {abDiff.summary}
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[10px]">
                <div className="min-w-0">
                  <strong className="text-[var(--tone-blue-fg)]">案A</strong>{" "}
                  <span className="text-[var(--text-secondary)]">
                    {snapshotA ? formatSnsPayloadSummary(snapshotA.payload) : "未記録"}
                  </span>
                </div>
                {snapshotA && (
                  <button
                    type="button"
                    data-testid="sns-recall-a-btn"
                    disabled={exporting}
                    onClick={() => {
                      applyBundlePayload(snapshotA.payload, true);
                      pushPresetFeedback("ok", "比較案Aの内容を適用しました。");
                    }}
                    className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                  >
                    呼出
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[10px]">
                <div className="min-w-0">
                  <strong className="text-[var(--tone-amber-fg)]">案B</strong>{" "}
                  <span className="text-[var(--text-secondary)]">
                    {snapshotB ? formatSnsPayloadSummary(snapshotB.payload) : "未記録"}
                  </span>
                </div>
                {snapshotB && (
                  <button
                    type="button"
                    data-testid="sns-recall-b-btn"
                    disabled={exporting}
                    onClick={() => {
                      applyBundlePayload(snapshotB.payload, true);
                      pushPresetFeedback("ok", "比較案Bの内容を適用しました。");
                    }}
                    className="shrink-0 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                  >
                    呼出
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Custom SNS Expansion Bundles Drawer */}
        {bundlesOpen && (
          <div
            data-testid="sns-bundles-drawer"
            className="shrink-0 space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-1 flex-wrap items-center gap-1.5">
                <input
                  type="text"
                  disabled={exporting}
                  data-testid="sns-bundle-name-input"
                  aria-label="新しい展開バンドル名"
                  maxLength={MAX_SNS_NAME_LEN}
                  value={bundleName}
                  onChange={(e) => setBundleName(e.target.value)}
                  placeholder="バンドル名（例: 春セール展開）"
                  className="h-[24px] w-56 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                />
                <input
                  type="text"
                  disabled={exporting}
                  data-testid="sns-bundle-memo-input"
                  aria-label="展開バンドルのメモ"
                  maxLength={MAX_SNS_MEMO_LEN}
                  value={bundleMemo}
                  onChange={(e) => setBundleMemo(e.target.value)}
                  placeholder="用途メモ（任意・キャンペーン名や納品先など）"
                  className="h-[24px] min-w-[180px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                />
                <button
                  type="button"
                  disabled={exporting}
                  data-testid="sns-bundle-save-btn"
                  onClick={handleSaveBundle}
                  className="h-[24px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                >
                  現在の構成を保存
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5">
                  <Search className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                  <input
                    type="text"
                    disabled={exporting}
                    data-testid="sns-bundle-search-input"
                    aria-label="展開バンドルを検索"
                    value={bundleSearch}
                    onChange={(e) => setBundleSearch(e.target.value)}
                    placeholder="名称・メモ・媒体で検索"
                    className="h-[22px] w-40 bg-transparent text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:opacity-100"
                  />
                </div>
                <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {filteredBundles.length} / {bundles.length} 件
                </span>
              </div>
            </div>

            {filteredBundles.length === 0 ? (
              <p className="py-1 text-center text-[10px] text-[var(--text-secondary)]">
                該当する展開バンドルはありません。
              </p>
            ) : (
              <div className="grid max-h-[122px] grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-4">
                {filteredBundles.map((bundle) => (
                  <div
                    key={bundle.id}
                    data-testid="sns-bundle-card"
                    className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex min-w-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={exporting}
                          aria-label={`${bundle.name}を先頭固定`}
                          onClick={() => handleToggleBundleFavorite(bundle.id)}
                          className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100 ${
                            bundle.favorite
                              ? "text-[var(--tone-amber-fg)]"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          <Star
                            className="h-2.5 w-2.5"
                            fill={bundle.favorite ? "currentColor" : "none"}
                          />
                        </button>
                        <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                          {bundle.name}
                        </span>
                        {bundle.builtIn && (
                          <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                            既定
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          disabled={exporting}
                          onClick={() => {
                            applyBundlePayload(bundle.payload, true);
                            pushPresetFeedback("ok", `「${bundle.name}」を適用しました。`);
                          }}
                          className="h-[18px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                        >
                          適用
                        </button>
                        <button
                          type="button"
                          aria-label={`${bundle.name}を削除`}
                          disabled={exporting || bundle.builtIn}
                          onClick={() => handleDeleteBundle(bundle.id)}
                          className="flex h-[18px] w-[18px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-[var(--text-secondary)]">
                      {formatSnsPayloadSummary(bundle.payload)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 3-Format Export & Safe JSON Import Drawer */}
        {shareOpen && (
          <div
            data-testid="sns-share-drawer"
            className="shrink-0 space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                  <Share2 className="h-3 w-3 text-[var(--accent-focus)]" />
                  納品仕様書の書出・共有パック読込
                </span>
                <div className="flex items-center gap-0.5">
                  {(["markdown", "csv", "json"] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      disabled={exporting}
                      data-testid={`sns-share-format-${fmt}`}
                      onClick={() => {
                        setShareFormat(fmt);
                        handleExportShareText(fmt);
                      }}
                      className={`h-[20px] rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:opacity-100 ${
                        shareFormat === fmt
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {fmt === "markdown" ? "Markdown" : fmt === "csv" ? "CSV" : "JSON"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span>重複時の扱い</span>
                  <select
                    disabled={exporting}
                    data-testid="sns-import-policy-select"
                    value={importPolicy}
                    onChange={(e) => setImportPolicy(e.target.value as SnsImportPolicy)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-100"
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名保存</option>
                  </select>
                </label>
                <button
                  type="button"
                  disabled={exporting}
                  data-testid="sns-share-export-btn"
                  onClick={() => handleExportShareText()}
                  className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                >
                  <Download className="h-3 w-3" />
                  <span>書出</span>
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  data-testid="sns-share-copy-btn"
                  onClick={handleCopyShareText}
                  className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                >
                  <Copy className="h-3 w-3" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  data-testid="sns-share-download-btn"
                  onClick={handleDownloadShareFile}
                  className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                >
                  <FileDown className="h-3 w-3" />
                  <span>保存</span>
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  data-testid="sns-share-import-btn"
                  onClick={handleImportBundlePack}
                  className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                >
                  <Upload className="h-3 w-3" />
                  <span>読込</span>
                </button>
              </div>
            </div>

            <textarea
              disabled={exporting}
              data-testid="sns-share-textarea"
              rows={4}
              value={shareText}
              onChange={(e) => setShareText(e.target.value)}
              placeholder="ここに納品仕様書・共有パックが表示されます。JSON を貼り付けて「読込」で復元できます。"
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1.5 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
          </div>
        )}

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
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
