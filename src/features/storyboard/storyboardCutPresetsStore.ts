import type { StoryboardCut } from "./storyboardEngine";

export type CutImportPolicy = "skip" | "overwrite" | "rename";
export type CutExportFormat = "markdown" | "csv" | "json";

export interface CutDirectionPayload {
  durationMs: number;
  dialogue: string;
  directionNotes: string;
  audioLabel: string;
}

export interface StoryboardCutPreset {
  id: string;
  name: string;
  memo: string;
  favorite: boolean;
  builtIn: boolean;
  createdAtIso: string;
  updatedAtIso: string;
  payload: CutDirectionPayload;
}

export interface CutAbSnapshot {
  label: string;
  capturedAtIso: string;
  payload: CutDirectionPayload;
}

export interface CutAbDiff {
  durationDeltaMs: number;
  changedCount: number;
  summary: string;
}

export interface CutHistoryState<T> {
  past: T[];
  present: T;
  future: T[];
}

export interface CutStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface CutPresetMutationResult {
  ok: boolean;
  presets: StoryboardCutPreset[];
  message: string;
  affectedId?: string;
}

export interface CutJsonImportResult {
  ok: boolean;
  presets: StoryboardCutPreset[];
  added: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  warnings: string[];
  message: string;
}

export const CUT_PRESETS_STORAGE_KEY = "shitateya.storyboardCut.presets.v1";
export const CUT_CLIPBOARD_STORAGE_KEY = "shitateya.storyboardCut.clipboard.v1";
export const MAX_CUT_HISTORY = 50;
export const MAX_CUT_NAME_LEN = 40;
export const MAX_CUT_MEMO_LEN = 120;
export const MAX_CUT_TEXT_LEN = 500;
export const CUT_DURATION_MIN_MS = 300;
export const CUT_DURATION_MAX_MS = 600_000;
export const CUT_PACK_SCHEMA = "shitateya.storyboard-cut-pack";
export const CUT_PACK_VERSION = 1;

const BUILT_IN_TS = "2026-01-01T00:00:00.000Z";
const INTERNAL_ID_OR_PATH_PATTERN =
  /\b(?:wb|cut|char|track|clip|proj|preset|node|asset)_[a-zA-Z0-9_-]+|\/home\/[^\s"'`]+|\/Users\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+|file:\/\/[^\s"'`]+/g;

let memoryClipboard: CutDirectionPayload | null = null;

export const BUILT_IN_CUT_PRESETS: readonly StoryboardCutPreset[] = [
  {
    id: "builtin-intro-long",
    name: "導入ロング",
    memo: "引きの固定カメラで状況と時間帯を提示",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      durationMs: 4000,
      dialogue: "",
      directionNotes: "引きの固定カメラで状況と時間帯を提示。1秒の間を置いて次カットへ。",
      audioLabel: "環境音・静かな導入BGM",
    },
  },
  {
    id: "builtin-dialogue-bust",
    name: "会話バスト",
    memo: "人物の表情と視線を安定させた会話標準カット",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      durationMs: 3000,
      dialogue: "",
      directionNotes: "人物の表情中心・目線を安定させた中寄り。セリフ末尾0.3秒の余韻。",
      audioLabel: "会話マイク・ルームトーン",
    },
  },
  {
    id: "builtin-reaction-close",
    name: "リアクション寄り",
    memo: "感情変化を素早く見せる短尺クローズアップ",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      durationMs: 1800,
      dialogue: "",
      directionNotes: "わずかに寄りながら感情変化を強調。切替直前に短い間。",
      audioLabel: "息遣い・効果音控えめ",
    },
  },
  {
    id: "builtin-eyecatch-transition",
    name: "転換アイキャッチ",
    memo: "章の切れ目や場面転換でテンポを整える型",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      durationMs: 2200,
      dialogue: "",
      directionNotes: "パンまたは素早いズームで場面転換。明瞭な切り替え合図。",
      audioLabel: "トランジションSE・ジングル",
    },
  },
];

const BUILT_IN_NAMES = new Set(BUILT_IN_CUT_PRESETS.map((p) => p.name.toLowerCase()));

function getDefaultStorage(): CutStorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return (globalThis as { localStorage?: CutStorageLike }).localStorage ?? null;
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

