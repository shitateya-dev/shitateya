import { clampFadeMs, clampMixerDb, clampPan, MAX_FADE_MS, MIN_MIXER_DB } from "./playbackEngine";

export const AUDIO_MIXER_PRESETS_STORAGE_KEY = "shitateya.audio-mixer-presets.v1";
export const AUDIO_MIXER_PACK_SCHEMA = "shitateya.audio-mixer-pack";
export const AUDIO_MIXER_PACK_VERSION = 1;
export const MAX_AUDIO_MIXER_HISTORY = 50;
export const MAX_AUDIO_MIXER_PRESETS = 64;
export const MAX_PRESET_NAME_LENGTH = 48;
export const MAX_PRESET_NOTE_LENGTH = 160;

export type AudioMixerPresetCategory = "標準" | "トーク" | "音楽" | "仮編集" | "カスタム";
export type AudioMixerDuplicatePolicy = "skip" | "overwrite" | "rename";
export type AudioMixerShareFormat = "markdown" | "csv" | "json";

export interface AudioChannelValues {
  volumeDb: number;
  pan: number;
  muted: boolean;
  solo: boolean;
}

export interface AudioTrackMixEntry extends AudioChannelValues {
  trackSlot: string;
  trackId: string;
  displayName: string;
  kind: string;
}

export interface AudioMixerSnapshot {
  masterVolumeDb: number;
  masterMuted: boolean;
  fadeInMs: number;
  fadeOutMs: number;
  tracks: AudioTrackMixEntry[];
}

export interface AudioMixerPreset {
  id: string;
  name: string;
  note: string;
  category: AudioMixerPresetCategory;
  builtIn: boolean;
  favorite: boolean;
  updatedAt: string;
  masterVolumeDb: number;
  masterMuted: boolean;
  fadeInMs: number;
  fadeOutMs: number;
  channels: Record<string, AudioChannelValues>;
}

export interface AudioMixerHistoryState {
  entries: AudioMixerSnapshot[];
  index: number;
}

export interface AudioMixerComparisonState {
  slotA: AudioMixerSnapshot | null;
  slotB: AudioMixerSnapshot | null;
  activeSlot: "A" | "B" | null;
}

export interface AudioMixerPackPayload {
  schema: typeof AUDIO_MIXER_PACK_SCHEMA;
  version: typeof AUDIO_MIXER_PACK_VERSION;
  exportedAt: string;
  presets: Array<{
    name: string;
    note: string;
    category: AudioMixerPresetCategory;
    favorite: boolean;
    updatedAt: string;
    masterVolumeDb: number;
    masterMuted: boolean;
    fadeInMs: number;
    fadeOutMs: number;
    channels: Record<string, AudioChannelValues>;
  }>;
}

export interface AudioMixerExportResult {
  ok: boolean;
  content: string;
  error?: string;
}

export interface AudioMixerImportResult {
  ok: boolean;
  presets: AudioMixerPreset[];
  addedCount: number;
  overwrittenCount: number;
  skippedCount: number;
  sanitizedCount: number;
  message: string;
}

export interface AudioMixerStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

