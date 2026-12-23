import { useSyncExternalStore } from "react";
import {
  type AudioPanEasing,
  type AutomationKeyframe,
  BACKEND_REVERB_PRESETS,
  type BackendReverbPresetId,
  clampFinite,
  type FairlightAudioChain,
  normalizeAudioPanEasing,
  type ReverbRoomPresetId,
} from "./audioDspTypes";

export const AUDIO_SPATIAL_PRESET_STORAGE_KEY = "shitateya.audio.spatialPresets.v1";
export const AUDIO_SPATIAL_PRESET_PACK_SCHEMA = "shitateya.audio-spatial-presets";
export const AUDIO_SPATIAL_PRESET_NAME_MAX = 60;
export const AUDIO_SPATIAL_PRESET_NOTE_MAX = 200;

export type AudioSpatialConflictPolicy = "skip" | "overwrite" | "rename";

const VALID_BACKEND_PRESET_IDS = new Set<BackendReverbPresetId>([
  "room",
  "hall",
  "plate",
  "ambient",
]);
const VALID_ROOM_PRESET_IDS = new Set<ReverbRoomPresetId>([
  "small_room",
  "medium_chamber",
  "large_hall",
  "cathedral",
]);
const VALID_PAN_EASINGS = new Set<AudioPanEasing>([
  "linear",
  "smooth",
  "ease_in",
  "ease_out",
  "ease_in_out",
]);

export interface AudioSpatialReverbParams {
  readonly enabled: boolean;
  readonly roomPreset: ReverbRoomPresetId;
  readonly backendPreset?: BackendReverbPresetId;
  readonly roomSize: number;
  readonly decaySec: number;
  readonly preDelayMs: number;
  readonly damping: number;
  readonly wetMix: number;
}

export interface AudioSpatialDelayParams {
  readonly enabled: boolean;
  readonly delayMs: number;
  readonly feedback: number;
  readonly wetMix: number;
  readonly pingPong: boolean;
}

export interface AudioSpatialPitchParams {
  readonly enabled: boolean;
  readonly pitchSemitones: number;
  readonly pitchCents: number;
}

export interface AudioSpatialPanParams {
  readonly enabled: boolean;
  readonly points: readonly AutomationKeyframe[];
}

export interface AudioSpatialPresetParams {
  readonly reverb: AudioSpatialReverbParams;
  readonly delay: AudioSpatialDelayParams;
  readonly pitch: AudioSpatialPitchParams;
  readonly panAutomation: AudioSpatialPanParams;
}

export interface AudioSpatialPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly params: AudioSpatialPresetParams;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AudioSpatialPresetStoreSnapshot {
  readonly presets: readonly AudioSpatialPreset[];
  readonly favoriteIds: readonly string[];
  readonly clipboard: AudioSpatialPresetParams | null;
}

export interface SaveAudioSpatialPresetResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly preset?: AudioSpatialPreset;
}

export interface ExportAudioSpatialPresetsResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly json: string;
  readonly count: number;
}

export interface ImportAudioSpatialPresetsResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly summary: string;
  readonly presets: readonly AudioSpatialPreset[];
  readonly favoriteIds: readonly string[];
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly invalidCount: number;
  readonly sanitizedCount: number;
  readonly defaultConflictCount: number;
}

export interface AudioSpatialDiffField {
  readonly key: string;
  readonly label: string;
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      if (code === 0x09 || code === 0x0a || code === 0x0d) out += " ";
      continue;
    }
    out += raw[i];
  }
  return out;
}

export function sanitizeSpatialText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).trim().slice(0, maxLength);
}

export function normalizeSpatialNameKey(name: string): string {
  return sanitizeSpatialText(name, AUDIO_SPATIAL_PRESET_NAME_MAX).toLocaleLowerCase("ja-JP");
}

const RESERVED_REVERB_NAME_KEYS = new Set<string>(
  BACKEND_REVERB_PRESETS.map((preset) => normalizeSpatialNameKey(preset.labelJa)),
);

export function isReservedReverbPresetName(name: string): boolean {
  const key = normalizeSpatialNameKey(name);
  return key.length > 0 && RESERVED_REVERB_NAME_KEYS.has(key);
}

let idCounter = 1;

