import type { Spectrum31BandPoint, StereoPhaseCorrelationResult } from "./audioSpectrumPhaseEngine";

export type SpectrumDisplayMode = "bars" | "curve";
export type SpectrumFocusBand = "all" | "low" | "low_mid" | "voice" | "high";
export type SpectrumPeakPolicy = "standard" | "slow" | "hold";
export type SpectrumImportPolicy = "skip" | "overwrite" | "rename";
export type SpectrumExportFormat = "markdown" | "csv" | "json";

export interface SpectrumMonitorSettings {
  displayMode: SpectrumDisplayMode;
  focusBand: SpectrumFocusBand;
  phaseWarnThreshold: number;
  peakPolicy: SpectrumPeakPolicy;
}

export interface SpectrumPreset {
  id: string;
  name: string;
  memo: string;
  favorite: boolean;
  builtIn: boolean;
  createdAtIso: string;
  updatedAtIso: string;
  settings: SpectrumMonitorSettings;
}

export interface SpectrumSnapshotBand {
  centerHz: number;
  label: string;
  levelDb: number;
}

export interface SpectrumSnapshot {
  label: string;
  capturedAtIso: string;
  bands: SpectrumSnapshotBand[];
  dominantHz: number | null;
  dominantDb: number | null;
  correlation: number;
  balanceLR: number;
  midEnergyDb: number;
  sideEnergyDb: number;
  monoStatus: string;
  settings: SpectrumMonitorSettings;
}

export interface SpectrumAbDiff {
  dominantDbDelta: number | null;
  correlationDelta: number;
  changedBandCount: number;
  maxBandAbsDeltaDb: number;
  settingsDiffCount: number;
}

export interface SpectrumHistoryState<T> {
  past: T[];
  present: T;
  future: T[];
}

export interface SpectrumStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface SpectrumPresetMutationResult {
  ok: boolean;
  presets: SpectrumPreset[];
  message: string;
  affectedId?: string;
}

export interface SpectrumJsonImportResult {
  ok: boolean;
  presets: SpectrumPreset[];
  added: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  warnings: string[];
  message: string;
}

export const SPECTRUM_PRESETS_STORAGE_KEY = "shitateya.audioSpectrum.presets.v1";
export const MAX_SPECTRUM_HISTORY = 50;
export const MAX_SPECTRUM_NAME_LEN = 40;
export const MAX_SPECTRUM_MEMO_LEN = 120;
export const SPECTRUM_PACK_SCHEMA = "shitateya.audio-spectrum-pack";
export const SPECTRUM_PACK_VERSION = 1;
export const SPECTRUM_PHASE_WARN_MIN = 0;
export const SPECTRUM_PHASE_WARN_MAX = 0.9;

export const FOCUS_BAND_META: Record<
  SpectrumFocusBand,
  { label: string; shortLabel: string; minHz: number; maxHz: number }
> = {
  all: { label: "全帯域（20Hz〜20kHz）", shortLabel: "全帯域", minHz: 20, maxHz: 20_000 },
  low: { label: "低域（20Hz〜120Hz）", shortLabel: "低域", minHz: 20, maxHz: 120 },
  low_mid: { label: "中低域（120Hz〜500Hz）", shortLabel: "中低域", minHz: 120, maxHz: 500 },
  voice: { label: "声域（500Hz〜4kHz）", shortLabel: "声域", minHz: 500, maxHz: 4_000 },
  high: { label: "高域（4kHz〜20kHz）", shortLabel: "高域", minHz: 4_000, maxHz: 20_000 },
};

export const PEAK_POLICY_META: Record<
  SpectrumPeakPolicy,
  { label: string; decayDbPerSec: number }
> = {
  standard: { label: "標準減衰", decayDbPerSec: 14 },
  slow: { label: "長め保持", decayDbPerSec: 5 },
  hold: { label: "固定", decayDbPerSec: 0 },
};

export const DEFAULT_SPECTRUM_SETTINGS: SpectrumMonitorSettings = {
  displayMode: "bars",
  focusBand: "all",
  phaseWarnThreshold: 0.35,
  peakPolicy: "standard",
};

const BUILT_IN_TIMESTAMP = "2026-01-01T00:00:00.000Z";

