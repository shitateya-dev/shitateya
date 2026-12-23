import {
  type RationalFpsPreset,
  rationalFpsEquals,
  STANDARD_RATIONAL_FPS_PRESETS,
  supportsDropFrame,
} from "../../app/timecode";

export const TIMEBASE_PRESETS_STORAGE_KEY = "shitateya.sequence-timebase-presets.v1";
export const TIMEBASE_PACK_SCHEMA = "shitateya.sequence-timebase-pack";
export const TIMEBASE_PACK_VERSION = 1;
export const MAX_TIMEBASE_HISTORY = 50;
export const MAX_TIMEBASE_PRESETS = 64;
export const MAX_TIMEBASE_NAME_LENGTH = 48;
export const MAX_TIMEBASE_NOTE_LENGTH = 160;

export type DeliveryRateKey = "23.976" | "24" | "29.97" | "30" | "59.94" | "60";
export type TimebasePresetCategory = "アニメ" | "映画" | "放送" | "配信" | "カスタム";
export type TimebaseDuplicatePolicy = "skip" | "overwrite" | "rename";
export type TimebaseShareFormat = "markdown" | "csv" | "json";

export interface TimebaseClipAuditEntry {
  clipLabel: string;
  sourceFpsLabel: string;
  matchesSequenceFps: boolean;
}

export interface SequenceTimebaseSnapshot {
  fpsKey: DeliveryRateKey;
  fps: number;
  fpsNum: number;
  fpsDen: number;
  dropFrameTimecode: boolean;
  fractionLabel: string;
  displayLabel: string;
  durationTimecode: string;
  totalFrames: number;
  exactDurationSec: number;
  frameDurationMs: number;
  clipCount: number;
  mismatchedClipCount: number;
  clips: TimebaseClipAuditEntry[];
}

export interface SequenceTimebasePreset {
  id: string;
  name: string;
  note: string;
  category: TimebasePresetCategory;
  builtIn: boolean;
  favorite: boolean;
  updatedAt: string;
  fpsKey: DeliveryRateKey;
  fps: number;
  fpsNum: number;
  fpsDen: number;
  dropFrameTimecode: boolean;
}

export interface TimebaseHistoryState {
  entries: SequenceTimebaseSnapshot[];
  index: number;
}

export interface TimebaseComparisonState {
  slotA: SequenceTimebaseSnapshot | null;
  slotB: SequenceTimebaseSnapshot | null;
  activeSlot: "A" | "B" | null;
}

export interface TimebaseExportResult {
  ok: boolean;
  content: string;
  error?: string;
}

export interface TimebaseImportResult {
  ok: boolean;
  presets: SequenceTimebasePreset[];
  addedCount: number;
  overwrittenCount: number;
  skippedCount: number;
  sanitizedCount: number;
  message: string;
}

export interface TimebaseStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export const DELIVERY_RATE_KEYS: readonly DeliveryRateKey[] = [
  "23.976",
  "24",
  "29.97",
  "30",
  "59.94",
  "60",
];

