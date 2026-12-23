import {
  areCubicBezierCurvesEqual,
  type CubicBezierCurve,
  cloneCubicBezier,
  formatHumanReadableBezierSummary,
  MAX_BEZIER_X,
  MAX_BEZIER_Y,
  MIN_BEZIER_X,
  MIN_BEZIER_Y,
  NAMED_BEZIER_CURVES,
} from "./bezierMath";

export const BEZIER_CURVE_PRESETS_STORAGE_KEY = "shitateya.presets.bezierCustomCurves.v1";
export const BEZIER_CURVE_PACK_SCHEMA = "shitateya.bezierCurvePack.v1";
export const BEZIER_CURVE_HISTORY_MAX = 50;
export const BEZIER_CURVE_LABEL_MAX_LEN = 60;
export const BEZIER_CURVE_MEMO_MAX_LEN = 200;

export type BezierCurveImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface BezierStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface BezierCurveCustomPreset {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly curve: CubicBezierCurve;
  readonly favorite: boolean;
  readonly updatedAt: number;
  readonly isCustom: true;
}

export interface LoadBezierCurvePresetsResult {
  readonly presets: BezierCurveCustomPreset[];
  readonly recoveredCorruptCount: number;
  readonly storageCorrupt: boolean;
}

export interface BezierCurveHistoryState {
  readonly entries: readonly CubicBezierCurve[];
  readonly index: number;
}

export interface BezierCurveDiffResult {
  readonly count: number;
  readonly fields: readonly ("x1" | "y1" | "x2" | "y2")[];
}

export interface ExportBezierCurvePackResult {
  readonly ok: boolean;
  readonly json: string;
  readonly error?: string;
}

export interface ImportBezierCurveSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
}

export interface ImportBezierCurvePackResult {
  readonly ok: boolean;
  readonly nextPresets: BezierCurveCustomPreset[];
  readonly summary: ImportBezierCurveSummary;
  readonly error?: string;
}

