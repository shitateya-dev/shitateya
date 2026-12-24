import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Compass,
  Download,
  FolderCog,
  Music,
  Plus,
  Power,
  Radio,
  Redo2,
  Save,
  Search,
  Sparkles,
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
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import {
  type StudioRangeSliderBinding,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import {
  AUDIO_PAN_EASING_OPTIONS,
  type AudioPanEasing,
  type AutomationKeyframe,
  applyBackendReverbPresetToChain,
  applyInteractiveEchoEdit,
  applyInteractivePitchEdit,
  applyInteractiveReverbEdit,
  BACKEND_REVERB_PRESETS,
  buildPanSweepAutomationLane,
  clampFinite,
  evaluatePanAutomationAt,
  type FairlightAudioChain,
  normalizeAudioPanEasing,
  type PanSweepPresetId,
  resolveBackendReverbPreset,
} from "./audioDspTypes";
import {
  AUDIO_SPATIAL_PRESET_NAME_MAX,
  AUDIO_SPATIAL_PRESET_NOTE_MAX,
  type AudioSpatialConflictPolicy,
  type AudioSpatialPreset,
  type AudioSpatialPresetParams,
  applyAudioSpatialParamsToChain,
  areAudioSpatialParamsEqual,
  audioSpatialPresetActions,
  diffAudioSpatialParams,
  extractAudioSpatialParams,
  filterAndSortAudioSpatialPresets,
  useAudioSpatialPresetStore,
} from "./audioSpatialPresetStore";
import { ElasticWavePitchStudioPanel } from "./ElasticWavePitchStudioPanel";

export interface AudioSpatialPitchPanelProps {
  chain: FairlightAudioChain;
  durationMs: number;
  disabled?: boolean;
  defaultOpen?: boolean;
  /** Optional track identifier to isolate Undo/Redo and A/B snapshots across tracks */
  trackScopeKey?: string;
  /** Optional initial expanded state for the JSON share/exchange drawer */
  defaultExchangeOpen?: boolean;
  onChangeChain: (next: FairlightAudioChain, options?: { immediate?: boolean }) => void;
  className?: string;
}

const MAX_SPATIAL_UNDO_STEPS = 50;
const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";
const MAX_IMPORT_JSON_BYTES = 1_048_576;
const MAX_JSON_DEPTH = 24;
const MAX_JSON_NODES = 10_000;
const SPATIAL_NAME_MAX_BYTES = AUDIO_SPATIAL_PRESET_NAME_MAX * 4;
const SPATIAL_NOTE_MAX_BYTES = AUDIO_SPATIAL_PRESET_NOTE_MAX * 4;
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

function validateSpatialSingleLineText(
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
  if (raw.length > maxChars || Array.from(raw).length > maxChars) {
    return { ok: false, message: `${label}は ${maxChars} 文字以内で入力してください。` };
  }
  if (utf8ByteLength(raw) > maxBytes) {
    return { ok: false, message: `${label}のデータ長が上限（${maxBytes} バイト）を超えています。` };
  }
  return { ok: true };
}

function validateSpatialJsonText(
  rawJson: string,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  if (!rawJson.trim()) {
    return { ok: false, message: "取り込む設定データを入力してください。" };
  }
  if (hasMultiLineControlChar(rawJson)) {
    return { ok: false, message: "設定データに使用できない制御文字が含まれています。" };
  }
  if (utf8ByteLength(rawJson) > MAX_IMPORT_JSON_BYTES) {
    return { ok: false, message: "設定データが上限サイズ（1 MiB）を超えています。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      message: "設定データの形式を読み取れませんでした（JSON が破損しています）。",
    };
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
      return { ok: false, message: "設定データの項目数が上限（10,000 件）を超えています。" };
    }
    if (current.depth > MAX_JSON_DEPTH) {
      return { ok: false, message: "設定データの入れ子が上限（24 階層）を超えています。" };
    }
    const { value, depth, fieldName } = current;
    if (typeof value === "number" && !Number.isFinite(value)) {
      return { ok: false, message: "設定データに非有限の数値が含まれています。" };
    }
    if (
      typeof value === "string" &&
      fieldName !== null &&
      SINGLE_LINE_JSON_FIELDS.has(fieldName) &&
      hasSingleLineControlChar(value)
    ) {
      return {
        ok: false,
        message: `設定データの「${fieldName}」項目に制御文字・改行は使用できません。`,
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
          return { ok: false, message: "設定データに安全でないキー名が含まれています。" };
        }
        if (hasSingleLineControlChar(key)) {
          return { ok: false, message: "設定データのキー名に制御文字・改行は使用できません。" };
        }
        stack.push({ value: record[key], depth: depth + 1, fieldName: key });
      }
    }
  }
  return { ok: true };
}

type SpatialInvalidField = "presetName" | "presetNote" | "presetSearch" | "importJson";

const PAN_SVG_WIDTH = 640;
const PAN_SVG_HEIGHT = 104;
const PAN_PAD_LEFT = 58;
const PAN_PAD_RIGHT = 16;
const PAN_PAD_TOP = 12;
const PAN_PAD_BOTTOM = 22;

const PITCH_QUICK_CHIPS: readonly { id: string; label: string; semitones: number }[] = [
  { id: "minus12", label: "-1オクターブ", semitones: -12 },
  { id: "zero", label: "原音 0", semitones: 0 },
  { id: "plus7", label: "+7 半音", semitones: 7 },
  { id: "plus12", label: "+1オクターブ", semitones: 12 },
] as const;

const PAN_SWEEP_PRESETS: readonly { id: PanSweepPresetId; testKey: string; label: string }[] = [
  { id: "center_hold", testKey: "center", label: "中央固定" },
  { id: "left_to_right", testKey: "l2r", label: "左→右スイープ" },
  { id: "right_to_left", testKey: "r2l", label: "右→左スイープ" },
  { id: "lr_sway", testKey: "sway", label: "左右ゆらぎ" },
  { id: "clear", testKey: "clear", label: "クリア" },
] as const;

function formatPitchReadout(semitones: number, enabled: boolean): string {
  const safe = Number(clampFinite(semitones, -12, 12, 0).toFixed(1));
  if (!enabled || Math.abs(safe) < 1e-4) {
    return "原音 0.0 半音";
  }
  const sign = safe > 0 ? "+" : "";
  return `${sign}${safe.toFixed(1)} 半音`;
}

function formatPanLabel(pan: number): string {
  const pct = Math.round(clampFinite(pan, -1, 1, 0) * 100);
  if (Math.abs(pct) <= 1) return "中央 0%";
  return pct < 0 ? `左 ${Math.abs(pct)}%` : `右 ${pct}%`;
}

function formatTimeSec(timeMs: number): string {
  return `${(Math.max(0, timeMs) / 1000).toFixed(2)}s`;
}

function panValueToSvgY(pan: number): number {
  // -1 (左) at top, 0 (中央) in middle, +1 (右) at bottom
  const plotHeight = PAN_SVG_HEIGHT - PAN_PAD_TOP - PAN_PAD_BOTTOM;
  const norm = (clampFinite(pan, -1, 1, 0) + 1) / 2;
  return PAN_PAD_TOP + norm * plotHeight;
}

function timeMsToSvgX(timeMs: number, safeDurationMs: number): number {
  const plotWidth = PAN_SVG_WIDTH - PAN_PAD_LEFT - PAN_PAD_RIGHT;
  const norm = clampFinite(timeMs / Math.max(1, safeDurationMs), 0, 1, 0);
  return PAN_PAD_LEFT + norm * plotWidth;
}

function normalizePanPointsList(
  points: readonly AutomationKeyframe[],
  safeDurationMs: number,
): AutomationKeyframe[] {
  const sorted = points
    .filter((pt) => Number.isFinite(pt.timeMs) && Number.isFinite(pt.value))
    .map((pt) => ({
      timeMs: Math.max(0, Math.min(safeDurationMs, Math.round(pt.timeMs))),
      value: Number(clampFinite(pt.value, -1, 1, 0).toFixed(3)),
      easing: normalizeAudioPanEasing(pt.easing),
    }))
    .sort((a, b) => a.timeMs - b.timeMs);

  const deduped: AutomationKeyframe[] = [];
  for (const pt of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.timeMs === pt.timeMs) {
      deduped[deduped.length - 1] = pt;
    } else {
      deduped.push(pt);
    }
  }
  return deduped;
}

interface CompactRangeRowProps {
  label: string;
  valueText: string;
  value: number;
  min: number;
  max: number;
  step: number;
  testId: string;
  disabled: boolean;
  binding: StudioRangeSliderBinding;
}

