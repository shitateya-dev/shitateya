import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Lock,
  Plus,
  Redo2,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  Waves,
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
  addWarpMarker,
  computeElasticComparison,
  ELASTIC_MAX_DURATION_SEC,
  ELASTIC_MAX_FINE_CENTS,
  ELASTIC_MAX_PITCH_ST,
  ELASTIC_MAX_STRETCH,
  ELASTIC_MAX_WARP_MARKERS,
  ELASTIC_MIN_DURATION_SEC,
  ELASTIC_MIN_FINE_CENTS,
  ELASTIC_MIN_PITCH_ST,
  ELASTIC_MIN_STRETCH,
  ELASTIC_PRESETS,
  ELASTIC_SIMULATION_LABEL,
  ELASTIC_WINDOW_SIZES,
  type ElasticAlgorithm,
  type ElasticPresetId,
  type ElasticSvgPalette,
  type ElasticWavePitchParams,
  type ElasticWindowSize,
  exportElasticReportCsv,
  exportElasticReportMarkdown,
  exportElasticReportSvg,
  formatFiniteOrDash,
  getElasticPreset,
  getElasticSvgPalette,
  getElasticUtf8ByteLength,
  moveWarpMarker,
  removeWarpMarker,
  resetWarpMarkers,
  type StereoCoherenceMode,
  toggleWarpMarkerLock,
  updateSourceDurationWithMarkers,
} from "./elasticWavePitchEngine";
import {
  type ElasticScopeParts,
  elasticWavePitchActions,
  exportElasticPackJson,
  MAX_ELASTIC_PACK_BYTES,
  normalizeElasticScopeKey,
  useElasticWavePitchState,
  validateElasticPackJson,
} from "./elasticWavePitchStore";

export interface ElasticWavePitchStudioPanelProps extends ElasticScopeParts {
  disabled?: boolean;
  defaultOpen?: boolean;
  className?: string;
}

type FeedbackNotice = {
  readonly kind: "error" | "info";
  readonly text: string;
};

type ConfirmAction =
  | { readonly kind: "import"; readonly params: ElasticWavePitchParams; readonly summary: string }
  | { readonly kind: "clearQuarantine"; readonly summary: string }
  | { readonly kind: "clearTopLevel"; readonly summary: string };

const DISABLED_BTN_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const BTN_CLS = `inline-flex min-h-[26px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`;

const PRIMARY_BTN_CLS = `inline-flex min-h-[26px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)] hover:bg-[var(--tone-blue-bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`;

const DANGER_BTN_CLS = `inline-flex min-h-[26px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLS}`;

const INPUT_CLS = `h-[26px] w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_BTN_CLS}`;

const URL_REVOKE_DELAY_MS = 1_500;

function parseStrictDraftNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === "-" || trimmed === "+" || trimmed === ".") return null;
  if (/^(?:nan|[+-]?infinity)$/i.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  return Object.is(num, -0) ? 0 : num;
}

function isValidBlobUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0) return false;
  if (!url.startsWith("blob:") || /\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function detectTheme(el: HTMLElement | null): "dark" | "light" {
  try {
    const host = el?.closest?.("[data-theme]");
    if (host?.getAttribute("data-theme") === "light") return "light";
    if (typeof document !== "undefined") {
      if (document.documentElement?.getAttribute("data-theme") === "light") return "light";
    }
  } catch {
    // minimal harness safe
  }
  return "dark";
}

function resolveHexPalette(el: HTMLElement | null, theme: "dark" | "light"): ElasticSvgPalette {
  const fb = getElasticSvgPalette(theme);
  try {
    if (typeof getComputedStyle !== "function") return fb;
    const host = el ?? (typeof document !== "undefined" ? document.documentElement : null);
    if (!host) return fb;
    const style = getComputedStyle(host);
    const readHex = (name: string, fallback: string) => {
      const val = style.getPropertyValue(name)?.trim();
      return val && /^#[0-9a-fA-F]{3,8}$/.test(val) ? val : fallback;
    };
    return {
      bg: readHex("--bg-canvas", fb.bg),
      surface: readHex("--bg-panel", fb.surface),
      border: readHex("--border-default", fb.border),
      text: readHex("--text-primary", fb.text),
      muted: readHex("--text-muted", fb.muted),
      sourceWave: readHex("--text-muted", fb.sourceWave),
      processedWave: readHex("--accent-focus", fb.processedWave),
      marker: readHex("--status-warn", fb.marker),
      warn: readHex("--status-danger", fb.warn),
    };
  } catch {
    return fb;
  }
}

function shouldBlockButtonKey(ev: ReactKeyboardEvent<HTMLElement>): boolean {
  if (ev.key !== "Enter" && ev.key !== " ") return false;
  return Boolean(isImeComposingKeyEvent(ev) || ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey);
}

function formatPresetLabel(id: ElasticPresetId): string {
  if (id === "custom") return "カスタム";
  return ELASTIC_PRESETS.find((p) => p.id === id)?.labelJa ?? id;
}

export function ElasticWavePitchStudioPanel({
  scopeKey,
  projectId,
  trackId,
  clipScopeKey,
  disabled = false,
  defaultOpen = false,
  className = "",
}: ElasticWavePitchStudioPanelProps) {
  const normalizedScope = useMemo(
    () => normalizeElasticScopeKey({ scopeKey, projectId, trackId, clipScopeKey }),
    [scopeKey, projectId, trackId, clipScopeKey],
  );
  const snap = useElasticWavePitchState(normalizedScope);
  const params = snap.params;

  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [notice, setNotice] = useState<FeedbackNotice | null>(null);
  const [invalidFields, setInvalidFields] = useState<ReadonlySet<string>>(() => new Set());

  // Controlled text drafts for validated numeric inputs
  const [stretchDraft, setStretchDraft] = useState(() => String(params.timeStretchRatio));
  const [pitchDraft, setPitchDraft] = useState(() => String(params.pitchShiftSemitones));
  const [centsDraft, setCentsDraft] = useState(() => String(params.fineCents));
  const [durationDraft, setDurationDraft] = useState(() => String(params.sourceDurationSec));

  // New warp marker draft inputs
  const [markerSourceDraft, setMarkerSourceDraft] = useState("5.0");
  const [markerTargetDraft, setMarkerTargetDraft] = useState("5.0");
  const [markerLabelDraft, setMarkerLabelDraft] = useState("");

  // Export / Import state
  const [exportJsonText, setExportJsonText] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const markerSeqRef = useRef(0);
  const selfAbortedReadersRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const executedConfirmRef = useRef<WeakSet<ConfirmAction>>(new WeakSet());
  const pendingUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const prevScopeRef = useRef(normalizedScope);

  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, "_");
  const algoSelectId = `ew-algo-${uid}`;
  const stereoSelectId = `ew-stereo-${uid}`;
  const windowSelectId = `ew-win-${uid}`;
  const stretchInputId = `ew-stretch-${uid}`;
  const pitchInputId = `ew-pitch-${uid}`;
  const centsInputId = `ew-cents-${uid}`;
  const durationInputId = `ew-duration-${uid}`;
  const markerSrcId = `ew-msrc-${uid}`;
  const markerDstId = `ew-mdst-${uid}`;
  const markerLabelId = `ew-mlabel-${uid}`;

  const clearFieldInvalid = useCallback((field: string) => {
    setInvalidFields((prev) => {
      if (!prev.has(field)) return prev;
      const next = new Set(prev);
      next.delete(field);
      return next;
    });
  }, []);

  const markFieldInvalid = useCallback((field: string) => {
    setInvalidFields((prev) => {
      if (prev.has(field)) return prev;
      const next = new Set(prev);
      next.add(field);
      return next;
    });
  }, []);

  const syncDraftsFromParams = useCallback((p: ElasticWavePitchParams) => {
    setStretchDraft(String(p.timeStretchRatio));
    setPitchDraft(String(p.pitchShiftSemitones));
    setCentsDraft(String(p.fineCents));
    setDurationDraft(String(p.sourceDurationSec));
    setInvalidFields(new Set());
  }, []);

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      selfAbortedReadersRef.current.add(reader);
      try {
        reader.abort();
      } catch {
        // ignore
      }
    }
  }, []);

  // Keep numeric drafts synchronized when params change externally (preset/undo/redo/import/scope)
  useEffect(() => {
    syncDraftsFromParams(params);
  }, [params, syncDraftsFromParams]);

  // Reset ephemeral UI state on scope switch
  useEffect(() => {
    if (prevScopeRef.current !== normalizedScope) {
      prevScopeRef.current = normalizedScope;
      abortActiveReader();
      setConfirmAction(null);
      setNotice(null);
      setInvalidFields(new Set());
      setExportJsonText("");
      setImportJsonText("");
    }
  }, [normalizedScope, abortActiveReader]);

  // Auto-close confirm modal and abort reader on disabled or collapse.
  // When collapsed (not disabled), keep explicit quarantine/top-level clear modals
  // reachable from the visible collapsed banner while closing import modals.
  useEffect(() => {
    if (disabled) {
      abortActiveReader();
      setConfirmAction(null);
      return;
    }
    if (!isOpen) {
      abortActiveReader();
      setConfirmAction((prev) => (prev?.kind === "import" ? null : prev));
    }
  }, [disabled, isOpen, abortActiveReader]);

  // Register Escape handler ONLY while confirm modal is open (LIFO stack, no window keydown)
  useEffect(() => {
    if (!confirmAction) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [confirmAction]);

  // Cleanup active readers, blob URLs, and timers on unmount
  useEffect(() => {
    return () => {
      abortActiveReader();
      for (const timer of pendingTimersRef.current) {
        clearTimeout(timer);
      }
      pendingTimersRef.current.clear();
      for (const url of pendingUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      pendingUrlsRef.current.clear();
    };
  }, [abortActiveReader]);

  const comparison = useMemo(() => computeElasticComparison(params), [params]);
  const lockedScope = snap.readOnlyCacheCorrupted || snap.quarantined;

  const commitChange = useCallback(
    (next: ElasticWavePitchParams, okMessage?: string) => {
      if (disabled) return;
      const res = elasticWavePitchActions.commitParams(normalizedScope, next);
      if (!res.ok) {
        setNotice({ kind: "error", text: res.error ?? "設定の保存に失敗しました。" });
        return;
      }
      setNotice(okMessage ? { kind: "info", text: okMessage } : null);
    },
    [disabled, normalizedScope],
  );

  const handleButtonKeyDown = useCallback(
    (ev: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (disabled || ev.currentTarget.disabled) {
        if (ev.key === "Enter" || ev.key === " ") ev.preventDefault();
        return;
      }
      if (shouldBlockButtonKey(ev)) {
        ev.preventDefault();
      }
    },
    [disabled],
  );

  const handleTextInputEscape = useCallback(
    (ev: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, resetFn: () => void) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        resetFn();
      }
    },
    [],
  );

  const handleApplyPreset = (presetId: Exclude<ElasticPresetId, "custom">) => {
    if (disabled || lockedScope) return;
    const preset = getElasticPreset(presetId);
    // Always resync drafts & clear stale invalid states even on no-op same-preset clicks
    syncDraftsFromParams(preset.params);
    commitChange(preset.params, `見本「${preset.labelJa}」を適用しました。`);
  };

  const clearDraftErrorOnBlur = useCallback((field: string) => {
    setInvalidFields((prev) => {
      if (!prev.has(field)) return prev;
      const next = new Set(prev);
      next.delete(field);
      if (next.size === 0) {
        setNotice((cur) => (cur?.kind === "error" ? null : cur));
      }
      return next;
    });
  }, []);

  const handleNumericDraftCommit = (
    field: string,
    raw: string,
    min: number,
    max: number,
    labelJa: string,
    apply: (val: number) => void,
  ) => {
    if (disabled) return;
    const parsed = parseStrictDraftNumber(raw);
    if (parsed === null || parsed < min || parsed > max) {
      markFieldInvalid(field);
      setNotice({
        kind: "error",
        text: `${labelJa}は ${min}〜${max} の有限な数値で入力してください。`,
      });
      return;
    }
    clearFieldInvalid(field);
    apply(parsed);
  };

  const handleAddMarker = () => {
    if (disabled) return;
    const s = parseStrictDraftNumber(markerSourceDraft);
    const t = parseStrictDraftNumber(markerTargetDraft);
    if (s === null) {
      markFieldInvalid("markerSource");
      setNotice({ kind: "error", text: "マーカー元時刻は有限な数値で入力してください。" });
      return;
    }
    if (t === null) {
      markFieldInvalid("markerTarget");
      setNotice({ kind: "error", text: "マーカー先時刻は有限な数値で入力してください。" });
      return;
    }
    markerSeqRef.current += 1;
    const id = `mk-${Date.now().toString(36)}-${markerSeqRef.current}`;
    const res = addWarpMarker(params, {
      id,
      sourceTimeSec: s,
      targetTimeSec: t,
      label: markerLabelDraft.trim() || `点${params.warpMarkers.length + 1}`,
      locked: false,
    });
    if (!res.ok || !res.value) {
      markFieldInvalid("markerSource");
      markFieldInvalid("markerTarget");
      setNotice({ kind: "error", text: res.error ?? "マーカーを追加できませんでした。" });
      return;
    }
    clearFieldInvalid("markerSource");
    clearFieldInvalid("markerTarget");
    setMarkerLabelDraft("");
    commitChange(res.value, "ワープマーカーを追加しました。");
  };

  const handleNudgeMarker = (id: string, deltaTargetSec: number) => {
    if (disabled) return;
    const mk = params.warpMarkers.find((m) => m.id === id);
    if (!mk) return;
    const res = moveWarpMarker(
      params,
      id,
      mk.sourceTimeSec,
      Number((mk.targetTimeSec + deltaTargetSec).toFixed(3)),
    );
    if (!res.ok || !res.value) {
      setNotice({ kind: "error", text: res.error ?? "マーカーを移動できませんでした。" });
      return;
    }
    commitChange(res.value, "ワープマーカーを移動しました。");
  };

  const handleToggleMarkerLock = (id: string) => {
    if (disabled) return;
    const res = toggleWarpMarkerLock(params, id);
    if (!res.ok || !res.value) {
      setNotice({ kind: "error", text: res.error ?? "ロック状態を変更できませんでした。" });
      return;
    }
    commitChange(res.value);
  };

  const handleRemoveMarker = (id: string) => {
    if (disabled) return;
    const res = removeWarpMarker(params, id);
    if (!res.ok || !res.value) {
      setNotice({ kind: "error", text: res.error ?? "マーカーを削除できませんでした。" });
      return;
    }
    commitChange(res.value, "ワープマーカーを削除しました。");
  };

  const handleResetMarkers = () => {
    if (disabled) return;
    commitChange(resetWarpMarkers(params), "ワープマーカーをリセットしました。");
  };

  const handleUndo = () => {
    if (disabled) return;
    const res = elasticWavePitchActions.undo(normalizedScope);
    if (!res.ok) {
      setNotice({ kind: "error", text: res.error ?? "元に戻せませんでした。" });
      return;
    }
    setNotice({ kind: "info", text: "直前の操作を元に戻しました。" });
  };

  const handleRedo = () => {
    if (disabled) return;
    const res = elasticWavePitchActions.redo(normalizedScope);
    if (!res.ok) {
      setNotice({ kind: "error", text: res.error ?? "やり直せませんでした。" });
      return;
    }
    setNotice({ kind: "info", text: "操作をやり直しました。" });
  };

  const triggerDownloadBlob = useCallback(
    (content: string, mimeType: string, filename: string, labelJa: string) => {
      if (disabled) return;
      if (typeof document === "undefined" || typeof document.createElement !== "function") {
        setNotice({ kind: "error", text: `${labelJa}を書き出せませんでした（非対応環境）。` });
        return;
      }
      let url: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      try {
        const blob = new Blob([content], { type: mimeType });
        url = URL.createObjectURL(blob);
        if (!isValidBlobUrl(url)) {
          try {
            if (typeof url === "string") URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
          setNotice({ kind: "error", text: `${labelJa}の生成 URL が不正なため中止しました。` });
          return;
        }
        pendingUrlsRef.current.add(url);
        anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        anchor.style.display = "none";
        document.body?.appendChild(anchor);
        anchor.click();

        const createdUrl = url;
        const timer = setTimeout(() => {
          pendingTimersRef.current.delete(timer);
          pendingUrlsRef.current.delete(createdUrl);
          try {
            URL.revokeObjectURL(createdUrl);
          } catch {
            // ignore
          }
        }, URL_REVOKE_DELAY_MS);
        pendingTimersRef.current.add(timer);
        setNotice({ kind: "info", text: `${labelJa}を書き出しました。` });
      } catch {
        if (url && pendingUrlsRef.current.has(url)) {
          pendingUrlsRef.current.delete(url);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
        }
        setNotice({ kind: "error", text: `${labelJa}の書き出しに失敗しました。` });
      } finally {
        if (anchor?.parentNode) {
          anchor.parentNode.removeChild(anchor);
        }
      }
    },
    [disabled],
  );

  const handleExportJson = () => {
    if (disabled) return;
    const text = exportElasticPackJson(params, normalizedScope);
    setExportJsonText(text);
    setNotice({ kind: "info", text: "設定 JSON を生成しました。" });
  };

  const handleExportCsv = () => {
    const csv = exportElasticReportCsv(params, comparison, normalizedScope);
    triggerDownloadBlob(csv, "text/csv;charset=utf-8", "elastic-wave-report.csv", "CSV レポート");
  };

  const handleExportMarkdown = () => {
    const md = exportElasticReportMarkdown(params, comparison, normalizedScope);
    triggerDownloadBlob(
      md,
      "text/markdown;charset=utf-8",
      "elastic-wave-report.md",
      "Markdown レポート",
    );
  };

  const handleExportSvg = () => {
    const theme = detectTheme(rootRef.current);
    const palette = resolveHexPalette(rootRef.current, theme);
    const svg = exportElasticReportSvg(params, comparison, normalizedScope, theme, palette);
    triggerDownloadBlob(
      svg,
      "image/svg+xml;charset=utf-8",
      "elastic-wave-compare.svg",
      "SVG 比較図",
    );
  };

  const handlePrepareImportFromText = () => {
    if (disabled || lockedScope) return;
    const validated = validateElasticPackJson(importJsonText);
    if (!validated.ok || !validated.value) {
      markFieldInvalid("importJson");
      setNotice({ kind: "error", text: validated.error ?? "JSON の検証に失敗しました。" });
      return;
    }
    clearFieldInvalid("importJson");
    setConfirmAction({
      kind: "import",
      params: validated.value,
      summary: `設定を読み込みます（見本: ${formatPresetLabel(validated.value.presetId)} / 速度 ${validated.value.timeStretchRatio.toFixed(2)}x / 音程 ${validated.value.pitchShiftSemitones} 半音 / マーカー ${validated.value.warpMarkers.length} 点）。`,
    });
  };

  const handleFileChange = (ev: ChangeEvent<HTMLInputElement>) => {
    // Always abort any in-flight reader BEFORE 0B / oversize checks
    abortActiveReader();
    const input = ev.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || disabled || lockedScope) return;

    if (file.size === 0) {
      setNotice({ kind: "error", text: "空ファイルは読み込めません。" });
      return;
    }
    if (file.size > MAX_ELASTIC_PACK_BYTES) {
      setNotice({
        kind: "error",
        text: `ファイルサイズが上限（${MAX_ELASTIC_PACK_BYTES} B）を超えています。`,
      });
      return;
    }
    if (typeof FileReader !== "function") {
      setNotice({ kind: "error", text: "この環境ではファイル読み込みを利用できません。" });
      return;
    }

    const gen = readerGenRef.current;
    const reader = new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (gen !== readerGenRef.current) return;
      activeReaderRef.current = null;
      const result = reader.result;
      if (typeof result !== "string") {
        setNotice({ kind: "error", text: "ファイル内容を文字列として読み取れませんでした。" });
        return;
      }
      const stripped = result.replace(/^\ufeff/, "").trim();
      if (stripped.length === 0) {
        setNotice({ kind: "error", text: "ファイル内容が空（または BOM のみ）です。" });
        return;
      }
      if (getElasticUtf8ByteLength(result) > MAX_ELASTIC_PACK_BYTES) {
        setNotice({
          kind: "error",
          text: `復号後のデータサイズが上限（${MAX_ELASTIC_PACK_BYTES} B）を超えています。`,
        });
        return;
      }
      setImportJsonText(result);
      const validated = validateElasticPackJson(result);
      if (!validated.ok || !validated.value) {
        markFieldInvalid("importJson");
        setNotice({ kind: "error", text: validated.error ?? "ファイル内の JSON が不正です。" });
        return;
      }
      clearFieldInvalid("importJson");
      setConfirmAction({
        kind: "import",
        params: validated.value,
        summary: `ファイルから設定を読み込みます（見本: ${formatPresetLabel(validated.value.presetId)} / マーカー ${validated.value.warpMarkers.length} 点）。`,
      });
    };

    reader.onerror = () => {
      if (gen !== readerGenRef.current) return;
      activeReaderRef.current = null;
      setNotice({ kind: "error", text: "ファイルの読み込み中にエラーが発生しました。" });
    };

    reader.onabort = () => {
      if (selfAbortedReadersRef.current.has(reader)) {
        return; // Self-initiated abort is silent
      }
      if (gen !== readerGenRef.current) return;
      activeReaderRef.current = null;
      setNotice({ kind: "error", text: "ファイルの読み込みが外部要因で中断されました。" });
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      activeReaderRef.current = null;
      setNotice({ kind: "error", text: "ファイル読み込みの開始に失敗しました。" });
    }
  };

  const handleConfirmExecute = () => {
    if (disabled || !confirmAction) return;
    if (executedConfirmRef.current.has(confirmAction)) return;
    executedConfirmRef.current.add(confirmAction);

    const action = confirmAction;
    setConfirmAction(null);

    if (action.kind === "import") {
      const res = elasticWavePitchActions.importPack(normalizedScope, action.params);
      if (!res.ok) {
        setNotice({ kind: "error", text: res.error ?? "設定の取り込みに失敗しました。" });
        return;
      }
      setNotice({ kind: "info", text: "設定を読み込みました。" });
      return;
    }
    if (action.kind === "clearQuarantine") {
      const res = elasticWavePitchActions.clearScopeQuarantine(normalizedScope);
      if (!res.ok) {
        setNotice({ kind: "error", text: res.error ?? "隔離の解除に失敗しました。" });
        return;
      }
      setNotice({ kind: "info", text: "このスコープの隔離を解除し既定設定に戻しました。" });
      return;
    }
    const res = elasticWavePitchActions.clearTopLevelCorruption(normalizedScope);
    if (!res.ok) {
      setNotice({ kind: "error", text: res.error ?? "破損保護の解除に失敗しました。" });
      return;
    }
    setNotice({ kind: "info", text: "破損保護を解除し保存領域を初期化しました。" });
  };

  // Single exclusive alert/status resolution:
  // If ANY error or recovery notice exists, render EXACTLY ONE role="alert".
  // Otherwise, if info notice exists, render EXACTLY ONE role="status".
  const activeAlertText = notice?.kind === "error" ? notice.text : snap.recoveryNotice;
  const activeStatusText = activeAlertText === null && notice?.kind === "info" ? notice.text : null;

  // Build SVG polylines for live DOM visualization (using theme CSS vars only)
  const svgW = 600;
  const svgH = 128;
  const svgMid = 64;
  const svgAmp = 48;
  const toPolyline = (arr: readonly number[]) =>
    arr
      .map((v, i) => {
        const x = (i / Math.max(1, arr.length - 1)) * svgW;
        const y = svgMid - v * svgAmp;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  const srcPolyline = toPolyline(comparison.sourceSigned);
  const dstPolyline = toPolyline(comparison.processedSigned);

  const m = comparison.metrics;

  return (
    <div
      ref={rootRef}
      data-testid="elastic-wave-pitch-panel"
      data-panel-open={isOpen ? "true" : "false"}
      data-scope-key={normalizedScope}
      className={`min-w-0 max-w-full shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] ${className}`}
    >
      <button
        type="button"
        aria-expanded={isOpen}
        data-testid="elastic-wave-pitch-summary"
        onClick={() => setIsOpen((v) => !v)}
        onKeyDown={handleButtonKeyDown}
        className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-x-2 gap-y-1 bg-[var(--bg-panel)] px-2.5 py-1.5 text-left select-none hover:bg-[var(--bg-hover)]"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Waves className="h-3.5 w-3.5 shrink-0 text-[var(--tone-cyan-fg)]" />
          <span className="break-words text-[10px] font-semibold tracking-[0.03em] text-[var(--text-primary)]">
            波形伸縮・音程スタジオ
          </span>
          <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-amber-fg)]">
            {ELASTIC_SIMULATION_LABEL}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
          <span>{formatPresetLabel(params.presetId)}</span>
          <span>{formatFiniteOrDash(params.timeStretchRatio, 2)}x</span>
          <span>{formatFiniteOrDash(m.totalCents, 0)}c</span>
        </div>
      </button>

      {/* Single exclusive notification banner (visible even when collapsed for recoveryNotice) */}
      {activeAlertText && (
        <div
          role="alert"
          aria-live="assertive"
          data-testid="elastic-feedback-alert"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5 break-words">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{activeAlertText}</span>
          </span>
          {(snap.readOnlyCacheCorrupted || snap.quarantined) && (
            <button
              type="button"
              disabled={disabled}
              data-testid="elastic-clear-corruption-btn"
              onClick={() => {
                if (disabled) return;
                setConfirmAction(
                  snap.readOnlyCacheCorrupted
                    ? {
                        kind: "clearTopLevel",
                        summary: "保存領域の破損保護を解除し、既定設定で初期化します。",
                      }
                    : {
                        kind: "clearQuarantine",
                        summary: `スコープ「${normalizedScope}」の隔離を解除し、既定設定へ戻します。`,
                      },
                );
              }}
              onKeyDown={handleButtonKeyDown}
              className={DANGER_BTN_CLS}
            >
              <ShieldAlert className="h-3 w-3 shrink-0" />
              <span>{snap.readOnlyCacheCorrupted ? "破損保護を解除" : "隔離を解除"}</span>
            </button>
          )}
        </div>
      )}
      {activeStatusText && (
        <div
          role="status"
          aria-live="polite"
          data-testid="elastic-feedback-status"
          className="border-t border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2.5 py-1 text-[10px] break-words text-[var(--tone-emerald-fg)]"
        >
          {activeStatusText}
        </div>
      )}

      {isOpen && (
        <div className="space-y-2.5 border-t border-[var(--border-subtle)] p-2.5">
          {/* Top toolbar: Presets & Undo/Redo */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap gap-1">
              {ELASTIC_PRESETS.map((preset) => {
                const active = params.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={disabled || lockedScope}
                    data-testid={`elastic-preset-${preset.id}`}
                    aria-pressed={active}
                    onClick={() => handleApplyPreset(preset.id)}
                    onKeyDown={handleButtonKeyDown}
                    className={`inline-flex min-h-[26px] items-center rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } ${DISABLED_BTN_CLS}`}
                  >
                    {preset.labelJa}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={disabled || lockedScope || !snap.canUndo}
                data-testid="elastic-undo-btn"
                onClick={handleUndo}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLS}
              >
                <Undo2 className="h-3 w-3 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                disabled={disabled || lockedScope || !snap.canRedo}
                data-testid="elastic-redo-btn"
                onClick={handleRedo}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLS}
              >
                <Redo2 className="h-3 w-3 shrink-0" />
                <span>やり直す</span>
              </button>
            </div>
          </div>

          {/* Metrics cards */}
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">出力尺 / 元尺</div>
              <div
                data-testid="elastic-metric-duration"
                className="mt-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]"
              >
                {formatFiniteOrDash(m.outputDurationSec, 2)}s /{" "}
                {formatFiniteOrDash(params.sourceDurationSec, 2)}s
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">音程倍率 / 総セント</div>
              <div
                data-testid="elastic-metric-pitch"
                className="mt-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]"
              >
                {formatFiniteOrDash(m.pitchRatio, 3)}x / {formatFiniteOrDash(m.totalCents, 0)}c
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">基準 440Hz 移調先</div>
              <div className="mt-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
                {formatFiniteOrDash(m.shiftedRefFreqHz, 1)} Hz
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">局所速度 (最小/最大)</div>
              <div className="mt-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
                {formatFiniteOrDash(m.minLocalSpeedRate, 2)}x /{" "}
                {formatFiniteOrDash(m.maxLocalSpeedRate, 2)}x
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="text-[10px] text-[var(--text-muted)]">トランジェント / 定位</div>
              <div className="mt-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
                {formatFiniteOrDash(m.transientPreservationPct, 0)}% /{" "}
                {formatFiniteOrDash(m.stereoCoherencePct, 0)}%
              </div>
            </div>
            <div
              className={`min-w-0 rounded-[2px] border p-2 ${
                m.clippingRisk
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)]"
              }`}
            >
              <div className="text-[10px] text-[var(--text-secondary)]">クリッピング判定</div>
              <div
                data-testid="elastic-metric-clipping"
                className={`mt-0.5 text-[11px] font-semibold ${
                  m.clippingRisk ? "text-[var(--btn-danger-fg)]" : "text-[var(--tone-emerald-fg)]"
                }`}
              >
                {m.clippingRisk ? "危険あり" : "安全"} ({formatFiniteOrDash(m.estimatedPeak, 2)})
              </div>
            </div>
          </div>

          {/* Parameter Controls */}
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-4">
            <label
              htmlFor={algoSelectId}
              className="block min-w-0 space-y-1 text-[10px] text-[var(--text-secondary)]"
            >
              <span>処理方式</span>
              <select
                id={algoSelectId}
                disabled={disabled || lockedScope}
                value={params.algorithm}
                data-testid="elastic-algorithm-select"
                onChange={(e) =>
                  commitChange({
                    ...params,
                    presetId: "custom",
                    algorithm: e.target.value as ElasticAlgorithm,
                  })
                }
                className={INPUT_CLS}
              >
                <option value="wsola">WSOLA（声・ナレーション向け）</option>
                <option value="phase_vocoder_locked">位相ロック（和音・音楽向け）</option>
              </select>
            </label>

            <label
              htmlFor={stretchInputId}
              className="block min-w-0 space-y-1 text-[10px] text-[var(--text-secondary)]"
            >
              <span>再生速度倍率 (&gt;1 で短縮 / &lt;1 で延長)</span>
              <input
                id={stretchInputId}
                type="text"
                inputMode="decimal"
                disabled={disabled || lockedScope}
                value={stretchDraft}
                data-testid="elastic-stretch-input"
                aria-invalid={invalidFields.has("stretch") || undefined}
                onChange={(e) => {
                  const raw = e.target.value;
                  setStretchDraft(raw);
                  handleNumericDraftCommit(
                    "stretch",
                    raw,
                    ELASTIC_MIN_STRETCH,
                    ELASTIC_MAX_STRETCH,
                    "再生速度倍率",
                    (val) => commitChange({ ...params, presetId: "custom", timeStretchRatio: val }),
                  );
                }}
                onBlur={() => {
                  setStretchDraft(String(params.timeStretchRatio));
                  clearDraftErrorOnBlur("stretch");
                }}
                onKeyDown={(e) =>
                  handleTextInputEscape(e, () => {
                    setStretchDraft(String(params.timeStretchRatio));
                    clearFieldInvalid("stretch");
                    setNotice(null);
                  })
                }
                className={`${INPUT_CLS} tabular-nums`}
              />
            </label>

            <label
              htmlFor={pitchInputId}
              className="block min-w-0 space-y-1 text-[10px] text-[var(--text-secondary)]"
            >
              <span>音程移調 (半音: -24〜24)</span>
              <input
                id={pitchInputId}
                type="text"
                inputMode="decimal"
                disabled={disabled || lockedScope}
                value={pitchDraft}
                data-testid="elastic-pitch-input"
                aria-invalid={invalidFields.has("pitch") || undefined}
                onChange={(e) => {
                  const raw = e.target.value;
                  setPitchDraft(raw);
                  handleNumericDraftCommit(
                    "pitch",
                    raw,
                    ELASTIC_MIN_PITCH_ST,
                    ELASTIC_MAX_PITCH_ST,
                    "音程（半音）",
                    (val) =>
                      commitChange({ ...params, presetId: "custom", pitchShiftSemitones: val }),
                  );
                }}
                onBlur={() => {
                  setPitchDraft(String(params.pitchShiftSemitones));
                  clearDraftErrorOnBlur("pitch");
                }}
                onKeyDown={(e) =>
                  handleTextInputEscape(e, () => {
                    setPitchDraft(String(params.pitchShiftSemitones));
                    clearFieldInvalid("pitch");
                    setNotice(null);
                  })
                }
                className={`${INPUT_CLS} tabular-nums`}
              />
            </label>

            <label
              htmlFor={centsInputId}
              className="block min-w-0 space-y-1 text-[10px] text-[var(--text-secondary)]"
            >
              <span>微調整 (セント: -50〜50)</span>
              <input
                id={centsInputId}
                type="text"
                inputMode="decimal"
                disabled={disabled || lockedScope}
                value={centsDraft}
                data-testid="elastic-cents-input"
                aria-invalid={invalidFields.has("cents") || undefined}
                onChange={(e) => {
                  const raw = e.target.value;
                  setCentsDraft(raw);
                  handleNumericDraftCommit(
                    "cents",
                    raw,
                    ELASTIC_MIN_FINE_CENTS,
                    ELASTIC_MAX_FINE_CENTS,
                    "微調整（セント）",
                    (val) => commitChange({ ...params, presetId: "custom", fineCents: val }),
                  );
                }}
                onBlur={() => {
                  setCentsDraft(String(params.fineCents));
                  clearDraftErrorOnBlur("cents");
                }}
                onKeyDown={(e) =>
                  handleTextInputEscape(e, () => {
                    setCentsDraft(String(params.fineCents));
                    clearFieldInvalid("cents");
                    setNotice(null);
                  })
                }
                className={`${INPUT_CLS} tabular-nums`}
              />
            </label>

            <label
              htmlFor={stereoSelectId}
              className="block min-w-0 space-y-1 text-[10px] text-[var(--text-secondary)]"
            >
              <span>ステレオ定位モード</span>
              <select
                id={stereoSelectId}
                disabled={disabled || lockedScope}
                value={params.stereoCoherenceMode}
                onChange={(e) =>
                  commitChange({
                    ...params,
                    presetId: "custom",
                    stereoCoherenceMode: e.target.value as StereoCoherenceMode,
                  })
                }
                className={INPUT_CLS}
              >
                <option value="linked_ms">M/S リンク</option>
                <option value="phase_locked">位相ロック保持</option>
                <option value="independent">左右独立</option>
              </select>
            </label>

            <label
              htmlFor={windowSelectId}
              className="block min-w-0 space-y-1 text-[10px] text-[var(--text-secondary)]"
            >
              <span>解析窓サイズ</span>
              <select
                id={windowSelectId}
                disabled={disabled || lockedScope}
                value={params.windowSize}
                onChange={(e) =>
                  commitChange({
                    ...params,
                    presetId: "custom",
                    windowSize: Number(e.target.value) as ElasticWindowSize,
                  })
                }
                className={INPUT_CLS}
              >
                {ELASTIC_WINDOW_SIZES.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz} samples
                  </option>
                ))}
              </select>
            </label>

            <label
              htmlFor={durationInputId}
              className="block min-w-0 space-y-1 text-[10px] text-[var(--text-secondary)]"
            >
              <span>元尺 (秒: 0.5〜3600)</span>
              <input
                id={durationInputId}
                type="text"
                inputMode="decimal"
                disabled={disabled || lockedScope}
                value={durationDraft}
                data-testid="elastic-duration-input"
                aria-invalid={invalidFields.has("duration") || undefined}
                onChange={(e) => {
                  const raw = e.target.value;
                  setDurationDraft(raw);
                  handleNumericDraftCommit(
                    "duration",
                    raw,
                    ELASTIC_MIN_DURATION_SEC,
                    ELASTIC_MAX_DURATION_SEC,
                    "元尺（秒）",
                    (val) => {
                      const res = updateSourceDurationWithMarkers(params, val);
                      if (!res.ok || !res.value) {
                        markFieldInvalid("duration");
                        setNotice({
                          kind: "error",
                          text: res.error ?? "元尺を変更できませんでした。",
                        });
                        return;
                      }
                      commitChange(res.value);
                    },
                  );
                }}
                onBlur={() => {
                  setDurationDraft(String(params.sourceDurationSec));
                  clearDraftErrorOnBlur("duration");
                }}
                onKeyDown={(e) =>
                  handleTextInputEscape(e, () => {
                    setDurationDraft(String(params.sourceDurationSec));
                    clearFieldInvalid("duration");
                    setNotice(null);
                  })
                }
                className={`${INPUT_CLS} tabular-nums`}
              />
            </label>

            <div className="min-w-0 space-y-1 text-[10px] text-[var(--text-secondary)]">
              <div className="flex justify-between tabular-nums">
                <span>Dry/Wet</span>
                <span>{formatFiniteOrDash(params.dryWetPct, 0)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                disabled={disabled || lockedScope}
                value={params.dryWetPct}
                aria-label="Dry/Wet ミックス"
                onChange={(e) =>
                  commitChange({
                    ...params,
                    presetId: "custom",
                    dryWetPct: Number(e.target.value),
                  })
                }
                className="st-range w-full"
              />
            </div>
          </div>

          {/* Sliders row */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="min-w-0 space-y-1 text-[10px] text-[var(--text-secondary)]">
              <div className="flex justify-between tabular-nums">
                <span>フォルマント保護</span>
                <span>{formatFiniteOrDash(params.formantPreservePct, 0)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                disabled={disabled || lockedScope}
                value={params.formantPreservePct}
                aria-label="フォルマント保護"
                onChange={(e) =>
                  commitChange({
                    ...params,
                    presetId: "custom",
                    formantPreservePct: Number(e.target.value),
                  })
                }
                className="st-range w-full"
              />
            </div>
            <div className="min-w-0 space-y-1 text-[10px] text-[var(--text-secondary)]">
              <div className="flex justify-between tabular-nums">
                <span>トランジェント保護感度</span>
                <span>{formatFiniteOrDash(params.transientSensitivityPct, 0)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                disabled={disabled || lockedScope}
                value={params.transientSensitivityPct}
                aria-label="トランジェント保護感度"
                onChange={(e) =>
                  commitChange({
                    ...params,
                    presetId: "custom",
                    transientSensitivityPct: Number(e.target.value),
                  })
                }
                className="st-range w-full"
              />
            </div>
          </div>

          {/* Dual SVG visualizations */}
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10px]">
                <span className="font-semibold text-[var(--text-primary)]">処理前後 波形比較</span>
                <span className="text-[var(--text-muted)]">
                  破線＝元波形 / 実線＝処理後 / 縦線＝マーカー
                </span>
              </div>
              <svg
                viewBox={`0 0 ${svgW} ${svgH}`}
                role="img"
                aria-label="処理前後波形比較"
                data-testid="elastic-wave-compare-svg"
                className="h-[120px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
              >
                <line
                  x1="0"
                  y1={svgMid}
                  x2={svgW}
                  y2={svgMid}
                  stroke="var(--border-default)"
                  strokeWidth="1"
                />
                <polyline
                  points={srcPolyline}
                  fill="none"
                  stroke="var(--text-muted)"
                  strokeWidth="1.2"
                  strokeDasharray="3 2"
                />
                <polyline
                  points={dstPolyline}
                  fill="none"
                  stroke="var(--accent-focus)"
                  strokeWidth="1.6"
                />
                {params.warpMarkers.map((mk) => {
                  const x = (mk.sourceTimeSec / Math.max(0.5, params.sourceDurationSec)) * svgW;
                  return (
                    <line
                      key={mk.id}
                      x1={x.toFixed(1)}
                      y1="4"
                      x2={x.toFixed(1)}
                      y2={svgH - 4}
                      stroke="var(--status-warn)"
                      strokeWidth="1.5"
                      strokeDasharray="3 2"
                    />
                  );
                })}
              </svg>
            </div>

            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10px]">
                <span className="font-semibold text-[var(--text-primary)]">
                  倍音シフトグラフ (440Hz 基準)
                </span>
                <span className="tabular-nums text-[var(--text-muted)]">
                  440Hz → {formatFiniteOrDash(m.shiftedRefFreqHz, 1)}Hz
                </span>
              </div>
              <svg
                viewBox="0 0 600 128"
                role="img"
                aria-label="倍音シフトグラフ"
                data-testid="elastic-harmonic-shift-svg"
                className="h-[120px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
              >
                <line
                  x1="16"
                  y1="104"
                  x2="584"
                  y2="104"
                  stroke="var(--border-default)"
                  strokeWidth="1"
                />
                {comparison.harmonics.map((pt, idx) => {
                  const gx = 30 + idx * 68;
                  const sh = pt.sourceAmp * 78;
                  const dh = pt.targetAmp * 78;
                  return (
                    <g key={pt.harmonicIndex}>
                      <rect x={gx} y={104 - sh} width="18" height={sh} fill="var(--text-muted)" />
                      <rect
                        x={gx + 22}
                        y={104 - dh}
                        width="18"
                        height={dh}
                        fill="var(--accent-focus)"
                      />
                      <text
                        x={gx + 20}
                        y="120"
                        fill="var(--text-secondary)"
                        fontSize="10"
                        textAnchor="middle"
                      >
                        H{pt.harmonicIndex}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Warp Markers Editor */}
          <div className="min-w-0 space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                ワープマーカー ({params.warpMarkers.length} / {ELASTIC_MAX_WARP_MARKERS})
              </span>
              <button
                type="button"
                disabled={disabled || lockedScope || params.warpMarkers.length === 0}
                data-testid="elastic-marker-reset-btn"
                onClick={handleResetMarkers}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLS}
              >
                <RotateCcw className="h-3 w-3 shrink-0" />
                <span>マーカー初期化</span>
              </button>
            </div>

            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-4">
              <label htmlFor={markerSrcId} className="min-w-0 text-[10px] text-[var(--text-muted)]">
                <span>元時刻(秒)</span>
                <input
                  id={markerSrcId}
                  type="text"
                  inputMode="decimal"
                  disabled={disabled || lockedScope}
                  value={markerSourceDraft}
                  aria-invalid={invalidFields.has("markerSource") || undefined}
                  onChange={(e) => {
                    setMarkerSourceDraft(e.target.value);
                    clearFieldInvalid("markerSource");
                  }}
                  onKeyDown={(e) => handleTextInputEscape(e, () => setMarkerSourceDraft("5.0"))}
                  className={`${INPUT_CLS} mt-0.5 tabular-nums`}
                />
              </label>
              <label htmlFor={markerDstId} className="min-w-0 text-[10px] text-[var(--text-muted)]">
                <span>先時刻(秒)</span>
                <input
                  id={markerDstId}
                  type="text"
                  inputMode="decimal"
                  disabled={disabled || lockedScope}
                  value={markerTargetDraft}
                  aria-invalid={invalidFields.has("markerTarget") || undefined}
                  onChange={(e) => {
                    setMarkerTargetDraft(e.target.value);
                    clearFieldInvalid("markerTarget");
                  }}
                  onKeyDown={(e) => handleTextInputEscape(e, () => setMarkerTargetDraft("5.0"))}
                  className={`${INPUT_CLS} mt-0.5 tabular-nums`}
                />
              </label>
              <label
                htmlFor={markerLabelId}
                className="min-w-0 text-[10px] text-[var(--text-muted)]"
              >
                <span>ラベル</span>
                <input
                  id={markerLabelId}
                  type="text"
                  disabled={disabled || lockedScope}
                  value={markerLabelDraft}
                  placeholder="例: 語頭合わせ"
                  onChange={(e) => setMarkerLabelDraft(e.target.value)}
                  onKeyDown={(e) => handleTextInputEscape(e, () => setMarkerLabelDraft(""))}
                  className={`${INPUT_CLS} mt-0.5`}
                />
              </label>
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={disabled || lockedScope}
                  data-testid="elastic-marker-add-btn"
                  onClick={handleAddMarker}
                  onKeyDown={handleButtonKeyDown}
                  className={`${PRIMARY_BTN_CLS} w-full`}
                >
                  <Plus className="h-3 w-3 shrink-0" />
                  <span>追加</span>
                </button>
              </div>
            </div>

            {params.warpMarkers.length === 0 ? (
              <p className="m-0 text-[10px] text-[var(--text-muted)]">
                ワープマーカー未設定（全体に等倍率の伸縮が適用されます）。
              </p>
            ) : (
              <div className="space-y-1">
                {params.warpMarkers.map((mk) => (
                  <div
                    key={mk.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2 tabular-nums">
                      <span className="break-words font-medium text-[var(--text-primary)]">
                        {mk.label || mk.id}
                      </span>
                      <span className="text-[var(--text-secondary)]">
                        {formatFiniteOrDash(mk.sourceTimeSec, 3)}s →{" "}
                        {formatFiniteOrDash(mk.targetTimeSec, 3)}s
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={disabled || lockedScope || mk.locked}
                        onClick={() => handleNudgeMarker(mk.id, -0.1)}
                        onKeyDown={handleButtonKeyDown}
                        className={BTN_CLS}
                      >
                        -0.1s
                      </button>
                      <button
                        type="button"
                        disabled={disabled || lockedScope || mk.locked}
                        onClick={() => handleNudgeMarker(mk.id, 0.1)}
                        onKeyDown={handleButtonKeyDown}
                        className={BTN_CLS}
                      >
                        +0.1s
                      </button>
                      <button
                        type="button"
                        disabled={disabled || lockedScope}
                        aria-label={mk.locked ? "ロック解除" : "ロック"}
                        onClick={() => handleToggleMarkerLock(mk.id)}
                        onKeyDown={handleButtonKeyDown}
                        className={BTN_CLS}
                      >
                        {mk.locked ? (
                          <Lock className="h-3 w-3 shrink-0" />
                        ) : (
                          <Unlock className="h-3 w-3 shrink-0" />
                        )}
                        <span>{mk.locked ? "解除" : "固定"}</span>
                      </button>
                      <button
                        type="button"
                        disabled={disabled || lockedScope || mk.locked}
                        aria-label="マーカー削除"
                        onClick={() => handleRemoveMarker(mk.id)}
                        onKeyDown={handleButtonKeyDown}
                        className={DANGER_BTN_CLS}
                      >
                        <Trash2 className="h-3 w-3 shrink-0" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 4-format Export & JSON Import */}
          <div className="min-w-0 space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                書き出し・設定データ読込
              </span>
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="elastic-export-json-btn"
                  onClick={handleExportJson}
                  onKeyDown={handleButtonKeyDown}
                  className={BTN_CLS}
                >
                  <Download className="h-3 w-3 shrink-0" />
                  <span>JSON</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="elastic-export-csv-btn"
                  onClick={handleExportCsv}
                  onKeyDown={handleButtonKeyDown}
                  className={BTN_CLS}
                >
                  <FileSpreadsheet className="h-3 w-3 shrink-0" />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="elastic-export-md-btn"
                  onClick={handleExportMarkdown}
                  onKeyDown={handleButtonKeyDown}
                  className={BTN_CLS}
                >
                  <FileText className="h-3 w-3 shrink-0" />
                  <span>Markdown</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="elastic-export-svg-btn"
                  onClick={handleExportSvg}
                  onKeyDown={handleButtonKeyDown}
                  className={BTN_CLS}
                >
                  <ImageIcon className="h-3 w-3 shrink-0" />
                  <span>SVG</span>
                </button>
              </div>
            </div>

            {exportJsonText && (
              <textarea
                readOnly
                rows={4}
                value={exportJsonText}
                aria-label="書き出した波形伸縮設定 JSON"
                data-testid="elastic-export-json-textarea"
                className="font-timecode w-full min-w-0 resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none"
              />
            )}

            <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
              <textarea
                rows={3}
                disabled={disabled}
                value={importJsonText}
                data-testid="elastic-import-json-textarea"
                aria-label="取り込む波形伸縮設定 JSON"
                aria-invalid={invalidFields.has("importJson") || undefined}
                placeholder="設定 JSON を貼り付け、または下のボタンからファイルを選択"
                onChange={(e) => {
                  setImportJsonText(e.target.value);
                  clearFieldInvalid("importJson");
                }}
                onKeyDown={(e) => handleTextInputEscape(e, () => setImportJsonText(""))}
                className={`font-timecode w-full min-w-0 resize-y rounded-[2px] border bg-[var(--bg-surface)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${
                  invalidFields.has("importJson")
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-subtle)]"
                } ${DISABLED_BTN_CLS}`}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={disabled || lockedScope}
                  data-testid="elastic-import-json-btn"
                  onClick={handlePrepareImportFromText}
                  onKeyDown={handleButtonKeyDown}
                  className={PRIMARY_BTN_CLS}
                >
                  <Upload className="h-3 w-3 shrink-0" />
                  <span>設定を検証して読込</span>
                </button>
                <button
                  type="button"
                  disabled={disabled || lockedScope}
                  data-testid="elastic-import-file-btn"
                  onClick={() => {
                    if (!disabled && !lockedScope) fileInputRef.current?.click();
                  }}
                  onKeyDown={handleButtonKeyDown}
                  className={BTN_CLS}
                >
                  <Upload className="h-3 w-3 shrink-0" />
                  <span>JSON ファイル選択</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  disabled={disabled || lockedScope}
                  data-testid="elastic-import-file-input"
                  aria-label="設定 JSON ファイル"
                  onChange={handleFileChange}
                  className="sr-only"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Modal (for import & explicit quarantine/corruption clear) */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="操作の確認"
          data-testid="elastic-confirm-modal"
          className="border-t border-[var(--accent-focus)] bg-[var(--bg-popover)] p-3"
        >
          <p className="m-0 mb-2 break-words text-[11px] font-medium text-[var(--text-primary)]">
            {confirmAction.summary}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={disabled}
              data-testid="elastic-confirm-cancel-btn"
              onClick={() => setConfirmAction(null)}
              onKeyDown={handleButtonKeyDown}
              className={BTN_CLS}
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="elastic-confirm-ok-btn"
              onClick={handleConfirmExecute}
              onKeyDown={handleButtonKeyDown}
              className={PRIMARY_BTN_CLS}
            >
              確定して実行
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
