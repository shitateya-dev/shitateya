import { Diamond, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { EASING_OPTIONS, KEYFRAME_PROPERTIES } from "../../app/studioTypes";
import { formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  EasingKindDto,
  KeyframePropertyDto,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";

export interface KeyframeInspectorTabProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
}

function readClipPropertyValue(
  clip: TimelineClipDto_Serialize,
  property: KeyframePropertyDto,
): number {
  const tr = clip.transform;
  switch (property) {
    case "zoom":
      return tr.zoom ?? 1;
    case "pan_x":
      return tr.panX ?? 0;
    case "pan_y":
      return tr.panY ?? 0;
    case "rotation":
      return tr.rotationDeg ?? 0;
    case "opacity":
      return tr.opacity ?? 1;
    case "crop_x":
      return tr.cropX ?? 0;
    case "crop_y":
      return tr.cropY ?? 0;
    case "crop_width":
      return tr.cropWidth ?? 1;
    case "crop_height":
      return tr.cropHeight ?? 1;
  }
}

export function KeyframeInspectorTab({ studio, selectedClip }: KeyframeInspectorTabProps) {
  const [property, setProperty] = useState<KeyframePropertyDto>("zoom");
  const [easing, setEasing] = useState<EasingKindDto>("ease_in_out");
  const [draftValue, setDraftValue] = useState<number>(1.15);

  const propMeta =
    KEYFRAME_PROPERTIES.find((item) => item.id === property) ?? KEYFRAME_PROPERTIES[0];

  if (!selectedClip) {
    return (
      <div className="p-3 text-center text-[11px] text-[var(--text-muted)]">
        キーフレームを編集するクリップをタイムラインから選択してください。
      </div>
    );
  }

  const clipLocalMs = Math.max(
    0,
    Math.min(selectedClip.durationMs, Math.round(studio.playheadMs - selectedClip.startMs)),
  );

  const handlePropertyChange = (nextProp: KeyframePropertyDto) => {
    setProperty(nextProp);
    setDraftValue(readClipPropertyValue(selectedClip, nextProp));
  };

  const handleAddKeyframe = () => {
    void studio.upsertClipKeyframe({
      id: `kf_${property}_${clipLocalMs}_${Date.now().toString(36).slice(-3)}`,
      property,
      timeMs: clipLocalMs,
      value: draftValue,
      easing,
    });
  };

  const sortedKeyframes = selectedClip.keyframes
    .slice()
    .sort((a, b) => a.timeMs - b.timeMs || a.property.localeCompare(b.property));

  return (
    <div className="space-y-2.5 p-2.5">
      <div className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between text-[10px]">
          <span className="flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
            <Diamond className="h-3 w-3 text-[#f0c05a]" />
            キーフレーム追加
          </span>
          <span className="text-[var(--text-muted)] tabular-nums">
            クリップ内 {(clipLocalMs / 1000).toFixed(2)}s
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="space-y-0.5">
            <span className="text-[10px] text-[var(--text-secondary)]">プロパティ</span>
            <select
              aria-label="キーフレームプロパティ"
              value={property}
              onChange={(e) => handlePropertyChange(e.target.value as KeyframePropertyDto)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
            >
              {KEYFRAME_PROPERTIES.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-0.5">
            <span className="text-[10px] text-[var(--text-secondary)]">イージング</span>
            <select
              aria-label="キーフレームイージング"
              value={easing}
              onChange={(e) => setEasing(e.target.value as EasingKindDto)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
            >
              {EASING_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <PrecisionSlider
          label={propMeta.label}
          value={draftValue}
          min={propMeta.min}
          max={propMeta.max}
          step={propMeta.step}
          defaultValue={propMeta.defaultValue}
          precision={propMeta.step >= 1 ? 0 : 2}
          unit={propMeta.unit}
          bipolar={propMeta.min < 0}
          onChange={setDraftValue}
        />

        <button
          type="button"
          onClick={handleAddKeyframe}
          className="flex w-full items-center justify-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
        >
          <Plus className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span>現在時刻にキーフレームを追加</span>
        </button>
      </div>

      {/* Keyframe List */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span>登録済みキーフレーム</span>
          <span className="tabular-nums">{sortedKeyframes.length} 点</span>
        </div>

        {sortedKeyframes.length === 0 ? (
          <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2.5 text-center text-[10px] text-[var(--text-muted)]">
            キーフレームはまだありません。ズームや位置の開始点・終了点を追加してください。
          </p>
        ) : (
          sortedKeyframes.map((kf) => {
            const meta = KEYFRAME_PROPERTIES.find((p) => p.id === kf.property);
            const easeLabel = EASING_OPTIONS.find((e) => e.id === kf.easing)?.label ?? kf.easing;
            return (
              <div
                key={kf.id}
                className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px]"
              >
                <button
                  type="button"
                  onClick={() => studio.setPlayheadMs(selectedClip.startMs + kf.timeMs)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex items-center gap-1.5">
                    <Diamond className="h-2.5 w-2.5 shrink-0 text-[#f0c05a]" />
                    <span className="font-medium text-[var(--text-primary)]">
                      {meta?.label ?? kf.property}
                    </span>
                    <span className="text-[var(--accent-focus)] tabular-nums">
                      {kf.value ?? 0}
                      {meta?.unit ?? ""}
                    </span>
                  </div>
                  <div className="text-[9px] text-[var(--text-muted)] tabular-nums">
                    +{formatRulerLabel(kf.timeMs)} ({kf.timeMs}ms) · {easeLabel}
                  </div>
                </button>
                <button
                  type="button"
                  aria-label={`キーフレーム ${kf.id} を削除`}
                  onClick={() => void studio.removeClipKeyframe(kf.id)}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--status-danger)]"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
