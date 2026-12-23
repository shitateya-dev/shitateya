import {
  BookmarkPlus,
  ClipboardPaste,
  Copy,
  Crosshair,
  Diamond,
  Download,
  Plus,
  Redo2,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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
import {
  cloneKeyframeSnapshot,
  computeKeyframesSignature,
  type KeyframeMotionPreset,
  type KeyframeMotionSnapshot,
  keyframeMotionPresetActions,
  listFilteredMotionPresets,
  MAX_MOTION_UNDO_HISTORY,
  type MotionConflictPolicy,
  materializeMotionItems,
  summarizeMotionProperties,
  useKeyframeMotionClipboard,
  useKeyframeMotionPresetState,
} from "./keyframeMotionPresetStore";
import {
  ProceduralExpressionsPanel,
  type PropertyReplaceResult,
} from "./ProceduralExpressionsPanel";

export interface KeyframeInspectorTabProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
  initialProperty?: KeyframePropertyDto;
  requestedProperty?: KeyframePropertyDto | null;
  onRequestedPropertyHandled?: () => void;
}

const ACTION_BTN_CLASS =
  "inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const ACCENT_BTN_CLASS =
  "inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const INPUT_CLASS =
  "h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]";

type FeedbackTone = "info" | "success" | "error";

interface MotionFeedback {
  tone: FeedbackTone;
  text: string;
}