export function sanitizeCutText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw)
    .replace(INTERNAL_ID_OR_PATH_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function hasCutInternalLeak(text: string): boolean {
  INTERNAL_ID_OR_PATH_PATTERN.lastIndex = 0;
  return INTERNAL_ID_OR_PATH_PATTERN.test(text);
}

export function sanitizeCutPayload(raw: unknown): CutDirectionPayload {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const durationMs = Math.round(
    clampFinite(obj.durationMs, CUT_DURATION_MIN_MS, CUT_DURATION_MAX_MS, 3000),
  );
  return {
    durationMs,
    dialogue: sanitizeCutText(obj.dialogue, MAX_CUT_TEXT_LEN),
    directionNotes: sanitizeCutText(obj.directionNotes, MAX_CUT_TEXT_LEN),
    audioLabel: sanitizeCutText(obj.audioLabel, MAX_CUT_MEMO_LEN),
  };
}

export function extractPayloadFromCut(cut: StoryboardCut): CutDirectionPayload {
  return sanitizeCutPayload({
    durationMs: cut.durationMs,
    dialogue: cut.dialogue,
    directionNotes: cut.directionNotes,
    audioLabel: cut.audioAttachment?.label ?? "",
  });
}

export function isCutPayloadEqual(a: CutDirectionPayload, b: CutDirectionPayload): boolean {
  return (
    a.durationMs === b.durationMs &&
    a.dialogue === b.dialogue &&
    a.directionNotes === b.directionNotes &&
    a.audioLabel === b.audioLabel
  );
}

export function formatCutPayloadSummary(payload: CutDirectionPayload): string {
  const sec = (payload.durationMs / 1000).toFixed(1);
  const parts = [`${sec}s`];
  if (payload.audioLabel) parts.push(`音:${payload.audioLabel.slice(0, 12)}`);
  if (payload.dialogue) parts.push("セリフ有");
  return parts.join(" · ");
}

export function createInitialCutPresets(): StoryboardCutPreset[] {
  return BUILT_IN_CUT_PRESETS.map((p) => ({ ...p, payload: { ...p.payload } }));
}

function makePresetId(name: string, idx: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 16);
  return `sb-${slug || "cut"}-${Date.now().toString(36)}-${idx}`;
}

export function loadCutPresets(storage?: CutStorageLike | null): StoryboardCutPreset[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  const base = createInitialCutPresets();
  if (!store) return base;
  try {
    const raw = store.getItem(CUT_PRESETS_STORAGE_KEY);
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
    const customList: StoryboardCutPreset[] = [];
    const seen = new Set(BUILT_IN_NAMES);
    if (Array.isArray(data.custom)) {
      data.custom.forEach((item, idx) => {
        if (!item || typeof item !== "object") return;
        const rec = item as Record<string, unknown>;
        const name = sanitizeCutText(rec.name, MAX_CUT_NAME_LEN);
        if (!name || seen.has(name.toLowerCase())) return;
        seen.add(name.toLowerCase());
        const safeId =
          typeof rec.id === "string" && rec.id.startsWith("sb-") ? rec.id : makePresetId(name, idx);
        const createdAtIso =
          typeof rec.createdAtIso === "string" ? rec.createdAtIso : new Date().toISOString();
        customList.push({
          id: safeId,
          name,
          memo: sanitizeCutText(rec.memo, MAX_CUT_MEMO_LEN),
          favorite: Boolean(rec.favorite) || favSet.has(safeId),
          builtIn: false,
          createdAtIso,
          updatedAtIso: typeof rec.updatedAtIso === "string" ? rec.updatedAtIso : createdAtIso,
          payload: sanitizeCutPayload(rec.payload),
        });
      });
    }
    return [...customList, ...mergedBuiltIns];
  } catch {
    return base;
  }
}

export function saveCutPresets(
  presets: readonly StoryboardCutPreset[],
  storage?: CutStorageLike | null,
): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const custom = presets.filter((p) => !p.builtIn);
    const favoriteIds = presets.filter((p) => p.favorite).map((p) => p.id);
    store.setItem(CUT_PRESETS_STORAGE_KEY, JSON.stringify({ version: 1, custom, favoriteIds }));
    return true;
  } catch {
    return false;
  }
}

export function addCutPreset(
  presets: readonly StoryboardCutPreset[],
  input: { name: string; memo: string; payload: CutDirectionPayload },
): CutPresetMutationResult {
  const name = sanitizeCutText(input.name, MAX_CUT_NAME_LEN);
  if (!name) {
    return { ok: false, presets: [...presets], message: "テンプレート名を入力してください。" };
  }
  if (BUILT_IN_NAMES.has(name.toLowerCase())) {
    return {
      ok: false,
      presets: [...presets],
      message: `「${name}」は既定テンプレート名のため上書きできません。`,
    };
  }
  const memo = sanitizeCutText(input.memo, MAX_CUT_MEMO_LEN);
  const payload = sanitizeCutPayload(input.payload);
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
      message: `テンプレート「${name}」を更新しました。`,
    };
  }
  const created: StoryboardCutPreset = {
    id: makePresetId(name, presets.length + 1),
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
    message: `テンプレート「${name}」を保存しました。`,
  };
}

