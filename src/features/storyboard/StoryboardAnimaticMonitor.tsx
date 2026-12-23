import {
  BookmarkCheck,
  BookOpen,
  Camera,
  Check,
  ClipboardCopy,
  Clock,
  Download,
  Film,
  GitCompareArrows,
  Pause,
  Play,
  Redo2,
  Repeat,
  Search,
  Share2,
  SkipBack,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  Volume2,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { formatTimecode } from "../../app/timecode";
import { type AnimaticCameraDisplayMode, AnimaticCameraOverlay } from "./AnimaticCameraOverlay";
import { AnimaticCameraPanel } from "./AnimaticCameraPanel";
import {
  type AnimaticCameraMotion,
  type AnimaticCameraPreset,
  cloneAnimaticCameraMotionSpec,
  createDefaultAnimaticCameraMotion,
  evaluateAnimaticCameraAtTime,
} from "./animaticCameraEngine";
import {
  type AnimaticCameraDuplicatePolicy,
  type AnimaticCameraHistory,
  createCameraHistory,
  createCustomCameraPreset,
  deleteCustomCameraPreset,
  getCutCameraMotion,
  importAnimaticCameraPackJson,
  loadAnimaticCameraProject,
  persistAnimaticCameraProject,
  pushCameraHistory,
  redoCameraHistory,
  toggleCustomCameraPresetFavorite,
  undoCameraHistory,
} from "./animaticCameraStore";
import {
  ANIMATIC_SPEED_OPTIONS,
  type AnimaticCompareSlot,
  type AnimaticDuplicatePolicy,
  type AnimaticHistory,
  type AnimaticPreset,
  type AnimaticViewSettings,
  compareAnimaticSlots,
  createAnimaticHistory,
  DEFAULT_ANIMATIC_SETTINGS,
  deleteCustomAnimaticPreset,
  exportAnimaticPresetPackJson,
  exportAnimaticQueueCsv,
  exportAnimaticQueueMarkdown,
  filterAndSortAnimaticPresets,
  importAnimaticPresetPackJson,
  loadAnimaticPresets,
  MAX_ANIMATIC_HISTORY,
  MAX_ANIMATIC_PRESET_MEMO_LENGTH,
  MAX_ANIMATIC_PRESET_NAME_LENGTH,
  pushAnimaticHistory,
  redoAnimaticHistory,
  saveAnimaticPresets,
  saveCustomAnimaticPreset,
  toggleAnimaticPresetFavorite,
  undoAnimaticHistory,
} from "./storyboardAnimaticPresetStore";
import {
  computeStoryboardTimelineLayout,
  evaluateAnimaticAtTime,
  formatDurationSecondsAndFrames,
  type StoryboardCut,
} from "./storyboardEngine";

export interface StoryboardAnimaticMonitorProps {
  projectId?: string | null;
  cuts: readonly StoryboardCut[];
  fps: number;
  playheadMs: number;
  isPlaying: boolean;
  loopPlayback: boolean;
  onSetPlayheadMs: (timeMs: number) => void;
  onTogglePlayback: () => void;
  onSetIsPlaying: (playing: boolean) => void;
  onStepCut: (delta: -1 | 1) => void;
  onSetLoopPlayback: (loop: boolean) => void;
  onSelectCut: (cutId: string) => void;
}

export function StoryboardAnimaticMonitor({
  projectId,
  cuts,
  fps,
  playheadMs,
  isPlaying,
  loopPlayback,
  onSetPlayheadMs,
  onTogglePlayback,
  onSetIsPlaying,
  onStepCut,
  onSetLoopPlayback,
  onSelectCut,
}: StoryboardAnimaticMonitorProps) {
  const layout = computeStoryboardTimelineLayout(cuts);
  const frame = evaluateAnimaticAtTime(cuts, playheadMs);
  const activeCut = frame.activeEntry?.cut ?? null;
  const playheadRef = useRef(playheadMs);
  playheadRef.current = playheadMs;

  // Animatic presets / Undo-Redo / A-B compare / 3-format share state
  const [settings, setSettings] = useState<AnimaticViewSettings>(() => ({
    ...DEFAULT_ANIMATIC_SETTINGS,
    loopPlayback,
  }));
  const [history, setHistory] = useState<AnimaticHistory>(() =>
    createAnimaticHistory({
      settings: { ...DEFAULT_ANIMATIC_SETTINGS, loopPlayback },
      playheadMs,
    }),
  );
  const [presets, setPresets] = useState<AnimaticPreset[]>(() => loadAnimaticPresets());
  const [slotA, setSlotA] = useState<AnimaticCompareSlot | null>(null);
  const [slotB, setSlotB] = useState<AnimaticCompareSlot | null>(null);
  const [activeDrawer, setActiveDrawer] = useState<"none" | "compare" | "presets" | "share">(
    "none",
  );
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetMemoInput, setPresetMemoInput] = useState("");
  const [presetSearchQuery, setPresetSearchQuery] = useState("");
  const [shareFormat, setShareFormat] = useState<"markdown" | "csv" | "json">("markdown");
  const [dupPolicy, setDupPolicy] = useState<AnimaticDuplicatePolicy>("skip");
  const [importText, setImportText] = useState("");
  const [opsNotice, setOpsNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  // Animatic Camera Work Studio state (strictly isolated per projectId)
  const [cameraPanelOpen, setCameraPanelOpen] = useState(false);
  const [cameraDisplayMode, setCameraDisplayMode] = useState<AnimaticCameraDisplayMode>("stage");
  const [cameraLoadState, setCameraLoadState] = useState(() =>
    loadAnimaticCameraProject(projectId),
  );
  const [cameraHistory, setCameraHistory] = useState<AnimaticCameraHistory>(() =>
    createCameraHistory(cameraLoadState.data.cutsById),
  );
  const [cameraCustomPresets, setCameraCustomPresets] = useState<AnimaticCameraPreset[]>(
    () => cameraLoadState.data.customPresets,
  );
  const [cameraDragPreview, setCameraDragPreview] = useState<AnimaticCameraMotion | null>(null);
  const lastCameraProjectIdRef = useRef(projectId ?? null);

  useEffect(() => {
    const normalized = projectId ?? null;
    if (lastCameraProjectIdRef.current === normalized) return;
    lastCameraProjectIdRef.current = normalized;
    const loaded = loadAnimaticCameraProject(normalized);
    setCameraLoadState(loaded);
    setCameraHistory(createCameraHistory(loaded.data.cutsById));
    setCameraCustomPresets(loaded.data.customPresets);
    setCameraDragPreview(null);
  }, [projectId]);

  const activeCameraMotion = useMemo<AnimaticCameraMotion>(() => {
    if (!activeCut) return createDefaultAnimaticCameraMotion();
    return getCutCameraMotion(cameraHistory.present, activeCut.cutId);
  }, [activeCut, cameraHistory.present]);

  const effectiveCameraMotion = cameraDragPreview ?? activeCameraMotion;
  const activeCameraEval = useMemo(
    () =>
      evaluateAnimaticCameraAtTime(
        effectiveCameraMotion,
        frame.localTimeMs,
        activeCut?.durationMs ?? 1000,
        fps,
      ),
    [effectiveCameraMotion, frame.localTimeMs, activeCut?.durationMs, fps],
  );

  const commitCameraState = (
    nextHistory: AnimaticCameraHistory,
    nextCustomPresets: AnimaticCameraPreset[],
    okMessage?: string,
  ): boolean => {
    const persisted = persistAnimaticCameraProject(projectId, {
      cutsById: nextHistory.present,
      customPresets: nextCustomPresets,
    });
    if (!persisted.ok) {
      // Atomic 3-point rollback: storage already restored; keep memory & history untouched
      setOpsNotice({
        kind: "error",
        text: persisted.error ?? "カメラワーク設定の保存に失敗したためロールバックしました。",
      });
      return false;
    }
    setCameraHistory(nextHistory);
    setCameraCustomPresets(nextCustomPresets);
    if (okMessage) {
      setOpsNotice({ kind: "ok", text: okMessage });
    }
    return true;
  };

  const handleUpdateCutCamera = (nextMotion: AnimaticCameraMotion, label?: string): boolean => {
    if (!activeCut) return false;
    if (activeCameraMotion.locked) {
      setOpsNotice({ kind: "error", text: "カメラロック中のため変更できません。" });
      return false;
    }
    const nextCuts = { ...cameraHistory.present, [activeCut.cutId]: nextMotion };
    return commitCameraState(
      pushCameraHistory(cameraHistory, nextCuts),
      cameraCustomPresets,
      label,
    );
  };

  const handleCameraDragCommit = (
    originSnapshot: AnimaticCameraMotion,
    nextMotion: AnimaticCameraMotion,
  ) => {
    if (!activeCut || originSnapshot.locked || activeCameraMotion.locked) return;
    const nextCuts = { ...cameraHistory.present, [activeCut.cutId]: nextMotion };
    commitCameraState(
      pushCameraHistory(cameraHistory, nextCuts),
      cameraCustomPresets,
      `${activeCut.cutCode} のカメラ枠を更新しました`,
    );
  };

  const handleToggleCameraLock = () => {
    if (!activeCut) return;
    const nextMotion: AnimaticCameraMotion = {
      ...activeCameraMotion,
      locked: !activeCameraMotion.locked,
    };
    const nextCuts = { ...cameraHistory.present, [activeCut.cutId]: nextMotion };
    commitCameraState(
      pushCameraHistory(cameraHistory, nextCuts),
      cameraCustomPresets,
      nextMotion.locked
        ? `${activeCut.cutCode} のカメラをロックしました`
        : `${activeCut.cutCode} のカメラロックを解除しました`,
    );
  };

  const handleResetCutCamera = () => {
    if (!activeCut) return;
    if (activeCameraMotion.locked) {
      setOpsNotice({ kind: "error", text: "カメラロック中のため初期化できません。" });
      return;
    }
    const nextCuts = {
      ...cameraHistory.present,
      [activeCut.cutId]: createDefaultAnimaticCameraMotion(),
    };
    commitCameraState(
      pushCameraHistory(cameraHistory, nextCuts),
      cameraCustomPresets,
      `${activeCut.cutCode} のカメラを FIX（固定）へ戻しました`,
    );
  };

  const handleApplyCameraPreset = (preset: AnimaticCameraPreset) => {
    if (!activeCut) return;
    if (activeCameraMotion.locked) {
      setOpsNotice({ kind: "error", text: "カメラロック中のためプリセットを適用できません。" });
      return;
    }
    const nextMotion: AnimaticCameraMotion = {
      ...cloneAnimaticCameraMotionSpec(preset.motion),
      locked: false,
      presetId: preset.id,
    };
    const nextCuts = { ...cameraHistory.present, [activeCut.cutId]: nextMotion };
    commitCameraState(
      pushCameraHistory(cameraHistory, nextCuts),
      cameraCustomPresets,
      `カメラプリセット「${preset.name}」を適用しました`,
    );
  };

  const handleSaveCustomCameraPreset = (name: string, memo: string): boolean => {
    const res = createCustomCameraPreset(cameraCustomPresets, {
      name,
      memo,
      motion: activeCameraMotion,
    });
    if (!res.ok) {
      setOpsNotice({ kind: "error", text: res.error });
      return false;
    }
    return commitCameraState(
      cameraHistory,
      res.customPresets,
      `独自カメラプリセット「${res.preset.name}」を保存しました`,
    );
  };

  const handleDeleteCustomCameraPreset = (presetId: string) => {
    const res = deleteCustomCameraPreset(cameraCustomPresets, presetId);
    if (!res.ok) {
      setOpsNotice({ kind: "error", text: res.error });
      return;
    }
    commitCameraState(cameraHistory, res.customPresets, "独自カメラプリセットを削除しました");
  };

  const handleToggleCameraFavorite = (presetId: string) => {
    const nextPresets = toggleCustomCameraPresetFavorite(cameraCustomPresets, presetId);
    commitCameraState(cameraHistory, nextPresets);
  };

  const handleCameraUndo = () => {
    if (cameraHistory.past.length === 0) return;
    const prev = undoCameraHistory(cameraHistory);
    const defaultJson = JSON.stringify(createDefaultAnimaticCameraMotion());
    for (const [cutId, curMotion] of Object.entries(cameraHistory.present)) {
      if (!curMotion.locked) continue;
      const targetJson = prev.present[cutId] ? JSON.stringify(prev.present[cutId]) : defaultJson;
      if (targetJson !== JSON.stringify(curMotion)) {
        setOpsNotice({
          kind: "error",
          text: `カメラロック中のカット（${cutId}）が変更されるため元に戻せません。`,
        });
        return;
      }
    }
    commitCameraState(prev, cameraCustomPresets, "カメラ設定を 1 手戻しました");
  };

  const handleCameraRedo = () => {
    if (cameraHistory.future.length === 0) return;
    const next = redoCameraHistory(cameraHistory);
    const defaultJson = JSON.stringify(createDefaultAnimaticCameraMotion());
    for (const [cutId, curMotion] of Object.entries(cameraHistory.present)) {
      if (!curMotion.locked) continue;
      const targetJson = next.present[cutId] ? JSON.stringify(next.present[cutId]) : defaultJson;
      if (targetJson !== JSON.stringify(curMotion)) {
        setOpsNotice({
          kind: "error",
          text: `カメラロック中のカット（${cutId}）が変更されるためやり直せません。`,
        });
        return;
      }
    }
    commitCameraState(next, cameraCustomPresets, "カメラ設定をやり直しました");
  };

  const handleImportCameraPack = (
    rawJson: string,
    policy: AnimaticCameraDuplicatePolicy,
  ): boolean => {
    const res = importAnimaticCameraPackJson(
      rawJson,
      cameraHistory.present,
      cameraCustomPresets,
      policy,
    );
    if (!res.ok) {
      setOpsNotice({ kind: "error", text: res.error });
      return false;
    }
    for (const cutId of Object.keys(res.cutsById)) {
      if (cameraHistory.present[cutId]?.locked) {
        const prevSerialized = JSON.stringify(cameraHistory.present[cutId]);
        const nextSerialized = JSON.stringify(res.cutsById[cutId]);
        if (prevSerialized !== nextSerialized) {
          setOpsNotice({
            kind: "error",
            text: `ロック中のカット（${cutId}）を上書きするため取り込みを拒否しました。`,
          });
          return false;
        }
      }
    }
    return commitCameraState(
      pushCameraHistory(cameraHistory, res.cutsById),
      res.customPresets,
      `カメラワーク取込完了（カット ${res.importedCutCount} / 新規 ${res.importedPresetCount} / 上書き ${res.overwrittenPresetCount} / 別名 ${res.renamedPresetCount} / スキップ ${res.skippedPresetCount}）`,
    );
  };

  const effectiveSettings = useMemo<AnimaticViewSettings>(
    () => ({ ...settings, loopPlayback }),
    [settings, loopPlayback],
  );

  const updateSettings = (next: AnimaticViewSettings, targetPlayhead = playheadMs) => {
    setSettings(next);
    if (next.loopPlayback !== loopPlayback) {
      onSetLoopPlayback(next.loopPlayback);
    }
    if (Math.round(targetPlayhead) !== Math.round(playheadMs)) {
      onSetPlayheadMs(targetPlayhead);
      const nextFrame = evaluateAnimaticAtTime(cuts, targetPlayhead);
      if (nextFrame.activeEntry) onSelectCut(nextFrame.activeEntry.cut.cutId);
    }
    setHistory((prev) => pushAnimaticHistory(prev, { settings: next, playheadMs: targetPlayhead }));
  };

  useEffect(() => {
    if (!isPlaying || layout.totalDurationMs <= 0) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const deltaMs = Math.max(0, Math.min(200, now - lastTs)) * effectiveSettings.playbackSpeed;
      lastTs = now;
      const nextMs = playheadRef.current + deltaMs;
      if (nextMs >= layout.totalDurationMs) {
        if (loopPlayback) {
          onSetPlayheadMs(nextMs % layout.totalDurationMs);
        } else {
          onSetPlayheadMs(layout.totalDurationMs);
          onSetIsPlaying(false);
          return;
        }
      } else {
        onSetPlayheadMs(nextMs);
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [
    isPlaying,
    layout.totalDurationMs,
    loopPlayback,
    effectiveSettings.playbackSpeed,
    onSetIsPlaying,
    onSetPlayheadMs,
  ]);

  const filteredPresets = useMemo(
    () => filterAndSortAnimaticPresets(presets, presetSearchQuery),
    [presets, presetSearchQuery],
  );
  const compareResult = useMemo(
    () => (slotA && slotB ? compareAnimaticSlots(slotA, slotB) : null),
    [slotA, slotB],
  );
  const queueMd = useMemo(
    () => exportAnimaticQueueMarkdown(cuts, fps, presets),
    [cuts, fps, presets],
  );
  const queueCsv = useMemo(() => exportAnimaticQueueCsv(cuts, fps, presets), [cuts, fps, presets]);
  const presetPack = useMemo(() => exportAnimaticPresetPackJson(presets), [presets]);
  const activeShareText =
    shareFormat === "markdown" ? queueMd : shareFormat === "csv" ? queueCsv : presetPack.json;

  const persistPresets = (nextList: AnimaticPreset[]) => {
    setPresets(nextList);
    saveAnimaticPresets(nextList);
  };

  const handleSavePreset = () => {
    const res = saveCustomAnimaticPreset(presets, {
      name: presetNameInput,
      memo: presetMemoInput,
      settings: effectiveSettings,
    });
    if (!res.saved) {
      setOpsNotice({ kind: "error", text: res.error ?? "基準を保存できませんでした" });
      return;
    }
    persistPresets(res.presets);
    setPresetNameInput("");
    setPresetMemoInput("");
    setOpsNotice({ kind: "ok", text: `試写基準「${res.saved.name}」を保存しました` });
  };

  const handleDeletePreset = (id: string, name: string) => {
    const res = deleteCustomAnimaticPreset(presets, id);
    if (!res.deleted) {
      setOpsNotice({ kind: "error", text: res.error ?? "この基準は削除できません" });
      return;
    }
    persistPresets(res.presets);
    setOpsNotice({ kind: "ok", text: `試写基準「${name}」を削除しました` });
  };

  const handleCaptureSlot = (slot: "A" | "B") => {
    const snap: AnimaticCompareSlot = {
      settings: effectiveSettings,
      playheadMs: frame.timeMs,
      activeCutCode: activeCut?.cutCode ?? "",
      capturedAt: new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }),
    };
    if (slot === "A") setSlotA(snap);
    else setSlotB(snap);
    setOpsNotice({ kind: "ok", text: `現在の試写状態を案 ${slot} に記憶しました` });
  };

  const handleRecallSlot = (slot: "A" | "B") => {
    const target = slot === "A" ? slotA : slotB;
    if (!target) return;
    updateSettings(target.settings, target.playheadMs);
    setOpsNotice({ kind: "ok", text: `案 ${slot} の試写状態を呼び出しました` });
  };

  const handleUndo = () => {
    if (history.past.length === 0) return;
    const nextHist = undoAnimaticHistory(history);
    setHistory(nextHist);
    setSettings(nextHist.present.settings);
    onSetLoopPlayback(nextHist.present.settings.loopPlayback);
    onSetPlayheadMs(nextHist.present.playheadMs);
    setOpsNotice({ kind: "ok", text: "試写設定を 1 手戻しました" });
  };

  const handleRedo = () => {
    if (history.future.length === 0) return;
    const nextHist = redoAnimaticHistory(history);
    setHistory(nextHist);
    setSettings(nextHist.present.settings);
    onSetLoopPlayback(nextHist.present.settings.loopPlayback);
    onSetPlayheadMs(nextHist.present.playheadMs);
    setOpsNotice({ kind: "ok", text: "試写設定をやり直しました" });
  };

  const triggerDownload = (filename: string, content: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(activeShareText);
      setCopiedShare(true);
      setOpsNotice({
        kind: "ok",
        text:
          shareFormat === "json" && presetPack.customCount === 0
            ? "空の試写基準パック JSON をコピーしました（独自 0 件）"
            : "共有データをクリップボードへコピーしました",
      });
      window.setTimeout(() => setCopiedShare(false), 1800);
    } catch {
      setOpsNotice({
        kind: "error",
        text: "コピーに失敗しました。プレビューから選択してください",
      });
    }
  };

  const handleDownloadShare = () => {
    if (shareFormat === "markdown") {
      triggerDownload("animatic-cue-sheet.md", queueMd, "text/markdown;charset=utf-8");
      setOpsNotice({ kind: "ok", text: "試写キューシート Markdown を保存しました" });
    } else if (shareFormat === "csv") {
      triggerDownload("animatic-cue-sheet.csv", `\uFEFF${queueCsv}`, "text/csv;charset=utf-8");
      setOpsNotice({ kind: "ok", text: "試写キューシート CSV を保存しました" });
    } else {
      triggerDownload("animatic-presets.json", presetPack.json, "application/json;charset=utf-8");
      setOpsNotice({
        kind: "ok",
        text:
          presetPack.customCount === 0
            ? "空の試写基準パック JSON を保存しました（独自 0 件）"
            : `試写基準パック JSON（独自 ${presetPack.customCount} 件）を保存しました`,
      });
    }
  };

  const handleImportPack = () => {
    const res = importAnimaticPresetPackJson(importText, presets, dupPolicy);
    if (!res.ok) {
      setOpsNotice({ kind: "error", text: res.error ?? "取り込みに失敗しました" });
      return;
    }
    persistPresets(res.presets);
    setImportText("");
    setOpsNotice({
      kind: "ok",
      text: `取り込み完了（新規 ${res.imported} / 上書き ${res.overwritten} / 別名 ${res.renamed} / スキップ ${res.skipped}）`,
    });
  };

  const handleImportFile = (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportText(reader.result);
        setOpsNotice({ kind: "ok", text: "JSON を読み込みました。「取込実行」を押してください" });
      }
    };
    reader.onerror = () =>
      setOpsNotice({ kind: "error", text: "ファイルの読み込みに失敗しました" });
    reader.readAsText(file, "utf-8");
    ev.target.value = "";
  };

  const toggleDrawer = (target: "compare" | "presets" | "share") => {
    setCameraPanelOpen(false);
    setActiveDrawer((prev) => (prev === target ? "none" : target));
  };

  const toggleCameraPanel = () => {
    setActiveDrawer("none");
    setCameraPanelOpen((prev) => !prev);
  };

  const handleScrub = (rawValue: string) => {
    const next = Number(rawValue);
    if (Number.isFinite(next)) {
      onSetPlayheadMs(next);
      const nextFrame = evaluateAnimaticAtTime(cuts, next);
      if (nextFrame.activeEntry) {
        onSelectCut(nextFrame.activeEntry.cut.cutId);
      }
    }
  };

  return (
    <section
      data-testid="storyboard-animatic-monitor"
      aria-label="アニマティック仮再生モニター"
      className="flex min-h-[300px] min-w-0 flex-1 flex-col overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-canvas)] md:min-h-0 md:border-b-0 md:border-r"
    >
      {/* Compact Monitor Header */}
      <div className="flex h-[28px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <Film className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.6} />
          <span className="truncate font-semibold text-[var(--text-primary)]">
            仮再生モニター（アニマティック）
          </span>
          {activeCut && frame.activeEntry && (
            <span
              data-testid="animatic-active-cut-badge"
              className="shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0 text-[10px] font-semibold tabular-nums text-[var(--text-primary)]"
            >
              #{frame.activeEntry.index + 1} · {activeCut.cutCode}
            </span>
          )}
          {activeCut && (
            <span
              data-testid="animatic-media-mode-badge"
              className={`shrink-0 rounded-[2px] border px-1.5 py-0 text-[10px] font-semibold ${
                frame.isFinalMedia
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              }`}
            >
              {frame.isFinalMedia ? "本番素材" : "仮絵（ラフ）"}
            </span>
          )}
          {activeCut?.storyContext?.isFlashback && (
            <span
              data-testid="animatic-flashback-badge"
              className="hidden shrink-0 items-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0 text-[10px] font-semibold text-[var(--tone-amber-fg)] sm:inline-flex"
            >
              <Clock className="h-2.5 w-2.5" />
              回想 · {activeCut.storyContext.storyTimeLabel || "別時点"}
            </span>
          )}
        </div>
        <span
          data-testid="animatic-timecode"
          className="font-timecode shrink-0 text-[11px] text-[var(--text-secondary)]"
        >
          {formatTimecode(frame.timeMs, fps)} / {formatTimecode(layout.totalDurationMs, fps)}
        </span>
      </div>

      {/* Single unified opaque status/alert strip (zero overlap with stage image/text) */}
      {opsNotice && activeDrawer === "none" && (
        <div
          data-testid="animatic-ops-notice"
          role={opsNotice.kind === "error" ? "alert" : "status"}
          className={`flex shrink-0 items-center justify-between gap-2 border-b px-2.5 py-1 text-[10px] font-medium bg-[var(--bg-panel)] ${
            opsNotice.kind === "error"
              ? "border-[var(--btn-danger-border)] text-[var(--status-danger)]"
              : "border-[var(--tone-emerald-border)] text-[var(--status-ok)]"
          }`}
        >
          <span className="truncate">{opsNotice.text}</span>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={() => setOpsNotice(null)}
            className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            ×
          </button>
        </div>
      )}

      {/* 16:9 Stage Viewport (100% theme-linked) */}
      <div
        data-testid="animatic-stage-viewport"
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--bg-canvas)] p-2"
      >
        {activeCut ? (
          <div className="relative flex h-full max-h-full w-full max-w-full items-center justify-center">
            <div className="relative aspect-video max-h-full max-w-full overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-md">
              <img
                data-testid="animatic-stage-image"
                src={frame.activeVisualUrl}
                alt={`${activeCut.cutCode} ${activeCut.title}`}
                style={
                  cameraDisplayMode === "camera"
                    ? {
                        transform: activeCameraEval.viewportTransformCss,
                        transformOrigin: "50% 50%",
                      }
                    : undefined
                }
                className="h-full w-full object-contain"
              />

              <AnimaticCameraOverlay
                key={`${projectId ?? "default"}:${activeCut.cutId}`}
                ownerKey={`${projectId ?? "default"}:${activeCut.cutId}`}
                displayMode={cameraDisplayMode}
                motion={activeCameraMotion}
                evaluation={activeCameraEval}
                cutCode={activeCut.cutCode}
                onDragCommit={handleCameraDragCommit}
                onDragPreviewChange={setCameraDragPreview}
                onLockedDragAttempt={() =>
                  setOpsNotice({ kind: "error", text: "カメラロック中のため移動できません。" })
                }
              />

              {/* Top-left cut info overlay (solid opaque backing) */}
              {effectiveSettings.showInfoOverlay && (
                <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap items-center gap-1">
                  <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] shadow">
                    {activeCut.cutCode} · {activeCut.title}
                  </span>
                  <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)] shadow">
                    {formatDurationSecondsAndFrames(activeCut.durationMs, fps)}
                  </span>
                </div>
              )}

              {/* Top-right story time chip when linked (solid opaque backing) */}
              {effectiveSettings.showInfoOverlay && activeCut.storyContext && (
                <div className="pointer-events-none absolute right-2 top-2 flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] shadow">
                  <BookOpen className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                  <span className="max-w-[200px] truncate">
                    {activeCut.storyContext.storyTimeLabel ||
                      activeCut.storyContext.scriptSceneLabel}
                  </span>
                </div>
              )}

              {/* Bottom dialogue subtitle overlay (solid opaque backing) */}
              {effectiveSettings.showDialogueOverlay && activeCut.dialogue.trim() && (
                <div className="pointer-events-none absolute inset-x-3 bottom-2.5 flex justify-center">
                  <div
                    data-testid="animatic-dialogue-overlay"
                    className="max-w-[92%] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-center text-[12px] font-medium leading-snug text-[var(--text-primary)] shadow"
                  >
                    {activeCut.dialogue}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1.5 text-center text-[12px] text-[var(--text-secondary)]">
            <Sparkles className="h-5 w-5" />
            <span>カットがありません。下の「絵からカット追加」から始めてください。</span>
          </div>
        )}

        {/* Camera Work Studio Floating Panel */}
        {activeCut && (
          <AnimaticCameraPanel
            open={cameraPanelOpen}
            cuts={cuts}
            activeCut={activeCut}
            cutsById={cameraHistory.present}
            motion={activeCameraMotion}
            customPresets={cameraCustomPresets}
            fps={fps}
            displayMode={cameraDisplayMode}
            canUndo={cameraHistory.past.length > 0}
            canRedo={cameraHistory.future.length > 0}
            undoCount={cameraHistory.past.length}
            storageWarning={cameraLoadState.warning}
            onClose={() => setCameraPanelOpen(false)}
            onChangeDisplayMode={setCameraDisplayMode}
            onUpdateMotion={handleUpdateCutCamera}
            onToggleLock={handleToggleCameraLock}
            onResetCut={handleResetCutCamera}
            onApplyPreset={handleApplyCameraPreset}
            onSaveCustomPreset={handleSaveCustomCameraPreset}
            onDeleteCustomPreset={handleDeleteCustomCameraPreset}
            onToggleFavoritePreset={handleToggleCameraFavorite}
            onUndo={handleCameraUndo}
            onRedo={handleCameraRedo}
            onImportPackJson={handleImportCameraPack}
            onNotify={setOpsNotice}
          />
        )}

        {/* Floating Drawer Overlay (keeps 16:9 stage uncrushed even at 1366x768) */}
        {activeDrawer !== "none" && (
          <div
            data-testid={`animatic-${activeDrawer}-drawer`}
            className="absolute right-2 top-2 z-20 flex max-h-[calc(100%-16px)] w-[390px] max-w-[calc(100%-16px)] flex-col gap-2 overflow-y-auto rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[10px] text-[var(--text-primary)] shadow-lg"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
              <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                {activeDrawer === "compare"
                  ? "試写確認 2 案比較（A/B）"
                  : activeDrawer === "presets"
                    ? "試写確認基準管理"
                    : "試写キューシート・基準パック共有"}
              </span>
              <button
                type="button"
                onClick={() => setActiveDrawer("none")}
                className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                閉じる
              </button>
            </div>

            {opsNotice && (
              <div
                data-testid="animatic-ops-notice"
                role={opsNotice.kind === "error" ? "alert" : "status"}
                className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                  opsNotice.kind === "error"
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {opsNotice.text}
              </div>
            )}

            {activeDrawer === "compare" && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span
                    data-testid="animatic-compare-diff-badge"
                    className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--tone-blue-fg)]"
                  >
                    {compareResult ? `差分 ${compareResult.diffCount}項目` : "差分 0項目"}
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      data-testid="animatic-capture-a-btn"
                      onClick={() => handleCaptureSlot("A")}
                      className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      案 A 記録
                    </button>
                    <button
                      type="button"
                      data-testid="animatic-recall-a-btn"
                      disabled={!slotA}
                      onClick={() => handleRecallSlot("A")}
                      className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                    >
                      案 A 呼出
                    </button>
                    <button
                      type="button"
                      data-testid="animatic-capture-b-btn"
                      onClick={() => handleCaptureSlot("B")}
                      className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      案 B 記録
                    </button>
                    <button
                      type="button"
                      data-testid="animatic-recall-b-btn"
                      disabled={!slotB}
                      onClick={() => handleRecallSlot("B")}
                      className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                    >
                      案 B 呼出
                    </button>
                  </div>
                </div>
                {compareResult ? (
                  <div className="divide-y divide-[var(--border-subtle)] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                    {compareResult.items.map((item) => (
                      <div
                        key={item.key}
                        className={`flex items-center justify-between gap-2 px-2 py-1 ${
                          item.changed ? "bg-[var(--tone-blue-bg)]" : ""
                        }`}
                      >
                        <span className="font-medium text-[var(--text-primary)]">{item.label}</span>
                        <span className="tabular-nums text-[var(--text-secondary)]">
                          {item.valueA} → {item.valueB}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
                    案 A・案 B を記録すると速度差・表示差・再生位置差を比較できます。
                  </p>
                )}
              </div>
            )}

            {activeDrawer === "presets" && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                  <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>試写速度</span>
                    <select
                      data-testid="animatic-speed-select"
                      value={effectiveSettings.playbackSpeed}
                      onChange={(e) =>
                        updateSettings({
                          ...effectiveSettings,
                          playbackSpeed: Number(e.target.value),
                        })
                      }
                      className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)]"
                    >
                      {ANIMATIC_SPEED_OPTIONS.map((sp) => (
                        <option key={sp} value={sp}>
                          {sp}×
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="flex flex-col justify-end gap-1">
                    <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        checked={effectiveSettings.showInfoOverlay}
                        onChange={(e) =>
                          updateSettings({
                            ...effectiveSettings,
                            showInfoOverlay: e.target.checked,
                          })
                        }
                      />
                      <span>情報チップ</span>
                    </label>
                    <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        checked={effectiveSettings.showDialogueOverlay}
                        onChange={(e) =>
                          updateSettings({
                            ...effectiveSettings,
                            showDialogueOverlay: e.target.checked,
                          })
                        }
                      />
                      <span>字幕表示</span>
                    </label>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <input
                    type="text"
                    maxLength={MAX_ANIMATIC_PRESET_NAME_LENGTH}
                    data-testid="animatic-preset-name-input"
                    placeholder="基準名（例: 監督チェック）"
                    value={presetNameInput}
                    onChange={(e) => setPresetNameInput(e.target.value)}
                    className="h-[22px] min-w-[130px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                  />
                  <input
                    type="text"
                    maxLength={MAX_ANIMATIC_PRESET_MEMO_LENGTH}
                    data-testid="animatic-preset-memo-input"
                    placeholder="メモ（任意）"
                    value={presetMemoInput}
                    onChange={(e) => setPresetMemoInput(e.target.value)}
                    className="h-[22px] min-w-[100px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                  />
                  <button
                    type="button"
                    data-testid="animatic-preset-save-btn"
                    onClick={handleSavePreset}
                    className="h-[22px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    保存
                  </button>
                </div>

                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-secondary)]" />
                  <input
                    type="search"
                    data-testid="animatic-preset-search-input"
                    placeholder="試写基準名・メモを検索"
                    value={presetSearchQuery}
                    onChange={(e) => setPresetSearchQuery(e.target.value)}
                    className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                  />
                </div>

                <div className="space-y-1.5">
                  {filteredPresets.map((preset) => (
                    <div
                      key={preset.id}
                      data-testid={`animatic-preset-card-${preset.id}`}
                      className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex min-w-0 items-center gap-1">
                          <button
                            type="button"
                            data-testid={`animatic-preset-fav-${preset.id}`}
                            aria-label={`${preset.name}のお気に入り切替`}
                            aria-pressed={preset.favorite}
                            onClick={() =>
                              persistPresets(toggleAnimaticPresetFavorite(presets, preset.id))
                            }
                            className={`rounded-[2px] border p-0.5 ${
                              preset.favorite
                                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            <Star
                              className="h-3 w-3"
                              fill={preset.favorite ? "currentColor" : "none"}
                            />
                          </button>
                          <span className="truncate font-semibold text-[var(--text-primary)]">
                            {preset.name}
                          </span>
                        </div>
                        <span
                          className={`shrink-0 rounded-[2px] border px-1 text-[10px] ${
                            preset.builtin
                              ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                              : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          }`}
                        >
                          {preset.builtin ? "既定" : "独自"}
                        </span>
                      </div>
                      {preset.memo && (
                        <p className="text-[10px] text-[var(--text-secondary)]">{preset.memo}</p>
                      )}
                      <div className="flex items-center justify-between gap-1">
                        <span className="tabular-nums text-[10px] text-[var(--text-secondary)]">
                          {preset.settings.playbackSpeed}× /{" "}
                          {preset.settings.loopPlayback ? "ループ" : "1回"} /{" "}
                          {preset.settings.showInfoOverlay ? "情報ON" : "情報OFF"}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            data-testid={`animatic-preset-apply-${preset.id}`}
                            onClick={() => {
                              updateSettings(preset.settings);
                              setOpsNotice({
                                kind: "ok",
                                text: `「${preset.name}」を適用しました`,
                              });
                            }}
                            className="h-[20px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            適用
                          </button>
                          <button
                            type="button"
                            data-testid={`animatic-preset-delete-${preset.id}`}
                            disabled={preset.builtin}
                            title={
                              preset.builtin
                                ? "既定の試写基準は削除保護されています"
                                : `${preset.name}を削除`
                            }
                            onClick={() => handleDeletePreset(preset.id, preset.name)}
                            className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                            <span>削除</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {activeDrawer === "share" && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
                    {(["markdown", "csv", "json"] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        data-testid={`animatic-share-tab-${fmt}`}
                        aria-pressed={shareFormat === fmt}
                        onClick={() => setShareFormat(fmt)}
                        className={`h-[20px] rounded-[2px] px-1.5 text-[10px] font-medium ${
                          shareFormat === fmt
                            ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {fmt === "markdown" ? "MD表" : fmt === "csv" ? "CSV表" : "JSON"}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="animatic-share-copy-btn"
                      onClick={() => void handleCopyShare()}
                      className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      {copiedShare ? (
                        <Check className="h-3 w-3 text-[var(--status-ok)]" />
                      ) : (
                        <ClipboardCopy className="h-3 w-3" />
                      )}
                      <span>{copiedShare ? "済" : "コピー"}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="animatic-share-download-btn"
                      onClick={handleDownloadShare}
                      className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Download className="h-3 w-3" />
                      <span>保存</span>
                    </button>
                  </div>
                </div>
                {shareFormat === "json" && presetPack.warning && (
                  <div
                    data-testid="animatic-share-empty-warning"
                    role="status"
                    className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                  >
                    {presetPack.warning}
                  </div>
                )}
                <pre
                  data-testid="animatic-share-preview"
                  className="max-h-[96px] min-h-[60px] w-full overflow-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
                >
                  {activeShareText}
                </pre>
                <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <label
                      htmlFor="animatic-import-policy"
                      className="text-[10px] font-medium text-[var(--text-secondary)]"
                    >
                      重複時の扱い
                    </label>
                    <select
                      id="animatic-import-policy"
                      data-testid="animatic-import-policy-select"
                      value={dupPolicy}
                      onChange={(e) => setDupPolicy(e.target.value as AnimaticDuplicatePolicy)}
                      className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
                    >
                      <option value="skip">スキップ</option>
                      <option value="overwrite">上書き（既定は保護）</option>
                      <option value="rename">別名保存</option>
                    </select>
                  </div>
                  <textarea
                    data-testid="animatic-share-import-textarea"
                    aria-label="取り込む試写基準パック JSON"
                    rows={2}
                    placeholder="試写基準パック JSON を貼り付けるかファイル選択"
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    className="w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                  />
                  <div className="flex items-center justify-end gap-1">
                    <input
                      ref={importFileRef}
                      type="file"
                      accept="application/json,.json"
                      onChange={handleImportFile}
                      className="hidden"
                    />
                    <button
                      type="button"
                      data-testid="animatic-share-file-btn"
                      onClick={() => importFileRef.current?.click()}
                      className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Upload className="h-3 w-3" />
                      <span>JSON選択</span>
                    </button>
                    <button
                      type="button"
                      data-testid="animatic-share-import-btn"
                      onClick={handleImportPack}
                      className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      取込実行
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Direction Notes & Audio Cue Strip */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11px]">
        <div className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">
          <span className="mr-1.5 font-semibold text-[var(--text-primary)]">演出指示:</span>
          <span data-testid="animatic-direction-notes">
            {activeCut?.directionNotes.trim() || "（指示メモ未入力）"}
          </span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {activeCut?.audioAttachment ? (
            <span
              data-testid="animatic-audio-badge"
              className="inline-flex max-w-[200px] items-center gap-1 truncate rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-emerald-fg)]"
            >
              <Volume2 className="h-3 w-3 shrink-0" />
              <span className="truncate">{activeCut.audioAttachment.label}</span>
            </span>
          ) : (
            <span className="text-[10px] text-[var(--text-secondary)]">音声メモなし</span>
          )}
          <span
            data-testid="animatic-history-badge"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            履歴 {history.past.length}/{MAX_ANIMATIC_HISTORY}
          </span>
          {compareResult && (
            <span
              data-testid="animatic-compare-ops-badge"
              className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--tone-blue-fg)]"
            >
              差分 {compareResult.diffCount}項目
            </span>
          )}
          <button
            type="button"
            data-testid="animatic-undo-btn"
            disabled={history.past.length === 0}
            title="試写設定を 1 手戻す"
            onClick={handleUndo}
            className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            <Undo2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            data-testid="animatic-redo-btn"
            disabled={history.future.length === 0}
            title="試写設定をやり直す"
            onClick={handleRedo}
            className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            <Redo2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            data-testid="animatic-camera-mode-quick-btn"
            aria-pressed={cameraDisplayMode === "camera"}
            title={
              cameraDisplayMode === "stage"
                ? "実カメラ画角プレビューへ切替"
                : "全体枠オーバーレイ表示へ切替"
            }
            onClick={() => setCameraDisplayMode((prev) => (prev === "stage" ? "camera" : "stage"))}
            className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
              cameraDisplayMode === "camera"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <span>{cameraDisplayMode === "camera" ? "画角" : "全体枠"}</span>
          </button>
          <button
            type="button"
            data-testid="animatic-camera-panel-toggle-btn"
            aria-expanded={cameraPanelOpen}
            onClick={toggleCameraPanel}
            className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
              cameraPanelOpen
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Camera className="h-3 w-3" />
            <span>カメラ</span>
          </button>
          <button
            type="button"
            data-testid="animatic-compare-toggle-btn"
            aria-expanded={activeDrawer === "compare"}
            onClick={() => toggleDrawer("compare")}
            className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
              activeDrawer === "compare"
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <GitCompareArrows className="h-3 w-3" />
            <span>比較</span>
          </button>
          <button
            type="button"
            data-testid="animatic-presets-toggle-btn"
            aria-expanded={activeDrawer === "presets"}
            onClick={() => toggleDrawer("presets")}
            className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
              activeDrawer === "presets"
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <BookmarkCheck className="h-3 w-3" />
            <span>基準({presets.length})</span>
          </button>
          <button
            type="button"
            data-testid="animatic-share-toggle-btn"
            aria-expanded={activeDrawer === "share"}
            onClick={() => toggleDrawer("share")}
            className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
              activeDrawer === "share"
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Share2 className="h-3 w-3" />
            <span>共有</span>
          </button>
        </div>
      </div>

      {/* Multi-Cut Proportional Scrubber & Transport Controls */}
      <div className="shrink-0 space-y-1.5 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2">
        {/* Proportional Cut Bar */}
        <div
          data-testid="animatic-cut-progress-bar"
          className="flex h-[14px] w-full overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]"
        >
          {layout.entries.map((entry) => {
            const widthPct =
              layout.totalDurationMs > 0
                ? (entry.durationMs / layout.totalDurationMs) * 100
                : 100 / Math.max(1, layout.entries.length);
            const isCurrent = frame.activeEntry?.cut.cutId === entry.cut.cutId;
            return (
              <button
                key={entry.cut.cutId}
                type="button"
                title={`${entry.cut.cutCode} ${entry.cut.title} (${(entry.durationMs / 1000).toFixed(1)}秒)`}
                onClick={() => {
                  onSetPlayheadMs(entry.startMs);
                  onSelectCut(entry.cut.cutId);
                }}
                style={{ width: `${widthPct}%` }}
                className={`flex h-full min-w-0 items-center justify-center truncate border-r border-[var(--bg-canvas)] px-1 text-[10px] font-semibold transition-colors last:border-r-0 ${
                  isCurrent
                    ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                    : entry.cut.useFinalMedia
                      ? "bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)]"
                      : entry.cut.storyContext?.isFlashback
                        ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
                        : "bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:bg-[var(--bg-active)]"
                }`}
              >
                <span className="truncate">{entry.cut.cutCode}</span>
              </button>
            );
          })}
        </div>

        {/* Fine Range Slider + Transport Row */}
        <div className="flex items-center gap-2">
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="animatic-reset-start-btn"
              title="先頭へ戻る"
              aria-label="先頭へ戻る"
              onClick={() => {
                onSetPlayheadMs(0);
                if (cuts[0]) onSelectCut(cuts[0].cutId);
              }}
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <SkipBack className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="animatic-prev-cut-btn"
              title="前のカットへ"
              aria-label="前のカットへ"
              onClick={() => onStepCut(-1)}
              className="flex h-[24px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              前カット
            </button>
            <button
              type="button"
              data-testid="animatic-play-toggle-btn"
              aria-label={isPlaying ? "仮再生を一時停止" : "仮再生を開始"}
              onClick={onTogglePlayback}
              className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{isPlaying ? "一時停止" : "仮再生"}</span>
            </button>
            <button
              type="button"
              data-testid="animatic-next-cut-btn"
              title="次のカットへ"
              aria-label="次のカットへ"
              onClick={() => onStepCut(1)}
              className="flex h-[24px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              次カット
            </button>
            <button
              type="button"
              data-testid="animatic-loop-toggle-btn"
              aria-pressed={loopPlayback}
              title="ループ再生の切替"
              aria-label="ループ再生"
              onClick={() => onSetLoopPlayback(!loopPlayback)}
              className={`flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border ${
                loopPlayback
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Repeat className="h-3.5 w-3.5" />
            </button>
          </div>

          <input
            type="range"
            data-testid="animatic-scrub-slider"
            aria-label="仮再生スクラブ位置"
            min={0}
            max={Math.max(100, layout.totalDurationMs)}
            step={50}
            value={Math.min(frame.timeMs, Math.max(100, layout.totalDurationMs))}
            onChange={(e) => handleScrub(e.target.value)}
            className="st-range min-w-0 flex-1"
          />

          <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]">
            {effectiveSettings.playbackSpeed}× · {(frame.timeMs / 1000).toFixed(1)}s /{" "}
            {(layout.totalDurationMs / 1000).toFixed(1)}s
          </span>
        </div>
      </div>
    </section>
  );
}
