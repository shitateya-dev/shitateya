import type { AudioSampleRateHz } from "./exportEstimator";
import type {
  ProjectColorSpace,
  ProjectResizePolicy,
  ProjectSettingsDraft,
} from "./ProjectSettingsModal";

export const PROJECT_SETTINGS_PACK_SCHEMA = "shitateya.projectSettingsPack.v1" as const;
export const PROJECT_SETTINGS_STORAGE_KEY = "shitateya.projectSettings.presets.v1" as const;
export const PROJECT_SETTINGS_HISTORY_LIMIT = 50;
export const PROJECT_SETTINGS_MAX_PRESETS = 100;
export const CSV_UTF8_BOM = "\uFEFF";

export type ProjectSettingsDupPolicy = "skip" | "overwrite" | "rename";
export type ProjectSettingsAbSlot = "a" | "b";

export interface CustomProjectPreset {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly updatedAt: string;
  readonly settings: ProjectSettingsDraft;
}

export interface ProjectSettingsHistoryState {
  readonly past: readonly ProjectSettingsDraft[];
  readonly present: ProjectSettingsDraft;
  readonly future: readonly ProjectSettingsDraft[];
}

const VALID_COLORS = new Set<ProjectColorSpace>(["srgb", "rec709", "display_p3"]);
const VALID_POLICIES = new Set<ProjectResizePolicy>(["contain", "cover", "expand_canvas"]);
const VALID_SAMPLE_RATES = new Set<AudioSampleRateHz>([44100, 48000]);
const PROTECTED_BUILTIN_NAMES = new Set<string>([
  "4k uhd (3840×2160)",
  "4k uhd",
  "1080p 横 (1920×1080)",
  "1080p 横",
  "shorts・reels 縦 (1080×1920)",
  "shorts・reels 縦",
  "正方形 (1080×1080)",
  "正方形",
]);

let seq = 0;

function nextLocalId(): string {
  seq += 1;
  return `ps_rec_${Date.now().toString(36)}_${seq}`;
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += raw[i];
    else if (code === 0x09 || code === 0x0a || code === 0x0d) out += " ";
  }
  return out;
}

