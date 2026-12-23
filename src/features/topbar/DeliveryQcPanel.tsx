import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  LocateFixed,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Trash2,
  Undo2,
  Upload,
  Wrench,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createLifoSubEditorStack } from "../../app/modalFocusGuards";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import {
  BUILTIN_DELIVERY_QC_PROFILES,
  clampThresholdsForDraft,
  DELIVERY_QC_MAX_CUSTOM_PROFILES,
  DELIVERY_QC_MAX_JSON_BYTES,
  DELIVERY_QC_MIN_TRIM_DURATION_MS,
  type DeliveryQcIssue,
  type DeliveryQcProfile,
  type DeliveryQcReport,
  type DeliveryQcThresholds,
  evaluateDeliveryQc,
  exportDeliveryQcProfilePackJson,
  exportDeliveryQcReportCsv,
  exportDeliveryQcReportJson,
  exportDeliveryQcReportMarkdown,
  importDeliveryQcProfilePackJson,
  isBuiltInQcPresetId,
  orderBatchAutoFixPlans,
  type QcAutoFixPlan,
  type QcCategory,
  type QcDuplicatePolicy,
  type QcExpectedAspect,
  type QcOverallStatus,
} from "./deliveryQcEngine";
import {
  type AutoFixRollbackBatch,
  type AutoFixRollbackItem,
  createCustomQcProfile,
  createQcHistory,
  DELIVERY_QC_HISTORY_LIMIT,
  deleteCustomQcProfile,
  duplicateQcProfile,
  filterAndSortQcProfiles,
  loadDeliveryQcState,
  pushQcHistory,
  type QcHistorySnapshot,
  type QcHistoryState,
  redoQcHistory,
  saveDeliveryQcState,
  toggleCustomQcProfileFavorite,
  undoQcHistory,
  updateCustomQcProfile,
} from "./deliveryQcStore";

const BLOB_REVOKE_DELAY_MS = 1_500;
const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

type QcFilterMode = "all" | QcCategory | "fixable";
type QcDrawerId = "editor" | "report" | "share";

export interface DeliveryQcPanelProps {
  studio: StudioStateController;
  targetWidth: number;
  targetHeight: number;
  targetFps: number;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onReportChange?: (report: DeliveryQcReport) => void;
  runSignal?: number;
}

function formatMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const sec = Math.floor(safe / 1000);
  const remMs = safe % 1000;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  return `${String(min).padStart(2, "0")}:${String(remSec).padStart(2, "0")}.${String(remMs).padStart(3, "0")}`;
}

function statusBadgeClasses(status: QcOverallStatus): string {
  if (status === "pass") {
    return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
  }
  if (status === "warn") {
    return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
  }
  return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
}

function StatusIcon({ status }: { status: QcOverallStatus }) {
  if (status === "pass") return <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />;
  if (status === "warn") return <AlertTriangle className="h-3.5 w-3.5 shrink-0" />;
  return <XCircle className="h-3.5 w-3.5 shrink-0" />;
}

function categoryLabel(category: QcCategory): string {
  switch (category) {
    case "video":
      return "映像";
    case "subtitle":
      return "字幕";
    case "audio":
      return "音声";
  }
}

function findClip(
  timeline: TimelineSnapshotDto_Serialize | null,
  trackId: string,
  clipId: string,
): { track: TimelineTrackDto_Serialize; clip: TimelineClipDto_Serialize } | null {
  if (!timeline) return null;
  const track = timeline.tracks.find((t) => t.id === trackId);
  const clip = track?.clips.find((c) => c.id === clipId);
  if (!track || !clip) return null;
  return { track, clip };
}

function resolveCurrentProfile(
  activeProfileId: string,
  customProfiles: readonly DeliveryQcProfile[],
): DeliveryQcProfile {
  return (
    BUILTIN_DELIVERY_QC_PROFILES.find((p) => p.id === activeProfileId) ??
    customProfiles.find((p) => p.id === activeProfileId) ??
    BUILTIN_DELIVERY_QC_PROFILES[0]
  );
}

