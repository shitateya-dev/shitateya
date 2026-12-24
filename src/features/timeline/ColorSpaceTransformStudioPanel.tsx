import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Redo2,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  CST_GAMUT_COMPRESSION_LABELS,
  CST_GAMUT_COMPRESSIONS,
  CST_GAMUT_SPECS,
  CST_GAMUTS,
  CST_INPUT_GAMMA_LABELS,
  CST_INPUT_GAMMAS,
  CST_OUTPUT_GAMMA_LABELS,
  CST_OUTPUT_GAMMAS,
  CST_PRESETS,
  CST_PREVIEW_NOTICE,
  CST_TONE_MAPPING_LABELS,
  CST_TONE_MAPPINGS,
  type CstGamut,
  type CstGamutCompression,
  type CstInputGamma,
  type CstOutputGamma,
  type CstParams,
  type CstToneMapping,
  clampFinite,
  computeCstMetrics,
  detectMatchingCstPresetId,
  exportCstCsv,
  exportCstCubeLut,
  exportCstJson,
  exportCstMarkdown,
  exportCstSvg,
  formatFiniteOrDash,
  getCiePolygonPointsForBox,
  MAX_CST_PACK_BYTES,
  sampleTransferCurve,
  utf8ByteLength,
  validateCstLabel,
} from "./colorSpaceTransformEngine";
import {
  clearCstScopeQuarantine,
  clearCstTopLevelCorruption,
  commitCstParams,
  parseCstImportPackJson,
  redoCstParams,
  undoCstParams,
  useCstScopeSnapshot,
} from "./colorSpaceTransformStore";

const CST_DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

type ConfirmAction =
  | { readonly kind: "import_pack"; readonly params: CstParams; readonly summary: string }
  | { readonly kind: "clear_quarantine"; readonly summary: string }
  | { readonly kind: "clear_top_corruption"; readonly summary: string };

const executedConfirmActions = new WeakSet<ConfirmAction>();

function isSafeBlobUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0) return false;
  if (!url.startsWith("blob:")) return false;
  if (/\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

export interface ColorSpaceTransformStudioPanelProps {
  readonly clipScopeKey?: string;
  readonly disabled?: boolean;
  readonly defaultExpanded?: boolean;
}

export function ColorSpaceTransformStudioPanel({
  clipScopeKey,
  disabled = false,
  defaultExpanded = false,
}: ColorSpaceTransformStudioPanelProps) {
  const snapshot = useCstScopeSnapshot(clipScopeKey);
  const scopeKey = snapshot.scopeKey;
  const params = snapshot.params;
  const lockedScope = snapshot.readOnlyCacheCorrupted || snapshot.quarantined;

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [alertError, setAlertError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [jsonDraft, setJsonDraft] = useState("");
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  // Numeric draft text states for inline invalid-input validation
  const [evDraft, setEvDraft] = useState(() => String(params.exposureEv));
  const [peakDraft, setPeakDraft] = useState(() => String(params.peakNits));
  const [tempDraft, setTempDraft] = useState(() => String(params.temperatureShift));
  const [tintDraft, setTintDraft] = useState(() => String(params.tintShift));
  const [labelDraft, setLabelDraft] = useState(() => params.label);

  const [invalidField, setInvalidField] = useState<
    "ev" | "peak" | "temp" | "tint" | "label" | null
  >(null);

  const idPrefix = useId();
  const bodyId = `${idPrefix}-body`;
  const inputGamutId = `${idPrefix}-in-gamut`;
  const inputGammaId = `${idPrefix}-in-gamma`;
  const workingGamutId = `${idPrefix}-work-gamut`;
  const outputGamutId = `${idPrefix}-out-gamut`;
  const outputGammaId = `${idPrefix}-out-gamma`;
  const toneMapId = `${idPrefix}-tone-map`;
  const gamutCompId = `${idPrefix}-gamut-comp`;
  const peakId = `${idPrefix}-peak`;
  const evId = `${idPrefix}-ev`;
  const tempId = `${idPrefix}-temp`;
  const tintId = `${idPrefix}-tint`;
  const labelId = `${idPrefix}-label`;
  const jsonDraftId = `${idPrefix}-json`;

  const mountedRef = useRef(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const selfAbortRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const readerTokenRef = useRef(0);
  const activeBlobUrlsRef = useRef<Set<string>>(new Set());
  const prevScopeRef = useRef(scopeKey);
  const currentScopeRef = useRef(scopeKey);
  currentScopeRef.current = scopeKey;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const lockedRef = useRef(lockedScope);
  lockedRef.current = lockedScope;

  const abortActiveReader = useCallback(() => {
    readerTokenRef.current += 1;
    const reader = activeReaderRef.current;
    if (reader) {
      activeReaderRef.current = null;
      selfAbortRef.current.add(reader);
      try {
        reader.abort();
      } catch {
        // Ignore abort errors on already-finished readers.
      }
    }
  }, []);

  const syncDraftsFromParams = useCallback((p: CstParams) => {
    setEvDraft(String(p.exposureEv));
    setPeakDraft(String(p.peakNits));
    setTempDraft(String(p.temperatureShift));
    setTintDraft(String(p.tintShift));
    setLabelDraft(p.label);
    setInvalidField(null);
  }, []);

  // Sync numeric drafts when store params change (e.g. Undo/Redo/preset/import/reset)
  useEffect(() => {
    syncDraftsFromParams(params);
  }, [params, syncDraftsFromParams]);

  // Reset all transient state when clipScopeKey changes
  useEffect(() => {
    if (prevScopeRef.current === scopeKey) return;
    prevScopeRef.current = scopeKey;
    abortActiveReader();
    setAlertError(null);
    setStatusNotice(null);
    setJsonDraft("");
    setConfirmAction(null);
    syncDraftsFromParams(params);
  }, [scopeKey, params, abortActiveReader, syncDraftsFromParams]);

  // On collapse: abort FileReader and close ONLY body-scoped confirm modal (keep recovery modal visible!)
  useEffect(() => {
    if (!expanded) {
      abortActiveReader();
      setConfirmAction((prev) => (prev?.kind === "import_pack" ? null : prev));
    }
  }, [expanded, abortActiveReader]);

  // On disabled: abort FileReader and close any active confirmation modal
  useEffect(() => {
    if (disabled) {
      abortActiveReader();
      setConfirmAction(null);
    }
  }, [disabled, abortActiveReader]);

  // Register LIFO modal Escape handler strictly while a confirmation modal is open
  useEffect(() => {
    if (!confirmAction) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [confirmAction]);

  // Cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      for (const url of activeBlobUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke errors during teardown.
        }
      }
      activeBlobUrlsRef.current.clear();
    };
  }, [abortActiveReader]);

  const activePresetId = useMemo(() => detectMatchingCstPresetId(params), [params]);
  const metrics = useMemo(() => computeCstMetrics(params), [params]);
  const curvePoints = useMemo(() => sampleTransferCurve(params, 33), [params]);

  const showError = useCallback((message: string) => {
    setStatusNotice(null);
    setAlertError(message);
  }, []);

  const showInfo = useCallback((message: string) => {
    setAlertError(null);
    setStatusNotice(message);
  }, []);

  const guardButtonKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, isBlocked: boolean) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (
        isBlocked ||
        disabledRef.current ||
        event.currentTarget.disabled ||
        isImeComposingKeyEvent(event) ||
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        event.preventDefault();
      }
    },
    [],
  );

  const handleButtonClickGuard = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>, isBlocked: boolean, action: () => void) => {
      if (isBlocked || disabledRef.current || event.currentTarget.disabled) {
        event.preventDefault();
        return;
      }
      action();
    },
    [],
  );

  const commitPatch = useCallback(
    (patch: Partial<CstParams>, successMessage?: string) => {
      if (disabledRef.current || lockedRef.current) return;
      const next: CstParams = { ...params, ...patch };
      const res = commitCstParams(scopeKey, next);
      if (!res.ok) {
        showError(res.error ?? "設定の更新に失敗しました");
        return;
      }
      setInvalidField(null);
      if (successMessage) showInfo(successMessage);
      else setAlertError(null);
    },
    [params, scopeKey, showError, showInfo],
  );

  const commitNumericField = useCallback(
    (
      field: "ev" | "peak" | "temp" | "tint",
      rawText: string,
      min: number,
      max: number,
      fieldLabel: string,
      paramKey: "exposureEv" | "peakNits" | "temperatureShift" | "tintShift",
    ) => {
      if (disabledRef.current || lockedRef.current) return;
      const trimmed = rawText.trim();
      if (trimmed.length === 0 || trimmed === "-" || trimmed === "+" || trimmed === ".") {
        setInvalidField(field);
        showError(`${fieldLabel}は ${min}〜${max} の有限数値を入力してください`);
        return;
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
        setInvalidField(field);
        showError(`${fieldLabel}は ${min}〜${max} の範囲で指定してください`);
        return;
      }
      setInvalidField(null);
      commitPatch({ [paramKey]: Object.is(parsed, -0) ? 0 : parsed });
    },
    [commitPatch, showError],
  );

  const handleLabelChange = useCallback(
    (value: string) => {
      setLabelDraft(value);
      const res = validateCstLabel(value);
      if (!res.ok) {
        setInvalidField("label");
        showError(res.error);
        return;
      }
      setInvalidField(null);
      commitPatch({ label: res.value });
    },
    [commitPatch, showError],
  );

  const handleUndo = useCallback(() => {
    if (disabledRef.current || lockedRef.current) return;
    const res = undoCstParams(scopeKey);
    if (!res.ok) {
      showError(res.error ?? "元に戻せませんでした");
      return;
    }
    setInvalidField(null);
    showInfo("直前の設定変更を元に戻しました");
  }, [scopeKey, showError, showInfo]);

  const handleRedo = useCallback(() => {
    if (disabledRef.current || lockedRef.current) return;
    const res = redoCstParams(scopeKey);
    if (!res.ok) {
      showError(res.error ?? "やり直せませんでした");
      return;
    }
    setInvalidField(null);
    showInfo("設定変更をやり直しました");
  }, [scopeKey, showError, showInfo]);

  const handleExportFile = useCallback(
    (format: "cube" | "json" | "csv" | "md" | "svg") => {
      if (disabledRef.current) return;
      let content = "";
      let mime = "text/plain;charset=utf-8";
      let filename = "color-space-transform";
      let label = "";
      switch (format) {
        case "cube":
          content = exportCstCubeLut(params, 17);
          mime = "text/plain;charset=utf-8";
          filename = "color-space-transform-17.cube";
          label = "3D LUT (.cube 17³)";
          break;
        case "json":
          content = exportCstJson(params, scopeKey);
          mime = "application/json;charset=utf-8";
          filename = "color-space-transform.json";
          label = "JSON 設定パック";
          setJsonDraft(content);
          break;
        case "csv":
          content = exportCstCsv(params);
          mime = "text/csv;charset=utf-8";
          filename = "color-space-transform.csv";
          label = "CSV 指標表";
          break;
        case "md":
          content = exportCstMarkdown(params);
          mime = "text/markdown;charset=utf-8";
          filename = "color-space-transform.md";
          label = "Markdown 仕様書";
          break;
        case "svg":
          content = exportCstSvg(params);
          mime = "image/svg+xml;charset=utf-8";
          filename = "color-space-transform.svg";
          label = "SVG 図表";
          break;
      }

      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        showError(`${label}の書き出し機能を利用できません`);
        return;
      }

      let blobUrl: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      try {
        const blob = new Blob([content], { type: mime });
        blobUrl = URL.createObjectURL(blob);
        if (!isSafeBlobUrl(blobUrl)) {
          if (typeof blobUrl === "string") {
            try {
              URL.revokeObjectURL(blobUrl);
            } catch {
              // Ignore revoke failure on invalid URL.
            }
          }
          blobUrl = null;
          showError(`${label}のダウンロードURL検証に失敗しました`);
          return;
        }
        activeBlobUrlsRef.current.add(blobUrl);
        anchor = document.createElement("a");
        anchor.href = blobUrl;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        showInfo(`${label}を書き出しました`);
      } catch {
        showError(`${label}の書き出しに失敗しました`);
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // Ignore detach error.
          }
        }
        if (blobUrl) {
          activeBlobUrlsRef.current.delete(blobUrl);
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // Ignore revoke error.
          }
        }
      }
    },
    [params, scopeKey, showError, showInfo],
  );

  const stageJsonImport = useCallback(
    (rawText: string) => {
      if (disabledRef.current || lockedRef.current) return;
      const parsed = parseCstImportPackJson(rawText);
      if (!parsed.ok) {
        showError(parsed.error);
        return;
      }
      setAlertError(null);
      setConfirmAction({
        kind: "import_pack",
        params: parsed.params,
        summary: `入力: ${CST_GAMUT_SPECS[parsed.params.inputGamut].shortLabel} / ${parsed.params.inputGamma} → 出力: ${CST_GAMUT_SPECS[parsed.params.outputGamut].shortLabel} / ${parsed.params.outputGamma}`,
      });
    },
    [showError],
  );

  const handleImportFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      // ALWAYS abort any in-flight reader BEFORE 0B / size-limit validation
      abortActiveReader();
      if (!file || disabledRef.current || lockedRef.current) return;
      if (file.size === 0) {
        showError("ファイルが空（0 バイト）のため読み込めません");
        return;
      }
      if (file.size > MAX_CST_PACK_BYTES) {
        showError(
          `ファイルサイズが上限（${MAX_CST_PACK_BYTES.toLocaleString("en-US")} B）を超えています`,
        );
        return;
      }
      if (typeof FileReader === "undefined") {
        showError("この環境ではファイル読み込みを利用できません");
        return;
      }
      const reader = new FileReader();
      const token = readerTokenRef.current;
      const startScope = scopeKey;
      activeReaderRef.current = reader;

      const isStale = () =>
        !mountedRef.current ||
        disabledRef.current ||
        lockedRef.current ||
        readerTokenRef.current !== token ||
        currentScopeRef.current !== startScope;

      reader.onload = () => {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (isStale()) return;
        const result = reader.result;
        if (typeof result !== "string") {
          showError("ファイル内容を文字列として読み取れませんでした");
          return;
        }
        if (result.length === 0 || result === "\uFEFF") {
          showError("ファイル内容が空または BOM のみです");
          return;
        }
        if (utf8ByteLength(result) > MAX_CST_PACK_BYTES) {
          showError(
            `復号後サイズが上限（${MAX_CST_PACK_BYTES.toLocaleString("en-US")} B）を超えています`,
          );
          return;
        }
        setJsonDraft(result);
        stageJsonImport(result);
      };

      reader.onabort = () => {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (selfAbortRef.current.has(reader)) {
          selfAbortRef.current.delete(reader);
          return;
        }
        if (isStale()) return;
        showError("ファイル読み込みが外部から中断されました");
      };

      reader.onerror = () => {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (isStale()) return;
        showError("ファイルの読み込み中にエラーが発生しました");
      };

      try {
        reader.readAsText(file, "utf-8");
      } catch {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (!isStale()) showError("ファイルの読み込みを開始できませんでした");
      }
    },
    [abortActiveReader, scopeKey, showError, stageJsonImport],
  );

  const handleConfirmExecute = useCallback(() => {
    const action = confirmAction;
    if (!action || disabledRef.current) return;
    if (executedConfirmActions.has(action)) return;
    executedConfirmActions.add(action);
    setConfirmAction(null);

    if (action.kind === "import_pack") {
      if (lockedRef.current) {
        showError("保護状態のため読み込みを確定できません");
        return;
      }
      const res = commitCstParams(scopeKey, action.params);
      if (!res.ok) {
        showError(res.error ?? "設定の反映に失敗しました");
        return;
      }
      showInfo("JSON 設定パックを反映しました");
      return;
    }

    if (action.kind === "clear_quarantine") {
      const res = clearCstScopeQuarantine(scopeKey);
      if (!res.ok) {
        showError(res.error ?? "隔離解除に失敗しました");
        return;
      }
      showInfo("このクリップの隔離を解除し、既定設定へ復帰しました");
      return;
    }

    const res = clearCstTopLevelCorruption();
    if (!res.ok) {
      showError(res.error ?? "破損データの初期化解除に失敗しました");
      return;
    }
    showInfo("破損データを初期化し、通常保存を再開しました");
  }, [confirmAction, scopeKey, showError, showInfo]);

  // Aggregate single role="alert" vs exclusive role="status"
  const effectiveAlertMessage = alertError ?? snapshot.recoveryNotice;
  const effectiveStatusMessage = effectiveAlertMessage ? null : statusNotice;

  // Gamma curve SVG geometry
  const curveSvgW = 220;
  const curveSvgH = 128;
  const curvePadL = 22;
  const curvePadT = 10;
  const curvePlotW = curveSvgW - curvePadL - 10;
  const curvePlotH = curveSvgH - curvePadT - 18;
  const curvePolyline = curvePoints
    .map(
      (pt) =>
        `${(curvePadL + pt.inputCode * curvePlotW).toFixed(1)},${(curvePadT + (1 - pt.outputCode) * curvePlotH).toFixed(1)}`,
    )
    .join(" ");
  const midInX = (
    curvePadL +
    clampFinite(metrics.middleGrayInputCode, 0, 1, 0) * curvePlotW
  ).toFixed(1);
  const midOutY = (
    curvePadT +
    (1 - clampFinite(metrics.middleGrayOutputCode, 0, 1, 0)) * curvePlotH
  ).toFixed(1);

  // CIE 1931 xy triangle SVG geometry
  const cieSize = 112;
  const cieX0 = 14;
  const cieY0 = 8;
  const inPoly = getCiePolygonPointsForBox(
    CST_GAMUT_SPECS[params.inputGamut],
    cieX0,
    cieY0,
    cieSize,
  );
  const workPoly = getCiePolygonPointsForBox(
    CST_GAMUT_SPECS[params.workingGamut],
    cieX0,
    cieY0,
    cieSize,
  );
  const outPoly = getCiePolygonPointsForBox(
    CST_GAMUT_SPECS[params.outputGamut],
    cieX0,
    cieY0,
    cieSize,
  );

  const controlsDisabled = disabled || lockedScope;

  return (
    <div
      data-testid="color-space-transform-panel"
      className="mt-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[10px] text-[var(--text-primary)]"
    >
      {/* Header Toggle Button (NEVER wrapped in <details> so alerts/recovery stay visible while collapsed) */}
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={bodyId}
        data-testid="color-space-transform-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        onKeyDown={(e) => guardButtonKeyDown(e, false)}
        className="flex w-full items-center justify-between gap-1.5 rounded-[3px] bg-[var(--bg-surface)] px-2 py-1.5 text-left text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] focus:outline-none focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
      >
        <span className="flex min-w-0 items-center gap-1 break-words">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <span className="break-words">色空間変換スタジオ (CST)</span>
        </span>
        <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--tone-cyan-fg)]">
          {CST_GAMUT_SPECS[params.inputGamut].shortLabel}→
          {CST_GAMUT_SPECS[params.outputGamut].shortLabel}
        </span>
      </button>

      {/* Single Exclusive Alert / Status Region — ALWAYS VISIBLE even when collapsed */}
      {effectiveAlertMessage ? (
        <div
          role="alert"
          data-testid="cst-alert"
          className="mx-1.5 mb-1.5 flex flex-col gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1.5 text-[10px] leading-snug text-[var(--btn-danger-fg)] break-words"
        >
          <div className="flex items-start gap-1">
            {snapshot.readOnlyCacheCorrupted || snapshot.quarantined ? (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span className="min-w-0 flex-1 break-words">{effectiveAlertMessage}</span>
          </div>
          {(snapshot.readOnlyCacheCorrupted || snapshot.quarantined) && (
            <button
              type="button"
              disabled={disabled}
              data-testid="cst-clear-protection-btn"
              onClick={(e) =>
                handleButtonClickGuard(e, disabled, () => {
                  setConfirmAction(
                    snapshot.readOnlyCacheCorrupted
                      ? {
                          kind: "clear_top_corruption",
                          summary: "破損した全体保存データを初期化し、通常保存を再開します。",
                        }
                      : {
                          kind: "clear_quarantine",
                          summary: "このクリップの隔離状態を解除し、既定設定へ戻します。",
                        },
                  );
                })
              }
              onKeyDown={(e) => guardButtonKeyDown(e, disabled)}
              className={`self-start rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--bg-hover)] ${CST_DISABLED_BTN_CLASS}`}
            >
              {snapshot.readOnlyCacheCorrupted
                ? "破損データを初期化解除"
                : "このクリップの隔離を解除"}
            </button>
          )}
        </div>
      ) : (
        effectiveStatusMessage && (
          <div
            role="status"
            aria-live="polite"
            data-testid="cst-status"
            className="mx-1.5 mb-1.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-1 text-[10px] leading-snug text-[var(--tone-emerald-fg)] break-words"
          >
            {effectiveStatusMessage}
          </div>
        )
      )}

      {/* Confirmation Modal — recovery modal stays visible even when collapsed */}
      {confirmAction && (expanded || confirmAction.kind !== "import_pack") && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="cst-confirm-modal"
          className="mx-1.5 mb-1.5 space-y-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-popover)] p-2 text-[10px] text-[var(--text-primary)]"
        >
          <div className="font-semibold break-words">
            {confirmAction.kind === "import_pack"
              ? "JSON 設定パックを反映しますか？"
              : confirmAction.kind === "clear_quarantine"
                ? "このクリップの隔離を解除しますか？"
                : "破損保存データを初期化しますか？"}
          </div>
          <div className="text-[10px] text-[var(--text-secondary)] break-words">
            {confirmAction.summary}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1">
            <button
              type="button"
              data-testid="cst-confirm-cancel"
              onClick={() => setConfirmAction(null)}
              onKeyDown={(e) => guardButtonKeyDown(e, false)}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="cst-confirm-ok"
              onClick={(e) => handleButtonClickGuard(e, disabled, handleConfirmExecute)}
              onKeyDown={(e) => guardButtonKeyDown(e, disabled)}
              className={`rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${CST_DISABLED_BTN_CLASS}`}
            >
              確定する
            </button>
          </div>
        </div>
      )}

      {/* Expanded Studio Body */}
      {expanded && (
        <div
          id={bodyId}
          data-testid="color-space-transform-body"
          className="space-y-2 border-t border-[var(--border-subtle)] p-1.5"
        >
          {/* Preview Assumption Label + Undo / Redo */}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span
              data-testid="cst-preview-notice"
              className="min-w-0 flex-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-amber-fg)] break-words"
            >
              {CST_PREVIEW_NOTICE}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label="色空間変換を元に戻す"
                data-testid="cst-undo-btn"
                disabled={controlsDisabled || !snapshot.canUndo}
                onClick={(e) =>
                  handleButtonClickGuard(e, controlsDisabled || !snapshot.canUndo, handleUndo)
                }
                onKeyDown={(e) => guardButtonKeyDown(e, controlsDisabled || !snapshot.canUndo)}
                className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${CST_DISABLED_BTN_CLASS}`}
              >
                <Undo2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label="色空間変換をやり直す"
                data-testid="cst-redo-btn"
                disabled={controlsDisabled || !snapshot.canRedo}
                onClick={(e) =>
                  handleButtonClickGuard(e, controlsDisabled || !snapshot.canRedo, handleRedo)
                }
                onKeyDown={(e) => guardButtonKeyDown(e, controlsDisabled || !snapshot.canRedo)}
                className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${CST_DISABLED_BTN_CLASS}`}
              >
                <Redo2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label="既定設定へリセット"
                data-testid="cst-reset-btn"
                disabled={controlsDisabled}
                onClick={(e) =>
                  handleButtonClickGuard(e, controlsDisabled, () => {
                    commitPatch(
                      { ...CST_PRESETS[0].params },
                      "既定の ARRI LogC3→Rec.709 標準へ戻しました",
                    );
                  })
                }
                onKeyDown={(e) => guardButtonKeyDown(e, controlsDisabled)}
                className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${CST_DISABLED_BTN_CLASS}`}
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          </div>

          {/* 6 Curated Workflow Presets */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="flex items-center gap-1 font-medium">
                <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                <span>現場定番ワークフロー見本</span>
              </span>
              <span
                data-testid="cst-active-preset-badge"
                className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
              >
                {activePresetId ? "見本適用中" : "カスタム"}
              </span>
            </div>
            <div data-testid="cst-presets-grid" className="grid grid-cols-1 gap-1">
              {CST_PRESETS.map((preset) => {
                const isActive = activePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`cst-preset-${preset.id}`}
                    aria-pressed={isActive}
                    disabled={controlsDisabled}
                    onClick={(e) =>
                      handleButtonClickGuard(e, controlsDisabled, () => {
                        commitPatch({ ...preset.params }, `見本「${preset.title}」を適用しました`);
                      })
                    }
                    onKeyDown={(e) => guardButtonKeyDown(e, controlsDisabled)}
                    className={`flex w-full flex-col items-start gap-0.5 rounded-[2px] border px-2 py-1 text-left text-[10px] transition-colors ${CST_DISABLED_BTN_CLASS} ${
                      isActive
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="font-semibold break-words">{preset.title}</span>
                    <span className="text-[10px] text-[var(--text-muted)] break-words">
                      {preset.summary}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Label Input */}
          <div className="space-y-0.5">
            <label htmlFor={labelId} className="block text-[10px] text-[var(--text-secondary)]">
              設定ラベル
            </label>
            <input
              id={labelId}
              type="text"
              data-testid="cst-label-input"
              aria-invalid={invalidField === "label" ? "true" : undefined}
              disabled={controlsDisabled}
              value={labelDraft}
              onChange={(e) => handleLabelChange(e.target.value)}
              placeholder="例: Aカメラ屋外 LogC3 標準"
              className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${
                invalidField === "label"
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)]"
              } ${CST_DISABLED_BTN_CLASS}`}
            />
          </div>

          {/* Input / Working / Output Color Space & Gamma Selectors */}
          <div className="grid grid-cols-1 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="space-y-0.5">
              <label
                htmlFor={inputGamutId}
                className="block text-[10px] text-[var(--text-secondary)]"
              >
                入力色域
              </label>
              <select
                id={inputGamutId}
                data-testid="cst-input-gamut"
                disabled={controlsDisabled}
                value={params.inputGamut}
                onChange={(e) => commitPatch({ inputGamut: e.target.value as CstGamut })}
                className="h-[24px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                {CST_GAMUTS.map((g) => (
                  <option key={g} value={g}>
                    {CST_GAMUT_SPECS[g].label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-0.5">
              <label
                htmlFor={inputGammaId}
                className="block text-[10px] text-[var(--text-secondary)]"
              >
                入力ガンマ（11種）
              </label>
              <select
                id={inputGammaId}
                data-testid="cst-input-gamma"
                disabled={controlsDisabled}
                value={params.inputGamma}
                onChange={(e) => commitPatch({ inputGamma: e.target.value as CstInputGamma })}
                className="h-[24px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                {CST_INPUT_GAMMAS.map((gm) => (
                  <option key={gm} value={gm}>
                    {CST_INPUT_GAMMA_LABELS[gm]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-0.5">
              <label
                htmlFor={workingGamutId}
                className="block text-[10px] text-[var(--text-secondary)]"
              >
                作業色域（内部リニア固定）
              </label>
              <select
                id={workingGamutId}
                data-testid="cst-working-gamut"
                disabled={controlsDisabled}
                value={params.workingGamut}
                onChange={(e) => commitPatch({ workingGamut: e.target.value as CstGamut })}
                className="h-[24px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                {CST_GAMUTS.map((g) => (
                  <option key={g} value={g}>
                    {CST_GAMUT_SPECS[g].label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-0.5">
              <label
                htmlFor={outputGamutId}
                className="block text-[10px] text-[var(--text-secondary)]"
              >
                出力色域
              </label>
              <select
                id={outputGamutId}
                data-testid="cst-output-gamut"
                disabled={controlsDisabled}
                value={params.outputGamut}
                onChange={(e) => commitPatch({ outputGamut: e.target.value as CstGamut })}
                className="h-[24px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                {CST_GAMUTS.map((g) => (
                  <option key={g} value={g}>
                    {CST_GAMUT_SPECS[g].label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-0.5">
              <label
                htmlFor={outputGammaId}
                className="block text-[10px] text-[var(--text-secondary)]"
              >
                出力ガンマ（6種）
              </label>
              <select
                id={outputGammaId}
                data-testid="cst-output-gamma"
                disabled={controlsDisabled}
                value={params.outputGamma}
                onChange={(e) => commitPatch({ outputGamma: e.target.value as CstOutputGamma })}
                className="h-[24px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                {CST_OUTPUT_GAMMAS.map((gm) => (
                  <option key={gm} value={gm}>
                    {CST_OUTPUT_GAMMA_LABELS[gm]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Tone Mapping, Gamut Compression & Grade Numeric Controls */}
          <div className="grid grid-cols-1 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="space-y-0.5">
              <label htmlFor={toneMapId} className="block text-[10px] text-[var(--text-secondary)]">
                トーンマッピング
              </label>
              <select
                id={toneMapId}
                data-testid="cst-tone-mapping"
                disabled={controlsDisabled}
                value={params.toneMapping}
                onChange={(e) => commitPatch({ toneMapping: e.target.value as CstToneMapping })}
                className="h-[24px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                {CST_TONE_MAPPINGS.map((tm) => (
                  <option key={tm} value={tm}>
                    {CST_TONE_MAPPING_LABELS[tm]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-0.5">
              <label
                htmlFor={gamutCompId}
                className="block text-[10px] text-[var(--text-secondary)]"
              >
                色域圧縮
              </label>
              <select
                id={gamutCompId}
                data-testid="cst-gamut-compression"
                disabled={controlsDisabled}
                value={params.gamutCompression}
                onChange={(e) =>
                  commitPatch({ gamutCompression: e.target.value as CstGamutCompression })
                }
                className="h-[24px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                {CST_GAMUT_COMPRESSIONS.map((gc) => (
                  <option key={gc} value={gc}>
                    {CST_GAMUT_COMPRESSION_LABELS[gc]}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-0.5">
                <label htmlFor={peakId} className="block text-[10px] text-[var(--text-secondary)]">
                  ピーク輝度 (nits)
                </label>
                <input
                  id={peakId}
                  type="text"
                  inputMode="decimal"
                  data-testid="cst-peak-nits"
                  aria-invalid={invalidField === "peak" ? "true" : undefined}
                  disabled={controlsDisabled}
                  value={peakDraft}
                  onChange={(e) => {
                    setPeakDraft(e.target.value);
                    commitNumericField(
                      "peak",
                      e.target.value,
                      100,
                      10000,
                      "ピーク輝度",
                      "peakNits",
                    );
                  }}
                  onBlur={() => {
                    setPeakDraft(String(params.peakNits));
                    if (invalidField === "peak") {
                      setInvalidField(null);
                      setAlertError(null);
                    }
                  }}
                  className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-panel)] px-1.5 font-mono text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none ${
                    invalidField === "peak"
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)]"
                  } ${CST_DISABLED_BTN_CLASS}`}
                />
              </div>

              <div className="space-y-0.5">
                <label htmlFor={evId} className="block text-[10px] text-[var(--text-secondary)]">
                  露出 (EV)
                </label>
                <input
                  id={evId}
                  type="text"
                  inputMode="decimal"
                  data-testid="cst-exposure-ev"
                  aria-invalid={invalidField === "ev" ? "true" : undefined}
                  disabled={controlsDisabled}
                  value={evDraft}
                  onChange={(e) => {
                    setEvDraft(e.target.value);
                    commitNumericField("ev", e.target.value, -4, 4, "露出 (EV)", "exposureEv");
                  }}
                  onBlur={() => {
                    setEvDraft(String(params.exposureEv));
                    if (invalidField === "ev") {
                      setInvalidField(null);
                      setAlertError(null);
                    }
                  }}
                  className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-panel)] px-1.5 font-mono text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none ${
                    invalidField === "ev"
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)]"
                  } ${CST_DISABLED_BTN_CLASS}`}
                />
              </div>

              <div className="space-y-0.5">
                <label htmlFor={tempId} className="block text-[10px] text-[var(--text-secondary)]">
                  色温度シフト
                </label>
                <input
                  id={tempId}
                  type="text"
                  inputMode="decimal"
                  data-testid="cst-temp-shift"
                  aria-invalid={invalidField === "temp" ? "true" : undefined}
                  disabled={controlsDisabled}
                  value={tempDraft}
                  onChange={(e) => {
                    setTempDraft(e.target.value);
                    commitNumericField(
                      "temp",
                      e.target.value,
                      -100,
                      100,
                      "色温度シフト",
                      "temperatureShift",
                    );
                  }}
                  onBlur={() => {
                    setTempDraft(String(params.temperatureShift));
                    if (invalidField === "temp") {
                      setInvalidField(null);
                      setAlertError(null);
                    }
                  }}
                  className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-panel)] px-1.5 font-mono text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none ${
                    invalidField === "temp"
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)]"
                  } ${CST_DISABLED_BTN_CLASS}`}
                />
              </div>

              <div className="space-y-0.5">
                <label htmlFor={tintId} className="block text-[10px] text-[var(--text-secondary)]">
                  ティントシフト
                </label>
                <input
                  id={tintId}
                  type="text"
                  inputMode="decimal"
                  data-testid="cst-tint-shift"
                  aria-invalid={invalidField === "tint" ? "true" : undefined}
                  disabled={controlsDisabled}
                  value={tintDraft}
                  onChange={(e) => {
                    setTintDraft(e.target.value);
                    commitNumericField(
                      "tint",
                      e.target.value,
                      -100,
                      100,
                      "ティントシフト",
                      "tintShift",
                    );
                  }}
                  onBlur={() => {
                    setTintDraft(String(params.tintShift));
                    if (invalidField === "tint") {
                      setInvalidField(null);
                      setAlertError(null);
                    }
                  }}
                  className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-panel)] px-1.5 font-mono text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none ${
                    invalidField === "tint"
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)]"
                  } ${CST_DISABLED_BTN_CLASS}`}
                />
              </div>
            </div>
          </div>

          {/* Real-time Metrics Cards */}
          <div
            data-testid="cst-metrics-grid"
            className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="text-[10px] text-[var(--text-muted)]">18% グレー</div>
              <div
                data-testid="cst-metric-midgray"
                className="font-mono text-[10px] font-semibold text-[var(--text-primary)] tabular-nums break-words"
              >
                {formatFiniteOrDash(metrics.middleGrayInputCode, 3)}→
                {formatFiniteOrDash(metrics.middleGrayOutputCode, 3)}
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="text-[10px] text-[var(--text-muted)]">ダイナミックレンジ</div>
              <div
                data-testid="cst-metric-dr"
                className="font-mono text-[10px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatFiniteOrDash(metrics.dynamicRangeStops, 2)} stops
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="text-[10px] text-[var(--text-muted)]">ハイライト余裕</div>
              <div
                data-testid="cst-metric-headroom"
                className="font-mono text-[10px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatFiniteOrDash(metrics.highlightRolloffHeadroomPct, 1)}%
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="text-[10px] text-[var(--text-muted)]">色域面積比(入/出)</div>
              <div
                data-testid="cst-metric-coverage"
                className="font-mono text-[10px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatFiniteOrDash(metrics.gamutCoverageRatioPct, 1)}%
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="text-[10px] text-[var(--text-muted)]">色域外(前/後)</div>
              <div
                data-testid="cst-metric-clip"
                className="font-mono text-[10px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatFiniteOrDash(metrics.outOfGamutClipRatePct, 1)}% /{" "}
                {formatFiniteOrDash(metrics.postCompressClipRatePct, 1)}%
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="text-[10px] text-[var(--text-muted)]">彩度保持率</div>
              <div
                data-testid="cst-metric-sat"
                className="font-mono text-[10px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatFiniteOrDash(metrics.maxSaturationRetentionPct, 1)}%
              </div>
            </div>
          </div>

          {/* Live Transfer Curve SVG */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>入出力ガンマ曲線</span>
              {metrics.usesBradfordAdaptation && (
                <span className="rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1 text-[10px] text-[var(--tone-purple-fg)]">
                  Bradford 色順応
                </span>
              )}
            </div>
            <svg
              data-testid="cst-gamma-curve-svg"
              viewBox={`0 0 ${curveSvgW} ${curveSvgH}`}
              role="img"
              aria-label="入出力ガンマ伝達曲線図"
              className="block h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
            >
              <line
                x1={curvePadL}
                y1={curvePadT + curvePlotH}
                x2={curvePadL + curvePlotW}
                y2={curvePadT}
                stroke="var(--border-default)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <line
                x1={midInX}
                y1={curvePadT}
                x2={midInX}
                y2={curvePadT + curvePlotH}
                stroke="var(--status-warn)"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
              <line
                x1={curvePadL}
                y1={midOutY}
                x2={curvePadL + curvePlotW}
                y2={midOutY}
                stroke="var(--status-warn)"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
              <polyline
                fill="none"
                stroke="var(--accent-focus)"
                strokeWidth="2"
                points={curvePolyline}
              />
              <circle
                cx={midInX}
                cy={midOutY}
                r="3.5"
                fill="var(--status-warn)"
                stroke="var(--bg-panel)"
                strokeWidth="1"
              />
            </svg>
          </div>

          {/* Live CIE 1931 xy Gamut Triangle Comparison SVG */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>CIE 1931 xy 色域比較</span>
              <span className="flex items-center gap-1.5 font-mono text-[10px]">
                <span className="text-[var(--tone-cyan-fg)]">入</span>
                <span className="text-[var(--status-warn)]">作</span>
                <span className="text-[var(--status-ok)]">出</span>
              </span>
            </div>
            <svg
              data-testid="cst-cie-triangle-svg"
              viewBox="0 0 140 128"
              role="img"
              aria-label="CIE 1931 xy 入力・作業・出力色域三角形比較図"
              className="block h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
            >
              <rect
                x={cieX0}
                y={cieY0}
                width={cieSize}
                height={cieSize}
                fill="var(--bg-canvas)"
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              <polygon points={inPoly} fill="none" stroke="var(--tone-cyan-fg)" strokeWidth="2" />
              <polygon
                points={workPoly}
                fill="none"
                stroke="var(--status-warn)"
                strokeWidth="1.5"
                strokeDasharray="3 2"
              />
              <polygon points={outPoly} fill="none" stroke="var(--status-ok)" strokeWidth="2" />
            </svg>
          </div>

          {/* 5 Format Export Buttons */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              書き出し（5 形式）
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="cst-export-cube"
                onClick={(e) => handleButtonClickGuard(e, disabled, () => handleExportFile("cube"))}
                onKeyDown={(e) => guardButtonKeyDown(e, disabled)}
                className={`col-span-2 flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${CST_DISABLED_BTN_CLASS}`}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>3D LUT (.cube 17³)</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="cst-export-json"
                onClick={(e) => handleButtonClickGuard(e, disabled, () => handleExportFile("json"))}
                onKeyDown={(e) => guardButtonKeyDown(e, disabled)}
                className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${CST_DISABLED_BTN_CLASS}`}
              >
                <FileJson className="h-3 w-3 shrink-0" />
                <span>JSON</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="cst-export-csv"
                onClick={(e) => handleButtonClickGuard(e, disabled, () => handleExportFile("csv"))}
                onKeyDown={(e) => guardButtonKeyDown(e, disabled)}
                className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${CST_DISABLED_BTN_CLASS}`}
              >
                <FileSpreadsheet className="h-3 w-3 shrink-0" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="cst-export-md"
                onClick={(e) => handleButtonClickGuard(e, disabled, () => handleExportFile("md"))}
                onKeyDown={(e) => guardButtonKeyDown(e, disabled)}
                className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${CST_DISABLED_BTN_CLASS}`}
              >
                <FileText className="h-3 w-3 shrink-0" />
                <span>Markdown</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="cst-export-svg"
                onClick={(e) => handleButtonClickGuard(e, disabled, () => handleExportFile("svg"))}
                onKeyDown={(e) => guardButtonKeyDown(e, disabled)}
                className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${CST_DISABLED_BTN_CLASS}`}
              >
                <FileCode2 className="h-3 w-3 shrink-0" />
                <span>SVG 図表</span>
              </button>
            </div>
          </div>

          {/* JSON Import Area */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="flex items-center justify-between gap-1">
              <label
                htmlFor={jsonDraftId}
                className="text-[10px] font-medium text-[var(--text-secondary)]"
              >
                JSON 設定パック読込
              </label>
              <button
                type="button"
                disabled={controlsDisabled}
                data-testid="cst-import-file-btn"
                onClick={(e) =>
                  handleButtonClickGuard(e, controlsDisabled, () => {
                    fileInputRef.current?.click();
                  })
                }
                onKeyDown={(e) => guardButtonKeyDown(e, controlsDisabled)}
                className={`flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${CST_DISABLED_BTN_CLASS}`}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>ファイル選択</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                data-testid="cst-import-file-input"
                aria-label="色空間変換 JSON ファイルを選択"
                className="hidden"
                onChange={handleImportFileChange}
              />
            </div>
            <textarea
              id={jsonDraftId}
              data-testid="cst-json-textarea"
              rows={3}
              disabled={controlsDisabled}
              value={jsonDraft}
              onChange={(e) => setJsonDraft(e.target.value)}
              placeholder="書き出した JSON を貼り付けて「検証して読込」を押してください"
              className={`w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${CST_DISABLED_BTN_CLASS}`}
            />
            <button
              type="button"
              disabled={controlsDisabled || jsonDraft.trim().length === 0}
              data-testid="cst-import-apply-btn"
              onClick={(e) =>
                handleButtonClickGuard(e, controlsDisabled || jsonDraft.trim().length === 0, () =>
                  stageJsonImport(jsonDraft),
                )
              }
              onKeyDown={(e) =>
                guardButtonKeyDown(e, controlsDisabled || jsonDraft.trim().length === 0)
              }
              className={`flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${CST_DISABLED_BTN_CLASS}`}
            >
              <Upload className="h-3 w-3 shrink-0" />
              <span>検証して読込</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