export function sanitizeProjectText(raw: unknown, maxLength = 120): string {
  if (typeof raw !== "string") return "";
  let cleaned = stripControlChars(raw).replace(/\s+/g, " ").trim();
  cleaned = cleaned.replace(
    /(?:file:\/\/\/?|\/Users\/[^\s"'|]+|\/home\/[^\s"'|]+|[A-Za-z]:\\[^\s"'|]+)/g,
    (match) => {
      const normalized = match.replace(/^file:\/\//i, "").replace(/\\/g, "/");
      return normalized.split("/").filter(Boolean).pop() ?? "ファイル";
    },
  );
  return cleaned.slice(0, maxLength);
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function escapeCsvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function escapeMdCell(value: unknown): string {
  return sanitizeProjectText(String(value ?? ""), 200).replace(/\|/g, "\\|");
}

export function sanitizeProjectSettingsDraft(raw: unknown): ProjectSettingsDraft {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    width: clampInt(obj.width, 1920, 16, 7680),
    height: clampInt(obj.height, 1080, 16, 7680),
    fps: clampInt(obj.fps, 30, 1, 240),
    colorSpace:
      typeof obj.colorSpace === "string" && VALID_COLORS.has(obj.colorSpace as ProjectColorSpace)
        ? (obj.colorSpace as ProjectColorSpace)
        : "rec709",
    audioSampleRateHz:
      typeof obj.audioSampleRateHz === "number" &&
      VALID_SAMPLE_RATES.has(obj.audioSampleRateHz as AudioSampleRateHz)
        ? (obj.audioSampleRateHz as AudioSampleRateHz)
        : 48000,
    resizePolicy:
      typeof obj.resizePolicy === "string" &&
      VALID_POLICIES.has(obj.resizePolicy as ProjectResizePolicy)
        ? (obj.resizePolicy as ProjectResizePolicy)
        : "contain",
  };
}

export function countProjectSettingsDiff(a: ProjectSettingsDraft, b: ProjectSettingsDraft): number {
  let diff = 0;
  if (a.width !== b.width) diff += 1;
  if (a.height !== b.height) diff += 1;
  if (a.fps !== b.fps) diff += 1;
  if (a.colorSpace !== b.colorSpace) diff += 1;
  if (a.audioSampleRateHz !== b.audioSampleRateHz) diff += 1;
  if (a.resizePolicy !== b.resizePolicy) diff += 1;
  return diff;
}

export function isProtectedProjectPresetName(name: string): boolean {
  return PROTECTED_BUILTIN_NAMES.has(sanitizeProjectText(name, 64).toLowerCase());
}

export function createProjectSettingsHistory(
  initial: ProjectSettingsDraft,
): ProjectSettingsHistoryState {
  return { past: [], present: { ...initial }, future: [] };
}

export function pushProjectSettingsHistory(
  history: ProjectSettingsHistoryState,
  next: ProjectSettingsDraft,
  limit = PROJECT_SETTINGS_HISTORY_LIMIT,
): ProjectSettingsHistoryState {
  const clean = sanitizeProjectSettingsDraft(next);
  if (countProjectSettingsDiff(history.present, clean) === 0) return history;
  const safeLimit = Math.max(1, Math.round(limit));
  const past = [...history.past, { ...history.present }];
  return {
    past: past.length > safeLimit ? past.slice(past.length - safeLimit) : past,
    present: clean,
    future: [],
  };
}

export function undoProjectSettingsHistory(
  history: ProjectSettingsHistoryState,
): { history: ProjectSettingsHistoryState; value: ProjectSettingsDraft } | null {
  if (history.past.length === 0) return null;
  const previous = { ...history.past[history.past.length - 1] };
  return {
    history: {
      past: history.past.slice(0, -1),
      present: previous,
      future: [{ ...history.present }, ...history.future].slice(0, PROJECT_SETTINGS_HISTORY_LIMIT),
    },
    value: previous,
  };
}

export function redoProjectSettingsHistory(
  history: ProjectSettingsHistoryState,
): { history: ProjectSettingsHistoryState; value: ProjectSettingsDraft } | null {
  if (history.future.length === 0) return null;
  const next = { ...history.future[0] };
  return {
    history: {
      past: [...history.past, { ...history.present }].slice(-PROJECT_SETTINGS_HISTORY_LIMIT),
      present: next,
      future: history.future.slice(1),
    },
    value: next,
  };
}

export function saveCustomProjectPreset(
  existing: readonly CustomProjectPreset[],
  input: { name: string; memo?: string; favorite?: boolean; settings: ProjectSettingsDraft },
): { ok: boolean; nextPresets: readonly CustomProjectPreset[]; message: string } {
  const name = sanitizeProjectText(input.name, 48);
  if (!name)
    return { ok: false, nextPresets: existing, message: "プリセット名を入力してください。" };
  if (isProtectedProjectPresetName(name)) {
    return {
      ok: false,
      nextPresets: existing,
      message: "既定の画面寸法プリセットと同名のため保存できません。別の名前を付けてください。",
    };
  }
  const memo = sanitizeProjectText(input.memo ?? "", 140);
  const settings = sanitizeProjectSettingsDraft(input.settings);
  const now = new Date().toISOString();
  const idx = existing.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
  if (idx >= 0) {
    return {
      ok: true,
      nextPresets: existing.map((p, i) =>
        i === idx
          ? { ...p, name, memo, favorite: input.favorite ?? p.favorite, updatedAt: now, settings }
          : p,
      ),
      message: `独自規格「${name}」を更新しました。`,
    };
  }
  if (existing.length >= PROJECT_SETTINGS_MAX_PRESETS) {
    return {
      ok: false,
      nextPresets: existing,
      message: `独自規格の上限（${PROJECT_SETTINGS_MAX_PRESETS}件）に達しています。`,
    };
  }
  return {
    ok: true,
    nextPresets: [
      {
        id: nextLocalId(),
        name,
        memo,
        favorite: Boolean(input.favorite),
        updatedAt: now,
        settings,
      },
      ...existing,
    ],
    message: `独自規格「${name}」を保存しました。`,
  };
}

export function toggleCustomProjectPresetFavorite(
  presets: readonly CustomProjectPreset[],
  id: string,
): readonly CustomProjectPreset[] {
  return presets.map((p) =>
    p.id === id ? { ...p, favorite: !p.favorite, updatedAt: new Date().toISOString() } : p,
  );
}

export function deleteCustomProjectPreset(
  presets: readonly CustomProjectPreset[],
  id: string,
): readonly CustomProjectPreset[] {
  return presets.filter((p) => p.id !== id);
}

export function filterAndSortProjectPresets(
  presets: readonly CustomProjectPreset[],
  options: { query: string; favoriteOnly: boolean },
): readonly CustomProjectPreset[] {
  const q = sanitizeProjectText(options.query, 64).toLowerCase();
  const filtered = presets.filter((p) => {
    if (options.favoriteOnly && !p.favorite) return false;
    if (!q) return true;
    return p.name.toLowerCase().includes(q) || p.memo.toLowerCase().includes(q);
  });
  return [...filtered].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    return a.name.localeCompare(b.name, "ja");
  });
}

