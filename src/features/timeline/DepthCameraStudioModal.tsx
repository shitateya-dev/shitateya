import {
  BookmarkPlus,
  Camera,
  Check,
  Copy,
  Diamond,
  Download,
  Eye,
  FileJson,
  FileSpreadsheet,
  FileText,
  Focus,
  Layers,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { formatRulerLabel } from "../../app/timecode";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import {
  type ClipDepthPlaneConfig,
  computePlaneDepthsAtPose,
  createDefaultDepthCameraConfig,
  DEPTH_PLANE_ROLE_PRESETS,
  type DepthFocusMode,
  evaluateDepthCameraAtMs,
  evaluateDepthCameraPoseAtMs,
  formatDepthRoleLabel,
  projectDepthPlaneToScreen,
} from "./depthCameraMath";
import {
  applyPresetToOrderedClipIds,
  captureDepthCameraAbSlot,
  cloneDepthCameraSnapshot,
  compareDepthCameraSnapshots,
  createDepthCameraHistory,
  DEPTH_CAMERA_CONFLICT_OPTIONS,
  DEPTH_CAMERA_HISTORY_LIMIT,
  type DepthCameraAbSlot,
  type DepthCameraConflictPolicy,
  type DepthCameraHistoryState,
  type DepthCameraLayerMeta,
  type DepthCameraPresetRecord,
  type DepthCameraSnapshot,
  deleteDepthCameraPreset,
  exportDepthCameraCsv,
  exportDepthCameraJson,
  exportDepthCameraMarkdown,
  importDepthCameraJson,
  loadDepthCameraPresets,
  MAX_DEPTH_CAMERA_MEMO_LENGTH,
  MAX_DEPTH_CAMERA_NAME_LENGTH,
  persistDepthCameraPresets,
  pushDepthCameraHistory,
  redoDepthCameraHistory,
  saveDepthCameraPreset,
  sortAndFilterDepthCameraPresets,
  toggleDepthCameraPresetFavorite,
  undoDepthCameraHistory,
} from "./depthCameraPresetStore";
import {
  depthCameraStoreActions,
  getDepthCameraState,
  useDepthCameraState,
} from "./depthCameraStore";

export interface DepthCameraStudioModalProps {
  studio: StudioStateController;
  open: boolean;
  onClose: () => void;
}

const MAX_PRESET_NAME_BYTES = 192;
const MAX_PRESET_MEMO_BYTES = 640;
const MAX_SHARE_JSON_BYTES = 512 * 1024;
const BLOB_REVOKE_DELAY_MS = 1000;
const utf8Encoder = new TextEncoder();

function getUtf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

function hasDisallowedControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

function hasDisallowedControlCharInJson(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): boolean {
  if (depth > 64) return true;
  if (typeof value === "string") return hasDisallowedControlChar(value);
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasDisallowedControlCharInJson(item, seen, depth + 1)) return true;
    }
    return false;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (hasDisallowedControlChar(key)) return true;
    if (hasDisallowedControlCharInJson(entry, seen, depth + 1)) return true;
  }
  return false;
}

function isSelectElementFocused(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement as { tagName?: string } | null;
  return active?.tagName?.toUpperCase() === "SELECT";
}

function nextOccurrenceKey(counts: Map<string, number>, rawKey: string): string {
  const count = (counts.get(rawKey) ?? 0) + 1;
  counts.set(rawKey, count);
  return `${rawKey}__${count}`;
}

interface TimelineVideoClipEntry {
  clip: TimelineClipDto_Serialize;
  trackOrder: number;
  trackLabel: string;
  displayName: string;
}

function collectTimelineVideoClips(studio: StudioStateController): TimelineVideoClipEntry[] {
  const timeline = studio.timeline;
  if (!timeline) return [];
  const entries: TimelineVideoClipEntry[] = [];
  let videoTrackIdx = 0;
  for (const track of timeline.tracks) {
    if (track.kind !== "video") continue;
    for (const clip of track.clips) {
      const trimmed = clip.name.trim();
      entries.push({
        clip,
        trackOrder: videoTrackIdx,
        trackLabel: `映像 ${videoTrackIdx + 1}`,
        displayName: trimmed || `映像クリップ ${entries.length + 1}`,
      });
    }
    videoTrackIdx += 1;
  }
  return entries;
}

function drawPreviewDemoLayer(
  ctx: CanvasRenderingContext2D,
  roleIndex: number,
  displayName: string,
  w: number,
  h: number,
): void {
  if (roleIndex === 0) {
    // 奥の背景（建物と空）
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "#1d3557");
    grad.addColorStop(0.65, "#457b9d");
    grad.addColorStop(1, "#264653");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 建物のシルエットと窓格子
    ctx.fillStyle = "#1b263b";
    ctx.fillRect(w * 0.08, h * 0.24, w * 0.24, h * 0.76);
    ctx.fillRect(w * 0.66, h * 0.18, w * 0.26, h * 0.82);
    ctx.fillStyle = "#e0fbfc";
    for (let row = 0; row < 5; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        ctx.fillRect(w * (0.11 + col * 0.065), h * (0.3 + row * 0.11), w * 0.04, h * 0.06);
        ctx.fillRect(w * (0.7 + col * 0.065), h * (0.24 + row * 0.11), w * 0.04, h * 0.06);
      }
    }
  } else if (roleIndex === 1) {
    // 中景の人物シルエット（透過）
    ctx.fillStyle = "#0ea5e9";
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.36, Math.min(w, h) * 0.13, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#38bdf8";
    ctx.beginPath();
    ctx.roundRect(w * 0.38, h * 0.5, w * 0.24, h * 0.42, 18);
    ctx.fill();
    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 2;
    ctx.strokeRect(w * 0.41, h * 0.54, w * 0.18, h * 0.14);
  } else {
    // 前景の花・葉（透過）
    ctx.fillStyle = "#f43f5e";
    const petals: Array<[number, number, number]> = [
      [w * 0.22, h * 0.64, Math.min(w, h) * 0.11],
      [w * 0.31, h * 0.72, Math.min(w, h) * 0.09],
      [w * 0.18, h * 0.78, Math.min(w, h) * 0.08],
    ];
    for (const [cx, cy, r] of petals) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#fbbf24";
    ctx.beginPath();
    ctx.arc(w * 0.24, h * 0.69, Math.min(w, h) * 0.045, 0, Math.PI * 2);
    ctx.fill();
  }

  // レイヤー名バッジ（控えめ表示）
  ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
  const badgeW = Math.min(w * 0.36, 130);
  const badgeX = roleIndex === 0 ? w - badgeW - 10 : roleIndex === 1 ? (w - badgeW) / 2 : 10;
  const badgeY = roleIndex === 0 ? 10 : roleIndex === 1 ? h * 0.14 : h - 30;
  ctx.fillRect(badgeX, badgeY, badgeW, 20);
  ctx.fillStyle = "#f8fafc";
  ctx.font = "600 11px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(displayName.slice(0, 12), badgeX + badgeW / 2, badgeY + 10);
}

/**
 * 広画面「多層カメラ＆ピントスタジオ」モーダル（Issue #496）。
 * 狭いサイドバーに詰め込まず、2.5D 透視プレビュー・上面奥行き図・レイヤー奥行き一覧・
 * カメラ＆ピント変化点を一望しながら編集できる。
 */
