import { formatTimecode } from "../../app/timecode";
import { formatSourceDurationShort } from "./sourceMonitorEngine";

export const SOURCE_MONITOR_LOG_STORAGE_KEY = "shitateya.source-monitor-logs.v1";
export const SOURCE_MONITOR_LOG_PACK_SCHEMA = "shitateya.source-monitor-log-pack";
export const SOURCE_MONITOR_LOG_PACK_VERSION = 1;
export const SOURCE_MONITOR_HISTORY_LIMIT = 50;
export const CSV_UTF8_BOM = "\uFEFF";

export type SourceMonitorImportPolicy = "skip" | "overwrite" | "rename";
export type SourceMonitorExportFormat = "markdown" | "csv" | "json";

export interface SourceMonitorBookmark {
  readonly name: string;
  readonly note: string;
  readonly inMs: number;
  readonly outMs: number;
  readonly favorite: boolean;
}

export interface SourceMonitorHistorySnapshot {
  readonly inMs: number | null;
  readonly outMs: number | null;
  readonly bookmarks: readonly SourceMonitorBookmark[];
}

export interface SourceMonitorImportSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly renamed: number;
  readonly normalized: number;
  readonly invalid: number;
}

export type SourceMonitorExportResult =
  | { readonly ok: true; readonly text: string; readonly count: number }
  | { readonly ok: false; readonly message: string };

export type SourceMonitorImportResult =
  | {
      readonly ok: true;
      readonly bookmarks: readonly SourceMonitorBookmark[];
      readonly summary: SourceMonitorImportSummary;
    }
  | { readonly ok: false; readonly message: string };

type StoredBookmarkMap = Record<string, readonly SourceMonitorBookmark[]>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 制御文字をコードループで安全に除去する（Biome 正規表現警告を回避） */
export function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += raw[i];
    }
  }
  return out;
}

/** CSV セルの RFC4180 エスケープと数式インジェクション防御 */
export function escapeCsvCell(raw: string): string {
  const safe = stripControlChars(raw);
  const neutralized = safe.length > 0 && "=+-@\t\r".includes(safe[0]) ? `'${safe}` : safe;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function sanitizeText(raw: unknown, maxLen: number): { value: string; changed: boolean } {
  if (typeof raw !== "string") return { value: "", changed: raw !== undefined && raw !== null };
  const stripped = stripControlChars(raw).trim();
  const sliced = stripped.slice(0, maxLen);
  return { value: sliced, changed: sliced !== raw };
}

function normalizeRange(
  rawIn: unknown,
  rawOut: unknown,
  durationMs: number,
): { inMs: number; outMs: number; changed: boolean } {
  const safeDur = Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : 0;
  let changed = false;

  const parseMs = (val: unknown, fallback: number): number => {
    if (typeof val !== "number" || !Number.isFinite(val)) {
      changed = true;
      return fallback;
    }
    const rounded = Math.round(val);
    const clamped = safeDur > 0 ? Math.max(0, Math.min(safeDur, rounded)) : Math.max(0, rounded);
    if (clamped !== val) changed = true;
    return clamped;
  };

  let inMs = parseMs(rawIn, 0);
  let outMs = parseMs(rawOut, safeDur > 0 ? safeDur : inMs);
  if (inMs > outMs) {
    const tmp = inMs;
    inMs = outMs;
    outMs = tmp;
    changed = true;
  }
  return { inMs, outMs, changed };
}

export function cloneBookmarks(
  bookmarks: readonly SourceMonitorBookmark[],
): readonly SourceMonitorBookmark[] {
  return bookmarks.map((b) => ({
    name: b.name,
    note: b.note,
    inMs: b.inMs,
    outMs: b.outMs,
    favorite: Boolean(b.favorite),
  }));
}

export function sortSourceBookmarks(
  bookmarks: readonly SourceMonitorBookmark[],
): readonly SourceMonitorBookmark[] {
  return [...bookmarks].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.inMs !== b.inMs) return a.inMs - b.inMs;
    if (a.outMs !== b.outMs) return a.outMs - b.outMs;
    return a.name.localeCompare(b.name, "ja");
  });
}

export function filterSourceBookmarks(
  bookmarks: readonly SourceMonitorBookmark[],
  query: string,
): readonly SourceMonitorBookmark[] {
  const q = stripControlChars(query).trim().toLowerCase();
  const sorted = sortSourceBookmarks(bookmarks);
  if (!q) return sorted;
  return sorted.filter((b) => b.name.toLowerCase().includes(q) || b.note.toLowerCase().includes(q));
}

