import { Copy, Download, Eye, EyeOff, Plus, RotateCcw, Trash2, Upload } from "lucide-react";
import { useState } from "react";
import {
  addGradientStop,
  applyCustomGradientPreset,
  applyGradientPreset,
  applyPatternPreset,
  buildGradientPreviewCss,
  buildPatternPreviewCss,
  createDefaultLayerGradientPatternConfig,
  detectActiveGradientPreset,
  detectActivePatternPreset,
  exportCustomGradientsJson,
  GRADIENT_FILL_KINDS,
  GRADIENT_FILL_PRESETS,
  GRADIENT_PATTERN_BLEND_MODES,
  type GradientFillKind,
  type GradientPatternBlendMode,
  type GradientPatternTabMode,
  type GradientPresetId,
  hasActiveGradientFill,
  hasActiveGradientPattern,
  hasActivePatternFill,
  isDefaultGradientPatternConfig,
  type LayerGradientPatternConfig,
  PATTERN_FILL_PRESETS,
  type PatternPresetId,
  removeGradientStop,
  updateGradientStop,
} from "./gradientPatternEngine";
import { gradientPatternActions, useGradientPatternState } from "./gradientPatternStore";

export interface GradientPatternPanelProps {
  config: LayerGradientPatternConfig;
  layerName?: string;
  disabled?: boolean;
  onChange: (next: LayerGradientPatternConfig) => void;
  onReset?: () => void;
}

/**
 * グラデーション塗りつぶし（線形・放射・角度・多色中継点）および
 * 模様パターン塗りつぶし（6種プロシージャル柄）の非破壊オーバーレイパネル。
 * 1280×720 でも崩れない省スペース設計・純日本語表記・単一リセットボタン。
 */
