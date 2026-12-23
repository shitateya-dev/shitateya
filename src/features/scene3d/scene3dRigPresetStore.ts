import {
  cloneScene3DDepthOfField,
  createDefaultScene3DDepthOfField,
  normalizeScene3DDepthOfField,
  type Scene3DDepthOfFieldConfig,
} from "./scene3dDof";
import {
  cloneScene3DEnvironment,
  createDefaultScene3DEnvironment,
  normalizeScene3DEnvironment,
  type Scene3DEnvironmentConfig,
} from "./scene3dEnvironment";
import {
  type Camera3D,
  clampNumber,
  cloneVec3,
  DEFAULT_CAMERA_3D,
  DEFAULT_LIGHTING_RIG_3D,
  type LightingRig3D,
  type Vec3,
} from "./scene3dMath";
import {
  getStudioLightingRig,
  isStudioLightingRigId,
  STUDIO_LIGHTING_RIGS,
  type StudioLightingRigId,
} from "./scene3dMotionLighting";

export const SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY = "shitateya.scene3dCameraBookmarks.v1";
export const SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY = "shitateya.scene3dCustomLightingRigs.v1";
export const SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY = "shitateya.scene3dRigFavoriteIds.v1";
export const SCENE3D_RIG_PACK_FORMAT = "shitateya-scene3d-rig-pack";
export const SCENE3D_RIG_PACK_VERSION = 1;

