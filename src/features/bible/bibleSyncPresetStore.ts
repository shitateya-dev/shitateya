import type { BibleSyncEntrySnapshot, BibleSyncProposal, BibleVisibility } from "./bibleSyncEngine";

export type BibleSyncImportPolicy = "skip" | "overwrite" | "rename";
export type BibleSyncExportFormat = "markdown" | "csv" | "json";
export type BibleSyncVisibilityFilter = "all" | BibleVisibility;

export interface BibleSyncScopePayload {
  selectedTitles: string[];
  includeInternalNotes: boolean;
}

export interface BibleSyncScopePreset {
  id: string;
  name: string;
  memo: string;
  favorite: boolean;
  builtIn: boolean;
  createdAtIso: string;
  updatedAtIso: string;
  payload: BibleSyncScopePayload;
}

export interface BibleSyncAbSnapshot {
  label: string;
  capturedAtIso: string;
  payload: BibleSyncScopePayload;
}

export interface BibleSyncAbDiff {
  countDelta: number;
  changedCount: number;
  summary: string;
}

export interface BibleSyncHistoryState<T> {
  past: T[];
  present: T;
  future: T[];
}

export interface BibleSyncStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface BibleSyncMutationResult {
  ok: boolean;
  presets: BibleSyncScopePreset[];
  message: string;
  affectedId?: string;
}

export interface BibleSyncImportResult {
  ok: boolean;
  presets: BibleSyncScopePreset[];
  added: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  warnings: string[];
  message: string;
}

export const BIBLE_SYNC_SCOPES_STORAGE_KEY = "shitateya.bibleSync.scopes.v1";
export const BIBLE_SYNC_PACK_SCHEMA = "shitateya.bible-sync-pack";
export const BIBLE_SYNC_PACK_VERSION = 1;
export const MAX_BIBLE_SYNC_HISTORY = 50;
export const MAX_BIBLE_SYNC_NAME_LEN = 40;
export const MAX_BIBLE_SYNC_MEMO_LEN = 120;
export const MAX_BIBLE_SYNC_TITLES = 60;

const BUILT_IN_TS = "2026-01-01T00:00:00.000Z";
const INTERNAL_ID_OR_PATH_PATTERN =
  /\b(?:wb|cut|char|track|clip|proj|preset|node|asset|trk|bus|prop)_[a-zA-Z0-9_-]+|\/home\/[^\s"'`]+|\/Users\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+|file:\/\/[^\s"'`]+/g;

const VISIBILITY_LABELS: Record<BibleVisibility, string> = {
  public: "公開可",
  internal: "内部メモ",
  restricted: "非公開・制限",
};

const PROPOSAL_STATUS_LABELS: Record<BibleSyncProposal["status"], string> = {
  pending: "確認待ち",
  applied: "採用済み",
  rejected: "却下",
  undone: "取り消し済み",
  conflicted: "要再確認（競合）",
};

export const BUILT_IN_BIBLE_SYNC_SCOPES: readonly BibleSyncScopePreset[] = [
  {
    id: "builtin-safe-clear",
    name: "安全全解除（既定）",
    memo: "外部送信対象をすべて外し、内部メモも除外した安全状態",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      selectedTitles: [],
      includeInternalNotes: false,
    },
  },
];

const BUILT_IN_NAMES = new Set(BUILT_IN_BIBLE_SYNC_SCOPES.map((p) => p.name.toLowerCase()));

function getDefaultStorage(): BibleSyncStorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return (globalThis as { localStorage?: BibleSyncStorageLike }).localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += (code >= 0 && code <= 31) || code === 127 ? " " : raw[i];
  }
  return out;
}