function mintPresetId(): string {
  idCounter += 1;
  return `sp-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

function buildUniquePresetName(baseName: string, usedKeys: ReadonlySet<string>): string {
  const trimmedBase =
    sanitizeSpatialText(baseName, AUDIO_SPATIAL_PRESET_NAME_MAX - 8) || "自作空間設定";
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${trimmedBase} (${i})`.slice(0, AUDIO_SPATIAL_PRESET_NAME_MAX);
    const key = normalizeSpatialNameKey(candidate);
    if (!usedKeys.has(key) && !RESERVED_REVERB_NAME_KEYS.has(key)) {
      return candidate;
    }
  }
  return `${trimmedBase} (${Date.now().toString(36)})`.slice(0, AUDIO_SPATIAL_PRESET_NAME_MAX);
}

export function normalizePanPointsForDuration(
  points: readonly AutomationKeyframe[],
  maxDurationMs: number,
): AutomationKeyframe[] {
  const safeMax = Math.max(
    1_000,
    Math.round(Number.isFinite(maxDurationMs) && maxDurationMs > 0 ? maxDurationMs : 10_000),
  );
  const sorted = points
    .filter((pt) => Number.isFinite(pt.timeMs) && Number.isFinite(pt.value))
    .map((pt) => ({
      timeMs: Math.max(0, Math.min(safeMax, Math.round(pt.timeMs))),
      value: Number(clampFinite(pt.value, -1, 1, 0).toFixed(3)),
      easing: normalizeAudioPanEasing(pt.easing),
    }))
    .sort((a, b) => a.timeMs - b.timeMs);

  const deduped: AutomationKeyframe[] = [];
  for (const pt of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.timeMs === pt.timeMs) {
      deduped[deduped.length - 1] = pt;
    } else {
      deduped.push(pt);
    }
  }
  return deduped;
}

export function cloneAudioSpatialParams(
  params: AudioSpatialPresetParams,
): AudioSpatialPresetParams {
  return {
    reverb: { ...params.reverb },
    delay: { ...params.delay },
    pitch: { ...params.pitch },
    panAutomation: {
      enabled: params.panAutomation.enabled,
      points: params.panAutomation.points.map((pt) => ({
        timeMs: pt.timeMs,
        value: pt.value,
        easing: normalizeAudioPanEasing(pt.easing),
      })),
    },
  };
}

export function extractAudioSpatialParams(
  chain: FairlightAudioChain,
  durationMs: number,
): AudioSpatialPresetParams {
  const safeDuration = Math.max(
    1_000,
    Math.round(Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 10_000),
  );
  const rev = chain.spatial.reverb;
  const del = chain.spatial.delay;
  const pt = chain.pitchTime;
  const normalizedPoints = normalizePanPointsForDuration(chain.panAutomation.points, safeDuration);

  return {
    reverb: {
      enabled: Boolean(rev.enabled),
      roomPreset: VALID_ROOM_PRESET_IDS.has(rev.roomPreset) ? rev.roomPreset : "small_room",
      ...(rev.backendPreset && VALID_BACKEND_PRESET_IDS.has(rev.backendPreset)
        ? { backendPreset: rev.backendPreset }
        : {}),
      roomSize: Number(clampFinite(rev.roomSize, 0, 1, 0.4).toFixed(3)),
      decaySec: Number(clampFinite(rev.decaySec, 0.1, 6.0, 1.2).toFixed(2)),
      preDelayMs: Math.round(clampFinite(rev.preDelayMs, 0, 120, 12)),
      damping: Number(clampFinite(rev.damping, 0, 1, 0.5).toFixed(3)),
      wetMix: Number(clampFinite(rev.wetMix, 0, 1, 0.25).toFixed(3)),
    },
    delay: {
      enabled: Boolean(del.enabled),
      delayMs: Math.round(clampFinite(del.delayMs, 40, 1_500, 250)),
      feedback: Number(clampFinite(del.feedback, 0, 0.85, 0.35).toFixed(3)),
      wetMix: Number(clampFinite(del.wetMix, 0, 1, 0.3).toFixed(3)),
      pingPong: Boolean(del.pingPong),
    },
    pitch: {
      enabled: Boolean(pt.enabled),
      pitchSemitones: Number(clampFinite(pt.pitchSemitones, -12, 12, 0).toFixed(2)),
      pitchCents: Math.round(clampFinite(pt.pitchCents, -100, 100, 0)),
    },
    panAutomation: {
      enabled: Boolean(chain.panAutomation.enabled) && normalizedPoints.length > 0,
      points:
        normalizedPoints.length > 0
          ? normalizedPoints
          : [
              { timeMs: 0, value: 0, easing: "linear" },
              { timeMs: safeDuration, value: 0, easing: "linear" },
            ],
    },
  };
}

