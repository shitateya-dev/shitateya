import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  Film,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  ShieldCheck,
  SkipBack,
  SkipForward,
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
  computeCadencePlan,
  computeInterpolationComparison,
  DEFAULT_OCCLUSION_THRESHOLD_PX,
  DEFAULT_SCENE_CUT_THRESHOLD,
  exportOpticalFlowCsv,
  exportOpticalFlowMarkdown,
  exportOpticalFlowPackJson,
  exportOpticalFlowSvg,
  getOpticalFlowModeMeta,
  hasSingleLineControlChar,
  MAX_INPUT_FRAMES,
  MAX_OCCLUSION_THRESHOLD_PX,
  MAX_PACK_JSON_BYTES,
  MAX_PYRAMID_LEVELS,
  MAX_SCENE_CUT_THRESHOLD,
  MAX_SHUTTER_ANGLE_DEG,
  MAX_SMOOTHING_ITERATIONS,
  MAX_SPEED_FACTOR,
  MIN_INPUT_FRAMES,
  MIN_OCCLUSION_THRESHOLD_PX,
  MIN_PYRAMID_LEVELS,
  MIN_SCENE_CUT_THRESHOLD,
  MIN_SHUTTER_ANGLE_DEG,
  MIN_SMOOTHING_ITERATIONS,
  MIN_SPEED_FACTOR,
  mapBaseInterpolationToStudioMode,
  mapStudioModeToBaseInterpolation,
  OPTICAL_FLOW_FPS_PRESETS,
  OPTICAL_FLOW_MODES,
  OPTICAL_FLOW_PRESETS,
  type OpticalFlowFps,
  type OpticalFlowInterpolationMode,
  type OpticalFlowRetimeSettings,
  parseOpticalFlowPackJson,
  utf8ByteLength,
} from "./opticalFlowRetimeEngine";
import { makeOpticalFlowScopeKey, opticalFlowRetimeStore } from "./opticalFlowRetimeStore";
import type { FrameInterpolationMode } from "./speedRampCurve";

export interface OpticalFlowRetimePanelProps {
  readonly projectId?: string;
  readonly clipId: string;
  readonly baseInterpolation: FrameInterpolationMode;
  readonly onSyncBaseInterpolation?: (mode: FrameInterpolationMode) => void;
  readonly disabled?: boolean;
  readonly defaultOpen?: boolean;
}

const DISABLED_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const OBJECT_URL_REVOKE_DELAY_MS = 1_500;
const CONFIRM_APPLIED_TOKENS = new WeakSet<object>();

function normalizeNumericText(raw: string): string | null {
  if (hasSingleLineControlChar(raw)) return null;
  return raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/＋/g, "+")
    .replace(/[－−]/g, "-");
}

function validateStrictNumber(
  raw: string,
  options: {
    readonly min: number;
    readonly max: number;
    readonly integerOnly: boolean;
    readonly label: string;
    readonly unit: string;
  },
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  const { min, max, integerOnly, label, unit } = options;
  const normalized = normalizeNumericText(raw);
  if (normalized === null) {
    return { ok: false, message: `${label}に制御文字は使用できません。` };
  }
  if (normalized.length === 0) {
    return { ok: false, message: `${label}を入力してください（${min}〜${max}${unit}）。` };
  }
  if (normalized.includes("ー")) {
    return { ok: false, message: `${label}に長音記号「ー」は使用できません。` };
  }
  const pattern = integerOnly ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
  if (!pattern.test(normalized)) {
    return {
      ok: false,
      message: integerOnly
        ? `${label}は ${min}〜${max}${unit} の整数で入力してください。`
        : `${label}は ${min}〜${max}${unit} の数値で入力してください。`,
    };
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return {
      ok: false,
      message: `${label}は ${min}〜${max}${unit} の範囲内で入力してください。`,
    };
  }
  return { ok: true, value: parsed };
}

function isButtonActivationBlocked(e: ReactKeyboardEvent<HTMLElement>): boolean {
  if (isImeComposingStudioKey(e)) return true;
  if (e.repeat) return true;
  if (e.ctrlKey || e.metaKey || e.altKey) return true;
  return false;
}

interface PendingImportConfirmation {
  readonly token: object;
  readonly sourceName: string;
  readonly scopeKey: string;
  readonly settings: OpticalFlowRetimeSettings;
}

interface NumericDraftFieldProps {
  readonly id: string;
  readonly testId: string;
  readonly label: string;
  readonly value: number;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly integerOnly: boolean;
  readonly resetKey: string;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly onInvalid: (message: string) => void;
  readonly onClearInvalid: () => void;
  readonly onCommit: (next: number) => void;
  readonly hintText?: string;
}

function NumericDraftField({
  id,
  testId,
  label,
  value,
  unit,
  min,
  max,
  step,
  integerOnly,
  resetKey,
  disabled,
  invalid,
  onInvalid,
  onClearInvalid,
  onCommit,
  hintText,
}: NumericDraftFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const cancelRef = useRef(false);
  const settledRef = useRef(false);
  const prevResetKeyRef = useRef(resetKey);

  const setBothDraft = (next: string | null) => {
    draftRef.current = next;
    setDraft(next);
  };

  useEffect(() => {
    if (disabled || prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      draftRef.current = null;
      setDraft(null);
      cancelRef.current = false;
      settledRef.current = false;
    }
  }, [disabled, resetKey]);

  const commitValue = (raw: string, blurOnEnter: boolean, target: HTMLInputElement) => {
    if (settledRef.current || draftRef.current === null) return;
    const res = validateStrictNumber(raw, { min, max, integerOnly, label, unit });
    if (!res.ok) {
      onInvalid(res.message);
      return;
    }
    settledRef.current = true;
    onClearInvalid();
    setBothDraft(null);
    if (Math.abs(res.value - value) > 1e-12) {
      onCommit(res.value);
    }
    if (blurOnEnter) {
      target.blur();
    }
  };

  return (
    <div className="min-w-0 space-y-0.5">
      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
        <label htmlFor={id} className="text-[var(--text-secondary)]">
          {label}
        </label>
        <div className="flex items-center gap-1">
          <input
            id={id}
            data-testid={testId}
            type="text"
            inputMode={integerOnly ? "numeric" : "decimal"}
            disabled={disabled}
            aria-invalid={invalid || undefined}
            value={draft ?? String(value)}
            onFocus={() => {
              cancelRef.current = false;
              settledRef.current = false;
              if (draftRef.current === null) setBothDraft(String(value));
            }}
            onChange={(e) => {
              cancelRef.current = false;
              settledRef.current = false;
              if (invalid) onClearInvalid();
              setBothDraft(e.target.value);
            }}
            onBlur={(e) => {
              if (cancelRef.current || settledRef.current || draftRef.current === null) {
                cancelRef.current = false;
                settledRef.current = false;
                setBothDraft(null);
                return;
              }
              commitValue(e.currentTarget.value, false, e.currentTarget);
            }}
            onKeyDown={(e) => {
              if (isImeComposingStudioKey(e)) return;
              if (e.ctrlKey || e.metaKey || e.altKey) return;
              if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                commitValue(e.currentTarget.value, true, e.currentTarget);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancelRef.current = true;
                settledRef.current = true;
                setBothDraft(null);
                onClearInvalid();
                e.currentTarget.blur();
              }
            }}
            className={`h-[20px] w-16 rounded-[2px] border bg-[var(--bg-canvas)] px-1 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${
              invalid ? "border-[var(--btn-danger-border)]" : "border-[var(--border-default)]"
            } ${DISABLED_CLASS}`}
          />
          {unit && <span className="text-[10px] text-[var(--text-muted)]">{unit}</span>}
        </div>
      </div>
      <input
        type="range"
        aria-label={`${label} スライダー`}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (!Number.isFinite(next)) return;
          setBothDraft(null);
          onClearInvalid();
          onCommit(integerOnly ? Math.round(next) : next);
        }}
        className="st-range h-3 w-full"
      />
      {hintText && <div className="text-[10px] text-[var(--text-muted)]">{hintText}</div>}
    </div>
  );
}

