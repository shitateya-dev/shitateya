import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Gauge,
  Redo2,
  RotateCcw,
  ShieldAlert,
  Undo2,
  Upload,
  XCircle,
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
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  clampFinite,
  DBB_ALLOWED_FPS,
  DBB_AUDIO_CODECS,
  DBB_BIT_DEPTHS,
  DBB_BPP_FAIL_THRESHOLD,
  DBB_BPP_WARN_THRESHOLD,
  DBB_CODEC_LABELS,
  DBB_CODECS,
  DBB_COLOR_TRANSFER_LABELS,
  DBB_COLOR_TRANSFERS,
  DBB_CONTAINERS,
  DBB_EPS,
  DBB_MAX_PACK_BYTES,
  DBB_NUMERIC_BOUNDS,
  DBB_PROFILES,
  DBB_SAMPLE_DEFINITIONS,
  type DbbAudioCodec,
  type DbbBitDepth,
  type DbbCodec,
  type DbbColorTransfer,
  type DbbContainer,
  type DbbFps,
  type DbbNumericField,
  type DbbOverallStatus,
  type DbbProfileId,
  type DbbSampleId,
  evaluateDeliveryBitrateBudget,
  exportDeliveryBitrateBudgetCsv,
  exportDeliveryBitrateBudgetJson,
  exportDeliveryBitrateBudgetMarkdown,
  exportDeliveryBudgetComparisonSvg,
  exportDeliveryQualityLoudnessSvg,
  safeSvgNumber,
  validateDbbLabel,
  validateDbbNumericField,
} from "./deliveryBitrateBudgetEngine";
import {
  deliveryBitrateBudgetActions,
  useDeliveryBitrateBudgetProject,
} from "./deliveryBitrateBudgetStore";

export interface DeliveryBitrateBudgetStudioPanelProps {
  projectId?: string;
  disabled?: boolean;
  defaultOpen?: boolean;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const textEncoder = new TextEncoder();

type ConfirmAction =
  | { readonly kind: "reset" }
  | { readonly kind: "clear_quarantine"; readonly isTopLevel: boolean }
  | { readonly kind: "import_json"; readonly rawJson: string; readonly sourceLabel: string };

function statusLabelJa(status: DbbOverallStatus): string {
  if (status === "pass") return "合格";
  if (status === "warn") return "要確認";
  return "不合格";
}

function statusBadgeClass(status: DbbOverallStatus): string {
  if (status === "pass") {
    return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
  }
  if (status === "warn") {
    return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
  }
  return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
}

function isSafeBlobUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  if (!url.startsWith("blob:") || url.length <= 5 || /\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

export function DeliveryBitrateBudgetStudioPanel({
  projectId,
  disabled = false,
  defaultOpen = false,
}: DeliveryBitrateBudgetStudioPanelProps) {
  const uid = useId();
  const bodyId = `${uid}-body`;
  const labelInputId = `${uid}-label`;
  const labelErrId = `${uid}-label-err`;
  const confirmTitleId = `${uid}-confirm-title`;
  const fileInputId = `${uid}-file`;

  const snapshot = useDeliveryBitrateBudgetProject(projectId);
  const config = snapshot.config;

  const [open, setOpen] = useState(defaultOpen);
  const [labelDraft, setLabelDraft] = useState(config.label);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [numDrafts, setNumDrafts] = useState<Record<DbbNumericField, string>>(() => ({
    width: String(config.width),
    height: String(config.height),
    durationSec: String(config.durationSec),
    videoBitrateKbps: String(config.videoBitrateKbps),
    audioBitrateKbps: String(config.audioBitrateKbps),
    gopFrames: String(config.gopFrames),
    integratedLufs: String(config.integratedLufs),
    truePeakDbtp: String(config.truePeakDbtp),
    customMaxFileSizeMiB:
      config.customMaxFileSizeMiB === null ? "" : String(config.customMaxFileSizeMiB),
  }));
  const [numErrors, setNumErrors] = useState<Partial<Record<DbbNumericField, string>>>({});
  const [jsonText, setJsonText] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmAction | null>(null);

  const prevScopeRef = useRef(snapshot.scopeKey);
  const latestScopeRef = useRef(snapshot.scopeKey);
  const latestProjectIdRef = useRef(projectId);
  const confirmTokensRef = useRef<WeakSet<ConfirmAction>>(new WeakSet());
  const readerRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const selfAbortedReadersRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const blockedKeyTargetRef = useRef<EventTarget | null>(null);
  const pendingUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  latestScopeRef.current = snapshot.scopeKey;
  latestProjectIdRef.current = projectId;

  const isQuarantineLocked = snapshot.quarantined || snapshot.storageCorrupted;
  const isActionLocked = disabled || isQuarantineLocked;

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const active = readerRef.current;
    if (active) {
      selfAbortedReadersRef.current.add(active);
      readerRef.current = null;
      try {
        active.abort();
      } catch {
        // Ignore abort on finalized reader
      }
    }
  }, []);

