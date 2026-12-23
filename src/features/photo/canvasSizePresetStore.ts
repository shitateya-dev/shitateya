import {
  CANVAS_ANCHOR_GRID,
  CANVAS_FILL_MODE_OPTIONS,
  type CanvasAnchor,
  type CanvasExtensionFillMode,
  type CanvasPresetStorageLike,
  type CanvasResizePlan,
  CUSTOM_CANVAS_PRESETS_STORAGE_KEY,
  DEFAULT_CANVAS_FILL_HEX,
  formatCanvasAspectRatio,
  getCanvasAnchorMeta,
  MAX_CANVAS_SIZE_PX,
  MIN_CANVAS_SIZE_PX,
  normalizeCanvasFillHex,
  PHOTO_CANVAS_SIZE_PRESETS,
} from "./canvasSizeEngine";

export const CANVAS_SIZE_PACK_SCHEMA = "shitateya.canvasSizePack.v1";
export const CANVAS_SIZE_HISTORY_MAX = 50;
export const CANVAS_SIZE_LABEL_MAX_LEN = 60;
export const CANVAS_SIZE_MEMO_MAX_LEN = 200;

export type CanvasSizeImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface CanvasSizeCustomSpec {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly width: number;
  readonly height: number;
  readonly aspectLabel: string;
  readonly anchor: CanvasAnchor;
  readonly fillMode: CanvasExtensionFillMode;
  readonly fillHex: string;
  readonly hasExtendedSpec: boolean;
  readonly favorite: boolean;
  readonly updatedAt: number;
  readonly isCustom: true;
}

export interface LoadCanvasSizeSpecsResult {
  readonly specs: CanvasSizeCustomSpec[];
  readonly recoveredCorruptCount: number;
  readonly storageCorrupt: boolean;
}

export interface CanvasSizeDraftState {
  readonly relativeMode: boolean;
  readonly targetWidth: number;
  readonly targetHeight: number;
  readonly deltaW: number;
  readonly deltaH: number;
  readonly aspectLocked: boolean;
  readonly anchor: CanvasAnchor;
  readonly fillMode: CanvasExtensionFillMode;
  readonly fillHex: string;
}

export interface CanvasSizeHistoryState {
  readonly entries: readonly CanvasSizeDraftState[];
  readonly index: number;
}

export interface CanvasSizeSnapshot {
  readonly width: number;
  readonly height: number;
  readonly relativeMode: boolean;
  readonly deltaW: number;
  readonly deltaH: number;
  readonly aspectLocked: boolean;
  readonly anchor: CanvasAnchor;
  readonly fillMode: CanvasExtensionFillMode;
  readonly fillHex: string;
}

export interface CanvasSizeDiffResult {
  readonly count: number;
  readonly fields: readonly ("width" | "height" | "anchor" | "fillMode" | "fillHex")[];
  readonly deltaWidth: number;
  readonly deltaHeight: number;
  readonly dimensionLabel: string;
}

export interface ExportCanvasSizePackResult {
  readonly ok: boolean;
  readonly json: string;
  readonly error?: string;
}

export interface ImportCanvasSizeSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
}

export interface ImportCanvasSizePackResult {
  readonly ok: boolean;
  readonly nextSpecs: CanvasSizeCustomSpec[];
  readonly summary: ImportCanvasSizeSummary;
  readonly error?: string;
}

const VALID_ANCHOR_IDS = new Set<string>(CANVAS_ANCHOR_GRID.map((item) => item.id));
const VALID_FILL_MODE_IDS = new Set<string>(CANVAS_FILL_MODE_OPTIONS.map((item) => item.id));
const STRICT_HEX_RE = /^#[0-9A-Fa-f]{6}$/;