export function OpticalFlowRetimePanel({
  projectId,
  clipId,
  baseInterpolation,
  onSyncBaseInterpolation,
  disabled = false,
  defaultOpen = false,
}: OpticalFlowRetimePanelProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "_");
  const scopeKey = makeOpticalFlowScopeKey(projectId, clipId);

  const subscribe = useCallback(
    (onStoreChange: () => void) => opticalFlowRetimeStore.subscribe(onStoreChange),
    [],
  );
  const getSnapshot = useCallback(
    () => opticalFlowRetimeStore.getSnapshot(projectId, clipId),
    [projectId, clipId],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const settings = snapshot.settings;

  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [invalidFields, setInvalidFields] = useState<ReadonlySet<string>>(() => new Set());
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadFrame, setPlayheadFrame] = useState(0);
  const [showSampleTable, setShowSampleTable] = useState(false);
  const [showJsonImportBox, setShowJsonImportBox] = useState(false);
  const [jsonPasteText, setJsonPasteText] = useState("");
  const [pendingImport, setPendingImport] = useState<PendingImportConfirmation | null>(null);

  const mountedRef = useRef(true);
  const scopeKeyRef = useRef(scopeKey);
  const disabledRef = useRef(disabled);
  const readerGenRef = useRef(0);
  const activeReaderRef = useRef<FileReader | null>(null);
  const selfAbortedReadersRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const pendingUrlsRef = useRef<Map<string, ReturnType<typeof setTimeout> | null>>(new Map());
  const rafIdRef = useRef<number | null>(null);
  const lastRafTsRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const playheadFloatRef = useRef(0);
  const prevBaseInterpRef = useRef<FrameInterpolationMode>(baseInterpolation);

  scopeKeyRef.current = scopeKey;
  disabledRef.current = disabled;

  const revokeObjectUrlNow = useCallback((url: string) => {
    const timer = pendingUrlsRef.current.get(url);
    if (timer !== undefined && timer !== null) {
      clearTimeout(timer);
    }
    pendingUrlsRef.current.delete(url);
    try {
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(url);
      }
    } catch {
      // ignore revoke errors
    }
  }, []);

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      selfAbortedReadersRef.current.add(reader);
      try {
        if (typeof reader.abort === "function") {
          reader.abort();
        }
      } catch {
        // ignore abort errors
      }
    }
  }, []);

  // Cleanup on unmount: cancel rAF, abort FileReader, revoke all tracked blob URLs
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      const urls = Array.from(pendingUrlsRef.current.keys());
      for (const url of urls) {
        revokeObjectUrlNow(url);
      }
    };
  }, [abortActiveReader, revokeObjectUrlNow]);

  // Reset local transient state on composite scope (projectId::clipId) change
  const prevScopeKeyRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return;
    prevScopeKeyRef.current = scopeKey;
    abortActiveReader();
    setPendingImport(null);
    setLocalError(null);
    setStatusNotice(null);
    setInvalidFields(new Set());
    setIsPlaying(false);
    setPlayheadFrame(0);
    playheadFloatRef.current = 0;
    setJsonPasteText("");
  }, [scopeKey, abortActiveReader]);

  // Clear drafts, errors, reader, and confirmation modal on disabled transition
  useEffect(() => {
    if (!disabled) return;
    abortActiveReader();
    setPendingImport(null);
    setInvalidFields(new Set());
    setIsPlaying(false);
    setLocalError(null);
  }, [disabled, abortActiveReader]);

  // Abort reader, discard pending confirmation modal, and stop playback whenever panel collapses
  useEffect(() => {
    if (isOpen) return;
    abortActiveReader();
    setPendingImport(null);
    setIsPlaying(false);
  }, [isOpen, abortActiveReader]);

  // Sync when SpeedRampPanel's base interpolation changes externally
  useEffect(() => {
    if (prevBaseInterpRef.current === baseInterpolation) return;
    prevBaseInterpRef.current = baseInterpolation;
    const mapped = mapBaseInterpolationToStudioMode(baseInterpolation, settings.mode);
    if (mapped !== settings.mode && !snapshot.globalCorrupted) {
      opticalFlowRetimeStore.updateSettings(
        projectId,
        clipId,
        { ...settings, mode: mapped },
        "基本補間方式と同期しました。",
      );
    }
  }, [baseInterpolation, settings, projectId, clipId, snapshot.globalCorrupted]);

  // Register app-wide LIFO Escape handler ONLY while panel is open AND confirmation modal is open!
  // Never register while merely expanded or collapsed so Ctrl+S / Cmd+Z / Alt+1..6 / Space stay live.
  useEffect(() => {
    if (!isOpen || !pendingImport) return;
    const unregister = registerModalEscapeHandler(() => {
      setPendingImport(null);
      setStatusNotice("JSON 取り込みをキャンセルしました。");
    });
    return unregister;
  }, [isOpen, pendingImport]);

  const plan = useMemo(() => computeCadencePlan(settings), [settings]);
  const comparison = useMemo(() => computeInterpolationComparison(settings), [settings]);
  const planOutCount = plan.ok ? plan.outCount : 0;
  const maxPlayableFrame = plan.ok ? Math.max(0, plan.outCount - 1) : 0;

  useEffect(() => {
    if (playheadFrame > maxPlayableFrame) {
      setPlayheadFrame(maxPlayableFrame);
      playheadFloatRef.current = maxPlayableFrame;
    }
  }, [maxPlayableFrame, playheadFrame]);

  // rAF playback loop with dt clamped to [0, 100] ms, document.hidden suppression, visibilitychange stop
  useEffect(() => {
    if (!isPlaying || disabled || !isOpen || planOutCount <= 1) {
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastRafTsRef.current = null;
      return;
    }

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        setIsPlaying(false);
      }
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    const tick = (ts: number) => {
      if (!mountedRef.current || disabledRef.current) return;
      if (typeof document !== "undefined" && document.hidden) {
        lastRafTsRef.current = ts;
        rafIdRef.current =
          typeof requestAnimationFrame === "function" ? requestAnimationFrame(tick) : null;
        return;
      }
      const prevTs = lastRafTsRef.current;
      lastRafTsRef.current = ts;
      if (prevTs !== null && Number.isFinite(ts - prevTs)) {
        const dtMs = Math.max(0, Math.min(100, ts - prevTs));
        const deltaFrames = (dtMs / 1000) * settings.outputFps;
        const nextFloat = (playheadFloatRef.current + deltaFrames) % planOutCount;
        playheadFloatRef.current = nextFloat;
        const nextInt = Math.floor(nextFloat);
        setPlayheadFrame((cur) => (cur === nextInt ? cur : nextInt));
      }
      rafIdRef.current =
        typeof requestAnimationFrame === "function" ? requestAnimationFrame(tick) : null;
    };

    if (typeof requestAnimationFrame === "function") {
      rafIdRef.current = requestAnimationFrame(tick);
    }

    return () => {
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastRafTsRef.current = null;
    };
  }, [isPlaying, disabled, isOpen, planOutCount, settings.outputFps]);

  const setFieldInvalid = (field: string, msg: string) => {
    setInvalidFields((prev) => {
      const next = new Set(prev);
      next.add(field);
      return next;
    });
    setLocalError(msg);
  };

  const clearFieldInvalid = (field: string) => {
    setInvalidFields((prev) => {
      if (!prev.has(field)) return prev;
      const next = new Set(prev);
      next.delete(field);
      if (next.size === 0) {
        setLocalError(null);
      }
      return next;
    });
  };

  const applySettingUpdate = (
    patch: Partial<OpticalFlowRetimeSettings>,
    message = "設定を更新しました。",
  ) => {
    if (disabled) return;
    const next: OpticalFlowRetimeSettings = { ...settings, ...patch };
    const res = opticalFlowRetimeStore.updateSettings(projectId, clipId, next, message);
    if (!res.ok) {
      setLocalError(res.message);
      setStatusNotice(null);
      return;
    }
    setLocalError(null);
    if (res.changed) {
      setStatusNotice(res.message);
      if (patch.mode !== undefined && onSyncBaseInterpolation) {
        const mappedBase = mapStudioModeToBaseInterpolation(patch.mode);
        prevBaseInterpRef.current = mappedBase;
        onSyncBaseInterpolation(mappedBase);
      }
    }
  };

  const handleSelectMode = (mode: OpticalFlowInterpolationMode) => {
    applySettingUpdate(
      { mode },
      `補間方式を「${getOpticalFlowModeMeta(mode).label}」に切り替えました。`,
    );
  };

  const handleApplyPreset = (presetId: string) => {
    if (disabled) return;
    const preset = OPTICAL_FLOW_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setInvalidFields(new Set());
    applySettingUpdate(preset.settings, `プリセット「${preset.label}」を適用しました。`);
  };

  const handleDownloadExport = (format: "json" | "csv" | "md" | "svg") => {
    if (disabled) return;
    const res =
      format === "json"
        ? exportOpticalFlowPackJson(settings)
        : format === "csv"
          ? exportOpticalFlowCsv(settings, plan, comparison)
          : format === "md"
            ? exportOpticalFlowMarkdown(settings, plan, comparison)
            : exportOpticalFlowSvg(settings, plan, comparison, "dark");
    if (!res.ok) {
      setLocalError(res.message);
      setStatusNotice(null);
      return;
    }
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      setLocalError("この環境ではファイル書き出しを利用できません。");
      setStatusNotice(null);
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

    let objectUrl: string | null = null;
    try {
      const blob = new Blob([res.content], { type: mime });
      objectUrl = URL.createObjectURL(blob);
      pendingUrlsRef.current.set(objectUrl, null);

      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = res.filename;
      if (typeof anchor.click !== "function") {
        throw new Error("download click unavailable");
      }
      anchor.click();

      const urlToRevoke = objectUrl;
      const timer = setTimeout(() => revokeObjectUrlNow(urlToRevoke), OBJECT_URL_REVOKE_DELAY_MS);
      pendingUrlsRef.current.set(urlToRevoke, timer);
      objectUrl = null; // scheduled for delayed revoke
      setLocalError(null);
      setStatusNotice(`${format.toUpperCase()} 計画表を書き出しました。`);
    } catch {
      setStatusNotice(null);
      setLocalError("ファイルの書き出しに失敗しました。再度お試しください。");
    } finally {
      if (objectUrl !== null) {
        revokeObjectUrlNow(objectUrl);
      }
    }
  };

  const queueJsonImport = (rawText: string, sourceName: string) => {
    if (rawText.trim().length === 0) {
      setLocalError("JSON データが空です。ファイルまたは入力内容を確認してください。");
      setStatusNotice(null);
      return;
    }
    if (utf8ByteLength(rawText) > MAX_PACK_JSON_BYTES) {
      setLocalError("JSON データが上限サイズ（1 MiB）を超えています。");
      setStatusNotice(null);
      return;
    }
    const parsed = parseOpticalFlowPackJson(rawText);
    if (!parsed.ok) {
      setLocalError(parsed.message);
      setStatusNotice(null);
      return;
    }
    setLocalError(null);
    setPendingImport({
      token: {},
      sourceName,
      scopeKey,
      settings: parsed.settings,
    });
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    // Close any previous modal & abort previous reader immediately on new selection
    abortActiveReader();
    setPendingImport(null);

    if (file.size === 0) {
      setLocalError("選択されたファイルが空です。");
      setStatusNotice(null);
      return;
    }
    if (file.size > MAX_PACK_JSON_BYTES) {
      setLocalError("JSON ファイルが上限サイズ（1 MiB）を超えています。");
      setStatusNotice(null);
      return;
    }
    if (typeof FileReader === "undefined") {
      setLocalError("この環境ではファイル読み込みを利用できません。");
      setStatusNotice(null);
      return;
    }

    const gen = readerGenRef.current;
    const startedScope = scopeKey;
    const reader = new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (
        !mountedRef.current ||
        disabledRef.current ||
        readerGenRef.current !== gen ||
        scopeKeyRef.current !== startedScope ||
        activeReaderRef.current !== reader
      ) {
        return;
      }
      activeReaderRef.current = null;
      const result = reader.result;
      if (typeof result !== "string") {
        setLocalError("ファイルのテキスト復号に失敗しました。");
        setStatusNotice(null);
        return;
      }
      queueJsonImport(result, file.name);
    };

    reader.onerror = () => {
      if (
        !mountedRef.current ||
        readerGenRef.current !== gen ||
        scopeKeyRef.current !== startedScope ||
        activeReaderRef.current !== reader
      ) {
        return;
      }
      activeReaderRef.current = null;
      setLocalError("JSON ファイルの読み込み中にエラーが発生しました。");
      setStatusNotice(null);
    };

    reader.onabort = () => {
      if (selfAbortedReadersRef.current.has(reader)) {
        selfAbortedReadersRef.current.delete(reader);
        return;
      }
      if (
        !mountedRef.current ||
        readerGenRef.current !== gen ||
        scopeKeyRef.current !== startedScope
      ) {
        return;
      }
      if (activeReaderRef.current === reader) {
        activeReaderRef.current = null;
      }
      setLocalError("JSON ファイルの読み込みが外部要因で中断されました。");
      setStatusNotice(null);
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      activeReaderRef.current = null;
      setLocalError("JSON ファイルの読み込みを開始できませんでした。");
      setStatusNotice(null);
    }
  };

  const handleConfirmImport = () => {
    const req = pendingImport;
    if (!req || disabled) return;
    if (CONFIRM_APPLIED_TOKENS.has(req.token)) return;
    CONFIRM_APPLIED_TOKENS.add(req.token);

    if (req.scopeKey !== scopeKeyRef.current) {
      setPendingImport(null);
      return;
    }
    const res = opticalFlowRetimeStore.updateSettings(
      projectId,
      clipId,
      req.settings,
      `JSON「${req.sourceName}」から設定を取り込みました。`,
    );
    setPendingImport(null);
    if (!res.ok) {
      setLocalError(res.message);
      setStatusNotice(null);
      return;
    }
    setLocalError(null);
    setInvalidFields(new Set());
    setStatusNotice(res.message);
    if (onSyncBaseInterpolation) {
      const mappedBase = mapStudioModeToBaseInterpolation(req.settings.mode);
      prevBaseInterpRef.current = mappedBase;
      onSyncBaseInterpolation(mappedBase);
    }
  };

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (isImeComposingStudioKey(e) || e.repeat) return;
    const targetTag = (e.target as { tagName?: string } | null)?.tagName?.toUpperCase();
    if (targetTag === "SELECT") return;
    if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (pendingImport) return; // handled by LIFO modal Escape handler
      if (isOpen) {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
        setIsPlaying(false);
      }
    }
  };

  const handleToggleKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      if (isButtonActivationBlocked(e)) {
        e.preventDefault();
        return;
      }
    }
  };

  // Combine store corruption error and local error into a SINGLE role="alert" element
  const combinedAlertMessage = useMemo(() => {
    const parts: string[] = [];
    if (snapshot.errorMessage) parts.push(snapshot.errorMessage);
    if (localError && localError !== snapshot.errorMessage) parts.push(localError);
    return parts.length > 0 ? parts.join(" / ") : null;
  }, [snapshot.errorMessage, localError]);

  const modeMeta = getOpticalFlowModeMeta(settings.mode);
  const ghostWidthPct = Math.max(0, Math.min(100, comparison.ghostingIndex));
  const blurTrailPx = Number(((settings.shutterAngleDeg / 360) * 18).toFixed(1));
  const arrowLenPx = Number((comparison.motionArrowStrength * 22).toFixed(1));
  const activeRatio = plan.ok && plan.outCount > 1 ? playheadFrame / (plan.outCount - 1) : 0;

  return (
    <section
      aria-label="オプティカルフロー補間＆変換計画スタジオ"
      data-testid="optical-flow-retime-studio"
      onKeyDown={handlePanelKeyDown}
      className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
    >
      <button
        type="button"
        data-testid="optical-flow-retime-toggle"
        aria-expanded={isOpen}
        disabled={disabled}
        onKeyDown={handleToggleKeyDown}
        onClick={() => {
          if (disabled) return;
          setIsOpen((prev) => !prev);
        }}
        className={`flex min-h-[26px] w-full flex-wrap items-center justify-between gap-1 px-2 py-1 text-left text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1">
          {isOpen ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          )}
          <Film className="h-3 w-3 shrink-0 text-[var(--tone-cyan-fg)]" />
          <span>オプティカルフロー補間＆変換計画</span>
        </span>
        <span className="font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
          {modeMeta.shortLabel} / {settings.inputFps}→{settings.outputFps}
        </span>
      </button>

      {isOpen && (
        <div
          data-testid="optical-flow-retime-body"
          className="min-w-0 space-y-2 border-t border-[var(--border-subtle)] p-2"
        >
          {/* Single role="alert" element for corruption + validation errors */}
          {combinedAlertMessage && (
            <div
              role="alert"
              data-testid="optical-flow-alert"
              className="flex items-start gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1 break-words">
                <p className="m-0">{combinedAlertMessage}</p>
                {snapshot.quarantined && !snapshot.globalCorrupted && (
                  <button
                    type="button"
                    data-testid="optical-flow-clear-quarantine"
                    disabled={disabled}
                    onClick={() => {
                      const res = opticalFlowRetimeStore.clearScopeQuarantine(projectId, clipId);
                      setStatusNotice(res.message);
                      setLocalError(res.ok ? null : res.message);
                    }}
                    className={`rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
                  >
                    隔離を解除して既定値で復帰
                  </button>
                )}
              </div>
            </div>
          )}

          {statusNotice && !combinedAlertMessage && (
            <div
              data-testid="optical-flow-status"
              className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
            >
              {statusNotice}
            </div>
          )}

          {/* Header actions: Undo / Redo / Reset */}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="optical-flow-undo"
              disabled={disabled || !snapshot.canUndo}
              onKeyDown={handleToggleKeyDown}
              onClick={() => {
                const res = opticalFlowRetimeStore.undo(projectId, clipId);
                if (!res.ok) setLocalError(res.message);
                else if (res.changed) {
                  setStatusNotice(res.message);
                  if (onSyncBaseInterpolation) {
                    const latestMode = opticalFlowRetimeStore.getSnapshot(projectId, clipId)
                      .settings.mode;
                    const mappedBase = mapStudioModeToBaseInterpolation(latestMode);
                    prevBaseInterpRef.current = mappedBase;
                    onSyncBaseInterpolation(mappedBase);
                  }
                }
              }}
              className={`flex min-h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
            >
              <Undo2 className="h-2.5 w-2.5" />
              戻す
            </button>
            <button
              type="button"
              data-testid="optical-flow-redo"
              disabled={disabled || !snapshot.canRedo}
              onKeyDown={handleToggleKeyDown}
              onClick={() => {
                const res = opticalFlowRetimeStore.redo(projectId, clipId);
                if (!res.ok) setLocalError(res.message);
                else if (res.changed) {
                  setStatusNotice(res.message);
                  if (onSyncBaseInterpolation) {
                    const latestMode = opticalFlowRetimeStore.getSnapshot(projectId, clipId)
                      .settings.mode;
                    const mappedBase = mapStudioModeToBaseInterpolation(latestMode);
                    prevBaseInterpRef.current = mappedBase;
                    onSyncBaseInterpolation(mappedBase);
                  }
                }
              }}
              className={`flex min-h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
            >
              <Redo2 className="h-2.5 w-2.5" />
              やり直し
            </button>
            <button
              type="button"
              data-testid="optical-flow-reset"
              disabled={disabled}
              onKeyDown={handleToggleKeyDown}
              onClick={() => {
                const res = opticalFlowRetimeStore.resetScope(projectId, clipId);
                if (!res.ok) setLocalError(res.message);
                else {
                  setInvalidFields(new Set());
                  setLocalError(null);
                  setStatusNotice(res.message);
                  if (res.changed && onSyncBaseInterpolation) {
                    const latestMode = opticalFlowRetimeStore.getSnapshot(projectId, clipId)
                      .settings.mode;
                    const mappedBase = mapStudioModeToBaseInterpolation(latestMode);
                    prevBaseInterpRef.current = mappedBase;
                    onSyncBaseInterpolation(mappedBase);
                  }
                }
              }}
              className={`ml-auto flex min-h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
            >
              <RotateCcw className="h-2.5 w-2.5" />
              初期化
            </button>
          </div>

          {/* 4 Interpolation Modes */}
          <fieldset
            data-testid="optical-flow-mode-selector"
            aria-label="詳細補間方式"
            className="m-0 space-y-1 border-0 p-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
              <span className="text-[var(--text-secondary)]">補間アルゴリズム（4種）</span>
              <span className="text-[var(--text-muted)]">{modeMeta.shortLabel}</span>
            </div>
            <div className="grid grid-cols-2 gap-1">
              {OPTICAL_FLOW_MODES.map((m) => {
                const active = settings.mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={disabled}
                    data-testid={`optical-flow-mode-${m.id}`}
                    aria-pressed={active}
                    title={m.description}
                    onKeyDown={handleToggleKeyDown}
                    onClick={() => handleSelectMode(m.id)}
                    className={`min-h-[24px] rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight ${DISABLED_CLASS} ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {m.shortLabel}
                  </button>
                );
              })}
            </div>
            <p className="m-0 text-[10px] text-[var(--text-muted)]">{modeMeta.description}</p>
          </fieldset>

          {/* Before/After Visual Comparison Preview SVG */}
          <div
            data-testid="optical-flow-comparison-preview"
            className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
              <span className="text-[var(--text-secondary)]">
                前後比較プレビュー（残像・ブラー）
              </span>
              <span className="flex items-center gap-1 text-[var(--tone-emerald-fg)]">
                <ShieldCheck className="h-3 w-3 shrink-0" />
                {comparison.cutFallbackTriggeredDemo ? "カット保護発動" : "補間有効"}
              </span>
            </div>
            <svg
              role="img"
              aria-label="補間方式とシャッター角の比較プレビュー"
              viewBox="0 0 260 66"
              className="block h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
            >
              {/* Left: Nearest / Blend reference */}
              <rect
                x="4"
                y="4"
                width="120"
                height="58"
                rx="2"
                fill="var(--bg-canvas)"
                stroke="var(--border-subtle)"
              />
              <text x="10" y="16" fill="var(--text-secondary)" fontSize="10">
                基準（残像比較）
              </text>
              <circle cx="42" cy="40" r="10" fill="var(--tone-amber-border)" />
              <circle cx="66" cy="40" r="10" fill="var(--tone-cyan-border)" />
              {/* Right: Current mode synthesis */}
              <rect
                x="136"
                y="4"
                width="120"
                height="58"
                rx="2"
                fill="var(--bg-canvas)"
                stroke="var(--accent-focus)"
              />
              <text x="142" y="16" fill="var(--text-primary)" fontSize="10">
                {modeMeta.shortLabel}
              </text>
              {blurTrailPx > 0 && (
                <rect
                  x={178 - blurTrailPx}
                  y="31"
                  width={Math.max(4, blurTrailPx * 2)}
                  height="18"
                  rx="9"
                  fill="var(--accent-tint)"
                  stroke="var(--accent-focus)"
                />
              )}
              {settings.mode === "frame_blend" && (
                <circle
                  cx="164"
                  cy="40"
                  r="10"
                  fill="var(--tone-amber-bg-strong)"
                  stroke="var(--tone-amber-border)"
                />
              )}
              <circle
                cx={settings.mode === "nearest_hold" ? 166 : 178}
                cy="40"
                r="10"
                fill="var(--tone-cyan-border)"
              />
              {arrowLenPx > 0 && (
                <line
                  x1="164"
                  y1="40"
                  x2={164 + arrowLenPx}
                  y2="40"
                  stroke="var(--status-ok)"
                  strokeWidth="2"
                />
              )}
              {comparison.cutFallbackTriggeredDemo && (
                <line
                  x1="136"
                  y1="4"
                  x2="136"
                  y2="62"
                  stroke="var(--status-warn)"
                  strokeWidth="2.5"
                />
              )}
            </svg>
            <div className="grid grid-cols-2 gap-1 text-[10px] tabular-nums">
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5">
                <div className="text-[var(--text-muted)]">推定残像指数</div>
                <div
                  data-testid="optical-flow-metric-ghost"
                  className="font-mono text-[var(--text-primary)]"
                >
                  {comparison.ghostingIndex.toFixed(1)}
                </div>
                <div className="mt-0.5 h-1 w-full rounded-[1px] bg-[var(--bg-surface)]">
                  <div
                    className="h-1 rounded-[1px] bg-[var(--status-warn)]"
                    style={{ width: `${ghostWidthPct}%` }}
                  />
                </div>
              </div>
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5">
                <div className="text-[var(--text-muted)]">演算コスト / 鋭さ</div>
                <div
                  data-testid="optical-flow-metric-cost"
                  className="font-mono text-[var(--text-primary)]"
                >
                  {comparison.relativeComputeCost.toFixed(2)}x /{" "}
                  {comparison.sharpnessScore.toFixed(0)}
                </div>
              </div>
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5">
                <div className="text-[var(--text-muted)]">ブラー強度</div>
                <div
                  data-testid="optical-flow-metric-blur"
                  className="font-mono text-[var(--text-primary)]"
                >
                  {comparison.blurStrength.toFixed(1)}%
                </div>
              </div>
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5">
                <div className="text-[var(--text-muted)]">隠れ領域リスク</div>
                <div
                  data-testid="optical-flow-metric-occlusion"
                  className="font-mono text-[var(--text-primary)]"
                >
                  {comparison.occlusionRiskPct.toFixed(1)}%
                </div>
              </div>
            </div>
          </div>

          {/* 5 Studio Presets */}
          <div className="space-y-1">
            <div className="text-[10px] text-[var(--text-secondary)]">
              スタジオプリセット（5種）
            </div>
            <div className="flex flex-wrap gap-1">
              {OPTICAL_FLOW_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={disabled}
                  data-testid={`optical-flow-preset-${preset.id}`}
                  title={preset.description}
                  onKeyDown={handleToggleKeyDown}
                  onClick={() => handleApplyPreset(preset.id)}
                  className={`min-h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* FPS & Speed / Input Frame Count */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <div className="min-w-0 space-y-0.5">
                <label
                  htmlFor={`${uid}-in-fps`}
                  className="block text-[10px] text-[var(--text-secondary)]"
                >
                  入力 FPS
                </label>
                <select
                  id={`${uid}-in-fps`}
                  data-testid="optical-flow-input-fps"
                  disabled={disabled}
                  value={String(settings.inputFps)}
                  onChange={(e) => {
                    const nextFps = Number(e.target.value) as OpticalFlowFps;
                    applySettingUpdate({ inputFps: nextFps });
                  }}
                  className={`h-[22px] w-full rounded-[2px] border px-1 text-[10px] ${DISABLED_CLASS}`}
                >
                  {OPTICAL_FLOW_FPS_PRESETS.map((fps) => (
                    <option key={fps} value={String(fps)}>
                      {fps} fps
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0 space-y-0.5">
                <label
                  htmlFor={`${uid}-out-fps`}
                  className="block text-[10px] text-[var(--text-secondary)]"
                >
                  出力 FPS
                </label>
                <select
                  id={`${uid}-out-fps`}
                  data-testid="optical-flow-output-fps"
                  disabled={disabled}
                  value={String(settings.outputFps)}
                  onChange={(e) => {
                    const nextFps = Number(e.target.value) as OpticalFlowFps;
                    applySettingUpdate({ outputFps: nextFps });
                  }}
                  className={`h-[22px] w-full rounded-[2px] border px-1 text-[10px] ${DISABLED_CLASS}`}
                >
                  {OPTICAL_FLOW_FPS_PRESETS.map((fps) => (
                    <option key={fps} value={String(fps)}>
                      {fps} fps
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <NumericDraftField
              id={`${uid}-speed-factor`}
              testId="optical-flow-speed-factor"
              label="速度倍率"
              value={settings.speedFactor}
              unit="x"
              min={MIN_SPEED_FACTOR}
              max={MAX_SPEED_FACTOR}
              step={0.05}
              integerOnly={false}
              resetKey={scopeKey}
              disabled={disabled}
              invalid={invalidFields.has("speedFactor")}
              onInvalid={(msg) => setFieldInvalid("speedFactor", msg)}
              onClearInvalid={() => clearFieldInvalid("speedFactor")}
              onCommit={(val) => applySettingUpdate({ speedFactor: val })}
            />

            <NumericDraftField
              id={`${uid}-input-frames`}
              testId="optical-flow-input-frames"
              label="入力フレーム数"
              value={settings.inputFrameCount}
              unit="コマ"
              min={MIN_INPUT_FRAMES}
              max={MAX_INPUT_FRAMES}
              step={1}
              integerOnly={true}
              resetKey={scopeKey}
              disabled={disabled}
              invalid={invalidFields.has("inputFrameCount")}
              onInvalid={(msg) => setFieldInvalid("inputFrameCount", msg)}
              onClearInvalid={() => clearFieldInvalid("inputFrameCount")}
              onCommit={(val) => applySettingUpdate({ inputFrameCount: Math.round(val) })}
            />
          </div>

          {/* Cadence Visualization Strip & Playback */}
          <div
            data-testid="optical-flow-cadence-panel"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
          >
            {plan.ok ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] tabular-nums">
                  <span className="text-[var(--text-secondary)]">変換ケイデンス帯</span>
                  <span
                    data-testid="optical-flow-cadence-summary"
                    className="font-mono text-[var(--text-primary)]"
                  >
                    {plan.outCount}コマ ({plan.outputDurationSec.toFixed(2)}s)
                  </span>
                </div>
                <svg
                  role="img"
                  aria-label="出力フレーム変換ケイデンス帯"
                  viewBox="0 0 240 24"
                  className="block h-6 w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                >
                  {plan.stripSegments.map((seg) => {
                    const segW = 240 / Math.max(1, plan.stripSegments.length);
                    const x = seg.index * segW;
                    const fill =
                      seg.dominantKind === "hold"
                        ? "var(--status-ok)"
                        : seg.dominantKind === "interpolated"
                          ? "var(--accent-focus)"
                          : "var(--status-warn)";
                    return (
                      <rect
                        key={seg.index}
                        x={x.toFixed(2)}
                        y="2"
                        width={Math.max(1, segW - 0.3).toFixed(2)}
                        height="20"
                        fill={fill}
                      />
                    );
                  })}
                  <rect
                    x={(activeRatio * 238).toFixed(2)}
                    y="0"
                    width="2"
                    height="24"
                    fill="var(--text-primary)"
                  />
                </svg>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  <span>
                    保持 {plan.originalHoldCount} ({(plan.originalRatio * 100).toFixed(1)}%)
                  </span>
                  <span>
                    補間 {plan.interpolatedCount} ({(plan.interpolatedRatio * 100).toFixed(1)}%)
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="optical-flow-step-prev"
                    aria-label="1コマ戻る"
                    disabled={disabled || plan.outCount <= 1}
                    onKeyDown={handleToggleKeyDown}
                    onClick={() => {
                      setIsPlaying(false);
                      setPlayheadFrame((cur) => {
                        const next = Math.max(0, cur - 1);
                        playheadFloatRef.current = next;
                        return next;
                      });
                    }}
                    className={`flex h-[22px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
                  >
                    <SkipBack className="h-2.5 w-2.5" />
                  </button>
                  <button
                    type="button"
                    data-testid="optical-flow-play-toggle"
                    disabled={disabled || plan.outCount <= 1}
                    aria-pressed={isPlaying}
                    onKeyDown={handleToggleKeyDown}
                    onClick={() => setIsPlaying((prev) => !prev)}
                    className={`flex min-h-[22px] items-center gap-1 rounded-[2px] border px-2 text-[10px] ${DISABLED_CLASS} ${
                      isPlaying
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {isPlaying ? (
                      <Pause className="h-2.5 w-2.5" />
                    ) : (
                      <Play className="h-2.5 w-2.5" />
                    )}
                    {isPlaying ? "停止" : "再生"}
                  </button>
                  <button
                    type="button"
                    data-testid="optical-flow-step-next"
                    aria-label="1コマ進む"
                    disabled={disabled || plan.outCount <= 1}
                    onKeyDown={handleToggleKeyDown}
                    onClick={() => {
                      setIsPlaying(false);
                      setPlayheadFrame((cur) => {
                        const next = Math.min(maxPlayableFrame, cur + 1);
                        playheadFloatRef.current = next;
                        return next;
                      });
                    }}
                    className={`flex h-[22px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
                  >
                    <SkipForward className="h-2.5 w-2.5" />
                  </button>
                  <span
                    data-testid="optical-flow-playhead-frame"
                    className="ml-auto font-mono text-[10px] tabular-nums text-[var(--text-primary)]"
                  >
                    #{playheadFrame} / {maxPlayableFrame}
                  </span>
                </div>

                {plan.warnings.length > 0 && (
                  <div className="space-y-0.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-amber-fg)]">
                    {plan.warnings.map((w) => (
                      <div key={w.code}>{w.message}</div>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  data-testid="optical-flow-toggle-table"
                  aria-expanded={showSampleTable}
                  disabled={disabled}
                  onClick={() => setShowSampleTable((prev) => !prev)}
                  className={`flex min-h-[20px] w-full items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
                >
                  <span>フレーム配分サンプル表（最大 {plan.previewRows.length} 行）</span>
                  <span>{showSampleTable ? "閉じる" : "表示"}</span>
                </button>
                {showSampleTable && (
                  <div className="max-h-36 overflow-auto rounded-[2px] border border-[var(--border-subtle)]">
                    <table className="w-full border-collapse text-[10px] tabular-nums">
                      <thead>
                        <tr className="bg-[var(--bg-panel)] text-[var(--text-secondary)]">
                          <th className="px-1 py-0.5 text-right font-medium">出力</th>
                          <th className="px-1 py-0.5 text-right font-medium">A→B</th>
                          <th className="px-1 py-0.5 text-right font-medium">t</th>
                          <th className="px-1 py-0.5 text-left font-medium">種別</th>
                        </tr>
                      </thead>
                      <tbody>
                        {plan.previewRows.map((row) => (
                          <tr
                            key={row.outputFrameIndex}
                            className="border-t border-[var(--border-subtle)] text-[var(--text-primary)]"
                          >
                            <td className="px-1 py-0.5 text-right font-mono">
                              {row.outputFrameIndex}
                            </td>
                            <td className="px-1 py-0.5 text-right font-mono">
                              {row.frameAIdx}→{row.frameBIdx}
                            </td>
                            <td className="px-1 py-0.5 text-right font-mono">{row.t.toFixed(3)}</td>
                            <td className="px-1 py-0.5">{row.isOriginalHold ? "保持" : "補間"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            ) : (
              <div className="text-[10px] text-[var(--status-warn)]">{plan.message}</div>
            )}
          </div>

          {/* Quality, Shutter Angle Blur & Cut Protection Parameters */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <NumericDraftField
              id={`${uid}-shutter`}
              testId="optical-flow-shutter-angle"
              label="シャッター角ブラー"
              value={settings.shutterAngleDeg}
              unit="°"
              min={MIN_SHUTTER_ANGLE_DEG}
              max={MAX_SHUTTER_ANGLE_DEG}
              step={5}
              integerOnly={false}
              resetKey={scopeKey}
              disabled={disabled}
              invalid={invalidFields.has("shutterAngleDeg")}
              onInvalid={(msg) => setFieldInvalid("shutterAngleDeg", msg)}
              onClearInvalid={() => clearFieldInvalid("shutterAngleDeg")}
              onCommit={(val) => applySettingUpdate({ shutterAngleDeg: val })}
            />
            <NumericDraftField
              id={`${uid}-smoothing`}
              testId="optical-flow-smoothing"
              label="動き補償の滑らかさ"
              value={settings.smoothingIterations}
              unit="回"
              min={MIN_SMOOTHING_ITERATIONS}
              max={MAX_SMOOTHING_ITERATIONS}
              step={1}
              integerOnly={true}
              resetKey={scopeKey}
              disabled={disabled}
              invalid={invalidFields.has("smoothingIterations")}
              onInvalid={(msg) => setFieldInvalid("smoothingIterations", msg)}
              onClearInvalid={() => clearFieldInvalid("smoothingIterations")}
              onCommit={(val) => applySettingUpdate({ smoothingIterations: Math.round(val) })}
            />
            <NumericDraftField
              id={`${uid}-pyramid`}
              testId="optical-flow-pyramid"
              label="ピラミッド段数"
              value={settings.pyramidLevels}
              unit="段"
              min={MIN_PYRAMID_LEVELS}
              max={MAX_PYRAMID_LEVELS}
              step={1}
              integerOnly={true}
              resetKey={scopeKey}
              disabled={disabled}
              invalid={invalidFields.has("pyramidLevels")}
              onInvalid={(msg) => setFieldInvalid("pyramidLevels", msg)}
              onClearInvalid={() => clearFieldInvalid("pyramidLevels")}
              onCommit={(val) => applySettingUpdate({ pyramidLevels: Math.round(val) })}
              hintText={settings.pyramidLevels === 0 ? "0 = 解像度に応じて自動決定" : undefined}
            />
            <NumericDraftField
              id={`${uid}-occlusion`}
              testId="optical-flow-occlusion"
              label="オクルージョン保護"
              value={settings.occlusionThresholdPx}
              unit="px"
              min={MIN_OCCLUSION_THRESHOLD_PX}
              max={MAX_OCCLUSION_THRESHOLD_PX}
              step={0.1}
              integerOnly={false}
              resetKey={scopeKey}
              disabled={disabled}
              invalid={invalidFields.has("occlusionThresholdPx")}
              onInvalid={(msg) => setFieldInvalid("occlusionThresholdPx", msg)}
              onClearInvalid={() => clearFieldInvalid("occlusionThresholdPx")}
              onCommit={(val) => applySettingUpdate({ occlusionThresholdPx: val })}
              hintText={`既定値: ${DEFAULT_OCCLUSION_THRESHOLD_PX} px`}
            />
            <NumericDraftField
              id={`${uid}-cut`}
              testId="optical-flow-scene-cut"
              label="カット保護閾値"
              value={settings.sceneCutThreshold}
              unit=""
              min={MIN_SCENE_CUT_THRESHOLD}
              max={MAX_SCENE_CUT_THRESHOLD}
              step={0.01}
              integerOnly={false}
              resetKey={scopeKey}
              disabled={disabled}
              invalid={invalidFields.has("sceneCutThreshold")}
              onInvalid={(msg) => setFieldInvalid("sceneCutThreshold", msg)}
              onClearInvalid={() => clearFieldInvalid("sceneCutThreshold")}
              onCommit={(val) => applySettingUpdate({ sceneCutThreshold: val })}
              hintText={`既定値: ${DEFAULT_SCENE_CUT_THRESHOLD}（低いほど厳格保護）`}
            />
          </div>

          {/* Export (JSON / CSV / Markdown / SVG) & JSON Import */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="text-[10px] text-[var(--text-secondary)]">変換計画の書き出し・読込</div>
            <div className="grid grid-cols-2 gap-1">
              {(["json", "csv", "md", "svg"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`optical-flow-export-${fmt}`}
                  disabled={disabled}
                  onKeyDown={handleToggleKeyDown}
                  onClick={() => handleDownloadExport(fmt)}
                  className={`flex min-h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5" />
                  {fmt === "md" ? "Markdown" : fmt.toUpperCase()}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                data-testid="optical-flow-file-input"
                disabled={disabled}
                onChange={handleFileChange}
                className="sr-only"
              />
              <button
                type="button"
                data-testid="optical-flow-import-file-btn"
                disabled={disabled}
                onKeyDown={handleToggleKeyDown}
                onClick={() => fileInputRef.current?.click()}
                className={`flex min-h-[22px] flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
              >
                <Upload className="h-2.5 w-2.5" />
                JSON ファイル読込
              </button>
              <button
                type="button"
                data-testid="optical-flow-import-paste-toggle"
                disabled={disabled}
                aria-expanded={showJsonImportBox}
                onClick={() => setShowJsonImportBox((prev) => !prev)}
                className={`flex min-h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                貼付
              </button>
            </div>
            {showJsonImportBox && (
              <div className="space-y-1">
                <textarea
                  aria-label="取り込むオプティカルフロー計画 JSON"
                  data-testid="optical-flow-import-textarea"
                  disabled={disabled}
                  rows={3}
                  value={jsonPasteText}
                  onChange={(e) => setJsonPasteText(e.target.value)}
                  className={`w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 font-mono text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CLASS}`}
                />
                <button
                  type="button"
                  data-testid="optical-flow-import-paste-submit"
                  disabled={disabled}
                  onKeyDown={handleToggleKeyDown}
                  onClick={() => {
                    abortActiveReader();
                    setPendingImport(null);
                    queueJsonImport(jsonPasteText, "貼り付け JSON");
                  }}
                  className={`min-h-[22px] w-full rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:brightness-110 ${DISABLED_CLASS}`}
                >
                  検証して取り込む
                </button>
              </div>
            )}
          </div>

          {/* Import Confirmation Modal */}
          {pendingImport && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="JSON 取り込みの確認"
              data-testid="optical-flow-import-modal"
              className="space-y-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2 text-[10px]"
            >
              <div className="font-semibold text-[var(--text-primary)]">
                設定の取り込み確認（{pendingImport.sourceName}）
              </div>
              <p className="m-0 text-[var(--text-secondary)]">
                {getOpticalFlowModeMeta(pendingImport.settings.mode).label} /{" "}
                {pendingImport.settings.inputFps}→{pendingImport.settings.outputFps} fps /{" "}
                {pendingImport.settings.speedFactor}x / {pendingImport.settings.shutterAngleDeg}°
              </p>
              <div className="flex flex-wrap justify-end gap-1">
                <button
                  type="button"
                  data-testid="optical-flow-import-cancel"
                  onKeyDown={handleToggleKeyDown}
                  onClick={() => {
                    setPendingImport(null);
                    setStatusNotice("JSON 取り込みをキャンセルしました。");
                  }}
                  className="min-h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  data-testid="optical-flow-import-confirm"
                  disabled={disabled}
                  onKeyDown={handleToggleKeyDown}
                  onClick={handleConfirmImport}
                  className={`min-h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] enabled:hover:brightness-110 ${DISABLED_CLASS}`}
                >
                  取り込む
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
