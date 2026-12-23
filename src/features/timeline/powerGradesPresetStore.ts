import {
  getPowerGradeCategoryLabel,
  type PowerGradeCategory,
  type PowerGradeStill,
  serializePowerGradesJson,
} from "./powerGradesEngine";

export type PowerGradeExportFormat = "markdown" | "csv" | "json";
export type PowerGradeDuplicatePolicy = "skip" | "overwrite" | "rename";
export type PowerGradeAbSlot = "A" | "B";

export interface PowerGradeSnapshot {
  readonly stillId: string;
  readonly name: string;
  readonly category: PowerGradeCategory;
  readonly swatches: readonly [string, string, string];
  readonly exposure: number;
  readonly contrast: number;
  readonly highlights: number;
  readonly shadows: number;
  readonly saturation: number;
  readonly temperature: number;
  readonly tint: number;
  readonly hue: number;
  readonly lutIntensity: number;
}

export interface PowerGradeHistoryState {
  readonly past: readonly PowerGradeSnapshot[];
  readonly present: PowerGradeSnapshot | null;
  readonly future: readonly PowerGradeSnapshot[];
}

export interface PowerGradeAbState {
  readonly slotA: PowerGradeSnapshot | null;
  readonly slotB: PowerGradeSnapshot | null;
  readonly activeSlot: PowerGradeAbSlot | null;
}

export interface PowerGradeSharePayload {
  readonly stills: readonly PowerGradeStill[];
  readonly customOnly: readonly PowerGradeStill[];
  readonly favoriteIds: readonly string[];
}

export interface PowerGradeJsonPackItem {
  readonly name: string;
  readonly category: PowerGradeCategory;
  readonly swatches: readonly [string, string, string];
  readonly exposure: number;
  readonly contrast: number;
  readonly highlights: number;
  readonly shadows: number;
  readonly saturation: number;
  readonly temperature: number;
  readonly tint: number;
  readonly hue: number;
  readonly lutIntensity: number;
  readonly favorite?: boolean;
}

export interface PowerGradeJsonPack {
  readonly format: "shitateya.powerGradesPack.v1";
  readonly version: 1;
  readonly exportedAt: string;
  readonly stills: readonly PowerGradeJsonPackItem[];
}

export interface PowerGradeImportPlan {
  readonly ok: boolean;
  readonly error?: string;
  readonly items: readonly PowerGradeJsonPackItem[];
  readonly importedJsonForEngine?: string;
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly builtinProtectedCount: number;
  readonly sanitizedCount: number;
}

export const MAX_POWER_GRADE_HISTORY = 50;
export const POWER_GRADE_FAVORITES_STORAGE_KEY = "shitateya.powerGrades.favorites.v1";
export const POWER_GRADE_AB_STORAGE_KEY = "shitateya.powerGrades.abSlots.v1";
export const POWER_GRADE_PACK_FORMAT = "shitateya.powerGradesPack.v1" as const;

const VALID_CATEGORIES: readonly PowerGradeCategory[] = [
  "cinema",
  "portrait",
  "night",
  "vlog",
  "custom",
];

const DIFF_LABELS: readonly (readonly [keyof PowerGradeSnapshot, string])[] = [
  ["exposure", "露出"],
  ["contrast", "コントラスト"],
  ["highlights", "ハイライト"],
  ["shadows", "シャドウ"],
  ["saturation", "彩度"],
  ["temperature", "色温度"],
  ["tint", "ティント"],
  ["hue", "色相"],
  ["lutIntensity", "LUT強度"],
];

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /\bpg_[a-zA-Z0-9_-]+/,
  /\bstill_[a-zA-Z0-9_-]+/,
  /\bclip_[a-zA-Z0-9_-]+/,
  /\btrack_[a-zA-Z0-9_-]+/,
  /\blut_[a-zA-Z0-9_-]+/,
  /\bbuiltin-[a-zA-Z0-9_-]+/,
  /"id"\s*:/,
  /"lutId"\s*:/,
  /\/Users\//,
  /\/home\//,
  /[A-Za-z]:\\/,
  /file:\/\//i,
];

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function stripPowerGradeControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += input[i];
    else if (code === 0x09) out += " ";
  }
  return out;
}

