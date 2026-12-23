import type { ParadeDominantCast, VideoScopeAnalysis } from "./scopeMath";

export type VideoScopePresetMode = "quad" | "waveform" | "parade" | "vectorscope";
export type ScopeImportPolicy = "skip" | "overwrite" | "rename";
export type ScopeExportFormat = "markdown" | "csv" | "json";

export interface VideoScopeMonitorSettings {
  mode: VideoScopePresetMode;
  showSafeGuides: boolean;
  showSkinToneLine: boolean;
  gain: number;
}

export interface VideoScopePreset {
  id: string;
  name: string;
  memo: string;
  favorite: boolean;
  builtIn: boolean;
  createdAtIso: string;
  updatedAtIso: string;
  settings: VideoScopeMonitorSettings;
}

export interface VideoScopeSnapshot {
  label: string;
  capturedAtIso: string;
  avgIre: number;
  peakIre: number;
  shadowIre: number;
  highlightClipped: boolean;
  shadowClipped: boolean;
  dominantCast: ParadeDominantCast;
  rAvgIre: number;
  gAvgIre: number;
  bAvgIre: number;
  redBlueBalance: number;
  maxSaturation: number;
  skinToneAlignment: number;
  settings: VideoScopeMonitorSettings;
}

export interface VideoScopeAbDiff {
  avgIreDelta: number;
  peakIreDelta: number;
  shadowIreDelta: number;
  skinAlignmentDelta: number;
  redBlueBalanceDelta: number;
  settingsDiffCount: number;
}

export interface ScopeHistoryState<T> {
  past: T[];
  present: T;
  future: T[];
}

export interface ScopeStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface ScopePresetMutationResult {
  ok: boolean;
  presets: VideoScopePreset[];
  message: string;
  affectedId?: string;
}

export interface ScopeJsonImportResult {
  ok: boolean;
  presets: VideoScopePreset[];
  added: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  warnings: string[];
  message: string;
}

export const VIDEO_SCOPES_PRESETS_STORAGE_KEY = "shitateya.videoScopes.presets.v1";
export const MAX_SCOPE_HISTORY = 50;
export const MAX_SCOPE_NAME_LEN = 40;
export const MAX_SCOPE_MEMO_LEN = 120;
export const SCOPE_PACK_SCHEMA = "shitateya.video-scopes-pack";
export const SCOPE_PACK_VERSION = 1;
export const SCOPE_GAIN_MIN = 0.5;
export const SCOPE_GAIN_MAX = 3.0;

export const SCOPE_MODE_LABELS: Record<VideoScopePresetMode, string> = {
  quad: "4-Up",
  waveform: "Waveform",
  parade: "Parade",
  vectorscope: "Vectorscope",
};

const CAST_LABELS: Record<ParadeDominantCast, string> = {
  neutral: "中立",
  red: "赤寄り",
  green: "緑寄り",
  blue: "青寄り",
  yellow: "黄寄り",
  cyan: "シアン寄り",
  magenta: "マゼンタ寄り",
};

export const DEFAULT_SCOPE_SETTINGS: VideoScopeMonitorSettings = {
  mode: "quad",
  showSafeGuides: true,
  showSkinToneLine: true,
  gain: 1.5,
};

const BUILT_IN_TIMESTAMP = "2026-01-01T00:00:00.000Z";