/**
 * Applies spatial/echo/pitch/pan preset parameters onto a chain while preserving
 * non-spatial sections (EQ, compressor, limiter, gate, voice cleanup, timeStretch, preservePitch).
 * Pan automation keyframes are deep-copied and clamped to `targetDurationMs`.
 */
export function applyAudioSpatialParamsToChain(
  chain: FairlightAudioChain,
  params: AudioSpatialPresetParams,
  targetDurationMs: number,
): FairlightAudioChain {
  const safeDuration = Math.max(
    1_000,
    Math.round(
      Number.isFinite(targetDurationMs) && targetDurationMs > 0 ? targetDurationMs : 10_000,
    ),
  );
  const clampedPoints = normalizePanPointsForDuration(params.panAutomation.points, safeDuration);
  const nextPoints: AutomationKeyframe[] =
    clampedPoints.length > 0
      ? clampedPoints
      : [
          { timeMs: 0, value: 0, easing: "linear" },
          { timeMs: safeDuration, value: 0, easing: "linear" },
        ];

  return {
    ...chain,
    activePresetId: null,
    spatial: {
      reverb: {
        enabled: params.reverb.enabled,
        roomPreset: params.reverb.roomPreset,
        ...(params.reverb.backendPreset ? { backendPreset: params.reverb.backendPreset } : {}),
        roomSize: params.reverb.roomSize,
        decaySec: params.reverb.decaySec,
        preDelayMs: params.reverb.preDelayMs,
        damping: params.reverb.damping,
        wetMix: params.reverb.wetMix,
      },
      delay: {
        enabled: params.delay.enabled,
        delayMs: params.delay.delayMs,
        feedback: params.delay.feedback,
        wetMix: params.delay.wetMix,
        pingPong: params.delay.pingPong,
      },
    },
    pitchTime: {
      ...chain.pitchTime,
      enabled: params.pitch.enabled,
      pitchSemitones: params.pitch.pitchSemitones,
      pitchCents: params.pitch.pitchCents,
    },
    panAutomation: {
      enabled: params.panAutomation.enabled && clampedPoints.length > 0,
      points: nextPoints,
    },
  };
}

function numsDiffer(a: number, b: number, eps = 1e-3): boolean {
  return Math.abs(a - b) > eps;
}

export function diffAudioSpatialParams(
  a: AudioSpatialPresetParams,
  b: AudioSpatialPresetParams,
): AudioSpatialDiffField[] {
  const diffs: AudioSpatialDiffField[] = [];
  if (a.reverb.enabled !== b.reverb.enabled)
    diffs.push({ key: "reverb.enabled", label: "残響ON/OFF" });
  if (
    a.reverb.roomPreset !== b.reverb.roomPreset ||
    a.reverb.backendPreset !== b.reverb.backendPreset
  ) {
    diffs.push({ key: "reverb.preset", label: "残響種別" });
  }
  if (numsDiffer(a.reverb.wetMix, b.reverb.wetMix))
    diffs.push({ key: "reverb.wetMix", label: "残響ミックス" });
  if (numsDiffer(a.reverb.decaySec, b.reverb.decaySec, 0.05))
    diffs.push({ key: "reverb.decaySec", label: "残響時間" });
  if (numsDiffer(a.reverb.damping, b.reverb.damping))
    diffs.push({ key: "reverb.damping", label: "高域減衰" });
  if (numsDiffer(a.reverb.preDelayMs, b.reverb.preDelayMs, 0.5))
    diffs.push({ key: "reverb.preDelayMs", label: "プリディレイ" });

  if (a.delay.enabled !== b.delay.enabled)
    diffs.push({ key: "delay.enabled", label: "エコーON/OFF" });
  if (numsDiffer(a.delay.delayMs, b.delay.delayMs, 0.5))
    diffs.push({ key: "delay.delayMs", label: "遅延時間" });
  if (numsDiffer(a.delay.feedback, b.delay.feedback))
    diffs.push({ key: "delay.feedback", label: "繰り返し量" });
  if (numsDiffer(a.delay.wetMix, b.delay.wetMix))
    diffs.push({ key: "delay.wetMix", label: "エコー音量" });
  if (a.delay.pingPong !== b.delay.pingPong)
    diffs.push({ key: "delay.pingPong", label: "ピンポン反響" });

  if (a.pitch.enabled !== b.pitch.enabled)
    diffs.push({ key: "pitch.enabled", label: "音程ON/OFF" });
  if (
    numsDiffer(a.pitch.pitchSemitones, b.pitch.pitchSemitones, 0.05) ||
    numsDiffer(a.pitch.pitchCents, b.pitch.pitchCents, 0.5)
  ) {
    diffs.push({ key: "pitch.value", label: "音程" });
  }

  if (a.panAutomation.enabled !== b.panAutomation.enabled) {
    diffs.push({ key: "pan.enabled", label: "左右定位ON/OFF" });
  }
  const panSameLen = a.panAutomation.points.length === b.panAutomation.points.length;
  let panPtsChanged = !panSameLen;
  if (panSameLen) {
    for (let i = 0; i < a.panAutomation.points.length; i += 1) {
      const pa = a.panAutomation.points[i];
      const pb = b.panAutomation.points[i];
      if (
        numsDiffer(pa.timeMs, pb.timeMs, 0.5) ||
        numsDiffer(pa.value, pb.value, 0.01) ||
        normalizeAudioPanEasing(pa.easing) !== normalizeAudioPanEasing(pb.easing)
      ) {
        panPtsChanged = true;
        break;
      }
    }
  }
  if (panPtsChanged) diffs.push({ key: "pan.points", label: "左右定位変化点" });
  return diffs;
}

