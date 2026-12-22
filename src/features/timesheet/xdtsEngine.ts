/**
 * XDTS (digital time sheet interchange) pure engine.
 *
 * - Parses the published XDTS JSON (with or without the leading `exchangeDigitalTimeSheet Save Data` line).
 * - Models each cell column as ordered switch segments (start / length / cell number / blank).
 * - Applies switch-position edits non-destructively (the original text is never touched).
 * - Serializes back to XDTS while preserving every untouched part of the original JSON.
 * - Verifies that nothing outside the edited columns changed and reports missing drawings / unsupported items.
 */

export const XDTS_HEADER_LINE = "exchangeDigitalTimeSheet Save Data";
export const XDTS_BLANK_VALUE = "SYMBOL_NULL_CELL";
export const XDTS_CELL_FIELD_ID = 0;
export const XDTS_CAMERA_FIELD_ID = 3;
export const MAX_XDTS_DURATION = 1_000_000;

export type XdtsTrackRole = "body" | "eye" | "mouth" | "other";

export interface XdtsSegment {
  readonly startFrame: number;
  readonly length: number;
  /** Cell number as written in the file, or `null` for a blank (empty) cell. */
  readonly cell: string | null;
  /** Original frame entry kept verbatim so unknown keys survive a round trip. */
  readonly source: Record<string, unknown> | null;
}

export interface XdtsCellTrack {
  readonly fieldId: number;
  readonly trackNo: number;
  readonly label: string;
  readonly role: XdtsTrackRole;
  readonly segments: readonly XdtsSegment[];
  /** True when the file had no entry at frame 0, so the leading blank is implicit. */
  readonly implicitLeadingBlank: boolean;
  readonly edited: boolean;
}

export interface XdtsUnsupportedItem {
  readonly tableIndex: number;
  readonly kind: "instruction_column" | "multi_value";
  readonly label: string;
  readonly count: number;
  readonly detailJa: string;
}

export interface XdtsTimeTable {
  readonly name: string;
  readonly duration: number;
  readonly cellTracks: readonly XdtsCellTrack[];
}

export interface XdtsDocument {
  readonly hasHeaderLine: boolean;
  readonly json: Record<string, unknown>;
  readonly tables: readonly XdtsTimeTable[];
  readonly unsupported: readonly XdtsUnsupportedItem[];
}

export type XdtsParseResult =
  | { readonly ok: true; readonly doc: XdtsDocument }
  | { readonly ok: false; readonly error: string };

export interface XdtsSwitchEdit {
  readonly tableIndex: number;
  readonly trackNo: number;
  /** Index of the segment whose start (switch position) is moved. Must be >= 1. */
  readonly segmentIndex: number;
  readonly newStartFrame: number;
}

