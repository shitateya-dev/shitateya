/**
 * 3D マルチキーフレーム・カメラ軌道演出＆AOV レンダーパス分割検品スタジオパネル。
 * - カメラタブ: 多点軌道プリセット・経由点管理・上下並び替え・軌道俯瞰図 SVG・再生（rAF + visibilitychange）・Undo/Redo
 * - 検品タブ: 6 種 AOV パス切替・分割比較スライダー・Depth/Shadow 基準・LookDev 判定・JSON/CSV/Markdown 入出力
 * 全色トークンは `src/styles/theme.css` のセマンティック CSS 変数のみ使用する。
 */

import {
  ArrowDown,
  ArrowUp,
  Camera,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileUp,
  Pause,
  Play,
  Plus,
  Redo2,
  ScanSearch,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { CinemaCameraOpticsAovStudioPanel } from "./CinemaCameraOpticsAovStudioPanel";
import type { LookDevShadingMode } from "./lookDevShading";
import {
  AOV_PASS_SPECS,
  type AovPassId,
  type AovSceneObjectProxy,
  buildCameraAovCsv,
  buildCameraAovJsonPack,
  buildCameraAovMarkdown,
  CAMERA_CHOREO_EASINGS,
  CAMERA_CHOREO_PRESETS,
  type CameraChoreoEasing,
  type CameraChoreoPresetId,
  type CameraWaypoint,
  clampNum,
  composeAovSplitWipe,
  computeAovInspectionReport,
  computeCameraTrajectorySvgPaths,
  createWaypointId,
  evaluateAovPassBuffers,
  evaluateCameraChoreographyAtTime,
  generateCameraChoreoPreset,
  getAovPassSpec,
  MAX_DURATION_SEC,
  MAX_WAYPOINTS,
  MIN_DURATION_SEC,
  measureUtf8Bytes,
  normalizeAovConfig,
  PACK_JSON_LIMITS,
  parseCameraAovJsonPack,
  reorderWaypoint,
  roundNum,
  type Scene3DCameraAovState,
  sortWaypointsByTime,
  validateWaypointLabel,
  validateWaypointMemo,
} from "./scene3dCameraChoreographyEngine";
import {
  defaultCameraAovStore,
  useScene3DCameraAovSnapshot,
} from "./scene3dCameraChoreographyStore";
import type { Camera3D, LightingRig3D } from "./scene3dMath";

export interface Scene3DCameraAovPanelProps {
  readonly mode: "camera" | "inspect";
  readonly projectId?: string | null;
  readonly storage?: Storage | null;
  readonly defaultExpanded?: boolean;
  readonly currentCamera: Camera3D;
  readonly lighting: LightingRig3D;
  readonly objects: readonly AovSceneObjectProxy[];
  readonly onApplyCameraPose: (camera: Camera3D) => void;
  readonly onSelectViewportShading: (mode: LookDevShadingMode) => void;
}

type ConfirmAction =
  | {
      readonly kind: "apply-preset";
      readonly presetId: CameraChoreoPresetId;
      readonly label: string;
    }
  | { readonly kind: "clear-all" }
  | { readonly kind: "import-json"; readonly state: Scene3DCameraAovState };

const BLOB_REVOKE_DELAY_MS = 1500;
const AOV_PREVIEW_W = 192;
const AOV_PREVIEW_H = 108;

function isImeComposing(event: {
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number };
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}): boolean {
  const ne = event.nativeEvent;
  return Boolean(
    event.isComposing || ne?.isComposing || event.keyCode === 229 || ne?.keyCode === 229,
  );
}

function makeUniqueKey(seen: Map<string, number>, raw: string): string {
  const count = seen.get(raw) ?? 0;
  seen.set(raw, count + 1);
  return count === 0 ? raw : `${raw}#${count}`;
}

