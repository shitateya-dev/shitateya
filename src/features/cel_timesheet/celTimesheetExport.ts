import type { CelSheetLayerItem, CelTimesheetState } from "./celTimesheetStore";
import { celTimesheetToXdts } from "./celXdtsBridge";

export const CEL_RECIPE_STORAGE_KEY = "shitateya.cel-timesheet-recipes.v1";
export const CEL_PACK_SCHEMA = "shitateya.cel-timesheet-pack";
export const CEL_PACK_VERSION = 1;
export const CSV_UTF8_BOM = "\uFEFF";

export type CelFilterStatus = "all" | "active" | "hold" | "blank";
export type CelExportFormat = "markdown" | "csv" | "json";
export type CelImportPolicy = "skip" | "overwrite" | "rename";

export interface CelRecipeExposure {
  readonly startFrame: number;
  readonly durationFrames: number;
  readonly cellLabel: string | null;
  readonly hold: boolean;
}

export interface CelRecipeLayer {
  readonly name: string;
  readonly exposures: readonly CelRecipeExposure[];
}

export interface CelTimingRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly builtIn: boolean;
  readonly fps: number;
  readonly totalFrames: number;
  readonly layers: readonly CelRecipeLayer[];
}

export interface CelImportSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly renamed: number;
  readonly normalized: number;
  readonly invalid: number;
  readonly protectedBuiltIn: number;
}

export type CelExportResult =
  | { readonly ok: true; readonly text: string; readonly count: number }
  | { readonly ok: false; readonly message: string };

export type CelImportResult =
  | {
      readonly ok: true;
      readonly recipes: readonly CelTimingRecipe[];
      readonly summary: CelImportSummary;
      readonly appliedLayers: readonly CelRecipeLayer[] | null;
      readonly appliedTotalFrames: number;
      readonly appliedFps: number;
    }
  | { readonly ok: false; readonly message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 制御文字をコードループで除去する（Biome 正規表現警告回避） */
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

function normalizePositiveInt(
  raw: unknown,
  min: number,
  max: number,
  fallback: number,
): { value: number; changed: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, changed: true };
  }
  const rounded = Math.round(raw);
  const clamped = Math.max(min, Math.min(max, rounded));
  return { value: clamped, changed: clamped !== raw };
}

