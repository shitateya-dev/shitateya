import { PHOTO_GUIDE_PRESETS, type PhotoGuide, type PhotoGuideAxis } from "./guidesAlignmentEngine";

export const GUIDE_LAYOUT_PRESETS_STORAGE_KEY = "shitateya.photo.guideLayoutPresets.v1";
export const GUIDE_LAYOUT_PACK_SCHEMA = "shitateya.photoGuidePack.v1";
export const GUIDE_LAYOUT_HISTORY_MAX = 50;
export const GUIDE_LAYOUT_LABEL_MAX_LEN = 60;
export const GUIDE_LAYOUT_MEMO_MAX_LEN = 200;

export type GuideLayoutImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface GuideLayoutStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface GuideLayoutEntry {
  readonly axis: PhotoGuideAxis;
  readonly positionRatio: number;
}

export interface GuideLayoutPreset {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly guides: readonly GuideLayoutEntry[];
  readonly visible: boolean;
  readonly snapEnabled: boolean;
  readonly favorite: boolean;
  readonly updatedAt: number;
  readonly isCustom: true;
}

export interface LoadGuideLayoutPresetsResult {
  readonly presets: GuideLayoutPreset[];
  readonly recoveredCorruptCount: number;
  readonly storageCorrupt: boolean;
}

export interface GuideLayoutSnapshot {
  readonly guides: readonly GuideLayoutEntry[];
  readonly visible: boolean;
  readonly snapEnabled: boolean;
}

export interface GuideLayoutHistoryState {
  readonly entries: readonly GuideLayoutSnapshot[];
  readonly index: number;
}

export interface GuideLayoutDiffResult {
  readonly count: number;
  readonly fields: readonly (
    | "verticalCount"
    | "horizontalCount"
    | "positions"
    | "visible"
    | "snapEnabled"
  )[];
}

export interface ExportGuideLayoutPackResult {
  readonly ok: boolean;
  readonly json: string;
  readonly error?: string;
}

export interface ImportGuideLayoutSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
}

export interface ImportGuideLayoutPackResult {
  readonly ok: boolean;
  readonly nextPresets: GuideLayoutPreset[];
  readonly summary: ImportGuideLayoutSummary;
  readonly error?: string;
}

const ABSOLUTE_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/[^\s"'`<>]+/gi,
  /(?:^|[\s(])(?:\/(?:Users|home|mnt|tmp|var|etc|opt|root)\/[^\s"'`<>),;]+)/g,
  /[A-Za-z]:\\[^\s"'`<>),;]+/g,
];

let memoryGuideLayoutPresets: GuideLayoutPreset[] = [];

function resolveStorage(explicit?: GuideLayoutStorageLike | null): GuideLayoutStorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to in-memory store
  }
  return null;
}

export function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw[i];
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += " ";
    }
  }
  return out;
}

export function scrubAbsolutePaths(raw: string): string {
  let next = raw;
  for (const pattern of ABSOLUTE_PATH_PATTERNS) {
    next = next.replace(pattern, (match) => {
      const leading = match.startsWith(" ") || match.startsWith("(") ? match[0] : "";
      return `${leading}[path]`;
    });
  }
  return next;
}

export function sanitizeGuideText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = scrubAbsolutePaths(stripControlChars(raw)).replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function isValidGuideAxis(raw: unknown): raw is PhotoGuideAxis {
  return raw === "vertical" || raw === "horizontal";
}

export function isBuiltInGuidePresetId(id: string): boolean {
  return PHOTO_GUIDE_PRESETS.some((preset) => (preset.id as string) === id);
}

export function isBuiltInGuidePresetLabel(label: string): boolean {
  const normalized = label.trim().toLowerCase();
  return PHOTO_GUIDE_PRESETS.some((preset) => preset.label.trim().toLowerCase() === normalized);
}

function parseStrictGuideEntry(raw: unknown): GuideLayoutEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!isValidGuideAxis(obj.axis)) return null;
  const ratio = obj.positionRatio;
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) return null;
  if (ratio < 0 || ratio > 1) return null;
  return {
    axis: obj.axis,
    positionRatio: Math.round(ratio * 1000) / 1000,
  };
}

