import type { FairlightMixerState, MixerBusId } from "./fairlightMixerModel";

export type MixerImportPolicy = "skip" | "overwrite" | "rename";
export type MixerExportFormat = "markdown" | "csv" | "json";

export interface MixerBusSnapshotData {
  gainDb: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  dspBypassed: boolean;
  dimmed?: boolean;
}

export interface MixerTrackSnapshotData {
  name: string;
  gainDb: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  outputBus: MixerBusId;
  dspBypassed: boolean;
  reverbSend: number;
  delaySend: number;
}

export interface MixerDuckingSnapshotData {
  enabled: boolean;
  maxReductionDb: number;
  thresholdDb: number;
  attackMs: number;
  releaseMs: number;
}

export interface MixerScenePayload {
  buses: Record<MixerBusId, MixerBusSnapshotData>;
  ducking: MixerDuckingSnapshotData;
  tracks?: MixerTrackSnapshotData[];
}

export interface MixerScene {
  id: string;
  name: string;
  memo: string;
  favorite: boolean;
  builtIn: boolean;
  createdAtIso: string;
  updatedAtIso: string;
  payload: MixerScenePayload;
}

export interface MixerAbSnapshot {
  label: string;
  capturedAtIso: string;
  payload: MixerScenePayload;
}

export interface MixerAbDiff {
  changedCount: number;
  busDiffCount: number;
  duckingDiffCount: number;
  trackDiffCount: number;
  summary: string;
}

export interface MixerHistoryState<T> {
  past: T[];
  present: T;
  future: T[];
}

export interface MixerStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface MixerSceneMutationResult {
  ok: boolean;
  scenes: MixerScene[];
  message: string;
  affectedId?: string;
}

export interface MixerJsonImportResult {
  ok: boolean;
  scenes: MixerScene[];
  added: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  warnings: string[];
  message: string;
}

export const MIXER_SCENES_STORAGE_KEY = "shitateya.fairlightMixer.scenes.v1";
export const MAX_MIXER_HISTORY = 50;
export const MAX_MIXER_NAME_LEN = 40;
export const MAX_MIXER_MEMO_LEN = 120;
export const MIXER_PACK_SCHEMA = "shitateya.fairlight-mixer-pack";
export const MIXER_PACK_VERSION = 1;

const BUS_IDS: readonly MixerBusId[] = ["dialogue", "bgm", "sfx", "master"];
const BUS_LABELS_JA: Record<MixerBusId, string> = {
  dialogue: "声",
  bgm: "BGM",
  sfx: "効果音",
  master: "マスター",
};

const BUILT_IN_TS = "2026-01-01T00:00:00.000Z";
const INTERNAL_ID_OR_PATH_PATTERN =
  /\b(?:wb|cut|track|clip|proj|preset|node|asset|trk|bus)_[a-zA-Z0-9_-]+|\/home\/[^\s"'`]+|\/Users\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+|file:\/\/[^\s"'`]+/g;

function defaultBus(gainDb = 0): MixerBusSnapshotData {
  return { gainDb, pan: 0, muted: false, solo: false, dspBypassed: false };
}

export const BUILT_IN_MIXER_SCENES: readonly MixerScene[] = [
  {
    id: "builtin-narration",
    name: "ナレーション重視",
    memo: "声を前に出しBGMを強めに自動減衰させる標準構成",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      buses: {
        dialogue: defaultBus(2),
        bgm: defaultBus(-8),
        sfx: defaultBus(-4),
        master: { ...defaultBus(0), dimmed: false },
      },
      ducking: {
        enabled: true,
        maxReductionDb: 12,
        thresholdDb: -26,
        attackMs: 40,
        releaseMs: 320,
      },
    },
  },
  {
    id: "builtin-music-lead",
    name: "音楽主役",
    memo: "ダッキングを抑えてBGMの迫力を活かす構成",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      buses: {
        dialogue: defaultBus(0),
        bgm: defaultBus(1),
        sfx: defaultBus(-3),
        master: { ...defaultBus(0), dimmed: false },
      },
      ducking: {
        enabled: false,
        maxReductionDb: 6,
        thresholdDb: -20,
        attackMs: 80,
        releaseMs: 400,
      },
    },
  },
  {
    id: "builtin-broadcast",
    name: "放送標準バランス",
    memo: "声・BGM・効果音をバランスよく整えた汎用検品構成",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      buses: {
        dialogue: defaultBus(0),
        bgm: defaultBus(-6),
        sfx: defaultBus(-3),
        master: { ...defaultBus(0), dimmed: false },
      },
      ducking: { enabled: true, maxReductionDb: 9, thresholdDb: -24, attackMs: 50, releaseMs: 300 },
    },
  },
  {
    id: "builtin-sfx-focus",
    name: "効果音強調",
    memo: "アクション・演出のインパクトを立てる構成",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      buses: {
        dialogue: defaultBus(1),
        bgm: defaultBus(-6),
        sfx: defaultBus(2),
        master: { ...defaultBus(0), dimmed: false },
      },
      ducking: {
        enabled: true,
        maxReductionDb: 10,
        thresholdDb: -24,
        attackMs: 30,
        releaseMs: 260,
      },
    },
  },
];

