import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  FileText,
  Lock,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  Undo2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  buildInbetweenEvaluationReport,
  computeSceneEvaluationMetrics,
  INBETWEEN_COSTUME_PRESETS,
  INBETWEEN_MOTION_LABELS,
  INBETWEEN_MOTION_ORDER,
  type InbetweenAnomaly,
  type InbetweenCostumeVariant,
  type InbetweenSceneState,
  type InbetweenStroke,
  resolveComparisonFrameStrokes,
  verifySceneInvariants,
} from "./inbetweenEvalEngine";
import {
  captureInbetweenUndoSnapshot,
  exportInbetweenCsv,
  exportInbetweenJson,
  exportInbetweenMarkdown,
  filterInbetweenFrames,
  formatInbetweenImportSummary,
  hasUnresolvedAnomaly,
  INBETWEEN_FRAME_FILTER_OPTIONS,
  INBETWEEN_MAX_HISTORY,
  type InbetweenExportFormat,
  type InbetweenFrameFilterMode,
  type InbetweenImportConflictPolicy,
  type InbetweenSavedReportSnapshot,
  type InbetweenUndoSnapshot,
  inbetweenUndoSignature,
  loadSavedInbetweenReports,
  planInbetweenReportImport,
  pushInbetweenUndoHistory,
  saveInbetweenReports,
} from "./inbetweenEvalExport";
import {
  getInbetweenEvalState,
  inbetweenEvalActions,
  resolveProjectInbetweenEval,
  useInbetweenEvalState,
} from "./inbetweenEvalStore";

const MAX_IMPORT_JSON_BYTES = 512 * 1024;
const BLOB_REVOKE_DELAY_MS = 1000;
const ALLOWED_JSON_MIMES = new Set(["", "application/json", "text/json", "application/x-json"]);
const STRICT_DECIMAL_RE = /^[+]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const utf8Encoder = new TextEncoder();

function getUtf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

function hasDisallowedControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

function hasDisallowedControlCharInJson(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): boolean {
  if (depth > 64) return true;
  if (typeof value === "string") return hasDisallowedControlChar(value);
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasDisallowedControlCharInJson(item, seen, depth + 1)) return true;
    }
    return false;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (hasDisallowedControlChar(key)) return true;
    if (hasDisallowedControlCharInJson(entry, seen, depth + 1)) return true;
  }
  return false;
}

function normalizeTimingDraft(raw: string): string {
  return raw
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/＋/g, "+")
    .replace(/[－ー]/g, "-");
}

function parseStrictTimingInput(
  raw: string,
  min: number,
  max: number,
  labelJa: string,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (hasDisallowedControlChar(raw)) {
    return { ok: false, error: `${labelJa}に制御文字は使用できません。` };
  }
  const normalized = normalizeTimingDraft(raw).trim();
  if (!normalized) {
    return { ok: false, error: `${labelJa}を入力してください（${min}〜${max} 分）。` };
  }
  if (normalized === "-0" || normalized.startsWith("-")) {
    return { ok: false, error: `${labelJa}に負の値は指定できません（${min}〜${max} 分）。` };
  }
  if (!STRICT_DECIMAL_RE.test(normalized)) {
    return { ok: false, error: `${labelJa}は有効な数値で入力してください（${min}〜${max} 分）。` };
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: `${labelJa}は有限の数値で入力してください。` };
  }
  if (parsed < min || parsed > max) {
    return { ok: false, error: `${labelJa}は ${min}〜${max} 分の範囲で入力してください。` };
  }
  return { ok: true, value: Math.round(parsed * 10) / 10 };
}

function isAllowedJsonFile(
  file: File,
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  const lowerName = (file.name || "").trim().toLowerCase();
  if (!lowerName.endsWith(".json")) {
    return { ok: false, error: "JSON ファイル（.json）を選択してください。" };
  }
  const baseMime = (file.type || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_JSON_MIMES.has(baseMime)) {
    return { ok: false, error: "未対応のファイル形式です（JSON のみ取り込めます）。" };
  }
  if (typeof file.size === "number" && file.size === 0) {
    return { ok: false, error: "空のファイル（0 バイト）は取り込めません。" };
  }
  if (typeof file.size === "number" && file.size > MAX_IMPORT_JSON_BYTES) {
    return {
      ok: false,
      error: `ファイル容量が上限（${Math.round(MAX_IMPORT_JSON_BYTES / 1024)} KB）を超えています。`,
    };
  }
  return { ok: true };
}

function isSelectElementFocused(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement as { tagName?: string } | null;
  return active?.tagName?.toUpperCase() === "SELECT";
}

function nextOccurrenceKey(counts: Map<string, number>, rawKey: string): string {
  const count = (counts.get(rawKey) ?? 0) + 1;
  counts.set(rawKey, count);
  return `${rawKey}__${count}`;
}

export interface InbetweenFrameCanvasSvgProps {
  readonly strokes: readonly InbetweenStroke[];
  readonly anomalies?: readonly InbetweenAnomaly[];
  readonly showAnomalies?: boolean;
  readonly labelJa: string;
  readonly subLabelJa?: string;
  readonly compact?: boolean;
  readonly frameless?: boolean;
  readonly testId?: string;
}

function buildSvgPolylinePath(
  points: readonly { readonly x: number; readonly y: number }[],
): string {
  if (points.length === 0) return "";
  return points
    .map(
      (pt, idx) => `${idx === 0 ? "M" : "L"} ${(pt.x * 320).toFixed(1)} ${(pt.y * 220).toFixed(1)}`,
    )
    .join(" ");
}

/**
 * 決定済み原画・手描き版・中割り候補版をアニメ作画用紙トーン上に精密描画する SVG レンダラー。
 * 手のオクルージョンマスク適用時（手描き版または隠れ修正済み候補）は、
 * 手のひら領域を紙色で遮蔽した上に前面の手ストロークを描くことで隠れの正否を目視判別できる。
 */
