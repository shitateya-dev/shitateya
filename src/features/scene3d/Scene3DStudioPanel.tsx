import {
  AlertCircle,
  Box,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Compass,
  Copy,
  Cylinder,
  Diamond,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FileText,
  Film,
  Focus,
  FolderOpen,
  Grid3x3,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Library,
  Lightbulb,
  Loader2,
  Lock,
  Maximize2,
  Move,
  Pause,
  Play,
  Redo2,
  Repeat,
  RotateCcw,
  RotateCw,
  Save,
  Scaling,
  ScanSearch,
  Search,
  SkipBack,
  SlidersHorizontal,
  Square,
  Star,
  Sun,
  Trash2,
  Type,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  normalizeNumericDraftText,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  type Audio3dIpcBridge,
  formatAudio3dIpcError,
  getDefaultAudio3dIpcBridge,
  runScene3DAnimationVideoExportWorkflow,
  runScene3DFramePngExportWorkflow,
  runScene3DMeshInspectWorkflow,
} from "../audio/audio3dIpcBridge";
import { assetLibraryActions } from "../library/assetLibraryStore";
import { getRecoveryState } from "../recovery/recoveryStore";
import {
  buildAssetLibraryHandoffFromScene3D,
  computeMeshDiagnostics,
  getLookDevShadingModeSpec,
  LOOK_DEV_SHADING_MODES,
  renderFourViewContactSheet,
  resolvePrimaryScene3DObject,
  type Scene3DAssetLibraryHandoff,
} from "./lookDevEngine";
import { Scene3DCameraAovPanel } from "./Scene3DCameraAovPanel";
import { Scene3DLookDevPostPanel } from "./Scene3DLookDevPostPanel";
import {
  getScene3DDofPreset,
  resolveScene3DDofFocusDistance,
  SCENE3D_DOF_PRESETS,
} from "./scene3dDof";
import {
  getScene3DBackdropPreset,
  getStudioEnvPreset,
  normalizeText3DExtrusionStyle,
  SCENE3D_ENVIRONMENT_BACKDROPS,
  type Scene3DBackdropPresetId,
  STUDIO_ENV_PRESETS,
} from "./scene3dEnvironment";
import { computeFitCameraForObjects } from "./scene3dMath";
import {
  CAMERA_MOTION_DURATION_OPTIONS,
  CAMERA_MOTION_PRESETS,
  type CameraMotionEasing,
  getStudioLightingRig,
  MATERIAL_PRESETS_3D,
  STUDIO_LIGHTING_RIGS,
} from "./scene3dMotionLighting";
import {
  computeGizmoDragTransformPatch,
  hitTestScene3DGizmo,
  pickScene3DObjectAtPoint,
  renderScene3DToCanvas,
  type Scene3DGizmoAxis,
  type Scene3DGizmoMode,
  type Scene3DRenderPlan,
  type Scene3DRenderStats,
  type TransformGizmoHandle2D,
} from "./scene3dRenderer";
import {
  countActiveFavoritesForIds,
  deleteCameraBookmark,
  deleteCustomLightingRig,
  exportScene3DRigPackJson,
  filterAndSortCameraBookmarks,
  filterAndSortCustomLightingRigs,
  importScene3DRigPackJson,
  loadScene3DRigPresetState,
  normalizeRigNameKey,
  SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY,
  SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY,
  SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY,
  type Scene3DCameraBookmark,
  type Scene3DCustomLightingRig,
  type Scene3DDuplicateMode,
  type Scene3DRigPresetState,
  saveCameraBookmark,
  saveCustomLightingRig,
  saveScene3DRigPresetState,
  toggleScene3DRigFavorite,
} from "./scene3dRigPresetStore";
import { buildScene3DSpecCsv, buildScene3DSpecMarkdown } from "./scene3dSpecExchangeEngine";
import {
  collectSortedScene3DKeyframeTimes,
  evaluateScene3DAtTime,
  getScene3DState,
  type Scene3DCameraPreset,
  type Scene3DObject,
  scene3dActions,
  useScene3DGizmoMode,
  useScene3DHistoryStatus,
  useScene3DState,
} from "./scene3dStore";

const RIG_DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

type RigFeedbackTone = "ok" | "warn" | "error";

const RIG_FEEDBACK_TONE_CLASS: Record<RigFeedbackTone, string> = {
  ok: "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  warn: "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  error: "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
};

const MAX_RIG_PACK_UTF8_BYTES = 1_048_576;
const MAX_RIG_PACK_DEPTH = 16;
const MAX_RIG_PACK_NODES = 10_000;
const PROTOTYPE_POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_CAM_LIGHT_NAME_LEN = 64;
const MAX_CAM_LIGHT_MEMO_LEN = 240;
const MAX_OBJECT_NAME_LEN = 80;
const MAX_TEXT3D_LEN = 40;
const STRICT_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const SCENE3D_INSPECTOR_TAB_IDS: readonly Scene3DInspectorTabId[] = [
  "object",
  "camera",
  "lighting",
  "inspect",
];
const UTF8_ENCODER = new TextEncoder();

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function makeUniqueReactKey(seen: Map<string, number>, baseKey: string): string {
  const count = (seen.get(baseKey) ?? 0) + 1;
  seen.set(baseKey, count);
  return `${baseKey}::${count}`;
}

function validateTextField(
  raw: string,
  options: { label: string; maxLen: number; required?: boolean; allowNewline?: boolean },
): { ok: true; value: string } | { ok: false; error: string } {
  const ctrlCheck = options.allowNewline ? raw.replace(/[\r\n]/g, "") : raw;
  if (hasControlChar(ctrlCheck)) {
    return { ok: false, error: `${options.label}に制御文字は使用できません` };
  }
  if (raw.length > options.maxLen) {
    return {
      ok: false,
      error: `${options.label}は ${options.maxLen} 文字以内で入力してください（現在 ${raw.length} 文字）`,
    };
  }
  if (options.required && raw.trim().length === 0) {
    return { ok: false, error: `${options.label}を入力してください` };
  }
  return { ok: true, value: raw };
}

type NumericParseResult =
  | { status: "valid"; value: number; isPartialTrailingDot: boolean }
  | { status: "partial" }
  | { status: "invalid"; error: string };

function evaluateNumericDraft(
  raw: string,
  options: { label: string; min: number; max: number; integer?: boolean },
): NumericParseResult {
  if (hasControlChar(raw)) {
    return { status: "invalid", error: `${options.label}に制御文字は使用できません` };
  }
  const normalized = normalizeNumericDraftText(raw);
  if (normalized.length === 0) {
    return { status: "invalid", error: `${options.label}を入力してください` };
  }
  if (
    normalized === "-" ||
    normalized === "+" ||
    normalized === "." ||
    normalized === "-." ||
    normalized === "+." ||
    normalized === "-0" ||
    normalized === "-0."
  ) {
    return { status: "partial" };
  }
  if (!STRICT_NUMBER_RE.test(normalized)) {
    return { status: "invalid", error: `${options.label}は有効な数値で入力してください` };
  }
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed)) {
    return { status: "invalid", error: `${options.label}は有限の数値で入力してください` };
  }
  if (options.integer && !Number.isInteger(parsed)) {
    return { status: "invalid", error: `${options.label}は整数で入力してください` };
  }
  if (parsed < options.min || parsed > options.max) {
    return {
      status: "invalid",
      error: `${options.label}は ${options.min}〜${options.max} の範囲で入力してください`,
    };
  }
  return {
    status: "valid",
    value: parsed,
    isPartialTrailingDot: normalized.endsWith(".") || /\.\d*0$/.test(normalized),
  };
}

function validateRigPackJsonSafety(rawJson: string): { ok: true } | { ok: false; error: string } {
  const byteLen = UTF8_ENCODER.encode(rawJson).byteLength;
  if (byteLen > MAX_RIG_PACK_UTF8_BYTES) {
    return {
      ok: false,
      error: `JSON サイズが上限（1 MiB / ${MAX_RIG_PACK_UTF8_BYTES.toLocaleString("ja-JP")} bytes）を超えています（現在 ${byteLen.toLocaleString("ja-JP")} bytes）`,
    };
  }
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, error: "取り込む JSON データを入力してください" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "JSON の形式が正しくありません" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "リグパックの構造が正しくありません" };
  }

  // 非再帰スタック走査で全入れ子オブジェクト・配列の深さ・ノード数・汚染キー・キー制御文字・非有限数値を検証
  // ルートオブジェクトを depth=1 とし、16 階層まで許容・17 階層以上を拒否する
  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 1 }];
  let nodeCount = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodeCount += 1;
    if (nodeCount > MAX_RIG_PACK_NODES) {
      return {
        ok: false,
        error: `JSON の要素数が上限（${MAX_RIG_PACK_NODES.toLocaleString("ja-JP")} 件）を超えています`,
      };
    }

    const val = current.value;
    if (typeof val === "number") {
      if (!Number.isFinite(val)) {
        return { ok: false, error: "JSON に非有限数値（Infinity / NaN 相当）が含まれています" };
      }
      continue;
    }
    if (!val || typeof val !== "object") {
      continue;
    }
    if (current.depth > MAX_RIG_PACK_DEPTH) {
      return {
        ok: false,
        error: `JSON の入れ子深さが上限（${MAX_RIG_PACK_DEPTH} 階層）を超えています`,
      };
    }
    if (Array.isArray(val)) {
      for (let i = val.length - 1; i >= 0; i -= 1) {
        stack.push({ value: val[i], depth: current.depth + 1 });
      }
    } else {
      const rec = val as Record<string, unknown>;
      const keys = Object.keys(rec);
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i];
        if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
          return {
            ok: false,
            error: `安全でないオブジェクトキー「${key}」が含まれています`,
          };
        }
        if (hasControlChar(key)) {
          return { ok: false, error: "JSON のオブジェクトキーに制御文字が含まれています" };
        }
        stack.push({ value: rec[key], depth: current.depth + 1 });
      }
    }
  }

  const root = parsed as Record<string, unknown>;
  const hasCamArray = Array.isArray(root.cameraBookmarks);
  const hasLightArray = Array.isArray(root.customLightingRigs);
  if (!hasCamArray && !hasLightArray) {
    return { ok: false, error: "カメラ構図または照明リグの一覧が見つかりません" };
  }

  const camItems = hasCamArray ? (root.cameraBookmarks as unknown[]) : [];
  const rigItems = hasLightArray ? (root.customLightingRigs as unknown[]) : [];
  if (camItems.length + rigItems.length === 0) {
    return { ok: false, error: "取り込むカメラ構図または照明リグが 0 件です" };
  }

  const seenIds = new Set<string>();
  const checkArrayDuplicates = (
    items: readonly unknown[],
    label: string,
  ): { ok: true } | { ok: false; error: string } => {
    const seenNames = new Set<string>();
    for (const item of items) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.id === "string" && rec.id.trim().length > 0) {
        const id = rec.id.trim();
        if (seenIds.has(id)) {
          return { ok: false, error: `入力 JSON 内で識別子が重複しています` };
        }
        seenIds.add(id);
      }
      if (typeof rec.name === "string" && rec.name.trim().length > 0) {
        const key = normalizeRigNameKey(rec.name);
        if (seenNames.has(key)) {
          return {
            ok: false,
            error: `入力 JSON 内で${label}名「${rec.name.trim()}」が重複しています`,
          };
        }
        seenNames.add(key);
      }
    }
    return { ok: true };
  };

  const camDupCheck = checkArrayDuplicates(camItems, "カメラ構図");
  if (!camDupCheck.ok) return camDupCheck;
  const rigDupCheck = checkArrayDuplicates(rigItems, "照明リグ");
  if (!rigDupCheck.ok) return rigDupCheck;

  return { ok: true };
}

function guardEditableKeyDown(
  e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  options: {
    onEnter?: () => void;
    onEscape?: () => void;
    stopArrowKeys?: boolean;
  } = {},
): void {
  if (isImeComposingKeyEvent(e)) {
    if (e.key === "Enter" || e.key === "Escape" || e.key === "Delete" || e.key === "Backspace") {
      e.stopPropagation();
    }
    return;
  }

  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    options.onEscape?.();
    return;
  }

  if (e.key === "Delete" || e.key === "Backspace") {
    e.stopPropagation();
    return;
  }

  if (e.key === "Enter") {
    e.stopPropagation();
    if (options.onEnter) {
      e.preventDefault();
      if (e.repeat) return;
      options.onEnter();
    }
    return;
  }

  if (
    options.stopArrowKeys &&
    (e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      e.key === "ArrowUp" ||
      e.key === "ArrowDown")
  ) {
    e.stopPropagation();
  }
}

function resolveDefaultLocalStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeFavListForCompare(
  state: Scene3DRigPresetState,
  favIds: readonly string[],
): string[] {
  const validIds = new Set<string>([
    ...state.cameraBookmarks.map((b) => b.id),
    ...state.customLightingRigs.map((r) => r.id),
  ]);
  return Array.from(new Set(favIds.filter((id) => validIds.has(id))));
}

function readRigStorageSnapshot(target: Storage): {
  cameras: string | null;
  rigs: string | null;
  favs: string | null;
} {
  return {
    cameras: target.getItem(SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY),
    rigs: target.getItem(SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY),
    favs: target.getItem(SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY),
  };
}

function restoreRigStorageSnapshot(
  target: Storage,
  snapshot: { cameras: string | null; rigs: string | null; favs: string | null },
): void {
  const pairs: ReadonlyArray<[string, string | null]> = [
    [SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY, snapshot.cameras],
    [SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY, snapshot.rigs],
    [SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY, snapshot.favs],
  ];
  for (const [key, value] of pairs) {
    try {
      if (value === null) {
        target.removeItem(key);
      } else {
        target.setItem(key, value);
      }
    } catch {
      // ベストエフォートのロールバック
    }
  }
}

function formatRigImportSummary(result: {
  cameraAdded: number;
  cameraOverwritten: number;
  cameraSkipped: number;
  lightingAdded: number;
  lightingOverwritten: number;
  lightingSkipped: number;
  rejected: number;
}): string {
  const parts: string[] = [];
  if (result.cameraAdded > 0) parts.push(`構図追加 ${result.cameraAdded}件`);
  if (result.cameraOverwritten > 0) parts.push(`構図上書 ${result.cameraOverwritten}件`);
  if (result.cameraSkipped > 0) parts.push(`構図重複省略 ${result.cameraSkipped}件`);
  if (result.lightingAdded > 0) parts.push(`照明追加 ${result.lightingAdded}件`);
  if (result.lightingOverwritten > 0) parts.push(`照明上書 ${result.lightingOverwritten}件`);
  if (result.lightingSkipped > 0) parts.push(`照明重複省略 ${result.lightingSkipped}件`);
  if (result.rejected > 0) parts.push(`形式不正等により除外 ${result.rejected}件`);
  return `取込完了: ${parts.join("・")}`;
}

const JP_TEXT3D_PRESETS: readonly string[] = ["仕立て屋", "東京", "新作公開", "SHITATEYA"];

const SCENE3D_EXPORT_RESOLUTIONS = [
  { id: "1280x720", label: "720p (1280×720)", width: 1280, height: 720 },
  { id: "1920x1080", label: "1080p (1920×1080)", width: 1920, height: 1080 },
  { id: "640x360", label: "軽量 (640×360)", width: 640, height: 360 },
] as const;

type Scene3DExportResolutionId = (typeof SCENE3D_EXPORT_RESOLUTIONS)[number]["id"];

export interface Scene3DShortcutKeyboardEventLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
  target: EventTarget | null;
  preventDefault(): void;
}

function isEditable3DShortcutTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function hasOpenModalDialog(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
}

export function handleScene3DStudioKeyDown(event: Scene3DShortcutKeyboardEventLike): boolean {
  if (event.defaultPrevented) return false;
  if (isImeComposingKeyEvent(event)) return false;
  if (isEditable3DShortcutTarget(event.target)) return false;

  const recovery = getRecoveryState();
  if (recovery.pendingGuard || recovery.shortcutsModalOpen || hasOpenModalDialog()) return false;

  const lowerKey = event.key.toLowerCase();
  const hasPrimaryMod = (event.ctrlKey || event.metaKey) && !event.altKey;

  // Undo / Redo (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y)
  if (hasPrimaryMod && lowerKey === "z") {
    if (event.repeat) return false;
    event.preventDefault();
    if (event.shiftKey) {
      return scene3dActions.redo();
    }
    return scene3dActions.undo();
  }
  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && lowerKey === "y") {
    if (event.repeat) return false;
    event.preventDefault();
    return scene3dActions.redo();
  }

  // 複製 (Ctrl/Cmd+D)
  if (hasPrimaryMod && !event.shiftKey && lowerKey === "d") {
    if (event.repeat) return false;
    const selectedId = getScene3DState().selectedObjectId;
    if (!selectedId) return false;
    event.preventDefault();
    return scene3dActions.duplicateObject(selectedId) !== null;
  }

  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;

  if (event.code === "Space" || event.key === " ") {
    if (event.repeat) return false;
    event.preventDefault();
    scene3dActions.togglePlaying();
    return true;
  }

  if (lowerKey === "r") {
    if (event.repeat) return false;
    event.preventDefault();
    scene3dActions.resetCamera();
    return true;
  }

  if (lowerKey === "f") {
    if (event.repeat) return false;
    event.preventDefault();
    return scene3dActions.focusSelectedObject();
  }

  if (lowerKey === "g") {
    if (event.repeat) return false;
    event.preventDefault();
    scene3dActions.setGizmoMode("translate");
    return true;
  }

  if (lowerKey === "e") {
    if (event.repeat) return false;
    event.preventDefault();
    scene3dActions.setGizmoMode("rotate");
    return true;
  }

  if (lowerKey === "s") {
    if (event.repeat) return false;
    event.preventDefault();
    scene3dActions.setGizmoMode("scale");
    return true;
  }

  if (event.key === "Delete" || event.key === "Backspace") {
    if (event.repeat) return false;
    const selectedId = getScene3DState().selectedObjectId;
    if (!selectedId) return false;
    event.preventDefault();
    scene3dActions.removeObject(selectedId);
    return true;
  }

  return false;
}

export interface Scene3DStudioPanelProps {
  /** 背景写真/動画フレーム URL（指定時は透過合成の背景プレビューとして描画可能） */
  backgroundImageUrl?: string | null;
  className?: string;
  /** 3D ビューポートの透過合成スナップショットを Photo レイヤーへ追加するフック */
  onCaptureCompositeFrame?: (dataUrl: string) => void;
  /** 3D ビューポートの透過合成スナップショットをタイムライン / 素材一覧へ直接追加するフック */
  onSendToTimeline?: (dataUrl: string) => void;
  /** 選択中の 3D モデルを共有素材ライブラリー登録フォームへワンクリック引き継ぎするフック */
  onSaveModelToAssetLibrary?: (payload: Scene3DAssetLibraryHandoff) => void;
  /** バックエンド書き出し・検査ブリッジ（未指定時は自動判定） */
  ipcBridge?: Audio3dIpcBridge;
  /** 「詳細書き出し・連携」ポップオーバーの初期開閉状態（既定: 折りたたみ） */
  initialExportDrawerOpen?: boolean;
  /** 右側インスペクタの初期タブ（既定: "object"） */
  initialInspectorTab?: Scene3DInspectorTabId;
  defaultMeshInspectPath?: string;
  defaultPngOutputPath?: string;
  defaultVideoOutputPath?: string;
  /** 構成仕様書・共有パックセクションの初期開閉状態（既定: false） */
  defaultSpecShareOpen?: boolean;
  /** カメラ構図・照明リグの永続化ストレージ上書き（テスト分離用） */
  rigStorage?: Storage | null;
  /** 作品 ID（多点カメラ軌道・AOV 検品設定の永続化分離用・省略可） */
  projectId?: string | null;
  /** 多点カメラ軌道・AOV 検品設定の永続化ストレージ上書き（テスト分離用） */
  cameraAovStorage?: Storage | null;
  /** 環境照明・SSAO・HDR ブルーム／トーン仕上げ設定の永続化ストレージ上書き（テスト分離用） */
  lookDevPostStorage?: Storage | null;
}

export type Scene3DInspectorTabId = "object" | "camera" | "lighting" | "inspect";

function formatTimecode(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const centis = Math.floor((safe % 1000) / 10);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
}

interface CompactAxisRowProps {
  label: string;
  x: number;
  y: number;
  z: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  resetToken?: string;
  dataTestIdPrefix?: string;
  registerFieldFocus?: (fieldId: string, onRevert: () => void) => void;
  unregisterFieldFocus?: (fieldId: string) => void;
  onChange: (axis: "x" | "y" | "z", next: number) => void;
}

function CompactAxisRow({
  label,
  x,
  y,
  z,
  min,
  max,
  step,
  disabled = false,
  resetToken = "",
  dataTestIdPrefix,
  registerFieldFocus,
  unregisterFieldFocus,
  onChange,
}: CompactAxisRowProps) {
  const rowId = useId();
  const [drafts, setDrafts] = useState<Partial<Record<"x" | "y" | "z", string>>>({});
  const draftsRef = useRef<Partial<Record<"x" | "y" | "z", string>>>(drafts);
  draftsRef.current = drafts;
  const [errors, setErrors] = useState<Partial<Record<"x" | "y" | "z", string>>>({});
  const inputRefs = useRef<Partial<Record<"x" | "y" | "z", HTMLInputElement | null>>>({});
  const revertingRef = useRef<Partial<Record<"x" | "y" | "z", boolean>>>({});
  const lastCommittedRef = useRef<Record<"x" | "y" | "z", number>>({ x, y, z });

  // Undo/Redo や外部ストア更新で props が自前コミット値と異なる値へ変わったときは下書きをクリアして正本へ追従
  useEffect(() => {
    const vals: Record<"x" | "y" | "z", number> = { x, y, z };
    for (const axis of ["x", "y", "z"] as const) {
      if (Math.abs(vals[axis] - lastCommittedRef.current[axis]) > 1e-6) {
        lastCommittedRef.current[axis] = vals[axis];
        if (axis in draftsRef.current) {
          const nextDrafts = { ...draftsRef.current };
          delete nextDrafts[axis];
          draftsRef.current = nextDrafts;
          setDrafts((prev) => {
            if (!(axis in prev)) return prev;
            const next = { ...prev };
            delete next[axis];
            return next;
          });
          setErrors((prev) => {
            if (!(axis in prev)) return prev;
            const next = { ...prev };
            delete next[axis];
            return next;
          });
        }
      }
    }
  }, [x, y, z]);

  const prevResetTokenRef = useRef(resetToken);
  useEffect(() => {
    if (prevResetTokenRef.current !== resetToken) {
      prevResetTokenRef.current = resetToken;
      draftsRef.current = {};
      setDrafts({});
      setErrors({});
    }
  }, [resetToken]);

  const clearAxisDraft = (axis: "x" | "y" | "z") => {
    if (axis in draftsRef.current) {
      const nextDrafts = { ...draftsRef.current };
      delete nextDrafts[axis];
      draftsRef.current = nextDrafts;
    }
    setDrafts((prev) => {
      if (!(axis in prev)) return prev;
      const next = { ...prev };
      delete next[axis];
      return next;
    });
    setErrors((prev) => {
      if (!(axis in prev)) return prev;
      const next = { ...prev };
      delete next[axis];
      return next;
    });
  };

  const revertAxis = (axis: "x" | "y" | "z", blurEl = false) => {
    revertingRef.current[axis] = true;
    clearAxisDraft(axis);
    if (blurEl) {
      inputRefs.current[axis]?.blur();
    }
    revertingRef.current[axis] = false;
  };

  const axes: ReadonlyArray<{ key: "x" | "y" | "z"; value: number; badgeClass: string }> = [
    { key: "x", value: x, badgeClass: "text-[var(--axis-x-fg)]" },
    { key: "y", value: y, badgeClass: "text-[var(--axis-y-fg)]" },
    { key: "z", value: z, badgeClass: "text-[var(--axis-z-fg)]" },
  ];

  const activeError = errors.x ?? errors.y ?? errors.z ?? null;

  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] font-medium text-[var(--text-secondary)]">{label}</span>
      <div className="grid grid-cols-3 gap-1">
        {axes.map((item) => {
          const fieldId = `${rowId}-${item.key}`;
          const errorId = `${rowId}-err`;
          const axisError = errors[item.key];
          const displayVal = drafts[item.key] ?? String(Number(item.value.toFixed(2)));
          return (
            <label
              key={item.key}
              className={`flex min-w-0 items-center gap-1 rounded-[2px] border px-1 py-0.5 ${
                axisError
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)]"
                  : disabled
                    ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] focus-within:border-[var(--accent-focus)]"
              }`}
            >
              <span className={`shrink-0 text-[10px] font-bold uppercase ${item.badgeClass}`}>
                {item.key}
              </span>
              <input
                ref={(el) => {
                  inputRefs.current[item.key] = el;
                }}
                id={fieldId}
                type="text"
                inputMode="decimal"
                disabled={disabled}
                data-testid={dataTestIdPrefix ? `${dataTestIdPrefix}-${item.key}` : undefined}
                data-step={step}
                value={displayVal}
                aria-invalid={axisError ? "true" : undefined}
                aria-describedby={axisError ? errorId : undefined}
                aria-label={`${label} ${item.key.toUpperCase()}`}
                onFocus={() => registerFieldFocus?.(fieldId, () => revertAxis(item.key, true))}
                onBlur={() => {
                  unregisterFieldFocus?.(fieldId);
                  if (revertingRef.current[item.key]) return;
                  const currentDraft = draftsRef.current[item.key];
                  if (currentDraft !== undefined) {
                    const res = evaluateNumericDraft(currentDraft, {
                      label: `${label} ${item.key.toUpperCase()}`,
                      min,
                      max,
                    });
                    if (res.status === "valid") {
                      lastCommittedRef.current[item.key] = res.value;
                      onChange(item.key, res.value);
                    }
                    clearAxisDraft(item.key);
                  }
                }}
                onKeyDown={(e) => {
                  guardEditableKeyDown(e, {
                    onEscape: () => revertAxis(item.key, true),
                    onEnter: () => {
                      const currentDraft = draftsRef.current[item.key];
                      if (currentDraft === undefined) return;
                      const res = evaluateNumericDraft(currentDraft, {
                        label: `${label} ${item.key.toUpperCase()}`,
                        min,
                        max,
                      });
                      if (res.status === "valid") {
                        lastCommittedRef.current[item.key] = res.value;
                        onChange(item.key, res.value);
                        clearAxisDraft(item.key);
                      } else if (res.status === "invalid") {
                        setErrors((prev) => ({ ...prev, [item.key]: res.error }));
                      }
                    },
                  });
                }}
                onChange={(e) => {
                  const raw = e.target.value;
                  draftsRef.current = { ...draftsRef.current, [item.key]: raw };
                  setDrafts((prev) => ({ ...prev, [item.key]: raw }));
                  const res = evaluateNumericDraft(raw, {
                    label: `${label} ${item.key.toUpperCase()}`,
                    min,
                    max,
                  });
                  if (res.status === "valid") {
                    setErrors((prev) => {
                      if (!(item.key in prev)) return prev;
                      const next = { ...prev };
                      delete next[item.key];
                      return next;
                    });
                    if (!res.isPartialTrailingDot) {
                      lastCommittedRef.current[item.key] = res.value;
                      onChange(item.key, res.value);
                    }
                  } else if (res.status === "partial") {
                    setErrors((prev) => {
                      if (!(item.key in prev)) return prev;
                      const next = { ...prev };
                      delete next[item.key];
                      return next;
                    });
                  } else {
                    setErrors((prev) => ({ ...prev, [item.key]: res.error }));
                  }
                }}
                className="w-full min-w-0 bg-transparent text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
            </label>
          );
        })}
      </div>
      {activeError && (
        <div
          id={`${rowId}-err`}
          role="alert"
          className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
        >
          {activeError}
        </div>
      )}
    </div>
  );
}