const BUILT_IN_NAMES = new Set(BUILT_IN_MIXER_SCENES.map((s) => s.name.toLowerCase()));

function getDefaultStorage(): MixerStorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return (globalThis as { localStorage?: MixerStorageLike }).localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += (code >= 0 && code <= 31) || code === 127 ? " " : raw[i];
  }
  return out;
}

export function sanitizeMixerText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw)
    .replace(INTERNAL_ID_OR_PATH_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function hasMixerInternalLeak(text: string): boolean {
  INTERNAL_ID_OR_PATH_PATTERN.lastIndex = 0;
  return INTERNAL_ID_OR_PATH_PATTERN.test(text);
}

function sanitizeBusId(raw: unknown, fallback: MixerBusId = "dialogue"): MixerBusId {
  return raw === "dialogue" || raw === "bgm" || raw === "sfx" || raw === "master" ? raw : fallback;
}

export function sanitizeBusSnapshot(
  raw: unknown,
  fallback: MixerBusSnapshotData = defaultBus(0),
): MixerBusSnapshotData {
  if (!raw || typeof raw !== "object") return { ...fallback };
  const obj = raw as Record<string, unknown>;
  return {
    gainDb: Number(clampFinite(obj.gainDb, -60, 12, fallback.gainDb).toFixed(1)),
    pan: Number(clampFinite(obj.pan, -100, 100, fallback.pan).toFixed(0)),
    muted: typeof obj.muted === "boolean" ? obj.muted : fallback.muted,
    solo: typeof obj.solo === "boolean" ? obj.solo : fallback.solo,
    dspBypassed: typeof obj.dspBypassed === "boolean" ? obj.dspBypassed : fallback.dspBypassed,
    ...(typeof obj.dimmed === "boolean" ? { dimmed: obj.dimmed } : {}),
  };
}

export function sanitizeDuckingSnapshot(raw: unknown): MixerDuckingSnapshotData {
  if (!raw || typeof raw !== "object") {
    return { enabled: true, maxReductionDb: 9, thresholdDb: -24, attackMs: 50, releaseMs: 300 };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : true,
    maxReductionDb: Math.round(clampFinite(obj.maxReductionDb, 3, 24, 9)),
    thresholdDb: Math.round(clampFinite(obj.thresholdDb, -48, -6, -24)),
    attackMs: Math.round(clampFinite(obj.attackMs, 5, 300, 50)),
    releaseMs: Math.round(clampFinite(obj.releaseMs, 50, 1500, 300)),
  };
}

export function sanitizeMixerPayload(raw: unknown): MixerScenePayload {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawBuses =
    obj.buses && typeof obj.buses === "object" ? (obj.buses as Record<string, unknown>) : {};
  const buses: Record<MixerBusId, MixerBusSnapshotData> = {
    dialogue: sanitizeBusSnapshot(rawBuses.dialogue),
    bgm: sanitizeBusSnapshot(rawBuses.bgm),
    sfx: sanitizeBusSnapshot(rawBuses.sfx),
    master: sanitizeBusSnapshot(rawBuses.master, { ...defaultBus(0), dimmed: false }),
  };
  const ducking = sanitizeDuckingSnapshot(obj.ducking);
  let tracks: MixerTrackSnapshotData[] | undefined;
  if (Array.isArray(obj.tracks)) {
    tracks = obj.tracks
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
      .slice(0, 64)
      .map((t, idx) => ({
        name: sanitizeMixerText(t.name, 32) || `トラック ${idx + 1}`,
        gainDb: Number(clampFinite(t.gainDb, -60, 12, 0).toFixed(1)),
        pan: Number(clampFinite(t.pan, -100, 100, 0).toFixed(0)),
        muted: Boolean(t.muted),
        solo: Boolean(t.solo),
        outputBus: sanitizeBusId(t.outputBus, "dialogue"),
        dspBypassed: Boolean(t.dspBypassed),
        reverbSend: Number(clampFinite(t.reverbSend, 0, 1, 0).toFixed(2)),
        delaySend: Number(clampFinite(t.delaySend, 0, 1, 0).toFixed(2)),
      }));
  }
  return tracks ? { buses, ducking, tracks } : { buses, ducking };
}

export function extractPayloadFromMixerState(state: FairlightMixerState): MixerScenePayload {
  const buses: Record<MixerBusId, MixerBusSnapshotData> = {
    dialogue: sanitizeBusSnapshot(state.buses.dialogue),
    bgm: sanitizeBusSnapshot(state.buses.bgm),
    sfx: sanitizeBusSnapshot(state.buses.sfx),
    master: sanitizeBusSnapshot({
      ...state.buses.master,
      dimmed: Boolean(state.buses.master.dimmed),
    }),
  };
  const ducking = sanitizeDuckingSnapshot(state.ducking);
  const tracks: MixerTrackSnapshotData[] = state.tracks.map((t) => ({
    name: sanitizeMixerText(t.name, 32) || sanitizeMixerText(t.shortLabel, 12) || "トラック",
    gainDb: Number(clampFinite(t.gainDb, -60, 12, 0).toFixed(1)),
    pan: Number(clampFinite(t.pan, -100, 100, 0).toFixed(0)),
    muted: Boolean(t.muted),
    solo: Boolean(t.solo),
    outputBus: t.outputBus,
    dspBypassed: Boolean(t.dspBypassed),
    reverbSend: Number(clampFinite(t.fxSends.reverb, 0, 1, 0).toFixed(2)),
    delaySend: Number(clampFinite(t.fxSends.delay, 0, 1, 0).toFixed(2)),
  }));
  return { buses, ducking, tracks };
}

export function applyPayloadToMixerState(
  current: FairlightMixerState,
  payload: MixerScenePayload,
): FairlightMixerState {
  const safe = sanitizeMixerPayload(payload);
  const nextBuses = { ...current.buses };
  for (const id of BUS_IDS) {
    const patch = safe.buses[id];
    nextBuses[id] = {
      ...current.buses[id],
      gainDb: patch.gainDb,
      pan: patch.pan,
      muted: patch.muted,
      solo: id === "master" ? false : patch.solo,
      dspBypassed: patch.dspBypassed,
      ...(id === "master" ? { dimmed: Boolean(patch.dimmed) } : {}),
    };
  }
  const nextTracks = safe.tracks
    ? current.tracks.map((track, idx) => {
        const match = safe.tracks?.[idx];
        if (!match) return track;
        return {
          ...track,
          gainDb: match.gainDb,
          pan: match.pan,
          muted: match.muted,
          solo: match.solo,
          outputBus: match.outputBus,
          dspBypassed: match.dspBypassed,
          fxSends: {
            reverb: match.reverbSend,
            delay: match.delaySend,
          },
        };
      })
    : current.tracks;

  return {
    ...current,
    buses: nextBuses,
    ducking: {
      ...current.ducking,
      enabled: safe.ducking.enabled,
      maxReductionDb: safe.ducking.maxReductionDb,
      thresholdDb: safe.ducking.thresholdDb,
      attackMs: safe.ducking.attackMs,
      releaseMs: safe.ducking.releaseMs,
    },
    tracks: nextTracks,
  };
}

export function formatMixerSceneSummary(payload: MixerScenePayload): string {
  const { buses, ducking } = payload;
  const fmtDb = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(0)}`;
  return `声${fmtDb(buses.dialogue.gainDb)} / BGM${fmtDb(buses.bgm.gainDb)} / SE${fmtDb(buses.sfx.gainDb)} / DUCK ${ducking.enabled ? `-${ducking.maxReductionDb}dB` : "OFF"}`;
}

export function createInitialMixerScenes(): MixerScene[] {
  return BUILT_IN_MIXER_SCENES.map((s) => ({
    ...s,
    payload: sanitizeMixerPayload(s.payload),
  }));
}

function makeSceneId(name: string, idx: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 16);
  return `mix-${slug || "scene"}-${Date.now().toString(36)}-${idx}`;
}

export function loadMixerScenes(storage?: MixerStorageLike | null): MixerScene[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  const base = createInitialMixerScenes();
  if (!store) return base;
  try {
    const raw = store.getItem(MIXER_SCENES_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return base;
    const data = parsed as { custom?: unknown; favoriteIds?: unknown };
    const favSet = new Set<string>(
      Array.isArray(data.favoriteIds)
        ? data.favoriteIds.filter((id): id is string => typeof id === "string")
        : [],
    );
    const mergedBuiltIns = base.map((s) => ({ ...s, favorite: favSet.has(s.id) }));
    const customList: MixerScene[] = [];
    const seen = new Set(BUILT_IN_NAMES);
    if (Array.isArray(data.custom)) {
      data.custom.forEach((item, idx) => {
        if (!item || typeof item !== "object") return;
        const rec = item as Record<string, unknown>;
        const name = sanitizeMixerText(rec.name, MAX_MIXER_NAME_LEN);
        if (!name || seen.has(name.toLowerCase())) return;
        seen.add(name.toLowerCase());
        const safeId =
          typeof rec.id === "string" && rec.id.startsWith("mix-") ? rec.id : makeSceneId(name, idx);
        const createdAtIso =
          typeof rec.createdAtIso === "string" ? rec.createdAtIso : new Date().toISOString();
        customList.push({
          id: safeId,
          name,
          memo: sanitizeMixerText(rec.memo, MAX_MIXER_MEMO_LEN),
          favorite: Boolean(rec.favorite) || favSet.has(safeId),
          builtIn: false,
          createdAtIso,
          updatedAtIso: typeof rec.updatedAtIso === "string" ? rec.updatedAtIso : createdAtIso,
          payload: sanitizeMixerPayload(rec.payload),
        });
      });
    }
    return [...customList, ...mergedBuiltIns];
  } catch {
    return base;
  }
}

export function saveMixerScenes(
  scenes: readonly MixerScene[],
  storage?: MixerStorageLike | null,
): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const custom = scenes.filter((s) => !s.builtIn);
    const favoriteIds = scenes.filter((s) => s.favorite).map((s) => s.id);
    store.setItem(MIXER_SCENES_STORAGE_KEY, JSON.stringify({ version: 1, custom, favoriteIds }));
    return true;
  } catch {
    return false;
  }
}

export function addMixerScene(
  scenes: readonly MixerScene[],
  input: { name: string; memo: string; payload: MixerScenePayload },
): MixerSceneMutationResult {
  const name = sanitizeMixerText(input.name, MAX_MIXER_NAME_LEN);
  if (!name) {
    return { ok: false, scenes: [...scenes], message: "ミックスシーン名を入力してください。" };
  }
  if (BUILT_IN_NAMES.has(name.toLowerCase())) {
    return {
      ok: false,
      scenes: [...scenes],
      message: `「${name}」は既定シーン名のため上書きできません。`,
    };
  }
  const memo = sanitizeMixerText(input.memo, MAX_MIXER_MEMO_LEN);
  const payload = sanitizeMixerPayload(input.payload);
  const nowIso = new Date().toISOString();
  const idx = scenes.findIndex((s) => !s.builtIn && s.name.toLowerCase() === name.toLowerCase());
  if (idx >= 0) {
    const existing = scenes[idx];
    return {
      ok: true,
      scenes: scenes.map((s, i) =>
        i === idx ? { ...existing, name, memo, payload, updatedAtIso: nowIso } : s,
      ),
      affectedId: existing.id,
      message: `シーン「${name}」を更新しました。`,
    };
  }
  const created: MixerScene = {
    id: makeSceneId(name, scenes.length + 1),
    name,
    memo,
    favorite: false,
    builtIn: false,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
    payload,
  };
  return {
    ok: true,
    scenes: [created, ...scenes],
    affectedId: created.id,
    message: `シーン「${name}」を保存しました。`,
  };
}

export function toggleFavoriteMixerScene(
  scenes: readonly MixerScene[],
  id: string,
): MixerSceneMutationResult {
  const target = scenes.find((s) => s.id === id);
  if (!target) {
    return { ok: false, scenes: [...scenes], message: "対象シーンが見つかりません。" };
  }
  const nextFav = !target.favorite;
  return {
    ok: true,
    scenes: scenes.map((s) => (s.id === id ? { ...s, favorite: nextFav } : s)),
    affectedId: id,
    message: nextFav
      ? `「${target.name}」を★先頭固定しました。`
      : `「${target.name}」の★固定を解除しました。`,
  };
}

export function deleteMixerScene(
  scenes: readonly MixerScene[],
  id: string,
): MixerSceneMutationResult {
  const target = scenes.find((s) => s.id === id);
  if (!target) {
    return { ok: false, scenes: [...scenes], message: "対象シーンが見つかりません。" };
  }
  if (target.builtIn) {
    return {
      ok: false,
      scenes: [...scenes],
      message: `既定シーン「${target.name}」は保護されているため削除できません。`,
    };
  }
  return {
    ok: true,
    scenes: scenes.filter((s) => s.id !== id),
    affectedId: id,
    message: `シーン「${target.name}」を削除しました。`,
  };
}

export function filterAndSortMixerScenes(
  scenes: readonly MixerScene[],
  query: string,
): MixerScene[] {
  const q = sanitizeMixerText(query, MAX_MIXER_NAME_LEN).toLowerCase();
  const filtered = q
    ? scenes.filter((s) => s.name.toLowerCase().includes(q) || s.memo.toLowerCase().includes(q))
    : [...scenes];
  return [...filtered].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? 1 : -1;
    return 0;
  });
}

export function captureMixerSnapshot(label: string, state: FairlightMixerState): MixerAbSnapshot {
  return {
    label: sanitizeMixerText(label, 16) || "スナップショット",
    capturedAtIso: new Date().toISOString(),
    payload: extractPayloadFromMixerState(state),
  };
}

export function computeMixerAbDiff(
  a: MixerAbSnapshot | null,
  b: MixerAbSnapshot | null,
): MixerAbDiff | null {
  if (!a || !b) return null;
  let busDiffCount = 0;
  for (const id of BUS_IDS) {
    const ba = a.payload.buses[id];
    const bb = b.payload.buses[id];
    if (
      Math.abs(ba.gainDb - bb.gainDb) >= 0.1 ||
      Math.abs(ba.pan - bb.pan) >= 1 ||
      ba.muted !== bb.muted ||
      ba.solo !== bb.solo ||
      ba.dspBypassed !== bb.dspBypassed ||
      Boolean(ba.dimmed) !== Boolean(bb.dimmed)
    ) {
      busDiffCount += 1;
    }
  }
  const da = a.payload.ducking;
  const db = b.payload.ducking;
  const duckingDiffCount =
    (da.enabled !== db.enabled ? 1 : 0) +
    (da.maxReductionDb !== db.maxReductionDb ? 1 : 0) +
    (da.thresholdDb !== db.thresholdDb ? 1 : 0) +
    (da.attackMs !== db.attackMs ? 1 : 0) +
    (da.releaseMs !== db.releaseMs ? 1 : 0);

  let trackDiffCount = 0;
  const ta = a.payload.tracks ?? [];
  const tb = b.payload.tracks ?? [];
  const len = Math.max(ta.length, tb.length);
  for (let i = 0; i < len; i++) {
    const x = ta[i];
    const y = tb[i];
    if (!x || !y) {
      trackDiffCount += 1;
      continue;
    }
    if (
      Math.abs(x.gainDb - y.gainDb) >= 0.1 ||
      Math.abs(x.pan - y.pan) >= 1 ||
      x.muted !== y.muted ||
      x.solo !== y.solo ||
      x.outputBus !== y.outputBus ||
      x.dspBypassed !== y.dspBypassed ||
      Math.abs(x.reverbSend - y.reverbSend) >= 0.01 ||
      Math.abs(x.delaySend - y.delaySend) >= 0.01
    ) {
      trackDiffCount += 1;
    }
  }
  const changedCount = busDiffCount + duckingDiffCount + trackDiffCount;
  return {
    changedCount,
    busDiffCount,
    duckingDiffCount,
    trackDiffCount,
    summary: `バス${busDiffCount} / DUCK${duckingDiffCount} / TRK${trackDiffCount}`,
  };
}

export function createMixerHistory<T>(initial: T): MixerHistoryState<T> {
  return { past: [], present: initial, future: [] };
}

export function pushMixerHistory(
  history: MixerHistoryState<FairlightMixerState>,
  next: FairlightMixerState,
  maxSteps: number = MAX_MIXER_HISTORY,
): MixerHistoryState<FairlightMixerState> {
  const prevJson = JSON.stringify(extractPayloadFromMixerState(history.present));
  const nextJson = JSON.stringify(extractPayloadFromMixerState(next));
  if (prevJson === nextJson) return history;
  const limit = Math.max(1, Math.floor(clampFinite(maxSteps, 1, 200, MAX_MIXER_HISTORY)));
  const past = [...history.past, history.present];
  const trimmed = past.length > limit ? past.slice(past.length - limit) : past;
  return { past: trimmed, present: next, future: [] };
}

export function undoMixerHistory<T>(history: MixerHistoryState<T>): MixerHistoryState<T> {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
  };
}

export function redoMixerHistory<T>(history: MixerHistoryState<T>): MixerHistoryState<T> {
  if (history.future.length === 0) return history;
  return {
    past: [...history.past, history.present],
    present: history.future[0],
    future: history.future.slice(1),
  };
}

function escapeCsvCell(raw: string): string {
  const cleaned = stripControlChars(raw).replace(INTERNAL_ID_OR_PATH_PATTERN, "");
  const safe = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export interface MixerExportInput {
  state: FairlightMixerState;
  scenes: readonly MixerScene[];
  snapshotA?: MixerAbSnapshot | null;
  snapshotB?: MixerAbSnapshot | null;
}

export function buildMixerMarkdownReport(input: MixerExportInput): string {
  const payload = extractPayloadFromMixerState(input.state);
  const lines: string[] = [
    "# ミキサーコンソール バランス表",
    "",
    `- 自動ダッキング: ${payload.ducking.enabled ? `ON（最大 -${payload.ducking.maxReductionDb} dB / 閾値 ${payload.ducking.thresholdDb} dB）` : "OFF"}`,
    "",
    "## バス構成",
    "",
    "| バス | 音量 (dB) | パン | 状態 |",
    "| --- | ---: | ---: | --- |",
  ];
  for (const id of BUS_IDS) {
    const b = payload.buses[id];
    const flags = [b.muted ? "MUTE" : null, b.solo ? "SOLO" : null, b.dimmed ? "DIM" : null]
      .filter(Boolean)
      .join("/");
    lines.push(
      `| ${BUS_LABELS_JA[id]} | ${b.gainDb >= 0 ? "+" : ""}${b.gainDb.toFixed(1)} | ${b.pan} | ${flags || "通常"} |`,
    );
  }
  const tracks = payload.tracks ?? [];
  if (tracks.length > 0) {
    lines.push(
      "",
      "## トラック一覧",
      "",
      "| トラック | 出力先 | 音量 (dB) | パン | REV | DLY |",
      "| --- | --- | ---: | ---: | ---: | ---: |",
    );
    for (const t of tracks) {
      lines.push(
        `| ${t.name} | ${BUS_LABELS_JA[t.outputBus]} | ${t.gainDb >= 0 ? "+" : ""}${t.gainDb.toFixed(1)} | ${t.pan} | ${Math.round(t.reverbSend * 100)}% | ${Math.round(t.delaySend * 100)}% |`,
      );
    }
  }
  const custom = input.scenes.filter((s) => !s.builtIn);
  if (custom.length > 0) {
    lines.push("", "## 独自ミックスシーン", "");
    for (const s of custom) {
      lines.push(
        `- ${s.favorite ? "★ " : ""}${s.name}（${formatMixerSceneSummary(s.payload)}）${s.memo ? ` — ${s.memo}` : ""}`,
      );
    }
  }
  return lines.join("\n").replace(INTERNAL_ID_OR_PATH_PATTERN, "");
}

export function buildMixerCsvReport(input: MixerExportInput): string {
  const payload = extractPayloadFromMixerState(input.state);
  const rows: string[] = [
    ["種別", "名称", "音量(dB)", "パン", "備考"].map(escapeCsvCell).join(","),
  ];
  for (const id of BUS_IDS) {
    const b = payload.buses[id];
    rows.push(
      ["バス", BUS_LABELS_JA[id], b.gainDb.toFixed(1), String(b.pan), b.muted ? "MUTE" : "通常"]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const t of payload.tracks ?? []) {
    rows.push(
      ["トラック", t.name, t.gainDb.toFixed(1), String(t.pan), `出力:${BUS_LABELS_JA[t.outputBus]}`]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const s of input.scenes.filter((x) => !x.builtIn)) {
    rows.push(
      [
        "独自シーン",
        s.name,
        s.payload.buses.master.gainDb.toFixed(1),
        String(s.payload.buses.master.pan),
        s.memo || formatMixerSceneSummary(s.payload),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\r\n")}`;
}