export function toggleFavoriteCutPreset(
  presets: readonly StoryboardCutPreset[],
  id: string,
): CutPresetMutationResult {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, presets: [...presets], message: "対象テンプレートが見つかりません。" };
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

export function deleteCutPreset(
  presets: readonly StoryboardCutPreset[],
  id: string,
): CutPresetMutationResult {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, presets: [...presets], message: "対象テンプレートが見つかりません。" };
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
    message: `テンプレート「${target.name}」を削除しました。`,
  };
}

export function filterAndSortCutPresets(
  presets: readonly StoryboardCutPreset[],
  query: string,
): StoryboardCutPreset[] {
  const q = sanitizeCutText(query, MAX_CUT_NAME_LEN).toLowerCase();
  const filtered = q
    ? presets.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.memo.toLowerCase().includes(q) ||
          p.payload.directionNotes.toLowerCase().includes(q),
      )
    : [...presets];
  return [...filtered].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? 1 : -1;
    return 0;
  });
}

export function saveCutClipboard(
  payload: CutDirectionPayload,
  storage?: CutStorageLike | null,
): CutDirectionPayload {
  const safe = sanitizeCutPayload(payload);
  memoryClipboard = safe;
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(CUT_CLIPBOARD_STORAGE_KEY, JSON.stringify({ version: 1, payload: safe }));
    } catch {
      // keep memory fallback
    }
  }
  return safe;
}

export function loadCutClipboard(storage?: CutStorageLike | null): CutDirectionPayload | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      const raw = store.getItem(CUT_CLIPBOARD_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && "payload" in parsed) {
          return sanitizeCutPayload((parsed as { payload: unknown }).payload);
        }
      }
    } catch {
      // fall through to memory fallback
    }
  }
  return memoryClipboard ? sanitizeCutPayload(memoryClipboard) : null;
}

export function captureCutSnapshot(label: string, payload: CutDirectionPayload): CutAbSnapshot {
  return {
    label: sanitizeCutText(label, 16) || "案",
    capturedAtIso: new Date().toISOString(),
    payload: sanitizeCutPayload(payload),
  };
}

export function computeCutAbDiff(
  a: CutAbSnapshot | null,
  b: CutAbSnapshot | null,
): CutAbDiff | null {
  if (!a || !b) return null;
  const durationDeltaMs = b.payload.durationMs - a.payload.durationMs;
  const changedCount =
    (Math.abs(durationDeltaMs) > 0 ? 1 : 0) +
    (a.payload.dialogue !== b.payload.dialogue ? 1 : 0) +
    (a.payload.directionNotes !== b.payload.directionNotes ? 1 : 0) +
    (a.payload.audioLabel !== b.payload.audioLabel ? 1 : 0);
  const deltaSec = (durationDeltaMs / 1000).toFixed(1);
  return {
    durationDeltaMs,
    changedCount,
    summary: `尺差 ${durationDeltaMs >= 0 ? "+" : ""}${deltaSec}s / 変更${changedCount}項目`,
  };
}

export function createCutHistory<T>(initial: T): CutHistoryState<T> {
  return { past: [], present: initial, future: [] };
}

export function pushCutHistory(
  history: CutHistoryState<CutDirectionPayload>,
  next: CutDirectionPayload,
  maxSteps: number = MAX_CUT_HISTORY,
): CutHistoryState<CutDirectionPayload> {
  const safeNext = sanitizeCutPayload(next);
  if (isCutPayloadEqual(history.present, safeNext)) return history;
  const limit = Math.max(1, Math.floor(clampFinite(maxSteps, 1, 200, MAX_CUT_HISTORY)));
  const past = [...history.past, { ...history.present }];
  const trimmed = past.length > limit ? past.slice(past.length - limit) : past;
  return { past: trimmed, present: safeNext, future: [] };
}

export function undoCutHistory<T>(history: CutHistoryState<T>): CutHistoryState<T> {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
  };
}