interface CompactRangeFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  precision?: number;
  integer?: boolean;
  disabled?: boolean;
  dataTestId?: string;
  resetToken?: string;
  registerFieldFocus?: (fieldId: string, onRevert: () => void) => void;
  unregisterFieldFocus?: (fieldId: string) => void;
  onChange: (next: number) => void;
}

function CompactRangeField({
  label,
  value,
  min,
  max,
  step,
  unit = "",
  precision = 2,
  integer = false,
  disabled = false,
  dataTestId,
  resetToken = "",
  registerFieldFocus,
  unregisterFieldFocus,
  onChange,
}: CompactRangeFieldProps) {
  const fieldId = useId();
  const errorId = `${fieldId}-err`;
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(draft);
  draftRef.current = draft;
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const revertingRef = useRef(false);
  const lastCommittedRef = useRef(value);

  // Undo/Redo や外部ストア更新時は下書きをクリアして正本値へ追従
  useEffect(() => {
    if (Math.abs(value - lastCommittedRef.current) > 1e-6) {
      lastCommittedRef.current = value;
      if (draftRef.current !== null) {
        draftRef.current = null;
        setDraft(null);
        setError(null);
      }
    }
  }, [value]);

  const prevResetTokenRef = useRef(resetToken);
  useEffect(() => {
    if (prevResetTokenRef.current !== resetToken) {
      prevResetTokenRef.current = resetToken;
      draftRef.current = null;
      setDraft(null);
      setError(null);
    }
  }, [resetToken]);

  const revert = (blurEl = false) => {
    revertingRef.current = true;
    draftRef.current = null;
    setDraft(null);
    setError(null);
    if (blurEl) {
      inputRef.current?.blur();
    }
    revertingRef.current = false;
  };

  const displayVal = draft ?? value.toFixed(precision);

  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
        <label htmlFor={fieldId} className="min-w-0 break-words text-[var(--text-secondary)]">
          {label}
        </label>
        <div className="flex shrink-0 items-center gap-0.5">
          <input
            ref={inputRef}
            id={fieldId}
            type="text"
            inputMode={integer ? "numeric" : "decimal"}
            disabled={disabled}
            data-testid={dataTestId ? `${dataTestId}-input` : undefined}
            aria-label={`${label} 数値入力`}
            aria-invalid={error ? "true" : undefined}
            aria-describedby={error ? errorId : undefined}
            value={displayVal}
            onFocus={() => registerFieldFocus?.(fieldId, () => revert(true))}
            onBlur={() => {
              unregisterFieldFocus?.(fieldId);
              if (revertingRef.current) return;
              const currentDraft = draftRef.current;
              if (currentDraft !== null) {
                const res = evaluateNumericDraft(currentDraft, { label, min, max, integer });
                if (res.status === "valid") {
                  lastCommittedRef.current = res.value;
                  onChange(res.value);
                }
                draftRef.current = null;
                setDraft(null);
                setError(null);
              }
            }}
            onKeyDown={(e) => {
              guardEditableKeyDown(e, {
                onEscape: () => revert(true),
                onEnter: () => {
                  const currentDraft = draftRef.current;
                  if (currentDraft === null) return;
                  const res = evaluateNumericDraft(currentDraft, { label, min, max, integer });
                  if (res.status === "valid") {
                    lastCommittedRef.current = res.value;
                    onChange(res.value);
                    draftRef.current = null;
                    setDraft(null);
                    setError(null);
                  } else if (res.status === "invalid") {
                    setError(res.error);
                  }
                },
              });
            }}
            onChange={(e) => {
              const raw = e.target.value;
              draftRef.current = raw;
              setDraft(raw);
              const res = evaluateNumericDraft(raw, { label, min, max, integer });
              if (res.status === "valid") {
                setError(null);
                if (!res.isPartialTrailingDot) {
                  lastCommittedRef.current = res.value;
                  onChange(res.value);
                }
              } else if (res.status === "partial") {
                setError(null);
              } else {
                setError(res.error);
              }
            }}
            className={`h-[18px] w-[52px] rounded-[2px] border px-1 text-right font-mono text-[10px] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              error
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] focus:border-[var(--accent-focus)]"
            }`}
          />
          {unit && <span className="font-mono text-[10px] text-[var(--text-muted)]">{unit}</span>}
        </div>
      </div>
      <input
        type="range"
        data-testid={dataTestId}
        aria-label={label}
        disabled={disabled}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          const parsed = Number.parseFloat(e.target.value);
          if (Number.isFinite(parsed)) {
            setDraft(null);
            setError(null);
            onChange(parsed);
          }
        }}
        className="st-range w-full disabled:cursor-not-allowed disabled:opacity-100"
      />
      {error && (
        <div
          id={errorId}
          role="alert"
          className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
        >
          {error}
        </div>
      )}
    </div>
  );
}

function renderObjectKindIcon(obj: Scene3DObject) {
  if (obj.kind === "text3d") return <Type className="h-3.5 w-3.5 text-[var(--tone-amber-fg)]" />;
  if (
    obj.kind === "imported_obj" ||
    obj.kind === "imported_glb" ||
    obj.kind === "imported_gltf" ||
    obj.kind === "imported_stl"
  ) {
    return <Layers className="h-3.5 w-3.5 text-[var(--tone-emerald-fg)]" />;
  }
  if (obj.primitiveKind === "sphere") {
    return <Circle className="h-3.5 w-3.5 text-[var(--tone-blue-fg)]" />;
  }
  if (obj.primitiveKind === "plane") {
    return <Square className="h-3.5 w-3.5 text-[var(--text-secondary)]" />;
  }
  if (obj.primitiveKind === "cylinder") {
    return <Cylinder className="h-3.5 w-3.5 text-[var(--tone-purple-icon)]" />;
  }
  return <Box className="h-3.5 w-3.5 text-[var(--accent-focus)]" />;
}

/**
 * DaVinci Fusion 級 3D 空間編集スタジオパネル（独立フロントエンド Feature）。
 * オービット/パン/ズーム可能なリアルタイム 3D ビューポート、.obj/.glb 読込、3D 立体文字、
 * シーンツリー、マテリアル/照明/カメラ インスペクタ、キーフレーム再生バーを提供する。
 */
