import {
  AlertTriangle,
  Download,
  Redo2,
  RotateCcw,
  ShieldAlert,
  Undo2,
  Upload,
  X,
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
  BRUSH_PRESETS,
  type BrushDynamicsSettings,
  type BrushPackData,
  type BrushPresetId,
  buildPressureCurvePolyline,
  buildStrokePolylinePoints,
  DUAL_BRUSH_MODE_LABELS,
  type DualBrushMode,
  detectMatchingPresetId,
  exportBrushPackCsv,
  exportBrushPackJson,
  exportBrushPackMarkdown,
  exportBrushPackSvg,
  getUtf8ByteLength,
  PACK_JSON_LIMITS,
  PRESSURE_PRESET_LABELS,
  type PressureCurvePreset,
  parseBrushPackJson,
  STABILIZER_MODE_LABELS,
  type StabilizerMode,
  sanitizeBrushDynamicsSettings,
  simulateBrushStroke,
} from "./brushDynamicsEngine";
import {
  applyBrushPreset,
  buildBrushDynamicsScopeKey,
  commitBrushDynamicsState,
  redoBrushDynamics,
  resetAllBrushDynamicsStorage,
  resetBrushDynamicsScope,
  undoBrushDynamics,
  useBrushDynamicsScope,
} from "./brushDynamicsStore";

export interface BrushDynamicsStudioPanelProps {
  projectId?: string;
  layerName?: string;
  disabled?: boolean;
  onRequestClose?: () => void;
}

type ExportFormat = "json" | "csv" | "md" | "svg";

type ConfirmAction =
  | { readonly kind: "import"; readonly pack: BrushPackData }
  | { readonly kind: "reset_scope" }
  | { readonly kind: "clear_quarantine" }
  | { readonly kind: "reset_all" };

interface NoticeState {
  readonly kind: "info" | "error";
  readonly text: string;
}

interface ActiveReaderEntry {
  readonly id: number;
  readonly reader: FileReader;
  readonly scopeKey: string;
  selfAborted: boolean;
}

const BTN_BASE =
  "flex min-w-0 items-center justify-center gap-1 whitespace-normal break-words rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";
const BTN_IDLE = `${BTN_BASE} border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]`;
const BTN_ACTIVE = `${BTN_BASE} border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]`;
const BTN_DANGER = `${BTN_BASE} border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]`;

function guardButtonKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
  if (event.key !== "Enter" && event.key !== " ") return;
  if (
    isImeComposingKeyEvent(event) ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  ) {
    event.preventDefault();
  }
}

