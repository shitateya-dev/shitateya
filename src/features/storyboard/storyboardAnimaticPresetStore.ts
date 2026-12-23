import type { StoryboardCut } from "./storyboardEngine";

export const ANIMATIC_PRESET_PACK_SCHEMA = "shitateya.storyboard-animatic-preset-pack" as const;
export const ANIMATIC_PRESET_PACK_VERSION = 1 as const;
export const MAX_ANIMATIC_HISTORY = 50;
export const MAX_ANIMATIC_PRESET_NAME_LENGTH = 48;
export const MAX_ANIMATIC_PRESET_MEMO_LENGTH = 160;
export const MAX_CUSTOM_ANIMATIC_PRESETS = 100;
export const DEFAULT_ANIMATIC_PRESET_STORAGE_KEY = "shitateya.storyboard.animaticPresets.v1";

export const ANIMATIC_SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export type AnimaticDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface AnimaticViewSettings {
  readonly playbackSpeed: number;
  readonly loopPlayback: boolean;
  readonly showInfoOverlay: boolean;
  readonly showDialogueOverlay: boolean;
}

export interface AnimaticPreset {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly builtin: boolean;
  readonly settings: AnimaticViewSettings;
  readonly updatedAt: string;
}

export interface AnimaticHistoryEntry {
  readonly settings: AnimaticViewSettings;
  readonly playheadMs: number;
}

export interface AnimaticHistory {
  readonly past: readonly AnimaticHistoryEntry[];
  readonly present: AnimaticHistoryEntry;
  readonly future: readonly AnimaticHistoryEntry[];
}

export interface AnimaticCompareSlot {
  readonly settings: AnimaticViewSettings;
  readonly playheadMs: number;
  readonly activeCutCode: string;
  readonly capturedAt: string;
}

export interface AnimaticDiffItem {
  readonly key: string;
  readonly label: string;
  readonly valueA: string;
  readonly valueB: string;
  readonly changed: boolean;
}

export interface AnimaticPackEntry {
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly settings: AnimaticViewSettings;
}

export interface AnimaticPackV1 {
  readonly schema: typeof ANIMATIC_PRESET_PACK_SCHEMA;
  readonly version: typeof ANIMATIC_PRESET_PACK_VERSION;
  readonly exportedAt: string;
  readonly presets: readonly AnimaticPackEntry[];
}

export const DEFAULT_ANIMATIC_SETTINGS: AnimaticViewSettings = {
  playbackSpeed: 1,
  loopPlayback: false,
  showInfoOverlay: true,
  showDialogueOverlay: true,
};

export const BUILTIN_ANIMATIC_PRESETS: readonly AnimaticPreset[] = [
  {
    id: "anim-builtin-normal",
    name: "通常等倍通し試写",
    memo: "1.0× 等倍・情報/字幕ありの標準試写設定",
    favorite: false,
    builtin: true,
    settings: {
      playbackSpeed: 1,
      loopPlayback: false,
      showInfoOverlay: true,
      showDialogueOverlay: true,
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "anim-builtin-dialogue",
    name: "セリフ間合い確認 0.75×",
    memo: "0.75× スロー再生・ループありで台詞と間を点検",
    favorite: false,
    builtin: true,
    settings: {
      playbackSpeed: 0.75,
      loopPlayback: true,
      showInfoOverlay: true,
      showDialogueOverlay: true,
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "anim-builtin-tempo",
    name: "高速全体テンポ確認 1.5×",
    memo: "1.5× 倍速・情報チップ非表示でテンポと構成を確認",
    favorite: false,
    builtin: true,
    settings: {
      playbackSpeed: 1.5,
      loopPlayback: false,
      showInfoOverlay: false,
      showDialogueOverlay: true,
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const BUILTIN_IDS = new Set(BUILTIN_ANIMATIC_PRESETS.map((p) => p.id));

const INTERNAL_ID_PATTERN =
  /\b(?:cut|ver|ann|wb|script|beat|scene|char|proj|preset|track|clip|node|layer|builtin|macro)_[A-Za-z0-9_-]+\b/gi;
const LOCAL_PATH_PATTERN =
  /(?:\/(?:home|Users|tmp|var|etc|opt|mnt|Volumes)\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+)/g;

function getStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  if (typeof globalThis === "undefined") return null;
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += raw[i];
    else if (code === 0x09 || code === 0x0a || code === 0x0d) out += " ";
  }
  return out;
}

export function sanitizeAnimaticText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = stripControlChars(raw)
    .replace(LOCAL_PATH_PATTERN, "")
    .replace(INTERNAL_ID_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trim() : cleaned;
}

export function hasAnimaticLeak(text: string): boolean {
  INTERNAL_ID_PATTERN.lastIndex = 0;
  LOCAL_PATH_PATTERN.lastIndex = 0;
  return INTERNAL_ID_PATTERN.test(text) || LOCAL_PATH_PATTERN.test(text);
}

export function clampPlaybackSpeed(raw: unknown): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return 1;
  return Math.round(Math.max(0.5, Math.min(2, num)) * 100) / 100;
}

export function sanitizeAnimaticSettings(raw: unknown): AnimaticViewSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_ANIMATIC_SETTINGS };
  const obj = raw as Record<string, unknown>;
  return {
    playbackSpeed: clampPlaybackSpeed(obj.playbackSpeed),
    loopPlayback: Boolean(obj.loopPlayback),
    showInfoOverlay: obj.showInfoOverlay !== false,
    showDialogueOverlay: obj.showDialogueOverlay !== false,
  };
}