export const BUILT_IN_SPECTRUM_PRESETS: readonly SpectrumPreset[] = [
  {
    id: "builtin-narration",
    name: "ナレーション確認",
    memo: "声の明瞭度とモノラル互換性を優先確認",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TIMESTAMP,
    updatedAtIso: BUILT_IN_TIMESTAMP,
    settings: {
      displayMode: "curve",
      focusBand: "voice",
      phaseWarnThreshold: 0.5,
      peakPolicy: "slow",
    },
  },
  {
    id: "builtin-broadcast",
    name: "放送納品検品",
    memo: "全帯域のピークと逆相リスクを厳格監視",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TIMESTAMP,
    updatedAtIso: BUILT_IN_TIMESTAMP,
    settings: {
      displayMode: "bars",
      focusBand: "all",
      phaseWarnThreshold: 0.35,
      peakPolicy: "hold",
    },
  },
  {
    id: "builtin-streaming-music",
    name: "配信音楽仕上げ",
    memo: "ステレオ広がりを活かしながら連続曲線で確認",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TIMESTAMP,
    updatedAtIso: BUILT_IN_TIMESTAMP,
    settings: {
      displayMode: "curve",
      focusBand: "all",
      phaseWarnThreshold: 0.25,
      peakPolicy: "standard",
    },
  },
  {
    id: "builtin-low-end",
    name: "低域バランス確認",
    memo: "20Hz〜120Hz のこもりと位相偏りを監視",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TIMESTAMP,
    updatedAtIso: BUILT_IN_TIMESTAMP,
    settings: {
      displayMode: "bars",
      focusBand: "low",
      phaseWarnThreshold: 0.6,
      peakPolicy: "slow",
    },
  },
];

const BUILT_IN_NAME_SET = new Set(BUILT_IN_SPECTRUM_PRESETS.map((p) => p.name.toLowerCase()));
const INTERNAL_ID_OR_PATH_PATTERN =
  /\b(?:wb|cut|track|clip|proj|preset|node|asset)_[a-zA-Z0-9_-]+|\/home\/[^\s"'`]+|\/Users\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+|file:\/\/[^\s"'`]+/g;

function getDefaultStorage(): SpectrumStorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      const storage = (globalThis as { localStorage?: SpectrumStorageLike }).localStorage;
      return storage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function clampFiniteNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 31) || code === 127) {
      out += " ";
    } else {
      out += raw[i];
    }
  }
  return out;
}

export function sanitizeSpectrumText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = stripControlChars(raw)
    .replace(INTERNAL_ID_OR_PATH_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, maxLen);
}

export function hasInternalLeak(text: string): boolean {
  INTERNAL_ID_OR_PATH_PATTERN.lastIndex = 0;
  return INTERNAL_ID_OR_PATH_PATTERN.test(text);
}

export function sanitizeSpectrumSettings(
  raw: unknown,
  fallback: SpectrumMonitorSettings = DEFAULT_SPECTRUM_SETTINGS,
): SpectrumMonitorSettings {
  if (!raw || typeof raw !== "object") {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  const displayMode: SpectrumDisplayMode =
    obj.displayMode === "bars" || obj.displayMode === "curve"
      ? obj.displayMode
      : fallback.displayMode;
  const focusBand: SpectrumFocusBand =
    obj.focusBand === "all" ||
    obj.focusBand === "low" ||
    obj.focusBand === "low_mid" ||
    obj.focusBand === "voice" ||
    obj.focusBand === "high"
      ? obj.focusBand
      : fallback.focusBand;
  const peakPolicy: SpectrumPeakPolicy =
    obj.peakPolicy === "standard" || obj.peakPolicy === "slow" || obj.peakPolicy === "hold"
      ? obj.peakPolicy
      : fallback.peakPolicy;
  const phaseWarnThreshold = Number(
    clampFiniteNumber(
      obj.phaseWarnThreshold,
      SPECTRUM_PHASE_WARN_MIN,
      SPECTRUM_PHASE_WARN_MAX,
      fallback.phaseWarnThreshold,
    ).toFixed(2),
  );
  return {
    displayMode,
    focusBand,
    phaseWarnThreshold,
    peakPolicy,
  };
}

export function isSpectrumSettingsEqual(
  a: SpectrumMonitorSettings,
  b: SpectrumMonitorSettings,
): boolean {
  return (
    a.displayMode === b.displayMode &&
    a.focusBand === b.focusBand &&
    a.peakPolicy === b.peakPolicy &&
    Math.abs(a.phaseWarnThreshold - b.phaseWarnThreshold) < 0.001
  );
}

export function formatSpectrumSettingsSummary(settings: SpectrumMonitorSettings): string {
  const modeLabel = settings.displayMode === "bars" ? "バー" : "曲線";
  const bandLabel = FOCUS_BAND_META[settings.focusBand].shortLabel;
  const peakLabel = PEAK_POLICY_META[settings.peakPolicy].label;
  return `${modeLabel} · ${bandLabel} · 警告${settings.phaseWarnThreshold.toFixed(2)} · ${peakLabel}`;
}

export function isBuiltInPresetName(name: string): boolean {
  return BUILT_IN_NAME_SET.has(name.trim().toLowerCase());
}

export function createInitialSpectrumPresets(): SpectrumPreset[] {
  return BUILT_IN_SPECTRUM_PRESETS.map((p) => ({
    ...p,
    settings: { ...p.settings },
  }));
}

function makeCustomPresetId(name: string, indexHint: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 16);
  return `spec-${slug || "item"}-${Date.now().toString(36)}-${indexHint}`;
}

