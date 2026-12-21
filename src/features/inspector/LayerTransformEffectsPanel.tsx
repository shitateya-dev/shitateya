import {
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Link2,
  Lock,
  Plus,
  RotateCcw,
  Trash2,
  Unlink2,
} from "lucide-react";
import { useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  LayerDto_Serialize,
  LayerEffectEntryDto,
  LayerEffectKindDto,
  LayerTransformDto,
} from "../../generated/bindings";
import {
  executeAddLayerEffect,
  executeRemoveLayerEffect,
  executeSetLayerTransform,
} from "../photo/photoLayerCommands";
import {
  createDefaultLayerEffect,
  DEFAULT_LAYER_TRANSFORM,
  resolveEffectiveLayerEffects,
  resolveEffectiveLayerTransform,
  usePhotoProState,
} from "../photo/photoProStore";
import { InspectorSlider } from "./InspectorSlider";

export interface LayerTransformEffectsPanelProps {
  studio: StudioStateController;
  layer: LayerDto_Serialize | null;
  onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  onAddLayerEffect?: (layerId: string, effect: LayerEffectEntryDto) => void | Promise<void>;
  onRemoveLayerEffect?: (layerId: string, effectId: string) => void | Promise<void>;
}

const LAYER_EFFECT_CATALOG: readonly {
  type: LayerEffectKindDto["type"];
  label: string;
  shortLabel: string;
}[] = [
  { type: "blur", label: "ガウスぼかし", shortLabel: "ぼかし" },
  { type: "drop_shadow", label: "ドロップシャドウ", shortLabel: "影" },
  { type: "stroke", label: "枠線", shortLabel: "枠線" },
  { type: "rounded_mask", label: "角丸マスク", shortLabel: "角丸" },
];

function effectLabel(effect: LayerEffectKindDto): string {
  switch (effect.type) {
    case "blur":
      return "ガウスぼかし";
    case "drop_shadow":
      return "ドロップシャドウ";
    case "stroke":
      return "枠線 (ストローク)";
    case "rounded_mask":
      return "角丸マスク";
  }
}