function entryEqual(a: AnimaticHistoryEntry, b: AnimaticHistoryEntry): boolean {
  return (
    a.settings.playbackSpeed === b.settings.playbackSpeed &&
    a.settings.loopPlayback === b.settings.loopPlayback &&
    a.settings.showInfoOverlay === b.settings.showInfoOverlay &&
    a.settings.showDialogueOverlay === b.settings.showDialogueOverlay &&
    Math.round(a.playheadMs) === Math.round(b.playheadMs)
  );
}

interface StoredPayload {
  readonly version: 1;
  readonly favoriteIds: readonly string[];
  readonly custom: readonly AnimaticPreset[];
}

function mergeBuiltinsAndCustom(
  customList: readonly AnimaticPreset[],
  favoriteIds: ReadonlySet<string>,
): AnimaticPreset[] {
  const builtins = BUILTIN_ANIMATIC_PRESETS.map((p) => ({
    ...p,
    settings: { ...p.settings },
    favorite: favoriteIds.has(p.id),
    builtin: true,
  }));
  const seen = new Set<string>(BUILTIN_IDS);
  const custom: AnimaticPreset[] = [];
  for (const item of customList) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    custom.push({
      ...item,
      settings: sanitizeAnimaticSettings(item.settings),
      favorite: favoriteIds.has(item.id) || item.favorite,
      builtin: false,
    });
  }
  return [...builtins, ...custom];
}

function generateId(usedIds: ReadonlySet<string>): string {
  let seq = 1;
  while (usedIds.has(`anm-${Date.now().toString(36)}-${seq}`)) seq += 1;
  return `anm-${Date.now().toString(36)}-${seq}`;
}

export function loadAnimaticPresets(
  storageKey = DEFAULT_ANIMATIC_PRESET_STORAGE_KEY,
  explicitStorage?: Storage | null,
): AnimaticPreset[] {
  const storage = getStorage(explicitStorage);
  if (!storage) return mergeBuiltinsAndCustom([], new Set());
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return mergeBuiltinsAndCustom([], new Set());
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return mergeBuiltinsAndCustom([], new Set());
    const obj = parsed as Record<string, unknown>;
    const favoriteIds = new Set<string>();
    if (Array.isArray(obj.favoriteIds)) {
      for (const id of obj.favoriteIds) {
        if (typeof id === "string" && id.trim().length > 0 && id.length <= 80) {
          favoriteIds.add(id.trim());
        }
      }
    }
    const custom: AnimaticPreset[] = [];
    if (Array.isArray(obj.custom)) {
      for (const entry of obj.custom) {
        if (custom.length >= MAX_CUSTOM_ANIMATIC_PRESETS) break;
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        if (!id || BUILTIN_IDS.has(id) || id.length > 80) continue;
        const name = sanitizeAnimaticText(rec.name, MAX_ANIMATIC_PRESET_NAME_LENGTH);
        if (!name) continue;
        custom.push({
          id,
          name,
          memo: sanitizeAnimaticText(rec.memo, MAX_ANIMATIC_PRESET_MEMO_LENGTH),
          favorite: Boolean(rec.favorite) || favoriteIds.has(id),
          builtin: false,
          settings: sanitizeAnimaticSettings(rec.settings),
          updatedAt:
            typeof rec.updatedAt === "string" && rec.updatedAt.trim()
              ? rec.updatedAt.trim()
              : new Date(0).toISOString(),
        });
      }
    }
    return mergeBuiltinsAndCustom(custom, favoriteIds);
  } catch {
    return mergeBuiltinsAndCustom([], new Set());
  }
}

