import {
  type ClipDepthPlaneConfig,
  clampNumber,
  createDefaultClipDepthPlaneConfig,
  createDefaultDepthCameraConfig,
  type DepthCameraConfig,
  type DepthCameraKeyframe,
  type DepthEasingKind,
  type DepthFocusKeyframe,
  type DepthFocusMode,
  formatDepthRoleLabel,
} from "./depthCameraMath";

export const DEPTH_CAMERA_PACK_SCHEMA = "shitateya.depthCameraPack.v1" as const;
export const DEPTH_CAMERA_STORAGE_KEY = "shitateya.depthCamera.presets.v1" as const;
export const DEPTH_CAMERA_HISTORY_LIMIT = 50;
export const CSV_UTF8_BOM = "\uFEFF" as const;
export const MAX_DEPTH_CAMERA_PRESETS = 100;
export const MAX_DEPTH_CAMERA_NAME_LENGTH = 48;
export const MAX_DEPTH_CAMERA_MEMO_LENGTH = 160;
export const MAX_DEPTH_CAMERA_KEYFRAMES = 64;
export const MAX_DEPTH_CAMERA_PLANES = 32;

export type DepthCameraConflictPolicy = "skip" | "overwrite" | "rename";

export interface DepthCameraOrderedPlane {
  readonly layerIndex: number;
  readonly enabled: boolean;
  readonly depthZ: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly scale: number;
  readonly rotationXDeg: number;
  readonly rotationYDeg: number;
  readonly rotationZDeg: number;
  readonly autoScaleForDepth: boolean;
}

export interface DepthCameraExportableKeyframe {
  readonly timeMs: number;
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly fovYDeg: number;
  readonly rollDeg: number;
  readonly easing: DepthEasingKind;
}

export interface DepthCameraExportableFocusKeyframe {
  readonly timeMs: number;
  readonly focusDistance: number;
  readonly focusRange: number;
  readonly blurRadius: number;
  readonly focusTargetLayerIndex: number | null;
  readonly easing: DepthEasingKind;
}

export interface DepthCameraExportableConfig {
  readonly enabled: boolean;
  readonly cameraPosition: readonly [number, number, number];
  readonly cameraTarget: readonly [number, number, number];
  readonly cameraFovYDeg: number;
  readonly cameraRollDeg: number;
  readonly dofEnabled: boolean;
  readonly dofFocusDistance: number;
  readonly dofFocusRange: number;
  readonly dofBlurRadius: number;
  readonly dofFocusMode: DepthFocusMode;
  readonly dofFocusTargetLayerIndex: number | null;
  readonly cameraKeyframes: readonly DepthCameraExportableKeyframe[];
  readonly focusKeyframes: readonly DepthCameraExportableFocusKeyframe[];
}

