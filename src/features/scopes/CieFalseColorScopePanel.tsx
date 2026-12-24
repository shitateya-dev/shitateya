import { AlertTriangle, CheckCircle2, Download, Redo2, Undo2, Upload, X } from "lucide-react";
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
  analyzeCieFalseColor,
  buildCieCsvReport,
  buildCieJsonPack,
  buildCieMarkdownReport,
  buildCieSvgReport,
  buildFalseColorPreviewRgba,
  CIE_D65_WHITE_POINT,
  CIE_EXPORT_HEX_PALETTE,
  CIE_SCOPE_PRESETS,
  CIE_SPECTRAL_LOCUS_XY,
  type CieColorSpaceId,
  type CieScopePresetId,
  type CieScopeSettings,
  COLOR_SPACE_SPECS,
  importCieJsonPack,
  MAX_CIE_PACK_BYTES,
} from "./cieFalseColorEngine";
import { defaultCieFalseColorStore, MAX_CIE_SCOPE_HISTORY } from "./cieFalseColorStore";
import { HdrToneMappingStudioPanel } from "./HdrToneMappingStudioPanel";
import {
  generateGradedSampleFrame,
  type ScopeColorGradeParams,
  type ScopeRgbaFrame,
} from "./scopeMath";

export interface CieFalseColorScopePanelProps {
  frame?: ScopeRgbaFrame | null;
  colorGrade?: ScopeColorGradeParams;
  targetLabel?: string;
  projectId?: string;
  compact?: boolean;
  onClose?: () => void;
}

type PreviewViewMode = "falsecolor" | "zebra";

const BTN_CLS =
  "inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100 disabled:text-[var(--text-secondary)]";

const BTN_ACTIVE_CLS =
  "inline-flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] disabled:opacity-100";

const INPUT_CLS =
  "w-12 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none";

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

function parseDraftIre(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 100) return null;
  return Math.round(num * 10) / 10;
}