function buildPackPayload(current: ProjectSettingsDraft, presets: readonly CustomProjectPreset[]) {
  return {
    schema: PROJECT_SETTINGS_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    current: sanitizeProjectSettingsDraft(current),
    presets: presets.map((p) => ({
      name: sanitizeProjectText(p.name, 48),
      memo: sanitizeProjectText(p.memo, 140),
      favorite: Boolean(p.favorite),
      settings: sanitizeProjectSettingsDraft(p.settings),
    })),
  };
}

export function exportProjectSettingsMarkdown(
  current: ProjectSettingsDraft,
  presets: readonly CustomProjectPreset[],
): string {
  const p = buildPackPayload(current, presets);
  const lines = [
    "# プロジェクト規格仕様書",
    "",
    `- 寸法: ${p.current.width}×${p.current.height} px`,
    `- FPS: ${p.current.fps} fps`,
    `- 色域: ${p.current.colorSpace}`,
    `- 音声周波数: ${p.current.audioSampleRateHz} Hz`,
    `- 配置方針: ${p.current.resizePolicy}`,
    "",
    "## 独自プリセット一覧",
    "",
    "| 名前 | お気に入り | 寸法 | FPS | 色域 | 周波数 | メモ |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  if (p.presets.length === 0) {
    lines.push("| 保存済みなし | - | - | - | - | - | - |");
  } else {
    for (const r of p.presets) {
      lines.push(
        `| ${escapeMdCell(r.name)} | ${r.favorite ? "★" : "-"} | ${r.settings.width}×${r.settings.height} | ${r.settings.fps} | ${escapeMdCell(r.settings.colorSpace)} | ${r.settings.audioSampleRateHz}Hz | ${escapeMdCell(r.memo)} |`,
      );
    }
  }
  return lines.join("\n");
}

export function exportProjectSettingsCsv(
  current: ProjectSettingsDraft,
  presets: readonly CustomProjectPreset[],
): string {
  const p = buildPackPayload(current, presets);
  const rows: string[][] = [
    ["種別", "名前", "幅", "高さ", "FPS", "色域", "周波数", "配置方針", "メモ"],
  ];
  rows.push([
    "現在設定",
    "編集中",
    String(p.current.width),
    String(p.current.height),
    String(p.current.fps),
    p.current.colorSpace,
    String(p.current.audioSampleRateHz),
    p.current.resizePolicy,
    "",
  ]);
  for (const r of p.presets) {
    rows.push([
      "独自規格",
      r.name,
      String(r.settings.width),
      String(r.settings.height),
      String(r.settings.fps),
      r.settings.colorSpace,
      String(r.settings.audioSampleRateHz),
      r.settings.resizePolicy,
      r.memo,
    ]);
  }
  return `${CSV_UTF8_BOM}${rows.map((row) => row.map((c) => escapeCsvCell(c)).join(",")).join("\r\n")}`;
}

export function exportProjectSettingsJson(
  current: ProjectSettingsDraft,
  presets: readonly CustomProjectPreset[],
): { ok: boolean; json: string; message: string } {
  if (presets.length === 0) {
    return {
      ok: false,
      json: "",
      message: "保存済みの独自プリセットが 0 件のため共有パックを書き出せません。",
    };
  }
  return {
    ok: true,
    json: JSON.stringify(buildPackPayload(current, presets), null, 2),
    message: `共有パック（${presets.length}件・内部識別子と絶対パスなし）を書き出しました。`,
  };
}

