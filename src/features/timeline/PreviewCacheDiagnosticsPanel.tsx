import {
  Activity,
  AlertTriangle,
  Bookmark,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Download,
  Gauge,
  Layers,
  Redo2,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Star,
  Trash2,
  Undo2,
  Upload,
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
  buildCacheDiagnosticsExportPayload,
  CACHE_SEGMENT_FILTER_OPTIONS,
  type CacheBudgetRecipe,
  type CacheDiagnosticsHistorySnapshot,
  type CacheDuplicatePolicy,
  type CacheExportFormat,
  type CacheSegmentFilter,
  deleteCustomCacheRecipe,
  exportCacheDiagnosticsByFormat,
  filterCacheRecipes,
  filterCacheSegments,
  formatBudgetSummary,
  formatCacheTimeRangeLabel,
  formatSafeSegmentSourceLabel,
  importCacheDiagnosticsJson,
  listAllCacheRecipes,
  loadCustomCacheRecipes,
  normalizeCacheBudgets,
  PREVIEW_CACHE_HISTORY_LIMIT,
  saveCustomCacheRecipes,
  segmentStateDisplayLabel,
  toggleFavoriteCacheRecipe,
  upsertCustomCacheRecipe,
} from "./previewCacheDiagnosticsExport";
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

  // Custom benchmark recipes (persisted with safe recovery) & protected built-ins
  const [recipeLoadState] = useState(() => loadCustomCacheRecipes());
  const [customRecipes, setCustomRecipes] = useState<readonly CacheBudgetRecipe[]>(
    recipeLoadState.recipes,
  );
  const [activeRecipeName, setActiveRecipeName] = useState<string | null>(null);
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [recipeSearchQuery, setRecipeSearchQuery] = useState("");
  const [recipeNameDraft, setRecipeNameDraft] = useState("");
  const [recipeNoteDraft, setRecipeNoteDraft] = useState("");
  const [budgetWaitDraft, setBudgetWaitDraft] = useState(
    String(
      (defaultProfile === "long_form"
        ? DEFAULT_LONG_FORM_CACHE_BUDGET
        : DEFAULT_SHORT_FORM_CACHE_BUDGET
      ).maxDisplayWaitMs,
    ),
  );
  const [budgetDropsDraft, setBudgetDropsDraft] = useState(
    String(
      (defaultProfile === "long_form"
        ? DEFAULT_LONG_FORM_CACHE_BUDGET
        : DEFAULT_SHORT_FORM_CACHE_BUDGET
      ).maxDroppedFrames,
    ),
  );
  const [budgetMemoryDraft, setBudgetMemoryDraft] = useState(
    String(
      (defaultProfile === "long_form"
        ? DEFAULT_LONG_FORM_CACHE_BUDGET
        : DEFAULT_SHORT_FORM_CACHE_BUDGET
      ).maxPeakMemoryMb,
    ),
  );
  const [budgetExportDraft, setBudgetExportDraft] = useState(
    String(
      (defaultProfile === "long_form"
        ? DEFAULT_LONG_FORM_CACHE_BUDGET
        : DEFAULT_SHORT_FORM_CACHE_BUDGET
      ).maxExportDurationMs,
    ),
  );
  const [budgetHitPctDraft, setBudgetHitPctDraft] = useState(
    String(
      Math.round(
        (defaultProfile === "long_form"
          ? DEFAULT_LONG_FORM_CACHE_BUDGET
          : DEFAULT_SHORT_FORM_CACHE_BUDGET
        ).minCacheHitRatioAfterEdit * 100,
      ),
    ),
  );
  const [recipeFeedback, setRecipeFeedback] = useState<{
    readonly tone: "success" | "warning" | "danger";
    readonly message: string;
  } | null>(() =>
    recipeLoadState.recovered
      ? {
          tone: "warning",
          message: "破損した保存基準を検出し、安全な初期状態へ復旧しました。",
        }
      : null,
  );

  // Dedicated Undo/Redo history (max 50 steps) for profile switches & recipe edits
  const [historyPast, setHistoryPast] = useState<readonly CacheDiagnosticsHistorySnapshot[]>([]);
  const [historyFuture, setHistoryFuture] = useState<readonly CacheDiagnosticsHistorySnapshot[]>(
    [],
  );

  // Segment search & status filter
  const [segmentQuery, setSegmentQuery] = useState("");
  const [segmentFilter, setSegmentFilter] = useState<CacheSegmentFilter>("all");

  // 3-format Share / Export / Safe JSON Import drawer
  const [shareOpen, setShareOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<CacheExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<CacheDuplicatePolicy>("skip");
  const [shareText, setShareText] = useState("");
  const [shareFeedback, setShareFeedback] = useState<{
    readonly tone: "success" | "warning" | "danger";
    readonly message: string;
  } | null>(null);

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
        setActiveRecipeName(null);
        setHistoryPast([]);
        setHistoryFuture([]);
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

  const activeCustomRecipe = useMemo(
    () =>
      activeRecipeName ? (customRecipes.find((r) => r.name === activeRecipeName) ?? null) : null,
    [activeRecipeName, customRecipes],
  );
  const activeBenchmark =
    !activeCustomRecipe && benchmarkReport && benchmarkReport.profile === selectedProfile
      ? benchmarkReport
      : null;
  const budgets = activeCustomRecipe
    ? activeCustomRecipe.budgets
    : selectedProfile === "long_form"
      ? DEFAULT_LONG_FORM_CACHE_BUDGET
      : DEFAULT_SHORT_FORM_CACHE_BUDGET;
  const liveMemoryMb = useMemo(() => (open ? readBrowserJsHeapMb() : null), [open]);

  const allRecipes = useMemo(() => listAllCacheRecipes(customRecipes), [customRecipes]);
  const filteredRecipes = useMemo(
    () => filterCacheRecipes(allRecipes, recipeSearchQuery),
    [allRecipes, recipeSearchQuery],
  );

  const invalidatedSet = useMemo(
    () => new Set(lastInvalidation?.invalidatedIndices ?? []),
    [lastInvalidation?.invalidatedIndices],
  );
  const allSegments = plan?.segments ?? [];
  const filteredSegments = useMemo(
    () =>
      filterCacheSegments(allSegments, dependencies, invalidatedSet, segmentQuery, segmentFilter),
    [allSegments, dependencies, invalidatedSet, segmentQuery, segmentFilter],
  );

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

  const pushHistory = () => {
    const snap: CacheDiagnosticsHistorySnapshot = {
      selectedProfile,
      activeRecipeName,
      customRecipes: customRecipes.map((r) => ({ ...r, budgets: { ...r.budgets } })),
    };
    setHistoryPast((prev) => [...prev, snap].slice(-PREVIEW_CACHE_HISTORY_LIMIT));
    setHistoryFuture([]);
  };

  const syncDraftFieldsFromBudgets = (next: CacheBudgetThresholds) => {
    setBudgetWaitDraft(String(next.maxDisplayWaitMs));
    setBudgetDropsDraft(String(next.maxDroppedFrames));
    setBudgetMemoryDraft(String(next.maxPeakMemoryMb));
    setBudgetExportDraft(String(next.maxExportDurationMs));
    setBudgetHitPctDraft(String(Math.round(next.minCacheHitRatioAfterEdit * 100)));
  };

  const handleUndo = () => {
    if (historyPast.length === 0) return;
    const prevSnap = historyPast[historyPast.length - 1];
    const currentSnap: CacheDiagnosticsHistorySnapshot = {
      selectedProfile,
      activeRecipeName,
      customRecipes: customRecipes.map((r) => ({ ...r, budgets: { ...r.budgets } })),
    };
    setHistoryPast((prev) => prev.slice(0, -1));
    setHistoryFuture((prev) => [currentSnap, ...prev].slice(0, PREVIEW_CACHE_HISTORY_LIMIT));
    setSelectedProfile(prevSnap.selectedProfile);
    setActiveRecipeName(prevSnap.activeRecipeName);
    setCustomRecipes(prevSnap.customRecipes);
    saveCustomCacheRecipes(prevSnap.customRecipes);
    setActionErrorMessage(null);
    setActionStatusMessage(
      `診断基準の操作を1手戻しました（残り戻せる手数 ${historyPast.length - 1}）。`,
    );
  };

  const handleRedo = () => {
    if (historyFuture.length === 0) return;
    const nextSnap = historyFuture[0];
    const currentSnap: CacheDiagnosticsHistorySnapshot = {
      selectedProfile,
      activeRecipeName,
      customRecipes: customRecipes.map((r) => ({ ...r, budgets: { ...r.budgets } })),
    };
    setHistoryPast((prev) => [...prev, currentSnap].slice(-PREVIEW_CACHE_HISTORY_LIMIT));
    setHistoryFuture((prev) => prev.slice(1));
    setSelectedProfile(nextSnap.selectedProfile);
    setActiveRecipeName(nextSnap.activeRecipeName);
    setCustomRecipes(nextSnap.customRecipes);
    saveCustomCacheRecipes(nextSnap.customRecipes);
    setActionErrorMessage(null);
    setActionStatusMessage(
      `診断基準の操作を1手やり直しました（残りやり直せる手数 ${historyFuture.length - 1}）。`,
    );
  };

  const handleSelectProfileWithHistory = (profile: CacheBenchmarkProfile) => {
    if (actionBusyRef.current) return;
    if (selectedProfile !== profile || activeRecipeName !== null) {
      pushHistory();
      setActiveRecipeName(null);
      setSelectedProfile(profile);
      syncDraftFieldsFromBudgets(
        profile === "long_form" ? DEFAULT_LONG_FORM_CACHE_BUDGET : DEFAULT_SHORT_FORM_CACHE_BUDGET,
      );
    }
    if (onRunBenchmark) {
      runGuardedAction(
        () => onRunBenchmark(profile),
        profile === "long_form"
          ? "長尺基準の計測が完了しました。"
          : "短尺基準の計測が完了しました。",
        profile === "long_form"
          ? "長尺基準の計測に失敗しました。"
          : "短尺基準の計測に失敗しました。",
      );
    }
  };

  const handleSaveRecipe = () => {
    const rawBudgets = {
      maxDisplayWaitMs: Number(budgetWaitDraft),
      maxDroppedFrames: Number(budgetDropsDraft),
      maxPeakMemoryMb: Number(budgetMemoryDraft),
      maxExportDurationMs: Number(budgetExportDraft),
      minCacheHitRatioAfterEdit: Number(budgetHitPctDraft) / 100,
      requireWaitImprovement: budgets.requireWaitImprovement,
    };
    const res = upsertCustomCacheRecipe(customRecipes, {
      name: recipeNameDraft,
      note: recipeNoteDraft,
      profile: selectedProfile,
      budgets: rawBudgets,
    });
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    pushHistory();
    setCustomRecipes(res.recipes);
    saveCustomCacheRecipes(res.recipes);
    setRecipeNameDraft("");
    setRecipeNoteDraft("");
    setRecipeFeedback({
      tone: res.adjustedCount > 0 ? "warning" : "success",
      message: res.messageJa,
    });
  };

  const handleApplyRecipe = (recipe: CacheBudgetRecipe) => {
    pushHistory();
    setSelectedProfile(recipe.profile);
    setActiveRecipeName(recipe.builtIn ? null : recipe.name);
    syncDraftFieldsFromBudgets(recipe.budgets);
    setRecipeFeedback({
      tone: "success",
      message: `診断基準「${recipe.name}」を適用しました。`,
    });
    setActionErrorMessage(null);
    setActionStatusMessage(`診断基準「${recipe.name}」を適用しました。`);
  };

  const handleToggleFavorite = (name: string) => {
    const res = toggleFavoriteCacheRecipe(customRecipes, name);
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    pushHistory();
    setCustomRecipes(res.recipes);
    saveCustomCacheRecipes(res.recipes);
    setRecipeFeedback({ tone: "success", message: res.messageJa });
  };

  const handleDeleteRecipe = (name: string) => {
    const res = deleteCustomCacheRecipe(customRecipes, name);
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    pushHistory();
    setCustomRecipes(res.recipes);
    saveCustomCacheRecipes(res.recipes);
    if (activeRecipeName === name) {
      setActiveRecipeName(null);
    }
    setRecipeFeedback({ tone: "success", message: res.messageJa });
  };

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

  const overallVerdictLabelJa =
    overallState === "pass"
      ? "合格（許容範囲内）"
      : overallState === "fail"
        ? "要確認（超過あり）"
        : "監視中（基準内）";

  const handleGenerateExport = (fmt: CacheExportFormat) => {
    const payload = buildCacheDiagnosticsExportPayload({
      plan,
      activeProfile: selectedProfile,
      activeRecipeName: activeCustomRecipe?.name ?? null,
      overallVerdictLabelJa,
      staleCount,
      hitRatioPercent: hitRatioPct,
      metricRows: metricRows.map((m) => ({
        labelJa: m.labelJa,
        beforeDisplay: m.beforeDisplay,
        afterDisplay: m.afterDisplay,
        budgetDisplay: m.budgetDisplay,
        statusLabelJa: m.status === "pass" ? "合格" : m.status === "fail" ? "超過" : "未計測",
      })),
      segments: filteredSegments,
      dependencies,
      invalidatedSet,
      customRecipes,
    });
    const text = exportCacheDiagnosticsByFormat(payload, fmt);
    setShareText(text);
    const label = fmt === "csv" ? "CSV（UTF-8 BOM付）" : fmt === "json" ? "JSON" : "Markdown";
    setShareFeedback({
      tone: "success",
      message: `${label} 形式で書き出しました（${filteredSegments.length} 区間・内部ID／絶対パス非露出）。`,
    });
  };

  const handleCopyShareText = async () => {
    if (!shareText.trim()) {
      setShareFeedback({
        tone: "warning",
        message: "先に「書き出し」を押して出力を生成してください。",
      });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareText);
      }
      setShareFeedback({ tone: "success", message: "出力内容をクリップボードへコピーしました。" });
    } catch {
      setShareFeedback({
        tone: "warning",
        message: "自動コピーできない環境のため、テキスト欄から選択してコピーしてください。",
      });
    }
  };

  const handleImportJson = () => {
    const res = importCacheDiagnosticsJson(shareText, customRecipes, importPolicy);
    if (!res.ok) {
      setShareFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    pushHistory();
    setCustomRecipes(res.recipes);
    saveCustomCacheRecipes(res.recipes);
    setShareFeedback({
      tone: res.adjustedCount > 0 || res.protectedCount > 0 ? "warning" : "success",
      message: res.messageJa,
    });
  };

  const hasSegmentFilter = segmentQuery.trim().length > 0 || segmentFilter !== "all";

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
      <div className="flex max-h-[88vh] w-full max-w-[860px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-popover)] text-[var(--text-primary)] shadow-2xl">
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
              <div className="text-[10px] text-[var(--text-secondary)]">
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
              <div className="text-[10px] text-[var(--text-secondary)]">無関係区間はヒット維持</div>
            </div>

            <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
              <div className="text-[10px] text-[var(--text-secondary)]">再生解像度・速度</div>
              <div className="mt-1 font-timecode text-[15px] font-semibold text-[var(--text-primary)]">
                {plan ? `${plan.width}×${plan.height}` : "—"}
              </div>
              <div className="text-[10px] text-[var(--text-secondary)]">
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
                {overallVerdictLabelJa}
              </div>
              <div className="truncate text-[10px] text-[var(--text-secondary)]">
                {activeCustomRecipe
                  ? `自作: ${activeCustomRecipe.name}`
                  : selectedProfile === "long_form"
                    ? "長尺基準（60秒）"
                    : "短尺基準（10秒）"}
              </div>
            </div>
          </div>

          {/* Operations Bar: Dedicated Undo/Redo + Custom Recipes Toggle + 3-Format Share Toggle */}
          <div
            data-testid="cache-ops-bar"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1.5 text-[10px]"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="cache-undo-btn"
                disabled={historyPast.length === 0 || actionBusy}
                onClick={handleUndo}
                className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-3 w-3 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="cache-redo-btn"
                disabled={historyFuture.length === 0 || actionBusy}
                onClick={handleRedo}
                className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-3 w-3 shrink-0" />
                <span>やり直す</span>
              </button>
              <span
                data-testid="cache-history-count"
                className="font-timecode shrink-0 whitespace-nowrap text-[var(--text-secondary)]"
              >
                履歴 {historyPast.length}/{PREVIEW_CACHE_HISTORY_LIMIT}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="cache-recipes-toggle-btn"
                aria-expanded={recipesOpen}
                onClick={() => setRecipesOpen((prev) => !prev)}
                className={`inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 font-semibold ${
                  recipesOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-cyan-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Bookmark className="h-3 w-3 shrink-0" />
                <span>自作基準 ({allRecipes.length})</span>
              </button>
              <button
                type="button"
                data-testid="cache-share-toggle-btn"
                aria-expanded={shareOpen}
                onClick={() => setShareOpen((prev) => !prev)}
                className={`inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 font-semibold ${
                  shareOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-cyan-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Share2 className="h-3 w-3 shrink-0" />
                <span>診断表共有</span>
              </button>
            </div>
          </div>

          {/* Collapsible Custom Benchmark Recipes Drawer */}
          {recipesOpen && (
            <section
              data-testid="cache-recipes-drawer"
              className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-[10px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-[var(--text-primary)]">
                    自作診断基準レシピ（既定2種保護）
                  </span>
                  <span className="text-[var(--text-secondary)]">
                    現在適用: {formatBudgetSummary(budgets)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="relative flex items-center">
                    <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-secondary)]" />
                    <input
                      type="text"
                      data-testid="cache-recipe-search-input"
                      aria-label="診断基準名・メモで検索"
                      value={recipeSearchQuery}
                      onChange={(e) => setRecipeSearchQuery(e.target.value)}
                      placeholder="基準名・メモ検索"
                      className="h-[24px] w-[144px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </div>
                  {recipeSearchQuery && (
                    <button
                      type="button"
                      data-testid="cache-recipe-search-clear-btn"
                      onClick={() => setRecipeSearchQuery("")}
                      className="h-[24px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      解除
                    </button>
                  )}
                  <span
                    data-testid="cache-recipe-match-count"
                    className="font-timecode whitespace-nowrap text-[var(--text-secondary)]"
                  >
                    表示 {filteredRecipes.length} / {allRecipes.length} 件
                  </span>
                </div>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                  <span>待ち上限(ms)</span>
                  <input
                    type="number"
                    data-testid="cache-budget-wait-input"
                    value={budgetWaitDraft}
                    onChange={(e) => setBudgetWaitDraft(e.target.value)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[10px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                  <span>コマ落ち上限</span>
                  <input
                    type="number"
                    data-testid="cache-budget-drops-input"
                    value={budgetDropsDraft}
                    onChange={(e) => setBudgetDropsDraft(e.target.value)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[10px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                  <span>メモリ上限(MB)</span>
                  <input
                    type="number"
                    data-testid="cache-budget-memory-input"
                    value={budgetMemoryDraft}
                    onChange={(e) => setBudgetMemoryDraft(e.target.value)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[10px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                  <span>書出上限(ms)</span>
                  <input
                    type="number"
                    data-testid="cache-budget-export-input"
                    value={budgetExportDraft}
                    onChange={(e) => setBudgetExportDraft(e.target.value)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[10px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                  <span>再利用下限(%)</span>
                  <input
                    type="number"
                    data-testid="cache-budget-hit-input"
                    value={budgetHitPctDraft}
                    onChange={(e) => setBudgetHitPctDraft(e.target.value)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[10px] text-[var(--text-primary)]"
                  />
                </label>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <input
                  type="text"
                  data-testid="cache-recipe-name-input"
                  aria-label="保存する診断基準名"
                  value={recipeNameDraft}
                  onChange={(e) => setRecipeNameDraft(e.target.value)}
                  placeholder="基準名（例: CM厳格検品）"
                  className="h-[26px] w-[190px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <input
                  type="text"
                  data-testid="cache-recipe-note-input"
                  aria-label="診断基準のメモ"
                  value={recipeNoteDraft}
                  onChange={(e) => setRecipeNoteDraft(e.target.value)}
                  placeholder="用途メモ（任意）"
                  className="h-[26px] min-w-[160px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="cache-recipe-save-btn"
                  onClick={handleSaveRecipe}
                  className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 font-semibold text-[var(--tone-cyan-fg)] hover:bg-[var(--bg-hover)]"
                >
                  <Bookmark className="h-3 w-3 shrink-0" />
                  <span>基準を保存</span>
                </button>
              </div>

              {recipeFeedback && (
                <div
                  data-testid="cache-recipe-feedback"
                  className={`mt-1.5 rounded-[2px] border px-2 py-1 font-medium ${
                    recipeFeedback.tone === "success"
                      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                      : recipeFeedback.tone === "warning"
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  }`}
                >
                  {recipeFeedback.message}
                </div>
              )}

              {filteredRecipes.length === 0 ? (
                <div
                  data-testid="cache-recipe-empty"
                  className="mt-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-2 text-center text-[var(--text-secondary)]"
                >
                  条件に一致する診断基準はありません。「解除」で一覧へ戻れます。
                </div>
              ) : (
                <div className="mt-2 grid max-h-[168px] grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                  {filteredRecipes.map((recipe) => {
                    const isActive = !recipe.builtIn && activeCustomRecipe?.name === recipe.name;
                    return (
                      <div
                        key={recipe.name}
                        data-testid={`cache-recipe-card-${recipe.builtIn ? "builtin" : "custom"}`}
                        className={`flex flex-col justify-between gap-1 rounded-[3px] border p-2 ${
                          isActive
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)]"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1">
                            {recipe.favorite && (
                              <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0 font-semibold text-[var(--tone-amber-fg)]">
                                ★ 固定
                              </span>
                            )}
                            <span className="truncate font-semibold text-[var(--text-primary)]">
                              {recipe.name}
                            </span>
                            {recipe.builtIn && (
                              <span className="rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1 py-0 font-semibold text-[var(--tone-cyan-fg)]">
                                既定
                              </span>
                            )}
                          </div>
                          {recipe.note && (
                            <div className="mt-0.5 truncate text-[var(--text-secondary)]">
                              {recipe.note}
                            </div>
                          )}
                        </div>
                        <div className="font-timecode text-[10px] text-[var(--text-secondary)]">
                          {formatBudgetSummary(normalizeCacheBudgets(recipe.budgets).budgets)}
                        </div>
                        <div className="flex flex-wrap items-center justify-end gap-1">
                          {!recipe.builtIn && (
                            <button
                              type="button"
                              data-testid="cache-recipe-fav-btn"
                              aria-label={`${recipe.name}のお気に入りを切替`}
                              onClick={() => handleToggleFavorite(recipe.name)}
                              className={`inline-flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 font-medium ${
                                recipe.favorite
                                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <Star className="h-3 w-3 shrink-0" />
                              <span>{recipe.favorite ? "固定解除" : "お気に入り"}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid="cache-recipe-apply-btn"
                            onClick={() => handleApplyRecipe(recipe)}
                            className="inline-flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 font-semibold text-[var(--tone-cyan-fg)] hover:bg-[var(--bg-hover)]"
                          >
                            <Check className="h-3 w-3 shrink-0" />
                            <span>適用</span>
                          </button>
                          <button
                            type="button"
                            data-testid="cache-recipe-delete-btn"
                            disabled={recipe.builtIn}
                            title={
                              recipe.builtIn
                                ? "既定基準は保護対象のため削除できません"
                                : "この自作基準を削除"
                            }
                            onClick={() => handleDeleteRecipe(recipe.name)}
                            className="inline-flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          >
                            <Trash2 className="h-3 w-3 shrink-0" />
                            <span>{recipe.builtIn ? "保護" : "削除"}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Collapsible 3-Format Share / Export / Safe JSON Import Drawer */}
          {shareOpen && (
            <section
              data-testid="cache-share-drawer"
              className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-[10px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-[var(--text-primary)]">
                    診断レポート・基準共有（内部ID・絶対パス非露出）
                  </span>
                  <div
                    role="tablist"
                    aria-label="診断表の書き出し形式"
                    className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
                  >
                    {(
                      [
                        { id: "markdown", label: "Markdown" },
                        { id: "csv", label: "CSV" },
                        { id: "json", label: "JSON" },
                      ] as const
                    ).map((fmt) => (
                      <button
                        key={fmt.id}
                        type="button"
                        role="tab"
                        aria-selected={exportFormat === fmt.id}
                        data-testid={`cache-export-format-${fmt.id}`}
                        onClick={() => setExportFormat(fmt.id)}
                        className={`h-[18px] whitespace-nowrap rounded-[2px] px-2 font-semibold ${
                          exportFormat === fmt.id
                            ? "bg-[var(--accent-tint)] text-[var(--tone-cyan-fg)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {fmt.label}
                      </button>
                    ))}
                  </div>
                  <label className="flex items-center gap-1 text-[var(--text-secondary)]">
                    <span>重複時の扱い</span>
                    <select
                      data-testid="cache-import-policy-select"
                      value={importPolicy}
                      onChange={(e) => setImportPolicy(e.target.value as CacheDuplicatePolicy)}
                      className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)]"
                    >
                      <option value="skip">スキップ</option>
                      <option value="overwrite">上書き</option>
                      <option value="rename">別名追加</option>
                    </select>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="cache-export-generate-btn"
                    onClick={() => handleGenerateExport(exportFormat)}
                    className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 font-semibold text-[var(--tone-cyan-fg)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    <span>書き出し</span>
                  </button>
                  <button
                    type="button"
                    data-testid="cache-export-copy-btn"
                    onClick={() => void handleCopyShareText()}
                    className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <ClipboardCopy className="h-3 w-3 shrink-0" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    data-testid="cache-import-json-btn"
                    onClick={handleImportJson}
                    className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 font-semibold text-[var(--tone-emerald-fg)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>JSON取り込み</span>
                  </button>
                </div>
              </div>

              <textarea
                data-testid="cache-share-textarea"
                aria-label="診断表および基準共有の入出力内容"
                rows={5}
                value={shareText}
                onChange={(e) => setShareText(e.target.value)}
                placeholder="「書き出し」で選択形式の診断レポートを生成します。JSON パックを貼り付けて「JSON取り込み」を押すと自作診断基準を安全に取り込めます。"
                className="mt-2 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />

              {shareFeedback && (
                <div
                  data-testid="cache-share-feedback"
                  className={`mt-1.5 rounded-[2px] border px-2 py-1 font-medium ${
                    shareFeedback.tone === "success"
                      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                      : shareFeedback.tone === "warning"
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  }`}
                >
                  {shareFeedback.message}
                </div>
              )}
            </section>
          )}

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
                    onClick={() => handleSelectProfileWithHistory("short_form")}
                    className={`rounded-[2px] border border-transparent px-2 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      selectedProfile === "short_form" && !activeCustomRecipe
                        ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    短尺基準 (10秒)
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    aria-pressed={selectedProfile === "long_form" && !activeCustomRecipe}
                    data-testid="cache-profile-long-button"
                    onClick={() => handleSelectProfileWithHistory("long_form")}
                    className={`rounded-[2px] border border-transparent px-2 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      selectedProfile === "long_form" && !activeCustomRecipe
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
                        <td className="px-2 py-1.5 text-right font-timecode text-[var(--text-secondary)]">
                          {row.budgetDisplay}
                        </td>
                        <td className="py-1.5 pl-2 text-right">
                          <span
                            className={`inline-flex rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${
                              row.status === "pass"
                                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                                : row.status === "fail"
                                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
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
              <div className="p-3 text-[11px] text-[var(--text-secondary)]">
                タイムラインにクリップを配置すると、修正前後の性能比較を表示します。
              </div>
            )}
          </section>

          {/* Impacted Segments List */}
          <section className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Activity className="h-3.5 w-3.5 text-[var(--tone-cyan-fg)]" />
                <span>区間ごとのキャッシュ状態と使用素材</span>
              </div>
              <span
                data-testid="cache-segment-filter-count"
                className="font-timecode text-[10px] text-[var(--text-secondary)]"
              >
                表示 {filteredSegments.length} / {allSegments.length} 区間（2秒単位）
              </span>
            </div>

            {allSegments.length > 0 && (
              <div
                data-testid="cache-segment-filter-bar"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-3 py-1.5 text-[10px]"
              >
                <div className="flex flex-wrap items-center gap-1">
                  {CACHE_SEGMENT_FILTER_OPTIONS.map((opt) => {
                    const active = segmentFilter === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        data-testid={`cache-segment-filter-${opt.value}`}
                        aria-pressed={active}
                        onClick={() => setSegmentFilter(opt.value)}
                        className={`h-[22px] whitespace-nowrap rounded-[2px] border px-2 font-medium transition-colors ${
                          active
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--tone-cyan-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {opt.labelJa}
                      </button>
                    );
                  })}
                  {hasSegmentFilter && (
                    <button
                      type="button"
                      data-testid="cache-segment-filter-clear-btn"
                      onClick={() => {
                        setSegmentQuery("");
                        setSegmentFilter("all");
                      }}
                      className="h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      解除
                    </button>
                  )}
                </div>

                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-secondary)]" />
                  <input
                    type="text"
                    data-testid="cache-segment-search-input"
                    aria-label="素材名・時刻・区間で検索"
                    value={segmentQuery}
                    onChange={(e) => setSegmentQuery(e.target.value)}
                    placeholder="素材名・時刻・区間検索"
                    className="h-[22px] w-[170px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </div>
              </div>
            )}

            {plan && allSegments.length > 0 ? (
              filteredSegments.length === 0 ? (
                <div
                  data-testid="cache-segment-empty-state"
                  className="p-3 text-center text-[11px] text-[var(--text-secondary)]"
                >
                  条件に一致する区間はありません。「解除」で全区間表示に戻れます。
                </div>
              ) : (
                <div
                  data-testid="cache-diagnostics-segment-list"
                  className="max-h-[210px] divide-y divide-[var(--border-subtle)] overflow-y-auto"
                >
                  {filteredSegments.map((seg) => {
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
                            {formatCacheTimeRangeLabel(seg.startMs, seg.endMs)}
                          </span>
                          {dep?.includesCompoundClip && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-purple-fg)]">
                              <Layers className="h-2.5 w-2.5 shrink-0" />
                              <span>複合クリップ</span>
                            </span>
                          )}
                          <span className="truncate text-[10px] text-[var(--text-secondary)]">
                            {formatSafeSegmentSourceLabel(dep)}
                          </span>
                        </div>
                        <span
                          className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${
                            !isInvalidated
                              ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          }`}
                        >
                          {segmentStateDisplayLabel(seg, invalidatedSet)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )
            ) : (
              <div className="p-3 text-[11px] text-[var(--text-secondary)]">
                現在キャッシュ対象の区間はありません。
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