export interface Scene3DCameraBookmark {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly camera: Camera3D;
  readonly dof: Scene3DDepthOfFieldConfig;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Scene3DCustomLightingRig {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly baseRigId: StudioLightingRigId;
  readonly useCustomLighting: boolean;
  readonly lighting: LightingRig3D;
  readonly environment: Scene3DEnvironmentConfig;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Scene3DRigPresetState {
  readonly cameraBookmarks: readonly Scene3DCameraBookmark[];
  readonly customLightingRigs: readonly Scene3DCustomLightingRig[];
  readonly favoriteIds: readonly string[];
}

export type Scene3DDuplicateMode = "skip" | "rename" | "overwrite";

export type Scene3DSaveCameraResult =
  | {
      readonly ok: true;
      readonly state: Scene3DRigPresetState;
      readonly bookmark: Scene3DCameraBookmark;
    }
  | { readonly ok: false; readonly error: string };

export type Scene3DSaveLightingResult =
  | {
      readonly ok: true;
      readonly state: Scene3DRigPresetState;
      readonly rig: Scene3DCustomLightingRig;
    }
  | { readonly ok: false; readonly error: string };

export type Scene3DExportRigPackResult =
  | {
      readonly ok: true;
      readonly json: string;
      readonly cameraCount: number;
      readonly lightingCount: number;
    }
  | { readonly ok: false; readonly error: string };

export interface Scene3DImportRigPackResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly cameraAdded: number;
  readonly cameraOverwritten: number;
  readonly cameraSkipped: number;
  readonly lightingAdded: number;
  readonly lightingOverwritten: number;
  readonly lightingSkipped: number;
  readonly rejected: number;
  readonly state: Scene3DRigPresetState;
}

let nextRigSeq = 1;

function generateId(prefix: "s3dc" | "s3dl"): string {
  const seq = nextRigSeq;
  nextRigSeq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

export function normalizeRigNameKey(name: string): string {
  return name.trim().toLocaleLowerCase("ja");
}

const BUILTIN_LIGHTING_NAME_KEYS: ReadonlySet<string> = new Set(
  STUDIO_LIGHTING_RIGS.flatMap((rig) => [
    normalizeRigNameKey(rig.label),
    normalizeRigNameKey(rig.shortLabel),
    normalizeRigNameKey(rig.id),
  ]),
);

export function isBuiltinLightingRigName(name: string): boolean {
  return BUILTIN_LIGHTING_NAME_KEYS.has(normalizeRigNameKey(name));
}

function getDefaultStorage(): Storage | null {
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

function readFinite(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}

function normalizeHex(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

function normalizeVec3(raw: unknown, fallback: Vec3, min: number, max: number): Vec3 {
  if (!raw || typeof raw !== "object") return cloneVec3(fallback);
  const obj = raw as Record<string, unknown>;
  return {
    x: clampNumber(readFinite(obj.x, fallback.x), min, max),
    y: clampNumber(readFinite(obj.y, fallback.y), min, max),
    z: clampNumber(readFinite(obj.z, fallback.z), min, max),
  };
}

export function cloneCamera3DSnapshot(camera: Camera3D): Camera3D {
  return {
    target: cloneVec3(camera.target),
    distance: clampNumber(readFinite(camera.distance, DEFAULT_CAMERA_3D.distance), 0.5, 100),
    yawDeg: clampNumber(readFinite(camera.yawDeg, DEFAULT_CAMERA_3D.yawDeg), -360, 360),
    pitchDeg: clampNumber(readFinite(camera.pitchDeg, DEFAULT_CAMERA_3D.pitchDeg), -85, 85),
    fovDeg: clampNumber(readFinite(camera.fovDeg, DEFAULT_CAMERA_3D.fovDeg), 15, 110),
    near: clampNumber(readFinite(camera.near, DEFAULT_CAMERA_3D.near), 0.01, 50),
    far: clampNumber(readFinite(camera.far, DEFAULT_CAMERA_3D.far), 10, 5000),
  };
}

function sanitizeCamera3D(raw: unknown): Camera3D | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const near = clampNumber(readFinite(obj.near, DEFAULT_CAMERA_3D.near), 0.01, 50);
  const farRaw = clampNumber(readFinite(obj.far, DEFAULT_CAMERA_3D.far), 10, 5000);
  return {
    target: normalizeVec3(obj.target, DEFAULT_CAMERA_3D.target, -50, 50),
    distance: clampNumber(readFinite(obj.distance, DEFAULT_CAMERA_3D.distance), 0.5, 100),
    yawDeg: clampNumber(readFinite(obj.yawDeg, DEFAULT_CAMERA_3D.yawDeg), -360, 360),
    pitchDeg: clampNumber(readFinite(obj.pitchDeg, DEFAULT_CAMERA_3D.pitchDeg), -85, 85),
    fovDeg: clampNumber(readFinite(obj.fovDeg, DEFAULT_CAMERA_3D.fovDeg), 15, 110),
    near,
    far: Math.max(near + 1, farRaw),
  };
}

export function cloneLightingRig3DSnapshot(lighting: LightingRig3D): LightingRig3D {
  return {
    ambient: {
      colorHex: normalizeHex(lighting.ambient.colorHex, DEFAULT_LIGHTING_RIG_3D.ambient.colorHex),
      intensity: clampNumber(
        readFinite(lighting.ambient.intensity, DEFAULT_LIGHTING_RIG_3D.ambient.intensity),
        0,
        3,
      ),
    },
    directional: {
      enabled: Boolean(lighting.directional.enabled),
      direction: cloneVec3(lighting.directional.direction),
      colorHex: normalizeHex(
        lighting.directional.colorHex,
        DEFAULT_LIGHTING_RIG_3D.directional.colorHex,
      ),
      intensity: clampNumber(
        readFinite(lighting.directional.intensity, DEFAULT_LIGHTING_RIG_3D.directional.intensity),
        0,
        5,
      ),
    },
    point: {
      enabled: Boolean(lighting.point.enabled),
      position: cloneVec3(lighting.point.position),
      colorHex: normalizeHex(lighting.point.colorHex, DEFAULT_LIGHTING_RIG_3D.point.colorHex),
      intensity: clampNumber(
        readFinite(lighting.point.intensity, DEFAULT_LIGHTING_RIG_3D.point.intensity),
        0,
        5,
      ),
      range: clampNumber(
        readFinite(lighting.point.range, DEFAULT_LIGHTING_RIG_3D.point.range),
        0.5,
        100,
      ),
    },
  };
}

function sanitizeLightingRig3D(raw: unknown): LightingRig3D | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const amb =
    obj.ambient && typeof obj.ambient === "object" ? (obj.ambient as Record<string, unknown>) : {};
  const dir =
    obj.directional && typeof obj.directional === "object"
      ? (obj.directional as Record<string, unknown>)
      : {};
  const pt =
    obj.point && typeof obj.point === "object" ? (obj.point as Record<string, unknown>) : {};
  return {
    ambient: {
      colorHex: normalizeHex(amb.colorHex, DEFAULT_LIGHTING_RIG_3D.ambient.colorHex),
      intensity: clampNumber(
        readFinite(amb.intensity, DEFAULT_LIGHTING_RIG_3D.ambient.intensity),
        0,
        3,
      ),
    },
    directional: {
      enabled:
        typeof dir.enabled === "boolean"
          ? dir.enabled
          : DEFAULT_LIGHTING_RIG_3D.directional.enabled,
      direction: normalizeVec3(
        dir.direction,
        DEFAULT_LIGHTING_RIG_3D.directional.direction,
        -10,
        10,
      ),
      colorHex: normalizeHex(dir.colorHex, DEFAULT_LIGHTING_RIG_3D.directional.colorHex),
      intensity: clampNumber(
        readFinite(dir.intensity, DEFAULT_LIGHTING_RIG_3D.directional.intensity),
        0,
        5,
      ),
    },
    point: {
      enabled: typeof pt.enabled === "boolean" ? pt.enabled : DEFAULT_LIGHTING_RIG_3D.point.enabled,
      position: normalizeVec3(pt.position, DEFAULT_LIGHTING_RIG_3D.point.position, -30, 30),
      colorHex: normalizeHex(pt.colorHex, DEFAULT_LIGHTING_RIG_3D.point.colorHex),
      intensity: clampNumber(
        readFinite(pt.intensity, DEFAULT_LIGHTING_RIG_3D.point.intensity),
        0,
        5,
      ),
      range: clampNumber(readFinite(pt.range, DEFAULT_LIGHTING_RIG_3D.point.range), 0.5, 100),
    },
  };
}

function cloneCameraBookmark(bookmark: Scene3DCameraBookmark): Scene3DCameraBookmark {
  return {
    ...bookmark,
    camera: cloneCamera3DSnapshot(bookmark.camera),
    dof: cloneScene3DDepthOfField(bookmark.dof),
  };
}

function cloneCustomLightingRig(rig: Scene3DCustomLightingRig): Scene3DCustomLightingRig {
  return {
    ...rig,
    lighting: cloneLightingRig3DSnapshot(rig.lighting),
    environment: cloneScene3DEnvironment(rig.environment),
  };
}

export function createEmptyScene3DRigPresetState(): Scene3DRigPresetState {
  return { cameraBookmarks: [], customLightingRigs: [], favoriteIds: [] };
}

export function countActiveFavoritesForIds(
  items: readonly { readonly id: string }[],
  favoriteIds: readonly string[],
): number {
  const valid = new Set(items.map((item) => item.id));
  const seen = new Set<string>();
  let count = 0;
  for (const id of favoriteIds) {
    if (valid.has(id) && !seen.has(id)) {
      seen.add(id);
      count += 1;
    }
  }
  return count;
}

export function loadScene3DRigPresetState(storage?: Storage | null): Scene3DRigPresetState {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return createEmptyScene3DRigPresetState();

  try {
    const now = new Date().toISOString();
    const rawCameras = target.getItem(SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY);
    const parsedCameras: unknown = rawCameras ? JSON.parse(rawCameras) : [];
    const cameraBookmarks: Scene3DCameraBookmark[] = [];
    const seenCamNames = new Set<string>();
    const allValidIds = new Set<string>();

    if (Array.isArray(parsedCameras)) {
      for (const item of parsedCameras) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
        if (!name) continue;
        const key = normalizeRigNameKey(name);
        if (seenCamNames.has(key)) continue;
        const camera = sanitizeCamera3D(rec.camera);
        if (!camera) continue;
        const rawId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : "";
        const id = rawId && !allValidIds.has(rawId) ? rawId : generateId("s3dc");
        allValidIds.add(id);
        seenCamNames.add(key);
        cameraBookmarks.push({
          id,
          name,
          memo: typeof rec.memo === "string" ? rec.memo.trim().slice(0, 240) : "",
          camera,
          dof: rec.dof
            ? normalizeScene3DDepthOfField(rec.dof as Partial<Scene3DDepthOfFieldConfig>)
            : createDefaultScene3DDepthOfField(),
          createdAt: typeof rec.createdAt === "string" ? rec.createdAt : now,
          updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : now,
        });
      }
    }

    const rawRigs = target.getItem(SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY);
    const parsedRigs: unknown = rawRigs ? JSON.parse(rawRigs) : [];
    const customLightingRigs: Scene3DCustomLightingRig[] = [];
    const seenRigNames = new Set<string>();

    if (Array.isArray(parsedRigs)) {
      for (const item of parsedRigs) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
        if (!name || isBuiltinLightingRigName(name)) continue;
        const key = normalizeRigNameKey(name);
        if (seenRigNames.has(key)) continue;
        const lighting = sanitizeLightingRig3D(rec.lighting);
        if (!lighting) continue;
        const rawId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : "";
        const id = rawId && !allValidIds.has(rawId) ? rawId : generateId("s3dl");
        allValidIds.add(id);
        seenRigNames.add(key);
        const baseRigId: StudioLightingRigId = isStudioLightingRigId(rec.baseRigId)
          ? rec.baseRigId
          : "three_point";
        customLightingRigs.push({
          id,
          name,
          memo: typeof rec.memo === "string" ? rec.memo.trim().slice(0, 240) : "",
          baseRigId,
          useCustomLighting:
            typeof rec.useCustomLighting === "boolean" ? rec.useCustomLighting : true,
          lighting,
          environment: rec.environment
            ? normalizeScene3DEnvironment(rec.environment as Partial<Scene3DEnvironmentConfig>)
            : createDefaultScene3DEnvironment(),
          createdAt: typeof rec.createdAt === "string" ? rec.createdAt : now,
          updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : now,
        });
      }
    }

    const rawFavs = target.getItem(SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY);
    const parsedFavs: unknown = rawFavs ? JSON.parse(rawFavs) : [];
    const favoriteIds: string[] = [];
    const seenFavs = new Set<string>();
    if (Array.isArray(parsedFavs)) {
      for (const id of parsedFavs) {
        if (typeof id === "string" && allValidIds.has(id) && !seenFavs.has(id)) {
          seenFavs.add(id);
          favoriteIds.push(id);
        }
      }
    }

    return { cameraBookmarks, customLightingRigs, favoriteIds };
  } catch {
    return createEmptyScene3DRigPresetState();
  }
}

