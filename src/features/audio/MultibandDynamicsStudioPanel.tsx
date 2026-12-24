/**
 * 4-Band Multiband Dynamics Compressor & M/S Stereo Imager Studio Panel (Issue #1339).
 *
 * Mounted collapsed by default inside `LoudnessMasteringPanel`.
 * Uses outer `<div data-testid="multiband-dynamics-panel">` (NOT `<details>`) so
 * corruption/quarantine `role="alert"` banners and clear-confirmation modals remain
 * visible and actionable even when collapsed.
 */

import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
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
} from "react";
import {
  hasActiveModalEscapeHandler,
  isImeComposingKeyEvent,
  registerModalEscapeHandler,
} from "../../app/useStudioShortcuts";
import {
  buildSvgPath,
  cloneMultibandConfig,
  dbToSvgY,
  evaluateMultibandDynamics,
  exportMultibandCsv,
  exportMultibandMarkdown,
  exportMultibandPackJson,
  exportMultibandResponseSvg,
  freqToSvgX,
  MBD_BAND_IDS,
  MBD_BAND_LABELS,
  MBD_MAX_PACK_BYTES,
  MBD_MIN_XOVER_GAP_HZ,
  MBD_PRESETS,
  MBD_PROGRAM_PROFILE_LABELS,
  MBD_PROGRAM_PROFILES,
  MBD_SIMULATION_NOTICE,
  MBD_SVG_HEIGHT,
  MBD_SVG_WIDTH,
  MBD_XOVER_HIGH_MAX_HZ,
  MBD_XOVER_HIGH_MIN_HZ,
  MBD_XOVER_LOW_MAX_HZ,
  MBD_XOVER_LOW_MIN_HZ,
  MBD_XOVER_MID_MAX_HZ,
  MBD_XOVER_MID_MIN_HZ,
  type MultibandBandId,
  type MultibandDynamicsConfig,
  type MultibandProgramProfileId,
  utf8ByteLength,
} from "./multibandDynamicsEngine";
import {
  multibandDynamicsActions,
  normalizeMultibandScopeKey,
  useMultibandDynamics,
} from "./multibandDynamicsStore";

export interface MultibandDynamicsStudioPanelProps {
  scopeKey?: string;
  projectId?: string;
  trackId?: string;
  disabled?: boolean;
  defaultOpen?: boolean;
  className?: string;
}

interface ConfirmActionToken {
  readonly kind: "reset" | "import" | "clear_quarantine" | "clear_corruption";
  readonly title: string;
  readonly message: string;
  readonly payload?: string;
  readonly isRecovery: boolean;
}

interface DraftState {
  xoverLowHz: string;
  xoverMidHz: string;
  xoverHighHz: string;
  dryWetPct: string;
  outputCeilingDb: string;
  thresholdDb: string;
  ratio: string;
  kneeDb: string;
  attackMs: string;
  releaseMs: string;
  makeupGainDb: string;
  stereoWidthPct: string;
}

interface LiveNotice {
  readonly tone: "error" | "info";
  readonly message: string;
}

function buildDraftFromConfig(cfg: MultibandDynamicsConfig, bandId: MultibandBandId): DraftState {
  const b = cfg.bands[bandId];
  return {
    xoverLowHz: String(cfg.xoverLowHz),
    xoverMidHz: String(cfg.xoverMidHz),
    xoverHighHz: String(cfg.xoverHighHz),
    dryWetPct: String(cfg.dryWetPct),
    outputCeilingDb: String(cfg.outputCeilingDb),
    thresholdDb: String(b.thresholdDb),
    ratio: String(b.ratio),
    kneeDb: String(b.kneeDb),
    attackMs: String(b.attackMs),
    releaseMs: String(b.releaseMs),
    makeupGainDb: String(b.makeupGainDb),
    stereoWidthPct: String(b.stereoWidthPct),
  };
}

function isValidBlobUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0 || /\s/.test(url)) return false;
  if (!url.startsWith("blob:")) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function formatDb(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return "—";
  if (value <= -119) return "−∞";
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;
}

const BAND_COLORS: Readonly<Record<MultibandBandId, string>> = {
  low: "var(--axis-x-fg)",
  low_mid: "var(--bezier-p2-fg)",
  high_mid: "var(--axis-y-fg)",
  high: "var(--tone-purple-icon)",
};

const BAND_DOT_BG: Readonly<Record<MultibandBandId, string>> = {
  low: "bg-[var(--axis-x-fg)]",
  low_mid: "bg-[var(--bezier-p2-fg)]",
  high_mid: "bg-[var(--axis-y-fg)]",
  high: "bg-[var(--tone-purple-icon)]",
};

const FREQ_TICKS = [20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000] as const;
const DB_TICKS = [-18, -12, -6, 0, 6, 12] as const;