export interface DepthCameraPresetRecord {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly camera: DepthCameraExportableConfig;
  readonly planes: readonly DepthCameraOrderedPlane[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DepthCameraSnapshot {
  readonly camera: DepthCameraConfig;
  readonly clipPlanes: Readonly<Record<string, ClipDepthPlaneConfig>>;
}

export interface DepthCameraHistoryState {
  readonly past: readonly DepthCameraSnapshot[];
  readonly future: readonly DepthCameraSnapshot[];
}

export interface DepthCameraAbSlot {
  readonly label: "A" | "B";
  readonly snapshot: DepthCameraSnapshot;
  readonly recordedAt: string;
}

export interface DepthCameraLayerMeta {
  readonly id: string;
  readonly displayName: string;
}

export interface DepthCameraComparisonSummary {
  readonly diffCount: number;
  readonly changedFields: readonly string[];
}

export type DepthCameraExportResult =
  | {
      readonly ok: true;
      readonly content: string;
      readonly filename: string;
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string };

export interface DepthCameraImportResult {
  readonly ok: boolean;
  readonly presets: readonly DepthCameraPresetRecord[];
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly sanitizedCount: number;
  readonly message: string;
}

export const DEPTH_CAMERA_CONFLICT_OPTIONS: readonly {
  readonly id: DepthCameraConflictPolicy;
  readonly label: string;
}[] = [
  { id: "skip", label: "スキップ" },
  { id: "overwrite", label: "上書き" },
  { id: "rename", label: "別名保存" },
] as const;

const BUILTIN_LABELS: ReadonlySet<string> = new Set([
  "前景・人物・背景を自動配置",
  "横移動で視差をつける",
  "人物寄り→遠景へピント移動",
]);

const BUILTIN_IDS: ReadonlySet<string> = new Set(["auto-3layer", "lateral-parallax", "dolly-rack"]);

const VALID_FOCUS_MODES: ReadonlySet<string> = new Set(["manual", "follow_target", "follow_clip"]);
const VALID_STRING_EASINGS: ReadonlySet<string> = new Set([
  "linear",
  "ease_in",
  "ease_out",
  "ease_in_out",
  "hold",
]);

export function isBuiltinDepthCameraNameOrId(nameOrId: string): boolean {
  const trimmed = nameOrId.trim();
  return BUILTIN_LABELS.has(trimmed) || BUILTIN_IDS.has(trimmed);
}

/**
 * Strips ASCII control chars and scrubs local absolute paths / file URIs.
 */
export function sanitizeDepthCameraText(raw: string, maxLength: number): string {
  const noControl = Array.from(raw)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("");
  const scrubbed = noControl
    .replace(/file:\/\/\S+/gi, "")
    .replace(/\/(?:Users|home|var|tmp|opt|etc)\/[^\s,;'"<>)]*/gi, "")
    .replace(/[A-Za-z]:\\[^\s,;'"<>)]*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(scrubbed).slice(0, maxLength).join("");
}

/**
 * Escapes a single CSV field per RFC 4180 and neutralizes formula injection.
 */
export function escapeCsvCell(raw: string | number): string {
  const str = String(raw);
  const formulaSafe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

function roundNum(val: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

function sanitizeEasing(raw: unknown): DepthEasingKind {
  if (typeof raw === "string" && VALID_STRING_EASINGS.has(raw)) {
    return raw as DepthEasingKind;
  }
  if (raw && typeof raw === "object" && "cubic_bezier" in raw) {
    const cb = (raw as { cubic_bezier?: Record<string, unknown> }).cubic_bezier;
    if (
      cb &&
      typeof cb.x1 === "number" &&
      Number.isFinite(cb.x1) &&
      typeof cb.y1 === "number" &&
      Number.isFinite(cb.y1) &&
      typeof cb.x2 === "number" &&
      Number.isFinite(cb.x2) &&
      typeof cb.y2 === "number" &&
      Number.isFinite(cb.y2)
    ) {
      return {
        cubic_bezier: {
          x1: clampNumber(cb.x1, 0, 1),
          y1: clampNumber(cb.y1, -2, 2),
          x2: clampNumber(cb.x2, 0, 1),
          y2: clampNumber(cb.y2, -2, 2),
        },
      };
    }
  }
  return "linear";
}

function easingLabel(easing: DepthEasingKind): string {
  if (typeof easing === "string") {
    switch (easing) {
      case "linear":
        return "直線";
      case "ease_in":
        return "加速";
      case "ease_out":
        return "減速";
      case "ease_in_out":
        return "滑らか";
      case "hold":
        return "停止";
    }
  }
  return "ベジェ";
}

function focusModeLabel(mode: DepthFocusMode): string {
  switch (mode) {
    case "follow_clip":
      return "素材追従";
    case "follow_target":
      return "注視点追従";
    case "manual":
      return "手動距離";
  }
}

function makePresetId(existing: readonly DepthCameraPresetRecord[]): string {
  const used = new Set(existing.map((p) => p.id));
  let seq = existing.length + 1;
  while (used.has(`usr_dc_${seq}`) || BUILTIN_IDS.has(`usr_dc_${seq}`)) {
    seq += 1;
  }
  return `usr_dc_${seq}`;
}

export function cloneDepthCameraConfig(cam: DepthCameraConfig): DepthCameraConfig {
  return {
    enabled: Boolean(cam.enabled),
    cameraPosition: [cam.cameraPosition[0], cam.cameraPosition[1], cam.cameraPosition[2]],
    cameraTarget: [cam.cameraTarget[0], cam.cameraTarget[1], cam.cameraTarget[2]],
    cameraFovYDeg: cam.cameraFovYDeg,
    cameraRollDeg: cam.cameraRollDeg,
    dofEnabled: Boolean(cam.dofEnabled),
    dofFocusDistance: cam.dofFocusDistance,
    dofFocusRange: cam.dofFocusRange,
    dofBlurRadius: cam.dofBlurRadius,
    dofFocusMode: cam.dofFocusMode,
    dofFocusTargetClipId: cam.dofFocusTargetClipId,
    cameraKeyframes: cam.cameraKeyframes.map((kf) => ({
      timeMs: kf.timeMs,
      position: [kf.position[0], kf.position[1], kf.position[2]],
      target: [kf.target[0], kf.target[1], kf.target[2]],
      fovYDeg: kf.fovYDeg,
      rollDeg: kf.rollDeg,
      easing:
        typeof kf.easing === "string" ? kf.easing : { cubic_bezier: { ...kf.easing.cubic_bezier } },
    })),
    focusKeyframes: cam.focusKeyframes.map((kf) => ({
      timeMs: kf.timeMs,
      focusDistance: kf.focusDistance,
      focusRange: kf.focusRange,
      blurRadius: kf.blurRadius,
      focusTargetClipId: kf.focusTargetClipId ?? null,
      easing:
        typeof kf.easing === "string" ? kf.easing : { cubic_bezier: { ...kf.easing.cubic_bezier } },
    })),
  };
}

export function cloneDepthCameraSnapshot(snapshot: DepthCameraSnapshot): DepthCameraSnapshot {
  const planes: Record<string, ClipDepthPlaneConfig> = {};
  for (const [key, val] of Object.entries(snapshot.clipPlanes)) {
    planes[key] = { ...val };
  }
  return {
    camera: cloneDepthCameraConfig(snapshot.camera),
    clipPlanes: planes,
  };
}

function areVec3Near(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): boolean {
  return (
    Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4 && Math.abs(a[2] - b[2]) < 1e-4
  );
}

export function areDepthCameraSnapshotsEqual(
  a: DepthCameraSnapshot,
  b: DepthCameraSnapshot,
): boolean {
  return compareDepthCameraSnapshots(a, b).diffCount === 0;
}

export function compareDepthCameraSnapshots(
  a: DepthCameraSnapshot,
  b: DepthCameraSnapshot,
): DepthCameraComparisonSummary {
  const changed: string[] = [];
  if (a.camera.enabled !== b.camera.enabled) changed.push("カメラ有効");
  if (!areVec3Near(a.camera.cameraPosition, b.camera.cameraPosition)) changed.push("カメラ位置");
  if (!areVec3Near(a.camera.cameraTarget, b.camera.cameraTarget)) changed.push("注視点");
  if (Math.abs(a.camera.cameraFovYDeg - b.camera.cameraFovYDeg) >= 1e-3) changed.push("画角");
  if (Math.abs(a.camera.cameraRollDeg - b.camera.cameraRollDeg) >= 1e-3) changed.push("傾き");
  if (a.camera.dofEnabled !== b.camera.dofEnabled) changed.push("ボケ有効");
  if (a.camera.dofFocusMode !== b.camera.dofFocusMode) changed.push("ピント方式");
  if (Math.abs(a.camera.dofFocusDistance - b.camera.dofFocusDistance) >= 1e-3)
    changed.push("ピント距離");
  if (Math.abs(a.camera.dofFocusRange - b.camera.dofFocusRange) >= 1e-3) changed.push("ピント幅");
  if (Math.abs(a.camera.dofBlurRadius - b.camera.dofBlurRadius) >= 1e-3) changed.push("ボケ強さ");
  if (a.camera.dofFocusTargetClipId !== b.camera.dofFocusTargetClipId) changed.push("追従対象");

  const camKfDiff =
    a.camera.cameraKeyframes.length !== b.camera.cameraKeyframes.length ||
    a.camera.cameraKeyframes.some((ka, i) => {
      const kb = b.camera.cameraKeyframes[i];
      return (
        !kb ||
        ka.timeMs !== kb.timeMs ||
        !areVec3Near(ka.position, kb.position) ||
        !areVec3Near(ka.target, kb.target) ||
        Math.abs(ka.fovYDeg - kb.fovYDeg) >= 1e-3 ||
        Math.abs(ka.rollDeg - kb.rollDeg) >= 1e-3 ||
        JSON.stringify(ka.easing) !== JSON.stringify(kb.easing)
      );
    });
  if (camKfDiff) changed.push("カメラ変化点");

  const focusKfDiff =
    a.camera.focusKeyframes.length !== b.camera.focusKeyframes.length ||
    a.camera.focusKeyframes.some((ka, i) => {
      const kb = b.camera.focusKeyframes[i];
      return (
        !kb ||
        ka.timeMs !== kb.timeMs ||
        Math.abs(ka.focusDistance - kb.focusDistance) >= 1e-3 ||
        Math.abs(ka.focusRange - kb.focusRange) >= 1e-3 ||
        Math.abs(ka.blurRadius - kb.blurRadius) >= 1e-3 ||
        (ka.focusTargetClipId ?? null) !== (kb.focusTargetClipId ?? null) ||
        JSON.stringify(ka.easing) !== JSON.stringify(kb.easing)
      );
    });
  if (focusKfDiff) changed.push("ピント変化点");

  const keys = new Set([...Object.keys(a.clipPlanes), ...Object.keys(b.clipPlanes)]);
  let planeChanged = false;
  for (const key of keys) {
    const pa = a.clipPlanes[key];
    const pb = b.clipPlanes[key];
    if (!pa || !pb) {
      planeChanged = true;
      break;
    }
    if (
      pa.enabled !== pb.enabled ||
      Math.abs(pa.depthZ - pb.depthZ) >= 1e-3 ||
      Math.abs(pa.offsetX - pb.offsetX) >= 1e-3 ||
      Math.abs(pa.offsetY - pb.offsetY) >= 1e-3 ||
      Math.abs(pa.scale - pb.scale) >= 1e-3 ||
      pa.autoScaleForDepth !== pb.autoScaleForDepth
    ) {
      planeChanged = true;
      break;
    }
  }
  if (planeChanged) changed.push("奥行き層配置");

  return { diffCount: changed.length, changedFields: changed };
}

export function createDepthCameraHistory(): DepthCameraHistoryState {
  return { past: [], future: [] };
}

export function pushDepthCameraHistory(
  history: DepthCameraHistoryState,
  previousSnapshot: DepthCameraSnapshot,
): DepthCameraHistoryState {
  const nextPast = [...history.past, cloneDepthCameraSnapshot(previousSnapshot)];
  if (nextPast.length > DEPTH_CAMERA_HISTORY_LIMIT) {
    nextPast.splice(0, nextPast.length - DEPTH_CAMERA_HISTORY_LIMIT);
  }
  return { past: nextPast, future: [] };
}

export function undoDepthCameraHistory(
  history: DepthCameraHistoryState,
  currentSnapshot: DepthCameraSnapshot,
): { readonly history: DepthCameraHistoryState; readonly snapshot: DepthCameraSnapshot | null } {
  if (history.past.length === 0) return { history, snapshot: null };
  const target = history.past[history.past.length - 1];
  const nextPast = history.past.slice(0, -1);
  const nextFuture = [cloneDepthCameraSnapshot(currentSnapshot), ...history.future].slice(
    0,
    DEPTH_CAMERA_HISTORY_LIMIT,
  );
  return {
    history: { past: nextPast, future: nextFuture },
    snapshot: cloneDepthCameraSnapshot(target),
  };
}

export function redoDepthCameraHistory(
  history: DepthCameraHistoryState,
  currentSnapshot: DepthCameraSnapshot,
): { readonly history: DepthCameraHistoryState; readonly snapshot: DepthCameraSnapshot | null } {
  if (history.future.length === 0) return { history, snapshot: null };
  const target = history.future[0];
  const nextFuture = history.future.slice(1);
  const nextPast = [...history.past, cloneDepthCameraSnapshot(currentSnapshot)];
  if (nextPast.length > DEPTH_CAMERA_HISTORY_LIMIT) {
    nextPast.splice(0, nextPast.length - DEPTH_CAMERA_HISTORY_LIMIT);
  }
  return {
    history: { past: nextPast, future: nextFuture },
    snapshot: cloneDepthCameraSnapshot(target),
  };
}

export function captureDepthCameraAbSlot(
  label: "A" | "B",
  snapshot: DepthCameraSnapshot,
): DepthCameraAbSlot {
  return {
    label,
    snapshot: cloneDepthCameraSnapshot(snapshot),
    recordedAt: new Date().toISOString(),
  };
}

function toExportableCameraConfig(
  camera: DepthCameraConfig,
  orderedLayers: readonly DepthCameraLayerMeta[],
): DepthCameraExportableConfig {
  const indexById = new Map<string, number>();
  orderedLayers.forEach((layer, idx) => {
    indexById.set(layer.id, idx);
  });

  const mapClipToIndex = (clipId: string | null | undefined): number | null => {
    if (!clipId) return null;
    const found = indexById.get(clipId);
    return found !== undefined ? found : null;
  };

  return {
    enabled: Boolean(camera.enabled),
    cameraPosition: [
      roundNum(clampNumber(camera.cameraPosition[0], -20, 20)),
      roundNum(clampNumber(camera.cameraPosition[1], -20, 20)),
      roundNum(clampNumber(camera.cameraPosition[2], 0.5, 50)),
    ],
    cameraTarget: [
      roundNum(clampNumber(camera.cameraTarget[0], -20, 20)),
      roundNum(clampNumber(camera.cameraTarget[1], -20, 20)),
      roundNum(clampNumber(camera.cameraTarget[2], -50, 50)),
    ],
    cameraFovYDeg: roundNum(clampNumber(camera.cameraFovYDeg, 1, 175), 1),
    cameraRollDeg: roundNum(clampNumber(camera.cameraRollDeg, -180, 180), 1),
    dofEnabled: Boolean(camera.dofEnabled),
    dofFocusDistance: roundNum(clampNumber(camera.dofFocusDistance, 0.1, 500)),
    dofFocusRange: roundNum(clampNumber(camera.dofFocusRange, 0.05, 200)),
    dofBlurRadius: roundNum(clampNumber(camera.dofBlurRadius, 0, 24), 2),
    dofFocusMode: VALID_FOCUS_MODES.has(camera.dofFocusMode) ? camera.dofFocusMode : "follow_clip",
    dofFocusTargetLayerIndex: mapClipToIndex(camera.dofFocusTargetClipId),
    cameraKeyframes: camera.cameraKeyframes.slice(0, MAX_DEPTH_CAMERA_KEYFRAMES).map((kf) => ({
      timeMs: Math.max(0, Math.round(kf.timeMs)),
      position: [
        roundNum(clampNumber(kf.position[0], -20, 20)),
        roundNum(clampNumber(kf.position[1], -20, 20)),
        roundNum(clampNumber(kf.position[2], 0.5, 50)),
      ],
      target: [
        roundNum(clampNumber(kf.target[0], -20, 20)),
        roundNum(clampNumber(kf.target[1], -20, 20)),
        roundNum(clampNumber(kf.target[2], -50, 50)),
      ],
      fovYDeg: roundNum(clampNumber(kf.fovYDeg, 1, 175), 1),
      rollDeg: roundNum(clampNumber(kf.rollDeg, -180, 180), 1),
      easing: sanitizeEasing(kf.easing),
    })),
    focusKeyframes: camera.focusKeyframes.slice(0, MAX_DEPTH_CAMERA_KEYFRAMES).map((kf) => ({
      timeMs: Math.max(0, Math.round(kf.timeMs)),
      focusDistance: roundNum(clampNumber(kf.focusDistance, 0.1, 500)),
      focusRange: roundNum(clampNumber(kf.focusRange, 0.05, 200)),
      blurRadius: roundNum(clampNumber(kf.blurRadius, 0, 24), 2),
      focusTargetLayerIndex: mapClipToIndex(kf.focusTargetClipId),
      easing: sanitizeEasing(kf.easing),
    })),
  };
}

function toOrderedPlanes(
  clipPlanes: Readonly<Record<string, ClipDepthPlaneConfig>>,
  orderedLayers: readonly DepthCameraLayerMeta[],
): DepthCameraOrderedPlane[] {
  const out: DepthCameraOrderedPlane[] = [];
  orderedLayers.slice(0, MAX_DEPTH_CAMERA_PLANES).forEach((layer, idx) => {
    const plane = clipPlanes[layer.id];
    if (!plane) return;
    out.push({
      layerIndex: idx,
      enabled: Boolean(plane.enabled),
      depthZ: roundNum(clampNumber(plane.depthZ, -50, 50)),
      offsetX: roundNum(clampNumber(plane.offsetX, -20, 20)),
      offsetY: roundNum(clampNumber(plane.offsetY, -20, 20)),
      scale: roundNum(clampNumber(plane.scale, 0.05, 20)),
      rotationXDeg: roundNum(clampNumber(plane.rotationXDeg, -89, 89), 1),
      rotationYDeg: roundNum(clampNumber(plane.rotationYDeg, -89, 89), 1),
      rotationZDeg: roundNum(clampNumber(plane.rotationZDeg, -360, 360), 1),
      autoScaleForDepth: Boolean(plane.autoScaleForDepth),
    });
  });
  return out;
}

export function applyPresetToOrderedClipIds(
  preset: DepthCameraPresetRecord,
  orderedClipIds: readonly string[],
): DepthCameraSnapshot {
  const clipPlanes: Record<string, ClipDepthPlaneConfig> = {};
  for (const plane of preset.planes) {
    const targetClipId = orderedClipIds[plane.layerIndex];
    if (!targetClipId) continue;
    clipPlanes[targetClipId] = {
      ...createDefaultClipDepthPlaneConfig(plane.depthZ),
      enabled: plane.enabled,
      depthZ: plane.depthZ,
      offsetX: plane.offsetX,
      offsetY: plane.offsetY,
      scale: plane.scale,
      rotationXDeg: plane.rotationXDeg,
      rotationYDeg: plane.rotationYDeg,
      rotationZDeg: plane.rotationZDeg,
      autoScaleForDepth: plane.autoScaleForDepth,
    };
  }
  const mapLayerIdxToClip = (idx: number | null): string | null => {
    if (idx === null || idx < 0 || idx >= orderedClipIds.length) return null;
    return orderedClipIds[idx] ?? null;
  };
  const camKeyframes: DepthCameraKeyframe[] = preset.camera.cameraKeyframes.map((kf) => ({
    timeMs: kf.timeMs,
    position: [kf.position[0], kf.position[1], kf.position[2]],
    target: [kf.target[0], kf.target[1], kf.target[2]],
    fovYDeg: kf.fovYDeg,
    rollDeg: kf.rollDeg,
    easing:
      typeof kf.easing === "string" ? kf.easing : { cubic_bezier: { ...kf.easing.cubic_bezier } },
  }));
  const focusKeyframes: DepthFocusKeyframe[] = preset.camera.focusKeyframes.map((kf) => ({
    timeMs: kf.timeMs,
    focusDistance: kf.focusDistance,
    focusRange: kf.focusRange,
    blurRadius: kf.blurRadius,
    focusTargetClipId: mapLayerIdxToClip(kf.focusTargetLayerIndex),
    easing:
      typeof kf.easing === "string" ? kf.easing : { cubic_bezier: { ...kf.easing.cubic_bezier } },
  }));
  return {
    camera: {
      ...createDefaultDepthCameraConfig(),
      enabled: preset.camera.enabled,
      cameraPosition: [...preset.camera.cameraPosition] as [number, number, number],
      cameraTarget: [...preset.camera.cameraTarget] as [number, number, number],
      cameraFovYDeg: preset.camera.cameraFovYDeg,
      cameraRollDeg: preset.camera.cameraRollDeg,
      dofEnabled: preset.camera.dofEnabled,
      dofFocusDistance: preset.camera.dofFocusDistance,
      dofFocusRange: preset.camera.dofFocusRange,
      dofBlurRadius: preset.camera.dofBlurRadius,
      dofFocusMode: preset.camera.dofFocusMode,
      dofFocusTargetClipId: mapLayerIdxToClip(preset.camera.dofFocusTargetLayerIndex),
      cameraKeyframes: camKeyframes,
      focusKeyframes,
    },
    clipPlanes,
  };
}

function parseSanitizedVec3(
  raw: unknown,
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  if (
    typeof raw[0] !== "number" ||
    !Number.isFinite(raw[0]) ||
    typeof raw[1] !== "number" ||
    !Number.isFinite(raw[1]) ||
    typeof raw[2] !== "number" ||
    !Number.isFinite(raw[2])
  ) {
    return null;
  }
  return [
    roundNum(clampNumber(raw[0], min[0], max[0])),
    roundNum(clampNumber(raw[1], min[1], max[1])),
    roundNum(clampNumber(raw[2], min[2], max[2])),
  ];
}

function parseSanitizedLayerIndex(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const rounded = Math.round(raw);
  if (rounded < 0 || rounded >= MAX_DEPTH_CAMERA_PLANES) return null;
  return rounded;
}

function parseSanitizedCamera(raw: unknown):
  | {
      readonly ok: true;
      readonly camera: DepthCameraExportableConfig;
      readonly sanitizedCount: number;
    }
  | { readonly ok: false } {
  if (!raw || typeof raw !== "object") return { ok: false };
  const obj = raw as Record<string, unknown>;
  let sanitizedCount = 0;

  const pos = parseSanitizedVec3(obj.cameraPosition, [-20, -20, 0.5], [20, 20, 50]);
  const target = parseSanitizedVec3(obj.cameraTarget, [-20, -20, -50], [20, 20, 50]);
  if (!pos) sanitizedCount += 1;
  if (!target) sanitizedCount += 1;

  let fov = 45;
  if (typeof obj.cameraFovYDeg === "number" && Number.isFinite(obj.cameraFovYDeg)) {
    fov = roundNum(clampNumber(obj.cameraFovYDeg, 1, 175), 1);
    if (obj.cameraFovYDeg < 1 || obj.cameraFovYDeg > 175) sanitizedCount += 1;
  } else {
    sanitizedCount += 1;
  }

  const roll =
    typeof obj.cameraRollDeg === "number" && Number.isFinite(obj.cameraRollDeg)
      ? roundNum(clampNumber(obj.cameraRollDeg, -180, 180), 1)
      : 0;

  const focusDist =
    typeof obj.dofFocusDistance === "number" && Number.isFinite(obj.dofFocusDistance)
      ? roundNum(clampNumber(obj.dofFocusDistance, 0.1, 500))
      : 5;
  const focusRange =
    typeof obj.dofFocusRange === "number" && Number.isFinite(obj.dofFocusRange)
      ? roundNum(clampNumber(obj.dofFocusRange, 0.05, 200))
      : 0.8;
  let blurRadius = 8;
  if (typeof obj.dofBlurRadius === "number" && Number.isFinite(obj.dofBlurRadius)) {
    blurRadius = roundNum(clampNumber(obj.dofBlurRadius, 0, 24), 2);
    if (obj.dofBlurRadius < 0 || obj.dofBlurRadius > 24) sanitizedCount += 1;
  } else {
    sanitizedCount += 1;
  }

  let focusMode: DepthFocusMode = "follow_clip";
  if (typeof obj.dofFocusMode === "string" && VALID_FOCUS_MODES.has(obj.dofFocusMode)) {
    focusMode = obj.dofFocusMode as DepthFocusMode;
  } else if (obj.dofFocusMode !== undefined) {
    sanitizedCount += 1;
  }

  const rawCamKfs = Array.isArray(obj.cameraKeyframes) ? obj.cameraKeyframes : [];
  const cameraKeyframes: DepthCameraExportableKeyframe[] = [];
  for (const item of rawCamKfs) {
    if (cameraKeyframes.length >= MAX_DEPTH_CAMERA_KEYFRAMES) {
      sanitizedCount += 1;
      continue;
    }
    if (!item || typeof item !== "object") {
      sanitizedCount += 1;
      continue;
    }
    const k = item as Record<string, unknown>;
    if (typeof k.timeMs !== "number" || !Number.isFinite(k.timeMs)) {
      sanitizedCount += 1;
      continue;
    }
    const kPos = parseSanitizedVec3(k.position, [-20, -20, 0.5], [20, 20, 50]);
    const kTarget = parseSanitizedVec3(k.target, [-20, -20, -50], [20, 20, 50]);
    if (!kPos || !kTarget) {
      sanitizedCount += 1;
      continue;
    }
    cameraKeyframes.push({
      timeMs: Math.max(0, Math.round(k.timeMs)),
      position: kPos,
      target: kTarget,
      fovYDeg:
        typeof k.fovYDeg === "number" && Number.isFinite(k.fovYDeg)
          ? roundNum(clampNumber(k.fovYDeg, 1, 175), 1)
          : 45,
      rollDeg:
        typeof k.rollDeg === "number" && Number.isFinite(k.rollDeg)
          ? roundNum(clampNumber(k.rollDeg, -180, 180), 1)
          : 0,
      easing: sanitizeEasing(k.easing),
    });
  }

  const rawFocusKfs = Array.isArray(obj.focusKeyframes) ? obj.focusKeyframes : [];
  const focusKeyframes: DepthCameraExportableFocusKeyframe[] = [];
  for (const item of rawFocusKfs) {
    if (focusKeyframes.length >= MAX_DEPTH_CAMERA_KEYFRAMES) {
      sanitizedCount += 1;
      continue;
    }
    if (!item || typeof item !== "object") {
      sanitizedCount += 1;
      continue;
    }
    const k = item as Record<string, unknown>;
    if (
      typeof k.timeMs !== "number" ||
      !Number.isFinite(k.timeMs) ||
      typeof k.focusDistance !== "number" ||
      !Number.isFinite(k.focusDistance)
    ) {
      sanitizedCount += 1;
      continue;
    }
    focusKeyframes.push({
      timeMs: Math.max(0, Math.round(k.timeMs)),
      focusDistance: roundNum(clampNumber(k.focusDistance, 0.1, 500)),
      focusRange:
        typeof k.focusRange === "number" && Number.isFinite(k.focusRange)
          ? roundNum(clampNumber(k.focusRange, 0.05, 200))
          : 0.8,
      blurRadius:
        typeof k.blurRadius === "number" && Number.isFinite(k.blurRadius)
          ? roundNum(clampNumber(k.blurRadius, 0, 24), 2)
          : 8,
      focusTargetLayerIndex: parseSanitizedLayerIndex(k.focusTargetLayerIndex),
      easing: sanitizeEasing(k.easing),
    });
  }

  return {
    ok: true,
    camera: {
      enabled: Boolean(obj.enabled),
      cameraPosition: pos ?? [0, 0, 5],
      cameraTarget: target ?? [0, 0, 0],
      cameraFovYDeg: fov,
      cameraRollDeg: roll,
      dofEnabled: obj.dofEnabled !== undefined ? Boolean(obj.dofEnabled) : true,
      dofFocusDistance: focusDist,
      dofFocusRange: focusRange,
      dofBlurRadius: blurRadius,
      dofFocusMode: focusMode,
      dofFocusTargetLayerIndex: parseSanitizedLayerIndex(obj.dofFocusTargetLayerIndex),
      cameraKeyframes,
      focusKeyframes,
    },
    sanitizedCount,
  };
}

function parseSanitizedPlanes(raw: unknown): {
  readonly planes: DepthCameraOrderedPlane[];
  readonly sanitizedCount: number;
} {
  if (!Array.isArray(raw)) return { planes: [], sanitizedCount: 0 };
  const planes: DepthCameraOrderedPlane[] = [];
  let sanitizedCount = 0;
  for (const item of raw) {
    if (planes.length >= MAX_DEPTH_CAMERA_PLANES) {
      sanitizedCount += 1;
      continue;
    }
    if (!item || typeof item !== "object") {
      sanitizedCount += 1;
      continue;
    }
    const p = item as Record<string, unknown>;
    const layerIndex = parseSanitizedLayerIndex(p.layerIndex);
    if (layerIndex === null || typeof p.depthZ !== "number" || !Number.isFinite(p.depthZ)) {
      sanitizedCount += 1;
      continue;
    }
    planes.push({
      layerIndex,
      enabled: p.enabled !== undefined ? Boolean(p.enabled) : true,
      depthZ: roundNum(clampNumber(p.depthZ, -50, 50)),
      offsetX:
        typeof p.offsetX === "number" && Number.isFinite(p.offsetX)
          ? roundNum(clampNumber(p.offsetX, -20, 20))
          : 0,
      offsetY:
        typeof p.offsetY === "number" && Number.isFinite(p.offsetY)
          ? roundNum(clampNumber(p.offsetY, -20, 20))
          : 0,
      scale:
        typeof p.scale === "number" && Number.isFinite(p.scale)
          ? roundNum(clampNumber(p.scale, 0.05, 20))
          : 1,
      rotationXDeg:
        typeof p.rotationXDeg === "number" && Number.isFinite(p.rotationXDeg)
          ? roundNum(clampNumber(p.rotationXDeg, -89, 89), 1)
          : 0,
      rotationYDeg:
        typeof p.rotationYDeg === "number" && Number.isFinite(p.rotationYDeg)
          ? roundNum(clampNumber(p.rotationYDeg, -89, 89), 1)
          : 0,
      rotationZDeg:
        typeof p.rotationZDeg === "number" && Number.isFinite(p.rotationZDeg)
          ? roundNum(clampNumber(p.rotationZDeg, -360, 360), 1)
          : 0,
      autoScaleForDepth: p.autoScaleForDepth !== undefined ? Boolean(p.autoScaleForDepth) : true,
    });
  }
  return { planes, sanitizedCount };
}

function getSafeStorage(
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): Pick<Storage, "getItem" | "setItem"> | null {
  if (storage !== undefined) return storage;
  if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function loadDepthCameraPresets(
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): DepthCameraPresetRecord[] {
  const target = getSafeStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(DEPTH_CAMERA_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: DepthCameraPresetRecord[] = [];
    for (const item of parsed) {
      if (out.length >= MAX_DEPTH_CAMERA_PRESETS) break;
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const name =
        typeof obj.name === "string"
          ? sanitizeDepthCameraText(obj.name, MAX_DEPTH_CAMERA_NAME_LENGTH)
          : "";
      if (!name || isBuiltinDepthCameraNameOrId(name)) continue;
      const camRes = parseSanitizedCamera(obj.camera);
      if (!camRes.ok) continue;
      const planesRes = parseSanitizedPlanes(obj.planes);
      const now = new Date().toISOString();
      out.push({
        id: makePresetId(out),
        name,
        memo:
          typeof obj.memo === "string"
            ? sanitizeDepthCameraText(obj.memo, MAX_DEPTH_CAMERA_MEMO_LENGTH)
            : "",
        favorite: Boolean(obj.favorite),
        camera: camRes.camera,
        planes: planesRes.planes,
        createdAt: typeof obj.createdAt === "string" ? obj.createdAt : now,
        updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : now,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function persistDepthCameraPresets(
  presets: readonly DepthCameraPresetRecord[],
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): boolean {
  const target = getSafeStorage(storage);
  if (!target) return false;
  try {
    target.setItem(DEPTH_CAMERA_STORAGE_KEY, JSON.stringify(presets));
    return true;
  } catch {
    return false;
  }
}

export function sortAndFilterDepthCameraPresets(
  presets: readonly DepthCameraPresetRecord[],
  query: string,
  favoriteOnly: boolean,
): DepthCameraPresetRecord[] {
  const needle = sanitizeDepthCameraText(query, MAX_DEPTH_CAMERA_NAME_LENGTH).toLowerCase();
  return [...presets]
    .filter((preset) => {
      if (favoriteOnly && !preset.favorite) return false;
      if (!needle) return true;
      return (
        preset.name.toLowerCase().includes(needle) || preset.memo.toLowerCase().includes(needle)
      );
    })
    .sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, "ja");
    });
}

export function saveDepthCameraPreset(
  presets: readonly DepthCameraPresetRecord[],
  input: {
    readonly name: string;
    readonly memo?: string;
    readonly favorite?: boolean;
    readonly camera: DepthCameraConfig;
    readonly clipPlanes: Readonly<Record<string, ClipDepthPlaneConfig>>;
    readonly orderedLayers: readonly DepthCameraLayerMeta[];
  },
):
  | {
      readonly ok: true;
      readonly presets: readonly DepthCameraPresetRecord[];
      readonly saved: DepthCameraPresetRecord;
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string } {
  const name = sanitizeDepthCameraText(input.name, MAX_DEPTH_CAMERA_NAME_LENGTH);
  if (!name) {
    return { ok: false, message: "レシピ名を入力してください。" };
  }
  if (isBuiltinDepthCameraNameOrId(name)) {
    return {
      ok: false,
      message: `既定見本「${name}」は保護されているため上書きできません。別の名前を付けてください。`,
    };
  }
  const memo = sanitizeDepthCameraText(input.memo ?? "", MAX_DEPTH_CAMERA_MEMO_LENGTH);
  const camera = toExportableCameraConfig(input.camera, input.orderedLayers);
  const planes = toOrderedPlanes(input.clipPlanes, input.orderedLayers);
  const now = new Date().toISOString();

  const existingIdx = presets.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
  if (existingIdx >= 0) {
    const prev = presets[existingIdx];
    const updated: DepthCameraPresetRecord = {
      ...prev,
      name,
      memo,
      favorite: input.favorite ?? prev.favorite,
      camera,
      planes,
      updatedAt: now,
    };
    const next = [...presets];
    next[existingIdx] = updated;
    return {
      ok: true,
      presets: next,
      saved: updated,
      message: `独自カメラ設定「${name}」を更新しました。`,
    };
  }

  if (presets.length >= MAX_DEPTH_CAMERA_PRESETS) {
    return {
      ok: false,
      message: `独自カメラ設定の上限（${MAX_DEPTH_CAMERA_PRESETS}件）に達しています。不要な設定を削除してください。`,
    };
  }

  const created: DepthCameraPresetRecord = {
    id: makePresetId(presets),
    name,
    memo,
    favorite: Boolean(input.favorite),
    camera,
    planes,
    createdAt: now,
    updatedAt: now,
  };
  return {
    ok: true,
    presets: [created, ...presets],
    saved: created,
    message: `独自カメラ設定「${name}」を保存しました。`,
  };
}

export function toggleDepthCameraPresetFavorite(
  presets: readonly DepthCameraPresetRecord[],
  presetId: string,
): DepthCameraPresetRecord[] {
  return presets.map((preset) =>
    preset.id === presetId
      ? { ...preset, favorite: !preset.favorite, updatedAt: new Date().toISOString() }
      : preset,
  );
}

export function deleteDepthCameraPreset(
  presets: readonly DepthCameraPresetRecord[],
  presetId: string,
):
  | {
      readonly ok: true;
      readonly presets: readonly DepthCameraPresetRecord[];
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string } {
  if (isBuiltinDepthCameraNameOrId(presetId)) {
    return { ok: false, message: "既定の 3 種見本は削除できません。" };
  }
  const target = presets.find((p) => p.id === presetId);
  if (!target) {
    return { ok: false, message: "削除対象の設定が見つかりませんでした。" };
  }
  if (isBuiltinDepthCameraNameOrId(target.name)) {
    return { ok: false, message: "既定の 3 種見本は削除できません。" };
  }
  return {
    ok: true,
    presets: presets.filter((p) => p.id !== presetId),
    message: `独自カメラ設定「${target.name}」を削除しました。`,
  };
}

export function exportDepthCameraMarkdown(
  camera: DepthCameraConfig,
  clipPlanes: Readonly<Record<string, ClipDepthPlaneConfig>>,
  orderedLayers: readonly DepthCameraLayerMeta[],
  presets: readonly DepthCameraPresetRecord[],
): DepthCameraExportResult {
  const safeCam = toExportableCameraConfig(camera, orderedLayers);
  const planes = toOrderedPlanes(clipPlanes, orderedLayers);
  const lines: string[] = [
    "# 多層カメラ・ピント撮影指示表",
    "",
    `- 多層カメラ: ${safeCam.enabled ? "ON" : "OFF"} / 被写界深度: ${safeCam.dofEnabled ? "ON" : "OFF"}`,
    `- 基準カメラ位置: X ${safeCam.cameraPosition[0].toFixed(2)} / Y ${safeCam.cameraPosition[1].toFixed(2)} / Z ${safeCam.cameraPosition[2].toFixed(2)}（画角 ${safeCam.cameraFovYDeg.toFixed(0)}°）`,
    `- ピント方式: ${focusModeLabel(safeCam.dofFocusMode)} / 距離 ${safeCam.dofFocusDistance.toFixed(2)} / 幅 ${safeCam.dofFocusRange.toFixed(2)} / ボケ ${safeCam.dofBlurRadius.toFixed(1)}px`,
    "",
    "## 奥行きレイヤー配置",
    "",
    "| 層番号 | 名称 | 役割 | 奥行き Z | 倍率 | 左右オフセット | 自動サイズ補正 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  if (planes.length === 0) {
    lines.push("| - | なし | - | - | - | - | - |");
  } else {
    for (const plane of planes) {
      const layerName = sanitizeDepthCameraText(
        orderedLayers[plane.layerIndex]?.displayName ?? `層 ${plane.layerIndex + 1}`,
        48,
      );
      lines.push(
        `| ${plane.layerIndex + 1} | ${layerName} | ${formatDepthRoleLabel(plane.depthZ)} | ${plane.depthZ.toFixed(2)} | ${plane.scale.toFixed(2)}x | ${plane.offsetX.toFixed(2)} | ${plane.autoScaleForDepth ? "ON" : "OFF"} |`,
      );
    }
  }
  lines.push("", "## カメラ変化点", "");
  if (safeCam.cameraKeyframes.length === 0) {
    lines.push("なし");
  } else {
    lines.push("| 時刻ms | 位置 X / Y / Z | 画角 | 補間 |", "| --- | --- | --- | --- |");
    for (const kf of safeCam.cameraKeyframes) {
      lines.push(
        `| ${kf.timeMs} | ${kf.position[0].toFixed(2)} / ${kf.position[1].toFixed(2)} / ${kf.position[2].toFixed(2)} | ${kf.fovYDeg.toFixed(0)}° | ${easingLabel(kf.easing)} |`,
      );
    }
  }
  lines.push("", "## ピント移動変化点", "");
  if (safeCam.focusKeyframes.length === 0) {
    lines.push("なし");
  } else {
    lines.push(
      "| 時刻ms | 対象層 | 距離 | 幅 | ボケpx | 補間 |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const kf of safeCam.focusKeyframes) {
      const targetLabel =
        kf.focusTargetLayerIndex !== null ? `層 ${kf.focusTargetLayerIndex + 1}` : "手動";
      lines.push(
        `| ${kf.timeMs} | ${targetLabel} | ${kf.focusDistance.toFixed(2)} | ${kf.focusRange.toFixed(2)} | ${kf.blurRadius.toFixed(1)} | ${easingLabel(kf.easing)} |`,
      );
    }
  }
  lines.push("", "## 保存済み独自カメラ設定", "");
  if (presets.length === 0) {
    lines.push("保存済みの独自カメラ設定はありません。");
  } else {
    lines.push("| お気に入り | 名前 | 層数 | カメラ点 | ピント点 | メモ |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const preset of presets) {
      lines.push(
        `| ${preset.favorite ? "★" : ""} | ${sanitizeDepthCameraText(preset.name, MAX_DEPTH_CAMERA_NAME_LENGTH)} | ${preset.planes.length} | ${preset.camera.cameraKeyframes.length} | ${preset.camera.focusKeyframes.length} | ${sanitizeDepthCameraText(preset.memo, MAX_DEPTH_CAMERA_MEMO_LENGTH)} |`,
      );
    }
  }
  return {
    ok: true,
    content: lines.join("\n"),
    filename: "depth-camera-sheet.md",
    message: `Markdown 撮影指示表（層 ${planes.length} / 独自設定 ${presets.length} 件・内部識別子と絶対パスなし）を作成しました。`,
  };
}

export function exportDepthCameraCsv(
  camera: DepthCameraConfig,
  clipPlanes: Readonly<Record<string, ClipDepthPlaneConfig>>,
  orderedLayers: readonly DepthCameraLayerMeta[],
  presets: readonly DepthCameraPresetRecord[],
): DepthCameraExportResult {
  const safeCam = toExportableCameraConfig(camera, orderedLayers);
  const planes = toOrderedPlanes(clipPlanes, orderedLayers);
  const rows: string[] = [
    [
      "種別",
      "名前",
      "層番号",
      "時刻ms",
      "X",
      "Y",
      "Z",
      "画角deg",
      "ピント距離",
      "ピント幅",
      "ボケpx",
      "補間",
      "お気に入り",
      "メモ",
    ]
      .map(escapeCsvCell)
      .join(","),
  ];
  for (const plane of planes) {
    const label = sanitizeDepthCameraText(
      orderedLayers[plane.layerIndex]?.displayName ?? `層 ${plane.layerIndex + 1}`,
      48,
    );
    rows.push(
      [
        "奥行き層",
        label,
        plane.layerIndex + 1,
        0,
        plane.offsetX,
        plane.offsetY,
        plane.depthZ,
        "",
        "",
        "",
        "",
        formatDepthRoleLabel(plane.depthZ),
        "",
        "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const kf of safeCam.cameraKeyframes) {
    rows.push(
      [
        "カメラ変化点",
        "",
        "",
        kf.timeMs,
        kf.position[0],
        kf.position[1],
        kf.position[2],
        kf.fovYDeg,
        "",
        "",
        "",
        easingLabel(kf.easing),
        "",
        "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const kf of safeCam.focusKeyframes) {
    rows.push(
      [
        "ピント変化点",
        "",
        kf.focusTargetLayerIndex !== null ? kf.focusTargetLayerIndex + 1 : "",
        kf.timeMs,
        "",
        "",
        "",
        "",
        kf.focusDistance,
        kf.focusRange,
        kf.blurRadius,
        easingLabel(kf.easing),
        "",
        "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const preset of presets) {
    rows.push(
      [
        "独自設定",
        sanitizeDepthCameraText(preset.name, MAX_DEPTH_CAMERA_NAME_LENGTH),
        preset.planes.length,
        0,
        preset.camera.cameraPosition[0],
        preset.camera.cameraPosition[1],
        preset.camera.cameraPosition[2],
        preset.camera.cameraFovYDeg,
        preset.camera.dofFocusDistance,
        preset.camera.dofFocusRange,
        preset.camera.dofBlurRadius,
        focusModeLabel(preset.camera.dofFocusMode),
        preset.favorite ? "★" : "",
        sanitizeDepthCameraText(preset.memo, MAX_DEPTH_CAMERA_MEMO_LENGTH),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return {
    ok: true,
    content: `${CSV_UTF8_BOM}${rows.join("\r\n")}`,
    filename: "depth-camera-sheet.csv",
    message: `CSV 撮影指示表（UTF-8 BOM・数式防御・独自設定 ${presets.length} 件）を作成しました。`,
  };
}

export function exportDepthCameraJson(
  presets: readonly DepthCameraPresetRecord[],
): DepthCameraExportResult {
  if (presets.length === 0) {
    return {
      ok: false,
      message: "書き出す独自カメラ設定が 0 件です。先に名前を付けて保存してください。",
    };
  }
  const payload = {
    schema: DEPTH_CAMERA_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    presets: presets.map((preset) => ({
      name: sanitizeDepthCameraText(preset.name, MAX_DEPTH_CAMERA_NAME_LENGTH),
      memo: sanitizeDepthCameraText(preset.memo, MAX_DEPTH_CAMERA_MEMO_LENGTH),
      favorite: Boolean(preset.favorite),
      camera: preset.camera,
      planes: preset.planes,
    })),
  };
  return {
    ok: true,
    content: JSON.stringify(payload, null, 2),
    filename: "depth-camera-presets.json",
    message: `共有パック（${presets.length} 件・内部識別子と絶対パスなし）を書き出しました。`,
  };
}

function makeRenamedTitle(baseName: string, usedNames: ReadonlySet<string>): string {
  for (let i = 2; i <= 999; i += 1) {
    const suffix = ` (${i})`;
    const trimmedBase = Array.from(baseName)
      .slice(0, Math.max(1, MAX_DEPTH_CAMERA_NAME_LENGTH - suffix.length))
      .join("");
    const candidate = `${trimmedBase}${suffix}`;
    if (!usedNames.has(candidate.toLowerCase()) && !isBuiltinDepthCameraNameOrId(candidate)) {
      return candidate;
    }
  }
  return `${Array.from(baseName)
    .slice(0, MAX_DEPTH_CAMERA_NAME_LENGTH - 3)
    .join("")}_別`;
}

export function importDepthCameraJson(
  rawJson: string,
  existingPresets: readonly DepthCameraPresetRecord[],
  policy: DepthCameraConflictPolicy,
): DepthCameraImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      presets: existingPresets,
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      rejected: 1,
      sanitizedCount: 0,
      message: "JSON の形式が正しくありません。内容を確認してください。",
    };
  }

  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      presets: existingPresets,
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      rejected: 1,
      sanitizedCount: 0,
      message: "読み込んだデータの構造が無効です。",
    };
  }

  const root = parsed as Record<string, unknown>;
  if (root.schema !== DEPTH_CAMERA_PACK_SCHEMA || !Array.isArray(root.presets)) {
    return {
      ok: false,
      presets: existingPresets,
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      rejected: 1,
      sanitizedCount: 0,
      message: "多層カメラ共有パック形式ではありません。",
    };
  }

  const working: DepthCameraPresetRecord[] = [...existingPresets];
  const usedNames = new Set(working.map((p) => p.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  let rejected = 0;
  let sanitizedCount = 0;
  const now = new Date().toISOString();

  for (const rawItem of root.presets) {
    if (!rawItem || typeof rawItem !== "object") {
      rejected += 1;
      continue;
    }
    const obj = rawItem as Record<string, unknown>;
    const rawName =
      typeof obj.name === "string"
        ? sanitizeDepthCameraText(obj.name, MAX_DEPTH_CAMERA_NAME_LENGTH)
        : "";
    if (!rawName || isBuiltinDepthCameraNameOrId(rawName)) {
      rejected += 1;
      continue;
    }
    const camRes = parseSanitizedCamera(obj.camera);
    if (!camRes.ok) {
      rejected += 1;
      continue;
    }
    const planesRes = parseSanitizedPlanes(obj.planes);
    sanitizedCount += camRes.sanitizedCount + planesRes.sanitizedCount;

    const memo =
      typeof obj.memo === "string"
        ? sanitizeDepthCameraText(obj.memo, MAX_DEPTH_CAMERA_MEMO_LENGTH)
        : "";
    const existingIdx = working.findIndex((p) => p.name.toLowerCase() === rawName.toLowerCase());

    if (existingIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        working[existingIdx] = {
          ...working[existingIdx],
          memo,
          favorite: Boolean(obj.favorite),
          camera: camRes.camera,
          planes: planesRes.planes,
          updatedAt: now,
        };
        overwritten += 1;
        continue;
      }
      if (working.length >= MAX_DEPTH_CAMERA_PRESETS) {
        skipped += 1;
        continue;
      }
      const nextName = makeRenamedTitle(rawName, usedNames);
      working.push({
        id: makePresetId(working),
        name: nextName,
        memo,
        favorite: Boolean(obj.favorite),
        camera: camRes.camera,
        planes: planesRes.planes,
        createdAt: now,
        updatedAt: now,
      });
      usedNames.add(nextName.toLowerCase());
      renamed += 1;
      continue;
    }

    if (working.length >= MAX_DEPTH_CAMERA_PRESETS) {
      skipped += 1;
      continue;
    }
    working.push({
      id: makePresetId(working),
      name: rawName,
      memo,
      favorite: Boolean(obj.favorite),
      camera: camRes.camera,
      planes: planesRes.planes,
      createdAt: now,
      updatedAt: now,
    });
    usedNames.add(rawName.toLowerCase());
    added += 1;
  }

  const parts = [
    added > 0 ? `追加 ${added}件` : "",
    overwritten > 0 ? `上書き ${overwritten}件` : "",
    renamed > 0 ? `別名保存 ${renamed}件` : "",
    skipped > 0 ? `スキップ ${skipped}件` : "",
    rejected > 0 ? `無効除外 ${rejected}件` : "",
    sanitizedCount > 0 ? `異常値補正 ${sanitizedCount}件` : "",
  ].filter(Boolean);

  return {
    ok: true,
    presets: working,
    added,
    overwritten,
    renamed,
    skipped,
    rejected,
    sanitizedCount,
    message:
      parts.length > 0
        ? `取り込み完了：${parts.join("・")}。`
        : "取り込み対象の設定がありませんでした。",
  };
}