export const BUILT_IN_CEL_RECIPES: readonly CelTimingRecipe[] = [
  {
    name: "会話標準（2コマ打ち）",
    note: "背景・体止め＋目まばたき＋口2コマ打ちの基本構成",
    favorite: false,
    builtIn: true,
    fps: 24,
    totalFrames: 24,
    layers: [
      {
        name: "背景",
        exposures: [{ startFrame: 0, durationFrames: 24, cellLabel: "背景A（教室）", hold: true }],
      },
      {
        name: "体",
        exposures: [{ startFrame: 0, durationFrames: 24, cellLabel: "体A（立ち姿）", hold: true }],
      },
      {
        name: "目",
        exposures: [
          { startFrame: 0, durationFrames: 8, cellLabel: "目A（開き）", hold: true },
          { startFrame: 8, durationFrames: 2, cellLabel: "目B（閉じ）", hold: false },
          { startFrame: 10, durationFrames: 14, cellLabel: "目A（開き）", hold: true },
        ],
      },
      {
        name: "口",
        exposures: [
          { startFrame: 0, durationFrames: 2, cellLabel: "口A（閉）", hold: false },
          { startFrame: 2, durationFrames: 2, cellLabel: "口B（あ）", hold: false },
          { startFrame: 4, durationFrames: 2, cellLabel: "口C（い）", hold: false },
          { startFrame: 6, durationFrames: 4, cellLabel: "口A（閉）", hold: true },
          { startFrame: 10, durationFrames: 2, cellLabel: "口B（あ）", hold: false },
          { startFrame: 12, durationFrames: 2, cellLabel: "口C（い）", hold: false },
          { startFrame: 14, durationFrames: 10, cellLabel: "口A（閉）", hold: true },
        ],
      },
    ],
  },
  {
    name: "キビキビ会話（テンポ重視）",
    note: "速いセリフ向けの口パク切替＋2回まばたき",
    favorite: false,
    builtIn: true,
    fps: 24,
    totalFrames: 24,
    layers: [
      {
        name: "背景",
        exposures: [{ startFrame: 0, durationFrames: 24, cellLabel: "背景A（教室）", hold: true }],
      },
      {
        name: "体",
        exposures: [{ startFrame: 0, durationFrames: 24, cellLabel: "体A（立ち姿）", hold: true }],
      },
      {
        name: "目",
        exposures: [
          { startFrame: 0, durationFrames: 5, cellLabel: "目A（開き）", hold: true },
          { startFrame: 5, durationFrames: 2, cellLabel: "目B（閉じ）", hold: false },
          { startFrame: 7, durationFrames: 8, cellLabel: "目A（開き）", hold: true },
          { startFrame: 15, durationFrames: 2, cellLabel: "目B（閉じ）", hold: false },
          { startFrame: 17, durationFrames: 7, cellLabel: "目A（開き）", hold: true },
        ],
      },
      {
        name: "口",
        exposures: [
          { startFrame: 0, durationFrames: 1, cellLabel: "口A（閉）", hold: false },
          { startFrame: 1, durationFrames: 2, cellLabel: "口B（あ）", hold: false },
          { startFrame: 3, durationFrames: 1, cellLabel: "口C（い）", hold: false },
          { startFrame: 4, durationFrames: 2, cellLabel: "口B（あ）", hold: false },
          { startFrame: 6, durationFrames: 2, cellLabel: "口A（閉）", hold: false },
          { startFrame: 8, durationFrames: 2, cellLabel: "口B（あ）", hold: false },
          { startFrame: 10, durationFrames: 2, cellLabel: "口C（い）", hold: false },
          { startFrame: 12, durationFrames: 2, cellLabel: "口A（閉）", hold: false },
          { startFrame: 14, durationFrames: 2, cellLabel: "口B（あ）", hold: false },
          { startFrame: 16, durationFrames: 8, cellLabel: "口A（閉）", hold: true },
        ],
      },
    ],
  },
  {
    name: "静寂・止め芝居",
    note: "全列を止めで保持し、口だけ空セルで間を作る構成",
    favorite: false,
    builtIn: true,
    fps: 24,
    totalFrames: 24,
    layers: [
      {
        name: "背景",
        exposures: [{ startFrame: 0, durationFrames: 24, cellLabel: "背景A（教室）", hold: true }],
      },
      {
        name: "体",
        exposures: [{ startFrame: 0, durationFrames: 24, cellLabel: "体A（立ち姿）", hold: true }],
      },
      {
        name: "目",
        exposures: [
          { startFrame: 0, durationFrames: 14, cellLabel: "目A（開き）", hold: true },
          { startFrame: 14, durationFrames: 2, cellLabel: "目B（閉じ）", hold: false },
          { startFrame: 16, durationFrames: 8, cellLabel: "目A（開き）", hold: true },
        ],
      },
      {
        name: "口",
        exposures: [
          { startFrame: 0, durationFrames: 18, cellLabel: "口A（閉）", hold: true },
          { startFrame: 18, durationFrames: 6, cellLabel: null, hold: false },
        ],
      },
    ],
  },
];

const RESERVED_RECIPE_NAMES = new Set(BUILT_IN_CEL_RECIPES.map((r) => r.name));

export function isReservedCelRecipeName(name: string): boolean {
  return RESERVED_RECIPE_NAMES.has(name.trim());
}

/** 内部 ID を含まない層スナップショットを抽出する */
export function extractCelRecipeLayers(
  sheet: Pick<CelTimesheetState, "layers">,
): readonly CelRecipeLayer[] {
  const sorted = [...sheet.layers].sort((a, b) => a.zOrder - b.zOrder);
  return sorted.map((layer) => ({
    name: stripControlChars(layer.name).trim() || "無題列",
    exposures: [...layer.exposures]
      .sort((a, b) => a.startFrame - b.startFrame)
      .map((run) => ({
        startFrame: Math.max(0, Math.round(run.startFrame)),
        durationFrames: Math.max(1, Math.round(run.durationFrames)),
        cellLabel:
          run.cellKey === null
            ? null
            : stripControlChars(layer.cellLabels[run.cellKey] ?? "未登録").trim() || "未登録",
        hold: Boolean(run.hold),
      })),
  }));
}

