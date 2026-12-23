import { LOUDNESS_STANDARDS, type LoudnessAnalysisResult } from "./loudnessMasteringEngine";

export const CUSTOM_LOUDNESS_SPECS_STORAGE_KEY = "shitateya.audio.customLoudnessSpecs.v1";
export const FAVORITE_LOUDNESS_SPECS_STORAGE_KEY = "shitateya.audio.favoriteLoudnessSpecs.v1";
export const LOUDNESS_HISTORY_STORAGE_KEY = "shitateya.audio.loudnessHistory.v1";
export const LOUDNESS_PACK_FORMAT = "shitateya-loudness-specs";
export const LOUDNESS_PACK_VERSION = 1;
export const MAX_LOUDNESS_HISTORY = 30;

export interface LoudnessTargetSpecLike {
  readonly name: string;
  readonly targetLufs: number;
  readonly maxTruePeakDbtp: number;
  readonly toleranceLu: number;
  readonly maxLraLu: number;
  readonly note?: string;
}

export interface CustomLoudnessSpec {
  readonly id: string;
  readonly name: string;
  readonly targetLufs: number;
  readonly maxTruePeakDbtp: number;
  readonly toleranceLu: number;
  readonly maxLraLu: number;
  readonly note: string;
  readonly createdAt: string;
}

export type LoudnessQcStatus = "pass" | "warn" | "fail" | "silent";

export interface LoudnessQcEvaluation {
  readonly status: LoudnessQcStatus;
  readonly statusJa: string;
  readonly lufsDelta: number | null;
  readonly tpMarginDb: number | null;
  readonly lraOverLu: number | null;
  readonly summary: string;
}

export interface LoudnessHistoryEntry {
  readonly id: string;
  readonly timestampIso: string;
  readonly kind: "measure" | "normalize";
  readonly specName: string;
  readonly targetLufs: number;
  readonly maxTruePeakDbtp: number;
  readonly toleranceLu: number;
  readonly maxLraLu: number;
  readonly integratedLufs: number | null;
  readonly shortTermLufs: number | null;
  readonly momentaryLufs: number | null;
  readonly lraLu: number;
  readonly truePeakDbtp: number | null;
  readonly appliedGainDb: number | null;
  readonly status: LoudnessQcStatus;
  readonly statusJa: string;
}

const BUILTIN_IDS = new Set<string>(LOUDNESS_STANDARDS.map((s) => s.id));

function normName(value: string): string {
  return value.trim().toLowerCase();
}

function getBuiltinNormalizedNames(): Set<string> {
  const names = new Set<string>();
  for (const s of LOUDNESS_STANDARDS) {
    names.add(normName(s.label));
    names.add(normName(s.shortLabel));
  }
  return names;
}

function clampFinite(raw: unknown, fallback: number, min: number, max: number): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && Array.isArray(value) === false;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? round1(value) : null;
}

function fmtDb(value: number | null | undefined, unit = ""): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "--.-";
  return `${value.toFixed(1)}${unit}`;
}