export type XdtsEditResult =
  | { readonly ok: true; readonly doc: XdtsDocument; readonly changed: boolean }
  | { readonly ok: false; readonly error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function classifyTrackRole(label: string): XdtsTrackRole {
  const lower = label.trim().toLowerCase();
  if (/体|胴|身体|body/.test(lower)) return "body";
  if (/目|眼|eye/.test(lower)) return "eye";
  if (/口|mouth|lip/.test(lower)) return "mouth";
  return "other";
}

export function trackRoleLabel(role: XdtsTrackRole): string {
  switch (role) {
    case "body":
      return "体";
    case "eye":
      return "目";
    case "mouth":
      return "口";
    default:
      return "その他";
  }
}

function readCellValue(entry: Record<string, unknown>): { cell: string | null; multi: boolean } {
  const data = entry.data;
  if (!Array.isArray(data) || data.length === 0) return { cell: null, multi: false };
  const first = data[0];
  const values = isRecord(first) && Array.isArray(first.values) ? first.values : [];
  const multi = data.length > 1 || values.length > 1;
  const raw = values[0];
  if (raw === undefined || raw === null) return { cell: null, multi };
  const text = String(raw).trim();
  if (text === "" || text === XDTS_BLANK_VALUE) return { cell: null, multi };
  return { cell: text, multi };
}

function headerNames(table: Record<string, unknown>): Map<number, string[]> {
  const map = new Map<number, string[]>();
  const headers = table.timeTableHeaders;
  if (!Array.isArray(headers)) return map;
  for (const header of headers) {
    if (!isRecord(header) || typeof header.fieldId !== "number") continue;
    const names = Array.isArray(header.names) ? header.names.map((n) => String(n)) : [];
    map.set(header.fieldId, names);
  }
  return map;
}

interface BuiltTrack {
  readonly track: XdtsCellTrack;
  readonly multiValueCount: number;
}

function buildCellTrack(
  rawTrack: Record<string, unknown>,
  fieldId: number,
  trackNo: number,
  label: string,
  duration: number,
): { ok: true; built: BuiltTrack } | { ok: false; error: string } {
  const rawFrames = Array.isArray(rawTrack.frames) ? rawTrack.frames : [];
  const entries: { frame: number; raw: Record<string, unknown> }[] = [];
  const seen = new Set<number>();
  for (const item of rawFrames) {
    if (!isRecord(item) || typeof item.frame !== "number" || !Number.isInteger(item.frame)) {
      return { ok: false, error: `「${label}」列に、コマ番号が整数でない指示があります` };
    }
    if (item.frame < 0 || item.frame >= duration) {
      return {
        ok: false,
        error: `「${label}」列のコマ ${item.frame + 1} は総コマ数 ${duration} の範囲外です`,
      };
    }
    if (seen.has(item.frame)) {
      return { ok: false, error: `「${label}」列のコマ ${item.frame + 1} に指示が重複しています` };
    }
    seen.add(item.frame);
    entries.push({ frame: item.frame, raw: item });
  }
  entries.sort((a, b) => a.frame - b.frame);

  const segments: XdtsSegment[] = [];
  let multiValueCount = 0;
  const implicitLeadingBlank = entries.length === 0 || entries[0].frame > 0;
  if (entries.length === 0) {
    segments.push({ startFrame: 0, length: duration, cell: null, source: null });
  } else {
    if (implicitLeadingBlank) {
      segments.push({ startFrame: 0, length: entries[0].frame, cell: null, source: null });
    }
    entries.forEach((entry, idx) => {
      const nextStart = idx + 1 < entries.length ? entries[idx + 1].frame : duration;
      const { cell, multi } = readCellValue(entry.raw);
      if (multi) multiValueCount += 1;
      segments.push({
        startFrame: entry.frame,
        length: nextStart - entry.frame,
        cell,
        source: entry.raw,
      });
    });
  }

  return {
    ok: true,
    built: {
      track: {
        fieldId,
        trackNo,
        label,
        role: classifyTrackRole(label),
        segments,
        implicitLeadingBlank,
        edited: false,
      },
      multiValueCount,
    },
  };
}

export function parseXdts(rawText: string): XdtsParseResult {
  let text = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!text.trim()) {
    return {
      ok: false,
      error: "ファイルが空です。XDTS の内容を貼り付けるか、ファイルを選んでください",
    };
  }

  let hasHeaderLine = false;
  const newline = text.indexOf("\n");
  const firstLine = (newline === -1 ? text : text.slice(0, newline)).trim();
  let body = text;
  if (firstLine === XDTS_HEADER_LINE) {
    hasHeaderLine = true;
    body = newline === -1 ? "" : text.slice(newline + 1);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, error: "XDTS として読み取れませんでした（JSON の形式が正しくありません）" };
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      error: "XDTS として読み取れませんでした（最上位が項目の集まりではありません）",
    };
  }
  const rawTables = parsed.timeTables;
  if (!Array.isArray(rawTables) || rawTables.length === 0) {
    return { ok: false, error: "タイムシート（時間表）が 1 つも見つかりません" };
  }

  const tables: XdtsTimeTable[] = [];
  const unsupported: XdtsUnsupportedItem[] = [];

  for (let tableIndex = 0; tableIndex < rawTables.length; tableIndex += 1) {
    const rawTable = rawTables[tableIndex];
    if (!isRecord(rawTable)) {
      return { ok: false, error: `${tableIndex + 1} 番目の時間表の形式が正しくありません` };
    }
    const duration = rawTable.duration;
    if (typeof duration !== "number" || !Number.isInteger(duration) || duration <= 0) {
      return {
        ok: false,
        error: `${tableIndex + 1} 番目の時間表の総コマ数が正の整数ではありません`,
      };
    }
    if (duration > MAX_XDTS_DURATION) {
      return {
        ok: false,
        error: `${tableIndex + 1} 番目の時間表の総コマ数が上限（${MAX_XDTS_DURATION} コマ）を超えています`,
      };
    }
    const names = headerNames(rawTable);
    const rawFields = Array.isArray(rawTable.fields) ? rawTable.fields : [];
    const cellTracks: XdtsCellTrack[] = [];
    const seenCellTrackNos = new Set<number>();

    for (const rawField of rawFields) {
      if (!isRecord(rawField)) continue;
      if (
        typeof rawField.fieldId !== "number" ||
        !Number.isInteger(rawField.fieldId) ||
        rawField.fieldId < 0
      ) {
        return {
          ok: false,
          error: `${tableIndex + 1} 番目の時間表に不正な指示種類番号が含まれています`,
        };
      }
      const fieldId = rawField.fieldId;
      const rawTracks = Array.isArray(rawField.tracks) ? rawField.tracks : [];
      const fieldNames = names.get(fieldId) ?? [];
      if (fieldId !== XDTS_CELL_FIELD_ID) {
        for (const rawTrack of rawTracks) {
          if (!isRecord(rawTrack)) continue;
          const trackNo = typeof rawTrack.trackNo === "number" ? rawTrack.trackNo : 0;
          const label = fieldNames[trackNo] || `指示列 ${trackNo + 1}`;
          const frames = Array.isArray(rawTrack.frames) ? rawTrack.frames : [];
          const count = frames.filter((f) => {
            if (!isRecord(f)) return false;
            const { cell } = readCellValue(f);
            return cell !== null;
          }).length;
          const kindLabel = fieldId === XDTS_CAMERA_FIELD_ID ? "カメラワーク" : "その他の指示";
          unsupported.push({
            tableIndex,
            kind: "instruction_column",
            label,
            count,
            detailJa: `${kindLabel}の「${label}」列: 指示 ${count} 件（取り込めません。書き戻し時はそのまま保持します）`,
          });
        }
        continue;
      }
      for (const rawTrack of rawTracks) {
        if (!isRecord(rawTrack)) continue;
        if (rawTrack.trackNo !== undefined) {
          if (
            typeof rawTrack.trackNo !== "number" ||
            !Number.isInteger(rawTrack.trackNo) ||
            rawTrack.trackNo < 0
          ) {
            return {
              ok: false,
              error: `${tableIndex + 1} 番目の時間表に不正な列番号が含まれています`,
            };
          }
        }
        const trackNo = rawTrack.trackNo === undefined ? 0 : (rawTrack.trackNo as number);
        if (seenCellTrackNos.has(trackNo)) {
          return {
            ok: false,
            error: `${tableIndex + 1} 番目の時間表で列番号 ${trackNo + 1} が重複しています`,
          };
        }
        seenCellTrackNos.add(trackNo);
        const label = fieldNames[trackNo] || `列 ${trackNo + 1}`;
        const built = buildCellTrack(rawTrack, fieldId, trackNo, label, duration);
        if (!built.ok) return { ok: false, error: built.error };
        cellTracks.push(built.built.track);
        if (built.built.multiValueCount > 0) {
          unsupported.push({
            tableIndex,
            kind: "multi_value",
            label,
            count: built.built.multiValueCount,
            detailJa: `「${label}」列: 複数の値を持つ指示 ${built.built.multiValueCount} 件（先頭の値だけ表示します。書き戻し時はそのまま保持します）`,
          });
        }
      }
    }

    tables.push({
      name: typeof rawTable.name === "string" ? rawTable.name : String(tableIndex + 1),
      duration,
      cellTracks,
    });
  }

  return {
    ok: true,
    doc: { hasHeaderLine, json: parsed, tables, unsupported },
  };
}

