import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Plus,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import {
  addSmartFilter,
  buildGradientCss,
  duplicateSmartFilter,
  GRADIENT_MAP_PRESETS,
  type GradientMapPresetId,
  type GradientMapStop,
  getGradientMapPreset,
  getSmartFilterMeta,
  moveSmartFilter,
  removeSmartFilter,
  resetSmartFilterEntry,
  SMART_FILTER_CATALOG,
  type SmartFilterEntry,
  type SmartFilterKind,
  type SmartFilterStack,
  setSmartFilterStackBypass,
  toggleSmartFilterEnabled,
  updateSmartFilterEntry,
} from "../photo/smartFilterMath";
import { InspectorSlider } from "./InspectorSlider";

export interface SmartFiltersPanelProps {
  stack: SmartFilterStack;
  onChange: (next: SmartFilterStack) => void;
  layerName?: string;
  disabled?: boolean;
  /** Optional initial state for the "＋フィルター追加" menu (useful for testing/inspection). */
  defaultAddMenuOpen?: boolean;
}

export function SmartFiltersPanel({
  stack,
  onChange,
  layerName,
  disabled = false,
  defaultAddMenuOpen = false,
}: SmartFiltersPanelProps) {
  const [addMenuOpen, setAddMenuOpen] = useState(defaultAddMenuOpen);
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());

  const activeCount = stack.filters.filter((f) => f.enabled).length;

  const toggleCollapsed = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleAddFilter = (kind: SmartFilterKind) => {
    if (disabled) return;
    onChange(addSmartFilter(stack, kind));
    setAddMenuOpen(false);
  };

  const handleToggleBypass = () => {
    if (disabled) return;
    onChange(setSmartFilterStackBypass(stack, !stack.bypass));
  };

  const handleUpdateEntry = (updated: SmartFilterEntry) => {
    if (disabled) return;
    onChange(updateSmartFilterEntry(stack, updated));
  };

  return (
    <section
      data-testid="smart-filters-panel"
      aria-label="スマートフィルター"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* Header Bar: Title + Active Count + Global Bypass + Add Menu Trigger */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <SlidersHorizontal className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold leading-tight">
              <span className="truncate">スマートフィルター</span>
              <span
                data-testid="smart-filters-count"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 text-[9px] font-mono text-[var(--text-secondary)] tabular-nums"
              >
                {activeCount}/{stack.filters.length}
              </span>
            </div>
            {layerName && (
              <div className="truncate text-[9px] text-[var(--text-muted)]">{layerName}</div>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="smart-filters-bypass-toggle"
          aria-pressed={stack.bypass}
          aria-label="スマートフィルター全体バイパス"
          title={
            stack.bypass ? "バイパス解除（フィルター適用を再開）" : "全フィルターを一時バイパス"
          }
          onClick={handleToggleBypass}
          className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:opacity-45 ${
            stack.bypass
              ? "border-[var(--status-warn)] bg-[rgba(224,168,58,0.16)] text-[var(--status-warn)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          {stack.bypass ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
          <span>{stack.bypass ? "バイパス中" : "バイパス"}</span>
        </button>
      </div>

      {/* "+ フィルター追加" Menu Button & Dropdown Catalog */}
      <div className="relative">
        <button
          type="button"
          disabled={disabled}
          data-testid="smart-filters-add-button"
          aria-expanded={addMenuOpen}
          aria-haspopup="menu"
          onClick={() => setAddMenuOpen((open) => !open)}
          className="flex h-[26px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
        >
          <Plus className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span>＋フィルター追加</span>
        </button>

        {addMenuOpen && (
          <div
            role="menu"
            data-testid="smart-filters-add-menu"
            aria-label="追加するスマートフィルターを選択"
            className="mt-1 space-y-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-lg"
          >
            {SMART_FILTER_CATALOG.map((item) => (
              <button
                key={item.kind}
                type="button"
                role="menuitem"
                disabled={disabled}
                data-add-smart-filter={item.kind}
                onClick={() => handleAddFilter(item.kind)}
                className="flex w-full flex-col rounded-[2px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-45"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-primary)]">
                  <span>{item.label}</span>
                  <span className="text-[9px] font-mono text-[var(--text-muted)]">
                    {item.englishLabel}
                  </span>
                </div>
                <span className="text-[9px] text-[var(--text-muted)]">{item.summary}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Bypass Banner */}
      {stack.bypass && stack.filters.length > 0 && (
        <div
          data-testid="smart-filters-bypass-banner"
          className="rounded-[2px] border border-[var(--status-warn)] bg-[rgba(224,168,58,0.1)] px-2 py-1 text-[10px] text-[var(--status-warn)]"
        >
          全体バイパス中：全スマートフィルターを一時的に無効化しています
        </div>
      )}

      {/* Filter Stack Cards */}
      {stack.filters.length === 0 ? (
        <div
          data-testid="smart-filters-empty"
          className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-2.5 py-4 text-center text-[10px] text-[var(--text-muted)]"
        >
          非破壊スマートフィルターが未追加です。上の「＋フィルター追加」から重ねて調整できます。
        </div>
      ) : (
        <div
          data-testid="smart-filters-list"
          className={`space-y-1.5 transition-opacity ${stack.bypass ? "opacity-55" : ""}`}
        >
          {stack.filters.map((entry, index) => {
            const meta = getSmartFilterMeta(entry.kind);
            const isCollapsed = collapsedIds.has(entry.id);
            const isFirst = index === 0;
            const isLast = index === stack.filters.length - 1;
            const controlsDisabled = disabled || stack.bypass || !entry.enabled;

            return (
              <div
                key={entry.id}
                data-smart-filter-card={entry.id}
                data-smart-filter-kind={entry.kind}
                data-smart-filter-enabled={entry.enabled ? "true" : "false"}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
              >
                {/* Card Header */}
                <div className="flex items-center justify-between gap-1 border-b border-[var(--border-subtle)] px-1.5 py-1 text-[10px]">
                  <div className="flex min-w-0 items-center gap-1">
                    {/* Eye toggle (enabled/disabled) */}
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${meta.label} の有効切替`}
                      aria-pressed={entry.enabled}
                      data-smart-filter-toggle={entry.id}
                      onClick={() => onChange(toggleSmartFilterEnabled(stack, entry.id))}
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                    >
                      {entry.enabled ? (
                        <Eye className="h-3 w-3 text-[var(--accent-focus)]" />
                      ) : (
                        <EyeOff className="h-3 w-3 text-[var(--text-muted)]" />
                      )}
                    </button>

                    {/* Collapse toggle + Label */}
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      onClick={() => toggleCollapsed(entry.id)}
                      className="flex min-w-0 items-center gap-1 rounded-[2px] px-0.5 text-left hover:text-[var(--text-primary)]"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                      ) : (
                        <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                      )}
                      <span
                        className={`truncate font-medium ${
                          entry.enabled
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-muted)] line-through"
                        }`}
                      >
                        {meta.label}
                      </span>
                    </button>
                  </div>

                  {/* Card Actions: Move Up / Move Down / Duplicate / Reset / Delete */}
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      disabled={disabled || isFirst}
                      aria-label={`${meta.label} を上へ移動`}
                      title="上へ移動"
                      data-smart-filter-move-up={entry.id}
                      onClick={() => onChange(moveSmartFilter(stack, entry.id, "up"))}
                      className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30"
                    >
                      <ArrowUp className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled || isLast}
                      aria-label={`${meta.label} を下へ移動`}
                      title="下へ移動"
                      data-smart-filter-move-down={entry.id}
                      onClick={() => onChange(moveSmartFilter(stack, entry.id, "down"))}
                      className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30"
                    >
                      <ArrowDown className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${meta.label} を複製`}
                      title="フィルターを複製"
                      data-smart-filter-duplicate={entry.id}
                      onClick={() => onChange(duplicateSmartFilter(stack, entry.id))}
                      className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30"
                    >
                      <Copy className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${meta.label} を初期値へ戻す`}
                      title="パラメータを初期値へ戻す"
                      data-smart-filter-reset={entry.id}
                      onClick={() => onChange(resetSmartFilterEntry(stack, entry.id))}
                      className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${meta.label} を削除`}
                      title="削除"
                      data-smart-filter-delete={entry.id}
                      onClick={() => onChange(removeSmartFilter(stack, entry.id))}
                      className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] disabled:opacity-30"
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>

                {/* Card Body: Filter-specific parameter controls */}
                {!isCollapsed && (
                  <div className="space-y-1.5 px-2 py-1.5">
                    <SmartFilterParameters
                      entry={entry}
                      disabled={controlsDisabled}
                      onChange={handleUpdateEntry}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

interface SmartFilterParametersProps {
  entry: SmartFilterEntry;
  disabled: boolean;
  onChange: (updated: SmartFilterEntry) => void;
}

function SmartFilterParameters({ entry, disabled, onChange }: SmartFilterParametersProps) {
  switch (entry.kind) {
    case "unsharp_mask":
      return (
        <>
          <InspectorSlider
            label="量"
            value={entry.params.amount}
            min={0}
            max={500}
            step={1}
            defaultValue={120}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(amount) => onChange({ ...entry, params: { ...entry.params, amount } })}
          />
          <InspectorSlider
            label="半径"
            value={entry.params.radius}
            min={0.5}
            max={20}
            step={0.1}
            defaultValue={2}
            precision={1}
            unit="px"
            disabled={disabled}
            onChange={(radius) => onChange({ ...entry, params: { ...entry.params, radius } })}
          />
          <InspectorSlider
            label="しきい値"
            value={entry.params.threshold}
            min={0}
            max={255}
            step={1}
            defaultValue={0}
            precision={0}
            disabled={disabled}
            onChange={(threshold) => onChange({ ...entry, params: { ...entry.params, threshold } })}
          />
        </>
      );

    case "denoise":
      return (
        <>
          <InspectorSlider
            label="強さ"
            value={entry.params.strength}
            min={0}
            max={100}
            step={1}
            defaultValue={45}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(strength) => onChange({ ...entry, params: { ...entry.params, strength } })}
          />
          <InspectorSlider
            label="空間半径"
            value={entry.params.spatialRadius}
            min={1}
            max={8}
            step={1}
            defaultValue={2}
            precision={0}
            unit="px"
            disabled={disabled}
            onChange={(spatialRadius) =>
              onChange({ ...entry, params: { ...entry.params, spatialRadius } })
            }
          />
        </>
      );

    case "film_grain":
      return (
        <>
          <InspectorSlider
            label="強さ"
            value={entry.params.amount}
            min={0}
            max={100}
            step={1}
            defaultValue={30}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(amount) => onChange({ ...entry, params: { ...entry.params, amount } })}
          />
          <InspectorSlider
            label="粒サイズ"
            value={entry.params.size}
            min={1}
            max={6}
            step={0.1}
            defaultValue={1.5}
            precision={1}
            unit="px"
            disabled={disabled}
            onChange={(size) => onChange({ ...entry, params: { ...entry.params, size } })}
          />
          <div className="flex items-center justify-between gap-2 pt-0.5 text-[10px]">
            <button
              type="button"
              disabled={disabled}
              aria-pressed={entry.params.monochrome}
              data-film-grain-monochrome={entry.id}
              onClick={() =>
                onChange({
                  ...entry,
                  params: { ...entry.params, monochrome: !entry.params.monochrome },
                })
              }
              className={`flex h-[22px] items-center gap-1.5 rounded-[2px] border px-2 text-[10px] font-medium disabled:opacity-45 ${
                entry.params.monochrome
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <span>モノクロ粒子</span>
            </button>

            <div className="flex items-center gap-1">
              <label className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px]">
                <span className="text-[var(--text-muted)]">シード</span>
                <input
                  type="number"
                  aria-label="フィルム粒子シード"
                  disabled={disabled}
                  value={entry.params.seed}
                  onChange={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    if (Number.isFinite(parsed)) {
                      onChange({ ...entry, params: { ...entry.params, seed: parsed } });
                    }
                  }}
                  className="w-12 bg-transparent text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none disabled:opacity-50"
                />
              </label>
              <button
                type="button"
                disabled={disabled}
                aria-label="シードを変更"
                title="別のシードへ切り替え"
                onClick={() =>
                  onChange({
                    ...entry,
                    params: { ...entry.params, seed: ((entry.params.seed + 7919) % 99991) + 1 },
                  })
                }
                className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45"
              >
                <Shuffle className="h-3 w-3" />
              </button>
            </div>
          </div>
        </>
      );

    case "vignette":
      return (
        <>
          <InspectorSlider
            label="強さ"
            value={entry.params.amount}
            min={-100}
            max={100}
            step={1}
            defaultValue={-45}
            bipolar
            precision={0}
            disabled={disabled}
            onChange={(amount) => onChange({ ...entry, params: { ...entry.params, amount } })}
          />
          <InspectorSlider
            label="中間点"
            value={entry.params.midpoint}
            min={0}
            max={100}
            step={1}
            defaultValue={50}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(midpoint) => onChange({ ...entry, params: { ...entry.params, midpoint } })}
          />
          <InspectorSlider
            label="真円度"
            value={entry.params.roundness}
            min={-100}
            max={100}
            step={1}
            defaultValue={0}
            bipolar
            precision={0}
            disabled={disabled}
            onChange={(roundness) => onChange({ ...entry, params: { ...entry.params, roundness } })}
          />
          <InspectorSlider
            label="ぼかし"
            value={entry.params.feather}
            min={0}
            max={100}
            step={1}
            defaultValue={50}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(feather) => onChange({ ...entry, params: { ...entry.params, feather } })}
          />
          <InspectorSlider
            label="ハイライト保護"
            value={entry.params.highlightProtection}
            min={0}
            max={100}
            step={1}
            defaultValue={25}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(highlightProtection) =>
              onChange({ ...entry, params: { ...entry.params, highlightProtection } })
            }
          />
        </>
      );

    case "gradient_map":
      return <GradientMapControls entry={entry} disabled={disabled} onChange={onChange} />;

    case "motion_blur":
      return (
        <>
          <InspectorSlider
            label="角度"
            value={entry.params.angleDeg}
            min={-180}
            max={180}
            step={1}
            defaultValue={0}
            bipolar
            precision={0}
            unit="°"
            disabled={disabled}
            onChange={(angleDeg) => onChange({ ...entry, params: { ...entry.params, angleDeg } })}
          />
          <InspectorSlider
            label="距離"
            value={entry.params.distance}
            min={0}
            max={100}
            step={1}
            defaultValue={12}
            precision={0}
            unit="px"
            disabled={disabled}
            onChange={(distance) => onChange({ ...entry, params: { ...entry.params, distance } })}
          />
        </>
      );
  }
}

interface GradientMapControlsProps {
  entry: Extract<SmartFilterEntry, { kind: "gradient_map" }>;
  disabled: boolean;
  onChange: (updated: SmartFilterEntry) => void;
}

function GradientMapControls({ entry, disabled, onChange }: GradientMapControlsProps) {
  const { params } = entry;
  const hasMidStop = params.stops.length >= 3;

  const applyPreset = (presetId: GradientMapPresetId) => {
    const preset = getGradientMapPreset(presetId);
    onChange({
      ...entry,
      params: {
        ...params,
        presetId: preset.id,
        stops: preset.stops.map((s) => ({ ...s })),
      },
    });
  };

  const updateStop = (index: number, patch: Partial<GradientMapStop>) => {
    const nextStops = params.stops.map((stop, i) => (i === index ? { ...stop, ...patch } : stop));
    onChange({
      ...entry,
      params: {
        ...params,
        presetId: "custom",
        stops: nextStops,
      },
    });
  };

  const toggleMidStop = () => {
    if (hasMidStop) {
      const nextStops = [params.stops[0], params.stops[params.stops.length - 1]];
      onChange({
        ...entry,
        params: {
          ...params,
          presetId: "custom",
          stops: nextStops,
        },
      });
    } else {
      const first = params.stops[0] ?? { position: 0, colorHex: "#101828" };
      const last = params.stops[params.stops.length - 1] ?? { position: 1, colorHex: "#f5e6cc" };
      onChange({
        ...entry,
        params: {
          ...params,
          presetId: "custom",
          stops: [first, { position: 0.5, colorHex: "#7c6f64" }, last],
        },
      });
    }
  };

  const stopSlots = hasMidStop
    ? [
        { slotKey: "shadow", label: "暗部", index: 0, stop: params.stops[0] },
        { slotKey: "midtone", label: "中間", index: 1, stop: params.stops[1] },
        { slotKey: "highlight", label: "明部", index: 2, stop: params.stops[2] },
      ]
    : [
        { slotKey: "shadow", label: "暗部", index: 0, stop: params.stops[0] },
        { slotKey: "highlight", label: "明部", index: 1, stop: params.stops[1] },
      ];

  return (
    <div className="space-y-2">
      {/* Live Gradient Preview Bar */}
      <div
        data-gradient-map-preview={entry.id}
        className="h-3.5 w-full rounded-[2px] border border-[var(--border-default)]"
        style={{ background: buildGradientCss(params.stops) }}
      />

      {/* 6 Preset Swatches */}
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">プリセット</div>
        <div data-gradient-map-presets={entry.id} className="grid grid-cols-2 gap-1">
          {GRADIENT_MAP_PRESETS.map((preset) => {
            const selected = params.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                data-gradient-preset={preset.id}
                onClick={() => applyPreset(preset.id)}
                className={`flex flex-col gap-1 rounded-[2px] border p-1 text-left transition-colors disabled:opacity-45 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span
                  className="block h-2 w-full rounded-[1px]"
                  style={{ background: buildGradientCss(preset.stops) }}
                />
                <span className="truncate text-[9px] font-medium leading-tight">
                  {preset.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom 2-3 Color Stops */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px]">
          <span className="text-[var(--text-secondary)]">
            カラーストップ ({params.stops.length}色)
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={toggleMidStop}
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45"
          >
            {hasMidStop ? "2色にする" : "中間色を追加"}
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1">
          {stopSlots.map(({ slotKey, label, index, stop }) =>
            stop ? (
              <label
                key={`${entry.id}_stop_${slotKey}`}
                className="flex flex-col gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1 text-[9px]"
              >
                <span className="flex items-center justify-between text-[var(--text-muted)]">
                  <span>{label}</span>
                  <span className="tabular-nums">{Math.round(stop.position * 100)}%</span>
                </span>
                <input
                  type="color"
                  aria-label={`${label} カラー`}
                  disabled={disabled}
                  value={stop.colorHex}
                  onChange={(e) => updateStop(index, { colorHex: e.target.value })}
                  className="h-5 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:opacity-45"
                />
              </label>
            ) : null,
          )}
        </div>
      </div>

      {/* Strength Blend Slider */}
      <InspectorSlider
        label="強さ"
        value={params.strength}
        min={0}
        max={100}
        step={1}
        defaultValue={100}
        precision={0}
        unit="%"
        disabled={disabled}
        onChange={(strength) => onChange({ ...entry, params: { ...params, strength } })}
      />
    </div>
  );
}
