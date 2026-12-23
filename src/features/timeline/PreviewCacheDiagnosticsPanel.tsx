import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Gauge,
  Layers,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { TimelineSnapshotDto_Serialize } from "../../generated/bindings";
import {
  type CacheBenchmarkProfile,
  type CacheBenchmarkReport,
  type CacheBudgetThresholds,
  type CacheInvalidationReport,
  collectSegmentSourceDependencies,
  DEFAULT_LONG_FORM_CACHE_BUDGET,
  DEFAULT_SHORT_FORM_CACHE_BUDGET,
  type PreviewCachePlan,
  type SegmentSourceDependency,
  verifyNoStaleCacheSegments,
} from "./previewCacheStore";

export interface PreviewCacheDiagnosticsPanelProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly timeline: TimelineSnapshotDto_Serialize | null;
  readonly plan: PreviewCachePlan | null;
  readonly lastInvalidation?: CacheInvalidationReport | null;
  readonly benchmarkReport?: CacheBenchmarkReport | null;
  readonly observedSegmentHashes?: Readonly<Record<number, string>> | null;
  readonly liveBaselineWaitMs?: number | null;
  readonly liveLatestWaitMs?: number | null;
  readonly liveDroppedFrames?: number;
  readonly liveExportDurationMs?: number | null;
  readonly onReinspectCache?: () => void;
  readonly onRunBenchmark?: (profile: CacheBenchmarkProfile) => void;
}

export type LiveMetricStatus = "pass" | "fail" | "unmeasured";

export interface ObservedMetricRow {
  readonly metricKey:
    | "display_wait_ms"
    | "dropped_frames"
    | "peak_memory_mb"
    | "export_duration_ms"
    | "cache_hit_ratio";
  readonly labelJa: string;
  readonly unit: string;
  readonly beforeDisplay: string;
  readonly afterDisplay: string;
  readonly budgetDisplay: string;
  readonly status: LiveMetricStatus;
}