export function InbetweenFrameCanvasSvg({
  strokes,
  anomalies = [],
  showAnomalies = true,
  labelJa,
  subLabelJa,
  compact = false,
  frameless = false,
  testId,
}: InbetweenFrameCanvasSvgProps) {
  const sortedStrokes = useMemo(
    () => [...strokes].sort((a, b) => a.depthLayer - b.depthLayer),
    [strokes],
  );
  const handPalmStroke = useMemo(
    () => sortedStrokes.find((s) => s.strokeKey === "hand_palm"),
    [sortedStrokes],
  );
  const hasOccludedClippedFace = useMemo(
    () => sortedStrokes.some((s) => s.occludedClipped === true),
    [sortedStrokes],
  );
  const svgAnomalyKeys = new Map<string, number>();

  return (
    <div
      data-testid={testId}
      className={
        frameless
          ? "relative h-full w-full overflow-hidden bg-[#f8fafc]"
          : "relative overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[#f8fafc]"
      }
    >
      {labelJa.length > 0 && (
        <div
          data-testid={testId ? `${testId}-header` : undefined}
          className="flex items-center justify-between gap-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-semibold text-[var(--text-primary)]"
        >
          <span className="truncate">{labelJa}</span>
          {subLabelJa && (
            <span className="shrink-0 truncate font-mono text-[10px] font-normal text-[var(--text-secondary)]">
              {subLabelJa}
            </span>
          )}
        </div>
      )}
      <svg
        viewBox="0 0 320 220"
        className={`block w-full ${compact ? "h-[126px]" : "h-[248px]"}`}
        role="img"
        aria-label={labelJa}
      >
        {/* アニメタップ穴ガイド（作画用紙の視覚表現） */}
        <rect x="0" y="0" width="320" height="220" fill="#fbfcfd" />
        <line x1="0" y1="18" x2="320" y2="18" stroke="#e2e8f0" strokeWidth="1" />
        <circle cx="110" cy="9" r="3" fill="#cbd5e1" />
        <rect x="148" y="6" width="24" height="6" rx="3" fill="#cbd5e1" />
        <circle cx="210" cy="9" r="3" fill="#cbd5e1" />
        {/* 中心レジストレーション十字 */}
        <line x1="160" y1="22" x2="160" y2="214" stroke="#f1f5f9" strokeWidth="1" />
        <line x1="12" y1="110" x2="308" y2="110" stroke="#f1f5f9" strokeWidth="1" />

        {/* 背面ストローク（顔・髪・肩・衣装） */}
        {sortedStrokes
          .filter((s) => s.depthLayer < 20)
          .map((stroke) => (
            <path
              key={stroke.strokeKey}
              d={buildSvgPolylinePath(stroke.points)}
              fill="none"
              stroke={stroke.colorHex}
              strokeWidth={stroke.widthPx}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

        {/* 隠れ（オクルージョン）正常時: 手のひら輪郭で背面の顔線を遮蔽 */}
        {handPalmStroke && hasOccludedClippedFace && (
          <path
            d={`${buildSvgPolylinePath(handPalmStroke.points)} Z`}
            fill="#fbfcfd"
            stroke="none"
          />
        )}

        {/* 前面ストローク（手） */}
        {sortedStrokes
          .filter((s) => s.depthLayer >= 20)
          .map((stroke) => (
            <path
              key={stroke.strokeKey}
              d={buildSvgPolylinePath(stroke.points)}
              fill="none"
              stroke={stroke.colorHex}
              strokeWidth={stroke.widthPx}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

        {/* 輪郭崩れ・隠れ誤り・衣装不整合の自動検出ハイライト枠 */}
        {showAnomalies &&
          anomalies
            .filter((a) => !a.resolved)
            .map((anomaly) => {
              const strokeColor = anomaly.severity === "error" ? "#dc2626" : "#b45309";
              const fillColor =
                anomaly.severity === "error"
                  ? "rgba(220, 38, 38, 0.14)"
                  : "rgba(217, 119, 6, 0.16)";
              const tagText =
                anomaly.kind === "occlusion_error"
                  ? "隠れ誤り"
                  : anomaly.kind === "costume_mismatch"
                    ? "衣装不整合"
                    : "輪郭崩れ";
              const rx = anomaly.region.x * 320;
              const ry = anomaly.region.y * 220;
              const rw = Math.max(24, anomaly.region.w * 320);
              const rh = Math.max(20, anomaly.region.h * 220);
              const anomalyKey = nextOccurrenceKey(
                svgAnomalyKeys,
                `${anomaly.kind}_${anomaly.region.x}_${anomaly.region.y}_${anomaly.metricValue}`,
              );
              return (
                <g key={anomalyKey}>
                  <rect
                    x={rx}
                    y={ry}
                    width={rw}
                    height={rh}
                    rx="3"
                    fill={fillColor}
                    stroke={strokeColor}
                    strokeWidth="2"
                    strokeDasharray="4 2"
                  />
                  <rect
                    x={Math.min(244, Math.max(4, rx))}
                    y={Math.max(20, ry - 17)}
                    width="72"
                    height="16"
                    rx="2"
                    fill={strokeColor}
                  />
                  <text
                    x={Math.min(244, Math.max(4, rx)) + 6}
                    y={Math.max(20, ry - 17) + 11.5}
                    fill="#ffffff"
                    fontSize="10"
                    fontWeight="700"
                  >
                    {tagText}
                  </text>
                </g>
              );
            })}
      </svg>
    </div>
  );
}

export interface InbetweenSplitCompareStageProps {
  readonly handDrawnStrokes: readonly InbetweenStroke[];
  readonly candidateStrokes: readonly InbetweenStroke[];
  readonly anomalies: readonly InbetweenAnomaly[];
  readonly showAnomalies: boolean;
  readonly splitPercent: number;
  readonly frameSummaryJa: string;
  readonly compact?: boolean;
}

export function InbetweenSplitCompareStage({
  handDrawnStrokes,
  candidateStrokes,
  anomalies,
  showAnomalies,
  splitPercent,
  frameSummaryJa,
  compact = false,
}: InbetweenSplitCompareStageProps) {
  return (
    <div
      data-testid="inbetween-split-compare-stage"
      className="relative overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[#f8fafc]"
    >
      <div
        data-testid="inbetween-split-compare-header"
        className="flex items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-semibold text-[var(--text-primary)]"
      >
        <span>左: 手描き版 ({splitPercent}%)</span>
        <span className="truncate font-mono text-[10px] font-normal text-[var(--text-secondary)]">
          {frameSummaryJa}
        </span>
        <span>右: 中割り候補版 ({100 - splitPercent}%)</span>
      </div>
      <div className={`relative w-full ${compact ? "h-[126px]" : "h-[248px]"}`}>
        {/* 右側ベース: 中割り候補版 */}
        <div className="absolute inset-0">
          <InbetweenFrameCanvasSvg
            strokes={candidateStrokes}
            anomalies={anomalies}
            showAnomalies={showAnomalies}
            labelJa=""
            compact={compact}
            frameless
          />
        </div>
        {/* 左側クリップ: 手描き版 */}
        <div
          className="absolute inset-0 overflow-hidden"
          style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
        >
          <InbetweenFrameCanvasSvg
            strokes={handDrawnStrokes}
            showAnomalies={false}
            labelJa=""
            compact={compact}
            frameless
          />
        </div>
        {/* スプリット境界線 */}
        <div
          data-testid="inbetween-split-divider"
          className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[var(--accent-focus)] shadow-sm"
          style={{ left: `${splitPercent}%` }}
        />
      </div>
    </div>
  );
}

export interface InbetweenEvalStudioModalProps {
  readonly open: boolean;
  readonly projectId: string | null;
  readonly onClose: () => void;
  readonly initialRightTab?: StudioRightTab;
}

type StudioRightTab = "frame" | "costume" | "report";

function verdictBadgeClass(verdict: "adopt_conditional" | "defer_reject" | "needs_review"): string {
  if (verdict === "adopt_conditional") {
    return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
  }
  if (verdict === "defer_reject") {
    return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
  }
  return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
}

function decisionLabelJa(decision: "pending" | "adopted" | "rejected"): string {
  if (decision === "adopted") return "採用";
  if (decision === "rejected") return "不採用";
  return "未判定";
}

/**
 * 作画監督向けの広画面・同速比較評価スタジオ（並置／スプリット比較・24/12fps 同期再生・
 * コマ別手直し＆原画/止め不変ガード・回想/現在衣装＆設定版(#509)検証・動き別採否レポート）。
 */
export function InbetweenEvalStudioModal({
  open,
  projectId,
  onClose,
  initialRightTab = "frame",
}: InbetweenEvalStudioModalProps) {
  const storeState = useInbetweenEvalState();
  const projectState = resolveProjectInbetweenEval(storeState, projectId);
  const activeScene: InbetweenSceneState = projectState.scenes[projectState.activeMotionKind];
  const [rightTab, setRightTab] = useState<StudioRightTab>(initialRightTab);
  const [copiedReport, setCopiedReport] = useState(false);
  const [frameFilter, setFrameFilter] = useState<InbetweenFrameFilterMode>("all");
  const [historyPast, setHistoryPast] = useState<InbetweenUndoSnapshot[]>([]);
  const [historyFuture, setHistoryFuture] = useState<InbetweenUndoSnapshot[]>([]);
  const [exportFormat, setExportFormat] = useState<InbetweenExportFormat>("markdown");
  const [shareOpen, setShareOpen] = useState(false);
  const [importPolicy, setImportPolicy] = useState<InbetweenImportConflictPolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [shareFeedback, setShareFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const [savedReports, setSavedReports] = useState<InbetweenSavedReportSnapshot[]>(() =>
    loadSavedInbetweenReports(),
  );
  const [timingDrafts, setTimingDrafts] = useState<{
    reviewMinutes: string;
    repairMinutes: string;
    handDrawnMinutes: string;
  }>(() => ({
    reviewMinutes: String(activeScene.timing.reviewMinutes),
    repairMinutes: String(activeScene.timing.repairMinutes),
    handDrawnMinutes: String(activeScene.timing.handDrawnMinutes),
  }));
  const [timingError, setTimingError] = useState<string | null>(null);
  const [busyGuardNotice, setBusyGuardNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const skipNextTimingBlurRef = useRef<{
    reviewMinutes: boolean;
    repairMinutes: boolean;
    handDrawnMinutes: boolean;
  }>({ reviewMinutes: false, repairMinutes: false, handDrawnMinutes: false });

  const comparison = useMemo(
    () => resolveComparisonFrameStrokes(activeScene, projectState.currentFrameIndex),
    [activeScene, projectState.currentFrameIndex],
  );
  const activeMetrics = useMemo(() => computeSceneEvaluationMetrics(activeScene), [activeScene]);
  const invariants = useMemo(() => verifySceneInvariants(activeScene), [activeScene]);
  const fullReport = useMemo(() => buildInbetweenEvaluationReport(projectState), [projectState]);
  const visibleFrames = useMemo(
    () => filterInbetweenFrames(activeScene.frames, frameFilter),
    [activeScene.frames, frameFilter],
  );
  const formattedExportText = useMemo(() => {
    if (exportFormat === "csv") return exportInbetweenCsv(projectState);
    if (exportFormat === "json") return exportInbetweenJson(projectState);
    return exportInbetweenMarkdown(projectState);
  }, [exportFormat, projectState]);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const scopeEpochRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const copyInFlightRef = useRef(false);
  const importFileInFlightRef = useRef(false);
  const activeFileReaderRef = useRef<FileReader | null>(null);
  const pendingRevokeRef = useRef<Map<string, number>>(new Map());
  const actionLocksRef = useRef({
    download: false,
    copy: false,
    importApply: false,
    importFile: false,
    deleteReport: false,
  });
  const isClosingRef = useRef(false);
  const escapeHoldConsumedRef = useRef(false);
  const wasSliderDraggingRef = useRef(false);
  const sliderNormalEndRef = useRef(true);
  const escapeActionRef = useRef<() => void>(() => {});
  const backdropMouseDownRef = useRef(false);
  const sliderDrafts = useStudioRangeSliderDrafts<number | undefined>();
  const { cancelActive: rawCancelSliderDrag, isAnyDragging: isSliderDragging } = sliderDrafts;
  const cancelSliderDrag = useCallback(
    (expectedPointerId?: number, suppressTrailingChanges?: boolean) => {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      return rawCancelSliderDrag(expectedPointerId, suppressTrailingChanges);
    },
    [rawCancelSliderDrag],
  );
  const savedReportsRef = useRef(savedReports);
  savedReportsRef.current = savedReports;
  const importPolicyRef = useRef(importPolicy);
  importPolicyRef.current = importPolicy;
  const activeSceneTimingRef = useRef(activeScene.timing);
  activeSceneTimingRef.current = activeScene.timing;

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const abortActiveFileReader = useCallback(() => {
    const reader = activeFileReaderRef.current;
    activeFileReaderRef.current = null;
    if (reader) {
      try {
        reader.abort();
      } catch {
        // 既に完了／中断済みの例外は無視
      }
    }
  }, []);

  const scheduleRevokeObjectUrl = useCallback((url: string) => {
    if (typeof window === "undefined") {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // 既に解放済みの例外は無視
      }
      return;
    }
    const timerId = window.setTimeout(() => {
      pendingRevokeRef.current.delete(url);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // 既に解放済みの例外は無視
      }
    }, BLOB_REVOKE_DELAY_MS);
    pendingRevokeRef.current.set(url, timerId);
  }, []);

  const runWithSyncLock = (key: keyof typeof actionLocksRef.current, fn: () => void): boolean => {
    if (actionLocksRef.current[key]) return false;
    actionLocksRef.current[key] = true;
    queueMicrotask(() => {
      actionLocksRef.current[key] = false;
    });
    fn();
    return true;
  };

  const backdropGuardRef = useRef(
    createDualBackdropCloseGuard({
      isBusy: () =>
        isClosingRef.current || copyInFlightRef.current || importFileInFlightRef.current,
      onClose: () => {
        if (isClosingRef.current || copyInFlightRef.current || importFileInFlightRef.current) {
          return;
        }
        isClosingRef.current = true;
        queueMicrotask(() => {
          isClosingRef.current = false;
        });
        inbetweenEvalActions.setPlaying(false);
        onCloseRef.current();
      },
      onInvalidateMouseRef: () => {
        backdropMouseDownRef.current = false;
      },
    }),
  );

  useEffect(() => {
    mountedRef.current = true;
    const guard = backdropGuardRef.current;
    const revokeMap = pendingRevokeRef.current;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
      clearCopyTimer();
      abortActiveFileReader();
      for (const [url, timerId] of revokeMap.entries()) {
        if (typeof window !== "undefined") window.clearTimeout(timerId);
        try {
          if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(url);
          }
        } catch {
          // 既に解放済みの例外は無視
        }
      }
      revokeMap.clear();
      guard.reset();
      if (openRef.current && getInbetweenEvalState().playing) {
        inbetweenEvalActions.setPlaying(false);
      }
    };
  }, [abortActiveFileReader, clearCopyTimer]);

  const activeScopeKey = `${open ? "open" : "closed"}:${projectId ?? ""}`;
  const historyScopeKey = `${activeScopeKey}:${projectState.activeMotionKind}`;
  useEffect(() => {
    if (!activeScopeKey) return;
    scopeEpochRef.current += 1;
    clearCopyTimer();
    abortActiveFileReader();
    copyInFlightRef.current = false;
    importFileInFlightRef.current = false;
    isClosingRef.current = false;
    escapeHoldConsumedRef.current = false;
    wasSliderDraggingRef.current = false;
    sliderNormalEndRef.current = true;
    setCopiedReport(false);
    setShareFeedback(null);
    setTimingError(null);
    setBusyGuardNotice(null);
    cancelSliderDrag();
    backdropGuardRef.current.reset();
    if (!open && getInbetweenEvalState().playing) {
      inbetweenEvalActions.setPlaying(false);
    }
  }, [abortActiveFileReader, activeScopeKey, open, clearCopyTimer, cancelSliderDrag]);

  useEffect(() => {
    if (!historyScopeKey) return;
    setHistoryPast([]);
    setHistoryFuture([]);
    setFrameFilter("all");
    setTimingError(null);
  }, [historyScopeKey]);

  useEffect(() => {
    if (!historyScopeKey) return;
    skipNextTimingBlurRef.current = {
      reviewMinutes: false,
      repairMinutes: false,
      handDrawnMinutes: false,
    };
    setTimingDrafts({
      reviewMinutes: String(activeScene.timing.reviewMinutes),
      repairMinutes: String(activeScene.timing.repairMinutes),
      handDrawnMinutes: String(activeScene.timing.handDrawnMinutes),
    });
  }, [
    historyScopeKey,
    activeScene.timing.handDrawnMinutes,
    activeScene.timing.repairMinutes,
    activeScene.timing.reviewMinutes,
  ]);

  const applyUndoSnapshot = useCallback(
    (target: InbetweenUndoSnapshot) => {
      const currProject = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
      const currScene = currProject.scenes[target.motionKind];
      if (currScene.costumeBinding.adoptedCostume !== target.adoptedCostume) {
        inbetweenEvalActions.switchSceneCostume(
          target.adoptedCostume,
          projectId,
          target.motionKind,
        );
      }
      const afterCostumeScene = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId)
        .scenes[target.motionKind];
      for (const f of target.frames) {
        const slot = afterCostumeScene.frames.find((s) => s.frameIndex === f.frameIndex);
        const c = slot?.candidate;
        if (slot?.role !== "inbetween" || !c) continue;
        const adjChanged =
          c.manualAdjustment.contourCorrection !== f.contourCorrection ||
          c.manualAdjustment.occlusionFixed !== f.occlusionFixed ||
          c.manualAdjustment.offsetX !== f.offsetX ||
          c.manualAdjustment.offsetY !== f.offsetY ||
          c.manualAdjustment.noteJa !== f.noteJa;
        if (!f.edited && c.edited) {
          inbetweenEvalActions.resetCandidateEdit(f.frameIndex, projectId, target.motionKind);
        } else if (adjChanged || f.edited !== c.edited) {
          inbetweenEvalActions.editCandidateFrame(
            f.frameIndex,
            {
              contourCorrection: f.contourCorrection,
              occlusionFixed: f.occlusionFixed,
              offsetX: f.offsetX,
              offsetY: f.offsetY,
              noteJa: f.noteJa,
            },
            projectId,
            { motionKind: target.motionKind },
          );
        }
        const postEditSlot = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes[
          target.motionKind
        ].frames.find((s) => s.frameIndex === f.frameIndex);
        if (postEditSlot?.candidate && postEditSlot.candidate.decision !== f.decision) {
          inbetweenEvalActions.setFrameDecision(
            f.frameIndex,
            f.decision,
            projectId,
            target.motionKind,
          );
        }
      }
    },
    [projectId],
  );

  const runWithHistory = (mutate: () => void) => {
    const before = captureInbetweenUndoSnapshot(
      resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes[
        projectState.activeMotionKind
      ],
    );
    const beforeSig = inbetweenUndoSignature(before);
    mutate();
    const after = captureInbetweenUndoSnapshot(
      resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes[
        projectState.activeMotionKind
      ],
    );
    if (inbetweenUndoSignature(after) !== beforeSig) {
      setHistoryPast((prev) => pushInbetweenUndoHistory(prev, before, INBETWEEN_MAX_HISTORY));
      setHistoryFuture([]);
    }
  };

  const handleUndo = () => {
    if (historyPast.length === 0) return;
    const prev = historyPast[historyPast.length - 1];
    if (!prev) return;
    const current = captureInbetweenUndoSnapshot(
      resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes[prev.motionKind],
    );
    setHistoryPast((p) => p.slice(0, -1));
    setHistoryFuture((f) => [current, ...f].slice(0, INBETWEEN_MAX_HISTORY));
    applyUndoSnapshot(prev);
    setShareFeedback({ tone: "ok", text: "直前の評価・手直し操作を取り消しました。" });
  };

  const handleRedo = () => {
    if (historyFuture.length === 0) return;
    const next = historyFuture[0];
    if (!next) return;
    const current = captureInbetweenUndoSnapshot(
      resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes[next.motionKind],
    );
    setHistoryFuture((f) => f.slice(1));
    setHistoryPast((p) => pushInbetweenUndoHistory(p, current, INBETWEEN_MAX_HISTORY));
    applyUndoSnapshot(next);
    setShareFeedback({ tone: "ok", text: "取り消した評価・手直し操作をやり直しました。" });
  };

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onCaptureKeyUp = (event: Event) => {
      if ((event as KeyboardEvent).key === "Escape") {
        escapeHoldConsumedRef.current = false;
        if (!isSliderDragging()) {
          wasSliderDraggingRef.current = false;
          sliderNormalEndRef.current = true;
        }
      }
    };
    const onWindowBlur = () => {
      escapeHoldConsumedRef.current = false;
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
    };
    const onWindowPointerEnd = () => {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        escapeHoldConsumedRef.current = false;
        wasSliderDraggingRef.current = false;
        sliderNormalEndRef.current = true;
      }
    };
    window.addEventListener("keyup", onCaptureKeyUp, true);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("pointerup", onWindowPointerEnd, true);
    window.addEventListener("pointercancel", onWindowPointerEnd, true);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      window.removeEventListener("keyup", onCaptureKeyUp, true);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("pointerup", onWindowPointerEnd, true);
      window.removeEventListener("pointercancel", onWindowPointerEnd, true);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [open, isSliderDragging]);

  const sliderDraftActive = isSliderDragging();
  useEffect(() => {
    if (wasSliderDraggingRef.current && !sliderNormalEndRef.current && !sliderDraftActive) {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      escapeHoldConsumedRef.current = true;
    }
  }, [sliderDraftActive]);

  escapeActionRef.current = () => {
    if (escapeHoldConsumedRef.current) return;
    if (isSelectElementFocused()) return;
    if (importFileInFlightRef.current || copyInFlightRef.current) {
      escapeHoldConsumedRef.current = true;
      setBusyGuardNotice("処理中のため、完了するまで画面を閉じられません。");
      return;
    }
    if (isSliderDragging()) {
      escapeHoldConsumedRef.current = true;
      cancelSliderDrag(undefined, true);
      return;
    }
    if (wasSliderDraggingRef.current && !sliderNormalEndRef.current) {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      escapeHoldConsumedRef.current = true;
      return;
    }
    const activeEl =
      typeof document !== "undefined"
        ? (document.activeElement as {
            getAttribute?: (name: string) => string | null;
          } | null)
        : null;
    const timingFieldAttr =
      activeEl && dialogRef.current?.contains(activeEl as Node)
        ? activeEl.getAttribute?.("data-timing-field")
        : null;
    if (
      timingFieldAttr === "reviewMinutes" ||
      timingFieldAttr === "repairMinutes" ||
      timingFieldAttr === "handDrawnMinutes"
    ) {
      skipNextTimingBlurRef.current[timingFieldAttr] = true;
      setTimingError(null);
      setTimingDrafts((prev) => ({
        ...prev,
        [timingFieldAttr]: String(activeSceneTimingRef.current[timingFieldAttr]),
      }));
    }
    if (blurFocusedTextEntryInModal(dialogRef.current)) {
      escapeHoldConsumedRef.current = true;
      return;
    }
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    queueMicrotask(() => {
      isClosingRef.current = false;
    });
    inbetweenEvalActions.setPlaying(false);
    onCloseRef.current();
  };

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => escapeActionRef.current());
  }, [open]);

  useEffect(() => {
    if (!open || !storeState.playing) return;
    const intervalMs = Math.round(1000 / projectState.fps);
    const timer = window.setInterval(() => {
      inbetweenEvalActions.stepFrame(1, projectId);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [open, storeState.playing, projectState.fps, projectId]);

  if (!open) return null;

  const currentFrame = comparison.frame;
  const candidate = currentFrame.candidate;
  const isProtectedFrame = currentFrame.role === "key" || currentFrame.role === "hold";

  const wrapTrackedRange = <T extends ReturnType<typeof sliderDrafts.bindRange>>(
    binding: T,
  ): T => ({
    ...binding,
    onPointerDown: (event: React.PointerEvent<HTMLInputElement>) => {
      if (event.button === 0) {
        wasSliderDraggingRef.current = true;
        sliderNormalEndRef.current = false;
      }
      binding.onPointerDown(event);
    },
    onPointerUp: (event: React.PointerEvent<HTMLInputElement>) => {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      binding.onPointerUp(event);
    },
    onPointerCancel: (event: React.PointerEvent<HTMLInputElement>) => {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      binding.onPointerCancel(event);
    },
    onLostPointerCapture: (event: React.PointerEvent<HTMLInputElement>) => {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      binding.onLostPointerCapture(event);
    },
  });

  const splitDisplayPercent = Math.round(
    sliderDrafts.getValue("splitPercent", projectState.splitPercent),
  );
  const splitBinding = wrapTrackedRange(
    sliderDrafts.bindRange("splitPercent", projectState.splitPercent, undefined, (nextVal) => {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      if (Number.isFinite(nextVal)) {
        inbetweenEvalActions.setSplitPercent(nextVal, projectId);
      }
    }),
  );
  const contourCommittedPct = Math.round(
    (candidate?.manualAdjustment.contourCorrection ?? 0) * 100,
  );
  const contourDisplayPct = Math.round(
    sliderDrafts.getValue(`contour:${currentFrame.frameIndex}`, contourCommittedPct),
  );
  const contourBinding = wrapTrackedRange(
    sliderDrafts.bindRange(
      `contour:${currentFrame.frameIndex}`,
      contourCommittedPct,
      currentFrame.frameIndex,
      (nextPct, _origin, frameIdx) => {
        wasSliderDraggingRef.current = false;
        sliderNormalEndRef.current = true;
        if (frameIdx === undefined || !Number.isFinite(nextPct)) return;
        runWithHistory(() => {
          inbetweenEvalActions.editCandidateFrame(
            frameIdx,
            { contourCorrection: nextPct / 100 },
            projectId,
          );
        });
      },
    ),
  );

  const commitTimingField = (
    field: "reviewMinutes" | "repairMinutes" | "handDrawnMinutes",
    min: number,
    max: number,
    labelJa: string,
  ) => {
    if (skipNextTimingBlurRef.current[field]) {
      skipNextTimingBlurRef.current[field] = false;
      return;
    }
    const raw = timingDrafts[field];
    const committed = activeScene.timing[field];
    const parsed = parseStrictTimingInput(raw, min, max, labelJa);
    if (!parsed.ok) {
      setTimingError(parsed.error);
      setTimingDrafts((prev) => ({ ...prev, [field]: String(committed) }));
      return;
    }
    setTimingError(null);
    setTimingDrafts((prev) => ({ ...prev, [field]: String(parsed.value) }));
    if (parsed.value !== committed) {
      inbetweenEvalActions.updateTimingRecord({ [field]: parsed.value }, projectId);
    }
  };

  const handleTimingKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    field: "reviewMinutes" | "repairMinutes" | "handDrawnMinutes",
    min: number,
    max: number,
    labelJa: string,
  ) => {
    if (isImeComposingKeyEvent(e) || e.repeat) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      escapeHoldConsumedRef.current = true;
      skipNextTimingBlurRef.current[field] = true;
      setTimingError(null);
      setTimingDrafts((prev) => ({ ...prev, [field]: String(activeScene.timing[field]) }));
      e.currentTarget.blur();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      skipNextTimingBlurRef.current[field] = true;
      const raw = timingDrafts[field];
      const committed = activeScene.timing[field];
      const parsed = parseStrictTimingInput(raw, min, max, labelJa);
      if (!parsed.ok) {
        setTimingError(parsed.error);
        setTimingDrafts((prev) => ({ ...prev, [field]: String(committed) }));
      } else {
        setTimingError(null);
        setTimingDrafts((prev) => ({ ...prev, [field]: String(parsed.value) }));
        if (parsed.value !== committed) {
          inbetweenEvalActions.updateTimingRecord({ [field]: parsed.value }, projectId);
        }
      }
      e.currentTarget.blur();
    }
  };

  const handleCopyReport = async () => {
    if (actionLocksRef.current.copy || copyInFlightRef.current) return;
    actionLocksRef.current.copy = true;
    queueMicrotask(() => {
      actionLocksRef.current.copy = false;
    });
    const epoch = scopeEpochRef.current;
    clearCopyTimer();
    setCopiedReport(false);
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== "function") {
      setShareFeedback({
        tone: "error",
        text: "コピーに失敗しました。出力欄から直接選択してコピーしてください。",
      });
      return;
    }
    copyInFlightRef.current = true;
    try {
      await clipboard.writeText(formattedExportText);
      if (!mountedRef.current || !openRef.current || scopeEpochRef.current !== epoch) return;
      setCopiedReport(true);
      setShareFeedback({
        tone: "ok",
        text: `${
          exportFormat === "csv"
            ? "CSV（UTF-8 BOM）"
            : exportFormat === "json"
              ? "共有用 JSON"
              : "Markdown 検品文書"
        }をコピーしました。`,
      });
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (!mountedRef.current || !openRef.current || scopeEpochRef.current !== epoch) return;
        setCopiedReport(false);
      }, 1800);
    } catch {
      if (!mountedRef.current || !openRef.current || scopeEpochRef.current !== epoch) return;
      clearCopyTimer();
      setCopiedReport(false);
      setShareFeedback({
        tone: "error",
        text: "コピーに失敗しました。出力欄から直接選択してコピーしてください。",
      });
    } finally {
      if (scopeEpochRef.current === epoch) {
        copyInFlightRef.current = false;
        setBusyGuardNotice(null);
      }
    }
  };

  const handleDownloadExport = () => {
    runWithSyncLock("download", () => {
      const ext = exportFormat === "csv" ? "csv" : exportFormat === "json" ? "json" : "md";
      const mime =
        exportFormat === "csv"
          ? "text/csv;charset=utf-8"
          : exportFormat === "json"
            ? "application/json;charset=utf-8"
            : "text/markdown;charset=utf-8";
      let createdUrl: string | null = null;
      try {
        if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
          throw new Error("createObjectURL unavailable");
        }
        const blob = new Blob([formattedExportText], { type: mime });
        createdUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = createdUrl;
        link.download = `inbetween-eval-report.${ext}`;
        link.click();
        scheduleRevokeObjectUrl(createdUrl);
        createdUrl = null;
        setShareFeedback({
          tone: "ok",
          text: `${ext.toUpperCase()} ファイルを保存しました。`,
        });
      } catch {
        if (createdUrl) {
          scheduleRevokeObjectUrl(createdUrl);
        }
        setShareFeedback({
          tone: "error",
          text: "ファイルの保存に失敗しました。コピーをご利用ください。",
        });
      }
    });
  };

  const applyImportText = (rawText: string, updateTextareaOnSuccess = false): boolean => {
    if (!rawText.trim()) {
      setShareFeedback({
        tone: "error",
        text: "取り込む JSON を入力またはファイル選択してください。",
      });
      return false;
    }
    if (getUtf8ByteLength(rawText) > MAX_IMPORT_JSON_BYTES) {
      setShareFeedback({
        tone: "error",
        text: `JSON の容量が上限（${Math.round(MAX_IMPORT_JSON_BYTES / 1024)} KB）を超えています。下書きは保持しています。`,
      });
      return false;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      setShareFeedback({
        tone: "error",
        text: "JSON の形式が破損しているため読み込めませんでした。下書きは保持しています。",
      });
      return false;
    }
    if (hasDisallowedControlCharInJson(parsed)) {
      setShareFeedback({
        tone: "error",
        text: "JSON のキーまたは文字列値に制御文字が含まれているため取り込めません。下書きは保持しています。",
      });
      return false;
    }

    const currProject = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    const currentPolicy = importPolicyRef.current;
    const currentSavedReports = savedReportsRef.current;
    const res = planInbetweenReportImport(rawText, currProject, currentSavedReports, currentPolicy);
    if (!res.ok) {
      setShareFeedback({ tone: "error", text: res.error });
      return false;
    }

    const effectiveTimingChanges = res.timingUpdates.filter((tu) => {
      const prevTiming = currProject.scenes[tu.motionKind].timing;
      return (
        tu.timing.handDrawnMinutes !== prevTiming.handDrawnMinutes ||
        tu.timing.reviewMinutes !== prevTiming.reviewMinutes ||
        tu.timing.repairMinutes !== prevTiming.repairMinutes
      );
    });
    const effectiveChangeCount =
      res.stats.added +
      res.stats.overwritten +
      res.costumeUpdates.length +
      effectiveTimingChanges.length +
      res.frameActions.length;
    const validRenameFrameCount = res.pack.scenes.reduce((acc, sc) => acc + sc.frames.length, 0);
    if (
      (currentPolicy !== "rename" && effectiveChangeCount === 0) ||
      (currentPolicy === "rename" && validRenameFrameCount === 0)
    ) {
      setShareFeedback({
        tone: "error",
        text: "取り込み可能な評価データが 0 件だったため反映しませんでした。下書きは保持しています。",
      });
      return false;
    }

    const activeKind = currProject.activeMotionKind;
    const before = captureInbetweenUndoSnapshot(currProject.scenes[activeKind]);
    const beforeSig = inbetweenUndoSignature(before);

    for (const cu of res.costumeUpdates) {
      inbetweenEvalActions.switchSceneCostume(cu.costume, projectId, cu.motionKind);
    }
    for (const tu of effectiveTimingChanges) {
      inbetweenEvalActions.updateTimingRecord(tu.timing, projectId, tu.motionKind);
    }
    for (const action of res.frameActions) {
      if (action.edited) {
        inbetweenEvalActions.editCandidateFrame(
          action.frameIndex,
          {
            contourCorrection: action.contourCorrection,
            occlusionFixed: action.occlusionFixed,
            offsetX: action.offsetX,
            offsetY: action.offsetY,
            noteJa: action.noteJa,
          },
          projectId,
          { motionKind: action.motionKind },
        );
      } else {
        inbetweenEvalActions.resetCandidateEdit(action.frameIndex, projectId, action.motionKind);
      }
      inbetweenEvalActions.setFrameDecision(
        action.frameIndex,
        action.decision,
        projectId,
        action.motionKind,
      );
    }

    const after = captureInbetweenUndoSnapshot(
      resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes[activeKind],
    );
    if (inbetweenUndoSignature(after) !== beforeSig) {
      setHistoryPast((prev) => pushInbetweenUndoHistory(prev, before, INBETWEEN_MAX_HISTORY));
      setHistoryFuture([]);
    }

    savedReportsRef.current = res.savedReports;
    setSavedReports(res.savedReports);
    saveInbetweenReports(res.savedReports);
    if (updateTextareaOnSuccess) {
      setImportJsonText(rawText);
    }
    setShareFeedback({ tone: "ok", text: formatInbetweenImportSummary(res.stats) });
    return true;
  };

  const readJsonFileWithFallback = (file: File, epoch: number): Promise<string> => {
    if (typeof file.text === "function") {
      try {
        return Promise.resolve(file.text());
      } catch (err) {
        return Promise.reject(err);
      }
    }
    if (typeof FileReader === "undefined") {
      return Promise.reject(new Error("FileReader unavailable"));
    }
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const reader = new FileReader();
      activeFileReaderRef.current = reader;
      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        if (activeFileReaderRef.current === reader) {
          activeFileReaderRef.current = null;
        }
        cb();
      };
      reader.onload = () => {
        if (!mountedRef.current || !openRef.current || scopeEpochRef.current !== epoch) {
          finish(() => reject(new Error("stale")));
          return;
        }
        if (typeof reader.result !== "string") {
          finish(() => reject(new Error("non-string result")));
          return;
        }
        finish(() => resolve(reader.result as string));
      };
      reader.onerror = () => {
        finish(() => reject(new Error("read error")));
      };
      reader.onabort = () => {
        finish(() => reject(new Error("read aborted")));
      };
      try {
        reader.readAsText(file, "utf-8");
      } catch (err) {
        finish(() => reject(err));
      }
    });
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!file) return;
    if (actionLocksRef.current.importFile || importFileInFlightRef.current) return;
    actionLocksRef.current.importFile = true;
    queueMicrotask(() => {
      actionLocksRef.current.importFile = false;
    });

    const validation = isAllowedJsonFile(file);
    if (!validation.ok) {
      setShareFeedback({ tone: "error", text: validation.error });
      return;
    }

    const epoch = scopeEpochRef.current;
    importFileInFlightRef.current = true;
    try {
      const text = await readJsonFileWithFallback(file, epoch);
      if (!mountedRef.current || !openRef.current || scopeEpochRef.current !== epoch) return;
      if (typeof text !== "string") {
        setShareFeedback({
          tone: "error",
          text: "ファイルの読み込み結果が文字列ではないため中止しました。下書きは保持しています。",
        });
        return;
      }
      applyImportText(text, true);
    } catch {
      if (!mountedRef.current || !openRef.current || scopeEpochRef.current !== epoch) return;
      setShareFeedback({
        tone: "error",
        text: "ファイルの読み込みに失敗しました。下書きは保持しています。",
      });
    } finally {
      if (scopeEpochRef.current === epoch) {
        importFileInFlightRef.current = false;
        setBusyGuardNotice(null);
      }
    }
  };

  const handleDeleteSavedReport = (titleJa: string) => {
    runWithSyncLock("deleteReport", () => {
      const next = savedReportsRef.current.filter((r) => r.titleJa !== titleJa);
      savedReportsRef.current = next;
      setSavedReports(next);
      saveInbetweenReports(next);
      setShareFeedback({ tone: "ok", text: `比較案「${titleJa}」を削除しました。` });
    });
  };

  const anomalyCardKeys = new Map<string, number>();
  const savedReportKeys = new Map<string, number>();

  return (
    <div
      data-testid="inbetween-eval-studio-modal"
      role="dialog"
      aria-modal="true"
      aria-label="中割り補間・輪郭/隠れ不整合 評価スタジオ"
      onPointerDown={(e) => {
        backdropGuardRef.current.pointerDown({
          pointerId: e.pointerId,
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      onPointerUp={(e) => {
        backdropGuardRef.current.pointerUp({
          pointerId: e.pointerId,
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      onPointerCancel={(e) => {
        backdropGuardRef.current.pointerCancel(e.pointerId);
      }}
      onMouseDown={(e) => {
        backdropMouseDownRef.current = e.button === 0 && e.target === e.currentTarget;
        backdropGuardRef.current.mouseDown({
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      onMouseUp={(e) => {
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (startedOnBackdrop && e.button === 0 && e.target === e.currentTarget) {
          backdropGuardRef.current.mouseUp({
            button: e.button,
            isBackdropTarget: e.target === e.currentTarget,
          });
        } else {
          backdropGuardRef.current.mouseUp({
            button: e.button,
            isBackdropTarget: false,
          });
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-[1px]"
    >
      <div
        ref={dialogRef}
        className="flex max-h-[90vh] w-[95vw] max-w-[1180px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl"
      >
        {/* ヘッダー */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <div className="min-w-0">
              <h2 className="m-0 truncate text-[13px] font-semibold text-[var(--text-primary)]">
                前後原画参照の中割り補間・輪郭/隠れ不整合 評価スタジオ
              </h2>
              <p className="m-0 truncate text-[11px] text-[var(--text-secondary)]">
                {activeScene.license.sourceLabelJa} ・ 採用設定:{" "}
                {activeScene.costumeBinding.cutLabelJa}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              data-testid="inbetween-local-only-badge"
              className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-emerald-fg)]"
            >
              <ShieldCheck className="h-3 w-3 shrink-0" />
              <span>ローカル専用（外部送信 0 件）</span>
            </span>
            <button
              type="button"
              data-testid="inbetween-studio-close-btn"
              onClick={() => {
                if (importFileInFlightRef.current || copyInFlightRef.current) {
                  setBusyGuardNotice("処理中のため、完了するまで画面を閉じられません。");
                  return;
                }
                if (isClosingRef.current) return;
                isClosingRef.current = true;
                queueMicrotask(() => {
                  isClosingRef.current = false;
                });
                inbetweenEvalActions.setPlaying(false);
                onClose();
              }}
              className="flex h-7 w-7 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              aria-label="閉じる"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 3 種類の動き切替バー */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-3.5 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {INBETWEEN_MOTION_ORDER.map((kind) => {
              const m = fullReport.scenes.find((item) => item.motionKind === kind);
              const active = projectState.activeMotionKind === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  data-testid={`inbetween-studio-motion-${kind}`}
                  onClick={() => inbetweenEvalActions.selectMotionKind(kind, projectId)}
                  className={`flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span>{INBETWEEN_MOTION_LABELS[kind]}</span>
                  {m && (
                    <span
                      className={`rounded-[2px] border px-1 py-0 text-[10px] ${verdictBadgeClass(m.verdict)}`}
                    >
                      {m.verdictLabelJa}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-secondary)]">
            <span>
              固定原画:{" "}
              <strong className="text-[var(--text-primary)]">
                {invariants.keyDrawingCount}枚 ({invariants.keyDrawingMatchPercent}%)
              </strong>
            </span>
            <span>
              止め除外:{" "}
              <strong className="text-[var(--text-primary)]">
                {invariants.excludedHoldFrameCount}コマ
              </strong>
            </span>
            <span>
              衣装不整合:{" "}
              <strong
                className={
                  invariants.costumeMismatchCount === 0
                    ? "text-[var(--status-ok)]"
                    : "text-[var(--btn-danger-fg)]"
                }
              >
                {invariants.costumeMismatchCount}件
              </strong>
            </span>
          </div>
        </div>

        {busyGuardNotice && (
          <div
            data-testid="inbetween-busy-notice"
            role="alert"
            aria-live="assertive"
            className="flex items-center justify-between gap-2 border-b border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3.5 py-1.5 text-[11px] font-medium text-[var(--btn-danger-fg)]"
          >
            <span>{busyGuardNotice}</span>
          </div>
        )}

        {/* 通知バナー（原画/止め不変ガード・手直し完了通知） */}
        {storeState.lastNotice && (
          <div
            data-testid="inbetween-studio-notice"
            role={storeState.lastNotice.tone === "warning" ? "alert" : "status"}
            aria-live={storeState.lastNotice.tone === "warning" ? "assertive" : "polite"}
            className={`flex items-center justify-between gap-2 border-b px-3.5 py-1.5 text-[11px] ${
              storeState.lastNotice.tone === "warning"
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : storeState.lastNotice.tone === "success"
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
            }`}
          >
            <span className="min-w-0 truncate font-medium">{storeState.lastNotice.messageJa}</span>
            <button
              type="button"
              onClick={() => inbetweenEvalActions.clearNotice()}
              className="shrink-0 rounded-[2px] px-1.5 py-0.5 text-[10px] underline hover:bg-[var(--bg-hover)]"
            >
              閉じる
            </button>
          </div>
        )}

        {/* メイン 2 ペイン */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto p-3.5 lg:grid-cols-[minmax(0,1.35fr)_minmax(340px,1fr)]">
          {/* 左カラム: 同速比較ステージ + 再生操作 + 12 コマフィルムストリップ */}
          <div className="flex min-w-0 flex-col gap-2.5">
            {/* 比較モード＆再生速度ツールバー */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="inbetween-mode-side-by-side"
                  onClick={() => inbetweenEvalActions.setCompareMode("side_by_side", projectId)}
                  className={`flex items-center gap-1 rounded-[3px] border px-2 py-1 text-[11px] font-medium ${
                    projectState.compareMode === "side_by_side"
                      ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Columns2 className="h-3.5 w-3.5" />
                  <span>並置比較</span>
                </button>
                <button
                  type="button"
                  data-testid="inbetween-mode-split"
                  onClick={() => inbetweenEvalActions.setCompareMode("split", projectId)}
                  className={`flex items-center gap-1 rounded-[3px] border px-2 py-1 text-[11px] font-medium ${
                    projectState.compareMode === "split"
                      ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <SplitSquareHorizontal className="h-3.5 w-3.5" />
                  <span>スプリット</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[10px] text-[var(--text-secondary)]">再生速度:</span>
                {([24, 12] as const).map((fpsOption) => (
                  <button
                    key={fpsOption}
                    type="button"
                    data-testid={`inbetween-fps-${fpsOption}`}
                    onClick={() => inbetweenEvalActions.setFps(fpsOption, projectId)}
                    className={`rounded-[3px] border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums ${
                      projectState.fps === fpsOption
                        ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {fpsOption}fps
                  </button>
                ))}
                <label className="ml-1 flex cursor-pointer items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={projectState.showAnomalyOverlay}
                    onChange={(e) =>
                      inbetweenEvalActions.setShowAnomalyOverlay(e.target.checked, projectId)
                    }
                    className="accent-[var(--accent-focus)]"
                  />
                  <span>不整合枠</span>
                </label>
              </div>
            </div>

            {/* 比較ビューポート */}
            {projectState.compareMode === "side_by_side" ? (
              <div
                data-testid="inbetween-side-by-side-stage"
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              >
                <InbetweenFrameCanvasSvg
                  strokes={comparison.handDrawnStrokes}
                  showAnomalies={false}
                  labelJa="手描き版（基準）"
                  subLabelJa={`F${currentFrame.frameNumber} / ${projectState.fps}fps`}
                  testId="inbetween-stage-handdrawn"
                />
                <InbetweenFrameCanvasSvg
                  strokes={comparison.candidateStrokes}
                  anomalies={comparison.activeAnomalies}
                  showAnomalies={projectState.showAnomalyOverlay}
                  labelJa={
                    currentFrame.role === "key"
                      ? "固定原画（不変）"
                      : currentFrame.role === "hold"
                        ? "止め区間（補間除外）"
                        : `中割り候補（${decisionLabelJa(candidate?.decision ?? "pending")}）`
                  }
                  subLabelJa={`F${currentFrame.frameNumber} / ${projectState.fps}fps`}
                  testId="inbetween-stage-candidate"
                />
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <InbetweenSplitCompareStage
                  handDrawnStrokes={comparison.handDrawnStrokes}
                  candidateStrokes={comparison.candidateStrokes}
                  anomalies={comparison.activeAnomalies}
                  showAnomalies={projectState.showAnomalyOverlay}
                  splitPercent={splitDisplayPercent}
                  frameSummaryJa={`コマ ${currentFrame.frameNumber}（${currentFrame.displayLabelJa}）・${projectState.fps}fps`}
                />
                <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                  <span className="shrink-0">ワイプ位置</span>
                  <input
                    type="range"
                    data-testid="inbetween-split-slider"
                    min={10}
                    max={90}
                    step={5}
                    value={splitDisplayPercent}
                    {...splitBinding}
                    onChange={(e) => splitBinding.onChange(e)}
                    className="w-full accent-[var(--accent-focus)]"
                  />
                  <span className="w-9 shrink-0 text-right font-mono tabular-nums">
                    {splitDisplayPercent}%
                  </span>
                </label>
              </div>
            )}

            {/* 同期トランスポートバー */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="inbetween-step-prev-btn"
                  onClick={() => inbetweenEvalActions.stepFrame(-1, projectId)}
                  className="flex items-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>前コマ</span>
                </button>
                <button
                  type="button"
                  data-testid="inbetween-play-toggle-btn"
                  onClick={() => inbetweenEvalActions.togglePlaying()}
                  className="flex items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                >
                  {storeState.playing ? (
                    <Pause className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {storeState.playing ? "一時停止" : `同速再生 (${projectState.fps}fps)`}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="inbetween-step-next-btn"
                  onClick={() => inbetweenEvalActions.stepFrame(1, projectId)}
                  className="flex items-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <span>次コマ</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="inbetween-undo-btn"
                  aria-label="評価・手直し操作を元に戻す"
                  disabled={historyPast.length === 0}
                  onClick={handleUndo}
                  className="flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  <Undo2 className="h-3 w-3" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  data-testid="inbetween-redo-btn"
                  aria-label="評価・手直し操作をやり直す"
                  disabled={historyFuture.length === 0}
                  onClick={handleRedo}
                  className="flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  <Redo2 className="h-3 w-3" />
                  <span>やり直す</span>
                </button>
                <button
                  type="button"
                  data-testid="inbetween-jump-anomaly-btn"
                  onClick={() => inbetweenEvalActions.jumpToNextAnomalyFrame(projectId)}
                  className="flex items-center gap-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[11px] font-medium text-[var(--tone-amber-fg)] enabled:hover:brightness-95"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>次の不整合コマへ</span>
                </button>
              </div>
            </div>

            {/* 12 コマ フィルムストリップ（原画 / 止め除外 / 中割り候補を明確に色分け） */}
            <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>
                  コマ列（全 {activeScene.frames.length} コマ・現在: コマ {currentFrame.frameNumber}{" "}
                  {currentFrame.displayLabelJa}）
                </span>
                <span className="font-mono">
                  採用 {activeMetrics.adoptedFrameCount} / 不採用 {activeMetrics.rejectedFrameCount}{" "}
                  / 修正 {activeMetrics.editedFrameCount}
                </span>
              </div>
              <div
                data-testid="inbetween-filter-bar"
                className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5"
              >
                <div className="flex flex-wrap items-center gap-1">
                  {INBETWEEN_FRAME_FILTER_OPTIONS.map((opt) => {
                    const active = frameFilter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`inbetween-filter-${opt.id}`}
                        aria-pressed={active}
                        onClick={() => setFrameFilter(opt.id)}
                        className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                          active
                            ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                  <span data-testid="inbetween-filter-count" className="font-mono tabular-nums">
                    表示 {visibleFrames.length} / {activeScene.frames.length} コマ
                  </span>
                  {frameFilter !== "all" && (
                    <button
                      type="button"
                      data-testid="inbetween-filter-clear-btn"
                      onClick={() => setFrameFilter("all")}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      解除
                    </button>
                  )}
                </div>
              </div>
              {visibleFrames.length === 0 ? (
                <div
                  data-testid="inbetween-filter-empty"
                  className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]"
                >
                  現在の絞り込み条件に該当するコマはありません。
                </div>
              ) : (
                <div
                  data-testid="inbetween-frame-strip"
                  className="grid grid-cols-6 gap-1 sm:grid-cols-12"
                >
                  {visibleFrames.map((slot) => {
                    const isSelected = slot.frameIndex === projectState.currentFrameIndex;
                    const hasIssue = hasUnresolvedAnomaly(slot);
                    const roleTone =
                      slot.role === "key"
                        ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
                        : slot.role === "hold"
                          ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                          : slot.candidate?.decision === "adopted"
                            ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                            : slot.candidate?.decision === "rejected"
                              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)]";
                    return (
                      <button
                        key={slot.frameIndex}
                        type="button"
                        data-testid={`inbetween-frame-cell-${slot.frameIndex}`}
                        onClick={() =>
                          inbetweenEvalActions.setCurrentFrameIndex(slot.frameIndex, projectId)
                        }
                        className={`relative flex flex-col items-center justify-center rounded-[3px] border px-1 py-1 text-center transition-all ${roleTone} ${
                          isSelected
                            ? "ring-2 ring-[var(--accent-focus)]"
                            : "enabled:hover:brightness-105"
                        }`}
                      >
                        <span className="font-mono text-[10px] font-semibold tabular-nums">
                          F{slot.frameNumber}
                        </span>
                        <span className="text-[10px] leading-tight">
                          {slot.role === "key"
                            ? "原画"
                            : slot.role === "hold"
                              ? "止め"
                              : slot.candidate?.decision === "adopted"
                                ? "採用"
                                : slot.candidate?.decision === "rejected"
                                  ? "取消"
                                  : "候補"}
                        </span>
                        {hasIssue && (
                          <span
                            title="不整合あり"
                            className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-[var(--status-danger)]"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 右カラム: タブ切替（コマ別手直し・保護 / 衣装＆設定版整合 / 動き別集計＆採否レポート） */}
          <div className="flex min-w-0 flex-col gap-2.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: "frame", label: "コマ手直し・保護" },
                  { id: "costume", label: "衣装・設定版" },
                  { id: "report", label: "集計・採否判定" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`inbetween-studio-tab-${tab.id}`}
                  onClick={() => setRightTab(tab.id)}
                  className={`rounded-[3px] border px-1.5 py-1 text-[11px] font-semibold transition-colors sm:px-2 ${
                    rightTab === tab.id
                      ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {rightTab === "frame" && (
              <div data-testid="inbetween-studio-frame-tab" className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-2">
                  <div className="min-w-0">
                    <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                      コマ {currentFrame.frameNumber}: {currentFrame.displayLabelJa}
                    </div>
                    <div className="text-[10px] text-[var(--text-secondary)]">
                      {currentFrame.role === "key"
                        ? "決定済みの原画（固定保護・変更不可）"
                        : currentFrame.role === "hold"
                          ? "意図した止め区間（補間対象から自動除外・長さ不変）"
                          : "原画層から分離された中割り候補層（このコマだけ手直し・採否可）"}
                    </div>
                  </div>
                  {isProtectedFrame && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-purple-fg)]">
                      <Lock className="h-3 w-3" />
                      <span>不変保護</span>
                    </span>
                  )}
                </div>

                {isProtectedFrame ? (
                  <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] p-2.5 text-[11px] text-[var(--tone-purple-fg)]">
                    <p className="m-0 leading-relaxed">
                      {currentFrame.role === "key"
                        ? "このコマは決定済みの原画です。中割り候補の生成・手直し・採用・取り消しによって原画が 1 点も書き換わらないよう保護されています。"
                        : "このコマは意図した止め区間です。補間対象から自動除外されており、芝居の間（止めコマ数）は維持されます。"}
                    </p>
                    <button
                      type="button"
                      data-testid="inbetween-verify-guard-btn"
                      onClick={() =>
                        inbetweenEvalActions.editCandidateFrame(
                          currentFrame.frameIndex,
                          { contourCorrection: 1 },
                          projectId,
                        )
                      }
                      className="self-start rounded-[3px] border border-[var(--tone-purple-border)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      不変保護ガードの動作を確認
                    </button>
                  </div>
                ) : (
                  candidate && (
                    <>
                      {/* 検出された不整合一覧 */}
                      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                        <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--text-secondary)]">
                          <span>自動検出された輪郭・隠れ・衣装チェック</span>
                          <span className="font-mono text-[10px]">
                            未解消 {candidate.currentAnomalies.filter((a) => !a.resolved).length} 件
                          </span>
                        </div>
                        {candidate.currentAnomalies.length === 0 ? (
                          <div className="flex items-center gap-1.5 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1.5 text-[11px] text-[var(--tone-emerald-fg)]">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                            <span>このコマに輪郭崩れ・隠れ誤り・衣装取り違えはありません</span>
                          </div>
                        ) : (
                          candidate.currentAnomalies.map((anomaly) => (
                            <div
                              key={nextOccurrenceKey(
                                anomalyCardKeys,
                                `${anomaly.kind}_${anomaly.region.x}_${anomaly.region.y}_${anomaly.metricValue}`,
                              )}
                              className={`flex items-start gap-1.5 rounded-[3px] border px-2 py-1.5 text-[11px] ${
                                anomaly.severity === "error"
                                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                                  : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              }`}
                            >
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              <span className="leading-snug">{anomaly.messageJa}</span>
                            </div>
                          ))
                        )}
                      </div>

                      {/* コマ単位の個別手直し */}
                      <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
                        <div className="flex items-center justify-between">
                          <span className="flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                            <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                            <span>このコマだけ個別に手直し</span>
                          </span>
                          <button
                            type="button"
                            data-testid="inbetween-reset-frame-edit-btn"
                            disabled={!candidate.edited}
                            onClick={() =>
                              runWithHistory(() => {
                                inbetweenEvalActions.resetCandidateEdit(
                                  currentFrame.frameIndex,
                                  projectId,
                                );
                              })
                            }
                            className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>補間直後へ戻す</span>
                          </button>
                        </div>

                        <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                          <span className="flex justify-between">
                            <span>輪郭カーブ補正（頬・鼻筋の立体復元）</span>
                            <span className="font-mono tabular-nums">{contourDisplayPct}%</span>
                          </span>
                          <input
                            type="range"
                            data-testid="inbetween-contour-fix-slider"
                            min={0}
                            max={100}
                            step={10}
                            value={contourDisplayPct}
                            {...contourBinding}
                            onChange={(e) => contourBinding.onChange(e)}
                            className="w-full accent-[var(--accent-focus)]"
                          />
                        </label>

                        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] text-[var(--text-primary)]">
                          <span>手と顔の隠れ（オクルージョン）重なり順を手直し</span>
                          <input
                            type="checkbox"
                            data-testid="inbetween-occlusion-fix-toggle"
                            checked={candidate.manualAdjustment.occlusionFixed}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              runWithHistory(() => {
                                inbetweenEvalActions.editCandidateFrame(
                                  currentFrame.frameIndex,
                                  { occlusionFixed: checked },
                                  projectId,
                                );
                              });
                            }}
                            className="accent-[var(--accent-focus)]"
                          />
                        </label>

                        {/* 採否操作ボタン */}
                        <div className="grid grid-cols-3 gap-1.5 pt-1">
                          <button
                            type="button"
                            data-testid="inbetween-adopt-frame-btn"
                            onClick={() =>
                              runWithHistory(() => {
                                inbetweenEvalActions.setFrameDecision(
                                  currentFrame.frameIndex,
                                  "adopted",
                                  projectId,
                                );
                              })
                            }
                            className={`flex items-center justify-center gap-1 rounded-[3px] border px-2 py-1.5 text-[11px] font-semibold ${
                              candidate.decision === "adopted"
                                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg-strong)] text-[var(--tone-emerald-fg)]"
                                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>採用</span>
                          </button>
                          <button
                            type="button"
                            data-testid="inbetween-reject-frame-btn"
                            onClick={() =>
                              runWithHistory(() => {
                                inbetweenEvalActions.setFrameDecision(
                                  currentFrame.frameIndex,
                                  "rejected",
                                  projectId,
                                );
                              })
                            }
                            className={`flex items-center justify-center gap-1 rounded-[3px] border px-2 py-1.5 text-[11px] font-semibold ${
                              candidate.decision === "rejected"
                                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>取り消し</span>
                          </button>
                          <button
                            type="button"
                            data-testid="inbetween-pending-frame-btn"
                            onClick={() =>
                              runWithHistory(() => {
                                inbetweenEvalActions.setFrameDecision(
                                  currentFrame.frameIndex,
                                  "pending",
                                  projectId,
                                );
                              })
                            }
                            className="flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            <span>未判定へ</span>
                          </button>
                        </div>
                      </div>
                    </>
                  )
                )}
              </div>
            )}

            {rightTab === "costume" && (
              <div data-testid="inbetween-studio-costume-tab" className="flex flex-col gap-2.5">
                <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
                  <div className="mb-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                    カット採用衣装（回想衣装 vs 現在衣装）の固定参照
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(["flashback", "present"] as readonly InbetweenCostumeVariant[]).map(
                      (variant) => {
                        const preset = INBETWEEN_COSTUME_PRESETS[variant];
                        const isActive = activeScene.costumeBinding.adoptedCostume === variant;
                        return (
                          <button
                            key={variant}
                            type="button"
                            data-testid={`inbetween-costume-${variant}-btn`}
                            onClick={() =>
                              runWithHistory(() => {
                                inbetweenEvalActions.switchSceneCostume(variant, projectId);
                              })
                            }
                            className={`flex flex-col gap-1 rounded-[3px] border p-2 text-left transition-colors ${
                              isActive
                                ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            <span className="flex items-center gap-1.5 text-[11px] font-semibold">
                              <span
                                className="h-2.5 w-2.5 rounded-full border border-[var(--border-default)]"
                                style={{ backgroundColor: preset.accentColorHex }}
                              />
                              <span>{preset.shortLabelJa}</span>
                            </span>
                            <span className="text-[10px] leading-snug">{preset.labelJa}</span>
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>

                {/* 条件 4 検証サマリー */}
                <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[11px]">
                  <div className="font-semibold text-[var(--text-primary)]">
                    固定原画・採用設定版・衣装整合性の検証結果
                  </div>
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] py-1">
                    <span className="text-[var(--text-secondary)]">参照する設定記事</span>
                    <span className="font-medium text-[var(--text-primary)]">
                      {activeScene.costumeBinding.bibleEntryTitleJa}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] py-1">
                    <span className="text-[var(--text-secondary)]">採用設定版</span>
                    <span className="font-medium text-[var(--tone-emerald-fg)]">
                      {invariants.adoptedBibleVersionLabel}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] py-1">
                    <span className="text-[var(--text-secondary)]">回想／現在衣装の取り違え</span>
                    <span className="font-semibold text-[var(--status-ok)]">
                      {invariants.costumeMismatchCount} 件（混同なし）
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] py-1">
                    <span className="text-[var(--text-secondary)]">決定済み原画の維持</span>
                    <span className="font-semibold text-[var(--status-ok)]">
                      {invariants.keyDrawingCount} 枚・{invariants.keyDrawingMatchPercent}% 維持
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1">
                    <span className="text-[var(--text-secondary)]">止め区間（補間除外）の維持</span>
                    <span className="font-semibold text-[var(--status-ok)]">
                      {invariants.holdSpansIntact
                        ? `100% 維持（${invariants.excludedHoldFrameCount} コマ保護）`
                        : "不整合あり"}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {rightTab === "report" && (
              <div data-testid="inbetween-studio-report-tab" className="flex flex-col gap-2">
                {/* 現在の動きの時間入力（確認・修正・手描き時間） */}
                <div className="grid grid-cols-3 gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px]">
                  <label className="flex min-w-0 flex-col gap-0.5 text-[var(--text-secondary)]">
                    <span className="truncate">確認時間(分)</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      data-testid="inbetween-timing-review-input"
                      data-timing-field="reviewMinutes"
                      value={timingDrafts.reviewMinutes}
                      onKeyDown={(e) =>
                        handleTimingKeyDown(e, "reviewMinutes", 0, 1200, "確認時間")
                      }
                      onBlur={() => commitTimingField("reviewMinutes", 0, 1200, "確認時間")}
                      onChange={(e) => {
                        setTimingError(null);
                        setTimingDrafts((prev) => ({ ...prev, reviewMinutes: e.target.value }));
                      }}
                      className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="flex min-w-0 flex-col gap-0.5 text-[var(--text-secondary)]">
                    <span className="truncate">修正時間(分)</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      data-testid="inbetween-timing-repair-input"
                      data-timing-field="repairMinutes"
                      value={timingDrafts.repairMinutes}
                      onKeyDown={(e) =>
                        handleTimingKeyDown(e, "repairMinutes", 0, 1200, "修正時間")
                      }
                      onBlur={() => commitTimingField("repairMinutes", 0, 1200, "修正時間")}
                      onChange={(e) => {
                        setTimingError(null);
                        setTimingDrafts((prev) => ({ ...prev, repairMinutes: e.target.value }));
                      }}
                      className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="flex min-w-0 flex-col gap-0.5 text-[var(--text-secondary)]">
                    <span className="truncate">手描き時間(分)</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      data-testid="inbetween-timing-handdrawn-input"
                      data-timing-field="handDrawnMinutes"
                      value={timingDrafts.handDrawnMinutes}
                      onKeyDown={(e) =>
                        handleTimingKeyDown(e, "handDrawnMinutes", 1, 1200, "手描き時間")
                      }
                      onBlur={() => commitTimingField("handDrawnMinutes", 1, 1200, "手描き時間")}
                      onChange={(e) => {
                        setTimingError(null);
                        setTimingDrafts((prev) => ({
                          ...prev,
                          handDrawnMinutes: e.target.value,
                        }));
                      }}
                      className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                    />
                  </label>
                </div>
                {timingError && (
                  <p
                    role="alert"
                    aria-live="assertive"
                    data-testid="inbetween-timing-error"
                    className="m-0 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] font-medium text-[var(--btn-danger-fg)]"
                  >
                    {timingError}
                  </p>
                )}

                {/* 3 種の動き別集計カード */}
                <div className="flex flex-col gap-1.5">
                  {fullReport.scenes.map((m) => (
                    <div
                      key={m.motionKind}
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {m.titleJa}
                        </span>
                        <span
                          className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${verdictBadgeClass(m.verdict)}`}
                        >
                          {m.verdictLabelJa}
                        </span>
                      </div>
                      <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[var(--text-secondary)]">
                        <span>
                          輪郭崩れ: {m.initialContourBreakCount}件 (未解消{" "}
                          {m.unresolvedContourBreakCount})
                        </span>
                        <span>
                          隠れ誤り: {m.initialOcclusionErrorCount}件 (未解消{" "}
                          {m.unresolvedOcclusionErrorCount})
                        </span>
                        <span>
                          修正枚数: {m.editedFrameCount}枚 / 採用 {m.adoptedFrameCount}枚
                        </span>
                        <span>
                          総時間 {m.totalEvaluationMinutes}分 vs 手描き {m.handDrawnMinutes}分 (
                          {m.timeReductionPercent >= 0 ? "+" : ""}
                          {m.timeReductionPercent}%)
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* 採用できる条件・見送りの理由 + 3 形式エクスポート */}
                <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                      <FileText className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                      <span>採否根拠・衣装検証レポート</span>
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="inbetween-copy-report-btn"
                        onClick={handleCopyReport}
                        className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Copy className="h-3 w-3" />
                        <span>{copiedReport ? "コピー済み" : "レポートをコピー"}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="inbetween-download-report-btn"
                        onClick={handleDownloadExport}
                        className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Download className="h-3 w-3" />
                        <span>保存</span>
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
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
                        data-testid={`inbetween-export-format-${fmt.id}`}
                        aria-pressed={exportFormat === fmt.id}
                        onClick={() => setExportFormat(fmt.id)}
                        className={`flex-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                          exportFormat === fmt.id
                            ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {fmt.label}
                      </button>
                    ))}
                  </div>
                  <pre
                    data-testid="inbetween-report-markdown"
                    className="m-0 max-h-[120px] overflow-auto rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)] select-text"
                  >
                    {formattedExportText}
                  </pre>
                </div>

                {/* 共有データ読込・保存済み比較案ドロワー */}
                <details
                  open={shareOpen || undefined}
                  onToggle={(e) => setShareOpen((e.currentTarget as HTMLDetailsElement).open)}
                  data-testid="inbetween-share-drawer"
                  className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)]"
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                    <span>共有データ読込・比較案（{savedReports.length}件）</span>
                    <span className="text-[10px] font-normal text-[var(--text-muted)]">開閉</span>
                  </summary>
                  <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-2">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <label className="inline-flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                        <span>重複時</span>
                        <select
                          data-testid="inbetween-import-policy"
                          value={importPolicy}
                          onChange={(e) =>
                            setImportPolicy(e.target.value as InbetweenImportConflictPolicy)
                          }
                          className="h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                        >
                          <option value="skip">スキップ</option>
                          <option value="overwrite">上書き</option>
                          <option value="rename">別名追加</option>
                        </select>
                      </label>
                      <div className="flex items-center gap-1">
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".json,application/json"
                          onChange={(e) => void handleImportFile(e)}
                          className="hidden"
                        />
                        <button
                          type="button"
                          data-testid="inbetween-import-file-btn"
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <Upload className="h-2.5 w-2.5" />
                          <span>ファイル</span>
                        </button>
                        <button
                          type="button"
                          data-testid="inbetween-import-apply-btn"
                          onClick={() =>
                            runWithSyncLock("importApply", () => {
                              applyImportText(importJsonText, false);
                            })
                          }
                          className="inline-flex h-[22px] items-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-2 text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                        >
                          読込
                        </button>
                      </div>
                    </div>
                    <textarea
                      data-testid="inbetween-import-textarea"
                      aria-label="共有 JSON"
                      rows={3}
                      value={importJsonText}
                      onChange={(e) => setImportJsonText(e.target.value)}
                      placeholder="shitateya-inbetween-eval-report v1 の JSON…"
                      className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                    {savedReports.length > 0 && (
                      <div data-testid="inbetween-saved-reports-list" className="space-y-1 pt-0.5">
                        {savedReports.map((rep) => (
                          <div
                            key={nextOccurrenceKey(savedReportKeys, rep.titleJa)}
                            className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-[var(--text-primary)]">
                                {rep.titleJa}
                              </div>
                              <div className="truncate font-mono text-[10px] text-[var(--text-secondary)]">
                                採用 {rep.adoptedCount} / 不採用 {rep.rejectedCount} / 修正{" "}
                                {rep.editedCount} / 未解消 {rep.unresolvedCount}
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label={`${rep.titleJa} を削除`}
                              onClick={() => handleDeleteSavedReport(rep.titleJa)}
                              className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)]"
                            >
                              <Trash2 className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </details>

                {shareFeedback && (
                  <div
                    data-testid="inbetween-share-feedback"
                    role={shareFeedback.tone === "error" ? "alert" : "status"}
                    aria-live={shareFeedback.tone === "error" ? "assertive" : "polite"}
                    className={`rounded-[3px] border px-2 py-1 text-[10px] font-medium ${
                      shareFeedback.tone === "error"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    }`}
                  >
                    {shareFeedback.text}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
