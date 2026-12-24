import {
  ArrowLeftRight,
  BookmarkPlus,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Gauge,
  Music,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Snowflake,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createStudioDragSessionController,
  isImeComposingStudioKey,
  isPrimaryPointerEvent,
  type StudioDragSessionController,
} from "../../app/studioCanvasPointerGuards";
import { MotionCurveSpringStudioPanel } from "./MotionCurveSpringStudioPanel";
import { OpticalFlowRetimePanel } from "./OpticalFlowRetimePanel";
import {
  addSpeedPointAtTime,
  applySpeedRampPreset,
  clampFreezeHoldMs,
  clampSourceTimeMs,
  clampSpeed,
  computeRetimedDurationMs,
  createDefaultSpeedRampConfig,
  DEFAULT_FREEZE_HOLD_MS,
  evaluateSpeedAtSourceTime,
  FRAME_INTERPOLATION_OPTIONS,
  type FrameInterpolationMode,
  formatDurationSeconds,
  formatSpeedMultiplier,
  generateSpeedRampCurveSvgPath,
  insertFreezeFrame,
  MAX_FREEZE_HOLD_MS,
  MAX_SPEED_MULTIPLIER,
  MIN_FREEZE_HOLD_MS,
  MIN_SPEED_MULTIPLIER,
  mapSourceTimeToOutputTime,
  normalizeSpeedRampConfig,
  removeFreezeSegment,
  removeSpeedPoint,
  SPEED_EASE_OPTIONS,
  SPEED_RAMP_PRESETS,
  type SpeedEaseMode,
  type SpeedPoint,
  type SpeedRampConfig,
  type SpeedRampPresetId,
  speedRampPointToSvg,
  svgPointToSpeedRamp,
  updateFreezeSegment,
  updateSpeedPoint,
} from "./speedRampCurve";
import {
  captureSpeedRampAbSlot,
  compareSpeedRampConfigs,
  deleteSpeedRampPreset,
  exportSpeedRampCsv,
  exportSpeedRampJson,
  exportSpeedRampMarkdown,
  formatDurationDeltaMs,
  getInterpolationLabel,
  importSpeedRampJson,
  loadSpeedRampPresets,
  MAX_SPEED_RAMP_MEMO_LENGTH,
  MAX_SPEED_RAMP_NAME_LENGTH,
  persistSpeedRampPresets,
  SPEED_RAMP_CONFLICT_OPTIONS,
  type SpeedRampAbSlot,
  type SpeedRampConflictPolicy,
  type SpeedRampPresetRecord,
  saveSpeedRampPreset,
  scaleSpeedRampConfigToDuration,
  sortAndFilterSpeedRampPresets,
  toggleSpeedRampPresetFavorite,
} from "./speedRampPresetStore";

export interface SpeedRampPanelProps {
  readonly projectId?: string;
  readonly clipId: string;
  readonly sourceDurationMs: number;
  readonly playheadOffsetMs: number;
  readonly config: SpeedRampConfig;
  readonly onChange: (next: SpeedRampConfig) => void;
  readonly onApply?: (clipId: string, config: SpeedRampConfig, retimedDurationMs: number) => void;
  readonly onSeekOffsetMs?: (sourceTimeMs: number) => void;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
  readonly hasClipboard?: boolean;
  readonly isSameClipboardSource?: boolean;
  readonly opsStatusMessage?: string | null;
  readonly onUndo?: () => void;
  readonly onRedo?: () => void;
  readonly onCopyConfig?: () => void;
  readonly onPasteConfig?: () => void;
  readonly disabled?: boolean;
}

export interface SpeedRampPanelActions {
  readonly selectPreset: (presetId: SpeedRampPresetId) => SpeedRampConfig;
  readonly reset: () => SpeedRampConfig;
  readonly addPointAtPlayhead: (speed?: number, ease?: SpeedEaseMode) => SpeedPoint;
  readonly updatePoint: (
    pointId: string,
    patch: Partial<Pick<SpeedPoint, "sourceTimeMs" | "speed" | "ease">>,
  ) => SpeedRampConfig;
  readonly removePoint: (pointId: string) => SpeedRampConfig;
  readonly insertFreezeAtPlayhead: (holdDurationMs: number) => SpeedRampConfig;
  readonly updateFreeze: (
    freezeId: string,
    patch: Partial<{ sourceTimeMs: number; holdDurationMs: number }>,
  ) => SpeedRampConfig;
  readonly removeFreeze: (freezeId: string) => SpeedRampConfig;
  readonly toggleReverse: () => SpeedRampConfig;
  readonly togglePreservePitch: () => SpeedRampConfig;
  readonly setInterpolation: (mode: FrameInterpolationMode) => SpeedRampConfig;
  readonly apply: () => number;
}

/**
 * Cohesive UI command dispatcher shared by SpeedRampPanel event handlers and scenario tests.
 */
export function createSpeedRampPanelActions(params: {
  readonly clipId: string;
  readonly sourceDurationMs: number;
  readonly playheadOffsetMs: number;
  readonly config: SpeedRampConfig;
  readonly onChange: (next: SpeedRampConfig) => void;
  readonly onApply?: (clipId: string, config: SpeedRampConfig, retimedDurationMs: number) => void;
}): SpeedRampPanelActions {
  const { clipId, sourceDurationMs, playheadOffsetMs, config, onChange, onApply } = params;

  return {
    selectPreset(presetId) {
      const next = applySpeedRampPreset(presetId, sourceDurationMs);
      onChange(next);
      return next;
    },
    reset() {
      const next = createDefaultSpeedRampConfig();
      onChange(next);
      return next;
    },
    addPointAtPlayhead(speed, ease = "smooth") {
      const { config: next, addedPoint } = addSpeedPointAtTime(
        config,
        playheadOffsetMs,
        sourceDurationMs,
        speed,
        ease,
      );
      onChange(next);
      return addedPoint;
    },
    updatePoint(pointId, patch) {
      const target = config.points.find((pt) => pt.id === pointId);
      if (!target) return config;
      const sanitizedPatch: {
        sourceTimeMs?: number;
        speed?: number;
        ease?: SpeedEaseMode;
      } = {};
      if (patch.sourceTimeMs !== undefined && Number.isFinite(patch.sourceTimeMs)) {
        sanitizedPatch.sourceTimeMs = patch.sourceTimeMs;
      }
      if (patch.speed !== undefined && Number.isFinite(patch.speed)) {
        sanitizedPatch.speed = patch.speed;
      }
      if (patch.ease !== undefined) {
        sanitizedPatch.ease = patch.ease;
      }
      const next = updateSpeedPoint(config, pointId, sanitizedPatch, sourceDurationMs);
      const updated = next.points.find((pt) => pt.id === pointId);
      if (
        updated &&
        updated.sourceTimeMs === target.sourceTimeMs &&
        Math.abs(updated.speed - target.speed) < 1e-9 &&
        updated.ease === target.ease
      ) {
        return config;
      }
      onChange(next);
      return next;
    },
    removePoint(pointId) {
      const next = removeSpeedPoint(config, pointId);
      onChange(next);
      return next;
    },
    insertFreezeAtPlayhead(holdDurationMs) {
      const { config: next } = insertFreezeFrame(
        config,
        playheadOffsetMs,
        holdDurationMs,
        sourceDurationMs,
      );
      onChange(next);
      return next;
    },
    updateFreeze(freezeId, patch) {
      const target = config.freezes.find((fz) => fz.id === freezeId);
      if (!target) return config;
      const sanitizedPatch: Partial<{ sourceTimeMs: number; holdDurationMs: number }> = {};
      if (patch.sourceTimeMs !== undefined && Number.isFinite(patch.sourceTimeMs)) {
        sanitizedPatch.sourceTimeMs = patch.sourceTimeMs;
      }
      if (patch.holdDurationMs !== undefined && Number.isFinite(patch.holdDurationMs)) {
        sanitizedPatch.holdDurationMs = patch.holdDurationMs;
      }
      const next = updateFreezeSegment(config, freezeId, sanitizedPatch, sourceDurationMs);
      const updated = next.freezes.find((fz) => fz.id === freezeId);
      if (
        updated &&
        updated.sourceTimeMs === target.sourceTimeMs &&
        updated.holdDurationMs === target.holdDurationMs
      ) {
        return config;
      }
      onChange(next);
      return next;
    },
    removeFreeze(freezeId) {
      const next = removeFreezeSegment(config, freezeId);
      onChange(next);
      return next;
    },
    toggleReverse() {
      const next: SpeedRampConfig = {
        ...config,
        reverse: !config.reverse,
      };
      onChange(next);
      return next;
    },
    togglePreservePitch() {
      const next: SpeedRampConfig = {
        ...config,
        preservePitch: !config.preservePitch,
      };
      onChange(next);
      return next;
    },
    setInterpolation(mode) {
      if (config.interpolation === mode) return config;
      const next: SpeedRampConfig = {
        ...config,
        interpolation: mode,
      };
      onChange(next);
      return next;
    },
    apply() {
      const normalized = normalizeSpeedRampConfig(config, sourceDurationMs);
      const retimedDurationMs = computeRetimedDurationMs(normalized, sourceDurationMs);
      onApply?.(clipId, normalized, retimedDurationMs);
      return retimedDurationMs;
    },
  };
}

