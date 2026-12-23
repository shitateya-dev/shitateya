import {
  Camera,
  Check,
  ClipboardCopy,
  Download,
  Lock,
  Redo2,
  RotateCcw,
  Search,
  Star,
  Trash2,
  Undo2,
  Unlock,
  Upload,
} from "lucide-react";
import { type ChangeEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent, normalizeNumericDraftText } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { AnimaticCameraDisplayMode } from "./AnimaticCameraOverlay";
import {
  ANIMATIC_CAMERA_BEZIER_Y_MAX,
  ANIMATIC_CAMERA_BEZIER_Y_MIN,
  ANIMATIC_CAMERA_CENTER_MAX,
  ANIMATIC_CAMERA_CENTER_MIN,
  ANIMATIC_CAMERA_EASING_OPTIONS,
  ANIMATIC_CAMERA_ROTATION_MAX,
  ANIMATIC_CAMERA_ROTATION_MIN,
  ANIMATIC_CAMERA_ZOOM_MAX,
  ANIMATIC_CAMERA_ZOOM_MIN,
  type AnimaticCameraEasingKind,
  type AnimaticCameraKeyframe,
  type AnimaticCameraMotion,
  type AnimaticCameraPreset,
  buildTimelineCameraKeyframes,
  formatTimelineCameraKeyframesText,
  summarizeCameraMotion,
  validateAnimaticCameraMotion,
  validateHoldRatios,
} from "./animaticCameraEngine";
import {
  type AnimaticCameraDuplicatePolicy,
  exportAnimaticCameraCsv,
  exportAnimaticCameraMarkdown,
  exportAnimaticCameraPackJson,
  filterAndSortCameraPresets,
  getAllCameraPresets,
  MAX_CAMERA_HISTORY,
  MAX_CAMERA_PRESET_MEMO_LENGTH,
  MAX_CAMERA_PRESET_NAME_LENGTH,
  MAX_CUSTOM_CAMERA_PRESETS,
} from "./animaticCameraStore";
import type { StoryboardCut } from "./storyboardEngine";