export function DepthCameraStudioModal({ studio, open, onClose }: DepthCameraStudioModalProps) {
  const depthState = useDepthCameraState();
  const [activeControlTab, setActiveControlTab] = useState<"layers" | "camera" | "focus">("layers");
  const [playing, setPlaying] = useState(false);
  const [activeDrawer, setActiveDrawer] = useState<"none" | "presets" | "share">("none");
  const [customPresets, setCustomPresets] = useState<readonly DepthCameraPresetRecord[]>(() =>
    loadDepthCameraPresets(),
  );
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetMemoInput, setPresetMemoInput] = useState("");
  const [presetSearch, setPresetSearch] = useState("");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [slotA, setSlotA] = useState<DepthCameraAbSlot | null>(null);
  const [slotB, setSlotB] = useState<DepthCameraAbSlot | null>(null);
  const [historyState, setHistoryState] = useState<DepthCameraHistoryState>(() =>
    createDepthCameraHistory(),
  );
  const [conflictPolicy, setConflictPolicy] = useState<DepthCameraConflictPolicy>("skip");
  const [shareText, setShareText] = useState("");
  const [shareFormat, setShareFormat] = useState<"md" | "csv" | "json">("json");
  const [toolFeedback, setToolFeedback] = useState<{
    readonly tone: "ok" | "warn" | "error";
    readonly text: string;
  } | null>(null);
  const lastTrackedSnapshotRef = useRef<DepthCameraSnapshot | null>(null);
  const skipHistoryRef = useRef(false);
  const modalRootRef = useRef<HTMLDivElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const scopeEpochRef = useRef(0);
  const copyInFlightRef = useRef(false);
  const actionLocksRef = useRef({
    save: false,
    delete: false,
    export: false,
    copy: false,
    import: false,
  });
  const feedbackTimerRef = useRef<number | null>(null);
  const pendingRevokeRef = useRef<Map<string, number>>(new Map());
  const escapeHoldConsumedRef = useRef(false);
  const wasSliderDraggingRef = useRef(false);
  const sliderNormalEndRef = useRef(true);
  const sliderDrafts = useStudioRangeSliderDrafts();
  const { cancelActive: rawCancelSliderDrag, isAnyDragging: isSliderDragging } = sliderDrafts;
  const cancelSliderDrag = useMemo(
    () => (expectedPointerId?: number, suppressTrailingChanges?: boolean) => {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      return rawCancelSliderDrag(expectedPointerId, suppressTrailingChanges);
    },
    [rawCancelSliderDrag],
  );
  const bindTrackedRange = (
    key: string,
    originValue: number,
    onCommit: (nextValue: number) => void,
  ) => {
    const binding = sliderDrafts.bindRange(key, originValue, undefined, (nextVal) => {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      if (Number.isFinite(nextVal)) {
        onCommit(nextVal);
      }
    });
    return {
      ...binding,
      onPointerDown: (event: React.PointerEvent<HTMLInputElement>) => {
        if (event.button === 0) {
          wasSliderDraggingRef.current = true;
          sliderNormalEndRef.current = false;
        }
        binding.onPointerDown(event);
      },
      onPointerUp: (event: React.PointerEvent<HTMLInputElement>) => {
        wasSliderDraggingRef.current = false;
        sliderNormalEndRef.current = true;
        binding.onPointerUp(event);
      },
      onPointerCancel: (event: React.PointerEvent<HTMLInputElement>) => {
        wasSliderDraggingRef.current = false;
        sliderNormalEndRef.current = true;
        binding.onPointerCancel(event);
      },
      onLostPointerCapture: (event: React.PointerEvent<HTMLInputElement>) => {
        wasSliderDraggingRef.current = false;
        sliderNormalEndRef.current = true;
        binding.onLostPointerCapture(event);
      },
    };
  };
  const projectId = studio.project?.id ?? null;
  const playheadRef = useRef(studio.playheadMs);
  playheadRef.current = studio.playheadMs;
  const setPlayheadMsRef = useRef(studio.setPlayheadMs);
  setPlayheadMsRef.current = studio.setPlayheadMs;

  const timeline = studio.timeline;
  const durationMs = Math.max(3000, timeline?.totalDurationMs ?? 3000);
  const durationMsRef = useRef(durationMs);
  durationMsRef.current = durationMs;
  const videoEntries = useMemo(() => collectTimelineVideoClips(studio), [studio]);

  const demoFallbackLayers = useMemo(() => {
    if (videoEntries.length > 0) return null;
    return [
      { id: "__demo_bg__", displayName: "背景・建物（見本）", trackOrder: 0, depthZ: -3.0 },
      { id: "__demo_subject__", displayName: "人物・主役（見本）", trackOrder: 1, depthZ: 0.0 },
      { id: "__demo_fg__", displayName: "前景・手前の花（見本）", trackOrder: 2, depthZ: 1.6 },
    ];
  }, [videoEntries.length]);

  const orderedLayers = useMemo<DepthCameraLayerMeta[]>(
    () =>
      videoEntries.length > 0
        ? videoEntries.map((entry) => ({ id: entry.clip.id, displayName: entry.displayName }))
        : (demoFallbackLayers ?? []).map((demo) => ({
            id: demo.id,
            displayName: demo.displayName,
          })),
    [demoFallbackLayers, videoEntries],
  );

  const filteredPresets = useMemo(
    () => sortAndFilterDepthCameraPresets(customPresets, presetSearch, favoriteOnly),
    [customPresets, favoriteOnly, presetSearch],
  );

  const abComparison = useMemo(() => {
    if (!slotA || !slotB) return null;
    return compareDepthCameraSnapshots(slotA.snapshot, slotB.snapshot);
  }, [slotA, slotB]);

  useEffect(() => {
    if (!open) {
      lastTrackedSnapshotRef.current = null;
      return;
    }
    const currentSnapshot: DepthCameraSnapshot = {
      camera: depthState.camera,
      clipPlanes: depthState.clipPlanes,
    };
    if (!lastTrackedSnapshotRef.current) {
      lastTrackedSnapshotRef.current = cloneDepthCameraSnapshot(currentSnapshot);
      return;
    }
    if (skipHistoryRef.current) {
      skipHistoryRef.current = false;
      lastTrackedSnapshotRef.current = cloneDepthCameraSnapshot(currentSnapshot);
      return;
    }
    if (
      compareDepthCameraSnapshots(lastTrackedSnapshotRef.current, currentSnapshot).diffCount > 0
    ) {
      const prev = lastTrackedSnapshotRef.current;
      setHistoryState((h) => pushDepthCameraHistory(h, prev));
      lastTrackedSnapshotRef.current = cloneDepthCameraSnapshot(currentSnapshot);
    }
  }, [depthState.camera, depthState.clipPlanes, open]);

  const selectedEntry = useMemo(() => {
    const targetId = depthState.selectedClipId ?? studio.selectedClipId;
    return (
      videoEntries.find((e) => e.clip.id === targetId) ??
      videoEntries[Math.min(1, Math.max(0, videoEntries.length - 1))] ??
      null
    );
  }, [depthState.selectedClipId, studio.selectedClipId, videoEntries]);

  const draftCamera = useMemo(() => {
    const cam = depthState.camera;
    const posX = sliderDrafts.getValue("cam.pos.0", cam.cameraPosition[0]);
    const posY = sliderDrafts.getValue("cam.pos.1", cam.cameraPosition[1]);
    const posZ = sliderDrafts.getValue("cam.pos.2", cam.cameraPosition[2]);
    const posChanged =
      posX !== cam.cameraPosition[0] ||
      posY !== cam.cameraPosition[1] ||
      posZ !== cam.cameraPosition[2];
    const targetX = posX !== cam.cameraPosition[0] ? posX : cam.cameraTarget[0];
    const targetY = posY !== cam.cameraPosition[1] ? posY : cam.cameraTarget[1];
    const focusDist = sliderDrafts.getValue("dof.distance", cam.dofFocusDistance);
    const focusDistChanged = focusDist !== cam.dofFocusDistance;
    return {
      ...cam,
      enabled: posChanged ? true : cam.enabled,
      cameraPosition: [posX, posY, posZ] as [number, number, number],
      cameraTarget: [targetX, targetY, cam.cameraTarget[2]] as [number, number, number],
      cameraFovYDeg: sliderDrafts.getValue("cam.fov", cam.cameraFovYDeg),
      dofFocusMode: focusDistChanged ? ("manual" as const) : cam.dofFocusMode,
      dofFocusDistance: focusDist,
      dofFocusRange: sliderDrafts.getValue("dof.range", cam.dofFocusRange),
      dofBlurRadius: sliderDrafts.getValue("dof.blur", cam.dofBlurRadius),
    };
  }, [depthState.camera, sliderDrafts]);

  const effectiveClipPlanes = useMemo<Record<string, ClipDepthPlaneConfig>>(() => {
    const merged: Record<string, ClipDepthPlaneConfig> = { ...depthState.clipPlanes };
    if (videoEntries.length === 0) {
      for (const demo of demoFallbackLayers ?? []) {
        if (!merged[demo.id]) {
          merged[demo.id] = {
            enabled: true,
            depthZ: demo.depthZ,
            offsetX: 0,
            offsetY: 0,
            scale: 1,
            rotationXDeg: 0,
            rotationYDeg: 0,
            rotationZDeg: 0,
            autoScaleForDepth: true,
          };
        }
      }
    }
    if (selectedEntry && merged[selectedEntry.clip.id]) {
      const id = selectedEntry.clip.id;
      const basePlane = merged[id];
      merged[id] = {
        ...basePlane,
        depthZ: sliderDrafts.getValue(`plane.${id}.depthZ`, basePlane.depthZ),
        scale: sliderDrafts.getValue(`plane.${id}.scale`, basePlane.scale),
        offsetX: sliderDrafts.getValue(`plane.${id}.offsetX`, basePlane.offsetX),
      };
    }
    return merged;
  }, [demoFallbackLayers, depthState.clipPlanes, selectedEntry, sliderDrafts, videoEntries.length]);

  const evaluatedCamera = useMemo(
    () =>
      evaluateDepthCameraAtMs(
        draftCamera,
        studio.playheadMs,
        effectiveClipPlanes,
        timeline?.width ?? 1280,
        timeline?.height ?? 720,
      ),
    [draftCamera, effectiveClipPlanes, studio.playheadMs, timeline?.height, timeline?.width],
  );

  const planeDepths = useMemo(() => {
    const pose = evaluateDepthCameraPoseAtMs(draftCamera, studio.playheadMs);
    return computePlaneDepthsAtPose(
      pose,
      effectiveClipPlanes,
      timeline?.width ?? 1280,
      timeline?.height ?? 720,
    );
  }, [draftCamera, effectiveClipPlanes, studio.playheadMs, timeline?.height, timeline?.width]);

  // モーダル閉鎖・案件切替・タブ切替・選択クリップ切替時は再生停止＆未確定スライダードラッグを後続イベント抑止付きで破棄
  useEffect(() => {
    if (!open) {
      setPlaying(false);
      cancelSliderDrag(undefined, true);
    }
  }, [cancelSliderDrag, open]);

  const prevTabClipProjectRef = useRef({
    tab: activeControlTab,
    clipId: selectedEntry?.clip.id ?? null,
    projectId,
  });
  useEffect(() => {
    const nextClipId = selectedEntry?.clip.id ?? null;
    const projectChanged = prevTabClipProjectRef.current.projectId !== projectId;
    if (
      prevTabClipProjectRef.current.tab !== activeControlTab ||
      prevTabClipProjectRef.current.clipId !== nextClipId ||
      projectChanged
    ) {
      prevTabClipProjectRef.current = { tab: activeControlTab, clipId: nextClipId, projectId };
      cancelSliderDrag(undefined, true);
      if (projectChanged) {
        setPlaying(false);
      }
    }
  }, [activeControlTab, cancelSliderDrag, projectId, selectedEntry?.clip.id]);

  // 簡易再生タイマー（モーダル内で視差とピント移動を即確認できる・毎ティック再生成せず ref 参照）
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

  // 2.5D ステージプレビュー描画（Rust 同一数式の透視投影＋錯乱円ボケ）
  useEffect(() => {
    if (!open) return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, w, h);

    const renderList =
      videoEntries.length > 0
        ? videoEntries.map((entry, idx) => ({
            id: entry.clip.id,
            displayName: entry.displayName,
            trackOrder: entry.trackOrder,
            roleHint: idx % 3,
            plane: effectiveClipPlanes[entry.clip.id] ?? null,
          }))
        : (demoFallbackLayers ?? []).map((d, idx) => ({
            id: d.id,
            displayName: d.displayName,
            trackOrder: d.trackOrder,
            roleHint: idx,
            plane: effectiveClipPlanes[d.id] ?? null,
          }));

    const projected = renderList
      .map((item) => {
        if (!draftCamera.enabled || !item.plane?.enabled) {
          return {
            item,
            rect: {
              clipId: item.id,
              centerX: w * 0.5,
              centerY: h * 0.5,
              widthPx: w,
              heightPx: h,
              linearDepth: 5.0 - item.trackOrder * 0.01,
              cocPx: 0,
              blurSigmaPx: 0,
              visible: true,
            },
          };
        }
        return {
          item,
          rect: projectDepthPlaneToScreen(
            item.id,
            item.plane,
            evaluatedCamera,
            w,
            h,
            w / Math.max(1, timeline?.width ?? 1280),
          ),
        };
      })
      .filter((entry) => entry.rect.visible);

    // 奥→手前へソート（カメラ有効時は線形奥行き降順、無効時はトラック順）
    projected.sort((a, b) => {
      if (!draftCamera.enabled) {
        return a.item.trackOrder - b.item.trackOrder;
      }
      if (Math.abs(b.rect.linearDepth - a.rect.linearDepth) > 1e-4) {
        return b.rect.linearDepth - a.rect.linearDepth;
      }
      return a.item.trackOrder - b.item.trackOrder;
    });

    for (const { item, rect } of projected) {
      ctx.save();
      if (rect.blurSigmaPx > 0.25 && "filter" in ctx) {
        ctx.filter = `blur(${Math.min(18, rect.blurSigmaPx).toFixed(2)}px)`;
      }
      const x = rect.centerX - rect.widthPx * 0.5;
      const y = rect.centerY - rect.heightPx * 0.5;
      ctx.translate(x, y);
      ctx.scale(rect.widthPx / w, rect.heightPx / h);
      drawPreviewDemoLayer(ctx, item.roleHint, item.displayName, w, h);
      ctx.restore();
    }

    // ガイド枠
    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  }, [
    demoFallbackLayers,
    draftCamera.enabled,
    effectiveClipPlanes,
    evaluatedCamera,
    open,
    timeline?.width,
    videoEntries,
  ]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const isClosingRef = useRef(false);
  const clearFeedbackTimer = useCallback(() => {
    if (feedbackTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
  }, []);
  const showFeedback = useCallback(
    (tone: "ok" | "warn" | "error", text: string) => {
      clearFeedbackTimer();
      setToolFeedback({ tone, text });
    },
    [clearFeedbackTimer],
  );
  const runWithSyncLock = (key: keyof typeof actionLocksRef.current, fn: () => void): boolean => {
    if (actionLocksRef.current[key]) return false;
    actionLocksRef.current[key] = true;
    queueMicrotask(() => {
      actionLocksRef.current[key] = false;
    });
    fn();
    return true;
  };
  const backdropGuardRef = useRef<ReturnType<typeof createDualBackdropCloseGuard> | null>(null);
  if (!backdropGuardRef.current) {
    backdropGuardRef.current = createDualBackdropCloseGuard({
      isBusy: () => isClosingRef.current || copyInFlightRef.current,
      onClose: () => {
        if (isClosingRef.current || copyInFlightRef.current) return;
        isClosingRef.current = true;
        onCloseRef.current();
      },
    });
  }

  useEffect(() => {
    mountedRef.current = true;
    const revokeMap = pendingRevokeRef.current;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
      if (feedbackTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
      for (const [url, timerId] of revokeMap.entries()) {
        if (typeof window !== "undefined") window.clearTimeout(timerId);
        try {
          if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(url);
          }
        } catch {
          // 既に解放済みの URL 例外は無視
        }
      }
      revokeMap.clear();
    };
  }, []);

  const prevGuardKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const key = `${open ? "1" : "0"}:${projectId ?? ""}`;
    if (prevGuardKeyRef.current !== key) {
      prevGuardKeyRef.current = key;
      scopeEpochRef.current += 1;
      isClosingRef.current = false;
      copyInFlightRef.current = false;
      escapeHoldConsumedRef.current = false;
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      if (feedbackTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
      backdropGuardRef.current?.reset();
    }
    return () => {
      backdropGuardRef.current?.reset();
    };
  }, [open, projectId]);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onCaptureKeyUp = (event: Event) => {
      if ((event as KeyboardEvent).key === "Escape") {
        escapeHoldConsumedRef.current = false;
        if (!isSliderDragging()) {
          wasSliderDraggingRef.current = false;
          sliderNormalEndRef.current = true;
        }
      }
    };
    const onWindowBlur = () => {
      escapeHoldConsumedRef.current = false;
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
    };
    const onWindowPointerEnd = () => {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        escapeHoldConsumedRef.current = false;
        wasSliderDraggingRef.current = false;
        sliderNormalEndRef.current = true;
      }
    };
    window.addEventListener("keyup", onCaptureKeyUp, true);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("pointerup", onWindowPointerEnd, true);
    window.addEventListener("pointercancel", onWindowPointerEnd, true);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      window.removeEventListener("keyup", onCaptureKeyUp, true);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("pointerup", onWindowPointerEnd, true);
      window.removeEventListener("pointercancel", onWindowPointerEnd, true);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [open, isSliderDragging]);

  const sliderDraftActive = isSliderDragging();
  useEffect(() => {
    if (wasSliderDraggingRef.current && !sliderNormalEndRef.current && !sliderDraftActive) {
      wasSliderDraggingRef.current = false;
      sliderNormalEndRef.current = true;
      escapeHoldConsumedRef.current = true;
    }
  }, [sliderDraftActive]);

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (escapeHoldConsumedRef.current) return;
      if (isSelectElementFocused()) return;
      if (copyInFlightRef.current) {
        escapeHoldConsumedRef.current = true;
        showFeedback("warn", "コピー処理中のため、完了するまで画面を閉じられません。");
        return;
      }
      if (isSliderDragging()) {
        escapeHoldConsumedRef.current = true;
        cancelSliderDrag(undefined, true);
        return;
      }
      if (wasSliderDraggingRef.current && !sliderNormalEndRef.current) {
        wasSliderDraggingRef.current = false;
        sliderNormalEndRef.current = true;
        escapeHoldConsumedRef.current = true;
        return;
      }
      if (blurFocusedTextEntryInModal(modalRootRef.current)) {
        escapeHoldConsumedRef.current = true;
        return;
      }
      if (isClosingRef.current) return;
      isClosingRef.current = true;
      onCloseRef.current();
    });
  }, [cancelSliderDrag, isSliderDragging, open, showFeedback]);

  if (!open) return null;

  const applySnapshotToStore = (snapshot: DepthCameraSnapshot, skipHistory: boolean) => {
    if (skipHistory) skipHistoryRef.current = true;
    const prevPlanes = getDepthCameraState().clipPlanes;
    for (const oldKey of Object.keys(prevPlanes)) {
      if (!Object.hasOwn(snapshot.clipPlanes, oldKey)) {
        depthCameraStoreActions.setClipPlane(oldKey, null);
      }
    }
    for (const [key, plane] of Object.entries(snapshot.clipPlanes)) {
      depthCameraStoreActions.setClipPlane(key, plane);
    }
    depthCameraStoreActions.updateCamera(snapshot.camera);
  };

  const handleUndoHistory = () => {
    const currentSnapshot: DepthCameraSnapshot = {
      camera: depthState.camera,
      clipPlanes: depthState.clipPlanes,
    };
    const res = undoDepthCameraHistory(historyState, currentSnapshot);
    if (!res.snapshot) return;
    setHistoryState(res.history);
    applySnapshotToStore(res.snapshot, true);
    showFeedback("ok", "1つ前のカメラ・ピント設定へ戻しました。");
  };

  const handleRedoHistory = () => {
    const currentSnapshot: DepthCameraSnapshot = {
      camera: depthState.camera,
      clipPlanes: depthState.clipPlanes,
    };
    const res = redoDepthCameraHistory(historyState, currentSnapshot);
    if (!res.snapshot) return;
    setHistoryState(res.history);
    applySnapshotToStore(res.snapshot, true);
    showFeedback("ok", "取り消したカメラ・ピント設定をやり直しました。");
  };

  const handleRecordAbSlot = (label: "A" | "B") => {
    const snapshot: DepthCameraSnapshot = {
      camera: depthState.camera,
      clipPlanes: effectiveClipPlanes,
    };
    const slot = captureDepthCameraAbSlot(label, snapshot);
    if (label === "A") setSlotA(slot);
    else setSlotB(slot);
    showFeedback("ok", `演出案${label}を記録しました。`);
  };

  const handleApplyAbSlot = (slot: DepthCameraAbSlot | null) => {
    if (!slot) return;
    applySnapshotToStore(slot.snapshot, false);
    showFeedback("ok", `演出案${slot.label}へ切り替えました。`);
  };

  const updateAndPersistPresets = (next: readonly DepthCameraPresetRecord[]) => {
    setCustomPresets(next);
    persistDepthCameraPresets(next);
  };

  const handleSaveCustomPreset = () => {
    runWithSyncLock("save", () => {
      if (hasDisallowedControlChar(presetNameInput)) {
        showFeedback("error", "設定名に制御文字や改行区切り文字は使用できません。");
        return;
      }
      if (hasDisallowedControlChar(presetMemoInput)) {
        showFeedback("error", "用途メモに制御文字や改行区切り文字は使用できません。");
        return;
      }
      const trimmedName = presetNameInput.trim();
      if (!trimmedName) {
        showFeedback("error", "設定名を入力してください。");
        return;
      }
      if (Array.from(trimmedName).length > MAX_DEPTH_CAMERA_NAME_LENGTH) {
        showFeedback(
          "error",
          `設定名は ${MAX_DEPTH_CAMERA_NAME_LENGTH} 文字以内で入力してください。`,
        );
        return;
      }
      if (getUtf8ByteLength(trimmedName) > MAX_PRESET_NAME_BYTES) {
        showFeedback(
          "error",
          `設定名は UTF-8 で ${MAX_PRESET_NAME_BYTES} バイト以内にしてください。`,
        );
        return;
      }
      if (Array.from(presetMemoInput.trim()).length > MAX_DEPTH_CAMERA_MEMO_LENGTH) {
        showFeedback(
          "error",
          `用途メモは ${MAX_DEPTH_CAMERA_MEMO_LENGTH} 文字以内で入力してください。`,
        );
        return;
      }
      if (getUtf8ByteLength(presetMemoInput.trim()) > MAX_PRESET_MEMO_BYTES) {
        showFeedback(
          "error",
          `用途メモは UTF-8 で ${MAX_PRESET_MEMO_BYTES} バイト以内にしてください。`,
        );
        return;
      }
      const result = saveDepthCameraPreset(customPresets, {
        name: presetNameInput,
        memo: presetMemoInput,
        camera: depthState.camera,
        clipPlanes: effectiveClipPlanes,
        orderedLayers,
      });
      if (!result.ok) {
        showFeedback("error", result.message);
        return;
      }
      updateAndPersistPresets(result.presets);
      setPresetNameInput("");
      setPresetMemoInput("");
      showFeedback("ok", result.message);
    });
  };

  const handleApplyCustomPreset = (preset: DepthCameraPresetRecord) => {
    const snapshot = applyPresetToOrderedClipIds(
      preset,
      orderedLayers.map((layer) => layer.id),
    );
    applySnapshotToStore(snapshot, false);
    showFeedback("ok", `独自カメラ設定「${preset.name}」を適用しました。`);
  };

  const handleToggleFavorite = (presetId: string) => {
    updateAndPersistPresets(toggleDepthCameraPresetFavorite(customPresets, presetId));
  };

  const handleDeleteCustomPreset = (presetId: string) => {
    runWithSyncLock("delete", () => {
      const res = deleteDepthCameraPreset(customPresets, presetId);
      if (!res.ok) {
        showFeedback("error", res.message);
        return;
      }
      updateAndPersistPresets(res.presets);
      showFeedback("ok", res.message);
    });
  };

  const scheduleRevokeObjectUrl = (url: string) => {
    if (typeof window === "undefined") {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // 既に解放済みの例外は無視
      }
      return;
    }
    const timerId = window.setTimeout(() => {
      pendingRevokeRef.current.delete(url);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // 既に解放済みの例外は無視
      }
    }, BLOB_REVOKE_DELAY_MS);
    pendingRevokeRef.current.set(url, timerId);
  };

  const handleRunExport = (format: "md" | "csv" | "json", shouldDownload: boolean) => {
    runWithSyncLock("export", () => {
      setShareFormat(format);
      const res =
        format === "md"
          ? exportDepthCameraMarkdown(
              depthState.camera,
              effectiveClipPlanes,
              orderedLayers,
              customPresets,
            )
          : format === "csv"
            ? exportDepthCameraCsv(
                depthState.camera,
                effectiveClipPlanes,
                orderedLayers,
                customPresets,
              )
            : exportDepthCameraJson(customPresets);
      if (!res.ok) {
        showFeedback("error", res.message);
        return;
      }
      setShareText(res.content);
      showFeedback("ok", res.message);
      if (shouldDownload && typeof document !== "undefined" && typeof URL !== "undefined") {
        let createdUrl: string | null = null;
        try {
          if (typeof URL.createObjectURL !== "function") {
            throw new Error("createObjectURL unavailable");
          }
          const mime =
            format === "csv"
              ? "text/csv;charset=utf-8"
              : format === "md"
                ? "text/markdown;charset=utf-8"
                : "application/json;charset=utf-8";
          const blob = new Blob([res.content], { type: mime });
          createdUrl = URL.createObjectURL(blob);
          const anchor = document.createElement("a");
          anchor.href = createdUrl;
          anchor.download = res.filename;
          anchor.click();
          scheduleRevokeObjectUrl(createdUrl);
          createdUrl = null;
        } catch {
          if (createdUrl) {
            scheduleRevokeObjectUrl(createdUrl);
          }
          showFeedback("error", "ファイル保存に失敗しました。コピーをご利用ください。");
        }
      }
    });
  };

  const handleCopyShareText = async () => {
    if (actionLocksRef.current.copy || copyInFlightRef.current) return;
    actionLocksRef.current.copy = true;
    queueMicrotask(() => {
      actionLocksRef.current.copy = false;
    });
    clearFeedbackTimer();
    if (!shareText.trim()) {
      showFeedback("warn", "先に MD表 / CSV表 / JSON のいずれかを生成してください。");
      return;
    }
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== "function") {
      showFeedback("error", "コピーに失敗しました。テキスト欄から直接コピーしてください。");
      return;
    }
    const epoch = scopeEpochRef.current;
    copyInFlightRef.current = true;
    try {
      await clipboard.writeText(shareText);
      if (!mountedRef.current || !openRef.current || scopeEpochRef.current !== epoch) return;
      showFeedback("ok", "出力内容をクリップボードへコピーしました。");
      feedbackTimerRef.current = window.setTimeout(() => {
        feedbackTimerRef.current = null;
        if (!mountedRef.current || !openRef.current || scopeEpochRef.current !== epoch) return;
        setToolFeedback((prev) =>
          prev?.tone === "ok" && prev.text === "出力内容をクリップボードへコピーしました。"
            ? null
            : prev,
        );
      }, 2400);
    } catch {
      if (!mountedRef.current || !openRef.current || scopeEpochRef.current !== epoch) return;
      showFeedback("error", "コピーに失敗しました。テキスト欄から直接コピーしてください。");
    } finally {
      if (scopeEpochRef.current === epoch) {
        copyInFlightRef.current = false;
      }
    }
  };

  const handleImportJson = () => {
    runWithSyncLock("import", () => {
      if (!shareText.trim()) {
        showFeedback("error", "取り込む JSON テキストを入力欄へ貼り付けてください。");
        return;
      }
      if (getUtf8ByteLength(shareText) > MAX_SHARE_JSON_BYTES) {
        showFeedback(
          "error",
          `JSON の容量が上限（${Math.round(MAX_SHARE_JSON_BYTES / 1024)} KB）を超えています。`,
        );
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(shareText);
      } catch {
        showFeedback("error", "JSON の形式が正しくありません。内容を確認してください。");
        return;
      }
      if (hasDisallowedControlCharInJson(parsed)) {
        showFeedback(
          "error",
          "JSON のキーまたは文字列値に制御文字が含まれているため取り込めません。",
        );
        return;
      }
      const res = importDepthCameraJson(shareText, customPresets, conflictPolicy);
      if (!res.ok) {
        showFeedback("error", res.message);
        return;
      }
      if (res.added + res.overwritten + res.renamed === 0) {
        showFeedback(
          "error",
          res.rejected > 0 || res.skipped > 0
            ? `取り込まれた設定は 0 件でした（${res.message}）。下書きは保持しています。`
            : "取り込み対象の設定が 0 件のため変更しませんでした。下書きは保持しています。",
        );
        return;
      }
      updateAndPersistPresets(res.presets);
      showFeedback(res.rejected > 0 || res.sanitizedCount > 0 ? "warn" : "ok", res.message);
    });
  };

  const activePlaneCount = Object.values(depthState.clipPlanes).filter((p) => p.enabled).length;
  const subjectClipId =
    videoEntries.find((e) => Math.abs((depthState.clipPlanes[e.clip.id]?.depthZ ?? 99) - 0) < 0.5)
      ?.clip.id ??
    videoEntries[Math.min(1, Math.max(0, videoEntries.length - 1))]?.clip.id ??
    "__demo_subject__";
  const backgroundClipId =
    videoEntries.find((e) => (depthState.clipPlanes[e.clip.id]?.depthZ ?? 0) < -0.5)?.clip.id ??
    videoEntries[0]?.clip.id ??
    "__demo_bg__";

  // 上面奥行き図用の座標マッピング (Z: -5.0..+6.5 -> X: 24..496)
  const mapZToDiagramX = (z: number) => {
    const norm = (z - -5.0) / (6.5 - -5.0);
    return 24 + Math.max(0, Math.min(1, norm)) * 472;
  };
  const camDiagramX = mapZToDiagramX(evaluatedCamera.position[2]);
  const camDiagramY = 74 - Math.max(-42, Math.min(42, evaluatedCamera.position[0] * 18));
  const focusZWorld = evaluatedCamera.position[2] - evaluatedCamera.focusDistance;
  const focusDiagramX = mapZToDiagramX(focusZWorld);
  const focusBandHalfPx = Math.max(4, (evaluatedCamera.focusRange * 0.5 * 472) / (6.5 - -5.0));

  const diagramPlanes = (
    videoEntries.length > 0
      ? videoEntries
          .filter((e) => effectiveClipPlanes[e.clip.id]?.enabled)
          .map((e) => ({
            key: e.clip.id,
            label: e.displayName,
            depthZ: effectiveClipPlanes[e.clip.id].depthZ,
          }))
      : (demoFallbackLayers ?? []).map((d) => ({
          key: d.id,
          label: d.displayName,
          depthZ: effectiveClipPlanes[d.id]?.depthZ ?? d.depthZ,
        }))
  ).sort((a, b) => a.depthZ - b.depthZ);

  const diagramPlaneKeys = new Map<string, number>();
  const videoEntryKeys = new Map<string, number>();
  const filteredPresetKeys = new Map<string, number>();
  const cameraKfKeys = new Map<string, number>();
  const focusKfKeys = new Map<string, number>();
  const focusTargetOptionKeys = new Map<string, number>();

  return (
    <div
      ref={modalRootRef}
      data-testid="depth-camera-studio-modal"
      role="dialog"
      aria-modal="true"
      aria-label="多層カメラ・ピントスタジオ"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-2 backdrop-blur-[2px] sm:p-4"
      onMouseDown={(event) => {
        backdropGuardRef.current?.mouseDown({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onMouseUp={(event) => {
        backdropGuardRef.current?.mouseUp({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerDown={(event) => {
        backdropGuardRef.current?.pointerDown({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerUp={(event) => {
        backdropGuardRef.current?.pointerUp({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerCancel={(event) => {
        backdropGuardRef.current?.pointerCancel(event.pointerId);
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-[1160px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl">
        {/* ヘッダー */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Camera className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <h2 className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
              多層カメラ・ピントスタジオ（2.5D 視差と被写界深度）
            </h2>
            <span
              data-testid="depth-modal-status-badge"
              className={`shrink-0 rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold ${
                depthState.camera.enabled
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              }`}
            >
              {depthState.camera.enabled
                ? `多層カメラ有効（${activePlaneCount || diagramPlanes.length} 層）`
                : "平面合成モード"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="depth-modal-toggle-enabled"
              aria-pressed={depthState.camera.enabled}
              onClick={() => depthCameraStoreActions.setEnabled(!depthState.camera.enabled)}
              className={`flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                depthState.camera.enabled
                  ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Check className="h-3.5 w-3.5" />
              <span>{depthState.camera.enabled ? "多層カメラ ON" : "多層カメラを有効化"}</span>
            </button>
            <button
              type="button"
              data-testid="depth-modal-close-btn"
              aria-label="多層カメラスタジオを閉じる"
              onClick={() => {
                if (copyInFlightRef.current) {
                  showFeedback("warn", "コピー処理中のため、完了するまで画面を閉じられません。");
                  return;
                }
                if (isClosingRef.current) return;
                isClosingRef.current = true;
                onCloseRef.current();
              }}
              className="flex h-7 w-7 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* 専用履歴・2案比較・独自設定・撮影指示表共有ツールバー */}
        <div
          data-testid="depth-ops-toolbar"
          className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-1.5"
        >
          <button
            type="button"
            disabled={historyState.past.length === 0}
            data-testid="depth-history-undo-btn"
            onClick={handleUndoHistory}
            className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-3 w-3 shrink-0" />
            戻す
          </button>
          <button
            type="button"
            disabled={historyState.future.length === 0}
            data-testid="depth-history-redo-btn"
            onClick={handleRedoHistory}
            className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-3 w-3 shrink-0" />
            進む
          </button>
          <span
            data-testid="depth-history-count"
            className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            履歴 {historyState.past.length}/{DEPTH_CAMERA_HISTORY_LIMIT}
          </span>
          <span className="mx-0.5 h-3.5 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
          <button
            type="button"
            data-testid="depth-record-a-btn"
            onClick={() => handleRecordAbSlot("A")}
            className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            案A記録
          </button>
          <button
            type="button"
            disabled={!slotA}
            data-testid="depth-apply-a-btn"
            onClick={() => handleApplyAbSlot(slotA)}
            className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            案A
          </button>
          <button
            type="button"
            data-testid="depth-record-b-btn"
            onClick={() => handleRecordAbSlot("B")}
            className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            案B記録
          </button>
          <button
            type="button"
            disabled={!slotB}
            data-testid="depth-apply-b-btn"
            onClick={() => handleApplyAbSlot(slotB)}
            className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            案B
          </button>
          {abComparison && (
            <span
              data-testid="depth-ab-diff-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--tone-amber-fg)]"
            >
              差分 {abComparison.diffCount}項目
            </span>
          )}
          <div className="flex items-center gap-1.5 sm:ml-auto">
            <button
              type="button"
              data-testid="depth-presets-drawer-toggle"
              aria-expanded={activeDrawer === "presets"}
              onClick={() => setActiveDrawer((prev) => (prev === "presets" ? "none" : "presets"))}
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                activeDrawer === "presets"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <BookmarkPlus className="h-3 w-3 shrink-0" />
              独自見本{customPresets.length > 0 ? ` (${customPresets.length})` : ""}
            </button>
            <button
              type="button"
              data-testid="depth-share-drawer-toggle"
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
            role={toolFeedback.tone === "ok" ? "status" : "alert"}
            data-testid="depth-tool-feedback"
            aria-live={toolFeedback.tone === "ok" ? "polite" : "assertive"}
            className={`border-b border-[var(--border-subtle)] px-4 py-1 text-[10px] ${
              toolFeedback.tone === "ok"
                ? "bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : toolFeedback.tone === "error"
                  ? "bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
            }`}
          >
            {toolFeedback.text}
          </p>
        )}

        {activeDrawer === "presets" && (
          <div
            data-testid="depth-presets-drawer"
            className="space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                data-testid="depth-preset-name-input"
                aria-label="独自カメラ設定名"
                placeholder="設定名（例: 引き寄り二段視差）"
                value={presetNameInput}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e) || e.repeat) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSaveCustomPreset();
                  }
                }}
                onChange={(e) => setPresetNameInput(e.target.value)}
                className="h-[26px] min-w-[160px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
              />
              <input
                type="text"
                data-testid="depth-preset-memo-input"
                aria-label="独自カメラ設定メモ"
                placeholder="用途メモ（任意）"
                value={presetMemoInput}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e) || e.repeat) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSaveCustomPreset();
                  }
                }}
                onChange={(e) => setPresetMemoInput(e.target.value)}
                className="h-[26px] min-w-[160px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
              />
              <button
                type="button"
                data-testid="depth-preset-save-btn"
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
                  data-testid="depth-preset-search"
                  aria-label="独自カメラ設定を検索"
                  placeholder="名前・メモで検索"
                  value={presetSearch}
                  onChange={(e) => setPresetSearch(e.target.value)}
                  className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
                />
              </div>
              <button
                type="button"
                data-testid="depth-preset-fav-filter"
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
                data-testid="depth-preset-count"
                className="whitespace-nowrap text-[10px] tabular-nums text-[var(--text-secondary)]"
              >
                表示 {filteredPresets.length} / {customPresets.length} 件（既定3種保護中）
              </span>
            </div>
            {filteredPresets.length === 0 ? (
              <p className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[10px] text-[var(--text-secondary)]">
                該当する独自カメラ設定はありません。
              </p>
            ) : (
              <div className="grid max-h-36 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                {filteredPresets.map((preset) => (
                  <div
                    key={nextOccurrenceKey(filteredPresetKeys, preset.id)}
                    data-testid="depth-custom-preset-card"
                    className="flex min-w-0 items-center gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5"
                  >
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
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                        {preset.name}
                      </div>
                      <div className="truncate text-[10px] text-[var(--text-secondary)] tabular-nums">
                        層{preset.planes.length}・画角{preset.camera.cameraFovYDeg.toFixed(0)}°
                        {preset.memo ? `・${preset.memo}` : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleApplyCustomPreset(preset)}
                      className="h-[22px] shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      aria-label={`${preset.name}を削除`}
                      onClick={() => handleDeleteCustomPreset(preset.id)}
                      className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeDrawer === "share" && (
          <div
            data-testid="depth-share-drawer"
            className="space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="depth-export-md"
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
                data-testid="depth-export-csv"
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
                data-testid="depth-export-json"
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
                data-testid="depth-share-copy"
                onClick={handleCopyShareText}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3 w-3 shrink-0" />
                コピー
              </button>
              <button
                type="button"
                data-testid="depth-share-download"
                onClick={() => handleRunExport(shareFormat, true)}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3 w-3 shrink-0" />
                保存
              </button>
              <button
                type="button"
                data-testid="depth-import-json"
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
                {DEPTH_CAMERA_CONFLICT_OPTIONS.map((opt) => {
                  const active = conflictPolicy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`depth-conflict-${opt.id}`}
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
              data-testid="depth-share-textarea"
              aria-label="撮影指示表・共有パック"
              placeholder="MD表 / CSV表 / JSON の出力確認、または取り込みたい JSON をここへ貼り付け"
              value={shareText}
              onChange={(e) => setShareText(e.target.value)}
              rows={3}
              className="w-full min-w-0 resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
            />
          </div>
        )}

        {/* 本体 2 カラム（左: プレビュー＋上面図＋タイムライン操作 / 右: 設定タブ） */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[minmax(0,1.25fr)_minmax(340px,0.95fr)]">
          {/* 左側ステージ */}
          <div className="flex min-w-0 flex-col gap-3 border-b border-[var(--border-default)] bg-[var(--bg-canvas)] p-4 lg:border-b-0 lg:border-r">
            {/* クイック撮影プリセットバー */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="depth-preset-auto-3layer"
                onClick={() =>
                  depthCameraStoreActions.applyThreeLayerAutoSetup(
                    videoEntries.length > 0
                      ? videoEntries.map((e) => e.clip.id)
                      : ["__demo_bg__", "__demo_subject__", "__demo_fg__"],
                  )
                }
                className="flex items-center gap-1 rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--tone-blue-fg)] transition-colors hover:bg-[var(--tone-blue-bg-hover)]"
              >
                <Layers className="h-3.5 w-3.5" />
                <span>前景・人物・背景を自動配置</span>
              </button>
              <button
                type="button"
                data-testid="depth-preset-lateral-parallax"
                onClick={() =>
                  depthCameraStoreActions.applyLateralParallaxPreset(durationMs, subjectClipId)
                }
                className="flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span>横移動で視差をつける</span>
              </button>
              <button
                type="button"
                data-testid="depth-preset-dolly-rack"
                onClick={() =>
                  depthCameraStoreActions.applyDollyRackFocusPreset(
                    durationMs,
                    subjectClipId,
                    backgroundClipId,
                  )
                }
                className="flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Focus className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                <span>人物寄り→遠景へピント移動</span>
              </button>
              <button
                type="button"
                data-testid="depth-preset-reset-camera"
                onClick={() =>
                  depthCameraStoreActions.updateCamera({
                    ...createDefaultDepthCameraConfig(),
                    enabled: depthState.camera.enabled,
                  })
                }
                className="flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:ml-auto"
              >
                <RotateCcw className="h-3 w-3" />
                <span>初期視点へ</span>
              </button>
            </div>

            {/* 2.5D ライブプレビューキャンバス */}
            <div className="relative overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
              <canvas
                ref={previewCanvasRef}
                width={560}
                height={315}
                data-testid="depth-camera-preview-canvas"
                className="block aspect-video w-full"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[10px] text-[var(--text-secondary)] tabular-nums">
                <span>
                  カメラ位置 X:{evaluatedCamera.position[0].toFixed(2)} / Y:
                  {evaluatedCamera.position[1].toFixed(2)} / Z:
                  {evaluatedCamera.position[2].toFixed(2)}（画角{" "}
                  {evaluatedCamera.fovYDeg.toFixed(0)}°）
                </span>
                <span>
                  ピント距離:{" "}
                  <strong className="text-[var(--text-primary)]">
                    {evaluatedCamera.focusDistance.toFixed(2)}
                  </strong>{" "}
                  / 幅 {evaluatedCamera.focusRange.toFixed(2)} / ボケ{" "}
                  {evaluatedCamera.dofEnabled
                    ? `${evaluatedCamera.blurRadius.toFixed(1)}px`
                    : "OFF"}
                </span>
              </div>
            </div>

            {/* 再生＆タイムラインスクラブバー */}
            <div className="flex flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="depth-modal-play-btn"
                  onClick={() => setPlaying((p) => !p)}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  aria-label={playing ? "一時停止" : "再生"}
                >
                  {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                </button>
                <input
                  type="range"
                  aria-label="多層カメラ確認時刻"
                  data-testid="depth-modal-playhead-slider"
                  min={0}
                  max={durationMs}
                  step={50}
                  value={Math.min(durationMs, Math.max(0, studio.playheadMs))}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (raw === "") return;
                    const next = Number(raw);
                    if (Number.isFinite(next)) {
                      studio.setPlayheadMs(Math.max(0, Math.min(durationMs, next)));
                    }
                  }}
                  className="h-1.5 min-w-0 flex-1 accent-[var(--accent-focus)]"
                />
                <span className="shrink-0 text-[11px] font-medium text-[var(--text-primary)] tabular-nums">
                  {formatRulerLabel(studio.playheadMs)} / {formatRulerLabel(durationMs)}
                </span>
              </div>

              {/* 上面奥行き図（カメラ・合焦帯・各面の Z 位置） */}
              <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span className="font-semibold text-[var(--text-primary)]">
                    上面奥行きマップ（左: 奥の背景 → 右: 手前の前景・カメラ）
                  </span>
                  <span className="shrink-0 whitespace-nowrap">緑帯＝ピントが合う範囲</span>
                </div>
                <svg
                  viewBox="0 0 520 132"
                  role="img"
                  aria-label="多層カメラ奥行き配置の上面図"
                  className="h-[116px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                >
                  {/* 目盛り線 */}
                  {[-4, -2, 0, 2, 4].map((zTick) => {
                    const x = mapZToDiagramX(zTick);
                    return (
                      <g key={zTick}>
                        <line
                          x1={x}
                          y1={12}
                          x2={x}
                          y2={112}
                          stroke="var(--border-subtle)"
                          strokeDasharray="3 3"
                          strokeWidth="1"
                        />
                        <text
                          x={x}
                          y={125}
                          textAnchor="middle"
                          fontSize="10"
                          fill="var(--text-secondary)"
                        >
                          Z={zTick}
                        </text>
                      </g>
                    );
                  })}

                  {/* 合焦範囲バンド */}
                  {evaluatedCamera.dofEnabled && (
                    <rect
                      x={focusDiagramX - focusBandHalfPx}
                      y={14}
                      width={focusBandHalfPx * 2}
                      height={96}
                      fill="var(--status-ok)"
                      fillOpacity="0.18"
                      stroke="var(--status-ok)"
                      strokeWidth="1"
                    />
                  )}

                  {/* カメラ視錐台とアイコン */}
                  <polygon
                    points={`${camDiagramX},${camDiagramY} 24,18 24,108`}
                    fill="var(--accent-focus)"
                    fillOpacity="0.1"
                  />
                  <circle cx={camDiagramX} cy={camDiagramY} r="6" fill="var(--accent-focus)" />
                  <text
                    x={Math.min(488, camDiagramX)}
                    y={Math.max(14, camDiagramY - 10)}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="600"
                    fill="var(--text-primary)"
                  >
                    カメラ
                  </text>

                  {/* 各奥行き面 */}
                  {diagramPlanes.map((plane, idx) => {
                    const x = mapZToDiagramX(plane.depthZ);
                    const yLabel = 19 + (idx % 3) * 19;
                    const shortLabel = plane.label.replace(/（.*$/, "").slice(0, 10);
                    const pillW = Math.max(46, shortLabel.length * 10.5 + 12);
                    const halfPill = pillW / 2;
                    const clampedX = Math.max(halfPill + 4, Math.min(520 - halfPill - 4, x));
                    return (
                      <g
                        key={nextOccurrenceKey(diagramPlaneKeys, plane.key)}
                        data-testid={`depth-map-plane-${idx}`}
                      >
                        <line
                          x1={x}
                          y1={24}
                          x2={x}
                          y2={104}
                          stroke={
                            plane.depthZ > 0.4
                              ? "var(--status-warn)"
                              : plane.depthZ < -0.4
                                ? "var(--tone-cyan-fg)"
                                : "var(--status-ok)"
                          }
                          strokeWidth="3"
                        />
                        <rect
                          x={clampedX - pillW / 2}
                          y={yLabel - 11}
                          width={pillW}
                          height={15}
                          rx="3"
                          fill="var(--bg-canvas)"
                          stroke="var(--border-subtle)"
                          strokeWidth="0.7"
                        />
                        <text
                          x={clampedX}
                          y={yLabel}
                          textAnchor="middle"
                          fontSize="10"
                          fontWeight="600"
                          fill="var(--text-primary)"
                        >
                          {shortLabel}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          </div>

          {/* 右側コントロールパネル */}
          <div className="flex min-w-0 flex-col bg-[var(--bg-panel)]">
            {/* タブ切り替え */}
            <div
              role="tablist"
              aria-label="多層カメラ設定タブ"
              className="grid grid-cols-3 border-b border-[var(--border-default)] bg-[var(--bg-surface)] text-[11px] font-semibold"
            >
              {(
                [
                  { id: "layers", label: "奥行き配置", icon: Layers },
                  { id: "camera", label: "視点カメラ", icon: Camera },
                  { id: "focus", label: "ピント移動", icon: Focus },
                ] as const
              ).map(({ id, label, icon: Icon }) => {
                const active = activeControlTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    data-testid={`depth-modal-tab-${id}`}
                    aria-selected={active}
                    onClick={() => setActiveControlTab(id)}
                    className={`flex items-center justify-center gap-1.5 border-b-2 px-2 py-2.5 transition-colors ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
                        : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-3.5 text-[11px]">
              {/* タブ 1: 奥行き配置 */}
              {activeControlTab === "layers" && (
                <>
                  <p className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    前景・人物・背景に異なる奥行き距離を割り当てると、1
                    台のカメラを動かすだけで手前ほど大きく動く視差と自然な遮蔽・ボケが得られます。
                  </p>

                  {videoEntries.length === 0 ? (
                    <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-center text-[11px] text-[var(--text-secondary)]">
                      タイムラインに映像・画像クリップを追加すると、ここに各素材の奥行き設定が表示されます（現在は見本
                      3 層でカメラ動作を確認できます）。
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {videoEntries.map((entry) => {
                        const plane = effectiveClipPlanes[entry.clip.id] ?? null;
                        const isSelected = selectedEntry?.clip.id === entry.clip.id;
                        const depthVal = plane?.enabled ? plane.depthZ : null;
                        return (
                          <button
                            key={nextOccurrenceKey(videoEntryKeys, entry.clip.id)}
                            type="button"
                            data-testid={`depth-layer-row-${entry.trackOrder}`}
                            onClick={() => depthCameraStoreActions.selectClip(entry.clip.id)}
                            className={`flex w-full items-center justify-between gap-2 rounded-[4px] border px-2.5 py-2 text-left transition-colors ${
                              isSelected
                                ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)]"
                                : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="truncate font-semibold text-[var(--text-primary)]">
                                {entry.displayName}
                              </div>
                              <div className="text-[10px] text-[var(--text-secondary)]">
                                {entry.trackLabel}
                              </div>
                            </div>
                            <span className="shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] tabular-nums">
                              {depthVal != null
                                ? `${formatDepthRoleLabel(depthVal)} (Z=${depthVal.toFixed(1)})`
                                : "平面のまま"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {selectedEntry && (
                    <div className="space-y-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-[var(--text-primary)]">
                          選択素材: {selectedEntry.displayName}
                        </span>
                        <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                          <input
                            type="checkbox"
                            checked={Boolean(depthState.clipPlanes[selectedEntry.clip.id]?.enabled)}
                            onChange={(e) => {
                              if (e.target.checked) {
                                depthCameraStoreActions.setClipPlane(selectedEntry.clip.id, {
                                  enabled: true,
                                });
                              } else {
                                depthCameraStoreActions.setClipPlane(selectedEntry.clip.id, {
                                  enabled: false,
                                });
                              }
                            }}
                          />
                          <span>多層カメラ対象</span>
                        </label>
                      </div>

                      {/* 役割プリセット */}
                      <div className="grid grid-cols-3 gap-1.5">
                        {DEPTH_PLANE_ROLE_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            data-testid={`depth-role-preset-${preset.id}`}
                            onClick={() =>
                              depthCameraStoreActions.setClipPlane(selectedEntry.clip.id, {
                                enabled: true,
                                depthZ: preset.depthZ,
                              })
                            }
                            className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>

                      {depthState.clipPlanes[selectedEntry.clip.id]?.enabled && (
                        <div className="space-y-2 pt-1">
                          {(() => {
                            const clipId = selectedEntry.clip.id;
                            const committedPlane = depthState.clipPlanes[clipId];
                            const depthZVal = sliderDrafts.getValue(
                              `plane.${clipId}.depthZ`,
                              committedPlane.depthZ,
                            );
                            const scaleVal = sliderDrafts.getValue(
                              `plane.${clipId}.scale`,
                              committedPlane.scale,
                            );
                            const offsetXVal = sliderDrafts.getValue(
                              `plane.${clipId}.offsetX`,
                              committedPlane.offsetX,
                            );
                            return (
                              <>
                                <label className="block space-y-1">
                                  <div className="flex justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
                                    <span>奥行き距離（Z：奥 ← 0 → 手前）</span>
                                    <span className="font-semibold text-[var(--text-primary)]">
                                      {depthZVal.toFixed(2)}
                                    </span>
                                  </div>
                                  <input
                                    type="range"
                                    min={-8}
                                    max={3.2}
                                    step={0.1}
                                    value={depthZVal}
                                    {...bindTrackedRange(
                                      `plane.${clipId}.depthZ`,
                                      committedPlane.depthZ,
                                      (nextVal) =>
                                        depthCameraStoreActions.setClipPlane(clipId, {
                                          depthZ: nextVal,
                                        }),
                                    )}
                                    className="w-full accent-[var(--accent-focus)]"
                                  />
                                </label>

                                <div className="grid grid-cols-2 gap-2">
                                  <label className="block space-y-1">
                                    <div className="flex justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
                                      <span>拡大倍率</span>
                                      <span className="font-semibold text-[var(--text-primary)]">
                                        {scaleVal.toFixed(2)}x
                                      </span>
                                    </div>
                                    <input
                                      type="range"
                                      min={0.25}
                                      max={3.0}
                                      step={0.05}
                                      value={scaleVal}
                                      {...bindTrackedRange(
                                        `plane.${clipId}.scale`,
                                        committedPlane.scale,
                                        (nextVal) =>
                                          depthCameraStoreActions.setClipPlane(clipId, {
                                            scale: nextVal,
                                          }),
                                      )}
                                      className="w-full accent-[var(--accent-focus)]"
                                    />
                                  </label>
                                  <label className="block space-y-1">
                                    <div className="flex justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
                                      <span>左右オフセット</span>
                                      <span className="font-semibold text-[var(--text-primary)]">
                                        {offsetXVal.toFixed(2)}
                                      </span>
                                    </div>
                                    <input
                                      type="range"
                                      min={-2}
                                      max={2}
                                      step={0.05}
                                      value={offsetXVal}
                                      {...bindTrackedRange(
                                        `plane.${clipId}.offsetX`,
                                        committedPlane.offsetX,
                                        (nextVal) =>
                                          depthCameraStoreActions.setClipPlane(clipId, {
                                            offsetX: nextVal,
                                          }),
                                      )}
                                      className="w-full accent-[var(--accent-focus)]"
                                    />
                                  </label>
                                </div>
                              </>
                            );
                          })()}

                          <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                            <input
                              type="checkbox"
                              checked={
                                depthState.clipPlanes[selectedEntry.clip.id].autoScaleForDepth
                              }
                              onChange={(e) =>
                                depthCameraStoreActions.setClipPlane(selectedEntry.clip.id, {
                                  autoScaleForDepth: e.target.checked,
                                })
                              }
                            />
                            <span>奥行きに応じて基準サイズを自動補正する</span>
                          </label>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* タブ 2: 視点カメラ */}
              {activeControlTab === "camera" && (
                <div className="space-y-3">
                  <div className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                    <div className="font-semibold text-[var(--text-primary)]">基準カメラ姿勢</div>

                    {(
                      [
                        { label: "横移動（X）", axis: 0, min: -3, max: 3, step: 0.05 },
                        { label: "上下移動（Y）", axis: 1, min: -2, max: 2, step: 0.05 },
                        { label: "寄り・引き（Z）", axis: 2, min: 1.5, max: 12, step: 0.1 },
                      ] as const
                    ).map(({ label, axis, min, max, step }) => {
                      const committedVal = depthState.camera.cameraPosition[axis];
                      const displayVal = sliderDrafts.getValue(`cam.pos.${axis}`, committedVal);
                      return (
                        <label key={label} className="block space-y-1">
                          <div className="flex justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
                            <span>{label}</span>
                            <span className="font-semibold text-[var(--text-primary)]">
                              {displayVal.toFixed(2)}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={min}
                            max={max}
                            step={step}
                            value={displayVal}
                            {...bindTrackedRange(`cam.pos.${axis}`, committedVal, (val) => {
                              const latestCam = getDepthCameraState().camera;
                              const nextPos: [number, number, number] = [
                                ...latestCam.cameraPosition,
                              ];
                              const nextTarget: [number, number, number] = [
                                ...latestCam.cameraTarget,
                              ];
                              nextPos[axis] = val;
                              if (axis === 0 || axis === 1) {
                                nextTarget[axis] = val;
                              }
                              depthCameraStoreActions.updateCamera({
                                enabled: true,
                                cameraPosition: nextPos,
                                cameraTarget: nextTarget,
                              });
                            })}
                            className="w-full accent-[var(--accent-focus)]"
                          />
                        </label>
                      );
                    })}

                    <label className="block space-y-1">
                      <div className="flex justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
                        <span>レンズ画角（FOV）</span>
                        <span className="font-semibold text-[var(--text-primary)]">
                          {draftCamera.cameraFovYDeg.toFixed(0)}°
                        </span>
                      </div>
                      <input
                        type="range"
                        min={20}
                        max={85}
                        step={1}
                        value={draftCamera.cameraFovYDeg}
                        {...bindTrackedRange("cam.fov", depthState.camera.cameraFovYDeg, (val) =>
                          depthCameraStoreActions.updateCamera({
                            cameraFovYDeg: val,
                          }),
                        )}
                        className="w-full accent-[var(--accent-focus)]"
                      />
                    </label>
                  </div>

                  {/* カメラ変化点リスト */}
                  <div className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--text-primary)]">
                        カメラ変化点（{depthState.camera.cameraKeyframes.length} 件）
                      </span>
                      <button
                        type="button"
                        data-testid="depth-add-camera-kf-btn"
                        onClick={() =>
                          depthCameraStoreActions.upsertCameraKeyframe({
                            timeMs: studio.playheadMs,
                            position: [...depthState.camera.cameraPosition],
                            target: [...depthState.camera.cameraTarget],
                            fovYDeg: depthState.camera.cameraFovYDeg,
                            rollDeg: depthState.camera.cameraRollDeg,
                            easing: "ease_in_out",
                          })
                        }
                        className="flex items-center gap-1 rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 py-1 text-[10px] font-semibold text-[var(--tone-blue-fg)]"
                      >
                        <Plus className="h-3 w-3" />
                        <span>現在時刻へ記録</span>
                      </button>
                    </div>

                    {depthState.camera.cameraKeyframes.length === 0 ? (
                      <p className="text-[10px] text-[var(--text-secondary)]">
                        変化点はありません。上のプリセットまたは「現在時刻へ記録」でカメラ移動を追加できます。
                      </p>
                    ) : (
                      <div className="space-y-1">
                        {depthState.camera.cameraKeyframes.map((kf) => (
                          <div
                            key={nextOccurrenceKey(cameraKfKeys, String(kf.timeMs))}
                            className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px] tabular-nums"
                          >
                            <button
                              type="button"
                              onClick={() => studio.setPlayheadMs(kf.timeMs)}
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[var(--text-primary)] hover:text-[var(--accent-focus)]"
                            >
                              <Diamond className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                              <span className="font-semibold">{formatRulerLabel(kf.timeMs)}</span>
                              <span className="truncate text-[var(--text-secondary)]">
                                X:{kf.position[0].toFixed(2)} Z:{kf.position[2].toFixed(2)}
                              </span>
                            </button>
                            <button
                              type="button"
                              aria-label={`${formatRulerLabel(kf.timeMs)}のカメラ変化点を削除`}
                              onClick={() =>
                                depthCameraStoreActions.removeCameraKeyframe(kf.timeMs)
                              }
                              className="text-[var(--text-secondary)] hover:text-[var(--btn-danger-fg)]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* タブ 3: ピント移動（被写界深度） */}
              {activeControlTab === "focus" && (
                <div className="space-y-3">
                  <div className="space-y-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--text-primary)]">
                        被写界深度（ピントとボケ）
                      </span>
                      <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-primary)]">
                        <input
                          type="checkbox"
                          data-testid="depth-dof-enabled-checkbox"
                          checked={depthState.camera.dofEnabled}
                          onChange={(e) =>
                            depthCameraStoreActions.updateCamera({ dofEnabled: e.target.checked })
                          }
                        />
                        <span>有効</span>
                      </label>
                    </div>

                    <label className="block space-y-1">
                      <span className="text-[10px] text-[var(--text-secondary)]">
                        ピント合わせ方式
                      </span>
                      <select
                        value={depthState.camera.dofFocusMode}
                        onChange={(e) =>
                          depthCameraStoreActions.updateCamera({
                            dofFocusMode: e.target.value as DepthFocusMode,
                          })
                        }
                        className="w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 py-1.5 text-[11px] text-[var(--select-fg)]"
                      >
                        <option value="follow_clip">選択素材へ自動追従</option>
                        <option value="follow_target">カメラ注視点へ自動追従</option>
                        <option value="manual">ピント距離を手動指定</option>
                      </select>
                    </label>

                    {depthState.camera.dofFocusMode === "follow_clip" && (
                      <label className="block space-y-1">
                        <span className="text-[10px] text-[var(--text-secondary)]">
                          ピントを合わせる素材
                        </span>
                        <select
                          value={depthState.camera.dofFocusTargetClipId ?? ""}
                          onChange={(e) =>
                            depthCameraStoreActions.updateCamera({
                              dofFocusTargetClipId: e.target.value || null,
                            })
                          }
                          className="w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 py-1.5 text-[11px] text-[var(--select-fg)]"
                        >
                          <option value="">自動選択</option>
                          {(videoEntries.length > 0
                            ? videoEntries.map((entry) => ({
                                id: entry.clip.id,
                                label: entry.displayName,
                              }))
                            : (demoFallbackLayers ?? []).map((demo) => ({
                                id: demo.id,
                                label: demo.displayName,
                              }))
                          ).map((item) => (
                            <option
                              key={nextOccurrenceKey(focusTargetOptionKeys, item.id)}
                              value={item.id}
                            >
                              {item.label}（距離 {(planeDepths[item.id] ?? 5.0).toFixed(1)}）
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <label className="block space-y-1">
                      <div className="flex justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
                        <span>ピント距離</span>
                        <span className="font-semibold text-[var(--text-primary)]">
                          {draftCamera.dofFocusDistance.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={1.0}
                        max={14.0}
                        step={0.1}
                        value={draftCamera.dofFocusDistance}
                        {...bindTrackedRange(
                          "dof.distance",
                          depthState.camera.dofFocusDistance,
                          (val) =>
                            depthCameraStoreActions.updateCamera({
                              dofFocusMode: "manual",
                              dofFocusDistance: val,
                            }),
                        )}
                        className="w-full accent-[var(--accent-focus)]"
                      />
                    </label>

                    <div className="grid grid-cols-2 gap-2">
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
                          <span>ピント幅</span>
                          <span className="font-semibold text-[var(--text-primary)]">
                            {draftCamera.dofFocusRange.toFixed(2)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.2}
                          max={4.0}
                          step={0.05}
                          value={draftCamera.dofFocusRange}
                          {...bindTrackedRange(
                            "dof.range",
                            depthState.camera.dofFocusRange,
                            (val) =>
                              depthCameraStoreActions.updateCamera({
                                dofFocusRange: val,
                              }),
                          )}
                          className="w-full accent-[var(--accent-focus)]"
                        />
                      </label>

                      <label className="block space-y-1">
                        <div className="flex justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
                          <span>ボケの強さ</span>
                          <span className="font-semibold text-[var(--text-primary)]">
                            {draftCamera.dofBlurRadius.toFixed(1)}px
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={20}
                          step={0.5}
                          value={draftCamera.dofBlurRadius}
                          {...bindTrackedRange("dof.blur", depthState.camera.dofBlurRadius, (val) =>
                            depthCameraStoreActions.updateCamera({
                              dofBlurRadius: val,
                            }),
                          )}
                          className="w-full accent-[var(--accent-focus)]"
                        />
                      </label>
                    </div>
                  </div>

                  {/* ピント変化点（ラックフォーカス） */}
                  <div className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--text-primary)]">
                        ピント移動の変化点（{depthState.camera.focusKeyframes.length} 件）
                      </span>
                      <button
                        type="button"
                        data-testid="depth-add-focus-kf-btn"
                        onClick={() =>
                          depthCameraStoreActions.upsertFocusKeyframe({
                            timeMs: studio.playheadMs,
                            focusDistance: evaluatedCamera.focusDistance,
                            focusRange: depthState.camera.dofFocusRange,
                            blurRadius: depthState.camera.dofBlurRadius,
                            focusTargetClipId:
                              depthState.camera.dofFocusMode === "follow_clip"
                                ? depthState.camera.dofFocusTargetClipId
                                : null,
                            easing: "ease_in_out",
                          })
                        }
                        className="flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
                      >
                        <Plus className="h-3 w-3" />
                        <span>現在時刻へ記録</span>
                      </button>
                    </div>

                    {depthState.camera.focusKeyframes.length === 0 ? (
                      <p className="text-[10px] text-[var(--text-secondary)]">
                        時刻ごとにピント距離や対象素材を記録すると、位置関係を保ったまま人物から遠景へ滑らかにピントが移ります。
                      </p>
                    ) : (
                      <div className="space-y-1">
                        {depthState.camera.focusKeyframes.map((kf) => {
                          const targetName = kf.focusTargetClipId
                            ? (videoEntries.find((e) => e.clip.id === kf.focusTargetClipId)
                                ?.displayName ??
                              demoFallbackLayers?.find((d) => d.id === kf.focusTargetClipId)
                                ?.displayName ??
                              "指定素材")
                            : `距離 ${kf.focusDistance.toFixed(1)}`;
                          return (
                            <div
                              key={nextOccurrenceKey(focusKfKeys, String(kf.timeMs))}
                              className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px] tabular-nums"
                            >
                              <button
                                type="button"
                                onClick={() => studio.setPlayheadMs(kf.timeMs)}
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[var(--text-primary)] hover:text-[var(--accent-focus)]"
                              >
                                <Eye className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                                <span className="font-semibold">{formatRulerLabel(kf.timeMs)}</span>
                                <span className="truncate text-[var(--text-secondary)]">
                                  {targetName} / ボケ {kf.blurRadius.toFixed(1)}px
                                </span>
                              </button>
                              <button
                                type="button"
                                aria-label={`${formatRulerLabel(kf.timeMs)}のピント変化点を削除`}
                                onClick={() =>
                                  depthCameraStoreActions.removeFocusKeyframe(kf.timeMs)
                                }
                                className="text-[var(--text-secondary)] hover:text-[var(--btn-danger-fg)]"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