/** レシピ構成を XDTS 文字列へ変換する（既存 importFromXdtsText で Undo/Redo 連携） */
export function celRecipeToXdtsText(
  layers: readonly CelRecipeLayer[],
  fps: number,
  totalFrames: number,
): string {
  const knownIds: Record<string, string> = {
    背景: "bg",
    体: "body",
    目: "eye",
    口: "mouth",
  };
  const usedIds = new Set<string>();
  const builtLayers: CelSheetLayerItem[] = layers.map((layer, layerIdx) => {
    const baseId = knownIds[layer.name] ?? `layer_${layerIdx + 1}`;
    let id = baseId;
    let seq = 2;
    while (usedIds.has(id)) {
      id = `${baseId}_${seq}`;
      seq += 1;
    }
    usedIds.add(id);

    const cellLabels: Record<string, string> = {};
    const labelToKey = new Map<string, string>();
    let keyIdx = 1;
    const prefix =
      id === "mouth"
        ? "M_"
        : id === "eye"
          ? "E_"
          : id === "body"
            ? "B_"
            : id === "bg"
              ? "BG_"
              : "C_";

    const exposures = layer.exposures.map((run, runIdx) => {
      if (run.cellLabel === null) {
        return {
          id: `${id}_${runIdx}`,
          startFrame: run.startFrame,
          durationFrames: run.durationFrames,
          cellKey: null,
          hold: run.hold,
        };
      }
      let cellKey = labelToKey.get(run.cellLabel);
      if (!cellKey) {
        cellKey = `${prefix}${keyIdx}`;
        keyIdx += 1;
        labelToKey.set(run.cellLabel, cellKey);
        cellLabels[cellKey] = run.cellLabel;
      }
      return {
        id: `${id}_${runIdx}`,
        startFrame: run.startFrame,
        durationFrames: run.durationFrames,
        cellKey,
        hold: run.hold,
      };
    });

    return {
      id,
      name: layer.name,
      zOrder: layerIdx,
      cellLabels,
      exposures,
    };
  });

  return celTimesheetToXdts({
    fps: Math.max(1, Math.round(fps)),
    totalFrames: Math.max(1, Math.round(totalFrames)),
    layers: builtLayers,
  });
}

