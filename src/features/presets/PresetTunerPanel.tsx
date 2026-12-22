import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileJson,
  Lock,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useState } from "react";
import { BezierCurveEditor } from "./BezierCurveEditor";
import {
  AVAILABLE_EFFECT_KINDS,
  type CreativePreset,
  evaluatePresetWorkspaceCompatibility,
  formatCategoryLabel,
  formatEffectKindLabel,
  formatKeyframePropertyLabel,
  formatMaskShapeLabel,
  formatParameterLabel,
  type PresetColorTemplate,
  type PresetMaskShape,
  type PresetParamValue,
  type PresetWorkspaceMode,
} from "./presetCatalog";
import { presetStoreActions, usePresetLibraryState } from "./presetStore";

export interface PresetTunerPanelProps {
  activeStudioMode?: PresetWorkspaceMode;
  onApplyPreset?: (preset: CreativePreset) => void | Promise<void>;
  className?: string;
}

const MASK_SHAPES: readonly PresetMaskShape[] = [
  "rectangle",
  "rounded_rect",
  "circle",
  "ellipse",
  "linear_gradient_fade",
];

const SUBTITLE_POSITIONS = [
  { value: "top", label: "上部" },
  { value: "center", label: "中央" },
  { value: "bottom", label: "下部" },
] as const;

const SUBTITLE_ANIMATIONS = [
  { value: "none", label: "なし" },
  { value: "fade", label: "フェード" },
  { value: "pop", label: "ポップ" },
  { value: "slide_up", label: "下スライド" },
] as const;

interface CompactRangeFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string | null;
  onChange: (next: number) => void;
}

function CompactRangeField({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: CompactRangeFieldProps) {
  const precision = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  const clampedValue = Math.max(min, Math.min(max, value));
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="truncate text-[var(--text-secondary)]">{label}</span>
        <div className="flex shrink-0 items-center gap-1">
          <input
            type="number"
            aria-label={`${label} 数値`}
            min={min}
            max={max}
            step={step}
            value={Number(clampedValue.toFixed(precision))}
            onChange={(e) => {
              const parsed = Number.parseFloat(e.target.value);
              if (Number.isFinite(parsed)) {
                onChange(Math.max(min, Math.min(max, parsed)));
              }
            }}
            className="w-16 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none"
          />
          {unit && (
            <span className="min-w-[20px] text-[10px] text-[var(--text-muted)]">{unit}</span>
          )}
        </div>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={clampedValue}
        onChange={(e) => {
          const parsed = Number.parseFloat(e.target.value);
          if (Number.isFinite(parsed)) {
            onChange(Math.max(min, Math.min(max, parsed)));
          }
        }}
        className="st-range block w-full"
      />
    </div>
  );
}