export function Scene3DCameraAovPanel({
  mode,
  projectId,
  storage,
  defaultExpanded = false,
  currentCamera,
  lighting,
  objects,
  onApplyCameraPose,
  onSelectViewportShading,
}: Scene3DCameraAovPanelProps) {
  const uid = useId();
  const snapshot = useScene3DCameraAovSnapshot(projectId, storage);
  const state = snapshot.state;

  const [expanded, setExpanded] = useState<boolean>(defaultExpanded);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [editingWaypointId, setEditingWaypointId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState<string>("");
  const [draftMemo, setDraftMemo] = useState<string>("");
  const [draftTimeSec, setDraftTimeSec] = useState<string>("0");
  const [draftDistance, setDraftDistance] = useState<string>("7.6");
  const [draftYaw, setDraftYaw] = useState<string>("0");
  const [draftPitch, setDraftPitch] = useState<string>("14");
  const [draftFov, setDraftFov] = useState<string>("45");
  const [draftEasing, setDraftEasing] = useState<CameraChoreoEasing>("ease-in-out");

  const [shareOpen, setShareOpen] = useState<boolean>(false);
  const [shareText, setShareText] = useState<string>("");
  const [importingFile, setImportingFile] = useState<boolean>(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const rafIdRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);
  const playTimeRef = useRef<number>(state.currentTimeSec);
  const stateRef = useRef<Scene3DCameraAovState>(state);
  const onApplyCameraPoseRef = useRef(onApplyCameraPose);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileReaderRef = useRef<FileReader | null>(null);
  const fileReadGenRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const blobTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const revokedUrlsRef = useRef<Set<string>>(new Set());

  stateRef.current = state;
  onApplyCameraPoseRef.current = onApplyCameraPose;
  playTimeRef.current = state.currentTimeSec;

  const setError = useCallback((msg: string) => {
    setStatusMessage(null);
    setAlertMessage(msg);
  }, []);

  const setOk = useCallback((msg: string) => {
    setAlertMessage(null);
    setStatusMessage(msg);
  }, []);

  const stopPlayback = useCallback(() => {
    if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafIdRef.current);
    }
    rafIdRef.current = null;
    lastFrameTsRef.current = null;
    setIsPlaying(false);
  }, []);

  const revokeBlobUrlOnce = useCallback((url: string) => {
    if (revokedUrlsRef.current.has(url)) return;
    revokedUrlsRef.current.add(url);
    blobUrlsRef.current.delete(url);
    try {
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(url);
      }
    } catch {
      // ignore revoke error
    }
  }, []);

  const abortActiveFileReader = useCallback(() => {
    fileReadGenRef.current += 1;
    const reader = fileReaderRef.current;
    fileReaderRef.current = null;
    if (reader) {
      try {
        reader.abort();
      } catch {
        // ignore abort error
      }
    }
    if (isMountedRef.current) {
      setImportingFile(false);
    }
  }, []);

  // マウント／アンマウント後処理（rAF・FileReader・Blob URL 完全回収）
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      fileReadGenRef.current += 1;
      const reader = fileReaderRef.current;
      fileReaderRef.current = null;
      if (reader) {
        try {
          reader.abort();
        } catch {
          // ignore
        }
      }
      for (const timer of blobTimersRef.current) {
        clearTimeout(timer);
      }
      blobTimersRef.current.clear();
      for (const url of [...blobUrlsRef.current]) {
        revokeBlobUrlOnce(url);
      }
    };
  }, [revokeBlobUrlOnce]);

  // プロジェクト切替・モード切替時は一時状態と再生を安全にリセット
  const prevProjectKeyRef = useRef<string>(projectId ?? "__default__");
  useEffect(() => {
    const nextKey = projectId ?? "__default__";
    if (prevProjectKeyRef.current !== nextKey) {
      prevProjectKeyRef.current = nextKey;
      stopPlayback();
      abortActiveFileReader();
      setEditingWaypointId(null);
      setShareOpen(false);
      setShareText("");
      setConfirmAction(null);
      setAlertMessage(null);
      setStatusMessage(null);
    }
  }, [projectId, stopPlayback, abortActiveFileReader]);

  const prevModeRef = useRef<"camera" | "inspect">(mode);
  useEffect(() => {
    if (prevModeRef.current !== mode) {
      prevModeRef.current = mode;
      stopPlayback();
      setConfirmAction(null);
      setShareOpen(false);
      setEditingWaypointId(null);
      setAlertMessage(null);
      setStatusMessage(null);
    }
  }, [mode, stopPlayback]);

  // 再生ループ（単一 rAF + dt クランプ + visibilitychange 停止・復帰非再始動）
  useEffect(() => {
    if (!isPlaying || mode !== "camera") return;
    if (typeof requestAnimationFrame !== "function") {
      setIsPlaying(false);
      return;
    }

    const onVisibility = () => {
      if (typeof document !== "undefined" && document.hidden) {
        stopPlayback();
      }
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisibility);
    }

    const tick = (nowTs: number) => {
      if (!isMountedRef.current) return;
      const curState = stateRef.current;
      const prevTs = lastFrameTsRef.current;
      lastFrameTsRef.current = nowTs;
      const rawDt = prevTs === null ? 0 : (nowTs - prevTs) / 1000;
      const dt = clampNum(Number.isFinite(rawDt) ? rawDt : 0, 0, 0.1);
      const duration = clampNum(curState.durationSec, MIN_DURATION_SEC, MAX_DURATION_SEC);
      let nextTime = playTimeRef.current + dt;
      if (nextTime >= duration) {
        if (curState.loopPlayback) {
          nextTime = 0;
        } else {
          playTimeRef.current = duration;
          const endPose = evaluateCameraChoreographyAtTime(curState, duration).camera;
          onApplyCameraPoseRef.current(endPose);
          const endRes = defaultCameraAovStore.commitMutation(
            projectId,
            (prev) => ({
              ...prev,
              currentTimeSec: duration,
              updatedAt: new Date().toISOString(),
            }),
            { recordHistory: false, storage },
          );
          if (!endRes.ok) {
            setError(endRes.error ?? "再生時刻の保存に失敗しました。");
          }
          stopPlayback();
          return;
        }
      }
      playTimeRef.current = nextTime;
      const evaluated = evaluateCameraChoreographyAtTime(curState, nextTime).camera;
      onApplyCameraPoseRef.current(evaluated);
      const tickRes = defaultCameraAovStore.commitMutation(
        projectId,
        (prev) => ({
          ...prev,
          currentTimeSec: roundNum(nextTime, 3),
          updatedAt: new Date().toISOString(),
        }),
        { recordHistory: false, storage },
      );
      if (!tickRes.ok) {
        setError(tickRes.error ?? "再生時刻の保存に失敗しました。");
        stopPlayback();
        return;
      }
      rafIdRef.current = requestAnimationFrame(tick);
    };

    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(tick);
    }

    return () => {
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
      }
      rafIdRef.current = null;
      lastFrameTsRef.current = null;
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [isPlaying, mode, projectId, storage, stopPlayback, setError]);

  // LIFO Escape 登録（確認モーダル → 共有ドロワー → 経由点編集）
  // 折りたたみ閉鎖時は共有ドロワー／編集フォームの Escape ハンドラを残留させない
  const hasEscapeTarget = Boolean(confirmAction || (expanded && (shareOpen || editingWaypointId)));
  const topEscapeRef = useRef<() => boolean>(() => false);
  topEscapeRef.current = () => {
    if (confirmAction) {
      setConfirmAction(null);
      return true;
    }
    if (expanded && shareOpen) {
      setShareOpen(false);
      return true;
    }
    if (expanded && editingWaypointId) {
      setEditingWaypointId(null);
      return true;
    }
    return false;
  };

  useEffect(() => {
    if (!hasEscapeTarget) return;
    const unregister = registerModalEscapeHandler(() => {
      topEscapeRef.current();
    });
    return () => {
      unregister();
    };
  }, [hasEscapeTarget]);

  const sortedWaypoints = useMemo(() => sortWaypointsByTime(state.waypoints), [state.waypoints]);

  const svgData = useMemo(
    () => (mode === "camera" ? computeCameraTrajectorySvgPaths(state, 224, 112) : null),
    [mode, state],
  );

  const aovEval = useMemo(() => {
    if (mode !== "inspect" || !expanded) return null;
    const evaluated = evaluateAovPassBuffers({
      width: AOV_PREVIEW_W,
      height: AOV_PREVIEW_H,
      camera: currentCamera,
      lighting,
      aov: state.aov,
      objects,
    });
    const split = composeAovSplitWipe({
      leftBuffer: evaluated.buffers[state.aov.comparePass],
      rightBuffer: evaluated.buffers[state.aov.activePass],
      width: evaluated.width,
      height: evaluated.height,
      splitPercent: state.aov.splitPercent,
    });
    const report = computeAovInspectionReport(state, evaluated.metrics);
    return { evaluated, split, report };
  }, [mode, expanded, currentCamera, lighting, objects, state]);

  useEffect(() => {
    if (mode !== "inspect" || !expanded || !aovEval || !aovEval.split.ok) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof ctx.createImageData !== "function") return;
    const img = ctx.createImageData(aovEval.split.width, aovEval.split.height);
    img.data.set(aovEval.split.buffer);
    ctx.putImageData(img, 0, 0);
  }, [mode, expanded, aovEval]);

  const mutateWithAlert = useCallback(
    (
      updater: (prev: Scene3DCameraAovState) => Scene3DCameraAovState,
      options?: { readonly recordHistory?: boolean; readonly successMsg?: string },
    ): boolean => {
      const res = defaultCameraAovStore.commitMutation(projectId, updater, {
        recordHistory: options?.recordHistory,
        storage,
      });
      if (!res.ok) {
        setError(res.error ?? "保存に失敗しました。");
        return false;
      }
      if (options?.successMsg) setOk(options.successMsg);
      return true;
    },
    [projectId, storage, setError, setOk],
  );

  const downloadBlobText = useCallback(
    (content: string, fileName: string, mimeType: string) => {
      let url: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      try {
        if (
          typeof Blob === "undefined" ||
          typeof URL === "undefined" ||
          typeof URL.createObjectURL !== "function" ||
          typeof document === "undefined"
        ) {
          throw new Error("この環境ではファイルダウンロードを実行できません。");
        }
        const blob = new Blob([content], { type: mimeType });
        url = URL.createObjectURL(blob);
        blobUrlsRef.current.add(url);
        anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = fileName;
        anchor.rel = "noopener";
        document.body.appendChild(anchor);
        anchor.click();
        const createdUrl = url;
        const timer = setTimeout(() => {
          blobTimersRef.current.delete(timer);
          revokeBlobUrlOnce(createdUrl);
        }, BLOB_REVOKE_DELAY_MS);
        blobTimersRef.current.add(timer);
        setOk(`${fileName} を書き出しました。`);
      } catch (err) {
        if (url) revokeBlobUrlOnce(url);
        setError(err instanceof Error ? err.message : "ファイル書き出しに失敗しました。");
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // ignore DOM cleanup failure
          }
        }
      }
    },
    [revokeBlobUrlOnce, setError, setOk],
  );

  const executeApplyPreset = (presetId: CameraChoreoPresetId) => {
    stopPlayback();
    const spec = CAMERA_CHOREO_PRESETS.find((p) => p.id === presetId);
    const preset = generateCameraChoreoPreset(presetId, state.durationSec, currentCamera.target);
    const ok = mutateWithAlert(
      (prev) => ({
        ...prev,
        presetLabel: preset.label,
        currentTimeSec: 0,
        waypoints: preset.waypoints,
        updatedAt: new Date().toISOString(),
      }),
      { successMsg: `プリセット「${spec?.label ?? preset.label}」を適用しました。` },
    );
    if (ok && preset.waypoints.length > 0) {
      const nextState: Scene3DCameraAovState = {
        ...state,
        presetLabel: preset.label,
        waypoints: preset.waypoints,
        currentTimeSec: 0,
      };
      onApplyCameraPose(evaluateCameraChoreographyAtTime(nextState, 0).camera);
      setEditingWaypointId(null);
    }
  };

  const handleRequestPreset = (presetId: CameraChoreoPresetId) => {
    const spec = CAMERA_CHOREO_PRESETS.find((p) => p.id === presetId);
    if (!spec) return;
    if (state.waypoints.length > 0) {
      setConfirmAction({ kind: "apply-preset", presetId, label: spec.label });
    } else {
      executeApplyPreset(presetId);
    }
  };

  const handleCaptureCurrentCamera = () => {
    stopPlayback();
    if (state.waypoints.length >= MAX_WAYPOINTS) {
      setError(`経由点は最大 ${MAX_WAYPOINTS} 点まで追加できます。`);
      return;
    }
    const wp: CameraWaypoint = {
      id: createWaypointId(),
      label: `経由点 ${state.waypoints.length + 1}`,
      timeSec: roundNum(clampNum(state.currentTimeSec, 0, state.durationSec), 3),
      target: {
        x: roundNum(clampNum(currentCamera.target.x, -50, 50), 2),
        y: roundNum(clampNum(currentCamera.target.y, -50, 50), 2),
        z: roundNum(clampNum(currentCamera.target.z, -50, 50), 2),
      },
      distance: roundNum(clampNum(currentCamera.distance, 0.5, 100), 2),
      yawDeg: roundNum(clampNum(currentCamera.yawDeg, -720, 720), 1),
      pitchDeg: roundNum(clampNum(currentCamera.pitchDeg, -85, 85), 1),
      fovDeg: roundNum(clampNum(currentCamera.fovDeg, 15, 110), 1),
      easing: "ease-in-out",
      memo: "",
    };
    mutateWithAlert(
      (prev) => ({
        ...prev,
        waypoints: sortWaypointsByTime([...prev.waypoints, wp]),
        updatedAt: new Date().toISOString(),
      }),
      { successMsg: `「${wp.label}」を現在カメラ姿勢で追加しました。` },
    );
  };

  const handleDuplicateWaypoint = (wp: CameraWaypoint) => {
    stopPlayback();
    if (state.waypoints.length >= MAX_WAYPOINTS) {
      setError(`経由点は最大 ${MAX_WAYPOINTS} 点まで追加できます。`);
      return;
    }
    const nextTime = roundNum(clampNum(wp.timeSec + 0.5, 0, state.durationSec), 3);
    const copy: CameraWaypoint = {
      ...wp,
      id: createWaypointId(),
      label: `${wp.label.slice(0, 58)} 複製`,
      timeSec: nextTime,
      target: { ...wp.target },
    };
    mutateWithAlert(
      (prev) => ({
        ...prev,
        waypoints: sortWaypointsByTime([...prev.waypoints, copy]),
        updatedAt: new Date().toISOString(),
      }),
      { successMsg: `「${wp.label}」を複製しました。` },
    );
  };

  const handleStartEdit = (wp: CameraWaypoint) => {
    stopPlayback();
    setAlertMessage(null);
    setEditingWaypointId(wp.id);
    setDraftLabel(wp.label);
    setDraftMemo(wp.memo);
    setDraftTimeSec(String(wp.timeSec));
    setDraftDistance(String(wp.distance));
    setDraftYaw(String(wp.yawDeg));
    setDraftPitch(String(wp.pitchDeg));
    setDraftFov(String(wp.fovDeg));
    setDraftEasing(wp.easing);
  };

  const handleCommitEdit = () => {
    if (!editingWaypointId) return;
    const labelErr = validateWaypointLabel(draftLabel);
    if (labelErr) {
      setError(labelErr);
      return;
    }
    const memoErr = validateWaypointMemo(draftMemo);
    if (memoErr) {
      setError(memoErr);
      return;
    }
    const timeSec = Number(draftTimeSec);
    const distance = Number(draftDistance);
    const yawDeg = Number(draftYaw);
    const pitchDeg = Number(draftPitch);
    const fovDeg = Number(draftFov);
    if (
      !Number.isFinite(timeSec) ||
      timeSec < 0 ||
      timeSec > state.durationSec ||
      !Number.isFinite(distance) ||
      distance < 0.5 ||
      distance > 100 ||
      !Number.isFinite(yawDeg) ||
      yawDeg < -720 ||
      yawDeg > 720 ||
      !Number.isFinite(pitchDeg) ||
      pitchDeg < -85 ||
      pitchDeg > 85 ||
      !Number.isFinite(fovDeg) ||
      fovDeg < 15 ||
      fovDeg > 110
    ) {
      setError("数値入力が有効範囲外または非有限値です。");
      return;
    }

    const ok = mutateWithAlert(
      (prev) => ({
        ...prev,
        waypoints: sortWaypointsByTime(
          prev.waypoints.map((w) =>
            w.id === editingWaypointId
              ? {
                  ...w,
                  label: draftLabel.trim(),
                  memo: draftMemo,
                  timeSec: roundNum(timeSec, 3),
                  distance: roundNum(distance, 2),
                  yawDeg: roundNum(yawDeg, 1),
                  pitchDeg: roundNum(pitchDeg, 1),
                  fovDeg: roundNum(fovDeg, 1),
                  easing: draftEasing,
                }
              : w,
          ),
        ),
        updatedAt: new Date().toISOString(),
      }),
      { successMsg: "経由点を更新しました。" },
    );
    if (ok) {
      setEditingWaypointId(null);
    }
  };

  const handleReorder = (id: string, dir: "up" | "down") => {
    stopPlayback();
    mutateWithAlert(
      (prev) => ({
        ...prev,
        waypoints: reorderWaypoint(sortWaypointsByTime(prev.waypoints), id, dir),
        updatedAt: new Date().toISOString(),
      }),
      { successMsg: dir === "up" ? "経由点を前へ移動しました。" : "経由点を後ろへ移動しました。" },
    );
  };

  const handleDeleteWaypoint = (id: string) => {
    stopPlayback();
    if (editingWaypointId === id) setEditingWaypointId(null);
    mutateWithAlert(
      (prev) => ({
        ...prev,
        waypoints: prev.waypoints.filter((w) => w.id !== id),
        updatedAt: new Date().toISOString(),
      }),
      { successMsg: "経由点を削除しました。" },
    );
  };

  const handleUndo = () => {
    stopPlayback();
    const res = defaultCameraAovStore.undo(projectId, storage);
    if (!res.ok) setError(res.error ?? "元に戻せません。");
    else setOk("操作を元に戻しました。");
  };

  const handleRedo = () => {
    stopPlayback();
    const res = defaultCameraAovStore.redo(projectId, storage);
    if (!res.ok) setError(res.error ?? "やり直せません。");
    else setOk("操作をやり直しました。");
  };

  const handleInputKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (isImeComposing(event)) {
      event.stopPropagation();
      return;
    }
    if (event.repeat || event.altKey) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") return;
    if (event.ctrlKey || event.metaKey) {
      event.stopPropagation();
      return;
    }
    event.stopPropagation();
    if (event.key === "Enter" && editingWaypointId) {
      event.preventDefault();
      handleCommitEdit();
    }
  };

  const handleImportJsonText = (raw: string) => {
    const parsed = parseCameraAovJsonPack(raw);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    if (state.waypoints.length > 0) {
      setConfirmAction({ kind: "import-json", state: parsed.state });
      return;
    }
    if (
      mutateWithAlert(() => parsed.state, { successMsg: "カメラ軌道・検品設定を読み込みました。" })
    ) {
      setShareOpen(false);
    }
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0] ?? null;
    inputEl.value = "";
    if (!file) return;

    if (file.size > PACK_JSON_LIMITS.maxBytes) {
      setError(
        `ファイルサイズが上限（${PACK_JSON_LIMITS.maxBytes.toLocaleString("ja-JP")} バイト）を超えています。`,
      );
      return;
    }
    if (typeof FileReader === "undefined") {
      setError("この環境ではファイル読込を実行できません。");
      return;
    }

    abortActiveFileReader();
    const myGen = fileReadGenRef.current;
    const reader = new FileReader();
    fileReaderRef.current = reader;
    setImportingFile(true);

    reader.onload = () => {
      if (!isMountedRef.current || fileReadGenRef.current !== myGen) return;
      fileReaderRef.current = null;
      setImportingFile(false);
      const text = typeof reader.result === "string" ? reader.result : "";
      if (text.trim().length === 0) {
        setError("ファイル内容が空です。");
        return;
      }
      if (measureUtf8Bytes(text) > PACK_JSON_LIMITS.maxBytes) {
        setError("読込内容の UTF-8 バイト長が上限を超えています。");
        return;
      }
      setShareText(text);
      handleImportJsonText(text);
    };
    reader.onerror = () => {
      if (!isMountedRef.current || fileReadGenRef.current !== myGen) return;
      fileReaderRef.current = null;
      setImportingFile(false);
      setError("ファイルの読み込みに失敗しました。");
    };
    reader.onabort = () => {
      if (!isMountedRef.current || fileReadGenRef.current !== myGen) return;
      fileReaderRef.current = null;
      setImportingFile(false);
    };
    try {
      reader.readAsText(file, "utf-8");
    } catch {
      fileReaderRef.current = null;
      setImportingFile(false);
      setError("ファイル読込を開始できませんでした。");
    }
  };

  const handleConfirmExecute = () => {
    if (!confirmAction) return;
    const action = confirmAction;
    setConfirmAction(null);
    if (action.kind === "apply-preset") {
      executeApplyPreset(action.presetId);
    } else if (action.kind === "clear-all") {
      stopPlayback();
      setEditingWaypointId(null);
      mutateWithAlert(
        (prev) => ({
          ...prev,
          presetLabel: "未設定",
          currentTimeSec: 0,
          waypoints: [],
          updatedAt: new Date().toISOString(),
        }),
        { successMsg: "すべての経由点をクリアしました。" },
      );
    } else if (action.kind === "import-json") {
      stopPlayback();
      setEditingWaypointId(null);
      mutateWithAlert(() => action.state, { successMsg: "設定を上書き読み込みしました。" });
      setShareOpen(false);
    }
  };

  const handleAovPassSelect = (pass: AovPassId) => {
    const spec = getAovPassSpec(pass);
    onSelectViewportShading(spec.viewportShadingMode);
    mutateWithAlert(
      (prev) => ({
        ...prev,
        aov: normalizeAovConfig({ activePass: pass }, prev.aov),
        updatedAt: new Date().toISOString(),
      }),
      { successMsg: `検品パスを「${spec.label}」へ切り替えました。` },
    );
  };

  const svgWpKeys = new Map<string, number>();
  const seenWpKeys = new Map<string, number>();

  const renderConfirmModal = () => {
    if (!confirmAction) return null;
    const title =
      confirmAction.kind === "apply-preset"
        ? `プリセット「${confirmAction.label}」を適用`
        : confirmAction.kind === "clear-all"
          ? "経由点をすべてクリア"
          : "設定を上書き読み込み";
    const desc =
      confirmAction.kind === "apply-preset"
        ? "現在の経由点リストを置き換えます。Undo で元に戻せます。"
        : confirmAction.kind === "clear-all"
          ? "登録済みの全経由点を削除します。Undo で元に戻せます。"
          : "読み込んだ内容で現在のカメラ軌道と検品設定を置き換えます。";

    return (
      <div
        data-testid={`scene3d-${mode}-confirm-backdrop`}
        className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-3"
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${uid}-confirm-title`}
          data-testid={`scene3d-${mode}-confirm-dialog`}
          className="w-full max-w-[300px] space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-3 text-[var(--text-primary)]"
        >
          <div id={`${uid}-confirm-title`} className="text-[11px] font-semibold">
            {title}
          </div>
          <p className="text-[10px] leading-relaxed text-[var(--text-secondary)]">{desc}</p>
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              data-testid={`scene3d-${mode}-confirm-cancel`}
              onClick={() => setConfirmAction(null)}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid={`scene3d-${mode}-confirm-ok`}
              onClick={handleConfirmExecute}
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
            >
              実行する
            </button>
          </div>
        </div>
      </div>
    );
  };

  if (mode === "camera") {
    return (
      <>
        <div
          data-testid="scene3d-choreo-section"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
        >
          <button
            type="button"
            data-testid="scene3d-choreo-toggle"
            aria-expanded={expanded}
            aria-controls={`${uid}-choreo-body`}
            onClick={() =>
              setExpanded((v) => {
                if (v) {
                  setShareOpen(false);
                  setEditingWaypointId(null);
                }
                return !v;
              })
            }
            className="flex w-full items-center justify-between gap-1 text-left text-[10px] font-semibold text-[var(--text-primary)]"
          >
            <span className="flex min-w-0 items-center gap-1">
              {expanded ? (
                <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
              ) : (
                <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
              )}
              <Camera className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span className="min-w-0 break-words">多点カメラ軌道スタジオ</span>
            </span>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
              {state.waypoints.length} 点
            </span>
          </button>

          {alertMessage && (
            <div
              role="alert"
              data-testid="scene3d-choreo-alert"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {alertMessage}
            </div>
          )}
          {!alertMessage && statusMessage && (
            <div
              role="status"
              data-testid="scene3d-choreo-status"
              className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
            >
              {statusMessage}
            </div>
          )}

          {expanded && (
            <div id={`${uid}-choreo-body`} className="space-y-2 pt-1">
              {snapshot.loadCorrupted && (
                <div className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-amber-fg)]">
                  保存データの一部に不整合があったため初期状態へ復元しました。
                </div>
              )}

              {/* 6種プリセット */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                  <span>代表撮影プリセット</span>
                  <span className="text-[10px] text-[var(--text-muted)]">{state.presetLabel}</span>
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {CAMERA_CHOREO_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`scene3d-choreo-preset-${preset.id}`}
                      title={preset.description}
                      onClick={() => handleRequestPreset(preset.id)}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-left text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      {preset.shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              {/* 補間・尺・再生・Undo/Redo */}
              <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="scene3d-choreo-play-btn"
                    onClick={() => {
                      if (isPlaying) {
                        stopPlayback();
                      } else if (state.waypoints.length === 0) {
                        setError("再生するには経由点を 1 点以上登録してください。");
                      } else {
                        setAlertMessage(null);
                        lastFrameTsRef.current = null;
                        setIsPlaying(true);
                      }
                    }}
                    className="flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    {isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                    <span>{isPlaying ? "停止" : "再生"}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="scene3d-choreo-interp-btn"
                    onClick={() =>
                      mutateWithAlert((prev) => ({
                        ...prev,
                        interpolation:
                          prev.interpolation === "catmull-rom" ? "linear" : "catmull-rom",
                        updatedAt: new Date().toISOString(),
                      }))
                    }
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    {state.interpolation === "catmull-rom" ? "曲線補間" : "直線補間"}
                  </button>
                  <button
                    type="button"
                    data-testid="scene3d-choreo-undo-btn"
                    disabled={snapshot.undoCount === 0}
                    aria-label="カメラ軌道を元に戻す"
                    onClick={handleUndo}
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
                  >
                    <Undo2 className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    data-testid="scene3d-choreo-redo-btn"
                    disabled={snapshot.redoCount === 0}
                    aria-label="カメラ軌道をやり直す"
                    onClick={handleRedo}
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
                  >
                    <Redo2 className="h-3 w-3" />
                  </button>
                </div>
                <div className="space-y-0.5">
                  <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[var(--text-secondary)]">
                    <label htmlFor={`${uid}-scrub`}>時刻</label>
                    <span>
                      {state.currentTimeSec.toFixed(2)}s / {state.durationSec.toFixed(1)}s
                    </span>
                  </div>
                  <input
                    id={`${uid}-scrub`}
                    data-testid="scene3d-choreo-scrub"
                    type="range"
                    min={0}
                    max={state.durationSec}
                    step={0.05}
                    value={clampNum(state.currentTimeSec, 0, state.durationSec)}
                    onChange={(e) => {
                      stopPlayback();
                      const nextSec = clampNum(Number(e.currentTarget.value), 0, state.durationSec);
                      const pose = evaluateCameraChoreographyAtTime(state, nextSec).camera;
                      onApplyCameraPose(pose);
                      mutateWithAlert(
                        (prev) => ({
                          ...prev,
                          currentTimeSec: roundNum(nextSec, 3),
                          updatedAt: new Date().toISOString(),
                        }),
                        { recordHistory: false },
                      );
                    }}
                    className="st-range w-full"
                  />
                </div>
              </div>

              {/* 軌道俯瞰図 SVG */}
              {svgData && (
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] p-1">
                  <div className="mb-0.5 flex items-center justify-between text-[10px] text-[var(--canvas-hud-muted)]">
                    <span>軌道俯瞰図（X-Z）</span>
                    <span>緑: 注視点 / 青: 現在</span>
                  </div>
                  <svg
                    data-testid="scene3d-choreo-svg"
                    viewBox={`0 0 ${svgData.width} ${svgData.height}`}
                    className="block h-[96px] w-full"
                    role="img"
                    aria-label="カメラ軌道俯瞰図"
                  >
                    <line
                      x1={0}
                      y1={svgData.height / 2}
                      x2={svgData.width}
                      y2={svgData.height / 2}
                      stroke="var(--border-default)"
                      strokeWidth={0.75}
                      strokeDasharray="3 3"
                    />
                    <line
                      x1={svgData.width / 2}
                      y1={0}
                      x2={svgData.width / 2}
                      y2={svgData.height}
                      stroke="var(--border-default)"
                      strokeWidth={0.75}
                      strokeDasharray="3 3"
                    />
                    {svgData.pathD && (
                      <path
                        d={svgData.pathD}
                        fill="none"
                        stroke="var(--accent-focus)"
                        strokeWidth={1.75}
                      />
                    )}
                    <circle
                      cx={svgData.targetPoint.x}
                      cy={svgData.targetPoint.y}
                      r={4}
                      fill="var(--status-ok)"
                    />
                    {svgData.waypoints.map((wp) => (
                      <circle
                        key={makeUniqueKey(svgWpKeys, `svg-${wp.id}`)}
                        cx={wp.x}
                        cy={wp.y}
                        r={wp.isActive ? 4.2 : 3}
                        fill={wp.isActive ? "var(--status-warn)" : "var(--text-primary)"}
                        stroke="var(--bg-canvas)"
                        strokeWidth={1}
                      />
                    ))}
                    <circle
                      cx={svgData.playheadPoint.x}
                      cy={svgData.playheadPoint.y}
                      r={5}
                      fill="none"
                      stroke="var(--tone-cyan-fg)"
                      strokeWidth={1.5}
                    />
                  </svg>
                </div>
              )}

              {/* 経由点アクション */}
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="scene3d-choreo-add-btn"
                  onClick={handleCaptureCurrentCamera}
                  className="flex flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 py-1 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                >
                  <Plus className="h-3 w-3 shrink-0" />
                  <span>現在カメラ追加</span>
                </button>
                <button
                  type="button"
                  data-testid="scene3d-choreo-clear-btn"
                  disabled={state.waypoints.length === 0}
                  onClick={() => setConfirmAction({ kind: "clear-all" })}
                  className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:opacity-100"
                >
                  全クリア
                </button>
              </div>

              {/* 経由点リスト */}
              {sortedWaypoints.length === 0 ? (
                <p className="text-[10px] leading-relaxed text-[var(--text-muted)]">
                  プリセットを選ぶか「現在カメラ追加」で 3 点以上の滑らかな軌道を組み立てられます。
                </p>
              ) : (
                <div
                  data-testid="scene3d-choreo-list"
                  className="max-h-48 space-y-1 overflow-y-auto pr-0.5"
                >
                  {sortedWaypoints.map((wp, idx) => (
                    <div
                      key={makeUniqueKey(seenWpKeys, wp.id)}
                      data-testid={`scene3d-choreo-item-${idx}`}
                      className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            stopPlayback();
                            const pose = evaluateCameraChoreographyAtTime(state, wp.timeSec).camera;
                            onApplyCameraPose(pose);
                            mutateWithAlert(
                              (prev) => ({
                                ...prev,
                                currentTimeSec: wp.timeSec,
                                updatedAt: new Date().toISOString(),
                              }),
                              { recordHistory: false },
                            );
                          }}
                          className="min-w-0 flex-1 break-words text-left font-medium text-[var(--text-primary)] hover:underline"
                        >
                          #{idx + 1} {wp.label}{" "}
                          <span className="font-mono tabular-nums text-[var(--text-muted)]">
                            ({wp.timeSec.toFixed(2)}s)
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            data-testid={`scene3d-choreo-up-${idx}`}
                            aria-label={`${wp.label} を前へ移動`}
                            disabled={idx === 0}
                            onClick={() => handleReorder(wp.id, "up")}
                            className="rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            data-testid={`scene3d-choreo-down-${idx}`}
                            aria-label={`${wp.label} を後ろへ移動`}
                            disabled={idx === sortedWaypoints.length - 1}
                            onClick={() => handleReorder(wp.id, "down")}
                            className="rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            data-testid={`scene3d-choreo-dup-${idx}`}
                            aria-label={`${wp.label} を複製`}
                            onClick={() => handleDuplicateWaypoint(wp)}
                            className="rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            data-testid={`scene3d-choreo-del-${idx}`}
                            aria-label={`${wp.label} を削除`}
                            onClick={() => handleDeleteWaypoint(wp.id)}
                            className="rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
                        <span className="font-mono tabular-nums">
                          距離{wp.distance.toFixed(1)} · 水平{wp.yawDeg.toFixed(0)}° · 上下
                          {wp.pitchDeg.toFixed(0)}° · 画角{wp.fovDeg.toFixed(0)}°
                        </span>
                        <button
                          type="button"
                          data-testid={`scene3d-choreo-edit-${idx}`}
                          onClick={() => handleStartEdit(wp)}
                          className="text-[var(--tone-blue-fg)] hover:underline"
                        >
                          編集
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* 経由点インライン編集 */}
              {editingWaypointId && (
                <div
                  data-testid="scene3d-choreo-editor"
                  className="space-y-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] p-2 text-[10px]"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text-primary)]">経由点を編集</span>
                    <button
                      type="button"
                      aria-label="編集を閉じる"
                      onClick={() => setEditingWaypointId(null)}
                      className="rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  <label className="block space-y-0.5">
                    <span className="text-[var(--text-secondary)]">名称（1〜64文字）</span>
                    <input
                      data-testid="scene3d-choreo-draft-label"
                      type="text"
                      value={draftLabel}
                      onChange={(e) => setDraftLabel(e.currentTarget.value)}
                      onKeyDown={handleInputKeyDown}
                      className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="block space-y-0.5">
                    <span className="text-[var(--text-secondary)]">
                      メモ（単一行・最大240文字）
                    </span>
                    <input
                      data-testid="scene3d-choreo-draft-memo"
                      type="text"
                      value={draftMemo}
                      onChange={(e) => setDraftMemo(e.currentTarget.value)}
                      onKeyDown={handleInputKeyDown}
                      className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-1">
                    <label className="block space-y-0.5">
                      <span className="text-[var(--text-secondary)]">時刻(秒)</span>
                      <input
                        data-testid="scene3d-choreo-draft-time"
                        type="number"
                        step={0.1}
                        value={draftTimeSec}
                        onChange={(e) => setDraftTimeSec(e.currentTarget.value)}
                        onKeyDown={handleInputKeyDown}
                        className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[var(--text-secondary)]">距離</span>
                      <input
                        data-testid="scene3d-choreo-draft-distance"
                        type="number"
                        step={0.1}
                        value={draftDistance}
                        onChange={(e) => setDraftDistance(e.currentTarget.value)}
                        onKeyDown={handleInputKeyDown}
                        className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[var(--text-secondary)]">水平角(°)</span>
                      <input
                        data-testid="scene3d-choreo-draft-yaw"
                        type="number"
                        step={1}
                        value={draftYaw}
                        onChange={(e) => setDraftYaw(e.currentTarget.value)}
                        onKeyDown={handleInputKeyDown}
                        className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[var(--text-secondary)]">上下角(°)</span>
                      <input
                        data-testid="scene3d-choreo-draft-pitch"
                        type="number"
                        step={1}
                        value={draftPitch}
                        onChange={(e) => setDraftPitch(e.currentTarget.value)}
                        onKeyDown={handleInputKeyDown}
                        className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[var(--text-secondary)]">画角(°)</span>
                      <input
                        data-testid="scene3d-choreo-draft-fov"
                        type="number"
                        step={1}
                        value={draftFov}
                        onChange={(e) => setDraftFov(e.currentTarget.value)}
                        onKeyDown={handleInputKeyDown}
                        className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)]"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[var(--text-secondary)]">加減速</span>
                      <select
                        data-testid="scene3d-choreo-draft-easing"
                        value={draftEasing}
                        onChange={(e) =>
                          setDraftEasing(e.currentTarget.value as CameraChoreoEasing)
                        }
                        className="w-full rounded-[2px] border border-[var(--border-default)] px-1 py-0.5 text-[10px]"
                      >
                        {CAMERA_CHOREO_EASINGS.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setEditingWaypointId(null)}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      data-testid="scene3d-choreo-draft-save"
                      onClick={handleCommitEdit}
                      className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)]"
                    >
                      反映
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {renderConfirmModal()}
        </div>
        <CinemaCameraOpticsAovStudioPanel projectId={projectId} storage={storage} />
      </>
    );
  }

  // mode === "inspect": AOV Render Pass Split-Wipe Inspection Studio
  return (
    <div
      data-testid="scene3d-aov-section"
      className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
    >
      <button
        type="button"
        data-testid="scene3d-aov-toggle"
        aria-expanded={expanded}
        aria-controls={`${uid}-aov-body`}
        onClick={() =>
          setExpanded((v) => {
            if (v) {
              setShareOpen(false);
              setEditingWaypointId(null);
            }
            return !v;
          })
        }
        className="flex w-full items-center justify-between gap-1 text-left text-[10px] font-semibold text-[var(--text-primary)]"
      >
        <span className="flex min-w-0 items-center gap-1">
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
          )}
          <ScanSearch className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="min-w-0 break-words">レンダーパス分割検品</span>
        </span>
        {aovEval && (
          <span
            className={`shrink-0 rounded-[2px] border px-1 py-0.5 text-[10px] font-medium ${
              aovEval.report.overall === "ok"
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : aovEval.report.overall === "warn"
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
            }`}
          >
            {aovEval.report.overall === "ok"
              ? "良好"
              : aovEval.report.overall === "warn"
                ? "注意"
                : "要修正"}
          </span>
        )}
      </button>

      {alertMessage && (
        <div
          role="alert"
          data-testid="scene3d-aov-alert"
          className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {alertMessage}
        </div>
      )}
      {!alertMessage && statusMessage && (
        <div
          role="status"
          data-testid="scene3d-aov-status"
          className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          {statusMessage}
        </div>
      )}

      {expanded && aovEval && (
        <div id={`${uid}-aov-body`} className="space-y-2 pt-1">
          {/* 6 パス切替 */}
          <div className="grid grid-cols-3 gap-1">
            {AOV_PASS_SPECS.map((spec) => {
              const active = state.aov.activePass === spec.id;
              return (
                <button
                  key={spec.id}
                  type="button"
                  data-testid={`scene3d-aov-pass-${spec.id}`}
                  aria-pressed={active}
                  title={spec.description}
                  onClick={() => handleAovPassSelect(spec.id)}
                  className={`rounded-[2px] border px-1 py-1 text-[10px] font-medium ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {spec.shortLabel}
                </button>
              );
            })}
          </div>

          {/* 分割比較プレビューキャンバス */}
          <div className="relative overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]">
            <canvas
              ref={canvasRef}
              width={AOV_PREVIEW_W}
              height={AOV_PREVIEW_H}
              data-testid="scene3d-aov-canvas"
              className="block aspect-video w-full"
            />
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--accent-focus)]"
              style={{ left: `${state.aov.splitPercent}%` }}
            />
            <div className="pointer-events-none absolute bottom-1 left-1 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[10px] text-[var(--canvas-hud-fg)]">
              左: {getAovPassSpec(state.aov.comparePass).shortLabel}
            </div>
            <div className="pointer-events-none absolute right-1 bottom-1 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[10px] text-[var(--canvas-hud-fg)]">
              右: {getAovPassSpec(state.aov.activePass).shortLabel}
            </div>
          </div>

          {/* 分割スライダー＋基準調整 */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]">
            <div className="grid grid-cols-2 gap-1">
              <label className="block space-y-0.5">
                <span className="text-[var(--text-secondary)]">比較元（左）</span>
                <select
                  data-testid="scene3d-aov-compare-select"
                  value={state.aov.comparePass}
                  onChange={(e) => {
                    const comparePass = e.currentTarget.value as AovPassId;
                    mutateWithAlert(
                      (prev) => ({
                        ...prev,
                        aov: normalizeAovConfig({ comparePass }, prev.aov),
                        updatedAt: new Date().toISOString(),
                      }),
                      { recordHistory: false },
                    );
                  }}
                  className="w-full rounded-[2px] border border-[var(--border-default)] px-1 py-0.5 text-[10px]"
                >
                  {AOV_PASS_SPECS.map((spec) => (
                    <option key={spec.id} value={spec.id}>
                      {spec.shortLabel}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-0.5">
                <div className="flex items-center justify-between text-[var(--text-secondary)]">
                  <span>分割位置</span>
                  <span className="font-mono tabular-nums">
                    {state.aov.splitPercent.toFixed(0)}%
                  </span>
                </div>
                <input
                  data-testid="scene3d-aov-split-slider"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={state.aov.splitPercent}
                  onChange={(e) => {
                    const splitPercent = Number(e.currentTarget.value);
                    mutateWithAlert(
                      (prev) => ({
                        ...prev,
                        aov: normalizeAovConfig({ splitPercent }, prev.aov),
                        updatedAt: new Date().toISOString(),
                      }),
                      { recordHistory: false },
                    );
                  }}
                  className="st-range w-full"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1">
              <label className="block space-y-0.5">
                <span className="text-[var(--text-secondary)]">
                  深度ニア ({state.aov.depthNear.toFixed(1)})
                </span>
                <input
                  data-testid="scene3d-aov-depth-near"
                  type="range"
                  min={0.5}
                  max={30}
                  step={0.5}
                  value={state.aov.depthNear}
                  onChange={(e) => {
                    const depthNear = Number(e.currentTarget.value);
                    mutateWithAlert(
                      (prev) => ({
                        ...prev,
                        aov: normalizeAovConfig({ depthNear }, prev.aov),
                        updatedAt: new Date().toISOString(),
                      }),
                      { recordHistory: false },
                    );
                  }}
                  className="st-range w-full"
                />
              </label>
              <label className="block space-y-0.5">
                <span className="text-[var(--text-secondary)]">
                  深度ファー ({state.aov.depthFar.toFixed(1)})
                </span>
                <input
                  data-testid="scene3d-aov-depth-far"
                  type="range"
                  min={2}
                  max={80}
                  step={0.5}
                  value={state.aov.depthFar}
                  onChange={(e) => {
                    const depthFar = Number(e.currentTarget.value);
                    mutateWithAlert(
                      (prev) => ({
                        ...prev,
                        aov: normalizeAovConfig({ depthFar }, prev.aov),
                        updatedAt: new Date().toISOString(),
                      }),
                      { recordHistory: false },
                    );
                  }}
                  className="st-range w-full"
                />
              </label>
            </div>

            <label className="block space-y-0.5">
              <div className="flex items-center justify-between text-[var(--text-secondary)]">
                <span>影柔らかさ検品基準</span>
                <span className="font-mono tabular-nums">
                  {state.aov.shadowSoftnessThreshold.toFixed(2)}
                </span>
              </div>
              <input
                data-testid="scene3d-aov-shadow-threshold"
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={state.aov.shadowSoftnessThreshold}
                onChange={(e) => {
                  const shadowSoftnessThreshold = Number(e.currentTarget.value);
                  mutateWithAlert(
                    (prev) => ({
                      ...prev,
                      aov: normalizeAovConfig({ shadowSoftnessThreshold }, prev.aov),
                      updatedAt: new Date().toISOString(),
                    }),
                    { recordHistory: false },
                  );
                }}
                className="st-range w-full"
              />
            </label>
          </div>

          {/* 品質チェック結果 */}
          <div
            data-testid="scene3d-aov-report"
            className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
          >
            <div className="font-medium text-[var(--text-primary)]">{aovEval.report.summary}</div>
            {aovEval.report.checks.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-1">
                <span className="text-[var(--text-secondary)]">{c.label}</span>
                <span
                  className={`min-w-0 break-words font-mono ${
                    c.level === "ok"
                      ? "text-[var(--tone-emerald-fg)]"
                      : c.level === "warn"
                        ? "text-[var(--tone-amber-fg)]"
                        : "text-[var(--btn-danger-fg)]"
                  }`}
                >
                  {c.detail}
                </span>
              </div>
            ))}
          </div>

          {/* 共有・書き出しトグル */}
          <button
            type="button"
            data-testid="scene3d-aov-share-toggle"
            aria-expanded={shareOpen}
            onClick={() => setShareOpen((v) => !v)}
            className="flex w-full items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <span>検品シート書き出し・設定共有</span>
            <span>{shareOpen ? "閉じる" : "開く"}</span>
          </button>

          {shareOpen && (
            <div
              data-testid="scene3d-aov-share-drawer"
              className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
            >
              <div className="grid grid-cols-3 gap-1">
                <button
                  type="button"
                  data-testid="scene3d-aov-export-json"
                  onClick={() => {
                    const json = buildCameraAovJsonPack(state);
                    setShareText(json);
                    downloadBlobText(
                      json,
                      "camera-aov-pack.json",
                      "application/json;charset=utf-8",
                    );
                  }}
                  className="flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 py-1 text-[10px] text-[var(--tone-blue-fg)]"
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>JSON</span>
                </button>
                <button
                  type="button"
                  data-testid="scene3d-aov-export-csv"
                  onClick={() => {
                    const csv = buildCameraAovCsv(state, aovEval.report);
                    downloadBlobText(csv, "camera-aov-report.csv", "text/csv;charset=utf-8");
                  }}
                  className="flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  data-testid="scene3d-aov-export-md"
                  onClick={() => {
                    const md = buildCameraAovMarkdown(state, aovEval.report);
                    downloadBlobText(md, "camera-aov-report.md", "text/markdown;charset=utf-8");
                  }}
                  className="flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1 py-1 text-[10px] text-[var(--tone-purple-fg)]"
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>MD</span>
                </button>
              </div>

              <textarea
                data-testid="scene3d-aov-share-textarea"
                rows={4}
                value={shareText}
                onChange={(e) => setShareText(e.currentTarget.value)}
                onKeyDown={handleInputKeyDown}
                placeholder="JSON パックを貼り付けて読み込み"
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 font-mono text-[10px] text-[var(--text-primary)]"
              />

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="scene3d-aov-import-json-btn"
                  onClick={() => handleImportJsonText(shareText)}
                  className="flex-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 py-1 text-[10px] font-medium text-[var(--tone-blue-fg)]"
                >
                  JSON 読み込み
                </button>
                <button
                  type="button"
                  data-testid="scene3d-aov-file-btn"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  <FileUp className="h-3 w-3" />
                  <span>{importingFile ? "読込中" : "ファイル"}</span>
                </button>
                <input
                  ref={fileInputRef}
                  data-testid="scene3d-aov-file-input"
                  type="file"
                  accept="application/json,.json"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </div>
            </div>
          )}
        </div>
      )}
      {renderConfirmModal()}
    </div>
  );
}
