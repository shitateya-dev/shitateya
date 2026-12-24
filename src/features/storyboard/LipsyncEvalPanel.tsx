import {
  AlertTriangle,
  AudioLines,
  BarChart3,
  Bookmark,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Download,
  Eye,
  FileText,
  Lock,
  Pause,
  Play,
  Redo2,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Star,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { blurFocusedTextEntryInModal, createLifoSubEditorStack } from "../../app/modalFocusGuards";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { BibleVersionDocument } from "../bible/bibleVersionEngine";
import type { ShotCastingDocument } from "../bible/shotCastingEngine";
import type { WorldBibleEntry } from "../bible/worldBibleEngine";
import { AutoExpressionLipsyncStudioPanel } from "./AutoExpressionLipsyncStudioPanel";
import {
  BLINK_STATE_META,
  BLINK_STATE_ORDER,
  type BlinkProposalParams,
  type BlinkState,
  buildCelExposureSheet,
  buildLipsyncEvaluationReportMarkdown,
  CHANNEL_ADOPTION_LABELS,
  type ChannelAdoptionStatus,
  type CharacterMouthProfile,
  cloneLipsyncEvalDocument,
  compareWithAndWithoutSettings,
  computeEvaluationMetrics,
  evaluateAdoptionDecision,
  formatFrameTimecode24,
  LIPSYNC_FPS,
  type LipsyncEvalDocument,
  MOUTH_VISEME_META,
  MOUTH_VISEME_ORDER,
  type MouthProposalParams,
  type MouthViseme,
  resolveActiveCharacterAndExpression,
  syncCharacterProfilesWithBible,
  verifyCharacterMouthIsolation,
} from "./lipsyncEvalEngine";
import {
  buildLipsyncExportPayload,
  countLipsyncTimingDiffs,
  deleteCustomLipsyncRecipe,
  exportLipsyncByFormat,
  extractLipsyncTimingParams,
  filterCelExposureRows,
  filterLipsyncRecipes,
  formatTimingParamsSummary,
  importLipsyncJson,
  LIPSYNC_CEL_FILTER_OPTIONS,
  LIPSYNC_HISTORY_LIMIT,
  type LipsyncCelFilter,
  type LipsyncDuplicatePolicy,
  type LipsyncExportFormat,
  type LipsyncTimingParams,
  type LipsyncTimingRecipe,
  listAllLipsyncRecipes,
  loadCustomLipsyncRecipes,
  saveCustomLipsyncRecipes,
  toggleFavoriteLipsyncRecipe,
  upsertCustomLipsyncRecipe,
} from "./lipsyncEvalExport";
import {
  getLipsyncEvalState,
  LIPSYNC_EVAL_STORAGE_KEY,
  type LipsyncEvalSectionTab,
  lipsyncEvalActions,
  useLipsyncEvalState,
} from "./lipsyncEvalStore";

const MAX_LIPSYNC_IMPORT_BYTES = 1_000_000;

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Strips C0/C1 control characters, DEL, and Unicode line/paragraph separators (U+2028/U+2029).
 */
function stripUnsafeCharsForLipsync(raw: string): { value: string; adjusted: boolean } {
  let out = "";
  let adjusted = false;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      code < 0x20 ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      adjusted = true;
      continue;
    }
    out += raw[i];
  }
  return { value: out, adjusted };
}

function sanitizeDecodedJsonValue(value: unknown): { value: unknown; adjustedCount: number } {
  if (typeof value === "string") {
    const clean = stripUnsafeCharsForLipsync(value);
    return { value: clean.value, adjustedCount: clean.adjusted ? 1 : 0 };
  }
  if (Array.isArray(value)) {
    let adjustedCount = 0;
    const next = value.map((item) => {
      const res = sanitizeDecodedJsonValue(item);
      adjustedCount += res.adjustedCount;
      return res.value;
    });
    return { value: next, adjustedCount };
  }
  if (typeof value === "object" && value !== null) {
    let adjustedCount = 0;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleanVal = sanitizeDecodedJsonValue(v);
      adjustedCount += cleanVal.adjustedCount;
      out[k] = cleanVal.value;
    }
    return { value: out, adjustedCount };
  }
  return { value, adjustedCount: 0 };
}

function parseFiniteSliderValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function getActiveWindowEscapeEvent(): {
  type?: string;
  key?: string;
  repeat?: boolean;
} | null {
  if (typeof window === "undefined") return null;
  const ev = (window as { event?: { type?: string; key?: string; repeat?: boolean } }).event;
  return ev ?? null;
}

export interface LipsyncEvalPanelProps {
  readonly projectId?: string | null;
  readonly activeCutId?: string | null;
  readonly bibleEntries?: readonly WorldBibleEntry[];
  readonly bibleVersionDoc?: BibleVersionDocument | null;
  readonly castingDoc?: ShotCastingDocument | null;
}

const SECTION_TABS: readonly {
  readonly id: LipsyncEvalSectionTab;
  readonly labelJa: string;
}[] = [
  { id: "preview_sheet", labelJa: "確認再生・分離採否" },
  { id: "character_isolation", labelJa: "人物隔離・設定比較" },
  { id: "metrics_report", labelJa: "比較計測・採否レポート" },
];

function toneBadgeClass(
  tone: "neutral" | "emerald" | "amber" | "danger" | "blue" | "purple",
): string {
  switch (tone) {
    case "emerald":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "amber":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    case "danger":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
    case "blue":
      return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
    case "purple":
      return "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]";
    default:
      return "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]";
  }
}

function adoptionBadgeTone(status: ChannelAdoptionStatus): "neutral" | "emerald" | "danger" {
  if (status === "adopted") return "emerald";
  if (status === "rejected") return "danger";
  return "neutral";
}

function renderMouthSvgShape(viseme: MouthViseme, palette: CharacterMouthProfile["visualPalette"]) {
  const stroke = "#2a1b1f";
  const fill = palette.mouthFillColor;
  const isSharp = palette.mouthStyle === "sharp";
  switch (viseme) {
    case "closed":
      return isSharp ? (
        <path d="M 86 122 L 114 122" stroke={stroke} strokeWidth="2.8" strokeLinecap="round" />
      ) : (
        <path
          d="M 86 122 Q 100 125 114 122"
          fill="none"
          stroke={stroke}
          strokeWidth="2.6"
          strokeLinecap="round"
        />
      );
    case "a":
      return (
        <g>
          <path
            d={
              isSharp
                ? "M 83 114 L 117 114 L 112 135 Q 100 139 88 135 Z"
                : "M 84 114 Q 100 112 116 114 Q 116 136 100 137 Q 84 136 84 114 Z"
            }
            fill={fill}
            stroke={stroke}
            strokeWidth="2.4"
          />
          <path d="M 89 116 L 111 116 L 110 120 L 90 120 Z" fill="#ffffff" opacity="0.92" />
          <ellipse cx="100" cy="131" rx="9" ry="4" fill="#d97782" />
        </g>
      );
    case "i":
      return (
        <g>
          <rect
            x="80"
            y="117"
            width="40"
            height="10"
            rx={isSharp ? "2" : "5"}
            fill="#ffffff"
            stroke={stroke}
            strokeWidth="2.3"
          />
          <line
            x1="84"
            y1="122"
            x2="116"
            y2="122"
            stroke={stroke}
            strokeWidth="1.2"
            opacity="0.45"
          />
        </g>
      );
    case "u":
      return (
        <ellipse cx="100" cy="123" rx="7.5" ry="7" fill={fill} stroke={stroke} strokeWidth="2.4" />
      );
    case "e":
      return (
        <g>
          <path
            d="M 81 116 Q 100 114 119 116 Q 117 130 100 131 Q 83 130 81 116 Z"
            fill={fill}
            stroke={stroke}
            strokeWidth="2.3"
          />
          <path d="M 85 117 L 115 117 L 114 121 L 86 121 Z" fill="#ffffff" opacity="0.9" />
        </g>
      );
    case "o":
      return (
        <ellipse
          cx="100"
          cy="124"
          rx={isSharp ? "9.5" : "10.5"}
          ry="11"
          fill={fill}
          stroke={stroke}
          strokeWidth="2.4"
        />
      );
  }
}

function renderEyeSvgShape(
  cx: number,
  blinkState: BlinkState,
  palette: CharacterMouthProfile["visualPalette"],
) {
  const stroke = "#1e222b";
  if (blinkState === "closed") {
    return (
      <path
        d={`M ${cx - 12} 88 Q ${cx} 93 ${cx + 12} 88`}
        fill="none"
        stroke={stroke}
        strokeWidth="3"
        strokeLinecap="round"
      />
    );
  }
  if (blinkState === "half") {
    return (
      <g>
        <ellipse
          cx={cx}
          cy="88"
          rx="11"
          ry="4.5"
          fill="#ffffff"
          stroke={stroke}
          strokeWidth="2.2"
        />
        <ellipse cx={cx} cy="88.5" rx="4.5" ry="3.8" fill={palette.eyeColor} />
        <line
          x1={cx - 12}
          y1="84.5"
          x2={cx + 12}
          y2="84.5"
          stroke={stroke}
          strokeWidth="2.8"
          strokeLinecap="round"
        />
      </g>
    );
  }
  return (
    <g>
      <ellipse
        cx={cx}
        cy="88"
        rx="11.5"
        ry="9.5"
        fill="#ffffff"
        stroke={stroke}
        strokeWidth="2.2"
      />
      <circle cx={cx} cy="88.5" r="5.5" fill={palette.eyeColor} />
      <circle cx={cx - 2.2} cy="86" r="2" fill="#ffffff" />
      <path
        d={`M ${cx - 12} 81 Q ${cx} 77 ${cx + 12} 81`}
        fill="none"
        stroke={stroke}
        strokeWidth="2.8"
        strokeLinecap="round"
      />
    </g>
  );
}