export function CieFalseColorScopePanel({
  frame = null,
  colorGrade,
  targetLabel = "Rec.709 映像計器",
  projectId = "default",
  compact = false,
  onClose,
}: CieFalseColorScopePanelProps) {
  const idBase = useId();
  const zebraHighId = `${idBase}-z-high`;
  const zebraLowId = `${idBase}-z-low`;
  const zebraSkinLowId = `${idBase}-z-skin-low`;
  const zebraSkinHighId = `${idBase}-z-skin-high`;
  const fileInputId = `${idBase}-import-file`;
  const pasteInputId = `${idBase}-import-paste`;
  const modalTitleId = `${idBase}-modal-title`;

  const subscribe = useCallback(
    (onStoreChange: () => void) => defaultCieFalseColorStore.subscribe(onStoreChange),
    [],
  );
  const getSnapshot = useCallback(() => defaultCieFalseColorStore.getState(projectId), [projectId]);
  const storeState = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const settings = storeState.settings;

  const [previewMode, setPreviewMode] = useState<PreviewViewMode>("falsecolor");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [hdrEmbeddedAlert, setHdrEmbeddedAlert] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [pendingImport, setPendingImport] = useState<{
    settings: CieScopeSettings;
    label?: string;
  } | null>(null);

  // Draft strings allow temporary empty inputs without corrupting persisted store
  const [draftHigh, setDraftHigh] = useState<string>(String(settings.zebraHighIre));
  const [draftLow, setDraftLow] = useState<string>(String(settings.zebraLowIre));
  const [draftSkinLow, setDraftSkinLow] = useState<string>(String(settings.zebraSkinLowIre));
  const [draftSkinHigh, setDraftSkinHigh] = useState<string>(String(settings.zebraSkinHighIre));
  const [invalidField, setInvalidField] = useState<{
    high?: boolean;
    low?: boolean;
    skinLow?: boolean;
    skinHigh?: boolean;
  }>({});

  const prevSettingsRef = useRef<CieScopeSettings>(settings);
  useEffect(() => {
    if (prevSettingsRef.current !== settings) {
      prevSettingsRef.current = settings;
      setDraftHigh(String(settings.zebraHighIre));
      setDraftLow(String(settings.zebraLowIre));
      setDraftSkinLow(String(settings.zebraSkinLowIre));
      setDraftSkinHigh(String(settings.zebraSkinHighIre));
      setInvalidField({});
    }
  }, [settings]);

  const activeUrlsRef = useRef<Set<string>>(new Set());
  const readerRef = useRef<FileReader | null>(null);
  const importSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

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

  // Abort reader & reset transient error when switching project
  const lastProjectRef = useRef(projectId);
  useEffect(() => {
    if (lastProjectRef.current !== projectId) {
      lastProjectRef.current = projectId;
      abortActiveReader();
      setPendingImport(null);
      setLocalError(null);
      setStatusMessage(null);
    }
  }, [projectId, abortActiveReader]);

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

  // LIFO Escape registration: keep stable ref so parent re-renders never invert stack order
  const hasOnClose = Boolean(onClose);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!hasOnClose) return;
    return registerModalEscapeHandler(() => {
      onCloseRef.current?.();
    });
  }, [hasOnClose]);

  useEffect(() => {
    if (!pendingImport) return;
    return registerModalEscapeHandler(() => {
      setPendingImport(null);
      setStatusMessage("読み込みをキャンセルしました。");
    });
  }, [pendingImport]);

  // Synthesize frame when no explicit frame is passed
  const activeFrame = useMemo<ScopeRgbaFrame | null>(() => {
    if (frame) return frame;
    return generateGradedSampleFrame(colorGrade, { width: 96, height: 54 });
  }, [frame, colorGrade]);

  const analysis = useMemo(
    () => analyzeCieFalseColor(activeFrame, settings),
    [activeFrame, settings],
  );

  // Paint preview canvas (falsecolor or zebra)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !analysis.hasData) return;
    if (typeof canvas.getContext !== "function") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const rgba = buildFalseColorPreviewRgba(analysis, previewMode, activeFrame);
    if (rgba.length === 0) return;
    if (canvas.width !== analysis.width) canvas.width = analysis.width;
    if (canvas.height !== analysis.height) canvas.height = analysis.height;
    try {
      const img = ctx.createImageData(analysis.width, analysis.height);
      img.data.set(rgba);
      ctx.putImageData(img, 0, 0);
    } catch {
      // safe noop in limited canvas implementations
    }
  }, [analysis, previewMode, activeFrame]);

  const triggerDownload = useCallback((content: string, filename: string, mimeType: string) => {
    if (typeof document === "undefined" || typeof Blob === "undefined") return;
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      setLocalError("この環境ではファイル書き出しを利用できません。");
      return;
    }
    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([content], { type: mimeType });
      url = URL.createObjectURL(blob);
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
      if (url) {
        safeRevokeUrl(url);
        activeUrlsRef.current.delete(url);
      }
    }
  }, []);

  const handleExport = (format: "json" | "csv" | "markdown" | "svg") => {
    if (format === "json") {
      triggerDownload(
        buildCieJsonPack(settings, analysis, targetLabel),
        "cie-scope-pack.json",
        "application/json;charset=utf-8",
      );
    } else if (format === "csv") {
      triggerDownload(
        buildCieCsvReport(analysis, settings, targetLabel),
        "cie-scope-report.csv",
        "text/csv;charset=utf-8",
      );
    } else if (format === "markdown") {
      triggerDownload(
        buildCieMarkdownReport(analysis, settings, targetLabel),
        "cie-scope-report.md",
        "text/markdown;charset=utf-8",
      );
    } else {
      triggerDownload(
        buildCieSvgReport(analysis, settings, targetLabel),
        "cie-1931-gamut.svg",
        "image/svg+xml;charset=utf-8",
      );
    }
  };

  const handleJsonCandidate = useCallback((rawText: string) => {
    if (!rawText || rawText.trim().length === 0) {
      setLocalError("読み込み内容が空です。有効な JSON パックを指定してください。");
      return;
    }
    const parsed = importCieJsonPack(rawText);
    if (!parsed.ok || !parsed.settings) {
      setLocalError(parsed.error ?? "JSON の検証に失敗しました。");
      return;
    }
    setLocalError(null);
    setPendingImport({ settings: parsed.settings, label: parsed.label });
  }, []);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    abortActiveReader();

    if (file.size === 0) {
      setLocalError("選択されたファイルは空（0 B）です。");
      return;
    }
    if (file.size > MAX_CIE_PACK_BYTES) {
      setLocalError(
        `ファイルサイズが上限（${MAX_CIE_PACK_BYTES.toLocaleString("en-US")} B）を超過しています。`,
      );
      return;
    }
    if (typeof FileReader === "undefined") {
      setLocalError("この環境ではファイル読み込みを利用できません。");
      return;
    }

    const seq = importSeqRef.current;
    const reader = new FileReader();
    readerRef.current = reader;
    reader.onload = () => {
      if (!mountedRef.current || seq !== importSeqRef.current) return;
      readerRef.current = null;
      const text = typeof reader.result === "string" ? reader.result : "";
      handleJsonCandidate(text);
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

  const handleThresholdChange = (field: "high" | "low" | "skinLow" | "skinHigh", raw: string) => {
    if (field === "high") setDraftHigh(raw);
    else if (field === "low") setDraftLow(raw);
    else if (field === "skinLow") setDraftSkinLow(raw);
    else setDraftSkinHigh(raw);

    const parsed = parseDraftIre(raw);
    if (parsed === null) {
      setInvalidField((prev) => ({ ...prev, [field]: true }));
      setLocalError("IRE しきい値は 0〜100 の数値で入力してください。");
      return;
    }

    if (field === "skinLow" && parsed > settings.zebraSkinHighIre) {
      setInvalidField((prev) => ({ ...prev, skinLow: true }));
      setLocalError("肌域下限は上限以下にしてください。");
      return;
    }
    if (field === "skinHigh" && parsed < settings.zebraSkinLowIre) {
      setInvalidField((prev) => ({ ...prev, skinHigh: true }));
      setLocalError("肌域上限は下限以上にしてください。");
      return;
    }

    setInvalidField((prev) => ({ ...prev, [field]: false }));
    setLocalError(null);

    if (field === "high") {
      defaultCieFalseColorStore.updateSettings(projectId, { zebraHighIre: parsed });
    } else if (field === "low") {
      defaultCieFalseColorStore.updateSettings(projectId, { zebraLowIre: parsed });
    } else if (field === "skinLow") {
      defaultCieFalseColorStore.updateSettings(projectId, { zebraSkinLowIre: parsed });
    } else {
      defaultCieFalseColorStore.updateSettings(projectId, { zebraSkinHighIre: parsed });
    }
  };

  const applyPreset = (presetId: CieScopePresetId) => {
    setLocalError(null);
    const res = defaultCieFalseColorStore.applyPreset(projectId, presetId);
    setStatusMessage(res.message);
  };

  const selectGamut = (gamut: CieColorSpaceId) => {
    setLocalError(null);
    const res = defaultCieFalseColorStore.updateSettings(projectId, { targetGamut: gamut });
    if (!res.ok) setLocalError(res.message);
  };

  const confirmImport = () => {
    if (!pendingImport) return;
    const res = defaultCieFalseColorStore.replaceSettings(projectId, pendingImport.settings);
    setPendingImport(null);
    if (res.ok) {
      setLocalError(null);
      setStatusMessage("検品設定を読み込みました。");
      setPasteText("");
    } else {
      setLocalError(res.message);
    }
  };

  // Single aggregated role="alert" inside this studio panel
  const alertMessage = localError ?? storeState.errorMessage ?? hdrEmbeddedAlert;

  // CIE 1931 xy SVG coordinate mapping
  const svgW = 240;
  const svgH = 220;
  const padL = 26;
  const padT = 12;
  const plotW = 200;
  const plotH = 186;
  const toSvgX = (x: number) => padL + (x / 0.8) * plotW;
  const toSvgY = (y: number) => padT + plotH - (y / 0.9) * plotH;
  const locusPoints = CIE_SPECTRAL_LOCUS_XY.map(
    (p) => `${toSvgX(p.x).toFixed(1)},${toSvgY(p.y).toFixed(1)}`,
  ).join(" ");
  const trianglePoints = (id: CieColorSpaceId) => {
    const s = COLOR_SPACE_SPECS[id];
    return `${toSvgX(s.red.x).toFixed(1)},${toSvgY(s.red.y).toFixed(1)} ${toSvgX(s.green.x).toFixed(1)},${toSvgY(s.green.y).toFixed(1)} ${toSvgX(s.blue.x).toFixed(1)},${toSvgY(s.blue.y).toFixed(1)}`;
  };

  const statusToneCls =
    analysis.qc.status === "pass"
      ? "border-[var(--status-ok)] text-[var(--status-ok)]"
      : analysis.qc.status === "warn"
        ? "border-[var(--status-warn)] text-[var(--status-warn)]"
        : analysis.qc.status === "fail"
          ? "border-[var(--status-danger)] text-[var(--status-danger)]"
          : "border-[var(--border-default)] text-[var(--text-secondary)]";

  return (
    <section
      data-testid="cie-falsecolor-scope-panel"
      aria-label="CIE・露出検品スタジオ"
      className="flex min-w-0 max-w-full flex-col gap-2 overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[var(--text-primary)]"
    >
      {/* Header */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-bold tracking-[0.04em] text-[var(--text-primary)]">
            CIE・露出検品スタジオ
          </span>
          <span
            data-testid="cie-qc-status-badge"
            className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-[1px] text-[10px] font-semibold ${statusToneCls}`}
          >
            {analysis.qc.status === "pass" ? (
              <CheckCircle2 className="h-3 w-3 shrink-0" />
            ) : (
              <AlertTriangle className="h-3 w-3 shrink-0" />
            )}
            <span>{analysis.qc.statusLabel}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="cie-undo-btn"
            aria-label="CIE検品設定を戻す"
            disabled={storeState.past.length === 0}
            onClick={() => defaultCieFalseColorStore.undo(projectId)}
            onKeyDown={guardButtonKey}
            className={BTN_CLS}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="cie-redo-btn"
            aria-label="CIE検品設定をやり直す"
            disabled={storeState.future.length === 0}
            onClick={() => defaultCieFalseColorStore.redo(projectId)}
            onKeyDown={guardButtonKey}
            className={BTN_CLS}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            <span>進む</span>
          </button>
          <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
            {storeState.past.length}/{MAX_CIE_SCOPE_HISTORY}
          </span>
          {onClose && (
            <button
              type="button"
              data-testid="cie-close-btn"
              aria-label="CIE・露出検品スタジオを閉じる"
              onClick={onClose}
              onKeyDown={guardButtonKey}
              className={BTN_CLS}
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Single role="alert" inside this studio */}
      {alertMessage && (
        <div
          role="alert"
          data-testid="cie-scope-alert"
          className="rounded-[2px] border border-[var(--status-danger)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--text-primary)]"
        >
          {alertMessage}
        </div>
      )}

      {statusMessage && !alertMessage && (
        <div
          data-testid="cie-scope-status"
          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
        >
          {statusMessage}
        </div>
      )}

      {/* Presets */}
      <fieldset
        className="m-0 flex min-w-0 flex-wrap items-center gap-1 border-0 p-0"
        aria-label="検品プリセット"
      >
        {CIE_SCOPE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            data-testid={`cie-preset-${preset.id}`}
            aria-pressed={settings.presetId === preset.id}
            onClick={() => applyPreset(preset.id)}
            onKeyDown={guardButtonKey}
            className={settings.presetId === preset.id ? BTN_ACTIVE_CLS : BTN_CLS}
          >
            <span>{preset.label}</span>
          </button>
        ))}
      </fieldset>

      {/* Broadcast / Delivery QC summary cards */}
      <div
        data-testid="cie-qc-cards"
        className={`grid min-w-0 gap-1 ${compact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4"}`}
      >
        <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
          <div className="text-[10px] text-[var(--text-secondary)]">白飛び率</div>
          <div
            data-testid="cie-metric-highlight"
            className="font-timecode text-[11px] font-semibold text-[var(--text-primary)]"
          >
            {analysis.qc.highlightClipRate.toFixed(1)}%
          </div>
        </div>
        <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
          <div className="text-[10px] text-[var(--text-secondary)]">黒潰れ率</div>
          <div
            data-testid="cie-metric-shadow"
            className="font-timecode text-[11px] font-semibold text-[var(--text-primary)]"
          >
            {analysis.qc.shadowClipRate.toFixed(1)}%
          </div>
        </div>
        <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
          <div className="text-[10px] text-[var(--text-secondary)]">色域外率</div>
          <div
            data-testid="cie-metric-gamut"
            className="font-timecode text-[11px] font-semibold text-[var(--text-primary)]"
          >
            {analysis.qc.outOfGamutRate.toFixed(1)}%
          </div>
        </div>
        <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
          <div className="text-[10px] text-[var(--text-secondary)]">肌露出適正率</div>
          <div
            data-testid="cie-metric-skin"
            className="font-timecode text-[11px] font-semibold text-[var(--text-primary)]"
          >
            {analysis.qc.skinExposureRate.toFixed(1)}%
          </div>
        </div>
      </div>

      {/* False color / Dual zebra preview */}
      <div className="flex min-w-0 flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="text-[10px] font-semibold text-[var(--text-primary)]">
            露出プレビュー
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="cie-preview-falsecolor-btn"
              aria-pressed={previewMode === "falsecolor"}
              onClick={() => setPreviewMode("falsecolor")}
              onKeyDown={guardButtonKey}
              className={previewMode === "falsecolor" ? BTN_ACTIVE_CLS : BTN_CLS}
            >
              <span>フォルスカラー</span>
            </button>
            <button
              type="button"
              data-testid="cie-preview-zebra-btn"
              aria-pressed={previewMode === "zebra"}
              onClick={() => setPreviewMode("zebra")}
              onKeyDown={guardButtonKey}
              className={previewMode === "zebra" ? BTN_ACTIVE_CLS : BTN_CLS}
            >
              <span>ゼブラ警告</span>
            </button>
          </div>
        </div>

        <canvas
          ref={canvasRef}
          width={analysis.width || 96}
          height={analysis.height || 54}
          data-testid="cie-preview-canvas"
          aria-label={
            previewMode === "falsecolor"
              ? "12帯域フォルスカラープレビュー"
              : "デュアルゼブラ警告プレビュー"
          }
          className="h-auto w-full max-w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
          style={{ aspectRatio: "16 / 9" }}
        />

        {/* Dual zebra controls */}
        <div className="flex min-w-0 flex-col gap-1 text-[10px]">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <label className="inline-flex items-center gap-1 text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={settings.zebraHighEnabled}
                onChange={(e) =>
                  defaultCieFalseColorStore.updateSettings(projectId, {
                    zebraHighEnabled: e.target.checked,
                  })
                }
              />
              <span>上限</span>
            </label>
            <div className="flex items-center gap-1">
              <input
                id={zebraHighId}
                type="text"
                inputMode="decimal"
                aria-label="上限ゼブラしきい値 IRE"
                aria-invalid={invalidField.high ? "true" : "false"}
                data-testid="cie-zebra-high-input"
                value={draftHigh}
                onChange={(e) => handleThresholdChange("high", e.target.value)}
                className={INPUT_CLS}
              />
              <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
                IRE / {analysis.zebra.highRate.toFixed(1)}%
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1">
            <label className="inline-flex items-center gap-1 text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={settings.zebraLowEnabled}
                onChange={(e) =>
                  defaultCieFalseColorStore.updateSettings(projectId, {
                    zebraLowEnabled: e.target.checked,
                  })
                }
              />
              <span>下限</span>
            </label>
            <div className="flex items-center gap-1">
              <input
                id={zebraLowId}
                type="text"
                inputMode="decimal"
                aria-label="下限ゼブラしきい値 IRE"
                aria-invalid={invalidField.low ? "true" : "false"}
                data-testid="cie-zebra-low-input"
                value={draftLow}
                onChange={(e) => handleThresholdChange("low", e.target.value)}
                className={INPUT_CLS}
              />
              <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
                IRE / {analysis.zebra.lowRate.toFixed(1)}%
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1">
            <label className="inline-flex items-center gap-1 text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={settings.zebraSkinEnabled}
                onChange={(e) =>
                  defaultCieFalseColorStore.updateSettings(projectId, {
                    zebraSkinEnabled: e.target.checked,
                  })
                }
              />
              <span>肌域</span>
            </label>
            <div className="flex flex-wrap items-center gap-1">
              <input
                id={zebraSkinLowId}
                type="text"
                inputMode="decimal"
                aria-label="肌域ゼブラ下限 IRE"
                aria-invalid={invalidField.skinLow ? "true" : "false"}
                data-testid="cie-zebra-skin-low-input"
                value={draftSkinLow}
                onChange={(e) => handleThresholdChange("skinLow", e.target.value)}
                className={INPUT_CLS}
              />
              <span className="text-[10px] text-[var(--text-secondary)]">–</span>
              <input
                id={zebraSkinHighId}
                type="text"
                inputMode="decimal"
                aria-label="肌域ゼブラ上限 IRE"
                aria-invalid={invalidField.skinHigh ? "true" : "false"}
                data-testid="cie-zebra-skin-high-input"
                value={draftSkinHigh}
                onChange={(e) => handleThresholdChange("skinHigh", e.target.value)}
                className={INPUT_CLS}
              />
              <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
                {analysis.zebra.skinRate.toFixed(1)}%
              </span>
            </div>
          </div>
        </div>

        {/* 12-band false color legend & percentage bars */}
        <div data-testid="cie-falsecolor-legend" className="grid min-w-0 grid-cols-2 gap-1 pt-0.5">
          {analysis.bands.map((band) => (
            <div
              key={band.id}
              data-testid={`cie-band-${band.id}`}
              className="flex min-w-0 flex-col gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5"
            >
              <div className="flex items-center justify-between gap-1 text-[10px]">
                <span className="inline-flex min-w-0 items-center gap-1">
                  <span
                    className="inline-block h-2 w-2 shrink-0 rounded-[1px]"
                    style={{ backgroundColor: band.colorHex }}
                    aria-hidden="true"
                  />
                  <span className="text-[var(--text-primary)]">{band.label}</span>
                </span>
                <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
                  {band.percent.toFixed(1)}%
                </span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-[1px] bg-[var(--bg-canvas)]">
                <div
                  className="h-full"
                  style={{
                    width: `${Math.min(100, Math.max(0, band.percent))}%`,
                    backgroundColor: band.colorHex,
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* CIE 1931 xy Chromaticity Diagram */}
      <div className="flex min-w-0 flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="text-[10px] font-semibold text-[var(--text-primary)]">
            CIE 1931 xy 色度図
          </span>
          <div className="flex flex-wrap items-center gap-1">
            {(["rec709", "display_p3", "rec2020"] as const).map((id) => (
              <button
                key={id}
                type="button"
                data-testid={`cie-gamut-btn-${id}`}
                aria-pressed={settings.targetGamut === id}
                onClick={() => selectGamut(id)}
                onKeyDown={guardButtonKey}
                className={settings.targetGamut === id ? BTN_ACTIVE_CLS : BTN_CLS}
              >
                <span>{COLOR_SPACE_SPECS[id].shortLabel}</span>
              </button>
            ))}
          </div>
        </div>

        <svg
          data-testid="cie-gamut-svg"
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="h-auto w-full max-w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
          role="img"
          aria-label={`CIE 1931 xy 色度図（目標色域 ${COLOR_SPACE_SPECS[settings.targetGamut].label}）`}
        >
          <polygon
            points={locusPoints}
            fill="var(--bg-surface)"
            stroke="var(--border-default)"
            strokeWidth={1.2}
          />
          <polygon
            points={trianglePoints("rec2020")}
            fill="none"
            stroke={COLOR_SPACE_SPECS.rec2020.strokeHex}
            strokeWidth={settings.targetGamut === "rec2020" ? 2 : 0.9}
            strokeDasharray="3 2"
          />
          <polygon
            points={trianglePoints("display_p3")}
            fill="none"
            stroke={COLOR_SPACE_SPECS.display_p3.strokeHex}
            strokeWidth={settings.targetGamut === "display_p3" ? 2 : 0.9}
            strokeDasharray="2 2"
          />
          <polygon
            points={trianglePoints("rec709")}
            fill="none"
            stroke={COLOR_SPACE_SPECS.rec709.strokeHex}
            strokeWidth={settings.targetGamut === "rec709" ? 2 : 0.9}
          />
          <circle
            cx={toSvgX(CIE_D65_WHITE_POINT.x)}
            cy={toSvgY(CIE_D65_WHITE_POINT.y)}
            r={3.2}
            fill="var(--text-primary)"
            stroke="var(--bg-canvas)"
            strokeWidth={1}
          />
          {analysis.chromaticity.samples.slice(0, 260).map((pt) => (
            <circle
              key={`${pt.x.toFixed(4)}-${pt.y.toFixed(4)}-${pt.outOfGamut ? "o" : "i"}`}
              cx={toSvgX(pt.x)}
              cy={toSvgY(pt.y)}
              r={pt.outOfGamut ? 2.4 : 1.5}
              fill={
                pt.outOfGamut
                  ? CIE_EXPORT_HEX_PALETTE.outOfGamutDot
                  : CIE_EXPORT_HEX_PALETTE.inGamutDot
              }
            />
          ))}
          <text
            x={padL + plotW / 2}
            y={svgH - 4}
            textAnchor="middle"
            fontSize={10}
            fill="var(--text-secondary)"
          >
            x (0–0.8) / 色域外 {analysis.qc.outOfGamutRate.toFixed(1)}%
          </text>
          <text x={4} y={padT + 10} fontSize={10} fill="var(--text-secondary)">
            y
          </text>
        </svg>

        <div className="flex flex-wrap justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <span>有効色度: {analysis.chromaticity.validPixels} 画素</span>
          <span>黒スキップ: {analysis.chromaticity.skippedBlackPixels} 画素</span>
        </div>
      </div>

      {/* Export / Import */}
      <div className="flex min-w-0 flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="cie-export-json-btn"
            onClick={() => handleExport("json")}
            onKeyDown={guardButtonKey}
            className={BTN_CLS}
          >
            <Download className="h-2.5 w-2.5 shrink-0" />
            <span>JSON</span>
          </button>
          <button
            type="button"
            data-testid="cie-export-csv-btn"
            onClick={() => handleExport("csv")}
            onKeyDown={guardButtonKey}
            className={BTN_CLS}
          >
            <Download className="h-2.5 w-2.5 shrink-0" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            data-testid="cie-export-md-btn"
            onClick={() => handleExport("markdown")}
            onKeyDown={guardButtonKey}
            className={BTN_CLS}
          >
            <Download className="h-2.5 w-2.5 shrink-0" />
            <span>MD</span>
          </button>
          <button
            type="button"
            data-testid="cie-export-svg-btn"
            onClick={() => handleExport("svg")}
            onKeyDown={guardButtonKey}
            className={BTN_CLS}
          >
            <Download className="h-2.5 w-2.5 shrink-0" />
            <span>SVG</span>
          </button>
          <label htmlFor={fileInputId} className={`${BTN_CLS} cursor-pointer`}>
            <Upload className="h-2.5 w-2.5 shrink-0" />
            <span>JSON読込</span>
            <input
              id={fileInputId}
              data-testid="cie-import-file-input"
              type="file"
              accept=".json,application/json"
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
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="検品設定 JSON を貼り付け"
            aria-label="検品設定 JSON 貼り付け欄"
            data-testid="cie-import-paste-input"
            className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          <button
            type="button"
            data-testid="cie-import-paste-btn"
            onClick={() => handleJsonCandidate(pasteText)}
            onKeyDown={guardButtonKey}
            className={BTN_CLS}
          >
            <span>適用確認</span>
          </button>
        </div>
      </div>

      {/* Confirm Import Modal */}
      {pendingImport && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={modalTitleId}
          data-testid="cie-import-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="flex w-full max-w-xs flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-[var(--text-primary)]">
            <h3 id={modalTitleId} className="text-[12px] font-bold">
              検品設定の上書き確認
            </h3>
            <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
              読み込んだ設定（目標色域:{" "}
              {COLOR_SPACE_SPECS[pendingImport.settings.targetGamut].label}
              ）で現在の設定を上書きしますか？
            </p>
            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="cie-import-cancel-btn"
                onClick={() => {
                  setPendingImport(null);
                  setStatusMessage("読み込みをキャンセルしました。");
                }}
                onKeyDown={guardButtonKey}
                className={BTN_CLS}
              >
                <span>キャンセル</span>
              </button>
              <button
                type="button"
                data-testid="cie-import-confirm-btn"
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
      <HdrToneMappingStudioPanel
        projectId={projectId}
        targetLabel={targetLabel}
        compact={compact}
        onEmbeddedAlert={setHdrEmbeddedAlert}
      />
    </section>
  );
}