/** Resolves a track into one cell per frame (`null` = blank). */
export function resolveTrackCells(track: XdtsCellTrack, duration: number): (string | null)[] {
  const out: (string | null)[] = new Array(duration).fill(null);
  for (const seg of track.segments) {
    for (let f = seg.startFrame; f < seg.startFrame + seg.length && f < duration; f += 1) {
      out[f] = seg.cell;
    }
  }
  return out;
}

export function applyXdtsEdit(doc: XdtsDocument, edit: XdtsSwitchEdit): XdtsEditResult {
  const table = doc.tables[edit.tableIndex];
  if (!table) return { ok: false, error: "対象のタイムシートが見つかりません" };
  const trackIdx = table.cellTracks.findIndex((t) => t.trackNo === edit.trackNo);
  if (trackIdx === -1) return { ok: false, error: "対象の列が見つかりません" };
  const track = table.cellTracks[trackIdx];
  const seg = track.segments[edit.segmentIndex];
  if (edit.segmentIndex < 1 || !seg) {
    return { ok: false, error: "最初の絵の開始位置は動かせません" };
  }
  const prev = track.segments[edit.segmentIndex - 1];
  const frame = Math.round(edit.newStartFrame);
  if (!Number.isFinite(edit.newStartFrame) || frame < 0 || frame >= table.duration) {
    return { ok: false, error: `コマは 1〜${table.duration} の範囲で指定してください` };
  }
  if (frame === seg.startFrame) {
    return { ok: true, doc, changed: false };
  }
  const segEnd = seg.startFrame + seg.length;
  if (frame <= prev.startFrame) {
    return { ok: false, error: "前の絵が 1 コマ未満になるため、その位置へは動かせません" };
  }
  if (frame >= segEnd) {
    return { ok: false, error: "この絵が 1 コマ未満になるため、その位置へは動かせません" };
  }

  const newSegments = track.segments.map((s, i) => {
    if (i === edit.segmentIndex - 1) {
      return { ...s, length: frame - s.startFrame };
    }
    if (i === edit.segmentIndex) {
      return { ...s, startFrame: frame, length: segEnd - frame };
    }
    return s;
  });
  const newTrack: XdtsCellTrack = { ...track, segments: newSegments, edited: true };
  const newTables = doc.tables.map((t, ti) =>
    ti === edit.tableIndex
      ? { ...t, cellTracks: t.cellTracks.map((c, ci) => (ci === trackIdx ? newTrack : c)) }
      : t,
  );
  return { ok: true, doc: { ...doc, tables: newTables }, changed: true };
}

