import {
  AlertTriangle,
  ChevronRight,
  Download,
  Palette,
  Redo2,
  RotateCcw,
  ShieldAlert,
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
  CHC_CONFUSION_DELTA_E_THRESHOLD,
  CHC_MAX_IMPORT_BYTES,
  COLOR_HARMONY_PRESETS,
  type ColorHarmonyConfig,
  type ColorHarmonyPresetId,
  clampOklchToSrgb,
  evaluateColorHarmony,
  exportChcCsv,
  exportChcJson,
  exportChcMarkdown,
  exportChcSvgSwatchSheet,
  HARMONY_RULE_OPTIONS,
  type HarmonyRule,
  importChcPackJson,
  VISION_MODE_OPTIONS,
  type VisionMode,
  validateChcLabel,
} from "./colorHarmonyCudEngine";
import { colorHarmonyActions, useColorHarmonyScope } from "./colorHarmonyCudStore";

export interface ColorHarmonyCudStudioPanelProps {
  projectId: string | null | undefined;
  layerName: string | null | undefined;
  disabled?: boolean;
  defaultOpen?: boolean;
}

type ConfirmAction =
  | { readonly kind: "reset" }
  | { readonly kind: "import_json"; readonly rawJson: string; readonly sourceLabel: string }
  | { readonly kind: "clear_quarantine" }
  | { readonly kind: "clear_corruption" };

type NumericDraftKey =
  "baseLightness" | "baseChroma" | "baseHueDeg" | "spreadDeg" | "toneContrastPct";

interface NumericFieldSpec {
  readonly key: NumericDraftKey;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly digits: number;
  readonly unit: string;
}

const NUMERIC_FIELDS: readonly NumericFieldSpec[] = [
  { key: "baseLightness", label: "明度 L", min: 0.15, max: 0.92, step: 0.01, digits: 2, unit: "" },
  { key: "baseChroma", label: "彩度 C", min: 0, max: 0.32, step: 0.01, digits: 2, unit: "" },
  { key: "baseHueDeg", label: "色相 H", min: 0, max: 360, step: 1, digits: 0, unit: "°" },
  { key: "spreadDeg", label: "広がり角", min: 10, max: 60, step: 1, digits: 0, unit: "°" },
  { key: "toneContrastPct", label: "濃淡幅", min: 0, max: 100, step: 1, digits: 0, unit: "%" },
];

const utf8Encoder = new TextEncoder();

function buildNumericDrafts(cfg: ColorHarmonyConfig): Record<NumericDraftKey, string> {
  return {
    baseLightness: cfg.baseLightness.toFixed(2),
    baseChroma: cfg.baseChroma.toFixed(2),
    baseHueDeg: String(Math.round(cfg.baseHueDeg)),
    spreadDeg: String(Math.round(cfg.spreadDeg)),
    toneContrastPct: String(Math.round(cfg.toneContrastPct)),
  };
}

function isValidBlobUrl(candidate: unknown): candidate is string {
  if (
    typeof candidate !== "string" ||
    !candidate.startsWith("blob:") ||
    candidate.length <= "blob:".length ||
    /\s/.test(candidate)
  ) {
    return false;
  }
  try {
    return new URL(candidate).protocol === "blob:";
  } catch {
    return false;
  }
}

function isBlockedActivationKey(e: ReactKeyboardEvent<HTMLButtonElement>): boolean {
  if (e.key !== "Enter" && e.key !== " ") return false;
  if (isImeComposingKeyEvent(e)) return true;
  if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return true;
  return false;
}

function safeFileSlug(label: string): string {
  const cleaned = label.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 32) : "palette";
}