function generatePresetId(existingIds: ReadonlySet<string>): string {
  let seq = 1;
  let candidate = `guide_custom_${seq}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `guide_custom_${seq}`;
  }
  return candidate;
}

export function sortGuideLayoutPresets(presets: readonly GuideLayoutPreset[]): GuideLayoutPreset[] {
  return [...presets].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return 0;
  });
}

export function filterGuideLayoutPresets(
  presets: readonly GuideLayoutPreset[],
  query: string,
): GuideLayoutPreset[] {
  const ordered = sortGuideLayoutPresets(presets);
  const q = query.trim().toLowerCase();
  if (!q) return ordered;
  return ordered.filter((item) => {
    const countText = `${item.guides.length}本`;
    const axisText = item.guides.map((g) => (g.axis === "vertical" ? "縦" : "横")).join("");
    return (
      item.label.toLowerCase().includes(q) ||
      item.memo.toLowerCase().includes(q) ||
      countText.includes(q) ||
      axisText.includes(q)
    );
  });
}

export function buildGuideLayoutSnapshot(
  guides: readonly PhotoGuide[],
  visible: boolean,
  snapEnabled: boolean,
): GuideLayoutSnapshot {
  return {
    guides: guides.map((g) => ({
      axis: g.axis,
      positionRatio: Math.round(g.positionRatio * 1000) / 1000,
    })),
    visible,
    snapEnabled,
  };
}

function normalizeGuideKey(guides: readonly GuideLayoutEntry[]): string {
  return [...guides]
    .map((g) => `${g.axis}:${g.positionRatio.toFixed(3)}`)
    .sort()
    .join("|");
}

export function areGuideLayoutSnapshotsEqual(
  a: GuideLayoutSnapshot,
  b: GuideLayoutSnapshot,
): boolean {
  if (a.visible !== b.visible || a.snapEnabled !== b.snapEnabled) return false;
  if (a.guides.length !== b.guides.length) return false;
  return normalizeGuideKey(a.guides) === normalizeGuideKey(b.guides);
}

export function loadGuideLayoutPresets(
  storage?: GuideLayoutStorageLike | null,
): LoadGuideLayoutPresetsResult {
  const target = resolveStorage(storage);
  if (!target) {
    return {
      presets: sortGuideLayoutPresets(memoryGuideLayoutPresets.map((item) => ({ ...item }))),
      recoveredCorruptCount: 0,
      storageCorrupt: false,
    };
  }
  try {
    const raw = target.getItem(GUIDE_LAYOUT_PRESETS_STORAGE_KEY);
    if (!raw) {
      return { presets: [], recoveredCorruptCount: 0, storageCorrupt: false };
    }
    const parsed = JSON.parse(raw) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { presets?: unknown }).presets)
        ? (parsed as { presets: unknown[] }).presets
        : null;
    if (!rawList) {
      return { presets: [], recoveredCorruptCount: 0, storageCorrupt: true };
    }
    const seenIds = new Set<string>();
    const seenLabels = new Set<string>();
    const restored: GuideLayoutPreset[] = [];
    let corruptCount = 0;

    for (const rawItem of rawList) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
        corruptCount += 1;
        continue;
      }
      const obj = rawItem as Record<string, unknown>;
      const id = typeof obj.id === "string" ? stripControlChars(obj.id).trim() : "";
      const label = sanitizeGuideText(obj.label, GUIDE_LAYOUT_LABEL_MAX_LEN);
      if (
        !id ||
        isBuiltInGuidePresetId(id) ||
        !label ||
        !Array.isArray(obj.guides) ||
        seenIds.has(id) ||
        seenLabels.has(label.toLowerCase())
      ) {
        corruptCount += 1;
        continue;
      }
      const guides: GuideLayoutEntry[] = [];
      let badGuide = false;
      for (const rawG of obj.guides) {
        const entry = parseStrictGuideEntry(rawG);
        if (!entry) {
          badGuide = true;
          break;
        }
        guides.push(entry);
      }
      if (badGuide) {
        corruptCount += 1;
        continue;
      }
      seenIds.add(id);
      seenLabels.add(label.toLowerCase());
      restored.push({
        id,
        label,
        memo: sanitizeGuideText(obj.memo, GUIDE_LAYOUT_MEMO_MAX_LEN),
        guides,
        visible: obj.visible !== false,
        snapEnabled: obj.snapEnabled !== false,
        favorite: obj.favorite === true,
        updatedAt:
          typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
            ? Math.round(obj.updatedAt)
            : 0,
        isCustom: true,
      });
    }

    return {
      presets: sortGuideLayoutPresets(restored),
      recoveredCorruptCount: corruptCount,
      storageCorrupt: false,
    };
  } catch {
    return { presets: [], recoveredCorruptCount: 0, storageCorrupt: true };
  }
}

export function saveGuideLayoutPresets(
  presets: readonly GuideLayoutPreset[],
  storage?: GuideLayoutStorageLike | null,
): void {
  const sorted = sortGuideLayoutPresets(presets);
  memoryGuideLayoutPresets = sorted.map((item) => ({ ...item }));
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(
      GUIDE_LAYOUT_PRESETS_STORAGE_KEY,
      JSON.stringify({ version: 1, presets: sorted }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export interface CreateGuideLayoutPresetInput {
  readonly label: string;
  readonly memo?: string;
  readonly guides: readonly GuideLayoutEntry[];
  readonly visible: boolean;
  readonly snapEnabled: boolean;
  readonly favorite?: boolean;
}

export type CreateGuideLayoutPresetResult =
  | {
      readonly ok: true;
      readonly preset: GuideLayoutPreset;
      readonly nextPresets: GuideLayoutPreset[];
    }
  | { readonly ok: false; readonly error: string };

export function createGuideLayoutPreset(
  input: CreateGuideLayoutPresetInput,
  existingPresets: readonly GuideLayoutPreset[],
  nowMs: number = Date.now(),
): CreateGuideLayoutPresetResult {
  const label = sanitizeGuideText(input.label, GUIDE_LAYOUT_LABEL_MAX_LEN);
  if (label.length === 0) {
    return { ok: false, error: "構成名を入力してください。" };
  }
  const guides: GuideLayoutEntry[] = [];
  for (const rawG of input.guides) {
    const entry = parseStrictGuideEntry(rawG);
    if (!entry) {
      return { ok: false, error: "ガイド位置は 0〜100% の範囲で指定してください。" };
    }
    guides.push(entry);
  }
  const normalized = label.toLowerCase();
  if (
    isBuiltInGuidePresetLabel(label) ||
    existingPresets.some((item) => item.label.trim().toLowerCase() === normalized)
  ) {
    return { ok: false, error: `「${label}」はすでに登録されています。` };
  }
  const existingIds = new Set(existingPresets.map((item) => item.id));
  const preset: GuideLayoutPreset = {
    id: generatePresetId(existingIds),
    label,
    memo: sanitizeGuideText(input.memo ?? "", GUIDE_LAYOUT_MEMO_MAX_LEN),
    guides,
    visible: input.visible,
    snapEnabled: input.snapEnabled,
    favorite: input.favorite === true,
    updatedAt: Math.max(0, Math.round(nowMs)),
    isCustom: true,
  };
  return {
    ok: true,
    preset,
    nextPresets: sortGuideLayoutPresets([...existingPresets, preset]),
  };
}

export function toggleGuideLayoutFavorite(
  existingPresets: readonly GuideLayoutPreset[],
  presetId: string,
): GuideLayoutPreset[] {
  const next = existingPresets.map((item) =>
    item.id === presetId ? { ...item, favorite: !item.favorite } : item,
  );
  return sortGuideLayoutPresets(next);
}

export function removeGuideLayoutPreset(
  existingPresets: readonly GuideLayoutPreset[],
  presetId: string,
): GuideLayoutPreset[] {
  if (isBuiltInGuidePresetId(presetId)) {
    return sortGuideLayoutPresets(existingPresets);
  }
  return sortGuideLayoutPresets(existingPresets.filter((item) => item.id !== presetId));
}

export function createGuideLayoutHistory(initial: GuideLayoutSnapshot): GuideLayoutHistoryState {
  return { entries: [initial], index: 0 };
}

export function pushGuideLayoutHistory(
  history: GuideLayoutHistoryState,
  next: GuideLayoutSnapshot,
): GuideLayoutHistoryState {
  const current = history.entries[history.index];
  if (current && areGuideLayoutSnapshotsEqual(current, next)) {
    return history;
  }
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push(next);
  if (sliced.length > GUIDE_LAYOUT_HISTORY_MAX) {
    const trimmed = sliced.slice(sliced.length - GUIDE_LAYOUT_HISTORY_MAX);
    return { entries: trimmed, index: trimmed.length - 1 };
  }
  return { entries: sliced, index: sliced.length - 1 };
}

export function undoGuideLayoutHistory(history: GuideLayoutHistoryState): GuideLayoutHistoryState {
  if (history.index <= 0) return history;
  return { entries: history.entries, index: history.index - 1 };
}

export function redoGuideLayoutHistory(history: GuideLayoutHistoryState): GuideLayoutHistoryState {
  if (history.index >= history.entries.length - 1) return history;
  return { entries: history.entries, index: history.index + 1 };
}

export function computeGuideLayoutDiff(
  a: GuideLayoutSnapshot | null,
  b: GuideLayoutSnapshot | null,
): GuideLayoutDiffResult {
  if (!a || !b) return { count: 0, fields: [] };
  const fields: GuideLayoutDiffResult["fields"][number][] = [];
  const av = a.guides.filter((g) => g.axis === "vertical").length;
  const bv = b.guides.filter((g) => g.axis === "vertical").length;
  const ah = a.guides.filter((g) => g.axis === "horizontal").length;
  const bh = b.guides.filter((g) => g.axis === "horizontal").length;
  if (av !== bv) fields.push("verticalCount");
  if (ah !== bh) fields.push("horizontalCount");
  if (normalizeGuideKey(a.guides) !== normalizeGuideKey(b.guides)) fields.push("positions");
  if (a.visible !== b.visible) fields.push("visible");
  if (a.snapEnabled !== b.snapEnabled) fields.push("snapEnabled");
  return { count: fields.length, fields };
}

export function escapeCsvFormulaCell(raw: string): string {
  const cleaned = stripControlChars(raw);
  const needsGuard =
    cleaned.length > 0 &&
    (cleaned[0] === "=" ||
      cleaned[0] === "+" ||
      cleaned[0] === "-" ||
      cleaned[0] === "@" ||
      raw.startsWith("\t") ||
      raw.startsWith("\r"));
  const guarded = needsGuard ? `'${cleaned}` : cleaned;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function escapeMarkdownCell(raw: string): string {
  return scrubAbsolutePaths(stripControlChars(raw)).replace(/\|/g, "\\|").trim() || "-";
}

