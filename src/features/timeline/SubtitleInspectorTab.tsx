import {
  AudioWaveform,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Clock,
  Copy,
  Download,
  FileText,
  FileUp,
  FolderOpen,
  Globe,
  Merge,
  MessageSquareText,
  Paintbrush,
  Plus,
  Replace,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import {
  DEFAULT_SUBTITLE_STYLE,
  PROJECT_ASPECT_PRESETS,
  SUBTITLE_ANIMATION_OPTIONS,
  SUBTITLE_POSITION_OPTIONS,
} from "../../app/studioTypes";
import { formatRulerLabel } from "../../app/timecode";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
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
import { SubtitleLocalizationPanel } from "./SubtitleLocalizationPanel";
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
  analyzeSubtitleReadability,
  DEFAULT_QC_THRESHOLDS,
  findNextAdjacentSubtitleCue,
  findNextCyclicCueId,
  mergeSubtitleCueWithNext,
  replaceAllSubtitleCuesText,
  replaceSubtitleCueText,
  searchSubtitleCues,
  splitSubtitleCue,
} from "./subtitleBatchEngine";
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
import { TextBasedEditingPanel } from "./TextBasedEditingPanel";
import {
  createTitleTemplatesPanelActions,
  TitleTemplatesPanel,
  type TitleTemplatesPanelActions,
} from "./TitleTemplatesPanel";
import {
  applyTemplateStyleToSubtitleCues,
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  restoreSubtitleCueStyles,
  type TitleInsertionPayload,
  type TitleTemplateCategory,
  type TitleTemplateDefinition,
  type TitleTemplateOverrides,
} from "./titleTemplatesEngine";

export type SubtitleInspectorView = "editor" | "textedit" | "templates" | "l10n";