function resolveUniqueName(base: string, existingNames: ReadonlySet<string>): string {
  const cleaned = sanitizeProjectText(base, 48) || "独自規格";
  if (!existingNames.has(cleaned.toLowerCase())) return cleaned;
  for (let n = 2; n <= 999; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${cleaned.slice(0, 48 - suffix.length)}${suffix}`;
    if (!existingNames.has(candidate.toLowerCase())) return candidate;
  }
  return `${cleaned.slice(0, 44)} (別)`;
}

export function importProjectSettingsJson(
  existing: readonly CustomProjectPreset[],
  rawText: string,
  policy: ProjectSettingsDupPolicy,
): {
  ok: boolean;
  nextPresets: readonly CustomProjectPreset[];
  added: number;
  overwritten: number;
  skipped: number;
  message: string;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      nextPresets: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "読み込む JSON テキストが空です。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      nextPresets: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "JSON の形式が壊れているため読み込めませんでした。既存プリセットは保持しています。",
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      nextPresets: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "共有データの形式が正しくありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== PROJECT_SETTINGS_PACK_SCHEMA || !Array.isArray(obj.presets)) {
    return {
      ok: false,
      nextPresets: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "プロジェクト規格パックの形式と一致しません。",
    };
  }

  const next = [...existing];
  const names = new Set(next.map((p) => p.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let skipped = 0;

  for (const rawItem of obj.presets.slice(0, PROJECT_SETTINGS_MAX_PRESETS)) {
    if (!rawItem || typeof rawItem !== "object") {
      skipped += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const baseName = sanitizeProjectText(item.name, 48);
    if (!baseName || isProtectedProjectPresetName(baseName)) {
      skipped += 1;
      continue;
    }
    const memo = sanitizeProjectText(item.memo, 140);
    const favorite = Boolean(item.favorite);
    const settings = sanitizeProjectSettingsDraft(item.settings);
    const idx = next.findIndex((p) => p.name.toLowerCase() === baseName.toLowerCase());

    if (idx >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        next[idx] = { ...next[idx], memo, favorite, updatedAt: new Date().toISOString(), settings };
        overwritten += 1;
        continue;
      }
      const unique = resolveUniqueName(baseName, names);
      names.add(unique.toLowerCase());
      if (next.length >= PROJECT_SETTINGS_MAX_PRESETS) {
        skipped += 1;
        continue;
      }
      next.unshift({
        id: nextLocalId(),
        name: unique,
        memo,
        favorite,
        updatedAt: new Date().toISOString(),
        settings,
      });
      added += 1;
      continue;
    }
    if (next.length >= PROJECT_SETTINGS_MAX_PRESETS) {
      skipped += 1;
      continue;
    }
    names.add(baseName.toLowerCase());
    next.unshift({
      id: nextLocalId(),
      name: baseName,
      memo,
      favorite,
      updatedAt: new Date().toISOString(),
      settings,
    });
    added += 1;
  }

  return {
    ok: true,
    nextPresets: next,
    added,
    overwritten,
    skipped,
    message: `読み込み完了: 追加 ${added}件・上書き ${overwritten}件・スキップ ${skipped}件`,
  };
}

function getStorageSafe(): Storage | null {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

export function loadProjectPresetsFromStorage(storage: Storage | null = getStorageSafe()): {
  presets: readonly CustomProjectPreset[];
  recovered: boolean;
} {
  if (!storage) return { presets: [], recovered: false };
  let raw: string | null = null;
  try {
    raw = storage.getItem(PROJECT_SETTINGS_STORAGE_KEY);
  } catch {
    return { presets: [], recovered: false };
  }
  if (!raw) return { presets: [], recovered: false };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { presets: [], recovered: true };
    const clean: CustomProjectPreset[] = [];
    const seen = new Set<string>();
    for (const item of parsed.slice(0, PROJECT_SETTINGS_MAX_PRESETS)) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const name = sanitizeProjectText(obj.name, 48);
      if (!name || isProtectedProjectPresetName(name)) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      clean.push({
        id: nextLocalId(),
        name,
        memo: sanitizeProjectText(obj.memo, 140),
        favorite: Boolean(obj.favorite),
        updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date().toISOString(),
        settings: sanitizeProjectSettingsDraft(obj.settings),
      });
    }
    return { presets: clean, recovered: false };
  } catch {
    return { presets: [], recovered: true };
  }
}

export function saveProjectPresetsToStorage(
  presets: readonly CustomProjectPreset[],
  storage: Storage | null = getStorageSafe(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(
      PROJECT_SETTINGS_STORAGE_KEY,
      JSON.stringify(
        presets.map((p) => ({
          name: p.name,
          memo: p.memo,
          favorite: p.favorite,
          updatedAt: p.updatedAt,
          settings: sanitizeProjectSettingsDraft(p.settings),
        })),
      ),
    );
    return true;
  } catch {
    return false;
  }
}