export function GradientPatternPanel({
  config,
  layerName,
  disabled = false,
  onChange,
  onReset,
}: GradientPatternPanelProps) {
  const storeState = useGradientPatternState();
  const [customNameDraft, setCustomNameDraft] = useState("");
  const [customJsonOpen, setCustomJsonOpen] = useState(false);
  const [customJsonText, setCustomJsonText] = useState("");
  const [customFeedback, setCustomFeedback] = useState<{
    readonly tone: "ok" | "warn";
    readonly text: string;
  } | null>(null);

  const { activeTab, gradient, pattern } = config;
  const gradientActive = hasActiveGradientFill(gradient);
  const patternActive = hasActivePatternFill(pattern);
  const anyActive = hasActiveGradientPattern(config);
  const isDefault = isDefaultGradientPatternConfig(config);
  const activeGradientPreset = detectActiveGradientPreset(gradient);
  const activePatternPreset = detectActivePatternPreset(pattern);

  const currentEnabled = activeTab === "gradient" ? gradient.enabled : pattern.enabled;

  const handleSelectTab = (tab: GradientPatternTabMode) => {
    if (disabled || tab === activeTab) return;
    onChange({
      ...config,
      activeTab: tab,
    });
  };

  const handleToggleCurrentEnabled = () => {
    if (disabled) return;
    if (activeTab === "gradient") {
      onChange({
        ...config,
        gradient: {
          ...gradient,
          enabled: !gradient.enabled,
        },
      });
      return;
    }
    onChange({
      ...config,
      pattern: {
        ...pattern,
        enabled: !pattern.enabled,
      },
    });
  };

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(createDefaultLayerGradientPatternConfig());
  };

  const handleGradientPreset = (presetId: GradientPresetId) => {
    if (disabled) return;
    onChange(applyGradientPreset(presetId, config));
  };

  const handlePatternPreset = (presetId: PatternPresetId) => {
    if (disabled) return;
    onChange(applyPatternPreset(presetId, config));
  };

  const handleSaveCustomGradient = () => {
    if (disabled) return;
    const result = gradientPatternActions.saveCustomGradientPreset(customNameDraft, gradient);
    if (!result.ok) {
      setCustomFeedback({ tone: "warn", text: result.error });
      return;
    }
    setCustomNameDraft("");
    setCustomFeedback({
      tone: "ok",
      text: `「${result.preset.name}」を保存しました`,
    });
  };

  const handleExportCustomGradientsJson = () => {
    if (storeState.customPresets.length === 0) {
      setCustomFeedback({ tone: "warn", text: "書き出すカスタムプリセットがありません" });
      return;
    }
    setCustomJsonText(exportCustomGradientsJson(storeState.customPresets));
    setCustomJsonOpen(true);
    setCustomFeedback({
      tone: "ok",
      text: `カスタムプリセット ${storeState.customPresets.length} 件を JSON として書き出しました`,
    });
  };

  const handleCopyCustomGradientsJson = async () => {
    if (!customJsonText.trim()) {
      setCustomFeedback({ tone: "warn", text: "コピーする JSON がありません" });
      return;
    }
    try {
      await navigator.clipboard.writeText(customJsonText);
      setCustomFeedback({ tone: "ok", text: "JSON をクリップボードへコピーしました" });
    } catch {
      setCustomFeedback({ tone: "ok", text: "入力欄の JSON を選択してコピーしてください" });
    }
  };

  const handleImportCustomGradientsJson = () => {
    const result = gradientPatternActions.importCustomGradientPresets(customJsonText);
    if (!result.ok) {
      setCustomFeedback({ tone: "warn", text: result.error });
      return;
    }
    setCustomFeedback({
      tone: result.addedCount > 0 ? "ok" : "warn",
      text: `追加 ${result.addedCount} 件 / 重複スキップ ${result.skippedDuplicateCount} 件 / 無効 ${result.invalidCount} 件`,
    });
  };

  const updateGradient = (patch: Partial<typeof gradient>) => {
    if (disabled) return;
    onChange({
      ...config,
      activeTab: "gradient",
      gradient: {
        ...gradient,
        enabled: true,
        ...patch,
      },
    });
  };

  const updatePattern = (patch: Partial<typeof pattern>) => {
    if (disabled) return;
    onChange({
      ...config,
      activeTab: "pattern",
      pattern: {
        ...pattern,
        enabled: true,
        ...patch,
      },
    });
  };

  return (
    <section
      data-testid="gradient-pattern-panel"
      aria-label="グラデーション・模様塗りつぶし"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* ヘッダー行：対象レイヤー・状態・有効切替・単一リセット */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold leading-tight">
            <span className="truncate whitespace-nowrap">塗りつぶし合成</span>
            {anyActive && (
              <span
                data-testid="gradient-pattern-active-badge"
                className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1 text-[9px] text-[var(--text-primary)]"
              >
                適用中
              </span>
            )}
          </div>
          {layerName && (
            <div className="truncate text-[9px] text-[var(--text-muted)]">{layerName}</div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="gradient-pattern-enabled-toggle"
            aria-pressed={currentEnabled}
            aria-label={
              activeTab === "gradient" ? "グラデーション塗りの有効切替" : "模様パターンの有効切替"
            }
            onClick={handleToggleCurrentEnabled}
            className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:opacity-45 ${
              currentEnabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {currentEnabled ? (
              <Eye className="h-3 w-3 shrink-0" />
            ) : (
              <EyeOff className="h-3 w-3 shrink-0" />
            )}
            <span>{currentEnabled ? "有効" : "無効"}</span>
          </button>

          <button
            type="button"
            disabled={disabled || isDefault}
            data-testid="gradient-pattern-reset-btn"
            aria-label="グラデーション・模様塗りつぶしをリセット"
            title="グラデーションと模様パターンを初期状態へ戻す"
            onClick={handleReset}
            className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {/* タブ切替：グラデーション / 模様パターン */}
      <div
        role="tablist"
        aria-label="塗りつぶし種別"
        className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "gradient"}
          disabled={disabled}
          data-testid="gradient-pattern-tab-gradient"
          onClick={() => handleSelectTab("gradient")}
          className={`flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium transition-colors disabled:opacity-45 ${
            activeTab === "gradient"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <span>グラデーション</span>
          {gradientActive && (
            <span
              aria-hidden="true"
              className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
            />
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "pattern"}
          disabled={disabled}
          data-testid="gradient-pattern-tab-pattern"
          onClick={() => handleSelectTab("pattern")}
          className={`flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium transition-colors disabled:opacity-45 ${
            activeTab === "pattern"
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <span>模様パターン</span>
          {patternActive && (
            <span
              aria-hidden="true"
              className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
            />
          )}
        </button>
      </div>

      {activeTab === "gradient" ? (
        <div data-testid="gradient-editor-body" className="space-y-2">
          {/* 定番グラデーションプリセット（6種） */}
          <div className="space-y-1">
            <div className="text-[10px] text-[var(--text-secondary)]">定番プリセット</div>
            <div className="grid grid-cols-2 gap-1">
              {GRADIENT_FILL_PRESETS.map((preset) => {
                const selected = activeGradientPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={disabled}
                    data-testid={`gradient-preset-${preset.id}`}
                    aria-pressed={selected}
                    title={preset.description}
                    onClick={() => handleGradientPreset(preset.id)}
                    className={`flex h-[26px] min-w-0 items-center gap-1.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:opacity-45 ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-3.5 w-5 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                      style={{ backgroundImage: buildGradientPreviewCss(preset.spec) }}
                    />
                    <span className="truncate">{preset.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* カスタムグラデーション保存・適用・削除・JSON 共有 */}
          <div
            data-testid="gradient-custom-presets-section"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                カスタムプリセット（{storeState.customPresets.length} 件）
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="gradient-custom-json-toggle"
                  aria-expanded={customJsonOpen}
                  onClick={() => setCustomJsonOpen((prev) => !prev)}
                  className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  JSON 共有
                </button>
                <button
                  type="button"
                  data-testid="gradient-custom-export-btn"
                  onClick={handleExportCustomGradientsJson}
                  className="flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>書出</span>
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1">
              <input
                type="text"
                disabled={disabled}
                aria-label="カスタムグラデーション名"
                data-testid="gradient-custom-name-input"
                value={customNameDraft}
                onChange={(event) => setCustomNameDraft(event.target.value)}
                placeholder="例: 夕暮れブランド帯"
                maxLength={40}
                className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:opacity-45"
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="gradient-custom-save-btn"
                onClick={handleSaveCustomGradient}
                className="flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:brightness-110 disabled:opacity-45"
              >
                <Plus className="h-2.5 w-2.5" />
                <span>保存</span>
              </button>
            </div>

            {customFeedback && (
              <div
                data-testid="gradient-custom-feedback"
                className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                  customFeedback.tone === "ok"
                    ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                }`}
              >
                {customFeedback.text}
              </div>
            )}

            {storeState.customPresets.length > 0 && (
              <div data-testid="gradient-custom-list" className="grid grid-cols-1 gap-1">
                {storeState.customPresets.map((preset) => (
                  <div
                    key={preset.id}
                    data-testid="gradient-custom-item"
                    className="flex min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1"
                  >
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="gradient-custom-apply-btn"
                      onClick={() => onChange(applyCustomGradientPreset(preset, config))}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left disabled:opacity-45"
                    >
                      <span
                        aria-hidden="true"
                        className="h-3.5 w-6 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                        style={{ backgroundImage: buildGradientPreviewCss(preset.spec) }}
                      />
                      <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                        {preset.name}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="gradient-custom-delete-btn"
                      aria-label={`${preset.name}を削除`}
                      title="カスタムプリセットを削除"
                      onClick={() => {
                        gradientPatternActions.deleteCustomGradientPreset(preset.id);
                        setCustomFeedback({
                          tone: "ok",
                          text: `「${preset.name}」を削除しました`,
                        });
                      }}
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {customJsonOpen && (
              <div data-testid="gradient-custom-json-panel" className="space-y-1">
                <textarea
                  aria-label="カスタムグラデーション JSON"
                  data-testid="gradient-custom-json-textarea"
                  rows={4}
                  value={customJsonText}
                  onChange={(event) => setCustomJsonText(event.target.value)}
                  placeholder='{"version": 1, "presets": [...]}'
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <div className="flex items-center justify-end gap-1">
                  <button
                    type="button"
                    data-testid="gradient-custom-copy-btn"
                    onClick={() => void handleCopyCustomGradientsJson()}
                    className="flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Copy className="h-2.5 w-2.5" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    data-testid="gradient-custom-import-btn"
                    onClick={handleImportCustomGradientsJson}
                    className="flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:brightness-110"
                  >
                    <Upload className="h-2.5 w-2.5" />
                    <span>JSON を読み込む</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 形状選択：線形 / 放射 / 角度 */}
          <div className="space-y-1">
            <div className="text-[10px] text-[var(--text-secondary)]">グラデーション形状</div>
            <fieldset
              aria-label="グラデーション形状"
              className="m-0 grid grid-cols-3 gap-1 border-0 p-0"
            >
              {GRADIENT_FILL_KINDS.map((item) => {
                const selected = gradient.kind === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={disabled}
                    data-testid={`gradient-kind-${item.id}`}
                    aria-pressed={selected}
                    onClick={() => updateGradient({ kind: item.id as GradientFillKind })}
                    className={`h-[22px] whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:opacity-45 ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </fieldset>
          </div>

          {/* ライブプレビューバー */}
          <div
            data-testid="gradient-preview-bar"
            className="h-5 w-full rounded-[2px] border border-[var(--border-default)]"
            style={{
              backgroundImage: buildGradientPreviewCss(gradient),
              opacity: gradient.enabled ? 1 : 0.45,
            }}
          />

          {/* 角度・拡大率・不透明度・中心位置・描画モード・反転 */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <label className="grid grid-cols-[54px_minmax(0,1fr)_36px] items-center gap-1.5 text-[10px]">
              <span className="truncate text-[var(--text-secondary)]">角度</span>
              <input
                type="range"
                min={0}
                max={360}
                step={1}
                disabled={disabled}
                value={gradient.angleDeg}
                aria-label="グラデーション角度"
                data-testid="gradient-angle-slider"
                onChange={(e) => updateGradient({ angleDeg: Number(e.target.value) })}
                className="st-range h-3 w-full"
              />
              <span className="text-right font-mono text-[10px] tabular-nums">
                {gradient.angleDeg}°
              </span>
            </label>

            <label className="grid grid-cols-[54px_minmax(0,1fr)_36px] items-center gap-1.5 text-[10px]">
              <span className="truncate text-[var(--text-secondary)]">拡大率</span>
              <input
                type="range"
                min={20}
                max={300}
                step={5}
                disabled={disabled}
                value={gradient.scalePercent}
                aria-label="グラデーション拡大率"
                data-testid="gradient-scale-slider"
                onChange={(e) => updateGradient({ scalePercent: Number(e.target.value) })}
                className="st-range h-3 w-full"
              />
              <span className="text-right font-mono text-[10px] tabular-nums">
                {gradient.scalePercent}%
              </span>
            </label>

            <label className="grid grid-cols-[54px_minmax(0,1fr)_36px] items-center gap-1.5 text-[10px]">
              <span className="truncate text-[var(--text-secondary)]">不透明度</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                disabled={disabled}
                value={Math.round(gradient.opacity * 100)}
                aria-label="グラデーション不透明度"
                data-testid="gradient-opacity-slider"
                onChange={(e) => updateGradient({ opacity: Number(e.target.value) / 100 })}
                className="st-range h-3 w-full"
              />
              <span className="text-right font-mono text-[10px] tabular-nums">
                {Math.round(gradient.opacity * 100)}%
              </span>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="grid grid-cols-[34px_minmax(0,1fr)_28px] items-center gap-1 text-[10px]">
                <span className="truncate text-[var(--text-secondary)]">中心X</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  disabled={disabled}
                  value={Math.round(gradient.centerX * 100)}
                  aria-label="グラデーション中心X"
                  data-testid="gradient-center-x-slider"
                  onChange={(e) => updateGradient({ centerX: Number(e.target.value) / 100 })}
                  className="st-range h-3 w-full"
                />
                <span className="text-right font-mono text-[9px] tabular-nums">
                  {Math.round(gradient.centerX * 100)}
                </span>
              </label>

              <label className="grid grid-cols-[34px_minmax(0,1fr)_28px] items-center gap-1 text-[10px]">
                <span className="truncate text-[var(--text-secondary)]">中心Y</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  disabled={disabled}
                  value={Math.round(gradient.centerY * 100)}
                  aria-label="グラデーション中心Y"
                  data-testid="gradient-center-y-slider"
                  onChange={(e) => updateGradient({ centerY: Number(e.target.value) / 100 })}
                  className="st-range h-3 w-full"
                />
                <span className="text-right font-mono text-[9px] tabular-nums">
                  {Math.round(gradient.centerY * 100)}
                </span>
              </label>
            </div>

            <div className="flex items-center justify-between gap-1.5 pt-0.5">
              <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[10px]">
                <span className="shrink-0 whitespace-nowrap text-[var(--text-secondary)]">
                  描画モード
                </span>
                <select
                  disabled={disabled}
                  value={gradient.blendMode}
                  aria-label="グラデーション描画モード"
                  data-testid="gradient-blend-mode-select"
                  onChange={(e) =>
                    updateGradient({ blendMode: e.target.value as GradientPatternBlendMode })
                  }
                  className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-primary)]"
                >
                  {GRADIENT_PATTERN_BLEND_MODES.map((mode) => (
                    <option key={mode.id} value={mode.id}>
                      {mode.label}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                disabled={disabled}
                data-testid="gradient-reverse-toggle"
                aria-pressed={gradient.reverse}
                onClick={() => updateGradient({ reverse: !gradient.reverse })}
                className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:opacity-45 ${
                  gradient.reverse
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                反転
              </button>
            </div>
          </div>

          {/* 色の中継点エディタ（2〜5色） */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                色の中継点（{gradient.stops.length}/5）
              </span>
              <button
                type="button"
                disabled={disabled || gradient.stops.length >= 5}
                data-testid="gradient-add-stop-btn"
                onClick={() =>
                  onChange({
                    ...config,
                    activeTab: "gradient",
                    gradient: addGradientStop(gradient),
                  })
                }
                className="flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Plus className="h-2.5 w-2.5 shrink-0" />
                <span>中継点を追加</span>
              </button>
            </div>

            <div className="space-y-1">
              {(() => {
                const seenKeys = new Map<string, number>();
                return gradient.stops.map((stop, idx) => {
                  const baseKey = `${Math.round(stop.offset * 1000)}-${stop.color}`;
                  const dupCount = seenKeys.get(baseKey) ?? 0;
                  seenKeys.set(baseKey, dupCount + 1);
                  const rowKey = dupCount === 0 ? baseKey : `${baseKey}-${dupCount}`;
                  return (
                    <div
                      key={rowKey}
                      data-testid={`gradient-stop-row-${idx}`}
                      className="grid grid-cols-[22px_minmax(0,1fr)_32px_20px] items-center gap-1 text-[10px]"
                    >
                      <input
                        type="color"
                        disabled={disabled}
                        value={stop.color}
                        aria-label={`中継点${idx + 1}の色`}
                        data-testid={`gradient-stop-color-${idx}`}
                        onChange={(e) =>
                          onChange({
                            ...config,
                            activeTab: "gradient",
                            gradient: updateGradientStop(gradient, idx, { color: e.target.value }),
                          })
                        }
                        className="h-5 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                      />
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        disabled={disabled}
                        value={Math.round(stop.offset * 100)}
                        aria-label={`中継点${idx + 1}の位置`}
                        data-testid={`gradient-stop-offset-${idx}`}
                        onChange={(e) =>
                          onChange({
                            ...config,
                            activeTab: "gradient",
                            gradient: updateGradientStop(gradient, idx, {
                              offset: Number(e.target.value) / 100,
                            }),
                          })
                        }
                        className="st-range h-3 w-full"
                      />
                      <span className="text-right font-mono text-[9px] tabular-nums">
                        {Math.round(stop.offset * 100)}%
                      </span>
                      <button
                        type="button"
                        disabled={disabled || gradient.stops.length <= 2}
                        data-testid={`gradient-stop-remove-${idx}`}
                        aria-label={`中継点${idx + 1}を削除`}
                        title="この中継点を削除"
                        onClick={() =>
                          onChange({
                            ...config,
                            activeTab: "gradient",
                            gradient: removeGradientStop(gradient, idx),
                          })
                        }
                        className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        </div>
      ) : (
        <div data-testid="pattern-editor-body" className="space-y-2">
          {/* 模様パターンプリセット（6種） */}
          <div className="space-y-1">
            <div className="text-[10px] text-[var(--text-secondary)]">模様プリセット</div>
            <div className="grid grid-cols-2 gap-1">
              {PATTERN_FILL_PRESETS.map((preset) => {
                const selected = activePatternPreset === preset.id;
                const swatchCss = buildPatternPreviewCss(preset.spec);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={disabled}
                    data-testid={`pattern-preset-${preset.id}`}
                    aria-pressed={selected}
                    title={preset.description}
                    onClick={() => handlePatternPreset(preset.id)}
                    className={`flex h-[26px] min-w-0 items-center gap-1.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:opacity-45 ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-3.5 w-5 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                      style={swatchCss}
                    />
                    <span className="truncate">{preset.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 柄の細かさ・角度・不透明度・描画モード・色設定 */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <label className="grid grid-cols-[62px_minmax(0,1fr)_36px] items-center gap-1.5 text-[10px]">
              <span className="truncate text-[var(--text-secondary)]">柄の細かさ</span>
              <input
                type="range"
                min={6}
                max={96}
                step={2}
                disabled={disabled}
                value={pattern.scalePx}
                aria-label="模様の細かさ"
                data-testid="pattern-scale-slider"
                onChange={(e) => updatePattern({ scalePx: Number(e.target.value) })}
                className="st-range h-3 w-full"
              />
              <span className="text-right font-mono text-[10px] tabular-nums">
                {pattern.scalePx}px
              </span>
            </label>

            <label className="grid grid-cols-[62px_minmax(0,1fr)_36px] items-center gap-1.5 text-[10px]">
              <span className="truncate text-[var(--text-secondary)]">角度</span>
              <input
                type="range"
                min={-180}
                max={180}
                step={5}
                disabled={disabled}
                value={pattern.angleDeg}
                aria-label="模様の角度"
                data-testid="pattern-angle-slider"
                onChange={(e) => updatePattern({ angleDeg: Number(e.target.value) })}
                className="st-range h-3 w-full"
              />
              <span className="text-right font-mono text-[10px] tabular-nums">
                {pattern.angleDeg}°
              </span>
            </label>

            <label className="grid grid-cols-[62px_minmax(0,1fr)_36px] items-center gap-1.5 text-[10px]">
              <span className="truncate text-[var(--text-secondary)]">不透明度</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                disabled={disabled}
                value={Math.round(pattern.opacity * 100)}
                aria-label="模様の不透明度"
                data-testid="pattern-opacity-slider"
                onChange={(e) => updatePattern({ opacity: Number(e.target.value) / 100 })}
                className="st-range h-3 w-full"
              />
              <span className="text-right font-mono text-[10px] tabular-nums">
                {Math.round(pattern.opacity * 100)}%
              </span>
            </label>

            <label className="flex items-center gap-1.5 pt-0.5 text-[10px]">
              <span className="shrink-0 whitespace-nowrap text-[var(--text-secondary)]">
                描画モード
              </span>
              <select
                disabled={disabled}
                value={pattern.blendMode}
                aria-label="模様の描画モード"
                data-testid="pattern-blend-mode-select"
                onChange={(e) =>
                  updatePattern({ blendMode: e.target.value as GradientPatternBlendMode })
                }
                className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-primary)]"
              >
                {GRADIENT_PATTERN_BLEND_MODES.map((mode) => (
                  <option key={mode.id} value={mode.id}>
                    {mode.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <label className="flex items-center gap-1 text-[10px]">
                <span className="whitespace-nowrap text-[var(--text-secondary)]">模様色</span>
                <input
                  type="color"
                  disabled={disabled}
                  value={pattern.foregroundColor}
                  aria-label="模様の前景色"
                  data-testid="pattern-fg-color"
                  onChange={(e) => updatePattern({ foregroundColor: e.target.value })}
                  className="h-5 w-6 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                />
              </label>

              <div className="flex items-center gap-1 text-[10px]">
                <span className="whitespace-nowrap text-[var(--text-secondary)]">背景</span>
                <input
                  type="color"
                  disabled={disabled || pattern.backgroundColor === null}
                  value={pattern.backgroundColor ?? "#0f172a"}
                  aria-label="模様の背景色"
                  data-testid="pattern-bg-color"
                  onChange={(e) => updatePattern({ backgroundColor: e.target.value })}
                  className="h-5 w-6 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:opacity-40"
                />
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="pattern-bg-transparent-toggle"
                  aria-pressed={pattern.backgroundColor === null}
                  onClick={() =>
                    updatePattern({
                      backgroundColor: pattern.backgroundColor === null ? "#0f172a" : null,
                    })
                  }
                  className={`h-[20px] whitespace-nowrap rounded-[2px] border px-1.5 text-[9px] font-medium transition-colors disabled:opacity-45 ${
                    pattern.backgroundColor === null
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  透過
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
