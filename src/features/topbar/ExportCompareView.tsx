import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Image as ImageIcon,
  Play,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CompareImageExportCandidatesInput_Deserialize,
  ExportCandidateMetricsDto_Deserialize,
  ExportComparisonResultDto_Deserialize,
} from "../../generated/bindings";
import {
  type AdoptedCandidatePatch,
  buildCandidateAdoptPatch,
  buildCompareCandidates,
  COMPARE_BUDGET_PRESETS,
  COMPARE_CROP_PRESETS,
  COMPARE_ZOOM_LEVELS,
  type CompareBudgetPresetId,
  type CompareCheckerTheme,
  type CompareCropPresetId,
  type CompareRequireAlphaMode,
  type CompareZoomLevel,
  type CustomCompareCandidateConfig,
  type CustomCropInput,
  clampAvifSpeed,
  formatAlphaMatchRate,
  formatExactBytes,
  formatPsnrDb,
  formatSavingsPercent,
  formatSsim,
  isCandidateWithinBudget,
  isRecommendedCandidate,
  normalizePreviewPngDataUrl,
  parseTargetBudgetBytes,
  resolveCropRect,
} from "./exportCompareEngine";

export interface ExportCompareViewProps {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly currentAvifSpeed: number;
  readonly disabled?: boolean;
  readonly onCompare?: (
    input: CompareImageExportCandidatesInput_Deserialize,
  ) => Promise<ExportComparisonResultDto_Deserialize>;
  readonly onAdoptCandidate: (patch: AdoptedCandidatePatch) => void;
  readonly onBusyChange?: (busy: boolean) => void;
}

type SectionFeedback =
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "status"; readonly message: string }
  | null;

function checkerboardStyle(theme: CompareCheckerTheme): React.CSSProperties {
  if (theme === "light") {
    return {
      backgroundImage:
        "linear-gradient(45deg, #d8dee8 25%, transparent 25%), linear-gradient(-45deg, #d8dee8 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #d8dee8 75%), linear-gradient(-45deg, transparent 75%, #d8dee8 75%)",
      backgroundSize: "16px 16px",
      backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0",
      backgroundColor: "#f8fafc",
    };
  }
  return {
    backgroundImage:
      "linear-gradient(45deg, #2d323b 25%, transparent 25%), linear-gradient(-45deg, #2d323b 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #2d323b 75%), linear-gradient(-45deg, transparent 75%, #2d323b 75%)",
    backgroundSize: "16px 16px",
    backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0",
    backgroundColor: "#17191e",
  };
}

