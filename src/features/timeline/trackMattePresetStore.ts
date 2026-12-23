import {
  MAX_TRACK_MATTE_FEATHER_PX,
  TRACK_MATTE_MODE_CATALOG,
  type TrackMatteMode,
  type TrackMattePreviewViewMode,
} from "./trackMatteMath";

export const TRACK_MATTE_PACK_SCHEMA = "shitateya.trackMattePack.v1" as const;
export const TRACK_MATTE_STORAGE_KEY = "shitateya.trackMatte.presets.v1" as const;
export const TRACK_MATTE_HISTORY_LIMIT = 50;
export const CSV_UTF8_BOM = "\uFEFF" as const;
export const MAX_TRACK_MATTE_PRESETS = 100;
export const MAX_TRACK_MATTE_NAME_LENGTH = 48;
export const MAX_TRACK_MATTE_MEMO_LENGTH = 160;

export type TrackMatteConflictPolicy = "skip" | "overwrite" | "rename";

export interface TrackMatteSnapshot {
  readonly mode: TrackMatteMode;
  readonly featherPx: number;
  readonly hideMatteSource: boolean;
  readonly previewViewMode: TrackMattePreviewViewMode;
}

export interface TrackMattePresetRecord {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly builtin: boolean;
  readonly settings: TrackMatteSnapshot;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TrackMatteHistoryState {
  readonly past: readonly TrackMatteSnapshot[];
  readonly future: readonly TrackMatteSnapshot[];
}

export interface TrackMatteAbSlot {
  readonly label: "A" | "B";
  readonly snapshot: TrackMatteSnapshot;
  readonly recordedAt: string;
}

export interface TrackMatteComparisonSummary {
  readonly diffCount: number;
  readonly changedFields: readonly string[];
}

export type TrackMatteExportResult =
  | {
      readonly ok: true;
      readonly content: string;
      readonly filename: string;
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string };

export interface TrackMatteImportResult {
  readonly ok: boolean;
  readonly presets: readonly TrackMattePresetRecord[];
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly sanitizedCount: number;
  readonly message: string;
}

export const TRACK_MATTE_CONFLICT_OPTIONS: readonly {
  readonly id: TrackMatteConflictPolicy;
  readonly label: string;
}[] = [
  { id: "skip", label: "スキップ" },
  { id: "overwrite", label: "上書き" },
  { id: "rename", label: "別名保存" },
] as const;

export const BUILTIN_TRACK_MATTE_PRESETS: readonly TrackMattePresetRecord[] = [
  {
    id: "builtin_title_wipe",
    name: "題字ワイプ標準",
    memo: "動く文字や図形の内側に映像を滑らかに抜く基本設定",
    favorite: false,
    builtin: true,
    settings: {
      mode: "alpha",
      featherPx: 2.0,
      hideMatteSource: true,
      previewViewMode: "composite",
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "builtin_inverted_logo",
    name: "切り抜き反転ロゴ",
    memo: "文字やロゴの内側をくり抜き背景を見せる反転演出",
    favorite: false,
    builtin: true,
    settings: {
      mode: "alpha_inverted",
      featherPx: 0.0,
      hideMatteSource: true,
      previewViewMode: "composite",
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "builtin_luma_glow",
    name: "光漏れルミナンス",
    memo: "明るい部分から柔らかく映像を重ねる光演出向け",
    favorite: false,
    builtin: true,
    settings: {
      mode: "luma",
      featherPx: 8.0,
      hideMatteSource: true,
      previewViewMode: "composite",
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
] as const;

const BUILTIN_LABELS: ReadonlySet<string> = new Set(BUILTIN_TRACK_MATTE_PRESETS.map((p) => p.name));
const BUILTIN_IDS: ReadonlySet<string> = new Set(BUILTIN_TRACK_MATTE_PRESETS.map((p) => p.id));
const VALID_MODES: ReadonlySet<string> = new Set(TRACK_MATTE_MODE_CATALOG.map((m) => m.id));
const VALID_VIEW_MODES: ReadonlySet<string> = new Set([
  "composite",
  "matte_overlay",
  "split_compare",
]);

const MODE_LABEL_MAP: Readonly<Record<TrackMatteMode, string>> = Object.fromEntries(
  TRACK_MATTE_MODE_CATALOG.map((m) => [m.id, m.shortLabel]),
) as Record<TrackMatteMode, string>;

const VIEW_LABEL_MAP: Readonly<Record<TrackMattePreviewViewMode, string>> = {
  composite: "合成結果",
  matte_overlay: "型を重ねて確認",
  split_compare: "適用前後を比較",
};

export function isBuiltinTrackMatteNameOrId(nameOrId: string): boolean {
  const trimmed = nameOrId.trim();
  return BUILTIN_LABELS.has(trimmed) || BUILTIN_IDS.has(trimmed);
}

export function getTrackMatteModeLabel(mode: TrackMatteMode): string {
  return MODE_LABEL_MAP[mode] ?? "アルファ";
}

export function getTrackMatteViewLabel(view: TrackMattePreviewViewMode): string {
  return VIEW_LABEL_MAP[view] ?? "合成結果";
}

/**
 * Strips control characters and scrubs machine-local absolute paths / file URIs.
 */
export function sanitizeTrackMatteText(raw: string, maxLength: number): string {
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

function clampFeather(raw: unknown): { readonly value: number; readonly sanitized: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: 0, sanitized: true };
  }
  const clamped = Math.max(0, Math.min(MAX_TRACK_MATTE_FEATHER_PX, Math.round(raw * 2) / 2));
  return { value: clamped, sanitized: raw < 0 || raw > MAX_TRACK_MATTE_FEATHER_PX };
}

function parseSanitizedSettings(raw: unknown):
  | {
      readonly ok: true;
      readonly settings: TrackMatteSnapshot;
      readonly sanitizedCount: number;
    }
  | { readonly ok: false } {
  if (!raw || typeof raw !== "object") return { ok: false };
  const obj = raw as Record<string, unknown>;
  let sanitizedCount = 0;

  let mode: TrackMatteMode = "alpha";
  if (typeof obj.mode === "string" && VALID_MODES.has(obj.mode)) {
    mode = obj.mode as TrackMatteMode;
  } else if (obj.mode !== undefined) {
    sanitizedCount += 1;
  }

  const feather = clampFeather(obj.featherPx);
  if (feather.sanitized) sanitizedCount += 1;

  let previewViewMode: TrackMattePreviewViewMode = "composite";
  if (typeof obj.previewViewMode === "string" && VALID_VIEW_MODES.has(obj.previewViewMode)) {
    previewViewMode = obj.previewViewMode as TrackMattePreviewViewMode;
  } else if (obj.previewViewMode !== undefined) {
    sanitizedCount += 1;
  }

  return {
    ok: true,
    settings: {
      mode,
      featherPx: feather.value,
      hideMatteSource: obj.hideMatteSource !== undefined ? Boolean(obj.hideMatteSource) : true,
      previewViewMode,
    },
    sanitizedCount,
  };
}

function makePresetId(existing: readonly TrackMattePresetRecord[]): string {
  const used = new Set(existing.map((p) => p.id));
  let seq = existing.length + 1;
  while (used.has(`usr_tm_${seq}`) || BUILTIN_IDS.has(`usr_tm_${seq}`)) {
    seq += 1;
  }
  return `usr_tm_${seq}`;
}

export function cloneTrackMatteSnapshot(snapshot: TrackMatteSnapshot): TrackMatteSnapshot {
  const feather = clampFeather(snapshot.featherPx);
  return {
    mode: VALID_MODES.has(snapshot.mode) ? snapshot.mode : "alpha",
    featherPx: feather.value,
    hideMatteSource: Boolean(snapshot.hideMatteSource),
    previewViewMode: VALID_VIEW_MODES.has(snapshot.previewViewMode)
      ? snapshot.previewViewMode
      : "composite",
  };
}

export function compareTrackMatteSnapshots(
  a: TrackMatteSnapshot,
  b: TrackMatteSnapshot,
): TrackMatteComparisonSummary {
  const changed: string[] = [];
  if (a.mode !== b.mode) changed.push("型抜き方式");
  if (Math.abs(a.featherPx - b.featherPx) >= 0.05) changed.push("縁のぼかし");
  if (a.hideMatteSource !== b.hideMatteSource) changed.push("確認用マット源");
  if (a.previewViewMode !== b.previewViewMode) changed.push("表示モード");
  return { diffCount: changed.length, changedFields: changed };
}

export function createTrackMatteHistory(): TrackMatteHistoryState {
  return { past: [], future: [] };
}

export function pushTrackMatteHistory(
  history: TrackMatteHistoryState,
  previousSnapshot: TrackMatteSnapshot,
): TrackMatteHistoryState {
  const nextPast = [...history.past, cloneTrackMatteSnapshot(previousSnapshot)];
  if (nextPast.length > TRACK_MATTE_HISTORY_LIMIT) {
    nextPast.splice(0, nextPast.length - TRACK_MATTE_HISTORY_LIMIT);
  }
  return { past: nextPast, future: [] };
}

export function undoTrackMatteHistory(
  history: TrackMatteHistoryState,
  currentSnapshot: TrackMatteSnapshot,
): { readonly history: TrackMatteHistoryState; readonly snapshot: TrackMatteSnapshot | null } {
  if (history.past.length === 0) return { history, snapshot: null };
  const target = history.past[history.past.length - 1];
  const nextPast = history.past.slice(0, -1);
  const nextFuture = [cloneTrackMatteSnapshot(currentSnapshot), ...history.future].slice(
    0,
    TRACK_MATTE_HISTORY_LIMIT,
  );
  return {
    history: { past: nextPast, future: nextFuture },
    snapshot: cloneTrackMatteSnapshot(target),
  };
}

export function redoTrackMatteHistory(
  history: TrackMatteHistoryState,
  currentSnapshot: TrackMatteSnapshot,
): { readonly history: TrackMatteHistoryState; readonly snapshot: TrackMatteSnapshot | null } {
  if (history.future.length === 0) return { history, snapshot: null };
  const target = history.future[0];
  const nextFuture = history.future.slice(1);
  const nextPast = [...history.past, cloneTrackMatteSnapshot(currentSnapshot)];
  if (nextPast.length > TRACK_MATTE_HISTORY_LIMIT) {
    nextPast.splice(0, nextPast.length - TRACK_MATTE_HISTORY_LIMIT);
  }
  return {
    history: { past: nextPast, future: nextFuture },
    snapshot: cloneTrackMatteSnapshot(target),
  };
}

export function captureTrackMatteAbSlot(
  label: "A" | "B",
  snapshot: TrackMatteSnapshot,
): TrackMatteAbSlot {
  return {
    label,
    snapshot: cloneTrackMatteSnapshot(snapshot),
    recordedAt: new Date().toISOString(),
  };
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

export function loadTrackMatteCustomPresets(
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): TrackMattePresetRecord[] {
  const target = getSafeStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(TRACK_MATTE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: TrackMattePresetRecord[] = [];
    for (const item of parsed) {
      if (out.length >= MAX_TRACK_MATTE_PRESETS) break;
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const name =
        typeof obj.name === "string"
          ? sanitizeTrackMatteText(obj.name, MAX_TRACK_MATTE_NAME_LENGTH)
          : "";
      if (!name || isBuiltinTrackMatteNameOrId(name)) continue;
      const settingsRes = parseSanitizedSettings(obj.settings);
      if (!settingsRes.ok) continue;
      const now = new Date().toISOString();
      out.push({
        id: makePresetId(out),
        name,
        memo:
          typeof obj.memo === "string"
            ? sanitizeTrackMatteText(obj.memo, MAX_TRACK_MATTE_MEMO_LENGTH)
            : "",
        favorite: Boolean(obj.favorite),
        builtin: false,
        settings: settingsRes.settings,
        createdAt: typeof obj.createdAt === "string" ? obj.createdAt : now,
        updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : now,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function persistTrackMatteCustomPresets(
  presets: readonly TrackMattePresetRecord[],
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): boolean {
  const target = getSafeStorage(storage);
  if (!target) return false;
  try {
    const customOnly = presets.filter((p) => !p.builtin);
    target.setItem(TRACK_MATTE_STORAGE_KEY, JSON.stringify(customOnly));
    return true;
  } catch {
    return false;
  }
}

export function combineAndFilterTrackMattePresets(
  customPresets: readonly TrackMattePresetRecord[],
  query: string,
  favoriteOnly: boolean,
): TrackMattePresetRecord[] {
  const needle = sanitizeTrackMatteText(query, MAX_TRACK_MATTE_NAME_LENGTH).toLowerCase();
  const all = [...customPresets.filter((p) => !p.builtin), ...BUILTIN_TRACK_MATTE_PRESETS];
  return all
    .filter((preset) => {
      if (favoriteOnly && !preset.favorite) return false;
      if (!needle) return true;
      return (
        preset.name.toLowerCase().includes(needle) || preset.memo.toLowerCase().includes(needle)
      );
    })
    .sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      if (a.builtin !== b.builtin) return a.builtin ? 1 : -1;
      return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, "ja");
    });
}

export function saveTrackMattePreset(
  customPresets: readonly TrackMattePresetRecord[],
  input: {
    readonly name: string;
    readonly memo?: string;
    readonly favorite?: boolean;
    readonly settings: TrackMatteSnapshot;
  },
):
  | {
      readonly ok: true;
      readonly presets: readonly TrackMattePresetRecord[];
      readonly saved: TrackMattePresetRecord;
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string } {
  const name = sanitizeTrackMatteText(input.name, MAX_TRACK_MATTE_NAME_LENGTH);
  if (!name) {
    return { ok: false, message: "レシピ名を入力してください。" };
  }
  if (isBuiltinTrackMatteNameOrId(name)) {
    return {
      ok: false,
      message: `既定レシピ「${name}」は保護されているため上書きできません。別の名前を付けてください。`,
    };
  }
  const memo = sanitizeTrackMatteText(input.memo ?? "", MAX_TRACK_MATTE_MEMO_LENGTH);
  const settings = cloneTrackMatteSnapshot(input.settings);
  const now = new Date().toISOString();

  const existingIdx = customPresets.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
  if (existingIdx >= 0) {
    const prev = customPresets[existingIdx];
    const updated: TrackMattePresetRecord = {
      ...prev,
      name,
      memo,
      favorite: input.favorite ?? prev.favorite,
      builtin: false,
      settings,
      updatedAt: now,
    };
    const next = [...customPresets];
    next[existingIdx] = updated;
    return {
      ok: true,
      presets: next,
      saved: updated,
      message: `独自レシピ「${name}」を更新しました。`,
    };
  }

  if (customPresets.length >= MAX_TRACK_MATTE_PRESETS) {
    return {
      ok: false,
      message: `独自レシピの上限（${MAX_TRACK_MATTE_PRESETS}件）に達しています。不要なレシピを削除してください。`,
    };
  }

  const created: TrackMattePresetRecord = {
    id: makePresetId(customPresets),
    name,
    memo,
    favorite: Boolean(input.favorite),
    builtin: false,
    settings,
    createdAt: now,
    updatedAt: now,
  };
  return {
    ok: true,
    presets: [created, ...customPresets],
    saved: created,
    message: `独自レシピ「${name}」を保存しました。`,
  };
}

export function toggleTrackMattePresetFavorite(
  customPresets: readonly TrackMattePresetRecord[],
  presetId: string,
): TrackMattePresetRecord[] {
  return customPresets.map((preset) =>
    preset.id === presetId && !preset.builtin
      ? { ...preset, favorite: !preset.favorite, updatedAt: new Date().toISOString() }
      : preset,
  );
}

export function deleteTrackMattePreset(
  customPresets: readonly TrackMattePresetRecord[],
  presetId: string,
):
  | {
      readonly ok: true;
      readonly presets: readonly TrackMattePresetRecord[];
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string } {
  if (isBuiltinTrackMatteNameOrId(presetId)) {
    return { ok: false, message: "既定の 3 種レシピは削除できません。" };
  }
  const target = customPresets.find((p) => p.id === presetId);
  if (!target) {
    return { ok: false, message: "削除対象のレシピが見つかりませんでした。" };
  }
  if (target.builtin || isBuiltinTrackMatteNameOrId(target.name)) {
    return { ok: false, message: "既定の 3 種レシピは削除できません。" };
  }
  return {
    ok: true,
    presets: customPresets.filter((p) => p.id !== presetId),
    message: `独自レシピ「${target.name}」を削除しました。`,
  };
}

export function exportTrackMatteMarkdown(
  current: TrackMatteSnapshot,
  targetLabel: string,
  matteLabel: string,
  customPresets: readonly TrackMattePresetRecord[],
): TrackMatteExportResult {
  const safeCurrent = cloneTrackMatteSnapshot(current);
  const safeTarget = sanitizeTrackMatteText(targetLabel, 64) || "見本映像";
  const safeMatte = sanitizeTrackMatteText(matteLabel, 64) || "見本タイトル";
  const lines: string[] = [
    "# トラックマット・型抜き指示表",
    "",
    `- 対象映像: ${safeTarget}`,
    `- マット源: ${safeMatte}`,
    `- 型抜き方式: ${getTrackMatteModeLabel(safeCurrent.mode)}`,
    `- 縁のぼかし: ${safeCurrent.featherPx.toFixed(1)}px`,
    `- 確認用マット源の納品露出: ${safeCurrent.hideMatteSource ? "非露出（既定）" : "重ねて表示"}`,
    `- 確認表示モード: ${getTrackMatteViewLabel(safeCurrent.previewViewMode)}`,
    "",
    "## 保存済み独自レシピ",
    "",
  ];
  if (customPresets.length === 0) {
    lines.push("保存済みの独自レシピはありません。");
  } else {
    lines.push("| お気に入り | 名前 | 方式 | ぼかしpx | マット源露出 | 表示モード | メモ |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const preset of customPresets) {
      lines.push(
        `| ${preset.favorite ? "★" : ""} | ${sanitizeTrackMatteText(preset.name, MAX_TRACK_MATTE_NAME_LENGTH)} | ${getTrackMatteModeLabel(preset.settings.mode)} | ${preset.settings.featherPx.toFixed(1)} | ${preset.settings.hideMatteSource ? "非露出" : "表示"} | ${getTrackMatteViewLabel(preset.settings.previewViewMode)} | ${sanitizeTrackMatteText(preset.memo, MAX_TRACK_MATTE_MEMO_LENGTH)} |`,
      );
    }
  }
  return {
    ok: true,
    content: lines.join("\n"),
    filename: "track-matte-sheet.md",
    message: `Markdown 型抜き指示表（独自レシピ ${customPresets.length} 件・内部識別子と絶対パスなし）を作成しました。`,
  };
}

export function exportTrackMatteCsv(
  current: TrackMatteSnapshot,
  targetLabel: string,
  matteLabel: string,
  customPresets: readonly TrackMattePresetRecord[],
): TrackMatteExportResult {
  const safeCurrent = cloneTrackMatteSnapshot(current);
  const rows: string[] = [
    ["種別", "名前", "方式", "縁のぼかしpx", "マット源非露出", "表示モード", "お気に入り", "メモ"]
      .map(escapeCsvCell)
      .join(","),
    [
      "現在設定",
      sanitizeTrackMatteText(targetLabel, 64) || "見本映像",
      getTrackMatteModeLabel(safeCurrent.mode),
      safeCurrent.featherPx.toFixed(1),
      safeCurrent.hideMatteSource ? "ON" : "OFF",
      getTrackMatteViewLabel(safeCurrent.previewViewMode),
      "",
      `マット源: ${sanitizeTrackMatteText(matteLabel, 64) || "見本タイトル"}`,
    ]
      .map(escapeCsvCell)
      .join(","),
  ];
  for (const preset of customPresets) {
    rows.push(
      [
        "独自レシピ",
        sanitizeTrackMatteText(preset.name, MAX_TRACK_MATTE_NAME_LENGTH),
        getTrackMatteModeLabel(preset.settings.mode),
        preset.settings.featherPx.toFixed(1),
        preset.settings.hideMatteSource ? "ON" : "OFF",
        getTrackMatteViewLabel(preset.settings.previewViewMode),
        preset.favorite ? "★" : "",
        sanitizeTrackMatteText(preset.memo, MAX_TRACK_MATTE_MEMO_LENGTH),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return {
    ok: true,
    content: `${CSV_UTF8_BOM}${rows.join("\r\n")}`,
    filename: "track-matte-sheet.csv",
    message: `CSV 型抜き指示表（UTF-8 BOM・数式防御・独自レシピ ${customPresets.length} 件）を作成しました。`,
  };
}

export function exportTrackMatteJson(
  customPresets: readonly TrackMattePresetRecord[],
): TrackMatteExportResult {
  const onlyCustom = customPresets.filter((p) => !p.builtin);
  if (onlyCustom.length === 0) {
    return {
      ok: false,
      message: "書き出す独自レシピが 0 件です。先に名前を付けて保存してください。",
    };
  }
  const payload = {
    schema: TRACK_MATTE_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    presets: onlyCustom.map((preset) => ({
      name: sanitizeTrackMatteText(preset.name, MAX_TRACK_MATTE_NAME_LENGTH),
      memo: sanitizeTrackMatteText(preset.memo, MAX_TRACK_MATTE_MEMO_LENGTH),
      favorite: Boolean(preset.favorite),
      settings: cloneTrackMatteSnapshot(preset.settings),
    })),
  };
  return {
    ok: true,
    content: JSON.stringify(payload, null, 2),
    filename: "track-matte-presets.json",
    message: `共有パック（${onlyCustom.length} 件・内部識別子と絶対パスなし）を書き出しました。`,
  };
}

function makeRenamedTitle(baseName: string, usedNames: ReadonlySet<string>): string {
  for (let i = 2; i <= 999; i += 1) {
    const suffix = ` (${i})`;
    const trimmedBase = Array.from(baseName)
      .slice(0, Math.max(1, MAX_TRACK_MATTE_NAME_LENGTH - suffix.length))
      .join("");
    const candidate = `${trimmedBase}${suffix}`;
    if (!usedNames.has(candidate.toLowerCase()) && !isBuiltinTrackMatteNameOrId(candidate)) {
      return candidate;
    }
  }
  return `${Array.from(baseName)
    .slice(0, MAX_TRACK_MATTE_NAME_LENGTH - 3)
    .join("")}_別`;
}

export function importTrackMatteJson(
  rawJson: string,
  existingCustomPresets: readonly TrackMattePresetRecord[],
  policy: TrackMatteConflictPolicy,
): TrackMatteImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      presets: existingCustomPresets,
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
      presets: existingCustomPresets,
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
  if (root.schema !== TRACK_MATTE_PACK_SCHEMA || !Array.isArray(root.presets)) {
    return {
      ok: false,
      presets: existingCustomPresets,
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      rejected: 1,
      sanitizedCount: 0,
      message: "トラックマット共有パック形式ではありません。",
    };
  }

  const working: TrackMattePresetRecord[] = existingCustomPresets.filter((p) => !p.builtin);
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
        ? sanitizeTrackMatteText(obj.name, MAX_TRACK_MATTE_NAME_LENGTH)
        : "";
    if (!rawName || isBuiltinTrackMatteNameOrId(rawName)) {
      rejected += 1;
      continue;
    }
    const settingsRes = parseSanitizedSettings(obj.settings);
    if (!settingsRes.ok) {
      rejected += 1;
      continue;
    }
    sanitizedCount += settingsRes.sanitizedCount;

    const memo =
      typeof obj.memo === "string"
        ? sanitizeTrackMatteText(obj.memo, MAX_TRACK_MATTE_MEMO_LENGTH)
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
          settings: settingsRes.settings,
          updatedAt: now,
        };
        overwritten += 1;
        continue;
      }
      if (working.length >= MAX_TRACK_MATTE_PRESETS) {
        skipped += 1;
        continue;
      }
      const nextName = makeRenamedTitle(rawName, usedNames);
      working.push({
        id: makePresetId(working),
        name: nextName,
        memo,
        favorite: Boolean(obj.favorite),
        builtin: false,
        settings: settingsRes.settings,
        createdAt: now,
        updatedAt: now,
      });
      usedNames.add(nextName.toLowerCase());
      renamed += 1;
      continue;
    }

    if (working.length >= MAX_TRACK_MATTE_PRESETS) {
      skipped += 1;
      continue;
    }
    working.push({
      id: makePresetId(working),
      name: rawName,
      memo,
      favorite: Boolean(obj.favorite),
      builtin: false,
      settings: settingsRes.settings,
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
        : "取り込み対象のレシピがありませんでした。",
  };
}