const LOCAL_PATH_RE =
  /(?:file:\/\/\/?[^\s"'`]+|\/(?:home|Users|var|tmp|opt|mnt|Volumes|private)\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+)/g;
const INTERNAL_ID_RE =
  /\b(?:proj|clip|trk|track|asset|media|wb|scn|seq)_[A-Za-z0-9_-]{3,}\b|\b(?:a_bgm|a_ambient|a_sfx)\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;
const ALLOWED_CATEGORIES: readonly AudioMixerPresetCategory[] = [
  "標準",
  "トーク",
  "音楽",
  "仮編集",
  "カスタム",
];
const SLOT_KEY_RE = /^A[1-9]\d{0,2}$/;

const BUILT_IN_UPDATED_AT = "2026-01-01T00:00:00.000Z";

export const BUILT_IN_AUDIO_MIXER_PRESETS: readonly AudioMixerPreset[] = [
  {
    id: "am_builtin_flat",
    name: "標準フラット",
    note: "全トラック 0.0 dB・中央定位の基準バランス",
    category: "標準",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    masterVolumeDb: 0,
    masterMuted: false,
    fadeInMs: 0,
    fadeOutMs: 0,
    channels: {
      A1: { volumeDb: 0, pan: 0, muted: false, solo: false },
      A2: { volumeDb: 0, pan: 0, muted: false, solo: false },
      A3: { volumeDb: 0, pan: 0, muted: false, solo: false },
    },
  },
  {
    id: "am_builtin_talk",
    name: "トーク重視",
    note: "背景音楽を控えめにして声・現場音を前に出す設定",
    category: "トーク",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    masterVolumeDb: 0,
    masterMuted: false,
    fadeInMs: 120,
    fadeOutMs: 250,
    channels: {
      A1: { volumeDb: -14, pan: 0, muted: false, solo: false },
      A2: { volumeDb: -2, pan: 0, muted: false, solo: false },
      A3: { volumeDb: -6, pan: 0, muted: false, solo: false },
    },
  },
  {
    id: "am_builtin_music",
    name: "音楽重視",
    note: "BGM を主役にし現場音を抑えるティザー・MV向け設定",
    category: "音楽",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    masterVolumeDb: 0,
    masterMuted: false,
    fadeInMs: 400,
    fadeOutMs: 800,
    channels: {
      A1: { volumeDb: 0, pan: 0, muted: false, solo: false },
      A2: { volumeDb: -10, pan: 0, muted: false, solo: false },
      A3: { volumeDb: -4, pan: 0, muted: false, solo: false },
    },
  },
  {
    id: "am_builtin_rough",
    name: "仮編集プレビュー",
    note: "長時間の編集作業でも疲れにくい全体 -3 dB 設定",
    category: "仮編集",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    masterVolumeDb: -3,
    masterMuted: false,
    fadeInMs: 50,
    fadeOutMs: 80,
    channels: {
      A1: { volumeDb: -18, pan: 0, muted: false, solo: false },
      A2: { volumeDb: 0, pan: 0, muted: false, solo: false },
      A3: { volumeDb: -8, pan: 0, muted: false, solo: false },
    },
  },
];

export function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? " " : raw[i];
  }
  return out.replace(/\s+/g, " ").trim();
}

export function sanitizePublicMixerText(raw: string, maxLength: number): string {
  const cleaned = stripControlChars(raw)
    .replace(LOCAL_PATH_RE, "[経路省略]")
    .replace(INTERNAL_ID_RE, "[識別子省略]");
  return cleaned.slice(0, maxLength).trim();
}

function sanitizeCategory(raw: unknown): AudioMixerPresetCategory {
  if (typeof raw === "string" && ALLOWED_CATEGORIES.includes(raw as AudioMixerPresetCategory)) {
    return raw as AudioMixerPresetCategory;
  }
  return "カスタム";
}

function sanitizeDbValue(raw: unknown, fallback = 0): { value: number; sanitized: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, sanitized: true };
  }
  const clamped = clampMixerDb(raw);
  return { value: clamped, sanitized: Math.abs(clamped - raw) > 1e-6 };
}

function sanitizePanValue(raw: unknown, fallback = 0): { value: number; sanitized: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, sanitized: true };
  }
  const clamped = clampPan(raw);
  return { value: clamped, sanitized: Math.abs(clamped - raw) > 1e-6 };
}

function sanitizeFadeValue(raw: unknown, fallback = 0): { value: number; sanitized: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, sanitized: true };
  }
  const clamped = clampFadeMs(raw, MAX_FADE_MS);
  return { value: clamped, sanitized: clamped !== raw };
}

function sanitizeChannelValues(raw: unknown): { value: AudioChannelValues; sanitized: boolean } {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const vol = sanitizeDbValue(rec.volumeDb, 0);
  const pan = sanitizePanValue(rec.pan, 0);
  const muted = typeof rec.muted === "boolean" ? rec.muted : false;
  const solo = typeof rec.solo === "boolean" ? rec.solo : false;
  const boolSanitized = typeof rec.muted !== "boolean" || typeof rec.solo !== "boolean";
  return {
    value: { volumeDb: vol.value, pan: pan.value, muted, solo },
    sanitized: vol.sanitized || pan.sanitized || boolSanitized,
  };
}

function sanitizeChannelsMap(raw: unknown): {
  channels: Record<string, AudioChannelValues>;
  sanitized: boolean;
} {
  const result: Record<string, AudioChannelValues> = {};
  let sanitized = false;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { channels: result, sanitized: true };
  }
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = stripControlChars(key).toUpperCase();
    if (!SLOT_KEY_RE.test(cleanKey)) {
      sanitized = true;
      continue;
    }
    const ch = sanitizeChannelValues(val);
    result[cleanKey] = ch.value;
    if (ch.sanitized) sanitized = true;
  }
  return { channels: result, sanitized };
}