export function DeliveryQcPanel({
  studio,
  targetWidth,
  targetHeight,
  targetFps,
  disabled = false,
  onBusyChange,
  onReportChange,
  runSignal = 0,
}: DeliveryQcPanelProps) {
  const projectId = studio.project?.id ?? studio.timeline?.projectId ?? "";
  const projectName = studio.project?.name ?? "shitateya_project";

  const initialLoaded = useMemo(() => loadDeliveryQcState(projectId), [projectId]);
  const [customProfiles, setCustomProfiles] = useState<readonly DeliveryQcProfile[]>(
    () => initialLoaded.state.customProfiles,
  );
  const [activeProfileId, setActiveProfileId] = useState<string>(
    () => initialLoaded.state.activeProfileId,
  );
  const [draftThresholds, setDraftThresholds] = useState<DeliveryQcThresholds>(() => ({
    ...resolveCurrentProfile(
      initialLoaded.state.activeProfileId,
      initialLoaded.state.customProfiles,
    ).thresholds,
  }));
  const [history, setHistory] = useState<QcHistoryState>(() => {
    const profile = resolveCurrentProfile(
      initialLoaded.state.activeProfileId,
      initialLoaded.state.customProfiles,
    );
    return createQcHistory({
      activeProfileId: profile.id,
      customProfiles: initialLoaded.state.customProfiles,
      draftThresholds: profile.thresholds,
    });
  });

  const [alertMessage, setAlertMessage] = useState<string | null>(initialLoaded.warning);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filterMode, setFilterMode] = useState<QcFilterMode>("all");
  const [profileSearch, setProfileSearch] = useState("");
  const [favOnly, setFavOnly] = useState(false);

  const [editorOpen, setEditorOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [newProfileDesc, setNewProfileDesc] = useState("");
  const [reportText, setReportText] = useState("");
  const [reportFormat, setReportFormat] = useState<"markdown" | "csv" | "json">("markdown");
  const [shareText, setShareText] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<QcDuplicatePolicy>("skip");
  const [rollbackBatch, setRollbackBatch] = useState<AutoFixRollbackBatch | null>(null);
  const [evaluatedTick, setEvaluatedTick] = useState(0);

  const applyingHistoryRef = useRef(false);
  const prevProjectIdRef = useRef(projectId);
  const timelineRef = useRef(studio.timeline);
  timelineRef.current = studio.timeline;
  const lastErrorRef = useRef(studio.lastError);
  lastErrorRef.current = studio.lastError;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const drawerStackRef = useRef(createLifoSubEditorStack<QcDrawerId>());
  const blobCleanupsRef = useRef<Set<{ timer: ReturnType<typeof setTimeout>; url: string }>>(
    new Set(),
  );

  // StrictMode-safe blob download URL grace-period revoke & unmount cleanup
  useEffect(() => {
    const cleanups = blobCleanupsRef.current;
    return () => {
      for (const entry of cleanups) {
        clearTimeout(entry.timer);
        try {
          URL.revokeObjectURL(entry.url);
        } catch {
          // ignore
        }
      }
      cleanups.clear();
    };
  }, []);

  // Propagate busy lock to ExportModal
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  // Isolate state & clear undo/rollback snapshots when projectId switches
  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    const loaded = loadDeliveryQcState(projectId);
    const active = resolveCurrentProfile(loaded.state.activeProfileId, loaded.state.customProfiles);
    setCustomProfiles(loaded.state.customProfiles);
    setActiveProfileId(active.id);
    setDraftThresholds({ ...active.thresholds });
    setHistory(
      createQcHistory({
        activeProfileId: active.id,
        customProfiles: loaded.state.customProfiles,
        draftThresholds: active.thresholds,
      }),
    );
    setRollbackBatch(null);
    setAlertMessage(loaded.warning);
    setStatusMessage(null);
    setReportText("");
    setShareText("");
    setEditorOpen(false);
    setReportOpen(false);
    setShareOpen(false);
    drawerStackRef.current.clear();
  }, [projectId]);

  // Track sub-drawer LIFO order
  useEffect(() => {
    drawerStackRef.current.syncOpen("editor", editorOpen);
  }, [editorOpen]);
  useEffect(() => {
    drawerStackRef.current.syncOpen("report", reportOpen);
  }, [reportOpen]);
  useEffect(() => {
    drawerStackRef.current.syncOpen("share", shareOpen);
  }, [shareOpen]);

  // LIFO Escape handler for open drawers (does nothing while busy)
  const anyDrawerOpen = editorOpen || reportOpen || shareOpen;
  useEffect(() => {
    if (!anyDrawerOpen) return;
    return registerModalEscapeHandler(() => {
      if (busyRef.current) return;
      const top = drawerStackRef.current.popLatest();
      if (top === "editor") setEditorOpen(false);
      else if (top === "report") setReportOpen(false);
      else if (top === "share") setShareOpen(false);
    });
  }, [anyDrawerOpen]);

  // Push profile/threshold changes into 50-step Undo/Redo history
  useEffect(() => {
    if (applyingHistoryRef.current) {
      applyingHistoryRef.current = false;
      return;
    }
    const snap: QcHistorySnapshot = {
      activeProfileId,
      customProfiles,
      draftThresholds,
    };
    setHistory((prev) => pushQcHistory(prev, snap, DELIVERY_QC_HISTORY_LIMIT));
  }, [activeProfileId, customProfiles, draftThresholds]);

  const activeProfile = useMemo<DeliveryQcProfile>(() => {
    const base = resolveCurrentProfile(activeProfileId, customProfiles);
    return {
      ...base,
      thresholds: draftThresholds,
    };
  }, [activeProfileId, customProfiles, draftThresholds]);

  // Re-evaluate deterministically on latest studio.timeline & active thresholds
  const report = useMemo(() => {
    void evaluatedTick;
    return evaluateDeliveryQc(studio.timeline, activeProfile, {
      mediaAssets: studio.mediaAssets,
      targetWidth,
      targetHeight,
      targetFps,
    });
  }, [
    activeProfile,
    evaluatedTick,
    studio.mediaAssets,
    studio.timeline,
    targetFps,
    targetHeight,
    targetWidth,
  ]);

  useEffect(() => {
    onReportChange?.(report);
  }, [onReportChange, report]);

  useEffect(() => {
    if (runSignal > 0) {
      setEvaluatedTick((n) => n + 1);
      setStatusMessage("最新のタイムラインを再検査しました。");
    }
  }, [runSignal]);

  const filteredIssues = useMemo(() => {
    if (filterMode === "all") return report.issues;
    if (filterMode === "fixable") return report.issues.filter((i) => i.autoFix !== null);
    return report.issues.filter((i) => i.category === filterMode);
  }, [filterMode, report.issues]);

  const sortedProfiles = useMemo(
    () =>
      filterAndSortQcProfiles(BUILTIN_DELIVERY_QC_PROFILES, customProfiles, profileSearch, favOnly),
    [customProfiles, favOnly, profileSearch],
  );

  const persistState = useCallback(
    (nextActiveId: string, nextProfiles: readonly DeliveryQcProfile[]) => {
      const res = saveDeliveryQcState(projectId, {
        version: 1,
        activeProfileId: nextActiveId,
        customProfiles: nextProfiles,
      });
      if (!res.ok) {
        setAlertMessage(res.error ?? "基準の保存に失敗しました。");
        return false;
      }
      return true;
    },
    [projectId],
  );

  const handleSelectProfile = (profile: DeliveryQcProfile) => {
    setActiveProfileId(profile.id);
    setDraftThresholds({ ...profile.thresholds });
    setAlertMessage(null);
    persistState(profile.id, customProfiles);
    setStatusMessage(`基準「${profile.shortLabel}」を適用しました。`);
  };

  const handleUndoHistory = () => {
    if (busy || disabled) return;
    const res = undoQcHistory(history);
    if (!res) return;
    applyingHistoryRef.current = true;
    setHistory(res.history);
    setActiveProfileId(res.value.activeProfileId);
    setCustomProfiles(res.value.customProfiles);
    setDraftThresholds({ ...res.value.draftThresholds });
    persistState(res.value.activeProfileId, res.value.customProfiles);
    setStatusMessage("1 つ前の検査基準設定へ戻しました。");
  };

  const handleRedoHistory = () => {
    if (busy || disabled) return;
    const res = redoQcHistory(history);
    if (!res) return;
    applyingHistoryRef.current = true;
    setHistory(res.history);
    setActiveProfileId(res.value.activeProfileId);
    setCustomProfiles(res.value.customProfiles);
    setDraftThresholds({ ...res.value.draftThresholds });
    persistState(res.value.activeProfileId, res.value.customProfiles);
    setStatusMessage("戻した検査基準設定を進め直しました。");
  };

  const handleJumpToIssue = (issue: DeliveryQcIssue) => {
    studio.setPlayheadMs(issue.timeMs);
    if (issue.trackId && issue.clipId) {
      studio.selectClip(issue.trackId, issue.clipId);
    } else if (issue.cueId) {
      studio.setSelectedSubtitleCueId(issue.cueId);
    }
    setStatusMessage(`${formatMs(issue.timeMs)} へ移動しました。`);
  };

  const applySinglePlan = async (
    plan: QcAutoFixPlan,
  ): Promise<{
    status: "fixed" | "failed" | "skipped";
    rollbackItem?: AutoFixRollbackItem;
    reason?: string;
  }> => {
    const currentTimeline = timelineRef.current;
    if (!currentTimeline) {
      return { status: "skipped", reason: "タイムラインが未作成です" };
    }
    const prevErr = lastErrorRef.current;

    const didActionFail = () => lastErrorRef.current !== null && lastErrorRef.current !== prevErr;

    switch (plan.kind) {
      case "trim_clip_overlap":
      case "extend_prev_clip_gap": {
        if (!plan.clipId || plan.targetDurationMs === undefined) {
          return { status: "skipped", reason: "対象クリップ情報が不足しています" };
        }
        const hit = findClip(currentTimeline, plan.trackId, plan.clipId);
        if (!hit) return { status: "skipped", reason: "対象クリップが見つかりません" };
        if (plan.targetDurationMs < DELIVERY_QC_MIN_TRIM_DURATION_MS) {
          return { status: "skipped", reason: "100ms 未満のトリムは安全のためスキップしました" };
        }
        const prevDurationMs = hit.clip.durationMs;
        await studio.trimTimelineClip(plan.trackId, plan.clipId, {
          durationMs: plan.targetDurationMs,
        });
        if (didActionFail()) {
          return {
            status: "failed",
            reason: lastErrorRef.current ?? "クリップ長さの調整に失敗しました",
          };
        }
        return {
          status: "fixed",
          rollbackItem: {
            kind: "clip_trim",
            trackId: plan.trackId,
            clipId: plan.clipId,
            prevDurationMs,
          },
        };
      }
      case "shift_head_clip_to_zero": {
        if (!plan.clipId || plan.targetStartMs === undefined) {
          return { status: "skipped", reason: "対象クリップ情報が不足しています" };
        }
        const hit = findClip(currentTimeline, plan.trackId, plan.clipId);
        if (!hit) return { status: "skipped", reason: "対象クリップが見つかりません" };
        const prevStartMs = hit.clip.startMs;
        await studio.moveTimelineClip(plan.trackId, plan.clipId, plan.trackId, plan.targetStartMs);
        if (didActionFail()) {
          return { status: "failed", reason: lastErrorRef.current ?? "クリップ移動に失敗しました" };
        }
        return {
          status: "fixed",
          rollbackItem: {
            kind: "clip_move",
            trackId: plan.trackId,
            clipId: plan.clipId,
            prevStartMs,
          },
        };
      }
      case "mute_video_clip": {
        if (!plan.clipId) {
          return { status: "skipped", reason: "対象クリップ情報が不足しています" };
        }
        if (!studio.setClipMuted) {
          return {
            status: "skipped",
            reason: "クリップ消音アクションが未提供のため手動確認してください",
          };
        }
        const hit = findClip(currentTimeline, plan.trackId, plan.clipId);
        if (!hit) return { status: "skipped", reason: "対象クリップが見つかりません" };
        const prevMuted = hit.clip.muted;
        await studio.setClipMuted(plan.trackId, plan.clipId, true);
        if (didActionFail()) {
          return { status: "failed", reason: lastErrorRef.current ?? "クリップ消音に失敗しました" };
        }
        return {
          status: "fixed",
          rollbackItem: {
            kind: "clip_mute",
            trackId: plan.trackId,
            clipId: plan.clipId,
            prevMuted,
          },
        };
      }
      case "clamp_clip_gain":
      case "add_micro_fade": {
        if (!plan.clipId) {
          return { status: "skipped", reason: "対象クリップ情報が不足しています" };
        }
        if (!studio.setClipAudioMix) {
          return {
            status: "skipped",
            reason: "音声ミキシング調整アクションが未提供のため手動確認してください",
          };
        }
        const hit = findClip(currentTimeline, plan.trackId, plan.clipId);
        if (!hit) return { status: "skipped", reason: "対象クリップが見つかりません" };
        if (plan.kind === "add_micro_fade" && hit.clip.muted) {
          return {
            status: "skipped",
            reason: "消音済みクリップのためフェード追加をスキップしました",
          };
        }
        const prevAudioGainDb = hit.clip.audioGainDb ?? hit.clip.volumeDb ?? 0;
        const prevFadeInMs = hit.clip.fadeInMs ?? 0;
        const prevFadeOutMs = hit.clip.fadeOutMs ?? 0;
        const nextGain = plan.targetGainDb ?? prevAudioGainDb;
        const nextFadeIn = plan.targetFadeInMs ?? prevFadeInMs;
        const nextFadeOut = plan.targetFadeOutMs ?? prevFadeOutMs;
        // Preserve existing audioDsp by omitting dspPatch completely
        await studio.setClipAudioMix(plan.clipId, nextGain, nextFadeIn, nextFadeOut);
        if (didActionFail()) {
          return { status: "failed", reason: lastErrorRef.current ?? "音声調整に失敗しました" };
        }
        return {
          status: "fixed",
          rollbackItem: {
            kind: "clip_audio_mix",
            trackId: plan.trackId,
            clipId: plan.clipId,
            prevAudioGainDb,
            prevFadeInMs,
            prevFadeOutMs,
          },
        };
      }
      case "trim_subtitle_overlap":
      case "shift_subtitle_safe_zone": {
        if (!plan.cueId || !plan.targetCue || !plan.isPrimarySubtitleTrack) {
          return {
            status: "skipped",
            reason: "先頭字幕トラック以外は手動確認してください",
          };
        }
        const track = currentTimeline.tracks.find(
          (t) => t.kind === "subtitle" && t.id === plan.trackId,
        );
        const prevCue = track?.subtitleCues.find((c) => c.id === plan.cueId);
        if (!track || !prevCue) {
          return { status: "skipped", reason: "対象字幕が見つかりません" };
        }
        await studio.upsertSubtitleCue(plan.targetCue);
        if (didActionFail()) {
          return { status: "failed", reason: lastErrorRef.current ?? "字幕更新に失敗しました" };
        }
        return {
          status: "fixed",
          rollbackItem: {
            kind: "subtitle_cue",
            trackId: plan.trackId,
            cueId: plan.cueId,
            prevCue: { ...prevCue, style: { ...prevCue.style } },
          },
        };
      }
    }
  };

  const runAutoFixPlans = async (plans: readonly QcAutoFixPlan[], label: string) => {
    if (busyRef.current || disabled || plans.length === 0) return;
    setBusy(true);
    setAlertMessage(null);
    setStatusMessage(null);
    const rollbackItems: AutoFixRollbackItem[] = [];
    let fixed = 0;
    let failed = 0;
    let skipped = 0;
    let firstError: string | null = null;
    try {
      for (const plan of plans) {
        const res = await applySinglePlan(plan);
        if (res.status === "fixed") {
          fixed += 1;
          if (res.rollbackItem) rollbackItems.push(res.rollbackItem);
        } else if (res.status === "failed") {
          failed += 1;
          if (!firstError && res.reason) firstError = res.reason;
        } else {
          skipped += 1;
          if (!firstError && res.reason) firstError = res.reason;
        }
      }
      if (rollbackItems.length > 0) {
        setRollbackBatch({
          projectId,
          label,
          appliedAtIso: new Date().toISOString(),
          items: rollbackItems,
        });
      }
      setEvaluatedTick((n) => n + 1);
      if (failed > 0 || (fixed === 0 && skipped > 0)) {
        setAlertMessage(
          `修正 ${fixed} 件 / 失敗 ${failed} 件 / スキップ ${skipped} 件${firstError ? `（${firstError}）` : ""}`,
        );
      } else {
        setStatusMessage(
          `自動修正を適用しました（修正 ${fixed} 件${skipped > 0 ? ` / スキップ ${skipped} 件` : ""}）。`,
        );
      }
    } catch (err) {
      setAlertMessage(err instanceof Error ? err.message : "自動修正中にエラーが発生しました。");
    } finally {
      setBusy(false);
    }
  };

  const handleRollbackLastAutoFix = async () => {
    if (busyRef.current || disabled || !rollbackBatch) return;
    if (rollbackBatch.projectId !== projectId) {
      setRollbackBatch(null);
      setAlertMessage("別プロジェクトへ切り替わったため、取り消し情報をクリアしました。");
      return;
    }
    setBusy(true);
    setAlertMessage(null);
    setStatusMessage(null);
    let restored = 0;
    let failed = 0;
    const prevErr = lastErrorRef.current;
    try {
      const reversed = [...rollbackBatch.items].reverse();
      for (const item of reversed) {
        switch (item.kind) {
          case "clip_trim":
            await studio.trimTimelineClip(item.trackId, item.clipId, {
              durationMs: item.prevDurationMs,
            });
            break;
          case "clip_move":
            await studio.moveTimelineClip(
              item.trackId,
              item.clipId,
              item.trackId,
              item.prevStartMs,
            );
            break;
          case "clip_mute":
            if (studio.setClipMuted) {
              await studio.setClipMuted(item.trackId, item.clipId, item.prevMuted);
            } else {
              failed += 1;
              continue;
            }
            break;
          case "clip_audio_mix":
            if (studio.setClipAudioMix) {
              await studio.setClipAudioMix(
                item.clipId,
                item.prevAudioGainDb,
                item.prevFadeInMs,
                item.prevFadeOutMs,
              );
            } else {
              failed += 1;
              continue;
            }
            break;
          case "subtitle_cue":
            await studio.upsertSubtitleCue(item.prevCue);
            break;
        }
        if (lastErrorRef.current !== null && lastErrorRef.current !== prevErr) {
          failed += 1;
        } else {
          restored += 1;
        }
      }
      setEvaluatedTick((n) => n + 1);
      if (failed > 0) {
        setAlertMessage(`取り消し結果: 復元 ${restored} 件 / 失敗 ${failed} 件`);
      } else {
        setRollbackBatch(null);
        setStatusMessage(`自動修正を完全に取り消しました（${restored} 件復元）。`);
      }
    } catch (err) {
      setAlertMessage(err instanceof Error ? err.message : "取り消し中にエラーが発生しました。");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCustomProfile = () => {
    if (busy || disabled) return;
    setAlertMessage(null);
    const res = createCustomQcProfile(customProfiles, {
      name: newProfileName,
      description: newProfileDesc,
      thresholds: clampThresholdsForDraft(draftThresholds),
    });
    if (!res.ok) {
      setAlertMessage(res.error);
      return;
    }
    setCustomProfiles(res.nextProfiles);
    setActiveProfileId(res.profile.id);
    setDraftThresholds({ ...res.profile.thresholds });
    setNewProfileName("");
    setNewProfileDesc("");
    if (persistState(res.profile.id, res.nextProfiles)) {
      setStatusMessage(`独自基準「${res.profile.name}」を保存しました。`);
    }
  };

  const handleOverwriteActiveCustom = () => {
    if (busy || disabled) return;
    setAlertMessage(null);
    const res = updateCustomQcProfile(customProfiles, activeProfileId, {
      thresholds: draftThresholds,
    });
    if (!res.ok) {
      setAlertMessage(res.error);
      return;
    }
    setCustomProfiles(res.nextProfiles);
    if (persistState(activeProfileId, res.nextProfiles)) {
      setStatusMessage(`独自基準「${activeProfile.name}」を更新しました。`);
    }
  };

  const handleDuplicateActive = () => {
    if (busy || disabled) return;
    setAlertMessage(null);
    const res = duplicateQcProfile(customProfiles, activeProfile);
    if (!res.ok) {
      setAlertMessage(res.error);
      return;
    }
    setCustomProfiles(res.nextProfiles);
    setActiveProfileId(res.profile.id);
    if (persistState(res.profile.id, res.nextProfiles)) {
      setStatusMessage(`独自基準「${res.profile.name}」を複製しました。`);
    }
  };

  const handleDeleteCustom = (profileId: string) => {
    if (busy || disabled) return;
    setAlertMessage(null);
    const res = deleteCustomQcProfile(customProfiles, profileId);
    if (!res.ok) {
      setAlertMessage(res.error);
      return;
    }
    const nextActiveId =
      activeProfileId === profileId ? BUILTIN_DELIVERY_QC_PROFILES[0].id : activeProfileId;
    const nextActive = resolveCurrentProfile(nextActiveId, res.nextProfiles);
    setCustomProfiles(res.nextProfiles);
    setActiveProfileId(nextActive.id);
    setDraftThresholds({ ...nextActive.thresholds });
    if (persistState(nextActive.id, res.nextProfiles)) {
      setStatusMessage("独自基準を削除しました。");
    }
  };

  const triggerDownloadText = (content: string, filename: string, mime: string) => {
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    const entry = {
      url,
      timer: setTimeout(() => {
        blobCleanupsRef.current.delete(entry);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }, BLOB_REVOKE_DELAY_MS),
    };
    blobCleanupsRef.current.add(entry);
  };

  const generateReportContent = (fmt: "markdown" | "csv" | "json"): string => {
    if (fmt === "json") return exportDeliveryQcReportJson(projectName, report);
    if (fmt === "csv") return exportDeliveryQcReportCsv(projectName, report);
    return exportDeliveryQcReportMarkdown(projectName, report);
  };

  const handleExportReport = (fmt: "markdown" | "csv" | "json", downloadFile: boolean) => {
    setAlertMessage(null);
    const content = generateReportContent(fmt);
    setReportFormat(fmt);
    setReportText(content);
    if (downloadFile) {
      const ext = fmt === "markdown" ? "md" : fmt;
      const mime =
        fmt === "json"
          ? "application/json;charset=utf-8"
          : fmt === "csv"
            ? "text/csv;charset=utf-8"
            : "text/markdown;charset=utf-8";
      triggerDownloadText(content, `delivery_qc_report.${ext}`, mime);
      setStatusMessage(`納品前 QC レポート（${ext.toUpperCase()}）をダウンロードしました。`);
    } else {
      setStatusMessage(`納品前 QC レポート（${fmt.toUpperCase()}）を生成しました。`);
    }
  };

  const handleImportProfilePackText = (raw: string) => {
    if (busy || disabled) return;
    setAlertMessage(null);
    const res = importDeliveryQcProfilePackJson(customProfiles, raw, duplicatePolicy);
    if (!res.ok) {
      setAlertMessage(res.message);
      return;
    }
    setCustomProfiles(res.nextProfiles);
    if (persistState(activeProfileId, res.nextProfiles)) {
      setStatusMessage(res.message);
    }
  };

  const handleImportProfilePackFile = async (file: File | undefined) => {
    if (!file || busyRef.current || disabled) return;
    if (file.size > DELIVERY_QC_MAX_JSON_BYTES) {
      setAlertMessage("ファイルサイズが上限（1 MiB）を超えています。");
      return;
    }
    setBusy(true);
    setAlertMessage(null);
    try {
      const text = await file.text();
      const res = importDeliveryQcProfilePackJson(customProfiles, text, duplicatePolicy);
      if (!res.ok) {
        setAlertMessage(res.message);
        return;
      }
      setCustomProfiles(res.nextProfiles);
      if (persistState(activeProfileId, res.nextProfiles)) {
        setStatusMessage(res.message);
      }
    } catch {
      setAlertMessage("ファイルの読み込みに失敗しました。");
    } finally {
      setBusy(false);
    }
  };

  const isLocked = busy || disabled;
  const handleKeyGuard = (e: React.KeyboardEvent, onEnter?: () => void) => {
    if (isImeComposingStudioKey(e.nativeEvent) || e.repeat) return;
    if (e.key === "Enter" && onEnter) {
      e.preventDefault();
      onEnter();
    }
  };

  return (
    <div
      data-testid="delivery-qc-panel"
      className="space-y-2.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5"
    >
      {/* Top toolbar: Undo/Redo + run + drawer toggles */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="delivery-qc-undo-btn"
            disabled={isLocked || history.past.length === 0}
            onClick={handleUndoHistory}
            className={`inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Undo2 className="h-3 w-3 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="delivery-qc-redo-btn"
            disabled={isLocked || history.future.length === 0}
            onClick={handleRedoHistory}
            className={`inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Redo2 className="h-3 w-3 shrink-0" />
            <span>進む</span>
          </button>
          <span className="whitespace-nowrap px-1 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums">
            履歴 {history.past.length}/{DELIVERY_QC_HISTORY_LIMIT}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="delivery-qc-editor-toggle"
            aria-expanded={editorOpen}
            disabled={isLocked}
            onClick={() => setEditorOpen((v) => !v)}
            className={`inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
              editorOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <SlidersHorizontal className="h-3 w-3 shrink-0" />
            <span>基準編集</span>
          </button>
          <button
            type="button"
            data-testid="delivery-qc-report-toggle"
            aria-expanded={reportOpen}
            disabled={isLocked}
            onClick={() => {
              const next = !reportOpen;
              setReportOpen(next);
              if (next && !reportText) {
                setReportText(generateReportContent(reportFormat));
              }
            }}
            className={`inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
              reportOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Download className="h-3 w-3 shrink-0" />
            <span>レポート</span>
          </button>
          <button
            type="button"
            data-testid="delivery-qc-share-toggle"
            aria-expanded={shareOpen}
            disabled={isLocked}
            onClick={() => setShareOpen((v) => !v)}
            className={`inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Share2 className="h-3 w-3 shrink-0" />
            <span>基準共有</span>
          </button>
        </div>
      </div>

      {/* Single role="alert" container */}
      {alertMessage && (
        <div
          role="alert"
          data-testid="delivery-qc-alert"
          className="flex items-start gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{alertMessage}</span>
        </div>
      )}

      {statusMessage && !alertMessage && (
        <output
          data-testid="delivery-qc-status"
          className="block rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2.5 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          {statusMessage}
        </output>
      )}

      {/* Profile selector (5 built-ins + custom up to 64) */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
            <span>
              納品基準（既定 5 種 / 独自 {customProfiles.length}/{DELIVERY_QC_MAX_CUSTOM_PROFILES}{" "}
              件）
            </span>
          </div>
          <div className="flex items-center gap-1">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
              <input
                type="text"
                data-testid="delivery-qc-profile-search"
                aria-label="納品基準を検索"
                placeholder="基準検索"
                value={profileSearch}
                onKeyDown={(e) => handleKeyGuard(e)}
                onChange={(e) => setProfileSearch(e.target.value)}
                className="h-[22px] w-[112px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] pr-1.5 pl-5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
            </div>
            <button
              type="button"
              data-testid="delivery-qc-fav-filter"
              aria-pressed={favOnly}
              onClick={() => setFavOnly((v) => !v)}
              className={`inline-flex h-[22px] items-center gap-0.5 rounded-[3px] border px-1.5 text-[10px] ${
                favOnly
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Star className="h-2.5 w-2.5" />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 md:grid-cols-3">
          {sortedProfiles.map((preset) => {
            const active = preset.id === activeProfileId;
            return (
              <div
                key={preset.id}
                className={`flex min-w-0 items-center justify-between gap-1 rounded-[3px] border px-2 py-1.5 ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <button
                  type="button"
                  data-qc-preset={preset.id}
                  aria-pressed={active}
                  disabled={isLocked}
                  title={preset.description}
                  onClick={() => handleSelectProfile(preset)}
                  className={`min-w-0 flex-1 text-left ${DISABLED_BTN_CLASS}`}
                >
                  <div className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                    {preset.shortLabel}
                  </div>
                  <div className="truncate text-[10px] text-[var(--text-secondary)] tabular-nums">
                    隙間{preset.thresholds.maxAllowedBlackGapMs}ms・{preset.thresholds.maxCps}CPS・
                    {preset.thresholds.maxAudioGainDb}dB
                  </div>
                </button>
                {!preset.isBuiltIn && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      aria-label={`${preset.name}をお気に入り切替`}
                      aria-pressed={preset.favorite}
                      disabled={isLocked}
                      onClick={() => {
                        const next = toggleCustomQcProfileFavorite(customProfiles, preset.id);
                        setCustomProfiles(next);
                        persistState(activeProfileId, next);
                      }}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] ${
                        preset.favorite
                          ? "text-[var(--tone-amber-fg)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <Star className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${preset.name}を削除`}
                      disabled={isLocked}
                      onClick={() => handleDeleteCustom(preset.id)}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Collapsible Threshold Editor */}
      {editorOpen && (
        <section
          data-testid="delivery-qc-editor-drawer"
          className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>比率</span>
              <select
                aria-label="想定アスペクト比"
                value={draftThresholds.expectedAspect}
                onChange={(e) =>
                  setDraftThresholds((t) => ({
                    ...t,
                    expectedAspect: e.target.value as QcExpectedAspect,
                  }))
                }
                className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] px-1.5 text-[10px]"
              >
                <option value="16:9">16:9</option>
                <option value="9:16">9:16</option>
                <option value="any">不問</option>
              </select>
            </label>
            <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>黒隙間(ms)</span>
              <input
                type="number"
                min={0}
                max={5000}
                value={draftThresholds.maxAllowedBlackGapMs}
                onKeyDown={(e) => handleKeyGuard(e)}
                onChange={(e) =>
                  setDraftThresholds((t) => ({
                    ...t,
                    maxAllowedBlackGapMs: Number(e.target.value) || 0,
                  }))
                }
                className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums"
              />
            </label>
            <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>字幕CPS上限</span>
              <input
                type="number"
                min={1}
                max={40}
                step={0.5}
                value={draftThresholds.maxCps}
                onKeyDown={(e) => handleKeyGuard(e)}
                onChange={(e) =>
                  setDraftThresholds((t) => ({ ...t, maxCps: Number(e.target.value) || 1 }))
                }
                className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums"
              />
            </label>
            <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>音声上限(dB)</span>
              <input
                type="number"
                min={-30}
                max={12}
                step={0.5}
                value={draftThresholds.maxAudioGainDb}
                onKeyDown={(e) => handleKeyGuard(e)}
                onChange={(e) =>
                  setDraftThresholds((t) => ({
                    ...t,
                    maxAudioGainDb: Number(e.target.value) || 0,
                  }))
                }
                className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums"
              />
            </label>
            <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>最大行数</span>
              <input
                type="number"
                min={1}
                max={6}
                value={draftThresholds.maxSubtitleLines}
                onKeyDown={(e) => handleKeyGuard(e)}
                onChange={(e) =>
                  setDraftThresholds((t) => ({
                    ...t,
                    maxSubtitleLines: Number(e.target.value) || 1,
                  }))
                }
                className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums"
              />
            </label>
            <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>1行文字数</span>
              <input
                type="number"
                min={4}
                max={80}
                value={draftThresholds.maxCharsPerLine}
                onKeyDown={(e) => handleKeyGuard(e)}
                onChange={(e) =>
                  setDraftThresholds((t) => ({
                    ...t,
                    maxCharsPerLine: Number(e.target.value) || 4,
                  }))
                }
                className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums"
              />
            </label>
            <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>最大拡大(%)</span>
              <input
                type="number"
                min={100}
                max={400}
                value={draftThresholds.maxZoomPct}
                onKeyDown={(e) => handleKeyGuard(e)}
                onChange={(e) =>
                  setDraftThresholds((t) => ({
                    ...t,
                    maxZoomPct: Number(e.target.value) || 100,
                  }))
                }
                className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums"
              />
            </label>
            <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>最大尺(秒)</span>
              <input
                type="number"
                min={1}
                max={86400}
                value={draftThresholds.maxDurationSec}
                onKeyDown={(e) => handleKeyGuard(e)}
                onChange={(e) =>
                  setDraftThresholds((t) => ({
                    ...t,
                    maxDurationSec: Number(e.target.value) || 1,
                  }))
                }
                className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[10px] text-[var(--text-primary)]">
            <label className="inline-flex items-center gap-1">
              <input
                type="checkbox"
                checked={draftThresholds.checkNarrationOverlap}
                onChange={(e) =>
                  setDraftThresholds((t) => ({ ...t, checkNarrationOverlap: e.target.checked }))
                }
                className="accent-[var(--accent-focus)]"
              />
              <span>ナレーション重複</span>
            </label>
            <label className="inline-flex items-center gap-1">
              <input
                type="checkbox"
                checked={draftThresholds.warnSilence}
                onChange={(e) =>
                  setDraftThresholds((t) => ({ ...t, warnSilence: e.target.checked }))
                }
                className="accent-[var(--accent-focus)]"
              />
              <span>無音警告</span>
            </label>
            <label className="inline-flex items-center gap-1">
              <input
                type="checkbox"
                checked={draftThresholds.requireMatchingFps}
                onChange={(e) =>
                  setDraftThresholds((t) => ({ ...t, requireMatchingFps: e.target.checked }))
                }
                className="accent-[var(--accent-focus)]"
              />
              <span>FPS 一致</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2">
            <input
              type="text"
              data-testid="delivery-qc-new-profile-name"
              aria-label="独自基準名"
              placeholder="新しい独自基準名"
              value={newProfileName}
              onKeyDown={(e) => handleKeyGuard(e, handleSaveCustomProfile)}
              onChange={(e) => setNewProfileName(e.target.value)}
              className="h-[24px] min-w-[120px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)]"
            />
            <input
              type="text"
              aria-label="独自基準メモ"
              placeholder="用途メモ（任意）"
              value={newProfileDesc}
              onKeyDown={(e) => handleKeyGuard(e, handleSaveCustomProfile)}
              onChange={(e) => setNewProfileDesc(e.target.value)}
              className="h-[24px] min-w-[120px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)]"
            />
            <button
              type="button"
              data-testid="delivery-qc-save-custom-btn"
              disabled={isLocked}
              onClick={handleSaveCustomProfile}
              className={`inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
            >
              <Plus className="h-3 w-3" />
              <span>新規保存</span>
            </button>
            {!isBuiltInQcPresetId(activeProfileId) && (
              <button
                type="button"
                disabled={isLocked}
                onClick={handleOverwriteActiveCustom}
                className={`h-[24px] shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                上書き更新
              </button>
            )}
            <button
              type="button"
              disabled={isLocked}
              onClick={handleDuplicateActive}
              className={`inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Copy className="h-3 w-3" />
              <span>複製</span>
            </button>
          </div>
        </section>
      )}

      {/* Collapsible Report Drawer */}
      {reportOpen && (
        <section
          data-testid="delivery-qc-report-drawer"
          className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-medium text-[var(--text-primary)]">
              検査レポート書き出し（パス・内部識別子自動除去）
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {(["markdown", "csv", "json"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`delivery-qc-report-${fmt}-btn`}
                  disabled={isLocked}
                  onClick={() => handleExportReport(fmt, false)}
                  className={`h-[22px] rounded-[3px] border px-2 text-[10px] font-medium uppercase ${
                    reportFormat === fmt
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  {fmt}
                </button>
              ))}
              <button
                type="button"
                data-testid="delivery-qc-report-download-btn"
                disabled={isLocked}
                onClick={() => handleExportReport(reportFormat, true)}
                className={`inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] ${DISABLED_BTN_CLASS}`}
              >
                <Download className="h-3 w-3" />
                <span>保存</span>
              </button>
            </div>
          </div>
          <textarea
            data-testid="delivery-qc-report-textarea"
            aria-label="納品前 QC レポート出力"
            readOnly
            rows={4}
            value={reportText}
            className="w-full resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
          />
        </section>
      )}

      {/* Collapsible Custom Profile Share Drawer */}
      {shareOpen && (
        <section
          data-testid="delivery-qc-share-drawer"
          className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="delivery-qc-share-export-btn"
                disabled={isLocked}
                onClick={() => {
                  const res = exportDeliveryQcProfilePackJson(customProfiles);
                  if (!res.ok) {
                    setAlertMessage(res.error);
                    return;
                  }
                  setShareText(res.json);
                  setAlertMessage(null);
                  setStatusMessage("独自基準パック JSON を出力しました。");
                }}
                className={`inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Download className="h-3 w-3" />
                <span>パック書出</span>
              </button>
              <button
                type="button"
                data-testid="delivery-qc-share-import-btn"
                disabled={isLocked}
                onClick={() => handleImportProfilePackText(shareText)}
                className={`inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] ${DISABLED_BTN_CLASS}`}
              >
                <Upload className="h-3 w-3" />
                <span>JSON 取込</span>
              </button>
              <label className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                <span>ファイル選択</span>
                <input
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  disabled={isLocked}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    void handleImportProfilePackFile(file);
                  }}
                />
              </label>
            </div>
            <div className="flex items-center gap-1 text-[10px]">
              <span className="text-[var(--text-secondary)]">重複時:</span>
              {(
                [
                  { id: "skip", label: "スキップ" },
                  { id: "overwrite", label: "上書き" },
                  { id: "rename", label: "別名" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={duplicatePolicy === opt.id}
                  onClick={() => setDuplicatePolicy(opt.id)}
                  className={`h-[20px] rounded-[2px] border px-1.5 text-[10px] ${
                    duplicatePolicy === opt.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <textarea
            data-testid="delivery-qc-share-textarea"
            aria-label="独自基準パック JSON"
            rows={3}
            value={shareText}
            onChange={(e) => setShareText(e.target.value)}
            placeholder="独自基準パック JSON を貼り付け（上限 1 MiB・深さ 16・要素 10,000）"
            className="w-full resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
          />
        </section>
      )}

      {/* Score Summary & Action Row */}
      <div
        data-testid="delivery-qc-summary"
        data-qc-status={report.overallStatus}
        className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-0.5 text-[11px] font-semibold ${statusBadgeClasses(report.overallStatus)}`}
          >
            <StatusIcon status={report.overallStatus} />
            <span className="tabular-nums">
              {report.overallStatus === "pass"
                ? "合格"
                : report.overallStatus === "warn"
                  ? "要確認"
                  : "不合格"}{" "}
              {report.passRatePct}%
            </span>
          </span>
          <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] tabular-nums">
            ブロッカー {report.blockerCount}
          </span>
          <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)] tabular-nums">
            警告 {report.warningCount}
          </span>
          <span className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-emerald-fg)] tabular-nums">
            通過 {report.passedCount}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="delivery-qc-run-btn"
            disabled={isLocked}
            onClick={() => {
              setEvaluatedTick((n) => n + 1);
              setAlertMessage(null);
              setStatusMessage(`「${activeProfile.shortLabel}」で一括検査を実行しました。`);
            }}
            className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Play className="h-3 w-3" />
            <span>一括検査</span>
          </button>
          <button
            type="button"
            data-testid="delivery-qc-batch-fix-btn"
            disabled={isLocked || report.autoFixableCount === 0}
            onClick={() => {
              const ordered = orderBatchAutoFixPlans(report.issues);
              void runAutoFixPlans(ordered, "一括安全自動修正");
            }}
            className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
          >
            <Wrench className="h-3 w-3" />
            <span className="tabular-nums">一括修正 ({report.autoFixableCount})</span>
          </button>
          {rollbackBatch && rollbackBatch.projectId === projectId && (
            <button
              type="button"
              data-testid="delivery-qc-rollback-btn"
              disabled={isLocked}
              onClick={() => void handleRollbackLastAutoFix()}
              className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 text-[10px] font-medium text-[var(--tone-amber-fg)] ${DISABLED_BTN_CLASS}`}
            >
              <RotateCcw className="h-3 w-3" />
              <span>修正を取り消す</span>
            </button>
          )}
        </div>
      </div>

      {/* Category Filters */}
      <div className="flex flex-wrap items-center gap-1">
        {(
          [
            { id: "all", label: `すべて (${report.issues.length})` },
            { id: "video", label: "映像" },
            { id: "subtitle", label: "字幕" },
            { id: "audio", label: "音声" },
            { id: "fixable", label: `自動修正可 (${report.autoFixableCount})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            data-qc-filter={tab.id}
            aria-pressed={filterMode === tab.id}
            onClick={() => setFilterMode(tab.id)}
            className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-medium tabular-nums ${
              filterMode === tab.id
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Issue List */}
      {filteredIssues.length === 0 ? (
        <div
          data-testid="delivery-qc-empty"
          className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-4 text-center text-[11px] text-[var(--text-secondary)]"
        >
          {report.issues.length === 0
            ? "選択した基準に対する不備は検出されませんでした。"
            : "絞り込み条件に一致する指摘はありません。"}
        </div>
      ) : (
        <ul
          data-testid="delivery-qc-issue-list"
          className="m-0 max-h-[240px] list-none space-y-1.5 overflow-y-auto p-0 pr-0.5"
        >
          {filteredIssues.map((issue) => (
            <li
              key={issue.id}
              data-qc-issue-code={issue.code}
              data-qc-issue-severity={issue.severity}
              className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 sm:flex-row sm:items-start sm:justify-between"
            >
              <button
                type="button"
                data-testid={`qc-jump-${issue.code}`}
                onClick={() => handleJumpToIssue(issue)}
                className="min-w-0 flex-1 space-y-0.5 text-left"
              >
                <div className="flex flex-wrap items-center gap-1">
                  <span
                    className={`rounded-[2px] border px-1.5 py-0 text-[10px] font-semibold ${
                      issue.severity === "fail"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    }`}
                  >
                    {issue.severity === "fail" ? "不合格" : "警告"}
                  </span>
                  <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)]">
                    {categoryLabel(issue.category)}
                  </span>
                  <span className="inline-flex items-center gap-0.5 font-timecode text-[10px] text-[var(--accent-focus)]">
                    <LocateFixed className="h-2.5 w-2.5" />
                    {formatMs(issue.timeMs)}
                  </span>
                </div>
                <div className="text-[11px] font-medium text-[var(--text-primary)]">
                  {issue.title}
                </div>
                <div className="text-[10px] leading-snug text-[var(--text-secondary)]">
                  {issue.detail}
                </div>
              </button>
              <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
                {issue.autoFix ? (
                  <button
                    type="button"
                    data-testid={`qc-fix-${issue.code}`}
                    disabled={isLocked}
                    title={issue.autoFix.label}
                    onClick={() => {
                      if (issue.autoFix) {
                        void runAutoFixPlans([issue.autoFix], issue.autoFix.label);
                      }
                    }}
                    className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    <Wrench className="h-3 w-3 shrink-0" />
                    <span>自動修正</span>
                  </button>
                ) : (
                  <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-left text-[10px] text-[var(--text-secondary)] sm:max-w-[180px] sm:text-right">
                    {issue.manualReason ?? "手動確認"}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
