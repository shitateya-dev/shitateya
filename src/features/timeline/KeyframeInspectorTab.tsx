import { Crosshair, Diamond, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { KEYFRAME_PROPERTIES } from "../../app/studioTypes";
import { formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  EasingKindDto,
  KeyframePropertyDto,
  KeyframeSpecDto,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";
import { KeyframeGraphEditor } from "./KeyframeGraphEditor";
import {
  areEasingKindsEqual,
  bezierHandlesToEasingKind,
  type CustomEasingPreset,
  clampKeyframePropertyValue,
  clampKeyframeTimeMs,
  customEasingPresetActions,
  detectKeyframePresetId,
  evaluateClipBlurRadiusAtPlayhead,
  getKeyframePropertyColor,
  getKeyframePropertyMeta,
  getSplinePresetById,
  isHoldEasing,
  type KeyframeBezierHandles,
  type KeyframeSeriesTransformResult,
  keyframeCurveStoreActions,
  keyframeSeriesClipboardActions,
  pasteKeyframeSeriesToProperty,
  reverseKeyframeSeries,
  SPLINE_CURVE_PRESETS,
  type SplinePresetId,
  scaleKeyframeSeriesTime,
  shiftKeyframeSeriesTime,
  useClipKeyframeHandles,
  useCustomEasingPresets,
  useKeyframeSeriesClipboard,
} from "./keyframeCurveMath";

export interface KeyframeInspectorTabProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
  initialProperty?: KeyframePropertyDto;
  requestedProperty?: KeyframePropertyDto | null;
  onRequestedPropertyHandled?: () => void;
}

function readClipPropertyValue(
  clip: TimelineClipDto_Serialize,
  property: KeyframePropertyDto,
  playheadMs: number,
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
    case "blur_radius":
      return evaluateClipBlurRadiusAtPlayhead(clip, playheadMs);
  }
}