export const BUILT_IN_SCOPE_PRESETS: readonly VideoScopePreset[] = [
  {
    id: "builtin-broadcast-qc",
    name: "放送納品検品",
    memo: "4面同時監視と安全域・肌色基準線で標準検品",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TIMESTAMP,
    updatedAtIso: BUILT_IN_TIMESTAMP,
    settings: { mode: "quad", showSafeGuides: true, showSkinToneLine: true, gain: 1.5 },
  },
  {
    id: "builtin-skin-check",
    name: "人物肌確認",
    memo: "I-Line 123° 基準線で人物の肌色方向を集中確認",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TIMESTAMP,
    updatedAtIso: BUILT_IN_TIMESTAMP,
    settings: { mode: "vectorscope", showSafeGuides: true, showSkinToneLine: true, gain: 1.8 },
  },
  {
    id: "builtin-streaming-finish",
    name: "配信仕上げ",
    memo: "RGBパレードで三原色バランスと色被りを調整",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TIMESTAMP,
    updatedAtIso: BUILT_IN_TIMESTAMP,
    settings: { mode: "parade", showSafeGuides: true, showSkinToneLine: false, gain: 1.5 },
  },
  {
    id: "builtin-shadow-detail",
    name: "暗部階調確認",
    memo: "高ゲイン波形で黒つぶれと暗部ノイズを精査",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TIMESTAMP,
    updatedAtIso: BUILT_IN_TIMESTAMP,
    settings: { mode: "waveform", showSafeGuides: true, showSkinToneLine: false, gain: 2.2 },
  },
];

const BUILT_IN_NAME_SET = new Set(BUILT_IN_SCOPE_PRESETS.map((p) => p.name.toLowerCase()));
const INTERNAL_ID_OR_PATH_PATTERN =
  /\b(?:wb|cut|track|clip|proj|preset|node|asset)_[a-zA-Z0-9_-]+|\/home\/[^\s"'`]+|\/Users\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+|file:\/\/[^\s"'`]+/g;

function getDefaultStorage(): ScopeStorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      const storage = (globalThis as { localStorage?: ScopeStorageLike }).localStorage;
      return storage ?? null;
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

export function sanitizeScopeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw)
    .replace(INTERNAL_ID_OR_PATH_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function hasScopeInternalLeak(text: string): boolean {
  INTERNAL_ID_OR_PATH_PATTERN.lastIndex = 0;
  return INTERNAL_ID_OR_PATH_PATTERN.test(text);
}

export function sanitizeScopeSettings(
  raw: unknown,
  fallback: VideoScopeMonitorSettings = DEFAULT_SCOPE_SETTINGS,
): VideoScopeMonitorSettings {
  if (!raw || typeof raw !== "object") {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  const mode: VideoScopePresetMode =
    obj.mode === "quad" ||
    obj.mode === "waveform" ||
    obj.mode === "parade" ||
    obj.mode === "vectorscope"
      ? obj.mode
      : fallback.mode;
  const showSafeGuides =
    typeof obj.showSafeGuides === "boolean" ? obj.showSafeGuides : fallback.showSafeGuides;
  const showSkinToneLine =
    typeof obj.showSkinToneLine === "boolean" ? obj.showSkinToneLine : fallback.showSkinToneLine;
  const gain = Number(
    clampFinite(obj.gain, SCOPE_GAIN_MIN, SCOPE_GAIN_MAX, fallback.gain).toFixed(1),
  );
  return { mode, showSafeGuides, showSkinToneLine, gain };
}

export function isScopeSettingsEqual(
  a: VideoScopeMonitorSettings,
  b: VideoScopeMonitorSettings,
): boolean {
  return (
    a.mode === b.mode &&
    a.showSafeGuides === b.showSafeGuides &&
    a.showSkinToneLine === b.showSkinToneLine &&
    Math.abs(a.gain - b.gain) < 0.01
  );
}

export function formatScopeSettingsSummary(settings: VideoScopeMonitorSettings): string {
  const guides = [
    settings.showSafeGuides ? "安全域" : null,
    settings.showSkinToneLine ? "I-Line" : null,
  ]
    .filter(Boolean)
    .join("・");
  return `${SCOPE_MODE_LABELS[settings.mode]} · ${settings.gain.toFixed(1)}x${guides ? ` · ${guides}` : ""}`;
}

export function createInitialScopePresets(): VideoScopePreset[] {
  return BUILT_IN_SCOPE_PRESETS.map((p) => ({
    ...p,
    settings: { ...p.settings },
  }));
}

function makeCustomScopePresetId(name: string, idx: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 16);
  return `scope-${slug || "item"}-${Date.now().toString(36)}-${idx}`;
}

export function loadScopePresets(storage?: ScopeStorageLike | null): VideoScopePreset[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  const base = createInitialScopePresets();
  if (!store) return base;
  try {
    const raw = store.getItem(VIDEO_SCOPES_PRESETS_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return base;
    const data = parsed as { custom?: unknown; favoriteIds?: unknown };
    const favSet = new Set<string>(
      Array.isArray(data.favoriteIds)
        ? data.favoriteIds.filter((id): id is string => typeof id === "string")
        : [],
    );
    const mergedBuiltIns = base.map((p) => ({ ...p, favorite: favSet.has(p.id) }));
    const customList: VideoScopePreset[] = [];
    const seen = new Set(BUILT_IN_NAME_SET);
    if (Array.isArray(data.custom)) {
      data.custom.forEach((item, idx) => {
        if (!item || typeof item !== "object") return;
        const rec = item as Record<string, unknown>;
        const name = sanitizeScopeText(rec.name, MAX_SCOPE_NAME_LEN);
        if (!name || seen.has(name.toLowerCase())) return;
        seen.add(name.toLowerCase());
        const safeId =
          typeof rec.id === "string" && rec.id.startsWith("scope-")
            ? rec.id
            : makeCustomScopePresetId(name, idx);
        const createdAtIso =
          typeof rec.createdAtIso === "string" ? rec.createdAtIso : new Date().toISOString();
        customList.push({
          id: safeId,
          name,
          memo: sanitizeScopeText(rec.memo, MAX_SCOPE_MEMO_LEN),
          favorite: Boolean(rec.favorite) || favSet.has(safeId),
          builtIn: false,
          createdAtIso,
          updatedAtIso: typeof rec.updatedAtIso === "string" ? rec.updatedAtIso : createdAtIso,
          settings: sanitizeScopeSettings(rec.settings),
        });
      });
    }
    return [...customList, ...mergedBuiltIns];
  } catch {
    return base;
  }
}

export function saveScopePresets(
  presets: readonly VideoScopePreset[],
  storage?: ScopeStorageLike | null,
): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const custom = presets.filter((p) => !p.builtIn);
    const favoriteIds = presets.filter((p) => p.favorite).map((p) => p.id);
    store.setItem(
      VIDEO_SCOPES_PRESETS_STORAGE_KEY,
      JSON.stringify({ version: 1, custom, favoriteIds }),
    );
    return true;
  } catch {
    return false;
  }
}

