import {
  AlertTriangle,
  Check,
  Download,
  Eye,
  EyeOff,
  Palette,
  RotateCcw,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  applyLutToRgbaBuffer,
  buildStudioLutTestPlate,
  computeLutPreviewSwatches,
  getStudioLutPack,
  type LutCategory,
  type ParsedLut,
  parseCubeLut,
  resolveActiveLut,
  STUDIO_LUT_CATALOG,
  serializeCubeLut,
} from "./lutCubeEngine";

export type LutCategoryFilter = "all" | LutCategory;

export interface LutGradingState {
  readonly selectedLutId: string | null;
  /** Blend factor in [0, 1] */
  readonly intensity: number;
  /** When true, bypasses LUT output for instant Before/After comparison */
  readonly bypassed: boolean;
}

export interface LutImportOutcome {
  readonly ok: boolean;
  readonly nextState: LutGradingState;
  readonly nextCustomLuts: readonly ParsedLut[];
  readonly importedLut?: ParsedLut;
  readonly errorMessage: string | null;
}

export interface LutBrowserPanelProps {
  readonly selectedLutId: string | null;
  readonly intensity: number;
  readonly bypassed: boolean;
  readonly customLuts?: readonly ParsedLut[];
  readonly onChange: (next: LutGradingState) => void;
  readonly onImportLut?: (lut: ParsedLut) => void;
  readonly onClear?: () => void;
  readonly onExportLut?: (lut: ParsedLut, cubeText: string) => void;
  /** Optional live frame for canvas Before/After preview */
  readonly sourceImage?: {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8ClampedArray;
  } | null;
  readonly disabled?: boolean;
  readonly className?: string;
  /** Optional externally-managed import diagnostic banner (e.g. store-level validation error) */
  readonly importError?: string | null;
  readonly onDismissImportError?: () => void;
}

export const LUT_CATEGORY_FILTERS: readonly {
  readonly id: LutCategoryFilter;
  readonly label: string;
}[] = [
  { id: "all", label: "すべて" },
  { id: "film", label: "フィルム" },
  { id: "cinema", label: "シネマ" },
  { id: "monochrome", label: "モノクロ" },
  { id: "portrait", label: "ポートレート" },
  { id: "commercial", label: "商用" },
  { id: "custom", label: "カスタム" },
];

const BUILTIN_LABELS = new Map<string, string>(
  STUDIO_LUT_CATALOG.map((meta) => [meta.id, meta.label]),
);

export function clampLutIntensity(intensity: number): number {
  if (!Number.isFinite(intensity)) return 1;
  return Math.max(0, Math.min(1, Math.round(intensity * 100) / 100));
}

export function createDefaultLutGradingState(): LutGradingState {
  return {
    selectedLutId: null,
    intensity: 1,
    bypassed: false,
  };
}

/**
 * Pure state transition for importing a `.cube` file text into the LUT browser.
 * On malformed input, returns a clear Japanese diagnostic while preserving
 * `currentState` and `existingCustomLuts` untouched.
 */
export function applyImportedCubeText(
  rawText: string,
  fileName: string,
  currentState: LutGradingState,
  existingCustomLuts: readonly ParsedLut[],
): LutImportOutcome {
  const parsed = parseCubeLut(rawText, {
    fileName,
    source: "custom",
    category: "custom",
    description: `読み込み済み .cube (${fileName})`,
  });

  if (!parsed.ok) {
    return {
      ok: false,
      nextState: { ...currentState },
      nextCustomLuts: existingCustomLuts,
      errorMessage: parsed.message,
    };
  }

  // Ensure imported ID stays unique if multiple files share a title
  let uniqueId = parsed.lut.id;
  let suffix = 2;
  const takenIds = new Set(existingCustomLuts.map((item) => item.id));
  while (takenIds.has(uniqueId)) {
    uniqueId = `${parsed.lut.id}-${suffix}`;
    suffix += 1;
  }

  const importedLut: ParsedLut =
    uniqueId === parsed.lut.id ? parsed.lut : { ...parsed.lut, id: uniqueId };

  return {
    ok: true,
    nextState: {
      selectedLutId: importedLut.id,
      intensity: clampLutIntensity(currentState.intensity),
      bypassed: false,
    },
    nextCustomLuts: [importedLut, ...existingCustomLuts],
    importedLut,
    errorMessage: null,
  };
}

export function filterLutCatalog(
  allLuts: readonly ParsedLut[],
  filter: LutCategoryFilter,
): readonly ParsedLut[] {
  if (filter === "all") return allLuts;
  return allLuts.filter((lut) => lut.category === filter);
}

