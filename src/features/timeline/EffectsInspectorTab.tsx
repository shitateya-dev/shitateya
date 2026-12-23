import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Diamond,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { EFFECT_CATALOG } from "../../app/studioTypes";
import { formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  EasingKindDto,
  EffectKindDto,
  EffectSpecDto_Deserialize,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";
import { ChromaKeyPanel } from "../keying/ChromaKeyPanel";
import {
  clipKeyerActions,
  resolveClipKeyerConfig,
  useClipKeyerStore,
} from "../keying/clipKeyerStore";
import {
  createDefaultKeyerConfig,
  type KeyerConfig,
  normalizeHexColor,
  normalizeKeyerConfig,
} from "../keying/keyerMath";
import {
  applyBakedTrackingKeyframesToClip,
  applyClipStabilizationToTimeline,
  type ClipCanvasDimensions,
  clipMotionTrackingActions,
  clipMotionTrackingStateToDto,
  useClipMotionTrackingState,
  useClipMotionTrackingStore,
} from "../tracking/clipMotionTrackingStore";
import { MotionTrackingPanel, type MotionTrackingPanelTab } from "../tracking/MotionTrackingPanel";
import type {
  BakedTrackingKeyframes,
  StabilizationConfig,
  StabilizationResult,
} from "../tracking/motionTrackingMath";
import { clipKeyerSpecFromDto } from "./advancedEffectsSync";
import {
  bezierHandlesToEasingKind,
  clampKeyframePropertyValue,
  evaluateClipBlurRadiusAtPlayhead,
  getSplinePresetById,
  isHoldEasing,
  SPLINE_CURVE_PRESETS,
  type SplinePresetId,
} from "./keyframeCurveMath";
import { ShapeRepeaterSection } from "./ShapeRepeaterPanel";

export function deriveClipKeyerConfig(
  clip: TimelineClipDto_Serialize,
  cached?: KeyerConfig | null,
): KeyerConfig {
  if (cached) {
    return normalizeKeyerConfig(cached);
  }
  if (clip.keyer) {
    return clipKeyerSpecFromDto(clip.keyer);
  }
  const existingChroma = clip.effects.find((effect) => effect.kind === "chroma_key");
  if (existingChroma) {
    return normalizeKeyerConfig({
      ...createDefaultKeyerConfig(),
      enabled: existingChroma.enabled,
      mode: "chroma",
      keyColorHex: normalizeHexColor(existingChroma.colorHex ?? "#00b140"),
      similarity: existingChroma.intensity ?? 0.28,
      smoothness: existingChroma.secondary ?? 0.07,
    });
  }
  return createDefaultKeyerConfig();
}

export function buildClipKeyerEffectSpec(
  clip: TimelineClipDto_Serialize,
  config: KeyerConfig,
): EffectSpecDto_Deserialize {
  const existingChroma = clip.effects.find((effect) => effect.kind === "chroma_key");
  const normalized = normalizeKeyerConfig(config);
  return {
    id: existingChroma?.id ?? `eff_chroma_key_${clip.id}`,
    kind: "chroma_key",
    enabled: normalized.enabled,
    intensity: normalized.mode === "chroma" ? normalized.similarity : normalized.lumaLowThreshold,
    colorHex:
      normalized.mode === "chroma"
        ? normalized.keyColorHex
        : normalized.lumaMode === "white"
          ? "#ffffff"
          : "#000000",
    secondary: normalized.mode === "chroma" ? normalized.smoothness : normalized.lumaSoftness,
  };
}

export interface EffectsInspectorTabProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
  initialKeyerOpen?: boolean;
  keyerConfig?: KeyerConfig;
  onKeyerChange?: (clipId: string, next: KeyerConfig) => void;
  initialMotionTrackingOpen?: boolean;
  initialMotionTrackingTab?: MotionTrackingPanelTab;
  onMotionTrackingBake?: (clipId: string, baked: BakedTrackingKeyframes) => void;
  onMotionTrackingStabilizationApply?: (
    clipId: string,
    config: StabilizationConfig,
    result: StabilizationResult,
  ) => void;
  onOpenBlurKeyframeGraph?: () => void;
  initialShapeRepeaterOpen?: boolean;
}