export function saveScene3DRigPresetState(
  state: Scene3DRigPresetState,
  storage?: Storage | null,
): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    const validIds = new Set<string>([
      ...state.cameraBookmarks.map((b) => b.id),
      ...state.customLightingRigs.map((r) => r.id),
    ]);
    const cleanFavs = Array.from(new Set(state.favoriteIds.filter((id) => validIds.has(id))));
    target.setItem(SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY, JSON.stringify(state.cameraBookmarks));
    target.setItem(
      SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY,
      JSON.stringify(state.customLightingRigs),
    );
    target.setItem(SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY, JSON.stringify(cleanFavs));
  } catch {
    // Ignore storage quota / privacy mode failures cleanly.
  }
}

export function saveCameraBookmark(
  state: Scene3DRigPresetState,
  input: {
    name: string;
    memo?: string;
    camera: Camera3D;
    dof: Scene3DDepthOfFieldConfig;
  },
): Scene3DSaveCameraResult {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, error: "構図ブックマーク名を入力してください" };
  }
  const key = normalizeRigNameKey(name);
  if (state.cameraBookmarks.some((b) => normalizeRigNameKey(b.name) === key)) {
    return { ok: false, error: `同じ名前のカメラ構図「${name}」が既に存在します` };
  }
  const now = new Date().toISOString();
  const bookmark: Scene3DCameraBookmark = {
    id: generateId("s3dc"),
    name: name.slice(0, 64),
    memo: (input.memo ?? "").trim().slice(0, 240),
    camera: cloneCamera3DSnapshot(input.camera),
    dof: cloneScene3DDepthOfField(input.dof),
    createdAt: now,
    updatedAt: now,
  };
  return {
    ok: true,
    bookmark: cloneCameraBookmark(bookmark),
    state: {
      ...state,
      cameraBookmarks: [bookmark, ...state.cameraBookmarks],
    },
  };
}