export function PresetTunerPanel({
  activeStudioMode,
  onApplyPreset,
  className = "",
}: PresetTunerPanelProps) {
  const storeState = usePresetLibraryState();
  const draft = storeState.draftPreset;
  const isBuiltinSelected = draft.is_builtin;
  const workspaceCompat = evaluatePresetWorkspaceCompatibility(draft, activeStudioMode);

  const [macroNameDraft, setMacroNameDraft] = useState(`${draft.name} カスタム`);
  const [selectedNewEffectKind, setSelectedNewEffectKind] = useState(
    AVAILABLE_EFFECT_KINDS[0].kind,
  );
  const [jsonDrawerOpen, setJsonDrawerOpen] = useState(false);
  const [jsonBuffer, setJsonBuffer] = useState("");
  const [importOverwrite, setImportOverwrite] = useState(false);

  useEffect(() => {
    if (!draft.id) return;
    setMacroNameDraft(draft.is_builtin ? `${draft.name} カスタム` : draft.name);
  }, [draft.id, draft.name, draft.is_builtin]);

  const paramEntries = Object.entries(draft.parameters);

  const effectRows = (() => {
    const counts = new Map<string, number>();
    return draft.effects.map((effect, index) => {
      const seen = (counts.get(effect.kind) ?? 0) + 1;
      counts.set(effect.kind, seen);
      return {
        rowKey: `${effect.kind}#${seen}`,
        effect,
        index,
      };
    });
  })();

  const keyframeRows = (() => {
    const counts = new Map<string, number>();
    return draft.keyframes.map((kf) => {
      const sig = `${kf.property}@${kf.normalized_time}`;
      const seen = (counts.get(sig) ?? 0) + 1;
      counts.set(sig, seen);
      return {
        rowKey: `${sig}#${seen}`,
        kf,
      };
    });
  })();

  const handleParamChange = (key: string, nextValue: PresetParamValue) => {
    presetStoreActions.updateDraftParameter(key, nextValue);
  };

  const handleSaveAsMacro = () => {
    presetStoreActions.saveDraftAsCustomMacro({
      name: macroNameDraft.trim() || `${draft.name} カスタム`,
      category: "macro",
    });
  };

  const handleDuplicate = () => {
    presetStoreActions.duplicatePreset(draft.id);
  };

  const handleDelete = () => {
    presetStoreActions.deletePreset(draft.id);
  };

  const handleExportJson = () => {
    const res = presetStoreActions.exportPresetJson(draft.id);
    if (res.ok) {
      setJsonBuffer(res.value);
      setJsonDrawerOpen(true);
    }
  };

  const handleImportJson = () => {
    if (!jsonBuffer.trim()) return;
    const res = presetStoreActions.importPresetJson(jsonBuffer, { overwrite: importOverwrite });
    if (res.ok) {
      setJsonDrawerOpen(false);
    }
  };

  const handleAddEffect = () => {
    const spec =
      AVAILABLE_EFFECT_KINDS.find((item) => item.kind === selectedNewEffectKind) ??
      AVAILABLE_EFFECT_KINDS[0];
    presetStoreActions.addDraftEffect({
      kind: spec.kind,
      enabled: true,
      intensity: spec.defaultIntensity,
      color_hex: spec.defaultColorHex ?? null,
      secondary: null,
      params: {},
    });
  };

  const handleApplyDraft = () => {
    if (!workspaceCompat.applicable) return;
    presetStoreActions.applyPreset(draft, onApplyPreset);
  };

  return (
    <section
      data-testid="preset-tuner-panel"
      aria-label="パラメータ分解チューナー"
      className={`flex min-h-0 flex-col bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2.5 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h3 className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
              {draft.name}
            </h3>
            <span
              className={`shrink-0 rounded-[2px] border px-1 text-[10px] font-semibold ${
                isBuiltinSelected
                  ? "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {isBuiltinSelected ? "標準" : "独自"}
            </span>
            {storeState.isDraftDirty && (
              <span className="shrink-0 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 text-[10px] text-[var(--tone-amber-fg)]">
                調整中
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
            <span
              data-testid="preset-tuner-category-badge"
              className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] font-medium text-[var(--text-secondary)]"
            >
              {formatCategoryLabel(draft.category)}
            </span>
            {draft.description && (
              <span className="truncate" title={draft.description}>
                {draft.description}
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={!storeState.isDraftDirty}
            aria-label="チューニングをリセット"
            onClick={() => presetStoreActions.resetDraft()}
            className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
          <button
            type="button"
            data-testid="tuner-apply-button"
            data-apply-disabled-reason={workspaceCompat.reasonJa ?? undefined}
            disabled={!workspaceCompat.applicable}
            title={workspaceCompat.reasonJa ?? `${draft.name} を適用`}
            onClick={handleApplyDraft}
            className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Check className="h-3 w-3" />
            <span>適用</span>
          </button>
        </div>
      </div>

      {/* Workspace Applicability Guard Notice */}
      {!workspaceCompat.applicable && workspaceCompat.reasonJa && (
        <div
          data-testid="tuner-workspace-guard-hint"
          className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px] text-[var(--text-secondary)]"
        >
          {workspaceCompat.reasonJa}（パラメータ調整や独自マクロ保存はこのまま行えます）
        </div>
      )}

      {/* Feedback Banner */}
      {(storeState.lastError || storeState.statusMessage) && (
        <div
          role={storeState.lastError ? "alert" : "status"}
          className={`border-b px-2.5 py-1 text-[10px] ${
            storeState.lastError
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--status-ok)]"
          }`}
        >
          {storeState.lastError ?? storeState.statusMessage}
        </div>
      )}

      {/* Scrollable Decomposed Tuner Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2.5 py-2.5">
        {/* 1. Duration (ms) */}
        <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
          <div className="flex items-center justify-between text-[10px]">
            <span className="font-semibold text-[var(--text-secondary)]">尺（デュレーション）</span>
            {draft.duration_ms === null ? (
              <button
                type="button"
                onClick={() => presetStoreActions.updateDraftDuration(500)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                時間指定を追加
              </button>
            ) : (
              <span className="font-timecode text-[10px] text-[var(--text-primary)]">
                {draft.duration_ms} ms
              </span>
            )}
          </div>
          {draft.duration_ms !== null && (
            <CompactRangeField
              label="尺"
              value={draft.duration_ms}
              min={80}
              max={5000}
              step={10}
              unit="ms"
              onChange={(ms) => presetStoreActions.updateDraftDuration(ms)}
            />
          )}
        </div>

        {/* 2. Interactive Cubic Bezier Curve Editor */}
        <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
          <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
            3 次ベジェ曲線（イージング）
          </div>
          <BezierCurveEditor
            curve={draft.curve}
            durationMs={draft.duration_ms}
            onChange={(nextCurve) => presetStoreActions.updateDraftCurve(nextCurve)}
          />
        </div>

        {/* 3. Decomposed Parameters */}
        <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
          <div className="flex items-center justify-between text-[10px]">
            <span className="font-semibold text-[var(--text-secondary)]">
              分解パラメータ ({paramEntries.length})
            </span>
          </div>

          {paramEntries.length === 0 ? (
            <div className="text-[10px] text-[var(--text-muted)]">パラメータなし</div>
          ) : (
            <div className="space-y-2">
              {paramEntries.map(([key, param]) => {
                const label = formatParameterLabel(key);
                if (param.kind === "range") {
                  return (
                    <CompactRangeField
                      key={key}
                      label={label}
                      value={param.value}
                      min={param.min}
                      max={param.max}
                      step={param.step ?? 0.05}
                      unit={param.unit}
                      onChange={(nextVal) => handleParamChange(key, { ...param, value: nextVal })}
                    />
                  );
                }
                if (param.kind === "number") {
                  return (
                    <div key={key} className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="text-[var(--text-secondary)]">{label}</span>
                      <input
                        type="number"
                        aria-label={label}
                        value={param.value}
                        onChange={(e) => {
                          const parsed = Number.parseFloat(e.target.value);
                          if (Number.isFinite(parsed)) {
                            handleParamChange(key, { kind: "number", value: parsed });
                          }
                        }}
                        className="w-20 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-right text-[10px] text-[var(--text-primary)] tabular-nums"
                      />
                    </div>
                  );
                }
                if (param.kind === "color_hex") {
                  return (
                    <div key={key} className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="text-[var(--text-secondary)]">{label}</span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          aria-label={`${label} HEX`}
                          value={param.value}
                          onChange={(e) =>
                            handleParamChange(key, { kind: "color_hex", value: e.target.value })
                          }
                          className="font-timecode w-16 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-primary)]"
                        />
                        <input
                          type="color"
                          aria-label={label}
                          value={/^#[0-9a-fA-F]{6}$/.test(param.value) ? param.value : "#ffffff"}
                          onChange={(e) =>
                            handleParamChange(key, { kind: "color_hex", value: e.target.value })
                          }
                          className="h-5 w-6 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                        />
                      </div>
                    </div>
                  );
                }
                if (param.kind === "bool") {
                  return (
                    <div key={key} className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="text-[var(--text-secondary)]">{label}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={param.value}
                        aria-label={label}
                        onClick={() =>
                          handleParamChange(key, { kind: "bool", value: !param.value })
                        }
                        className={`h-[20px] min-w-[44px] rounded-[2px] border px-1.5 text-[10px] font-medium ${
                          param.value
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                        }`}
                      >
                        {param.value ? "ON" : "OFF"}
                      </button>
                    </div>
                  );
                }
                return (
                  <div key={key} className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="text-[var(--text-secondary)]">{label}</span>
                    {param.options && param.options.length > 0 ? (
                      <select
                        aria-label={label}
                        value={param.value}
                        onChange={(e) =>
                          handleParamChange(key, { ...param, value: e.target.value })
                        }
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                      >
                        {param.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        aria-label={label}
                        value={param.value}
                        onChange={(e) =>
                          handleParamChange(key, { ...param, value: e.target.value })
                        }
                        className="w-28 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 4. Optional Decomposed Templates: Color Grade / Crop Mask / Subtitle Style */}
        {draft.color_grade && (
          <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              色調グレード詳細
            </div>
            {(
              [
                { key: "exposure", label: "露出", min: -3, max: 3, step: 0.05, unit: "EV" },
                { key: "contrast", label: "コントラスト", min: -1, max: 1, step: 0.02 },
                { key: "highlights", label: "ハイライト", min: -1, max: 1, step: 0.02 },
                { key: "shadows", label: "シャドウ", min: -1, max: 1, step: 0.02 },
                { key: "saturation", label: "彩度", min: -1, max: 1, step: 0.02 },
                { key: "temperature", label: "色温度", min: -1, max: 1, step: 0.02 },
                { key: "tint", label: "色かぶり", min: -1, max: 1, step: 0.02 },
              ] as const
            ).map((field) => (
              <CompactRangeField
                key={field.key}
                label={field.label}
                value={draft.color_grade?.[field.key] ?? 0}
                min={field.min}
                max={field.max}
                step={field.step}
                unit={"unit" in field ? field.unit : null}
                onChange={(val) =>
                  presetStoreActions.updateDraftColorGrade({
                    [field.key]: val,
                  } as Partial<PresetColorTemplate>)
                }
              />
            ))}
          </div>
        )}

        {draft.crop_mask && (
          <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              切り抜き・マスク構成
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="text-[var(--text-secondary)]">マスク形状</span>
              <select
                aria-label="マスク形状"
                value={draft.crop_mask.shape}
                onChange={(e) =>
                  presetStoreActions.updateDraftCropMask({
                    shape: e.target.value as PresetMaskShape,
                  })
                }
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
              >
                {MASK_SHAPES.map((shape) => (
                  <option key={shape} value={shape}>
                    {formatMaskShapeLabel(shape)}
                  </option>
                ))}
              </select>
            </div>
            <CompactRangeField
              label="角丸半径"
              value={draft.crop_mask.corner_radius}
              min={0}
              max={0.5}
              step={0.01}
              onChange={(val) => presetStoreActions.updateDraftCropMask({ corner_radius: val })}
            />
            <CompactRangeField
              label="境界フェザー"
              value={draft.crop_mask.feather}
              min={0}
              max={1}
              step={0.01}
              onChange={(val) => presetStoreActions.updateDraftCropMask({ feather: val })}
            />
          </div>
        )}

        {draft.subtitle_style && (
          <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              字幕スタイル構成
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[10px]">
              <label className="space-y-0.5">
                <span className="block text-[10px] text-[var(--text-muted)]">配置</span>
                <select
                  aria-label="字幕配置"
                  value={draft.subtitle_style.position}
                  onChange={(e) =>
                    presetStoreActions.updateDraftSubtitleStyle({
                      position: e.target.value as "top" | "center" | "bottom",
                    })
                  }
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                >
                  {SUBTITLE_POSITIONS.map((pos) => (
                    <option key={pos.value} value={pos.value}>
                      {pos.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-0.5">
                <span className="block text-[10px] text-[var(--text-muted)]">登場アニメ</span>
                <select
                  aria-label="字幕アニメーション"
                  value={draft.subtitle_style.animation}
                  onChange={(e) =>
                    presetStoreActions.updateDraftSubtitleStyle({ animation: e.target.value })
                  }
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                >
                  {SUBTITLE_ANIMATIONS.map((anim) => (
                    <option key={anim.value} value={anim.value}>
                      {anim.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <CompactRangeField
              label="フォントサイズ"
              value={draft.subtitle_style.font_size}
              min={14}
              max={160}
              step={2}
              unit="px"
              onChange={(val) =>
                presetStoreActions.updateDraftSubtitleStyle({ font_size: Math.round(val) })
              }
            />
          </div>
        )}

        {/* 5. Effect Stages List */}
        <div
          data-testid="preset-effects-stack"
          className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
        >
          <div className="flex items-center justify-between text-[10px]">
            <span className="font-semibold text-[var(--text-secondary)]">
              構成エフェクト段 ({draft.effects.length})
            </span>
          </div>

          {draft.effects.length === 0 ? (
            <div className="rounded-[2px] border border-dashed border-[var(--border-default)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]">
              構成エフェクト段なし（下から追加可能）
            </div>
          ) : (
            <div className="space-y-1.5">
              {effectRows.map(({ rowKey, effect, index }) => (
                <div
                  key={rowKey}
                  data-preset-effect-stage={effect.kind}
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
                >
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`${formatEffectKindLabel(effect.kind)} の有効切替`}
                        aria-pressed={effect.enabled}
                        onClick={() =>
                          presetStoreActions.updateDraftEffect(index, { enabled: !effect.enabled })
                        }
                        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        {effect.enabled ? (
                          <Eye className="h-3 w-3" />
                        ) : (
                          <EyeOff className="h-3 w-3 text-[var(--text-muted)]" />
                        )}
                      </button>
                      <span
                        className={`truncate font-medium ${
                          effect.enabled ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
                        }`}
                      >
                        {formatEffectKindLabel(effect.kind)}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`${formatEffectKindLabel(effect.kind)} を削除`}
                      onClick={() => presetStoreActions.removeDraftEffect(index)}
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>

                  <CompactRangeField
                    label="強度"
                    value={effect.intensity}
                    min={0}
                    max={effect.intensity > 1 ? 60 : 1}
                    step={effect.intensity > 1 ? 0.5 : 0.05}
                    onChange={(val) =>
                      presetStoreActions.updateDraftEffect(index, { intensity: val })
                    }
                  />

                  {effect.color_hex && (
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-[var(--text-muted)]">色指定</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
                          {effect.color_hex.toUpperCase()}
                        </span>
                        <input
                          type="color"
                          aria-label={`${formatEffectKindLabel(effect.kind)} の色`}
                          value={
                            /^#[0-9a-fA-F]{6}$/.test(effect.color_hex)
                              ? effect.color_hex
                              : "#ffffff"
                          }
                          onChange={(e) =>
                            presetStoreActions.updateDraftEffect(index, {
                              color_hex: e.target.value,
                            })
                          }
                          className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                        />
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Add New Effect Stage */}
          <div className="flex items-center gap-1 pt-0.5">
            <select
              aria-label="追加するエフェクト段を選択"
              value={selectedNewEffectKind}
              onChange={(e) => setSelectedNewEffectKind(e.target.value)}
              className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
            >
              {AVAILABLE_EFFECT_KINDS.map((item) => (
                <option key={item.kind} value={item.kind}>
                  {item.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="add-effect-stage-button"
              onClick={handleAddEffect}
              className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Plus className="h-3 w-3" />
              <span>段追加</span>
            </button>
          </div>
        </div>

        {/* 6. Keyframes Breakdown Readout */}
        {draft.keyframes.length > 0 && (
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              キーフレーム構成 ({draft.keyframes.length})
            </div>
            <div className="grid grid-cols-3 gap-1 border-b border-[var(--border-subtle)] pb-1 text-[10px] text-[var(--text-muted)]">
              <span>対象プロパティ</span>
              <span className="text-right">正規化時刻</span>
              <span className="text-right">値</span>
            </div>
            <div className="space-y-0.5 text-[10px] tabular-nums">
              {keyframeRows.map(({ rowKey, kf }) => (
                <div key={rowKey} className="grid grid-cols-3 gap-1 text-[var(--text-secondary)]">
                  <span className="truncate">{formatKeyframePropertyLabel(kf.property)}</span>
                  <span className="text-right">{Math.round(kf.normalized_time * 100)}%</span>
                  <span className="text-right text-[var(--text-primary)]">{kf.value}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Footer: Save Custom Macro / Duplicate / Delete (Built-in Protected) / JSON Export-Import */}
      <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
        {/* Save As Custom Macro Row */}
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            aria-label="独自マクロ名"
            placeholder="独自マクロ名を入力"
            value={macroNameDraft}
            onChange={(e) => setMacroNameDraft(e.target.value)}
            className="h-[26px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          <button
            type="button"
            data-testid="save-custom-macro-button"
            onClick={handleSaveAsMacro}
            className="flex h-[26px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
          >
            <Save className="h-3 w-3" />
            <span>独自マクロとして保存</span>
          </button>
        </div>

        {/* Management Action Bar */}
        <div className="flex flex-wrap items-center gap-1">
          {!isBuiltinSelected && (
            <button
              type="button"
              data-testid="update-custom-macro-button"
              onClick={() => presetStoreActions.updateSelectedCustomMacro()}
              className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Save className="h-2.5 w-2.5" />
              <span>上書き保存</span>
            </button>
          )}
          <button
            type="button"
            data-testid="duplicate-preset-button"
            onClick={handleDuplicate}
            className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Copy className="h-2.5 w-2.5" />
            <span>複製</span>
          </button>
          <button
            type="button"
            data-testid="delete-preset-button"
            disabled={isBuiltinSelected}
            title={
              isBuiltinSelected ? "標準プリセットは削除保護されています" : "この独自マクロを削除"
            }
            onClick={handleDelete}
            className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--status-danger)]/60 hover:text-[var(--status-danger)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            {isBuiltinSelected ? (
              <Lock className="h-2.5 w-2.5" />
            ) : (
              <Trash2 className="h-2.5 w-2.5" />
            )}
            <span>{isBuiltinSelected ? "削除保護" : "削除"}</span>
          </button>

          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              data-testid="export-json-button"
              onClick={handleExportJson}
              className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Download className="h-2.5 w-2.5" />
              <span>JSON 書出</span>
            </button>
            <button
              type="button"
              data-testid="toggle-json-import-button"
              onClick={() => setJsonDrawerOpen((v) => !v)}
              className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Upload className="h-2.5 w-2.5" />
              <span>JSON 読込</span>
            </button>
          </div>
        </div>

        {/* Collapsible JSON Exchange Drawer */}
        {jsonDrawerOpen && (
          <div
            data-testid="preset-json-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
          >
            <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
              <span className="flex items-center gap-1 font-medium">
                <FileJson className="h-3 w-3" />
                プリセット JSON 共有 / インポート
              </span>
              <label className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                <input
                  type="checkbox"
                  checked={importOverwrite}
                  onChange={(e) => setImportOverwrite(e.target.checked)}
                />
                <span>既存 ID を上書き</span>
              </label>
            </div>
            <textarea
              aria-label="プリセット JSON データ"
              rows={5}
              value={jsonBuffer}
              onChange={(e) => setJsonBuffer(e.target.value)}
              placeholder='{"id": "macro_my_preset", "name": "...", "category": "macro", ...}'
              className="font-timecode w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setJsonDrawerOpen(false)}
                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                閉じる
              </button>
              <button
                type="button"
                data-testid="confirm-import-json-button"
                onClick={handleImportJson}
                className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)]"
              >
                <Upload className="h-2.5 w-2.5" />
                <span>JSON を読み込む</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