export function buildMixerJsonPack(input: MixerExportInput): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const currentBalance = extractPayloadFromMixerState(input.state);
  const customScenes = input.scenes
    .filter((s) => !s.builtIn)
    .map((s) => ({
      name: sanitizeMixerText(s.name, MAX_MIXER_NAME_LEN),
      memo: sanitizeMixerText(s.memo, MAX_MIXER_MEMO_LEN),
      favorite: Boolean(s.favorite),
      payload: sanitizeMixerPayload(s.payload),
    }));
  const pack = {
    schema: MIXER_PACK_SCHEMA,
    version: MIXER_PACK_VERSION,
    exportedAtIso: new Date().toISOString(),
    currentBalance,
    scenes: customScenes,
  };
  return {
    json: JSON.stringify(pack, null, 2),
    customCount: customScenes.length,
    warning:
      customScenes.length === 0
        ? "独自ミックスシーンが 0 件のため、現在のバランス設定のみ書き出しました。"
        : null,
  };
}

function makeUniqueRenameName(baseName: string, taken: Set<string>): string {
  const trimmed = baseName.slice(0, MAX_MIXER_NAME_LEN - 4).trim() || "シーン";
  for (let n = 2; n < 1000; n++) {
    const candidate = `${trimmed} (${n})`.slice(0, MAX_MIXER_NAME_LEN);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${trimmed} 新規`.slice(0, MAX_MIXER_NAME_LEN);
}

export function importMixerJsonPack(
  rawJson: string,
  existingScenes: readonly MixerScene[],
  policy: MixerImportPolicy,
): MixerJsonImportResult {
  const warnings: string[] = [];
  if (!rawJson?.trim()) {
    return {
      ok: false,
      scenes: [...existingScenes],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "取り込む JSON データを貼り付けてください。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      scenes: [...existingScenes],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "JSON の形式が破損しているため取り込めませんでした。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      scenes: [...existingScenes],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "共有パックの形式が正しくありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== MIXER_PACK_SCHEMA || obj.version !== MIXER_PACK_VERSION) {
    return {
      ok: false,
      scenes: [...existingScenes],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "未対応の共有パック形式またはバージョンです。",
    };
  }
  if (!Array.isArray(obj.scenes)) {
    return {
      ok: false,
      scenes: [...existingScenes],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "共有パックにシーン一覧が含まれていません。",
    };
  }

  let next = [...existingScenes];
  const taken = new Set(next.map((s) => s.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  const nowIso = new Date().toISOString();

  obj.scenes.forEach((rawItem, idx) => {
    if (!rawItem || typeof rawItem !== "object") {
      skipped += 1;
      warnings.push(`${idx + 1}件目の不正データを除外しました。`);
      return;
    }
    const rec = rawItem as Record<string, unknown>;
    const rawName = sanitizeMixerText(rec.name, MAX_MIXER_NAME_LEN);
    if (!rawName) {
      skipped += 1;
      warnings.push(`${idx + 1}件目は名前が空のため除外しました。`);
      return;
    }
    const memo = sanitizeMixerText(rec.memo, MAX_MIXER_MEMO_LEN);
    const payload = sanitizeMixerPayload(rec.payload);
    const favorite = Boolean(rec.favorite);

    if (BUILT_IN_NAMES.has(rawName.toLowerCase())) {
      if (policy === "rename") {
        const finalName = makeUniqueRenameName(rawName, taken);
        taken.add(finalName.toLowerCase());
        next = [
          {
            id: makeSceneId(finalName, idx),
            name: finalName,
            memo,
            favorite,
            builtIn: false,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
            payload,
          },
          ...next,
        ];
        renamed += 1;
        warnings.push(`既定名「${rawName}」と重複したため「${finalName}」で保存しました。`);
      } else {
        skipped += 1;
        warnings.push(`既定シーン「${rawName}」は保護されているためスキップしました。`);
      }
      return;
    }

    const existingIdx = next.findIndex(
      (s) => !s.builtIn && s.name.toLowerCase() === rawName.toLowerCase(),
    );
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
      } else if (policy === "overwrite") {
        const existing = next[existingIdx];
        next = next.map((s, i) =>
          i === existingIdx ? { ...existing, memo, favorite, payload, updatedAtIso: nowIso } : s,
        );
        overwritten += 1;
      } else {
        const finalName = makeUniqueRenameName(rawName, taken);
        taken.add(finalName.toLowerCase());
        next = [
          {
            id: makeSceneId(finalName, idx),
            name: finalName,
            memo,
            favorite,
            builtIn: false,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
            payload,
          },
          ...next,
        ];
        renamed += 1;
      }
      return;
    }

    taken.add(rawName.toLowerCase());
    next = [
      {
        id: makeSceneId(rawName, idx),
        name: rawName,
        memo,
        favorite,
        builtIn: false,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
        payload,
      },
      ...next,
    ];
    added += 1;
  });

  const parts: string[] = [];
  if (added > 0) parts.push(`追加 ${added}件`);
  if (overwritten > 0) parts.push(`上書き ${overwritten}件`);
  if (renamed > 0) parts.push(`別名保存 ${renamed}件`);
  if (skipped > 0) parts.push(`スキップ ${skipped}件`);
  return {
    ok: true,
    scenes: next,
    added,
    overwritten,
    renamed,
    skipped,
    warnings,
    message: `JSON 取り込み完了：${parts.length > 0 ? parts.join(" / ") : "変更なし"}。`,
  };
}