export function loadSpectrumPresets(storage?: SpectrumStorageLike | null): SpectrumPreset[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  const base = createInitialSpectrumPresets();
  if (!store) return base;
  try {
    const raw = store.getItem(SPECTRUM_PRESETS_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return base;
    const data = parsed as { custom?: unknown; favoriteIds?: unknown };
    const favoriteSet = new Set<string>(
      Array.isArray(data.favoriteIds)
        ? data.favoriteIds.filter((id): id is string => typeof id === "string")
        : [],
    );
    const mergedBuiltIns = base.map((p) => ({
      ...p,
      favorite: favoriteSet.has(p.id),
    }));
    const customList: SpectrumPreset[] = [];
    const seenNames = new Set(BUILT_IN_NAME_SET);
    if (Array.isArray(data.custom)) {
      data.custom.forEach((item, idx) => {
        if (!item || typeof item !== "object") return;
        const rec = item as Record<string, unknown>;
        const name = sanitizeSpectrumText(rec.name, MAX_SPECTRUM_NAME_LEN);
        if (!name || seenNames.has(name.toLowerCase())) return;
        seenNames.add(name.toLowerCase());
        const memo = sanitizeSpectrumText(rec.memo, MAX_SPECTRUM_MEMO_LEN);
        const createdAtIso =
          typeof rec.createdAtIso === "string" ? rec.createdAtIso : new Date().toISOString();
        const updatedAtIso = typeof rec.updatedAtIso === "string" ? rec.updatedAtIso : createdAtIso;
        const safeId =
          typeof rec.id === "string" && rec.id.startsWith("spec-")
            ? rec.id
            : makeCustomPresetId(name, idx);
        customList.push({
          id: safeId,
          name,
          memo,
          favorite: Boolean(rec.favorite) || favoriteSet.has(safeId),
          builtIn: false,
          createdAtIso,
          updatedAtIso,
          settings: sanitizeSpectrumSettings(rec.settings),
        });
      });
    }
    return [...customList, ...mergedBuiltIns];
  } catch {
    return base;
  }
}

export function saveSpectrumPresets(
  presets: readonly SpectrumPreset[],
  storage?: SpectrumStorageLike | null,
): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const custom = presets.filter((p) => !p.builtIn);
    const favoriteIds = presets.filter((p) => p.favorite).map((p) => p.id);
    store.setItem(
      SPECTRUM_PRESETS_STORAGE_KEY,
      JSON.stringify({ version: 1, custom, favoriteIds }),
    );
    return true;
  } catch {
    return false;
  }
}