export function redoCutHistory<T>(history: CutHistoryState<T>): CutHistoryState<T> {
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

export interface CutExportInput {
  cutCode: string;
  cutTitle: string;
  payload: CutDirectionPayload;
  presets: readonly StoryboardCutPreset[];
  snapshotA?: CutAbSnapshot | null;
  snapshotB?: CutAbSnapshot | null;
}

export function buildCutMarkdownReport(input: CutExportInput): string {
  const safeCode = sanitizeCutText(input.cutCode, 24) || "カット";
  const safeTitle = sanitizeCutText(input.cutTitle, 60) || "無題";
  const p = sanitizeCutPayload(input.payload);
  const lines: string[] = [
    `# カット演出表：${safeCode} ${safeTitle}`,
    "",
    `- 採用尺: ${(p.durationMs / 1000).toFixed(1)} 秒`,
    `- セリフ / ナレーション: ${p.dialogue || "（なし）"}`,
    `- 演出指示: ${p.directionNotes || "（なし）"}`,
    `- 仮音声メモ: ${p.audioLabel || "（なし）"}`,
  ];
  const diff = computeCutAbDiff(input.snapshotA ?? null, input.snapshotB ?? null);
  if (diff) {
    lines.push(`- 2案比較 (A→B): ${diff.summary}`);
  }
  const custom = input.presets.filter((x) => !x.builtIn);
  if (custom.length > 0) {
    lines.push("", "## 独自演出テンプレート", "");
    for (const item of custom) {
      lines.push(
        `- ${item.favorite ? "★ " : ""}${item.name}（${formatCutPayloadSummary(item.payload)}）${item.memo ? ` — ${item.memo}` : ""}`,
      );
    }
  }
  return lines.join("\n").replace(INTERNAL_ID_OR_PATH_PATTERN, "");
}

export function buildCutCsvReport(input: CutExportInput): string {
  const p = sanitizeCutPayload(input.payload);
  const rows: string[] = [
    ["種別", "名称", "尺(秒)", "演出指示", "セリフ・音声"].map(escapeCsvCell).join(","),
    [
      "現在カット",
      `${sanitizeCutText(input.cutCode, 24)} ${sanitizeCutText(input.cutTitle, 40)}`.trim(),
      (p.durationMs / 1000).toFixed(1),
      p.directionNotes,
      [p.dialogue, p.audioLabel ? `音:${p.audioLabel}` : ""].filter(Boolean).join(" / "),
    ]
      .map(escapeCsvCell)
      .join(","),
  ];
  for (const item of input.presets.filter((x) => !x.builtIn)) {
    rows.push(
      [
        "独自テンプレート",
        item.name,
        (item.payload.durationMs / 1000).toFixed(1),
        item.payload.directionNotes,
        item.memo || item.payload.audioLabel,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\r\n")}`;
}

export function buildCutJsonPack(input: CutExportInput): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const customPresets = input.presets
    .filter((p) => !p.builtIn)
    .map((p) => ({
      name: sanitizeCutText(p.name, MAX_CUT_NAME_LEN),
      memo: sanitizeCutText(p.memo, MAX_CUT_MEMO_LEN),
      favorite: Boolean(p.favorite),
      payload: sanitizeCutPayload(p.payload),
    }));
  const pack = {
    schema: CUT_PACK_SCHEMA,
    version: CUT_PACK_VERSION,
    exportedAtIso: new Date().toISOString(),
    currentCut: {
      code: sanitizeCutText(input.cutCode, 24),
      title: sanitizeCutText(input.cutTitle, 60),
      payload: sanitizeCutPayload(input.payload),
    },
    presets: customPresets,
  };
  return {
    json: JSON.stringify(pack, null, 2),
    customCount: customPresets.length,
    warning:
      customPresets.length === 0
        ? "独自演出テンプレートが 0 件のため、現在のカット内容のみ書き出しました。"
        : null,
  };
}

function makeUniqueRenameName(baseName: string, taken: Set<string>): string {
  const trimmed = baseName.slice(0, MAX_CUT_NAME_LEN - 4).trim() || "テンプレート";
  for (let n = 2; n < 1000; n++) {
    const candidate = `${trimmed} (${n})`.slice(0, MAX_CUT_NAME_LEN);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${trimmed} 新規`.slice(0, MAX_CUT_NAME_LEN);
}

export function importCutJsonPack(
  rawJson: string,
  existingPresets: readonly StoryboardCutPreset[],
  policy: CutImportPolicy,
): CutJsonImportResult {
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
  if (obj.schema !== CUT_PACK_SCHEMA || obj.version !== CUT_PACK_VERSION) {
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
      message: "共有パックにテンプレート一覧が含まれていません。",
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
    const rawName = sanitizeCutText(rec.name, MAX_CUT_NAME_LEN);
    if (!rawName) {
      skipped += 1;
      warnings.push(`${idx + 1}件目は名前が空のため除外しました。`);
      return;
    }
    const memo = sanitizeCutText(rec.memo, MAX_CUT_MEMO_LEN);
    const payload = sanitizeCutPayload(rec.payload);
    const favorite = Boolean(rec.favorite);

    if (BUILT_IN_NAMES.has(rawName.toLowerCase())) {
      if (policy === "rename") {
        const finalName = makeUniqueRenameName(rawName, taken);
        taken.add(finalName.toLowerCase());
        next = [
          {
            id: makePresetId(finalName, idx),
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
            id: makePresetId(finalName, idx),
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
        id: makePresetId(rawName, idx),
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
    message: `JSON 取り込み完了：${parts.length > 0 ? parts.join(" / ") : "変更なし"}。`,
  };
}