export function deleteCameraBookmark(
  state: Scene3DRigPresetState,
  bookmarkId: string,
): Scene3DRigPresetState {
  const next = state.cameraBookmarks.filter((b) => b.id !== bookmarkId);
  if (next.length === state.cameraBookmarks.length) return state;
  return {
    ...state,
    cameraBookmarks: next,
    favoriteIds: state.favoriteIds.filter((id) => id !== bookmarkId),
  };
}

export function saveCustomLightingRig(
  state: Scene3DRigPresetState,
  input: {
    name: string;
    memo?: string;
    baseRigId: StudioLightingRigId;
    useCustomLighting: boolean;
    lighting: LightingRig3D;
    environment: Scene3DEnvironmentConfig;
  },
): Scene3DSaveLightingResult {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, error: "照明リグ名を入力してください" };
  }
  if (isBuiltinLightingRigName(name)) {
    return { ok: false, error: `既定の照明名「${name}」は上書き・重複登録できません` };
  }
  const key = normalizeRigNameKey(name);
  if (state.customLightingRigs.some((r) => normalizeRigNameKey(r.name) === key)) {
    return { ok: false, error: `同じ名前の照明リグ「${name}」が既に存在します` };
  }
  const now = new Date().toISOString();
  const rig: Scene3DCustomLightingRig = {
    id: generateId("s3dl"),
    name: name.slice(0, 64),
    memo: (input.memo ?? "").trim().slice(0, 240),
    baseRigId: isStudioLightingRigId(input.baseRigId) ? input.baseRigId : "three_point",
    useCustomLighting: Boolean(input.useCustomLighting),
    lighting: cloneLightingRig3DSnapshot(input.lighting),
    environment: cloneScene3DEnvironment(input.environment),
    createdAt: now,
    updatedAt: now,
  };
  return {
    ok: true,
    rig: cloneCustomLightingRig(rig),
    state: {
      ...state,
      customLightingRigs: [rig, ...state.customLightingRigs],
    },
  };
}