export function addScopePreset(
  presets: readonly VideoScopePreset[],
  input: { name: string; memo: string; settings: VideoScopeMonitorSettings },
): ScopePresetMutationResult {
  const name = sanitizeScopeText(input.name, MAX_SCOPE_NAME_LEN);
  if (!name) {
    return { ok: false, presets: [...presets], message: "監視基準名を入力してください。" };
  }
  if (BUILT_IN_NAME_SET.has(name.toLowerCase())) {
    return {
      ok: false,
      presets: [...presets],
      message: `「${name}」は既定の監視基準名のため上書きできません。`,
    };
  }
  const memo = sanitizeScopeText(input.memo, MAX_SCOPE_MEMO_LEN);
  const settings = sanitizeScopeSettings(input.settings);
  const nowIso = new Date().toISOString();
  const idx = presets.findIndex((p) => !p.builtIn && p.name.toLowerCase() === name.toLowerCase());
  if (idx >= 0) {
    const existing = presets[idx];
    return {
      ok: true,
      presets: presets.map((p, i) =>
        i === idx ? { ...existing, name, memo, settings, updatedAtIso: nowIso } : p,
      ),
      affectedId: existing.id,
      message: `「${name}」を更新しました。`,
    };
  }
  const created: VideoScopePreset = {
    id: makeCustomScopePresetId(name, presets.length + 1),
    name,
    memo,
    favorite: false,
    builtIn: false,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
    settings,
  };
  return {
    ok: true,
    presets: [created, ...presets],
    affectedId: created.id,
    message: `「${name}」を保存しました。`,
  };
}

