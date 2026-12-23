import {
  ArrowRightLeft,
  Bookmark,
  Copy,
  Download,
  GitCompare,
  Plus,
  Power,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  SlidersVertical,
  Star,
  Trash2,
  Undo2,
  Upload,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import {
  type StudioRangeSliderBinding,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import { clampFinite } from "./audioDspTypes";
import {
  clampMixerPan,
  clearAllMixerMutes,
  clearAllMixerSolos,
  createDefaultFairlightMixerState,
  dbToFaderRatio,
  type EvaluatedBusStrip,
  type EvaluatedTrackStrip,
  evaluateFairlightMixer,
  type FairlightMixerState,
  faderRatioToDb,
  formatMeterDb,
  formatMixerGainDb,
  formatMixerPan,
  MAX_MIXER_GAIN_DB,
  MIN_MIXER_GAIN_DB,
  MIXER_BUS_OPTIONS,
  MIXER_SUB_BUS_IDS,
  type MixerBusId,
  type MixerBusStripState,
  type MixerChannelStripState,
  resetAllMixerGainsToUnity,
  resetBusGainToUnity,
  resetTrackGainToUnity,
  type StereoMeterTelemetry,
  snapMixerGainDb,
  toggleBusMute,
  toggleBusSolo,
  toggleMasterDim,
  toggleTrackMute,
  toggleTrackSolo,
  updateBusStrip,
  updateSidechainDucking,
  updateTrackStrip,
} from "./fairlightMixerModel";
import {
  addMixerScene,
  applyPayloadToMixerState,
  buildMixerCsvReport,
  buildMixerJsonPack,
  buildMixerMarkdownReport,
  captureMixerSnapshot,
  computeMixerAbDiff,
  createMixerHistory,
  deleteMixerScene,
  extractPayloadFromMixerState,
  filterAndSortMixerScenes,
  formatMixerSceneSummary,
  importMixerJsonPack,
  loadMixerScenes,
  MAX_MIXER_HISTORY,
  type MixerAbSnapshot,
  type MixerExportFormat,
  type MixerImportPolicy,
  type MixerScene,
  pushMixerHistory,
  redoMixerHistory,
  saveMixerScenes,
  toggleFavoriteMixerScene,
  undoMixerHistory,
} from "./fairlightMixerScenesStore";

const SCENE_BTN_CLS =
  "inline-flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const SCENE_BTN_ACTIVE_CLS =
  "inline-flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-blue-fg)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const MAX_MIXER_JSON_BYTES = 1_048_576;
const MAX_MIXER_JSON_NODES = 10_000;
const MAX_MIXER_JSON_DEPTH = 24;
const MAX_MIXER_SCENE_NAME_LEN = 40;
const MAX_MIXER_SCENE_MEMO_LEN = 120;
const MAX_MIXER_SEARCH_LEN = 40;
const DANGEROUS_MIXER_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasControlCharsMixer(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function getUtf8ByteLengthMixer(raw: string): number {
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

function isPlainObjectMixer(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type MixerJsonGateResult =
  | { readonly ok: true; readonly duplicateNames: readonly string[] }
  | { readonly ok: false; readonly message: string };

function validateMixerJsonPack(rawJson: string): MixerJsonGateResult {
  if (rawJson.trim().length === 0) {
    return { ok: false, message: "取り込む JSON データを貼り付けてください。" };
  }
  if (getUtf8ByteLengthMixer(rawJson) > MAX_MIXER_JSON_BYTES) {
    return { ok: false, message: "取り込む JSON がサイズ上限（1 MiB）を超えています。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, message: "JSON の形式が破損しているため取り込めませんでした。" };
  }
  if (!isPlainObjectMixer(parsed)) {
    return {
      ok: false,
      message: "共有パックの形式が正しくありません（オブジェクトを指定してください）。",
    };
  }

  const stack: Array<{ readonly value: unknown; readonly depth: number }> = [
    { value: parsed, depth: 0 },
  ];
  let nodeCount = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodeCount += 1;
    if (nodeCount > MAX_MIXER_JSON_NODES) {
      return {
        ok: false,
        message: "取り込む JSON の要素数が上限（10,000 件）を超えています。",
      };
    }
    if (current.depth > MAX_MIXER_JSON_DEPTH) {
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
        if (DANGEROUS_MIXER_KEYS.has(key) && Object.hasOwn(val, key)) {
          return {
            ok: false,
            message: "安全性に問題のあるキーが含まれているため取り込めませんでした。",
          };
        }
        if (hasControlCharsMixer(key)) {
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

  if (parsed.schema !== "shitateya.fairlight-mixer-pack" || parsed.version !== 1) {
    return { ok: false, message: "未対応の共有パック形式またはバージョンです。" };
  }
  if (!Array.isArray(parsed.scenes)) {
    return { ok: false, message: "共有パックにシーン一覧が含まれていません。" };
  }

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const duplicateNames = new Set<string>();
  for (const item of parsed.scenes) {
    if (!isPlainObjectMixer(item)) continue;
    if (typeof item.id === "string") {
      const normId = item.id.trim().toLowerCase();
      if (normId.length > 0) {
        if (seenIds.has(normId)) {
          return {
            ok: false,
            message: "同じパック内に重複する識別子（id）があるため取り込みを中止しました。",
          };
        }
        seenIds.add(normId);
      }
    }
    if (typeof item.name === "string") {
      let cleaned = "";
      for (let i = 0; i < item.name.length; i += 1) {
        const code = item.name.charCodeAt(i);
        cleaned += code <= 31 || code === 127 ? " " : item.name[i];
      }
      const normName = cleaned.replace(/\s+/g, " ").trim().slice(0, MAX_MIXER_SCENE_NAME_LEN);
      if (normName.length > 0) {
        const key = normName.toLowerCase();
        if (seenNames.has(key)) {
          duplicateNames.add(normName);
        } else {
          seenNames.add(key);
        }
      }
    }
  }
  return { ok: true, duplicateNames: [...duplicateNames] };
}

function preventRepeatMixerButtonKey(e: ReactKeyboardEvent<HTMLButtonElement>): void {
  if (isImeComposingKeyEvent(e)) {
    e.preventDefault();
    return;
  }
  if (e.repeat && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    e.stopPropagation();
  }
}

function isEditableMixerTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
}

type MixerDownloadResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

function triggerMixerDownload(
  filename: string,
  content: string,
  mime: string,
): MixerDownloadResult {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return {
      ok: false,
      message: "この環境ではファイル書き出しに非対応です。テキスト欄からコピーしてください。",
    };
  }
  let url: string | null = null;
  let anchor: HTMLAnchorElement | null = null;
  try {
    const blob = new Blob([content], { type: mime });
    url = URL.createObjectURL(blob);
    anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    return { ok: true };
  } catch {
    return {
      ok: false,
      message: "ファイルの書き出しに失敗しました。テキスト欄から手動でコピーしてください。",
    };
  } finally {
    if (anchor?.parentNode) {
      try {
        anchor.parentNode.removeChild(anchor);
      } catch {
        // DOM 切断済み例外を吸収する
      }
    }
    if (url !== null && typeof URL.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // 既に解放済みの例外を吸収する
      }
    }
  }
}

export interface FairlightMixerConsoleProps {
  /** Controlled mixer state; when omitted, internal state initialized from defaults is used */
  state?: FairlightMixerState;
  onChange?: (next: FairlightMixerState) => void;
  /** Per-track input RMS levels in dBFS keyed by track id (omit or -Infinity for silent) */
  trackInputLevelsDb?: Readonly<Record<string, number>>;
  /** Playback transport state; when false, all LED VU meters stay 0% unlit */
  isPlaying?: boolean;
  /** Currently selected strip id (track or bus) */
  selectedStripId?: string | null;
  onSelectStrip?: (stripId: string) => void;
  /** Callback to add a real audio track to the active timeline when none exist yet */
  onAddAudioTrack?: (kind?: "audio_bgm" | "audio_ambient" | "audio_sfx") => void;
  /** Optional Undo/Redo controls wired from Fairlight studio history */
  canUndo?: boolean;
  canRedo?: boolean;
  lastUndoLabel?: string | null;
  lastRedoLabel?: string | null;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Optional peak hold reset revision & callback */
  peakClearRevision?: number;
  onClearPeaks?: () => void;
  compact?: boolean;
}

export const VU_LED_SEGMENT_COUNT = 20;

const FADER_SCALE_TICKS: readonly { db: number; label: string }[] = [
  { db: 12, label: "+12" },
  { db: 6, label: "+6" },
  { db: 0, label: "0" },
  { db: -6, label: "-6" },
  { db: -12, label: "-12" },
  { db: -24, label: "-24" },
  { db: -48, label: "-48" },
  { db: -60, label: "-∞" },
] as const;

const LED_SEGMENT_INDICES = Array.from({ length: VU_LED_SEGMENT_COUNT }, (_, idx) => idx);

/**
 * Converts a pointer Y coordinate inside a vertical fader track to a fader gain in dB,
 * applying the 0 dB detent snap by default.
 */
export function computeFaderGainFromPointerY(
  clientY: number,
  rect: Pick<DOMRect, "top" | "height">,
  snapDetent = true,
): number {
  const height = Math.max(1, rect.height);
  const ratioFromBottom = clampFinite(1 - (clientY - rect.top) / height, 0, 1, 0.75);
  return faderRatioToDb(ratioFromBottom, snapDetent);
}

/**
 * Computes a new pan value from pointer drag deltas (`deltaX` right or `-deltaY` up increases pan).
 */
export function computePanFromPointerDelta(
  startPan: number,
  deltaX: number,
  deltaY: number,
): number {
  const delta = deltaX - deltaY * 0.75;
  return clampMixerPan(startPan + delta * 1.4, 3);
}

/**
 * Maps a normalized VU meter ratio `[0, 1]` to a discrete number of lit LED segments.
 * Returns strictly `0` when silent or ratio `<= 0`.
 */
export function computeVuLitSegmentCount(
  vuRatio: number,
  totalSegments = VU_LED_SEGMENT_COUNT,
): number {
  if (!Number.isFinite(vuRatio) || vuRatio <= 0 || totalSegments <= 0) {
    return 0;
  }
  const clamped = clampFinite(vuRatio, 0, 1, 0);
  if (clamped <= 0) return 0;
  return Math.min(totalSegments, Math.max(1, Math.round(clamped * totalSegments)));
}

function getLedSegmentZoneColor(segmentIndexFromBottom: number, totalSegments: number): string {
  const ratio = (segmentIndexFromBottom + 1) / totalSegments;
  if (ratio > 0.9) return "var(--status-danger)"; // Peak red (-3..0 dBFS)
  if (ratio > 0.72) return "var(--status-warn)"; // Warn amber (-12..-3 dBFS)
  return "var(--status-ok)"; // Nominal green (-60..-12 dBFS)
}

interface StereoLedVuMeterProps {
  stripId: string;
  telemetry: StereoMeterTelemetry;
  heightClassName: string;
  wide?: boolean;
  peakClearRevision?: number;
}

function StereoLedVuMeter({
  stripId,
  telemetry,
  heightClassName,
  wide = false,
  peakClearRevision = 0,
}: StereoLedVuMeterProps) {
  const [peakHoldClip, setPeakHoldClip] = useState(false);
  const [peakHoldDb, setPeakHoldDb] = useState<number>(Number.NEGATIVE_INFINITY);
  const lastClearRef = useRef(peakClearRevision);

  useEffect(() => {
    if (lastClearRef.current !== peakClearRevision) {
      lastClearRef.current = peakClearRevision;
      setPeakHoldClip(false);
      setPeakHoldDb(Number.NEGATIVE_INFINITY);
      return;
    }
    if (telemetry.clipping && !peakHoldClip) {
      setPeakHoldClip(true);
    }
    if (Number.isFinite(telemetry.truePeakDb) && telemetry.truePeakDb > peakHoldDb) {
      setPeakHoldDb(telemetry.truePeakDb);
    }
  }, [peakClearRevision, telemetry.clipping, telemetry.truePeakDb, peakHoldClip, peakHoldDb]);

  const leftRatio = telemetry.silent ? 0 : telemetry.vuRatioLeft;
  const rightRatio = telemetry.silent ? 0 : telemetry.vuRatioRight;
  const leftLit = computeVuLitSegmentCount(leftRatio, VU_LED_SEGMENT_COUNT);
  const rightLit = computeVuLitSegmentCount(rightRatio, VU_LED_SEGMENT_COUNT);
  const leftPct = Math.round(leftRatio * 100);
  const rightPct = Math.round(rightRatio * 100);
  const clipLit = telemetry.clipping || peakHoldClip;

  return (
    <div
      role="img"
      data-testid={`mixer-vu-meter-${stripId}`}
      data-vu-left-lit={leftLit}
      data-vu-right-lit={rightLit}
      data-vu-left-pct={leftPct}
      data-vu-right-pct={rightPct}
      data-silent={telemetry.silent ? "true" : "false"}
      data-clipping={clipLit ? "true" : "false"}
      data-peak-hold-db={Number.isFinite(peakHoldDb) ? peakHoldDb.toFixed(1) : "-inf"}
      aria-label={`${stripId} ステレオ VU メーター L ${leftPct}% R ${rightPct}%`}
      className={`flex flex-col items-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-[3px] ${
        wide ? "w-[30px]" : "w-[22px]"
      }`}
    >
      {/* Clip LED cap */}
      <div
        data-testid={`mixer-clip-led-${stripId}`}
        data-clip-active={clipLit ? "true" : "false"}
        className={`mb-[3px] h-[4px] w-full rounded-[1px] ${
          clipLit ? "bg-[var(--status-danger)]" : "bg-[var(--bg-active)]"
        }`}
      />
      {/* Stereo L / R LED columns */}
      <div className={`flex w-full gap-[2px] ${heightClassName}`}>
        {(
          [
            { channel: "L", litCount: leftLit },
            { channel: "R", litCount: rightLit },
          ] as const
        ).map(({ channel, litCount }) => (
          <div
            key={channel}
            data-vu-channel={channel}
            className="flex flex-1 flex-col-reverse justify-between gap-[1.5px]"
          >
            {LED_SEGMENT_INDICES.map((segIdx) => {
              const isLit = segIdx < litCount;
              const litColor = getLedSegmentZoneColor(segIdx, VU_LED_SEGMENT_COUNT);
              return (
                <span
                  key={segIdx}
                  data-led-lit={isLit ? "true" : "false"}
                  className="block w-full flex-1 rounded-[0.5px] transition-opacity duration-75"
                  style={{
                    backgroundColor: isLit ? litColor : "var(--bg-active)",
                    opacity: isLit ? 1 : 0.72,
                  }}
                />
              );
            })}
          </div>
        ))}
      </div>
      <div className="mt-[2px] flex w-full justify-between px-[1px] text-[10px] font-semibold text-[var(--text-secondary)]">
        <span>L</span>
        <span>R</span>
      </div>
    </div>
  );
}

interface PanRotaryDialProps {
  stripId: string;
  label: string;
  pan: number;
  onChange: (nextPan: number) => void;
}

function PanRotaryDial({ stripId, label, pan, onChange }: PanRotaryDialProps) {
  const [draftPan, setDraftPan] = useState<number | null>(null);
  const dragOriginRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    startPan: number;
    lastPan: number;
    target: HTMLDivElement;
  } | null>(null);
  const abortCleanupRef = useRef<(() => void) | null>(null);
  const latestOnChangeRef = useRef(onChange);
  latestOnChangeRef.current = onChange;
  const committedPan = clampMixerPan(pan);
  const clamped = draftPan !== null ? clampMixerPan(draftPan) : committedPan;
  const angleDeg = (clamped / 100) * 135;

  const cx = 18;
  const cy = 18;
  const r = 13;
  const pointerRad = ((angleDeg - 90) * Math.PI) / 180;
  const px = cx + Math.cos(pointerRad) * (r - 2.5);
  const py = cy + Math.sin(pointerRad) * (r - 2.5);

  const clearAbortListeners = () => {
    const cleanup = abortCleanupRef.current;
    abortCleanupRef.current = null;
    cleanup?.();
  };

  const cancelDrag = () => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    dragOriginRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(origin.target, origin.pointerId);
    setDraftPan(null);
  };
  const cancelDragRef = useRef(cancelDrag);
  cancelDragRef.current = cancelDrag;

  useEffect(() => () => cancelDragRef.current(), []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || dragOriginRef.current) return;
    event.preventDefault();
    const pointerId = event.pointerId;
    dragOriginRef.current = {
      pointerId,
      x: event.clientX,
      y: event.clientY,
      startPan: committedPan,
      lastPan: committedPan,
      target: event.currentTarget,
    };
    const captured = trySetPointerCapture(event.currentTarget, pointerId);
    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: () => cancelDragRef.current(),
    });
    if (typeof window !== "undefined") {
      const onWinMove = (ev: PointerEvent) => {
        const origin = dragOriginRef.current;
        if (!origin || !matchesActivePointerId(origin.pointerId, ev.pointerId)) return;
        if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
        const nextPan = computePanFromPointerDelta(
          origin.startPan,
          ev.clientX - origin.x,
          ev.clientY - origin.y,
        );
        if (nextPan === origin.lastPan) return;
        origin.lastPan = nextPan;
        setDraftPan(nextPan);
      };
      const onWinUp = (ev: PointerEvent) => {
        const origin = dragOriginRef.current;
        if (!origin || !matchesActivePointerId(origin.pointerId, ev.pointerId)) return;
        dragOriginRef.current = null;
        clearAbortListeners();
        releasePointerCaptureSafely(origin.target, origin.pointerId);
        setDraftPan(null);
        if (origin.lastPan !== origin.startPan) {
          latestOnChangeRef.current(origin.lastPan);
        }
      };
      const onWinCancel = (ev: PointerEvent) => {
        const origin = dragOriginRef.current;
        if (!origin || !matchesActivePointerId(origin.pointerId, ev.pointerId)) return;
        cancelDragRef.current();
      };
      if (!captured) {
        window.addEventListener("pointermove", onWinMove);
      }
      window.addEventListener("pointerup", onWinUp);
      window.addEventListener("pointercancel", onWinCancel);
      abortCleanupRef.current = () => {
        if (!captured) {
          window.removeEventListener("pointermove", onWinMove);
        }
        window.removeEventListener("pointerup", onWinUp);
        window.removeEventListener("pointercancel", onWinCancel);
        cleanupAbort();
      };
    } else {
      abortCleanupRef.current = cleanupAbort;
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || !matchesActivePointerId(origin.pointerId, event.pointerId)) return;
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    const nextPan = computePanFromPointerDelta(
      origin.startPan,
      event.clientX - origin.x,
      event.clientY - origin.y,
    );
    if (nextPan === origin.lastPan) return;
    origin.lastPan = nextPan;
    setDraftPan(nextPan);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || !matchesActivePointerId(origin.pointerId, event.pointerId)) return;
    dragOriginRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(origin.target, origin.pointerId);
    setDraftPan(null);
    if (origin.lastPan !== origin.startPan) {
      latestOnChangeRef.current(origin.lastPan);
    }
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || !matchesActivePointerId(origin.pointerId, event.pointerId)) return;
    cancelDrag();
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const step = event.deltaY < 0 ? 5 : -5;
    const nextPan = clampMixerPan(committedPan + step);
    if (nextPan !== committedPan) {
      onChange(nextPan);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isImeComposingKeyEvent(event)) return;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      const nextPan = clampMixerPan(committedPan + (event.shiftKey ? 10 : 5));
      if (nextPan !== committedPan) onChange(nextPan);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      const nextPan = clampMixerPan(committedPan - (event.shiftKey ? 10 : 5));
      if (nextPan !== committedPan) onChange(nextPan);
    } else if (event.key === "0" || event.key === "Home") {
      event.preventDefault();
      if (event.repeat) return;
      if (committedPan !== 0) onChange(0);
    }
  };

  // Arc from 12 o'clock (0 pan) to current pan angle
  const startRad = -Math.PI * 0.5;
  const endRad = pointerRad;
  const arcStartX = cx + Math.cos(startRad) * r;
  const arcStartY = cy + Math.sin(startRad) * r;
  const arcEndX = cx + Math.cos(endRad) * r;
  const arcEndY = cy + Math.sin(endRad) * r;
  const sweepFlag = clamped >= 0 ? 1 : 0;

  return (
    <div className="flex flex-col items-center gap-0.5">
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${label} パン (${formatMixerPan(clamped)})`}
        aria-valuemin={-100}
        aria-valuemax={100}
        aria-valuenow={clamped}
        data-testid={`mixer-pan-dial-${stripId}`}
        data-pan-value={clamped}
        title="ドラッグまたはホイールでパン調整 / ダブルクリックで中央(C)へリセット"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onDoubleClick={() => {
          if (committedPan !== 0) onChange(0);
        }}
        className="flex cursor-ew-resize items-center justify-center rounded-full focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus)]"
      >
        <svg width={36} height={36} viewBox="0 0 36 36" aria-hidden="true">
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="var(--bg-canvas)"
            stroke="var(--border-default)"
            strokeWidth={1.6}
          />
          {clamped !== 0 && (
            <path
              d={`M ${arcStartX.toFixed(2)} ${arcStartY.toFixed(2)} A ${r} ${r} 0 0 ${sweepFlag} ${arcEndX.toFixed(2)} ${arcEndY.toFixed(2)}`}
              fill="none"
              stroke="var(--accent-focus)"
              strokeWidth={2.2}
              strokeLinecap="round"
            />
          )}
          <circle
            cx={cx}
            cy={cy}
            r={8.5}
            fill="var(--bg-surface)"
            stroke="var(--border-default)"
            strokeWidth={1}
          />
          <line
            x1={cx}
            y1={cy}
            x2={px}
            y2={py}
            stroke={clamped === 0 ? "var(--text-secondary)" : "var(--text-primary)"}
            strokeWidth={1.8}
            strokeLinecap="round"
          />
        </svg>
      </div>
      <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
        {formatMixerPan(clamped)}
      </span>
    </div>
  );
}

interface VerticalDbFaderProps {
  stripId: string;
  label: string;
  gainDb: number;
  accentColor: string;
  heightClassName: string;
  onChange: (nextGainDb: number) => void;
  onResetUnity: () => void;
}

function VerticalDbFader({
  stripId,
  label,
  gainDb,
  accentColor,
  heightClassName,
  onChange,
  onResetUnity,
}: VerticalDbFaderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [draftGainDb, setDraftGainDb] = useState<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startGainDb: number;
    lastGainDb: number;
    target: HTMLDivElement;
  } | null>(null);
  const abortCleanupRef = useRef<(() => void) | null>(null);
  const latestOnChangeRef = useRef(onChange);
  latestOnChangeRef.current = onChange;

  const displayGainDb = draftGainDb !== null ? draftGainDb : gainDb;
  const ratio = dbToFaderRatio(displayGainDb);
  const thumbTopPct = (1 - ratio) * 100;
  const zeroTopPct = (1 - dbToFaderRatio(0)) * 100;

  const clearAbortListeners = () => {
    const cleanup = abortCleanupRef.current;
    abortCleanupRef.current = null;
    cleanup?.();
  };

  const cancelDrag = () => {
    const active = dragRef.current;
    if (!active) return;
    dragRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(active.target, active.pointerId);
    setDraftGainDb(null);
  };
  const cancelDragRef = useRef(cancelDrag);
  cancelDragRef.current = cancelDrag;

  useEffect(() => () => cancelDragRef.current(), []);

  const updateDraftFromClientY = (clientY: number) => {
    const el = trackRef.current;
    if (!el || !Number.isFinite(clientY)) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    const nextDb = computeFaderGainFromPointerY(clientY, rect, true);
    if (dragRef.current) {
      if (Math.abs(nextDb - dragRef.current.lastGainDb) <= 1e-4) return;
      dragRef.current.lastGainDb = nextDb;
    }
    setDraftGainDb(nextDb);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || dragRef.current) return;
    event.preventDefault();
    const pointerId = event.pointerId;
    dragRef.current = {
      pointerId,
      startGainDb: gainDb,
      lastGainDb: gainDb,
      target: event.currentTarget,
    };
    const captured = trySetPointerCapture(event.currentTarget, pointerId);
    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: () => cancelDragRef.current(),
    });
    if (typeof window !== "undefined") {
      const onWinMove = (ev: PointerEvent) => {
        const active = dragRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
        updateDraftFromClientY(ev.clientY);
      };
      const onWinUp = (ev: PointerEvent) => {
        const active = dragRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
        dragRef.current = null;
        clearAbortListeners();
        releasePointerCaptureSafely(active.target, active.pointerId);
        setDraftGainDb(null);
        if (Math.abs(active.lastGainDb - active.startGainDb) > 1e-4) {
          latestOnChangeRef.current(active.lastGainDb);
        }
      };
      const onWinCancel = (ev: PointerEvent) => {
        const active = dragRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
        cancelDragRef.current();
      };
      if (!captured) {
        window.addEventListener("pointermove", onWinMove);
      }
      window.addEventListener("pointerup", onWinUp);
      window.addEventListener("pointercancel", onWinCancel);
      abortCleanupRef.current = () => {
        if (!captured) {
          window.removeEventListener("pointermove", onWinMove);
        }
        window.removeEventListener("pointerup", onWinUp);
        window.removeEventListener("pointercancel", onWinCancel);
        cleanupAbort();
      };
    } else {
      abortCleanupRef.current = cleanupAbort;
    }
    updateDraftFromClientY(event.clientY);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, event.pointerId)) return;
    updateDraftFromClientY(event.clientY);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, event.pointerId)) return;
    dragRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(active.target, active.pointerId);
    setDraftGainDb(null);
    if (Math.abs(active.lastGainDb - active.startGainDb) > 1e-4) {
      latestOnChangeRef.current(active.lastGainDb);
    }
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, event.pointerId)) return;
    cancelDrag();
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const step = event.deltaY < 0 ? 1 : -1;
    const nextDb = snapMixerGainDb(gainDb + step);
    if (Math.abs(nextDb - gainDb) > 1e-4) {
      onChange(nextDb);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isImeComposingKeyEvent(event)) return;
    if (event.key === "ArrowUp" || event.key === "ArrowRight") {
      event.preventDefault();
      const nextDb = snapMixerGainDb(gainDb + (event.shiftKey ? 3 : 0.5));
      if (Math.abs(nextDb - gainDb) > 1e-4) onChange(nextDb);
    } else if (event.key === "ArrowDown" || event.key === "ArrowLeft") {
      event.preventDefault();
      const nextDb = snapMixerGainDb(gainDb - (event.shiftKey ? 3 : 0.5));
      if (Math.abs(nextDb - gainDb) > 1e-4) onChange(nextDb);
    } else if (event.key === "0") {
      event.preventDefault();
      if (event.repeat) return;
      if (Math.abs(gainDb) > 1e-4) onResetUnity();
    } else if (event.key === "Home") {
      event.preventDefault();
      if (event.repeat) return;
      if (Math.abs(MAX_MIXER_GAIN_DB - gainDb) > 1e-4) onChange(MAX_MIXER_GAIN_DB);
    } else if (event.key === "End") {
      event.preventDefault();
      if (event.repeat) return;
      if (Math.abs(MIN_MIXER_GAIN_DB - gainDb) > 1e-4) onChange(MIN_MIXER_GAIN_DB);
    }
  };

  return (
    <div className={`relative flex items-stretch gap-1 ${heightClassName}`}>
      {/* dB Scale markings */}
      <div
        aria-hidden="true"
        className="relative w-[26px] select-none font-timecode text-[10px] text-[var(--text-secondary)]"
      >
        {FADER_SCALE_TICKS.map((tick) => {
          const topPct = (1 - dbToFaderRatio(tick.db)) * 100;
          return (
            <span
              key={tick.db}
              className={`absolute right-0 -translate-y-1/2 leading-none ${
                tick.db === 0 ? "font-bold text-[var(--text-primary)]" : ""
              }`}
              style={{ top: `${topPct}%` }}
            >
              {tick.label}
            </span>
          );
        })}
      </div>

      {/* Vertical fader slot & metallic cap */}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={`${label} フェーダー (${formatMixerGainDb(displayGainDb)} dB)`}
        aria-valuemin={MIN_MIXER_GAIN_DB}
        aria-valuemax={MAX_MIXER_GAIN_DB}
        aria-valuenow={displayGainDb}
        data-testid={`mixer-fader-${stripId}`}
        data-gain-db={displayGainDb}
        title="ドラッグで音量調整 (0 dB スナップ) / ダブルクリックで 0.0 dB リセット"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onDoubleClick={() => {
          if (Math.abs(gainDb) > 1e-4) onResetUnity();
        }}
        className="relative flex w-[28px] cursor-ns-resize justify-center rounded-[2px] bg-[var(--bg-subbar)] px-1 focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus)]"
      >
        {/* 0 dB unity detent guideline */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0.5 h-[1px] bg-[var(--text-secondary)]/55"
          style={{ top: `${zeroTopPct}%` }}
        />

        {/* Recessed fader rail */}
        <div
          aria-hidden="true"
          className="pointer-events-none relative my-1.5 w-[4px] overflow-hidden rounded-full bg-[var(--bg-canvas)] ring-1 ring-[var(--border-default)]"
        >
          <div
            className="absolute inset-x-0 bottom-0 rounded-full opacity-75"
            style={{
              height: `${Math.round(ratio * 100)}%`,
              backgroundColor: accentColor,
            }}
          />
        </div>

        {/* Fairlight-style fader cap */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 flex h-[22px] w-[22px] -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-sm"
          style={{ top: `${thumbTopPct}%` }}
        >
          <span
            className={`block h-[2px] w-[14px] rounded-full ${
              Math.abs(displayGainDb) < 0.05
                ? "bg-[var(--accent-focus)]"
                : "bg-[var(--text-primary)]"
            }`}
          />
        </div>
      </div>
    </div>
  );
}

interface TrackStripCardProps {
  track: MixerChannelStripState;
  evaluated: EvaluatedTrackStrip;
  selected: boolean;
  compact: boolean;
  onSelect: () => void;
  onGainChange: (nextGainDb: number) => void;
  onResetUnity: () => void;
  onPanChange: (nextPan: number) => void;
  onToggleMute: () => void;
  onToggleSolo: () => void;
  onOutputBusChange: (bus: MixerBusId) => void;
  onToggleDspBypass: () => void;
  onReverbSendChange: (value: number) => void;
  onDelaySendChange: (value: number) => void;
  getSliderValue: (key: string, committed: number) => number;
  bindSlider: (
    key: string,
    originValue: number,
    extra: string,
    onCommit: (nextValue: number) => void,
  ) => StudioRangeSliderBinding;
  peakClearRevision?: number;
}

function formatTrackSubLabel(name: string, shortLabel: string): string {
  const escaped = shortLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = name.replace(new RegExp(`^${escaped}\\s*`), "").trim();
  return stripped || name;
}

function TrackStripCard({
  track,
  evaluated,
  selected,
  compact,
  onSelect,
  onGainChange,
  onResetUnity,
  onPanChange,
  onToggleMute,
  onToggleSolo,
  onOutputBusChange,
  onToggleDspBypass,
  onReverbSendChange,
  onDelaySendChange,
  getSliderValue,
  bindSlider,
  peakClearRevision = 0,
}: TrackStripCardProps) {
  const isSoloMuted = evaluated.muteReason === "solo_other";
  const faderHeightClass = compact ? "h-[124px]" : "h-[164px]";
  const reverbKey = `track-rev-${track.id}`;
  const delayKey = `track-dly-${track.id}`;
  const reverbPct = Math.round(getSliderValue(reverbKey, Math.round(track.fxSends.reverb * 100)));
  const delayPct = Math.round(getSliderValue(delayKey, Math.round(track.fxSends.delay * 100)));

  return (
    <div
      data-testid={`mixer-track-strip-${track.id}`}
      data-strip-kind="track"
      data-track-id={track.id}
      data-output-bus={track.outputBus}
      data-effective-muted={evaluated.effectiveMuted ? "true" : "false"}
      data-solo-muted={isSoloMuted ? "true" : "false"}
      className={`flex w-[120px] shrink-0 flex-col rounded-[3px] border bg-[var(--bg-panel)] transition-colors ${
        selected
          ? "border-[var(--accent-focus)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
          : "border-[var(--border-default)]"
      }`}
    >
      {/* Track color accent bar + header */}
      <div className="h-[3px] w-full rounded-t-[2px]" style={{ backgroundColor: track.colorHex }} />
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="flex w-full items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-left hover:bg-[var(--bg-hover)]"
      >
        <span className="font-timecode text-[10px] font-bold text-[var(--text-primary)]">
          {track.shortLabel}
        </span>
        <span className="truncate text-[10px] text-[var(--text-secondary)]" title={track.name}>
          {formatTrackSubLabel(track.name, track.shortLabel)}
        </span>
      </button>

      {/* Output Bus selector + DSP Bypass */}
      <div className="flex flex-col gap-1 border-b border-[var(--border-subtle)] px-1.5 py-1.5">
        <label className="flex flex-col gap-0.5">
          <span className="text-[10px] font-semibold tracking-[0.04em] text-[var(--text-secondary)]">
            出力先
          </span>
          <select
            aria-label={`${track.name} 出力バス`}
            data-testid={`mixer-bus-select-${track.id}`}
            value={track.outputBus}
            onChange={(e) => onOutputBusChange(e.target.value as MixerBusId)}
            className="h-[20px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-1 text-[10px] font-medium text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          >
            {MIXER_BUS_OPTIONS.map((busOpt) => (
              <option key={busOpt.id} value={busOpt.id}>
                {busOpt.label}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          data-testid={`mixer-dsp-bypass-${track.id}`}
          aria-label={`${track.name} DSP バイパス`}
          aria-pressed={track.dspBypassed}
          onKeyDown={preventRepeatMixerButtonKey}
          onClick={onToggleDspBypass}
          className={`flex h-[18px] w-full items-center justify-center gap-1 rounded-[2px] border text-[10px] font-semibold transition-colors ${
            track.dspBypassed
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--status-ok)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <Power className="h-2.5 w-2.5" />
          <span>{track.dspBypassed ? "DSP BYP" : "DSP ON"}</span>
        </button>
      </div>

      {/* FX Sends (Reverb / Delay) */}
      <div className="flex flex-col gap-1 border-b border-[var(--border-subtle)] px-1.5 py-1.5">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span>REV</span>
          <span className="font-timecode text-[var(--text-secondary)]">{reverbPct}%</span>
        </div>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          aria-label={`${track.name} Reverb Send`}
          data-testid={`mixer-send-reverb-${track.id}`}
          value={reverbPct}
          {...bindSlider(reverbKey, Math.round(track.fxSends.reverb * 100), reverbKey, (nextPct) =>
            onReverbSendChange(nextPct / 100),
          )}
          className="st-range h-[10px] w-full"
        />
        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span>DLY</span>
          <span className="font-timecode text-[var(--text-secondary)]">{delayPct}%</span>
        </div>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          aria-label={`${track.name} Delay Send`}
          data-testid={`mixer-send-delay-${track.id}`}
          value={delayPct}
          {...bindSlider(delayKey, Math.round(track.fxSends.delay * 100), delayKey, (nextPct) =>
            onDelaySendChange(nextPct / 100),
          )}
          className="st-range h-[10px] w-full"
        />
      </div>

      {/* Pan Dial + Mute / Solo */}
      <div className="flex flex-col items-center gap-1.5 border-b border-[var(--border-subtle)] px-1.5 py-1.5">
        <PanRotaryDial
          stripId={track.id}
          label={track.name}
          pan={track.pan}
          onChange={onPanChange}
        />
        <div className="grid w-full grid-cols-2 gap-1">
          <button
            type="button"
            data-testid={`mixer-mute-${track.id}`}
            aria-label={`${track.name} ミュート`}
            aria-pressed={track.muted}
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={onToggleMute}
            className={`h-[20px] rounded-[2px] border text-[10px] font-bold transition-colors ${
              track.muted
                ? "border-[var(--status-danger)] bg-[var(--status-danger)] text-[var(--status-danger-on-solid)]"
                : isSoloMuted
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--status-danger)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            M
          </button>
          <button
            type="button"
            data-testid={`mixer-solo-${track.id}`}
            aria-label={`${track.name} ソロ`}
            aria-pressed={track.solo}
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={onToggleSolo}
            className={`h-[20px] rounded-[2px] border text-[10px] font-bold transition-colors ${
              track.solo
                ? "border-[var(--status-warn)] bg-[var(--status-warn)] text-[var(--status-warn-on-solid)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            S
          </button>
        </div>
      </div>

      {/* Vertical Fader + Stereo L/R LED VU Meter */}
      <div className="flex items-center justify-center gap-1.5 px-1.5 py-2">
        <VerticalDbFader
          stripId={track.id}
          label={track.name}
          gainDb={track.gainDb}
          accentColor={track.colorHex}
          heightClassName={faderHeightClass}
          onChange={onGainChange}
          onResetUnity={onResetUnity}
        />
        <StereoLedVuMeter
          stripId={track.id}
          telemetry={evaluated.telemetry}
          heightClassName={faderHeightClass}
          peakClearRevision={peakClearRevision}
        />
      </div>

      {/* Digital dB Readout */}
      <div className="mt-auto border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1 text-center">
        <button
          type="button"
          onDoubleClick={() => {
            if (Math.abs(track.gainDb) > 1e-4) onResetUnity();
          }}
          title="ダブルクリックで 0.0 dB リセット"
          className="w-full font-timecode text-[10px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent-focus)]"
        >
          {formatMixerGainDb(track.gainDb)} dB
        </button>
        <div className="font-timecode text-[10px] text-[var(--text-secondary)]">
          PK {formatMeterDb(evaluated.telemetry.truePeakDb)}
        </div>
      </div>
    </div>
  );
}

interface BusStripCardProps {
  bus: MixerBusStripState;
  evaluated: EvaluatedBusStrip;
  isMaster: boolean;
  selected: boolean;
  compact: boolean;
  onSelect: () => void;
  onGainChange: (nextGainDb: number) => void;
  onResetUnity: () => void;
  onPanChange: (nextPan: number) => void;
  onToggleMute: () => void;
  onToggleSolo: () => void;
  onToggleDim?: () => void;
  onToggleDspBypass: () => void;
  peakClearRevision?: number;
  duckingTargetHint?: { enabled: boolean; maxReductionDb: number } | null;
}

function BusStripCard({
  bus,
  evaluated,
  isMaster,
  selected,
  compact,
  onSelect,
  onGainChange,
  onResetUnity,
  onPanChange,
  onToggleMute,
  onToggleSolo,
  onToggleDim,
  onToggleDspBypass,
  peakClearRevision = 0,
  duckingTargetHint = null,
}: BusStripCardProps) {
  const faderHeightClass = compact ? "h-[136px]" : "h-[180px]";
  const isDimmed = isMaster && Boolean(bus.dimmed);

  return (
    <div
      data-testid={`mixer-bus-strip-${bus.id}`}
      data-strip-kind={isMaster ? "master" : "sub-bus"}
      data-bus-id={bus.id}
      data-effective-muted={evaluated.effectiveMuted ? "true" : "false"}
      data-ducking-active={evaluated.duckingActive ? "true" : "false"}
      data-ducking-gr-db={evaluated.duckingGainReductionDb}
      className={`flex shrink-0 flex-col rounded-[3px] border transition-colors ${
        isMaster
          ? "w-[146px] border-[var(--tone-emerald-border)] bg-[var(--bg-panel)]"
          : "w-[124px] border-[var(--border-default)] bg-[var(--bg-panel)]"
      } ${selected ? "ring-1 ring-[var(--accent-focus)]" : ""}`}
    >
      <div className="h-[3px] w-full rounded-t-[2px]" style={{ backgroundColor: bus.colorHex }} />
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="flex w-full items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-left hover:bg-[var(--bg-hover)]"
      >
        <span className="font-timecode text-[10px] font-bold text-[var(--text-primary)]">
          {bus.name}
        </span>
        <span className="rounded-[2px] bg-[var(--bg-subbar)] px-1 text-[10px] font-semibold text-[var(--text-secondary)]">
          {isMaster ? "MAIN" : `${evaluated.routedTrackIds.length}ch`}
        </span>
      </button>

      {/* Bus role & Sidechain Ducking live badge */}
      <div className="flex flex-col gap-1 border-b border-[var(--border-subtle)] px-1.5 py-1.5">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span>{bus.labelJa}バス</span>
          <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
            {isMaster ? "OUT 1-2" : "→ MST"}
          </span>
        </div>

        <button
          type="button"
          data-testid={`mixer-dsp-bypass-${bus.id}`}
          aria-label={`${bus.name} バス DSP バイパス`}
          aria-pressed={bus.dspBypassed}
          onKeyDown={preventRepeatMixerButtonKey}
          onClick={onToggleDspBypass}
          className={`flex h-[18px] w-full items-center justify-center gap-1 rounded-[2px] border text-[10px] font-semibold transition-colors ${
            bus.dspBypassed
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--status-ok)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <Power className="h-2.5 w-2.5" />
          <span>{bus.dspBypassed ? "BUS BYP" : "BUS DSP"}</span>
        </button>

        {!isMaster && evaluated.duckingActive ? (
          <div
            data-testid={`mixer-bus-ducking-badge-${bus.id}`}
            className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0.5 text-center font-timecode text-[10px] font-bold text-[var(--tone-amber-fg)]"
          >
            DUCK -{evaluated.duckingGainReductionDb.toFixed(1)} dB
          </div>
        ) : !isMaster && duckingTargetHint?.enabled ? (
          <div
            data-testid={`mixer-bus-ducking-standby-${bus.id}`}
            className="rounded-[2px] border border-[var(--accent-focus)]/45 bg-[var(--accent-tint)] px-1 py-0.5 text-center font-timecode text-[10px] font-semibold text-[var(--accent-focus)]"
          >
            DUCK 待機 (-{duckingTargetHint.maxReductionDb}dB)
          </div>
        ) : null}
      </div>

      {/* Pan Dial + Mute / Solo */}
      <div className="flex flex-col items-center gap-1.5 border-b border-[var(--border-subtle)] px-1.5 py-1.5">
        <PanRotaryDial
          stripId={bus.id}
          label={`${bus.name} バス`}
          pan={bus.pan}
          onChange={onPanChange}
        />
        <div className="grid w-full grid-cols-2 gap-1">
          <button
            type="button"
            data-testid={`mixer-mute-${bus.id}`}
            aria-label={`${bus.name} バス ミュート`}
            aria-pressed={bus.muted}
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={onToggleMute}
            className={`flex h-[20px] items-center justify-center gap-0.5 rounded-[2px] border text-[10px] font-bold transition-colors ${
              bus.muted
                ? "border-[var(--status-danger)] bg-[var(--status-danger)] text-[var(--status-danger-on-solid)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {isMaster ? (
              <>
                {bus.muted ? (
                  <VolumeX className="h-2.5 w-2.5 shrink-0" />
                ) : (
                  <Volume2 className="h-2.5 w-2.5 shrink-0" />
                )}
                <span>MUTE</span>
              </>
            ) : (
              "M"
            )}
          </button>
          {isMaster ? (
            <button
              type="button"
              data-testid="mixer-dim-master"
              aria-label="マスター -20dB 一時減衰 (DIM)"
              aria-pressed={isDimmed}
              title="完全消音 (MUTE) やフェーダー値を維持したまま出力を一時的に -20dB 下げます"
              onKeyDown={preventRepeatMixerButtonKey}
              onClick={onToggleDim}
              className={`flex h-[20px] items-center justify-center gap-0.5 rounded-[2px] border text-[10px] font-bold transition-colors ${
                isDimmed
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Volume1 className="h-2.5 w-2.5 shrink-0" />
              <span>DIM</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid={`mixer-solo-${bus.id}`}
              aria-label={`${bus.name} バス ソロ`}
              aria-pressed={bus.solo}
              onKeyDown={preventRepeatMixerButtonKey}
              onClick={onToggleSolo}
              className={`h-[20px] rounded-[2px] border text-[10px] font-bold transition-colors ${
                bus.solo
                  ? "border-[var(--status-warn)] bg-[var(--status-warn)] text-[var(--status-warn-on-solid)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              S
            </button>
          )}
        </div>
      </div>

      {/* Vertical Fader + Stereo L/R LED VU Meter */}
      <div className="flex items-center justify-center gap-2 px-1.5 py-2">
        <VerticalDbFader
          stripId={bus.id}
          label={`${bus.name} バス`}
          gainDb={bus.gainDb}
          accentColor={bus.colorHex}
          heightClassName={faderHeightClass}
          onChange={onGainChange}
          onResetUnity={onResetUnity}
        />
        <StereoLedVuMeter
          stripId={bus.id}
          telemetry={evaluated.telemetry}
          heightClassName={faderHeightClass}
          wide={isMaster}
          peakClearRevision={peakClearRevision}
        />
      </div>

      {/* Digital dB & LUFS Readout */}
      <div className="mt-auto border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1 text-center">
        <button
          type="button"
          onDoubleClick={() => {
            if (Math.abs(bus.gainDb) > 1e-4) onResetUnity();
          }}
          title="ダブルクリックで 0.0 dB リセット"
          className="w-full font-timecode text-[10px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent-focus)]"
        >
          {formatMixerGainDb(bus.gainDb)} dB
        </button>
        {isMaster ? (
          <div
            data-testid="mixer-master-lufs"
            className="mt-0.5 grid grid-cols-2 gap-x-1 font-timecode text-[10px] text-[var(--text-secondary)]"
          >
            <span>M {formatMeterDb(evaluated.telemetry.momentaryLufs)}</span>
            <span>TP {formatMeterDb(evaluated.telemetry.truePeakDb)}</span>
            <span>S {formatMeterDb(evaluated.telemetry.shortTermLufs)}</span>
            <span>I {formatMeterDb(evaluated.telemetry.integratedLufs)}</span>
          </div>
        ) : (
          <div className="font-timecode text-[10px] text-[var(--text-secondary)]">
            LUFS {formatMeterDb(evaluated.telemetry.momentaryLufs)}
          </div>
        )}
      </div>
    </div>
  );
}

interface SidechainDuckingStripProps {
  mixerState: FairlightMixerState;
  duckingActive: boolean;
  gainReductionDb: number;
  onToggleEnabled: () => void;
  onChangeDepthDb: (maxReductionDb: number) => void;
  onChangeThresholdDb: (thresholdDb: number) => void;
  onChangeAttackMs: (attackMs: number) => void;
  onChangeReleaseMs: (releaseMs: number) => void;
  getSliderValue: (key: string, committed: number) => number;
  bindSlider: (
    key: string,
    originValue: number,
    extra: string,
    onCommit: (nextValue: number) => void,
  ) => StudioRangeSliderBinding;
}

function SidechainDuckingStrip({
  mixerState,
  duckingActive,
  gainReductionDb,
  onToggleEnabled,
  onChangeDepthDb,
  onChangeThresholdDb,
  onChangeAttackMs,
  onChangeReleaseMs,
  getSliderValue,
  bindSlider,
}: SidechainDuckingStripProps) {
  const { ducking } = mixerState;
  const triggerOpt = MIXER_BUS_OPTIONS.find((b) => b.id === ducking.triggerBus);
  const targetOpt = MIXER_BUS_OPTIONS.find((b) => b.id === ducking.targetBus);
  const depthDisplay = getSliderValue("duck-depth", ducking.maxReductionDb);
  const thresholdDisplay = getSliderValue("duck-threshold", ducking.thresholdDb);
  const attackDisplay = getSliderValue("duck-attack", ducking.attackMs);
  const releaseDisplay = getSliderValue("duck-release", ducking.releaseMs);
  const grFillPct = Math.min(
    100,
    Math.round((gainReductionDb / Math.max(1, ducking.maxReductionDb)) * 100),
  );

  return (
    <div
      data-testid="fairlight-mixer-ducking-strip"
      data-ducking-enabled={ducking.enabled ? "true" : "false"}
      data-ducking-active={duckingActive ? "true" : "false"}
      className={`flex w-[160px] shrink-0 flex-col rounded-[3px] border transition-colors ${
        duckingActive
          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)]"
          : ducking.enabled
            ? "border-[var(--accent-focus)]/55 bg-[var(--bg-panel)]"
            : "border-[var(--border-default)] bg-[var(--bg-panel)]"
      }`}
    >
      <div
        className="h-[3px] w-full rounded-t-[2px]"
        style={{
          backgroundColor: ducking.enabled ? "var(--status-warn)" : "var(--border-default)",
        }}
      />

      {/* Strip Title & ON/OFF Switch */}
      <div className="flex items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <span className="flex items-center gap-1 text-[10px] font-bold tracking-[0.04em] text-[var(--text-primary)]">
          <ArrowRightLeft className="h-2.5 w-2.5 text-[var(--tone-amber-fg)]" />
          <span>自動ダッキング</span>
        </span>
        <button
          type="button"
          data-testid="fairlight-mixer-ducking-strip-toggle"
          aria-label="自動ダッキングの有効・無効切替"
          aria-pressed={ducking.enabled}
          onKeyDown={preventRepeatMixerButtonKey}
          onClick={onToggleEnabled}
          className={`rounded-[2px] px-1.5 py-0.5 text-[10px] font-bold transition-colors ${
            ducking.enabled
              ? "bg-[var(--status-warn)] text-[var(--status-warn-on-solid)]"
              : "border border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          {ducking.enabled ? "ON" : "OFF"}
        </button>
      </div>

      {/* Route Summary & Live Reduction */}
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1 text-[10px]">
        <span className="font-semibold text-[var(--text-secondary)]">
          {triggerOpt?.shortLabel ?? "DLG"} → {targetOpt?.shortLabel ?? "BGM"}
        </span>
        <span
          data-testid="fairlight-mixer-ducking-live-gr"
          className={`font-timecode font-bold ${
            duckingActive
              ? "text-[var(--tone-amber-fg)]"
              : ducking.enabled
                ? "text-[var(--accent-focus)]"
                : "text-[var(--text-secondary)]"
          }`}
        >
          {!ducking.enabled
            ? "停止中"
            : duckingActive
              ? `-${gainReductionDb.toFixed(1)} dB`
              : "待機中"}
        </span>
      </div>

      {/* Inline Depth, Threshold, Attack & Release Tuning Sliders */}
      <div className="flex flex-1 flex-col justify-between gap-2 px-2 py-2">
        <label className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-[var(--text-secondary)]">下げ幅 (減衰)</span>
            <span
              data-testid="fairlight-mixer-ducking-depth-value"
              className="font-timecode font-semibold text-[var(--text-primary)]"
            >
              -{depthDisplay} dB
            </span>
          </div>
          <input
            type="range"
            min={3}
            max={24}
            step={1}
            aria-label="ダッキング最大減衰 (dB)"
            data-testid="fairlight-mixer-ducking-depth"
            value={depthDisplay}
            {...bindSlider("duck-depth", ducking.maxReductionDb, "duck-depth", onChangeDepthDb)}
            className="st-range h-[12px] w-full"
          />
        </label>

        <label className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-[var(--text-secondary)]">反応閾値</span>
            <span
              data-testid="fairlight-mixer-ducking-threshold-value"
              className="font-timecode font-semibold text-[var(--text-primary)]"
            >
              {thresholdDisplay} dB
            </span>
          </div>
          <input
            type="range"
            min={-48}
            max={-6}
            step={1}
            aria-label="ダッキング閾値 (dB)"
            data-testid="fairlight-mixer-ducking-threshold"
            value={thresholdDisplay}
            {...bindSlider(
              "duck-threshold",
              ducking.thresholdDb,
              "duck-threshold",
              onChangeThresholdDb,
            )}
            className="st-range h-[12px] w-full"
          />
        </label>

        <label className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-[var(--text-secondary)]">アタック (下げ始め)</span>
            <span
              data-testid="fairlight-mixer-ducking-attack-value"
              className="font-timecode font-semibold text-[var(--text-primary)]"
            >
              {attackDisplay} ms
            </span>
          </div>
          <input
            type="range"
            min={5}
            max={300}
            step={5}
            aria-label="ダッキング アタック時間 (ms)"
            data-testid="fairlight-mixer-ducking-attack"
            value={attackDisplay}
            {...bindSlider("duck-attack", ducking.attackMs, "duck-attack", onChangeAttackMs)}
            className="st-range h-[12px] w-full"
          />
        </label>

        <label className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-[var(--text-secondary)]">リリース (戻り時間)</span>
            <span
              data-testid="fairlight-mixer-ducking-release-value"
              className="font-timecode font-semibold text-[var(--text-primary)]"
            >
              {releaseDisplay} ms
            </span>
          </div>
          <input
            type="range"
            min={50}
            max={1500}
            step={25}
            aria-label="ダッキング リリース時間 (ms)"
            data-testid="fairlight-mixer-ducking-release"
            value={releaseDisplay}
            {...bindSlider("duck-release", ducking.releaseMs, "duck-release", onChangeReleaseMs)}
            className="st-range h-[12px] w-full"
          />
        </label>
      </div>

      {/* Live Attenuation Meter Bar */}
      <div className="mt-auto border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5">
        <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span>減衰メーター</span>
          <span className="font-timecode">
            {ducking.attackMs}/{ducking.releaseMs}ms
          </span>
        </div>
        <div
          data-testid="fairlight-mixer-ducking-gr-meter"
          className="h-[6px] w-full overflow-hidden rounded-[1px] bg-[var(--bg-canvas)] ring-1 ring-[var(--border-default)]"
        >
          <div
            className="h-full bg-[var(--status-warn)] transition-all duration-75"
            style={{ width: `${duckingActive ? grFillPct : 0}%` }}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * DaVinci Resolve Fairlight-grade Multi-Track Mixer Console & Sub-Bus Routing UI.
 */
export function FairlightMixerConsole({
  state,
  onChange,
  trackInputLevelsDb,
  isPlaying = false,
  selectedStripId = null,
  onSelectStrip,
  onAddAudioTrack,
  canUndo = false,
  canRedo = false,
  lastUndoLabel = null,
  lastRedoLabel = null,
  onUndo,
  onRedo,
  peakClearRevision: externalPeakClearRevision,
  onClearPeaks,
  compact = false,
}: FairlightMixerConsoleProps) {
  const [internalState, setInternalState] = useState<FairlightMixerState>(() =>
    createDefaultFairlightMixerState(),
  );
  const [internalHistory, setInternalHistory] = useState(() =>
    createMixerHistory<FairlightMixerState>(state ?? createDefaultFairlightMixerState()),
  );
  const internalHistoryRef = useRef(internalHistory);
  internalHistoryRef.current = internalHistory;
  const mountedRef = useRef<boolean>(true);
  const syncLocksRef = useRef<Set<string>>(new Set());
  const asyncLocksRef = useRef<Set<string>>(new Set());
  const [asyncBusyKeys, setAsyncBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [consoleError, setConsoleError] = useState<string | null>(null);
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null);
  const [internalPeakClearRevision, setInternalPeakClearRevision] = useState(0);
  const rangeDrafts = useStudioRangeSliderDrafts<string>();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Scenes, Console-wide A/B Compare & 3-Format Share Drawers
  const [scenes, setScenes] = useState<MixerScene[]>(() => loadMixerScenes());
  const [isScenesOpen, setIsScenesOpen] = useState(false);
  const [sceneNameDraft, setSceneNameDraft] = useState("");
  const [sceneMemoDraft, setSceneMemoDraft] = useState("");
  const [sceneSearch, setSceneSearch] = useState("");
  const [sceneNameError, setSceneNameError] = useState<string | null>(null);
  const [sceneMemoError, setSceneMemoError] = useState<string | null>(null);
  const [sceneSearchError, setSceneSearchError] = useState<string | null>(null);
  const sceneNameOriginRef = useRef<string>("");
  const sceneMemoOriginRef = useRef<string>("");
  const shareTextOriginRef = useRef<string>("");
  const lastValidSceneSearchRef = useRef<string>("");
  const [sceneFeedback, setSceneFeedback] = useState<{ text: string; isError: boolean } | null>(
    null,
  );

  const [snapshotA, setSnapshotA] = useState<MixerAbSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<MixerAbSnapshot | null>(null);
  const [isCompareOpen, setIsCompareOpen] = useState(false);

  const [isShareOpen, setIsShareOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<MixerExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<MixerImportPolicy>("skip");
  const [shareText, setShareText] = useState("");
  const [shareJsonInvalid, setShareJsonInvalid] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<{ text: string; isError: boolean } | null>(
    null,
  );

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

  const formatCaughtError = (err: unknown, fallback: string): string => {
    if (err instanceof Error && err.message.trim().length > 0) {
      return `${fallback}（${err.message.trim().slice(0, 120)}）`;
    }
    return fallback;
  };

  const reportConsoleError = (message: string) => {
    if (!mountedRef.current) return;
    setConsoleError(message);
  };

  const runSyncGuarded = (lockKey: string, action: () => void, errorLabel: string): boolean => {
    if (syncLocksRef.current.has(lockKey)) return false;
    syncLocksRef.current.add(lockKey);
    scheduleUnlock(lockKey);
    try {
      action();
      return true;
    } catch (err) {
      reportConsoleError(formatCaughtError(err, errorLabel));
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
      reportConsoleError(formatCaughtError(err, errorLabel));
    } finally {
      asyncLocksRef.current.delete(lockKey);
      if (mountedRef.current) {
        setAsyncBusyKeys(new Set(asyncLocksRef.current));
      }
    }
  };

  const effectivePeakClearRevision = externalPeakClearRevision ?? internalPeakClearRevision;
  const handleClearPeaks = () => {
    runSyncGuarded(
      "clear-peaks",
      () => {
        onClearPeaks?.();
        setInternalPeakClearRevision((n) => n + 1);
      },
      "ピーク表示のクリアに失敗しました。",
    );
  };

  const mixerState = state ?? internalState;
  const activeSelectedId = selectedStripId ?? internalSelectedId;

  const commitState = (next: FairlightMixerState, lockKey?: string): boolean => {
    const exec = () => {
      try {
        onChange?.(next);
      } catch (err) {
        reportConsoleError(formatCaughtError(err, "ミキサー設定の反映に失敗しました。"));
        return;
      }
      const nextHist = pushMixerHistory(internalHistoryRef.current, next, MAX_MIXER_HISTORY);
      internalHistoryRef.current = nextHist;
      if (!state) {
        setInternalState(next);
      }
      setInternalHistory(nextHist);
      setConsoleError(null);
    };
    if (lockKey) {
      return runSyncGuarded(lockKey, exec, "ミキサー設定の反映に失敗しました。");
    }
    exec();
    return true;
  };

  const handleLocalUndo = () => {
    runSyncGuarded(
      "local-undo",
      () => {
        const prev = internalHistoryRef.current;
        const nextHist = undoMixerHistory(prev);
        if (nextHist === prev) return;
        try {
          onChange?.(nextHist.present);
        } catch (err) {
          reportConsoleError(formatCaughtError(err, "ミキサー変更の取り消しに失敗しました。"));
          return;
        }
        internalHistoryRef.current = nextHist;
        if (!state) setInternalState(nextHist.present);
        setInternalHistory(nextHist);
        setConsoleError(null);
      },
      "ミキサー変更の取り消しに失敗しました。",
    );
  };

  const handleLocalRedo = () => {
    runSyncGuarded(
      "local-redo",
      () => {
        const prev = internalHistoryRef.current;
        const nextHist = redoMixerHistory(prev);
        if (nextHist === prev) return;
        try {
          onChange?.(nextHist.present);
        } catch (err) {
          reportConsoleError(formatCaughtError(err, "ミキサー変更のやり直しに失敗しました。"));
          return;
        }
        internalHistoryRef.current = nextHist;
        if (!state) setInternalState(nextHist.present);
        setInternalHistory(nextHist);
        setConsoleError(null);
      },
      "ミキサー変更のやり直しに失敗しました。",
    );
  };

  const effectiveSceneSearch = sceneSearchError ? lastValidSceneSearchRef.current : sceneSearch;
  const visibleScenes = useMemo(
    () => filterAndSortMixerScenes(scenes, effectiveSceneSearch),
    [scenes, effectiveSceneSearch],
  );
  const customSceneCount = useMemo(() => scenes.filter((s) => !s.builtIn).length, [scenes]);
  const abDiff = useMemo(() => computeMixerAbDiff(snapshotA, snapshotB), [snapshotA, snapshotB]);

  const validateSceneNameDraft = (raw: string, forSave: boolean): string | null => {
    if (hasControlCharsMixer(raw)) return "シーン名に制御文字は使用できません。";
    if (raw.length > MAX_MIXER_SCENE_NAME_LEN) {
      return `シーン名は ${MAX_MIXER_SCENE_NAME_LEN} 文字以内で入力してください。`;
    }
    if (forSave && raw.trim().length === 0) return "シーン名を入力してください。";
    return null;
  };

  const validateSceneMemoDraft = (raw: string): string | null => {
    if (hasControlCharsMixer(raw)) return "用途メモに制御文字は使用できません。";
    if (raw.length > MAX_MIXER_SCENE_MEMO_LEN) {
      return `用途メモは ${MAX_MIXER_SCENE_MEMO_LEN} 文字以内で入力してください。`;
    }
    return null;
  };

  const validateSceneSearchDraft = (raw: string): string | null => {
    if (hasControlCharsMixer(raw)) return "検索キーワードに制御文字は使用できません。";
    if (raw.length > MAX_MIXER_SEARCH_LEN) {
      return `検索キーワードは ${MAX_MIXER_SEARCH_LEN} 文字以内で入力してください。`;
    }
    return null;
  };

  const persistScenes = (next: MixerScene[]): boolean => {
    let ok = false;
    try {
      ok = saveMixerScenes(next);
    } catch {
      ok = false;
    }
    if (!ok) {
      setSceneFeedback({
        text: "保存先への書き込みに失敗したため、シーン変更を反映できませんでした。",
        isError: true,
      });
      return false;
    }
    setScenes(next);
    return true;
  };

  const handleSaveScene = () => {
    runSyncGuarded(
      "scene-save",
      () => {
        const nameErr = validateSceneNameDraft(sceneNameDraft, true);
        const memoErr = validateSceneMemoDraft(sceneMemoDraft);
        setSceneNameError(nameErr);
        setSceneMemoError(memoErr);
        if (nameErr || memoErr) {
          setSceneFeedback({
            text: nameErr ?? memoErr ?? "入力を確認してください。",
            isError: true,
          });
          return;
        }
        const res = addMixerScene(scenes, {
          name: sceneNameDraft,
          memo: sceneMemoDraft,
          payload: extractPayloadFromMixerState(mixerState),
        });
        if (!res.ok) {
          setSceneNameError(res.message);
          setSceneFeedback({ text: res.message, isError: true });
          return;
        }
        if (!persistScenes(res.scenes)) return;
        setSceneNameDraft("");
        setSceneMemoDraft("");
        setSceneNameError(null);
        setSceneMemoError(null);
        setSceneFeedback({ text: res.message, isError: false });
      },
      "シーンの保存に失敗しました。",
    );
  };

  const handleToggleFavoriteScene = (id: string) => {
    runSyncGuarded(
      `scene-fav:${id}`,
      () => {
        const res = toggleFavoriteMixerScene(scenes, id);
        if (res.ok && !persistScenes(res.scenes)) return;
        setSceneFeedback({ text: res.message, isError: !res.ok });
      },
      "お気に入りの切り替えに失敗しました。",
    );
  };

  const handleApplyScene = (scene: MixerScene) => {
    runSyncGuarded(
      `scene-apply:${scene.id}`,
      () => {
        const nextState = applyPayloadToMixerState(mixerState, scene.payload);
        try {
          onChange?.(nextState);
        } catch (err) {
          reportConsoleError(formatCaughtError(err, "シーンの呼び出しに失敗しました。"));
          return;
        }
        const nextHist = pushMixerHistory(internalHistoryRef.current, nextState, MAX_MIXER_HISTORY);
        internalHistoryRef.current = nextHist;
        if (!state) setInternalState(nextState);
        setInternalHistory(nextHist);
        setConsoleError(null);
        setSceneFeedback({ text: `シーン「${scene.name}」を呼び出しました。`, isError: false });
      },
      "シーンの呼び出しに失敗しました。",
    );
  };

  const handleDeleteScene = (id: string) => {
    runSyncGuarded(
      `scene-del:${id}`,
      () => {
        const res = deleteMixerScene(scenes, id);
        if (res.ok && !persistScenes(res.scenes)) return;
        setSceneFeedback({ text: res.message, isError: !res.ok });
      },
      "シーンの削除に失敗しました。",
    );
  };

  const buildShareContent = (fmt: MixerExportFormat) => {
    const input = { state: mixerState, scenes, snapshotA, snapshotB };
    if (fmt === "markdown") {
      return {
        text: buildMixerMarkdownReport(input),
        filename: "fairlight-mixer-balance.md",
        mime: "text/markdown;charset=utf-8",
        warning: null as string | null,
      };
    }
    if (fmt === "csv") {
      return {
        text: buildMixerCsvReport(input),
        filename: "fairlight-mixer-balance.csv",
        mime: "text/csv;charset=utf-8",
        warning: null as string | null,
      };
    }
    const pack = buildMixerJsonPack(input);
    return {
      text: pack.json,
      filename: "fairlight-mixer-scenes.json",
      mime: "application/json;charset=utf-8",
      warning: pack.warning,
    };
  };

  const handleGenerateExport = (fmt: MixerExportFormat, download: boolean) => {
    runSyncGuarded(
      download ? `share-export:${fmt}` : `share-fmt:${fmt}`,
      () => {
        setExportFormat(fmt);
        const built = buildShareContent(fmt);
        setShareText(built.text);
        setShareJsonInvalid(false);
        if (download) {
          const dl = triggerMixerDownload(built.filename, built.text, built.mime);
          if (!dl.ok) {
            setShareFeedback({ text: dl.message, isError: true });
            return;
          }
        }
        setShareFeedback({
          text:
            built.warning ??
            `${fmt.toUpperCase()} を${download ? "書き出しました" : "生成しました"}。`,
          isError: false,
        });
      },
      "バランス表の書き出しに失敗しました。",
    );
  };

  const handleCopyShare = () => {
    void runAsyncGuarded(
      "share-copy",
      async () => {
        const content = shareText || buildShareContent(exportFormat).text;
        if (!shareText) setShareText(content);
        if (
          typeof navigator === "undefined" ||
          typeof navigator.clipboard?.writeText !== "function"
        ) {
          setShareFeedback({
            text: "クリップボード非対応のためテキスト欄から手動でコピーしてください。",
            isError: true,
          });
          return;
        }
        try {
          await navigator.clipboard.writeText(content);
          if (mountedRef.current) {
            setShareFeedback({ text: "クリップボードへコピーしました。", isError: false });
          }
        } catch {
          if (mountedRef.current) {
            setShareFeedback({
              text: "コピーに失敗しました。手動でコピーしてください。",
              isError: true,
            });
          }
        }
      },
      "クリップボードへのコピーに失敗しました。",
    );
  };

  const handleImportJson = () => {
    runSyncGuarded(
      "share-import",
      () => {
        const gate = validateMixerJsonPack(shareText);
        if (!gate.ok) {
          setShareJsonInvalid(true);
          setShareFeedback({ text: gate.message, isError: true });
          return;
        }
        const res = importMixerJsonPack(shareText, scenes, importPolicy);
        if (!res.ok) {
          setShareJsonInvalid(true);
          setShareFeedback({ text: res.message, isError: true });
          return;
        }
        let saved = false;
        try {
          saved = saveMixerScenes(res.scenes);
        } catch {
          saved = false;
        }
        if (!saved) {
          setShareFeedback({
            text: "保存先への書き込みに失敗したため、JSON 取り込みを反映できませんでした。",
            isError: true,
          });
          return;
        }
        setScenes(res.scenes);
        setShareJsonInvalid(false);
        const notes = [...res.warnings];
        if (gate.duplicateNames.length > 0) {
          notes.push(`パック内に重複シーン名 ${gate.duplicateNames.length}件を含みます`);
        }
        const detail = notes.length > 0 ? `（${notes.join(" / ")}）` : "";
        setShareFeedback({ text: `${res.message}${detail}`, isError: false });
      },
      "JSON の取り込みに失敗しました。",
    );
  };

  const handleSelectStrip = (stripId: string) => {
    runSyncGuarded(
      `select-strip:${stripId}`,
      () => {
        onSelectStrip?.(stripId);
        setInternalSelectedId(stripId);
      },
      "チャンネルの選択に失敗しました。",
    );
  };

  const handleConsoleKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.key !== "Escape") return;
    if (isEditableMixerTarget(e.target)) return;
    if (isShareOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) setIsShareOpen(false);
      return;
    }
    if (isScenesOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) setIsScenesOpen(false);
      return;
    }
    if (isCompareOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) setIsCompareOpen(false);
    }
  };

  const evaluation = useMemo(
    () =>
      evaluateFairlightMixer(mixerState, {
        isPlaying,
        trackInputLevelsDb,
      }),
    [mixerState, isPlaying, trackInputLevelsDb],
  );

  const anySoloActive = evaluation.hasSoloedTrack || evaluation.hasSoloedSubBus;
  const anyMuteActive =
    mixerState.tracks.some((t) => t.muted) ||
    MIXER_SUB_BUS_IDS.some((id) => mixerState.buses[id].muted) ||
    mixerState.buses.master.muted;

  return (
    <section
      data-testid="fairlight-mixer-console"
      data-playing={isPlaying ? "true" : "false"}
      data-ducking-enabled={mixerState.ducking.enabled ? "true" : "false"}
      data-ducking-active={evaluation.ducking.active ? "true" : "false"}
      aria-label="Fairlight マルチトラック・ミキサーコンソール"
      onKeyDown={handleConsoleKeyDown}
      className="flex min-w-0 shrink-0 flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
    >
      {consoleError && (
        <div
          role="alert"
          data-testid="fairlight-mixer-error-banner"
          className="border-b border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 py-1 text-[10px] font-medium text-[var(--btn-danger-fg)]"
        >
          {consoleError}
        </div>
      )}
      {/* Top Studio Console Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1.5">
        <div className="flex items-center gap-2">
          <SlidersVertical className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span className="text-[11px] font-bold tracking-[0.04em] text-[var(--text-primary)]">
            ミキサーコンソール
          </span>
          <span
            data-testid="fairlight-mixer-transport-badge"
            className={`rounded-[2px] px-1.5 py-0.5 text-[10px] font-semibold ${
              isPlaying
                ? "border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            }`}
          >
            {isPlaying ? "再生中" : "停止中・無音"}
          </span>
          <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
            {mixerState.tracks.length} TRK / {MIXER_SUB_BUS_IDS.length} BUS + MASTER
          </span>
        </div>

        {/* Sidechain Auto-Ducking Switch & Console Global Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="fairlight-mixer-ducking-toggle"
            aria-label="Dialogue バスから BGM バスへの自動サイドチェインダッキング切替"
            aria-pressed={mixerState.ducking.enabled}
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={() =>
              commitState(
                updateSidechainDucking(mixerState, {
                  enabled: !mixerState.ducking.enabled,
                }),
                "ducking-toggle:header",
              )
            }
            className={`flex h-[22px] items-center gap-1.5 rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
              mixerState.ducking.enabled
                ? evaluation.ducking.active
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--accent-focus)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <ArrowRightLeft className="h-3 w-3" />
            <span>ダッキング DLG→BGM</span>
            <span className="font-timecode text-[10px]">
              {!mixerState.ducking.enabled
                ? "OFF"
                : evaluation.ducking.active
                  ? `-${evaluation.ducking.gainReductionDb.toFixed(1)}dB`
                  : `-${mixerState.ducking.maxReductionDb}dB待機`}
            </span>
          </button>

          <button
            type="button"
            data-testid="fairlight-mixer-clear-solos"
            disabled={!anySoloActive}
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={() => commitState(clearAllMixerSolos(mixerState), "clear-solos")}
            className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
              anySoloActive
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
          >
            Solo解除
          </button>

          {onUndo && onRedo && (
            <div className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                data-testid="fairlight-mixer-undo-btn"
                disabled={!canUndo}
                title={
                  lastUndoLabel
                    ? `元に戻す: ${lastUndoLabel} (Ctrl/Cmd+Z)`
                    : "元に戻す (Ctrl/Cmd+Z)"
                }
                aria-label="音声スタジオの操作を元に戻す"
                onKeyDown={preventRepeatMixerButtonKey}
                onClick={() =>
                  runSyncGuarded(
                    "studio-undo",
                    () => onUndo(),
                    "音声スタジオの取り消しに失敗しました。",
                  )
                }
                className="border border-transparent flex h-[18px] items-center gap-0.5 rounded-[2px] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-2.5 w-2.5" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="fairlight-mixer-redo-btn"
                disabled={!canRedo}
                title={
                  lastRedoLabel
                    ? `やり直す: ${lastRedoLabel} (Ctrl/Cmd+Shift+Z)`
                    : "やり直す (Ctrl/Cmd+Shift+Z)"
                }
                aria-label="音声スタジオの操作をやり直す"
                onKeyDown={preventRepeatMixerButtonKey}
                onClick={() =>
                  runSyncGuarded(
                    "studio-redo",
                    () => onRedo(),
                    "音声スタジオのやり直しに失敗しました。",
                  )
                }
                className="border border-transparent flex h-[18px] items-center gap-0.5 rounded-[2px] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-2.5 w-2.5" />
                <span>やり直す</span>
              </button>
            </div>
          )}

          <button
            type="button"
            data-testid="fairlight-mixer-clear-peaks-btn"
            title="全トラック・サブバス・マスターのピークホールドとクリップ表示をリセット"
            aria-label="全チャンネルのピーク表示をクリア"
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={handleClearPeaks}
            className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            ピーククリア
          </button>

          <button
            type="button"
            data-testid="fairlight-mixer-clear-mutes"
            disabled={!anyMuteActive}
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={() => commitState(clearAllMixerMutes(mixerState), "clear-mutes")}
            className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
              anyMuteActive
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
          >
            Mute解除
          </button>

          <button
            type="button"
            data-testid="fairlight-mixer-reset-unity"
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={() => commitState(resetAllMixerGainsToUnity(mixerState), "reset-all-unity")}
            className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>0dB初期化</span>
          </button>
        </div>
      </header>

      {/* Scenes, Console-wide A/B Compare & 3-Format Balance Sheet Toolbar */}
      <div
        data-testid="mixer-scenes-ops-bar"
        className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-3 py-1"
      >
        <div className="flex flex-wrap items-center gap-1">
          {!(onUndo && onRedo) && (
            <>
              <button
                type="button"
                data-testid="mixer-local-undo-btn"
                aria-label="ミキサー変更をひとつ戻す"
                disabled={internalHistory.past.length === 0}
                onKeyDown={preventRepeatMixerButtonKey}
                onClick={handleLocalUndo}
                className={SCENE_BTN_CLS}
              >
                <Undo2 className="h-2.5 w-2.5 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="mixer-local-redo-btn"
                aria-label="ミキサー変更をやり直す"
                disabled={internalHistory.future.length === 0}
                onKeyDown={preventRepeatMixerButtonKey}
                onClick={handleLocalRedo}
                className={SCENE_BTN_CLS}
              >
                <Redo2 className="h-2.5 w-2.5 shrink-0" />
                <span>やり直す</span>
              </button>
              <span
                data-testid="mixer-local-history-count"
                className="px-1 font-timecode text-[10px] text-[var(--text-secondary)]"
              >
                {internalHistory.past.length}/{MAX_MIXER_HISTORY}
              </span>
              <span className="mx-0.5 h-3 w-[1px] bg-[var(--border-default)]" aria-hidden="true" />
            </>
          )}

          <button
            type="button"
            data-testid="mixer-ab-capture-a"
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={() =>
              runSyncGuarded(
                "ab-capture:A",
                () => {
                  setSnapshotA(captureMixerSnapshot("案A", mixerState));
                  setIsCompareOpen(true);
                },
                "案Aの記録に失敗しました。",
              )
            }
            className={snapshotA ? SCENE_BTN_ACTIVE_CLS : SCENE_BTN_CLS}
          >
            <span>{snapshotA ? "案A更新" : "案A記録"}</span>
          </button>
          <button
            type="button"
            data-testid="mixer-ab-capture-b"
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={() =>
              runSyncGuarded(
                "ab-capture:B",
                () => {
                  setSnapshotB(captureMixerSnapshot("案B", mixerState));
                  setIsCompareOpen(true);
                },
                "案Bの記録に失敗しました。",
              )
            }
            className={snapshotB ? SCENE_BTN_ACTIVE_CLS : SCENE_BTN_CLS}
          >
            <span>{snapshotB ? "案B更新" : "案B記録"}</span>
          </button>
          <button
            type="button"
            data-testid="mixer-ab-compare-toggle"
            aria-expanded={isCompareOpen}
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={() =>
              runSyncGuarded(
                "drawer-toggle:compare",
                () => setIsCompareOpen((v) => !v),
                "比較欄の切り替えに失敗しました。",
              )
            }
            className={isCompareOpen ? SCENE_BTN_ACTIVE_CLS : SCENE_BTN_CLS}
          >
            <GitCompare className="h-2.5 w-2.5 shrink-0" />
            <span>比較</span>
          </button>
          <span
            data-testid="mixer-ab-diff-badge"
            className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
          >
            {abDiff ? `差分 ${abDiff.changedCount}項目` : "差分 未比較"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="mixer-scenes-toggle"
            aria-expanded={isScenesOpen}
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={() =>
              runSyncGuarded(
                "drawer-toggle:scenes",
                () => {
                  setIsScenesOpen((v) => !v);
                  setIsShareOpen(false);
                },
                "シーン欄の切り替えに失敗しました。",
              )
            }
            className={isScenesOpen ? SCENE_BTN_ACTIVE_CLS : SCENE_BTN_CLS}
          >
            <Bookmark className="h-2.5 w-2.5 shrink-0" />
            <span>シーン ({customSceneCount})</span>
          </button>
          <button
            type="button"
            data-testid="mixer-share-toggle"
            aria-expanded={isShareOpen}
            onKeyDown={preventRepeatMixerButtonKey}
            onClick={() =>
              runSyncGuarded(
                "drawer-toggle:share",
                () => {
                  const next = !isShareOpen;
                  setIsShareOpen(next);
                  setIsScenesOpen(false);
                  if (next && !shareText) {
                    setShareText(buildShareContent(exportFormat).text);
                  }
                },
                "共有欄の切り替えに失敗しました。",
              )
            }
            className={isShareOpen ? SCENE_BTN_ACTIVE_CLS : SCENE_BTN_CLS}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span>共有</span>
          </button>
        </div>
      </div>

      {/* Collapsible Console-wide A/B Compare Drawer */}
      {isCompareOpen && (
        <div
          data-testid="mixer-ab-compare-drawer"
          className="grid grid-cols-1 gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[10px] sm:grid-cols-3"
        >
          <div className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5">
            <div className="min-w-0">
              <div className="font-semibold text-[var(--text-primary)]">案A（全体バランス）</div>
              <div className="truncate font-timecode text-[var(--text-secondary)]">
                {snapshotA ? formatMixerSceneSummary(snapshotA.payload) : "未記録"}
              </div>
            </div>
            <button
              type="button"
              disabled={!snapshotA}
              onKeyDown={preventRepeatMixerButtonKey}
              onClick={() =>
                snapshotA &&
                commitState(applyPayloadToMixerState(mixerState, snapshotA.payload), "ab-apply:A")
              }
              className={SCENE_BTN_CLS}
            >
              呼出
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5">
            <div className="min-w-0">
              <div className="font-semibold text-[var(--text-primary)]">案B（調整後バランス）</div>
              <div className="truncate font-timecode text-[var(--text-secondary)]">
                {snapshotB ? formatMixerSceneSummary(snapshotB.payload) : "未記録"}
              </div>
            </div>
            <button
              type="button"
              disabled={!snapshotB}
              onKeyDown={preventRepeatMixerButtonKey}
              onClick={() =>
                snapshotB &&
                commitState(applyPayloadToMixerState(mixerState, snapshotB.payload), "ab-apply:B")
              }
              className={SCENE_BTN_CLS}
            >
              呼出
            </button>
          </div>
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5">
            <div className="font-semibold text-[var(--text-primary)]">差分サマリ（A → B）</div>
            <div className="font-timecode text-[var(--text-secondary)]">
              {abDiff
                ? `${abDiff.summary}（計${abDiff.changedCount}項目）`
                : "案A・B記録で差分表示"}
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Mix Scenes Drawer */}
      {isScenesOpen && (
        <div
          data-testid="mixer-scenes-drawer"
          className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[10px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <input
                data-testid="mixer-scene-name-input"
                type="text"
                aria-invalid={sceneNameError !== null}
                value={sceneNameDraft}
                onFocus={() => {
                  if (sceneNameError === null) sceneNameOriginRef.current = sceneNameDraft;
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  setSceneNameDraft(val);
                  setSceneNameError(validateSceneNameDraft(val, false));
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) handleSaveScene();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) {
                      if (sceneNameError !== null) {
                        setSceneNameDraft(sceneNameOriginRef.current);
                      }
                      setSceneNameError(null);
                    }
                  }
                }}
                placeholder="シーン名（例：対談BGM控えめ）"
                className={`h-[22px] w-full min-w-0 rounded-[2px] border bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none sm:w-[180px] ${
                  sceneNameError
                    ? "border-[var(--status-danger)]"
                    : "border-[var(--border-default)]"
                }`}
              />
              <input
                data-testid="mixer-scene-memo-input"
                type="text"
                aria-invalid={sceneMemoError !== null}
                value={sceneMemoDraft}
                onFocus={() => {
                  if (sceneMemoError === null) sceneMemoOriginRef.current = sceneMemoDraft;
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  setSceneMemoDraft(val);
                  setSceneMemoError(validateSceneMemoDraft(val));
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) handleSaveScene();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) {
                      if (sceneMemoError !== null) {
                        setSceneMemoDraft(sceneMemoOriginRef.current);
                      }
                      setSceneMemoError(null);
                    }
                  }
                }}
                placeholder="用途メモ（任意）"
                className={`h-[22px] w-full min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none sm:min-w-[140px] ${
                  sceneMemoError
                    ? "border-[var(--status-danger)]"
                    : "border-[var(--border-default)]"
                }`}
              />
              <button
                type="button"
                data-testid="mixer-scene-save-btn"
                onKeyDown={preventRepeatMixerButtonKey}
                onClick={handleSaveScene}
                className={SCENE_BTN_ACTIVE_CLS}
              >
                <Bookmark className="h-2.5 w-2.5 shrink-0" />
                <span>保存</span>
              </button>
            </div>
            <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
              <div className="relative flex min-w-0 flex-1 items-center sm:flex-none">
                <Search className="pointer-events-none absolute left-1.5 h-2.5 w-2.5 text-[var(--text-secondary)]" />
                <input
                  data-testid="mixer-scene-search-input"
                  type="text"
                  aria-invalid={sceneSearchError !== null}
                  value={sceneSearch}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSceneSearch(val);
                    const err = validateSceneSearchDraft(val);
                    setSceneSearchError(err);
                    if (!err) {
                      lastValidSceneSearchRef.current = val;
                    }
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e)) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.repeat) {
                        setSceneSearch("");
                        setSceneSearchError(null);
                        lastValidSceneSearchRef.current = "";
                      }
                    }
                  }}
                  placeholder="名前・メモ検索"
                  className={`h-[22px] w-full min-w-0 rounded-[2px] border bg-[var(--bg-surface)] pl-5 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none sm:w-[135px] ${
                    sceneSearchError
                      ? "border-[var(--status-danger)]"
                      : "border-[var(--border-default)]"
                  }`}
                />
              </div>
              {sceneSearch && (
                <button
                  type="button"
                  data-testid="mixer-scene-search-clear"
                  aria-label="シーン検索を解除"
                  onKeyDown={preventRepeatMixerButtonKey}
                  onClick={() =>
                    runSyncGuarded(
                      "scene-search-clear",
                      () => {
                        setSceneSearch("");
                        setSceneSearchError(null);
                        lastValidSceneSearchRef.current = "";
                      },
                      "シーン検索の解除に失敗しました。",
                    )
                  }
                  className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" strokeWidth={2} />
                </button>
              )}
              <span
                data-testid="mixer-scene-count"
                className="shrink-0 whitespace-nowrap font-timecode text-[var(--text-secondary)]"
              >
                表示 {visibleScenes.length}/{scenes.length}
              </span>
            </div>
          </div>

          {sceneNameError && (
            <div
              role="alert"
              data-testid="mixer-scene-name-error"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {sceneNameError}
            </div>
          )}
          {sceneMemoError && (
            <div
              role="alert"
              data-testid="mixer-scene-memo-error"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {sceneMemoError}
            </div>
          )}
          {sceneSearchError && (
            <div
              role="alert"
              data-testid="mixer-scene-search-error"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {sceneSearchError}
            </div>
          )}

          {sceneFeedback && (
            <div
              data-testid="mixer-scene-feedback"
              role={sceneFeedback.isError ? "alert" : "status"}
              className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                sceneFeedback.isError
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {sceneFeedback.text}
            </div>
          )}

          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
            {visibleScenes.map((scene) => (
              <div
                key={scene.id}
                data-testid="mixer-scene-card"
                data-scene-favorite={scene.favorite ? "true" : "false"}
                data-scene-builtin={scene.builtIn ? "true" : "false"}
                className="flex flex-col justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate font-semibold text-[var(--text-primary)]">
                      {scene.favorite ? "★ " : ""}
                      {scene.name}
                    </span>
                    {scene.builtIn && (
                      <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-[1px] text-[10px] text-[var(--text-secondary)]">
                        既定
                      </span>
                    )}
                  </div>
                  {scene.memo && (
                    <div className="line-clamp-2 text-[var(--text-secondary)]">{scene.memo}</div>
                  )}
                  <div className="font-timecode text-[var(--text-secondary)]">
                    {formatMixerSceneSummary(scene.payload)}
                  </div>
                </div>
                <div className="flex items-center justify-end gap-1 pt-0.5">
                  <button
                    type="button"
                    onKeyDown={preventRepeatMixerButtonKey}
                    onClick={() => handleToggleFavoriteScene(scene.id)}
                    className={SCENE_BTN_CLS}
                  >
                    <Star className="h-2.5 w-2.5 shrink-0" />
                    <span>{scene.favorite ? "解除" : "固定"}</span>
                  </button>
                  <button
                    type="button"
                    onKeyDown={preventRepeatMixerButtonKey}
                    onClick={() => handleApplyScene(scene)}
                    className={SCENE_BTN_ACTIVE_CLS}
                  >
                    <span>呼出</span>
                  </button>
                  <button
                    type="button"
                    disabled={scene.builtIn}
                    title={scene.builtIn ? "既定シーンは削除できません" : "このシーンを削除"}
                    onKeyDown={preventRepeatMixerButtonKey}
                    onClick={() => handleDeleteScene(scene.id)}
                    className={SCENE_BTN_CLS}
                  >
                    <Trash2 className="h-2.5 w-2.5 shrink-0" />
                    <span>削除</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Collapsible 3-Format Balance Sheet Share Drawer */}
      {isShareOpen && (
        <div
          data-testid="mixer-share-drawer"
          className="space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[10px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[var(--text-primary)]">
                バランス表・シーン共有（内部記号非露出）
              </span>
              <div className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
                {(
                  [
                    ["markdown", "Markdown"],
                    ["csv", "CSV"],
                    ["json", "JSON"],
                  ] as const
                ).map(([fmt, label]) => (
                  <button
                    key={fmt}
                    type="button"
                    data-testid={`mixer-share-fmt-${fmt}`}
                    aria-pressed={exportFormat === fmt}
                    onKeyDown={preventRepeatMixerButtonKey}
                    onClick={() => handleGenerateExport(fmt, false)}
                    className={`h-[18px] whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium ${
                      exportFormat === fmt
                        ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="inline-flex items-center gap-1 whitespace-nowrap text-[var(--text-secondary)]">
                <span>重複時の扱い</span>
                <select
                  data-testid="mixer-import-policy-select"
                  value={importPolicy}
                  onChange={(e) => setImportPolicy(e.target.value as MixerImportPolicy)}
                  className="h-[20px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名保存</option>
                </select>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="mixer-share-export-btn"
                onKeyDown={preventRepeatMixerButtonKey}
                onClick={() => handleGenerateExport(exportFormat, true)}
                className={SCENE_BTN_CLS}
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>書出</span>
              </button>
              <button
                type="button"
                disabled={asyncBusyKeys.has("share-copy")}
                data-testid="mixer-share-copy-btn"
                onKeyDown={preventRepeatMixerButtonKey}
                onClick={handleCopyShare}
                className={SCENE_BTN_CLS}
              >
                <Copy className="h-2.5 w-2.5 shrink-0" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                data-testid="mixer-share-import-btn"
                onKeyDown={preventRepeatMixerButtonKey}
                onClick={handleImportJson}
                className={SCENE_BTN_ACTIVE_CLS}
              >
                <Upload className="h-2.5 w-2.5 shrink-0" />
                <span>読込</span>
              </button>
            </div>
          </div>

          <textarea
            data-testid="mixer-share-textarea"
            aria-invalid={shareJsonInvalid}
            rows={4}
            value={shareText}
            onFocus={() => {
              if (!shareJsonInvalid) shareTextOriginRef.current = shareText;
            }}
            onChange={(e) => {
              setShareText(e.target.value);
              if (shareJsonInvalid) setShareJsonInvalid(false);
            }}
            onKeyDown={(e) => {
              if (isImeComposingKeyEvent(e)) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) {
                  if (shareJsonInvalid) setShareText(shareTextOriginRef.current);
                  setShareJsonInvalid(false);
                }
              }
            }}
            placeholder="バランス表プレビュー、または取り込む JSON シーンパックをここへ貼り付け"
            className={`w-full rounded-[2px] border bg-[var(--bg-surface)] px-2 py-1.5 font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${
              shareJsonInvalid ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
            }`}
          />

          {shareFeedback && (
            <div
              data-testid="mixer-share-feedback"
              role={shareFeedback.isError ? "alert" : "status"}
              className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                shareFeedback.isError
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {shareFeedback.text}
            </div>
          )}
        </div>
      )}

      {/* Main Mixer Console Strip Bay */}
      <div className="flex items-stretch gap-3 overflow-x-auto p-2.5">
        {/* Section 1: Audio Track Channel Strips */}
        <div data-testid="fairlight-mixer-tracks-section" className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between px-0.5 text-[10px] font-semibold tracking-[0.04em] text-[var(--text-secondary)]">
            <span>音声トラック</span>
            <span className="font-timecode">
              FX REV {formatMeterDb(evaluation.fxSends.reverbDb)} / DLY{" "}
              {formatMeterDb(evaluation.fxSends.delayDb)}
            </span>
          </div>
          <div className="flex items-stretch gap-1.5">
            {mixerState.tracks.length === 0 ? (
              <div
                data-testid="fairlight-mixer-empty-tracks"
                className="flex min-h-[260px] w-[240px] flex-col items-center justify-center gap-2.5 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-5 text-center"
              >
                <SlidersVertical className="h-5 w-5 text-[var(--text-secondary)]" />
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                    音声トラックがまだありません
                  </div>
                  <p className="text-[10px] leading-relaxed text-[var(--text-secondary)]">
                    タイムラインに音声トラックを追加すると、ここに実作品のミキサーチャンネルが表示されます。
                  </p>
                </div>
                {onAddAudioTrack && (
                  <div className="flex flex-col items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      data-testid="fairlight-mixer-add-audio-track"
                      onKeyDown={preventRepeatMixerButtonKey}
                      onClick={() =>
                        runSyncGuarded(
                          "add-track:audio_ambient",
                          () => onAddAudioTrack("audio_ambient"),
                          "音声トラックの追加に失敗しました。",
                        )
                      }
                      className="flex h-[26px] items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-3 text-[10px] font-semibold text-[var(--accent-on-solid)] transition-colors enabled:hover:brightness-110"
                    >
                      <Plus className="h-3 w-3" />
                      <span>音声トラックを追加</span>
                    </button>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="fairlight-mixer-add-bgm-track"
                        onKeyDown={preventRepeatMixerButtonKey}
                        onClick={() =>
                          runSyncGuarded(
                            "add-track:audio_bgm",
                            () => onAddAudioTrack("audio_bgm"),
                            "BGM トラックの追加に失敗しました。",
                          )
                        }
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        + BGM
                      </button>
                      <button
                        type="button"
                        data-testid="fairlight-mixer-add-sfx-track"
                        onKeyDown={preventRepeatMixerButtonKey}
                        onClick={() =>
                          runSyncGuarded(
                            "add-track:audio_sfx",
                            () => onAddAudioTrack("audio_sfx"),
                            "効果音トラックの追加に失敗しました。",
                          )
                        }
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        + 効果音
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              mixerState.tracks.map((track) => (
                <TrackStripCard
                  key={track.id}
                  track={track}
                  evaluated={evaluation.tracks[track.id]}
                  selected={activeSelectedId === track.id}
                  compact={compact}
                  peakClearRevision={effectivePeakClearRevision}
                  onSelect={() => handleSelectStrip(track.id)}
                  onGainChange={(nextGainDb) =>
                    commitState(updateTrackStrip(mixerState, track.id, { gainDb: nextGainDb }))
                  }
                  onResetUnity={() =>
                    commitState(
                      resetTrackGainToUnity(mixerState, track.id),
                      `track-reset-unity:${track.id}`,
                    )
                  }
                  onPanChange={(nextPan) =>
                    commitState(updateTrackStrip(mixerState, track.id, { pan: nextPan }))
                  }
                  onToggleMute={() =>
                    commitState(toggleTrackMute(mixerState, track.id), `track-mute:${track.id}`)
                  }
                  onToggleSolo={() =>
                    commitState(toggleTrackSolo(mixerState, track.id), `track-solo:${track.id}`)
                  }
                  onOutputBusChange={(outputBus) =>
                    commitState(
                      updateTrackStrip(mixerState, track.id, { outputBus }),
                      `track-bus:${track.id}`,
                    )
                  }
                  onToggleDspBypass={() =>
                    commitState(
                      updateTrackStrip(mixerState, track.id, { dspBypassed: !track.dspBypassed }),
                      `track-dsp:${track.id}`,
                    )
                  }
                  onReverbSendChange={(reverb) =>
                    commitState(updateTrackStrip(mixerState, track.id, { fxSends: { reverb } }))
                  }
                  onDelaySendChange={(delay) =>
                    commitState(updateTrackStrip(mixerState, track.id, { fxSends: { delay } }))
                  }
                  getSliderValue={rangeDrafts.getValue}
                  bindSlider={rangeDrafts.bindRange}
                />
              ))
            )}
          </div>
        </div>

        {/* Vertical Console Divider */}
        <div aria-hidden="true" className="w-[1px] shrink-0 bg-[var(--border-default)]" />

        {/* Section 2: Sub-Bus Strips (Dialogue / BGM / SFX) + Inline Sidechain Ducking Strip */}
        <div data-testid="fairlight-mixer-subbuses-section" className="flex flex-col gap-1.5">
          <div className="px-0.5 text-[10px] font-semibold tracking-[0.04em] text-[var(--text-secondary)]">
            サブバス（声・BGM・効果音）＆自動ダッキング
          </div>
          <div className="flex items-stretch gap-1.5">
            {MIXER_SUB_BUS_IDS.map((busId) => {
              const bus = mixerState.buses[busId];
              return (
                <BusStripCard
                  key={busId}
                  bus={bus}
                  evaluated={evaluation.buses[busId]}
                  isMaster={false}
                  selected={activeSelectedId === busId}
                  compact={compact}
                  peakClearRevision={effectivePeakClearRevision}
                  duckingTargetHint={
                    busId === mixerState.ducking.targetBus
                      ? {
                          enabled: mixerState.ducking.enabled,
                          maxReductionDb: mixerState.ducking.maxReductionDb,
                        }
                      : null
                  }
                  onSelect={() => handleSelectStrip(busId)}
                  onGainChange={(nextGainDb) =>
                    commitState(updateBusStrip(mixerState, busId, { gainDb: nextGainDb }))
                  }
                  onResetUnity={() =>
                    commitState(resetBusGainToUnity(mixerState, busId), `bus-reset-unity:${busId}`)
                  }
                  onPanChange={(nextPan) =>
                    commitState(updateBusStrip(mixerState, busId, { pan: nextPan }))
                  }
                  onToggleMute={() =>
                    commitState(toggleBusMute(mixerState, busId), `bus-mute:${busId}`)
                  }
                  onToggleSolo={() =>
                    commitState(toggleBusSolo(mixerState, busId), `bus-solo:${busId}`)
                  }
                  onToggleDspBypass={() =>
                    commitState(
                      updateBusStrip(mixerState, busId, { dspBypassed: !bus.dspBypassed }),
                      `bus-dsp:${busId}`,
                    )
                  }
                />
              );
            })}
            <SidechainDuckingStrip
              mixerState={mixerState}
              duckingActive={evaluation.ducking.active}
              gainReductionDb={evaluation.ducking.gainReductionDb}
              onToggleEnabled={() =>
                commitState(
                  updateSidechainDucking(mixerState, {
                    enabled: !mixerState.ducking.enabled,
                  }),
                  "ducking-toggle:strip",
                )
              }
              onChangeDepthDb={(maxReductionDb) =>
                commitState(updateSidechainDucking(mixerState, { maxReductionDb }))
              }
              onChangeThresholdDb={(thresholdDb) =>
                commitState(updateSidechainDucking(mixerState, { thresholdDb }))
              }
              onChangeAttackMs={(attackMs) =>
                commitState(updateSidechainDucking(mixerState, { attackMs }))
              }
              onChangeReleaseMs={(releaseMs) =>
                commitState(updateSidechainDucking(mixerState, { releaseMs }))
              }
              getSliderValue={rangeDrafts.getValue}
              bindSlider={rangeDrafts.bindRange}
            />
          </div>
        </div>

        {/* Vertical Console Divider */}
        <div aria-hidden="true" className="w-[1px] shrink-0 bg-[var(--tone-emerald-border)]" />

        {/* Section 3: Master Bus Strip */}
        <div data-testid="fairlight-mixer-master-section" className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between px-0.5 text-[10px] font-semibold tracking-[0.04em] text-[var(--status-ok)]">
            <span>マスターバス</span>
            {mixerState.buses.master.dimmed && (
              <span
                data-testid="mixer-master-dim-badge"
                className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 text-[10px] font-bold text-[var(--tone-amber-fg)]"
              >
                -20dB
              </span>
            )}
          </div>
          <BusStripCard
            bus={mixerState.buses.master}
            evaluated={evaluation.buses.master}
            isMaster
            selected={activeSelectedId === "master"}
            compact={compact}
            peakClearRevision={effectivePeakClearRevision}
            onSelect={() => handleSelectStrip("master")}
            onGainChange={(nextGainDb) =>
              commitState(updateBusStrip(mixerState, "master", { gainDb: nextGainDb }))
            }
            onResetUnity={() =>
              commitState(resetBusGainToUnity(mixerState, "master"), "bus-reset-unity:master")
            }
            onPanChange={(nextPan) =>
              commitState(updateBusStrip(mixerState, "master", { pan: nextPan }))
            }
            onToggleMute={() => commitState(toggleBusMute(mixerState, "master"), "bus-mute:master")}
            onToggleSolo={() => {}}
            onToggleDim={() => commitState(toggleMasterDim(mixerState), "bus-dim:master")}
            onToggleDspBypass={() =>
              commitState(
                updateBusStrip(mixerState, "master", {
                  dspBypassed: !mixerState.buses.master.dspBypassed,
                }),
                "bus-dsp:master",
              )
            }
          />
        </div>
      </div>
    </section>
  );
}