export function cloneBuiltInAudioMixerPresets(): AudioMixerPreset[] {
  return BUILT_IN_AUDIO_MIXER_PRESETS.map((preset) => ({
    ...preset,
    channels: Object.fromEntries(
      Object.entries(preset.channels).map(([slot, ch]) => [slot, { ...ch }]),
    ),
  }));
}

export function cloneAudioMixerSnapshot(snapshot: AudioMixerSnapshot): AudioMixerSnapshot {
  return {
    masterVolumeDb: clampMixerDb(snapshot.masterVolumeDb),
    masterMuted: Boolean(snapshot.masterMuted),
    fadeInMs: clampFadeMs(snapshot.fadeInMs, MAX_FADE_MS),
    fadeOutMs: clampFadeMs(snapshot.fadeOutMs, MAX_FADE_MS),
    tracks: snapshot.tracks.map((track) => ({
      trackSlot: track.trackSlot,
      trackId: track.trackId,
      displayName: sanitizePublicMixerText(track.displayName, MAX_PRESET_NAME_LENGTH),
      kind: track.kind,
      volumeDb: clampMixerDb(track.volumeDb),
      pan: clampPan(track.pan),
      muted: Boolean(track.muted),
      solo: Boolean(track.solo),
    })),
  };
}

export function buildPresetChannelsFromSnapshot(
  snapshot: AudioMixerSnapshot,
): Record<string, AudioChannelValues> {
  const channels: Record<string, AudioChannelValues> = {};
  for (const track of snapshot.tracks) {
    const slot = track.trackSlot.toUpperCase();
    if (!SLOT_KEY_RE.test(slot)) continue;
    channels[slot] = {
      volumeDb: clampMixerDb(track.volumeDb),
      pan: clampPan(track.pan),
      muted: Boolean(track.muted),
      solo: Boolean(track.solo),
    };
  }
  return channels;
}

export function areMixerSnapshotsEqual(a: AudioMixerSnapshot, b: AudioMixerSnapshot): boolean {
  if (Math.abs(a.masterVolumeDb - b.masterVolumeDb) > 1e-4) return false;
  if (a.masterMuted !== b.masterMuted) return false;
  if (a.fadeInMs !== b.fadeInMs) return false;
  if (a.fadeOutMs !== b.fadeOutMs) return false;
  if (a.tracks.length !== b.tracks.length) return false;
  for (let i = 0; i < a.tracks.length; i += 1) {
    const ta = a.tracks[i];
    const tb = b.tracks[i];
    if (ta.trackSlot !== tb.trackSlot) return false;
    if (Math.abs(ta.volumeDb - tb.volumeDb) > 1e-4) return false;
    if (Math.abs(ta.pan - tb.pan) > 1e-4) return false;
    if (ta.muted !== tb.muted) return false;
    if (ta.solo !== tb.solo) return false;
  }
  return true;
}

export function createMixerHistory(initial: AudioMixerSnapshot): AudioMixerHistoryState {
  return {
    entries: [cloneAudioMixerSnapshot(initial)],
    index: 0,
  };
}

export function pushMixerHistory(
  history: AudioMixerHistoryState,
  nextSnapshot: AudioMixerSnapshot,
): AudioMixerHistoryState {
  const current = history.entries[history.index];
  const cloned = cloneAudioMixerSnapshot(nextSnapshot);
  if (current && areMixerSnapshotsEqual(current, cloned)) {
    return history;
  }
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push(cloned);
  const trimmed =
    sliced.length > MAX_AUDIO_MIXER_HISTORY
      ? sliced.slice(sliced.length - MAX_AUDIO_MIXER_HISTORY)
      : sliced;
  return {
    entries: trimmed,
    index: trimmed.length - 1,
  };
}

export function undoMixerHistory(history: AudioMixerHistoryState): {
  history: AudioMixerHistoryState;
  snapshot: AudioMixerSnapshot | null;
} {
  if (history.index <= 0) {
    return { history, snapshot: null };
  }
  const nextIndex = history.index - 1;
  return {
    history: { ...history, index: nextIndex },
    snapshot: cloneAudioMixerSnapshot(history.entries[nextIndex]),
  };
}

