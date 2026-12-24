import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  BookmarkPlus,
  ClipboardCopy,
  Download,
  FileText,
  History,
  RotateCcw,
  Sliders,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { DEFAULT_AUDIO_SAMPLE_RATE_HZ, type FairlightAudioChain } from "./audioDspTypes";
import { dbToMeterRatio, formatSignedDb } from "./audioEqMath";
import {
  analyzeLoudness,
  computeLoudnessNormalizePlan,
  FAIRLIGHT_MASTERING_PRESETS,
  type FairlightMasteringPresetId,
  formatLoudnessReadout,
  getLoudnessStandard,
  LOUDNESS_STANDARDS,
  type LoudnessAnalysisResult,
  type LoudnessStandardId,
  type MasteringAbCompareMode,
  synthesizeDeterministicProbeBuffer,
} from "./loudnessMasteringEngine";
import {
  appendLoudnessHistory,
  type CustomLoudnessSpec,
  clearLoudnessHistory,
  compareLatestHistoryPair,
  countActiveFavoriteLoudnessSpecs,
  createLoudnessHistoryEntry,
  deleteCustomLoudnessSpec,
  evaluateLoudnessQc,
  exportCustomLoudnessSpecsJson,
  formatLoudnessQcCsv,
  formatLoudnessQcMarkdown,
  importCustomLoudnessSpecsJson,
  type LoudnessHistoryEntry,
  type LoudnessImportDupMode,
  type LoudnessTargetSpecLike,
  loadCustomLoudnessSpecs,
  loadFavoriteLoudnessSpecIds,
  loadLoudnessHistory,
  persistCustomLoudnessSpecs,
  saveCustomLoudnessSpec,
  toggleFavoriteLoudnessSpecId,
} from "./loudnessPresetStore";
import { MultibandDynamicsStudioPanel } from "./MultibandDynamicsStudioPanel";

export interface LoudnessMasteringPanelProps {
  chain: FairlightAudioChain;
  standardId: LoudnessStandardId;
  onSelectStandard: (standardId: LoudnessStandardId) => void;
  activeMasteringPresetId: FairlightMasteringPresetId | null;
  onApplyMasteringPreset: (presetId: FairlightMasteringPresetId) => void;
  abCompareMode: MasteringAbCompareMode;
  onToggleAbCompare: () => void;
  onAutoNormalize: (measurement: LoudnessAnalysisResult) => void;
  onResetMeter?: () => void;
  lastNormalizeDeltaDb?: number | null;
  lastNormalizeCeilingLimited?: boolean;
  /** Real-time analysis from `FairlightWebAudioEngine` + `RollingLoudnessAccumulator` when playing */
  liveAnalysis?: LoudnessAnalysisResult | null;
  /** Optional explicit PCM buffer for deterministic offline analysis & testing */
  analysisSamples?: Float32Array | null;
  /** Optional fallback nominal input level (dBFS) when not playing live */
  inputLevelDb?: number;
  sampleRate?: number;
  targetLabel?: string;
  compact?: boolean;
  className?: string;
  storage?: Storage | null;
  initialActiveCustomSpecId?: string | null;
}

const METER_MIN_LUFS = -48;
const METER_MAX_LUFS = 0;
const METER_SEGMENT_COUNT = 28;
const METER_SEGMENT_INDICES = Array.from({ length: METER_SEGMENT_COUNT }, (_, idx) => idx);
export const LOUDNESS_METER_SCALE_TICKS = [-48, -36, -24, -14, -6, 0] as const;
export const STOPPED_NORMALIZE_PROBE_INPUT_DB = -18;

export interface LoudnessScaleTickPosition {
  tick: number;
  leftPct: number;
  align: "left" | "center" | "right";
}

export interface ResolvedAutoNormalizeMeasurement {
  measurement: LoudnessAnalysisResult;
  usedProbeFallback: boolean;
}

function resolveSegmentColor(
  segmentIndex: number,
  totalSegments: number,
  targetRatio: number,
): string {
  const pos = (segmentIndex + 1) / totalSegments;
  if (pos > 0.92) return "#e05a5a";
  if (pos > Math.min(0.88, targetRatio + 0.08)) return "#d9a441";
  return "#3fb97a";
}

function lufsToMeterRatio(lufs: number): number {
  if (!Number.isFinite(lufs) || lufs <= METER_MIN_LUFS) return 0;
  return dbToMeterRatio(lufs, METER_MIN_LUFS, METER_MAX_LUFS);
}

/**
 * Computes collision-free horizontal positions for the loudness meter scale ticks
 * (`-48, -36, -24, -14, -6, 0` LUFS) with edge-aligned endpoints so no two ticks
 * ever overlap at 1280×720 or 1920×1080.
 */
export function computeLoudnessScaleTickPositions(): readonly LoudnessScaleTickPosition[] {
  return LOUDNESS_METER_SCALE_TICKS.map((tick) => {
    const leftPct = Number((lufsToMeterRatio(tick) * 100).toFixed(1));
    const align: "left" | "center" | "right" =
      tick === METER_MIN_LUFS ? "left" : tick === METER_MAX_LUFS ? "right" : "center";
    return { tick, leftPct, align };
  });
}

const METER_SCALE_TICK_POSITIONS = computeLoudnessScaleTickPositions();

/**
 * Resolves the measurement passed to `onAutoNormalize`. When live playback or an
 * explicit buffer is active, uses it directly; when stopped/silent, synthesizes a
 * deterministic reference probe through the active DSP chain so Auto Normalize
 * remains actionable with clear feedback.
 */
export function resolveAutoNormalizeMeasurement(
  effectiveAnalysis: LoudnessAnalysisResult,
  chain: FairlightAudioChain,
  sampleRate: number,
  maxTruePeakDbtp: number,
): ResolvedAutoNormalizeMeasurement {
  if (!effectiveAnalysis.isSilent && Number.isFinite(effectiveAnalysis.integratedLufs)) {
    return { measurement: effectiveAnalysis, usedProbeFallback: false };
  }
  const probe = synthesizeDeterministicProbeBuffer(
    STOPPED_NORMALIZE_PROBE_INPUT_DB,
    chain,
    sampleRate,
    0.8,
  );
  return {
    measurement: analyzeLoudness(probe, sampleRate, maxTruePeakDbtp),
    usedProbeFallback: true,
  };
}

