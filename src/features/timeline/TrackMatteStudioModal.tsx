import {
  AlertCircle,
  BookmarkPlus,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FileSpreadsheet,
  FileText,
  Layers2,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Sliders,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { formatRulerLabel } from "../../app/timecode";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import {
  applyTrackMatteToRgbaBuffer,
  type ClipTrackMatteSpec,
  collectTrackMatteVideoClipEntries,
  findTrackMatteModeMeta,
  isTrackMatteActive,
  MAX_TRACK_MATTE_FEATHER_PX,
  TRACK_MATTE_MODE_CATALOG,
  type TrackMatteMode,
  type TrackMattePreviewViewMode,
} from "./trackMatteMath";
import {
  BUILTIN_TRACK_MATTE_PRESETS,
  captureTrackMatteAbSlot,
  cloneTrackMatteSnapshot,
  combineAndFilterTrackMattePresets,
  compareTrackMatteSnapshots,
  createTrackMatteHistory,
  deleteTrackMattePreset,
  exportTrackMatteCsv,
  exportTrackMatteJson,
  exportTrackMatteMarkdown,
  getTrackMatteModeLabel,
  importTrackMatteJson,
  loadTrackMatteCustomPresets,
  persistTrackMatteCustomPresets,
  pushTrackMatteHistory,
  redoTrackMatteHistory,
  saveTrackMattePreset,
  TRACK_MATTE_CONFLICT_OPTIONS,
  TRACK_MATTE_HISTORY_LIMIT,
  type TrackMatteAbSlot,
  type TrackMatteConflictPolicy,
  type TrackMatteHistoryState,
  type TrackMattePresetRecord,
  type TrackMatteSnapshot,
  toggleTrackMattePresetFavorite,
  undoTrackMatteHistory,
} from "./trackMattePresetStore";
import { trackMatteStoreActions, useTrackMatteState } from "./trackMatteStore";

export interface TrackMatteStudioModalProps {
  studio: StudioStateController;
}

const PREVIEW_W = 640;
const PREVIEW_H = 360;
const DEMO_DURATION_MS = 3000;

function drawDemoBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  // 落ち着いたスタジオ背景（マットで抜かれた領域の視認用）
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#101728");
  bg.addColorStop(1, "#1b2438");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
}

function drawDemoFillLandscape(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  timeMs: number,
): void {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
  sky.addColorStop(0, "#f59e0b");
  sky.addColorStop(0.55, "#fb923c");
  sky.addColorStop(1, "#fcd34d");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h * 0.62);

  // 太陽と光の帯（時間とともに緩やかに揺らぐ風景映像）
  const shimmer = Math.sin((timeMs / 1000) * 1.4) * 18;
  ctx.fillStyle = "rgba(255, 250, 220, 0.9)";
  ctx.beginPath();
  ctx.arc(w * 0.68 + shimmer * 0.3, h * 0.3, 38, 0, Math.PI * 2);
  ctx.fill();

  // 連なる山並み
  ctx.fillStyle = "#0f766e";
  ctx.beginPath();
  ctx.moveTo(0, h * 0.64);
  ctx.lineTo(w * 0.22, h * 0.38);
  ctx.lineTo(w * 0.45, h * 0.58);
  ctx.lineTo(w * 0.72, h * 0.34);
  ctx.lineTo(w, h * 0.56);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  // 草原と水面反射
  const meadow = ctx.createLinearGradient(0, h * 0.6, 0, h);
  meadow.addColorStop(0, "#10b981");
  meadow.addColorStop(1, "#047857");
  ctx.fillStyle = meadow;
  ctx.fillRect(0, h * 0.62, w, h * 0.38);

  ctx.strokeStyle = "rgba(254, 240, 138, 0.42)";
  ctx.lineWidth = 3;
  for (let i = 0; i < 6; i += 1) {
    const y = h * (0.68 + i * 0.05);
    const sx = w * 0.16 + shimmer * (0.6 + i * 0.1);
    ctx.beginPath();
    ctx.moveTo(sx, y);
    ctx.lineTo(sx + w * 0.58, y);
    ctx.stroke();
  }
}

function drawDemoMovingTitleMatte(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  timeMs: number,
  durationMs: number,
): void {
  ctx.clearRect(0, 0, w, h);
  const progress = Math.max(0, Math.min(1, timeMs / Math.max(1, durationMs)));
  const shiftX = (progress - 0.5) * w * 0.34;
  const cx = w * 0.5 + shiftX;
  const cy = h * 0.5;

  // 柔らかい半透明の縁（アンチエイリアス＋ソフトシャドウ）を持つ動く題字＆図形
  ctx.save();
  ctx.shadowColor = "rgba(255, 255, 255, 0.85)";
  ctx.shadowBlur = 10;
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = '900 112px "Noto Sans JP", system-ui, sans-serif';
  ctx.fillText("題字", cx, cy - 12);

  // 添えられた角丸バー図形（移動する帯）
  const barW = 240;
  const barH = 30;
  ctx.beginPath();
  ctx.roundRect(cx - barW * 0.5, cy + 56, barW, barH, 15);
  ctx.fill();
  ctx.restore();
}