function fmtSigned(value: number | null | undefined, unit = ""): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "--.-";
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}${unit}`;
}

function escapeMdCell(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function resolveStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    // Restricted storage environment
  }
  return null;
}

function generateId(prefix: string, existingIds: ReadonlySet<string>): string {
  let seq = 1;
  const stamp = Date.now().toString(36);
  let id = `${prefix}_${stamp}_${Math.random().toString(36).slice(2, 6)}`;
  while (existingIds.has(id) || BUILTIN_IDS.has(id)) {
    id = `${prefix}_${stamp}_${seq}`;
    seq += 1;
  }
  return id;
}

export function sanitizeSpecFields(raw: {
  targetLufs?: unknown;
  maxTruePeakDbtp?: unknown;
  toleranceLu?: unknown;
  maxLraLu?: unknown;
  note?: unknown;
}): Omit<CustomLoudnessSpec, "id" | "name" | "createdAt"> {
  return {
    targetLufs: round1(clampFinite(raw.targetLufs, -14.0, -48.0, -5.0)),
    maxTruePeakDbtp: round1(clampFinite(raw.maxTruePeakDbtp, -1.0, -12.0, 0.0)),
    toleranceLu: round1(clampFinite(raw.toleranceLu, 1.0, 0.1, 6.0)),
    maxLraLu: round1(clampFinite(raw.maxLraLu, 12.0, 1.0, 30.0)),
    note: typeof raw.note === "string" ? raw.note.trim().slice(0, 160) : "",
  };
}

export function loadCustomLoudnessSpecs(explicitStorage?: Storage | null): CustomLoudnessSpec[] {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return [];
  try {
    const raw = storage.getItem(CUSTOM_LOUDNESS_SPECS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seenIds = new Set<string>();
    const results: CustomLoudnessSpec[] = [];
    for (const item of parsed) {
      if (!isObject(item)) continue;
      if (typeof item.id !== "string" || !item.id.trim() || BUILTIN_IDS.has(item.id.trim())) {
        continue;
      }
      if (typeof item.name !== "string" || !item.name.trim()) continue;
      const id = item.id.trim();
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const fields = sanitizeSpecFields(item);
      results.push({
        id,
        name: item.name.trim().slice(0, 64),
        ...fields,
        createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date().toISOString(),
      });
    }
    return results;
  } catch {
    return [];
  }
}

export function persistCustomLoudnessSpecs(
  specs: readonly CustomLoudnessSpec[],
  explicitStorage?: Storage | null,
): void {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return;
  try {
    storage.setItem(CUSTOM_LOUDNESS_SPECS_STORAGE_KEY, JSON.stringify(specs));
  } catch {
    // Ignore quota errors
  }
}

export interface SaveCustomSpecResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly spec?: CustomLoudnessSpec;
  readonly specs?: CustomLoudnessSpec[];
}

export function saveCustomLoudnessSpec(
  input: {
    name: string;
    targetLufs: number;
    maxTruePeakDbtp: number;
    toleranceLu: number;
    maxLraLu: number;
    note?: string;
  },
  existing: readonly CustomLoudnessSpec[],
  explicitStorage?: Storage | null,
): SaveCustomSpecResult {
  const name = input.name.trim().slice(0, 64);
  if (!name) {
    return { ok: false, error: "規格名を入力してください。" };
  }
  const key = normName(name);
  if (getBuiltinNormalizedNames().has(key)) {
    return { ok: false, error: "既定の 4 規格と同じ名前は使用できません。" };
  }
  if (existing.some((s) => normName(s.name) === key)) {
    return { ok: false, error: "同じ名前の独自納品規格がすでに存在します。" };
  }
  const fields = sanitizeSpecFields(input);
  const spec: CustomLoudnessSpec = {
    id: generateId("lspec", new Set(existing.map((s) => s.id))),
    name,
    ...fields,
    createdAt: new Date().toISOString(),
  };
  const next = [spec, ...existing];
  persistCustomLoudnessSpecs(next, explicitStorage);
  return { ok: true, spec, specs: next };
}

export function deleteCustomLoudnessSpec(
  id: string,
  existing: readonly CustomLoudnessSpec[],
  explicitStorage?: Storage | null,
): { readonly ok: boolean; readonly error?: string; readonly specs: CustomLoudnessSpec[] } {
  if (BUILTIN_IDS.has(id)) {
    return { ok: false, error: "既定の 4 規格は削除できません。", specs: [...existing] };
  }
  const next = existing.filter((s) => s.id !== id);
  persistCustomLoudnessSpecs(next, explicitStorage);
  return { ok: true, specs: next };
}

export function loadFavoriteLoudnessSpecIds(explicitStorage?: Storage | null): string[] {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return [];
  try {
    const raw = storage.getItem(FAVORITE_LOUDNESS_SPECS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && item.trim() && !seen.has(item.trim())) {
        seen.add(item.trim());
        out.push(item.trim());
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function toggleFavoriteLoudnessSpecId(
  id: string,
  currentIds: readonly string[],
  explicitStorage?: Storage | null,
): string[] {
  const trimmed = id.trim();
  if (!trimmed) return [...currentIds];
  const next = currentIds.includes(trimmed)
    ? currentIds.filter((i) => i !== trimmed)
    : [trimmed, ...currentIds];
  const storage = resolveStorage(explicitStorage);
  if (storage) {
    try {
      storage.setItem(FAVORITE_LOUDNESS_SPECS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }
  return next;
}

export function countActiveFavoriteLoudnessSpecs(
  customSpecs: readonly CustomLoudnessSpec[],
  favoriteIds: readonly string[],
): number {
  const validIds = new Set<string>([...BUILTIN_IDS, ...customSpecs.map((s) => s.id)]);
  const seen = new Set<string>();
  let count = 0;
  for (const id of favoriteIds) {
    if (validIds.has(id) && !seen.has(id)) {
      seen.add(id);
      count += 1;
    }
  }
  return count;
}

/** Evaluates QC pass/warn/fail/silent status against the active target spec. */
export function evaluateLoudnessQc(
  analysis: LoudnessAnalysisResult,
  spec: LoudnessTargetSpecLike,
): LoudnessQcEvaluation {
  if (analysis.isSilent || !Number.isFinite(analysis.integratedLufs)) {
    return {
      status: "silent",
      statusJa: "未計測（無音）",
      lufsDelta: null,
      tpMarginDb: null,
      lraOverLu: null,
      summary: "無音または停止中のため未判定です。",
    };
  }
  const lufsDelta = round1(analysis.integratedLufs - spec.targetLufs);
  const absDelta = Math.abs(lufsDelta);
  const tpMarginDb = Number.isFinite(analysis.truePeakDbtp)
    ? round1(spec.maxTruePeakDbtp - analysis.truePeakDbtp)
    : null;
  const lraOverLu = Number.isFinite(analysis.lraLu)
    ? round1(Math.max(0, analysis.lraLu - spec.maxLraLu))
    : null;

  const tpFailed = tpMarginDb !== null && tpMarginDb < 0;
  const lufsFailed = absDelta > spec.toleranceLu;
  if (tpFailed || lufsFailed) {
    const reasons: string[] = [];
    if (lufsFailed) reasons.push(`目標差 ${fmtSigned(lufsDelta, " LU")}`);
    if (tpFailed) reasons.push(`天井超過 ${fmtDb(Math.abs(tpMarginDb ?? 0), " dB")}`);
    return {
      status: "fail",
      statusJa: "不合格",
      lufsDelta,
      tpMarginDb,
      lraOverLu,
      summary: `基準外（${reasons.join(" / ")}）`,
    };
  }
  const lraWarn = lraOverLu !== null && lraOverLu > 0;
  const lufsTight = absDelta > spec.toleranceLu * 0.7;
  if (lraWarn || lufsTight) {
    return {
      status: "warn",
      statusJa: "注意",
      lufsDelta,
      tpMarginDb,
      lraOverLu,
      summary: lraWarn ? `音量幅上限超過（+${lraOverLu?.toFixed(1)} LU）` : "許容境界付近",
    };
  }
  return {
    status: "pass",
    statusJa: "合格",
    lufsDelta,
    tpMarginDb,
    lraOverLu,
    summary: `基準内（目標差 ${fmtSigned(lufsDelta, " LU")}）`,
  };
}

export function loadLoudnessHistory(explicitStorage?: Storage | null): LoudnessHistoryEntry[] {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return [];
  try {
    const raw = storage.getItem(LOUDNESS_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: LoudnessHistoryEntry[] = [];
    for (const item of parsed) {
      if (!isObject(item) || typeof item.id !== "string" || typeof item.specName !== "string") {
        continue;
      }
      out.push({
        id: item.id,
        timestampIso: typeof item.timestampIso === "string" ? item.timestampIso : "",
        kind: item.kind === "normalize" ? "normalize" : "measure",
        specName: item.specName,
        targetLufs: typeof item.targetLufs === "number" ? item.targetLufs : -14,
        maxTruePeakDbtp: typeof item.maxTruePeakDbtp === "number" ? item.maxTruePeakDbtp : -1,
        toleranceLu: typeof item.toleranceLu === "number" ? item.toleranceLu : 1,
        maxLraLu: typeof item.maxLraLu === "number" ? item.maxLraLu : 12,
        integratedLufs: finiteOrNull(item.integratedLufs),
        shortTermLufs: finiteOrNull(item.shortTermLufs),
        momentaryLufs: finiteOrNull(item.momentaryLufs),
        lraLu:
          typeof item.lraLu === "number" && Number.isFinite(item.lraLu) ? round1(item.lraLu) : 0,
        truePeakDbtp: finiteOrNull(item.truePeakDbtp),
        appliedGainDb: finiteOrNull(item.appliedGainDb),
        status:
          item.status === "pass" ||
          item.status === "warn" ||
          item.status === "fail" ||
          item.status === "silent"
            ? item.status
            : "silent",
        statusJa: typeof item.statusJa === "string" ? item.statusJa : "未計測（無音）",
      });
    }
    return out.slice(0, MAX_LOUDNESS_HISTORY);
  } catch {
    return [];
  }
}

export function persistLoudnessHistory(
  history: readonly LoudnessHistoryEntry[],
  explicitStorage?: Storage | null,
): void {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return;
  try {
    storage.setItem(
      LOUDNESS_HISTORY_STORAGE_KEY,
      JSON.stringify(history.slice(0, MAX_LOUDNESS_HISTORY)),
    );
  } catch {
    // Ignore quota errors
  }
}

export function createLoudnessHistoryEntry(
  kind: "measure" | "normalize",
  analysis: LoudnessAnalysisResult,
  spec: LoudnessTargetSpecLike,
  appliedGainDb: number | null,
  existingIds: ReadonlySet<string>,
): LoudnessHistoryEntry {
  const evalRes = evaluateLoudnessQc(analysis, spec);
  return {
    id: generateId("lhist", existingIds),
    timestampIso: new Date().toISOString(),
    kind,
    specName: spec.name,
    targetLufs: spec.targetLufs,
    maxTruePeakDbtp: spec.maxTruePeakDbtp,
    toleranceLu: spec.toleranceLu,
    maxLraLu: spec.maxLraLu,
    integratedLufs: finiteOrNull(analysis.integratedLufs),
    shortTermLufs: finiteOrNull(analysis.shortTermLufs),
    momentaryLufs: finiteOrNull(analysis.momentaryLufs),
    lraLu: Number.isFinite(analysis.lraLu) ? round1(analysis.lraLu) : 0,
    truePeakDbtp: finiteOrNull(analysis.truePeakDbtp),
    appliedGainDb: finiteOrNull(appliedGainDb),
    status: evalRes.status,
    statusJa: evalRes.statusJa,
  };
}

export function appendLoudnessHistory(
  entry: LoudnessHistoryEntry,
  existing: readonly LoudnessHistoryEntry[],
  explicitStorage?: Storage | null,
): LoudnessHistoryEntry[] {
  const next = [entry, ...existing].slice(0, MAX_LOUDNESS_HISTORY);
  persistLoudnessHistory(next, explicitStorage);
  return next;
}

export function clearLoudnessHistory(explicitStorage?: Storage | null): LoudnessHistoryEntry[] {
  const storage = resolveStorage(explicitStorage);
  try {
    storage?.removeItem(LOUDNESS_HISTORY_STORAGE_KEY);
  } catch {
    // Ignore
  }
  return [];
}

export interface HistoryComparisonDelta {
  readonly after: LoudnessHistoryEntry;
  readonly before: LoudnessHistoryEntry;
  readonly lufsDelta: number | null;
  readonly tpDelta: number | null;
  readonly lraDelta: number;
}

/** Compares the two most recent history entries (after vs before). */
export function compareLatestHistoryPair(
  history: readonly LoudnessHistoryEntry[],
): HistoryComparisonDelta | null {
  if (history.length < 2) return null;
  const after = history[0];
  const before = history[1];
  const lufsDelta =
    after.integratedLufs !== null && before.integratedLufs !== null
      ? round1(after.integratedLufs - before.integratedLufs)
      : null;
  const tpDelta =
    after.truePeakDbtp !== null && before.truePeakDbtp !== null
      ? round1(after.truePeakDbtp - before.truePeakDbtp)
      : null;
  return {
    after,
    before,
    lufsDelta,
    tpDelta,
    lraDelta: round1(after.lraLu - before.lraLu),
  };
}

export interface LoudnessQcReportParams {
  readonly spec: LoudnessTargetSpecLike;
  readonly analysis: LoudnessAnalysisResult;
  readonly history: readonly LoudnessHistoryEntry[];
  readonly targetLabel?: string;
}

/** Builds a clean Markdown QC report (pipe/newline escaped, zero internal IDs, safe for silent/empty). */
export function formatLoudnessQcMarkdown(params: LoudnessQcReportParams): string {
  const { spec, analysis, history, targetLabel = "マスター" } = params;
  const evalRes = evaluateLoudnessQc(analysis, spec);
  const lines: string[] = [
    "# 納品前音圧チェック報告書",
    "",
    `- 対象: ${escapeMdCell(targetLabel)}`,
    `- 適用規格: ${escapeMdCell(spec.name)}（目標 ${fmtDb(spec.targetLufs, " LUFS")} / 天井 ${fmtDb(spec.maxTruePeakDbtp, " dBTP")} / 許容 ±${spec.toleranceLu.toFixed(1)} LU / 音量幅上限 ${spec.maxLraLu.toFixed(1)} LU）`,
    `- 合否判定: **${evalRes.statusJa}**（${escapeMdCell(evalRes.summary)}）`,
  ];
  if (spec.note?.trim()) {
    lines.push(`- 規格メモ: ${escapeMdCell(spec.note)}`);
  }
  lines.push(
    "",
    "## 現在の測定値",
    "",
    "| 項目 | 実測値 | 基準 / 差分 |",
    "| --- | ---: | ---: |",
    `| 総合音圧 (LUFS) | ${fmtDb(finiteOrNull(analysis.integratedLufs), " LUFS")} | 目標差 ${fmtSigned(evalRes.lufsDelta, " LU")} |`,
    `| 短期音圧 (LUFS) | ${fmtDb(finiteOrNull(analysis.shortTermLufs), " LUFS")} | - |`,
    `| 瞬間音圧 (LUFS) | ${fmtDb(finiteOrNull(analysis.momentaryLufs), " LUFS")} | - |`,
    `| 音量幅 (LRA) | ${Number.isFinite(analysis.lraLu) ? analysis.lraLu.toFixed(1) : "--.-"} LU | 上限 ${spec.maxLraLu.toFixed(1)} LU |`,
    `| 最大天井値 (dBTP) | ${fmtDb(finiteOrNull(analysis.truePeakDbtp), " dBTP")} | 余白 ${fmtSigned(evalRes.tpMarginDb, " dB")} |`,
  );

  lines.push("", "## 測定履歴", "");
  if (history.length === 0) {
    lines.push("まだ測定履歴はありません。");
  } else {
    lines.push(
      "| 日時 | 種別 | 規格名 | 総合 LUFS | 天井 dBTP | 音量幅 LU | 適用差分 dB | 判定 |",
      "| --- | --- | --- | ---: | ---: | ---: | ---: | --- |",
    );
    for (const h of history) {
      const kindJa = h.kind === "normalize" ? "正規化" : "計測";
      lines.push(
        `| ${escapeMdCell(h.timestampIso.slice(0, 19).replace("T", " "))} | ${kindJa} | ${escapeMdCell(h.specName)} | ${fmtDb(h.integratedLufs)} | ${fmtDb(h.truePeakDbtp)} | ${h.lraLu.toFixed(1)} | ${fmtSigned(h.appliedGainDb)} | ${escapeMdCell(h.statusJa)} |`,
      );
    }
  }
  return lines.join("\n");
}

/** Builds a UTF-8 BOM RFC4180 CSV QC report (zero internal IDs, safe for silent/empty). */
export function formatLoudnessQcCsv(params: LoudnessQcReportParams): string {
  const { spec, analysis, history } = params;
  const evalRes = evaluateLoudnessQc(analysis, spec);
  const header = [
    "日時",
    "種別",
    "規格名",
    "目標LUFS",
    "天井dBTP",
    "許容LU",
    "上限LRA",
    "実測LUFS",
    "短期LUFS",
    "瞬間LUFS",
    "実測LRA",
    "実測dBTP",
    "適用差分dB",
    "判定",
    "メモ",
  ]
    .map(escapeCsvCell)
    .join(",");

  const rows: string[] = [header];
  const currentRow = [
    new Date().toISOString().slice(0, 19).replace("T", " "),
    "現在値",
    spec.name,
    spec.targetLufs.toFixed(1),
    spec.maxTruePeakDbtp.toFixed(1),
    spec.toleranceLu.toFixed(1),
    spec.maxLraLu.toFixed(1),
    fmtDb(finiteOrNull(analysis.integratedLufs)),
    fmtDb(finiteOrNull(analysis.shortTermLufs)),
    fmtDb(finiteOrNull(analysis.momentaryLufs)),
    Number.isFinite(analysis.lraLu) ? analysis.lraLu.toFixed(1) : "--.-",
    fmtDb(finiteOrNull(analysis.truePeakDbtp)),
    "",
    evalRes.statusJa,
    spec.note ?? "",
  ]
    .map(escapeCsvCell)
    .join(",");
  rows.push(currentRow);

  for (const h of history) {
    rows.push(
      [
        h.timestampIso.slice(0, 19).replace("T", " "),
        h.kind === "normalize" ? "正規化" : "計測",
        h.specName,
        h.targetLufs.toFixed(1),
        h.maxTruePeakDbtp.toFixed(1),
        h.toleranceLu.toFixed(1),
        h.maxLraLu.toFixed(1),
        fmtDb(h.integratedLufs),
        fmtDb(h.shortTermLufs),
        fmtDb(h.momentaryLufs),
        h.lraLu.toFixed(1),
        fmtDb(h.truePeakDbtp),
        h.appliedGainDb === null ? "" : fmtSigned(h.appliedGainDb),
        h.statusJa,
        "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\r\n")}`;
}