const ABSOLUTE_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/[^\s"'`<>]+/gi,
  /(?:^|[\s(])(?:\/(?:Users|home|mnt|tmp|var|etc|opt|root)\/[^\s"'`<>),;]+)/g,
  /[A-Za-z]:\\[^\s"'`<>),;]+/g,
];

let memoryCanvasSizeSpecs: CanvasSizeCustomSpec[] = [];

function resolveStorage(explicit?: CanvasPresetStorageLike | null): CanvasPresetStorageLike | null {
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
      const leadingSpace = match.startsWith(" ") || match.startsWith("(") ? match[0] : "";
      return `${leadingSpace}[path]`;
    });
  }
  return next;
}

export function sanitizeSpecText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = scrubAbsolutePaths(stripControlChars(raw)).replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function isValidCanvasAnchor(raw: unknown): raw is CanvasAnchor {
  return typeof raw === "string" && VALID_ANCHOR_IDS.has(raw);
}

export function isValidCanvasFillMode(raw: unknown): raw is CanvasExtensionFillMode {
  return typeof raw === "string" && VALID_FILL_MODE_IDS.has(raw);
}

export function isStrictHexColor(raw: unknown): raw is string {
  return typeof raw === "string" && STRICT_HEX_RE.test(raw.trim());
}

export function isBuiltInCanvasPresetId(id: string): boolean {
  return PHOTO_CANVAS_SIZE_PRESETS.some((preset) => (preset.id as string) === id);
}

export function isBuiltInCanvasPresetLabel(label: string): boolean {
  const normalized = label.trim().toLowerCase();
  return PHOTO_CANVAS_SIZE_PRESETS.some(
    (preset) => preset.label.trim().toLowerCase() === normalized,
  );
}

export function getFillModeLabel(mode: CanvasExtensionFillMode): string {
  const found = CANVAS_FILL_MODE_OPTIONS.find((item) => item.id === mode);
  return found ? found.label : mode;
}

function generateCustomId(width: number, height: number, existingIds: ReadonlySet<string>): string {
  let seq = 1;
  let candidate = `custom_${width}x${height}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `custom_${width}x${height}_${seq}`;
  }
  return candidate;
}

function parseStoredSpec(
  rawItem: unknown,
  seenIds: Set<string>,
  seenLabels: Set<string>,
): CanvasSizeCustomSpec | null {
  if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
    return null;
  }
  const obj = rawItem as Record<string, unknown>;
  const id = typeof obj.id === "string" ? stripControlChars(obj.id).trim() : "";
  const label = sanitizeSpecText(obj.label, CANVAS_SIZE_LABEL_MAX_LEN);
  const rawW = obj.width;
  const rawH = obj.height;
  if (typeof rawW !== "number" || typeof rawH !== "number") return null;
  if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) return null;
  const width = Math.round(rawW);
  const height = Math.round(rawH);
  if (
    !id ||
    isBuiltInCanvasPresetId(id) ||
    !label ||
    width < MIN_CANVAS_SIZE_PX ||
    width > MAX_CANVAS_SIZE_PX ||
    height < MIN_CANVAS_SIZE_PX ||
    height > MAX_CANVAS_SIZE_PX ||
    seenIds.has(id)
  ) {
    return null;
  }
  const normalizedLabel = label.toLowerCase();
  if (seenLabels.has(normalizedLabel)) {
    return null;
  }

  const hasAnchorField = obj.anchor !== undefined;
  const hasFillModeField = obj.fillMode !== undefined;
  const hasFillHexField = obj.fillHex !== undefined;
  if (hasAnchorField && !isValidCanvasAnchor(obj.anchor)) return null;
  if (hasFillModeField && !isValidCanvasFillMode(obj.fillMode)) return null;
  if (hasFillHexField && !isStrictHexColor(obj.fillHex)) return null;

  const hasExtendedSpec =
    typeof obj.hasExtendedSpec === "boolean"
      ? obj.hasExtendedSpec
      : hasAnchorField || hasFillModeField || hasFillHexField || typeof obj.memo === "string";

  const anchor: CanvasAnchor = isValidCanvasAnchor(obj.anchor) ? obj.anchor : "center";
  const fillMode: CanvasExtensionFillMode = isValidCanvasFillMode(obj.fillMode)
    ? obj.fillMode
    : "solid";
  const fillHex = isStrictHexColor(obj.fillHex)
    ? obj.fillHex.trim().toUpperCase()
    : DEFAULT_CANVAS_FILL_HEX;
  const memo = sanitizeSpecText(obj.memo, CANVAS_SIZE_MEMO_MAX_LEN);
  const favorite = obj.favorite === true;
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
      ? Math.round(obj.updatedAt)
      : 0;

  seenIds.add(id);
  seenLabels.add(normalizedLabel);
  return {
    id,
    label,
    memo,
    width,
    height,
    aspectLabel: formatCanvasAspectRatio(width, height),
    anchor,
    fillMode,
    fillHex,
    hasExtendedSpec,
    favorite,
    updatedAt,
    isCustom: true,
  };
}

export function sortCanvasSizeSpecs(
  specs: readonly CanvasSizeCustomSpec[],
): CanvasSizeCustomSpec[] {
  return [...specs].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return 0;
  });
}

export function filterCanvasSizeSpecs(
  specs: readonly CanvasSizeCustomSpec[],
  query: string,
): CanvasSizeCustomSpec[] {
  const ordered = sortCanvasSizeSpecs(specs);
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return ordered;
  return ordered.filter((spec) => {
    const anchorLabel = getCanvasAnchorMeta(spec.anchor).label.toLowerCase();
    const fillLabel = getFillModeLabel(spec.fillMode).toLowerCase();
    const dimsMul = `${spec.width}×${spec.height}`;
    const dimsX = `${spec.width}x${spec.height}`;
    return (
      spec.label.toLowerCase().includes(trimmed) ||
      spec.memo.toLowerCase().includes(trimmed) ||
      dimsMul.includes(trimmed) ||
      dimsX.includes(trimmed) ||
      anchorLabel.includes(trimmed) ||
      fillLabel.includes(trimmed)
    );
  });
}

export function loadCanvasSizeSpecs(
  storage?: CanvasPresetStorageLike | null,
): LoadCanvasSizeSpecsResult {
  const target = resolveStorage(storage);
  if (!target) {
    return {
      specs: sortCanvasSizeSpecs(memoryCanvasSizeSpecs.map((item) => ({ ...item }))),
      recoveredCorruptCount: 0,
      storageCorrupt: false,
    };
  }
  try {
    const raw = target.getItem(CUSTOM_CANVAS_PRESETS_STORAGE_KEY);
    if (!raw) {
      return { specs: [], recoveredCorruptCount: 0, storageCorrupt: false };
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
      return { specs: [], recoveredCorruptCount: 0, storageCorrupt: true };
    }
    const seenIds = new Set<string>();
    const seenLabels = new Set<string>();
    const restored: CanvasSizeCustomSpec[] = [];
    let corruptCount = 0;
    for (const item of rawList) {
      const spec = parseStoredSpec(item, seenIds, seenLabels);
      if (spec) {
        restored.push(spec);
      } else {
        corruptCount += 1;
      }
    }
    return {
      specs: sortCanvasSizeSpecs(restored),
      recoveredCorruptCount: corruptCount,
      storageCorrupt: false,
    };
  } catch {
    return { specs: [], recoveredCorruptCount: 0, storageCorrupt: true };
  }
}

export function saveCanvasSizeSpecs(
  specs: readonly CanvasSizeCustomSpec[],
  storage?: CanvasPresetStorageLike | null,
): void {
  const sorted = sortCanvasSizeSpecs(specs);
  memoryCanvasSizeSpecs = sorted.map((item) => ({ ...item }));
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(
      CUSTOM_CANVAS_PRESETS_STORAGE_KEY,
      JSON.stringify({ version: 2, presets: sorted }),
    );
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

export function clearCanvasSizeSpecs(storage?: CanvasPresetStorageLike | null): void {
  memoryCanvasSizeSpecs = [];
  const target = resolveStorage(storage);
  if (!target?.removeItem) return;
  try {
    target.removeItem(CUSTOM_CANVAS_PRESETS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export interface CreateCanvasSizeSpecInput {
  readonly label: string;
  readonly memo?: string;
  readonly width: number;
  readonly height: number;
  readonly anchor: CanvasAnchor;
  readonly fillMode: CanvasExtensionFillMode;
  readonly fillHex: string;
  readonly favorite?: boolean;
}

export type CreateCanvasSizeSpecResult =
  | {
      readonly ok: true;
      readonly spec: CanvasSizeCustomSpec;
      readonly nextSpecs: CanvasSizeCustomSpec[];
    }
  | { readonly ok: false; readonly error: string };

export function createCanvasSizeSpec(
  input: CreateCanvasSizeSpecInput,
  existingSpecs: readonly CanvasSizeCustomSpec[],
  nowMs: number = Date.now(),
): CreateCanvasSizeSpecResult {
  const label = sanitizeSpecText(input.label, CANVAS_SIZE_LABEL_MAX_LEN);
  if (label.length === 0) {
    return { ok: false, error: "規格名を入力してください。" };
  }
  if (!Number.isFinite(input.width) || !Number.isFinite(input.height)) {
    return { ok: false, error: "幅と高さには有効な数値を入力してください。" };
  }
  const width = Math.round(input.width);
  const height = Math.round(input.height);
  if (
    width < MIN_CANVAS_SIZE_PX ||
    width > MAX_CANVAS_SIZE_PX ||
    height < MIN_CANVAS_SIZE_PX ||
    height > MAX_CANVAS_SIZE_PX
  ) {
    return {
      ok: false,
      error: `幅・高さは ${MIN_CANVAS_SIZE_PX}px〜${MAX_CANVAS_SIZE_PX}px の範囲で指定してください。`,
    };
  }
  if (!isValidCanvasAnchor(input.anchor)) {
    return { ok: false, error: "基準位置の指定が不正です。" };
  }
  if (!isValidCanvasFillMode(input.fillMode)) {
    return { ok: false, error: "余白の背景埋め方式が不正です。" };
  }
  if (!isStrictHexColor(input.fillHex)) {
    return { ok: false, error: "背景色は #RRGGBB 形式で指定してください。" };
  }
  const normalized = label.toLowerCase();
  if (
    isBuiltInCanvasPresetLabel(label) ||
    existingSpecs.some((item) => item.label.trim().toLowerCase() === normalized)
  ) {
    return { ok: false, error: `「${label}」はすでに登録されています。` };
  }
  const existingIds = new Set(existingSpecs.map((item) => item.id));
  const id = generateCustomId(width, height, existingIds);
  const spec: CanvasSizeCustomSpec = {
    id,
    label,
    memo: sanitizeSpecText(input.memo ?? "", CANVAS_SIZE_MEMO_MAX_LEN),
    width,
    height,
    aspectLabel: formatCanvasAspectRatio(width, height),
    anchor: input.anchor,
    fillMode: input.fillMode,
    fillHex: normalizeCanvasFillHex(input.fillHex, DEFAULT_CANVAS_FILL_HEX),
    hasExtendedSpec: true,
    favorite: input.favorite === true,
    updatedAt: Math.max(0, Math.round(nowMs)),
    isCustom: true,
  };
  return {
    ok: true,
    spec,
    nextSpecs: sortCanvasSizeSpecs([...existingSpecs, spec]),
  };
}

export function toggleCanvasSizeSpecFavorite(
  existingSpecs: readonly CanvasSizeCustomSpec[],
  specId: string,
): CanvasSizeCustomSpec[] {
  const next = existingSpecs.map((item) =>
    item.id === specId ? { ...item, favorite: !item.favorite } : item,
  );
  return sortCanvasSizeSpecs(next);
}

export function removeCanvasSizeSpec(
  existingSpecs: readonly CanvasSizeCustomSpec[],
  specId: string,
): CanvasSizeCustomSpec[] {
  if (isBuiltInCanvasPresetId(specId)) {
    return sortCanvasSizeSpecs(existingSpecs);
  }
  return sortCanvasSizeSpecs(existingSpecs.filter((item) => item.id !== specId));
}

export function createCanvasSizeHistory(initial: CanvasSizeDraftState): CanvasSizeHistoryState {
  return {
    entries: [{ ...initial }],
    index: 0,
  };
}

export function areCanvasSizeDraftsEqual(
  a: CanvasSizeDraftState,
  b: CanvasSizeDraftState,
): boolean {
  return (
    a.relativeMode === b.relativeMode &&
    a.targetWidth === b.targetWidth &&
    a.targetHeight === b.targetHeight &&
    a.deltaW === b.deltaW &&
    a.deltaH === b.deltaH &&
    a.aspectLocked === b.aspectLocked &&
    a.anchor === b.anchor &&
    a.fillMode === b.fillMode &&
    a.fillHex.toUpperCase() === b.fillHex.toUpperCase()
  );
}

export function pushCanvasSizeHistory(
  history: CanvasSizeHistoryState,
  next: CanvasSizeDraftState,
): CanvasSizeHistoryState {
  const current = history.entries[history.index];
  if (current && areCanvasSizeDraftsEqual(current, next)) {
    return history;
  }
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push({ ...next });
  if (sliced.length > CANVAS_SIZE_HISTORY_MAX) {
    const excess = sliced.length - CANVAS_SIZE_HISTORY_MAX;
    const trimmed = sliced.slice(excess);
    return { entries: trimmed, index: trimmed.length - 1 };
  }
  return { entries: sliced, index: sliced.length - 1 };
}

export function undoCanvasSizeHistory(history: CanvasSizeHistoryState): CanvasSizeHistoryState {
  if (history.index <= 0) return history;
  return { entries: history.entries, index: history.index - 1 };
}

export function redoCanvasSizeHistory(history: CanvasSizeHistoryState): CanvasSizeHistoryState {
  if (history.index >= history.entries.length - 1) return history;
  return { entries: history.entries, index: history.index + 1 };
}

function formatSigned(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

export function computeCanvasSizeDiff(
  a: CanvasSizeSnapshot | null,
  b: CanvasSizeSnapshot | null,
): CanvasSizeDiffResult {
  if (!a || !b) {
    return { count: 0, fields: [], deltaWidth: 0, deltaHeight: 0, dimensionLabel: "0×0" };
  }
  const fields: ("width" | "height" | "anchor" | "fillMode" | "fillHex")[] = [];
  if (a.width !== b.width) fields.push("width");
  if (a.height !== b.height) fields.push("height");
  if (a.anchor !== b.anchor) fields.push("anchor");
  if (a.fillMode !== b.fillMode) fields.push("fillMode");
  if (a.fillHex.toUpperCase() !== b.fillHex.toUpperCase()) fields.push("fillHex");
  const deltaWidth = b.width - a.width;
  const deltaHeight = b.height - a.height;
  return {
    count: fields.length,
    fields,
    deltaWidth,
    deltaHeight,
    dimensionLabel: `${formatSigned(deltaWidth)}×${formatSigned(deltaHeight)} px`,
  };
}

export function escapeCsvFormulaCell(raw: string): string {
  const cleaned = stripControlChars(raw);
  const needsFormulaGuard =
    cleaned.length > 0 &&
    (cleaned[0] === "=" ||
      cleaned[0] === "+" ||
      cleaned[0] === "-" ||
      cleaned[0] === "@" ||
      raw.startsWith("\t") ||
      raw.startsWith("\r"));
  const guarded = needsFormulaGuard ? `'${cleaned}` : cleaned;
  const escaped = guarded.replace(/"/g, '""');
  return `"${escaped}"`;
}

function escapeMarkdownCell(raw: string): string {
  return scrubAbsolutePaths(stripControlChars(raw)).replace(/\|/g, "\\|").trim() || "-";
}

export function formatCanvasSizePlanMarkdown(
  plan: CanvasResizePlan,
  specs: readonly CanvasSizeCustomSpec[],
): string {
  const anchorLabel = getCanvasAnchorMeta(plan.anchor).label;
  const fillLabel = getFillModeLabel(plan.fillMode);
  const lines: string[] = [
    "# キャンバスサイズ・余白変更 仕様書",
    "",
    "## 現在の変更計画",
    `- 現在サイズ: ${plan.currentWidth}×${plan.currentHeight} px (${formatCanvasAspectRatio(plan.currentWidth, plan.currentHeight)})`,
    `- 変更後サイズ: ${plan.targetWidth}×${plan.targetHeight} px (${formatCanvasAspectRatio(plan.targetWidth, plan.targetHeight)})`,
    `- 差分: ${formatSigned(plan.deltaWidth)}×${formatSigned(plan.deltaHeight)} px`,
    `- 基準位置: ${anchorLabel} (移動量 X:${formatSigned(plan.offsetX)} / Y:${formatSigned(plan.offsetY)} px)`,
    `- 余白の背景埋め: ${fillLabel}${plan.fillMode === "solid" ? ` (${plan.fillHex})` : ""}`,
    "",
    `## 保存済み独自規格（${specs.length}件）`,
  ];

  const ordered = sortCanvasSizeSpecs(specs);
  if (ordered.length === 0) {
    lines.push("保存済みの独自規格はありません。");
  } else {
    lines.push("| 固定 | 規格名 | 寸法 (px) | 比率 | 基準位置 | 余白埋め | 背景色 | メモ |");
    lines.push("| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |");
    for (const spec of ordered) {
      lines.push(
        `| ${spec.favorite ? "★" : "-"} | ${escapeMarkdownCell(spec.label)} | ${spec.width}×${spec.height} | ${spec.aspectLabel} | ${getCanvasAnchorMeta(spec.anchor).label} | ${getFillModeLabel(spec.fillMode)} | ${spec.fillHex} | ${escapeMarkdownCell(spec.memo)} |`,
      );
    }
  }
  return lines.join("\n");
}

export function formatCanvasSizePlanCsv(
  plan: CanvasResizePlan,
  specs: readonly CanvasSizeCustomSpec[],
): string {
  const header = [
    "区分",
    "固定",
    "規格名",
    "幅(px)",
    "高さ(px)",
    "比率",
    "基準位置",
    "余白埋め",
    "背景色",
    "メモ",
  ]
    .map(escapeCsvFormulaCell)
    .join(",");

  const rows: string[] = [
    [
      "変更計画",
      "-",
      "現在の変更計画",
      String(plan.targetWidth),
      String(plan.targetHeight),
      formatCanvasAspectRatio(plan.targetWidth, plan.targetHeight),
      getCanvasAnchorMeta(plan.anchor).label,
      getFillModeLabel(plan.fillMode),
      plan.fillHex,
      `現在 ${plan.currentWidth}x${plan.currentHeight} / 差分 ${formatSigned(plan.deltaWidth)}x${formatSigned(plan.deltaHeight)}`,
    ]
      .map(escapeCsvFormulaCell)
      .join(","),
  ];

  for (const spec of sortCanvasSizeSpecs(specs)) {
    rows.push(
      [
        "独自規格",
        spec.favorite ? "★" : "",
        scrubAbsolutePaths(spec.label),
        String(spec.width),
        String(spec.height),
        spec.aspectLabel,
        getCanvasAnchorMeta(spec.anchor).label,
        getFillModeLabel(spec.fillMode),
        spec.fillHex,
        scrubAbsolutePaths(spec.memo),
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }

  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function formatCanvasSizePackJson(
  specs: readonly CanvasSizeCustomSpec[],
  exportedAtIso: string = new Date().toISOString(),
): ExportCanvasSizePackResult {
  const ordered = sortCanvasSizeSpecs(specs);
  if (ordered.length === 0) {
    return {
      ok: false,
      json: "",
      error: "保存済みの独自規格が0件のためJSON書き出しはできません。",
    };
  }
  const payload = {
    schema: CANVAS_SIZE_PACK_SCHEMA,
    version: 1,
    exportedAt: exportedAtIso,
    specs: ordered.map((spec) => ({
      label: sanitizeSpecText(spec.label, CANVAS_SIZE_LABEL_MAX_LEN),
      memo: sanitizeSpecText(spec.memo, CANVAS_SIZE_MEMO_MAX_LEN),
      width: spec.width,
      height: spec.height,
      anchor: spec.anchor,
      fillMode: spec.fillMode,
      fillHex: spec.fillHex,
      favorite: spec.favorite,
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
  while (isBuiltInCanvasPresetLabel(candidate) || takenLabels.has(candidate.trim().toLowerCase())) {
    seq += 1;
    const suffix = ` (${seq})`;
    const truncated = baseLabel.slice(0, Math.max(1, CANVAS_SIZE_LABEL_MAX_LEN - suffix.length));
    candidate = `${truncated}${suffix}`;
  }
  return candidate;
}

export function importCanvasSizePackJson(
  rawJson: string,
  existingSpecs: readonly CanvasSizeCustomSpec[],
  policy: CanvasSizeImportConflictPolicy,
  nowMs: number = Date.now(),
): ImportCanvasSizePackResult {
  const emptySummary: ImportCanvasSizeSummary = {
    added: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    rejected: 0,
  };
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      nextSpecs: sortCanvasSizeSpecs(existingSpecs),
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
      nextSpecs: sortCanvasSizeSpecs(existingSpecs),
      summary: emptySummary,
      error: "JSONの形式が破損しているため取り込めませんでした。",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      nextSpecs: sortCanvasSizeSpecs(existingSpecs),
      summary: emptySummary,
      error: "キャンバス規格パック形式（オブジェクト）ではありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== CANVAS_SIZE_PACK_SCHEMA || obj.version !== 1 || !Array.isArray(obj.specs)) {
    return {
      ok: false,
      nextSpecs: sortCanvasSizeSpecs(existingSpecs),
      summary: emptySummary,
      error: `対応形式（${CANVAS_SIZE_PACK_SCHEMA} v1）ではないため取り込めませんでした。`,
    };
  }

  const nextSpecs = existingSpecs.map((item) => ({ ...item }));
  const existingIds = new Set(nextSpecs.map((item) => item.id));
  const takenLabels = new Set(nextSpecs.map((item) => item.label.trim().toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  let rejected = 0;

  for (const rawEntry of obj.specs) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      rejected += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const rawLabel = sanitizeSpecText(entry.label, CANVAS_SIZE_LABEL_MAX_LEN);
    const rawW = entry.width;
    const rawH = entry.height;
    if (
      !rawLabel ||
      typeof rawW !== "number" ||
      typeof rawH !== "number" ||
      !Number.isFinite(rawW) ||
      !Number.isFinite(rawH)
    ) {
      rejected += 1;
      continue;
    }
    const width = Math.round(rawW);
    const height = Math.round(rawH);
    if (
      width < MIN_CANVAS_SIZE_PX ||
      width > MAX_CANVAS_SIZE_PX ||
      height < MIN_CANVAS_SIZE_PX ||
      height > MAX_CANVAS_SIZE_PX ||
      !isValidCanvasAnchor(entry.anchor) ||
      !isValidCanvasFillMode(entry.fillMode) ||
      !isStrictHexColor(entry.fillHex)
    ) {
      rejected += 1;
      continue;
    }

    const memo = sanitizeSpecText(entry.memo ?? "", CANVAS_SIZE_MEMO_MAX_LEN);
    const fillHex = normalizeCanvasFillHex(entry.fillHex, DEFAULT_CANVAS_FILL_HEX);
    const favorite = entry.favorite === true;
    const builtInConflict = isBuiltInCanvasPresetLabel(rawLabel);
    const existingIndex = nextSpecs.findIndex(
      (item) => item.label.trim().toLowerCase() === rawLabel.toLowerCase(),
    );

    if (builtInConflict) {
      if (policy === "rename") {
        const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
        const id = generateCustomId(width, height, existingIds);
        existingIds.add(id);
        takenLabels.add(finalLabel.toLowerCase());
        nextSpecs.push({
          id,
          label: finalLabel,
          memo,
          width,
          height,
          aspectLabel: formatCanvasAspectRatio(width, height),
          anchor: entry.anchor,
          fillMode: entry.fillMode,
          fillHex,
          hasExtendedSpec: true,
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
        const current = nextSpecs[existingIndex];
        nextSpecs[existingIndex] = {
          ...current,
          label: rawLabel,
          memo,
          width,
          height,
          aspectLabel: formatCanvasAspectRatio(width, height),
          anchor: entry.anchor,
          fillMode: entry.fillMode,
          fillHex,
          hasExtendedSpec: true,
          favorite,
          updatedAt: Math.max(0, Math.round(nowMs)),
        };
        overwritten += 1;
        continue;
      }
      const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
      const id = generateCustomId(width, height, existingIds);
      existingIds.add(id);
      takenLabels.add(finalLabel.toLowerCase());
      nextSpecs.push({
        id,
        label: finalLabel,
        memo,
        width,
        height,
        aspectLabel: formatCanvasAspectRatio(width, height),
        anchor: entry.anchor,
        fillMode: entry.fillMode,
        fillHex,
        hasExtendedSpec: true,
        favorite,
        updatedAt: Math.max(0, Math.round(nowMs)),
        isCustom: true,
      });
      renamed += 1;
      continue;
    }

    const id = generateCustomId(width, height, existingIds);
    existingIds.add(id);
    takenLabels.add(rawLabel.toLowerCase());
    nextSpecs.push({
      id,
      label: rawLabel,
      memo,
      width,
      height,
      aspectLabel: formatCanvasAspectRatio(width, height),
      anchor: entry.anchor,
      fillMode: entry.fillMode,
      fillHex,
      hasExtendedSpec: true,
      favorite,
      updatedAt: Math.max(0, Math.round(nowMs)),
      isCustom: true,
    });
    added += 1;
  }

  return {
    ok: true,
    nextSpecs: sortCanvasSizeSpecs(nextSpecs),
    summary: { added, overwritten, renamed, skipped, rejected },
  };
}
