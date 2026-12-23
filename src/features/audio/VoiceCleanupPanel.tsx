import {
  ArrowLeftRight,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Download,
  FileDown,
  Mic,
  Power,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { DEFAULT_AUDIO_SAMPLE_RATE_HZ } from "./audioDspTypes";
import {
  buildEqResponseSvgPaths,
  EQ_FREQUENCY_GRID_TICKS,
  formatFrequencyLabel,
  formatSignedDb,
  frequencyToSvgX,
  gainDbToSvgY,
} from "./audioEqMath";
import {
  areVoiceCleanupSpecsEqual,
  countVoiceCleanupSpecDiffFields,
  evaluateVoiceCleanupMagnitudeDb,
  evaluateVoiceCleanupResponseCurve,
  HUM_REMOVAL_OPTIONS,
  MAX_CLARITY_BOOST_DB,
  MAX_DEESSER_FREQ_HZ,
  MAX_DEESSER_REDUCTION_DB,
  MIN_DEESSER_FREQ_HZ,
  RUMBLE_CUT_OPTIONS,
  VOICE_CLEANUP_PRESETS,
  type VoiceCleanupPresetId,
  type VoiceCleanupSpec,
} from "./voiceCleanupEngine";
import {
  EMPTY_VOICE_CLEANUP_AB_STATE,
  EMPTY_VOICE_CLEANUP_HISTORY,
  exportVoiceCleanupPresetPackJson,
  filterCustomVoiceCleanupPresets,
  useVoiceCleanupPresetStore,
  type VoiceCleanupCustomPreset,
  type VoiceCleanupDuplicateMode,
  voiceCleanupPresetActions,
} from "./voiceCleanupPresetStore";
import {
  buildVoiceCleanupCsvReport,
  buildVoiceCleanupMarkdownReport,
  type VoiceCleanupShareFormat,
} from "./voiceCleanupReport";
import {
  DEFAULT_VOICE_CLEANUP_TRACK_STATE,
  makeVoiceCleanupStorageKey,
  useVoiceCleanupTrackState,
  type VoiceCleanupTrackState,
  voiceCleanupActions,
} from "./voiceCleanupStore";

export interface VoiceCleanupPanelProps {
  projectId?: string;
  trackId?: string;
  disabled?: boolean;
  defaultOpen?: boolean;
  sampleRateHz?: number;
  className?: string;
  onVoiceCleanupChange?: (trackId: string, nextState: VoiceCleanupTrackState | null) => void;
}

const SVG_WIDTH = 720;
const SVG_HEIGHT = 132;
const PAD_LEFT = 32;
const PAD_RIGHT = 14;
const PAD_TOP = 10;
const PAD_BOTTOM = 20;
const CURVE_MIN_DB = -24;
const CURVE_MAX_DB = 12;
const CURVE_DB_TICKS = [12, 0, -12, -24] as const;

function resolveActivePresetLabel(spec: VoiceCleanupSpec): string {
  if (spec.presetId === "custom") {
    return "カスタム調整";
  }
  return (
    VOICE_CLEANUP_PRESETS.find((preset) => preset.id === spec.presetId)?.label ?? "カスタム調整"
  );
}

function formatDeEsserFreqKhz(freqHz: number): string {
  return `${(freqHz / 1_000).toFixed(1)} kHz`;
}

interface PanelFeedback {
  readonly tone: "ok" | "error";
  readonly text: string;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const COMPACT_ACTION_BTN_CLASS = `flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`;

const DUPLICATE_MODE_OPTIONS: readonly {
  readonly id: VoiceCleanupDuplicateMode;
  readonly label: string;
}[] = [
  { id: "skip", label: "スキップ" },
  { id: "overwrite", label: "上書き" },
  { id: "rename", label: "別名追加" },
] as const;

export function VoiceCleanupPanel({
  projectId = "default",
  trackId = "master",
  disabled = false,
  defaultOpen = false,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  className = "",
  onVoiceCleanupChange,
}: VoiceCleanupPanelProps) {
  const [isOpen, setIsOpen] = useState<boolean>(defaultOpen);
  const [presetNameInput, setPresetNameInput] = useState<string>("");
  const [presetNoteInput, setPresetNoteInput] = useState<string>("");
  const [presetSearch, setPresetSearch] = useState<string>("");
  const [favoritesOnly, setFavoritesOnly] = useState<boolean>(false);
  const [exchangeOpen, setExchangeOpen] = useState<boolean>(false);
  const [exchangeFormat, setExchangeFormat] = useState<VoiceCleanupShareFormat>("json");
  const [exchangeText, setExchangeText] = useState<string>("");
  const [duplicateMode, setDuplicateMode] = useState<VoiceCleanupDuplicateMode>("skip");
  const [feedback, setFeedback] = useState<PanelFeedback | null>(null);
  const rangeDrafts = useStudioRangeSliderDrafts<string>();

  useEffect(() => {
    if (disabled) {
      rangeDrafts.cancelActive(undefined, true);
    }
  }, [disabled, rangeDrafts]);

  const prevTrackKeyRef = useRef<string | null>(null);

  const trackState = useVoiceCleanupTrackState(projectId, trackId);
  const presetStore = useVoiceCleanupPresetStore();
  const trackStorageKey = makeVoiceCleanupStorageKey(projectId, trackId);
  useEffect(() => {
    if (prevTrackKeyRef.current !== null && prevTrackKeyRef.current !== trackStorageKey) {
      rangeDrafts.cancelActive(undefined, true);
    }
    prevTrackKeyRef.current = trackStorageKey;
  }, [rangeDrafts, trackStorageKey]);
  const abState = presetStore.abByTrack[trackStorageKey] ?? EMPTY_VOICE_CLEANUP_AB_STATE;
  const historyState = presetStore.historyByTrack[trackStorageKey] ?? EMPTY_VOICE_CLEANUP_HISTORY;
  const hasClipboard = presetStore.clipboard !== null;
  const { spec, bypassCompare } = trackState;

  const filteredCustomPresets = useMemo(
    () => filterCustomVoiceCleanupPresets(presetStore.presets, presetSearch, favoritesOnly),
    [favoritesOnly, presetSearch, presetStore.presets],
  );

  const abDiffCount = useMemo(() => {
    if (!abState.slotA) return 0;
    if (abState.activeSlot === "a" && abState.slotB) {
      return countVoiceCleanupSpecDiffFields(abState.slotA, abState.slotB);
    }
    return countVoiceCleanupSpecDiffFields(abState.slotA, spec);
  }, [abState.activeSlot, abState.slotA, abState.slotB, spec]);

  const effectivelyActive = spec.enabled && !bypassCompare && !disabled;

  const activeCurveSamples = useMemo(
    () =>
      evaluateVoiceCleanupResponseCurve(spec, sampleRateHz, {
        bypassCompare: bypassCompare || disabled,
      }),
    [bypassCompare, disabled, sampleRateHz, spec],
  );

  const configuredCurveSamples = useMemo(
    () =>
      spec.enabled && (bypassCompare || disabled)
        ? evaluateVoiceCleanupResponseCurve(spec, sampleRateHz, { bypassCompare: false })
        : null,
    [bypassCompare, disabled, sampleRateHz, spec],
  );

  const activePaths = useMemo(
    () =>
      buildEqResponseSvgPaths(activeCurveSamples, SVG_WIDTH, SVG_HEIGHT, {
        minDb: CURVE_MIN_DB,
        maxDb: CURVE_MAX_DB,
        padLeft: PAD_LEFT,
        padRight: PAD_RIGHT,
        padTop: PAD_TOP,
        padBottom: PAD_BOTTOM,
      }),
    [activeCurveSamples],
  );

  const ghostPaths = useMemo(
    () =>
      configuredCurveSamples
        ? buildEqResponseSvgPaths(configuredCurveSamples, SVG_WIDTH, SVG_HEIGHT, {
            minDb: CURVE_MIN_DB,
            maxDb: CURVE_MAX_DB,
            padLeft: PAD_LEFT,
            padRight: PAD_RIGHT,
            padTop: PAD_TOP,
            padBottom: PAD_BOTTOM,
          })
        : null,
    [configuredCurveSamples],
  );

  const readoutMetrics = useMemo(() => {
    const bypassFlag = bypassCompare || disabled;
    const humHz = spec.humRemovalMode === "60hz_west_jp" ? 60 : 50;
    return {
      humHz,
      humDb: evaluateVoiceCleanupMagnitudeDb(spec, humHz, sampleRateHz, {
        bypassCompare: bypassFlag,
      }),
      rumbleDb: evaluateVoiceCleanupMagnitudeDb(spec, 35, sampleRateHz, {
        bypassCompare: bypassFlag,
      }),
      voice1kDb: evaluateVoiceCleanupMagnitudeDb(spec, 1_000, sampleRateHz, {
        bypassCompare: bypassFlag,
      }),
      deEsserDb: evaluateVoiceCleanupMagnitudeDb(spec, spec.deEsserFreqHz, sampleRateHz, {
        bypassCompare: bypassFlag,
      }),
    };
  }, [bypassCompare, disabled, sampleRateHz, spec]);

  const vocalBandLeftX = frequencyToSvgX(250, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
  const vocalBandRightX = frequencyToSvgX(3_800, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
  const zeroY = gainDbToSvgY(0, SVG_HEIGHT, CURVE_MIN_DB, CURVE_MAX_DB, PAD_TOP, PAD_BOTTOM);

  const humNotchFrequencies: readonly number[] =
    spec.humRemovalMode === "50hz_east_jp"
      ? [50, 100, 150]
      : spec.humRemovalMode === "60hz_west_jp"
        ? [60, 120, 180]
        : [];

  const handleSelectPreset = (presetId: VoiceCleanupPresetId) => {
    if (disabled) return;
    const before = voiceCleanupActions.getTrackState(projectId, trackId);
    if (before.spec.enabled && !before.bypassCompare && before.spec.presetId === presetId) {
      return;
    }
    const next = voiceCleanupActions.applyPreset(projectId, trackId, presetId);
    voiceCleanupPresetActions.recordHistory(projectId, trackId, before, next);
    onVoiceCleanupChange?.(trackId, next);
  };

  const handleUpdate = (patch: Partial<VoiceCleanupSpec>) => {
    if (disabled) return;
    const before = voiceCleanupActions.getTrackState(projectId, trackId);
    if (before.spec.enabled && !before.bypassCompare) {
      const candidate: VoiceCleanupSpec = { ...before.spec, ...patch };
      if (areVoiceCleanupSpecsEqual(before.spec, candidate)) {
        return;
      }
    }
    const next = voiceCleanupActions.updateSpec(projectId, trackId, patch);
    if (
      before.bypassCompare !== next.bypassCompare ||
      !areVoiceCleanupSpecsEqual(before.spec, next.spec)
    ) {
      voiceCleanupPresetActions.recordHistory(projectId, trackId, before, next);
    }
    onVoiceCleanupChange?.(trackId, next);
  };

  const handleSliderCommit = (
    key: "voiceIsolationPct" | "deEsserReductionDb" | "deEsserFreqHz" | "clarityBoostDb",
    nextVal: number,
  ) => {
    if (disabled || !Number.isFinite(nextVal)) return;
    const before = voiceCleanupActions.getTrackState(projectId, trackId);
    if (
      before.spec.enabled &&
      !before.bypassCompare &&
      Math.abs(before.spec[key] - nextVal) <= 1e-6
    ) {
      return;
    }
    const next = voiceCleanupActions.updateSpec(projectId, trackId, { [key]: nextVal });
    if (!areVoiceCleanupSpecsEqual(before.spec, next.spec)) {
      voiceCleanupPresetActions.recordHistory(projectId, trackId, before, next);
    }
    onVoiceCleanupChange?.(trackId, next);
  };

  const handleInputKeyDown = (
    e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    onEnter?: () => void,
  ) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
      return;
    }
    if (e.key === "Enter" && onEnter) {
      e.preventDefault();
      e.stopPropagation();
      onEnter();
    }
  };

  const handleToggleEnabled = () => {
    if (disabled) return;
    const before = voiceCleanupActions.getTrackState(projectId, trackId);
    const next = voiceCleanupActions.setEnabled(projectId, trackId, !spec.enabled);
    voiceCleanupPresetActions.recordHistory(projectId, trackId, before, next);
    onVoiceCleanupChange?.(trackId, next);
  };

  const handleToggleBypassCompare = () => {
    if (disabled) return;
    const next = voiceCleanupActions.toggleBypassCompare(projectId, trackId);
    onVoiceCleanupChange?.(trackId, next);
  };

  const handleReset = () => {
    if (disabled) return;
    const before = voiceCleanupActions.getTrackState(projectId, trackId);
    if (
      !before.spec.enabled &&
      !before.bypassCompare &&
      areVoiceCleanupSpecsEqual(before.spec, DEFAULT_VOICE_CLEANUP_TRACK_STATE.spec)
    ) {
      return;
    }
    voiceCleanupActions.resetTrack(projectId, trackId);
    voiceCleanupPresetActions.recordHistory(
      projectId,
      trackId,
      before,
      DEFAULT_VOICE_CLEANUP_TRACK_STATE,
    );
    onVoiceCleanupChange?.(trackId, null);
    setFeedback({ tone: "ok", text: "このトラックの整音設定を初期値に戻しました。" });
  };

  const handleUndo = () => {
    if (disabled) return;
    const current = voiceCleanupActions.getTrackState(projectId, trackId);
    const target = voiceCleanupPresetActions.undo(projectId, trackId, current);
    if (!target) return;
    const next = voiceCleanupActions.restoreTrackState(projectId, trackId, target);
    onVoiceCleanupChange?.(trackId, next);
    setFeedback({ tone: "ok", text: "直前の整音設定に戻しました。" });
  };

  const handleRedo = () => {
    if (disabled) return;
    const current = voiceCleanupActions.getTrackState(projectId, trackId);
    const target = voiceCleanupPresetActions.redo(projectId, trackId, current);
    if (!target) return;
    const next = voiceCleanupActions.restoreTrackState(projectId, trackId, target);
    onVoiceCleanupChange?.(trackId, next);
    setFeedback({ tone: "ok", text: "取り消した整音設定をやり直しました。" });
  };

  const handleCopySpec = () => {
    if (disabled) return;
    voiceCleanupPresetActions.copySpec(spec);
    setFeedback({ tone: "ok", text: "現在の整音設定をコピーしました。" });
  };

  const handlePasteSpec = () => {
    if (disabled || !presetStore.clipboard) return;
    const before = voiceCleanupActions.getTrackState(projectId, trackId);
    const pastedSpec: VoiceCleanupSpec = {
      ...presetStore.clipboard.spec,
      presetId: "custom",
    };
    const next = voiceCleanupActions.updateSpec(projectId, trackId, pastedSpec, {
      autoEnable: false,
    });
    if (!areVoiceCleanupSpecsEqual(before.spec, next.spec)) {
      voiceCleanupPresetActions.recordHistory(projectId, trackId, before, next);
    }
    onVoiceCleanupChange?.(trackId, next);
    setFeedback({ tone: "ok", text: "コピー済みの整音設定を貼り付けました。" });
  };

  const handleCaptureSlotA = () => {
    if (disabled) return;
    voiceCleanupPresetActions.captureSlotA(projectId, trackId, spec);
    setFeedback({
      tone: "ok",
      text: "現在の整音設定を案Aとして控えました。続けて調整すると案Bとして比較できます。",
    });
  };

  const handleToggleAbSlot = () => {
    if (disabled || !abState.slotA) return;
    const switched = voiceCleanupPresetActions.toggleAbSlot(projectId, trackId, spec);
    if (!switched) {
      setFeedback({ tone: "ok", text: "案Aと現在の設定にまだ差分がありません。" });
      return;
    }
    // Preserve bypassCompare ("原音と比較") untouched across A/B switches.
    const next = voiceCleanupActions.replaceSpecPreservingBypass(
      projectId,
      trackId,
      switched.targetSpec,
    );
    onVoiceCleanupChange?.(trackId, next);
    setFeedback({
      tone: "ok",
      text: switched.targetSlot === "a" ? "案Aを表示中です。" : "案Bを表示中です。",
    });
  };

  const handleClearAbSlots = () => {
    if (disabled) return;
    voiceCleanupPresetActions.clearAbSlots(projectId, trackId);
    setFeedback({ tone: "ok", text: "2案比較の控えを解除しました。" });
  };

  const handleSaveCustomPreset = () => {
    if (disabled) return;
    const result = voiceCleanupPresetActions.saveCustomPreset(
      presetNameInput,
      presetNoteInput,
      spec,
    );
    if (!result.ok || !result.preset) {
      setFeedback({ tone: "error", text: result.error ?? "設定を保存できませんでした。" });
      return;
    }
    setPresetNameInput("");
    setPresetNoteInput("");
    setFeedback({ tone: "ok", text: `自作設定「${result.preset.name}」を保存しました。` });
  };

  const handleApplyCustomPreset = (preset: VoiceCleanupCustomPreset) => {
    if (disabled) return;
    const before = voiceCleanupActions.getTrackState(projectId, trackId);
    const next = voiceCleanupActions.updateSpec(projectId, trackId, {
      ...preset.params,
      enabled: true,
      presetId: "custom",
    });
    voiceCleanupPresetActions.recordHistory(projectId, trackId, before, next);
    onVoiceCleanupChange?.(trackId, next);
    setFeedback({ tone: "ok", text: `自作設定「${preset.name}」を適用しました。` });
  };

  const handleToggleFavorite = (preset: VoiceCleanupCustomPreset) => {
    if (disabled) return;
    const isFav = voiceCleanupPresetActions.toggleFavorite(preset.id);
    setFeedback({
      tone: "ok",
      text: isFav
        ? `「${preset.name}」をお気に入りに固定しました。`
        : `「${preset.name}」のお気に入りを解除しました。`,
    });
  };

  const handleDeleteCustomPreset = (preset: VoiceCleanupCustomPreset) => {
    if (disabled) return;
    if (voiceCleanupPresetActions.deleteCustomPreset(preset.id)) {
      setFeedback({ tone: "ok", text: `自作設定「${preset.name}」を削除しました。` });
    }
  };

  const handleExportPack = (overrideFormat?: VoiceCleanupShareFormat) => {
    if (disabled) return;
    const fmt = overrideFormat ?? exchangeFormat;
    if (fmt === "markdown") {
      const md = buildVoiceCleanupMarkdownReport({
        presetLabel: resolveActivePresetLabel(spec),
        spec,
        bypassCompare,
        readouts: readoutMetrics,
        customPresets: presetStore.presets,
      });
      setExchangeText(md);
      setFeedback({ tone: "ok", text: "整音検品報告書（Markdown）を生成しました。" });
      return;
    }
    if (fmt === "csv") {
      const csv = buildVoiceCleanupCsvReport({
        presetLabel: resolveActivePresetLabel(spec),
        spec,
        bypassCompare,
        readouts: readoutMetrics,
        customPresets: presetStore.presets,
      });
      setExchangeText(csv);
      setFeedback({ tone: "ok", text: "整音検品報告書（CSV・BOM付）を生成しました。" });
      return;
    }
    const exported = exportVoiceCleanupPresetPackJson(presetStore.presets);
    if (!exported.ok || !exported.json) {
      setFeedback({ tone: "error", text: exported.error ?? "共有データを書き出せませんでした。" });
      return;
    }
    setExchangeText(exported.json);
    setFeedback({
      tone: "ok",
      text: `自作設定 ${exported.count ?? 0}件を共有用データに書き出しました。`,
    });
  };

  const handleCopyExchangeText = () => {
    if (disabled) return;
    if (!exchangeText.trim()) {
      setFeedback({ tone: "error", text: "先に書き出しを実行してください。" });
      return;
    }
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(exchangeText).then(
        () => setFeedback({ tone: "ok", text: "内容をクリップボードへコピーしました。" }),
        () => setFeedback({ tone: "error", text: "下のテキスト欄から手動でコピーしてください。" }),
      );
      return;
    }
    setFeedback({ tone: "error", text: "下のテキスト欄から手動でコピーしてください。" });
  };

  const handleDownloadExchangeFile = () => {
    if (disabled) return;
    if (!exchangeText.trim()) {
      setFeedback({ tone: "error", text: "先に書き出しを実行してください。" });
      return;
    }
    if (typeof document === "undefined" || typeof URL === "undefined") return;
    const ext = exchangeFormat === "markdown" ? "md" : exchangeFormat === "csv" ? "csv" : "json";
    const mime =
      exchangeFormat === "markdown"
        ? "text/markdown;charset=utf-8"
        : exchangeFormat === "csv"
          ? "text/csv;charset=utf-8"
          : "application/json;charset=utf-8";
    const blob = new Blob([exchangeText], { type: mime });
    const objectUrl = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = `voice_cleanup_report.${ext}`;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setFeedback({ tone: "ok", text: `voice_cleanup_report.${ext} をダウンロードしました。` });
    } finally {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
    }
  };

  const handleImportPack = () => {
    if (disabled) return;
    const result = voiceCleanupPresetActions.importPresetPackJson(exchangeText, duplicateMode);
    setFeedback({
      tone: result.ok ? "ok" : "error",
      text: result.message,
    });
  };

  const isolationDisplay = rangeDrafts.getValue("voiceIsolationPct", spec.voiceIsolationPct);
  const deEsserDisplay = rangeDrafts.getValue("deEsserReductionDb", spec.deEsserReductionDb);
  const deEsserFreqDisplay = rangeDrafts.getValue("deEsserFreqHz", spec.deEsserFreqHz);
  const clarityDisplay = rangeDrafts.getValue("clarityBoostDb", spec.clarityBoostDb);

  const statusBadgeText = bypassCompare
    ? "原音比較中"
    : spec.enabled
      ? resolveActivePresetLabel(spec)
      : "切（待機中）";

  const statusBadgeClass = bypassCompare
    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
    : spec.enabled
      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
      : "border-[var(--border-subtle)] bg-[var(--bg-subbar)] text-[var(--text-secondary)]";

  return (
    <details
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
      data-testid="voice-cleanup-panel"
      data-panel-open={isOpen ? "true" : "false"}
      data-cleanup-enabled={effectivelyActive ? "true" : "false"}
      data-bypass-compare={bypassCompare ? "true" : "false"}
      data-preset-id={spec.presetId}
      className={`shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      <summary
        data-testid="voice-cleanup-summary"
        className="flex cursor-pointer list-none items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-1.5 select-none hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Mic className="h-3 w-3 shrink-0 text-[var(--tone-emerald-fg)]" />
          <span className="whitespace-nowrap text-[10px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
            音声クリア化・ノイズ除去
          </span>
          <span className="hidden truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] text-[10px] text-[var(--text-secondary)] sm:inline">
            話し声強調 · 歯擦音低減 · 50/60Hzハム除去 · 風切り音
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            data-testid="voice-cleanup-status-badge"
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] text-[10px] font-semibold ${statusBadgeClass}`}
          >
            {statusBadgeText}
          </span>
        </div>
      </summary>

      <div
        data-testid="voice-cleanup-body"
        className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2.5"
      >
        {/* Top Bar: 5 Curated Japanese Presets + Power / A-B Compare / Reset */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
          <fieldset
            className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            aria-label="音声クリア化プリセット"
          >
            <span className="mr-0.5 flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--tone-emerald-fg)]" />
              プリセット
            </span>
            {VOICE_CLEANUP_PRESETS.map((preset) => {
              const isSelected = spec.enabled && spec.presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`voice-cleanup-preset-${preset.id}`}
                  aria-pressed={isSelected}
                  disabled={disabled}
                  title={preset.description}
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`shrink-0 whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                    isSelected
                      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
                >
                  {preset.label}
                </button>
              );
            })}
          </fieldset>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="voice-cleanup-enable-toggle"
              aria-pressed={spec.enabled}
              disabled={disabled}
              onClick={handleToggleEnabled}
              className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
                spec.enabled
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
            >
              <Power className="h-2.5 w-2.5 shrink-0" />
              <span>{spec.enabled ? "有効" : "切"}</span>
            </button>

            <button
              type="button"
              data-testid="voice-cleanup-ab-toggle"
              aria-pressed={bypassCompare}
              disabled={disabled}
              onClick={handleToggleBypassCompare}
              className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
                bypassCompare
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
            >
              原音と比較
            </button>

            <button
              type="button"
              data-testid="voice-cleanup-reset-btn"
              disabled={disabled}
              onClick={handleReset}
              className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <RotateCcw className="h-2.5 w-2.5 shrink-0" />
              <span>初期値に戻す</span>
            </button>
          </div>
        </div>

        {/* History, Cross-Track Copy/Paste, 2-Slot A/B Comparison & Share Pack Toolbar */}
        <div
          data-testid="voice-cleanup-ops-toolbar"
          className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] pb-2"
        >
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="voice-cleanup-undo-btn"
              disabled={disabled || historyState.past.length === 0}
              title="直前の整音設定に戻す"
              onClick={handleUndo}
              className={COMPACT_ACTION_BTN_CLASS}
            >
              <Undo2 className="h-2.5 w-2.5 shrink-0" />
              <span>元に戻す</span>
            </button>
            <button
              type="button"
              data-testid="voice-cleanup-redo-btn"
              disabled={disabled || historyState.future.length === 0}
              title="取り消した整音設定をやり直す"
              onClick={handleRedo}
              className={COMPACT_ACTION_BTN_CLASS}
            >
              <Redo2 className="h-2.5 w-2.5 shrink-0" />
              <span>やり直す</span>
            </button>

            <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--border-default)]" aria-hidden="true" />

            <button
              type="button"
              data-testid="voice-cleanup-copy-btn"
              disabled={disabled}
              title="現在の整音設定を別トラック用にコピー"
              onClick={handleCopySpec}
              className={COMPACT_ACTION_BTN_CLASS}
            >
              <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              data-testid="voice-cleanup-paste-btn"
              disabled={disabled || !hasClipboard}
              title={hasClipboard ? "コピーした整音設定を適用" : "先に別の設定をコピーしてください"}
              onClick={handlePasteSpec}
              className={COMPACT_ACTION_BTN_CLASS}
            >
              <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
              <span>貼り付け</span>
            </button>

            <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--border-default)]" aria-hidden="true" />

            <button
              type="button"
              data-testid="voice-cleanup-ab-capture-a-btn"
              disabled={disabled}
              title="現在の調整状態を比較用の案Aとして控える"
              onClick={handleCaptureSlotA}
              className={COMPACT_ACTION_BTN_CLASS}
            >
              <BookmarkPlus className="h-2.5 w-2.5 shrink-0" />
              <span>案Aに控える</span>
            </button>
            <button
              type="button"
              data-testid="voice-cleanup-ab-switch-btn"
              disabled={disabled || !abState.slotA}
              aria-pressed={abState.activeSlot === "b"}
              title={
                abState.slotA ? "案Aと案Bをワンクリックで切り替え比較" : "先に案Aに控えてください"
              }
              onClick={handleToggleAbSlot}
              className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-semibold transition-colors ${
                abState.slotA
                  ? abState.activeSlot === "b"
                    ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                    : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
              <span>
                {abState.slotA
                  ? abState.activeSlot === "a"
                    ? "案A表示中 / 切替"
                    : "案B表示中 / 切替"
                  : "案A / 案B"}
              </span>
            </button>
            {abState.slotA && (
              <>
                <span
                  data-testid="voice-cleanup-ab-diff-badge"
                  className="whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-[2px] text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                >
                  差分 {abDiffCount}項目
                </span>
                <button
                  type="button"
                  data-testid="voice-cleanup-ab-clear-btn"
                  disabled={disabled}
                  onClick={handleClearAbSlots}
                  className={COMPACT_ACTION_BTN_CLASS}
                >
                  <span>控え解除</span>
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            data-testid="voice-cleanup-share-toggle-btn"
            aria-expanded={exchangeOpen}
            disabled={disabled}
            onClick={() => setExchangeOpen((prev) => !prev)}
            className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
              exchangeOpen
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span>共有パック</span>
          </button>
        </div>

        {feedback && (
          <output
            data-testid="voice-cleanup-feedback"
            className={`block rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
              feedback.tone === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
            }`}
          >
            {feedback.text}
          </output>
        )}

        {exchangeOpen && (
          <div
            data-testid="voice-cleanup-exchange-drawer"
            className="space-y-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                  設定パック共有・整音検品報告書
                </span>
                <div className="flex items-center gap-0.5">
                  {(["json", "markdown", "csv"] as const).map((fmt) => {
                    const active = exchangeFormat === fmt;
                    return (
                      <button
                        key={fmt}
                        type="button"
                        data-testid={`voice-cleanup-share-format-${fmt}`}
                        aria-pressed={active}
                        disabled={disabled}
                        onClick={() => {
                          setExchangeFormat(fmt);
                          handleExportPack(fmt);
                        }}
                        className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-[2px] text-[10px] font-medium transition-colors ${
                          active
                            ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        } ${DISABLED_BTN_CLASS}`}
                      >
                        {fmt === "json" ? "JSON" : fmt === "markdown" ? "Markdown" : "CSV"}
                      </button>
                    );
                  })}
                </div>
                <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                  重複時の扱い:
                </span>
                <fieldset
                  className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
                  aria-label="取り込み重複時の扱い"
                >
                  {DUPLICATE_MODE_OPTIONS.map((mode) => {
                    const selected = duplicateMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        data-testid={`voice-cleanup-dup-mode-${mode.id}`}
                        aria-pressed={selected}
                        disabled={disabled}
                        onClick={() => setDuplicateMode(mode.id)}
                        className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-[2px] text-[10px] font-medium transition-colors ${
                          selected
                            ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        } ${DISABLED_BTN_CLASS}`}
                      >
                        {mode.label}
                      </button>
                    );
                  })}
                </fieldset>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="voice-cleanup-export-pack-btn"
                  disabled={disabled}
                  onClick={() => handleExportPack()}
                  className={COMPACT_ACTION_BTN_CLASS}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>パック書き出し</span>
                </button>
                <button
                  type="button"
                  data-testid="voice-cleanup-copy-report-btn"
                  disabled={disabled}
                  onClick={handleCopyExchangeText}
                  className={COMPACT_ACTION_BTN_CLASS}
                >
                  <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="voice-cleanup-download-report-btn"
                  disabled={disabled}
                  onClick={handleDownloadExchangeFile}
                  className={COMPACT_ACTION_BTN_CLASS}
                >
                  <FileDown className="h-2.5 w-2.5 shrink-0" />
                  <span>ファイル保存</span>
                </button>
                <button
                  type="button"
                  data-testid="voice-cleanup-import-pack-btn"
                  disabled={disabled}
                  onClick={handleImportPack}
                  className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] transition-colors enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
                >
                  <Upload className="h-2.5 w-2.5 shrink-0" />
                  <span>パック取り込み</span>
                </button>
              </div>
            </div>
            <textarea
              data-testid="voice-cleanup-exchange-textarea"
              value={exchangeText}
              disabled={disabled}
              rows={4}
              onChange={(e) => setExchangeText(e.currentTarget.value)}
              onKeyDown={(e) => handleInputKeyDown(e)}
              placeholder="ここに共有用データを貼り付けて取り込むか、「パック書き出し」または形式タブで生成してください"
              aria-label="整音設定パックの共有データ"
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </div>
        )}

        {/* Live Interactive SVG Frequency-Response Curve (20Hz–20kHz) */}
        <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[10px]">
            <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
              <span className="whitespace-nowrap font-semibold text-[var(--text-primary)]">
                周波数応答プレビュー（20Hz〜20kHz）
              </span>
              <span className="whitespace-nowrap text-[var(--tone-emerald-fg)]">
                ■ 声帯域 250Hz〜3.8kHz
              </span>
              {bypassCompare && (
                <span className="whitespace-nowrap font-semibold text-[var(--tone-amber-fg)]">
                  原音比較中（処理バイパス）
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 font-timecode text-[10px]">
              <span
                data-testid="voice-cleanup-readout-rumble"
                className="whitespace-nowrap text-[var(--text-secondary)]"
              >
                低域35Hz: {formatSignedDb(Math.max(-60, readoutMetrics.rumbleDb))}
              </span>
              <span
                data-testid="voice-cleanup-readout-hum"
                className="whitespace-nowrap text-[var(--text-secondary)]"
              >
                ハム{readoutMetrics.humHz}Hz:{" "}
                {readoutMetrics.humDb <= -40 ? "-40.0+ dB" : formatSignedDb(readoutMetrics.humDb)}
              </span>
              <span
                data-testid="voice-cleanup-readout-voice"
                className="whitespace-nowrap text-[var(--tone-emerald-fg)]"
              >
                声1kHz: {formatSignedDb(readoutMetrics.voice1kDb)}
              </span>
              <span
                data-testid="voice-cleanup-readout-deess"
                className="whitespace-nowrap text-[var(--tone-amber-fg)]"
              >
                歯擦音{formatDeEsserFreqKhz(spec.deEsserFreqHz)}:{" "}
                {formatSignedDb(readoutMetrics.deEsserDb)}
              </span>
            </div>
          </div>

          <svg
            data-testid="voice-cleanup-response-svg"
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            style={{ aspectRatio: `${SVG_WIDTH} / ${SVG_HEIGHT}` }}
            className="block h-auto max-h-[150px] w-full rounded-[2px] select-none"
            role="img"
            aria-label="音声クリア化・ノイズ除去の周波数応答グラフ"
          >
            <defs>
              <linearGradient id="voiceCleanupCurveFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--tone-emerald-fg)" stopOpacity="0.28" />
                <stop offset="100%" stopColor="var(--tone-emerald-fg)" stopOpacity="0.04" />
              </linearGradient>
            </defs>

            {/* Theme-adaptive instrument background (matches both Dark and Light themes) */}
            <rect x={0} y={0} width={SVG_WIDTH} height={SVG_HEIGHT} fill="var(--bg-panel)" />

            {/* Vocal formant band highlight (250Hz – 3.8kHz) */}
            <rect
              x={vocalBandLeftX}
              y={PAD_TOP}
              width={Math.max(1, vocalBandRightX - vocalBandLeftX)}
              height={SVG_HEIGHT - PAD_TOP - PAD_BOTTOM}
              fill="var(--tone-emerald-bg)"
              fillOpacity="0.55"
            />

            {/* Vertical frequency grid ticks */}
            {EQ_FREQUENCY_GRID_TICKS.map((tick) => {
              const x = frequencyToSvgX(tick.hz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
              return (
                <g key={tick.hz}>
                  <line
                    x1={x}
                    y1={PAD_TOP}
                    x2={x}
                    y2={SVG_HEIGHT - PAD_BOTTOM}
                    stroke="var(--border-subtle)"
                    strokeWidth="1"
                  />
                  <text
                    x={x}
                    y={SVG_HEIGHT - 5}
                    textAnchor="middle"
                    fontSize="10"
                    fill="var(--text-secondary)"
                  >
                    {tick.label}
                  </text>
                </g>
              );
            })}

            {/* Horizontal dB grid ticks */}
            {CURVE_DB_TICKS.map((db) => {
              const y = gainDbToSvgY(
                db,
                SVG_HEIGHT,
                CURVE_MIN_DB,
                CURVE_MAX_DB,
                PAD_TOP,
                PAD_BOTTOM,
              );
              return (
                <g key={db}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={y}
                    stroke={db === 0 ? "var(--border-default)" : "var(--border-subtle)"}
                    strokeDasharray={db === 0 ? undefined : "2 3"}
                    strokeWidth="1"
                  />
                  <text
                    x={PAD_LEFT - 4}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize="10"
                    fill="var(--text-secondary)"
                  >
                    {db > 0 ? `+${db}` : db}
                  </text>
                </g>
              );
            })}

            {/* Active Rumble HPF guide marker */}
            {effectivelyActive && spec.rumbleCutHz > 0 && (
              <line
                x1={frequencyToSvgX(spec.rumbleCutHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT)}
                y1={PAD_TOP}
                x2={frequencyToSvgX(spec.rumbleCutHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT)}
                y2={SVG_HEIGHT - PAD_BOTTOM}
                stroke="var(--tone-cyan-fg)"
                strokeOpacity="0.65"
                strokeDasharray="3 2"
                strokeWidth="1"
              />
            )}

            {/* Active 50/60Hz Hum Notch markers */}
            {effectivelyActive &&
              humNotchFrequencies.map((hz) => {
                const x = frequencyToSvgX(hz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
                return (
                  <line
                    key={hz}
                    x1={x}
                    y1={PAD_TOP}
                    x2={x}
                    y2={SVG_HEIGHT - PAD_BOTTOM}
                    stroke="var(--tone-purple-fg)"
                    strokeOpacity="0.65"
                    strokeDasharray="2 2"
                    strokeWidth="1"
                  />
                );
              })}

            {/* Active De-Esser target band marker */}
            {effectivelyActive && spec.deEsserReductionDb > 0.05 && (
              <line
                x1={frequencyToSvgX(spec.deEsserFreqHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT)}
                y1={PAD_TOP}
                x2={frequencyToSvgX(spec.deEsserFreqHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT)}
                y2={SVG_HEIGHT - PAD_BOTTOM}
                stroke="var(--tone-amber-fg)"
                strokeOpacity="0.75"
                strokeDasharray="3 2"
                strokeWidth="1"
              />
            )}

            {/* Ghost dashed curve while A/B comparing against original */}
            {ghostPaths && (
              <path
                data-testid="voice-cleanup-ghost-curve"
                d={ghostPaths.strokePath}
                fill="none"
                stroke="var(--tone-emerald-fg)"
                strokeOpacity="0.45"
                strokeDasharray="4 3"
                strokeWidth="1.25"
              />
            )}

            {/* Active combined frequency-response fill & stroke */}
            {effectivelyActive && (
              <path
                data-testid="voice-cleanup-response-fill"
                d={activePaths.fillPath}
                fill="url(#voiceCleanupCurveFill)"
              />
            )}
            <path
              data-testid="voice-cleanup-response-curve"
              d={activePaths.strokePath}
              fill="none"
              stroke={effectivelyActive ? "var(--tone-emerald-fg)" : "var(--text-secondary)"}
              strokeOpacity={effectivelyActive ? 1 : 0.85}
              strokeDasharray={effectivelyActive ? undefined : "4 3"}
              strokeWidth="1.8"
            />

            {/* Zero reference dot on active De-Esser dip */}
            {effectivelyActive && spec.deEsserReductionDb > 0.05 && (
              <circle
                cx={frequencyToSvgX(spec.deEsserFreqHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT)}
                cy={gainDbToSvgY(
                  readoutMetrics.deEsserDb,
                  SVG_HEIGHT,
                  CURVE_MIN_DB,
                  CURVE_MAX_DB,
                  PAD_TOP,
                  PAD_BOTTOM,
                )}
                r="3"
                fill="var(--tone-amber-fg)"
                stroke="var(--bg-panel)"
                strokeWidth="1"
              />
            )}

            {/* Zero axis label marker */}
            <line
              x1={PAD_LEFT}
              y1={zeroY}
              x2={PAD_LEFT + 4}
              y2={zeroY}
              stroke="var(--border-default)"
              strokeWidth="1"
            />
          </svg>
        </div>

        {/* Clean Japanese Control Grid */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {/* 1. 話し声強調 (Voice Isolation) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <label className="block space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                  話し声強調
                </span>
                <span
                  data-testid="voice-cleanup-isolation-value"
                  className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
                >
                  {isolationDisplay}%
                </span>
              </div>
              <input
                type="range"
                data-testid="voice-cleanup-isolation-slider"
                aria-label="話し声強調"
                min={0}
                max={100}
                step={1}
                value={isolationDisplay}
                disabled={disabled}
                {...rangeDrafts.bindRange(
                  "voiceIsolationPct",
                  spec.voiceIsolationPct,
                  "voiceIsolationPct",
                  (nextVal) => handleSliderCommit("voiceIsolationPct", nextVal),
                )}
                className="h-1.5 w-full cursor-pointer accent-[var(--tone-emerald-fg)] disabled:cursor-not-allowed disabled:opacity-100"
              />
              <p className="text-[10px] text-[var(--text-secondary)]">
                250Hz〜3.8kHz の声帯域を保ち、空調・低音・高域ヒスを抑えます
              </p>
            </label>
          </div>

          {/* 2. 風切り音カット (Wind / Rumble HPF) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px]">
              <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                風切り音カット
              </span>
              <span
                data-testid="voice-cleanup-rumble-value"
                className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-cyan-fg)]"
              >
                {spec.rumbleCutHz === 0 ? "切" : `${spec.rumbleCutHz} Hz`}
              </span>
            </div>
            <fieldset
              className="m-0 flex flex-wrap gap-1 border-0 p-0"
              aria-label="風切り音カット周波数"
            >
              {RUMBLE_CUT_OPTIONS.map((hz) => {
                const selected = spec.rumbleCutHz === hz;
                return (
                  <button
                    key={hz}
                    type="button"
                    data-testid={`voice-cleanup-rumble-${hz}`}
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => handleUpdate({ rumbleCutHz: hz })}
                    className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 font-timecode text-[10px] font-medium transition-colors ${
                      selected
                        ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
                  >
                    {hz === 0 ? "切" : `${hz}Hz`}
                  </button>
                );
              })}
            </fieldset>
          </div>

          {/* 3. 電源ハム除去 (50Hz / 60Hz AC Hum Notch) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px]">
              <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                電源ハム除去
              </span>
              <span
                data-testid="voice-cleanup-hum-value"
                className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-purple-fg)]"
              >
                {HUM_REMOVAL_OPTIONS.find((opt) => opt.id === spec.humRemovalMode)?.label ?? "切"}
              </span>
            </div>
            <fieldset
              className="m-0 flex flex-wrap gap-1 border-0 p-0"
              aria-label="電源ハム除去モード"
            >
              {HUM_REMOVAL_OPTIONS.map((opt) => {
                const selected = spec.humRemovalMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`voice-cleanup-hum-${opt.id}`}
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => handleUpdate({ humRemovalMode: opt.id })}
                    className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                      selected
                        ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </fieldset>
          </div>

          {/* 4. 歯擦音低減 (De-Esser Reduction) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <label className="block space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                  歯擦音低減
                </span>
                <span
                  data-testid="voice-cleanup-deesser-value"
                  className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                >
                  -{deEsserDisplay.toFixed(1)} dB
                </span>
              </div>
              <input
                type="range"
                data-testid="voice-cleanup-deesser-slider"
                aria-label="歯擦音低減"
                min={0}
                max={MAX_DEESSER_REDUCTION_DB}
                step={0.5}
                value={deEsserDisplay}
                disabled={disabled}
                {...rangeDrafts.bindRange(
                  "deEsserReductionDb",
                  spec.deEsserReductionDb,
                  "deEsserReductionDb",
                  (nextVal) => handleSliderCommit("deEsserReductionDb", nextVal),
                )}
                className="h-1.5 w-full cursor-pointer accent-[var(--tone-amber-fg)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>
          </div>

          {/* 5. 対象帯域 (De-Esser Target Frequency) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <label className="block space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                  対象帯域
                </span>
                <span
                  data-testid="voice-cleanup-deesser-freq-value"
                  className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                >
                  {formatFrequencyLabel(deEsserFreqDisplay)}
                </span>
              </div>
              <input
                type="range"
                data-testid="voice-cleanup-deesser-freq-slider"
                aria-label="対象帯域"
                min={MIN_DEESSER_FREQ_HZ}
                max={MAX_DEESSER_FREQ_HZ}
                step={100}
                value={deEsserFreqDisplay}
                disabled={disabled}
                {...rangeDrafts.bindRange(
                  "deEsserFreqHz",
                  spec.deEsserFreqHz,
                  "deEsserFreqHz",
                  (nextVal) => handleSliderCommit("deEsserFreqHz", nextVal),
                )}
                className="h-1.5 w-full cursor-pointer accent-[var(--tone-amber-fg)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>
          </div>

          {/* 6. 明瞭度 (Vocal Clarity Boost) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <label className="block space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                  明瞭度
                </span>
                <span
                  data-testid="voice-cleanup-clarity-value"
                  className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-purple-fg)]"
                >
                  +{clarityDisplay.toFixed(1)} dB
                </span>
              </div>
              <input
                type="range"
                data-testid="voice-cleanup-clarity-slider"
                aria-label="明瞭度"
                min={0}
                max={MAX_CLARITY_BOOST_DB}
                step={0.5}
                value={clarityDisplay}
                disabled={disabled}
                {...rangeDrafts.bindRange(
                  "clarityBoostDb",
                  spec.clarityBoostDb,
                  "clarityBoostDb",
                  (nextVal) => handleSliderCommit("clarityBoostDb", nextVal),
                )}
                className="h-1.5 w-full cursor-pointer accent-[var(--tone-purple-fg)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>
          </div>
        </div>

        {/* Custom Presets (Speaker / Recording Environment) */}
        <div
          data-testid="voice-cleanup-custom-presets-section"
          className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                自作整音設定（話者・収録環境別）
              </span>
              <span
                data-testid="voice-cleanup-custom-count"
                className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
              >
                {presetStore.presets.length} 件
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <label className="relative flex items-center">
                <Search
                  className="pointer-events-none absolute left-1.5 h-2.5 w-2.5 text-[var(--text-secondary)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  data-testid="voice-cleanup-preset-search"
                  value={presetSearch}
                  disabled={disabled}
                  onChange={(e) => setPresetSearch(e.currentTarget.value)}
                  onKeyDown={(e) => handleInputKeyDown(e)}
                  placeholder="設定名・メモ検索"
                  aria-label="自作設定を検索"
                  className="h-[22px] w-36 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-5 pr-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
              </label>

              <button
                type="button"
                data-testid="voice-cleanup-favorites-filter-btn"
                aria-pressed={favoritesOnly}
                disabled={disabled}
                onClick={() => setFavoritesOnly((prev) => !prev)}
                className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                  favoritesOnly
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                <Star className="h-2.5 w-2.5 shrink-0" />
                <span>お気に入りのみ</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="text"
              data-testid="voice-cleanup-save-name-input"
              value={presetNameInput}
              disabled={disabled}
              onChange={(e) => setPresetNameInput(e.currentTarget.value)}
              onKeyDown={(e) => handleInputKeyDown(e, handleSaveCustomPreset)}
              placeholder="設定名（例: ナレーターA・自宅）"
              aria-label="保存する整音設定名"
              className="h-[24px] min-w-[160px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <input
              type="text"
              data-testid="voice-cleanup-save-note-input"
              value={presetNoteInput}
              disabled={disabled}
              onChange={(e) => setPresetNoteInput(e.currentTarget.value)}
              onKeyDown={(e) => handleInputKeyDown(e, handleSaveCustomPreset)}
              placeholder="収録メモ（例: 近接マイク・歯擦音強め）"
              aria-label="保存する収録環境メモ"
              className="h-[24px] min-w-[180px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <button
              type="button"
              data-testid="voice-cleanup-save-preset-btn"
              disabled={disabled}
              onClick={handleSaveCustomPreset}
              className={`flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] transition-colors enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
            >
              <span>現在の設定を保存</span>
            </button>
          </div>

          {filteredCustomPresets.length === 0 ? (
            <p
              data-testid="voice-cleanup-custom-empty"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]"
            >
              {presetStore.presets.length === 0
                ? "まだ自作設定がありません。現在の調整に名前とメモを付けて保存すると、別トラックや次回作業でワンクリック適用できます。"
                : "検索条件に一致する自作設定はありません。"}
            </p>
          ) : (
            <div
              data-testid="voice-cleanup-custom-list"
              className="grid grid-cols-1 gap-1.5 md:grid-cols-2"
            >
              {filteredCustomPresets.map((preset) => (
                <div
                  key={preset.id}
                  data-testid="voice-cleanup-custom-card"
                  className="flex items-start justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex min-w-0 items-center gap-1">
                      {preset.favorite && (
                        <Star
                          className="h-2.5 w-2.5 shrink-0 fill-current text-[var(--tone-amber-fg)]"
                          aria-label="お気に入り"
                        />
                      )}
                      <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                        {preset.name}
                      </span>
                    </div>
                    {preset.note && (
                      <p className="truncate text-[10px] text-[var(--text-secondary)]">
                        {preset.note}
                      </p>
                    )}
                    <p className="truncate font-timecode text-[10px] text-[var(--text-secondary)]">
                      強調 {preset.params.voiceIsolationPct}% · 低域{" "}
                      {preset.params.rumbleCutHz === 0 ? "切" : `${preset.params.rumbleCutHz}Hz`}
                      {preset.params.humRemovalMode !== "off"
                        ? ` · ハム ${preset.params.humRemovalMode === "50hz_east_jp" ? "50Hz" : "60Hz"}`
                        : ""}{" "}
                      · 歯擦音 -{preset.params.deEsserReductionDb.toFixed(1)}dB (
                      {formatDeEsserFreqKhz(preset.params.deEsserFreqHz)}) · 明瞭 +
                      {preset.params.clarityBoostDb.toFixed(1)}dB
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid="voice-cleanup-custom-apply-btn"
                      disabled={disabled}
                      onClick={() => handleApplyCustomPreset(preset)}
                      className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      data-testid="voice-cleanup-custom-fav-btn"
                      aria-pressed={preset.favorite}
                      aria-label={`${preset.name}をお気に入り切り替え`}
                      disabled={disabled}
                      onClick={() => handleToggleFavorite(preset)}
                      className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                        preset.favorite
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      } ${DISABLED_BTN_CLASS}`}
                    >
                      <Star className={`h-2.5 w-2.5 ${preset.favorite ? "fill-current" : ""}`} />
                    </button>
                    <button
                      type="button"
                      data-testid="voice-cleanup-custom-delete-btn"
                      aria-label={`${preset.name}を削除`}
                      disabled={disabled}
                      onClick={() => handleDeleteCustomPreset(preset)}
                      className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </details>
  );
}