function formatRatioPct(ratio: number): string {
  return `${Math.round(ratio * 1000) / 10}%`;
}

export function formatGuideLayoutPlanMarkdown(
  snapshot: GuideLayoutSnapshot,
  presets: readonly GuideLayoutPreset[],
): string {
  const lines: string[] = [
    "# レイアウトガイド仕様表",
    "",
    `## 現在のガイド構成（${snapshot.guides.length}本 / 表示:${snapshot.visible ? "オン" : "オフ"} / 吸着:${snapshot.snapEnabled ? "オン" : "オフ"}）`,
  ];
  if (snapshot.guides.length === 0) {
    lines.push("現在のガイド線はありません。");
  } else {
    lines.push("| 向き | 位置 (%) |");
    lines.push("| :--- | :--- |");
    for (const g of snapshot.guides) {
      lines.push(`| ${g.axis === "vertical" ? "縦" : "横"} | ${formatRatioPct(g.positionRatio)} |`);
    }
  }
  lines.push("");
  lines.push(`## 保存済み独自ガイド構成（${presets.length}件）`);
  const ordered = sortGuideLayoutPresets(presets);
  if (ordered.length === 0) {
    lines.push("保存済みの独自ガイド構成はありません。");
  } else {
    lines.push("| 固定 | 構成名 | 本数 | 表示/吸着 | 位置一覧 | メモ |");
    lines.push("| :--- | :--- | :--- | :--- | :--- | :--- |");
    for (const item of ordered) {
      const posList =
        item.guides.length > 0
          ? item.guides
              .map(
                (g) => `${g.axis === "vertical" ? "縦" : "横"}${formatRatioPct(g.positionRatio)}`,
              )
              .join(", ")
          : "なし";
      lines.push(
        `| ${item.favorite ? "★" : "-"} | ${escapeMarkdownCell(item.label)} | ${item.guides.length}本 | ${item.visible ? "表示" : "非表示"}/${item.snapEnabled ? "吸着ON" : "吸着OFF"} | ${posList} | ${escapeMarkdownCell(item.memo)} |`,
      );
    }
  }
  return lines.join("\n");
}

