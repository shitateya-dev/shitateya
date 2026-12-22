import { Film, RotateCcw, Sparkles } from "lucide-react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  buildFilmLookPresetSpec,
  DEFAULT_FILM_LOOK_SPEC,
  FILM_GRAIN_SIZE_OPTIONS,
  FILM_LOOK_PRESETS,
  type FilmGrainSize,
  type FilmLookPresetId,
  type FilmLookSpec,
  isFilmLookDefault,
  MAX_BLOOM_RADIUS,
  MAX_HALATION_HUE_SHIFT,
  MAX_HALATION_SPREAD,
  MAX_HALATION_THRESHOLD,
  MAX_SHADOW_FADE,
  MIN_BLOOM_RADIUS,
  MIN_HALATION_HUE_SHIFT,
  MIN_HALATION_SPREAD,
  MIN_HALATION_THRESHOLD,
} from "./filmLookEngine";

export interface FilmLookPanelProps {
  readonly spec: FilmLookSpec;
  readonly disabled?: boolean;
  readonly nodeBypassed?: boolean;
  readonly onChange: (next: FilmLookSpec) => void;
  readonly onApplyPreset?: (presetId: FilmLookPresetId) => void;
  readonly onReset: () => void;
}

export function FilmLookPanel({
  spec,
  disabled = false,
  nodeBypassed = false,
  onChange,
  onApplyPreset,
  onReset,
}: FilmLookPanelProps) {
  const isDefault = isFilmLookDefault(spec);

  const patchSlider = (patch: Partial<FilmLookSpec>) => {
    onChange({
      ...spec,
      ...patch,
      enabled: true,
      presetId: null,
    });
  };

  const handleToggleEnabled = (enabled: boolean) => {
    onChange({
      ...spec,
      enabled,
    });
  };

  const handlePresetClick = (presetId: FilmLookPresetId) => {
    if (onApplyPreset) {
      onApplyPreset(presetId);
      return;
    }
    onChange(buildFilmLookPresetSpec(presetId));
  };

  const handleGrainSizeSelect = (grainSize: FilmGrainSize) => {
    onChange({
      ...spec,
      enabled: true,
      presetId: null,
      grainSize,
      grainAmount: spec.grainAmount > 0.004 ? spec.grainAmount : 0.25,
    });
  };

  return (
    <div
      data-testid="film-look-panel"
      className={`space-y-2 text-[10px] text-[var(--text-primary)]`}
    >
      {/* Top Bar: Enable Toggle + Reset Button */}
      <div className="flex items-center justify-between gap-1.5">
        <label
          className={`flex items-center gap-1.5 select-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
        >
          <input
            type="checkbox"
            data-testid="film-look-enabled-toggle"
            checked={spec.enabled}
            disabled={disabled}
            onChange={(e) => handleToggleEnabled(e.target.checked)}
            className="h-3.5 w-3.5 rounded-[2px] accent-[var(--accent-focus)]"
          />
          <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-primary)]">
            {spec.enabled ? "有効" : "無効"}
          </span>
        </label>

        <button
          type="button"
          data-testid="film-look-reset-btn"
          disabled={disabled || isDefault}
          onClick={onReset}
          title="フィルムルック・ハレーションの設定を初期状態へ戻す"
          className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>リセット</span>
        </button>
      </div>

      {nodeBypassed && spec.enabled && (
        <div
          data-testid="film-look-node-bypass-notice"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          カラーノード「LUT・フィルム表現」がバイパス中のため出力が停止しています
        </div>
      )}

      {/* 6 Curated Cinema Film Presets */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span>シネマプリセット</span>
        </div>
        <div data-testid="film-look-presets" className="grid grid-cols-2 gap-1">
          {FILM_LOOK_PRESETS.map((preset) => {
            const active = spec.enabled && spec.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`film-look-preset-${preset.id}`}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => handlePresetClick(preset.id)}
                title={preset.description}
                className={`flex min-h-[30px] flex-col items-stretch justify-center gap-1 rounded-[2px] border px-1.5 py-1 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="block h-[3px] w-full rounded-[1px]"
                  style={{
                    background: `linear-gradient(to right, ${preset.swatchColors[0]} 0%, ${preset.swatchColors[1]} 52%, ${preset.swatchColors[2]} 100%)`,
                  }}
                />
                <span className="block whitespace-nowrap text-center text-[10px] font-medium leading-tight">
                  {preset.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Halation Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">ハレーション</div>
        <PrecisionSlider
          label="強さ"
          value={Math.round(spec.halationStrength * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ halationStrength: pct / 100 })}
        />
        <PrecisionSlider
          label="しきい値"
          value={Math.round(spec.halationThreshold * 100)}
          min={Math.round(MIN_HALATION_THRESHOLD * 100)}
          max={Math.round(MAX_HALATION_THRESHOLD * 100)}
          step={1}
          defaultValue={Math.round(DEFAULT_FILM_LOOK_SPEC.halationThreshold * 100)}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ halationThreshold: pct / 100 })}
        />
        <PrecisionSlider
          label="広がり"
          value={Math.round(spec.halationSpread * 100)}
          min={Math.round(MIN_HALATION_SPREAD * 100)}
          max={Math.round(MAX_HALATION_SPREAD * 100)}
          step={1}
          defaultValue={Math.round(DEFAULT_FILM_LOOK_SPEC.halationSpread * 100)}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ halationSpread: pct / 100 })}
        />
        <PrecisionSlider
          label="赤橙色み"
          value={Math.round(spec.halationHueShift)}
          min={MIN_HALATION_HUE_SHIFT}
          max={MAX_HALATION_HUE_SHIFT}
          step={1}
          defaultValue={0}
          bipolar
          precision={0}
          disabled={disabled}
          onChange={(halationHueShift) => patchSlider({ halationHueShift })}
        />
      </div>

      {/* Optical Bloom / Mist Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">ブルーム拡散</div>
        <PrecisionSlider
          label="強さ"
          value={Math.round(spec.bloomStrength * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ bloomStrength: pct / 100 })}
        />
        <PrecisionSlider
          label="半径"
          value={Math.round(spec.bloomRadius * 100)}
          min={Math.round(MIN_BLOOM_RADIUS * 100)}
          max={Math.round(MAX_BLOOM_RADIUS * 100)}
          step={1}
          defaultValue={Math.round(DEFAULT_FILM_LOOK_SPEC.bloomRadius * 100)}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ bloomRadius: pct / 100 })}
        />
      </div>

      {/* Film Grain Size & Amount */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Film className="h-2.5 w-2.5 shrink-0" />
          <span>フィルム粒子</span>
        </div>
        <div data-testid="film-look-grain-size-selector" className="grid grid-cols-3 gap-1">
          {FILM_GRAIN_SIZE_OPTIONS.map((option) => {
            const active = spec.grainSize === option.id;
            return (
              <button
                key={option.id}
                type="button"
                data-testid={`film-look-grain-size-${option.id}`}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => handleGrainSizeSelect(option.id)}
                className={`h-[22px] whitespace-nowrap rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        <PrecisionSlider
          label="粒子量"
          value={Math.round(spec.grainAmount * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ grainAmount: pct / 100 })}
        />
      </div>

      {/* Print Finish: Warmth, Shadow Fade, Vignette */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">プリント仕上げ</div>
        <PrecisionSlider
          label="暖かみ"
          value={Math.round(spec.warmth * 100)}
          min={-100}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          bipolar
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ warmth: pct / 100 })}
        />
        <PrecisionSlider
          label="シャドウ持ち上げ"
          value={Math.round(spec.shadowFade * 100)}
          min={0}
          max={Math.round(MAX_SHADOW_FADE * 100)}
          step={1}
          defaultValue={0}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ shadowFade: pct / 100 })}
        />
        <PrecisionSlider
          label="周辺減光"
          value={Math.round(spec.vignette * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ vignette: pct / 100 })}
        />
      </div>
    </div>
  );
}
