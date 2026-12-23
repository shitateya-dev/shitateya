import {
  Activity,
  BookmarkPlus,
  Download,
  Music2,
  Redo2,
  Repeat,
  RotateCcw,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  Waves,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { KEYFRAME_PROPERTIES } from "../../app/studioTypes";
import type {
  KeyframePropertyDto,
  KeyframeSpecDto,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";
import {
  evaluateKeyframeSeries,
  getKeyframePropertyMeta,
  type KeyframeBezierHandles,
  normalizeKeyframesForProperty,
} from "./keyframeCurveMath";
import {
  type AudioReactiveRule,
  type BeatPulseRule,
  type BeatPulseWaveform,
  BUILTIN_EXPRESSION_PRESETS,
  bakeExpressionToKeyframes,
  buildExpressionPreviewSvg,
  buildSampleTimesMs,
  createDefaultRuleForKind,
  DEMO_AUDIO_ENVELOPE_SAMPLES,
  EXPRESSION_BAKE_FPS_OPTIONS,
  type ExpressionBakeFps,
  type ExpressionPresetTemplate,
  type ExpressionRule,
  type ExpressionRuleKind,
  evaluateExpressionSamples,
  getExpressionRuleKindLabel,
  getLoopOutModeLabel,
  getPropertyAmplitudeMax,
  type LoopOutMode,
  type LoopOutRule,
  MAX_PHASE_OFFSET_MS,
  MAX_PULSE_MS,
  MAX_THRESHOLD_DB,
  MAX_WIGGLE_FREQ_HZ,
  MAX_WIGGLE_OCTAVES,
  MIN_THRESHOLD_DB,
  MIN_WIGGLE_FREQ_HZ,
  MIN_WIGGLE_OCTAVES,
  normalizeBakeFps,
  parseAudioEnvelopeText,
  resolveLocalBeatTimesMs,
  sanitizeExpressionRule,
  type WiggleRule,
} from "./proceduralExpressionsEngine";
import {
  type CustomExpressionPreset,
  type ExpressionConflictPolicy,
  getExpressionsStoreView,
  makeClipPropKey,
  proceduralExpressionsStoreActions,
  useProceduralExpressionsState,
} from "./proceduralExpressionsStore";
import { computeBeatGridTicks, MAX_BPM, MIN_BPM } from "./timelineMarkersBeat";
import { useTimelineMarkersState } from "./timelineMarkersStore";

export interface PropertyReplaceResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface ProceduralExpressionsPanelProps {
  projectId: string | null | undefined;
  clip: TimelineClipDto_Serialize;
  property: KeyframePropertyDto;
  baseValue: number;
  playheadLocalMs: number;
  customHandlesById: Readonly<Record<string, KeyframeBezierHandles>>;
  onSelectProperty: (property: KeyframePropertyDto) => void;
  onReplacePropertyKeyframes: (
    property: KeyframePropertyDto,
    nextKeyframes: readonly KeyframeSpecDto[],
    restoreHandlesById: Readonly<Record<string, KeyframeBezierHandles | null>>,
  ) => Promise<PropertyReplaceResult>;
}

const ACTION_BTN_CLASS =
  "inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const ACCENT_BTN_CLASS =
  "inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const INPUT_CLASS =
  "h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]";

const INPUT_INVALID_CLASS =
  "h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--btn-danger-border)]";

const RULE_TABS: readonly { id: ExpressionRuleKind; label: string }[] = [
  { id: "wiggle", label: "揺れ" },
  { id: "loop_out", label: "ループ" },
  { id: "beat_pulse", label: "ビート" },
  { id: "audio_reactive", label: "音声" },
] as const;

const LOOP_MODES: readonly LoopOutMode[] = ["cycle", "pingpong", "offset", "continue"] as const;

const WAVEFORM_OPTIONS: readonly { id: BeatPulseWaveform; label: string }[] = [
  { id: "punch", label: "パンチ" },
  { id: "exp", label: "指数減衰" },
  { id: "sine", label: "正弦波" },
  { id: "triangle", label: "三角波" },
  { id: "square", label: "矩形波" },
] as const;

const PREVIEW_W = 248;
const PREVIEW_H = 72;

type PanelNotice =
  | { readonly tone: "info" | "success"; readonly text: string }
  | { readonly tone: "error"; readonly text: string };

function isImeOrRepeatEvent(e: KeyboardEvent<HTMLElement>): boolean {
  return Boolean(e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat);
}

function renderKindIcon(kind: ExpressionRuleKind) {
  switch (kind) {
    case "wiggle":
      return <Waves className="h-3 w-3 shrink-0" />;
    case "loop_out":
      return <Repeat className="h-3 w-3 shrink-0" />;
    case "beat_pulse":
      return <Music2 className="h-3 w-3 shrink-0" />;
    case "audio_reactive":
      return <Activity className="h-3 w-3 shrink-0" />;
  }
}

export function ProceduralExpressionsPanel({
  projectId,
  clip,
  property,
  baseValue,
  playheadLocalMs,
  customHandlesById,
  onSelectProperty,
  onReplacePropertyKeyframes,
}: ProceduralExpressionsPanelProps) {
  const storeView = useProceduralExpressionsState(projectId);
  const markersState = useTimelineMarkersState();

  const clipPropKey = makeClipPropKey(clip.id, property);
  const storedEntry = storeView.snapshot.rulesByClipProp[clipPropKey];
  const backupEntry = storeView.snapshot.backupsByClipProp[clipPropKey];
  const isApplied = Boolean(storedEntry?.applied && backupEntry);

  const [draftRule, setDraftRule] = useState<ExpressionRule>(() =>
    storedEntry
      ? sanitizeExpressionRule(storedEntry.rule, property)
      : createDefaultRuleForKind("wiggle", property),
  );
  const [bakeFps, setBakeFps] = useState<ExpressionBakeFps>(() =>
    storedEntry ? normalizeBakeFps(storedEntry.bakeFps) : 30,
  );
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  // Audio envelope text editor
  const [envelopeText, setEnvelopeText] = useState("");
  const [envelopeInvalid, setEnvelopeInvalid] = useState(false);

  // Numeric field validation state (for explicit aria-invalid)
  const [bpmDraft, setBpmDraft] = useState<string>("120");
  const [bpmInvalid, setBpmInvalid] = useState(false);
  const [freqDraft, setFreqDraft] = useState<string>("2.5");
  const [freqInvalid, setFreqInvalid] = useState(false);

  // Custom preset save / JSON share drawer
  const [presetName, setPresetName] = useState("");
  const [presetNote, setPresetNote] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [sharePolicy, setSharePolicy] = useState<ExpressionConflictPolicy>("skip");
  const [shareText, setShareText] = useState("");
  const [shareInvalid, setShareInvalid] = useState(false);

  const busyRef = useRef(false);
  const preserveNextNoticeRef = useRef(false);
  const activeIdentityRef = useRef(`${projectId ?? "default"}::${clip.id}::${property}`);
  activeIdentityRef.current = `${projectId ?? "default"}::${clip.id}::${property}`;

  // Sync draft rule whenever project / clip / property changes (strict isolation).
  const prevSyncKeyRef = useRef<string>("");
  useEffect(() => {
    const syncKey = `${projectId ?? "default"}::${clip.id}::${property}`;
    if (syncKey === prevSyncKeyRef.current) return;
    prevSyncKeyRef.current = syncKey;

    const nextEntry = storeView.snapshot.rulesByClipProp[makeClipPropKey(clip.id, property)];
    const nextRule = nextEntry
      ? sanitizeExpressionRule(nextEntry.rule, property)
      : createDefaultRuleForKind("wiggle", property);
    setDraftRule(nextRule);
    setBakeFps(nextEntry ? normalizeBakeFps(nextEntry.bakeFps) : 30);
    if (preserveNextNoticeRef.current) {
      preserveNextNoticeRef.current = false;
    } else {
      setNotice(null);
    }
    setEnvelopeInvalid(false);
    setBpmInvalid(false);
    setFreqInvalid(false);
    setShareInvalid(false);
    if (nextRule.kind === "beat_pulse") {
      setBpmDraft(String(nextRule.bpm));
    }
    if (nextRule.kind === "wiggle") {
      setFreqDraft(String(nextRule.freqHz));
    }
    if (nextRule.kind === "audio_reactive") {
      setEnvelopeText(nextRule.envelopeSamples.slice(0, 64).join(", "));
    }
  }, [projectId, clip.id, property, storeView.snapshot.rulesByClipProp]);

  // LIFO Escape handler for collapsible share drawer (capture phase + IME keyCode 229 guard).
  useEffect(() => {
    if (!shareOpen || isBusy) return;
    const onKeyDown = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === "Escape" && !ev.isComposing && ev.keyCode !== 229 && !ev.repeat) {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        setShareOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [shareOpen, isBusy]);

  const propMeta = getKeyframePropertyMeta(property);
  const ampMax = getPropertyAmplitudeMax(property);
  const hasActiveGaussianBlur = useMemo(
    () => (clip.effects ?? []).some((eff) => eff.kind === "gaussian_blur" && eff.enabled),
    [clip.effects],
  );
  const existingPropNodes = useMemo(
    () => normalizeKeyframesForProperty(clip.keyframes, property, customHandlesById),
    [clip.keyframes, property, customHandlesById],
  );

  // Use initial backup keyframes as base when re-evaluating LoopOut so re-apply stays stable.
  const loopBaseKeyframes = useMemo(
    () => (backupEntry ? backupEntry.keyframes : clip.keyframes),
    [backupEntry, clip.keyframes],
  );
  const loopBaseHandles = useMemo(
    () => (backupEntry ? backupEntry.handlesById : customHandlesById),
    [backupEntry, customHandlesById],
  );

  const previewData = useMemo(() => {
    const safeDur = Math.max(0, Math.round(clip.durationMs));
    if (safeDur <= 0) {
      return {
        path: "",
        basePath: "",
        areaPath: "",
        beatXs: [] as number[],
        bakedCount: 0,
        previewWarning: "クリップ尺が 0ms のためプレビューできません。",
      };
    }

    const times = buildSampleTimesMs(safeDur, 24);
    const sampleTimes =
      times.length > 96
        ? times.filter(
            (_, idx) => idx % Math.ceil(times.length / 96) === 0 || idx === times.length - 1,
          )
        : times;
    const values = evaluateExpressionSamples(
      {
        property,
        rule: draftRule,
        clipDurationMs: safeDur,
        clipStartMs: clip.startMs,
        baseValue,
        baseKeyframes: loopBaseKeyframes,
        baseHandlesById: loopBaseHandles,
        fps: bakeFps,
        hasActiveGaussianBlur,
      },
      sampleTimes,
    );
    const samples = sampleTimes.map((timeMs, idx) => ({ timeMs, value: values[idx] }));
    const baseSamples = sampleTimes.map((timeMs) => ({
      timeMs,
      value:
        existingPropNodes.length > 0
          ? evaluateKeyframeSeries(existingPropNodes, timeMs, baseValue).value
          : baseValue,
    }));

    const svg = buildExpressionPreviewSvg(
      samples,
      PREVIEW_W,
      PREVIEW_H,
      Math.min(baseValue, ...values),
      Math.max(baseValue, ...values),
      safeDur,
    );
    const baseSvg = buildExpressionPreviewSvg(
      baseSamples,
      PREVIEW_W,
      PREVIEW_H,
      svg.yMin,
      svg.yMax,
      safeDur,
    );

    const beatXs =
      draftRule.kind === "beat_pulse"
        ? resolveLocalBeatTimesMs(draftRule, clip.startMs, safeDur)
            .slice(0, 48)
            .map((bt) => Number(((bt / safeDur) * PREVIEW_W).toFixed(1)))
        : [];

    const dryBake = bakeExpressionToKeyframes({
      property,
      rule: draftRule,
      clipDurationMs: safeDur,
      clipStartMs: clip.startMs,
      baseValue,
      baseKeyframes: loopBaseKeyframes,
      baseHandlesById: loopBaseHandles,
      fps: bakeFps,
      hasActiveGaussianBlur,
    });

    return {
      path: svg.path,
      basePath: baseSvg.path,
      areaPath: svg.areaPath,
      beatXs,
      bakedCount: dryBake.ok ? dryBake.keyframes.length : 0,
      previewWarning: dryBake.ok ? dryBake.warning : dryBake.reason,
    };
  }, [
    clip.durationMs,
    clip.startMs,
    property,
    draftRule,
    baseValue,
    loopBaseKeyframes,
    loopBaseHandles,
    bakeFps,
    hasActiveGaussianBlur,
    existingPropNodes,
  ]);

  const updateDraftRule = (nextRule: ExpressionRule, pushUndo = true) => {
    const swappedAudio = nextRule.kind === "audio_reactive" && nextRule.minVal > nextRule.maxVal;
    const sanitized = sanitizeExpressionRule(nextRule, property);
    setDraftRule(sanitized);
    proceduralExpressionsStoreActions.setRuleDraft(
      projectId,
      clip.id,
      property,
      sanitized,
      bakeFps,
      {
        pushUndo,
      },
    );
    if (swappedAudio) {
      setNotice({
        tone: "info",
        text: "出力最小値が最大値より大きかったため、自動で入れ替えて正規化しました。",
      });
    }
  };

  const handleSwitchRuleKind = (kind: ExpressionRuleKind) => {
    const next = createDefaultRuleForKind(kind, property);
    setNotice(null);
    setEnvelopeInvalid(false);
    setBpmInvalid(false);
    setFreqInvalid(false);
    if (next.kind === "beat_pulse") setBpmDraft(String(next.bpm));
    if (next.kind === "wiggle") setFreqDraft(String(next.freqHz));
    if (next.kind === "audio_reactive") {
      setEnvelopeText(next.envelopeSamples.slice(0, 64).join(", "));
    }
    updateDraftRule(next, true);
  };

  const handleApplyPresetTemplate = (tpl: ExpressionPresetTemplate) => {
    if (tpl.defaultProperty !== property) {
      preserveNextNoticeRef.current = true;
      onSelectProperty(tpl.defaultProperty);
    }
    const targetProp = tpl.defaultProperty;
    const sanitized = sanitizeExpressionRule(tpl.rule, targetProp);
    setDraftRule(sanitized);
    setBakeFps(tpl.bakeFps);
    setEnvelopeInvalid(false);
    setBpmInvalid(false);
    setFreqInvalid(false);
    if (sanitized.kind === "beat_pulse") setBpmDraft(String(sanitized.bpm));
    if (sanitized.kind === "wiggle") setFreqDraft(String(sanitized.freqHz));
    if (sanitized.kind === "audio_reactive") {
      setEnvelopeText(sanitized.envelopeSamples.slice(0, 64).join(", "));
    }
    proceduralExpressionsStoreActions.setRuleDraft(
      projectId,
      clip.id,
      targetProp,
      sanitized,
      tpl.bakeFps,
      { pushUndo: true },
    );
    setNotice({
      tone: "info",
      text: `プリセット「${tpl.name}」を読み込みました。「キーフレームへ適用」で反映できます。`,
    });
  };

  const handleApplyCustomPreset = (preset: CustomExpressionPreset) => {
    if (preset.property !== property) {
      preserveNextNoticeRef.current = true;
      onSelectProperty(preset.property);
    }
    const sanitized = sanitizeExpressionRule(preset.rule, preset.property);
    setDraftRule(sanitized);
    setBakeFps(preset.bakeFps);
    if (sanitized.kind === "beat_pulse") setBpmDraft(String(sanitized.bpm));
    if (sanitized.kind === "wiggle") setFreqDraft(String(sanitized.freqHz));
    if (sanitized.kind === "audio_reactive") {
      setEnvelopeText(sanitized.envelopeSamples.slice(0, 64).join(", "));
    }
    proceduralExpressionsStoreActions.setRuleDraft(
      projectId,
      clip.id,
      preset.property,
      sanitized,
      preset.bakeFps,
      { pushUndo: true },
    );
    setNotice({ tone: "info", text: `自作ルール「${preset.name}」を読み込みました。` });
  };

  const handleImportTimelineBeats = () => {
    if (draftRule.kind !== "beat_pulse") return;
    const cfg = markersState.beatConfig;
    const totalMs = Math.max(clip.startMs + clip.durationMs + 1000, 60_000);
    const ticks = computeBeatGridTicks(cfg, totalMs);
    const markerTimes = markersState.markers.map((m) => m.timeMs);
    const absCandidates = ticks.length > 0 ? ticks.map((t) => t.timeMs) : markerTimes;
    const clipLocalHits = absCandidates.filter(
      (absMs) => absMs >= clip.startMs && absMs <= clip.startMs + clip.durationMs,
    );
    const nextRule: BeatPulseRule = {
      ...draftRule,
      bpm: cfg.bpm,
      phaseMs: 0,
      customBeatTimesAbsMs: clipLocalHits.length > 0 ? clipLocalHits : undefined,
    };
    setBpmDraft(String(cfg.bpm));
    setBpmInvalid(false);
    updateDraftRule(nextRule, true);
    setNotice({
      tone: "info",
      text:
        clipLocalHits.length > 0
          ? `タイムラインのビート ${clipLocalHits.length} 拍（BPM ${cfg.bpm}）をクリップ内座標へ変換して取り込みました。`
          : `BPM ${cfg.bpm} を取り込みました（クリップ範囲内の拍は自動生成されます）。`,
    });
  };

  const handleParseEnvelopeText = () => {
    if (draftRule.kind !== "audio_reactive") return;
    const parsed = parseAudioEnvelopeText(envelopeText);
    if (!parsed.ok) {
      setEnvelopeInvalid(true);
      setNotice({ tone: "error", text: parsed.error });
      return;
    }
    setEnvelopeInvalid(false);
    const nextRule: AudioReactiveRule = {
      ...draftRule,
      envelopeSamples: parsed.samples,
    };
    updateDraftRule(nextRule, true);
    const extra: string[] = [];
    if (parsed.clampedCount > 0) extra.push(`範囲補正 ${parsed.clampedCount}件`);
    if (parsed.ignoredCount > 0) extra.push(`無効値除外 ${parsed.ignoredCount}件`);
    if (parsed.truncated) extra.push("上限超過分を切詰");
    setNotice({
      tone: "success",
      text: `音声エンベロープ ${parsed.samples.length} 点を取り込みました${extra.length > 0 ? `（${extra.join("・")}）` : ""}。`,
    });
  };

  const handleBakeAndApply = async () => {
    if (busyRef.current) return;
    if (bpmInvalid || freqInvalid || envelopeInvalid) {
      setNotice({
        tone: "error",
        text: "入力エラーが残っています。赤枠の項目を修正してから適用してください。",
      });
      return;
    }

    const originIdentity = activeIdentityRef.current;
    const originClipId = clip.id;
    const originProp = property;
    const preBakeForProp = clip.keyframes.filter((kf) => kf.property === originProp);
    const preBakeHandles: Record<string, KeyframeBezierHandles> = {};
    for (const kf of preBakeForProp) {
      if (customHandlesById[kf.id]) {
        preBakeHandles[kf.id] = customHandlesById[kf.id];
      }
    }

    const baked = bakeExpressionToKeyframes({
      property: originProp,
      rule: draftRule,
      clipDurationMs: clip.durationMs,
      clipStartMs: clip.startMs,
      baseValue,
      baseKeyframes: loopBaseKeyframes,
      baseHandlesById: loopBaseHandles,
      fps: bakeFps,
      hasActiveGaussianBlur,
    });
    if (!baked.ok) {
      setNotice({ tone: "error", text: baked.reason });
      return;
    }

    busyRef.current = true;
    setIsBusy(true);
    try {
      const clearHandles: Record<string, KeyframeBezierHandles | null> = {};
      for (const oldKf of preBakeForProp) {
        clearHandles[oldKf.id] = null;
      }
      const replaced = await onReplacePropertyKeyframes(originProp, baked.keyframes, clearHandles);
      if (!replaced.ok) {
        if (activeIdentityRef.current === originIdentity) {
          setNotice({
            tone: "error",
            text: replaced.error ?? "キーフレームの反映に失敗したため変更を中止しました。",
          });
        }
        return;
      }
      // ALWAYS persist applied rule & backup for the target clip+property, even if user switched tabs mid-flight.
      const committed = proceduralExpressionsStoreActions.recordAppliedRule(
        projectId,
        originClipId,
        originProp,
        baked.sanitizedRule,
        baked.bakeFps,
        preBakeForProp,
        preBakeHandles,
      );
      if (activeIdentityRef.current !== originIdentity) {
        return;
      }
      if (!committed.ok) {
        setNotice({
          tone: "error",
          text: committed.error ?? "ルール情報の保存に失敗しました。",
        });
        return;
      }
      setDraftRule(baked.sanitizedRule);
      const warnSuffix = baked.warning ? ` / 注意: ${baked.warning}` : "";
      setNotice({
        tone: "success",
        text: `${getExpressionRuleKindLabel(baked.sanitizedRule.kind)}ルールを ${baked.keyframes.length} 点の正規キーフレームへ焼き込みました（間引き ${baked.thinnedCount} 点）${warnSuffix}`,
      });
    } finally {
      busyRef.current = false;
      setIsBusy(false);
    }
  };

  const handleClearAndRestore = async () => {
    if (busyRef.current || !backupEntry) return;
    const originIdentity = activeIdentityRef.current;
    const originClipId = clip.id;
    const originProp = property;

    busyRef.current = true;
    setIsBusy(true);
    try {
      const currentForProp = clip.keyframes.filter((kf) => kf.property === originProp);
      const nextHandles: Record<string, KeyframeBezierHandles | null> = {};
      for (const oldKf of currentForProp) {
        nextHandles[oldKf.id] = null;
      }
      for (const [id, h] of Object.entries(backupEntry.handlesById)) {
        nextHandles[id] = h;
      }
      const restored = await onReplacePropertyKeyframes(
        originProp,
        backupEntry.keyframes,
        nextHandles,
      );
      if (!restored.ok) {
        if (activeIdentityRef.current === originIdentity) {
          setNotice({
            tone: "error",
            text: restored.error ?? "元のキーフレーム復元中にエラーが発生しました。",
          });
        }
        return;
      }
      // ALWAYS clear backup for the target clip+property once keyframes are restored.
      const committed = proceduralExpressionsStoreActions.clearAppliedBackup(
        projectId,
        originClipId,
        originProp,
      );
      if (activeIdentityRef.current !== originIdentity) return;
      if (!committed.ok) {
        setNotice({ tone: "error", text: committed.error ?? "ルール解除の保存に失敗しました。" });
        return;
      }
      setNotice({
        tone: "info",
        text: `ルールを解除し、初回適用前の ${propMeta.label} キーフレーム（${backupEntry.keyframes.length} 点）を復元しました。`,
      });
    } finally {
      busyRef.current = false;
      setIsBusy(false);
    }
  };

  const syncDraftAfterHistory = () => {
    const latest = getExpressionsStoreView(projectId).snapshot.rulesByClipProp[clipPropKey];
    const nextRule = latest
      ? sanitizeExpressionRule(latest.rule, property)
      : createDefaultRuleForKind("wiggle", property);
    setDraftRule(nextRule);
    setBakeFps(latest ? latest.bakeFps : 30);
    if (nextRule.kind === "beat_pulse") setBpmDraft(String(nextRule.bpm));
    if (nextRule.kind === "wiggle") setFreqDraft(String(nextRule.freqHz));
    if (nextRule.kind === "audio_reactive") {
      setEnvelopeText(nextRule.envelopeSamples.slice(0, 64).join(", "));
    }
    setBpmInvalid(false);
    setFreqInvalid(false);
    setEnvelopeInvalid(false);
  };

  const handleUndoRule = () => {
    const res = proceduralExpressionsStoreActions.undoRuleEdits(projectId);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error ?? "取り消しに失敗しました。" });
      return;
    }
    syncDraftAfterHistory();
    setNotice({
      tone: "info",
      text: "ルール設定の変更を 1 つ戻しました（反映済み動きは再適用で更新）。",
    });
  };

  const handleRedoRule = () => {
    const res = proceduralExpressionsStoreActions.redoRuleEdits(projectId);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error ?? "やり直しに失敗しました。" });
      return;
    }
    syncDraftAfterHistory();
    setNotice({ tone: "info", text: "ルール設定の変更をやり直しました。" });
  };

  const handleSaveCustomPreset = () => {
    const res = proceduralExpressionsStoreActions.saveCustomPreset(
      projectId,
      presetName,
      presetNote,
      property,
      draftRule,
      bakeFps,
    );
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    setPresetName("");
    setPresetNote("");
    setNotice({ tone: "success", text: res.message });
  };

  const handleExportPack = () => {
    const res = proceduralExpressionsStoreActions.exportPackJson(projectId);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    setShareText(res.json);
    setShareInvalid(false);
    setNotice({ tone: "success", text: res.message });
  };

  const handleImportPack = () => {
    const res = proceduralExpressionsStoreActions.importPackJson(projectId, shareText, sharePolicy);
    setShareInvalid(!res.ok);
    setNotice({ tone: res.ok ? "success" : "error", text: res.message });
  };

  const activeErrorText =
    notice?.tone === "error" ? notice.text : storeView.storageError ? storeView.storageError : null;

  const activeStatusText = notice && notice.tone !== "error" ? notice.text : null;

  const playheadRatio =
    clip.durationMs > 0 ? Math.max(0, Math.min(1, playheadLocalMs / clip.durationMs)) : 0;
  const playheadX = Number((playheadRatio * PREVIEW_W).toFixed(1));

  const favSet = new Set(storeView.snapshot.favoritePresetIds);
  const sortedPresets = [...storeView.snapshot.customPresets].sort((a, b) => {
    const af = favSet.has(a.id) ? 0 : 1;
    const bf = favSet.has(b.id) ? 0 : 1;
    return af - bf;
  });

  return (
    <section
      data-testid="procedural-expressions-panel"
      aria-label="プロシージャル式・音声連動アニメーション"
      className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex min-w-0 items-center gap-1 text-[10px]">
          <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="font-semibold text-[var(--text-primary)]">
            式・音声連動アニメーション
          </span>
          {isApplied && (
            <span
              data-testid="expr-applied-badge"
              className="shrink-0 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-1 py-0 text-[10px] font-medium text-[var(--tone-emerald-fg)]"
            >
              適用中
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="expr-undo-btn"
            aria-label="ルール設定を戻す"
            disabled={!storeView.canUndo || isBusy}
            onClick={handleUndoRule}
            className={ACTION_BTN_CLASS}
          >
            <Undo2 className="h-3 w-3 shrink-0" />
          </button>
          <button
            type="button"
            data-testid="expr-redo-btn"
            aria-label="ルール設定をやり直す"
            disabled={!storeView.canRedo || isBusy}
            onClick={handleRedoRule}
            className={ACTION_BTN_CLASS}
          >
            <Redo2 className="h-3 w-3 shrink-0" />
          </button>
          <button
            type="button"
            data-testid="expr-share-toggle-btn"
            aria-expanded={shareOpen}
            disabled={isBusy}
            onClick={() => setShareOpen((v) => !v)}
            className={shareOpen ? ACCENT_BTN_CLASS : ACTION_BTN_CLASS}
          >
            共有
          </button>
        </div>
      </div>

      {/* Target Property + Bake FPS */}
      <div className="grid grid-cols-2 gap-1.5">
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">対象プロパティ</span>
          <select
            aria-label="式を適用するプロパティ"
            data-testid="expr-property-select"
            value={property}
            disabled={isBusy}
            onChange={(e) => onSelectProperty(e.target.value as KeyframePropertyDto)}
            className="h-[24px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
          >
            {KEYFRAME_PROPERTIES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">焼き込み FPS</span>
          <select
            aria-label="焼き込みフレームレート"
            data-testid="expr-fps-select"
            value={bakeFps}
            disabled={isBusy}
            onChange={(e) => {
              const nextFps = normalizeBakeFps(Number(e.target.value));
              setBakeFps(nextFps);
              proceduralExpressionsStoreActions.setRuleDraft(
                projectId,
                clip.id,
                property,
                draftRule,
                nextFps,
              );
            }}
            className="h-[24px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
          >
            {EXPRESSION_BAKE_FPS_OPTIONS.map((fps) => (
              <option key={fps} value={fps}>
                {fps} fps
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Blur inactive warning */}
      {property === "blur_radius" && !hasActiveGaussianBlur && (
        <div
          data-testid="expr-blur-warning"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--tone-amber-fg)] break-words"
        >
          有効なガウスぼかしエフェクトがないため、書き出し時はぼかし値が 0
          になります。先に効果タブでガウスぼかしを追加してください。
        </div>
      )}

      {/* Rule Kind Tabs */}
      <div role="tablist" aria-label="ルール種別" className="grid grid-cols-4 gap-1">
        {RULE_TABS.map((tab) => {
          const active = draftRule.kind === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`expr-tab-${tab.id}`}
              disabled={isBusy}
              onClick={() => handleSwitchRuleKind(tab.id)}
              className={`inline-flex items-center justify-center gap-0.5 rounded-[2px] border px-1 py-1 text-[10px] font-medium ${
                active
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {renderKindIcon(tab.id)}
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Quick Studio Presets */}
      <div className="space-y-1">
        <span className="block text-[10px] text-[var(--text-muted)]">定番プリセット</span>
        <div className="flex flex-wrap gap-1">
          {BUILTIN_EXPRESSION_PRESETS.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              data-testid={`expr-preset-${tpl.id}`}
              disabled={isBusy}
              title={tpl.description}
              onClick={() => handleApplyPresetTemplate(tpl)}
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
            >
              {tpl.name}
            </button>
          ))}
        </div>
      </div>

      {/* Real-time Waveform Preview SVG */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>プレビュー波形</span>
          <span className="tabular-nums">生成見込 {previewData.bakedCount} 点</span>
        </div>
        <svg
          data-testid="expr-preview-svg"
          viewBox={`0 0 ${PREVIEW_W} ${PREVIEW_H}`}
          className="h-[72px] w-full overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
          role="img"
          aria-label="プロシージャル式プレビュー波形"
        >
          {/* Center reference line */}
          <line
            x1={0}
            y1={PREVIEW_H / 2}
            x2={PREVIEW_W}
            y2={PREVIEW_H / 2}
            stroke="var(--border-subtle)"
            strokeDasharray="3 3"
            strokeWidth={1}
          />
          {/* Beat markers */}
          {previewData.beatXs.map((bx) => (
            <line
              key={bx}
              x1={bx}
              y1={0}
              x2={bx}
              y2={PREVIEW_H}
              stroke="var(--tone-amber-border)"
              strokeOpacity={0.5}
              strokeWidth={1}
            />
          ))}
          {/* Baseline curve */}
          {previewData.basePath && (
            <path
              d={previewData.basePath}
              fill="none"
              stroke="var(--text-muted)"
              strokeDasharray="2 2"
              strokeWidth={1}
            />
          )}
          {/* Expression filled area & curve */}
          {previewData.areaPath && <path d={previewData.areaPath} fill="var(--accent-tint)" />}
          {previewData.path && (
            <path
              data-testid="expr-preview-path"
              d={previewData.path}
              fill="none"
              stroke="var(--accent-focus)"
              strokeWidth={1.75}
            />
          )}
          {/* Playhead cursor */}
          <line
            x1={playheadX}
            y1={0}
            x2={playheadX}
            y2={PREVIEW_H}
            stroke="var(--tone-emerald-border)"
            strokeWidth={1}
          />
        </svg>
        {previewData.previewWarning && (
          <p className="text-[10px] leading-snug text-[var(--tone-amber-fg)] break-words">
            {previewData.previewWarning}
          </p>
        )}
      </div>

      {/* Rule-specific Parameter Controls */}
      {draftRule.kind === "wiggle" && (
        <WiggleControls
          rule={draftRule}
          ampMax={ampMax}
          step={propMeta.step}
          freqDraft={freqDraft}
          freqInvalid={freqInvalid}
          disabled={isBusy}
          onFreqDraftChange={(raw) => {
            setFreqDraft(raw);
            const num = Number.parseFloat(raw);
            if (!Number.isFinite(num) || num < MIN_WIGGLE_FREQ_HZ || num > MAX_WIGGLE_FREQ_HZ) {
              setFreqInvalid(true);
              setNotice({
                tone: "error",
                text: `周波数は ${MIN_WIGGLE_FREQ_HZ}〜${MAX_WIGGLE_FREQ_HZ} Hz の数値で入力してください。`,
              });
              return;
            }
            setFreqInvalid(false);
            setNotice(null);
            updateDraftRule({ ...draftRule, freqHz: num }, true);
          }}
          onChange={(next) => updateDraftRule(next, true)}
        />
      )}

      {draftRule.kind === "loop_out" && (
        <LoopOutControls
          rule={draftRule}
          existingCount={existingPropNodes.length}
          disabled={isBusy}
          onChange={(next) => updateDraftRule(next, true)}
        />
      )}

      {draftRule.kind === "beat_pulse" && (
        <BeatPulseControls
          rule={draftRule}
          ampMax={ampMax}
          step={propMeta.step}
          bpmDraft={bpmDraft}
          bpmInvalid={bpmInvalid}
          disabled={isBusy}
          onBpmDraftChange={(raw) => {
            setBpmDraft(raw);
            const num = Number.parseFloat(raw);
            if (!Number.isFinite(num) || num < MIN_BPM || num > MAX_BPM) {
              setBpmInvalid(true);
              setNotice({
                tone: "error",
                text: `BPM は ${MIN_BPM}〜${MAX_BPM} の数値で入力してください。`,
              });
              return;
            }
            setBpmInvalid(false);
            setNotice(null);
            updateDraftRule({ ...draftRule, bpm: num, customBeatTimesAbsMs: undefined }, true);
          }}
          onImportTimelineBeats={handleImportTimelineBeats}
          onChange={(next) => updateDraftRule(next, true)}
        />
      )}

      {draftRule.kind === "audio_reactive" && (
        <AudioReactiveControls
          rule={draftRule}
          propMin={propMeta.min}
          propMax={propMeta.max}
          propStep={propMeta.step}
          envelopeText={envelopeText}
          envelopeInvalid={envelopeInvalid}
          disabled={isBusy}
          onEnvelopeTextChange={(val) => {
            setEnvelopeText(val);
            if (envelopeInvalid) setEnvelopeInvalid(false);
          }}
          onApplyEnvelopeText={handleParseEnvelopeText}
          onLoadDemoEnvelope={() => {
            setEnvelopeText(DEMO_AUDIO_ENVELOPE_SAMPLES.join(", "));
            setEnvelopeInvalid(false);
            updateDraftRule(
              { ...draftRule, envelopeSamples: [...DEMO_AUDIO_ENVELOPE_SAMPLES] },
              true,
            );
            setNotice({ tone: "info", text: "内蔵デモ波形（120BPM 風・32 点）を読み込みました。" });
          }}
          onLoadSilence={() => {
            const silence = new Array<number>(16).fill(0);
            setEnvelopeText(silence.join(", "));
            setEnvelopeInvalid(false);
            updateDraftRule({ ...draftRule, envelopeSamples: silence }, true);
            setNotice({
              tone: "info",
              text: "無音エンベロープを設定しました（最小値へ安全固定）。",
            });
          }}
          onChange={(next) => updateDraftRule(next, true)}
        />
      )}

      {/* Single alert / status slot (no duplicate role="alert") */}
      {activeErrorText && (
        <div
          role="alert"
          data-testid="expr-error-alert"
          className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--btn-danger-fg)] break-words"
        >
          {activeErrorText}
        </div>
      )}
      {!activeErrorText && activeStatusText && (
        <div
          role="status"
          data-testid="expr-status-message"
          className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug break-words ${
            notice?.tone === "success"
              ? "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
              : "border-[var(--tone-blue-border)] bg-[var(--toast-info-bg)] text-[var(--tone-blue-fg)]"
          }`}
        >
          {activeStatusText}
        </div>
      )}

      {/* Apply (Bake) / Restore Buttons */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          data-testid="expr-apply-btn"
          disabled={isBusy}
          onClick={() => void handleBakeAndApply()}
          className={ACCENT_BTN_CLASS}
        >
          <Sparkles className="h-3 w-3 shrink-0" />
          <span>{isBusy ? "反映中…" : isApplied ? "再適用（焼込）" : "キーフレームへ適用"}</span>
        </button>
        <button
          type="button"
          data-testid="expr-restore-btn"
          disabled={isBusy || !backupEntry}
          onClick={() => void handleClearAndRestore()}
          className={ACTION_BTN_CLASS}
        >
          <RotateCcw className="h-3 w-3 shrink-0" />
          <span>ルール解除（戻す）</span>
        </button>
      </div>

      {/* Custom Presets Save */}
      <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
        <div className="flex gap-1">
          <input
            type="text"
            aria-label="自作ルール名"
            data-testid="expr-preset-name-input"
            value={presetName}
            maxLength={48}
            disabled={isBusy}
            placeholder="自作ルール名（例：見出し鼓動）"
            onChange={(e) => setPresetName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isImeOrRepeatEvent(e)) {
                e.preventDefault();
                handleSaveCustomPreset();
              }
            }}
            className={INPUT_CLASS}
          />
          <button
            type="button"
            data-testid="expr-preset-save-btn"
            disabled={isBusy}
            onClick={handleSaveCustomPreset}
            className={`${ACTION_BTN_CLASS} shrink-0`}
          >
            <BookmarkPlus className="h-3 w-3 shrink-0" />
            <span>保存</span>
          </button>
        </div>
        {presetName.length > 0 && (
          <input
            type="text"
            aria-label="自作ルールのメモ"
            data-testid="expr-preset-note-input"
            value={presetNote}
            maxLength={120}
            disabled={isBusy}
            placeholder="メモ（任意）"
            onChange={(e) => setPresetNote(e.target.value)}
            className={INPUT_CLASS}
          />
        )}

        {sortedPresets.length > 0 && (
          <div className="space-y-1">
            {sortedPresets.map((preset) => {
              const isFav = favSet.has(preset.id);
              return (
                <div
                  key={preset.id}
                  data-testid="expr-custom-preset-card"
                  className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px]"
                >
                  <button
                    type="button"
                    aria-pressed={isFav}
                    aria-label={`「${preset.name}」をお気に入り切替`}
                    disabled={isBusy}
                    onClick={() =>
                      proceduralExpressionsStoreActions.toggleFavoritePreset(projectId, preset.id)
                    }
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] ${
                      isFav ? "text-[var(--tone-amber-fg)]" : "text-[var(--text-muted)]"
                    }`}
                  >
                    <Star className="h-3 w-3" fill={isFav ? "currentColor" : "none"} />
                  </button>
                  <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
                    {preset.name}
                  </span>
                  <button
                    type="button"
                    aria-label={`「${preset.name}」を読み込む`}
                    disabled={isBusy}
                    onClick={() => handleApplyCustomPreset(preset)}
                    className={ACTION_BTN_CLASS}
                  >
                    読込
                  </button>
                  <button
                    type="button"
                    aria-label={`「${preset.name}」を削除`}
                    disabled={isBusy}
                    onClick={() => {
                      const res = proceduralExpressionsStoreActions.deleteCustomPreset(
                        projectId,
                        preset.id,
                      );
                      setNotice({ tone: res.ok ? "info" : "error", text: res.message });
                    }}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Collapsible JSON Share Drawer */}
      {shareOpen && (
        <div
          data-testid="expr-share-drawer"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
        >
          <div className="flex items-center justify-between gap-2 text-[10px]">
            <span className="text-[var(--text-secondary)]">重複時の扱い</span>
            <select
              aria-label="共有パック重複時の扱い"
              data-testid="expr-share-policy-select"
              disabled={isBusy}
              value={sharePolicy}
              onChange={(e) => setSharePolicy(e.target.value as ExpressionConflictPolicy)}
              className="h-[24px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none"
            >
              <option value="skip">スキップ</option>
              <option value="overwrite">上書き</option>
              <option value="rename">別名追加</option>
            </select>
          </div>
          <textarea
            aria-label="ルール共有 JSON"
            data-testid="expr-share-textarea"
            rows={4}
            disabled={isBusy}
            value={shareText}
            aria-invalid={shareInvalid}
            onChange={(e) => {
              setShareText(e.target.value);
              if (shareInvalid) setShareInvalid(false);
            }}
            placeholder="共有 JSON をここに貼り付けて取り込めます（Esc で閉じる）"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
          />
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="expr-export-json-btn"
              disabled={isBusy}
              onClick={handleExportPack}
              className={ACTION_BTN_CLASS}
            >
              <Download className="h-3 w-3 shrink-0" />
              <span>JSON 書出</span>
            </button>
            <button
              type="button"
              data-testid="expr-import-json-btn"
              disabled={isBusy}
              onClick={handleImportPack}
              className={ACCENT_BTN_CLASS}
            >
              <Upload className="h-3 w-3 shrink-0" />
              <span>JSON 取込</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function WiggleControls({
  rule,
  ampMax,
  step,
  freqDraft,
  freqInvalid,
  disabled,
  onFreqDraftChange,
  onChange,
}: {
  rule: WiggleRule;
  ampMax: number;
  step: number;
  freqDraft: string;
  freqInvalid: boolean;
  disabled: boolean;
  onFreqDraftChange: (raw: string) => void;
  onChange: (next: WiggleRule) => void;
}) {
  return (
    <div data-testid="expr-controls-wiggle" className="grid grid-cols-2 gap-1.5">
      <label className="min-w-0 space-y-0.5">
        <span className="block text-[10px] text-[var(--text-secondary)]">周波数 (Hz)</span>
        <input
          type="number"
          aria-label="揺れ周波数"
          aria-invalid={freqInvalid}
          data-testid="expr-wiggle-freq-input"
          min={MIN_WIGGLE_FREQ_HZ}
          max={MAX_WIGGLE_FREQ_HZ}
          step={0.1}
          disabled={disabled}
          value={freqDraft}
          onChange={(e) => onFreqDraftChange(e.target.value)}
          className={freqInvalid ? INPUT_INVALID_CLASS : INPUT_CLASS}
        />
      </label>
      <label className="min-w-0 space-y-0.5">
        <span className="block text-[10px] text-[var(--text-secondary)]">振幅</span>
        <input
          type="number"
          aria-label="揺れ振幅"
          data-testid="expr-wiggle-amp-input"
          min={0}
          max={ampMax}
          step={step}
          disabled={disabled}
          value={rule.amplitude}
          onChange={(e) => {
            const num = Number.parseFloat(e.target.value);
            if (!Number.isFinite(num)) return;
            onChange({ ...rule, amplitude: num });
          }}
          className={INPUT_CLASS}
        />
      </label>
      <label className="min-w-0 space-y-0.5">
        <span className="block text-[10px] text-[var(--text-secondary)]">複雑度 (オクターブ)</span>
        <input
          type="number"
          aria-label="揺れオクターブ"
          data-testid="expr-wiggle-octaves-input"
          min={MIN_WIGGLE_OCTAVES}
          max={MAX_WIGGLE_OCTAVES}
          step={1}
          disabled={disabled}
          value={rule.octaves}
          onChange={(e) => {
            const num = Number.parseInt(e.target.value, 10);
            if (!Number.isFinite(num)) return;
            onChange({ ...rule, octaves: num });
          }}
          className={INPUT_CLASS}
        />
      </label>
      <label className="min-w-0 space-y-0.5">
        <span className="block text-[10px] text-[var(--text-secondary)]">乱数シード</span>
        <input
          type="number"
          aria-label="揺れシード"
          data-testid="expr-wiggle-seed-input"
          step={1}
          disabled={disabled}
          value={rule.seed}
          onChange={(e) => {
            const num = Number.parseInt(e.target.value, 10);
            if (!Number.isFinite(num)) return;
            onChange({ ...rule, seed: num });
          }}
          className={INPUT_CLASS}
        />
      </label>
    </div>
  );
}

function LoopOutControls({
  rule,
  existingCount,
  disabled,
  onChange,
}: {
  rule: LoopOutRule;
  existingCount: number;
  disabled: boolean;
  onChange: (next: LoopOutRule) => void;
}) {
  return (
    <div data-testid="expr-controls-loop" className="space-y-1.5">
      <div className="grid grid-cols-4 gap-1">
        {LOOP_MODES.map((mode) => {
          const active = rule.mode === mode;
          return (
            <button
              key={mode}
              type="button"
              aria-pressed={active}
              data-testid={`expr-loop-mode-${mode}`}
              disabled={disabled}
              onClick={() => onChange({ ...rule, mode })}
              className={`rounded-[2px] border px-1 py-1 text-[10px] font-medium ${
                active
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {getLoopOutModeLabel(mode)}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-2 items-end gap-1.5">
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">
            対象点数（0=全区間）
          </span>
          <input
            type="number"
            aria-label="ループ対象キーフレーム数"
            data-testid="expr-loop-num-input"
            min={0}
            max={Math.max(10, existingCount)}
            step={1}
            disabled={disabled}
            value={rule.numKeyframes}
            onChange={(e) => {
              const num = Number.parseInt(e.target.value, 10);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, numKeyframes: Math.max(0, num) });
            }}
            className={INPUT_CLASS}
          />
        </label>
        <p className="text-[10px] text-[var(--text-muted)] tabular-nums">現在 {existingCount} 点</p>
      </div>
    </div>
  );
}

function BeatPulseControls({
  rule,
  ampMax,
  step,
  bpmDraft,
  bpmInvalid,
  disabled,
  onBpmDraftChange,
  onImportTimelineBeats,
  onChange,
}: {
  rule: BeatPulseRule;
  ampMax: number;
  step: number;
  bpmDraft: string;
  bpmInvalid: boolean;
  disabled: boolean;
  onBpmDraftChange: (raw: string) => void;
  onImportTimelineBeats: () => void;
  onChange: (next: BeatPulseRule) => void;
}) {
  return (
    <div data-testid="expr-controls-beat" className="space-y-1.5">
      <div className="grid grid-cols-2 gap-1.5">
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">BPM</span>
          <input
            type="number"
            aria-label="ビートBPM"
            aria-invalid={bpmInvalid}
            data-testid="expr-beat-bpm-input"
            min={MIN_BPM}
            max={MAX_BPM}
            step={1}
            disabled={disabled}
            value={bpmDraft}
            onChange={(e) => onBpmDraftChange(e.target.value)}
            className={bpmInvalid ? INPUT_INVALID_CLASS : INPUT_CLASS}
          />
        </label>
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">波形</span>
          <select
            aria-label="ビート波形"
            data-testid="expr-beat-wave-select"
            disabled={disabled}
            value={rule.waveform}
            onChange={(e) => onChange({ ...rule, waveform: e.target.value as BeatPulseWaveform })}
            className="h-[24px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none"
          >
            {WAVEFORM_OPTIONS.map((w) => (
              <option key={w.id} value={w.id}>
                {w.label}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">振幅</span>
          <input
            type="number"
            aria-label="ビート振幅"
            data-testid="expr-beat-amp-input"
            min={-ampMax}
            max={ampMax}
            step={step}
            disabled={disabled}
            value={rule.amplitude}
            onChange={(e) => {
              const num = Number.parseFloat(e.target.value);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, amplitude: num });
            }}
            className={INPUT_CLASS}
          />
        </label>
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">位相オフセット(ms)</span>
          <input
            type="number"
            aria-label="ビート位相オフセット"
            data-testid="expr-beat-phase-input"
            min={-MAX_PHASE_OFFSET_MS}
            max={MAX_PHASE_OFFSET_MS}
            step={10}
            disabled={disabled}
            value={rule.phaseMs}
            onChange={(e) => {
              const num = Number.parseFloat(e.target.value);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, phaseMs: num });
            }}
            className={INPUT_CLASS}
          />
        </label>
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">アタック(ms)</span>
          <input
            type="number"
            aria-label="ビートアタック"
            data-testid="expr-beat-attack-input"
            min={0}
            max={MAX_PULSE_MS}
            step={10}
            disabled={disabled}
            value={rule.attackMs}
            onChange={(e) => {
              const num = Number.parseFloat(e.target.value);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, attackMs: num });
            }}
            className={INPUT_CLASS}
          />
        </label>
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">ディケイ(ms)</span>
          <input
            type="number"
            aria-label="ビートディケイ"
            data-testid="expr-beat-decay-input"
            min={0}
            max={MAX_PULSE_MS}
            step={10}
            disabled={disabled}
            value={rule.decayMs}
            onChange={(e) => {
              const num = Number.parseFloat(e.target.value);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, decayMs: num });
            }}
            className={INPUT_CLASS}
          />
        </label>
      </div>
      <button
        type="button"
        data-testid="expr-beat-import-timeline-btn"
        disabled={disabled}
        onClick={onImportTimelineBeats}
        className={`${ACTION_BTN_CLASS} w-full`}
      >
        <Music2 className="h-3 w-3 shrink-0" />
        <span>タイムラインの拍・マーカーを取込</span>
      </button>
    </div>
  );
}