function CharacterFaceMonitor({
  character,
  viseme,
  blinkState,
  isSilenceFalseOpen,
  isLockedHold,
  isManualEdited,
  frameIndex,
  segmentLabelJa,
}: {
  readonly character: CharacterMouthProfile;
  readonly viseme: MouthViseme;
  readonly blinkState: BlinkState;
  readonly isSilenceFalseOpen: boolean;
  readonly isLockedHold: boolean;
  readonly isManualEdited: boolean;
  readonly frameIndex: number;
  readonly segmentLabelJa: string;
}) {
  const { visualPalette } = character;
  return (
    <div
      data-testid="lipsync-face-monitor"
      className="relative flex flex-col items-center justify-between rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5"
    >
      <div className="flex w-full items-center justify-between gap-1 text-[10px]">
        <span className="font-timecode rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-semibold text-[var(--text-primary)]">
          {formatFrameTimecode24(frameIndex)} · {frameIndex + 1}/120コマ
        </span>
        <span className="truncate text-[var(--text-secondary)]">{segmentLabelJa}</span>
      </div>

      <svg
        viewBox="0 0 200 176"
        className="my-1.5 h-[142px] w-[168px] shrink-0"
        role="img"
        aria-label={`${character.characterNameJa} 口形:${MOUTH_VISEME_META[viseme].shortLabelJa} 目:${BLINK_STATE_META[blinkState].shortLabelJa}`}
      >
        {/* Soft studio backdrop */}
        <rect
          x="4"
          y="4"
          width="192"
          height="168"
          rx="10"
          fill="var(--bg-panel)"
          stroke={isSilenceFalseOpen ? "var(--status-danger)" : "var(--border-default)"}
          strokeWidth={isSilenceFalseOpen ? "2.5" : "1.5"}
        />
        {/* Shoulders / collar */}
        <path d="M 48 168 Q 100 144 152 168 Z" fill={visualPalette.accentColor} opacity="0.32" />
        {/* Hair back */}
        <ellipse cx="100" cy="84" rx="58" ry="62" fill={visualPalette.hairColor} />
        {/* Face contour */}
        <path
          d="M 54 78 Q 54 146 100 152 Q 146 146 146 78 Q 146 40 100 40 Q 54 40 54 78 Z"
          fill={visualPalette.skinColor}
          stroke="#463532"
          strokeWidth="2"
        />
        {/* Hair bangs */}
        <path
          d="M 46 78 Q 52 32 100 30 Q 148 32 154 78 L 138 62 L 122 73 L 104 58 L 86 74 L 68 61 Z"
          fill={visualPalette.hairColor}
        />
        {/* Eyebrows */}
        <path
          d="M 65 72 Q 76 68 86 72"
          fill="none"
          stroke={visualPalette.hairColor}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <path
          d="M 114 72 Q 124 68 135 72"
          fill="none"
          stroke={visualPalette.hairColor}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        {/* Eyes */}
        {renderEyeSvgShape(76, blinkState, visualPalette)}
        {renderEyeSvgShape(124, blinkState, visualPalette)}
        {/* Nose */}
        <path
          d="M 100 99 L 98 106 L 102 107"
          fill="none"
          stroke="#8a6558"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        {/* Mouth */}
        {renderMouthSvgShape(viseme, visualPalette)}
      </svg>

      <div className="flex w-full flex-wrap items-center justify-between gap-1 text-[10px]">
        <div className="flex flex-wrap items-center gap-1">
          <span
            data-testid="lipsync-monitor-mouth-badge"
            className={`rounded-[2px] border px-1.5 py-0.5 font-semibold ${toneBadgeClass("blue")}`}
          >
            口: {character.celDrawingPrefixJa}-{MOUTH_VISEME_META[viseme].celCode}
          </span>
          <span
            data-testid="lipsync-monitor-eye-badge"
            className={`rounded-[2px] border px-1.5 py-0.5 font-semibold ${toneBadgeClass("purple")}`}
          >
            目: {character.eyeDrawingPrefixJa}-{BLINK_STATE_META[blinkState].celCode}
          </span>
        </div>
        {isSilenceFalseOpen ? (
          <span
            data-testid="lipsync-monitor-silence-error"
            className={`inline-flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 font-semibold ${toneBadgeClass("danger")}`}
          >
            <AlertTriangle className="h-3 w-3" />
            無音誤開閉
          </span>
        ) : isLockedHold ? (
          <span
            data-testid="lipsync-monitor-locked-badge"
            className={`inline-flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 font-semibold ${toneBadgeClass("amber")}`}
          >
            <Lock className="h-3 w-3" />
            手決め止め保護
          </span>
        ) : isManualEdited ? (
          <span
            data-testid="lipsync-monitor-manual-badge"
            className={`inline-flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 font-semibold ${toneBadgeClass("emerald")}`}
          >
            <ShieldCheck className="h-3 w-3" />
            手動修正保護
          </span>
        ) : (
          <span className="text-[var(--text-secondary)]">自動候補</span>
        )}
      </div>
    </div>
  );
}

interface CharacterHistoryBucket {
  readonly past: readonly LipsyncEvalDocument[];
  readonly future: readonly LipsyncEvalDocument[];
}

interface CharacterAbState {
  readonly activeSlot: "A" | "B";
  readonly slotA: LipsyncTimingParams;
  readonly slotB: LipsyncTimingParams;
}