const ABSOLUTE_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/[^\s"'`<>]+/gi,
  /(?:^|[\s(])(?:\/(?:Users|home|mnt|tmp|var|etc|opt|root)\/[^\s"'`<>),;]+)/g,
  /[A-Za-z]:\\[^\s"'`<>),;]+/g,
];

let memoryBezierPresets: BezierCurveCustomPreset[] = [];

function resolveStorage(explicit?: BezierStorageLike | null): BezierStorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to memory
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

export function sanitizeBezierText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = scrubAbsolutePaths(stripControlChars(raw)).replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function isBuiltInBezierPresetId(id: string): boolean {
  return NAMED_BEZIER_CURVES.some((item) => (item.id as string) === id);
}

export function isBuiltInBezierPresetLabel(label: string): boolean {
  const normalized = label.trim().toLowerCase();
  return NAMED_BEZIER_CURVES.some((item) => item.label.trim().toLowerCase() === normalized);
}

function parseStrictCurve(raw: unknown): CubicBezierCurve | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const { x1, y1, x2, y2 } = obj;
  if (
    typeof x1 !== "number" ||
    typeof y1 !== "number" ||
    typeof x2 !== "number" ||
    typeof y2 !== "number" ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2)
  ) {
    return null;
  }
  if (
    x1 < MIN_BEZIER_X ||
    x1 > MAX_BEZIER_X ||
    x2 < MIN_BEZIER_X ||
    x2 > MAX_BEZIER_X ||
    y1 < MIN_BEZIER_Y ||
    y1 > MAX_BEZIER_Y ||
    y2 < MIN_BEZIER_Y ||
    y2 > MAX_BEZIER_Y
  ) {
    return null;
  }
  return {
    x1: Number(x1.toFixed(3)),
    y1: Number(y1.toFixed(3)),
    x2: Number(x2.toFixed(3)),
    y2: Number(y2.toFixed(3)),
  };
}

function generatePresetId(existingIds: ReadonlySet<string>): string {
  let seq = 1;
  let candidate = `curve_custom_${seq}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `curve_custom_${seq}`;
  }
  return candidate;
}

export function sortBezierCurvePresets(
  presets: readonly BezierCurveCustomPreset[],
): BezierCurveCustomPreset[] {
  return [...presets].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return 0;
  });
}

export function filterBezierCurvePresets(
  presets: readonly BezierCurveCustomPreset[],
  query: string,
): BezierCurveCustomPreset[] {
  const ordered = sortBezierCurvePresets(presets);
  const q = query.trim().toLowerCase();
  if (!q) return ordered;
  return ordered.filter((item) => {
    const summary = formatHumanReadableBezierSummary(item.curve).toLowerCase();
    return (
      item.label.toLowerCase().includes(q) ||
      item.memo.toLowerCase().includes(q) ||
      summary.includes(q)
    );
  });
}

export function loadBezierCurvePresets(
  storage?: BezierStorageLike | null,
): LoadBezierCurvePresetsResult {
  const target = resolveStorage(storage);
  if (!target) {
    return {
      presets: sortBezierCurvePresets(
        memoryBezierPresets.map((item) => ({ ...item, curve: cloneCubicBezier(item.curve) })),
      ),
      recoveredCorruptCount: 0,
      storageCorrupt: false,
    };
  }
  try {
    const raw = target.getItem(BEZIER_CURVE_PRESETS_STORAGE_KEY);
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
    const restored: BezierCurveCustomPreset[] = [];
    let corruptCount = 0;

    for (const rawItem of rawList) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
        corruptCount += 1;
        continue;
      }
      const obj = rawItem as Record<string, unknown>;
      const id = typeof obj.id === "string" ? stripControlChars(obj.id).trim() : "";
      const label = sanitizeBezierText(obj.label, BEZIER_CURVE_LABEL_MAX_LEN);
      const curve = parseStrictCurve(obj.curve);
      if (
        !id ||
        isBuiltInBezierPresetId(id) ||
        !label ||
        !curve ||
        seenIds.has(id) ||
        seenLabels.has(label.toLowerCase())
      ) {
        corruptCount += 1;
        continue;
      }
      seenIds.add(id);
      seenLabels.add(label.toLowerCase());
      restored.push({
        id,
        label,
        memo: sanitizeBezierText(obj.memo, BEZIER_CURVE_MEMO_MAX_LEN),
        curve,
        favorite: obj.favorite === true,
        updatedAt:
          typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
            ? Math.round(obj.updatedAt)
            : 0,
        isCustom: true,
      });
    }

    return {
      presets: sortBezierCurvePresets(restored),
      recoveredCorruptCount: corruptCount,
      storageCorrupt: false,
    };
  } catch {
    return { presets: [], recoveredCorruptCount: 0, storageCorrupt: true };
  }
}

export function saveBezierCurvePresets(
  presets: readonly BezierCurveCustomPreset[],
  storage?: BezierStorageLike | null,
): void {
  const sorted = sortBezierCurvePresets(presets);
  memoryBezierPresets = sorted.map((item) => ({ ...item, curve: cloneCubicBezier(item.curve) }));
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(
      BEZIER_CURVE_PRESETS_STORAGE_KEY,
      JSON.stringify({ version: 1, presets: sorted }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearBezierCurvePresets(storage?: BezierStorageLike | null): void {
  memoryBezierPresets = [];
  const target = resolveStorage(storage);
  if (!target?.removeItem) return;
  try {
    target.removeItem(BEZIER_CURVE_PRESETS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export interface CreateBezierCurvePresetInput {
  readonly label: string;
  readonly memo?: string;
  readonly curve: CubicBezierCurve;
  readonly favorite?: boolean;
}

export type CreateBezierCurvePresetResult =
  | {
      readonly ok: true;
      readonly preset: BezierCurveCustomPreset;
      readonly nextPresets: BezierCurveCustomPreset[];
    }
  | { readonly ok: false; readonly error: string };

export function createBezierCurvePreset(
  input: CreateBezierCurvePresetInput,
  existingPresets: readonly BezierCurveCustomPreset[],
  nowMs: number = Date.now(),
): CreateBezierCurvePresetResult {
  const label = sanitizeBezierText(input.label, BEZIER_CURVE_LABEL_MAX_LEN);
  if (label.length === 0) {
    return { ok: false, error: "カーブ名を入力してください。" };
  }
  const curve = parseStrictCurve(input.curve);
  if (!curve) {
    return {
      ok: false,
      error: `座標は X:${MIN_BEZIER_X}〜${MAX_BEZIER_X} / Y:${MIN_BEZIER_Y}〜${MAX_BEZIER_Y} の範囲で指定してください。`,
    };
  }
  const normalized = label.toLowerCase();
  if (
    isBuiltInBezierPresetLabel(label) ||
    existingPresets.some((item) => item.label.trim().toLowerCase() === normalized)
  ) {
    return { ok: false, error: `「${label}」はすでに登録されています。` };
  }
  const existingIds = new Set(existingPresets.map((item) => item.id));
  const preset: BezierCurveCustomPreset = {
    id: generatePresetId(existingIds),
    label,
    memo: sanitizeBezierText(input.memo ?? "", BEZIER_CURVE_MEMO_MAX_LEN),
    curve,
    favorite: input.favorite === true,
    updatedAt: Math.max(0, Math.round(nowMs)),
    isCustom: true,
  };
  return {
    ok: true,
    preset,
    nextPresets: sortBezierCurvePresets([...existingPresets, preset]),
  };
}

export function toggleBezierCurveFavorite(
  existingPresets: readonly BezierCurveCustomPreset[],
  presetId: string,
): BezierCurveCustomPreset[] {
  const next = existingPresets.map((item) =>
    item.id === presetId ? { ...item, favorite: !item.favorite } : item,
  );
  return sortBezierCurvePresets(next);
}

export function removeBezierCurvePreset(
  existingPresets: readonly BezierCurveCustomPreset[],
  presetId: string,
): BezierCurveCustomPreset[] {
  if (isBuiltInBezierPresetId(presetId)) {
    return sortBezierCurvePresets(existingPresets);
  }
  return sortBezierCurvePresets(existingPresets.filter((item) => item.id !== presetId));
}

export function createBezierCurveHistory(initial: CubicBezierCurve): BezierCurveHistoryState {
  return {
    entries: [cloneCubicBezier(initial)],
    index: 0,
  };
}

export function pushBezierCurveHistory(
  history: BezierCurveHistoryState,
  next: CubicBezierCurve,
): BezierCurveHistoryState {
  const current = history.entries[history.index];
  if (current && areCubicBezierCurvesEqual(current, next)) {
    return history;
  }
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push(cloneCubicBezier(next));
  if (sliced.length > BEZIER_CURVE_HISTORY_MAX) {
    const trimmed = sliced.slice(sliced.length - BEZIER_CURVE_HISTORY_MAX);
    return { entries: trimmed, index: trimmed.length - 1 };
  }
  return { entries: sliced, index: sliced.length - 1 };
}

export function undoBezierCurveHistory(history: BezierCurveHistoryState): BezierCurveHistoryState {
  if (history.index <= 0) return history;
  return { entries: history.entries, index: history.index - 1 };
}

export function redoBezierCurveHistory(history: BezierCurveHistoryState): BezierCurveHistoryState {
  if (history.index >= history.entries.length - 1) return history;
  return { entries: history.entries, index: history.index + 1 };
}

export function computeBezierCurveDiff(
  a: CubicBezierCurve | null,
  b: CubicBezierCurve | null,
  epsilon = 1e-3,
): BezierCurveDiffResult {
  if (!a || !b) return { count: 0, fields: [] };
  const fields: ("x1" | "y1" | "x2" | "y2")[] = [];
  if (Math.abs(a.x1 - b.x1) > epsilon) fields.push("x1");
  if (Math.abs(a.y1 - b.y1) > epsilon) fields.push("y1");
  if (Math.abs(a.x2 - b.x2) > epsilon) fields.push("x2");
  if (Math.abs(a.y2 - b.y2) > epsilon) fields.push("y2");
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

export function formatBezierCurvePlanMarkdown(
  currentCurve: CubicBezierCurve,
  presets: readonly BezierCurveCustomPreset[],
): string {
  const lines: string[] = [
    "# 緩急カーブ仕様表",
    "",
    "## 現在の緩急カーブ",
    `- 特徴: ${formatHumanReadableBezierSummary(currentCurve)}`,
    `- 制御座標: P1 (${currentCurve.x1.toFixed(2)}, ${currentCurve.y1.toFixed(2)}) / P2 (${currentCurve.x2.toFixed(2)}, ${currentCurve.y2.toFixed(2)})`,
    "",
    `## 保存済み独自カーブ（${presets.length}件）`,
  ];
  const ordered = sortBezierCurvePresets(presets);
  if (ordered.length === 0) {
    lines.push("保存済みの独自カーブはありません。");
  } else {
    lines.push("| 固定 | カーブ名 | P1 (X1, Y1) | P2 (X2, Y2) | 特徴 | メモ |");
    lines.push("| :--- | :--- | :--- | :--- | :--- | :--- |");
    for (const item of ordered) {
      lines.push(
        `| ${item.favorite ? "★" : "-"} | ${escapeMarkdownCell(item.label)} | ${item.curve.x1.toFixed(2)}, ${item.curve.y1.toFixed(2)} | ${item.curve.x2.toFixed(2)}, ${item.curve.y2.toFixed(2)} | ${escapeMarkdownCell(formatHumanReadableBezierSummary(item.curve))} | ${escapeMarkdownCell(item.memo)} |`,
      );
    }
  }
  return lines.join("\n");
}

export function formatBezierCurvePlanCsv(
  currentCurve: CubicBezierCurve,
  presets: readonly BezierCurveCustomPreset[],
): string {
  const header = ["区分", "固定", "カーブ名", "X1", "Y1", "X2", "Y2", "特徴", "メモ"]
    .map(escapeCsvFormulaCell)
    .join(",");
  const rows: string[] = [
    [
      "現在設定",
      "-",
      "現在の緩急カーブ",
      currentCurve.x1.toFixed(2),
      currentCurve.y1.toFixed(2),
      currentCurve.x2.toFixed(2),
      currentCurve.y2.toFixed(2),
      formatHumanReadableBezierSummary(currentCurve),
      "",
    ]
      .map(escapeCsvFormulaCell)
      .join(","),
  ];
  for (const item of sortBezierCurvePresets(presets)) {
    rows.push(
      [
        "独自カーブ",
        item.favorite ? "★" : "",
        scrubAbsolutePaths(item.label),
        item.curve.x1.toFixed(2),
        item.curve.y1.toFixed(2),
        item.curve.x2.toFixed(2),
        item.curve.y2.toFixed(2),
        formatHumanReadableBezierSummary(item.curve),
        scrubAbsolutePaths(item.memo),
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function formatBezierCurvePackJson(
  presets: readonly BezierCurveCustomPreset[],
  exportedAtIso: string = new Date().toISOString(),
): ExportBezierCurvePackResult {
  const ordered = sortBezierCurvePresets(presets);
  if (ordered.length === 0) {
    return {
      ok: false,
      json: "",
      error: "保存済みの独自カーブが0件のためJSON書き出しはできません。",
    };
  }
  const payload = {
    schema: BEZIER_CURVE_PACK_SCHEMA,
    version: 1,
    exportedAt: exportedAtIso,
    curves: ordered.map((item) => ({
      label: sanitizeBezierText(item.label, BEZIER_CURVE_LABEL_MAX_LEN),
      memo: sanitizeBezierText(item.memo, BEZIER_CURVE_MEMO_MAX_LEN),
      curve: cloneCubicBezier(item.curve),
      favorite: item.favorite,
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
  while (isBuiltInBezierPresetLabel(candidate) || takenLabels.has(candidate.trim().toLowerCase())) {
    seq += 1;
    const suffix = ` (${seq})`;
    const truncated = baseLabel.slice(0, Math.max(1, BEZIER_CURVE_LABEL_MAX_LEN - suffix.length));
    candidate = `${truncated}${suffix}`;
  }
  return candidate;
}

export function importBezierCurvePackJson(
  rawJson: string,
  existingPresets: readonly BezierCurveCustomPreset[],
  policy: BezierCurveImportConflictPolicy,
  nowMs: number = Date.now(),
): ImportBezierCurvePackResult {
  const emptySummary: ImportBezierCurveSummary = {
    added: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    rejected: 0,
  };
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      nextPresets: sortBezierCurvePresets(existingPresets),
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
      nextPresets: sortBezierCurvePresets(existingPresets),
      summary: emptySummary,
      error: "JSONの形式が破損しているため取り込めませんでした。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      nextPresets: sortBezierCurvePresets(existingPresets),
      summary: emptySummary,
      error: "緩急カーブパック形式（オブジェクト）ではありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== BEZIER_CURVE_PACK_SCHEMA || obj.version !== 1 || !Array.isArray(obj.curves)) {
    return {
      ok: false,
      nextPresets: sortBezierCurvePresets(existingPresets),
      summary: emptySummary,
      error: `対応形式（${BEZIER_CURVE_PACK_SCHEMA} v1）ではないため取り込めませんでした。`,
    };
  }

  const nextPresets = existingPresets.map((item) => ({
    ...item,
    curve: cloneCubicBezier(item.curve),
  }));
  const existingIds = new Set(nextPresets.map((item) => item.id));
  const takenLabels = new Set(nextPresets.map((item) => item.label.trim().toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  let rejected = 0;

  for (const rawEntry of obj.curves) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      rejected += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const rawLabel = sanitizeBezierText(entry.label, BEZIER_CURVE_LABEL_MAX_LEN);
    const curve = parseStrictCurve(entry.curve);
    if (!rawLabel || !curve) {
      rejected += 1;
      continue;
    }
    const memo = sanitizeBezierText(entry.memo ?? "", BEZIER_CURVE_MEMO_MAX_LEN);
    const favorite = entry.favorite === true;
    const builtInConflict = isBuiltInBezierPresetLabel(rawLabel);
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
          curve,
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
          curve,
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
        curve,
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
      curve,
      favorite,
      updatedAt: Math.max(0, Math.round(nowMs)),
      isCustom: true,
    });
    added += 1;
  }

  return {
    ok: true,
    nextPresets: sortBezierCurvePresets(nextPresets),
    summary: { added, overwritten, renamed, skipped, rejected },
  };
}