export function redoMixerHistory(history: AudioMixerHistoryState): {
  history: AudioMixerHistoryState;
  snapshot: AudioMixerSnapshot | null;
} {
  if (history.index >= history.entries.length - 1) {
    return { history, snapshot: null };
  }
  const nextIndex = history.index + 1;
  return {
    history: { ...history, index: nextIndex },
    snapshot: cloneAudioMixerSnapshot(history.entries[nextIndex]),
  };
}

export function computeMixerSnapshotDiff(
  a: AudioMixerSnapshot | null,
  b: AudioMixerSnapshot | null,
): { count: number; details: string[] } {
  if (!a || !b) return { count: 0, details: [] };
  const details: string[] = [];
  if (Math.abs(a.masterVolumeDb - b.masterVolumeDb) > 1e-4) {
    details.push(
      `マスター音量: ${formatDbShort(a.masterVolumeDb)} → ${formatDbShort(b.masterVolumeDb)}`,
    );
  }
  if (a.masterMuted !== b.masterMuted) {
    details.push(`マスター消音: ${a.masterMuted ? "ON" : "OFF"} → ${b.masterMuted ? "ON" : "OFF"}`);
  }
  if (a.fadeInMs !== b.fadeInMs) {
    details.push(`フェードIN: ${a.fadeInMs}ms → ${b.fadeInMs}ms`);
  }
  if (a.fadeOutMs !== b.fadeOutMs) {
    details.push(`フェードOUT: ${a.fadeOutMs}ms → ${b.fadeOutMs}ms`);
  }

  const slotSet = new Set<string>();
  const mapA = new Map<string, AudioTrackMixEntry>();
  const mapB = new Map<string, AudioTrackMixEntry>();
  for (const t of a.tracks) {
    slotSet.add(t.trackSlot);
    mapA.set(t.trackSlot, t);
  }
  for (const t of b.tracks) {
    slotSet.add(t.trackSlot);
    mapB.set(t.trackSlot, t);
  }
  for (const slot of Array.from(slotSet).sort()) {
    const ta = mapA.get(slot);
    const tb = mapB.get(slot);
    if (!ta || !tb) {
      details.push(`${slot}: トラック構成差`);
      continue;
    }
    const changes: string[] = [];
    if (Math.abs(ta.volumeDb - tb.volumeDb) > 1e-4) {
      changes.push(`音量 ${formatDbShort(ta.volumeDb)}→${formatDbShort(tb.volumeDb)}`);
    }
    if (Math.abs(ta.pan - tb.pan) > 1e-4) {
      changes.push(`定位 ${ta.pan.toFixed(2)}→${tb.pan.toFixed(2)}`);
    }
    if (ta.muted !== tb.muted) {
      changes.push(`消音 ${ta.muted ? "ON" : "OFF"}→${tb.muted ? "ON" : "OFF"}`);
    }
    if (ta.solo !== tb.solo) {
      changes.push(`単独 ${ta.solo ? "ON" : "OFF"}→${tb.solo ? "ON" : "OFF"}`);
    }
    if (changes.length > 0) {
      details.push(`${slot}: ${changes.join(" / ")}`);
    }
  }
  return { count: details.length, details };
}

export function sortAudioMixerPresets(presets: readonly AudioMixerPreset[]): AudioMixerPreset[] {
  return [...presets].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, "ja");
  });
}

export function filterAudioMixerPresets(
  presets: readonly AudioMixerPreset[],
  query: string,
): AudioMixerPreset[] {
  const sorted = sortAudioMixerPresets(presets);
  const needle = stripControlChars(query).toLocaleLowerCase("ja-JP");
  if (!needle) return sorted;
  return sorted.filter((preset) => {
    const haystack = `${preset.name} ${preset.note} ${preset.category}`.toLocaleLowerCase("ja-JP");
    return haystack.includes(needle);
  });
}

