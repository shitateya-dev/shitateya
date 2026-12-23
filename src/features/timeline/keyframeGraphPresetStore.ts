import type { EasingKindDto, KeyframePropertyDto } from "../../generated/bindings";
import {
  getKeyframePropertyMeta,
  isHoldEasing,
  KEYFRAME_GRAPH_CHANNELS,
  type KeyframeBezierHandles,
  type KeyframeCurveNode,
  MAX_HANDLE_X,
  MAX_HANDLE_Y,
  MIN_HANDLE_X,
  MIN_HANDLE_Y,
  resolveSegmentHandles,
  SPLINE_CURVE_PRESETS,
} from "./keyframeCurveMath";

export const KEYFRAME_GRAPH_RECIPES_STORAGE_KEY = "shitateya.timeline.keyframeGraphRecipes.v1";
export const KEYFRAME_GRAPH_PACK_SCHEMA = "shitateya.keyframeGraphPack.v1";
export const KEYFRAME_GRAPH_HISTORY_MAX = 50;
export const KEYFRAME_GRAPH_MAX_TIME_MS = 600_000;
export const KEYFRAME_GRAPH_LABEL_MAX_LEN = 60;
export const KEYFRAME_GRAPH_MEMO_MAX_LEN = 200;

export type KeyframeGraphImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface KeyframeGraphStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface KeyframeGraphPointSpec {
  readonly timeMs: number;
  readonly value: number;
  readonly easingKind: "linear" | "ease_in" | "ease_out" | "ease_in_out" | "hold" | "cubic_bezier";
  readonly handles: readonly [number, number, number, number];
}

export interface KeyframeGraphRecipe {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly property: KeyframePropertyDto;
  readonly points: readonly KeyframeGraphPointSpec[];
  readonly handles: readonly [number, number, number, number];
  readonly favorite: boolean;
  readonly updatedAt: number;
  readonly isCustom: true;
}

export interface LoadKeyframeGraphRecipesResult {
  readonly recipes: KeyframeGraphRecipe[];
  readonly recoveredCorruptCount: number;
  readonly storageCorrupt: boolean;
}

export interface KeyframeGraphSnapshot {
  readonly property: KeyframePropertyDto;
  readonly pointCount: number;
  readonly firstTimeMs: number;
  readonly lastTimeMs: number;
  readonly firstValue: number;
  readonly lastValue: number;
  readonly isHold: boolean;
  readonly handles: readonly [number, number, number, number];
  readonly points: readonly KeyframeGraphPointSpec[];
}

export interface KeyframeGraphHistoryState {
  readonly entries: readonly KeyframeGraphSnapshot[];
  readonly index: number;
}

export interface KeyframeGraphDiffResult {
  readonly count: number;
  readonly fields: readonly (
    | "pointCount"
    | "timeSpan"
    | "firstValue"
    | "lastValue"
    | "isHold"
    | "handles"
  )[];
}

export interface ExportKeyframeGraphPackResult {
  readonly ok: boolean;
  readonly json: string;
  readonly error?: string;
}

export interface ImportKeyframeGraphSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
}

export interface ImportKeyframeGraphPackResult {
  readonly ok: boolean;
  readonly nextRecipes: KeyframeGraphRecipe[];
  readonly summary: ImportKeyframeGraphSummary;
  readonly error?: string;
}

const VALID_PROPERTIES = new Set<string>(KEYFRAME_GRAPH_CHANNELS.flatMap((ch) => ch.properties));
const VALID_EASING_KINDS = new Set<string>([
  "linear",
  "ease_in",
  "ease_out",
  "ease_in_out",
  "hold",
  "cubic_bezier",
]);

