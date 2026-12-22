import {
  AudioWaveform,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Clock,
  Copy,
  Download,
  FileUp,
  FolderOpen,
  MessageSquareText,
  Paintbrush,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import { type ChangeEvent, type DragEvent, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  DEFAULT_SUBTITLE_STYLE,
  PROJECT_ASPECT_PRESETS,
  SUBTITLE_ANIMATION_OPTIONS,
  SUBTITLE_POSITION_OPTIONS,
} from "../../app/studioTypes";
import { formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  SubtitleAnimationDto,
  SubtitleCueDto,
  SubtitlePositionDto,
} from "../../generated/bindings";
import { FontWarningBanner } from "../inspector/FontWarningBanner";
import {
  type FontResolutionDiagnostic,
  useFontResolutionDiagnostic,
} from "../inspector/fontDiagnostics";
import { listAvailableSubtitleDefaultPresets } from "../presets/scenePresetsClient";
import { scenePresetsStoreActions, useScenePresetsState } from "../presets/scenePresetsStore";
import { formatKaraokeSummaryBadge, KaraokeSubtitlePanel } from "./KaraokeSubtitlePanel";
import {
  getKaraokeStylePreset,
  type KaraokePresetId,
  type KaraokeSubtitleConfig,
  presetToSubtitleStylePatch,
} from "./karaokeSubtitleEngine";
import {
  karaokeSubtitleActions,
  resolveKaraokeCueConfig,
  useKaraokeSubtitleStore,
} from "./karaokeSubtitleStore";
import {
  type AudioContextDecodeLike,
  alignScriptLinesToSpeechRegions,
  computeJumpCutPlanFromSilence,
  DEFAULT_FALLBACK_DURATION_MS,
  DEFAULT_MAX_CHARS_PER_LINE,
  DEFAULT_MIN_KEEP_SILENCE_MS,
  DEFAULT_MIN_SILENCE_MS,
  DEFAULT_MIN_SPEECH_MS,
  DEFAULT_SPEECH_PAD_MS,
  DEFAULT_SPEECH_THRESHOLD_DB,
  decodeAudioFileToMonoPcm,
  detectSpeechRegionsFromPcm,
  type JumpCutPlan,
  type SpeechRegionDetectionResult,
} from "./speechSubtitleAligner";
import {
  applyStyleToAllCues,
  countOverlappingSubtitlePairs,
  exportSubtitlesToSrt,
  exportSubtitlesToVtt,
  parseSubtitleFile,
  resolveSubtitleOverlaps,
  SUBTITLE_FONT_FAMILY_OPTIONS,
  shiftSubtitleCuesTiming,
} from "./subtitleFileCodec";
import {
  evaluateSubtitleTypewriterAt,
  resolveTypewriterRevealDurationMs,
  validateSubtitleAnimationSpec,
} from "./subtitleLayoutParity";
import {
  createTitleTemplatesPanelActions,
  TitleTemplatesPanel,
  type TitleTemplatesPanelActions,
} from "./TitleTemplatesPanel";
import {
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  type TitleInsertionPayload,
  type TitleTemplateCategory,
  type TitleTemplateDefinition,
  type TitleTemplateOverrides,
} from "./titleTemplatesEngine";

export type SubtitleInspectorView = "editor" | "templates";

export interface SubtitleInspectorTabProps {
  studio: StudioStateController;
  initialView?: SubtitleInspectorView;
  titleTemplatesStorage?: Storage | null;
  initialCustomTemplates?: readonly TitleTemplateDefinition[];
  initialSelectedTemplateId?: string;
  initialTemplateCategory?: TitleTemplateCategory | "all";
  initialTemplateOverrides?: TitleTemplateOverrides;
  initialAutoCapOpen?: boolean;
  initialKaraokeOpen?: boolean;
  initialAutoCapScript?: string;
  initialSpeechAnalysis?: SpeechRegionDetectionResult | null;
  audioContextFactory?: () => AudioContextDecodeLike | null;
  fontDiagnosticOverride?: FontResolutionDiagnostic | null;
}

export interface InsertAlignedSubtitlesResult {
  readonly cues: SubtitleCueDto[];
  readonly usedSpeechRegions: boolean;
  readonly notice: string;
}

export interface SpeechAutoCapSectionProps {
  readonly open: boolean;
  readonly onToggleOpen: () => void;
  readonly scriptText: string;
  readonly onChangeScriptText: (value: string) => void;
  readonly thresholdDb: number;
  readonly onChangeThresholdDb: (value: number) => void;
  readonly minSilenceMs: number;
  readonly onChangeMinSilenceMs: (value: number) => void;
  readonly maxCharsPerLine: number;
  readonly onChangeMaxCharsPerLine: (value: number) => void;
  readonly analyzedFileName: string | null;
  readonly speechAnalysis: SpeechRegionDetectionResult | null;
  readonly jumpCutPlan: JumpCutPlan | null;
  readonly fallbackDurationMs: number;
  readonly previewCues: readonly SubtitleCueDto[];
  readonly statusMessage: string | null;
  readonly busy: boolean;
  readonly canGenerate: boolean;
  readonly onTriggerAudioSelect: () => void;
  readonly onGenerate: () => void;
}

export interface InsertTitleTemplateResult {
  readonly cue: SubtitleCueDto;
  readonly payload: TitleInsertionPayload;
  readonly notice: string;
}

export interface SubtitleTitleTemplatesBridge extends TitleTemplatesPanelActions {
  readonly insertSelectedTitleToTimeline: () => Promise<InsertTitleTemplateResult | null>;
}

const QUICK_OFFSET_PRESETS_MS: readonly number[] = [-500, -100, 100, 500];

export function resolveSubtitleCanvasDimensions(studio: StudioStateController): {
  readonly width: number;
  readonly height: number;
} {
  const preset = PROJECT_ASPECT_PRESETS.find((item) => item.id === studio.monitorAspectId);
  if (preset && studio.monitorAspectId !== "landscape_16_9") {
    return { width: preset.width, height: preset.height };
  }
  if (studio.project?.canvas.width && studio.project?.canvas.height) {
    return {
      width: studio.project.canvas.width,
      height: studio.project.canvas.height,
    };
  }
  return preset
    ? { width: preset.width, height: preset.height }
    : { width: DEFAULT_CANVAS_WIDTH, height: DEFAULT_CANVAS_HEIGHT };
}

function buildUniqueSubtitleCueId(baseId: string, existingCues: readonly SubtitleCueDto[]): string {
  const existingIds = new Set(existingCues.map((cue) => cue.id));
  if (!existingIds.has(baseId)) {
    return baseId;
  }
  let suffix = 2;
  while (existingIds.has(`${baseId}_${suffix}`)) {
    suffix += 1;
  }
  return `${baseId}_${suffix}`;
}

export async function insertTitleTemplateToTimeline(
  studio: StudioStateController,
  payload: TitleInsertionPayload,
): Promise<InsertTitleTemplateResult | null> {
  if (!studio.timeline) return null;
  const subtitleTrack = studio.timeline.tracks.find((track) => track.kind === "subtitle") ?? null;
  if (!subtitleTrack) {
    await studio.addTrack("subtitle");
  }

  const existingCues = subtitleTrack?.subtitleCues ?? [];
  const cueId = buildUniqueSubtitleCueId(payload.subtitleCue.id, existingCues);
  const cue: SubtitleCueDto = {
    ...payload.subtitleCue,
    id: cueId,
    style: { ...payload.subtitleCue.style },
  };

  await studio.upsertSubtitleCue(cue);
  studio.setSelectedSubtitleCueId(cue.id);

  const durationLabel = (payload.durationMs / 1000).toFixed(1);
  const notice = `タイトル「${payload.primaryText}」を ${formatRulerLabel(cue.startMs)}（${durationLabel}秒）へ挿入しました`;
  return { cue, payload, notice };
}

export function createSubtitleTitleTemplatesBridge(
  studio: StudioStateController,
  options?: {
    readonly storage?: Storage | null;
    readonly initialCustomTemplates?: readonly TitleTemplateDefinition[];
    readonly initialCategory?: TitleTemplateCategory | "all";
    readonly initialQuery?: string;
    readonly initialSelectedTemplateId?: string;
    readonly initialOverrides?: TitleTemplateOverrides;
    readonly onCustomTemplatesChange?: (templates: TitleTemplateDefinition[]) => void;
  },
): SubtitleTitleTemplatesBridge {
  const dims = resolveSubtitleCanvasDimensions(studio);
  const actions = createTitleTemplatesPanelActions({
    canvasWidth: dims.width,
    canvasHeight: dims.height,
    playheadMs: Math.max(0, Math.round(studio.playheadMs)),
    storage: options?.storage,
    initialCustomTemplates: options?.initialCustomTemplates,
    initialCategory: options?.initialCategory,
    initialQuery: options?.initialQuery,
    initialSelectedTemplateId: options?.initialSelectedTemplateId,
    initialOverrides: options?.initialOverrides,
    onCustomTemplatesChange: options?.onCustomTemplatesChange,
  });

  return {
    ...actions,
    async insertSelectedTitleToTimeline() {
      const payload = actions.insertSelectedTitle();
      return insertTitleTemplateToTimeline(studio, payload);
    },
  };
}

export async function applyAutoAlignedSubtitlesToTimeline(
  studio: StudioStateController,
  cues: readonly SubtitleCueDto[],
  options?: {
    readonly usedSpeechRegions?: boolean;
    readonly jumpCutSummary?: string;
  },
): Promise<InsertAlignedSubtitlesResult | null> {
  if (!studio.timeline || cues.length === 0) return null;
  const subtitleTrack = studio.timeline.tracks.find((track) => track.kind === "subtitle") ?? null;
  if (!subtitleTrack) {
    await studio.addTrack("subtitle");
  }

  const runningExisting: SubtitleCueDto[] = [...(subtitleTrack?.subtitleCues ?? [])];
  const inserted: SubtitleCueDto[] = [];

  for (const draft of cues) {
    const uniqueId = buildUniqueSubtitleCueId(draft.id, runningExisting);
    const cue: SubtitleCueDto = {
      ...draft,
      id: uniqueId,
      style: { ...draft.style },
    };
    await studio.upsertSubtitleCue(cue);
    runningExisting.push(cue);
    inserted.push(cue);
  }

  if (inserted.length > 0) {
    studio.setSelectedSubtitleCueId(inserted[0].id);
  }

  const usedSpeechRegions = Boolean(options?.usedSpeechRegions);
  const modeLabel = usedSpeechRegions ? "発話区間へ自動整列し" : "タイムライン尺へ均等整列し";
  const jumpCutNote =
    usedSpeechRegions && options?.jumpCutSummary && options.jumpCutSummary !== "無音カット対象なし"
      ? `（${options.jumpCutSummary}）`
      : "";
  const notice = `${modeLabel}、${inserted.length} 件の字幕をタイムラインへ配置しました${jumpCutNote}`;

  return {
    cues: inserted,
    usedSpeechRegions,
    notice,
  };
}

export function SpeechAutoCapSection({
  open,
  onToggleOpen,
  scriptText,
  onChangeScriptText,
  thresholdDb,
  onChangeThresholdDb,
  minSilenceMs,
  onChangeMinSilenceMs,
  maxCharsPerLine,
  onChangeMaxCharsPerLine,
  analyzedFileName,
  speechAnalysis,
  jumpCutPlan,
  fallbackDurationMs,
  previewCues,
  statusMessage,
  busy,
  canGenerate,
  onTriggerAudioSelect,
  onGenerate,
}: SpeechAutoCapSectionProps) {
  const speechCount = speechAnalysis?.speechRegions.length ?? 0;
  const silenceCount = speechAnalysis?.silenceRegions.length ?? 0;
  const durationMs = speechAnalysis?.durationMs ?? fallbackDurationMs;

  return (
    <div
      data-testid="speech-autocap-section"
      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
    >
      <button
        type="button"
        data-testid="speech-autocap-toggle"
        aria-expanded={open}
        onClick={onToggleOpen}
        className="flex w-full items-center justify-between gap-1.5 px-2 py-1.5 text-left text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
          )}
          <AudioWaveform className="h-3 w-3 shrink-0 text-[#65b5ff]" />
          <span className="truncate">音声から自動字幕配置（台本整列・無音検出）</span>
        </span>
        {speechCount > 0 && (
          <span className="shrink-0 rounded-[2px] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--accent-focus)] tabular-nums">
            発話 {speechCount}
          </span>
        )}
      </button>

      {open && (
        <div
          data-testid="speech-autocap-panel"
          className="space-y-2 border-t border-[var(--border-subtle)] p-2"
        >
          {/* Script textarea */}
          <label className="block space-y-1">
            <span className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
              <span>台本・文字起こしテキスト</span>
              {previewCues.length > 0 && (
                <span className="text-[9px] text-[var(--text-muted)] tabular-nums">
                  分割予定 {previewCues.length} 件
                </span>
              )}
            </span>
            <textarea
              rows={4}
              data-testid="speech-autocap-script"
              aria-label="自動字幕配置用の台本テキスト"
              value={scriptText}
              onChange={(e) => onChangeScriptText(e.target.value)}
              placeholder={
                "台本・文字起こしを貼り付け（改行・句読点「。！？」で自動分割）\n例：こんにちは、Shitateyaです。\n音声から発話区間を自動検出して字幕を配置します。"
              }
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 text-[11px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
            />
          </label>

          {/* Sensitivity & line-wrap controls */}
          <div className="grid grid-cols-3 gap-1.5 text-[10px]">
            <label className="space-y-0.5">
              <span className="block text-[9px] text-[var(--text-secondary)]">しきい値 (dB)</span>
              <input
                type="number"
                step={1}
                min={-70}
                max={-5}
                data-testid="speech-autocap-threshold-db"
                aria-label="しきい値 dB"
                value={thresholdDb}
                onChange={(e) => {
                  const val = Number.parseFloat(e.target.value);
                  if (!Number.isNaN(val)) onChangeThresholdDb(val);
                }}
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
              />
            </label>
            <label className="space-y-0.5">
              <span className="block text-[9px] text-[var(--text-secondary)]">最小無音 (ms)</span>
              <input
                type="number"
                step={20}
                min={60}
                max={5000}
                data-testid="speech-autocap-min-silence"
                aria-label="最小無音 ms"
                value={minSilenceMs}
                onChange={(e) => {
                  const val = Number.parseInt(e.target.value, 10);
                  if (!Number.isNaN(val)) onChangeMinSilenceMs(val);
                }}
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
              />
            </label>
            <label className="space-y-0.5">
              <span className="block text-[9px] text-[var(--text-secondary)]">1行最大文字数</span>
              <input
                type="number"
                step={1}
                min={6}
                max={60}
                data-testid="speech-autocap-max-chars"
                aria-label="1行最大文字数"
                value={maxCharsPerLine}
                onChange={(e) => {
                  const val = Number.parseInt(e.target.value, 10);
                  if (!Number.isNaN(val)) onChangeMaxCharsPerLine(val);
                }}
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
              />
            </label>
          </div>

          {/* Audio analysis trigger */}
          <button
            type="button"
            disabled={busy}
            data-testid="speech-autocap-analyze-btn"
            onClick={onTriggerAudioSelect}
            className="flex h-[24px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:opacity-40"
          >
            <AudioWaveform className="h-3 w-3 text-[#65b5ff]" />
            <span>音声ファイルから発話区間を解析</span>
          </button>

          {/* Live Speech-Region & Dead-Air Preview */}
          <div
            data-testid="speech-autocap-preview"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
          >
            {speechAnalysis ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[9px]">
                  <span className="text-[var(--text-secondary)] tabular-nums">
                    {analyzedFileName ? `${analyzedFileName} · ` : ""}
                    発話区間 {speechCount} 件 / 無音 {silenceCount} 件
                  </span>
                  {jumpCutPlan && (
                    <span
                      data-testid="speech-autocap-deadair-summary"
                      className="flex items-center gap-1 rounded-[2px] bg-[#1e3a2f] px-1.5 py-0.5 font-medium text-[#6ee7b7] tabular-nums"
                    >
                      <Scissors className="h-2.5 w-2.5" />
                      <span>{jumpCutPlan.summaryLabel}</span>
                    </span>
                  )}
                </div>

                {/* Mini visual speech/silence timeline strip */}
                {durationMs > 0 && speechCount > 0 && (
                  <div
                    role="img"
                    aria-label="発話区間プレビュー帯"
                    className="relative h-2.5 w-full overflow-hidden rounded-[2px] bg-[var(--bg-panel)]"
                  >
                    {speechAnalysis.speechRegions.map((region) => {
                      const leftPct = Math.max(
                        0,
                        Math.min(100, (region.startMs / durationMs) * 100),
                      );
                      const widthPct = Math.max(
                        1,
                        Math.min(
                          100 - leftPct,
                          ((region.endMs - region.startMs) / durationMs) * 100,
                        ),
                      );
                      return (
                        <span
                          key={`${region.startMs}-${region.endMs}`}
                          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          className="absolute top-0 bottom-0 bg-[#38bdf8]/80"
                        />
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <p className="text-[9px] text-[var(--text-muted)]">
                音声未読込のため、タイムライン尺（{(fallbackDurationMs / 1000).toFixed(1)}
                秒）へ均等整列します。音声ファイルを選ぶと発話タイミング・無音カット試算を反映できます。
              </p>
            )}

            {previewCues.length > 0 && (
              <div className="max-h-[84px] space-y-0.5 overflow-y-auto border-t border-[var(--border-subtle)] pt-1">
                {previewCues.slice(0, 4).map((cue) => (
                  <div
                    key={cue.id}
                    className="flex items-baseline justify-between gap-1.5 text-[9px]"
                  >
                    <span className="shrink-0 text-[#e0a84f] tabular-nums">
                      {formatRulerLabel(cue.startMs)}–{formatRulerLabel(cue.endMs)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
                      {cue.text.replace(/\n/g, " / ")}
                    </span>
                  </div>
                ))}
                {previewCues.length > 4 && (
                  <div className="text-right text-[9px] text-[var(--text-muted)]">
                    ほか {previewCues.length - 4} 件
                  </div>
                )}
              </div>
            )}
          </div>

          {statusMessage && (
            <div
              role="status"
              data-testid="speech-autocap-status"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[9px] text-[var(--accent-focus)]"
            >
              {statusMessage}
            </div>
          )}

          {/* Batch generate & insert CTA */}
          <button
            type="button"
            disabled={!canGenerate || busy}
            data-testid="speech-autocap-generate-btn"
            onClick={onGenerate}
            className="flex h-[26px] w-full items-center justify-center gap-1.5 rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] hover:brightness-110 disabled:opacity-40"
          >
            <Wand2 className="h-3 w-3" />
            <span>字幕を一括生成してタイムラインへ配置</span>
          </button>
        </div>
      )}
    </div>
  );
}

export function SubtitleInspectorTab({
  studio,
  initialView = "editor",
  titleTemplatesStorage,
  initialCustomTemplates,
  initialSelectedTemplateId,
  initialTemplateCategory,
  initialTemplateOverrides,
  initialAutoCapOpen = false,
  initialKaraokeOpen = false,
  initialAutoCapScript = "",
  initialSpeechAnalysis = null,
  audioContextFactory,
  fontDiagnosticOverride,
}: SubtitleInspectorTabProps) {
  const [activeView, setActiveView] = useState<SubtitleInspectorView>(initialView);
  const [titleInsertFeedback, setTitleInsertFeedback] = useState<{
    notice: string;
    cueId: string;
  } | null>(null);
  const [newText, setNewText] = useState("");
  const [srtPanelOpen, setSrtPanelOpen] = useState(false);
  const [srtBuffer, setSrtBuffer] = useState("");
  const [srtStatus, setSrtStatus] = useState<string | null>(null);
  const [replaceOnImport, setReplaceOnImport] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [offsetInputMs, setOffsetInputMs] = useState("500");
  const [batchBusy, setBatchBusy] = useState(false);
  const [autoCapOpen, setAutoCapOpen] = useState(initialAutoCapOpen);
  const [karaokeOpen, setKaraokeOpen] = useState(initialKaraokeOpen);
  const [karaokeStatus, setKaraokeStatus] = useState<string | null>(null);
  const [autoCapScript, setAutoCapScript] = useState(initialAutoCapScript);
  const [thresholdDb, setThresholdDb] = useState(DEFAULT_SPEECH_THRESHOLD_DB);
  const [minSilenceMs, setMinSilenceMs] = useState(DEFAULT_MIN_SILENCE_MS);
  const [maxCharsPerLine, setMaxCharsPerLine] = useState(DEFAULT_MAX_CHARS_PER_LINE);
  const [decodedAudio, setDecodedAudio] = useState<{
    samples: Float32Array;
    sampleRate: number;
    durationMs: number;
    fileName: string;
  } | null>(null);
  const [seededAnalysis, setSeededAnalysis] = useState<SpeechRegionDetectionResult | null>(
    initialSpeechAnalysis,
  );
  const [autoCapStatus, setAutoCapStatus] = useState<string | null>(null);
  const [autoCapBusy, setAutoCapBusy] = useState(false);
  const [typewriterDraft, setTypewriterDraft] = useState<{
    cueId: string;
    rawValue: string;
  } | null>(null);
  const [pendingAnimationError, setPendingAnimationError] = useState<{
    cueId: string;
    message: string;
  } | null>(null);
  const scenePresetsState = useScenePresetsState();
  const subtitleDefaultPresetOptions = useMemo(
    () => listAvailableSubtitleDefaultPresets(scenePresetsState.presets),
    [scenePresetsState.presets],
  );
  const [selectedDefaultPresetId, setSelectedDefaultPresetId] = useState<string>(
    () => subtitleDefaultPresetOptions[0]?.id ?? "builtin_subtitle_standard_bottom",
  );
  const [applyDefaultToExisting, setApplyDefaultToExisting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioFileInputRef = useRef<HTMLInputElement>(null);

  const timeline = studio.timeline;
  const projectId = studio.project?.id ?? null;
  const karaokeStore = useKaraokeSubtitleStore();
  const subtitleTrack = timeline?.tracks.find((t) => t.kind === "subtitle") ?? null;
  const cues = subtitleTrack?.subtitleCues ?? [];
  const selectedCue: SubtitleCueDto | null =
    cues.find((c) => c.id === studio.selectedSubtitleCueId) ?? cues[0] ?? null;
  const activeKaraokeConfig = resolveKaraokeCueConfig(
    karaokeStore,
    projectId,
    selectedCue?.id ?? null,
  );
  const karaokeBadge = formatKaraokeSummaryBadge(activeKaraokeConfig);
  const subtitleFontDiagnostic = useFontResolutionDiagnostic(
    selectedCue?.style.fontFamily ?? null,
    selectedCue?.text ?? null,
    "subtitle",
    selectedCue ? fontDiagnosticOverride : undefined,
  );
  const overlapCount = countOverlappingSubtitlePairs(cues);

  const fallbackTimelineDurationMs =
    timeline && timeline.totalDurationMs > 0
      ? timeline.totalDurationMs
      : DEFAULT_FALLBACK_DURATION_MS;

  const speechAnalysis = useMemo<SpeechRegionDetectionResult | null>(() => {
    if (decodedAudio) {
      return detectSpeechRegionsFromPcm(decodedAudio.samples, decodedAudio.sampleRate, {
        thresholdDb,
        minSpeechMs: DEFAULT_MIN_SPEECH_MS,
        minSilenceMs,
        padMs: DEFAULT_SPEECH_PAD_MS,
      });
    }
    return seededAnalysis;
  }, [decodedAudio, seededAnalysis, thresholdDb, minSilenceMs]);

  const jumpCutPlan = useMemo<JumpCutPlan | null>(() => {
    if (!speechAnalysis) return null;
    return computeJumpCutPlanFromSilence(
      speechAnalysis.durationMs,
      speechAnalysis.silenceRegions,
      DEFAULT_MIN_KEEP_SILENCE_MS,
    );
  }, [speechAnalysis]);

  const activeBaseStyle =
    selectedCue?.style ?? subtitleTrack?.defaultSubtitleStyle ?? DEFAULT_SUBTITLE_STYLE;
  const autoCapPreviewCues = useMemo<SubtitleCueDto[]>(() => {
    if (!autoCapScript.trim()) return [];
    return alignScriptLinesToSpeechRegions(autoCapScript, speechAnalysis?.speechRegions ?? [], {
      maxCharsPerLine,
      defaultDurationMs: speechAnalysis?.durationMs || fallbackTimelineDurationMs,
      baseStyle: activeBaseStyle,
    });
  }, [autoCapScript, speechAnalysis, maxCharsPerLine, fallbackTimelineDurationMs, activeBaseStyle]);

  const fontOptions =
    selectedCue &&
    !SUBTITLE_FONT_FAMILY_OPTIONS.some((opt) => opt.id === selectedCue.style.fontFamily)
      ? [
          ...SUBTITLE_FONT_FAMILY_OPTIONS,
          { id: selectedCue.style.fontFamily, label: selectedCue.style.fontFamily },
        ]
      : SUBTITLE_FONT_FAMILY_OPTIONS;

  const triggerTextDownload = (content: string, extension: "srt" | "vtt") => {
    if (!content.trim() || typeof Blob === "undefined" || typeof URL === "undefined") return;
    try {
      const mime = extension === "vtt" ? "text/vtt;charset=utf-8" : "text/plain;charset=utf-8";
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${studio.project?.name ?? "subtitles"}.${extension}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      // Fallback: text stays visible in buffer for manual copy
    }
  };

  const handleAddCue = () => {
    const trimmed = newText.trim();
    if (!trimmed) return;
    const startMs = Math.round(studio.playheadMs);
    const id = `cue_${Date.now().toString(36)}`;
    void studio.upsertSubtitleCue({
      id,
      startMs,
      endMs: startMs + 3500,
      text: trimmed,
      style: {
        ...(subtitleTrack?.defaultSubtitleStyle ?? selectedCue?.style ?? DEFAULT_SUBTITLE_STYLE),
      },
    });
    setNewText("");
  };

  const handleApplyTrackDefaultPreset = async () => {
    if (!projectId || batchBusy) return;
    setBatchBusy(true);
    try {
      const result = await scenePresetsStoreActions.applySubtitleDefault(
        {
          projectId,
          presetId: selectedDefaultPresetId,
          trackId: subtitleTrack?.id ?? null,
          applyToExistingCues: applyDefaultToExisting,
        },
        timeline ? { timeline } : undefined,
      );
      if (result) {
        if (applyDefaultToExisting && cues.length > 0) {
          for (const cue of cues) {
            await studio.upsertSubtitleCue({
              ...cue,
              style: { ...result.style },
            });
          }
        }
        setSrtStatus(
          result.updatedCueCount > 0
            ? `字幕トラックの既定デザインを「${result.presetName}」に設定し、既存字幕 ${result.updatedCueCount} 件へ反映しました`
            : `字幕トラックの既定デザインを「${result.presetName}」に設定しました`,
        );
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const updateSelectedCue = (patch: Partial<SubtitleCueDto>) => {
    if (!selectedCue) return;
    const nextStart = Math.max(0, Math.round(patch.startMs ?? selectedCue.startMs));
    const nextEnd = Math.max(nextStart + 200, Math.round(patch.endMs ?? selectedCue.endMs));
    const nextDurationMs = nextEnd - nextStart;
    const nextValidation = validateSubtitleAnimationSpec({
      animation: selectedCue.style.animation,
      cueDurationMs: nextDurationMs,
      typewriterRevealMs: selectedCue.style.typewriterRevealMs,
      hasActiveKaraoke: activeKaraokeConfig.karaokeMode !== "off",
    });
    if (!nextValidation.valid && nextValidation.message) {
      setPendingAnimationError({ cueId: selectedCue.id, message: nextValidation.message });
      return;
    }
    if (pendingAnimationError?.cueId === selectedCue.id) {
      setPendingAnimationError(null);
    }
    void studio.upsertSubtitleCue({
      ...selectedCue,
      ...patch,
      startMs: nextStart,
      endMs: nextEnd,
    });
  };

  const updateSelectedStyle = (patch: Partial<SubtitleCueDto["style"]>) => {
    if (!selectedCue) return;
    const nextStyle = {
      ...selectedCue.style,
      ...patch,
    };
    const cueDurationMs = Math.max(1, selectedCue.endMs - selectedCue.startMs);
    const validation = validateSubtitleAnimationSpec({
      animation: nextStyle.animation,
      cueDurationMs,
      typewriterRevealMs: nextStyle.typewriterRevealMs,
      hasActiveKaraoke: activeKaraokeConfig.karaokeMode !== "off",
    });
    if (!validation.valid && validation.message) {
      setPendingAnimationError({ cueId: selectedCue.id, message: validation.message });
      return;
    }
    if (pendingAnimationError?.cueId === selectedCue.id) {
      setPendingAnimationError(null);
    }
    void studio.upsertSubtitleCue({
      ...selectedCue,
      style: nextStyle,
    });
  };

  const selectedCueDurationMs = selectedCue
    ? Math.max(1, selectedCue.endMs - selectedCue.startMs)
    : 1;
  const activeTypewriterDraftRaw =
    selectedCue && typewriterDraft?.cueId === selectedCue.id
      ? typewriterDraft.rawValue
      : selectedCue?.style.typewriterRevealMs != null
        ? String(selectedCue.style.typewriterRevealMs)
        : "";
  const parsedDraftRevealMs =
    activeTypewriterDraftRaw.trim() === "" ? null : Number(activeTypewriterDraftRaw.trim());
  const liveAnimationValidation = useMemo(() => {
    if (!selectedCue) return null;
    if (
      selectedCue.style.animation === "typewriter" &&
      activeTypewriterDraftRaw.trim() !== "" &&
      (parsedDraftRevealMs === null || Number.isNaN(parsedDraftRevealMs))
    ) {
      return {
        valid: false,
        level: "error" as const,
        code: "invalid_reveal_non_positive" as const,
        message: "タイプライターの文字送り完了時間は 1ms 以上の数値で指定してください",
      };
    }
    return validateSubtitleAnimationSpec({
      animation: selectedCue.style.animation,
      cueDurationMs: selectedCueDurationMs,
      typewriterRevealMs:
        selectedCue.style.animation === "typewriter"
          ? parsedDraftRevealMs
          : selectedCue.style.typewriterRevealMs,
      hasActiveKaraoke: activeKaraokeConfig.karaokeMode !== "off",
    });
  }, [
    selectedCue,
    selectedCueDurationMs,
    activeTypewriterDraftRaw,
    parsedDraftRevealMs,
    activeKaraokeConfig.karaokeMode,
  ]);

  const activeAnimationWarningMessage =
    (selectedCue && pendingAnimationError?.cueId === selectedCue.id
      ? pendingAnimationError.message
      : null) ??
    (liveAnimationValidation && !liveAnimationValidation.valid
      ? liveAnimationValidation.message
      : null);

  const selectedTypewriterPreview = useMemo(() => {
    if (selectedCue?.style.animation !== "typewriter") return null;
    const rawLines = selectedCue.text
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .trim()
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    return evaluateSubtitleTypewriterAt(
      selectedCue,
      rawLines.length > 0 ? rawLines : [selectedCue.text.trim()],
      studio.playheadMs,
    );
  }, [selectedCue, studio.playheadMs]);

  const handleTypewriterRevealDraftChange = (rawValue: string) => {
    if (!selectedCue) return;
    setTypewriterDraft({ cueId: selectedCue.id, rawValue });
    const trimmed = rawValue.trim();
    if (trimmed === "") {
      setPendingAnimationError(null);
      updateSelectedStyle({ typewriterRevealMs: null });
      return;
    }
    const parsed = Number(trimmed);
    const validation = validateSubtitleAnimationSpec({
      animation: "typewriter",
      cueDurationMs: selectedCueDurationMs,
      typewriterRevealMs: parsed,
      hasActiveKaraoke: activeKaraokeConfig.karaokeMode !== "off",
    });
    if (!validation.valid) {
      setPendingAnimationError(
        validation.message ? { cueId: selectedCue.id, message: validation.message } : null,
      );
      return;
    }
    setPendingAnimationError(null);
    updateSelectedStyle({ typewriterRevealMs: Math.round(parsed) });
  };

  const handleImportSubtitleText = async (
    rawText: string,
    fileName?: string,
    replace = replaceOnImport,
  ) => {
    if (!rawText.trim()) return;
    const parsed = parseSubtitleFile(rawText, {
      fileName,
      baseStyle: selectedCue?.style ?? DEFAULT_SUBTITLE_STYLE,
    });
    if (parsed.cues.length === 0) {
      setSrtStatus(
        parsed.skippedCount > 0
          ? `有効な字幕を読み込めませんでした（無効 ${parsed.skippedCount} 件）`
          : "有効な字幕キューが見つかりませんでした",
      );
      return;
    }

    const normalizedSrt = exportSubtitlesToSrt(parsed.cues);
    await studio.importSubtitlesSrt(normalizedSrt, replace);
    setSrtBuffer(rawText);
    const skipNote = parsed.skippedCount > 0 ? `（スキップ ${parsed.skippedCount} 件）` : "";
    const label = parsed.format.toUpperCase();
    setSrtStatus(`${label} から ${parsed.cues.length} 件を読み込みました${skipNote}`);
  };

  const handleSubtitleFile = async (file: File | null | undefined) => {
    if (!file) return;
    try {
      const content = await file.text();
      await handleImportSubtitleText(content, file.name, replaceOnImport);
    } catch {
      setSrtStatus(`ファイルの読み込みに失敗しました: ${file.name}`);
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    void handleSubtitleFile(file);
  };

  const handleDropSubtitleFile = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragOver(false);
    const file = event.dataTransfer?.files?.[0];
    void handleSubtitleFile(file);
  };

  const handleExportSrt = async () => {
    const backendSrt = await studio.exportSubtitlesSrt();
    const srt = backendSrt?.trim() ? backendSrt : exportSubtitlesToSrt(cues);
    if (!srt.trim() && backendSrt === null && cues.length === 0) {
      setSrtStatus("字幕キューがまだありません");
      return;
    }
    setSrtBuffer(srt);
    setSrtPanelOpen(true);
    setSrtStatus(srt.trim() ? "SRT を生成・書き出しました" : "字幕キューがまだありません");
    triggerTextDownload(srt, "srt");
  };

  const handleExportVtt = () => {
    const vtt = exportSubtitlesToVtt(cues);
    setSrtBuffer(vtt);
    setSrtPanelOpen(true);
    if (cues.length === 0) {
      setSrtStatus("字幕キューがまだありません");
      return;
    }
    setSrtStatus("WebVTT を生成・書き出しました");
    triggerTextDownload(vtt, "vtt");
  };

  const handleCopySrt = async () => {
    if (!srtBuffer) return;
    try {
      await navigator.clipboard.writeText(srtBuffer);
      setSrtStatus("クリップボードへコピーしました");
    } catch {
      setSrtStatus("テキスト欄からコピーしてください");
    }
  };

  const handleApplyStyleToAll = async () => {
    if (!selectedCue || cues.length === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const styledCues = applyStyleToAllCues(cues, selectedCue.style);
      for (const cue of styledCues) {
        await studio.upsertSubtitleCue(cue);
      }
      studio.setSelectedSubtitleCueId(selectedCue.id);
      setSrtStatus(`全 ${styledCues.length} 件の字幕へスタイルを一括適用しました`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleShiftAllTiming = async (deltaMs: number) => {
    if (cues.length === 0 || batchBusy || !Number.isFinite(deltaMs)) return;
    const rounded = Math.round(deltaMs);
    if (rounded === 0) return;
    setBatchBusy(true);
    try {
      const shifted = shiftSubtitleCuesTiming(cues, rounded);
      const originalById = new Map(cues.map((cue) => [cue.id, cue]));
      for (const cue of shifted) {
        const orig = originalById.get(cue.id);
        if (!orig || orig.startMs !== cue.startMs || orig.endMs !== cue.endMs) {
          await studio.upsertSubtitleCue(cue);
        }
      }
      if (selectedCue) {
        studio.setSelectedSubtitleCueId(selectedCue.id);
      }
      const sign = rounded > 0 ? `+${rounded}` : `${rounded}`;
      setSrtStatus(`全 ${shifted.length} 件の字幕を ${sign}ms シフトしました`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleResolveOverlaps = async () => {
    if (cues.length < 2 || batchBusy) return;
    setBatchBusy(true);
    try {
      const { cues: resolved, adjustedCount } = resolveSubtitleOverlaps(cues);
      if (adjustedCount === 0) {
        setSrtStatus("重なっている字幕はありません");
        return;
      }
      const originalById = new Map(cues.map((cue) => [cue.id, cue]));
      for (const cue of resolved) {
        const orig = originalById.get(cue.id);
        if (!orig || orig.startMs !== cue.startMs || orig.endMs !== cue.endMs) {
          await studio.upsertSubtitleCue(cue);
        }
      }
      if (selectedCue) {
        studio.setSelectedSubtitleCueId(selectedCue.id);
      }
      setSrtStatus(`重なり字幕 ${adjustedCount} 件を自動整理しました`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleInsertTitleTemplate = async (payload: TitleInsertionPayload) => {
    const result = await insertTitleTemplateToTimeline(studio, payload);
    if (!result) return;
    setTitleInsertFeedback({ notice: result.notice, cueId: result.cue.id });
    setSrtStatus(result.notice);
  };

  const handleAnalyzeAudioFile = async (file: File | null | undefined) => {
    if (!file) return;
    setAutoCapBusy(true);
    try {
      const decoded = await decodeAudioFileToMonoPcm(file, {
        createAudioContext: audioContextFactory,
      });
      if (!decoded) {
        setDecodedAudio(null);
        setSeededAnalysis(null);
        setAutoCapStatus(
          `音声デコードを利用できないため、タイムライン尺（${(fallbackTimelineDurationMs / 1000).toFixed(1)}秒）へ均等整列します`,
        );
        return;
      }
      setDecodedAudio({ ...decoded, fileName: file.name });
      setSeededAnalysis(null);
      const analysis = detectSpeechRegionsFromPcm(decoded.samples, decoded.sampleRate, {
        thresholdDb,
        minSpeechMs: DEFAULT_MIN_SPEECH_MS,
        minSilenceMs,
        padMs: DEFAULT_SPEECH_PAD_MS,
      });
      const plan = computeJumpCutPlanFromSilence(
        analysis.durationMs,
        analysis.silenceRegions,
        DEFAULT_MIN_KEEP_SILENCE_MS,
      );
      setAutoCapStatus(
        `「${file.name}」から発話区間 ${analysis.speechRegions.length} 件を検出（${plan.summaryLabel}）`,
      );
    } finally {
      setAutoCapBusy(false);
    }
  };

  const handleAudioFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    void handleAnalyzeAudioFile(file);
  };

  const handleGenerateAutoAlignedSubtitles = async () => {
    if (autoCapPreviewCues.length === 0 || batchBusy || autoCapBusy || !timeline) return;
    setBatchBusy(true);
    try {
      const result = await applyAutoAlignedSubtitlesToTimeline(studio, autoCapPreviewCues, {
        usedSpeechRegions: (speechAnalysis?.speechRegions.length ?? 0) > 0,
        jumpCutSummary: jumpCutPlan?.summaryLabel,
      });
      if (!result) return;
      setAutoCapStatus(result.notice);
      setSrtStatus(result.notice);
    } finally {
      setBatchBusy(false);
    }
  };

  const syncKaraokeToBackend = async (
    config: KaraokeSubtitleConfig | null,
    targetCueId: string | null,
  ) => {
    if (targetCueId && subtitleTrack) {
      await studio.syncSubtitleKaraoke?.(subtitleTrack.id, targetCueId, config);
    } else {
      await studio.syncDefaultKaraokeSubtitle?.(config, false);
    }
  };

  const handleSelectKaraokePreset = async (presetId: KaraokePresetId) => {
    const preset = getKaraokeStylePreset(presetId);
    if (!preset) return;
    const nextConfig = karaokeSubtitleActions.applyPresetToCue(
      projectId,
      selectedCue?.id ?? null,
      presetId,
    );
    const stylePatch = presetToSubtitleStylePatch(presetId);
    if (selectedCue && stylePatch) {
      await studio.upsertSubtitleCue({
        ...selectedCue,
        style: {
          ...selectedCue.style,
          ...stylePatch,
        },
      });
    }
    await syncKaraokeToBackend(nextConfig, selectedCue?.id ?? null);
    const notice = `「${preset.name}」を選択中の字幕へ適用しました`;
    setKaraokeStatus(notice);
  };

  const handlePatchKaraokeConfig = (patch: Partial<KaraokeSubtitleConfig>) => {
    const nextConfig = karaokeSubtitleActions.patchCueConfig(
      projectId,
      selectedCue?.id ?? null,
      patch,
    );
    void syncKaraokeToBackend(nextConfig, selectedCue?.id ?? null);
    setKaraokeStatus(null);
  };

  const handleApplyKaraokeToSelected = async () => {
    if (!selectedCue || batchBusy) return;
    setBatchBusy(true);
    try {
      const nextConfig = karaokeSubtitleActions.setCueConfig(
        projectId,
        selectedCue.id,
        activeKaraokeConfig,
      );
      if (activeKaraokeConfig.presetId) {
        const stylePatch = presetToSubtitleStylePatch(activeKaraokeConfig.presetId);
        if (stylePatch) {
          await studio.upsertSubtitleCue({
            ...selectedCue,
            style: {
              ...selectedCue.style,
              ...stylePatch,
            },
          });
        }
      }
      await syncKaraokeToBackend(nextConfig, selectedCue.id);
      setKaraokeStatus("選択中の字幕へカラオケ・装飾設定を反映しました");
    } finally {
      setBatchBusy(false);
    }
  };

  const handleApplyKaraokeToAll = async () => {
    if (cues.length === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const cueIds = cues.map((cue) => cue.id);
      const nextConfig = karaokeSubtitleActions.applyConfigToAllCues(
        projectId,
        cueIds,
        activeKaraokeConfig,
      );
      const stylePatch = activeKaraokeConfig.presetId
        ? presetToSubtitleStylePatch(activeKaraokeConfig.presetId)
        : null;
      if (stylePatch) {
        for (const cue of cues) {
          await studio.upsertSubtitleCue({
            ...cue,
            style: {
              ...cue.style,
              ...stylePatch,
            },
          });
        }
      } else if (selectedCue) {
        const styledCues = applyStyleToAllCues(cues, selectedCue.style);
        for (const cue of styledCues) {
          await studio.upsertSubtitleCue(cue);
        }
      }
      await studio.syncDefaultKaraokeSubtitle?.(nextConfig, true);
      if (selectedCue) {
        studio.setSelectedSubtitleCueId(selectedCue.id);
      }
      const notice = `全 ${cues.length} 件の字幕へカラオケ・装飾設定を一括適用しました`;
      setKaraokeStatus(notice);
      setSrtStatus(notice);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleResetKaraoke = () => {
    karaokeSubtitleActions.resetCueConfig(projectId, selectedCue?.id ?? null);
    void syncKaraokeToBackend(null, selectedCue?.id ?? null);
    setKaraokeStatus("標準字幕表示へ戻しました");
  };

  const canvasDimensions = resolveSubtitleCanvasDimensions(studio);
  const currentPlayheadMs = Math.max(0, Math.round(studio.playheadMs));

  return (
    <div className="flex flex-col">
      {/* Sticky Sub-view Switcher: always stays accessible while scrolling cues, auto-cap, or templates */}
      <div
        role="tablist"
        data-testid="subtitle-inspector-subtabs"
        aria-label="字幕・タイトル表示切替"
        className="sticky top-0 z-10 flex items-stretch gap-1 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px]"
      >
        <button
          type="button"
          role="tab"
          data-testid="subtitle-subtab-editor"
          aria-selected={activeView === "editor"}
          title="字幕の追加・時刻調整・スタイル編集"
          onClick={() => setActiveView("editor")}
          className={`flex h-[24px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 font-medium transition-colors ${
            activeView === "editor"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
              : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <MessageSquareText className="h-3 w-3 shrink-0 text-[#c78d36]" />
          <span className="whitespace-nowrap">
            字幕{cues.length > 0 ? ` (${cues.length})` : ""}
          </span>
        </button>
        <button
          type="button"
          data-testid="subtitle-subtab-autocap"
          aria-pressed={activeView === "editor" && autoCapOpen}
          title="音声ファイルの発話区間から台本を自動字幕配置"
          onClick={() => {
            if (activeView !== "editor") {
              setActiveView("editor");
              setAutoCapOpen(true);
            } else {
              setAutoCapOpen((open) => !open);
            }
          }}
          className={`flex h-[24px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 font-medium transition-colors ${
            activeView === "editor" && autoCapOpen
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
              : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <AudioWaveform className="h-3 w-3 shrink-0 text-[#65b5ff]" />
          <span className="whitespace-nowrap">音声同期</span>
        </button>
        <button
          type="button"
          role="tab"
          data-testid="subtitle-subtab-templates"
          aria-selected={activeView === "templates"}
          title="モーションタイトル・テロップテンプレート一覧"
          onClick={() => setActiveView("templates")}
          className={`flex h-[24px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 font-medium transition-colors ${
            activeView === "templates"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
              : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Clapperboard className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="whitespace-nowrap">タイトル</span>
        </button>
      </div>

      <div className="space-y-2.5 p-2.5">
        {activeView === "templates" ? (
          <div data-testid="subtitle-templates-view" className="space-y-2">
            {titleInsertFeedback && (
              <div
                role="status"
                data-testid="title-insert-confirmation"
                className="flex items-center justify-between gap-1.5 rounded-[3px] border border-[var(--accent-focus)]/60 bg-[var(--accent-tint)] px-2 py-1.5 text-[10px] text-[var(--text-primary)]"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#34d399]" />
                  <span className="truncate">{titleInsertFeedback.notice}</span>
                </div>
                <button
                  type="button"
                  data-testid="title-insert-open-editor"
                  onClick={() => {
                    studio.setSelectedSubtitleCueId(titleInsertFeedback.cueId);
                    setActiveView("editor");
                  }}
                  className="shrink-0 rounded-[2px] border border-[var(--accent-focus)]/70 bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  字幕編集で確認
                </button>
              </div>
            )}

            <TitleTemplatesPanel
              canvasWidth={canvasDimensions.width}
              canvasHeight={canvasDimensions.height}
              playheadMs={currentPlayheadMs}
              storage={titleTemplatesStorage}
              initialCustomTemplates={initialCustomTemplates}
              initialSelectedTemplateId={initialSelectedTemplateId}
              initialCategory={initialTemplateCategory}
              initialOverrides={initialTemplateOverrides}
              disabled={!timeline}
              onInsertTitle={(payload) => {
                void handleInsertTitleTemplate(payload);
              }}
            />
          </div>
        ) : (
          <>
            {/* Hidden File Picker (.srt / .vtt / .ass / .txt) */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".srt,.vtt,.ass,.txt"
              aria-label="字幕ファイル選択 (.srt / .vtt / .ass)"
              onChange={handleFileInputChange}
              className="hidden"
            />

            {/* Hidden Audio File Picker for Speech-Region Detection */}
            <input
              ref={audioFileInputRef}
              type="file"
              accept="audio/*,video/*,.wav,.mp3,.m4a,.ogg,.flac,.aac,.mp4,.mov,.webm"
              aria-label="音声ファイル選択（発話区間解析）"
              onChange={handleAudioFileInputChange}
              className="hidden"
            />

            {/* Quick Add Subtitle Cue & File Import / Export Actions */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
                <span className="font-semibold">
                  汎用字幕 (Subtitle)
                  {cues.length > 0 && (
                    <span className="ml-1 text-[9px] font-normal text-[var(--text-muted)]">
                      ({cues.length}件)
                    </span>
                  )}
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSrtPanelOpen((o) => !o)}
                    title="SRT / VTT / ASS テキスト貼付・表示"
                    className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <FileUp className="h-3 w-3" />
                    <span>SRT</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportSrt()}
                    title="SRT 形式でワンクリック書き出し"
                    className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                  >
                    <Download className="h-3 w-3 text-[var(--accent-focus)]" />
                    <span>SRT 書き出し</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportVtt}
                    title="WebVTT 形式でワンクリック書き出し"
                    className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                  >
                    <Download className="h-3 w-3 text-[#65b5ff]" />
                    <span>VTT 書き出し</span>
                  </button>
                </div>
              </div>

              {/* Compact Subtitle Track Default Design Quick Bar */}
              <div
                data-testid="subtitle-track-default-bar"
                className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                  <span className="font-semibold text-[var(--text-primary)]">
                    字幕トラック既定デザイン
                  </span>
                  {subtitleTrack?.defaultSubtitleStyle && (
                    <span
                      data-testid="subtitle-track-default-badge"
                      className="rounded-[2px] border border-[var(--accent-focus)]/40 bg-[var(--accent-tint)] px-1.5 py-0 text-[9px] text-[var(--text-primary)]"
                    >
                      {subtitleTrack.defaultSubtitleStyle.fontFamily}{" "}
                      {subtitleTrack.defaultSubtitleStyle.fontSize}px
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    aria-label="字幕トラック既定デザイン選択"
                    data-testid="subtitle-track-default-select"
                    value={selectedDefaultPresetId}
                    onChange={(e) => setSelectedDefaultPresetId(e.target.value)}
                    className="h-[22px] min-w-[120px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    {subtitleDefaultPresetOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid="subtitle-track-default-apply-btn"
                    disabled={!projectId || batchBusy}
                    onClick={() => void handleApplyTrackDefaultPreset()}
                    className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:brightness-110 disabled:opacity-45"
                  >
                    既定に設定
                  </button>
                </div>
                <label className="flex items-center gap-1.5 text-[9px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    data-testid="subtitle-track-default-existing-checkbox"
                    checked={applyDefaultToExisting}
                    onChange={(e) => setApplyDefaultToExisting(e.target.checked)}
                  />
                  <span>既存字幕へも一括反映</span>
                </label>
              </div>

              {/* File Picker & Drag-and-Drop Zone */}
              <section
                aria-label="字幕ファイル読み込みエリア"
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={handleDropSubtitleFile}
                className={`flex items-center justify-between gap-1.5 rounded-[3px] border border-dashed px-2 py-1.5 text-[10px] transition-colors ${
                  isDragOver
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)]"
                }`}
              >
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-[var(--text-primary)] hover:text-[var(--accent-focus)]"
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                  <span className="truncate">字幕ファイル読込（.srt / .vtt / .ass）</span>
                </button>
                <label className="flex shrink-0 cursor-pointer items-center gap-1 text-[9px] text-[var(--text-muted)]">
                  <input
                    type="checkbox"
                    checked={replaceOnImport}
                    onChange={(e) => setReplaceOnImport(e.target.checked)}
                    aria-label="読込時に既存字幕を置換"
                    className="h-3 w-3 accent-[var(--accent-focus)]"
                  />
                  <span>置換</span>
                </label>
              </section>

              {srtStatus && (
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--accent-focus)]">
                  {srtStatus}
                </div>
              )}

              <div className="flex gap-1">
                <input
                  type="text"
                  value={newText}
                  onChange={(e) => setNewText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleAddCue();
                  }}
                  placeholder="現在時刻に字幕を追加..."
                  aria-label="新規字幕テキスト"
                  className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  onClick={handleAddCue}
                  aria-label="字幕を追加"
                  className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* SRT / VTT / ASS Text Import & Export Drawer */}
            {srtPanelOpen && (
              <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2">
                <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                  <span>SRT / VTT / ASS テキスト（貼付読込・書出）</span>
                </div>
                <textarea
                  rows={4}
                  value={srtBuffer}
                  onChange={(e) => setSrtBuffer(e.target.value)}
                  placeholder={"1\n00:00:01,000 --> 00:00:04,000\n字幕テキスト"}
                  aria-label="SRT 字幕データ"
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <div className="flex items-center justify-end gap-1">
                  <button
                    type="button"
                    onClick={() => void handleCopySrt()}
                    className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    disabled={!srtBuffer.trim()}
                    onClick={() =>
                      void handleImportSubtitleText(srtBuffer, undefined, replaceOnImport)
                    }
                    className="h-[22px] rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] hover:brightness-110 disabled:opacity-40"
                  >
                    SRT を読み込む
                  </button>
                </div>
              </div>
            )}

            {/* Collapsible Speech-Region Auto-Captioning & Dead-Air Detector */}
            <SpeechAutoCapSection
              open={autoCapOpen}
              onToggleOpen={() => setAutoCapOpen((o) => !o)}
              scriptText={autoCapScript}
              onChangeScriptText={setAutoCapScript}
              thresholdDb={thresholdDb}
              onChangeThresholdDb={setThresholdDb}
              minSilenceMs={minSilenceMs}
              onChangeMinSilenceMs={setMinSilenceMs}
              maxCharsPerLine={maxCharsPerLine}
              onChangeMaxCharsPerLine={setMaxCharsPerLine}
              analyzedFileName={decodedAudio?.fileName ?? null}
              speechAnalysis={speechAnalysis}
              jumpCutPlan={jumpCutPlan}
              fallbackDurationMs={fallbackTimelineDurationMs}
              previewCues={autoCapPreviewCues}
              statusMessage={autoCapStatus}
              busy={batchBusy || autoCapBusy}
              canGenerate={Boolean(timeline) && autoCapPreviewCues.length > 0}
              onTriggerAudioSelect={() => audioFileInputRef.current?.click()}
              onGenerate={() => void handleGenerateAutoAlignedSubtitles()}
            />

            {/* Collapsible Karaoke Highlight & Broadcast Subtitle Style Presets (Default Collapsed) */}
            <details
              data-testid="karaoke-subtitle-section"
              open={karaokeOpen}
              onToggle={(e) => setKaraokeOpen(e.currentTarget.open)}
              className="overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
            >
              <summary
                data-testid="karaoke-subtitle-summary"
                className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1.5 px-2 select-none hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden"
              >
                <span className="flex min-w-0 items-center gap-1.5 text-[10px] font-semibold text-[var(--text-primary)]">
                  {karaokeOpen ? (
                    <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                  ) : (
                    <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                  )}
                  <Sparkles className="h-3 w-3 shrink-0 text-[#f5b942]" />
                  <span className="truncate whitespace-nowrap">カラオケ強調・テロップ装飾</span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {karaokeBadge.label && (
                    <span
                      data-testid="karaoke-subtitle-summary-badge"
                      className="max-w-[96px] truncate whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--accent-focus)]"
                    >
                      {karaokeBadge.label}
                    </span>
                  )}
                  <span className="whitespace-nowrap text-[9px] text-[var(--text-muted)]">
                    {karaokeBadge.active ? "有効" : "標準"}
                  </span>
                </span>
              </summary>
              <div className="border-t border-[var(--border-subtle)] p-2">
                <KaraokeSubtitlePanel
                  config={activeKaraokeConfig}
                  selectedCue={selectedCue}
                  cueCount={cues.length}
                  playheadMs={currentPlayheadMs}
                  busy={batchBusy}
                  statusMessage={karaokeStatus}
                  onSelectPreset={(presetId) => {
                    void handleSelectKaraokePreset(presetId);
                  }}
                  onPatchConfig={handlePatchKaraokeConfig}
                  onApplyToSelected={() => {
                    void handleApplyKaraokeToSelected();
                  }}
                  onApplyToAll={() => {
                    void handleApplyKaraokeToAll();
                  }}
                  onReset={handleResetKaraoke}
                />
              </div>
            </details>

            {/* Batch Timing Offset & Overlap Cleanup Controls */}
            <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
              <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                <span className="flex items-center gap-1 font-semibold">
                  <Clock className="h-3 w-3 text-[var(--accent-focus)]" />
                  <span>全字幕の時間オフセット調整（±ms）</span>
                </span>
                {overlapCount > 0 && (
                  <span className="rounded-[2px] bg-[#5a3b18] px-1.5 py-0.5 text-[9px] text-[#ffd08a] tabular-nums">
                    重なり {overlapCount} 件
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1">
                <input
                  type="number"
                  step={50}
                  value={offsetInputMs}
                  onChange={(e) => setOffsetInputMs(e.target.value)}
                  aria-label="全字幕オフセット (ms)"
                  className="w-[74px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                />
                <span className="text-[10px] text-[var(--text-muted)]">ms</span>
                <button
                  type="button"
                  disabled={cues.length === 0 || batchBusy}
                  onClick={() => {
                    const delta = Number.parseInt(offsetInputMs, 10);
                    if (!Number.isNaN(delta)) void handleShiftAllTiming(delta);
                  }}
                  className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:opacity-40"
                >
                  オフセット適用
                </button>
              </div>

              <div className="grid grid-cols-4 gap-1">
                {QUICK_OFFSET_PRESETS_MS.map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    disabled={cues.length === 0 || batchBusy}
                    onClick={() => void handleShiftAllTiming(delta)}
                    className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[9px] text-[var(--text-secondary)] tabular-nums hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    {delta > 0 ? `+${delta}ms` : `${delta}ms`}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={cues.length < 2 || batchBusy}
                onClick={() => void handleResolveOverlaps()}
                className="flex h-[24px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:opacity-40"
              >
                <Sparkles className="h-3 w-3 text-[#e0a84f]" />
                <span>重なり字幕を自動整理</span>
              </button>
            </div>

            {/* Subtitle Cue List */}
            <div className="max-h-[120px] space-y-1 overflow-y-auto">
              {cues.length === 0 ? (
                <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2.5 text-center text-[10px] text-[var(--text-muted)]">
                  字幕はまだありません。上の入力欄または字幕ファイル読込から追加してください。
                </p>
              ) : (
                cues.map((cue) => {
                  const active = selectedCue?.id === cue.id;
                  return (
                    <div
                      key={cue.id}
                      className={`flex items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1 text-[11px] ${
                        active
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          studio.setSelectedSubtitleCueId(cue.id);
                          studio.setPlayheadMs(cue.startMs);
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="text-[9px] text-[#e0a84f] tabular-nums">
                          {formatRulerLabel(cue.startMs)} – {formatRulerLabel(cue.endMs)} ·{" "}
                          {cue.style.position}
                        </div>
                        <div className="truncate text-[11px] text-[var(--text-primary)]">
                          {cue.text}
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`字幕 ${cue.id} を削除`}
                        onClick={() => void studio.removeSubtitleCue(cue.id)}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--status-danger)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Selected Cue Detailed Style & Timing Editor */}
            {selectedCue && (
              <div className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-secondary)]">
                    選択字幕の編集
                  </span>
                  <button
                    type="button"
                    disabled={cues.length === 0 || batchBusy}
                    onClick={() => void handleApplyStyleToAll()}
                    title="現在の書体・サイズ・色・縁取り・背景帯・配置・アニメーションを全字幕へ統一適用"
                    className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] hover:brightness-110 disabled:opacity-40"
                  >
                    <Paintbrush className="h-3 w-3 shrink-0" />
                    <span>このスタイルを全字幕へ一括適用</span>
                  </button>
                </div>

                <textarea
                  rows={2}
                  value={selectedCue.text}
                  aria-label="選択字幕テキスト"
                  onChange={(e) => updateSelectedCue({ text: e.target.value })}
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />

                {/* Start / End Time */}
                <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                  <label className="space-y-0.5">
                    <span className="text-[var(--text-secondary)]">開始 (秒)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0}
                      value={Number((selectedCue.startMs / 1000).toFixed(2))}
                      onChange={(e) => {
                        const sec = Number.parseFloat(e.target.value);
                        if (!Number.isNaN(sec))
                          updateSelectedCue({ startMs: Math.round(sec * 1000) });
                      }}
                      className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[var(--text-secondary)]">終了 (秒)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0.2}
                      value={Number((selectedCue.endMs / 1000).toFixed(2))}
                      onChange={(e) => {
                        const sec = Number.parseFloat(e.target.value);
                        if (!Number.isNaN(sec))
                          updateSelectedCue({ endMs: Math.round(sec * 1000) });
                      }}
                      className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
                    />
                  </label>
                </div>

                {/* Font Family */}
                <label className="block space-y-0.5">
                  <span className="text-[10px] text-[var(--text-secondary)]">書体 (フォント)</span>
                  <select
                    aria-label="字幕書体"
                    value={selectedCue.style.fontFamily}
                    onChange={(e) => updateSelectedStyle({ fontFamily: e.target.value })}
                    className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
                  >
                    {fontOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <FontWarningBanner diagnostic={subtitleFontDiagnostic} scope="subtitle" />

                {/* Position & Animation */}
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="space-y-0.5">
                    <span className="text-[10px] text-[var(--text-secondary)]">配置位置</span>
                    <select
                      aria-label="字幕位置"
                      value={selectedCue.style.position}
                      onChange={(e) =>
                        updateSelectedStyle({ position: e.target.value as SubtitlePositionDto })
                      }
                      className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
                    >
                      {SUBTITLE_POSITION_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] text-[var(--text-secondary)]">アニメーション</span>
                    <select
                      aria-label="字幕アニメーション"
                      data-testid="subtitle-animation-select"
                      value={selectedCue.style.animation}
                      onChange={(e) => {
                        const nextAnimation = e.target.value as SubtitleAnimationDto;
                        if (nextAnimation !== "typewriter") {
                          setTypewriterDraft(null);
                          setPendingAnimationError(null);
                          updateSelectedStyle({
                            animation: nextAnimation,
                            typewriterRevealMs: null,
                          });
                        } else {
                          updateSelectedStyle({ animation: nextAnimation });
                        }
                      }}
                      className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
                    >
                      {SUBTITLE_ANIMATION_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {/* Typewriter Character Reveal Controls */}
                {selectedCue.style.animation === "typewriter" && (
                  <div
                    data-testid="subtitle-typewriter-controls"
                    className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
                  >
                    <div className="flex items-center justify-between gap-1 text-[10px]">
                      <span className="font-medium text-[var(--text-primary)]">
                        文字送り完了時間 (ms)
                      </span>
                      <span className="font-mono text-[9px] text-[var(--text-muted)] tabular-nums">
                        字幕尺 {selectedCueDurationMs}ms
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        data-testid="subtitle-typewriter-reveal-ms-input"
                        aria-label="文字送り完了時間 (ms)"
                        step={100}
                        placeholder={`自動 (${resolveTypewriterRevealDurationMs(selectedCueDurationMs, null)}ms)`}
                        value={activeTypewriterDraftRaw}
                        onChange={(e) => handleTypewriterRevealDraftChange(e.target.value)}
                        className="h-[24px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                      />
                      <button
                        type="button"
                        data-testid="subtitle-typewriter-auto-btn"
                        onClick={() => handleTypewriterRevealDraftChange("")}
                        className="h-[24px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[9px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                      >
                        自動 (60%)
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {[0.5, 0.75, 1.0].map((ratio) => {
                        const targetMs = Math.max(1, Math.round(selectedCueDurationMs * ratio));
                        return (
                          <button
                            key={ratio}
                            type="button"
                            onClick={() => handleTypewriterRevealDraftChange(String(targetMs))}
                            className="h-[20px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[9px] text-[var(--text-secondary)] tabular-nums hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                          >
                            {Math.round(ratio * 100)}% ({(targetMs / 1000).toFixed(1)}s)
                          </button>
                        );
                      })}
                    </div>
                    {selectedTypewriterPreview && (
                      <div
                        data-testid="subtitle-typewriter-schedule-summary"
                        className="rounded-[2px] bg-[var(--bg-canvas)] px-1.5 py-1 text-[9px] leading-snug text-[var(--text-secondary)] tabular-nums"
                      >
                        <div>
                          全 {selectedTypewriterPreview.totalGraphemes} 文字 · 完了時点{" "}
                          {formatRulerLabel(selectedTypewriterPreview.completionTimeMs)}（開始 +
                          {(selectedTypewriterPreview.revealDurationMs / 1000).toFixed(2)}秒）
                        </div>
                        <div className="mt-0.5 text-[var(--text-primary)]">
                          現在表示 ({selectedTypewriterPreview.visibleGraphemes}/
                          {selectedTypewriterPreview.totalGraphemes}): 「
                          {selectedTypewriterPreview.visibleText.replace(/\n/g, " / ")}」
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {activeAnimationWarningMessage && (
                  <div
                    role="alert"
                    data-testid="subtitle-animation-validation-warning"
                    className="space-y-1 rounded-[2px] border border-[var(--status-danger)]/60 bg-[var(--status-danger)]/10 px-2 py-1.5 text-[9px] leading-snug text-[var(--status-danger)]"
                  >
                    <p>{activeAnimationWarningMessage}</p>
                    {selectedCue.style.animation === "typewriter" &&
                      liveAnimationValidation?.code === "reveal_exceeds_cue_duration" && (
                        <button
                          type="button"
                          data-testid="subtitle-typewriter-clamp-btn"
                          onClick={() =>
                            handleTypewriterRevealDraftChange(String(selectedCueDurationMs))
                          }
                          className="rounded-[2px] border border-[var(--status-danger)]/50 bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                        >
                          字幕尺（{selectedCueDurationMs}ms）に合わせる
                        </button>
                      )}
                  </div>
                )}

                <PrecisionSlider
                  label="フォントサイズ"
                  value={selectedCue.style.fontSize}
                  min={16}
                  max={96}
                  step={1}
                  defaultValue={42}
                  precision={0}
                  unit="px"
                  onChange={(fontSize) => updateSelectedStyle({ fontSize })}
                />

                <PrecisionSlider
                  label="文字の太さ"
                  value={selectedCue.style.fontWeight ?? DEFAULT_SUBTITLE_STYLE.fontWeight}
                  min={100}
                  max={900}
                  step={100}
                  defaultValue={700}
                  precision={0}
                  unit=""
                  onChange={(fontWeight) =>
                    updateSelectedStyle({ fontWeight: Math.round(fontWeight) })
                  }
                />

                <PrecisionSlider
                  label="字間"
                  value={selectedCue.style.letterSpacing ?? 0}
                  min={-10}
                  max={50}
                  step={0.5}
                  defaultValue={0}
                  precision={1}
                  unit="px"
                  onChange={(letterSpacing) => updateSelectedStyle({ letterSpacing })}
                />

                {/* Colors: Text / Outline / Background */}
                <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[var(--text-secondary)]">文字色</span>
                    <input
                      type="color"
                      value={selectedCue.style.colorHex || "#ffffff"}
                      onChange={(e) => updateSelectedStyle({ colorHex: e.target.value })}
                      className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[var(--text-secondary)]">縁取り色</span>
                    <input
                      type="color"
                      value={selectedCue.style.outlineColorHex || "#000000"}
                      onChange={(e) => updateSelectedStyle({ outlineColorHex: e.target.value })}
                      className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[var(--text-secondary)]">背景色</span>
                    <input
                      type="color"
                      value={selectedCue.style.backgroundHex || "#000000"}
                      onChange={(e) => updateSelectedStyle({ backgroundHex: e.target.value })}
                      className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
                    />
                  </label>
                </div>

                <PrecisionSlider
                  label="縁取り太さ"
                  value={selectedCue.style.outlineWidth ?? 2}
                  min={0}
                  max={12}
                  step={0.5}
                  defaultValue={2}
                  precision={1}
                  unit="px"
                  onChange={(outlineWidth) => updateSelectedStyle({ outlineWidth })}
                />

                <PrecisionSlider
                  label="背景ボックス不透明度"
                  value={Math.round((selectedCue.style.backgroundOpacity ?? 0.45) * 100)}
                  min={0}
                  max={100}
                  step={1}
                  defaultValue={45}
                  precision={0}
                  unit="%"
                  onChange={(pct) => updateSelectedStyle({ backgroundOpacity: pct / 100 })}
                />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