export interface AnimaticCameraPanelProps {
  open: boolean;
  cuts: readonly StoryboardCut[];
  activeCut: StoryboardCut;
  cutsById: Readonly<Record<string, AnimaticCameraMotion>>;
  motion: AnimaticCameraMotion;
  customPresets: readonly AnimaticCameraPreset[];
  fps: number;
  displayMode: AnimaticCameraDisplayMode;
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  storageWarning: string | null;
  onClose: () => void;
  onChangeDisplayMode: (mode: AnimaticCameraDisplayMode) => void;
  onUpdateMotion: (next: AnimaticCameraMotion, label?: string) => boolean;
  onToggleLock: () => void;
  onResetCut: () => void;
  onApplyPreset: (preset: AnimaticCameraPreset) => void;
  onSaveCustomPreset: (name: string, memo: string) => boolean;
  onDeleteCustomPreset: (presetId: string) => void;
  onToggleFavoritePreset: (presetId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onImportPackJson: (rawJson: string, policy: AnimaticCameraDuplicatePolicy) => boolean;
  onNotify: (notice: { kind: "ok" | "error"; text: string }) => void;
}

const DISABLED_BTN =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

export function AnimaticCameraPanel({
  open,
  cuts,
  activeCut,
  cutsById,
  motion,
  customPresets,
  fps,
  displayMode,
  canUndo,
  canRedo,
  undoCount,
  storageWarning,
  onClose,
  onChangeDisplayMode,
  onUpdateMotion,
  onToggleLock,
  onResetCut,
  onApplyPreset,
  onSaveCustomPreset,
  onDeleteCustomPreset,
  onToggleFavoritePreset,
  onUndo,
  onRedo,
  onImportPackJson,
  onNotify,
}: AnimaticCameraPanelProps) {
  const [section, setSection] = useState<"edit" | "presets" | "export">("edit");
  const [exportFormat, setExportFormat] = useState<"keyframes" | "csv" | "markdown" | "json">(
    "keyframes",
  );
  const [presetName, setPresetName] = useState("");
  const [presetMemo, setPresetMemo] = useState("");
  const [presetSearch, setPresetSearch] = useState("");
  const [importText, setImportText] = useState("");
  const [dupPolicy, setDupPolicy] = useState<AnimaticCameraDuplicatePolicy>("skip");
  const [copiedKeyframes, setCopiedKeyframes] = useState(false);
  const [holdInDraft, setHoldInDraft] = useState(String(Math.round(motion.holdInRatio * 100)));
  const [holdOutDraft, setHoldOutDraft] = useState(String(Math.round(motion.holdOutRatio * 100)));

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Track pending Blob URL revocations for safe delayed release and StrictMode unmount cleanup
  const pendingBlobsRef = useRef<Map<number, string>>(new Map());
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setHoldInDraft(String(Math.round(motion.holdInRatio * 100)));
    setHoldOutDraft(String(Math.round(motion.holdOutRatio * 100)));
  }, [motion.holdInRatio, motion.holdOutRatio]);

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      onCloseRef.current();
    });
  }, [open]);

  useEffect(() => {
    const blobs = pendingBlobsRef.current;
    return () => {
      for (const [timerId, url] of blobs.entries()) {
        window.clearTimeout(timerId);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      blobs.clear();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const allPresets = useMemo(() => getAllCameraPresets(customPresets), [customPresets]);
  const filteredPresets = useMemo(
    () => filterAndSortCameraPresets(allPresets, presetSearch),
    [allPresets, presetSearch],
  );

  const keyframeSpec = useMemo(
    () => buildTimelineCameraKeyframes(activeCut.cutCode, activeCut.durationMs, fps, motion),
    [activeCut.cutCode, activeCut.durationMs, fps, motion],
  );
  const keyframeText = useMemo(
    () => formatTimelineCameraKeyframesText(keyframeSpec),
    [keyframeSpec],
  );
  const csvText = useMemo(
    () => exportAnimaticCameraCsv(cuts, cutsById, fps),
    [cuts, cutsById, fps],
  );
  const mdText = useMemo(
    () => exportAnimaticCameraMarkdown(cuts, cutsById, fps),
    [cuts, cutsById, fps],
  );
  const packJson = useMemo(
    () => exportAnimaticCameraPackJson(cutsById, customPresets),
    [cutsById, customPresets],
  );

  const activeExportText =
    exportFormat === "keyframes"
      ? keyframeText
      : exportFormat === "csv"
        ? csvText
        : exportFormat === "markdown"
          ? mdText
          : packJson;

  if (!open) return null;

  const commitMotion = (candidate: AnimaticCameraMotion, label?: string) => {
    const check = validateAnimaticCameraMotion(candidate);
    if (!check.ok) {
      onNotify({ kind: "error", text: check.error });
      return;
    }
    onUpdateMotion(check.motion, label);
  };

  const handleKeyframeField = (
    end: "start" | "end",
    field: keyof AnimaticCameraKeyframe,
    raw: string,
  ) => {
    if (motion.locked) {
      onNotify({ kind: "error", text: "カメラロック中は数値を変更できません。" });
      return;
    }
    const normalized = normalizeNumericDraftText(raw);
    if (normalized.length === 0) {
      onNotify({ kind: "error", text: "数値を空欄にはできません。有効な数値を入力してください。" });
      return;
    }
    const num = Number(normalized);
    if (!Number.isFinite(num)) {
      onNotify({ kind: "error", text: "有効な有限数値を入力してください。" });
      return;
    }
    const nextKf: AnimaticCameraKeyframe = {
      ...(end === "start" ? motion.start : motion.end),
      [field]: num,
    };
    const next: AnimaticCameraMotion =
      end === "start"
        ? { ...motion, start: nextKf, presetId: null }
        : { ...motion, end: nextKf, presetId: null };
    commitMotion(next);
  };

  const handleCommitHold = (nextInDraft: string, nextOutDraft: string) => {
    if (motion.locked) {
      onNotify({ kind: "error", text: "カメラロック中はタメを変更できません。" });
      return;
    }
    const inNorm = normalizeNumericDraftText(nextInDraft);
    const outNorm = normalizeNumericDraftText(nextOutDraft);
    if (inNorm.length === 0 || outNorm.length === 0) {
      onNotify({
        kind: "error",
        text: "前後タメを空欄にはできません。数値（%）を入力してください。",
      });
      setHoldInDraft(String(Math.round(motion.holdInRatio * 100)));
      setHoldOutDraft(String(Math.round(motion.holdOutRatio * 100)));
      return;
    }
    const inPct = Number(inNorm);
    const outPct = Number(outNorm);
    if (!Number.isFinite(inPct) || !Number.isFinite(outPct)) {
      onNotify({ kind: "error", text: "前後タメは有限の数値（%）で入力してください。" });
      setHoldInDraft(String(Math.round(motion.holdInRatio * 100)));
      setHoldOutDraft(String(Math.round(motion.holdOutRatio * 100)));
      return;
    }
    const check = validateHoldRatios(inPct / 100, outPct / 100);
    if (!check.ok) {
      onNotify({ kind: "error", text: check.error });
      setHoldInDraft(String(Math.round(motion.holdInRatio * 100)));
      setHoldOutDraft(String(Math.round(motion.holdOutRatio * 100)));
      return;
    }
    onUpdateMotion(
      {
        ...motion,
        holdInRatio: check.holdInRatio,
        holdOutRatio: check.holdOutRatio,
        presetId: null,
      },
      "前後タメを変更しました",
    );
  };

  const handleBezierField = (field: "x1" | "y1" | "x2" | "y2", raw: string) => {
    if (motion.locked) {
      onNotify({ kind: "error", text: "カメラロック中はベジェ制御点を変更できません。" });
      return;
    }
    const normalized = normalizeNumericDraftText(raw);
    if (normalized.length === 0) {
      onNotify({
        kind: "error",
        text: "ベジェ制御点を空欄にはできません。数値を指定してください。",
      });
      return;
    }
    const num = Number(normalized);
    if (!Number.isFinite(num)) {
      onNotify({ kind: "error", text: "ベジェ制御点は有限の数値で指定してください。" });
      return;
    }
    commitMotion({
      ...motion,
      cubicBezier: { ...motion.cubicBezier, [field]: num },
      presetId: null,
    });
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
    const timerId = window.setTimeout(() => {
      pendingBlobsRef.current.delete(timerId);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }, 1000);
    pendingBlobsRef.current.set(timerId, url);
  };

  const handleCopyExport = async () => {
    try {
      await navigator.clipboard.writeText(activeExportText);
      setCopiedKeyframes(true);
      onNotify({
        kind: "ok",
        text:
          exportFormat === "keyframes"
            ? `${activeCut.cutCode} のタイムラインキーフレーム仕様をコピーしました`
            : "カメラワーク出力をクリップボードへコピーしました",
      });
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKeyframes(false);
        copyTimerRef.current = null;
      }, 1600);
    } catch {
      onNotify({
        kind: "error",
        text: "クリップボードへのコピーに失敗しました。プレビュー欄から手動で選択してください。",
      });
    }
  };

  const handleDownloadExport = () => {
    if (exportFormat === "keyframes") {
      triggerDownload(
        `camera-keyframes-${activeCut.cutCode}.json`,
        keyframeText,
        "application/json;charset=utf-8",
      );
      onNotify({ kind: "ok", text: "タイムラインキーフレーム JSON を保存しました" });
    } else if (exportFormat === "csv") {
      triggerDownload("animatic-camera-spec.csv", csvText, "text/csv;charset=utf-8");
      onNotify({ kind: "ok", text: "カメラワーク仕様書 CSV を保存しました" });
    } else if (exportFormat === "markdown") {
      triggerDownload("animatic-camera-spec.md", mdText, "text/markdown;charset=utf-8");
      onNotify({ kind: "ok", text: "カメラワーク仕様書 Markdown を保存しました" });
    } else {
      triggerDownload("animatic-camera-pack.json", packJson, "application/json;charset=utf-8");
      onNotify({ kind: "ok", text: "カメラワーク共有パック JSON を保存しました" });
    }
  };

  const handleImportFile = (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportText(reader.result);
        onNotify({ kind: "ok", text: "JSON を読み込みました。「取込実行」を押してください" });
      }
    };
    reader.onerror = () => {
      onNotify({ kind: "error", text: "JSON ファイルの読み込みに失敗しました。" });
    };
    reader.readAsText(file, "utf-8");
    ev.target.value = "";
  };

  const handleSavePresetKeyDown = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(ev) || ev.repeat) return;
    if (ev.key === "Enter") {
      ev.preventDefault();
      if (onSaveCustomPreset(presetName, presetMemo)) {
        setPresetName("");
        setPresetMemo("");
      }
    }
  };

  const handleHoldKeyDown = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(ev) || ev.repeat) return;
    if (ev.key === "Enter") {
      ev.preventDefault();
      handleCommitHold(holdInDraft, holdOutDraft);
    }
  };

  return (
    <section
      data-testid="animatic-camera-panel"
      aria-label="カメラワーク設定パネル"
      className="absolute right-2 top-2 z-20 flex max-h-[calc(100%-16px)] w-[320px] max-w-[calc(100%-16px)] flex-col gap-1.5 overflow-y-auto rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px] text-[var(--text-primary)] shadow-lg xl:w-[380px] xl:p-2.5"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Camera className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
            カメラワーク · {activeCut.cutCode}
          </span>
          <span className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 text-[10px] font-medium text-[var(--tone-blue-fg)]">
            {summarizeCameraMotion(motion)}
          </span>
        </div>
        <button
          type="button"
          data-testid="animatic-cam-panel-close-btn"
          onClick={onClose}
          className="h-[20px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          閉じる
        </button>
      </div>

      {storageWarning && (
        <div
          data-testid="animatic-cam-storage-warning"
          role="status"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          {storageWarning}
        </div>
      )}

      {/* Mode Switch + Undo/Redo + Lock */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
          <button
            type="button"
            data-testid="animatic-cam-mode-stage-btn"
            aria-pressed={displayMode === "stage"}
            onClick={() => onChangeDisplayMode("stage")}
            className={`h-[20px] rounded-[2px] px-1.5 text-[10px] font-medium ${
              displayMode === "stage"
                ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            全体枠
          </button>
          <button
            type="button"
            data-testid="animatic-cam-mode-camera-btn"
            aria-pressed={displayMode === "camera"}
            onClick={() => onChangeDisplayMode("camera")}
            className={`h-[20px] rounded-[2px] px-1.5 text-[10px] font-medium ${
              displayMode === "camera"
                ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            画角プレビュー
          </button>
        </div>

        <div className="flex items-center gap-1">
          <span
            data-testid="animatic-cam-history-badge"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {undoCount}/{MAX_CAMERA_HISTORY}
          </span>
          <button
            type="button"
            data-testid="animatic-cam-undo-btn"
            disabled={!canUndo}
            aria-label="カメラ設定を元に戻す"
            onClick={onUndo}
            className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN}`}
          >
            <Undo2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            data-testid="animatic-cam-redo-btn"
            disabled={!canRedo}
            aria-label="カメラ設定をやり直す"
            onClick={onRedo}
            className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN}`}
          >
            <Redo2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            data-testid="animatic-cam-lock-btn"
            aria-pressed={motion.locked}
            onClick={onToggleLock}
            className={`flex h-[22px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
              motion.locked
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {motion.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
            <span>{motion.locked ? "ロック中" : "ロック"}</span>
          </button>
          <button
            type="button"
            data-testid="animatic-cam-reset-btn"
            disabled={motion.locked}
            title="このカットを FIX（固定）に戻す"
            onClick={onResetCut}
            className={`flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN}`}
          >
            <RotateCcw className="h-3 w-3" />
            <span>初期化</span>
          </button>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
        {(
          [
            { id: "edit", label: "枠・タメ・加減速" },
            { id: "presets", label: `プリセット(${allPresets.length})` },
            { id: "export", label: "出力・共有" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            data-testid={`animatic-cam-tab-${tab.id}`}
            aria-pressed={section === tab.id}
            onClick={() => setSection(tab.id)}
            className={`h-[20px] flex-1 rounded-[2px] px-1.5 text-[10px] font-medium ${
              section === tab.id
                ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Edit Section */}
      {section === "edit" && (
        <div className="space-y-2">
          {/* Quick Built-in Preset Chips */}
          <div className="grid grid-cols-3 gap-1">
            {allPresets
              .filter((p) => p.builtin)
              .map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`animatic-cam-preset-${preset.id}`}
                  disabled={motion.locked}
                  onClick={() => onApplyPreset(preset)}
                  className={`truncate rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${
                    motion.presetId === preset.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  } ${DISABLED_BTN}`}
                >
                  {preset.name
                    .replace("（トラックアップ / 寄り）", "")
                    .replace("（トラックバック / 引き）", "")}
                </button>
              ))}
          </div>

          {/* Start & End Keyframes */}
          {(["start", "end"] as const).map((endKey) => {
            const kf = endKey === "start" ? motion.start : motion.end;
            const accentClass =
              endKey === "start" ? "text-[var(--status-ok)]" : "text-[var(--status-warn)]";
            return (
              <div
                key={endKey}
                className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
              >
                <div className={`text-[10px] font-semibold ${accentClass}`}>
                  {endKey === "start" ? "開始枠（START）" : "終了枠（END）"}
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {(
                    [
                      {
                        key: "cx",
                        label: "中心X",
                        min: ANIMATIC_CAMERA_CENTER_MIN,
                        max: ANIMATIC_CAMERA_CENTER_MAX,
                        step: 0.02,
                      },
                      {
                        key: "cy",
                        label: "中心Y",
                        min: ANIMATIC_CAMERA_CENTER_MIN,
                        max: ANIMATIC_CAMERA_CENTER_MAX,
                        step: 0.02,
                      },
                      {
                        key: "zoom",
                        label: "拡大率",
                        min: ANIMATIC_CAMERA_ZOOM_MIN,
                        max: ANIMATIC_CAMERA_ZOOM_MAX,
                        step: 0.05,
                      },
                      {
                        key: "rotationDeg",
                        label: "傾き°",
                        min: ANIMATIC_CAMERA_ROTATION_MIN,
                        max: ANIMATIC_CAMERA_ROTATION_MAX,
                        step: 0.5,
                      },
                    ] as const
                  ).map((meta) => (
                    <label
                      key={meta.key}
                      className="space-y-0.5 text-[10px] text-[var(--text-secondary)]"
                    >
                      <span>{meta.label}</span>
                      <input
                        type="number"
                        data-testid={`animatic-cam-${endKey}-${meta.key}`}
                        disabled={motion.locked}
                        min={meta.min}
                        max={meta.max}
                        step={meta.step}
                        value={kf[meta.key]}
                        onChange={(e) => handleKeyframeField(endKey, meta.key, e.target.value)}
                        className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] tabular-nums text-[var(--text-primary)] ${DISABLED_BTN}`}
                      />
                    </label>
                  ))}
                </div>
              </div>
            );
          })}

          {/* Hold & Easing */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
            <div className="grid grid-cols-3 gap-1.5">
              <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>前タメ (%)</span>
                <input
                  type="number"
                  data-testid="animatic-cam-hold-in-input"
                  disabled={motion.locked}
                  min={0}
                  max={99}
                  step={1}
                  value={holdInDraft}
                  onChange={(e) => setHoldInDraft(e.target.value)}
                  onBlur={() => handleCommitHold(holdInDraft, holdOutDraft)}
                  onKeyDown={handleHoldKeyDown}
                  className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] tabular-nums text-[var(--text-primary)] ${DISABLED_BTN}`}
                />
              </label>
              <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>後タメ (%)</span>
                <input
                  type="number"
                  data-testid="animatic-cam-hold-out-input"
                  disabled={motion.locked}
                  min={0}
                  max={99}
                  step={1}
                  value={holdOutDraft}
                  onChange={(e) => setHoldOutDraft(e.target.value)}
                  onBlur={() => handleCommitHold(holdInDraft, holdOutDraft)}
                  onKeyDown={handleHoldKeyDown}
                  className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] tabular-nums text-[var(--text-primary)] ${DISABLED_BTN}`}
                />
              </label>
              <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>イージング</span>
                <select
                  data-testid="animatic-cam-easing-select"
                  disabled={motion.locked}
                  value={motion.easing}
                  onChange={(e) =>
                    commitMotion({
                      ...motion,
                      easing: e.target.value as AnimaticCameraEasingKind,
                      presetId: null,
                    })
                  }
                  className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] ${DISABLED_BTN}`}
                >
                  {ANIMATIC_CAMERA_EASING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {motion.easing === "cubicBezier" && (
              <div className="grid grid-cols-4 gap-1 border-t border-[var(--border-subtle)] pt-1.5">
                {(
                  [
                    { key: "x1", min: 0, max: 1 },
                    {
                      key: "y1",
                      min: ANIMATIC_CAMERA_BEZIER_Y_MIN,
                      max: ANIMATIC_CAMERA_BEZIER_Y_MAX,
                    },
                    { key: "x2", min: 0, max: 1 },
                    {
                      key: "y2",
                      min: ANIMATIC_CAMERA_BEZIER_Y_MIN,
                      max: ANIMATIC_CAMERA_BEZIER_Y_MAX,
                    },
                  ] as const
                ).map((meta) => (
                  <label
                    key={meta.key}
                    className="space-y-0.5 text-[10px] text-[var(--text-secondary)]"
                  >
                    <span>{meta.key.toUpperCase()}</span>
                    <input
                      type="number"
                      data-testid={`animatic-cam-bezier-${meta.key}`}
                      disabled={motion.locked}
                      min={meta.min}
                      max={meta.max}
                      step={0.05}
                      value={motion.cubicBezier[meta.key]}
                      onChange={(e) => handleBezierField(meta.key, e.target.value)}
                      className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] tabular-nums text-[var(--text-primary)] ${DISABLED_BTN}`}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Presets Section */}
      {section === "presets" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
            <span>独自プリセット</span>
            <span data-testid="animatic-cam-custom-count" className="tabular-nums">
              {customPresets.length}/{MAX_CUSTOM_CAMERA_PRESETS}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <input
              type="text"
              data-testid="animatic-cam-preset-name-input"
              maxLength={MAX_CAMERA_PRESET_NAME_LENGTH}
              placeholder="プリセット名（例: 緩やか寄り）"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              onKeyDown={handleSavePresetKeyDown}
              className="h-[22px] min-w-[130px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
            />
            <input
              type="text"
              data-testid="animatic-cam-preset-memo-input"
              maxLength={MAX_CAMERA_PRESET_MEMO_LENGTH}
              placeholder="メモ（任意）"
              value={presetMemo}
              onChange={(e) => setPresetMemo(e.target.value)}
              onKeyDown={handleSavePresetKeyDown}
              className="h-[22px] min-w-[90px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
            />
            <button
              type="button"
              data-testid="animatic-cam-preset-save-btn"
              onClick={() => {
                if (onSaveCustomPreset(presetName, presetMemo)) {
                  setPresetName("");
                  setPresetMemo("");
                }
              }}
              className="h-[22px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              保存
            </button>
          </div>
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-secondary)]" />
            <input
              type="search"
              data-testid="animatic-cam-preset-search-input"
              placeholder="プリセット名・メモを検索"
              value={presetSearch}
              onChange={(e) => setPresetSearch(e.target.value)}
              className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
            />
          </div>
          <div className="space-y-1">
            {filteredPresets.map((preset) => (
              <div
                key={preset.id}
                data-testid={`animatic-cam-preset-card-${preset.id}`}
                className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    {!preset.builtin && (
                      <button
                        type="button"
                        data-testid={`animatic-cam-preset-fav-${preset.id}`}
                        aria-label={`${preset.name}のお気に入り切替`}
                        aria-pressed={preset.favorite}
                        onClick={() => onToggleFavoritePreset(preset.id)}
                        className={`rounded-[2px] border p-0.5 ${
                          preset.favorite
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                        }`}
                      >
                        <Star
                          className="h-2.5 w-2.5"
                          fill={preset.favorite ? "currentColor" : "none"}
                        />
                      </button>
                    )}
                    <span className="truncate font-semibold text-[var(--text-primary)]">
                      {preset.name}
                    </span>
                    <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                      {preset.builtin ? "既定" : "独自"}
                    </span>
                  </div>
                  <div className="truncate text-[10px] text-[var(--text-secondary)]">
                    {summarizeCameraMotion(preset.motion)}
                    {preset.memo ? ` · ${preset.memo}` : ""}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={motion.locked}
                    onClick={() => onApplyPreset(preset)}
                    className={`h-[20px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN}`}
                  >
                    適用
                  </button>
                  <button
                    type="button"
                    data-testid={`animatic-cam-preset-del-${preset.id}`}
                    disabled={preset.builtin}
                    aria-label={`${preset.name}を削除`}
                    onClick={() => onDeleteCustomPreset(preset.id)}
                    className={`flex h-[20px] w-[20px] items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN}`}
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Export / Import Section */}
      {section === "export" && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  { id: "keyframes", label: "転用KF" },
                  { id: "csv", label: "CSV" },
                  { id: "markdown", label: "MD表" },
                  { id: "json", label: "JSON" },
                ] as const
              ).map((fmt) => (
                <button
                  key={fmt.id}
                  type="button"
                  data-testid={`animatic-cam-export-tab-${fmt.id}`}
                  aria-pressed={exportFormat === fmt.id}
                  onClick={() => setExportFormat(fmt.id)}
                  className={`h-[20px] rounded-[2px] px-1.5 text-[10px] font-medium ${
                    exportFormat === fmt.id
                      ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {fmt.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="animatic-cam-export-copy-btn"
                onClick={() => void handleCopyExport()}
                className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                {copiedKeyframes ? (
                  <Check className="h-3 w-3 text-[var(--status-ok)]" />
                ) : (
                  <ClipboardCopy className="h-3 w-3" />
                )}
                <span>{copiedKeyframes ? "済" : "コピー"}</span>
              </button>
              <button
                type="button"
                data-testid="animatic-cam-export-download-btn"
                onClick={handleDownloadExport}
                className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3 w-3" />
                <span>保存</span>
              </button>
            </div>
          </div>

          <pre
            data-testid="animatic-cam-export-preview"
            className="max-h-[96px] min-h-[56px] w-full overflow-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
          >
            {activeExportText}
          </pre>

          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex items-center justify-between gap-1">
              <label
                htmlFor="animatic-cam-dup-policy"
                className="text-[10px] font-medium text-[var(--text-secondary)]"
              >
                プリセット衝突時
              </label>
              <select
                id="animatic-cam-dup-policy"
                data-testid="animatic-cam-import-policy-select"
                value={dupPolicy}
                onChange={(e) => setDupPolicy(e.target.value as AnimaticCameraDuplicatePolicy)}
                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き（既定は保護）</option>
                <option value="rename">別名保存</option>
              </select>
            </div>
            <textarea
              data-testid="animatic-cam-import-textarea"
              aria-label="取り込むカメラワーク共有パック JSON"
              rows={2}
              placeholder="カメラワーク共有パック JSON を貼り付けるかファイル選択"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              className="w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
            />
            <div className="flex items-center justify-end gap-1">
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                onChange={handleImportFile}
                className="hidden"
              />
              <button
                type="button"
                data-testid="animatic-cam-import-file-btn"
                onClick={() => fileInputRef.current?.click()}
                className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-3 w-3" />
                <span>JSON選択</span>
              </button>
              <button
                type="button"
                data-testid="animatic-cam-import-btn"
                onClick={() => {
                  if (onImportPackJson(importText, dupPolicy)) {
                    setImportText("");
                  }
                }}
                className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                取込実行
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