function sanitizeText(raw: unknown, maxLen: number): { value: string; changed: boolean } {
  if (typeof raw !== "string") return { value: "", changed: raw !== undefined && raw !== null };
  const stripped = stripPowerGradeControlChars(raw).trim();
  const sliced = stripped.slice(0, maxLen);
  return { value: sliced, changed: stripped !== raw.trim() || sliced.length !== stripped.length };
}

function clampFinite(
  raw: unknown,
  min: number,
  max: number,
  fallback: number,
): { value: number; sanitized: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, sanitized: true };
  }
  const clamped = Number(Math.max(min, Math.min(max, raw)).toFixed(2));
  return { value: clamped, sanitized: Math.abs(clamped - raw) > 1e-6 };
}

function isValidCategory(raw: unknown): raw is PowerGradeCategory {
  return typeof raw === "string" && (VALID_CATEGORIES as readonly string[]).includes(raw);
}

function normalizeSwatch(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const clean = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(clean) || /^#[0-9a-f]{3}$/.test(clean)) return clean;
  return fallback;
}

export function extractPowerGradeSnapshot(still: PowerGradeStill): PowerGradeSnapshot {
  const c = still.recipe.color;
  return {
    stillId: still.id,
    name: still.name,
    category: still.category,
    swatches: [still.swatches[0], still.swatches[1], still.swatches[2]],
    exposure: Number((c.exposure ?? 0).toFixed(2)),
    contrast: Number((c.contrast ?? 0).toFixed(2)),
    highlights: Number((c.highlights ?? 0).toFixed(2)),
    shadows: Number((c.shadows ?? 0).toFixed(2)),
    saturation: Number((c.saturation ?? 0).toFixed(2)),
    temperature: Number((c.temperature ?? 0).toFixed(2)),
    tint: Number((c.tint ?? 0).toFixed(2)),
    hue: Number((c.hue ?? 0).toFixed(2)),
    lutIntensity: Number((still.recipe.lut?.intensity ?? 0).toFixed(2)),
  };
}

export function sanitizePowerGradeSnapshot(raw: unknown): PowerGradeSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const name = sanitizeText(rec.name, 48).value;
  if (!name) return null;
  const category: PowerGradeCategory = isValidCategory(rec.category) ? rec.category : "custom";
  const sw = Array.isArray(rec.swatches) ? rec.swatches : [];
  return {
    stillId: typeof rec.stillId === "string" ? rec.stillId.slice(0, 80) : "",
    name,
    category,
    swatches: [
      normalizeSwatch(sw[0], "#334155"),
      normalizeSwatch(sw[1], "#64748b"),
      normalizeSwatch(sw[2], "#cbd5e1"),
    ],
    exposure: clampFinite(rec.exposure, -4, 4, 0).value,
    contrast: clampFinite(rec.contrast, -1, 1, 0).value,
    highlights: clampFinite(rec.highlights, -1, 1, 0).value,
    shadows: clampFinite(rec.shadows, -1, 1, 0).value,
    saturation: clampFinite(rec.saturation, -1, 1, 0).value,
    temperature: clampFinite(rec.temperature, -1, 1, 0).value,
    tint: clampFinite(rec.tint, -1, 1, 0).value,
    hue: clampFinite(rec.hue, -180, 180, 0).value,
    lutIntensity: clampFinite(rec.lutIntensity, 0, 1, 0).value,
  };
}

export function areSnapshotsEqual(
  a: PowerGradeSnapshot | null,
  b: PowerGradeSnapshot | null,
): boolean {
  if (!a || !b) return a === b;
  if (a.name !== b.name || a.category !== b.category) return false;
  return countPowerGradeSnapshotDiffs(a, b) === 0;
}