function isValidBlobUrl(url: unknown): url is string {
  if (typeof url !== "string" || !url.startsWith("blob:") || url.length <= 5) return false;
  if (/\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function stripLeadingBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

interface ParamSliderProps {
  id: string;
  testId: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix: string;
  disabled: boolean;
  onChange: (value: number) => void;
}

function ParamSlider({
  id,
  testId,
  label,
  value,
  min,
  max,
  step,
  suffix,
  disabled,
  onChange,
}: ParamSliderProps) {
  const safeVal = Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
  const pct = Math.max(0, Math.min(100, ((safeVal - min) / Math.max(1e-6, max - min)) * 100));
  return (
    <div className="min-w-0 space-y-0.5">
      <div className="flex min-w-0 items-center justify-between gap-1 text-[10px]">
        <label
          htmlFor={id}
          className={`break-words ${
            disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
          }`}
        >
          {label}
        </label>
        <span
          data-testid={`${testId}-value`}
          className={`shrink-0 rounded-[2px] border px-1 py-0 font-mono text-[10px] tabular-nums ${
            disabled
              ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
          }`}
        >
          {step >= 1 ? Math.round(safeVal) : safeVal.toFixed(step < 0.1 ? 2 : 1)}
          {suffix}
        </span>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          <span
            className={`absolute top-0 left-0 h-[2px] ${
              disabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
        <input
          id={id}
          type="range"
          data-testid={testId}
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={safeVal}
          disabled={disabled}
          onChange={(e) => {
            const parsed = Number(e.target.value);
            if (!Number.isFinite(parsed)) return;
            onChange(parsed);
          }}
          className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

export function BrushDynamicsStudioPanel({
  projectId,
  layerName,
  disabled = false,
  onRequestClose,
}: BrushDynamicsStudioPanelProps) {
  const uid = useId();
  const scopeKey = useMemo(
    () => buildBrushDynamicsScopeKey(projectId, layerName),
    [projectId, layerName],
  );
  const snapshot = useBrushDynamicsScope(scopeKey);
  const settings = snapshot.state.settings;
  const controlsDisabled = disabled || snapshot.quarantined || snapshot.globalCorrupted;

  const [showRawOverlay, setShowRawOverlay] = useState(true);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [isReadingFile, setIsReadingFile] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<ActiveReaderEntry | null>(null);
  const readerGenRef = useRef(0);
  const scopeKeyRef = useRef(scopeKey);
  const mountedRef = useRef(true);
  const handledConfirmRef = useRef(new WeakSet<ConfirmAction>());
  const activeBlobUrlsRef = useRef(new Set<string>());

  scopeKeyRef.current = scopeKey;

  const abortActiveReader = useCallback(() => {
    const entry = activeReaderRef.current;
    if (!entry) return;
    entry.selfAborted = true;
    activeReaderRef.current = null;
    try {
      entry.reader.abort();
    } catch {
      // Safe abort guard
    }
    if (mountedRef.current) {
      setIsReadingFile(false);
    }
  }, []);

  const revokeBlobUrlNow = useCallback((url: string) => {
    if (!activeBlobUrlsRef.current.has(url)) return;
    activeBlobUrlsRef.current.delete(url);
    try {
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(url);
      }
    } catch {
      // Safe revoke guard
    }
  }, []);

  // Track mount/unmount cleanup for FileReader and blob URLs
  useEffect(() => {
    mountedRef.current = true;
    const urls = activeBlobUrlsRef.current;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      for (const url of Array.from(urls)) {
        urls.delete(url);
        try {
          if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(url);
          }
        } catch {
          // Safe cleanup
        }
      }
    };
  }, [abortActiveReader]);

  // Cancel pending reader & confirm modal when scope changes or panel becomes disabled
  const prevScopeDisabledRef = useRef({ scopeKey, disabled });
  useEffect(() => {
    if (
      prevScopeDisabledRef.current.scopeKey !== scopeKey ||
      prevScopeDisabledRef.current.disabled !== disabled
    ) {
      prevScopeDisabledRef.current = { scopeKey, disabled };
      abortActiveReader();
      setConfirmAction(null);
    }
  }, [scopeKey, disabled, abortActiveReader]);

  // LIFO Escape registration ONLY while confirm modal is open (never window.addEventListener)
  useEffect(() => {
    if (!confirmAction) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [confirmAction]);

  const activePresetId = useMemo(() => detectMatchingPresetId(settings), [settings]);
  const simulation = useMemo(() => simulateBrushStroke(settings), [settings]);
  const pressurePoints = useMemo(
    () =>
      buildPressureCurvePolyline(
        settings.pressurePreset,
        settings.pressureGamma,
        settings.pressureControl,
        160,
        84,
        8,
      ),
    [settings.pressurePreset, settings.pressureGamma, settings.pressureControl],
  );
  const rawOverlayPoints = useMemo(
    () => buildStrokePolylinePoints(simulation.rawPoints),
    [simulation.rawPoints],
  );
  const stabilizedOverlayPoints = useMemo(
    () => buildStrokePolylinePoints(simulation.stabilizedPoints),
    [simulation.stabilizedPoints],
  );

  const commitPatch = useCallback(
    (patch: Partial<BrushDynamicsSettings>, presetName?: string) => {
      if (controlsDisabled) return;
      const merged = sanitizeBrushDynamicsSettings({ ...settings, ...patch });
      const res = commitBrushDynamicsState(scopeKey, {
        presetName: presetName ?? snapshot.state.presetName,
        settings: merged,
      });
      if (!res.ok) {
        setNotice({ kind: "error", text: res.error ?? "設定の更新に失敗しました。" });
      }
    },
    [controlsDisabled, scopeKey, settings, snapshot.state.presetName],
  );

  const handleApplyPreset = (presetId: BrushPresetId) => {
    if (controlsDisabled) return;
    const res = applyBrushPreset(scopeKey, presetId);
    if (!res.ok) {
      setNotice({ kind: "error", text: res.error ?? "見本の適用に失敗しました。" });
      return;
    }
    const label = BRUSH_PRESETS.find((p) => p.id === presetId)?.label ?? "見本";
    setNotice({ kind: "info", text: `「${label}」見本を適用しました。` });
  };

  const handleUndo = () => {
    if (controlsDisabled || snapshot.undoStack.length === 0) return;
    const res = undoBrushDynamics(scopeKey);
    if (!res.ok) setNotice({ kind: "error", text: res.error ?? "戻せませんでした。" });
    else setNotice({ kind: "info", text: "ブラシ力学設定を1つ戻しました。" });
  };

  const handleRedo = () => {
    if (controlsDisabled || snapshot.redoStack.length === 0) return;
    const res = redoBrushDynamics(scopeKey);
    if (!res.ok) setNotice({ kind: "error", text: res.error ?? "やり直せませんでした。" });
    else setNotice({ kind: "info", text: "ブラシ力学設定をやり直しました。" });
  };

  const handleExport = (format: ExportFormat) => {
    if (disabled) return;
    let content = "";
    let mime = "text/plain;charset=utf-8";
    let ext = "txt";
    if (format === "json") {
      content = exportBrushPackJson(snapshot.state.presetName, settings);
      mime = "application/json;charset=utf-8";
      ext = "json";
    } else if (format === "csv") {
      content = exportBrushPackCsv(snapshot.state.presetName, settings, simulation);
      mime = "text/csv;charset=utf-8";
      ext = "csv";
    } else if (format === "md") {
      content = exportBrushPackMarkdown(snapshot.state.presetName, settings, simulation);
      mime = "text/markdown;charset=utf-8";
      ext = "md";
    } else {
      content = exportBrushPackSvg(snapshot.state.presetName, settings, simulation, showRawOverlay);
      mime = "image/svg+xml;charset=utf-8";
      ext = "svg";
    }

    let createdUrl: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([content], { type: mime });
      const rawUrl: unknown = URL.createObjectURL(blob);
      if (!isValidBlobUrl(rawUrl)) {
        if (typeof rawUrl === "string" && rawUrl.startsWith("blob:")) {
          try {
            URL.revokeObjectURL(rawUrl);
          } catch {
            // Safe cleanup
          }
        }
        throw new Error("invalid blob url");
      }
      createdUrl = rawUrl;
      activeBlobUrlsRef.current.add(createdUrl);

      anchor = document.createElement("a");
      anchor.href = createdUrl;
      anchor.download = `brush-dynamics.${ext}`;
      document.body.appendChild(anchor);
      anchor.click();
      setNotice({ kind: "info", text: `${ext.toUpperCase()} ファイルを書き出しました。` });
    } catch {
      setNotice({ kind: "error", text: "ファイルの書き出しに失敗しました。" });
    } finally {
      if (anchor?.parentNode) {
        try {
          anchor.parentNode.removeChild(anchor);
        } catch {
          // Safe cleanup
        }
      }
      if (createdUrl) {
        revokeBlobUrlNow(createdUrl);
      }
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    // Always abort any in-flight reader BEFORE 0B / size-limit validation
    abortActiveReader();

    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || controlsDisabled) return;

    if (file.size === 0) {
      setNotice({ kind: "error", text: "空のファイル（0バイト）は読み込めません。" });
      return;
    }
    if (file.size > PACK_JSON_LIMITS.maxBytes) {
      setNotice({
        kind: "error",
        text: "ファイルサイズが上限（1 MiB）を超えています。",
      });
      return;
    }

    const gen = ++readerGenRef.current;
    const reqScopeKey = scopeKey;
    const reader = new FileReader();
    const entry: ActiveReaderEntry = {
      id: gen,
      reader,
      scopeKey: reqScopeKey,
      selfAborted: false,
    };
    activeReaderRef.current = entry;
    setIsReadingFile(true);

    const isCurrent = () =>
      mountedRef.current &&
      activeReaderRef.current === entry &&
      entry.id === readerGenRef.current &&
      entry.scopeKey === scopeKeyRef.current;

    reader.onload = () => {
      if (!isCurrent()) return;
      activeReaderRef.current = null;
      setIsReadingFile(false);

      if (typeof reader.result !== "string") {
        setNotice({ kind: "error", text: "読み込んだデータが文字列ではありません。" });
        return;
      }

      const rawText = reader.result;
      const rawBytes = getUtf8ByteLength(rawText);
      const strippedText = stripLeadingBom(rawText);
      const strippedBytes = getUtf8ByteLength(strippedText);
      if (rawBytes === 0 || strippedBytes === 0) {
        setNotice({ kind: "error", text: "空データまたはBOMのみのファイルは読み込めません。" });
        return;
      }
      if (rawBytes > PACK_JSON_LIMITS.maxBytes || strippedBytes > PACK_JSON_LIMITS.maxBytes) {
        setNotice({
          kind: "error",
          text: "復号後データサイズが上限（1 MiB）を超えています。",
        });
        return;
      }

      const parsed = parseBrushPackJson(strippedText);
      if (!parsed.ok) {
        setNotice({ kind: "error", text: parsed.error });
        return;
      }
      setConfirmAction({ kind: "import", pack: parsed.value });
    };

    reader.onerror = () => {
      if (!isCurrent()) return;
      activeReaderRef.current = null;
      setIsReadingFile(false);
      setNotice({ kind: "error", text: "ファイルの読み込み中にエラーが発生しました。" });
    };

    reader.onabort = () => {
      if (entry.selfAborted) return;
      if (!isCurrent()) return;
      activeReaderRef.current = null;
      setIsReadingFile(false);
      setNotice({ kind: "error", text: "ファイルの読み込みが外部から中断されました。" });
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (isCurrent()) {
        activeReaderRef.current = null;
        setIsReadingFile(false);
        setNotice({ kind: "error", text: "ファイルの読み込みを開始できませんでした。" });
      }
    }
  };

  const handleExecuteConfirm = () => {
    const action = confirmAction;
    if (!action) return;
    if (handledConfirmRef.current.has(action)) return;
    handledConfirmRef.current.add(action);
    setConfirmAction(null);

    if (action.kind === "import") {
      const res = commitBrushDynamicsState(scopeKey, {
        presetName: action.pack.presetName,
        settings: action.pack.settings,
      });
      if (!res.ok) setNotice({ kind: "error", text: res.error ?? "設定の適用に失敗しました。" });
      else setNotice({ kind: "info", text: `「${action.pack.presetName}」を読み込みました。` });
    } else if (action.kind === "reset_scope" || action.kind === "clear_quarantine") {
      const res = resetBrushDynamicsScope(scopeKey);
      if (!res.ok) setNotice({ kind: "error", text: res.error ?? "初期化に失敗しました。" });
      else {
        setNotice({
          kind: "info",
          text:
            action.kind === "clear_quarantine"
              ? "隔離状態を解除して初期値へ戻しました。"
              : "このレイヤーのブラシ力学設定を初期化しました。",
        });
      }
    } else if (action.kind === "reset_all") {
      const res = resetAllBrushDynamicsStorage();
      if (!res.ok) setNotice({ kind: "error", text: res.error ?? "全体初期化に失敗しました。" });
      else setNotice({ kind: "info", text: "全作品のブラシ力学保存データを初期化しました。" });
    }
  };

  // Single alert invariant: at most 1 role="alert" element in this panel at any time
  const activeAlertText =
    notice?.kind === "error"
      ? notice.text
      : snapshot.globalCorrupted
        ? "保存データ全体が破損しているため書込を保護中です。全体初期化で復旧できます。"
        : snapshot.quarantined || snapshot.loadCorrupted
          ? "このレイヤーの保存データが破損していたため隔離中です。解除して初期値へ戻せます。"
          : null;

  const activeStatusText = !activeAlertText && notice?.kind === "info" ? notice.text : null;

  return (
    <div
      data-testid="brush-dynamics-studio-panel"
      className="min-w-0 max-w-full space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-[var(--text-primary)]"
    >
      {/* Header */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
        <div className="min-w-0">
          <div className="break-words text-[11px] font-semibold text-[var(--text-primary)]">
            ブラシ力学・手ぶれ補正スタジオ
          </div>
          <div className="break-words text-[10px] text-[var(--text-secondary)]">
            適用中: {snapshot.state.presetName}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={controlsDisabled || snapshot.undoStack.length === 0}
            data-testid="brush-dyn-undo-btn"
            aria-label="ブラシ力学を戻す"
            onKeyDown={guardButtonKeyDown}
            onClick={handleUndo}
            className={BTN_IDLE}
          >
            <Undo2 className="h-3 w-3 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || snapshot.redoStack.length === 0}
            data-testid="brush-dyn-redo-btn"
            aria-label="ブラシ力学をやり直す"
            onKeyDown={guardButtonKeyDown}
            onClick={handleRedo}
            className={BTN_IDLE}
          >
            <Redo2 className="h-3 w-3 shrink-0" />
            <span>進む</span>
          </button>
          {onRequestClose && (
            <button
              type="button"
              data-testid="brush-dyn-close-btn"
              aria-label="スタジオを閉じる"
              onKeyDown={guardButtonKeyDown}
              onClick={() => {
                abortActiveReader();
                setConfirmAction(null);
                onRequestClose();
              }}
              className={BTN_IDLE}
            >
              <X className="h-3 w-3 shrink-0" />
            </button>
          )}
        </div>
      </div>

      {/* Single role="alert" OR role="status" (mutually exclusive) */}
      {activeAlertText ? (
        <div
          role="alert"
          data-testid="brush-dyn-alert"
          className="flex min-w-0 flex-wrap items-start gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1.5 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
        >
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{activeAlertText}</span>
          {snapshot.globalCorrupted && !disabled && (
            <button
              type="button"
              data-testid="brush-dyn-reset-all-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={() => setConfirmAction({ kind: "reset_all" })}
              className={BTN_DANGER}
            >
              <span>全体初期化</span>
            </button>
          )}
          {!snapshot.globalCorrupted && snapshot.quarantined && !disabled && (
            <button
              type="button"
              data-testid="brush-dyn-clear-quarantine-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={() => setConfirmAction({ kind: "clear_quarantine" })}
              className={BTN_DANGER}
            >
              <span>隔離を解除</span>
            </button>
          )}
        </div>
      ) : activeStatusText ? (
        <output
          data-testid="brush-dyn-status"
          className="block min-w-0 break-words rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--toast-info-bg)] px-1.5 py-1 text-[10px] leading-snug text-[var(--text-primary)]"
        >
          {activeStatusText}
        </output>
      ) : null}

      {/* 6 Preset Buttons */}
      <div className="space-y-1">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">代表ブラシ見本</div>
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
          {BRUSH_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={controlsDisabled}
              aria-pressed={activePresetId === preset.id}
              data-testid={`brush-dyn-preset-${preset.id}`}
              onKeyDown={guardButtonKeyDown}
              onClick={() => handleApplyPreset(preset.id)}
              className={activePresetId === preset.id ? BTN_ACTIVE : BTN_IDLE}
            >
              <span className="break-words">{preset.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Live Stroke Preview SVG + Metrics Card */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
          <span className="text-[10px] font-medium text-[var(--text-secondary)]">
            試し描きストローク見本
          </span>
          <label className="flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              data-testid="brush-dyn-raw-overlay-toggle"
              checked={showRawOverlay}
              onChange={(e) => setShowRawOverlay(e.target.checked)}
              className="h-3 w-3 accent-[var(--accent-focus)]"
            />
            <span>生軌跡を比較</span>
          </label>
        </div>

        <svg
          data-testid="brush-dyn-stroke-svg"
          viewBox="0 0 240 84"
          className="block h-[84px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
          role="img"
          aria-label="ブラシ試し描きストローク見本図"
          data-dual-brush-mode={settings.dualBrushMode}
          data-dual-scale={settings.dualScalePct}
          data-dual-density={settings.dualDensityPct}
          data-stamp-cap-reached={simulation.stampCapReached ? "true" : "false"}
        >
          <line x1="0" y1="42" x2="240" y2="42" stroke="var(--border-subtle)" strokeWidth="1" />
          {simulation.stamps.map((st) => (
            <ellipse
              key={st.index}
              cx={st.x.toFixed(1)}
              cy={st.y.toFixed(1)}
              rx={Math.max(0.2, st.radiusX).toFixed(2)}
              ry={Math.max(0.2, st.radiusY).toFixed(2)}
              fill={settings.dualBrushMode === "off" ? "var(--text-primary)" : "var(--axis-z-fg)"}
              fillOpacity={st.opacity.toFixed(3)}
              transform={`rotate(${st.angleDeg.toFixed(1)} ${st.x.toFixed(1)} ${st.y.toFixed(1)})`}
            />
          ))}
          {showRawOverlay && rawOverlayPoints && (
            <polyline
              data-testid="brush-dyn-raw-trajectory"
              fill="none"
              stroke="var(--status-warn)"
              strokeWidth="1"
              strokeDasharray="3 2"
              points={rawOverlayPoints}
            />
          )}
          {stabilizedOverlayPoints && (
            <polyline
              data-testid="brush-dyn-stabilized-trajectory"
              fill="none"
              stroke="var(--accent-focus)"
              strokeWidth="1"
              points={stabilizedOverlayPoints}
            />
          )}
        </svg>

        <div data-testid="brush-dyn-metrics-grid" className="grid grid-cols-2 gap-1 text-[10px]">
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1">
            <div className="text-[var(--text-secondary)]">有効スタンプ数</div>
            <div
              data-testid="brush-dyn-metric-stamps"
              className="font-mono font-semibold text-[var(--text-primary)] tabular-nums"
            >
              {simulation.effectiveStampCount}
              {simulation.stampCapReached ? "（上限）" : ""}
            </div>
          </div>
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1">
            <div className="text-[var(--text-secondary)]">補正平滑度</div>
            <div
              data-testid="brush-dyn-metric-smoothness"
              className="font-mono font-semibold text-[var(--text-primary)] tabular-nums"
            >
              {simulation.smoothnessScore}点
            </div>
          </div>
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1">
            <div className="text-[var(--text-secondary)]">最大/最小太さ比</div>
            <div
              data-testid="brush-dyn-metric-ratio"
              className="font-mono font-semibold text-[var(--text-primary)] tabular-nums"
            >
              {simulation.maxToMinWidthRatioLabel}
            </div>
          </div>
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1">
            <div className="text-[var(--text-secondary)]">総弧長 / 低減率</div>
            <div
              data-testid="brush-dyn-metric-arc-jitter"
              className="font-mono font-semibold text-[var(--text-primary)] tabular-nums"
            >
              {simulation.totalArcLengthPx.toFixed(0)}px / {simulation.jitterReductionPct}%
            </div>
          </div>
        </div>
      </div>

      {/* Pressure Response Curve */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">筆圧応答カーブ</div>
        <div className="grid grid-cols-4 gap-1">
          {(["linear", "soft", "hard", "s_curve"] as PressureCurvePreset[]).map((p) => (
            <button
              key={p}
              type="button"
              disabled={controlsDisabled}
              aria-pressed={settings.pressurePreset === p}
              data-testid={`brush-dyn-pressure-${p}`}
              onKeyDown={guardButtonKeyDown}
              onClick={() => commitPatch({ pressurePreset: p })}
              className={settings.pressurePreset === p ? BTN_ACTIVE : BTN_IDLE}
            >
              <span>{PRESSURE_PRESET_LABELS[p]}</span>
            </button>
          ))}
        </div>
        <svg
          data-testid="brush-dyn-pressure-svg"
          viewBox="0 0 160 84"
          className="block h-[84px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
          role="img"
          aria-label="筆圧応答カーブ図"
        >
          <line
            x1="8"
            y1="76"
            x2="152"
            y2="8"
            stroke="var(--border-default)"
            strokeDasharray="2 2"
            strokeWidth="1"
          />
          <polyline
            fill="none"
            stroke="var(--accent-focus)"
            strokeWidth="2"
            points={pressurePoints}
          />
        </svg>
        <ParamSlider
          id={`${uid}-pressure-gamma`}
          testId="brush-dyn-pressure-gamma"
          label="ガンマ"
          value={settings.pressureGamma}
          min={0.25}
          max={4}
          step={0.05}
          suffix=""
          disabled={controlsDisabled}
          onChange={(pressureGamma) => commitPatch({ pressureGamma })}
        />
        {settings.pressurePreset === "s_curve" && (
          <ParamSlider
            id={`${uid}-pressure-control`}
            testId="brush-dyn-pressure-control"
            label="S字対照点"
            value={settings.pressureControl}
            min={0}
            max={1}
            step={0.05}
            suffix=""
            disabled={controlsDisabled}
            onChange={(pressureControl) => commitPatch({ pressureControl })}
          />
        )}
      </div>

      {/* Size / Spacing / Taper */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">基本・入り抜き</div>
        <ParamSlider
          id={`${uid}-size`}
          testId="brush-dyn-size"
          label="サイズ"
          value={settings.sizePx}
          min={1}
          max={200}
          step={1}
          suffix="px"
          disabled={controlsDisabled}
          onChange={(sizePx) => commitPatch({ sizePx })}
        />
        <ParamSlider
          id={`${uid}-spacing`}
          testId="brush-dyn-spacing"
          label="間隔"
          value={settings.spacingPct}
          min={5}
          max={200}
          step={1}
          suffix="%"
          disabled={controlsDisabled}
          onChange={(spacingPct) => commitPatch({ spacingPct })}
        />
        <ParamSlider
          id={`${uid}-start-taper`}
          testId="brush-dyn-start-taper"
          label="入りテーパー"
          value={settings.startTaperPct}
          min={0}
          max={50}
          step={1}
          suffix="%"
          disabled={controlsDisabled}
          onChange={(startTaperPct) => commitPatch({ startTaperPct })}
        />
        <ParamSlider
          id={`${uid}-end-taper`}
          testId="brush-dyn-end-taper"
          label="抜きテーパー"
          value={settings.endTaperPct}
          min={0}
          max={50}
          step={1}
          suffix="%"
          disabled={controlsDisabled}
          onChange={(endTaperPct) => commitPatch({ endTaperPct })}
        />
        <ParamSlider
          id={`${uid}-min-diameter`}
          testId="brush-dyn-min-diameter"
          label="最小径"
          value={settings.minDiameterPct}
          min={0}
          max={100}
          step={1}
          suffix="%"
          disabled={controlsDisabled}
          onChange={(minDiameterPct) => commitPatch({ minDiameterPct })}
        />
      </div>

      {/* Stabilizer */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">手ぶれ補正</div>
        <div className="grid grid-cols-3 gap-1">
          {(["none", "weighted_average", "lazy_string"] as StabilizerMode[]).map((m) => (
            <button
              key={m}
              type="button"
              disabled={controlsDisabled}
              aria-pressed={settings.stabilizerMode === m}
              data-testid={`brush-dyn-stab-${m}`}
              onKeyDown={guardButtonKeyDown}
              onClick={() => commitPatch({ stabilizerMode: m })}
              className={settings.stabilizerMode === m ? BTN_ACTIVE : BTN_IDLE}
            >
              <span className="break-words">{STABILIZER_MODE_LABELS[m]}</span>
            </button>
          ))}
        </div>
        {settings.stabilizerMode !== "none" && (
          <ParamSlider
            id={`${uid}-stab-strength`}
            testId="brush-dyn-stab-strength"
            label="補正強度"
            value={settings.stabilizerStrengthPct}
            min={0}
            max={100}
            step={1}
            suffix="%"
            disabled={controlsDisabled}
            onChange={(stabilizerStrengthPct) => commitPatch({ stabilizerStrengthPct })}
          />
        )}
        {settings.stabilizerMode === "weighted_average" && (
          <ParamSlider
            id={`${uid}-window-size`}
            testId="brush-dyn-window-size"
            label="加重窓幅"
            value={settings.windowSize}
            min={1}
            max={20}
            step={1}
            suffix="点"
            disabled={controlsDisabled}
            onChange={(windowSize) => commitPatch({ windowSize })}
          />
        )}
        {settings.stabilizerMode === "lazy_string" && (
          <>
            <ParamSlider
              id={`${uid}-lazy-radius`}
              testId="brush-dyn-lazy-radius"
              label="ひも引き半径"
              value={settings.lazyRadiusPx}
              min={0}
              max={48}
              step={1}
              suffix="px"
              disabled={controlsDisabled}
              onChange={(lazyRadiusPx) => commitPatch({ lazyRadiusPx })}
            />
            <label className="flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
              <span>終端追いつき</span>
              <input
                type="checkbox"
                data-testid="brush-dyn-lazy-catchup"
                checked={settings.lazyCatchUp}
                disabled={controlsDisabled}
                onChange={(e) => commitPatch({ lazyCatchUp: e.target.checked })}
                className="h-3.5 w-3.5 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>
          </>
        )}
      </div>

      {/* Scatter / Jitter / Tip */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">
          散布・ジッター・穂先
        </div>
        <ParamSlider
          id={`${uid}-scatter`}
          testId="brush-dyn-scatter"
          label="散布"
          value={settings.scatterPx}
          min={0}
          max={80}
          step={1}
          suffix="px"
          disabled={controlsDisabled}
          onChange={(scatterPx) => commitPatch({ scatterPx })}
        />
        <label className="flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
          <span>両軸散布</span>
          <input
            type="checkbox"
            data-testid="brush-dyn-scatter-both"
            checked={settings.scatterBothAxes}
            disabled={controlsDisabled}
            onChange={(e) => commitPatch({ scatterBothAxes: e.target.checked })}
            className="h-3.5 w-3.5 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
        <ParamSlider
          id={`${uid}-size-jitter`}
          testId="brush-dyn-size-jitter"
          label="サイズジッター"
          value={settings.sizeJitterPct}
          min={0}
          max={100}
          step={1}
          suffix="%"
          disabled={controlsDisabled}
          onChange={(sizeJitterPct) => commitPatch({ sizeJitterPct })}
        />
        <ParamSlider
          id={`${uid}-angle-jitter`}
          testId="brush-dyn-angle-jitter"
          label="角度ジッター"
          value={settings.angleJitterDeg}
          min={0}
          max={180}
          step={1}
          suffix="°"
          disabled={controlsDisabled}
          onChange={(angleJitterDeg) => commitPatch({ angleJitterDeg })}
        />
        <ParamSlider
          id={`${uid}-opacity-jitter`}
          testId="brush-dyn-opacity-jitter"
          label="不透明度ジッター"
          value={settings.opacityJitterPct}
          min={0}
          max={100}
          step={1}
          suffix="%"
          disabled={controlsDisabled}
          onChange={(opacityJitterPct) => commitPatch({ opacityJitterPct })}
        />
        <ParamSlider
          id={`${uid}-flow`}
          testId="brush-dyn-flow"
          label="流量"
          value={settings.flowPct}
          min={1}
          max={100}
          step={1}
          suffix="%"
          disabled={controlsDisabled}
          onChange={(flowPct) => commitPatch({ flowPct })}
        />
        <ParamSlider
          id={`${uid}-roundness`}
          testId="brush-dyn-roundness"
          label="扁平率"
          value={settings.roundnessPct}
          min={10}
          max={100}
          step={1}
          suffix="%"
          disabled={controlsDisabled}
          onChange={(roundnessPct) => commitPatch({ roundnessPct })}
        />
        <ParamSlider
          id={`${uid}-angle`}
          testId="brush-dyn-angle"
          label="角度"
          value={settings.angleDeg}
          min={-180}
          max={180}
          step={1}
          suffix="°"
          disabled={controlsDisabled}
          onChange={(angleDeg) => commitPatch({ angleDeg })}
        />
      </div>

      {/* Dual Brush Texture */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">二重ブラシ質感</div>
        <div className="grid grid-cols-4 gap-1">
          {(["off", "multiply", "darken", "height"] as DualBrushMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              disabled={controlsDisabled}
              aria-pressed={settings.dualBrushMode === mode}
              data-testid={`brush-dyn-dual-${mode}`}
              onKeyDown={guardButtonKeyDown}
              onClick={() => commitPatch({ dualBrushMode: mode })}
              className={settings.dualBrushMode === mode ? BTN_ACTIVE : BTN_IDLE}
            >
              <span>{DUAL_BRUSH_MODE_LABELS[mode]}</span>
            </button>
          ))}
        </div>
        {settings.dualBrushMode !== "off" && (
          <>
            <ParamSlider
              id={`${uid}-dual-scale`}
              testId="brush-dyn-dual-scale"
              label="質感スケール"
              value={settings.dualScalePct}
              min={25}
              max={250}
              step={1}
              suffix="%"
              disabled={controlsDisabled}
              onChange={(dualScalePct) => commitPatch({ dualScalePct })}
            />
            <ParamSlider
              id={`${uid}-dual-density`}
              testId="brush-dyn-dual-density"
              label="質感密度"
              value={settings.dualDensityPct}
              min={10}
              max={100}
              step={1}
              suffix="%"
              disabled={controlsDisabled}
              onChange={(dualDensityPct) => commitPatch({ dualDensityPct })}
            />
          </>
        )}
      </div>

      {/* 4-format Export / JSON Import / Scope Reset */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">
          書き出し・読込・初期化
        </div>
        <div className="grid grid-cols-4 gap-1">
          {(["json", "csv", "md", "svg"] as ExportFormat[]).map((fmt) => (
            <button
              key={fmt}
              type="button"
              disabled={disabled}
              data-testid={`brush-dyn-export-${fmt}`}
              onKeyDown={guardButtonKeyDown}
              onClick={() => handleExport(fmt)}
              className={BTN_IDLE}
            >
              <Download className="h-2.5 w-2.5 shrink-0" />
              <span>{fmt.toUpperCase()}</span>
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            disabled={controlsDisabled || isReadingFile}
            data-testid="brush-dyn-import-btn"
            onKeyDown={guardButtonKeyDown}
            onClick={() => fileInputRef.current?.click()}
            className={BTN_IDLE}
          >
            <Upload className="h-3 w-3 shrink-0" />
            <span>{isReadingFile ? "読込中…" : "JSON 読込"}</span>
          </button>
          <button
            type="button"
            disabled={disabled || snapshot.globalCorrupted}
            data-testid="brush-dyn-reset-btn"
            onKeyDown={guardButtonKeyDown}
            onClick={() =>
              setConfirmAction({
                kind: snapshot.quarantined ? "clear_quarantine" : "reset_scope",
              })
            }
            className={BTN_IDLE}
          >
            <RotateCcw className="h-3 w-3 shrink-0" />
            <span>{snapshot.quarantined ? "隔離を解除" : "初期化"}</span>
          </button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          data-testid="brush-dyn-file-input"
          accept="application/json,.json"
          className="hidden"
          onChange={handleFileChange}
        />
      </div>

      {/* Confirmation Modal */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${uid}-confirm-title`}
          data-testid="brush-dyn-confirm-modal"
          className="space-y-2 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-popover)] p-2"
        >
          <div className="flex items-start gap-1.5">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
            <div className="min-w-0 space-y-0.5">
              <div
                id={`${uid}-confirm-title`}
                className="break-words text-[11px] font-semibold text-[var(--text-primary)]"
              >
                {confirmAction.kind === "import"
                  ? "ブラシ力学設定を取り込みますか？"
                  : confirmAction.kind === "clear_quarantine"
                    ? "隔離状態を解除して初期値へ戻しますか？"
                    : confirmAction.kind === "reset_all"
                      ? "全作品の保存データを初期化しますか？"
                      : "このレイヤーの設定を初期化しますか？"}
              </div>
              <div className="break-words text-[10px] text-[var(--text-secondary)]">
                {confirmAction.kind === "import"
                  ? `取り込み対象: ${confirmAction.pack.presetName}（現在の設定は元に戻せます）`
                  : "実行すると現在の設定は既定値へ置き換わります。"}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="brush-dyn-confirm-cancel-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={() => setConfirmAction(null)}
              className={BTN_IDLE}
            >
              <span>キャンセル</span>
            </button>
            <button
              type="button"
              data-testid="brush-dyn-confirm-apply-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={handleExecuteConfirm}
              className={BTN_DANGER}
            >
              <span>実行する</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
