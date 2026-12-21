import {
  ChevronDown,
  ChevronRight,
  Download,
  MessageSquareText,
  Plus,
  Volume2,
} from "lucide-react";
import { useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_SUBTITLE_STYLE,
  ZERO_CLIP_ADJUSTMENT,
} from "../../app/studioTypes";
import { audioMixPresetLabel, formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  AudioMixPresetDto,
  ClipColorAdjustmentDto,
  ClipTransformDto,
  TransitionKindDto,
} from "../../generated/bindings";

export interface TimelineInspectorProps {
  studio: StudioStateController;
}

const MIX_PRESETS: AudioMixPresetDto[] = ["full_mix", "music_only", "voice_only"];

const TRANSITION_OPTIONS: { value: "" | TransitionKindDto; label: string }[] = [
  { value: "", label: "なし" },
  { value: "cross_dissolve", label: "クロスディゾルブ" },
  { value: "fade", label: "フェード" },
  { value: "dip_to_black", label: "黒フェード" },
  { value: "slide", label: "スライド" },
];

export function TimelineInspector({ studio }: TimelineInspectorProps) {
  const [transformOpen, setTransformOpen] = useState(true);
  const [gradeOpen, setGradeOpen] = useState(true);
  const [duckingOpen, setDuckingOpen] = useState(true);
  const [subtitlesOpen, setSubtitlesOpen] = useState(true);
  const [newSubtitleText, setNewSubtitleText] = useState("");

  const timeline = studio.timeline;
  const selectedTrack = timeline?.tracks.find((t) => t.id === studio.selectedTrackId) ?? null;
  const selectedClip = selectedTrack?.clips.find((c) => c.id === studio.selectedClipId) ?? null;

  const transform: ClipTransformDto = selectedClip?.transform ?? DEFAULT_CLIP_TRANSFORM;
  const clipAdj: ClipColorAdjustmentDto = selectedClip?.adjustment ?? ZERO_CLIP_ADJUSTMENT;
  const duckingRule = timeline?.duckingRules[0] ?? {
    id: "duck_bgm_on_voice",
    triggerTrackId: "a2",
    targetTrackId: "a1",
    attenuationDb: -12,
    attackMs: 120,
    releaseMs: 420,
    enabled: true,
  };
  const subtitleTrack = timeline?.tracks.find((t) => t.kind === "subtitle") ?? null;

  const widthClass =
    studio.density === "desktop"
      ? "w-[304px]"
      : studio.density === "laptop"
        ? "w-[276px]"
        : "w-[256px]";

  const updateTransform = (patch: Partial<ClipTransformDto>) => {
    void studio.updateSelectedClipTransform({ ...transform, ...patch });
  };

  const updateClipGrade = (patch: Partial<ClipColorAdjustmentDto>) => {
    void studio.updateSelectedClipAdjustment({ ...clipAdj, ...patch });
  };

  const handleAddSubtitleCue = () => {
    const trimmed = newSubtitleText.trim();
    if (!trimmed) return;
    const startMs = Math.round(studio.playheadMs);
    void studio.upsertSubtitleCue({
      id: `cue_${Date.now().toString(36)}`,
      startMs,
      endMs: startMs + 4200,
      text: trimmed,
      style: { ...DEFAULT_SUBTITLE_STYLE },
    });
    setNewSubtitleText("");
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

      {/* Scrollable Inspector Sections */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Selected Clip Banner */}
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11px]">
          <div className="text-[10px] text-[var(--text-muted)]">選択クリップ</div>
          <div className="truncate font-medium text-[var(--text-primary)]">
            {selectedClip ? selectedClip.name : "クリップ未選択（タイムラインから選択）"}
          </div>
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
            <span>クロップ・ズーム/パン・トランジション</span>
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
                <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">イン Tr</span>
                <select
                  aria-label="クリップトランジション"
                  disabled={!selectedClip}
                  value={selectedClip?.transitionIn?.kind ?? ""}
                  onChange={(e) => {
                    const val = e.target.value as "" | TransitionKindDto;
                    void studio.setSelectedClipTransition(
                      val
                        ? {
                            kind: val,
                            durationMs: selectedClip?.transitionIn?.durationMs ?? 600,
                          }
                        : null,
                    );
                  }}
                  className="h-[24px] min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
                >
                  {TRANSITION_OPTIONS.map((opt) => (
                    <option key={opt.label} value={opt.value}>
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
        <div className="border-b border-[var(--border-subtle)]">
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
                max={0}
                step={1}
                defaultValue={-12}
                precision={0}
                unit="dB"
                disabled={!duckingRule.enabled}
                onChange={(attenuationDb) =>
                  void studio.upsertDuckingRule({ ...duckingRule, attenuationDb })
                }
              />
            </div>
          )}
        </div>

        {/* Subtitle Cue Editor */}
        <div>
          <button
            type="button"
            onClick={() => setSubtitlesOpen((o) => !o)}
            className="flex h-[26px] w-full items-center gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {subtitlesOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <MessageSquareText className="h-3 w-3 text-[#c78d36]" />
            <span>字幕キュー</span>
          </button>

          {subtitlesOpen && (
            <div className="space-y-2 px-2.5 py-2">
              <div className="flex gap-1">
                <input
                  type="text"
                  value={newSubtitleText}
                  onChange={(e) => setNewSubtitleText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleAddSubtitleCue();
                  }}
                  placeholder="現在時刻に字幕を追加..."
                  aria-label="新規字幕キューテキスト"
                  className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  onClick={handleAddSubtitleCue}
                  aria-label="字幕キューを追加"
                  className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="space-y-1">
                {(subtitleTrack?.subtitleCues ?? []).map((cue) => (
                  <div
                    key={cue.id}
                    className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() => studio.setPlayheadMs(cue.startMs)}
                      className="mb-0.5 text-[10px] text-[#e0a84f] tabular-nums hover:underline"
                    >
                      {formatRulerLabel(cue.startMs)} – {formatRulerLabel(cue.endMs)}
                    </button>
                    <input
                      type="text"
                      value={cue.text}
                      aria-label={`字幕キュー ${cue.id}`}
                      onChange={(e) =>
                        void studio.upsertSubtitleCue({
                          ...cue,
                          text: e.target.value,
                        })
                      }
                      className="w-full bg-transparent text-[11px] text-[var(--text-primary)] outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
