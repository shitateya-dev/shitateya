import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  Lock,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  Unlock,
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
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  ALLOWED_DENOMINATORS,
  ALLOWED_FPS_OPTIONS,
  ALLOWED_NUMERATORS,
  ALLOWED_SUBDIVISIONS,
  addTempoNode,
  addTimeSignatureNode,
  barBeatTickToBeat,
  beatToBarBeatTick,
  beatToTimeSec,
  clampFinite,
  computeTempoBeatGrid,
  exportTempoCueSheetCsv,
  exportTempoCueSheetMarkdown,
  exportTempoCurveSvg,
  formatBbtLabel,
  formatFiniteOrDash,
  formatTimeMsMmSsMmm,
  frameToTimeSec,
  type GridSubdivision,
  getTempoPreset,
  getTicksPerDisplayBeat,
  getUtf8ByteLength,
  MAX_BAR_NUMBER,
  MAX_BEAT_POSITION,
  MAX_BPM,
  MAX_DURATION_SEC,
  MAX_OFFSET_MS,
  MAX_SWING_PCT,
  MAX_TEMPO_NODES,
  MAX_TEMPO_PACK_BYTES,
  MAX_TIME_SIGNATURE_NODES,
  MIN_BAR_NUMBER,
  MIN_BEAT_POSITION,
  MIN_BPM,
  MIN_DURATION_SEC,
  MIN_OFFSET_MS,
  MIN_SWING_PCT,
  removeTempoNode,
  removeTimeSignatureNode,
  TEMPO_PRESETS,
  TEMPO_SIMULATION_LABEL,
  type TempoBeatGridParams,
  type TempoFpsOption,
  type TempoTransition,
  type TimeSignatureDenominator,
  type TimeSignatureNumerator,
  timeSecToBeat,
  timeSecToFrame,
  updateTempoNode,
  updateTimeSignatureNode,
} from "./tempoBeatGridEngine";
import {
  normalizeTempoScopeKey,
  tempoBeatGridStoreActions,
  useTempoScopeSnapshot,
} from "./tempoBeatGridStore";

export interface TempoBeatGridStudioPanelProps {
  readonly scopeKey?: string;
  readonly disabled?: boolean;
  readonly defaultExpanded?: boolean;
}

type ConfirmAction =
  | { readonly kind: "import_json"; readonly params: TempoBeatGridParams; readonly summary: string }
  | { readonly kind: "clear_quarantine"; readonly scopeKey: string }
  | { readonly kind: "clear_corruption" };

type NoticeState =
  | { readonly kind: "alert"; readonly message: string }
  | { readonly kind: "status"; readonly message: string }
  | null;

const BTN_BASE =
  "inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const INPUT_BASE =
  "min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const SELECT_BASE =
  "min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

function isValidBlobUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0 || !url.startsWith("blob:")) return false;
  if (/\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function parseStrictFiniteNumber(raw: string): number | null {
  const normalized = raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/－/g, "-")
    .replace(/＋/g, "+");
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseStrictInteger(raw: string): number | null {
  const num = parseStrictFiniteNumber(raw);
  if (num === null || !Number.isInteger(num)) return null;
  return num;
}

function makeButtonKeyGuard(blocked: boolean) {
  return (ev: ReactKeyboardEvent<HTMLButtonElement>) => {
    const targetDisabled =
      typeof ev.currentTarget?.disabled === "boolean" && ev.currentTarget.disabled;
    if (blocked || targetDisabled) {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        ev.stopPropagation();
      }
      return;
    }
    if (ev.key === "Enter" || ev.key === " ") {
      if (isImeComposingStudioKey(ev) || ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
      }
    }
  };
}