export function addSpectrumPreset(
  presets: readonly SpectrumPreset[],
  input: { name: string; memo: string; settings: SpectrumMonitorSettings },
): SpectrumPresetMutationResult {
  const name = sanitizeSpectrumText(input.name, MAX_SPECTRUM_NAME_LEN);
  if (!name) {
    return { ok: false, presets: [...presets], message: "監視基準名を入力してください。" };
  }
  if (isBuiltInPresetName(name)) {
    return {
      ok: false,
      presets: [...presets],
      message: `「${name}」は既定の監視基準名のため上書きできません。別名を指定してください。`,
    };
  }
  const memo = sanitizeSpectrumText(input.memo, MAX_SPECTRUM_MEMO_LEN);
  const nowIso = new Date().toISOString();
  const safeSettings = sanitizeSpectrumSettings(input.settings);
  const existingIdx = presets.findIndex(
    (p) => !p.builtIn && p.name.toLowerCase() === name.toLowerCase(),
  );
  if (existingIdx >= 0) {
    const existing = presets[existingIdx];
    const next = presets.map((p, idx) =>
      idx === existingIdx
        ? { ...existing, name, memo, settings: safeSettings, updatedAtIso: nowIso }
        : p,
    );
    return {
      ok: true,
      presets: next,
      affectedId: existing.id,
      message: `監視基準「${name}」を更新しました。`,
    };
  }
  const created: SpectrumPreset = {
    id: makeCustomPresetId(name, presets.length + 1),
    name,
    memo,
    favorite: false,
    builtIn: false,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
    settings: safeSettings,
  };
  return {
    ok: true,
    presets: [created, ...presets],
    affectedId: created.id,
    message: `監視基準「${name}」を保存しました。`,
  };
}

export function toggleFavoriteSpectrumPreset(
  presets: readonly SpectrumPreset[],
  id: string,
): SpectrumPresetMutationResult {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, presets: [...presets], message: "対象の監視基準が見つかりません。" };
  }
  const nextFav = !target.favorite;
  const next = presets.map((p) => (p.id === id ? { ...p, favorite: nextFav } : p));
  return {
    ok: true,
    presets: next,
    affectedId: id,
    message: nextFav
      ? `「${target.name}」を★先頭固定しました。`
      : `「${target.name}」の★固定を解除しました。`,
  };
}

export function deleteSpectrumPreset(
  presets: readonly SpectrumPreset[],
  id: string,
): SpectrumPresetMutationResult {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, presets: [...presets], message: "対象の監視基準が見つかりません。" };
  }
  if (target.builtIn) {
    return {
      ok: false,
      presets: [...presets],
      message: `既定の監視基準「${target.name}」は保護されているため削除できません。`,
    };
  }
  return {
    ok: true,
    presets: presets.filter((p) => p.id !== id),
    affectedId: id,
    message: `監視基準「${target.name}」を削除しました。`,
  };
}

export function filterAndSortSpectrumPresets(
  presets: readonly SpectrumPreset[],
  query: string,
): SpectrumPreset[] {
  const normalizedQuery = sanitizeSpectrumText(query, MAX_SPECTRUM_NAME_LEN).toLowerCase();
  const filtered = normalizedQuery
    ? presets.filter(
        (p) =>
          p.name.toLowerCase().includes(normalizedQuery) ||
          p.memo.toLowerCase().includes(normalizedQuery),
      )
    : [...presets];
  return [...filtered].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? 1 : -1;
    return 0;
  });
}

export function captureSpectrumSnapshot(
  label: string,
  bands: readonly Spectrum31BandPoint[],
  phase: StereoPhaseCorrelationResult,
  settings: SpectrumMonitorSettings,
): SpectrumSnapshot {
  const safeBands: SpectrumSnapshotBand[] = bands.map((b) => ({
    centerHz: clampFiniteNumber(b.centerHz, 20, 20_000, 1_000),
    label: sanitizeSpectrumText(b.label, 12),
    levelDb: Number(clampFiniteNumber(b.levelDb, -72, 0, -72).toFixed(1)),
  }));
  let dominant: SpectrumSnapshotBand | null = null;
  for (const band of safeBands) {
    if (!dominant || band.levelDb > dominant.levelDb) {
      dominant = band;
    }
  }
  return {
    label: sanitizeSpectrumText(label, 16) || "スナップショット",
    capturedAtIso: new Date().toISOString(),
    bands: safeBands,
    dominantHz: dominant ? dominant.centerHz : null,
    dominantDb: dominant ? dominant.levelDb : null,
    correlation: Number(clampFiniteNumber(phase.correlation, -1, 1, 0).toFixed(2)),
    balanceLR: Number(clampFiniteNumber(phase.balanceLR, -1, 1, 0).toFixed(2)),
    midEnergyDb: Number(clampFiniteNumber(phase.midEnergyDb, -72, 0, -72).toFixed(1)),
    sideEnergyDb: Number(clampFiniteNumber(phase.sideEnergyDb, -72, 0, -72).toFixed(1)),
    monoStatus: sanitizeSpectrumText(phase.monoStatus, 20) || "モノラル良好",
    settings: sanitizeSpectrumSettings(settings),
  };
}

