/**
 * タイムシートスタジオ（XDTS 往復編集）向けの純粋ドメイン補助層（Issue #900）。
 *
 * - 列名・絵番号・コマ番号検索および状態絞り込み（すべて／切替あり／変更あり／不足あり）
 * - 履歴スタック上限管理（最大 50 段）
 * - Markdown / CSV（UTF-8 BOM＋RFC4180＋数式注入防御）/ JSON の 3 形式書き出し（内部識別子非露出）
 * - JSON 共有パックの安全読み込み計画（重複 3 方針・範囲/制御文字サニタイズ・破損防御）
 * - 比較案スナップショットの永続化（破損復旧付き）
 */

import {
  applyXdtsEdit,
  diffXdts,
  trackRoleLabel,
  type XdtsCellTrack,
  type XdtsDocument,
  type XdtsMissingDrawing,
  type XdtsSwitchEdit,
} from "./xdtsEngine";

export const XDTS_EXPORT_FORMAT = "shitateya-xdts-timesheet-pack" as const;
export const XDTS_EXPORT_VERSION = 1 as const;
export const XDTS_MAX_HISTORY = 50;
export const XDTS_SAVED_PACKS_STORAGE_KEY = "shitateya.xdts.savedPacks.v1";
export const CSV_UTF8_BOM = "\uFEFF";

export type XdtsFilterMode = "all" | "switched" | "changed" | "missing";

export type XdtsImportConflictPolicy = "skip" | "overwrite" | "rename";

export type XdtsExportFormat = "markdown" | "csv" | "json";

export const XDTS_FILTER_OPTIONS: ReadonlyArray<{
  readonly id: XdtsFilterMode;
  readonly label: string;
}> = [
  { id: "all", label: "すべて" },
  { id: "switched", label: "切替あり" },
  { id: "changed", label: "変更あり" },
  { id: "missing", label: "不足あり" },
];

export interface XdtsResolvedTrackRow {
  readonly track: XdtsCellTrack;
  readonly cells: readonly (string | null)[];
  readonly originalCells: readonly (string | null)[] | null;
  readonly starts: ReadonlyMap<number, number>;
}

export interface XdtsFilteredGrid {
  readonly visibleTracks: readonly XdtsResolvedTrackRow[];
  readonly visibleFrames: readonly number[];
}

export interface XdtsExportSwitchEntry {
  readonly startFrame: number;
  readonly lengthFrames: number;
  readonly cellLabel: string;
}

export interface XdtsExportTrackEntry {
  readonly label: string;
  readonly roleLabel: string;
  readonly switches: readonly XdtsExportSwitchEntry[];
}

export interface XdtsExportDiffEntry {
  readonly trackLabel: string;
  readonly fromFrame: number;
  readonly toFrame: number;
  readonly beforeCell: string;
  readonly afterCell: string;
}

export interface XdtsExportMissingEntry {
  readonly trackLabel: string;
  readonly startFrame: number;
  readonly lengthFrames: number;
  readonly cellLabel: string;
}

export interface XdtsPackV1 {
  readonly format: typeof XDTS_EXPORT_FORMAT;
  readonly version: typeof XDTS_EXPORT_VERSION;
  readonly titleJa: string;
  readonly totalFrames: number;
  readonly tracks: readonly XdtsExportTrackEntry[];
  readonly diffs: readonly XdtsExportDiffEntry[];
  readonly missing: readonly XdtsExportMissingEntry[];
}

export interface XdtsSavedPackSnapshot {
  readonly titleJa: string;
  readonly totalFrames: number;
  readonly trackCount: number;
  readonly diffCount: number;
  readonly missingCount: number;
  readonly savedAtIso: string;
}

export interface XdtsImportStats {
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly sanitizedCount: number;
  readonly invalidEntries: number;
  readonly savedPackAction: "added" | "renamed" | "overwritten" | "skipped";
  readonly savedTitleJa: string;
}

export type XdtsImportPlanResult =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true;
      readonly pack: XdtsPackV1;
      readonly editsToApply: readonly XdtsSwitchEdit[];
      readonly stats: XdtsImportStats;
      readonly savedPacks: XdtsSavedPackSnapshot[];
    };

