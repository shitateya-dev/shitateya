import {
  Activity,
  AlertCircle,
  AudioWaveform,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Download,
  FolderOpen,
  Gauge,
  Loader2,
  Play,
  Power,
  Redo2,
  RotateCcw,
  Save,
  Sliders,
  SlidersVertical,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Volume2,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  normalizeNumericDraftText,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import { hasActiveModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { AudioSpectrumAnalysisDto_Serialize } from "../../generated/bindings";
import { getRecoveryState } from "../recovery/recoveryStore";
import { AdrCompingPanel } from "./AdrCompingPanel";
import { AudioAutomationEnvelopePanel } from "./AudioAutomationEnvelopePanel";
import { AudioSpatialPitchPanel } from "./AudioSpatialPitchPanel";
import { AudioSpectrumPhasePanel } from "./AudioSpectrumPhasePanel";
import { AudioStemsExportPanel } from "./AudioStemsExportPanel";
import {
  type Audio3dIpcBridge,
  formatAudio3dIpcError,
  getDefaultAudio3dIpcBridge,
  runFairlightDspExportWorkflow,
  runFairlightSpectrumMeasureWorkflow,
  spectrumAnalysisToFairlightBars,
} from "./audio3dIpcBridge";
import {
  type AudioAutomationPoint,
  type AudioSpeechRange,
  type AutoDuckingCurveOptions,
  automationLaneToPoints,
  DEFAULT_AUDIO_AUTOMATION_DURATION_MS,
  pointsToAutomationLane,
  resolveAutomationDurationMs,
} from "./audioAutomationEngine";
import {
  applyInteractiveEqBandEdit,
  clampFinite,
  createDefaultEqBands,
  createDefaultFairlightChain,
  DENOISE_BAND_MODE_OPTIONS,
  EQ_FILTER_TYPE_OPTIONS,
  type EqBandConfig,
  type EqFilterType,
  type FairlightAudioChain,
  MAX_EQ_FREQ_HZ,
  MAX_EQ_GAIN_DB,
  MAX_EQ_Q,
  MIN_EQ_FREQ_HZ,
  MIN_EQ_GAIN_DB,
  MIN_EQ_Q,
  REVERB_ROOM_PRESETS,
  type ReverbRoomPresetId,
  resetFairlightChain,
  resolveBackendReverbPreset,
  roomPresetToBackendReverbPreset,
  updateEqBandInChain,
} from "./audioDspTypes";
import {
  buildCompressorTransferCurve,
  buildCompressorTransferSvgPath,
  buildEqResponseSvgPaths,
  EQ_DB_GRID_TICKS,
  EQ_FREQUENCY_GRID_TICKS,
  estimateFairlightTelemetry,
  evaluateCombinedEqResponse,
  evaluateCompressorTransferDb,
  formatFrequencyLabel,
  formatSignedDb,
  frequencyToSvgX,
  gainDbToSvgY,
  gainReductionToMeterRatio,
  generateLogFrequencyGrid,
  svgXToFrequency,
  svgYToGainDb,
} from "./audioEqMath";
import {
  compute31BandSpectrumFromFft,
  computeStereoPhaseCorrelation,
  type Spectrum31BandPoint,
  type StereoPhaseCorrelationResult,
} from "./audioSpectrumPhaseEngine";
import { FairlightMixerConsole } from "./FairlightMixerConsole";
import {
  createDefaultFairlightCrossfade,
  type FairlightCrossfadeState,
  normalizeCrossfadeForDuration,
} from "./fairlightBackendBridge";
import {
  createDefaultFairlightMixerState,
  evaluateFairlightMixer,
  type FairlightMixerState,
  type MixerChannelStripState,
} from "./fairlightMixerModel";
import {
  fairlightStudioActions,
  useCustomDspPresets,
  useFairlightDspClipboardStatus,
  useFairlightHistoryStatus,
  useFairlightPeakClearRevision,
} from "./fairlightStudioStore";
import {
  type AudioContextLike,
  FAIRLIGHT_PREVIEW_SOURCES,
  type FairlightLiveMeterReading,
  type FairlightPreviewSourceId,
  type FairlightSpectrumBar,
  FairlightWebAudioEngine,
} from "./fairlightWebAudioEngine";
import { LoudnessMasteringPanel } from "./LoudnessMasteringPanel";
import {
  applyMasteringPresetToChain,
  captureMasteringAbSnapshot,
  cloneFairlightAudioChain,
  computeLoudnessNormalizePlan,
  createInitialMasteringAbState,
  DEFAULT_LOUDNESS_STANDARD_ID,
  type FairlightMasteringPresetId,
  getLoudnessStandard,
  getMasteringPreset,
  type LoudnessAnalysisResult,
  type LoudnessStandardId,
  type MasteringAbCompareMode,
  type MasteringAbCompareState,
  RollingLoudnessAccumulator,
  toggleMasteringAbCompare,
} from "./loudnessMasteringEngine";
import { SpectralRestorationPanel } from "./SpectralRestorationPanel";
import { VoiceCleanupPanel } from "./VoiceCleanupPanel";
import { useVoiceCleanupTrackState, type VoiceCleanupTrackState } from "./voiceCleanupStore";

export interface FairlightShortcutKeyboardEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
  target: EventTarget | null;
  preventDefault(): void;
  stopPropagation?(): void;
}

export function haveEqBandsChanged(a: FairlightAudioChain, b: FairlightAudioChain): boolean {
  if (a.eq.enabled !== b.eq.enabled) return true;
  for (let i = 0; i < a.eq.bands.length; i += 1) {
    const ba = a.eq.bands[i];
    const bb = b.eq.bands[i];
    if (!ba || !bb) return true;
    if (
      ba.enabled !== bb.enabled ||
      Math.abs(ba.frequencyHz - bb.frequencyHz) > 1e-3 ||
      Math.abs(ba.gainDb - bb.gainDb) > 1e-3 ||
      Math.abs(ba.q - bb.q) > 1e-3
    ) {
      return true;
    }
  }
  return false;
}

function haveEqBandsWithTypeChanged(a: FairlightAudioChain, b: FairlightAudioChain): boolean {
  if (haveEqBandsChanged(a, b)) return true;
  for (let i = 0; i < a.eq.bands.length; i += 1) {
    const ba = a.eq.bands[i];
    const bb = b.eq.bands[i];
    if (!ba || !bb || ba.filterType !== bb.filterType) {
      return true;
    }
  }
  return false;
}

function isEditableAudioShortcutTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function hasOpenAudioModalDialog(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
}

/**
 * 音声スタジオ（Fairlight）専用の Undo/Redo キーボードハンドラ。
 * 入力欄・モーダル表示中は安全に無視し、処理時は stopPropagation で全体 Undo の二重発火を防ぐ。
 */
export function handleFairlightStudioKeyDown(
  event: FairlightShortcutKeyboardEventLike,
  projectId?: string | null,
): boolean {
  if (event.defaultPrevented) return false;
  if (isImeComposingKeyEvent(event)) return false;
  if (isEditableAudioShortcutTarget(event.target)) return false;
  const recovery = getRecoveryState();
  if (recovery.pendingGuard || recovery.shortcutsModalOpen || hasOpenAudioModalDialog()) {
    return false;
  }

  const lowerKey = event.key.toLowerCase();
  const hasPrimaryMod = (event.ctrlKey || event.metaKey) && !event.altKey;

  if (hasPrimaryMod && lowerKey === "z") {
    event.preventDefault();
    event.stopPropagation?.();
    if (event.shiftKey) {
      return fairlightStudioActions.redo(projectId);
    }
    return fairlightStudioActions.undo(projectId);
  }
  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && lowerKey === "y") {
    event.preventDefault();
    event.stopPropagation?.();
    return fairlightStudioActions.redo(projectId);
  }

  return false;
}

export type FairlightWorkspaceView = "dsp" | "mixer";
export type FairlightRackSection = "all" | "eq" | "dynamics" | "fx" | "pitch_auto";
export type AutomationPreviewLane = "volume" | "pan";

export const FAIRLIGHT_WORKSPACE_VIEWS: readonly {
  id: FairlightWorkspaceView;
  label: string;
  description: string;
}[] = [
  {
    id: "dsp",
    label: "DSP ラック",
    description: "DSP ラック（EQ / コンプ / FX）",
  },
  {
    id: "mixer",
    label: "ミキサーコンソール",
    description: "ミキサーコンソール（トラック / サブバス / 自動ダッキング）",
  },
] as const;

export interface FairlightTargetOption {
  id: string;
  label: string;
  trackId?: string;
}

export interface FairlightClipSyncStatus {
  mode: "synced" | "syncing" | "local";
  clipId?: string;
  clipName?: string;
  trackName?: string;
}

export interface FairlightRackPanelProps {
  projectId?: string;
  chain?: FairlightAudioChain;
  onChange?: (next: FairlightAudioChain, meta?: { immediate?: boolean }) => void;
  targetLabel?: string;
  targetOptions?: readonly FairlightTargetOption[];
  selectedTargetId?: string;
  onSelectTargetId?: (targetId: string) => void;
  boundClipSyncStatus?: FairlightClipSyncStatus;
  clipCrossfade?: FairlightCrossfadeState;
  onClipCrossfadeChange?: (next: FairlightCrossfadeState, meta?: { immediate?: boolean }) => void;
  sampleRateLabel?: string;
  mixPresetLabel?: string;
  inputLevelDb?: number;
  durationMs?: number;
  initialSection?: FairlightRackSection;
  section?: FairlightRackSection;
  onSectionChange?: (next: FairlightRackSection) => void;
  initialView?: FairlightWorkspaceView;
  view?: FairlightWorkspaceView;
  onViewChange?: (next: FairlightWorkspaceView) => void;
  mixerState?: FairlightMixerState;
  onMixerStateChange?: (next: FairlightMixerState) => void;
  mixerTracks?: readonly MixerChannelStripState[];
  selectedMixerStripId?: string | null;
  onSelectedMixerStripIdChange?: (stripId: string | null) => void;
  onAddAudioTrack?: (kind?: "audio_bgm" | "audio_ambient" | "audio_sfx") => void;
  ipcDrawerOpen?: boolean;
  onIpcDrawerOpenChange?: (open: boolean) => void;
  isPlaying?: boolean;
  trackInputLevelsDb?: Readonly<Record<string, number>>;
  compact?: boolean;
  className?: string;
  audioContextFactory?: () => AudioContextLike | null;
  initialSpectrumBars?: readonly FairlightSpectrumBar[];
  ipcBridge?: Audio3dIpcBridge;
  defaultAudioInputPath?: string;
  defaultAudioOutputPath?: string;
  loudnessStandardId?: LoudnessStandardId;
  onLoudnessStandardChange?: (standardId: LoudnessStandardId) => void;
  activeMasteringPresetId?: FairlightMasteringPresetId | null;
  onApplyMasteringPreset?: (presetId: FairlightMasteringPresetId) => void;
  masteringAbCompareMode?: MasteringAbCompareMode;
  onToggleMasteringAbCompare?: () => void;
  onAutoLoudnessNormalize?: (measurement: LoudnessAnalysisResult) => void;
  lastNormalizeDeltaDb?: number | null;
  lastNormalizeCeilingLimited?: boolean;
  analysisSamples?: Float32Array | null;
  speechRanges?: readonly AudioSpeechRange[];
  volumeAutomationPoints?: readonly AudioAutomationPoint[];
  onVolumeAutomationPointsChange?: (
    nextPoints: AudioAutomationPoint[],
    enabled: boolean,
    meta?: { immediate?: boolean },
  ) => void;
  duckingCurveOptions?: AutoDuckingCurveOptions;
  onDuckingCurveOptionsChange?: (next: Required<AutoDuckingCurveOptions>) => void;
  onVoiceCleanupChange?: (trackId: string, nextState: VoiceCleanupTrackState | null) => void;
}

const EQ_SVG_WIDTH = 520;
const EQ_SVG_HEIGHT = 188;
const EQ_PAD_LEFT = 34;
const EQ_PAD_RIGHT = 12;
const EQ_PAD_TOP = 12;
const EQ_PAD_BOTTOM = 24;

const COMP_SVG_SIZE = 132;
const COMP_SVG_PAD = 10;

const EQ_SAMPLE_FREQUENCIES = generateLogFrequencyGrid(144, MIN_EQ_FREQ_HZ, MAX_EQ_FREQ_HZ);

const RACK_SECTION_TABS: readonly { id: FairlightRackSection; label: string }[] = [
  { id: "all", label: "全体" },
  { id: "eq", label: "EQ" },
  { id: "dynamics", label: "ダイナミクス" },
  { id: "fx", label: "空間・ノイズ" },
  { id: "pitch_auto", label: "ピッチ・オート" },
];

export function computeEqBandFromPointer(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  filterType: EqFilterType,
): { frequencyHz: number; gainDb: number } {
  const svgX = ((clientX - rect.left) / Math.max(1, rect.width)) * EQ_SVG_WIDTH;
  const svgY = ((clientY - rect.top) / Math.max(1, rect.height)) * EQ_SVG_HEIGHT;
  const freq = svgXToFrequency(svgX, EQ_SVG_WIDTH, EQ_PAD_LEFT, EQ_PAD_RIGHT);
  const rawGain = svgYToGainDb(
    svgY,
    EQ_SVG_HEIGHT,
    MIN_EQ_GAIN_DB,
    MAX_EQ_GAIN_DB,
    EQ_PAD_TOP,
    EQ_PAD_BOTTOM,
  );
  const supportsGain = filterType !== "high_pass" && filterType !== "low_pass";
  return {
    frequencyHz: Math.round(clampFinite(freq, MIN_EQ_FREQ_HZ, MAX_EQ_FREQ_HZ, 1_000)),
    gainDb: supportsGain
      ? Number(clampFinite(rawGain, MIN_EQ_GAIN_DB, MAX_EQ_GAIN_DB, 0).toFixed(1))
      : 0,
  };
}

export function adjustEqBandQByWheel(currentQ: number, deltaY: number): number {
  const stepFactor = deltaY < 0 ? 1.12 : 1 / 1.12;
  const next = clampFinite(currentQ * stepFactor, MIN_EQ_Q, MAX_EQ_Q, 1.0);
  return Number(next.toFixed(2));
}

/**
 * Synchronizes an incoming audio track list into an existing mixer state while
 * preserving user-adjusted fader, pan, mute, solo, bus routing, and FX send values
 * for tracks with matching IDs.
 */
export function syncFairlightMixerTracks(
  baseState: FairlightMixerState,
  incomingTracks?: readonly MixerChannelStripState[],
): FairlightMixerState {
  if (incomingTracks === undefined) {
    return baseState;
  }
  const existingById = new Map(baseState.tracks.map((track) => [track.id, track]));
  const mergedTracks = incomingTracks.map((incoming) => {
    const existing = existingById.get(incoming.id);
    if (!existing) {
      return {
        ...incoming,
        fxSends: { ...incoming.fxSends },
      };
    }
    return {
      ...existing,
      name: incoming.name,
      shortLabel: incoming.shortLabel,
      colorHex: incoming.colorHex,
      fxSends: { ...existing.fxSends },
    };
  });
  return {
    ...baseState,
    tracks: mergedTracks,
  };
}

export interface ResolveFairlightMixerInputLevelsParams {
  isPlaying: boolean;
  isPreviewPlaying: boolean;
  previewSourceId: FairlightPreviewSourceId;
  liveMeter: FairlightLiveMeterReading | null;
  inputLevelDb?: number;
  trackInputLevelsDb?: Readonly<Record<string, number>>;
  tracks: readonly MixerChannelStripState[];
  selectedStripId?: string | null;
}

/**
 * Resolves per-track input RMS levels (dBFS) fed to `FairlightMixerConsole`.
 * Strictly returns `{}` (all meters 0% unlit) when playback is stopped or silent.
 */
export function resolveFairlightMixerInputLevels({
  isPlaying,
  isPreviewPlaying,
  previewSourceId,
  liveMeter,
  inputLevelDb,
  trackInputLevelsDb,
  tracks,
  selectedStripId,
}: ResolveFairlightMixerInputLevelsParams): Readonly<Record<string, number>> {
  if (!isPlaying && !isPreviewPlaying) {
    return {};
  }
  if (trackInputLevelsDb !== undefined) {
    return trackInputLevelsDb;
  }
  if (
    isPreviewPlaying &&
    liveMeter !== null &&
    Number.isFinite(liveMeter.rmsDb) &&
    liveMeter.rmsDb > -90
  ) {
    const preferredBus =
      previewSourceId === "vocal_formant"
        ? "dialogue"
        : previewSourceId === "bgm_beat"
          ? "bgm"
          : "sfx";
    const matched = tracks.find((track) => track.outputBus === preferredBus) ?? tracks[0];
    return matched ? { [matched.id]: liveMeter.rmsDb } : {};
  }
  if (
    isPlaying &&
    inputLevelDb !== undefined &&
    Number.isFinite(inputLevelDb) &&
    inputLevelDb > -90
  ) {
    const matched =
      (selectedStripId ? tracks.find((track) => track.id === selectedStripId) : undefined) ??
      tracks[0];
    return matched ? { [matched.id]: inputLevelDb } : {};
  }
  return {};
}

/**
 * Infers an initial highlighted mixer strip id from the current Fairlight target label.
 */
export function inferSelectedMixerStripId(
  targetLabel: string,
  tracks: readonly MixerChannelStripState[],
): string | null {
  const normalized = targetLabel.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.includes("master") || normalized.includes("マスター")) {
    return "master";
  }
  const exact = tracks.find(
    (track) =>
      track.name.toLowerCase() === normalized ||
      normalized.includes(track.name.toLowerCase()) ||
      normalized.startsWith(track.shortLabel.toLowerCase()),
  );
  return exact?.id ?? null;
}

interface ModuleHeaderProps {
  title: string;
  subtitle?: string;
  enabled: boolean;
  disabled?: boolean;
  toggleLabel: string;
  testId?: string;
  onToggle: () => void;
}