export function areAudioSpatialParamsEqual(
  a: AudioSpatialPresetParams,
  b: AudioSpatialPresetParams,
): boolean {
  return diffAudioSpatialParams(a, b).length === 0;
}

function sanitizeImportedParams(rawParams: unknown): {
  readonly ok: boolean;
  readonly params?: AudioSpatialPresetParams;
  readonly sanitized: boolean;
} {
  if (!rawParams || typeof rawParams !== "object" || Array.isArray(rawParams)) {
    return { ok: false, sanitized: false };
  }
  const src = rawParams as Record<string, unknown>;
  const revRaw = (
    src.reverb && typeof src.reverb === "object" && !Array.isArray(src.reverb) ? src.reverb : null
  ) as Record<string, unknown> | null;
  const delRaw = (
    src.delay && typeof src.delay === "object" && !Array.isArray(src.delay) ? src.delay : null
  ) as Record<string, unknown> | null;
  const pitchRaw = (
    src.pitch && typeof src.pitch === "object" && !Array.isArray(src.pitch) ? src.pitch : null
  ) as Record<string, unknown> | null;
  const panRaw = (
    src.panAutomation && typeof src.panAutomation === "object" && !Array.isArray(src.panAutomation)
      ? src.panAutomation
      : null
  ) as Record<string, unknown> | null;

  if (!revRaw && !delRaw && !pitchRaw && !panRaw) {
    return { ok: false, sanitized: false };
  }

  let sanitized = false;
  const readClamped = (raw: unknown, fallback: number, min: number, max: number): number => {
    if (raw === undefined) return fallback;
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      sanitized = true;
      return fallback;
    }
    if (raw < min || raw > max) {
      sanitized = true;
      return Math.max(min, Math.min(max, raw));
    }
    return raw;
  };

  let roomPreset: ReverbRoomPresetId = "small_room";
  if (
    typeof revRaw?.roomPreset === "string" &&
    VALID_ROOM_PRESET_IDS.has(revRaw.roomPreset as ReverbRoomPresetId)
  ) {
    roomPreset = revRaw.roomPreset as ReverbRoomPresetId;
  } else if (revRaw?.roomPreset !== undefined) {
    sanitized = true;
  }

  let backendPreset: BackendReverbPresetId | undefined;
  if (
    typeof revRaw?.backendPreset === "string" &&
    VALID_BACKEND_PRESET_IDS.has(revRaw.backendPreset as BackendReverbPresetId)
  ) {
    backendPreset = revRaw.backendPreset as BackendReverbPresetId;
  } else if (revRaw?.backendPreset !== undefined) {
    sanitized = true;
  }

  const rawPoints = Array.isArray(panRaw?.points) ? panRaw.points : [];
  if (panRaw?.points !== undefined && !Array.isArray(panRaw.points)) {
    sanitized = true;
  }
  const cleanedPoints: AutomationKeyframe[] = [];
  for (const rawPt of rawPoints) {
    if (!rawPt || typeof rawPt !== "object" || Array.isArray(rawPt)) {
      sanitized = true;
      continue;
    }
    const p = rawPt as Record<string, unknown>;
    if (
      typeof p.timeMs !== "number" ||
      !Number.isFinite(p.timeMs) ||
      typeof p.value !== "number" ||
      !Number.isFinite(p.value)
    ) {
      sanitized = true;
      continue;
    }
    if (p.timeMs < 0 || p.value < -1 || p.value > 1) sanitized = true;
    let easing: AudioPanEasing = "linear";
    if (typeof p.easing === "string" && VALID_PAN_EASINGS.has(p.easing as AudioPanEasing)) {
      easing = p.easing as AudioPanEasing;
    } else if (p.easing !== undefined) {
      sanitized = true;
    }
    cleanedPoints.push({
      timeMs: Math.max(0, Math.round(p.timeMs)),
      value: Number(Math.max(-1, Math.min(1, p.value)).toFixed(3)),
      easing,
    });
  }

  cleanedPoints.sort((a, b) => a.timeMs - b.timeMs);

  return {
    ok: true,
    params: {
      reverb: {
        enabled: revRaw?.enabled === true,
        roomPreset,
        ...(backendPreset ? { backendPreset } : {}),
        roomSize: Number(readClamped(revRaw?.roomSize, 0.4, 0, 1).toFixed(3)),
        decaySec: Number(readClamped(revRaw?.decaySec, 1.2, 0.1, 6.0).toFixed(2)),
        preDelayMs: Math.round(readClamped(revRaw?.preDelayMs, 12, 0, 120)),
        damping: Number(readClamped(revRaw?.damping, 0.5, 0, 1).toFixed(3)),
        wetMix: Number(readClamped(revRaw?.wetMix, 0.25, 0, 1).toFixed(3)),
      },
      delay: {
        enabled: delRaw?.enabled === true,
        delayMs: Math.round(readClamped(delRaw?.delayMs, 250, 40, 1_500)),
        feedback: Number(readClamped(delRaw?.feedback, 0.35, 0, 0.85).toFixed(3)),
        wetMix: Number(readClamped(delRaw?.wetMix, 0.3, 0, 1).toFixed(3)),
        pingPong: delRaw?.pingPong === true,
      },
      pitch: {
        enabled: pitchRaw?.enabled === true,
        pitchSemitones: Number(readClamped(pitchRaw?.pitchSemitones, 0, -12, 12).toFixed(2)),
        pitchCents: Math.round(readClamped(pitchRaw?.pitchCents, 0, -100, 100)),
      },
      panAutomation: {
        enabled: panRaw?.enabled === true && cleanedPoints.length > 0,
        points: cleanedPoints,
      },
    },
    sanitized,
  };
}

function resolveStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback
  }
  try {
    if (typeof globalThis.sessionStorage !== "undefined" && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore
  }
  return null;
}

function readPersistedState(): {
  presets: readonly AudioSpatialPreset[];
  favoriteIds: readonly string[];
} {
  const storage = resolveStorage();
  if (!storage) return { presets: [], favoriteIds: [] };
  try {
    const raw = storage.getItem(AUDIO_SPATIAL_PRESET_STORAGE_KEY);
    if (!raw) return { presets: [], favoriteIds: [] };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { presets: [], favoriteIds: [] };
    }
    const record = parsed as Record<string, unknown>;
    const rawList = Array.isArray(record.presets) ? record.presets : [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const presets: AudioSpatialPreset[] = [];
    const nowIso = new Date().toISOString();

    for (const item of rawList) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const name = sanitizeSpatialText(entry.name, AUDIO_SPATIAL_PRESET_NAME_MAX);
      const nameKey = normalizeSpatialNameKey(name);
      if (!name || !nameKey || RESERVED_REVERB_NAME_KEYS.has(nameKey) || seenNames.has(nameKey)) {
        continue;
      }
      const checked = sanitizeImportedParams(entry.params);
      if (!checked.ok || !checked.params) continue;
      const rawId =
        typeof entry.id === "string" && entry.id.trim().length > 0
          ? entry.id.trim()
          : mintPresetId();
      const id = seenIds.has(rawId) ? mintPresetId() : rawId;
      seenIds.add(id);
      seenNames.add(nameKey);
      presets.push({
        id,
        name,
        note: sanitizeSpatialText(entry.note, AUDIO_SPATIAL_PRESET_NOTE_MAX),
        params: checked.params,
        createdAt: typeof entry.createdAt === "string" ? entry.createdAt : nowIso,
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : nowIso,
      });
    }

    const validIds = new Set(presets.map((p) => p.id));
    const favSet = new Set<string>();
    for (const fav of Array.isArray(record.favoriteIds) ? record.favoriteIds : []) {
      if (typeof fav === "string" && validIds.has(fav)) favSet.add(fav);
    }

    return { presets, favoriteIds: [...favSet] };
  } catch {
    return { presets: [], favoriteIds: [] };
  }
}