export function computeSpectrumAbDiff(
  a: SpectrumSnapshot | null,
  b: SpectrumSnapshot | null,
): SpectrumAbDiff | null {
  if (!a || !b) return null;
  const len = Math.min(a.bands.length, b.bands.length);
  let changedBandCount = 0;
  let maxBandAbsDeltaDb = 0;
  for (let i = 0; i < len; i++) {
    const delta = Math.abs(b.bands[i].levelDb - a.bands[i].levelDb);
    if (delta >= 0.5) changedBandCount += 1;
    if (delta > maxBandAbsDeltaDb) maxBandAbsDeltaDb = delta;
  }
  const settingsDiffCount =
    (a.settings.displayMode !== b.settings.displayMode ? 1 : 0) +
    (a.settings.focusBand !== b.settings.focusBand ? 1 : 0) +
    (a.settings.peakPolicy !== b.settings.peakPolicy ? 1 : 0) +
    (Math.abs(a.settings.phaseWarnThreshold - b.settings.phaseWarnThreshold) >= 0.001 ? 1 : 0);
  const dominantDbDelta =
    a.dominantDb !== null && b.dominantDb !== null
      ? Number((b.dominantDb - a.dominantDb).toFixed(1))
      : null;
  return {
    dominantDbDelta,
    correlationDelta: Number((b.correlation - a.correlation).toFixed(2)),
    changedBandCount,
    maxBandAbsDeltaDb: Number(maxBandAbsDeltaDb.toFixed(1)),
    settingsDiffCount,
  };
}

export function createSpectrumHistory<T>(initial: T): SpectrumHistoryState<T> {
  return { past: [], present: initial, future: [] };
}

export function pushSpectrumHistory(
  history: SpectrumHistoryState<SpectrumMonitorSettings>,
  next: SpectrumMonitorSettings,
  maxSteps: number = MAX_SPECTRUM_HISTORY,
): SpectrumHistoryState<SpectrumMonitorSettings> {
  const safeNext = sanitizeSpectrumSettings(next, history.present);
  if (isSpectrumSettingsEqual(history.present, safeNext)) return history;
  const limit = Math.max(1, Math.floor(clampFiniteNumber(maxSteps, 1, 200, MAX_SPECTRUM_HISTORY)));
  const past = [...history.past, { ...history.present }];
  const trimmed = past.length > limit ? past.slice(past.length - limit) : past;
  return { past: trimmed, present: safeNext, future: [] };
}

export function undoSpectrumHistory<T>(history: SpectrumHistoryState<T>): SpectrumHistoryState<T> {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redoSpectrumHistory<T>(history: SpectrumHistoryState<T>): SpectrumHistoryState<T> {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
  };
}