export function applyXdtsEdits(
  doc: XdtsDocument,
  edits: readonly XdtsSwitchEdit[],
): { readonly doc: XdtsDocument; readonly applied: XdtsSwitchEdit[] } {
  let current = doc;
  const applied: XdtsSwitchEdit[] = [];
  for (const edit of edits) {
    const res = applyXdtsEdit(current, edit);
    if (res.ok && res.changed) {
      current = res.doc;
      applied.push(edit);
    }
  }
  return { doc: current, applied };
}

function buildFramesJson(track: XdtsCellTrack): Record<string, unknown>[] {
  const frames: Record<string, unknown>[] = [];
  track.segments.forEach((seg, idx) => {
    if (idx === 0 && track.implicitLeadingBlank && seg.source === null) return;
    const base: Record<string, unknown> = seg.source
      ? deepClone(seg.source)
      : { data: [{ id: 0, values: [seg.cell ?? XDTS_BLANK_VALUE] }] };
    base.frame = seg.startFrame;
    frames.push(base);
  });
  return frames;
}

function findJsonTrack(
  json: Record<string, unknown>,
  tableIndex: number,
  fieldId: number,
  trackNo: number,
): Record<string, unknown> | null {
  const tables = json.timeTables;
  if (!Array.isArray(tables)) return null;
  const table = tables[tableIndex];
  if (!isRecord(table) || !Array.isArray(table.fields)) return null;
  for (const field of table.fields) {
    if (!isRecord(field) || field.fieldId !== fieldId || !Array.isArray(field.tracks)) continue;
    for (const track of field.tracks) {
      if (isRecord(track) && (typeof track.trackNo === "number" ? track.trackNo : 0) === trackNo) {
        return track;
      }
    }
  }
  return null;
}