export function toggleFavoriteScopePreset(
  presets: readonly VideoScopePreset[],
  id: string,
): ScopePresetMutationResult {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, presets: [...presets], message: "対象の監視基準が見つかりません。" };
  }
  const nextFav = !target.favorite;
  return {
    ok: true,
    presets: presets.map((p) => (p.id === id ? { ...p, favorite: nextFav } : p)),
    affectedId: id,
    message: nextFav
      ? `「${target.name}」を★先頭固定しました。`
      : `「${target.name}」の★固定を解除しました。`,
  };
}

export function deleteScopePreset(
  presets: readonly VideoScopePreset[],
  id: string,
): ScopePresetMutationResult {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, presets: [...presets], message: "対象の監視基準が見つかりません。" };
  }
  if (target.builtIn) {
    return {
      ok: false,
      presets: [...presets],
      message: `既定「${target.name}」は保護されているため削除できません。`,
    };
  }
  return {
    ok: true,
    presets: presets.filter((p) => p.id !== id),
    affectedId: id,
    message: `「${target.name}」を削除しました。`,
  };
}

export function filterAndSortScopePresets(
  presets: readonly VideoScopePreset[],
  query: string,
): VideoScopePreset[] {
  const q = sanitizeScopeText(query, MAX_SCOPE_NAME_LEN).toLowerCase();
  const filtered = q
    ? presets.filter((p) => p.name.toLowerCase().includes(q) || p.memo.toLowerCase().includes(q))
    : [...presets];
  return [...filtered].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? 1 : -1;
    return 0;
  });
}

export function captureScopeSnapshot(
  label: string,
  analysis: VideoScopeAnalysis,
  settings: VideoScopeMonitorSettings,
): VideoScopeSnapshot {
  return {
    label: sanitizeScopeText(label, 16) || "スナップショット",
    capturedAtIso: new Date().toISOString(),
    avgIre: Number(clampFinite(analysis.waveform.avgIre, 0, 100, 0).toFixed(1)),
    peakIre: Number(clampFinite(analysis.waveform.maxIre, 0, 100, 0).toFixed(1)),
    shadowIre: Number(clampFinite(analysis.waveform.minIre, 0, 100, 0).toFixed(1)),
    highlightClipped: Boolean(analysis.waveform.highlightClipped),
    shadowClipped: Boolean(analysis.waveform.shadowClipped),
    dominantCast: analysis.parade.dominantCast,
    rAvgIre: Number(clampFinite(analysis.parade.r.avgIre, 0, 100, 0).toFixed(1)),
    gAvgIre: Number(clampFinite(analysis.parade.g.avgIre, 0, 100, 0).toFixed(1)),
    bAvgIre: Number(clampFinite(analysis.parade.b.avgIre, 0, 100, 0).toFixed(1)),
    redBlueBalance: Number(clampFinite(analysis.parade.redBlueBalance, -100, 100, 0).toFixed(1)),
    maxSaturation: Number(clampFinite(analysis.vectorscope.maxSaturation, 0, 200, 0).toFixed(1)),
    skinToneAlignment: Number(
      clampFinite(analysis.vectorscope.skinToneAlignment, 0, 100, 0).toFixed(0),
    ),
    settings: sanitizeScopeSettings(settings),
  };
}

export function computeScopeAbDiff(
  a: VideoScopeSnapshot | null,
  b: VideoScopeSnapshot | null,
): VideoScopeAbDiff | null {
  if (!a || !b) return null;
  const settingsDiffCount =
    (a.settings.mode !== b.settings.mode ? 1 : 0) +
    (a.settings.showSafeGuides !== b.settings.showSafeGuides ? 1 : 0) +
    (a.settings.showSkinToneLine !== b.settings.showSkinToneLine ? 1 : 0) +
    (Math.abs(a.settings.gain - b.settings.gain) >= 0.01 ? 1 : 0);
  return {
    avgIreDelta: Number((b.avgIre - a.avgIre).toFixed(1)),
    peakIreDelta: Number((b.peakIre - a.peakIre).toFixed(1)),
    shadowIreDelta: Number((b.shadowIre - a.shadowIre).toFixed(1)),
    skinAlignmentDelta: Number((b.skinToneAlignment - a.skinToneAlignment).toFixed(0)),
    redBlueBalanceDelta: Number((b.redBlueBalance - a.redBlueBalance).toFixed(1)),
    settingsDiffCount,
  };
}