export function LayerTransformEffectsPanel({
  studio,
  layer,
  onSetLayerTransform,
  onAddLayerEffect,
  onRemoveLayerEffect,
}: LayerTransformEffectsPanelProps) {
  const proState = usePhotoProState();
  const [lockAspect, setLockAspect] = useState(true);

  if (!layer) {
    return (
      <div className="px-2.5 py-3 text-[11px] text-[var(--text-muted)]">
        レイヤーを選択すると自由変形とエフェクトを編集できます。
      </div>
    );
  }

  const disabled = layer.locked;
  const transform = resolveEffectiveLayerTransform(layer, proState);
  const effects = resolveEffectiveLayerEffects(layer, proState);

  const commitTransform = (patch: Partial<LayerTransformDto>) => {
    if (disabled) return;
    const next: LayerTransformDto = {
      ...transform,
      ...patch,
    };
    void executeSetLayerTransform(studio, layer, next, onSetLayerTransform);
  };

  const handleAddEffect = (type: LayerEffectKindDto["type"]) => {
    if (disabled) return;
    const created = createDefaultLayerEffect(type);
    void executeAddLayerEffect(studio, layer, created, onAddLayerEffect);
  };

  const handleUpdateEffect = (updated: LayerEffectEntryDto) => {
    if (disabled) return;
    void executeAddLayerEffect(studio, layer, updated, onAddLayerEffect);
  };

  const handleRemoveEffect = (effectId: string) => {
    if (disabled) return;
    void executeRemoveLayerEffect(studio, layer, effectId, onRemoveLayerEffect);
  };

  const scaleXPct = Math.round((transform.scaleX ?? 1) * 100);
  const scaleYPct = Math.round((transform.scaleY ?? 1) * 100);

  return (
    <div data-testid="layer-transform-effects-panel" className="space-y-2.5 px-2.5 py-2">
      {/* Target Layer Header */}
      <div className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
        <span className="truncate font-medium text-[var(--text-primary)]">{layer.name}</span>
        {disabled ? (
          <span className="flex shrink-0 items-center gap-0.5 text-[var(--status-warn)]">
            <Lock className="h-2.5 w-2.5" />
            ロック中
          </span>
        ) : (
          <button
            type="button"
            onClick={() => commitTransform({ ...DEFAULT_LAYER_TRANSFORM })}
            title="自由変形を初期化"
            className="flex shrink-0 items-center gap-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>変形初期化</span>
          </button>
        )}
      </div>

      {/* Position X / Y */}
      <div className="space-y-1.5">
        <div className="text-[10px] font-semibold tracking-[0.02em] text-[var(--text-secondary)]">
          位置・拡大縮小・回転
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
            <span className="text-[var(--text-muted)]">X</span>
            <input
              type="number"
              aria-label="レイヤー移動 X"
              disabled={disabled}
              value={Math.round(transform.offsetX ?? 0)}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                if (Number.isFinite(v)) commitTransform({ offsetX: v });
              }}
              className="w-16 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:opacity-50"
            />
          </label>
          <label className="flex items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
            <span className="text-[var(--text-muted)]">Y</span>
            <input
              type="number"
              aria-label="レイヤー移動 Y"
              disabled={disabled}
              value={Math.round(transform.offsetY ?? 0)}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                if (Number.isFinite(v)) commitTransform({ offsetY: v });
              }}
              className="w-16 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:opacity-50"
            />
          </label>
        </div>

        {/* Scale X / Y + Aspect Lock */}
        <div className="flex items-center gap-1">
          <label className="flex min-w-0 flex-1 items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
            <span className="text-[var(--text-muted)]">幅%</span>
            <input
              type="number"
              aria-label="レイヤー拡大縮小 X"
              min={5}
              max={500}
              disabled={disabled}
              value={scaleXPct}
              onChange={(e) => {
                const pct = Number.parseFloat(e.target.value);
                if (!Number.isFinite(pct)) return;
                const s = Math.max(0.05, Math.min(5, pct / 100));
                commitTransform(lockAspect ? { scaleX: s, scaleY: s } : { scaleX: s });
              }}
              className="w-12 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:opacity-50"
            />
          </label>
          <button
            type="button"
            aria-label="縦横比固定切替"
            aria-pressed={lockAspect}
            title={lockAspect ? "縦横比固定中" : "縦横比の独立編集"}
            onClick={() => setLockAspect((v) => !v)}
            className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border ${
              lockAspect
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            {lockAspect ? <Link2 className="h-3 w-3" /> : <Unlink2 className="h-3 w-3" />}
          </button>
          <label className="flex min-w-0 flex-1 items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
            <span className="text-[var(--text-muted)]">高%</span>
            <input
              type="number"
              aria-label="レイヤー拡大縮小 Y"
              min={5}
              max={500}
              disabled={disabled}
              value={scaleYPct}
              onChange={(e) => {
                const pct = Number.parseFloat(e.target.value);
                if (!Number.isFinite(pct)) return;
                const s = Math.max(0.05, Math.min(5, pct / 100));
                commitTransform(lockAspect ? { scaleX: s, scaleY: s } : { scaleY: s });
              }}
              className="w-12 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:opacity-50"
            />
          </label>
        </div>

        {/* Rotation Slider */}
        <InspectorSlider
          label="回転"
          value={transform.rotationDeg ?? 0}
          min={-180}
          max={180}
          step={1}
          defaultValue={0}
          bipolar
          precision={0}
          unit="°"
          disabled={disabled}
          onChange={(deg) => commitTransform({ rotationDeg: deg })}
        />

        {/* Flip X / Flip Y Toggles */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={disabled}
            aria-pressed={transform.flipX}
            onClick={() => commitTransform({ flipX: !transform.flipX })}
            className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border text-[10px] font-medium disabled:opacity-45 ${
              transform.flipX
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FlipHorizontal2 className="h-3 w-3" />
            <span>左右反転</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            aria-pressed={transform.flipY}
            onClick={() => commitTransform({ flipY: !transform.flipY })}
            className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border text-[10px] font-medium disabled:opacity-45 ${
              transform.flipY
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FlipVertical2 className="h-3 w-3" />
            <span>上下反転</span>
          </button>
        </div>
      </div>

      {/* Layer Effects Stack */}
      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
        <div className="flex items-center justify-between text-[10px]">
          <span className="font-semibold tracking-[0.02em] text-[var(--text-secondary)]">
            レイヤーエフェクト ({effects.length})
          </span>
        </div>

        {/* Add Effect Buttons */}
        <div className="grid grid-cols-2 gap-1">
          {LAYER_EFFECT_CATALOG.map((item) => (
            <button
              key={item.type}
              type="button"
              disabled={disabled}
              data-add-layer-effect={item.type}
              onClick={() => handleAddEffect(item.type)}
              className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45"
            >
              <Plus className="h-2.5 w-2.5" />
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Active Effect Cards */}
        {effects.length === 0 ? (
          <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] px-2 py-1.5 text-center text-[10px] text-[var(--text-muted)]">
            エフェクト未追加
          </div>
        ) : (
          <div className="space-y-1.5">
            {effects.map((entry) => {
              const fx = entry.effect;
              return (
                <div
                  key={entry.id}
                  data-layer-effect-id={entry.id}
                  className="space-y-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5"
                >
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`${effectLabel(fx)} の有効切替`}
                        aria-pressed={entry.enabled}
                        onClick={() => handleUpdateEffect({ ...entry, enabled: !entry.enabled })}
                        className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                      >
                        {entry.enabled ? (
                          <Eye className="h-3 w-3" />
                        ) : (
                          <EyeOff className="h-3 w-3 text-[var(--text-muted)]" />
                        )}
                      </button>
                      <span
                        className={`font-medium ${
                          entry.enabled ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
                        }`}
                      >
                        {effectLabel(fx)}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${effectLabel(fx)} を削除`}
                      onClick={() => handleRemoveEffect(entry.id)}
                      className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] disabled:opacity-35"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>

                  {fx.type === "blur" && (
                    <InspectorSlider
                      label="半径"
                      value={fx.radius ?? 6}
                      min={0}
                      max={64}
                      step={0.5}
                      defaultValue={6}
                      precision={1}
                      unit="px"
                      disabled={disabled || !entry.enabled}
                      onChange={(radius) =>
                        handleUpdateEffect({ ...entry, effect: { type: "blur", radius } })
                      }
                    />
                  )}

                  {fx.type === "drop_shadow" && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 text-[10px]">
                        <label className="flex flex-1 items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5">
                          <span className="text-[var(--text-muted)]">X</span>
                          <input
                            type="number"
                            disabled={disabled || !entry.enabled}
                            value={Math.round(fx.offsetX ?? 8)}
                            onChange={(e) => {
                              const v = Number.parseFloat(e.target.value);
                              if (Number.isFinite(v)) {
                                handleUpdateEffect({
                                  ...entry,
                                  effect: { ...fx, offsetX: v },
                                });
                              }
                            }}
                            className="w-10 bg-transparent text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none"
                          />
                        </label>
                        <label className="flex flex-1 items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5">
                          <span className="text-[var(--text-muted)]">Y</span>
                          <input
                            type="number"
                            disabled={disabled || !entry.enabled}
                            value={Math.round(fx.offsetY ?? 10)}
                            onChange={(e) => {
                              const v = Number.parseFloat(e.target.value);
                              if (Number.isFinite(v)) {
                                handleUpdateEffect({
                                  ...entry,
                                  effect: { ...fx, offsetY: v },
                                });
                              }
                            }}
                            className="w-10 bg-transparent text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none"
                          />
                        </label>
                        <input
                          type="color"
                          aria-label="影の色"
                          disabled={disabled || !entry.enabled}
                          value={fx.colorHex || "#000000"}
                          onChange={(e) =>
                            handleUpdateEffect({
                              ...entry,
                              effect: { ...fx, colorHex: e.target.value },
                            })
                          }
                          className="h-5 w-6 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                        />
                      </div>
                      <InspectorSlider
                        label="ぼかし"
                        value={fx.blurRadius ?? 14}
                        min={0}
                        max={64}
                        step={1}
                        defaultValue={14}
                        precision={0}
                        unit="px"
                        disabled={disabled || !entry.enabled}
                        onChange={(blurRadius) =>
                          handleUpdateEffect({ ...entry, effect: { ...fx, blurRadius } })
                        }
                      />
                      <InspectorSlider
                        label="濃さ"
                        value={Math.round((fx.opacity ?? 0.55) * 100)}
                        min={0}
                        max={100}
                        step={1}
                        defaultValue={55}
                        precision={0}
                        unit="%"
                        disabled={disabled || !entry.enabled}
                        onChange={(pct) =>
                          handleUpdateEffect({ ...entry, effect: { ...fx, opacity: pct / 100 } })
                        }
                      />
                    </div>
                  )}

                  {fx.type === "stroke" && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="text-[var(--text-secondary)]">枠線色</span>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[var(--text-muted)]">
                            {(fx.colorHex || "#e6e8ec").toUpperCase()}
                          </span>
                          <input
                            type="color"
                            aria-label="枠線の色"
                            disabled={disabled || !entry.enabled}
                            value={fx.colorHex || "#e6e8ec"}
                            onChange={(e) =>
                              handleUpdateEffect({
                                ...entry,
                                effect: { ...fx, colorHex: e.target.value },
                              })
                            }
                            className="h-5 w-6 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                          />
                        </div>
                      </div>
                      <InspectorSlider
                        label="太さ"
                        value={fx.width ?? 4}
                        min={1}
                        max={64}
                        step={1}
                        defaultValue={4}
                        precision={0}
                        unit="px"
                        disabled={disabled || !entry.enabled}
                        onChange={(width) =>
                          handleUpdateEffect({ ...entry, effect: { ...fx, width } })
                        }
                      />
                    </div>
                  )}

                  {fx.type === "rounded_mask" && (
                    <InspectorSlider
                      label="角丸半径"
                      value={fx.cornerRadius ?? 24}
                      min={0}
                      max={240}
                      step={2}
                      defaultValue={24}
                      precision={0}
                      unit="px"
                      disabled={disabled || !entry.enabled}
                      onChange={(cornerRadius) =>
                        handleUpdateEffect({
                          ...entry,
                          effect: { type: "rounded_mask", cornerRadius },
                        })
                      }
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