export function TrackMatteStudioModal({ studio }: TrackMatteStudioModalProps) {
  const matteState = useTrackMatteState();
  const [playing, setPlaying] = useState(false);
  const [activeDrawer, setActiveDrawer] = useState<"none" | "presets" | "share">("none");
  const [customPresets, setCustomPresets] = useState<readonly TrackMattePresetRecord[]>(() =>
    loadTrackMatteCustomPresets(),
  );
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetMemoInput, setPresetMemoInput] = useState("");
  const [presetSearch, setPresetSearch] = useState("");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [slotA, setSlotA] = useState<TrackMatteAbSlot | null>(null);
  const [slotB, setSlotB] = useState<TrackMatteAbSlot | null>(null);
  const [historyState, setHistoryState] = useState<TrackMatteHistoryState>(() =>
    createTrackMatteHistory(),
  );
  const [conflictPolicy, setConflictPolicy] = useState<TrackMatteConflictPolicy>("skip");
  const [shareText, setShareText] = useState("");
  const [shareFormat, setShareFormat] = useState<"md" | "csv" | "json">("json");
  const [toolFeedback, setToolFeedback] = useState<{
    readonly tone: "ok" | "warn";
    readonly text: string;
  } | null>(null);
  const lastTrackedSnapshotRef = useRef<TrackMatteSnapshot | null>(null);
  const skipHistoryRef = useRef(false);
  const modalRootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sliderDrafts = useStudioRangeSliderDrafts();
  const { cancelActive: cancelSliderDrag, isAnyDragging: isSliderDragging } = sliderDrafts;
  const open = matteState.studioModalOpen;
  const timeline = studio.timeline;
  const projectId = studio.project?.id ?? null;
  const playheadRef = useRef(studio.playheadMs);
  playheadRef.current = studio.playheadMs;
  const setPlayheadMsRef = useRef(studio.setPlayheadMs);
  setPlayheadMsRef.current = studio.setPlayheadMs;

  const videoEntries = useMemo(() => collectTrackMatteVideoClipEntries(timeline), [timeline]);
  const isDemoMode = videoEntries.length < 2;
  const durationMs = Math.max(DEMO_DURATION_MS, timeline?.totalDurationMs ?? DEMO_DURATION_MS);
  const durationMsRef = useRef(durationMs);
  durationMsRef.current = durationMs;

  const selectedFillEntry = useMemo(() => {
    if (videoEntries.length === 0) return null;
    const preferred = matteState.selectedFillClipId ?? studio.selectedClipId;
    return videoEntries.find((e) => e.clip.id === preferred) ?? videoEntries[0] ?? null;
  }, [matteState.selectedFillClipId, studio.selectedClipId, videoEntries]);

  const currentSpec: ClipTrackMatteSpec | null = selectedFillEntry
    ? (matteState.clipMattes[selectedFillEntry.clip.id] ?? null)
    : null;

  const effectiveMode: TrackMatteMode = isDemoMode
    ? matteState.demoMode
    : (currentSpec?.mode ?? "alpha");
  const committedFeatherPx: number = isDemoMode
    ? matteState.demoFeatherPx
    : (currentSpec?.featherPx ?? 0);
  const featherDraftKey = isDemoMode
    ? "demo.feather"
    : `clip.${selectedFillEntry?.clip.id ?? "none"}.feather`;
  const effectiveFeatherPx: number = sliderDrafts.getValue(featherDraftKey, committedFeatherPx);
  const effectiveHideMatte: boolean = isDemoMode
    ? matteState.demoHideMatteSource
    : (currentSpec?.hideMatteSource ?? true);
  const effectiveMatteClipId: string = isDemoMode ? "" : (currentSpec?.matteClipId ?? "");

  // モーダル閉鎖時は再生停止＆未確定スライダードラッグを後続イベント抑止付きで破棄
  useEffect(() => {
    if (!open) {
      setPlaying(false);
      cancelSliderDrag(undefined, true);
    }
  }, [cancelSliderDrag, open]);

  // モード切替・対象クリップ切替・案件切替時は未確定スライダードラッグを破棄し再生を停止
  const prevTargetRef = useRef({ featherDraftKey, projectId });
  useEffect(() => {
    const projectChanged = prevTargetRef.current.projectId !== projectId;
    if (prevTargetRef.current.featherDraftKey !== featherDraftKey || projectChanged) {
      prevTargetRef.current = { featherDraftKey, projectId };
      cancelSliderDrag(undefined, true);
      if (projectChanged) {
        setPlaying(false);
      }
    }
  }, [cancelSliderDrag, featherDraftKey, projectId]);

  const eligibleMatteEntries = useMemo(
    () =>
      videoEntries.filter(
        (entry) => !selectedFillEntry || entry.clip.id !== selectedFillEntry.clip.id,
      ),
    [selectedFillEntry, videoEntries],
  );

  const matteSourceEntry = useMemo(
    () => eligibleMatteEntries.find((e) => e.clip.id === effectiveMatteClipId) ?? null,
    [effectiveMatteClipId, eligibleMatteEntries],
  );

  const visiblePresets = useMemo(
    () => combineAndFilterTrackMattePresets(customPresets, presetSearch, favoriteOnly),
    [customPresets, favoriteOnly, presetSearch],
  );

  const abComparison = useMemo(() => {
    if (!slotA || !slotB) return null;
    return compareTrackMatteSnapshots(slotA.snapshot, slotB.snapshot);
  }, [slotA, slotB]);

  useEffect(() => {
    if (!open) {
      lastTrackedSnapshotRef.current = null;
      return;
    }
    const currentSnapshot: TrackMatteSnapshot = {
      mode: effectiveMode,
      featherPx: committedFeatherPx,
      hideMatteSource: effectiveHideMatte,
      previewViewMode: matteState.previewViewMode,
    };
    if (!lastTrackedSnapshotRef.current) {
      lastTrackedSnapshotRef.current = cloneTrackMatteSnapshot(currentSnapshot);
      return;
    }
    if (skipHistoryRef.current) {
      skipHistoryRef.current = false;
      lastTrackedSnapshotRef.current = cloneTrackMatteSnapshot(currentSnapshot);
      return;
    }
    if (compareTrackMatteSnapshots(lastTrackedSnapshotRef.current, currentSnapshot).diffCount > 0) {
      const prev = lastTrackedSnapshotRef.current;
      setHistoryState((h) => pushTrackMatteHistory(h, prev));
      lastTrackedSnapshotRef.current = cloneTrackMatteSnapshot(currentSnapshot);
    }
  }, [committedFeatherPx, effectiveHideMatte, effectiveMode, matteState.previewViewMode, open]);

  useEffect(() => {
    if (!open || !playing) return;
    const stepMs = 50;
    const timer = window.setInterval(() => {
      const next = playheadRef.current + stepMs;
      const wrapped = next > durationMsRef.current ? 0 : next;
      playheadRef.current = wrapped;
      setPlayheadMsRef.current(wrapped);
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [open, playing]);

  const onCloseRef = useRef(() => {
    trackMatteStoreActions.closeStudioModal();
  });
  const isClosingRef = useRef(false);
  const backdropGuardRef = useRef<ReturnType<typeof createDualBackdropCloseGuard> | null>(null);
  if (!backdropGuardRef.current) {
    backdropGuardRef.current = createDualBackdropCloseGuard({
      isBusy: () => isClosingRef.current,
      onClose: () => {
        if (isClosingRef.current) return;
        isClosingRef.current = true;
        onCloseRef.current();
      },
    });
  }

  const prevGuardKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const key = `${open ? "1" : "0"}:${projectId ?? ""}`;
    if (prevGuardKeyRef.current !== key) {
      prevGuardKeyRef.current = key;
      isClosingRef.current = false;
      backdropGuardRef.current?.reset();
    }
    return () => {
      backdropGuardRef.current?.reset();
    };
  }, [open, projectId]);

  // 共通の Escape スタックへ登録（ドラッグ中断 → 入力欄離脱 → モーダル閉鎖の LIFO 順）
  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (isSliderDragging()) {
        cancelSliderDrag(undefined, true);
        return;
      }
      if (blurFocusedTextEntryInModal(modalRootRef.current)) {
        return;
      }
      if (isClosingRef.current) return;
      isClosingRef.current = true;
      onCloseRef.current();
    });
  }, [cancelSliderDrag, isSliderDragging, open]);

  // 単一ロジック `applyTrackMatteToRgbaBuffer` による実時間プレビュー描画
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const timeMs = Math.max(0, Math.min(durationMs, studio.playheadMs));

    const fillCanvas = document.createElement("canvas");
    fillCanvas.width = w;
    fillCanvas.height = h;
    const fillCtx = fillCanvas.getContext("2d", { willReadFrequently: true });

    const matteCanvas = document.createElement("canvas");
    matteCanvas.width = w;
    matteCanvas.height = h;
    const matteCtx = matteCanvas.getContext("2d", { willReadFrequently: true });

    if (!fillCtx || !matteCtx) return;

    // 映像側を描画（実クリップ画像があれば使用、未ロード／見本時は風景シーン）
    const fillImg = selectedFillEntry && studio.loadedImages.get(selectedFillEntry.clip.sourcePath);
    if (!isDemoMode && fillImg?.complete && fillImg.naturalWidth > 0) {
      const sc = Math.max(w / fillImg.naturalWidth, h / fillImg.naturalHeight);
      const dw = fillImg.naturalWidth * sc;
      const dh = fillImg.naturalHeight * sc;
      fillCtx.drawImage(fillImg, (w - dw) / 2, (h - dh) / 2, dw, dh);
    } else {
      drawDemoFillLandscape(fillCtx, w, h, timeMs);
    }

    // マット源を描画（実マットクリップ画像があれば独立時刻で描画、見本時は動く題字）
    let hasMatteAtTime = true;
    const matteImg = matteSourceEntry && studio.loadedImages.get(matteSourceEntry.clip.sourcePath);
    if (!isDemoMode && matteSourceEntry) {
      const mStart = matteSourceEntry.clip.startMs;
      const mEnd = mStart + matteSourceEntry.clip.durationMs;
      if (timeMs < mStart || timeMs >= mEnd) {
        hasMatteAtTime = false;
      } else if (matteImg?.complete && matteImg.naturalWidth > 0) {
        const sc = Math.max(w / matteImg.naturalWidth, h / matteImg.naturalHeight);
        const dw = matteImg.naturalWidth * sc;
        const dh = matteImg.naturalHeight * sc;
        matteCtx.drawImage(matteImg, (w - dw) / 2, (h - dh) / 2, dw, dh);
      } else {
        drawDemoMovingTitleMatte(matteCtx, w, h, timeMs - mStart, matteSourceEntry.clip.durationMs);
      }
    } else if (!isDemoMode && !matteSourceEntry) {
      hasMatteAtTime = false;
    } else {
      drawDemoMovingTitleMatte(matteCtx, w, h, timeMs, durationMs);
    }

    // 合成用の背景を先に描く
    drawDemoBackdrop(ctx, w, h);

    const activeSpec: ClipTrackMatteSpec | null = isDemoMode
      ? {
          matteClipId: "__demo_matte__",
          mode: effectiveMode,
          hideMatteSource: effectiveHideMatte,
          featherPx: effectiveFeatherPx,
          enabled: true,
        }
      : currentSpec && isTrackMatteActive(currentSpec)
        ? { ...currentSpec, featherPx: effectiveFeatherPx }
        : null;

    if (matteState.previewViewMode === "split_compare") {
      // 左半分: 適用前の元映像、右半分: トラックマット適用後
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w * 0.5, h);
      ctx.clip();
      ctx.drawImage(fillCanvas, 0, 0);
      ctx.restore();
    }

    // Rust と同一の画素合成を適用
    const fillData = fillCtx.getImageData(0, 0, w, h);
    if (activeSpec) {
      const matteData = hasMatteAtTime ? matteCtx.getImageData(0, 0, w, h).data : null;
      applyTrackMatteToRgbaBuffer(fillData.data, matteData, w, h, activeSpec, 1);
      fillCtx.putImageData(fillData, 0, 0);
    }

    if (matteState.previewViewMode === "split_compare") {
      ctx.save();
      ctx.beginPath();
      ctx.rect(w * 0.5, 0, w * 0.5, h);
      ctx.clip();
      ctx.drawImage(fillCanvas, 0, 0);
      ctx.restore();

      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w * 0.5, 0);
      ctx.lineTo(w * 0.5, h);
      ctx.stroke();

      ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
      ctx.fillRect(10, 10, 124, 24);
      ctx.fillRect(w * 0.5 + 10, 10, 140, 24);
      ctx.fillStyle = "#f8fafc";
      ctx.font = '600 11px "Noto Sans JP", system-ui, sans-serif';
      ctx.fillText("適用前の元映像", 18, 26);
      ctx.fillText("トラックマット適用後", w * 0.5 + 18, 26);
    } else {
      ctx.drawImage(fillCanvas, 0, 0);
    }

    // 確認用のマット範囲オーバーレイ（プレビュー点検専用、書き出しには一切出力されない）
    if (matteState.previewViewMode === "matte_overlay" && hasMatteAtTime) {
      ctx.save();
      ctx.globalAlpha = 0.42;
      ctx.drawImage(matteCanvas, 0, 0);
      ctx.restore();
    } else if (!effectiveHideMatte && hasMatteAtTime) {
      // ユーザーが明示的に「確認用の形も重ねて表示」を選んだ場合のみ反映
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.drawImage(matteCanvas, 0, 0);
      ctx.restore();
    }
  }, [
    currentSpec,
    durationMs,
    effectiveFeatherPx,
    effectiveHideMatte,
    effectiveMode,
    isDemoMode,
    matteSourceEntry,
    matteState.previewViewMode,
    open,
    selectedFillEntry,
    studio.loadedImages,
    studio.playheadMs,
  ]);

  if (!open) return null;

  const modeMeta = findTrackMatteModeMeta(effectiveMode);

  const currentSnapshot: TrackMatteSnapshot = {
    mode: effectiveMode,
    featherPx: committedFeatherPx,
    hideMatteSource: effectiveHideMatte,
    previewViewMode: matteState.previewViewMode,
  };

  const applyPatch = (patch: Partial<ClipTrackMatteSpec>) => {
    if (isDemoMode) {
      trackMatteStoreActions.updateDemoSettings({
        mode: patch.mode,
        featherPx: patch.featherPx,
        hideMatteSource: patch.hideMatteSource,
      });
      return;
    }
    if (!selectedFillEntry) return;
    const matteId =
      patch.matteClipId ?? currentSpec?.matteClipId ?? eligibleMatteEntries[0]?.clip.id ?? "";
    if (!matteId) return;
    trackMatteStoreActions.setClipTrackMatte(
      selectedFillEntry.clip.id,
      {
        matteClipId: matteId,
        mode: patch.mode ?? currentSpec?.mode ?? "alpha",
        hideMatteSource: patch.hideMatteSource ?? currentSpec?.hideMatteSource ?? true,
        featherPx: patch.featherPx ?? currentSpec?.featherPx ?? 0,
        enabled: patch.enabled ?? currentSpec?.enabled ?? true,
      },
      timeline,
    );
  };

  const applySnapshot = (snapshot: TrackMatteSnapshot, skipHistory: boolean) => {
    if (skipHistory) skipHistoryRef.current = true;
    applyPatch({
      mode: snapshot.mode,
      featherPx: snapshot.featherPx,
      hideMatteSource: snapshot.hideMatteSource,
    });
    trackMatteStoreActions.setPreviewViewMode(snapshot.previewViewMode);
  };

  const handleUndoHistory = () => {
    const res = undoTrackMatteHistory(historyState, currentSnapshot);
    if (!res.snapshot) return;
    setHistoryState(res.history);
    applySnapshot(res.snapshot, true);
    setToolFeedback({ tone: "ok", text: "1つ前の型抜き設定へ戻しました。" });
  };

  const handleRedoHistory = () => {
    const res = redoTrackMatteHistory(historyState, currentSnapshot);
    if (!res.snapshot) return;
    setHistoryState(res.history);
    applySnapshot(res.snapshot, true);
    setToolFeedback({ tone: "ok", text: "取り消した型抜き設定をやり直しました。" });
  };

  const handleRecordAbSlot = (label: "A" | "B") => {
    const slot = captureTrackMatteAbSlot(label, currentSnapshot);
    if (label === "A") setSlotA(slot);
    else setSlotB(slot);
    setToolFeedback({ tone: "ok", text: `型抜き案${label}を記録しました。` });
  };

  const handleApplyAbSlot = (slot: TrackMatteAbSlot | null) => {
    if (!slot) return;
    applySnapshot(slot.snapshot, false);
    setToolFeedback({ tone: "ok", text: `型抜き案${slot.label}へ切り替えました。` });
  };

  const updateAndPersistPresets = (next: readonly TrackMattePresetRecord[]) => {
    setCustomPresets(next);
    persistTrackMatteCustomPresets(next);
  };

  const handleSaveCustomPreset = () => {
    const res = saveTrackMattePreset(customPresets, {
      name: presetNameInput,
      memo: presetMemoInput,
      settings: currentSnapshot,
    });
    if (!res.ok) {
      setToolFeedback({ tone: "warn", text: res.message });
      return;
    }
    updateAndPersistPresets(res.presets);
    setPresetNameInput("");
    setPresetMemoInput("");
    setToolFeedback({ tone: "ok", text: res.message });
  };

  const handleApplyPreset = (preset: TrackMattePresetRecord) => {
    applySnapshot(preset.settings, false);
    setToolFeedback({ tone: "ok", text: `レシピ「${preset.name}」を適用しました。` });
  };

  const handleToggleFavorite = (presetId: string) => {
    updateAndPersistPresets(toggleTrackMattePresetFavorite(customPresets, presetId));
  };

  const handleDeletePreset = (presetId: string) => {
    const res = deleteTrackMattePreset(customPresets, presetId);
    if (!res.ok) {
      setToolFeedback({ tone: "warn", text: res.message });
      return;
    }
    updateAndPersistPresets(res.presets);
    setToolFeedback({ tone: "ok", text: res.message });
  };

  const targetDisplayLabel = isDemoMode
    ? "風景映像（見本）"
    : (selectedFillEntry?.displayName ?? "未選択");
  const matteDisplayLabel = isDemoMode
    ? "動く題字＋帯（見本）"
    : (matteSourceEntry?.displayName ?? "未指定");

  const handleRunExport = (format: "md" | "csv" | "json", shouldDownload: boolean) => {
    setShareFormat(format);
    const res =
      format === "md"
        ? exportTrackMatteMarkdown(
            currentSnapshot,
            targetDisplayLabel,
            matteDisplayLabel,
            customPresets,
          )
        : format === "csv"
          ? exportTrackMatteCsv(
              currentSnapshot,
              targetDisplayLabel,
              matteDisplayLabel,
              customPresets,
            )
          : exportTrackMatteJson(customPresets);
    if (!res.ok) {
      setToolFeedback({ tone: "warn", text: res.message });
      return;
    }
    setShareText(res.content);
    setToolFeedback({ tone: "ok", text: res.message });
    if (shouldDownload && typeof document !== "undefined" && typeof URL !== "undefined") {
      try {
        const mime =
          format === "csv"
            ? "text/csv;charset=utf-8"
            : format === "md"
              ? "text/markdown;charset=utf-8"
              : "application/json;charset=utf-8";
        const blob = new Blob([res.content], { type: mime });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = res.filename;
        anchor.click();
        URL.revokeObjectURL(url);
      } catch {
        setToolFeedback({
          tone: "warn",
          text: "ファイル保存に失敗しました。コピーをご利用ください。",
        });
      }
    }
  };

  const handleCopyShareText = async () => {
    if (!shareText.trim()) {
      setToolFeedback({
        tone: "warn",
        text: "先に MD表 / CSV表 / JSON のいずれかを生成してください。",
      });
      return;
    }
    try {
      await navigator.clipboard?.writeText(shareText);
      setToolFeedback({ tone: "ok", text: "出力内容をクリップボードへコピーしました。" });
    } catch {
      setToolFeedback({
        tone: "warn",
        text: "コピーに失敗しました。テキスト欄から直接コピーしてください。",
      });
    }
  };

  const handleImportJson = () => {
    if (!shareText.trim()) {
      setToolFeedback({
        tone: "warn",
        text: "取り込む JSON テキストを入力欄へ貼り付けてください。",
      });
      return;
    }
    const res = importTrackMatteJson(shareText, customPresets, conflictPolicy);
    if (!res.ok) {
      setToolFeedback({ tone: "warn", text: res.message });
      return;
    }
    updateAndPersistPresets(res.presets);
    setToolFeedback({ tone: "ok", text: res.message });
  };

  return (
    <div
      ref={modalRootRef}
      role="dialog"
      aria-modal="true"
      aria-label="トラックマットスタジオ"
      data-testid="track-matte-studio-modal"
      onMouseDown={(e) => {
        backdropGuardRef.current?.mouseDown({
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      onMouseUp={(e) => {
        backdropGuardRef.current?.mouseUp({
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      onPointerDown={(e) => {
        backdropGuardRef.current?.pointerDown({
          pointerId: e.pointerId,
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      onPointerUp={(e) => {
        backdropGuardRef.current?.pointerUp({
          pointerId: e.pointerId,
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      onPointerCancel={(e) => {
        backdropGuardRef.current?.pointerCancel(e.pointerId);
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-2 sm:p-4"
    >
      <div className="flex max-h-[90vh] w-full max-w-[1140px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-2xl">
        {/* ヘッダー */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Layers2 className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <h2 className="truncate text-[13px] font-bold text-[var(--text-primary)]">
              トラックマットスタジオ（動く文字・図形の型抜きと反転）
            </h2>
            <span className="shrink-0 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)]">
              {isDemoMode
                ? `見本プレビュー・${modeMeta.shortLabel}`
                : currentSpec
                  ? modeMeta.shortLabel
                  : "未適用"}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!isDemoMode && selectedFillEntry && currentSpec && (
              <button
                type="button"
                data-testid="track-matte-modal-clear-btn"
                onClick={() =>
                  trackMatteStoreActions.setClipTrackMatte(
                    selectedFillEntry.clip.id,
                    null,
                    timeline,
                  )
                }
                className="flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>マット解除</span>
              </button>
            )}
            <button
              type="button"
              data-testid="track-matte-modal-close-btn"
              aria-label="トラックマットスタジオを閉じる"
              onClick={() => trackMatteStoreActions.closeStudioModal()}
              className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 専用履歴・2案比較・独自レシピ・型抜き指示表共有ツールバー */}
        <div
          data-testid="track-matte-ops-toolbar"
          className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-1.5"
        >
          <button
            type="button"
            disabled={historyState.past.length === 0}
            data-testid="track-matte-undo-btn"
            onClick={handleUndoHistory}
            className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-3 w-3 shrink-0" />
            戻す
          </button>
          <button
            type="button"
            disabled={historyState.future.length === 0}
            data-testid="track-matte-redo-btn"
            onClick={handleRedoHistory}
            className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-3 w-3 shrink-0" />
            進む
          </button>
          <span
            data-testid="track-matte-history-count"
            className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            履歴 {historyState.past.length}/{TRACK_MATTE_HISTORY_LIMIT}
          </span>
          <span className="mx-0.5 h-3.5 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
          <button
            type="button"
            data-testid="track-matte-record-a-btn"
            onClick={() => handleRecordAbSlot("A")}
            className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            案A記録
          </button>
          <button
            type="button"
            disabled={!slotA}
            data-testid="track-matte-apply-a-btn"
            onClick={() => handleApplyAbSlot(slotA)}
            className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            案A
          </button>
          <button
            type="button"
            data-testid="track-matte-record-b-btn"
            onClick={() => handleRecordAbSlot("B")}
            className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            案B記録
          </button>
          <button
            type="button"
            disabled={!slotB}
            data-testid="track-matte-apply-b-btn"
            onClick={() => handleApplyAbSlot(slotB)}
            className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            案B
          </button>
          {abComparison && (
            <span
              data-testid="track-matte-ab-diff-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--tone-amber-fg)]"
            >
              差分 {abComparison.diffCount}項目
            </span>
          )}
          <div className="flex items-center gap-1.5 sm:ml-auto">
            <button
              type="button"
              data-testid="track-matte-presets-drawer-toggle"
              aria-expanded={activeDrawer === "presets"}
              onClick={() => setActiveDrawer((prev) => (prev === "presets" ? "none" : "presets"))}
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                activeDrawer === "presets"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <BookmarkPlus className="h-3 w-3 shrink-0" />
              独自レシピ{customPresets.length > 0 ? ` (${customPresets.length})` : ""}
            </button>
            <button
              type="button"
              data-testid="track-matte-share-drawer-toggle"
              aria-expanded={activeDrawer === "share"}
              onClick={() => setActiveDrawer((prev) => (prev === "share" ? "none" : "share"))}
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                activeDrawer === "share"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Share2 className="h-3 w-3 shrink-0" />
              指示表・共有
            </button>
          </div>
        </div>

        {toolFeedback && (
          <p
            role="status"
            data-testid="track-matte-tool-feedback"
            aria-live="polite"
            className={`border-b border-[var(--border-subtle)] px-4 py-1 text-[10px] ${
              toolFeedback.tone === "ok"
                ? "bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
            }`}
          >
            {toolFeedback.text}
          </p>
        )}

        {activeDrawer === "presets" && (
          <div
            data-testid="track-matte-presets-drawer"
            className="space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                data-testid="track-matte-preset-name-input"
                aria-label="独自型抜きレシピ名"
                placeholder="レシピ名（例: 柔らかテロップ抜き）"
                value={presetNameInput}
                onChange={(e) => setPresetNameInput(e.target.value)}
                className="h-[26px] min-w-[160px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
              />
              <input
                type="text"
                data-testid="track-matte-preset-memo-input"
                aria-label="独自型抜きレシピメモ"
                placeholder="用途メモ（任意）"
                value={presetMemoInput}
                onChange={(e) => setPresetMemoInput(e.target.value)}
                className="h-[26px] min-w-[160px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
              />
              <button
                type="button"
                data-testid="track-matte-preset-save-btn"
                onClick={handleSaveCustomPreset}
                className="h-[26px] shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
              >
                保存
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="relative min-w-[160px] flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  data-testid="track-matte-preset-search"
                  aria-label="型抜きレシピを検索"
                  placeholder="名前・メモで検索"
                  value={presetSearch}
                  onChange={(e) => setPresetSearch(e.target.value)}
                  className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
                />
              </div>
              <button
                type="button"
                data-testid="track-matte-preset-fav-filter"
                aria-pressed={favoriteOnly}
                onClick={() => setFavoriteOnly((prev) => !prev)}
                className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                  favoriteOnly
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Star className="h-3 w-3 shrink-0" />
                のみ
              </button>
              <span
                data-testid="track-matte-preset-count"
                className="whitespace-nowrap text-[10px] tabular-nums text-[var(--text-secondary)]"
              >
                表示 {visiblePresets.length} /{" "}
                {customPresets.length + BUILTIN_TRACK_MATTE_PRESETS.length} 件（既定3種保護）
              </span>
            </div>
            {visiblePresets.length === 0 ? (
              <p className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[10px] text-[var(--text-secondary)]">
                該当する型抜きレシピはありません。
              </p>
            ) : (
              <div className="grid max-h-36 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                {visiblePresets.map((preset) => (
                  <div
                    key={preset.id}
                    data-testid="track-matte-preset-card"
                    className="flex min-w-0 items-center gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5"
                  >
                    {!preset.builtin ? (
                      <button
                        type="button"
                        aria-label={`${preset.name}をお気に入り${preset.favorite ? "解除" : "登録"}`}
                        aria-pressed={preset.favorite}
                        onClick={() => handleToggleFavorite(preset.id)}
                        className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[3px] border ${
                          preset.favorite
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <Star className="h-3 w-3" />
                      </button>
                    ) : (
                      <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                        既定
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                        {preset.name}
                      </div>
                      <div className="truncate text-[10px] text-[var(--text-secondary)] tabular-nums">
                        {getTrackMatteModeLabel(preset.settings.mode)}・ぼかし
                        {preset.settings.featherPx.toFixed(1)}px
                        {preset.memo ? `・${preset.memo}` : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleApplyPreset(preset)}
                      className="h-[22px] shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      適用
                    </button>
                    {!preset.builtin && (
                      <button
                        type="button"
                        aria-label={`${preset.name}を削除`}
                        onClick={() => handleDeletePreset(preset.id)}
                        className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeDrawer === "share" && (
          <div
            data-testid="track-matte-share-drawer"
            className="space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="track-matte-export-md"
                onClick={() => handleRunExport("md", false)}
                className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                  shareFormat === "md" && shareText
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <FileText className="h-3 w-3 shrink-0" />
                MD表
              </button>
              <button
                type="button"
                data-testid="track-matte-export-csv"
                onClick={() => handleRunExport("csv", false)}
                className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                  shareFormat === "csv" && shareText
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <FileSpreadsheet className="h-3 w-3 shrink-0" />
                CSV表
              </button>
              <button
                type="button"
                data-testid="track-matte-export-json"
                onClick={() => handleRunExport("json", false)}
                className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                  shareFormat === "json" && shareText
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <FileJson className="h-3 w-3 shrink-0" />
                JSON
              </button>
              <button
                type="button"
                data-testid="track-matte-share-copy"
                onClick={handleCopyShareText}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3 w-3 shrink-0" />
                コピー
              </button>
              <button
                type="button"
                data-testid="track-matte-share-download"
                onClick={() => handleRunExport(shareFormat, true)}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3 w-3 shrink-0" />
                保存
              </button>
              <button
                type="button"
                data-testid="track-matte-import-json"
                onClick={handleImportJson}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-3 w-3 shrink-0" />
                JSON読込
              </button>
              <div className="flex flex-wrap items-center gap-1 sm:ml-auto">
                <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                  重複時の扱い:
                </span>
                {TRACK_MATTE_CONFLICT_OPTIONS.map((opt) => {
                  const active = conflictPolicy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`track-matte-conflict-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => setConflictPolicy(opt.id)}
                      className={`h-[22px] whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                        active
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <textarea
              data-testid="track-matte-share-textarea"
              aria-label="型抜き指示表・共有パック"
              placeholder="MD表 / CSV表 / JSON の出力確認、または取り込みたい JSON をここへ貼り付け"
              value={shareText}
              onChange={(e) => setShareText(e.target.value)}
              rows={3}
              className="w-full min-w-0 resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
            />
          </div>
        )}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[minmax(0,1.25fr)_minmax(340px,0.95fr)]">
          {/* 左側：実時間プレビューと再生バー */}
          <div className="flex min-w-0 flex-col gap-3 border-b border-[var(--border-default)] bg-[var(--bg-canvas)] p-4 lg:border-r lg:border-b-0">
            {/* クイック方式切替＆点検表示切替 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {TRACK_MATTE_MODE_CATALOG.slice(0, 2).map((item) => {
                  const active = effectiveMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`track-matte-quick-mode-${item.id}`}
                      aria-pressed={active}
                      onClick={() => applyPatch({ mode: item.id })}
                      className={`rounded-[3px] border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                        active
                          ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5 text-[10px]">
                {(
                  [
                    { id: "composite", label: "合成結果" },
                    { id: "matte_overlay", label: "型を重ねて確認" },
                    { id: "split_compare", label: "適用前後を比較" },
                  ] as const satisfies readonly { id: TrackMattePreviewViewMode; label: string }[]
                ).map((view) => {
                  const active = matteState.previewViewMode === view.id;
                  return (
                    <button
                      key={view.id}
                      type="button"
                      data-testid={`track-matte-view-${view.id}`}
                      aria-pressed={active}
                      onClick={() => trackMatteStoreActions.setPreviewViewMode(view.id)}
                      className={`rounded-[2px] px-2 py-1 font-medium transition-colors ${
                        active
                          ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {view.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* プレビューキャンバス */}
            <div className="overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)]">
              <canvas
                ref={canvasRef}
                width={PREVIEW_W}
                height={PREVIEW_H}
                data-testid="track-matte-preview-canvas"
                className="block aspect-video w-full"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-[10.5px] text-[var(--text-secondary)] tabular-nums">
                <span>
                  方式: <strong className="text-[var(--text-primary)]">{modeMeta.label}</strong>
                </span>
                <span>
                  縁のぼかし:{" "}
                  <strong className="text-[var(--text-primary)]">
                    {effectiveFeatherPx.toFixed(1)}px
                  </strong>{" "}
                  ／ 確認用マット源:{" "}
                  <strong className="text-[var(--text-primary)]">
                    {effectiveHideMatte ? "納品映像へ非露出" : "重ねて表示"}
                  </strong>
                </span>
              </div>
            </div>

            {/* 再生スクラブバー */}
            <div className="flex items-center gap-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
              <button
                type="button"
                aria-label={playing ? "プレビューを一時停止" : "プレビューを再生"}
                onClick={() => setPlaying((p) => !p)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
              >
                {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              </button>
              <input
                type="range"
                aria-label="再生位置"
                data-testid="track-matte-scrubber"
                min={0}
                max={durationMs}
                step={50}
                value={Math.min(durationMs, studio.playheadMs)}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  if (Number.isFinite(next)) {
                    studio.setPlayheadMs(Math.max(0, Math.min(durationMs, next)));
                  }
                }}
                className="min-w-0 flex-1 accent-[var(--accent-focus)]"
              />
              <span className="shrink-0 text-[11px] font-medium text-[var(--text-secondary)] tabular-nums">
                {formatRulerLabel(Math.min(durationMs, studio.playheadMs))} /{" "}
                {formatRulerLabel(durationMs)}
              </span>
            </div>

            {/* 独立評価の説明カード */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[10.5px]">
                <div className="font-semibold text-[var(--text-primary)]">映像側（見せる素材）</div>
                <div className="mt-0.5 text-[var(--text-secondary)]">
                  {isDemoMode
                    ? "風景映像（見本）— 独立した再生位置と尺を維持"
                    : selectedFillEntry
                      ? `${selectedFillEntry.displayName}（${selectedFillEntry.trackLabel}）`
                      : "未選択"}
                </div>
              </div>
              <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[10.5px]">
                <div className="flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                  {effectiveHideMatte ? (
                    <EyeOff className="h-3 w-3 text-[var(--status-ok)]" />
                  ) : (
                    <Eye className="h-3 w-3 text-[var(--status-warn)]" />
                  )}
                  <span>マット源（型になる動く文字・図形）</span>
                </div>
                <div className="mt-0.5 text-[var(--text-secondary)]">
                  {isDemoMode
                    ? "動く題字＋帯（見本・半透明エッジ付き）"
                    : matteSourceEntry
                      ? `${matteSourceEntry.displayName}（${matteSourceEntry.trackLabel}）`
                      : "未指定（右側で選択）"}
                </div>
              </div>
            </div>
          </div>

          {/* 右側：詳細設定コントロール */}
          <div className="flex min-w-0 flex-col gap-3 bg-[var(--bg-panel)] p-4 text-[11px]">
            {matteState.lastError && (
              <div
                role="alert"
                data-testid="track-matte-error-banner"
                className="flex items-start gap-2 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 py-2 text-[11px] text-[var(--btn-danger-fg)]"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{matteState.lastError}</span>
              </div>
            )}

            {/* 素材割り当て（独立参照） */}
            <div className="space-y-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Sliders className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span>素材とマット源の割り当て</span>
              </div>

              {isDemoMode ? (
                <p className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                  タイムラインに映像・画像・文字素材を 2
                  件以上並べると、ここで対象素材と型にする素材を自由に選べます（現在は見本の動く題字と風景映像で通常／反転・フェザーを試せます）。
                </p>
              ) : (
                <>
                  <label className="block space-y-1">
                    <span className="text-[10.5px] font-medium text-[var(--text-secondary)]">
                      型抜きする映像（見せたい素材）
                    </span>
                    <select
                      data-testid="track-matte-fill-select"
                      value={selectedFillEntry?.clip.id ?? ""}
                      onChange={(e) =>
                        trackMatteStoreActions.selectFillClip(e.target.value || null)
                      }
                      className="w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 py-1.5 text-[11px] text-[var(--select-fg)]"
                    >
                      {videoEntries.map((entry) => (
                        <option key={entry.clip.id} value={entry.clip.id}>
                          {entry.displayName}（{entry.trackLabel}）
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[10.5px] font-medium text-[var(--text-secondary)]">
                      型にする素材（動く文字・図形などのマット源）
                    </span>
                    <select
                      data-testid="track-matte-source-select"
                      value={effectiveMatteClipId}
                      onChange={(e) => {
                        if (!selectedFillEntry) return;
                        const nextId = e.target.value;
                        if (!nextId) {
                          trackMatteStoreActions.setClipTrackMatte(
                            selectedFillEntry.clip.id,
                            null,
                            timeline,
                          );
                        } else {
                          applyPatch({ matteClipId: nextId, enabled: true });
                        }
                      }}
                      className="w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 py-1.5 text-[11px] text-[var(--select-fg)]"
                    >
                      <option value="">なし（トラックマット未使用）</option>
                      {eligibleMatteEntries.map((entry) => (
                        <option key={entry.clip.id} value={entry.clip.id}>
                          {entry.displayName}（{entry.trackLabel}）
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
            </div>

            {/* マット方式 4 種 */}
            <div className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
              <div className="font-semibold text-[var(--text-primary)]">型抜き方式</div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {TRACK_MATTE_MODE_CATALOG.map((item) => {
                  const selected = effectiveMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`track-matte-mode-card-${item.id}`}
                      aria-pressed={selected}
                      onClick={() => applyPatch({ mode: item.id })}
                      className={`rounded-[4px] border px-2.5 py-2 text-left transition-colors ${
                        selected
                          ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <div className="font-semibold text-[var(--text-primary)]">
                        {item.shortLabel}
                      </div>
                      <div className="mt-0.5 text-[10px] leading-snug text-[var(--text-secondary)]">
                        {item.description}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 半透明エッジと確認用マット源の扱い */}
            <div className="space-y-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
              <div className="font-semibold text-[var(--text-primary)]">
                半透明の縁と書き出し出力
              </div>

              <label className="block space-y-1">
                <div className="flex justify-between text-[10.5px] text-[var(--text-secondary)] tabular-nums">
                  <span>縁のぼかし（追加フェザー）</span>
                  <span className="font-semibold text-[var(--text-primary)]">
                    {effectiveFeatherPx.toFixed(1)}px
                  </span>
                </div>
                <input
                  type="range"
                  data-testid="track-matte-feather-slider"
                  min={0}
                  max={MAX_TRACK_MATTE_FEATHER_PX}
                  step={0.5}
                  value={effectiveFeatherPx}
                  {...sliderDrafts.bindRange(
                    featherDraftKey,
                    committedFeatherPx,
                    undefined,
                    (nextVal) => applyPatch({ featherPx: nextVal }),
                  )}
                  className="w-full accent-[var(--accent-focus)]"
                />
                <p className="text-[10px] text-[var(--text-secondary)]">
                  素材本来の半透明エッジ（アンチエイリアス）は 0.0px
                  でも二値化せずそのまま保持されます。
                </p>
              </label>

              <label className="flex items-start gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[10.5px] text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  data-testid="track-matte-hide-source-checkbox"
                  checked={effectiveHideMatte}
                  onChange={(e) => applyPatch({ hideMatteSource: e.target.checked })}
                  className="mt-0.5"
                />
                <span>
                  確認用の形（マット源）そのものは納品映像に重ねない（既定 ON）
                  <span className="mt-0.5 block text-[10px] text-[var(--text-secondary)]">
                    保存して開き直した後の途中再生と書き出し MP4 で同じ表示範囲が再現されます。
                  </span>
                </span>
              </label>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