function AudioReactiveControls({
  rule,
  propMin,
  propMax,
  propStep,
  envelopeText,
  envelopeInvalid,
  disabled,
  onEnvelopeTextChange,
  onApplyEnvelopeText,
  onLoadDemoEnvelope,
  onLoadSilence,
  onChange,
}: {
  rule: AudioReactiveRule;
  propMin: number;
  propMax: number;
  propStep: number;
  envelopeText: string;
  envelopeInvalid: boolean;
  disabled: boolean;
  onEnvelopeTextChange: (val: string) => void;
  onApplyEnvelopeText: () => void;
  onLoadDemoEnvelope: () => void;
  onLoadSilence: () => void;
  onChange: (next: AudioReactiveRule) => void;
}) {
  return (
    <div data-testid="expr-controls-audio" className="space-y-1.5">
      <div className="grid grid-cols-2 gap-1.5">
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">最小出力値</span>
          <input
            type="number"
            aria-label="音声最小出力値"
            data-testid="expr-audio-min-input"
            min={propMin}
            max={propMax}
            step={propStep}
            disabled={disabled}
            value={rule.minVal}
            onChange={(e) => {
              const num = Number.parseFloat(e.target.value);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, minVal: num });
            }}
            className={INPUT_CLASS}
          />
        </label>
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">最大出力値</span>
          <input
            type="number"
            aria-label="音声最大出力値"
            data-testid="expr-audio-max-input"
            min={propMin}
            max={propMax}
            step={propStep}
            disabled={disabled}
            value={rule.maxVal}
            onChange={(e) => {
              const num = Number.parseFloat(e.target.value);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, maxVal: num });
            }}
            className={INPUT_CLASS}
          />
        </label>
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">しきい値 (dB)</span>
          <input
            type="number"
            aria-label="音声しきい値dB"
            data-testid="expr-audio-threshold-input"
            min={MIN_THRESHOLD_DB}
            max={MAX_THRESHOLD_DB}
            step={1}
            disabled={disabled}
            value={rule.thresholdDb}
            onChange={(e) => {
              const num = Number.parseFloat(e.target.value);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, thresholdDb: num });
            }}
            className={INPUT_CLASS}
          />
        </label>
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">平滑化 (ms)</span>
          <input
            type="number"
            aria-label="音声平滑化ms"
            data-testid="expr-audio-smoothing-input"
            min={0}
            max={MAX_PULSE_MS}
            step={10}
            disabled={disabled}
            value={rule.smoothingMs}
            onChange={(e) => {
              const num = Number.parseFloat(e.target.value);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, smoothingMs: num });
            }}
            className={INPUT_CLASS}
          />
        </label>
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">アタック (ms)</span>
          <input
            type="number"
            aria-label="音声アタックms"
            data-testid="expr-audio-attack-input"
            min={0}
            max={MAX_PULSE_MS}
            step={10}
            disabled={disabled}
            value={rule.attackMs}
            onChange={(e) => {
              const num = Number.parseFloat(e.target.value);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, attackMs: num });
            }}
            className={INPUT_CLASS}
          />
        </label>
        <label className="min-w-0 space-y-0.5">
          <span className="block text-[10px] text-[var(--text-secondary)]">リリース (ms)</span>
          <input
            type="number"
            aria-label="音声リリースms"
            data-testid="expr-audio-release-input"
            min={0}
            max={MAX_PULSE_MS}
            step={10}
            disabled={disabled}
            value={rule.releaseMs}
            onChange={(e) => {
              const num = Number.parseFloat(e.target.value);
              if (!Number.isFinite(num)) return;
              onChange({ ...rule, releaseMs: num });
            }}
            className={INPUT_CLASS}
          />
        </label>
      </div>

      <label className="block space-y-0.5">
        <span className="block text-[10px] text-[var(--text-secondary)]">
          音量エンベロープ（0〜1 の JSON 配列 / CSV）
        </span>
        <textarea
          aria-label="音声エンベロープ数値列"
          aria-invalid={envelopeInvalid}
          data-testid="expr-audio-envelope-textarea"
          rows={2}
          disabled={disabled}
          value={envelopeText}
          onChange={(e) => onEnvelopeTextChange(e.target.value)}
          placeholder="0.1, 0.9, 0.4, 0.05..."
          className={`w-full rounded-[2px] border p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ${
            envelopeInvalid
              ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] focus:border-[var(--accent-focus)]"
          }`}
        />
      </label>
      <div className="grid grid-cols-3 gap-1">
        <button
          type="button"
          data-testid="expr-audio-parse-btn"
          disabled={disabled}
          onClick={onApplyEnvelopeText}
          className={ACCENT_BTN_CLASS}
        >
          波形読込
        </button>
        <button
          type="button"
          data-testid="expr-audio-demo-btn"
          disabled={disabled}
          onClick={onLoadDemoEnvelope}
          className={ACTION_BTN_CLASS}
        >
          デモ波形
        </button>
        <button
          type="button"
          data-testid="expr-audio-silence-btn"
          disabled={disabled}
          onClick={onLoadSilence}
          className={ACTION_BTN_CLASS}
        >
          無音設定
        </button>
      </div>
    </div>
  );
}
