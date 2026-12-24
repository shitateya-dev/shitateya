import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Redo2,
  ShieldAlert,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  buildHdrCsvReport,
  buildHdrJsonPack,
  buildHdrMarkdownReport,
  buildHdrSvgReport,
  evaluateHdrMaster,
  HDR_MASTERING_PEAKS,
  HDR_SCENE_PRESETS,
  HDR_TARGET_PEAKS,
  HDR_TARGET_SPEC_LIST,
  HDR_TARGET_SPECS,
  type HdrMasteringPeakNits,
  type HdrScenePresetId,
  type HdrTargetPeakNits,
  type HdrTargetSpecId,
  type HdrToneMappingSettings,
  importHdrJsonPack,
  MAX_HDR_PACK_BYTES,
  nitsToPq,
} from "./hdrToneMappingEngine";
import {
  defaultHdrToneMappingStore,
  type HdrToneMappingStore,
  MAX_HDR_HISTORY,
} from "./hdrToneMappingStore";

export interface HdrToneMappingStudioPanelProps {
  projectId?: string;
  targetLabel?: string;
  compact?: boolean;
  defaultOpen?: boolean;
  store?: HdrToneMappingStore;
  onEmbeddedAlert?: (message: string | null) => void;
}

const BTN_CLS =
  "inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100 disabled:text-[var(--text-secondary)]";

const BTN_ACTIVE_CLS =
  "inline-flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] disabled:opacity-100";

const BTN_DANGER_CLS =
  "inline-flex items-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:opacity-100";

const INPUT_CLS =
  "w-14 min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:opacity-100";

const SELECT_CLS =
  "w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none disabled:opacity-100";

function isValidBlobUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0 || !url.startsWith("blob:")) return false;
  if (/\s/.test(url)) return false;
  for (let i = 0; i < url.length; i += 1) {
    const code = url.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function safeRevokeUrl(url: string) {
  try {
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  } catch {
    // ignore revoke errors
  }
}

function guardButtonKey(e: ReactKeyboardEvent<HTMLButtonElement>) {
  if (isImeComposingStudioKey(e)) {
    e.preventDefault();
    return;
  }
  const isActivationKey = e.key === "Enter" || e.key === " " || e.key === "Spacebar";
  if (isActivationKey && (e.repeat || e.altKey || e.ctrlKey || e.metaKey)) {
    e.preventDefault();
  }
}

type TrimFieldKey =
  "kneeStartBias" | "trimLift" | "trimGamma" | "trimGain" | "trimSaturation" | "chromaPreserve";

interface TrimFieldSpec {
  readonly key: TrimFieldKey;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

const TRIM_FIELDS: readonly TrimFieldSpec[] = [
  { key: "kneeStartBias", label: "ニー補正", min: -0.2, max: 0.2, step: 0.01 },
  { key: "trimLift", label: "Lift", min: -0.2, max: 0.2, step: 0.01 },
  { key: "trimGamma", label: "Gamma", min: 0.5, max: 2.0, step: 0.05 },
  { key: "trimGain", label: "Gain", min: 0.5, max: 2.0, step: 0.05 },
  { key: "trimSaturation", label: "Saturation", min: 0.0, max: 2.0, step: 0.05 },
  { key: "chromaPreserve", label: "色保持", min: 0.0, max: 1.0, step: 0.05 },
];

function parseDraftRange(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return Math.round(num * 100) / 100;
}

function buildDrafts(s: HdrToneMappingSettings): Record<TrimFieldKey, string> {
  return {
    kneeStartBias: String(s.kneeStartBias),
    trimLift: String(s.trimLift),
    trimGamma: String(s.trimGamma),
    trimGain: String(s.trimGain),
    trimSaturation: String(s.trimSaturation),
    chromaPreserve: String(s.chromaPreserve),
  };
}

export function HdrToneMappingStudioPanel({
  projectId = "default",
  targetLabel = "HDR納品マスタ",
  compact = false,
  defaultOpen = false,
  store = defaultHdrToneMappingStore,
  onEmbeddedAlert,
}: HdrToneMappingStudioPanelProps) {
  const idBase = useId();
  const bodyId = `${idBase}-body`;
  const sceneSelectId = `${idBase}-scene`;
  const specSelectId = `${idBase}-spec`;
  const masterPeakSelectId = `${idBase}-master-peak`;
  const targetPeakSelectId = `${idBase}-target-peak`;
  const fileInputId = `${idBase}-import-file`;
  const pasteInputId = `${idBase}-import-paste`;
  const importModalTitleId = `${idBase}-import-modal-title`;
  const clearModalTitleId = `${idBase}-clear-modal-title`;

  const subscribe = useCallback((cb: () => void) => store.subscribe(cb), [store]);
  const getSnapshot = useCallback(() => store.getState(projectId), [store, projectId]);
  const storeState = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const settings = storeState.settings;

  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [pendingImport, setPendingImport] = useState<{
    settings: HdrToneMappingSettings;
    label?: string;
  } | null>(null);
  const [confirmClearMode, setConfirmClearMode] = useState<"project" | "toplevel" | null>(null);

  const [drafts, setDrafts] = useState<Record<TrimFieldKey, string>>(() => buildDrafts(settings));
  const [invalidFields, setInvalidFields] = useState<Partial<Record<TrimFieldKey, boolean>>>({});

  const prevSettingsRef = useRef<HdrToneMappingSettings>(settings);
  useEffect(() => {
    if (prevSettingsRef.current !== settings) {
      prevSettingsRef.current = settings;
      setDrafts(buildDrafts(settings));
      setInvalidFields({});
    }
  }, [settings]);

  const activeUrlsRef = useRef<Set<string>>(new Set());
  const readerRef = useRef<FileReader | null>(null);
  const importSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const activeProjectRef = useRef(projectId);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const consumedImportsRef = useRef(new WeakSet<object>());
  const clearSubmittedRef = useRef(false);

  const abortActiveReader = useCallback(() => {
    importSeqRef.current += 1;
    const active = readerRef.current;
    readerRef.current = null;
    if (active) {
      try {
        active.abort();
      } catch {
        // ignore abort error
      }
    }
  }, []);

  // Abort reader & reset transient error on project change
  useEffect(() => {
    if (activeProjectRef.current !== projectId) {
      activeProjectRef.current = projectId;
      abortActiveReader();
      setPendingImport(null);
      setConfirmClearMode(null);
      setLocalError(null);
      setStatusMessage(null);
      clearSubmittedRef.current = false;
    }
  }, [projectId, abortActiveReader]);

  useEffect(() => {
    if (!confirmClearMode) {
      clearSubmittedRef.current = false;
    }
  }, [confirmClearMode]);

  // Abort pending FileReader on protected / quarantined / collapsed transition
  const isProtected = storeState.corrupted || storeState.quarantined;
  useEffect(() => {
    if (isProtected || !isOpen) {
      abortActiveReader();
      setPendingImport(null);
    }
  }, [isProtected, isOpen, abortActiveReader]);

  // Cleanup active FileReader & tracked blob URLs on unmount
  useEffect(() => {
    mountedRef.current = true;
    const urls = activeUrlsRef.current;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      for (const u of urls) safeRevokeUrl(u);
      urls.clear();
    };
  }, [abortActiveReader]);

  // Shared LIFO Escape registration for both confirmation modals
  useEffect(() => {
    if (!pendingImport) return;
    return registerModalEscapeHandler(() => {
      setPendingImport(null);
      setStatusMessage("HDR 設定の読み込みをキャンセルしました。");
    });
  }, [pendingImport]);

  useEffect(() => {
    if (!confirmClearMode) return;
    return registerModalEscapeHandler(() => {
      setConfirmClearMode(null);
      setStatusMessage("隔離・破損解除をキャンセルしました。");
    });
  }, [confirmClearMode]);

  // Aggregate single alert message & optionally lift to parent single role="alert"
  const alertMessage = localError ?? storeState.errorMessage;
  const onEmbeddedAlertRef = useRef(onEmbeddedAlert);
  onEmbeddedAlertRef.current = onEmbeddedAlert;

  useEffect(() => {
    onEmbeddedAlertRef.current?.(alertMessage);
  }, [alertMessage]);

  useEffect(() => {
    return () => {
      onEmbeddedAlertRef.current?.(null);
    };
  }, []);

  const evaluation = useMemo(() => evaluateHdrMaster(settings), [settings]);

  const triggerDownload = useCallback((content: string, filename: string, mimeType: string) => {
    if (
      typeof document === "undefined" ||
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      setLocalError("この環境ではファイル書き出しを利用できません。");
      return;
    }
    let url: string | null = null;
    let verifiedBlobUrl = false;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([content], { type: mimeType });
      url = URL.createObjectURL(blob);
      if (!isValidBlobUrl(url)) {
        throw new Error("不正なダウンロードURLが生成されました。");
      }
      verifiedBlobUrl = true;
      activeUrlsRef.current.add(url);
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      setLocalError(null);
      setStatusMessage(`${filename} を書き出しました。`);
    } catch (err) {
      setLocalError(
        err instanceof Error && err.message
          ? `書き出しに失敗しました（${err.message}）。`
          : "書き出しに失敗しました。",
      );
    } finally {
      if (anchor?.parentNode) anchor.parentNode.removeChild(anchor);
      if (url && verifiedBlobUrl) {
        safeRevokeUrl(url);
        activeUrlsRef.current.delete(url);
      }
    }
  }, []);

  const handleExport = (format: "json" | "csv" | "markdown" | "svg") => {
    if (format === "json") {
      triggerDownload(
        buildHdrJsonPack(settings, evaluation, targetLabel),
        "hdr-delivery-pack.json",
        "application/json;charset=utf-8",
      );
    } else if (format === "csv") {
      triggerDownload(
        buildHdrCsvReport(evaluation, settings, targetLabel),
        "hdr-delivery-report.csv",
        "text/csv;charset=utf-8",
      );
    } else if (format === "markdown") {
      triggerDownload(
        buildHdrMarkdownReport(evaluation, settings, targetLabel),
        "hdr-delivery-spec.md",
        "text/markdown;charset=utf-8",
      );
    } else {
      triggerDownload(
        buildHdrSvgReport(evaluation, settings, targetLabel),
        "hdr-tone-mapping-report.svg",
        "image/svg+xml;charset=utf-8",
      );
    }
  };

  const handleJsonCandidate = useCallback(
    (rawText: string) => {
      if (isProtected || !isOpenRef.current) return;
      if (!rawText || rawText.trim().length === 0) {
        setLocalError("読み込み内容が空です。有効な HDR JSON パックを指定してください。");
        return;
      }
      const parsed = importHdrJsonPack(rawText);
      if (!parsed.ok || !parsed.settings) {
        setLocalError(parsed.error ?? "HDR JSON の検証に失敗しました。");
        return;
      }
      setLocalError(null);
      setPendingImport({ settings: parsed.settings, label: parsed.label });
    },
    [isProtected],
  );

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    // Abort previous reader BEFORE protected / 0 B / 1 MiB checks
    abortActiveReader();

    if (isProtected || !isOpenRef.current) return;

    if (file.size === 0) {
      setLocalError("選択されたファイルは空（0 B）です。");
      return;
    }
    if (file.size > MAX_HDR_PACK_BYTES) {
      setLocalError(
        `ファイルサイズが上限（${MAX_HDR_PACK_BYTES.toLocaleString("en-US")} B）を超過しています。`,
      );
      return;
    }
    if (typeof FileReader === "undefined") {
      setLocalError("この環境ではファイル読み込みを利用できません。");
      return;
    }

    const seq = importSeqRef.current;
    const expectedProject = activeProjectRef.current;
    const reader = new FileReader();
    readerRef.current = reader;
    reader.onload = () => {
      const latest = store.getState(expectedProject);
      if (
        !mountedRef.current ||
        seq !== importSeqRef.current ||
        activeProjectRef.current !== expectedProject ||
        !isOpenRef.current ||
        latest.corrupted ||
        latest.quarantined
      ) {
        return;
      }
      readerRef.current = null;
      if (typeof reader.result !== "string") {
        setLocalError("ファイルの読み込み結果が不正です。");
        return;
      }
      handleJsonCandidate(reader.result);
    };
    reader.onerror = () => {
      if (!mountedRef.current || seq !== importSeqRef.current) return;
      readerRef.current = null;
      setLocalError("ファイルの読み込みに失敗しました。");
    };
    try {
      reader.readAsText(file, "utf-8");
    } catch {
      readerRef.current = null;
      setLocalError("ファイルの読み込みを開始できませんでした。");
    }
  };

  const handleDraftChange = (spec: TrimFieldSpec, raw: string) => {
    setDrafts((prev) => ({ ...prev, [spec.key]: raw }));
    const parsed = parseDraftRange(raw, spec.min, spec.max);
    if (parsed === null) {
      setInvalidFields((prev) => ({ ...prev, [spec.key]: true }));
      setLocalError(`${spec.label} は ${spec.min}〜${spec.max} の数値で入力してください。`);
      return;
    }
    setInvalidFields((prev) => ({ ...prev, [spec.key]: false }));
    setLocalError(null);
    const res = store.updateSettings(projectId, { [spec.key]: parsed });
    if (!res.ok) setLocalError(res.message);
  };

  const confirmImport = () => {
    if (!pendingImport || consumedImportsRef.current.has(pendingImport)) return;
    consumedImportsRef.current.add(pendingImport);
    const res = store.replaceSettings(projectId, pendingImport.settings);
    setPendingImport(null);
    if (res.ok) {
      setLocalError(null);
      setStatusMessage("HDR 設定を読み込みました。");
      setPasteText("");
    } else {
      setLocalError(res.message);
    }
  };

  const confirmClearProtection = () => {
    if (!confirmClearMode || clearSubmittedRef.current) return;
    clearSubmittedRef.current = true;
    const res =
      confirmClearMode === "toplevel"
        ? store.clearTopLevelCorruption()
        : store.clearProjectQuarantine(projectId);
    setConfirmClearMode(null);
    if (res.ok) {
      setLocalError(null);
      setStatusMessage(res.message);
    } else {
      setLocalError(res.message);
    }
  };

  const verdictToneCls =
    evaluation.verdict === "pass"
      ? "border-[var(--status-ok)] text-[var(--status-ok)]"
      : evaluation.verdict === "warn"
        ? "border-[var(--status-warn)] text-[var(--status-warn)]"
        : "border-[var(--status-danger)] text-[var(--status-danger)]";

  // SVG 1: ITU-R BT.2390 EETF tone curve coordinates
  const curveW = 220;
  const curveH = 112;
  const cPadL = 24;
  const cPadT = 10;
  const cPlotW = 184;
  const cPlotH = 82;
  const toCurveX = (pq: number) => cPadL + pq * cPlotW;
  const toCurveY = (pq: number) => cPadT + cPlotH - pq * cPlotH;
  const curvePoints = evaluation.curveSamples
    .map((pt) => `${toCurveX(pt.inputPq).toFixed(1)},${toCurveY(pt.outputPq).toFixed(1)}`)
    .join(" ");
  const targetPq = nitsToPq(settings.targetPeakNits);
  const kneePq = nitsToPq(evaluation.kneeStartNits);
  const inPeakPq = nitsToPq(evaluation.inputMaxCllNits);
  const outPeakPq = nitsToPq(evaluation.outputMaxCllNits);

  // SVG 2: Nit luminance histogram coordinates
  const histW = 220;
  const histH = 92;
  const hPadL = 8;
  const hPadT = 8;
  const hPlotW = 204;
  const hPlotH = 62;
  const maxBinPct = Math.max(
    10,
    ...evaluation.histogramBins.flatMap((b) => [b.inputPct, b.outputPct]),
  );
  const hSlotW = hPlotW / Math.max(1, evaluation.histogramBins.length);

  const hasEmbeddedOwner = Boolean(onEmbeddedAlert);
  const showQuarantineBanner = isProtected;

  return (
    <section
      data-testid="hdr-tone-mapping-panel"
      aria-label="HDR10・HLG トーンマップ＆SDR トリム納品スタジオ"
      className="flex min-w-0 max-w-full flex-col gap-1.5 overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-subbar)] p-1.5 text-[var(--text-primary)]"
    >
      {/* Header toggle row (initial collapsed) */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
        <button
          type="button"
          data-testid="hdr-trim-toggle"
          aria-expanded={isOpen}
          aria-controls={bodyId}
          onClick={() => setIsOpen((prev) => !prev)}
          onKeyDown={guardButtonKey}
          className="inline-flex min-w-0 flex-1 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-left text-[10px] font-bold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
        >
          {isOpen ? (
            <ChevronDown className="h-3 w-3 shrink-0" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" />
          )}
          <span className="truncate">HDR10/HLG 納品</span>
        </button>

        <span
          data-testid="hdr-verdict-badge"
          className={`inline-flex shrink-0 items-center gap-0.5 rounded-[2px] border px-1.5 py-[1px] text-[10px] font-semibold ${verdictToneCls}`}
        >
          {evaluation.verdict === "pass" ? (
            <CheckCircle2 className="h-2.5 w-2.5 shrink-0" />
          ) : (
            <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
          )}
          <span>{evaluation.verdictLabel}</span>
        </span>
      </div>

      {/* Persistent Quarantine / Corruption Banner (ALWAYS visible even when collapsed) */}
      {showQuarantineBanner && (
        <div
          data-testid="hdr-quarantine-banner"
          role={hasEmbeddedOwner ? "status" : "alert"}
          className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--status-danger)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
        >
          <div className="flex items-start gap-1">
            <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0 text-[var(--status-danger)]" />
            <span className="min-w-0 break-words leading-snug">
              {alertMessage ?? "保存データを安全保護中です。"}
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            {storeState.quarantined && (
              <button
                type="button"
                data-testid="hdr-clear-quarantine-btn"
                onClick={() => setConfirmClearMode("project")}
                onKeyDown={guardButtonKey}
                className={BTN_DANGER_CLS}
              >
                <span>隔離を解除</span>
              </button>
            )}
            {storeState.corrupted && !storeState.quarantined && (
              <button
                type="button"
                data-testid="hdr-clear-corruption-btn"
                onClick={() => setConfirmClearMode("toplevel")}
                onKeyDown={guardButtonKey}
                className={BTN_DANGER_CLS}
              >
                <span>破損を初期化</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Standalone single role="alert" (only when NOT embedded and NOT already rendered by quarantine banner) */}
      {!hasEmbeddedOwner && alertMessage && !showQuarantineBanner && (
        <div
          role="alert"
          data-testid="hdr-panel-alert"
          className="rounded-[2px] border border-[var(--status-danger)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--text-primary)]"
        >
          {alertMessage}
        </div>
      )}

      {/* Normal status feedback */}
      {statusMessage && !alertMessage && (
        <div
          role="status"
          data-testid="hdr-panel-status"
          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
        >
          {statusMessage}
        </div>
      )}

      {/* Collapsible Studio Body */}
      {isOpen && (
        <div
          id={bodyId}
          data-testid="hdr-tone-mapping-body"
          className="flex min-w-0 flex-col gap-1.5"
        >
          {/* Source notice + Undo/Redo */}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
            <span className="text-[10px] text-[var(--text-secondary)]">
              物理見本（絶対輝度 nit）
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="hdr-undo-btn"
                aria-label="HDR設定を戻す"
                disabled={storeState.past.length === 0 || isProtected}
                onClick={() => {
                  const res = store.undo(projectId);
                  if (!res.ok) setLocalError(res.message);
                }}
                onKeyDown={guardButtonKey}
                className={BTN_CLS}
              >
                <Undo2 className="h-2.5 w-2.5 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="hdr-redo-btn"
                aria-label="HDR設定をやり直す"
                disabled={storeState.future.length === 0 || isProtected}
                onClick={() => {
                  const res = store.redo(projectId);
                  if (!res.ok) setLocalError(res.message);
                }}
                onKeyDown={guardButtonKey}
                className={BTN_CLS}
              >
                <Redo2 className="h-2.5 w-2.5 shrink-0" />
                <span>進む</span>
              </button>
              <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
                {storeState.past.length}/{MAX_HDR_HISTORY}
              </span>
            </div>
          </div>

          {/* Scene & Spec Controls */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <label htmlFor={sceneSelectId} className="flex min-w-0 flex-col gap-0.5 text-[10px]">
              <span className="text-[var(--text-secondary)]">物理 HDR シーン見本</span>
              <select
                id={sceneSelectId}
                data-testid="hdr-scene-select"
                value={settings.sceneId}
                disabled={isProtected}
                onChange={(e) => {
                  const res = store.applyScene(projectId, e.target.value as HdrScenePresetId);
                  if (!res.ok) setLocalError(res.message);
                  else setLocalError(null);
                }}
                className={SELECT_CLS}
              >
                {HDR_SCENE_PRESETS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.shortLabel}（{s.nominalPeakNits} nit）
                  </option>
                ))}
              </select>
            </label>

            <label htmlFor={specSelectId} className="flex min-w-0 flex-col gap-0.5 text-[10px]">
              <span className="text-[var(--text-secondary)]">配信ターゲット規格</span>
              <select
                id={specSelectId}
                data-testid="hdr-spec-select"
                value={settings.targetSpec}
                disabled={isProtected}
                onChange={(e) => {
                  const res = store.applyTargetSpec(projectId, e.target.value as HdrTargetSpecId);
                  if (!res.ok) setLocalError(res.message);
                  else setLocalError(null);
                }}
                className={SELECT_CLS}
              >
                {HDR_TARGET_SPEC_LIST.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.shortLabel}（FALL≤{sp.maxFallLimitNits}）
                  </option>
                ))}
              </select>
            </label>

            <div className="grid min-w-0 grid-cols-2 gap-1">
              <label
                htmlFor={masterPeakSelectId}
                className="flex min-w-0 flex-col gap-0.5 text-[10px]"
              >
                <span className="text-[var(--text-secondary)]">マスタ上限</span>
                <select
                  id={masterPeakSelectId}
                  data-testid="hdr-master-peak-select"
                  value={settings.masteringPeakNits}
                  disabled={isProtected}
                  onChange={(e) => {
                    const res = store.updateSettings(projectId, {
                      masteringPeakNits: Number(e.target.value) as HdrMasteringPeakNits,
                    });
                    if (!res.ok) setLocalError(res.message);
                  }}
                  className={SELECT_CLS}
                >
                  {HDR_MASTERING_PEAKS.map((pk) => (
                    <option key={pk} value={pk}>
                      {pk} nit
                    </option>
                  ))}
                </select>
              </label>

              <label
                htmlFor={targetPeakSelectId}
                className="flex min-w-0 flex-col gap-0.5 text-[10px]"
              >
                <span className="text-[var(--text-secondary)]">配信上限</span>
                <select
                  id={targetPeakSelectId}
                  data-testid="hdr-target-peak-select"
                  value={settings.targetPeakNits}
                  disabled={isProtected}
                  onChange={(e) => {
                    const res = store.updateSettings(projectId, {
                      targetPeakNits: Number(e.target.value) as HdrTargetPeakNits,
                    });
                    if (!res.ok) setLocalError(res.message);
                  }}
                  className={SELECT_CLS}
                >
                  {HDR_TARGET_PEAKS.map((pk) => (
                    <option key={pk} value={pk}>
                      {pk} nit
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="inline-flex items-center gap-1.5 pt-0.5 text-[10px] text-[var(--text-primary)]">
              <input
                type="checkbox"
                data-testid="hdr-tonemap-toggle"
                checked={settings.applyToneMapping}
                disabled={isProtected}
                onChange={(e) => {
                  const res = store.updateSettings(projectId, {
                    applyToneMapping: e.target.checked,
                  });
                  if (!res.ok) setLocalError(res.message);
                }}
              />
              <span>BT.2390 EETF ロールオフ有効</span>
            </label>
          </div>

          {/* Delivery Metrics */}
          <div
            data-testid="hdr-metrics-grid"
            className={`grid min-w-0 gap-1 ${compact ? "grid-cols-2" : "grid-cols-2"}`}
          >
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">MaxCLL</div>
              <div
                data-testid="hdr-metric-maxcll"
                className="font-timecode text-[10px] font-semibold text-[var(--text-primary)]"
              >
                {evaluation.outputMaxCllNits.toFixed(0)} nit
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">MaxFALL</div>
              <div
                data-testid="hdr-metric-maxfall"
                className="font-timecode text-[10px] font-semibold text-[var(--text-primary)]"
              >
                {evaluation.outputMaxFallNits.toFixed(0)} nit
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">99%ile</div>
              <div
                data-testid="hdr-metric-p99"
                className="font-timecode text-[10px] font-semibold text-[var(--text-primary)]"
              >
                {evaluation.outputP99Nits.toFixed(0)} nit
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">白飛び率</div>
              <div
                data-testid="hdr-metric-clip"
                className="font-timecode text-[10px] font-semibold text-[var(--text-primary)]"
              >
                {evaluation.outputClippedAreaPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">100nit超</div>
              <div
                data-testid="hdr-metric-above-sdr"
                className="font-timecode text-[10px] font-semibold text-[var(--text-primary)]"
              >
                {evaluation.outputAboveSdrPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">彩度保持</div>
              <div
                data-testid="hdr-metric-chroma"
                className="font-timecode text-[10px] font-semibold text-[var(--text-primary)]"
              >
                {evaluation.chromaRetentionPct.toFixed(1)}%
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
            <span>MDCV: {evaluation.mdcvLabel}</span>
            <span>圧縮: {evaluation.rolloffCompressionPct.toFixed(1)}%</span>
          </div>

          {/* SVG 1: ITU-R BT.2390 EETF Tone Curve */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
            <span className="text-[10px] font-semibold text-[var(--text-primary)]">
              BT.2390 EETF カーブ
            </span>
            <svg
              data-testid="hdr-eetf-curve-svg"
              viewBox={`0 0 ${curveW} ${curveH}`}
              className="h-auto w-full max-w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
              role="img"
              aria-label={`ITU-R BT.2390 EETF トーンカーブ（上限 ${settings.targetPeakNits} nit）`}
            >
              <line
                x1={cPadL}
                y1={cPadT + cPlotH}
                x2={cPadL + cPlotW}
                y2={cPadT}
                stroke="var(--border-default)"
                strokeWidth={1}
                strokeDasharray="3 3"
              />
              <line
                x1={cPadL}
                y1={toCurveY(targetPq)}
                x2={cPadL + cPlotW}
                y2={toCurveY(targetPq)}
                stroke="var(--status-warn)"
                strokeWidth={1.1}
                strokeDasharray="4 2"
              />
              <polyline
                points={curvePoints}
                fill="none"
                stroke="var(--accent-focus)"
                strokeWidth={2}
              />
              <circle
                cx={toCurveX(kneePq)}
                cy={toCurveY(kneePq)}
                r={3}
                fill="var(--tone-purple-icon)"
              />
              <circle
                cx={toCurveX(inPeakPq)}
                cy={toCurveY(inPeakPq)}
                r={2.8}
                fill="var(--status-danger)"
              />
              <circle
                cx={toCurveX(inPeakPq)}
                cy={toCurveY(outPeakPq)}
                r={3}
                fill="var(--status-ok)"
              />
              <text
                x={cPadL + cPlotW / 2}
                y={curveH - 4}
                textAnchor="middle"
                fontSize={10}
                fill="var(--text-secondary)"
              >
                PQ 入力→出力（{settings.targetPeakNits} nit）
              </text>
            </svg>
          </div>

          {/* SVG 2: Nit Luminance Histogram */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
            <span className="text-[10px] font-semibold text-[var(--text-primary)]">
              ニト輝度分布（入力 / 出力）
            </span>
            <svg
              data-testid="hdr-histogram-svg"
              viewBox={`0 0 ${histW} ${histH}`}
              className="h-auto w-full max-w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
              role="img"
              aria-label="ニト輝度ヒストグラムおよびゾーン分布図"
            >
              {evaluation.histogramBins.map((bin, idx) => {
                const bx = hPadL + idx * hSlotW + 2;
                const bw = Math.max(4, (hSlotW - 6) / 2);
                const inH = (bin.inputPct / maxBinPct) * (hPlotH - 6);
                const outH = (bin.outputPct / maxBinPct) * (hPlotH - 6);
                const zoneFill =
                  bin.zone === "over"
                    ? "var(--status-danger)"
                    : bin.zone === "sdr"
                      ? "var(--accent-focus)"
                      : "var(--status-ok)";
                return (
                  <g key={bin.id}>
                    <rect
                      x={bx}
                      y={hPadT + hPlotH - inH}
                      width={bw}
                      height={inH}
                      fill="var(--border-default)"
                    />
                    <rect
                      x={bx + bw + 1}
                      y={hPadT + hPlotH - outH}
                      width={bw}
                      height={outH}
                      fill={zoneFill}
                    />
                  </g>
                );
              })}
              <text
                x={histW / 2}
                y={histH - 4}
                textAnchor="middle"
                fontSize={10}
                fill="var(--text-secondary)"
              >
                SDR域 / HDR域 / 超過域
              </text>
            </svg>
          </div>

          {/* SDR Trim Pass Inputs */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <span className="text-[10px] font-semibold text-[var(--text-primary)]">
              SDR 互換トリム・ニー設定
            </span>
            <div className="grid min-w-0 grid-cols-1 gap-1">
              {TRIM_FIELDS.map((spec) => (
                <div
                  key={spec.key}
                  className="flex min-w-0 items-center justify-between gap-1 text-[10px]"
                >
                  <label
                    htmlFor={`${idBase}-${spec.key}`}
                    className="shrink-0 text-[var(--text-secondary)]"
                  >
                    {spec.label}
                  </label>
                  <div className="flex min-w-0 items-center gap-1">
                    <input
                      id={`${idBase}-${spec.key}`}
                      data-testid={`hdr-input-${spec.key}`}
                      type="text"
                      inputMode="decimal"
                      aria-label={`${spec.label}（${spec.min}〜${spec.max}）`}
                      aria-invalid={invalidFields[spec.key] ? "true" : "false"}
                      value={drafts[spec.key]}
                      disabled={isProtected}
                      onChange={(e) => handleDraftChange(spec, e.target.value)}
                      className={INPUT_CLS}
                    />
                    <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
                      {spec.min}..{spec.max}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 4-Format Export & Safe JSON Import */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="hdr-export-json-btn"
                onClick={() => handleExport("json")}
                onKeyDown={guardButtonKey}
                className={BTN_CLS}
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>JSON</span>
              </button>
              <button
                type="button"
                data-testid="hdr-export-csv-btn"
                onClick={() => handleExport("csv")}
                onKeyDown={guardButtonKey}
                className={BTN_CLS}
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                data-testid="hdr-export-md-btn"
                onClick={() => handleExport("markdown")}
                onKeyDown={guardButtonKey}
                className={BTN_CLS}
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>MD</span>
              </button>
              <button
                type="button"
                data-testid="hdr-export-svg-btn"
                onClick={() => handleExport("svg")}
                onKeyDown={guardButtonKey}
                className={BTN_CLS}
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>SVG</span>
              </button>
              <label htmlFor={fileInputId} className={`${BTN_CLS} cursor-pointer`}>
                <Upload className="h-2.5 w-2.5 shrink-0" />
                <span>読込</span>
                <input
                  id={fileInputId}
                  data-testid="hdr-import-file-input"
                  type="file"
                  accept=".json,application/json"
                  disabled={isProtected}
                  onChange={handleFileChange}
                  className="sr-only"
                />
              </label>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <input
                id={pasteInputId}
                type="text"
                value={pasteText}
                disabled={isProtected}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="HDR 設定 JSON を貼り付け"
                aria-label="HDR 設定 JSON 貼り付け欄"
                data-testid="hdr-import-paste-input"
                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:opacity-100"
              />
              <button
                type="button"
                data-testid="hdr-import-paste-btn"
                disabled={isProtected}
                onClick={() => handleJsonCandidate(pasteText)}
                onKeyDown={guardButtonKey}
                className={BTN_CLS}
              >
                <span>適用確認</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Overwrite Confirmation Modal */}
      {pendingImport && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={importModalTitleId}
          data-testid="hdr-import-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="flex w-full max-w-xs flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-[var(--text-primary)]">
            <h3 id={importModalTitleId} className="text-[12px] font-bold">
              HDR 設定の上書き確認
            </h3>
            <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
              読み込んだ設定（規格: {HDR_TARGET_SPECS[pendingImport.settings.targetSpec].label}
              ）で現在の HDR トーンマップ設定を上書きしますか？
            </p>
            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="hdr-import-cancel-btn"
                onClick={() => {
                  setPendingImport(null);
                  setStatusMessage("HDR 設定の読み込みをキャンセルしました。");
                }}
                onKeyDown={guardButtonKey}
                className={BTN_CLS}
              >
                <span>キャンセル</span>
              </button>
              <button
                type="button"
                data-testid="hdr-import-confirm-btn"
                onClick={confirmImport}
                onKeyDown={guardButtonKey}
                className={BTN_ACTIVE_CLS}
              >
                <span>上書き適用</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quarantine / Corruption Clear Confirmation Modal (ALWAYS visible even when collapsed) */}
      {confirmClearMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={clearModalTitleId}
          data-testid="hdr-clear-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="flex w-full max-w-xs flex-col gap-2 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--bg-panel)] p-3 text-[var(--text-primary)]">
            <h3 id={clearModalTitleId} className="text-[12px] font-bold">
              {confirmClearMode === "toplevel" ? "破損データの初期化確認" : "隔離状態の解除確認"}
            </h3>
            <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
              {confirmClearMode === "toplevel"
                ? "破損している保存領域を初期化し、正常な作品設定を維持したまま既定状態へ戻しますか？"
                : "この作品の隔離状態を解除し、既定の HDR トーンマップ設定へ復旧しますか？"}
            </p>
            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="hdr-clear-cancel-btn"
                onClick={() => {
                  setConfirmClearMode(null);
                  setStatusMessage("隔離・破損解除をキャンセルしました。");
                }}
                onKeyDown={guardButtonKey}
                className={BTN_CLS}
              >
                <span>キャンセル</span>
              </button>
              <button
                type="button"
                data-testid="hdr-clear-confirm-btn"
                onClick={confirmClearProtection}
                onKeyDown={guardButtonKey}
                className={BTN_DANGER_CLS}
              >
                <span>実行して復旧</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
