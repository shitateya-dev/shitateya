import {
  Activity,
  Bookmark,
  ChevronDown,
  ChevronRight,
  Gauge,
  Layers,
  Link2,
  Link2Off,
  Plus,
  RotateCcw,
  Shuffle,
  Trash2,
} from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { isTextEntryFocusTarget } from "../../app/modalFocusGuards";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { formatTrackDisplayName } from "../../app/studioTypes";
import { formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import { AutoCutScenePanel } from "./AutoCutScenePanel";
import { DepthCameraPanel } from "./DepthCameraPanel";
import { ParticleLayerPanel } from "./ParticleLayerPanel";
import {
  type AdjustmentClipSpec,
  type AdjustmentScopeMode,
  type AudioSplitEditSpec,
  computeSpeedRampSummary,
  findTransitionStyleMeta,
  getVisibleTimelineMarkers,
  mapLegacyKindToTransitionStyle,
  mapTransitionStyleToLegacyKind,
  proEditsStoreActions,
  resolveAdjustmentScopeMode,
  resolveAudioSplitWindow,
  SPEED_RAMP_PRESETS,
  type SpeedRampSpec,
  summarizeAdjustmentEffects,
  TRANSITION_STYLE_CATALOG,
  type TransitionStyleId,
  useProEditsState,
} from "./proEditsStore";
import { TrackMattePanel } from "./TrackMattePanel";
import { TrimPathPanel } from "./TrimPathPanel";
import { clearActiveTimelineDragSession, writePresetDragPayload } from "./timelineDirectDnd";

export interface ProEditsInspectorTabProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
}

function SpeedRampCurveGraph({ ramp }: { ramp: SpeedRampSpec }) {
  const width = 256;
  const height = 66;
  const padX = 8;
  const padY = 8;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const totalSrc = Math.max(
    1,
    ramp.segments.reduce((max, s) => Math.max(max, s.endMs), 0),
  );
  const speedToY = (speed: number) => {
    const clamped = Math.max(0.25, Math.min(4.0, speed));
    const norm = (clamped - 0.25) / (4.0 - 0.25);
    return padY + (1 - norm) * innerH;
  };
  const msToX = (ms: number) => padX + (ms / totalSrc) * innerW;

  const points: string[] = [];
  for (const seg of ramp.segments) {
    const x1 = msToX(seg.startMs).toFixed(1);
    const x2 = msToX(seg.endMs).toFixed(1);
    const y = speedToY(seg.speed).toFixed(1);
    points.push(`${x1},${y}`, `${x2},${y}`);
  }
  const oneXY = speedToY(1.0);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="スピードランプ速度カーブ"
      className="h-[66px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
    >
      {/* 1.0x reference line */}
      <line
        x1={padX}
        y1={oneXY}
        x2={width - padX}
        y2={oneXY}
        stroke="var(--border-default)"
        strokeDasharray="3 3"
        strokeWidth="1"
      />
      <text
        x={width - padX - 2}
        y={oneXY - 3}
        textAnchor="end"
        fontSize="10"
        fill="var(--text-secondary)"
      >
        1.0x
      </text>

      {points.length >= 2 && (
        <>
          <polyline
            fill="none"
            stroke="var(--tone-cyan-fg)"
            strokeWidth="1.75"
            strokeLinejoin="miter"
            points={points.join(" ")}
          />
          {ramp.segments.map((seg) => {
            const cx = msToX((seg.startMs + seg.endMs) / 2);
            const cy = speedToY(seg.speed);
            return (
              <g key={seg.id}>
                <circle
                  cx={cx}
                  cy={cy}
                  r="2.5"
                  fill="var(--bg-canvas)"
                  stroke="var(--tone-cyan-fg)"
                  strokeWidth="1.25"
                />
                <text
                  x={cx}
                  y={Math.max(11, cy - 5)}
                  textAnchor="middle"
                  fontSize="10"
                  fill="var(--text-secondary)"
                >
                  {seg.speed.toFixed(1)}x
                </text>
              </g>
            );
          })}
        </>
      )}
    </svg>
  );
}