/** 制御文字を安全に除去（Biome noControlCharactersInRegex 回避のためコード値ループ） */
export function stripControlChars(input: string, preserveNewlines = false): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (preserveNewlines && (code === 0x09 || code === 0x0a)) {
      out += input[i];
      continue;
    }
    if (code <= 0x1f || code === 0x7f) continue;
    out += input[i];
  }
  return out;
}

/** RFC4180 エスケープ + CSV 数式注入防御（=, +, -, @, \t, \r 先頭文字） */
export function escapeCsvCell(raw: string | number | boolean): string {
  const str = stripControlChars(String(raw), true).replace(/\r\n/g, " ").replace(/\n/g, " ");
  const formulaRisk = /^[=+\-@\t\r]/.test(str);
  const safe = formulaRisk ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function pushXdtsHistory<T>(stack: readonly T[], item: T, maxSteps = XDTS_MAX_HISTORY): T[] {
  return [...stack, item].slice(-Math.max(1, maxSteps));
}

function trackMatchesQuery(row: XdtsResolvedTrackRow, needle: string): boolean {
  if (!needle) return true;
  if (row.track.label.toLowerCase().includes(needle)) return true;
  if (trackRoleLabel(row.track.role).toLowerCase().includes(needle)) return true;
  return row.track.segments.some((seg) => (seg.cell ?? "空白").toLowerCase().includes(needle));
}

function trackMatchesMode(
  row: XdtsResolvedTrackRow,
  mode: XdtsFilterMode,
  missingKeys: ReadonlySet<string>,
): boolean {
  if (mode === "all") return true;
  if (mode === "switched") return row.track.segments.length > 0;
  if (mode === "changed") {
    return (
      row.originalCells !== null && row.cells.some((cell, idx) => row.originalCells?.[idx] !== cell)
    );
  }
  return row.track.segments.some((seg) => missingKeys.has(`${row.track.label}:${seg.startFrame}`));
}

/**
 * 列名・絵番号・コマ番号検索と状態絞り込みをタイムシート表へ適用する。
 */
export function filterXdtsGrid(
  resolvedTracks: readonly XdtsResolvedTrackRow[],
  duration: number,
  rawQuery: string,
  mode: XdtsFilterMode,
  missingKeys: ReadonlySet<string>,
): XdtsFilteredGrid {
  const needle = rawQuery.trim().toLowerCase();
  const isNumericFrameQuery = needle.length > 0 && /^\d+$/.test(needle);
  const queriedFrameZero = isNumericFrameQuery ? Number(needle) - 1 : null;

  const visibleTracks = resolvedTracks.filter((row) => {
    if (!trackMatchesMode(row, mode, missingKeys)) return false;
    if (!needle) return true;
    if (trackMatchesQuery(row, needle)) return true;
    if (
      queriedFrameZero !== null &&
      queriedFrameZero >= 0 &&
      queriedFrameZero < duration &&
      row.starts.has(queriedFrameZero)
    ) {
      return true;
    }
    return false;
  });

  // 数値検索時は一致したコマまたは絵番号を含む行も拾う
  const candidateTracks = visibleTracks.length > 0 ? visibleTracks : [];
  const visibleFrames: number[] = [];

  for (let frame = 0; frame < duration; frame += 1) {
    const frameText = String(frame + 1);
    const hasSwitchInVisible = candidateTracks.some((row) => row.starts.has(frame));
    const hasChangedInVisible = candidateTracks.some(
      (row) => row.originalCells !== null && row.originalCells[frame] !== row.cells[frame],
    );
    const hasMissingInVisible = candidateTracks.some((row) =>
      missingKeys.has(`${row.track.label}:${frame}`),
    );

    if (mode === "switched" && !hasSwitchInVisible) continue;
    if (mode === "changed" && !hasChangedInVisible) continue;
    if (mode === "missing" && !hasMissingInVisible) continue;

    if (needle) {
      const frameMatched = frameText === needle || frameText.includes(needle);
      const cellMatchedInRow = candidateTracks.some((row) => {
        const segIdx = row.starts.get(frame);
        if (segIdx === undefined) return false;
        const cell = row.track.segments[segIdx]?.cell ?? "空白";
        return cell.toLowerCase().includes(needle);
      });
      const trackLabelMatched = candidateTracks.some(
        (row) =>
          row.track.label.toLowerCase().includes(needle) ||
          trackRoleLabel(row.track.role).toLowerCase().includes(needle),
      );
      if (isNumericFrameQuery) {
        if (!frameMatched && !cellMatchedInRow) continue;
      } else if (!trackLabelMatched && !cellMatchedInRow) {
        continue;
      }
    }

    visibleFrames.push(frame);
  }

  return { visibleTracks: candidateTracks, visibleFrames };
}

/** 内部管理記号（trackNo / tableIndex / segmentIndex / id）を含まない共有パックを生成 */
export function buildXdtsExportPack(
  original: XdtsDocument,
  current: XdtsDocument,
  missing: readonly XdtsMissingDrawing[],
  titleJa = "タイムシート切替・差分レポート",
  tableIndex = 0,
): XdtsPackV1 {
  const table = current.tables[tableIndex];
  const cleanTitle =
    stripControlChars(titleJa, false).trim().slice(0, 80) || "タイムシート切替・差分レポート";
  const diff = diffXdts(original, current);

  const tracks: XdtsExportTrackEntry[] = (table?.cellTracks ?? []).map((track) => ({
    label: track.label,
    roleLabel: trackRoleLabel(track.role),
    switches: track.segments.map((seg) => ({
      startFrame: seg.startFrame + 1,
      lengthFrames: seg.length,
      cellLabel: seg.cell ?? "空白",
    })),
  }));

  const diffs: XdtsExportDiffEntry[] = diff.changedRanges.map((r) => ({
    trackLabel: r.trackLabel,
    fromFrame: r.fromFrame + 1,
    toFrame: r.toFrame + 1,
    beforeCell: r.before ?? "空白",
    afterCell: r.after ?? "空白",
  }));

  const missingEntries: XdtsExportMissingEntry[] = missing.map((m) => ({
    trackLabel: m.trackLabel,
    startFrame: m.startFrame + 1,
    lengthFrames: m.length,
    cellLabel: m.cell,
  }));

  return {
    format: XDTS_EXPORT_FORMAT,
    version: XDTS_EXPORT_VERSION,
    titleJa: cleanTitle,
    totalFrames: table?.duration ?? 0,
    tracks,
    diffs,
    missing: missingEntries,
  };
}

export function exportXdtsJson(
  original: XdtsDocument,
  current: XdtsDocument,
  missing: readonly XdtsMissingDrawing[],
  titleJa?: string,
): string {
  return JSON.stringify(buildXdtsExportPack(original, current, missing, titleJa), null, 2);
}

export function exportXdtsCsv(
  original: XdtsDocument,
  current: XdtsDocument,
  missing: readonly XdtsMissingDrawing[],
  titleJa?: string,
): string {
  const pack = buildXdtsExportPack(original, current, missing, titleJa);
  const header = [
    "区分",
    "レポート名",
    "列名",
    "役割",
    "開始コマ",
    "終了コマ",
    "長さ(コマ)",
    "内容",
  ].map(escapeCsvCell);

  const lines: string[] = [header.join(",")];
  for (const t of pack.tracks) {
    for (const sw of t.switches) {
      lines.push(
        [
          "切替",
          pack.titleJa,
          t.label,
          t.roleLabel,
          sw.startFrame,
          sw.startFrame + sw.lengthFrames - 1,
          sw.lengthFrames,
          sw.cellLabel,
        ]
          .map(escapeCsvCell)
          .join(","),
      );
    }
  }
  for (const d of pack.diffs) {
    lines.push(
      [
        "変更差分",
        pack.titleJa,
        d.trackLabel,
        "-",
        d.fromFrame,
        d.toFrame,
        d.toFrame - d.fromFrame + 1,
        `${d.beforeCell} -> ${d.afterCell}`,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const m of pack.missing) {
    lines.push(
      [
        "不足絵",
        pack.titleJa,
        m.trackLabel,
        "-",
        m.startFrame,
        m.startFrame + m.lengthFrames - 1,
        m.lengthFrames,
        m.cellLabel,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `${CSV_UTF8_BOM}${lines.join("\n")}`;
}

export function exportXdtsMarkdown(
  original: XdtsDocument,
  current: XdtsDocument,
  missing: readonly XdtsMissingDrawing[],
  titleJa?: string,
): string {
  const pack = buildXdtsExportPack(original, current, missing, titleJa);
  const lines: string[] = [
    `# ${pack.titleJa}`,
    "",
    `- 総コマ数: ${pack.totalFrames}`,
    `- 絵の列数: ${pack.tracks.length}`,
    `- 変更差分: ${pack.diffs.length} 件`,
    `- 不足絵: ${pack.missing.length} 件`,
    "",
    "## 各列の切替一覧",
    "",
    "| 列名 | 役割 | 開始コマ | 長さ | 絵 |",
    "| --- | --- | ---: | ---: | --- |",
  ];
  for (const t of pack.tracks) {
    for (const sw of t.switches) {
      lines.push(
        `| ${t.label.replace(/\|/g, "\\|")} | ${t.roleLabel} | ${sw.startFrame} | ${sw.lengthFrames} | ${sw.cellLabel.replace(/\|/g, "\\|")} |`,
      );
    }
  }
  lines.push("", "## 原本からの変更差分", "");
  if (pack.diffs.length === 0) {
    lines.push("- 変更はありません（原本のままです）。");
  } else {
    for (const d of pack.diffs) {
      const range = d.toFrame > d.fromFrame ? `${d.fromFrame}〜${d.toFrame}` : `${d.fromFrame}`;
      lines.push(`- ${d.trackLabel} コマ ${range}: ${d.beforeCell} → ${d.afterCell}`);
    }
  }
  lines.push("", "## 不足絵の確認", "");
  if (pack.missing.length === 0) {
    lines.push("- 不足している絵はありません。");
  } else {
    for (const m of pack.missing) {
      lines.push(
        `- ${m.trackLabel} コマ ${m.startFrame}（${m.lengthFrames}コマ）: 絵 ${m.cellLabel} が不足`,
      );
    }
  }
  return lines.join("\n");
}

function defaultStorage(): Storage | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? (globalThis.localStorage ?? null)
      : null;
  } catch {
    return null;
  }
}

export function loadSavedXdtsPacks(
  storage: Storage | null = defaultStorage(),
): XdtsSavedPackSnapshot[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(XDTS_SAVED_PACKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: XdtsSavedPackSnapshot[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (typeof obj.titleJa !== "string" || obj.titleJa.trim().length === 0) continue;
      out.push({
        titleJa: stripControlChars(obj.titleJa, false).trim().slice(0, 80),
        totalFrames:
          typeof obj.totalFrames === "number" && Number.isFinite(obj.totalFrames)
            ? Math.max(0, Math.floor(obj.totalFrames))
            : 0,
        trackCount:
          typeof obj.trackCount === "number" && Number.isFinite(obj.trackCount)
            ? Math.max(0, Math.floor(obj.trackCount))
            : 0,
        diffCount:
          typeof obj.diffCount === "number" && Number.isFinite(obj.diffCount)
            ? Math.max(0, Math.floor(obj.diffCount))
            : 0,
        missingCount:
          typeof obj.missingCount === "number" && Number.isFinite(obj.missingCount)
            ? Math.max(0, Math.floor(obj.missingCount))
            : 0,
        savedAtIso: typeof obj.savedAtIso === "string" ? obj.savedAtIso : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveXdtsPacks(
  packs: readonly XdtsSavedPackSnapshot[],
  storage: Storage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(XDTS_SAVED_PACKS_STORAGE_KEY, JSON.stringify(packs));
  } catch {
    // 容量超過時はメモリ状態を維持する
  }
}

function buildUniquePackTitle(baseTitle: string, existingTitles: ReadonlySet<string>): string {
  let n = 2;
  while (existingTitles.has(`${baseTitle}（別名 ${n}）`)) {
    n += 1;
  }
  return `${baseTitle}（別名 ${n}）`;
}

function sanitizeText(
  raw: unknown,
  fallback: string,
  maxLen: number,
  bumpSanitized: () => void,
): string {
  if (typeof raw !== "string") {
    if (raw !== undefined) bumpSanitized();
    return fallback;
  }
  const clean = stripControlChars(raw, false).trim().slice(0, maxLen);
  if (clean !== raw) bumpSanitized();
  return clean;
}

/**
 * 共有 JSON パックを検証・サニタイズし、重複 3 方針と XDTS 原本不変原則に沿って取込計画を作成する。
 */
export function planXdtsPackImport(
  rawJson: string,
  current: XdtsDocument,
  existingEdits: readonly XdtsSwitchEdit[],
  existingSavedPacks: readonly XdtsSavedPackSnapshot[],
  policy: XdtsImportConflictPolicy,
  tableIndex = 0,
): XdtsImportPlanResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, error: "取り込む JSON を入力またはファイル選択してください。" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "JSON の形式が破損しているため読み込めませんでした。" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "タイムシート共有パックの形式が正しくありません。" };
  }

  const root = parsed as Record<string, unknown>;
  if (root.format !== XDTS_EXPORT_FORMAT || root.version !== XDTS_EXPORT_VERSION) {
    return {
      ok: false,
      error: "未対応の形式です（shitateya-xdts-timesheet-pack v1 が必要です）。",
    };
  }
  if (!Array.isArray(root.tracks) || root.tracks.length === 0) {
    return { ok: false, error: "取り込み対象の絵の列が含まれていません。" };
  }

  const table = current.tables[tableIndex];
  if (!table) {
    return { ok: false, error: "読み込み済みのタイムシート表がありません。" };
  }

  let sanitizedCount = 0;
  let invalidEntries = 0;
  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  const bumpSanitized = () => {
    sanitizedCount += 1;
  };

  const baseTitle =
    sanitizeText(root.titleJa, "取込タイムシート案", 80, bumpSanitized) || "取込タイムシート案";
  const editedKeys = new Set(existingEdits.map((e) => `${e.trackNo}:${e.segmentIndex}`));
  const sanitizedTracks: XdtsExportTrackEntry[] = [];
  const editsToApply: XdtsSwitchEdit[] = [];
  let simDoc: XdtsDocument = current;

  for (const rawTrack of root.tracks) {
    if (!rawTrack || typeof rawTrack !== "object" || Array.isArray(rawTrack)) {
      invalidEntries += 1;
      continue;
    }
    const tObj = rawTrack as Record<string, unknown>;
    const label = sanitizeText(tObj.label, "", 40, bumpSanitized);
    if (!label) {
      invalidEntries += 1;
      continue;
    }
    const roleLabel = sanitizeText(tObj.roleLabel, "-", 40, bumpSanitized);
    const rawSwitches = Array.isArray(tObj.switches) ? tObj.switches : [];
    const targetTrack = simDoc.tables[tableIndex]?.cellTracks.find((t) => t.label === label);
    const sanitizedSwitches: XdtsExportSwitchEntry[] = [];

    for (let segIdx = 0; segIdx < rawSwitches.length; segIdx += 1) {
      const rawSw = rawSwitches[segIdx];
      if (!rawSw || typeof rawSw !== "object" || Array.isArray(rawSw)) {
        invalidEntries += 1;
        continue;
      }
      const swObj = rawSw as Record<string, unknown>;
      const rawStart = swObj.startFrame;
      if (typeof rawStart !== "number" || !Number.isFinite(rawStart)) {
        invalidEntries += 1;
        continue;
      }
      const clampedStart = Math.max(1, Math.min(table.duration, Math.floor(rawStart)));
      if (clampedStart !== rawStart) bumpSanitized();

      const rawLen = swObj.lengthFrames;
      const clampedLen =
        typeof rawLen === "number" && Number.isFinite(rawLen)
          ? Math.max(1, Math.min(table.duration, Math.floor(rawLen)))
          : 1;
      if (rawLen !== undefined && clampedLen !== rawLen) bumpSanitized();

      const cellLabel = sanitizeText(swObj.cellLabel, "空白", 24, bumpSanitized) || "空白";
      sanitizedSwitches.push({
        startFrame: clampedStart,
        lengthFrames: clampedLen,
        cellLabel,
      });

      if (!targetTrack) {
        invalidEntries += 1;
        continue;
      }
      if (segIdx === 0) continue; // 最初の絵の開始コマは移動不可
      const targetSeg = targetTrack.segments[segIdx];
      if (!targetSeg) {
        invalidEntries += 1;
        continue;
      }

      if (policy === "rename") {
        skipped += 1;
        continue;
      }

      const key = `${targetTrack.trackNo}:${segIdx}`;
      const isAlreadyEdited = editedKeys.has(key);
      if (policy === "skip" && isAlreadyEdited) {
        skipped += 1;
        continue;
      }

      const candidateEdit: XdtsSwitchEdit = {
        tableIndex,
        trackNo: targetTrack.trackNo,
        segmentIndex: segIdx,
        newStartFrame: clampedStart - 1,
      };
      const applied = applyXdtsEdit(simDoc, candidateEdit);
      if (!applied.ok) {
        invalidEntries += 1;
        continue;
      }
      if (!applied.changed) {
        skipped += 1;
        continue;
      }
      simDoc = applied.doc;
      editsToApply.push(candidateEdit);
      if (isAlreadyEdited) overwritten += 1;
      else added += 1;
    }

    sanitizedTracks.push({
      label,
      roleLabel,
      switches: sanitizedSwitches,
    });
  }

  if (sanitizedTracks.length === 0) {
    return { ok: false, error: "有効な絵の列が見つかりませんでした。" };
  }

  const diffsArr = Array.isArray(root.diffs) ? root.diffs : [];
  const missingArr = Array.isArray(root.missing) ? root.missing : [];
  const sanitizedPack: XdtsPackV1 = {
    format: XDTS_EXPORT_FORMAT,
    version: XDTS_EXPORT_VERSION,
    titleJa: baseTitle,
    totalFrames:
      typeof root.totalFrames === "number" && Number.isFinite(root.totalFrames)
        ? Math.max(0, Math.floor(root.totalFrames))
        : table.duration,
    tracks: sanitizedTracks,
    diffs: [],
    missing: [],
  };

  const snapshot: XdtsSavedPackSnapshot = {
    titleJa: baseTitle,
    totalFrames: sanitizedPack.totalFrames,
    trackCount: sanitizedTracks.length,
    diffCount: diffsArr.length,
    missingCount: missingArr.length,
    savedAtIso: new Date().toISOString().slice(0, 16).replace("T", " "),
  };

  const existingTitles = new Set(existingSavedPacks.map((p) => p.titleJa));
  const duplicateIndex = existingSavedPacks.findIndex((p) => p.titleJa === baseTitle);
  const nextSaved = [...existingSavedPacks];
  let savedPackAction: XdtsImportStats["savedPackAction"] = "added";
  let savedTitleJa = baseTitle;

  if (duplicateIndex >= 0) {
    if (policy === "skip") {
      savedPackAction = "skipped";
    } else if (policy === "overwrite") {
      nextSaved[duplicateIndex] = snapshot;
      savedPackAction = "overwritten";
    } else {
      savedTitleJa = buildUniquePackTitle(baseTitle, existingTitles);
      nextSaved.unshift({ ...snapshot, titleJa: savedTitleJa });
      savedPackAction = "renamed";
    }
  } else {
    nextSaved.unshift(snapshot);
    savedPackAction = "added";
  }

  return {
    ok: true,
    pack: sanitizedPack,
    editsToApply,
    stats: {
      added,
      overwritten,
      skipped,
      sanitizedCount,
      invalidEntries,
      savedPackAction,
      savedTitleJa,
    },
    savedPacks: nextSaved,
  };
}

export function formatXdtsImportSummary(stats: XdtsImportStats): string {
  const parts = [
    `適用 ${stats.added}件`,
    `上書き ${stats.overwritten}件`,
    `スキップ ${stats.skipped}件`,
  ];
  if (stats.sanitizedCount > 0) parts.push(`補正 ${stats.sanitizedCount}件`);
  if (stats.invalidEntries > 0) parts.push(`無効 ${stats.invalidEntries}件`);
  const actionLabel =
    stats.savedPackAction === "renamed"
      ? `別名保存「${stats.savedTitleJa}」`
      : stats.savedPackAction === "overwritten"
        ? `比較案更新「${stats.savedTitleJa}」`
        : stats.savedPackAction === "skipped"
          ? "比較案維持"
          : `比較案追加「${stats.savedTitleJa}」`;
  return `取り込み完了（${actionLabel}）: ${parts.join("・")}`;
}