export function saveAnimaticPresets(
  presets: readonly AnimaticPreset[],
  storageKey = DEFAULT_ANIMATIC_PRESET_STORAGE_KEY,
  explicitStorage?: Storage | null,
): void {
  const storage = getStorage(explicitStorage);
  if (!storage) return;
  const payload: StoredPayload = {
    version: 1,
    favoriteIds: presets.filter((p) => p.favorite).map((p) => p.id),
    custom: presets
      .filter((p) => !p.builtin && !BUILTIN_IDS.has(p.id))
      .slice(0, MAX_CUSTOM_ANIMATIC_PRESETS)
      .map((p) => ({
        ...p,
        name: sanitizeAnimaticText(p.name, MAX_ANIMATIC_PRESET_NAME_LENGTH),
        memo: sanitizeAnimaticText(p.memo, MAX_ANIMATIC_PRESET_MEMO_LENGTH),
        settings: sanitizeAnimaticSettings(p.settings),
        builtin: false,
      })),
  };
  try {
    storage.setItem(storageKey, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors safely.
  }
}

export function saveCustomAnimaticPreset(
  presets: readonly AnimaticPreset[],
  input: { name: string; memo?: string; favorite?: boolean; settings: AnimaticViewSettings },
): { presets: AnimaticPreset[]; saved: AnimaticPreset | null; error?: string } {
  const name = sanitizeAnimaticText(input.name, MAX_ANIMATIC_PRESET_NAME_LENGTH);
  if (!name) {
    return { presets: [...presets], saved: null, error: "試写基準名を入力してください" };
  }
  const memo = sanitizeAnimaticText(input.memo ?? "", MAX_ANIMATIC_PRESET_MEMO_LENGTH);
  const settings = sanitizeAnimaticSettings(input.settings);
  const now = new Date().toISOString();

  const existing = presets.find((p) => !p.builtin && p.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    const updated: AnimaticPreset = {
      ...existing,
      name,
      memo,
      favorite: input.favorite ?? existing.favorite,
      settings,
      updatedAt: now,
    };
    return { presets: presets.map((p) => (p.id === existing.id ? updated : p)), saved: updated };
  }

  if (presets.filter((p) => !p.builtin).length >= MAX_CUSTOM_ANIMATIC_PRESETS) {
    return {
      presets: [...presets],
      saved: null,
      error: `独自基準は最大 ${MAX_CUSTOM_ANIMATIC_PRESETS} 件まで保存できます`,
    };
  }
  const created: AnimaticPreset = {
    id: generateId(new Set(presets.map((p) => p.id))),
    name,
    memo,
    favorite: Boolean(input.favorite),
    builtin: false,
    settings,
    updatedAt: now,
  };
  return { presets: [...presets, created], saved: created };
}

export function deleteCustomAnimaticPreset(
  presets: readonly AnimaticPreset[],
  id: string,
): { presets: AnimaticPreset[]; deleted: boolean; error?: string } {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { presets: [...presets], deleted: false, error: "対象の試写基準が見つかりません" };
  }
  if (target.builtin || BUILTIN_IDS.has(target.id)) {
    return {
      presets: [...presets],
      deleted: false,
      error: "既定の試写基準は削除保護されています",
    };
  }
  return { presets: presets.filter((p) => p.id !== id), deleted: true };
}

export function toggleAnimaticPresetFavorite(
  presets: readonly AnimaticPreset[],
  id: string,
): AnimaticPreset[] {
  return presets.map((p) => (p.id === id ? { ...p, favorite: !p.favorite } : p));
}