function readAllStoredBookmarks(): StoredBookmarkMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SOURCE_MONITOR_LOG_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const map: StoredBookmarkMap = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (!Array.isArray(val)) continue;
      const list: SourceMonitorBookmark[] = [];
      const seen = new Set<string>();
      for (const item of val) {
        if (!isRecord(item)) continue;
        const nameRes = sanitizeText(item.name, 60);
        if (!nameRes.value || seen.has(nameRes.value)) continue;
        seen.add(nameRes.value);
        const noteRes = sanitizeText(item.note, 200);
        const range = normalizeRange(item.inMs, item.outMs, Number.MAX_SAFE_INTEGER);
        list.push({
          name: nameRes.value,
          note: noteRes.value,
          inMs: range.inMs,
          outMs: range.outMs,
          favorite: item.favorite === true,
        });
      }
      map[key] = list;
    }
    return map;
  } catch {
    return {};
  }
}

export function loadSourceBookmarks(assetId: string | null): readonly SourceMonitorBookmark[] {
  if (!assetId) return [];
  const all = readAllStoredBookmarks();
  return sortSourceBookmarks(all[assetId] ?? []);
}

export function saveSourceBookmarks(
  assetId: string | null,
  bookmarks: readonly SourceMonitorBookmark[],
): void {
  if (!assetId || typeof window === "undefined") return;
  try {
    const all = readAllStoredBookmarks();
    const clean = bookmarks.map((b) => ({
      name: stripControlChars(b.name).trim().slice(0, 60),
      note: stripControlChars(b.note).trim().slice(0, 200),
      inMs: Math.max(0, Math.round(b.inMs)),
      outMs: Math.max(0, Math.round(b.outMs)),
      favorite: Boolean(b.favorite),
    }));
    all[assetId] = clean;
    window.localStorage.setItem(SOURCE_MONITOR_LOG_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ストレージ不可・容量超過環境ではメモリ状態のみ維持する
  }
}

export function upsertSourceBookmark(
  bookmarks: readonly SourceMonitorBookmark[],
  input: {
    readonly name: string;
    readonly note: string;
    readonly inMs: number;
    readonly outMs: number;
    readonly durationMs: number;
    readonly favorite?: boolean;
  },
):
  | {
      readonly ok: true;
      readonly bookmarks: readonly SourceMonitorBookmark[];
      readonly updated: boolean;
      readonly bookmark: SourceMonitorBookmark;
    }
  | { readonly ok: false; readonly message: string } {
  const cleanName = stripControlChars(input.name).trim().slice(0, 60);
  if (!cleanName) {
    return { ok: false, message: "区間名を入力してください。" };
  }
  const cleanNote = stripControlChars(input.note).trim().slice(0, 200);
  const range = normalizeRange(input.inMs, input.outMs, input.durationMs);
  const existingIdx = bookmarks.findIndex((b) => b.name === cleanName);
  const nextItem: SourceMonitorBookmark = {
    name: cleanName,
    note: cleanNote,
    inMs: range.inMs,
    outMs: range.outMs,
    favorite: input.favorite ?? (existingIdx >= 0 ? bookmarks[existingIdx].favorite : false),
  };
  if (existingIdx >= 0) {
    const next = [...bookmarks];
    next[existingIdx] = nextItem;
    return {
      ok: true,
      bookmarks: sortSourceBookmarks(next),
      updated: true,
      bookmark: nextItem,
    };
  }
  return {
    ok: true,
    bookmarks: sortSourceBookmarks([...bookmarks, nextItem]),
    updated: false,
    bookmark: nextItem,
  };
}

export function toggleFavoriteSourceBookmark(
  bookmarks: readonly SourceMonitorBookmark[],
  name: string,
): readonly SourceMonitorBookmark[] {
  return sortSourceBookmarks(
    bookmarks.map((b) => (b.name === name ? { ...b, favorite: !b.favorite } : b)),
  );
}

export function deleteSourceBookmark(
  bookmarks: readonly SourceMonitorBookmark[],
  name: string,
): { readonly bookmarks: readonly SourceMonitorBookmark[]; readonly deleted: boolean } {
  const next = bookmarks.filter((b) => b.name !== name);
  return { bookmarks: next, deleted: next.length !== bookmarks.length };
}

function makeUniqueBookmarkName(baseName: string, usedNames: ReadonlySet<string>): string {
  let idx = 2;
  while (idx < 1000) {
    const candidate = `${baseName} (${idx})`;
    if (!usedNames.has(candidate)) return candidate;
    idx += 1;
  }
  return `${baseName} (${Date.now()})`;
}

/** 素材 ID ごとに完全分離された専用 Undo/Redo 履歴（最大 50 段階） */
export interface SourceMonitorHistoryEntry {
  past: SourceMonitorHistorySnapshot[];
  future: SourceMonitorHistorySnapshot[];
}

export function pushAssetHistory(
  map: Map<string, SourceMonitorHistoryEntry>,
  assetId: string,
  prevSnapshot: SourceMonitorHistorySnapshot,
): { readonly past: number; readonly future: number } {
  const entry = map.get(assetId) ?? { past: [], future: [] };
  const snapshotCopy: SourceMonitorHistorySnapshot = {
    inMs: prevSnapshot.inMs,
    outMs: prevSnapshot.outMs,
    bookmarks: cloneBookmarks(prevSnapshot.bookmarks),
  };
  entry.past = [...entry.past, snapshotCopy];
  if (entry.past.length > SOURCE_MONITOR_HISTORY_LIMIT) {
    entry.past.splice(0, entry.past.length - SOURCE_MONITOR_HISTORY_LIMIT);
  }
  entry.future = [];
  map.set(assetId, entry);
  return { past: entry.past.length, future: 0 };
}

export function undoAssetHistory(
  map: Map<string, SourceMonitorHistoryEntry>,
  assetId: string,
  currentSnapshot: SourceMonitorHistorySnapshot,
): {
  readonly restored: SourceMonitorHistorySnapshot | null;
  readonly counts: { readonly past: number; readonly future: number };
} {
  const entry = map.get(assetId);
  if (!entry || entry.past.length === 0) {
    return {
      restored: null,
      counts: { past: entry?.past.length ?? 0, future: entry?.future.length ?? 0 },
    };
  }
  const prev = entry.past[entry.past.length - 1];
  entry.past = entry.past.slice(0, -1);
  entry.future = [
    {
      inMs: currentSnapshot.inMs,
      outMs: currentSnapshot.outMs,
      bookmarks: cloneBookmarks(currentSnapshot.bookmarks),
    },
    ...entry.future,
  ].slice(0, SOURCE_MONITOR_HISTORY_LIMIT);
  return {
    restored: prev,
    counts: { past: entry.past.length, future: entry.future.length },
  };
}

export function redoAssetHistory(
  map: Map<string, SourceMonitorHistoryEntry>,
  assetId: string,
  currentSnapshot: SourceMonitorHistorySnapshot,
): {
  readonly restored: SourceMonitorHistorySnapshot | null;
  readonly counts: { readonly past: number; readonly future: number };
} {
  const entry = map.get(assetId);
  if (!entry || entry.future.length === 0) {
    return {
      restored: null,
      counts: { past: entry?.past.length ?? 0, future: entry?.future.length ?? 0 },
    };
  }
  const next = entry.future[0];
  entry.future = entry.future.slice(1);
  entry.past = [
    ...entry.past,
    {
      inMs: currentSnapshot.inMs,
      outMs: currentSnapshot.outMs,
      bookmarks: cloneBookmarks(currentSnapshot.bookmarks),
    },
  ].slice(-SOURCE_MONITOR_HISTORY_LIMIT);
  return {
    restored: next,
    counts: { past: entry.past.length, future: entry.future.length },
  };
}

/** Markdown 形式のロギング・サブクリップ表を書き出す（内部 ID 非露出） */
export function exportSourceMonitorLogMarkdown(
  assetName: string,
  bookmarks: readonly SourceMonitorBookmark[],
  fps = 30,
): SourceMonitorExportResult {
  const list = sortSourceBookmarks(bookmarks);
  if (list.length === 0) {
    return { ok: false, message: "書き出せる見どころ区間がありません。先に保存してください。" };
  }
  const cleanAsset = stripControlChars(assetName).trim() || "素材";
  const lines = [
    `# 見どころ区間ロギング表（${cleanAsset}）`,
    "",
    "| 区分 | 名前 | 開始 | 終了 | 尺 | メモ |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const b of list) {
    const dur = Math.max(0, b.outMs - b.inMs);
    const star = b.favorite ? "★" : "通常";
    const safeName = stripControlChars(b.name).replace(/\|/g, "\\|");
    const safeNote = stripControlChars(b.note).replace(/\|/g, "\\|");
    lines.push(
      `| ${star} | ${safeName} | ${formatTimecode(b.inMs, fps)} | ${formatTimecode(b.outMs, fps)} | ${formatSourceDurationShort(dur)} | ${safeNote} |`,
    );
  }
  return { ok: true, text: lines.join("\n"), count: list.length };
}

/** CSV 形式（UTF-8 BOM＋RFC4180＋数式防御）のロギング・サブクリップ表を書き出す */
export function exportSourceMonitorLogCsv(
  assetName: string,
  bookmarks: readonly SourceMonitorBookmark[],
  fps = 30,
): SourceMonitorExportResult {
  const list = sortSourceBookmarks(bookmarks);
  if (list.length === 0) {
    return { ok: false, message: "書き出せる見どころ区間がありません。先に保存してください。" };
  }
  const cleanAsset = stripControlChars(assetName).trim() || "素材";
  const rows = [
    ["素材名", "区分", "名前", "開始", "終了", "尺(ms)", "メモ"].map(escapeCsvCell).join(","),
  ];
  for (const b of list) {
    const dur = Math.max(0, b.outMs - b.inMs);
    rows.push(
      [
        cleanAsset,
        b.favorite ? "★" : "通常",
        b.name,
        formatTimecode(b.inMs, fps),
        formatTimecode(b.outMs, fps),
        String(dur),
        b.note,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return { ok: true, text: `${CSV_UTF8_BOM}${rows.join("\r\n")}`, count: list.length };
}

/** JSON 共有パック（内部 ID 非露出）を書き出す */
export function exportSourceMonitorLogJson(
  assetName: string,
  bookmarks: readonly SourceMonitorBookmark[],
): SourceMonitorExportResult {
  const list = sortSourceBookmarks(bookmarks);
  if (list.length === 0) {
    return { ok: false, message: "書き出せる見どころ区間がありません。先に保存してください。" };
  }
  const payload = {
    schema: SOURCE_MONITOR_LOG_PACK_SCHEMA,
    version: SOURCE_MONITOR_LOG_PACK_VERSION,
    assetName: stripControlChars(assetName).trim() || "素材",
    bookmarks: list.map((b) => ({
      name: stripControlChars(b.name).trim().slice(0, 60),
      note: stripControlChars(b.note).trim().slice(0, 200),
      inMs: Math.max(0, Math.round(b.inMs)),
      outMs: Math.max(0, Math.round(b.outMs)),
      favorite: Boolean(b.favorite),
    })),
  };
  return { ok: true, text: JSON.stringify(payload, null, 2), count: list.length };
}

/** JSON 共有パックを安全に取り込む（重複 3 方針・時刻クランプ/逆転補正・制御文字除去・破損防御） */
export function importSourceMonitorLogPack(
  rawJson: string,
  existingBookmarks: readonly SourceMonitorBookmark[],
  durationMs: number,
  policy: SourceMonitorImportPolicy,
): SourceMonitorImportResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, message: "取り込む JSON テキストが空です。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, message: "JSON の形式が壊れています。内容を確認してください。" };
  }
  if (!isRecord(parsed)) {
    return { ok: false, message: "共有データの形式が不正です。" };
  }
  if (
    parsed.schema !== SOURCE_MONITOR_LOG_PACK_SCHEMA ||
    parsed.version !== SOURCE_MONITOR_LOG_PACK_VERSION
  ) {
    return {
      ok: false,
      message:
        "対応していない共有データ形式です（ソースモニター見どころ区間パック v1 を指定してください）。",
    };
  }
  if (!Array.isArray(parsed.bookmarks)) {
    return { ok: false, message: "共有データ内の bookmarks 配列が見つかりません。" };
  }

  const next = [...existingBookmarks];
  const usedNames = new Set(next.map((b) => b.name));

  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let renamed = 0;
  let normalized = 0;
  let invalid = 0;

  for (const rawItem of parsed.bookmarks) {
    if (!isRecord(rawItem)) {
      invalid += 1;
      continue;
    }
    const nameRes = sanitizeText(rawItem.name, 60);
    if (!nameRes.value) {
      invalid += 1;
      continue;
    }
    if (nameRes.changed) normalized += 1;
    const noteRes = sanitizeText(rawItem.note, 200);
    if (noteRes.changed) normalized += 1;
    const fav = rawItem.favorite === true;
    if (rawItem.favorite !== undefined && typeof rawItem.favorite !== "boolean") {
      normalized += 1;
    }
    const range = normalizeRange(rawItem.inMs, rawItem.outMs, durationMs);
    if (range.changed) normalized += 1;

    const existingIdx = next.findIndex((b) => b.name === nameRes.value);
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        next[existingIdx] = {
          name: nameRes.value,
          note: noteRes.value,
          inMs: range.inMs,
          outMs: range.outMs,
          favorite: fav,
        };
        overwritten += 1;
        continue;
      }
      const uniqueName = makeUniqueBookmarkName(nameRes.value, usedNames);
      usedNames.add(uniqueName);
      next.push({
        name: uniqueName,
        note: noteRes.value,
        inMs: range.inMs,
        outMs: range.outMs,
        favorite: fav,
      });
      renamed += 1;
      added += 1;
      continue;
    }

    usedNames.add(nameRes.value);
    next.push({
      name: nameRes.value,
      note: noteRes.value,
      inMs: range.inMs,
      outMs: range.outMs,
      favorite: fav,
    });
    added += 1;
  }

  return {
    ok: true,
    bookmarks: sortSourceBookmarks(next),
    summary: { added, overwritten, skipped, renamed, normalized, invalid },
  };
}
