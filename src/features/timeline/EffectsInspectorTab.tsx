import { Plus, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { EFFECT_CATALOG } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import type { EffectKindDto, TimelineClipDto_Serialize } from "../../generated/bindings";

export interface EffectsInspectorTabProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
}

export function EffectsInspectorTab({ studio, selectedClip }: EffectsInspectorTabProps) {
  const [nextKind, setNextKind] = useState<EffectKindDto>("gaussian_blur");

  if (!selectedClip) {
    return (
      <div className="p-3 text-center text-[11px] text-[var(--text-muted)]">
        エフェクトを追加するクリップをタイムラインから選択してください。
      </div>
    );
  }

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
                      onChange={(e) =>
                        void studio.addClipEffect({
                          ...effect,
                          enabled: e.target.checked,
                        })
                      }
                      className="accent-[var(--accent-focus)]"
                    />
                    <span className="truncate">{spec.label}</span>
                  </label>
                  <button
                    type="button"
                    aria-label={`エフェクト ${effect.id} を削除`}
                    onClick={() => void studio.removeClipEffect(effect.id)}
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
                  onChange={(intensity) =>
                    void studio.addClipEffect({
                      ...effect,
                      intensity,
                    })
                  }
                />

                {spec.hasColor && (
                  <label className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                    <span>カラー</span>
                    <input
                      type="color"
                      disabled={!effect.enabled}
                      value={effect.colorHex || spec.defaultColorHex || "#ffffff"}
                      onChange={(e) =>
                        void studio.addClipEffect({
                          ...effect,
                          colorHex: e.target.value,
                        })
                      }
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