/** Builds the JSON object to write back. Only edited cell tracks are regenerated. */
export function buildXdtsJson(doc: XdtsDocument): Record<string, unknown> {
  const json = deepClone(doc.json);
  doc.tables.forEach((table, tableIndex) => {
    for (const track of table.cellTracks) {
      if (!track.edited) continue;
      const target = findJsonTrack(json, tableIndex, track.fieldId, track.trackNo);
      if (target) target.frames = buildFramesJson(track);
    }
  });
  return json;
}

export function serializeXdts(doc: XdtsDocument): string {
  const body = JSON.stringify(buildXdtsJson(doc));
  return doc.hasHeaderLine ? `${XDTS_HEADER_LINE}\n${body}` : body;
}

export interface XdtsChangedRange {
  readonly tableIndex: number;
  readonly trackLabel: string;
  readonly fromFrame: number;
  readonly toFrame: number;
  readonly before: string | null;
  readonly after: string | null;
}

export interface XdtsDiffReport {
  readonly totalFramesBefore: number;
  readonly totalFramesAfter: number;
  readonly totalFramesMatch: boolean;
  readonly trackCountBefore: number;
  readonly trackCountAfter: number;
  readonly editedTrackLabels: readonly string[];
  readonly changedRanges: readonly XdtsChangedRange[];
  /** True when everything except the frames of edited tracks is identical to the original. */
  readonly outsideEditsIdentical: boolean;
  readonly unchangedTrackCount: number;
}

export function diffXdts(original: XdtsDocument, edited: XdtsDocument): XdtsDiffReport {
  const editedJson = buildXdtsJson(edited);
  const comparable = deepClone(editedJson);
  const editedLabels: string[] = [];
  const changedRanges: XdtsChangedRange[] = [];
  let totalBefore = 0;
  let totalAfter = 0;
  let trackBefore = 0;
  let trackAfter = 0;
  let unchanged = 0;

  edited.tables.forEach((table, tableIndex) => {
    const origTable = original.tables[tableIndex];
    totalBefore += origTable?.duration ?? 0;
    totalAfter += table.duration;
    trackAfter += table.cellTracks.length;
    trackBefore += origTable?.cellTracks.length ?? 0;
    for (const track of table.cellTracks) {
      const origTrack = origTable?.cellTracks.find((t) => t.trackNo === track.trackNo);
      if (!track.edited || !origTrack) {
        unchanged += 1;
        continue;
      }
      editedLabels.push(track.label);
      const target = findJsonTrack(comparable, tableIndex, track.fieldId, track.trackNo);
      const origJsonTrack = findJsonTrack(original.json, tableIndex, track.fieldId, track.trackNo);
      if (target && origJsonTrack) target.frames = deepClone(origJsonTrack.frames);

      const before = resolveTrackCells(origTrack, origTable.duration);
      const after = resolveTrackCells(track, table.duration);
      let runStart = -1;
      const pushRun = (from: number, to: number) => {
        changedRanges.push({
          tableIndex,
          trackLabel: track.label,
          fromFrame: from,
          toFrame: to,
          before: before[from],
          after: after[from],
        });
      };
      for (let f = 0; f < table.duration; f += 1) {
        const differs = before[f] !== after[f];
        if (
          runStart !== -1 &&
          (!differs || before[f] !== before[runStart] || after[f] !== after[runStart])
        ) {
          pushRun(runStart, f - 1);
          runStart = -1;
        }
        if (differs && runStart === -1) runStart = f;
      }
      if (runStart !== -1) pushRun(runStart, table.duration - 1);
    }
  });

  return {
    totalFramesBefore: totalBefore,
    totalFramesAfter: totalAfter,
    totalFramesMatch: totalBefore === totalAfter,
    trackCountBefore: trackBefore,
    trackCountAfter: trackAfter,
    editedTrackLabels: editedLabels,
    changedRanges,
    outsideEditsIdentical: stableStringify(comparable) === stableStringify(original.json),
    unchangedTrackCount: unchanged,
  };
}