export function filterAndSortAnimaticPresets(
  presets: readonly AnimaticPreset[],
  query: string,
): AnimaticPreset[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? presets.filter((p) => p.name.toLowerCase().includes(q) || p.memo.toLowerCase().includes(q))
    : [...presets];
  return filtered.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
    return a.name.localeCompare(b.name, "ja");
  });
}

export function createAnimaticHistory(initial: AnimaticHistoryEntry): AnimaticHistory {
  return {
    past: [],
    present: {
      settings: sanitizeAnimaticSettings(initial.settings),
      playheadMs: Number.isFinite(initial.playheadMs) ? Math.max(0, initial.playheadMs) : 0,
    },
    future: [],
  };
}

export function pushAnimaticHistory(
  history: AnimaticHistory,
  nextRaw: AnimaticHistoryEntry,
): AnimaticHistory {
  const next: AnimaticHistoryEntry = {
    settings: sanitizeAnimaticSettings(nextRaw.settings),
    playheadMs: Number.isFinite(nextRaw.playheadMs) ? Math.max(0, nextRaw.playheadMs) : 0,
  };
  if (entryEqual(history.present, next)) return history;
  const nextPast = [...history.past, history.present];
  return {
    past:
      nextPast.length > MAX_ANIMATIC_HISTORY
        ? nextPast.slice(nextPast.length - MAX_ANIMATIC_HISTORY)
        : nextPast,
    present: next,
    future: [],
  };
}

export function undoAnimaticHistory(history: AnimaticHistory): AnimaticHistory {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future].slice(0, MAX_ANIMATIC_HISTORY),
  };
}

export function redoAnimaticHistory(history: AnimaticHistory): AnimaticHistory {
  if (history.future.length === 0) return history;
  return {
    past: [...history.past, history.present].slice(-MAX_ANIMATIC_HISTORY),
    present: history.future[0],
    future: history.future.slice(1),
  };
}

export function compareAnimaticSlots(
  slotA: AnimaticCompareSlot,
  slotB: AnimaticCompareSlot,
): { diffCount: number; items: AnimaticDiffItem[] } {
  const items: AnimaticDiffItem[] = [
    {
      key: "speed",
      label: "試写速度",
      valueA: `${slotA.settings.playbackSpeed}×`,
      valueB: `${slotB.settings.playbackSpeed}×`,
      changed: slotA.settings.playbackSpeed !== slotB.settings.playbackSpeed,
    },
    {
      key: "loop",
      label: "ループ",
      valueA: slotA.settings.loopPlayback ? "ON" : "OFF",
      valueB: slotB.settings.loopPlayback ? "ON" : "OFF",
      changed: slotA.settings.loopPlayback !== slotB.settings.loopPlayback,
    },
    {
      key: "info",
      label: "情報表示",
      valueA: slotA.settings.showInfoOverlay ? "表示" : "非表示",
      valueB: slotB.settings.showInfoOverlay ? "表示" : "非表示",
      changed: slotA.settings.showInfoOverlay !== slotB.settings.showInfoOverlay,
    },
    {
      key: "dialogue",
      label: "字幕表示",
      valueA: slotA.settings.showDialogueOverlay ? "表示" : "非表示",
      valueB: slotB.settings.showDialogueOverlay ? "表示" : "非表示",
      changed: slotA.settings.showDialogueOverlay !== slotB.settings.showDialogueOverlay,
    },
    {
      key: "playhead",
      label: "再生位置",
      valueA: `${(slotA.playheadMs / 1000).toFixed(1)}秒`,
      valueB: `${(slotB.playheadMs / 1000).toFixed(1)}秒`,
      changed: Math.round(slotA.playheadMs) !== Math.round(slotB.playheadMs),
    },
    {
      key: "cut",
      label: "注目カット",
      valueA: slotA.activeCutCode || "なし",
      valueB: slotB.activeCutCode || "なし",
      changed: slotA.activeCutCode !== slotB.activeCutCode,
    },
  ];
  return { diffCount: items.filter((i) => i.changed).length, items };
}