export function sanitizeBibleSyncText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw)
    .replace(INTERNAL_ID_OR_PATH_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function hasBibleSyncInternalLeak(text: string): boolean {
  INTERNAL_ID_OR_PATH_PATTERN.lastIndex = 0;
  return INTERNAL_ID_OR_PATH_PATTERN.test(text);
}

export function sanitizeBibleSyncScopePayload(raw: unknown): BibleSyncScopePayload {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const seen = new Set<string>();
  const selectedTitles: string[] = [];
  if (Array.isArray(obj.selectedTitles)) {
    for (const item of obj.selectedTitles) {
      if (selectedTitles.length >= MAX_BIBLE_SYNC_TITLES) break;
      const cleaned = sanitizeBibleSyncText(item, 60);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      selectedTitles.push(cleaned);
    }
  }
  return {
    selectedTitles,
    includeInternalNotes: Boolean(obj.includeInternalNotes),
  };
}

function clonePayload(p: BibleSyncScopePayload): BibleSyncScopePayload {
  return {
    selectedTitles: [...p.selectedTitles],
    includeInternalNotes: p.includeInternalNotes,
  };
}

export function isBibleSyncPayloadEqual(
  a: BibleSyncScopePayload,
  b: BibleSyncScopePayload,
): boolean {
  if (a.includeInternalNotes !== b.includeInternalNotes) return false;
  if (a.selectedTitles.length !== b.selectedTitles.length) return false;
  const setA = new Set(a.selectedTitles);
  return b.selectedTitles.every((t) => setA.has(t));
}

export function formatBibleSyncScopeSummary(payload: BibleSyncScopePayload): string {
  return `対象 ${payload.selectedTitles.length}件 · 内部メモ${payload.includeInternalNotes ? "含める" : "除外"}`;
}

export function filterBibleSyncEntries(
  entries: readonly BibleSyncEntrySnapshot[],
  query: string,
  visibilityFilter: BibleSyncVisibilityFilter,
): BibleSyncEntrySnapshot[] {
  const q = sanitizeBibleSyncText(query, 60).toLowerCase();
  return entries.filter((entry) => {
    if (visibilityFilter !== "all" && entry.visibility !== visibilityFilter) return false;
    if (!q) return true;
    return (
      entry.title.toLowerCase().includes(q) ||
      entry.summary.toLowerCase().includes(q) ||
      (entry.disambiguationTag?.toLowerCase().includes(q) ?? false)
    );
  });
}

export function createInitialBibleSyncScopes(): BibleSyncScopePreset[] {
  return BUILT_IN_BIBLE_SYNC_SCOPES.map((p) => ({ ...p, payload: clonePayload(p.payload) }));
}

function makeScopeId(name: string, idx: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 16);
  return `scope-${slug || "sync"}-${Date.now().toString(36)}-${idx}`;
}

export function loadBibleSyncScopes(storage?: BibleSyncStorageLike | null): BibleSyncScopePreset[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  const base = createInitialBibleSyncScopes();
  if (!store) return base;
  try {
    const raw = store.getItem(BIBLE_SYNC_SCOPES_STORAGE_KEY);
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
    const customList: BibleSyncScopePreset[] = [];
    const seen = new Set(BUILT_IN_NAMES);
    if (Array.isArray(data.custom)) {
      data.custom.forEach((item, idx) => {
        if (!item || typeof item !== "object") return;
        const rec = item as Record<string, unknown>;
        const name = sanitizeBibleSyncText(rec.name, MAX_BIBLE_SYNC_NAME_LEN);
        if (!name || seen.has(name.toLowerCase())) return;
        seen.add(name.toLowerCase());
        const safeId =
          typeof rec.id === "string" && rec.id.startsWith("scope-")
            ? rec.id
            : makeScopeId(name, idx);
        const createdAtIso =
          typeof rec.createdAtIso === "string" ? rec.createdAtIso : new Date().toISOString();
        customList.push({
          id: safeId,
          name,
          memo: sanitizeBibleSyncText(rec.memo, MAX_BIBLE_SYNC_MEMO_LEN),
          favorite: Boolean(rec.favorite) || favSet.has(safeId),
          builtIn: false,
          createdAtIso,
          updatedAtIso: typeof rec.updatedAtIso === "string" ? rec.updatedAtIso : createdAtIso,
          payload: sanitizeBibleSyncScopePayload(rec.payload),
        });
      });
    }
    return [...customList, ...mergedBuiltIns];
  } catch {
    return base;
  }
}

export function saveBibleSyncScopes(
  presets: readonly BibleSyncScopePreset[],
  storage?: BibleSyncStorageLike | null,
): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const custom = presets.filter((p) => !p.builtIn);
    const favoriteIds = presets.filter((p) => p.favorite).map((p) => p.id);
    store.setItem(
      BIBLE_SYNC_SCOPES_STORAGE_KEY,
      JSON.stringify({ version: 1, custom, favoriteIds }),
    );
    return true;
  } catch {
    return false;
  }
}

