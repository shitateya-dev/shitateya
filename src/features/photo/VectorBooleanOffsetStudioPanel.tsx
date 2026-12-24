import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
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
  evaluateVectorBoolean,
  exportVboCsv,
  exportVboMarkdown,
  exportVboPackJson,
  exportVboSvg,
  importVboPackJson,
  resolveVboPalette,
  roundTo,
  VBO_LINE_CAP_LABELS,
  VBO_LINE_JOIN_LABELS,
  VBO_MAX_IMPORT_BYTES,
  VBO_OP_LABELS,
  VBO_PRESETS,
  VBO_SHAPE_KIND_LABELS,
  VBO_SHAPE_NUMERIC_BOUNDS,
  VBO_STYLE_NUMERIC_BOUNDS,
  type VboShapeNumericField,
  type VboStyleNumericField,
  type VectorBooleanOffsetConfig,
  type VectorBooleanOp,
  type VectorBooleanPresetId,
  type VectorFillRule,
  type VectorLineCap,
  type VectorLineJoin,
  type VectorShapeKind,
  type VectorShapeParams,
  validateShapeNumericField,
  validateStrictVboLabel,
  validateStyleNumericField,
} from "./vectorBooleanOffsetEngine";
import { useVectorBooleanScope, vectorBooleanActions } from "./vectorBooleanOffsetStore";

export interface VectorBooleanOffsetStudioPanelProps {
  projectId?: string;
  layerName?: string;
  disabled?: boolean;
  defaultOpen?: boolean;
}

const DISABLED_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const BTN_CLASS = `flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`;

const BTN_ACTIVE_CLASS = `flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] font-semibold text-[var(--text-primary)] transition-colors ${DISABLED_CLASS}`;

const textEncoder = new TextEncoder();

type ConfirmActionKind =
  | { readonly kind: "reset" }
  | { readonly kind: "clear_quarantine" }
  | { readonly kind: "clear_corruption" }
  | { readonly kind: "import_json"; readonly rawJson: string; readonly sourceLabel: string };

const OP_LIST: readonly VectorBooleanOp[] = ["union", "subtract", "intersect", "exclude"];
const SHAPE_KIND_LIST: readonly VectorShapeKind[] = [
  "rounded_rect",
  "ellipse",
  "star",
  "polygon",
  "speech_tail",
  "diamond",
];
const LINE_CAP_LIST: readonly VectorLineCap[] = ["butt", "round", "square"];
const LINE_JOIN_LIST: readonly VectorLineJoin[] = ["miter", "round", "bevel"];

const SHAPE_FIELDS: readonly {
  readonly key: VboShapeNumericField;
  readonly step: number;
  readonly label: string;
}[] = [
  { key: "cx", step: 1, label: "X" },
  { key: "cy", step: 1, label: "Y" },
  { key: "width", step: 1, label: "幅" },
  { key: "height", step: 1, label: "高" },
  { key: "rotationDeg", step: 1, label: "回転" },
  { key: "cornerRadiusPct", step: 1, label: "角丸" },
  { key: "sides", step: 1, label: "辺数" },
  { key: "innerRadiusPct", step: 1, label: "内径" },
];

const STYLE_FIELDS: readonly {
  readonly key: VboStyleNumericField;
  readonly step: number;
  readonly unit: string;
}[] = [
  { key: "offsetPx", step: 1, unit: "px" },
  { key: "strokeWidthPx", step: 0.5, unit: "px" },
  { key: "dashLengthPx", step: 1, unit: "px" },
  { key: "dashGapPx", step: 1, unit: "px" },
  { key: "dashOffsetPx", step: 1, unit: "px" },
  { key: "miterLimit", step: 0.5, unit: "" },
];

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