export function LoudnessMasteringPanel({
  chain,
  standardId,
  onSelectStandard,
  activeMasteringPresetId,
  onApplyMasteringPreset,
  abCompareMode,
  onToggleAbCompare,
  onAutoNormalize,
  onResetMeter,
  lastNormalizeDeltaDb = null,
  lastNormalizeCeilingLimited = false,
  liveAnalysis = null,
  analysisSamples = null,
  inputLevelDb,
  sampleRate = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  targetLabel = "マスター",
  compact = false,
  className = "",
  storage,
  initialActiveCustomSpecId,
}: LoudnessMasteringPanelProps) {
  const [usedProbeFallbackNotice, setUsedProbeFallbackNotice] = useState(false);
  const [customSpecs, setCustomSpecs] = useState<CustomLoudnessSpec[]>(() =>
    loadCustomLoudnessSpecs(storage),
  );
  const [activeCustomSpecId, setActiveCustomSpecId] = useState<string | null>(
    () => initialActiveCustomSpecId ?? null,
  );
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() =>
    loadFavoriteLoudnessSpecIds(storage),
  );
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [history, setHistory] = useState<LoudnessHistoryEntry[]>(() =>
    loadLoudnessHistory(storage),
  );
  const [specName, setSpecName] = useState("");
  const [specTargetLufs, setSpecTargetLufs] = useState("-14.0");
  const [specMaxTp, setSpecMaxTp] = useState("-1.0");
  const [specTolerance, setSpecTolerance] = useState("1.0");
  const [specMaxLra, setSpecMaxLra] = useState("12.0");
  const [specNote, setSpecNote] = useState("");
  const [reportFormat, setReportFormat] = useState<"markdown" | "csv">("markdown");
  const [jsonText, setJsonText] = useState("");
  const [dupMode, setDupMode] = useState<LoudnessImportDupMode>("rename");
  const [qcNotice, setQcNotice] = useState<{ tone: "ok" | "error"; message: string } | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const copyReportInFlightRef = useRef(false);
  const copyJsonInFlightRef = useRef(false);
  const downloadTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const downloadUrlsRef = useRef<Set<string>>(new Set());
  const activeReaderRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const timer of downloadTimersRef.current) {
        clearTimeout(timer);
      }
      downloadTimersRef.current.clear();
      for (const url of downloadUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      downloadUrlsRef.current.clear();
      if (activeReaderRef.current) {
        try {
          activeReaderRef.current.abort();
        } catch {}
        activeReaderRef.current = null;
      }
    };
  }, []);

  const standard = useMemo(() => getLoudnessStandard(standardId), [standardId]);
  const activeCustomSpec = useMemo(
    () => customSpecs.find((s) => s.id === activeCustomSpecId) ?? null,
    [customSpecs, activeCustomSpecId],
  );
  const activeTargetSpec: LoudnessTargetSpecLike = useMemo(() => {
    if (activeCustomSpec) return activeCustomSpec;
    return {
      name: standard.label,
      targetLufs: standard.targetLufs,
      maxTruePeakDbtp: standard.maxTruePeakDbtp,
      toleranceLu: standard.toleranceLu,
      maxLraLu: 12.0,
      note: standard.description,
    };
  }, [activeCustomSpec, standard]);
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const activeFavCount = useMemo(
    () => countActiveFavoriteLoudnessSpecs(customSpecs, favoriteIds),
    [customSpecs, favoriteIds],
  );
  const sortedCustomSpecs = useMemo(() => {
    const base = favoriteOnly ? customSpecs.filter((s) => favoriteSet.has(s.id)) : customSpecs;
    return [
      ...base.filter((s) => favoriteSet.has(s.id)),
      ...base.filter((s) => !favoriteSet.has(s.id)),
    ];
  }, [customSpecs, favoriteOnly, favoriteSet]);
  const historyComparison = useMemo(() => compareLatestHistoryPair(history), [history]);
  const displayTargetLabel = useMemo(() => {
    const trimmed = targetLabel.trim();
    if (!trimmed || trimmed === "Master" || trimmed === "Master Audio Bus") {
      return "マスター";
    }
    return trimmed.replace(/\s*\(Master Bus\)$/i, "");
  }, [targetLabel]);

  const effectiveAnalysis: LoudnessAnalysisResult = useMemo(() => {
    if (liveAnalysis) {
      const isClipping =
        Number.isFinite(liveAnalysis.truePeakDbtp) &&
        liveAnalysis.truePeakDbtp > activeTargetSpec.maxTruePeakDbtp;
      return {
        ...liveAnalysis,
        isClipping,
      };
    }

    if (analysisSamples && analysisSamples.length > 0) {
      return analyzeLoudness(analysisSamples, sampleRate, activeTargetSpec.maxTruePeakDbtp);
    }

    if (inputLevelDb !== undefined && Number.isFinite(inputLevelDb) && inputLevelDb > -90) {
      const probe = synthesizeDeterministicProbeBuffer(inputLevelDb, chain, sampleRate, 0.8);
      return analyzeLoudness(probe, sampleRate, activeTargetSpec.maxTruePeakDbtp);
    }

    return {
      momentaryLufs: Number.NEGATIVE_INFINITY,
      shortTermLufs: Number.NEGATIVE_INFINITY,
      integratedLufs: Number.NEGATIVE_INFINITY,
      lraLu: 0,
      truePeakDbtp: Number.NEGATIVE_INFINITY,
      truePeakLinear: 0,
      isClipping: false,
      isSilent: true,
      sampleRate,
      durationSec: 0,
    };
  }, [
    analysisSamples,
    chain,
    inputLevelDb,
    liveAnalysis,
    sampleRate,
    activeTargetSpec.maxTruePeakDbtp,
  ]);

  const isMeterActive = !effectiveAnalysis.isSilent;
  const targetMarkerRatio = lufsToMeterRatio(activeTargetSpec.targetLufs);
  const momentaryRatio = isMeterActive ? lufsToMeterRatio(effectiveAnalysis.momentaryLufs) : 0;
  const shortTermRatio = isMeterActive ? lufsToMeterRatio(effectiveAnalysis.shortTermLufs) : 0;
  const integratedRatio = isMeterActive ? lufsToMeterRatio(effectiveAnalysis.integratedLufs) : 0;

  const litSegments =
    momentaryRatio > 0
      ? Math.min(METER_SEGMENT_COUNT, Math.max(1, Math.round(momentaryRatio * METER_SEGMENT_COUNT)))
      : 0;

  const normalizePreview = useMemo(() => {
    if (!isMeterActive) return null;
    return computeLoudnessNormalizePlan(
      effectiveAnalysis.integratedLufs,
      activeTargetSpec.targetLufs,
      effectiveAnalysis.truePeakDbtp,
      activeTargetSpec.maxTruePeakDbtp,
    );
  }, [
    effectiveAnalysis.integratedLufs,
    effectiveAnalysis.truePeakDbtp,
    isMeterActive,
    activeTargetSpec.maxTruePeakDbtp,
    activeTargetSpec.targetLufs,
  ]);

  const loudnessDeltaFromTarget =
    isMeterActive && Number.isFinite(effectiveAnalysis.integratedLufs)
      ? Number((effectiveAnalysis.integratedLufs - activeTargetSpec.targetLufs).toFixed(1))
      : null;

  const isWithinTarget =
    loudnessDeltaFromTarget !== null &&
    Math.abs(loudnessDeltaFromTarget) <= activeTargetSpec.toleranceLu &&
    !effectiveAnalysis.isClipping;

  const isOriginalMode = abCompareMode === "original";

  const handleClickAutoNormalize = () => {
    const resolved = resolveAutoNormalizeMeasurement(
      effectiveAnalysis,
      chain,
      sampleRate,
      activeTargetSpec.maxTruePeakDbtp,
    );
    setUsedProbeFallbackNotice(resolved.usedProbeFallback);
    const plan = computeLoudnessNormalizePlan(
      resolved.measurement.integratedLufs,
      activeTargetSpec.targetLufs,
      resolved.measurement.truePeakDbtp,
      activeTargetSpec.maxTruePeakDbtp,
    );
    const entry = createLoudnessHistoryEntry(
      "normalize",
      resolved.measurement,
      activeTargetSpec,
      plan.gainDb,
      new Set(history.map((h) => h.id)),
    );
    const nextHistory = appendLoudnessHistory(entry, history, storage);
    setHistory(nextHistory);
    setQcNotice({
      tone: "ok",
      message: `「${activeTargetSpec.name}」基準で正規化（${formatSignedDb(plan.gainDb)}）し履歴へ記録しました。`,
    });
    onAutoNormalize(resolved.measurement);
  };

  const qcEvaluation = useMemo(
    () => evaluateLoudnessQc(effectiveAnalysis, activeTargetSpec),
    [effectiveAnalysis, activeTargetSpec],
  );

  const reportPreview = useMemo(() => {
    const params = {
      spec: activeTargetSpec,
      analysis: effectiveAnalysis,
      history,
      targetLabel: displayTargetLabel,
    };
    return reportFormat === "markdown"
      ? formatLoudnessQcMarkdown(params)
      : formatLoudnessQcCsv(params);
  }, [activeTargetSpec, effectiveAnalysis, history, displayTargetLabel, reportFormat]);

  const triggerDownload = (filename: string, content: string, mime: string) => {
    if (typeof document === "undefined" || typeof Blob === "undefined") return;
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    downloadUrlsRef.current.add(url);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    const timer = setTimeout(() => {
      downloadTimersRef.current.delete(timer);
      if (downloadUrlsRef.current.delete(url)) {
        URL.revokeObjectURL(url);
      }
    }, 1000);
    downloadTimersRef.current.add(timer);
  };

  const handleInputKeyDown = (
    e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    onEnter?: () => void,
  ) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
      return;
    }
    if (e.key === "Enter" && onEnter) {
      e.preventDefault();
      e.stopPropagation();
      onEnter();
    }
  };

  const handleSaveCustomSpec = () => {
    const res = saveCustomLoudnessSpec(
      {
        name: specName,
        targetLufs: Number.parseFloat(specTargetLufs),
        maxTruePeakDbtp: Number.parseFloat(specMaxTp),
        toleranceLu: Number.parseFloat(specTolerance),
        maxLraLu: Number.parseFloat(specMaxLra),
        note: specNote,
      },
      customSpecs,
      storage,
    );
    if (!res.ok || !res.specs || !res.spec) {
      setQcNotice({ tone: "error", message: res.error ?? "保存できませんでした。" });
      return;
    }
    setCustomSpecs(res.specs);
    setActiveCustomSpecId(res.spec.id);
    setSpecName("");
    setSpecNote("");
    setQcNotice({ tone: "ok", message: `独自納品規格「${res.spec.name}」を保存・適用しました。` });
  };

  const handleDeleteCustomSpec = (id: string, name: string) => {
    const res = deleteCustomLoudnessSpec(id, customSpecs, storage);
    if (!res.ok) {
      setQcNotice({ tone: "error", message: res.error ?? "削除できませんでした。" });
      return;
    }
    setCustomSpecs(res.specs);
    if (activeCustomSpecId === id) setActiveCustomSpecId(null);
    setQcNotice({ tone: "ok", message: `独自納品規格「${name}」を削除しました。` });
  };

  const handleRecordMeasurement = () => {
    const resolved = resolveAutoNormalizeMeasurement(
      effectiveAnalysis,
      chain,
      sampleRate,
      activeTargetSpec.maxTruePeakDbtp,
    );
    const entry = createLoudnessHistoryEntry(
      "measure",
      resolved.measurement,
      activeTargetSpec,
      null,
      new Set(history.map((h) => h.id)),
    );
    setHistory(appendLoudnessHistory(entry, history, storage));
    setQcNotice({
      tone: "ok",
      message: `「${activeTargetSpec.name}」の計測結果を記録しました（${entry.statusJa}）。`,
    });
  };

  const handleClearHistory = () => {
    setHistory(clearLoudnessHistory(storage));
    setQcNotice({ tone: "ok", message: "測定履歴をクリアしました。" });
  };

  const handleCopyReport = async () => {
    if (copyReportInFlightRef.current) return;
    copyReportInFlightRef.current = true;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(reportPreview);
      if (mountedRef.current) {
        setQcNotice({
          tone: "ok",
          message: `${reportFormat === "markdown" ? "Markdown" : "CSV"} 報告書をコピーしました。`,
        });
      }
    } catch {
      if (mountedRef.current) {
        setQcNotice({
          tone: "error",
          message:
            "クリップボードへコピーできませんでした。下のプレビュー欄から手動でコピーしてください。",
        });
      }
    } finally {
      copyReportInFlightRef.current = false;
    }
  };

  const handleDownloadReport = () => {
    const isMd = reportFormat === "markdown";
    triggerDownload(
      isMd ? "loudness-qc-report.md" : "loudness-qc-report.csv",
      reportPreview,
      isMd ? "text/markdown;charset=utf-8" : "text/csv;charset=utf-8",
    );
    setQcNotice({
      tone: "ok",
      message: `${isMd ? "loudness-qc-report.md" : "loudness-qc-report.csv"} を保存しました。`,
    });
  };

  const handleExportJson = () => {
    const res = exportCustomLoudnessSpecsJson(customSpecs);
    if (!res.ok || !res.json) {
      setQcNotice({ tone: "error", message: res.error ?? "書き出せませんでした。" });
      return;
    }
    setJsonText(res.json);
    setQcNotice({ tone: "ok", message: `独自納品規格 ${res.count} 件を JSON に書き出しました。` });
  };

  const handleCopyJson = async () => {
    if (copyJsonInFlightRef.current) return;
    const src = jsonText.trim() || exportCustomLoudnessSpecsJson(customSpecs).json || "";
    if (!src) {
      setQcNotice({ tone: "error", message: "コピーする独自納品規格がありません。" });
      return;
    }
    setJsonText(src);
    copyJsonInFlightRef.current = true;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(src);
      if (mountedRef.current) {
        setQcNotice({ tone: "ok", message: "規格パック JSON をコピーしました。" });
      }
    } catch {
      if (mountedRef.current) {
        setQcNotice({
          tone: "error",
          message:
            "クリップボードへコピーできませんでした。下の入力欄から手動でコピーしてください。",
        });
      }
    } finally {
      copyJsonInFlightRef.current = false;
    }
  };

  const applyImportJson = (raw: string) => {
    const res = importCustomLoudnessSpecsJson(raw, customSpecs, dupMode);
    if (!res.ok) {
      setQcNotice({ tone: "error", message: res.error ?? "読み込めませんでした。" });
      return;
    }
    persistCustomLoudnessSpecs(res.nextSpecs, storage);
    setCustomSpecs(res.nextSpecs);
    const parts: string[] = [];
    if (res.addedCount > 0) parts.push(`追加 ${res.addedCount} 件`);
    if (res.overwrittenCount > 0) parts.push(`上書き ${res.overwrittenCount} 件`);
    if (res.renamedCount > 0) parts.push(`別名 ${res.renamedCount} 件`);
    if (res.skippedDuplicate > 0) parts.push(`重複スキップ ${res.skippedDuplicate} 件`);
    if (res.skippedInvalid > 0) parts.push(`不正スキップ ${res.skippedInvalid} 件`);
    setQcNotice({ tone: "ok", message: `取り込み完了（${parts.join(" / ")}）` });
  };

  const applyImportJsonRef = useRef<(raw: string) => void>(() => {});
  applyImportJsonRef.current = applyImportJson;

  const handleJsonFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (activeReaderRef.current) {
      try {
        activeReaderRef.current.abort();
      } catch {}
      activeReaderRef.current = null;
    }
    const gen = ++readerGenRef.current;
    const reader = new FileReader();
    activeReaderRef.current = reader;
    reader.onload = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (!mountedRef.current || readerGenRef.current !== gen) return;
      const content = typeof reader.result === "string" ? reader.result : "";
      setJsonText(content);
      applyImportJsonRef.current(content);
    };
    reader.onerror = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (!mountedRef.current || readerGenRef.current !== gen) return;
      setQcNotice({ tone: "error", message: "選択したファイルを読み込めませんでした。" });
    };
    reader.onabort = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
    };
    reader.readAsText(file);
  };

  return (
    <section
      aria-label="Fairlight ラウドネス計器・マスタリング"
      data-testid="fairlight-loudness-mastering-panel"
      data-loudness-standard={standard.id}
      data-active-mastering-preset={activeMasteringPresetId ?? ""}
      data-ab-mode={abCompareMode}
      data-meter-active={isMeterActive ? "true" : "false"}
      data-clipping={effectiveAnalysis.isClipping ? "true" : "false"}
      className={`shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Top Strip: Title + Delivery Standard Selector + Action Controls */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <Activity className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
          <span className="text-[10px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
            ラウドネス計器・マスタリング
          </span>
          <span className="hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-muted)] sm:inline">
            放送規格 BS.1770-4 · {displayTargetLabel}
          </span>
          {effectiveAnalysis.isClipping && (
            <span
              role="alert"
              data-testid="loudness-clip-warning"
              className="flex items-center gap-1 rounded-[2px] bg-[var(--status-danger)] px-1.5 py-[1px] text-[10px] font-bold text-[var(--status-danger-on-solid)]"
            >
              <AlertTriangle className="h-2.5 w-2.5" />
              <span>
                CLIP 超過 ({formatLoudnessReadout(effectiveAnalysis.truePeakDbtp, "dBTP")})
              </span>
            </span>
          )}
          {!effectiveAnalysis.isClipping && isWithinTarget && (
            <span
              data-testid="loudness-target-ok"
              className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-[1px] text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
            >
              基準内
            </span>
          )}
        </div>

        {/* Delivery Loudness Standard Selector */}
        <div className="flex flex-wrap items-center gap-1">
          <fieldset
            aria-label="配信ラウドネス基準"
            className="m-0 flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] p-0.5"
          >
            {LOUDNESS_STANDARDS.map((std) => {
              const active = !activeCustomSpec && std.id === standard.id;
              return (
                <button
                  key={std.id}
                  type="button"
                  data-testid={`loudness-standard-${std.id}`}
                  aria-pressed={active}
                  title={`${std.label}（目標 ${std.targetLufs.toFixed(1)} LUFS / 天井 ${std.maxTruePeakDbtp.toFixed(1)} dBTP）`}
                  onClick={() => {
                    setActiveCustomSpecId(null);
                    onSelectStandard(std.id);
                  }}
                  className={`h-[20px] whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-semibold transition-colors ${
                    active
                      ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {std.shortLabel}
                </button>
              );
            })}
          </fieldset>

          {onResetMeter && (
            <button
              type="button"
              data-testid="loudness-meter-reset-btn"
              aria-label="ラウドネス計器をリセット"
              title="総合 LUFS・LRA・ピークホールドをリセット"
              onClick={onResetMeter}
              className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              <span>計器リセット</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Body: Compact 2-Part Layout (Meter + Numeric Readouts | Presets + Actions) */}
      <div
        className={`grid gap-2 px-2.5 py-2 ${compact ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-12"}`}
      >
        {/* Left: Live Segmented Meter Bar + M/S/I/LRA/TP Readouts */}
        <div className="flex flex-col gap-1.5 lg:col-span-6">
          {/* Segmented Horizontal Loudness Bar with Target Reference Line */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10px]">
              <span className="font-semibold text-[var(--text-secondary)]">
                出力ラウドネス計 (LUFS)
              </span>
              <span className="font-timecode text-[var(--text-muted)]">
                目標{" "}
                <strong className="text-[var(--accent-focus)]">
                  {activeTargetSpec.targetLufs.toFixed(1)} LUFS
                </strong>{" "}
                / 天井 {activeTargetSpec.maxTruePeakDbtp.toFixed(1)} dBTP
              </span>
            </div>

            <div
              role="img"
              aria-label={`リアルタイム ラウドネス計器 ${formatLoudnessReadout(effectiveAnalysis.momentaryLufs, "LUFS")}`}
              data-testid="loudness-segmented-bar"
              data-lit-segments={litSegments}
              className="relative flex h-[16px] w-full items-stretch gap-[2px] rounded-[1px] bg-[var(--meter-well-bg)] p-[2px]"
            >
              {METER_SEGMENT_INDICES.map((segIdx) => {
                const isLit = segIdx < litSegments;
                const litColor = resolveSegmentColor(
                  segIdx,
                  METER_SEGMENT_COUNT,
                  targetMarkerRatio,
                );
                return (
                  <span
                    key={segIdx}
                    data-segment-lit={isLit ? "true" : "false"}
                    className="block flex-1 rounded-[0.5px] transition-opacity duration-75"
                    style={{
                      backgroundColor: isLit ? litColor : "#1c2028",
                      opacity: isLit ? 1 : 0.72,
                    }}
                  />
                );
              })}

              {/* Short-term indicator tick */}
              {shortTermRatio > 0 && (
                <span
                  aria-hidden="true"
                  title={`短期 (S): ${formatLoudnessReadout(effectiveAnalysis.shortTermLufs, "LUFS")}`}
                  className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[#e6e8ec]/75"
                  style={{ left: `${(shortTermRatio * 100).toFixed(1)}%` }}
                />
              )}

              {/* Integrated indicator dot */}
              {integratedRatio > 0 && (
                <span
                  aria-hidden="true"
                  title={`総合 (I): ${formatLoudnessReadout(effectiveAnalysis.integratedLufs, "LUFS")}`}
                  className="pointer-events-none absolute top-1/2 h-[6px] w-[6px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--border-default)] bg-[#3fb97a]"
                  style={{ left: `${(integratedRatio * 100).toFixed(1)}%` }}
                />
              )}

              {/* Target Standard Marker Line */}
              <span
                aria-hidden="true"
                data-testid="loudness-target-marker"
                title={`目標基準線 ${activeTargetSpec.targetLufs.toFixed(1)} LUFS`}
                className="pointer-events-none absolute -top-[2px] -bottom-[2px] w-[2px] bg-[var(--accent-focus)] shadow-[0_0_6px_rgba(75,141,248,0.85)]"
                style={{ left: `${(targetMarkerRatio * 100).toFixed(1)}%` }}
              />
            </div>

            {/* Scale Labels */}
            <div
              aria-hidden="true"
              data-testid="loudness-scale-ticks"
              className="relative mt-1 h-[14px] select-none font-timecode text-[10px] text-[var(--text-muted)]"
            >
              {METER_SCALE_TICK_POSITIONS.map(({ tick, leftPct, align }) => {
                const isTargetTick = Math.abs(tick - activeTargetSpec.targetLufs) < 0.6;
                const positionClass =
                  align === "left" ? "left-0" : align === "right" ? "right-0" : "-translate-x-1/2";
                return (
                  <span
                    key={tick}
                    data-scale-tick={tick}
                    data-scale-pct={leftPct}
                    className={`absolute whitespace-nowrap leading-none ${positionClass} ${
                      isTargetTick ? "font-bold text-[var(--accent-focus)]" : ""
                    }`}
                    style={align === "center" ? { left: `${leftPct}%` } : undefined}
                  >
                    {tick}
                  </span>
                );
              })}
            </div>
          </div>

          {/* Numeric Readout Strip: M / S / I / LRA / True Peak */}
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 md:grid-cols-5">
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1 text-center">
              <div className="text-[10px] font-semibold text-[var(--text-muted)]">瞬間 (M)</div>
              <div
                data-testid="loudness-readout-momentary"
                className={`font-timecode text-[11px] font-bold ${
                  isMeterActive ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
                }`}
              >
                {formatLoudnessReadout(effectiveAnalysis.momentaryLufs)}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">LUFS</div>
            </div>

            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1 text-center">
              <div className="text-[10px] font-semibold text-[var(--text-muted)]">短期 (S)</div>
              <div
                data-testid="loudness-readout-short-term"
                className={`font-timecode text-[11px] font-bold ${
                  isMeterActive ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
                }`}
              >
                {formatLoudnessReadout(effectiveAnalysis.shortTermLufs)}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">LUFS</div>
            </div>

            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1 text-center">
              <div className="text-[10px] font-semibold text-[var(--text-muted)]">総合 (I)</div>
              <div
                data-testid="loudness-readout-integrated"
                className={`font-timecode text-[11px] font-bold ${
                  !isMeterActive
                    ? "text-[var(--text-muted)]"
                    : isWithinTarget
                      ? "text-[var(--status-ok)]"
                      : "text-[var(--accent-focus)]"
                }`}
              >
                {formatLoudnessReadout(effectiveAnalysis.integratedLufs)}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">
                {loudnessDeltaFromTarget !== null
                  ? `差 ${loudnessDeltaFromTarget > 0 ? "+" : ""}${loudnessDeltaFromTarget.toFixed(1)}`
                  : "LUFS"}
              </div>
            </div>

            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1 text-center">
              <div className="text-[10px] font-semibold text-[var(--text-muted)]">音量幅 (LRA)</div>
              <div
                data-testid="loudness-readout-lra"
                className={`font-timecode text-[11px] font-bold ${
                  isMeterActive ? "text-[var(--text-secondary)]" : "text-[var(--text-muted)]"
                }`}
              >
                {isMeterActive ? effectiveAnalysis.lraLu.toFixed(1) : "--.-"}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">LU</div>
            </div>

            <div
              className={`col-span-2 rounded-[2px] border px-1.5 py-1 text-center sm:col-span-1 ${
                effectiveAnalysis.isClipping
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-subbar)]"
              }`}
            >
              <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                トゥルーピーク
              </div>
              <div
                data-testid="loudness-readout-true-peak"
                className={`font-timecode text-[11px] font-bold ${
                  !isMeterActive
                    ? "text-[var(--text-muted)]"
                    : effectiveAnalysis.isClipping
                      ? "text-[var(--btn-danger-fg)]"
                      : "text-[var(--text-primary)]"
                }`}
              >
                {formatLoudnessReadout(effectiveAnalysis.truePeakDbtp)}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">dBTP</div>
            </div>
          </div>
        </div>

        {/* Right: 6 Studio Mastering Presets + A/B Compare + Auto Loudness Normalize */}
        <div className="flex flex-col justify-between gap-1.5 lg:col-span-6">
          <div>
            <div className="mb-1 flex items-center justify-between text-[10px]">
              <span className="flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
                <Sparkles className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                <span>用途別マスタリングプリセット (6種)</span>
              </span>
              <span className="font-timecode text-[var(--text-muted)]">
                出力ゲイン {formatSignedDb(chain.outputGainDb)}
              </span>
            </div>

            <fieldset
              aria-label="Fairlight マスタリングプリセット"
              className="m-0 grid grid-cols-2 gap-1 border-0 p-0 sm:grid-cols-3"
            >
              {FAIRLIGHT_MASTERING_PRESETS.map((preset) => {
                const active = activeMasteringPresetId === preset.id && !isOriginalMode;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`mastering-preset-${preset.id}`}
                    data-mastering-preset={preset.id}
                    aria-pressed={active}
                    title={`${preset.labelJa}: ${preset.description}`}
                    onClick={() => onApplyMasteringPreset(preset.id)}
                    className={`flex h-[24px] items-center justify-between gap-1 rounded-[2px] border px-2 text-left text-[10px] font-medium transition-colors ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-focus)]/20 font-semibold text-[var(--accent-focus)]"
                        : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="truncate">{preset.labelJa}</span>
                  </button>
                );
              })}
            </fieldset>
          </div>

          {/* A/B Compare + Auto Loudness Normalize Action Bar */}
          <div className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <button
                type="button"
                data-testid="mastering-ab-compare-toggle"
                aria-label="A/B 比較 (原音 / 適用後)"
                aria-pressed={isOriginalMode}
                onClick={onToggleAbCompare}
                className={`flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
                  isOriginalMode
                    ? "border-[var(--status-warn)] bg-[var(--status-warn)] text-[var(--status-warn-on-solid)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <ArrowLeftRight className="h-3 w-3 shrink-0" />
                <span>
                  {isOriginalMode ? "A/B 比較: 原音 (B) 表示中" : "A/B 比較 (原音 / 適用後)"}
                </span>
              </button>

              <div className="flex flex-wrap items-center gap-1.5">
                {lastNormalizeDeltaDb !== null && (
                  <span
                    data-testid="loudness-normalize-delta"
                    className="flex items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 font-timecode text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
                  >
                    <Sliders className="h-2.5 w-2.5" />
                    <span>
                      {lastNormalizeDeltaDb >= 0 ? "+" : ""}
                      {lastNormalizeDeltaDb.toFixed(1)} dB 適用
                      {lastNormalizeCeilingLimited ? "（天井保護）" : ""}
                    </span>
                  </span>
                )}

                <button
                  type="button"
                  data-testid="loudness-auto-normalize-btn"
                  data-probe-fallback={!isMeterActive ? "true" : "false"}
                  title={
                    normalizePreview
                      ? `目標 ${activeTargetSpec.targetLufs.toFixed(1)} LUFS へ ${formatSignedDb(normalizePreview.gainDb)} 自動補正${normalizePreview.ceilingLimited ? "（ピーク天井保護あり）" : ""}`
                      : `停止中のため基準テスト音で目標 ${activeTargetSpec.targetLufs.toFixed(1)} LUFS へ仮正規化します（実素材の精密調整は「試聴再生」または再生中に実行）`
                  }
                  onClick={handleClickAutoNormalize}
                  className="flex h-[24px] items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] transition-all hover:brightness-110"
                >
                  <Wand2 className="h-3 w-3 shrink-0" />
                  <span>目標音圧へ自動正規化</span>
                </button>
              </div>
            </div>

            {!isMeterActive && (
              <p
                data-testid="loudness-normalize-hint"
                className="m-0 text-[10px] leading-snug text-[var(--text-muted)]"
              >
                {usedProbeFallbackNotice
                  ? "停止中のため基準テスト音 (-18 dBFS) で仮正規化を適用しました。実素材の精密計測は「試聴再生」またはタイムライン再生中に実行してください。"
                  : "停止中でも基準テスト音で仮正規化できます（実素材の精密計測は「試聴再生」または再生中に実行）"}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Custom Specs / Measurement History / QC Report / JSON Pack */}
      <div
        data-testid="loudness-qc-section"
        className="mt-2 space-y-2 border-t border-[var(--border-subtle)] px-2.5 pb-2.5 pt-2 text-[10px]"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-[var(--text-primary)]">
              適用中規格: {activeTargetSpec.name}
            </span>
            <span
              data-testid="loudness-qc-status-badge"
              className={`rounded-[2px] border px-1.5 py-0.5 font-semibold ${
                qcEvaluation.status === "pass"
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : qcEvaluation.status === "warn"
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : qcEvaluation.status === "fail"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)]"
              }`}
            >
              判定: {qcEvaluation.statusJa}
            </span>
            <span className="text-[var(--text-secondary)]">
              目標 {activeTargetSpec.targetLufs.toFixed(1)} LUFS / 天井{" "}
              {activeTargetSpec.maxTruePeakDbtp.toFixed(1)} dBTP / 許容 ±
              {activeTargetSpec.toleranceLu.toFixed(1)} / 上限 LRA{" "}
              {activeTargetSpec.maxLraLu.toFixed(1)}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="loudness-record-measure-btn"
              onClick={handleRecordMeasurement}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
            >
              現在値を履歴に記録
            </button>
            {activeCustomSpec && (
              <button
                type="button"
                onClick={() => setActiveCustomSpecId(null)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-2 py-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                既定規格へ戻す
              </button>
            )}
          </div>
        </div>

        {qcNotice && (
          <div
            role={qcNotice.tone === "error" ? "alert" : "status"}
            data-testid="loudness-qc-notice"
            className={`rounded-[2px] border px-2 py-1 ${
              qcNotice.tone === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-subbar)] text-[var(--status-ok)]"
            }`}
          >
            {qcNotice.message}
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
          {/* Custom Delivery Specs */}
          <div
            data-testid="loudness-custom-specs-card"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="font-semibold text-[var(--text-primary)]">
                独自納品規格（{customSpecs.length} 件）
              </span>
              <button
                type="button"
                data-testid="loudness-fav-filter-btn"
                aria-pressed={favoriteOnly}
                onClick={() => setFavoriteOnly((prev) => !prev)}
                className={`inline-flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 ${
                  favoriteOnly
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                }`}
              >
                <Star className={`h-2.5 w-2.5 ${favoriteOnly ? "fill-current" : ""}`} />
                <span>お気に入り {activeFavCount}</span>
              </button>
            </div>
            <div className="space-y-1">
              <input
                type="text"
                data-testid="loudness-spec-name"
                aria-label="独自規格名"
                value={specName}
                onChange={(e) => setSpecName(e.target.value)}
                onKeyDown={(e) => handleInputKeyDown(e, handleSaveCustomSpec)}
                placeholder="規格名（例: CM納品）"
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[var(--text-primary)]"
              />
              <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
                <input
                  type="number"
                  data-testid="loudness-spec-target"
                  aria-label="目標LUFS"
                  step={0.5}
                  value={specTargetLufs}
                  onChange={(e) => setSpecTargetLufs(e.target.value)}
                  onKeyDown={(e) => handleInputKeyDown(e, handleSaveCustomSpec)}
                  title="目標 LUFS (-48〜-5)"
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-1 text-center font-mono tabular-nums text-[var(--text-primary)]"
                />
                <input
                  type="number"
                  data-testid="loudness-spec-tp"
                  aria-label="最大天井dBTP"
                  step={0.1}
                  value={specMaxTp}
                  onChange={(e) => setSpecMaxTp(e.target.value)}
                  onKeyDown={(e) => handleInputKeyDown(e, handleSaveCustomSpec)}
                  title="True Peak 天井 dBTP (-12〜0)"
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-1 text-center font-mono tabular-nums text-[var(--text-primary)]"
                />
                <input
                  type="number"
                  data-testid="loudness-spec-tol"
                  aria-label="許容誤差LU"
                  step={0.1}
                  value={specTolerance}
                  onChange={(e) => setSpecTolerance(e.target.value)}
                  onKeyDown={(e) => handleInputKeyDown(e, handleSaveCustomSpec)}
                  title="許容誤差 LU (0.1〜6)"
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-1 text-center font-mono tabular-nums text-[var(--text-primary)]"
                />
                <input
                  type="number"
                  data-testid="loudness-spec-lra"
                  aria-label="音量幅上限LRA"
                  step={0.5}
                  value={specMaxLra}
                  onChange={(e) => setSpecMaxLra(e.target.value)}
                  onKeyDown={(e) => handleInputKeyDown(e, handleSaveCustomSpec)}
                  title="LRA 上限 LU (1〜30)"
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-1 text-center font-mono tabular-nums text-[var(--text-primary)]"
                />
              </div>
            </div>
            <div className="flex items-center gap-1">
              <input
                type="text"
                data-testid="loudness-spec-note"
                aria-label="規格メモ"
                value={specNote}
                onChange={(e) => setSpecNote(e.target.value)}
                onKeyDown={(e) => handleInputKeyDown(e, handleSaveCustomSpec)}
                placeholder="納品先・注意点メモ（任意）"
                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[var(--text-primary)]"
              />
              <button
                type="button"
                data-testid="loudness-save-spec-btn"
                onClick={handleSaveCustomSpec}
                className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 font-semibold text-[var(--accent-on-solid)] hover:brightness-110"
              >
                <BookmarkPlus className="h-3 w-3" />
                <span>保存</span>
              </button>
            </div>
            <div className="max-h-[88px] space-y-1 overflow-y-auto">
              {sortedCustomSpecs.length === 0 ? (
                <div className="rounded-[2px] border border-dashed border-[var(--border-default)] px-2 py-1.5 text-center text-[var(--text-muted)]">
                  {favoriteOnly ? "お気に入り規格がありません" : "独自納品規格はまだありません"}
                </div>
              ) : (
                sortedCustomSpecs.map((spec) => {
                  const isActive = activeCustomSpecId === spec.id;
                  const isFav = favoriteSet.has(spec.id);
                  return (
                    <div
                      key={spec.id}
                      data-custom-loudness-spec={spec.name}
                      className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 ${
                        isActive
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                      }`}
                    >
                      <button
                        type="button"
                        aria-label={`${spec.name} をお気に入り${isFav ? "解除" : "登録"}`}
                        aria-pressed={isFav}
                        onClick={() =>
                          setFavoriteIds(
                            toggleFavoriteLoudnessSpecId(spec.id, favoriteIds, storage),
                          )
                        }
                        className={
                          isFav ? "text-[var(--tone-amber-fg)]" : "text-[var(--text-muted)]"
                        }
                      >
                        <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveCustomSpecId(spec.id);
                          setQcNotice({ tone: "ok", message: `「${spec.name}」を適用しました。` });
                        }}
                        className="flex min-w-0 flex-1 items-center justify-between gap-1 text-left"
                      >
                        <span className="truncate font-medium">{spec.name}</span>
                        <span className="shrink-0 font-mono tabular-nums text-[var(--text-secondary)]">
                          {spec.targetLufs.toFixed(1)} / {spec.maxTruePeakDbtp.toFixed(1)}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`${spec.name} を削除`}
                        onClick={() => handleDeleteCustomSpec(spec.id, spec.name)}
                        className="text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Measurement History & Comparison */}
          <div
            data-testid="loudness-history-card"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                <History className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>測定履歴・前後比較（{history.length} 件）</span>
              </span>
              <button
                type="button"
                data-testid="loudness-history-clear-btn"
                disabled={history.length === 0}
                onClick={handleClearHistory}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[var(--text-secondary)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                履歴クリア
              </button>
            </div>
            {historyComparison && (
              <div
                data-testid="loudness-history-diff"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono tabular-nums text-[var(--text-primary)]"
              >
                直近差分: LUFS{" "}
                {historyComparison.lufsDelta !== null
                  ? `${historyComparison.lufsDelta >= 0 ? "+" : ""}${historyComparison.lufsDelta.toFixed(1)}`
                  : "--.-"}{" "}
                / 天井{" "}
                {historyComparison.tpDelta !== null
                  ? `${historyComparison.tpDelta >= 0 ? "+" : ""}${historyComparison.tpDelta.toFixed(1)}`
                  : "--.-"}{" "}
                dB / LRA {historyComparison.lraDelta >= 0 ? "+" : ""}
                {historyComparison.lraDelta.toFixed(1)}
              </div>
            )}
            <div className="max-h-[112px] space-y-1 overflow-y-auto">
              {history.length === 0 ? (
                <div className="rounded-[2px] border border-dashed border-[var(--border-default)] px-2 py-3 text-center text-[var(--text-muted)]">
                  「現在値を履歴に記録」または「目標音圧へ自動正規化」で比較履歴が溜まります
                </div>
              ) : (
                history.map((h) => (
                  <div
                    key={h.id}
                    className="flex flex-wrap items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono tabular-nums"
                  >
                    <span className="truncate font-sans font-medium text-[var(--text-primary)]">
                      [{h.kind === "normalize" ? "正規化" : "計測"}] {h.specName}
                    </span>
                    <span className="text-[var(--text-secondary)]">
                      {h.integratedLufs !== null ? h.integratedLufs.toFixed(1) : "--.-"} LUFS /{" "}
                      {h.truePeakDbtp !== null ? h.truePeakDbtp.toFixed(1) : "--.-"} dBTP
                      {h.appliedGainDb !== null
                        ? ` (${h.appliedGainDb >= 0 ? "+" : ""}${h.appliedGainDb.toFixed(1)}dB)`
                        : ""}{" "}
                      · {h.statusJa}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* QC Report Export (Markdown / CSV) */}
          <div
            data-testid="loudness-qc-report-card"
            className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                <FileText className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>納品前音圧チェック報告書</span>
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="loudness-report-md-btn"
                  aria-pressed={reportFormat === "markdown"}
                  onClick={() => setReportFormat("markdown")}
                  className={`rounded-[2px] border px-1.5 py-0.5 ${
                    reportFormat === "markdown"
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  Markdown
                </button>
                <button
                  type="button"
                  data-testid="loudness-report-csv-btn"
                  aria-pressed={reportFormat === "csv"}
                  onClick={() => setReportFormat("csv")}
                  className={`rounded-[2px] border px-1.5 py-0.5 ${
                    reportFormat === "csv"
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  CSV
                </button>
                <button
                  type="button"
                  data-testid="loudness-report-copy-btn"
                  onClick={() => void handleCopyReport()}
                  className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[var(--text-primary)]"
                >
                  <ClipboardCopy className="h-2.5 w-2.5" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="loudness-report-download-btn"
                  onClick={handleDownloadReport}
                  className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[var(--text-primary)]"
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>保存</span>
                </button>
              </div>
            </div>
            <textarea
              data-testid="loudness-report-preview"
              aria-label="音圧チェック報告書プレビュー"
              readOnly
              rows={4}
              value={reportPreview}
              onKeyDown={(e) => handleInputKeyDown(e)}
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
            />
          </div>

          {/* Custom Spec Pack JSON Export / Import */}
          <div
            data-testid="loudness-json-share-card"
            className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="font-semibold text-[var(--text-primary)]">
                独自規格パック JSON 共有
              </span>
              <div className="flex items-center gap-1">
                <select
                  aria-label="重複時の処理"
                  data-testid="loudness-dup-mode"
                  value={dupMode}
                  onChange={(e) => setDupMode(e.target.value as LoudnessImportDupMode)}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[var(--text-primary)]"
                >
                  <option value="rename">重複は別名追加</option>
                  <option value="skip">重複はスキップ</option>
                  <option value="overwrite">重複は上書き</option>
                </select>
                <button
                  type="button"
                  data-testid="loudness-json-export-btn"
                  onClick={handleExportJson}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[var(--text-primary)]"
                >
                  書き出し
                </button>
                <button
                  type="button"
                  data-testid="loudness-json-copy-btn"
                  onClick={() => void handleCopyJson()}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[var(--text-primary)]"
                >
                  コピー
                </button>
              </div>
            </div>
            <textarea
              data-testid="loudness-json-textarea"
              aria-label="独自納品規格パック JSON"
              rows={3}
              value={jsonText}
              onChange={(e) => setJsonText(e.target.value)}
              onKeyDown={(e) => handleInputKeyDown(e)}
              placeholder="共有用 JSON を貼り付け、または「書き出し」を押してください"
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
            />
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="loudness-json-import-btn"
                onClick={() => applyImportJson(jsonText)}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
              >
                <Upload className="h-3 w-3" />
                <span>JSON から読み込み</span>
              </button>
              <button
                type="button"
                onClick={() => jsonFileInputRef.current?.click()}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-primary)]"
              >
                ファイル選択
              </button>
              <input
                ref={jsonFileInputRef}
                type="file"
                accept=".json,.txt"
                onChange={handleJsonFileChange}
                className="hidden"
              />
            </div>
          </div>
        </div>
      </div>
      <MultibandDynamicsStudioPanel />
    </section>
  );
}
