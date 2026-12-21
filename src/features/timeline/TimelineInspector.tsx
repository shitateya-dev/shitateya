import {
  ChevronDown,
  ChevronRight,
  Diamond,
  Disc,
  Download,
  Layers,
  MessageSquareText,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
} from "lucide-react";
import { useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../../app/studioTypes";
import { audioMixPresetLabel, formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  AudioMixPresetDto,
  ClipColorAdjustmentDto,
  ClipTransformDto,
} from "../../generated/bindings";
import { ColorWheelsPanel } from "./ColorWheelsPanel";
import type { ColorGradeClipboard } from "./colorWheelsModel";
import { EffectsInspectorTab } from "./EffectsInspectorTab";
import { KeyframeInspectorTab } from "./KeyframeInspectorTab";
import { ProEditsInspectorTab } from "./ProEditsInspectorTab";
import {
  findTransitionStyleMeta,
  mapLegacyKindToTransitionStyle,
  mapTransitionStyleToLegacyKind,
  proEditsStoreActions,
  TRANSITION_STYLE_CATALOG,
  type TransitionStyleId,
  useProEditsState,
} from "./proEditsStore";
import { SubtitleInspectorTab } from "./SubtitleInspectorTab";

export interface TimelineInspectorProps {
  studio: StudioStateController;
  initialTab?: InspectorTabId;
}

export type InspectorTabId = "clip" | "pro" | "color" | "subtitle" | "keyframe" | "effects";

const MIX_PRESETS: AudioMixPresetDto[] = ["full_mix", "music_only", "voice_only"];

export function TimelineInspector({ studio, initialTab = "clip" }: TimelineInspectorProps) {
  const [activeTab, setActiveTab] = useState<InspectorTabId>(initialTab);
  const [colorClipboard, setColorClipboard] = useState<ColorGradeClipboard | null>(null);
  const [transformOpen, setTransformOpen] = useState(true);
  const [gradeOpen, setGradeOpen] = useState(true);
  const [duckingOpen, setDuckingOpen] = useState(false);
  const proEdits = useProEditsState();

  const timeline = studio.timeline;
  const selectedTrack = timeline?.tracks.find((t) => t.id === studio.selectedTrackId) ?? null;
  const selectedClip = selectedTrack?.clips.find((c) => c.id === studio.selectedClipId) ?? null;
  const selectedStyledTransition = selectedClip
    ? (proEdits.styledTransitions[selectedClip.id] ?? null)
    : null;
  const effectiveTransitionStyleValue: "" | TransitionStyleId = selectedStyledTransition
    ? selectedStyledTransition.style
    : selectedClip?.transitionIn
      ? mapLegacyKindToTransitionStyle(selectedClip.transitionIn.kind)
      : "";

  const transform: ClipTransformDto = selectedClip?.transform ?? DEFAULT_CLIP_TRANSFORM;
  const clipAdj: ClipColorAdjustmentDto = selectedClip?.adjustment ?? ZERO_CLIP_ADJUSTMENT;

  const bgmTrackId = timeline?.tracks.find((t) => t.kind === "audio_bgm")?.id ?? "a_bgm";
  const ambientTrackId =
    timeline?.tracks.find((t) => t.kind === "audio_ambient")?.id ?? "a_ambient";

  const duckingRule = timeline?.duckingRules[0] ?? {
    id: "duck_bgm_on_voice",
    triggerTrackId: ambientTrackId,
    targetTrackId: bgmTrackId,
    attenuationDb: -12,
    attackMs: 120,
    releaseMs: 420,
    enabled: false,
  };

  const subtitleCount =
    timeline?.tracks
      .filter((t) => t.kind === "subtitle")
      .reduce((acc, t) => acc + t.subtitleCues.length, 0) ?? 0;

  const widthClass =
    studio.density === "desktop"
      ? "w-[312px]"
      : studio.density === "laptop"
        ? "w-[284px]"
        : "w-[260px]";

  const updateTransform = (patch: Partial<ClipTransformDto>) => {
    void studio.updateSelectedClipTransform({ ...transform, ...patch });
  };

  const updateClipGrade = (patch: Partial<ClipColorAdjustmentDto>) => {
    void studio.updateSelectedClipAdjustment({ ...clipAdj, ...patch });
  };

  return (
    <aside
      aria-label="タイムラインインスペクタ"
      className={`flex ${widthClass} shrink-0 flex-col overflow-hidden border-l border-[var(--border-default)] bg-[var(--bg-panel)]`}
    >
      {/* Always-accessible Audio Mix Preset & Export Bar */}
      <div className="shrink-0 space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
            <Volume2 className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
            オーディオミックス
          </span>
          <button
            type="button"
            onClick={() => studio.setExportModalOpen(true)}
            className="flex h-[22px] items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[#111318] hover:brightness-110"
          >
            <Download className="h-3 w-3" />
            <span>MP4 書き出し</span>
          </button>
        </div>

        <fieldset aria-label="オーディオミックスプリセット" className="m-0 flex gap-1 border-0 p-0">
          {MIX_PRESETS.map((preset) => {
            const active = (timeline?.activeMixPreset ?? "full_mix") === preset;
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                onClick={() => void studio.setAudioMixPreset(preset)}
                className={`rounded-[3px] border px-1.5 py-1 text-[10px] font-medium whitespace-nowrap transition-colors ${
                  preset === "full_mix" ? "flex-[1.55]" : "flex-1"
                } ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {audioMixPresetLabel(preset)}
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* Compact 6-Tab Pro Inspector Navigation */}
      <div
        role="tablist"
        aria-label="インスペクタセクション"
        className="grid h-[30px] shrink-0 grid-cols-6 border-b border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "clip"}
          onClick={() => setActiveTab("clip")}
          className={`flex items-center justify-center gap-0.5 font-medium ${
            activeTab === "clip"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <SlidersHorizontal className="h-3 w-3 shrink-0" />
          <span className="truncate">クリップ</span>
        </button>

        <button
          type="button"
          role="tab"
          data-testid="inspector-tab-pro"
          aria-selected={activeTab === "pro"}
          onClick={() => setActiveTab("pro")}
          className={`flex items-center justify-center gap-0.5 font-medium ${
            activeTab === "pro"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Layers className="h-3 w-3 shrink-0 text-[#a882ff]" />
          <span className="truncate">演出</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "color"}
          onClick={() => setActiveTab("color")}
          className={`flex items-center justify-center gap-0.5 font-medium ${
            activeTab === "color"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Disc className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">カラー</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "subtitle"}
          onClick={() => setActiveTab("subtitle")}
          className={`flex items-center justify-center gap-0.5 font-medium ${
            activeTab === "subtitle"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <MessageSquareText className="h-3 w-3 shrink-0 text-[#c78d36]" />
          <span className="truncate">字幕{subtitleCount > 0 ? `(${subtitleCount})` : ""}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "keyframe"}
          onClick={() => setActiveTab("keyframe")}
          className={`flex items-center justify-center gap-0.5 font-medium ${
            activeTab === "keyframe"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Diamond className="h-3 w-3 shrink-0 text-[#f0c05a]" />
          <span className="truncate">
            KF{selectedClip?.keyframes.length ? `(${selectedClip.keyframes.length})` : ""}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "effects"}
          onClick={() => setActiveTab("effects")}
          className={`flex items-center justify-center gap-0.5 font-medium ${
            activeTab === "effects"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Sparkles className="h-3 w-3 shrink-0 text-[#ab87e3]" />
          <span className="truncate">
            FX{selectedClip?.effects.length ? `(${selectedClip.effects.length})` : ""}
          </span>
        </button>
      </div>

      {/* Scrollable Active Tab Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {activeTab === "pro" && (
          <ProEditsInspectorTab studio={studio} selectedClip={selectedClip} />
        )}

        {activeTab === "color" && (
          <ColorWheelsPanel
            studio={studio}
            selectedClip={selectedClip}
            clipboard={colorClipboard}
            onCopyClipboard={setColorClipboard}
          />
        )}

        {activeTab === "subtitle" && <SubtitleInspectorTab studio={studio} />}

        {activeTab === "keyframe" && (
          <KeyframeInspectorTab studio={studio} selectedClip={selectedClip} />
        )}

        {activeTab === "effects" && (
          <EffectsInspectorTab studio={studio} selectedClip={selectedClip} />
        )}

        {activeTab === "clip" && (
          <>
            {/* Selected Clip Banner + Quick Actions */}
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11px]">
              <div className="min-w-0 flex-1">
                <div className="text-[10px] text-[var(--text-muted)]">選択クリップ</div>
                <div className="truncate font-medium text-[var(--text-primary)]">
                  {selectedClip ? selectedClip.name : "クリップ未選択"}
                </div>
                {selectedClip && (
                  <div className="text-[9px] text-[var(--text-muted)] tabular-nums">
                    開始 {formatRulerLabel(selectedClip.startMs)} · 尺{" "}
                    {(selectedClip.durationMs / 1000).toFixed(1)}s
                  </div>
                )}
              </div>
              {selectedClip && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void studio.splitClipAtPlayhead()}
                    title="現在位置で分割 (B)"
                    aria-label="選択クリップを現在位置で分割"
                    className="flex h-6 w-6 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                  >
                    <Scissors className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void studio.removeSelectedTimelineClip()}
                    title="クリップを削除 (Delete)"
                    aria-label="選択クリップを削除"
                    className="flex h-6 w-6 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--status-danger)] hover:text-[var(--status-danger)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>

            {/* Transform & Crop & Transition */}
            <div className="border-b border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setTransformOpen((o) => !o)}
                className="flex h-[26px] w-full items-center gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {transformOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                <span>変形・クロップ・トランジション</span>
              </button>

              {transformOpen && (
                <div className="space-y-1 px-2.5 py-2">
                  <PrecisionSlider
                    label="ズーム"
                    value={transform.zoom ?? 1}
                    min={0.2}
                    max={3}
                    step={0.02}
                    defaultValue={1}
                    precision={2}
                    unit="x"
                    disabled={!selectedClip}
                    onChange={(zoom) => updateTransform({ zoom })}
                  />
                  <PrecisionSlider
                    label="パン X"
                    value={transform.panX ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(panX) => updateTransform({ panX })}
                  />
                  <PrecisionSlider
                    label="パン Y"
                    value={transform.panY ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(panY) => updateTransform({ panY })}
                  />
                  <PrecisionSlider
                    label="回転"
                    value={transform.rotationDeg ?? 0}
                    min={-180}
                    max={180}
                    step={1}
                    bipolar
                    precision={0}
                    unit="°"
                    disabled={!selectedClip}
                    onChange={(rotationDeg) => updateTransform({ rotationDeg })}
                  />
                  <PrecisionSlider
                    label="不透明度"
                    value={Math.round((transform.opacity ?? 1) * 100)}
                    min={0}
                    max={100}
                    step={1}
                    defaultValue={100}
                    precision={0}
                    unit="%"
                    disabled={!selectedClip}
                    onChange={(pct) => updateTransform({ opacity: pct / 100 })}
                  />

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <PrecisionSlider
                      label="切り抜き幅"
                      value={Math.round((transform.cropWidth ?? 1) * 100)}
                      min={20}
                      max={100}
                      step={1}
                      defaultValue={100}
                      precision={0}
                      unit="%"
                      disabled={!selectedClip}
                      onChange={(pct) => updateTransform({ cropWidth: pct / 100 })}
                    />
                    <PrecisionSlider
                      label="切り抜き高"
                      value={Math.round((transform.cropHeight ?? 1) * 100)}
                      min={20}
                      max={100}
                      step={1}
                      defaultValue={100}
                      precision={0}
                      unit="%"
                      disabled={!selectedClip}
                      onChange={(pct) => updateTransform({ cropHeight: pct / 100 })}
                    />
                  </div>

                  <div className="flex items-center gap-2 pt-1.5">
                    <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">
                      トランジション
                    </span>
                    <select
                      aria-label="クリップトランジション"
                      disabled={!selectedClip}
                      value={effectiveTransitionStyleValue}
                      onChange={(e) => {
                        if (!selectedClip) return;
                        const val = e.target.value as "" | TransitionStyleId;
                        if (!val) {
                          proEditsStoreActions.setStyledTransition(selectedClip.id, null);
                          void studio.setSelectedClipTransition(null);
                          return;
                        }
                        const meta = findTransitionStyleMeta(val);
                        const durationMs =
                          selectedStyledTransition?.durationMs ??
                          selectedClip.transitionIn?.durationMs ??
                          meta.defaultDurationMs;
                        proEditsStoreActions.setStyledTransition(selectedClip.id, {
                          clipId: selectedClip.id,
                          style: val,
                          durationMs,
                          intensity: selectedStyledTransition?.intensity ?? 1.0,
                          colorHex: meta.supportsColor ? (meta.defaultColorHex ?? "#ffffff") : null,
                          angleDeg: meta.supportsAngle ? (meta.defaultAngleDeg ?? 35) : null,
                        });
                        void studio.setSelectedClipTransition({
                          kind: mapTransitionStyleToLegacyKind(val),
                          durationMs,
                        });
                      }}
                      className="h-[24px] min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
                    >
                      <option value="">なし</option>
                      {TRANSITION_STYLE_CATALOG.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* Clip Color Grading */}
            <div className="border-b border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setGradeOpen((o) => !o)}
                className="flex h-[26px] w-full items-center gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {gradeOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                <span>クリップ色調補正</span>
              </button>

              {gradeOpen && (
                <div className="space-y-1 px-2.5 py-2">
                  <PrecisionSlider
                    label="露出 (EV)"
                    value={clipAdj.exposure ?? 0}
                    min={-3}
                    max={3}
                    step={0.05}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(exposure) => updateClipGrade({ exposure })}
                  />
                  <PrecisionSlider
                    label="コントラスト"
                    value={clipAdj.contrast ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(contrast) => updateClipGrade({ contrast })}
                  />
                  <PrecisionSlider
                    label="シャドウ"
                    value={clipAdj.shadows ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(shadows) => updateClipGrade({ shadows })}
                  />
                  <PrecisionSlider
                    label="彩度"
                    value={clipAdj.saturation ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(saturation) => updateClipGrade({ saturation })}
                  />
                  <PrecisionSlider
                    label="色温度"
                    value={clipAdj.temperature ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(temperature) => updateClipGrade({ temperature })}
                  />
                </div>
              )}
            </div>

            {/* Audio Ducking Settings */}
            <div>
              <button
                type="button"
                onClick={() => setDuckingOpen((o) => !o)}
                className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <span className="flex items-center gap-1">
                  {duckingOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  <span>BGM 自動ダッキング</span>
                </span>
                <span className="text-[10px] font-normal text-[var(--text-muted)] tabular-nums">
                  {timeline?.activeMixPreset === "music_only"
                    ? "音楽のみ解除"
                    : duckingRule.enabled
                      ? `${duckingRule.attenuationDb ?? -12}dB`
                      : "OFF"}
                </span>
              </button>

              {duckingOpen && (
                <div className="space-y-1.5 px-2.5 py-2">
                  <label className="flex items-center justify-between text-[11px]">
                    <span className="text-[var(--text-secondary)]">A2 現場音で A1 BGM を減衰</span>
                    <input
                      type="checkbox"
                      checked={duckingRule.enabled}
                      onChange={(e) =>
                        void studio.upsertDuckingRule({
                          ...duckingRule,
                          triggerTrackId: ambientTrackId,
                          targetTrackId: bgmTrackId,
                          enabled: e.target.checked,
                        })
                      }
                      className="accent-[var(--accent-focus)]"
                    />
                  </label>

                  <PrecisionSlider
                    label="減衰量"
                    value={duckingRule.attenuationDb ?? -12}
                    min={-24}
                    max={-1}
                    step={1}
                    defaultValue={-12}
                    precision={0}
                    unit="dB"
                    disabled={!duckingRule.enabled}
                    onChange={(attenuationDb) =>
                      void studio.upsertDuckingRule({
                        ...duckingRule,
                        triggerTrackId: ambientTrackId,
                        targetTrackId: bgmTrackId,
                        attenuationDb,
                      })
                    }
                  />
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