export function loadFavoritePowerGradeIds(): readonly string[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(POWER_GRADE_FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (v): v is string => typeof v === "string" && v.length > 0 && v.length <= 80,
    );
  } catch {
    return [];
  }
}

export function saveFavoritePowerGradeIds(ids: readonly string[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(POWER_GRADE_FAVORITES_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // ignore
  }
}

export function toggleFavoritePowerGradeId(
  favoriteIds: readonly string[],
  stillId: string,
): readonly string[] {
  if (favoriteIds.includes(stillId)) return favoriteIds.filter((id) => id !== stillId);
  return [stillId, ...favoriteIds];
}

export function loadPowerGradeAbSlots(): PowerGradeAbState {
  const empty: PowerGradeAbState = { slotA: null, slotB: null, activeSlot: null };
  const storage = getSafeStorage();
  if (!storage) return empty;
  try {
    const raw = storage.getItem(POWER_GRADE_AB_STORAGE_KEY);
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return empty;
    const rec = parsed as Record<string, unknown>;
    const slotA = sanitizePowerGradeSnapshot(rec.slotA);
    const slotB = sanitizePowerGradeSnapshot(rec.slotB);
    const activeSlot: PowerGradeAbSlot | null =
      rec.activeSlot === "A" && slotA ? "A" : rec.activeSlot === "B" && slotB ? "B" : null;
    return { slotA, slotB, activeSlot };
  } catch {
    return empty;
  }
}

export function savePowerGradeAbSlots(state: PowerGradeAbState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(POWER_GRADE_AB_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export function filterAndSortPowerGradeStills(
  stills: readonly PowerGradeStill[],
  category: "all" | PowerGradeCategory,
  favoriteIds: readonly string[],
  query: string,
): { readonly items: readonly PowerGradeStill[]; readonly totalInCategory: number } {
  const byCategory = category === "all" ? stills : stills.filter((s) => s.category === category);
  const q = stripPowerGradeControlChars(query).trim().toLowerCase();
  const matched = q
    ? byCategory.filter((s) =>
        [s.name, getPowerGradeCategoryLabel(s.category)].join(" ").toLowerCase().includes(q),
      )
    : byCategory;
  const favSet = new Set(favoriteIds);
  const sorted = [...matched].sort((a, b) => {
    const aFav = favSet.has(a.id) ? 0 : 1;
    const bFav = favSet.has(b.id) ? 0 : 1;
    return aFav - bFav;
  });
  return { items: sorted, totalInCategory: byCategory.length };
}

export function createPowerGradeHistory(
  initial: PowerGradeSnapshot | null = null,
): PowerGradeHistoryState {
  return { past: [], present: initial, future: [] };
}

export function pushPowerGradeHistory(
  history: PowerGradeHistoryState,
  next: PowerGradeSnapshot,
): PowerGradeHistoryState {
  if (areSnapshotsEqual(history.present, next)) return history;
  const past = history.present ? [...history.past, history.present] : [...history.past];
  const trimmed =
    past.length > MAX_POWER_GRADE_HISTORY
      ? past.slice(past.length - MAX_POWER_GRADE_HISTORY)
      : past;
  return { past: trimmed, present: next, future: [] };
}

export function undoPowerGradeHistory(history: PowerGradeHistoryState): PowerGradeHistoryState {
  if (history.past.length === 0 || !history.present) return history;
  const prev = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: prev,
    future: [history.present, ...history.future].slice(0, MAX_POWER_GRADE_HISTORY),
  };
}

export function redoPowerGradeHistory(history: PowerGradeHistoryState): PowerGradeHistoryState {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  const past = history.present ? [...history.past, history.present] : [...history.past];
  return {
    past: past.slice(-MAX_POWER_GRADE_HISTORY),
    present: next,
    future: history.future.slice(1),
  };
}

export function countPowerGradeSnapshotDiffs(
  a: PowerGradeSnapshot | null,
  b: PowerGradeSnapshot | null,
): number {
  if (!a || !b) return 0;
  let diffs = 0;
  for (const [key] of DIFF_LABELS) {
    if (Math.abs((a[key] as number) - (b[key] as number)) >= 0.01) diffs += 1;
  }
  return diffs;
}

export function listPowerGradeSnapshotDiffLabels(
  a: PowerGradeSnapshot | null,
  b: PowerGradeSnapshot | null,
): readonly string[] {
  if (!a || !b) return [];
  const labels: string[] = [];
  for (const [key, label] of DIFF_LABELS) {
    if (Math.abs((a[key] as number) - (b[key] as number)) >= 0.01) labels.push(label);
  }
  return labels;
}

function escapeCsvCell(raw: string): string {
  const cleaned = redactPowerGradeSensitiveText(raw);
  const guarded = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function escapeMdPipe(raw: string): string {
  return redactPowerGradeSensitiveText(raw).replace(/\|/g, "｜");
}

export function redactPowerGradeSensitiveText(raw: string): string {
  return stripPowerGradeControlChars(raw)
    .replace(/\b(?:pg|still|clip|track|lut)_[a-zA-Z0-9_-]+/g, "")
    .replace(/\bbuiltin-[a-zA-Z0-9_-]+/g, "")
    .replace(/(?:file:\/\/)?\/(?:Users|home)\/[^\s|,)]+/gi, "[経路省略]")
    .replace(/[A-Za-z]:\\[^\s|,)]+/g, "[経路省略]")
    .trim();
}

export function formatPowerGradesMarkdown(payload: PowerGradeSharePayload): string {
  const favSet = new Set(payload.favoriteIds);
  const lines: string[] = [
    "# パワーグレード カラー設計表",
    "",
    `- 収録スチル数: ${payload.stills.length} 件（うちカスタム ${payload.customOnly.length} 件）`,
    "",
    "| お気に入り | 名前 | 分類 | 露出 | コントラスト | 彩度 | 色温度 | LUT強度 |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const still of payload.stills) {
    const snap = extractPowerGradeSnapshot(still);
    lines.push(
      `| ${favSet.has(still.id) ? "★" : "-"} | ${escapeMdPipe(snap.name)} | ${getPowerGradeCategoryLabel(snap.category)} | ${snap.exposure.toFixed(2)} | ${snap.contrast.toFixed(2)} | ${snap.saturation.toFixed(2)} | ${snap.temperature.toFixed(2)} | ${Math.round(snap.lutIntensity * 100)}% |`,
    );
  }
  return lines.join("\n");
}

export function formatPowerGradesCsv(payload: PowerGradeSharePayload): string {
  const favSet = new Set(payload.favoriteIds);
  const rows: string[][] = [
    [
      "お気に入り",
      "種別",
      "名前",
      "分類",
      "露出",
      "コントラスト",
      "ハイライト",
      "シャドウ",
      "彩度",
      "色温度",
      "ティント",
      "LUT強度%",
    ],
  ];
  for (const still of payload.stills) {
    const snap = extractPowerGradeSnapshot(still);
    rows.push([
      favSet.has(still.id) ? "★" : "",
      still.builtIn ? "既定" : "カスタム",
      snap.name,
      getPowerGradeCategoryLabel(snap.category),
      snap.exposure.toFixed(2),
      snap.contrast.toFixed(2),
      snap.highlights.toFixed(2),
      snap.shadows.toFixed(2),
      snap.saturation.toFixed(2),
      snap.temperature.toFixed(2),
      snap.tint.toFixed(2),
      String(Math.round(snap.lutIntensity * 100)),
    ]);
  }
  return `\uFEFF${rows.map((r) => r.map(escapeCsvCell).join(",")).join("\n")}`;
}

export function formatPowerGradesJsonPack(
  customOnly: readonly PowerGradeStill[],
  favoriteIds: readonly string[] = [],
  exportedAt = new Date().toISOString(),
): { ok: true; text: string; pack: PowerGradeJsonPack } | { ok: false; error: string } {
  if (customOnly.length === 0) {
    return {
      ok: false,
      error: "書き出すカスタムスチルが 0 件です。先に「スチル保存」で登録してください。",
    };
  }
  const favSet = new Set(favoriteIds);
  const pack: PowerGradeJsonPack = {
    format: POWER_GRADE_PACK_FORMAT,
    version: 1,
    exportedAt,
    stills: customOnly.map((still) => {
      const snap = extractPowerGradeSnapshot(still);
      return {
        name: redactPowerGradeSensitiveText(snap.name),
        category: snap.category,
        swatches: snap.swatches,
        exposure: snap.exposure,
        contrast: snap.contrast,
        highlights: snap.highlights,
        shadows: snap.shadows,
        saturation: snap.saturation,
        temperature: snap.temperature,
        tint: snap.tint,
        hue: snap.hue,
        lutIntensity: snap.lutIntensity,
        favorite: favSet.has(still.id),
      };
    }),
  };
  return { ok: true, text: JSON.stringify(pack, null, 2), pack };
}

function makeRenamedName(baseName: string, usedLower: Set<string>): string {
  const c1 = `${baseName} (取込)`;
  if (!usedLower.has(c1.toLowerCase())) return c1.slice(0, 48);
  let i = 2;
  while (i < 1000) {
    const c = `${baseName} (取込 ${i})`.slice(0, 48);
    if (!usedLower.has(c.toLowerCase())) return c;
    i += 1;
  }
  return `${baseName.slice(0, 40)} (${Date.now().toString().slice(-5)})`;
}

export function planPowerGradesPackImport(
  rawJson: string,
  existingStills: readonly PowerGradeStill[],
  policy: PowerGradeDuplicatePolicy,
): PowerGradeImportPlan {
  const fail = (error: string): PowerGradeImportPlan => ({
    ok: false,
    error,
    items: [],
    addedCount: 0,
    overwrittenCount: 0,
    renamedCount: 0,
    skippedCount: 0,
    builtinProtectedCount: 0,
    sanitizedCount: 0,
  });

  if (!rawJson.trim()) return fail("取り込む JSON データを入力してください。");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fail("JSON の形式が破損しているため取り込めませんでした。");
  }
  if (!parsed || typeof parsed !== "object") {
    return fail("スチルパック形式の JSON オブジェクトではありません。");
  }
  const doc = parsed as Record<string, unknown>;
  const listRaw =
    doc.format === POWER_GRADE_PACK_FORMAT && Array.isArray(doc.stills)
      ? doc.stills
      : doc.format === "shitateya-powergrades" && Array.isArray(doc.stills)
        ? doc.stills
        : null;
  if (!listRaw) {
    return fail("対応していないスチルパック形式です。");
  }
  if (listRaw.length === 0) {
    return fail("取り込み対象のスチルが含まれていません（0 件）。");
  }

  const builtinNames = new Set(
    existingStills.filter((s) => s.builtIn).map((s) => s.name.trim().toLowerCase()),
  );
  const customNames = new Set(
    existingStills.filter((s) => !s.builtIn).map((s) => s.name.trim().toLowerCase()),
  );
  const usedLower = new Set([...builtinNames, ...customNames]);

  const resultItems: PowerGradeJsonPackItem[] = [];
  const engineStills: PowerGradeStill[] = [];

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let builtinProtectedCount = 0;
  let sanitizedCount = 0;

  for (const rawItem of listRaw) {
    if (!rawItem || typeof rawItem !== "object") {
      sanitizedCount += 1;
      continue;
    }
    const rec = rawItem as Record<string, unknown>;
    const nameRes = sanitizeText(rec.name, 48);
    if (nameRes.changed) sanitizedCount += 1;
    if (!nameRes.value) {
      sanitizedCount += 1;
      continue;
    }
    const catOk = isValidCategory(rec.category);
    if (!catOk && rec.category !== undefined) sanitizedCount += 1;
    const category: PowerGradeCategory = isValidCategory(rec.category) ? rec.category : "custom";

    const colorSrc =
      rec.recipe && typeof rec.recipe === "object"
        ? (((rec.recipe as Record<string, unknown>).color as Record<string, unknown> | undefined) ??
          rec)
        : rec;
    const exp = clampFinite(colorSrc.exposure, -4, 4, 0);
    const con = clampFinite(colorSrc.contrast, -1, 1, 0);
    const hi = clampFinite(colorSrc.highlights, -1, 1, 0);
    const sh = clampFinite(colorSrc.shadows, -1, 1, 0);
    const sat = clampFinite(colorSrc.saturation, -1, 1, 0);
    const temp = clampFinite(colorSrc.temperature, -1, 1, 0);
    const tint = clampFinite(colorSrc.tint, -1, 1, 0);
    const hue = clampFinite(colorSrc.hue, -180, 180, 0);
    const lutI = clampFinite(rec.lutIntensity, 0, 1, 0);
    sanitizedCount +=
      Number(exp.sanitized) +
      Number(con.sanitized) +
      Number(hi.sanitized) +
      Number(sh.sanitized) +
      Number(sat.sanitized) +
      Number(temp.sanitized) +
      Number(tint.sanitized) +
      Number(hue.sanitized) +
      Number(lutI.sanitized);

    const key = nameRes.value.toLowerCase();
    if (builtinNames.has(key)) {
      builtinProtectedCount += 1;
      skippedCount += 1;
      continue;
    }

    let finalName = nameRes.value;
    if (customNames.has(key)) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        overwrittenCount += 1;
      } else {
        finalName = makeRenamedName(nameRes.value, usedLower);
        usedLower.add(finalName.toLowerCase());
        renamedCount += 1;
      }
    } else {
      usedLower.add(key);
      customNames.add(key);
      addedCount += 1;
    }

    const sw = Array.isArray(rec.swatches) ? rec.swatches : [];
    const swatches: [string, string, string] = [
      normalizeSwatch(sw[0], "#334155"),
      normalizeSwatch(sw[1], "#64748b"),
      normalizeSwatch(sw[2], "#cbd5e1"),
    ];
    resultItems.push({
      name: finalName,
      category,
      swatches,
      exposure: exp.value,
      contrast: con.value,
      highlights: hi.value,
      shadows: sh.value,
      saturation: sat.value,
      temperature: temp.value,
      tint: tint.value,
      hue: hue.value,
      lutIntensity: lutI.value,
      favorite: rec.favorite === true,
    });

    const templateStill = existingStills[0];
    if (templateStill) {
      engineStills.push({
        ...templateStill,
        id: `pg_imp_${resultItems.length}`,
        name: finalName,
        category,
        builtIn: false,
        swatches,
        recipe: {
          color: {
            ...templateStill.recipe.color,
            exposure: exp.value,
            contrast: con.value,
            highlights: hi.value,
            shadows: sh.value,
            saturation: sat.value,
            temperature: temp.value,
            tint: tint.value,
            hue: hue.value,
          },
          lut: templateStill.recipe.lut
            ? { ...templateStill.recipe.lut, intensity: lutI.value }
            : undefined,
          whiteBalance: templateStill.recipe.whiteBalance,
        },
      });
    }
  }

  if (addedCount === 0 && overwrittenCount === 0 && renamedCount === 0 && skippedCount === 0) {
    return fail("有効なスチル項目が見つかりませんでした。");
  }

  const importedJsonForEngine =
    engineStills.length > 0
      ? serializePowerGradesJson(engineStills, { includeBuiltIns: false })
      : undefined;

  return {
    ok: true,
    items: resultItems,
    importedJsonForEngine,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    builtinProtectedCount,
    sanitizedCount,
  };
}

export function findPowerGradeSensitiveLeaks(text: string): readonly string[] {
  const leaks: string[] = [];
  for (const pat of SENSITIVE_PATTERNS) {
    const m = text.match(pat);
    if (m) leaks.push(m[0]);
  }
  return leaks;
}