function feedbackClass(tone: FeedbackTone): string {
  if (tone === "error") {
    return "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]";
  }
  if (tone === "success") {
    return "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]";
  }
  return "border-[var(--tone-blue-border)] bg-[var(--toast-info-bg)] text-[var(--tone-blue-fg)]";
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

/**
 * Shared single-property diff-replace helper (exported for direct scenario/rollback testing).
 * Uses `studio.replaceClipPropertyKeyframes` when available so backend failures are always
 * detected and rolled back atomically before committing store state.
 */
export async function executeSinglePropertyKeyframeReplace(params: {
  studio: Pick<
    StudioStateController,
    "selectedTrackId" | "removeClipKeyframe" | "upsertClipKeyframe" | "replaceClipPropertyKeyframes"
  >;
  clip: TimelineClipDto_Serialize;
  targetProperty: KeyframePropertyDto;
  nextKeyframesForProp: readonly KeyframeSpecDto[];
  isClipStillActive?: () => boolean;
}): Promise<PropertyReplaceResult> {
  const { studio, clip, targetProperty, nextKeyframesForProp } = params;
  const stillActive = params.isClipStillActive ?? (() => true);

  if (!stillActive()) {
    return { ok: false, error: "処理中に選択クリップが切り替わったため中断しました。" };
  }

  if (studio.replaceClipPropertyKeyframes && studio.selectedTrackId) {
    return studio.replaceClipPropertyKeyframes(
      studio.selectedTrackId,
      clip.id,
      targetProperty,
      nextKeyframesForProp,
    );
  }

  const currentForProp = clip.keyframes.filter((kf) => kf.property === targetProperty);
  const currentPropIds = new Set(currentForProp.map((kf) => kf.id));
  const nextPropIds = new Set(nextKeyframesForProp.map((kf) => kf.id));
  const idsToRemove = [...currentPropIds].filter((id) => !nextPropIds.has(id));

  const removedIds: string[] = [];
  const upsertedIds: string[] = [];
  try {
    for (const oldId of idsToRemove) {
      if (!stillActive()) {
        throw new Error("処理中に選択クリップが切り替わったため中断しました。");
      }
      const res: unknown = await studio.removeClipKeyframe(oldId);
      if (
        res === false ||
        (typeof res === "object" &&
          res !== null &&
          "ok" in res &&
          (res as { ok: unknown }).ok === false)
      ) {
        throw new Error("既存キーフレームの削除に失敗しました。");
      }
      removedIds.push(oldId);
    }
    for (const kf of nextKeyframesForProp) {
      if (!stillActive()) {
        throw new Error("処理中に選択クリップが切り替わったため中断しました。");
      }
      const res: unknown = await studio.upsertClipKeyframe(kf);
      if (
        res === false ||
        (typeof res === "object" &&
          res !== null &&
          "ok" in res &&
          (res as { ok: unknown }).ok === false)
      ) {
        throw new Error("新しいキーフレームの書き込みに失敗しました。");
      }
      upsertedIds.push(kf.id);
    }
    return { ok: true };
  } catch (err) {
    for (const uid of upsertedIds) {
      if (!currentPropIds.has(uid)) {
        await studio.removeClipKeyframe(uid).catch(() => undefined);
      }
    }
    for (const oldKf of currentForProp) {
      if (removedIds.includes(oldKf.id) || upsertedIds.includes(oldKf.id)) {
        await studio.upsertClipKeyframe(oldKf).catch(() => undefined);
      }
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : "キーフレームの差分更新に失敗しました。",
    };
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

  // Full-property motion presets / exchange / tab-local Undo-Redo state
  const [motionName, setMotionName] = useState<string>("");
  const [motionNote, setMotionNote] = useState<string>("");
  const [motionSearch, setMotionSearch] = useState<string>("");
  const [motionFavOnly, setMotionFavOnly] = useState<boolean>(false);
  const [motionFeedback, setMotionFeedback] = useState<MotionFeedback | null>(null);
  const [exchangeOpen, setExchangeOpen] = useState<boolean>(false);
  const [exchangePolicy, setExchangePolicy] = useState<MotionConflictPolicy>("skip");
  const [exchangeText, setExchangeText] = useState<string>("");
  const [undoStack, setUndoStack] = useState<KeyframeMotionSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<KeyframeMotionSnapshot[]>([]);

  const prevClipIdRef = useRef<string | null>(selectedClip?.id ?? null);
  const lastEmittedSignatureRef = useRef<string | null>(
    selectedClip ? computeKeyframesSignature(selectedClip.keyframes) : null,
  );

  const customHandlesById = useClipKeyframeHandles(selectedClip?.id ?? null);
  const seriesClipboard = useKeyframeSeriesClipboard();
  const customPresets = useCustomEasingPresets();
  const motionState = useKeyframeMotionPresetState();
  const motionClipboard = useKeyframeMotionClipboard();
  const propMeta = getKeyframePropertyMeta(property);

  const currentClipId = selectedClip?.id ?? null;
  const currentSignature = useMemo(
    () => (selectedClip ? computeKeyframesSignature(selectedClip.keyframes) : ""),
    [selectedClip],
  );

  // Reset tab-local Undo/Redo ONLY on clip ID switch or external keyframe change
  useEffect(() => {
    if (currentClipId !== prevClipIdRef.current) {
      prevClipIdRef.current = currentClipId;
      lastEmittedSignatureRef.current = currentClipId ? currentSignature : null;
      setUndoStack([]);
      setRedoStack([]);
      return;
    }
    if (
      currentClipId !== null &&
      lastEmittedSignatureRef.current !== null &&
      currentSignature !== lastEmittedSignatureRef.current
    ) {
      lastEmittedSignatureRef.current = currentSignature;
      setUndoStack([]);
      setRedoStack([]);
    }
  }, [currentClipId, currentSignature]);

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

  const filteredMotionPresets = useMemo(
    () => listFilteredMotionPresets(motionState, motionSearch, motionFavOnly),
    [motionState, motionSearch, motionFavOnly],
  );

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

  const pushUndoSnapshot = (nextExpectedKeyframes?: readonly KeyframeSpecDto[]) => {
    const snap = cloneKeyframeSnapshot(selectedClip.keyframes, customHandlesById);
    setUndoStack((prev) => [...prev, snap].slice(-MAX_MOTION_UNDO_HISTORY));
    setRedoStack([]);
    if (nextExpectedKeyframes) {
      lastEmittedSignatureRef.current = computeKeyframesSignature(nextExpectedKeyframes);
    }
  };

  const replaceClipKeyframes = async (
    nextKeyframes: readonly KeyframeSpecDto[],
    nextHandlesById: Readonly<Record<string, KeyframeBezierHandles | null>>,
  ) => {
    const currentIds = new Set(selectedClip.keyframes.map((kf) => kf.id));
    const nextIds = new Set(nextKeyframes.map((kf) => kf.id));
    const mergedHandles: Record<string, KeyframeBezierHandles | null> = {};
    for (const oldId of currentIds) {
      if (!nextIds.has(oldId)) {
        mergedHandles[oldId] = null;
      }
    }
    for (const [id, handles] of Object.entries(nextHandlesById)) {
      mergedHandles[id] = handles;
    }

    lastEmittedSignatureRef.current = computeKeyframesSignature(nextKeyframes);
    keyframeCurveStoreActions.batchUpdateKeyframeHandles(selectedClip.id, mergedHandles);

    for (const oldId of currentIds) {
      await studio.removeClipKeyframe(oldId);
    }
    for (const kf of nextKeyframes) {
      await studio.upsertClipKeyframe(kf);
    }
    setSelectedKeyframeId(nextKeyframes.length > 0 ? nextKeyframes[0].id : null);
  };

  /**
   * Diff-replace ONLY keyframes belonging to `targetProperty`, leaving all other properties
   * untouched. Updates handle store & tab-local Undo/Redo ONLY after confirmed success.
   */
  const replaceSinglePropertyKeyframes = async (
    targetProperty: KeyframePropertyDto,
    nextKeyframesForProp: readonly KeyframeSpecDto[],
    restoreHandlesById: Readonly<Record<string, KeyframeBezierHandles | null>>,
  ): Promise<PropertyReplaceResult> => {
    const originClipId = selectedClip.id;
    const otherProps = selectedClip.keyframes.filter((kf) => kf.property !== targetProperty);
    const result = await executeSinglePropertyKeyframeReplace({
      studio,
      clip: selectedClip,
      targetProperty,
      nextKeyframesForProp,
      isClipStillActive: () => prevClipIdRef.current === originClipId,
    });
    if (!result.ok) {
      return result;
    }

    const mergedExpected = [...otherProps, ...nextKeyframesForProp];
    lastEmittedSignatureRef.current = computeKeyframesSignature(mergedExpected);
    keyframeCurveStoreActions.batchUpdateKeyframeHandles(originClipId, restoreHandlesById);
    if (prevClipIdRef.current === originClipId) {
      // Clear tab-local Undo/Redo so it cannot silently desync from expression store backups.
      setUndoStack([]);
      setRedoStack([]);
      setSelectedKeyframeId(nextKeyframesForProp.length > 0 ? nextKeyframesForProp[0].id : null);
    }
    return { ok: true };
  };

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
    const newKf: KeyframeSpecDto = {
      id,
      property,
      timeMs: clipLocalMs,
      value: clampKeyframePropertyValue(property, draftValue),
      easing: nextEasing,
    };
    const nextList = [...selectedClip.keyframes.filter((kf) => kf.id !== id), newKf];
    pushUndoSnapshot(nextList);

    if (isHoldEasing(preset.easing)) {
      keyframeCurveStoreActions.clearKeyframeHandles(selectedClip.id, id);
    } else {
      keyframeCurveStoreActions.setKeyframeHandles(selectedClip.id, id, preset.handles);
    }
    setSelectedKeyframeId(id);
    void studio.upsertClipKeyframe(newKf);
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
    const nextList = selectedClip.keyframes.map((kf) => (kf.id === sanitized.id ? sanitized : kf));
    pushUndoSnapshot(nextList);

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
    const removedSet = new Set(result.removedIds);
    const nextMap = new Map<string, KeyframeSpecDto>();
    for (const kf of selectedClip.keyframes) {
      if (!removedSet.has(kf.id)) {
        nextMap.set(kf.id, kf);
      }
    }
    for (const kf of result.keyframes) {
      nextMap.set(kf.id, kf);
    }
    pushUndoSnapshot(Array.from(nextMap.values()));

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

  const handleDeleteCustomPreset = (targetPresetId: string) => {
    customEasingPresetActions.deletePreset(targetPresetId);
  };

  const handleRemoveKeyframe = (keyframeId: string) => {
    const nextList = selectedClip.keyframes.filter((kf) => kf.id !== keyframeId);
    pushUndoSnapshot(nextList);

    keyframeCurveStoreActions.clearKeyframeHandles(selectedClip.id, keyframeId);
    if (selectedKeyframeId === keyframeId) {
      setSelectedKeyframeId(null);
    }
    void studio.removeClipKeyframe(keyframeId);
  };

  // --- Full-property motion preset & Undo/Redo handlers ---
  const handleCopyAllMotion = () => {
    const res = keyframeMotionPresetActions.copyToClipboard(
      selectedClip.keyframes,
      selectedClip.durationMs,
      customHandlesById,
    );
    setMotionFeedback({ tone: res.ok ? "info" : "error", text: res.message });
  };

  const handlePasteAllMotion = () => {
    if (!motionClipboard || motionClipboard.items.length === 0) {
      setMotionFeedback({
        tone: "error",
        text: "先に「全項目コピー」でモーションを記憶してください。",
      });
      return;
    }
    const materialized = materializeMotionItems(motionClipboard.items, selectedClip.durationMs);
    pushUndoSnapshot(materialized.keyframes);
    void replaceClipKeyframes(materialized.keyframes, materialized.handlesById);
    const mergeNote =
      materialized.mergedCount > 0 ? `（同一時刻 ${materialized.mergedCount}点を統合）` : "";
    setMotionFeedback({
      tone: "success",
      text: `全項目モーション（${materialized.keyframes.length}点）をクリップ尺に合わせて貼り付けました${mergeNote}。`,
    });
  };

  const handleUndoMotion = () => {
    if (undoStack.length === 0) return;
    const prevSnapshot = undoStack[undoStack.length - 1];
    const currentSnapshot = cloneKeyframeSnapshot(selectedClip.keyframes, customHandlesById);
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev, currentSnapshot].slice(-MAX_MOTION_UNDO_HISTORY));

    const restoreHandles: Record<string, KeyframeBezierHandles | null> = {};
    for (const kf of prevSnapshot.keyframes) {
      restoreHandles[kf.id] = prevSnapshot.handlesById[kf.id] ?? null;
    }
    void replaceClipKeyframes(prevSnapshot.keyframes, restoreHandles);
    setMotionFeedback({ tone: "info", text: "直前の動きの変更を取り消しました。" });
  };

  const handleRedoMotion = () => {
    if (redoStack.length === 0) return;
    const nextSnapshot = redoStack[redoStack.length - 1];
    const currentSnapshot = cloneKeyframeSnapshot(selectedClip.keyframes, customHandlesById);
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev, currentSnapshot].slice(-MAX_MOTION_UNDO_HISTORY));

    const restoreHandles: Record<string, KeyframeBezierHandles | null> = {};
    for (const kf of nextSnapshot.keyframes) {
      restoreHandles[kf.id] = nextSnapshot.handlesById[kf.id] ?? null;
    }
    void replaceClipKeyframes(nextSnapshot.keyframes, restoreHandles);
    setMotionFeedback({ tone: "info", text: "取り消した動きの変更をやり直しました。" });
  };

  const handleSaveMotionPreset = () => {
    const res = keyframeMotionPresetActions.savePreset(
      motionName,
      motionNote,
      selectedClip.keyframes,
      selectedClip.durationMs,
      customHandlesById,
    );
    if (res.ok) {
      setMotionName("");
      setMotionNote("");
      setMotionFeedback({ tone: "success", text: res.message });
    } else {
      setMotionFeedback({ tone: "error", text: res.message });
    }
  };

  const handleApplyMotionPreset = (preset: KeyframeMotionPreset) => {
    const materialized = materializeMotionItems(preset.items, selectedClip.durationMs);
    pushUndoSnapshot(materialized.keyframes);
    void replaceClipKeyframes(materialized.keyframes, materialized.handlesById);
    const mergeNote =
      materialized.mergedCount > 0 ? `（同一時刻 ${materialized.mergedCount}点を統合）` : "";
    setMotionFeedback({
      tone: "success",
      text: `モーション「${preset.name}」（${materialized.keyframes.length}点）を適用しました${mergeNote}。`,
    });
  };

  const handleToggleFavoriteMotion = (preset: KeyframeMotionPreset) => {
    const isNowFav = keyframeMotionPresetActions.toggleFavorite(preset.id);
    setMotionFeedback({
      tone: "info",
      text: isNowFav
        ? `「${preset.name}」をお気に入りに固定しました。`
        : `「${preset.name}」のお気に入りを解除しました。`,
    });
  };

  const handleDeleteMotionPreset = (preset: KeyframeMotionPreset) => {
    const res = keyframeMotionPresetActions.deletePreset(preset.id);
    setMotionFeedback({ tone: res.ok ? "info" : "error", text: res.message });
  };

  const handleExportMotionPack = () => {
    const res = keyframeMotionPresetActions.exportJson();
    if (!res.ok) {
      setMotionFeedback({ tone: "error", text: res.message });
      return;
    }
    setExchangeText(res.json);
    setMotionFeedback({ tone: "success", text: res.message });
  };

  const handleCopyExchangeText = async () => {
    if (exchangeText.trim().length === 0) {
      setMotionFeedback({ tone: "error", text: "コピーする共有データがありません。" });
      return;
    }
    try {
      await navigator.clipboard.writeText(exchangeText);
      setMotionFeedback({ tone: "success", text: "共有データをクリップボードへコピーしました。" });
    } catch {
      setMotionFeedback({
        tone: "info",
        text: "共有データを表示しました。入力欄から選択してコピーできます。",
      });
    }
  };

  const handleImportMotionPack = () => {
    const res = keyframeMotionPresetActions.importJson(exchangeText, exchangePolicy);
    setMotionFeedback({
      tone: res.ok ? "success" : "error",
      text: res.message,
    });
  };

  const sortedKeyframes = selectedClip.keyframes
    .slice()
    .sort((a, b) => a.timeMs - b.timeMs || a.property.localeCompare(b.property));

  const visibleKeyframes = filterByProperty
    ? sortedKeyframes.filter((kf) => kf.property === property)
    : sortedKeyframes;

  const favSet = new Set(motionState.favoriteIds);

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

      {/* Procedural Expressions & Audio-Reactive Studio Panel */}
      <ProceduralExpressionsPanel
        projectId={studio.project?.id ?? "default"}
        clip={selectedClip}
        property={property}
        baseValue={fallbackValue}
        playheadLocalMs={clipLocalMs}
        customHandlesById={customHandlesById}
        onSelectProperty={handlePropertyChange}
        onReplacePropertyKeyframes={replaceSinglePropertyKeyframes}
      />

      {/* Full-Property Motion Operations & Tab-Local Undo / Redo */}
      <div
        data-testid="keyframe-motion-ops-bar"
        className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <span className="font-semibold text-[var(--text-secondary)]">全項目操作と履歴</span>
          {motionClipboard && (
            <span className="truncate text-[var(--text-muted)] tabular-nums">
              記憶中: {motionClipboard.propertyCount}項目・{motionClipboard.items.length}点
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            data-testid="keyframe-motion-copy-btn"
            disabled={selectedClip.keyframes.length === 0}
            onClick={handleCopyAllMotion}
            className={ACTION_BTN_CLASS}
          >
            <Copy className="h-3 w-3 shrink-0" />
            <span>全項目コピー</span>
          </button>
          <button
            type="button"
            data-testid="keyframe-motion-paste-btn"
            disabled={motionClipboard === null || motionClipboard.items.length === 0}
            onClick={handlePasteAllMotion}
            className={ACTION_BTN_CLASS}
          >
            <ClipboardPaste className="h-3 w-3 shrink-0" />
            <span>全項目貼付</span>
          </button>
          <button
            type="button"
            data-testid="keyframe-motion-undo-btn"
            disabled={undoStack.length === 0}
            onClick={handleUndoMotion}
            className={ACTION_BTN_CLASS}
          >
            <Undo2 className="h-3 w-3 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="keyframe-motion-redo-btn"
            disabled={redoStack.length === 0}
            onClick={handleRedoMotion}
            className={ACTION_BTN_CLASS}
          >
            <Redo2 className="h-3 w-3 shrink-0" />
            <span>やり直す</span>
          </button>
        </div>
        {motionFeedback && (
          <div
            role="status"
            data-testid="keyframe-motion-feedback"
            className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${feedbackClass(motionFeedback.tone)}`}
          >
            {motionFeedback.text}
          </div>
        )}
      </div>

      {/* Custom Multi-Property Motion Presets & JSON Share */}
      <div
        data-testid="keyframe-motion-presets-section"
        className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="font-semibold text-[var(--text-secondary)]">自作モーション</span>
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] tabular-nums">
              {motionState.presets.length} 件
            </span>
          </div>
          <button
            type="button"
            data-testid="keyframe-motion-exchange-toggle"
            aria-expanded={exchangeOpen}
            onClick={() => setExchangeOpen((v) => !v)}
            className={exchangeOpen ? ACCENT_BTN_CLASS : ACTION_BTN_CLASS}
          >
            共有・入出力
          </button>
        </div>

        {/* Save Form */}
        <div className="space-y-1">
          <input
            type="text"
            aria-label="モーション名"
            data-testid="keyframe-motion-name-input"
            value={motionName}
            maxLength={48}
            placeholder="名前（例：登場ズームフェード）"
            onChange={(e) => setMotionName(e.target.value)}
            className={INPUT_CLASS}
          />
          <div className="flex gap-1">
            <input
              type="text"
              aria-label="モーションのメモ"
              data-testid="keyframe-motion-note-input"
              value={motionNote}
              maxLength={120}
              placeholder="メモ（任意）"
              onChange={(e) => setMotionNote(e.target.value)}
              className={INPUT_CLASS}
            />
            <button
              type="button"
              data-testid="keyframe-motion-save-btn"
              disabled={selectedClip.keyframes.length === 0}
              onClick={handleSaveMotionPreset}
              className={`${ACCENT_BTN_CLASS} shrink-0`}
            >
              <BookmarkPlus className="h-3 w-3 shrink-0" />
              <span>保存</span>
            </button>
          </div>
        </div>

        {/* Collapsible JSON Share Drawer */}
        {exchangeOpen && (
          <div
            data-testid="keyframe-motion-exchange-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
          >
            <label className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
              <span className="shrink-0">重複時の扱い</span>
              <select
                data-testid="keyframe-motion-policy-select"
                value={exchangePolicy}
                onChange={(e) => setExchangePolicy(e.target.value as MotionConflictPolicy)}
                className="h-[24px] min-w-[110px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名追加</option>
              </select>
            </label>

            <textarea
              aria-label="モーション共有データ"
              data-testid="keyframe-motion-exchange-textarea"
              rows={4}
              value={exchangeText}
              onChange={(e) => setExchangeText(e.target.value)}
              placeholder="ここに共有データを貼り付けて取り込めます"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
            />

            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                data-testid="keyframe-motion-export-btn"
                onClick={handleExportMotionPack}
                className={ACTION_BTN_CLASS}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>書き出し</span>
              </button>
              <button
                type="button"
                data-testid="keyframe-motion-export-copy-btn"
                disabled={exchangeText.trim().length === 0}
                onClick={() => void handleCopyExchangeText()}
                className={ACTION_BTN_CLASS}
              >
                <Copy className="h-3 w-3 shrink-0" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                data-testid="keyframe-motion-import-btn"
                onClick={handleImportMotionPack}
                className={ACCENT_BTN_CLASS}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>取り込み</span>
              </button>
            </div>
          </div>
        )}

        {/* Search & Favorites Filter */}
        <div className="flex gap-1">
          <input
            type="text"
            aria-label="自作モーション検索"
            data-testid="keyframe-motion-search-input"
            value={motionSearch}
            placeholder="名前・メモ・項目で検索"
            onChange={(e) => setMotionSearch(e.target.value)}
            className={INPUT_CLASS}
          />
          <button
            type="button"
            data-testid="keyframe-motion-fav-filter-btn"
            aria-pressed={motionFavOnly}
            onClick={() => setMotionFavOnly((v) => !v)}
            className={`inline-flex shrink-0 items-center gap-1 rounded-[2px] border px-2 py-0.5 text-[10px] font-medium ${
              motionFavOnly
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Star className="h-3 w-3 shrink-0" />
            <span>★のみ</span>
          </button>
        </div>

        {/* Preset List */}
        {filteredMotionPresets.length === 0 ? (
          <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]">
            {motionState.presets.length === 0
              ? "まだ自作モーションがありません。動きを付けて保存すると別クリップへ比率追従で適用できます。"
              : "条件に一致する自作モーションがありません。"}
          </p>
        ) : (
          <div className="space-y-1">
            {filteredMotionPresets.map((preset) => {
              const isFav = favSet.has(preset.id);
              const propSummary = summarizeMotionProperties(preset.items);
              return (
                <div
                  key={preset.id}
                  data-testid="keyframe-motion-preset-card"
                  className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5"
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        aria-pressed={isFav}
                        aria-label={`「${preset.name}」をお気に入り切替`}
                        onClick={() => handleToggleFavoriteMotion(preset)}
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border ${
                          isFav
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className="h-3 w-3" fill={isFav ? "currentColor" : "none"} />
                      </button>
                      <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                        {preset.name}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        aria-label={`「${preset.name}」を適用`}
                        onClick={() => handleApplyMotionPreset(preset)}
                        className={ACCENT_BTN_CLASS}
                      >
                        適用
                      </button>
                      <button
                        type="button"
                        aria-label={`「${preset.name}」を削除`}
                        onClick={() => handleDeleteMotionPreset(preset)}
                        className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                    <span className="truncate">{propSummary}</span>
                    <span className="shrink-0 tabular-nums">{preset.items.length} 点</span>
                  </div>
                  {preset.note && (
                    <p className="truncate text-[10px] text-[var(--text-secondary)]">
                      {preset.note}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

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
          className="flex w-full items-center justify-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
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
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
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
          <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2.5 text-center text-[10px] text-[var(--text-muted)]">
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
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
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
                    <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                      +{formatRulerLabel(kf.timeMs)}
                    </span>
                    {isHold && (
                      <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-0 text-[10px] font-semibold text-[var(--text-primary)]">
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
                    <span className="block text-[10px] text-[var(--text-muted)]">時刻 (ms)</span>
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
                    <span className="block text-[10px] text-[var(--text-muted)]">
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
                    <span className="block text-[10px] text-[var(--text-muted)]">緩急</span>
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
