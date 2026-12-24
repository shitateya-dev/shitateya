import {
  Activity,
  ArrowLeftRight,
  Bookmark,
  CheckCircle2,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Crop,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  Grid3x3,
  Image,
  KeyRound,
  Lock,
  Plus,
  Power,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Share2,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Star,
  Trash2,
  Type,
  Undo2,
  Upload,
  X,
  ZoomIn,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import {
  type BakedTrackingKeyframes,
  buildSampleCameraShakePath,
  buildSampleTrackingSequence,
  type CameraMotionSample,
  computeStabilizationPath,
  createDefaultFollowAttachment,
  createDefaultStabilizationConfig,
  createStabilizationCommitTracker,
  FOLLOW_TARGET_DEFAULTS,
  isSameFollowAttachment,
  isSameManualOverrideList,
  isSameStabilizationConfig,
  isSameTrackingRegion,
  type MotionTrackManualOverride,
  type MotionTrackOverrideMode,
  normalizeFollowAttachment,
  normalizeManualOverride,
  normalizeStabilizationConfig,
  type RgbaFrame,
  type StabilizationCommitTracker,
  type StabilizationConfig,
  type StabilizationMode,
  type StabilizationResult,
  type StabilizationSmoothingKernel,
  type TrackingDirection,
  type TrackingFollowAttachment,
  type TrackingFollowTargetKind,
  type TrackingMatchMetric,
  type TrackingRegion,
  type TrackRegionResult,
  trackPathToKeyframes,
  trackRegionAcrossFrames,
} from "./motionTrackingMath";
import {
  applySettingsToAttachment,
  applySettingsToStabilization,
  cloneMotionTrackingSettings,
  copyMotionTrackingSettings,
  countMotionTrackingDiffs,
  deleteCustomMotionTrackingRecipe,
  detectActiveMotionTrackingRecipeName,
  exportMotionTrackingPresetPack,
  extractMotionTrackingSettings,
  filterMotionTrackingRecipes,
  getAllMotionTrackingRecipes,
  importMotionTrackingPresetPack,
  isSameMotionTrackingSettings,
  loadCustomMotionTrackingRecipes,
  MOTION_TRACKING_HISTORY_LIMIT,
  type MotionTrackingImportPolicy,
  type MotionTrackingRecipe,
  type MotionTrackingRecipeSettings,
  readMotionTrackingClipboard,
  saveCustomMotionTrackingRecipes,
  toggleFavoriteMotionTrackingRecipe,
  upsertCustomMotionTrackingRecipe,
} from "./motionTrackingPresetStore";
import { PlanarCornerPinDisclosure } from "./PlanarCornerPinPanel";

export type MotionTrackingPanelTab = "tracking" | "stabilization";

export interface MotionTrackingPanelProps {
  /** Controlled active tab */
  tab?: MotionTrackingPanelTab;
  /** Initial active tab for uncontrolled usage */
  defaultTab?: MotionTrackingPanelTab;
  onTabChange?: (tab: MotionTrackingPanelTab) => void;
  /** Optional live frame sequence for interactive 2D region tracking */
  frames?: readonly RgbaFrame[];
  /** Controlled tracking region */
  region?: TrackingRegion;
  defaultRegion?: TrackingRegion;
  onRegionChange?: (region: TrackingRegion) => void;
  /** Controlled follow-target attachment settings */
  attachment?: TrackingFollowAttachment;
  defaultAttachment?: Partial<TrackingFollowAttachment>;
  onAttachmentChange?: (attachment: TrackingFollowAttachment) => void;
  /** Controlled non-destructive partial-interval manual overrides layered over auto-track points */
  manualOverrides?: readonly MotionTrackManualOverride[];
  defaultManualOverrides?: readonly MotionTrackManualOverride[];
  onManualOverridesChange?: (overrides: readonly MotionTrackManualOverride[]) => void;
  /** Optional clip duration (ms) used to bound manual override interval inputs */
  clipDurationMs?: number;
  /** Optional current clip-local playhead time (ms) used to seed new override ranges */
  currentLocalTimeMs?: number;
  /** Fires after a forward / backward / bidirectional tracking run completes */
  onTrackingComplete?: (result: TrackRegionResult) => void;
  /** Fires when user bakes the tracked path into timeline keyframes */
  onBakeKeyframes?: (baked: BakedTrackingKeyframes) => void;
  /** Optional camera motion samples for stabilization preview */
  cameraSamples?: readonly CameraMotionSample[];
  /** Controlled stabilization configuration */
  stabilization?: StabilizationConfig;
  defaultStabilization?: Partial<StabilizationConfig>;
  onStabilizationChange?: (config: StabilizationConfig, result: StabilizationResult) => void;
  onStabilizationCommit?: (config: StabilizationConfig, result: StabilizationResult) => void;
  /** Optional external track result (e.g. from Rust real-video analysis or hydrated `.sht`) */
  externalTrackResult?: TrackRegionResult | null;
  /** Optional external stabilization result (e.g. from Rust real-video analysis or hydrated `.sht`) */
  externalStabilizationResult?: StabilizationResult | null;
  /** Optional list of other video clips eligible as pinned overlay targets */
  availableTargetClips?: readonly {
    readonly id: string;
    readonly name: string;
    readonly trackId: string;
  }[];
  /** Analyze real decoded video frames for 2D subject tracking via backend IPC */
  onAnalyzeRealMotionTrack?: (options: {
    readonly region: TrackingRegion;
    readonly searchRadius: number;
    readonly attachment: TrackingFollowAttachment;
  }) => Promise<void> | void;
  /** Analyze real decoded video frames for handheld camera stabilization via backend IPC */
  onAnalyzeRealStabilization?: (config: StabilizationConfig) => Promise<void> | void;
  /** True while backend real-video analysis is running */
  analyzing?: boolean;
  /** Optional clip/scope key used to isolate Undo/Redo and A/B slots on clip switch */
  scopeKey?: string;
  /** Optional explicit project identifier used for planar corner pin namespace isolation */
  projectId?: string | null;
  /** Optional explicit clip identifier used for planar corner pin namespace isolation */
  clipId?: string | null;
  disabled?: boolean;
  className?: string;
}

const MAX_TRACKING_JSON_BYTES = 1_048_576;
const MAX_TRACKING_JSON_NODES = 10_000;
const MAX_TRACKING_JSON_DEPTH = 24;
const MAX_RECIPE_NAME_LEN = 60;
const MAX_RECIPE_NOTE_LEN = 200;
const MAX_RECIPE_SEARCH_LEN = 120;
const STRICT_NON_NEGATIVE_INT_RE = /^\d+$/;
const DANGEROUS_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasControlCharsLocal(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function getUtf8ByteLength(raw: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(raw).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type TrackingJsonGateResult =
  | { readonly ok: true; readonly duplicateNames: readonly string[] }
  | { readonly ok: false; readonly message: string };

function validateTrackingJsonPack(rawJson: string): TrackingJsonGateResult {
  if (rawJson.trim().length === 0) {
    return { ok: false, message: "取り込む JSON テキストが空です。" };
  }
  if (getUtf8ByteLength(rawJson) > MAX_TRACKING_JSON_BYTES) {
    return {
      ok: false,
      message: "取り込む JSON がサイズ上限（1 MiB）を超えています。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, message: "JSON の形式が壊れています。内容を確認してください。" };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, message: "設定パックの形式が不正です（オブジェクトを指定してください）。" };
  }

  const stack: Array<{ readonly value: unknown; readonly depth: number }> = [
    { value: parsed, depth: 0 },
  ];
  let nodeCount = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodeCount += 1;
    if (nodeCount > MAX_TRACKING_JSON_NODES) {
      return {
        ok: false,
        message: "取り込む JSON の要素数が上限（10,000 件）を超えています。",
      };
    }
    if (current.depth > MAX_TRACKING_JSON_DEPTH) {
      return {
        ok: false,
        message: "取り込む JSON の入れ子が深すぎます（上限 24 階層）。",
      };
    }
    const val = current.value;
    if (Array.isArray(val)) {
      for (let i = val.length - 1; i >= 0; i -= 1) {
        stack.push({ value: val[i], depth: current.depth + 1 });
      }
    } else if (typeof val === "object" && val !== null) {
      const keys = Object.keys(val);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        if (DANGEROUS_OBJECT_KEYS.has(key) && Object.hasOwn(val, key)) {
          return {
            ok: false,
            message: "安全性に問題のあるキーが含まれているため取り込めませんでした。",
          };
        }
        if (hasControlCharsLocal(key)) {
          return {
            ok: false,
            message: "キー名に制御文字が含まれているため取り込めませんでした。",
          };
        }
        stack.push({
          value: (val as Record<string, unknown>)[key],
          depth: current.depth + 1,
        });
      }
    }
  }

  if (parsed.schema !== "shitateya.motion-tracking-preset-pack" || parsed.version !== 1) {
    return {
      ok: false,
      message:
        "対応していない設定パック形式です（被写体追従・手ブレ補正パック v1 を指定してください）。",
    };
  }
  if (!Array.isArray(parsed.presets)) {
    return { ok: false, message: "設定パック内の presets 配列が見つかりません。" };
  }

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const duplicateNames = new Set<string>();
  for (const item of parsed.presets) {
    if (!isPlainObject(item)) continue;
    if (typeof item.id === "string") {
      const normalizedId = item.id.trim().toLowerCase();
      if (normalizedId.length > 0) {
        if (seenIds.has(normalizedId)) {
          return {
            ok: false,
            message: "同じパック内に重複する識別子（id）があるため取り込みを中止しました。",
          };
        }
        seenIds.add(normalizedId);
      }
    }
    if (typeof item.name === "string") {
      let stripped = "";
      for (let i = 0; i < item.name.length; i += 1) {
        const code = item.name.charCodeAt(i);
        if (code >= 32 && code !== 127) stripped += item.name[i];
      }
      const normName = stripped.trim().slice(0, MAX_RECIPE_NAME_LEN).toLowerCase();
      if (normName.length > 0) {
        if (seenNames.has(normName)) {
          duplicateNames.add(stripped.trim().slice(0, MAX_RECIPE_NAME_LEN));
        } else {
          seenNames.add(normName);
        }
      }
    }
  }
  return { ok: true, duplicateNames: [...duplicateNames] };
}

function parseStrictOverrideTimeMs(
  raw: string,
  maxDurationMs: number,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  if (hasControlCharsLocal(raw)) {
    return { ok: false, message: "時刻に制御文字は使用できません。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "時刻（ms）を入力してください。" };
  }
  if (!STRICT_NON_NEGATIVE_INT_RE.test(trimmed)) {
    return { ok: false, message: "0 以上の整数（ms）で入力してください。" };
  }
  const num = Number(trimmed);
  const safeMax = Math.max(0, Math.round(maxDurationMs));
  if (!Number.isSafeInteger(num) || num > safeMax) {
    return { ok: false, message: `0〜${safeMax} ms の範囲で入力してください。` };
  }
  return { ok: true, value: num };
}

function computeSeedOverrideTimes(
  currentLocalTimeMs: number | undefined,
  clipDurationMs: number | undefined,
  fallbackDurationMs = 100,
): { readonly startMs: number; readonly endMs: number } {
  const hasExplicitClipDur = typeof clipDurationMs === "number" && Number.isFinite(clipDurationMs);
  if (hasExplicitClipDur && clipDurationMs <= 0) {
    return { startMs: 0, endMs: 0 };
  }
  const maxDur = hasExplicitClipDur
    ? Math.max(0, Math.round(clipDurationMs))
    : Math.max(100, Math.round(fallbackDurationMs));
  const seed =
    typeof currentLocalTimeMs === "number" && Number.isFinite(currentLocalTimeMs)
      ? Math.round(currentLocalTimeMs)
      : 0;
  const startMs = Math.max(0, Math.min(maxDur, seed));
  const endMs = Math.max(startMs, Math.min(maxDur, startMs + 1000));
  return { startMs, endMs };
}

function isSameStoredRecipeSettings(raw: unknown, exp: MotionTrackingRecipeSettings): boolean {
  if (!isPlainObject(raw)) return false;
  if (!isPlainObject(raw.tracking) || !isPlainObject(raw.stabilization)) return false;
  if (!isPlainObject(raw.tracking.region)) return false;
  const t = raw.tracking;
  const r = raw.tracking.region;
  const s = raw.stabilization;
  return (
    r.x === exp.tracking.region.x &&
    r.y === exp.tracking.region.y &&
    r.width === exp.tracking.region.width &&
    r.height === exp.tracking.region.height &&
    t.searchRadius === exp.tracking.searchRadius &&
    t.matchMetric === exp.tracking.matchMetric &&
    t.subpixelRefinement === exp.tracking.subpixelRefinement &&
    t.targetKind === exp.tracking.targetKind &&
    t.offsetX === exp.tracking.offsetX &&
    t.offsetY === exp.tracking.offsetY &&
    t.mosaicBlockPx === exp.tracking.mosaicBlockPx &&
    t.scaleMultiplier === exp.tracking.scaleMultiplier &&
    s.mode === exp.stabilization.mode &&
    s.strength === exp.stabilization.strength &&
    s.maxZoom === exp.stabilization.maxZoom &&
    s.autoCrop === exp.stabilization.autoCrop &&
    s.cameraLock === exp.stabilization.cameraLock &&
    s.smoothingKernel === exp.stabilization.smoothingKernel
  );
}

function verifyPersistedRecipes(expected: readonly MotionTrackingRecipe[]): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem("shitateya.motion-tracking-recipes.v1");
    if (raw === null) return false;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return false;
    const expectedCustom = expected.filter((r) => !r.builtIn);
    if (parsed.length !== expectedCustom.length) return false;
    for (let i = 0; i < expectedCustom.length; i += 1) {
      const got = parsed[i];
      const exp = expectedCustom[i];
      if (!isPlainObject(got)) return false;
      if (got.favorite !== Boolean(exp.favorite)) return false;
      if (
        typeof got.name !== "string" ||
        got.name !== exp.name.trim().slice(0, MAX_RECIPE_NAME_LEN)
      ) {
        return false;
      }
      if (
        typeof got.note !== "string" ||
        got.note !== exp.note.trim().slice(0, MAX_RECIPE_NOTE_LEN)
      ) {
        return false;
      }
      if (!isSameStoredRecipeSettings(got.settings, exp.settings)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function preventRepeatTrackingButtonKey(e: ReactKeyboardEvent<HTMLButtonElement>): void {
  if (isImeComposingStudioKey(e)) {
    e.preventDefault();
    return;
  }
  if (e.repeat && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    e.stopPropagation();
  }
}

function isEditableTrackingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
}

const STABILIZATION_MODE_OPTIONS: readonly {
  readonly id: StabilizationMode;
  readonly label: string;
  readonly description: string;
}[] = [
  { id: "perspective", label: "パース", description: "平行移動・回転・遠近の揺れを総合補正" },
  { id: "translation", label: "平行移動", description: "X/Y の上下左右ブレのみ補正（回転維持）" },
  {
    id: "camera_lock",
    label: "カメラロック",
    description: "三脚固定のように画面位置を基準点へロック",
  },
];

const KERNEL_OPTIONS: readonly {
  readonly id: StabilizationSmoothingKernel;
  readonly label: string;
}[] = [
  { id: "gaussian", label: "ガウス平滑化" },
  { id: "moving_average", label: "移動平均" },
];

const MATCH_METRIC_OPTIONS: readonly {
  readonly id: TrackingMatchMetric;
  readonly label: string;
  readonly description: string;
}[] = [
  { id: "hybrid", label: "ハイブリッド", description: "NCC+SAD: 精度と明暗耐性のバランス" },
  { id: "ncc", label: "明暗耐性", description: "NCC: 明るさ変化に強い追跡" },
  { id: "sad", label: "高速", description: "SAD: 高速なテンプレート照合" },
];

const FOLLOW_TARGET_OPTIONS: readonly {
  readonly id: TrackingFollowTargetKind;
  readonly label: string;
  readonly shortLabel: string;
}[] = [
  { id: "caption", label: "テロップ", shortLabel: "テロップ" },
  { id: "mosaic_blur", label: "モザイク・ぼかし", shortLabel: "モザイク" },
  { id: "sticker_image", label: "画像・スタンプ", shortLabel: "スタンプ" },
];

function buildConfidenceGraphPaths(
  result: TrackRegionResult,
  width: number,
  height: number,
  padX: number,
  padY: number,
): {
  readonly linePath: string;
  readonly areaPath: string;
  readonly points: readonly {
    readonly x: number;
    readonly y: number;
    readonly frameIndex: number;
    readonly confidence: number;
    readonly lost: boolean;
  }[];
} {
  const pts = result.points;
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);

  if (pts.length === 0) {
    return { linePath: "", areaPath: "", points: [] };
  }

  const mapped = pts.map((pt, idx) => {
    const ratioX = pts.length > 1 ? idx / (pts.length - 1) : 0.5;
    const x = Number((padX + ratioX * innerW).toFixed(2));
    const y = Number((padY + (1 - Math.max(0, Math.min(1, pt.confidence))) * innerH).toFixed(2));
    return {
      x,
      y,
      frameIndex: pt.frameIndex,
      confidence: pt.confidence,
      lost: pt.lost,
    };
  });

  const linePath = mapped.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x},${pt.y}`).join(" ");
  const baselineY = Number((padY + innerH).toFixed(2));
  const areaPath = `${linePath} L${mapped[mapped.length - 1].x},${baselineY} L${mapped[0].x},${baselineY} Z`;

  return { linePath, areaPath, points: mapped };
}

function buildStabilizationGraphPaths(
  result: StabilizationResult,
  width: number,
  height: number,
  padX: number,
  padY: number,
): {
  readonly rawPath: string;
  readonly smoothPath: string;
  readonly zeroY: number;
} {
  const offsets = result.offsets;
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);

  if (offsets.length === 0) {
    return { rawPath: "", smoothPath: "", zeroY: padY + innerH * 0.5 };
  }

  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const item of offsets) {
    if (item.rawX < minVal) minVal = item.rawX;
    if (item.rawX > maxVal) maxVal = item.rawX;
    if (item.smoothX < minVal) minVal = item.smoothX;
    if (item.smoothX > maxVal) maxVal = item.smoothX;
  }
  const span = Math.max(8, maxVal - minVal);
  const padSpan = span * 0.12;
  const lo = minVal - padSpan;
  const hi = maxVal + padSpan;
  const totalSpan = Math.max(1, hi - lo);

  const toY = (val: number) => Number((padY + (1 - (val - lo) / totalSpan) * innerH).toFixed(2));

  const rawPath = offsets
    .map((item, idx) => {
      const rx = offsets.length > 1 ? idx / (offsets.length - 1) : 0.5;
      const x = Number((padX + rx * innerW).toFixed(2));
      return `${idx === 0 ? "M" : "L"}${x},${toY(item.rawX)}`;
    })
    .join(" ");

  const smoothPath = offsets
    .map((item, idx) => {
      const rx = offsets.length > 1 ? idx / (offsets.length - 1) : 0.5;
      const x = Number((padX + rx * innerW).toFixed(2));
      return `${idx === 0 ? "M" : "L"}${x},${toY(item.smoothX)}`;
    })
    .join(" ");

  const zeroY = toY((lo + hi) * 0.5);
  return { rawPath, smoothPath, zeroY };
}

function renderFollowTargetIcon(kind: TrackingFollowTargetKind) {
  switch (kind) {
    case "caption":
      return <Type className="h-3 w-3" strokeWidth={1.75} />;
    case "mosaic_blur":
      return <Grid3x3 className="h-3 w-3" strokeWidth={1.75} />;
    case "sticker_image":
      return <Image className="h-3 w-3" strokeWidth={1.75} />;
  }
}

export function MotionTrackingPanel({
  tab,
  defaultTab = "tracking",
  onTabChange,
  frames,
  region,
  defaultRegion,
  onRegionChange,
  attachment,
  defaultAttachment,
  onAttachmentChange,
  manualOverrides,
  defaultManualOverrides,
  onManualOverridesChange,
  clipDurationMs,
  currentLocalTimeMs,
  onTrackingComplete,
  onBakeKeyframes,
  cameraSamples,
  stabilization,
  defaultStabilization,
  onStabilizationChange,
  onStabilizationCommit,
  externalTrackResult,
  externalStabilizationResult,
  availableTargetClips,
  onAnalyzeRealMotionTrack,
  onAnalyzeRealStabilization,
  analyzing = false,
  scopeKey,
  projectId,
  clipId,
  disabled = false,
  className = "",
}: MotionTrackingPanelProps) {
  const sampleSequence = useMemo(() => buildSampleTrackingSequence(), []);
  const sampleShakePath = useMemo(() => buildSampleCameraShakePath(), []);

  const activeFrames = frames && frames.length > 0 ? frames : sampleSequence.frames;
  const activeCameraSamples =
    cameraSamples && cameraSamples.length > 0 ? cameraSamples : sampleShakePath;

  const [internalTab, setInternalTab] = useState<MotionTrackingPanelTab>(defaultTab);
  const [internalRegion, setInternalRegion] = useState<TrackingRegion>(
    () => defaultRegion ?? sampleSequence.initialRegion,
  );
  const [searchRadius, setSearchRadius] = useState<number>(18);
  const [matchMetric, setMatchMetric] = useState<TrackingMatchMetric>("hybrid");
  const [subpixelRefinement, setSubpixelRefinement] = useState<boolean>(true);
  const [lastDirection, setLastDirection] = useState<TrackingDirection>("forward");
  const [internalAttachment, setInternalAttachment] = useState<TrackingFollowAttachment>(() =>
    normalizeFollowAttachment(defaultAttachment),
  );
  const [internalManualOverrides, setInternalManualOverrides] = useState<
    readonly MotionTrackManualOverride[]
  >(() => (defaultManualOverrides ?? []).map((ov) => normalizeManualOverride(ov, clipDurationMs)));
  const initialFallbackDurationMs = useMemo(
    () =>
      activeFrames.length > 1
        ? Math.max(100, Math.floor(((activeFrames.length - 1) * 1000) / 30))
        : 100,
    [activeFrames.length],
  );
  const [draftOverrideStartMs, setDraftOverrideStartMs] = useState<number>(
    () =>
      computeSeedOverrideTimes(currentLocalTimeMs, clipDurationMs, initialFallbackDurationMs)
        .startMs,
  );
  const [draftOverrideEndMs, setDraftOverrideEndMs] = useState<number>(
    () =>
      computeSeedOverrideTimes(currentLocalTimeMs, clipDurationMs, initialFallbackDurationMs).endMs,
  );
  const [draftOverrideStartText, setDraftOverrideStartText] = useState<string>(() =>
    String(
      computeSeedOverrideTimes(currentLocalTimeMs, clipDurationMs, initialFallbackDurationMs)
        .startMs,
    ),
  );
  const [draftOverrideEndText, setDraftOverrideEndText] = useState<string>(() =>
    String(
      computeSeedOverrideTimes(currentLocalTimeMs, clipDurationMs, initialFallbackDurationMs).endMs,
    ),
  );
  const [draftStartError, setDraftStartError] = useState<string | null>(null);
  const [draftEndError, setDraftEndError] = useState<string | null>(null);
  const [draftOverrideOffsetX, setDraftOverrideOffsetX] = useState<number>(24);
  const [draftOverrideOffsetY, setDraftOverrideOffsetY] = useState<number>(-16);
  const [draftOverrideMode, setDraftOverrideMode] =
    useState<MotionTrackOverrideMode>("relative_offset");
  const [draftOverrideFeatherMs, setDraftOverrideFeatherMs] = useState<number>(0);
  const [internalTrackResult, setInternalTrackResult] = useState<TrackRegionResult | null>(null);
  const [lastBakedCount, setLastBakedCount] = useState<number | null>(null);

  const [internalStabilization, setInternalStabilization] = useState<StabilizationConfig>(() =>
    normalizeStabilizationConfig(defaultStabilization),
  );
  const draftStartOriginRef = useRef<number>(draftOverrideStartMs);
  const draftEndOriginRef = useRef<number>(draftOverrideEndMs);
  const skipNextStartBlurRef = useRef<boolean>(false);
  const skipNextEndBlurRef = useRef<boolean>(false);
  const recipeNameOriginRef = useRef<string>("");
  const recipeNoteOriginRef = useRef<string>("");
  const shareJsonOriginRef = useRef<string>("");
  const mountedRef = useRef<boolean>(true);
  const syncLocksRef = useRef<Set<string>>(new Set());
  const asyncLocksRef = useRef<Set<string>>(new Set());
  const [asyncBusyKeys, setAsyncBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const lastValidRecipeSearchRef = useRef<string>("");
  const pendingEchoCountsRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const lastEmittedLiveStabRef = useRef<StabilizationConfig | null>(null);
  const prevExternalStabRef = useRef<StabilizationConfig | null>(
    stabilization ? normalizeStabilizationConfig(stabilization) : null,
  );
  const stabCommitTrackerRef = useRef<StabilizationCommitTracker | null>(null);

  const activeTab = tab ?? internalTab;
  const activeRegion = region ?? internalRegion;
  const activeAttachment = attachment ? normalizeFollowAttachment(attachment) : internalAttachment;
  const activeManualOverrides = manualOverrides ?? internalManualOverrides;
  const activeStabConfig = stabilization
    ? normalizeStabilizationConfig(stabilization)
    : internalStabilization;

  const currentSettings = useMemo(
    () =>
      extractMotionTrackingSettings({
        region: activeRegion,
        searchRadius,
        matchMetric,
        subpixelRefinement,
        attachment: activeAttachment,
        stabilization: activeStabConfig,
      }),
    [
      activeRegion,
      searchRadius,
      matchMetric,
      subpixelRefinement,
      activeAttachment,
      activeStabConfig,
    ],
  );
  const currentSettingsSig = useMemo(() => JSON.stringify(currentSettings), [currentSettings]);

  // 自作レシピ・クリップボード・A/B 比較・専用 Undo/Redo・JSON 共有状態
  const [customRecipes, setCustomRecipes] = useState<readonly MotionTrackingRecipe[]>(() =>
    loadCustomMotionTrackingRecipes(),
  );
  const [recipesOpen, setRecipesOpen] = useState<boolean>(false);
  const [shareOpen, setShareOpen] = useState<boolean>(false);
  const [recipeNameDraft, setRecipeNameDraft] = useState<string>("");
  const [recipeNoteDraft, setRecipeNoteDraft] = useState<string>("");
  const [recipeSearchQuery, setRecipeSearchQuery] = useState<string>("");
  const [recipeNameError, setRecipeNameError] = useState<string | null>(null);
  const [recipeNoteError, setRecipeNoteError] = useState<string | null>(null);
  const [recipeSearchError, setRecipeSearchError] = useState<string | null>(null);
  const [importPolicy, setImportPolicy] = useState<MotionTrackingImportPolicy>("rename");
  const [shareJsonText, setShareJsonText] = useState<string>("");
  const [shareJsonInvalid, setShareJsonInvalid] = useState<boolean>(false);
  const [toolsFeedback, setToolsFeedback] = useState<{
    readonly tone: "ok" | "warn" | "error";
    readonly text: string;
  } | null>(null);
  const [hasClipboard, setHasClipboard] = useState<boolean>(
    () => readMotionTrackingClipboard() !== null,
  );
  const [activeSlot, setActiveSlot] = useState<"A" | "B">("A");
  const [slotA, setSlotA] = useState<MotionTrackingRecipeSettings>(() =>
    cloneMotionTrackingSettings(currentSettings),
  );
  const [slotB, setSlotB] = useState<MotionTrackingRecipeSettings>(() =>
    cloneMotionTrackingSettings(currentSettings),
  );
  const historyPastRef = useRef<MotionTrackingRecipeSettings[]>([]);
  const historyFutureRef = useRef<MotionTrackingRecipeSettings[]>([]);
  const [historyCounts, setHistoryCounts] = useState<{ past: number; future: number }>({
    past: 0,
    future: 0,
  });
  const lastEmittedSettingsSigRef = useRef<string | null>(null);
  const prevExternalSettingsSigRef = useRef<string>(currentSettingsSig);
  const prevScopeKeyRef = useRef<string | undefined>(scopeKey);

  const syncHistoryCounts = () => {
    setHistoryCounts({
      past: historyPastRef.current.length,
      future: historyFutureRef.current.length,
    });
  };

  const scheduleUnlock = (key: string) => {
    const release = () => {
      syncLocksRef.current.delete(key);
    };
    if (typeof queueMicrotask === "function") {
      queueMicrotask(release);
    } else {
      void Promise.resolve().then(release);
    }
  };

  const reportPanelError = (message: string) => {
    if (!mountedRef.current) return;
    setToolsFeedback({ tone: "error", text: message });
  };

  const formatCaughtError = (err: unknown, fallback: string): string => {
    if (err instanceof Error && err.message.trim().length > 0) {
      return `${fallback}（${err.message.trim().slice(0, 120)}）`;
    }
    return fallback;
  };

  const runSyncGuarded = (lockKey: string, action: () => void, errorLabel: string): boolean => {
    if (syncLocksRef.current.has(lockKey)) return false;
    syncLocksRef.current.add(lockKey);
    scheduleUnlock(lockKey);
    try {
      action();
      return true;
    } catch (err) {
      reportPanelError(formatCaughtError(err, errorLabel));
      return false;
    }
  };

  const runAsyncGuarded = async (
    lockKey: string,
    action: () => Promise<void> | void,
    errorLabel: string,
  ): Promise<void> => {
    if (asyncLocksRef.current.has(lockKey)) return;
    asyncLocksRef.current.add(lockKey);
    if (mountedRef.current) {
      setAsyncBusyKeys(new Set(asyncLocksRef.current));
    }
    try {
      await action();
    } catch (err) {
      reportPanelError(formatCaughtError(err, errorLabel));
    } finally {
      asyncLocksRef.current.delete(lockKey);
      if (mountedRef.current) {
        setAsyncBusyKeys(new Set(asyncLocksRef.current));
      }
    }
  };

  const recordEmittedSig = (sig: string, isUndoRedoOrEcho = false) => {
    lastEmittedSettingsSigRef.current = sig;
    if (isUndoRedoOrEcho) {
      const nextCount = (pendingEchoCountsRef.current.get(sig) ?? 0) + 1;
      pendingEchoCountsRef.current.set(sig, nextCount);
      if (pendingEchoCountsRef.current.size > 100) {
        const first = pendingEchoCountsRef.current.keys().next().value;
        if (first !== undefined) pendingEchoCountsRef.current.delete(first);
      }
    }
  };

  const pushHistory = (prev: MotionTrackingRecipeSettings, next: MotionTrackingRecipeSettings) => {
    if (isSameMotionTrackingSettings(prev, next)) return;
    const nextPast = [...historyPastRef.current, cloneMotionTrackingSettings(prev)];
    if (nextPast.length > MOTION_TRACKING_HISTORY_LIMIT) {
      nextPast.splice(0, nextPast.length - MOTION_TRACKING_HISTORY_LIMIT);
    }
    historyPastRef.current = nextPast;
    historyFutureRef.current = [];
    syncHistoryCounts();
    recordEmittedSig(JSON.stringify(next), false);
  };

  // クリップ切替や外部からの別値反映時に専用履歴と A/B 基準を安全に分離
  useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== scopeKey;
    if (scopeChanged) {
      prevScopeKeyRef.current = scopeKey;
      prevExternalSettingsSigRef.current = currentSettingsSig;
      lastEmittedSettingsSigRef.current = null;
      pendingEchoCountsRef.current.clear();
      historyPastRef.current = [];
      historyFutureRef.current = [];
      setHistoryCounts({ past: 0, future: 0 });
      const snap = cloneMotionTrackingSettings(currentSettings);
      setSlotA(snap);
      setSlotB(snap);
      setActiveSlot("A");
      setInternalTrackResult(null);
      setLastBakedCount(null);
      const seed = computeSeedOverrideTimes(
        currentLocalTimeMs,
        clipDurationMs,
        initialFallbackDurationMs,
      );
      setDraftOverrideStartMs(seed.startMs);
      setDraftOverrideEndMs(seed.endMs);
      setDraftOverrideStartText(String(seed.startMs));
      setDraftOverrideEndText(String(seed.endMs));
      draftStartOriginRef.current = seed.startMs;
      draftEndOriginRef.current = seed.endMs;
      skipNextStartBlurRef.current = false;
      skipNextEndBlurRef.current = false;
      setDraftStartError(null);
      setDraftEndError(null);
      setRecipeNameError(null);
      setRecipeNoteError(null);
      setRecipeSearchError(null);
      setShareJsonInvalid(false);
      setToolsFeedback(null);
      lastEmittedLiveStabRef.current = null;
      stabCommitTrackerRef.current = createStabilizationCommitTracker(activeStabConfig);
      return;
    }
    if (currentSettingsSig === prevExternalSettingsSigRef.current) {
      return;
    }
    prevExternalSettingsSigRef.current = currentSettingsSig;
    const echoCount = pendingEchoCountsRef.current.get(currentSettingsSig) ?? 0;
    if (lastEmittedSettingsSigRef.current === currentSettingsSig || echoCount > 0) {
      if (lastEmittedSettingsSigRef.current === currentSettingsSig) {
        lastEmittedSettingsSigRef.current = null;
      }
      if (echoCount > 1) {
        pendingEchoCountsRef.current.set(currentSettingsSig, echoCount - 1);
      } else if (echoCount === 1) {
        pendingEchoCountsRef.current.delete(currentSettingsSig);
      }
      return;
    }
    lastEmittedSettingsSigRef.current = null;
    pendingEchoCountsRef.current.clear();
    historyPastRef.current = [];
    historyFutureRef.current = [];
    setHistoryCounts({ past: 0, future: 0 });
    const snap = cloneMotionTrackingSettings(currentSettings);
    setSlotA(snap);
    setSlotB(snap);
  }, [
    scopeKey,
    currentSettingsSig,
    currentSettings,
    currentLocalTimeMs,
    clipDurationMs,
    initialFallbackDurationMs,
    activeStabConfig,
  ]);

  const effectiveRecipeSearchQuery = recipeSearchError
    ? lastValidRecipeSearchRef.current
    : recipeSearchQuery;
  const allRecipes = useMemo(() => getAllMotionTrackingRecipes(customRecipes), [customRecipes]);
  const filteredRecipes = useMemo(
    () => filterMotionTrackingRecipes(allRecipes, effectiveRecipeSearchQuery),
    [allRecipes, effectiveRecipeSearchQuery],
  );
  const activeRecipeName = useMemo(
    () => detectActiveMotionTrackingRecipeName(allRecipes, currentSettings),
    [allRecipes, currentSettings],
  );
  const abDiffCount = useMemo(
    () =>
      countMotionTrackingDiffs(
        activeSlot === "A" ? currentSettings : slotA,
        activeSlot === "B" ? currentSettings : slotB,
      ),
    [activeSlot, currentSettings, slotA, slotB],
  );

  if (!stabCommitTrackerRef.current) {
    stabCommitTrackerRef.current = createStabilizationCommitTracker(activeStabConfig);
  }

  useEffect(() => {
    if (!stabilization) {
      prevExternalStabRef.current = null;
      return;
    }
    const normalized = normalizeStabilizationConfig(stabilization);
    const prevExternal = prevExternalStabRef.current;
    prevExternalStabRef.current = normalized;
    if (prevExternal && isSameStabilizationConfig(prevExternal, normalized)) {
      return;
    }
    const pendingLive = lastEmittedLiveStabRef.current;
    lastEmittedLiveStabRef.current = null;
    stabCommitTrackerRef.current?.syncExternalConfig(normalized, pendingLive);
  }, [stabilization]);

  const defaultTrackResult = useMemo(
    () =>
      trackRegionAcrossFrames(activeFrames, activeRegion, {
        direction: lastDirection,
        searchRadius,
        metric: matchMetric,
        subpixelRefinement,
      }),
    [activeFrames, activeRegion, lastDirection, searchRadius, matchMetric, subpixelRefinement],
  );

  const trackResult = internalTrackResult ?? externalTrackResult ?? defaultTrackResult;

  const computedStabilizationResult = useMemo(
    () => computeStabilizationPath(activeCameraSamples, activeStabConfig),
    [activeCameraSamples, activeStabConfig],
  );
  const stabilizationResult = externalStabilizationResult ?? computedStabilizationResult;

  const confidenceGraph = useMemo(
    () => buildConfidenceGraphPaths(trackResult, 240, 74, 10, 8),
    [trackResult],
  );

  const trackDurationMs = useMemo(() => {
    const lastPtTime = trackResult.points[trackResult.points.length - 1]?.timeMs ?? 0;
    const safeClipDur =
      typeof clipDurationMs === "number" && Number.isFinite(clipDurationMs) && clipDurationMs > 0
        ? clipDurationMs
        : 0;
    return Math.max(100, safeClipDur, lastPtTime);
  }, [clipDurationMs, trackResult.points]);

  const overrideBands = useMemo(() => {
    if (trackResult.points.length === 0) return [];
    const firstMs = trackResult.points[0]?.timeMs ?? 0;
    const lastMs = trackResult.points[trackResult.points.length - 1]?.timeMs ?? trackDurationMs;
    const spanMs = Math.max(1, lastMs - firstMs);
    const padX = 10;
    const innerW = 220;
    return activeManualOverrides
      .filter((ov) => ov.enabled)
      .map((ov) => {
        const x0 = padX + Math.max(0, Math.min(1, (ov.startMs - firstMs) / spanMs)) * innerW;
        const x1 = padX + Math.max(0, Math.min(1, (ov.endMs - firstMs) / spanMs)) * innerW;
        return {
          id: ov.id,
          x: Number(x0.toFixed(2)),
          width: Number(Math.max(3, x1 - x0).toFixed(2)),
        };
      });
  }, [activeManualOverrides, trackDurationMs, trackResult.points]);

  const commitManualOverrides = (next: readonly MotionTrackManualOverride[]) => {
    if (disabled) return;
    const normalized = next
      .map((ov) => normalizeManualOverride(ov, trackDurationMs))
      .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id));
    if (isSameManualOverrideList(activeManualOverrides, normalized)) {
      return;
    }
    try {
      onManualOverridesChange?.(normalized);
    } catch (err) {
      reportPanelError(formatCaughtError(err, "手動補正の反映に失敗しました。"));
      return;
    }
    if (!manualOverrides) {
      setInternalManualOverrides(normalized);
    }
  };

  const handleAddManualOverride = () => {
    if (disabled) return;
    runSyncGuarded(
      "manual-override-add",
      () => {
        const startParsed = parseStrictOverrideTimeMs(draftOverrideStartText, trackDurationMs);
        const endParsed = parseStrictOverrideTimeMs(draftOverrideEndText, trackDurationMs);
        setDraftStartError(startParsed.ok ? null : startParsed.message);
        setDraftEndError(endParsed.ok ? null : endParsed.message);
        if (!startParsed.ok || !endParsed.ok) {
          const msg = !startParsed.ok ? startParsed.message : endParsed.ok ? "" : endParsed.message;
          setToolsFeedback({ tone: "error", text: `手動補正を追加できません: ${msg}` });
          return;
        }
        if (startParsed.value > endParsed.value) {
          const msg = "開始時刻は終了時刻以下で指定してください。";
          setDraftStartError(msg);
          setToolsFeedback({ tone: "error", text: msg });
          return;
        }
        const startMs = startParsed.value;
        const endMs = endParsed.value;
        setDraftOverrideStartMs(startMs);
        setDraftOverrideEndMs(endMs);
        draftStartOriginRef.current = startMs;
        draftEndOriginRef.current = endMs;
        setDraftOverrideStartText(String(startMs));
        setDraftOverrideEndText(String(endMs));
        const nextOverride = normalizeManualOverride(
          {
            id: `ov_${Math.round(startMs)}_${Math.round(endMs)}_${Date.now().toString(36).slice(-3)}`,
            startMs,
            endMs,
            offsetX: draftOverrideOffsetX,
            offsetY: draftOverrideOffsetY,
            mode: draftOverrideMode,
            keyframes: [],
            featherMs: draftOverrideFeatherMs,
            enabled: true,
            label: `区間 ${(startMs / 1000).toFixed(2)}s–${(endMs / 1000).toFixed(2)}s`,
          },
          trackDurationMs,
        );
        commitManualOverrides([...activeManualOverrides, nextOverride]);
      },
      "手動補正の追加に失敗しました。",
    );
  };

  const handleUpdateManualOverride = (
    overrideId: string,
    patch: Partial<MotionTrackManualOverride>,
  ) => {
    const lockKind = patch.enabled !== undefined ? "override-toggle" : "override-update";
    runSyncGuarded(
      `${lockKind}:${overrideId}`,
      () => {
        commitManualOverrides(
          activeManualOverrides.map((ov) =>
            ov.id === overrideId
              ? normalizeManualOverride({ ...ov, ...patch }, trackDurationMs)
              : ov,
          ),
        );
      },
      "手動補正の更新に失敗しました。",
    );
  };

  const handleRemoveManualOverride = (overrideId: string) => {
    runSyncGuarded(
      `override-delete:${overrideId}`,
      () => {
        commitManualOverrides(activeManualOverrides.filter((ov) => ov.id !== overrideId));
      },
      "手動補正の削除に失敗しました。",
    );
  };

  const handleClearManualOverrides = () => {
    if (activeManualOverrides.length === 0) return;
    runSyncGuarded(
      "override-clear",
      () => {
        commitManualOverrides([]);
      },
      "手動補正の全解除に失敗しました。",
    );
  };

  const stabilizationGraph = useMemo(
    () => buildStabilizationGraphPaths(stabilizationResult, 240, 82, 10, 8),
    [stabilizationResult],
  );

  const handleSelectTab = (nextTab: MotionTrackingPanelTab) => {
    if (disabled) return;
    runSyncGuarded(
      `tab:${nextTab}`,
      () => {
        onTabChange?.(nextTab);
        if (!tab) {
          setInternalTab(nextTab);
        }
      },
      "タブの切り替えに失敗しました。",
    );
  };

  const applyRecipeSettings = (
    targetSettings: MotionTrackingRecipeSettings,
    options?: { readonly record?: boolean; readonly label?: string },
  ) => {
    if (disabled) return;
    const prev = currentSettings;
    const record = options?.record ?? true;
    const frameW = activeFrames[0]?.width ?? 1920;
    const frameH = activeFrames[0]?.height ?? 1080;
    const clampedW = Math.max(4, Math.min(frameW, targetSettings.tracking.region.width));
    const clampedH = Math.max(4, Math.min(frameH, targetSettings.tracking.region.height));
    const nextRegion: TrackingRegion = {
      x: Math.max(0, Math.min(frameW - clampedW, targetSettings.tracking.region.x)),
      y: Math.max(0, Math.min(frameH - clampedH, targetSettings.tracking.region.y)),
      width: clampedW,
      height: clampedH,
    };
    const nextAttachment = normalizeFollowAttachment(
      applySettingsToAttachment(targetSettings, activeAttachment),
    );
    const nextStab = normalizeStabilizationConfig(
      applySettingsToStabilization(targetSettings, activeStabConfig),
    );
    const nextNormalized = extractMotionTrackingSettings({
      region: nextRegion,
      searchRadius: targetSettings.tracking.searchRadius,
      matchMetric: targetSettings.tracking.matchMetric,
      subpixelRefinement: targetSettings.tracking.subpixelRefinement,
      attachment: nextAttachment,
      stabilization: nextStab,
    });
    const regionChanged = !isSameTrackingRegion(activeRegion, nextRegion);
    const attachmentChanged = !isSameFollowAttachment(activeAttachment, nextAttachment);
    const stabChanged = !isSameStabilizationConfig(activeStabConfig, nextStab);

    if (regionChanged) {
      onRegionChange?.(nextRegion);
    }
    if (attachmentChanged) {
      onAttachmentChange?.(nextAttachment);
    }
    if (stabChanged) {
      const nextResult = computeStabilizationPath(activeCameraSamples, nextStab);
      lastEmittedLiveStabRef.current = nextStab;
      try {
        onStabilizationChange?.(nextStab, nextResult);
        onStabilizationCommit?.(nextStab, nextResult);
        stabCommitTrackerRef.current?.markCommitted(nextStab);
      } finally {
        lastEmittedLiveStabRef.current = null;
      }
      if (!stabilization) setInternalStabilization(nextStab);
    }

    const intermediateSig = JSON.stringify(
      extractMotionTrackingSettings({
        region: activeRegion,
        searchRadius: nextNormalized.tracking.searchRadius,
        matchMetric: nextNormalized.tracking.matchMetric,
        subpixelRefinement: nextNormalized.tracking.subpixelRefinement,
        attachment: activeAttachment,
        stabilization: activeStabConfig,
      }),
    );
    const finalSig = JSON.stringify(nextNormalized);
    if (intermediateSig !== currentSettingsSig && intermediateSig !== finalSig) {
      recordEmittedSig(intermediateSig, true);
    }

    if (record) {
      pushHistory(prev, nextNormalized);
    } else {
      recordEmittedSig(finalSig, true);
    }

    if (regionChanged && !region) setInternalRegion(nextRegion);
    if (attachmentChanged && !attachment) setInternalAttachment(nextAttachment);
    setSearchRadius(nextNormalized.tracking.searchRadius);
    setMatchMetric(nextNormalized.tracking.matchMetric);
    setSubpixelRefinement(nextNormalized.tracking.subpixelRefinement);
    setInternalTrackResult(null);

    if (options?.label) {
      setToolsFeedback({ tone: "ok", text: options.label });
    }
  };

  const handleCopySettings = () => {
    if (disabled) return;
    runSyncGuarded(
      "copy-settings",
      () => {
        copyMotionTrackingSettings(currentSettings);
        setHasClipboard(true);
        setToolsFeedback({ tone: "ok", text: "設定一式（18項目）を控えにコピーしました。" });
      },
      "設定一式のコピーに失敗しました。",
    );
  };

  const handlePasteSettings = () => {
    if (disabled) return;
    runSyncGuarded(
      "paste-settings",
      () => {
        const clip = readMotionTrackingClipboard();
        if (!clip) {
          setToolsFeedback({ tone: "warn", text: "貼り付ける設定の控えがありません。" });
          return;
        }
        applyRecipeSettings(clip, {
          record: true,
          label: "控えから設定一式を貼り付けました（ON/OFF・参照先は維持）。",
        });
      },
      "設定一式の貼り付けに失敗しました。",
    );
  };

  const handleSwitchSlot = (targetSlot: "A" | "B") => {
    if (disabled || targetSlot === activeSlot) return;
    runSyncGuarded(
      `slot-switch:${targetSlot}`,
      () => {
        if (activeSlot === "A") {
          setSlotA(cloneMotionTrackingSettings(currentSettings));
        } else {
          setSlotB(cloneMotionTrackingSettings(currentSettings));
        }
        setActiveSlot(targetSlot);
        const targetSettings = targetSlot === "A" ? slotA : slotB;
        applyRecipeSettings(targetSettings, {
          record: false,
          label: `案${targetSlot}へ切り替えました（バイパス状態は維持）。`,
        });
      },
      `案${targetSlot}への切り替えに失敗しました。`,
    );
  };

  const handleUndoSettings = () => {
    if (disabled || historyPastRef.current.length === 0) return;
    runSyncGuarded(
      "settings-undo",
      () => {
        if (historyPastRef.current.length === 0) return;
        const prev = historyPastRef.current[historyPastRef.current.length - 1];
        const nextPast = historyPastRef.current.slice(0, -1);
        const nextFuture = [
          cloneMotionTrackingSettings(currentSettings),
          ...historyFutureRef.current,
        ].slice(0, MOTION_TRACKING_HISTORY_LIMIT);
        applyRecipeSettings(prev, { record: false, label: "1つ前の設定へ戻しました。" });
        historyPastRef.current = nextPast;
        historyFutureRef.current = nextFuture;
        syncHistoryCounts();
      },
      "設定の取り消しに失敗しました。",
    );
  };

  const handleRedoSettings = () => {
    if (disabled || historyFutureRef.current.length === 0) return;
    runSyncGuarded(
      "settings-redo",
      () => {
        if (historyFutureRef.current.length === 0) return;
        const next = historyFutureRef.current[0];
        const nextFuture = historyFutureRef.current.slice(1);
        const nextPast = [
          ...historyPastRef.current,
          cloneMotionTrackingSettings(currentSettings),
        ].slice(-MOTION_TRACKING_HISTORY_LIMIT);
        applyRecipeSettings(next, { record: false, label: "取り消した設定をやり直しました。" });
        historyPastRef.current = nextPast;
        historyFutureRef.current = nextFuture;
        syncHistoryCounts();
      },
      "設定のやり直しに失敗しました。",
    );
  };

  const persistCustomRecipes = (nextRecipes: readonly MotionTrackingRecipe[]): boolean => {
    saveCustomMotionTrackingRecipes(nextRecipes);
    if (!verifyPersistedRecipes(nextRecipes)) {
      setToolsFeedback({
        tone: "error",
        text: "保存先への書き込みに失敗したため、レシピ変更を反映できませんでした。",
      });
      return false;
    }
    setCustomRecipes(nextRecipes);
    return true;
  };

  const validateRecipeNameDraft = (raw: string, forSave: boolean): string | null => {
    if (hasControlCharsLocal(raw)) {
      return "レシピ名に制御文字は使用できません。";
    }
    if (raw.length > MAX_RECIPE_NAME_LEN) {
      return `レシピ名は ${MAX_RECIPE_NAME_LEN} 文字以内で入力してください。`;
    }
    if (forSave && raw.trim().length === 0) {
      return "レシピ名を入力してください。";
    }
    return null;
  };

  const validateRecipeNoteDraft = (raw: string): string | null => {
    if (hasControlCharsLocal(raw)) {
      return "用途メモに制御文字は使用できません。";
    }
    if (raw.length > MAX_RECIPE_NOTE_LEN) {
      return `用途メモは ${MAX_RECIPE_NOTE_LEN} 文字以内で入力してください。`;
    }
    return null;
  };

  const validateRecipeSearchDraft = (raw: string): string | null => {
    if (hasControlCharsLocal(raw)) {
      return "検索キーワードに制御文字は使用できません。";
    }
    if (raw.length > MAX_RECIPE_SEARCH_LEN) {
      return `検索キーワードは ${MAX_RECIPE_SEARCH_LEN} 文字以内で入力してください。`;
    }
    return null;
  };

  const handleSaveRecipe = () => {
    if (disabled) return;
    runSyncGuarded(
      "recipe-save",
      () => {
        const nameErr = validateRecipeNameDraft(recipeNameDraft, true);
        const noteErr = validateRecipeNoteDraft(recipeNoteDraft);
        setRecipeNameError(nameErr);
        setRecipeNoteError(noteErr);
        if (nameErr || noteErr) {
          setToolsFeedback({
            tone: "error",
            text: nameErr ?? noteErr ?? "入力を確認してください。",
          });
          return;
        }
        const res = upsertCustomMotionTrackingRecipe(customRecipes, {
          name: recipeNameDraft,
          note: recipeNoteDraft,
          settings: currentSettings,
        });
        if (!res.ok) {
          setRecipeNameError(res.message);
          setToolsFeedback({ tone: "error", text: res.message });
          return;
        }
        if (!persistCustomRecipes(res.recipes)) return;
        setRecipeNameDraft("");
        setRecipeNoteDraft("");
        setRecipeNameError(null);
        setRecipeNoteError(null);
        setToolsFeedback({
          tone: "ok",
          text: res.updated
            ? `レシピ「${res.recipe.name}」を更新しました。`
            : `レシピ「${res.recipe.name}」を保存しました。`,
        });
      },
      "レシピの保存に失敗しました。",
    );
  };

  const handleToggleFavoriteRecipe = (name: string) => {
    if (disabled) return;
    runSyncGuarded(
      `recipe-fav:${name}`,
      () => {
        const next = toggleFavoriteMotionTrackingRecipe(customRecipes, name);
        persistCustomRecipes(next);
      },
      "お気に入りの切り替えに失敗しました。",
    );
  };

  const handleDeleteRecipe = (name: string) => {
    if (disabled) return;
    runSyncGuarded(
      `recipe-del:${name}`,
      () => {
        const res = deleteCustomMotionTrackingRecipe(customRecipes, name);
        if (!res.deleted) {
          setToolsFeedback({ tone: "warn", text: "既定レシピは削除できません。" });
          return;
        }
        if (!persistCustomRecipes(res.recipes)) return;
        setToolsFeedback({ tone: "ok", text: `レシピ「${name}」を削除しました。` });
      },
      "レシピの削除に失敗しました。",
    );
  };

  const handleExportPack = () => {
    if (disabled) return;
    runSyncGuarded(
      "pack-export",
      () => {
        const res = exportMotionTrackingPresetPack(customRecipes);
        if (!res.ok) {
          setToolsFeedback({ tone: "warn", text: res.message });
          return;
        }
        setShareJsonText(res.json);
        setShareJsonInvalid(false);
        setToolsFeedback({
          tone: "ok",
          text: `自作レシピ ${res.count} 件を内部IDなしで書き出しました。`,
        });
      },
      "設定パックの書き出しに失敗しました。",
    );
  };

  const handleCopyShareJson = () => {
    if (disabled) return;
    void runAsyncGuarded(
      "pack-copy",
      async () => {
        const res = exportMotionTrackingPresetPack(customRecipes);
        const text = shareJsonText.trim() || (res.ok ? res.json : "");
        if (!text) {
          setToolsFeedback({
            tone: "warn",
            text: res.ok ? "コピーする JSON がありません。" : res.message,
          });
          return;
        }
        if (!shareJsonText.trim() && res.ok) {
          setShareJsonText(res.json);
          setShareJsonInvalid(false);
        }
        if (
          typeof navigator === "undefined" ||
          typeof navigator.clipboard?.writeText !== "function"
        ) {
          setToolsFeedback({
            tone: "error",
            text: "クリップボード非対応の環境のため、テキスト欄から手動でコピーしてください。",
          });
          return;
        }
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          setToolsFeedback({
            tone: "error",
            text: "クリップボードへのコピーに失敗しました。テキスト欄から手動でコピーしてください。",
          });
          return;
        }
        if (mountedRef.current) {
          setToolsFeedback({ tone: "ok", text: "共有用 JSON をクリップボードへコピーしました。" });
        }
      },
      "共有用 JSON のコピーに失敗しました。",
    );
  };

  const handleImportPack = () => {
    if (disabled) return;
    runSyncGuarded(
      "pack-import",
      () => {
        const gate = validateTrackingJsonPack(shareJsonText);
        if (!gate.ok) {
          setShareJsonInvalid(true);
          setToolsFeedback({ tone: "error", text: gate.message });
          return;
        }
        const res = importMotionTrackingPresetPack(shareJsonText, customRecipes, importPolicy);
        if (!res.ok) {
          setShareJsonInvalid(true);
          setToolsFeedback({ tone: "error", text: res.message });
          return;
        }
        if (!persistCustomRecipes(res.recipes)) return;
        setShareJsonInvalid(false);
        const s = res.summary;
        const parts = [`追加 ${s.added}件`, `上書き ${s.overwritten}件`, `スキップ ${s.skipped}件`];
        if (s.renamed > 0) parts.push(`別名 ${s.renamed}件`);
        if (s.normalized > 0) parts.push(`補正 ${s.normalized}箇所`);
        if (s.invalid > 0) parts.push(`無効 ${s.invalid}件`);
        if (s.protectedBuiltIn > 0) parts.push(`既定保護 ${s.protectedBuiltIn}件`);
        if (gate.duplicateNames.length > 0) {
          parts.push(`パック内重複名 ${gate.duplicateNames.length}件`);
        }
        setToolsFeedback({
          tone:
            s.invalid > 0 || s.protectedBuiltIn > 0 || gate.duplicateNames.length > 0
              ? "warn"
              : "ok",
          text: `取り込み完了: ${parts.join("・")}`,
        });
      },
      "設定パックの取り込みに失敗しました。",
    );
  };

  const updateRegion = (patch: Partial<TrackingRegion>) => {
    if (disabled) return;
    const frameW = activeFrames[0]?.width ?? 1920;
    const frameH = activeFrames[0]?.height ?? 1080;
    const nextWidth = Math.max(4, Math.min(frameW, Math.round(patch.width ?? activeRegion.width)));
    const nextHeight = Math.max(
      4,
      Math.min(frameH, Math.round(patch.height ?? activeRegion.height)),
    );
    const next: TrackingRegion = {
      x: Math.max(0, Math.min(frameW - nextWidth, Math.round(patch.x ?? activeRegion.x))),
      y: Math.max(0, Math.min(frameH - nextHeight, Math.round(patch.y ?? activeRegion.y))),
      width: nextWidth,
      height: nextHeight,
    };
    if (isSameTrackingRegion(activeRegion, next)) return;
    const nextSnap = extractMotionTrackingSettings({
      region: next,
      searchRadius,
      matchMetric,
      subpixelRefinement,
      attachment: activeAttachment,
      stabilization: activeStabConfig,
    });
    try {
      onRegionChange?.(next);
    } catch (err) {
      reportPanelError(formatCaughtError(err, "追跡領域の更新に失敗しました。"));
      return;
    }
    pushHistory(currentSettings, nextSnap);
    if (!region) {
      setInternalRegion(next);
    }
    setInternalTrackResult(null);
  };

  const updateAttachment = (patch: Partial<TrackingFollowAttachment>) => {
    if (disabled) return;
    const next = normalizeFollowAttachment({ ...activeAttachment, ...patch });
    if (isSameFollowAttachment(activeAttachment, next)) return;
    const nextSnap = extractMotionTrackingSettings({
      region: activeRegion,
      searchRadius,
      matchMetric,
      subpixelRefinement,
      attachment: next,
      stabilization: activeStabConfig,
    });
    try {
      onAttachmentChange?.(next);
    } catch (err) {
      reportPanelError(formatCaughtError(err, "追従設定の更新に失敗しました。"));
      return;
    }
    pushHistory(currentSettings, nextSnap);
    if (!attachment) {
      setInternalAttachment(next);
    }
  };

  const handleSelectFollowTarget = (targetKind: TrackingFollowTargetKind) => {
    if (disabled) return;
    runSyncGuarded(
      `follow-target:${targetKind}`,
      () => {
        const preset = createDefaultFollowAttachment(targetKind);
        const next = normalizeFollowAttachment({
          ...activeAttachment,
          targetKind,
          offsetX: preset.offsetX,
          offsetY: preset.offsetY,
          scaleMultiplier: preset.scaleMultiplier,
        });
        if (isSameFollowAttachment(activeAttachment, next)) return;
        const nextSnap = extractMotionTrackingSettings({
          region: activeRegion,
          searchRadius,
          matchMetric,
          subpixelRefinement,
          attachment: next,
          stabilization: activeStabConfig,
        });
        onAttachmentChange?.(next);
        pushHistory(currentSettings, nextSnap);
        if (!attachment) {
          setInternalAttachment(next);
        }
      },
      "追従対象の切り替えに失敗しました。",
    );
  };

  const handleRunTrack = (direction: TrackingDirection) => {
    if (disabled) return;
    runSyncGuarded(
      `track-run:${direction}`,
      () => {
        setLastDirection(direction);
        const startFrameIndex =
          direction === "backward"
            ? Math.max(0, activeFrames.length - 1)
            : direction === "bidirectional"
              ? Math.floor(activeFrames.length / 2)
              : 0;
        const result = trackRegionAcrossFrames(activeFrames, activeRegion, {
          direction,
          startFrameIndex,
          searchRadius,
          metric: matchMetric,
          subpixelRefinement,
        });
        onTrackingComplete?.(result);
        setInternalTrackResult(result);
      },
      "被写体追跡の実行に失敗しました。",
    );
  };

  const handleBakeKeyframes = () => {
    if (disabled) return;
    runSyncGuarded(
      "bake-keyframes",
      () => {
        const baked = trackPathToKeyframes(trackResult.points, {
          frameWidth: Math.max(1, trackResult.frameWidth || activeFrames[0]?.width || 1920),
          frameHeight: Math.max(1, trackResult.frameHeight || activeFrames[0]?.height || 1080),
          attachment: activeAttachment,
          regionSize: {
            width: activeRegion.width,
            height: activeRegion.height,
          },
          manualOverrides: activeManualOverrides,
        });
        onBakeKeyframes?.(baked);
        setLastBakedCount(baked.keyframes.length);
      },
      "キーフレームの焼き付けに失敗しました。",
    );
  };

  const updateStabilization = (patch: Partial<StabilizationConfig>, commit = false) => {
    if (disabled) return;
    const nextConfig = normalizeStabilizationConfig({ ...activeStabConfig, ...patch });
    const liveChanged = !isSameStabilizationConfig(activeStabConfig, nextConfig);
    const tracker = stabCommitTrackerRef.current;
    const shouldCommit = commit && (tracker ? tracker.shouldEmitCommit(nextConfig) : true);
    if (!liveChanged && !shouldCommit) return;

    const nextResult = computeStabilizationPath(activeCameraSamples, nextConfig);
    if (liveChanged) {
      lastEmittedLiveStabRef.current = nextConfig;
      try {
        onStabilizationChange?.(nextConfig, nextResult);
      } catch (err) {
        lastEmittedLiveStabRef.current = null;
        reportPanelError(formatCaughtError(err, "手ブレ補正の更新に失敗しました。"));
        return;
      }
      const nextSnap = extractMotionTrackingSettings({
        region: activeRegion,
        searchRadius,
        matchMetric,
        subpixelRefinement,
        attachment: activeAttachment,
        stabilization: nextConfig,
      });
      if (!isSameMotionTrackingSettings(currentSettings, nextSnap)) {
        pushHistory(currentSettings, nextSnap);
      }
      if (!stabilization) {
        setInternalStabilization(nextConfig);
      }
    }
    if (shouldCommit) {
      try {
        onStabilizationCommit?.(nextConfig, nextResult);
      } catch (err) {
        lastEmittedLiveStabRef.current = null;
        reportPanelError(formatCaughtError(err, "手ブレ補正の確定に失敗しました。"));
        return;
      }
      tracker?.markCommitted(nextConfig);
      lastEmittedLiveStabRef.current = null;
    }
  };

  const handleReset = () => {
    if (disabled) return;
    runSyncGuarded(
      `panel-reset:${activeTab}`,
      () => {
        if (activeTab === "tracking") {
          const nextRegion = defaultRegion ?? sampleSequence.initialRegion;
          const nextAttachment = createDefaultFollowAttachment("mosaic_blur");
          const regionChanged = !isSameTrackingRegion(activeRegion, nextRegion);
          const attachmentChanged = !isSameFollowAttachment(activeAttachment, nextAttachment);
          const overridesChanged = activeManualOverrides.length > 0;
          const nextSnap = extractMotionTrackingSettings({
            region: nextRegion,
            searchRadius: 18,
            matchMetric: "hybrid",
            subpixelRefinement: true,
            attachment: nextAttachment,
            stabilization: activeStabConfig,
          });
          if (regionChanged) onRegionChange?.(nextRegion);
          if (attachmentChanged) onAttachmentChange?.(nextAttachment);
          if (overridesChanged) onManualOverridesChange?.([]);
          pushHistory(currentSettings, nextSnap);
          if (regionChanged && !region) setInternalRegion(nextRegion);
          if (attachmentChanged && !attachment) setInternalAttachment(nextAttachment);
          setSearchRadius(18);
          setMatchMetric("hybrid");
          setSubpixelRefinement(true);
          setInternalTrackResult(null);
          setLastBakedCount(null);
          if (overridesChanged && !manualOverrides) setInternalManualOverrides([]);
          return;
        }
        const nextStab = createDefaultStabilizationConfig();
        const liveChanged = !isSameStabilizationConfig(activeStabConfig, nextStab);
        const shouldCommit = stabCommitTrackerRef.current?.shouldEmitCommit(nextStab) ?? true;
        if (!liveChanged && !shouldCommit) return;
        const nextResult = computeStabilizationPath(activeCameraSamples, nextStab);
        try {
          if (liveChanged) {
            lastEmittedLiveStabRef.current = nextStab;
            onStabilizationChange?.(nextStab, nextResult);
          }
          if (shouldCommit) {
            onStabilizationCommit?.(nextStab, nextResult);
            stabCommitTrackerRef.current?.markCommitted(nextStab);
          }
        } finally {
          lastEmittedLiveStabRef.current = null;
        }
        if (liveChanged) {
          const nextSnap = extractMotionTrackingSettings({
            region: activeRegion,
            searchRadius,
            matchMetric,
            subpixelRefinement,
            attachment: activeAttachment,
            stabilization: nextStab,
          });
          pushHistory(currentSettings, nextSnap);
          if (!stabilization) setInternalStabilization(nextStab);
        }
      },
      "設定のリセットに失敗しました。",
    );
  };

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (isImeComposingStudioKey(e)) return;
    if (e.key !== "Escape") return;
    if (isEditableTrackingTarget(e.target)) return;
    if (shareOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) setShareOpen(false);
      return;
    }
    if (recipesOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) setRecipesOpen(false);
    }
  };

  const frameMaxX = Math.max(0, (activeFrames[0]?.width ?? 1920) - activeRegion.width);
  const frameMaxY = Math.max(0, (activeFrames[0]?.height ?? 1080) - activeRegion.height);
  const lastTrackPoint = trackResult.points[trackResult.points.length - 1];

  return (
    <section
      data-testid="motion-tracking-panel"
      aria-label="モーショントラッキング・手ブレ補正パネル"
      onKeyDown={handlePanelKeyDown}
      className={`flex min-w-0 flex-col gap-2.5 overflow-x-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[var(--text-primary)] ${className}`}
    >
      {/* Panel Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Crosshair
            className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
            strokeWidth={1.75}
          />
          <h3 className="m-0 whitespace-nowrap text-[11px] font-semibold tracking-wide text-[var(--text-primary)]">
            被写体追従・手ブレ補正
          </h3>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {activeTab === "stabilization" ? (
            <button
              type="button"
              disabled={disabled}
              data-testid="stab-enable-toggle"
              aria-pressed={activeStabConfig.enabled}
              onKeyDown={preventRepeatTrackingButtonKey}
              onClick={() =>
                runSyncGuarded(
                  "stab-enable-toggle",
                  () => updateStabilization({ enabled: !activeStabConfig.enabled }, true),
                  "手ブレ補正の有効・無効切り替えに失敗しました。",
                )
              }
              title={
                activeStabConfig.enabled ? "手ブレ補正有効（クリックでバイパス）" : "バイパス中"
              }
              className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                activeStabConfig.enabled
                  ? "border-[var(--status-ok)] bg-[var(--tone-emerald-bg)] text-[var(--status-ok)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              <Power className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
              {activeStabConfig.enabled ? "ON" : "OFF"}
            </button>
          ) : null}

          <button
            type="button"
            disabled={disabled}
            data-testid="tracking-reset-button"
            onKeyDown={preventRepeatTrackingButtonKey}
            onClick={handleReset}
            title="現在のタブ設定を初期値へ戻す"
            aria-label="設定をリセット"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Main Feature Tab Switcher */}
      <div
        role="tablist"
        aria-label="被写体追従と手ブレ補正の切替"
        className="grid grid-cols-2 gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "tracking"}
          data-tracking-tab="tracking"
          disabled={disabled}
          onClick={() => handleSelectTab("tracking")}
          className={`border border-transparent disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-1 text-[11px] font-medium transition-colors ${
            activeTab === "tracking"
              ? "bg-[var(--bg-active)] text-[var(--text-primary)] shadow-[inset_0_-1px_0_var(--accent-focus)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Crosshair className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          被写体追従
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "stabilization"}
          data-tracking-tab="stabilization"
          disabled={disabled}
          onClick={() => handleSelectTab("stabilization")}
          className={`border border-transparent disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-1 text-[11px] font-medium transition-colors ${
            activeTab === "stabilization"
              ? "bg-[var(--bg-active)] text-[var(--text-primary)] shadow-[inset_0_-1px_0_var(--accent-focus)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Activity className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          手ブレ補正
        </button>
      </div>

      {/* Ops Bar: Copy / Paste / Undo / Redo / A-B Compare / Recipes / Share */}
      <div
        data-testid="tracking-ops-bar"
        className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
      >
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="tracking-copy-btn"
            onKeyDown={preventRepeatTrackingButtonKey}
            onClick={handleCopySettings}
            className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <ClipboardCopy className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            全項目コピー
          </button>
          <button
            type="button"
            disabled={disabled || !hasClipboard}
            data-testid="tracking-paste-btn"
            onKeyDown={preventRepeatTrackingButtonKey}
            onClick={handlePasteSettings}
            className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <ClipboardPaste className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            全項目貼付
          </button>
          <button
            type="button"
            disabled={disabled || historyCounts.past === 0}
            data-testid="tracking-undo-btn"
            onKeyDown={preventRepeatTrackingButtonKey}
            onClick={handleUndoSettings}
            className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            戻す
          </button>
          <button
            type="button"
            disabled={disabled || historyCounts.future === 0}
            data-testid="tracking-redo-btn"
            onKeyDown={preventRepeatTrackingButtonKey}
            onClick={handleRedoSettings}
            className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            やり直す
          </button>
        </div>

        {/* 2-Slot A/B Compare */}
        <div
          data-testid="tracking-ab-bar"
          className="flex items-center justify-between gap-1 pt-0.5"
        >
          <div className="grid flex-1 grid-cols-2 gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="tracking-ab-a-btn"
              aria-pressed={activeSlot === "A"}
              onKeyDown={preventRepeatTrackingButtonKey}
              onClick={() => handleSwitchSlot("A")}
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                activeSlot === "A"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)]"
              }`}
            >
              {activeSlot === "A" ? "案A中" : "案A"}
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="tracking-ab-b-btn"
              aria-pressed={activeSlot === "B"}
              onKeyDown={preventRepeatTrackingButtonKey}
              onClick={() => handleSwitchSlot("B")}
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                activeSlot === "B"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)]"
              }`}
            >
              {activeSlot === "B" ? "案B中" : "案B"}
            </button>
          </div>
          <span
            data-testid="tracking-ab-diff-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 font-timecode text-[10px] font-semibold ${
              abDiffCount > 0
                ? "border-[var(--status-warn)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            }`}
          >
            差分 {abDiffCount}項目
          </span>
        </div>

        {/* Drawer toggles */}
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="tracking-recipes-toggle"
            aria-expanded={recipesOpen}
            onKeyDown={preventRepeatTrackingButtonKey}
            onClick={() =>
              runSyncGuarded(
                "drawer-toggle:recipes",
                () => setRecipesOpen((prev) => !prev),
                "レシピ欄の切り替えに失敗しました。",
              )
            }
            className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              recipesOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Bookmark className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            定番レシピ ({allRecipes.length})
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="tracking-share-toggle"
            aria-expanded={shareOpen}
            onKeyDown={preventRepeatTrackingButtonKey}
            onClick={() =>
              runSyncGuarded(
                "drawer-toggle:share",
                () => setShareOpen((prev) => !prev),
                "共有欄の切り替えに失敗しました。",
              )
            }
            className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Share2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            JSON共有
          </button>
        </div>

        {/* Custom Recipes Section */}
        {recipesOpen ? (
          <div
            data-testid="tracking-recipes-section"
            className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
          >
            <div className="flex flex-col gap-1">
              <input
                type="text"
                disabled={disabled}
                data-testid="tracking-recipe-name-input"
                aria-invalid={recipeNameError !== null}
                placeholder="レシピ名（例：歩き撮り広角）"
                value={recipeNameDraft}
                onFocus={() => {
                  if (recipeNameError === null) recipeNameOriginRef.current = recipeNameDraft;
                }}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setRecipeNameDraft(nextVal);
                  setRecipeNameError(validateRecipeNameDraft(nextVal, false));
                }}
                onKeyDown={(e) => {
                  if (isImeComposingStudioKey(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) handleSaveRecipe();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) {
                      if (recipeNameError !== null) {
                        setRecipeNameDraft(recipeNameOriginRef.current);
                      }
                      setRecipeNameError(null);
                    }
                  }
                }}
                className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  recipeNameError
                    ? "border-[var(--status-danger)]"
                    : "border-[var(--border-default)]"
                }`}
              />
              {recipeNameError ? (
                <p
                  role="alert"
                  data-testid="tracking-recipe-name-error"
                  className="m-0 text-[10px] text-[var(--btn-danger-fg)]"
                >
                  {recipeNameError}
                </p>
              ) : null}
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  disabled={disabled}
                  data-testid="tracking-recipe-note-input"
                  aria-invalid={recipeNoteError !== null}
                  placeholder="用途メモ（任意）"
                  value={recipeNoteDraft}
                  onFocus={() => {
                    if (recipeNoteError === null) recipeNoteOriginRef.current = recipeNoteDraft;
                  }}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setRecipeNoteDraft(nextVal);
                    setRecipeNoteError(validateRecipeNoteDraft(nextVal));
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.repeat) handleSaveRecipe();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.repeat) {
                        if (recipeNoteError !== null) {
                          setRecipeNoteDraft(recipeNoteOriginRef.current);
                        }
                        setRecipeNoteError(null);
                      }
                    }
                  }}
                  className={`h-[24px] min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    recipeNoteError
                      ? "border-[var(--status-danger)]"
                      : "border-[var(--border-default)]"
                  }`}
                />
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="tracking-recipe-save-btn"
                  onKeyDown={preventRepeatTrackingButtonKey}
                  onClick={handleSaveRecipe}
                  className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Save className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
                  保存
                </button>
              </div>
              {recipeNoteError ? (
                <p
                  role="alert"
                  data-testid="tracking-recipe-note-error"
                  className="m-0 text-[10px] text-[var(--btn-danger-fg)]"
                >
                  {recipeNoteError}
                </p>
              ) : null}
            </div>

            <div className="flex items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-1.5 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  disabled={disabled}
                  data-testid="tracking-recipe-search-input"
                  aria-invalid={recipeSearchError !== null}
                  placeholder="名前・メモで検索"
                  value={recipeSearchQuery}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setRecipeSearchQuery(nextVal);
                    const err = validateRecipeSearchDraft(nextVal);
                    setRecipeSearchError(err);
                    if (!err) {
                      lastValidRecipeSearchRef.current = nextVal;
                    }
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e)) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.repeat) {
                        setRecipeSearchQuery("");
                        setRecipeSearchError(null);
                        lastValidRecipeSearchRef.current = "";
                      }
                    }
                  }}
                  className={`h-[22px] w-full rounded-[2px] border bg-[var(--bg-surface)] pr-1.5 pl-5 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    recipeSearchError
                      ? "border-[var(--status-danger)]"
                      : "border-[var(--border-default)]"
                  }`}
                />
              </div>
              <span
                data-testid="tracking-recipe-count"
                className="shrink-0 whitespace-nowrap font-timecode text-[10px] text-[var(--text-secondary)]"
              >
                {filteredRecipes.length}/{allRecipes.length}件
              </span>
              {recipeSearchQuery ? (
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="tracking-recipe-search-clear"
                  onKeyDown={preventRepeatTrackingButtonKey}
                  onClick={() =>
                    runSyncGuarded(
                      "recipe-search-clear",
                      () => {
                        setRecipeSearchQuery("");
                        setRecipeSearchError(null);
                        lastValidRecipeSearchRef.current = "";
                      },
                      "検索条件の解除に失敗しました。",
                    )
                  }
                  aria-label="検索を解除"
                  className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <X className="h-2.5 w-2.5" strokeWidth={2} />
                </button>
              ) : null}
            </div>
            {recipeSearchError ? (
              <p
                role="alert"
                data-testid="tracking-recipe-search-error"
                className="m-0 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {recipeSearchError}
              </p>
            ) : null}

            <div className="flex max-h-[168px] flex-col gap-1 overflow-y-auto">
              {filteredRecipes.length === 0 ? (
                <p className="m-0 py-2 text-center text-[10px] text-[var(--text-secondary)]">
                  一致するレシピはありません
                </p>
              ) : (
                filteredRecipes.map((recipe) => {
                  const isActive = activeRecipeName === recipe.name;
                  return (
                    <div
                      key={`${recipe.builtIn ? "bi" : "cu"}:${recipe.name}`}
                      data-testid={`tracking-recipe-item-${recipe.name}`}
                      className={`flex items-start justify-between gap-1 rounded-[2px] border p-1.5 ${
                        isActive
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                      }`}
                    >
                      <button
                        type="button"
                        disabled={disabled}
                        onKeyDown={preventRepeatTrackingButtonKey}
                        onClick={() =>
                          runSyncGuarded(
                            `recipe-apply:${recipe.name}`,
                            () =>
                              applyRecipeSettings(recipe.settings, {
                                record: true,
                                label: `レシピ「${recipe.name}」を適用しました（ON/OFF・参照先は維持）。`,
                              }),
                            "レシピの適用に失敗しました。",
                          )
                        }
                        className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left disabled:cursor-not-allowed disabled:opacity-100"
                      >
                        <div className="flex w-full min-w-0 items-center gap-1">
                          <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                            {recipe.name}
                          </span>
                          {recipe.builtIn ? (
                            <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                              既定
                            </span>
                          ) : null}
                        </div>
                        {recipe.note ? (
                          <span className="line-clamp-1 w-full text-[10px] text-[var(--text-secondary)]">
                            {recipe.note}
                          </span>
                        ) : null}
                      </button>
                      {!recipe.builtIn ? (
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`${recipe.name} をお気に入り切替`}
                            aria-pressed={recipe.favorite}
                            onKeyDown={preventRepeatTrackingButtonKey}
                            onClick={() => handleToggleFavoriteRecipe(recipe.name)}
                            className={`flex h-5 w-5 items-center justify-center rounded-[2px] border disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                              recipe.favorite
                                ? "border-[var(--status-warn)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            <Star
                              className="h-2.5 w-2.5"
                              strokeWidth={2}
                              fill={recipe.favorite ? "currentColor" : "none"}
                            />
                          </button>
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`${recipe.name} を削除`}
                            onKeyDown={preventRepeatTrackingButtonKey}
                            onClick={() => handleDeleteRecipe(recipe.name)}
                            className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] enabled:hover:bg-[var(--btn-danger-bg)] enabled:hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          >
                            <Trash2 className="h-2.5 w-2.5" strokeWidth={2} />
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : null}

        {/* JSON Share Section */}
        {shareOpen ? (
          <div
            data-testid="tracking-share-section"
            className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
          >
            <div className="flex items-center justify-between gap-1">
              <label className="flex min-w-0 flex-1 items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
                <span className="shrink-0 whitespace-nowrap">重複時の扱い</span>
                <select
                  disabled={disabled}
                  data-testid="tracking-import-policy-select"
                  value={importPolicy}
                  onChange={(e) => setImportPolicy(e.target.value as MotionTrackingImportPolicy)}
                  className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <option value="rename">別名追加</option>
                  <option value="overwrite">上書き</option>
                  <option value="skip">スキップ</option>
                </select>
              </label>
            </div>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="tracking-export-btn"
                onKeyDown={preventRepeatTrackingButtonKey}
                onClick={handleExportPack}
                className="flex min-w-0 flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Download className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
                書き出し
              </button>
              <button
                type="button"
                disabled={disabled || asyncBusyKeys.has("pack-copy")}
                data-testid="tracking-export-copy-btn"
                onKeyDown={preventRepeatTrackingButtonKey}
                onClick={handleCopyShareJson}
                className="flex min-w-0 flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Copy className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
                コピー
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="tracking-import-btn"
                onKeyDown={preventRepeatTrackingButtonKey}
                onClick={handleImportPack}
                className="flex min-w-0 flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--bg-active)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Upload className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
                取り込み
              </button>
            </div>
            <textarea
              disabled={disabled}
              data-testid="tracking-share-textarea"
              aria-invalid={shareJsonInvalid}
              rows={4}
              placeholder="書き出した設定パック JSON または受け取った JSON を貼り付け"
              value={shareJsonText}
              onFocus={() => {
                if (!shareJsonInvalid) shareJsonOriginRef.current = shareJsonText;
              }}
              onChange={(e) => {
                setShareJsonText(e.target.value);
                if (shareJsonInvalid) setShareJsonInvalid(false);
              }}
              onKeyDown={(e) => {
                if (isImeComposingStudioKey(e)) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!e.repeat) {
                    if (shareJsonInvalid) setShareJsonText(shareJsonOriginRef.current);
                    setShareJsonInvalid(false);
                  }
                }
              }}
              className={`w-full resize-y rounded-[2px] border bg-[var(--bg-surface)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                shareJsonInvalid
                  ? "border-[var(--status-danger)]"
                  : "border-[var(--border-default)]"
              }`}
            />
          </div>
        ) : null}

        {toolsFeedback ? (
          <div
            data-testid="tracking-tools-feedback"
            role={toolsFeedback.tone === "error" ? "alert" : "status"}
            className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
              toolsFeedback.tone === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : toolsFeedback.tone === "warn"
                  ? "border-[var(--status-warn)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--status-ok)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
            }`}
          >
            {toolsFeedback.text}
          </div>
        ) : null}
      </div>

      {activeTab === "tracking" ? (
        <div data-testid="tracking-tab-content" className="flex flex-col gap-2.5">
          {/* Tracking Region Box Coordinates */}
          <div
            data-testid="tracking-region-controls"
            className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span className="whitespace-nowrap font-medium">追跡領域</span>
              <span className="whitespace-nowrap font-timecode text-[10px] text-[var(--text-secondary)]">
                {activeRegion.x},{activeRegion.y} · {activeRegion.width}×{activeRegion.height}px
              </span>
            </div>

            <div className="flex flex-col gap-0.5">
              <PrecisionSlider
                label="領域の横位置 (X)"
                value={activeRegion.x}
                min={0}
                max={Math.max(1, frameMaxX)}
                step={1}
                defaultValue={sampleSequence.initialRegion.x}
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateRegion({ x: val })}
              />
              <PrecisionSlider
                label="領域の縦位置 (Y)"
                value={activeRegion.y}
                min={0}
                max={Math.max(1, frameMaxY)}
                step={1}
                defaultValue={sampleSequence.initialRegion.y}
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateRegion({ y: val })}
              />
              <PrecisionSlider
                label="領域の幅 (W)"
                value={activeRegion.width}
                min={4}
                max={Math.max(8, activeFrames[0]?.width ?? 400)}
                step={1}
                defaultValue={sampleSequence.initialRegion.width}
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateRegion({ width: val })}
              />
              <PrecisionSlider
                label="領域の高さ (H)"
                value={activeRegion.height}
                min={4}
                max={Math.max(8, activeFrames[0]?.height ?? 400)}
                step={1}
                defaultValue={sampleSequence.initialRegion.height}
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateRegion({ height: val })}
              />
            </div>

            <PrecisionSlider
              label="探索ウィンドウ半径"
              value={searchRadius}
              min={4}
              max={64}
              step={1}
              defaultValue={18}
              precision={0}
              unit="px"
              disabled={disabled}
              onChange={(val) => {
                if (val === searchRadius) return;
                pushHistory(
                  currentSettings,
                  extractMotionTrackingSettings({
                    region: activeRegion,
                    searchRadius: val,
                    matchMetric,
                    subpixelRefinement,
                    attachment: activeAttachment,
                    stabilization: activeStabConfig,
                  }),
                );
                setSearchRadius(val);
                setInternalTrackResult(null);
              }}
            />

            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {MATCH_METRIC_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  data-tracking-metric={opt.id}
                  aria-pressed={matchMetric === opt.id}
                  title={opt.description}
                  onKeyDown={preventRepeatTrackingButtonKey}
                  onClick={() =>
                    runSyncGuarded(
                      `match-metric:${opt.id}`,
                      () => {
                        if (matchMetric === opt.id) return;
                        pushHistory(
                          currentSettings,
                          extractMotionTrackingSettings({
                            region: activeRegion,
                            searchRadius,
                            matchMetric: opt.id,
                            subpixelRefinement,
                            attachment: activeAttachment,
                            stabilization: activeStabConfig,
                          }),
                        );
                        setMatchMetric(opt.id);
                        setInternalTrackResult(null);
                      },
                      "評価方式の変更に失敗しました。",
                    )
                  }
                  className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                    matchMetric === opt.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}

              <button
                type="button"
                disabled={disabled}
                data-testid="tracking-subpixel-toggle"
                aria-pressed={subpixelRefinement}
                onKeyDown={preventRepeatTrackingButtonKey}
                onClick={() =>
                  runSyncGuarded(
                    "subpixel-toggle",
                    () => {
                      const nextSub = !subpixelRefinement;
                      pushHistory(
                        currentSettings,
                        extractMotionTrackingSettings({
                          region: activeRegion,
                          searchRadius,
                          matchMetric,
                          subpixelRefinement: nextSub,
                          attachment: activeAttachment,
                          stabilization: activeStabConfig,
                        }),
                      );
                      setSubpixelRefinement(nextSub);
                      setInternalTrackResult(null);
                    },
                    "サブピクセル補間の切り替えに失敗しました。",
                  )
                }
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                  subpixelRefinement
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                }`}
              >
                サブピクセル補間
              </button>
            </div>
          </div>

          {/* Real-Video Backend Motion Track Analysis CTA */}
          {onAnalyzeRealMotionTrack ? (
            <button
              type="button"
              disabled={disabled || analyzing || asyncBusyKeys.has("analyze-track")}
              data-testid="tracking-analyze-real-button"
              onKeyDown={preventRepeatTrackingButtonKey}
              onClick={() => {
                void runAsyncGuarded(
                  "analyze-track",
                  () =>
                    onAnalyzeRealMotionTrack({
                      region: activeRegion,
                      searchRadius,
                      attachment: activeAttachment,
                    }),
                  "実映像からの被写体追従解析に失敗しました。",
                );
              }}
              className="flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 py-1.5 text-[10px] font-semibold text-[var(--text-primary)] transition-colors enabled:hover:bg-[var(--bg-active)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Crosshair className="h-3 w-3 shrink-0" strokeWidth={2} />
              <span>
                {analyzing || asyncBusyKeys.has("analyze-track")
                  ? "実映像を解析中..."
                  : "実映像から被写体追従を解析"}
              </span>
            </button>
          ) : null}

          {/* Track Transport Buttons (Backward / Bidirectional / Forward) */}
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="tracking-run-backward"
              onKeyDown={preventRepeatTrackingButtonKey}
              onClick={() => handleRunTrack("backward")}
              className="flex min-w-0 flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors enabled:hover:border-[var(--accent-focus)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <SkipBack
                className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]"
                strokeWidth={2}
              />
              逆方向追跡
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="tracking-run-bidirectional"
              onKeyDown={preventRepeatTrackingButtonKey}
              onClick={() => handleRunTrack("bidirectional")}
              className="flex min-w-0 flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors enabled:hover:border-[var(--accent-focus)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ArrowLeftRight
                className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]"
                strokeWidth={2}
              />
              双方向追跡
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="tracking-run-forward"
              onKeyDown={preventRepeatTrackingButtonKey}
              onClick={() => handleRunTrack("forward")}
              className="flex min-w-0 flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1.5 text-[10px] font-semibold text-[var(--text-primary)] transition-colors enabled:hover:bg-[var(--bg-active)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <SkipForward
                className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]"
                strokeWidth={2}
              />
              順方向追跡
            </button>
          </div>

          {/* Follow Target Selector (Caption / Mosaic-Blur / Sticker-Image) */}
          <div
            data-testid="tracking-follow-target-section"
            className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
          >
            <div className="flex flex-col gap-0.5">
              <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                追従対象
              </span>
              <p className="m-0 text-[10px] leading-snug text-[var(--text-secondary)]">
                {FOLLOW_TARGET_DEFAULTS[activeAttachment.targetKind].description}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-1">
              {FOLLOW_TARGET_OPTIONS.map((opt) => {
                const selected = activeAttachment.targetKind === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-follow-target={opt.id}
                    aria-pressed={selected}
                    title={opt.label}
                    onKeyDown={preventRepeatTrackingButtonKey}
                    onClick={() => handleSelectFollowTarget(opt.id)}
                    className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {renderFollowTargetIcon(opt.id)}
                    <span>{opt.shortLabel}</span>
                  </button>
                );
              })}
            </div>

            {activeAttachment.targetKind !== "mosaic_blur" &&
            availableTargetClips &&
            availableTargetClips.length > 0 ? (
              <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>追従させるオーバーレイクリップ</span>
                <select
                  data-testid="tracking-target-clip-select"
                  aria-label="追従させるオーバーレイクリップ"
                  disabled={disabled}
                  value={activeAttachment.targetClipId ?? ""}
                  onChange={(e) =>
                    updateAttachment({
                      targetClipId: e.target.value ? e.target.value : null,
                    })
                  }
                  className="h-[26px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <option value="">（なし / キーフレーム焼き付けのみ）</option>
                  {availableTargetClips.map((item) => (
                    <option key={item.id} value={item.id}>
                      [{item.trackId.toUpperCase()}] {item.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <div className="flex flex-col gap-0.5">
              <PrecisionSlider
                label="横オフセット (X)"
                value={activeAttachment.offsetX}
                min={-300}
                max={300}
                step={1}
                defaultValue={FOLLOW_TARGET_DEFAULTS[activeAttachment.targetKind].defaultOffsetX}
                bipolar
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateAttachment({ offsetX: val })}
              />
              <PrecisionSlider
                label="縦オフセット (Y)"
                value={activeAttachment.offsetY}
                min={-300}
                max={300}
                step={1}
                defaultValue={FOLLOW_TARGET_DEFAULTS[activeAttachment.targetKind].defaultOffsetY}
                bipolar
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateAttachment({ offsetY: val })}
              />
            </div>

            {activeAttachment.targetKind === "mosaic_blur" ? (
              <div className="flex flex-col gap-0.5">
                <PrecisionSlider
                  label="モザイク粒度"
                  value={activeAttachment.mosaicBlockPx}
                  min={4}
                  max={48}
                  step={1}
                  defaultValue={12}
                  precision={0}
                  unit="px"
                  disabled={disabled}
                  onChange={(val) => updateAttachment({ mosaicBlockPx: val })}
                />
                <PrecisionSlider
                  label="マスク余白倍率"
                  value={activeAttachment.scaleMultiplier}
                  min={0.5}
                  max={2.5}
                  step={0.05}
                  defaultValue={1.15}
                  precision={2}
                  unit="x"
                  disabled={disabled}
                  onChange={(val) => updateAttachment({ scaleMultiplier: val })}
                />
              </div>
            ) : null}
          </div>

          {/* Partial-Interval Manual Override Section (Non-destructive over base auto-track) */}
          <div
            data-testid="tracking-manual-overrides-section"
            className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                <SlidersHorizontal
                  className="h-3 w-3 shrink-0 text-[var(--accent-focus)]"
                  strokeWidth={1.75}
                />
                部分区間の手動補正
              </span>
              <span
                data-testid="tracking-override-count-badge"
                className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-timecode text-[10px] text-[var(--text-secondary)]"
              >
                {activeManualOverrides.filter((ov) => ov.enabled).length} /{" "}
                {activeManualOverrides.length} 区間有効
              </span>
            </div>
            <p className="m-0 text-[10px] leading-snug text-[var(--text-secondary)]">
              自動追跡の元軌跡を保ったまま、隠れて外れた区間だけ位置補正を重ねます。補正を解除すれば再追跡なしで元に戻ります。
            </p>

            {/* Draft interval builder */}
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>開始時刻 (ms)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  disabled={disabled}
                  data-testid="tracking-override-start-input"
                  aria-invalid={draftStartError !== null}
                  value={draftOverrideStartText}
                  onFocus={() => {
                    if (draftStartError === null) {
                      const parsed = parseStrictOverrideTimeMs(
                        draftOverrideStartText,
                        trackDurationMs,
                      );
                      if (parsed.ok) {
                        draftStartOriginRef.current = parsed.value;
                      }
                    }
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e)) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.repeat) return;
                      const originVal = draftStartOriginRef.current;
                      setDraftOverrideStartMs(originVal);
                      setDraftOverrideStartText(String(originVal));
                      setDraftStartError(null);
                      skipNextStartBlurRef.current = true;
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={() => {
                    if (skipNextStartBlurRef.current) {
                      skipNextStartBlurRef.current = false;
                      return;
                    }
                    const parsed = parseStrictOverrideTimeMs(
                      draftOverrideStartText,
                      trackDurationMs,
                    );
                    if (!parsed.ok) {
                      const fallback = draftStartOriginRef.current;
                      setDraftOverrideStartMs(fallback);
                      setDraftOverrideStartText(String(fallback));
                      setDraftStartError(null);
                      return;
                    }
                    setDraftOverrideStartMs(parsed.value);
                    draftStartOriginRef.current = parsed.value;
                    setDraftOverrideStartText(String(parsed.value));
                    setDraftStartError(null);
                  }}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setDraftOverrideStartText(raw);
                    const parsed = parseStrictOverrideTimeMs(raw, trackDurationMs);
                    if (!parsed.ok) {
                      setDraftStartError(parsed.message);
                      return;
                    }
                    setDraftOverrideStartMs(parsed.value);
                    const endParsed = parseStrictOverrideTimeMs(
                      draftOverrideEndText,
                      trackDurationMs,
                    );
                    if (endParsed.ok && parsed.value > endParsed.value) {
                      setDraftStartError("開始時刻は終了時刻以下で指定してください。");
                      return;
                    }
                    setDraftStartError(null);
                  }}
                  className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-panel)] px-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    draftStartError
                      ? "border-[var(--status-danger)]"
                      : "border-[var(--border-default)]"
                  }`}
                />
                {draftStartError ? (
                  <span
                    role="alert"
                    data-testid="tracking-override-start-error"
                    className="text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {draftStartError}
                  </span>
                ) : null}
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>終了時刻 (ms)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  disabled={disabled}
                  data-testid="tracking-override-end-input"
                  aria-invalid={draftEndError !== null}
                  value={draftOverrideEndText}
                  onFocus={() => {
                    if (draftEndError === null) {
                      const parsed = parseStrictOverrideTimeMs(
                        draftOverrideEndText,
                        trackDurationMs,
                      );
                      if (parsed.ok) {
                        draftEndOriginRef.current = parsed.value;
                      }
                    }
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e)) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.repeat) return;
                      const originVal = draftEndOriginRef.current;
                      setDraftOverrideEndMs(originVal);
                      setDraftOverrideEndText(String(originVal));
                      setDraftEndError(null);
                      skipNextEndBlurRef.current = true;
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={() => {
                    if (skipNextEndBlurRef.current) {
                      skipNextEndBlurRef.current = false;
                      return;
                    }
                    const parsed = parseStrictOverrideTimeMs(draftOverrideEndText, trackDurationMs);
                    if (!parsed.ok) {
                      const fallback = draftEndOriginRef.current;
                      setDraftOverrideEndMs(fallback);
                      setDraftOverrideEndText(String(fallback));
                      setDraftEndError(null);
                      return;
                    }
                    setDraftOverrideEndMs(parsed.value);
                    draftEndOriginRef.current = parsed.value;
                    setDraftOverrideEndText(String(parsed.value));
                    setDraftEndError(null);
                  }}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setDraftOverrideEndText(raw);
                    const parsed = parseStrictOverrideTimeMs(raw, trackDurationMs);
                    if (!parsed.ok) {
                      setDraftEndError(parsed.message);
                      return;
                    }
                    setDraftEndError(null);
                    setDraftOverrideEndMs(parsed.value);
                    const startParsed = parseStrictOverrideTimeMs(
                      draftOverrideStartText,
                      trackDurationMs,
                    );
                    if (
                      startParsed.ok &&
                      startParsed.value <= parsed.value &&
                      draftStartError === "開始時刻は終了時刻以下で指定してください。"
                    ) {
                      setDraftStartError(null);
                    }
                  }}
                  className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-panel)] px-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    draftEndError
                      ? "border-[var(--status-danger)]"
                      : "border-[var(--border-default)]"
                  }`}
                />
                {draftEndError ? (
                  <span
                    role="alert"
                    data-testid="tracking-override-end-error"
                    className="text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {draftEndError}
                  </span>
                ) : null}
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={disabled}
                data-override-mode="relative_offset"
                aria-pressed={draftOverrideMode === "relative_offset"}
                onKeyDown={preventRepeatTrackingButtonKey}
                onClick={() =>
                  runSyncGuarded(
                    "override-mode:relative_offset",
                    () => setDraftOverrideMode("relative_offset"),
                    "補正方式の切り替えに失敗しました。",
                  )
                }
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  draftOverrideMode === "relative_offset"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                相対オフセット
              </button>
              <button
                type="button"
                disabled={disabled}
                data-override-mode="absolute_offset"
                aria-pressed={draftOverrideMode === "absolute_offset"}
                onKeyDown={preventRepeatTrackingButtonKey}
                onClick={() =>
                  runSyncGuarded(
                    "override-mode:absolute_offset",
                    () => setDraftOverrideMode("absolute_offset"),
                    "補正方式の切り替えに失敗しました。",
                  )
                }
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  draftOverrideMode === "absolute_offset"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                絶対変位指定
              </button>
            </div>

            <div className="flex flex-col gap-0.5">
              <PrecisionSlider
                label="区間補正 X"
                value={draftOverrideOffsetX}
                min={-400}
                max={400}
                step={1}
                defaultValue={0}
                bipolar
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => setDraftOverrideOffsetX(val)}
              />
              <PrecisionSlider
                label="区間補正 Y"
                value={draftOverrideOffsetY}
                min={-400}
                max={400}
                step={1}
                defaultValue={0}
                bipolar
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => setDraftOverrideOffsetY(val)}
              />
              <PrecisionSlider
                label="境界フェザー"
                value={draftOverrideFeatherMs}
                min={0}
                max={500}
                step={10}
                defaultValue={0}
                precision={0}
                unit="ms"
                disabled={disabled}
                onChange={(val) => setDraftOverrideFeatherMs(val)}
              />
            </div>

            <button
              type="button"
              disabled={disabled}
              data-testid="tracking-add-override-button"
              onKeyDown={preventRepeatTrackingButtonKey}
              onClick={handleAddManualOverride}
              className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--accent-focus)]/25 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Plus className="h-3 w-3 shrink-0" strokeWidth={2} />
              <span>この区間の手動補正を追加</span>
            </button>

            {activeManualOverrides.length > 0 ? (
              <div data-testid="tracking-override-list" className="flex flex-col gap-1.5 pt-0.5">
                {activeManualOverrides.map((ov) => (
                  <div
                    key={ov.id}
                    data-override-id={ov.id}
                    className={`flex flex-col gap-1 rounded-[2px] border p-1.5 ${
                      ov.enabled
                        ? "border-[var(--accent-focus)]/60 bg-[var(--bg-surface)]"
                        : "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-timecode text-[10px] font-medium text-[var(--text-primary)]">
                        {(ov.startMs / 1000).toFixed(2)}s–{(ov.endMs / 1000).toFixed(2)}s ·{" "}
                        {ov.mode === "absolute_offset" ? "絶対" : "相対"}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={disabled}
                          data-testid={`tracking-override-toggle-${ov.id}`}
                          aria-pressed={ov.enabled}
                          title={ov.enabled ? "この補正区間を一時無効化" : "この補正区間を有効化"}
                          onKeyDown={preventRepeatTrackingButtonKey}
                          onClick={() =>
                            handleUpdateManualOverride(ov.id, { enabled: !ov.enabled })
                          }
                          className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex h-5 items-center gap-0.5 rounded-[2px] border px-1 text-[10px] font-medium ${
                            ov.enabled
                              ? "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
                              : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {ov.enabled ? (
                            <Eye className="h-2.5 w-2.5" strokeWidth={2} />
                          ) : (
                            <EyeOff className="h-2.5 w-2.5" strokeWidth={2} />
                          )}
                          <span>{ov.enabled ? "ON" : "OFF"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          data-testid={`tracking-override-delete-${ov.id}`}
                          aria-label={`手動補正区間 ${(ov.startMs / 1000).toFixed(2)}秒〜${(ov.endMs / 1000).toFixed(2)}秒 を削除`}
                          onKeyDown={preventRepeatTrackingButtonKey}
                          onClick={() => handleRemoveManualOverride(ov.id)}
                          className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] enabled:hover:bg-[var(--btn-danger-bg)] enabled:hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Trash2 className="h-2.5 w-2.5" strokeWidth={2} />
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <PrecisionSlider
                        label="補正 X"
                        value={ov.offsetX}
                        min={-400}
                        max={400}
                        step={1}
                        defaultValue={0}
                        bipolar
                        precision={0}
                        unit="px"
                        disabled={disabled || !ov.enabled}
                        onChange={(val) => handleUpdateManualOverride(ov.id, { offsetX: val })}
                      />
                      <PrecisionSlider
                        label="補正 Y"
                        value={ov.offsetY}
                        min={-400}
                        max={400}
                        step={1}
                        defaultValue={0}
                        bipolar
                        precision={0}
                        unit="px"
                        disabled={disabled || !ov.enabled}
                        onChange={(val) => handleUpdateManualOverride(ov.id, { offsetY: val })}
                      />
                    </div>
                  </div>
                ))}

                <button
                  type="button"
                  disabled={disabled}
                  data-testid="tracking-clear-overrides-button"
                  onKeyDown={preventRepeatTrackingButtonKey}
                  onClick={handleClearManualOverrides}
                  className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <RotateCcw className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  <span>補正をすべて解除（元の追跡軌跡へ戻す）</span>
                </button>
              </div>
            ) : null}
          </div>

          {/* Confidence Graph SVG */}
          <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px]">
              <span className="whitespace-nowrap font-medium text-[var(--text-secondary)]">
                トラッキング信頼度グラフ
              </span>
              <span className="whitespace-nowrap font-timecode text-[10px] text-[var(--status-ok)]">
                平均 {(trackResult.averageConfidence * 100).toFixed(1)}% ·{" "}
                {trackResult.points.length}F
              </span>
            </div>

            <svg
              data-testid="tracking-confidence-graph"
              viewBox="0 0 240 74"
              role="img"
              aria-label="フレーム別トラッキング信頼度グラフ"
              className="h-[74px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
            >
              {/* Grid lines (100%, 50%, 35% threshold) */}
              <line x1="10" y1="8" x2="230" y2="8" stroke="var(--border-default)" strokeWidth="1" />
              <line
                x1="10"
                y1="37"
                x2="230"
                y2="37"
                stroke="var(--border-default)"
                strokeWidth="1"
              />
              <line
                x1="10"
                y1="45.7"
                x2="230"
                y2="45.7"
                stroke="var(--status-warn)"
                strokeDasharray="3 3"
                strokeWidth="1"
                opacity="0.8"
              />
              <line
                x1="10"
                y1="66"
                x2="230"
                y2="66"
                stroke="var(--border-default)"
                strokeWidth="1"
              />

              {overrideBands.map((band) => (
                <rect
                  key={band.id}
                  data-testid="tracking-override-band"
                  x={band.x}
                  y={8}
                  width={band.width}
                  height={58}
                  fill="var(--accent-tint)"
                  stroke="var(--accent-focus)"
                  strokeWidth="0.75"
                />
              ))}

              {confidenceGraph.areaPath ? (
                <path d={confidenceGraph.areaPath} fill="var(--tone-emerald-bg)" />
              ) : null}
              {confidenceGraph.linePath ? (
                <path
                  d={confidenceGraph.linePath}
                  fill="none"
                  stroke="var(--status-ok)"
                  strokeWidth="1.75"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ) : null}

              {confidenceGraph.points.map((pt) => (
                <circle
                  key={pt.frameIndex}
                  cx={pt.x}
                  cy={pt.y}
                  r={pt.lost ? 3 : 2}
                  fill={pt.lost ? "var(--status-danger)" : "var(--status-ok)"}
                />
              ))}
            </svg>

            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-[var(--text-secondary)] font-timecode">
              <span className="whitespace-nowrap">
                累積移動: ΔX {lastTrackPoint ? lastTrackPoint.dx.toFixed(1) : "0.0"}px / ΔY{" "}
                {lastTrackPoint ? lastTrackPoint.dy.toFixed(1) : "0.0"}px
              </span>
              <span className="whitespace-nowrap">ロスト: {trackResult.lostFrameCount}F</span>
            </div>
          </div>

          {/* Bake to Timeline Keyframes CTA */}
          <button
            type="button"
            disabled={disabled || trackResult.points.length === 0}
            data-testid="tracking-bake-keyframes-button"
            onKeyDown={preventRepeatTrackingButtonKey}
            onClick={handleBakeKeyframes}
            className="flex items-center justify-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <KeyRound className="h-3.5 w-3.5" strokeWidth={2} />
            <span>キーフレームへ焼き付け</span>
            {lastBakedCount !== null ? (
              <span
                data-testid="tracking-baked-badge"
                className="ml-1 inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]"
              >
                <CheckCircle2 className="h-2.5 w-2.5 text-[var(--status-ok)]" strokeWidth={2} />
                {lastBakedCount}KF 適用済
              </span>
            ) : null}
          </button>

          {/* Collapsible Planar 4-Point Corner Pin & Screen Replacement Studio */}
          <PlanarCornerPinDisclosure
            projectId={projectId}
            clipId={clipId}
            scopeKey={scopeKey}
            disabled={disabled}
          />
        </div>
      ) : (
        <div data-testid="stabilization-tab-content" className="flex flex-col gap-2.5">
          {/* Real-Video Backend Stabilization Analysis CTA */}
          {onAnalyzeRealStabilization ? (
            <button
              type="button"
              disabled={disabled || analyzing || asyncBusyKeys.has("analyze-stab")}
              data-testid="stab-analyze-real-button"
              onKeyDown={preventRepeatTrackingButtonKey}
              onClick={() => {
                void runAsyncGuarded(
                  "analyze-stab",
                  () => onAnalyzeRealStabilization(activeStabConfig),
                  "実映像の手ブレ補正解析に失敗しました。",
                );
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Activity className="h-3.5 w-3.5" strokeWidth={2} />
              <span>
                {analyzing || asyncBusyKeys.has("analyze-stab")
                  ? "実映像を解析中..."
                  : "実映像を解析して手ブレ補正"}
              </span>
            </button>
          ) : null}
          {/* Stabilization Mode Selector (Perspective / Translation / Camera Lock) */}
          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-medium text-[var(--text-secondary)]">補正モード</span>
            <div className="grid grid-cols-3 gap-1">
              {STABILIZATION_MODE_OPTIONS.map((opt) => {
                const selected = activeStabConfig.mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-stab-mode={opt.id}
                    aria-pressed={selected}
                    title={opt.description}
                    onKeyDown={preventRepeatTrackingButtonKey}
                    onClick={() =>
                      runSyncGuarded(
                        `stab-mode:${opt.id}`,
                        () =>
                          updateStabilization(
                            {
                              mode: opt.id,
                              cameraLock: opt.id === "camera_lock",
                            },
                            true,
                          ),
                        "補正モードの切り替えに失敗しました。",
                      )
                    }
                    className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
          {/* Smoothing Controls & Auto-Crop Toggles */}
          <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                平滑化アルゴリズム
              </span>
              <div className="flex items-center gap-1">
                {KERNEL_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-stab-kernel={opt.id}
                    aria-pressed={activeStabConfig.smoothingKernel === opt.id}
                    onKeyDown={preventRepeatTrackingButtonKey}
                    onClick={() =>
                      runSyncGuarded(
                        `stab-kernel:${opt.id}`,
                        () => updateStabilization({ smoothingKernel: opt.id }, true),
                        "平滑化アルゴリズムの切り替えに失敗しました。",
                      )
                    }
                    className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                      activeStabConfig.smoothingKernel === opt.id
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <PrecisionSlider
              label="平滑化強度"
              value={activeStabConfig.strength}
              min={0}
              max={100}
              step={1}
              defaultValue={65}
              precision={0}
              unit="%"
              disabled={disabled}
              onChange={(val) => updateStabilization({ strength: val })}
              onCommit={(val) => updateStabilization({ strength: val }, true)}
            />

            <PrecisionSlider
              label="自動拡大ズーム上限"
              value={activeStabConfig.maxZoom}
              min={1.0}
              max={2.0}
              step={0.01}
              defaultValue={1.25}
              precision={2}
              unit="x"
              disabled={disabled}
              onChange={(val) => updateStabilization({ maxZoom: val })}
              onCommit={(val) => updateStabilization({ maxZoom: val }, true)}
            />

            <div className="grid grid-cols-2 gap-1.5 pt-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="stab-camera-lock-toggle"
                aria-pressed={activeStabConfig.cameraLock}
                onKeyDown={preventRepeatTrackingButtonKey}
                onClick={() =>
                  runSyncGuarded(
                    "stab-camera-lock-toggle",
                    () =>
                      updateStabilization(
                        {
                          cameraLock: !activeStabConfig.cameraLock,
                          mode: !activeStabConfig.cameraLock
                            ? "camera_lock"
                            : activeStabConfig.mode === "camera_lock"
                              ? "perspective"
                              : activeStabConfig.mode,
                        },
                        true,
                      ),
                    "カメラロックの切り替えに失敗しました。",
                  )
                }
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  activeStabConfig.cameraLock
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Lock className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                カメラロック
              </button>

              <button
                type="button"
                disabled={disabled}
                data-testid="stab-auto-crop-toggle"
                aria-pressed={activeStabConfig.autoCrop}
                onKeyDown={preventRepeatTrackingButtonKey}
                onClick={() =>
                  runSyncGuarded(
                    "stab-auto-crop-toggle",
                    () => updateStabilization({ autoCrop: !activeStabConfig.autoCrop }, true),
                    "黒縁自動クロップの切り替えに失敗しました。",
                  )
                }
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  activeStabConfig.autoCrop
                    ? "border-[var(--status-ok)] bg-[var(--tone-emerald-bg)] text-[var(--status-ok)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Crop className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                黒縁自動クロップ
              </button>
            </div>
          </div>
          {/* Stabilization Reduction Preview Graph SVG */}
          <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
              <span className="whitespace-nowrap font-medium text-[var(--text-secondary)]">
                ブレ低減プレビューグラフ
              </span>
              <div className="flex items-center gap-2 text-[10px] font-semibold">
                <span className="flex items-center gap-1 whitespace-nowrap text-[var(--tone-amber-fg)]">
                  <span className="inline-block h-0.5 w-2.5 bg-[var(--tone-amber-fg)]" />
                  補正前
                </span>
                <span className="flex items-center gap-1 whitespace-nowrap text-[var(--tone-blue-fg)]">
                  <span className="inline-block h-0.5 w-2.5 bg-[var(--tone-blue-fg)]" />
                  補正後
                </span>
              </div>
            </div>

            <svg
              data-testid="stab-preview-graph"
              viewBox="0 0 240 82"
              role="img"
              aria-label="手ブレ補正前後の軌跡比較グラフ"
              className="h-[82px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
            >
              <line
                x1="10"
                y1={stabilizationGraph.zeroY}
                x2="230"
                y2={stabilizationGraph.zeroY}
                stroke="var(--border-default)"
                strokeWidth="1"
              />
              {stabilizationGraph.rawPath ? (
                <path
                  d={stabilizationGraph.rawPath}
                  fill="none"
                  stroke="var(--tone-amber-fg)"
                  strokeWidth="1.25"
                  strokeDasharray="3 2"
                  opacity="0.9"
                />
              ) : null}
              {stabilizationGraph.smoothPath ? (
                <path
                  d={stabilizationGraph.smoothPath}
                  fill="none"
                  stroke="var(--tone-blue-fg)"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ) : null}
            </svg>

            {/* Telemetry Metrics */}
            <div
              data-testid="stab-metrics-summary"
              className="grid grid-cols-3 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-center"
            >
              <div className="flex flex-col">
                <span className="text-[10px] text-[var(--text-secondary)]">変位分散低減</span>
                <span className="font-timecode text-[11px] font-semibold text-[var(--status-ok)]">
                  -{stabilizationResult.varianceReductionPercent.toFixed(1)}%
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[10px] text-[var(--text-secondary)]">必要ズーム</span>
                <span className="font-timecode inline-flex items-center justify-center gap-0.5 text-[11px] font-semibold text-[var(--text-primary)]">
                  <ZoomIn className="h-2.5 w-2.5 text-[var(--accent-focus)]" strokeWidth={2} />
                  {stabilizationResult.requiredZoom.toFixed(2)}x
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[10px] text-[var(--text-secondary)]">適用ズーム</span>
                <span className="font-timecode text-[11px] font-semibold text-[var(--accent-focus)]">
                  {stabilizationResult.appliedZoom.toFixed(2)}x
                </span>
              </div>
            </div>
          </div>
          {/* FFmpeg vidstab Filter Preview */}
          <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
            <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
              FFmpeg vidstab フィルタ式
            </span>
            <code
              data-testid="stab-ffmpeg-filter"
              className="block break-all rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 font-timecode text-[10px] text-[var(--text-primary)]"
            >
              {stabilizationResult.ffmpegFilterChain}
            </code>
          </div>
        </div>
      )}
    </section>
  );
}