export function ExportCompareView({
  projectId,
  projectRevision,
  canvasWidth,
  canvasHeight,
  currentAvifSpeed,
  disabled = false,
  onCompare,
  onAdoptCandidate,
  onBusyChange,
}: ExportCompareViewProps) {
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState<CompareZoomLevel>(2);
  const [checkerTheme, setCheckerTheme] = useState<CompareCheckerTheme>("dark");
  const [cropPreset, setCropPreset] = useState<CompareCropPresetId>("center");
  const [customCrop, setCustomCrop] = useState<CustomCropInput>({
    x: "0",
    y: "0",
    width: String(Math.max(1, Math.min(256, Math.round(canvasWidth)))),
    height: String(Math.max(1, Math.min(256, Math.round(canvasHeight)))),
  });
  const [requireAlphaMode, setRequireAlphaMode] = useState<CompareRequireAlphaMode>("auto");
  const [budgetPreset, setBudgetPreset] = useState<CompareBudgetPresetId>("unlimited");
  const [customBudgetKb, setCustomBudgetKb] = useState("150");
  const [budgetOnly, setBudgetOnly] = useState(false);
  const [customCandidates, setCustomCandidates] = useState<CustomCompareCandidateConfig>({
    enabled: false,
    avifQuality: 70,
    avifSpeed: currentAvifSpeed,
    jpegQuality: 75,
  });
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ExportComparisonResultDto_Deserialize | null>(null);
  const [lastSignature, setLastSignature] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<SectionFeedback>(null);

  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      onBusyChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    onBusyChange?.(running);
  }, [onBusyChange, running]);

  const normalizedAvifSpeed = clampAvifSpeed(currentAvifSpeed);

  const currentSignature = useMemo(
    () =>
      JSON.stringify({
        projectId,
        projectRevision,
        canvasWidth,
        canvasHeight,
        currentAvifSpeed: normalizedAvifSpeed,
        cropPreset,
        customCrop: cropPreset === "custom" ? customCrop : null,
        requireAlphaMode,
        budgetPreset,
        customBudgetKb: budgetPreset === "custom" ? customBudgetKb : null,
        customCandidates,
      }),
    [
      budgetPreset,
      canvasHeight,
      canvasWidth,
      cropPreset,
      customBudgetKb,
      customCandidates,
      customCrop,
      normalizedAvifSpeed,
      projectId,
      projectRevision,
      requireAlphaMode,
    ],
  );

  const isStale = result !== null && lastSignature !== null && currentSignature !== lastSignature;

  const activeBudgetParsed = useMemo(
    () => parseTargetBudgetBytes(budgetPreset, customBudgetKb),
    [budgetPreset, customBudgetKb],
  );
  const activeTargetMaxBytes = activeBudgetParsed.ok ? activeBudgetParsed.targetMaxBytes : null;

  const visibleCandidates = useMemo(() => {
    if (!result) return [];
    if (!budgetOnly || activeTargetMaxBytes === null) return result.candidates;
    return result.candidates.filter((c) => isCandidateWithinBudget(c, activeTargetMaxBytes));
  }, [activeTargetMaxBytes, budgetOnly, result]);

  const handleRunCompare = async () => {
    if (disabled || running) return;

    const cropRes = resolveCropRect(cropPreset, customCrop, canvasWidth, canvasHeight);
    if (!cropRes.ok) {
      setFeedback({ kind: "error", message: cropRes.error });
      return;
    }

    const budgetRes = parseTargetBudgetBytes(budgetPreset, customBudgetKb);
    if (!budgetRes.ok) {
      setFeedback({ kind: "error", message: budgetRes.error });
      return;
    }

    const candRes = buildCompareCandidates(customCandidates, currentAvifSpeed);
    if (!candRes.ok) {
      setFeedback({ kind: "error", message: candRes.error });
      return;
    }

    if (!onCompare) {
      setFeedback({
        kind: "error",
        message:
          "画像比較エンジンはデスクトップアプリ（Tauri）実行時のみ利用できます。ブラウザプレビューでは実デコード比較を行えません。",
      });
      return;
    }

    const gen = ++generationRef.current;
    const signatureAtStart = currentSignature;
    setRunning(true);
    setFeedback(null);

    try {
      const response = await onCompare({
        projectId,
        candidates: candRes.candidates,
        targetMaxBytes: budgetRes.targetMaxBytes,
        crop: cropRes.crop,
        requireAlpha: requireAlphaMode === "auto" ? null : requireAlphaMode === "true",
        includePreviewBase64: true,
      });
      if (!mountedRef.current || gen !== generationRef.current) return;
      setResult(response);
      setLastSignature(signatureAtStart);
      setFeedback({
        kind: "status",
        message: `${response.candidates.length} 候補の実デコード比較が完了しました。`,
      });
    } catch (err) {
      if (!mountedRef.current || gen !== generationRef.current) return;
      const reason = err instanceof Error ? err.message : String(err);
      setFeedback({ kind: "error", message: `比較の実行に失敗しました: ${reason}` });
    } finally {
      if (mountedRef.current && gen === generationRef.current) {
        setRunning(false);
      }
    }
  };

  const handleAdopt = (candidate: ExportCandidateMetricsDto_Deserialize) => {
    const patch = buildCandidateAdoptPatch(candidate);
    onAdoptCandidate(patch);
    const details = [
      `形式 ${patch.format.toUpperCase()}`,
      patch.quality != null ? `品質 ${patch.quality}%` : "品質変更なし",
      patch.speed != null ? `速度 ${patch.speed}` : null,
    ]
      .filter(Boolean)
      .join(" / ");
    setFeedback({
      kind: "status",
      message: patch.alphaLost
        ? `「${patch.label}」を採用しました（${details}）。※透過消失警告ありの候補です。`
        : `「${patch.label}」を採用しました（${details}）。`,
    });
  };

  return (
    <section
      data-testid="export-compare-section"
      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
    >
      <button
        type="button"
        data-testid="export-compare-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">画質 × 容量の並列拡大比較</span>
        </span>
        <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-[var(--text-secondary)]">
          PNG / WebP / JPEG / AVIF
        </span>
      </button>

      {expanded && (
        <div className="space-y-2.5 border-t border-[var(--border-subtle)] p-2.5">
          {/* Controls row 1: Crop & Require Alpha */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[10px] text-[var(--text-secondary)]">比較クロップ領域</span>
              <select
                data-testid="compare-crop-preset"
                aria-label="比較クロップ領域"
                value={cropPreset}
                onChange={(e) => setCropPreset(e.target.value as CompareCropPresetId)}
                className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              >
                {COMPARE_CROP_PRESETS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[10px] text-[var(--text-secondary)]">透過保持要件</span>
              <select
                data-testid="compare-require-alpha"
                aria-label="透過保持要件"
                value={requireAlphaMode}
                onChange={(e) => setRequireAlphaMode(e.target.value as CompareRequireAlphaMode)}
                className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              >
                <option value="auto">自動（元画像が透過ありなら必須）</option>
                <option value="true">必須（透過消失候補を推奨外）</option>
                <option value="false">不要（透過なし掲載先向け）</option>
              </select>
            </label>
          </div>

          {cropPreset === "custom" && (
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {(
                [
                  { key: "x", label: "X (px)" },
                  { key: "y", label: "Y (px)" },
                  { key: "width", label: "幅 (px)" },
                  { key: "height", label: "高さ (px)" },
                ] as const
              ).map((field) => (
                <label key={field.key} className="block space-y-0.5">
                  <span className="text-[10px] text-[var(--text-secondary)]">{field.label}</span>
                  <input
                    type="number"
                    data-testid={`compare-crop-${field.key}`}
                    aria-label={`クロップ${field.label}`}
                    step={1}
                    min={field.key === "width" || field.key === "height" ? 1 : 0}
                    value={customCrop[field.key]}
                    onChange={(e) =>
                      setCustomCrop((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                  />
                </label>
              ))}
            </div>
          )}

          {/* Controls row 2: Budget filter */}
          <div className="space-y-1.5">
            <span className="block text-[10px] text-[var(--text-secondary)]">
              目標容量上限フィルタ（1 KB = 1024 B）
            </span>
            <div className="flex flex-wrap gap-1">
              {COMPARE_BUDGET_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`compare-budget-${preset.id}`}
                  aria-pressed={budgetPreset === preset.id}
                  onClick={() => setBudgetPreset(preset.id)}
                  className={`rounded-[3px] border px-2 py-1 text-[10px] font-medium ${
                    budgetPreset === preset.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {budgetPreset === "custom" && (
                <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                  <span>上限 (KB)</span>
                  <input
                    type="number"
                    data-testid="compare-budget-custom-kb"
                    aria-label="目標容量上限 KB"
                    min={0}
                    step={1}
                    value={customBudgetKb}
                    onChange={(e) => setCustomBudgetKb(e.target.value)}
                    className="w-[84px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                  />
                </label>
              )}
              <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  data-testid="compare-budget-only"
                  checked={budgetOnly}
                  onChange={(e) => setBudgetOnly(e.target.checked)}
                  className="accent-[var(--accent-focus)]"
                />
                <span>予算内のみ表示</span>
              </label>
            </div>
          </div>

          {/* Controls row 3: Custom candidates */}
          <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
            <label className="flex items-center gap-1.5 text-[10px] font-medium text-[var(--text-primary)]">
              <input
                type="checkbox"
                data-testid="compare-custom-toggle"
                checked={customCandidates.enabled}
                onChange={(e) =>
                  setCustomCandidates((prev) => ({ ...prev, enabled: e.target.checked }))
                }
                className="accent-[var(--accent-focus)]"
              />
              <span>任意品質の追加候補（AVIF / JPEG）を含めて比較</span>
            </label>
            {customCandidates.enabled && (
              <div className="grid grid-cols-3 gap-1.5">
                <label className="block space-y-0.5">
                  <span className="text-[10px] text-[var(--text-secondary)]">AVIF 品質</span>
                  <input
                    type="number"
                    data-testid="compare-custom-avif-quality"
                    aria-label="追加 AVIF 品質"
                    min={1}
                    max={100}
                    step={1}
                    value={customCandidates.avifQuality}
                    onChange={(e) =>
                      setCustomCandidates((prev) => ({
                        ...prev,
                        avifQuality: Number(e.target.value),
                      }))
                    }
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                  />
                </label>
                <label className="block space-y-0.5">
                  <span className="text-[10px] text-[var(--text-secondary)]">AVIF 速度</span>
                  <input
                    type="number"
                    data-testid="compare-custom-avif-speed"
                    aria-label="追加 AVIF 速度"
                    min={1}
                    max={10}
                    step={1}
                    value={customCandidates.avifSpeed}
                    onChange={(e) =>
                      setCustomCandidates((prev) => ({
                        ...prev,
                        avifSpeed: Number(e.target.value),
                      }))
                    }
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                  />
                </label>
                <label className="block space-y-0.5">
                  <span className="text-[10px] text-[var(--text-secondary)]">JPEG 品質</span>
                  <input
                    type="number"
                    data-testid="compare-custom-jpeg-quality"
                    aria-label="追加 JPEG 品質"
                    min={1}
                    max={100}
                    step={1}
                    value={customCandidates.jpegQuality}
                    onChange={(e) =>
                      setCustomCandidates((prev) => ({
                        ...prev,
                        jpegQuality: Number(e.target.value),
                      }))
                    }
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                  />
                </label>
              </div>
            )}
          </div>

          {/* Controls row 4: Zoom, Checkerboard & Run button */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex items-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
                {COMPARE_ZOOM_LEVELS.map((z) => (
                  <button
                    key={z}
                    type="button"
                    data-testid={`compare-zoom-${z}x`}
                    aria-pressed={zoom === z}
                    onClick={() => setZoom(z)}
                    className={`rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums ${
                      zoom === z
                        ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {z}x
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
                <button
                  type="button"
                  data-testid="compare-checker-dark"
                  aria-pressed={checkerTheme === "dark"}
                  onClick={() => setCheckerTheme("dark")}
                  className={`rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium ${
                    checkerTheme === "dark"
                      ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  ダーク背景
                </button>
                <button
                  type="button"
                  data-testid="compare-checker-light"
                  aria-pressed={checkerTheme === "light"}
                  onClick={() => setCheckerTheme("light")}
                  className={`rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium ${
                    checkerTheme === "light"
                      ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  ライト背景
                </button>
              </div>
            </div>

            <button
              type="button"
              data-testid="compare-run-btn"
              disabled={disabled || running}
              onClick={() => void handleRunCompare()}
              className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:opacity-90 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Play className="h-3 w-3 shrink-0" />
              <span>{running ? "比較中..." : "比較を実行"}</span>
            </button>
          </div>

          {/* Exclusive feedback scoped to compare section */}
          {feedback?.kind === "error" && (
            <div
              role="alert"
              data-testid="compare-feedback-alert"
              className="flex items-start gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words leading-relaxed">{feedback.message}</span>
            </div>
          )}
          {feedback?.kind === "status" && (
            <div
              role="status"
              data-testid="compare-feedback-status"
              className="flex items-start gap-1.5 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2.5 py-1.5 text-[10px] text-[var(--tone-emerald-fg)]"
            >
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words leading-relaxed">{feedback.message}</span>
            </div>
          )}

          {isStale && (
            <div
              data-testid="compare-stale-banner"
              className="flex items-center gap-1.5 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-1.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>条件が変更されました。再比較して最新結果を確認してください。</span>
            </div>
          )}

          {/* Comparison results */}
          {result && (
            <div data-testid="compare-results" className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
                <span className="tabular-nums">
                  比較領域: x={result.comparedRegion.x}, y={result.comparedRegion.y},{" "}
                  {result.comparedRegion.width}×{result.comparedRegion.height} px · 基準 PNG:{" "}
                  {formatExactBytes(result.baselinePngBytes)}
                </span>
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]">
                    元画像透過: {result.sourceHasAlpha ? "あり" : "なし"}
                  </span>
                  <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]">
                    透過必須判定: {result.requireAlphaEffective ? "有効" : "無効"}
                  </span>
                </span>
              </div>

              {result.recommendedIndex == null && (
                <div
                  data-testid="compare-no-recommendation"
                  className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-1.5 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  条件を満たす推奨候補はありません（予算超過または透過消失に該当）。
                </div>
              )}

              {visibleCandidates.length === 0 ? (
                <div className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-3 text-center text-[10px] text-[var(--text-muted)]">
                  予算上限内の候補がありません。「予算内のみ表示」を解除すると全候補を確認できます。
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {visibleCandidates.map((candidate) => {
                    const recommended = isRecommendedCandidate(candidate, result);
                    const withinBudget = isCandidateWithinBudget(candidate, activeTargetMaxBytes);
                    const previewSrc = normalizePreviewPngDataUrl(candidate.previewPngBase64);
                    return (
                      <article
                        key={`${candidate.index}-${candidate.label}`}
                        data-testid={`compare-card-${candidate.index}`}
                        data-recommended={recommended ? "true" : "false"}
                        data-alpha-lost={candidate.alphaLost ? "true" : "false"}
                        className={`space-y-1.5 rounded-[3px] border p-2 ${
                          recommended
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)]"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="min-w-0 truncate text-[11px] font-semibold text-[var(--text-primary)]">
                            {candidate.label}
                          </span>
                          <div className="flex flex-wrap items-center gap-1">
                            {recommended && (
                              <span
                                data-testid={`compare-recommended-badge-${candidate.index}`}
                                className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-blue-fg)]"
                              >
                                <Sparkles className="h-2.5 w-2.5 shrink-0" />
                                推奨
                              </span>
                            )}
                            {activeTargetMaxBytes !== null && (
                              <span
                                data-testid={`compare-budget-badge-${candidate.index}`}
                                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                                  withinBudget
                                    ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                                    : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                                }`}
                              >
                                {withinBudget ? "予算内" : "予算超過"}
                              </span>
                            )}
                            {candidate.alphaLost && (
                              <span
                                data-testid={`compare-alpha-lost-${candidate.index}`}
                                className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--btn-danger-fg)]"
                              >
                                <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                                透過消失
                              </span>
                            )}
                          </div>
                        </div>

                        <div
                          data-testid={`compare-preview-${candidate.index}`}
                          data-checker={checkerTheme}
                          data-zoom={zoom}
                          style={checkerboardStyle(checkerTheme)}
                          className="relative flex h-[112px] w-full items-center justify-center overflow-hidden rounded-[2px] border border-[var(--border-default)]"
                        >
                          {previewSrc ? (
                            <img
                              src={previewSrc}
                              alt={`${candidate.label} 拡大プレビュー`}
                              draggable={false}
                              style={{
                                transform: `scale(${zoom})`,
                                transformOrigin: "center center",
                                imageRendering: zoom >= 2 ? "pixelated" : "auto",
                              }}
                              className="max-h-full max-w-full object-contain"
                            />
                          ) : (
                            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
                              プレビュー画像なし
                            </span>
                          )}
                        </div>

                        <dl className="m-0 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] tabular-nums">
                          <div className="flex justify-between gap-1">
                            <dt className="text-[var(--text-muted)]">容量</dt>
                            <dd className="m-0 text-right font-medium text-[var(--text-primary)]">
                              {formatExactBytes(candidate.byteSize)}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-1">
                            <dt className="text-[var(--text-muted)]">PNG 比</dt>
                            <dd className="m-0 text-right font-medium text-[var(--text-primary)]">
                              {formatSavingsPercent(candidate.savingsVsPngPercent)}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-1">
                            <dt className="text-[var(--text-muted)]">PSNR</dt>
                            <dd className="m-0 text-right font-medium text-[var(--text-primary)]">
                              {formatPsnrDb(candidate.psnrDb)}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-1">
                            <dt className="text-[var(--text-muted)]">SSIM</dt>
                            <dd className="m-0 text-right font-medium text-[var(--text-primary)]">
                              {formatSsim(candidate.ssim)}
                            </dd>
                          </div>
                          <div className="col-span-2 flex justify-between gap-1">
                            <dt className="text-[var(--text-muted)]">透過一致率</dt>
                            <dd className="m-0 text-right font-medium text-[var(--text-primary)]">
                              {formatAlphaMatchRate(candidate.alphaMatchRate)}
                            </dd>
                          </div>
                        </dl>

                        <button
                          type="button"
                          data-testid={`compare-adopt-${candidate.index}`}
                          disabled={disabled || running}
                          onClick={() => handleAdopt(candidate)}
                          className="inline-flex w-full items-center justify-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Check className="h-3 w-3 shrink-0" />
                          <span>この設定を採用</span>
                        </button>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