export function KeyframeInspectorTab({
  studio,
  selectedClip,
  initialProperty = "zoom",
  requestedProperty = null,
  onRequestedPropertyHandled,
}: KeyframeInspectorTabProps) {
  const [property, setProperty] = useState<KeyframePropertyDto>(initialProperty);
  const [presetId, setPresetId] = useState<SplinePresetId>("smooth_s");
  const [draftValue, setDraftValue] = useState<number>(() =>
    selectedClip
      ? readClipPropertyValue(selectedClip, initialProperty, studio.playheadMs)
      : getKeyframePropertyMeta(initialProperty).defaultValue,
  );
  const [selectedKeyframeId, setSelectedKeyframeId] = useState<string | null>(null);
  const [filterByProperty, setFilterByProperty] = useState<boolean>(false);
  const [opsStatusMessage, setOpsStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!requestedProperty) return;
    setProperty(requestedProperty);
    if (selectedClip) {
      setDraftValue(readClipPropertyValue(selectedClip, requestedProperty, studio.playheadMs));
      const firstForProp = selectedClip.keyframes
        .filter((kf) => kf.property === requestedProperty)
        .sort((a, b) => a.timeMs - b.timeMs)[0];
      setSelectedKeyframeId(firstForProp?.id ?? null);
    } else {
      setDraftValue(getKeyframePropertyMeta(requestedProperty).defaultValue);
      setSelectedKeyframeId(null);
    }
    onRequestedPropertyHandled?.();
  }, [requestedProperty, selectedClip, studio.playheadMs, onRequestedPropertyHandled]);

  const customHandlesById = useClipKeyframeHandles(selectedClip?.id ?? null);
  const seriesClipboard = useKeyframeSeriesClipboard();
  const customPresets = useCustomEasingPresets();
  const propMeta = getKeyframePropertyMeta(property);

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
  const fallbackValue = readClipPropertyValue(selectedClip, property, studio.playheadMs);

  const handlePropertyChange = (nextProp: KeyframePropertyDto) => {
    setProperty(nextProp);
    setDraftValue(readClipPropertyValue(selectedClip, nextProp, studio.playheadMs));
    const firstForProp = selectedClip.keyframes
      .filter((kf) => kf.property === nextProp)
      .sort((a, b) => a.timeMs - b.timeMs)[0];
    setSelectedKeyframeId(firstForProp?.id ?? null);
  };

  const handleAddKeyframe = () => {
    const preset = getSplinePresetById(presetId);
    const id = `kf_${property}_${clipLocalMs}_${Date.now().toString(36).slice(-3)}`;
    const nextEasing: EasingKindDto = isHoldEasing(preset.easing)
      ? "hold"
      : bezierHandlesToEasingKind(preset.handles);
    if (isHoldEasing(preset.easing)) {
      keyframeCurveStoreActions.clearKeyframeHandles(selectedClip.id, id);
    } else {
      keyframeCurveStoreActions.setKeyframeHandles(selectedClip.id, id, preset.handles);
    }
    setSelectedKeyframeId(id);
    void studio.upsertClipKeyframe({
      id,
      property,
      timeMs: clipLocalMs,
      value: clampKeyframePropertyValue(property, draftValue),
      easing: nextEasing,
    });
  };

  const handleDirectKeyframeUpdate = (nextKeyframe: KeyframeSpecDto) => {
    const sanitized: KeyframeSpecDto = {
      ...nextKeyframe,
      timeMs: clampKeyframeTimeMs(nextKeyframe.timeMs, selectedClip.durationMs),
      value: clampKeyframePropertyValue(
        nextKeyframe.property,
        nextKeyframe.value ?? getKeyframePropertyMeta(nextKeyframe.property).defaultValue,
      ),
    };
    if (studio.updateClipKeyframe && studio.selectedTrackId) {
      void studio.updateClipKeyframe(studio.selectedTrackId, selectedClip.id, sanitized.id, {
        timeMs: sanitized.timeMs,
        value: sanitized.value,
        easing: sanitized.easing,
      });
      return;
    }
    void studio.upsertClipKeyframe(sanitized);
  };

  const handleUpdateSegmentHandles = (keyframeId: string, handles: KeyframeBezierHandles) => {
    const clamped = keyframeCurveStoreActions.setKeyframeHandles(
      selectedClip.id,
      keyframeId,
      handles,
    );
    const target = selectedClip.keyframes.find((kf) => kf.id === keyframeId);
    if (!target) return;
    const nextEasing: EasingKindDto = bezierHandlesToEasingKind(clamped);
    if (!areEasingKindsEqual(target.easing, nextEasing)) {
      handleDirectKeyframeUpdate({ ...target, easing: nextEasing });
    }
  };

  const handleApplySplinePreset = (keyframeId: string, nextPresetId: SplinePresetId) => {
    const preset = getSplinePresetById(nextPresetId);
    const target = selectedClip.keyframes.find((kf) => kf.id === keyframeId);
    if (!target) return;
    if (isHoldEasing(preset.easing)) {
      keyframeCurveStoreActions.clearKeyframeHandles(selectedClip.id, keyframeId);
      handleDirectKeyframeUpdate({ ...target, easing: "hold" });
      return;
    }
    keyframeCurveStoreActions.setKeyframeHandles(selectedClip.id, keyframeId, preset.handles);
    handleDirectKeyframeUpdate({ ...target, easing: bezierHandlesToEasingKind(preset.handles) });
  };

  const applyBatchTransform = async (result: KeyframeSeriesTransformResult) => {
    setOpsStatusMessage(result.message);
    if (!result.ok) return;
    keyframeCurveStoreActions.batchUpdateKeyframeHandles(selectedClip.id, result.handlesById);
    for (const oldId of result.removedIds) {
      await studio.removeClipKeyframe(oldId);
    }
    for (const nextKf of result.keyframes) {
      await studio.upsertClipKeyframe(nextKf);
    }
    if (result.keyframes.length > 0 && result.removedIds.length > 0) {
      setSelectedKeyframeId(result.keyframes[0].id);
    }
  };

  const handleCopySeries = () => {
    const res = keyframeSeriesClipboardActions.copy(
      selectedClip.keyframes,
      property,
      selectedClip.id,
      customHandlesById,
    );
    setOpsStatusMessage(res.message);
  };

  const handlePasteSeries = () => {
    const res = pasteKeyframeSeriesToProperty(
      seriesClipboard,
      selectedClip.keyframes,
      property,
      selectedClip.durationMs,
    );
    void applyBatchTransform(res);
  };

  const handleReverseSeries = () => {
    const res = reverseKeyframeSeries(
      selectedClip.keyframes,
      property,
      selectedClip.durationMs,
      customHandlesById,
    );
    void applyBatchTransform(res);
  };

  const handleScaleSeriesTime = (scaleFactor: number) => {
    const res = scaleKeyframeSeriesTime(
      selectedClip.keyframes,
      property,
      scaleFactor,
      selectedClip.durationMs,
      customHandlesById,
    );
    void applyBatchTransform(res);
  };

  const handleShiftSeriesTime = (deltaMs: number) => {
    const res = shiftKeyframeSeriesTime(
      selectedClip.keyframes,
      property,
      deltaMs,
      selectedClip.durationMs,
      customHandlesById,
    );
    void applyBatchTransform(res);
  };

  const handleSaveCustomPreset = (name: string, handles: KeyframeBezierHandles) =>
    customEasingPresetActions.savePreset(name, handles);

  const handleApplyCustomPreset = (keyframeId: string, preset: CustomEasingPreset) => {
    const target = selectedClip.keyframes.find((kf) => kf.id === keyframeId);
    if (!target) return;
    const clamped = keyframeCurveStoreActions.setKeyframeHandles(
      selectedClip.id,
      keyframeId,
      preset.handles,
    );
    handleDirectKeyframeUpdate({ ...target, easing: bezierHandlesToEasingKind(clamped) });
  };

  const handleDeleteCustomPreset = (presetId: string) => {
    customEasingPresetActions.deletePreset(presetId);
  };

  const handleRemoveKeyframe = (keyframeId: string) => {
    keyframeCurveStoreActions.clearKeyframeHandles(selectedClip.id, keyframeId);
    if (selectedKeyframeId === keyframeId) {
      setSelectedKeyframeId(null);
    }
    void studio.removeClipKeyframe(keyframeId);
  };

  const sortedKeyframes = selectedClip.keyframes
    .slice()
    .sort((a, b) => a.timeMs - b.timeMs || a.property.localeCompare(b.property));

  const visibleKeyframes = filterByProperty
    ? sortedKeyframes.filter((kf) => kf.property === property)
    : sortedKeyframes;

  return (
    <div data-testid="keyframe-inspector-tab" className="space-y-2.5 p-2.5">
      {/* DaVinci Resolve-style Interactive Spline Graph Editor */}
      <KeyframeGraphEditor
        clip={selectedClip}
        property={property}
        playheadLocalMs={clipLocalMs}
        fallbackValue={fallbackValue}
        selectedKeyframeId={selectedKeyframeId}
        customHandlesById={customHandlesById}
        hasClipboard={seriesClipboard !== null && seriesClipboard.items.length > 0}
        copiedSourceLabel={
          seriesClipboard ? getKeyframePropertyMeta(seriesClipboard.sourceProperty).label : null
        }
        customPresets={customPresets}
        opsStatusMessage={opsStatusMessage}
        onSelectProperty={handlePropertyChange}
        onSelectKeyframe={setSelectedKeyframeId}
        onSeekLocalMs={(localMs) => studio.setPlayheadMs(selectedClip.startMs + localMs)}
        onUpdateKeyframe={handleDirectKeyframeUpdate}
        onUpdateSegmentHandles={handleUpdateSegmentHandles}
        onApplySplinePreset={handleApplySplinePreset}
        onQuickAddAtPlayhead={handleAddKeyframe}
        onCopySeries={handleCopySeries}
        onPasteSeries={handlePasteSeries}
        onReverseSeries={handleReverseSeries}
        onScaleSeriesTime={handleScaleSeriesTime}
        onShiftSeriesTime={handleShiftSeriesTime}
        onSaveCustomPreset={handleSaveCustomPreset}
        onApplyCustomPreset={handleApplyCustomPreset}
        onDeleteCustomPreset={handleDeleteCustomPreset}
      />

      {/* Quick Add Keyframe Box */}
      <div className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between text-[10px]">
          <span className="flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
            <Diamond className="h-3 w-3 text-[var(--tone-amber-fg)]" />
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
            <span className="text-[10px] text-[var(--text-secondary)]">動きの緩急</span>
            <select
              aria-label="キーフレームイージング"
              value={presetId}
              onChange={(e) => setPresetId(e.target.value as SplinePresetId)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
            >
              {SPLINE_CURVE_PRESETS.map((opt) => (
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

      {/* Registered Keyframes — Direct Inline Editing (Time / Value / Easing) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <span>登録済みキーフレーム（直接編集可）</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-pressed={filterByProperty}
              onClick={() => setFilterByProperty((v) => !v)}
              className={`rounded-[2px] border px-1.5 py-0.5 text-[9px] ${
                filterByProperty
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              {filterByProperty ? `${propMeta.label}のみ` : "すべて表示"}
            </button>
            <span className="tabular-nums">{visibleKeyframes.length} 点</span>
          </div>
        </div>

        {visibleKeyframes.length === 0 ? (
          <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2.5 text-center text-[10px] text-[var(--text-muted)]">
            キーフレームはまだありません。拡大率や位置の開始点・終了点を追加してください。
          </p>
        ) : (
          visibleKeyframes.map((kf) => {
            const meta = getKeyframePropertyMeta(kf.property);
            const rowColor = getKeyframePropertyColor(kf.property);
            const isSelected = kf.id === selectedKeyframeId;
            const isHold = isHoldEasing(kf.easing);
            const detectedPreset = detectKeyframePresetId(kf, customHandlesById[kf.id]);
            const currentValue = kf.value ?? meta.defaultValue;
            const precision = meta.step >= 1 ? 0 : 2;

            return (
              <div
                key={kf.id}
                data-keyframe-row={kf.id}
                className={`space-y-1.5 rounded-[2px] border px-2 py-1.5 text-[11px] transition-colors ${
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]/35"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                }`}
              >
                {/* Top Row: Property + Select + Seek + Delete */}
                <div className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setProperty(kf.property);
                      setSelectedKeyframeId(kf.id);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <Diamond className="h-2.5 w-2.5 shrink-0" style={{ color: rowColor }} />
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {meta.label}
                    </span>
                    <span className="text-[9px] text-[var(--text-muted)] tabular-nums">
                      +{formatRulerLabel(kf.timeMs)}
                    </span>
                    {isHold && (
                      <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] px-1 py-0 text-[8px] font-semibold text-[var(--text-primary)]">
                        停止
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      title="このキーフレーム時刻へ再生ヘッドを移動"
                      aria-label={`キーフレーム ${kf.id} の時刻へ移動`}
                      onClick={() => {
                        setProperty(kf.property);
                        setSelectedKeyframeId(kf.id);
                        studio.setPlayheadMs(selectedClip.startMs + kf.timeMs);
                      }}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                    >
                      <Crosshair className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`キーフレーム ${kf.id} を削除`}
                      onClick={() => handleRemoveKeyframe(kf.id)}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--status-danger)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Inline Direct Edit Controls: Time (ms), Value, Curve / Easing */}
                <div className="grid grid-cols-3 gap-1">
                  <label className="space-y-0.5">
                    <span className="block text-[9px] text-[var(--text-muted)]">時刻 (ms)</span>
                    <input
                      type="number"
                      aria-label={`キーフレーム ${kf.id} の時刻 (ms)`}
                      min={0}
                      max={selectedClip.durationMs}
                      step={50}
                      value={kf.timeMs}
                      onFocus={() => {
                        setProperty(kf.property);
                        setSelectedKeyframeId(kf.id);
                      }}
                      onChange={(e) => {
                        const parsed = Number.parseInt(e.target.value, 10);
                        if (!Number.isFinite(parsed)) return;
                        handleDirectKeyframeUpdate({ ...kf, timeMs: parsed });
                      }}
                      className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                    />
                  </label>

                  <label className="space-y-0.5">
                    <span className="block text-[9px] text-[var(--text-muted)]">
                      値{meta.unit ? ` (${meta.unit})` : ""}
                    </span>
                    <input
                      type="number"
                      aria-label={`キーフレーム ${kf.id} の値`}
                      min={meta.min}
                      max={meta.max}
                      step={meta.step}
                      value={Number(currentValue.toFixed(precision))}
                      onFocus={() => {
                        setProperty(kf.property);
                        setSelectedKeyframeId(kf.id);
                      }}
                      onChange={(e) => {
                        const parsed = Number.parseFloat(e.target.value);
                        if (!Number.isFinite(parsed)) return;
                        handleDirectKeyframeUpdate({ ...kf, value: parsed });
                      }}
                      className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-right text-[10px] text-[var(--accent-focus)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                    />
                  </label>

                  <label className="space-y-0.5">
                    <span className="block text-[9px] text-[var(--text-muted)]">緩急</span>
                    <select
                      aria-label={`キーフレーム ${kf.id} のイージング`}
                      value={detectedPreset}
                      onFocus={() => {
                        setProperty(kf.property);
                        setSelectedKeyframeId(kf.id);
                      }}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        if (nextVal === "custom") return;
                        handleApplySplinePreset(kf.id, nextVal as SplinePresetId);
                      }}
                      className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    >
                      {SPLINE_CURVE_PRESETS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                      {detectedPreset === "custom" && <option value="custom">カスタム</option>}
                    </select>
                  </label>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