export function ColorHarmonyCudStudioPanel({
  projectId,
  layerName,
  disabled = false,
  defaultOpen = false,
}: ColorHarmonyCudStudioPanelProps) {
  const uid = useId();
  const bodyId = `${uid}-body`;
  const labelInputId = `${uid}-label`;
  const fileInputId = `${uid}-file`;
  const confirmTitleId = `${uid}-confirm-title`;

  const snapshot = useColorHarmonyScope(projectId, layerName);
  const config = snapshot.config;
  const lockedScope = snapshot.quarantined || snapshot.storageCorrupted;
  const editDisabled = disabled || lockedScope;

  const [open, setOpen] = useState(defaultOpen);
  const [labelDraft, setLabelDraft] = useState(config.label);
  const [numDrafts, setNumDrafts] = useState<Record<NumericDraftKey, string>>(() =>
    buildNumericDrafts(config),
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmAction | null>(null);

  const prevScopeKeyRef = useRef(snapshot.scopeKey);
  const prevLockedRef = useRef(lockedScope);
  const lockedScopeRef = useRef(lockedScope);
  lockedScopeRef.current = lockedScope;
  const confirmTokensRef = useRef<WeakSet<ConfirmAction>>(new WeakSet());
  const readerRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const selfAbortedRef = useRef(false);
  const pendingUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const active = readerRef.current;
    if (active) {
      selfAbortedRef.current = true;
      readerRef.current = null;
      try {
        active.abort();
      } catch {
        // Ignore abort errors on inactive reader
      } finally {
        selfAbortedRef.current = false;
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
          // Ignore revoke failure during unmount
        }
      }
    }
    pendingUrlsRef.current.clear();
  }, [abortActiveReader]);

  // Reset transient drafts, errors, reader, and confirm modal on scope change
  useEffect(() => {
    if (prevScopeKeyRef.current !== snapshot.scopeKey) {
      prevScopeKeyRef.current = snapshot.scopeKey;
      abortActiveReader();
      setConfirmState(null);
      setLocalError(null);
      setFeedback(null);
      colorHarmonyActions.clearTransientError();
    }
    setLabelDraft(config.label);
    setNumDrafts(buildNumericDrafts(config));
  }, [snapshot.scopeKey, config, abortActiveReader]);

  // Abort reader and close body-scoped modals when protection state flips
  useEffect(() => {
    if (prevLockedRef.current !== lockedScope) {
      prevLockedRef.current = lockedScope;
      abortActiveReader();
      setConfirmState(null);
    }
  }, [lockedScope, abortActiveReader]);

  // Abort reader when collapsed/disabled; close body-scoped modal on collapse while keeping quarantine/corruption modal visible
  useEffect(() => {
    if (!open) {
      abortActiveReader();
      setConfirmState((cur) =>
        cur && (cur.kind === "clear_quarantine" || cur.kind === "clear_corruption") ? cur : null,
      );
    }
    if (disabled) {
      abortActiveReader();
      setConfirmState(null);
    }
  }, [open, disabled, abortActiveReader]);

  // Unmount cleanup
  useEffect(() => {
    return () => {
      cleanupResources();
    };
  }, [cleanupResources]);

  // Register LIFO Escape handler ONLY while confirm modal is visible
  useEffect(() => {
    if (disabled || !confirmState) return;
    return registerModalEscapeHandler(() => {
      setConfirmState(null);
    });
  }, [disabled, confirmState]);

  const evaluation = useMemo(() => evaluateColorHarmony(config), [config]);

  const showTransientFeedback = useCallback((msg: string) => {
    setFeedback(msg);
    const timer = setTimeout(() => {
      pendingTimersRef.current.delete(timer);
      setFeedback((cur) => (cur === msg ? null : cur));
    }, 3500);
    pendingTimersRef.current.add(timer);
  }, []);

  const handleButtonKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isBlockedActivationKey(e)) {
      e.preventDefault();
    }
  };

  const handleToggleOpen = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (disabled || e.currentTarget.disabled) return;
    setOpen((prev) => !prev);
  };

  const applyPatch = (patch: Partial<ColorHarmonyConfig>, notice?: string) => {
    if (editDisabled) return;
    const res = colorHarmonyActions.updateConfig(snapshot.projectId, snapshot.layerName, patch);
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    if (notice) showTransientFeedback(notice);
  };

  const handleLabelBlur = (rawValue: string) => {
    if (editDisabled) {
      setLabelDraft(config.label);
      return;
    }
    const valid = validateChcLabel(rawValue);
    if (!valid.ok) {
      setLabelDraft(config.label);
      setLocalError(null);
      return;
    }
    if (valid.value !== config.label) {
      applyPatch({ label: valid.value });
    } else {
      setLocalError(null);
    }
  };

  const handleNumericBlur = (spec: NumericFieldSpec, rawValue: string) => {
    if (editDisabled) {
      setNumDrafts(buildNumericDrafts(config));
      return;
    }
    const raw = rawValue.trim();
    const parsed = raw.length > 0 ? Number(raw) : Number.NaN;
    if (!Number.isFinite(parsed) || parsed < spec.min || parsed > spec.max) {
      setNumDrafts((prev) => ({
        ...prev,
        [spec.key]: config[spec.key].toFixed(spec.digits),
      }));
      setLocalError(null);
      return;
    }
    const normalized = Object.is(parsed, -0) ? 0 : parsed;
    setNumDrafts((prev) => ({
      ...prev,
      [spec.key]: normalized.toFixed(spec.digits),
    }));
    if (normalized !== config[spec.key]) {
      applyPatch({ [spec.key]: normalized } as Partial<ColorHarmonyConfig>);
    } else {
      setLocalError(null);
    }
  };

  const handlePresetClick = (
    e: ReactMouseEvent<HTMLButtonElement>,
    presetId: ColorHarmonyPresetId,
  ) => {
    if (editDisabled || e.currentTarget.disabled) return;
    const res = colorHarmonyActions.applyPreset(snapshot.projectId, snapshot.layerName, presetId);
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    const meta = COLOR_HARMONY_PRESETS.find((p) => p.id === presetId);
    if (meta) showTransientFeedback(`見本「${meta.label}」を適用しました。`);
  };

  const handleRuleClick = (e: ReactMouseEvent<HTMLButtonElement>, rule: HarmonyRule) => {
    if (editDisabled || e.currentTarget.disabled) return;
    applyPatch({ harmonyRule: rule });
  };

  const handleVisionClick = (e: ReactMouseEvent<HTMLButtonElement>, mode: VisionMode) => {
    if (editDisabled || e.currentTarget.disabled) return;
    applyPatch({ visionMode: mode });
  };

  const handleUndo = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (editDisabled || e.currentTarget.disabled || snapshot.undoCount === 0) return;
    const res = colorHarmonyActions.undo(snapshot.projectId, snapshot.layerName);
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    showTransientFeedback("直前の変更を取り消しました。");
  };

  const handleRedo = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (editDisabled || e.currentTarget.disabled || snapshot.redoCount === 0) return;
    const res = colorHarmonyActions.redo(snapshot.projectId, snapshot.layerName);
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    showTransientFeedback("取り消した変更をやり直しました。");
  };

  const handleExport = useCallback(
    (e: ReactMouseEvent<HTMLButtonElement>, format: "json" | "csv" | "md" | "svg") => {
      if (disabled || e.currentTarget.disabled) return;
      const slug = safeFileSlug(config.label);
      const outRes =
        format === "json"
          ? exportChcJson(config)
          : format === "csv"
            ? exportChcCsv(evaluation)
            : format === "md"
              ? exportChcMarkdown(evaluation)
              : exportChcSvgSwatchSheet(evaluation);
      if (!outRes.ok) {
        setFeedback(null);
        setLocalError(outRes.error);
        return;
      }

      const mime =
        format === "json"
          ? "application/json;charset=utf-8"
          : format === "csv"
            ? "text/csv;charset=utf-8"
            : format === "md"
              ? "text/markdown;charset=utf-8"
              : "image/svg+xml;charset=utf-8";
      const fileName = `color-harmony-${slug}.${format}`;

      if (
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function" ||
        typeof URL.revokeObjectURL !== "function" ||
        typeof document === "undefined"
      ) {
        setFeedback(null);
        setLocalError("この環境ではファイル書き出しを利用できません。");
        return;
      }

      let objectUrl: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      try {
        const blob = new Blob([outRes.value], { type: mime });
        const created: unknown = URL.createObjectURL(blob);
        if (!isValidBlobUrl(created)) {
          if (typeof created === "string" && created.length > 0) {
            try {
              URL.revokeObjectURL(created);
            } catch {
              // Ignore revoke failure for invalid URL
            }
          }
          throw new Error("invalid_blob_url");
        }
        objectUrl = created;
        pendingUrlsRef.current.add(created);

        anchor = document.createElement("a");
        anchor.href = created;
        anchor.download = fileName;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();

        setLocalError(null);
        colorHarmonyActions.clearTransientError();
        showTransientFeedback(`${fileName} を書き出しました。`);
      } catch {
        setFeedback(null);
        setLocalError("書き出し URL の生成またはダウンロード起動に失敗しました。");
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // Ignore detach errors
          }
        }
        if (objectUrl) {
          pendingUrlsRef.current.delete(objectUrl);
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
            // Ignore revoke failure
          }
        }
      }
    },
    [disabled, config, evaluation, showTransientFeedback],
  );

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    if (!file || editDisabled) return;

    // Abort any in-flight reader BEFORE 0B / size limit rejection
    abortActiveReader();

    if (file.size === 0) {
      setFeedback(null);
      setLocalError("空のファイルは読み込めません。");
      return;
    }
    if (file.size > CHC_MAX_IMPORT_BYTES) {
      setFeedback(null);
      setLocalError(
        `ファイルサイズが上限（${CHC_MAX_IMPORT_BYTES.toLocaleString("ja-JP")} B）を超えています。`,
      );
      return;
    }
    if (typeof FileReader === "undefined") {
      setFeedback(null);
      setLocalError("この環境ではファイル読込に対応していません。");
      return;
    }

    const myGen = readerGenRef.current;
    const reader = new FileReader();
    readerRef.current = reader;

    reader.onload = () => {
      if (myGen !== readerGenRef.current) return;
      readerRef.current = null;
      if (lockedScopeRef.current) {
        setFeedback(null);
        setLocalError("保護状態へ切り替わったため読込結果を破棄しました。");
        return;
      }
      const result = reader.result;
      if (typeof result !== "string") {
        setFeedback(null);
        setLocalError("ファイル内容を文字列として読み取れませんでした。");
        return;
      }
      const rawBytes = utf8Encoder.encode(result).byteLength;
      if (rawBytes > CHC_MAX_IMPORT_BYTES) {
        setFeedback(null);
        setLocalError(
          `復号後のデータサイズが上限（${CHC_MAX_IMPORT_BYTES.toLocaleString("ja-JP")} B）を超えています。`,
        );
        return;
      }
      const strippedBom = result.startsWith("\uFEFF") ? result.slice(1) : result;
      if (strippedBom.trim().length === 0) {
        setFeedback(null);
        setLocalError("ファイル内容が空または BOM のみのため読み込めません。");
        return;
      }
      const checkRes = importChcPackJson(result);
      if (!checkRes.ok) {
        setFeedback(null);
        setLocalError(checkRes.error);
        return;
      }
      setLocalError(null);
      setConfirmState({
        kind: "import_json",
        rawJson: result,
        sourceLabel: file.name || "選択したファイル",
      });
    };

    reader.onerror = () => {
      if (myGen !== readerGenRef.current) return;
      readerRef.current = null;
      setFeedback(null);
      setLocalError("ファイルの読み込み中にエラーが発生しました。");
    };

    reader.onabort = () => {
      if (myGen !== readerGenRef.current) return;
      readerRef.current = null;
      if (selfAbortedRef.current) return;
      setFeedback(null);
      setLocalError("ファイルの読み込みが中断されました。");
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (myGen === readerGenRef.current) {
        readerRef.current = null;
        setFeedback(null);
        setLocalError("ファイル読込の開始に失敗しました。");
      }
    }
  };

  const handleConfirmExecute = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (!confirmState || disabled || e.currentTarget.disabled) return;
    const action = confirmState;
    if ((action.kind === "reset" || action.kind === "import_json") && lockedScope) return;
    if (confirmTokensRef.current.has(action)) return;
    confirmTokensRef.current.add(action);

    setConfirmState(null);

    if (action.kind === "clear_corruption") {
      const res = colorHarmonyActions.clearTopLevelCorruption();
      if (!res.ok) {
        setFeedback(null);
        setLocalError(res.error);
        return;
      }
      setLocalError(null);
      showTransientFeedback("破損した保存領域を初期化しました。");
      return;
    }

    if (action.kind === "clear_quarantine") {
      const res = colorHarmonyActions.clearScopeQuarantine(snapshot.projectId, snapshot.layerName);
      if (!res.ok) {
        setFeedback(null);
        setLocalError(res.error);
        return;
      }
      setLocalError(null);
      showTransientFeedback("このスコープの隔離を解除しました。");
      return;
    }

    if (action.kind === "reset") {
      const res = colorHarmonyActions.resetScope(snapshot.projectId, snapshot.layerName);
      if (!res.ok) {
        setFeedback(null);
        setLocalError(res.error);
        return;
      }
      setLocalError(null);
      showTransientFeedback("配色設定を初期状態へ戻しました。");
      return;
    }

    const res = colorHarmonyActions.importPackJson(
      snapshot.projectId,
      snapshot.layerName,
      action.rawJson,
    );
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    showTransientFeedback(`「${action.sourceLabel}」の配色設定を読み込みました。`);
  };

  // Single unified alert message so at most ONE role="alert" exists in the studio at any time
  const activeAlertMessage = snapshot.storageCorrupted
    ? (localError ??
      snapshot.lastError ??
      "保存データが破損しているため保護モード中です。明示的な初期化まで変更を停止しています。")
    : snapshot.quarantined
      ? (localError ??
        snapshot.quarantineReason ??
        "このスコープは異常データ保護のため隔離中です。")
      : (localError ?? snapshot.lastError);

  const activeStatusMessage = activeAlertMessage ? null : feedback;

  // Color wheel SVG coordinates (156x156 centered at 78,78)
  const wheelCx = 78;
  const wheelCy = 78;
  const wheelR = 54;
  const wheelMarkers = evaluation.palette.map((sw) => {
    const rad = ((sw.clampedLch.h - 90) * Math.PI) / 180;
    const dist = Math.max(12, Math.min(wheelR, (sw.clampedLch.C / 0.32) * wheelR));
    return {
      role: sw.role,
      hex: sw.hex,
      simHex: sw.simulatedHex,
      x: wheelCx + Math.cos(rad) * dist,
      y: wheelCy + Math.sin(rad) * dist,
      ringX: wheelCx + Math.cos(rad) * wheelR,
      ringY: wheelCy + Math.sin(rad) * wheelR,
      hue: sw.clampedLch.h,
    };
  });

  const confirmTitle =
    confirmState?.kind === "clear_corruption"
      ? "破損した保存領域を初期化しますか？"
      : confirmState?.kind === "clear_quarantine"
        ? "このスコープの隔離を解除しますか？"
        : confirmState?.kind === "reset"
          ? "配色設定を初期状態へ戻しますか？"
          : confirmState?.kind === "import_json"
            ? "読み込んだ配色設定を適用しますか？"
            : "";

  const confirmDesc =
    confirmState?.kind === "clear_corruption"
      ? "保存領域内の破損データを破棄し、空の安全な状態へ再初期化します。"
      : confirmState?.kind === "clear_quarantine"
        ? "隔離中の異常データを破棄し、このスコープを既定の配色設定へ復旧します。"
        : confirmState?.kind === "reset"
          ? "現在の基準色・配色ルール・色覚モードを既定見本へ戻します（元に戻す操作で復元できます）。"
          : confirmState?.kind === "import_json"
            ? `「${confirmState.sourceLabel}」の内容で現在のスコープの配色設定を上書きします。`
            : "";

  const activeModeLabel =
    VISION_MODE_OPTIONS.find((m) => m.id === config.visionMode)?.shortLabel ?? "標準";

  return (
    <div
      data-testid="color-harmony-cud-panel"
      className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
    >
      <button
        type="button"
        data-testid="chc-toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        disabled={disabled}
        onClick={handleToggleOpen}
        onKeyDown={handleButtonKeyDown}
        className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-1.5 bg-[var(--bg-surface)] px-2 py-1.5 text-left text-[10px] font-semibold tracking-[0.02em] text-[var(--text-primary)] select-none hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100 disabled:text-[var(--select-fg-disabled)]"
      >
        <span className="flex min-w-0 items-center gap-1">
          <ChevronRight
            className={`h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform ${
              open ? "rotate-90" : ""
            }`}
          />
          <Palette className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="break-words">配色ハーモニー＆色覚検証</span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <span
            aria-hidden="true"
            className="inline-block h-3 w-3 rounded-[2px] border border-[var(--border-default)]"
            style={{ backgroundColor: evaluation.baseHex }}
          />
          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-[10px] font-medium text-[var(--text-secondary)]">
            {activeModeLabel}
          </span>
        </span>
      </button>

      {/* Always-visible single alert / protection banner (works even while collapsed) */}
      {activeAlertMessage && (
        <div
          role="alert"
          data-testid="chc-alert-banner"
          className="flex min-w-0 flex-col gap-1.5 border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1.5 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
        >
          <div className="flex min-w-0 items-start gap-1">
            {lockedScope ? (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
            ) : (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
            )}
            <span className="min-w-0 flex-1 break-words">{activeAlertMessage}</span>
          </div>
          {(snapshot.storageCorrupted || snapshot.quarantined) && (
            <div className="flex flex-wrap gap-1">
              {snapshot.storageCorrupted && (
                <button
                  type="button"
                  data-testid="chc-open-clear-corruption"
                  disabled={disabled}
                  onClick={(e) => {
                    if (disabled || e.currentTarget.disabled) return;
                    setConfirmState({ kind: "clear_corruption" });
                  }}
                  onKeyDown={handleButtonKeyDown}
                  className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                >
                  破損領域を初期化…
                </button>
              )}
              {snapshot.quarantined && !snapshot.storageCorrupted && (
                <button
                  type="button"
                  data-testid="chc-open-clear-quarantine"
                  disabled={disabled}
                  onClick={(e) => {
                    if (disabled || e.currentTarget.disabled) return;
                    setConfirmState({ kind: "clear_quarantine" });
                  }}
                  onKeyDown={handleButtonKeyDown}
                  className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                >
                  隔離を解除…
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Single exclusive status notification */}
      {activeStatusMessage && (
        <div
          role="status"
          data-testid="chc-status-notice"
          className="border-t border-[var(--border-subtle)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--tone-emerald-fg)] break-words"
        >
          {activeStatusMessage}
        </div>
      )}

      {/* Expanded studio body */}
      {open && (
        <div
          id={bodyId}
          data-testid="chc-body"
          className="min-w-0 space-y-2 border-t border-[var(--border-subtle)] p-2"
        >
          {/* Palette label & Undo/Redo/Reset bar */}
          <div className="space-y-1">
            <div className="flex min-w-0 items-center justify-between gap-1">
              <label
                htmlFor={labelInputId}
                className="text-[10px] font-medium text-[var(--text-secondary)]"
              >
                配色名
              </label>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  data-testid="chc-undo"
                  aria-label="元に戻す"
                  disabled={editDisabled || snapshot.undoCount === 0}
                  onClick={handleUndo}
                  onKeyDown={handleButtonKeyDown}
                  className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Undo2 className="h-3 w-3 shrink-0" />
                  <span>{snapshot.undoCount}</span>
                </button>
                <button
                  type="button"
                  data-testid="chc-redo"
                  aria-label="やり直し"
                  disabled={editDisabled || snapshot.redoCount === 0}
                  onClick={handleRedo}
                  onKeyDown={handleButtonKeyDown}
                  className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Redo2 className="h-3 w-3 shrink-0" />
                  <span>{snapshot.redoCount}</span>
                </button>
                <button
                  type="button"
                  data-testid="chc-reset-open"
                  aria-label="初期状態へ戻す"
                  disabled={editDisabled}
                  onClick={(e) => {
                    if (editDisabled || e.currentTarget.disabled) return;
                    setConfirmState({ kind: "reset" });
                  }}
                  onKeyDown={handleButtonKeyDown}
                  className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <RotateCcw className="h-3 w-3 shrink-0" />
                </button>
              </div>
            </div>
            <input
              id={labelInputId}
              type="text"
              data-testid="chc-label-input"
              disabled={editDisabled}
              value={labelDraft}
              onChange={(e) => setLabelDraft(e.target.value)}
              onBlur={(e) => handleLabelBlur(e.currentTarget.value)}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </div>

          {/* 6 Builtin presets */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              配色見本（6種）
            </div>
            <div className="grid grid-cols-2 gap-1">
              {COLOR_HARMONY_PRESETS.map((preset) => {
                const active = config.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`chc-preset-${preset.id}`}
                    disabled={editDisabled}
                    onClick={(e) => handlePresetClick(e, preset.id)}
                    onKeyDown={handleButtonKeyDown}
                    className={`min-w-0 rounded-[2px] border px-1.5 py-1 text-left text-[10px] leading-tight break-words disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] font-semibold text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 6 Harmony rules */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              配色ルール（6種）
            </div>
            <div className="grid grid-cols-3 gap-1">
              {HARMONY_RULE_OPTIONS.map((opt) => {
                const active = config.harmonyRule === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`chc-rule-${opt.id}`}
                    aria-pressed={active}
                    disabled={editDisabled}
                    onClick={(e) => handleRuleClick(e, opt.id)}
                    onKeyDown={handleButtonKeyDown}
                    className={`min-w-0 rounded-[2px] border px-1 py-1 text-center text-[10px] break-words disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] font-semibold text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {opt.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 5 Vision modes */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              色覚シミュレーション（5種）
            </div>
            <div className="grid grid-cols-3 gap-1">
              {VISION_MODE_OPTIONS.map((opt) => {
                const active = config.visionMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`chc-vision-${opt.id}`}
                    aria-pressed={active}
                    disabled={editDisabled}
                    onClick={(e) => handleVisionClick(e, opt.id)}
                    onKeyDown={handleButtonKeyDown}
                    className={`min-w-0 rounded-[2px] border px-1 py-1 text-center text-[10px] break-words disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      active
                        ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] font-semibold text-[var(--tone-purple-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {opt.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Numeric controls (OkLCH + spread + tone contrast) */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            {NUMERIC_FIELDS.map((spec) => {
              const inputId = `${uid}-${spec.key}`;
              return (
                <div key={spec.key} className="space-y-0.5">
                  <div className="flex min-w-0 items-center justify-between gap-1 text-[10px]">
                    <label htmlFor={inputId} className="text-[var(--text-secondary)]">
                      {spec.label}
                    </label>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <input
                        id={inputId}
                        type="text"
                        inputMode="decimal"
                        data-testid={`chc-num-${spec.key}`}
                        disabled={editDisabled}
                        value={numDrafts[spec.key]}
                        onChange={(e) => {
                          const v = e.target.value;
                          setNumDrafts((prev) => ({ ...prev, [spec.key]: v }));
                        }}
                        onBlur={(e) => handleNumericBlur(spec, e.currentTarget.value)}
                        className="w-14 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      />
                      {spec.unit && (
                        <span className="w-3 text-[10px] text-[var(--text-muted)]">
                          {spec.unit}
                        </span>
                      )}
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label={`${spec.label} スライダー`}
                    data-testid={`chc-range-${spec.key}`}
                    disabled={editDisabled}
                    min={spec.min}
                    max={spec.max}
                    step={spec.step}
                    value={config[spec.key]}
                    onChange={(e) => {
                      const val = Number.parseFloat(e.target.value);
                      if (Number.isFinite(val)) {
                        applyPatch({ [spec.key]: val } as Partial<ColorHarmonyConfig>);
                      }
                    }}
                    className="h-1.5 w-full cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                  />
                </div>
              );
            })}
          </div>

          {/* KPI Metric Cards */}
          <div className="grid grid-cols-2 gap-1">
            <div
              data-testid="chc-metric-active"
              className="min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 text-[10px]"
            >
              <div className="text-[var(--text-muted)]">選択色覚 ({activeModeLabel})</div>
              <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                最小ΔE {evaluation.activeSummary.minPairDeltaE.toFixed(3)}
              </div>
              <div
                className={`mt-0.5 font-medium ${
                  evaluation.activeSummary.confusionRiskCount > 0
                    ? "text-[var(--status-warn)]"
                    : "text-[var(--status-ok)]"
                }`}
              >
                誤認リスク {evaluation.activeSummary.confusionRiskCount} / {evaluation.totalPairs}
              </div>
            </div>
            <div
              data-testid="chc-metric-worst"
              className="min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 text-[10px]"
            >
              <div className="text-[var(--text-muted)]">
                全3型最悪 (
                {evaluation.worstDeficiencyMode === "protanopia"
                  ? "1型P"
                  : evaluation.worstDeficiencyMode === "deuteranopia"
                    ? "2型D"
                    : "3型T"}
                )
              </div>
              <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                最小ΔE {evaluation.worstDeficiencyMinDeltaE.toFixed(3)}
              </div>
              <div
                className={`mt-0.5 font-medium ${
                  evaluation.worstDeficiencyRiskCount > 0
                    ? "text-[var(--status-warn)]"
                    : "text-[var(--status-ok)]"
                }`}
              >
                リスク {evaluation.worstDeficiencyRiskCount} (基準≥{CHC_CONFUSION_DELTA_E_THRESHOLD}
                )
              </div>
            </div>
            <div
              data-testid="chc-metric-wcag"
              className="col-span-2 flex min-w-0 flex-wrap items-center justify-between gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px]"
            >
              <span className="text-[var(--text-secondary)]">
                AA通常 {evaluation.activeSummary.aaNormalPassCount}/{evaluation.totalPairs}
              </span>
              <span className="text-[var(--text-secondary)]">
                AA大 {evaluation.activeSummary.aaLargePassCount}/{evaluation.totalPairs}
              </span>
              <span className="text-[var(--text-secondary)]">
                AAA {evaluation.activeSummary.aaaPassCount}/{evaluation.totalPairs}
              </span>
            </div>
          </div>

          {/* Live SVG 1: OKLCH Hue Wheel Harmony Diagram */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="mb-1 text-[10px] font-medium text-[var(--text-secondary)]">
              OKLCH 色相環ハーモニー配置図
            </div>
            <svg
              data-testid="chc-svg-wheel"
              viewBox="0 0 156 156"
              role="img"
              aria-label="OKLCH 色相環ハーモニー配置図"
              className="mx-auto block h-auto w-full max-w-[156px]"
            >
              <rect x="0" y="0" width="156" height="156" rx="4" fill="var(--bg-panel)" />
              <circle
                cx={wheelCx}
                cy={wheelCy}
                r={wheelR}
                fill="none"
                stroke="var(--border-default)"
                strokeWidth="1.5"
              />
              <circle
                cx={wheelCx}
                cy={wheelCy}
                r={wheelR * 0.5}
                fill="none"
                stroke="var(--border-subtle)"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
              {Array.from({ length: 12 }, (_, idx) => {
                const deg = idx * 30;
                const rad = ((deg - 90) * Math.PI) / 180;
                const rx = wheelCx + Math.cos(rad) * (wheelR + 7);
                const ry = wheelCy + Math.sin(rad) * (wheelR + 7);
                const dotColor = clampOklchToSrgb({ L: 0.72, C: 0.14, h: deg }).hex;
                return <circle key={deg} cx={rx} cy={ry} r="4" fill={dotColor} />;
              })}
              {wheelMarkers.map((m, idx) => (
                <g key={m.role}>
                  <line
                    x1={wheelCx}
                    y1={wheelCy}
                    x2={m.x}
                    y2={m.y}
                    stroke="var(--text-muted)"
                    strokeWidth="1"
                  />
                  <circle
                    data-testid={`chc-wheel-marker-${idx}`}
                    cx={m.x}
                    cy={m.y}
                    r={idx === 0 ? 7 : 5.5}
                    fill={m.simHex}
                    stroke="var(--text-primary)"
                    strokeWidth="1.5"
                  />
                </g>
              ))}
              <circle cx={wheelCx} cy={wheelCy} r="3" fill="var(--text-secondary)" />
            </svg>
          </div>

          {/* Live SVG 2: Standard vs Simulated Comparison Swatches + 5-Step Tone Ramp */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="mb-1 text-[10px] font-medium text-[var(--text-secondary)]">
              標準 vs {activeModeLabel} 比較 ＆ 5段階濃淡バー
            </div>
            <svg
              data-testid="chc-svg-compare"
              viewBox="0 0 220 92"
              role="img"
              aria-label="標準と選択色覚の比較スウォッチおよび5段階濃淡バー図"
              className="block h-auto w-full"
            >
              <rect x="0" y="0" width="220" height="92" rx="3" fill="var(--bg-panel)" />
              {evaluation.palette.map((sw, i) => {
                const x = 6 + i * 42;
                return (
                  <g key={sw.role}>
                    <rect
                      x={x}
                      y="6"
                      width="38"
                      height="24"
                      rx="2"
                      fill={sw.hex}
                      stroke="var(--border-default)"
                      strokeWidth="1"
                    />
                    <rect
                      x={x}
                      y="34"
                      width="38"
                      height="22"
                      rx="2"
                      fill={sw.simulatedHex}
                      stroke="var(--border-default)"
                      strokeWidth="1"
                    />
                  </g>
                );
              })}
              {evaluation.toneRamp.map((step, i) => {
                const x = 6 + i * 42;
                return (
                  <rect
                    key={step.step}
                    x={x}
                    y="66"
                    width="38"
                    height="18"
                    rx="2"
                    fill={step.simulatedHex}
                    stroke="var(--border-default)"
                    strokeWidth="1"
                  />
                );
              })}
            </svg>
            <div className="mt-1 grid grid-cols-5 gap-0.5 text-center font-mono text-[10px] text-[var(--text-muted)]">
              {evaluation.toneRamp.map((step) => (
                <span key={step.step}>{step.step}</span>
              ))}
            </div>
          </div>

          {/* WCAG 2.1 Pair Contrast Matrix Table (C(5,2)=10 pairs) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="mb-1 text-[10px] font-medium text-[var(--text-secondary)]">
              ペア間コントラスト適合表（10組）
            </div>
            <div data-testid="chc-pair-matrix" className="space-y-1">
              {evaluation.pairs.map((p) => (
                <div
                  key={`${p.indexA}-${p.indexB}`}
                  className="flex min-w-0 items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px]"
                >
                  <span className="flex min-w-0 items-center gap-1 text-[var(--text-primary)]">
                    <span
                      aria-hidden="true"
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-[1px] border border-[var(--border-default)]"
                      style={{ backgroundColor: p.simHexA }}
                    />
                    <span
                      aria-hidden="true"
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-[1px] border border-[var(--border-default)]"
                      style={{ backgroundColor: p.simHexB }}
                    />
                    <span className="break-words">{`${p.roleA}×${p.roleB}`}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 font-mono tabular-nums">
                    <span className="text-[var(--text-secondary)]">{p.ratio.toFixed(1)}:1</span>
                    <span
                      className={`rounded-[2px] border px-1 py-0 text-[10px] font-medium ${
                        p.passesAaa
                          ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                          : p.passesAaNormal
                            ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                            : p.passesAaLarge
                              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      }`}
                    >
                      {p.passesAaa
                        ? "AAA"
                        : p.passesAaNormal
                          ? "AA"
                          : p.passesAaLarge
                            ? "AA大"
                            : "不足"}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* 4-Format Exports + JSON Import */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              書き出し / 読込
            </div>
            <div className="grid grid-cols-2 gap-1">
              {(["json", "csv", "md", "svg"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`chc-export-${fmt}`}
                  disabled={disabled}
                  onClick={(e) => handleExport(e, fmt)}
                  onKeyDown={handleButtonKeyDown}
                  className="flex h-[24px] min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Download className="h-3 w-3 shrink-0" />
                  <span>{fmt.toUpperCase()} 書出</span>
                </button>
              ))}
            </div>
            <label
              htmlFor={fileInputId}
              className={`flex h-[24px] w-full cursor-pointer items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${
                editDisabled
                  ? "cursor-not-allowed border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                  : ""
              }`}
            >
              <Upload className="h-3 w-3 shrink-0" />
              <span>JSON パック読込</span>
            </label>
            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              accept=".json,application/json"
              data-testid="chc-import-input"
              disabled={editDisabled}
              onChange={handleImportFileChange}
              className="sr-only"
            />
          </div>
        </div>
      )}

      {/* Confirm modal (rendered outside body so clear_quarantine / clear_corruption stay usable while collapsed) */}
      {confirmState && !disabled && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={confirmTitleId}
          data-testid="chc-confirm-dialog"
          className="border-t border-[var(--border-default)] bg-[var(--bg-popover)] p-2.5 text-[10px] text-[var(--text-primary)]"
        >
          <div id={confirmTitleId} className="font-semibold break-words">
            {confirmTitle}
          </div>
          <p className="mt-1 leading-snug text-[var(--text-secondary)] break-words">
            {confirmDesc}
          </p>
          <div className="mt-2 flex flex-wrap justify-end gap-1.5">
            <button
              type="button"
              data-testid="chc-confirm-cancel"
              disabled={disabled}
              onClick={(e) => {
                if (disabled || e.currentTarget.disabled) return;
                setConfirmState(null);
              }}
              onKeyDown={handleButtonKeyDown}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="chc-confirm-ok"
              disabled={
                disabled ||
                ((confirmState.kind === "reset" || confirmState.kind === "import_json") &&
                  lockedScope)
              }
              onClick={handleConfirmExecute}
              onKeyDown={handleButtonKeyDown}
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
            >
              実行する
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
