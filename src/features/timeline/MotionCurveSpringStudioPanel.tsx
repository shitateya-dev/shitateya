import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  Redo2,
  RotateCcw,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  cloneMotionParams,
  createDefaultMotionParams,
  evaluateMotionCurve,
  exportMotionCsv,
  exportMotionJson,
  exportMotionMarkdown,
  exportMotionSvg,
  getMotionPreset,
  hasForbiddenControlChar,
  hasLoneSurrogate,
  MOTION_FPS_OPTIONS,
  MOTION_KOMA_STEPS,
  MOTION_LIMITS,
  MOTION_MODE_LABELS,
  MOTION_MODES,
  MOTION_PRESETS,
  MOTION_SIMULATION_LABEL,
  MOTION_SVG_DARK_PALETTE,
  MOTION_SVG_LIGHT_PALETTE,
  type MotionCurveParams,
  type MotionFps,
  type MotionKomaStep,
  type MotionMode,
  normalizeZero,
  parseMotionPackJson,
  utf8ByteLength,
  validateMotionLabel,
} from "./motionCurveSpringEngine";
import {
  getMotionScopeSnapshot,
  makeMotionScopeKey,
  motionCurveSpringStoreActions,
  useMotionScopeSnapshot,
} from "./motionCurveSpringStore";

export interface MotionCurveSpringStudioPanelProps {
  readonly projectId?: string;
  readonly clipId?: string;
  readonly disabled?: boolean;
  readonly defaultOpen?: boolean;
}

type ConfirmAction =
  | { readonly kind: "import_json"; readonly params: MotionCurveParams; readonly summary: string }
  | { readonly kind: "clear_quarantine"; readonly scopeKey: string }
  | { readonly kind: "clear_corruption" }
  | { readonly kind: "reset_defaults"; readonly scopeKey: string };

type NoticeState =
  | { readonly kind: "alert"; readonly message: string }
  | { readonly kind: "status"; readonly message: string }
  | null;

const DISABLED_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const BTN_BASE = `inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`;

const INPUT_BASE = `min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_CLASS}`;

const SELECT_BASE = `min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_CLASS}`;

const OBJECT_URL_REVOKE_DELAY_MS = 1_500;
const CONFIRM_EXECUTED_TOKENS = new WeakSet<object>();

export function isSafeBlobUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0) return false;
  if (!url.startsWith("blob:")) return false;
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c <= 0x20 || (c >= 0x7f && c <= 0x9f)) return false;
  }
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function normalizeNumericInput(raw: string): string | null {
  if (hasForbiddenControlChar(raw) || hasLoneSurrogate(raw)) return null;
  return raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/＋/g, "+")
    .replace(/[－−]/g, "-");
}