  const cleanupResources = useCallback(() => {
    abortActiveReader();
    for (const timer of pendingTimersRef.current) {
      clearTimeout(timer);
    }
    pendingTimersRef.current.clear();
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      for (const url of pendingUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore teardown revoke errors
        }
      }
    }
    pendingUrlsRef.current.clear();
  }, [abortActiveReader]);

  useEffect(() => {
    return () => {
      cleanupResources();
    };
  }, [cleanupResources]);

  useEffect(() => {
    if (disabled || isQuarantineLocked) {
      abortActiveReader();
    }
  }, [disabled, isQuarantineLocked, abortActiveReader]);

  useEffect(() => {
    if (prevScopeRef.current !== snapshot.scopeKey) {
      prevScopeRef.current = snapshot.scopeKey;
      abortActiveReader();
      setConfirmState(null);
      setLocalError(null);
      setFeedback(null);
      setLabelError(null);
      setNumErrors({});
      setJsonText("");
    }
    setLabelDraft(config.label);
    setLabelError(null);
    setNumErrors({});
    setNumDrafts({
      width: String(config.width),
      height: String(config.height),
      durationSec: String(config.durationSec),
      videoBitrateKbps: String(config.videoBitrateKbps),
      audioBitrateKbps: String(config.audioBitrateKbps),
      gopFrames: String(config.gopFrames),
      integratedLufs: String(config.integratedLufs),
      truePeakDbtp: String(config.truePeakDbtp),
      customMaxFileSizeMiB:
        config.customMaxFileSizeMiB === null ? "" : String(config.customMaxFileSizeMiB),
    });
  }, [snapshot.scopeKey, config, abortActiveReader]);

  // Register LIFO Escape handler ONLY while confirmation modal is open (zero window keydown listener)
  useEffect(() => {
    if (!confirmState) return;
    return registerModalEscapeHandler(() => {
      setConfirmState(null);
    });
  }, [confirmState]);

  const evaluation = useMemo(() => evaluateDeliveryBitrateBudget(config), [config]);

  const clearBlockedKeyTarget = useCallback((target: EventTarget | null) => {
    if (blockedKeyTargetRef.current === target) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const handleControlKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLButtonElement | HTMLSelectElement>, locked = false) => {
      if (isImeComposingKeyEvent(e) || e.repeat || e.altKey || e.ctrlKey || e.metaKey || locked) {
        // Do NOT call preventDefault() so IME / OS shortcuts stay unobstructed; block click/change instead
        blockedKeyTargetRef.current = e.currentTarget;
        return;
      }
      clearBlockedKeyTarget(e.currentTarget);
    },
    [clearBlockedKeyTarget],
  );

  const consumeBlockedKeyClick = useCallback((target: EventTarget | null): boolean => {
    if (blockedKeyTargetRef.current === target) {
      blockedKeyTargetRef.current = null;
      return true;
    }
    return false;
  }, []);

  const showError = useCallback((msg: string) => {
    setFeedback(null);
    setLocalError(msg);
  }, []);

  const showErrorPreserveExisting = useCallback((msg: string) => {
    setFeedback(null);
    setLocalError((prev) => prev ?? msg);
  }, []);

  const showInfo = useCallback((msg: string) => {
    setLocalError(null);
    setFeedback(msg);
  }, []);

  const applyResult = useCallback(
    (res: { readonly ok: boolean; readonly error?: string }, okMsg: string): boolean => {
      if (!res.ok) {
        showError(res.error ?? "操作を完了できませんでした。");
        return false;
      }
      showInfo(okMsg);
      return true;
    },
    [showError, showInfo],
  );

  const handleToggleOpen = () => {
    if (disabled) return;
    setOpen((prev) => {
      const next = !prev;
      if (!next) {
        abortActiveReader();
        setConfirmState(null);
      }
      return next;
    });
  };

  const handleSelectProfile = (profileId: DbbProfileId) => {
    if (isActionLocked) return;
    const res = deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
      ...prev,
      profileId,
      sampleId: "custom",
    }));
    const meta = DBB_PROFILES.find((p) => p.id === profileId);
    applyResult(res, `納品先規格を「${meta?.shortLabel ?? profileId}」に切り替えました。`);
  };

  const handleSelectSample = (sampleId: DbbSampleId) => {
    if (isActionLocked) return;
    const res = deliveryBitrateBudgetActions.applySample(projectId, sampleId);
    const meta = DBB_SAMPLE_DEFINITIONS.find((s) => s.id === sampleId);
    applyResult(res, `納品見本「${meta?.label ?? sampleId}」を読み込みました。`);
  };

  const handleCommitLabel = () => {
    if (isActionLocked) return;
    const valid = validateDbbLabel(labelDraft);
    if (!valid.ok) {
      setLabelError(valid.error);
      showError(valid.error);
      return;
    }
    setLabelError(null);
    const res = deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
      ...prev,
      label: valid.value,
      sampleId: "custom",
    }));
    applyResult(res, "納品仕様ラベルを更新しました。");
  };

  const handleCommitNumeric = (field: DbbNumericField, rawStr: string) => {
    if (isActionLocked) return;
    if (field === "customMaxFileSizeMiB" && rawStr.trim() === "") {
      setNumErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
      const res = deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
        ...prev,
        sampleId: "custom",
        customMaxFileSizeMiB: null,
      }));
      applyResult(res, "カスタム容量上限を解除しました。");
      return;
    }
    const parsed = rawStr.trim() === "" ? Number.NaN : Number(rawStr);
    const valid = validateDbbNumericField(field, parsed);
    if (!valid.ok) {
      setNumErrors((prev) => ({ ...prev, [field]: valid.error }));
      showError(valid.error);
      return;
    }
    setNumErrors((prev) => {
      const next = { ...prev };
      delete next[field];
      return next;
    });
    const res = deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
      ...prev,
      sampleId: "custom",
      [field]: valid.value,
    }));
    applyResult(res, `${DBB_NUMERIC_BOUNDS[field].label} を更新しました。`);
  };

  const handleSelectChange = (
    e: ChangeEvent<HTMLSelectElement>,
    parseAndApply: (raw: string) => void,
  ) => {
    if (consumeBlockedKeyClick(e.currentTarget) || isActionLocked) return;
    parseAndApply(e.target.value);
  };

  const handleUndo = () => {
    if (isActionLocked) return;
    applyResult(deliveryBitrateBudgetActions.undo(projectId), "1 つ前の設定へ戻しました。");
  };

  const handleRedo = () => {
    if (isActionLocked) return;
    applyResult(deliveryBitrateBudgetActions.redo(projectId), "設定をやり直しました。");
  };

  const triggerDownload = useCallback(
    (content: string, mime: string, filename: string, label: string) => {
      if (
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function" ||
        typeof document === "undefined"
      ) {
        showErrorPreserveExisting("この環境ではファイル書き出しを実行できません。");
        return;
      }
      let safeCreatedUrl: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      let scheduledRevoke = false;
      try {
        const blob = new Blob([content], { type: mime });
        const candidateUrl = URL.createObjectURL(blob);
        if (!isSafeBlobUrl(candidateUrl)) {
          // Do NOT revoke invalid URLs per 3-point blob safety contract
          throw new Error("不正なダウンロード URL が生成されました。");
        }
        safeCreatedUrl = candidateUrl;
        anchor = document.createElement("a");
        anchor.href = safeCreatedUrl;
        anchor.download = filename;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        const urlToRevoke = safeCreatedUrl;
        pendingUrlsRef.current.add(urlToRevoke);
        const timer = setTimeout(() => {
          pendingTimersRef.current.delete(timer);
          if (pendingUrlsRef.current.delete(urlToRevoke)) {
            try {
              URL.revokeObjectURL(urlToRevoke);
            } catch {
              // ignore
            }
          }
        }, 1_000);
        pendingTimersRef.current.add(timer);
        scheduledRevoke = true;
        showInfo(`${label}の書き出しを開始しました。`);
      } catch {
        showErrorPreserveExisting(`${label}の書き出しに失敗しました。`);
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // ignore
          }
        }
        if (safeCreatedUrl && !scheduledRevoke) {
          try {
            URL.revokeObjectURL(safeCreatedUrl);
          } catch {
            // ignore
          }
        }
      }
    },
    [showErrorPreserveExisting, showInfo],
  );

  const handleExportFormat = (fmt: "json" | "csv" | "md" | "svg_size" | "svg_quality") => {
    if (isActionLocked) return;
    if (fmt === "json") {
      const res = exportDeliveryBitrateBudgetJson(config);
      if (!res.ok) {
        showError(res.error);
        return;
      }
      setJsonText(res.value);
      triggerDownload(
        res.value,
        "application/json;charset=utf-8",
        "delivery-bitrate-budget.json",
        "JSON 納品エンコードパック",
      );
      return;
    }
    if (fmt === "csv") {
      const csv = exportDeliveryBitrateBudgetCsv(config, evaluation);
      triggerDownload(
        csv,
        "text/csv;charset=utf-8",
        "delivery-bitrate-budget.csv",
        "CSV ビットレート＆QC予算表",
      );
      return;
    }
    if (fmt === "md") {
      const md = exportDeliveryBitrateBudgetMarkdown(config, evaluation);
      triggerDownload(
        md,
        "text/markdown;charset=utf-8",
        "delivery-bitrate-budget.md",
        "Markdown 納品エンコード仕様書",
      );
      return;
    }
    if (fmt === "svg_size") {
      const svg = exportDeliveryBudgetComparisonSvg(config, evaluation);
      triggerDownload(
        svg,
        "image/svg+xml;charset=utf-8",
        "delivery-size-budget.svg",
        "SVG 容量上限比較図",
      );
      return;
    }
    const svg = exportDeliveryQualityLoudnessSvg(config, evaluation);
    triggerDownload(
      svg,
      "image/svg+xml;charset=utf-8",
      "delivery-bpp-loudness.svg",
      "SVG BPP・音量ゲージ図",
    );
  };

  const handleRequestImportText = () => {
    if (isActionLocked) return;
    if (jsonText.trim().length === 0) {
      showError("読み込む JSON テキストを入力してください。");
      return;
    }
    if (textEncoder.encode(jsonText).byteLength > DBB_MAX_PACK_BYTES) {
      showError("JSON テキストが上限（1 MiB）を超えています。");
      return;
    }
    setConfirmState({ kind: "import_json", rawJson: jsonText, sourceLabel: "貼り付け JSON" });
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    // Capture selectedFile & clear input BEFORE aborting any active FileReader
    const selectedFile = e.target.files?.[0] ?? null;
    e.target.value = "";
    abortActiveReader();
    if (!selectedFile || isActionLocked) return;

    if (selectedFile.size <= 0) {
      showError("空のファイル（0 バイト）は読み込めません。");
      return;
    }
    if (selectedFile.size > DBB_MAX_PACK_BYTES) {
      showError("ファイルサイズが上限（1 MiB）を超えています。");
      return;
    }
    if (typeof FileReader === "undefined") {
      showError("この環境ではファイル読み込みに対応していません。");
      return;
    }

    const gen = readerGenRef.current;
    const expectedProjectId = projectId;
    const expectedScopeKey = snapshot.scopeKey;
    const reader = new FileReader();
    readerRef.current = reader;

    reader.onload = () => {
      if (
        selfAbortedReadersRef.current.has(reader) ||
        gen !== readerGenRef.current ||
        latestProjectIdRef.current !== expectedProjectId ||
        latestScopeRef.current !== expectedScopeKey
      ) {
        return;
      }
      readerRef.current = null;
      if (typeof reader.result !== "string") {
        showError("ファイル内容を文字列として復号できませんでした。");
        return;
      }
      if (textEncoder.encode(reader.result).byteLength > DBB_MAX_PACK_BYTES) {
        showError("ファイル内容が上限（1 MiB）を超えています。");
        return;
      }
      setJsonText(reader.result);
      setConfirmState({
        kind: "import_json",
        rawJson: reader.result,
        sourceLabel: selectedFile.name || "選択ファイル",
      });
    };

    reader.onerror = () => {
      if (selfAbortedReadersRef.current.has(reader) || gen !== readerGenRef.current) return;
      readerRef.current = null;
      showError("ファイルの読み込みに失敗しました。");
    };

    reader.onabort = () => {
      if (selfAbortedReadersRef.current.has(reader)) return;
      if (gen === readerGenRef.current) {
        readerRef.current = null;
      }
    };

    try {
      reader.readAsText(selectedFile, "utf-8");
    } catch {
      readerRef.current = null;
      showError("ファイル読み込みを開始できませんでした。");
    }
  };

  const handleConfirmExecute = () => {
    const action = confirmState;
    if (!action || disabled) return;
    if (confirmTokensRef.current.has(action)) return;
    confirmTokensRef.current.add(action);
    setConfirmState(null);

    if (action.kind === "reset") {
      applyResult(
        deliveryBitrateBudgetActions.resetScope(projectId),
        "この作品の納品予算設定を初期状態へ戻しました。",
      );
      return;
    }
    if (action.kind === "clear_quarantine") {
      const res = action.isTopLevel
        ? deliveryBitrateBudgetActions.clearTopLevelCorruption(projectId)
        : deliveryBitrateBudgetActions.clearScopeQuarantine(projectId);
      applyResult(res, "隔離データを解除し、安全な初期状態で復旧しました。");
      return;
    }
    const res = deliveryBitrateBudgetActions.importPack(projectId, action.rawJson);
    applyResult(res, `${action.sourceLabel}から納品エンコード設定を取り込みました。`);
  };

  // Single exclusive alert message priority
  const quarantineBannerMsg = snapshot.storageCorrupted
    ? `保存領域（${[snapshot.mainCorrupted ? "通常" : null, snapshot.quarantineCorrupted ? "隔離" : null].filter(Boolean).join("・")}）の破損を検知し、元データを保護しています。`
    : snapshot.quarantined
      ? `この作品の設定は破損により隔離されています（${snapshot.quarantineReason ?? "詳細不明"}）。`
      : null;
  const activeAlertMsg = localError ?? quarantineBannerMsg ?? snapshot.lastError;

  // Derived SVG inline geometry (using CSS theme tokens — zero hardcoded hex)
  const cap = evaluation.effectiveMaxFileSizeMiB;
  const est = Number.isFinite(evaluation.estimatedFileSizeMiB)
    ? Math.max(0, evaluation.estimatedFileSizeMiB)
    : 0;
  const sizeAxisMax = Math.max(est * 1.15, cap !== null ? cap * 1.15 : 0, 1);
  const sBarW = 468;
  const sX = (mib: number) => safeSvgNumber(clampFinite((mib / sizeAxisMax) * sBarW, 0, sBarW, 0));

  const bppMax = Math.max(
    evaluation.profile.maxEfficientBpp * 1.15,
    evaluation.effectiveBpp * 1.1,
    0.25,
  );
  const bX = (v: number) => safeSvgNumber(16 + clampFinite((v / bppMax) * sBarW, 0, sBarW, 0));
  const lX = (v: number) => safeSvgNumber(16 + clampFinite(((v + 32) / 32) * sBarW, 0, sBarW, 0));
  const tpX = (v: number) => safeSvgNumber(16 + clampFinite(((v + 12) / 15) * sBarW, 0, sBarW, 0));

  const renderNumericInput = (
    field: DbbNumericField,
    step?: number,
    placeholder?: string,
    testId?: string,
  ) => {
    const meta = DBB_NUMERIC_BOUNDS[field];
    const inputId = `${uid}-${field}`;
    const errId = `${uid}-${field}-err`;
    const errMsg = numErrors[field];
    return (
      <div className="min-w-0 space-y-0.5">
        <label
          htmlFor={inputId}
          className="block truncate text-[10px] text-[var(--text-secondary)]"
        >
          {meta.label}
        </label>
        <input
          id={inputId}
          data-testid={testId ?? `dbb-input-${field}`}
          type="number"
          inputMode="decimal"
          min={meta.min}
          max={meta.max}
          step={step ?? (meta.integer ? 1 : "any")}
          placeholder={placeholder}
          disabled={isActionLocked}
          aria-invalid={errMsg ? true : undefined}
          aria-describedby={errMsg ? errId : undefined}
          value={numDrafts[field]}
          onChange={(e) => setNumDrafts((prev) => ({ ...prev, [field]: e.target.value }))}
          onBlur={() => handleCommitNumeric(field, numDrafts[field])}
          onKeyDown={(e) => {
            if (isImeComposingKeyEvent(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              handleCommitNumeric(field, numDrafts[field]);
            }
          }}
          className={`h-[26px] w-full rounded-[3px] border bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] tabular-nums ${
            errMsg ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
          } ${DISABLED_BTN_CLASS}`}
        />
        {errMsg && (
          <p id={errId} className="m-0 text-[10px] leading-tight text-[var(--btn-danger-fg)]">
            {errMsg}
          </p>
        )}
      </div>
    );
  };

  return (
    <div
      data-testid="delivery-bitrate-budget-panel"
      className="mt-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
    >
      {/* Header toggle button (non-<details> so alert banner & modal stay visible when collapsed) */}
      <button
        type="button"
        data-testid="delivery-bitrate-budget-toggle"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={bodyId}
        onKeyDown={(e) => handleControlKeyDown(e, disabled)}
        onKeyUp={(e) => clearBlockedKeyTarget(e.currentTarget)}
        onBlur={(e) => clearBlockedKeyTarget(e.currentTarget)}
        onPointerDown={(e) => clearBlockedKeyTarget(e.currentTarget)}
        onClick={(e) => {
          if (consumeBlockedKeyClick(e.currentTarget)) return;
          handleToggleOpen();
        }}
        className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Gauge className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">納品ビットレート・BPP・容量・音量予算スタジオ</span>
        </span>
        <span
          data-testid="dbb-header-status-badge"
          className={`inline-flex shrink-0 items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${statusBadgeClass(evaluation.overallStatus)}`}
        >
          {statusLabelJa(evaluation.overallStatus)} {est.toFixed(1)} MiB
        </span>
      </button>

      {/* Always-visible single exclusive alert banner (even when collapsed or parent disabled) */}
      {activeAlertMsg && (
        <div
          role="alert"
          data-testid="dbb-alert-banner"
          className="mx-2.5 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="flex min-w-0 flex-1 items-start gap-1.5">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{activeAlertMsg}</span>
          </span>
          {(snapshot.storageCorrupted || snapshot.quarantined) && (
            <button
              type="button"
              data-testid="dbb-clear-quarantine-btn"
              disabled={disabled}
              onKeyDown={(e) => handleControlKeyDown(e, disabled)}
              onKeyUp={(e) => clearBlockedKeyTarget(e.currentTarget)}
              onBlur={(e) => clearBlockedKeyTarget(e.currentTarget)}
              onPointerDown={(e) => clearBlockedKeyTarget(e.currentTarget)}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e.currentTarget) || disabled) return;
                setConfirmState({
                  kind: "clear_quarantine",
                  isTopLevel: snapshot.storageCorrupted,
                });
              }}
              className={`shrink-0 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              隔離を解除
            </button>
          )}
        </div>
      )}

      {/* Non-error status feedback */}
      {!activeAlertMsg && feedback && open && (
        <div
          role="status"
          data-testid="dbb-status-message"
          className="mx-2.5 mb-2 rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2.5 py-1 text-[10px] text-[var(--tone-blue-fg)]"
        >
          {feedback}
        </div>
      )}

      {/* Always-visible confirmation modal (stays outside collapse body) */}
      {confirmState && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={confirmTitleId}
          data-testid="dbb-confirm-dialog"
          className="mx-2.5 mb-2 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2.5"
        >
          <p
            id={confirmTitleId}
            className="m-0 text-[11px] font-semibold text-[var(--text-primary)]"
          >
            {confirmState.kind === "clear_quarantine"
              ? confirmState.isTopLevel
                ? "保存領域の破損隔離を解除して初期化しますか？"
                : "この作品の隔離状態を解除して初期設定に戻しますか？"
              : confirmState.kind === "reset"
                ? "この作品の納品予算設定を初期状態に戻しますか？"
                : `${confirmState.sourceLabel}の内容をこの作品へ取り込みますか？`}
          </p>
          <div className="mt-2 flex flex-wrap justify-end gap-1.5">
            <button
              type="button"
              data-testid="dbb-confirm-cancel-btn"
              onClick={() => setConfirmState(null)}
              className="h-[26px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="dbb-confirm-ok-btn"
              disabled={disabled}
              onKeyDown={(e) => handleControlKeyDown(e, disabled)}
              onKeyUp={(e) => clearBlockedKeyTarget(e.currentTarget)}
              onBlur={(e) => clearBlockedKeyTarget(e.currentTarget)}
              onPointerDown={(e) => clearBlockedKeyTarget(e.currentTarget)}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e.currentTarget) || disabled) return;
                handleConfirmExecute();
              }}
              className={`h-[26px] rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110 ${DISABLED_BTN_CLASS}`}
            >
              実行する
            </button>
          </div>
        </div>
      )}

      {open && (
        <div
          id={bodyId}
          data-testid="dbb-body"
          className="space-y-3 border-t border-[var(--border-subtle)] p-2.5"
        >
          {/* Top toolbar: label + undo/redo/reset */}
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[160px] flex-1 space-y-0.5">
              <label
                htmlFor={labelInputId}
                className="block text-[10px] text-[var(--text-secondary)]"
              >
                納品仕様ラベル
              </label>
              <input
                id={labelInputId}
                data-testid="dbb-label-input"
                type="text"
                maxLength={80}
                disabled={isActionLocked}
                aria-invalid={labelError ? true : undefined}
                aria-describedby={labelError ? labelErrId : undefined}
                value={labelDraft}
                onChange={(e) => setLabelDraft(e.target.value)}
                onBlur={handleCommitLabel}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleCommitLabel();
                  }
                }}
                className={`h-[26px] w-full rounded-[3px] border bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] ${
                  labelError ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
                } ${DISABLED_BTN_CLASS}`}
              />
              {labelError && (
                <p id={labelErrId} className="m-0 text-[10px] text-[var(--btn-danger-fg)]">
                  {labelError}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="dbb-undo-btn"
                disabled={isActionLocked || snapshot.undoCount === 0}
                onClick={handleUndo}
                className={`inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Undo2 className="h-3 w-3" />
                <span className="tabular-nums">戻す({snapshot.undoCount})</span>
              </button>
              <button
                type="button"
                data-testid="dbb-redo-btn"
                disabled={isActionLocked || snapshot.redoCount === 0}
                onClick={handleRedo}
                className={`inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Redo2 className="h-3 w-3" />
                <span className="tabular-nums">進む({snapshot.redoCount})</span>
              </button>
              <button
                type="button"
                data-testid="dbb-reset-btn"
                disabled={isActionLocked}
                onClick={() => setConfirmState({ kind: "reset" })}
                className={`inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <RotateCcw className="h-3 w-3" />
                <span>初期化</span>
              </button>
            </div>
          </div>

          {/* 6 Delivery Standard Profiles */}
          <div className="space-y-1">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              納品先規格（6 種プロ基準）
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {DBB_PROFILES.map((p) => {
                const active = config.profileId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`dbb-profile-${p.id}`}
                    aria-pressed={active}
                    disabled={isActionLocked}
                    onClick={() => handleSelectProfile(p.id)}
                    className={`rounded-[3px] border px-2 py-1.5 text-left ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    <div className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                      {p.shortLabel}
                    </div>
                    <div className="truncate text-[10px] text-[var(--text-secondary)]">
                      {p.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 6 Deterministic Delivery Samples */}
          <div className="space-y-1">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              納品見本（合格・警告・破綻 6 種）
            </div>
            <div className="flex flex-wrap gap-1">
              {DBB_SAMPLE_DEFINITIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  data-testid={`dbb-sample-${s.id}`}
                  aria-pressed={config.sampleId === s.id}
                  disabled={isActionLocked}
                  title={s.description}
                  onClick={() => handleSelectSample(s.id)}
                  className={`rounded-[3px] border px-2 py-1 text-[10px] font-medium ${
                    config.sampleId === s.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {/* Encode Parameters Grid */}
          <div className="grid grid-cols-2 gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 sm:grid-cols-3">
            {renderNumericInput("width", 2)}
            {renderNumericInput("height", 2)}
            <div className="min-w-0 space-y-0.5">
              <label
                htmlFor={`${uid}-fps`}
                className="block truncate text-[10px] text-[var(--text-secondary)]"
              >
                フレームレート (FPS)
              </label>
              <select
                id={`${uid}-fps`}
                data-testid="dbb-select-fps"
                disabled={isActionLocked}
                value={config.fps}
                onKeyDown={(e) => handleControlKeyDown(e, isActionLocked)}
                onKeyUp={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onBlur={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onPointerDown={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onChange={(e) =>
                  handleSelectChange(e, (raw) => {
                    const num = Number(raw);
                    if (!(DBB_ALLOWED_FPS as readonly number[]).includes(num)) {
                      showError("対応していないフレームレートです。");
                      return;
                    }
                    applyResult(
                      deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
                        ...prev,
                        sampleId: "custom",
                        fps: num as DbbFps,
                      })),
                      `FPS を ${num} に設定しました。`,
                    );
                  })
                }
                className={`h-[26px] w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] ${DISABLED_BTN_CLASS}`}
              >
                {DBB_ALLOWED_FPS.map((f) => (
                  <option key={f} value={f}>
                    {f} fps
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0 space-y-0.5">
              <label
                htmlFor={`${uid}-codec`}
                className="block truncate text-[10px] text-[var(--text-secondary)]"
              >
                映像コーデック
              </label>
              <select
                id={`${uid}-codec`}
                data-testid="dbb-select-codec"
                disabled={isActionLocked}
                value={config.codec}
                onKeyDown={(e) => handleControlKeyDown(e, isActionLocked)}
                onKeyUp={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onBlur={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onPointerDown={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onChange={(e) =>
                  handleSelectChange(e, (raw) => {
                    if (!(DBB_CODECS as readonly string[]).includes(raw)) return;
                    applyResult(
                      deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
                        ...prev,
                        sampleId: "custom",
                        codec: raw as DbbCodec,
                      })),
                      `映像コーデックを ${DBB_CODEC_LABELS[raw as DbbCodec]} に設定しました。`,
                    );
                  })
                }
                className={`h-[26px] w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] ${DISABLED_BTN_CLASS}`}
              >
                {DBB_CODECS.map((c) => (
                  <option key={c} value={c}>
                    {DBB_CODEC_LABELS[c]}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0 space-y-0.5">
              <label
                htmlFor={`${uid}-container`}
                className="block truncate text-[10px] text-[var(--text-secondary)]"
              >
                コンテナ形式
              </label>
              <select
                id={`${uid}-container`}
                data-testid="dbb-select-container"
                disabled={isActionLocked}
                value={config.container}
                onKeyDown={(e) => handleControlKeyDown(e, isActionLocked)}
                onKeyUp={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onBlur={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onPointerDown={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onChange={(e) =>
                  handleSelectChange(e, (raw) => {
                    if (!(DBB_CONTAINERS as readonly string[]).includes(raw)) return;
                    applyResult(
                      deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
                        ...prev,
                        sampleId: "custom",
                        container: raw as DbbContainer,
                      })),
                      `コンテナを ${raw.toUpperCase()} に設定しました。`,
                    );
                  })
                }
                className={`h-[26px] w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] ${DISABLED_BTN_CLASS}`}
              >
                {DBB_CONTAINERS.map((c) => (
                  <option key={c} value={c}>
                    {c.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0 space-y-0.5">
              <label
                htmlFor={`${uid}-audio-codec`}
                className="block truncate text-[10px] text-[var(--text-secondary)]"
              >
                音声方式
              </label>
              <select
                id={`${uid}-audio-codec`}
                data-testid="dbb-select-audio-codec"
                disabled={isActionLocked}
                value={config.audioCodec}
                onKeyDown={(e) => handleControlKeyDown(e, isActionLocked)}
                onKeyUp={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onBlur={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onPointerDown={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onChange={(e) =>
                  handleSelectChange(e, (raw) => {
                    if (!(DBB_AUDIO_CODECS as readonly string[]).includes(raw)) return;
                    applyResult(
                      deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
                        ...prev,
                        sampleId: "custom",
                        audioCodec: raw as DbbAudioCodec,
                      })),
                      `音声方式を ${raw.toUpperCase()} に設定しました。`,
                    );
                  })
                }
                className={`h-[26px] w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] ${DISABLED_BTN_CLASS}`}
              >
                {DBB_AUDIO_CODECS.map((a) => (
                  <option key={a} value={a}>
                    {a.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>

            {renderNumericInput("durationSec", 1)}
            {renderNumericInput("videoBitrateKbps", 500)}
            {renderNumericInput("audioBitrateKbps", 32)}
            {renderNumericInput("gopFrames", 1)}

            <div className="min-w-0 space-y-0.5">
              <label
                htmlFor={`${uid}-bitdepth`}
                className="block truncate text-[10px] text-[var(--text-secondary)]"
              >
                色深度
              </label>
              <select
                id={`${uid}-bitdepth`}
                data-testid="dbb-select-bitdepth"
                disabled={isActionLocked}
                value={config.bitDepth}
                onKeyDown={(e) => handleControlKeyDown(e, isActionLocked)}
                onKeyUp={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onBlur={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onPointerDown={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onChange={(e) =>
                  handleSelectChange(e, (raw) => {
                    const num = Number(raw);
                    if (num !== 8 && num !== 10) return;
                    applyResult(
                      deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
                        ...prev,
                        sampleId: "custom",
                        bitDepth: num as DbbBitDepth,
                      })),
                      `色深度を ${num}-bit に設定しました。`,
                    );
                  })
                }
                className={`h-[26px] w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] ${DISABLED_BTN_CLASS}`}
              >
                {DBB_BIT_DEPTHS.map((b) => (
                  <option key={b} value={b}>
                    {b}-bit
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0 space-y-0.5">
              <label
                htmlFor={`${uid}-color`}
                className="block truncate text-[10px] text-[var(--text-secondary)]"
              >
                色転送 (SDR/HDR)
              </label>
              <select
                id={`${uid}-color`}
                data-testid="dbb-select-color"
                disabled={isActionLocked}
                value={config.colorTransfer}
                onKeyDown={(e) => handleControlKeyDown(e, isActionLocked)}
                onKeyUp={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onBlur={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onPointerDown={(e) => clearBlockedKeyTarget(e.currentTarget)}
                onChange={(e) =>
                  handleSelectChange(e, (raw) => {
                    if (!(DBB_COLOR_TRANSFERS as readonly string[]).includes(raw)) return;
                    applyResult(
                      deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
                        ...prev,
                        sampleId: "custom",
                        colorTransfer: raw as DbbColorTransfer,
                      })),
                      `色転送を ${DBB_COLOR_TRANSFER_LABELS[raw as DbbColorTransfer]} に設定しました。`,
                    );
                  })
                }
                className={`h-[26px] w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] ${DISABLED_BTN_CLASS}`}
              >
                {DBB_COLOR_TRANSFERS.map((ct) => (
                  <option key={ct} value={ct}>
                    {DBB_COLOR_TRANSFER_LABELS[ct]}
                  </option>
                ))}
              </select>
            </div>

            {renderNumericInput("integratedLufs", 0.5)}
            {renderNumericInput("truePeakDbtp", 0.1)}
            {renderNumericInput("customMaxFileSizeMiB", 10, "規格既定")}

            <label className="col-span-2 flex items-center gap-1.5 text-[11px] text-[var(--text-primary)] sm:col-span-3">
              <input
                type="checkbox"
                data-testid="dbb-checkbox-closed-gop"
                disabled={isActionLocked}
                checked={config.closedGop}
                onChange={(e) =>
                  applyResult(
                    deliveryBitrateBudgetActions.updateConfig(projectId, (prev) => ({
                      ...prev,
                      sampleId: "custom",
                      closedGop: e.target.checked,
                    })),
                    e.target.checked ? "閉 GOP を有効にしました。" : "開放 GOP に切り替えました。",
                  )
                }
                className="accent-[var(--accent-focus)]"
              />
              <span>閉 GOP（Closed GOP・放送規格必須）</span>
            </label>
          </div>

          {/* Summary KPI Strip */}
          <div
            data-testid="dbb-summary"
            data-dbb-status={evaluation.overallStatus}
            className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
          >
            <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5">
              <div className="text-[10px] text-[var(--text-secondary)]">予想容量</div>
              <div className="text-[12px] font-semibold text-[var(--text-primary)] tabular-nums">
                {est.toFixed(2)} MiB
              </div>
              <div className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                {cap !== null ? `上限 ${cap.toFixed(0)} MiB` : "上限なし"}
              </div>
            </div>
            <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5">
              <div className="text-[10px] text-[var(--text-secondary)]">実効 BPP</div>
              <div className="text-[12px] font-semibold text-[var(--text-primary)] tabular-nums">
                {evaluation.effectiveBpp.toFixed(4)}
              </div>
              <div className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                係数 ×{evaluation.codecEfficiencyFactor.toFixed(2)}
              </div>
            </div>
            <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5">
              <div className="text-[10px] text-[var(--text-secondary)]">GOP 間隔</div>
              <div className="text-[12px] font-semibold text-[var(--text-primary)] tabular-nums">
                {evaluation.gopIntervalSec.toFixed(2)} s
              </div>
              <div className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                {config.gopFrames}f ({config.closedGop ? "閉" : "開"})
              </div>
            </div>
            <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5">
              <div className="text-[10px] text-[var(--text-secondary)]">音声音量</div>
              <div className="text-[12px] font-semibold text-[var(--text-primary)] tabular-nums">
                {config.integratedLufs.toFixed(1)} LUFS
              </div>
              <div className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                TP {config.truePeakDbtp.toFixed(1)} dBTP
              </div>
            </div>
          </div>

          {/* Realtime SVG Charts (Responsive JSX SVG using theme.css tokens only) */}
          <div className="grid grid-cols-1 gap-2">
            <div className="overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
              <svg
                viewBox="0 0 500 106"
                className="h-auto w-full"
                role="img"
                aria-label="予想ファイル容量内訳と上限比較図"
                data-testid="dbb-svg-size-budget"
              >
                <text x="16" y="16" fill="var(--text-primary)" fontSize="11" fontWeight="600">
                  容量内訳（映像 / 音声 / コンテナ）
                </text>
                <text x="484" y="16" textAnchor="end" fill="var(--text-secondary)" fontSize="10">
                  {cap !== null
                    ? `${est.toFixed(1)} / ${cap.toFixed(0)} MiB`
                    : `${est.toFixed(1)} MiB`}
                </text>
                <rect
                  x="16"
                  y="32"
                  width={sBarW}
                  height="28"
                  rx="3"
                  fill="var(--meter-well-bg)"
                  stroke="var(--border-default)"
                />
                <rect
                  x="16"
                  y="34"
                  width={sX(evaluation.videoSizeMiB)}
                  height="24"
                  fill="var(--accent-focus)"
                />
                <rect
                  x={safeSvgNumber(16 + sX(evaluation.videoSizeMiB))}
                  y="34"
                  width={sX(evaluation.audioSizeMiB)}
                  height="24"
                  fill="var(--status-ok)"
                />
                <rect
                  x={safeSvgNumber(16 + sX(evaluation.videoSizeMiB) + sX(evaluation.audioSizeMiB))}
                  y="34"
                  width={sX(evaluation.containerSizeMiB)}
                  height="24"
                  fill="var(--tone-purple-icon)"
                />
                {cap !== null && (
                  <>
                    <line
                      x1={safeSvgNumber(16 + sX(cap * 0.9))}
                      y1="26"
                      x2={safeSvgNumber(16 + sX(cap * 0.9))}
                      y2="66"
                      stroke="var(--status-warn)"
                      strokeWidth="1.5"
                      strokeDasharray="3,2"
                    />
                    <line
                      x1={safeSvgNumber(16 + sX(cap))}
                      y1="24"
                      x2={safeSvgNumber(16 + sX(cap))}
                      y2="68"
                      stroke="var(--status-danger)"
                      strokeWidth="2"
                    />
                  </>
                )}
                <text x="16" y="88" fill="var(--text-secondary)" fontSize="10">
                  映像 {evaluation.videoSizeMiB.toFixed(1)} / 音声{" "}
                  {evaluation.audioSizeMiB.toFixed(1)} / コンテナ{" "}
                  {evaluation.containerSizeMiB.toFixed(1)} MiB (
                  {(evaluation.containerOverheadRatio * 100).toFixed(1)}%)
                </text>
              </svg>
            </div>

            <div className="overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
              <svg
                viewBox="0 0 500 106"
                className="h-auto w-full"
                role="img"
                aria-label="実効BPP・ラウドネス・True Peak適合ゲージ図"
                data-testid="dbb-svg-quality-loudness"
              >
                <text x="16" y="14" fill="var(--text-secondary)" fontSize="10">
                  BPP: {evaluation.effectiveBpp.toFixed(4)}（危険&lt;0.04 / 警告&lt;0.07）
                </text>
                <rect x="16" y="19" width={sBarW} height="10" rx="2" fill="var(--meter-well-bg)" />
                <rect
                  x="16"
                  y="20"
                  width={safeSvgNumber(Math.max(0, bX(DBB_BPP_FAIL_THRESHOLD) - 16))}
                  height="8"
                  fill="var(--status-danger)"
                  fillOpacity="0.45"
                />
                <rect
                  x={bX(DBB_BPP_FAIL_THRESHOLD)}
                  y="20"
                  width={safeSvgNumber(
                    Math.max(0, bX(DBB_BPP_WARN_THRESHOLD) - bX(DBB_BPP_FAIL_THRESHOLD)),
                  )}
                  height="8"
                  fill="var(--status-warn)"
                  fillOpacity="0.45"
                />
                <rect
                  x={bX(DBB_BPP_WARN_THRESHOLD)}
                  y="20"
                  width={safeSvgNumber(
                    Math.max(
                      0,
                      bX(evaluation.profile.maxEfficientBpp) - bX(DBB_BPP_WARN_THRESHOLD),
                    ),
                  )}
                  height="8"
                  fill="var(--status-ok)"
                  fillOpacity="0.35"
                />
                <line
                  x1={bX(evaluation.effectiveBpp)}
                  y1="17"
                  x2={bX(evaluation.effectiveBpp)}
                  y2="31"
                  stroke="var(--canvas-hud-fg)"
                  strokeWidth="2.5"
                />

                <text x="16" y="48" fill="var(--text-secondary)" fontSize="10">
                  LUFS: {config.integratedLufs.toFixed(1)}（目標{" "}
                  {evaluation.profile.targetLufs.toFixed(1)} ±
                  {evaluation.profile.lufsTolerance.toFixed(1)}）
                </text>
                <rect x="16" y="53" width={sBarW} height="10" rx="2" fill="var(--meter-well-bg)" />
                <rect
                  x={lX(evaluation.profile.targetLufs - evaluation.profile.lufsTolerance)}
                  y="54"
                  width={safeSvgNumber(
                    Math.max(
                      2,
                      lX(evaluation.profile.targetLufs + evaluation.profile.lufsTolerance) -
                        lX(evaluation.profile.targetLufs - evaluation.profile.lufsTolerance),
                    ),
                  )}
                  height="8"
                  fill="var(--status-ok)"
                  fillOpacity="0.45"
                />
                <line
                  x1={lX(config.integratedLufs)}
                  y1="51"
                  x2={lX(config.integratedLufs)}
                  y2="65"
                  stroke="var(--canvas-hud-fg)"
                  strokeWidth="2.5"
                />

                <text x="16" y="82" fill="var(--text-secondary)" fontSize="10">
                  True Peak: {config.truePeakDbtp.toFixed(1)} dBTP（上限 ≤
                  {evaluation.profile.maxTruePeakDbtp.toFixed(1)}）
                </text>
                <rect x="16" y="87" width={sBarW} height="10" rx="2" fill="var(--meter-well-bg)" />
                <rect
                  x={tpX(evaluation.profile.maxTruePeakDbtp)}
                  y="88"
                  width={safeSvgNumber(
                    Math.max(0, 16 + sBarW - tpX(evaluation.profile.maxTruePeakDbtp)),
                  )}
                  height="8"
                  fill="var(--status-danger)"
                  fillOpacity="0.4"
                />
                <line
                  x1={tpX(config.truePeakDbtp)}
                  y1="85"
                  x2={tpX(config.truePeakDbtp)}
                  y2="99"
                  stroke={
                    config.truePeakDbtp > evaluation.profile.maxTruePeakDbtp + DBB_EPS
                      ? "var(--status-danger)"
                      : "var(--status-ok)"
                  }
                  strokeWidth="2.5"
                />
              </svg>
            </div>
          </div>

          {/* Issue List */}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold text-[var(--text-secondary)]">
              <span>適合判定結果</span>
              <span
                className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] ${statusBadgeClass(evaluation.overallStatus)}`}
              >
                {evaluation.overallStatus === "pass" ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : evaluation.overallStatus === "warn" ? (
                  <AlertTriangle className="h-3 w-3" />
                ) : (
                  <XCircle className="h-3 w-3" />
                )}
                <span>
                  {statusLabelJa(evaluation.overallStatus)}（違反 {evaluation.failCount} / 警告{" "}
                  {evaluation.warnCount}）
                </span>
              </span>
            </div>
            {evaluation.issues.length === 0 ? (
              <div className="rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2.5 py-1.5 text-[10px] text-[var(--tone-emerald-fg)]">
                全項目（容量・BPP・GOP・音量・色深度・HDR・コーデック）が規格に適合しています。
              </div>
            ) : (
              <ul
                data-testid="dbb-issue-list"
                className="m-0 max-h-[160px] list-none space-y-1 overflow-y-auto p-0"
              >
                {evaluation.issues.map((issue) => (
                  <li
                    key={`${issue.code}-${issue.title}`}
                    data-dbb-issue-code={issue.code}
                    className={`rounded-[3px] border px-2 py-1 text-[10px] ${
                      issue.severity === "fail"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    }`}
                  >
                    <span className="font-semibold">
                      [{issue.severity === "fail" ? "違反" : "警告"}] {issue.title}:{" "}
                    </span>
                    <span>{issue.detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 4-Format Export & JSON Pack Import */}
          <div className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="dbb-export-json-btn"
                disabled={isActionLocked}
                onClick={() => handleExportFormat("json")}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileJson className="h-3 w-3" />
                <span>JSON</span>
              </button>
              <button
                type="button"
                data-testid="dbb-export-csv-btn"
                disabled={isActionLocked}
                onClick={() => handleExportFormat("csv")}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileSpreadsheet className="h-3 w-3" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                data-testid="dbb-export-md-btn"
                disabled={isActionLocked}
                onClick={() => handleExportFormat("md")}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileText className="h-3 w-3" />
                <span>Markdown</span>
              </button>
              <button
                type="button"
                data-testid="dbb-export-svg-size-btn"
                disabled={isActionLocked}
                onClick={() => handleExportFormat("svg_size")}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileCode2 className="h-3 w-3" />
                <span>SVG容量図</span>
              </button>
              <button
                type="button"
                data-testid="dbb-export-svg-quality-btn"
                disabled={isActionLocked}
                onClick={() => handleExportFormat("svg_quality")}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Download className="h-3 w-3" />
                <span>SVG品質図</span>
              </button>
              <label
                htmlFor={fileInputId}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-secondary)] ${
                  isActionLocked
                    ? "cursor-not-allowed opacity-60"
                    : "cursor-pointer hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Upload className="h-3 w-3" />
                <span>JSON読込</span>
                <input
                  ref={fileInputRef}
                  id={fileInputId}
                  data-testid="dbb-file-input"
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  disabled={isActionLocked}
                  onChange={handleFileChange}
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <textarea
                data-testid="dbb-json-textarea"
                aria-label="納品エンコード設定パック JSON"
                rows={2}
                disabled={isActionLocked}
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
                placeholder="JSON パックを貼り付け（上限 1 MiB・深さ 16・要素 10,000）"
                className={`min-w-[160px] flex-1 resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              />
              <button
                type="button"
                data-testid="dbb-import-json-btn"
                disabled={isActionLocked}
                onClick={handleRequestImportText}
                className={`h-[26px] shrink-0 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                取り込み
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