export interface SubtitleInspectorTabProps {
  studio: StudioStateController;
  initialView?: SubtitleInspectorView;
  textEditStorage?: Storage | null;
  l10nStorage?: Storage | null;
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

export interface SubtitleNotice {
  readonly tone: "ok" | "warn" | "error";
  readonly message: string;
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
  readonly statusTone?: "ok" | "warn" | "error";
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

const DISABLED_CONTROL_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

let monotonicSubtitleCueSeq = 0;

/**
 * 全角数字（０-９）・小数点（．）・符号（＋／－／ー）を半角へ正規化する。
 */
export function normalizeSubtitleNumericInput(raw: string): string {
  return raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/[＋]/g, "+")
    .replace(/[－ー]/g, "-");
}

export interface StrictSubtitleNumberOptions {
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
  readonly allowNegative?: boolean;
  readonly allowZero?: boolean;
  readonly clamp?: boolean;
}

/**
 * 字幕パネル用の厳密数値パーサー。
 * 空欄・部分数値（`50px`, `100abc`）・指数表記（`1e3`）・16進表記（`0x10`）・NaN/Infinity を拒否し、
 * `allowZero: false` なら `0` を拒否、`clamp: true` なら境界クランプ、`false` なら範囲外を `null` で返す。
 */
export function parseStrictSubtitleNumber(
  raw: string,
  options: StrictSubtitleNumberOptions = {},
): number | null {
  const normalized = normalizeSubtitleNumericInput(raw);
  if (!normalized) return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  const allowNegative = options.allowNegative ?? (options.min !== undefined && options.min < 0);
  if (!allowNegative && parsed < 0) return null;
  if (options.allowZero === false && parsed === 0) return null;
  if (options.integer && !Number.isInteger(parsed)) return null;

  let value = Object.is(parsed, -0) ? 0 : parsed;
  if (options.min !== undefined) {
    if (value < options.min) {
      if (!options.clamp) return null;
      value = options.min;
    }
  }
  if (options.max !== undefined) {
    if (value > options.max) {
      if (!options.clamp) return null;
      value = options.max;
    }
  }
  return Object.is(value, -0) ? 0 : value;
}

/**
 * カラーピッカー用に `#rgb`（3桁展開）・大文字・前後空白を小文字6桁 `#rrggbb` へ正規化する。
 * アルファ付き（`#rgba`/`#rrggbbaa`）や不正文字列は fallback を返す。
 */
export function normalizeHexColor6(raw: string | null | undefined, fallback: string): string {
  const cleanFallback = (() => {
    const f = fallback.trim().toLowerCase();
    return /^#[0-9a-f]{6}$/.test(f) ? f : "#000000";
  })();
  if (typeof raw !== "string") return cleanFallback;
  const trimmed = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  return cleanFallback;
}

/**
 * React 再描画前の同ティック連続呼び出しでも衝突しない一意の字幕 ID を生成する。
 */
export function generateUniqueSubtitleCueId(
  existingCues: readonly SubtitleCueDto[],
  prefix = "cue",
): string {
  const existingIds = new Set(existingCues.map((cue) => cue.id));
  const ts = Date.now().toString(36);
  while (true) {
    monotonicSubtitleCueSeq += 1;
    const candidate = `${prefix}_${ts}_${monotonicSubtitleCueSeq.toString(36)}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
}

/**
 * `file.text()` を優先しつつ非対応環境では `FileReader` へフォールバックし、
 * 同期例外・onerror・onabort・reject を捕捉する。
 */
export async function readSubtitleTextFileSafely(
  file: Pick<File, "text"> & Partial<Blob>,
): Promise<
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: string }
> {
  try {
    if (typeof file.text === "function") {
      const text = await file.text();
      return { ok: true, text };
    }
    if (typeof FileReader !== "undefined" && file instanceof Blob) {
      return await new Promise((resolve) => {
        try {
          const reader = new FileReader();
          reader.onload = () => {
            resolve({ ok: true, text: typeof reader.result === "string" ? reader.result : "" });
          };
          reader.onerror = () => {
            resolve({ ok: false, message: "ファイルの読み込み中にエラーが発生しました。" });
          };
          reader.onabort = () => {
            resolve({ ok: false, message: "ファイルの読み込みが中断されました。" });
          };
          reader.readAsText(file);
        } catch {
          resolve({ ok: false, message: "ファイルの読み込みを開始できませんでした。" });
        }
      });
    }
    return { ok: false, message: "この環境ではファイル内容を読み取れません。" };
  } catch {
    return { ok: false, message: "ファイルの読み込みに失敗しました。" };
  }
}

/**
 * フォーカス中かつ非 disabled 時のみ LIFO の Escape 先取りを登録し、
 * blur・disabled 化・アンマウント時に即座に解放する。
 */
function useFocusOnlyEscape(active: boolean, disabled: boolean, onEscape: () => void) {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!active || disabled) return;
    return registerModalEscapeHandler(() => {
      onEscapeRef.current();
    });
  }, [active, disabled]);
}

interface DraftNumberInputProps {
  readonly id?: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly integer?: boolean;
  readonly allowNegative?: boolean;
  readonly allowZero?: boolean;
  readonly clamp?: boolean;
  readonly disabled?: boolean;
  readonly ariaLabel: string;
  readonly testId?: string;
  readonly className?: string;
  readonly formatValue?: (v: number) => string;
  readonly onCommit: (nextValue: number) => void;
  readonly onInvalid?: (raw: string) => void;
}

/**
 * 字幕パネル共通のドラフト管理付き数値入力。
 * 全角正規化・部分数値/指数/非有限値拒否・Enter→Blur二重確定防止・
 * Escape→Blur誤保存防止・IME/repeatガード・フォーカス中LIFO Escape解除を一貫提供する。
 */
function DraftNumberInput({
  id,
  value,
  min,
  max,
  step = 1,
  integer = false,
  allowNegative,
  allowZero = true,
  clamp = true,
  disabled = false,
  ariaLabel,
  testId,
  className = "",
  formatValue = (v) => String(v),
  onCommit,
  onInvalid,
}: DraftNumberInputProps) {
  const formatted = formatValue(value);
  const [draft, setDraft] = useState(formatted);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const skipBlurRef = useRef<"enter" | "escape" | null>(null);
  const draftRef = useRef(formatted);

  useEffect(() => {
    if (!focused) {
      draftRef.current = formatted;
      setDraft(formatted);
    }
  }, [formatted, focused]);

  useEffect(() => {
    if (disabled) {
      draftRef.current = formatted;
      setFocused(false);
      setDraft(formatted);
      skipBlurRef.current = null;
    }
  }, [disabled, formatted]);

  const revert = useCallback(() => {
    skipBlurRef.current = "escape";
    draftRef.current = formatted;
    setDraft(formatted);
    setFocused(false);
    inputRef.current?.blur();
  }, [formatted]);

  useFocusOnlyEscape(focused, disabled, revert);

  const commitRaw = (raw: string) => {
    if (disabled) return;
    const parsed = parseStrictSubtitleNumber(raw, {
      min,
      max,
      integer,
      allowNegative,
      allowZero,
      clamp,
    });
    if (parsed === null) {
      draftRef.current = formatted;
      setDraft(formatted);
      if (raw.trim() !== "") {
        onInvalid?.(raw);
      }
      return;
    }
    const nextFormatted = formatValue(parsed);
    draftRef.current = nextFormatted;
    setDraft(nextFormatted);
    if (Math.abs(parsed - value) > 1e-9) {
      onCommit(parsed);
    }
  };

  return (
    <input
      id={id}
      ref={inputRef}
      type="text"
      inputMode={integer ? "numeric" : "decimal"}
      data-testid={testId}
      aria-label={ariaLabel}
      disabled={disabled}
      data-step={step}
      value={focused ? draft : formatted}
      onFocus={() => {
        skipBlurRef.current = null;
        draftRef.current = formatted;
        setFocused(true);
        setDraft(formatted);
      }}
      onChange={(e) => {
        draftRef.current = e.target.value;
        setDraft(e.target.value);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (isImeComposingStudioKey(e) || e.repeat) return;
        const inputEl = e.currentTarget;
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          skipBlurRef.current = "enter";
          const currentDraft = draftRef.current;
          setFocused(false);
          commitRaw(currentDraft);
          inputEl.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          skipBlurRef.current = "escape";
          draftRef.current = formatted;
          setDraft(formatted);
          setFocused(false);
          inputEl.blur();
        }
      }}
      onBlur={() => {
        const skipReason = skipBlurRef.current;
        skipBlurRef.current = null;
        setFocused(false);
        if (skipReason === "enter" || skipReason === "escape") {
          return;
        }
        commitRaw(draftRef.current);
      }}
      className={className}
    />
  );
}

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
    const added = await studio.addTrack("subtitle");
    if (added === null) return null;
  }

  const existingCues = subtitleTrack?.subtitleCues ?? [];
  const cueId = buildUniqueSubtitleCueId(payload.subtitleCue.id, existingCues);
  const cue: SubtitleCueDto = {
    ...payload.subtitleCue,
    id: cueId,
    style: { ...payload.subtitleCue.style },
  };

  const up = await studio.upsertSubtitleCue(cue);
  if (up === null) return null;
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
    const added = await studio.addTrack("subtitle");
    if (added === null) return null;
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
    const up = await studio.upsertSubtitleCue(cue);
    if (up === null) return null;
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
  statusTone = "ok",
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
          <AudioWaveform className="h-3 w-3 shrink-0 text-[var(--tone-blue-fg)]" />
          <span className="truncate">音声から自動字幕配置（台本整列・無音検出）</span>
        </span>
        {speechCount > 0 && (
          <span className="shrink-0 rounded-[2px] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums">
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
                <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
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
            <label htmlFor="speech-autocap-threshold-db" className="space-y-0.5">
              <span className="block text-[10px] text-[var(--text-secondary)]">しきい値 (dB)</span>
              <DraftNumberInput
                id="speech-autocap-threshold-db"
                step={1}
                min={-70}
                max={-5}
                allowNegative
                clamp
                disabled={busy}
                testId="speech-autocap-threshold-db"
                ariaLabel="しきい値 dB"
                value={thresholdDb}
                onCommit={onChangeThresholdDb}
                className={`w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
              />
            </label>
            <label htmlFor="speech-autocap-min-silence" className="space-y-0.5">
              <span className="block text-[10px] text-[var(--text-secondary)]">最小無音 (ms)</span>
              <DraftNumberInput
                id="speech-autocap-min-silence"
                step={20}
                min={60}
                max={5000}
                integer
                allowNegative={false}
                clamp
                disabled={busy}
                testId="speech-autocap-min-silence"
                ariaLabel="最小無音 ms"
                value={minSilenceMs}
                onCommit={onChangeMinSilenceMs}
                className={`w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
              />
            </label>
            <label htmlFor="speech-autocap-max-chars" className="space-y-0.5">
              <span className="block text-[10px] text-[var(--text-secondary)]">1行最大文字数</span>
              <DraftNumberInput
                id="speech-autocap-max-chars"
                step={1}
                min={6}
                max={60}
                integer
                allowNegative={false}
                clamp
                disabled={busy}
                testId="speech-autocap-max-chars"
                ariaLabel="1行最大文字数"
                value={maxCharsPerLine}
                onCommit={onChangeMaxCharsPerLine}
                className={`w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
              />
            </label>
          </div>

          {/* Audio analysis trigger */}
          <button
            type="button"
            disabled={busy}
            data-testid="speech-autocap-analyze-btn"
            onClick={onTriggerAudioSelect}
            className="flex h-[24px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <AudioWaveform className="h-3 w-3 text-[var(--tone-blue-fg)]" />
            <span>音声ファイルから発話区間を解析</span>
          </button>

          {/* Live Speech-Region & Dead-Air Preview */}
          <div
            data-testid="speech-autocap-preview"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
          >
            {speechAnalysis ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                  <span className="text-[var(--text-secondary)] tabular-nums">
                    {analyzedFileName ? `${analyzedFileName} · ` : ""}
                    発話区間 {speechCount} 件 / 無音 {silenceCount} 件
                  </span>
                  {jumpCutPlan && (
                    <span
                      data-testid="speech-autocap-deadair-summary"
                      className="flex items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 font-medium text-[var(--tone-emerald-fg)] tabular-nums"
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
                          className="absolute top-0 bottom-0 bg-[var(--accent-focus)]"
                        />
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <p className="text-[10px] text-[var(--text-muted)]">
                音声未読込のため、タイムライン尺（{(fallbackDurationMs / 1000).toFixed(1)}
                秒）へ均等整列します。音声ファイルを選ぶと発話タイミング・無音カット試算を反映できます。
              </p>
            )}

            {previewCues.length > 0 && (
              <div className="max-h-[84px] space-y-0.5 overflow-y-auto border-t border-[var(--border-subtle)] pt-1">
                {previewCues.slice(0, 4).map((cue) => (
                  <div
                    key={cue.id}
                    className="flex items-baseline justify-between gap-1.5 text-[10px]"
                  >
                    <span className="shrink-0 text-[var(--status-warn)] tabular-nums">
                      {formatRulerLabel(cue.startMs)}–{formatRulerLabel(cue.endMs)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
                      {cue.text.replace(/\n/g, " / ")}
                    </span>
                  </div>
                ))}
                {previewCues.length > 4 && (
                  <div className="text-right text-[10px] text-[var(--text-muted)]">
                    ほか {previewCues.length - 4} 件
                  </div>
                )}
              </div>
            )}
          </div>

          {statusMessage && (
            <div
              role={statusTone === "error" || statusTone === "warn" ? "alert" : "status"}
              data-testid="speech-autocap-status"
              className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                statusTone === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : statusTone === "warn"
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--accent-focus)]"
              }`}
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
            className="flex h-[26px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] hover:shadow-[inset_0_0_0_1px_var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
  textEditStorage,
  l10nStorage,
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
  const [srtNotice, setSrtNotice] = useState<SubtitleNotice | null>(null);
  const [replaceOnImport, setReplaceOnImport] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [offsetInputMs, setOffsetInputMs] = useState("500");
  const [batchBusy, setBatchBusy] = useState(false);
  const [autoCapOpen, setAutoCapOpen] = useState(initialAutoCapOpen);
  const [karaokeOpen, setKaraokeOpen] = useState(initialKaraokeOpen);
  const [karaokeNotice, setKaraokeNotice] = useState<SubtitleNotice | null>(null);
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
  const [autoCapNotice, setAutoCapNotice] = useState<SubtitleNotice | null>(null);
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
  const [searchQuery, setSearchQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [filterSearchOnly, setFilterSearchOnly] = useState(false);
  const [filterQcOnly, setFilterQcOnly] = useState(false);
  const [qcSettingsOpen, setQcSettingsOpen] = useState(false);
  const [qcMaxCps, setQcMaxCps] = useState(DEFAULT_QC_THRESHOLDS.maxCps);
  const [qcMaxCharsPerLine, setQcMaxCharsPerLine] = useState(DEFAULT_QC_THRESHOLDS.maxCharsPerLine);
  const [qcMinDurationMs, setQcMinDurationMs] = useState(DEFAULT_QC_THRESHOLDS.minDurationMs);
  const [batchEditNotice, setBatchEditNotice] = useState<SubtitleNotice | null>(null);
  const [focusedField, setFocusedField] = useState<
    "newText" | "search" | "replace" | "offset" | "typewriter" | null
  >(null);
  const cueTextAreaRef = useRef<HTMLTextAreaElement>(null);
  const newTextInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const offsetInputRef = useRef<HTMLInputElement>(null);
  const typewriterInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioFileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const asyncTokenRef = useRef(0);
  const audioTokenRef = useRef(0);
  const downloadTimersRef = useRef<Map<number, string>>(new Map());
  const batchStyleUndoRef = useRef<Array<Record<string, SubtitleCueDto["style"]>>>([]);
  const batchStyleRedoRef = useRef<Array<Record<string, SubtitleCueDto["style"]>>>([]);
  const [batchStyleHistory, setBatchStyleHistory] = useState({ undo: 0, redo: 0 });

  const setSrtStatus = useCallback(
    (message: string | null, tone: "ok" | "warn" | "error" = "ok") => {
      setSrtNotice(message ? { tone, message } : null);
    },
    [],
  );
  const setAutoCapStatus = useCallback(
    (message: string | null, tone: "ok" | "warn" | "error" = "ok") => {
      setAutoCapNotice(message ? { tone, message } : null);
    },
    [],
  );
  const setKaraokeStatus = useCallback(
    (message: string | null, tone: "ok" | "warn" | "error" = "ok") => {
      setKaraokeNotice(message ? { tone, message } : null);
    },
    [],
  );

  const timeline = studio.timeline;
  const projectId = studio.project?.id ?? null;
  const activeProjectIdRef = useRef<string | null>(projectId);
  activeProjectIdRef.current = projectId;
  const prevProjectIdRef = useRef<string | null>(projectId);
  const karaokeStore = useKaraokeSubtitleStore();
  const subtitleTrack = timeline?.tracks.find((t) => t.kind === "subtitle") ?? null;
  const cues = subtitleTrack?.subtitleCues ?? [];
  const selectedCue: SubtitleCueDto | null =
    cues.find((c) => c.id === studio.selectedSubtitleCueId) ?? cues[0] ?? null;
  const selectedCueId = selectedCue?.id ?? null;
  const prevSelectedCueIdRef = useRef<string | null>(selectedCueId);
  const fileLockRef = useRef(false);
  const isBusy = batchBusy || autoCapBusy;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (typeof window !== "undefined") {
        for (const [id, url] of downloadTimersRef.current) {
          window.clearTimeout(id);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore revoke failures on detached URLs
          }
        }
        downloadTimersRef.current.clear();
      }
    };
  }, []);

  // Reset all project-scoped drafts, notices, audio analysis, and undo/redo stacks on project switch
  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    asyncTokenRef.current += 1;
    audioTokenRef.current += 1;
    setBatchBusy(false);
    setAutoCapBusy(false);
    fileLockRef.current = false;
    setTypewriterDraft(null);
    setPendingAnimationError(null);
    setSrtBuffer("");
    setReplaceOnImport(false);
    setSrtNotice(null);
    setAutoCapNotice(null);
    setKaraokeNotice(null);
    setBatchEditNotice(null);
    setTitleInsertFeedback(null);
    setDecodedAudio(null);
    setSeededAnalysis(null);
    setOffsetInputMs("500");
    setNewText("");
    setSearchQuery("");
    setReplaceText("");
    setIsDragOver(false);
    setFocusedField(null);
    batchStyleUndoRef.current = [];
    batchStyleRedoRef.current = [];
    setBatchStyleHistory({ undo: 0, redo: 0 });
  }, [projectId]);

  // Clear cue-scoped typewriter draft & pending animation error when switching selected cue
  useEffect(() => {
    if (prevSelectedCueIdRef.current === selectedCueId) return;
    prevSelectedCueIdRef.current = selectedCueId;
    setTypewriterDraft(null);
    setPendingAnimationError(null);
    setFocusedField((cur) => (cur === "typewriter" ? null : cur));
  }, [selectedCueId]);

  const isTypewriterVisible =
    activeView === "editor" &&
    !isBusy &&
    Boolean(selectedCue) &&
    selectedCue?.style.animation === "typewriter";

  // Clear focusedField if its backing element unmounts due to view/animation change
  useEffect(() => {
    if (activeView !== "editor") {
      setFocusedField(null);
    }
  }, [activeView]);
  useEffect(() => {
    if (!isTypewriterVisible) {
      setFocusedField((cur) => (cur === "typewriter" ? null : cur));
    }
  }, [isTypewriterVisible]);

  // Focus-only LIFO Escape handlers (strictly aligned with mount + disabled state)
  useFocusOnlyEscape(
    activeView === "editor" && focusedField === "newText",
    isBusy || !timeline,
    () => {
      setNewText("");
      newTextInputRef.current?.blur();
    },
  );
  useFocusOnlyEscape(activeView === "editor" && focusedField === "search", false, () => {
    setSearchQuery("");
    setBatchEditNotice(null);
    searchInputRef.current?.blur();
  });
  useFocusOnlyEscape(activeView === "editor" && focusedField === "replace", false, () => {
    setReplaceText("");
    setBatchEditNotice(null);
    replaceInputRef.current?.blur();
  });
  useFocusOnlyEscape(
    activeView === "editor" && focusedField === "offset",
    isBusy || cues.length === 0,
    () => {
      setOffsetInputMs("500");
      offsetInputRef.current?.blur();
    },
  );
  useFocusOnlyEscape(isTypewriterVisible && focusedField === "typewriter", false, () => {
    setTypewriterDraft(null);
    setPendingAnimationError(null);
    typewriterInputRef.current?.blur();
  });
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

  const searchSummary = useMemo(
    () => searchSubtitleCues(cues, searchQuery, { caseSensitive: searchCaseSensitive }),
    [cues, searchQuery, searchCaseSensitive],
  );
  const qcReport = useMemo(
    () =>
      analyzeSubtitleReadability(cues, {
        maxCps: qcMaxCps,
        maxCharsPerLine: qcMaxCharsPerLine,
        minDurationMs: qcMinDurationMs,
      }),
    [cues, qcMaxCps, qcMaxCharsPerLine, qcMinDurationMs],
  );
  const nextAdjacentCue = useMemo(
    () => (selectedCue ? findNextAdjacentSubtitleCue(cues, selectedCue.id) : null),
    [cues, selectedCue],
  );
  const visibleCues = useMemo(() => {
    const matchedSet = new Set(searchSummary.matchedCueIds);
    const issueSet = new Set(qcReport.issueCueIds);
    return cues.filter((cue) => {
      if (filterSearchOnly && searchSummary.query && !matchedSet.has(cue.id)) return false;
      if (filterQcOnly && !issueSet.has(cue.id)) return false;
      return true;
    });
  }, [cues, filterSearchOnly, filterQcOnly, searchSummary, qcReport]);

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

  const triggerTextDownload = (content: string, extension: "srt" | "vtt"): boolean => {
    if (
      !content.trim() ||
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      return false;
    }
    try {
      const mime = extension === "vtt" ? "text/vtt;charset=utf-8" : "text/plain;charset=utf-8";
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${studio.project?.name ?? "subtitles"}.${extension}`;
      link.click();
      if (typeof window !== "undefined") {
        const timerId = window.setTimeout(() => {
          downloadTimersRef.current.delete(timerId);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore revoke failures on detached URLs
          }
        }, 1000);
        downloadTimersRef.current.set(timerId, url);
      }
      return true;
    } catch {
      return false;
    }
  };

  const handleAddCue = async () => {
    const trimmed = newText.trim();
    if (!trimmed || isBusy || !timeline) return;
    const startMs = Math.max(
      0,
      Math.round(Number.isFinite(studio.playheadMs) ? studio.playheadMs : 0),
    );
    const id = generateUniqueSubtitleCueId(cues);
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const result = await studio.upsertSubtitleCue({
        id,
        startMs,
        endMs: startMs + 3500,
        text: trimmed,
        style: {
          ...(subtitleTrack?.defaultSubtitleStyle ?? selectedCue?.style ?? DEFAULT_SUBTITLE_STYLE),
        },
      });
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (result === null) {
        setSrtStatus("字幕の追加に失敗しました。再試行してください", "error");
        return;
      }
      setNewText("");
      setSrtStatus(null);
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("字幕の追加に失敗しました。状態を確認して再試行してください", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleRemoveCue = async (cueId: string) => {
    if (isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const result = await studio.removeSubtitleCue(cueId);
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (result === null) {
        setSrtStatus("字幕の削除に失敗しました", "error");
      }
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("字幕の削除中にエラーが発生しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleApplyTrackDefaultPreset = async () => {
    if (!projectId || isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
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
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (!result) {
        setSrtStatus("字幕トラック既定デザインの設定に失敗しました", "error");
        return;
      }
      if (applyDefaultToExisting && cues.length > 0) {
        for (const cue of cues) {
          if (
            !mountedRef.current ||
            activeProjectIdRef.current !== startProjectId ||
            asyncTokenRef.current !== token
          ) {
            return;
          }
          const up = await studio.upsertSubtitleCue({
            ...cue,
            style: { ...result.style },
          });
          if (up === null) {
            setSrtStatus("一部字幕への既定デザイン反映に失敗しました", "error");
            return;
          }
        }
      }
      setSrtStatus(
        result.updatedCueCount > 0
          ? `字幕トラックの既定デザインを「${result.presetName}」に設定し、既存字幕 ${result.updatedCueCount} 件へ反映しました`
          : `字幕トラックの既定デザインを「${result.presetName}」に設定しました`,
        "ok",
      );
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("字幕トラック既定デザインの反映中にエラーが発生しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const safeFireUpsertCue = (cue: SubtitleCueDto) => {
    const startProjectId = activeProjectIdRef.current;
    void Promise.resolve()
      .then(() => studio.upsertSubtitleCue(cue))
      .then((res) => {
        if (!mountedRef.current || activeProjectIdRef.current !== startProjectId) return;
        if (res === null) {
          setSrtStatus("字幕の更新に失敗しました", "error");
        }
      })
      .catch(() => {
        if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
          setSrtStatus("字幕の更新中にエラーが発生しました", "error");
        }
      });
  };

  const updateSelectedCue = (patch: Partial<SubtitleCueDto>) => {
    if (!selectedCue || isBusy) return;
    const rawStart = patch.startMs ?? selectedCue.startMs;
    const rawEnd = patch.endMs ?? selectedCue.endMs;
    const nextStart = Math.max(
      0,
      Math.round(Number.isFinite(rawStart) ? rawStart : selectedCue.startMs),
    );
    const nextEnd = Math.max(
      nextStart + 200,
      Math.round(Number.isFinite(rawEnd) ? rawEnd : selectedCue.endMs),
    );
    // Allow text edits and timing edits (e.g. extending duration to resolve typewriterRevealMs overflow)
    // without blocking on an existing invalid typewriterRevealMs state.
    const nextDurationMs = nextEnd - nextStart;
    if (patch.startMs !== undefined || patch.endMs !== undefined) {
      const nextValidation = validateSubtitleAnimationSpec({
        animation: selectedCue.style.animation,
        cueDurationMs: nextDurationMs,
        typewriterRevealMs: selectedCue.style.typewriterRevealMs,
        hasActiveKaraoke: activeKaraokeConfig.karaokeMode !== "off",
      });
      if (nextValidation.valid && pendingAnimationError?.cueId === selectedCue.id) {
        setPendingAnimationError(null);
      }
    }
    safeFireUpsertCue({
      ...selectedCue,
      ...patch,
      startMs: nextStart,
      endMs: nextEnd,
    });
  };

  const updateSelectedStyle = (patch: Partial<SubtitleCueDto["style"]>) => {
    if (!selectedCue || isBusy) return;
    const nextStyle = {
      ...selectedCue.style,
      ...patch,
    };
    const isAnimationPatch =
      patch.animation !== undefined || patch.typewriterRevealMs !== undefined;
    if (isAnimationPatch) {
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
    }
    safeFireUpsertCue({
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
    activeTypewriterDraftRaw.trim() === ""
      ? null
      : parseStrictSubtitleNumber(activeTypewriterDraftRaw, {
          allowNegative: true,
          clamp: false,
        });
  const liveAnimationValidation = useMemo(() => {
    if (!selectedCue) return null;
    if (
      selectedCue.style.animation === "typewriter" &&
      activeTypewriterDraftRaw.trim() !== "" &&
      parsedDraftRevealMs === null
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
    if (!selectedCue || isBusy) return;
    setTypewriterDraft({ cueId: selectedCue.id, rawValue });
    const trimmed = rawValue.trim();
    if (trimmed === "") {
      setPendingAnimationError(null);
      updateSelectedStyle({ typewriterRevealMs: null });
      return;
    }
    const parsed = parseStrictSubtitleNumber(trimmed, {
      integer: true,
      allowNegative: true,
      clamp: false,
    });
    if (parsed === null) {
      setPendingAnimationError({
        cueId: selectedCue.id,
        message: "タイプライターの文字送り完了時間は 1ms 以上の整数で指定してください",
      });
      return;
    }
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
    updateSelectedStyle({ typewriterRevealMs: parsed });
  };

  const handleImportSubtitleText = async (
    rawText: string,
    fileName?: string,
    replace = replaceOnImport,
    existingLock?: { readonly startProjectId: string | null; readonly token: number },
  ) => {
    if (!rawText.trim()) return;
    if (!existingLock && isBusy) return;
    const startProjectId = existingLock ? existingLock.startProjectId : activeProjectIdRef.current;
    const token = existingLock ? existingLock.token : ++asyncTokenRef.current;
    if (!existingLock) setBatchBusy(true);
    try {
      const parsed = parseSubtitleFile(rawText, {
        fileName,
        baseStyle: selectedCue?.style ?? DEFAULT_SUBTITLE_STYLE,
      });
      if (parsed.cues.length === 0) {
        setSrtStatus(
          parsed.skippedCount > 0
            ? `有効な字幕を読み込めませんでした（無効 ${parsed.skippedCount} 件）`
            : "有効な字幕キューが見つかりませんでした",
          "error",
        );
        return;
      }

      const normalizedSrt = exportSubtitlesToSrt(parsed.cues);
      const res = await studio.importSubtitlesSrt(normalizedSrt, replace);
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (res === null) {
        setSrtStatus("字幕ファイルの読み込み反映に失敗しました", "error");
        return;
      }
      setSrtBuffer(rawText);
      const skipNote = parsed.skippedCount > 0 ? `（スキップ ${parsed.skippedCount} 件）` : "";
      const label = parsed.format.toUpperCase();
      setSrtStatus(`${label} から ${parsed.cues.length} 件を読み込みました${skipNote}`, "ok");
    } catch {
      if (
        mountedRef.current &&
        activeProjectIdRef.current === startProjectId &&
        asyncTokenRef.current === token
      ) {
        setSrtStatus("字幕ファイルの解析または読み込みに失敗しました", "error");
      }
    } finally {
      if (!existingLock && mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleSubtitleFile = async (file: File | null | undefined) => {
    if (!file || isBusy || fileLockRef.current) return;
    fileLockRef.current = true;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const read = await readSubtitleTextFileSafely(file);
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (!read.ok) {
        setSrtStatus(`ファイルの読み込みに失敗しました: ${file.name}（${read.message}）`, "error");
        return;
      }
      await handleImportSubtitleText(read.text, file.name, replaceOnImport, {
        startProjectId,
        token,
      });
    } finally {
      if (asyncTokenRef.current === token) {
        fileLockRef.current = false;
      }
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (isBusy) return;
    void handleSubtitleFile(file);
  };

  const handleDropSubtitleFile = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragOver(false);
    if (isBusy) return;
    const file = event.dataTransfer?.files?.[0];
    void handleSubtitleFile(file);
  };

  const handleExportSrt = async () => {
    if (isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const backendSrt = await studio.exportSubtitlesSrt();
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      const srt = backendSrt?.trim() ? backendSrt : exportSubtitlesToSrt(cues);
      if (!srt.trim()) {
        setSrtStatus("字幕キューがまだありません", "warn");
        return;
      }
      setSrtBuffer(srt);
      setSrtPanelOpen(true);
      const downloaded = triggerTextDownload(srt, "srt");
      if (!downloaded) {
        setSrtStatus(
          "SRT のファイル書き出しに失敗しました（下のテキスト欄からコピーできます）",
          "error",
        );
        return;
      }
      setSrtStatus("SRT を生成・書き出しました", "ok");
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("SRT の生成・書き出しに失敗しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleExportVtt = () => {
    if (isBusy) return;
    try {
      const vtt = exportSubtitlesToVtt(cues);
      setSrtBuffer(vtt);
      setSrtPanelOpen(true);
      if (cues.length === 0) {
        setSrtStatus("字幕キューがまだありません", "warn");
        return;
      }
      const downloaded = triggerTextDownload(vtt, "vtt");
      if (!downloaded) {
        setSrtStatus(
          "WebVTT のファイル書き出しに失敗しました（下のテキスト欄からコピーできます）",
          "error",
        );
        return;
      }
      setSrtStatus("WebVTT を生成・書き出しました", "ok");
    } catch {
      setSrtStatus("WebVTT の生成・書き出しに失敗しました", "error");
    }
  };

  const handleCopySrt = async () => {
    if (!srtBuffer || isBusy) return;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setSrtStatus(
        "クリップボード機能を利用できないため、テキスト欄からコピーしてください",
        "error",
      );
      return;
    }
    const startProjectId = activeProjectIdRef.current;
    try {
      await navigator.clipboard.writeText(srtBuffer);
      if (!mountedRef.current || activeProjectIdRef.current !== startProjectId) return;
      setSrtStatus("クリップボードへコピーしました", "ok");
    } catch {
      if (!mountedRef.current || activeProjectIdRef.current !== startProjectId) return;
      setSrtStatus("コピーに失敗しました。テキスト欄からコピーしてください", "error");
    }
  };

  const handleApplyStyleToAll = async () => {
    if (!selectedCue || cues.length === 0 || isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const styledCues = applyStyleToAllCues(cues, selectedCue.style);
      for (const cue of styledCues) {
        if (
          !mountedRef.current ||
          activeProjectIdRef.current !== startProjectId ||
          asyncTokenRef.current !== token
        ) {
          return;
        }
        const res = await studio.upsertSubtitleCue(cue);
        if (res === null) {
          setSrtStatus("一部字幕へのスタイル一括適用に失敗しました", "error");
          return;
        }
      }
      studio.setSelectedSubtitleCueId(selectedCue.id);
      setSrtStatus(`全 ${styledCues.length} 件の字幕へスタイルを一括適用しました`, "ok");
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("スタイルの一括適用中にエラーが発生しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleShiftAllTiming = async (deltaMs: number) => {
    if (cues.length === 0 || isBusy || !Number.isFinite(deltaMs)) return;
    const rounded = Math.round(deltaMs);
    if (rounded === 0) {
      setSrtStatus("0ms 以外の整数オフセットを入力してください", "warn");
      return;
    }
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const shifted = shiftSubtitleCuesTiming(cues, rounded);
      const originalById = new Map(cues.map((cue) => [cue.id, cue]));
      for (const cue of shifted) {
        const orig = originalById.get(cue.id);
        if (!orig || orig.startMs !== cue.startMs || orig.endMs !== cue.endMs) {
          if (
            !mountedRef.current ||
            activeProjectIdRef.current !== startProjectId ||
            asyncTokenRef.current !== token
          ) {
            return;
          }
          const res = await studio.upsertSubtitleCue(cue);
          if (res === null) {
            setSrtStatus("一部字幕の時間オフセット反映に失敗しました", "error");
            return;
          }
        }
      }
      if (selectedCue) {
        studio.setSelectedSubtitleCueId(selectedCue.id);
      }
      const sign = rounded > 0 ? `+${rounded}` : `${rounded}`;
      setSrtStatus(`全 ${shifted.length} 件の字幕を ${sign}ms シフトしました`, "ok");
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("時間オフセットの適用中にエラーが発生しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleResolveOverlaps = async () => {
    if (cues.length < 2 || isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const { cues: resolved, adjustedCount } = resolveSubtitleOverlaps(cues);
      if (adjustedCount === 0) {
        setSrtStatus("重なっている字幕はありません", "ok");
        return;
      }
      const originalById = new Map(cues.map((cue) => [cue.id, cue]));
      for (const cue of resolved) {
        const orig = originalById.get(cue.id);
        if (!orig || orig.startMs !== cue.startMs || orig.endMs !== cue.endMs) {
          if (
            !mountedRef.current ||
            activeProjectIdRef.current !== startProjectId ||
            asyncTokenRef.current !== token
          ) {
            return;
          }
          const res = await studio.upsertSubtitleCue(cue);
          if (res === null) {
            setSrtStatus("重なり字幕の整理中に反映失敗が発生しました", "error");
            return;
          }
        }
      }
      if (selectedCue) {
        studio.setSelectedSubtitleCueId(selectedCue.id);
      }
      setSrtStatus(`重なり字幕 ${adjustedCount} 件を自動整理しました`, "ok");
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("重なり字幕の自動整理に失敗しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleInsertTitleTemplate = async (payload: TitleInsertionPayload) => {
    if (isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const result = await insertTitleTemplateToTimeline(studio, payload);
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (!result) {
        setSrtStatus("タイトルの挿入に失敗しました", "error");
        return;
      }
      setTitleInsertFeedback({ notice: result.notice, cueId: result.cue.id });
      setSrtStatus(result.notice, "ok");
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("タイトルの挿入中にエラーが発生しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleApplyStyleToSubtitles = async (payload: TitleInsertionPayload) => {
    if (cues.length === 0 || isBusy) return { appliedCount: 0 };
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    const {
      cues: nextCues,
      previousStyles,
      appliedCount,
    } = applyTemplateStyleToSubtitleCues(cues, payload);
    setBatchBusy(true);
    try {
      for (const cue of nextCues) {
        if (!mountedRef.current || activeProjectIdRef.current !== startProjectId) {
          return { appliedCount: 0 };
        }
        const res = await studio.upsertSubtitleCue(cue);
        if (res === null) {
          setSrtStatus("既存字幕へのスタイル一括適用に失敗しました", "error");
          return { appliedCount: 0 };
        }
      }
      batchStyleUndoRef.current = [...batchStyleUndoRef.current.slice(-19), previousStyles];
      batchStyleRedoRef.current = [];
      setBatchStyleHistory({
        undo: batchStyleUndoRef.current.length,
        redo: 0,
      });
      setSrtStatus(`既存字幕 ${appliedCount} 件へスタイルを一括適用しました`, "ok");
      return { appliedCount };
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("既存字幕へのスタイル一括適用中にエラーが発生しました", "error");
      }
      return { appliedCount: 0 };
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleUndoBatchStyle = async () => {
    if (isBusy) return false;
    const prevMap = batchStyleUndoRef.current[batchStyleUndoRef.current.length - 1];
    if (!prevMap) return false;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    const { cues: restored, currentStyles } = restoreSubtitleCueStyles(cues, prevMap);
    setBatchBusy(true);
    try {
      for (const cue of restored) {
        if (
          !mountedRef.current ||
          activeProjectIdRef.current !== startProjectId ||
          asyncTokenRef.current !== token
        ) {
          return false;
        }
        const res = await studio.upsertSubtitleCue(cue);
        if (res === null) {
          setSrtStatus("スタイル復元に失敗しました", "error");
          return false;
        }
      }
      batchStyleUndoRef.current.pop();
      batchStyleRedoRef.current = [...batchStyleRedoRef.current.slice(-19), currentStyles];
      setBatchStyleHistory({
        undo: batchStyleUndoRef.current.length,
        redo: batchStyleRedoRef.current.length,
      });
      setSrtStatus("既存字幕への一括スタイル適用を元に戻しました", "ok");
      return true;
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("スタイル復元に失敗しました", "error");
      }
      return false;
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleRedoBatchStyle = async () => {
    if (isBusy) return false;
    const nextMap = batchStyleRedoRef.current[batchStyleRedoRef.current.length - 1];
    if (!nextMap) return false;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    const { cues: restored, currentStyles } = restoreSubtitleCueStyles(cues, nextMap);
    setBatchBusy(true);
    try {
      for (const cue of restored) {
        if (
          !mountedRef.current ||
          activeProjectIdRef.current !== startProjectId ||
          asyncTokenRef.current !== token
        ) {
          return false;
        }
        const res = await studio.upsertSubtitleCue(cue);
        if (res === null) {
          setSrtStatus("スタイルやり直しに失敗しました", "error");
          return false;
        }
      }
      batchStyleRedoRef.current.pop();
      batchStyleUndoRef.current = [...batchStyleUndoRef.current.slice(-19), currentStyles];
      setBatchStyleHistory({
        undo: batchStyleUndoRef.current.length,
        redo: batchStyleRedoRef.current.length,
      });
      setSrtStatus("既存字幕への一括スタイル適用をやり直しました", "ok");
      return true;
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setSrtStatus("スタイルやり直しに失敗しました", "error");
      }
      return false;
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleAnalyzeAudioFile = async (file: File | null | undefined) => {
    if (!file || isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++audioTokenRef.current;
    setAutoCapBusy(true);
    try {
      const decoded = await decodeAudioFileToMonoPcm(file, {
        createAudioContext: audioContextFactory,
      });
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        audioTokenRef.current !== token
      ) {
        return;
      }
      if (!decoded) {
        setDecodedAudio(null);
        setSeededAnalysis(null);
        setAutoCapStatus(
          `音声デコードを利用できないため、タイムライン尺（${(fallbackTimelineDurationMs / 1000).toFixed(1)}秒）へ均等整列します`,
          "warn",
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
        "ok",
      );
    } catch {
      if (
        mountedRef.current &&
        activeProjectIdRef.current === startProjectId &&
        audioTokenRef.current === token
      ) {
        setDecodedAudio(null);
        setSeededAnalysis(null);
        setAutoCapStatus(`音声ファイルの解析に失敗しました: ${file.name}`, "error");
      }
    } finally {
      if (mountedRef.current && audioTokenRef.current === token) {
        setAutoCapBusy(false);
      }
    }
  };

  const handleAudioFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (isBusy) return;
    void handleAnalyzeAudioFile(file);
  };

  const handleGenerateAutoAlignedSubtitles = async () => {
    if (autoCapPreviewCues.length === 0 || isBusy || !timeline) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const result = await applyAutoAlignedSubtitlesToTimeline(studio, autoCapPreviewCues, {
        usedSpeechRegions: (speechAnalysis?.speechRegions.length ?? 0) > 0,
        jumpCutSummary: jumpCutPlan?.summaryLabel,
      });
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (!result) {
        setAutoCapStatus("自動字幕の配置に失敗しました", "error");
        return;
      }
      setAutoCapStatus(result.notice, "ok");
      setSrtStatus(result.notice, "ok");
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setAutoCapStatus("自動字幕の一括配置中にエラーが発生しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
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
    if (isBusy) return;
    const preset = getKaraokeStylePreset(presetId);
    if (!preset) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const nextConfig = karaokeSubtitleActions.applyPresetToCue(
        projectId,
        selectedCue?.id ?? null,
        presetId,
      );
      const stylePatch = presetToSubtitleStylePatch(presetId);
      if (selectedCue && stylePatch) {
        const up = await studio.upsertSubtitleCue({
          ...selectedCue,
          style: {
            ...selectedCue.style,
            ...stylePatch,
          },
        });
        if (up === null) {
          setKaraokeStatus("カラオケプリセットの反映に失敗しました", "error");
          return;
        }
      }
      const syncRes = await syncKaraokeToBackend(nextConfig, selectedCue?.id ?? null);
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (syncRes === null) {
        setKaraokeStatus("カラオケプリセットの同期に失敗しました", "error");
        return;
      }
      setKaraokeStatus(`「${preset.name}」を選択中の字幕へ適用しました`, "ok");
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setKaraokeStatus("カラオケプリセットの適用に失敗しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handlePatchKaraokeConfig = (patch: Partial<KaraokeSubtitleConfig>) => {
    if (isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    const nextConfig = karaokeSubtitleActions.patchCueConfig(
      projectId,
      selectedCue?.id ?? null,
      patch,
    );
    void Promise.resolve()
      .then(() => syncKaraokeToBackend(nextConfig, selectedCue?.id ?? null))
      .catch(() => {
        if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
          setKaraokeStatus("カラオケ設定の同期に失敗しました", "error");
        }
      });
    setKaraokeStatus(null);
  };

  const handleApplyKaraokeToSelected = async () => {
    if (!selectedCue || isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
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
          const up = await studio.upsertSubtitleCue({
            ...selectedCue,
            style: {
              ...selectedCue.style,
              ...stylePatch,
            },
          });
          if (up === null) {
            setKaraokeStatus("選択字幕へのカラオケ設定反映に失敗しました", "error");
            return;
          }
        }
      }
      const syncRes = await syncKaraokeToBackend(nextConfig, selectedCue.id);
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (syncRes === null) {
        setKaraokeStatus("選択字幕へのカラオケ設定同期に失敗しました", "error");
        return;
      }
      setKaraokeStatus("選択中の字幕へカラオケ・装飾設定を反映しました", "ok");
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setKaraokeStatus("選択字幕へのカラオケ設定反映に失敗しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleApplyKaraokeToAll = async () => {
    if (cues.length === 0 || isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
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
          if (
            !mountedRef.current ||
            activeProjectIdRef.current !== startProjectId ||
            asyncTokenRef.current !== token
          ) {
            return;
          }
          const up = await studio.upsertSubtitleCue({
            ...cue,
            style: {
              ...cue.style,
              ...stylePatch,
            },
          });
          if (up === null) {
            setKaraokeStatus("全字幕へのカラオケ設定一括適用に失敗しました", "error");
            return;
          }
        }
      } else if (selectedCue) {
        const styledCues = applyStyleToAllCues(cues, selectedCue.style);
        for (const cue of styledCues) {
          if (
            !mountedRef.current ||
            activeProjectIdRef.current !== startProjectId ||
            asyncTokenRef.current !== token
          ) {
            return;
          }
          const up = await studio.upsertSubtitleCue(cue);
          if (up === null) {
            setKaraokeStatus("全字幕へのカラオケ設定一括適用に失敗しました", "error");
            return;
          }
        }
      }
      const syncRes = await studio.syncDefaultKaraokeSubtitle?.(nextConfig, true);
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (syncRes === null) {
        setKaraokeStatus("全字幕へのカラオケ設定同期に失敗しました", "error");
        return;
      }
      if (selectedCue) {
        studio.setSelectedSubtitleCueId(selectedCue.id);
      }
      const notice = `全 ${cues.length} 件の字幕へカラオケ・装飾設定を一括適用しました`;
      setKaraokeStatus(notice, "ok");
      setSrtStatus(notice, "ok");
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setKaraokeStatus("全字幕へのカラオケ設定一括適用に失敗しました", "error");
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleResetKaraoke = () => {
    if (isBusy) return;
    const startProjectId = activeProjectIdRef.current;
    karaokeSubtitleActions.resetCueConfig(projectId, selectedCue?.id ?? null);
    void Promise.resolve()
      .then(() => syncKaraokeToBackend(null, selectedCue?.id ?? null))
      .catch(() => {
        if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
          setKaraokeStatus("標準字幕への戻し同期に失敗しました", "error");
        }
      });
    setKaraokeStatus("標準字幕表示へ戻しました", "ok");
  };

  const handleJumpToNextSearchMatch = () => {
    const nextId = findNextCyclicCueId(searchSummary.matchedCueIds, selectedCue?.id ?? null);
    if (!nextId) {
      setBatchEditNotice({ tone: "warn", message: "一致する字幕がありません" });
      return;
    }
    const target = cues.find((c) => c.id === nextId);
    if (target) {
      studio.setSelectedSubtitleCueId(target.id);
      studio.setPlayheadMs(target.startMs);
    }
  };

  const handleJumpToNextQcIssue = () => {
    const nextId = findNextCyclicCueId(qcReport.issueCueIds, selectedCue?.id ?? null);
    if (!nextId) {
      setBatchEditNotice({ tone: "ok", message: "要確認の字幕はありません" });
      return;
    }
    const target = cues.find((c) => c.id === nextId);
    if (target) {
      studio.setSelectedSubtitleCueId(target.id);
      studio.setPlayheadMs(target.startMs);
      const issues = qcReport.issuesByCueId[target.id] ?? [];
      setBatchEditNotice({
        tone: "warn",
        message: `要確認字幕へ移動: ${issues.map((i) => i.labelJa).join("・")}`,
      });
    }
  };

  const handleReplaceSelectedCue = async () => {
    if (!selectedCue || isBusy) return;
    const result = replaceSubtitleCueText(cues, selectedCue.id, searchQuery, replaceText, {
      caseSensitive: searchCaseSensitive,
    });
    if (result.rejectedReason === "empty_query") {
      setBatchEditNotice({ tone: "warn", message: "検索語句を入力してください" });
      return;
    }
    if (result.rejectedReason === "no_match") {
      setBatchEditNotice({ tone: "warn", message: "選択中の字幕に一致する語句がありません" });
      return;
    }
    if (result.rejectedReason === "no_change") {
      setBatchEditNotice({ tone: "warn", message: "置換前後が同じ内容です" });
      return;
    }
    if (result.rejectedReason === "would_become_empty") {
      setBatchEditNotice({
        tone: "warn",
        message: "置換すると字幕が空になるため中止しました（削除はゴミ箱ボタンを使用）",
      });
      return;
    }
    if (!result.updatedCue) return;
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const res = await studio.upsertSubtitleCue(result.updatedCue);
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (res === null) {
        setBatchEditNotice({ tone: "error", message: "字幕の置換反映に失敗しました" });
        return;
      }
      studio.setSelectedSubtitleCueId(result.updatedCue.id);
      setBatchEditNotice({
        tone: "ok",
        message: `選択中の字幕を ${result.replacedCount} 箇所置換しました`,
      });
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setBatchEditNotice({ tone: "error", message: "字幕の置換中にエラーが発生しました" });
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleReplaceAllCues = async () => {
    if (isBusy) return;
    const result = replaceAllSubtitleCuesText(cues, searchQuery, replaceText, {
      caseSensitive: searchCaseSensitive,
    });
    if (result.rejectedReason === "empty_query") {
      setBatchEditNotice({ tone: "warn", message: "検索語句を入力してください" });
      return;
    }
    if (result.rejectedReason === "no_match") {
      setBatchEditNotice({ tone: "warn", message: "一致する字幕が見つかりません" });
      return;
    }
    if (result.rejectedReason === "no_change") {
      setBatchEditNotice({ tone: "warn", message: "置換前後が同じ内容です" });
      return;
    }
    if (result.rejectedReason === "would_become_empty") {
      setBatchEditNotice({
        tone: "warn",
        message: `置換すると空になるため ${result.skippedEmptyCount} 件をスキップしました`,
      });
      return;
    }
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      for (const updated of result.updatedCues) {
        if (
          !mountedRef.current ||
          activeProjectIdRef.current !== startProjectId ||
          asyncTokenRef.current !== token
        ) {
          return;
        }
        const res = await studio.upsertSubtitleCue(updated);
        if (res === null) {
          setBatchEditNotice({ tone: "error", message: "一括置換の途中で反映に失敗しました" });
          return;
        }
      }
      if (selectedCue) {
        studio.setSelectedSubtitleCueId(selectedCue.id);
      }
      const skipNote =
        result.skippedEmptyCount > 0 ? `（空になる ${result.skippedEmptyCount} 件はスキップ）` : "";
      setBatchEditNotice({
        tone: "ok",
        message: `${result.updatedCueCount} 件・計 ${result.totalReplacedCount} 箇所を一括置換しました${skipNote}`,
      });
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setBatchEditNotice({ tone: "error", message: "一括置換中にエラーが発生しました" });
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleSplitSelectedCue = async () => {
    if (!selectedCue || isBusy) return;
    const textarea = cueTextAreaRef.current;
    const cursorIndex =
      textarea &&
      typeof document !== "undefined" &&
      document.activeElement === textarea &&
      textarea.selectionStart === textarea.selectionEnd
        ? textarea.selectionStart
        : null;
    const result = splitSubtitleCue(selectedCue, cues, {
      playheadMs: studio.playheadMs,
      textCursorIndex: cursorIndex,
    });
    if (result.rejectedReason === "too_short") {
      setBatchEditNotice({
        tone: "warn",
        message: "表示時間が短すぎるため分割できません（400ms 以上必要）",
      });
      return;
    }
    if (result.rejectedReason === "text_too_short" || !result.first || !result.second) {
      setBatchEditNotice({
        tone: "warn",
        message: "本文が短すぎるため 2 件へ分割できません",
      });
      return;
    }
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const r1 = await studio.upsertSubtitleCue(result.first);
      const r2 = await studio.upsertSubtitleCue(result.second);
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (r1 === null || r2 === null) {
        setBatchEditNotice({ tone: "error", message: "字幕分割の反映に失敗しました" });
        return;
      }
      studio.setSelectedSubtitleCueId(result.second.id);
      studio.setPlayheadMs(result.second.startMs);
      setBatchEditNotice({
        tone: "ok",
        message: `字幕を ${formatRulerLabel(result.splitMs ?? result.second.startMs)} で 2 件に分割しました`,
      });
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setBatchEditNotice({ tone: "error", message: "字幕の分割中にエラーが発生しました" });
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleMergeSelectedWithNext = async () => {
    if (!selectedCue || !nextAdjacentCue || isBusy) return;
    const result = mergeSubtitleCueWithNext(cues, selectedCue.id, { separator: "\n" });
    if (result.rejectedReason || !result.merged || !result.removedCueId) {
      setBatchEditNotice({ tone: "warn", message: "結合できる次の字幕がありません" });
      return;
    }
    const startProjectId = activeProjectIdRef.current;
    const token = ++asyncTokenRef.current;
    setBatchBusy(true);
    try {
      const r1 = await studio.upsertSubtitleCue(result.merged);
      const r2 = await studio.removeSubtitleCue(result.removedCueId);
      if (
        !mountedRef.current ||
        activeProjectIdRef.current !== startProjectId ||
        asyncTokenRef.current !== token
      ) {
        return;
      }
      if (r1 === null || r2 === null) {
        setBatchEditNotice({ tone: "error", message: "字幕結合の反映に失敗しました" });
        return;
      }
      studio.setSelectedSubtitleCueId(result.merged.id);
      studio.setPlayheadMs(result.merged.startMs);
      setBatchEditNotice({
        tone: "ok",
        message: `隣接する字幕と結合しました（${formatRulerLabel(result.merged.startMs)}–${formatRulerLabel(result.merged.endMs)}）`,
      });
    } catch {
      if (mountedRef.current && activeProjectIdRef.current === startProjectId) {
        setBatchEditNotice({ tone: "error", message: "字幕の結合中にエラーが発生しました" });
      }
    } finally {
      if (mountedRef.current && asyncTokenRef.current === token) {
        setBatchBusy(false);
      }
    }
  };

  const handleApplyOffsetInput = () => {
    if (cues.length === 0 || isBusy) return;
    const delta = parseStrictSubtitleNumber(offsetInputMs, {
      integer: true,
      allowNegative: true,
      clamp: false,
    });
    if (delta === null || delta === 0) {
      setSrtStatus("0 以外の整数ミリ秒（例: -500 / 250）を入力してください", "error");
      return;
    }
    void handleShiftAllTiming(delta);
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
        className="sticky top-0 z-10 flex items-stretch gap-0.5 overflow-x-auto border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-0.5 py-1.5 text-[10px]"
      >
        <button
          type="button"
          role="tab"
          data-testid="subtitle-subtab-editor"
          aria-selected={activeView === "editor"}
          title="字幕の追加・時刻調整・スタイル編集"
          onClick={() => setActiveView("editor")}
          className={`flex h-[24px] flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] px-0.5 font-medium transition-colors ${
            activeView === "editor"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
              : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <MessageSquareText className="h-2.5 w-2.5 shrink-0 text-[var(--status-warn)]" />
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
          className={`flex h-[24px] flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] px-0.5 font-medium transition-colors ${
            activeView === "editor" && autoCapOpen
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
              : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <AudioWaveform className="h-2.5 w-2.5 shrink-0 text-[var(--tone-blue-fg)]" />
          <span className="whitespace-nowrap">音声同期</span>
        </button>
        <button
          type="button"
          role="tab"
          data-testid="subtitle-subtab-textedit"
          aria-selected={activeView === "textedit"}
          title="会話テキストの削除・並べ替えで映像・音声・字幕を同期カット編集"
          onClick={() => setActiveView("textedit")}
          className={`flex h-[24px] flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] px-0.5 font-medium transition-colors ${
            activeView === "textedit"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
              : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <FileText className="h-2.5 w-2.5 shrink-0 text-[var(--status-ok)]" />
          <span className="whitespace-nowrap">文字編集</span>
        </button>
        <button
          type="button"
          role="tab"
          data-testid="subtitle-subtab-templates"
          aria-selected={activeView === "templates"}
          title="モーションタイトル・テロップテンプレート一覧"
          onClick={() => setActiveView("templates")}
          className={`flex h-[24px] flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] px-0.5 font-medium transition-colors ${
            activeView === "templates"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
              : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Clapperboard className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="whitespace-nowrap">タイトル</span>
        </button>
        <button
          type="button"
          role="tab"
          data-testid="subtitle-subtab-l10n"
          aria-selected={activeView === "l10n"}
          title="多言語翻訳・読了速度QC・用語集・二言語併記書き出し"
          onClick={() => setActiveView("l10n")}
          className={`flex h-[24px] shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] px-1 font-medium transition-colors ${
            activeView === "l10n"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
              : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Globe className="h-2.5 w-2.5 shrink-0 text-[var(--tone-cyan-fg)]" />
          <span className="whitespace-nowrap">多言語</span>
        </button>
      </div>

      <div className="space-y-2.5 p-2.5">
        {activeView === "textedit" ? (
          <TextBasedEditingPanel studio={studio} storage={textEditStorage} />
        ) : activeView === "l10n" ? (
          <SubtitleLocalizationPanel studio={studio} storage={l10nStorage} />
        ) : activeView === "templates" ? (
          <div data-testid="subtitle-templates-view" className="space-y-2">
            {titleInsertFeedback && (
              <div
                role="status"
                data-testid="title-insert-confirmation"
                className="flex items-center justify-between gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1.5 text-[10px] text-[var(--text-primary)]"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                  <span className="truncate">{titleInsertFeedback.notice}</span>
                </div>
                <button
                  type="button"
                  data-testid="title-insert-open-editor"
                  onClick={() => {
                    studio.setSelectedSubtitleCueId(titleInsertFeedback.cueId);
                    setActiveView("editor");
                  }}
                  className="shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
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
              disabled={!timeline || isBusy}
              subtitleCount={cues.length}
              onApplyStyleToSubtitles={handleApplyStyleToSubtitles}
              onUndoBatchStyle={handleUndoBatchStyle}
              onRedoBatchStyle={handleRedoBatchStyle}
              canUndoBatchStyle={batchStyleHistory.undo > 0}
              canRedoBatchStyle={batchStyleHistory.redo > 0}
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
              disabled={isBusy}
              accept=".srt,.vtt,.ass,.txt"
              aria-label="字幕ファイル選択 (.srt / .vtt / .ass)"
              onChange={handleFileInputChange}
              className="hidden"
            />

            {/* Hidden Audio File Picker for Speech-Region Detection */}
            <input
              ref={audioFileInputRef}
              type="file"
              disabled={isBusy}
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
                    <span className="ml-1 text-[10px] font-normal text-[var(--text-muted)]">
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
                    disabled={isBusy}
                    onClick={() => void handleExportSrt()}
                    title="SRT 形式でワンクリック書き出し"
                    className={`flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
                  >
                    <Download className="h-3 w-3 text-[var(--accent-focus)]" />
                    <span>SRT 書き出し</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={handleExportVtt}
                    title="WebVTT 形式でワンクリック書き出し"
                    className={`flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
                  >
                    <Download className="h-3 w-3 text-[var(--tone-blue-fg)]" />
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
                      className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0 text-[10px] text-[var(--text-primary)]"
                    >
                      {subtitleTrack.defaultSubtitleStyle.fontFamily}{" "}
                      {subtitleTrack.defaultSubtitleStyle.fontSize}px
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    aria-label="字幕トラック既定デザイン選択"
                    disabled={isBusy}
                    data-testid="subtitle-track-default-select"
                    value={selectedDefaultPresetId}
                    onChange={(e) => setSelectedDefaultPresetId(e.target.value)}
                    className={`h-[22px] min-w-[120px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_CONTROL_CLASS}`}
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
                    disabled={!projectId || isBusy}
                    onClick={() => void handleApplyTrackDefaultPreset()}
                    className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                  >
                    既定に設定
                  </button>
                </div>
                <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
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
                  if (!isBusy) setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={handleDropSubtitleFile}
                className={`flex flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-dashed px-2 py-1.5 text-[10px] transition-colors ${
                  isDragOver
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                }`}
              >
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-[2px] border border-transparent text-left font-medium text-[var(--text-primary)] hover:text-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                  <span className="truncate">字幕ファイル読込（.srt / .vtt / .ass）</span>
                </button>
                <label className="flex shrink-0 cursor-pointer items-center gap-1 text-[10px] text-[var(--text-muted)]">
                  <input
                    type="checkbox"
                    disabled={isBusy}
                    checked={replaceOnImport}
                    onChange={(e) => setReplaceOnImport(e.target.checked)}
                    aria-label="読込時に既存字幕を置換"
                    className="h-3 w-3 accent-[var(--accent-focus)]"
                  />
                  <span>置換</span>
                </label>
              </section>

              {srtNotice && (
                <div
                  role={
                    srtNotice.tone === "error" || srtNotice.tone === "warn" ? "alert" : "status"
                  }
                  data-testid="subtitle-srt-status"
                  className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                    srtNotice.tone === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : srtNotice.tone === "warn"
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--accent-focus)]"
                  }`}
                >
                  {srtNotice.message}
                </div>
              )}

              <div className="flex gap-1">
                <input
                  ref={newTextInputRef}
                  type="text"
                  disabled={isBusy || !timeline}
                  value={newText}
                  onFocus={() => setFocusedField("newText")}
                  onBlur={() => setFocusedField((cur) => (cur === "newText" ? null : cur))}
                  onChange={(e) => setNewText(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e) || e.repeat) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAddCue();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setNewText("");
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="現在時刻に字幕を追加..."
                  aria-label="新規字幕テキスト"
                  className={`min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
                />
                <button
                  type="button"
                  disabled={isBusy || !timeline || !newText.trim()}
                  onClick={() => void handleAddCue()}
                  aria-label="字幕を追加"
                  className={`flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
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
                    disabled={!srtBuffer || isBusy}
                    onClick={() => void handleCopySrt()}
                    className={`flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
                  >
                    <Copy className="h-3 w-3" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    disabled={!srtBuffer.trim() || isBusy}
                    onClick={() =>
                      void handleImportSubtitleText(srtBuffer, undefined, replaceOnImport)
                    }
                    className={`h-[22px] rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] hover:shadow-[inset_0_0_0_1px_var(--accent-on-solid)] ${DISABLED_CONTROL_CLASS}`}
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
              statusMessage={autoCapNotice?.message ?? null}
              statusTone={autoCapNotice?.tone}
              busy={isBusy}
              canGenerate={Boolean(timeline) && autoCapPreviewCues.length > 0}
              onTriggerAudioSelect={() => {
                if (!isBusy) audioFileInputRef.current?.click();
              }}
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
                  <Sparkles className="h-3 w-3 shrink-0 text-[var(--status-warn)]" />
                  <span className="truncate whitespace-nowrap">カラオケ強調・テロップ装飾</span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {karaokeBadge.label && (
                    <span
                      data-testid="karaoke-subtitle-summary-badge"
                      className="max-w-[96px] truncate whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)]"
                    >
                      {karaokeBadge.label}
                    </span>
                  )}
                  <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">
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
                  busy={isBusy}
                  statusMessage={
                    karaokeNotice?.tone === "error" || karaokeNotice?.tone === "warn"
                      ? null
                      : (karaokeNotice?.message ?? null)
                  }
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
                {(karaokeNotice?.tone === "error" || karaokeNotice?.tone === "warn") && (
                  <p
                    role="alert"
                    data-testid="karaoke-subtitle-error"
                    className={`mt-1.5 rounded-[2px] border px-2 py-1 text-[10px] ${
                      karaokeNotice.tone === "warn"
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    }`}
                  >
                    {karaokeNotice.message}
                  </p>
                )}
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
                  <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-amber-fg)] tabular-nums">
                    重なり {overlapCount} 件
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <input
                  ref={offsetInputRef}
                  type="text"
                  inputMode="numeric"
                  disabled={cues.length === 0 || isBusy}
                  value={offsetInputMs}
                  onFocus={() => setFocusedField("offset")}
                  onBlur={() => setFocusedField((cur) => (cur === "offset" ? null : cur))}
                  onChange={(e) => setOffsetInputMs(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e) || e.repeat) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      handleApplyOffsetInput();
                      e.currentTarget.blur();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setOffsetInputMs("500");
                      e.currentTarget.blur();
                    }
                  }}
                  aria-label="全字幕オフセット (ms)"
                  className={`w-[74px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
                />
                <span className="text-[10px] text-[var(--text-muted)]">ms</span>
                <button
                  type="button"
                  disabled={cues.length === 0 || isBusy}
                  onClick={handleApplyOffsetInput}
                  className={`h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
                >
                  オフセット適用
                </button>
              </div>

              <div className="grid grid-cols-4 gap-1">
                {QUICK_OFFSET_PRESETS_MS.map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    disabled={cues.length === 0 || isBusy}
                    onClick={() => void handleShiftAllTiming(delta)}
                    className={`h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[10px] text-[var(--text-secondary)] tabular-nums hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
                  >
                    {delta > 0 ? `+${delta}ms` : `${delta}ms`}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={cues.length < 2 || isBusy}
                onClick={() => void handleResolveOverlaps()}
                className={`flex h-[24px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
              >
                <Sparkles className="h-3 w-3 text-[var(--status-warn)]" />
                <span>重なり字幕を自動整理</span>
              </button>
            </div>

            {/* Readability QC Summary Bar */}
            <div
              data-testid="subtitle-qc-bar"
              className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                <span className="flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                  <CheckCircle2
                    className={`h-3 w-3 shrink-0 ${
                      qcReport.counts.totalIssueCues > 0
                        ? "text-[var(--status-warn)]"
                        : "text-[var(--status-ok)]"
                    }`}
                  />
                  <span>読みやすさ品質チェック</span>
                </span>
                <span
                  data-testid="subtitle-qc-summary-badge"
                  className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                    qcReport.counts.totalIssueCues > 0
                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {qcReport.counts.totalIssueCues > 0
                    ? `要確認 ${qcReport.counts.totalIssueCues} 件`
                    : "問題 0 件"}
                </span>
              </div>

              {qcReport.counts.totalIssueCues > 0 && (
                <div className="flex flex-wrap gap-1 text-[10px] tabular-nums">
                  {qcReport.counts.cpsExceeded > 0 && (
                    <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[var(--tone-amber-fg)]">
                      速すぎ {qcReport.counts.cpsExceeded}
                    </span>
                  )}
                  {qcReport.counts.lineTooLong > 0 && (
                    <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[var(--tone-amber-fg)]">
                      行長すぎ {qcReport.counts.lineTooLong}
                    </span>
                  )}
                  {qcReport.counts.tooShort > 0 && (
                    <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[var(--btn-danger-fg)]">
                      短すぎ {qcReport.counts.tooShort}
                    </span>
                  )}
                  {qcReport.counts.overlap > 0 && (
                    <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[var(--btn-danger-fg)]">
                      重なり {qcReport.counts.overlap}
                    </span>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="subtitle-qc-filter-btn"
                  aria-pressed={filterQcOnly}
                  onClick={() => setFilterQcOnly((prev) => !prev)}
                  className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium ${
                    filterQcOnly
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  要確認のみ表示
                </button>
                <button
                  type="button"
                  data-testid="subtitle-qc-next-btn"
                  disabled={qcReport.counts.totalIssueCues === 0}
                  onClick={handleJumpToNextQcIssue}
                  className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  次の問題へ
                </button>
                <button
                  type="button"
                  aria-expanded={qcSettingsOpen}
                  onClick={() => setQcSettingsOpen((prev) => !prev)}
                  className="ml-auto h-[22px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  基準調整
                </button>
              </div>

              {qcSettingsOpen && (
                <div className="grid grid-cols-3 gap-1 border-t border-[var(--border-subtle)] pt-1.5 text-[10px]">
                  <label htmlFor="subtitle-qc-max-cps-input" className="space-y-0.5">
                    <span className="block text-[var(--text-muted)]">上限(字/秒)</span>
                    <DraftNumberInput
                      id="subtitle-qc-max-cps-input"
                      min={1}
                      max={40}
                      step={0.5}
                      allowNegative={false}
                      allowZero={false}
                      clamp
                      value={qcMaxCps}
                      ariaLabel="上限(字/秒)"
                      testId="subtitle-qc-max-cps-input"
                      onCommit={setQcMaxCps}
                      className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                    />
                  </label>
                  <label htmlFor="subtitle-qc-max-chars-input" className="space-y-0.5">
                    <span className="block text-[var(--text-muted)]">1行上限字</span>
                    <DraftNumberInput
                      id="subtitle-qc-max-chars-input"
                      min={4}
                      max={60}
                      step={1}
                      integer
                      allowNegative={false}
                      allowZero={false}
                      clamp
                      value={qcMaxCharsPerLine}
                      ariaLabel="1行上限字"
                      testId="subtitle-qc-max-chars-input"
                      onCommit={setQcMaxCharsPerLine}
                      className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                    />
                  </label>
                  <label htmlFor="subtitle-qc-min-duration-input" className="space-y-0.5">
                    <span className="block text-[var(--text-muted)]">最短(ms)</span>
                    <DraftNumberInput
                      id="subtitle-qc-min-duration-input"
                      min={100}
                      max={5000}
                      step={100}
                      integer
                      allowNegative={false}
                      allowZero={false}
                      clamp
                      value={qcMinDurationMs}
                      ariaLabel="最短(ms)"
                      testId="subtitle-qc-min-duration-input"
                      onCommit={setQcMinDurationMs}
                      className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Cross-Subtitle Search & Batch Replace Bar */}
            <div
              data-testid="subtitle-search-replace-bar"
              className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                <span className="flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                  <Search className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                  <span>検索・一括置換</span>
                </span>
                <span
                  data-testid="subtitle-search-count"
                  className="text-[10px] text-[var(--text-secondary)] tabular-nums"
                >
                  {searchSummary.query
                    ? `一致 ${searchSummary.matchedCueCount} 件 / ${searchSummary.totalMatches} 箇所`
                    : "全字幕を対象に検索"}
                </span>
              </div>

              <div className="flex items-center gap-1">
                <input
                  ref={searchInputRef}
                  type="text"
                  data-testid="subtitle-search-input"
                  aria-label="字幕を検索"
                  value={searchQuery}
                  onFocus={() => setFocusedField("search")}
                  onBlur={() => setFocusedField((cur) => (cur === "search" ? null : cur))}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e) || e.repeat) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setSearchQuery("");
                      setBatchEditNotice(null);
                      e.currentTarget.blur();
                    }
                  }}
                  onChange={(e) => {
                    setBatchEditNotice(null);
                    setSearchQuery(e.target.value);
                  }}
                  placeholder="検索する語句..."
                  className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  data-testid="subtitle-search-case-btn"
                  aria-pressed={searchCaseSensitive}
                  title="大文字・小文字を区別"
                  onClick={() => setSearchCaseSensitive((prev) => !prev)}
                  className={`h-[24px] shrink-0 rounded-[2px] border px-1.5 font-mono text-[10px] font-semibold ${
                    searchCaseSensitive
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  Aa
                </button>
                <button
                  type="button"
                  data-testid="subtitle-search-filter-btn"
                  aria-pressed={filterSearchOnly}
                  onClick={() => setFilterSearchOnly((prev) => !prev)}
                  className={`h-[24px] shrink-0 rounded-[2px] border px-1.5 text-[10px] font-medium ${
                    filterSearchOnly
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  絞込
                </button>
                <button
                  type="button"
                  data-testid="subtitle-search-next-btn"
                  disabled={searchSummary.matchedCueCount === 0}
                  onClick={handleJumpToNextSearchMatch}
                  className="h-[24px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  次へ
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <input
                  ref={replaceInputRef}
                  type="text"
                  data-testid="subtitle-replace-input"
                  aria-label="置換後の語句"
                  value={replaceText}
                  onFocus={() => setFocusedField("replace")}
                  onBlur={() => setFocusedField((cur) => (cur === "replace" ? null : cur))}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e) || e.repeat) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setReplaceText("");
                      setBatchEditNotice(null);
                      e.currentTarget.blur();
                    }
                  }}
                  onChange={(e) => {
                    setBatchEditNotice(null);
                    setReplaceText(e.target.value);
                  }}
                  placeholder="置換後の語句（空欄で語句削除）"
                  className="h-[24px] min-w-[120px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  data-testid="subtitle-replace-one-btn"
                  disabled={!searchSummary.query || !selectedCue || isBusy}
                  onClick={() => void handleReplaceSelectedCue()}
                  className={`inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
                >
                  <Replace className="h-3 w-3" />
                  <span>1件置換</span>
                </button>
                <button
                  type="button"
                  data-testid="subtitle-replace-all-btn"
                  disabled={!searchSummary.query || searchSummary.matchedCueCount === 0 || isBusy}
                  onClick={() => void handleReplaceAllCues()}
                  className={`inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] hover:shadow-[inset_0_0_0_1px_var(--accent-on-solid)] ${DISABLED_CONTROL_CLASS}`}
                >
                  <span>すべて置換</span>
                </button>
              </div>

              {batchEditNotice && (
                <p
                  role={
                    batchEditNotice.tone === "error" || batchEditNotice.tone === "warn"
                      ? "alert"
                      : "status"
                  }
                  data-testid="subtitle-batch-status"
                  className={`m-0 text-[10px] leading-snug ${
                    batchEditNotice.tone === "error"
                      ? "text-[var(--btn-danger-fg)]"
                      : batchEditNotice.tone === "warn"
                        ? "text-[var(--status-warn)]"
                        : "text-[var(--status-ok)]"
                  }`}
                >
                  {batchEditNotice.message}
                </p>
              )}
            </div>

            {/* Subtitle Cue List */}
            <div className="max-h-[140px] space-y-1 overflow-y-auto">
              {visibleCues.length === 0 ? (
                <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2.5 text-center text-[10px] text-[var(--text-muted)]">
                  {cues.length === 0
                    ? "字幕はまだありません。上の入力欄または字幕ファイル読込から追加してください。"
                    : "条件に一致する字幕がありません。絞り込みを解除して確認してください。"}
                </p>
              ) : (
                visibleCues.map((cue) => {
                  const active = selectedCue?.id === cue.id;
                  const cueIssues = qcReport.issuesByCueId[cue.id] ?? [];
                  const matchCount = searchSummary.matchCountByCueId[cue.id] ?? 0;
                  return (
                    <div
                      key={cue.id}
                      data-testid={`subtitle-cue-row-${cue.id}`}
                      className={`flex items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1 text-[11px] ${
                        active
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                          : matchCount > 0
                            ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)]"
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
                        <div className="flex flex-wrap items-center gap-1 text-[10px] tabular-nums">
                          <span className="text-[var(--status-warn)]">
                            {formatRulerLabel(cue.startMs)} – {formatRulerLabel(cue.endMs)} ·{" "}
                            {cue.style.position}
                          </span>
                          {matchCount > 0 && (
                            <span className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--bg-surface)] px-1 text-[10px] font-semibold text-[var(--tone-blue-fg)]">
                              一致 {matchCount}
                            </span>
                          )}
                          {cueIssues.map((issue) => (
                            <span
                              key={`${issue.code}-${issue.detailJa}`}
                              title={issue.detailJa}
                              className={`rounded-[2px] border px-1 text-[10px] font-semibold ${
                                issue.code === "overlap" || issue.code === "too_short"
                                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                                  : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              }`}
                            >
                              {issue.labelJa}
                            </span>
                          ))}
                        </div>
                        <div className="truncate text-[11px] text-[var(--text-primary)]">
                          {cue.text}
                        </div>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label="この字幕を削除"
                        onClick={() => void handleRemoveCue(cue.id)}
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-transparent text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg-hover)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CONTROL_CLASS}`}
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
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      data-testid="subtitle-split-btn"
                      disabled={isBusy}
                      onClick={() => void handleSplitSelectedCue()}
                      title="再生位置（区間内）または本文の中央・句読点で 2 件に分割"
                      className={`inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
                    >
                      <Scissors className="h-3 w-3 shrink-0" />
                      <span>分割</span>
                    </button>
                    <button
                      type="button"
                      data-testid="subtitle-merge-next-btn"
                      disabled={!nextAdjacentCue || isBusy}
                      onClick={() => void handleMergeSelectedWithNext()}
                      title="直後の字幕と 1 件に結合"
                      className={`inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
                    >
                      <Merge className="h-3 w-3 shrink-0" />
                      <span>次と結合</span>
                    </button>
                    <button
                      type="button"
                      disabled={cues.length === 0 || isBusy}
                      onClick={() => void handleApplyStyleToAll()}
                      title="現在の書体・サイズ・色・縁取り・背景帯・配置・アニメーションを全字幕へ統一適用"
                      className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] hover:shadow-[inset_0_0_0_1px_var(--accent-on-solid)] ${DISABLED_CONTROL_CLASS}`}
                    >
                      <Paintbrush className="h-3 w-3 shrink-0" />
                      <span>このスタイルを全字幕へ一括適用</span>
                    </button>
                  </div>
                </div>

                <textarea
                  ref={cueTextAreaRef}
                  rows={2}
                  value={selectedCue.text}
                  aria-label="選択字幕テキスト"
                  onChange={(e) => updateSelectedCue({ text: e.target.value })}
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />

                {/* Start / End Time */}
                <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                  <label htmlFor="subtitle-start-sec-input" className="space-y-0.5">
                    <span className="text-[var(--text-secondary)]">開始 (秒)</span>
                    <DraftNumberInput
                      id="subtitle-start-sec-input"
                      step={0.1}
                      min={0}
                      allowNegative={false}
                      clamp={false}
                      value={Number((selectedCue.startMs / 1000).toFixed(2))}
                      ariaLabel="開始 (秒)"
                      testId="subtitle-start-sec-input"
                      onCommit={(sec) => updateSelectedCue({ startMs: Math.round(sec * 1000) })}
                      onInvalid={() =>
                        setSrtStatus("開始時刻は 0 以上の数値（秒）で入力してください", "error")
                      }
                      className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                    />
                  </label>
                  <label htmlFor="subtitle-end-sec-input" className="space-y-0.5">
                    <span className="text-[var(--text-secondary)]">終了 (秒)</span>
                    <DraftNumberInput
                      id="subtitle-end-sec-input"
                      step={0.1}
                      min={0.2}
                      allowNegative={false}
                      clamp={false}
                      value={Number((selectedCue.endMs / 1000).toFixed(2))}
                      ariaLabel="終了 (秒)"
                      testId="subtitle-end-sec-input"
                      onCommit={(sec) => updateSelectedCue({ endMs: Math.round(sec * 1000) })}
                      onInvalid={() =>
                        setSrtStatus("終了時刻は 0.2 以上の数値（秒）で入力してください", "error")
                      }
                      className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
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
                      <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                        字幕尺 {selectedCueDurationMs}ms
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={typewriterInputRef}
                        type="text"
                        inputMode="numeric"
                        data-testid="subtitle-typewriter-reveal-ms-input"
                        aria-label="文字送り完了時間 (ms)"
                        placeholder={`自動 (${resolveTypewriterRevealDurationMs(selectedCueDurationMs, null)}ms)`}
                        value={activeTypewriterDraftRaw}
                        onFocus={() => setFocusedField("typewriter")}
                        onBlur={() => setFocusedField((cur) => (cur === "typewriter" ? null : cur))}
                        onKeyDown={(e) => {
                          if (isImeComposingStudioKey(e) || e.repeat) return;
                          if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            setTypewriterDraft(null);
                            setPendingAnimationError(null);
                            e.currentTarget.blur();
                          } else if (e.key === "Enter") {
                            e.preventDefault();
                            e.stopPropagation();
                            e.currentTarget.blur();
                          }
                        }}
                        onChange={(e) => handleTypewriterRevealDraftChange(e.target.value)}
                        className="h-[24px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                      />
                      <button
                        type="button"
                        data-testid="subtitle-typewriter-auto-btn"
                        onClick={() => handleTypewriterRevealDraftChange("")}
                        className="h-[24px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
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
                            className="h-[20px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[10px] text-[var(--text-secondary)] tabular-nums hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                          >
                            {Math.round(ratio * 100)}% ({(targetMs / 1000).toFixed(1)}s)
                          </button>
                        );
                      })}
                    </div>
                    {selectedTypewriterPreview && (
                      <div
                        data-testid="subtitle-typewriter-schedule-summary"
                        className="rounded-[2px] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px] leading-snug text-[var(--text-secondary)] tabular-nums"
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
                    className="space-y-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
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
                          className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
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
                      value={normalizeHexColor6(selectedCue.style.colorHex, "#ffffff")}
                      onChange={(e) =>
                        updateSelectedStyle({
                          colorHex: normalizeHexColor6(e.target.value, "#ffffff"),
                        })
                      }
                      className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[var(--text-secondary)]">縁取り色</span>
                    <input
                      type="color"
                      value={normalizeHexColor6(selectedCue.style.outlineColorHex, "#000000")}
                      onChange={(e) =>
                        updateSelectedStyle({
                          outlineColorHex: normalizeHexColor6(e.target.value, "#000000"),
                        })
                      }
                      className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[var(--text-secondary)]">背景色</span>
                    <input
                      type="color"
                      value={normalizeHexColor6(selectedCue.style.backgroundHex, "#000000")}
                      onChange={(e) =>
                        updateSelectedStyle({
                          backgroundHex: normalizeHexColor6(e.target.value, "#000000"),
                        })
                      }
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