export function EffectsInspectorTab({
  studio,
  selectedClip,
  initialKeyerOpen = true,
  keyerConfig: controlledKeyerConfig,
  onKeyerChange,
  initialMotionTrackingOpen = true,
  initialMotionTrackingTab,
  onMotionTrackingBake,
  onMotionTrackingStabilizationApply,
  onOpenBlurKeyframeGraph,
  initialShapeRepeaterOpen = false,
}: EffectsInspectorTabProps) {
  const [nextKind, setNextKind] = useState<EffectKindDto>("gaussian_blur");
  const [blurKeyframePresetId, setBlurKeyframePresetId] = useState<SplinePresetId>("smooth_s");
  const [keyerOpen, setKeyerOpen] = useState(initialKeyerOpen);
  const [motionTrackingOpen, setMotionTrackingOpen] = useState(initialMotionTrackingOpen);
  const [analyzingMotion, setAnalyzingMotion] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [shapeRepeaterError, setShapeRepeaterError] = useState<string | null>(null);
  const activeError = localError ?? shapeRepeaterError;
  const [keyerByClip, setKeyerByClip] = useState<Record<string, KeyerConfig>>({});
  const mountedRef = useRef(true);
  const analyzingRef = useRef(false);
  const actionBusyRef = useRef(false);
  const analysisReqGenRef = useRef(0);
  const projectId = studio.project?.id ?? studio.timeline?.projectId ?? null;
  const activeClipKey = selectedClip ? `${projectId ?? "default"}::${selectedClip.id}` : null;
  const activeClipKeyRef = useRef<string | null>(activeClipKey);
  activeClipKeyRef.current = activeClipKey;
  const prevProjectIdRef = useRef<string | null>(projectId);
  const prevClipKeyRef = useRef<string | null>(activeClipKey);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      analysisReqGenRef.current += 1;
      analyzingRef.current = false;
      setAnalyzingMotion(false);
      setKeyerByClip({});
      setLocalError(null);
    }
  }, [projectId]);

  useEffect(() => {
    if (prevClipKeyRef.current !== activeClipKey) {
      prevClipKeyRef.current = activeClipKey;
      analysisReqGenRef.current += 1;
      analyzingRef.current = false;
      setAnalyzingMotion(false);
      setLocalError(null);
    }
  }, [activeClipKey]);

  const canvasSize = useMemo<ClipCanvasDimensions | undefined>(() => {
    const canvas = studio.project?.canvas;
    if (!canvas) return undefined;
    return { width: canvas.width, height: canvas.height };
  }, [studio.project?.canvas]);

  const availableTargetClips = useMemo(() => {
    if (!studio.timeline || !selectedClip) return [];
    const items: { id: string; name: string; trackId: string }[] = [];
    for (const track of studio.timeline.tracks) {
      if (track.kind !== "video") continue;
      for (const clip of track.clips) {
        if (clip.id !== selectedClip.id) {
          items.push({ id: clip.id, name: clip.name, trackId: track.id });
        }
      }
    }
    return items;
  }, [studio.timeline, selectedClip]);

  const motionStoreSnapshot = useClipMotionTrackingStore();
  const activeMotionState = useClipMotionTrackingState(selectedClip, canvasSize);
  const clipKeyerSnapshot = useClipKeyerStore();

  const storedClipKeyer = useMemo<KeyerConfig | null>(() => {
    if (!selectedClip) return null;
    return resolveClipKeyerConfig(clipKeyerSnapshot, projectId, selectedClip.id);
  }, [clipKeyerSnapshot, projectId, selectedClip]);

  const activeKeyerConfig = useMemo<KeyerConfig | null>(() => {
    if (!selectedClip || !activeClipKey) return null;
    if (controlledKeyerConfig) {
      return normalizeKeyerConfig(controlledKeyerConfig);
    }
    return deriveClipKeyerConfig(selectedClip, keyerByClip[activeClipKey] ?? storedClipKeyer);
  }, [selectedClip, activeClipKey, controlledKeyerConfig, keyerByClip, storedClipKeyer]);

  if (!selectedClip || !activeClipKey || !activeKeyerConfig || !activeMotionState) {
    return (
      <div className="space-y-2.5 p-2.5">
        {activeError && (
          <div
            role="alert"
            data-testid="effects-inspector-error"
            className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
          >
            {activeError}
          </div>
        )}
        <div className="p-3 text-center text-[11px] text-[var(--text-muted)]">
          エフェクトを追加するクリップをタイムラインから選択してください。
        </div>
        <ShapeRepeaterSection
          projectId={projectId}
          initialOpen={initialShapeRepeaterOpen}
          onError={setShapeRepeaterError}
        />
      </div>
    );
  }

  const hasStoredMotionEntry = Object.hasOwn(motionStoreSnapshot.byClipId, selectedClip.id);
  const activeMotionTab: MotionTrackingPanelTab =
    !hasStoredMotionEntry && initialMotionTrackingTab
      ? initialMotionTrackingTab
      : activeMotionState.activeTab;

  const activeOverrideCount = activeMotionState.manualOverrides.filter((ov) => ov.enabled).length;

  const hasMotionActivity =
    activeMotionState.bakedKeyframeCount > 0 ||
    activeMotionState.stabilizationApplied ||
    activeOverrideCount > 0;

  const motionStatusBadge =
    activeMotionState.bakedKeyframeCount > 0 && activeMotionState.stabilizationApplied
      ? "KF+補正"
      : activeMotionState.bakedKeyframeCount > 0
        ? `KF ${activeMotionState.bakedKeyframeCount}`
        : activeOverrideCount > 0 && activeMotionTab === "tracking"
          ? `手動補正 ${activeOverrideCount}区間`
          : activeMotionState.stabilizationApplied && activeMotionState.stabilization.enabled
            ? `補正 ${(activeMotionState.lastStabilizationResult?.appliedZoom ?? 1).toFixed(2)}x`
            : activeMotionTab === "stabilization"
              ? activeMotionState.stabilization.enabled
                ? "手ブレ補正"
                : "OFF"
              : "追従";

  const persistClipMotionTracking = async (
    nextState: ReturnType<typeof clipMotionTrackingActions.getClipState>,
  ) => {
    if (!studio.setClipMotionTracking) return;
    const dto = clipMotionTrackingStateToDto(nextState, canvasSize);
    await studio.setClipMotionTracking(selectedClip.id, dto);
    const targetClipId =
      nextState.attachment.targetKind !== "mosaic_blur"
        ? (nextState.attachment.targetClipId ?? null)
        : null;
    if (targetClipId && targetClipId !== selectedClip.id) {
      const targetState = clipMotionTrackingActions.getClipState(targetClipId, canvasSize);
      const targetDto = clipMotionTrackingStateToDto(
        {
          ...targetState,
          pin: {
            sourceClipId: selectedClip.id,
            offsetX: nextState.attachment.offsetX,
            offsetY: nextState.attachment.offsetY,
            lockX: nextState.attachment.lockX,
            lockY: nextState.attachment.lockY,
          },
        },
        canvasSize,
      );
      await studio.setClipMotionTracking(targetClipId, targetDto);
    }
  };

  const runSafeAction = async (label: string, fn: () => Promise<unknown>) => {
    if (actionBusyRef.current) return;
    const originClipKey = activeClipKey;
    actionBusyRef.current = true;
    setActionBusy(true);
    setLocalError(null);
    try {
      await fn();
    } catch (err) {
      if (mountedRef.current && activeClipKeyRef.current === originClipKey) {
        setLocalError(err instanceof Error ? err.message : `${label}に失敗しました。`);
      }
    } finally {
      actionBusyRef.current = false;
      if (mountedRef.current) {
        setActionBusy(false);
      }
    }
  };

  const handleBakeTrackingKeyframes = async (baked: BakedTrackingKeyframes) => {
    await runSafeAction("追跡キーフレームの反映", async () => {
      await applyBakedTrackingKeyframesToClip(studio, selectedClip, baked, canvasSize);
      const updatedState = clipMotionTrackingActions.getClipState(selectedClip.id, canvasSize);
      await persistClipMotionTracking(updatedState);
      onMotionTrackingBake?.(selectedClip.id, baked);
    });
  };

  const handleApplyStabilization = async (
    config: StabilizationConfig,
    result?: StabilizationResult,
  ) => {
    await runSafeAction("手ブレ補正の適用", async () => {
      const applied = await applyClipStabilizationToTimeline(
        studio,
        selectedClip,
        config,
        result,
        canvasSize,
      );
      const updatedState = clipMotionTrackingActions.getClipState(selectedClip.id, canvasSize);
      await persistClipMotionTracking(updatedState);
      onMotionTrackingStabilizationApply?.(selectedClip.id, applied.config, applied.result);
    });
  };

  const handleAnalyzeRealStabilization = async (config: StabilizationConfig) => {
    if (!studio.analyzeClipStabilization) {
      await handleApplyStabilization(config);
      return;
    }
    if (analyzingRef.current) return;
    const originClipKey = activeClipKey;
    const myGen = analysisReqGenRef.current + 1;
    analysisReqGenRef.current = myGen;
    analyzingRef.current = true;
    setAnalyzingMotion(true);
    setLocalError(null);
    try {
      await studio.analyzeClipStabilization(selectedClip.id, {
        mode: config.mode,
        smoothingKernel: config.smoothingKernel,
        strength: config.strength,
        cameraLock: config.cameraLock,
        autoCrop: config.autoCrop,
        maxZoom: config.maxZoom,
      });
    } catch (err) {
      if (
        mountedRef.current &&
        analysisReqGenRef.current === myGen &&
        activeClipKeyRef.current === originClipKey
      ) {
        setLocalError(err instanceof Error ? err.message : "手ブレ補正の解析に失敗しました。");
      }
    } finally {
      if (analysisReqGenRef.current === myGen) {
        analyzingRef.current = false;
        if (mountedRef.current) {
          setAnalyzingMotion(false);
        }
      }
    }
  };

  const handleAnalyzeRealMotionTrack = async (opts: {
    readonly region: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };
    readonly searchRadius: number;
    readonly attachment: {
      readonly targetKind: "caption" | "mosaic_blur" | "sticker_image";
      readonly targetClipId?: string | null;
      readonly offsetX: number;
      readonly offsetY: number;
      readonly scaleMultiplier: number;
      readonly blurRadiusPx: number;
      readonly mosaicBlockPx: number;
      readonly lockX: boolean;
      readonly lockY: boolean;
    };
  }) => {
    if (!studio.analyzeClipMotionTrack || analyzingRef.current) return;
    const originClipKey = activeClipKey;
    const originClipId = selectedClip.id;
    const myGen = analysisReqGenRef.current + 1;
    analysisReqGenRef.current = myGen;
    analyzingRef.current = true;
    setAnalyzingMotion(true);
    setLocalError(null);
    try {
      const refW = canvasSize?.width ?? studio.timeline?.width ?? 1920;
      const refH = canvasSize?.height ?? studio.timeline?.height ?? 1080;
      await studio.analyzeClipMotionTrack(originClipId, {
        region: opts.region,
        refWidth: refW,
        refHeight: refH,
        searchRadius: opts.searchRadius,
        attachment: {
          targetKind: opts.attachment.targetKind,
          targetClipId: opts.attachment.targetClipId ?? null,
          offsetX: opts.attachment.offsetX,
          offsetY: opts.attachment.offsetY,
          scaleMultiplier: opts.attachment.scaleMultiplier,
          blurRadiusPx: opts.attachment.blurRadiusPx,
          mosaicBlockPx: opts.attachment.mosaicBlockPx,
          lockX: opts.attachment.lockX,
          lockY: opts.attachment.lockY,
        },
      });
      if (
        !mountedRef.current ||
        analysisReqGenRef.current !== myGen ||
        activeClipKeyRef.current !== originClipKey
      ) {
        return;
      }
      if (
        opts.attachment.targetKind !== "mosaic_blur" &&
        opts.attachment.targetClipId &&
        studio.setClipMotionTracking
      ) {
        await studio.setClipMotionTracking(opts.attachment.targetClipId, {
          stabilization: null,
          motionTrack: null,
          pin: {
            sourceClipId: originClipId,
            offsetX: opts.attachment.offsetX,
            offsetY: opts.attachment.offsetY,
            lockX: opts.attachment.lockX,
            lockY: opts.attachment.lockY,
          },
        });
      }
    } catch (err) {
      if (
        mountedRef.current &&
        analysisReqGenRef.current === myGen &&
        activeClipKeyRef.current === originClipKey
      ) {
        setLocalError(
          err instanceof Error ? err.message : "モーショントラッキングの解析に失敗しました。",
        );
      }
    } finally {
      if (analysisReqGenRef.current === myGen) {
        analyzingRef.current = false;
        if (mountedRef.current) {
          setAnalyzingMotion(false);
        }
      }
    }
  };

  const hasAppliedChromaEffect =
    Boolean(selectedClip.keyer?.enabled && !selectedClip.keyer.bypassed) ||
    Boolean(storedClipKeyer?.enabled) ||
    selectedClip.effects.some((effect) => effect.kind === "chroma_key" && effect.enabled);

  const handleKeyerChange = (next: KeyerConfig) => {
    const normalized = normalizeKeyerConfig(next);
    if (!controlledKeyerConfig) {
      setKeyerByClip((prev) => ({
        ...prev,
        [activeClipKey]: normalized,
      }));
      clipKeyerActions.setClipKeyer(projectId, selectedClip.id, normalized);
    }
    onKeyerChange?.(selectedClip.id, normalized);
  };

  const handleKeyerCommit = (next: KeyerConfig) => {
    const normalized = normalizeKeyerConfig(next);
    const originClipKey = activeClipKey;
    if (!controlledKeyerConfig) {
      setKeyerByClip((prev) => ({
        ...prev,
        [activeClipKey]: normalized,
      }));
      clipKeyerActions.setClipKeyer(projectId, selectedClip.id, normalized);
    }
    onKeyerChange?.(selectedClip.id, normalized);
    const task = studio.setClipKeyer
      ? studio.setClipKeyer(selectedClip.id, normalized)
      : studio.addClipEffect(buildClipKeyerEffectSpec(selectedClip, normalized));
    void Promise.resolve(task).catch((err) => {
      if (mountedRef.current && activeClipKeyRef.current === originClipKey) {
        setLocalError(err instanceof Error ? err.message : "クロマキー設定の保存に失敗しました。");
      }
    });
  };

  const safePlayheadMs =
    typeof studio.playheadMs === "number" && Number.isFinite(studio.playheadMs)
      ? studio.playheadMs
      : selectedClip.startMs;
  const clipLocalMs = Math.max(
    0,
    Math.min(selectedClip.durationMs, Math.round(safePlayheadMs - selectedClip.startMs)),
  );
  const blurKeyframes = selectedClip.keyframes
    .filter((kf) => kf.property === "blur_radius")
    .slice()
    .sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));
  const evaluatedBlurRadius = evaluateClipBlurRadiusAtPlayhead(selectedClip, studio.playheadMs);

  const upsertBlurKeyframeAtPlayhead = (value: number, chosenPresetId?: SplinePresetId) => {
    const preset = getSplinePresetById(chosenPresetId ?? blurKeyframePresetId);
    const nextEasing: EasingKindDto = isHoldEasing(preset.easing)
      ? "hold"
      : bezierHandlesToEasingKind(preset.handles);
    const clampedValue = clampKeyframePropertyValue("blur_radius", value);
    const existingAtPlayhead = blurKeyframes.find((kf) => Math.abs(kf.timeMs - clipLocalMs) <= 2);
    void runSafeAction("ぼかしキーフレームの保存", async () => {
      if (existingAtPlayhead) {
        if (studio.updateClipKeyframe && studio.selectedTrackId) {
          await studio.updateClipKeyframe(
            studio.selectedTrackId,
            selectedClip.id,
            existingAtPlayhead.id,
            {
              timeMs: clipLocalMs,
              value: clampedValue,
              easing: nextEasing,
            },
          );
          return;
        }
        await studio.upsertClipKeyframe({
          ...existingAtPlayhead,
          timeMs: clipLocalMs,
          value: clampedValue,
          easing: nextEasing,
        });
        return;
      }
      await studio.upsertClipKeyframe({
        id: `kf_blur_radius_${clipLocalMs}_${Date.now().toString(36).slice(-3)}`,
        property: "blur_radius",
        timeMs: clipLocalMs,
        value: clampedValue,
        easing: nextEasing,
      });
    });
  };

  const handleAddEffect = () => {
    const spec = EFFECT_CATALOG.find((item) => item.kind === nextKind) ?? EFFECT_CATALOG[0];
    void runSafeAction("エフェクトの追加", async () => {
      await studio.addClipEffect({
        id: `eff_${spec.kind}_${Date.now().toString(36).slice(-4)}`,
        kind: spec.kind,
        enabled: true,
        intensity: spec.defaultIntensity,
        colorHex: spec.hasColor ? (spec.defaultColorHex ?? "#ffffff") : null,
        secondary: null,
      });
    });
  };

  return (
    <div className="space-y-2.5 p-2.5">
      {activeError && (
        <div
          role="alert"
          data-testid="effects-inspector-error"
          className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {activeError}
        </div>
      )}

      {/* Add Effect Bar */}
      <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
          <Sparkles className="h-3 w-3 text-[var(--tone-purple-icon)]" />
          <span>エフェクトスタックを追加</span>
        </div>
        <div className="flex gap-1">
          <select
            aria-label="追加するエフェクト種別"
            value={nextKind}
            disabled={actionBusy}
            onChange={(e) => setNextKind(e.target.value as EffectKindDto)}
            className="h-[26px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
          >
            {EFFECT_CATALOG.map((entry) => (
              <option key={entry.kind} value={entry.kind}>
                {entry.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={actionBusy}
            onClick={handleAddEffect}
            aria-label="エフェクトを追加"
            className="flex h-[26px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>追加</span>
          </button>
        </div>
      </div>

      {/* Collapsible Chroma Key / Luma Key Composite Studio Section */}
      <div
        data-testid="effects-chroma-key-section"
        className="overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]/60"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2">
          <button
            type="button"
            data-testid="effects-keyer-toggle"
            aria-expanded={keyerOpen}
            onClick={() => setKeyerOpen((o) => !o)}
            className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {keyerOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">クロマキー / ルマキー透過合成</span>
            {(hasAppliedChromaEffect || activeKeyerConfig.enabled) && (
              <span
                aria-hidden="true"
                data-testid="effects-keyer-active-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-ok)]"
              />
            )}
          </button>
          <span
            data-testid="effects-keyer-mode-badge"
            className="shrink-0 font-timecode text-[10px] text-[var(--text-muted)]"
          >
            {!activeKeyerConfig.enabled
              ? "OFF"
              : activeKeyerConfig.mode === "chroma"
                ? "Chroma"
                : "Luma"}
          </span>
        </div>

        {keyerOpen && (
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
            <div className="flex items-center justify-between gap-2 px-0.5 text-[10px] text-[var(--text-muted)]">
              <span className="truncate">対象クリップ: {selectedClip.name}</span>
              <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">
                {hasAppliedChromaEffect ? "クリップ適用中" : "調整で自動反映"}
              </span>
            </div>
            <ChromaKeyPanel
              value={activeKeyerConfig}
              onChange={handleKeyerChange}
              onCommit={handleKeyerCommit}
              className="border-0 p-1.5"
            />
          </div>
        )}
      </div>

      {/* Collapsible Motion Tracking & Video Stabilization Studio Section */}
      <div
        data-testid="effects-motion-tracking-section"
        className="overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]/60"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2">
          <button
            type="button"
            data-testid="effects-motion-tracking-toggle"
            aria-expanded={motionTrackingOpen}
            onClick={() => setMotionTrackingOpen((o) => !o)}
            className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {motionTrackingOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <Crosshair className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate">モーショントラッキング / 手ブレ補正</span>
            {hasMotionActivity && (
              <span
                aria-hidden="true"
                data-testid="effects-motion-tracking-active-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-ok)]"
              />
            )}
          </button>
          <span
            data-testid="effects-motion-tracking-status-badge"
            className="shrink-0 font-timecode text-[10px] text-[var(--text-muted)]"
          >
            {motionStatusBadge}
          </span>
        </div>

        {motionTrackingOpen && (
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
            <div className="flex items-center justify-between gap-2 px-0.5 text-[10px] text-[var(--text-muted)]">
              <span className="truncate">対象クリップ: {selectedClip.name}</span>
              <span
                data-testid="effects-motion-tracking-clip-status"
                className="shrink-0 text-[10px] text-[var(--text-secondary)]"
              >
                {activeMotionState.bakedKeyframeCount > 0
                  ? `追跡KF ${activeMotionState.bakedKeyframeCount}点適用済`
                  : activeMotionState.stabilizationApplied
                    ? "手ブレ補正適用済"
                    : "クリップ個別保存"}
              </span>
            </div>

            <MotionTrackingPanel
              key={selectedClip.id}
              tab={activeMotionTab}
              onTabChange={(nextTab) =>
                clipMotionTrackingActions.setClipTab(selectedClip.id, nextTab, canvasSize)
              }
              region={activeMotionState.region}
              onRegionChange={(nextRegion) =>
                clipMotionTrackingActions.setClipRegion(selectedClip.id, nextRegion, canvasSize)
              }
              attachment={activeMotionState.attachment}
              onAttachmentChange={(nextAttachment) => {
                const updated = clipMotionTrackingActions.setClipAttachment(
                  selectedClip.id,
                  nextAttachment,
                  canvasSize,
                );
                if (updated.lastTrackResult && updated.lastTrackResult.points.length > 0) {
                  void persistClipMotionTracking(updated);
                }
              }}
              manualOverrides={activeMotionState.manualOverrides}
              clipDurationMs={selectedClip.durationMs}
              currentLocalTimeMs={clipLocalMs}
              onManualOverridesChange={(nextOverrides) => {
                const updated = clipMotionTrackingActions.setClipManualOverrides(
                  selectedClip.id,
                  nextOverrides,
                  canvasSize,
                );
                if (updated.lastTrackResult && updated.lastTrackResult.points.length > 0) {
                  void persistClipMotionTracking(updated);
                }
              }}
              onTrackingComplete={(result) => {
                const updated = clipMotionTrackingActions.recordClipTrackingResult(
                  selectedClip.id,
                  result,
                  canvasSize,
                );
                void persistClipMotionTracking(updated);
              }}
              onBakeKeyframes={(baked) => {
                void handleBakeTrackingKeyframes(baked);
              }}
              cameraSamples={
                activeMotionState.cameraSamples.length > 0
                  ? activeMotionState.cameraSamples
                  : undefined
              }
              externalTrackResult={activeMotionState.lastTrackResult}
              externalStabilizationResult={activeMotionState.lastStabilizationResult}
              availableTargetClips={availableTargetClips}
              onAnalyzeRealMotionTrack={
                studio.analyzeClipMotionTrack ? handleAnalyzeRealMotionTrack : undefined
              }
              onAnalyzeRealStabilization={
                studio.analyzeClipStabilization ? handleAnalyzeRealStabilization : undefined
              }
              analyzing={analyzingMotion}
              stabilization={activeMotionState.stabilization}
              onStabilizationChange={(config, result) =>
                clipMotionTrackingActions.setClipStabilization(
                  selectedClip.id,
                  config,
                  result,
                  activeMotionState.stabilizationApplied,
                  canvasSize,
                )
              }
              onStabilizationCommit={(config, result) => {
                void handleApplyStabilization(config, result);
              }}
              className="border-0 p-1.5"
            />

            {activeMotionTab === "stabilization" && (
              <button
                type="button"
                disabled={actionBusy || analyzingMotion}
                data-testid="effects-stabilization-apply-button"
                onClick={() => {
                  void handleApplyStabilization(
                    activeMotionState.stabilization,
                    activeMotionState.lastStabilizationResult ?? undefined,
                  );
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 py-1.5 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <CheckCircle2 className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>手ブレ補正をクリップへ適用</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Applied Effects List */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span>適用中エフェクト</span>
          <span className="tabular-nums">{selectedClip.effects.length} 件</span>
        </div>

        {selectedClip.effects.length === 0 ? (
          <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2.5 text-center text-[10px] text-[var(--text-muted)]">
            エフェクトはまだありません。ぼかし・光漏れ・影・枠線・ビネット・スピード・クロマキーを追加できます。
          </p>
        ) : (
          selectedClip.effects.map((effect) => {
            const spec =
              EFFECT_CATALOG.find((item) => item.kind === effect.kind) ?? EFFECT_CATALOG[0];
            return (
              <div
                key={effect.id}
                className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <label className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      checked={effect.enabled}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        if (effect.kind === "chroma_key" && !controlledKeyerConfig) {
                          setKeyerByClip((prev) => ({
                            ...prev,
                            [activeClipKey]: {
                              ...activeKeyerConfig,
                              enabled,
                            },
                          }));
                        }
                        const originClipKey = activeClipKey;
                        void Promise.resolve(
                          studio.addClipEffect({
                            ...effect,
                            enabled,
                          }),
                        ).catch((err) => {
                          if (mountedRef.current && activeClipKeyRef.current === originClipKey) {
                            setLocalError(
                              err instanceof Error
                                ? err.message
                                : "エフェクト設定の更新に失敗しました。",
                            );
                          }
                        });
                      }}
                      className="accent-[var(--accent-focus)]"
                    />
                    <span className="truncate">{spec.label}</span>
                  </label>
                  <button
                    type="button"
                    disabled={actionBusy}
                    aria-label={`エフェクト ${effect.id} を削除`}
                    onClick={() => {
                      void runSafeAction("エフェクトの削除", async () => {
                        await studio.removeClipEffect(effect.id);
                        if (effect.kind === "chroma_key" && !controlledKeyerConfig) {
                          setKeyerByClip((prev) => {
                            const next = { ...prev };
                            delete next[activeClipKey];
                            return next;
                          });
                        }
                      });
                    }}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>

                <PrecisionSlider
                  label={spec.intensityLabel}
                  value={
                    effect.kind === "gaussian_blur" && blurKeyframes.length > 0
                      ? evaluatedBlurRadius
                      : (effect.intensity ?? spec.defaultIntensity)
                  }
                  min={spec.min}
                  max={spec.max}
                  step={spec.step}
                  defaultValue={spec.defaultIntensity}
                  precision={spec.step >= 1 ? 0 : 2}
                  unit={spec.unit}
                  disabled={!effect.enabled}
                  onChange={(intensity) => {
                    if (effect.kind === "gaussian_blur" && blurKeyframes.length > 0) {
                      upsertBlurKeyframeAtPlayhead(intensity);
                      return;
                    }
                    if (effect.kind === "chroma_key" && !controlledKeyerConfig) {
                      setKeyerByClip((prev) => ({
                        ...prev,
                        [activeClipKey]: normalizeKeyerConfig({
                          ...activeKeyerConfig,
                          ...(activeKeyerConfig.mode === "chroma"
                            ? { similarity: intensity }
                            : { lumaLowThreshold: intensity }),
                        }),
                      }));
                    }
                    const originClipKey = activeClipKey;
                    void Promise.resolve(
                      studio.addClipEffect({
                        ...effect,
                        intensity,
                      }),
                    ).catch((err) => {
                      if (mountedRef.current && activeClipKeyRef.current === originClipKey) {
                        setLocalError(
                          err instanceof Error
                            ? err.message
                            : "エフェクト強度の更新に失敗しました。",
                        );
                      }
                    });
                  }}
                />

                {effect.kind === "gaussian_blur" && (
                  <div
                    data-testid="effects-blur-keyframes-section"
                    className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1.5"
                  >
                    <div className="flex items-center justify-between gap-1 text-[10px]">
                      <span className="flex items-center gap-1 font-medium text-[var(--text-secondary)]">
                        <Diamond className="h-2.5 w-2.5 text-[var(--tone-cyan-fg)]" />
                        <span>ぼかし強度の時間変化</span>
                      </span>
                      <span
                        data-testid="effects-blur-keyframes-badge"
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] tabular-nums text-[var(--text-primary)]"
                      >
                        {blurKeyframes.length > 0
                          ? `KF ${blurKeyframes.length}点 · ${evaluatedBlurRadius.toFixed(1)}px`
                          : "一定強度"}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      <select
                        aria-label="ぼかしキーフレームの緩急"
                        value={blurKeyframePresetId}
                        disabled={!effect.enabled || actionBusy}
                        onChange={(e) => setBlurKeyframePresetId(e.target.value as SplinePresetId)}
                        className="h-[22px] min-w-[96px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        {SPLINE_CURVE_PRESETS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        data-testid="effects-blur-add-keyframe"
                        disabled={!effect.enabled || actionBusy}
                        onClick={() =>
                          upsertBlurKeyframeAtPlayhead(
                            blurKeyframes.length > 0
                              ? evaluatedBlurRadius
                              : (effect.intensity ?? spec.defaultIntensity),
                          )
                        }
                        className="flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Diamond className="h-2.5 w-2.5 text-current" />
                        <span>打つ</span>
                      </button>
                      {onOpenBlurKeyframeGraph && (
                        <button
                          type="button"
                          data-testid="effects-blur-open-graph"
                          onClick={onOpenBlurKeyframeGraph}
                          className="flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          <Activity className="h-2.5 w-2.5 text-[var(--tone-cyan-fg)]" />
                          <span>グラフ</span>
                        </button>
                      )}
                    </div>

                    {blurKeyframes.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {blurKeyframes.map((kf) => (
                          <div
                            key={kf.id}
                            data-blur-keyframe-chip={kf.id}
                            className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
                          >
                            <button
                              type="button"
                              onClick={() => studio.setPlayheadMs(selectedClip.startMs + kf.timeMs)}
                              className="flex items-center gap-1 hover:text-[var(--text-primary)]"
                            >
                              <span>+{formatRulerLabel(kf.timeMs)}</span>
                              <span className="font-semibold text-[var(--tone-cyan-fg)]">
                                {(kf.value ?? 0).toFixed(1)}px
                              </span>
                              {isHoldEasing(kf.easing) && (
                                <span className="rounded-[2px] bg-[var(--accent-tint)] px-0.5 text-[10px] text-[var(--text-primary)]">
                                  停止
                                </span>
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={actionBusy}
                              aria-label={`ぼかしキーフレーム ${kf.id} を削除`}
                              onClick={() =>
                                void runSafeAction("ぼかしキーフレームの削除", () =>
                                  Promise.resolve(studio.removeClipKeyframe(kf.id)),
                                )
                              }
                              className="text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
                            >
                              <Trash2 className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {spec.hasColor && (
                  <label className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                    <span>カラー</span>
                    <input
                      type="color"
                      disabled={!effect.enabled}
                      value={effect.colorHex || spec.defaultColorHex || "#ffffff"}
                      onChange={(e) => {
                        const colorHex = e.target.value;
                        if (effect.kind === "chroma_key" && !controlledKeyerConfig) {
                          setKeyerByClip((prev) => ({
                            ...prev,
                            [activeClipKey]: normalizeKeyerConfig({
                              ...activeKeyerConfig,
                              keyColorHex: normalizeHexColor(
                                colorHex,
                                activeKeyerConfig.keyColorHex,
                              ),
                            }),
                          }));
                        }
                        const originClipKey = activeClipKey;
                        void Promise.resolve(
                          studio.addClipEffect({
                            ...effect,
                            colorHex,
                          }),
                        ).catch((err) => {
                          if (mountedRef.current && activeClipKeyRef.current === originClipKey) {
                            setLocalError(
                              err instanceof Error
                                ? err.message
                                : "エフェクトカラーの更新に失敗しました。",
                            );
                          }
                        });
                      }}
                      className="h-5 w-14 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
                    />
                  </label>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Collapsible Shape Repeater & Array Cloner Studio Section */}
      <ShapeRepeaterSection
        projectId={projectId}
        initialOpen={initialShapeRepeaterOpen}
        onError={setShapeRepeaterError}
      />
    </div>
  );
}