export function addBibleSyncScope(
  presets: readonly BibleSyncScopePreset[],
  input: { name: string; memo: string; payload: BibleSyncScopePayload },
): BibleSyncMutationResult {
  const name = sanitizeBibleSyncText(input.name, MAX_BIBLE_SYNC_NAME_LEN);
  if (!name) {
    return { ok: false, presets: [...presets], message: "スコープ名を入力してください。" };
  }
  if (BUILT_IN_NAMES.has(name.toLowerCase())) {
    return {
      ok: false,
      presets: [...presets],
      message: `「${name}」は既定の安全スコープ名のため上書きできません。`,
    };
  }
  const memo = sanitizeBibleSyncText(input.memo, MAX_BIBLE_SYNC_MEMO_LEN);
  const payload = sanitizeBibleSyncScopePayload(input.payload);
  const nowIso = new Date().toISOString();
  const idx = presets.findIndex((p) => !p.builtIn && p.name.toLowerCase() === name.toLowerCase());
  if (idx >= 0) {
    const existing = presets[idx];
    return {
      ok: true,
      presets: presets.map((p, i) =>
        i === idx ? { ...existing, name, memo, payload, updatedAtIso: nowIso } : p,
      ),
      affectedId: existing.id,
      message: `送信スコープ「${name}」を更新しました。`,
    };
  }
  const created: BibleSyncScopePreset = {
    id: makeScopeId(name, presets.length + 1),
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
    presets: [created, ...presets],
    affectedId: created.id,
    message: `送信スコープ「${name}」を保存しました。`,
  };
}

export function toggleFavoriteBibleSyncScope(
  presets: readonly BibleSyncScopePreset[],
  id: string,
): BibleSyncMutationResult {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, presets: [...presets], message: "対象スコープが見つかりません。" };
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

export function deleteBibleSyncScope(
  presets: readonly BibleSyncScopePreset[],
  id: string,
): BibleSyncMutationResult {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, presets: [...presets], message: "対象スコープが見つかりません。" };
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
    message: `送信スコープ「${target.name}」を削除しました。`,
  };
}

export function filterAndSortBibleSyncScopes(
  presets: readonly BibleSyncScopePreset[],
  query: string,
): BibleSyncScopePreset[] {
  const q = sanitizeBibleSyncText(query, MAX_BIBLE_SYNC_NAME_LEN).toLowerCase();
  const filtered = q
    ? presets.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.memo.toLowerCase().includes(q) ||
          p.payload.selectedTitles.some((t) => t.toLowerCase().includes(q)),
      )
    : [...presets];
  return [...filtered].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? 1 : -1;
    return 0;
  });
}

export function captureBibleSyncSnapshot(
  label: string,
  payload: BibleSyncScopePayload,
): BibleSyncAbSnapshot {
  return {
    label: sanitizeBibleSyncText(label, 16) || "案",
    capturedAtIso: new Date().toISOString(),
    payload: clonePayload(sanitizeBibleSyncScopePayload(payload)),
  };
}

export function computeBibleSyncAbDiff(
  a: BibleSyncAbSnapshot | null,
  b: BibleSyncAbSnapshot | null,
): BibleSyncAbDiff | null {
  if (!a || !b) return null;
  const countDelta = b.payload.selectedTitles.length - a.payload.selectedTitles.length;
  const sig = (list: readonly string[]) => [...list].sort().join("|");
  const changedCount =
    (sig(a.payload.selectedTitles) !== sig(b.payload.selectedTitles) ? 1 : 0) +
    (a.payload.includeInternalNotes !== b.payload.includeInternalNotes ? 1 : 0);
  return {
    countDelta,
    changedCount,
    summary: `件数差 ${countDelta >= 0 ? "+" : ""}${countDelta} / 変更${changedCount}項目`,
  };
}

export function createBibleSyncHistory<T>(initial: T): BibleSyncHistoryState<T> {
  return { past: [], present: initial, future: [] };
}

export function pushBibleSyncHistory(
  history: BibleSyncHistoryState<BibleSyncScopePayload>,
  next: BibleSyncScopePayload,
  maxSteps: number = MAX_BIBLE_SYNC_HISTORY,
): BibleSyncHistoryState<BibleSyncScopePayload> {
  const safeNext = sanitizeBibleSyncScopePayload(next);
  if (isBibleSyncPayloadEqual(history.present, safeNext)) return history;
  const limit = Math.max(1, Math.min(200, Math.floor(maxSteps)));
  const past = [...history.past, clonePayload(history.present)];
  const trimmed = past.length > limit ? past.slice(past.length - limit) : past;
  return { past: trimmed, present: safeNext, future: [] };
}