export function sanitizeCsvFormulaCell(raw: string): string {
  if (/^[\t\r=+\-@]/.test(raw)) return `'${raw}`;
  return raw;
}

function escapeCsvCell(raw: string | number): string {
  const safe = sanitizeCsvFormulaCell(String(raw));
  if (/[",\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

function escapeMdCell(raw: string | number): string {
  return sanitizeAnimaticText(String(raw), 120).replaceAll("|", "\\|");
}

export function exportAnimaticQueueMarkdown(
  cuts: readonly StoryboardCut[],
  fps: number,
  presets: readonly AnimaticPreset[],
): string {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  let elapsedMs = 0;
  const lines = [
    "# アニマティック試写キューシート",
    "",
    `- 全カット数: ${cuts.length} カット`,
    `- 基準 FPS: ${safeFps} fps`,
    "",
    "| 順序 | カット | 開始(秒) | 尺(秒) | セリフ | 演出指示 | 仮音声 |",
    "| ---: | --- | ---: | ---: | --- | --- | --- |",
  ];
  cuts.forEach((cut, idx) => {
    const startSec = elapsedMs / 1000;
    const durSec = cut.durationMs / 1000;
    elapsedMs += cut.durationMs;
    lines.push(
      `| ${idx + 1} | ${escapeMdCell(cut.cutCode)} | ${startSec.toFixed(1)} | ${durSec.toFixed(1)} | ${escapeMdCell(cut.dialogue || "-")} | ${escapeMdCell(cut.directionNotes || "-")} | ${escapeMdCell(cut.audioAttachment?.label || "なし")} |`,
    );
  });
  const customs = presets.filter((p) => !p.builtin);
  lines.push("", "## 保存済み独自試写基準", "");
  if (customs.length === 0) {
    lines.push("保存済みの独自試写基準はありません。");
  } else {
    lines.push(
      "| ★ | 基準名 | 速度 | ループ | 情報 | 字幕 | メモ |",
      "| --- | --- | ---: | --- | --- | --- | --- |",
    );
    for (const p of customs) {
      lines.push(
        `| ${p.favorite ? "★" : "-"} | ${escapeMdCell(p.name)} | ${p.settings.playbackSpeed}× | ${p.settings.loopPlayback ? "ON" : "OFF"} | ${p.settings.showInfoOverlay ? "表示" : "非表示"} | ${p.settings.showDialogueOverlay ? "表示" : "非表示"} | ${escapeMdCell(p.memo || "-")} |`,
      );
    }
  }
  return lines.join("\n");
}

export function exportAnimaticQueueCsv(
  cuts: readonly StoryboardCut[],
  fps: number,
  presets: readonly AnimaticPreset[],
): string {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  let elapsedMs = 0;
  const rows: (string | number)[][] = [
    ["順序", "カット番号", "開始(秒)", "尺(秒)", "フレーム数", "セリフ", "演出指示", "仮音声"],
  ];
  cuts.forEach((cut, idx) => {
    const startSec = elapsedMs / 1000;
    const durSec = cut.durationMs / 1000;
    elapsedMs += cut.durationMs;
    rows.push([
      idx + 1,
      sanitizeAnimaticText(cut.cutCode, 32),
      startSec.toFixed(1),
      durSec.toFixed(1),
      Math.round(durSec * safeFps),
      sanitizeAnimaticText(cut.dialogue, 120),
      sanitizeAnimaticText(cut.directionNotes, 120),
      sanitizeAnimaticText(cut.audioAttachment?.label ?? "なし", 60),
    ]);
  });
  for (const p of presets.filter((item) => !item.builtin)) {
    rows.push([
      "基準",
      p.name,
      `${p.settings.playbackSpeed}×`,
      p.settings.loopPlayback ? "ON" : "OFF",
      p.favorite ? "★" : "-",
      p.settings.showInfoOverlay ? "情報表示" : "情報非表示",
      p.settings.showDialogueOverlay ? "字幕表示" : "字幕非表示",
      p.memo || "-",
    ]);
  }
  return rows.map((r) => r.map(escapeCsvCell).join(",")).join("\r\n");
}

export function exportAnimaticPresetPackJson(presets: readonly AnimaticPreset[]): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const entries: AnimaticPackEntry[] = presets
    .filter((p) => !p.builtin && !BUILTIN_IDS.has(p.id))
    .map((p) => ({
      name: sanitizeAnimaticText(p.name, MAX_ANIMATIC_PRESET_NAME_LENGTH),
      memo: sanitizeAnimaticText(p.memo, MAX_ANIMATIC_PRESET_MEMO_LENGTH),
      favorite: Boolean(p.favorite),
      settings: sanitizeAnimaticSettings(p.settings),
    }))
    .filter((e) => e.name.length > 0);
  const pack: AnimaticPackV1 = {
    schema: ANIMATIC_PRESET_PACK_SCHEMA,
    version: ANIMATIC_PRESET_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    presets: entries,
  };
  return {
    json: JSON.stringify(pack, null, 2),
    customCount: entries.length,
    warning:
      entries.length === 0
        ? "独自試写基準が 0 件のため空のパックになります。先に基準を保存してください。"
        : null,
  };
}

function makeRenamedName(base: string, usedLower: ReadonlySet<string>): string {
  for (let i = 2; i <= 999; i += 1) {
    const suffix = ` (${i})`;
    const candidate = `${base.slice(0, Math.max(1, MAX_ANIMATIC_PRESET_NAME_LENGTH - suffix.length))}${suffix}`;
    if (!usedLower.has(candidate.toLowerCase())) return candidate;
  }
  return `${base.slice(0, MAX_ANIMATIC_PRESET_NAME_LENGTH - 4)} (取込)`;
}

export function importAnimaticPresetPackJson(
  rawJson: string,
  existingPresets: readonly AnimaticPreset[],
  policy: AnimaticDuplicatePolicy,
): {
  ok: boolean;
  presets: AnimaticPreset[];
  imported: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  error?: string;
} {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "取り込む JSON を入力してください",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "JSON の形式が正しくありません",
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "試写基準パックの構造が不正です",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== ANIMATIC_PRESET_PACK_SCHEMA) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "対応していない試写基準パック形式です",
    };
  }
  if (obj.version !== ANIMATIC_PRESET_PACK_VERSION) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "対応していないバージョンです",
    };
  }
  if (!Array.isArray(obj.presets)) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "試写基準一覧が不正です",
    };
  }

  let next = [...existingPresets];
  const usedIds = new Set(next.map((p) => p.id));
  const usedLower = new Set(next.map((p) => p.name.toLowerCase()));
  let imported = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  for (const rawEntry of obj.presets) {
    if (!rawEntry || typeof rawEntry !== "object") {
      skipped += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const name = sanitizeAnimaticText(entry.name, MAX_ANIMATIC_PRESET_NAME_LENGTH);
    if (!name) {
      skipped += 1;
      continue;
    }
    const memo = sanitizeAnimaticText(entry.memo, MAX_ANIMATIC_PRESET_MEMO_LENGTH);
    const settings = sanitizeAnimaticSettings(entry.settings);
    const favorite = Boolean(entry.favorite);

    const idx = next.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
    if (idx >= 0) {
      const existing = next[idx];
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite" && !existing.builtin) {
        next[idx] = { ...existing, name, memo, favorite, settings, updatedAt: now };
        overwritten += 1;
        continue;
      }
      if (next.filter((p) => !p.builtin).length >= MAX_CUSTOM_ANIMATIC_PRESETS) {
        skipped += 1;
        continue;
      }
      const newName = makeRenamedName(name, usedLower);
      const newId = generateId(usedIds);
      usedIds.add(newId);
      usedLower.add(newName.toLowerCase());
      next = [
        ...next,
        { id: newId, name: newName, memo, favorite, builtin: false, settings, updatedAt: now },
      ];
      renamed += 1;
      continue;
    }

    if (next.filter((p) => !p.builtin).length >= MAX_CUSTOM_ANIMATIC_PRESETS) {
      skipped += 1;
      continue;
    }
    const newId = generateId(usedIds);
    usedIds.add(newId);
    usedLower.add(name.toLowerCase());
    next = [...next, { id: newId, name, memo, favorite, builtin: false, settings, updatedAt: now }];
    imported += 1;
  }

  return { ok: true, presets: next, imported, overwritten, renamed, skipped };
}