export interface LoudnessPackExportResult {
  readonly ok: boolean;
  readonly json?: string;
  readonly count: number;
  readonly error?: string;
}

export function exportCustomLoudnessSpecsJson(
  customSpecs: readonly CustomLoudnessSpec[],
): LoudnessPackExportResult {
  if (customSpecs.length === 0) {
    return {
      ok: false,
      count: 0,
      error: "書き出す独自納品規格がありません。先に登録してください。",
    };
  }
  const payload = {
    format: LOUDNESS_PACK_FORMAT,
    version: LOUDNESS_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    specs: customSpecs,
  };
  return { ok: true, count: customSpecs.length, json: JSON.stringify(payload, null, 2) };
}

export type LoudnessImportDupMode = "skip" | "rename" | "overwrite";

export interface LoudnessPackImportResult {
  readonly ok: boolean;
  readonly nextSpecs: CustomLoudnessSpec[];
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedDuplicate: number;
  readonly skippedInvalid: number;
  readonly error?: string;
}

/**
 * Imports custom loudness target specs from JSON.
 * - Protects the 4 built-in standards from overwrite/collision.
 * - When overwriting an existing custom spec, keeps its original ID so favorite status persists.
 */
export function importCustomLoudnessSpecsJson(
  rawJson: string,
  existing: readonly CustomLoudnessSpec[],
  mode: LoudnessImportDupMode = "rename",
): LoudnessPackImportResult {
  const fail = (
    error: string,
    skippedInvalid = 0,
    skippedDuplicate = 0,
  ): LoudnessPackImportResult => ({
    ok: false,
    nextSpecs: [...existing],
    addedCount: 0,
    overwrittenCount: 0,
    renamedCount: 0,
    skippedDuplicate,
    skippedInvalid,
    error,
  });

  const trimmed = rawJson.trim();
  if (!trimmed) return fail("JSON テキストを入力またはファイルを選択してください。");

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return fail("JSON の形式が正しくありません。既存規格は保持されています。");
  }

  let rawList: unknown[] | null = null;
  if (Array.isArray(parsed)) rawList = parsed;
  else if (isObject(parsed) && Array.isArray(parsed.specs)) rawList = parsed.specs;
  if (!rawList) return fail("独自納品規格の一覧が見つかりません。共有用 JSON を確認してください。");

  const nextSpecs = [...existing];
  const builtinNames = getBuiltinNormalizedNames();
  const usedIds = new Set(existing.map((s) => s.id));
  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedDuplicate = 0;
  let skippedInvalid = 0;

  for (const rawItem of rawList) {
    if (!isObject(rawItem)) {
      skippedInvalid += 1;
      continue;
    }
    const rawName = typeof rawItem.name === "string" ? rawItem.name.trim().slice(0, 64) : "";
    if (!rawName) {
      skippedInvalid += 1;
      continue;
    }
    const fields = sanitizeSpecFields(rawItem);
    const key = normName(rawName);

    // Built-in 4 standards can NEVER be overwritten!
    if (builtinNames.has(key)) {
      if (mode === "rename") {
        let seq = 2;
        while (
          builtinNames.has(normName(`${rawName}（独自 ${seq}）`)) ||
          nextSpecs.some((s) => normName(s.name) === normName(`${rawName}（独自 ${seq}）`))
        ) {
          seq += 1;
        }
        const id = generateId("lspec", usedIds);
        usedIds.add(id);
        nextSpecs.unshift({
          id,
          name: `${rawName}（独自 ${seq}）`,
          ...fields,
          createdAt: new Date().toISOString(),
        });
        addedCount += 1;
        renamedCount += 1;
      } else {
        skippedDuplicate += 1;
      }
      continue;
    }

    const existingIdx = nextSpecs.findIndex((s) => normName(s.name) === key);
    if (existingIdx >= 0) {
      if (mode === "skip") {
        skippedDuplicate += 1;
      } else if (mode === "overwrite") {
        // Keep original ID so favorite status stays intact!
        nextSpecs[existingIdx] = {
          ...nextSpecs[existingIdx],
          ...fields,
          name: nextSpecs[existingIdx].name,
        };
        overwrittenCount += 1;
      } else {
        let seq = 2;
        while (nextSpecs.some((s) => normName(s.name) === normName(`${rawName}（${seq}）`))) {
          seq += 1;
        }
        const id = generateId("lspec", usedIds);
        usedIds.add(id);
        nextSpecs.unshift({
          id,
          name: `${rawName}（${seq}）`,
          ...fields,
          createdAt: new Date().toISOString(),
        });
        addedCount += 1;
        renamedCount += 1;
      }
      continue;
    }

    const id = generateId("lspec", usedIds);
    usedIds.add(id);
    nextSpecs.unshift({
      id,
      name: rawName,
      ...fields,
      createdAt:
        typeof rawItem.createdAt === "string" ? rawItem.createdAt : new Date().toISOString(),
    });
    addedCount += 1;
  }

  if (addedCount === 0 && overwrittenCount === 0) {
    return fail(
      skippedDuplicate > 0 && skippedInvalid === 0
        ? "すべて既存規格と名前が重複していたためスキップしました。"
        : "有効な独自納品規格が見つかりませんでした。既存規格は保持されています。",
      skippedInvalid,
      skippedDuplicate,
    );
  }

  return {
    ok: true,
    nextSpecs,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedDuplicate,
    skippedInvalid,
  };
}