export function undoBibleSyncHistory<T>(
  history: BibleSyncHistoryState<T>,
): BibleSyncHistoryState<T> {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
  };
}

export function redoBibleSyncHistory<T>(
  history: BibleSyncHistoryState<T>,
): BibleSyncHistoryState<T> {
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

export interface BibleSyncLedgerInput {
  scopeLabel: string;
  entries: readonly BibleSyncEntrySnapshot[];
  currentScope: BibleSyncScopePayload;
  proposals: readonly BibleSyncProposal[];
  presets: readonly BibleSyncScopePreset[];
  snapshotA?: BibleSyncAbSnapshot | null;
  snapshotB?: BibleSyncAbSnapshot | null;
}

function safePublicSummary(entry: BibleSyncEntrySnapshot, includeInternal: boolean): string {
  if (entry.visibility === "restricted") return "（非公開・制限のため本文非表示）";
  if (entry.visibility === "internal" && !includeInternal) return "（内部メモ除外中のため非表示）";
  return sanitizeBibleSyncText(entry.summary, 160) || "（要点未入力）";
}

export function buildBibleSyncMarkdownLedger(input: BibleSyncLedgerInput): string {
  const safeScope = sanitizeBibleSyncText(input.scopeLabel, 60) || "現在の作品";
  const curr = sanitizeBibleSyncScopePayload(input.currentScope);
  const lines: string[] = [
    `# 設定資料 外部連携台帳：${safeScope}`,
    "",
    `- 現在の送信対象数: ${curr.selectedTitles.length} 件`,
    `- 内部メモ含有: ${curr.includeInternalNotes ? "含める" : "除外"}`,
  ];
  const diff = computeBibleSyncAbDiff(input.snapshotA ?? null, input.snapshotB ?? null);
  if (diff) {
    lines.push(`- 2案比較 (A→B): ${diff.summary}`);
  }
  lines.push("", "## 有効設定・公開区分一覧", "");
  if (input.entries.length === 0) {
    lines.push("- （公開可能な設定資料はありません）");
  } else {
    for (const e of input.entries) {
      const selectedMark = curr.selectedTitles.includes(e.title) ? " [送信選択]" : "";
      lines.push(
        `- ${sanitizeBibleSyncText(e.title, 60)}（v${e.adoptedVersionNumber} / ${VISIBILITY_LABELS[e.visibility]}）${selectedMark} — ${safePublicSummary(e, curr.includeInternalNotes)}`,
      );
    }
  }
  if (input.proposals.length > 0) {
    lines.push("", "## 変更提案キュー一覧", "");
    for (const p of input.proposals) {
      lines.push(
        `- [${PROPOSAL_STATUS_LABELS[p.status]}] ${sanitizeBibleSyncText(p.targetTitle, 60)} — ${sanitizeBibleSyncText(p.reason, 80)}`,
      );
    }
  }
  const custom = input.presets.filter((x) => !x.builtIn);
  if (custom.length > 0) {
    lines.push("", "## 独自外部送信スコープ", "");
    for (const item of custom) {
      lines.push(
        `- ${item.favorite ? "★ " : ""}${item.name}（${formatBibleSyncScopeSummary(item.payload)}）${item.memo ? ` — ${item.memo}` : ""}`,
      );
    }
  }
  return lines.join("\n").replace(INTERNAL_ID_OR_PATH_PATTERN, "");
}

export function buildBibleSyncCsvLedger(input: BibleSyncLedgerInput): string {
  const curr = sanitizeBibleSyncScopePayload(input.currentScope);
  const rows: string[] = [
    ["種別", "名称", "公開区分", "版", "送信選択", "概要・備考"].map(escapeCsvCell).join(","),
  ];
  for (const e of input.entries) {
    rows.push(
      [
        "設定資料",
        sanitizeBibleSyncText(e.title, 60),
        VISIBILITY_LABELS[e.visibility],
        `v${e.adoptedVersionNumber}`,
        curr.selectedTitles.includes(e.title) ? "選択中" : "未選択",
        safePublicSummary(e, curr.includeInternalNotes),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const item of input.presets.filter((x) => !x.builtIn)) {
    rows.push(
      [
        "独自スコープ",
        item.name,
        item.payload.includeInternalNotes ? "内部メモ含" : "内部メモ除外",
        "-",
        `${item.payload.selectedTitles.length}件`,
        item.memo,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\r\n")}`;
}

export function buildBibleSyncJsonPack(input: BibleSyncLedgerInput): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const curr = sanitizeBibleSyncScopePayload(input.currentScope);
  const customScopes = input.presets
    .filter((p) => !p.builtIn)
    .map((p) => ({
      name: sanitizeBibleSyncText(p.name, MAX_BIBLE_SYNC_NAME_LEN),
      memo: sanitizeBibleSyncText(p.memo, MAX_BIBLE_SYNC_MEMO_LEN),
      favorite: Boolean(p.favorite),
      payload: sanitizeBibleSyncScopePayload(p.payload),
    }));
  const pack = {
    schema: BIBLE_SYNC_PACK_SCHEMA,
    version: BIBLE_SYNC_PACK_VERSION,
    exportedAtIso: new Date().toISOString(),
    scopeLabel: sanitizeBibleSyncText(input.scopeLabel, 60) || "現在の作品",
    currentScope: curr,
    entries: input.entries.map((e) => ({
      title: sanitizeBibleSyncText(e.title, 60),
      version: e.adoptedVersionNumber,
      visibility: e.visibility,
      summary: safePublicSummary(e, curr.includeInternalNotes),
    })),
    scopes: customScopes,
  };
  return {
    json: JSON.stringify(pack, null, 2),
    customCount: customScopes.length,
    warning:
      customScopes.length === 0
        ? "独自外部送信スコープが 0 件のため、現在の送信設定のみ書き出しました。"
        : null,
  };
}

function makeUniqueRenameName(baseName: string, taken: Set<string>): string {
  const trimmed = baseName.slice(0, MAX_BIBLE_SYNC_NAME_LEN - 4).trim() || "スコープ";
  for (let n = 2; n < 1000; n++) {
    const candidate = `${trimmed} (${n})`.slice(0, MAX_BIBLE_SYNC_NAME_LEN);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${trimmed} 新規`.slice(0, MAX_BIBLE_SYNC_NAME_LEN);
}

export function importBibleSyncJsonPack(
  rawJson: string,
  existingPresets: readonly BibleSyncScopePreset[],
  policy: BibleSyncImportPolicy,
): BibleSyncImportResult {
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
  if (obj.schema !== BIBLE_SYNC_PACK_SCHEMA || obj.version !== BIBLE_SYNC_PACK_VERSION) {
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
  if (!Array.isArray(obj.scopes)) {
    return {
      ok: false,
      presets: [...existingPresets],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "共有パックに送信スコープ一覧が含まれていません。",
    };
  }

  let next = [...existingPresets];
  const taken = new Set(next.map((p) => p.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  const nowIso = new Date().toISOString();

  obj.scopes.forEach((rawItem, idx) => {
    if (!rawItem || typeof rawItem !== "object") {
      skipped += 1;
      warnings.push(`${idx + 1}件目の不正データを除外しました。`);
      return;
    }
    const rec = rawItem as Record<string, unknown>;
    const rawName = sanitizeBibleSyncText(rec.name, MAX_BIBLE_SYNC_NAME_LEN);
    if (!rawName) {
      skipped += 1;
      warnings.push(`${idx + 1}件目は名前が空のため除外しました。`);
      return;
    }
    const memo = sanitizeBibleSyncText(rec.memo, MAX_BIBLE_SYNC_MEMO_LEN);
    const payload = sanitizeBibleSyncScopePayload(rec.payload);
    const favorite = Boolean(rec.favorite);

    if (BUILT_IN_NAMES.has(rawName.toLowerCase())) {
      if (policy === "rename") {
        const finalName = makeUniqueRenameName(rawName, taken);
        taken.add(finalName.toLowerCase());
        next = [
          {
            id: makeScopeId(finalName, idx),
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
          i === existingIdx ? { ...existing, memo, favorite, payload, updatedAtIso: nowIso } : p,
        );
        overwritten += 1;
      } else {
        const finalName = makeUniqueRenameName(rawName, taken);
        taken.add(finalName.toLowerCase());
        next = [
          {
            id: makeScopeId(finalName, idx),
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
        id: makeScopeId(rawName, idx),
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
    presets: next,
    added,
    overwritten,
    renamed,
    skipped,
    warnings,
    message:
      parts.length > 0
        ? `JSON 取り込み完了：${parts.join("・")}。`
        : "取り込む対象スコープはありませんでした。",
  };
}