function escapeCsvCell(raw: string): string {
  const cleaned = stripControlChars(raw).replace(INTERNAL_ID_OR_PATH_PATTERN, "");
  const needsFormulaGuard = /^[=+\-@\t\r]/.test(cleaned);
  const safe = needsFormulaGuard ? `'${cleaned}` : cleaned;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export interface SpectrumExportPayloadInput {
  bands: readonly Spectrum31BandPoint[];
  phase: StereoPhaseCorrelationResult;
  settings: SpectrumMonitorSettings;
  presets: readonly SpectrumPreset[];
  snapshotA?: SpectrumSnapshot | null;
  snapshotB?: SpectrumSnapshot | null;
}

export function buildSpectrumMarkdownReport(input: SpectrumExportPayloadInput): string {
  const safeSettings = sanitizeSpectrumSettings(input.settings);
  const corr = clampFiniteNumber(input.phase.correlation, -1, 1, 0);
  const bal = clampFiniteNumber(input.phase.balanceLR, -1, 1, 0);
  const mid = clampFiniteNumber(input.phase.midEnergyDb, -72, 0, -72);
  const side = clampFiniteNumber(input.phase.sideEnergyDb, -72, 0, -72);
  const status = sanitizeSpectrumText(input.phase.monoStatus, 20) || "モノラル良好";
  const warnFlag = corr < safeSettings.phaseWarnThreshold ? "しきい値未満（注意）" : "基準内";
  const customPresets = input.presets.filter((p) => !p.builtIn);

  const lines: string[] = [
    "# スペクトラム解析・位相診断レポート",
    "",
    `- 監視設定: ${formatSpectrumSettingsSummary(safeSettings)}`,
    `- 位相相関値: ${corr >= 0 ? "+" : ""}${corr.toFixed(2)}（${status} / ${warnFlag}）`,
    `- 左右バランス: ${bal.toFixed(2)} / 中央 (M): ${mid.toFixed(1)} dB / 広がり (S): ${side.toFixed(1)} dB`,
  ];

  const diff = computeSpectrumAbDiff(input.snapshotA ?? null, input.snapshotB ?? null);
  if (diff && input.snapshotA && input.snapshotB) {
    lines.push(
      `- 2案比較 (A→B): 帯域差分 ${diff.changedBandCount}件 / 最大差 ${diff.maxBandAbsDeltaDb.toFixed(1)} dB / 相関差 ${diff.correlationDelta >= 0 ? "+" : ""}${diff.correlationDelta.toFixed(2)}`,
    );
  }

  lines.push("", "## 31バンド計測値", "", "| 周波数 | レベル (dB) |", "| --- | ---: |");
  for (const band of input.bands) {
    const label = sanitizeSpectrumText(band.label, 12) || `${Math.round(band.centerHz)}Hz`;
    const db = clampFiniteNumber(band.levelDb, -72, 0, -72).toFixed(1);
    lines.push(`| ${label} | ${db} |`);
  }

  if (customPresets.length > 0) {
    lines.push("", "## 独自監視基準", "");
    for (const preset of customPresets) {
      const star = preset.favorite ? "★ " : "";
      const memo = preset.memo ? ` — ${preset.memo}` : "";
      lines.push(
        `- ${star}${preset.name}（${formatSpectrumSettingsSummary(preset.settings)}）${memo}`,
      );
    }
  }

  return lines.join("\n").replace(INTERNAL_ID_OR_PATH_PATTERN, "");
}

export function buildSpectrumCsvReport(input: SpectrumExportPayloadInput): string {
  const safeSettings = sanitizeSpectrumSettings(input.settings);
  const rows: string[] = [
    ["種別", "項目", "数値", "補助情報"].map(escapeCsvCell).join(","),
    [
      "位相",
      "相関値",
      clampFiniteNumber(input.phase.correlation, -1, 1, 0).toFixed(2),
      `${sanitizeSpectrumText(input.phase.monoStatus, 20)} / 警告しきい値 ${safeSettings.phaseWarnThreshold.toFixed(2)}`,
    ]
      .map(escapeCsvCell)
      .join(","),
    [
      "位相",
      "左右バランス",
      clampFiniteNumber(input.phase.balanceLR, -1, 1, 0).toFixed(2),
      FOCUS_BAND_META[safeSettings.focusBand].shortLabel,
    ]
      .map(escapeCsvCell)
      .join(","),
  ];

  for (const band of input.bands) {
    const label = sanitizeSpectrumText(band.label, 12) || `${Math.round(band.centerHz)}Hz`;
    rows.push(
      ["帯域", label, clampFiniteNumber(band.levelDb, -72, 0, -72).toFixed(1), "dB"]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  for (const preset of input.presets.filter((p) => !p.builtIn)) {
    rows.push(
      [
        "独自基準",
        preset.name,
        preset.settings.phaseWarnThreshold.toFixed(2),
        preset.memo || formatSpectrumSettingsSummary(preset.settings),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  return `\uFEFF${rows.join("\r\n")}`;
}

export function buildSpectrumJsonPack(input: SpectrumExportPayloadInput): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const safeSettings = sanitizeSpectrumSettings(input.settings);
  const customPresets = input.presets
    .filter((p) => !p.builtIn)
    .map((p) => ({
      name: sanitizeSpectrumText(p.name, MAX_SPECTRUM_NAME_LEN),
      memo: sanitizeSpectrumText(p.memo, MAX_SPECTRUM_MEMO_LEN),
      favorite: Boolean(p.favorite),
      settings: sanitizeSpectrumSettings(p.settings),
    }));
  const payload = {
    schema: SPECTRUM_PACK_SCHEMA,
    version: SPECTRUM_PACK_VERSION,
    exportedAtIso: new Date().toISOString(),
    currentSettings: safeSettings,
    phase: {
      correlation: Number(clampFiniteNumber(input.phase.correlation, -1, 1, 0).toFixed(2)),
      balanceLR: Number(clampFiniteNumber(input.phase.balanceLR, -1, 1, 0).toFixed(2)),
      midEnergyDb: Number(clampFiniteNumber(input.phase.midEnergyDb, -72, 0, -72).toFixed(1)),
      sideEnergyDb: Number(clampFiniteNumber(input.phase.sideEnergyDb, -72, 0, -72).toFixed(1)),
      monoStatus: sanitizeSpectrumText(input.phase.monoStatus, 20),
    },
    bands: input.bands.map((b) => ({
      centerHz: clampFiniteNumber(b.centerHz, 20, 20_000, 1_000),
      label: sanitizeSpectrumText(b.label, 12),
      levelDb: Number(clampFiniteNumber(b.levelDb, -72, 0, -72).toFixed(1)),
    })),
    presets: customPresets,
  };
  return {
    json: JSON.stringify(payload, null, 2),
    customCount: customPresets.length,
    warning:
      customPresets.length === 0
        ? "独自監視基準が 0 件のため、計測値と現在の監視設定のみ書き出しました。"
        : null,
  };
}

function makeUniqueRenameName(baseName: string, taken: Set<string>): string {
  const trimmed = baseName.slice(0, MAX_SPECTRUM_NAME_LEN - 4).trim() || "監視基準";
  let num = 2;
  while (num < 1000) {
    const candidate = `${trimmed} (${num})`.slice(0, MAX_SPECTRUM_NAME_LEN);
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
    num += 1;
  }
  return `${trimmed} 新規`.slice(0, MAX_SPECTRUM_NAME_LEN);
}

export function importSpectrumJsonPack(
  rawJson: string,
  existingPresets: readonly SpectrumPreset[],
  policy: SpectrumImportPolicy,
): SpectrumJsonImportResult {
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
  if (obj.schema !== SPECTRUM_PACK_SCHEMA || obj.version !== SPECTRUM_PACK_VERSION) {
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
      message: "共有パックに監視基準の一覧が含まれていません。",
    };
  }

  let next = [...existingPresets];
  const takenNames = new Set(next.map((p) => p.name.toLowerCase()));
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
    const rawName = sanitizeSpectrumText(rec.name, MAX_SPECTRUM_NAME_LEN);
    if (!rawName) {
      skipped += 1;
      warnings.push(`${idx + 1}件目は名前が空のため除外しました。`);
      return;
    }
    const memo = sanitizeSpectrumText(rec.memo, MAX_SPECTRUM_MEMO_LEN);
    const settings = sanitizeSpectrumSettings(rec.settings);
    const favorite = Boolean(rec.favorite);

    const existingBuiltIn = BUILT_IN_NAME_SET.has(rawName.toLowerCase());
    const existingCustomIdx = next.findIndex(
      (p) => !p.builtIn && p.name.toLowerCase() === rawName.toLowerCase(),
    );

    if (existingBuiltIn) {
      if (policy === "rename") {
        const finalName = makeUniqueRenameName(rawName, takenNames);
        takenNames.add(finalName.toLowerCase());
        next = [
          {
            id: makeCustomPresetId(finalName, idx),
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
        warnings.push(`既定の監視基準「${rawName}」は保護されているためスキップしました。`);
      }
      return;
    }

    if (existingCustomIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
      } else if (policy === "overwrite") {
        const existing = next[existingCustomIdx];
        next = next.map((p, i) =>
          i === existingCustomIdx
            ? { ...existing, memo, favorite, settings, updatedAtIso: nowIso }
            : p,
        );
        overwritten += 1;
      } else {
        const finalName = makeUniqueRenameName(rawName, takenNames);
        takenNames.add(finalName.toLowerCase());
        next = [
          {
            id: makeCustomPresetId(finalName, idx),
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

    takenNames.add(rawName.toLowerCase());
    next = [
      {
        id: makeCustomPresetId(rawName, idx),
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
  const summary = parts.length > 0 ? parts.join(" / ") : "変更なし";

  return {
    ok: true,
    presets: next,
    added,
    overwritten,
    renamed,
    skipped,
    warnings,
    message: `JSON 取り込み完了：${summary}。`,
  };
}