export function TempoBeatGridStudioPanel({
  scopeKey: rawScopeKey,
  disabled = false,
  defaultExpanded = false,
}: TempoBeatGridStudioPanelProps) {
  const uid = useId();
  const scopeKey = normalizeTempoScopeKey(rawScopeKey);
  const snapshot = useTempoScopeSnapshot(scopeKey);
  const { params } = snapshot;

  const isLockedByRecovery = snapshot.readOnlyCacheCorrupted || snapshot.quarantined;
  const editDisabled = disabled || isLockedByRecovery;

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [notice, setNotice] = useState<NoticeState>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  // Drafts for numeric fields
  const [offsetDraft, setOffsetDraft] = useState(String(params.offsetMs));
  const [durationDraft, setDurationDraft] = useState(String(params.durationSec));
  const [swingDraft, setSwingDraft] = useState(String(params.swingPct));
  const [probeDraft, setProbeDraft] = useState(String(params.probeTimeSec));

  // Add tempo node form state
  const [newTempoBeat, setNewTempoBeat] = useState("8");
  const [newTempoBpm, setNewTempoBpm] = useState("140");
  const [newTempoTransition, setNewTempoTransition] = useState<TempoTransition>("step");
  const [newTempoLabel, setNewTempoLabel] = useState("サビ");

  // Add time signature form state
  const [newTsBar, setNewTsBar] = useState("5");
  const [newTsNum, setNewTsNum] = useState<TimeSignatureNumerator>(3);
  const [newTsDen, setNewTsDen] = useState<TimeSignatureDenominator>(4);

  // Bidirectional converter state
  const [convBar, setConvBar] = useState("1");
  const [convBeat, setConvBeat] = useState("1");
  const [convTick, setConvTick] = useState("0");
  const [convTimeSec, setConvTimeSec] = useState("0");
  const [convFrame, setConvFrame] = useState("0");
  const [convError, setConvError] = useState<string | null>(null);

  // Refs for lifecycle safety
  const mountedRef = useRef(true);
  const activeScopeRef = useRef(scopeKey);
  activeScopeRef.current = scopeKey;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const selfAbortedReadersRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const readerGenRef = useRef(0);
  const executedConfirmsRef = useRef<WeakSet<ConfirmAction>>(new WeakSet());
  const pendingBlobUrlsRef = useRef<Set<string>>(new Set());

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    if (reader) {
      activeReaderRef.current = null;
      selfAbortedReadersRef.current.add(reader);
      try {
        reader.abort();
      } catch {
        // Ignore abort errors on finished readers
      }
    }
  }, []);

  const revokeAllBlobUrls = useCallback(() => {
    for (const u of pendingBlobUrlsRef.current) {
      try {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(u);
        }
      } catch {
        // Ignore revoke failure
      }
    }
    pendingBlobUrlsRef.current.clear();
  }, []);

  // Unmount cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      revokeAllBlobUrls();
    };
  }, [abortActiveReader, revokeAllBlobUrls]);

  // Scope change cleanup
  const prevScopeRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      abortActiveReader();
      setConfirmAction(null);
      setNotice(null);
      setInvalidField(null);
      setConvError(null);
    }
  }, [scopeKey, abortActiveReader]);

  // Collapse cleanup: close body-only confirm modals & abort active FileReader
  useEffect(() => {
    if (!expanded) {
      abortActiveReader();
      setConfirmAction((prev) => (prev && prev.kind === "import_json" ? null : prev));
    }
  }, [expanded, abortActiveReader]);

  // Disabled cleanup
  useEffect(() => {
    if (disabled) {
      abortActiveReader();
      setConfirmAction(null);
    }
  }, [disabled, abortActiveReader]);

  // Keep numeric drafts synced when params change externally (preset / undo / redo / import / scope)
  useEffect(() => {
    setOffsetDraft(String(params.offsetMs));
    setDurationDraft(String(params.durationSec));
    setSwingDraft(String(params.swingPct));
    setProbeDraft(String(params.probeTimeSec));
  }, [params.offsetMs, params.durationSec, params.swingPct, params.probeTimeSec]);

  // LIFO modal escape registration (delegated to shared shortcut stack)
  useEffect(() => {
    if (!confirmAction) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [confirmAction]);

  const computed = useMemo(() => computeTempoBeatGrid(params), [params]);

  const commitParams = useCallback(
    (next: TempoBeatGridParams, successMessage?: string): boolean => {
      if (disabled) return false;
      const res = tempoBeatGridStoreActions.commit(scopeKey, next);
      if (!res.ok) {
        setNotice({ kind: "alert", message: res.error ?? "設定の保存に失敗しました。" });
        return false;
      }
      setInvalidField(null);
      if (successMessage) {
        setNotice({ kind: "status", message: successMessage });
      } else {
        setNotice(null);
      }
      return true;
    },
    [disabled, scopeKey],
  );

  // Bidirectional converter derived preview
  const convBbtResult = useMemo(() => {
    const b = parseStrictInteger(convBar);
    const bt = parseStrictInteger(convBeat);
    const tk = parseStrictInteger(convTick);
    if (b === null || bt === null || tk === null) {
      return { ok: false as const, error: "小節・拍・Tick は整数で入力してください。" };
    }
    const beatRes = barBeatTickToBeat(b, bt, tk, params.timeSignatures);
    if (!beatRes.ok || beatRes.value === null) {
      return { ok: false as const, error: beatRes.error ?? "小節拍変換に失敗しました。" };
    }
    const timeSec = beatToTimeSec(beatRes.value, params);
    const frame = timeSecToFrame(timeSec, params.fps);
    return {
      ok: true as const,
      beat: beatRes.value,
      timeSec,
      timecode: formatTimeMsMmSsMmm(timeSec),
      frame,
    };
  }, [convBar, convBeat, convTick, params]);

  const convTimeResult = useMemo(() => {
    const t = parseStrictFiniteNumber(convTimeSec);
    if (t === null || t < 0 || t > MAX_DURATION_SEC) {
      return { ok: false as const, error: `時刻は 0〜${MAX_DURATION_SEC} 秒で入力してください。` };
    }
    const beat = timeSecToBeat(t, params);
    const bbt = beatToBarBeatTick(beat, params.timeSignatures);
    const frame = timeSecToFrame(t, params.fps);
    return {
      ok: true as const,
      timeSec: t,
      beat,
      bbtLabel: formatBbtLabel(bbt),
      frame,
    };
  }, [convTimeSec, params]);

  const handleApplyTimeToBbt = () => {
    if (editDisabled) return;
    if (!convTimeResult.ok) {
      setConvError(convTimeResult.error);
      setNotice({ kind: "alert", message: convTimeResult.error });
      return;
    }
    const bbt = beatToBarBeatTick(convTimeResult.beat, params.timeSignatures);
    setConvBar(String(bbt.bar));
    setConvBeat(String(bbt.beat));
    setConvTick(String(bbt.tick));
    setConvFrame(String(convTimeResult.frame));
    setConvError(null);
    commitParams({
      ...params,
      probeTimeSec: clampFinite(convTimeResult.timeSec, 0, params.durationSec, 0),
    });
  };

  const handleApplyFrameToTime = () => {
    if (editDisabled) return;
    const f = parseStrictInteger(convFrame);
    if (f === null || f < 0 || f > MAX_DURATION_SEC * 60) {
      const msg = "フレーム番号は有効な非負整数で入力してください。";
      setConvError(msg);
      setNotice({ kind: "alert", message: msg });
      return;
    }
    const t = frameToTimeSec(f, params.fps);
    const clampedT = clampFinite(t, 0, params.durationSec, 0);
    const beat = timeSecToBeat(clampedT, params);
    const bbt = beatToBarBeatTick(beat, params.timeSignatures);
    setConvTimeSec(formatFiniteOrDash(clampedT, 3));
    setConvBar(String(bbt.bar));
    setConvBeat(String(bbt.beat));
    setConvTick(String(bbt.tick));
    setConvError(null);
    commitParams({ ...params, probeTimeSec: clampedT });
  };

  const handleApplyBbtToTime = () => {
    if (editDisabled) return;
    if (!convBbtResult.ok) {
      setConvError(convBbtResult.error);
      setNotice({ kind: "alert", message: convBbtResult.error });
      return;
    }
    const clampedT = clampFinite(convBbtResult.timeSec, 0, params.durationSec, 0);
    setConvTimeSec(formatFiniteOrDash(convBbtResult.timeSec, 3));
    setConvFrame(String(convBbtResult.frame));
    setConvError(null);
    commitParams({ ...params, probeTimeSec: clampedT });
  };

  const handleSelectPreset = (presetId: Exclude<TempoBeatGridParams["presetId"], "custom">) => {
    if (editDisabled) return;
    const preset = getTempoPreset(presetId);
    commitParams(preset.params, `見本「${preset.labelJa}」を適用しました。`);
  };

  const handleAddTempoNode = () => {
    if (editDisabled) return;
    const beat = parseStrictFiniteNumber(newTempoBeat);
    const bpm = parseStrictFiniteNumber(newTempoBpm);
    if (beat === null || bpm === null) {
      setInvalidField("newTempoNode");
      setNotice({
        kind: "alert",
        message: "追加する拍位置と BPM は有効な数値で入力してください。",
      });
      return;
    }
    const res = addTempoNode(params, {
      beatPosition: beat,
      bpm,
      transition: newTempoTransition,
      label: newTempoLabel,
    });
    if (!res.ok || !res.value) {
      setInvalidField("newTempoNode");
      setNotice({ kind: "alert", message: res.error ?? "テンポノードを追加できませんでした。" });
      return;
    }
    commitParams(res.value, `拍 ${beat} に ${bpm} BPM ノードを追加しました。`);
  };

  const handleAddTimeSig = () => {
    if (editDisabled) return;
    const bar = parseStrictInteger(newTsBar);
    if (bar === null) {
      setInvalidField("newTsBar");
      setNotice({ kind: "alert", message: "小節番号は整数で入力してください。" });
      return;
    }
    const res = addTimeSignatureNode(params, {
      barNumber: bar,
      numerator: newTsNum,
      denominator: newTsDen,
    });
    if (!res.ok || !res.value) {
      setInvalidField("newTsBar");
      setNotice({ kind: "alert", message: res.error ?? "拍子変更を追加できませんでした。" });
      return;
    }
    commitParams(res.value, `${bar} 小節目に ${newTsNum}/${newTsDen} を追加しました。`);
  };

  const commitNumericField = (
    field: "offsetMs" | "durationSec" | "swingPct" | "probeTimeSec",
    raw: string,
    min: number,
    max: number,
    labelJa: string,
    isInteger = false,
  ) => {
    if (editDisabled) return;
    const num = isInteger ? parseStrictInteger(raw) : parseStrictFiniteNumber(raw);
    if (num === null || num < min || num > max) {
      setInvalidField(field);
      setNotice({
        kind: "alert",
        message: `${labelJa} は ${min}〜${max} の有効な${isInteger ? "整数" : "数値"}で入力してください。`,
      });
      return;
    }
    const next: TempoBeatGridParams =
      field === "offsetMs"
        ? { ...params, presetId: "custom", offsetMs: num }
        : field === "durationSec"
          ? {
              ...params,
              presetId: "custom",
              durationSec: num,
              probeTimeSec: Math.min(params.probeTimeSec, num),
            }
          : field === "swingPct"
            ? { ...params, presetId: "custom", swingPct: num }
            : { ...params, probeTimeSec: num };
    commitParams(next);
  };

  const triggerDownload = (
    content: string,
    filename: string,
    mimeType: string,
    labelJa: string,
  ) => {
    if (disabled) return;
    if (
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function" ||
      typeof Blob === "undefined" ||
      typeof document === "undefined"
    ) {
      setNotice({ kind: "alert", message: "書き出し機能を利用できない環境です。" });
      return;
    }
    let blobUrl: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([content], { type: mimeType });
      const created = URL.createObjectURL(blob);
      if (!isValidBlobUrl(created)) {
        setNotice({ kind: "alert", message: "書き出し用 URL の検証に失敗しました。" });
        return;
      }
      blobUrl = created;
      pendingBlobUrlsRef.current.add(created);
      anchor = document.createElement("a");
      anchor.href = created;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      setNotice({ kind: "status", message: `${labelJa} を書き出しました。` });
    } catch {
      setNotice({ kind: "alert", message: `${labelJa} の書き出しに失敗しました。` });
    } finally {
      if (anchor?.parentNode) {
        anchor.parentNode.removeChild(anchor);
      }
      if (blobUrl) {
        pendingBlobUrlsRef.current.delete(blobUrl);
        try {
          if (typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(blobUrl);
          }
        } catch {
          // ignore
        }
      }
    }
  };

  const handleImportFileChange = (ev: ChangeEvent<HTMLInputElement>) => {
    // Always abort any in-flight reader BEFORE 0B/limit validation!
    abortActiveReader();
    const inputEl = ev.currentTarget;
    const file = inputEl.files?.[0] ?? null;
    inputEl.value = "";
    if (!file) return;
    if (editDisabled) return;

    if (file.size === 0) {
      setNotice({ kind: "alert", message: "選択された JSON ファイルが空（0 バイト）です。" });
      return;
    }
    if (file.size > MAX_TEMPO_PACK_BYTES) {
      setNotice({
        kind: "alert",
        message: `JSON ファイルサイズが上限（${MAX_TEMPO_PACK_BYTES} B）を超えています。`,
      });
      return;
    }
    if (typeof FileReader === "undefined") {
      setNotice({ kind: "alert", message: "ファイル読み込み機能を利用できない環境です。" });
      return;
    }

    const expectedGen = readerGenRef.current;
    const expectedScope = scopeKey;
    const reader = new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (
        !mountedRef.current ||
        readerGenRef.current !== expectedGen ||
        activeScopeRef.current !== expectedScope
      ) {
        return;
      }
      const raw = reader.result;
      if (typeof raw !== "string") {
        setNotice({ kind: "alert", message: "JSON ファイルのテキスト復号に失敗しました。" });
        return;
      }
      const bytes = getUtf8ByteLength(raw);
      if (bytes === 0) {
        setNotice({ kind: "alert", message: "JSON データが空です。" });
        return;
      }
      if (raw.trim().replaceAll("\ufeff", "").length === 0) {
        setNotice({ kind: "alert", message: "BOM のみのファイルは読み込めません。" });
        return;
      }
      if (bytes > MAX_TEMPO_PACK_BYTES) {
        setNotice({
          kind: "alert",
          message: `復号後 UTF-8 サイズが上限（${MAX_TEMPO_PACK_BYTES} B）を超えています。`,
        });
        return;
      }
      const parsed = tempoBeatGridStoreActions.parseAndValidatePackJson(raw);
      if (!parsed.ok || !parsed.params) {
        setNotice({ kind: "alert", message: parsed.error ?? "JSON の検証に失敗しました。" });
        return;
      }
      setConfirmAction({
        kind: "import_json",
        params: parsed.params,
        summary: `テンポ ${parsed.params.tempoNodes.length} 点 / 拍子 ${parsed.params.timeSignatures.length} 点 / ${parsed.params.durationSec}秒`,
      });
      setNotice(null);
    };

    reader.onabort = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (selfAbortedReadersRef.current.has(reader)) {
        return; // Self-initiated abort is silent
      }
      if (
        !mountedRef.current ||
        readerGenRef.current !== expectedGen ||
        activeScopeRef.current !== expectedScope
      ) {
        return;
      }
      setNotice({ kind: "alert", message: "ファイル読み込みが中断されました。" });
    };

    reader.onerror = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (
        !mountedRef.current ||
        readerGenRef.current !== expectedGen ||
        activeScopeRef.current !== expectedScope
      ) {
        return;
      }
      setNotice({ kind: "alert", message: "JSON ファイルの読み込み中にエラーが発生しました。" });
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      setNotice({ kind: "alert", message: "JSON ファイルの読み込みを開始できませんでした。" });
    }
  };

  const handleConfirmExecute = () => {
    const action = confirmAction;
    if (!action || disabled) return;
    if (executedConfirmsRef.current.has(action)) return;
    executedConfirmsRef.current.add(action);

    if (action.kind === "import_json") {
      if (isLockedByRecovery) {
        setConfirmAction(null);
        setNotice({ kind: "alert", message: "破損・隔離保護中はインポートできません。" });
        return;
      }
      const res = tempoBeatGridStoreActions.commit(scopeKey, action.params);
      if (!res.ok) {
        // Re-issue a fresh confirm token so user can retry cleanly after rollback
        setConfirmAction({ ...action });
        setNotice({ kind: "alert", message: res.error ?? "インポートの保存に失敗しました。" });
        return;
      }
      setConfirmAction(null);
      setInvalidField(null);
      setNotice({ kind: "status", message: "JSON 設定を読み込みました。" });
      return;
    }

    if (action.kind === "clear_quarantine") {
      const res = tempoBeatGridStoreActions.clearQuarantine(action.scopeKey);
      if (!res.ok) {
        setConfirmAction({ ...action });
        setNotice({ kind: "alert", message: res.error ?? "隔離解除に失敗しました。" });
        return;
      }
      setConfirmAction(null);
      setNotice({ kind: "status", message: "スコープの隔離を解除し既定設定へ復帰しました。" });
      return;
    }

    const res = tempoBeatGridStoreActions.clearTopLevelCorruption();
    if (!res.ok) {
      setConfirmAction({ kind: "clear_corruption" });
      setNotice({ kind: "alert", message: res.error ?? "破損保護の解除に失敗しました。" });
      return;
    }
    setConfirmAction(null);
    setNotice({ kind: "status", message: "破損保護を解除し既定設定へ復帰しました。" });
  };

  // Isolate bare m/M and handled Escape from parent MarkersBeatPanel
  const handleRootKeyDown = (ev: ReactKeyboardEvent<HTMLElement>) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (isImeComposingStudioKey(ev)) return;
    if (ev.key === "m" || ev.key === "M") {
      ev.stopPropagation();
      return;
    }
    if (ev.key === "Escape") {
      if (confirmAction) {
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) setConfirmAction(null);
      } else if (notice !== null) {
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) setNotice(null);
      }
    }
  };

  // Single exclusive alert/status resolution within the studio
  const activeAlertMessage =
    notice?.kind === "alert" ? notice.message : (snapshot.recoveryNotice ?? null);
  const activeStatusMessage =
    activeAlertMessage === null && notice?.kind === "status" ? notice.message : null;

  // Inline SVG curve coordinates
  const svgW = 640;
  const svgH = 190;
  const padL = 40;
  const padR = 12;
  const padT = 16;
  const padB = 26;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const svgDuration = Math.max(1, params.durationSec);
  const svgX = (t: number) => padL + (clampFinite(t, 0, svgDuration, 0) / svgDuration) * plotW;
  const svgY = (bpm: number) =>
    padT + (1 - (clampFinite(bpm, MIN_BPM, MAX_BPM, 120) - MIN_BPM) / (MAX_BPM - MIN_BPM)) * plotH;
  const curvePolyline = computed.curveSamples
    .map((s) => `${svgX(s.timeSec).toFixed(1)},${svgY(s.bpm).toFixed(1)}`)
    .join(" ");
  const firstCurve = computed.curveSamples[0];
  const lastCurve = computed.curveSamples[computed.curveSamples.length - 1];
  const areaPolygon =
    firstCurve && lastCurve
      ? `${svgX(firstCurve.timeSec).toFixed(1)},${(padT + plotH).toFixed(1)} ${curvePolyline} ${svgX(lastCurve.timeSec).toFixed(1)},${(padT + plotH).toFixed(1)}`
      : "";
  const probeX = svgX(computed.probeSnap.probeTimeSec);

  const btnGuard = makeButtonKeyGuard(disabled);
  const editBtnGuard = makeButtonKeyGuard(editDisabled);
  const maxTickForFirstTs = getTicksPerDisplayBeat(params.timeSignatures[0]?.denominator ?? 4) - 1;

  return (
    <section
      aria-label="可変テンポ・拍子グリッドスタジオ"
      data-testid="tempo-beat-grid-panel"
      onKeyDown={handleRootKeyDown}
      className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-[11px] text-[var(--text-primary)]"
    >
      {/* Header / Toggle (outside collapsible body so alerts & recovery modal stay visible) */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <button
          type="button"
          data-testid="tempo-beat-grid-toggle"
          aria-expanded={expanded}
          aria-controls={`${uid}-body`}
          disabled={disabled}
          onKeyDown={btnGuard}
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 items-center gap-1 rounded-[2px] px-1 py-0.5 text-left font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          )}
          <span className="break-words">可変テンポ・拍子グリッド</span>
        </button>
        <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
          {formatFiniteOrDash(computed.metrics.averageBpm, 1)} BPM
        </span>
      </div>

      {/* Single exclusive role="alert" OR role="status" (visible even when collapsed!) */}
      {activeAlertMessage !== null && (
        <div
          role="alert"
          data-testid="tempo-studio-alert"
          className="flex flex-wrap items-start justify-between gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="flex min-w-0 flex-1 items-start gap-1 break-words">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="break-words">{activeAlertMessage}</span>
          </span>
          {isLockedByRecovery && (
            <button
              type="button"
              data-testid="tempo-clear-recovery-btn"
              disabled={disabled}
              onKeyDown={btnGuard}
              onClick={() =>
                setConfirmAction(
                  snapshot.readOnlyCacheCorrupted
                    ? { kind: "clear_corruption" }
                    : { kind: "clear_quarantine", scopeKey },
                )
              }
              className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              {snapshot.readOnlyCacheCorrupted ? "破損保護を解除" : "隔離を解除"}
            </button>
          )}
        </div>
      )}

      {activeStatusMessage !== null && (
        <div
          role="status"
          data-testid="tempo-studio-status"
          className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)] break-words"
        >
          {activeStatusMessage}
        </div>
      )}

      {/* Confirmation modal (rendered outside expanded body so recovery clear works while collapsed!) */}
      {confirmAction !== null && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="tempo-confirm-modal"
          className="space-y-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] p-2 text-[10px] text-[var(--tone-amber-fg)]"
        >
          <p className="font-semibold break-words">
            {confirmAction.kind === "import_json"
              ? "JSON 設定を上書き読み込みしますか？"
              : confirmAction.kind === "clear_quarantine"
                ? "このスコープの隔離を解除して既定設定へ戻しますか？"
                : "保存データ全体の破損保護を解除して初期化しますか？"}
          </p>
          {confirmAction.kind === "import_json" && (
            <p className="break-words text-[var(--text-secondary)]">{confirmAction.summary}</p>
          )}
          <div className="flex flex-wrap justify-end gap-1">
            <button
              type="button"
              data-testid="tempo-confirm-cancel"
              disabled={disabled}
              onKeyDown={btnGuard}
              onClick={() => setConfirmAction(null)}
              className={BTN_BASE}
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="tempo-confirm-ok"
              disabled={disabled}
              onKeyDown={btnGuard}
              onClick={handleConfirmExecute}
              className="inline-flex items-center justify-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              実行
            </button>
          </div>
        </div>
      )}

      {/* Expanded studio body */}
      {expanded && (
        <div
          id={`${uid}-body`}
          data-testid="tempo-beat-grid-body"
          className="min-w-0 space-y-2 pt-1"
        >
          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
            <span className="break-words">{TEMPO_SIMULATION_LABEL}</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="tempo-undo-btn"
                disabled={editDisabled || !snapshot.canUndo}
                onKeyDown={editBtnGuard}
                onClick={() => {
                  const res = tempoBeatGridStoreActions.undo(scopeKey);
                  if (!res.ok)
                    setNotice({ kind: "alert", message: res.error ?? "戻せませんでした。" });
                  else {
                    setInvalidField(null);
                    setNotice({ kind: "status", message: "直前の操作を元に戻しました。" });
                  }
                }}
                aria-label="テンポ設定を元に戻す"
                className={BTN_BASE}
              >
                <Undo2 className="h-3 w-3 shrink-0" />
              </button>
              <button
                type="button"
                data-testid="tempo-redo-btn"
                disabled={editDisabled || !snapshot.canRedo}
                onKeyDown={editBtnGuard}
                onClick={() => {
                  const res = tempoBeatGridStoreActions.redo(scopeKey);
                  if (!res.ok)
                    setNotice({ kind: "alert", message: res.error ?? "やり直せませんでした。" });
                  else {
                    setInvalidField(null);
                    setNotice({ kind: "status", message: "操作をやり直しました。" });
                  }
                }}
                aria-label="テンポ設定をやり直す"
                className={BTN_BASE}
              >
                <Redo2 className="h-3 w-3 shrink-0" />
              </button>
            </div>
          </div>

          {/* 6 Presets */}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
              <span className="font-medium text-[var(--text-secondary)]">楽曲展開見本</span>
              <span
                data-testid="tempo-active-preset-badge"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
              >
                {params.presetId === "custom"
                  ? "カスタム"
                  : getTempoPreset(params.presetId).labelJa}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1">
              {TEMPO_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`tempo-preset-${preset.id}`}
                  aria-pressed={params.presetId === preset.id}
                  disabled={editDisabled}
                  onKeyDown={editBtnGuard}
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`min-w-0 rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium transition-colors break-words disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                    params.presetId === preset.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {preset.labelJa}
                </button>
              ))}
            </div>
          </div>

          {/* Live SVG Tempo Curve & Bar/Beat Ruler */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1">
            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              role="img"
              aria-label="可変テンポ曲線と小節ルーラー図"
              data-testid="tempo-curve-svg"
              className="block h-auto w-full"
            >
              <rect
                x={padL}
                y={padT}
                width={plotW}
                height={plotH}
                fill="var(--bg-panel)"
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              {[40, 80, 120, 160, 200, 240].map((bpm) => (
                <g key={bpm}>
                  <line
                    x1={padL}
                    y1={svgY(bpm)}
                    x2={padL + plotW}
                    y2={svgY(bpm)}
                    stroke="var(--border-subtle)"
                    strokeWidth="1"
                  />
                  <text
                    x={padL - 5}
                    y={svgY(bpm) + 3}
                    textAnchor="end"
                    fontSize="10"
                    fill="var(--text-muted)"
                  >
                    {bpm}
                  </text>
                </g>
              ))}
              {computed.barDownbeats.map((db) => (
                <line
                  key={`bar-${db.index}`}
                  x1={svgX(db.timeSec)}
                  y1={padT}
                  x2={svgX(db.timeSec)}
                  y2={padT + plotH}
                  stroke="var(--border-default)"
                  strokeWidth="1"
                />
              ))}
              {areaPolygon && <polygon points={areaPolygon} fill="var(--accent-tint)" />}
              {curvePolyline && (
                <polyline
                  points={curvePolyline}
                  fill="none"
                  stroke="var(--accent-focus)"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
              )}
              <line
                x1={probeX}
                y1={padT}
                x2={probeX}
                y2={padT + plotH}
                stroke="var(--status-danger)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
              {params.tempoNodes.map((n) => {
                const t = beatToTimeSec(n.beatPosition, params);
                if (t < 0 || t > svgDuration) return null;
                return (
                  <circle
                    key={n.id}
                    cx={svgX(t)}
                    cy={svgY(n.bpm)}
                    r="4.5"
                    fill={n.transition === "ramp" ? "var(--status-ok)" : "var(--status-warn)"}
                    stroke="var(--bg-panel)"
                    strokeWidth="1.5"
                  />
                );
              })}
              <text x={padL} y={svgH - 8} fontSize="10" fill="var(--text-muted)">
                0.0s
              </text>
              <text
                x={svgW - padR}
                y={svgH - 8}
                textAnchor="end"
                fontSize="10"
                fill="var(--text-muted)"
              >
                {formatFiniteOrDash(svgDuration, 1)}s
              </text>
            </svg>
          </div>

          {/* 4-metric KPI Grid */}
          <div data-testid="tempo-metrics-grid" className="grid grid-cols-2 gap-1 text-[10px]">
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">総小節数</div>
              <div data-testid="tempo-metric-bars" className="font-mono font-semibold tabular-nums">
                {computed.metrics.totalBars} 小節
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">総拍点数</div>
              <div
                data-testid="tempo-metric-ticks"
                className="font-mono font-semibold tabular-nums"
              >
                {computed.metrics.totalTicks} 点
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">平均 / 最小-最大</div>
              <div
                data-testid="tempo-metric-bpm"
                className="font-mono font-semibold tabular-nums break-words"
              >
                {formatFiniteOrDash(computed.metrics.averageBpm, 1)} (
                {formatFiniteOrDash(computed.metrics.minBpm, 0)}-
                {formatFiniteOrDash(computed.metrics.maxBpm, 0)})
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">スナップ誤差</div>
              <div
                data-testid="tempo-metric-snap"
                className="font-mono font-semibold tabular-nums break-words"
              >
                {formatFiniteOrDash(computed.metrics.snapDeltaMs, 1)} ms (
                {computed.probeSnap.nearestBbtLabel})
              </div>
            </div>
          </div>

          {/* Grid Parameters */}
          <div className="grid grid-cols-2 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]">
            <label htmlFor={`${uid}-subdiv`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">分割</span>
              <select
                id={`${uid}-subdiv`}
                data-testid="tempo-subdivision-select"
                disabled={editDisabled}
                value={params.subdivision}
                onChange={(e) =>
                  commitParams({
                    ...params,
                    presetId: "custom",
                    subdivision: e.target.value as GridSubdivision,
                  })
                }
                className={SELECT_BASE}
              >
                {ALLOWED_SUBDIVISIONS.map((sub) => (
                  <option key={sub} value={sub}>
                    {sub}
                  </option>
                ))}
              </select>
            </label>

            <label htmlFor={`${uid}-fps`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">FPS (NDF)</span>
              <select
                id={`${uid}-fps`}
                data-testid="tempo-fps-select"
                disabled={editDisabled}
                value={String(params.fps)}
                onChange={(e) => {
                  const val = Number(e.target.value) as TempoFpsOption;
                  if (ALLOWED_FPS_OPTIONS.includes(val)) {
                    commitParams({ ...params, presetId: "custom", fps: val });
                  }
                }}
                className={SELECT_BASE}
              >
                {ALLOWED_FPS_OPTIONS.map((f) => (
                  <option key={f} value={String(f)}>
                    {f}
                  </option>
                ))}
              </select>
            </label>

            <label htmlFor={`${uid}-swing`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[var(--text-secondary)] break-words">
                スウィング ({computed.metrics.effectiveSwingPct}%)
                {computed.metrics.swingDisabledBySubdivision ? "・無効" : ""}
              </span>
              <input
                id={`${uid}-swing`}
                data-testid="tempo-swing-input"
                type="text"
                inputMode="decimal"
                aria-invalid={invalidField === "swingPct" ? "true" : undefined}
                disabled={editDisabled || computed.metrics.swingDisabledBySubdivision}
                value={swingDraft}
                onChange={(e) => setSwingDraft(e.target.value)}
                onBlur={() => {
                  const num = parseStrictFiniteNumber(swingDraft);
                  if (num !== null && num >= MIN_SWING_PCT && num <= MAX_SWING_PCT) {
                    if (num !== params.swingPct) {
                      commitNumericField(
                        "swingPct",
                        swingDraft,
                        MIN_SWING_PCT,
                        MAX_SWING_PCT,
                        "スウィング量",
                      );
                    } else {
                      setInvalidField((prev) => (prev === "swingPct" ? null : prev));
                    }
                  } else {
                    setInvalidField((prev) => (prev === "swingPct" ? null : prev));
                    setSwingDraft(String(params.swingPct));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isImeComposingStudioKey(e)) {
                    e.preventDefault();
                    commitNumericField(
                      "swingPct",
                      swingDraft,
                      MIN_SWING_PCT,
                      MAX_SWING_PCT,
                      "スウィング量",
                    );
                  }
                }}
                className={INPUT_BASE}
              />
            </label>

            <label htmlFor={`${uid}-offset`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">オフセット (ms)</span>
              <input
                id={`${uid}-offset`}
                data-testid="tempo-offset-input"
                type="text"
                inputMode="numeric"
                aria-invalid={invalidField === "offsetMs" ? "true" : undefined}
                disabled={editDisabled}
                value={offsetDraft}
                onChange={(e) => setOffsetDraft(e.target.value)}
                onBlur={() => {
                  const num = parseStrictInteger(offsetDraft);
                  if (num !== null && num >= MIN_OFFSET_MS && num <= MAX_OFFSET_MS) {
                    if (num !== params.offsetMs) {
                      commitNumericField(
                        "offsetMs",
                        offsetDraft,
                        MIN_OFFSET_MS,
                        MAX_OFFSET_MS,
                        "開始オフセット",
                        true,
                      );
                    } else {
                      setInvalidField((prev) => (prev === "offsetMs" ? null : prev));
                    }
                  } else {
                    setInvalidField((prev) => (prev === "offsetMs" ? null : prev));
                    setOffsetDraft(String(params.offsetMs));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isImeComposingStudioKey(e)) {
                    e.preventDefault();
                    commitNumericField(
                      "offsetMs",
                      offsetDraft,
                      MIN_OFFSET_MS,
                      MAX_OFFSET_MS,
                      "開始オフセット",
                      true,
                    );
                  }
                }}
                className={INPUT_BASE}
              />
            </label>

            <label htmlFor={`${uid}-dur`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">総尺 (秒)</span>
              <input
                id={`${uid}-dur`}
                data-testid="tempo-duration-input"
                type="text"
                inputMode="decimal"
                aria-invalid={invalidField === "durationSec" ? "true" : undefined}
                disabled={editDisabled}
                value={durationDraft}
                onChange={(e) => setDurationDraft(e.target.value)}
                onBlur={() => {
                  const num = parseStrictFiniteNumber(durationDraft);
                  if (num !== null && num >= MIN_DURATION_SEC && num <= MAX_DURATION_SEC) {
                    if (num !== params.durationSec) {
                      commitNumericField(
                        "durationSec",
                        durationDraft,
                        MIN_DURATION_SEC,
                        MAX_DURATION_SEC,
                        "総尺",
                      );
                    } else {
                      setInvalidField((prev) => (prev === "durationSec" ? null : prev));
                    }
                  } else {
                    setInvalidField((prev) => (prev === "durationSec" ? null : prev));
                    setDurationDraft(String(params.durationSec));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isImeComposingStudioKey(e)) {
                    e.preventDefault();
                    commitNumericField(
                      "durationSec",
                      durationDraft,
                      MIN_DURATION_SEC,
                      MAX_DURATION_SEC,
                      "総尺",
                    );
                  }
                }}
                className={INPUT_BASE}
              />
            </label>

            <label htmlFor={`${uid}-probe`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">プローブ (秒)</span>
              <input
                id={`${uid}-probe`}
                data-testid="tempo-probe-input"
                type="text"
                inputMode="decimal"
                aria-invalid={invalidField === "probeTimeSec" ? "true" : undefined}
                disabled={editDisabled}
                value={probeDraft}
                onChange={(e) => setProbeDraft(e.target.value)}
                onBlur={() => {
                  const num = parseStrictFiniteNumber(probeDraft);
                  if (num !== null && num >= 0 && num <= params.durationSec) {
                    if (num !== params.probeTimeSec) {
                      commitNumericField(
                        "probeTimeSec",
                        probeDraft,
                        0,
                        params.durationSec,
                        "プローブ時刻",
                      );
                    } else {
                      setInvalidField((prev) => (prev === "probeTimeSec" ? null : prev));
                    }
                  } else {
                    setInvalidField((prev) => (prev === "probeTimeSec" ? null : prev));
                    setProbeDraft(String(params.probeTimeSec));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isImeComposingStudioKey(e)) {
                    e.preventDefault();
                    commitNumericField(
                      "probeTimeSec",
                      probeDraft,
                      0,
                      params.durationSec,
                      "プローブ時刻",
                    );
                  }
                }}
                className={INPUT_BASE}
              />
            </label>
          </div>

          {/* Bidirectional Converter Card */}
          <div
            data-testid="tempo-converter-card"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
          >
            <div className="font-semibold text-[var(--text-secondary)]">
              双方向変換（小節:拍:Tick ↔ 実時刻 / フレーム）
            </div>
            <div className="grid grid-cols-3 gap-1">
              <input
                aria-label="変換小節番号"
                data-testid="conv-bar-input"
                type="text"
                disabled={editDisabled}
                value={convBar}
                onChange={(e) => setConvBar(e.target.value)}
                placeholder={`小節(1-${MAX_BAR_NUMBER})`}
                className={INPUT_BASE}
              />
              <input
                aria-label="変換拍番号"
                data-testid="conv-beat-input"
                type="text"
                disabled={editDisabled}
                value={convBeat}
                onChange={(e) => setConvBeat(e.target.value)}
                placeholder="拍"
                className={INPUT_BASE}
              />
              <input
                aria-label="変換Tick"
                data-testid="conv-tick-input"
                type="text"
                disabled={editDisabled}
                value={convTick}
                onChange={(e) => setConvTick(e.target.value)}
                placeholder={`0-${maxTickForFirstTs}`}
                className={INPUT_BASE}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span
                data-testid="conv-bbt-output"
                className="font-mono tabular-nums text-[var(--text-secondary)] break-words"
              >
                {convBbtResult.ok
                  ? `${convBbtResult.timecode} / ${convBbtResult.frame}f (拍 ${formatFiniteOrDash(convBbtResult.beat, 2)})`
                  : "入力確認"}
              </span>
              <button
                type="button"
                data-testid="conv-bbt-apply"
                disabled={editDisabled}
                onKeyDown={editBtnGuard}
                onClick={handleApplyBbtToTime}
                className={BTN_BASE}
              >
                時刻へ反映
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1">
              <input
                aria-label="変換実時刻秒"
                data-testid="conv-time-input"
                type="text"
                disabled={editDisabled}
                value={convTimeSec}
                onChange={(e) => setConvTimeSec(e.target.value)}
                placeholder="秒"
                className={INPUT_BASE}
              />
              <input
                aria-label="変換フレーム番号"
                data-testid="conv-frame-input"
                type="text"
                disabled={editDisabled}
                value={convFrame}
                onChange={(e) => setConvFrame(e.target.value)}
                placeholder="フレーム"
                className={INPUT_BASE}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span
                data-testid="conv-time-output"
                className="font-mono tabular-nums text-[var(--text-secondary)] break-words"
              >
                {convTimeResult.ok
                  ? `${convTimeResult.bbtLabel} (拍 ${formatFiniteOrDash(convTimeResult.beat, 2)})`
                  : "入力確認"}
              </span>
              <div className="flex gap-1">
                <button
                  type="button"
                  data-testid="conv-time-apply"
                  disabled={editDisabled}
                  onKeyDown={editBtnGuard}
                  onClick={handleApplyTimeToBbt}
                  className={BTN_BASE}
                >
                  秒→拍
                </button>
                <button
                  type="button"
                  data-testid="conv-frame-apply"
                  disabled={editDisabled}
                  onKeyDown={editBtnGuard}
                  onClick={handleApplyFrameToTime}
                  className={BTN_BASE}
                >
                  f→拍
                </button>
              </div>
            </div>
            {convError && (
              <div className="text-[var(--btn-danger-fg)] break-words">{convError}</div>
            )}
          </div>

          {/* Tempo Nodes Section */}
          <div
            data-testid="tempo-nodes-section"
            className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
          >
            <div className="flex items-center justify-between font-semibold text-[var(--text-secondary)]">
              <span>
                テンポ変化ノード ({params.tempoNodes.length}/{MAX_TEMPO_NODES})
              </span>
            </div>
            <div className="space-y-1">
              {params.tempoNodes.map((node, idx) => (
                <div
                  key={node.id}
                  className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="min-w-0 flex-1 font-mono tabular-nums break-words">
                      拍{node.beatPosition} · {node.bpm} BPM ·{" "}
                      {node.transition === "ramp" ? "加速/減速" : "瞬間"}
                      {node.label ? ` · ${node.label}` : ""}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-testid={`tempo-node-lock-${node.id}`}
                        aria-label={`${node.id} ロック切替`}
                        disabled={editDisabled}
                        onKeyDown={editBtnGuard}
                        onClick={() => {
                          const res = updateTempoNode(params, node.id, { locked: !node.locked });
                          if (res.ok && res.value) commitParams(res.value);
                        }}
                        className={BTN_BASE}
                      >
                        {node.locked ? (
                          <Lock className="h-3 w-3 shrink-0" />
                        ) : (
                          <Unlock className="h-3 w-3 shrink-0" />
                        )}
                      </button>
                      {idx > 0 && (
                        <button
                          type="button"
                          data-testid={`tempo-node-remove-${node.id}`}
                          aria-label={`${node.id} 削除`}
                          disabled={editDisabled || node.locked}
                          onKeyDown={editBtnGuard}
                          onClick={() => {
                            const res = removeTempoNode(params, node.id);
                            if (!res.ok || !res.value)
                              setNotice({
                                kind: "alert",
                                message: res.error ?? "削除できませんでした。",
                              });
                            else commitParams(res.value);
                          }}
                          className={BTN_BASE}
                        >
                          <Trash2 className="h-3 w-3 shrink-0" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    {idx > 0 && (
                      <input
                        key={`${node.id}-beat-${node.beatPosition}`}
                        aria-label={`${node.id} 拍位置`}
                        data-testid={`tempo-node-edit-beat-${node.id}`}
                        type="text"
                        inputMode="decimal"
                        defaultValue={String(node.beatPosition)}
                        disabled={editDisabled || node.locked}
                        aria-invalid={invalidField === `node-beat-${node.id}` ? "true" : undefined}
                        onBlur={(e) => {
                          const parsed = parseStrictFiniteNumber(e.target.value);
                          if (parsed === null) {
                            e.target.value = String(node.beatPosition);
                            setInvalidField(`node-beat-${node.id}`);
                            setNotice({
                              kind: "alert",
                              message: "拍位置は有効な数値で入力してください。",
                            });
                            return;
                          }
                          if (parsed === node.beatPosition) return;
                          const res = updateTempoNode(params, node.id, { beatPosition: parsed });
                          if (!res.ok || !res.value) {
                            e.target.value = String(node.beatPosition);
                            setInvalidField(`node-beat-${node.id}`);
                            setNotice({
                              kind: "alert",
                              message: res.error ?? "拍位置を更新できませんでした。",
                            });
                          } else {
                            commitParams(res.value);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !isImeComposingStudioKey(e)) {
                            e.preventDefault();
                            e.currentTarget.blur();
                          }
                        }}
                        className={INPUT_BASE}
                      />
                    )}
                    <input
                      key={`${node.id}-bpm-${node.bpm}`}
                      aria-label={`${node.id} BPM`}
                      data-testid={`tempo-node-edit-bpm-${node.id}`}
                      type="text"
                      inputMode="decimal"
                      defaultValue={String(node.bpm)}
                      disabled={editDisabled || node.locked}
                      aria-invalid={invalidField === `node-bpm-${node.id}` ? "true" : undefined}
                      onBlur={(e) => {
                        const parsed = parseStrictFiniteNumber(e.target.value);
                        if (parsed === null) {
                          e.target.value = String(node.bpm);
                          setInvalidField(`node-bpm-${node.id}`);
                          setNotice({
                            kind: "alert",
                            message: "BPM は有効な数値で入力してください。",
                          });
                          return;
                        }
                        if (parsed === node.bpm) return;
                        const res = updateTempoNode(params, node.id, { bpm: parsed });
                        if (!res.ok || !res.value) {
                          e.target.value = String(node.bpm);
                          setInvalidField(`node-bpm-${node.id}`);
                          setNotice({
                            kind: "alert",
                            message: res.error ?? "BPM を更新できませんでした。",
                          });
                        } else {
                          commitParams(res.value);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !isImeComposingStudioKey(e)) {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      className={INPUT_BASE}
                    />
                    <select
                      aria-label={`${node.id} 遷移種別`}
                      data-testid={`tempo-node-edit-transition-${node.id}`}
                      value={node.transition}
                      disabled={editDisabled || node.locked}
                      onChange={(e) => {
                        const res = updateTempoNode(params, node.id, {
                          transition: e.target.value as TempoTransition,
                        });
                        if (!res.ok || !res.value) {
                          setNotice({
                            kind: "alert",
                            message: res.error ?? "遷移種別を更新できませんでした。",
                          });
                        } else {
                          commitParams(res.value);
                        }
                      }}
                      className={SELECT_BASE}
                    >
                      <option value="step">瞬間 (step)</option>
                      <option value="ramp">ランプ (ramp)</option>
                    </select>
                    <input
                      key={`${node.id}-label-${node.label}`}
                      aria-label={`${node.id} ラベル`}
                      data-testid={`tempo-node-edit-label-${node.id}`}
                      type="text"
                      defaultValue={node.label}
                      disabled={editDisabled || node.locked}
                      aria-invalid={invalidField === `node-label-${node.id}` ? "true" : undefined}
                      onBlur={(e) => {
                        if (e.target.value === node.label) return;
                        const res = updateTempoNode(params, node.id, { label: e.target.value });
                        if (!res.ok || !res.value) {
                          e.target.value = node.label;
                          setInvalidField(`node-label-${node.id}`);
                          setNotice({
                            kind: "alert",
                            message: res.error ?? "ラベルを更新できませんでした。",
                          });
                        } else {
                          commitParams(res.value);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !isImeComposingStudioKey(e)) {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      className={INPUT_BASE}
                    />
                  </div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1 pt-0.5">
              <input
                aria-label="新規テンポ拍位置"
                data-testid="new-tempo-beat"
                type="text"
                disabled={editDisabled}
                value={newTempoBeat}
                onChange={(e) => setNewTempoBeat(e.target.value)}
                placeholder={`拍(${MIN_BEAT_POSITION}-${MAX_BEAT_POSITION})`}
                className={INPUT_BASE}
              />
              <input
                aria-label="新規テンポBPM"
                data-testid="new-tempo-bpm"
                type="text"
                disabled={editDisabled}
                value={newTempoBpm}
                onChange={(e) => setNewTempoBpm(e.target.value)}
                placeholder={`BPM(${MIN_BPM}-${MAX_BPM})`}
                className={INPUT_BASE}
              />
              <select
                aria-label="新規テンポ遷移種別"
                data-testid="new-tempo-transition"
                disabled={editDisabled}
                value={newTempoTransition}
                onChange={(e) => setNewTempoTransition(e.target.value as TempoTransition)}
                className={SELECT_BASE}
              >
                <option value="step">瞬間切替 (step)</option>
                <option value="ramp">連続ランプ (ramp)</option>
              </select>
              <input
                aria-label="新規テンポラベル"
                data-testid="new-tempo-label"
                type="text"
                disabled={editDisabled}
                value={newTempoLabel}
                onChange={(e) => setNewTempoLabel(e.target.value)}
                placeholder="ラベル"
                className={INPUT_BASE}
              />
            </div>
            <button
              type="button"
              data-testid="add-tempo-node-btn"
              disabled={editDisabled || params.tempoNodes.length >= MAX_TEMPO_NODES}
              onKeyDown={editBtnGuard}
              onClick={handleAddTempoNode}
              className={`${BTN_BASE} w-full`}
            >
              <Plus className="h-3 w-3 shrink-0" />
              <span>テンポノードを追加</span>
            </button>
          </div>

          {/* Time Signature Nodes Section */}
          <div
            data-testid="tempo-timesigs-section"
            className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
          >
            <div className="font-semibold text-[var(--text-secondary)]">
              拍子変更 ({params.timeSignatures.length}/{MAX_TIME_SIGNATURE_NODES})
            </div>
            <div className="space-y-1">
              {params.timeSignatures.map((ts, idx) => (
                <div
                  key={ts.id}
                  className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-mono tabular-nums">
                      {ts.barNumber} 小節目 · {ts.numerator}/{ts.denominator}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid={`ts-node-lock-${ts.id}`}
                        aria-label={`${ts.id} 拍子ロック切替`}
                        disabled={editDisabled}
                        onKeyDown={editBtnGuard}
                        onClick={() => {
                          const res = updateTimeSignatureNode(params, ts.id, {
                            locked: !ts.locked,
                          });
                          if (res.ok && res.value) commitParams(res.value);
                        }}
                        className={BTN_BASE}
                      >
                        {ts.locked ? (
                          <Lock className="h-3 w-3 shrink-0" />
                        ) : (
                          <Unlock className="h-3 w-3 shrink-0" />
                        )}
                      </button>
                      {idx > 0 && (
                        <button
                          type="button"
                          data-testid={`ts-node-remove-${ts.id}`}
                          aria-label={`${ts.id} 拍子削除`}
                          disabled={editDisabled || ts.locked}
                          onKeyDown={editBtnGuard}
                          onClick={() => {
                            const res = removeTimeSignatureNode(params, ts.id);
                            if (!res.ok || !res.value)
                              setNotice({
                                kind: "alert",
                                message: res.error ?? "削除できませんでした。",
                              });
                            else commitParams(res.value);
                          }}
                          className={BTN_BASE}
                        >
                          <Trash2 className="h-3 w-3 shrink-0" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {idx > 0 && (
                      <input
                        key={`${ts.id}-bar-${ts.barNumber}`}
                        aria-label={`${ts.id} 小節番号`}
                        data-testid={`ts-node-edit-bar-${ts.id}`}
                        type="text"
                        inputMode="numeric"
                        defaultValue={String(ts.barNumber)}
                        disabled={editDisabled || ts.locked}
                        aria-invalid={invalidField === `ts-bar-${ts.id}` ? "true" : undefined}
                        onBlur={(e) => {
                          const parsed = parseStrictInteger(e.target.value);
                          if (parsed === null) {
                            e.target.value = String(ts.barNumber);
                            setInvalidField(`ts-bar-${ts.id}`);
                            setNotice({
                              kind: "alert",
                              message: "小節番号は整数で入力してください。",
                            });
                            return;
                          }
                          if (parsed === ts.barNumber) return;
                          const res = updateTimeSignatureNode(params, ts.id, { barNumber: parsed });
                          if (!res.ok || !res.value) {
                            e.target.value = String(ts.barNumber);
                            setInvalidField(`ts-bar-${ts.id}`);
                            setNotice({
                              kind: "alert",
                              message: res.error ?? "小節番号を更新できませんでした。",
                            });
                          } else {
                            commitParams(res.value);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !isImeComposingStudioKey(e)) {
                            e.preventDefault();
                            e.currentTarget.blur();
                          }
                        }}
                        className={INPUT_BASE}
                      />
                    )}
                    <select
                      aria-label={`${ts.id} 分子`}
                      data-testid={`ts-node-edit-num-${ts.id}`}
                      value={String(ts.numerator)}
                      disabled={editDisabled || ts.locked}
                      onChange={(e) => {
                        const res = updateTimeSignatureNode(params, ts.id, {
                          numerator: Number(e.target.value) as TimeSignatureNumerator,
                        });
                        if (!res.ok || !res.value) {
                          setNotice({
                            kind: "alert",
                            message: res.error ?? "分子を更新できませんでした。",
                          });
                        } else {
                          commitParams(res.value);
                        }
                      }}
                      className={SELECT_BASE}
                    >
                      {ALLOWED_NUMERATORS.map((n) => (
                        <option key={n} value={String(n)}>
                          {n}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={`${ts.id} 分母`}
                      data-testid={`ts-node-edit-den-${ts.id}`}
                      value={String(ts.denominator)}
                      disabled={editDisabled || ts.locked}
                      onChange={(e) => {
                        const res = updateTimeSignatureNode(params, ts.id, {
                          denominator: Number(e.target.value) as TimeSignatureDenominator,
                        });
                        if (!res.ok || !res.value) {
                          setNotice({
                            kind: "alert",
                            message: res.error ?? "分母を更新できませんでした。",
                          });
                        } else {
                          commitParams(res.value);
                        }
                      }}
                      className={SELECT_BASE}
                    >
                      {ALLOWED_DENOMINATORS.map((d) => (
                        <option key={d} value={String(d)}>
                          /{d}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-1 pt-0.5">
              <input
                aria-label="新規拍子小節番号"
                data-testid="new-ts-bar"
                type="text"
                disabled={editDisabled}
                value={newTsBar}
                onChange={(e) => setNewTsBar(e.target.value)}
                placeholder={`小節(${MIN_BAR_NUMBER}-${MAX_BAR_NUMBER})`}
                className={INPUT_BASE}
              />
              <select
                aria-label="新規拍子分子"
                data-testid="new-ts-num"
                disabled={editDisabled}
                value={String(newTsNum)}
                onChange={(e) => setNewTsNum(Number(e.target.value) as TimeSignatureNumerator)}
                className={SELECT_BASE}
              >
                {ALLOWED_NUMERATORS.map((n) => (
                  <option key={n} value={String(n)}>
                    {n}
                  </option>
                ))}
              </select>
              <select
                aria-label="新規拍子分母"
                data-testid="new-ts-den"
                disabled={editDisabled}
                value={String(newTsDen)}
                onChange={(e) => setNewTsDen(Number(e.target.value) as TimeSignatureDenominator)}
                className={SELECT_BASE}
              >
                {ALLOWED_DENOMINATORS.map((d) => (
                  <option key={d} value={String(d)}>
                    /{d}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              data-testid="add-ts-node-btn"
              disabled={editDisabled || params.timeSignatures.length >= MAX_TIME_SIGNATURE_NODES}
              onKeyDown={editBtnGuard}
              onClick={handleAddTimeSig}
              className={`${BTN_BASE} w-full`}
            >
              <Plus className="h-3 w-3 shrink-0" />
              <span>拍子変更を追加</span>
            </button>
          </div>

          {/* 4-Format Exports + JSON Import */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]">
            <div className="font-semibold text-[var(--text-secondary)]">書き出し・設定読込</div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-testid="export-tempo-json"
                disabled={disabled}
                onKeyDown={btnGuard}
                onClick={() =>
                  triggerDownload(
                    tempoBeatGridStoreActions.exportPackJson(scopeKey),
                    "tempo-grid.json",
                    "application/json;charset=utf-8",
                    "JSON 設定",
                  )
                }
                className={BTN_BASE}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>JSON</span>
              </button>
              <button
                type="button"
                data-testid="export-tempo-csv"
                disabled={disabled}
                onKeyDown={btnGuard}
                onClick={() =>
                  triggerDownload(
                    exportTempoCueSheetCsv(params, computed),
                    "beat-cuesheet.csv",
                    "text/csv;charset=utf-8",
                    "CSV キュー表",
                  )
                }
                className={BTN_BASE}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                data-testid="export-tempo-md"
                disabled={disabled}
                onKeyDown={btnGuard}
                onClick={() =>
                  triggerDownload(
                    exportTempoCueSheetMarkdown(params, computed),
                    "beat-cuesheet.md",
                    "text/markdown;charset=utf-8",
                    "Markdown キュー表",
                  )
                }
                className={BTN_BASE}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>Markdown</span>
              </button>
              <button
                type="button"
                data-testid="export-tempo-svg"
                disabled={disabled}
                onKeyDown={btnGuard}
                onClick={() =>
                  triggerDownload(
                    exportTempoCurveSvg(params, computed, "dark"),
                    "tempo-curve.svg",
                    "image/svg+xml;charset=utf-8",
                    "SVG テンポ曲線",
                  )
                }
                className={BTN_BASE}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>SVG</span>
              </button>
            </div>
            <input
              ref={fileInputRef}
              data-testid="import-tempo-file-input"
              type="file"
              accept="application/json,.json"
              disabled={editDisabled}
              onChange={handleImportFileChange}
              className="hidden"
            />
            <button
              type="button"
              data-testid="import-tempo-json-btn"
              disabled={editDisabled}
              onKeyDown={editBtnGuard}
              onClick={() => fileInputRef.current?.click()}
              className={`${BTN_BASE} w-full`}
            >
              <Upload className="h-3 w-3 shrink-0" />
              <span>JSON 設定を読み込む</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