function CompactRangeRow({
  label,
  valueText,
  value,
  min,
  max,
  step,
  testId,
  disabled,
  binding,
}: CompactRangeRowProps) {
  return (
    <label className="block space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="whitespace-nowrap text-[var(--text-secondary)]">{label}</span>
        <span className="whitespace-nowrap font-timecode text-[10px] font-medium text-[var(--text-primary)]">
          {valueText}
        </span>
      </div>
      <input
        type="range"
        data-testid={testId}
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        {...binding}
        className="h-1.5 w-full cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
      />
    </label>
  );
}

export function AudioSpatialPitchPanel({
  chain,
  durationMs,
  disabled = false,
  defaultOpen = false,
  trackScopeKey,
  defaultExchangeOpen = false,
  onChangeChain,
  className = "",
}: AudioSpatialPitchPanelProps) {
  const [isOpen, setIsOpen] = useState<boolean>(defaultOpen);
  const rawUid = useId();
  const importPolicySelectId = `spatial-import-policy-${rawUid.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const panSvgRef = useRef<SVGSVGElement | null>(null);

  const safeDurationMs = Math.max(
    1_000,
    Math.round(Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 10_000),
  );

  // Per-track Undo/Redo and A/B snapshot state
  const [undoPast, setUndoPast] = useState<readonly AudioSpatialPresetParams[]>([]);
  const [undoFuture, setUndoFuture] = useState<readonly AudioSpatialPresetParams[]>([]);
  const [slotA, setSlotA] = useState<AudioSpatialPresetParams | null>(null);
  const [slotB, setSlotB] = useState<AudioSpatialPresetParams | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  // Custom spatial preset store & UI state
  const presetStore = useAudioSpatialPresetStore();
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetNoteDraft, setPresetNoteDraft] = useState("");
  const [presetFavDraft, setPresetFavDraft] = useState(false);
  const [presetSearchQuery, setPresetSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [presetFeedback, setPresetFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  // JSON share drawer state
  const [exchangeOpen, setExchangeOpen] = useState(defaultExchangeOpen);
  const [exportJsonText, setExportJsonText] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importPolicy, setImportPolicy] = useState<AudioSpatialConflictPolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const [invalidFields, setInvalidFields] = useState<ReadonlySet<SpatialInvalidField>>(
    () => new Set(),
  );

  const gestureBaseRef = useRef<AudioSpatialPresetParams | null>(null);
  const lastEmittedRef = useRef<AudioSpatialPresetParams | null>(null);
  const prevTrackScopeRef = useRef<string | undefined>(trackScopeKey);
  const mountedRef = useRef(true);
  const copyInFlightRef = useRef(false);
  const copyScopeGenRef = useRef(0);
  const syncLocksRef = useRef<Set<string>>(new Set());
  const rangeDrafts = useStudioRangeSliderDrafts<string>();

  const setFieldInvalid = (field: SpatialInvalidField, isInvalid: boolean) => {
    setInvalidFields((prev) => {
      if (isInvalid === prev.has(field)) return prev;
      const next = new Set(prev);
      if (isInvalid) next.add(field);
      else next.delete(field);
      return next;
    });
  };

  const clearFieldInvalid = (field: SpatialInvalidField) => {
    setFieldInvalid(field, false);
  };

  const runSyncGuarded = (opKey: string, targetFeedback: "preset" | "exchange", fn: () => void) => {
    if (disabled || syncLocksRef.current.has(opKey)) return;
    syncLocksRef.current.add(opKey);
    try {
      fn();
    } catch {
      const msg = {
        kind: "error" as const,
        text: "操作の処理に失敗しました。入力内容を確認して再度お試しください。",
      };
      if (targetFeedback === "exchange") setExchangeFeedback(msg);
      else setPresetFeedback(msg);
    } finally {
      queueMicrotask(() => {
        syncLocksRef.current.delete(opKey);
      });
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (disabled) {
      rangeDrafts.cancelActive(undefined, true);
    }
  }, [disabled, rangeDrafts]);

  const currentSpatialParams = useMemo(
    () => extractAudioSpatialParams(chain, safeDurationMs),
    [chain, safeDurationMs],
  );

  // Safely reset per-track Undo/Redo and A/B state ONLY on external track switches
  useEffect(() => {
    const scopeChanged = prevTrackScopeRef.current !== trackScopeKey;
    prevTrackScopeRef.current = trackScopeKey;
    if (scopeChanged) {
      copyScopeGenRef.current += 1;
      copyInFlightRef.current = false;
      rangeDrafts.cancelActive(undefined, false);
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      setPresetFeedback(null);
      setExchangeFeedback(null);
      setInvalidFields(new Set());
      gestureBaseRef.current = null;
      lastEmittedRef.current = currentSpatialParams;
      return;
    }
    if (
      lastEmittedRef.current !== null &&
      !areAudioSpatialParamsEqual(currentSpatialParams, lastEmittedRef.current)
    ) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      gestureBaseRef.current = null;
    }
    lastEmittedRef.current = currentSpatialParams;
  }, [currentSpatialParams, rangeDrafts, trackScopeKey]);

  const emitSpatialChange = (nextChain: FairlightAudioChain, immediate: boolean) => {
    if (disabled) return;
    const nextParams = extractAudioSpatialParams(nextChain, safeDurationMs);
    lastEmittedRef.current = nextParams;
    if (!immediate) {
      if (gestureBaseRef.current === null) {
        gestureBaseRef.current = currentSpatialParams;
      }
      onChangeChain(nextChain, { immediate: false });
      return;
    }
    const base = gestureBaseRef.current ?? currentSpatialParams;
    gestureBaseRef.current = null;
    if (!areAudioSpatialParamsEqual(base, nextParams)) {
      setUndoPast((prev) => [...prev, base].slice(-MAX_SPATIAL_UNDO_STEPS));
      setUndoFuture([]);
    }
    onChangeChain(nextChain, { immediate: true });
  };

  const handleUndo = () => {
    runSyncGuarded("undo", "preset", () => {
      if (undoPast.length === 0) return;
      const target = undoPast[undoPast.length - 1];
      setUndoPast((prev) => prev.slice(0, -1));
      setUndoFuture((prev) => [...prev, currentSpatialParams].slice(-MAX_SPATIAL_UNDO_STEPS));
      gestureBaseRef.current = null;
      const nextChain = applyAudioSpatialParamsToChain(chain, target, safeDurationMs);
      lastEmittedRef.current = extractAudioSpatialParams(nextChain, safeDurationMs);
      onChangeChain(nextChain, { immediate: true });
      setPresetFeedback({ kind: "ok", text: "直前の空間設定変更を取り消しました。" });
    });
  };

  const handleRedo = () => {
    runSyncGuarded("redo", "preset", () => {
      if (undoFuture.length === 0) return;
      const target = undoFuture[undoFuture.length - 1];
      setUndoFuture((prev) => prev.slice(0, -1));
      setUndoPast((prev) => [...prev, currentSpatialParams].slice(-MAX_SPATIAL_UNDO_STEPS));
      gestureBaseRef.current = null;
      const nextChain = applyAudioSpatialParamsToChain(chain, target, safeDurationMs);
      lastEmittedRef.current = extractAudioSpatialParams(nextChain, safeDurationMs);
      onChangeChain(nextChain, { immediate: true });
      setPresetFeedback({ kind: "ok", text: "取り消した空間設定変更をやり直しました。" });
    });
  };

  const handleCopySpatial = () => {
    runSyncGuarded("copy-spatial", "preset", () => {
      audioSpatialPresetActions.copyFromChain(chain, safeDurationMs);
      setPresetFeedback({ kind: "ok", text: "現在の空間演出設定一式をコピーしました。" });
    });
  };

  const handlePasteSpatial = () => {
    runSyncGuarded("paste-spatial", "preset", () => {
      const pasted = audioSpatialPresetActions.pasteOntoChain(chain, safeDurationMs);
      if (!pasted) {
        setPresetFeedback({ kind: "error", text: "コピー済みの空間演出設定がありません。" });
        return;
      }
      const pastedParams = extractAudioSpatialParams(pasted, safeDurationMs);
      if (areAudioSpatialParamsEqual(currentSpatialParams, pastedParams)) {
        setPresetFeedback({ kind: "ok", text: "すでに同じ空間演出設定が適用されています。" });
        return;
      }
      emitSpatialChange(pasted, true);
      setPresetFeedback({ kind: "ok", text: "コピー済みの空間演出設定を一括貼り付けしました。" });
    });
  };

  const handleSaveSlotA = () => {
    runSyncGuarded("save-slot-a", "preset", () => {
      setSlotA(currentSpatialParams);
      setActiveSlot("A");
      setPresetFeedback({ kind: "ok", text: "現在の設定を案Aに控えました。" });
    });
  };

  const handleSaveSlotB = () => {
    runSyncGuarded("save-slot-b", "preset", () => {
      setSlotB(currentSpatialParams);
      setActiveSlot("B");
      setPresetFeedback({ kind: "ok", text: "現在の設定を案Bに控えました。" });
    });
  };

  const handleToggleAB = () => {
    runSyncGuarded("ab-toggle", "preset", () => {
      if (!slotA) return;
      if (!slotB) {
        setSlotB(currentSpatialParams);
        setActiveSlot("A");
        emitSpatialChange(applyAudioSpatialParamsToChain(chain, slotA, safeDurationMs), true);
        setPresetFeedback({ kind: "ok", text: "案Aへ切り替えました（調整後を案Bに控え済み）。" });
        return;
      }
      if (activeSlot === "A") {
        setActiveSlot("B");
        emitSpatialChange(applyAudioSpatialParamsToChain(chain, slotB, safeDurationMs), true);
        setPresetFeedback({ kind: "ok", text: "案Bへ切り替えました。" });
      } else {
        setActiveSlot("A");
        emitSpatialChange(applyAudioSpatialParamsToChain(chain, slotA, safeDurationMs), true);
        setPresetFeedback({ kind: "ok", text: "案Aへ切り替えました。" });
      }
    });
  };

  const handleSaveCustomPreset = () => {
    runSyncGuarded("save-preset", "preset", () => {
      const nameCheck = validateSpatialSingleLineText(presetNameDraft, {
        label: "設定名",
        maxChars: AUDIO_SPATIAL_PRESET_NAME_MAX,
        maxBytes: SPATIAL_NAME_MAX_BYTES,
        required: true,
      });
      if (!nameCheck.ok) {
        setFieldInvalid("presetName", true);
        setPresetFeedback({ kind: "error", text: nameCheck.message });
        return;
      }
      const noteCheck = validateSpatialSingleLineText(presetNoteDraft, {
        label: "演出メモ",
        maxChars: AUDIO_SPATIAL_PRESET_NOTE_MAX,
        maxBytes: SPATIAL_NOTE_MAX_BYTES,
      });
      if (!noteCheck.ok) {
        setFieldInvalid("presetNote", true);
        setPresetFeedback({ kind: "error", text: noteCheck.message });
        return;
      }
      clearFieldInvalid("presetName");
      clearFieldInvalid("presetNote");
      const res = audioSpatialPresetActions.savePreset({
        name: presetNameDraft,
        note: presetNoteDraft,
        chain,
        durationMs: safeDurationMs,
        favorite: presetFavDraft,
      });
      if (!res.ok || !res.preset) {
        setFieldInvalid("presetName", true);
        setPresetFeedback({ kind: "error", text: res.error ?? "設定を保存できませんでした。" });
        return;
      }
      setPresetNameDraft("");
      setPresetNoteDraft("");
      setPresetFavDraft(false);
      setPresetFeedback({ kind: "ok", text: `「${res.preset.name}」を保存しました。` });
    });
  };

  const handleApplyCustomPreset = (preset: AudioSpatialPreset) => {
    runSyncGuarded(`apply-preset-${preset.id}`, "preset", () => {
      emitSpatialChange(applyAudioSpatialParamsToChain(chain, preset.params, safeDurationMs), true);
      setPresetFeedback({ kind: "ok", text: `「${preset.name}」を適用しました。` });
    });
  };

  const handleExportJson = () => {
    runSyncGuarded("export-json", "exchange", () => {
      const res = audioSpatialPresetActions.exportToJson();
      if (!res.ok) {
        setExportJsonText("");
        setExchangeFeedback({ kind: "error", text: res.error ?? "書き出しできませんでした。" });
        return;
      }
      setExportJsonText(res.json);
      setExchangeFeedback({
        kind: "ok",
        text: `自作設定 ${res.count}件の共有データを書き出しました。`,
      });
    });
  };

  const handleCopyExportJson = async () => {
    if (disabled || !exportJsonText || copyInFlightRef.current) return;
    const gen = copyScopeGenRef.current;
    copyInFlightRef.current = true;
    try {
      if (
        typeof navigator === "undefined" ||
        typeof navigator.clipboard?.writeText !== "function"
      ) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(exportJsonText);
      if (mountedRef.current && copyScopeGenRef.current === gen) {
        setExchangeFeedback({ kind: "ok", text: "共有データをクリップボードへ複製しました。" });
      }
    } catch {
      if (mountedRef.current && copyScopeGenRef.current === gen) {
        setExchangeFeedback({
          kind: "error",
          text: "クリップボードへ複製できませんでした。下の欄から選択してコピーしてください。",
        });
      }
    } finally {
      if (copyScopeGenRef.current === gen) {
        copyInFlightRef.current = false;
      }
    }
  };

  const handleInputKeyDown = (
    e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    onEnter?: () => void,
    field?: SpatialInvalidField,
    feedbackScope?: "preset" | "exchange",
  ) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") {
      if (field && invalidFields.has(field)) {
        e.preventDefault();
        e.stopPropagation();
        clearFieldInvalid(field);
        if (feedbackScope === "exchange") setExchangeFeedback(null);
        else if (feedbackScope === "preset") setPresetFeedback(null);
        return;
      }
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

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLDetailsElement>) => {
    if (!isOpen || isImeComposingKeyEvent(e) || e.repeat || e.key !== "Escape") return;
    if (isSelectElementTarget(e.target) || rangeDrafts.isAnyDragging()) return;
    const hasVisiblePresetError =
      invalidFields.has("presetName") ||
      invalidFields.has("presetNote") ||
      invalidFields.has("presetSearch");
    const hasVisibleExchangeError = exchangeOpen && invalidFields.has("importJson");
    const hasVisibleExchangeFeedback = exchangeOpen && exchangeFeedback !== null;
    if (
      !presetFeedback &&
      !hasVisibleExchangeFeedback &&
      !hasVisiblePresetError &&
      !hasVisibleExchangeError
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (presetFeedback) setPresetFeedback(null);
    if (hasVisibleExchangeFeedback) setExchangeFeedback(null);
    if (hasVisiblePresetError || hasVisibleExchangeError) {
      setInvalidFields((prev) => {
        const next = new Set(prev);
        next.delete("presetName");
        next.delete("presetNote");
        next.delete("presetSearch");
        if (exchangeOpen) next.delete("importJson");
        return next;
      });
    }
  };

  const handleImportJson = () => {
    runSyncGuarded("import-json", "exchange", () => {
      const jsonCheck = validateSpatialJsonText(importJsonText);
      if (!jsonCheck.ok) {
        setFieldInvalid("importJson", true);
        setExchangeFeedback({ kind: "error", text: jsonCheck.message });
        return;
      }
      const res = audioSpatialPresetActions.importFromJson(importJsonText, importPolicy);
      if (!res.ok) {
        setFieldInvalid("importJson", true);
        setExchangeFeedback({ kind: "error", text: res.error ?? res.summary });
        return;
      }
      const changedCount = res.addedCount + res.overwrittenCount;
      if (changedCount === 0) {
        setFieldInvalid("importJson", true);
        setExchangeFeedback({
          kind: "error",
          text: `${res.summary}（反映された項目は 0 件のため、入力内容は保持しています。）`,
        });
        return;
      }
      clearFieldInvalid("importJson");
      setExchangeFeedback({ kind: "ok", text: res.summary });
    });
  };

  const filteredCustomPresets = useMemo(
    () =>
      filterAndSortAudioSpatialPresets(
        presetStore.presets,
        presetStore.favoriteIds,
        presetSearchQuery,
        favoritesOnly,
      ),
    [presetStore.presets, presetStore.favoriteIds, presetSearchQuery, favoritesOnly],
  );
  const favoriteIdSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);
  const hasClipboard = presetStore.clipboard !== null;
  const abDiffCount = useMemo(() => {
    if (!slotA) return null;
    return diffAudioSpatialParams(slotA, slotB ?? currentSpatialParams).length;
  }, [slotA, slotB, currentSpatialParams]);

  const reverb = chain.spatial.reverb;
  const activeReverbPreset = resolveBackendReverbPreset(reverb);
  const activeReverbPresetLabel =
    BACKEND_REVERB_PRESETS.find((item) => item.id === activeReverbPreset)?.labelJa ?? "ルーム";

  const echo = chain.spatial.delay;
  const effectivePitchSemitones = Number(
    clampFinite(
      chain.pitchTime.pitchSemitones + chain.pitchTime.pitchCents / 100,
      -12,
      12,
      0,
    ).toFixed(1),
  );
  const pitchActive = chain.pitchTime.enabled && Math.abs(effectivePitchSemitones) > 1e-4;

  const panEnabled = chain.panAutomation.enabled;
  const panPoints = useMemo(() => {
    const normalized = normalizePanPointsList(chain.panAutomation.points, safeDurationMs);
    if (normalized.length > 0) return normalized;
    return [
      { timeMs: 0, value: 0, easing: "linear" as const },
      { timeMs: safeDurationMs, value: 0, easing: "linear" as const },
    ];
  }, [chain.panAutomation.points, safeDurationMs]);

  const { panCurvePath, panFillPath } = useMemo(() => {
    const sampleCount = 48;
    const centerY = panValueToSvgY(0);
    const coords: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= sampleCount; i += 1) {
      const tMs = (i / sampleCount) * safeDurationMs;
      const panVal = panEnabled ? evaluatePanAutomationAt(panPoints, tMs) : 0;
      coords.push({
        x: timeMsToSvgX(tMs, safeDurationMs),
        y: panValueToSvgY(panVal),
      });
    }
    const stroke = coords
      .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
      .join(" ");
    const firstX = coords[0]?.x ?? PAN_PAD_LEFT;
    const lastX = coords[coords.length - 1]?.x ?? PAN_SVG_WIDTH - PAN_PAD_RIGHT;
    const fill = `${stroke} L${lastX.toFixed(1)},${centerY.toFixed(1)} L${firstX.toFixed(1)},${centerY.toFixed(1)} Z`;
    return { panCurvePath: stroke, panFillPath: fill };
  }, [panEnabled, panPoints, safeDurationMs]);

  const commitPanPoints = (
    nextPoints: readonly AutomationKeyframe[],
    nextEnabled: boolean,
    immediate: boolean,
  ) => {
    const normalized = normalizePanPointsList(nextPoints, safeDurationMs);
    emitSpatialChange(
      {
        ...chain,
        activePresetId: null,
        panAutomation: {
          enabled: nextEnabled && normalized.length > 0,
          points:
            normalized.length > 0
              ? normalized
              : [
                  { timeMs: 0, value: 0, easing: "linear" },
                  { timeMs: safeDurationMs, value: 0, easing: "linear" },
                ],
        },
      },
      immediate,
    );
  };

  const handleApplyPanPreset = (presetId: PanSweepPresetId) => {
    runSyncGuarded(`pan-preset-${presetId}`, "preset", () => {
      const nextLane = buildPanSweepAutomationLane(presetId, safeDurationMs);
      const nextChain: FairlightAudioChain = {
        ...chain,
        activePresetId: null,
        panAutomation: nextLane,
      };
      if (
        areAudioSpatialParamsEqual(
          currentSpatialParams,
          extractAudioSpatialParams(nextChain, safeDurationMs),
        )
      ) {
        return;
      }
      emitSpatialChange(nextChain, true);
    });
  };

  const handleAddPanPoint = () => {
    runSyncGuarded("pan-add-point", "preset", () => {
      const existing = panEnabled ? panPoints : [];
      const basePoints: AutomationKeyframe[] =
        existing.length > 0
          ? existing
          : [
              { timeMs: 0, value: 0, easing: "smooth" },
              { timeMs: safeDurationMs, value: 0, easing: "smooth" },
            ];
      // Find largest time gap to place the new point cleanly
      let bestTimeMs = Math.round(safeDurationMs * 0.5);
      let bestSpan = -1;
      for (let i = 0; i < basePoints.length - 1; i += 1) {
        const span = basePoints[i + 1].timeMs - basePoints[i].timeMs;
        if (span > bestSpan) {
          bestSpan = span;
          bestTimeMs = Math.round((basePoints[i].timeMs + basePoints[i + 1].timeMs) / 2);
        }
      }
      const interpolatedPan = Number(evaluatePanAutomationAt(basePoints, bestTimeMs).toFixed(2));
      commitPanPoints(
        [...basePoints, { timeMs: bestTimeMs, value: interpolatedPan, easing: "smooth" }],
        true,
        true,
      );
    });
  };

  const handlePanSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || e.button !== 0 || !panSvgRef.current) return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const rect = panSvgRef.current.getBoundingClientRect();
    if (
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      return;
    }
    const svgX = ((e.clientX - rect.left) / rect.width) * PAN_SVG_WIDTH;
    const svgY = ((e.clientY - rect.top) / rect.height) * PAN_SVG_HEIGHT;
    const plotWidth = PAN_SVG_WIDTH - PAN_PAD_LEFT - PAN_PAD_RIGHT;
    const plotHeight = PAN_SVG_HEIGHT - PAN_PAD_TOP - PAN_PAD_BOTTOM;
    const timeRatio = clampFinite((svgX - PAN_PAD_LEFT) / plotWidth, 0, 1, 0.5);
    const panRatio = clampFinite((svgY - PAN_PAD_TOP) / plotHeight, 0, 1, 0.5);
    const nextTimeMs = Math.round(timeRatio * safeDurationMs);
    const nextPan = Number((panRatio * 2 - 1).toFixed(2));

    if (
      panEnabled &&
      panPoints.some((pt) => pt.timeMs === nextTimeMs && Math.abs(pt.value - nextPan) <= 0.005)
    ) {
      return;
    }

    const seedPoints = panEnabled
      ? panPoints
      : [
          { timeMs: 0, value: 0, easing: "smooth" as const },
          { timeMs: safeDurationMs, value: 0, easing: "smooth" as const },
        ];
    commitPanPoints(
      [...seedPoints, { timeMs: nextTimeMs, value: nextPan, easing: "smooth" }],
      true,
      true,
    );
  };

  const handleUpdatePanPoint = (
    index: number,
    patch: Partial<Pick<AutomationKeyframe, "timeMs" | "value" | "easing">>,
    immediate: boolean,
  ) => {
    if (disabled) return;
    const next = panPoints.map((pt, idx) =>
      idx === index
        ? {
            ...pt,
            ...patch,
          }
        : pt,
    );
    commitPanPoints(next, true, immediate);
  };

  const handleRemovePanPoint = (index: number) => {
    runSyncGuarded(`pan-rm-${index}`, "preset", () => {
      if (panPoints.length <= 1) {
        handleApplyPanPreset("clear");
        return;
      }
      const remaining = panPoints.filter((_, idx) => idx !== index);
      commitPanPoints(remaining, true, true);
    });
  };

  const hasAnyActive = reverb.enabled || echo.enabled || pitchActive || panEnabled;
  const panDotKey = createKeyDeduper();
  const panRowKey = createKeyDeduper();
  const panDraftKey = createKeyDeduper();
  const customPresetKey = createKeyDeduper();

  return (
    <details
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
      onKeyDown={handlePanelKeyDown}
      data-testid="audio-spatial-pitch-panel"
      data-panel-open={isOpen ? "true" : "false"}
      data-reverb-enabled={reverb.enabled ? "true" : "false"}
      data-reverb-preset={activeReverbPreset}
      data-echo-enabled={echo.enabled ? "true" : "false"}
      data-echo-pingpong={echo.pingPong ? "true" : "false"}
      data-pitch-semitones={effectivePitchSemitones}
      data-pan-enabled={panEnabled ? "true" : "false"}
      className={`min-w-0 max-w-full shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      <summary
        data-testid="audio-spatial-pitch-summary"
        className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-2 gap-y-1 bg-[var(--bg-surface)] px-2.5 py-1.5 select-none hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Sparkles className="h-3 w-3 shrink-0 text-[var(--tone-purple-fg)]" />
          <span className="truncate text-[10px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
            空間リバーブ・エコー・音程・左右定位
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {reverb.enabled && (
            <span
              data-testid="spatial-summary-reverb-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-[1px] text-[10px] font-medium text-[var(--tone-purple-fg)]"
            >
              残響: {activeReverbPresetLabel}
            </span>
          )}
          {echo.enabled && (
            <span
              data-testid="spatial-summary-echo-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-[1px] text-[10px] font-medium text-[var(--tone-cyan-fg)]"
            >
              エコー{echo.pingPong ? "・ピンポン" : ""} {Math.round(echo.delayMs)}ms
            </span>
          )}
          {pitchActive && (
            <span
              data-testid="spatial-summary-pitch-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-[1px] text-[10px] font-medium text-[var(--tone-amber-fg)]"
            >
              音程{" "}
              {effectivePitchSemitones > 0
                ? `+${effectivePitchSemitones}`
                : effectivePitchSemitones}
              半音
            </span>
          )}
          {panEnabled && (
            <span
              data-testid="spatial-summary-pan-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-[1px] text-[10px] font-medium text-[var(--tone-emerald-fg)]"
            >
              左右定位 {panPoints.length}点
            </span>
          )}
          {!hasAnyActive && (
            <span className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] text-[10px] text-[var(--text-muted)]">
              待機中（作品へ自動同期）
            </span>
          )}
        </div>
      </summary>

      <div
        data-testid="audio-spatial-pitch-body"
        className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2"
      >
        {/* Quick Ops Bar: Copy / Paste / Undo / Redo / A-B Compare */}
        <div
          data-testid="spatial-quick-ops-bar"
          className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
        >
          <button
            type="button"
            disabled={disabled}
            data-testid="spatial-copy-btn"
            onClick={handleCopySpatial}
            className={`flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <ClipboardCopy className="h-3 w-3 shrink-0" />
            <span>コピー</span>
          </button>
          <button
            type="button"
            disabled={disabled || !hasClipboard}
            data-testid="spatial-paste-btn"
            onClick={handlePasteSpatial}
            className={`flex items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              hasClipboard
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            <ClipboardPaste className="h-3 w-3 shrink-0" />
            <span>貼付</span>
          </button>
          <button
            type="button"
            disabled={disabled || undoPast.length === 0}
            data-testid="spatial-undo-btn"
            onClick={handleUndo}
            className={`flex items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <Undo2 className="h-3 w-3 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            disabled={disabled || undoFuture.length === 0}
            data-testid="spatial-redo-btn"
            onClick={handleRedo}
            className={`flex items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <Redo2 className="h-3 w-3 shrink-0" />
            <span>やり直す</span>
          </button>

          <div className="flex flex-wrap items-center gap-1 sm:ml-auto">
            <button
              type="button"
              disabled={disabled}
              data-testid="spatial-save-a-btn"
              aria-pressed={activeSlot === "A"}
              onClick={handleSaveSlotA}
              className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
                activeSlot === "A"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              案A保存{slotA ? "・済" : ""}
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="spatial-save-b-btn"
              aria-pressed={activeSlot === "B"}
              onClick={handleSaveSlotB}
              className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
                activeSlot === "B"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              案B保存{slotB ? "・済" : ""}
            </button>
            <button
              type="button"
              disabled={disabled || !slotA}
              data-testid="spatial-ab-toggle"
              aria-pressed={activeSlot === "B"}
              onClick={handleToggleAB}
              className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
                slotA
                  ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
              }`}
            >
              {slotA
                ? activeSlot === "A"
                  ? "比較切替（案A）"
                  : activeSlot === "B"
                    ? "比較切替（案B）"
                    : "A/B切替"
                : "A/B（未保存）"}
            </button>
            {abDiffCount !== null && (
              <span
                data-testid="spatial-ab-diff-badge"
                className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
              >
                {abDiffCount === 0 ? "同一" : `差分 ${abDiffCount}項目`}
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
          {/* 1. 空間リバーブ */}
          <section
            data-testid="spatial-reverb-card"
            aria-label="空間リバーブ"
            className="flex min-w-0 flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--border-subtle)] pb-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <Sparkles className="h-3 w-3 shrink-0 text-[var(--tone-purple-fg)]" />
                <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                  空間リバーブ
                </span>
                <span className="truncate text-[10px] text-[var(--text-muted)]">ステレオ残響</span>
              </div>
              <button
                type="button"
                data-testid="spatial-reverb-toggle"
                aria-label="空間リバーブ有効切替"
                aria-pressed={reverb.enabled}
                disabled={disabled}
                onClick={() =>
                  runSyncGuarded("reverb-toggle", "preset", () =>
                    emitSpatialChange(
                      applyInteractiveReverbEdit(chain, { enabled: !reverb.enabled }),
                      true,
                    ),
                  )
                }
                className={`flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-semibold ${DISABLED_CONTROL_CLS} ${
                  reverb.enabled
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                }`}
              >
                <Power className="h-2.5 w-2.5 shrink-0" />
                <span>{reverb.enabled ? "有効" : "無効"}</span>
              </button>
            </div>

            <fieldset
              aria-label="リバーブ空間プリセット"
              className="m-0 grid grid-cols-2 gap-1 border-0 p-0 sm:grid-cols-4"
            >
              {BACKEND_REVERB_PRESETS.map((preset) => {
                const active = activeReverbPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`spatial-reverb-preset-${preset.id}`}
                    aria-pressed={active}
                    disabled={disabled}
                    onClick={() =>
                      runSyncGuarded(`reverb-preset-${preset.id}`, "preset", () => {
                        const nextChain = applyBackendReverbPresetToChain(chain, preset.id);
                        if (
                          areAudioSpatialParamsEqual(
                            currentSpatialParams,
                            extractAudioSpatialParams(nextChain, safeDurationMs),
                          )
                        ) {
                          return;
                        }
                        emitSpatialChange(nextChain, true);
                      })
                    }
                    className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
                      active && reverb.enabled
                        ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] font-semibold text-[var(--tone-purple-fg)]"
                        : active
                          ? "border-dashed border-[var(--tone-purple-border)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {preset.labelJa}
                  </button>
                );
              })}
            </fieldset>

            <div className="grid grid-cols-1 gap-x-3 gap-y-1.5 sm:grid-cols-2">
              {(() => {
                const wetCommitted = Math.round(reverb.wetMix * 100);
                const wetDisplay = rangeDrafts.getValue("reverb-wet", wetCommitted);
                const decayCommitted = Number(
                  clampFinite(reverb.decaySec, 0.1, 6.0, 1.2).toFixed(1),
                );
                const decayDisplay = rangeDrafts.getValue("reverb-decay", decayCommitted);
                const dampCommitted = Math.round(reverb.damping * 100);
                const dampDisplay = rangeDrafts.getValue("reverb-damping", dampCommitted);
                const preDelayCommitted = Math.round(clampFinite(reverb.preDelayMs, 0, 120, 12));
                const preDelayDisplay = rangeDrafts.getValue("reverb-predelay", preDelayCommitted);
                return (
                  <>
                    <CompactRangeRow
                      label="残響ミックス"
                      valueText={`${wetDisplay}%`}
                      value={wetDisplay}
                      min={0}
                      max={100}
                      step={1}
                      testId="spatial-reverb-wet-slider"
                      disabled={disabled}
                      binding={rangeDrafts.bindRange(
                        "reverb-wet",
                        wetCommitted,
                        "reverb-wet",
                        (next) =>
                          emitSpatialChange(
                            applyInteractiveReverbEdit(chain, { wetMix: next / 100 }),
                            true,
                          ),
                      )}
                    />
                    <CompactRangeRow
                      label="残響時間 (秒)"
                      valueText={`${decayDisplay.toFixed(1)} 秒`}
                      value={decayDisplay}
                      min={0.1}
                      max={6.0}
                      step={0.1}
                      testId="spatial-reverb-decay-slider"
                      disabled={disabled}
                      binding={rangeDrafts.bindRange(
                        "reverb-decay",
                        decayCommitted,
                        "reverb-decay",
                        (next) =>
                          emitSpatialChange(
                            applyInteractiveReverbEdit(chain, { decaySec: next }),
                            true,
                          ),
                      )}
                    />
                    <CompactRangeRow
                      label="高域減衰"
                      valueText={`${dampDisplay}%`}
                      value={dampDisplay}
                      min={0}
                      max={100}
                      step={1}
                      testId="spatial-reverb-damping-slider"
                      disabled={disabled}
                      binding={rangeDrafts.bindRange(
                        "reverb-damping",
                        dampCommitted,
                        "reverb-damping",
                        (next) =>
                          emitSpatialChange(
                            applyInteractiveReverbEdit(chain, { damping: next / 100 }),
                            true,
                          ),
                      )}
                    />
                    <CompactRangeRow
                      label="プリディレイ (ms)"
                      valueText={`${Math.round(preDelayDisplay)} ms`}
                      value={preDelayDisplay}
                      min={0}
                      max={120}
                      step={1}
                      testId="spatial-reverb-predelay-slider"
                      disabled={disabled}
                      binding={rangeDrafts.bindRange(
                        "reverb-predelay",
                        preDelayCommitted,
                        "reverb-predelay",
                        (next) =>
                          emitSpatialChange(
                            applyInteractiveReverbEdit(chain, { preDelayMs: next }),
                            true,
                          ),
                      )}
                    />
                  </>
                );
              })()}
            </div>
          </section>

          {/* 2. ステレオエコー */}
          <section
            data-testid="spatial-echo-card"
            aria-label="ステレオエコー"
            className="flex min-w-0 flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--border-subtle)] pb-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <Radio className="h-3 w-3 shrink-0 text-[var(--tone-cyan-fg)]" />
                <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                  ステレオエコー
                </span>
                <span className="truncate text-[10px] text-[var(--text-muted)]">
                  反響・ピンポン
                </span>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="spatial-echo-pingpong-toggle"
                  aria-label="ピンポン反響切替"
                  aria-pressed={echo.pingPong}
                  disabled={disabled}
                  onClick={() =>
                    runSyncGuarded("echo-pingpong-toggle", "preset", () =>
                      emitSpatialChange(
                        applyInteractiveEchoEdit(chain, { pingPong: !echo.pingPong }),
                        true,
                      ),
                    )
                  }
                  className={`flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-semibold ${DISABLED_CONTROL_CLS} ${
                    echo.pingPong
                      ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  <span>ピンポン反響: {echo.pingPong ? "有効" : "無効"}</span>
                </button>
                <button
                  type="button"
                  data-testid="spatial-echo-toggle"
                  aria-label="ステレオエコー有効切替"
                  aria-pressed={echo.enabled}
                  disabled={disabled}
                  onClick={() =>
                    runSyncGuarded("echo-toggle", "preset", () =>
                      emitSpatialChange(
                        applyInteractiveEchoEdit(chain, { enabled: !echo.enabled }),
                        true,
                      ),
                    )
                  }
                  className={`flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-semibold ${DISABLED_CONTROL_CLS} ${
                    echo.enabled
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                  }`}
                >
                  <Power className="h-2.5 w-2.5 shrink-0" />
                  <span>{echo.enabled ? "有効" : "無効"}</span>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              {(() => {
                const delayCommitted = Math.round(clampFinite(echo.delayMs, 40, 1_500, 250));
                const delayDisplay = rangeDrafts.getValue("echo-delay", delayCommitted);
                const fbCommitted = Math.round(clampFinite(echo.feedback, 0, 0.85, 0.35) * 100);
                const fbDisplay = rangeDrafts.getValue("echo-feedback", fbCommitted);
                const echoWetCommitted = Math.round(clampFinite(echo.wetMix, 0, 1, 0.3) * 100);
                const echoWetDisplay = rangeDrafts.getValue("echo-wet", echoWetCommitted);
                return (
                  <>
                    <CompactRangeRow
                      label="遅延時間 (ms)"
                      valueText={`${Math.round(delayDisplay)} ms`}
                      value={delayDisplay}
                      min={40}
                      max={1_500}
                      step={5}
                      testId="spatial-echo-delay-slider"
                      disabled={disabled}
                      binding={rangeDrafts.bindRange(
                        "echo-delay",
                        delayCommitted,
                        "echo-delay",
                        (next) =>
                          emitSpatialChange(
                            applyInteractiveEchoEdit(chain, { delayMs: next }),
                            true,
                          ),
                      )}
                    />
                    <CompactRangeRow
                      label="繰り返し量"
                      valueText={`${Math.round(fbDisplay)}%`}
                      value={fbDisplay}
                      min={0}
                      max={85}
                      step={1}
                      testId="spatial-echo-feedback-slider"
                      disabled={disabled}
                      binding={rangeDrafts.bindRange(
                        "echo-feedback",
                        fbCommitted,
                        "echo-feedback",
                        (next) =>
                          emitSpatialChange(
                            applyInteractiveEchoEdit(chain, { feedback: next / 100 }),
                            true,
                          ),
                      )}
                    />
                    <CompactRangeRow
                      label="エコー音量"
                      valueText={`${Math.round(echoWetDisplay)}%`}
                      value={echoWetDisplay}
                      min={0}
                      max={100}
                      step={1}
                      testId="spatial-echo-wet-slider"
                      disabled={disabled}
                      binding={rangeDrafts.bindRange(
                        "echo-wet",
                        echoWetCommitted,
                        "echo-wet",
                        (next) =>
                          emitSpatialChange(
                            applyInteractiveEchoEdit(chain, { wetMix: next / 100 }),
                            true,
                          ),
                      )}
                    />
                  </>
                );
              })()}
            </div>
          </section>

          {/* 3. 音程調整（尺維持） */}
          <section
            data-testid="spatial-pitch-card"
            aria-label="音程調整（尺維持）"
            className="flex min-w-0 flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--border-subtle)] pb-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <Music className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
                <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                  音程調整（尺維持）
                </span>
              </div>
              <span
                data-testid="spatial-pitch-readout"
                className={`whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] font-timecode text-[10px] font-semibold ${
                  pitchActive
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-subbar)] text-[var(--text-muted)]"
                }`}
              >
                {formatPitchReadout(effectivePitchSemitones, chain.pitchTime.enabled)}
              </span>
            </div>

            {(() => {
              const pitchDisplay = rangeDrafts.getValue("pitch-semitones", effectivePitchSemitones);
              return (
                <CompactRangeRow
                  label="音程 (半音)"
                  valueText={`${pitchDisplay > 0 ? "+" : ""}${pitchDisplay.toFixed(1)} 半音`}
                  value={pitchDisplay}
                  min={-12}
                  max={12}
                  step={0.5}
                  testId="spatial-pitch-slider"
                  disabled={disabled}
                  binding={rangeDrafts.bindRange(
                    "pitch-semitones",
                    effectivePitchSemitones,
                    "pitch-semitones",
                    (next) => emitSpatialChange(applyInteractivePitchEdit(chain, next), true),
                  )}
                />
              );
            })()}

            <fieldset
              aria-label="音程クイック切替"
              className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            >
              {PITCH_QUICK_CHIPS.map((chip) => {
                const isSelected =
                  chip.semitones === 0
                    ? !pitchActive
                    : pitchActive && Math.abs(effectivePitchSemitones - chip.semitones) < 0.05;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    data-testid={`spatial-pitch-chip-${chip.id}`}
                    aria-pressed={isSelected}
                    disabled={disabled}
                    onClick={() =>
                      runSyncGuarded(`pitch-chip-${chip.id}`, "preset", () => {
                        const nextChain = applyInteractivePitchEdit(chain, chip.semitones);
                        if (
                          areAudioSpatialParamsEqual(
                            currentSpatialParams,
                            extractAudioSpatialParams(nextChain, safeDurationMs),
                          )
                        ) {
                          return;
                        }
                        emitSpatialChange(nextChain, true);
                      })
                    }
                    className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
                      isSelected
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </fieldset>
          </section>

          {/* 4. 左右定位（パン）オートメーション */}
          <section
            data-testid="spatial-pan-card"
            aria-label="左右定位（パン）オートメーション"
            className="flex min-w-0 flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--border-subtle)] pb-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <Compass className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                <span className="min-w-0 truncate text-[10px] font-semibold text-[var(--text-primary)]">
                  左右定位（パン）オートメーション
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <span
                  data-testid="spatial-pan-point-count"
                  className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
                >
                  {panEnabled ? `${panPoints.length}点` : "固定"}
                </span>
                <button
                  type="button"
                  data-testid="spatial-pan-toggle"
                  aria-label="左右定位オートメーション有効切替"
                  aria-pressed={panEnabled}
                  disabled={disabled}
                  onClick={() =>
                    runSyncGuarded("pan-toggle", "preset", () =>
                      commitPanPoints(panPoints, !panEnabled, true),
                    )
                  }
                  className={`flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-semibold ${DISABLED_CONTROL_CLS} ${
                    panEnabled
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                  }`}
                >
                  <Power className="h-2.5 w-2.5 shrink-0" />
                  <span>{panEnabled ? "有効" : "無効"}</span>
                </button>
              </div>
            </div>

            {/* Interactive Mini L-C-R Pan Curve SVG */}
            <div className="overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] p-1">
              <svg
                ref={panSvgRef}
                data-testid="spatial-pan-svg"
                data-pan-enabled={panEnabled ? "true" : "false"}
                data-pan-point-count={panEnabled ? panPoints.length : 0}
                viewBox={`0 0 ${PAN_SVG_WIDTH} ${PAN_SVG_HEIGHT}`}
                role="img"
                aria-label="左右定位パンカーブプレビュー（クリックで変化点追加）"
                onPointerDown={handlePanSvgPointerDown}
                style={{ aspectRatio: `${PAN_SVG_WIDTH} / ${PAN_SVG_HEIGHT}` }}
                className={`block h-auto max-h-[120px] w-full select-none ${
                  disabled ? "cursor-default" : "cursor-crosshair"
                }`}
              >
                <rect
                  x={0}
                  y={0}
                  width={PAN_SVG_WIDTH}
                  height={PAN_SVG_HEIGHT}
                  fill="var(--meter-well-bg)"
                />
                <rect
                  x={PAN_PAD_LEFT}
                  y={PAN_PAD_TOP}
                  width={PAN_SVG_WIDTH - PAN_PAD_LEFT - PAN_PAD_RIGHT}
                  height={PAN_SVG_HEIGHT - PAN_PAD_TOP - PAN_PAD_BOTTOM}
                  fill="#13161b"
                  stroke="#2d3340"
                  strokeWidth="1"
                />
                {/* L / C / R horizontal reference lines */}
                {[
                  { pan: -1, label: "-100% 左" },
                  { pan: 0, label: "中央" },
                  { pan: 1, label: "+100% 右" },
                ].map((tick) => {
                  const y = panValueToSvgY(tick.pan);
                  return (
                    <g key={tick.label}>
                      <line
                        x1={PAN_PAD_LEFT}
                        y1={y}
                        x2={PAN_SVG_WIDTH - PAN_PAD_RIGHT}
                        y2={y}
                        stroke={tick.pan === 0 ? "#64748b" : "#252b36"}
                        strokeWidth={tick.pan === 0 ? "1" : "0.75"}
                        strokeDasharray={tick.pan === 0 ? "3 3" : undefined}
                      />
                      <text
                        x={PAN_PAD_LEFT - 5}
                        y={y + 3.5}
                        textAnchor="end"
                        fill={tick.pan === 0 ? "#e2e8f0" : "#cbd5e1"}
                        fontSize="10"
                        fontFamily="JetBrains Mono, ui-monospace, monospace"
                      >
                        {tick.label}
                      </text>
                    </g>
                  );
                })}

                {/* Shaded area & curve */}
                {panEnabled && <path d={panFillPath} fill="#3fb97a" fillOpacity="0.16" />}
                <path
                  data-testid="spatial-pan-curve-path"
                  d={panCurvePath}
                  fill="none"
                  stroke={panEnabled ? "#3fb97a" : "#64748b"}
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={panEnabled ? undefined : "4 3"}
                />

                {/* Pan keyframe dots */}
                {panEnabled &&
                  panPoints.map((pt, idx) => (
                    <circle
                      key={panDotKey(`pan-dot-${pt.timeMs}`)}
                      data-testid={`spatial-pan-svg-point-${idx}`}
                      data-offset-ms={pt.timeMs}
                      data-pan-value={pt.value}
                      cx={timeMsToSvgX(pt.timeMs, safeDurationMs)}
                      cy={panValueToSvgY(pt.value)}
                      r="3.8"
                      fill="#0d1117"
                      stroke="#4ade80"
                      strokeWidth="1.8"
                    />
                  ))}

                <text
                  x={PAN_PAD_LEFT}
                  y={PAN_SVG_HEIGHT - 6}
                  textAnchor="start"
                  fill="#cbd5e1"
                  fontSize="10"
                  fontFamily="JetBrains Mono, ui-monospace, monospace"
                >
                  0.0s
                </text>
                <text
                  x={PAN_SVG_WIDTH - PAN_PAD_RIGHT}
                  y={PAN_SVG_HEIGHT - 6}
                  textAnchor="end"
                  fill="#cbd5e1"
                  fontSize="10"
                  fontFamily="JetBrains Mono, ui-monospace, monospace"
                >
                  {(safeDurationMs / 1000).toFixed(1)}s
                </text>
              </svg>
            </div>

            {/* Quick Pan Sweep Presets */}
            <fieldset
              aria-label="左右定位スイーププリセット"
              className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            >
              {PAN_SWEEP_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`spatial-pan-preset-${preset.testKey}`}
                  disabled={disabled}
                  onClick={() => handleApplyPanPreset(preset.id)}
                  className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                >
                  {preset.label}
                </button>
              ))}
              <button
                type="button"
                data-testid="spatial-pan-add-point"
                disabled={disabled}
                onClick={handleAddPanPoint}
                className={`ml-auto flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-strong)] ${DISABLED_CONTROL_CLS}`}
              >
                <Plus className="h-2.5 w-2.5 shrink-0" />
                <span>変化点を追加</span>
              </button>
            </fieldset>

            {/* Keyframe Editor Rows */}
            {panEnabled && (
              <div
                data-testid="spatial-pan-keyframe-list"
                className="max-h-[132px] space-y-1 overflow-y-auto border-t border-[var(--border-subtle)] pt-1.5"
              >
                {panPoints.map((pt, idx) => {
                  const kfKey = panDraftKey(`pan-kf-${pt.timeMs}`);
                  const committedPct = Math.round(pt.value * 100);
                  const displayPct = rangeDrafts.getValue(kfKey, committedPct);
                  return (
                    <div
                      key={panRowKey(`pan-kf-row-${pt.timeMs}`)}
                      data-testid={`spatial-pan-kf-row-${idx}`}
                      className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1 text-[10px]"
                    >
                      <span className="w-[38px] shrink-0 whitespace-nowrap font-timecode text-[var(--text-muted)]">
                        {formatTimeSec(pt.timeMs)}
                      </span>
                      <input
                        type="range"
                        data-testid={`spatial-pan-kf-slider-${idx}`}
                        aria-label={`変化点 ${idx + 1} の左右定位`}
                        min={-100}
                        max={100}
                        step={5}
                        value={displayPct}
                        disabled={disabled}
                        {...rangeDrafts.bindRange(kfKey, committedPct, kfKey, (nextPct) =>
                          handleUpdatePanPoint(idx, { value: nextPct / 100 }, true),
                        )}
                        className="h-1 min-w-[72px] flex-1 cursor-pointer accent-[var(--status-ok)] disabled:cursor-not-allowed disabled:opacity-100"
                      />
                      <span className="w-[46px] shrink-0 whitespace-nowrap text-right font-timecode text-[10px] text-[var(--text-primary)]">
                        {formatPanLabel(displayPct / 100)}
                      </span>
                      <select
                        data-testid={`spatial-pan-kf-easing-${idx}`}
                        aria-label={`変化点 ${idx + 1} の補間カーブ`}
                        value={normalizeAudioPanEasing(pt.easing)}
                        disabled={disabled}
                        onChange={(e) =>
                          handleUpdatePanPoint(
                            idx,
                            {
                              easing: normalizeAudioPanEasing(
                                e.currentTarget.value,
                              ) as AudioPanEasing,
                            },
                            true,
                          )
                        }
                        className={`h-[20px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] ${DISABLED_CONTROL_CLS}`}
                      >
                        {AUDIO_PAN_EASING_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.labelJa}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        data-testid={`spatial-pan-kf-remove-${idx}`}
                        aria-label={`変化点 ${idx + 1} を削除`}
                        disabled={disabled}
                        onClick={() => handleRemovePanPoint(idx)}
                        className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CONTROL_CLS}`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Custom Spatial Presets Manager & JSON Share Drawer */}
        <section
          data-testid="spatial-custom-presets-section"
          aria-label="自作の空間演出設定"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1 whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
              <FolderCog className="h-3 w-3 shrink-0 text-[var(--tone-purple-fg)]" />
              <span>自作の空間演出設定（{presetStore.presets.length}）</span>
            </span>
            <button
              type="button"
              disabled={disabled}
              data-testid="spatial-exchange-toggle"
              aria-expanded={exchangeOpen}
              onClick={() => setExchangeOpen((prev) => !prev)}
              className={`whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
                exchangeOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              共有・入出力
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5">
            <input
              type="text"
              disabled={disabled}
              value={presetNameDraft}
              data-testid="spatial-preset-name-input"
              placeholder="設定名（例: 回想シーン・柔らか残響）"
              aria-label="自作空間設定の名前"
              aria-invalid={invalidFields.has("presetName") || undefined}
              onChange={(e) => {
                setPresetNameDraft(e.target.value);
                if (invalidFields.has("presetName")) clearFieldInvalid("presetName");
              }}
              onKeyDown={(e) =>
                handleInputKeyDown(e, handleSaveCustomPreset, "presetName", "preset")
              }
              className={`min-w-[min(140px,100%)] flex-1 rounded-[2px] border bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${
                invalidFields.has("presetName")
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)]"
              } ${DISABLED_CONTROL_CLS}`}
            />
            <input
              type="text"
              disabled={disabled}
              value={presetNoteDraft}
              data-testid="spatial-preset-note-input"
              placeholder="演出メモ（場面・用途）"
              aria-label="演出メモ"
              aria-invalid={invalidFields.has("presetNote") || undefined}
              onChange={(e) => {
                setPresetNoteDraft(e.target.value);
                if (invalidFields.has("presetNote")) clearFieldInvalid("presetNote");
              }}
              onKeyDown={(e) =>
                handleInputKeyDown(e, handleSaveCustomPreset, "presetNote", "preset")
              }
              className={`min-w-[min(130px,100%)] flex-1 rounded-[2px] border bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${
                invalidFields.has("presetNote")
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-subtle)]"
              } ${DISABLED_CONTROL_CLS}`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="spatial-preset-draft-fav-toggle"
              aria-pressed={presetFavDraft}
              aria-label="保存時にお気に入り固定"
              onClick={() => setPresetFavDraft((prev) => !prev)}
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border ${DISABLED_CONTROL_CLS} ${
                presetFavDraft
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Star className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="spatial-preset-save-btn"
              onClick={handleSaveCustomPreset}
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-medium text-[var(--accent-on-solid)] ${DISABLED_CONTROL_CLS}`}
            >
              <Save className="h-3 w-3 shrink-0" />
              <span>保存</span>
            </button>
          </div>

          {presetFeedback && (
            <p
              data-testid="spatial-preset-feedback"
              role={presetFeedback.kind === "error" ? "alert" : "status"}
              aria-live={presetFeedback.kind === "error" ? "assertive" : "polite"}
              className={`m-0 rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${
                presetFeedback.kind === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-subbar)] text-[var(--text-secondary)]"
              }`}
            >
              {presetFeedback.text}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-1">
            <div className="relative min-w-[min(140px,100%)] flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
              />
              <input
                type="search"
                disabled={disabled}
                value={presetSearchQuery}
                data-testid="spatial-preset-search-input"
                placeholder="設定名・メモ・効果で検索"
                aria-label="自作空間設定を検索"
                aria-invalid={invalidFields.has("presetSearch") || undefined}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setPresetSearchQuery(nextVal);
                  const check = validateSpatialSingleLineText(nextVal, {
                    label: "検索語",
                    maxChars: AUDIO_SPATIAL_PRESET_NAME_MAX,
                    maxBytes: SPATIAL_NAME_MAX_BYTES,
                  });
                  if (!check.ok) {
                    setFieldInvalid("presetSearch", true);
                    setPresetFeedback({ kind: "error", text: check.message });
                  } else if (invalidFields.has("presetSearch")) {
                    clearFieldInvalid("presetSearch");
                  }
                }}
                onKeyDown={(e) =>
                  handleInputKeyDown(
                    e,
                    () => {
                      const check = validateSpatialSingleLineText(presetSearchQuery, {
                        label: "検索語",
                        maxChars: AUDIO_SPATIAL_PRESET_NAME_MAX,
                        maxBytes: SPATIAL_NAME_MAX_BYTES,
                      });
                      if (!check.ok) {
                        setFieldInvalid("presetSearch", true);
                        setPresetFeedback({ kind: "error", text: check.message });
                      } else {
                        clearFieldInvalid("presetSearch");
                      }
                    },
                    "presetSearch",
                    "preset",
                  )
                }
                className={`w-full rounded-[2px] border bg-[var(--bg-subbar)] py-1 pr-1.5 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${
                  invalidFields.has("presetSearch")
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-subtle)]"
                } ${DISABLED_CONTROL_CLS}`}
              />
            </div>
            <button
              type="button"
              disabled={disabled}
              data-testid="spatial-preset-fav-filter"
              aria-pressed={favoritesOnly}
              onClick={() => setFavoritesOnly((prev) => !prev)}
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 py-1 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
                favoritesOnly
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Star className="h-3 w-3 shrink-0" />
              <span>お気に入り</span>
            </button>
          </div>

          {filteredCustomPresets.length === 0 ? (
            <p
              data-testid="spatial-custom-presets-empty"
              className="m-0 rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
            >
              {presetStore.presets.length === 0
                ? "まだ自作の空間演出設定がありません。残響・エコー・音程・左右定位をまとめて保存できます。"
                : "条件に一致する自作設定はありません。"}
            </p>
          ) : (
            <ul
              data-testid="spatial-custom-presets-list"
              className="m-0 grid max-h-48 list-none grid-cols-1 gap-1.5 overflow-y-auto p-0 lg:grid-cols-2"
            >
              {filteredCustomPresets.map((preset) => {
                const isFav = favoriteIdSet.has(preset.id);
                const badges: string[] = [];
                if (preset.params.reverb.enabled) badges.push("残響");
                if (preset.params.delay.enabled) badges.push("エコー");
                if (preset.params.pitch.enabled) badges.push("音程");
                if (preset.params.panAutomation.enabled) badges.push("定位");
                return (
                  <li
                    key={customPresetKey(preset.id)}
                    data-testid="spatial-custom-preset-item"
                    className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
                  >
                    <div className="flex min-w-0 items-center justify-between gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                        {preset.name}
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        {badges.map((badge) => (
                          <span
                            key={badge}
                            className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-muted)]"
                          >
                            {badge}
                          </span>
                        ))}
                      </div>
                    </div>
                    {preset.note && (
                      <p className="m-0 break-words text-[10px] leading-snug text-[var(--text-muted)]">
                        {preset.note}
                      </p>
                    )}
                    <div className="flex items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="spatial-custom-preset-fav-btn"
                        aria-pressed={isFav}
                        aria-label={`${preset.name}をお気に入り切替`}
                        onClick={() =>
                          runSyncGuarded(`fav-${preset.id}`, "preset", () =>
                            audioSpatialPresetActions.toggleFavorite(preset.id),
                          )
                        }
                        className={`flex h-5 w-5 items-center justify-center rounded-[2px] border ${DISABLED_CONTROL_CLS} ${
                          isFav
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className="h-2.5 w-2.5" />
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="spatial-custom-preset-apply-btn"
                        onClick={() => handleApplyCustomPreset(preset)}
                        className={`whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
                      >
                        適用
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="spatial-custom-preset-delete-btn"
                        aria-label={`${preset.name}を削除`}
                        onClick={() =>
                          runSyncGuarded(`del-${preset.id}`, "preset", () => {
                            audioSpatialPresetActions.deletePreset(preset.id);
                            setPresetFeedback({
                              kind: "ok",
                              text: `「${preset.name}」を削除しました。`,
                            });
                          })
                        }
                        className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CONTROL_CLS}`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {exchangeOpen && (
            <div
              data-testid="spatial-exchange-drawer"
              className="min-w-0 max-w-full space-y-1.5 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                  空間演出設定集の共有データ（JSON）
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={disabled}
                    data-testid="spatial-export-json-btn"
                    onClick={handleExportJson}
                    className={`flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    <span>書き出し</span>
                  </button>
                  <button
                    type="button"
                    disabled={disabled || !exportJsonText}
                    data-testid="spatial-copy-json-btn"
                    onClick={handleCopyExportJson}
                    className={`whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                  >
                    複製
                  </button>
                </div>
              </div>

              {exportJsonText && (
                <textarea
                  readOnly
                  rows={4}
                  disabled={disabled}
                  value={exportJsonText}
                  data-testid="spatial-export-json-textarea"
                  aria-label="書き出した空間演出設定データ"
                  onKeyDown={(e) => handleInputKeyDown(e)}
                  className={`font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none ${DISABLED_CONTROL_CLS}`}
                />
              )}

              <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <label
                    htmlFor={importPolicySelectId}
                    className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
                  >
                    重複時の扱い
                  </label>
                  <select
                    id={importPolicySelectId}
                    disabled={disabled}
                    value={importPolicy}
                    data-testid="spatial-import-policy-select"
                    onChange={(e) => setImportPolicy(e.target.value as AudioSpatialConflictPolicy)}
                    className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名追加</option>
                  </select>
                </div>
                <textarea
                  rows={3}
                  disabled={disabled}
                  value={importJsonText}
                  data-testid="spatial-import-json-textarea"
                  placeholder="受け取った JSON 設定データを貼り付け"
                  aria-label="取り込む空間演出設定データ"
                  aria-invalid={invalidFields.has("importJson") || undefined}
                  onChange={(e) => {
                    setImportJsonText(e.target.value);
                    if (invalidFields.has("importJson")) clearFieldInvalid("importJson");
                  }}
                  onKeyDown={(e) => handleInputKeyDown(e, undefined, "importJson", "exchange")}
                  className={`font-timecode w-full min-w-0 resize-y rounded-[2px] border bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${
                    invalidFields.has("importJson")
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-subtle)]"
                  } ${DISABLED_CONTROL_CLS}`}
                />
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="spatial-import-json-btn"
                  onClick={handleImportJson}
                  className={`flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
                >
                  <Upload className="h-3 w-3 shrink-0" />
                  <span>設定を取り込む</span>
                </button>
              </div>

              {exchangeFeedback && (
                <p
                  data-testid="spatial-exchange-feedback"
                  role={exchangeFeedback.kind === "error" ? "alert" : "status"}
                  aria-live={exchangeFeedback.kind === "error" ? "assertive" : "polite"}
                  className={`m-0 rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${
                    exchangeFeedback.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {exchangeFeedback.text}
                </p>
              )}
            </div>
          )}
        </section>

        <ElasticWavePitchStudioPanel
          scopeKey={trackScopeKey}
          disabled={disabled}
          defaultOpen={false}
        />
      </div>
    </details>
  );
}