export function VectorBooleanOffsetStudioPanel({
  projectId,
  layerName,
  disabled = false,
  defaultOpen = false,
}: VectorBooleanOffsetStudioPanelProps) {
  const uid = useId();
  const bodyId = `${uid}-body`;
  const labelInputId = `${uid}-label`;
  const fileInputId = `${uid}-file`;
  const confirmTitleId = `${uid}-confirm-title`;

  const snapshot = useVectorBooleanScope(projectId, layerName);
  const config = snapshot.config;
  const lockedScope = snapshot.quarantined || snapshot.storageCorrupted;
  const editDisabled = disabled || lockedScope;

  const [open, setOpen] = useState(defaultOpen);
  const [activeShapeTab, setActiveShapeTab] = useState<"base" | "op">("base");
  const [labelDraft, setLabelDraft] = useState(config.label);
  const [localError, setLocalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmActionKind | null>(null);

  const prevScopeKeyRef = useRef(snapshot.scopeKey);
  const confirmTokensRef = useRef<WeakSet<ConfirmActionKind>>(new WeakSet());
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
        // Ignore abort error on inactive reader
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
          // Ignore revoke failure during teardown
        }
      }
    }
    pendingUrlsRef.current.clear();
  }, [abortActiveReader]);

  // Reset transient UI state on scope change and keep label draft synced
  useEffect(() => {
    if (prevScopeKeyRef.current !== snapshot.scopeKey) {
      prevScopeKeyRef.current = snapshot.scopeKey;
      abortActiveReader();
      setConfirmState(null);
      setLocalError(null);
      setFeedback(null);
    }
    setLabelDraft(config.label);
  }, [snapshot.scopeKey, config.label, abortActiveReader]);

  // Cancel reader when collapsed or disabled; close body-scoped modals on collapse while keeping quarantine/corruption clear modal visible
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

  // Register LIFO Escape ONLY while confirm modal is visible (including collapsed quarantine/corruption clear)
  useEffect(() => {
    if (disabled || !confirmState) return;
    return registerModalEscapeHandler(() => {
      setConfirmState(null);
    });
  }, [disabled, confirmState]);

  const evalResult = useMemo(() => evaluateVectorBoolean(config), [config]);

  const showTransientFeedback = useCallback((msg: string) => {
    setFeedback(msg);
    const timer = setTimeout(() => {
      pendingTimersRef.current.delete(timer);
      setFeedback((cur) => (cur === msg ? null : cur));
    }, 4000);
    pendingTimersRef.current.add(timer);
  }, []);

  const guardButtonKeyDown = useCallback((e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "Enter" && e.key !== " ") {
      // Do not intercept global shortcuts like Ctrl+S, Alt+1, Cmd+S
      return;
    }
    if (isImeComposingKeyEvent(e) || e.repeat || e.altKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
    }
  }, []);

  const guardEditableKeyDown = useCallback((e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(e)) {
      e.stopPropagation();
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace" || e.key === "Escape" || e.key === "Enter") {
      e.stopPropagation();
    }
  }, []);

  const applyConfigUpdate = useCallback(
    (next: VectorBooleanOffsetConfig) => {
      if (disabled || lockedScope) return false;
      const res = vectorBooleanActions.updateConfig(snapshot.projectId, snapshot.layerName, next);
      if (!res.ok) {
        setFeedback(null);
        setLocalError(res.error);
        return false;
      }
      setLocalError(null);
      return true;
    },
    [disabled, lockedScope, snapshot.projectId, snapshot.layerName],
  );

  const handleLabelChange = (raw: string) => {
    if (editDisabled) return;
    setLabelDraft(raw);
    const res = validateStrictVboLabel(raw);
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    applyConfigUpdate({ ...config, label: res.value });
  };

  const handlePresetApply = (
    e: ReactMouseEvent<HTMLButtonElement>,
    presetId: VectorBooleanPresetId,
  ) => {
    if (editDisabled || e.currentTarget.disabled) return;
    const res = vectorBooleanActions.applyPreset(snapshot.projectId, snapshot.layerName, presetId);
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    const found = VBO_PRESETS.find((p) => p.id === presetId);
    showTransientFeedback(`「${found?.shortLabel ?? presetId}」を適用しました。`);
  };

  const handleOpChange = (e: ReactMouseEvent<HTMLButtonElement>, op: VectorBooleanOp) => {
    if (editDisabled || e.currentTarget.disabled || config.op === op) return;
    applyConfigUpdate({ ...config, op, presetId: null });
  };

  const handleFillRuleChange = (
    e: ReactMouseEvent<HTMLButtonElement>,
    fillRule: VectorFillRule,
  ) => {
    if (editDisabled || e.currentTarget.disabled || config.fillRule === fillRule) return;
    applyConfigUpdate({ ...config, fillRule, presetId: null });
  };

  const handleShapeChange = (target: "base" | "op", patch: Partial<VectorShapeParams>) => {
    if (editDisabled) return;
    const key = target === "base" ? "baseShape" : "opShape";
    const nextShape: VectorShapeParams = { ...config[key], ...patch };
    applyConfigUpdate({ ...config, [key]: nextShape, presetId: null });
  };

  const handleShapeNumericInput = (
    target: "base" | "op",
    field: VboShapeNumericField,
    raw: string,
  ) => {
    if (editDisabled) return;
    const res = validateShapeNumericField(field, raw);
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    handleShapeChange(target, { [field]: res.value });
  };

  const handleStyleNumericInput = (field: VboStyleNumericField, raw: string) => {
    if (editDisabled) return;
    const res = validateStyleNumericField(field, raw);
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    applyConfigUpdate({ ...config, [field]: res.value, presetId: null });
  };

  const handleUndo = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (editDisabled || e.currentTarget.disabled) return;
    const res = vectorBooleanActions.undo(snapshot.projectId, snapshot.layerName);
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    showTransientFeedback("1つ前の状態に戻しました。");
  };

  const handleRedo = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (editDisabled || e.currentTarget.disabled) return;
    const res = vectorBooleanActions.redo(snapshot.projectId, snapshot.layerName);
    if (!res.ok) {
      setFeedback(null);
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    showTransientFeedback("操作をやり直しました。");
  };

  const triggerDownload = useCallback(
    (content: string, filename: string, mimeType: string, label: string) => {
      if (disabled) return;
      if (
        typeof document === "undefined" ||
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function" ||
        typeof URL.revokeObjectURL !== "function"
      ) {
        setFeedback(null);
        setLocalError("この環境ではファイルの書き出しに対応していません。");
        return;
      }

      let objectUrl: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      try {
        const blob = new Blob([content], { type: mimeType });
        const createdUrl = URL.createObjectURL(blob);
        if (!isValidBlobUrl(createdUrl)) {
          const rawUrl = createdUrl as unknown;
          if (typeof rawUrl === "string" && rawUrl.length > 0) {
            try {
              URL.revokeObjectURL(rawUrl);
            } catch {
              // Ignore revoke failure on invalid URL
            }
          }
          throw new Error("invalid_blob_url");
        }
        objectUrl = createdUrl;
        pendingUrlsRef.current.add(objectUrl);
        anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = filename;
        if (anchor.style) {
          anchor.style.display = "none";
        }
        document.body.appendChild(anchor);
        anchor.click();
        setLocalError(null);
        showTransientFeedback(`${label} を書き出しました。`);
      } catch {
        setFeedback(null);
        setLocalError(`${label} の書き出しに失敗しました。`);
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // Ignore cleanup failure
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
    [disabled, showTransientFeedback],
  );

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    if (!file || editDisabled) return;

    // Abort any in-flight reader BEFORE 0B / size limit rejection so late onload cannot win
    abortActiveReader();

    if (file.size === 0) {
      setFeedback(null);
      setLocalError("空のファイルは読み込めません。");
      return;
    }
    if (file.size > VBO_MAX_IMPORT_BYTES) {
      setFeedback(null);
      setLocalError(
        `ファイルサイズが上限（${VBO_MAX_IMPORT_BYTES.toLocaleString("ja-JP")} B）を超えています。`,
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
      const result = reader.result;
      if (typeof result !== "string") {
        setFeedback(null);
        setLocalError("ファイル内容を文字列として読み取れませんでした。");
        return;
      }
      const rawBytes = textEncoder.encode(result).byteLength;
      if (rawBytes > VBO_MAX_IMPORT_BYTES) {
        setFeedback(null);
        setLocalError(
          `復号後のデータサイズが上限（${VBO_MAX_IMPORT_BYTES.toLocaleString("ja-JP")} B）を超えています。`,
        );
        return;
      }
      const strippedBom = result.startsWith("\uFEFF") ? result.slice(1) : result;
      if (strippedBom.trim().length === 0) {
        setFeedback(null);
        setLocalError("ファイル内容が空またはBOMのみのため読み込めません。");
        return;
      }
      const checkRes = importVboPackJson(result);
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
    if (confirmTokensRef.current.has(confirmState)) return;
    confirmTokensRef.current.add(confirmState);

    const action = confirmState;
    setConfirmState(null);

    if (action.kind === "clear_corruption") {
      const res = vectorBooleanActions.clearTopLevelCorruption();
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
      const res = vectorBooleanActions.clearScopeQuarantine(snapshot.projectId, snapshot.layerName);
      if (!res.ok) {
        setFeedback(null);
        setLocalError(res.error);
        return;
      }
      setLocalError(null);
      showTransientFeedback("このレイヤーの隔離を解除しました。");
      return;
    }

    if (action.kind === "reset") {
      if (lockedScope) return;
      const res = vectorBooleanActions.resetScope(snapshot.projectId, snapshot.layerName);
      if (!res.ok) {
        setFeedback(null);
        setLocalError(res.error);
        return;
      }
      setLocalError(null);
      showTransientFeedback("ベクターパス演算の設定を初期化しました。");
      return;
    }

    if (action.kind === "import_json") {
      if (lockedScope) return;
      const res = vectorBooleanActions.importPackJson(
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
      showTransientFeedback(`「${action.sourceLabel}」を取り込みました。`);
    }
  };

  // Single unified alert source (mutually exclusive with role="status")
  const alertMessage = snapshot.storageCorrupted
    ? (localError ?? snapshot.lastError ?? "保存データが破損しているため保護モードで起動中です。")
    : snapshot.quarantined
      ? (localError ?? snapshot.quarantineReason ?? "このレイヤーの保存データは隔離中です。")
      : (localError ?? snapshot.lastError);

  const activeShape = activeShapeTab === "base" ? config.baseShape : config.opShape;
  const { fillHex, strokeHex, offsetStrokeHex, bgHex } = resolveVboPalette(config);
  const activeStrokeW = Math.max(config.strokeWidthPx, 0);

  return (
    <div
      data-testid="vector-boolean-offset-panel"
      className="min-w-0 max-w-full space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-primary)]"
    >
      {/* Header Toggle (NOT <details> so alert banner & clear modal stay visible while collapsed) */}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        data-testid="vector-boolean-offset-toggle"
        onKeyDown={guardButtonKeyDown}
        onClick={(e) => {
          if (e.currentTarget.disabled) return;
          setOpen((prev) => !prev);
        }}
        className="flex w-full min-w-0 items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-left text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1 break-words">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" />
          )}
          <span className="break-words">パス演算・破線仕上げ</span>
        </span>
        <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] font-medium text-[var(--text-secondary)]">
          {VBO_OP_LABELS[config.op]}
        </span>
      </button>

      {/* Single mutually exclusive alert OR status banner — visible even when collapsed! */}
      {alertMessage ? (
        <div
          role="alert"
          data-testid="vbo-alert-banner"
          className="min-w-0 space-y-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1.5 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
        >
          <div className="flex items-start gap-1 break-words">
            <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{alertMessage}</span>
          </div>
          {snapshot.storageCorrupted && (
            <button
              type="button"
              disabled={disabled}
              data-testid="vbo-clear-corruption-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={(e) => {
                if (disabled || e.currentTarget.disabled) return;
                setConfirmState({ kind: "clear_corruption" });
              }}
              className={`w-full rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              破損データを初期化
            </button>
          )}
          {!snapshot.storageCorrupted && snapshot.quarantined && (
            <button
              type="button"
              disabled={disabled}
              data-testid="vbo-clear-quarantine-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={(e) => {
                if (disabled || e.currentTarget.disabled) return;
                setConfirmState({ kind: "clear_quarantine" });
              }}
              className={`w-full rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              隔離を解除
            </button>
          )}
        </div>
      ) : feedback ? (
        <div
          role="status"
          data-testid="vbo-status-banner"
          className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] leading-snug break-words text-[var(--text-primary)]"
        >
          {feedback}
        </div>
      ) : null}

      {/* Confirmation Modal (outside collapsible body so collapsed banner flows work identically) */}
      {confirmState && !disabled && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={confirmTitleId}
          data-testid="vbo-confirm-modal"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] p-2 text-[10px] text-[var(--tone-amber-fg)]"
        >
          <div id={confirmTitleId} className="font-semibold break-words text-[var(--text-primary)]">
            {confirmState.kind === "clear_corruption"
              ? "破損した保存領域を初期化しますか？"
              : confirmState.kind === "clear_quarantine"
                ? "このレイヤーの隔離を解除しますか？"
                : confirmState.kind === "reset"
                  ? "ベクターパス演算設定を初期化しますか？"
                  : `「${confirmState.sourceLabel}」の内容で上書き取り込みしますか？`}
          </div>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="vbo-confirm-cancel-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={() => setConfirmState(null)}
              className={BTN_CLASS}
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="vbo-confirm-ok-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={handleConfirmExecute}
              className={`rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              実行する
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Studio Body */}
      {open && (
        <div id={bodyId} data-testid="vbo-studio-body" className="min-w-0 space-y-1.5 pt-0.5">
          {/* Presets (6 use-case templates) */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">用途別見本</div>
            <div className="grid grid-cols-2 gap-1">
              {VBO_PRESETS.map((preset) => {
                const selected = config.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={editDisabled}
                    aria-pressed={selected}
                    title={preset.description}
                    data-testid={`vbo-preset-${preset.id}`}
                    onKeyDown={guardButtonKeyDown}
                    onClick={(e) => handlePresetApply(e, preset.id)}
                    className={`${selected ? BTN_ACTIVE_CLASS : BTN_CLASS} text-left break-words`}
                  >
                    <span className="break-words">{preset.shortLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Label & Guide toggle */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <label
              htmlFor={labelInputId}
              className="block text-[10px] font-medium text-[var(--text-secondary)]"
            >
              ラベル
            </label>
            <input
              id={labelInputId}
              type="text"
              value={labelDraft}
              disabled={editDisabled}
              data-testid="vbo-label-input"
              onKeyDown={guardEditableKeyDown}
              onChange={(e) => handleLabelChange(e.target.value)}
              className={`w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_CLASS}`}
            />
            <label className="flex cursor-pointer items-center justify-between gap-1.5 text-[10px] text-[var(--text-secondary)]">
              <span className="break-words">元シェイプ破線ガイド表示</span>
              <input
                type="checkbox"
                checked={config.showSourceGuides}
                disabled={editDisabled}
                data-testid="vbo-guides-toggle"
                onChange={(e) => {
                  if (editDisabled) return;
                  applyConfigUpdate({ ...config, showSourceGuides: e.target.checked });
                }}
                className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>
          </div>

          {/* Live SVG Preview */}
          <div
            data-testid="vbo-preview-frame"
            className="min-w-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1"
          >
            <svg
              data-testid="vbo-preview-svg"
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 100 100"
              role="img"
              aria-label={config.label || "ベクターパス演算プレビュー"}
              className="mx-auto block h-36 w-full max-w-[220px]"
            >
              <rect x="0" y="0" width="100" height="100" fill={bgHex} />
              {config.showSourceGuides && evalResult.basePathD && (
                <path
                  data-guide="base"
                  d={evalResult.basePathD}
                  fill="none"
                  stroke="var(--text-secondary)"
                  strokeWidth={0.6}
                  strokeDasharray="2 2"
                />
              )}
              {config.showSourceGuides && evalResult.opPathD && (
                <path
                  data-guide="op"
                  d={evalResult.opPathD}
                  fill="none"
                  stroke="var(--accent-focus)"
                  strokeWidth={0.6}
                  strokeDasharray="2 2"
                />
              )}
              {evalResult.resultPathD && (
                <path
                  data-role="result"
                  d={evalResult.resultPathD}
                  fill={fillHex}
                  fillRule={config.fillRule}
                  stroke={activeStrokeW > 0 ? strokeHex : "none"}
                  strokeWidth={activeStrokeW}
                  strokeDasharray={evalResult.strokeDasharray ?? undefined}
                  strokeDashoffset={config.dashOffsetPx}
                  strokeLinecap={config.lineCap}
                  strokeLinejoin={config.lineJoin}
                  strokeMiterlimit={config.miterLimit}
                />
              )}
              {Math.abs(config.offsetPx) > 1e-6 && evalResult.offsetPathD && (
                <path
                  data-role="offset"
                  d={evalResult.offsetPathD}
                  fill="none"
                  fillRule={config.fillRule}
                  stroke={offsetStrokeHex}
                  strokeWidth={
                    activeStrokeW > 0 ? roundTo(Math.max(0.8, activeStrokeW * 0.7), 2) : 0
                  }
                  strokeDasharray={evalResult.strokeDasharray ?? undefined}
                  strokeDashoffset={config.dashOffsetPx}
                  strokeLinecap={config.lineCap}
                  strokeLinejoin={config.lineJoin}
                  strokeMiterlimit={config.miterLimit}
                />
              )}
            </svg>
          </div>

          {/* Geometry Metrics Grid */}
          <div
            data-testid="vbo-metrics-grid"
            className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] tabular-nums"
          >
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="text-[var(--text-secondary)]">元A面積</span>
              <span data-testid="vbo-metric-base-area">{evalResult.metrics.baseArea}</span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="text-[var(--text-secondary)]">元B面積</span>
              <span data-testid="vbo-metric-op-area">{evalResult.metrics.opArea}</span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="text-[var(--text-secondary)]">重なり</span>
              <span data-testid="vbo-metric-intersect-area">
                {evalResult.metrics.intersectArea}
              </span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="text-[var(--text-secondary)]">演算面積</span>
              <span data-testid="vbo-metric-result-area">{evalResult.metrics.resultArea}</span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="text-[var(--text-secondary)]">周長</span>
              <span data-testid="vbo-metric-perimeter">{evalResult.metrics.perimeter}</span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="text-[var(--text-secondary)]">頂点数</span>
              <span data-testid="vbo-metric-vertices">{evalResult.metrics.vertexCount}</span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="text-[var(--text-secondary)]">輪郭数</span>
              <span data-testid="vbo-metric-contours">{evalResult.metrics.contourCount}</span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="text-[var(--text-secondary)]">オフセット</span>
              <span data-testid="vbo-metric-offset-area">{evalResult.metrics.offsetArea}</span>
            </div>
          </div>

          {/* Boolean Op & Fill Rule */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">パス演算</div>
            <div className="grid grid-cols-4 gap-1">
              {OP_LIST.map((op) => (
                <button
                  key={op}
                  type="button"
                  disabled={editDisabled}
                  aria-pressed={config.op === op}
                  data-testid={`vbo-op-${op}`}
                  onKeyDown={guardButtonKeyDown}
                  onClick={(e) => handleOpChange(e, op)}
                  className={config.op === op ? BTN_ACTIVE_CLASS : BTN_CLASS}
                >
                  <span className="break-words">{VBO_OP_LABELS[op]}</span>
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1 pt-0.5">
              {(["nonzero", "evenodd"] as const).map((rule) => (
                <button
                  key={rule}
                  type="button"
                  disabled={editDisabled}
                  aria-pressed={config.fillRule === rule}
                  data-testid={`vbo-fill-rule-${rule}`}
                  onKeyDown={guardButtonKeyDown}
                  onClick={(e) => handleFillRuleChange(e, rule)}
                  className={config.fillRule === rule ? BTN_ACTIVE_CLASS : BTN_CLASS}
                >
                  <span>{rule === "nonzero" ? "非ゼロ規則" : "偶奇規則"}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Shape Parameters (Base / Op tabs) */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                aria-pressed={activeShapeTab === "base"}
                data-testid="vbo-shape-tab-base"
                onKeyDown={guardButtonKeyDown}
                onClick={() => setActiveShapeTab("base")}
                className={activeShapeTab === "base" ? BTN_ACTIVE_CLASS : BTN_CLASS}
              >
                基準シェイプ (A)
              </button>
              <button
                type="button"
                aria-pressed={activeShapeTab === "op"}
                data-testid="vbo-shape-tab-op"
                onKeyDown={guardButtonKeyDown}
                onClick={() => setActiveShapeTab("op")}
                className={activeShapeTab === "op" ? BTN_ACTIVE_CLASS : BTN_CLASS}
              >
                演算シェイプ (B)
              </button>
            </div>
            <select
              aria-label="シェイプ種別"
              disabled={editDisabled}
              value={activeShape.kind}
              data-testid={`vbo-${activeShapeTab}-kind-select`}
              onChange={(e) =>
                handleShapeChange(activeShapeTab, { kind: e.target.value as VectorShapeKind })
              }
              className={`h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] ${DISABLED_CLASS}`}
            >
              {SHAPE_KIND_LIST.map((kind) => (
                <option key={kind} value={kind}>
                  {VBO_SHAPE_KIND_LABELS[kind]}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-1">
              {SHAPE_FIELDS.map((field) => {
                const bounds = VBO_SHAPE_NUMERIC_BOUNDS[field.key];
                return (
                  <label
                    key={field.key}
                    className="flex min-w-0 items-center justify-between gap-1 text-[10px]"
                  >
                    <span className="shrink-0 text-[var(--text-secondary)]">{field.label}</span>
                    <input
                      type="number"
                      min={bounds.min}
                      max={bounds.max}
                      step={field.step}
                      disabled={editDisabled}
                      value={activeShape[field.key]}
                      data-testid={`vbo-${activeShapeTab}-${field.key}`}
                      onKeyDown={guardEditableKeyDown}
                      onChange={(e) =>
                        handleShapeNumericInput(activeShapeTab, field.key, e.target.value)
                      }
                      className={`w-16 min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums ${DISABLED_CLASS}`}
                    />
                  </label>
                );
              })}
            </div>
          </div>

          {/* Offset & Stroke Finish */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              オフセット・破線・線端／角結合
            </div>
            <div className="grid grid-cols-2 gap-1">
              {STYLE_FIELDS.map((field) => {
                const bounds = VBO_STYLE_NUMERIC_BOUNDS[field.key];
                return (
                  <label
                    key={field.key}
                    className="flex min-w-0 items-center justify-between gap-1 text-[10px]"
                  >
                    <span className="shrink-0 break-words text-[var(--text-secondary)]">
                      {bounds.label}
                    </span>
                    <input
                      type="number"
                      min={bounds.min}
                      max={bounds.max}
                      step={field.step}
                      disabled={editDisabled}
                      value={config[field.key]}
                      data-testid={`vbo-style-${field.key}`}
                      onKeyDown={guardEditableKeyDown}
                      onChange={(e) => handleStyleNumericInput(field.key, e.target.value)}
                      className={`w-14 min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums ${DISABLED_CLASS}`}
                    />
                  </label>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-1">
              <label className="space-y-0.5 text-[10px]">
                <span className="block text-[var(--text-secondary)]">線端</span>
                <select
                  aria-label="線端形状"
                  disabled={editDisabled}
                  value={config.lineCap}
                  data-testid="vbo-line-cap-select"
                  onChange={(e) =>
                    applyConfigUpdate({
                      ...config,
                      lineCap: e.target.value as VectorLineCap,
                      presetId: null,
                    })
                  }
                  className={`h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] ${DISABLED_CLASS}`}
                >
                  {LINE_CAP_LIST.map((cap) => (
                    <option key={cap} value={cap}>
                      {VBO_LINE_CAP_LABELS[cap]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-0.5 text-[10px]">
                <span className="block text-[var(--text-secondary)]">角結合</span>
                <select
                  aria-label="角結合"
                  disabled={editDisabled}
                  value={config.lineJoin}
                  data-testid="vbo-line-join-select"
                  onChange={(e) =>
                    applyConfigUpdate({
                      ...config,
                      lineJoin: e.target.value as VectorLineJoin,
                      presetId: null,
                    })
                  }
                  className={`h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] ${DISABLED_CLASS}`}
                >
                  {LINE_JOIN_LIST.map((join) => (
                    <option key={join} value={join}>
                      {VBO_LINE_JOIN_LABELS[join]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {/* Undo / Redo / Reset */}
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              disabled={editDisabled || snapshot.undoCount === 0}
              data-testid="vbo-undo-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={handleUndo}
              className={BTN_CLASS}
            >
              <Undo2 className="h-2.5 w-2.5 shrink-0" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              disabled={editDisabled || snapshot.redoCount === 0}
              data-testid="vbo-redo-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={handleRedo}
              className={BTN_CLASS}
            >
              <Redo2 className="h-2.5 w-2.5 shrink-0" />
              <span>進む</span>
            </button>
            <button
              type="button"
              disabled={editDisabled}
              data-testid="vbo-reset-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={(e) => {
                if (editDisabled || e.currentTarget.disabled) return;
                setConfirmState({ kind: "reset" });
              }}
              className={BTN_CLASS}
            >
              <RotateCcw className="h-2.5 w-2.5 shrink-0" />
              <span>初期化</span>
            </button>
          </div>

          {/* Exports (4 formats) & JSON Import */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              書き出し・読み込み
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="vbo-export-svg-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={(e) => {
                  if (disabled || e.currentTarget.disabled) return;
                  triggerDownload(
                    exportVboSvg(config),
                    "vector-boolean-offset.svg",
                    "image/svg+xml;charset=utf-8",
                    "SVG",
                  );
                }}
                className={BTN_CLASS}
              >
                <FileCode2 className="h-2.5 w-2.5 shrink-0" />
                <span>SVG</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="vbo-export-json-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={(e) => {
                  if (disabled || e.currentTarget.disabled) return;
                  triggerDownload(
                    exportVboPackJson(config),
                    "vector-boolean-offset.json",
                    "application/json;charset=utf-8",
                    "JSON",
                  );
                }}
                className={BTN_CLASS}
              >
                <FileJson className="h-2.5 w-2.5 shrink-0" />
                <span>JSON</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="vbo-export-csv-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={(e) => {
                  if (disabled || e.currentTarget.disabled) return;
                  triggerDownload(
                    exportVboCsv(config),
                    "vector-boolean-offset.csv",
                    "text/csv;charset=utf-8",
                    "CSV",
                  );
                }}
                className={BTN_CLASS}
              >
                <FileSpreadsheet className="h-2.5 w-2.5 shrink-0" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="vbo-export-md-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={(e) => {
                  if (disabled || e.currentTarget.disabled) return;
                  triggerDownload(
                    exportVboMarkdown(config),
                    "vector-boolean-offset.md",
                    "text/markdown;charset=utf-8",
                    "Markdown",
                  );
                }}
                className={BTN_CLASS}
              >
                <FileText className="h-2.5 w-2.5 shrink-0" />
                <span>Markdown</span>
              </button>
            </div>
            <label
              htmlFor={fileInputId}
              className={`flex w-full cursor-pointer items-center justify-center gap-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] ${editDisabled ? "pointer-events-none border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]" : ""}`}
            >
              <Upload className="h-2.5 w-2.5 shrink-0" />
              <span>JSON設定を読み込む</span>
            </label>
            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              accept="application/json,.json"
              disabled={editDisabled}
              data-testid="vbo-import-file-input"
              onChange={handleImportFileChange}
              className="hidden"
            />
          </div>
        </div>
      )}
    </div>
  );
}
