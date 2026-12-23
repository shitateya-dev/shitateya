import {
  ArrowLeftToLine,
  Check,
  ClipboardCopy,
  ClipboardPaste,
  Filter,
  RotateCcw,
  Tag,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  TimelineClipDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import {
  type AppliedClipAttributeResult,
  applyClipAttributesToTarget,
  buildUndoGapCloseMoves,
  CLIP_ATTRIBUTE_CATEGORIES,
  CLIP_COLOR_TAGS,
  type ClipAttributeCategory,
  type ClipAttributeSelection,
  type ClipColorTagId,
  computeCloseGapsPlan,
  countClipsByColorTag,
  countSelectedAttributeCategories,
  DEFAULT_CLIP_ATTRIBUTE_SELECTION,
  detectTrackGaps,
  extractClipAttributePayload,
  findClipsByColorTag,
  formatGapDurationSeconds,
  getClipColorTagMeta,
  hasAnyAttributeSelected,
  type TaggedClipMatch,
} from "./clipAttributesTagsEngine";
import {
  clipAttributesTagsActions,
  resolveProjectClipAttributesTags,
  useClipAttributesTagsStore,
} from "./clipAttributesTagsStore";
import { filmLookActions, resolveClipFilmLook, useFilmLookStore } from "./filmLookStore";
import { resolveClipAudioFade, setClipAudioFade, useAudioMixerState } from "./playbackEngine";
import { proEditsStoreActions, useProEditsState } from "./proEditsStore";
import { timelineEditingStoreActions } from "./timelineEditingMath";

export interface ClipAttributesTagsPanelProps {
  readonly studio: StudioStateController;
  readonly selectedTrack: TimelineTrackDto_Serialize | null;
  readonly selectedClip: TimelineClipDto_Serialize | null;
  readonly onApplyTargetClip?: (
    targetTrackId: string,
    targetClip: TimelineClipDto_Serialize,
    applied: AppliedClipAttributeResult,
  ) => Promise<void> | void;
}

interface PendingSelectedClipPaste {
  readonly trackId: string;
  readonly clipId: string;
  readonly existingEffectIds: readonly string[];
  readonly applied: AppliedClipAttributeResult;
}

interface PendingSelectionRestore {
  readonly trackId: string | null;
  readonly clipId: string | null;
}

export function ClipAttributesTagsPanel({
  studio,
  selectedTrack,
  selectedClip,
  onApplyTargetClip,
}: ClipAttributesTagsPanelProps) {
  const projectScopeId = studio.project?.id ?? studio.timeline?.projectId ?? "default";
  const storeSnapshot = useClipAttributesTagsStore();
  const projectState = resolveProjectClipAttributesTags(storeSnapshot, projectScopeId);
  const filmLookSnapshot = useFilmLookStore();
  const proEdits = useProEditsState();
  const audioMixer = useAudioMixerState();

  const [selection, setSelection] = useState<ClipAttributeSelection>(
    DEFAULT_CLIP_ATTRIBUTE_SELECTION,
  );
  const [showSameColorList, setShowSameColorList] = useState(false);
  const [includeLeadingGap, setIncludeLeadingGap] = useState(false);
  const [statusState, setStatusState] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const setStatusNote = useCallback((message: string | null, ok = true) => {
    setStatusState(message ? { ok, message } : null);
  }, []);

  const pendingQueueRef = useRef<PendingSelectedClipPaste[]>([]);
  const pendingRestoreRef = useRef<PendingSelectionRestore | null>(null);
  const processingQueuedRef = useRef(false);
  const busyRef = useRef(false);
  const scopeGenRef = useRef(0);
  const mountedRef = useRef(true);

  // Clear queued selection-scoped mutations and invalidate in-flight async work on unmount or project switch
  const prevProjectScopeRef = useRef(projectScopeId);
  useEffect(() => {
    if (prevProjectScopeRef.current !== projectScopeId) {
      prevProjectScopeRef.current = projectScopeId;
      scopeGenRef.current += 1;
      pendingQueueRef.current = [];
      pendingRestoreRef.current = null;
      processingQueuedRef.current = false;
      busyRef.current = false;
      setBusy(false);
      setStatusState(null);
      setShowSameColorList(false);
    }
  }, [projectScopeId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeGenRef.current += 1;
      pendingQueueRef.current = [];
      pendingRestoreRef.current = null;
      processingQueuedRef.current = false;
      busyRef.current = false;
    };
  }, []);

  const timeline = studio.timeline;

  const selectedClipTagId: ClipColorTagId = selectedClip
    ? (projectState.clipTags[selectedClip.id] ?? "none")
    : "none";
  const selectedTagMeta = getClipColorTagMeta(selectedClipTagId);

  const tagCounts = useMemo(
    () => countClipsByColorTag(timeline, projectState.clipTags),
    [timeline, projectState.clipTags],
  );

  const sameColorMatches: TaggedClipMatch[] = useMemo(() => {
    if (!timeline) return [];
    const targetTag =
      selectedClipTagId !== "none"
        ? selectedClipTagId
        : projectState.activeColorFilter !== "all"
          ? projectState.activeColorFilter
          : "none";
    return findClipsByColorTag(timeline, projectState.clipTags, targetTag);
  }, [timeline, projectState.clipTags, selectedClipTagId, projectState.activeColorFilter]);

  const effectiveSameColorTagId: ClipColorTagId =
    selectedClipTagId !== "none"
      ? selectedClipTagId
      : projectState.activeColorFilter !== "all"
        ? projectState.activeColorFilter
        : "none";
  const effectiveSameColorMeta = getClipColorTagMeta(effectiveSameColorTagId);

  const sameColorPasteTargets = useMemo(() => {
    if (!timeline || !projectState.copiedAttributes) return [];
    const sourceId = projectState.copiedAttributes.sourceClipId;
    const matches = findClipsByColorTag(timeline, projectState.clipTags, effectiveSameColorTagId);
    return matches.filter((m) => m.clipId !== sourceId);
  }, [timeline, projectState.copiedAttributes, projectState.clipTags, effectiveSameColorTagId]);

  const activeGapTrack: TimelineTrackDto_Serialize | null = useMemo(() => {
    if (selectedTrack) return selectedTrack;
    if (!timeline) return null;
    return (
      timeline.tracks.find((t) => t.kind === "video" && t.clips.length > 0) ??
      timeline.tracks.find((t) => t.clips.length > 0) ??
      timeline.tracks[0] ??
      null
    );
  }, [selectedTrack, timeline]);

  const sameTrackPasteTargets = useMemo(() => {
    if (!activeGapTrack || !projectState.copiedAttributes) return [];
    const sourceId = projectState.copiedAttributes.sourceClipId;
    return activeGapTrack.clips
      .filter((clip) => clip.id !== sourceId)
      .map((clip) => ({ trackId: activeGapTrack.id, clip }));
  }, [activeGapTrack, projectState.copiedAttributes]);

  const gapAnalysis = useMemo(
    () => detectTrackGaps(activeGapTrack, { includeLeadingGap }),
    [activeGapTrack, includeLeadingGap],
  );

  const closeGapsPlan = useMemo(
    () => computeCloseGapsPlan(activeGapTrack, { includeLeadingGap }),
    [activeGapTrack, includeLeadingGap],
  );

  const selectedCategoryCount = countSelectedAttributeCategories(selection);
  const canPaste = Boolean(projectState.copiedAttributes) && hasAnyAttributeSelected(selection);
  const sameColorListVisible = showSameColorList && sameColorMatches.length > 0;

  // Drain any queued selected-clip-scoped studio mutations after React commits selectClip().
  useEffect(() => {
    if (processingQueuedRef.current) return;
    const nextItem = pendingQueueRef.current[0];
    if (!nextItem) return;
    if (studio.selectedTrackId !== nextItem.trackId || studio.selectedClipId !== nextItem.clipId) {
      return;
    }

    processingQueuedRef.current = true;
    pendingQueueRef.current.shift();
    const runGen = scopeGenRef.current;

    void (async () => {
      try {
        if (runGen !== scopeGenRef.current) return;
        if (nextItem.applied.changedTransform) {
          await studio.updateSelectedClipTransform(nextItem.applied.clip.transform);
          if (runGen !== scopeGenRef.current) return;
        }
        if (nextItem.applied.changedTransition) {
          await studio.setSelectedClipTransition(nextItem.applied.clip.transitionIn);
          if (runGen !== scopeGenRef.current) return;
        }
        if (nextItem.applied.changedEffects) {
          for (const oldEffectId of nextItem.existingEffectIds) {
            if (runGen !== scopeGenRef.current) return;
            await studio.removeClipEffect(oldEffectId);
          }
          for (const fx of nextItem.applied.clip.effects) {
            if (runGen !== scopeGenRef.current) return;
            await studio.addClipEffect(fx);
          }
        }
      } catch (err) {
        if (runGen === scopeGenRef.current && mountedRef.current) {
          pendingQueueRef.current = [];
          const restore = pendingRestoreRef.current;
          pendingRestoreRef.current = null;
          if (restore?.trackId && restore.clipId) {
            studio.selectClip(restore.trackId, restore.clipId);
          }
          setStatusNote(
            err instanceof Error
              ? `属性の反映に失敗しました: ${err.message}`
              : "属性の反映に失敗しました。",
            false,
          );
        }
      } finally {
        if (runGen === scopeGenRef.current) {
          processingQueuedRef.current = false;
          const following = pendingQueueRef.current[0];
          if (following) {
            studio.selectClip(following.trackId, following.clipId);
          } else {
            if (pendingRestoreRef.current) {
              const restore = pendingRestoreRef.current;
              pendingRestoreRef.current = null;
              if (restore.trackId && restore.clipId) {
                studio.selectClip(restore.trackId, restore.clipId);
              }
            }
            busyRef.current = false;
            if (mountedRef.current) {
              setBusy(false);
            }
          }
        }
      }
    })();
  }, [studio, setStatusNote]);

  const handleToggleCategory = (category: ClipAttributeCategory) => {
    setSelection((prev) => ({
      ...prev,
      [category]: !prev[category],
    }));
  };

  const handleSelectAllCategories = (checked: boolean) => {
    if (busyRef.current) return;
    setSelection((prev) => {
      const unchanged =
        prev.colorGrade === checked &&
        prev.transformCrop === checked &&
        prev.opacityBlend === checked &&
        prev.effects === checked &&
        prev.transitions === checked &&
        prev.audioGainFade === checked;
      if (unchanged) return prev;
      return {
        colorGrade: checked,
        transformCrop: checked,
        opacityBlend: checked,
        effects: checked,
        transitions: checked,
        audioGainFade: checked,
      };
    });
  };

  const handleCopyFromSelected = () => {
    if (!selectedClip || !selectedTrack) return;
    const clipFilmLook = resolveClipFilmLook(filmLookSnapshot, projectScopeId, selectedClip.id);
    const clipStyledTransition = proEdits.styledTransitions[selectedClip.id] ?? null;
    const clipFadeOverride = resolveClipAudioFade(selectedClip.id, audioMixer, {
      fadeInMs: selectedClip.fadeInMs,
      fadeOutMs: selectedClip.fadeOutMs,
    });
    const payload = extractClipAttributePayload(selectedClip, {
      filmLook: clipFilmLook,
      styledTransition: clipStyledTransition,
      audioFadeOverride: clipFadeOverride,
    });
    clipAttributesTagsActions.copyAttributesFromClip(projectScopeId, {
      sourceTrackId: selectedTrack.id,
      sourceClipId: selectedClip.id,
      sourceClipName: selectedClip.name,
      copiedAtMs: Date.now(),
      payload,
    });
    setStatusNote(`「${selectedClip.name}」の属性をコピーしました。`);
  };

  const applyPayloadToTargets = async (
    targets: readonly { readonly trackId: string; readonly clip: TimelineClipDto_Serialize }[],
    scopeLabel: string,
  ) => {
    const copied = projectState.copiedAttributes;
    if (
      busyRef.current ||
      processingQueuedRef.current ||
      pendingQueueRef.current.length > 0 ||
      !copied ||
      !hasAnyAttributeSelected(selection) ||
      targets.length === 0
    ) {
      return;
    }

    const runGen = scopeGenRef.current;
    busyRef.current = true;
    setBusy(true);
    try {
      const computed = targets.map((target) => {
        const applied = applyClipAttributesToTarget(target.clip, copied.payload, selection, {
          filmLook: resolveClipFilmLook(filmLookSnapshot, projectScopeId, target.clip.id),
          styledTransition: proEdits.styledTransitions[target.clip.id] ?? null,
        });
        return { target, applied };
      });

      // 1. Batch color adjustment + film look
      if (selection.colorGrade) {
        const adjPatches = computed.map(({ target, applied }) => ({
          trackId: target.trackId,
          clipId: target.clip.id,
          adjustment: applied.clip.adjustment,
        }));
        if (studio.batchUpdateClipAdjustments) {
          await studio.batchUpdateClipAdjustments(adjPatches);
        } else if (studio.updateClipAdjustment) {
          for (const patch of adjPatches) {
            if (runGen !== scopeGenRef.current) return;
            await studio.updateClipAdjustment(patch.trackId, patch.clipId, patch.adjustment);
          }
        } else {
          for (const patch of adjPatches) {
            if (runGen !== scopeGenRef.current) return;
            if (patch.clipId === studio.selectedClipId) {
              await studio.updateSelectedClipAdjustment(patch.adjustment);
            }
          }
        }
        if (runGen !== scopeGenRef.current) return;
        for (const { target, applied } of computed) {
          if (runGen !== scopeGenRef.current) return;
          if (applied.filmLook) {
            filmLookActions.setClipFilmLook(projectScopeId, target.clip.id, applied.filmLook);
          } else {
            filmLookActions.resetClipFilmLook(projectScopeId, target.clip.id);
          }
          await studio.syncClipAdvancedColor?.(target.clip.id);
        }
      }

      if (runGen !== scopeGenRef.current) return;

      // 2. Direct clipId/trackId-addressed mutations (blend mode, styled transition, audio mix/mute)
      for (const { target, applied } of computed) {
        if (runGen !== scopeGenRef.current) return;
        if (applied.changedBlendMode && studio.setClipBlendMode) {
          await studio.setClipBlendMode(target.clip.id, applied.clip.blendMode ?? "normal");
          if (runGen !== scopeGenRef.current) return;
        }
        if (applied.changedTransition) {
          proEditsStoreActions.setStyledTransition(target.clip.id, applied.styledTransition);
        }
        if (applied.changedAudio) {
          const gainDb = applied.clip.audioGainDb ?? applied.clip.volumeDb ?? 0;
          const fadeInMs = applied.clip.fadeInMs ?? 0;
          const fadeOutMs = applied.clip.fadeOutMs ?? 0;
          setClipAudioFade(target.clip.id, { fadeInMs, fadeOutMs }, target.clip.durationMs);
          if (studio.setClipAudioMix) {
            await studio.setClipAudioMix(target.clip.id, gainDb, fadeInMs, fadeOutMs);
            if (runGen !== scopeGenRef.current) return;
          }
          if (studio.setClipMuted) {
            await studio.setClipMuted(target.trackId, target.clip.id, Boolean(applied.clip.muted));
            if (runGen !== scopeGenRef.current) return;
          }
        }
        if (onApplyTargetClip) {
          await onApplyTargetClip(target.trackId, target.clip, applied);
          if (runGen !== scopeGenRef.current) return;
        }
      }

      // 3. Selected-clip-scoped mutations (transform/opacity, legacy transitionIn, effects)
      const needsSelectionScope = computed.filter(
        ({ applied }) =>
          applied.changedTransform || applied.changedTransition || applied.changedEffects,
      );

      const deferredQueue: PendingSelectedClipPaste[] = [];
      for (const { target, applied } of needsSelectionScope) {
        if (runGen !== scopeGenRef.current) return;
        if (target.trackId === studio.selectedTrackId && target.clip.id === studio.selectedClipId) {
          if (applied.changedTransform) {
            await studio.updateSelectedClipTransform(applied.clip.transform);
            if (runGen !== scopeGenRef.current) return;
          }
          if (applied.changedTransition) {
            await studio.setSelectedClipTransition(applied.clip.transitionIn);
            if (runGen !== scopeGenRef.current) return;
          }
          if (applied.changedEffects) {
            for (const existingFx of target.clip.effects) {
              if (runGen !== scopeGenRef.current) return;
              await studio.removeClipEffect(existingFx.id);
            }
            for (const nextFx of applied.clip.effects) {
              if (runGen !== scopeGenRef.current) return;
              await studio.addClipEffect(nextFx);
            }
          }
        } else {
          deferredQueue.push({
            trackId: target.trackId,
            clipId: target.clip.id,
            existingEffectIds: target.clip.effects.map((fx) => fx.id),
            applied,
          });
        }
      }

      if (runGen !== scopeGenRef.current) return;

      if (deferredQueue.length > 0) {
        pendingRestoreRef.current = {
          trackId: studio.selectedTrackId,
          clipId: studio.selectedClipId,
        };
        pendingQueueRef.current = deferredQueue;
        studio.selectClip(deferredQueue[0].trackId, deferredQueue[0].clipId);
      }

      const categoryNames = CLIP_ATTRIBUTE_CATEGORIES.filter((c) => selection[c.id])
        .map((c) => c.shortLabel)
        .join("・");
      if (mountedRef.current) {
        setStatusNote(
          `${scopeLabel}（${targets.length}件）へ「${categoryNames}」を貼り付けました。`,
          true,
        );
      }
    } catch (err) {
      if (runGen === scopeGenRef.current && mountedRef.current) {
        pendingQueueRef.current = [];
        pendingRestoreRef.current = null;
        setStatusNote(
          err instanceof Error
            ? `属性の貼り付けに失敗しました: ${err.message}`
            : "属性の貼り付けに失敗しました。",
          false,
        );
      }
    } finally {
      if (
        runGen === scopeGenRef.current &&
        pendingQueueRef.current.length === 0 &&
        !processingQueuedRef.current
      ) {
        busyRef.current = false;
        if (mountedRef.current) {
          setBusy(false);
        }
      }
    }
  };

  const handlePasteSelected = () => {
    if (busyRef.current || !selectedClip || !selectedTrack) return;
    void applyPayloadToTargets(
      [{ trackId: selectedTrack.id, clip: selectedClip }],
      `「${selectedClip.name}」`,
    );
  };

  const handlePasteSameColor = () => {
    if (busyRef.current || !timeline || sameColorPasteTargets.length === 0) return;
    const targets: { trackId: string; clip: TimelineClipDto_Serialize }[] = [];
    for (const match of sameColorPasteTargets) {
      const track = timeline.tracks.find((t) => t.id === match.trackId);
      const clip = track?.clips.find((c) => c.id === match.clipId);
      if (track && clip) {
        targets.push({ trackId: track.id, clip });
      }
    }
    if (targets.length === 0) return;
    void applyPayloadToTargets(targets, `同色タグ「${effectiveSameColorMeta.shortLabel}」`);
  };

  const handlePasteSameTrack = () => {
    if (busyRef.current || !activeGapTrack || sameTrackPasteTargets.length === 0) return;
    void applyPayloadToTargets(sameTrackPasteTargets, `トラック「${activeGapTrack.name}」`);
  };

  const handleAssignTag = (tagId: ClipColorTagId) => {
    if (!selectedClip || tagId === selectedClipTagId) return;
    clipAttributesTagsActions.setClipTag(projectScopeId, selectedClip.id, tagId);
    const meta = getClipColorTagMeta(tagId);
    setStatusNote(
      tagId === "none"
        ? `「${selectedClip.name}」の色タグを解除しました。`
        : `「${selectedClip.name}」に「${meta.label}」を設定しました。`,
    );
  };

  const handleSelectSameColorClips = () => {
    setShowSameColorList(true);
    if (sameColorMatches.length === 0) {
      setStatusNote(`「${effectiveSameColorMeta.shortLabel}」のクリップが見つかりません。`);
      return;
    }
    timelineEditingStoreActions.setSelectedClips(
      sameColorMatches.map((m) => ({ trackId: m.trackId, clipId: m.clipId })),
    );
    const primary = sameColorMatches[0];
    studio.selectClip(primary.trackId, primary.clipId);
    setStatusNote(
      `「${effectiveSameColorMeta.shortLabel}」のクリップ ${sameColorMatches.length} 件を選択しました。`,
    );
  };

  const handleCloseGaps = async () => {
    if (
      busyRef.current ||
      processingQueuedRef.current ||
      pendingQueueRef.current.length > 0 ||
      !activeGapTrack ||
      closeGapsPlan.shifts.length === 0
    ) {
      return;
    }
    const runGen = scopeGenRef.current;
    busyRef.current = true;
    setBusy(true);
    try {
      for (const shift of closeGapsPlan.shifts) {
        if (runGen !== scopeGenRef.current) return;
        await studio.moveTimelineClip(shift.trackId, shift.clipId, shift.trackId, shift.toStartMs);
      }
      if (runGen !== scopeGenRef.current) return;
      if (closeGapsPlan.undoSnapshot) {
        clipAttributesTagsActions.recordGapCloseUndo(projectScopeId, closeGapsPlan.undoSnapshot);
      }
      if (mountedRef.current) {
        setStatusNote(
          `空きギャップ ${closeGapsPlan.gaps.length} 箇所（合計 ${formatGapDurationSeconds(closeGapsPlan.totalReclaimedMs)}）を詰めました。`,
          true,
        );
      }
    } catch (err) {
      if (runGen === scopeGenRef.current && mountedRef.current) {
        setStatusNote(
          err instanceof Error
            ? `ギャップ詰めに失敗しました: ${err.message}`
            : "ギャップ詰めに失敗しました。",
          false,
        );
      }
    } finally {
      if (runGen === scopeGenRef.current) {
        busyRef.current = false;
        if (mountedRef.current) {
          setBusy(false);
        }
      }
    }
  };

  const handleUndoCloseGaps = async () => {
    const undoSnap = projectState.lastGapCloseUndo;
    if (
      busyRef.current ||
      processingQueuedRef.current ||
      pendingQueueRef.current.length > 0 ||
      !undoSnap
    ) {
      return;
    }
    const runGen = scopeGenRef.current;
    busyRef.current = true;
    setBusy(true);
    try {
      const restores = buildUndoGapCloseMoves(undoSnap);
      for (const move of restores) {
        if (runGen !== scopeGenRef.current) return;
        await studio.moveTimelineClip(move.trackId, move.clipId, move.trackId, move.startMs);
      }
      if (runGen !== scopeGenRef.current) return;
      clipAttributesTagsActions.clearGapCloseUndo(projectScopeId);
      if (mountedRef.current) {
        setStatusNote(`ギャップ詰めを取り消し、元の開始位置へ戻しました。`, true);
      }
    } catch (err) {
      if (runGen === scopeGenRef.current && mountedRef.current) {
        setStatusNote(
          err instanceof Error
            ? `ギャップ詰めの取り消しに失敗しました: ${err.message}`
            : "ギャップ詰めの取り消しに失敗しました。",
          false,
        );
      }
    } finally {
      if (runGen === scopeGenRef.current) {
        busyRef.current = false;
        if (mountedRef.current) {
          setBusy(false);
        }
      }
    }
  };

  return (
    <section
      aria-label="クリップ属性・色タグ・ギャップ詰め"
      data-testid="clip-attributes-tags-panel"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || isImeComposingStudioKey(event)) {
          return;
        }
        if (sameColorListVisible) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) setShowSameColorList(false);
        } else if (statusState) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) setStatusState(null);
        }
      }}
      className="space-y-2.5 bg-[var(--bg-panel)] px-2.5 py-2 text-[10px] text-[var(--text-primary)]"
    >
      {/* 1. Selective Paste Attributes */}
      <section
        data-testid="clip-attrs-section"
        aria-label="属性コピーと選択ペースト"
        className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 p-2"
      >
        <div className="flex items-center justify-between gap-1.5">
          <span className="flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
            <ClipboardCopy className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span className="whitespace-nowrap">属性コピー＆選択ペースト</span>
          </span>
          <div className="flex shrink-0 items-center gap-1 text-[10px]">
            <button
              type="button"
              data-testid="clip-attrs-select-all-btn"
              disabled={busy}
              onClick={() => handleSelectAllCategories(true)}
              className="whitespace-nowrap rounded-[2px] px-1 py-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
            >
              全選択
            </button>
            <button
              type="button"
              data-testid="clip-attrs-clear-selection-btn"
              disabled={busy}
              onClick={() => handleSelectAllCategories(false)}
              className="whitespace-nowrap rounded-[2px] px-1 py-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
            >
              解除
            </button>
          </div>
        </div>

        <button
          type="button"
          data-testid="clip-attrs-copy-btn"
          disabled={!selectedClip || busy}
          onClick={handleCopyFromSelected}
          className="flex h-[24px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <ClipboardCopy className="h-3 w-3 shrink-0" />
          <span>選択クリップから属性をコピー</span>
        </button>

        {projectState.copiedAttributes ? (
          <div
            data-testid="clip-attrs-source-banner"
            className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px]"
          >
            <span className="min-w-0 truncate text-[var(--text-secondary)]">
              コピー元:{" "}
              <strong className="font-semibold text-[var(--text-primary)]">
                {projectState.copiedAttributes.sourceClipName}
              </strong>
            </span>
            <button
              type="button"
              data-testid="clip-attrs-clear-copied-btn"
              aria-label="コピー済み属性をクリア"
              disabled={busy}
              onClick={() => clipAttributesTagsActions.clearCopiedAttributes(projectScopeId)}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          </div>
        ) : (
          <p className="text-[10px] text-[var(--text-muted)]">
            コピー元のクリップを選んで「属性をコピー」すると、項目を選んで一括反映できます。
          </p>
        )}

        <div className="grid grid-cols-2 gap-x-1.5 gap-y-1 pt-0.5">
          {CLIP_ATTRIBUTE_CATEGORIES.map((category) => (
            <label
              key={category.id}
              data-testid={`clip-attr-option-${category.id}`}
              className="flex min-w-0 cursor-pointer items-center gap-1 rounded-[2px] px-1 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] select-none"
            >
              <input
                type="checkbox"
                data-testid={`clip-attr-checkbox-${category.id}`}
                checked={selection[category.id]}
                disabled={busy}
                onChange={() => handleToggleCategory(category.id)}
                className="h-3 w-3 shrink-0 rounded-[2px] accent-[var(--accent-focus)] disabled:cursor-not-allowed"
              />
              <span className="truncate whitespace-nowrap">{category.label}</span>
            </label>
          ))}
        </div>

        <div className="space-y-1 pt-0.5">
          <button
            type="button"
            data-testid="clip-attrs-paste-selected-btn"
            disabled={!canPaste || !selectedClip || busy}
            onClick={handlePasteSelected}
            className="flex h-[24px] w-full min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <ClipboardPaste className="h-3 w-3 shrink-0" />
            <span className="truncate">選択クリップへ貼り付け ({selectedCategoryCount}項目)</span>
          </button>

          <button
            type="button"
            data-testid="clip-attrs-paste-same-color-btn"
            disabled={!canPaste || sameColorPasteTargets.length === 0 || busy}
            onClick={handlePasteSameColor}
            className="flex h-[24px] w-full min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Tag className="h-3 w-3 shrink-0" />
            <span className="truncate">
              同色タグすべてへ一括貼り付け ({sameColorPasteTargets.length})
            </span>
          </button>

          <button
            type="button"
            data-testid="clip-attrs-paste-same-track-btn"
            disabled={!canPaste || sameTrackPasteTargets.length === 0 || busy}
            onClick={handlePasteSameTrack}
            className="flex h-[24px] w-full min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <ClipboardPaste className="h-3 w-3 shrink-0" />
            <span className="truncate">
              同トラックすべてへ一括貼り付け ({sameTrackPasteTargets.length})
            </span>
          </button>
        </div>
      </section>

      {/* 2. Clip Color Tags & Select Same Color */}
      <section
        data-testid="clip-tags-section"
        aria-label="色タグと同色選択"
        onKeyDown={(event) => {
          if (
            !showSameColorList ||
            !sameColorListVisible ||
            event.key !== "Escape" ||
            event.defaultPrevented ||
            isImeComposingStudioKey(event)
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) setShowSameColorList(false);
        }}
        className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 p-2"
      >
        <div className="flex items-center justify-between gap-1.5">
          <span className="flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
            <Tag className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
            <span className="whitespace-nowrap">色タグ＆同色選択</span>
          </span>
          <span
            data-testid="clip-tag-current-label"
            className="truncate rounded-[2px] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]"
            style={{ backgroundColor: selectedTagMeta.tintRgba }}
          >
            {selectedTagMeta.label}
          </span>
        </div>

        <fieldset
          aria-label="クリップ色タグパレット"
          className="m-0 flex flex-wrap items-center justify-between gap-1 border-0 p-0 py-0.5"
        >
          {CLIP_COLOR_TAGS.map((tag) => {
            const active = selectedClipTagId === tag.id;
            const count = tagCounts[tag.id];
            const darkCheck =
              tag.id === "orange" || tag.id === "apricot" || tag.id === "lime" || tag.id === "teal";
            return (
              <button
                key={tag.id}
                type="button"
                data-testid={`clip-tag-dot-${tag.id}`}
                aria-label={`色タグ: ${tag.label}`}
                aria-pressed={active}
                title={`${tag.label} (${count}件)`}
                disabled={!selectedClip}
                onClick={() => handleAssignTag(tag.id)}
                className={`relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-transform disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100 disabled:ring-0 ${
                  !selectedClip
                    ? "border-[var(--select-border-disabled)]"
                    : active
                      ? "scale-105 border-[var(--text-primary)] ring-2 ring-[var(--accent-focus)]"
                      : "border-[var(--border-default)] hover:scale-105 hover:border-[var(--text-primary)]"
                }`}
                style={{
                  backgroundColor: selectedClip ? tag.swatchHex : "var(--select-bg-disabled)",
                }}
              >
                {active && (
                  <Check
                    className={`h-3 w-3 ${
                      !selectedClip
                        ? "text-[var(--select-fg-disabled)]"
                        : darkCheck
                          ? "text-[#0f172a]"
                          : "text-[#ffffff]"
                    }`}
                  />
                )}
              </button>
            );
          })}
        </fieldset>

        <button
          type="button"
          data-testid="clip-tag-select-same-color-btn"
          disabled={sameColorMatches.length === 0}
          onClick={handleSelectSameColorClips}
          className="flex h-[24px] w-full min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <span className="truncate">
            同色クリップを一覧表示・選択 ({effectiveSameColorMeta.shortLabel}:{" "}
            {sameColorMatches.length}件)
          </span>
        </button>

        {sameColorListVisible && (
          <section
            data-testid="clip-tag-same-color-list"
            aria-label="同色タグクリップ一覧"
            tabIndex={-1}
            className="max-h-[84px] space-y-1 overflow-y-auto rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 outline-none focus:border-[var(--accent-focus)]"
          >
            <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
              <span>
                「{effectiveSameColorMeta.label}」一覧 ({sameColorMatches.length}件)
              </span>
              <button
                type="button"
                onClick={() => setShowSameColorList(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                閉じる
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {sameColorMatches.map((match) => {
                const isCurrent = studio.selectedClipId === match.clipId;
                return (
                  <button
                    key={`${match.trackId}-${match.clipId}`}
                    type="button"
                    data-testid={`clip-tag-match-${match.clipId}`}
                    onClick={() => studio.selectClip(match.trackId, match.clipId)}
                    className={`flex max-w-full items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] whitespace-nowrap ${
                      isCurrent
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: effectiveSameColorMeta.swatchHex }}
                    />
                    <span className="truncate">{match.clipName}</span>
                    <span className="shrink-0 font-timecode text-[10px] text-[var(--text-muted)] tabular-nums">
                      {formatRulerLabel(match.startMs)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Track Highlight Filter */}
        <div
          data-testid="clip-tag-filter-row"
          className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] pt-1.5"
        >
          <span className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--text-muted)] whitespace-nowrap">
            <Filter className="h-2.5 w-2.5" />
            <span>強調表示:</span>
          </span>
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="clip-tag-filter-all"
              aria-pressed={projectState.activeColorFilter === "all"}
              onClick={() => {
                if (projectState.activeColorFilter === "all") return;
                clipAttributesTagsActions.setActiveColorFilter(projectScopeId, "all");
              }}
              className={`h-[18px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                projectState.activeColorFilter === "all"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              すべて
            </button>
            {CLIP_COLOR_TAGS.filter((tag) => tag.id !== "none").map((tag) => {
              const active = projectState.activeColorFilter === tag.id;
              return (
                <button
                  key={tag.id}
                  type="button"
                  data-testid={`clip-tag-filter-${tag.id}`}
                  aria-label={`タイムラインで${tag.shortLabel}を強調表示`}
                  aria-pressed={active}
                  title={`${tag.label} のみ強調表示 (${tagCounts[tag.id]}件)`}
                  onClick={() =>
                    clipAttributesTagsActions.setActiveColorFilter(
                      projectScopeId,
                      active ? "all" : tag.id,
                    )
                  }
                  className={`h-4 w-4 shrink-0 rounded-full border transition-transform ${
                    active
                      ? "scale-110 border-[var(--text-primary)] ring-2 ring-[var(--accent-focus)]"
                      : "border-[var(--border-default)] hover:scale-105 hover:border-[var(--text-primary)]"
                  }`}
                  style={{ backgroundColor: tag.swatchHex }}
                />
              );
            })}
          </div>
        </div>
      </section>

      {/* 3. One-Click Ripple Close Gaps */}
      <section
        data-testid="clip-gaps-section"
        aria-label="空きギャップを一括詰め"
        className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 p-2"
      >
        <div className="flex items-center justify-between gap-1.5">
          <span className="flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
            <ArrowLeftToLine className="h-3 w-3 shrink-0 text-[var(--tone-cyan-fg)]" />
            <span className="whitespace-nowrap">空きギャップを一括詰め</span>
          </span>
          {activeGapTrack && (
            <span className="truncate text-[10px] text-[var(--text-muted)]">
              {activeGapTrack.name}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            data-testid="clip-gap-summary"
            className={`min-w-0 truncate rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
              gapAnalysis.gapCount > 0
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {gapAnalysis.gapCount > 0
              ? `空きギャップ ${gapAnalysis.gapCount}箇所・合計 ${formatGapDurationSeconds(gapAnalysis.totalGapMs)}`
              : "ギャップなし"}
          </span>

          <label className="flex shrink-0 cursor-pointer items-center gap-1 text-[10px] text-[var(--text-secondary)] whitespace-nowrap select-none">
            <input
              type="checkbox"
              data-testid="clip-gap-include-leading-toggle"
              checked={includeLeadingGap}
              onChange={(e) => setIncludeLeadingGap(e.target.checked)}
              className="h-3 w-3 rounded-[2px] accent-[var(--accent-focus)]"
            />
            <span>先頭も詰める</span>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            data-testid="clip-gap-close-btn"
            disabled={closeGapsPlan.shifts.length === 0 || busy}
            onClick={() => void handleCloseGaps()}
            className="flex h-[24px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <ArrowLeftToLine className="h-3 w-3 shrink-0" />
            <span className="truncate">ギャップを一括で詰める</span>
          </button>

          <button
            type="button"
            data-testid="clip-gap-undo-btn"
            disabled={!projectState.lastGapCloseUndo || busy}
            onClick={() => void handleUndoCloseGaps()}
            className="flex h-[24px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-3 w-3 shrink-0" />
            <span className="truncate">詰める前へ戻す</span>
          </button>
        </div>
      </section>

      {statusState && (
        <p
          role={statusState.ok ? "status" : "alert"}
          data-testid="clip-attrs-tags-status"
          className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${
            statusState.ok
              ? "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
          }`}
        >
          {statusState.message}
        </p>
      )}
    </section>
  );
}