function ModuleHeader({
  title,
  subtitle,
  enabled,
  disabled = false,
  toggleLabel,
  testId,
  onToggle,
}: ModuleHeaderProps) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            enabled && !disabled ? "bg-[var(--status-ok)]" : "bg-[var(--text-muted)]/45"
          }`}
        />
        <span className="truncate text-[10px] font-semibold tracking-[0.03em] text-[var(--text-primary)]">
          {title}
        </span>
        {subtitle && (
          <span className="truncate text-[10px] text-[var(--text-muted)]">{subtitle}</span>
        )}
      </div>
      <button
        type="button"
        data-testid={testId}
        disabled={disabled}
        aria-label={toggleLabel}
        aria-pressed={enabled}
        onClick={onToggle}
        className={`border flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-semibold transition-colors ${
          enabled
            ? "border-transparent bg-[var(--accent-focus)]/20 text-[var(--accent-focus)] ring-1 ring-inset ring-[var(--accent-focus)]/60"
            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
      >
        <Power className="h-2.5 w-2.5 shrink-0" />
        <span>{enabled ? "有効" : "無効"}</span>
      </button>
    </div>
  );
}

export function FairlightRackPanel({
  projectId = "default",
  chain: controlledChain,
  onChange: controlledOnChange,
  targetLabel = "マスターバス",
  targetOptions,
  selectedTargetId,
  onSelectTargetId,
  boundClipSyncStatus,
  clipCrossfade: controlledClipCrossfade,
  onClipCrossfadeChange,
  sampleRateLabel,
  mixPresetLabel,
  inputLevelDb,
  durationMs = DEFAULT_AUDIO_AUTOMATION_DURATION_MS,
  initialSection = "all",
  section: controlledSection,
  onSectionChange,
  initialView = "dsp",
  view: controlledView,
  onViewChange,
  mixerState: controlledMixerState,
  onMixerStateChange,
  mixerTracks,
  selectedMixerStripId: controlledSelectedMixerStripId,
  onSelectedMixerStripIdChange,
  onAddAudioTrack,
  ipcDrawerOpen: controlledIpcDrawerOpen,
  onIpcDrawerOpenChange,
  isPlaying = false,
  trackInputLevelsDb,
  compact = false,
  className = "",
  audioContextFactory,
  initialSpectrumBars,
  ipcBridge,
  defaultAudioInputPath = "",
  defaultAudioOutputPath = "",
  loudnessStandardId: controlledLoudnessStandardId,
  onLoudnessStandardChange,
  activeMasteringPresetId: controlledActiveMasteringPresetId,
  onApplyMasteringPreset,
  masteringAbCompareMode: controlledMasteringAbCompareMode,
  onToggleMasteringAbCompare,
  onAutoLoudnessNormalize,
  lastNormalizeDeltaDb: controlledLastNormalizeDeltaDb,
  lastNormalizeCeilingLimited: controlledLastNormalizeCeilingLimited,
  analysisSamples = null,
  speechRanges,
  volumeAutomationPoints: controlledVolumeAutomationPoints,
  onVolumeAutomationPointsChange,
  duckingCurveOptions,
  onDuckingCurveOptionsChange,
  onVoiceCleanupChange,
}: FairlightRackPanelProps) {
  const historyStatus = useFairlightHistoryStatus(projectId);
  const dspClipboardStatus = useFairlightDspClipboardStatus();
  const customDspPresets = useCustomDspPresets();
  const peakClearRevision = useFairlightPeakClearRevision();
  const [customPresetName, setCustomPresetName] = useState("");
  const [selectedCustomPresetId, setSelectedCustomPresetId] = useState("");
  const [audioOpsMessage, setAudioOpsMessage] = useState<{
    text: string;
    tone: "ok" | "error";
  } | null>(null);
  const [qDraftText, setQDraftText] = useState<string | null>(null);
  const qDraftTextRef = useRef<string | null>(null);
  const qEscapeCancelledRef = useRef(false);
  const updateQDraftText = useCallback((next: string | null) => {
    qDraftTextRef.current = next;
    setQDraftText(next);
  }, []);
  const [internalChain, setInternalChain] = useState<FairlightAudioChain>(
    createDefaultFairlightChain,
  );
  const [internalCrossfade, setInternalCrossfade] = useState<FairlightCrossfadeState>(
    createDefaultFairlightCrossfade,
  );
  const [internalView, setInternalView] = useState<FairlightWorkspaceView>(initialView);
  const [internalMixerState, setInternalMixerState] = useState<FairlightMixerState>(() =>
    syncFairlightMixerTracks(createDefaultFairlightMixerState(), mixerTracks),
  );
  const [internalSelectedMixerStripId, setInternalSelectedMixerStripId] = useState<string | null>(
    null,
  );
  const [selectedBandIndex, setSelectedBandIndex] = useState<number>(3);
  const [internalSection, setInternalSection] = useState<FairlightRackSection>(initialSection);
  const [internalIpcDrawerOpen, setInternalIpcDrawerOpen] = useState<boolean>(false);
  const [previewSourceId, setPreviewSourceId] = useState<FairlightPreviewSourceId>("vocal_formant");
  const [isPreviewPlaying, setIsPreviewPlaying] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [liveSpectrumBars, setLiveSpectrumBars] = useState<readonly FairlightSpectrumBar[]>(
    initialSpectrumBars ?? [],
  );
  const [liveSpectrum31Bands, setLiveSpectrum31Bands] = useState<
    readonly Spectrum31BandPoint[] | null
  >(null);
  const [livePhaseResult, setLivePhaseResult] = useState<StereoPhaseCorrelationResult | null>(null);
  const [liveMeter, setLiveMeter] = useState<FairlightLiveMeterReading | null>(null);
  const [liveLoudness, setLiveLoudness] = useState<LoudnessAnalysisResult | null>(null);
  const [internalLoudnessStandardId, setInternalLoudnessStandardId] = useState<LoudnessStandardId>(
    DEFAULT_LOUDNESS_STANDARD_ID,
  );
  const [internalMasteringPresetId, setInternalMasteringPresetId] =
    useState<FairlightMasteringPresetId | null>(null);
  const [internalMasteringAb, setInternalMasteringAb] = useState<MasteringAbCompareState>(
    createInitialMasteringAbState,
  );
  const [internalLastNormalizeDeltaDb, setInternalLastNormalizeDeltaDb] = useState<number | null>(
    null,
  );
  const [internalLastNormalizeCeilingLimited, setInternalLastNormalizeCeilingLimited] =
    useState<boolean>(false);
  const [ipcInputPath, setIpcInputPath] = useState<string>(defaultAudioInputPath);
  const [ipcOutputPath, setIpcOutputPath] = useState<string>(defaultAudioOutputPath);
  const [ipcBusyAction, setIpcBusyAction] = useState<"export" | "measure" | null>(null);
  const [ipcResultSummary, setIpcResultSummary] = useState<string | null>(null);
  const [ipcMeasuredMetrics, setIpcMeasuredMetrics] =
    useState<AudioSpectrumAnalysisDto_Serialize | null>(null);
  const [ipcError, setIpcError] = useState<string | null>(null);

  const resolvedIpcBridge = useMemo(() => ipcBridge ?? getDefaultAudio3dIpcBridge(), [ipcBridge]);

  const eqSvgRef = useRef<SVGSVGElement>(null);
  const draggingBandRef = useRef<{
    pointerId: number;
    bandIndex: number;
    startChain: FairlightAudioChain;
    latestChain: FairlightAudioChain;
  } | null>(null);
  const eqAbortCleanupRef = useRef<(() => void) | null>(null);
  const eqWindowCleanupRef = useRef<(() => void) | null>(null);
  const [draftEqChain, setDraftEqChain] = useState<FairlightAudioChain | null>(null);
  const audioEngineRef = useRef<FairlightWebAudioEngine | null>(null);
  const loudnessAccumulatorRef = useRef<RollingLoudnessAccumulator | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const contextGenRef = useRef(0);
  const ipcReqTokenRef = useRef(0);
  const ipcBusyRef = useRef<"export" | "measure" | "pick" | null>(null);
  const previewAttemptIdRef = useRef(0);
  const isPreviewPlayingRef = useRef(false);
  const prevContextKeyRef = useRef<string | null>(null);

  const chain = controlledChain ?? internalChain;
  const chainRef = useRef<FairlightAudioChain>(chain);
  chainRef.current = chain;
  const chainBypassedRef = useRef<boolean>(!chain.enabled);
  chainBypassedRef.current = !chain.enabled;
  const activeLoudnessStandardId: LoudnessStandardId =
    controlledLoudnessStandardId ?? internalLoudnessStandardId;
  const activeMasteringPresetId: FairlightMasteringPresetId | null =
    controlledActiveMasteringPresetId !== undefined
      ? controlledActiveMasteringPresetId
      : internalMasteringPresetId;
  const effectiveMasteringAbMode: MasteringAbCompareMode =
    controlledMasteringAbCompareMode ?? internalMasteringAb.mode;
  const effectiveLastNormalizeDeltaDb: number | null =
    controlledLastNormalizeDeltaDb !== undefined
      ? controlledLastNormalizeDeltaDb
      : internalLastNormalizeDeltaDb;
  const effectiveLastNormalizeCeilingLimited: boolean =
    controlledLastNormalizeCeilingLimited !== undefined
      ? controlledLastNormalizeCeilingLimited
      : internalLastNormalizeCeilingLimited;
  const activeView: FairlightWorkspaceView = controlledView ?? internalView;
  const activeSection: FairlightRackSection = controlledSection ?? internalSection;
  const effectiveIpcDrawerOpen: boolean =
    (controlledIpcDrawerOpen ?? internalIpcDrawerOpen) ||
    Boolean(ipcResultSummary) ||
    Boolean(ipcError);
  const rawSelectedMixerStripId =
    controlledSelectedMixerStripId !== undefined
      ? controlledSelectedMixerStripId
      : internalSelectedMixerStripId;

  const handleSelectView = (nextView: FairlightWorkspaceView) => {
    if (controlledView === undefined) {
      setInternalView(nextView);
    }
    onViewChange?.(nextView);
  };

  const handleSelectSection = (nextSection: FairlightRackSection) => {
    if (controlledSection === undefined) {
      setInternalSection(nextSection);
    }
    onSectionChange?.(nextSection);
  };

  const handleToggleIpcDrawer = () => {
    const next = !effectiveIpcDrawerOpen;
    if (!next) {
      setIpcResultSummary(null);
      setIpcError(null);
    }
    if (controlledIpcDrawerOpen === undefined) {
      setInternalIpcDrawerOpen(next);
    }
    onIpcDrawerOpenChange?.(next);
  };

  const closeIpcDrawer = useCallback(() => {
    setIpcResultSummary(null);
    setIpcError(null);
    if (controlledIpcDrawerOpen === undefined) {
      setInternalIpcDrawerOpen(false);
    }
    onIpcDrawerOpenChange?.(false);
  }, [controlledIpcDrawerOpen, onIpcDrawerOpenChange]);

  const handleSelectMixerStrip = (stripId: string) => {
    if (controlledSelectedMixerStripId === undefined) {
      setInternalSelectedMixerStripId(stripId);
    }
    onSelectedMixerStripIdChange?.(stripId);
  };

  const resolvedMixerState = useMemo(
    () =>
      controlledMixerState
        ? mixerTracks !== undefined
          ? syncFairlightMixerTracks(controlledMixerState, mixerTracks)
          : controlledMixerState
        : syncFairlightMixerTracks(internalMixerState, mixerTracks),
    [controlledMixerState, internalMixerState, mixerTracks],
  );
  const commitMixerState = (next: FairlightMixerState) => {
    if (!controlledMixerState) {
      setInternalMixerState(next);
    }
    onMixerStateChange?.(next);
  };

  const effectiveSelectedMixerStripId = useMemo(
    () =>
      rawSelectedMixerStripId ?? inferSelectedMixerStripId(targetLabel, resolvedMixerState.tracks),
    [rawSelectedMixerStripId, resolvedMixerState.tracks, targetLabel],
  );

  const selectedTargetOption = useMemo(
    () => targetOptions?.find((opt) => opt.id === selectedTargetId) ?? null,
    [selectedTargetId, targetOptions],
  );
  const voiceCleanupTrackId = useMemo(() => {
    if (selectedTargetOption?.trackId) {
      return selectedTargetOption.trackId;
    }
    if (selectedTargetId) {
      if (selectedTargetId.startsWith("track:")) {
        return selectedTargetId.slice("track:".length);
      }
      if (!selectedTargetId.startsWith("clip:")) {
        return selectedTargetId;
      }
    }
    return effectiveSelectedMixerStripId ?? "master";
  }, [effectiveSelectedMixerStripId, selectedTargetId, selectedTargetOption]);
  const voiceCleanupState = useVoiceCleanupTrackState(projectId, voiceCleanupTrackId);

  const commitChain = (next: FairlightAudioChain, meta?: { immediate?: boolean }) => {
    if (controlledOnChange) {
      controlledOnChange(next, meta);
    } else {
      setInternalChain(next);
    }
  };

  // Track mount status & clean up async/preview guards on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      isPreviewPlayingRef.current = false;
      previewAttemptIdRef.current += 1;
      ipcBusyRef.current = null;
    };
  }, []);

  // 音声スタジオ専用 Undo/Redo ショートカット（キャプチャ段階で全体 Undo の二重発火を防止）
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingKeyEvent(event)) return;
      const lowerKey = event.key.toLowerCase();
      const isUndoOrRedo =
        ((event.ctrlKey || event.metaKey) && !event.altKey && lowerKey === "z") ||
        (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && lowerKey === "y");
      const recovery = getRecoveryState();
      if (
        isUndoOrRedo &&
        !isEditableAudioShortcutTarget(event.target) &&
        !recovery.pendingGuard &&
        !recovery.shortcutsModalOpen &&
        !hasOpenAudioModalDialog()
      ) {
        cancelEqBandDragRef.current();
      }
      if (handleFairlightStudioKeyDown(event, projectId)) {
        return;
      }
      // Sequential LIFO Escape: close non-modal inline IPC drawer even after input.blur() focuses document.body
      if (
        event.key === "Escape" &&
        !draggingBandRef.current &&
        !isEditableAudioShortcutTarget(event.target) &&
        !recovery.pendingGuard &&
        !recovery.shortcutsModalOpen &&
        !hasOpenAudioModalDialog() &&
        !hasActiveModalEscapeHandler() &&
        activeView === "dsp" &&
        effectiveIpcDrawerOpen &&
        ipcBusyRef.current === null
      ) {
        event.preventDefault();
        event.stopPropagation();
        closeIpcDrawer();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [activeView, closeIpcDrawer, effectiveIpcDrawerOpen, projectId]);

  // Reset stale transient feedback, IPC results, loudness accumulator & drafts when target/project changes
  const contextKey = `${projectId}::${selectedTargetId ?? ""}`;
  useEffect(() => {
    if (prevContextKeyRef.current === null) {
      prevContextKeyRef.current = contextKey;
      return;
    }
    if (prevContextKeyRef.current === contextKey) return;
    prevContextKeyRef.current = contextKey;
    contextGenRef.current += 1;
    ipcBusyRef.current = null;
    setIpcBusyAction(null);
    setAudioOpsMessage(null);
    setIpcResultSummary(null);
    setIpcMeasuredMetrics(null);
    setIpcError(null);
    setLiveSpectrumBars(initialSpectrumBars ?? []);
    setLiveSpectrum31Bands(null);
    setLivePhaseResult(null);
    loudnessAccumulatorRef.current?.reset();
    setLiveLoudness(null);
    setPreviewError(null);
    updateQDraftText(null);
    cancelEqBandDragRef.current();
  }, [contextKey, initialSpectrumBars, updateQDraftText]);

  // Clear stale selectedCustomPresetId if preset was deleted or no longer exists
  useEffect(() => {
    if (
      selectedCustomPresetId &&
      !customDspPresets.some((preset) => preset.id === selectedCustomPresetId)
    ) {
      setSelectedCustomPresetId("");
    }
  }, [customDspPresets, selectedCustomPresetId]);

  // Clear stale Q numeric draft when selected band / bypass / external chain changes
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional reset when band/bypass/chain identity changes
  useEffect(() => {
    updateQDraftText(null);
  }, [selectedBandIndex, chain]);

  const effectiveCrossfade = controlledClipCrossfade ?? internalCrossfade;
  const commitCrossfade = (next: FairlightCrossfadeState, meta?: { immediate?: boolean }) => {
    const normalized = normalizeCrossfadeForDuration(
      next.crossfadeInMs,
      next.crossfadeOutMs,
      effectiveDurationMs,
    );
    if (onClipCrossfadeChange) {
      onClipCrossfadeChange(normalized, meta);
    } else {
      setInternalCrossfade(normalized);
    }
  };

  const ensureAudioEngine = (): FairlightWebAudioEngine | null => {
    if (audioEngineRef.current) {
      return audioEngineRef.current;
    }
    try {
      const injectedContext = audioContextFactory ? audioContextFactory() : undefined;
      const engine = new FairlightWebAudioEngine({
        context: injectedContext ?? undefined,
        initialChain: chain,
        initialVoiceCleanup: voiceCleanupState.spec,
      });
      engine.applyVoiceCleanup(voiceCleanupState.spec, {
        bypassCompare: voiceCleanupState.bypassCompare,
      });
      audioEngineRef.current = engine;
      return engine;
    } catch {
      setPreviewError("Web Audio 試聴エンジンを起動できません");
      return null;
    }
  };

  // Sync live Web Audio DSP graph whenever chain parameters change
  useEffect(() => {
    const engine = audioEngineRef.current;
    if (!engine) return;
    engine.applyChain(chain);
  }, [chain]);

  // Sync live Web Audio pre-EQ dialogue cleanup biquad bank whenever Voice Cleanup state changes
  useEffect(() => {
    const engine = audioEngineRef.current;
    if (!engine) return;
    engine.applyVoiceCleanup(voiceCleanupState.spec, {
      bypassCompare: voiceCleanupState.bypassCompare,
    });
  }, [voiceCleanupState]);

  // Poll AnalyserNode FFT spectrum and Peak/RMS meter while preview playback is active
  useEffect(() => {
    if (!isPreviewPlaying || typeof window === "undefined") {
      return;
    }
    let cancelled = false;
    let lastSampleMs = 0;

    const tick = (timestampMs: number) => {
      if (cancelled) return;
      if (timestampMs - lastSampleMs >= 33) {
        lastSampleMs = timestampMs;
        const engine = audioEngineRef.current;
        if (engine?.isPlaying()) {
          setLiveSpectrumBars(engine.getSpectrumBins(48));
          const rawFft = engine.getFftMagnitudesDb();
          setLiveSpectrum31Bands(
            compute31BandSpectrumFromFft(rawFft.magnitudesDb, rawFft.sampleRate, rawFft.fftSize),
          );
          const stereoFrame = engine.getStereoTimeDomainSamples();
          setLivePhaseResult(computeStereoPhaseCorrelation(stereoFrame.left, stereoFrame.right));
          setLiveMeter(engine.getMeterReading());
          const frame = engine.getTimeDomainSamples();
          if (frame.length > 0) {
            if (!loudnessAccumulatorRef.current) {
              loudnessAccumulatorRef.current = new RollingLoudnessAccumulator(
                engine.getSampleRate(),
                6.0,
              );
            }
            loudnessAccumulatorRef.current.pushFrame(frame);
            const std = getLoudnessStandard(activeLoudnessStandardId);
            setLiveLoudness(loudnessAccumulatorRef.current.measure(std.maxTruePeakDbtp));
          }
        }
      }
      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (rafIdRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [activeLoudnessStandardId, isPreviewPlaying]);

  // Release Web Audio resources cleanly on unmount
  useEffect(() => {
    return () => {
      audioEngineRef.current?.dispose();
      audioEngineRef.current = null;
    };
  }, []);

  const handleTogglePreviewPlayback = () => {
    if (isPreviewPlaying) {
      isPreviewPlayingRef.current = false;
      previewAttemptIdRef.current += 1;
      audioEngineRef.current?.stopPreview();
      loudnessAccumulatorRef.current?.reset();
      setIsPreviewPlaying(false);
      setLiveMeter(null);
      setLiveLoudness(null);
      setLiveSpectrumBars(initialSpectrumBars ?? []);
      setLiveSpectrum31Bands(null);
      setLivePhaseResult(null);
      return;
    }
    setPreviewError(null);
    const engine = ensureAudioEngine();
    if (!engine) return;
    const attemptId = ++previewAttemptIdRef.current;
    isPreviewPlayingRef.current = true;
    engine.applyChain(chainRef.current);
    setIsPreviewPlaying(true);
    void engine
      .startPreview(previewSourceId)
      .then(() => {
        if (!mountedRef.current || !isPreviewPlayingRef.current) {
          engine.stopPreview();
        }
      })
      .catch(() => {
        if (!mountedRef.current || previewAttemptIdRef.current !== attemptId) {
          return;
        }
        isPreviewPlayingRef.current = false;
        setIsPreviewPlaying(false);
        setPreviewError("音声再生を開始できませんでした");
      });
  };

  const handleSelectPreviewSource = (sourceId: FairlightPreviewSourceId) => {
    setPreviewSourceId(sourceId);
    setPreviewError(null);
    if (isPreviewPlaying && audioEngineRef.current) {
      const attemptId = previewAttemptIdRef.current;
      void audioEngineRef.current.setPreviewSource(sourceId).catch(() => {
        if (!mountedRef.current || previewAttemptIdRef.current !== attemptId) {
          return;
        }
        setPreviewError("試聴音源を切り替えできませんでした");
      });
    }
  };

  const handleSelectLoudnessStandard = (nextStandard: LoudnessStandardId) => {
    if (controlledLoudnessStandardId === undefined) {
      setInternalLoudnessStandardId(nextStandard);
    }
    onLoudnessStandardChange?.(nextStandard);
  };

  const handleApplyMasteringPresetAction = (presetId: FairlightMasteringPresetId) => {
    cancelEqBandDragRef.current();
    if (onApplyMasteringPreset) {
      onApplyMasteringPreset(presetId);
      return;
    }
    const baseForPreset =
      internalMasteringAb.mode === "original" && internalMasteringAb.originalChain
        ? internalMasteringAb.originalChain
        : chain;
    const nextChain = applyMasteringPresetToChain(baseForPreset, presetId);
    setInternalMasteringAb((prev) => captureMasteringAbSnapshot(prev, chain, nextChain));
    setInternalMasteringPresetId(presetId);
    setInternalLastNormalizeDeltaDb(null);
    setInternalLastNormalizeCeilingLimited(false);
    commitChain(nextChain);
  };

  const handleToggleMasteringAbCompareAction = () => {
    cancelEqBandDragRef.current();
    if (onToggleMasteringAbCompare) {
      onToggleMasteringAbCompare();
      return;
    }
    const { nextAb, nextChain } = toggleMasteringAbCompare(internalMasteringAb, chain);
    setInternalMasteringAb(nextAb);
    commitChain(nextChain);
  };

  const handleAutoLoudnessNormalizeAction = (measurement: LoudnessAnalysisResult) => {
    cancelEqBandDragRef.current();
    if (onAutoLoudnessNormalize) {
      onAutoLoudnessNormalize(measurement);
      return;
    }
    const standard = getLoudnessStandard(activeLoudnessStandardId);
    const plan = computeLoudnessNormalizePlan(
      measurement.integratedLufs,
      standard.targetLufs,
      measurement.truePeakDbtp,
      standard.maxTruePeakDbtp,
    );
    const nextChain: FairlightAudioChain = {
      ...cloneFairlightAudioChain(chain),
      enabled: true,
      outputGainDb: Number(clampFinite(chain.outputGainDb + plan.gainDb, -48, 24, 0).toFixed(2)),
    };
    setInternalMasteringAb((prev) => captureMasteringAbSnapshot(prev, chain, nextChain));
    setInternalLastNormalizeDeltaDb(plan.gainDb);
    setInternalLastNormalizeCeilingLimited(plan.ceilingLimited);
    commitChain(nextChain);
  };

  const handleResetLoudnessMeter = () => {
    loudnessAccumulatorRef.current?.reset();
    setLiveLoudness(null);
  };

  const handlePickAudioInputPath = async () => {
    if (!resolvedIpcBridge.pickOpenFilePath || ipcBusyRef.current !== null) return;
    const reqGen = contextGenRef.current;
    const reqToken = ++ipcReqTokenRef.current;
    ipcBusyRef.current = "pick";
    setIpcBusyAction(null);
    try {
      const picked = await resolvedIpcBridge.pickOpenFilePath({
        title: "DSP 適用・計測する音声ファイルを選択",
        filters: [
          {
            name: "Audio / Media",
            extensions: ["wav", "mp3", "m4a", "flac", "aac", "ogg", "mp4", "mov"],
          },
        ],
      });
      if (!mountedRef.current || reqGen !== contextGenRef.current) return;
      if (picked) {
        setIpcInputPath(picked);
        setIpcError(null);
      }
    } catch (error) {
      if (!mountedRef.current || reqGen !== contextGenRef.current) return;
      setIpcError(formatAudio3dIpcError(error));
    } finally {
      if (ipcReqTokenRef.current === reqToken && reqGen === contextGenRef.current) {
        ipcBusyRef.current = null;
      }
    }
  };

  const handlePickAudioOutputPath = async () => {
    if (!resolvedIpcBridge.pickSaveFilePath || ipcBusyRef.current !== null) return;
    const reqGen = contextGenRef.current;
    const reqToken = ++ipcReqTokenRef.current;
    ipcBusyRef.current = "pick";
    try {
      const picked = await resolvedIpcBridge.pickSaveFilePath({
        title: "DSP 適用後の音声書き出し先を選択",
        defaultName: "fairlight_dsp_output.wav",
        filters: [{ name: "Audio", extensions: ["wav", "flac", "mp3", "m4a"] }],
      });
      if (!mountedRef.current || reqGen !== contextGenRef.current) return;
      if (picked) {
        setIpcOutputPath(picked);
        setIpcError(null);
      }
    } catch (error) {
      if (!mountedRef.current || reqGen !== contextGenRef.current) return;
      setIpcError(formatAudio3dIpcError(error));
    } finally {
      if (ipcReqTokenRef.current === reqToken && reqGen === contextGenRef.current) {
        ipcBusyRef.current = null;
      }
    }
  };

  const handleRunAudioDspExport = async () => {
    if (ipcBusyRef.current !== null) return;
    const reqGen = contextGenRef.current;
    const reqToken = ++ipcReqTokenRef.current;
    ipcBusyRef.current = "export";
    let inputPath = ipcInputPath.trim();
    let outputPath = ipcOutputPath.trim();

    try {
      if (!inputPath && resolvedIpcBridge.pickOpenFilePath) {
        const pickedIn = await resolvedIpcBridge.pickOpenFilePath({
          title: "DSP を適用する入力音声ファイルを選択",
          filters: [
            {
              name: "Audio / Media",
              extensions: ["wav", "mp3", "m4a", "flac", "aac", "ogg", "mp4", "mov"],
            },
          ],
        });
        if (!mountedRef.current || reqGen !== contextGenRef.current) return;
        if (!pickedIn) return;
        inputPath = pickedIn;
        setIpcInputPath(pickedIn);
      }
      if (!outputPath && resolvedIpcBridge.pickSaveFilePath) {
        const pickedOut = await resolvedIpcBridge.pickSaveFilePath({
          title: "DSP 適用後の書き出し先を選択",
          defaultName: "fairlight_dsp_output.wav",
          filters: [{ name: "Audio", extensions: ["wav", "flac", "mp3", "m4a"] }],
        });
        if (!mountedRef.current || reqGen !== contextGenRef.current) return;
        if (!pickedOut) return;
        outputPath = pickedOut;
        setIpcOutputPath(pickedOut);
      }

      if (!mountedRef.current || reqGen !== contextGenRef.current) return;
      setIpcError(null);
      setIpcBusyAction("export");
      const result = await runFairlightDspExportWorkflow({
        bridge: resolvedIpcBridge,
        chain: chainRef.current,
        inputPath,
        outputPath,
      });
      if (!mountedRef.current || reqGen !== contextGenRef.current) return;
      setIpcMeasuredMetrics(result.metrics);
      const bars = spectrumAnalysisToFairlightBars(result.metrics);
      if (bars.length > 0) {
        setLiveSpectrumBars(bars);
      }
      const rmsLabel =
        result.metrics.rmsDb !== null ? `${result.metrics.rmsDb.toFixed(1)} dB` : "-∞ dB";
      const peakLabel =
        result.metrics.peakDb !== null ? `${result.metrics.peakDb.toFixed(1)} dB` : "-∞ dB";
      setIpcResultSummary(
        `書き出し完了: ${result.outputPath}（適用段数 ${result.activeStageCount} / RMS ${rmsLabel} / Peak ${peakLabel}）`,
      );
    } catch (error) {
      if (!mountedRef.current || reqGen !== contextGenRef.current) return;
      setIpcError(formatAudio3dIpcError(error));
    } finally {
      if (ipcReqTokenRef.current === reqToken) {
        ipcBusyRef.current = null;
        if (mountedRef.current && reqGen === contextGenRef.current) {
          setIpcBusyAction(null);
        }
      }
    }
  };

  const handleRunSpectrumMeasure = async () => {
    if (ipcBusyRef.current !== null) return;
    const reqGen = contextGenRef.current;
    const reqToken = ++ipcReqTokenRef.current;
    ipcBusyRef.current = "measure";
    let inputPath = ipcInputPath.trim();

    try {
      if (!inputPath && resolvedIpcBridge.pickOpenFilePath) {
        const pickedIn = await resolvedIpcBridge.pickOpenFilePath({
          title: "FFT スペクトラムを計測する音声ファイルを選択",
          filters: [
            {
              name: "Audio / Media",
              extensions: ["wav", "mp3", "m4a", "flac", "aac", "ogg", "mp4", "mov"],
            },
          ],
        });
        if (!mountedRef.current || reqGen !== contextGenRef.current) return;
        if (!pickedIn) return;
        inputPath = pickedIn;
        setIpcInputPath(pickedIn);
      }

      if (!mountedRef.current || reqGen !== contextGenRef.current) return;
      setIpcError(null);
      setIpcBusyAction("measure");
      const { analysis, spectrumBars: measuredBars } = await runFairlightSpectrumMeasureWorkflow({
        bridge: resolvedIpcBridge,
        chain: chainRef.current,
        inputPath,
      });
      if (!mountedRef.current || reqGen !== contextGenRef.current) return;
      setIpcMeasuredMetrics(analysis);
      if (measuredBars.length > 0) {
        setLiveSpectrumBars(measuredBars);
      }
      const rmsLabel = analysis.rmsDb !== null ? `${analysis.rmsDb.toFixed(1)} dB` : "-∞ dB";
      const peakLabel = analysis.peakDb !== null ? `${analysis.peakDb.toFixed(1)} dB` : "-∞ dB";
      const domLabel =
        analysis.dominantFrequencyHz !== null
          ? ` / 主成分 ${Math.round(analysis.dominantFrequencyHz)} Hz`
          : "";
      setIpcResultSummary(
        `実測スペクトラム取得完了（${analysis.sampleRateHz} Hz · ${analysis.channels}ch · RMS ${rmsLabel} · Peak ${peakLabel}${domLabel}）`,
      );
    } catch (error) {
      if (!mountedRef.current || reqGen !== contextGenRef.current) return;
      setIpcError(formatAudio3dIpcError(error));
    } finally {
      if (ipcReqTokenRef.current === reqToken) {
        ipcBusyRef.current = null;
        if (mountedRef.current && reqGen === contextGenRef.current) {
          setIpcBusyAction(null);
        }
      }
    }
  };

  const effectiveEqChain = draftEqChain ?? chain;
  const selectedBand: EqBandConfig =
    effectiveEqChain.eq.bands[selectedBandIndex] ?? effectiveEqChain.eq.bands[0];
  const chainBypassed = !chain.enabled;
  const eqBypassed = chainBypassed || !effectiveEqChain.eq.enabled;

  // Combined 6-band EQ response + selected band highlight curve
  const combinedEqSamples = useMemo(
    () =>
      evaluateCombinedEqResponse(effectiveEqChain.eq.bands, EQ_SAMPLE_FREQUENCIES, {
        eqEnabled: effectiveEqChain.eq.enabled,
        chainEnabled: effectiveEqChain.enabled,
        sampleRateHz: effectiveEqChain.sampleRateHz,
      }),
    [
      effectiveEqChain.enabled,
      effectiveEqChain.eq.bands,
      effectiveEqChain.eq.enabled,
      effectiveEqChain.sampleRateHz,
    ],
  );

  const combinedEqPaths = useMemo(
    () =>
      buildEqResponseSvgPaths(combinedEqSamples, EQ_SVG_WIDTH, EQ_SVG_HEIGHT, {
        padLeft: EQ_PAD_LEFT,
        padRight: EQ_PAD_RIGHT,
        padTop: EQ_PAD_TOP,
        padBottom: EQ_PAD_BOTTOM,
      }),
    [combinedEqSamples],
  );

  const selectedBandSamples = useMemo(
    () =>
      evaluateCombinedEqResponse([selectedBand], EQ_SAMPLE_FREQUENCIES, {
        eqEnabled: effectiveEqChain.eq.enabled,
        chainEnabled: effectiveEqChain.enabled,
        sampleRateHz: effectiveEqChain.sampleRateHz,
      }),
    [
      effectiveEqChain.enabled,
      effectiveEqChain.eq.enabled,
      effectiveEqChain.sampleRateHz,
      selectedBand,
    ],
  );

  const selectedBandPaths = useMemo(
    () =>
      buildEqResponseSvgPaths(selectedBandSamples, EQ_SVG_WIDTH, EQ_SVG_HEIGHT, {
        padLeft: EQ_PAD_LEFT,
        padRight: EQ_PAD_RIGHT,
        padTop: EQ_PAD_TOP,
        padBottom: EQ_PAD_BOTTOM,
      }),
    [selectedBandSamples],
  );

  // Compressor transfer curve + operating point + live VU/LUFS telemetry
  const compressorCurve = useMemo(
    () =>
      buildCompressorTransferCurve(
        chain.dynamics.compressor,
        chain.dynamics.limiter,
        chain.enabled,
      ),
    [chain.dynamics.compressor, chain.dynamics.limiter, chain.enabled],
  );

  const compressorPath = useMemo(
    () => buildCompressorTransferSvgPath(compressorCurve, COMP_SVG_SIZE, -60, 0, COMP_SVG_PAD),
    [compressorCurve],
  );

  const hasExplicitInputLevel =
    inputLevelDb !== undefined && Number.isFinite(inputLevelDb) && inputLevelDb > -90;
  const hasLivePreviewSignal =
    isPreviewPlaying &&
    liveMeter !== null &&
    Number.isFinite(liveMeter.rmsDb) &&
    liveMeter.rmsDb > -90;
  const isMeterActive = hasLivePreviewSignal || (!isPreviewPlaying && hasExplicitInputLevel);
  const operatingInputDb =
    hasLivePreviewSignal && liveMeter
      ? liveMeter.rmsDb
      : !isPreviewPlaying && hasExplicitInputLevel && inputLevelDb !== undefined
        ? inputLevelDb
        : -60;

  const operatingPoint = useMemo(
    () =>
      evaluateCompressorTransferDb(
        operatingInputDb,
        chain.dynamics.compressor,
        chain.dynamics.limiter,
        chain.enabled,
      ),
    [chain.dynamics.compressor, chain.dynamics.limiter, chain.enabled, operatingInputDb],
  );

  const estimatedTelemetry = useMemo(
    () =>
      hasExplicitInputLevel && inputLevelDb !== undefined
        ? estimateFairlightTelemetry(inputLevelDb, chain)
        : {
            momentaryLufs: -96,
            shortTermLufs: -96,
            integratedLufs: -96,
            truePeakDb: -96,
            gainReductionDb: 0,
            vuRatioLeft: 0,
            vuRatioRight: 0,
            clipping: false,
          },
    [chain, hasExplicitInputLevel, inputLevelDb],
  );

  const telemetry = useMemo(() => {
    if (isPreviewPlaying) {
      if (!hasLivePreviewSignal || !liveMeter) {
        return {
          momentaryLufs: -96,
          shortTermLufs: -96,
          integratedLufs: -96,
          truePeakDb: -96,
          gainReductionDb: 0,
          vuRatioLeft: 0,
          vuRatioRight: 0,
          clipping: false,
        };
      }
      return {
        momentaryLufs: Number((liveMeter.rmsDb - 0.6).toFixed(1)),
        shortTermLufs: Number((liveMeter.rmsDb - 0.8).toFixed(1)),
        integratedLufs: Number((liveMeter.rmsDb - 0.6).toFixed(1)),
        truePeakDb: liveMeter.peakDb,
        gainReductionDb: liveMeter.gainReductionDb,
        vuRatioLeft: liveMeter.vuRatio,
        vuRatioRight: clampFinite(liveMeter.vuRatio * 0.96, 0, 1, 0),
        clipping: liveMeter.clipping,
      };
    }
    return estimatedTelemetry;
  }, [estimatedTelemetry, hasLivePreviewSignal, isPreviewPlaying, liveMeter]);

  const spectrumBars = liveSpectrumBars;

  const grMeterRatio = gainReductionToMeterRatio(telemetry.gainReductionDb, 24);

  // Sync mixer playback state and per-track input RMS levels (strictly silent/unlit when stopped)
  const effectiveMixerIsPlaying = Boolean(isPlaying || isPreviewPlaying);
  const resolvedMixerInputLevels = useMemo(
    () =>
      resolveFairlightMixerInputLevels({
        isPlaying,
        isPreviewPlaying,
        previewSourceId,
        liveMeter,
        inputLevelDb,
        trackInputLevelsDb,
        tracks: resolvedMixerState.tracks,
        selectedStripId: effectiveSelectedMixerStripId,
      }),
    [
      effectiveSelectedMixerStripId,
      inputLevelDb,
      isPlaying,
      isPreviewPlaying,
      liveMeter,
      previewSourceId,
      resolvedMixerState.tracks,
      trackInputLevelsDb,
    ],
  );

  const mixerHeaderEvaluation = useMemo(
    () =>
      activeView === "mixer"
        ? evaluateFairlightMixer(resolvedMixerState, {
            isPlaying: effectiveMixerIsPlaying,
            trackInputLevelsDb: resolvedMixerInputLevels,
          })
        : null,
    [activeView, effectiveMixerIsPlaying, resolvedMixerInputLevels, resolvedMixerState],
  );

  const headerMeterActive =
    activeView === "mixer"
      ? Boolean(
          mixerHeaderEvaluation &&
            effectiveMixerIsPlaying &&
            !mixerHeaderEvaluation.buses.master.telemetry.silent,
        )
      : isMeterActive;
  const headerTelemetry =
    activeView === "mixer" && mixerHeaderEvaluation
      ? {
          integratedLufs: mixerHeaderEvaluation.buses.master.telemetry.integratedLufs,
          truePeakDb: mixerHeaderEvaluation.buses.master.telemetry.truePeakDb,
          gainReductionDb: mixerHeaderEvaluation.ducking.gainReductionDb,
          vuRatioLeft: mixerHeaderEvaluation.buses.master.telemetry.vuRatioLeft,
          vuRatioRight: mixerHeaderEvaluation.buses.master.telemetry.vuRatioRight,
          clipping: mixerHeaderEvaluation.buses.master.telemetry.clipping,
        }
      : telemetry;

  const effectiveDurationMs = resolveAutomationDurationMs(durationMs);

  const effectiveVolumeAutomationPoints = useMemo(
    () =>
      controlledVolumeAutomationPoints ??
      automationLaneToPoints(chain.volumeAutomation, effectiveDurationMs),
    [chain.volumeAutomation, controlledVolumeAutomationPoints, effectiveDurationMs],
  );

  const handleVolumeAutomationEnvelopeChange = (
    nextPoints: AudioAutomationPoint[],
    enabled: boolean,
    meta?: { immediate?: boolean },
  ) => {
    if (onVolumeAutomationPointsChange) {
      onVolumeAutomationPointsChange(nextPoints, enabled, meta);
    } else {
      commitChain(
        {
          ...chain,
          activePresetId: null,
          volumeAutomation: pointsToAutomationLane(nextPoints, enabled),
        },
        meta,
      );
    }
  };

  const updateSelectedBand = (
    patch: Partial<Pick<EqBandConfig, "enabled" | "filterType" | "frequencyHz" | "gainDb" | "q">>,
    meta?: { immediate?: boolean },
  ) => {
    if (chainBypassed) return;
    const next = applyInteractiveEqBandEdit(chain, selectedBandIndex, patch);
    if (!haveEqBandsWithTypeChanged(chain, next)) return;
    commitChain(next, meta);
  };

  const commitQDraft = () => {
    const raw = qDraftTextRef.current;
    if (raw === null) return;
    updateQDraftText(null);
    if (chainBypassed) return;
    const normalized = normalizeNumericDraftText(raw);
    if (normalized.length === 0) return;
    const parsed = Number.parseFloat(normalized);
    if (!Number.isFinite(parsed)) return;
    updateSelectedBand({ q: parsed, enabled: true }, { immediate: true });
  };

  const handleSaveCustomPreset = () => {
    const targetKey = selectedTargetId?.trim() || "master";
    fairlightStudioActions.setAudioChain(projectId, targetKey, chain);
    const res = fairlightStudioActions.saveCustomDspPreset(projectId, customPresetName, targetKey);
    setAudioOpsMessage({ text: res.message, tone: res.saved ? "ok" : "error" });
    if (res.saved && res.preset) {
      setSelectedCustomPresetId(res.preset.id);
      setCustomPresetName("");
    }
  };

  const clearEqAbortListeners = () => {
    const cleanup = eqAbortCleanupRef.current;
    eqAbortCleanupRef.current = null;
    cleanup?.();
  };

  const clearEqWindowListeners = () => {
    const cleanup = eqWindowCleanupRef.current;
    eqWindowCleanupRef.current = null;
    cleanup?.();
  };

  const cancelEqBandDrag = () => {
    const active = draggingBandRef.current;
    if (!active) return;
    draggingBandRef.current = null;
    clearEqAbortListeners();
    clearEqWindowListeners();
    setDraftEqChain(null);
    releasePointerCaptureSafely(eqSvgRef.current, active.pointerId);
  };
  const cancelEqBandDragRef = useRef(cancelEqBandDrag);
  cancelEqBandDragRef.current = cancelEqBandDrag;

  useEffect(() => () => cancelEqBandDragRef.current(), []);

  const showEq = activeSection === "all" || activeSection === "eq";

  // Cancel active EQ drag on bypass, view/section switch, or external chain replacement
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional cancel on context/view/chain transitions
  useEffect(() => {
    cancelEqBandDragRef.current();
  }, [chainBypassed, activeView, showEq, chain]);

  const applyEqPointerMove = (pointerId: number, clientX: number, clientY: number) => {
    const active = draggingBandRef.current;
    if (!active || !eqSvgRef.current) return;
    if (chainBypassedRef.current) {
      cancelEqBandDragRef.current();
      return;
    }
    if (!matchesActivePointerId(active.pointerId, pointerId)) return;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const band = active.latestChain.eq.bands[active.bandIndex];
    if (!band) return;
    const rect = eqSvgRef.current.getBoundingClientRect();
    if (
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      return;
    }
    const coords = computeEqBandFromPointer(clientX, clientY, rect, band.filterType);
    const nextChain = applyInteractiveEqBandEdit(active.latestChain, active.bandIndex, {
      enabled: true,
      frequencyHz: coords.frequencyHz,
      gainDb: coords.gainDb,
    });
    active.latestChain = nextChain;
    setDraftEqChain(nextChain);
  };

  const finishEqPointerDrag = (pointerId: number) => {
    const active = draggingBandRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, pointerId)) return;
    draggingBandRef.current = null;
    clearEqAbortListeners();
    clearEqWindowListeners();
    setDraftEqChain(null);
    releasePointerCaptureSafely(eqSvgRef.current, active.pointerId);
    if (haveEqBandsWithTypeChanged(active.startChain, active.latestChain)) {
      commitChain(active.latestChain, { immediate: true });
    }
  };

  const handleBandPointerDown = (e: ReactPointerEvent<SVGGElement>, bandIndex: number) => {
    if (e.button !== 0 || e.isPrimary === false || chainBypassed || draggingBandRef.current) return;
    e.stopPropagation();
    setSelectedBandIndex(bandIndex);
    draggingBandRef.current = {
      pointerId: e.pointerId,
      bandIndex,
      startChain: chain,
      latestChain: chain,
    };
    setDraftEqChain(chain);
    const captured = trySetPointerCapture(eqSvgRef.current, e.pointerId);
    eqAbortCleanupRef.current = attachActiveDragAbortListeners({
      onCancel: () => cancelEqBandDragRef.current(),
    });
    clearEqWindowListeners();
    if (typeof window !== "undefined") {
      const onWinMove = (ev: PointerEvent) => {
        applyEqPointerMove(ev.pointerId, ev.clientX, ev.clientY);
      };
      const onWinUp = (ev: PointerEvent) => {
        finishEqPointerDrag(ev.pointerId);
      };
      const onWinCancel = (ev: PointerEvent) => {
        const active = draggingBandRef.current;
        if (active && matchesActivePointerId(active.pointerId, ev.pointerId)) {
          cancelEqBandDragRef.current();
        }
      };
      if (!captured) {
        window.addEventListener("pointermove", onWinMove);
      }
      window.addEventListener("pointerup", onWinUp);
      window.addEventListener("pointercancel", onWinCancel);
      eqWindowCleanupRef.current = () => {
        if (!captured) {
          window.removeEventListener("pointermove", onWinMove);
        }
        window.removeEventListener("pointerup", onWinUp);
        window.removeEventListener("pointercancel", onWinCancel);
      };
    }
  };

  const handleEqSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    applyEqPointerMove(e.pointerId, e.clientX, e.clientY);
  };

  const handleEqSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    finishEqPointerDrag(e.pointerId);
  };

  const handleEqSvgPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    const active = draggingBandRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) return;
    cancelEqBandDrag();
  };

  const handleEqWheel = (e: ReactWheelEvent<SVGSVGElement>, targetBandIdx?: number) => {
    if (chainBypassed) return;
    if (!Number.isFinite(e.deltaY) || e.deltaY === 0) return;
    e.preventDefault();
    const idx = targetBandIdx ?? selectedBandIndex;
    const band = chain.eq.bands[idx];
    if (!band) return;
    const nextQ = adjustEqBandQByWheel(band.q, e.deltaY);
    const next = applyInteractiveEqBandEdit(chain, idx, { enabled: true, q: nextQ });
    if (!haveEqBandsWithTypeChanged(chain, next)) return;
    commitChain(next);
  };

  const handleResetAll = () => {
    cancelEqBandDragRef.current();
    setInternalMasteringPresetId(null);
    setInternalMasteringAb(createInitialMasteringAbState());
    setInternalLastNormalizeDeltaDb(null);
    setInternalLastNormalizeCeilingLimited(false);
    commitChain(resetFairlightChain(), { immediate: true });
    commitCrossfade(createDefaultFairlightCrossfade(), { immediate: true });
    setSelectedBandIndex(3);
  };

  const handleSelectReverbRoom = (roomId: ReverbRoomPresetId) => {
    const preset = REVERB_ROOM_PRESETS.find((r) => r.id === roomId);
    if (!preset) return;
    const rev = chain.spatial.reverb;
    const backendPreset = roomPresetToBackendReverbPreset(preset.id);
    if (
      rev.enabled &&
      rev.roomPreset === preset.id &&
      resolveBackendReverbPreset(rev) === backendPreset &&
      Math.abs(rev.roomSize - preset.roomSize) < 1e-6 &&
      Math.abs(rev.decaySec - preset.decaySec) < 1e-6 &&
      Math.abs(rev.preDelayMs - preset.preDelayMs) < 1e-6 &&
      Math.abs(rev.damping - preset.damping) < 1e-6
    ) {
      return;
    }
    commitChain(
      {
        ...chain,
        activePresetId: null,
        spatial: {
          ...chain.spatial,
          reverb: {
            ...rev,
            enabled: true,
            backendPreset,
            roomPreset: preset.id,
            roomSize: preset.roomSize,
            decaySec: preset.decaySec,
            preDelayMs: preset.preDelayMs,
            damping: preset.damping,
          },
        },
      },
      { immediate: true },
    );
  };

  const handlePanelEscapeKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.key !== "Escape" || isImeComposingKeyEvent(e)) return;
    if (draggingBandRef.current) return;
    if (isEditableAudioShortcutTarget(e.target)) {
      if (e.target instanceof HTMLElement && typeof e.target.blur === "function") {
        e.preventDefault();
        e.stopPropagation();
        e.target.blur();
      }
      return;
    }
    if (activeView === "dsp" && effectiveIpcDrawerOpen && ipcBusyRef.current === null) {
      e.preventDefault();
      e.stopPropagation();
      closeIpcDrawer();
    }
  };

  const showDynamics = activeSection === "all" || activeSection === "dynamics";
  const showFx = activeSection === "all" || activeSection === "fx";
  const showPitchAuto = activeSection === "all" || activeSection === "pitch_auto";

  const opSvgX =
    COMP_SVG_PAD +
    ((clampFinite(operatingPoint.inputDb, -60, 0, -60) + 60) / 60) *
      (COMP_SVG_SIZE - COMP_SVG_PAD * 2);
  const opSvgY =
    COMP_SVG_PAD +
    ((0 - clampFinite(operatingPoint.outputDb, -60, 0, -60)) / 60) *
      (COMP_SVG_SIZE - COMP_SVG_PAD * 2);
  const threshSvgPos =
    COMP_SVG_PAD +
    ((clampFinite(chain.dynamics.compressor.thresholdDb, -60, 0, -18) + 60) / 60) *
      (COMP_SVG_SIZE - COMP_SVG_PAD * 2);
  const ceilingSvgY =
    COMP_SVG_PAD +
    ((0 - clampFinite(chain.dynamics.limiter.ceilingDb, -60, 0, -1)) / 60) *
      (COMP_SVG_SIZE - COMP_SVG_PAD * 2);

  return (
    <section
      aria-label="Fairlight 音響 DSP スタジオラック"
      data-testid="fairlight-rack-panel"
      data-active-view={activeView}
      data-chain-bypassed={chainBypassed ? "true" : "false"}
      data-active-preset={chain.activePresetId ?? activeMasteringPresetId ?? ""}
      onKeyDown={handlePanelEscapeKeyDown}
      className={`flex min-h-0 flex-col overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${
        compact ? "text-[11px]" : "text-[12px]"
      } ${className}`}
    >
      {/* Crisp 2-Row DaVinci Fairlight Studio Header */}
      <div
        data-testid="fairlight-studio-header"
        data-header-rows="2"
        className="flex shrink-0 flex-col border-b border-[var(--border-default)] bg-[var(--bg-surface)]"
      >
        {/* Row 1: Studio Identity · Target Selector · DSP/Mixer Switcher · Live Telemetry · Global Actions */}
        <header
          data-testid="fairlight-header-row-1"
          className="flex min-h-[34px] flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--border-subtle)] px-2.5 py-1"
        >
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 sm:gap-2">
            <AudioWaveform className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
            <span className="shrink-0 text-[11px] font-semibold tracking-[0.05em] text-[var(--text-primary)]">
              FAIRLIGHT DSP
            </span>

            {targetOptions && targetOptions.length > 0 && onSelectTargetId ? (
              <select
                data-testid="audio-studio-target-select"
                aria-label="Fairlight 編集対象トラック・クリップ"
                value={selectedTargetId ?? targetOptions[0]?.id ?? ""}
                onChange={(e) => onSelectTargetId(e.target.value)}
                className="h-[22px] min-w-0 max-w-full truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] sm:max-w-[200px]"
              >
                {targetOptions.map((target) => (
                  <option key={target.id} value={target.id}>
                    {target.label}
                  </option>
                ))}
              </select>
            ) : (
              <span className="min-w-0 max-w-full truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] sm:max-w-[200px]">
                {targetLabel}
              </span>
            )}

            <div
              role="tablist"
              aria-label="Fairlight ビュー切替"
              data-testid="fairlight-view-switcher"
              className="flex max-w-full flex-wrap items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5"
            >
              {FAIRLIGHT_WORKSPACE_VIEWS.map((viewTab) => {
                const active = activeView === viewTab.id;
                const Icon = viewTab.id === "dsp" ? Sliders : SlidersVertical;
                return (
                  <button
                    key={viewTab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`fairlight-view-tab-${viewTab.id}`}
                    data-fairlight-view={viewTab.id}
                    title={viewTab.description}
                    onClick={() => handleSelectView(viewTab.id)}
                    className={`flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                      active
                        ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Icon className="h-3 w-3 shrink-0" />
                    <span>{viewTab.label}</span>
                  </button>
                );
              })}
            </div>

            {chainBypassed && (
              <span
                data-testid="fairlight-bypass-badge"
                className="shrink-0 rounded-[2px] bg-[var(--status-warn)]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-warn)]"
              >
                バイパス中
              </span>
            )}
          </div>

          {/* Right: Sample Rate + Live Telemetry Readout + Global Bypass / Reset / Advanced Drawer Toggle */}
          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            {sampleRateLabel && (
              <span
                title={mixPresetLabel ? `ミックス: ${mixPresetLabel}` : undefined}
                className="hidden shrink-0 font-timecode text-[10px] text-[var(--text-muted)] lg:inline"
              >
                {sampleRateLabel}
              </span>
            )}

            <div
              data-testid="fairlight-telemetry-bar"
              data-meter-active={headerMeterActive ? "true" : "false"}
              className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 font-timecode text-[10px]"
            >
              <span className="text-[var(--text-muted)]">
                LUFS{" "}
                <strong
                  data-testid="fairlight-lufs-readout"
                  className={`font-semibold ${
                    headerMeterActive ? "text-[var(--status-ok)]" : "text-[var(--text-muted)]"
                  }`}
                >
                  {headerMeterActive ? headerTelemetry.integratedLufs.toFixed(1) : "-∞"}
                </strong>
              </span>
              <span className="text-[var(--text-muted)]">
                TP{" "}
                <strong
                  data-testid="fairlight-tp-readout"
                  className={`font-semibold ${
                    !headerMeterActive
                      ? "text-[var(--text-muted)]"
                      : headerTelemetry.clipping
                        ? "text-[var(--status-danger)]"
                        : "text-[var(--text-primary)]"
                  }`}
                >
                  {headerMeterActive ? formatSignedDb(headerTelemetry.truePeakDb) : "-∞ dB"}
                </strong>
              </span>
              <span className="text-[var(--text-muted)]">
                GR{" "}
                <strong
                  className={`font-semibold ${
                    headerMeterActive && headerTelemetry.gainReductionDb > 0.2
                      ? "text-[var(--status-warn)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  -{headerTelemetry.gainReductionDb.toFixed(1)} dB
                </strong>
              </span>
              <div className="flex w-9 flex-col gap-[2px]" aria-hidden="true">
                <div className="h-[3px] w-full overflow-hidden rounded-[1px] bg-[var(--meter-track-bg)]">
                  <div
                    data-testid="fairlight-vu-left"
                    className={
                      headerMeterActive ? "h-full bg-[var(--status-ok)]" : "h-full bg-transparent"
                    }
                    style={{ width: `${Math.round(headerTelemetry.vuRatioLeft * 100)}%` }}
                  />
                </div>
                <div className="h-[3px] w-full overflow-hidden rounded-[1px] bg-[var(--meter-track-bg)]">
                  <div
                    data-testid="fairlight-vu-right"
                    className={
                      headerMeterActive ? "h-full bg-[var(--status-ok)]" : "h-full bg-transparent"
                    }
                    style={{ width: `${Math.round(headerTelemetry.vuRatioRight * 100)}%` }}
                  />
                </div>
              </div>
            </div>

            {activeView === "dsp" && (
              <>
                <button
                  type="button"
                  data-testid="fairlight-global-bypass"
                  aria-label="DSP チェーン全体バイパス"
                  aria-pressed={chainBypassed}
                  onClick={() =>
                    commitChain({ ...chain, enabled: !chain.enabled }, { immediate: true })
                  }
                  className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                    chainBypassed
                      ? "bg-[var(--status-warn)] text-[var(--status-warn-on-solid)]"
                      : "border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Power className="h-3 w-3 shrink-0" />
                  <span>{chainBypassed ? "バイパス中" : "全体バイパス"}</span>
                </button>

                <button
                  type="button"
                  data-testid="fairlight-global-reset"
                  aria-label="DSP 設定をすべてリセット"
                  onClick={handleResetAll}
                  className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="h-3 w-3 shrink-0" />
                  <span>リセット</span>
                </button>

                <button
                  type="button"
                  data-testid="fairlight-advanced-drawer-toggle"
                  aria-label="外部音声ファイル書き出し・計測の詳細パネルを開閉"
                  aria-expanded={effectiveIpcDrawerOpen}
                  aria-controls="fairlight-advanced-ipc-drawer"
                  onClick={handleToggleIpcDrawer}
                  className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
                    effectiveIpcDrawerOpen
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--accent-focus)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Download className="h-3 w-3" />
                  <span>外部出力</span>
                  {effectiveIpcDrawerOpen ? (
                    <ChevronUp className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                </button>
              </>
            )}
          </div>
        </header>

        {/* Row 2: Unified Preview Transport + Active Mastering Status + Rack Section Switcher */}
        <div
          data-testid="fairlight-header-row-2"
          className="flex min-h-[32px] flex-wrap items-center justify-between gap-x-2 gap-y-1 bg-[var(--bg-subbar)] px-2.5 py-1"
        >
          {/* Compact Real-Time Web Audio Preview Group */}
          <div
            data-testid="fairlight-preview-bar"
            data-preview-playing={isPreviewPlaying ? "true" : "false"}
            data-ab-bypass={effectiveMasteringAbMode === "original" ? "true" : "false"}
            className="flex min-w-0 max-w-full flex-wrap items-center gap-1"
          >
            <button
              type="button"
              data-testid="fairlight-preview-toggle"
              aria-label={isPreviewPlaying ? "リアルタイム試聴を停止" : "リアルタイム試聴を再生"}
              aria-pressed={isPreviewPlaying}
              onClick={handleTogglePreviewPlayback}
              className={`flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                isPreviewPlaying
                  ? "bg-[var(--status-ok)] text-[var(--status-ok-on-solid)]"
                  : "bg-[var(--accent-focus)] text-[var(--accent-on-solid)] hover:brightness-110"
              }`}
            >
              {isPreviewPlaying ? (
                <>
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>試聴停止</span>
                </>
              ) : (
                <>
                  <Play className="h-2.5 w-2.5 fill-current" />
                  <span>試聴再生</span>
                </>
              )}
            </button>

            <fieldset
              className="m-0 flex min-w-0 max-w-full flex-wrap items-center gap-0.5 border-0 p-0"
              aria-label="試聴テスト音源選択"
            >
              {FAIRLIGHT_PREVIEW_SOURCES.map((source) => {
                const active = previewSourceId === source.id;
                return (
                  <button
                    key={source.id}
                    type="button"
                    data-preview-source={source.id}
                    aria-pressed={active}
                    title={source.description}
                    onClick={() => handleSelectPreviewSource(source.id)}
                    className={`h-[20px] whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium transition-colors ${
                      active
                        ? "bg-[var(--bg-active)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]/70"
                        : "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {source.label}
                  </button>
                );
              })}
            </fieldset>

            <div
              data-testid="fairlight-preview-status"
              className="flex min-h-[20px] max-w-full items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 font-timecode text-[10px] text-[var(--text-secondary)]"
            >
              <Volume2
                className={`h-2.5 w-2.5 shrink-0 ${
                  isPreviewPlaying ? "text-[var(--status-ok)]" : "text-[var(--text-muted)]"
                }`}
              />
              {previewError ? (
                <span role="alert" className="text-[var(--status-danger)]">
                  {previewError}
                </span>
              ) : isPreviewPlaying && liveMeter ? (
                <span className="whitespace-nowrap">
                  PK {formatSignedDb(liveMeter.peakDb)} · RMS {formatSignedDb(liveMeter.rmsDb)}
                </span>
              ) : (
                <span className="whitespace-nowrap">
                  {effectiveMasteringAbMode === "original" ? "原音(B)待機" : "FFT待機"}
                </span>
              )}
            </div>
          </div>

          {/* Bound Clip Live-Sync Status Pill Badge */}
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 sm:gap-2">
            <span
              data-testid="fairlight-clip-sync-badge"
              data-sync-mode={boundClipSyncStatus?.mode ?? "local"}
              data-bound-clip-id={boundClipSyncStatus?.clipId ?? ""}
              title={
                boundClipSyncStatus?.clipName
                  ? `対象クリップ: ${boundClipSyncStatus.clipName}${boundClipSyncStatus.trackName ? ` (${boundClipSyncStatus.trackName})` : ""} · 作品へ自動同期`
                  : "タイムラインに音声クリップが未配置のためローカル試聴モードです"
              }
              className={`inline-flex h-[20px] min-w-0 max-w-full items-center gap-1.5 rounded-[2px] border px-2 text-[10px] font-medium sm:max-w-[300px] ${
                boundClipSyncStatus?.clipName
                  ? "border-[var(--status-ok)]/40 bg-[var(--status-ok)]/10 text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-subbar)] text-[var(--text-muted)]"
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  boundClipSyncStatus?.mode === "syncing"
                    ? "bg-[var(--status-warn)]"
                    : boundClipSyncStatus?.clipName
                      ? "bg-[var(--status-ok)]"
                      : "bg-[var(--text-muted)]/50"
                }`}
              />
              <span className="truncate whitespace-nowrap">
                {boundClipSyncStatus?.clipName
                  ? `対象クリップ: ${boundClipSyncStatus.clipName} · ${
                      boundClipSyncStatus.mode === "syncing" ? "作品へ同期中" : "作品へ自動同期"
                    }`
                  : "クリップ未配置（ローカル試聴）"}
              </span>
            </span>

            {activeView === "dsp" && (
              <>
                {activeMasteringPresetId && (
                  <span
                    data-testid="fairlight-header-active-preset"
                    className="hidden truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] xl:inline"
                  >
                    適用中: {getMasteringPreset(activeMasteringPresetId).labelJa}
                  </span>
                )}

                {/* Compact Rack Section Tabs */}
                <div
                  role="tablist"
                  aria-label="Fairlight ラック表示切替"
                  className="flex max-w-full flex-wrap items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5"
                >
                  {RACK_SECTION_TABS.map((tab) => {
                    const active = activeSection === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-rack-tab={tab.id}
                        onClick={() => handleSelectSection(tab.id)}
                        className={`h-[18px] whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium ${
                          active
                            ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Compact Audio Ops Bar: Undo/Redo, DSP Copy/Paste, Custom DSP Presets */}
      {activeView === "dsp" && (
        <div
          data-testid="fairlight-audio-ops-bar"
          className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1 text-[10px]"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                data-testid="fairlight-rack-undo-btn"
                disabled={!historyStatus.canUndo}
                title={
                  historyStatus.lastUndoLabel
                    ? `元に戻す: ${historyStatus.lastUndoLabel} (Ctrl/Cmd+Z)`
                    : "元に戻す (Ctrl/Cmd+Z)"
                }
                aria-label="音声スタジオの操作を元に戻す"
                onClick={() => {
                  if (fairlightStudioActions.undo(projectId)) {
                    setAudioOpsMessage({ text: "直前の操作を元に戻しました", tone: "ok" });
                  }
                }}
                className="border border-transparent flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-2.5 w-2.5 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="fairlight-rack-redo-btn"
                disabled={!historyStatus.canRedo}
                title={
                  historyStatus.lastRedoLabel
                    ? `やり直す: ${historyStatus.lastRedoLabel} (Ctrl/Cmd+Shift+Z)`
                    : "やり直す (Ctrl/Cmd+Shift+Z)"
                }
                aria-label="音声スタジオの操作をやり直す"
                onClick={() => {
                  if (fairlightStudioActions.redo(projectId)) {
                    setAudioOpsMessage({ text: "操作をやり直しました", tone: "ok" });
                  }
                }}
                className="border border-transparent flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-2.5 w-2.5 shrink-0" />
                <span>やり直す</span>
              </button>
            </div>

            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="fairlight-dsp-copy-btn"
                onClick={() => {
                  const targetKey = selectedTargetId?.trim() || "master";
                  fairlightStudioActions.setAudioChain(projectId, targetKey, chain);
                  fairlightStudioActions.copyDspChain(projectId, targetKey);
                  setAudioOpsMessage({
                    text: `「${targetLabel ?? targetKey}」の DSP 設定をコピーしました`,
                    tone: "ok",
                  });
                }}
                className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
                <span>DSP コピー</span>
              </button>
              <button
                type="button"
                data-testid="fairlight-dsp-paste-btn"
                disabled={
                  !dspClipboardStatus.hasClipboard ||
                  dspClipboardStatus.sourceTargetId === (selectedTargetId?.trim() || "master")
                }
                title={
                  dspClipboardStatus.hasClipboard
                    ? `${dspClipboardStatus.sourceLabel ?? "コピー元"} の DSP 設定を貼り付け`
                    : "先に別のトラック/バスから DSP 設定をコピーしてください"
                }
                onClick={() => {
                  const targetKey = selectedTargetId?.trim() || "master";
                  const res = fairlightStudioActions.pasteDspChain(projectId, targetKey);
                  if (res.applied) {
                    setAudioOpsMessage({
                      text: `「${dspClipboardStatus.sourceLabel ?? "コピー元"}」の DSP 設定を貼り付けました`,
                      tone: "ok",
                    });
                  } else if (res.reason === "same_target") {
                    setAudioOpsMessage({
                      text: "コピー元とは別のトラック・バスを選んで貼り付けてください",
                      tone: "error",
                    });
                  } else {
                    setAudioOpsMessage({
                      text: "先に別のトラック・バスから DSP 設定をコピーしてください",
                      tone: "error",
                    });
                  }
                }}
                className="flex h-[22px] min-w-0 max-w-full items-center gap-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate whitespace-nowrap">
                  DSP 貼付
                  {dspClipboardStatus.hasClipboard && dspClipboardStatus.sourceLabel
                    ? ` (${dspClipboardStatus.sourceLabel})`
                    : ""}
                </span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {audioOpsMessage && (
              <span
                role={audioOpsMessage.tone === "error" ? "alert" : "status"}
                data-testid="fairlight-audio-ops-message"
                data-tone={audioOpsMessage.tone}
                className={`mr-1 max-w-[220px] truncate rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                  audioOpsMessage.tone === "error"
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {audioOpsMessage.text}
              </span>
            )}
            <input
              type="text"
              data-testid="fairlight-custom-preset-name-input"
              aria-label="カスタム DSP プリセット名"
              placeholder="自作プリセット名..."
              value={customPresetName}
              onChange={(e) => setCustomPresetName(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  handleSaveCustomPreset();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.blur();
                }
              }}
              className="h-[22px] w-[124px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="fairlight-custom-preset-save-btn"
              onClick={handleSaveCustomPreset}
              className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 text-[10px] font-semibold text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
            >
              <Save className="h-2.5 w-2.5 shrink-0" />
              <span>保存</span>
            </button>
            <select
              data-testid="fairlight-custom-preset-select"
              aria-label="保存済みカスタムプリセットを選択"
              value={selectedCustomPresetId}
              onChange={(e) => setSelectedCustomPresetId(e.target.value)}
              className="h-[22px] max-w-[132px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] outline-none"
            >
              <option value="">自作 ({customDspPresets.length}件)</option>
              {customDspPresets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="fairlight-custom-preset-apply-btn"
              disabled={!selectedCustomPresetId}
              onClick={() => {
                const targetKey = selectedTargetId?.trim() || "master";
                const ok = fairlightStudioActions.applyCustomDspPreset(
                  projectId,
                  selectedCustomPresetId,
                  targetKey,
                );
                if (ok) {
                  const p = customDspPresets.find((item) => item.id === selectedCustomPresetId);
                  setAudioOpsMessage({
                    text: `「${p?.name ?? "カスタム"}」を適用しました`,
                    tone: "ok",
                  });
                } else {
                  setAudioOpsMessage({
                    text: "選択したカスタムプリセットを適用できませんでした",
                    tone: "error",
                  });
                }
              }}
              className="h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              適用
            </button>
            <button
              type="button"
              data-testid="fairlight-custom-preset-delete-btn"
              disabled={!selectedCustomPresetId}
              aria-label="選択したカスタムプリセットを削除"
              onClick={() => {
                const p = customDspPresets.find((item) => item.id === selectedCustomPresetId);
                if (fairlightStudioActions.deleteCustomDspPreset(selectedCustomPresetId)) {
                  setSelectedCustomPresetId("");
                  setAudioOpsMessage({
                    text: `「${p?.name ?? "カスタム"}」を削除しました`,
                    tone: "ok",
                  });
                } else {
                  setAudioOpsMessage({
                    text: "選択したカスタムプリセットを削除できませんでした",
                    tone: "error",
                  });
                }
              }}
              className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Trash2 className="h-2.5 w-2.5" />
            </button>
          </div>
        </div>
      )}

      {activeView === "mixer" ? (
        <div
          data-testid="fairlight-mixer-view"
          className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-2.5"
        >
          <FairlightMixerConsole
            state={resolvedMixerState}
            onChange={commitMixerState}
            trackInputLevelsDb={resolvedMixerInputLevels}
            isPlaying={effectiveMixerIsPlaying}
            selectedStripId={effectiveSelectedMixerStripId}
            onSelectStrip={handleSelectMixerStrip}
            onAddAudioTrack={onAddAudioTrack}
            canUndo={historyStatus.canUndo}
            canRedo={historyStatus.canRedo}
            lastUndoLabel={historyStatus.lastUndoLabel}
            lastRedoLabel={historyStatus.lastRedoLabel}
            onUndo={() => fairlightStudioActions.undo(projectId)}
            onRedo={() => fairlightStudioActions.redo(projectId)}
            peakClearRevision={peakClearRevision}
            onClearPeaks={() => fairlightStudioActions.clearAllPeaks()}
            compact={compact}
          />
          <LoudnessMasteringPanel
            chain={chain}
            standardId={activeLoudnessStandardId}
            onSelectStandard={handleSelectLoudnessStandard}
            activeMasteringPresetId={activeMasteringPresetId}
            onApplyMasteringPreset={handleApplyMasteringPresetAction}
            abCompareMode={effectiveMasteringAbMode}
            onToggleAbCompare={handleToggleMasteringAbCompareAction}
            onAutoNormalize={handleAutoLoudnessNormalizeAction}
            onResetMeter={handleResetLoudnessMeter}
            lastNormalizeDeltaDb={effectiveLastNormalizeDeltaDb}
            lastNormalizeCeilingLimited={effectiveLastNormalizeCeilingLimited}
            liveAnalysis={liveLoudness}
            analysisSamples={analysisSamples}
            inputLevelDb={
              effectiveMixerIsPlaying &&
              mixerHeaderEvaluation &&
              !mixerHeaderEvaluation.buses.master.telemetry.silent
                ? mixerHeaderEvaluation.buses.master.telemetry.combinedLevelDb
                : undefined
            }
            sampleRate={chain.sampleRateHz}
            targetLabel={targetLabel}
            compact={compact}
          />
          <AudioStemsExportPanel
            projectId={projectId}
            projectName={targetLabel}
            tracks={resolvedMixerState.tracks}
            buses={resolvedMixerState.buses}
            masterGainDb={resolvedMixerState.buses.master.gainDb}
            masterMuted={resolvedMixerState.buses.master.muted}
            ducking={resolvedMixerState.ducking}
            sampleRateHz={chain.sampleRateHz}
            durationSec={Math.max(0.5, Math.min(10, effectiveDurationMs / 1000))}
            audioContextFactory={audioContextFactory}
            compact={compact}
          />
          <AdrCompingPanel
            projectId={projectId}
            projectName={targetLabel}
            activeView={activeView}
            sampleRateHz={chain.sampleRateHz}
            audioContextFactory={audioContextFactory}
            compact={compact}
          />
        </div>
      ) : (
        <>
          {/* Collapsible Advanced Drawer: Raw FFmpeg File DSP Export & Spectrum Measurement (0px height when collapsed) */}
          <div
            id="fairlight-advanced-ipc-drawer"
            data-testid="fairlight-rust-ipc-bar"
            data-ipc-mode={resolvedIpcBridge.mode}
            data-ipc-busy={ipcBusyAction ?? "idle"}
            data-drawer-open={effectiveIpcDrawerOpen ? "true" : "false"}
            hidden={!effectiveIpcDrawerOpen}
            className={
              effectiveIpcDrawerOpen
                ? "flex shrink-0 flex-col gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2.5 py-1.5"
                : "hidden"
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="flex items-center gap-1 text-[10px] font-semibold tracking-[0.04em] text-[var(--text-muted)]">
                  <Download className="h-3 w-3 text-[var(--tone-emerald-fg)]" />
                  <span>実音声 FFmpeg DSP 出力・実測</span>
                </span>
                <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                  {resolvedIpcBridge.mode === "tauri"
                    ? "デスクトップ連携済"
                    : resolvedIpcBridge.mode === "mock"
                      ? "連携済"
                      : "デスクトップ版専用"}
                </span>
              </div>

              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                <div className="flex w-full min-w-0 items-center gap-1 sm:w-auto sm:flex-initial">
                  <input
                    type="text"
                    data-testid="fairlight-ipc-input-path"
                    aria-label="入力音声ファイルパス"
                    placeholder="入力音声 (.wav/.mp3)"
                    value={ipcInputPath}
                    disabled={ipcBusyAction !== null}
                    onChange={(e) => setIpcInputPath(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        e.currentTarget.blur();
                      }
                    }}
                    className="h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 sm:w-[148px]"
                  />
                  {resolvedIpcBridge.pickOpenFilePath && (
                    <button
                      type="button"
                      data-testid="fairlight-ipc-pick-input"
                      aria-label="入力音声ファイルを参照"
                      disabled={ipcBusyAction !== null}
                      onClick={() => void handlePickAudioInputPath()}
                      className="flex h-[22px] shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <FolderOpen className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <div className="flex w-full min-w-0 items-center gap-1 sm:w-auto sm:flex-initial">
                  <input
                    type="text"
                    data-testid="fairlight-ipc-output-path"
                    aria-label="書き出し先音声ファイルパス"
                    placeholder="書き出し先 (.wav)"
                    value={ipcOutputPath}
                    disabled={ipcBusyAction !== null}
                    onChange={(e) => setIpcOutputPath(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        e.currentTarget.blur();
                      }
                    }}
                    className="h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 sm:w-[148px]"
                  />
                  {resolvedIpcBridge.pickSaveFilePath && (
                    <button
                      type="button"
                      data-testid="fairlight-ipc-pick-output"
                      aria-label="書き出し先音声ファイルを参照"
                      disabled={ipcBusyAction !== null}
                      onClick={() => void handlePickAudioOutputPath()}
                      className="flex h-[22px] shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <FolderOpen className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="fairlight-ipc-export-btn"
                  disabled={ipcBusyAction !== null}
                  onClick={() => void handleRunAudioDspExport()}
                  className="flex min-h-[22px] max-w-full items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 text-left text-[10px] font-semibold text-[var(--tone-emerald-fg)] transition-colors hover:bg-[var(--tone-emerald-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {ipcBusyAction === "export" ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                  ) : (
                    <Download className="h-3 w-3 shrink-0" />
                  )}
                  <span className="min-w-0">
                    {ipcBusyAction === "export"
                      ? "DSP 書き出し中..."
                      : "実音声ファイルへ DSP 適用書き出し"}
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="fairlight-ipc-measure-btn"
                  disabled={ipcBusyAction !== null}
                  onClick={() => void handleRunSpectrumMeasure()}
                  className="flex min-h-[22px] max-w-full items-center gap-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 py-0.5 text-left text-[10px] font-semibold text-[var(--tone-blue-fg)] transition-colors hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {ipcBusyAction === "measure" ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                  ) : (
                    <Activity className="h-3 w-3 shrink-0" />
                  )}
                  <span className="min-w-0">
                    {ipcBusyAction === "measure"
                      ? "スペクトラム計測中..."
                      : "実音声スペクトラム計測"}
                  </span>
                </button>
              </div>
            </div>

            {ipcResultSummary && (
              <div
                role="status"
                data-testid="fairlight-ipc-result"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                  <span className="min-w-0 break-all">{ipcResultSummary}</span>
                </span>
                {ipcMeasuredMetrics && ipcMeasuredMetrics.spectrumBands.length > 0 && (
                  <span className="min-w-0 break-words font-mono text-[10px] text-[var(--tone-emerald-fg)]">
                    {ipcMeasuredMetrics.spectrumBands
                      .slice(0, 4)
                      .map(
                        (b) =>
                          `${b.label} ${b.energyDb !== null ? `${b.energyDb.toFixed(0)}dB` : "-∞"}`,
                      )
                      .join(" · ")}
                  </span>
                )}
              </div>
            )}

            {ipcError && (
              <div
                role="alert"
                data-testid="fairlight-ipc-error"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  <span className="min-w-0 break-all">{ipcError}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setIpcError(null)}
                  className="rounded-[2px] border border-[var(--btn-danger-border)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--btn-danger-bg-hover)]"
                >
                  閉じる
                </button>
              </div>
            )}
          </div>

          {/* Main Scrollable Rack Container */}
          <div
            data-testid="fairlight-dsp-view"
            className={`flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-2.5 ${
              chainBypassed ? "opacity-65" : ""
            }`}
          >
            {/* ================================================================ */}
            {/* RACK 0: Live ITU-R BS.1770-4 Loudness Meter & Mastering Strip   */}
            {/* ================================================================ */}
            {activeSection === "all" && (
              <LoudnessMasteringPanel
                chain={chain}
                standardId={activeLoudnessStandardId}
                onSelectStandard={handleSelectLoudnessStandard}
                activeMasteringPresetId={activeMasteringPresetId}
                onApplyMasteringPreset={handleApplyMasteringPresetAction}
                abCompareMode={effectiveMasteringAbMode}
                onToggleAbCompare={handleToggleMasteringAbCompareAction}
                onAutoNormalize={handleAutoLoudnessNormalizeAction}
                onResetMeter={handleResetLoudnessMeter}
                lastNormalizeDeltaDb={effectiveLastNormalizeDeltaDb}
                lastNormalizeCeilingLimited={effectiveLastNormalizeCeilingLimited}
                liveAnalysis={liveLoudness}
                analysisSamples={analysisSamples}
                inputLevelDb={inputLevelDb}
                sampleRate={chain.sampleRateHz}
                targetLabel={targetLabel}
                compact={compact}
              />
            )}

            {/* ================================================================ */}
            {/* RACK 0.5: Collapsible 31-Band Spectrum Analyzer & Phase Meter    */}
            {/* ================================================================ */}
            {showEq && (
              <AudioSpectrumPhasePanel
                chain={chain}
                liveSpectrumBands={liveSpectrum31Bands}
                livePhaseResult={livePhaseResult}
                previewSourceId={previewSourceId}
                isPreviewPlaying={isPreviewPlaying}
                inputLevelDb={inputLevelDb}
              />
            )}

            {/* ================================================================ */}
            {/* RACK 0.6: Collapsible Spatial Reverb, Echo, Pitch & Pan Panel    */}
            {/* ================================================================ */}
            {(activeSection === "all" || showFx || showPitchAuto) && (
              <AudioSpatialPitchPanel
                chain={chain}
                durationMs={effectiveDurationMs}
                disabled={chainBypassed}
                onChangeChain={commitChain}
              />
            )}

            {/* ================================================================ */}
            {/* RACK 0.7: Collapsible Dialogue Voice Cleanup & Noise Removal     */}
            {/* ================================================================ */}
            {(activeSection === "all" || showEq || showFx) && (
              <VoiceCleanupPanel
                projectId={projectId}
                trackId={voiceCleanupTrackId}
                disabled={chainBypassed}
                sampleRateHz={chain.sampleRateHz}
                onVoiceCleanupChange={onVoiceCleanupChange}
              />
            )}

            {/* ================================================================ */}
            {/* RACK 0.8: Collapsible Spectral Restoration & Spectrogram Studio  */}
            {/* ================================================================ */}
            {(activeSection === "all" || showEq || showFx) && (
              <SpectralRestorationPanel
                projectId={projectId}
                projectName={targetLabel}
                disabled={chainBypassed}
                sampleRateHz={chain.sampleRateHz}
                audioContextFactory={audioContextFactory}
                compact={compact}
              />
            )}

            {/* ================================================================ */}
            {/* RACK 1: Interactive 6-Band Parametric EQ                         */}
            {/* ================================================================ */}
            {showEq && (
              <div
                data-testid="fairlight-eq-rack"
                data-eq-bypassed={eqBypassed ? "true" : "false"}
                className="shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Sliders
                      className={`h-3 w-3 shrink-0 ${
                        eqBypassed ? "text-[var(--text-muted)]" : "text-[var(--accent-focus)]"
                      }`}
                    />
                    <span className="whitespace-nowrap text-[10px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
                      6バンド パラメトリックEQ
                    </span>
                    {eqBypassed && !chainBypassed ? (
                      <span
                        data-testid="fairlight-eq-bypass-hint"
                        className="truncate whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-1.5 py-[1px] text-[10px] text-[var(--text-muted)]"
                      >
                        バイパス中（操作で自動有効）
                      </span>
                    ) : (
                      <span className="truncate text-[10px] text-[var(--text-muted)]">
                        ドラッグ: 周波数/ゲイン · ホイール: Q値
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      aria-label="EQ をフラットへ初期化"
                      onClick={() => {
                        cancelEqBandDragRef.current();
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            eq: { ...chain.eq, bands: createDefaultEqBands() },
                          },
                          { immediate: true },
                        );
                      }}
                      className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      フラット
                    </button>
                    <button
                      type="button"
                      data-testid="fairlight-eq-toggle"
                      aria-label="6バンド EQ 有効切替"
                      aria-pressed={chain.eq.enabled}
                      onClick={() => {
                        cancelEqBandDragRef.current();
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            eq: { ...chain.eq, enabled: !chain.eq.enabled },
                          },
                          { immediate: true },
                        );
                      }}
                      className={`flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-semibold ${
                        chain.eq.enabled
                          ? "bg-[var(--accent-focus)]/20 text-[var(--accent-focus)] ring-1 ring-inset ring-[var(--accent-focus)]/60"
                          : "border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                      }`}
                    >
                      <Power className="h-2.5 w-2.5 shrink-0" />
                      <span>{chain.eq.enabled ? "有効" : "無効"}</span>
                    </button>
                  </div>
                </div>

                {/* Interactive Logarithmic Frequency Response SVG */}
                <div className="relative border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5">
                  <svg
                    ref={eqSvgRef}
                    data-testid="fairlight-eq-svg"
                    viewBox={`0 0 ${EQ_SVG_WIDTH} ${EQ_SVG_HEIGHT}`}
                    role="img"
                    aria-label="6バンド パラメトリック EQ 周波数応答グラフ (20Hz〜20kHz)"
                    onPointerMove={handleEqSvgPointerMove}
                    onPointerUp={handleEqSvgPointerUp}
                    onPointerCancel={handleEqSvgPointerCancel}
                    onLostPointerCapture={handleEqSvgPointerCancel}
                    onWheel={(e) => handleEqWheel(e)}
                    className="block h-[176px] w-full touch-none select-none"
                  >
                    <defs>
                      <linearGradient id="fairlight-eq-fill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#4b8df8" stopOpacity="0.28" />
                        <stop offset="50%" stopColor="#4b8df8" stopOpacity="0.06" />
                        <stop offset="100%" stopColor="#4b8df8" stopOpacity="0.24" />
                      </linearGradient>
                      <linearGradient id="fairlight-fft-bar" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#3fb97a" stopOpacity="0.48" />
                        <stop offset="65%" stopColor="#3a9cb5" stopOpacity="0.28" />
                        <stop offset="100%" stopColor="#4b8df8" stopOpacity="0.1" />
                      </linearGradient>
                    </defs>

                    {/* Plot frame */}
                    <rect
                      x={EQ_PAD_LEFT}
                      y={EQ_PAD_TOP}
                      width={EQ_SVG_WIDTH - EQ_PAD_LEFT - EQ_PAD_RIGHT}
                      height={EQ_SVG_HEIGHT - EQ_PAD_TOP - EQ_PAD_BOTTOM}
                      fill="#13161b"
                      stroke="#262a32"
                      strokeWidth="1"
                    />

                    {/* Logarithmic Frequency Grid Lines (20Hz - 20kHz) */}
                    {EQ_FREQUENCY_GRID_TICKS.map((tick) => {
                      const x = frequencyToSvgX(tick.hz, EQ_SVG_WIDTH, EQ_PAD_LEFT, EQ_PAD_RIGHT);
                      const isMajor = tick.hz === 100 || tick.hz === 1_000 || tick.hz === 10_000;
                      return (
                        <g key={tick.hz}>
                          <line
                            x1={x}
                            y1={EQ_PAD_TOP}
                            x2={x}
                            y2={EQ_SVG_HEIGHT - EQ_PAD_BOTTOM}
                            stroke={isMajor ? "#2e3440" : "#21252d"}
                            strokeWidth={isMajor ? "1" : "0.75"}
                          />
                          <text
                            x={x}
                            y={EQ_SVG_HEIGHT - 7}
                            textAnchor="middle"
                            fill="var(--text-muted)"
                            fontSize="10"
                            fontFamily="JetBrains Mono, ui-monospace, monospace"
                          >
                            {tick.label}
                          </text>
                        </g>
                      );
                    })}

                    {/* Horizontal dB Grid Lines (+24 .. -24 dB) */}
                    {EQ_DB_GRID_TICKS.map((db) => {
                      const y = gainDbToSvgY(
                        db,
                        EQ_SVG_HEIGHT,
                        MIN_EQ_GAIN_DB,
                        MAX_EQ_GAIN_DB,
                        EQ_PAD_TOP,
                        EQ_PAD_BOTTOM,
                      );
                      const isZero = db === 0;
                      return (
                        <g key={db}>
                          <line
                            x1={EQ_PAD_LEFT}
                            y1={y}
                            x2={EQ_SVG_WIDTH - EQ_PAD_RIGHT}
                            y2={y}
                            stroke={isZero ? "#434a58" : "#21252d"}
                            strokeWidth={isZero ? "1.1" : "0.75"}
                            strokeDasharray={isZero ? undefined : "2 3"}
                          />
                          <text
                            x={EQ_PAD_LEFT - 5}
                            y={y + 3.5}
                            textAnchor="end"
                            fill={isZero ? "var(--text-primary)" : "var(--text-muted)"}
                            fontSize="10"
                            fontFamily="JetBrains Mono, ui-monospace, monospace"
                          >
                            {db > 0 ? `+${db}` : db}
                          </text>
                        </g>
                      );
                    })}

                    {/* Real-Time FFT Spectrum Bars Overlay from AnalyserNode */}
                    <g
                      data-testid="fairlight-eq-spectrum-overlay"
                      data-spectrum-active={spectrumBars.length > 0 ? "true" : "false"}
                    >
                      {spectrumBars.map((bar, idx) => {
                        const plotWidth = EQ_SVG_WIDTH - EQ_PAD_LEFT - EQ_PAD_RIGHT;
                        const plotHeight = EQ_SVG_HEIGHT - EQ_PAD_TOP - EQ_PAD_BOTTOM;
                        const slotWidth = plotWidth / Math.max(1, spectrumBars.length);
                        const barWidth = Math.max(2, slotWidth - 1.5);
                        const barHeight = clampFinite(bar.level, 0, 1, 0) * plotHeight;
                        const x = EQ_PAD_LEFT + idx * slotWidth + (slotWidth - barWidth) * 0.5;
                        const y = EQ_SVG_HEIGHT - EQ_PAD_BOTTOM - barHeight;
                        return (
                          <rect
                            key={bar.frequencyHz.toFixed(2)}
                            data-testid="fairlight-fft-bar"
                            x={x}
                            y={y}
                            width={barWidth}
                            height={barHeight}
                            rx="1"
                            fill="url(#fairlight-fft-bar)"
                          />
                        );
                      })}
                    </g>

                    {/* Selected Band Individual Translucent Fill */}
                    {selectedBand.enabled &&
                      effectiveEqChain.eq.enabled &&
                      effectiveEqChain.enabled && (
                        <path
                          data-testid="fairlight-eq-selected-band-curve"
                          d={selectedBandPaths.fillPath}
                          fill={selectedBand.colorHex}
                          fillOpacity="0.16"
                          stroke={selectedBand.colorHex}
                          strokeOpacity="0.48"
                          strokeWidth="1"
                        />
                      )}

                    {/* Combined Frequency Response Area & Curve */}
                    {!eqBypassed && (
                      <path d={combinedEqPaths.fillPath} fill="url(#fairlight-eq-fill)" />
                    )}
                    <path
                      data-testid="fairlight-eq-combined-curve"
                      d={combinedEqPaths.strokePath}
                      fill="none"
                      stroke={eqBypassed ? "#636977" : "#4b8df8"}
                      strokeWidth="2"
                      strokeDasharray={eqBypassed ? "4 3" : undefined}
                      strokeOpacity={eqBypassed ? 0.72 : 1}
                    />

                    {/* 6 Interactive Draggable EQ Band Nodes */}
                    {effectiveEqChain.eq.bands.map((band) => {
                      const cx = frequencyToSvgX(
                        band.frequencyHz,
                        EQ_SVG_WIDTH,
                        EQ_PAD_LEFT,
                        EQ_PAD_RIGHT,
                      );
                      const nodeDb =
                        band.filterType === "high_pass" || band.filterType === "low_pass"
                          ? 0
                          : band.gainDb;
                      const cy = gainDbToSvgY(
                        nodeDb,
                        EQ_SVG_HEIGHT,
                        MIN_EQ_GAIN_DB,
                        MAX_EQ_GAIN_DB,
                        EQ_PAD_TOP,
                        EQ_PAD_BOTTOM,
                      );
                      const isSelected = band.index === selectedBandIndex;
                      const active =
                        band.enabled && effectiveEqChain.eq.enabled && effectiveEqChain.enabled;
                      return (
                        <g
                          key={band.id}
                          data-eq-band-node={band.index}
                          role="slider"
                          tabIndex={0}
                          aria-label={`EQ バンド${band.index + 1} ${band.label} ${formatFrequencyLabel(band.frequencyHz)} ${formatSignedDb(band.gainDb)} Q${band.q.toFixed(2)}`}
                          aria-valuemin={MIN_EQ_GAIN_DB}
                          aria-valuemax={MAX_EQ_GAIN_DB}
                          aria-valuenow={band.gainDb}
                          onPointerDown={(e) => handleBandPointerDown(e, band.index)}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            if (chainBypassed) return;
                            const isPassFilter =
                              band.filterType === "high_pass" || band.filterType === "low_pass";
                            const next = applyInteractiveEqBandEdit(
                              chain,
                              band.index,
                              isPassFilter ? { enabled: true } : { enabled: true, gainDb: 0 },
                            );
                            if (!haveEqBandsWithTypeChanged(chain, next)) return;
                            commitChain(next, { immediate: true });
                          }}
                          onKeyDown={(e) => {
                            if (chainBypassed || isImeComposingKeyEvent(e)) return;
                            const isPassFilter =
                              band.filterType === "high_pass" || band.filterType === "low_pass";
                            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                              e.preventDefault();
                              const patch = isPassFilter
                                ? { enabled: true }
                                : {
                                    enabled: true,
                                    gainDb: band.gainDb + (e.key === "ArrowUp" ? 1 : -1),
                                  };
                              const next = applyInteractiveEqBandEdit(chain, band.index, patch);
                              if (!haveEqBandsWithTypeChanged(chain, next)) return;
                              commitChain(next, { immediate: true });
                            } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                              e.preventDefault();
                              const factor = e.key === "ArrowRight" ? 1.08 : 1 / 1.08;
                              const next = applyInteractiveEqBandEdit(chain, band.index, {
                                enabled: true,
                                frequencyHz: Math.round(band.frequencyHz * factor),
                              });
                              if (!haveEqBandsWithTypeChanged(chain, next)) return;
                              commitChain(next, { immediate: true });
                            }
                          }}
                          className="cursor-grab outline-none active:cursor-grabbing"
                        >
                          {isSelected && (
                            <circle
                              cx={cx}
                              cy={cy}
                              r={12}
                              fill="none"
                              stroke={band.colorHex}
                              strokeOpacity="0.45"
                              strokeWidth="1.5"
                            />
                          )}
                          <circle
                            cx={cx}
                            cy={cy}
                            r={isSelected ? 8.5 : 7.5}
                            fill={active ? band.colorHex : "#25282e"}
                            stroke={isSelected ? "#ffffff" : band.colorHex}
                            strokeWidth={isSelected ? "1.8" : "1.2"}
                            opacity={active ? 1 : 0.55}
                          />
                          <text
                            x={cx}
                            y={cy + 3.5}
                            textAnchor="middle"
                            fill={active ? "#101216" : "#9aa0ad"}
                            fontSize="10"
                            fontWeight="700"
                            className="pointer-events-none"
                          >
                            {band.index + 1}
                          </text>
                          <title>
                            {`Band ${band.index + 1} (${band.label}): ${formatFrequencyLabel(band.frequencyHz)} / ${formatSignedDb(band.gainDb)} / Q ${band.q.toFixed(2)}`}
                          </title>
                        </g>
                      );
                    })}
                  </svg>
                </div>

                {/* 6-Band Quick Selector & Individual Bypass Strip */}
                <div className="grid grid-cols-3 gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 sm:grid-cols-6">
                  {effectiveEqChain.eq.bands.map((band) => {
                    const isSelected = band.index === selectedBandIndex;
                    const bandEffectivelyActive = band.enabled && !eqBypassed;
                    return (
                      <div
                        key={band.id}
                        data-eq-band-card={band.index}
                        data-band-active={bandEffectivelyActive ? "true" : "false"}
                        className={`flex flex-col gap-0.5 rounded-[2px] border px-1.5 py-1 transition-opacity ${
                          isSelected
                            ? "border-[var(--accent-focus)] bg-[var(--bg-active)]/70"
                            : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                        } ${eqBypassed ? "opacity-65" : ""}`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() => setSelectedBandIndex(band.index)}
                            className="flex min-w-0 items-center gap-1 text-left text-[10px] font-semibold text-[var(--text-primary)]"
                          >
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: bandEffectivelyActive ? band.colorHex : "#484f5c",
                              }}
                            />
                            <span className="truncate">
                              {band.index + 1} {band.label}
                            </span>
                          </button>
                          <button
                            type="button"
                            data-testid={`fairlight-eq-band-toggle-${band.index}`}
                            aria-label={`バンド${band.index + 1} ${band.label} バイパス切替`}
                            aria-pressed={bandEffectivelyActive}
                            disabled={chainBypassed}
                            onClick={() => {
                              if (!chain.eq.enabled) {
                                commitChain(
                                  applyInteractiveEqBandEdit(chain, band.index, { enabled: true }),
                                  { immediate: true },
                                );
                                return;
                              }
                              commitChain(
                                updateEqBandInChain(chain, band.index, { enabled: !band.enabled }),
                                { immediate: true },
                              );
                            }}
                            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1 text-[10px] font-semibold disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                              bandEffectivelyActive
                                ? "border-transparent bg-[var(--status-ok)]/20 text-[var(--status-ok)]"
                                : band.enabled && eqBypassed
                                  ? "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                                  : "border-transparent bg-[var(--bg-subbar)] text-[var(--text-muted)]"
                            }`}
                          >
                            {bandEffectivelyActive
                              ? "有効"
                              : band.enabled && eqBypassed
                                ? "待機"
                                : "無効"}
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSelectedBandIndex(band.index)}
                          className="flex items-center justify-between font-timecode text-[10px] text-[var(--text-secondary)]"
                        >
                          <span>{formatFrequencyLabel(band.frequencyHz)}</span>
                          <span>
                            {band.filterType === "high_pass" || band.filterType === "low_pass"
                              ? band.filterType === "high_pass"
                                ? "HPF"
                                : "LPF"
                              : formatSignedDb(band.gainDb)}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Selected Band Precision Controls (Filter Type, Frequency, Gain, Q numeric & slider) */}
                <div
                  className={`grid grid-cols-1 gap-2 p-2 sm:grid-cols-2 lg:grid-cols-4 ${
                    !chainBypassed && eqBypassed ? "opacity-80" : ""
                  }`}
                >
                  <div className="flex flex-col justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: selectedBand.colorHex }}
                        />
                        <span>
                          バンド {selectedBand.index + 1}（{selectedBand.label}）
                        </span>
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)]">フィルタ種別</span>
                    </div>
                    <div className="grid grid-cols-5 gap-0.5">
                      {EQ_FILTER_TYPE_OPTIONS.map((opt) => {
                        const active = selectedBand.filterType === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-eq-filter-type={opt.id}
                            aria-pressed={active}
                            disabled={chainBypassed}
                            title={opt.label}
                            onClick={() =>
                              updateSelectedBand(
                                { filterType: opt.id, enabled: true },
                                { immediate: true },
                              )
                            }
                            className={`whitespace-nowrap rounded-[2px] border py-1 text-[10px] font-semibold disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                              active
                                ? "border-transparent bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {opt.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1">
                    <PrecisionSlider
                      label="周波数"
                      value={selectedBand.frequencyHz}
                      min={MIN_EQ_FREQ_HZ}
                      max={MAX_EQ_FREQ_HZ}
                      step={1}
                      defaultValue={
                        createDefaultEqBands()[selectedBand.index]?.frequencyHz ?? 1_000
                      }
                      unit=" Hz"
                      precision={0}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        updateSelectedBand(
                          { frequencyHz: next, enabled: true },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        updateSelectedBand(
                          { frequencyHz: next, enabled: true },
                          { immediate: true },
                        )
                      }
                    />
                  </div>

                  <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1">
                    <PrecisionSlider
                      label="ゲイン"
                      value={selectedBand.gainDb}
                      min={MIN_EQ_GAIN_DB}
                      max={MAX_EQ_GAIN_DB}
                      step={0.1}
                      defaultValue={0}
                      unit=" dB"
                      bipolar
                      precision={1}
                      disabled={
                        chainBypassed ||
                        selectedBand.filterType === "high_pass" ||
                        selectedBand.filterType === "low_pass"
                      }
                      onChange={(next) =>
                        updateSelectedBand({ gainDb: next, enabled: true }, { immediate: false })
                      }
                      onCommit={(next) =>
                        updateSelectedBand({ gainDb: next, enabled: true }, { immediate: true })
                      }
                    />
                  </div>

                  <div className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1">
                    <PrecisionSlider
                      label="Q値（帯域幅）"
                      value={selectedBand.q}
                      min={MIN_EQ_Q}
                      max={MAX_EQ_Q}
                      step={0.05}
                      defaultValue={1.0}
                      precision={2}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        updateSelectedBand({ q: next, enabled: true }, { immediate: false })
                      }
                      onCommit={(next) =>
                        updateSelectedBand({ q: next, enabled: true }, { immediate: true })
                      }
                    />
                    <label className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
                      <span>Q 直接入力</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label="選択バンドの Q 値数値入力"
                        disabled={chainBypassed}
                        value={qDraftText ?? String(selectedBand.q)}
                        onFocus={(e) => {
                          qEscapeCancelledRef.current = false;
                          updateQDraftText(String(selectedBand.q));
                          e.currentTarget.select();
                        }}
                        onChange={(e) => updateQDraftText(e.target.value)}
                        onBlur={() => {
                          if (qEscapeCancelledRef.current) {
                            qEscapeCancelledRef.current = false;
                            updateQDraftText(null);
                            return;
                          }
                          commitQDraft();
                        }}
                        onKeyDown={(e) => {
                          if (isImeComposingKeyEvent(e)) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.stopPropagation();
                            commitQDraft();
                            e.currentTarget.blur();
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            qEscapeCancelledRef.current = true;
                            updateQDraftText(null);
                            e.currentTarget.blur();
                          }
                        }}
                        className="w-16 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-right font-timecode text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      />
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* ================================================================ */}
            {/* RACK 2: Dynamics (Compressor + Transfer SVG + GR / Limiter / Gate) */}
            {/* ================================================================ */}
            {showDynamics && (
              <div
                data-testid="fairlight-dynamics-rack"
                className="grid shrink-0 grid-cols-1 gap-2 lg:grid-cols-12"
              >
                {/* Compressor Module */}
                <div className="overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] lg:col-span-7">
                  <ModuleHeader
                    title="コンプレッサー"
                    subtitle="ダイナミクス圧縮"
                    enabled={chain.dynamics.compressor.enabled}
                    disabled={chainBypassed}
                    toggleLabel="コンプレッサー有効切替"
                    testId="fairlight-compressor-toggle"
                    onToggle={() =>
                      commitChain(
                        {
                          ...chain,
                          activePresetId: null,
                          dynamics: {
                            ...chain.dynamics,
                            compressor: {
                              ...chain.dynamics.compressor,
                              enabled: !chain.dynamics.compressor.enabled,
                            },
                          },
                        },
                        { immediate: true },
                      )
                    }
                  />

                  <div className="grid grid-cols-1 gap-2 p-2 sm:grid-cols-[148px_1fr]">
                    {/* Transfer Curve SVG + Vertical Gain Reduction Meter */}
                    <div className="flex items-stretch gap-1.5">
                      <div className="flex-1 overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1">
                        <svg
                          data-testid="fairlight-compressor-svg"
                          viewBox={`0 0 ${COMP_SVG_SIZE} ${COMP_SVG_SIZE}`}
                          role="img"
                          aria-label="コンプレッサー入出力伝達曲線"
                          className="block h-[120px] w-full"
                        >
                          <rect
                            x={COMP_SVG_PAD}
                            y={COMP_SVG_PAD}
                            width={COMP_SVG_SIZE - COMP_SVG_PAD * 2}
                            height={COMP_SVG_SIZE - COMP_SVG_PAD * 2}
                            fill="#13161b"
                            stroke="#262a32"
                            strokeWidth="1"
                          />
                          {/* 1:1 Identity Reference Line */}
                          <line
                            x1={COMP_SVG_PAD}
                            y1={COMP_SVG_SIZE - COMP_SVG_PAD}
                            x2={COMP_SVG_SIZE - COMP_SVG_PAD}
                            y2={COMP_SVG_PAD}
                            stroke="#343841"
                            strokeWidth="1"
                            strokeDasharray="3 3"
                          />
                          {/* Threshold Crosshair */}
                          <line
                            x1={threshSvgPos}
                            y1={COMP_SVG_PAD}
                            x2={threshSvgPos}
                            y2={COMP_SVG_SIZE - COMP_SVG_PAD}
                            stroke="#d9a441"
                            strokeOpacity="0.45"
                            strokeWidth="1"
                            strokeDasharray="2 2"
                          />
                          {/* Limiter Ceiling Line */}
                          {chain.dynamics.limiter.enabled && (
                            <line
                              x1={COMP_SVG_PAD}
                              y1={ceilingSvgY}
                              x2={COMP_SVG_SIZE - COMP_SVG_PAD}
                              y2={ceilingSvgY}
                              stroke="#e05a5a"
                              strokeOpacity="0.7"
                              strokeWidth="1"
                            />
                          )}
                          {/* Active Transfer Curve */}
                          <path
                            data-testid="fairlight-compressor-curve"
                            d={compressorPath}
                            fill="none"
                            stroke={
                              chain.dynamics.compressor.enabled && chain.enabled
                                ? "#3fb97a"
                                : "#636977"
                            }
                            strokeWidth="2"
                          />
                          {/* Live Operating Point */}
                          <circle
                            cx={opSvgX}
                            cy={opSvgY}
                            r="3.5"
                            fill="#d9a441"
                            stroke="#101216"
                            strokeWidth="1"
                          />
                        </svg>
                      </div>

                      {/* Gain Reduction Meter */}
                      <output
                        data-testid="fairlight-gr-meter"
                        aria-label={`ゲインリダクション -${telemetry.gainReductionDb.toFixed(1)} dB`}
                        className="flex w-7 flex-col items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] py-1"
                      >
                        <span className="font-timecode text-[8px] font-semibold text-[var(--status-warn)]">
                          GR
                        </span>
                        <div className="relative my-1 flex w-2.5 flex-1 flex-col justify-start overflow-hidden rounded-[1px] bg-[var(--meter-track-bg)]">
                          <div
                            data-testid="fairlight-gr-bar"
                            className="w-full bg-[var(--status-warn)] transition-[height] duration-75"
                            style={{ height: `${Math.round(grMeterRatio * 100)}%` }}
                          />
                        </div>
                        <span className="font-timecode text-[8px] text-[var(--text-secondary)]">
                          -{telemetry.gainReductionDb.toFixed(0)}
                        </span>
                      </output>
                    </div>

                    {/* Compressor Sliders */}
                    <div className="grid grid-cols-1 gap-x-2.5 gap-y-0.5 sm:grid-cols-2">
                      <PrecisionSlider
                        label="しきい値"
                        value={chain.dynamics.compressor.thresholdDb}
                        min={-60}
                        max={0}
                        step={0.5}
                        defaultValue={-18}
                        unit=" dB"
                        precision={1}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  thresholdDb: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  thresholdDb: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                      <PrecisionSlider
                        label="圧縮比"
                        value={chain.dynamics.compressor.ratio}
                        min={1}
                        max={20}
                        step={0.1}
                        defaultValue={3}
                        unit=":1"
                        precision={1}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  ratio: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  ratio: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                      <PrecisionSlider
                        label="アタック"
                        value={chain.dynamics.compressor.attackMs}
                        min={0.1}
                        max={500}
                        step={0.5}
                        defaultValue={10}
                        unit=" ms"
                        precision={1}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  attackMs: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  attackMs: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                      <PrecisionSlider
                        label="リリース"
                        value={chain.dynamics.compressor.releaseMs}
                        min={5}
                        max={5_000}
                        step={5}
                        defaultValue={120}
                        unit=" ms"
                        precision={0}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  releaseMs: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  releaseMs: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                      <PrecisionSlider
                        label="補正ゲイン"
                        value={chain.dynamics.compressor.makeupGainDb}
                        min={0}
                        max={24}
                        step={0.5}
                        defaultValue={0}
                        unit=" dB"
                        precision={1}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  makeupGainDb: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  makeupGainDb: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                      <PrecisionSlider
                        label="ニー"
                        value={chain.dynamics.compressor.kneeDb}
                        min={0}
                        max={18}
                        step={0.5}
                        defaultValue={6}
                        unit=" dB"
                        precision={1}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  kneeDb: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                compressor: {
                                  ...chain.dynamics.compressor,
                                  enabled: true,
                                  kneeDb: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                    </div>
                  </div>
                </div>

                {/* Limiter + Noise Gate Stacked Column */}
                <div className="flex flex-col gap-2 lg:col-span-5">
                  {/* Limiter */}
                  <div className="shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
                    <ModuleHeader
                      title="リミッター"
                      subtitle="ピーク天井保護"
                      enabled={chain.dynamics.limiter.enabled}
                      disabled={chainBypassed}
                      toggleLabel="リミッター有効切替"
                      onToggle={() =>
                        commitChain({
                          ...chain,
                          activePresetId: null,
                          dynamics: {
                            ...chain.dynamics,
                            limiter: {
                              ...chain.dynamics.limiter,
                              enabled: !chain.dynamics.limiter.enabled,
                            },
                          },
                        })
                      }
                    />
                    <div className="grid grid-cols-1 gap-x-2.5 gap-y-0.5 p-2 sm:grid-cols-2">
                      <PrecisionSlider
                        label="ピーク上限"
                        value={chain.dynamics.limiter.ceilingDb}
                        min={-24}
                        max={0}
                        step={0.1}
                        defaultValue={-1.0}
                        unit=" dB"
                        precision={1}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                limiter: {
                                  ...chain.dynamics.limiter,
                                  enabled: true,
                                  ceilingDb: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                limiter: {
                                  ...chain.dynamics.limiter,
                                  enabled: true,
                                  ceilingDb: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                      <PrecisionSlider
                        label="リリース"
                        value={chain.dynamics.limiter.releaseMs}
                        min={1}
                        max={2_000}
                        step={5}
                        defaultValue={50}
                        unit=" ms"
                        precision={0}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                limiter: {
                                  ...chain.dynamics.limiter,
                                  enabled: true,
                                  releaseMs: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                limiter: {
                                  ...chain.dynamics.limiter,
                                  enabled: true,
                                  releaseMs: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                    </div>
                  </div>

                  {/* Noise Gate */}
                  <div className="shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
                    <ModuleHeader
                      title="ノイズゲート"
                      subtitle="無音・息継ぎ抑制"
                      enabled={chain.dynamics.noiseGate.enabled}
                      disabled={chainBypassed}
                      toggleLabel="ノイズゲート有効切替"
                      onToggle={() =>
                        commitChain({
                          ...chain,
                          activePresetId: null,
                          dynamics: {
                            ...chain.dynamics,
                            noiseGate: {
                              ...chain.dynamics.noiseGate,
                              enabled: !chain.dynamics.noiseGate.enabled,
                            },
                          },
                        })
                      }
                    />
                    <div className="grid grid-cols-1 gap-x-2 gap-y-0.5 p-2 sm:grid-cols-3">
                      <PrecisionSlider
                        label="しきい値"
                        value={chain.dynamics.noiseGate.thresholdDb}
                        min={-80}
                        max={0}
                        step={0.5}
                        defaultValue={-42}
                        unit=" dB"
                        precision={1}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                noiseGate: {
                                  ...chain.dynamics.noiseGate,
                                  enabled: true,
                                  thresholdDb: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                noiseGate: {
                                  ...chain.dynamics.noiseGate,
                                  enabled: true,
                                  thresholdDb: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                      <PrecisionSlider
                        label="ホールド"
                        value={chain.dynamics.noiseGate.holdMs}
                        min={0}
                        max={500}
                        step={5}
                        defaultValue={40}
                        unit=" ms"
                        precision={0}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                noiseGate: {
                                  ...chain.dynamics.noiseGate,
                                  enabled: true,
                                  holdMs: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                noiseGate: {
                                  ...chain.dynamics.noiseGate,
                                  enabled: true,
                                  holdMs: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                      <PrecisionSlider
                        label="リリース"
                        value={chain.dynamics.noiseGate.releaseMs}
                        min={5}
                        max={5_000}
                        step={5}
                        defaultValue={100}
                        unit=" ms"
                        precision={0}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                noiseGate: {
                                  ...chain.dynamics.noiseGate,
                                  enabled: true,
                                  releaseMs: next,
                                },
                              },
                            },
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitChain(
                            {
                              ...chain,
                              activePresetId: null,
                              dynamics: {
                                ...chain.dynamics,
                                noiseGate: {
                                  ...chain.dynamics.noiseGate,
                                  enabled: true,
                                  releaseMs: next,
                                },
                              },
                            },
                            { immediate: true },
                          )
                        }
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ================================================================ */}
            {/* RACK 3: Cleanup & Spatial FX (Denoise / Reverb / Delay)          */}
            {/* ================================================================ */}
            {showFx && (
              <div
                data-testid="fairlight-fx-rack"
                className="grid shrink-0 grid-cols-1 gap-2 lg:grid-cols-3"
              >
                {/* Denoise */}
                <div className="overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
                  <ModuleHeader
                    title="ノイズ除去"
                    subtitle="環境ノイズ低減"
                    enabled={chain.denoise.enabled}
                    disabled={chainBypassed}
                    toggleLabel="ノイズ除去有効切替"
                    testId="fairlight-denoise-toggle"
                    onToggle={() =>
                      commitChain(
                        {
                          ...chain,
                          activePresetId: null,
                          denoise: { ...chain.denoise, enabled: !chain.denoise.enabled },
                        },
                        { immediate: true },
                      )
                    }
                  />
                  <div className="space-y-1.5 p-2">
                    <PrecisionSlider
                      label="除去強度"
                      value={chain.denoise.reductionDb}
                      min={0}
                      max={48}
                      step={0.5}
                      defaultValue={12}
                      unit=" dB"
                      precision={1}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            denoise: { ...chain.denoise, enabled: true, reductionDb: next },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            denoise: { ...chain.denoise, enabled: true, reductionDb: next },
                          },
                          { immediate: true },
                        )
                      }
                    />
                    <div className="space-y-1">
                      <div className="text-[10px] text-[var(--text-secondary)]">帯域モード</div>
                      <div className="grid grid-cols-2 gap-1">
                        {DENOISE_BAND_MODE_OPTIONS.map((opt) => {
                          const active = chain.denoise.bandMode === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              data-denoise-mode={opt.id}
                              aria-pressed={active}
                              title={opt.description}
                              disabled={chainBypassed}
                              onClick={() =>
                                commitChain(
                                  {
                                    ...chain,
                                    activePresetId: null,
                                    denoise: { ...chain.denoise, enabled: true, bandMode: opt.id },
                                  },
                                  { immediate: true },
                                )
                              }
                              className={`whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                                active
                                  ? "border-transparent bg-[var(--accent-focus)]/20 text-[var(--accent-focus)] ring-1 ring-inset ring-[var(--accent-focus)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <PrecisionSlider
                      label="ノイズフロア"
                      value={chain.denoise.noiseFloorDb}
                      min={-80}
                      max={-10}
                      step={1}
                      defaultValue={-40}
                      unit=" dB"
                      precision={0}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            denoise: { ...chain.denoise, enabled: true, noiseFloorDb: next },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            denoise: { ...chain.denoise, enabled: true, noiseFloorDb: next },
                          },
                          { immediate: true },
                        )
                      }
                    />
                  </div>
                </div>

                {/* Reverb */}
                <div className="overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
                  <ModuleHeader
                    title="リバーブ"
                    subtitle="空間残響"
                    enabled={chain.spatial.reverb.enabled}
                    disabled={chainBypassed}
                    toggleLabel="リバーブ有効切替"
                    onToggle={() =>
                      commitChain({
                        ...chain,
                        activePresetId: null,
                        spatial: {
                          ...chain.spatial,
                          reverb: {
                            ...chain.spatial.reverb,
                            enabled: !chain.spatial.reverb.enabled,
                          },
                        },
                      })
                    }
                  />
                  <div className="space-y-1.5 p-2">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                        <span>室サイズプリセット</span>
                        <Sparkles className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                      </div>
                      <div className="grid grid-cols-5 gap-0.5">
                        {REVERB_ROOM_PRESETS.map((room) => {
                          const active = chain.spatial.reverb.roomPreset === room.id;
                          return (
                            <button
                              key={room.id}
                              type="button"
                              data-reverb-room={room.id}
                              aria-pressed={active}
                              disabled={chainBypassed}
                              onClick={() => handleSelectReverbRoom(room.id)}
                              className={`rounded-[2px] border py-1 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                                active
                                  ? "border-transparent bg-[var(--accent-focus)]/20 text-[var(--accent-focus)] ring-1 ring-inset ring-[var(--accent-focus)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {room.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <PrecisionSlider
                      label="残響ミックス"
                      value={Math.round(chain.spatial.reverb.wetMix * 100)}
                      min={0}
                      max={100}
                      step={1}
                      defaultValue={28}
                      unit="%"
                      precision={0}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              reverb: {
                                ...chain.spatial.reverb,
                                enabled: true,
                                wetMix: next / 100,
                              },
                            },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              reverb: {
                                ...chain.spatial.reverb,
                                enabled: true,
                                wetMix: next / 100,
                              },
                            },
                          },
                          { immediate: true },
                        )
                      }
                    />
                    <PrecisionSlider
                      label="残響時間"
                      value={chain.spatial.reverb.decaySec}
                      min={0.1}
                      max={4.0}
                      step={0.05}
                      defaultValue={1.2}
                      unit=" s"
                      precision={2}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              reverb: {
                                ...chain.spatial.reverb,
                                enabled: true,
                                decaySec: next,
                              },
                            },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              reverb: {
                                ...chain.spatial.reverb,
                                enabled: true,
                                decaySec: next,
                              },
                            },
                          },
                          { immediate: true },
                        )
                      }
                    />
                    <PrecisionSlider
                      label="プリディレイ"
                      value={chain.spatial.reverb.preDelayMs}
                      min={0}
                      max={150}
                      step={1}
                      defaultValue={20}
                      unit=" ms"
                      precision={0}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              reverb: {
                                ...chain.spatial.reverb,
                                enabled: true,
                                preDelayMs: next,
                              },
                            },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              reverb: {
                                ...chain.spatial.reverb,
                                enabled: true,
                                preDelayMs: next,
                              },
                            },
                          },
                          { immediate: true },
                        )
                      }
                    />
                  </div>
                </div>

                {/* Delay */}
                <div className="overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
                  <ModuleHeader
                    title="ディレイ"
                    subtitle="エコー・残響"
                    enabled={chain.spatial.delay.enabled}
                    disabled={chainBypassed}
                    toggleLabel="ディレイ有効切替"
                    onToggle={() =>
                      commitChain({
                        ...chain,
                        activePresetId: null,
                        spatial: {
                          ...chain.spatial,
                          delay: {
                            ...chain.spatial.delay,
                            enabled: !chain.spatial.delay.enabled,
                          },
                        },
                      })
                    }
                  />
                  <div className="space-y-1.5 p-2">
                    <PrecisionSlider
                      label="遅延時間"
                      value={chain.spatial.delay.delayMs}
                      min={5}
                      max={2_000}
                      step={5}
                      defaultValue={240}
                      unit=" ms"
                      precision={0}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              delay: {
                                ...chain.spatial.delay,
                                enabled: true,
                                delayMs: next,
                              },
                            },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              delay: {
                                ...chain.spatial.delay,
                                enabled: true,
                                delayMs: next,
                              },
                            },
                          },
                          { immediate: true },
                        )
                      }
                    />
                    <PrecisionSlider
                      label="フィードバック"
                      value={Math.round(chain.spatial.delay.feedback * 100)}
                      min={0}
                      max={90}
                      step={1}
                      defaultValue={35}
                      unit="%"
                      precision={0}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              delay: {
                                ...chain.spatial.delay,
                                enabled: true,
                                feedback: next / 100,
                              },
                            },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              delay: {
                                ...chain.spatial.delay,
                                enabled: true,
                                feedback: next / 100,
                              },
                            },
                          },
                          { immediate: true },
                        )
                      }
                    />
                    <PrecisionSlider
                      label="ディレイ量"
                      value={Math.round(chain.spatial.delay.wetMix * 100)}
                      min={0}
                      max={100}
                      step={1}
                      defaultValue={25}
                      unit="%"
                      precision={0}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              delay: {
                                ...chain.spatial.delay,
                                enabled: true,
                                wetMix: next / 100,
                              },
                            },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              delay: {
                                ...chain.spatial.delay,
                                enabled: true,
                                wetMix: next / 100,
                              },
                            },
                          },
                          { immediate: true },
                        )
                      }
                    />
                    <div className="flex items-center justify-between pt-0.5">
                      <span className="text-[10px] text-[var(--text-secondary)]">
                        ステレオ左右交互
                      </span>
                      <button
                        type="button"
                        data-testid="fairlight-delay-pingpong"
                        aria-label="ディレイ Ping-Pong ステレオ切替"
                        aria-pressed={chain.spatial.delay.pingPong}
                        disabled={chainBypassed}
                        onClick={() =>
                          commitChain({
                            ...chain,
                            activePresetId: null,
                            spatial: {
                              ...chain.spatial,
                              delay: {
                                ...chain.spatial.delay,
                                enabled: true,
                                pingPong: !chain.spatial.delay.pingPong,
                              },
                            },
                          })
                        }
                        className={`shrink-0 whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[10px] font-semibold disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          chain.spatial.delay.pingPong
                            ? "border-transparent bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                        }`}
                      >
                        {chain.spatial.delay.pingPong ? "左右交互 有効" : "左右交互 無効"}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ================================================================ */}
            {/* RACK 4: Pitch & Time Stretch + Volume/Pan Automation Envelope    */}
            {/* ================================================================ */}
            {showPitchAuto && (
              <div
                data-testid="fairlight-pitch-automation-rack"
                className="grid shrink-0 grid-cols-1 gap-2 lg:grid-cols-12"
              >
                {/* Pitch Shift & Time Stretch + Output Trim */}
                <div className="overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] lg:col-span-4">
                  <ModuleHeader
                    title="音程・再生速度"
                    subtitle="ピッチ・タイム調整"
                    enabled={chain.pitchTime.enabled}
                    disabled={chainBypassed}
                    toggleLabel="ピッチとタイムストレッチ有効切替"
                    onToggle={() =>
                      commitChain({
                        ...chain,
                        activePresetId: null,
                        pitchTime: { ...chain.pitchTime, enabled: !chain.pitchTime.enabled },
                      })
                    }
                  />
                  <div className="space-y-1.5 p-2">
                    <PrecisionSlider
                      label="音程 (半音)"
                      value={chain.pitchTime.pitchSemitones}
                      min={-12}
                      max={12}
                      step={1}
                      defaultValue={0}
                      unit=" st"
                      bipolar
                      precision={0}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            pitchTime: {
                              ...chain.pitchTime,
                              enabled: true,
                              pitchSemitones: next,
                            },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            pitchTime: {
                              ...chain.pitchTime,
                              enabled: true,
                              pitchSemitones: next,
                            },
                          },
                          { immediate: true },
                        )
                      }
                    />
                    <PrecisionSlider
                      label="微調整 (セント)"
                      value={chain.pitchTime.pitchCents}
                      min={-100}
                      max={100}
                      step={1}
                      defaultValue={0}
                      unit=" ct"
                      bipolar
                      precision={0}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            pitchTime: { ...chain.pitchTime, enabled: true, pitchCents: next },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            pitchTime: { ...chain.pitchTime, enabled: true, pitchCents: next },
                          },
                          { immediate: true },
                        )
                      }
                    />
                    <PrecisionSlider
                      label="再生速度 (倍速)"
                      value={chain.pitchTime.timeStretch}
                      min={0.5}
                      max={2.0}
                      step={0.05}
                      defaultValue={1.0}
                      unit="x"
                      precision={2}
                      disabled={chainBypassed}
                      onChange={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            pitchTime: { ...chain.pitchTime, enabled: true, timeStretch: next },
                          },
                          { immediate: false },
                        )
                      }
                      onCommit={(next) =>
                        commitChain(
                          {
                            ...chain,
                            activePresetId: null,
                            pitchTime: { ...chain.pitchTime, enabled: true, timeStretch: next },
                          },
                          { immediate: true },
                        )
                      }
                    />
                    <div className="flex items-center justify-between pt-0.5">
                      <span className="text-[10px] text-[var(--text-secondary)]">
                        テンポ変更時のピッチ維持
                      </span>
                      <button
                        type="button"
                        data-testid="fairlight-preserve-pitch"
                        aria-label="ピッチ維持トグル"
                        aria-pressed={chain.pitchTime.preservePitch}
                        disabled={chainBypassed}
                        onClick={() =>
                          commitChain({
                            ...chain,
                            activePresetId: null,
                            pitchTime: {
                              ...chain.pitchTime,
                              preservePitch: !chain.pitchTime.preservePitch,
                            },
                          })
                        }
                        className={`shrink-0 whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[10px] font-semibold disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          chain.pitchTime.preservePitch
                            ? "border-transparent bg-[var(--status-ok)]/20 text-[var(--status-ok)] ring-1 ring-inset ring-[var(--status-ok)]/60"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                        }`}
                      >
                        {chain.pitchTime.preservePitch ? "ピッチ維持 有効" : "ピッチ連動"}
                      </button>
                    </div>

                    <div className="border-t border-[var(--border-subtle)] pt-1.5">
                      <div className="flex items-center gap-1.5">
                        <Gauge className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                        <div className="flex-1">
                          <PrecisionSlider
                            label="出力トリム"
                            value={chain.outputGainDb}
                            min={-48}
                            max={24}
                            step={0.5}
                            defaultValue={0}
                            unit=" dB"
                            bipolar
                            precision={1}
                            disabled={chainBypassed}
                            onChange={(next) =>
                              commitChain(
                                { ...chain, activePresetId: null, outputGainDb: next },
                                { immediate: false },
                              )
                            }
                            onCommit={(next) =>
                              commitChain(
                                { ...chain, activePresetId: null, outputGainDb: next },
                                { immediate: true },
                              )
                            }
                          />
                        </div>
                      </div>
                    </div>

                    {/* Equal-Power Clip Crossfade In / Out (ms) */}
                    <div
                      data-testid="fairlight-crossfade-section"
                      data-crossfade-in-ms={effectiveCrossfade.crossfadeInMs}
                      data-crossfade-out-ms={effectiveCrossfade.crossfadeOutMs}
                      className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5"
                    >
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="font-semibold text-[var(--text-primary)]">
                          等電力クロスフェード
                        </span>
                        <span className="font-timecode text-[10px] text-[var(--text-muted)]">
                          入 {effectiveCrossfade.crossfadeInMs}ms / 出{" "}
                          {effectiveCrossfade.crossfadeOutMs}ms
                        </span>
                      </div>
                      <PrecisionSlider
                        label="クロスフェード入 (ms)"
                        value={effectiveCrossfade.crossfadeInMs}
                        min={0}
                        max={Math.min(10_000, effectiveDurationMs)}
                        step={10}
                        defaultValue={0}
                        unit=" ms"
                        precision={0}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitCrossfade(
                            normalizeCrossfadeForDuration(
                              next,
                              effectiveCrossfade.crossfadeOutMs,
                              effectiveDurationMs,
                              "in",
                            ),
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitCrossfade(
                            normalizeCrossfadeForDuration(
                              next,
                              effectiveCrossfade.crossfadeOutMs,
                              effectiveDurationMs,
                              "in",
                            ),
                            { immediate: true },
                          )
                        }
                      />
                      <PrecisionSlider
                        label="クロスフェード出 (ms)"
                        value={effectiveCrossfade.crossfadeOutMs}
                        min={0}
                        max={Math.min(10_000, effectiveDurationMs)}
                        step={10}
                        defaultValue={0}
                        unit=" ms"
                        precision={0}
                        disabled={chainBypassed}
                        onChange={(next) =>
                          commitCrossfade(
                            normalizeCrossfadeForDuration(
                              effectiveCrossfade.crossfadeInMs,
                              next,
                              effectiveDurationMs,
                              "out",
                            ),
                            { immediate: false },
                          )
                        }
                        onCommit={(next) =>
                          commitCrossfade(
                            normalizeCrossfadeForDuration(
                              effectiveCrossfade.crossfadeInMs,
                              next,
                              effectiveDurationMs,
                              "out",
                            ),
                            { immediate: true },
                          )
                        }
                      />
                    </div>
                  </div>
                </div>

                {/* Interactive Volume Automation Envelope & Auto-Ducking Curve Editor */}
                <AudioAutomationEnvelopePanel
                  durationMs={effectiveDurationMs}
                  volumeEnabled={chain.volumeAutomation.enabled}
                  volumePoints={effectiveVolumeAutomationPoints}
                  onVolumeChange={handleVolumeAutomationEnvelopeChange}
                  panLane={chain.panAutomation}
                  onPanLaneChange={(nextPan) =>
                    commitChain({
                      ...chain,
                      activePresetId: null,
                      panAutomation: nextPan,
                    })
                  }
                  speechRanges={speechRanges}
                  duckingOptions={duckingCurveOptions}
                  onDuckingOptionsChange={onDuckingCurveOptionsChange}
                  disabled={chainBypassed}
                  className="lg:col-span-8"
                />
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