export function deleteCustomLightingRig(
  state: Scene3DRigPresetState,
  rigId: string,
): Scene3DRigPresetState {
  // Built-in 5 studio lighting rigs are never stored here and cannot be deleted.
  const next = state.customLightingRigs.filter((r) => r.id !== rigId);
  if (next.length === state.customLightingRigs.length) return state;
  return {
    ...state,
    customLightingRigs: next,
    favoriteIds: state.favoriteIds.filter((id) => id !== rigId),
  };
}

export function toggleScene3DRigFavorite(
  state: Scene3DRigPresetState,
  id: string,
): Scene3DRigPresetState {
  const existsInItems =
    state.cameraBookmarks.some((b) => b.id === id) ||
    state.customLightingRigs.some((r) => r.id === id);
  if (!existsInItems) return state;
  const isFav = state.favoriteIds.includes(id);
  return {
    ...state,
    favoriteIds: isFav
      ? state.favoriteIds.filter((favId) => favId !== id)
      : [...state.favoriteIds, id],
  };
}

export function filterAndSortCameraBookmarks(
  state: Scene3DRigPresetState,
  query: string,
  favoritesOnly: boolean,
): Scene3DCameraBookmark[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLocaleLowerCase("ja");
  return state.cameraBookmarks
    .filter((b) => {
      if (favoritesOnly && !favSet.has(b.id)) return false;
      if (!q) return true;
      return (
        b.name.toLocaleLowerCase("ja").includes(q) || b.memo.toLocaleLowerCase("ja").includes(q)
      );
    })
    .slice()
    .sort((a, b) => {
      const af = favSet.has(a.id) ? 1 : 0;
      const bf = favSet.has(b.id) ? 1 : 0;
      if (af !== bf) return bf - af;
      if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
      return a.name.localeCompare(b.name, "ja");
    });
}

export function filterAndSortCustomLightingRigs(
  state: Scene3DRigPresetState,
  query: string,
  favoritesOnly: boolean,
): Scene3DCustomLightingRig[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLocaleLowerCase("ja");
  return state.customLightingRigs
    .filter((r) => {
      if (favoritesOnly && !favSet.has(r.id)) return false;
      if (!q) return true;
      const baseRig = getStudioLightingRig(r.baseRigId);
      return (
        r.name.toLocaleLowerCase("ja").includes(q) ||
        r.memo.toLocaleLowerCase("ja").includes(q) ||
        baseRig.label.toLocaleLowerCase("ja").includes(q) ||
        baseRig.shortLabel.toLocaleLowerCase("ja").includes(q)
      );
    })
    .slice()
    .sort((a, b) => {
      const af = favSet.has(a.id) ? 1 : 0;
      const bf = favSet.has(b.id) ? 1 : 0;
      if (af !== bf) return bf - af;
      if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
      return a.name.localeCompare(b.name, "ja");
    });
}