const LOCAL_PATH_RE =
  /(?:file:\/\/\/?[^\s"'`]+|\/(?:home|Users|var|tmp|opt|mnt|Volumes|private)\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+)/g;
const INTERNAL_ID_RE =
  /\b(?:proj|clip|trk|track|asset|media|wb|scn|seq)_[A-Za-z0-9_-]{3,}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;
const ALLOWED_CATEGORIES: readonly TimebasePresetCategory[] = [
  "アニメ",
  "映画",
  "放送",
  "配信",
  "カスタム",
];
const BUILT_IN_UPDATED_AT = "2026-01-01T00:00:00.000Z";

export function getSupportedRationalPresets(): RationalFpsPreset[] {
  return DELIVERY_RATE_KEYS.map((key) =>
    STANDARD_RATIONAL_FPS_PRESETS.find((p) => p.key === key),
  ).filter((p): p is RationalFpsPreset => Boolean(p));
}

export function resolveSupportedPresetByFraction(
  fpsNum: unknown,
  fpsDen: unknown,
): RationalFpsPreset | null {
  if (
    typeof fpsNum !== "number" ||
    typeof fpsDen !== "number" ||
    !Number.isFinite(fpsNum) ||
    !Number.isFinite(fpsDen) ||
    fpsNum <= 0 ||
    fpsDen <= 0
  ) {
    return null;
  }
  const roundedNum = Math.round(fpsNum);
  const roundedDen = Math.round(fpsDen);
  if (roundedNum <= 0 || roundedDen <= 0) return null;
  for (const preset of getSupportedRationalPresets()) {
    if (
      rationalFpsEquals({ num: roundedNum, den: roundedDen }, { num: preset.num, den: preset.den })
    ) {
      return preset;
    }
  }
  return null;
}

export function resolveDeliveryRateKey(fpsNum: number, fpsDen: number): DeliveryRateKey {
  const matched = resolveSupportedPresetByFraction(fpsNum, fpsDen);
  if (matched && DELIVERY_RATE_KEYS.includes(matched.key as DeliveryRateKey)) {
    return matched.key as DeliveryRateKey;
  }
  return "30";
}

export const BUILT_IN_TIMEBASE_PRESETS: readonly SequenceTimebasePreset[] = [
  {
    id: "tb_builtin_anime_23976",
    name: "劇場アニメ 23.976",
    note: "コマ打ち作画・劇場マスター向けの NTSC 23.976 NDF",
    category: "アニメ",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    fpsKey: "23.976",
    fps: 24000 / 1001,
    fpsNum: 24000,
    fpsDen: 1001,
    dropFrameTimecode: false,
  },
  {
    id: "tb_builtin_cinema_24",
    name: "映画標準 24p",
    note: "DCP・海外映画祭納品向けの整数 24 fps NDF",
    category: "映画",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    fpsKey: "24",
    fps: 24,
    fpsNum: 24,
    fpsDen: 1,
    dropFrameTimecode: false,
  },
  {
    id: "tb_builtin_broadcast_2997df",
    name: "放送納品 29.97 DF",
    note: "国内テレビ放送・実時計同期のドロップフレーム基準",
    category: "放送",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    fpsKey: "29.97",
    fps: 30000 / 1001,
    fpsNum: 30000,
    fpsDen: 1001,
    dropFrameTimecode: true,
  },
  {
    id: "tb_builtin_web_30",
    name: "配信標準 30p",
    note: "SNS・動画配信向けの整数 30 fps NDF",
    category: "配信",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    fpsKey: "30",
    fps: 30,
    fpsNum: 30,
    fpsDen: 1,
    dropFrameTimecode: false,
  },
  {
    id: "tb_builtin_broadcast_5994df",
    name: "放送高速 59.94 DF",
    note: "スポーツ・報道中継向けの 59.94 ドロップフレーム基準",
    category: "放送",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    fpsKey: "59.94",
    fps: 60000 / 1001,
    fpsNum: 60000,
    fpsDen: 1001,
    dropFrameTimecode: true,
  },
  {
    id: "tb_builtin_web_60",
    name: "配信滑らか 60p",
    note: "ゲーム実況・モーション強調動画向けの整数 60 fps NDF",
    category: "配信",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    fpsKey: "60",
    fps: 60,
    fpsNum: 60,
    fpsDen: 1,
    dropFrameTimecode: false,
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

export function sanitizePublicTimebaseText(raw: string, maxLength: number): string {
  return stripControlChars(raw)
    .replace(LOCAL_PATH_RE, "[経路省略]")
    .replace(INTERNAL_ID_RE, "[識別子省略]")
    .slice(0, maxLength)
    .trim();
}

function sanitizeCategory(raw: unknown): TimebasePresetCategory {
  if (typeof raw === "string" && ALLOWED_CATEGORIES.includes(raw as TimebasePresetCategory)) {
    return raw as TimebasePresetCategory;
  }
  return "カスタム";
}

export function cloneBuiltInTimebasePresets(): SequenceTimebasePreset[] {
  return BUILT_IN_TIMEBASE_PRESETS.map((p) => ({ ...p }));
}

export function cloneTimebaseSnapshot(snap: SequenceTimebaseSnapshot): SequenceTimebaseSnapshot {
  return {
    ...snap,
    clips: snap.clips.map((c) => ({ ...c })),
  };
}

export function areTimebaseSnapshotsEqual(
  a: SequenceTimebaseSnapshot,
  b: SequenceTimebaseSnapshot,
): boolean {
  return (
    a.fpsNum === b.fpsNum &&
    a.fpsDen === b.fpsDen &&
    a.dropFrameTimecode === b.dropFrameTimecode &&
    a.totalFrames === b.totalFrames &&
    a.mismatchedClipCount === b.mismatchedClipCount
  );
}

export function createTimebaseHistory(initial: SequenceTimebaseSnapshot): TimebaseHistoryState {
  return {
    entries: [cloneTimebaseSnapshot(initial)],
    index: 0,
  };
}

export function pushTimebaseHistory(
  history: TimebaseHistoryState,
  nextSnapshot: SequenceTimebaseSnapshot,
): TimebaseHistoryState {
  const current = history.entries[history.index];
  const cloned = cloneTimebaseSnapshot(nextSnapshot);
  if (current && areTimebaseSnapshotsEqual(current, cloned)) {
    return history;
  }
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push(cloned);
  const trimmed =
    sliced.length > MAX_TIMEBASE_HISTORY
      ? sliced.slice(sliced.length - MAX_TIMEBASE_HISTORY)
      : sliced;
  return {
    entries: trimmed,
    index: trimmed.length - 1,
  };
}

export function undoTimebaseHistory(history: TimebaseHistoryState): {
  history: TimebaseHistoryState;
  snapshot: SequenceTimebaseSnapshot | null;
} {
  if (history.index <= 0) {
    return { history, snapshot: null };
  }
  const nextIndex = history.index - 1;
  return {
    history: { ...history, index: nextIndex },
    snapshot: cloneTimebaseSnapshot(history.entries[nextIndex]),
  };
}

export function redoTimebaseHistory(history: TimebaseHistoryState): {
  history: TimebaseHistoryState;
  snapshot: SequenceTimebaseSnapshot | null;
} {
  if (history.index >= history.entries.length - 1) {
    return { history, snapshot: null };
  }
  const nextIndex = history.index + 1;
  return {
    history: { ...history, index: nextIndex },
    snapshot: cloneTimebaseSnapshot(history.entries[nextIndex]),
  };
}

export function computeTimebaseSnapshotDiff(
  a: SequenceTimebaseSnapshot | null,
  b: SequenceTimebaseSnapshot | null,
): { count: number; details: string[] } {
  if (!a || !b) return { count: 0, details: [] };
  const details: string[] = [];
  if (a.fpsNum !== b.fpsNum || a.fpsDen !== b.fpsDen) {
    details.push(`納品速度: ${a.fpsKey} → ${b.fpsKey} fps`);
  }
  if (a.dropFrameTimecode !== b.dropFrameTimecode) {
    details.push(
      `方式: ${a.dropFrameTimecode ? "DF" : "NDF"} → ${b.dropFrameTimecode ? "DF" : "NDF"}`,
    );
  }
  if (a.totalFrames !== b.totalFrames) {
    details.push(`総コマ数: ${a.totalFrames} → ${b.totalFrames}`);
  }
  if (a.durationTimecode !== b.durationTimecode) {
    details.push(`尺: ${a.durationTimecode} → ${b.durationTimecode}`);
  }
  if (a.mismatchedClipCount !== b.mismatchedClipCount) {
    details.push(`混在件数: ${a.mismatchedClipCount} → ${b.mismatchedClipCount} 件`);
  }
  return { count: details.length, details };
}

export function sortTimebasePresets(
  presets: readonly SequenceTimebasePreset[],
): SequenceTimebasePreset[] {
  return [...presets].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, "ja");
  });
}

export function filterTimebasePresets(
  presets: readonly SequenceTimebasePreset[],
  query: string,
): SequenceTimebasePreset[] {
  const sorted = sortTimebasePresets(presets);
  const needle = stripControlChars(query).toLocaleLowerCase("ja-JP");
  if (!needle) return sorted;
  return sorted.filter((preset) => {
    const modeLabel = preset.dropFrameTimecode ? "DF" : "NDF";
    const haystack =
      `${preset.name} ${preset.note} ${preset.category} ${preset.fpsKey} ${modeLabel}`.toLocaleLowerCase(
        "ja-JP",
      );
    return haystack.includes(needle);
  });
}

export function createCustomTimebasePreset(params: {
  name: string;
  note?: string;
  snapshot: SequenceTimebaseSnapshot;
  existingPresets: readonly SequenceTimebasePreset[];
  nowIso?: string;
}): { ok: boolean; preset?: SequenceTimebasePreset; error?: string } {
  const cleanName = sanitizePublicTimebaseText(params.name, MAX_TIMEBASE_NAME_LENGTH);
  if (!cleanName) {
    return { ok: false, error: "時間基準名を入力してください。" };
  }
  const customCount = params.existingPresets.filter((p) => !p.builtIn).length;
  if (customCount >= MAX_TIMEBASE_PRESETS) {
    return {
      ok: false,
      error: `独自時間基準は最大 ${MAX_TIMEBASE_PRESETS} 件まで保存できます。`,
    };
  }
  const supported = resolveSupportedPresetByFraction(
    params.snapshot.fpsNum,
    params.snapshot.fpsDen,
  );
  if (!supported) {
    return { ok: false, error: "未対応のフレームレート分数です。" };
  }
  const dfAllowed = supportsDropFrame({ num: supported.num, den: supported.den });
  const cleanNote = sanitizePublicTimebaseText(params.note ?? "", MAX_TIMEBASE_NOTE_LENGTH);
  const now = params.nowIso ?? new Date().toISOString();
  const id = `tb_custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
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
      fpsKey: supported.key as DeliveryRateKey,
      fps: supported.fps,
      fpsNum: supported.num,
      fpsDen: supported.den,
      dropFrameTimecode: dfAllowed ? Boolean(params.snapshot.dropFrameTimecode) : false,
    },
  };
}

export function toggleTimebaseFavorite(
  presets: readonly SequenceTimebasePreset[],
  presetId: string,
): SequenceTimebasePreset[] {
  return presets.map((p) => (p.id === presetId ? { ...p, favorite: !p.favorite } : p));
}

export function deleteTimebasePreset(
  presets: readonly SequenceTimebasePreset[],
  presetId: string,
): { ok: boolean; presets: SequenceTimebasePreset[]; error?: string } {
  const target = presets.find((p) => p.id === presetId);
  if (!target) {
    return { ok: false, presets: [...presets], error: "対象の時間基準が見つかりませんでした。" };
  }
  if (target.builtIn) {
    return { ok: false, presets: [...presets], error: "既定の標準納品基準は削除できません。" };
  }
  return { ok: true, presets: presets.filter((p) => p.id !== presetId) };
}

function getDefaultStorage(): TimebaseStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadTimebasePresets(storage?: TimebaseStorageLike | null): {
  presets: SequenceTimebasePreset[];
  recoveredFromCorruption: boolean;
} {
  const builtIns = cloneBuiltInTimebasePresets();
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return { presets: builtIns, recoveredFromCorruption: false };
  let raw: string | null = null;
  try {
    raw = target.getItem(TIMEBASE_PRESETS_STORAGE_KEY);
  } catch {
    return { presets: builtIns, recoveredFromCorruption: true };
  }
  if (!raw) return { presets: builtIns, recoveredFromCorruption: false };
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
    const mergedBuiltIns = builtIns.map((p) => ({ ...p, favorite: favIds.has(p.id) }));
    const customList: SequenceTimebasePreset[] = [];
    if (Array.isArray(rec.customPresets)) {
      for (const item of rec.customPresets.slice(0, MAX_TIMEBASE_PRESETS)) {
        if (!item || typeof item !== "object") continue;
        const c = item as Record<string, unknown>;
        const name = sanitizePublicTimebaseText(
          typeof c.name === "string" ? c.name : "",
          MAX_TIMEBASE_NAME_LENGTH,
        );
        const supported = resolveSupportedPresetByFraction(c.fpsNum, c.fpsDen);
        if (!name || !supported) continue;
        const dfAllowed = supportsDropFrame({ num: supported.num, den: supported.den });
        customList.push({
          id:
            typeof c.id === "string" && c.id.trim()
              ? c.id
              : `tb_custom_restored_${customList.length}`,
          name,
          note: sanitizePublicTimebaseText(
            typeof c.note === "string" ? c.note : "",
            MAX_TIMEBASE_NOTE_LENGTH,
          ),
          category: sanitizeCategory(c.category),
          builtIn: false,
          favorite: Boolean(c.favorite),
          updatedAt:
            typeof c.updatedAt === "string" && c.updatedAt.trim()
              ? c.updatedAt
              : BUILT_IN_UPDATED_AT,
          fpsKey: supported.key as DeliveryRateKey,
          fps: supported.fps,
          fpsNum: supported.num,
          fpsDen: supported.den,
          dropFrameTimecode: dfAllowed ? Boolean(c.dropFrameTimecode) : false,
        });
      }
    }
    return { presets: [...mergedBuiltIns, ...customList], recoveredFromCorruption: false };
  } catch {
    return { presets: builtIns, recoveredFromCorruption: true };
  }
}

export function saveTimebasePresets(
  presets: readonly SequenceTimebasePreset[],
  storage?: TimebaseStorageLike | null,
): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return false;
  try {
    const favoriteBuiltInIds = presets.filter((p) => p.builtIn && p.favorite).map((p) => p.id);
    const customPresets = presets.filter((p) => !p.builtIn).slice(0, MAX_TIMEBASE_PRESETS);
    target.setItem(
      TIMEBASE_PRESETS_STORAGE_KEY,
      JSON.stringify({ favoriteBuiltInIds, customPresets }),
    );
    return true;
  } catch {
    return false;
  }
}

export function escapeCsvCell(raw: string): string {
  const cleaned = raw.replace(/\r?\n/g, " ");
  const safe = FORMULA_PREFIX_RE.test(cleaned) ? `'${cleaned}` : cleaned;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function exportTimebaseMarkdown(
  snapshot: SequenceTimebaseSnapshot,
  presets: readonly SequenceTimebasePreset[],
): TimebaseExportResult {
  const customPresets = sortTimebasePresets(presets.filter((p) => !p.builtIn));
  const lines: string[] = [
    "# タイムライン時間基準・同期検品仕様書",
    "",
    `- 採用中の納品速度: ${snapshot.displayLabel}（有理数比 ${snapshot.fractionLabel}）`,
    `- タイムコード方式: ${snapshot.dropFrameTimecode ? "DF (;)" : "NDF (:)"}`,
    `- 仕上がり尺: ${snapshot.durationTimecode}（${snapshot.totalFrames} コマ · ${snapshot.exactDurationSec.toFixed(3)}秒）`,
    `- 同期許容（1コマ）: ${snapshot.frameDurationMs.toFixed(2)} ms 未満`,
    `- 撮影速度混在: ${snapshot.mismatchedClipCount} / ${snapshot.clipCount} 件`,
    `- 保存済み独自基準: ${customPresets.length} 件`,
  ];
  if (snapshot.clips.length > 0) {
    lines.push(
      "",
      "## 素材の元の撮影速度一覧",
      "",
      "| 素材名 | 撮影速度 | 整合 |",
      "| --- | --- | --- |",
    );
    for (const clip of snapshot.clips) {
      lines.push(
        `| ${sanitizePublicTimebaseText(clip.clipLabel, MAX_TIMEBASE_NAME_LENGTH) || "無題素材"} | ${sanitizePublicTimebaseText(clip.sourceFpsLabel, 24)} | ${clip.matchesSequenceFps ? "一致" : "混在"} |`,
      );
    }
  }
  if (customPresets.length > 0) {
    lines.push(
      "",
      "## 独自時間基準プリセット",
      "",
      "| 名前 | お気に入り | 納品速度 | 有理数比 | 方式 | メモ |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const p of customPresets) {
      lines.push(
        `| ${sanitizePublicTimebaseText(p.name, MAX_TIMEBASE_NAME_LENGTH)} | ${p.favorite ? "★" : "-"} | ${p.fpsKey} fps | ${p.fpsNum}/${p.fpsDen} | ${p.dropFrameTimecode ? "DF" : "NDF"} | ${sanitizePublicTimebaseText(p.note, MAX_TIMEBASE_NOTE_LENGTH) || "-"} |`,
      );
    }
  }
  return { ok: true, content: lines.join("\n") };
}

export function exportTimebaseCsv(
  snapshot: SequenceTimebaseSnapshot,
  presets: readonly SequenceTimebasePreset[],
): TimebaseExportResult {
  const header = [
    "種別",
    "名前",
    "メモ",
    "分類",
    "納品速度_fps",
    "分子",
    "分母",
    "タイムコード方式",
    "仕上がり尺",
    "総コマ数",
    "混在件数",
  ]
    .map(escapeCsvCell)
    .join(",");

  const rows: string[] = [header];
  rows.push(
    [
      "現行基準",
      "タイムライン採用中",
      "",
      "現在",
      snapshot.fpsKey,
      String(snapshot.fpsNum),
      String(snapshot.fpsDen),
      snapshot.dropFrameTimecode ? "DF" : "NDF",
      snapshot.durationTimecode,
      String(snapshot.totalFrames),
      String(snapshot.mismatchedClipCount),
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  for (const clip of snapshot.clips) {
    rows.push(
      [
        "素材監査",
        sanitizePublicTimebaseText(clip.clipLabel, MAX_TIMEBASE_NAME_LENGTH) || "無題素材",
        clip.matchesSequenceFps ? "納品速度と一致" : "納品速度と混在",
        "素材",
        sanitizePublicTimebaseText(clip.sourceFpsLabel, 24),
        "",
        "",
        "",
        "",
        "",
        clip.matchesSequenceFps ? "0" : "1",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  for (const p of sortTimebasePresets(presets.filter((item) => !item.builtIn))) {
    rows.push(
      [
        "独自基準",
        sanitizePublicTimebaseText(p.name, MAX_TIMEBASE_NAME_LENGTH),
        sanitizePublicTimebaseText(p.note, MAX_TIMEBASE_NOTE_LENGTH),
        p.category,
        p.fpsKey,
        String(p.fpsNum),
        String(p.fpsDen),
        p.dropFrameTimecode ? "DF" : "NDF",
        "",
        "",
        "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return { ok: true, content: `\uFEFF${rows.join("\n")}` };
}

export function exportTimebaseJson(
  presets: readonly SequenceTimebasePreset[],
  nowIso?: string,
): TimebaseExportResult {
  const customPresets = sortTimebasePresets(presets.filter((p) => !p.builtIn));
  if (customPresets.length === 0) {
    return {
      ok: false,
      content: "",
      error: "書き出す独自時間基準がありません。先に現在の基準を保存してください。",
    };
  }
  const payload = {
    schema: TIMEBASE_PACK_SCHEMA,
    version: TIMEBASE_PACK_VERSION,
    exportedAt: nowIso ?? new Date().toISOString(),
    presets: customPresets.map((p) => ({
      name: sanitizePublicTimebaseText(p.name, MAX_TIMEBASE_NAME_LENGTH),
      note: sanitizePublicTimebaseText(p.note, MAX_TIMEBASE_NOTE_LENGTH),
      category: p.category,
      favorite: p.favorite,
      updatedAt: p.updatedAt,
      fpsNum: p.fpsNum,
      fpsDen: p.fpsDen,
      dropFrameTimecode: p.dropFrameTimecode,
    })),
  };
  return { ok: true, content: JSON.stringify(payload, null, 2) };
}

function makeUniqueName(base: string, existingNames: ReadonlySet<string>): string {
  for (let i = 1; i <= 99; i += 1) {
    const suffix = ` (取込${i})`;
    const candidate = `${base.slice(0, Math.max(1, MAX_TIMEBASE_NAME_LENGTH - suffix.length))}${suffix}`;
    if (!existingNames.has(candidate)) return candidate;
  }
  return `${base.slice(0, MAX_TIMEBASE_NAME_LENGTH - 5)} (別名)`;
}

export function importTimebaseJson(
  rawJson: string,
  existingPresets: readonly SequenceTimebasePreset[],
  policy: TimebaseDuplicatePolicy,
  nowIso?: string,
): TimebaseImportResult {
  const fail = (message: string): TimebaseImportResult => ({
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
    return fail("時間基準パックの形式が正しくありません。");
  }
  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== TIMEBASE_PACK_SCHEMA) {
    return fail("時間基準パック以外のデータです。");
  }
  if (pack.version !== TIMEBASE_PACK_VERSION) {
    return fail("未対応のバージョンです。最新の時間基準パックを使用してください。");
  }
  if (!Array.isArray(pack.presets) || pack.presets.length === 0) {
    return fail("取り込める時間基準が含まれていません。");
  }

  const next = existingPresets.map((p) => ({ ...p }));
  const existingNames = new Set(next.map((p) => p.name));
  const now = nowIso ?? new Date().toISOString();

  let addedCount = 0;
  let overwrittenCount = 0;
  let skippedCount = 0;
  let sanitizedCount = 0;

  for (const rawItem of pack.presets.slice(0, MAX_TIMEBASE_PRESETS)) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      skippedCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const rawName = typeof item.name === "string" ? item.name : "";
    const cleanName = sanitizePublicTimebaseText(rawName, MAX_TIMEBASE_NAME_LENGTH);
    const supported = resolveSupportedPresetByFraction(item.fpsNum, item.fpsDen);
    if (!cleanName || !supported) {
      skippedCount += 1;
      sanitizedCount += 1;
      continue;
    }
    if (cleanName !== rawName.trim()) sanitizedCount += 1;
    const rawNote = typeof item.note === "string" ? item.note : "";
    const cleanNote = sanitizePublicTimebaseText(rawNote, MAX_TIMEBASE_NOTE_LENGTH);
    if (cleanNote !== rawNote.trim()) sanitizedCount += 1;

    const dfAllowed = supportsDropFrame({ num: supported.num, den: supported.den });
    const rawDf = Boolean(item.dropFrameTimecode);
    const safeDf = dfAllowed ? rawDf : false;
    if (!dfAllowed && rawDf) sanitizedCount += 1;

    const dupIdx = next.findIndex((p) => p.name === cleanName);
    const data = {
      note: cleanNote,
      category: sanitizeCategory(item.category),
      favorite: Boolean(item.favorite),
      updatedAt: now,
      fpsKey: supported.key as DeliveryRateKey,
      fps: supported.fps,
      fpsNum: supported.num,
      fpsDen: supported.den,
      dropFrameTimecode: safeDf,
    };

    if (dupIdx >= 0) {
      const target = next[dupIdx];
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite" && !target.builtIn) {
        next[dupIdx] = { ...target, ...data };
        overwrittenCount += 1;
        continue;
      }
      const uniqueName = makeUniqueName(cleanName, existingNames);
      existingNames.add(uniqueName);
      next.push({
        id: `tb_import_${Date.now().toString(36)}_${addedCount}_${Math.random().toString(36).slice(2, 5)}`,
        name: uniqueName,
        builtIn: false,
        ...data,
      });
      addedCount += 1;
      continue;
    }

    existingNames.add(cleanName);
    next.push({
      id: `tb_import_${Date.now().toString(36)}_${addedCount}_${Math.random().toString(36).slice(2, 5)}`,
      name: cleanName,
      builtIn: false,
      ...data,
    });
    addedCount += 1;
  }

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount} 件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount} 件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount} 件`);
  if (sanitizedCount > 0) parts.push(`補正/除外 ${sanitizedCount} 件`);

  if (addedCount === 0 && overwrittenCount === 0 && skippedCount > 0) {
    return {
      ok: false,
      presets: next,
      addedCount,
      overwrittenCount,
      skippedCount,
      sanitizedCount,
      message: `取り込める有効な時間基準がありませんでした（${parts.join("・")}）。`,
    };
  }

  return {
    ok: true,
    presets: next,
    addedCount,
    overwrittenCount,
    skippedCount,
    sanitizedCount,
    message: parts.length > 0 ? `取り込み完了: ${parts.join("・")}` : "取り込み完了",
  };
}