export function createCustomAudioMixerPreset(params: {
  name: string;
  note?: string;
  snapshot: AudioMixerSnapshot;
  existingPresets: readonly AudioMixerPreset[];
  nowIso?: string;
}): { ok: boolean; preset?: AudioMixerPreset; error?: string } {
  const cleanName = sanitizePublicMixerText(params.name, MAX_PRESET_NAME_LENGTH);
  if (!cleanName) {
    return { ok: false, error: "バランス名を入力してください。" };
  }
  const customCount = params.existingPresets.filter((p) => !p.builtIn).length;
  if (customCount >= MAX_AUDIO_MIXER_PRESETS) {
    return {
      ok: false,
      error: `独自バランスは最大 ${MAX_AUDIO_MIXER_PRESETS} 件まで保存できます。`,
    };
  }
  const cleanNote = sanitizePublicMixerText(params.note ?? "", MAX_PRESET_NOTE_LENGTH);
  const now = params.nowIso ?? new Date().toISOString();
  const id = `am_custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return {
    ok: true,
    preset: {
      id,
      name: cleanName,
      note: cleanNote,
      category: "カスタム",
      builtIn: false,
      favorite: false,
      updatedAt: now,
      masterVolumeDb: clampMixerDb(params.snapshot.masterVolumeDb),
      masterMuted: Boolean(params.snapshot.masterMuted),
      fadeInMs: clampFadeMs(params.snapshot.fadeInMs, MAX_FADE_MS),
      fadeOutMs: clampFadeMs(params.snapshot.fadeOutMs, MAX_FADE_MS),
      channels: buildPresetChannelsFromSnapshot(params.snapshot),
    },
  };
}

export function togglePresetFavorite(
  presets: readonly AudioMixerPreset[],
  presetId: string,
): AudioMixerPreset[] {
  return presets.map((preset) =>
    preset.id === presetId ? { ...preset, favorite: !preset.favorite } : preset,
  );
}

export function deleteAudioMixerPreset(
  presets: readonly AudioMixerPreset[],
  presetId: string,
): { ok: boolean; presets: AudioMixerPreset[]; error?: string } {
  const target = presets.find((p) => p.id === presetId);
  if (!target) {
    return { ok: false, presets: [...presets], error: "対象のバランスが見つかりませんでした。" };
  }
  if (target.builtIn) {
    return {
      ok: false,
      presets: [...presets],
      error: "既定のバランス見本は削除できません。",
    };
  }
  return {
    ok: true,
    presets: presets.filter((p) => p.id !== presetId),
  };
}

function getDefaultStorage(): AudioMixerStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadAudioMixerPresets(storage?: AudioMixerStorageLike | null): {
  presets: AudioMixerPreset[];
  recoveredFromCorruption: boolean;
} {
  const builtIns = cloneBuiltInAudioMixerPresets();
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return { presets: builtIns, recoveredFromCorruption: false };
  }
  let raw: string | null = null;
  try {
    raw = target.getItem(AUDIO_MIXER_PRESETS_STORAGE_KEY);
  } catch {
    return { presets: builtIns, recoveredFromCorruption: true };
  }
  if (!raw) {
    return { presets: builtIns, recoveredFromCorruption: false };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { presets: builtIns, recoveredFromCorruption: true };
    }
    const rec = parsed as { favoriteBuiltInIds?: unknown; customPresets?: unknown };
    const favIds = new Set<string>(
      Array.isArray(rec.favoriteBuiltInIds)
        ? rec.favoriteBuiltInIds.filter((id): id is string => typeof id === "string")
        : [],
    );
    const mergedBuiltIns = builtIns.map((p) => ({
      ...p,
      favorite: favIds.has(p.id),
    }));
    const customList: AudioMixerPreset[] = [];
    if (Array.isArray(rec.customPresets)) {
      for (const item of rec.customPresets.slice(0, MAX_AUDIO_MIXER_PRESETS)) {
        if (!item || typeof item !== "object") continue;
        const c = item as Record<string, unknown>;
        const name = sanitizePublicMixerText(
          typeof c.name === "string" ? c.name : "",
          MAX_PRESET_NAME_LENGTH,
        );
        if (!name) continue;
        const note = sanitizePublicMixerText(
          typeof c.note === "string" ? c.note : "",
          MAX_PRESET_NOTE_LENGTH,
        );
        const masterDb = sanitizeDbValue(c.masterVolumeDb, 0).value;
        const fadeIn = sanitizeFadeValue(c.fadeInMs, 0).value;
        const fadeOut = sanitizeFadeValue(c.fadeOutMs, 0).value;
        const chRes = sanitizeChannelsMap(c.channels);
        customList.push({
          id:
            typeof c.id === "string" && c.id.trim()
              ? c.id
              : `am_custom_restored_${customList.length}`,
          name,
          note,
          category: sanitizeCategory(c.category),
          builtIn: false,
          favorite: Boolean(c.favorite),
          updatedAt:
            typeof c.updatedAt === "string" && c.updatedAt.trim()
              ? c.updatedAt
              : BUILT_IN_UPDATED_AT,
          masterVolumeDb: masterDb,
          masterMuted: Boolean(c.masterMuted),
          fadeInMs: fadeIn,
          fadeOutMs: fadeOut,
          channels: chRes.channels,
        });
      }
    }
    return { presets: [...mergedBuiltIns, ...customList], recoveredFromCorruption: false };
  } catch {
    return { presets: builtIns, recoveredFromCorruption: true };
  }
}

export function saveAudioMixerPresets(
  presets: readonly AudioMixerPreset[],
  storage?: AudioMixerStorageLike | null,
): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return false;
  try {
    const favoriteBuiltInIds = presets.filter((p) => p.builtIn && p.favorite).map((p) => p.id);
    const customPresets = presets.filter((p) => !p.builtIn).slice(0, MAX_AUDIO_MIXER_PRESETS);
    target.setItem(
      AUDIO_MIXER_PRESETS_STORAGE_KEY,
      JSON.stringify({ favoriteBuiltInIds, customPresets }),
    );
    return true;
  } catch {
    return false;
  }
}

function formatDbShort(db: number): string {
  if (!Number.isFinite(db) || db <= MIN_MIXER_DB) return "-∞ dB";
  const clamped = clampMixerDb(db);
  return `${clamped > 0 ? "+" : ""}${clamped.toFixed(1)} dB`;
}

function formatChannelsSummary(channels: Record<string, AudioChannelValues>): string {
  const entries = Object.entries(channels).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return "設定なし";
  return entries
    .map(([slot, ch]) => {
      const flags = `${ch.muted ? "M" : ""}${ch.solo ? "S" : ""}`;
      const flagSuffix = flags ? `[${flags}]` : "";
      return `${slot}: ${formatDbShort(ch.volumeDb)} / 定位 ${ch.pan.toFixed(2)}${flagSuffix}`;
    })
    .join("; ");
}

export function escapeCsvCell(raw: string): string {
  const cleaned = raw.replace(/\r?\n/g, " ");
  const safe = FORMULA_PREFIX_RE.test(cleaned) ? `'${cleaned}` : cleaned;
  const escaped = safe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function exportAudioMixerMarkdown(
  snapshot: AudioMixerSnapshot,
  presets: readonly AudioMixerPreset[],
): AudioMixerExportResult {
  const customPresets = presets.filter((p) => !p.builtIn);
  const lines: string[] = [
    "# タイムライン音声ミキサー バランス指示表",
    "",
    `- マスター音量: ${formatDbShort(snapshot.masterVolumeDb)}（${snapshot.masterMuted ? "消音" : "出力中"}）`,
    `- クリップフェード: IN ${clampFadeMs(snapshot.fadeInMs, MAX_FADE_MS)} ms / OUT ${clampFadeMs(snapshot.fadeOutMs, MAX_FADE_MS)} ms`,
    `- 保存済み独自バランス: ${customPresets.length} 件`,
    "",
    "## 現在のトラック別バランス",
    "",
    "| スロット | 表示名 | 音量 | 左右定位 | 消音 | 単独 |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const track of snapshot.tracks) {
    const cleanName =
      sanitizePublicMixerText(track.displayName, MAX_PRESET_NAME_LENGTH) || track.trackSlot;
    lines.push(
      `| ${track.trackSlot} | ${cleanName} | ${formatDbShort(track.volumeDb)} | ${track.pan.toFixed(2)} | ${track.muted ? "ON" : "OFF"} | ${track.solo ? "ON" : "OFF"} |`,
    );
  }
  if (customPresets.length > 0) {
    lines.push(
      "",
      "## 独自バランスプリセット",
      "",
      "| 名前 | お気に入り | メモ | マスター | チャンネル設定 |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const preset of sortAudioMixerPresets(customPresets)) {
      lines.push(
        `| ${sanitizePublicMixerText(preset.name, MAX_PRESET_NAME_LENGTH)} | ${preset.favorite ? "★" : "-"} | ${sanitizePublicMixerText(preset.note, MAX_PRESET_NOTE_LENGTH) || "-"} | ${formatDbShort(preset.masterVolumeDb)} | ${sanitizePublicMixerText(formatChannelsSummary(preset.channels), 240)} |`,
      );
    }
  }
  return { ok: true, content: lines.join("\n") };
}

export function exportAudioMixerCsv(
  snapshot: AudioMixerSnapshot,
  presets: readonly AudioMixerPreset[],
): AudioMixerExportResult {
  const header = [
    "種別",
    "名前",
    "メモ",
    "区分",
    "マスターdB",
    "マスター消音",
    "フェードIN_ms",
    "フェードOUT_ms",
    "チャンネル設定",
  ]
    .map(escapeCsvCell)
    .join(",");

  const rows: string[] = [header];
  const currentChannels = buildPresetChannelsFromSnapshot(snapshot);
  rows.push(
    [
      "現在値",
      "タイムライン現行バランス",
      "",
      "現在",
      clampMixerDb(snapshot.masterVolumeDb).toFixed(1),
      snapshot.masterMuted ? "ON" : "OFF",
      String(clampFadeMs(snapshot.fadeInMs, MAX_FADE_MS)),
      String(clampFadeMs(snapshot.fadeOutMs, MAX_FADE_MS)),
      sanitizePublicMixerText(formatChannelsSummary(currentChannels), 240),
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  for (const preset of sortAudioMixerPresets(presets.filter((p) => !p.builtIn))) {
    rows.push(
      [
        "独自設定",
        sanitizePublicMixerText(preset.name, MAX_PRESET_NAME_LENGTH),
        sanitizePublicMixerText(preset.note, MAX_PRESET_NOTE_LENGTH),
        preset.category,
        clampMixerDb(preset.masterVolumeDb).toFixed(1),
        preset.masterMuted ? "ON" : "OFF",
        String(clampFadeMs(preset.fadeInMs, MAX_FADE_MS)),
        String(clampFadeMs(preset.fadeOutMs, MAX_FADE_MS)),
        sanitizePublicMixerText(formatChannelsSummary(preset.channels), 240),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return { ok: true, content: `\uFEFF${rows.join("\n")}` };
}

export function exportAudioMixerJson(
  presets: readonly AudioMixerPreset[],
  nowIso?: string,
): AudioMixerExportResult {
  const customPresets = sortAudioMixerPresets(presets.filter((p) => !p.builtIn));
  if (customPresets.length === 0) {
    return {
      ok: false,
      content: "",
      error: "書き出す独自バランスがありません。先に現在のバランスを保存してください。",
    };
  }
  const payload: AudioMixerPackPayload = {
    schema: AUDIO_MIXER_PACK_SCHEMA,
    version: AUDIO_MIXER_PACK_VERSION,
    exportedAt: nowIso ?? new Date().toISOString(),
    presets: customPresets.map((preset) => ({
      name: sanitizePublicMixerText(preset.name, MAX_PRESET_NAME_LENGTH),
      note: sanitizePublicMixerText(preset.note, MAX_PRESET_NOTE_LENGTH),
      category: preset.category,
      favorite: preset.favorite,
      updatedAt: preset.updatedAt,
      masterVolumeDb: clampMixerDb(preset.masterVolumeDb),
      masterMuted: preset.masterMuted,
      fadeInMs: clampFadeMs(preset.fadeInMs, MAX_FADE_MS),
      fadeOutMs: clampFadeMs(preset.fadeOutMs, MAX_FADE_MS),
      channels: Object.fromEntries(
        Object.entries(preset.channels)
          .filter(([slot]) => SLOT_KEY_RE.test(slot.toUpperCase()))
          .map(([slot, ch]) => [
            slot.toUpperCase(),
            {
              volumeDb: clampMixerDb(ch.volumeDb),
              pan: clampPan(ch.pan),
              muted: Boolean(ch.muted),
              solo: Boolean(ch.solo),
            },
          ]),
      ),
    })),
  };
  return { ok: true, content: JSON.stringify(payload, null, 2) };
}

function makeUniquePresetName(base: string, existingNames: ReadonlySet<string>): string {
  for (let i = 1; i <= 99; i += 1) {
    const suffix = ` (取込${i})`;
    const candidate = `${base.slice(0, Math.max(1, MAX_PRESET_NAME_LENGTH - suffix.length))}${suffix}`;
    if (!existingNames.has(candidate)) {
      return candidate;
    }
  }
  return `${base.slice(0, MAX_PRESET_NAME_LENGTH - 5)} (別名)`;
}

export function importAudioMixerJson(
  rawJson: string,
  existingPresets: readonly AudioMixerPreset[],
  policy: AudioMixerDuplicatePolicy,
  nowIso?: string,
): AudioMixerImportResult {
  const fail = (message: string): AudioMixerImportResult => ({
    ok: false,
    presets: [...existingPresets],
    addedCount: 0,
    overwrittenCount: 0,
    skippedCount: 0,
    sanitizedCount: 0,
    message,
  });

  if (!rawJson.trim()) {
    return fail("取り込む JSON データを貼り付けてください。");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fail("JSON 形式が正しくありません。括弧や引用符を確認してください。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("設定パックの形式が正しくありません。");
  }
  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== AUDIO_MIXER_PACK_SCHEMA) {
    return fail("音声ミキサー設定パック以外のデータです。");
  }
  if (pack.version !== AUDIO_MIXER_PACK_VERSION) {
    return fail("未対応のバージョンです。最新の共有パックを使用してください。");
  }
  if (!Array.isArray(pack.presets) || pack.presets.length === 0) {
    return fail("取り込めるバランス設定が含まれていません。");
  }

  const next = existingPresets.map((p) => ({
    ...p,
    channels: Object.fromEntries(Object.entries(p.channels).map(([slot, ch]) => [slot, { ...ch }])),
  }));
  const existingNames = new Set(next.map((p) => p.name));
  const now = nowIso ?? new Date().toISOString();

  let addedCount = 0;
  let overwrittenCount = 0;
  let skippedCount = 0;
  let sanitizedCount = 0;

  for (const rawItem of pack.presets.slice(0, MAX_AUDIO_MIXER_PRESETS)) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      skippedCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const rawName = typeof item.name === "string" ? item.name : "";
    const cleanName = sanitizePublicMixerText(rawName, MAX_PRESET_NAME_LENGTH);
    if (!cleanName) {
      skippedCount += 1;
      continue;
    }
    if (cleanName !== rawName.trim()) {
      sanitizedCount += 1;
    }
    const rawNote = typeof item.note === "string" ? item.note : "";
    const cleanNote = sanitizePublicMixerText(rawNote, MAX_PRESET_NOTE_LENGTH);
    if (cleanNote !== rawNote.trim()) {
      sanitizedCount += 1;
    }
    const masterDbRes = sanitizeDbValue(item.masterVolumeDb, 0);
    const fadeInRes = sanitizeFadeValue(item.fadeInMs, 0);
    const fadeOutRes = sanitizeFadeValue(item.fadeOutMs, 0);
    const chRes = sanitizeChannelsMap(item.channels);
    if (masterDbRes.sanitized || fadeInRes.sanitized || fadeOutRes.sanitized || chRes.sanitized) {
      sanitizedCount += 1;
    }

    const dupIdx = next.findIndex((p) => p.name === cleanName);
    const presetData = {
      note: cleanNote,
      category: sanitizeCategory(item.category),
      favorite: Boolean(item.favorite),
      updatedAt: now,
      masterVolumeDb: masterDbRes.value,
      masterMuted: Boolean(item.masterMuted),
      fadeInMs: fadeInRes.value,
      fadeOutMs: fadeOutRes.value,
      channels: chRes.channels,
    };

    if (dupIdx >= 0) {
      const target = next[dupIdx];
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite" && !target.builtIn) {
        next[dupIdx] = {
          ...target,
          ...presetData,
        };
        overwrittenCount += 1;
        continue;
      }
      // "rename" or built-in overwrite protection
      const uniqueName = makeUniquePresetName(cleanName, existingNames);
      existingNames.add(uniqueName);
      next.push({
        id: `am_import_${Date.now().toString(36)}_${addedCount}_${Math.random().toString(36).slice(2, 5)}`,
        name: uniqueName,
        builtIn: false,
        ...presetData,
      });
      addedCount += 1;
      continue;
    }

    existingNames.add(cleanName);
    next.push({
      id: `am_import_${Date.now().toString(36)}_${addedCount}_${Math.random().toString(36).slice(2, 5)}`,
      name: cleanName,
      builtIn: false,
      ...presetData,
    });
    addedCount += 1;
  }

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount} 件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount} 件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount} 件`);
  if (sanitizedCount > 0) parts.push(`補正 ${sanitizedCount} 件`);

  return {
    ok: true,
    presets: next,
    addedCount,
    overwrittenCount,
    skippedCount,
    sanitizedCount,
    message:
      parts.length > 0
        ? `取り込み完了: ${parts.join("・")}`
        : "取り込める新規項目はありませんでした。",
  };
}