function generateUniqueName(baseName: string, takenKeys: ReadonlySet<string>): string {
  const clean = baseName.trim().slice(0, 56) || "設定";
  let suffix = 2;
  while (
    takenKeys.has(normalizeRigNameKey(`${clean} (${suffix})`)) ||
    isBuiltinLightingRigName(`${clean} (${suffix})`)
  ) {
    suffix += 1;
  }
  return `${clean} (${suffix})`;
}

export function exportScene3DRigPackJson(state: Scene3DRigPresetState): Scene3DExportRigPackResult {
  if (state.cameraBookmarks.length === 0 && state.customLightingRigs.length === 0) {
    return {
      ok: false,
      error: "書き出す自作カメラ構図または照明リグがまだありません",
    };
  }
  // Explicitly strip all internal IDs (s3dc_ / s3dl_) from exported JSON.
  const payload = {
    format: SCENE3D_RIG_PACK_FORMAT,
    version: SCENE3D_RIG_PACK_VERSION,
    cameraBookmarks: state.cameraBookmarks.map((b) => ({
      name: b.name,
      memo: b.memo,
      camera: cloneCamera3DSnapshot(b.camera),
      dof: cloneScene3DDepthOfField(b.dof),
    })),
    customLightingRigs: state.customLightingRigs.map((r) => ({
      name: r.name,
      memo: r.memo,
      baseRigId: r.baseRigId,
      useCustomLighting: Boolean(r.useCustomLighting),
      lighting: cloneLightingRig3DSnapshot(r.lighting),
      environment: cloneScene3DEnvironment(r.environment),
    })),
  };
  return {
    ok: true,
    cameraCount: state.cameraBookmarks.length,
    lightingCount: state.customLightingRigs.length,
    json: JSON.stringify(payload, null, 2),
  };
}

