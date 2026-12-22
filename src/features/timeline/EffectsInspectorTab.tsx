import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { EFFECT_CATALOG } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import type {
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
}: EffectsInspectorTabProps) {
  const [nextKind, setNextKind] = useState<EffectKindDto>("gaussian_blur");
  const [keyerOpen, setKeyerOpen] = useState(initialKeyerOpen);
  const [motionTrackingOpen, setMotionTrackingOpen] = useState(initialMotionTrackingOpen);
  const [keyerByClip, setKeyerByClip] = useState<Record<string, KeyerConfig>>({});

  const canvasSize = useMemo<ClipCanvasDimensions | undefined>(() => {
    const canvas = studio.project?.canvas;
    if (!canvas) return undefined;
    return { width: canvas.width, height: canvas.height };
  }, [studio.project?.canvas]);

  const motionStoreSnapshot = useClipMotionTrackingStore();
  const activeMotionState = useClipMotionTrackingState(selectedClip, canvasSize);
  const clipKeyerSnapshot = useClipKeyerStore();
  const projectId = studio.project?.id ?? studio.timeline?.projectId ?? null;

  const storedClipKeyer = useMemo<KeyerConfig | null>(() => {
    if (!selectedClip) return null;
    return resolveClipKeyerConfig(clipKeyerSnapshot, projectId, selectedClip.id);
  }, [clipKeyerSnapshot, projectId, selectedClip]);

  const activeKeyerConfig = useMemo<KeyerConfig | null>(() => {
    if (!selectedClip) return null;
    if (controlledKeyerConfig) {
      return normalizeKeyerConfig(controlledKeyerConfig);
    }
    return deriveClipKeyerConfig(selectedClip, keyerByClip[selectedClip.id] ?? storedClipKeyer);
  }, [selectedClip, controlledKeyerConfig, keyerByClip, storedClipKeyer]);

  if (!selectedClip || !activeKeyerConfig || !activeMotionState) {
    return (
      <div className="p-3 text-center text-[11px] text-[var(--text-muted)]">
        エフェクトを追加するクリップをタイムラインから選択してください。
      </div>
    );
  }

  const hasStoredMotionEntry = Object.hasOwn(motionStoreSnapshot.byClipId, selectedClip.id);
  const activeMotionTab: MotionTrackingPanelTab =
    !hasStoredMotionEntry && initialMotionTrackingTab
      ? initialMotionTrackingTab
      : activeMotionState.activeTab;

  const hasMotionActivity =
    activeMotionState.bakedKeyframeCount > 0 || activeMotionState.stabilizationApplied;

  const motionStatusBadge =
    activeMotionState.bakedKeyframeCount > 0 && activeMotionState.stabilizationApplied
      ? "KF+補正"
      : activeMotionState.bakedKeyframeCount > 0
        ? `KF ${activeMotionState.bakedKeyframeCount}`
        : activeMotionState.stabilizationApplied && activeMotionState.stabilization.enabled
          ? `補正 ${(activeMotionState.lastStabilizationResult?.appliedZoom ?? 1).toFixed(2)}x`
          : activeMotionTab === "stabilization"
            ? activeMotionState.stabilization.enabled
              ? "手ブレ補正"
              : "OFF"
            : "追従";

  const handleBakeTrackingKeyframes = async (baked: BakedTrackingKeyframes) => {
    await applyBakedTrackingKeyframesToClip(studio, selectedClip, baked, canvasSize);
    onMotionTrackingBake?.(selectedClip.id, baked);
  };

  const handleApplyStabilization = async (
    config: StabilizationConfig,
    result?: StabilizationResult,
  ) => {
    const applied = await applyClipStabilizationToTimeline(
      studio,
      selectedClip,
      config,
      result,
      canvasSize,
    );
    onMotionTrackingStabilizationApply?.(selectedClip.id, applied.config, applied.result);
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
        [selectedClip.id]: normalized,
      }));
      clipKeyerActions.setClipKeyer(projectId, selectedClip.id, normalized);
    }
    onKeyerChange?.(selectedClip.id, normalized);
  };

  const handleKeyerCommit = (next: KeyerConfig) => {
    const normalized = normalizeKeyerConfig(next);
    if (!controlledKeyerConfig) {
      setKeyerByClip((prev) => ({
        ...prev,
        [selectedClip.id]: normalized,
      }));
      clipKeyerActions.setClipKeyer(projectId, selectedClip.id, normalized);
    }
    onKeyerChange?.(selectedClip.id, normalized);
    if (studio.setClipKeyer) {
      void studio.setClipKeyer(selectedClip.id, normalized);
    } else {
      void studio.addClipEffect(buildClipKeyerEffectSpec(selectedClip, normalized));
    }
  };

  const handleAddEffect = () => {
    const spec = EFFECT_CATALOG.find((item) => item.kind === nextKind) ?? EFFECT_CATALOG[0];
    void studio.addClipEffect({
      id: `eff_${spec.kind}_${Date.now().toString(36).slice(-4)}`,
      kind: spec.kind,
      enabled: true,
      intensity: spec.defaultIntensity,
      colorHex: spec.hasColor ? (spec.defaultColorHex ?? "#ffffff") : null,
      secondary: null,
    });
  };

  return (
    <div className="space-y-2.5 p-2.5">
      {/* Add Effect Bar */}
      <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
          <Sparkles className="h-3 w-3 text-[#ab87e3]" />
          <span>エフェクトスタックを追加</span>
        </div>
        <div className="flex gap-1">
          <select
            aria-label="追加するエフェクト種別"
            value={nextKind}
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
            onClick={handleAddEffect}
            aria-label="エフェクトを追加"
            className="flex h-[26px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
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
            className="shrink-0 font-timecode text-[9px] text-[var(--text-muted)]"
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
              <span className="shrink-0 text-[9px] text-[var(--text-secondary)]">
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
            className="shrink-0 font-timecode text-[9px] text-[var(--text-muted)]"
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
                className="shrink-0 text-[9px] text-[var(--text-secondary)]"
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
              onAttachmentChange={(nextAttachment) =>
                clipMotionTrackingActions.setClipAttachment(
                  selectedClip.id,
                  nextAttachment,
                  canvasSize,
                )
              }
              onTrackingComplete={(result) =>
                clipMotionTrackingActions.recordClipTrackingResult(
                  selectedClip.id,
                  result,
                  canvasSize,
                )
              }
              onBakeKeyframes={(baked) => {
                void handleBakeTrackingKeyframes(baked);
              }}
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
                data-testid="effects-stabilization-apply-button"
                onClick={() => {
                  void handleApplyStabilization(
                    activeMotionState.stabilization,
                    activeMotionState.lastStabilizationResult ?? undefined,
                  );
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 py-1.5 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[rgba(75,141,248,0.24)]"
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
                            [selectedClip.id]: {
                              ...activeKeyerConfig,
                              enabled,
                            },
                          }));
                        }
                        void studio.addClipEffect({
                          ...effect,
                          enabled,
                        });
                      }}
                      className="accent-[var(--accent-focus)]"
                    />
                    <span className="truncate">{spec.label}</span>
                  </label>
                  <button
                    type="button"
                    aria-label={`エフェクト ${effect.id} を削除`}
                    onClick={() => {
                      if (effect.kind === "chroma_key" && !controlledKeyerConfig) {
                        setKeyerByClip((prev) => {
                          const next = { ...prev };
                          delete next[selectedClip.id];
                          return next;
                        });
                      }
                      void studio.removeClipEffect(effect.id);
                    }}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--status-danger)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>

                <PrecisionSlider
                  label={spec.intensityLabel}
                  value={effect.intensity ?? spec.defaultIntensity}
                  min={spec.min}
                  max={spec.max}
                  step={spec.step}
                  defaultValue={spec.defaultIntensity}
                  precision={spec.step >= 1 ? 0 : 2}
                  unit={spec.unit}
                  disabled={!effect.enabled}
                  onChange={(intensity) => {
                    if (effect.kind === "chroma_key" && !controlledKeyerConfig) {
                      setKeyerByClip((prev) => ({
                        ...prev,
                        [selectedClip.id]: normalizeKeyerConfig({
                          ...activeKeyerConfig,
                          ...(activeKeyerConfig.mode === "chroma"
                            ? { similarity: intensity }
                            : { lumaLowThreshold: intensity }),
                        }),
                      }));
                    }
                    void studio.addClipEffect({
                      ...effect,
                      intensity,
                    });
                  }}
                />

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
                            [selectedClip.id]: normalizeKeyerConfig({
                              ...activeKeyerConfig,
                              keyColorHex: normalizeHexColor(
                                colorHex,
                                activeKeyerConfig.keyColorHex,
                              ),
                            }),
                          }));
                        }
                        void studio.addClipEffect({
                          ...effect,
                          colorHex,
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
    </div>
  );
}