function parseStrictBoundedNumber(
  raw: string,
  min: number,
  max: number,
  label: string,
  integerOnly = false,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  const norm = normalizeNumericInput(raw);
  if (norm === null) {
    return { ok: false, message: `${label}に制御文字または不正文字は使用できません。` };
  }
  if (norm.length === 0) {
    return { ok: false, message: `${label}を入力してください（${min}〜${max}）。` };
  }
  if (norm.includes("ー")) {
    return { ok: false, message: `${label}に長音記号「ー」は使用できません。` };
  }
  const re = integerOnly ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
  if (!re.test(norm)) {
    return { ok: false, message: `${label}は正しい数値で入力してください（${min}〜${max}）。` };
  }
  const n = Number(norm);
  if (!Number.isFinite(n)) {
    return { ok: false, message: `${label}は有限値で入力してください（${min}〜${max}）。` };
  }
  if (n < min || n > max) {
    return { ok: false, message: `${label}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: normalizeZero(n) };
}

function isLightDocumentTheme(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement?.getAttribute("data-theme") === "light";
}

function finiteSvg(n: number): string {
  return Number.isFinite(n) ? normalizeZero(n).toFixed(2) : "0.00";
}

interface NumericDraftFieldProps {
  readonly id: string;
  readonly testId: string;
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly integerOnly?: boolean;
  readonly step?: number;
  readonly disabled: boolean;
  readonly scopeKey: string;
  readonly onCommit: (next: number) => void;
  readonly onError: (message: string) => void;
  readonly onClearError: () => void;
}

function NumericDraftField({
  id,
  testId,
  label,
  value,
  min,
  max,
  integerOnly = false,
  step = 0.05,
  disabled,
  scopeKey,
  onCommit,
  onError,
  onClearError,
}: NumericDraftFieldProps) {
  const [draft, setDraft] = useState<string>(String(value));
  const [invalid, setInvalid] = useState(false);
  const focusedRef = useRef(false);

  const prevScopeRef = useRef(scopeKey);
  const prevValueRef = useRef(value);
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey || !Object.is(prevValueRef.current, value)) {
      prevScopeRef.current = scopeKey;
      prevValueRef.current = value;
      setDraft(String(value));
      setInvalid(false);
    }
  }, [scopeKey, value]);

  const attemptCommit = (raw: string): void => {
    if (disabled) return;
    const res = parseStrictBoundedNumber(raw, min, max, label, integerOnly);
    if (!res.ok) {
      setInvalid(true);
      onError(res.message);
      return;
    }
    setInvalid(false);
    onClearError();
    if (!Object.is(res.value, normalizeZero(value))) {
      onCommit(res.value);
    } else {
      setDraft(String(res.value));
    }
  };

  return (
    <label
      htmlFor={id}
      className="flex min-w-0 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]"
    >
      <span className="break-words leading-tight">{label}</span>
      <input
        id={id}
        type="text"
        inputMode={integerOnly ? "numeric" : "decimal"}
        data-testid={testId}
        data-step={String(step)}
        value={draft}
        disabled={disabled}
        aria-invalid={invalid ? "true" : undefined}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          setDraft(e.target.value);
        }}
        onBlur={(e: FocusEvent<HTMLInputElement>) => {
          focusedRef.current = false;
          attemptCommit(e.target.value);
        }}
        onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
          if (isImeComposingStudioKey(e)) return;
          if (e.key === "Enter" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            attemptCommit(draft);
          } else if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            setDraft(String(value));
            setInvalid(false);
            onClearError();
          }
        }}
        className={`${INPUT_BASE} h-[22px] w-full ${invalid ? "border-[var(--status-danger)]" : ""}`}
      />
    </label>
  );
}

export function MotionCurveSpringStudioPanel({
  projectId,
  clipId,
  disabled = false,
  defaultOpen = false,
}: MotionCurveSpringStudioPanelProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "_");
  const scopeKey = useMemo(() => makeMotionScopeKey(projectId, clipId), [projectId, clipId]);
  const snapshot = useMotionScopeSnapshot(scopeKey);

  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [notice, setNotice] = useState<NoticeState>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [confirmScopeKey, setConfirmScopeKey] = useState<string>(scopeKey);
  const [labelDraft, setLabelDraft] = useState<string>(snapshot.params.label);
  const [labelInvalid, setLabelInvalid] = useState(false);

  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const isProtected = snapshot.readOnlyCacheCorrupted || snapshot.quarantined;
  const isProtectedRef = useRef(isProtected);
  isProtectedRef.current = isProtected;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const selfAbortedReadersRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const confirmLockRef = useRef(false);
  const pendingObjectUrlsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const blockedKeyTargetRef = useRef<EventTarget | null>(null);
  const mountedRef = useRef(true);

  const abortActiveReader = useCallback((isSelfAbort = true) => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      if (isSelfAbort) {
        selfAbortedReadersRef.current.add(reader);
      }
      try {
        reader.abort();
      } catch {
        // Ignore abort errors on completed/inactive readers
      }
    }
  }, []);

  const clearConfirmModal = useCallback(() => {
    confirmLockRef.current = false;
    setConfirmAction(null);
  }, []);

  const clearAllObjectUrls = useCallback(() => {
    for (const [url, timer] of pendingObjectUrlsRef.current.entries()) {
      clearTimeout(timer);
      if (isSafeBlobUrl(url)) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke error
        }
      }
    }
    pendingObjectUrlsRef.current.clear();
  }, []);

  // Unmount cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader(true);
      clearAllObjectUrls();
      blockedKeyTargetRef.current = null;
    };
  }, [abortActiveReader, clearAllObjectUrls]);

  // Reset local state & abort reader on scope switch
  const lastResetScopeRef = useRef(scopeKey);
  useEffect(() => {
    if (lastResetScopeRef.current === scopeKey) return;
    lastResetScopeRef.current = scopeKey;
    abortActiveReader(true);
    blockedKeyTargetRef.current = null;
    clearConfirmModal();
    setNotice(null);
    setLabelDraft(getMotionScopeSnapshot(scopeKey).params.label);
    setLabelInvalid(false);
  }, [scopeKey, abortActiveReader, clearConfirmModal]);

  // Sync label draft when committed value changes externally (Undo/Redo/Preset/Import)
  useEffect(() => {
    setLabelDraft(snapshot.params.label);
    setLabelInvalid(false);
  }, [snapshot.params.label]);

  // Abort reader & close non-recovery confirm modal when protected / disabled / collapsed
  useEffect(() => {
    if (disabled || isProtected || !isOpen) {
      abortActiveReader(true);
      if (
        confirmAction &&
        (disabled ||
          (isProtected &&
            confirmAction.kind !== "clear_quarantine" &&
            confirmAction.kind !== "clear_corruption") ||
          (!isOpen &&
            confirmAction.kind !== "clear_quarantine" &&
            confirmAction.kind !== "clear_corruption"))
      ) {
        clearConfirmModal();
      }
    }
    if (disabled || isProtected) {
      blockedKeyTargetRef.current = null;
    }
  }, [disabled, isProtected, isOpen, confirmAction, abortActiveReader, clearConfirmModal]);

  // Register LIFO Escape handler ONLY while confirm modal is open (never window.addEventListener)
  useEffect(() => {
    if (!confirmAction) return;
    return registerModalEscapeHandler(() => {
      clearConfirmModal();
    });
  }, [confirmAction, clearConfirmModal]);

  const setAlertNotice = useCallback((message: string) => {
    setNotice({ kind: "alert", message });
  }, []);

  const setStatusNotice = useCallback((message: string) => {
    setNotice({ kind: "status", message });
  }, []);

  const clearNotice = useCallback(() => {
    setNotice(null);
  }, []);

  // Dual-sided button keyboard guard (IME / repeat / modifier keys)
  const handleButtonKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLButtonElement>, guardProtected = false) => {
      const btn = e.currentTarget;
      const isTriggerKey = e.key === "Enter" || e.key === " ";
      if (!isTriggerKey) {
        // Never block global shortcuts such as Ctrl+S, Alt+1, Cmd+S
        return;
      }
      if (
        disabledRef.current ||
        btn.disabled ||
        (guardProtected && isProtectedRef.current) ||
        isImeComposingStudioKey(e) ||
        e.repeat ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey
      ) {
        blockedKeyTargetRef.current = btn;
        e.preventDefault();
        e.stopPropagation();
      }
    },
    [],
  );

  const handleButtonKeyUp = useCallback((e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (blockedKeyTargetRef.current === e.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const handleButtonBlur = useCallback((e: FocusEvent<HTMLButtonElement>) => {
    if (blockedKeyTargetRef.current === e.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const consumeBlockedKeyClick = useCallback((e: ReactMouseEvent<HTMLButtonElement>): boolean => {
    if (blockedKeyTargetRef.current === e.currentTarget) {
      blockedKeyTargetRef.current = null;
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    if (disabledRef.current || e.currentTarget.disabled) {
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    return false;
  }, []);

  const openConfirmModal = useCallback((action: ConfirmAction) => {
    if (disabledRef.current) return;
    // Never block on hasActiveModalEscapeHandler() so nested LIFO Escape works cleanly
    setConfirmScopeKey(scopeKeyRef.current);
    confirmLockRef.current = false;
    setConfirmAction(action);
  }, []);

  const commitParams = useCallback(
    (next: MotionCurveParams, successMsg?: string) => {
      if (disabledRef.current) return;
      const res = motionCurveSpringStoreActions.commit(scopeKeyRef.current, next);
      if (!res.ok) {
        setAlertNotice(res.error ?? "設定の更新に失敗しました。");
        return;
      }
      if (successMsg) setStatusNotice(successMsg);
      else clearNotice();
    },
    [setAlertNotice, setStatusNotice, clearNotice],
  );

  const patchParams = useCallback(
    (patch: Partial<MotionCurveParams>, successMsg?: string) => {
      const latest = getMotionScopeSnapshot(scopeKeyRef.current).params;
      commitParams({ ...latest, ...patch }, successMsg);
    },
    [commitParams],
  );

  const executeConfirm = useCallback(
    (e: ReactMouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(e)) return;
      const action = confirmAction;
      if (!action) return;
      // Scope re-check at execution time
      if (confirmScopeKey !== scopeKeyRef.current) {
        clearConfirmModal();
        setAlertNotice("対象スコープが切り替わったため確認操作を中断しました。");
        return;
      }
      // Same-batch double-click prevention via WeakSet + lock ref
      if (confirmLockRef.current || CONFIRM_EXECUTED_TOKENS.has(action)) {
        return;
      }
      confirmLockRef.current = true;
      CONFIRM_EXECUTED_TOKENS.add(action);

      let result: { readonly ok: boolean; readonly error: string | null } = {
        ok: true,
        error: null,
      };
      let okMsg = "操作を完了しました。";

      if (action.kind === "import_json") {
        result = motionCurveSpringStoreActions.commit(confirmScopeKey, action.params);
        okMsg = "モーション設定 JSON を読み込みました。";
      } else if (action.kind === "clear_quarantine") {
        result = motionCurveSpringStoreActions.clearScopeQuarantine(action.scopeKey);
        okMsg = "このスコープの隔離を解除しました。";
      } else if (action.kind === "clear_corruption") {
        result = motionCurveSpringStoreActions.clearTopLevelCorruption();
        okMsg = "破損した保存データを初期化して保護を解除しました。";
      } else if (action.kind === "reset_defaults") {
        result = motionCurveSpringStoreActions.commit(action.scopeKey, createDefaultMotionParams());
        okMsg = "既定のモーション設定へ戻しました。";
      }

      if (!result.ok) {
        // Re-issue a fresh token object so retry is safe while keeping the old token consumed in WeakSet
        confirmLockRef.current = false;
        setConfirmAction({ ...action });
        setAlertNotice(result.error ?? "操作に失敗しロールバックしました。");
        return;
      }

      clearConfirmModal();
      setStatusNotice(okMsg);
    },
    [
      confirmAction,
      confirmScopeKey,
      consumeBlockedKeyClick,
      clearConfirmModal,
      setAlertNotice,
      setStatusNotice,
    ],
  );

  // Safe Blob URL download with 3-point validation and try/finally cleanup
  const triggerDownload = useCallback(
    (content: string, mimeType: string, filename: string, okMessage: string) => {
      if (disabledRef.current) return;
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        setAlertNotice("この環境ではファイルダウンロードを作成できません。");
        return;
      }
      let createdUrl: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      try {
        const blob = new Blob([content], { type: mimeType });
        const rawUrl = URL.createObjectURL(blob);
        if (!isSafeBlobUrl(rawUrl)) {
          setAlertNotice("不正なダウンロード URL が生成されたため中止しました。");
          return;
        }
        createdUrl = rawUrl;
        anchor = document.createElement("a");
        anchor.href = createdUrl;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        setStatusNotice(okMessage);
      } catch (err) {
        setAlertNotice(
          err instanceof Error
            ? `書き出しに失敗しました: ${err.message}`
            : "書き出しに失敗しました。",
        );
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // Ignore detach errors
          }
        }
        if (createdUrl && isSafeBlobUrl(createdUrl)) {
          const urlToRevoke = createdUrl;
          const timer = setTimeout(() => {
            pendingObjectUrlsRef.current.delete(urlToRevoke);
            try {
              URL.revokeObjectURL(urlToRevoke);
            } catch {
              // Ignore revoke errors
            }
          }, OBJECT_URL_REVOKE_DELAY_MS);
          pendingObjectUrlsRef.current.set(urlToRevoke, timer);
        }
      }
    },
    [setAlertNotice, setStatusNotice],
  );

  const evaluation = useMemo(() => evaluateMotionCurve(snapshot.params), [snapshot.params]);

  const handleExport = useCallback(
    (format: "json" | "csv" | "md" | "svg") => {
      if (disabledRef.current) return;
      if (format === "json") {
        const text = exportMotionJson(snapshot.params, scopeKeyRef.current);
        triggerDownload(
          text,
          "application/json;charset=utf-8",
          "motion-curve-spring.json",
          "JSON パックを書き出しました。",
        );
      } else if (format === "csv") {
        const csv = exportMotionCsv(evaluation);
        triggerDownload(
          csv,
          "text/csv;charset=utf-8",
          "motion-frames.csv",
          "フレーム数値表 CSV を書き出しました。",
        );
      } else if (format === "md") {
        const mdRes = exportMotionMarkdown(evaluation);
        if (!mdRes.ok) {
          setAlertNotice(mdRes.error);
          return;
        }
        triggerDownload(
          mdRes.markdown,
          "text/markdown;charset=utf-8",
          "motion-spec.md",
          "Markdown モーション仕様書を書き出しました。",
        );
      } else {
        const palette = isLightDocumentTheme() ? MOTION_SVG_LIGHT_PALETTE : MOTION_SVG_DARK_PALETTE;
        const svg = exportMotionSvg(evaluation, palette);
        triggerDownload(
          svg,
          "image/svg+xml;charset=utf-8",
          "motion-graphs.svg",
          "値／速度グラフ SVG を書き出しました。",
        );
      }
    },
    [snapshot.params, evaluation, triggerDownload, setAlertNotice],
  );

  const handleFileChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const input = e.target;
      // Snapshot BEFORE abortActiveReader() because real-browser live FileList is cleared if value="" runs during sync onabort
      const selectedFile = input.files && input.files.length > 0 ? input.files[0] : null;
      abortActiveReader(true);

      const resetInput = () => {
        try {
          input.value = "";
        } catch {
          // Ignore reset errors in test stubs
        }
      };

      if (!selectedFile) {
        resetInput();
        return;
      }
      if (disabledRef.current || isProtectedRef.current) {
        resetInput();
        setAlertNotice("保護中または操作無効状態のため JSON を読み込めません。");
        return;
      }
      const file = selectedFile;
      if (file.size <= 0) {
        resetInput();
        setAlertNotice("空ファイル（0 B）は読み込めません。");
        return;
      }
      if (file.size > MOTION_LIMITS.maxJsonBytes) {
        resetInput();
        setAlertNotice(
          `JSON ファイルサイズ（${file.size} B）が上限（${MOTION_LIMITS.maxJsonBytes} B）を超えています。`,
        );
        return;
      }

      const expectedScope = scopeKeyRef.current;
      const myGen = readerGenRef.current;
      const reader = new FileReader();
      activeReaderRef.current = reader;

      reader.onload = () => {
        if (!mountedRef.current || myGen !== readerGenRef.current) return;
        activeReaderRef.current = null;
        resetInput();

        const latestSnap = getMotionScopeSnapshot(expectedScope);
        if (
          !isOpenRef.current ||
          disabledRef.current ||
          isProtectedRef.current ||
          scopeKeyRef.current !== expectedScope ||
          latestSnap.readOnlyCacheCorrupted ||
          latestSnap.quarantined
        ) {
          return;
        }
        if (typeof reader.result !== "string") {
          setAlertNotice("ファイル内容を文字列として読み取れませんでした。");
          return;
        }
        if (utf8ByteLength(reader.result) > MOTION_LIMITS.maxJsonBytes) {
          setAlertNotice("復号後 JSON サイズが上限（1 MiB）を超えています。");
          return;
        }
        const parsed = parseMotionPackJson(reader.result);
        if (!parsed.ok) {
          setAlertNotice(parsed.error);
          return;
        }
        openConfirmModal({
          kind: "import_json",
          params: cloneMotionParams(parsed.params),
          summary: `${parsed.params.label || MOTION_MODE_LABELS[parsed.params.mode]}（${parsed.params.fps}fps / ${parsed.params.komaStep}コマ打ち）`,
        });
      };

      reader.onabort = () => {
        const isSelf = selfAbortedReadersRef.current.has(reader);
        selfAbortedReadersRef.current.delete(reader);
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (!isSelf && myGen === readerGenRef.current) {
          resetInput();
          if (mountedRef.current) {
            setAlertNotice("JSON ファイルの読み込みが中断されました。");
          }
        }
      };

      reader.onerror = () => {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (myGen === readerGenRef.current) resetInput();
        if (mountedRef.current && myGen === readerGenRef.current) {
          setAlertNotice("JSON ファイルの読み込みに失敗しました。");
        }
      };

      try {
        reader.readAsText(file, "utf-8");
      } catch (err) {
        activeReaderRef.current = null;
        resetInput();
        setAlertNotice(
          err instanceof Error
            ? `読込開始に失敗しました: ${err.message}`
            : "読込開始に失敗しました。",
        );
      }
    },
    [abortActiveReader, openConfirmModal, setAlertNotice],
  );

  // Exclusive single role="alert" vs role="status" message computation
  const bannerAlertMessage = snapshot.readOnlyCacheCorrupted
    ? `保存データ全体が破損しているため読取専用保護中です（生データ保持）。${snapshot.lastError ? ` ${snapshot.lastError}` : ""}`
    : snapshot.quarantined
      ? "このスコープのデータが破損しているため隔離保護中です。解除するまで編集できません。"
      : notice?.kind === "alert"
        ? notice.message
        : null;

  const statusMessage =
    bannerAlertMessage === null && notice?.kind === "status" ? notice.message : null;

  // Live SVG geometry
  const graphGeometry = useMemo(() => {
    const W = 320;
    const H = 120;
    const padL = 28;
    const padR = 10;
    const padT = 10;
    const padB = 18;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const T = Math.max(0.001, evaluation.params.durationSec);

    const rawMinV = Math.min(
      0,
      evaluation.metrics.minValue,
      evaluation.params.y1,
      evaluation.params.y2,
    );
    const rawMaxV = Math.max(
      1.15,
      evaluation.metrics.maxValue,
      evaluation.params.y1,
      evaluation.params.y2,
    );
    const vSpan = Math.max(0.4, rawMaxV - rawMinV);
    const vMin = rawMinV - vSpan * 0.08;
    const vMax = rawMaxV + vSpan * 0.12;

    const mapVX = (t: number) => padL + Math.max(0, Math.min(1, t / T)) * plotW;
    const mapVY = (v: number) => padT + plotH - ((v - vMin) / Math.max(1e-6, vMax - vMin)) * plotH;

    const valuePath = evaluation.chartSamples
      .map(
        (s, idx) =>
          `${idx === 0 ? "M" : "L"}${finiteSvg(mapVX(s.timeSec))},${finiteSvg(mapVY(s.value))}`,
      )
      .join(" ");

    const stepParts: string[] = [];
    for (let i = 0; i < evaluation.bakedFrames.length; i++) {
      const f = evaluation.bakedFrames[i];
      const x = finiteSvg(mapVX(f.timeSec));
      const y = finiteSvg(mapVY(f.value));
      if (i === 0) stepParts.push(`M${x},${y}`);
      else
        stepParts.push(`L${x},${finiteSvg(mapVY(evaluation.bakedFrames[i - 1].value))} L${x},${y}`);
    }

    let sMin = 0;
    let sMax = 0;
    let peakSample = evaluation.chartSamples[0] ?? {
      timeSec: 0,
      value: 0,
      velocity: 0,
      normalizedT: 0,
    };
    for (const s of evaluation.chartSamples) {
      if (s.velocity < sMin) sMin = s.velocity;
      if (s.velocity > sMax) sMax = s.velocity;
      if (Math.abs(s.velocity) > Math.abs(peakSample.velocity)) peakSample = s;
    }
    const sAbs = Math.max(0.5, Math.abs(sMin), Math.abs(sMax));
    const spdLo = sMin < 0 ? -sAbs * 1.12 : -sAbs * 0.12;
    const spdHi = sAbs * 1.16;
    const mapSX = (t: number) => padL + Math.max(0, Math.min(1, t / T)) * plotW;
    const mapSY = (vel: number) =>
      padT + plotH - ((vel - spdLo) / Math.max(1e-6, spdHi - spdLo)) * plotH;

    const speedPath = evaluation.chartSamples
      .map(
        (s, idx) =>
          `${idx === 0 ? "M" : "L"}${finiteSvg(mapSX(s.timeSec))},${finiteSvg(mapSY(s.velocity))}`,
      )
      .join(" ");

    const bandTop = mapVY(1 + MOTION_LIMITS.settlingBand);
    const bandBot = mapVY(1 - MOTION_LIMITS.settlingBand);

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      valuePath,
      stepPath: stepParts.join(" "),
      speedPath,
      targetY: mapVY(1),
      zeroValY: mapVY(0),
      zeroSpdY: mapSY(0),
      bandY: Math.min(bandTop, bandBot),
      bandH: Math.max(2, Math.abs(bandBot - bandTop)),
      overY: mapVY(evaluation.metrics.maxValue),
      peakX: mapSX(peakSample.timeSec),
      peakY: mapSY(peakSample.velocity),
      p1x: mapVX(evaluation.params.x1 * T),
      p1y: mapVY(evaluation.params.y1),
      p2x: mapVX(evaluation.params.x2 * T),
      p2y: mapVY(evaluation.params.y2),
      p0x: mapVX(0),
      p0y: mapVY(0),
      p3x: mapVX(T),
      p3y: mapVY(1),
      dots: evaluation.bakedFrames.map((f) => ({
        frame: f.frame,
        cx: mapVX(f.timeSec),
        cy: mapVY(f.value),
        isDup: f.isHeldDuplicate,
      })),
      impulseBars: evaluation.bakedFrames.map((f) => ({
        frame: f.frame,
        x: mapSX(f.timeSec),
        y1: mapSY(0),
        y2: mapSY(f.discreteVelocity),
      })),
    };
  }, [evaluation]);

  const { params, metrics, presetId, bakedFrames } = evaluation;
  const controlDisabled = disabled || isProtected;
  const statusToneClass =
    metrics.convergenceStatus === "ok"
      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
      : metrics.convergenceStatus === "warn"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";

  return (
    <div
      data-testid="motion-curve-spring-panel"
      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]"
    >
      {/* Header toggle button */}
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={`${uid}-body`}
        disabled={disabled}
        data-testid="motion-curve-spring-toggle"
        onKeyDown={(e) => handleButtonKeyDown(e, false)}
        onKeyUp={handleButtonKeyUp}
        onBlur={handleButtonBlur}
        onClick={(e) => {
          if (consumeBlockedKeyClick(e)) return;
          setIsOpen((prev) => !prev);
        }}
        className={`flex w-full items-center justify-between gap-1.5 rounded-[2px] px-2 py-1.5 text-left text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Activity className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="break-words leading-tight">
            モーション曲線・物理バネ・コマ打ちスタジオ
          </span>
        </span>
        <span
          className={`shrink-0 rounded-[2px] border px-1 py-0.5 text-[10px] font-medium ${statusToneClass}`}
        >
          {metrics.convergenceStatus.toUpperCase()}
        </span>
      </button>

      {/* Always-visible corruption / quarantine / alert banner (even when collapsed or parent disabled!) */}
      {bannerAlertMessage !== null && (
        <div
          role="alert"
          data-testid="motion-curve-spring-alert"
          className="mx-2 mb-1.5 flex flex-col gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words leading-snug">{bannerAlertMessage}</span>
          </div>
          {snapshot.readOnlyCacheCorrupted && (
            <button
              type="button"
              disabled={disabled}
              data-testid="motion-clear-corruption-btn"
              onKeyDown={(e) => handleButtonKeyDown(e, false)}
              onKeyUp={handleButtonKeyUp}
              onBlur={handleButtonBlur}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e)) return;
                openConfirmModal({ kind: "clear_corruption" });
              }}
              className={`${BTN_BASE} self-start border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]`}
            >
              破損データを初期化して解除
            </button>
          )}
          {!snapshot.readOnlyCacheCorrupted && snapshot.quarantined && (
            <button
              type="button"
              disabled={disabled}
              data-testid="motion-clear-quarantine-btn"
              onKeyDown={(e) => handleButtonKeyDown(e, false)}
              onKeyUp={handleButtonKeyUp}
              onBlur={handleButtonBlur}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e)) return;
                openConfirmModal({ kind: "clear_quarantine", scopeKey });
              }}
              className={`${BTN_BASE} self-start border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]`}
            >
              このスコープの隔離を解除
            </button>
          )}
        </div>
      )}

      {statusMessage !== null && (
        <div
          role="status"
          data-testid="motion-curve-spring-status"
          className="mx-2 mb-1.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)] break-words"
        >
          {statusMessage}
        </div>
      )}

      {/* Always-visible confirm modal (including while collapsed for quarantine/corruption recovery) */}
      {confirmAction !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${uid}-confirm-title`}
          data-testid="motion-confirm-modal"
          className="mx-2 mb-2 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--bg-popover)] p-2 text-[10px] text-[var(--text-primary)]"
        >
          <div id={`${uid}-confirm-title`} className="mb-1 font-semibold break-words">
            {confirmAction.kind === "import_json"
              ? "JSON 設定を読み込みますか？"
              : confirmAction.kind === "clear_quarantine"
                ? "このスコープの隔離を解除しますか？"
                : confirmAction.kind === "clear_corruption"
                  ? "破損データを初期化して保護解除しますか？"
                  : "既定設定へ戻しますか？"}
          </div>
          <p className="mb-2 text-[10px] text-[var(--text-secondary)] break-words">
            {confirmAction.kind === "import_json"
              ? `対象: ${confirmAction.summary}`
              : confirmAction.kind === "clear_quarantine"
                ? "破損していたこのスコープの隔離記録を削除し、既定値から再開します。"
                : confirmAction.kind === "clear_corruption"
                  ? "破損した保存領域（通常・隔離）を完全に初期化して保護を解除します。"
                  : "現在のスコープ設定を標準イージーイーズへ戻します（やり直し履歴から復元できます）。"}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={disabled}
              data-testid="motion-confirm-ok"
              onKeyDown={(e) => handleButtonKeyDown(e, false)}
              onKeyUp={handleButtonKeyUp}
              onBlur={handleButtonBlur}
              onClick={executeConfirm}
              className={`${BTN_BASE} border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]`}
            >
              実行する
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="motion-confirm-cancel"
              onKeyDown={(e) => handleButtonKeyDown(e, false)}
              onKeyUp={handleButtonKeyUp}
              onBlur={handleButtonBlur}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e)) return;
                clearConfirmModal();
              }}
              className={BTN_BASE}
            >
              キャンセル
            </button>
          </div>
        </div>
      )}

      {/* Expanded studio body */}
      {isOpen && (
        <div
          id={`${uid}-body`}
          data-testid="motion-curve-spring-body"
          className="space-y-2 border-t border-[var(--border-subtle)] p-2 text-[10px]"
        >
          <div className="text-[10px] text-[var(--text-muted)] break-words">
            {MOTION_SIMULATION_LABEL}
          </div>

          {/* Preset selector */}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="font-medium text-[var(--text-secondary)]">プロ演出見本</span>
              <span
                data-testid="motion-active-preset-badge"
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
              >
                {presetId ? getMotionPreset(presetId).name : "カスタム"}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1">
              {MOTION_PRESETS.map((preset) => {
                const active = presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={controlDisabled}
                    data-testid={`motion-preset-${preset.id}`}
                    aria-pressed={active}
                    title={preset.description}
                    onKeyDown={(e) => handleButtonKeyDown(e, true)}
                    onKeyUp={handleButtonKeyUp}
                    onBlur={handleButtonBlur}
                    onClick={(e) => {
                      if (consumeBlockedKeyClick(e)) return;
                      commitParams(
                        cloneMotionParams(preset.params),
                        `見本「${preset.name}」を適用しました。`,
                      );
                    }}
                    className={`min-h-[24px] rounded-[2px] border px-1.5 py-0.5 text-left text-[10px] leading-tight break-words ${DISABLED_CLASS} ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {preset.name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Label + Undo/Redo/Reset */}
          <div className="flex flex-wrap items-end gap-1.5">
            <label
              htmlFor={`${uid}-label`}
              className="flex min-w-0 flex-1 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]"
            >
              <span>モーション名</span>
              <input
                id={`${uid}-label`}
                type="text"
                data-testid="motion-label-input"
                value={labelDraft}
                disabled={controlDisabled}
                aria-invalid={labelInvalid ? "true" : undefined}
                onChange={(e) => setLabelDraft(e.target.value)}
                onBlur={() => {
                  if (controlDisabled) return;
                  const res = validateMotionLabel(labelDraft);
                  if (!res.ok) {
                    setLabelInvalid(true);
                    setAlertNotice(res.error);
                    return;
                  }
                  setLabelInvalid(false);
                  if (res.value !== params.label) patchParams({ label: res.value });
                }}
                onKeyDown={(e) => {
                  if (isImeComposingStudioKey(e)) return;
                  if (e.key === "Enter" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    const res = validateMotionLabel(labelDraft);
                    if (!res.ok) {
                      setLabelInvalid(true);
                      setAlertNotice(res.error);
                      return;
                    }
                    setLabelInvalid(false);
                    patchParams({ label: res.value });
                  }
                }}
                className={`${INPUT_BASE} h-[22px] w-full font-sans ${labelInvalid ? "border-[var(--status-danger)]" : ""}`}
              />
            </label>
            <button
              type="button"
              disabled={controlDisabled || !snapshot.canUndo}
              data-testid="motion-undo-btn"
              title="元に戻す"
              onKeyDown={(e) => handleButtonKeyDown(e, true)}
              onKeyUp={handleButtonKeyUp}
              onBlur={handleButtonBlur}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e)) return;
                const res = motionCurveSpringStoreActions.undo(scopeKeyRef.current);
                if (!res.ok) setAlertNotice(res.error ?? "元に戻す操作に失敗しました。");
                else setStatusNotice("元に戻しました。");
              }}
              className={`${BTN_BASE} h-[22px]`}
            >
              <Undo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={controlDisabled || !snapshot.canRedo}
              data-testid="motion-redo-btn"
              title="やり直す"
              onKeyDown={(e) => handleButtonKeyDown(e, true)}
              onKeyUp={handleButtonKeyUp}
              onBlur={handleButtonBlur}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e)) return;
                const res = motionCurveSpringStoreActions.redo(scopeKeyRef.current);
                if (!res.ok) setAlertNotice(res.error ?? "やり直し操作に失敗しました。");
                else setStatusNotice("やり直しました。");
              }}
              className={`${BTN_BASE} h-[22px]`}
            >
              <Redo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={controlDisabled}
              data-testid="motion-reset-btn"
              title="既定値へ戻す"
              onKeyDown={(e) => handleButtonKeyDown(e, true)}
              onKeyUp={handleButtonKeyUp}
              onBlur={handleButtonBlur}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e)) return;
                openConfirmModal({ kind: "reset_defaults", scopeKey });
              }}
              className={`${BTN_BASE} h-[22px]`}
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          </div>

          {/* Mode + Timing + Koma controls */}
          <div className="grid grid-cols-2 gap-1.5">
            <label
              htmlFor={`${uid}-mode`}
              className="flex min-w-0 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]"
            >
              <span>モーション方式</span>
              <select
                id={`${uid}-mode`}
                data-testid="motion-mode-select"
                value={params.mode}
                disabled={controlDisabled}
                onChange={(e) => patchParams({ mode: e.target.value as MotionMode })}
                className={`${SELECT_BASE} h-[22px] w-full`}
              >
                {MOTION_MODES.map((m) => (
                  <option key={m} value={m}>
                    {MOTION_MODE_LABELS[m]}
                  </option>
                ))}
              </select>
            </label>
            <NumericDraftField
              id={`${uid}-duration`}
              testId="motion-duration-input"
              label="持続時間 (s)"
              value={params.durationSec}
              min={MOTION_LIMITS.durationSecMin}
              max={MOTION_LIMITS.durationSecMax}
              step={0.1}
              disabled={controlDisabled}
              scopeKey={scopeKey}
              onCommit={(durationSec) => patchParams({ durationSec })}
              onError={setAlertNotice}
              onClearError={clearNotice}
            />
            <label
              htmlFor={`${uid}-fps`}
              className="flex min-w-0 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]"
            >
              <span>フレームレート</span>
              <select
                id={`${uid}-fps`}
                data-testid="motion-fps-select"
                value={String(params.fps)}
                disabled={controlDisabled}
                onChange={(e) => patchParams({ fps: Number(e.target.value) as MotionFps })}
                className={`${SELECT_BASE} h-[22px] w-full`}
              >
                {MOTION_FPS_OPTIONS.map((f) => (
                  <option key={f} value={f}>
                    {f} fps
                  </option>
                ))}
              </select>
            </label>
            <label
              htmlFor={`${uid}-koma`}
              className="flex min-w-0 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]"
            >
              <span>コマ打ち</span>
              <select
                id={`${uid}-koma`}
                data-testid="motion-koma-select"
                value={String(params.komaStep)}
                disabled={controlDisabled}
                onChange={(e) =>
                  patchParams({ komaStep: Number(e.target.value) as MotionKomaStep })
                }
                className={`${SELECT_BASE} h-[22px] w-full`}
              >
                {MOTION_KOMA_STEPS.map((k) => (
                  <option key={k} value={k}>
                    {k} コマ打ち ({k}s)
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Mode-specific parameter inputs */}
          {(params.mode === "cubic_bezier" || params.mode === "stepped_koma") && (
            <div className="grid grid-cols-2 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
              <NumericDraftField
                id={`${uid}-x1`}
                testId="motion-bezier-x1"
                label="P1.x (0..1)"
                value={params.x1}
                min={MOTION_LIMITS.xMin}
                max={MOTION_LIMITS.xMax}
                disabled={controlDisabled}
                scopeKey={scopeKey}
                onCommit={(x1) => patchParams({ x1 })}
                onError={setAlertNotice}
                onClearError={clearNotice}
              />
              <NumericDraftField
                id={`${uid}-y1`}
                testId="motion-bezier-y1"
                label="P1.y (-1.5..2.5)"
                value={params.y1}
                min={MOTION_LIMITS.yMin}
                max={MOTION_LIMITS.yMax}
                disabled={controlDisabled}
                scopeKey={scopeKey}
                onCommit={(y1) => patchParams({ y1 })}
                onError={setAlertNotice}
                onClearError={clearNotice}
              />
              <NumericDraftField
                id={`${uid}-x2`}
                testId="motion-bezier-x2"
                label="P2.x (0..1)"
                value={params.x2}
                min={MOTION_LIMITS.xMin}
                max={MOTION_LIMITS.xMax}
                disabled={controlDisabled}
                scopeKey={scopeKey}
                onCommit={(x2) => patchParams({ x2 })}
                onError={setAlertNotice}
                onClearError={clearNotice}
              />
              <NumericDraftField
                id={`${uid}-y2`}
                testId="motion-bezier-y2"
                label="P2.y (-1.5..2.5)"
                value={params.y2}
                min={MOTION_LIMITS.yMin}
                max={MOTION_LIMITS.yMax}
                disabled={controlDisabled}
                scopeKey={scopeKey}
                onCommit={(y2) => patchParams({ y2 })}
                onError={setAlertNotice}
                onClearError={clearNotice}
              />
            </div>
          )}

          {params.mode === "spring_physics" && (
            <div className="grid grid-cols-2 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
              <NumericDraftField
                id={`${uid}-stiffness`}
                testId="motion-spring-stiffness"
                label="剛性 k (10..2000)"
                value={params.stiffness}
                min={MOTION_LIMITS.stiffnessMin}
                max={MOTION_LIMITS.stiffnessMax}
                step={10}
                disabled={controlDisabled}
                scopeKey={scopeKey}
                onCommit={(stiffness) => patchParams({ stiffness })}
                onError={setAlertNotice}
                onClearError={clearNotice}
              />
              <NumericDraftField
                id={`${uid}-damping`}
                testId="motion-spring-damping"
                label="減衰 c (1..200)"
                value={params.damping}
                min={MOTION_LIMITS.dampingMin}
                max={MOTION_LIMITS.dampingMax}
                step={1}
                disabled={controlDisabled}
                scopeKey={scopeKey}
                onCommit={(damping) => patchParams({ damping })}
                onError={setAlertNotice}
                onClearError={clearNotice}
              />
              <NumericDraftField
                id={`${uid}-mass`}
                testId="motion-spring-mass"
                label="質量 m (0.1..10)"
                value={params.mass}
                min={MOTION_LIMITS.massMin}
                max={MOTION_LIMITS.massMax}
                step={0.1}
                disabled={controlDisabled}
                scopeKey={scopeKey}
                onCommit={(mass) => patchParams({ mass })}
                onError={setAlertNotice}
                onClearError={clearNotice}
              />
              <NumericDraftField
                id={`${uid}-vel`}
                testId="motion-spring-velocity"
                label="初速度 v0 (-20..20)"
                value={params.initialVelocity}
                min={MOTION_LIMITS.initialVelocityMin}
                max={MOTION_LIMITS.initialVelocityMax}
                step={0.5}
                disabled={controlDisabled}
                scopeKey={scopeKey}
                onCommit={(initialVelocity) => patchParams({ initialVelocity })}
                onError={setAlertNotice}
                onClearError={clearNotice}
              />
            </div>
          )}

          {params.mode === "elastic_bounce" && (
            <div className="grid grid-cols-2 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
              <NumericDraftField
                id={`${uid}-restitution`}
                testId="motion-bounce-restitution"
                label="反発係数 e (0.1..0.92)"
                value={params.restitution}
                min={MOTION_LIMITS.restitutionMin}
                max={MOTION_LIMITS.restitutionMax}
                step={0.05}
                disabled={controlDisabled}
                scopeKey={scopeKey}
                onCommit={(restitution) => patchParams({ restitution })}
                onError={setAlertNotice}
                onClearError={clearNotice}
              />
              <NumericDraftField
                id={`${uid}-bounces`}
                testId="motion-bounce-count"
                label="バウンド回数 (1..8)"
                value={params.bounceCount}
                min={MOTION_LIMITS.bounceCountMin}
                max={MOTION_LIMITS.bounceCountMax}
                integerOnly
                step={1}
                disabled={controlDisabled}
                scopeKey={scopeKey}
                onCommit={(bounceCount) => patchParams({ bounceCount })}
                onError={setAlertNotice}
                onClearError={clearNotice}
              />
            </div>
          )}

          {/* Key metrics cards */}
          <div className="grid grid-cols-2 gap-1">
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-muted)]">オーバーシュート</div>
              <div
                data-testid="motion-metric-overshoot"
                className="font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)]"
              >
                {metrics.overshootPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-muted)]">整定時間 (±0.5%)</div>
              <div
                data-testid="motion-metric-settling"
                className="font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)]"
              >
                {metrics.settlingTimeSec === null
                  ? "未収束"
                  : `${metrics.settlingTimeSec.toFixed(3)}s`}
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-muted)]">最大速度</div>
              <div
                data-testid="motion-metric-peak-speed"
                className="font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)]"
              >
                {metrics.peakSpeed.toFixed(2)} /s
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-muted)]">
                {metrics.zeta !== null ? "減衰比 ζ / 段数" : "ユニーク段数 / 変化"}
              </div>
              <div
                data-testid="motion-metric-steps"
                className="font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)]"
              >
                {metrics.zeta !== null
                  ? `ζ=${metrics.zeta.toFixed(2)} · ${metrics.uniqueStepCount}`
                  : `${metrics.uniqueStepCount} / ${metrics.changedFrameCount}`}
              </div>
            </div>
          </div>

          <div
            className={`rounded-[2px] border px-2 py-1 text-[10px] break-words ${statusToneClass}`}
          >
            {metrics.convergenceReason}
          </div>

          {/* Value Graph SVG */}
          <div className="overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
              <span>値グラフ x(t)</span>
              <span className="font-mono text-[10px] text-[var(--text-muted)]">目標 1.0 ±0.5%</span>
            </div>
            <svg
              data-testid="motion-value-graph-svg"
              viewBox={`0 0 ${graphGeometry.W} ${graphGeometry.H}`}
              role="img"
              aria-label="値グラフ x(t)"
              className="block h-auto w-full"
            >
              <rect
                x={graphGeometry.padL}
                y={graphGeometry.bandY}
                width={graphGeometry.plotW}
                height={graphGeometry.bandH}
                fill="var(--tone-emerald-bg)"
              />
              <line
                x1={graphGeometry.padL}
                y1={graphGeometry.zeroValY}
                x2={graphGeometry.padL + graphGeometry.plotW}
                y2={graphGeometry.zeroValY}
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              <line
                x1={graphGeometry.padL}
                y1={graphGeometry.targetY}
                x2={graphGeometry.padL + graphGeometry.plotW}
                y2={graphGeometry.targetY}
                stroke="var(--status-ok)"
                strokeWidth="1"
                strokeDasharray="4 3"
              />
              {metrics.overshootPct > 0.01 && (
                <line
                  x1={graphGeometry.padL}
                  y1={graphGeometry.overY}
                  x2={graphGeometry.padL + graphGeometry.plotW}
                  y2={graphGeometry.overY}
                  stroke="var(--status-danger)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
              )}
              {(params.mode === "cubic_bezier" || params.mode === "stepped_koma") && (
                <g>
                  <line
                    x1={graphGeometry.p0x}
                    y1={graphGeometry.p0y}
                    x2={graphGeometry.p1x}
                    y2={graphGeometry.p1y}
                    stroke="var(--bezier-p1-fg)"
                    strokeWidth="1"
                    strokeDasharray="3 2"
                  />
                  <circle
                    cx={graphGeometry.p1x}
                    cy={graphGeometry.p1y}
                    r="3.5"
                    fill="var(--bezier-p1-fg)"
                  />
                  <line
                    x1={graphGeometry.p3x}
                    y1={graphGeometry.p3y}
                    x2={graphGeometry.p2x}
                    y2={graphGeometry.p2y}
                    stroke="var(--bezier-p2-fg)"
                    strokeWidth="1"
                    strokeDasharray="3 2"
                  />
                  <circle
                    cx={graphGeometry.p2x}
                    cy={graphGeometry.p2y}
                    r="3.5"
                    fill="var(--bezier-p2-fg)"
                  />
                </g>
              )}
              <path
                d={graphGeometry.valuePath}
                fill="none"
                stroke="var(--accent-focus)"
                strokeWidth="1.8"
              />
              {(params.komaStep > 1 || params.mode === "stepped_koma") && (
                <path
                  d={graphGeometry.stepPath}
                  fill="none"
                  stroke="var(--tone-emerald-fg)"
                  strokeWidth="1.4"
                />
              )}
              {graphGeometry.dots.map((d) => (
                <circle
                  key={d.frame}
                  cx={d.cx}
                  cy={d.cy}
                  r={d.isDup ? 1.8 : 2.3}
                  fill={
                    params.komaStep > 1 || params.mode === "stepped_koma"
                      ? "var(--tone-emerald-fg)"
                      : "var(--accent-focus)"
                  }
                />
              ))}
              <text x="4" y={graphGeometry.targetY + 3} fill="var(--text-muted)" fontSize="10">
                1.0
              </text>
              <text x="4" y={graphGeometry.zeroValY + 3} fill="var(--text-muted)" fontSize="10">
                0.0
              </text>
              <text
                x={graphGeometry.padL}
                y={graphGeometry.H - 4}
                fill="var(--text-muted)"
                fontSize="10"
              >
                0s
              </text>
              <text
                x={graphGeometry.padL + graphGeometry.plotW}
                y={graphGeometry.H - 4}
                textAnchor="end"
                fill="var(--text-muted)"
                fontSize="10"
              >
                {params.durationSec.toFixed(2)}s
              </text>
            </svg>
          </div>

          {/* Speed Graph SVG */}
          <div className="overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
            <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
              <span>速度グラフ v(t)</span>
              <span className="font-mono text-[10px] text-[var(--text-muted)]">
                {params.mode === "stepped_koma"
                  ? "連続速度＋コマ差分速度"
                  : "連続速度（ピーク丸印）"}
              </span>
            </div>
            <svg
              data-testid="motion-speed-graph-svg"
              viewBox={`0 0 ${graphGeometry.W} ${graphGeometry.H}`}
              role="img"
              aria-label="速度グラフ v(t)"
              className="block h-auto w-full"
            >
              <line
                x1={graphGeometry.padL}
                y1={graphGeometry.zeroSpdY}
                x2={graphGeometry.padL + graphGeometry.plotW}
                y2={graphGeometry.zeroSpdY}
                stroke="var(--border-default)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              {params.mode === "stepped_koma" &&
                graphGeometry.impulseBars.map((bar) => (
                  <line
                    key={bar.frame}
                    x1={bar.x}
                    y1={bar.y1}
                    x2={bar.x}
                    y2={bar.y2}
                    stroke="var(--tone-emerald-fg)"
                    strokeWidth="2"
                  />
                ))}
              <path
                d={graphGeometry.speedPath}
                fill="none"
                stroke="var(--bezier-p2-fg)"
                strokeWidth="1.8"
              />
              <circle
                cx={graphGeometry.peakX}
                cy={graphGeometry.peakY}
                r="3.8"
                fill="var(--status-danger)"
              />
              <text x="4" y={graphGeometry.zeroSpdY + 3} fill="var(--text-muted)" fontSize="10">
                0
              </text>
              <text
                x={graphGeometry.padL}
                y={graphGeometry.H - 4}
                fill="var(--text-muted)"
                fontSize="10"
              >
                0s
              </text>
              <text
                x={graphGeometry.padL + graphGeometry.plotW}
                y={graphGeometry.H - 4}
                textAnchor="end"
                fill="var(--text-muted)"
                fontSize="10"
              >
                {params.durationSec.toFixed(2)}s
              </text>
            </svg>
          </div>

          {/* Baked frame preview table (compact scrollable) */}
          <div className="max-h-28 overflow-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
            <table className="w-full border-collapse text-right font-mono text-[10px] tabular-nums">
              <thead className="bg-[var(--bg-subbar)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-1.5 py-0.5 font-medium">F</th>
                  <th className="px-1.5 py-0.5 font-medium">保持</th>
                  <th className="px-1.5 py-0.5 font-medium">値</th>
                  <th className="px-1.5 py-0.5 font-medium">速度</th>
                </tr>
              </thead>
              <tbody>
                {bakedFrames.slice(0, 12).map((f) => (
                  <tr
                    key={f.frame}
                    className={`border-t border-[var(--border-subtle)] ${f.isHeldDuplicate ? "text-[var(--text-muted)]" : "text-[var(--text-primary)]"}`}
                  >
                    <td className="px-1.5 py-0.5">{f.frame}</td>
                    <td className="px-1.5 py-0.5">{f.heldFrame}</td>
                    <td className="px-1.5 py-0.5">{f.value.toFixed(3)}</td>
                    <td className="px-1.5 py-0.5">{f.velocity.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Export / Import footer */}
          <div className="flex flex-wrap gap-1">
            {(["json", "csv", "md", "svg"] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                disabled={disabled}
                data-testid={`motion-export-${fmt}`}
                onKeyDown={(e) => handleButtonKeyDown(e, false)}
                onKeyUp={handleButtonKeyUp}
                onBlur={handleButtonBlur}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e)) return;
                  handleExport(fmt);
                }}
                className={BTN_BASE}
              >
                <Download className="h-3 w-3" />
                {fmt.toUpperCase()}
              </button>
            ))}
            <button
              type="button"
              disabled={controlDisabled}
              data-testid="motion-import-json-btn"
              onKeyDown={(e) => handleButtonKeyDown(e, true)}
              onKeyUp={handleButtonKeyUp}
              onBlur={handleButtonBlur}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e)) return;
                fileInputRef.current?.click();
              }}
              className={`${BTN_BASE} ml-auto`}
            >
              <Upload className="h-3 w-3" />
              JSON 読込
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              disabled={controlDisabled}
              data-testid="motion-import-file-input"
              onChange={handleFileChange}
              className={`hidden ${DISABLED_CLASS}`}
            />
          </div>
        </div>
      )}
    </div>
  );
}