export function ProEditsInspectorTab({ studio, selectedClip }: ProEditsInspectorTabProps) {
  const proEdits = useProEditsState();
  const [transitionOpen, setTransitionOpen] = useState(true);
  const [adjustmentOpen, setAdjustmentOpen] = useState(true);
  const [jlCutOpen, setJlCutOpen] = useState(true);
  const [speedRampOpen, setSpeedRampOpen] = useState(true);
  const [markersOpen, setMarkersOpen] = useState(true);
  const [draggingTransitionId, setDraggingTransitionId] = useState<TransitionStyleId | null>(null);
  const [detectingBeatsLocal, setDetectingBeatsLocal] = useState(false);
  const [beatNotice, setBeatNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const beatBusyRef = useRef(false);
  const beatReqGenRef = useRef(0);
  const mountedRef = useRef(true);
  const activeProjectId = studio.project?.id ?? null;
  const prevProjectIdRef = useRef<string | null>(activeProjectId);

  useEffect(() => {
    if (prevProjectIdRef.current !== activeProjectId) {
      prevProjectIdRef.current = activeProjectId;
      beatReqGenRef.current += 1;
      beatBusyRef.current = false;
      setDetectingBeatsLocal(false);
      setBeatNotice(null);
    }
  }, [activeProjectId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      beatReqGenRef.current += 1;
      beatBusyRef.current = false;
    };
  }, []);

  const timeline = studio.timeline;

  // Resolve current clip styled transition
  const storedTransition = selectedClip
    ? (proEdits.styledTransitions[selectedClip.id] ?? null)
    : null;
  const activeTransitionStyle: TransitionStyleId | null = storedTransition
    ? storedTransition.style
    : selectedClip?.transitionIn
      ? mapLegacyKindToTransitionStyle(selectedClip.transitionIn.kind)
      : null;
  const activeTransitionDurationMs =
    storedTransition?.durationMs ?? selectedClip?.transitionIn?.durationMs ?? 500;
  const activeTransitionIntensity = storedTransition?.intensity ?? 1.0;
  const activeTransitionMeta = activeTransitionStyle
    ? findTransitionStyleMeta(activeTransitionStyle)
    : null;

  // Resolve selected adjustment clip
  const selectedAdjustment: AdjustmentClipSpec | null =
    proEdits.adjustmentClips.find((c) => c.id === proEdits.selectedAdjustmentClipId) ??
    proEdits.adjustmentClips[0] ??
    null;

  // Resolve J/L cut for selected clip
  const currentSplitEdit: AudioSplitEditSpec | null = selectedClip
    ? (proEdits.audioSplitEdits[selectedClip.id] ?? null)
    : null;
  const effectiveSplitEdit: AudioSplitEditSpec = currentSplitEdit ?? {
    clipId: selectedClip?.id ?? "",
    audioLeadInMs: 0,
    audioTrailOutMs: 0,
    detached: false,
    detachedStartMs: null,
    detachedDurationMs: null,
    audioGainDb: 0,
    muted: false,
  };
  const resolvedAudioWindow = selectedClip
    ? resolveAudioSplitWindow(effectiveSplitEdit, selectedClip)
    : null;

  // Resolve speed ramp for selected clip
  const activeSpeedRamp: SpeedRampSpec | null = selectedClip
    ? (proEdits.speedRamps[selectedClip.id] ?? null)
    : null;
  const speedRampSummary = activeSpeedRamp ? computeSpeedRampSummary(activeSpeedRamp) : null;

  const beatCount = proEdits.markers.filter((m) => m.kind === "beat").length;
  const downbeatCount = proEdits.markers.filter((m) => m.kind === "beat" && m.isDownbeat).length;
  const visibleMarkers = getVisibleTimelineMarkers(
    proEdits.markers,
    proEdits.beatMarkerDisplayMode,
  );

  const handleSelectTransitionStyle = (style: TransitionStyleId | null) => {
    if (!selectedClip) return;
    if (!style) {
      if (!activeTransitionStyle && !storedTransition) return;
      proEditsStoreActions.setStyledTransition(selectedClip.id, null);
      void studio.setSelectedClipTransition(null);
      return;
    }
    if (activeTransitionStyle === style && storedTransition !== null) return;
    const meta = findTransitionStyleMeta(style);
    const nextDuration = storedTransition?.durationMs ?? meta.defaultDurationMs;
    proEditsStoreActions.setStyledTransition(selectedClip.id, {
      clipId: selectedClip.id,
      style,
      durationMs: nextDuration,
      intensity: activeTransitionIntensity,
      colorHex: meta.supportsColor
        ? (storedTransition?.colorHex ?? meta.defaultColorHex ?? "#ffffff")
        : null,
      angleDeg: meta.supportsAngle
        ? (storedTransition?.angleDeg ?? meta.defaultAngleDeg ?? 35)
        : null,
    });
    void studio.setSelectedClipTransition({
      kind: mapTransitionStyleToLegacyKind(style),
      durationMs: nextDuration,
    });
  };

  const handleUpdateTransitionParams = (patch: {
    durationMs?: number;
    intensity?: number;
    colorHex?: string;
    angleDeg?: number;
  }) => {
    if (!selectedClip || !activeTransitionStyle) return;
    const meta = findTransitionStyleMeta(activeTransitionStyle);
    const nextDuration = patch.durationMs ?? activeTransitionDurationMs;
    const nextIntensity = patch.intensity ?? activeTransitionIntensity;
    const nextColorHex = meta.supportsColor
      ? (patch.colorHex ?? storedTransition?.colorHex ?? meta.defaultColorHex ?? "#ffffff")
      : null;
    const nextAngleDeg = meta.supportsAngle
      ? (patch.angleDeg ?? storedTransition?.angleDeg ?? meta.defaultAngleDeg ?? 35)
      : null;
    if (
      storedTransition &&
      storedTransition.durationMs === nextDuration &&
      storedTransition.intensity === nextIntensity &&
      storedTransition.colorHex === nextColorHex &&
      storedTransition.angleDeg === nextAngleDeg
    ) {
      return;
    }
    proEditsStoreActions.setStyledTransition(selectedClip.id, {
      clipId: selectedClip.id,
      style: activeTransitionStyle,
      durationMs: nextDuration,
      intensity: nextIntensity,
      colorHex: nextColorHex,
      angleDeg: nextAngleDeg,
    });
    if (patch.durationMs !== undefined && patch.durationMs !== activeTransitionDurationMs) {
      void studio.setSelectedClipTransition({
        kind: mapTransitionStyleToLegacyKind(activeTransitionStyle),
        durationMs: nextDuration,
      });
    }
  };

  const handleDetectBeats = async () => {
    if (beatBusyRef.current || proEdits.detectingBeats) return;
    const reqGen = beatReqGenRef.current + 1;
    beatReqGenRef.current = reqGen;
    beatBusyRef.current = true;
    setDetectingBeatsLocal(true);
    setBeatNotice(null);
    try {
      const bgmTrack = timeline?.tracks.find((t) => t.kind === "audio_bgm");
      const firstBgmClip = bgmTrack?.clips[0];
      const matchedAsset = firstBgmClip
        ? studio.mediaAssets.find((a) => a.path === firstBgmClip.sourcePath)
        : undefined;
      const durationMs =
        firstBgmClip?.durationMs ?? Math.max(8000, timeline?.totalDurationMs ?? 12000);
      const offsetMs = firstBgmClip?.startMs ?? 0;

      const summary = await proEditsStoreActions.detectBeatsToMarkers({
        projectId: studio.project?.id,
        sourcePath: firstBgmClip?.sourcePath,
        sourceName: firstBgmClip?.name ?? "タイムライン BGM",
        timelineOffsetMs: offsetMs,
        durationMs,
        targetBpm: proEdits.beatTargetBpm,
        sensitivity: proEdits.beatSensitivity,
        waveformPeaks: matchedAsset?.waveformPeaks.filter(
          (v): v is number => typeof v === "number",
        ),
        replaceExistingBeats: true,
      });
      if (mountedRef.current && reqGen === beatReqGenRef.current) {
        setBeatNotice({
          ok: true,
          message: `ビート ${summary.beatCount} 拍を検出しました（${summary.estimatedBpm.toFixed(1)} BPM）`,
        });
      }
    } catch (err) {
      if (mountedRef.current && reqGen === beatReqGenRef.current) {
        setBeatNotice({
          ok: false,
          message:
            err instanceof Error
              ? `ビート検出に失敗しました: ${err.message}`
              : "ビート検出に失敗しました。",
        });
      }
    } finally {
      if (reqGen === beatReqGenRef.current) {
        beatBusyRef.current = false;
        if (mountedRef.current) {
          setDetectingBeatsLocal(false);
        }
      }
    }
  };

  const handleUpdateSplitEdit = (patch: Partial<AudioSplitEditSpec>) => {
    if (!selectedClip) return;
    proEditsStoreActions.setAudioSplitEdit({
      ...effectiveSplitEdit,
      clipId: selectedClip.id,
      ...patch,
    });
  };

  return (
    <div
      data-testid="pro-edits-inspector"
      className="divide-y divide-[var(--border-subtle)] text-[11px]"
    >
      {/* -1. 2.5D Multi-Plane Depth Camera & Rack Focus (Issue #496) */}
      <DepthCameraPanel studio={studio} selectedClip={selectedClip} />

      {/* 0. Trim Paths & Tip-Following Marker (Issue #485) */}
      <TrimPathPanel studio={studio} />

      {/* 0.5. Track Matte & Alpha Invert (Issue #497) */}
      <TrackMattePanel studio={studio} selectedClip={selectedClip} />

      {/* 0b. Deterministic Rain / Confetti Particle Layers (Issue #499) */}
      <ParticleLayerPanel studio={studio} />

      {/* 1. 11-Style Transition Picker & Tuner */}
      <section data-testid="pro-transitions-section">
        <button
          type="button"
          onClick={() => setTransitionOpen((o) => !o)}
          className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-1">
            {transitionOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <Shuffle className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>11 種トランジション</span>
          </span>
          <span className="truncate text-[10px] font-normal text-[var(--text-muted)]">
            {activeTransitionMeta ? activeTransitionMeta.shortLabel : "なし"}
          </span>
        </button>

        {transitionOpen && (
          <div className="space-y-2 px-2.5 py-2">
            <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
              <span className="truncate">
                対象: {selectedClip ? selectedClip.name : "クリップ未選択"}
              </span>
              {activeTransitionStyle && selectedClip && (
                <button
                  type="button"
                  onClick={() => handleSelectTransitionStyle(null)}
                  className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  <span>解除</span>
                </button>
              )}
            </div>

            <fieldset
              aria-label="11 種トランジション選択"
              className="m-0 grid grid-cols-2 gap-1 border-0 p-0"
            >
              {TRANSITION_STYLE_CATALOG.map((item) => {
                const selected = activeTransitionStyle === item.id;
                const isDraggingThis = draggingTransitionId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    draggable={true}
                    aria-pressed={selected}
                    aria-disabled={!selectedClip}
                    data-testid={`transition-style-${item.id}`}
                    data-transition-draggable="true"
                    title={
                      selectedClip
                        ? `${item.label}（クリックで適用／タイムラインのクリップへドラッグ＆ドロップでも適用可能）`
                        : `${item.label}（タイムラインのクリップへドラッグ＆ドロップして直接適用）`
                    }
                    onClick={() => {
                      if (selectedClip) {
                        handleSelectTransitionStyle(item.id);
                      }
                    }}
                    onDragStart={(e: DragEvent<HTMLButtonElement>) => {
                      setDraggingTransitionId(item.id);
                      writePresetDragPayload(e.dataTransfer, {
                        presetId: `transition_style:${item.id}`,
                        category: "transition",
                        name: item.label,
                        transitionStyle: item.id,
                        transitionKind: item.legacyKind,
                        durationMs: item.defaultDurationMs,
                      });
                    }}
                    onDragEnd={() => {
                      setDraggingTransitionId(null);
                      clearActiveTimelineDragSession();
                    }}
                    className={`cursor-grab truncate rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium transition-colors active:cursor-grabbing ${
                      isDraggingThis
                        ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                        : selected
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : selectedClip
                            ? "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--tone-cyan-border)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </fieldset>

            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <PrecisionSlider
                label="トランジション尺"
                value={activeTransitionDurationMs}
                min={100}
                max={3000}
                step={50}
                defaultValue={activeTransitionMeta?.defaultDurationMs ?? 500}
                precision={0}
                unit="ms"
                disabled={!selectedClip || !activeTransitionStyle}
                onChange={(durationMs) => handleUpdateTransitionParams({ durationMs })}
              />
              <PrecisionSlider
                label="演出強度"
                value={Math.round(activeTransitionIntensity * 100)}
                min={0}
                max={100}
                step={1}
                defaultValue={100}
                precision={0}
                unit="%"
                disabled={!selectedClip || !activeTransitionStyle}
                onChange={(pct) => handleUpdateTransitionParams({ intensity: pct / 100 })}
              />
              {activeTransitionMeta?.supportsAngle && (
                <PrecisionSlider
                  label="回転・ワイプ角度"
                  value={storedTransition?.angleDeg ?? activeTransitionMeta.defaultAngleDeg ?? 35}
                  min={-360}
                  max={360}
                  step={5}
                  defaultValue={activeTransitionMeta.defaultAngleDeg ?? 35}
                  bipolar
                  precision={0}
                  unit="°"
                  disabled={!selectedClip}
                  onChange={(angleDeg) => handleUpdateTransitionParams({ angleDeg })}
                />
              )}
              {activeTransitionMeta?.supportsColor && (
                <label className="flex items-center justify-between pt-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>演出カラー</span>
                  <input
                    type="color"
                    aria-label="トランジション演出カラー"
                    disabled={!selectedClip}
                    value={
                      storedTransition?.colorHex ??
                      activeTransitionMeta.defaultColorHex ??
                      "#ffffff"
                    }
                    onChange={(e) => handleUpdateTransitionParams({ colorHex: e.target.value })}
                    className="h-5 w-14 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
                  />
                </label>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 2. Adjustment Clip Settings */}
      <section data-testid="pro-adjustment-clip-section">
        <button
          type="button"
          onClick={() => setAdjustmentOpen((o) => !o)}
          className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-1">
            {adjustmentOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <Layers className="h-3 w-3 text-[var(--tone-purple-icon)]" />
            <span>調整クリップ</span>
          </span>
          <span className="text-[10px] font-normal text-[var(--text-muted)] tabular-nums">
            {proEdits.adjustmentClips.length} 件
          </span>
        </button>

        {adjustmentOpen && (
          <div className="space-y-2 px-2.5 py-2">
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                data-testid="inspector-add-adjustment-btn"
                onClick={() => proEditsStoreActions.addAdjustmentClip(studio.playheadMs, 2000)}
                className="flex h-[24px] min-w-0 flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg-strong)] px-2 text-[10px] font-medium text-[var(--tone-purple-fg)] hover:bg-[var(--tone-purple-bg-hover)]"
              >
                <Plus className="h-3 w-3 text-[var(--tone-purple-icon)]" />
                <span>現在位置に調整クリップを追加</span>
              </button>
            </div>

            {proEdits.adjustmentClips.length === 0 ? (
              <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2 text-center text-[10px] text-[var(--text-muted)]">
                カット境界をまたぐフラッシュ・ブラー・光漏れ・グリッチ・一括色調を適用できます。
              </p>
            ) : (
              <>
                <div className="space-y-1">
                  {proEdits.adjustmentClips.map((adj) => {
                    const active = selectedAdjustment?.id === adj.id;
                    const tags = summarizeAdjustmentEffects(adj, timeline?.tracks);
                    return (
                      <div
                        key={adj.id}
                        className={`flex items-center justify-between gap-1 rounded-[2px] border px-1.5 py-1 ${
                          active
                            ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg-strong)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          aria-label={`${adj.name} を有効化`}
                          checked={adj.enabled}
                          onChange={(e) =>
                            proEditsStoreActions.updateAdjustmentClip(adj.id, {
                              enabled: e.target.checked,
                            })
                          }
                          className="accent-[#a882ff]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            proEditsStoreActions.selectAdjustmentClip(adj.id);
                            studio.setPlayheadMs(adj.startMs);
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                            {adj.name}
                          </div>
                          <div className="truncate text-[10px] text-[var(--text-secondary)] tabular-nums">
                            {formatRulerLabel(adj.startMs)} –{" "}
                            {formatRulerLabel(adj.startMs + adj.durationMs)}
                            {tags.length > 0 ? ` · ${tags.join(" / ")}` : ""}
                          </div>
                        </button>
                        <button
                          type="button"
                          aria-label={`${adj.name} を削除`}
                          onClick={() => proEditsStoreActions.removeAdjustmentClip(adj.id)}
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {selectedAdjustment && (
                  <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
                    <div className="grid grid-cols-2 gap-1.5">
                      <PrecisionSlider
                        label="開始"
                        value={selectedAdjustment.startMs}
                        min={0}
                        max={Math.max(20000, timeline?.totalDurationMs ?? 20000)}
                        step={100}
                        defaultValue={0}
                        precision={0}
                        unit="ms"
                        onChange={(startMs) =>
                          proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                            startMs,
                          })
                        }
                      />
                      <PrecisionSlider
                        label="尺"
                        value={selectedAdjustment.durationMs}
                        min={200}
                        max={15000}
                        step={100}
                        defaultValue={2000}
                        precision={0}
                        unit="ms"
                        onChange={(durationMs) =>
                          proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                            durationMs,
                          })
                        }
                      />
                    </div>

                    <PrecisionSlider
                      label="周辺減光 (ビネット)"
                      value={Math.round(selectedAdjustment.vignetteIntensity * 100)}
                      min={0}
                      max={100}
                      step={1}
                      defaultValue={0}
                      precision={0}
                      unit="%"
                      disabled={!selectedAdjustment.enabled}
                      onChange={(pct) =>
                        proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                          vignetteIntensity: pct / 100,
                        })
                      }
                    />
                    <PrecisionSlider
                      label="フラッシュ強度"
                      value={Math.round(selectedAdjustment.flashIntensity * 100)}
                      min={0}
                      max={100}
                      step={1}
                      defaultValue={0}
                      precision={0}
                      unit="%"
                      disabled={!selectedAdjustment.enabled}
                      onChange={(pct) =>
                        proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                          flashIntensity: pct / 100,
                        })
                      }
                    />
                    <PrecisionSlider
                      label="ガウスブラー"
                      value={selectedAdjustment.gaussianBlurSigma}
                      min={0}
                      max={30}
                      step={0.5}
                      defaultValue={0}
                      precision={1}
                      unit="px"
                      disabled={!selectedAdjustment.enabled}
                      onChange={(gaussianBlurSigma) =>
                        proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                          gaussianBlurSigma,
                        })
                      }
                    />
                    <PrecisionSlider
                      label="光漏れ"
                      value={Math.round(selectedAdjustment.lightLeakIntensity * 100)}
                      min={0}
                      max={100}
                      step={1}
                      defaultValue={0}
                      precision={0}
                      unit="%"
                      disabled={!selectedAdjustment.enabled}
                      onChange={(pct) =>
                        proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                          lightLeakIntensity: pct / 100,
                        })
                      }
                    />
                    <PrecisionSlider
                      label="RGB グリッチ"
                      value={selectedAdjustment.rgbGlitchPx}
                      min={0}
                      max={40}
                      step={1}
                      defaultValue={0}
                      precision={0}
                      unit="px"
                      disabled={!selectedAdjustment.enabled}
                      onChange={(rgbGlitchPx) =>
                        proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                          rgbGlitchPx,
                        })
                      }
                    />
                    <PrecisionSlider
                      label="全体ズーム"
                      value={selectedAdjustment.zoom}
                      min={0.5}
                      max={3.0}
                      step={0.02}
                      defaultValue={1.0}
                      precision={2}
                      unit="x"
                      disabled={!selectedAdjustment.enabled}
                      onChange={(zoom) =>
                        proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, { zoom })
                      }
                    />
                    <PrecisionSlider
                      label="色調 露出 (EV)"
                      value={selectedAdjustment.colorAdjustment.exposure}
                      min={-2}
                      max={2}
                      step={0.05}
                      bipolar
                      precision={2}
                      disabled={!selectedAdjustment.enabled}
                      onChange={(exposure) =>
                        proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                          colorAdjustment: {
                            ...selectedAdjustment.colorAdjustment,
                            exposure,
                          },
                        })
                      }
                    />
                    <PrecisionSlider
                      label="色調 彩度"
                      value={selectedAdjustment.colorAdjustment.saturation}
                      min={-1}
                      max={1}
                      step={0.02}
                      bipolar
                      precision={2}
                      disabled={!selectedAdjustment.enabled}
                      onChange={(saturation) =>
                        proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                          colorAdjustment: {
                            ...selectedAdjustment.colorAdjustment,
                            saturation,
                          },
                        })
                      }
                    />

                    {/* 適用対象トラック範囲（上の題字・見出しを除外） */}
                    {(() => {
                      const videoTracks = (timeline?.tracks ?? []).filter(
                        (t) => t.kind === "video",
                      );
                      const targetIds = selectedAdjustment.targetTrackIds ?? [];
                      const belowId = selectedAdjustment.applyBelowTrackId ?? null;
                      const scopeMode = resolveAdjustmentScopeMode(selectedAdjustment);
                      return (
                        <div
                          data-testid="adjustment-target-scope"
                          className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5"
                        >
                          <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                            <span>適用範囲（重なり対象）</span>
                            <select
                              aria-label="調整クリップの適用範囲"
                              disabled={!selectedAdjustment.enabled}
                              value={scopeMode}
                              onChange={(e) => {
                                const mode = e.target.value as AdjustmentScopeMode;
                                if (mode === "all") {
                                  proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                                    scopeMode: "all",
                                    targetTrackIds: [],
                                    applyBelowTrackId: null,
                                  });
                                } else if (mode === "selected") {
                                  const defaultTrack = videoTracks[0]?.id ?? "v1";
                                  proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                                    scopeMode: "selected",
                                    targetTrackIds:
                                      targetIds.length > 0 ? targetIds : [defaultTrack],
                                    applyBelowTrackId: null,
                                  });
                                } else {
                                  const defaultBelow =
                                    videoTracks[1]?.id ?? videoTracks[0]?.id ?? "v2";
                                  proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                                    scopeMode: "below",
                                    targetTrackIds: [],
                                    applyBelowTrackId: belowId ?? defaultBelow,
                                  });
                                }
                              }}
                              className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                            >
                              <option value="all">すべての映像トラック</option>
                              <option value="selected">
                                指定トラックのみ（上の題字・見出しを除外）
                              </option>
                              <option value="below">指定トラックより下のみ</option>
                            </select>
                          </label>

                          {scopeMode === "selected" && videoTracks.length > 0 && (
                            <div className="space-y-1 pt-0.5">
                              <div className="flex flex-wrap gap-1.5">
                                {videoTracks.map((track) => {
                                  const checked = targetIds.includes(track.id);
                                  const trackDisplayName = formatTrackDisplayName(track);
                                  return (
                                    <label
                                      key={track.id}
                                      className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                                    >
                                      <input
                                        type="checkbox"
                                        aria-label={`調整対象 ${trackDisplayName}`}
                                        disabled={!selectedAdjustment.enabled}
                                        checked={checked}
                                        onChange={(e) => {
                                          const next = e.target.checked
                                            ? [...new Set([...targetIds, track.id])]
                                            : targetIds.filter((id) => id !== track.id);
                                          proEditsStoreActions.updateAdjustmentClip(
                                            selectedAdjustment.id,
                                            {
                                              scopeMode: "selected",
                                              targetTrackIds: next,
                                              applyBelowTrackId: null,
                                            },
                                          );
                                        }}
                                        className="accent-[#a882ff]"
                                      />
                                      <span>{trackDisplayName}</span>
                                    </label>
                                  );
                                })}
                              </div>
                              {targetIds.length === 0 && (
                                <p
                                  role="status"
                                  data-testid="adjustment-target-scope-empty-hint"
                                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                                >
                                  適用する映像トラックを1つ以上選んでください
                                </p>
                              )}
                            </div>
                          )}

                          {scopeMode === "below" && videoTracks.length > 0 && (
                            <label className="flex items-center justify-between gap-1.5 text-[10px] text-[var(--text-secondary)]">
                              <span>除外開始トラック</span>
                              <select
                                aria-label="除外開始トラック"
                                disabled={!selectedAdjustment.enabled}
                                value={belowId ?? videoTracks[1]?.id ?? videoTracks[0]?.id}
                                onChange={(e) =>
                                  proEditsStoreActions.updateAdjustmentClip(selectedAdjustment.id, {
                                    scopeMode: "below",
                                    targetTrackIds: [],
                                    applyBelowTrackId: e.target.value,
                                  })
                                }
                                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                              >
                                {videoTracks.map((track) => (
                                  <option key={track.id} value={track.id}>
                                    {formatTrackDisplayName(track)} より下
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      {/* 3. J/L Cut (Independent Audio Offset) */}
      <section data-testid="pro-jl-cut-section">
        <button
          type="button"
          onClick={() => setJlCutOpen((o) => !o)}
          className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-1">
            {jlCutOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            {effectiveSplitEdit.detached ? (
              <Link2Off className="h-3 w-3 text-[var(--tone-emerald-fg)]" />
            ) : (
              <Link2 className="h-3 w-3 text-[var(--tone-emerald-fg)]" />
            )}
            <span>J/L カット（音声独立）</span>
          </span>
          <span className="text-[10px] font-normal text-[var(--text-muted)] tabular-nums">
            {effectiveSplitEdit.detached
              ? "独立"
              : effectiveSplitEdit.audioLeadInMs > 0 || effectiveSplitEdit.audioTrailOutMs > 0
                ? `J-${effectiveSplitEdit.audioLeadInMs} / L+${effectiveSplitEdit.audioTrailOutMs}`
                : "標準"}
          </span>
        </button>

        {jlCutOpen && (
          <div className="space-y-2 px-2.5 py-2">
            {!selectedClip ? (
              <p className="text-center text-[10px] text-[var(--text-muted)]">
                対象クリップをタイムラインから選択してください。
              </p>
            ) : (
              <>
                {resolvedAudioWindow && (
                  <div className="flex items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] tabular-nums">
                    <span className="text-[var(--text-muted)]">音声範囲</span>
                    <span className="text-[var(--tone-emerald-fg)]">
                      {formatRulerLabel(resolvedAudioWindow.startMs)} –{" "}
                      {formatRulerLabel(resolvedAudioWindow.endMs)}
                    </span>
                  </div>
                )}

                <PrecisionSlider
                  label="先行音 (J カット)"
                  value={effectiveSplitEdit.audioLeadInMs}
                  min={0}
                  max={4000}
                  step={50}
                  defaultValue={0}
                  precision={0}
                  unit="ms"
                  onChange={(audioLeadInMs) => handleUpdateSplitEdit({ audioLeadInMs })}
                />
                <PrecisionSlider
                  label="残響音 (L カット)"
                  value={effectiveSplitEdit.audioTrailOutMs}
                  min={0}
                  max={4000}
                  step={50}
                  defaultValue={0}
                  precision={0}
                  unit="ms"
                  onChange={(audioTrailOutMs) => handleUpdateSplitEdit({ audioTrailOutMs })}
                />

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      aria-label="音声リンク解除"
                      checked={effectiveSplitEdit.detached}
                      onChange={(e) => {
                        const detached = e.target.checked;
                        handleUpdateSplitEdit({
                          detached,
                          detachedStartMs: detached
                            ? (resolvedAudioWindow?.startMs ?? selectedClip.startMs)
                            : null,
                          detachedDurationMs: detached
                            ? (resolvedAudioWindow?.durationMs ?? selectedClip.durationMs)
                            : null,
                        });
                      }}
                      className="accent-[#4db6ac]"
                    />
                    <span>音声リンク解除（独立配置）</span>
                  </label>

                  {currentSplitEdit && (
                    <button
                      type="button"
                      onClick={() => proEditsStoreActions.removeAudioSplitEdit(selectedClip.id)}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      リセット
                    </button>
                  )}
                </div>

                {effectiveSplitEdit.detached && (
                  <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
                    <PrecisionSlider
                      label="独立開始時刻"
                      value={effectiveSplitEdit.detachedStartMs ?? selectedClip.startMs}
                      min={0}
                      max={Math.max(20000, timeline?.totalDurationMs ?? 20000)}
                      step={50}
                      defaultValue={selectedClip.startMs}
                      precision={0}
                      unit="ms"
                      onChange={(detachedStartMs) => handleUpdateSplitEdit({ detachedStartMs })}
                    />
                    <PrecisionSlider
                      label="独立音声尺"
                      value={effectiveSplitEdit.detachedDurationMs ?? selectedClip.durationMs}
                      min={200}
                      max={30000}
                      step={50}
                      defaultValue={selectedClip.durationMs}
                      precision={0}
                      unit="ms"
                      onChange={(detachedDurationMs) =>
                        handleUpdateSplitEdit({ detachedDurationMs })
                      }
                    />
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      {/* 4. Speed Ramp (Velocity Curve) */}
      <section data-testid="pro-speed-ramp-section">
        <button
          type="button"
          onClick={() => setSpeedRampOpen((o) => !o)}
          className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-1">
            {speedRampOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <Gauge className="h-3 w-3 text-[var(--tone-cyan-fg)]" />
            <span>スピードランプ</span>
          </span>
          <span className="text-[10px] font-normal text-[var(--text-muted)] tabular-nums">
            {speedRampSummary
              ? `${speedRampSummary.minSpeed.toFixed(1)}x–${speedRampSummary.maxSpeed.toFixed(1)}x`
              : "1.0x"}
          </span>
        </button>

        {speedRampOpen && (
          <div className="space-y-2 px-2.5 py-2">
            {!selectedClip ? (
              <p className="text-center text-[10px] text-[var(--text-muted)]">
                速度カーブを設定するクリップを選択してください。
              </p>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-1">
                  {SPEED_RAMP_PRESETS.map((preset) => {
                    const active = activeSpeedRamp?.presetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`speed-ramp-preset-${preset.id}`}
                        title={preset.description}
                        onClick={() =>
                          proEditsStoreActions.applySpeedRampPreset(
                            selectedClip.id,
                            selectedClip.durationMs,
                            preset.id,
                          )
                        }
                        className={`truncate rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors ${
                          active
                            ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                {activeSpeedRamp && speedRampSummary ? (
                  <>
                    <SpeedRampCurveGraph ramp={activeSpeedRamp} />

                    <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                      <span>
                        出力尺 {(speedRampSummary.outputDurationMs / 1000).toFixed(2)}s (元{" "}
                        {(speedRampSummary.sourceDurationMs / 1000).toFixed(2)}s)
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            proEditsStoreActions.addSpeedRampSegment(
                              selectedClip.id,
                              selectedClip.durationMs,
                            )
                          }
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          + 区間
                        </button>
                        <button
                          type="button"
                          onClick={() => proEditsStoreActions.removeSpeedRamp(selectedClip.id)}
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--btn-danger-fg)]"
                        >
                          解除
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      {activeSpeedRamp.segments.map((seg, idx) => (
                        <div
                          key={seg.id}
                          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1"
                        >
                          <div className="flex items-center justify-between text-[10px]">
                            <span className="font-medium text-[var(--text-secondary)] tabular-nums">
                              区間 {idx + 1} ({(seg.startMs / 1000).toFixed(1)}s –{" "}
                              {(seg.endMs / 1000).toFixed(1)}s)
                            </span>
                            {activeSpeedRamp.segments.length > 1 && (
                              <button
                                type="button"
                                aria-label={`速度区間 ${idx + 1} を削除`}
                                onClick={() =>
                                  proEditsStoreActions.removeSpeedRampSegment(
                                    selectedClip.id,
                                    seg.id,
                                  )
                                }
                                className="text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)]"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                          <PrecisionSlider
                            label={`区間 ${idx + 1} 速度倍率`}
                            value={seg.speed}
                            min={0.25}
                            max={4.0}
                            step={0.05}
                            defaultValue={1.0}
                            precision={2}
                            unit="x"
                            onChange={(speed) =>
                              proEditsStoreActions.updateSpeedRampSegment(selectedClip.id, seg.id, {
                                speed,
                              })
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2 text-center text-[10px] text-[var(--text-muted)]">
                    プリセットを選択すると速度カーブ区間（0.25x〜4.0x）を編集できます。
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </section>

      {/* 5. Markers & BGM Beat Detection */}
      <section
        aria-label="マーカー・BGM ビート"
        data-testid="pro-markers-section"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || isImeComposingStudioKey(event) || event.defaultPrevented) {
            return;
          }
          if (isTextEntryFocusTarget(event.target)) return;
          if (beatNotice) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) setBeatNotice(null);
          }
        }}
      >
        <button
          type="button"
          onClick={() => setMarkersOpen((o) => !o)}
          className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-1">
            {markersOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <Activity className="h-3 w-3 text-[var(--tone-amber-fg)]" />
            <span>マーカー・BGM ビート</span>
          </span>
          <span className="text-[10px] font-normal text-[var(--text-muted)] tabular-nums">
            {proEdits.lastBeatDetection
              ? `${proEdits.lastBeatDetection.estimatedBpm.toFixed(1)} BPM`
              : `${proEdits.markers.length} 点`}
          </span>
        </button>

        {markersOpen && (
          <div className="space-y-2 px-2.5 py-2">
            <div className="flex items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">推定テンポ</span>
              <span
                data-testid="estimated-bpm-readout"
                className="font-semibold text-[var(--tone-amber-fg)]"
              >
                {proEdits.lastBeatDetection
                  ? `${proEdits.lastBeatDetection.estimatedBpm.toFixed(1)} BPM · ${proEdits.lastBeatDetection.beatCount} 拍 (${proEdits.lastBeatDetection.downbeatCount} 小節頭)`
                  : `基準 ${proEdits.beatTargetBpm} BPM (未検出)`}
              </span>
            </div>

            <PrecisionSlider
              label="ビート基準 BPM"
              value={proEdits.beatTargetBpm}
              min={60}
              max={200}
              step={1}
              defaultValue={120}
              precision={0}
              unit=" BPM"
              onChange={(bpm) => proEditsStoreActions.setBeatTargetBpm(bpm)}
            />

            <div className="flex gap-1">
              <button
                type="button"
                data-testid="inspector-detect-beats-btn"
                disabled={proEdits.detectingBeats || detectingBeatsLocal}
                onClick={() => void handleDetectBeats()}
                className="flex h-[24px] min-w-0 flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-amber-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Activity className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
                <span className="truncate">
                  {proEdits.detectingBeats || detectingBeatsLocal ? "解析中..." : "BGM ビート検出"}
                </span>
              </button>
              <button
                type="button"
                data-testid="inspector-add-marker-btn"
                onClick={() => proEditsStoreActions.addManualMarker(studio.playheadMs)}
                className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
              >
                <Bookmark className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>+ M</span>
              </button>
              {beatCount > 0 && (
                <button
                  type="button"
                  title="ビートマーカーのみ消去"
                  onClick={() => proEditsStoreActions.clearBeatMarkers()}
                  className="flex h-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>

            {beatNotice && (
              <p
                role={beatNotice.ok ? "status" : "alert"}
                data-testid="pro-beat-detection-notice"
                className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                  beatNotice.ok
                    ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                }`}
              >
                {beatNotice.message}
              </p>
            )}

            {beatCount > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px]">
                <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                  <span className="flex items-center gap-1 whitespace-nowrap">
                    <span className="h-2 w-2 rounded-[1px] bg-[var(--tone-amber-border)]" />
                    <span>小節の頭 ({downbeatCount})</span>
                  </span>
                  <span className="flex items-center gap-1 whitespace-nowrap">
                    <span className="h-2 w-2 rounded-[1px] bg-[var(--tone-cyan-border)]" />
                    <span>表拍 ({Math.max(0, beatCount - downbeatCount)})</span>
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="beat-filter-all"
                    aria-pressed={proEdits.beatMarkerDisplayMode === "all_beats"}
                    onClick={() => {
                      if (proEdits.beatMarkerDisplayMode === "all_beats") return;
                      proEditsStoreActions.setBeatMarkerDisplayMode("all_beats");
                    }}
                    className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors ${
                      proEdits.beatMarkerDisplayMode === "all_beats"
                        ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    全表拍
                  </button>
                  <button
                    type="button"
                    data-testid="beat-filter-downbeats"
                    aria-pressed={proEdits.beatMarkerDisplayMode === "downbeats_only"}
                    onClick={() => {
                      if (proEdits.beatMarkerDisplayMode === "downbeats_only") return;
                      proEditsStoreActions.setBeatMarkerDisplayMode("downbeats_only");
                    }}
                    className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors ${
                      proEdits.beatMarkerDisplayMode === "downbeats_only"
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    小節の頭のみ
                  </button>
                </div>
              </div>
            )}

            {visibleMarkers.length === 0 ? (
              <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2 text-center text-[10px] text-[var(--text-muted)]">
                マーカーは未登録です。M キーまたはビート検出でスナップ点を生成できます。
              </p>
            ) : (
              <div className="max-h-[156px] space-y-1 overflow-y-auto pr-0.5">
                {visibleMarkers.map((marker) => (
                  <div
                    key={marker.id}
                    data-marker-downbeat={marker.isDownbeat ? "true" : "false"}
                    className={`flex items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1 text-[10px] ${
                      marker.isDownbeat
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    }`}
                  >
                    <button
                      type="button"
                      data-testid={`jump-marker-${marker.id}`}
                      onClick={() => studio.setPlayheadMs(marker.timeMs)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-[var(--text-primary)]"
                    >
                      <span
                        className={`shrink-0 rounded-[1px] ${marker.isDownbeat ? "h-2.5 w-2.5" : "h-2 w-2"}`}
                        style={{ backgroundColor: marker.colorHex }}
                      />
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {marker.label}
                      </span>
                      {marker.isDownbeat && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                          1拍目
                        </span>
                      )}
                      <span className="ml-auto shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                        {formatRulerLabel(marker.timeMs)}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`マーカー ${marker.label} を削除`}
                      onClick={() => proEditsStoreActions.removeMarker(marker.id)}
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 6. Auto Silence Jump-Cut & Scene Cut Detection (default-collapsed) */}
      <AutoCutScenePanel studio={studio} selectedClip={selectedClip} />
    </div>
  );
}