function writePersistedState(snapshot: AudioSpatialPresetStoreSnapshot): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.setItem(
      AUDIO_SPATIAL_PRESET_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        presets: snapshot.presets,
        favoriteIds: snapshot.favoriteIds,
      }),
    );
  } catch {
    // Ignore quota errors
  }
}

function clearPersistedState(): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.removeItem(AUDIO_SPATIAL_PRESET_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function filterAndSortAudioSpatialPresets(
  presets: readonly AudioSpatialPreset[],
  favoriteIds: readonly string[],
  query: string,
  favoritesOnly = false,
): AudioSpatialPreset[] {
  const favSet = new Set(favoriteIds);
  const needle = query.trim().toLocaleLowerCase("ja-JP");

  const filtered = presets.filter((preset) => {
    if (favoritesOnly && !favSet.has(preset.id)) return false;
    if (!needle) return true;
    const tags: string[] = [];
    if (preset.params.reverb.enabled) tags.push("リバーブ 残響");
    if (preset.params.delay.enabled) tags.push("エコー");
    if (preset.params.delay.pingPong) tags.push("ピンポン");
    if (preset.params.pitch.enabled) tags.push("音程");
    if (preset.params.panAutomation.enabled) tags.push("左右定位 パン");
    const haystack = [preset.name, preset.note, ...tags].join(" ").toLocaleLowerCase("ja-JP");
    return haystack.includes(needle);
  });

  return [...filtered].sort((a, b) => {
    const aFav = favSet.has(a.id) ? 0 : 1;
    const bFav = favSet.has(b.id) ? 0 : 1;
    return aFav - bFav;
  });
}

export function exportAudioSpatialPresetsToJson(
  presets: readonly AudioSpatialPreset[],
  favoriteIds: readonly string[],
): ExportAudioSpatialPresetsResult {
  if (presets.length === 0) {
    return {
      ok: false,
      error: "書き出す自作の空間演出設定がありません。",
      json: "",
      count: 0,
    };
  }
  const favSet = new Set(favoriteIds);
  const payload = {
    schema: AUDIO_SPATIAL_PRESET_PACK_SCHEMA,
    version: 1,
    exportedAt: new Date().toISOString(),
    presets: presets.map((preset) => ({
      name: preset.name,
      note: preset.note,
      favorite: favSet.has(preset.id),
      params: cloneAudioSpatialParams(preset.params),
    })),
  };
  return {
    ok: true,
    json: JSON.stringify(payload, null, 2),
    count: presets.length,
  };
}

export function importAudioSpatialPresetsFromJson(
  rawJson: string,
  existingPresets: readonly AudioSpatialPreset[],
  existingFavoriteIds: readonly string[],
  policy: AudioSpatialConflictPolicy,
): ImportAudioSpatialPresetsResult {
  const baseFail = (error: string): ImportAudioSpatialPresetsResult => ({
    ok: false,
    error,
    summary: error,
    presets: existingPresets,
    favoriteIds: existingFavoriteIds,
    addedCount: 0,
    overwrittenCount: 0,
    renamedCount: 0,
    skippedCount: 0,
    invalidCount: 0,
    sanitizedCount: 0,
    defaultConflictCount: 0,
  });

  const trimmed = rawJson.trim();
  if (!trimmed) return baseFail("取り込む設定データを入力してください。");

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return baseFail("設定データの形式を読み取れませんでした（JSON が破損しています）。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return baseFail("設定データの形式が正しくありません。");
  }
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.presets)) {
    return baseFail("設定データに設定一覧が含まれていません。");
  }
  if (record.presets.length === 0) {
    return baseFail("設定一覧が空のため、取り込みできる項目がありません。");
  }

  const nextPresets: AudioSpatialPreset[] = [...existingPresets];
  const nextFavSet = new Set(
    existingFavoriteIds.filter((id) => nextPresets.some((p) => p.id === id)),
  );
  const indexByNameKey = new Map<string, number>();
  nextPresets.forEach((p, idx) => {
    indexByNameKey.set(normalizeSpatialNameKey(p.name), idx);
  });
  const usedNameKeys = new Set<string>(indexByNameKey.keys());

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let invalidCount = 0;
  let sanitizedCount = 0;
  let defaultConflictCount = 0;
  const nowIso = new Date().toISOString();

  for (const rawItem of record.presets) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      invalidCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const rawName = sanitizeSpatialText(item.name, AUDIO_SPATIAL_PRESET_NAME_MAX);
    const nameKey = normalizeSpatialNameKey(rawName);
    if (!rawName || !nameKey) {
      invalidCount += 1;
      continue;
    }
    const checked = sanitizeImportedParams(item.params);
    if (!checked.ok || !checked.params) {
      invalidCount += 1;
      continue;
    }
    if (checked.sanitized) sanitizedCount += 1;
    const note = sanitizeSpatialText(item.note, AUDIO_SPATIAL_PRESET_NOTE_MAX);
    const incomingFav = item.favorite === true;

    if (RESERVED_REVERB_NAME_KEYS.has(nameKey)) {
      defaultConflictCount += 1;
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      const renamed = buildUniquePresetName(rawName, usedNameKeys);
      const renamedKey = normalizeSpatialNameKey(renamed);
      const created: AudioSpatialPreset = {
        id: mintPresetId(),
        name: renamed,
        note,
        params: checked.params,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      indexByNameKey.set(renamedKey, nextPresets.length);
      usedNameKeys.add(renamedKey);
      nextPresets.push(created);
      if (incomingFav) nextFavSet.add(created.id);
      addedCount += 1;
      renamedCount += 1;
      continue;
    }

    const existingIdx = indexByNameKey.get(nameKey);
    if (existingIdx !== undefined) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const existing = nextPresets[existingIdx];
        nextPresets[existingIdx] = {
          ...existing,
          name: existing.name,
          note,
          params: checked.params,
          updatedAt: nowIso,
        };
        if (incomingFav) nextFavSet.add(existing.id);
        overwrittenCount += 1;
        continue;
      }
      const renamed = buildUniquePresetName(rawName, usedNameKeys);
      const renamedKey = normalizeSpatialNameKey(renamed);
      const created: AudioSpatialPreset = {
        id: mintPresetId(),
        name: renamed,
        note,
        params: checked.params,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      indexByNameKey.set(renamedKey, nextPresets.length);
      usedNameKeys.add(renamedKey);
      nextPresets.push(created);
      if (incomingFav) nextFavSet.add(created.id);
      addedCount += 1;
      renamedCount += 1;
      continue;
    }

    const created: AudioSpatialPreset = {
      id: mintPresetId(),
      name: rawName,
      note,
      params: checked.params,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    indexByNameKey.set(nameKey, nextPresets.length);
    usedNameKeys.add(nameKey);
    nextPresets.push(created);
    if (incomingFav) nextFavSet.add(created.id);
    addedCount += 1;
  }

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount}件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount}件`);
  if (renamedCount > 0) parts.push(`別名変更 ${renamedCount}件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount}件`);
  if (invalidCount > 0) parts.push(`無効除外 ${invalidCount}件`);
  if (sanitizedCount > 0) parts.push(`範囲補正 ${sanitizedCount}件`);
  if (defaultConflictCount > 0) parts.push(`既定名保護 ${defaultConflictCount}件`);

  const summary =
    parts.length > 0 ? `取り込み完了: ${parts.join("・")}` : "取り込み対象がありませんでした。";

  return {
    ok: addedCount + overwrittenCount + skippedCount > 0,
    summary,
    presets: nextPresets,
    favoriteIds: [...nextFavSet],
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    invalidCount,
    sanitizedCount,
    defaultConflictCount,
  };
}

const initialPersisted = readPersistedState();

let currentSnapshot: AudioSpatialPresetStoreSnapshot = {
  presets: initialPersisted.presets,
  favoriteIds: initialPersisted.favoriteIds,
  clipboard: null,
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) listener();
}

function commitSnapshot(
  next: AudioSpatialPresetStoreSnapshot,
  persist = true,
): AudioSpatialPresetStoreSnapshot {
  if (next === currentSnapshot) return currentSnapshot;
  currentSnapshot = next;
  if (persist) writePersistedState(currentSnapshot);
  emitChange();
  return currentSnapshot;
}

export function getAudioSpatialPresetStoreSnapshot(): AudioSpatialPresetStoreSnapshot {
  return currentSnapshot;
}

export function subscribeAudioSpatialPresetStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAudioSpatialPresetStore(): AudioSpatialPresetStoreSnapshot {
  return useSyncExternalStore(
    subscribeAudioSpatialPresetStore,
    getAudioSpatialPresetStoreSnapshot,
    getAudioSpatialPresetStoreSnapshot,
  );
}

export const audioSpatialPresetActions = {
  savePreset(input: {
    readonly name: string;
    readonly note?: string;
    readonly chain: FairlightAudioChain;
    readonly durationMs: number;
    readonly favorite?: boolean;
  }): SaveAudioSpatialPresetResult {
    const cleanName = sanitizeSpatialText(input.name, AUDIO_SPATIAL_PRESET_NAME_MAX);
    if (!cleanName) return { ok: false, error: "設定名を入力してください。" };
    const nameKey = normalizeSpatialNameKey(cleanName);
    if (RESERVED_REVERB_NAME_KEYS.has(nameKey)) {
      return {
        ok: false,
        error: "既定の残響名（ルーム・ホール・プレート・アンビエント）は使用できません。",
      };
    }
    if (currentSnapshot.presets.some((p) => normalizeSpatialNameKey(p.name) === nameKey)) {
      return { ok: false, error: "同じ名前の自作設定がすでに存在します。" };
    }

    const nowIso = new Date().toISOString();
    const preset: AudioSpatialPreset = {
      id: mintPresetId(),
      name: cleanName,
      note: sanitizeSpatialText(input.note ?? "", AUDIO_SPATIAL_PRESET_NOTE_MAX),
      params: extractAudioSpatialParams(input.chain, input.durationMs),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    commitSnapshot({
      ...currentSnapshot,
      presets: [...currentSnapshot.presets, preset],
      favoriteIds: input.favorite
        ? [...currentSnapshot.favoriteIds, preset.id]
        : currentSnapshot.favoriteIds,
    });
    return { ok: true, preset };
  },

  deletePreset(id: string): boolean {
    if (!currentSnapshot.presets.some((p) => p.id === id)) return false;
    commitSnapshot({
      ...currentSnapshot,
      presets: currentSnapshot.presets.filter((p) => p.id !== id),
      favoriteIds: currentSnapshot.favoriteIds.filter((favId) => favId !== id),
    });
    return true;
  },

  toggleFavorite(id: string): boolean {
    if (!currentSnapshot.presets.some((p) => p.id === id)) return false;
    const favSet = new Set(currentSnapshot.favoriteIds);
    if (favSet.has(id)) favSet.delete(id);
    else favSet.add(id);
    const validIds = new Set(currentSnapshot.presets.map((p) => p.id));
    commitSnapshot({
      ...currentSnapshot,
      favoriteIds: [...favSet].filter((favId) => validIds.has(favId)),
    });
    return true;
  },

  copyFromChain(chain: FairlightAudioChain, durationMs: number): AudioSpatialPresetParams {
    const params = extractAudioSpatialParams(chain, durationMs);
    commitSnapshot({ ...currentSnapshot, clipboard: params }, false);
    return params;
  },

  pasteOntoChain(chain: FairlightAudioChain, targetDurationMs: number): FairlightAudioChain | null {
    if (!currentSnapshot.clipboard) return null;
    return applyAudioSpatialParamsToChain(chain, currentSnapshot.clipboard, targetDurationMs);
  },

  exportToJson(): ExportAudioSpatialPresetsResult {
    return exportAudioSpatialPresetsToJson(currentSnapshot.presets, currentSnapshot.favoriteIds);
  },

  importFromJson(
    rawJson: string,
    policy: AudioSpatialConflictPolicy,
  ): ImportAudioSpatialPresetsResult {
    const res = importAudioSpatialPresetsFromJson(
      rawJson,
      currentSnapshot.presets,
      currentSnapshot.favoriteIds,
      policy,
    );
    if (res.ok && (res.addedCount > 0 || res.overwrittenCount > 0)) {
      commitSnapshot({
        ...currentSnapshot,
        presets: res.presets,
        favoriteIds: res.favoriteIds,
      });
    }
    return res;
  },

  reloadFromStorage(): void {
    const reloaded = readPersistedState();
    commitSnapshot(
      {
        presets: reloaded.presets,
        favoriteIds: reloaded.favoriteIds,
        clipboard: currentSnapshot.clipboard,
      },
      false,
    );
  },

  resetAllForTests(): void {
    clearPersistedState();
    commitSnapshot({ presets: [], favoriteIds: [], clipboard: null }, false);
  },
};