function formatSegmentTimeRange(startMs: number, endMs: number): string {
  const fmt = (ms: number) => {
    const totalSec = Math.max(0, Math.floor(ms / 1_000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  };
  return `${fmt(startMs)} – ${fmt(endMs)}`;
}

function formatMetricValue(value: number, unit: string): string {
  if (unit === "コマ") {
    return `${Math.round(value)}${unit}`;
  }
  if (unit === "%") {
    return `${value.toFixed(1)}%`;
  }
  return `${value.toFixed(1)}${unit}`;
}

function readBrowserJsHeapMb(): number | null {
  const perf = globalThis.performance as
    | (Performance & { memory?: { usedJSHeapSize?: number } })
    | undefined;
  const usedBytes = perf?.memory?.usedJSHeapSize;
  if (typeof usedBytes === "number" && Number.isFinite(usedBytes) && usedBytes > 0) {
    return usedBytes / (1024 * 1024);
  }
  return null;
}

/**
 * Builds honest, strictly non-fabricated metric comparison rows from either a recorded
 * `CacheBenchmarkReport` or live observed monitor timings/telemetry (marking unmeasured
 * metrics explicitly as `unmeasured` instead of synthesizing placeholder numbers).
 */
export function buildObservedMetricsRows(params: {
  readonly benchmarkReport: CacheBenchmarkReport | null;
  readonly plan: PreviewCachePlan | null;
  readonly lastInvalidation: CacheInvalidationReport | null;
  readonly budgets: CacheBudgetThresholds;
  readonly liveBaselineWaitMs: number | null;
  readonly liveLatestWaitMs: number | null;
  readonly liveDroppedFrames: number;
  readonly liveExportDurationMs: number | null;
  readonly liveMemoryMb: number | null;
}): readonly ObservedMetricRow[] {
  const {
    benchmarkReport,
    plan,
    lastInvalidation,
    budgets,
    liveBaselineWaitMs,
    liveLatestWaitMs,
    liveDroppedFrames,
    liveExportDurationMs,
    liveMemoryMb,
  } = params;

  if (benchmarkReport) {
    return benchmarkReport.verdicts.map((v) => ({
      metricKey: v.metricKey,
      labelJa: v.labelJa,
      unit: v.unit,
      beforeDisplay: formatMetricValue(v.beforeValue, v.unit),
      afterDisplay: formatMetricValue(v.afterValue, v.unit),
      budgetDisplay:
        v.metricKey === "cache_hit_ratio"
          ? `${v.budgetLimit.toFixed(0)}% 以上`
          : `${formatMetricValue(v.budgetLimit, v.unit)} 以下`,
      status: v.withinBudget ? "pass" : "fail",
    }));
  }

  const waitAfterVal = liveLatestWaitMs;
  let waitStatus: LiveMetricStatus = "unmeasured";
  if (waitAfterVal !== null) {
    const withinMax = waitAfterVal <= budgets.maxDisplayWaitMs;
    const improved =
      !budgets.requireWaitImprovement ||
      liveBaselineWaitMs === null ||
      waitAfterVal < liveBaselineWaitMs;
    waitStatus = withinMax && improved ? "pass" : "fail";
  } else if (liveBaselineWaitMs !== null) {
    waitStatus = liveBaselineWaitMs <= budgets.maxDisplayWaitMs ? "pass" : "fail";
  }

  const dropsStatus: LiveMetricStatus =
    liveDroppedFrames <= budgets.maxDroppedFrames ? "pass" : "fail";

  const memStatus: LiveMetricStatus =
    liveMemoryMb === null
      ? "unmeasured"
      : liveMemoryMb <= budgets.maxPeakMemoryMb
        ? "pass"
        : "fail";

  const exportStatus: LiveMetricStatus =
    liveExportDurationMs === null
      ? "unmeasured"
      : liveExportDurationMs <= budgets.maxExportDurationMs
        ? "pass"
        : "fail";

  const hitRatioPct = lastInvalidation
    ? lastInvalidation.cacheHitRatio * 100
    : plan && plan.totalCount > 0
      ? (plan.readyCount / plan.totalCount) * 100
      : null;
  const hitStatus: LiveMetricStatus =
    hitRatioPct === null
      ? "unmeasured"
      : hitRatioPct >= budgets.minCacheHitRatioAfterEdit * 100
        ? "pass"
        : "fail";

  return [
    {
      metricKey: "display_wait_ms",
      labelJa: "表示待ち時間",
      unit: "ms",
      beforeDisplay:
        liveBaselineWaitMs !== null ? formatMetricValue(liveBaselineWaitMs, "ms") : "未計測",
      afterDisplay: waitAfterVal !== null ? formatMetricValue(waitAfterVal, "ms") : "未計測",
      budgetDisplay: `${formatMetricValue(budgets.maxDisplayWaitMs, "ms")} 以下`,
      status: waitStatus,
    },
    {
      metricKey: "dropped_frames",
      labelJa: "飛んだコマ数",
      unit: "コマ",
      beforeDisplay: "—",
      afterDisplay: formatMetricValue(liveDroppedFrames, "コマ"),
      budgetDisplay: `${formatMetricValue(budgets.maxDroppedFrames, "コマ")} 以下`,
      status: dropsStatus,
    },
    {
      metricKey: "peak_memory_mb",
      labelJa: "最大使用メモリ",
      unit: "MB",
      beforeDisplay: "—",
      afterDisplay: liveMemoryMb !== null ? formatMetricValue(liveMemoryMb, "MB") : "未計測",
      budgetDisplay: `${formatMetricValue(budgets.maxPeakMemoryMb, "MB")} 以下`,
      status: memStatus,
    },
    {
      metricKey: "export_duration_ms",
      labelJa: "納品映像書き出し時間",
      unit: "ms",
      beforeDisplay: "—",
      afterDisplay:
        liveExportDurationMs !== null ? formatMetricValue(liveExportDurationMs, "ms") : "未計測",
      budgetDisplay: `${formatMetricValue(budgets.maxExportDurationMs, "ms")} 以下`,
      status: exportStatus,
    },
    {
      metricKey: "cache_hit_ratio",
      labelJa: "キャッシュ再利用率",
      unit: "%",
      beforeDisplay: "0.0%",
      afterDisplay: hitRatioPct !== null ? formatMetricValue(hitRatioPct, "%") : "未計測",
      budgetDisplay: `${(budgets.minCacheHitRatioAfterEdit * 100).toFixed(0)}% 以上`,
      status: hitStatus,
    },
  ];
}

export function PreviewCacheDiagnosticsPanel({
  open,
  onClose,
  timeline,
  plan,
  lastInvalidation = null,
  benchmarkReport = null,
  observedSegmentHashes = null,
  liveBaselineWaitMs = null,
  liveLatestWaitMs = null,
  liveDroppedFrames = 0,
  liveExportDurationMs = null,
  onReinspectCache,
  onRunBenchmark,
}: PreviewCacheDiagnosticsPanelProps) {
  const defaultProfile: CacheBenchmarkProfile =
    (timeline?.totalDurationMs ?? 0) >= 30_000 ? "long_form" : "short_form";
  const [selectedProfile, setSelectedProfile] = useState<CacheBenchmarkProfile>(defaultProfile);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionStatusMessage, setActionStatusMessage] = useState<string | null>(null);
  const [actionErrorMessage, setActionErrorMessage] = useState<string | null>(null);

  const modalRootRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const actionBusyRef = useRef(false);
  const isClosingRef = useRef(false);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const backdropGuardRef = useRef<ReturnType<typeof createDualBackdropCloseGuard> | null>(null);
  if (!backdropGuardRef.current) {
    backdropGuardRef.current = createDualBackdropCloseGuard({
      isBusy: () => actionBusyRef.current || isClosingRef.current,
      onClose: () => {
        if (actionBusyRef.current || isClosingRef.current) return;
        isClosingRef.current = true;
        onCloseRef.current();
      },
    });
  }

  // Sync default profile and invalidate pending async feedback whenever open or timeline changes.
  const prevLifecycleRef = useRef<{ open: boolean; timeline: typeof timeline }>({
    open,
    timeline,
  });
  useEffect(() => {
    const changed =
      prevLifecycleRef.current.open !== open || prevLifecycleRef.current.timeline !== timeline;
    prevLifecycleRef.current = { open, timeline };
    if (changed) {
      generationRef.current += 1;
      actionBusyRef.current = false;
      isClosingRef.current = false;
      setActionBusy(false);
      setActionStatusMessage(null);
      setActionErrorMessage(null);
      backdropGuardRef.current?.reset();
      if (open) {
        setSelectedProfile(defaultProfile);
      }
    }
    return () => {
      backdropGuardRef.current?.reset();
    };
  }, [open, timeline, defaultProfile]);

  // 共通 Escape スタックへ登録（処理中は誤閉鎖抑止 → 入力欄離脱 → モーダル閉鎖）
  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (actionBusyRef.current) return;
      if (blurFocusedTextEntryInModal(modalRootRef.current)) return;
      if (isClosingRef.current) return;
      isClosingRef.current = true;
      onCloseRef.current();
    });
  }, [open]);

  const runGuardedAction = (
    fn: () => void | Promise<void>,
    successText: string,
    errorText: string,
  ) => {
    if (actionBusyRef.current) return;
    actionBusyRef.current = true;
    const myGen = ++generationRef.current;
    setActionErrorMessage(null);
    setActionStatusMessage(null);
    try {
      const maybePromise = fn();
      if (maybePromise && typeof (maybePromise as Promise<void>).then === "function") {
        setActionBusy(true);
        (maybePromise as Promise<void>).then(
          () => {
            if (!mountedRef.current || generationRef.current !== myGen) return;
            actionBusyRef.current = false;
            setActionBusy(false);
            setActionStatusMessage(successText);
          },
          (err: unknown) => {
            if (!mountedRef.current || generationRef.current !== myGen) return;
            actionBusyRef.current = false;
            setActionBusy(false);
            const detail = err instanceof Error && err.message.trim() ? `（${err.message}）` : "";
            setActionErrorMessage(`${errorText}${detail}`);
          },
        );
      } else {
        actionBusyRef.current = false;
        setActionStatusMessage(successText);
      }
    } catch (err: unknown) {
      if (!mountedRef.current || generationRef.current !== myGen) return;
      actionBusyRef.current = false;
      setActionBusy(false);
      const detail = err instanceof Error && err.message.trim() ? `（${err.message}）` : "";
      setActionErrorMessage(`${errorText}${detail}`);
    }
  };

  const dependencies: SegmentSourceDependency[] = useMemo(() => {
    if (!timeline) return [];
    return collectSegmentSourceDependencies(timeline, plan?.segmentDurationMs);
  }, [timeline, plan?.segmentDurationMs]);

  const stalenessCheck = useMemo(() => {
    if (!plan || !observedSegmentHashes || Object.keys(observedSegmentHashes).length === 0) {
      return null;
    }
    return verifyNoStaleCacheSegments({
      expectedPlan: plan,
      observedSegmentHashes,
      framesPerSegment: Math.max(1, Math.round((plan.segmentDurationMs / 1_000) * plan.fps)),
    });
  }, [plan, observedSegmentHashes]);

  const activeBenchmark =
    benchmarkReport && benchmarkReport.profile === selectedProfile ? benchmarkReport : null;
  const budgets =
    selectedProfile === "long_form"
      ? DEFAULT_LONG_FORM_CACHE_BUDGET
      : DEFAULT_SHORT_FORM_CACHE_BUDGET;
  const liveMemoryMb = useMemo(() => (open ? readBrowserJsHeapMb() : null), [open]);

  const metricRows = useMemo(
    () =>
      buildObservedMetricsRows({
        benchmarkReport: activeBenchmark,
        plan,
        lastInvalidation,
        budgets,
        liveBaselineWaitMs,
        liveLatestWaitMs,
        liveDroppedFrames,
        liveExportDurationMs,
        liveMemoryMb,
      }),
    [
      activeBenchmark,
      plan,
      lastInvalidation,
      budgets,
      liveBaselineWaitMs,
      liveLatestWaitMs,
      liveDroppedFrames,
      liveExportDurationMs,
      liveMemoryMb,
    ],
  );

  if (!open) return null;

  const invalidatedSet = new Set(lastInvalidation?.invalidatedIndices ?? []);
  const invalidationStale = lastInvalidation?.staleHashCount ?? 0;
  const observedStale = stalenessCheck?.staleFrameCount ?? 0;
  const hasStaleObservation =
    activeBenchmark !== null || stalenessCheck !== null || lastInvalidation !== null;
  const staleCount =
    activeBenchmark !== null ? activeBenchmark.staleFrameCount : observedStale + invalidationStale;
  const hitRatioPct = plan && plan.totalCount > 0 ? (plan.readyCount / plan.totalCount) * 100 : 0;

  const hasAnyFail = metricRows.some((r) => r.status === "fail") || staleCount > 0;
  const allMeasuredPassed =
    activeBenchmark !== null
      ? activeBenchmark.passed
      : metricRows.every((r) => r.status === "pass") && staleCount === 0;
  const overallState: "pass" | "monitoring" | "fail" = hasAnyFail
    ? "fail"
    : allMeasuredPassed
      ? "pass"
      : "monitoring";

  const summaryText = activeBenchmark
    ? activeBenchmark.summaryJa
    : overallState === "fail"
      ? `要確認（古い絵 ${staleCount} コマ / 基準超過項目あり）`
      : overallState === "pass"
        ? `許容範囲内（古い絵 0 コマ・ヒット率 ${hitRatioPct.toFixed(1)}%）`
        : "実測済みの監視項目はすべて基準内です（未実行の項目は「未計測」として表示）";

  return (
    <div
      ref={modalRootRef}
      data-testid="preview-cache-diagnostics-panel"
      role="dialog"
      aria-modal="true"
      aria-label="キャッシュ整合・性能診断"
      onMouseDown={(event) => {
        backdropGuardRef.current?.mouseDown({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onMouseUp={(event) => {
        backdropGuardRef.current?.mouseUp({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerDown={(event) => {
        backdropGuardRef.current?.pointerDown({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerUp={(event) => {
        backdropGuardRef.current?.pointerUp({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerCancel={(event) => {
        backdropGuardRef.current?.pointerCancel(event.pointerId);
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-2 sm:p-4"
    >
      <div className="flex max-h-[88vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-popover)] text-[var(--text-primary)] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--tone-cyan-fg)]" />
            <h2 className="text-[13px] font-semibold">プレビューキャッシュ整合・性能比較</h2>
            <span
              data-testid="cache-diagnostics-stale-badge"
              data-stale-count={String(staleCount)}
              data-observed={hasStaleObservation ? "true" : "false"}
              className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold ${
                !hasStaleObservation
                  ? "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  : staleCount === 0
                    ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              }`}
            >
              {!hasStaleObservation ? (
                <span>未観測（再生で検証）</span>
              ) : staleCount === 0 ? (
                <>
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                  <span>古い絵 0 コマ</span>
                </>
              ) : (
                <>
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span>古い絵 {staleCount} コマ検出</span>
                </>
              )}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onReinspectCache && (
              <button
                type="button"
                disabled={actionBusy}
                data-testid="cache-diagnostics-reinspect-button"
                onClick={() =>
                  runGuardedAction(
                    onReinspectCache,
                    "素材変更の再点検が完了しました。",
                    "素材変更の再点検に失敗しました。",
                  )
                }
                className="inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <RefreshCw className={`h-3 w-3 shrink-0 ${actionBusy ? "animate-spin" : ""}`} />
                <span>{actionBusy ? "点検中..." : "素材変更を再点検"}</span>
              </button>
            )}
            <button
              type="button"
              disabled={actionBusy}
              data-testid="cache-diagnostics-close-button"
              onClick={() => {
                if (actionBusyRef.current || isClosingRef.current) return;
                isClosingRef.current = true;
                onCloseRef.current();
              }}
              aria-label="キャッシュ診断を閉じる"
              className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 text-[11px]">
          {actionErrorMessage && (
            <div
              role="alert"
              data-testid="cache-diagnostics-error-banner"
              className="flex items-start gap-2 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 py-2 text-[11px] text-[var(--btn-danger-fg)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words">{actionErrorMessage}</span>
            </div>
          )}
          {actionStatusMessage && !actionErrorMessage && (
            <div
              role="status"
              aria-live="polite"
              data-testid="cache-diagnostics-status-banner"
              className="flex items-start gap-2 rounded-[4px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-3 py-2 text-[11px] text-[var(--tone-emerald-fg)]"
            >
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words">{actionStatusMessage}</span>
            </div>
          )}
          {/* Summary Strip */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
              <div className="text-[10px] text-[var(--text-secondary)]">キャッシュ済み区間</div>
              <div
                data-testid="cache-diagnostics-ready-summary"
                className="mt-1 font-timecode text-[15px] font-semibold text-[var(--text-primary)]"
              >
                {plan ? `${plan.readyCount} / ${plan.totalCount}` : "0 / 0"}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">
                再利用率 {hitRatioPct.toFixed(1)}%
              </div>
            </div>

            <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
              <div className="text-[10px] text-[var(--text-secondary)]">部分無効化（影響区間）</div>
              <div
                data-testid="cache-diagnostics-invalidated-count"
                className="mt-1 font-timecode text-[15px] font-semibold text-[var(--text-primary)]"
              >
                {lastInvalidation
                  ? `${lastInvalidation.invalidatedIndices.length} 区間`
                  : `${Math.max(0, (plan?.totalCount ?? 0) - (plan?.readyCount ?? 0))} 区間`}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">無関係区間はヒット維持</div>
            </div>

            <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
              <div className="text-[10px] text-[var(--text-secondary)]">再生解像度・速度</div>
              <div className="mt-1 font-timecode text-[15px] font-semibold text-[var(--text-primary)]">
                {plan ? `${plan.width}×${plan.height}` : "—"}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">
                {plan
                  ? `${plan.fps}fps / ${(plan.totalDurationMs / 1_000).toFixed(1)}秒`
                  : "未計測"}
              </div>
            </div>

            <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
              <div className="text-[10px] text-[var(--text-secondary)]">許容範囲の総合判定</div>
              <div
                data-testid="cache-diagnostics-overall-verdict"
                data-passed={overallState === "pass" ? "true" : "false"}
                data-verdict-state={overallState}
                className={`mt-1 text-[14px] font-bold ${
                  overallState === "pass"
                    ? "text-[var(--status-ok)]"
                    : overallState === "fail"
                      ? "text-[var(--btn-danger-fg)]"
                      : "text-[var(--tone-cyan-fg)]"
                }`}
              >
                {overallState === "pass"
                  ? "合格（許容範囲内）"
                  : overallState === "fail"
                    ? "要確認（超過あり）"
                    : "監視中（基準内）"}
              </div>
              <div className="truncate text-[10px] text-[var(--text-muted)]">
                {selectedProfile === "long_form" ? "長尺基準（60秒）" : "短尺基準（10秒）"}
              </div>
            </div>
          </div>

          {/* Benchmark Profile Toggle & Before/After Table */}
          <section className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Gauge className="h-3.5 w-3.5 text-[var(--tone-cyan-fg)]" />
                <span>修正前後の 5 指標比較・許容範囲判定</span>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="inline-flex rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
                  <button
                    type="button"
                    disabled={actionBusy}
                    aria-pressed={selectedProfile === "short_form"}
                    data-testid="cache-profile-short-button"
                    onClick={() => {
                      if (actionBusyRef.current) return;
                      setSelectedProfile("short_form");
                      if (onRunBenchmark) {
                        runGuardedAction(
                          () => onRunBenchmark("short_form"),
                          "短尺基準の計測が完了しました。",
                          "短尺基準の計測に失敗しました。",
                        );
                      }
                    }}
                    className={`rounded-[2px] border border-transparent px-2 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      selectedProfile === "short_form"
                        ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    短尺基準 (10秒)
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    aria-pressed={selectedProfile === "long_form"}
                    data-testid="cache-profile-long-button"
                    onClick={() => {
                      if (actionBusyRef.current) return;
                      setSelectedProfile("long_form");
                      if (onRunBenchmark) {
                        runGuardedAction(
                          () => onRunBenchmark("long_form"),
                          "長尺基準の計測が完了しました。",
                          "長尺基準の計測に失敗しました。",
                        );
                      }
                    }}
                    className={`rounded-[2px] border border-transparent px-2 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      selectedProfile === "long_form"
                        ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    長尺基準 (60秒)
                  </button>
                </div>
              </div>
            </div>

            {plan && plan.totalCount > 0 ? (
              <div className="overflow-x-auto p-3">
                <p
                  data-testid="cache-diagnostics-summary-text"
                  className="mb-2.5 text-[11px] text-[var(--text-secondary)]"
                >
                  {summaryText}
                </p>
                <table
                  data-testid="cache-diagnostics-benchmark-table"
                  className="w-full min-w-[440px] border-collapse text-left text-[11px]"
                >
                  <thead>
                    <tr className="border-b border-[var(--border-default)] text-[10px] text-[var(--text-secondary)]">
                      <th className="py-1.5 pr-2 font-medium">評価指標</th>
                      <th className="px-2 py-1.5 text-right font-medium">修正前（初回）</th>
                      <th className="px-2 py-1.5 text-right font-medium">修正後（再利用）</th>
                      <th className="px-2 py-1.5 text-right font-medium">事前許容上限</th>
                      <th className="py-1.5 pl-2 text-right font-medium">判定</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metricRows.map((row) => (
                      <tr
                        key={row.metricKey}
                        data-testid={`cache-verdict-row-${row.metricKey}`}
                        data-within-budget={
                          row.status === "pass"
                            ? "true"
                            : row.status === "fail"
                              ? "false"
                              : "unmeasured"
                        }
                        className="border-b border-[var(--border-subtle)] last:border-b-0"
                      >
                        <td className="py-1.5 pr-2 font-medium text-[var(--text-primary)]">
                          {row.labelJa}
                        </td>
                        <td className="px-2 py-1.5 text-right font-timecode text-[var(--text-secondary)]">
                          {row.beforeDisplay}
                        </td>
                        <td className="px-2 py-1.5 text-right font-timecode font-semibold text-[var(--text-primary)]">
                          {row.afterDisplay}
                        </td>
                        <td className="px-2 py-1.5 text-right font-timecode text-[var(--text-muted)]">
                          {row.budgetDisplay}
                        </td>
                        <td className="py-1.5 pl-2 text-right">
                          <span
                            className={`inline-flex rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${
                              row.status === "pass"
                                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                                : row.status === "fail"
                                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                            }`}
                          >
                            {row.status === "pass"
                              ? "合格"
                              : row.status === "fail"
                                ? "超過"
                                : "未計測"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-3 text-[11px] text-[var(--text-muted)]">
                タイムラインにクリップを配置すると、修正前後の性能比較を表示します。
              </div>
            )}
          </section>

          {/* Impacted Segments List */}
          <section className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Activity className="h-3.5 w-3.5 text-[var(--tone-cyan-fg)]" />
                <span>区間ごとのキャッシュ状態と使用素材</span>
              </div>
              <span className="text-[10px] text-[var(--text-muted)]">
                全 {plan?.segments.length ?? 0} 区間（2秒単位）
              </span>
            </div>
            {plan && plan.segments.length > 0 ? (
              <div
                data-testid="cache-diagnostics-segment-list"
                className="max-h-[210px] divide-y divide-[var(--border-subtle)] overflow-y-auto"
              >
                {plan.segments.map((seg) => {
                  const dep = dependencies[seg.index];
                  const isInvalidated = invalidatedSet.has(seg.index) || seg.state !== "ready";
                  return (
                    <div
                      key={`diag-seg-${seg.index}`}
                      data-testid={`cache-diagnostics-segment-row-${seg.index}`}
                      data-segment-state={seg.state}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="w-[54px] shrink-0 font-timecode text-[10px] font-semibold text-[var(--text-primary)]">
                          区間 {seg.index + 1}
                        </span>
                        <span className="shrink-0 font-timecode text-[10px] text-[var(--text-secondary)]">
                          {formatSegmentTimeRange(seg.startMs, seg.endMs)}
                        </span>
                        {dep?.includesCompoundClip && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-purple-fg)]">
                            <Layers className="h-2.5 w-2.5 shrink-0" />
                            <span>複合クリップ</span>
                          </span>
                        )}
                        <span className="truncate text-[10px] text-[var(--text-muted)]">
                          {dep && dep.sourceLabels.length > 0
                            ? dep.sourceLabels.join(" / ")
                            : "背景のみ"}
                        </span>
                      </div>
                      <span
                        className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${
                          !isInvalidated
                            ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                            : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        }`}
                      >
                        {seg.state === "ready"
                          ? "キャッシュ済（ヒット）"
                          : seg.state === "rendering"
                            ? "再生成中"
                            : seg.state === "error"
                              ? "再生成エラー"
                              : "再生成対象（無効化）"}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-3 text-[11px] text-[var(--text-muted)]">
                現在キャッシュ対象の区間はありません。
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
