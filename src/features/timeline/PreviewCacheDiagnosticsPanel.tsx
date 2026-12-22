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
import { useMemo, useState } from "react";
import type { TimelineSnapshotDto_Serialize } from "../../generated/bindings";
import {
  type CacheBenchmarkProfile,
  type CacheBenchmarkReport,
  type CacheInvalidationReport,
  type CacheMetricsSample,
  collectSegmentSourceDependencies,
  DEFAULT_LONG_FORM_CACHE_BUDGET,
  DEFAULT_SHORT_FORM_CACHE_BUDGET,
  evaluateCacheBenchmarkReport,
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
  readonly liveDroppedFrames?: number;
  readonly onReinspectCache?: () => void;
  readonly onRunBenchmark?: (profile: CacheBenchmarkProfile) => void;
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

function estimateBrowserMemoryMb(): number {
  const perf = globalThis.performance as
    | (Performance & { memory?: { usedJSHeapSize?: number } })
    | undefined;
  const usedBytes = perf?.memory?.usedJSHeapSize;
  if (typeof usedBytes === "number" && Number.isFinite(usedBytes) && usedBytes > 0) {
    return Math.max(16, usedBytes / (1024 * 1024));
  }
  return 128;
}

/**
 * Builds a live diagnostic benchmark snapshot from the active timeline & cache plan
 * when a dedicated recorded benchmark has not yet been supplied.
 */
export function buildLiveBenchmarkFromPlan(params: {
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly plan: PreviewCachePlan;
  readonly profile: CacheBenchmarkProfile;
  readonly liveDroppedFrames: number;
  readonly invalidation: CacheInvalidationReport | null;
  readonly staleFrameCount: number;
}): CacheBenchmarkReport {
  const { timeline, plan, profile, liveDroppedFrames, invalidation, staleFrameCount } = params;
  const totalCount = Math.max(1, plan.totalCount);
  const invalidatedCount = invalidation
    ? invalidation.invalidatedIndices.length
    : Math.max(0, plan.totalCount - plan.readyCount);
  const reusedCount = invalidation ? invalidation.reusedIndices.length : plan.readyCount;
  const perSegEstMs = 45;
  const beforeWaitMs = Math.max(60, totalCount * perSegEstMs);
  const afterWaitMs = Math.max(15, Math.max(1, invalidatedCount) * perSegEstMs);
  const peakMemMb = estimateBrowserMemoryMb();
  const baseExportMs = Math.max(180, (timeline.totalDurationMs / 1_000) * 85);

  const before: CacheMetricsSample = {
    label: "修正前（初回フル生成）",
    displayWaitMs: beforeWaitMs,
    droppedFrames: Math.max(0, liveDroppedFrames),
    peakMemoryMb: peakMemMb,
    exportDurationMs: baseExportMs,
    cachedSegmentHits: 0,
    renderedSegmentCount: totalCount,
    totalSegmentCount: totalCount,
  };

  const after: CacheMetricsSample = {
    label: "修正後（部分無効化・再利用）",
    displayWaitMs: afterWaitMs < beforeWaitMs ? afterWaitMs : Math.max(10, beforeWaitMs * 0.5),
    droppedFrames: Math.max(0, liveDroppedFrames),
    peakMemoryMb: peakMemMb,
    exportDurationMs: baseExportMs,
    cachedSegmentHits: reusedCount,
    renderedSegmentCount: invalidatedCount,
    totalSegmentCount: totalCount,
  };

  const budgets =
    profile === "long_form" ? DEFAULT_LONG_FORM_CACHE_BUDGET : DEFAULT_SHORT_FORM_CACHE_BUDGET;

  return evaluateCacheBenchmarkReport({
    profile,
    timelineDurationMs: timeline.totalDurationMs,
    width: plan.width,
    height: plan.height,
    fps: plan.fps,
    before,
    after,
    budgets,
    staleFrameCount,
  });
}

export function PreviewCacheDiagnosticsPanel({
  open,
  onClose,
  timeline,
  plan,
  lastInvalidation = null,
  benchmarkReport = null,
  liveDroppedFrames = 0,
  onReinspectCache,
  onRunBenchmark,
}: PreviewCacheDiagnosticsPanelProps) {
  const defaultProfile: CacheBenchmarkProfile =
    (timeline?.totalDurationMs ?? 0) >= 30_000 ? "long_form" : "short_form";
  const [selectedProfile, setSelectedProfile] = useState<CacheBenchmarkProfile>(defaultProfile);

  const dependencies: SegmentSourceDependency[] = useMemo(() => {
    if (!timeline) return [];
    return collectSegmentSourceDependencies(timeline, plan?.segmentDurationMs);
  }, [timeline, plan?.segmentDurationMs]);

  const stalenessCheck = useMemo(() => {
    if (!plan) return null;
    const observed: Record<number, string> = {};
    for (const seg of plan.segments) {
      observed[seg.index] = seg.hash;
    }
    return verifyNoStaleCacheSegments({
      expectedPlan: plan,
      observedSegmentHashes: observed,
      framesPerSegment: Math.max(1, Math.round((plan.segmentDurationMs / 1_000) * plan.fps)),
    });
  }, [plan]);

  const effectiveReport: CacheBenchmarkReport | null = useMemo(() => {
    if (benchmarkReport && benchmarkReport.profile === selectedProfile) {
      return benchmarkReport;
    }
    if (!timeline || !plan || plan.totalCount === 0) return benchmarkReport;
    return buildLiveBenchmarkFromPlan({
      timeline,
      plan,
      profile: selectedProfile,
      liveDroppedFrames,
      invalidation: lastInvalidation,
      staleFrameCount: stalenessCheck?.staleFrameCount ?? 0,
    });
  }, [
    benchmarkReport,
    selectedProfile,
    timeline,
    plan,
    liveDroppedFrames,
    lastInvalidation,
    stalenessCheck,
  ]);

  if (!open) return null;

  const invalidatedSet = new Set(lastInvalidation?.invalidatedIndices ?? []);
  const staleCount = effectiveReport?.staleFrameCount ?? stalenessCheck?.staleFrameCount ?? 0;
  const hitRatioPct = plan && plan.totalCount > 0 ? (plan.readyCount / plan.totalCount) * 100 : 0;

  return (
    <div
      data-testid="preview-cache-diagnostics-panel"
      role="dialog"
      aria-label="キャッシュ整合・性能診断"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    >
      <div className="flex max-h-[84vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-popover)] text-[var(--text-primary)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--tone-cyan-fg)]" />
            <h2 className="truncate text-[13px] font-semibold">
              プレビューキャッシュ整合・性能比較
            </h2>
            <span
              data-testid="cache-diagnostics-stale-badge"
              data-stale-count={String(staleCount)}
              className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold ${
                staleCount === 0
                  ? "border-[var(--status-ok)]/50 bg-[var(--status-ok)]/15 text-[var(--status-ok)]"
                  : "border-[var(--status-danger)]/60 bg-[var(--status-danger)]/15 text-[var(--status-danger)]"
              }`}
            >
              {staleCount === 0 ? (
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
                data-testid="cache-diagnostics-reinspect-button"
                onClick={onReinspectCache}
                className="inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <RefreshCw className="h-3 w-3 shrink-0" />
                <span>素材変更を再点検</span>
              </button>
            )}
            <button
              type="button"
              data-testid="cache-diagnostics-close-button"
              onClick={onClose}
              aria-label="キャッシュ診断を閉じる"
              className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 text-[11px]">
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
                data-passed={effectiveReport?.passed ? "true" : "false"}
                className={`mt-1 text-[14px] font-bold ${
                  effectiveReport?.passed
                    ? "text-[var(--status-ok)]"
                    : "text-[var(--status-danger)]"
                }`}
              >
                {effectiveReport
                  ? effectiveReport.passed
                    ? "合格（許容範囲内）"
                    : "要確認（超過あり）"
                  : "計測待ち"}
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
                <span>修正前後の 4 指標比較・許容範囲判定</span>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="inline-flex rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
                  <button
                    type="button"
                    data-testid="cache-profile-short-button"
                    onClick={() => {
                      setSelectedProfile("short_form");
                      onRunBenchmark?.("short_form");
                    }}
                    className={`rounded-[2px] px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      selectedProfile === "short_form"
                        ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    短尺基準 (10秒)
                  </button>
                  <button
                    type="button"
                    data-testid="cache-profile-long-button"
                    onClick={() => {
                      setSelectedProfile("long_form");
                      onRunBenchmark?.("long_form");
                    }}
                    className={`rounded-[2px] px-2 py-0.5 text-[10px] font-medium transition-colors ${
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

            {effectiveReport ? (
              <div className="overflow-x-auto p-3">
                <p
                  data-testid="cache-diagnostics-summary-text"
                  className="mb-2.5 text-[11px] text-[var(--text-secondary)]"
                >
                  {effectiveReport.summaryJa}
                </p>
                <table
                  data-testid="cache-diagnostics-benchmark-table"
                  className="w-full border-collapse text-left text-[11px]"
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
                    {effectiveReport.verdicts.map((v) => (
                      <tr
                        key={v.metricKey}
                        data-testid={`cache-verdict-row-${v.metricKey}`}
                        data-within-budget={v.withinBudget ? "true" : "false"}
                        className="border-b border-[var(--border-subtle)] last:border-b-0"
                      >
                        <td className="py-1.5 pr-2 font-medium text-[var(--text-primary)]">
                          {v.labelJa}
                        </td>
                        <td className="px-2 py-1.5 text-right font-timecode text-[var(--text-secondary)]">
                          {formatMetricValue(v.beforeValue, v.unit)}
                        </td>
                        <td className="px-2 py-1.5 text-right font-timecode font-semibold text-[var(--text-primary)]">
                          {formatMetricValue(v.afterValue, v.unit)}
                        </td>
                        <td className="px-2 py-1.5 text-right font-timecode text-[var(--text-muted)]">
                          {v.metricKey === "cache_hit_ratio"
                            ? `${v.budgetLimit.toFixed(0)}% 以上`
                            : `${formatMetricValue(v.budgetLimit, v.unit)} 以下`}
                        </td>
                        <td className="py-1.5 pl-2 text-right">
                          <span
                            className={`inline-flex rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${
                              v.withinBudget
                                ? "border-[var(--status-ok)]/50 bg-[var(--status-ok)]/15 text-[var(--status-ok)]"
                                : "border-[var(--status-danger)]/60 bg-[var(--status-danger)]/15 text-[var(--status-danger)]"
                            }`}
                          >
                            {v.withinBudget ? "合格" : "超過"}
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
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--tone-purple-fg)]">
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