const SVG_WIDTH = 320;
const SVG_HEIGHT = 176;
const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";
const MAX_IMPORT_JSON_BYTES = 1_048_576;
const MAX_JSON_DEPTH = 24;
const MAX_JSON_NODES = 10_000;
const MAX_SPEED_RAMP_NAME_BYTES = MAX_SPEED_RAMP_NAME_LENGTH * 4;
const MAX_SPEED_RAMP_MEMO_BYTES = MAX_SPEED_RAMP_MEMO_LENGTH * 4;
const OBJECT_URL_REVOKE_DELAY_MS = 1_500;
const DANGEROUS_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SINGLE_LINE_JSON_FIELDS = new Set(["name", "memo", "note"]);

function hasSingleLineControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

function hasMultiLineControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function isSelectElementTarget(target: EventTarget | null): boolean {
  return Boolean(
    target && typeof target === "object" && (target as { tagName?: string }).tagName === "SELECT",
  );
}

function createKeyDeduper(): (base: string) => string {
  const counts = new Map<string, number>();
  return (base: string) => {
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return seen === 1 ? base : `${base}__${seen}`;
  };
}

function normalizeStrictNumericDraft(raw: string): string | null {
  if (hasSingleLineControlChar(raw)) return null;
  return raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/＋/g, "+")
    .replace(/[－−]/g, "-");
}

function validateStrictNumericDraft(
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
  const normalized = normalizeStrictNumericDraft(raw);
  if (normalized === null) {
    return { ok: false, message: `${label}に制御文字が含まれています。` };
  }
  if (normalized.length === 0) {
    return { ok: false, message: `${label}を入力してください（${min}〜${max}${unit}）。` };
  }
  if (normalized.includes("ー")) {
    return {
      ok: false,
      message: `${label}に長音記号「ー」は使用できません。半角数値または「-」を入力してください。`,
    };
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

function validateSingleLineField(
  raw: string,
  options: {
    readonly label: string;
    readonly maxChars: number;
    readonly maxBytes: number;
    readonly required?: boolean;
  },
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  const { label, maxChars, maxBytes, required = false } = options;
  if (hasSingleLineControlChar(raw)) {
    return { ok: false, message: `${label}に制御文字・改行は使用できません。` };
  }
  if (required && raw.trim().length === 0) {
    return { ok: false, message: `${label}を入力してください。` };
  }
  if (Array.from(raw).length > maxChars) {
    return { ok: false, message: `${label}は ${maxChars} 文字以内で入力してください。` };
  }
  if (utf8ByteLength(raw) > maxBytes) {
    return { ok: false, message: `${label}のデータ長が上限（${maxBytes} バイト）を超えています。` };
  }
  return { ok: true };
}

function validateSafeJsonInput(
  rawJson: string,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  if (!rawJson.trim()) {
    return { ok: false, message: "取り込む JSON テキストを入力欄へ貼り付けてください。" };
  }
  if (hasMultiLineControlChar(rawJson)) {
    return { ok: false, message: "JSON テキストに使用できない制御文字が含まれています。" };
  }
  if (utf8ByteLength(rawJson) > MAX_IMPORT_JSON_BYTES) {
    return { ok: false, message: "JSON データが上限サイズ（1 MiB）を超えています。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, message: "JSON の形式が正しくありません。内容を確認してください。" };
  }
  const stack: Array<{
    readonly value: unknown;
    readonly depth: number;
    readonly fieldName: string | null;
  }> = [{ value: parsed, depth: 0, fieldName: null }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodes += 1;
    if (nodes > MAX_JSON_NODES) {
      return { ok: false, message: "JSON の項目数が上限（10,000 件）を超えています。" };
    }
    if (current.depth > MAX_JSON_DEPTH) {
      return { ok: false, message: "JSON の入れ子が上限（24 階層）を超えています。" };
    }
    const { value, depth, fieldName } = current;
    if (typeof value === "number" && !Number.isFinite(value)) {
      return { ok: false, message: "JSON 内に非有限の数値が含まれています。" };
    }
    if (
      typeof value === "string" &&
      fieldName !== null &&
      SINGLE_LINE_JSON_FIELDS.has(fieldName) &&
      hasSingleLineControlChar(value)
    ) {
      return {
        ok: false,
        message: `JSON の「${fieldName}」項目に制御文字・改行は使用できません。`,
      };
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        stack.push({ value: value[i], depth: depth + 1, fieldName: null });
      }
      continue;
    }
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        if (DANGEROUS_JSON_KEYS.has(key)) {
          return { ok: false, message: "JSON に安全でないキー名が含まれています。" };
        }
        if (hasSingleLineControlChar(key)) {
          return { ok: false, message: "JSON のキー名に制御文字・改行は使用できません。" };
        }
        stack.push({ value: record[key], depth: depth + 1, fieldName: key });
      }
    }
  }
  return { ok: true };
}

type SpeedRampInvalidField =
  | "presetName"
  | "presetMemo"
  | "presetSearch"
  | "shareText"
  | "freezeHold"
  | `pointSpeed:${string}`
  | `freezeRow:${string}`;

function DraftNumericInput({
  id,
  testId,
  ariaLabel,
  resetKey,
  resetToken = 0,
  value,
  step,
  disabled,
  invalid = false,
  validate,
  onInvalid,
  onClearInvalid,
  onCommit,
  className,
}: {
  readonly id?: string;
  readonly testId?: string;
  readonly ariaLabel?: string;
  readonly resetKey?: string;
  readonly resetToken?: number;
  readonly value: number;
  readonly step: number;
  readonly disabled: boolean;
  readonly invalid?: boolean;
  readonly validate: (
    raw: string,
  ) =>
    | { readonly ok: true; readonly value: number }
    | { readonly ok: false; readonly message: string };
  readonly onInvalid?: (message: string) => void;
  readonly onClearInvalid?: () => void;
  readonly onCommit: (next: number) => void;
  readonly className: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const cancelRef = useRef(false);
  const settledRef = useRef(false);
  const prevResetKeyRef = useRef(resetKey);
  const prevResetTokenRef = useRef(resetToken);

  const updateDraft = (next: string | null) => {
    draftRef.current = next;
    setDraft(next);
  };

  useEffect(() => {
    const keyChanged = prevResetKeyRef.current !== resetKey;
    const tokenChanged = prevResetTokenRef.current !== resetToken;
    prevResetKeyRef.current = resetKey;
    prevResetTokenRef.current = resetToken;
    if (disabled || keyChanged || tokenChanged) {
      draftRef.current = null;
      setDraft(null);
      cancelRef.current = false;
      settledRef.current = false;
    }
  }, [disabled, resetKey, resetToken]);

  const commitDraft = (raw: string, fromEnter: boolean, target: HTMLInputElement) => {
    if (settledRef.current || draftRef.current === null) return;
    const result = validate(raw);
    if (!result.ok) {
      onInvalid?.(result.message);
      return;
    }
    settledRef.current = true;
    onClearInvalid?.();
    updateDraft(null);
    if (Math.abs(result.value - value) > 1e-9) {
      onCommit(result.value);
    }
    if (fromEnter) {
      target.blur();
    }
  };

  return (
    <input
      id={id}
      data-testid={testId}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      type="text"
      inputMode={step < 1 ? "decimal" : "numeric"}
      disabled={disabled}
      value={draft ?? String(value)}
      onFocus={() => {
        cancelRef.current = false;
        settledRef.current = false;
        if (draftRef.current === null) {
          updateDraft(String(value));
        }
      }}
      onChange={(e) => {
        cancelRef.current = false;
        settledRef.current = false;
        if (invalid) onClearInvalid?.();
        updateDraft(e.target.value);
      }}
      onBlur={(e) => {
        if (cancelRef.current || settledRef.current || draftRef.current === null) {
          cancelRef.current = false;
          settledRef.current = false;
          updateDraft(null);
          return;
        }
        commitDraft(e.target.value, false, e.currentTarget);
      }}
      onKeyDown={(e) => {
        if (isImeComposingStudioKey(e)) return;
        if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commitDraft(e.currentTarget.value, true, e.currentTarget);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancelRef.current = true;
          settledRef.current = true;
          updateDraft(null);
          onClearInvalid?.();
          e.currentTarget.blur();
        }
      }}
      className={`${className} ${invalid ? "border-[var(--btn-danger-border)]" : ""}`}
    />
  );
}