const ABSOLUTE_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/[^\s"'`<>]+/gi,
  /(?:^|[\s(])(?:\/(?:Users|home|mnt|tmp|var|etc|opt|root)\/[^\s"'`<>),;]+)/g,
  /[A-Za-z]:\\[^\s"'`<>),;]+/g,
];

let memoryKeyframeRecipes: KeyframeGraphRecipe[] = [];

function resolveStorage(
  explicit?: KeyframeGraphStorageLike | null,
): KeyframeGraphStorageLike | null {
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

export function sanitizeKeyframeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = scrubAbsolutePaths(stripControlChars(raw)).replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function isValidKeyframeProperty(raw: unknown): raw is KeyframePropertyDto {
  return typeof raw === "string" && VALID_PROPERTIES.has(raw);
}

export function isBuiltInSplinePresetId(id: string): boolean {
  return SPLINE_CURVE_PRESETS.some((preset) => (preset.id as string) === id);
}

export function isBuiltInSplinePresetLabel(label: string): boolean {
  const normalized = label.trim().toLowerCase();
  return SPLINE_CURVE_PRESETS.some((preset) => preset.label.trim().toLowerCase() === normalized);
}

function toEasingKind(easing: EasingKindDto): KeyframeGraphPointSpec["easingKind"] {
  if (typeof easing === "string") {
    if (VALID_EASING_KINDS.has(easing)) {
      return easing as KeyframeGraphPointSpec["easingKind"];
    }
    return "linear";
  }
  return "cubic_bezier";
}

export function easingFromKindAndHandles(
  kind: KeyframeGraphPointSpec["easingKind"],
  handles: readonly [number, number, number, number],
): EasingKindDto {
  if (kind === "cubic_bezier") {
    return {
      cubic_bezier: {
        x1: handles[0],
        y1: handles[1],
        x2: handles[2],
        y2: handles[3],
      },
    };
  }
  return kind;
}

export function parseStrictHandles(raw: unknown): readonly [number, number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const vals: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const v = raw[i];
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    if (i === 0 || i === 2) {
      if (v < MIN_HANDLE_X || v > MAX_HANDLE_X) return null;
    } else if (v < MIN_HANDLE_Y || v > MAX_HANDLE_Y) {
      return null;
    }
    vals.push(Number(v.toFixed(2)));
  }
  return [vals[0], vals[1], vals[2], vals[3]];
}

function parseStrictPoint(raw: unknown): KeyframeGraphPointSpec | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const { timeMs, value, easingKind, handles } = obj;
  if (typeof timeMs !== "number" || !Number.isFinite(timeMs)) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (timeMs < 0 || timeMs > KEYFRAME_GRAPH_MAX_TIME_MS) return null;
  if (typeof easingKind !== "string" || !VALID_EASING_KINDS.has(easingKind)) return null;
  const parsedHandles = parseStrictHandles(handles);
  if (!parsedHandles) return null;
  return {
    timeMs: Math.round(timeMs),
    value: Number(value.toFixed(3)),
    easingKind: easingKind as KeyframeGraphPointSpec["easingKind"],
    handles: parsedHandles,
  };
}

function generateRecipeId(existingIds: ReadonlySet<string>): string {
  let seq = 1;
  let candidate = `kfg_custom_${seq}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `kfg_custom_${seq}`;
  }
  return candidate;
}

export function sortKeyframeGraphRecipes(
  recipes: readonly KeyframeGraphRecipe[],
): KeyframeGraphRecipe[] {
  return [...recipes].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return 0;
  });
}

export function filterKeyframeGraphRecipes(
  recipes: readonly KeyframeGraphRecipe[],
  query: string,
): KeyframeGraphRecipe[] {
  const ordered = sortKeyframeGraphRecipes(recipes);
  const q = query.trim().toLowerCase();
  if (!q) return ordered;
  return ordered.filter((item) => {
    const propLabel = getKeyframePropertyMeta(item.property).label.toLowerCase();
    const countText = `${item.points.length}点`;
    return (
      item.label.toLowerCase().includes(q) ||
      item.memo.toLowerCase().includes(q) ||
      propLabel.includes(q) ||
      countText.includes(q)
    );
  });
}

export function buildSnapshotFromNodes(
  property: KeyframePropertyDto,
  nodes: readonly KeyframeCurveNode[],
  activeHandles: KeyframeBezierHandles,
  isHold: boolean,
): KeyframeGraphSnapshot {
  const points: KeyframeGraphPointSpec[] = nodes.map((node, idx) => {
    const nextNode = nodes[idx + 1] ?? node;
    const h = resolveSegmentHandles(node, nextNode);
    return {
      timeMs: Math.max(0, Math.round(node.timeMs)),
      value: Number(node.value.toFixed(3)),
      easingKind: toEasingKind(node.easing),
      handles: [
        Number(h[0].toFixed(2)),
        Number(h[1].toFixed(2)),
        Number(h[2].toFixed(2)),
        Number(h[3].toFixed(2)),
      ],
    };
  });
  return {
    property,
    pointCount: points.length,
    firstTimeMs: points.length > 0 ? points[0].timeMs : 0,
    lastTimeMs: points.length > 0 ? points[points.length - 1].timeMs : 0,
    firstValue: points.length > 0 ? points[0].value : 0,
    lastValue: points.length > 0 ? points[points.length - 1].value : 0,
    isHold: isHold || (nodes.length > 0 && isHoldEasing(nodes[0].easing)),
    handles: [
      Number(activeHandles[0].toFixed(2)),
      Number(activeHandles[1].toFixed(2)),
      Number(activeHandles[2].toFixed(2)),
      Number(activeHandles[3].toFixed(2)),
    ],
    points,
  };
}

export function areKeyframeSnapshotsEqual(
  a: KeyframeGraphSnapshot,
  b: KeyframeGraphSnapshot,
): boolean {
  if (a.property !== b.property || a.isHold !== b.isHold || a.points.length !== b.points.length) {
    return false;
  }
  for (let i = 0; i < 4; i += 1) {
    if (Math.abs(a.handles[i] - b.handles[i]) > 1e-3) return false;
  }
  for (let i = 0; i < a.points.length; i += 1) {
    const pa = a.points[i];
    const pb = b.points[i];
    if (
      pa.timeMs !== pb.timeMs ||
      Math.abs(pa.value - pb.value) > 1e-3 ||
      pa.easingKind !== pb.easingKind
    ) {
      return false;
    }
    for (let j = 0; j < 4; j += 1) {
      if (Math.abs(pa.handles[j] - pb.handles[j]) > 1e-3) return false;
    }
  }
  return true;
}

export function loadKeyframeGraphRecipes(
  storage?: KeyframeGraphStorageLike | null,
): LoadKeyframeGraphRecipesResult {
  const target = resolveStorage(storage);
  if (!target) {
    return {
      recipes: sortKeyframeGraphRecipes(memoryKeyframeRecipes.map((item) => ({ ...item }))),
      recoveredCorruptCount: 0,
      storageCorrupt: false,
    };
  }
  try {
    const raw = target.getItem(KEYFRAME_GRAPH_RECIPES_STORAGE_KEY);
    if (!raw) {
      return { recipes: [], recoveredCorruptCount: 0, storageCorrupt: false };
    }
    const parsed = JSON.parse(raw) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { recipes?: unknown }).recipes)
        ? (parsed as { recipes: unknown[] }).recipes
        : null;
    if (!rawList) {
      return { recipes: [], recoveredCorruptCount: 0, storageCorrupt: true };
    }
    const seenIds = new Set<string>();
    const seenLabels = new Set<string>();
    const restored: KeyframeGraphRecipe[] = [];
    let corruptCount = 0;

    for (const rawItem of rawList) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
        corruptCount += 1;
        continue;
      }
      const obj = rawItem as Record<string, unknown>;
      const id = typeof obj.id === "string" ? stripControlChars(obj.id).trim() : "";
      const label = sanitizeKeyframeText(obj.label, KEYFRAME_GRAPH_LABEL_MAX_LEN);
      const handles = parseStrictHandles(obj.handles);
      if (
        !id ||
        isBuiltInSplinePresetId(id) ||
        !label ||
        !isValidKeyframeProperty(obj.property) ||
        !handles ||
        !Array.isArray(obj.points) ||
        seenIds.has(id) ||
        seenLabels.has(label.toLowerCase())
      ) {
        corruptCount += 1;
        continue;
      }
      const points: KeyframeGraphPointSpec[] = [];
      let badPoint = false;
      for (const rawPt of obj.points) {
        const pt = parseStrictPoint(rawPt);
        if (!pt) {
          badPoint = true;
          break;
        }
        points.push(pt);
      }
      if (badPoint) {
        corruptCount += 1;
        continue;
      }
      seenIds.add(id);
      seenLabels.add(label.toLowerCase());
      restored.push({
        id,
        label,
        memo: sanitizeKeyframeText(obj.memo, KEYFRAME_GRAPH_MEMO_MAX_LEN),
        property: obj.property,
        points,
        handles,
        favorite: obj.favorite === true,
        updatedAt:
          typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
            ? Math.round(obj.updatedAt)
            : 0,
        isCustom: true,
      });
    }

    return {
      recipes: sortKeyframeGraphRecipes(restored),
      recoveredCorruptCount: corruptCount,
      storageCorrupt: false,
    };
  } catch {
    return { recipes: [], recoveredCorruptCount: 0, storageCorrupt: true };
  }
}

export function saveKeyframeGraphRecipes(
  recipes: readonly KeyframeGraphRecipe[],
  storage?: KeyframeGraphStorageLike | null,
): void {
  const sorted = sortKeyframeGraphRecipes(recipes);
  memoryKeyframeRecipes = sorted.map((item) => ({ ...item }));
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(
      KEYFRAME_GRAPH_RECIPES_STORAGE_KEY,
      JSON.stringify({ version: 1, recipes: sorted }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export interface CreateKeyframeGraphRecipeInput {
  readonly label: string;
  readonly memo?: string;
  readonly property: KeyframePropertyDto;
  readonly points: readonly KeyframeGraphPointSpec[];
  readonly handles: readonly [number, number, number, number];
  readonly favorite?: boolean;
}

export type CreateKeyframeGraphRecipeResult =
  | {
      readonly ok: true;
      readonly recipe: KeyframeGraphRecipe;
      readonly nextRecipes: KeyframeGraphRecipe[];
    }
  | { readonly ok: false; readonly error: string };

export function createKeyframeGraphRecipe(
  input: CreateKeyframeGraphRecipeInput,
  existingRecipes: readonly KeyframeGraphRecipe[],
  nowMs: number = Date.now(),
): CreateKeyframeGraphRecipeResult {
  const label = sanitizeKeyframeText(input.label, KEYFRAME_GRAPH_LABEL_MAX_LEN);
  if (label.length === 0) {
    return { ok: false, error: "レシピ名を入力してください。" };
  }
  if (!isValidKeyframeProperty(input.property)) {
    return { ok: false, error: "対象プロパティの指定が不正です。" };
  }
  const handles = parseStrictHandles(input.handles);
  if (!handles) {
    return { ok: false, error: "緩急ハンドル値が有効範囲外です。" };
  }
  const points: KeyframeGraphPointSpec[] = [];
  for (const rawPt of input.points) {
    const pt = parseStrictPoint(rawPt);
    if (!pt) {
      return { ok: false, error: "キーフレーム点に範囲外または不正な数値が含まれています。" };
    }
    points.push(pt);
  }
  const normalized = label.toLowerCase();
  if (
    isBuiltInSplinePresetLabel(label) ||
    existingRecipes.some((item) => item.label.trim().toLowerCase() === normalized)
  ) {
    return { ok: false, error: `「${label}」はすでに登録されています。` };
  }
  const existingIds = new Set(existingRecipes.map((item) => item.id));
  const recipe: KeyframeGraphRecipe = {
    id: generateRecipeId(existingIds),
    label,
    memo: sanitizeKeyframeText(input.memo ?? "", KEYFRAME_GRAPH_MEMO_MAX_LEN),
    property: input.property,
    points,
    handles,
    favorite: input.favorite === true,
    updatedAt: Math.max(0, Math.round(nowMs)),
    isCustom: true,
  };
  return {
    ok: true,
    recipe,
    nextRecipes: sortKeyframeGraphRecipes([...existingRecipes, recipe]),
  };
}

export function toggleKeyframeGraphRecipeFavorite(
  existingRecipes: readonly KeyframeGraphRecipe[],
  recipeId: string,
): KeyframeGraphRecipe[] {
  const next = existingRecipes.map((item) =>
    item.id === recipeId ? { ...item, favorite: !item.favorite } : item,
  );
  return sortKeyframeGraphRecipes(next);
}

export function removeKeyframeGraphRecipe(
  existingRecipes: readonly KeyframeGraphRecipe[],
  recipeId: string,
): KeyframeGraphRecipe[] {
  if (isBuiltInSplinePresetId(recipeId)) {
    return sortKeyframeGraphRecipes(existingRecipes);
  }
  return sortKeyframeGraphRecipes(existingRecipes.filter((item) => item.id !== recipeId));
}

export function createKeyframeGraphHistory(
  initial: KeyframeGraphSnapshot,
): KeyframeGraphHistoryState {
  return { entries: [initial], index: 0 };
}

export function pushKeyframeGraphHistory(
  history: KeyframeGraphHistoryState,
  next: KeyframeGraphSnapshot,
): KeyframeGraphHistoryState {
  const current = history.entries[history.index];
  if (current && areKeyframeSnapshotsEqual(current, next)) {
    return history;
  }
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push(next);
  if (sliced.length > KEYFRAME_GRAPH_HISTORY_MAX) {
    const trimmed = sliced.slice(sliced.length - KEYFRAME_GRAPH_HISTORY_MAX);
    return { entries: trimmed, index: trimmed.length - 1 };
  }
  return { entries: sliced, index: sliced.length - 1 };
}

export function undoKeyframeGraphHistory(
  history: KeyframeGraphHistoryState,
): KeyframeGraphHistoryState {
  if (history.index <= 0) return history;
  return { entries: history.entries, index: history.index - 1 };
}

export function redoKeyframeGraphHistory(
  history: KeyframeGraphHistoryState,
): KeyframeGraphHistoryState {
  if (history.index >= history.entries.length - 1) return history;
  return { entries: history.entries, index: history.index + 1 };
}

export function computeKeyframeGraphDiff(
  a: KeyframeGraphSnapshot | null,
  b: KeyframeGraphSnapshot | null,
): KeyframeGraphDiffResult {
  if (!a || !b) return { count: 0, fields: [] };
  const fields: KeyframeGraphDiffResult["fields"][number][] = [];
  if (a.pointCount !== b.pointCount) fields.push("pointCount");
  if (a.lastTimeMs - a.firstTimeMs !== b.lastTimeMs - b.firstTimeMs) fields.push("timeSpan");
  if (Math.abs(a.firstValue - b.firstValue) > 1e-3) fields.push("firstValue");
  if (Math.abs(a.lastValue - b.lastValue) > 1e-3) fields.push("lastValue");
  if (a.isHold !== b.isHold) fields.push("isHold");
  const handlesDiff = a.handles.some((v, idx) => Math.abs(v - b.handles[idx]) > 1e-3);
  if (handlesDiff) fields.push("handles");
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

function formatEasingLabel(kind: KeyframeGraphPointSpec["easingKind"]): string {
  switch (kind) {
    case "linear":
      return "等速";
    case "ease_in":
      return "加速";
    case "ease_out":
      return "減速";
    case "ease_in_out":
      return "滑らかS字";
    case "hold":
      return "段階切替";
    case "cubic_bezier":
      return "独自緩急";
  }
}

export function formatKeyframeGraphPlanMarkdown(
  property: KeyframePropertyDto,
  points: readonly KeyframeGraphPointSpec[],
  recipes: readonly KeyframeGraphRecipe[],
): string {
  const propLabel = getKeyframePropertyMeta(property).label;
  const lines: string[] = [
    "# キーフレーム動き指示表",
    "",
    `## 現在のカーブ（${propLabel} / ${points.length}点）`,
  ];
  if (points.length === 0) {
    lines.push("キーフレームはまだ設定されていません。");
  } else {
    lines.push("| 時刻 (ms) | 値 | 緩急 | ハンドル |");
    lines.push("| :--- | :--- | :--- | :--- |");
    for (const pt of points) {
      lines.push(
        `| ${pt.timeMs} | ${pt.value.toFixed(2)} | ${formatEasingLabel(pt.easingKind)} | (${pt.handles.map((v) => v.toFixed(2)).join(", ")}) |`,
      );
    }
  }
  lines.push("");
  lines.push(`## 保存済み独自動きレシピ（${recipes.length}件）`);
  const ordered = sortKeyframeGraphRecipes(recipes);
  if (ordered.length === 0) {
    lines.push("保存済みの独自レシピはありません。");
  } else {
    lines.push("| 固定 | レシピ名 | 項目 | 点数 | 代表ハンドル | メモ |");
    lines.push("| :--- | :--- | :--- | :--- | :--- | :--- |");
    for (const item of ordered) {
      lines.push(
        `| ${item.favorite ? "★" : "-"} | ${escapeMarkdownCell(item.label)} | ${getKeyframePropertyMeta(item.property).label} | ${item.points.length}点 | (${item.handles.map((v) => v.toFixed(2)).join(", ")}) | ${escapeMarkdownCell(item.memo)} |`,
      );
    }
  }
  return lines.join("\n");
}

export function formatKeyframeGraphPlanCsv(
  property: KeyframePropertyDto,
  points: readonly KeyframeGraphPointSpec[],
  recipes: readonly KeyframeGraphRecipe[],
): string {
  const header = ["区分", "固定", "名称", "項目", "時刻(ms)", "値/点数", "緩急", "ハンドル", "メモ"]
    .map(escapeCsvFormulaCell)
    .join(",");
  const rows: string[] = [];
  const propLabel = getKeyframePropertyMeta(property).label;
  for (const pt of points) {
    rows.push(
      [
        "現在点",
        "-",
        propLabel,
        propLabel,
        String(pt.timeMs),
        pt.value.toFixed(2),
        formatEasingLabel(pt.easingKind),
        pt.handles.map((v) => v.toFixed(2)).join(" / "),
        "",
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }
  for (const item of sortKeyframeGraphRecipes(recipes)) {
    rows.push(
      [
        "独自レシピ",
        item.favorite ? "★" : "",
        scrubAbsolutePaths(item.label),
        getKeyframePropertyMeta(item.property).label,
        "",
        `${item.points.length}点`,
        "独自緩急",
        item.handles.map((v) => v.toFixed(2)).join(" / "),
        scrubAbsolutePaths(item.memo),
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function formatKeyframeGraphPackJson(
  recipes: readonly KeyframeGraphRecipe[],
  exportedAtIso: string = new Date().toISOString(),
): ExportKeyframeGraphPackResult {
  const ordered = sortKeyframeGraphRecipes(recipes);
  if (ordered.length === 0) {
    return {
      ok: false,
      json: "",
      error: "保存済みの独自レシピが0件のためJSON書き出しはできません。",
    };
  }
  const payload = {
    schema: KEYFRAME_GRAPH_PACK_SCHEMA,
    version: 1,
    exportedAt: exportedAtIso,
    recipes: ordered.map((item) => ({
      label: sanitizeKeyframeText(item.label, KEYFRAME_GRAPH_LABEL_MAX_LEN),
      memo: sanitizeKeyframeText(item.memo, KEYFRAME_GRAPH_MEMO_MAX_LEN),
      property: item.property,
      handles: [...item.handles],
      favorite: item.favorite,
      points: item.points.map((pt) => ({
        timeMs: pt.timeMs,
        value: pt.value,
        easingKind: pt.easingKind,
        handles: [...pt.handles],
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
  while (isBuiltInSplinePresetLabel(candidate) || takenLabels.has(candidate.trim().toLowerCase())) {
    seq += 1;
    const suffix = ` (${seq})`;
    const truncated = baseLabel.slice(0, Math.max(1, KEYFRAME_GRAPH_LABEL_MAX_LEN - suffix.length));
    candidate = `${truncated}${suffix}`;
  }
  return candidate;
}

export function importKeyframeGraphPackJson(
  rawJson: string,
  existingRecipes: readonly KeyframeGraphRecipe[],
  policy: KeyframeGraphImportConflictPolicy,
  nowMs: number = Date.now(),
): ImportKeyframeGraphPackResult {
  const emptySummary: ImportKeyframeGraphSummary = {
    added: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    rejected: 0,
  };
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      nextRecipes: sortKeyframeGraphRecipes(existingRecipes),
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
      nextRecipes: sortKeyframeGraphRecipes(existingRecipes),
      summary: emptySummary,
      error: "JSONの形式が破損しているため取り込めませんでした。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      nextRecipes: sortKeyframeGraphRecipes(existingRecipes),
      summary: emptySummary,
      error: "キーフレームパック形式（オブジェクト）ではありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.schema !== KEYFRAME_GRAPH_PACK_SCHEMA ||
    obj.version !== 1 ||
    !Array.isArray(obj.recipes)
  ) {
    return {
      ok: false,
      nextRecipes: sortKeyframeGraphRecipes(existingRecipes),
      summary: emptySummary,
      error: `対応形式（${KEYFRAME_GRAPH_PACK_SCHEMA} v1）ではないため取り込めませんでした。`,
    };
  }

  const nextRecipes = existingRecipes.map((item) => ({ ...item }));
  const existingIds = new Set(nextRecipes.map((item) => item.id));
  const takenLabels = new Set(nextRecipes.map((item) => item.label.trim().toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  let rejected = 0;

  for (const rawEntry of obj.recipes) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      rejected += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const rawLabel = sanitizeKeyframeText(entry.label, KEYFRAME_GRAPH_LABEL_MAX_LEN);
    const handles = parseStrictHandles(entry.handles);
    if (
      !rawLabel ||
      !isValidKeyframeProperty(entry.property) ||
      !handles ||
      !Array.isArray(entry.points)
    ) {
      rejected += 1;
      continue;
    }
    const points: KeyframeGraphPointSpec[] = [];
    let invalidPoint = false;
    for (const rawPt of entry.points) {
      const pt = parseStrictPoint(rawPt);
      if (!pt) {
        invalidPoint = true;
        break;
      }
      points.push(pt);
    }
    if (invalidPoint) {
      rejected += 1;
      continue;
    }

    const memo = sanitizeKeyframeText(entry.memo ?? "", KEYFRAME_GRAPH_MEMO_MAX_LEN);
    const favorite = entry.favorite === true;
    const builtInConflict = isBuiltInSplinePresetLabel(rawLabel);
    const existingIndex = nextRecipes.findIndex(
      (item) => item.label.trim().toLowerCase() === rawLabel.toLowerCase(),
    );

    if (builtInConflict) {
      if (policy === "rename") {
        const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
        const id = generateRecipeId(existingIds);
        existingIds.add(id);
        takenLabels.add(finalLabel.toLowerCase());
        nextRecipes.push({
          id,
          label: finalLabel,
          memo,
          property: entry.property,
          points,
          handles,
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
        const cur = nextRecipes[existingIndex];
        nextRecipes[existingIndex] = {
          ...cur,
          label: rawLabel,
          memo,
          property: entry.property,
          points,
          handles,
          favorite,
          updatedAt: Math.max(0, Math.round(nowMs)),
        };
        overwritten += 1;
        continue;
      }
      const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
      const id = generateRecipeId(existingIds);
      existingIds.add(id);
      takenLabels.add(finalLabel.toLowerCase());
      nextRecipes.push({
        id,
        label: finalLabel,
        memo,
        property: entry.property,
        points,
        handles,
        favorite,
        updatedAt: Math.max(0, Math.round(nowMs)),
        isCustom: true,
      });
      renamed += 1;
      continue;
    }

    const id = generateRecipeId(existingIds);
    existingIds.add(id);
    takenLabels.add(rawLabel.toLowerCase());
    nextRecipes.push({
      id,
      label: rawLabel,
      memo,
      property: entry.property,
      points,
      handles,
      favorite,
      updatedAt: Math.max(0, Math.round(nowMs)),
      isCustom: true,
    });
    added += 1;
  }

  return {
    ok: true,
    nextRecipes: sortKeyframeGraphRecipes(nextRecipes),
    summary: { added, overwritten, renamed, skipped, rejected },
  };
}