export function formatGuideLayoutPlanCsv(
  snapshot: GuideLayoutSnapshot,
  presets: readonly GuideLayoutPreset[],
): string {
  const header = ["区分", "固定", "構成名", "向き/本数", "位置(%)", "表示", "吸着", "メモ"]
    .map(escapeCsvFormulaCell)
    .join(",");
  const rows: string[] = [];
  for (const g of snapshot.guides) {
    rows.push(
      [
        "現在ガイド",
        "-",
        "現在のガイド",
        g.axis === "vertical" ? "縦" : "横",
        formatRatioPct(g.positionRatio),
        snapshot.visible ? "オン" : "オフ",
        snapshot.snapEnabled ? "オン" : "オフ",
        "",
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }
  for (const item of sortGuideLayoutPresets(presets)) {
    const posList = item.guides
      .map((g) => `${g.axis === "vertical" ? "縦" : "横"}${formatRatioPct(g.positionRatio)}`)
      .join(" / ");
    rows.push(
      [
        "独自構成",
        item.favorite ? "★" : "",
        scrubAbsolutePaths(item.label),
        `${item.guides.length}本`,
        posList || "なし",
        item.visible ? "オン" : "オフ",
        item.snapEnabled ? "オン" : "オフ",
        scrubAbsolutePaths(item.memo),
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function formatGuideLayoutPackJson(
  presets: readonly GuideLayoutPreset[],
  exportedAtIso: string = new Date().toISOString(),
): ExportGuideLayoutPackResult {
  const ordered = sortGuideLayoutPresets(presets);
  if (ordered.length === 0) {
    return {
      ok: false,
      json: "",
      error: "保存済みの独自ガイド構成が0件のためJSON書き出しはできません。",
    };
  }
  const payload = {
    schema: GUIDE_LAYOUT_PACK_SCHEMA,
    version: 1,
    exportedAt: exportedAtIso,
    presets: ordered.map((item) => ({
      label: sanitizeGuideText(item.label, GUIDE_LAYOUT_LABEL_MAX_LEN),
      memo: sanitizeGuideText(item.memo, GUIDE_LAYOUT_MEMO_MAX_LEN),
      visible: item.visible,
      snapEnabled: item.snapEnabled,
      favorite: item.favorite,
      guides: item.guides.map((g) => ({
        axis: g.axis,
        positionRatio: g.positionRatio,
      })),
    })),
  };
  return {
    ok: true,
    json: JSON.stringify(payload, null, 2),
  };
}

function makeUniqueRenamedLabel(baseLabel: string, takenLabels: ReadonlySet<string>): string {
  let seq = 2;
  let candidate = `${baseLabel} (${seq})`;
  while (isBuiltInGuidePresetLabel(candidate) || takenLabels.has(candidate.trim().toLowerCase())) {
    seq += 1;
    const suffix = ` (${seq})`;
    const truncated = baseLabel.slice(0, Math.max(1, GUIDE_LAYOUT_LABEL_MAX_LEN - suffix.length));
    candidate = `${truncated}${suffix}`;
  }
  return candidate;
}

export function importGuideLayoutPackJson(
  rawJson: string,
  existingPresets: readonly GuideLayoutPreset[],
  policy: GuideLayoutImportConflictPolicy,
  nowMs: number = Date.now(),
): ImportGuideLayoutPackResult {
  const emptySummary: ImportGuideLayoutSummary = {
    added: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    rejected: 0,
  };
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      nextPresets: sortGuideLayoutPresets(existingPresets),
      summary: emptySummary,
      error: "取り込むJSONデータを入力または選択してください。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      nextPresets: sortGuideLayoutPresets(existingPresets),
      summary: emptySummary,
      error: "JSONの形式が破損しているため取り込めませんでした。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      nextPresets: sortGuideLayoutPresets(existingPresets),
      summary: emptySummary,
      error: "ガイド構成パック形式（オブジェクト）ではありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== GUIDE_LAYOUT_PACK_SCHEMA || obj.version !== 1 || !Array.isArray(obj.presets)) {
    return {
      ok: false,
      nextPresets: sortGuideLayoutPresets(existingPresets),
      summary: emptySummary,
      error: `対応形式（${GUIDE_LAYOUT_PACK_SCHEMA} v1）ではないため取り込めませんでした。`,
    };
  }

  const nextPresets = existingPresets.map((item) => ({ ...item }));
  const existingIds = new Set(nextPresets.map((item) => item.id));
  const takenLabels = new Set(nextPresets.map((item) => item.label.trim().toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  let rejected = 0;

  for (const rawEntry of obj.presets) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      rejected += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const rawLabel = sanitizeGuideText(entry.label, GUIDE_LAYOUT_LABEL_MAX_LEN);
    if (!rawLabel || !Array.isArray(entry.guides)) {
      rejected += 1;
      continue;
    }
    const guides: GuideLayoutEntry[] = [];
    let invalidGuide = false;
    for (const rawG of entry.guides) {
      const g = parseStrictGuideEntry(rawG);
      if (!g) {
        invalidGuide = true;
        break;
      }
      guides.push(g);
    }
    if (invalidGuide) {
      rejected += 1;
      continue;
    }

    const memo = sanitizeGuideText(entry.memo ?? "", GUIDE_LAYOUT_MEMO_MAX_LEN);
    const visible = entry.visible !== false;
    const snapEnabled = entry.snapEnabled !== false;
    const favorite = entry.favorite === true;
    const builtInConflict = isBuiltInGuidePresetLabel(rawLabel);
    const existingIndex = nextPresets.findIndex(
      (item) => item.label.trim().toLowerCase() === rawLabel.toLowerCase(),
    );

    if (builtInConflict) {
      if (policy === "rename") {
        const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
        const id = generatePresetId(existingIds);
        existingIds.add(id);
        takenLabels.add(finalLabel.toLowerCase());
        nextPresets.push({
          id,
          label: finalLabel,
          memo,
          guides,
          visible,
          snapEnabled,
          favorite,
          updatedAt: Math.max(0, Math.round(nowMs)),
          isCustom: true,
        });
        renamed += 1;
      } else {
        skipped += 1;
      }
      continue;
    }

    if (existingIndex >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        const cur = nextPresets[existingIndex];
        nextPresets[existingIndex] = {
          ...cur,
          label: rawLabel,
          memo,
          guides,
          visible,
          snapEnabled,
          favorite,
          updatedAt: Math.max(0, Math.round(nowMs)),
        };
        overwritten += 1;
        continue;
      }
      const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
      const id = generatePresetId(existingIds);
      existingIds.add(id);
      takenLabels.add(finalLabel.toLowerCase());
      nextPresets.push({
        id,
        label: finalLabel,
        memo,
        guides,
        visible,
        snapEnabled,
        favorite,
        updatedAt: Math.max(0, Math.round(nowMs)),
        isCustom: true,
      });
      renamed += 1;
      continue;
    }

    const id = generatePresetId(existingIds);
    existingIds.add(id);
    takenLabels.add(rawLabel.toLowerCase());
    nextPresets.push({
      id,
      label: rawLabel,
      memo,
      guides,
      visible,
      snapEnabled,
      favorite,
      updatedAt: Math.max(0, Math.round(nowMs)),
      isCustom: true,
    });
    added += 1;
  }

  return {
    ok: true,
    nextPresets: sortGuideLayoutPresets(nextPresets),
    summary: { added, overwritten, renamed, skipped, rejected },
  };
}