export function MultibandDynamicsStudioPanel({
  scopeKey: scopeKeyProp,
  projectId,
  trackId,
  disabled = false,
  defaultOpen = false,
  className = "",
}: MultibandDynamicsStudioPanelProps) {
  const idPrefix = useId();
  const normalizedScope = useMemo(
    () => normalizeMultibandScopeKey({ scopeKey: scopeKeyProp, projectId, trackId }),
    [scopeKeyProp, projectId, trackId],
  );
  const snapshot = useMultibandDynamics(normalizedScope);
  const [open, setOpen] = useState(defaultOpen);
  const [selectedBand, setSelectedBand] = useState<MultibandBandId>("low");
  const [draft, setDraft] = useState<DraftState>(() =>
    buildDraftFromConfig(snapshot.config, "low"),
  );
  const [jsonText, setJsonText] = useState("");
  const [notice, setNotice] = useState<LiveNotice | null>(null);
  const [confirmToken, setConfirmToken] = useState<ConfirmActionToken | null>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(defaultOpen);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const selfAbortReaderRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const readerGenRef = useRef(0);
  const consumedTokensRef = useRef<WeakSet<ConfirmActionToken>>(new WeakSet());
  const downloadUrlsRef = useRef<Set<string>>(new Set());
  const downloadTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const lockedScope = disabled || snapshot.storageCorrupted || snapshot.quarantined;

  const abortActiveReader = useCallback(() => {
    // Always bump generation token so any late onload/onerror from an aborted reader is ignored,
    // even when no replacement FileReader is immediately started.
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    if (!reader) return;
    activeReaderRef.current = null;
    selfAbortReaderRef.current.add(reader);
    try {
      reader.abort();
    } catch {}
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      for (const timer of downloadTimersRef.current) {
        clearTimeout(timer);
      }
      downloadTimersRef.current.clear();
      for (const url of downloadUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
      downloadUrlsRef.current.clear();
    };
  }, [abortActiveReader]);

  // Sync draft, abort FileReader, and close confirm modal on scopeKey change
  const prevScopeRef = useRef(normalizedScope);
  useEffect(() => {
    if (prevScopeRef.current !== normalizedScope) {
      prevScopeRef.current = normalizedScope;
      abortActiveReader();
      setConfirmToken(null);
      setNotice(null);
      setDraft(buildDraftFromConfig(snapshot.config, selectedBand));
    }
  }, [normalizedScope, snapshot.config, selectedBand, abortActiveReader]);

  // Keep draft synced when config changes externally (Undo/Redo/Preset/Reset/Import)
  useEffect(() => {
    setDraft(buildDraftFromConfig(snapshot.config, selectedBand));
  }, [snapshot.config, selectedBand]);

  // Close confirm modal when disabled
  useEffect(() => {
    if (disabled) {
      abortActiveReader();
      setConfirmToken(null);
    }
  }, [disabled, abortActiveReader]);

  // Auto-close confirm modal & abort active reader when quarantine/corruption state changes
  const prevLockStateRef = useRef({
    quarantined: snapshot.quarantined,
    storageCorrupted: snapshot.storageCorrupted,
  });
  useEffect(() => {
    const prev = prevLockStateRef.current;
    if (
      prev.quarantined !== snapshot.quarantined ||
      prev.storageCorrupted !== snapshot.storageCorrupted
    ) {
      prevLockStateRef.current = {
        quarantined: snapshot.quarantined,
        storageCorrupted: snapshot.storageCorrupted,
      };
      abortActiveReader();
      setConfirmToken(null);
    }
  }, [snapshot.quarantined, snapshot.storageCorrupted, abortActiveReader]);

  // LIFO Escape registration strictly while confirm modal is open
  useEffect(() => {
    if (!confirmToken) return;
    return registerModalEscapeHandler(() => {
      setConfirmToken(null);
    });
  }, [confirmToken]);

  const evaluation = useMemo(() => evaluateMultibandDynamics(snapshot.config), [snapshot.config]);

  const activeAlertMessage = useMemo(() => {
    if (snapshot.storageCorrupted) {
      return (
        snapshot.lastError ??
        "保存データが破損しているため通常保存をブロックしています。明示的に解除してください。"
      );
    }
    if (snapshot.quarantined) {
      return (
        snapshot.quarantineReason ??
        "このスコープの設定が破損していたため隔離しています。解除するまで通常保存をブロックします。"
      );
    }
    return null;
  }, [
    snapshot.storageCorrupted,
    snapshot.quarantined,
    snapshot.lastError,
    snapshot.quarantineReason,
  ]);

  // Single live region state (mutually exclusive role="alert" vs role="status")
  const effectiveNotice: LiveNotice | null = useMemo(() => {
    if (activeAlertMessage) {
      return { tone: "error", message: activeAlertMessage };
    }
    if (notice) return notice;
    return null;
  }, [activeAlertMessage, notice]);

  const guardButtonKeyDown = (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    isLocked: boolean,
  ): boolean => {
    if (isImeComposingKeyEvent(e)) return false;
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return false;
    if (e.key !== "Enter" && e.key !== " ") return false;
    if (isLocked || e.currentTarget.disabled) {
      e.preventDefault();
      return false;
    }
    return true;
  };

  const guardInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.key === "Escape") {
      // Let active modal Escape stack handle Escape first while any modal is open.
      if (confirmToken || hasActiveModalEscapeHandler()) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
    }
  };

  const handleToggleOpen = () => {
    const next = !openRef.current;
    openRef.current = next;
    if (!next) {
      abortActiveReader();
      setConfirmToken((tok) => (tok && !tok.isRecovery ? null : tok));
    }
    setOpen(next);
  };

  const commitField = (
    mutate: (next: MultibandDynamicsConfig) => void,
    okMessage?: string,
  ): boolean => {
    if (lockedScope) return false;
    const next = cloneMultibandConfig(snapshot.config);
    mutate(next);
    const res = multibandDynamicsActions.commitConfig(normalizedScope, next, true);
    if (!res.ok) {
      setNotice({ tone: "error", message: res.error ?? "設定を更新できませんでした。" });
      return false;
    }
    if (okMessage) {
      setNotice({ tone: "info", message: okMessage });
    } else {
      setNotice((prev) => (prev?.tone === "error" ? null : prev));
    }
    return true;
  };

  const handleNumericBlur = (
    field: keyof DraftState,
    min: number,
    max: number,
    apply: (cfg: MultibandDynamicsConfig, num: number) => void,
  ) => {
    const raw = draft[field].trim();
    const parsed = Number(raw);
    if (!raw || !Number.isFinite(parsed) || parsed < min || parsed > max) {
      setDraft(buildDraftFromConfig(snapshot.config, selectedBand));
      setNotice((prev) => (prev?.tone === "error" ? null : prev));
      return;
    }
    const ok = commitField((cfg) => apply(cfg, parsed));
    if (!ok) {
      setDraft(buildDraftFromConfig(snapshot.config, selectedBand));
    }
  };

  const handleXoverBlur = (which: "low" | "mid" | "high") => {
    const raw =
      which === "low" ? draft.xoverLowHz : which === "mid" ? draft.xoverMidHz : draft.xoverHighHz;
    const parsed = Number(raw.trim());
    const min =
      which === "low"
        ? MBD_XOVER_LOW_MIN_HZ
        : which === "mid"
          ? MBD_XOVER_MID_MIN_HZ
          : MBD_XOVER_HIGH_MIN_HZ;
    const max =
      which === "low"
        ? MBD_XOVER_LOW_MAX_HZ
        : which === "mid"
          ? MBD_XOVER_MID_MAX_HZ
          : MBD_XOVER_HIGH_MAX_HZ;

    if (!raw.trim() || !Number.isFinite(parsed) || parsed < min || parsed > max) {
      setDraft(buildDraftFromConfig(snapshot.config, selectedBand));
      setNotice((prev) => (prev?.tone === "error" ? null : prev));
      return;
    }

    const next = cloneMultibandConfig(snapshot.config);
    if (which === "low") next.xoverLowHz = parsed;
    else if (which === "mid") next.xoverMidHz = parsed;
    else next.xoverHighHz = parsed;

    if (
      next.xoverMidHz - next.xoverLowHz < MBD_MIN_XOVER_GAP_HZ ||
      next.xoverHighHz - next.xoverMidHz < MBD_MIN_XOVER_GAP_HZ
    ) {
      setDraft(buildDraftFromConfig(snapshot.config, selectedBand));
      setNotice({
        tone: "error",
        message: `クロスオーバー周波数は最小間隔 ${MBD_MIN_XOVER_GAP_HZ} Hz 以上で指定してください。`,
      });
      return;
    }
    commitField((cfg) => {
      cfg.xoverLowHz = next.xoverLowHz;
      cfg.xoverMidHz = next.xoverMidHz;
      cfg.xoverHighHz = next.xoverHighHz;
    });
  };

  const triggerBlobDownload = (filename: string, content: string, mime: string): boolean => {
    if (typeof document === "undefined" || typeof Blob === "undefined") return false;
    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([content], { type: mime });
      url = URL.createObjectURL(blob);
      if (!isValidBlobUrl(url)) {
        return false;
      }
      downloadUrlsRef.current.add(url);
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      return true;
    } catch {
      if (url) {
        downloadUrlsRef.current.delete(url);
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
      return false;
    } finally {
      try {
        anchor?.remove();
      } catch {}
      if (url && downloadUrlsRef.current.has(url)) {
        const createdUrl = url;
        const timer = setTimeout(() => {
          downloadTimersRef.current.delete(timer);
          if (downloadUrlsRef.current.delete(createdUrl)) {
            try {
              URL.revokeObjectURL(createdUrl);
            } catch {}
          }
        }, 1_000);
        downloadTimersRef.current.add(timer);
      }
    }
  };

  const handleExportJson = () => {
    const res = exportMultibandPackJson(snapshot.config, normalizedScope);
    if (!res.ok || !res.json) {
      setNotice({ tone: "error", message: res.error ?? "JSON 書き出しに失敗しました。" });
      return;
    }
    setJsonText(res.json);
    const saved = triggerBlobDownload(
      "multiband-dynamics-pack.json",
      res.json,
      "application/json;charset=utf-8",
    );
    if (saved) {
      setNotice({ tone: "info", message: "設定パック JSON を書き出しました。" });
    } else {
      setNotice({ tone: "error", message: "JSON ファイルのダウンロードに失敗しました。" });
    }
  };

  const handleExportCsv = () => {
    const csv = exportMultibandCsv(snapshot.config, evaluation, normalizedScope);
    const saved = triggerBlobDownload(
      "multiband-dynamics-report.csv",
      csv,
      "text/csv;charset=utf-8",
    );
    if (saved) {
      setNotice({ tone: "info", message: "指標一覧 CSV を書き出しました。" });
    } else {
      setNotice({ tone: "error", message: "CSV ファイルのダウンロードに失敗しました。" });
    }
  };

  const handleExportMarkdown = () => {
    const res = exportMultibandMarkdown(snapshot.config, evaluation, normalizedScope);
    if (!res.ok || !res.markdown) {
      setNotice({ tone: "error", message: res.error ?? "Markdown 書き出しを遮断しました。" });
      return;
    }
    const saved = triggerBlobDownload(
      "multiband-dynamics-report.md",
      res.markdown,
      "text/markdown;charset=utf-8",
    );
    if (saved) {
      setNotice({ tone: "info", message: "仕様レポート Markdown を書き出しました。" });
    } else {
      setNotice({ tone: "error", message: "Markdown ファイルのダウンロードに失敗しました。" });
    }
  };

  const handleExportSvg = () => {
    const isLight =
      typeof document !== "undefined" &&
      document.documentElement?.getAttribute("data-theme") === "light";
    const svg = exportMultibandResponseSvg(snapshot.config, evaluation, isLight ? "light" : "dark");
    const saved = triggerBlobDownload(
      "multiband-dynamics-response.svg",
      svg,
      "image/svg+xml;charset=utf-8",
    );
    if (saved) {
      setNotice({ tone: "info", message: "4帯域応答図 SVG を書き出しました。" });
    } else {
      setNotice({ tone: "error", message: "SVG ファイルのダウンロードに失敗しました。" });
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    // Always abort any active FileReader BEFORE 0B / size / BOM checks!
    abortActiveReader();
    if (!file || lockedScope) return;
    if (file.size === 0) {
      setNotice({ tone: "error", message: "空のファイル（0 バイト）は読み込めません。" });
      return;
    }
    if (file.size > MBD_MAX_PACK_BYTES) {
      setNotice({
        tone: "error",
        message: "ファイルサイズが上限（1 MiB）を超えています。",
      });
      return;
    }
    const gen = ++readerGenRef.current;
    const reader = new FileReader();
    activeReaderRef.current = reader;
    reader.onload = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (
        selfAbortReaderRef.current.has(reader) ||
        !mountedRef.current ||
        readerGenRef.current !== gen
      ) {
        return;
      }
      if (typeof reader.result !== "string") {
        setNotice({ tone: "error", message: "ファイル内容を文字列として取得できませんでした。" });
        return;
      }
      if (reader.result.length === 0 || reader.result === "\uFEFF") {
        setNotice({ tone: "error", message: "空または BOM のみのファイルは読み込めません。" });
        return;
      }
      if (utf8ByteLength(reader.result) > MBD_MAX_PACK_BYTES) {
        setNotice({
          tone: "error",
          message: "復号後のファイルサイズが上限（1 MiB UTF-8）を超えています。",
        });
        return;
      }
      setJsonText(reader.result);
      setConfirmToken({
        kind: "import",
        title: "設定パックを読み込みますか？",
        message: "現在の帯域設定を上書きします（元に戻す履歴へ記録されます）。",
        payload: reader.result,
        isRecovery: false,
      });
    };
    reader.onerror = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (
        selfAbortReaderRef.current.has(reader) ||
        !mountedRef.current ||
        readerGenRef.current !== gen
      ) {
        return;
      }
      setNotice({ tone: "error", message: "選択したファイルを読み込めませんでした。" });
    };
    reader.onabort = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (selfAbortReaderRef.current.has(reader)) return;
      if (!mountedRef.current || readerGenRef.current !== gen) return;
      setNotice({ tone: "error", message: "ファイルの読み込みが中断されました。" });
    };
    reader.readAsText(file);
  };

  const handleConfirmAccept = (e: { currentTarget?: { disabled?: boolean } }) => {
    if (!confirmToken || e.currentTarget?.disabled) return;
    if (confirmToken.isRecovery ? disabled : lockedScope) return;
    if (consumedTokensRef.current.has(confirmToken)) return;
    consumedTokensRef.current.add(confirmToken);

    const token = confirmToken;
    setConfirmToken(null);

    if (token.kind === "clear_corruption") {
      const res = multibandDynamicsActions.clearTopLevelCorruption();
      setNotice(
        res.ok
          ? { tone: "info", message: "破損していた保存領域を初期化して復旧しました。" }
          : { tone: "error", message: res.error ?? "破損解除に失敗しました。" },
      );
      return;
    }
    if (token.kind === "clear_quarantine") {
      const res = multibandDynamicsActions.clearScopeQuarantine(normalizedScope);
      setNotice(
        res.ok
          ? { tone: "info", message: "このスコープの隔離を解除し既定値へ復旧しました。" }
          : { tone: "error", message: res.error ?? "隔離解除に失敗しました。" },
      );
      return;
    }
    if (token.kind === "reset") {
      const res = multibandDynamicsActions.resetScope(normalizedScope);
      setNotice(
        res.ok
          ? { tone: "info", message: "マルチバンド設定を既定値へ戻しました。" }
          : { tone: "error", message: res.error ?? "リセットに失敗しました。" },
      );
      return;
    }
    if (token.kind === "import") {
      const res = multibandDynamicsActions.importPackJson(normalizedScope, token.payload ?? "");
      setNotice(
        res.ok
          ? { tone: "info", message: "設定パック JSON を読み込みました。" }
          : { tone: "error", message: res.error ?? "読み込みに失敗しました。" },
      );
    }
  };

  const activeBand = snapshot.config.bands[selectedBand];
  const activeBandEval = evaluation.bands[selectedBand];

  const totalResponsePath = buildSvgPath(
    evaluation.responseCurve.map((pt) => ({
      x: freqToSvgX(pt.freqHz),
      y: dbToSvgY(pt.totalGainDb),
    })),
  );

  return (
    <div
      data-testid="multiband-dynamics-panel"
      className={`border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Header Toggle Button (Outer div guarantees alert/modal visibility even while collapsed) */}
      <button
        type="button"
        data-testid="multiband-dynamics-toggle"
        aria-expanded={open}
        onClick={handleToggleOpen}
        onKeyDown={(e) => {
          guardButtonKeyDown(e, false);
        }}
        className="flex w-full flex-wrap items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-2 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 break-words">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span>マルチバンド・ダイナミクス＆ステレオ幅スタジオ</span>
          <span className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-[1px] text-[10px] font-medium text-[var(--tone-blue-fg)]">
            4帯域 LR4 · M/S
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5 text-[10px] font-normal text-[var(--text-muted)]">
          <span className="font-timecode">最大GR {evaluation.maxBandGrDb.toFixed(1)} dB</span>
          <span className="font-timecode">
            低域モノ {evaluation.lowMonoTightnessPct.toFixed(0)}%
          </span>
        </span>
      </button>

      {/* Always-visible single live notice (role="alert" for error/corruption/quarantine, role="status" for info) */}
      {effectiveNotice && (
        <div
          data-testid="mbd-notice"
          role={effectiveNotice.tone === "error" ? "alert" : "status"}
          className={`flex flex-wrap items-center justify-between gap-2 border-t px-2.5 py-1.5 text-[11px] ${
            effectiveNotice.tone === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5 break-words">
            {effectiveNotice.tone === "error" && <AlertTriangle className="h-3.5 w-3.5 shrink-0" />}
            <span className="break-words">{effectiveNotice.message}</span>
          </span>
          {snapshot.storageCorrupted && (
            <button
              type="button"
              data-testid="mbd-clear-corruption-btn"
              disabled={disabled}
              onClick={(e) => {
                if (disabled || e.currentTarget.disabled) return;
                setConfirmToken({
                  kind: "clear_corruption",
                  title: "破損した保存領域を解除しますか？",
                  message: "破損データを破棄して保存領域を初期化します。この操作は元に戻せません。",
                  isRecovery: true,
                });
              }}
              onKeyDown={(e) => {
                guardButtonKeyDown(e, disabled);
              }}
              className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
            >
              破損解除
            </button>
          )}
          {!snapshot.storageCorrupted && snapshot.quarantined && (
            <button
              type="button"
              data-testid="mbd-clear-quarantine-btn"
              disabled={disabled}
              onClick={(e) => {
                if (disabled || e.currentTarget.disabled) return;
                setConfirmToken({
                  kind: "clear_quarantine",
                  title: "このスコープの隔離を解除しますか？",
                  message: "隔離データを破棄して既定設定へ戻します。",
                  isRecovery: true,
                });
              }}
              onKeyDown={(e) => {
                guardButtonKeyDown(e, disabled);
              }}
              className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
            >
              隔離解除
            </button>
          )}
        </div>
      )}

      {/* Expanded Studio Body */}
      {open && (
        <div className="space-y-3 border-t border-[var(--border-subtle)] px-2.5 pb-3 pt-2.5">
          {/* Simulation Notice & Top Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)] break-words">
              {MBD_SIMULATION_NOTICE}
            </span>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="mbd-undo-btn"
                disabled={lockedScope || snapshot.undoCount === 0}
                onClick={(e) => {
                  if (lockedScope || snapshot.undoCount === 0 || e.currentTarget.disabled) return;
                  const res = multibandDynamicsActions.undo(normalizedScope);
                  if (!res.ok) setNotice({ tone: "error", message: res.error ?? "戻せません。" });
                  else setNotice({ tone: "info", message: "1 つ前の設定へ戻しました。" });
                }}
                onKeyDown={(e) => {
                  guardButtonKeyDown(e, lockedScope || snapshot.undoCount === 0);
                }}
                className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:text-[var(--text-muted)] disabled:opacity-100"
              >
                <Undo2 className="h-3 w-3" />
                <span>戻す ({snapshot.undoCount})</span>
              </button>
              <button
                type="button"
                data-testid="mbd-redo-btn"
                disabled={lockedScope || snapshot.redoCount === 0}
                onClick={(e) => {
                  if (lockedScope || snapshot.redoCount === 0 || e.currentTarget.disabled) return;
                  const res = multibandDynamicsActions.redo(normalizedScope);
                  if (!res.ok)
                    setNotice({ tone: "error", message: res.error ?? "やり直せません。" });
                  else setNotice({ tone: "info", message: "設定をやり直しました。" });
                }}
                onKeyDown={(e) => {
                  guardButtonKeyDown(e, lockedScope || snapshot.redoCount === 0);
                }}
                className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:text-[var(--text-muted)] disabled:opacity-100"
              >
                <Redo2 className="h-3 w-3" />
                <span>やり直し ({snapshot.redoCount})</span>
              </button>
              <button
                type="button"
                data-testid="mbd-reset-btn"
                disabled={lockedScope}
                onClick={(e) => {
                  if (lockedScope || e.currentTarget.disabled) return;
                  setConfirmToken({
                    kind: "reset",
                    title: "設定を既定値へ戻しますか？",
                    message: "全 4 帯域とクロスオーバー周波数を既定バランスへ戻します。",
                    isRecovery: false,
                  });
                }}
                onKeyDown={(e) => {
                  guardButtonKeyDown(e, lockedScope);
                }}
                className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:text-[var(--text-muted)] disabled:opacity-100"
              >
                <RotateCcw className="h-3 w-3" />
                <span>リセット</span>
              </button>
            </div>
          </div>

          {/* 6 Mastering Presets */}
          <div className="space-y-1">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              仕上げ見本（6種）
            </div>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
              {MBD_PRESETS.map((preset) => {
                const active = snapshot.config.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`mbd-preset-${preset.id}`}
                    aria-pressed={active}
                    disabled={lockedScope}
                    onClick={(e) => {
                      if (lockedScope || e.currentTarget.disabled) return;
                      const res = multibandDynamicsActions.applyPreset(normalizedScope, preset.id);
                      setNotice(
                        res.ok
                          ? { tone: "info", message: `見本「${preset.label}」を適用しました。` }
                          : { tone: "error", message: res.error ?? "見本を適用できませんでした。" },
                      );
                    }}
                    onKeyDown={(e) => {
                      guardButtonKeyDown(e, lockedScope);
                    }}
                    className={`rounded-[2px] border px-2 py-1.5 text-left text-[10px] break-words disabled:cursor-not-allowed disabled:opacity-100 ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] font-semibold text-[var(--accent-on-solid)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="font-semibold break-words">{preset.label}</div>
                    <div
                      className={`text-[10px] break-words ${
                        active ? "text-[var(--accent-on-solid)]" : "text-[var(--text-muted)]"
                      }`}
                    >
                      {preset.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3 Visualizations Row */}
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-12">
            {/* Response Curve SVG */}
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2 lg:col-span-6">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10px]">
                <span className="font-semibold text-[var(--text-secondary)]">
                  4帯域 LR4 クロスオーバー＆総合ゲイン応答
                </span>
                <span className="font-timecode text-[var(--text-muted)]">20 Hz – 20 kHz</span>
              </div>
              <svg
                data-testid="mbd-response-svg"
                viewBox={`0 0 ${MBD_SVG_WIDTH} ${MBD_SVG_HEIGHT}`}
                className="h-auto w-full rounded-[2px]"
                role="img"
                aria-label="4帯域 LR4 クロスオーバー総合ゲイン応答図"
              >
                <rect
                  x="0"
                  y="0"
                  width={MBD_SVG_WIDTH}
                  height={MBD_SVG_HEIGHT}
                  fill="var(--meter-well-bg)"
                />
                {DB_TICKS.map((db) => (
                  <g key={db}>
                    <line
                      x1="44"
                      y1={dbToSvgY(db)}
                      x2={MBD_SVG_WIDTH - 16}
                      y2={dbToSvgY(db)}
                      stroke={db === 0 ? "var(--text-muted)" : "var(--border-subtle)"}
                      strokeWidth={db === 0 ? 1.2 : 1}
                    />
                    <text
                      x="38"
                      y={dbToSvgY(db) + 3}
                      textAnchor="end"
                      fill="var(--canvas-hud-muted)"
                      fontSize="10"
                    >
                      {db > 0 ? `+${db}` : db}
                    </text>
                  </g>
                ))}
                {FREQ_TICKS.map((f) => (
                  <g key={f}>
                    <line
                      x1={freqToSvgX(f)}
                      y1="22"
                      x2={freqToSvgX(f)}
                      y2={MBD_SVG_HEIGHT - 28}
                      stroke="var(--border-subtle)"
                      strokeWidth="1"
                    />
                    <text
                      x={freqToSvgX(f)}
                      y={MBD_SVG_HEIGHT - 8}
                      textAnchor="middle"
                      fill="var(--canvas-hud-muted)"
                      fontSize="10"
                    >
                      {f >= 1_000 ? `${f / 1_000}k` : f}
                    </text>
                  </g>
                ))}
                {(
                  [
                    ["low", snapshot.config.xoverLowHz],
                    ["mid", snapshot.config.xoverMidHz],
                    ["high", snapshot.config.xoverHighHz],
                  ] as const
                ).map(([xoKey, fx]) => (
                  <line
                    key={xoKey}
                    x1={freqToSvgX(fx)}
                    y1="22"
                    x2={freqToSvgX(fx)}
                    y2={MBD_SVG_HEIGHT - 28}
                    stroke="var(--canvas-hud-muted)"
                    strokeDasharray="3 3"
                  />
                ))}
                {MBD_BAND_IDS.map((id) => {
                  const pts = evaluation.responseCurve.map((pt) => {
                    const yDb =
                      id === "low"
                        ? pt.lowDb
                        : id === "low_mid"
                          ? pt.lowMidDb
                          : id === "high_mid"
                            ? pt.highMidDb
                            : pt.highDb;
                    return { x: freqToSvgX(pt.freqHz), y: dbToSvgY(yDb) };
                  });
                  return (
                    <path
                      key={id}
                      d={buildSvgPath(pts)}
                      fill="none"
                      stroke={BAND_COLORS[id]}
                      strokeWidth="1.2"
                    />
                  );
                })}
                <path
                  d={totalResponsePath}
                  fill="none"
                  stroke="var(--accent-focus)"
                  strokeWidth="2.2"
                />
              </svg>
            </div>

            {/* Gain Reduction Bar Chart SVG */}
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2 lg:col-span-3">
              <div className="mb-1 text-[10px] font-semibold text-[var(--text-secondary)]">
                帯域別ゲインリダクション (dB)
              </div>
              <svg
                data-testid="mbd-gr-svg"
                viewBox="0 0 240 160"
                className="h-auto w-full rounded-[2px]"
                role="img"
                aria-label="帯域別ゲインリダクション図"
              >
                <rect x="0" y="0" width="240" height="160" fill="var(--meter-well-bg)" />
                {MBD_BAND_IDS.map((id, idx) => {
                  const b = evaluation.bands[id];
                  const barH = Math.min(100, Math.max(0, (b.gainReductionDb / 24) * 100));
                  const x = 22 + idx * 54;
                  return (
                    <g key={id}>
                      <rect x={x} y="20" width="32" height="100" fill="var(--bg-panel)" rx="2" />
                      <rect
                        x={x}
                        y={20}
                        width="32"
                        height={barH}
                        fill={b.audible ? BAND_COLORS[id] : "var(--text-muted)"}
                        rx="2"
                      />
                      <text
                        x={x + 16}
                        y="136"
                        textAnchor="middle"
                        fill="var(--canvas-hud-fg)"
                        fontSize="10"
                      >
                        {b.gainReductionDb.toFixed(1)}
                      </text>
                      <text
                        x={x + 16}
                        y="150"
                        textAnchor="middle"
                        fill="var(--canvas-hud-muted)"
                        fontSize="10"
                      >
                        {["LOW", "LM", "HM", "HI"][idx]}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Stereo Width Map SVG */}
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2 lg:col-span-3">
              <div className="mb-1 text-[10px] font-semibold text-[var(--text-secondary)]">
                帯域別 M/S ステレオ幅 (%)
              </div>
              <svg
                data-testid="mbd-width-svg"
                viewBox="0 0 240 160"
                className="h-auto w-full rounded-[2px]"
                role="img"
                aria-label="帯域別ステレオ幅マップ"
              >
                <rect x="0" y="0" width="240" height="160" fill="var(--meter-well-bg)" />
                <line
                  x1="120"
                  y1="14"
                  x2="120"
                  y2="146"
                  stroke="var(--canvas-hud-muted)"
                  strokeDasharray="3 3"
                />
                {MBD_BAND_IDS.map((id, idx) => {
                  const b = evaluation.bands[id];
                  const halfW = Math.min(82, Math.max(2, (b.stereoWidthPct / 200) * 82));
                  const y = 26 + idx * 32;
                  return (
                    <g key={id}>
                      <rect
                        x={120 - halfW}
                        y={y}
                        width={halfW * 2}
                        height="16"
                        fill={b.audible ? BAND_COLORS[id] : "var(--text-muted)"}
                        rx="2"
                      />
                      <text x="12" y={y + 12} fill="var(--canvas-hud-muted)" fontSize="10">
                        {["LOW", "LM", "HM", "HI"][idx]}
                      </text>
                      <text
                        x="228"
                        y={y + 12}
                        textAnchor="end"
                        fill="var(--canvas-hud-fg)"
                        fontSize="10"
                      >
                        {b.stereoWidthPct.toFixed(0)}%
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Metrics Cards */}
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">最大帯域圧縮量</div>
              <div data-testid="mbd-metric-max-gr" className="font-timecode text-[12px] font-bold">
                {evaluation.maxBandGrDb.toFixed(2)} dB
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">実効DR圧縮差</div>
              <div className="font-timecode text-[12px] font-bold">
                {evaluation.dynamicRangeReductionDb.toFixed(2)} dB
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">総合出力レベル</div>
              <div className="font-timecode text-[12px] font-bold">
                {formatDb(evaluation.totalOutputDb, 1)} dBFS
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">低域モノラル整合度</div>
              <div
                data-testid="mbd-metric-low-mono"
                className="font-timecode text-[12px] font-bold"
              >
                {evaluation.lowMonoTightnessPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">ステレオ相関予測値</div>
              <div className="font-timecode text-[12px] font-bold">
                {evaluation.stereoCorrelation >= 0 ? "+" : ""}
                {evaluation.stereoCorrelation.toFixed(3)}
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">天井到達</div>
              <div
                data-testid="mbd-metric-ceiling-hit"
                className={`text-[12px] font-bold ${
                  evaluation.ceilingHit ? "text-[var(--status-danger)]" : "text-[var(--status-ok)]"
                }`}
              >
                {evaluation.ceilingHit ? "到達 (制限中)" : "余裕あり"}
              </div>
            </div>
          </div>

          {/* Global Crossover / Dry-Wet / Ceiling / Program Profile */}
          <div className="grid grid-cols-2 gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2 sm:grid-cols-3 lg:grid-cols-6">
            <label className="flex flex-col gap-0.5 text-[10px]" htmlFor={`${idPrefix}-profile`}>
              <span className="text-[var(--text-muted)]">評価音源</span>
              <select
                id={`${idPrefix}-profile`}
                data-testid="mbd-program-profile"
                disabled={lockedScope}
                value={snapshot.config.testProgramProfile}
                onChange={(e) => {
                  const nextProfile = e.target.value as MultibandProgramProfileId;
                  commitField((cfg) => {
                    cfg.testProgramProfile = nextProfile;
                  });
                }}
                className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] disabled:opacity-100"
              >
                {MBD_PROGRAM_PROFILES.map((id) => (
                  <option key={id} value={id}>
                    {MBD_PROGRAM_PROFILE_LABELS[id]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5 text-[10px]" htmlFor={`${idPrefix}-xlow`}>
              <span className="text-[var(--text-muted)]">低域分割 (Hz)</span>
              <input
                id={`${idPrefix}-xlow`}
                data-testid="mbd-xover-low-input"
                type="number"
                disabled={lockedScope}
                value={draft.xoverLowHz}
                onChange={(e) => setDraft((prev) => ({ ...prev, xoverLowHz: e.target.value }))}
                onBlur={() => handleXoverBlur("low")}
                onKeyDown={guardInputKeyDown}
                className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[11px] text-[var(--text-primary)] disabled:opacity-100"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px]" htmlFor={`${idPrefix}-xmid`}>
              <span className="text-[var(--text-muted)]">中域分割 (Hz)</span>
              <input
                id={`${idPrefix}-xmid`}
                data-testid="mbd-xover-mid-input"
                type="number"
                disabled={lockedScope}
                value={draft.xoverMidHz}
                onChange={(e) => setDraft((prev) => ({ ...prev, xoverMidHz: e.target.value }))}
                onBlur={() => handleXoverBlur("mid")}
                onKeyDown={guardInputKeyDown}
                className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[11px] text-[var(--text-primary)] disabled:opacity-100"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px]" htmlFor={`${idPrefix}-xhigh`}>
              <span className="text-[var(--text-muted)]">高域分割 (Hz)</span>
              <input
                id={`${idPrefix}-xhigh`}
                data-testid="mbd-xover-high-input"
                type="number"
                disabled={lockedScope}
                value={draft.xoverHighHz}
                onChange={(e) => setDraft((prev) => ({ ...prev, xoverHighHz: e.target.value }))}
                onBlur={() => handleXoverBlur("high")}
                onKeyDown={guardInputKeyDown}
                className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[11px] text-[var(--text-primary)] disabled:opacity-100"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px]" htmlFor={`${idPrefix}-dw`}>
              <span className="text-[var(--text-muted)]">原音/処理音 (%)</span>
              <input
                id={`${idPrefix}-dw`}
                data-testid="mbd-drywet-input"
                type="number"
                disabled={lockedScope}
                value={draft.dryWetPct}
                onChange={(e) => setDraft((prev) => ({ ...prev, dryWetPct: e.target.value }))}
                onBlur={() =>
                  handleNumericBlur("dryWetPct", 0, 100, (cfg, n) => {
                    cfg.dryWetPct = n;
                  })
                }
                onKeyDown={guardInputKeyDown}
                className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[11px] text-[var(--text-primary)] disabled:opacity-100"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px]" htmlFor={`${idPrefix}-ceil`}>
              <span className="text-[var(--text-muted)]">出力天井 (dB)</span>
              <input
                id={`${idPrefix}-ceil`}
                data-testid="mbd-ceiling-input"
                type="number"
                step="0.5"
                disabled={lockedScope}
                value={draft.outputCeilingDb}
                onChange={(e) => setDraft((prev) => ({ ...prev, outputCeilingDb: e.target.value }))}
                onBlur={() =>
                  handleNumericBlur("outputCeilingDb", -6, 0, (cfg, n) => {
                    cfg.outputCeilingDb = n;
                  })
                }
                onKeyDown={guardInputKeyDown}
                className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[11px] text-[var(--text-primary)] disabled:opacity-100"
              />
            </label>
          </div>

          {/* 4-Band Selector Tabs + Active Band Controls */}
          <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
              {MBD_BAND_IDS.map((id) => {
                const isSelected = id === selectedBand;
                const bEval = evaluation.bands[id];
                return (
                  <button
                    key={id}
                    type="button"
                    data-testid={`mbd-band-tab-${id}`}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedBand(id)}
                    className={`flex flex-col gap-0.5 rounded-[2px] border px-2 py-1.5 text-left text-[10px] ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <span className="flex items-center gap-1 font-semibold">
                      <span className={`inline-block h-2 w-2 rounded-full ${BAND_DOT_BG[id]}`} />
                      <span>{MBD_BAND_LABELS[id]}</span>
                    </span>
                    <span className="font-timecode text-[10px] text-[var(--text-muted)]">
                      GR {bEval.gainReductionDb.toFixed(1)} dB · 幅{" "}
                      {bEval.stereoWidthPct.toFixed(0)}%
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Solo / Mute / Bypass toggles for selected band */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
              <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                {MBD_BAND_LABELS[selectedBand]} パラメータ
                <span className="ml-2 font-timecode text-[10px] font-normal text-[var(--text-muted)]">
                  出力 {formatDb(activeBandEval.outputDb, 1)} dBFS
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid={`mbd-band-solo-${selectedBand}`}
                  aria-pressed={activeBand.solo}
                  disabled={lockedScope}
                  onClick={(e) => {
                    if (lockedScope || e.currentTarget.disabled) return;
                    commitField((cfg) => {
                      cfg.bands[selectedBand].solo = !cfg.bands[selectedBand].solo;
                    });
                  }}
                  onKeyDown={(e) => {
                    guardButtonKeyDown(e, lockedScope);
                  }}
                  className={`h-[24px] rounded-[2px] border px-2 text-[10px] font-semibold disabled:opacity-100 ${
                    activeBand.solo
                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  ソロ
                </button>
                <button
                  type="button"
                  data-testid={`mbd-band-mute-${selectedBand}`}
                  aria-pressed={activeBand.mute}
                  disabled={lockedScope}
                  onClick={(e) => {
                    if (lockedScope || e.currentTarget.disabled) return;
                    commitField((cfg) => {
                      cfg.bands[selectedBand].mute = !cfg.bands[selectedBand].mute;
                    });
                  }}
                  onKeyDown={(e) => {
                    guardButtonKeyDown(e, lockedScope);
                  }}
                  className={`h-[24px] rounded-[2px] border px-2 text-[10px] font-semibold disabled:opacity-100 ${
                    activeBand.mute
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  ミュート
                </button>
                <button
                  type="button"
                  data-testid={`mbd-band-bypass-${selectedBand}`}
                  aria-pressed={activeBand.bypass}
                  disabled={lockedScope}
                  onClick={(e) => {
                    if (lockedScope || e.currentTarget.disabled) return;
                    commitField((cfg) => {
                      cfg.bands[selectedBand].bypass = !cfg.bands[selectedBand].bypass;
                    });
                  }}
                  onKeyDown={(e) => {
                    guardButtonKeyDown(e, lockedScope);
                  }}
                  className={`h-[24px] rounded-[2px] border px-2 text-[10px] font-semibold disabled:opacity-100 ${
                    activeBand.bypass
                      ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  バイパス
                </button>
              </div>
            </div>

            {/* 7 Per-band numeric controls */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
              {(
                [
                  ["thresholdDb", "しきい値 (dB)", -60, 0, "0.5"],
                  ["ratio", "圧縮比 (:1)", 1, 20, "0.1"],
                  ["kneeDb", "ニー (dB)", 0, 24, "0.5"],
                  ["attackMs", "アタック (ms)", 0.5, 200, "0.5"],
                  ["releaseMs", "リリース (ms)", 10, 1500, "1"],
                  ["makeupGainDb", "補正 (dB)", -12, 12, "0.5"],
                  ["stereoWidthPct", "ステレオ幅 (%)", 0, 200, "1"],
                ] as const
              ).map(([field, label, min, max, step]) => (
                <label
                  key={field}
                  className="flex flex-col gap-0.5 text-[10px]"
                  htmlFor={`${idPrefix}-${field}`}
                >
                  <span className="text-[var(--text-muted)]">{label}</span>
                  <input
                    id={`${idPrefix}-${field}`}
                    data-testid={`mbd-band-${field}`}
                    type="number"
                    step={step}
                    disabled={lockedScope}
                    value={draft[field]}
                    onChange={(e) => setDraft((prev) => ({ ...prev, [field]: e.target.value }))}
                    onBlur={() =>
                      handleNumericBlur(field, min, max, (cfg, n) => {
                        cfg.bands[selectedBand][field] = n;
                      })
                    }
                    onKeyDown={guardInputKeyDown}
                    className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[11px] text-[var(--text-primary)] disabled:opacity-100"
                  />
                </label>
              ))}
            </div>
          </div>

          {/* 4-Format Export & Strict JSON Import */}
          <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                書き出し（4形式）・設定パック再読み込み
              </span>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="mbd-export-json-btn"
                  onClick={handleExportJson}
                  className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3" />
                  <span>JSON</span>
                </button>
                <button
                  type="button"
                  data-testid="mbd-export-csv-btn"
                  onClick={handleExportCsv}
                  className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3" />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  data-testid="mbd-export-md-btn"
                  onClick={handleExportMarkdown}
                  className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3" />
                  <span>Markdown</span>
                </button>
                <button
                  type="button"
                  data-testid="mbd-export-svg-btn"
                  onClick={handleExportSvg}
                  className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3" />
                  <span>SVG</span>
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <textarea
                data-testid="mbd-json-textarea"
                aria-label="マルチバンド設定パック JSON"
                rows={2}
                disabled={lockedScope}
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
                onKeyDown={guardInputKeyDown}
                placeholder="設定パック JSON を貼り付け、またはファイルから読み込んでください"
                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] disabled:opacity-100"
              />
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  data-testid="mbd-json-import-btn"
                  disabled={lockedScope || jsonText.trim().length === 0}
                  onClick={(e) => {
                    if (lockedScope || jsonText.trim().length === 0 || e.currentTarget.disabled) {
                      return;
                    }
                    setConfirmToken({
                      kind: "import",
                      title: "設定パックを読み込みますか？",
                      message: "現在の帯域設定を上書きします（元に戻す履歴へ記録されます）。",
                      payload: jsonText,
                      isRecovery: false,
                    });
                  }}
                  onKeyDown={(e) => {
                    guardButtonKeyDown(e, lockedScope || jsonText.trim().length === 0);
                  }}
                  className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:text-[var(--text-muted)] disabled:opacity-100"
                >
                  <Upload className="h-3 w-3" />
                  <span>JSON 読込</span>
                </button>
                <button
                  type="button"
                  disabled={lockedScope}
                  onClick={(e) => {
                    if (lockedScope || e.currentTarget.disabled) return;
                    fileInputRef.current?.click();
                  }}
                  onKeyDown={(e) => {
                    guardButtonKeyDown(e, lockedScope);
                  }}
                  className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:text-[var(--text-muted)] disabled:opacity-100"
                >
                  ファイル選択
                </button>
                <input
                  ref={fileInputRef}
                  data-testid="mbd-json-file-input"
                  type="file"
                  accept=".json,.txt"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal (fixed inset-0 prevents clipping by LoudnessMasteringPanel overflow-hidden) */}
      {confirmToken && (
        <div
          data-testid="mbd-confirm-modal"
          role="dialog"
          aria-modal="true"
          aria-label={confirmToken.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="w-full max-w-sm space-y-3 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 text-[var(--text-primary)]">
            <h3 className="text-[12px] font-bold break-words">{confirmToken.title}</h3>
            <p className="text-[11px] text-[var(--text-secondary)] break-words">
              {confirmToken.message}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                data-testid="mbd-confirm-cancel-btn"
                onClick={(e) => {
                  if (e.currentTarget.disabled) return;
                  setConfirmToken(null);
                }}
                onKeyDown={(e) => {
                  guardButtonKeyDown(e, false);
                }}
                className="h-[28px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="mbd-confirm-accept-btn"
                disabled={confirmToken.isRecovery ? disabled : lockedScope}
                onClick={handleConfirmAccept}
                onKeyDown={(e) => {
                  guardButtonKeyDown(e, confirmToken.isRecovery ? disabled : lockedScope);
                }}
                className="h-[28px] rounded-[2px] bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] disabled:opacity-100"
              >
                実行する
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