export function Scene3DStudioPanel({
  backgroundImageUrl = null,
  className = "",
  onCaptureCompositeFrame,
  onSendToTimeline,
  onSaveModelToAssetLibrary,
  ipcBridge,
  initialExportDrawerOpen = false,
  initialInspectorTab = "object",
  defaultMeshInspectPath = "",
  defaultPngOutputPath = "",
  defaultVideoOutputPath = "",
  defaultSpecShareOpen = false,
  rigStorage,
  projectId,
  cameraAovStorage,
  lookDevPostStorage,
}: Scene3DStudioPanelProps) {
  const instanceId = useId();
  const exportDrawerId = `${instanceId}-export-drawer`;
  const specShareBodyId = `${instanceId}-spec-share-body`;
  const inspectorTabPanelId = `${instanceId}-inspector-panel`;
  const camBookmarkNameId = `${instanceId}-cam-name`;
  const camBookmarkNameErrId = `${instanceId}-cam-name-err`;
  const camBookmarkMemoId = `${instanceId}-cam-memo`;
  const camBookmarkMemoErrId = `${instanceId}-cam-memo-err`;
  const camBookmarkSearchId = `${instanceId}-cam-search`;
  const lightRigNameId = `${instanceId}-light-name`;
  const lightRigNameErrId = `${instanceId}-light-name-err`;
  const lightRigMemoId = `${instanceId}-light-memo`;
  const lightRigMemoErrId = `${instanceId}-light-memo-err`;
  const lightRigSearchId = `${instanceId}-light-search`;
  const specTextareaId = `${instanceId}-spec-textarea`;
  const specTextareaErrId = `${instanceId}-spec-textarea-err`;
  const objectNameId = `${instanceId}-obj-name`;
  const objectNameErrId = `${instanceId}-obj-name-err`;
  const text3dInputId = `${instanceId}-text3d`;
  const text3dErrId = `${instanceId}-text3d-err`;
  const ipcMeshPathId = `${instanceId}-ipc-mesh`;
  const ipcMeshPathErrId = `${instanceId}-ipc-mesh-err`;
  const ipcPngPathId = `${instanceId}-ipc-png`;
  const ipcPngPathErrId = `${instanceId}-ipc-png-err`;
  const ipcVideoPathId = `${instanceId}-ipc-video`;
  const ipcVideoPathErrId = `${instanceId}-ipc-video-err`;

  const scene = useScene3DState();
  const aovObjectProxies = useMemo(
    () =>
      scene.objects.map((o) => ({
        position: o.transform.position,
        scale: o.transform.scale,
        visible: o.visible,
        colorHex: o.material.baseColorHex,
      })),
    [scene.objects],
  );
  const gizmoMode = useScene3DGizmoMode();
  const historyStatus = useScene3DHistoryStatus();
  const [rigPresetState, setRigPresetState] = useState<Scene3DRigPresetState>(() =>
    loadScene3DRigPresetState(rigStorage),
  );
  const rigPresetStateRef = useRef<Scene3DRigPresetState>(rigPresetState);
  rigPresetStateRef.current = rigPresetState;

  const [camBookmarkName, setCamBookmarkName] = useState("");
  const [camBookmarkMemo, setCamBookmarkMemo] = useState("");
  const [camBookmarkQuery, setCamBookmarkQuery] = useState("");
  const [camFavOnly, setCamFavOnly] = useState(false);
  const [lightRigName, setLightRigName] = useState("");
  const [lightRigMemo, setLightRigMemo] = useState("");
  const [lightRigQuery, setLightRigQuery] = useState("");
  const [lightFavOnly, setLightFavOnly] = useState(false);
  const [specShareOpen, setSpecShareOpenState] = useState(defaultSpecShareOpen);
  const [specPreviewFormat, setSpecPreviewFormat] = useState<"markdown" | "csv" | "json">(
    "markdown",
  );
  const [specExchangeText, setSpecExchangeText] = useState("");
  const [rigDuplicateMode, setRigDuplicateMode] = useState<Scene3DDuplicateMode>("skip");
  const [rigFeedback, setRigFeedback] = useState<{
    tone: RigFeedbackTone;
    message: string;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<string, string>>>({});
  const [objectNameDraft, setObjectNameDraft] = useState<string | null>(null);
  const [text3dDraft, setText3dDraft] = useState<string | null>(null);

  const rigFileInputRef = useRef<HTMLInputElement | null>(null);
  const rigFileReadGenRef = useRef(0);
  const isMountedRef = useRef(true);
  const activeObjectUrlsRef = useRef<Set<string>>(new Set());
  const syncOpLocksRef = useRef<Set<string>>(new Set());
  const asyncOpLocksRef = useRef<Set<string>>(new Set());
  const focusedFieldRef = useRef<string | null>(null);
  const [focusedFieldState, setFocusedFieldState] = useState<string | null>(null);
  const fieldRevertMapRef = useRef<Map<string, () => void>>(new Map());
  const inputElRefs = useRef<Record<string, HTMLInputElement | HTMLTextAreaElement | null>>({});
  const focusStartValuesRef = useRef<Record<string, string>>({});
  const revertingTextFieldRef = useRef<Record<string, boolean>>({});

  const [activeGizmoAxis, setActiveGizmoAxis] = useState<Scene3DGizmoAxis | null>(null);
  const [hoveredGizmoAxis, setHoveredGizmoAxis] = useState<Scene3DGizmoAxis | null>(null);
  const lastRenderPlanRef = useRef<Scene3DRenderPlan | null>(null);
  const [inspectorTab, setInspectorTab] = useState<Scene3DInspectorTabId>(initialInspectorTab);
  const inspectorScrollRef = useRef<HTMLDivElement | null>(null);
  const tabButtonRefs = useRef<Partial<Record<Scene3DInspectorTabId, HTMLButtonElement | null>>>(
    {},
  );
  const [exportDrawerOpen, setExportDrawerOpenState] = useState<boolean>(initialExportDrawerOpen);
  const [drawerOrder, setDrawerOrder] = useState<Array<"export" | "spec">>(() => {
    const initial: Array<"export" | "spec"> = [];
    if (defaultSpecShareOpen) initial.push("spec");
    if (initialExportDrawerOpen) initial.push("export");
    return initial;
  });

  const setExportDrawerOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setExportDrawerOpenState((prev) => {
      const resolved = typeof next === "function" ? next(prev) : next;
      if (resolved === prev) return prev;
      setDrawerOrder((order) => {
        const filtered = order.filter((item) => item !== "export");
        return resolved ? [...filtered, "export"] : filtered;
      });
      return resolved;
    });
  }, []);

  const setSpecShareOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setSpecShareOpenState((prev) => {
      const resolved = typeof next === "function" ? next(prev) : next;
      if (resolved === prev) return prev;
      setDrawerOrder((order) => {
        const filtered = order.filter((item) => item !== "spec");
        return resolved ? [...filtered, "spec"] : filtered;
      });
      return resolved;
    });
  }, []);

  const setFieldError = useCallback((key: string, message: string | null) => {
    setFieldErrors((prev) => {
      if (message === null) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === message) return prev;
      return { ...prev, [key]: message };
    });
  }, []);

  const registerFieldFocus = useCallback((fieldId: string, onRevert: () => void) => {
    fieldRevertMapRef.current.set(fieldId, onRevert);
    focusedFieldRef.current = fieldId;
    setFocusedFieldState(fieldId);
  }, []);

  const unregisterFieldFocus = useCallback((fieldId: string) => {
    fieldRevertMapRef.current.delete(fieldId);
    if (focusedFieldRef.current === fieldId) {
      focusedFieldRef.current = null;
      setFocusedFieldState(null);
    }
  }, []);

  // 毎レンダー更新の復帰関数（stale closure 防止・フォーカス開始時有効値へ復帰）
  const revertControlledField = (
    fieldId: string,
    fieldKey: string,
    setVal: (val: string) => void,
    fallbackVal: string,
  ) => {
    revertingTextFieldRef.current[fieldKey] = true;
    const restored = focusStartValuesRef.current[fieldKey] ?? fallbackVal;
    setVal(restored);
    setFieldError(fieldKey, null);
    inputElRefs.current[fieldKey]?.blur();
    delete focusStartValuesRef.current[fieldKey];
    revertingTextFieldRef.current[fieldKey] = false;
    void fieldId;
  };

  const latestRevertFnsRef = useRef<Record<string, () => void>>({});
  latestRevertFnsRef.current = {
    [camBookmarkNameId]: () =>
      revertControlledField(camBookmarkNameId, "camBookmarkName", setCamBookmarkName, ""),
    [camBookmarkMemoId]: () =>
      revertControlledField(camBookmarkMemoId, "camBookmarkMemo", setCamBookmarkMemo, ""),
    [camBookmarkSearchId]: () =>
      revertControlledField(camBookmarkSearchId, "camBookmarkQuery", setCamBookmarkQuery, ""),
    [lightRigNameId]: () =>
      revertControlledField(lightRigNameId, "lightRigName", setLightRigName, ""),
    [lightRigMemoId]: () =>
      revertControlledField(lightRigMemoId, "lightRigMemo", setLightRigMemo, ""),
    [lightRigSearchId]: () =>
      revertControlledField(lightRigSearchId, "lightRigQuery", setLightRigQuery, ""),
    [specTextareaId]: () =>
      revertControlledField(specTextareaId, "specExchangeText", setSpecExchangeText, ""),
    [objectNameId]: () => {
      revertingTextFieldRef.current.objectName = true;
      setObjectNameDraft(null);
      setFieldError("objectName", null);
      inputElRefs.current.objectName?.blur();
      revertingTextFieldRef.current.objectName = false;
    },
    [text3dInputId]: () => {
      revertingTextFieldRef.current.text3d = true;
      setText3dDraft(null);
      setFieldError("text3d", null);
      inputElRefs.current.text3d?.blur();
      revertingTextFieldRef.current.text3d = false;
    },
    [ipcMeshPathId]: () =>
      revertControlledField(ipcMeshPathId, "ipcMeshPath", setIpcMeshPath, defaultMeshInspectPath),
    [ipcPngPathId]: () =>
      revertControlledField(
        ipcPngPathId,
        "ipcPngOutputPath",
        setIpcPngOutputPath,
        defaultPngOutputPath,
      ),
    [ipcVideoPathId]: () =>
      revertControlledField(
        ipcVideoPathId,
        "ipcVideoOutputPath",
        setIpcVideoOutputPath,
        defaultVideoOutputPath,
      ),
  };

  const runWithSyncOpLock = useCallback((op: string, targetId: string, fn: () => void): boolean => {
    const key = `${op}::${targetId || "__global__"}`;
    if (syncOpLocksRef.current.has(key)) return false;
    syncOpLocksRef.current.add(key);
    try {
      fn();
      return true;
    } finally {
      queueMicrotask(() => {
        syncOpLocksRef.current.delete(key);
      });
    }
  }, []);

  const runWithAsyncOpLock = useCallback(
    async <T,>(op: string, targetId: string, fn: () => Promise<T>): Promise<T | undefined> => {
      const key = `${op}::${targetId || "__global__"}`;
      if (asyncOpLocksRef.current.has(key)) return undefined;
      asyncOpLocksRef.current.add(key);
      try {
        return await fn();
      } finally {
        asyncOpLocksRef.current.delete(key);
      }
    },
    [],
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      rigFileReadGenRef.current += 1;
      for (const url of activeObjectUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // 既に解放済み
        }
      }
      activeObjectUrlsRef.current.clear();
    };
  }, []);
  const [cameraPreset, setCameraPreset] = useState<Scene3DCameraPreset>("perspective");
  const [ipcMeshPath, setIpcMeshPath] = useState<string>(defaultMeshInspectPath);
  const [ipcPngOutputPath, setIpcPngOutputPath] = useState<string>(defaultPngOutputPath);
  const [ipcVideoOutputPath, setIpcVideoOutputPath] = useState<string>(defaultVideoOutputPath);
  const [ipcResolutionId, setIpcResolutionId] = useState<Scene3DExportResolutionId>("1280x720");
  const [ipcVideoFps, setIpcVideoFps] = useState<number>(30);
  const [ipcBusyAction, setIpcBusyAction] = useState<"inspect" | "png" | "mp4" | null>(null);
  const [ipcResultSummary, setIpcResultSummary] = useState<string | null>(null);
  const [ipcError, setIpcError] = useState<string | null>(null);
  const [lastFourViewSheet, setLastFourViewSheet] = useState<{
    dataUrl: string;
    fileName: string;
    width: number;
    height: number;
    shadingLabel: string;
  } | null>(null);
  const [renderStats, setRenderStats] = useState<Scene3DRenderStats>({
    totalTriangles: 0,
    drawnTriangles: 0,
    culledTriangles: 0,
    visibleObjects: 0,
    averageLuminance: 0,
  });

  const resolvedIpcBridge = useMemo(() => ipcBridge ?? getDefaultAudio3dIpcBridge(), [ipcBridge]);
  const activeExportResolution = useMemo(
    () =>
      SCENE3D_EXPORT_RESOLUTIONS.find((item) => item.id === ipcResolutionId) ??
      SCENE3D_EXPORT_RESOLUTIONS[0],
    [ipcResolutionId],
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportBoxRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [bgImage, setBgImage] = useState<HTMLImageElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 720,
    height: 440,
  });

  const dragModeRef = useRef<
    | {
        mode: "orbit" | "pan";
        pointerId: number;
        downX: number;
        downY: number;
        lastX: number;
        lastY: number;
        moved: boolean;
        startCamera: {
          yawDeg: number;
          pitchDeg: number;
          distance: number;
          fovDeg: number;
          target: { x: number; y: number; z: number };
        };
      }
    | {
        mode: "gizmo";
        pointerId: number;
        objectId: string;
        gizmoMode: Scene3DGizmoMode;
        axis: Scene3DGizmoAxis;
        handle: TransformGizmoHandle2D;
        startX: number;
        startY: number;
        startTransform: Scene3DObject["transform"];
      }
    | null
  >(null);
  const dragAbortCleanupRef = useRef<(() => void) | null>(null);

  const effectiveBgUrl = scene.backgroundImageUrl ?? backgroundImageUrl;
  const evaluatedFrame = useMemo(() => evaluateScene3DAtTime(scene), [scene]);

  const selectedObject = useMemo(
    () => scene.objects.find((obj) => obj.id === scene.selectedObjectId) ?? null,
    [scene.objects, scene.selectedObjectId],
  );
  const primaryInspectObject = useMemo(() => resolvePrimaryScene3DObject(scene), [scene]);
  const meshDiagnostics = useMemo(
    () =>
      primaryInspectObject
        ? computeMeshDiagnostics(primaryInspectObject.mesh, primaryInspectObject.transform.scale)
        : computeMeshDiagnostics({ name: "空シーン", vertices: [], triangles: [] }),
    [primaryInspectObject],
  );
  const activeShadingSpec = useMemo(
    () => getLookDevShadingModeSpec(scene.shadingMode),
    [scene.shadingMode],
  );
  const activeLightingRig = useMemo(
    () => getStudioLightingRig(scene.lightingRigId),
    [scene.lightingRigId],
  );
  const activeMotionPreset = useMemo(
    () =>
      CAMERA_MOTION_PRESETS.find((preset) => preset.id === scene.cameraMotion.presetId) ??
      CAMERA_MOTION_PRESETS[0],
    [scene.cameraMotion.presetId],
  );
  const activeBackdropPreset = useMemo(
    () => getScene3DBackdropPreset(scene.environment.backdropId),
    [scene.environment.backdropId],
  );
  const activeStudioEnvPreset = useMemo(
    () => getStudioEnvPreset(scene.environment.environmentPreset),
    [scene.environment.environmentPreset],
  );

  const rigFavSet = useMemo(
    () => new Set(rigPresetState.favoriteIds),
    [rigPresetState.favoriteIds],
  );
  const camFavCount = useMemo(
    () => countActiveFavoritesForIds(rigPresetState.cameraBookmarks, rigPresetState.favoriteIds),
    [rigPresetState.cameraBookmarks, rigPresetState.favoriteIds],
  );
  const lightFavCount = useMemo(
    () => countActiveFavoritesForIds(rigPresetState.customLightingRigs, rigPresetState.favoriteIds),
    [rigPresetState.customLightingRigs, rigPresetState.favoriteIds],
  );
  const visibleCameraBookmarks = useMemo(
    () => filterAndSortCameraBookmarks(rigPresetState, camBookmarkQuery, camFavOnly),
    [rigPresetState, camBookmarkQuery, camFavOnly],
  );
  const visibleCustomLightingRigs = useMemo(
    () => filterAndSortCustomLightingRigs(rigPresetState, lightRigQuery, lightFavOnly),
    [rigPresetState, lightRigQuery, lightFavOnly],
  );

  useEffect(() => {
    if (rigStorage !== undefined) {
      setRigPresetState(loadScene3DRigPresetState(rigStorage));
    }
  }, [rigStorage]);

  // 対象切替時は前対象の不正下書き・エラー・一時通知を初期化（同一対象の外部更新時は下書きを保護）
  const prevSelectedObjectIdRef = useRef<string | null>(scene.selectedObjectId);
  useEffect(() => {
    if (prevSelectedObjectIdRef.current !== scene.selectedObjectId) {
      prevSelectedObjectIdRef.current = scene.selectedObjectId;
      setObjectNameDraft(null);
      setText3dDraft(null);
      setRigFeedback(null);
      setFieldErrors((prev) => {
        if (!prev.objectName && !prev.text3d) return prev;
        const next = { ...prev };
        delete next.objectName;
        delete next.text3d;
        return next;
      });
    }
  }, [scene.selectedObjectId]);

  const persistRigState = (next: Scene3DRigPresetState): boolean => {
    const prev = rigPresetStateRef.current;
    if (rigStorage === null) {
      rigPresetStateRef.current = next;
      setRigPresetState(next);
      return true;
    }

    const target = rigStorage === undefined ? resolveDefaultLocalStorage() : rigStorage;
    if (!target) {
      rigPresetStateRef.current = next;
      setRigPresetState(next);
      return true;
    }

    let snapshot: { cameras: string | null; rigs: string | null; favs: string | null };
    try {
      snapshot = readRigStorageSnapshot(target);
    } catch {
      setRigFeedback({
        tone: "error",
        message: "保存領域の読み取りに失敗したため変更を取り消しました",
      });
      return false;
    }

    let writeFailed = false;
    const guardedTarget: Storage = {
      get length() {
        return target.length;
      },
      clear() {
        target.clear();
      },
      getItem(key: string) {
        return target.getItem(key);
      },
      key(index: number) {
        return target.key(index);
      },
      removeItem(key: string) {
        try {
          target.removeItem(key);
        } catch (err) {
          writeFailed = true;
          throw err;
        }
      },
      setItem(key: string, value: string) {
        try {
          target.setItem(key, value);
        } catch (err) {
          writeFailed = true;
          throw err;
        }
      },
    };

    try {
      saveScene3DRigPresetState(next, guardedTarget);
      const savedCameras = target.getItem(SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY);
      const savedRigs = target.getItem(SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY);
      const savedFavs = target.getItem(SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY);
      const expectedCameras = JSON.stringify(next.cameraBookmarks);
      const expectedRigs = JSON.stringify(next.customLightingRigs);
      const expectedFavs = JSON.stringify(normalizeFavListForCompare(next, next.favoriteIds));

      if (
        writeFailed ||
        savedCameras !== expectedCameras ||
        savedRigs !== expectedRigs ||
        savedFavs !== expectedFavs
      ) {
        restoreRigStorageSnapshot(target, snapshot);
        rigPresetStateRef.current = prev;
        setRigPresetState(prev);
        setRigFeedback({
          tone: "error",
          message: "保存領域への書き込み確認に失敗したため、直前の状態へ戻しました",
        });
        return false;
      }

      rigPresetStateRef.current = next;
      setRigPresetState(next);
      return true;
    } catch {
      restoreRigStorageSnapshot(target, snapshot);
      rigPresetStateRef.current = prev;
      setRigPresetState(prev);
      setRigFeedback({
        tone: "error",
        message: "保存領域への書き込みに失敗したため、直前の状態へ戻しました",
      });
      return false;
    }
  };

  const downloadTextFile = (
    content: string,
    filename: string,
    mime: string,
  ): { ok: true } | { ok: false; error: string } => {
    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([content], { type: mime });
      url = URL.createObjectURL(blob);
      activeObjectUrlsRef.current.add(url);
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      return { ok: true };
    } catch {
      return { ok: false, error: `「${filename}」の保存ダウンロードに失敗しました` };
    } finally {
      if (anchor?.parentNode) {
        try {
          anchor.parentNode.removeChild(anchor);
        } catch {
          // 既に切断済み
        }
      }
      if (url) {
        activeObjectUrlsRef.current.delete(url);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // 既に解放済み
        }
      }
    }
  };

  const copyTextSafely = async (
    content: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        return {
          ok: false,
          error: "クリップボードが利用できないため、出力テキスト欄から手動でコピーしてください",
        };
      }
      await navigator.clipboard.writeText(content);
      return { ok: true };
    } catch {
      return {
        ok: false,
        error: "クリップボードへのコピーに失敗しました（権限またはブラウザ制限を確認してください）",
      };
    }
  };

  const handleSaveCameraBookmark = () => {
    runWithSyncOpLock("save-camera-bookmark", "camera", () => {
      const nameRes = validateTextField(camBookmarkName, {
        label: "カメラ構図名",
        maxLen: MAX_CAM_LIGHT_NAME_LEN,
        required: true,
      });
      if (!nameRes.ok) {
        setFieldError("camBookmarkName", nameRes.error);
        setRigFeedback({ tone: "error", message: nameRes.error });
        return;
      }
      const memoRes = validateTextField(camBookmarkMemo, {
        label: "カメラ構図メモ",
        maxLen: MAX_CAM_LIGHT_MEMO_LEN,
      });
      if (!memoRes.ok) {
        setFieldError("camBookmarkName", null);
        setFieldError("camBookmarkMemo", memoRes.error);
        setRigFeedback({ tone: "error", message: memoRes.error });
        return;
      }
      setFieldError("camBookmarkName", null);
      setFieldError("camBookmarkMemo", null);

      const result = saveCameraBookmark(rigPresetStateRef.current, {
        name: nameRes.value,
        memo: memoRes.value,
        camera: scene.camera,
        dof: scene.dof,
      });
      if (!result.ok) {
        setFieldError("camBookmarkName", result.error);
        setRigFeedback({ tone: "error", message: result.error });
        return;
      }
      if (!persistRigState(result.state)) return;
      setCamBookmarkName("");
      setCamBookmarkMemo("");
      setRigFeedback({
        tone: "ok",
        message: `カメラ構図「${result.bookmark.name}」を保存しました`,
      });
    });
  };

  const handleApplyCameraBookmark = (bookmark: Scene3DCameraBookmark) => {
    runWithSyncOpLock("apply-camera-bookmark", bookmark.id, () => {
      const prevScene = getScene3DState();
      try {
        scene3dActions.applyCameraBookmarkSnapshot(bookmark.name, bookmark.camera, bookmark.dof);
        setRigFeedback({ tone: "ok", message: `カメラ構図「${bookmark.name}」へ切り替えました` });
      } catch {
        try {
          scene3dActions.updateCamera(prevScene.camera);
          scene3dActions.updateDof(prevScene.dof);
        } catch {
          // 補償失敗を隠さず警告表示する
        }
        setRigFeedback({
          tone: "error",
          message: `カメラ構図「${bookmark.name}」の適用に失敗したため直前の状態へ戻しました`,
        });
      }
    });
  };

  const handleDeleteCameraBookmark = (bookmark: Scene3DCameraBookmark) => {
    runWithSyncOpLock("delete-camera-bookmark", bookmark.id, () => {
      if (!persistRigState(deleteCameraBookmark(rigPresetStateRef.current, bookmark.id))) return;
      setRigFeedback({ tone: "warn", message: `カメラ構図「${bookmark.name}」を削除しました` });
    });
  };

  const handleSaveCustomLightingRig = () => {
    runWithSyncOpLock("save-lighting-rig", "lighting", () => {
      const nameRes = validateTextField(lightRigName, {
        label: "照明リグ名",
        maxLen: MAX_CAM_LIGHT_NAME_LEN,
        required: true,
      });
      if (!nameRes.ok) {
        setFieldError("lightRigName", nameRes.error);
        setRigFeedback({ tone: "error", message: nameRes.error });
        return;
      }
      const memoRes = validateTextField(lightRigMemo, {
        label: "照明リグメモ",
        maxLen: MAX_CAM_LIGHT_MEMO_LEN,
      });
      if (!memoRes.ok) {
        setFieldError("lightRigName", null);
        setFieldError("lightRigMemo", memoRes.error);
        setRigFeedback({ tone: "error", message: memoRes.error });
        return;
      }
      setFieldError("lightRigName", null);
      setFieldError("lightRigMemo", null);

      const result = saveCustomLightingRig(rigPresetStateRef.current, {
        name: nameRes.value,
        memo: memoRes.value,
        baseRigId: scene.lightingRigId,
        useCustomLighting: scene.useCustomLighting,
        lighting: scene.lighting,
        environment: scene.environment,
      });
      if (!result.ok) {
        setFieldError("lightRigName", result.error);
        setRigFeedback({ tone: "error", message: result.error });
        return;
      }
      if (!persistRigState(result.state)) return;
      setLightRigName("");
      setLightRigMemo("");
      setRigFeedback({ tone: "ok", message: `照明リグ「${result.rig.name}」を保存しました` });
    });
  };

  const handleApplyCustomLightingRig = (rig: Scene3DCustomLightingRig) => {
    runWithSyncOpLock("apply-lighting-rig", rig.id, () => {
      const prevScene = getScene3DState();
      try {
        scene3dActions.applyCustomLightingRigSnapshot(
          rig.name,
          rig.baseRigId,
          rig.useCustomLighting,
          rig.lighting,
          rig.environment,
        );
        setRigFeedback({ tone: "ok", message: `照明リグ「${rig.name}」を適用しました` });
      } catch {
        try {
          scene3dActions.applyCustomLightingRigSnapshot(
            "直前の照明",
            prevScene.lightingRigId,
            prevScene.useCustomLighting,
            prevScene.lighting,
            prevScene.environment,
          );
        } catch {
          // 補償失敗を隠さず警告表示する
        }
        setRigFeedback({
          tone: "error",
          message: `照明リグ「${rig.name}」の適用に失敗したため直前の状態へ戻しました`,
        });
      }
    });
  };

  const handleDeleteCustomLightingRig = (rig: Scene3DCustomLightingRig) => {
    runWithSyncOpLock("delete-lighting-rig", rig.id, () => {
      if (!persistRigState(deleteCustomLightingRig(rigPresetStateRef.current, rig.id))) return;
      setRigFeedback({ tone: "warn", message: `照明リグ「${rig.name}」を削除しました` });
    });
  };

  const handleToggleRigFavorite = (id: string) => {
    runWithSyncOpLock("toggle-rig-favorite", id, () => {
      persistRigState(toggleScene3DRigFavorite(rigPresetStateRef.current, id));
    });
  };

  const handleGenerateSpecMarkdown = async (download: boolean) => {
    await runWithAsyncOpLock(download ? "download-spec-md" : "copy-spec-md", "spec", async () => {
      try {
        const md = buildScene3DSpecMarkdown(
          scene,
          rigPresetStateRef.current.cameraBookmarks,
          rigPresetStateRef.current.customLightingRigs,
        );
        setFieldError("specExchangeText", null);
        setSpecPreviewFormat("markdown");
        setSpecExchangeText(md);
        setSpecShareOpen(true);
        if (download) {
          const dl = downloadTextFile(md, "scene3d-spec.md", "text/markdown;charset=utf-8");
          if (!dl.ok) {
            setRigFeedback({ tone: "error", message: dl.error });
            return;
          }
          setRigFeedback({ tone: "ok", message: "3D シーン構成仕様書（Markdown）を保存しました" });
        } else {
          const cp = await copyTextSafely(md);
          if (!cp.ok) {
            setRigFeedback({ tone: "error", message: cp.error });
            return;
          }
          setRigFeedback({
            tone: "ok",
            message: "3D シーン構成仕様書（Markdown）をコピーしました",
          });
        }
      } catch {
        setRigFeedback({
          tone: "error",
          message: "構成仕様書（Markdown）の生成に失敗しました",
        });
      }
    });
  };

  const handleGenerateSpecCsv = async (download: boolean) => {
    await runWithAsyncOpLock(download ? "download-spec-csv" : "copy-spec-csv", "spec", async () => {
      try {
        const csv = buildScene3DSpecCsv(
          scene,
          rigPresetStateRef.current.cameraBookmarks,
          rigPresetStateRef.current.customLightingRigs,
        );
        setFieldError("specExchangeText", null);
        setSpecPreviewFormat("csv");
        setSpecExchangeText(csv);
        setSpecShareOpen(true);
        if (download) {
          const dl = downloadTextFile(csv, "scene3d-spec.csv", "text/csv;charset=utf-8");
          if (!dl.ok) {
            setRigFeedback({ tone: "error", message: dl.error });
            return;
          }
          setRigFeedback({
            tone: "ok",
            message: "3D シーン構成仕様書（BOM付CSV）を保存しました",
          });
        } else {
          const cp = await copyTextSafely(csv);
          if (!cp.ok) {
            setRigFeedback({ tone: "error", message: cp.error });
            return;
          }
          setRigFeedback({
            tone: "ok",
            message: "3D シーン構成仕様書（BOM付CSV）をコピーしました",
          });
        }
      } catch {
        setRigFeedback({ tone: "error", message: "構成仕様書（CSV）の生成に失敗しました" });
      }
    });
  };

  const handleExportRigPackJson = async (download: boolean) => {
    await runWithAsyncOpLock(
      download ? "download-rig-json" : "copy-rig-json",
      "rig-pack",
      async () => {
        try {
          const result = exportScene3DRigPackJson(rigPresetStateRef.current);
          if (!result.ok) {
            setRigFeedback({ tone: "warn", message: result.error });
            return;
          }
          setFieldError("specExchangeText", null);
          setSpecPreviewFormat("json");
          setSpecExchangeText(result.json);
          setSpecShareOpen(true);
          if (download) {
            const dl = downloadTextFile(
              result.json,
              "scene3d-rig-pack.json",
              "application/json;charset=utf-8",
            );
            if (!dl.ok) {
              setRigFeedback({ tone: "error", message: dl.error });
              return;
            }
            setRigFeedback({
              tone: "ok",
              message: `共有パック（構図 ${result.cameraCount} / 照明 ${result.lightingCount}）を保存しました`,
            });
          } else {
            const cp = await copyTextSafely(result.json);
            if (!cp.ok) {
              setRigFeedback({ tone: "error", message: cp.error });
              return;
            }
            setRigFeedback({
              tone: "ok",
              message: `共有パック（構図 ${result.cameraCount} / 照明 ${result.lightingCount}）をコピーしました`,
            });
          }
        } catch {
          setRigFeedback({ tone: "error", message: "共有パック JSON の生成に失敗しました" });
        }
      },
    );
  };

  const handleImportRigPackText = (raw: string, fromFile = false): boolean => {
    let succeeded = false;
    runWithSyncOpLock("import-rig-json", "rig-pack", () => {
      const safety = validateRigPackJsonSafety(raw);
      if (!safety.ok) {
        setFieldError("specExchangeText", safety.error);
        setRigFeedback({ tone: "error", message: safety.error });
        return;
      }

      const result = importScene3DRigPackJson(rigPresetStateRef.current, raw, rigDuplicateMode);
      if (!result.ok) {
        const msg = result.error ?? "取り込みに失敗しました";
        setFieldError("specExchangeText", msg);
        setRigFeedback({ tone: "error", message: msg });
        return;
      }

      const effectiveCount =
        result.cameraAdded +
        result.cameraOverwritten +
        result.cameraSkipped +
        result.lightingAdded +
        result.lightingOverwritten +
        result.lightingSkipped;
      if (effectiveCount === 0) {
        const msg =
          result.rejected > 0
            ? `取り込める有効なデータがありませんでした（形式不正等により除外 ${result.rejected}件）`
            : "取り込むカメラ構図または照明リグが 0 件です";
        setFieldError("specExchangeText", msg);
        setRigFeedback({ tone: "error", message: msg });
        return;
      }

      if (!persistRigState(result.state)) {
        return;
      }

      setFieldError("specExchangeText", null);
      if (fromFile) {
        setSpecPreviewFormat("json");
        setSpecExchangeText(raw);
      }
      const hasWarning =
        result.rejected > 0 || result.cameraSkipped > 0 || result.lightingSkipped > 0;
      setRigFeedback({
        tone: hasWarning ? "warn" : "ok",
        message: formatRigImportSummary(result),
      });
      succeeded = true;
    });
    return succeeded;
  };

  const handleImportRigPackFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    // 進行中の古い非同期読込が新エラーや下書きを上書きしないよう先に世代番号を進める
    const gen = rigFileReadGenRef.current + 1;
    rigFileReadGenRef.current = gen;

    if (file.size > MAX_RIG_PACK_UTF8_BYTES) {
      const msg = `ファイルサイズが上限（1 MiB / ${MAX_RIG_PACK_UTF8_BYTES.toLocaleString("ja-JP")} bytes）を超えています（現在 ${file.size.toLocaleString("ja-JP")} bytes）`;
      setFieldError("specExchangeText", msg);
      setRigFeedback({ tone: "error", message: msg });
      return;
    }

    try {
      const content = await file.text();
      if (!isMountedRef.current || rigFileReadGenRef.current !== gen) return;
      handleImportRigPackText(content, true);
    } catch {
      if (!isMountedRef.current || rigFileReadGenRef.current !== gen) return;
      const msg = "ファイルの読み込みに失敗しました";
      setFieldError("specExchangeText", msg);
      setRigFeedback({ tone: "error", message: msg });
    }
  };
  const resolvedDofFocusDistance = useMemo(
    () => resolveScene3DDofFocusDistance(scene.dof, evaluatedFrame.camera),
    [scene.dof, evaluatedFrame.camera],
  );
  const activeTextExtrusion = useMemo(() => {
    if (selectedObject?.kind === "text3d") {
      return normalizeText3DExtrusionStyle({
        extrudeDepth: selectedObject.extrudeDepth,
        sideShade: selectedObject.sideShade,
        rimGlow: selectedObject.rimGlow,
      });
    }
    return normalizeText3DExtrusionStyle(scene.defaultTextExtrusion);
  }, [selectedObject, scene.defaultTextExtrusion]);

  // 背景合成プレビュー用の画像ロード
  useEffect(() => {
    if (!effectiveBgUrl || typeof Image === "undefined") {
      setBgImage(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (!cancelled) {
        setBgImage(img);
      }
    };
    img.onerror = () => {
      if (!cancelled) {
        setBgImage(null);
      }
    };
    img.src = effectiveBgUrl;
    return () => {
      cancelled = true;
    };
  }, [effectiveBgUrl]);

  const handleSelectInspectorTab = (nextTab: Scene3DInspectorTabId) => {
    if (nextTab !== inspectorTab) {
      setRigFeedback(null);
      setFieldErrors({});
      setObjectNameDraft(null);
      setText3dDraft(null);
      setInspectorTab(nextTab);
    }
    if (inspectorScrollRef.current) {
      inspectorScrollRef.current.scrollTop = 0;
    }
  };

  // タブ切替時にインスペクタのスクロール位置を必ず先頭へ戻す
  useEffect(() => {
    if (inspectorTab && inspectorScrollRef.current) {
      inspectorScrollRef.current.scrollTop = 0;
    }
  }, [inspectorTab]);

  // Escape 優先順（① ドラッグ取消 → ② 編集中入力欄の下書き復帰 → ③ 可視ドロワー LIFO 1 枚閉鎖）
  const executeTopEscapeRef = useRef<() => boolean>(() => false);
  executeTopEscapeRef.current = () => {
    if (dragModeRef.current) {
      cancelViewportDragRef.current();
      return true;
    }
    const focusedId = focusedFieldRef.current;
    if (focusedId) {
      const revertFn =
        latestRevertFnsRef.current[focusedId] ?? fieldRevertMapRef.current.get(focusedId);
      if (revertFn) {
        revertFn();
        return true;
      }
    }
    for (let i = drawerOrder.length - 1; i >= 0; i -= 1) {
      const candidate = drawerOrder[i];
      if (candidate === "export" && exportDrawerOpen) {
        setExportDrawerOpen(false);
        return true;
      }
      if (candidate === "spec" && specShareOpen) {
        setSpecShareOpen(false);
        return true;
      }
    }
    if (exportDrawerOpen) {
      setExportDrawerOpen(false);
      return true;
    }
    if (specShareOpen) {
      setSpecShareOpen(false);
      return true;
    }
    return false;
  };

  const hasEscapeTarget = Boolean(focusedFieldState || exportDrawerOpen || specShareOpen);
  useEffect(() => {
    if (!hasEscapeTarget) return;
    const unregister = registerModalEscapeHandler(() => {
      executeTopEscapeRef.current();
    });
    const onCaptureEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key !== "Escape") return;
      if (isImeComposingKeyEvent(event)) return;
      if (
        typeof HTMLElement !== "undefined" &&
        event.target instanceof HTMLElement &&
        event.target.tagName === "SELECT"
      ) {
        return;
      }
      if (executeTopEscapeRef.current()) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", onCaptureEscape, true);
    }
    return () => {
      unregister();
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", onCaptureEscape, true);
      }
    };
  }, [hasEscapeTarget]);

  // ビューポートのサイズ追従
  useEffect(() => {
    const el = viewportBoxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const w = Math.max(320, Math.round(rect.width));
      const h = Math.max(240, Math.round(rect.height));
      setViewportSize((prev) =>
        prev.width === w && prev.height === h ? prev : { width: w, height: h },
      );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // キーフレーム再生ループ
  useEffect(() => {
    if (!scene.isPlaying || typeof requestAnimationFrame === "undefined") return;
    let rafId = 0;
    let prevTs = performance.now();

    const tick = (now: number) => {
      const delta = Math.max(0, Math.min(100, now - prevTs));
      prevTs = now;
      const latestState = getScene3DState();
      if (!latestState.isPlaying) {
        return;
      }
      const nextTime = latestState.currentTimeMs + delta;
      if (nextTime >= latestState.timelineDurationMs) {
        if (latestState.loopPlayback) {
          scene3dActions.setCurrentTimeMs(0);
        } else {
          scene3dActions.setCurrentTimeMs(latestState.timelineDurationMs);
          scene3dActions.setPlaying(false);
          return;
        }
      } else {
        scene3dActions.setCurrentTimeMs(nextTime);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [scene.isPlaying]);

  // 3D スタジオ専用キーボードショートカット（Space: 再生/停止、R: カメラ視点リセット）
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      handleScene3DStudioKeyDown(event);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // 3D Canvas 2D リアルタイム描画
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const targetW = Math.round(viewportSize.width * dpr);
    const targetH = Math.round(viewportSize.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    const plan = renderScene3DToCanvas(ctx, {
      width: viewportSize.width,
      height: viewportSize.height,
      camera: evaluatedFrame.camera,
      lighting: evaluatedFrame.lighting,
      lightingRigId: evaluatedFrame.lightingRigId,
      objects: evaluatedFrame.renderObjects,
      environment: scene.environment,
      dof: scene.dof,
      renderTarget: "viewport",
      showGrid: scene.showGrid,
      showGizmo: scene.showGizmo,
      gizmoMode,
      activeGizmoAxis: activeGizmoAxis ?? hoveredGizmoAxis,
      showWireframeOverlay: scene.showWireframe,
      shadingMode: scene.shadingMode,
      background: {
        mode: scene.backgroundMode,
        imageSource: bgImage,
      },
    });
    ctx.restore();
    lastRenderPlanRef.current = plan;
    setRenderStats(plan.stats);
  }, [
    evaluatedFrame,
    viewportSize,
    scene.environment,
    scene.dof,
    scene.showGrid,
    scene.showGizmo,
    gizmoMode,
    activeGizmoAxis,
    hoveredGizmoAxis,
    scene.showWireframe,
    scene.shadingMode,
    scene.backgroundMode,
    bgImage,
  ]);

  const getLocalCanvasPoint = (
    e: ReactPointerEvent<HTMLCanvasElement>,
  ): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const clearViewportDragAbortListeners = () => {
    const cleanup = dragAbortCleanupRef.current;
    dragAbortCleanupRef.current = null;
    cleanup?.();
  };

  const cancelViewportDrag = () => {
    const active = dragModeRef.current;
    if (!active) return;
    dragModeRef.current = null;
    clearViewportDragAbortListeners();
    releasePointerCaptureSafely(canvasRef.current, active.pointerId);
    if (active.mode === "gizmo") {
      setActiveGizmoAxis(null);
      scene3dActions.cancelHistoryTransaction();
      return;
    }
    if (active.moved) {
      scene3dActions.updateCamera({
        yawDeg: active.startCamera.yawDeg,
        pitchDeg: active.startCamera.pitchDeg,
        distance: active.startCamera.distance,
        fovDeg: active.startCamera.fovDeg,
        target: { ...active.startCamera.target },
      });
    }
  };
  const cancelViewportDragRef = useRef(cancelViewportDrag);
  cancelViewportDragRef.current = cancelViewportDrag;

  useEffect(() => () => cancelViewportDragRef.current(), []);

  const handleViewportPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragModeRef.current) return;
    if (scene.isPlaying) {
      scene3dActions.setPlaying(false);
    }
    const local = getLocalCanvasPoint(e);
    const plan = lastRenderPlanRef.current;

    if (e.button === 0 && !e.shiftKey && plan?.transformGizmo) {
      const hitAxis = hitTestScene3DGizmo(plan, local.x, local.y, 16);
      if (hitAxis) {
        const targetObj = scene.objects.find((o) => o.id === plan.transformGizmo?.objectId);
        const handle = plan.transformGizmo.handles.find((h) => h.axis === hitAxis);
        if (targetObj && handle) {
          if (targetObj.locked) {
            setActiveGizmoAxis(null);
            scene3dActions.selectObject(targetObj.id);
            return;
          }
          trySetPointerCapture(e.currentTarget, e.pointerId);
          scene3dActions.beginHistoryTransaction(
            gizmoMode === "translate"
              ? `${targetObj.name} を移動`
              : gizmoMode === "rotate"
                ? `${targetObj.name} を回転`
                : `${targetObj.name} を拡縮`,
          );
          setActiveGizmoAxis(hitAxis);
          dragModeRef.current = {
            mode: "gizmo",
            pointerId: e.pointerId,
            objectId: targetObj.id,
            gizmoMode,
            axis: hitAxis,
            handle,
            startX: e.clientX,
            startY: e.clientY,
            startTransform: {
              position: { ...targetObj.transform.position },
              rotationDeg: { ...targetObj.transform.rotationDeg },
              scale: { ...targetObj.transform.scale },
            },
          };
          dragAbortCleanupRef.current = attachActiveDragAbortListeners({
            onCancel: () => cancelViewportDragRef.current(),
          });
          return;
        }
      }
    }

    trySetPointerCapture(e.currentTarget, e.pointerId);
    const isPan = e.shiftKey || e.button === 1 || e.button === 2;
    const latestCamera = getScene3DState().camera;
    dragModeRef.current = {
      mode: isPan ? "pan" : "orbit",
      pointerId: e.pointerId,
      downX: e.clientX,
      downY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
      startCamera: {
        yawDeg: latestCamera.yawDeg,
        pitchDeg: latestCamera.pitchDeg,
        distance: latestCamera.distance,
        fovDeg: latestCamera.fovDeg,
        target: { ...latestCamera.target },
      },
    };
    dragAbortCleanupRef.current = attachActiveDragAbortListeners({
      onCancel: () => cancelViewportDragRef.current(),
    });
  };

  const handleViewportPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = dragModeRef.current;
    if (!active) {
      const local = getLocalCanvasPoint(e);
      const hovered = hitTestScene3DGizmo(lastRenderPlanRef.current, local.x, local.y, 16);
      if (hovered !== hoveredGizmoAxis) {
        setHoveredGizmoAxis(hovered);
      }
      return;
    }
    if (!matchesActivePointerId(active.pointerId, e.pointerId)) {
      return;
    }

    if (active.mode === "gizmo") {
      const dx = e.clientX - active.startX;
      const dy = e.clientY - active.startY;
      const patch = computeGizmoDragTransformPatch({
        startTransform: active.startTransform,
        mode: active.gizmoMode,
        axis: active.axis,
        handle: active.handle,
        deltaX: dx,
        deltaY: dy,
      });
      scene3dActions.updateObjectTransform(active.objectId, patch);
      return;
    }

    const dx = e.clientX - active.lastX;
    const dy = e.clientY - active.lastY;
    active.lastX = e.clientX;
    active.lastY = e.clientY;
    if (Math.hypot(e.clientX - active.downX, e.clientY - active.downY) >= 4) {
      active.moved = true;
    }

    if (active.moved) {
      if (active.mode === "orbit") {
        scene3dActions.orbitCamera(-dx * 0.45, dy * 0.35);
      } else {
        scene3dActions.panCamera(-dx, dy);
      }
    }
  };

  const handleViewportPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = dragModeRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) {
      return;
    }
    dragModeRef.current = null;
    clearViewportDragAbortListeners();
    releasePointerCaptureSafely(e.currentTarget, active.pointerId);

    if (active.mode === "gizmo") {
      setActiveGizmoAxis(null);
      scene3dActions.endHistoryTransaction();
      return;
    }

    if (!active.moved && e.button === 0 && !e.shiftKey) {
      const local = getLocalCanvasPoint(e);
      const pickedId = pickScene3DObjectAtPoint(lastRenderPlanRef.current, local.x, local.y);
      scene3dActions.selectObject(pickedId);
    }
  };

  const handleViewportPointerCancel = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = dragModeRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) {
      return;
    }
    cancelViewportDrag();
  };

  const handleViewportWheel = (e: ReactWheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 0.1 : -0.1;
    scene3dActions.zoomCamera(factor);
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith(".glb")) {
        const buffer = await file.arrayBuffer();
        scene3dActions.importGlbBytes(buffer, file.name);
      } else if (lower.endsWith(".gltf")) {
        const text = await file.text();
        scene3dActions.importGltfText(text, file.name);
      } else if (lower.endsWith(".stl")) {
        const buffer = await file.arrayBuffer();
        scene3dActions.importStlBytes(buffer, file.name);
      } else {
        const text = await file.text();
        scene3dActions.importObjText(text, file.name);
      }
    } catch {
      // エラー表示は scene3dStore.lastError 経由でバナーへ反映される
    }
  };

  const handleFitCamera = () => {
    const latest = evaluateScene3DAtTime(getScene3DState());
    const aspect = viewportSize.width / Math.max(1, viewportSize.height);
    const fitted = computeFitCameraForObjects(latest.renderObjects, latest.camera, aspect);
    scene3dActions.updateCamera({
      target: fitted.target,
      distance: fitted.distance,
    });
  };

  const handleInsertText3D = (text = "3D TITLE") => {
    scene3dActions.addText3D(text);
    handleFitCamera();
  };

  const handleInsertJapanesePresetText = (presetText = "仕立て屋") => {
    scene3dActions.addText3D(presetText);
    handleFitCamera();
  };

  const captureViewportPngDataUrl = (): string | null => {
    const latestScene = getScene3DState();
    const latestFrame = evaluateScene3DAtTime(latestScene);
    const width = viewportSize.width;
    const height = viewportSize.height;
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;

    if (typeof document !== "undefined") {
      try {
        const exportCanvas = document.createElement("canvas");
        exportCanvas.width = Math.round(width * dpr);
        exportCanvas.height = Math.round(height * dpr);
        const exportCtx = exportCanvas.getContext("2d");
        if (exportCtx) {
          exportCtx.save();
          exportCtx.scale(dpr, dpr);
          renderScene3DToCanvas(exportCtx, {
            width,
            height,
            camera: latestFrame.camera,
            lighting: latestFrame.lighting,
            lightingRigId: latestFrame.lightingRigId,
            objects: latestFrame.renderObjects,
            environment: latestScene.environment,
            dof: latestScene.dof,
            renderTarget: "export",
            showGrid:
              latestScene.environment.backdropId === "transparent" ? false : latestScene.showGrid,
            showGizmo: false,
            showWireframeOverlay: latestScene.showWireframe,
            shadingMode: latestScene.shadingMode,
            background: {
              mode: latestScene.backgroundMode,
              imageSource: bgImage,
            },
          });
          exportCtx.restore();
          return exportCanvas.toDataURL("image/png");
        }
      } catch {
        // オフスクリーン描画が不可な環境ではライブキャンバスへフォールバック
      }
    }

    const canvas = canvasRef.current;
    if (!canvas) return null;
    try {
      return canvas.toDataURL("image/png");
    } catch {
      return null;
    }
  };

  const handleSendToPhoto = () => {
    if (!onCaptureCompositeFrame) return;
    runWithSyncOpLock("send-to-photo", "canvas", () => {
      try {
        const dataUrl = captureViewportPngDataUrl();
        if (!dataUrl) {
          setIpcError("3D ビューポート画像の取得に失敗しました");
          return;
        }
        onCaptureCompositeFrame(dataUrl);
      } catch {
        setIpcError("Photo へのレイヤー送信に失敗しました");
      }
    });
  };

  const handleSendToTimeline = () => {
    if (!onSendToTimeline) return;
    runWithSyncOpLock("send-to-timeline", "canvas", () => {
      try {
        const dataUrl = captureViewportPngDataUrl();
        if (!dataUrl) {
          setIpcError("3D ビューポート画像の取得に失敗しました");
          return;
        }
        onSendToTimeline(dataUrl);
      } catch {
        setIpcError("タイムライン / 素材への送信に失敗しました");
      }
    });
  };

  const handleExportFourViewContactSheet = () => {
    runWithSyncOpLock("export-4view", scene.selectedObjectId ?? "scene", () => {
      setIpcError(null);
      try {
        const latestScene = getScene3DState();
        const sheetW = Math.max(1280, activeExportResolution.width);
        const sheetH = Math.max(720, activeExportResolution.height);
        const result = renderFourViewContactSheet(latestScene, sheetW, sheetH, {
          shadingMode: latestScene.shadingMode,
          targetObjectId: latestScene.selectedObjectId,
        });
        const shadingSpec = getLookDevShadingModeSpec(result.shadingMode);

        if (result.dataUrl) {
          setLastFourViewSheet({
            dataUrl: result.dataUrl,
            fileName: result.fileName,
            width: result.width,
            height: result.height,
            shadingLabel: shadingSpec.label,
          });
          if (typeof document !== "undefined") {
            let anchor: HTMLAnchorElement | null = null;
            try {
              anchor = document.createElement("a");
              anchor.href = result.dataUrl;
              anchor.download = result.fileName;
              anchor.rel = "noopener";
              document.body.appendChild(anchor);
              anchor.click();
            } catch {
              // ブラウザ制限時はプレビューカードのダウンロードリンクから保存可能
            } finally {
              if (anchor?.parentNode) {
                try {
                  anchor.parentNode.removeChild(anchor);
                } catch {
                  // 既に切断済み
                }
              }
            }
          }
        }
        setIpcResultSummary(
          `4面図 PNG 書き出し完了: ${result.fileName}（${result.width}×${result.height} · ${shadingSpec.label}）`,
        );
      } catch {
        setIpcError("4面図 PNG の書き出しに失敗しました");
      }
    });
  };

  const handleSaveModelToLibrary = () => {
    runWithSyncOpLock("save-to-library", scene.selectedObjectId ?? "scene", () => {
      try {
        const payload = buildAssetLibraryHandoffFromScene3D(getScene3DState());
        if (onSaveModelToAssetLibrary) {
          onSaveModelToAssetLibrary(payload);
          return;
        }
        assetLibraryActions.openRegisterFormWithPrefill({
          kind: payload.kind,
          title: payload.title,
          sourcePath: payload.sourcePath,
          tagsText: payload.tagsText,
          styleSummary: payload.styleSummary,
          qualityNotes: payload.qualityNotes,
          rating: payload.diagnostics.degenerateTriangleCount === 0 ? 5 : 4,
        });
      } catch {
        setIpcError("共有素材ライブラリーへの引き継ぎに失敗しました");
      }
    });
  };

  const handleInspectMeshFile = async () => {
    if (ipcBusyAction !== null) return;
    if (hasControlChar(ipcMeshPath)) {
      const msg = "モデルパスに制御文字は使用できません";
      setFieldError("ipcMeshPath", msg);
      setIpcError(msg);
      return;
    }
    setFieldError("ipcMeshPath", null);
    setIpcError(null);
    let targetPath = ipcMeshPath.trim();

    await runWithAsyncOpLock("ipc-inspect", "mesh", async () => {
      try {
        if (!targetPath && resolvedIpcBridge.pickOpenFilePath) {
          const picked = await resolvedIpcBridge.pickOpenFilePath({
            title: "形状チェックする .obj / .glb / .gltf / .stl ファイルを選択",
            filters: [{ name: "3D Model", extensions: ["obj", "glb", "gltf", "stl"] }],
          });
          if (!picked) return;
          targetPath = picked;
          setIpcMeshPath(picked);
        } else if (!targetPath && resolvedIpcBridge.mode === "browser") {
          targetPath = "model.obj";
        }

        setIpcBusyAction("inspect");
        const info = await runScene3DMeshInspectWorkflow({
          bridge: resolvedIpcBridge,
          path: targetPath,
        });
        const sizeSummary = info.boundingBox
          ? ` · 境界 ${(info.boundingBox.size.x ?? 0).toFixed(2)}×${(info.boundingBox.size.y ?? 0).toFixed(2)}×${(info.boundingBox.size.z ?? 0).toFixed(2)}`
          : "";
        setIpcResultSummary(
          `モデル形状チェック完了: ${info.name}（頂点 ${info.vertexCount} / 三角形 ${info.triangleCount}${sizeSummary}）`,
        );
      } catch (error) {
        setIpcError(formatAudio3dIpcError(error));
      } finally {
        setIpcBusyAction(null);
      }
    });
  };

  const handleExportPngFile = async () => {
    if (ipcBusyAction !== null) return;
    if (hasControlChar(ipcPngOutputPath)) {
      const msg = "静止画 PNG 保存先パスに制御文字は使用できません";
      setFieldError("ipcPngOutputPath", msg);
      setIpcError(msg);
      return;
    }
    setFieldError("ipcPngOutputPath", null);
    setIpcError(null);
    let outputPath = ipcPngOutputPath.trim();

    await runWithAsyncOpLock("ipc-png", "export", async () => {
      try {
        if (!outputPath && resolvedIpcBridge.pickSaveFilePath) {
          const picked = await resolvedIpcBridge.pickSaveFilePath({
            title: "3D 透過 PNG の書き出し先を選択",
            defaultName: "scene3d_frame.png",
            filters: [{ name: "PNG Image", extensions: ["png"] }],
          });
          if (!picked) return;
          outputPath = picked;
          setIpcPngOutputPath(picked);
        } else if (!outputPath && resolvedIpcBridge.mode === "browser") {
          outputPath = "scene3d_frame.png";
        }

        setIpcBusyAction("png");
        const result = await runScene3DFramePngExportWorkflow({
          bridge: resolvedIpcBridge,
          scene: getScene3DState(),
          outputPath,
          timeSecs: scene.currentTimeMs / 1000,
          width: activeExportResolution.width,
          height: activeExportResolution.height,
          supersample: 1,
        });
        setIpcResultSummary(
          `透過 PNG 書き出し完了: ${result.outputPath}（${result.width}×${result.height} / 不透明ピクセル ${result.opaquePixels.toLocaleString()}）`,
        );
      } catch (error) {
        setIpcError(formatAudio3dIpcError(error));
      } finally {
        setIpcBusyAction(null);
      }
    });
  };

  const handleExportVideoFile = async () => {
    if (ipcBusyAction !== null) return;
    if (hasControlChar(ipcVideoOutputPath)) {
      const msg = "回転動画書き出し先パスに制御文字は使用できません";
      setFieldError("ipcVideoOutputPath", msg);
      setIpcError(msg);
      return;
    }
    setFieldError("ipcVideoOutputPath", null);
    setIpcError(null);
    let outputPath = ipcVideoOutputPath.trim();

    await runWithAsyncOpLock("ipc-mp4", "export", async () => {
      try {
        if (!outputPath && resolvedIpcBridge.pickSaveFilePath) {
          const picked = await resolvedIpcBridge.pickSaveFilePath({
            title: "3D アニメーション動画 MP4 の書き出し先を選択",
            defaultName: "scene3d_animation.mp4",
            filters: [
              { name: "MP4 Video", extensions: ["mp4"] },
              { name: "WebM Alpha", extensions: ["webm"] },
            ],
          });
          if (!picked) return;
          outputPath = picked;
          setIpcVideoOutputPath(picked);
        } else if (!outputPath && resolvedIpcBridge.mode === "browser") {
          outputPath = "scene3d_animation.mp4";
        }

        setIpcBusyAction("mp4");
        const format = outputPath.toLowerCase().endsWith(".webm") ? "webm_vp9_alpha" : "mp4_h264";
        const result = await runScene3DAnimationVideoExportWorkflow({
          bridge: resolvedIpcBridge,
          scene: getScene3DState(),
          outputPath,
          startSecs: 0,
          durationSecs: scene.timelineDurationMs / 1000,
          fps: ipcVideoFps,
          format,
          width: activeExportResolution.width,
          height: activeExportResolution.height,
          supersample: 1,
        });
        const durLabel = result.durationSecs !== null ? `${result.durationSecs.toFixed(1)}s` : "";
        setIpcResultSummary(
          `3D 動画書き出し完了: ${result.outputPath}（${result.width}×${result.height} · ${result.frameCount} フレーム @ ${result.fps}fps ${durLabel}）`,
        );
      } catch (error) {
        setIpcError(formatAudio3dIpcError(error));
      } finally {
        setIpcBusyAction(null);
      }
    });
  };

  const cameraPresets: ReadonlyArray<{ id: Scene3DCameraPreset; label: string }> = [
    { id: "perspective", label: "斜め" },
    { id: "front", label: "正面" },
    { id: "top", label: "上面" },
    { id: "side", label: "側面" },
    { id: "hero", label: "煽り" },
  ];

  const topbarBackdropValue: Scene3DBackdropPresetId | "image" =
    scene.backgroundMode === "image"
      ? "image"
      : scene.backgroundMode === "transparent" || scene.backgroundMode === "checker"
        ? "transparent"
        : scene.environment.backdropId;

  const topbarBackdropOptions: ReadonlyArray<{
    id: Scene3DBackdropPresetId | "image";
    label: string;
  }> = [
    ...SCENE3D_ENVIRONMENT_BACKDROPS.map((preset) => ({
      id: preset.id,
      label: preset.label,
    })),
    { id: "image", label: "背景合成" },
  ];

  return (
    <section
      data-scene3d-studio-panel="true"
      aria-label="3D 空間合成スタジオ"
      onKeyDownCapture={(e) => {
        if (isImeComposingKeyEvent(e)) return;
        if (!e.repeat) return;
        if (e.key !== "Enter" && e.key !== " ") return;
        const target = e.target;
        if (typeof HTMLElement !== "undefined" && target instanceof HTMLElement) {
          const tag = target.tagName;
          const role = target.getAttribute("role");
          if (tag === "BUTTON" || role === "tab" || role === "button") {
            e.preventDefault();
            e.stopPropagation();
          }
        }
      }}
      className={`flex h-full min-h-[540px] w-full flex-col overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] ${className}`}
    >
      {/* 上部ツールバー（1段コンパクト・狭幅横スクロール）＋ポップオーバーはスクロール外へ分離 */}
      <div className="relative shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-panel)]">
        <header
          data-testid="scene3d-top-toolbar"
          className="flex w-full min-w-0 max-w-full flex-nowrap items-center justify-between gap-1 overflow-x-auto bg-[var(--bg-panel)] px-1.5 py-1"
        >
          <div className="flex shrink-0 flex-nowrap items-center gap-1">
            <div className="mr-0.5 flex shrink-0 items-center gap-1 border-r border-[var(--border-subtle)] pr-1.5">
              <Box className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
              <span className="whitespace-nowrap text-[11px] font-semibold tracking-[0.02em]">
                3D スタジオ
              </span>
            </div>

            <fieldset
              aria-label="基本図形を追加"
              className="m-0 flex shrink-0 items-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
            >
              <button
                type="button"
                data-scene3d-add="cube"
                onClick={() => scene3dActions.addPrimitive("cube")}
                className="flex items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                <Box className="hidden h-3 w-3 shrink-0 text-[var(--accent-focus)] 2xl:block" />
                <span>立方体</span>
              </button>
              <button
                type="button"
                data-scene3d-add="sphere"
                onClick={() => scene3dActions.addPrimitive("sphere")}
                className="flex items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                <Circle className="hidden h-3 w-3 shrink-0 text-[var(--tone-blue-fg)] 2xl:block" />
                <span>球体</span>
              </button>
              <button
                type="button"
                data-scene3d-add="plane"
                onClick={() => scene3dActions.addPrimitive("plane")}
                className="flex items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                <Square className="hidden h-3 w-3 shrink-0 text-[var(--text-secondary)] 2xl:block" />
                <span>平面</span>
              </button>
              <button
                type="button"
                data-scene3d-add="cylinder"
                onClick={() => scene3dActions.addPrimitive("cylinder")}
                className="flex items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                <Cylinder className="hidden h-3 w-3 shrink-0 text-[var(--tone-purple-icon)] 2xl:block" />
                <span>円柱</span>
              </button>
            </fieldset>

            <button
              type="button"
              data-scene3d-add="text3d"
              onClick={() => handleInsertText3D("3D TITLE")}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
            >
              <Type className="h-3 w-3 shrink-0" />
              <span>3D 立体文字</span>
            </button>
            <button
              type="button"
              data-scene3d-add="text3d-jp"
              onClick={() => handleInsertJapanesePresetText("仕立て屋")}
              title="日本語の立体文字プリセット「仕立て屋」を既存タイトルと重ならない位置へ追加"
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
            >
              <Type className="hidden h-3 w-3 shrink-0 2xl:block" />
              <span>日本語: 仕立て屋</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".obj,.glb,.gltf,.stl"
              data-scene3d-file-input="true"
              onChange={(e) => void handleImportFile(e)}
              className="hidden"
            />
            <button
              type="button"
              data-scene3d-import-trigger="true"
              title="3D モデルを読み込む (.obj / .glb / .gltf / .stl)"
              onClick={() => fileInputRef.current?.click()}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)]"
            >
              <Upload className="h-3 w-3 shrink-0" />
              <span>.obj/.glb/.gltf/.stl 読込</span>
            </button>
          </div>

          {/* 右側：視点・表示・明示的な送信先（Photo / タイムライン）・詳細書き出しポップオーバー */}
          <div className="flex shrink-0 flex-nowrap items-center gap-1">
            <div className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
              <select
                aria-label="カメラ視点プリセット"
                title="カメラ視点プリセットを切替"
                data-testid="scene3d-camera-preset-select"
                value={cameraPreset}
                onChange={(e) => {
                  const preset = e.target.value as Scene3DCameraPreset;
                  setCameraPreset(preset);
                  scene3dActions.applyCameraPreset(preset);
                }}
                className="rounded-[2px] border border-transparent bg-[var(--select-bg)] px-1 py-0.5 text-[10px] text-[var(--select-fg)] outline-none"
              >
                {cameraPresets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    視点: {preset.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-scene3d-fit-camera="true"
                onClick={handleFitCamera}
                title="全オブジェクトを画面内へ収める"
                aria-label="全体収め"
                className="flex items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1 py-0.5 text-[10px] text-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Maximize2 className="hidden h-3 w-3 shrink-0 2xl:block" />
                <span>全体収め</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setCameraPreset("perspective");
                  scene3dActions.resetCamera();
                }}
                title="カメラ視点リセット"
                aria-label="カメラ視点リセット"
                className="rounded-[2px] px-1 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>

            <fieldset
              aria-label="ビューポート表示切替"
              className="m-0 flex shrink-0 items-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
            >
              <button
                type="button"
                onClick={() => scene3dActions.setViewportFlags({ showGrid: !scene.showGrid })}
                title="3D グリッド床の表示切替"
                className={`flex items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1 py-0.5 text-[10px] ${
                  scene.showGrid
                    ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Grid3x3 className="hidden h-3 w-3 shrink-0 2xl:block" />
                <span>床</span>
              </button>
              <button
                type="button"
                onClick={() => scene3dActions.setViewportFlags({ showGizmo: !scene.showGizmo })}
                title="XYZ 軸ガイドの表示切替"
                className={`flex items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1 py-0.5 text-[10px] ${
                  scene.showGizmo
                    ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Compass className="hidden h-3 w-3 shrink-0 2xl:block" />
                <span>軸</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  scene3dActions.setShadingMode(
                    scene.shadingMode === "wireframe" ? "pbr" : "wireframe",
                  )
                }
                title="ワイヤーフレーム重ね表示の切替"
                className={`whitespace-nowrap rounded-[2px] px-1 py-0.5 text-[10px] ${
                  scene.shadingMode === "wireframe"
                    ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                ワイヤー
              </button>
            </fieldset>

            <select
              aria-label="背景合成モード"
              title="環境背景・透過合成モードを切替"
              data-testid="scene3d-topbar-backdrop-select"
              value={topbarBackdropValue}
              onChange={(e) => {
                const next = e.target.value as Scene3DBackdropPresetId | "image";
                if (next === "image") {
                  scene3dActions.setBackgroundMode("image");
                } else {
                  scene3dActions.setEnvironmentBackdrop(next);
                }
              }}
              className="max-w-[132px] shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] outline-none"
            >
              {topbarBackdropOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  背景: {option.label}
                </option>
              ))}
            </select>

            {onCaptureCompositeFrame && (
              <button
                type="button"
                data-testid="scene3d-send-photo-btn"
                onClick={handleSendToPhoto}
                title="現在の 3D ビューを透過 PNG として Photo 編集のレイヤーへ追加"
                className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <ImageIcon className="h-3 w-3 shrink-0" />
                <span>Photo へレイヤー追加</span>
              </button>
            )}

            {onSendToTimeline && (
              <button
                type="button"
                data-testid="scene3d-send-timeline-btn"
                onClick={handleSendToTimeline}
                title="現在の 3D ビューを素材一覧と動画タイムラインへ直接追加"
                className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
              >
                <Film className="h-3 w-3 shrink-0" />
                <span>タイムライン / 素材へ追加</span>
              </button>
            )}

            <button
              type="button"
              data-testid="scene3d-export-drawer-toggle"
              aria-expanded={exportDrawerOpen}
              aria-controls={exportDrawerId}
              onClick={() => setExportDrawerOpen((prev) => !prev)}
              title="静止画PNG保存・回転動画書き出し・モデル形状チェックを開く"
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                exportDrawerOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <SlidersHorizontal className="h-3 w-3 shrink-0" />
              <span>詳細書き出し・連携</span>
              <ChevronDown
                className={`h-3 w-3 shrink-0 transition-transform ${exportDrawerOpen ? "rotate-180" : ""}`}
              />
            </button>
          </div>
        </header>

        {/* 折りたたみ式「詳細書き出し・連携」ポップオーバー（スクロール領域外配置で切れを防止） */}
        {exportDrawerOpen && (
          <section
            id={exportDrawerId}
            data-scene3d-ipc-bar="true"
            data-testid="scene3d-export-drawer"
            data-ipc-mode={resolvedIpcBridge.mode}
            data-ipc-busy={ipcBusyAction ?? "idle"}
            aria-label="詳細書き出し・連携"
            className="absolute top-[calc(100%+4px)] right-2.5 z-30 flex w-[min(460px,calc(100%-20px))] max-h-[min(75vh,560px)] flex-col gap-2.5 overflow-y-auto rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-3 text-[11px] shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
              <span className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Download className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span>詳細書き出し・連携</span>
              </span>
              <button
                type="button"
                data-testid="scene3d-export-drawer-close"
                aria-label="詳細書き出し・連携を閉じる"
                onClick={() => setExportDrawerOpen(false)}
                className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* 書き出し品質設定 */}
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] text-[var(--text-secondary)]">書き出し解像度</span>
                <select
                  aria-label="3D 書き出し解像度"
                  data-testid="scene3d-ipc-resolution"
                  value={ipcResolutionId}
                  disabled={ipcBusyAction !== null}
                  onChange={(e) => setIpcResolutionId(e.target.value as Scene3DExportResolutionId)}
                  className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {SCENE3D_EXPORT_RESOLUTIONS.map((res) => (
                    <option key={res.id} value={res.id}>
                      {res.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[10px] text-[var(--text-secondary)]">動画フレームレート</span>
                <select
                  aria-label="3D 動画書き出し FPS"
                  data-testid="scene3d-ipc-fps"
                  value={ipcVideoFps}
                  disabled={ipcBusyAction !== null}
                  onChange={(e) => setIpcVideoFps(Number(e.target.value))}
                  className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <option value={24}>24 fps</option>
                  <option value={30}>30 fps</option>
                  <option value={60}>60 fps</option>
                </select>
              </label>
            </div>

            {/* クリエイター向け書き出しアクション（ファイル保存ダイアログ起動） */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="scene3d-ipc-png-btn"
                disabled={ipcBusyAction !== null}
                onClick={() => void handleExportPngFile()}
                className="flex h-[28px] items-center justify-center gap-1.5 rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2.5 text-[11px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                {ipcBusyAction === "png" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ImageIcon className="h-3.5 w-3.5" />
                )}
                <span>{ipcBusyAction === "png" ? "PNG 保存中..." : "静止画PNG保存"}</span>
              </button>

              <button
                type="button"
                data-testid="scene3d-ipc-mp4-btn"
                disabled={ipcBusyAction !== null}
                onClick={() => void handleExportVideoFile()}
                className="flex h-[28px] items-center justify-center gap-1.5 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 text-[11px] font-medium text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                {ipcBusyAction === "mp4" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Film className="h-3.5 w-3.5" />
                )}
                <span>{ipcBusyAction === "mp4" ? "動画書き出し中..." : "回転動画書き出し"}</span>
              </button>
            </div>

            {/* 3D モデル形状チェック（ファイル選択優先） */}
            <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                  3D モデル形状チェック (.obj / .glb / .gltf / .stl)
                </span>
                <button
                  type="button"
                  data-testid="scene3d-ipc-inspect-btn"
                  disabled={ipcBusyAction !== null}
                  onClick={() => void handleInspectMeshFile()}
                  className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {ipcBusyAction === "inspect" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <ScanSearch className="h-3 w-3" />
                  )}
                  <span>
                    {ipcBusyAction === "inspect" ? "チェック中..." : "モデル形状チェック"}
                  </span>
                </button>
              </div>
              <div className="flex items-center gap-1">
                {resolvedIpcBridge.pickOpenFilePath && (
                  <button
                    type="button"
                    data-testid="scene3d-ipc-pick-mesh"
                    aria-label="検査対象 3D モデルを参照"
                    disabled={ipcBusyAction !== null}
                    onClick={() => {
                      void runWithAsyncOpLock("ipc-pick-mesh", "mesh", async () => {
                        try {
                          const picked = await resolvedIpcBridge.pickOpenFilePath?.({
                            title: "形状チェックする .obj / .glb / .gltf / .stl モデルを選択",
                            filters: [
                              { name: "3D Model", extensions: ["obj", "glb", "gltf", "stl"] },
                            ],
                          });
                          if (picked) {
                            setIpcMeshPath(picked);
                            setFieldError("ipcMeshPath", null);
                            setIpcError(null);
                          }
                        } catch (error) {
                          setIpcError(formatAudio3dIpcError(error));
                        }
                      });
                    }}
                    className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <FolderOpen className="h-3 w-3" />
                    <span>ファイル選択</span>
                  </button>
                )}
                <input
                  ref={(el) => {
                    inputElRefs.current.ipcMeshPath = el;
                  }}
                  id={ipcMeshPathId}
                  type="text"
                  data-testid="scene3d-ipc-mesh-path"
                  aria-label="チェック対象 3D モデルパス"
                  aria-invalid={fieldErrors.ipcMeshPath ? "true" : undefined}
                  aria-describedby={fieldErrors.ipcMeshPath ? ipcMeshPathErrId : undefined}
                  placeholder="未指定時は実行時にファイル選択が開きます"
                  value={ipcMeshPath}
                  disabled={ipcBusyAction !== null}
                  onFocus={() => {
                    focusStartValuesRef.current.ipcMeshPath = ipcMeshPath;
                    registerFieldFocus(ipcMeshPathId, () =>
                      latestRevertFnsRef.current[ipcMeshPathId]?.(),
                    );
                  }}
                  onBlur={() => unregisterFieldFocus(ipcMeshPathId)}
                  onKeyDown={(e) =>
                    guardEditableKeyDown(e, {
                      onEscape: () => latestRevertFnsRef.current[ipcMeshPathId]?.(),
                    })
                  }
                  onChange={(e) => {
                    setIpcMeshPath(e.target.value);
                    if (fieldErrors.ipcMeshPath && !hasControlChar(e.target.value)) {
                      setFieldError("ipcMeshPath", null);
                    }
                  }}
                  className={`h-[24px] min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    fieldErrors.ipcMeshPath
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-subtle)] focus:border-[var(--accent-focus)]"
                  }`}
                />
              </div>
              {fieldErrors.ipcMeshPath && (
                <div
                  id={ipcMeshPathErrId}
                  role="alert"
                  className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                >
                  {fieldErrors.ipcMeshPath}
                </div>
              )}
            </div>

            {/* 任意の保存先パス上書き（必要な場合のみ展開） */}
            <details className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
              <summary className="cursor-pointer select-none font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                保存先パスの事前指定（任意）
              </summary>
              <div className="mt-2 space-y-1.5">
                <div className="flex items-center gap-1">
                  <input
                    ref={(el) => {
                      inputElRefs.current.ipcPngOutputPath = el;
                    }}
                    id={ipcPngPathId}
                    type="text"
                    data-testid="scene3d-ipc-png-path"
                    aria-label="静止画PNG保存先パス"
                    aria-invalid={fieldErrors.ipcPngOutputPath ? "true" : undefined}
                    aria-describedby={fieldErrors.ipcPngOutputPath ? ipcPngPathErrId : undefined}
                    placeholder="静止画 PNG 保存先（空欄時は保存ダイアログ）"
                    value={ipcPngOutputPath}
                    disabled={ipcBusyAction !== null}
                    onFocus={() => {
                      focusStartValuesRef.current.ipcPngOutputPath = ipcPngOutputPath;
                      registerFieldFocus(ipcPngPathId, () =>
                        latestRevertFnsRef.current[ipcPngPathId]?.(),
                      );
                    }}
                    onBlur={() => unregisterFieldFocus(ipcPngPathId)}
                    onKeyDown={(e) =>
                      guardEditableKeyDown(e, {
                        onEscape: () => latestRevertFnsRef.current[ipcPngPathId]?.(),
                      })
                    }
                    onChange={(e) => {
                      setIpcPngOutputPath(e.target.value);
                      if (fieldErrors.ipcPngOutputPath && !hasControlChar(e.target.value)) {
                        setFieldError("ipcPngOutputPath", null);
                      }
                    }}
                    className={`h-[22px] min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      fieldErrors.ipcPngOutputPath
                        ? "border-[var(--btn-danger-border)]"
                        : "border-[var(--border-subtle)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  {resolvedIpcBridge.pickSaveFilePath && (
                    <button
                      type="button"
                      aria-label="静止画PNG保存先を参照"
                      disabled={ipcBusyAction !== null}
                      onClick={() => {
                        void runWithAsyncOpLock("ipc-pick-png", "export", async () => {
                          try {
                            const picked = await resolvedIpcBridge.pickSaveFilePath?.({
                              title: "3D 透過 PNG の書き出し先を選択",
                              defaultName: "scene3d_frame.png",
                              filters: [{ name: "PNG Image", extensions: ["png"] }],
                            });
                            if (picked) {
                              setIpcPngOutputPath(picked);
                              setFieldError("ipcPngOutputPath", null);
                              setIpcError(null);
                            }
                          } catch (error) {
                            setIpcError(formatAudio3dIpcError(error));
                          }
                        });
                      }}
                      className="flex h-[22px] items-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <FolderOpen className="h-3 w-3" />
                    </button>
                  )}
                </div>
                {fieldErrors.ipcPngOutputPath && (
                  <div
                    id={ipcPngPathErrId}
                    role="alert"
                    className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {fieldErrors.ipcPngOutputPath}
                  </div>
                )}
                <div className="flex items-center gap-1">
                  <input
                    ref={(el) => {
                      inputElRefs.current.ipcVideoOutputPath = el;
                    }}
                    id={ipcVideoPathId}
                    type="text"
                    data-testid="scene3d-ipc-video-path"
                    aria-label="回転動画書き出し先パス"
                    aria-invalid={fieldErrors.ipcVideoOutputPath ? "true" : undefined}
                    aria-describedby={
                      fieldErrors.ipcVideoOutputPath ? ipcVideoPathErrId : undefined
                    }
                    placeholder="回転動画保存先 (.mp4 / .webm・空欄時は保存ダイアログ)"
                    value={ipcVideoOutputPath}
                    disabled={ipcBusyAction !== null}
                    onFocus={() => {
                      focusStartValuesRef.current.ipcVideoOutputPath = ipcVideoOutputPath;
                      registerFieldFocus(ipcVideoPathId, () =>
                        latestRevertFnsRef.current[ipcVideoPathId]?.(),
                      );
                    }}
                    onBlur={() => unregisterFieldFocus(ipcVideoPathId)}
                    onKeyDown={(e) =>
                      guardEditableKeyDown(e, {
                        onEscape: () => latestRevertFnsRef.current[ipcVideoPathId]?.(),
                      })
                    }
                    onChange={(e) => {
                      setIpcVideoOutputPath(e.target.value);
                      if (fieldErrors.ipcVideoOutputPath && !hasControlChar(e.target.value)) {
                        setFieldError("ipcVideoOutputPath", null);
                      }
                    }}
                    className={`h-[22px] min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      fieldErrors.ipcVideoOutputPath
                        ? "border-[var(--btn-danger-border)]"
                        : "border-[var(--border-subtle)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  {resolvedIpcBridge.pickSaveFilePath && (
                    <button
                      type="button"
                      aria-label="回転動画書き出し先を参照"
                      disabled={ipcBusyAction !== null}
                      onClick={() => {
                        void runWithAsyncOpLock("ipc-pick-video", "export", async () => {
                          try {
                            const picked = await resolvedIpcBridge.pickSaveFilePath?.({
                              title: "3D 回転動画の書き出し先を選択",
                              defaultName: "scene3d_animation.mp4",
                              filters: [
                                { name: "MP4 Video", extensions: ["mp4"] },
                                { name: "WebM Alpha", extensions: ["webm"] },
                              ],
                            });
                            if (picked) {
                              setIpcVideoOutputPath(picked);
                              setFieldError("ipcVideoOutputPath", null);
                              setIpcError(null);
                            }
                          } catch (error) {
                            setIpcError(formatAudio3dIpcError(error));
                          }
                        });
                      }}
                      className="flex h-[22px] items-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <FolderOpen className="h-3 w-3" />
                    </button>
                  )}
                </div>
                {fieldErrors.ipcVideoOutputPath && (
                  <div
                    id={ipcVideoPathErrId}
                    role="alert"
                    className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {fieldErrors.ipcVideoOutputPath}
                  </div>
                )}
              </div>
            </details>
          </section>
        )}
      </div>

      {/* 書き出し・モデルチェック完了 / エラーバナー（結果発生時のみ表示） */}
      {(ipcResultSummary ||
        ipcError ||
        (rigFeedback?.tone === "error" &&
          inspectorTab !== "camera" &&
          inspectorTab !== "lighting")) && (
        <div className="flex flex-col gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2.5 py-1">
          {ipcResultSummary && (
            <div
              data-testid="scene3d-ipc-result"
              className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-emerald-fg)]"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--tone-emerald-fg)]" />
                <span className="min-w-0 break-words">{ipcResultSummary}</span>
              </span>
              <button
                type="button"
                onClick={() => setIpcResultSummary(null)}
                className="shrink-0 rounded-[2px] border border-[var(--tone-emerald-border)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--tone-emerald-bg-hover)]"
              >
                閉じる
              </button>
            </div>
          )}

          {ipcError && (
            <div
              role="alert"
              data-testid="scene3d-ipc-error"
              className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <AlertCircle className="h-3 w-3 shrink-0" />
                <span className="min-w-0 break-words">{ipcError}</span>
              </span>
              <button
                type="button"
                onClick={() => setIpcError(null)}
                className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--btn-danger-bg-hover)]"
              >
                閉じる
              </button>
            </div>
          )}

          {rigFeedback?.tone === "error" &&
            inspectorTab !== "camera" &&
            inspectorTab !== "lighting" && (
              <div
                role="alert"
                data-testid="scene3d-rig-feedback"
                className={`flex items-center justify-between gap-2 rounded-[2px] border px-2 py-0.5 text-[10px] ${RIG_FEEDBACK_TONE_CLASS.error}`}
              >
                <span className="min-w-0 break-words">{rigFeedback.message}</span>
                <button
                  type="button"
                  onClick={() => setRigFeedback(null)}
                  className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--btn-danger-bg-hover)]"
                >
                  閉じる
                </button>
              </div>
            )}
        </div>
      )}

      {/* エラー通知バー */}
      {scene.lastError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-b border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 py-1 text-[11px] text-[var(--btn-danger-fg)]"
        >
          <span className="min-w-0 break-words">{scene.lastError}</span>
          <button
            type="button"
            onClick={() => scene3dActions.clearError()}
            className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--btn-danger-bg-hover)]"
          >
            閉じる
          </button>
        </div>
      )}

      {/* メイン 3 ペイン：左シーンツリー / 中央 3D ビューポート / 右インスペクタ */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:grid lg:grid-cols-[216px_minmax(0,1fr)_284px] lg:overflow-hidden">
        {/* 左ペイン：シーンツリー */}
        <aside
          data-scene3d-tree="true"
          className="flex shrink-0 flex-col border-b border-[var(--border-default)] bg-[var(--bg-panel)] lg:min-h-0 lg:border-r lg:border-b-0"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-2.5 py-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
              シーンツリー ({scene.objects.length})
            </span>
          </div>

          <div className="max-h-[180px] min-h-[56px] flex-1 space-y-0.5 overflow-y-auto p-1.5 lg:max-h-none lg:min-h-0">
            {(() => {
              const seenObjKeys = new Map<string, number>();
              return scene.objects.map((obj) => {
                const isSelected = obj.id === scene.selectedObjectId;
                return (
                  <div
                    key={makeUniqueReactKey(seenObjKeys, obj.id)}
                    data-scene3d-object-row={obj.id}
                    className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-1 ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                        : "border-transparent bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        runWithSyncOpLock("select-object", obj.id, () => {
                          scene3dActions.selectObject(obj.id);
                          handleSelectInspectorTab("object");
                        });
                      }}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <span className="shrink-0">{renderObjectKindIcon(obj)}</span>
                      <div className="min-w-0 flex-1">
                        <div className="min-w-0 break-words text-[11px] font-medium leading-tight text-[var(--text-primary)]">
                          {obj.name}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                          <span className="tabular-nums">{obj.mesh.triangles.length} tri</span>
                          {obj.keyframes.length > 0 && (
                            <span className="text-[var(--tone-amber-fg)]">
                              {obj.keyframes.length} KF
                            </span>
                          )}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        runWithSyncOpLock("toggle-vis", obj.id, () =>
                          scene3dActions.toggleObjectVisibility(obj.id),
                        )
                      }
                      aria-label={`${obj.name} の表示切替`}
                      className="shrink-0 rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                    >
                      {obj.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        runWithSyncOpLock("toggle-lock", obj.id, () =>
                          scene3dActions.toggleObjectLocked(obj.id),
                        )
                      }
                      aria-label={`${obj.name} のロック切替`}
                      className="shrink-0 rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                    >
                      {obj.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        runWithSyncOpLock("duplicate-object", obj.id, () =>
                          scene3dActions.duplicateObject(obj.id),
                        )
                      }
                      aria-label={`${obj.name} を複製`}
                      className="shrink-0 rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={obj.locked}
                      onClick={() =>
                        runWithSyncOpLock("remove-object", obj.id, () =>
                          scene3dActions.removeObject(obj.id),
                        )
                      }
                      aria-label={`${obj.name} を削除`}
                      className="shrink-0 rounded-[2px] border border-transparent p-0.5 text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              });
            })()}
          </div>

          {/* スタジオ照明クイック切替（常時アクセス可能） */}
          <div className="shrink-0 border-t border-[var(--border-subtle)] px-1.5 py-1.5 text-[10px]">
            <div className="mb-1 flex items-center justify-between px-0.5">
              <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
                <Sun className="h-3 w-3 text-[var(--tone-amber-fg)]" />
                <span>スタジオ照明</span>
              </span>
              <span className="text-[10px] text-[var(--text-muted)]">
                {scene.useCustomLighting ? "カスタム" : activeLightingRig.shortLabel}
              </span>
            </div>
            <div data-testid="scene3d-lighting-rig-pills" className="grid grid-cols-3 gap-1">
              {STUDIO_LIGHTING_RIGS.map((rig) => {
                const active = !scene.useCustomLighting && scene.lightingRigId === rig.id;
                return (
                  <button
                    key={rig.id}
                    type="button"
                    data-scene3d-lighting-rig={rig.id}
                    aria-pressed={active}
                    title={rig.description}
                    onClick={() => scene3dActions.setLightingRig(rig.id)}
                    className={`min-w-0 break-words rounded-[2px] border px-1 py-0.5 text-[10px] font-medium transition-colors ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {rig.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* カメラ・照明・検品クイック選択 */}
          <div className="shrink-0 space-y-1 border-t border-[var(--border-subtle)] p-1.5 text-[10px]">
            <button
              type="button"
              onClick={() => handleSelectInspectorTab("camera")}
              className={`flex w-full items-center justify-between rounded-[2px] px-2 py-1 ${
                inspectorTab === "camera"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <Camera className="h-3 w-3 text-[var(--tone-blue-fg)]" />
                <span>メインカメラ</span>
              </span>
              <span className="font-mono text-[10px] tabular-nums">
                画角 {evaluatedFrame.camera.fovDeg.toFixed(0)}°
              </span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectInspectorTab("lighting")}
              className={`flex w-full items-center justify-between rounded-[2px] px-2 py-1 ${
                inspectorTab === "lighting"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <Sun className="h-3 w-3 text-[var(--tone-amber-fg)]" />
                <span>照明詳細設定</span>
              </span>
              <span className="font-mono text-[10px] tabular-nums">
                {activeLightingRig.shortLabel}
              </span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectInspectorTab("inspect")}
              className={`flex w-full items-center justify-between rounded-[2px] px-2 py-1 ${
                inspectorTab === "inspect"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <ScanSearch className="h-3 w-3 text-[var(--tone-emerald-fg)]" />
                <span>ルックデブ検品</span>
              </span>
              <span className="font-mono text-[10px] tabular-nums">
                {activeShadingSpec.shortLabel}
              </span>
            </button>
          </div>
        </aside>

        {/* 中央ペイン：リアルタイム 3D ビューポート */}
        <div
          ref={viewportBoxRef}
          data-scene3d-viewport="true"
          className="relative min-h-[300px] shrink-0 flex-1 overflow-hidden bg-[var(--bg-canvas)] lg:min-h-0 lg:shrink"
        >
          <canvas
            ref={canvasRef}
            width={viewportSize.width}
            height={viewportSize.height}
            data-scene3d-canvas="true"
            onPointerDown={handleViewportPointerDown}
            onPointerMove={handleViewportPointerMove}
            onPointerUp={handleViewportPointerUp}
            onPointerCancel={handleViewportPointerCancel}
            onLostPointerCapture={handleViewportPointerCancel}
            onWheel={handleViewportWheel}
            onDoubleClick={() => scene3dActions.resetCamera()}
            onContextMenu={(e) => e.preventDefault()}
            className={`block h-full w-full touch-none ${
              activeGizmoAxis
                ? "cursor-grabbing"
                : hoveredGizmoAxis
                  ? "cursor-pointer"
                  : "cursor-grab active:cursor-grabbing"
            }`}
          />

          {/* ビューポート左上：HUD＋直接操作ツールバー（狭幅で右上軸ガイドと非重なり） */}
          <div className="pointer-events-none absolute top-2 left-2 flex max-w-[calc(100%-86px)] flex-col items-start gap-1 sm:max-w-[calc(100%-96px)]">
            <div
              data-testid="scene3d-viewport-hud"
              className="flex max-w-full flex-col gap-0.5 rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-2 py-1 text-[10px] text-[var(--canvas-hud-fg)]"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums">
                <span>
                  水平 {evaluatedFrame.camera.yawDeg.toFixed(1)}° / 上下{" "}
                  {evaluatedFrame.camera.pitchDeg.toFixed(1)}°
                </span>
                <span>距離 {evaluatedFrame.camera.distance.toFixed(2)}</span>
                <span>画角 {evaluatedFrame.camera.fovDeg.toFixed(0)}°</span>
              </div>
              <div className="break-words text-[10px] text-[var(--canvas-hud-muted)]">
                表示: {activeShadingSpec.label} | 照明:{" "}
                {scene.useCustomLighting ? "カスタム" : activeLightingRig.shortLabel} | 軌道:{" "}
                {activeMotionPreset.label} | 描画ポリゴン: {renderStats.drawnTriangles} /{" "}
                {renderStats.totalTriangles}
              </div>
            </div>

            <div
              data-testid="scene3d-direct-ops-bar"
              className="pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] shadow-sm"
            >
              <div className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                {(
                  [
                    { id: "translate" as const, label: "移動", keyHint: "G", icon: Move },
                    { id: "rotate" as const, label: "回転", keyHint: "E", icon: RotateCw },
                    { id: "scale" as const, label: "拡縮", keyHint: "S", icon: Scaling },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = gizmoMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`scene3d-gizmo-mode-${item.id}`}
                      aria-pressed={active}
                      title={`${item.label}ハンドル (${item.keyHint})`}
                      onClick={() => scene3dActions.setGizmoMode(item.id)}
                      className={`flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium transition-colors ${
                        active
                          ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] ring-1 ring-inset ring-[var(--tone-blue-border)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Icon className="h-2.5 w-2.5 shrink-0" />
                      <span>
                        {item.label}({item.keyHint})
                      </span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                data-testid="scene3d-focus-selected-btn"
                disabled={!selectedObject}
                title="選択中の立体物へ視点を寄せる (F)"
                aria-label="選択中の立体物へ視点フォーカス"
                onClick={() =>
                  scene3dActions.focusSelectedObject(
                    viewportSize.width / Math.max(1, viewportSize.height),
                  )
                }
                className="flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Focus className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
                <span>寄る(F)</span>
              </button>

              <div className="flex items-center gap-0.5 border-l border-[var(--border-subtle)] pl-1">
                <button
                  type="button"
                  data-testid="scene3d-undo-btn"
                  disabled={!historyStatus.canUndo}
                  title={
                    historyStatus.lastUndoLabel
                      ? `元に戻す: ${historyStatus.lastUndoLabel} (Ctrl/Cmd+Z)`
                      : "元に戻す (Ctrl/Cmd+Z)"
                  }
                  aria-label="3D 操作を元に戻す"
                  onClick={() =>
                    runWithSyncOpLock("undo", "scene", () => {
                      scene3dActions.undo();
                    })
                  }
                  className="flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Undo2 className="h-2.5 w-2.5 shrink-0" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  data-testid="scene3d-redo-btn"
                  disabled={!historyStatus.canRedo}
                  title={
                    historyStatus.lastRedoLabel
                      ? `やり直す: ${historyStatus.lastRedoLabel} (Ctrl/Cmd+Shift+Z)`
                      : "やり直す (Ctrl/Cmd+Shift+Z)"
                  }
                  aria-label="3D 操作をやり直す"
                  onClick={() =>
                    runWithSyncOpLock("redo", "scene", () => {
                      scene3dActions.redo();
                    })
                  }
                  className="flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Redo2 className="h-2.5 w-2.5 shrink-0" />
                  <span>やり直す</span>
                </button>
              </div>
            </div>
          </div>

          {/* ステータス通知 */}
          <div className="pointer-events-none absolute bottom-2 left-2 max-w-[calc(100%-16px)] break-words rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-2 py-0.5 text-[10px] text-[var(--canvas-hud-fg)]">
            {scene.statusMessage}
          </div>
        </div>

        {/* 右ペイン：インスペクタ（オブジェクト / カメラ / 照明 / 検品） */}
        <aside
          data-scene3d-inspector="true"
          className="flex min-h-[280px] shrink-0 flex-col border-t border-[var(--border-default)] bg-[var(--bg-panel)] lg:min-h-0 lg:shrink lg:border-t-0 lg:border-l"
        >
          <div
            role="tablist"
            aria-label="3D インスペクタタブ"
            data-testid="scene3d-inspector-tabs"
            className="flex shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[10px]"
          >
            {(
              [
                { id: "object", label: "オブジェクト", icon: Box, flexClass: "flex-[1.45]" },
                { id: "camera", label: "カメラ", icon: Camera, flexClass: "flex-1" },
                { id: "lighting", label: "照明", icon: Lightbulb, flexClass: "flex-1" },
                { id: "inspect", label: "検品", icon: ScanSearch, flexClass: "flex-1" },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = inspectorTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabButtonRefs.current[tab.id] = el;
                  }}
                  id={`${instanceId}-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  tabIndex={active ? 0 : -1}
                  aria-selected={active}
                  aria-controls={inspectorTabPanelId}
                  data-testid={`scene3d-inspector-tab-${tab.id}`}
                  data-scene3d-inspector-tab={tab.id}
                  onClick={() => handleSelectInspectorTab(tab.id)}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e)) return;
                    if (
                      e.repeat &&
                      (e.key === "ArrowLeft" ||
                        e.key === "ArrowRight" ||
                        e.key === "Home" ||
                        e.key === "End")
                    ) {
                      e.preventDefault();
                      return;
                    }
                    const curIdx = SCENE3D_INSPECTOR_TAB_IDS.indexOf(tab.id);
                    let nextIdx: number | null = null;
                    if (e.key === "ArrowRight")
                      nextIdx = (curIdx + 1) % SCENE3D_INSPECTOR_TAB_IDS.length;
                    else if (e.key === "ArrowLeft")
                      nextIdx =
                        (curIdx - 1 + SCENE3D_INSPECTOR_TAB_IDS.length) %
                        SCENE3D_INSPECTOR_TAB_IDS.length;
                    else if (e.key === "Home") nextIdx = 0;
                    else if (e.key === "End") nextIdx = SCENE3D_INSPECTOR_TAB_IDS.length - 1;
                    if (nextIdx !== null) {
                      e.preventDefault();
                      const nextTab = SCENE3D_INSPECTOR_TAB_IDS[nextIdx];
                      handleSelectInspectorTab(nextTab);
                      tabButtonRefs.current[nextTab]?.focus();
                    }
                  }}
                  className={`${tab.flexClass} flex min-w-0 items-center justify-center gap-0.5 whitespace-nowrap border-b-2 px-1 py-1.5 font-medium transition-colors ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
                      : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Icon className="h-3 w-3 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div
            ref={inspectorScrollRef}
            id={inspectorTabPanelId}
            role="tabpanel"
            aria-labelledby={`${instanceId}-tab-${inspectorTab}`}
            data-testid="scene3d-inspector-body"
            data-active-tab={inspectorTab}
            className="flex-1 space-y-2 overflow-y-auto p-2"
          >
            {inspectorTab === "object" && selectedObject && (
              <>
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <input
                      ref={(el) => {
                        inputElRefs.current.objectName = el;
                      }}
                      id={objectNameId}
                      type="text"
                      aria-label="オブジェクト名"
                      aria-invalid={fieldErrors.objectName ? "true" : undefined}
                      aria-describedby={fieldErrors.objectName ? objectNameErrId : undefined}
                      disabled={selectedObject.locked}
                      value={objectNameDraft ?? selectedObject.name}
                      onFocus={() =>
                        registerFieldFocus(objectNameId, () =>
                          latestRevertFnsRef.current[objectNameId]?.(),
                        )
                      }
                      onBlur={() => {
                        unregisterFieldFocus(objectNameId);
                        if (revertingTextFieldRef.current.objectName) return;
                        if (objectNameDraft !== null) {
                          const res = validateTextField(objectNameDraft, {
                            label: "オブジェクト名",
                            maxLen: MAX_OBJECT_NAME_LEN,
                            required: true,
                          });
                          if (res.ok) {
                            scene3dActions.renameObject(selectedObject.id, res.value);
                          }
                          setObjectNameDraft(null);
                          setFieldError("objectName", null);
                        }
                      }}
                      onKeyDown={(e) =>
                        guardEditableKeyDown(e, {
                          onEscape: () => latestRevertFnsRef.current[objectNameId]?.(),
                          onEnter: () => {
                            if (objectNameDraft === null) return;
                            const res = validateTextField(objectNameDraft, {
                              label: "オブジェクト名",
                              maxLen: MAX_OBJECT_NAME_LEN,
                              required: true,
                            });
                            if (res.ok) {
                              scene3dActions.renameObject(selectedObject.id, res.value);
                              setObjectNameDraft(null);
                              setFieldError("objectName", null);
                            } else {
                              setFieldError("objectName", res.error);
                            }
                          },
                        })
                      }
                      onChange={(e) => {
                        const raw = e.target.value;
                        setObjectNameDraft(raw);
                        const res = validateTextField(raw, {
                          label: "オブジェクト名",
                          maxLen: MAX_OBJECT_NAME_LEN,
                          required: true,
                        });
                        if (res.ok) {
                          setFieldError("objectName", null);
                          scene3dActions.renameObject(selectedObject.id, res.value);
                          setObjectNameDraft(null);
                        } else {
                          setFieldError("objectName", res.error);
                        }
                      }}
                      className={`min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                        fieldErrors.objectName
                          ? "border-[var(--btn-danger-border)]"
                          : "border-[var(--border-subtle)] focus:border-[var(--accent-focus)]"
                      }`}
                    />
                    <button
                      type="button"
                      disabled={selectedObject.locked}
                      onClick={() =>
                        runWithSyncOpLock("reset-transform", selectedObject.id, () =>
                          scene3dActions.resetObjectTransform(selectedObject.id),
                        )
                      }
                      title="変形を初期化"
                      className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {fieldErrors.objectName && (
                    <div
                      id={objectNameErrId}
                      role="alert"
                      className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {fieldErrors.objectName}
                    </div>
                  )}
                </div>

                {/* 3D 立体文字オプション */}
                {selectedObject.kind === "text3d" && selectedObject.textOptions && (
                  <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                        3D 立体文字設定
                      </span>
                      <button
                        type="button"
                        data-scene3d-inspector-fit-camera="true"
                        onClick={handleFitCamera}
                        className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                      >
                        <Maximize2 className="h-2.5 w-2.5" />
                        <span>全体収め</span>
                      </button>
                    </div>
                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor={text3dInputId}
                        className="text-[10px] text-[var(--text-secondary)]"
                      >
                        表示テキスト
                      </label>
                      <input
                        ref={(el) => {
                          inputElRefs.current.text3d = el;
                        }}
                        id={text3dInputId}
                        type="text"
                        aria-invalid={fieldErrors.text3d ? "true" : undefined}
                        aria-describedby={fieldErrors.text3d ? text3dErrId : undefined}
                        disabled={selectedObject.locked}
                        value={text3dDraft ?? selectedObject.textOptions.text}
                        onFocus={() =>
                          registerFieldFocus(text3dInputId, () =>
                            latestRevertFnsRef.current[text3dInputId]?.(),
                          )
                        }
                        onBlur={() => {
                          unregisterFieldFocus(text3dInputId);
                          if (revertingTextFieldRef.current.text3d) return;
                          if (text3dDraft !== null) {
                            const res = validateTextField(text3dDraft, {
                              label: "表示テキスト",
                              maxLen: MAX_TEXT3D_LEN,
                              required: true,
                            });
                            if (res.ok) {
                              scene3dActions.updateText3D(selectedObject.id, { text: res.value });
                            }
                            setText3dDraft(null);
                            setFieldError("text3d", null);
                          }
                        }}
                        onKeyDown={(e) =>
                          guardEditableKeyDown(e, {
                            onEscape: () => latestRevertFnsRef.current[text3dInputId]?.(),
                            onEnter: () => {
                              if (text3dDraft === null) return;
                              const res = validateTextField(text3dDraft, {
                                label: "表示テキスト",
                                maxLen: MAX_TEXT3D_LEN,
                                required: true,
                              });
                              if (res.ok) {
                                scene3dActions.updateText3D(selectedObject.id, { text: res.value });
                                setText3dDraft(null);
                                setFieldError("text3d", null);
                              } else {
                                setFieldError("text3d", res.error);
                              }
                            },
                          })
                        }
                        onChange={(e) => {
                          const raw = e.target.value;
                          setText3dDraft(raw);
                          const res = validateTextField(raw, {
                            label: "表示テキスト",
                            maxLen: MAX_TEXT3D_LEN,
                            required: true,
                          });
                          if (res.ok) {
                            setFieldError("text3d", null);
                            scene3dActions.updateText3D(selectedObject.id, { text: res.value });
                            setText3dDraft(null);
                          } else {
                            setFieldError("text3d", res.error);
                          }
                        }}
                        className={`rounded-[2px] border bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          fieldErrors.text3d
                            ? "border-[var(--btn-danger-border)]"
                            : "border-[var(--border-subtle)] focus:border-[var(--accent-focus)]"
                        }`}
                      />
                      {fieldErrors.text3d && (
                        <div
                          id={text3dErrId}
                          role="alert"
                          className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                        >
                          {fieldErrors.text3d}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {JP_TEXT3D_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          disabled={selectedObject.locked}
                          data-scene3d-text-preset={preset}
                          onClick={() => {
                            setText3dDraft(null);
                            setFieldError("text3d", null);
                            scene3dActions.updateText3D(selectedObject.id, { text: preset });
                            handleFitCamera();
                          }}
                          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                    <CompactRangeField
                      label="文字高さ"
                      value={selectedObject.textOptions.height}
                      min={0.35}
                      max={2.4}
                      step={0.05}
                      resetToken={`${inspectorTab}:${selectedObject.id}`}
                      registerFieldFocus={registerFieldFocus}
                      unregisterFieldFocus={unregisterFieldFocus}
                      disabled={selectedObject.locked}
                      onChange={(height) =>
                        scene3dActions.updateText3D(selectedObject.id, { height })
                      }
                    />
                  </div>
                )}

                {/* 3D 空間トランスフォーム */}
                <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                      3D 空間変形
                    </span>
                    <button
                      type="button"
                      data-scene3d-stamp-object-kf="true"
                      onClick={() =>
                        runWithSyncOpLock("stamp-object-kf", selectedObject.id, () =>
                          scene3dActions.recordObjectKeyframe(selectedObject.id),
                        )
                      }
                      className="flex items-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
                    >
                      <Diamond className="h-2.5 w-2.5" />
                      <span>KF 打刻</span>
                    </button>
                  </div>

                  <CompactAxisRow
                    label="位置"
                    dataTestIdPrefix="scene3d-pos"
                    x={selectedObject.transform.position.x}
                    y={selectedObject.transform.position.y}
                    z={selectedObject.transform.position.z}
                    min={-25}
                    max={25}
                    step={0.1}
                    resetToken={`${inspectorTab}:${selectedObject.id}`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={selectedObject.locked}
                    onChange={(axis, val) =>
                      scene3dActions.updateObjectTransform(selectedObject.id, {
                        position: { [axis]: val },
                      })
                    }
                  />
                  <CompactAxisRow
                    label="回転"
                    dataTestIdPrefix="scene3d-rot"
                    x={selectedObject.transform.rotationDeg.x}
                    y={selectedObject.transform.rotationDeg.y}
                    z={selectedObject.transform.rotationDeg.z}
                    min={-360}
                    max={360}
                    step={1}
                    resetToken={`${inspectorTab}:${selectedObject.id}`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={selectedObject.locked}
                    onChange={(axis, val) =>
                      scene3dActions.updateObjectTransform(selectedObject.id, {
                        rotationDeg: { [axis]: val },
                      })
                    }
                  />
                  <CompactAxisRow
                    label="拡大縮小"
                    dataTestIdPrefix="scene3d-scale"
                    x={selectedObject.transform.scale.x}
                    y={selectedObject.transform.scale.y}
                    z={selectedObject.transform.scale.z}
                    min={0.05}
                    max={10}
                    step={0.05}
                    resetToken={`${inspectorTab}:${selectedObject.id}`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={selectedObject.locked}
                    onChange={(axis, val) =>
                      scene3dActions.updateObjectTransform(selectedObject.id, {
                        scale: { [axis]: val },
                      })
                    }
                  />
                </div>

                {/* マテリアル PBR / Blinn-Phong */}
                <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                      マテリアル・質感
                    </span>
                    {selectedObject.materialPreset && (
                      <span className="rounded-[2px] bg-[var(--accent-tint)] px-1 py-0.5 text-[10px] text-[var(--text-primary)]">
                        {
                          MATERIAL_PRESETS_3D.find((p) => p.id === selectedObject.materialPreset)
                            ?.label
                        }
                      </span>
                    )}
                  </div>
                  <div
                    data-testid="scene3d-material-preset-pills"
                    className="grid grid-cols-3 gap-1"
                  >
                    {MATERIAL_PRESETS_3D.map((preset) => {
                      const active = selectedObject.materialPreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={selectedObject.locked}
                          data-scene3d-material-preset={preset.id}
                          aria-pressed={active}
                          title={preset.description}
                          onClick={() =>
                            scene3dActions.setObjectMaterialPreset(selectedObject.id, preset.id)
                          }
                          className={`min-w-0 break-words rounded-[2px] border px-1 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] text-[var(--text-secondary)]">ベースカラー</span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="color"
                        aria-label="マテリアルカラー"
                        disabled={selectedObject.locked}
                        value={selectedObject.material.baseColorHex}
                        onChange={(e) =>
                          scene3dActions.updateObjectMaterial(selectedObject.id, {
                            baseColorHex: e.target.value,
                          })
                        }
                        className="h-5 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-100"
                      />
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {selectedObject.material.baseColorHex}
                      </span>
                    </div>
                  </div>

                  <CompactRangeField
                    label="粗さ"
                    value={selectedObject.material.roughness}
                    min={0.04}
                    max={1}
                    step={0.02}
                    resetToken={`${inspectorTab}:${selectedObject.id}`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={selectedObject.locked}
                    onChange={(roughness) =>
                      scene3dActions.updateObjectMaterial(selectedObject.id, { roughness })
                    }
                  />
                  <CompactRangeField
                    label="金属感"
                    value={selectedObject.material.metallic}
                    min={0}
                    max={1}
                    step={0.02}
                    resetToken={`${inspectorTab}:${selectedObject.id}`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={selectedObject.locked}
                    onChange={(metallic) =>
                      scene3dActions.updateObjectMaterial(selectedObject.id, { metallic })
                    }
                  />
                  <CompactRangeField
                    label="不透明度"
                    value={selectedObject.material.opacity}
                    min={0.05}
                    max={1}
                    step={0.02}
                    resetToken={`${inspectorTab}:${selectedObject.id}`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={selectedObject.locked}
                    onChange={(opacity) =>
                      scene3dActions.updateObjectMaterial(selectedObject.id, { opacity })
                    }
                  />
                </div>
              </>
            )}

            {inspectorTab === "object" && !selectedObject && (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-center text-[11px] text-[var(--text-secondary)]">
                シーンツリーから 3D オブジェクトを選択するか、上部ボタンから追加してください。
              </div>
            )}

            {inspectorTab === "object" && (
              <details
                data-testid="scene3d-text-extrusion-details"
                className="group rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
              >
                <summary
                  data-testid="scene3d-text-extrusion-summary"
                  className="flex cursor-pointer list-none items-center justify-between gap-1.5 px-2 py-1.5 text-[10px] font-semibold text-[var(--text-primary)] select-none hover:bg-[var(--bg-hover)]"
                >
                  <span className="min-w-0 break-words">3D 文字の立体厚み</span>
                  <span className="flex shrink-0 items-center gap-1 text-[10px] font-normal text-[var(--text-muted)]">
                    <span>
                      {selectedObject?.kind === "text3d" ? "選択中文字" : "新規文字の既定値"}
                    </span>
                    <ChevronDown className="h-3 w-3 shrink-0 transition-transform group-open:rotate-180" />
                  </span>
                </summary>
                <div
                  data-testid="scene3d-text-extrusion-controls"
                  className="space-y-1.5 border-t border-[var(--border-subtle)] p-2"
                >
                  <CompactRangeField
                    label="押し出し厚み"
                    dataTestId="scene3d-text-extrude-depth-slider"
                    value={activeTextExtrusion.extrudeDepth}
                    min={0}
                    max={24}
                    step={1}
                    precision={0}
                    integer
                    unit="層"
                    resetToken={`${inspectorTab}:${selectedObject?.id ?? "default"}`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={Boolean(selectedObject?.kind === "text3d" && selectedObject.locked)}
                    onChange={(extrudeDepth) => {
                      if (selectedObject?.kind === "text3d") {
                        scene3dActions.updateText3DExtrusion(selectedObject.id, { extrudeDepth });
                        const mappedDepth = Number((0.08 + (extrudeDepth / 24) * 1.12).toFixed(2));
                        scene3dActions.updateText3D(selectedObject.id, { depth: mappedDepth });
                      } else {
                        scene3dActions.updateDefaultText3DExtrusion({ extrudeDepth });
                      }
                    }}
                  />
                  <CompactRangeField
                    label="側面の陰影"
                    dataTestId="scene3d-text-side-shade-slider"
                    value={activeTextExtrusion.sideShade}
                    min={0}
                    max={1}
                    step={0.02}
                    resetToken={`${inspectorTab}:${selectedObject?.id ?? "default"}`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={Boolean(selectedObject?.kind === "text3d" && selectedObject.locked)}
                    onChange={(sideShade) => {
                      if (selectedObject?.kind === "text3d") {
                        scene3dActions.updateText3DExtrusion(selectedObject.id, { sideShade });
                      } else {
                        scene3dActions.updateDefaultText3DExtrusion({ sideShade });
                      }
                    }}
                  />
                  <CompactRangeField
                    label="輪郭の光彩"
                    dataTestId="scene3d-text-rim-glow-slider"
                    value={activeTextExtrusion.rimGlow}
                    min={0}
                    max={1}
                    step={0.02}
                    resetToken={`${inspectorTab}:${selectedObject?.id ?? "default"}`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={Boolean(selectedObject?.kind === "text3d" && selectedObject.locked)}
                    onChange={(rimGlow) => {
                      if (selectedObject?.kind === "text3d") {
                        scene3dActions.updateText3DExtrusion(selectedObject.id, { rimGlow });
                      } else {
                        scene3dActions.updateDefaultText3DExtrusion({ rimGlow });
                      }
                    }}
                  />
                </div>
              </details>
            )}

            {inspectorTab === "camera" && (
              <div className="space-y-2">
                <div
                  data-testid="scene3d-camera-controls-card"
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                      3D カメラ制御
                    </span>
                    <button
                      type="button"
                      data-scene3d-stamp-camera-kf="true"
                      title="現在時刻に多点カメラ軌跡キーフレームを追加"
                      aria-label="現在時刻に多点カメラ軌跡キーフレームを追加"
                      onClick={() =>
                        runWithSyncOpLock("stamp-camera-kf", "camera", () =>
                          scene3dActions.recordCameraKeyframe(),
                        )
                      }
                      className="flex items-center gap-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                    >
                      <Diamond className="h-2.5 w-2.5" />
                      <span>軌跡キー</span>
                    </button>
                  </div>

                  <CompactRangeField
                    label="画角"
                    dataTestId="scene3d-cam-fov"
                    value={scene.camera.fovDeg}
                    min={15}
                    max={110}
                    step={1}
                    unit="°"
                    precision={0}
                    resetToken={`${inspectorTab}:camera`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(fovDeg) => scene3dActions.updateCamera({ fovDeg })}
                  />
                  <CompactRangeField
                    label="カメラ距離"
                    dataTestId="scene3d-cam-distance"
                    value={scene.camera.distance}
                    min={1.0}
                    max={25}
                    step={0.1}
                    resetToken={`${inspectorTab}:camera`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(distance) => scene3dActions.updateCamera({ distance })}
                  />
                  <CompactRangeField
                    label="水平角"
                    dataTestId="scene3d-cam-yaw"
                    value={scene.camera.yawDeg}
                    min={-180}
                    max={180}
                    step={1}
                    unit="°"
                    precision={1}
                    resetToken={`${inspectorTab}:camera`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(yawDeg) => scene3dActions.updateCamera({ yawDeg })}
                  />
                  <CompactRangeField
                    label="上下角"
                    dataTestId="scene3d-cam-pitch"
                    value={scene.camera.pitchDeg}
                    min={-85}
                    max={85}
                    step={1}
                    unit="°"
                    precision={1}
                    resetToken={`${inspectorTab}:camera`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(pitchDeg) => scene3dActions.updateCamera({ pitchDeg })}
                  />
                  <CompactAxisRow
                    label="注視点"
                    dataTestIdPrefix="scene3d-cam-target"
                    x={scene.camera.target.x}
                    y={scene.camera.target.y}
                    z={scene.camera.target.z}
                    min={-20}
                    max={20}
                    step={0.1}
                    resetToken={`${inspectorTab}:camera`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(axis, val) =>
                      scene3dActions.updateCamera({ target: { [axis]: val } })
                    }
                  />
                </div>

                {/* 自作カメラ構図ブックマーク */}
                <div
                  data-testid="scene3d-camera-bookmarks-card"
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                      <span>構図ブックマーク</span>
                      <span
                        data-testid="scene3d-camera-bookmarks-count"
                        className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] font-mono tabular-nums text-[var(--text-secondary)]"
                      >
                        {rigPresetState.cameraBookmarks.length}
                      </span>
                    </span>
                    <button
                      type="button"
                      data-testid="scene3d-cam-fav-filter"
                      aria-pressed={camFavOnly}
                      onClick={() => setCamFavOnly((v) => !v)}
                      className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
                        camFavOnly
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <Star className={`h-2.5 w-2.5 ${camFavOnly ? "fill-current" : ""}`} />
                      <span className="tabular-nums">{camFavCount}</span>
                    </button>
                  </div>

                  {rigFeedback && inspectorTab === "camera" && (
                    <div
                      role={rigFeedback.tone === "error" ? "alert" : "status"}
                      aria-live={rigFeedback.tone === "error" ? "assertive" : "polite"}
                      data-testid="scene3d-rig-feedback"
                      className={`min-w-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${RIG_FEEDBACK_TONE_CLASS[rigFeedback.tone]}`}
                    >
                      {rigFeedback.message}
                    </div>
                  )}

                  <div className="flex items-center gap-1">
                    <input
                      ref={(el) => {
                        inputElRefs.current.camBookmarkName = el;
                      }}
                      id={camBookmarkNameId}
                      type="text"
                      value={camBookmarkName}
                      aria-invalid={fieldErrors.camBookmarkName ? "true" : undefined}
                      aria-describedby={
                        fieldErrors.camBookmarkName ? camBookmarkNameErrId : undefined
                      }
                      onFocus={() => {
                        focusStartValuesRef.current.camBookmarkName = camBookmarkName;
                        registerFieldFocus(camBookmarkNameId, () =>
                          latestRevertFnsRef.current[camBookmarkNameId]?.(),
                        );
                      }}
                      onBlur={() => unregisterFieldFocus(camBookmarkNameId)}
                      onChange={(e) => {
                        setCamBookmarkName(e.target.value);
                        if (fieldErrors.camBookmarkName) {
                          setFieldError("camBookmarkName", null);
                        }
                      }}
                      onKeyDown={(e) =>
                        guardEditableKeyDown(e, {
                          onEnter: handleSaveCameraBookmark,
                          onEscape: () => latestRevertFnsRef.current[camBookmarkNameId]?.(),
                        })
                      }
                      placeholder="構図名（例：正面ヒーロー）"
                      aria-label="保存するカメラ構図名"
                      data-testid="scene3d-cam-bookmark-name"
                      className={`h-[22px] min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                        fieldErrors.camBookmarkName
                          ? "border-[var(--btn-danger-border)]"
                          : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                      }`}
                    />
                    <button
                      type="button"
                      data-testid="scene3d-cam-bookmark-save"
                      onClick={handleSaveCameraBookmark}
                      className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Save className="h-3 w-3 shrink-0" />
                      <span>構図保存</span>
                    </button>
                  </div>
                  {fieldErrors.camBookmarkName && (
                    <div
                      id={camBookmarkNameErrId}
                      role="alert"
                      className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {fieldErrors.camBookmarkName}
                    </div>
                  )}
                  <input
                    ref={(el) => {
                      inputElRefs.current.camBookmarkMemo = el;
                    }}
                    id={camBookmarkMemoId}
                    type="text"
                    value={camBookmarkMemo}
                    aria-invalid={fieldErrors.camBookmarkMemo ? "true" : undefined}
                    aria-describedby={
                      fieldErrors.camBookmarkMemo ? camBookmarkMemoErrId : undefined
                    }
                    onFocus={() => {
                      focusStartValuesRef.current.camBookmarkMemo = camBookmarkMemo;
                      registerFieldFocus(camBookmarkMemoId, () =>
                        latestRevertFnsRef.current[camBookmarkMemoId]?.(),
                      );
                    }}
                    onBlur={() => unregisterFieldFocus(camBookmarkMemoId)}
                    onKeyDown={(e) =>
                      guardEditableKeyDown(e, {
                        onEscape: () => latestRevertFnsRef.current[camBookmarkMemoId]?.(),
                      })
                    }
                    onChange={(e) => {
                      setCamBookmarkMemo(e.target.value);
                      if (fieldErrors.camBookmarkMemo) {
                        setFieldError("camBookmarkMemo", null);
                      }
                    }}
                    placeholder="メモ（任意：カット用途など）"
                    aria-label="カメラ構図のメモ"
                    data-testid="scene3d-cam-bookmark-memo"
                    className={`h-[20px] w-full rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                      fieldErrors.camBookmarkMemo
                        ? "border-[var(--btn-danger-border)]"
                        : "border-[var(--border-subtle)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  {fieldErrors.camBookmarkMemo && (
                    <div
                      id={camBookmarkMemoErrId}
                      role="alert"
                      className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {fieldErrors.camBookmarkMemo}
                    </div>
                  )}
                  <label className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5">
                    <Search className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]" />
                    <input
                      ref={(el) => {
                        inputElRefs.current.camBookmarkQuery = el;
                      }}
                      id={camBookmarkSearchId}
                      type="search"
                      value={camBookmarkQuery}
                      onFocus={() => {
                        focusStartValuesRef.current.camBookmarkQuery = camBookmarkQuery;
                        registerFieldFocus(camBookmarkSearchId, () =>
                          latestRevertFnsRef.current[camBookmarkSearchId]?.(),
                        );
                      }}
                      onBlur={() => unregisterFieldFocus(camBookmarkSearchId)}
                      onKeyDown={(e) =>
                        guardEditableKeyDown(e, {
                          onEscape: () => latestRevertFnsRef.current[camBookmarkSearchId]?.(),
                        })
                      }
                      onChange={(e) => setCamBookmarkQuery(e.target.value)}
                      placeholder="構図を検索"
                      aria-label="保存済みカメラ構図を検索"
                      data-testid="scene3d-cam-bookmark-search"
                      className="min-w-0 flex-1 bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                  </label>

                  {visibleCameraBookmarks.length === 0 ? (
                    <div
                      data-testid="scene3d-cam-bookmarks-empty"
                      className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
                    >
                      {rigPresetState.cameraBookmarks.length === 0
                        ? "保存済みの構図はありません。"
                        : "条件に一致する構図がありません。"}
                    </div>
                  ) : (
                    <div
                      data-testid="scene3d-cam-bookmarks-list"
                      className="max-h-36 space-y-1 overflow-y-auto pr-0.5"
                    >
                      {(() => {
                        const seenCamKeys = new Map<string, number>();
                        return visibleCameraBookmarks.map((bm) => {
                          const isFav = rigFavSet.has(bm.id);
                          return (
                            <div
                              key={makeUniqueReactKey(seenCamKeys, bm.id)}
                              data-testid="scene3d-cam-bookmark-item"
                              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px]"
                            >
                              <div className="flex items-start justify-between gap-1">
                                <div className="flex min-w-0 items-start gap-1">
                                  <button
                                    type="button"
                                    aria-label={`${bm.name} のお気に入り切替`}
                                    aria-pressed={isFav}
                                    data-testid="scene3d-cam-bookmark-fav-btn"
                                    onClick={() => handleToggleRigFavorite(bm.id)}
                                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] hover:bg-[var(--bg-hover)] ${
                                      isFav
                                        ? "text-[var(--tone-amber-fg)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                  >
                                    <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                                  </button>
                                  <span className="min-w-0 break-words font-medium text-[var(--text-primary)]">
                                    {bm.name}
                                  </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    data-testid="scene3d-cam-bookmark-apply"
                                    onClick={() => handleApplyCameraBookmark(bm)}
                                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                                  >
                                    切替
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`${bm.name} を削除`}
                                    data-testid="scene3d-cam-bookmark-delete"
                                    onClick={() => handleDeleteCameraBookmark(bm)}
                                    className="rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)]"
                                  >
                                    <Trash2 className="h-2.5 w-2.5" />
                                  </button>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-1 pl-5 text-[10px] text-[var(--text-muted)] tabular-nums">
                                <span className="min-w-0 break-words">{bm.memo || "メモなし"}</span>
                                <span className="shrink-0 font-mono">
                                  {bm.camera.fovDeg.toFixed(0)}° / {bm.camera.distance.toFixed(1)}
                                </span>
                              </div>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  )}
                </div>

                {/* 被写界深度（カメラボケ） */}
                <div
                  data-testid="scene3d-dof-card"
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                      被写界深度（カメラボケ）
                    </span>
                    <label className="flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        data-testid="scene3d-dof-enabled-toggle"
                        checked={scene.dof.enabled}
                        onChange={(e) =>
                          scene3dActions.updateDof({
                            enabled: e.target.checked,
                            blurRadius:
                              e.target.checked && scene.dof.blurRadius < 0.5
                                ? 4.0
                                : scene.dof.blurRadius,
                          })
                        }
                      />
                      <span>有効</span>
                    </label>
                  </div>

                  <div data-testid="scene3d-dof-presets" className="grid grid-cols-2 gap-1">
                    {SCENE3D_DOF_PRESETS.map((preset) => {
                      const active =
                        scene.dof.enabled === preset.config.enabled &&
                        Math.abs(scene.dof.blurRadius - preset.config.blurRadius) < 0.25 &&
                        Math.abs(scene.dof.focusRange - preset.config.focusRange) < 0.1;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          data-scene3d-dof-preset={preset.id}
                          aria-pressed={active}
                          title={preset.description}
                          onClick={() => scene3dActions.applyDofPreset(preset.id)}
                          className={`min-w-0 break-words rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium transition-colors ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-between gap-1">
                    <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        data-testid="scene3d-dof-autofocus-toggle"
                        disabled={!scene.dof.enabled}
                        checked={scene.dof.autoFocusSubject}
                        onChange={(e) =>
                          scene3dActions.updateDof({ autoFocusSubject: e.target.checked })
                        }
                      />
                      <span>自動ピント合わせ（被写体中心へ追従）</span>
                    </label>
                    <span
                      data-testid="scene3d-dof-resolved-focus"
                      className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]"
                    >
                      {resolvedDofFocusDistance.toFixed(1)}m
                    </span>
                  </div>

                  <CompactRangeField
                    label="ピント距離"
                    dataTestId="scene3d-dof-focus-distance-slider"
                    value={
                      scene.dof.autoFocusSubject
                        ? resolvedDofFocusDistance
                        : scene.dof.focusDistance
                    }
                    min={0.5}
                    max={30}
                    step={0.1}
                    precision={1}
                    resetToken={`${inspectorTab}:dof`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={!scene.dof.enabled || scene.dof.autoFocusSubject}
                    onChange={(focusDistance) =>
                      scene3dActions.updateDof({ focusDistance, autoFocusSubject: false })
                    }
                  />
                  <CompactRangeField
                    label="ピント幅"
                    dataTestId="scene3d-dof-focus-range-slider"
                    value={scene.dof.focusRange}
                    min={0.1}
                    max={10}
                    step={0.05}
                    precision={2}
                    resetToken={`${inspectorTab}:dof`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={!scene.dof.enabled}
                    onChange={(focusRange) => scene3dActions.updateDof({ focusRange })}
                  />
                  <CompactRangeField
                    label="ボケ強度"
                    dataTestId="scene3d-dof-blur-radius-slider"
                    value={scene.dof.blurRadius}
                    min={0}
                    max={24}
                    step={0.5}
                    unit="px"
                    precision={1}
                    resetToken={`${inspectorTab}:dof`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={!scene.dof.enabled}
                    onChange={(blurRadius) => scene3dActions.updateDof({ blurRadius })}
                  />
                  <p className="text-[10px] leading-tight text-[var(--text-muted)]">
                    {scene.dof.enabled
                      ? `Z深度ベースボケ有効（ピント面 ${resolvedDofFocusDistance.toFixed(1)} · 幅 ${scene.dof.focusRange.toFixed(2)} · 半径 ${scene.dof.blurRadius.toFixed(1)}px）`
                      : getScene3DDofPreset("sharp").description}
                  </p>
                </div>

                {/* マルチカメラ・カット割りコントロール */}
                <div
                  data-testid="scene3d-camcut-card"
                  className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                      マルチカメラ・カット割り
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                      {scene.cameraKeyframes.length} 点
                    </span>
                  </div>

                  <button
                    type="button"
                    data-testid="scene3d-apply-3angle-cut-preset"
                    onClick={() => scene3dActions.applyMultiAngleCutPreset()}
                    className="w-full rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-left text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    3アングル・カット割り（正面→斜めアップ→俯瞰）
                  </button>

                  {scene.cameraKeyframes.length === 0 ? (
                    <p className="text-[10px] leading-relaxed text-[var(--text-muted)]">
                      「軌跡キー」または上のカット割りプリセットで複数アングルを登録すると、各点で「滑らか移動」と「瞬時カット（ホールド）」を使い分けられます。
                    </p>
                  ) : (
                    <div
                      data-testid="scene3d-camera-kf-list"
                      className="max-h-36 space-y-1 overflow-y-auto pr-0.5"
                    >
                      {(() => {
                        const seenCamKfKeys = new Map<string, number>();
                        return scene.cameraKeyframes.map((kf, idx) => (
                          <div
                            key={makeUniqueReactKey(seenCamKfKeys, `cam-kf-${kf.timeMs}`)}
                            className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px]"
                          >
                            <button
                              type="button"
                              onClick={() => scene3dActions.setCurrentTimeMs(kf.timeMs)}
                              className="flex min-w-0 items-center gap-1 text-left font-mono tabular-nums text-[var(--text-primary)] hover:underline"
                            >
                              <span className="text-[var(--text-muted)]">#{idx + 1}</span>
                              <span>{formatTimecode(kf.timeMs)}</span>
                            </button>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                data-scene3d-cam-kf-hold={kf.timeMs}
                                aria-pressed={Boolean(kf.hold)}
                                title={
                                  kf.hold
                                    ? "瞬時カット（ホールド）: 次キーフレーム直前まで姿勢を維持し瞬時に切替"
                                    : "滑らか移動: 次キーフレームへ滑らかにカメラ移動"
                                }
                                onClick={() =>
                                  scene3dActions.setCameraKeyframeHold(kf.timeMs, !kf.hold)
                                }
                                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                                  kf.hold
                                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                              >
                                {kf.hold ? "瞬時カット" : "滑らか移動"}
                              </button>
                              <button
                                type="button"
                                aria-label={`${formatTimecode(kf.timeMs)} のカメラキーフレームを削除`}
                                onClick={() => scene3dActions.removeCameraKeyframeAt(kf.timeMs)}
                                className="rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              >
                                <Trash2 className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          </div>
                        ));
                      })()}
                    </div>
                  )}
                </div>

                <Scene3DCameraAovPanel
                  mode="camera"
                  projectId={projectId}
                  storage={cameraAovStorage}
                  currentCamera={evaluatedFrame.camera}
                  lighting={scene.lighting}
                  objects={aovObjectProxies}
                  onApplyCameraPose={(nextCam) => scene3dActions.updateCamera(nextCam)}
                  onSelectViewportShading={(nextMode) => scene3dActions.setShadingMode(nextMode)}
                />
              </div>
            )}

            {inspectorTab === "lighting" && (
              <div className="space-y-2">
                <div
                  data-testid="scene3d-lighting-preset-card"
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                      スタジオ照明プリセット
                    </span>
                    <span className="min-w-0 break-words text-[10px] text-[var(--text-muted)]">
                      {activeLightingRig.label}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {STUDIO_LIGHTING_RIGS.map((rig) => {
                      const active = !scene.useCustomLighting && scene.lightingRigId === rig.id;
                      return (
                        <button
                          key={rig.id}
                          type="button"
                          aria-pressed={active}
                          title={rig.description}
                          onClick={() => scene3dActions.setLightingRig(rig.id)}
                          className={`min-w-0 break-words rounded-[2px] border px-1.5 py-0.5 text-left text-[10px] font-medium ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {rig.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[10px] leading-tight text-[var(--text-muted)]">
                    {activeLightingRig.description}
                  </p>
                </div>

                {/* 自作スタジオ照明リグ（既定 5 種は削除保護） */}
                <div
                  data-testid="scene3d-custom-lighting-card"
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                      <span>自作照明リグ</span>
                      <span
                        data-testid="scene3d-custom-lighting-count"
                        className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] font-mono tabular-nums text-[var(--text-secondary)]"
                      >
                        {rigPresetState.customLightingRigs.length}
                      </span>
                    </span>
                    <button
                      type="button"
                      data-testid="scene3d-light-fav-filter"
                      aria-pressed={lightFavOnly}
                      onClick={() => setLightFavOnly((v) => !v)}
                      className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
                        lightFavOnly
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <Star className={`h-2.5 w-2.5 ${lightFavOnly ? "fill-current" : ""}`} />
                      <span className="tabular-nums">{lightFavCount}</span>
                    </button>
                  </div>

                  {rigFeedback && inspectorTab === "lighting" && (
                    <div
                      role={rigFeedback.tone === "error" ? "alert" : "status"}
                      aria-live={rigFeedback.tone === "error" ? "assertive" : "polite"}
                      data-testid="scene3d-rig-feedback"
                      className={`min-w-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${RIG_FEEDBACK_TONE_CLASS[rigFeedback.tone]}`}
                    >
                      {rigFeedback.message}
                    </div>
                  )}

                  <div className="flex items-center gap-1">
                    <input
                      ref={(el) => {
                        inputElRefs.current.lightRigName = el;
                      }}
                      id={lightRigNameId}
                      type="text"
                      value={lightRigName}
                      aria-invalid={fieldErrors.lightRigName ? "true" : undefined}
                      aria-describedby={fieldErrors.lightRigName ? lightRigNameErrId : undefined}
                      onFocus={() => {
                        focusStartValuesRef.current.lightRigName = lightRigName;
                        registerFieldFocus(lightRigNameId, () =>
                          latestRevertFnsRef.current[lightRigNameId]?.(),
                        );
                      }}
                      onBlur={() => unregisterFieldFocus(lightRigNameId)}
                      onChange={(e) => {
                        setLightRigName(e.target.value);
                        if (fieldErrors.lightRigName) {
                          setFieldError("lightRigName", null);
                        }
                      }}
                      onKeyDown={(e) =>
                        guardEditableKeyDown(e, {
                          onEnter: handleSaveCustomLightingRig,
                          onEscape: () => latestRevertFnsRef.current[lightRigNameId]?.(),
                        })
                      }
                      placeholder="照明名（例：金属強リム）"
                      aria-label="保存する自作照明リグ名"
                      data-testid="scene3d-light-rig-name"
                      className={`h-[22px] min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                        fieldErrors.lightRigName
                          ? "border-[var(--btn-danger-border)]"
                          : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                      }`}
                    />
                    <button
                      type="button"
                      data-testid="scene3d-light-rig-save"
                      onClick={handleSaveCustomLightingRig}
                      className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Save className="h-3 w-3 shrink-0" />
                      <span>照明保存</span>
                    </button>
                  </div>
                  {fieldErrors.lightRigName && (
                    <div
                      id={lightRigNameErrId}
                      role="alert"
                      className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {fieldErrors.lightRigName}
                    </div>
                  )}
                  <input
                    ref={(el) => {
                      inputElRefs.current.lightRigMemo = el;
                    }}
                    id={lightRigMemoId}
                    type="text"
                    value={lightRigMemo}
                    aria-invalid={fieldErrors.lightRigMemo ? "true" : undefined}
                    aria-describedby={fieldErrors.lightRigMemo ? lightRigMemoErrId : undefined}
                    onFocus={() => {
                      focusStartValuesRef.current.lightRigMemo = lightRigMemo;
                      registerFieldFocus(lightRigMemoId, () =>
                        latestRevertFnsRef.current[lightRigMemoId]?.(),
                      );
                    }}
                    onBlur={() => unregisterFieldFocus(lightRigMemoId)}
                    onKeyDown={(e) =>
                      guardEditableKeyDown(e, {
                        onEscape: () => latestRevertFnsRef.current[lightRigMemoId]?.(),
                      })
                    }
                    onChange={(e) => {
                      setLightRigMemo(e.target.value);
                      if (fieldErrors.lightRigMemo) {
                        setFieldError("lightRigMemo", null);
                      }
                    }}
                    placeholder="メモ（任意：商品撮影・ロゴ用など）"
                    aria-label="自作照明リグのメモ"
                    data-testid="scene3d-light-rig-memo"
                    className={`h-[20px] w-full rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                      fieldErrors.lightRigMemo
                        ? "border-[var(--btn-danger-border)]"
                        : "border-[var(--border-subtle)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  {fieldErrors.lightRigMemo && (
                    <div
                      id={lightRigMemoErrId}
                      role="alert"
                      className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {fieldErrors.lightRigMemo}
                    </div>
                  )}
                  <label className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5">
                    <Search className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]" />
                    <input
                      ref={(el) => {
                        inputElRefs.current.lightRigQuery = el;
                      }}
                      id={lightRigSearchId}
                      type="search"
                      value={lightRigQuery}
                      onFocus={() => {
                        focusStartValuesRef.current.lightRigQuery = lightRigQuery;
                        registerFieldFocus(lightRigSearchId, () =>
                          latestRevertFnsRef.current[lightRigSearchId]?.(),
                        );
                      }}
                      onBlur={() => unregisterFieldFocus(lightRigSearchId)}
                      onKeyDown={(e) =>
                        guardEditableKeyDown(e, {
                          onEscape: () => latestRevertFnsRef.current[lightRigSearchId]?.(),
                        })
                      }
                      onChange={(e) => setLightRigQuery(e.target.value)}
                      placeholder="自作照明を検索"
                      aria-label="自作スタジオ照明リグを検索"
                      data-testid="scene3d-light-rig-search"
                      className="min-w-0 flex-1 bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                  </label>

                  {visibleCustomLightingRigs.length === 0 ? (
                    <div
                      data-testid="scene3d-custom-lighting-empty"
                      className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
                    >
                      {rigPresetState.customLightingRigs.length === 0
                        ? "保存済みの自作照明はありません（既定5種は保護されます）。"
                        : "条件に一致する自作照明がありません。"}
                    </div>
                  ) : (
                    <div
                      data-testid="scene3d-custom-lighting-list"
                      className="max-h-36 space-y-1 overflow-y-auto pr-0.5"
                    >
                      {(() => {
                        const seenRigKeys = new Map<string, number>();
                        return visibleCustomLightingRigs.map((custom) => {
                          const isFav = rigFavSet.has(custom.id);
                          const baseSpec = getStudioLightingRig(custom.baseRigId);
                          return (
                            <div
                              key={makeUniqueReactKey(seenRigKeys, custom.id)}
                              data-testid="scene3d-custom-lighting-item"
                              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px]"
                            >
                              <div className="flex items-start justify-between gap-1">
                                <div className="flex min-w-0 items-start gap-1">
                                  <button
                                    type="button"
                                    aria-label={`${custom.name} のお気に入り切替`}
                                    aria-pressed={isFav}
                                    data-testid="scene3d-custom-lighting-fav-btn"
                                    onClick={() => handleToggleRigFavorite(custom.id)}
                                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] hover:bg-[var(--bg-hover)] ${
                                      isFav
                                        ? "text-[var(--tone-amber-fg)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                  >
                                    <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                                  </button>
                                  <span className="min-w-0 break-words font-medium text-[var(--text-primary)]">
                                    {custom.name}
                                  </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    data-testid="scene3d-custom-lighting-apply"
                                    onClick={() => handleApplyCustomLightingRig(custom)}
                                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                                  >
                                    適用
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`${custom.name} を削除`}
                                    data-testid="scene3d-custom-lighting-delete"
                                    onClick={() => handleDeleteCustomLightingRig(custom)}
                                    className="rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)]"
                                  >
                                    <Trash2 className="h-2.5 w-2.5" />
                                  </button>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-1 pl-5 text-[10px] text-[var(--text-muted)]">
                                <span className="min-w-0 break-words">
                                  {custom.memo || "メモなし"}
                                </span>
                                <span className="shrink-0">{baseSpec.shortLabel}</span>
                              </div>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  )}
                </div>

                {/* 3D シーン構成仕様書 & カメラ・照明リグパック共有 */}
                <div
                  data-testid="scene3d-spec-share-card"
                  className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                >
                  <button
                    type="button"
                    aria-expanded={specShareOpen}
                    aria-controls={specShareBodyId}
                    data-testid="scene3d-spec-share-toggle"
                    onClick={() => setSpecShareOpen((v) => !v)}
                    className="flex w-full items-center justify-between gap-1 px-2 py-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <span className="flex items-center gap-1">
                      <FileJson className="h-3 w-3 shrink-0" />
                      <span>構成仕様書・共有パック</span>
                    </span>
                    {specShareOpen ? (
                      <ChevronDown className="h-3 w-3 shrink-0" />
                    ) : (
                      <ChevronRight className="h-3 w-3 shrink-0" />
                    )}
                  </button>

                  {specShareOpen && (
                    <div
                      id={specShareBodyId}
                      data-testid="scene3d-spec-share-body"
                      className="space-y-1.5 border-t border-[var(--border-subtle)] p-2"
                    >
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          data-testid="scene3d-spec-export-md"
                          onClick={() => {
                            void handleGenerateSpecMarkdown(false);
                          }}
                          className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <FileText className="h-3 w-3 shrink-0" />
                          <span>仕様書 MD</span>
                        </button>
                        <button
                          type="button"
                          data-testid="scene3d-spec-export-csv"
                          onClick={() => {
                            void handleGenerateSpecCsv(false);
                          }}
                          className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <Download className="h-3 w-3 shrink-0" />
                          <span>仕様書 CSV</span>
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          disabled={
                            rigPresetState.cameraBookmarks.length === 0 &&
                            rigPresetState.customLightingRigs.length === 0
                          }
                          data-testid="scene3d-rig-export-json"
                          onClick={() => {
                            void handleExportRigPackJson(false);
                          }}
                          className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${RIG_DISABLED_BTN_CLASS}`}
                        >
                          <Copy className="h-3 w-3 shrink-0" />
                          <span>JSON 書出</span>
                        </button>
                        <button
                          type="button"
                          disabled={
                            rigPresetState.cameraBookmarks.length === 0 &&
                            rigPresetState.customLightingRigs.length === 0
                          }
                          data-testid="scene3d-rig-download-json"
                          onClick={() => {
                            void handleExportRigPackJson(true);
                          }}
                          className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${RIG_DISABLED_BTN_CLASS}`}
                        >
                          <Download className="h-3 w-3 shrink-0" />
                          <span>パック保存</span>
                        </button>
                      </div>
                      <div className="flex items-center gap-1">
                        <label className="flex min-w-0 flex-1 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                          <span className="shrink-0">重複時</span>
                          <select
                            value={rigDuplicateMode}
                            onChange={(e) =>
                              setRigDuplicateMode(e.target.value as Scene3DDuplicateMode)
                            }
                            aria-label="重複リグの取り込み方法"
                            data-testid="scene3d-rig-duplicate-mode"
                            className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                          >
                            <option value="skip">スキップ</option>
                            <option value="rename">別名追加</option>
                            <option value="overwrite">上書き</option>
                          </select>
                        </label>
                        <input
                          ref={rigFileInputRef}
                          type="file"
                          accept=".json,application/json"
                          className="hidden"
                          aria-label="リグパック JSON ファイルを選択"
                          onChange={(e) => {
                            void handleImportRigPackFile(e);
                          }}
                        />
                        <button
                          type="button"
                          data-testid="scene3d-rig-file-btn"
                          onClick={() => rigFileInputRef.current?.click()}
                          className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <Upload className="h-3 w-3 shrink-0" />
                          <span>ファイル</span>
                        </button>
                      </div>
                      <textarea
                        ref={(el) => {
                          inputElRefs.current.specExchangeText = el;
                        }}
                        id={specTextareaId}
                        value={specExchangeText}
                        aria-invalid={fieldErrors.specExchangeText ? "true" : undefined}
                        aria-describedby={
                          fieldErrors.specExchangeText ? specTextareaErrId : undefined
                        }
                        onFocus={() => {
                          focusStartValuesRef.current.specExchangeText = specExchangeText;
                          registerFieldFocus(specTextareaId, () =>
                            latestRevertFnsRef.current[specTextareaId]?.(),
                          );
                        }}
                        onBlur={() => unregisterFieldFocus(specTextareaId)}
                        onKeyDown={(e) =>
                          guardEditableKeyDown(e, {
                            onEscape: () => latestRevertFnsRef.current[specTextareaId]?.(),
                          })
                        }
                        onChange={(e) => {
                          setSpecExchangeText(e.target.value);
                          if (fieldErrors.specExchangeText) {
                            setFieldError("specExchangeText", null);
                          }
                        }}
                        rows={4}
                        placeholder={
                          specPreviewFormat === "markdown"
                            ? "仕様書 Markdown または取り込む JSON を表示"
                            : specPreviewFormat === "csv"
                              ? "BOM付 CSV を表示"
                              : "共有用 JSON パックを表示・貼り付け"
                        }
                        aria-label="構成仕様書または共有パックテキスト"
                        data-testid="scene3d-spec-share-textarea"
                        className={`w-full rounded-[2px] border bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                          fieldErrors.specExchangeText
                            ? "border-[var(--btn-danger-border)]"
                            : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                        }`}
                      />
                      {fieldErrors.specExchangeText && (
                        <div
                          id={specTextareaErrId}
                          role="alert"
                          className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                        >
                          {fieldErrors.specExchangeText}
                        </div>
                      )}
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          disabled={specExchangeText.trim().length === 0}
                          data-testid="scene3d-rig-import-json"
                          onClick={() => handleImportRigPackText(specExchangeText)}
                          className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${RIG_DISABLED_BTN_CLASS}`}
                        >
                          <Upload className="h-3 w-3 shrink-0" />
                          <span>JSON 取込</span>
                        </button>
                        <button
                          type="button"
                          data-testid="scene3d-spec-download-current"
                          onClick={() => {
                            if (specPreviewFormat === "csv") {
                              void handleGenerateSpecCsv(true);
                            } else {
                              void handleGenerateSpecMarkdown(true);
                            }
                          }}
                          className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <Download className="h-3 w-3 shrink-0" />
                          <span>仕様書保存</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* スタジオ HDRI 環境映り込み（ソフトボックス／暖色サンセット／ネオン夜景／自然光） */}
                <div
                  data-testid="scene3d-studio-env-card"
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                      スタジオ環境映り込み (HDRI)
                    </span>
                    <span className="min-w-0 break-words text-[10px] text-[var(--text-muted)]">
                      {activeStudioEnvPreset.label}
                    </span>
                  </div>
                  <div data-testid="scene3d-studio-env-presets" className="grid grid-cols-2 gap-1">
                    {STUDIO_ENV_PRESETS.map((preset) => {
                      const active = scene.environment.environmentPreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          data-scene3d-env-preset={preset.id}
                          aria-pressed={active}
                          title={preset.description}
                          onClick={() => scene3dActions.setStudioEnvPreset(preset.id)}
                          className={`flex min-w-0 items-center gap-1.5 rounded-[2px] border px-1.5 py-0.5 text-left text-[10px] font-medium transition-colors ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="h-2.5 w-2.5 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                            style={{ background: preset.swatchStyle }}
                          />
                          <span className="min-w-0 break-words">{preset.shortLabel}</span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[10px] leading-tight text-[var(--text-muted)]">
                    {activeStudioEnvPreset.description}
                  </p>
                  <CompactRangeField
                    label="環境映り込み強度"
                    dataTestId="scene3d-env-intensity-slider"
                    value={scene.environment.environmentIntensity}
                    min={0}
                    max={2}
                    step={0.05}
                    resetToken={`${inspectorTab}:env`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    disabled={scene.environment.environmentPreset === "none"}
                    onChange={(environmentIntensity) =>
                      scene3dActions.updateEnvironment({ environmentIntensity })
                    }
                  />
                  <CompactRangeField
                    label="リムライト強度"
                    dataTestId="scene3d-rim-intensity-slider"
                    value={scene.environment.rimLightIntensity}
                    min={0}
                    max={2}
                    step={0.05}
                    resetToken={`${inspectorTab}:env`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(rimLightIntensity) =>
                      scene3dActions.updateEnvironment({ rimLightIntensity })
                    }
                  />
                </div>

                <Scene3DLookDevPostPanel projectId={projectId} storage={lookDevPostStorage} />

                {/* 透過背景対応ソフト接地影（シャドウキャッチャー）・床映り込み */}
                <div
                  data-testid="scene3d-lighting-ground-shadow-card"
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div data-testid="scene3d-floor-shadow-controls" className="space-y-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                        接地影 (シャドウキャッチャー)
                      </span>
                      <label className="flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                        <input
                          type="checkbox"
                          data-testid="scene3d-contact-shadow-toggle"
                          checked={scene.environment.contactShadowEnabled}
                          onChange={(e) =>
                            scene3dActions.updateEnvironment({
                              contactShadowEnabled: e.target.checked,
                            })
                          }
                        />
                        <span>有効</span>
                      </label>
                    </div>
                    <CompactRangeField
                      label="影の濃さ"
                      dataTestId="scene3d-shadow-opacity-slider"
                      value={scene.environment.shadowOpacity}
                      min={0}
                      max={1}
                      step={0.02}
                      resetToken={`${inspectorTab}:shadow`}
                      registerFieldFocus={registerFieldFocus}
                      unregisterFieldFocus={unregisterFieldFocus}
                      disabled={!scene.environment.contactShadowEnabled}
                      onChange={(shadowOpacity) =>
                        scene3dActions.updateEnvironment({ shadowOpacity })
                      }
                    />
                    <CompactRangeField
                      label="影の広がり"
                      dataTestId="scene3d-shadow-blur-slider"
                      value={scene.environment.shadowBlur}
                      min={0}
                      max={1}
                      step={0.02}
                      resetToken={`${inspectorTab}:shadow`}
                      registerFieldFocus={registerFieldFocus}
                      unregisterFieldFocus={unregisterFieldFocus}
                      disabled={!scene.environment.contactShadowEnabled}
                      onChange={(shadowBlur) => scene3dActions.updateEnvironment({ shadowBlur })}
                    />
                    <CompactRangeField
                      label="床の映り込み"
                      dataTestId="scene3d-floor-reflection-slider"
                      value={scene.environment.floorReflection}
                      min={0}
                      max={0.85}
                      step={0.02}
                      resetToken={`${inspectorTab}:shadow`}
                      registerFieldFocus={registerFieldFocus}
                      unregisterFieldFocus={unregisterFieldFocus}
                      onChange={(floorReflection) =>
                        scene3dActions.updateEnvironment({ floorReflection })
                      }
                    />
                  </div>
                </div>

                {/* 環境背景プリセット（主要照明・映り込み・接地影の下へ配置し展開しても押し出さない） */}
                <details
                  data-testid="scene3d-environment-details"
                  className="group rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                >
                  <summary
                    data-testid="scene3d-environment-summary"
                    className="flex cursor-pointer list-none items-center justify-between gap-1.5 px-2 py-1.5 text-[10px] font-semibold text-[var(--text-primary)] select-none hover:bg-[var(--bg-hover)]"
                  >
                    <span className="min-w-0 break-words">環境背景</span>
                    <span className="flex shrink-0 items-center gap-1 text-[10px] font-normal text-[var(--text-secondary)]">
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                        style={{ background: activeBackdropPreset.swatchStyle }}
                      />
                      <span className="whitespace-nowrap">
                        {scene.backgroundMode === "image" ? "背景合成" : activeBackdropPreset.label}
                      </span>
                      <ChevronDown className="h-3 w-3 shrink-0 transition-transform group-open:rotate-180" />
                    </span>
                  </summary>
                  <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-2">
                    <div data-testid="scene3d-backdrop-presets" className="grid grid-cols-2 gap-1">
                      {SCENE3D_ENVIRONMENT_BACKDROPS.map((preset) => {
                        const active =
                          scene.backgroundMode !== "image" && topbarBackdropValue === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            data-scene3d-backdrop-preset={preset.id}
                            aria-pressed={active}
                            title={preset.description}
                            onClick={() => scene3dActions.setEnvironmentBackdrop(preset.id)}
                            className={`flex min-w-0 items-center gap-1.5 rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium transition-colors ${
                              active
                                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className="h-3 w-3 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                              style={{ background: preset.swatchStyle }}
                            />
                            <span className="min-w-0 break-words">{preset.label}</span>
                          </button>
                        );
                      })}
                    </div>
                    {scene.environment.backdropId === "transparent" && (
                      <p className="text-[10px] leading-snug text-[var(--text-muted)]">
                        書き出し・Photo／タイムライン送出時は背景を完全透過で出力します。
                      </p>
                    )}
                  </div>
                </details>

                <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                      平行光（主照明）
                    </span>
                    <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={scene.lighting.directional.enabled}
                        onChange={(e) =>
                          scene3dActions.updateDirectionalLight({ enabled: e.target.checked })
                        }
                      />
                      <span>有効</span>
                    </label>
                  </div>
                  <CompactRangeField
                    label="光量"
                    value={scene.lighting.directional.intensity}
                    min={0}
                    max={3.5}
                    step={0.05}
                    resetToken={`${inspectorTab}:dir`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(intensity) => scene3dActions.updateDirectionalLight({ intensity })}
                  />
                  <CompactAxisRow
                    label="入射方向ベクトル"
                    dataTestIdPrefix="scene3d-dir-light"
                    x={scene.lighting.directional.direction.x}
                    y={scene.lighting.directional.direction.y}
                    z={scene.lighting.directional.direction.z}
                    min={-5}
                    max={5}
                    step={0.1}
                    resetToken={`${inspectorTab}:dir`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(axis, val) =>
                      scene3dActions.updateDirectionalLight({ direction: { [axis]: val } })
                    }
                  />
                </div>

                <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                  <div className="text-[10px] font-semibold text-[var(--text-primary)]">環境光</div>
                  <CompactRangeField
                    label="環境光強度"
                    value={scene.lighting.ambient.intensity}
                    min={0}
                    max={1.8}
                    step={0.02}
                    resetToken={`${inspectorTab}:amb`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(intensity) => scene3dActions.updateAmbientLight({ intensity })}
                  />
                </div>

                <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                      ポイントライト（輪郭光）
                    </span>
                    <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={scene.lighting.point.enabled}
                        onChange={(e) =>
                          scene3dActions.updatePointLight({ enabled: e.target.checked })
                        }
                      />
                      <span>有効</span>
                    </label>
                  </div>
                  <CompactRangeField
                    label="ポイント光量"
                    value={scene.lighting.point.intensity}
                    min={0}
                    max={4}
                    step={0.05}
                    resetToken={`${inspectorTab}:pt`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(intensity) => scene3dActions.updatePointLight({ intensity })}
                  />
                  <CompactAxisRow
                    label="光源位置"
                    dataTestIdPrefix="scene3d-point-light"
                    x={scene.lighting.point.position.x}
                    y={scene.lighting.point.position.y}
                    z={scene.lighting.point.position.z}
                    min={-15}
                    max={15}
                    step={0.2}
                    resetToken={`${inspectorTab}:pt`}
                    registerFieldFocus={registerFieldFocus}
                    unregisterFieldFocus={unregisterFieldFocus}
                    onChange={(axis, val) =>
                      scene3dActions.updatePointLight({ position: { [axis]: val } })
                    }
                  />
                </div>
              </div>
            )}

            {inspectorTab === "inspect" && (
              <section
                data-testid="scene3d-lookdev-panel"
                aria-label="ルックデブ検品と書き出し"
                className="space-y-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                    <ScanSearch className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                    <span>ルックデブ検品</span>
                  </span>
                  <span
                    data-testid="scene3d-mesh-health-badge"
                    className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${
                      meshDiagnostics.health === "ok"
                        ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                        : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    }`}
                  >
                    {meshDiagnostics.degenerateTriangleCount > 0
                      ? `縮退面 ${meshDiagnostics.degenerateTriangleCount}件`
                      : meshDiagnostics.health === "ok"
                        ? "造形良好"
                        : "要確認"}
                  </span>
                </div>

                {/* 4モード シェーディング切替 */}
                <fieldset
                  data-testid="scene3d-shading-mode-selector"
                  aria-label="表示シェーディングモード"
                  className="m-0 grid grid-cols-4 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
                >
                  {LOOK_DEV_SHADING_MODES.map((spec) => {
                    const active = scene.shadingMode === spec.id;
                    return (
                      <button
                        key={spec.id}
                        type="button"
                        data-scene3d-shading-mode={spec.id}
                        data-testid={`scene3d-shading-${spec.id}`}
                        aria-pressed={active}
                        title={spec.description}
                        onClick={() => scene3dActions.setShadingMode(spec.id)}
                        className={`min-w-0 break-words rounded-[2px] px-1 py-1 text-[10px] font-medium transition-colors ${
                          active
                            ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {spec.shortLabel}
                      </button>
                    );
                  })}
                </fieldset>

                {scene.shadingMode === "normals" && (
                  <div
                    data-testid="scene3d-normals-legend"
                    className="rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-purple-fg)]"
                  >
                    RGB色＝表面の法線向き ·{" "}
                    <span className="font-semibold text-[var(--axis-x-fg)]">鮮赤</span>
                    ＝裏返り面警告
                  </div>
                )}

                {/* メッシュ造形診断カード */}
                <div
                  data-testid="scene3d-mesh-diagnostics"
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                    <span className="min-w-0 break-words font-medium text-[var(--text-secondary)]">
                      対象: {primaryInspectObject?.name ?? "なし"}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                      法線{meshDiagnostics.hasNormals ? "○" : "—"} / UV
                      {meshDiagnostics.hasUvs ? "○" : "—"}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-[10px]">
                    <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1">
                      <div className="text-[10px] text-[var(--text-muted)]">頂点数 / 三角形</div>
                      <div
                        data-testid="scene3d-diag-polycount"
                        className="font-mono font-semibold tabular-nums text-[var(--text-primary)]"
                      >
                        {meshDiagnostics.vertexCount.toLocaleString("ja-JP")} /{" "}
                        {meshDiagnostics.triangleCount.toLocaleString("ja-JP")}
                      </div>
                    </div>
                    <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1">
                      <div className="text-[10px] text-[var(--text-muted)]">寸法比 (W:H:D)</div>
                      <div
                        data-testid="scene3d-diag-aspect"
                        className="min-w-0 break-words font-mono font-semibold tabular-nums text-[var(--text-primary)]"
                      >
                        {meshDiagnostics.aspectRatioLabel}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px]">
                    <span className="text-[var(--text-muted)]">境界 W×H×D</span>
                    <span
                      data-testid="scene3d-diag-dimensions"
                      className="font-mono tabular-nums text-[var(--text-primary)]"
                    >
                      {meshDiagnostics.width.toFixed(2)} × {meshDiagnostics.height.toFixed(2)} ×{" "}
                      {meshDiagnostics.depth.toFixed(2)}
                    </span>
                  </div>
                  <div
                    data-testid="scene3d-diag-winding"
                    className={`flex flex-wrap items-center justify-between gap-1 text-[10px] ${
                      meshDiagnostics.health === "ok"
                        ? "text-[var(--tone-emerald-fg)]"
                        : "text-[var(--tone-amber-fg)]"
                    }`}
                  >
                    <span className="min-w-0 break-words">{meshDiagnostics.windingSummaryJa}</span>
                    {meshDiagnostics.degenerateTriangleCount > 0 && (
                      <span
                        data-testid="scene3d-diag-degenerate-warning"
                        className="shrink-0 rounded-[2px] bg-[var(--btn-danger-bg)] px-1 py-0.5 font-mono text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        縮退 {meshDiagnostics.degenerateTriangleCount}
                      </span>
                    )}
                  </div>
                </div>

                {/* 4面図 PNG 書き出し ＆ 共有ライブラリーへ 1-Click 登録 */}
                <div className="grid grid-cols-1 gap-1">
                  <button
                    type="button"
                    data-testid="scene3d-export-4view-btn"
                    onClick={handleExportFourViewContactSheet}
                    title="正面・右側面・上面・斜め確認の4視点を1枚のスタジオPNGシートとして書き出し"
                    className="flex h-[26px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                  >
                    <LayoutGrid className="h-3 w-3 shrink-0" />
                    <span>4面図 PNG 書き出し</span>
                  </button>
                  <button
                    type="button"
                    data-testid="scene3d-save-to-library-btn"
                    onClick={handleSaveModelToLibrary}
                    title="現在選択中の3Dモデルと造形診断メモを共有素材ライブラリー登録フォームへ引き継ぐ"
                    className="flex h-[26px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)]"
                  >
                    <Library className="h-3 w-3 shrink-0" />
                    <span>共有ライブラリーへ登録</span>
                  </button>
                </div>

                {lastFourViewSheet && (
                  <div
                    data-testid="scene3d-fourview-preview-card"
                    className="space-y-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--bg-canvas)] p-1.5"
                  >
                    <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--tone-blue-fg)]">
                      <span className="min-w-0 break-words font-medium">
                        4面図生成済 ({lastFourViewSheet.shadingLabel})
                      </span>
                      <button
                        type="button"
                        onClick={() => setLastFourViewSheet(null)}
                        aria-label="4面図プレビューを閉じる"
                        className="rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </div>
                    <img
                      src={lastFourViewSheet.dataUrl}
                      alt={lastFourViewSheet.fileName}
                      data-testid="scene3d-fourview-preview-img"
                      className="aspect-video w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] object-contain"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
                      <span className="min-w-0 break-words font-mono">
                        {lastFourViewSheet.fileName}
                      </span>
                      <a
                        href={lastFourViewSheet.dataUrl}
                        download={lastFourViewSheet.fileName}
                        className="shrink-0 font-medium text-[var(--tone-blue-fg)] hover:underline"
                      >
                        再保存
                      </a>
                    </div>
                  </div>
                )}
              </section>
            )}
            {inspectorTab === "inspect" && (
              <div className="mt-2">
                <Scene3DCameraAovPanel
                  mode="inspect"
                  projectId={projectId}
                  storage={cameraAovStorage}
                  currentCamera={evaluatedFrame.camera}
                  lighting={scene.lighting}
                  objects={aovObjectProxies}
                  onApplyCameraPose={(nextCam) => scene3dActions.updateCamera(nextCam)}
                  onSelectViewportShading={(nextMode) => scene3dActions.setShadingMode(nextMode)}
                />
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* 下部カメラ軌道＆キーフレーム再生バー */}
      <footer
        data-scene3d-timeline="true"
        className="flex flex-col gap-1.5 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => {
                scene3dActions.setPlaying(false);
                scene3dActions.setCurrentTimeMs(0);
              }}
              aria-label="先頭へ戻る"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <SkipBack className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-scene3d-play-toggle="true"
              onClick={() => scene3dActions.togglePlaying()}
              aria-label={scene.isPlaying ? "一時停止" : "再生"}
              className="flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              {scene.isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              <span>{scene.isPlaying ? "停止" : "再生"}</span>
            </button>
            <button
              type="button"
              onClick={() => scene3dActions.setLoopPlayback(!scene.loopPlayback)}
              aria-label="ループ再生切替"
              className={`rounded-[2px] border p-1 ${
                scene.loopPlayback
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              <Repeat className="h-3 w-3" />
            </button>

            {/* カメラ軌道プリセット切替 */}
            <div
              data-testid="scene3d-camera-motion-pills"
              className="ml-0.5 flex flex-wrap items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
            >
              {CAMERA_MOTION_PRESETS.map((preset) => {
                const active = scene.cameraMotion.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-scene3d-motion-preset={preset.id}
                    aria-pressed={active}
                    title={preset.description}
                    onClick={() => scene3dActions.setCameraMotionPreset(preset.id)}
                    className={`rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                      active
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            {/* カスタム A→B 軌道用：始点A記憶 / 終点B記憶 / イージング */}
            {scene.cameraMotion.presetId === "custom_ab" && (
              <div
                data-testid="scene3d-custom-ab-controls"
                className="flex items-center gap-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5"
              >
                <span
                  data-testid="scene3d-custom-ab-guide"
                  title="現在のカメラ位置を始点A・終点Bとして記憶し、再生時に2点間を自動補間します（3点以上の自由なカメラ移動は右の「軌跡キー」を使用）"
                  className="whitespace-nowrap text-[10px] text-[var(--tone-blue-fg)]"
                >
                  2点補間:
                </span>
                <button
                  type="button"
                  data-scene3d-capture-kfa="true"
                  title="現在のカメラ位置を「A→B 軌道」の開始点として記憶"
                  aria-label="現在のカメラ位置を「A→B 軌道」の開始点として記憶"
                  onClick={() => scene3dActions.captureCameraMotionKeyframeA()}
                  className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                    scene.cameraMotion.keyframeA
                      ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg-strong)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {scene.cameraMotion.keyframeA ? "始点A記憶済" : "始点A記憶"}
                </button>
                <button
                  type="button"
                  data-scene3d-capture-kfb="true"
                  title="現在のカメラ位置を「A→B 軌道」の終了点として記憶"
                  aria-label="現在のカメラ位置を「A→B 軌道」の終了点として記憶"
                  onClick={() => scene3dActions.captureCameraMotionKeyframeB()}
                  className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                    scene.cameraMotion.keyframeB
                      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg-strong)] text-[var(--tone-emerald-fg)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {scene.cameraMotion.keyframeB ? "終点B記憶済" : "終点B記憶"}
                </button>
                <select
                  aria-label="A→B 軌道イージング"
                  title="始点Aから終点Bへの動きの緩急（イージング）を選択"
                  data-testid="scene3d-motion-easing"
                  value={scene.cameraMotion.easing}
                  onChange={(e) =>
                    scene3dActions.setCameraMotionEasing(e.target.value as CameraMotionEasing)
                  }
                  className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] outline-none"
                >
                  <option value="linear">直線</option>
                  <option value="easeInOut">滑らか</option>
                  <option value="easeOutCubic">減速</option>
                </select>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* 再生尺（2s / 4s / 8s） */}
            <div
              data-testid="scene3d-duration-selector"
              className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
            >
              {CAMERA_MOTION_DURATION_OPTIONS.map((sec) => {
                const active = Math.abs(scene.timelineDurationMs - sec * 1000) < 50;
                return (
                  <button
                    key={sec}
                    type="button"
                    data-scene3d-duration-sec={sec}
                    aria-pressed={active}
                    onClick={() => scene3dActions.setCameraMotionDurationSec(sec)}
                    className={`rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                      active
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {sec}s
                  </button>
                );
              })}
            </div>

            <span
              data-testid="scene3d-motion-timecode"
              className="font-timecode text-[10px] tabular-nums text-[var(--text-primary)]"
            >
              {(scene.currentTimeMs / 1000).toFixed(2)}s /{" "}
              {(scene.timelineDurationMs / 1000).toFixed(2)}s
            </span>

            <div className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
              <button
                type="button"
                data-testid="scene3d-kf-prev-btn"
                disabled={collectSortedScene3DKeyframeTimes(scene).length === 0}
                title="前のキーフレームへ移動"
                aria-label="前のキーフレームへ移動"
                onClick={() => scene3dActions.jumpToPrevKeyframe()}
                className="border border-transparent flex h-[20px] items-center rounded-[2px] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <ChevronLeft className="h-3 w-3" />
                <span>前キー</span>
              </button>
              <button
                type="button"
                data-testid="scene3d-kf-next-btn"
                disabled={collectSortedScene3DKeyframeTimes(scene).length === 0}
                title="次のキーフレームへ移動"
                aria-label="次のキーフレームへ移動"
                onClick={() => scene3dActions.jumpToNextKeyframe()}
                className="border border-transparent flex h-[20px] items-center rounded-[2px] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <span>次キー</span>
                <ChevronRight className="h-3 w-3" />
              </button>
              <button
                type="button"
                data-testid="scene3d-kf-delete-current-btn"
                disabled={
                  !scene.cameraKeyframes.some(
                    (kf) => Math.abs(kf.timeMs - scene.currentTimeMs) <= 15,
                  ) &&
                  !(selectedObject?.keyframes ?? []).some(
                    (kf) => Math.abs(kf.timeMs - scene.currentTimeMs) <= 15,
                  )
                }
                title="現在時刻のキーフレーム（カメラ／選択オブジェクト）を削除"
                aria-label="現在時刻のキーフレームを削除"
                onClick={() => scene3dActions.removeKeyframesAtCurrentTime()}
                className="border border-transparent flex h-[20px] items-center gap-0.5 rounded-[2px] px-1 text-[10px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Trash2 className="h-2.5 w-2.5" />
                <span>削除</span>
              </button>
            </div>

            <button
              type="button"
              disabled={!selectedObject}
              title="選択中オブジェクトの現在時刻における位置・回転・拡大縮小をキーフレーム記録"
              aria-label="選択オブジェクトのキーフレームを記録"
              onClick={() => {
                if (selectedObject) {
                  scene3dActions.recordObjectKeyframe(selectedObject.id);
                }
              }}
              className="flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Diamond className="h-2.5 w-2.5" />
              <span>選択オブジェクト KF</span>
            </button>
            <button
              type="button"
              data-testid="scene3d-multi-camera-kf-btn"
              title="現在時刻に多点カメラ軌跡キーフレームを追加（固定軌道時に複数視点をつないで再生。「A→B 軌道」の2点補間とは別機能）"
              aria-label="現在時刻に多点カメラ軌跡キーフレームを追加"
              onClick={() => scene3dActions.recordCameraKeyframe()}
              className={`flex items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                scene.cameraMotion.presetId === "custom_ab"
                  ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
              }`}
            >
              <Diamond className="h-2.5 w-2.5" />
              <span>軌跡キー ({scene.cameraKeyframes.length})</span>
            </button>
          </div>
        </div>

        {/* タイムラインスクラバー＋キーフレームマーカー */}
        <div className="relative flex flex-col gap-1">
          <input
            type="range"
            aria-label="3D アニメーション時刻"
            data-testid="scene3d-motion-scrub"
            min={0}
            max={scene.timelineDurationMs}
            step={10}
            value={scene.currentTimeMs}
            onChange={(e) => {
              const parsed = Number.parseFloat(e.target.value);
              if (Number.isFinite(parsed)) {
                scene3dActions.setCurrentTimeMs(parsed);
              }
            }}
            className="st-range w-full"
          />
          <div className="relative h-3 w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
            {(() => {
              const seenCamMarkers = new Map<string, number>();
              return scene.cameraKeyframes.map((kf) => {
                const leftPct = (kf.timeMs / Math.max(1, scene.timelineDurationMs)) * 100;
                return (
                  <button
                    key={makeUniqueReactKey(seenCamMarkers, `cam-${kf.timeMs}`)}
                    type="button"
                    data-testid={`scene3d-cam-kf-marker-${Math.round(kf.timeMs)}`}
                    title={`カメラ KF (${kf.hold ? "瞬時カット" : "滑らか移動"}): ${formatTimecode(kf.timeMs)}（クリックで移動／右クリックで削除）`}
                    onClick={() => scene3dActions.setCurrentTimeMs(kf.timeMs)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      scene3dActions.removeCameraKeyframeAt(kf.timeMs);
                    }}
                    style={{ left: `${leftPct}%` }}
                    className={`absolute top-0.5 h-2 w-2 -translate-x-1/2 ${
                      kf.hold ? "bg-[var(--tone-amber-fg)]" : "rotate-45 bg-[var(--tone-blue-fg)]"
                    }`}
                  />
                );
              });
            })()}
            {(() => {
              const seenObjMarkers = new Map<string, number>();
              return (selectedObject?.keyframes ?? []).map((kf) => {
                const leftPct = (kf.timeMs / Math.max(1, scene.timelineDurationMs)) * 100;
                return (
                  <button
                    key={makeUniqueReactKey(seenObjMarkers, `obj-${kf.timeMs}`)}
                    type="button"
                    data-testid={`scene3d-obj-kf-marker-${Math.round(kf.timeMs)}`}
                    title={`オブジェクト KF: ${formatTimecode(kf.timeMs)}（クリックで移動／右クリックで削除）`}
                    onClick={() => scene3dActions.setCurrentTimeMs(kf.timeMs)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (selectedObject) {
                        scene3dActions.removeObjectKeyframeAt(selectedObject.id, kf.timeMs);
                      }
                    }}
                    style={{ left: `${leftPct}%` }}
                    className="absolute top-0.5 h-2 w-2 -translate-x-1/2 rotate-45 bg-[var(--tone-amber-fg)]"
                  />
                );
              });
            })()}
          </div>
        </div>
      </footer>
    </section>
  );
}