function persistDocumentSafe(doc: LipsyncEvalDocument): void {
  if (typeof globalThis === "undefined") return;
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return;
  try {
    storage.setItem(LIPSYNC_EVAL_STORAGE_KEY, JSON.stringify(doc));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function LipsyncEvalPanel({
  projectId,
  activeCutId,
  bibleEntries,
  bibleVersionDoc,
  castingDoc,
}: LipsyncEvalPanelProps) {
  const store = useLipsyncEvalState();
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [copyReportError, setCopyReportError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const copyReportReqIdRef = useRef(0);
  const copyReportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shareCopyReqIdRef = useRef(0);
  const escapeHeldRef = useRef(false);
  const drawerStackRef = useRef(createLifoSubEditorStack<"recipes" | "share">());

  // Recipes state (persisted in localStorage with safe recovery)
  const [recipeLoadState] = useState(() => loadCustomLipsyncRecipes());
  const [customRecipes, setCustomRecipes] = useState<readonly LipsyncTimingRecipe[]>(
    recipeLoadState.recipes,
  );
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [recipeNameDraft, setRecipeNameDraft] = useState("");
  const [recipeNoteDraft, setRecipeNoteDraft] = useState("");
  const [recipeSearchQuery, setRecipeSearchQuery] = useState("");
  const [recipeFeedback, setRecipeFeedback] = useState<{
    readonly tone: "success" | "warning" | "danger";
    readonly message: string;
  } | null>(() =>
    recipeLoadState.recovered
      ? {
          tone: "warning",
          message: "破損した保存レシピを検出し、安全な初期状態へ復旧しました。",
        }
      : null,
  );

  // Share / Export / Import drawer state
  const [shareOpen, setShareOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<LipsyncExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<LipsyncDuplicatePolicy>("skip");
  const [shareText, setShareText] = useState("");
  const [shareFeedback, setShareFeedback] = useState<{
    readonly tone: "success" | "warning" | "danger";
    readonly message: string;
  } | null>(null);

  // Cel exposure sheet status filter
  const [celFilter, setCelFilter] = useState<LipsyncCelFilter>("all");

  // Per-character isolated Undo/Redo (max 50 steps) & A/B compare slots
  const [historyByChar, setHistoryByChar] = useState<Record<string, CharacterHistoryBucket>>({});
  const [abByChar, setAbByChar] = useState<Record<string, CharacterAbState>>({});

  const syncedCharacters = useMemo(
    () =>
      syncCharacterProfilesWithBible(store.document.characters, {
        bibleEntries,
        bibleVersionDoc,
        castingDoc,
        activeCutId,
      }),
    [store.document.characters, bibleEntries, bibleVersionDoc, castingDoc, activeCutId],
  );

  const effectiveDoc = useMemo(
    () => ({
      ...store.document,
      characters: syncedCharacters,
    }),
    [store.document, syncedCharacters],
  );

  const { character: activeCharacter, expression: activeExpression } = useMemo(
    () =>
      resolveActiveCharacterAndExpression(
        effectiveDoc.characters,
        effectiveDoc.selectedCharacterId,
        effectiveDoc.selectedExpressionId,
      ),
    [effectiveDoc.characters, effectiveDoc.selectedCharacterId, effectiveDoc.selectedExpressionId],
  );

  const metrics = useMemo(() => computeEvaluationMetrics(effectiveDoc), [effectiveDoc]);
  const isolation = useMemo(() => verifyCharacterMouthIsolation(effectiveDoc), [effectiveDoc]);
  const settingsComp = useMemo(() => compareWithAndWithoutSettings(effectiveDoc), [effectiveDoc]);
  const recommendation = useMemo(() => evaluateAdoptionDecision(effectiveDoc), [effectiveDoc]);
  const celExposureRows = useMemo(() => buildCelExposureSheet(effectiveDoc), [effectiveDoc]);
  const reportMarkdown = useMemo(
    () => buildLipsyncEvaluationReportMarkdown(effectiveDoc),
    [effectiveDoc],
  );

  // 24fps synchronized preview loop
  useEffect(() => {
    if (!store.isPlaying) return;
    const intervalId = setInterval(
      () => {
        lipsyncEvalActions.stepFrame(1);
      },
      Math.round(1000 / LIPSYNC_FPS),
    );
    return () => clearInterval(intervalId);
  }, [store.isPlaying]);

  const currentIdx = store.currentFrameIndex;
  const currentAudio = effectiveDoc.sample.frames[currentIdx] ?? effectiveDoc.sample.frames[0];
  const currentMouth = effectiveDoc.mouthFrames[currentIdx] ?? effectiveDoc.mouthFrames[0];
  const currentBlink = effectiveDoc.blinkFrames[currentIdx] ?? effectiveDoc.blinkFrames[0];
  const currentIsLocked = Boolean(effectiveDoc.lockedHoldFrames[currentIdx]);
  const currentIsManual =
    effectiveDoc.manualEditedFrames.mouth[currentIdx] !== undefined ||
    effectiveDoc.manualEditedFrames.blink[currentIdx] !== undefined;

  const appliedMouthCelCount = useMemo(
    () => celExposureRows.filter((r) => r.mouthCelLabelJa !== null).length,
    [celExposureRows],
  );
  const appliedEyeCelCount = useMemo(
    () => celExposureRows.filter((r) => r.eyeCelLabelJa !== null).length,
    [celExposureRows],
  );

  const jumpToNextSilenceError = () => {
    if (metrics.candidateSilenceFalseOpenFrames.length === 0) return;
    const next =
      metrics.candidateSilenceFalseOpenFrames.find((f) => f > currentIdx) ??
      metrics.candidateSilenceFalseOpenFrames[0];
    lipsyncEvalActions.setCurrentFrameIndex(next);
  };

  const jumpToNextBlink = () => {
    const blinkIndices = effectiveDoc.blinkFrames
      .filter((b) => b.blinkState !== "open")
      .map((b) => b.frameIndex);
    if (blinkIndices.length === 0) return;
    const next = blinkIndices.find((f) => f > currentIdx) ?? blinkIndices[0];
    lipsyncEvalActions.setCurrentFrameIndex(next);
  };

  const clearCopyReportTimer = () => {
    if (copyReportTimerRef.current !== null) {
      clearTimeout(copyReportTimerRef.current);
      copyReportTimerRef.current = null;
    }
  };

  // Cleanup timers, in-flight async guards, and stop playback only if active on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      copyReportReqIdRef.current += 1;
      shareCopyReqIdRef.current += 1;
      escapeHeldRef.current = false;
      if (copyReportTimerRef.current !== null) {
        clearTimeout(copyReportTimerRef.current);
        copyReportTimerRef.current = null;
      }
      if (getLipsyncEvalState().isPlaying) {
        lipsyncEvalActions.setIsPlaying(false);
      }
    };
  }, []);

  const hasOpenDrawer = recipesOpen || shareOpen;

  const setRecipesDrawerOpen = (nextOpen: boolean) => {
    drawerStackRef.current.syncOpen("recipes", nextOpen);
    setRecipesOpen(nextOpen);
  };

  const setShareDrawerOpen = (nextOpen: boolean) => {
    drawerStackRef.current.syncOpen("share", nextOpen);
    setShareOpen(nextOpen);
  };

  const escapeHandlerRef = useRef<() => void>(() => {});
  escapeHandlerRef.current = () => {
    const winEv = getActiveWindowEscapeEvent();
    if (
      escapeHeldRef.current ||
      (winEv?.type === "keydown" && winEv.key === "Escape" && winEv.repeat === true)
    ) {
      return;
    }
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    if (activeEl && activeEl.tagName?.toUpperCase() === "SELECT") {
      return;
    }
    const isRealEscapeKeyDown = winEv?.type === "keydown" && winEv.key === "Escape";
    if (blurFocusedTextEntryInModal(panelRef.current)) {
      if (isRealEscapeKeyDown) {
        escapeHeldRef.current = true;
      }
      return;
    }
    const topDrawer = drawerStackRef.current.popLatest();
    if (topDrawer === "share") {
      setShareOpen(false);
      if (isRealEscapeKeyDown) {
        escapeHeldRef.current = true;
      }
      return;
    }
    if (topDrawer === "recipes") {
      setRecipesOpen(false);
      if (isRealEscapeKeyDown) {
        escapeHeldRef.current = true;
      }
    }
  };

  useEffect(() => {
    if (!hasOpenDrawer) {
      escapeHeldRef.current = false;
      return;
    }
    const unregister = registerModalEscapeHandler(() => escapeHandlerRef.current());
    const clearHeld = () => {
      escapeHeldRef.current = false;
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        escapeHeldRef.current = false;
      }
    };
    const handleVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        escapeHeldRef.current = false;
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("keyup", handleKeyUp, true);
      window.addEventListener("blur", clearHeld);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }
    return () => {
      unregister();
      escapeHeldRef.current = false;
      if (typeof window !== "undefined") {
        window.removeEventListener("keyup", handleKeyUp, true);
        window.removeEventListener("blur", clearHeld);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
  }, [hasOpenDrawer]);

  const handleCopyReport = async () => {
    const reqId = ++copyReportReqIdRef.current;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      if (mountedRef.current && copyReportReqIdRef.current === reqId) {
        clearCopyReportTimer();
        setCopiedNotice(false);
        setCopyReportError(
          "クリップボードを利用できません。レポート欄から手動で選択してコピーしてください。",
        );
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(reportMarkdown);
      if (!mountedRef.current || copyReportReqIdRef.current !== reqId) return;
      clearCopyReportTimer();
      setCopyReportError(null);
      setCopiedNotice(true);
      copyReportTimerRef.current = setTimeout(() => {
        copyReportTimerRef.current = null;
        if (mountedRef.current && copyReportReqIdRef.current === reqId) {
          setCopiedNotice(false);
        }
      }, 1800);
    } catch {
      if (!mountedRef.current || copyReportReqIdRef.current !== reqId) return;
      clearCopyReportTimer();
      setCopiedNotice(false);
      setCopyReportError(
        "レポートのコピーに失敗しました。レポート欄から手動で選択してコピーしてください。",
      );
    }
  };

  const activeCharId = activeCharacter.characterId;
  const activeHistory: CharacterHistoryBucket = historyByChar[activeCharId] ?? {
    past: [],
    future: [],
  };
  const currentTimingParams = useMemo(
    () => extractLipsyncTimingParams(effectiveDoc.mouthParams, effectiveDoc.blinkParams),
    [effectiveDoc.mouthParams, effectiveDoc.blinkParams],
  );
  const activeAb: CharacterAbState = abByChar[activeCharId] ?? {
    activeSlot: "A",
    slotA: currentTimingParams,
    slotB: currentTimingParams,
  };
  const abDiffCount = useMemo(
    () => countLipsyncTimingDiffs(activeAb.slotA, activeAb.slotB),
    [activeAb.slotA, activeAb.slotB],
  );

  const allRecipes = useMemo(() => listAllLipsyncRecipes(customRecipes), [customRecipes]);
  const sanitizedRecipeSearchQuery = useMemo(
    () => stripUnsafeCharsForLipsync(recipeSearchQuery).value,
    [recipeSearchQuery],
  );
  const filteredRecipes = useMemo(
    () => filterLipsyncRecipes(allRecipes, sanitizedRecipeSearchQuery),
    [allRecipes, sanitizedRecipeSearchQuery],
  );

  const recordHistory = (snapshotDoc: LipsyncEvalDocument, charId: string) => {
    const cloned = cloneLipsyncEvalDocument(snapshotDoc);
    setHistoryByChar((prev) => {
      const bucket = prev[charId] ?? { past: [], future: [] };
      const nextPast = [...bucket.past, cloned].slice(-LIPSYNC_HISTORY_LIMIT);
      return {
        ...prev,
        [charId]: { past: nextPast, future: [] },
      };
    });
  };

  const syncActiveAbSlot = (charId: string, nextParams: LipsyncTimingParams) => {
    setAbByChar((prev) => {
      const current = prev[charId] ?? {
        activeSlot: "A" as const,
        slotA: currentTimingParams,
        slotB: currentTimingParams,
      };
      return {
        ...prev,
        [charId]:
          current.activeSlot === "A"
            ? { ...current, slotA: nextParams }
            : { ...current, slotB: nextParams },
      };
    });
  };

  const handleUpdateMouthParams = (patch: Partial<MouthProposalParams>) => {
    recordHistory(store.document, activeCharId);
    const nextParams = extractLipsyncTimingParams(
      { ...store.document.mouthParams, ...patch },
      store.document.blinkParams,
    );
    syncActiveAbSlot(activeCharId, nextParams);
    lipsyncEvalActions.updateMouthParamsAndRepropose(patch);
  };

  const handleUpdateBlinkParams = (patch: Partial<BlinkProposalParams>) => {
    recordHistory(store.document, activeCharId);
    const nextParams = extractLipsyncTimingParams(store.document.mouthParams, {
      ...store.document.blinkParams,
      ...patch,
    });
    syncActiveAbSlot(activeCharId, nextParams);
    lipsyncEvalActions.updateBlinkParamsAndRepropose(patch);
  };

  const handleManualEditMouth = (frameIndex: number, viseme: MouthViseme) => {
    recordHistory(store.document, activeCharId);
    lipsyncEvalActions.manualEditMouth(frameIndex, viseme);
  };

  const handleManualEditBlink = (frameIndex: number, blinkState: BlinkState) => {
    recordHistory(store.document, activeCharId);
    lipsyncEvalActions.manualEditBlink(frameIndex, blinkState);
  };

  const handleToggleLockedHold = (frameIndex: number) => {
    recordHistory(store.document, activeCharId);
    lipsyncEvalActions.toggleLockedHold(frameIndex);
  };

  const handleSetMouthAdoption = (status: ChannelAdoptionStatus) => {
    recordHistory(store.document, activeCharId);
    lipsyncEvalActions.setMouthAdoption(status);
  };

  const handleSetBlinkAdoption = (status: ChannelAdoptionStatus) => {
    recordHistory(store.document, activeCharId);
    lipsyncEvalActions.setBlinkAdoption(status);
  };

  const handleApplyTimingParams = (
    params: LipsyncTimingParams,
    labelJa: string,
    switchSlotTo?: "A" | "B",
  ) => {
    recordHistory(store.document, activeCharId);
    setAbByChar((prev) => {
      const current = prev[activeCharId] ?? {
        activeSlot: "A" as const,
        slotA: currentTimingParams,
        slotB: currentTimingParams,
      };
      const slot = switchSlotTo ?? current.activeSlot;
      if (switchSlotTo) {
        return { ...prev, [activeCharId]: { ...current, activeSlot: switchSlotTo } };
      }
      return {
        ...prev,
        [activeCharId]:
          slot === "A" ? { ...current, slotA: params } : { ...current, slotB: params },
      };
    });
    lipsyncEvalActions.updateMouthParamsAndRepropose({
      silenceGateThreshold: params.silenceGateThreshold,
      vowelSensitivity: params.vowelSensitivity,
      minHoldFrames: params.minHoldFrames,
    });
    lipsyncEvalActions.updateBlinkParamsAndRepropose({
      minPauseFrames: params.minPauseFrames,
      blinkCadenceFrames: params.blinkCadenceFrames,
      blinkSensitivity: params.blinkSensitivity,
    });
    lipsyncEvalActions.setStatusBanner({
      tone: "info",
      message: `${labelJa}（${activeCharacter.characterNameJa}・別人物混入 0 件・手直し／止め保護を維持）。`,
    });
  };

  const handleSwitchAbSlot = (targetSlot: "A" | "B") => {
    if (activeAb.activeSlot === targetSlot) return;
    const savedCurrent = activeAb;
    const targetParams = targetSlot === "A" ? savedCurrent.slotA : savedCurrent.slotB;
    handleApplyTimingParams(
      targetParams,
      `比較案を「案${targetSlot}」へ切り替えました（差分 ${countLipsyncTimingDiffs(savedCurrent.slotA, savedCurrent.slotB)}項目）`,
      targetSlot,
    );
  };

  const handleUndo = () => {
    if (activeHistory.past.length === 0) return;
    const targetDoc = cloneLipsyncEvalDocument(activeHistory.past[activeHistory.past.length - 1]);
    const currentSnapshot = cloneLipsyncEvalDocument(store.document);
    const nextPast = activeHistory.past.slice(0, -1);
    const nextFuture = [currentSnapshot, ...activeHistory.future].slice(0, LIPSYNC_HISTORY_LIMIT);
    const prevSection = store.activeSection;
    const prevFrame = store.currentFrameIndex;

    setHistoryByChar((prev) => ({
      ...prev,
      [activeCharId]: { past: nextPast, future: nextFuture },
    }));
    syncActiveAbSlot(
      activeCharId,
      extractLipsyncTimingParams(targetDoc.mouthParams, targetDoc.blinkParams),
    );
    persistDocumentSafe(targetDoc);
    lipsyncEvalActions.resetStore(targetDoc);
    lipsyncEvalActions.setActiveSection(prevSection);
    lipsyncEvalActions.setCurrentFrameIndex(prevFrame);
    lipsyncEvalActions.setStatusBanner({
      tone: "info",
      message: `${activeCharacter.characterNameJa}の操作を1手戻しました（残り戻せる手数 ${nextPast.length}）。`,
    });
  };

  const handleRedo = () => {
    if (activeHistory.future.length === 0) return;
    const targetDoc = cloneLipsyncEvalDocument(activeHistory.future[0]);
    const currentSnapshot = cloneLipsyncEvalDocument(store.document);
    const nextPast = [...activeHistory.past, currentSnapshot].slice(-LIPSYNC_HISTORY_LIMIT);
    const nextFuture = activeHistory.future.slice(1);
    const prevSection = store.activeSection;
    const prevFrame = store.currentFrameIndex;

    setHistoryByChar((prev) => ({
      ...prev,
      [activeCharId]: { past: nextPast, future: nextFuture },
    }));
    syncActiveAbSlot(
      activeCharId,
      extractLipsyncTimingParams(targetDoc.mouthParams, targetDoc.blinkParams),
    );
    persistDocumentSafe(targetDoc);
    lipsyncEvalActions.resetStore(targetDoc);
    lipsyncEvalActions.setActiveSection(prevSection);
    lipsyncEvalActions.setCurrentFrameIndex(prevFrame);
    lipsyncEvalActions.setStatusBanner({
      tone: "info",
      message: `${activeCharacter.characterNameJa}の操作を1手やり直しました（残りやり直せる手数 ${nextFuture.length}）。`,
    });
  };

  const handleResetEval = () => {
    copyReportReqIdRef.current += 1;
    shareCopyReqIdRef.current += 1;
    clearCopyReportTimer();
    setCopiedNotice(false);
    setCopyReportError(null);
    setRecipeFeedback(null);
    setShareFeedback(null);
    setRecipeNameDraft("");
    setRecipeNoteDraft("");
    setRecipeSearchQuery("");
    setShareText("");
    setHistoryByChar({});
    setAbByChar({});
    setCelFilter("all");
    lipsyncEvalActions.resetStore();
  };

  const handleSaveRecipe = () => {
    const cleanName = stripUnsafeCharsForLipsync(recipeNameDraft);
    const cleanNote = stripUnsafeCharsForLipsync(recipeNoteDraft);
    const res = upsertCustomLipsyncRecipe(customRecipes, {
      name: cleanName.value,
      note: cleanNote.value,
      params: currentTimingParams,
    });
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    const extraAdjusted = (cleanName.adjusted ? 1 : 0) + (cleanNote.adjusted ? 1 : 0);
    setCustomRecipes(res.recipes);
    saveCustomLipsyncRecipes(res.recipes);
    setRecipeNameDraft("");
    setRecipeNoteDraft("");
    setRecipeFeedback({
      tone: res.adjustedCount > 0 || extraAdjusted > 0 ? "warning" : "success",
      message:
        extraAdjusted > 0 ? `${res.messageJa}（制御文字・行区切りを除去しました）` : res.messageJa,
    });
  };

  const handleToggleRecipeFavorite = (name: string) => {
    const res = toggleFavoriteLipsyncRecipe(customRecipes, name);
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomLipsyncRecipes(res.recipes);
    setRecipeFeedback({ tone: "success", message: res.messageJa });
  };

  const handleDeleteRecipe = (name: string) => {
    const res = deleteCustomLipsyncRecipe(customRecipes, name);
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomLipsyncRecipes(res.recipes);
    setRecipeFeedback({ tone: "success", message: res.messageJa });
  };

  const matchedSheetRows = useMemo(
    () =>
      filterCelExposureRows(
        celExposureRows,
        effectiveDoc.mouthFrames,
        effectiveDoc.blinkFrames,
        effectiveDoc.sample.frames,
        celFilter,
      ),
    [
      celExposureRows,
      effectiveDoc.mouthFrames,
      effectiveDoc.blinkFrames,
      effectiveDoc.sample.frames,
      celFilter,
    ],
  );

  // When no filter is active, keep compact 10-frame window around current cursor;
  // when filtered, show every matched frame inside a scrollable container.
  const sheetWindowStart = Math.max(0, Math.min(110, currentIdx - 3));
  const visibleSheetRows =
    celFilter === "all"
      ? matchedSheetRows.slice(sheetWindowStart, sheetWindowStart + 10)
      : matchedSheetRows;

  const generateExportText = (fmt: LipsyncExportFormat) => {
    const rowsToExport = celFilter === "all" ? celExposureRows : matchedSheetRows;
    const payload = buildLipsyncExportPayload({
      doc: effectiveDoc,
      characterNameJa: activeCharacter.characterNameJa,
      expressionNameJa: activeExpression.expressionNameJa,
      adoptedVersionLabelJa: activeCharacter.adoptedVersionLabelJa,
      cutCodeJa: activeCharacter.cutCodeJa,
      activeSlotLabel: activeAb.activeSlot === "A" ? "案A" : "案B",
      rows: rowsToExport,
      customRecipes,
    });
    const text = exportLipsyncByFormat(payload, fmt);
    setShareText(text);
    const label = fmt === "csv" ? "CSV（UTF-8 BOM付）" : fmt === "json" ? "JSON" : "Markdown";
    setShareFeedback({
      tone: "success",
      message: `${label} 形式で書き出しました（${rowsToExport.length} コマ・内部ID非露出）。`,
    });
  };

  const handleCopyShareText = async () => {
    if (!shareText.trim()) {
      setShareFeedback({
        tone: "warning",
        message: "先に「書き出し」を押して出力を生成してください。",
      });
      return;
    }
    const reqId = ++shareCopyReqIdRef.current;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      if (mountedRef.current && shareCopyReqIdRef.current === reqId) {
        setShareFeedback({
          tone: "warning",
          message:
            "クリップボードを利用できない環境のため、テキスト欄から手動でコピーしてください。",
        });
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(shareText);
      if (!mountedRef.current || shareCopyReqIdRef.current !== reqId) return;
      setShareFeedback({ tone: "success", message: "出力内容をクリップボードへコピーしました。" });
    } catch {
      if (!mountedRef.current || shareCopyReqIdRef.current !== reqId) return;
      setShareFeedback({
        tone: "danger",
        message: "出力内容のコピーに失敗しました。テキスト欄から選択してコピーしてください。",
      });
    }
  };

  const handleImportJson = () => {
    if (utf8ByteLength(shareText) > MAX_LIPSYNC_IMPORT_BYTES) {
      setShareFeedback({
        tone: "danger",
        message: "取り込みデータが大きすぎます（上限 1 MB）。内容を分割して再度お試しください。",
      });
      return;
    }
    let textForImport = shareText;
    let decodedAdjustedCount = 0;
    const trimmed = shareText.trim();
    if (trimmed.length > 0) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const sanitized = sanitizeDecodedJsonValue(parsed);
        decodedAdjustedCount = sanitized.adjustedCount;
        textForImport = JSON.stringify(sanitized.value);
      } catch {
        // Leave raw text untouched so importLipsyncJson reports malformed JSON cleanly.
      }
    }
    const res = importLipsyncJson(textForImport, customRecipes, importPolicy);
    if (!res.ok) {
      setShareFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomLipsyncRecipes(res.recipes);
    setShareFeedback({
      tone:
        res.adjustedCount > 0 || res.protectedCount > 0 || decodedAdjustedCount > 0
          ? "warning"
          : "success",
      message:
        decodedAdjustedCount > 0
          ? `${res.messageJa}（制御文字・行区切りを除去しました: ${decodedAdjustedCount}件）`
          : res.messageJa,
    });
  };

  return (
    <div
      ref={panelRef}
      data-testid="lipsync-eval-panel"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* Top Evaluation Context & Section Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            data-testid="lipsync-licensed-sample-badge"
            className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("emerald")}`}
          >
            <ShieldCheck className="h-3 w-3" />
            許諾済み 5秒・120コマ（24fps）
          </span>
          <span
            data-testid="lipsync-local-only-badge"
            className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("blue")}`}
          >
            ローカル完結・自動外部送信 0件
          </span>
          <span className="hidden truncate text-[10px] text-[var(--text-secondary)] xl:inline">
            {effectiveDoc.sample.dialogueTextJa}
          </span>
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {/* Character & Expression Selector (#508 / #509 linked) */}
          <label className="flex min-w-0 max-w-full items-center gap-1 text-[10px] text-[var(--text-secondary)]">
            <span className="shrink-0">対象人物</span>
            <select
              data-testid="lipsync-character-select"
              aria-label="対象カットの人物を選択"
              value={activeCharacter.characterId}
              onChange={(e) => lipsyncEvalActions.selectCharacter(e.target.value)}
              className="h-[24px] min-w-0 max-w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] font-medium text-[var(--select-fg)]"
            >
              {effectiveDoc.characters.map((ch) => (
                <option key={ch.characterId} value={ch.characterId}>
                  {ch.characterNameJa}（{ch.adoptedVersionLabelJa}）
                </option>
              ))}
            </select>
          </label>

          <label className="flex min-w-0 max-w-full items-center gap-1 text-[10px] text-[var(--text-secondary)]">
            <span className="shrink-0">許可表情</span>
            <select
              data-testid="lipsync-expression-select"
              aria-label="使用許可された表情セットを選択"
              value={activeExpression.expressionId}
              onChange={(e) =>
                lipsyncEvalActions.selectCharacter(activeCharacter.characterId, e.target.value)
              }
              className="h-[24px] min-w-0 max-w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] font-medium text-[var(--select-fg)]"
            >
              {activeCharacter.expressions.map((exp) => (
                <option key={exp.expressionId} value={exp.expressionId}>
                  {exp.expressionNameJa}
                </option>
              ))}
            </select>
          </label>

          {/* Sub-section Tabs */}
          <div
            role="tablist"
            aria-label="口パク・まばたき評価セクション"
            className="flex max-w-full flex-wrap items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5"
          >
            {SECTION_TABS.map((tab) => {
              const active = store.activeSection === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  data-testid={`lipsync-section-tab-${tab.id}`}
                  aria-selected={active}
                  onClick={() => lipsyncEvalActions.setActiveSection(tab.id)}
                  className={`h-[20px] whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                    active
                      ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tab.labelJa}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            data-testid="lipsync-reset-eval-btn"
            onClick={handleResetEval}
            title="評価状態を初期状態へ戻す"
            className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-3 w-3" />
            <span>初期化</span>
          </button>
        </div>
      </div>

      {/* Status Banner */}
      {store.statusBanner && (
        <div
          data-testid="lipsync-status-banner"
          role={
            store.statusBanner.tone === "danger" || store.statusBanner.tone === "warning"
              ? "alert"
              : "status"
          }
          aria-live={
            store.statusBanner.tone === "danger" || store.statusBanner.tone === "warning"
              ? "assertive"
              : "polite"
          }
          className={`flex shrink-0 items-start justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5 text-[11px] ${
            store.statusBanner.tone === "success"
              ? "bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
              : store.statusBanner.tone === "warning"
                ? "bg-[var(--toast-warn-bg)] text-[var(--tone-amber-fg)]"
                : store.statusBanner.tone === "danger"
                  ? "bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
                  : "bg-[var(--toast-info-bg)] text-[var(--tone-blue-fg)]"
          }`}
        >
          <span className="min-w-0 break-words font-medium leading-snug">
            {store.statusBanner.message}
          </span>
          <button
            type="button"
            onClick={() => lipsyncEvalActions.setStatusBanner(null)}
            aria-label="通知を閉じる"
            className="shrink-0 rounded-[2px] p-0.5 text-current hover:bg-[var(--bg-hover)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Always-visible 4-KPI Summary Strip */}
      <div className="grid shrink-0 grid-cols-1 gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 sm:grid-cols-2 lg:grid-cols-4">
        <div
          data-testid="lipsync-kpi-time"
          className="min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5"
        >
          <div className="text-[10px] text-[var(--text-secondary)]">
            作業時間（手作業 → 候補＋修正）
          </div>
          <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-1">
            <span className="font-timecode whitespace-nowrap text-[13px] font-bold text-[var(--text-primary)]">
              {metrics.manualWorkSeconds}秒 → {metrics.candidateTotalWorkSeconds}秒
            </span>
            <span
              className={`whitespace-nowrap rounded-[2px] border px-1 py-0 text-[10px] font-semibold ${
                metrics.timeReductionPercent >= 30
                  ? toneBadgeClass("emerald")
                  : toneBadgeClass("amber")
              }`}
            >
              -{metrics.timeReductionPercent}%
            </span>
          </div>
        </div>

        <div
          data-testid="lipsync-kpi-frames"
          className="min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5"
        >
          <div className="text-[10px] text-[var(--text-secondary)]">
            直したコマ数（全120コマ中）
          </div>
          <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-1">
            <span className="font-timecode whitespace-nowrap text-[13px] font-bold text-[var(--text-primary)]">
              {metrics.manualEditedFrames} → {metrics.candidateCorrectedFrames} コマ
            </span>
            <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
              手動保護 {isolation.manualEditedPreservedCount} / 止め{" "}
              {isolation.lockedHoldPreservedCount}
            </span>
          </div>
        </div>

        <div
          data-testid="lipsync-kpi-silence-errors"
          className="min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5"
        >
          <div className="text-[10px] text-[var(--text-secondary)]">
            無音時の誤った口開閉（48無音コマ）
          </div>
          <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-1">
            <span
              className={`font-timecode whitespace-nowrap text-[13px] font-bold ${
                metrics.candidateSilenceFalseOpenCount === 0
                  ? "text-[var(--status-ok)]"
                  : "text-[var(--btn-danger-fg)]"
              }`}
            >
              {metrics.candidateSilenceFalseOpenCount} コマ
            </span>
            <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
              手作業基準 {metrics.manualSilenceFalseOpenCount} コマ
            </span>
          </div>
        </div>

        <div
          data-testid="lipsync-kpi-isolation"
          className="min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5"
        >
          <div className="text-[10px] text-[var(--text-secondary)]">
            人物別口形隔離（{activeCharacter.characterNameJa}）
          </div>
          <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-1">
            <span
              className={`font-timecode whitespace-nowrap text-[13px] font-bold ${
                isolation.foreignCharacterMixCount === 0
                  ? "text-[var(--status-ok)]"
                  : "text-[var(--btn-danger-fg)]"
              }`}
            >
              別人物混入 {isolation.foreignCharacterMixCount} 件
            </span>
            <span
              className={`whitespace-nowrap rounded-[2px] border px-1 py-0 text-[10px] font-semibold ${toneBadgeClass("emerald")}`}
            >
              設定削減 -{settingsComp.savedFixFramesBySettings}コマ
            </span>
          </div>
        </div>
      </div>

      {/* Compact Operations Bar: Undo/Redo, A/B Compare, Recipes, Share */}
      <div
        data-testid="lipsync-ops-bar"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-3 py-1.5 text-[10px]"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="lipsync-undo-btn"
            disabled={activeHistory.past.length === 0}
            onClick={handleUndo}
            className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            <Undo2 className="h-3 w-3" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="lipsync-redo-btn"
            disabled={activeHistory.future.length === 0}
            onClick={handleRedo}
            className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            <Redo2 className="h-3 w-3" />
            <span>やり直す</span>
          </button>
          <span
            data-testid="lipsync-history-count"
            className="font-timecode shrink-0 whitespace-nowrap text-[var(--text-secondary)]"
          >
            履歴 {activeHistory.past.length}/{LIPSYNC_HISTORY_LIMIT}
          </span>

          <span className="mx-0.5 h-3.5 w-px bg-[var(--border-default)]" aria-hidden="true" />

          <fieldset
            aria-label="タイミング調整の二案比較"
            className="m-0 flex shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5"
          >
            <button
              type="button"
              data-testid="lipsync-ab-slot-a-btn"
              onClick={() => handleSwitchAbSlot("A")}
              className={`h-[18px] whitespace-nowrap rounded-[2px] px-2 font-semibold transition-colors ${
                activeAb.activeSlot === "A"
                  ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              案A
            </button>
            <button
              type="button"
              data-testid="lipsync-ab-slot-b-btn"
              onClick={() => handleSwitchAbSlot("B")}
              className={`h-[18px] whitespace-nowrap rounded-[2px] px-2 font-semibold transition-colors ${
                activeAb.activeSlot === "B"
                  ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              案B
            </button>
          </fieldset>
          <span
            data-testid="lipsync-ab-diff-badge"
            className={`font-timecode shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 font-semibold ${
              abDiffCount > 0 ? toneBadgeClass("amber") : toneBadgeClass("neutral")
            }`}
          >
            差分 {abDiffCount}項目
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="lipsync-recipes-toggle-btn"
            aria-expanded={recipesOpen}
            onClick={() => setRecipesDrawerOpen(!recipesOpen)}
            className={`flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 font-semibold ${
              recipesOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Bookmark className="h-3 w-3" />
            <span>定番レシピ ({allRecipes.length})</span>
          </button>
          <button
            type="button"
            data-testid="lipsync-share-toggle-btn"
            aria-expanded={shareOpen}
            onClick={() => setShareDrawerOpen(!shareOpen)}
            className={`flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 font-semibold ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Share2 className="h-3 w-3" />
            <span>検品表共有</span>
          </button>
        </div>
      </div>

      {/* Collapsible Timing Recipes Drawer */}
      {recipesOpen && (
        <div
          data-testid="lipsync-recipes-drawer"
          className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 text-[10px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[var(--text-primary)]">
                定番タイミングレシピ（6項目・既定3種保護）
              </span>
              <span className="text-[var(--text-secondary)]">
                現在値: {formatTimingParamsSummary(currentTimingParams)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  data-testid="lipsync-recipe-search-input"
                  aria-label="レシピ名・メモで検索"
                  value={recipeSearchQuery}
                  onChange={(e) => setRecipeSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e) || e.repeat) return;
                    if (e.key === "Enter") e.preventDefault();
                  }}
                  placeholder="名前・メモ検索"
                  className="h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none sm:w-[148px]"
                />
              </div>
              {recipeSearchQuery && (
                <button
                  type="button"
                  data-testid="lipsync-recipe-search-clear-btn"
                  onClick={() => setRecipeSearchQuery("")}
                  className="h-[24px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  解除
                </button>
              )}
              <span
                data-testid="lipsync-recipe-match-count"
                className="font-timecode whitespace-nowrap text-[var(--text-secondary)]"
              >
                表示 {filteredRecipes.length} / {allRecipes.length} 件
              </span>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <input
              type="text"
              data-testid="lipsync-recipe-name-input"
              aria-label="保存するレシピ名"
              value={recipeNameDraft}
              onChange={(e) => setRecipeNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e) || e.repeat) return;
                if (e.key === "Enter") e.preventDefault();
              }}
              placeholder="新しいレシピ名（例: 朝の静かな独白）"
              className="h-[26px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none sm:w-[210px]"
            />
            <input
              type="text"
              data-testid="lipsync-recipe-note-input"
              aria-label="レシピのメモ"
              value={recipeNoteDraft}
              onChange={(e) => setRecipeNoteDraft(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e) || e.repeat) return;
                if (e.key === "Enter") e.preventDefault();
              }}
              placeholder="用途メモ（任意）"
              className="h-[26px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none sm:min-w-[180px] sm:flex-1"
            />
            <button
              type="button"
              data-testid="lipsync-recipe-save-btn"
              onClick={handleSaveRecipe}
              className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
            >
              <Bookmark className="h-3 w-3" />
              <span>現在値を保存</span>
            </button>
          </div>

          {recipeFeedback && (
            <div
              data-testid="lipsync-recipe-feedback"
              role={recipeFeedback.tone === "success" ? "status" : "alert"}
              aria-live={recipeFeedback.tone === "success" ? "polite" : "assertive"}
              className={`mt-1.5 break-words rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
                recipeFeedback.tone === "success"
                  ? toneBadgeClass("emerald")
                  : recipeFeedback.tone === "warning"
                    ? toneBadgeClass("amber")
                    : toneBadgeClass("danger")
              }`}
            >
              {recipeFeedback.message}
            </div>
          )}

          {filteredRecipes.length === 0 ? (
            <div
              data-testid="lipsync-recipe-empty"
              className="mt-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-center text-[var(--text-secondary)]"
            >
              条件に一致するレシピはありません。「解除」で一覧へ戻れます。
            </div>
          ) : (
            <div className="mt-2 grid max-h-[168px] grid-cols-1 gap-1.5 overflow-y-auto md:grid-cols-2 xl:grid-cols-3">
              {filteredRecipes.map((recipe) => (
                <div
                  key={`${recipe.builtIn ? "builtin" : "custom"}:${recipe.name.toLowerCase()}`}
                  data-testid={`lipsync-recipe-card-${recipe.builtIn ? "builtin" : "custom"}`}
                  className="flex flex-col justify-between gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1">
                        {recipe.favorite && (
                          <span
                            className={`rounded-[2px] border px-1 py-0 text-[10px] font-semibold ${toneBadgeClass("amber")}`}
                          >
                            ★ 固定
                          </span>
                        )}
                        <span className="truncate font-semibold text-[var(--text-primary)]">
                          {recipe.name}
                        </span>
                        {recipe.builtIn && (
                          <span
                            className={`rounded-[2px] border px-1 py-0 text-[10px] font-semibold ${toneBadgeClass("blue")}`}
                          >
                            既定
                          </span>
                        )}
                      </div>
                      {recipe.note && (
                        <div className="mt-0.5 truncate text-[var(--text-secondary)]">
                          {recipe.note}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="font-timecode text-[10px] text-[var(--text-secondary)]">
                    {formatTimingParamsSummary(recipe.params)}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center justify-end gap-1">
                    {!recipe.builtIn && (
                      <button
                        type="button"
                        data-testid="lipsync-recipe-fav-btn"
                        aria-label={`${recipe.name}のお気に入りを切替`}
                        onClick={() => handleToggleRecipeFavorite(recipe.name)}
                        className={`flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 font-medium ${
                          recipe.favorite
                            ? toneBadgeClass("amber")
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className="h-3 w-3" />
                        <span>{recipe.favorite ? "固定解除" : "お気に入り"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="lipsync-recipe-apply-btn"
                      onClick={() =>
                        handleApplyTimingParams(
                          recipe.params,
                          `レシピ「${recipe.name}」を適用しました`,
                        )
                      }
                      className="flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                    >
                      <Check className="h-3 w-3" />
                      <span>適用</span>
                    </button>
                    <button
                      type="button"
                      data-testid="lipsync-recipe-delete-btn"
                      disabled={recipe.builtIn}
                      title={
                        recipe.builtIn
                          ? "既定レシピは保護対象のため削除できません"
                          : "このレシピを削除"
                      }
                      onClick={() => handleDeleteRecipe(recipe.name)}
                      className="flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{recipe.builtIn ? "保護" : "削除"}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Share / Export / Safe JSON Import Drawer */}
      {shareOpen && (
        <div
          data-testid="lipsync-share-drawer"
          className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 text-[10px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[var(--text-primary)]">
                検品・セル露出表の共有（内部ID非露出）
              </span>
              <div
                role="tablist"
                aria-label="書き出し形式"
                className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
              >
                {(
                  [
                    { id: "markdown", label: "Markdown" },
                    { id: "csv", label: "CSV" },
                    { id: "json", label: "JSON" },
                  ] as const
                ).map((fmt) => (
                  <button
                    key={fmt.id}
                    type="button"
                    role="tab"
                    aria-selected={exportFormat === fmt.id}
                    data-testid={`lipsync-export-format-${fmt.id}`}
                    onClick={() => setExportFormat(fmt.id)}
                    className={`h-[18px] whitespace-nowrap rounded-[2px] px-2 font-semibold ${
                      exportFormat === fmt.id
                        ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {fmt.label}
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-1 text-[var(--text-secondary)]">
                <span>重複時の扱い</span>
                <select
                  data-testid="lipsync-import-policy-select"
                  value={importPolicy}
                  onChange={(e) => setImportPolicy(e.target.value as LipsyncDuplicatePolicy)}
                  className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)]"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名追加</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="lipsync-export-generate-btn"
                onClick={() => generateExportText(exportFormat)}
                className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3 w-3" />
                <span>書き出し</span>
              </button>
              <button
                type="button"
                data-testid="lipsync-export-copy-btn"
                onClick={() => void handleCopyShareText()}
                className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <ClipboardCopy className="h-3 w-3" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                data-testid="lipsync-import-json-btn"
                onClick={handleImportJson}
                className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 font-semibold text-[var(--tone-emerald-fg)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-3 w-3" />
                <span>JSON取り込み</span>
              </button>
            </div>
          </div>

          <textarea
            data-testid="lipsync-share-textarea"
            aria-label="検品・セル露出表の入出力内容"
            rows={5}
            value={shareText}
            onChange={(e) => setShareText(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposingKeyEvent(e) || e.repeat) return;
            }}
            placeholder="「書き出し」で選択形式の検品表を生成します。JSON 形式のパックを貼り付けて「JSON取り込み」を押すとレシピを安全に取り込めます。"
            className="mt-2 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />

          {shareFeedback && (
            <div
              data-testid="lipsync-share-feedback"
              role={shareFeedback.tone === "success" ? "status" : "alert"}
              aria-live={shareFeedback.tone === "success" ? "polite" : "assertive"}
              className={`mt-1.5 break-words rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
                shareFeedback.tone === "success"
                  ? toneBadgeClass("emerald")
                  : shareFeedback.tone === "warning"
                    ? toneBadgeClass("amber")
                    : toneBadgeClass("danger")
              }`}
            >
              {shareFeedback.message}
            </div>
          )}
        </div>
      )}

      {/* Main Content Area by Section Tab */}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-3">
        {store.activeSection === "preview_sheet" ? (
          <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-[310px_minmax(0,1fr)]">
            {/* Left Column: 24fps Monitor + Frame Controls + Manual Edit & Hold Lock */}
            <div className="flex min-w-0 flex-col gap-2.5">
              <CharacterFaceMonitor
                character={activeCharacter}
                viseme={currentMouth.viseme}
                blinkState={currentBlink.blinkState}
                isSilenceFalseOpen={currentMouth.isSilenceFalseOpen}
                isLockedHold={currentIsLocked}
                isManualEdited={currentIsManual}
                frameIndex={currentIdx}
                segmentLabelJa={currentAudio.segmentLabelJa}
              />

              {/* 24fps Playback Controls */}
              <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="lipsync-step-prev-btn"
                      onClick={() => lipsyncEvalActions.stepFrame(-1)}
                      aria-label="前のコマへ"
                      className="flex h-[26px] w-[26px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <SkipBack className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      data-testid="lipsync-play-toggle-btn"
                      onClick={() => lipsyncEvalActions.togglePlaying()}
                      className="flex h-[26px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[11px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                    >
                      {store.isPlaying ? (
                        <>
                          <Pause className="h-3.5 w-3.5" />
                          <span>停止</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" />
                          <span>24fps 確認再生</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid="lipsync-step-next-btn"
                      onClick={() => lipsyncEvalActions.stepFrame(1)}
                      aria-label="次のコマへ"
                      className="flex h-[26px] w-[26px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <SkipForward className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="lipsync-jump-error-btn"
                      disabled={metrics.candidateSilenceFalseOpenFrames.length === 0}
                      onClick={jumpToNextSilenceError}
                      className="h-[24px] rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                    >
                      誤開閉へ
                    </button>
                    <button
                      type="button"
                      data-testid="lipsync-jump-blink-btn"
                      onClick={jumpToNextBlink}
                      className="h-[24px] rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-purple-fg)]"
                    >
                      まばたきへ
                    </button>
                  </div>
                </div>

                <div className="mt-2 flex items-center gap-2">
                  <span className="font-timecode text-[10px] text-[var(--text-secondary)]">1F</span>
                  <input
                    type="range"
                    data-testid="lipsync-frame-scrubber"
                    aria-label="確認再生フレーム位置"
                    min={0}
                    max={effectiveDoc.sample.totalFrames - 1}
                    value={currentIdx}
                    onChange={(e) => {
                      const val = parseFiniteSliderValue(e.target.value);
                      if (val === null) return;
                      lipsyncEvalActions.setCurrentFrameIndex(val);
                    }}
                    className="st-range flex-1"
                  />
                  <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
                    120F
                  </span>
                </div>
              </div>

              {/* Current Frame Manual Override & Locked Hold Card */}
              <div
                data-testid="lipsync-frame-editor-card"
                className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                    {currentIdx + 1} コマ目の手直し・止め保護
                  </span>
                  <button
                    type="button"
                    data-testid="lipsync-toggle-lock-hold-btn"
                    onClick={() => handleToggleLockedHold(currentIdx)}
                    className={`flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-semibold ${
                      currentIsLocked
                        ? toneBadgeClass("amber")
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {currentIsLocked ? (
                      <>
                        <Lock className="h-3 w-3" />
                        <span>手決め止め解除</span>
                      </>
                    ) : (
                      <>
                        <Unlock className="h-3 w-3" />
                        <span>手で決めた止めに固定</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="mt-2">
                  <div className="mb-1 text-[10px] text-[var(--text-secondary)]">
                    口形を手動修正（許可口形のみ選択可・再提案で上書き保護）
                  </div>
                  <div className="grid grid-cols-6 gap-1">
                    {MOUTH_VISEME_ORDER.map((viseme) => {
                      const allowed = activeExpression.allowedMouthShapes.includes(viseme);
                      const selected = currentMouth.viseme === viseme;
                      return (
                        <button
                          key={viseme}
                          type="button"
                          data-testid={`lipsync-manual-mouth-${viseme}`}
                          disabled={!allowed}
                          onClick={() => handleManualEditMouth(currentIdx, viseme)}
                          className={`h-[26px] rounded-[2px] border text-[11px] font-semibold transition-colors ${
                            selected
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                              : allowed
                                ? "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                : "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)] line-through cursor-not-allowed"
                          }`}
                        >
                          {MOUTH_VISEME_META[viseme].shortLabelJa}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-2">
                  <div className="mb-1 text-[10px] text-[var(--text-secondary)]">
                    まばたきを手動修正（再提案で上書き保護）
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {BLINK_STATE_ORDER.map((blinkState) => {
                      const selected = currentBlink.blinkState === blinkState;
                      return (
                        <button
                          key={blinkState}
                          type="button"
                          data-testid={`lipsync-manual-blink-${blinkState}`}
                          onClick={() => handleManualEditBlink(currentIdx, blinkState)}
                          className={`h-[26px] rounded-[2px] border text-[10px] font-semibold transition-colors ${
                            selected
                              ? toneBadgeClass("purple")
                              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          {BLINK_STATE_META[blinkState].labelJa}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Right Column: Independent Proposal Controls + 120-Frame Strip + Cel Exposure Sheet */}
            <div className="flex min-w-0 flex-col gap-2.5">
              {/* Separated Mouth & Blink Channel Proposal + Independent Adoption Controls */}
              <div className="grid min-w-0 grid-cols-1 gap-2.5 xl:grid-cols-2">
                {/* Mouth Channel Card */}
                <div
                  data-testid="lipsync-mouth-channel-card"
                  className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <AudioLines className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                      <span className="min-w-0 break-words text-[11px] font-semibold text-[var(--text-primary)]">
                        口（リップシンク候補・振幅＆フォルマント）
                      </span>
                    </div>
                    <span
                      data-testid="lipsync-mouth-adoption-badge"
                      className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                        adoptionBadgeTone(effectiveDoc.mouthAdoption),
                      )}`}
                    >
                      {CHANNEL_ADOPTION_LABELS[effectiveDoc.mouthAdoption]}
                    </span>
                  </div>

                  <div className="mt-2 grid grid-cols-1 gap-2 text-[10px] sm:grid-cols-3">
                    <label className="flex flex-col gap-1">
                      <span className="text-[var(--text-secondary)]">
                        無音ゲート ({effectiveDoc.mouthParams.silenceGateThreshold.toFixed(2)})
                      </span>
                      <input
                        type="range"
                        data-testid="lipsync-silence-gate-slider"
                        min={0.02}
                        max={0.2}
                        step={0.01}
                        value={effectiveDoc.mouthParams.silenceGateThreshold}
                        onChange={(e) => {
                          const val = parseFiniteSliderValue(e.target.value);
                          if (val === null) return;
                          handleUpdateMouthParams({ silenceGateThreshold: val });
                        }}
                        className="st-range w-full"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[var(--text-secondary)]">
                        母音感度 ({effectiveDoc.mouthParams.vowelSensitivity.toFixed(1)})
                      </span>
                      <input
                        type="range"
                        data-testid="lipsync-vowel-sensitivity-slider"
                        min={0.5}
                        max={1.6}
                        step={0.1}
                        value={effectiveDoc.mouthParams.vowelSensitivity}
                        onChange={(e) => {
                          const val = parseFiniteSliderValue(e.target.value);
                          if (val === null) return;
                          handleUpdateMouthParams({ vowelSensitivity: val });
                        }}
                        className="st-range w-full"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[var(--text-secondary)]">
                        最小保持 ({effectiveDoc.mouthParams.minHoldFrames}コマ)
                      </span>
                      <input
                        type="range"
                        data-testid="lipsync-min-hold-slider"
                        min={1}
                        max={5}
                        step={1}
                        value={effectiveDoc.mouthParams.minHoldFrames}
                        onChange={(e) => {
                          const val = parseFiniteSliderValue(e.target.value);
                          if (val === null) return;
                          handleUpdateMouthParams({ minHoldFrames: val });
                        }}
                        className="st-range w-full"
                      />
                    </label>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                    <button
                      type="button"
                      data-testid="lipsync-repropose-mouth-btn"
                      onClick={() => handleUpdateMouthParams({})}
                      className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>口のみ再提案（手直し保護）</span>
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="lipsync-adopt-mouth-btn"
                        onClick={() => handleSetMouthAdoption("adopted")}
                        className={`flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-semibold ${
                          effectiveDoc.mouthAdoption === "adopted"
                            ? toneBadgeClass("emerald")
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <Check className="h-3 w-3" />
                        <span>口を採用</span>
                      </button>
                      <button
                        type="button"
                        data-testid="lipsync-reject-mouth-btn"
                        onClick={() => handleSetMouthAdoption("rejected")}
                        className={`flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-semibold ${
                          effectiveDoc.mouthAdoption === "rejected"
                            ? toneBadgeClass("danger")
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <X className="h-3 w-3" />
                        <span>口を却下</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Blink Channel Card */}
                <div
                  data-testid="lipsync-blink-channel-card"
                  className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--tone-purple-icon)]" />
                      <span className="min-w-0 break-words text-[11px] font-semibold text-[var(--text-primary)]">
                        目（まばたき候補・演技の無音＆間）
                      </span>
                    </div>
                    <span
                      data-testid="lipsync-blink-adoption-badge"
                      className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                        adoptionBadgeTone(effectiveDoc.blinkAdoption),
                      )}`}
                    >
                      {CHANNEL_ADOPTION_LABELS[effectiveDoc.blinkAdoption]}
                    </span>
                  </div>

                  <div className="mt-2 grid grid-cols-1 gap-2 text-[10px] sm:grid-cols-3">
                    <label className="flex flex-col gap-1">
                      <span className="text-[var(--text-secondary)]">
                        最小無音間 ({effectiveDoc.blinkParams.minPauseFrames}コマ)
                      </span>
                      <input
                        type="range"
                        data-testid="lipsync-blink-pause-slider"
                        min={4}
                        max={20}
                        step={1}
                        value={effectiveDoc.blinkParams.minPauseFrames}
                        onChange={(e) => {
                          const val = parseFiniteSliderValue(e.target.value);
                          if (val === null) return;
                          handleUpdateBlinkParams({ minPauseFrames: val });
                        }}
                        className="st-range w-full"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[var(--text-secondary)]">
                        間隔 ({effectiveDoc.blinkParams.blinkCadenceFrames}コマ)
                      </span>
                      <input
                        type="range"
                        data-testid="lipsync-blink-cadence-slider"
                        min={18}
                        max={72}
                        step={2}
                        value={effectiveDoc.blinkParams.blinkCadenceFrames}
                        onChange={(e) => {
                          const val = parseFiniteSliderValue(e.target.value);
                          if (val === null) return;
                          handleUpdateBlinkParams({ blinkCadenceFrames: val });
                        }}
                        className="st-range w-full"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[var(--text-secondary)]">
                        感度 ({effectiveDoc.blinkParams.blinkSensitivity.toFixed(1)})
                      </span>
                      <input
                        type="range"
                        data-testid="lipsync-blink-sensitivity-slider"
                        min={0.5}
                        max={1.5}
                        step={0.1}
                        value={effectiveDoc.blinkParams.blinkSensitivity}
                        onChange={(e) => {
                          const val = parseFiniteSliderValue(e.target.value);
                          if (val === null) return;
                          handleUpdateBlinkParams({ blinkSensitivity: val });
                        }}
                        className="st-range w-full"
                      />
                    </label>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                    <button
                      type="button"
                      data-testid="lipsync-repropose-blink-btn"
                      onClick={() => handleUpdateBlinkParams({})}
                      className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>目のみ再提案（手直し保護）</span>
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="lipsync-adopt-blink-btn"
                        onClick={() => handleSetBlinkAdoption("adopted")}
                        className={`flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-semibold ${
                          effectiveDoc.blinkAdoption === "adopted"
                            ? toneBadgeClass("emerald")
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <Check className="h-3 w-3" />
                        <span>目を採用</span>
                      </button>
                      <button
                        type="button"
                        data-testid="lipsync-reject-blink-btn"
                        onClick={() => handleSetBlinkAdoption("rejected")}
                        className={`flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-semibold ${
                          effectiveDoc.blinkAdoption === "rejected"
                            ? toneBadgeClass("danger")
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <X className="h-3 w-3" />
                        <span>目を却下</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* 120-Frame Synchronized Waveform + Mouth + Blink Interactive Strip */}
              <div
                data-testid="lipsync-waveform-strip"
                className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
              >
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                  <span className="font-semibold text-[var(--text-primary)]">
                    5秒・120コマ同期波形＆候補タイムシート（クリックでコマ選択）
                  </span>
                  <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2 w-2 rounded-[1px] bg-[var(--accent-focus)]" />
                      発話・口開
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2 w-2 rounded-[1px] bg-[var(--tone-purple-icon)]" />
                      まばたき
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2 w-2 rounded-[1px] bg-[var(--status-warn)]" />
                      手決め止め
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2 w-2 rounded-[1px] bg-[var(--status-danger)]" />
                      無音誤開閉
                    </span>
                  </div>
                </div>

                {/* Waveform Row */}
                <div className="relative flex h-[54px] w-full items-end gap-[1px] overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-1">
                  {/* Silence gate line */}
                  <div
                    className="pointer-events-none absolute right-0 left-0 border-t border-dashed border-[var(--status-warn)]"
                    style={{
                      bottom: `${Math.min(95, Math.max(4, effectiveDoc.mouthParams.silenceGateThreshold * 100))}%`,
                    }}
                  />
                  {effectiveDoc.sample.frames.map((audio, idx) => {
                    const mouth = effectiveDoc.mouthFrames[idx];
                    const isSelected = idx === currentIdx;
                    const heightPct = Math.max(6, Math.round(audio.rmsAmplitude * 100));
                    const barColor = mouth.isSilenceFalseOpen
                      ? "bg-[var(--status-danger)]"
                      : audio.isGroundTruthSpeech
                        ? "bg-[var(--accent-focus)]"
                        : "bg-[var(--border-default)]";
                    return (
                      <button
                        key={audio.frameIndex}
                        type="button"
                        aria-label={`${idx + 1}コマ目を選択`}
                        onClick={() => lipsyncEvalActions.setCurrentFrameIndex(idx)}
                        className={`relative flex h-full min-w-0 flex-1 items-end p-0 ${
                          isSelected ? "ring-1 ring-[var(--text-primary)]" : ""
                        }`}
                      >
                        <span
                          className={`block w-full rounded-t-[1px] ${barColor}`}
                          style={{ height: `${heightPct}%` }}
                        />
                      </button>
                    );
                  })}
                </div>

                {/* Mouth Strip */}
                <div className="mt-1.5 flex items-center gap-1.5">
                  <span className="w-[42px] shrink-0 text-[10px] font-semibold text-[var(--text-secondary)]">
                    口候補
                  </span>
                  <div className="flex h-[18px] min-w-0 flex-1 gap-[1px] overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-[1px]">
                    {effectiveDoc.mouthFrames.map((m) => {
                      const isSel = m.frameIndex === currentIdx;
                      const bg = m.isSilenceFalseOpen
                        ? "bg-[var(--status-danger)]"
                        : m.source === "locked_hold"
                          ? "bg-[var(--status-warn)]"
                          : m.source === "manual_edit"
                            ? "bg-[var(--status-ok)]"
                            : m.viseme === "closed"
                              ? "bg-[var(--bg-surface)]"
                              : "bg-[var(--accent-focus)]";
                      return (
                        <button
                          key={m.frameIndex}
                          type="button"
                          onClick={() => lipsyncEvalActions.setCurrentFrameIndex(m.frameIndex)}
                          title={`${m.frameIndex + 1}F: ${m.celLabelJa}`}
                          className={`h-full min-w-0 flex-1 ${bg} ${
                            isSel ? "ring-1 ring-[var(--text-primary)]" : ""
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* Blink Strip */}
                <div className="mt-1 flex items-center gap-1.5">
                  <span className="w-[42px] shrink-0 text-[10px] font-semibold text-[var(--text-secondary)]">
                    目候補
                  </span>
                  <div className="flex h-[14px] min-w-0 flex-1 gap-[1px] overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-[1px]">
                    {effectiveDoc.blinkFrames.map((b) => {
                      const isSel = b.frameIndex === currentIdx;
                      const bg =
                        b.source === "locked_hold"
                          ? "bg-[var(--status-warn)]"
                          : b.source === "manual_edit"
                            ? "bg-[var(--status-ok)]"
                            : b.blinkState === "closed"
                              ? "bg-[var(--tone-purple-icon)]"
                              : b.blinkState === "half"
                                ? "bg-[var(--tone-purple-border)]"
                                : "bg-[var(--bg-surface)]";
                      return (
                        <button
                          key={b.frameIndex}
                          type="button"
                          onClick={() => lipsyncEvalActions.setCurrentFrameIndex(b.frameIndex)}
                          title={`${b.frameIndex + 1}F: ${b.celLabelJa}`}
                          className={`h-full min-w-0 flex-1 ${bg} ${
                            isSel ? "ring-1 ring-[var(--text-primary)]" : ""
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Cel Exposure Conversion Table (only adopted channels converted) */}
              <div
                data-testid="lipsync-cel-exposure-sheet"
                className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
              >
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                  <span className="font-semibold text-[var(--text-primary)]">
                    セル露出指定変換プレビュー（採用チャネル＋手直し／手決め止めのみ変換）
                  </span>
                  <div className="flex flex-wrap items-center gap-2 font-timecode text-[var(--text-secondary)]">
                    <span data-testid="lipsync-applied-mouth-count">
                      口セル変換: {appliedMouthCelCount}/120
                    </span>
                    <span data-testid="lipsync-applied-eye-count">
                      目セル変換: {appliedEyeCelCount}/120
                    </span>
                  </div>
                </div>
                <div
                  data-testid="lipsync-cel-filter-bar"
                  className="mb-2 flex flex-wrap items-center justify-between gap-1.5 text-[10px]"
                >
                  <div className="flex flex-wrap items-center gap-1">
                    {LIPSYNC_CEL_FILTER_OPTIONS.map((opt) => {
                      const active = celFilter === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          data-testid={`lipsync-cel-filter-${opt.value}`}
                          aria-pressed={active}
                          onClick={() => setCelFilter(opt.value)}
                          className={`h-[22px] whitespace-nowrap rounded-[2px] border px-2 font-medium transition-colors ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--tone-blue-fg)]"
                              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.labelJa}
                        </button>
                      );
                    })}
                    {celFilter !== "all" && (
                      <button
                        type="button"
                        data-testid="lipsync-cel-filter-clear-btn"
                        onClick={() => setCelFilter("all")}
                        className="h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        解除
                      </button>
                    )}
                  </div>
                  <span
                    data-testid="lipsync-cel-filter-count"
                    className="font-timecode whitespace-nowrap text-[var(--text-secondary)]"
                  >
                    表示 {matchedSheetRows.length} / {celExposureRows.length} コマ
                    {celFilter === "all" ? "（カーソル付近10コマ）" : ""}
                  </span>
                </div>
                <div
                  className={`overflow-x-auto ${celFilter === "all" ? "" : "max-h-[260px] overflow-y-auto"}`}
                >
                  <table className="w-full border-collapse text-left text-[10px]">
                    <thead>
                      <tr className="border-b border-[var(--border-default)] text-[var(--text-secondary)]">
                        <th className="px-1.5 py-1 font-medium">コマ</th>
                        <th className="px-1.5 py-1 font-medium">タイムコード</th>
                        <th className="px-1.5 py-1 font-medium">口セル指定</th>
                        <th className="px-1.5 py-1 font-medium">目セル指定</th>
                        <th className="px-1.5 py-1 font-medium">保護・由来</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleSheetRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            data-testid="lipsync-cel-empty-state"
                            className="px-2 py-4 text-center text-[var(--text-secondary)]"
                          >
                            該当するコマはありません。「解除」で全コマ表示に戻れます。
                          </td>
                        </tr>
                      ) : (
                        visibleSheetRows.map((row) => (
                          <tr
                            key={row.frameIndex}
                            onClick={() => lipsyncEvalActions.setCurrentFrameIndex(row.frameIndex)}
                            className={`cursor-pointer border-b border-[var(--border-subtle)] ${
                              row.frameIndex === currentIdx
                                ? "bg-[var(--accent-tint)]"
                                : "hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            <td className="font-timecode px-1.5 py-1 font-semibold">
                              {row.frameNumber}F
                            </td>
                            <td className="font-timecode px-1.5 py-1 text-[var(--text-secondary)]">
                              {row.timecodeJa}
                            </td>
                            <td className="px-1.5 py-1 font-medium">
                              {row.mouthCelLabelJa ?? (
                                <span className="text-[var(--text-secondary)]">
                                  未適用（未採用）
                                </span>
                              )}
                            </td>
                            <td className="px-1.5 py-1 font-medium">
                              {row.eyeCelLabelJa ?? (
                                <span className="text-[var(--text-secondary)]">
                                  未適用（未採用）
                                </span>
                              )}
                            </td>
                            <td className="px-1.5 py-1 text-[var(--text-secondary)]">
                              {row.isLockedHold
                                ? "手決め止め保護"
                                : row.mouthSource === "manual_edit" ||
                                    row.eyeSource === "manual_edit"
                                  ? "手動修正保護"
                                  : row.mouthSource === "adopted_proposal" ||
                                      row.eyeSource === "adopted_proposal"
                                    ? "採用候補を変換"
                                    : "待機"}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        ) : store.activeSection === "character_isolation" ? (
          /* Section 2: Character Isolation & With/Without Settings Comparison (Close Condition 4) */
          <div className="flex min-w-0 flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {/* Active Character & Bible (#508 / #509) Isolation Audit */}
              <div
                data-testid="lipsync-isolation-audit-card"
                className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Users className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
                    <span className="min-w-0 break-words">
                      人物別口形隔離・表情制約の監査（同一5秒音声）
                    </span>
                  </div>
                  <span
                    data-testid="lipsync-isolation-verdict-badge"
                    className={`shrink-0 whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[10px] font-semibold ${
                      isolation.passed ? toneBadgeClass("emerald") : toneBadgeClass("danger")
                    }`}
                  >
                    {isolation.passed ? "隔離・保護 合格" : "違反検出"}
                  </span>
                </div>

                <div className="mt-2.5 grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
                  <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                    <div className="text-[10px] text-[var(--text-secondary)]">対象人物・採用版</div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {isolation.targetCharacterNameJa}（{isolation.adoptedVersionLabelJa}）
                    </div>
                    <div className="mt-0.5 text-[10px] text-[var(--text-secondary)]">
                      カット {isolation.cutCodeJa}：{isolation.cutExceptionSummaryJa}
                    </div>
                  </div>
                  <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                    <div className="text-[10px] text-[var(--text-secondary)]">
                      許可表情・口形セット
                    </div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {activeExpression.expressionNameJa}
                    </div>
                    <div className="mt-0.5 text-[10px] text-[var(--text-secondary)]">
                      許可口形:{" "}
                      {activeExpression.allowedMouthShapes
                        .map((v) => MOUTH_VISEME_META[v].shortLabelJa)
                        .join("・")}
                    </div>
                  </div>
                </div>

                <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                  <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <div className="text-[10px] text-[var(--text-secondary)]">別人物セル混入</div>
                    <div
                      data-testid="lipsync-foreign-mix-count"
                      className="font-timecode mt-0.5 text-[14px] font-bold text-[var(--status-ok)]"
                    >
                      {isolation.foreignCharacterMixCount} 件
                    </div>
                  </div>
                  <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <div className="text-[10px] text-[var(--text-secondary)]">許可外表情違反</div>
                    <div className="font-timecode mt-0.5 text-[14px] font-bold text-[var(--status-ok)]">
                      {isolation.disallowedExpressionViolationCount} 件
                    </div>
                  </div>
                  <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <div className="text-[10px] text-[var(--text-secondary)]">
                      許可口形へ自動抑制
                    </div>
                    <div className="font-timecode mt-0.5 text-[14px] font-bold text-[var(--text-primary)]">
                      {isolation.clampedByExpressionCount} コマ
                    </div>
                  </div>
                  <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                    <div className="text-[10px] text-[var(--text-secondary)]">手決め止め保護</div>
                    <div className="font-timecode mt-0.5 text-[14px] font-bold text-[var(--status-ok)]">
                      {isolation.lockedHoldPreservedCount}/{isolation.lockedHoldTotalCount}
                    </div>
                  </div>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-[var(--text-secondary)]">
                    同一音声での人物・表情切替テスト:
                  </span>
                  {effectiveDoc.characters.map((ch) =>
                    ch.expressions.map((exp) => (
                      <button
                        key={`${ch.characterId}_${exp.expressionId}`}
                        type="button"
                        onClick={() =>
                          lipsyncEvalActions.selectCharacter(ch.characterId, exp.expressionId)
                        }
                        className={`h-[24px] rounded-[2px] border px-2 text-[10px] font-medium ${
                          activeCharacter.characterId === ch.characterId &&
                          activeExpression.expressionId === exp.expressionId
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {ch.characterNameJa}・{exp.expressionNameJa}
                      </button>
                    )),
                  )}
                </div>
              </div>

              {/* With-Settings vs Without-Settings Workload Comparison */}
              <div
                data-testid="lipsync-settings-comparison-card"
                className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <BarChart3 className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
                    <span className="min-w-0 break-words">
                      設定連携あり vs 設定連携なし 作業量比較
                    </span>
                  </div>
                  <span
                    className={`shrink-0 whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[10px] font-semibold ${toneBadgeClass("emerald")}`}
                  >
                    {settingsComp.savedFixFramesBySettings} コマ /{" "}
                    {settingsComp.savedSecondsBySettings} 秒削減
                  </span>
                </div>

                <div className="mt-2.5 overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-[var(--border-default)] text-[var(--text-secondary)]">
                        <th className="px-2 py-1.5 font-medium">比較項目</th>
                        <th className="px-2 py-1.5 text-right font-medium">設定連携あり</th>
                        <th className="px-2 py-1.5 text-right font-medium">設定連携なし</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b border-[var(--border-subtle)]">
                        <td className="px-2 py-1.5">別人物の口絵混入</td>
                        <td className="font-timecode px-2 py-1.5 text-right font-semibold text-[var(--status-ok)]">
                          {settingsComp.withSettings.foreignCharacterMixCount} コマ
                        </td>
                        <td className="font-timecode px-2 py-1.5 text-right font-semibold text-[var(--btn-danger-fg)]">
                          {settingsComp.withoutSettings.foreignCharacterMixCount} コマ
                        </td>
                      </tr>
                      <tr className="border-b border-[var(--border-subtle)]">
                        <td className="px-2 py-1.5">許可外表情の手直し</td>
                        <td className="font-timecode px-2 py-1.5 text-right font-semibold text-[var(--status-ok)]">
                          {settingsComp.withSettings.disallowedExpressionFixFrames} コマ
                        </td>
                        <td className="font-timecode px-2 py-1.5 text-right font-semibold text-[var(--status-warn)]">
                          {settingsComp.withoutSettings.disallowedExpressionFixFrames} コマ
                        </td>
                      </tr>
                      <tr className="border-b border-[var(--border-subtle)]">
                        <td className="px-2 py-1.5">手決め止めの上書き復旧</td>
                        <td className="font-timecode px-2 py-1.5 text-right font-semibold text-[var(--status-ok)]">
                          {settingsComp.withSettings.unguardedHoldFixFrames} コマ
                        </td>
                        <td className="font-timecode px-2 py-1.5 text-right font-semibold text-[var(--status-warn)]">
                          {settingsComp.withoutSettings.unguardedHoldFixFrames} コマ
                        </td>
                      </tr>
                      <tr className="border-b border-[var(--border-subtle)] font-semibold">
                        <td className="px-2 py-1.5">合計修正コマ数</td>
                        <td className="font-timecode px-2 py-1.5 text-right text-[var(--text-primary)]">
                          {settingsComp.withSettings.totalFixFrames} コマ
                        </td>
                        <td className="font-timecode px-2 py-1.5 text-right text-[var(--text-secondary)]">
                          {settingsComp.withoutSettings.totalFixFrames} コマ
                        </td>
                      </tr>
                      <tr className="font-semibold">
                        <td className="px-2 py-1.5">修正込み合計作業時間</td>
                        <td className="font-timecode px-2 py-1.5 text-right text-[var(--status-ok)]">
                          {settingsComp.withSettings.totalWorkSeconds} 秒
                        </td>
                        <td className="font-timecode px-2 py-1.5 text-right text-[var(--text-secondary)]">
                          {settingsComp.withoutSettings.totalWorkSeconds} 秒
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <p className="mt-2.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[11px] text-[var(--text-primary)]">
                  {settingsComp.summaryJa}
                </p>
              </div>
            </div>
          </div>
        ) : (
          /* Section 3: Comparison Metrics & Adoption/Deferral Decision Report (Close Conditions 1 & 3) */
          <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
            {/* Left: Comparison Metrics + Decision Form */}
            <div className="flex min-w-0 flex-col gap-3">
              <div
                data-testid="lipsync-benchmark-table-card"
                className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words text-[12px] font-semibold text-[var(--text-primary)]">
                    手作業 vs 候補使用（修正込み）計測比較
                  </span>
                  <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                    許諾済み 5秒・120コマ・ローカル完結
                  </span>
                </div>

                <div className="mt-2 overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-[var(--border-default)] text-[var(--text-secondary)]">
                        <th className="px-2 py-1.5 font-medium">評価指標</th>
                        <th className="px-2 py-1.5 text-right font-medium">手作業基準</th>
                        <th className="px-2 py-1.5 text-right font-medium">候補使用（修正込み）</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b border-[var(--border-subtle)]">
                        <td className="px-2 py-1.5">合計作業時間</td>
                        <td className="font-timecode px-2 py-1.5 text-right">
                          {metrics.manualWorkSeconds} 秒
                        </td>
                        <td className="font-timecode px-2 py-1.5 text-right font-semibold text-[var(--status-ok)]">
                          {metrics.candidateTotalWorkSeconds} 秒（-{metrics.timeReductionPercent}%）
                        </td>
                      </tr>
                      <tr className="border-b border-[var(--border-subtle)]">
                        <td className="px-2 py-1.5">直したコマ数</td>
                        <td className="font-timecode px-2 py-1.5 text-right">
                          {metrics.manualEditedFrames} コマ
                        </td>
                        <td className="font-timecode px-2 py-1.5 text-right font-semibold">
                          {metrics.candidateCorrectedFrames} コマ（-
                          {metrics.frameEditReductionPercent}%）
                        </td>
                      </tr>
                      <tr className="border-b border-[var(--border-subtle)]">
                        <td className="px-2 py-1.5">無音時の誤った口開閉</td>
                        <td className="font-timecode px-2 py-1.5 text-right">
                          {metrics.manualSilenceFalseOpenCount} コマ
                        </td>
                        <td
                          className={`font-timecode px-2 py-1.5 text-right font-semibold ${
                            metrics.candidateSilenceFalseOpenCount === 0
                              ? "text-[var(--status-ok)]"
                              : "text-[var(--btn-danger-fg)]"
                          }`}
                        >
                          {metrics.candidateSilenceFalseOpenCount} コマ
                        </td>
                      </tr>
                      <tr>
                        <td className="px-2 py-1.5">自動外部送信回数</td>
                        <td className="font-timecode px-2 py-1.5 text-right">0 件</td>
                        <td className="font-timecode px-2 py-1.5 text-right font-semibold text-[var(--status-ok)]">
                          {metrics.externalTransmissionCount} 件（ローカル完結）
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Recommendation & Producer Decision Record */}
              <div
                data-testid="lipsync-decision-card"
                className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                    採否判定・根拠記録
                  </span>
                  <span
                    data-testid="lipsync-recommendation-badge"
                    className={`rounded-[2px] border px-2 py-0.5 text-[10px] font-semibold ${
                      recommendation.code === "defer"
                        ? toneBadgeClass("amber")
                        : toneBadgeClass("emerald")
                    }`}
                  >
                    {recommendation.labelJa}
                  </span>
                </div>

                <ul className="mt-2 space-y-1 text-[11px] text-[var(--text-secondary)]">
                  {(() => {
                    const seen = new Map<string, number>();
                    return recommendation.reasonsJa.map((reason) => {
                      const count = (seen.get(reason) ?? 0) + 1;
                      seen.set(reason, count);
                      return (
                        <li
                          key={count === 1 ? reason : `${reason}#${count}`}
                          className="flex items-start gap-1.5"
                        >
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                          <span>{reason}</span>
                        </li>
                      );
                    });
                  })()}
                </ul>

                <label className="mt-2.5 block text-[10px] text-[var(--text-secondary)]">
                  <span>採用または見送りの判断理由メモ</span>
                  <textarea
                    data-testid="lipsync-rationale-input"
                    rows={3}
                    value={store.rationaleDraftJa}
                    onChange={(e) => lipsyncEvalActions.setRationaleDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e) || e.repeat) return;
                    }}
                    placeholder="例: 修正込みで作業時間を大幅に短縮しつつ、無音誤開閉 0 コマと手決めの止めを維持できたため採用。"
                    className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </label>

                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="lipsync-record-adopt-btn"
                    onClick={() => lipsyncEvalActions.recordDecision("adopt")}
                    className={`flex h-[28px] items-center gap-1 rounded-[2px] border px-3 text-[11px] font-semibold ${toneBadgeClass("emerald")}`}
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>採用として記録</span>
                  </button>
                  <button
                    type="button"
                    data-testid="lipsync-record-defer-btn"
                    onClick={() => lipsyncEvalActions.recordDecision("defer")}
                    className={`flex h-[28px] items-center gap-1 rounded-[2px] border px-3 text-[11px] font-semibold ${toneBadgeClass("amber")}`}
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>見送りとして記録</span>
                  </button>
                </div>

                {effectiveDoc.decisionRecord && (
                  <div
                    data-testid="lipsync-recorded-decision-summary"
                    className="mt-2.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[11px]"
                  >
                    <div className="font-semibold text-[var(--text-primary)]">
                      記録済み判断:{" "}
                      {effectiveDoc.decisionRecord.verdict === "adopt" ? "採用" : "見送り"}
                    </div>
                    <div className="mt-0.5 text-[var(--text-secondary)]">
                      {effectiveDoc.decisionRecord.rationaleJa}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Right: Exportable Evaluation Report Preview */}
            <div
              data-testid="lipsync-report-preview-card"
              className="flex min-w-0 flex-col rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                  <FileText className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
                  <span className="min-w-0 break-words">根拠付き評価レポート出力（Markdown）</span>
                </div>
                <button
                  type="button"
                  data-testid="lipsync-copy-report-btn"
                  onClick={() => void handleCopyReport()}
                  className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <ClipboardCopy className="h-3 w-3" />
                  <span>{copiedNotice ? "コピーしました" : "レポートをコピー"}</span>
                </button>
              </div>

              {copiedNotice && (
                <div
                  role="status"
                  aria-live="polite"
                  data-testid="lipsync-copy-report-status"
                  className={`mt-2 rounded-[2px] border px-2 py-1 text-[10px] font-medium ${toneBadgeClass("emerald")}`}
                >
                  評価レポートをクリップボードへコピーしました。
                </div>
              )}
              {copyReportError && (
                <div
                  role="alert"
                  aria-live="assertive"
                  data-testid="lipsync-copy-report-error"
                  className={`mt-2 break-words rounded-[2px] border px-2 py-1 text-[10px] font-medium ${toneBadgeClass("danger")}`}
                >
                  {copyReportError}
                </div>
              )}

              <pre
                data-testid="lipsync-report-markdown"
                className="mt-2 min-h-[300px] flex-1 overflow-auto whitespace-pre-wrap break-words rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]"
              >
                {reportMarkdown}
              </pre>
            </div>
          </div>
        )}

        <AutoExpressionLipsyncStudioPanel projectId={projectId ?? null} />
      </div>
    </div>
  );
}