export function SpeedRampPanel({
  projectId,
  clipId,
  sourceDurationMs,
  playheadOffsetMs,
  config,
  onChange,
  onApply,
  onSeekOffsetMs,
  canUndo = false,
  canRedo = false,
  hasClipboard = false,
  isSameClipboardSource = false,
  opsStatusMessage = null,
  onUndo,
  onRedo,
  onCopyConfig,
  onPasteConfig,
  disabled = false,
}: SpeedRampPanelProps) {
  const rawUid = useId();
  const safeUid = rawUid.replace(/[^a-zA-Z0-9_-]/g, "_");
  const freezeHatchId = `freeze-hatch-${safeUid}`;
  const freezeHoldInputId = `freeze-hold-input-${safeUid}`;
  const svgRef = useRef<SVGSVGElement>(null);
  const mountedRef = useRef(true);
  const copyInFlightRef = useRef(false);
  const clipScopeGenRef = useRef(0);
  const syncLocksRef = useRef<Set<string>>(new Set());
  const pendingObjectUrlsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const [selectedPointId, setSelectedPointId] = useState<string | null>(
    config.points[0]?.id ?? null,
  );
  const [freezeHoldMs, setFreezeHoldMs] = useState<number>(DEFAULT_FREEZE_HOLD_MS);
  const [activeDrawer, setActiveDrawer] = useState<"none" | "presets" | "share">("none");
  const [customPresets, setCustomPresets] = useState<readonly SpeedRampPresetRecord[]>(() =>
    loadSpeedRampPresets(),
  );
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetMemoInput, setPresetMemoInput] = useState("");
  const [presetSearch, setPresetSearch] = useState("");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [slotA, setSlotA] = useState<SpeedRampAbSlot | null>(null);
  const [slotB, setSlotB] = useState<SpeedRampAbSlot | null>(null);
  const [conflictPolicy, setConflictPolicy] = useState<SpeedRampConflictPolicy>("skip");
  const [shareText, setShareText] = useState("");
  const [shareFormat, setShareFormat] = useState<"md" | "csv" | "json">("json");
  const [invalidFields, setInvalidFields] = useState<ReadonlySet<SpeedRampInvalidField>>(
    () => new Set(),
  );
  const [numericResetToken, setNumericResetToken] = useState(0);
  const [toolFeedback, setToolFeedback] = useState<{
    readonly tone: "ok" | "warn";
    readonly text: string;
  } | null>(null);
  const [draftDrag, setDraftDrag] = useState<{
    id: string;
    sourceTimeMs: number;
    speed: number;
  } | null>(null);
  const actionsRef = useRef<SpeedRampPanelActions | null>(null);
  const viewportRef = useRef<ReturnType<typeof generateSpeedRampCurveSvgPath>["viewport"] | null>(
    null,
  );
  const lastMoveEventRef = useRef<Event | null>(null);
  const dragControllerRef = useRef<StudioDragSessionController<
    { id: string; sourceTimeMs: number; speed: number },
    { id: string; sourceTimeMs: number; speed: number }
  > | null>(null);

  const safeDurationMs = Math.max(100, Number.isFinite(sourceDurationMs) ? sourceDurationMs : 1000);
  const clampedPlayheadMs = clampSourceTimeMs(playheadOffsetMs, safeDurationMs);

  const actions = useMemo(
    () =>
      createSpeedRampPanelActions({
        clipId,
        sourceDurationMs: safeDurationMs,
        playheadOffsetMs: clampedPlayheadMs,
        config,
        onChange,
        onApply,
      }),
    [clipId, safeDurationMs, clampedPlayheadMs, config, onChange, onApply],
  );

  // Merge active pointer drag preview so the curve and readout update continuously
  const liveConfig = useMemo<SpeedRampConfig>(() => {
    const normalized = normalizeSpeedRampConfig(config, safeDurationMs);
    if (!draftDrag) return normalized;
    return normalizeSpeedRampConfig(
      {
        ...normalized,
        points: normalized.points.map((pt) =>
          pt.id === draftDrag.id
            ? { ...pt, sourceTimeMs: draftDrag.sourceTimeMs, speed: draftDrag.speed }
            : pt,
        ),
      },
      safeDurationMs,
    );
  }, [config, draftDrag, safeDurationMs]);

  const retimedDurationMs = useMemo(
    () => computeRetimedDurationMs(liveConfig, safeDurationMs),
    [liveConfig, safeDurationMs],
  );

  const curveGeometry = useMemo(
    () =>
      generateSpeedRampCurveSvgPath(liveConfig, safeDurationMs, {
        width: SVG_WIDTH,
        height: SVG_HEIGHT,
        padLeft: 42,
        padBottom: 24,
      }),
    [liveConfig, safeDurationMs],
  );

  const playheadSpeed = useMemo(
    () => evaluateSpeedAtSourceTime(liveConfig, clampedPlayheadMs),
    [liveConfig, clampedPlayheadMs],
  );

  const playheadOutputMs = useMemo(
    () => mapSourceTimeToOutputTime(liveConfig, clampedPlayheadMs, safeDurationMs),
    [liveConfig, clampedPlayheadMs, safeDurationMs],
  );

  const playheadSvg = useMemo(
    () => speedRampPointToSvg(clampedPlayheadMs, playheadSpeed, curveGeometry.viewport),
    [clampedPlayheadMs, playheadSpeed, curveGeometry.viewport],
  );

  const activeSelectedPoint = useMemo(() => {
    if (liveConfig.points.length === 0) return null;
    return (
      liveConfig.points.find((pt) => pt.id === selectedPointId) ?? liveConfig.points[0] ?? null
    );
  }, [liveConfig.points, selectedPointId]);

  const durationDeltaPct = Math.round(
    ((retimedDurationMs - safeDurationMs) / safeDurationMs) * 100,
  );
  const deltaBadgeText =
    durationDeltaPct === 0
      ? "±0%"
      : durationDeltaPct > 0
        ? `+${durationDeltaPct}%`
        : `${durationDeltaPct}%`;

  const accentStroke = liveConfig.reverse ? "var(--tone-purple-icon)" : "var(--tone-amber-border)";
  const accentFill = liveConfig.reverse ? "var(--tone-purple-bg)" : "var(--tone-amber-bg)";
  const accentTextToken = liveConfig.reverse ? "var(--tone-purple-fg)" : "var(--tone-amber-fg)";

  const filteredPresets = useMemo(
    () => sortAndFilterSpeedRampPresets(customPresets, presetSearch, favoriteOnly),
    [customPresets, presetSearch, favoriteOnly],
  );

  const abComparison = useMemo(() => {
    if (!slotA || !slotB) return null;
    return compareSpeedRampConfigs(
      slotA.config,
      slotA.sourceDurationMs,
      slotB.config,
      slotB.sourceDurationMs,
    );
  }, [slotA, slotB]);

  const setFieldInvalid = (field: SpeedRampInvalidField, isInvalid: boolean) => {
    setInvalidFields((prev) => {
      if (isInvalid === prev.has(field)) return prev;
      const next = new Set(prev);
      if (isInvalid) next.add(field);
      else next.delete(field);
      return next;
    });
  };

  const clearFieldInvalid = (field: SpeedRampInvalidField) => {
    setFieldInvalid(field, false);
  };

  const runSyncGuarded = (opKey: string, fn: () => void) => {
    if (disabled || syncLocksRef.current.has(opKey)) return;
    syncLocksRef.current.add(opKey);
    try {
      fn();
    } catch {
      setToolFeedback({
        tone: "warn",
        text: "操作の処理に失敗しました。入力内容を確認して再度お試しください。",
      });
    } finally {
      queueMicrotask(() => {
        syncLocksRef.current.delete(opKey);
      });
    }
  };

  const revokeObjectUrlNow = (url: string) => {
    const timer = pendingObjectUrlsRef.current.get(url);
    if (timer !== undefined) {
      clearTimeout(timer);
      pendingObjectUrlsRef.current.delete(url);
    }
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors
    }
  };

  const scheduleObjectUrlRevoke = (url: string) => {
    const timer = setTimeout(() => {
      revokeObjectUrlNow(url);
    }, OBJECT_URL_REVOKE_DELAY_MS);
    pendingObjectUrlsRef.current.set(url, timer);
  };

  const updateAndPersistPresets = (next: readonly SpeedRampPresetRecord[]) => {
    setCustomPresets(next);
    persistSpeedRampPresets(next);
  };

  const handleSaveCustomPreset = () => {
    runSyncGuarded("save-preset", () => {
      const nameCheck = validateSingleLineField(presetNameInput, {
        label: "独自見本名",
        maxChars: MAX_SPEED_RAMP_NAME_LENGTH,
        maxBytes: MAX_SPEED_RAMP_NAME_BYTES,
        required: true,
      });
      if (!nameCheck.ok) {
        setFieldInvalid("presetName", true);
        setToolFeedback({ tone: "warn", text: nameCheck.message });
        return;
      }
      const memoCheck = validateSingleLineField(presetMemoInput, {
        label: "独自見本メモ",
        maxChars: MAX_SPEED_RAMP_MEMO_LENGTH,
        maxBytes: MAX_SPEED_RAMP_MEMO_BYTES,
      });
      if (!memoCheck.ok) {
        setFieldInvalid("presetMemo", true);
        setToolFeedback({ tone: "warn", text: memoCheck.message });
        return;
      }
      clearFieldInvalid("presetName");
      clearFieldInvalid("presetMemo");
      const result = saveSpeedRampPreset(customPresets, {
        name: presetNameInput,
        memo: presetMemoInput,
        sourceDurationMs: safeDurationMs,
        config: liveConfig,
      });
      if (!result.ok) {
        setFieldInvalid("presetName", true);
        setToolFeedback({ tone: "warn", text: result.message });
        return;
      }
      updateAndPersistPresets(result.presets);
      setPresetNameInput("");
      setPresetMemoInput("");
      setToolFeedback({ tone: "ok", text: result.message });
    });
  };

  const handleApplyCustomPreset = (preset: SpeedRampPresetRecord) => {
    runSyncGuarded("apply-preset", () => {
      const scaled = scaleSpeedRampConfigToDuration(
        preset.config,
        preset.sourceDurationMs,
        safeDurationMs,
      );
      onChange(scaled);
      setSelectedPointId(scaled.points[0]?.id ?? null);
      setToolFeedback({ tone: "ok", text: `独自見本「${preset.name}」を適用しました。` });
    });
  };

  const handleToggleFavorite = (presetId: string) => {
    runSyncGuarded(`fav-${presetId}`, () => {
      const next = toggleSpeedRampPresetFavorite(customPresets, presetId);
      updateAndPersistPresets(next);
    });
  };

  const handleDeleteCustomPreset = (presetId: string) => {
    runSyncGuarded(`del-${presetId}`, () => {
      const result = deleteSpeedRampPreset(customPresets, presetId);
      if (!result.ok) {
        setToolFeedback({ tone: "warn", text: result.message });
        return;
      }
      updateAndPersistPresets(result.presets);
      setToolFeedback({ tone: "ok", text: result.message });
    });
  };

  const handleRecordSlot = (label: "A" | "B") => {
    runSyncGuarded(`record-${label}`, () => {
      const captured = captureSpeedRampAbSlot(label, liveConfig, safeDurationMs);
      if (label === "A") setSlotA(captured);
      else setSlotB(captured);
      setToolFeedback({
        tone: "ok",
        text: `案${label}を記録しました（出力 ${formatDurationSeconds(captured.retimedDurationMs)}）。`,
      });
    });
  };

  const handleApplySlot = (slot: SpeedRampAbSlot | null) => {
    runSyncGuarded("apply-slot", () => {
      if (!slot) return;
      const scaled = scaleSpeedRampConfigToDuration(
        slot.config,
        slot.sourceDurationMs,
        safeDurationMs,
      );
      onChange(scaled);
      setSelectedPointId(scaled.points[0]?.id ?? null);
      setToolFeedback({ tone: "ok", text: `案${slot.label}の速度カーブへ切り替えました。` });
    });
  };

  const handleRunExport = (format: "md" | "csv" | "json", shouldDownload: boolean) => {
    runSyncGuarded(`export-${format}-${shouldDownload ? "dl" : "txt"}`, () => {
      setShareFormat(format);
      const result =
        format === "md"
          ? exportSpeedRampMarkdown(liveConfig, safeDurationMs, customPresets)
          : format === "csv"
            ? exportSpeedRampCsv(liveConfig, safeDurationMs, customPresets)
            : exportSpeedRampJson(customPresets);
      if (!result.ok) {
        setToolFeedback({ tone: "warn", text: result.message });
        return;
      }
      clearFieldInvalid("shareText");
      setShareText(result.content);
      setToolFeedback({ tone: "ok", text: result.message });
      if (shouldDownload) {
        if (
          typeof document === "undefined" ||
          typeof URL === "undefined" ||
          typeof URL.createObjectURL !== "function"
        ) {
          setToolFeedback({
            tone: "warn",
            text: "この環境ではファイル保存に対応していません。コピーをご利用ください。",
          });
          return;
        }
        let createdUrl: string | null = null;
        try {
          const mime =
            format === "csv"
              ? "text/csv;charset=utf-8"
              : format === "md"
                ? "text/markdown;charset=utf-8"
                : "application/json;charset=utf-8";
          const blob = new Blob([result.content], { type: mime });
          createdUrl = URL.createObjectURL(blob);
          const anchor = document.createElement("a");
          anchor.href = createdUrl;
          anchor.download = result.filename;
          anchor.click();
          scheduleObjectUrlRevoke(createdUrl);
        } catch {
          if (createdUrl) revokeObjectUrlNow(createdUrl);
          setToolFeedback({
            tone: "warn",
            text: "ファイル保存に失敗しました。コピーをご利用ください。",
          });
        }
      }
    });
  };

  const handleCopyShareText = async () => {
    if (disabled || copyInFlightRef.current) return;
    if (!shareText.trim()) {
      setFieldInvalid("shareText", true);
      setToolFeedback({
        tone: "warn",
        text: "先に Markdown / CSV / JSON のいずれかを生成してください。",
      });
      return;
    }
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setToolFeedback({
        tone: "warn",
        text: "クリップボードへのコピーに非対応です。テキスト欄から直接コピーしてください。",
      });
      return;
    }
    const gen = clipScopeGenRef.current;
    copyInFlightRef.current = true;
    try {
      await navigator.clipboard.writeText(shareText);
      if (mountedRef.current && clipScopeGenRef.current === gen) {
        clearFieldInvalid("shareText");
        setToolFeedback({ tone: "ok", text: "出力内容をクリップボードへコピーしました。" });
      }
    } catch {
      if (mountedRef.current && clipScopeGenRef.current === gen) {
        setToolFeedback({
          tone: "warn",
          text: "コピーに失敗しました。テキスト欄から直接コピーしてください。",
        });
      }
    } finally {
      if (clipScopeGenRef.current === gen) {
        copyInFlightRef.current = false;
      }
    }
  };

  const handleImportJson = () => {
    runSyncGuarded("import-json", () => {
      const jsonCheck = validateSafeJsonInput(shareText);
      if (!jsonCheck.ok) {
        setFieldInvalid("shareText", true);
        setToolFeedback({ tone: "warn", text: jsonCheck.message });
        return;
      }
      const result = importSpeedRampJson(shareText, customPresets, conflictPolicy);
      if (!result.ok) {
        setFieldInvalid("shareText", true);
        setToolFeedback({ tone: "warn", text: result.message });
        return;
      }
      const changedCount = result.added + result.overwritten + result.renamed;
      if (changedCount === 0) {
        setFieldInvalid("shareText", true);
        setToolFeedback({
          tone: "warn",
          text: `${result.message}（反映された項目は 0 件のため、入力内容は保持しています。）`,
        });
        return;
      }
      clearFieldInvalid("shareText");
      updateAndPersistPresets(result.presets);
      setToolFeedback({ tone: "ok", text: result.message });
    });
  };

  const handleLocalInputKeyDown = (
    e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    field: SpeedRampInvalidField,
    onEnter?: () => void,
  ) => {
    if (isImeComposingStudioKey(e)) return;
    if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") {
      if (invalidFields.has(field)) {
        e.preventDefault();
        e.stopPropagation();
        clearFieldInvalid(field);
        setToolFeedback(null);
      } else {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.blur();
      }
      return;
    }
    if (e.key === "Enter" && onEnter) {
      e.preventDefault();
      e.stopPropagation();
      onEnter();
    }
  };

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (isImeComposingStudioKey(e) || e.repeat || e.key !== "Escape") return;
    if (isSelectElementTarget(e.target) || dragControllerRef.current?.isActive()) return;
    const hasVisibleInvalid = Array.from(invalidFields).some((field) => {
      if (field === "presetName" || field === "presetMemo" || field === "presetSearch") {
        return activeDrawer === "presets";
      }
      if (field === "shareText") {
        return activeDrawer === "share";
      }
      return true;
    });
    if (!toolFeedback && !hasVisibleInvalid) return;
    e.preventDefault();
    e.stopPropagation();
    setToolFeedback(null);
    if (hasVisibleInvalid) {
      const hasNumericInvalid = Array.from(invalidFields).some(
        (field) =>
          field === "freezeHold" ||
          field.startsWith("pointSpeed:") ||
          field.startsWith("freezeRow:"),
      );
      setInvalidFields(new Set());
      if (hasNumericInvalid) {
        setNumericResetToken((prev) => prev + 1);
      }
    }
  };

  const { viewport } = curveGeometry;
  actionsRef.current = actions;
  viewportRef.current = viewport;

  const clientToSpeedRamp = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    const activeViewport = viewportRef.current ?? viewport;
    if (!svg || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    const rect = svg.getBoundingClientRect();
    if (
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      return null;
    }
    const svgX = ((clientX - rect.left) / rect.width) * activeViewport.width;
    const svgY = ((clientY - rect.top) / rect.height) * activeViewport.height;
    if (!Number.isFinite(svgX) || !Number.isFinite(svgY)) return null;
    return svgPointToSpeedRamp(svgX, svgY, activeViewport);
  };

  if (!dragControllerRef.current) {
    dragControllerRef.current = createStudioDragSessionController({
      hasChanged: (origin, draft) =>
        origin.sourceTimeMs !== draft.sourceTimeMs || Math.abs(origin.speed - draft.speed) > 1e-6,
      onWindowPointerMove: (event, session) => {
        if (event === lastMoveEventRef.current) return;
        const next = clientToSpeedRamp(event.clientX, event.clientY);
        if (!next) return;
        const updated = {
          id: session.origin.id,
          sourceTimeMs: next.sourceTimeMs,
          speed: next.speed,
        };
        dragControllerRef.current?.update(event.pointerId, updated);
        setDraftDrag(updated);
      },
      onCommit: (draft) => {
        lastMoveEventRef.current = null;
        setDraftDrag(null);
        actionsRef.current?.updatePoint(draft.id, {
          sourceTimeMs: draft.sourceTimeMs,
          speed: draft.speed,
        });
      },
      onCancel: () => {
        lastMoveEventRef.current = null;
        setDraftDrag(null);
      },
      onRestore: () => {
        lastMoveEventRef.current = null;
        setDraftDrag(null);
      },
    });
  }

  useEffect(() => {
    mountedRef.current = true;
    const pendingUrls = pendingObjectUrlsRef.current;
    return () => {
      mountedRef.current = false;
      dragControllerRef.current?.dispose();
      for (const [url, timer] of pendingUrls.entries()) {
        clearTimeout(timer);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke errors
        }
      }
      pendingUrls.clear();
    };
  }, []);

  useEffect(() => {
    if (disabled) {
      dragControllerRef.current?.cancel();
      setInvalidFields(new Set());
    }
  }, [disabled]);

  // clipId 切替時は進行中ドラッグとローカル編集状態・複製世代を安全に初期化する
  const prevClipIdRef = useRef(clipId);
  useEffect(() => {
    if (prevClipIdRef.current !== clipId) {
      prevClipIdRef.current = clipId;
      clipScopeGenRef.current += 1;
      copyInFlightRef.current = false;
      dragControllerRef.current?.cancel();
      setSelectedPointId(config.points[0]?.id ?? null);
      setFreezeHoldMs(DEFAULT_FREEZE_HOLD_MS);
      setSlotA(null);
      setSlotB(null);
      setPresetNameInput("");
      setPresetMemoInput("");
      setShareText("");
      setToolFeedback(null);
      setInvalidFields(new Set());
    }
  }, [clipId, config.points]);

  const handlePointPointerDown = (e: ReactPointerEvent<SVGCircleElement>, point: SpeedPoint) => {
    const controller = dragControllerRef.current;
    if (disabled || !isPrimaryPointerEvent(e) || !controller || controller.isActive()) return;
    e.stopPropagation();
    const initial = {
      id: point.id,
      sourceTimeMs: point.sourceTimeMs,
      speed: point.speed,
    };
    const started = controller.begin({
      pointerId: e.pointerId,
      button: e.button,
      origin: initial,
      initialDraft: initial,
      target: svgRef.current,
    });
    if (!started) return;
    setSelectedPointId(point.id);
    setDraftDrag(initial);
  };

  const handleSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || !isPrimaryPointerEvent(e) || dragControllerRef.current?.isActive()) return;
    const hit = clientToSpeedRamp(e.clientX, e.clientY);
    if (!hit) return;
    onSeekOffsetMs?.(hit.sourceTimeMs);
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const controller = dragControllerRef.current;
    const active = controller?.getActive();
    if (!controller || !active || active.pointerId !== e.pointerId || disabled) return;
    lastMoveEventRef.current = e.nativeEvent;
    const next = clientToSpeedRamp(e.clientX, e.clientY);
    if (!next) return;
    const updated = {
      id: active.origin.id,
      sourceTimeMs: next.sourceTimeMs,
      speed: next.speed,
    };
    controller.update(e.pointerId, updated);
    setDraftDrag(updated);
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.commit(e.pointerId);
  };

  const handleSvgPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.cancel(e.pointerId);
  };

  const handlePointKeyDown = (e: ReactKeyboardEvent<SVGCircleElement>, point: SpeedPoint) => {
    if (disabled || isImeComposingStudioKey(e)) return;
    const timeStep = e.shiftKey ? 250 : 50;
    const speedStep = e.shiftKey ? 0.5 : 0.1;

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      actions.updatePoint(point.id, { sourceTimeMs: point.sourceTimeMs - timeStep });
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      actions.updatePoint(point.id, { sourceTimeMs: point.sourceTimeMs + timeStep });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      actions.updatePoint(point.id, { speed: Number((point.speed + speedStep).toFixed(2)) });
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      actions.updatePoint(point.id, { speed: Number((point.speed - speedStep).toFixed(2)) });
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (e.repeat) return;
      runSyncGuarded(`rm-pt-${point.id}`, () => actions.removePoint(point.id));
    }
  };

  const plotLeft = viewport.padLeft;
  const plotRight = viewport.width - viewport.padRight;
  const plotTop = viewport.padTop;
  const plotBottom = viewport.height - viewport.padBottom;

  const speedTickKey = createKeyDeduper();
  const timeTickKey = createKeyDeduper();
  const freezeZoneKey = createKeyDeduper();
  const svgPointKey = createKeyDeduper();
  const presetCardKey = createKeyDeduper();
  const pointRowKey = createKeyDeduper();
  const freezeRowKey = createKeyDeduper();

  return (
    <section
      data-testid="speed-ramp-panel"
      data-clip-id={clipId}
      aria-label="スピードランプ・リタイムコントロール"
      onKeyDown={handlePanelKeyDown}
      className={`min-w-0 max-w-full space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 ${
        disabled ? "pointer-events-none" : ""
      }`}
    >
      {/* Header: Title + Live Output Duration Readout */}
      <div
        data-testid="speed-ramp-header"
        className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 text-[10px]"
      >
        <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          <Gauge className="h-3.5 w-3.5 shrink-0" style={{ color: accentTextToken }} />
          <span
            data-testid="speed-ramp-title"
            className="whitespace-nowrap font-semibold text-[var(--text-primary)]"
          >
            スピードランプ
          </span>
        </div>
        <div
          data-testid="speed-ramp-duration-readout"
          className="flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[10px] tabular-nums"
        >
          <span className="whitespace-nowrap text-[var(--text-muted)]">
            {formatDurationSeconds(safeDurationMs)}
          </span>
          <span
            data-testid="speed-ramp-duration-arrow"
            aria-hidden="true"
            className="shrink-0 whitespace-nowrap text-[var(--text-muted)]"
          >
            →
          </span>
          <span className="whitespace-nowrap font-semibold" style={{ color: accentTextToken }}>
            {formatDurationSeconds(retimedDurationMs)}
          </span>
          <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-secondary)]">
            {deltaBadgeText}
          </span>
        </div>
      </div>

      {/* Playhead Telemetry Strip */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] tabular-nums text-[var(--text-muted)]">
        <span>
          再生位置:{" "}
          <strong className="font-medium text-[var(--text-primary)]">
            {formatDurationSeconds(clampedPlayheadMs)}
          </strong>
          {" → "}出力{" "}
          <strong className="font-medium text-[var(--text-secondary)]">
            {formatDurationSeconds(playheadOutputMs)}
          </strong>
        </span>
        <span
          data-testid="speed-ramp-playhead-speed"
          className="font-semibold text-[var(--text-primary)]"
        >
          {liveConfig.reverse ? "-" : ""}
          {formatSpeedMultiplier(playheadSpeed)}
        </span>
      </div>

      {/* Undo/Redo & Copy/Paste Operations Bar */}
      {(onUndo || onRedo || onCopyConfig || onPasteConfig) && (
        <div
          data-testid="speed-ramp-ops-bar"
          className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
        >
          <div className="flex flex-wrap items-center gap-1">
            {onUndo && (
              <button
                type="button"
                disabled={disabled || !canUndo}
                data-testid="speed-ramp-undo-btn"
                title="直前の速度変更を元に戻す"
                onClick={() => runSyncGuarded("undo", () => onUndo())}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-2.5 w-2.5 shrink-0" />
                戻す
              </button>
            )}
            {onRedo && (
              <button
                type="button"
                disabled={disabled || !canRedo}
                data-testid="speed-ramp-redo-btn"
                title="取り消した速度変更をやり直す"
                onClick={() => runSyncGuarded("redo", () => onRedo())}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-2.5 w-2.5 shrink-0" />
                やり直す
              </button>
            )}
            {onCopyConfig && (
              <button
                type="button"
                disabled={disabled}
                data-testid="speed-ramp-copy-btn"
                title="このクリップの速度カーブをコピー"
                onClick={() => runSyncGuarded("copy-cfg", () => onCopyConfig())}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Copy className="h-2.5 w-2.5 shrink-0" />
                コピー
              </button>
            )}
            {onPasteConfig && (
              <button
                type="button"
                disabled={disabled || !hasClipboard || isSameClipboardSource}
                data-testid="speed-ramp-paste-btn"
                title={
                  !hasClipboard
                    ? "先に別クリップの速度カーブをコピーしてください"
                    : isSameClipboardSource
                      ? "コピー元と同じクリップには貼り付けできません"
                      : "コピーした速度カーブをこのクリップの尺へ合わせて貼り付け"
                }
                onClick={() => runSyncGuarded("paste-cfg", () => onPasteConfig())}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
                貼付
              </button>
            )}
          </div>
          {opsStatusMessage && (
            <p
              role="status"
              data-testid="speed-ramp-ops-status"
              aria-live="polite"
              className="text-[10px] leading-snug text-[var(--text-secondary)]"
            >
              {opsStatusMessage}
            </p>
          )}
        </div>
      )}

      {/* Quick Presets Bar */}
      <div data-testid="speed-ramp-presets" className="grid grid-cols-2 gap-1 2xl:grid-cols-3">
        {SPEED_RAMP_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={disabled}
            data-speed-preset={preset.id}
            title={preset.description}
            onClick={() =>
              runSyncGuarded(`preset-${preset.id}`, () => {
                const next = actions.selectPreset(preset.id);
                setSelectedPointId(next.points[0]?.id ?? null);
              })
            }
            className="h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            {preset.label}
          </button>
        ))}
        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-reset"
          onClick={() =>
            runSyncGuarded("reset", () => {
              actions.reset();
              setSelectedPointId(null);
            })
          }
          className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          リセット
        </button>
      </div>

      {/* Compact Custom Presets / A-B Compare / Schedule Share Toolbar */}
      <div
        data-testid="speed-ramp-library-bar"
        className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
      >
        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-presets-drawer-toggle"
          aria-expanded={activeDrawer === "presets"}
          onClick={() => setActiveDrawer((prev) => (prev === "presets" ? "none" : "presets"))}
          className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLASS} ${
            activeDrawer === "presets"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <BookmarkPlus className="h-2.5 w-2.5 shrink-0" />
          見本・比較{customPresets.length > 0 ? ` (${customPresets.length})` : ""}
        </button>
        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-share-drawer-toggle"
          aria-expanded={activeDrawer === "share"}
          onClick={() => setActiveDrawer((prev) => (prev === "share" ? "none" : "share"))}
          className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLASS} ${
            activeDrawer === "share"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <Share2 className="h-2.5 w-2.5 shrink-0" />
          指示表・共有
        </button>
        {abComparison && (
          <span
            data-testid="speed-ramp-ab-badge"
            className="ml-auto whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--tone-amber-fg)]"
          >
            差分 {abComparison.diffCount}・尺差{" "}
            {formatDurationDeltaMs(abComparison.durationDeltaMs)}
          </span>
        )}
      </div>

      {toolFeedback && (
        <p
          role={toolFeedback.tone === "warn" ? "alert" : "status"}
          data-testid="speed-ramp-tool-feedback"
          aria-live={toolFeedback.tone === "warn" ? "assertive" : "polite"}
          className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${
            toolFeedback.tone === "ok"
              ? "border-[var(--status-ok)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
              : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
          }`}
        >
          {toolFeedback.text}
        </p>
      )}

      {activeDrawer === "presets" && (
        <div
          data-testid="speed-ramp-presets-drawer"
          className="min-w-0 max-w-full space-y-2 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          {/* Independent A/B Speed Curve Comparison */}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="font-medium text-[var(--text-primary)]">2案比較（A / B）</span>
              {abComparison && (
                <span className="tabular-nums text-[var(--text-secondary)]">
                  変更 {abComparison.diffCount}項目 / 尺差{" "}
                  {formatDurationDeltaMs(abComparison.durationDeltaMs)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="speed-ramp-record-a"
                onClick={() => handleRecordSlot("A")}
                className={`h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                案A記録
              </button>
              <button
                type="button"
                disabled={disabled || !slotA}
                data-testid="speed-ramp-apply-a"
                onClick={() => handleApplySlot(slotA)}
                className={`h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium tabular-nums text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                案A{slotA ? ` ${formatDurationSeconds(slotA.retimedDurationMs)}` : ""}
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="speed-ramp-record-b"
                onClick={() => handleRecordSlot("B")}
                className={`h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                案B記録
              </button>
              <button
                type="button"
                disabled={disabled || !slotB}
                data-testid="speed-ramp-apply-b"
                onClick={() => handleApplySlot(slotB)}
                className={`h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium tabular-nums text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                案B{slotB ? ` ${formatDurationSeconds(slotB.retimedDurationMs)}` : ""}
              </button>
            </div>
          </div>

          {/* Save Custom Recipe Form */}
          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="text-[10px] font-medium text-[var(--text-primary)]">
              独自見本として保存
            </div>
            <input
              type="text"
              disabled={disabled}
              data-testid="speed-ramp-preset-name-input"
              aria-label="独自見本名"
              aria-invalid={invalidFields.has("presetName") || undefined}
              placeholder="見本名（例: 錆前スロー導入）"
              value={presetNameInput}
              onChange={(e) => {
                setPresetNameInput(e.target.value);
                if (invalidFields.has("presetName")) clearFieldInvalid("presetName");
              }}
              onKeyDown={(e) => handleLocalInputKeyDown(e, "presetName", handleSaveCustomPreset)}
              className={`h-[24px] w-full min-w-0 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] ${
                invalidFields.has("presetName")
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)]"
              } ${DISABLED_BTN_CLASS}`}
            />
            <div className="flex items-center gap-1">
              <input
                type="text"
                disabled={disabled}
                data-testid="speed-ramp-preset-memo-input"
                aria-label="独自見本メモ"
                aria-invalid={invalidFields.has("presetMemo") || undefined}
                placeholder="用途メモ（任意）"
                value={presetMemoInput}
                onChange={(e) => {
                  setPresetMemoInput(e.target.value);
                  if (invalidFields.has("presetMemo")) clearFieldInvalid("presetMemo");
                }}
                onKeyDown={(e) => handleLocalInputKeyDown(e, "presetMemo", handleSaveCustomPreset)}
                className={`h-[24px] min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] ${
                  invalidFields.has("presetMemo")
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)]"
                } ${DISABLED_BTN_CLASS}`}
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="speed-ramp-preset-save-btn"
                onClick={handleSaveCustomPreset}
                className={`h-[24px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
              >
                保存
              </button>
            </div>
          </div>

          {/* Search & Favorite Filter */}
          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-1.5 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  disabled={disabled}
                  data-testid="speed-ramp-preset-search"
                  aria-label="独自見本を検索"
                  aria-invalid={invalidFields.has("presetSearch") || undefined}
                  placeholder="名前・メモで検索"
                  value={presetSearch}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setPresetSearch(nextVal);
                    const check = validateSingleLineField(nextVal, {
                      label: "検索語",
                      maxChars: MAX_SPEED_RAMP_NAME_LENGTH,
                      maxBytes: MAX_SPEED_RAMP_NAME_BYTES,
                    });
                    if (!check.ok) {
                      setFieldInvalid("presetSearch", true);
                      setToolFeedback({ tone: "warn", text: check.message });
                    } else if (invalidFields.has("presetSearch")) {
                      clearFieldInvalid("presetSearch");
                    }
                  }}
                  onKeyDown={(e) =>
                    handleLocalInputKeyDown(e, "presetSearch", () => {
                      const check = validateSingleLineField(presetSearch, {
                        label: "検索語",
                        maxChars: MAX_SPEED_RAMP_NAME_LENGTH,
                        maxBytes: MAX_SPEED_RAMP_NAME_BYTES,
                      });
                      if (!check.ok) {
                        setFieldInvalid("presetSearch", true);
                        setToolFeedback({ tone: "warn", text: check.message });
                      } else {
                        clearFieldInvalid("presetSearch");
                      }
                    })
                  }
                  className={`h-[22px] w-full min-w-0 rounded-[2px] border bg-[var(--bg-canvas)] pr-1.5 pl-5 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] ${
                    invalidFields.has("presetSearch")
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)]"
                  } ${DISABLED_BTN_CLASS}`}
                />
              </div>
              <button
                type="button"
                disabled={disabled}
                data-testid="speed-ramp-preset-fav-filter"
                aria-pressed={favoriteOnly}
                onClick={() => setFavoriteOnly((prev) => !prev)}
                className={`flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${DISABLED_BTN_CLASS} ${
                  favoriteOnly
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Star className="h-2.5 w-2.5 shrink-0" />
                のみ
              </button>
            </div>
            <div
              data-testid="speed-ramp-preset-count"
              className="text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              表示 {filteredPresets.length} / {customPresets.length} 件（既定5種保護中）
            </div>
            {filteredPresets.length === 0 ? (
              <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
                該当する独自見本はありません。
              </p>
            ) : (
              <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
                {filteredPresets.map((preset) => (
                  <div
                    key={presetCardKey(preset.id)}
                    data-testid="speed-ramp-custom-preset-card"
                    className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`${preset.name}をお気に入り${preset.favorite ? "解除" : "登録"}`}
                        aria-pressed={preset.favorite}
                        onClick={() => handleToggleFavorite(preset.id)}
                        className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border ${DISABLED_BTN_CLASS} ${
                          preset.favorite
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <Star className="h-2.5 w-2.5" />
                      </button>
                      <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                        {preset.name}
                      </span>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => handleApplyCustomPreset(preset)}
                        className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                      >
                        適用
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`${preset.name}を削除`}
                        onClick={() => handleDeleteCustomPreset(preset.id)}
                        className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLASS}`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-[var(--text-secondary)]">
                      <span>点 {preset.config.points.length}</span>
                      <span>静止 {preset.config.freezes.length}</span>
                      <span>{getInterpolationLabel(preset.config.interpolation)}</span>
                      {preset.config.reverse && <span>逆再生</span>}
                      {preset.memo && <span className="truncate">{preset.memo}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {activeDrawer === "share" && (
        <div
          data-testid="speed-ramp-share-drawer"
          className="min-w-0 max-w-full space-y-1.5 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="speed-ramp-export-md"
              onClick={() => handleRunExport("md", false)}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${DISABLED_BTN_CLASS} ${
                shareFormat === "md" && shareText
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <FileText className="h-2.5 w-2.5 shrink-0" />
              MD表
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="speed-ramp-export-csv"
              onClick={() => handleRunExport("csv", false)}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${DISABLED_BTN_CLASS} ${
                shareFormat === "csv" && shareText
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <FileSpreadsheet className="h-2.5 w-2.5 shrink-0" />
              CSV表
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="speed-ramp-export-json"
              onClick={() => handleRunExport("json", false)}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${DISABLED_BTN_CLASS} ${
                shareFormat === "json" && shareText
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <FileJson className="h-2.5 w-2.5 shrink-0" />
              JSON
            </button>
          </div>
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="speed-ramp-share-copy"
              onClick={handleCopyShareText}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Copy className="h-2.5 w-2.5 shrink-0" />
              コピー
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="speed-ramp-share-download"
              onClick={() => handleRunExport(shareFormat, true)}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Download className="h-2.5 w-2.5 shrink-0" />
              保存
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="speed-ramp-import-json"
              onClick={handleImportJson}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Upload className="h-2.5 w-2.5 shrink-0" />
              JSON読込
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
              重複時の扱い:
            </span>
            {SPEED_RAMP_CONFLICT_OPTIONS.map((opt) => {
              const active = conflictPolicy === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  data-testid={`speed-ramp-conflict-${opt.id}`}
                  aria-pressed={active}
                  onClick={() => setConflictPolicy(opt.id)}
                  className={`h-[20px] whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${DISABLED_BTN_CLASS} ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <textarea
            disabled={disabled}
            data-testid="speed-ramp-share-textarea"
            aria-label="リタイム指示表・共有パック"
            aria-invalid={invalidFields.has("shareText") || undefined}
            placeholder="MD表 / CSV表 / JSON の出力確認、または取り込みたい JSON をここへ貼り付け"
            value={shareText}
            onChange={(e) => {
              setShareText(e.target.value);
              if (invalidFields.has("shareText")) clearFieldInvalid("shareText");
            }}
            onKeyDown={(e) => handleLocalInputKeyDown(e, "shareText")}
            rows={4}
            className={`w-full min-w-0 resize-y rounded-[2px] border bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] ${
              invalidFields.has("shareText")
                ? "border-[var(--btn-danger-border)]"
                : "border-[var(--border-default)]"
            } ${DISABLED_BTN_CLASS}`}
          />
        </div>
      )}

      {/* Interactive SVG Speed Curve Graph */}
      <div className="relative overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
        <svg
          ref={svgRef}
          data-testid="speed-ramp-curve-svg"
          viewBox={`0 0 ${viewport.width} ${viewport.height}`}
          role="img"
          aria-label={`スピードランプカーブ (${liveConfig.points.length} 点, フリーズ ${liveConfig.freezes.length} 件)`}
          onPointerDown={handleSvgPointerDown}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onPointerCancel={handleSvgPointerCancel}
          onLostPointerCapture={handleSvgPointerCancel}
          className="block h-[176px] w-full touch-none select-none"
        >
          <defs>
            <pattern
              id={freezeHatchId}
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="6"
                stroke="var(--tone-cyan-border)"
                strokeWidth="1.5"
                strokeOpacity="0.35"
              />
            </pattern>
          </defs>

          {/* Plot canvas */}
          <rect
            x={plotLeft}
            y={plotTop}
            width={plotRight - plotLeft}
            height={plotBottom - plotTop}
            fill="var(--bg-canvas)"
            stroke="var(--border-default)"
            strokeWidth="1"
          />

          {/* Horizontal logarithmic speed grid lines */}
          {curveGeometry.speedTicks.map((tick) => {
            const isUnity = Math.abs(tick.speed - 1) < 1e-6;
            return (
              <g key={speedTickKey(`speed_${tick.speed}`)}>
                <line
                  x1={plotLeft}
                  y1={tick.svgY}
                  x2={plotRight}
                  y2={tick.svgY}
                  stroke={isUnity ? "var(--border-default)" : "var(--border-subtle)"}
                  strokeWidth={isUnity ? "1.1" : "1"}
                  strokeDasharray={isUnity ? "3 2" : undefined}
                />
                <text
                  x={plotLeft - 4}
                  y={tick.svgY + 3.5}
                  textAnchor="end"
                  fill={isUnity ? "var(--text-primary)" : "var(--text-secondary)"}
                  fontSize="10"
                >
                  {tick.label}
                </text>
              </g>
            );
          })}

          {/* Vertical time grid lines */}
          {curveGeometry.timeTicks.map((tick) => (
            <g key={timeTickKey(`time_${tick.sourceTimeMs}`)}>
              <line
                x1={tick.svgX}
                y1={plotTop}
                x2={tick.svgX}
                y2={plotBottom}
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              <text
                x={tick.svgX}
                y={viewport.height - 6}
                textAnchor="middle"
                fill="var(--text-secondary)"
                fontSize="10"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* Freeze-frame hold zones shaded distinctly in ice cyan */}
          {curveGeometry.freezeZones.map((zone) => {
            const rectX = Math.max(
              plotLeft,
              Math.min(plotRight - zone.widthPx, zone.svgX - zone.widthPx * 0.5),
            );
            const labelPillW = Math.max(28, zone.label.length * 6.5 + 8);
            const labelCenterX = Math.max(
              plotLeft + labelPillW * 0.5 + 1,
              Math.min(plotRight - labelPillW * 0.5 - 1, rectX + zone.widthPx * 0.5),
            );
            return (
              <g key={freezeZoneKey(zone.id)} data-freeze-zone-id={zone.id}>
                <rect
                  x={rectX}
                  y={plotTop}
                  width={zone.widthPx}
                  height={plotBottom - plotTop}
                  fill={`url(#${freezeHatchId})`}
                  stroke="var(--tone-cyan-border)"
                  strokeOpacity="0.65"
                  strokeWidth="1"
                />
                <line
                  x1={zone.svgX}
                  y1={plotTop}
                  x2={zone.svgX}
                  y2={plotBottom}
                  stroke="var(--tone-cyan-border)"
                  strokeWidth="1.25"
                />
                <rect
                  x={labelCenterX - labelPillW * 0.5}
                  y={plotTop + 2}
                  width={labelPillW}
                  height={14}
                  rx="2"
                  fill="var(--bg-panel)"
                  stroke="var(--tone-cyan-border)"
                  strokeWidth="0.75"
                  fillOpacity="0.95"
                />
                <text
                  x={labelCenterX}
                  y={plotTop + 12.5}
                  textAnchor="middle"
                  fill="var(--tone-cyan-fg)"
                  fontSize="10"
                  fontWeight="600"
                >
                  {zone.label}
                </text>
              </g>
            );
          })}

          {/* Shaded speed area relative to 1.0x baseline */}
          {curveGeometry.areaPath && (
            <path d={curveGeometry.areaPath} fill={accentFill} stroke="none" />
          )}

          {/* Main speed ramp curve */}
          {curveGeometry.linePath && (
            <path
              data-testid="speed-ramp-curve-path"
              d={curveGeometry.linePath}
              fill="none"
              stroke={accentStroke}
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          )}

          {/* Live playhead indicator */}
          <line
            x1={playheadSvg.svgX}
            y1={plotTop}
            x2={playheadSvg.svgX}
            y2={plotBottom}
            stroke="var(--status-danger)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
          <circle
            cx={playheadSvg.svgX}
            cy={playheadSvg.svgY}
            r="3"
            fill="var(--status-danger)"
            stroke="var(--bg-canvas)"
            strokeWidth="1"
          />

          {/* Interactive draggable speed point nodes */}
          {curveGeometry.points.map((pt) => {
            const isSelected = activeSelectedPoint?.id === pt.id;
            return (
              <g key={svgPointKey(pt.id)}>
                <circle
                  data-speed-point-id={pt.id}
                  cx={pt.svgX}
                  cy={pt.svgY}
                  r={isSelected ? 5.2 : 4}
                  fill={isSelected ? "var(--text-primary)" : accentStroke}
                  stroke="var(--bg-canvas)"
                  strokeWidth="1.5"
                  tabIndex={disabled ? -1 : 0}
                  role="slider"
                  aria-label={`速度点 ${formatDurationSeconds(pt.sourceTimeMs)} (${formatSpeedMultiplier(pt.speed)})`}
                  aria-valuemin={MIN_SPEED_MULTIPLIER}
                  aria-valuemax={MAX_SPEED_MULTIPLIER}
                  aria-valuenow={pt.speed}
                  onPointerDown={(e) => handlePointPointerDown(e, pt)}
                  onKeyDown={(e) => handlePointKeyDown(e, pt)}
                  className="cursor-grab active:cursor-grabbing"
                />
              </g>
            );
          })}
        </svg>

        {/* Bottom inline graph bar */}
        <div className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
          <span>
            {liveConfig.points.length === 0
              ? "点未設定（等速 1.00x）"
              : `速度点 ${liveConfig.points.length} 個・ドラッグで移動`}
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="speed-ramp-add-point"
            onClick={() =>
              runSyncGuarded("add-point", () => {
                const added = actions.addPointAtPlayhead();
                setSelectedPointId(added.id);
              })
            }
            className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Plus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
            現在位置に速度点
          </button>
        </div>
      </div>

      {/* Retime Controls: Freeze Insertion + Reverse / Pitch Toggles */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-reverse-toggle"
          aria-pressed={liveConfig.reverse}
          onClick={() => runSyncGuarded("toggle-reverse", () => actions.toggleReverse())}
          className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            liveConfig.reverse
              ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <ArrowLeftRight className="h-3 w-3" />
          逆再生 {liveConfig.reverse ? "ON" : "OFF"}
        </button>

        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-pitch-toggle"
          aria-pressed={liveConfig.preservePitch}
          onClick={() => runSyncGuarded("toggle-pitch", () => actions.togglePreservePitch())}
          className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            liveConfig.preservePitch
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Music className="h-3 w-3" />
          ピッチ維持 {liveConfig.preservePitch ? "ON" : "OFF"}
        </button>
      </div>

      {/* Insert Freeze Frame Row */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5">
        <Snowflake className="h-3.5 w-3.5 shrink-0 text-[var(--tone-cyan-fg)]" />
        <label
          htmlFor={freezeHoldInputId}
          className="shrink-0 text-[10px] text-[var(--text-secondary)]"
        >
          静止時間
        </label>
        <DraftNumericInput
          id={freezeHoldInputId}
          testId="speed-ramp-freeze-hold-input"
          resetKey={clipId}
          resetToken={numericResetToken}
          step={50}
          disabled={disabled}
          value={freezeHoldMs}
          invalid={invalidFields.has("freezeHold")}
          validate={(raw) =>
            validateStrictNumericDraft(raw, {
              min: MIN_FREEZE_HOLD_MS,
              max: MAX_FREEZE_HOLD_MS,
              integerOnly: true,
              label: "静止時間",
              unit: "ms",
            })
          }
          onInvalid={(message) => {
            setFieldInvalid("freezeHold", true);
            setToolFeedback({ tone: "warn", text: message });
          }}
          onClearInvalid={() => clearFieldInvalid("freezeHold")}
          onCommit={(next) => setFreezeHoldMs(clampFreezeHoldMs(next))}
          className={`h-[22px] w-20 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_BTN_CLASS}`}
        />
        <span className="text-[10px] text-[var(--text-muted)]">ms</span>
        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-insert-freeze"
          onClick={() =>
            runSyncGuarded("insert-freeze", () => actions.insertFreezeAtPlayhead(freezeHoldMs))
          }
          className={`ml-auto flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2 text-[10px] font-medium text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)] ${DISABLED_BTN_CLASS}`}
        >
          <Snowflake className="h-2.5 w-2.5" />
          フリーズ挿入
        </button>
      </div>

      {/* Frame Interpolation Mode Selector */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5 text-[10px]">
          <span className="shrink-0 whitespace-nowrap text-[var(--text-secondary)]">
            フレーム補間方式
          </span>
          <span className="min-w-0 truncate text-[10px] text-[var(--text-muted)]">
            {
              FRAME_INTERPOLATION_OPTIONS.find((opt) => opt.id === liveConfig.interpolation)
                ?.description
            }
          </span>
        </div>
        <fieldset
          data-testid="speed-ramp-interpolation"
          aria-label="フレーム補間方式"
          className="m-0 flex flex-wrap gap-1 border-0 p-0"
        >
          {FRAME_INTERPOLATION_OPTIONS.map((option) => {
            const active = liveConfig.interpolation === option.id;
            return (
              <button
                key={option.id}
                type="button"
                disabled={disabled}
                data-interpolation-mode={option.id}
                aria-pressed={active}
                title={option.description}
                onClick={() =>
                  runSyncGuarded(`interp-${option.id}`, () => actions.setInterpolation(option.id))
                }
                className={`flex min-h-[24px] flex-auto items-center justify-center whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* Collapsible Optical Flow Retime & Cadence Studio */}
      <OpticalFlowRetimePanel
        projectId={projectId}
        clipId={clipId}
        baseInterpolation={liveConfig.interpolation}
        onSyncBaseInterpolation={(mode) => actions.setInterpolation(mode)}
        disabled={disabled}
      />

      {/* Per-Point Speed / Easing Editor & List */}
      {liveConfig.points.length > 0 && (
        <div
          data-testid="speed-ramp-points-list"
          className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
        >
          <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
            <span>速度ポイント一覧 ({liveConfig.points.length})</span>
            <span>
              倍率 {MIN_SPEED_MULTIPLIER}x〜{MAX_SPEED_MULTIPLIER}x
            </span>
          </div>
          <div className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
            {liveConfig.points.map((pt) => {
              const isSelected = activeSelectedPoint?.id === pt.id;
              const fieldKey: SpeedRampInvalidField = `pointSpeed:${pt.id}`;
              return (
                <div
                  key={pointRowKey(pt.id)}
                  data-speed-point-row={pt.id}
                  className={`flex flex-wrap items-center gap-1 rounded-[2px] border px-1.5 py-1 text-[10px] ${
                    isSelected
                      ? "border-[var(--accent-focus)] bg-[var(--bg-surface)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                  }`}
                >
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      if (disabled) return;
                      setSelectedPointId(pt.id);
                      onSeekOffsetMs?.(pt.sourceTimeMs);
                    }}
                    className={`w-11 shrink-0 rounded-[2px] border border-transparent text-left font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                  >
                    {formatDurationSeconds(pt.sourceTimeMs)}
                  </button>
                  <DraftNumericInput
                    ariaLabel={`${formatDurationSeconds(pt.sourceTimeMs)} の速度倍率`}
                    resetKey={clipId}
                    resetToken={numericResetToken}
                    step={0.05}
                    disabled={disabled}
                    value={pt.speed}
                    invalid={invalidFields.has(fieldKey)}
                    validate={(raw) =>
                      validateStrictNumericDraft(raw, {
                        min: MIN_SPEED_MULTIPLIER,
                        max: MAX_SPEED_MULTIPLIER,
                        integerOnly: false,
                        label: "速度倍率",
                        unit: "x",
                      })
                    }
                    onInvalid={(message) => {
                      setFieldInvalid(fieldKey, true);
                      setToolFeedback({ tone: "warn", text: message });
                    }}
                    onClearInvalid={() => clearFieldInvalid(fieldKey)}
                    onCommit={(speed) => actions.updatePoint(pt.id, { speed: clampSpeed(speed) })}
                    className={`h-[20px] w-14 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_BTN_CLASS}`}
                  />
                  <span className="text-[10px] text-[var(--text-muted)]">x</span>
                  <div className="ml-auto flex flex-wrap items-center gap-0.5">
                    {SPEED_EASE_OPTIONS.map((easeOpt) => {
                      const active = pt.ease === easeOpt.id;
                      return (
                        <button
                          key={easeOpt.id}
                          type="button"
                          disabled={disabled}
                          aria-pressed={active}
                          onClick={() =>
                            runSyncGuarded(`ease-${pt.id}-${easeOpt.id}`, () =>
                              actions.updatePoint(pt.id, { ease: easeOpt.id }),
                            )
                          }
                          className={`h-[19px] rounded-[2px] border border-transparent px-1 text-[10px] ${DISABLED_BTN_CLASS} ${
                            active
                              ? "bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {easeOpt.label}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`速度点 ${formatDurationSeconds(pt.sourceTimeMs)} を削除`}
                      onClick={() =>
                        runSyncGuarded(`rm-pt-${pt.id}`, () => actions.removePoint(pt.id))
                      }
                      className={`ml-0.5 flex h-[19px] w-[19px] items-center justify-center rounded-[2px] border border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Freeze Segments List */}
      {liveConfig.freezes.length > 0 && (
        <div
          data-testid="speed-ramp-freezes-list"
          className="space-y-1 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] p-1.5"
        >
          <div className="text-[10px] font-medium text-[var(--tone-cyan-fg)]">
            フリーズフレーム ({liveConfig.freezes.length})
          </div>
          <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
            {liveConfig.freezes.map((fz) => {
              const fieldKey: SpeedRampInvalidField = `freezeRow:${fz.id}`;
              return (
                <div
                  key={freezeRowKey(fz.id)}
                  data-freeze-row={fz.id}
                  className="flex flex-wrap items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px]"
                >
                  <Snowflake className="h-2.5 w-2.5 shrink-0 text-[var(--tone-cyan-fg)]" />
                  <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                    @{formatDurationSeconds(fz.sourceTimeMs)}
                  </span>
                  <DraftNumericInput
                    ariaLabel={`${formatDurationSeconds(fz.sourceTimeMs)} のフリーズ静止時間`}
                    resetKey={clipId}
                    resetToken={numericResetToken}
                    step={50}
                    disabled={disabled}
                    value={fz.holdDurationMs}
                    invalid={invalidFields.has(fieldKey)}
                    validate={(raw) =>
                      validateStrictNumericDraft(raw, {
                        min: MIN_FREEZE_HOLD_MS,
                        max: MAX_FREEZE_HOLD_MS,
                        integerOnly: true,
                        label: "フリーズ静止時間",
                        unit: "ms",
                      })
                    }
                    onInvalid={(message) => {
                      setFieldInvalid(fieldKey, true);
                      setToolFeedback({ tone: "warn", text: message });
                    }}
                    onClearInvalid={() => clearFieldInvalid(fieldKey)}
                    onCommit={(holdDurationMs) =>
                      actions.updateFreeze(fz.id, {
                        holdDurationMs: clampFreezeHoldMs(holdDurationMs),
                      })
                    }
                    className={`ml-auto h-[20px] w-20 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--tone-cyan-border)] ${DISABLED_BTN_CLASS}`}
                  />
                  <span className="text-[10px] text-[var(--text-muted)]">ms</span>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`フリーズ ${formatDurationSeconds(fz.sourceTimeMs)} を削除`}
                    onClick={() =>
                      runSyncGuarded(`rm-fz-${fz.id}`, () => actions.removeFreeze(fz.id))
                    }
                    className={`flex h-[19px] w-[19px] items-center justify-center rounded-[2px] border border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLASS}`}
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Collapsible Motion Curve, Spring Physics & Anime Koma Studio */}
      <MotionCurveSpringStudioPanel projectId={projectId} clipId={clipId} disabled={disabled} />

      {/* Apply Footer */}
      {onApply && (
        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-apply"
          onClick={() => runSyncGuarded("apply", () => actions.apply())}
          className="flex h-[26px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[10px] font-semibold text-[var(--text-primary)] transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Check className="h-3 w-3" />
          リタイムを適用 ({formatDurationSeconds(retimedDurationMs)})
        </button>
      )}
    </section>
  );
}