export function importScene3DRigPackJson(
  state: Scene3DRigPresetState,
  rawJson: string,
  duplicateMode: Scene3DDuplicateMode,
): Scene3DImportRigPackResult {
  const emptyResult = (error: string): Scene3DImportRigPackResult => ({
    ok: false,
    error,
    cameraAdded: 0,
    cameraOverwritten: 0,
    cameraSkipped: 0,
    lightingAdded: 0,
    lightingOverwritten: 0,
    lightingSkipped: 0,
    rejected: 0,
    state,
  });

  const trimmed = rawJson.trim();
  if (!trimmed) return emptyResult("取り込む JSON データを入力してください");

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return emptyResult("JSON の形式が正しくありません");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return emptyResult("リグパックの構造が正しくありません");
  }

  const root = parsed as Record<string, unknown>;
  const hasCamArray = Array.isArray(root.cameraBookmarks);
  const hasLightArray = Array.isArray(root.customLightingRigs);
  if (!hasCamArray && !hasLightArray) {
    return emptyResult("カメラ構図または照明リグの一覧が見つかりません");
  }

  const nextCameras = state.cameraBookmarks.map(cloneCameraBookmark);
  const camIdxByName = new Map<string, number>();
  const camTakenKeys = new Set<string>();
  nextCameras.forEach((b, i) => {
    const k = normalizeRigNameKey(b.name);
    camIdxByName.set(k, i);
    camTakenKeys.add(k);
  });

  const nextRigs = state.customLightingRigs.map(cloneCustomLightingRig);
  const rigIdxByName = new Map<string, number>();
  const rigTakenKeys = new Set<string>();
  nextRigs.forEach((r, i) => {
    const k = normalizeRigNameKey(r.name);
    rigIdxByName.set(k, i);
    rigTakenKeys.add(k);
  });

  let cameraAdded = 0;
  let cameraOverwritten = 0;
  let cameraSkipped = 0;
  let lightingAdded = 0;
  let lightingOverwritten = 0;
  let lightingSkipped = 0;
  let rejected = 0;
  const now = new Date().toISOString();

  if (hasCamArray) {
    for (const item of root.cameraBookmarks as unknown[]) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        rejected += 1;
        continue;
      }
      const rec = item as Record<string, unknown>;
      const rawName = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
      const camera = sanitizeCamera3D(rec.camera);
      if (!rawName || !camera) {
        rejected += 1;
        continue;
      }
      const dof = rec.dof
        ? normalizeScene3DDepthOfField(rec.dof as Partial<Scene3DDepthOfFieldConfig>)
        : createDefaultScene3DDepthOfField();
      const memo = typeof rec.memo === "string" ? rec.memo.trim().slice(0, 240) : "";
      const key = normalizeRigNameKey(rawName);
      const existingIdx = camIdxByName.get(key);

      if (existingIdx !== undefined) {
        if (duplicateMode === "skip") {
          cameraSkipped += 1;
          continue;
        }
        if (duplicateMode === "overwrite") {
          const existing = nextCameras[existingIdx];
          // Preserve existing ID so favorite state stays intact.
          nextCameras[existingIdx] = { ...existing, memo, camera, dof, updatedAt: now };
          cameraOverwritten += 1;
          continue;
        }
        const uniqueName = generateUniqueName(rawName, camTakenKeys);
        const uniqueKey = normalizeRigNameKey(uniqueName);
        camIdxByName.set(uniqueKey, nextCameras.length);
        camTakenKeys.add(uniqueKey);
        nextCameras.push({
          id: generateId("s3dc"),
          name: uniqueName,
          memo,
          camera,
          dof,
          createdAt: now,
          updatedAt: now,
        });
        cameraAdded += 1;
        continue;
      }
      camIdxByName.set(key, nextCameras.length);
      camTakenKeys.add(key);
      nextCameras.push({
        id: generateId("s3dc"),
        name: rawName,
        memo,
        camera,
        dof,
        createdAt: now,
        updatedAt: now,
      });
      cameraAdded += 1;
    }
  }

  if (hasLightArray) {
    for (const item of root.customLightingRigs as unknown[]) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        rejected += 1;
        continue;
      }
      const rec = item as Record<string, unknown>;
      const rawName = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
      const lighting = sanitizeLightingRig3D(rec.lighting);
      if (!rawName || !lighting) {
        rejected += 1;
        continue;
      }
      // Protect built-in 5 lighting rig names even in overwrite mode.
      if (isBuiltinLightingRigName(rawName)) {
        rejected += 1;
        continue;
      }
      const baseRigId: StudioLightingRigId = isStudioLightingRigId(rec.baseRigId)
        ? rec.baseRigId
        : "three_point";
      const environment = rec.environment
        ? normalizeScene3DEnvironment(rec.environment as Partial<Scene3DEnvironmentConfig>)
        : createDefaultScene3DEnvironment();
      const memo = typeof rec.memo === "string" ? rec.memo.trim().slice(0, 240) : "";
      const useCustomLighting =
        typeof rec.useCustomLighting === "boolean" ? rec.useCustomLighting : true;
      const key = normalizeRigNameKey(rawName);
      const existingIdx = rigIdxByName.get(key);

      if (existingIdx !== undefined) {
        if (duplicateMode === "skip") {
          lightingSkipped += 1;
          continue;
        }
        if (duplicateMode === "overwrite") {
          const existing = nextRigs[existingIdx];
          // Preserve existing ID so favorite state stays intact.
          nextRigs[existingIdx] = {
            ...existing,
            memo,
            baseRigId,
            useCustomLighting,
            lighting,
            environment,
            updatedAt: now,
          };
          lightingOverwritten += 1;
          continue;
        }
        const uniqueName = generateUniqueName(rawName, rigTakenKeys);
        const uniqueKey = normalizeRigNameKey(uniqueName);
        rigIdxByName.set(uniqueKey, nextRigs.length);
        rigTakenKeys.add(uniqueKey);
        nextRigs.push({
          id: generateId("s3dl"),
          name: uniqueName,
          memo,
          baseRigId,
          useCustomLighting,
          lighting,
          environment,
          createdAt: now,
          updatedAt: now,
        });
        lightingAdded += 1;
        continue;
      }
      rigIdxByName.set(key, nextRigs.length);
      rigTakenKeys.add(key);
      nextRigs.push({
        id: generateId("s3dl"),
        name: rawName,
        memo,
        baseRigId,
        useCustomLighting,
        lighting,
        environment,
        createdAt: now,
        updatedAt: now,
      });
      lightingAdded += 1;
    }
  }

  return {
    ok: true,
    cameraAdded,
    cameraOverwritten,
    cameraSkipped,
    lightingAdded,
    lightingOverwritten,
    lightingSkipped,
    rejected,
    state: {
      cameraBookmarks: nextCameras,
      customLightingRigs: nextRigs,
      favoriteIds: state.favoriteIds,
    },
  };
}