function formatLutDimensionBadge(lut: ParsedLut): string {
  return lut.kind === "3d" ? `${lut.size}³ 3D` : `${lut.size} 1D`;
}

function getLutDisplayLabel(lut: ParsedLut): string {
  return BUILTIN_LABELS.get(lut.id) ?? lut.title;
}

export function LutBrowserPanel({
  selectedLutId,
  intensity,
  bypassed,
  customLuts = [],
  onChange,
  onImportLut,
  onClear,
  onExportLut,
  sourceImage = null,
  disabled = false,
  className = "",
  importError: externalImportError = null,
  onDismissImportError,
}: LutBrowserPanelProps) {
  const [categoryFilter, setCategoryFilter] = useState<LutCategoryFilter>("all");
  const [localImportError, setLocalImportError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const importError = localImportError ?? externalImportError ?? null;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const normalizedIntensity = clampLutIntensity(intensity);
  const studioPack = useMemo(() => getStudioLutPack(), []);
  const allLuts = useMemo(() => [...customLuts, ...studioPack], [customLuts, studioPack]);
  const visibleLuts = useMemo(
    () => filterLutCatalog(allLuts, categoryFilter),
    [allLuts, categoryFilter],
  );
  const activeLut = useMemo(
    () => resolveActiveLut(selectedLutId, customLuts),
    [selectedLutId, customLuts],
  );

  const defaultPlate = useMemo(() => buildStudioLutTestPlate(192, 76), []);
  const activePlate = sourceImage ?? defaultPlate;

  const effectiveIntensity = activeLut && !bypassed ? normalizedIntensity : 0;

  // Render real-time Before (left) / After (right) split preview onto HTML5 canvas
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { width, height, data } = activePlate;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const graded =
      activeLut && effectiveIntensity > 0
        ? applyLutToRgbaBuffer(data, activeLut, effectiveIntensity)
        : data;

    const splitX = Math.floor(width * 0.5);
    const frame = ctx.createImageData(width, height);
    const dst = frame.data;

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        const src = x < splitX ? data : graded;
        dst[idx] = src[idx];
        dst[idx + 1] = src[idx + 1];
        dst[idx + 2] = src[idx + 2];
        dst[idx + 3] = src[idx + 3];
      }
    }

    ctx.putImageData(frame, 0, 0);
  }, [activePlate, activeLut, effectiveIntensity]);

  const emitChange = (patch: Partial<LutGradingState>) => {
    if (disabled) return;
    onChange({
      selectedLutId,
      intensity: normalizedIntensity,
      bypassed,
      ...patch,
    });
  };

  const handleSelectLut = (lutId: string | null) => {
    if (disabled) return;
    setLocalImportError(null);
    onDismissImportError?.();
    setExportNotice(null);
    if (lutId === null) {
      onClear?.();
      emitChange({ selectedLutId: null, bypassed: false });
      return;
    }
    emitChange({ selectedLutId: lutId, bypassed: false });
  };

  const handleReset = () => {
    if (disabled) return;
    setLocalImportError(null);
    onDismissImportError?.();
    setExportNotice(null);
    onClear?.();
    onChange(createDefaultLutGradingState());
  };

  const handleToggleBypass = () => {
    if (disabled || !activeLut) return;
    emitChange({ bypassed: !bypassed });
  };

  const handleIntensityPercentChange = (percent: number) => {
    if (disabled) return;
    emitChange({ intensity: clampLutIntensity(percent / 100) });
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || disabled) return;

    try {
      const text = await file.text();
      const outcome = applyImportedCubeText(
        text,
        file.name,
        {
          selectedLutId,
          intensity: normalizedIntensity,
          bypassed,
        },
        customLuts,
      );

      if (!outcome.ok || !outcome.importedLut) {
        setLocalImportError(outcome.errorMessage ?? ".cube ファイルの読み込みに失敗しました。");
        return;
      }

      setLocalImportError(null);
      onDismissImportError?.();
      setExportNotice(null);
      onImportLut?.(outcome.importedLut);
      onChange(outcome.nextState);
    } catch {
      setLocalImportError(
        ".cube ファイルの読み取り中にエラーが発生しました。ファイルのアクセス権限と形式を確認してください。",
      );
    }
  };

  const handleExportActiveLut = () => {
    if (disabled || !activeLut) return;
    const cubeText = serializeCubeLut(activeLut);
    onExportLut?.(activeLut, cubeText);

    if (typeof window !== "undefined" && typeof URL.createObjectURL === "function") {
      try {
        const blob = new Blob([cubeText], { type: "text/plain;charset=utf-8" });
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = `${activeLut.id}.cube`;
        anchor.click();
        URL.revokeObjectURL(objectUrl);
      } catch {
        // Ignore download trigger errors in non-interactive browser contexts
      }
    }
    setExportNotice(`${activeLut.title}.cube を書き出しました`);
  };

  const intensityPercent = Math.round(normalizedIntensity * 100);

  return (
    <section
      data-testid="lut-browser-panel"
      aria-label="3D LUT カラーグレーディングパネル"
      className={`flex flex-col gap-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[var(--text-primary)] ${
        disabled ? "opacity-60" : ""
      } ${className}`}
    >
      {/* Studio Panel Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Palette className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.75} />
          <h3 className="m-0 truncate text-[11px] font-semibold tracking-wide text-[var(--text-primary)]">
            カラー LUT
          </h3>
          <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[9px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
            3D .cube
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled || !activeLut}
            data-testid="lut-bypass-toggle"
            aria-pressed={Boolean(activeLut && !bypassed)}
            onClick={handleToggleBypass}
            title={
              !activeLut
                ? "LUT を選択すると前後比較できます"
                : bypassed
                  ? "元画像を表示中（クリックで LUT を再適用）"
                  : "LUT 適用中（クリックで元画像と比較）"
            }
            className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
              activeLut && !bypassed
                ? "border-[var(--status-ok)] bg-[rgba(63,185,122,0.14)] text-[var(--status-ok)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } disabled:opacity-40`}
          >
            {bypassed || !activeLut ? (
              <EyeOff className="h-2.5 w-2.5" strokeWidth={1.9} />
            ) : (
              <Eye className="h-2.5 w-2.5" strokeWidth={1.9} />
            )}
            {activeLut && !bypassed ? "適用中" : "バイパス"}
          </button>

          <button
            type="button"
            disabled={disabled || (!activeLut && normalizedIntensity === 1 && !bypassed)}
            data-testid="lut-reset-button"
            onClick={handleReset}
            title="LUT 選択と適用強度をリセット"
            aria-label="LUT をリセット"
            className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Live Before / After Split Preview Monitor */}
      <div
        data-testid="lut-preview-stage"
        className="relative overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
      >
        <canvas
          ref={previewCanvasRef}
          width={activePlate.width}
          height={activePlate.height}
          data-testid="lut-preview-canvas"
          aria-label="LUT 適用前後の比較プレビュー"
          className="block h-[76px] w-full object-cover"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-1/2 w-[1px] bg-[rgba(230,232,236,0.55)]"
        />
        <span
          data-testid="lut-preview-before-badge"
          className="pointer-events-none absolute top-1 left-1.5 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[9px] font-medium text-[var(--canvas-hud-fg)]"
        >
          元画像
        </span>
        <span
          data-testid="lut-preview-after-badge"
          className="pointer-events-none absolute top-1 right-1.5 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[9px] font-medium text-[var(--canvas-hud-fg)]"
        >
          {activeLut ? (bypassed ? "バイパス中" : `適用後 ${intensityPercent}%`) : "未適用"}
        </span>
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
          <span
            data-testid="lut-active-name"
            className="truncate font-medium text-[var(--text-primary)]"
          >
            {activeLut ? getLutDisplayLabel(activeLut) : "なし（無補正）"}
          </span>
          <span className="shrink-0 font-timecode text-[9px] text-[var(--text-secondary)]">
            {activeLut ? formatLutDimensionBadge(activeLut) : "—"}
          </span>
        </div>
      </div>

      {/* Intensity Control & .cube Import / Export Actions */}
      <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div data-testid="lut-intensity-control">
          <PrecisionSlider
            label="適用強度"
            value={intensityPercent}
            min={0}
            max={100}
            step={1}
            defaultValue={100}
            unit="%"
            precision={0}
            disabled={disabled || !activeLut}
            onChange={handleIntensityPercentChange}
          />
        </div>

        <div className="flex items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".cube,.CUBE,text/plain"
            data-testid="lut-file-input"
            aria-label=".cube LUT ファイルを選択"
            onChange={handleFileChange}
            className="sr-only"
          />
          <button
            type="button"
            disabled={disabled}
            data-testid="lut-import-button"
            onClick={() => fileInputRef.current?.click()}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            <Upload className="h-3 w-3 text-[var(--accent-focus)]" strokeWidth={1.75} />
            .cube 読み込み
          </button>

          <button
            type="button"
            disabled={disabled || !activeLut}
            data-testid="lut-export-button"
            onClick={handleExportActiveLut}
            title="現在選択中の LUT を標準 .cube 形式で書き出す"
            className="flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <Download className="h-3 w-3" strokeWidth={1.75} />
            書き出し
          </button>
        </div>
      </div>

      {/* Diagnostic Error Banner (preserves active LUT state on malformed .cube) */}
      {importError && (
        <div
          role="alert"
          data-testid="lut-import-error"
          className="flex items-start justify-between gap-2 rounded-[3px] border border-[var(--status-danger)] bg-[rgba(224,90,90,0.12)] px-2 py-1.5 text-[11px] text-[var(--text-primary)]"
        >
          <div className="flex items-start gap-1.5">
            <AlertTriangle
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]"
              strokeWidth={1.75}
            />
            <p className="m-0 leading-snug">{importError}</p>
          </div>
          <button
            type="button"
            aria-label="エラー表示を閉じる"
            onClick={() => {
              setLocalImportError(null);
              onDismissImportError?.();
            }}
            className="shrink-0 rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3 w-3" strokeWidth={1.75} />
          </button>
        </div>
      )}

      {exportNotice && (
        <div
          data-testid="lut-export-notice"
          className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--status-ok)] bg-[rgba(63,185,122,0.12)] px-2 py-1 text-[10px] text-[var(--status-ok)]"
        >
          <span>{exportNotice}</span>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={() => setExportNotice(null)}
            className="rounded-[2px] p-0.5 text-[var(--status-ok)] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-2.5 w-2.5" strokeWidth={1.75} />
          </button>
        </div>
      )}

      {/* Category Filter Tabs */}
      <div
        role="tablist"
        aria-label="LUT カテゴリ絞り込み"
        className="flex flex-wrap gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1"
      >
        {LUT_CATEGORY_FILTERS.map((cat) => {
          const isSelected = categoryFilter === cat.id;
          const count =
            cat.id === "all"
              ? allLuts.length
              : allLuts.filter((lut) => lut.category === cat.id).length;
          return (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-lut-category={cat.id}
              disabled={disabled}
              onClick={() => setCategoryFilter(cat.id)}
              className={`flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                isSelected
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)] shadow-[inset_0_-1px_0_var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span>{cat.label}</span>
              <span className="tabular-nums text-[9px] text-[var(--text-muted)]">{count}</span>
            </button>
          );
        })}
      </div>

      {/* LUT Browser Card Grid */}
      <div data-testid="lut-card-grid" className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={disabled}
          data-lut-card="none"
          aria-pressed={activeLut === null}
          onClick={() => handleSelectLut(null)}
          className={`col-span-2 flex items-center justify-between rounded-[3px] border px-2 py-1.5 text-left transition-colors ${
            activeLut === null
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <span className="text-[11px] font-medium">なし（元の色を維持）</span>
          {activeLut === null && (
            <Check className="h-3 w-3 text-[var(--accent-focus)]" strokeWidth={2.2} />
          )}
        </button>

        {visibleLuts.map((lut) => {
          const isSelected = activeLut?.id === lut.id;
          const swatches = computeLutPreviewSwatches(lut, 1);
          return (
            <button
              key={lut.id}
              type="button"
              disabled={disabled}
              data-lut-card={lut.id}
              aria-pressed={isSelected}
              onClick={() => handleSelectLut(lut.id)}
              title={lut.description ?? lut.title}
              className={`flex flex-col gap-1.5 rounded-[3px] border p-1.5 text-left transition-colors ${
                isSelected
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {/* 6-chip live graded studio color swatch strip */}
              <div
                data-lut-swatches={lut.id}
                className="flex h-5 w-full overflow-hidden rounded-[2px] border border-[rgba(0,0,0,0.45)]"
              >
                {swatches.map((swatch) => (
                  <span
                    key={swatch.label}
                    className="h-full flex-1"
                    style={{ backgroundColor: swatch.outputHex }}
                    title={`${swatch.label}: ${swatch.outputHex}`}
                  />
                ))}
              </div>

              <div className="flex items-start justify-between gap-1">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                    {getLutDisplayLabel(lut)}
                  </div>
                  <div className="truncate text-[9px] text-[var(--text-muted)]">{lut.title}</div>
                </div>
                <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.25 font-timecode text-[8px] text-[var(--text-secondary)]">
                  {lut.source === "custom" ? "CUSTOM" : formatLutDimensionBadge(lut)}
                </span>
              </div>
            </button>
          );
        })}

        {visibleLuts.length === 0 && (
          <div
            data-testid="lut-empty-category"
            className="col-span-2 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-4 text-center text-[11px] text-[var(--text-muted)]"
          >
            このカテゴリに該当する LUT はまだありません。「.cube 読み込み」から追加できます。
          </div>
        )}
      </div>
    </section>
  );
}