export function createScopeHistory<T>(initial: T): ScopeHistoryState<T> {
  return { past: [], present: initial, future: [] };
}

export function pushScopeHistory(
  history: ScopeHistoryState<VideoScopeMonitorSettings>,
  next: VideoScopeMonitorSettings,
  maxSteps: number = MAX_SCOPE_HISTORY,
): ScopeHistoryState<VideoScopeMonitorSettings> {
  const safeNext = sanitizeScopeSettings(next, history.present);
  if (isScopeSettingsEqual(history.present, safeNext)) return history;
  const limit = Math.max(1, Math.floor(clampFinite(maxSteps, 1, 200, MAX_SCOPE_HISTORY)));
  const past = [...history.past, { ...history.present }];
  const trimmed = past.length > limit ? past.slice(past.length - limit) : past;
  return { past: trimmed, present: safeNext, future: [] };
}

export function undoScopeHistory<T>(history: ScopeHistoryState<T>): ScopeHistoryState<T> {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
  };
}

export function redoScopeHistory<T>(history: ScopeHistoryState<T>): ScopeHistoryState<T> {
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

export interface ScopeExportPayloadInput {
  analysis: VideoScopeAnalysis;
  settings: VideoScopeMonitorSettings;
  presets: readonly VideoScopePreset[];
  snapshotA?: VideoScopeSnapshot | null;
  snapshotB?: VideoScopeSnapshot | null;
}

export function buildScopeMarkdownReport(input: ScopeExportPayloadInput): string {
  const s = sanitizeScopeSettings(input.settings);
  const { waveform, parade, vectorscope } = input.analysis;
  const lines: string[] = [
    "# 映像計器 検品レポート",
    "",
    `- 監視設定: ${formatScopeSettingsSummary(s)}`,
    `- 平均輝度: ${clampFinite(waveform.avgIre, 0, 100, 0).toFixed(1)} IRE / ピーク: ${clampFinite(waveform.maxIre, 0, 100, 0).toFixed(1)} IRE / シャドウ: ${clampFinite(waveform.minIre, 0, 100, 0).toFixed(1)} IRE`,
    `- クリップ状態: ${waveform.highlightClipped ? "白飛びあり" : "白飛びなし"} / ${waveform.shadowClipped ? "黒つぶれあり" : "黒つぶれなし"}`,
    `- RGB平均: R ${clampFinite(parade.r.avgIre, 0, 100, 0).toFixed(1)} / G ${clampFinite(parade.g.avgIre, 0, 100, 0).toFixed(1)} / B ${clampFinite(parade.b.avgIre, 0, 100, 0).toFixed(1)}（${CAST_LABELS[parade.dominantCast]} / R-B ${clampFinite(parade.redBlueBalance, -100, 100, 0).toFixed(1)} IRE）`,
    `- 最大彩度: ${clampFinite(vectorscope.maxSaturation, 0, 200, 0).toFixed(0)}% / 肌色一致度: ${clampFinite(vectorscope.skinToneAlignment, 0, 100, 0).toFixed(0)}%`,
  ];

  const diff = computeScopeAbDiff(input.snapshotA ?? null, input.snapshotB ?? null);
  if (diff) {
    lines.push(
      `- 2案比較 (A→B): 平均輝度差 ${diff.avgIreDelta >= 0 ? "+" : ""}${diff.avgIreDelta.toFixed(1)} IRE / ピーク差 ${diff.peakIreDelta >= 0 ? "+" : ""}${diff.peakIreDelta.toFixed(1)} IRE / 肌色一致度差 ${diff.skinAlignmentDelta >= 0 ? "+" : ""}${diff.skinAlignmentDelta}%`,
    );
  }

  const custom = input.presets.filter((p) => !p.builtIn);
  if (custom.length > 0) {
    lines.push("", "## 独自監視基準", "");
    for (const p of custom) {
      lines.push(
        `- ${p.favorite ? "★ " : ""}${p.name}（${formatScopeSettingsSummary(p.settings)}）${p.memo ? ` — ${p.memo}` : ""}`,
      );
    }
  }
  return lines.join("\n").replace(INTERNAL_ID_OR_PATH_PATTERN, "");
}

export function buildScopeCsvReport(input: ScopeExportPayloadInput): string {
  const { waveform, parade, vectorscope } = input.analysis;
  const rows: string[] = [
    ["種別", "項目", "数値", "補助情報"].map(escapeCsvCell).join(","),
    ["波形", "平均輝度", clampFinite(waveform.avgIre, 0, 100, 0).toFixed(1), "IRE"]
      .map(escapeCsvCell)
      .join(","),
    [
      "波形",
      "ピーク輝度",
      clampFinite(waveform.maxIre, 0, 100, 0).toFixed(1),
      waveform.highlightClipped ? "白飛び警告" : "正常",
    ]
      .map(escapeCsvCell)
      .join(","),
    [
      "波形",
      "シャドウ輝度",
      clampFinite(waveform.minIre, 0, 100, 0).toFixed(1),
      waveform.shadowClipped ? "黒つぶれ警告" : "正常",
    ]
      .map(escapeCsvCell)
      .join(","),
    [
      "パレード",
      "R-B差",
      clampFinite(parade.redBlueBalance, -100, 100, 0).toFixed(1),
      CAST_LABELS[parade.dominantCast],
    ]
      .map(escapeCsvCell)
      .join(","),
    ["ベクトル", "最大彩度", clampFinite(vectorscope.maxSaturation, 0, 200, 0).toFixed(1), "%"]
      .map(escapeCsvCell)
      .join(","),
    [
      "ベクトル",
      "肌色一致度",
      clampFinite(vectorscope.skinToneAlignment, 0, 100, 0).toFixed(0),
      "%",
    ]
      .map(escapeCsvCell)
      .join(","),
  ];
  for (const p of input.presets.filter((x) => !x.builtIn)) {
    rows.push(
      [
        "独自基準",
        p.name,
        p.settings.gain.toFixed(1),
        p.memo || formatScopeSettingsSummary(p.settings),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\r\n")}`;
}

export function buildScopeJsonPack(input: ScopeExportPayloadInput): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const s = sanitizeScopeSettings(input.settings);
  const custom = input.presets
    .filter((p) => !p.builtIn)
    .map((p) => ({
      name: sanitizeScopeText(p.name, MAX_SCOPE_NAME_LEN),
      memo: sanitizeScopeText(p.memo, MAX_SCOPE_MEMO_LEN),
      favorite: Boolean(p.favorite),
      settings: sanitizeScopeSettings(p.settings),
    }));
  const payload = {
    schema: SCOPE_PACK_SCHEMA,
    version: SCOPE_PACK_VERSION,
    exportedAtIso: new Date().toISOString(),
    currentSettings: s,
    telemetry: {
      avgIre: Number(clampFinite(input.analysis.waveform.avgIre, 0, 100, 0).toFixed(1)),
      peakIre: Number(clampFinite(input.analysis.waveform.maxIre, 0, 100, 0).toFixed(1)),
      shadowIre: Number(clampFinite(input.analysis.waveform.minIre, 0, 100, 0).toFixed(1)),
      redBlueBalance: Number(
        clampFinite(input.analysis.parade.redBlueBalance, -100, 100, 0).toFixed(1),
      ),
      maxSaturation: Number(
        clampFinite(input.analysis.vectorscope.maxSaturation, 0, 200, 0).toFixed(1),
      ),
      skinToneAlignment: Number(
        clampFinite(input.analysis.vectorscope.skinToneAlignment, 0, 100, 0).toFixed(0),
      ),
    },
    presets: custom,
  };
  return {
    json: JSON.stringify(payload, null, 2),
    customCount: custom.length,
    warning:
      custom.length === 0
        ? "独自監視基準が 0 件のため、計測サマリと現在の監視設定のみ書き出しました。"
        : null,
  };
}

function makeUniqueRenameName(baseName: string, taken: Set<string>): string {
  const trimmed = baseName.slice(0, MAX_SCOPE_NAME_LEN - 4).trim() || "監視基準";
  for (let n = 2; n < 1000; n++) {
    const candidate = `${trimmed} (${n})`.slice(0, MAX_SCOPE_NAME_LEN);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${trimmed} 新規`.slice(0, MAX_SCOPE_NAME_LEN);
}

export function importScopeJsonPack(
  rawJson: string,
  existingPresets: readonly VideoScopePreset[],
  policy: ScopeImportPolicy,
): ScopeJsonImportResult {
  const warnings: string[] = [];
  if (!rawJson?.trim()) {
    return {
      ok: false,
      presets: [...existingPresets],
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
      presets: [...existingPresets],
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
      presets: [...existingPresets],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "共有パックの形式が正しくありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== SCOPE_PACK_SCHEMA || obj.version !== SCOPE_PACK_VERSION) {
    return {
      ok: false,
      presets: [...existingPresets],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "未対応の共有パック形式またはバージョンです。",
    };
  }
  if (!Array.isArray(obj.presets)) {
    return {
      ok: false,
      presets: [...existingPresets],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "共有パックに監視基準一覧が含まれていません。",
    };
  }

  let next = [...existingPresets];
  const taken = new Set(next.map((p) => p.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  const nowIso = new Date().toISOString();

  obj.presets.forEach((rawItem, idx) => {
    if (!rawItem || typeof rawItem !== "object") {
      skipped += 1;
      warnings.push(`${idx + 1}件目の不正データを除外しました。`);
      return;
    }
    const rec = rawItem as Record<string, unknown>;
    const rawName = sanitizeScopeText(rec.name, MAX_SCOPE_NAME_LEN);
    if (!rawName) {
      skipped += 1;
      warnings.push(`${idx + 1}件目は名前が空のため除外しました。`);
      return;
    }
    const memo = sanitizeScopeText(rec.memo, MAX_SCOPE_MEMO_LEN);
    const settings = sanitizeScopeSettings(rec.settings);
    const favorite = Boolean(rec.favorite);

    if (BUILT_IN_NAME_SET.has(rawName.toLowerCase())) {
      if (policy === "rename") {
        const finalName = makeUniqueRenameName(rawName, taken);
        taken.add(finalName.toLowerCase());
        next = [
          {
            id: makeCustomScopePresetId(finalName, idx),
            name: finalName,
            memo,
            favorite,
            builtIn: false,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
            settings,
          },
          ...next,
        ];
        renamed += 1;
        warnings.push(`既定名「${rawName}」と重複したため「${finalName}」で保存しました。`);
      } else {
        skipped += 1;
        warnings.push(`既定「${rawName}」は保護されているためスキップしました。`);
      }
      return;
    }

    const existingIdx = next.findIndex(
      (p) => !p.builtIn && p.name.toLowerCase() === rawName.toLowerCase(),
    );
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
      } else if (policy === "overwrite") {
        const existing = next[existingIdx];
        next = next.map((p, i) =>
          i === existingIdx ? { ...existing, memo, favorite, settings, updatedAtIso: nowIso } : p,
        );
        overwritten += 1;
      } else {
        const finalName = makeUniqueRenameName(rawName, taken);
        taken.add(finalName.toLowerCase());
        next = [
          {
            id: makeCustomScopePresetId(finalName, idx),
            name: finalName,
            memo,
            favorite,
            builtIn: false,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
            settings,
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
        id: makeCustomScopePresetId(rawName, idx),
        name: rawName,
        memo,
        favorite,
        builtIn: false,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
        settings,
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
    presets: next,
    added,
    overwritten,
    renamed,
    skipped,
    warnings,
    message: `JSON 取り込み完了：${parts.length > 0 ? parts.join(" / ") : "変更なし"}。`,
  };
}