export interface DrawingNumberSpec {
  readonly numbers: ReadonlySet<string>;
  readonly invalidTokens: readonly string[];
}

const MAX_DRAWING_RANGE = 5000;

export function parseDrawingNumberSpec(raw: string): DrawingNumberSpec {
  const numbers = new Set<string>();
  const invalid: string[] = [];
  for (const token of raw.split(/[,\s、，]+/)) {
    const t = token.trim();
    if (!t) continue;
    const range = t.match(/^(\d+)[-〜~](\d+)$/);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (from > to || to - from + 1 > MAX_DRAWING_RANGE) {
        invalid.push(t);
        continue;
      }
      for (let n = from; n <= to; n += 1) numbers.add(String(n));
      continue;
    }
    if (/^[0-9A-Za-z_]+$/.test(t)) {
      numbers.add(t);
    } else {
      invalid.push(t);
    }
  }
  return { numbers, invalidTokens: invalid };
}

export interface XdtsMissingDrawing {
  readonly tableIndex: number;
  readonly trackLabel: string;
  readonly cell: string;
  readonly startFrame: number;
  readonly length: number;
}

/** Cells referenced in the time sheet but absent from the prepared drawings. Blank cells never count. */
export function findMissingDrawings(
  doc: XdtsDocument,
  tableIndex: number,
  availableByLabel: Readonly<Record<string, ReadonlySet<string> | undefined>>,
): XdtsMissingDrawing[] {
  const table = doc.tables[tableIndex];
  if (!table) return [];
  const missing: XdtsMissingDrawing[] = [];
  for (const track of table.cellTracks) {
    const available = availableByLabel[track.label];
    if (!available) continue;
    for (const seg of track.segments) {
      if (seg.cell === null) continue;
      if (!available.has(seg.cell)) {
        missing.push({
          tableIndex,
          trackLabel: track.label,
          cell: seg.cell,
          startFrame: seg.startFrame,
          length: seg.length,
        });
      }
    }
  }
  return missing;
}

export interface XdtsRoundTripVerification {
  readonly ok: boolean;
  readonly mismatchJa: string | null;
}

/** Serializes the document, re-reads it, and confirms every frame, column and instruction survived. */
export function verifyXdtsRoundTrip(doc: XdtsDocument): XdtsRoundTripVerification {
  const reread = parseXdts(serializeXdts(doc));
  if (!reread.ok) return { ok: false, mismatchJa: reread.error };
  const back = reread.doc;
  if (back.tables.length !== doc.tables.length) {
    return { ok: false, mismatchJa: "タイムシートの数が一致しません" };
  }
  if (back.unsupported.length !== doc.unsupported.length) {
    return { ok: false, mismatchJa: "未対応の指示の数が一致しません" };
  }
  for (let ti = 0; ti < doc.tables.length; ti += 1) {
    const a = doc.tables[ti];
    const b = back.tables[ti];
    if (a.duration !== b.duration) {
      return { ok: false, mismatchJa: `総コマ数が一致しません（${a.duration} と ${b.duration}）` };
    }
    if (a.cellTracks.length !== b.cellTracks.length) {
      return { ok: false, mismatchJa: "列の数が一致しません" };
    }
    for (let ci = 0; ci < a.cellTracks.length; ci += 1) {
      const ca = resolveTrackCells(a.cellTracks[ci], a.duration);
      const cb = resolveTrackCells(b.cellTracks[ci], b.duration);
      const idx = ca.findIndex((cell, f) => cell !== cb[f]);
      if (idx !== -1) {
        return {
          ok: false,
          mismatchJa: `「${a.cellTracks[ci].label}」列のコマ ${idx + 1} が一致しません`,
        };
      }
    }
  }
  return { ok: true, mismatchJa: null };
}