/** 列名・絵名・コマ番号＋状態（すべて／作画区間／止め／空セル）で絞り込む */
export function filterCelSheetLayers(
  layers: readonly CelSheetLayerItem[],
  query: string,
  status: CelFilterStatus,
): {
  readonly layers: readonly CelSheetLayerItem[];
  readonly matchedCount: number;
  readonly totalCount: number;
} {
  const q = stripControlChars(query).trim().toLowerCase();
  let totalCount = 0;
  let matchedCount = 0;

  const filtered = layers.map((layer) => {
    const kept = layer.exposures.filter((run) => {
      totalCount += 1;
      const isBlank = run.cellKey === null;
      if (status === "blank" && !isBlank) return false;
      if (status === "hold" && (isBlank || !run.hold)) return false;
      if (status === "active" && (isBlank || run.hold)) return false;

      if (!q) return true;
      const label = isBlank ? "空セル（透過）" : (layer.cellLabels[run.cellKey] ?? "未登録");
      const start1 = run.startFrame + 1;
      const end1 = run.startFrame + run.durationFrames;
      const hay = [
        layer.name,
        label,
        `${start1}〜${end1}`,
        `${start1}-${end1}`,
        `${start1}コマ`,
        `${end1}コマ`,
        String(start1),
        String(end1),
        run.hold ? "止め" : isBlank ? "空セル" : `${run.durationFrames}コマ打ち`,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
    matchedCount += kept.length;
    return { ...layer, exposures: kept };
  });

  return { layers: filtered, matchedCount, totalCount };
}

function normalizeRecipeLayers(
  rawLayers: unknown,
  maxTotalFrames: number,
): {
  readonly layers: readonly CelRecipeLayer[];
  readonly normalized: number;
  readonly invalid: number;
} {
  if (!Array.isArray(rawLayers)) {
    return { layers: [], normalized: 0, invalid: 1 };
  }
  const safeMax = Math.max(1, Math.round(maxTotalFrames));
  let normalized = 0;
  let invalid = 0;
  const outLayers: CelRecipeLayer[] = [];

  for (const rawLayer of rawLayers) {
    if (!isRecord(rawLayer)) {
      invalid += 1;
      continue;
    }
    const nameRes = sanitizeText(rawLayer.name, 40);
    if (!nameRes.value) {
      invalid += 1;
      continue;
    }
    if (nameRes.changed) normalized += 1;
    const rawExps = Array.isArray(rawLayer.exposures) ? rawLayer.exposures : [];
    const exps: CelRecipeExposure[] = [];
    for (const rawExp of rawExps) {
      if (!isRecord(rawExp)) {
        invalid += 1;
        continue;
      }
      const startRes = normalizePositiveInt(rawExp.startFrame, 0, safeMax - 1, 0);
      if (startRes.changed) normalized += 1;
      const maxDur = Math.max(1, safeMax - startRes.value);
      const durRes = normalizePositiveInt(rawExp.durationFrames, 1, maxDur, 1);
      if (durRes.changed) normalized += 1;
      let cellLabel: string | null = null;
      if (rawExp.cellLabel !== null && rawExp.cellLabel !== undefined) {
        const lblRes = sanitizeText(rawExp.cellLabel, 60);
        if (lblRes.changed) normalized += 1;
        cellLabel = lblRes.value || null;
      }
      const hold = rawExp.hold === true;
      if (rawExp.hold !== undefined && typeof rawExp.hold !== "boolean") {
        normalized += 1;
      }
      exps.push({
        startFrame: startRes.value,
        durationFrames: durRes.value,
        cellLabel,
        hold,
      });
    }
    outLayers.push({ name: nameRes.value, exposures: exps });
  }

  return { layers: outLayers, normalized, invalid };
}

export function getAllCelRecipes(custom: readonly CelTimingRecipe[]): readonly CelTimingRecipe[] {
  const favs: CelTimingRecipe[] = [];
  const rest: CelTimingRecipe[] = [];
  for (const r of custom) {
    if (r.builtIn) continue;
    if (r.favorite) favs.push(r);
    else rest.push(r);
  }
  return [...favs, ...BUILT_IN_CEL_RECIPES, ...rest];
}

export function filterCelRecipes(
  recipes: readonly CelTimingRecipe[],
  query: string,
): readonly CelTimingRecipe[] {
  const q = stripControlChars(query).trim().toLowerCase();
  if (!q) return recipes;
  return recipes.filter(
    (r) => r.name.toLowerCase().includes(q) || r.note.toLowerCase().includes(q),
  );
}

export function loadCustomCelRecipes(): readonly CelTimingRecipe[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CEL_RECIPE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: CelTimingRecipe[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!isRecord(item)) continue;
      const nameRes = sanitizeText(item.name, 60);
      if (!nameRes.value || isReservedCelRecipeName(nameRes.value) || seen.has(nameRes.value)) {
        continue;
      }
      seen.add(nameRes.value);
      const noteRes = sanitizeText(item.note, 200);
      const fpsRes = normalizePositiveInt(item.fps, 1, 120, 24);
      const totalRes = normalizePositiveInt(item.totalFrames, 1, 9999, 24);
      const layersRes = normalizeRecipeLayers(item.layers, totalRes.value);
      if (layersRes.layers.length === 0) continue;
      out.push({
        name: nameRes.value,
        note: noteRes.value,
        favorite: item.favorite === true,
        builtIn: false,
        fps: fpsRes.value,
        totalFrames: totalRes.value,
        layers: layersRes.layers,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomCelRecipes(recipes: readonly CelTimingRecipe[]): void {
  if (typeof window === "undefined") return;
  try {
    const clean = recipes
      .filter((r) => !r.builtIn && !isReservedCelRecipeName(r.name))
      .map((r) => ({
        name: stripControlChars(r.name).trim().slice(0, 60),
        note: stripControlChars(r.note).trim().slice(0, 200),
        favorite: Boolean(r.favorite),
        fps: r.fps,
        totalFrames: r.totalFrames,
        layers: r.layers,
      }));
    window.localStorage.setItem(CEL_RECIPE_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // ストレージ不可時はメモリ状態のみ維持する
  }
}

export function upsertCustomCelRecipe(
  custom: readonly CelTimingRecipe[],
  input: {
    readonly name: string;
    readonly note: string;
    readonly fps: number;
    readonly totalFrames: number;
    readonly layers: readonly CelRecipeLayer[];
    readonly favorite?: boolean;
  },
):
  | {
      readonly ok: true;
      readonly recipes: readonly CelTimingRecipe[];
      readonly updated: boolean;
      readonly recipe: CelTimingRecipe;
    }
  | { readonly ok: false; readonly message: string } {
  const cleanName = stripControlChars(input.name).trim().slice(0, 60);
  if (!cleanName) return { ok: false, message: "レシピ名を入力してください。" };
  if (isReservedCelRecipeName(cleanName)) {
    return {
      ok: false,
      message: `「${cleanName}」は既定レシピ名のため上書きできません。別の名前を付けてください。`,
    };
  }
  const cleanNote = stripControlChars(input.note).trim().slice(0, 200);
  const existingIdx = custom.findIndex((r) => r.name === cleanName);
  const recipe: CelTimingRecipe = {
    name: cleanName,
    note: cleanNote,
    favorite: input.favorite ?? (existingIdx >= 0 ? custom[existingIdx].favorite : false),
    builtIn: false,
    fps: Math.max(1, Math.round(input.fps)),
    totalFrames: Math.max(1, Math.round(input.totalFrames)),
    layers: input.layers.map((l) => ({
      name: l.name,
      exposures: l.exposures.map((e) => ({ ...e })),
    })),
  };
  if (existingIdx >= 0) {
    const next = [...custom];
    next[existingIdx] = recipe;
    return { ok: true, recipes: next, updated: true, recipe };
  }
  return { ok: true, recipes: [...custom, recipe], updated: false, recipe };
}

export function toggleFavoriteCelRecipe(
  custom: readonly CelTimingRecipe[],
  name: string,
): readonly CelTimingRecipe[] {
  return custom.map((r) => (r.name === name && !r.builtIn ? { ...r, favorite: !r.favorite } : r));
}

export function deleteCustomCelRecipe(
  custom: readonly CelTimingRecipe[],
  name: string,
): { readonly recipes: readonly CelTimingRecipe[]; readonly deleted: boolean } {
  if (isReservedCelRecipeName(name)) return { recipes: custom, deleted: false };
  const next = custom.filter((r) => r.name !== name);
  return { recipes: next, deleted: next.length !== custom.length };
}

function makeUniqueName(baseName: string, usedNames: ReadonlySet<string>): string {
  let idx = 2;
  while (idx < 1000) {
    const candidate = `${baseName} (${idx})`;
    if (!usedNames.has(candidate)) return candidate;
    idx += 1;
  }
  return `${baseName} (${Date.now()})`;
}

/** 進行用セルシートを Markdown 形式で書き出す（内部 ID 非露出） */
export function exportCelSheetMarkdown(
  sheet: Pick<CelTimesheetState, "fps" | "totalFrames" | "layers">,
): CelExportResult {
  const layers = extractCelRecipeLayers(sheet);
  let totalRuns = 0;
  for (const l of layers) totalRuns += l.exposures.length;
  if (totalRuns === 0) {
    return { ok: false, message: "書き出せるセル区間がありません。" };
  }
  const lines = [
    `# セル・タイムシート進行表（${sheet.fps}fps / ${sheet.totalFrames}コマ）`,
    "",
    "| 列 | 開始 | 終了 | コマ数 | 区分 | 絵名 |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const layer of layers) {
    const safeLayer = layer.name.replace(/\|/g, "\\|");
    for (const run of layer.exposures) {
      const start1 = run.startFrame + 1;
      const end1 = run.startFrame + run.durationFrames;
      const kind = run.cellLabel === null ? "空セル" : run.hold ? "止め" : "作画";
      const label = (run.cellLabel ?? "空セル（透過）").replace(/\|/g, "\\|");
      lines.push(
        `| ${safeLayer} | ${start1} | ${end1} | ${run.durationFrames} | ${kind} | ${label} |`,
      );
    }
  }
  return { ok: true, text: lines.join("\n"), count: totalRuns };
}

/** 進行用セルシートを CSV 形式（UTF-8 BOM＋RFC4180＋数式防御）で書き出す */
export function exportCelSheetCsv(
  sheet: Pick<CelTimesheetState, "fps" | "totalFrames" | "layers">,
): CelExportResult {
  const layers = extractCelRecipeLayers(sheet);
  let totalRuns = 0;
  for (const l of layers) totalRuns += l.exposures.length;
  if (totalRuns === 0) {
    return { ok: false, message: "書き出せるセル区間がありません。" };
  }
  const rows = [
    ["列", "開始コマ", "終了コマ", "コマ数", "区分", "絵名"].map(escapeCsvCell).join(","),
  ];
  for (const layer of layers) {
    for (const run of layer.exposures) {
      const start1 = run.startFrame + 1;
      const end1 = run.startFrame + run.durationFrames;
      const kind = run.cellLabel === null ? "空セル" : run.hold ? "止め" : "作画";
      const label = run.cellLabel ?? "空セル（透過）";
      rows.push(
        [layer.name, String(start1), String(end1), String(run.durationFrames), kind, label]
          .map(escapeCsvCell)
          .join(","),
      );
    }
  }
  return { ok: true, text: `${CSV_UTF8_BOM}${rows.join("\r\n")}`, count: totalRuns };
}

/** 進行用セルシートを JSON 共有パック（内部 ID 非露出）で書き出す */
export function exportCelSheetJson(
  sheet: Pick<CelTimesheetState, "fps" | "totalFrames" | "layers">,
  recipes?: readonly CelTimingRecipe[],
): CelExportResult {
  const layers = extractCelRecipeLayers(sheet);
  let totalRuns = 0;
  for (const l of layers) totalRuns += l.exposures.length;
  if (totalRuns === 0) {
    return { ok: false, message: "書き出せるセル区間がありません。" };
  }
  const customOnly = (recipes ?? []).filter((r) => !r.builtIn);
  const payload = {
    schema: CEL_PACK_SCHEMA,
    version: CEL_PACK_VERSION,
    fps: Math.max(1, Math.round(sheet.fps)),
    totalFrames: Math.max(1, Math.round(sheet.totalFrames)),
    layers,
    ...(customOnly.length > 0
      ? {
          recipes: customOnly.map((r) => ({
            name: r.name,
            note: r.note,
            favorite: Boolean(r.favorite),
            fps: r.fps,
            totalFrames: r.totalFrames,
            layers: r.layers,
          })),
        }
      : {}),
  };
  return { ok: true, text: JSON.stringify(payload, null, 2), count: totalRuns };
}

/** JSON 共有パックを取り込む（重複 3 方針・範囲/尺/制御文字サニタイズ・破損防御） */
export function importCelSheetPack(
  rawJson: string,
  existingRecipes: readonly CelTimingRecipe[],
  maxTotalFrames: number,
  policy: CelImportPolicy,
): CelImportResult {
  const trimmed = rawJson.trim();
  if (!trimmed) return { ok: false, message: "取り込む JSON テキストが空です。" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, message: "JSON の形式が壊れています。内容を確認してください。" };
  }
  if (!isRecord(parsed)) return { ok: false, message: "共有データの形式が不正です。" };
  if (parsed.schema !== CEL_PACK_SCHEMA || parsed.version !== CEL_PACK_VERSION) {
    return {
      ok: false,
      message:
        "対応していない共有データ形式です（セル・タイムシートパック v1 を指定してください）。",
    };
  }

  const fpsRes = normalizePositiveInt(parsed.fps, 1, 120, 24);
  const totalRes = normalizePositiveInt(
    parsed.totalFrames,
    1,
    Math.max(1, maxTotalFrames),
    maxTotalFrames,
  );

  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let renamed = 0;
  let normalized = (fpsRes.changed ? 1 : 0) + (totalRes.changed ? 1 : 0);
  let invalid = 0;
  let protectedBuiltIn = 0;

  let appliedLayers: readonly CelRecipeLayer[] | null = null;
  if (Array.isArray(parsed.layers)) {
    const lRes = normalizeRecipeLayers(parsed.layers, totalRes.value);
    normalized += lRes.normalized;
    invalid += lRes.invalid;
    if (lRes.layers.length > 0) {
      appliedLayers = lRes.layers;
      added += lRes.layers.length;
    }
  }

  const nextRecipes = [...existingRecipes];
  const usedNames = new Set<string>([...RESERVED_RECIPE_NAMES, ...nextRecipes.map((r) => r.name)]);

  if (Array.isArray(parsed.recipes)) {
    for (const rawItem of parsed.recipes) {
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
      const itemFps = normalizePositiveInt(rawItem.fps, 1, 120, fpsRes.value);
      const itemTotal = normalizePositiveInt(
        rawItem.totalFrames,
        1,
        Math.max(1, maxTotalFrames),
        totalRes.value,
      );
      normalized += (itemFps.changed ? 1 : 0) + (itemTotal.changed ? 1 : 0);
      const lRes = normalizeRecipeLayers(rawItem.layers, itemTotal.value);
      normalized += lRes.normalized;
      invalid += lRes.invalid;
      if (lRes.layers.length === 0) {
        invalid += 1;
        continue;
      }
      const fav = rawItem.favorite === true;
      const baseName = nameRes.value;

      if (isReservedCelRecipeName(baseName)) {
        if (policy === "rename") {
          const uniqueName = makeUniqueName(baseName, usedNames);
          usedNames.add(uniqueName);
          nextRecipes.push({
            name: uniqueName,
            note: noteRes.value,
            favorite: fav,
            builtIn: false,
            fps: itemFps.value,
            totalFrames: itemTotal.value,
            layers: lRes.layers,
          });
          renamed += 1;
          added += 1;
        } else {
          protectedBuiltIn += 1;
          skipped += 1;
        }
        continue;
      }

      const existingIdx = nextRecipes.findIndex((r) => r.name === baseName);
      if (existingIdx >= 0) {
        if (policy === "skip") {
          skipped += 1;
          continue;
        }
        if (policy === "overwrite") {
          nextRecipes[existingIdx] = {
            name: baseName,
            note: noteRes.value,
            favorite: fav,
            builtIn: false,
            fps: itemFps.value,
            totalFrames: itemTotal.value,
            layers: lRes.layers,
          };
          overwritten += 1;
          continue;
        }
        const uniqueName = makeUniqueName(baseName, usedNames);
        usedNames.add(uniqueName);
        nextRecipes.push({
          name: uniqueName,
          note: noteRes.value,
          favorite: fav,
          builtIn: false,
          fps: itemFps.value,
          totalFrames: itemTotal.value,
          layers: lRes.layers,
        });
        renamed += 1;
        added += 1;
        continue;
      }

      usedNames.add(baseName);
      nextRecipes.push({
        name: baseName,
        note: noteRes.value,
        favorite: fav,
        builtIn: false,
        fps: itemFps.value,
        totalFrames: itemTotal.value,
        layers: lRes.layers,
      });
      added += 1;
    }
  }

  if (!appliedLayers && !Array.isArray(parsed.recipes)) {
    return {
      ok: false,
      message: "取り込める層データ（layers）またはレシピ（recipes）が見つかりません。",
    };
  }

  return {
    ok: true,
    recipes: nextRecipes,
    summary: { added, overwritten, skipped, renamed, normalized, invalid, protectedBuiltIn },
    appliedLayers,
    appliedTotalFrames: totalRes.value,
    appliedFps: fpsRes.value,
  };
}
