import {
  CUT_ANNOTATION_STATUS_LABELS,
  type CutAnnotationMarkup,
  type CutReviewAnnotation,
  type CutReviewAnnotationStatus,
  getCutFrameCount,
  normalizeAnnotationMarkup,
  resolveAnnotationVisibility,
} from "./cutReviewEngine";
import type { StoryboardCut } from "./storyboardEngine";

export const CUT_REVIEW_PACK_SCHEMA = "shitateya.cutReviewAnnotations.v1";
export const CUT_REVIEW_UNDO_LIMIT = 50;
export const CSV_UTF8_BOM = "\uFEFF";

const MAX_SHORT_LEN = 80;
const MAX_BODY_LEN = 1000;
const VALID_STATUSES = new Set<string>(Object.keys(CUT_ANNOTATION_STATUS_LABELS));

export type CutReviewImportDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface CutReviewExportReply {
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
}

export interface CutReviewExportItem {
  readonly cutCode: string;
  readonly versionLabel: string;
  readonly localFrameIndex: number;
  readonly pinX: number;
  readonly pinY: number;
  readonly markup?: CutAnnotationMarkup;
  readonly assignee: string;
  readonly status: CutReviewAnnotationStatus;
  readonly instruction: string;
  readonly replies: readonly CutReviewExportReply[];
  readonly updatedAt: string;
}

export interface CutReviewPackPayload {
  readonly schema: typeof CUT_REVIEW_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly fps: number;
  readonly annotations: readonly CutReviewExportItem[];
}

export interface PlannedAnnotationAdd {
  readonly kind: "add";
  readonly cutId: string;
  readonly targetVersionId: string;
  readonly localFrameIndex: number;
  readonly locationPin: { x: number; y: number };
  readonly markup?: CutAnnotationMarkup;
  readonly assignee: string;
  readonly status: CutReviewAnnotationStatus;
  readonly instruction: string;
  readonly replies: readonly { author: string; body: string }[];
}

export interface PlannedAnnotationOverwrite {
  readonly kind: "overwrite";
  readonly existingAnnotationId: string;
  readonly status: CutReviewAnnotationStatus;
  readonly instruction: string;
  readonly replies: readonly { author: string; body: string }[];
}

export type PlannedCutReviewImportAction = PlannedAnnotationAdd | PlannedAnnotationOverwrite;

export interface CutReviewImportPlanResult {
  readonly actions: readonly PlannedCutReviewImportAction[];
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly adjustedCount: number;
  readonly summary: string;
  readonly error: string | null;
}

export function stripReviewControlChars(input: unknown, maxLen: number): string {
  if (typeof input !== "string") return "";
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i];
    }
  }
  return out.trim().slice(0, maxLen);
}

function stripSingleLine(input: unknown, maxLen: number): string {
  if (typeof input !== "string") return "";
  return stripReviewControlChars(input.replace(/\r\n|\r|\n/g, " "), maxLen);
}

/**
 * RFC 4180 CSV escaping with spreadsheet formula-injection neutralization
 * for leading `=`, `+`, `-`, `@`, tab, or CR.
 */
export function escapeCsvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function escapeMarkdownCell(raw: string): string {
  return raw
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function round3(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function filterAnnotationsBySearch(
  annotations: readonly CutReviewAnnotation[],
  cuts: readonly StoryboardCut[],
  query: string,
): readonly CutReviewAnnotation[] {
  const q = query.trim().toLowerCase();
  if (!q) return annotations;
  const cutById = new Map(cuts.map((c) => [c.cutId, c]));
  return annotations.filter((ann) => {
    const cut = cutById.get(ann.cutId);
    const ver = cut?.versions.find((v) => v.versionId === ann.targetVersionId);
    const replyText = (ann.replies ?? []).map((r) => `${r.author} ${r.body}`).join(" ");
    const haystack = [
      ann.instruction,
      ann.assignee,
      cut?.cutCode ?? "",
      cut?.title ?? "",
      ver?.versionLabel ?? "",
      CUT_ANNOTATION_STATUS_LABELS[ann.status] ?? "",
      replyText,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

function buildExportItems(
  annotations: readonly CutReviewAnnotation[],
  cuts: readonly StoryboardCut[],
  fps: number,
): CutReviewExportItem[] {
  const cutById = new Map(cuts.map((c) => [c.cutId, c]));
  return annotations.map((ann) => {
    const cut = cutById.get(ann.cutId);
    const vis = resolveAnnotationVisibility(ann, cut, fps);
    return {
      cutCode: stripSingleLine(cut?.cutCode ?? "未割当", MAX_SHORT_LEN),
      versionLabel: stripSingleLine(vis.targetVersionLabel ?? "v1", MAX_SHORT_LEN),
      localFrameIndex: Math.max(0, Math.round(ann.localFrameIndex)),
      pinX: round3(Math.max(0, Math.min(1, ann.locationPin.x))),
      pinY: round3(Math.max(0, Math.min(1, ann.locationPin.y))),
      ...(ann.markup ? { markup: normalizeAnnotationMarkup(ann.markup) } : {}),
      assignee: stripSingleLine(ann.assignee || "担当未設定", MAX_SHORT_LEN),
      status: ann.status,
      instruction: stripSingleLine(ann.instruction, MAX_BODY_LEN),
      replies: (ann.replies ?? []).map((r) => ({
        author: stripSingleLine(r.author || "担当者", MAX_SHORT_LEN),
        body: stripSingleLine(r.body, MAX_BODY_LEN),
        createdAt: r.createdAt,
      })),
      updatedAt: ann.updatedAt,
    };
  });
}

export function exportCutReviewMarkdown(
  annotations: readonly CutReviewAnnotation[],
  cuts: readonly StoryboardCut[],
  fps: number,
): string {
  const items = buildExportItems(annotations, cuts, fps);
  const openCount = items.filter((it) => it.status !== "resolved").length;
  const lines: string[] = [
    "# リテイク・修正指示一覧",
    "",
    `- 総件数: ${items.length} 件（未完了: ${openCount} 件）`,
    `- 基準フレームレート: ${fps} fps`,
    "",
    "| # | カット | 版 | コマ | 状態 | 担当者 | 位置 | 指示内容 | 返信 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  items.forEach((it, idx) => {
    const pos = `X${Math.round(it.pinX * 100)}% Y${Math.round(it.pinY * 100)}%`;
    const replySummary =
      it.replies.length > 0 ? it.replies.map((r) => `${r.author}: ${r.body}`).join(" / ") : "—";
    lines.push(
      `| ${idx + 1} | ${escapeMarkdownCell(it.cutCode)} | ${escapeMarkdownCell(it.versionLabel)} | ${it.localFrameIndex}f | ${CUT_ANNOTATION_STATUS_LABELS[it.status]} | ${escapeMarkdownCell(it.assignee)} | ${pos} | ${escapeMarkdownCell(it.instruction)} | ${escapeMarkdownCell(replySummary)} |`,
    );
  });
  return `${lines.join("\n")}\n`;
}

export function exportCutReviewCsv(
  annotations: readonly CutReviewAnnotation[],
  cuts: readonly StoryboardCut[],
  fps: number,
): string {
  const items = buildExportItems(annotations, cuts, fps);
  const rows: string[] = ["番号,カット,版,コマ,状態,担当者,X比率,Y比率,種別,指示内容,返信"];
  items.forEach((it, idx) => {
    const markupLabel =
      it.markup?.kind === "box" ? "囲み枠" : it.markup?.kind === "arrow" ? "矢印" : "ピン";
    const replySummary = it.replies.map((r) => `${r.author}: ${r.body}`).join(" / ");
    rows.push(
      [
        String(idx + 1),
        it.cutCode,
        it.versionLabel,
        `${it.localFrameIndex}f`,
        CUT_ANNOTATION_STATUS_LABELS[it.status],
        it.assignee,
        String(it.pinX),
        String(it.pinY),
        markupLabel,
        it.instruction,
        replySummary,
      ]
        .map((cell) => escapeCsvCell(cell))
        .join(","),
    );
  });
  return `${CSV_UTF8_BOM}${rows.join("\n")}`;
}

export function exportCutReviewJson(
  annotations: readonly CutReviewAnnotation[],
  cuts: readonly StoryboardCut[],
  fps: number,
): string {
  const payload: CutReviewPackPayload = {
    schema: CUT_REVIEW_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    fps,
    annotations: buildExportItems(annotations, cuts, fps),
  };
  return JSON.stringify(payload, null, 2);
}

function dupKey(
  cutCode: string,
  localFrame: number,
  assignee: string,
  instruction: string,
): string {
  return `${cutCode.trim().toLowerCase()}|${localFrame}|${assignee.trim().toLowerCase()}|${instruction.trim().toLowerCase()}`;
}

function buildUniqueInstruction(
  baseInstruction: string,
  cutCode: string,
  localFrame: number,
  assignee: string,
  usedKeys: Set<string>,
): string {
  for (let n = 2; n < 1000; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${baseInstruction.slice(0, Math.max(1, MAX_BODY_LEN - suffix.length))}${suffix}`;
    if (!usedKeys.has(dupKey(cutCode, localFrame, assignee, candidate))) {
      return candidate;
    }
  }
  return `${baseInstruction.slice(0, MAX_BODY_LEN - 4)} (x)`;
}

export function planCutReviewImport(
  existingAnnotations: readonly CutReviewAnnotation[],
  cuts: readonly StoryboardCut[],
  fps: number,
  rawJson: string,
  duplicatePolicy: CutReviewImportDuplicatePolicy,
): CutReviewImportPlanResult {
  const fail = (error: string): CutReviewImportPlanResult => ({
    actions: [],
    addedCount: 0,
    overwrittenCount: 0,
    renamedCount: 0,
    skippedCount: 0,
    adjustedCount: 0,
    summary: "",
    error,
  });

  if (!rawJson?.trim()) {
    return fail("取り込む JSON データを入力してください。");
  }

  if (cuts.length === 0) {
    return fail("取り込み先のカットがありません。");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fail("JSON の形式が正しくありません。");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("共有データの形式が正しくありません。");
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== CUT_REVIEW_PACK_SCHEMA) {
    return fail("対応していないリテイク共有データ形式です。");
  }
  if (!Array.isArray(obj.annotations)) {
    return fail("修正指示一覧が正しく含まれていません。");
  }

  const cutByCode = new Map(cuts.map((c) => [c.cutCode.trim().toLowerCase(), c]));
  const cutById = new Map(cuts.map((c) => [c.cutId, c]));
  const usedKeys = new Set<string>();
  const keyToExistingId = new Map<string, string>();
  for (const ann of existingAnnotations) {
    const code = cutById.get(ann.cutId)?.cutCode ?? "";
    const key = dupKey(code, ann.localFrameIndex, ann.assignee, ann.instruction);
    usedKeys.add(key);
    keyToExistingId.set(key, ann.annotationId);
  }

  const actions: PlannedCutReviewImportAction[] = [];
  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let adjustedCount = 0;

  for (const entry of obj.annotations) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      skippedCount += 1;
      continue;
    }
    const raw = entry as Record<string, unknown>;
    const rawInst = typeof raw.instruction === "string" ? raw.instruction : "";
    const instruction = stripSingleLine(rawInst, MAX_BODY_LEN);
    if (rawInst.trim() !== instruction && rawInst.length > 0) adjustedCount += 1;
    if (!instruction) {
      skippedCount += 1;
      continue;
    }

    const rawCutCode = typeof raw.cutCode === "string" ? raw.cutCode.trim() : "";
    const targetCut = cutByCode.get(rawCutCode.toLowerCase()) ?? cuts[0];
    if (!cutByCode.has(rawCutCode.toLowerCase())) {
      adjustedCount += 1;
    }

    const rawVerLabel = typeof raw.versionLabel === "string" ? raw.versionLabel.trim() : "";
    const matchedVer =
      targetCut.versions.find((v) => v.versionLabel.toLowerCase() === rawVerLabel.toLowerCase()) ??
      targetCut.versions.find((v) => v.versionId === targetCut.activeVersionId) ??
      targetCut.versions[0];
    if (!matchedVer) {
      skippedCount += 1;
      continue;
    }
    if (rawVerLabel && matchedVer.versionLabel.toLowerCase() !== rawVerLabel.toLowerCase()) {
      adjustedCount += 1;
    }

    const maxFrame = Math.max(0, getCutFrameCount(targetCut.durationMs, fps) - 1);
    let localFrameIndex = 0;
    if (typeof raw.localFrameIndex === "number" && Number.isFinite(raw.localFrameIndex)) {
      const clamped = Math.max(0, Math.min(maxFrame, Math.round(raw.localFrameIndex)));
      localFrameIndex = clamped;
      if (clamped !== raw.localFrameIndex) adjustedCount += 1;
    } else if (raw.localFrameIndex !== undefined) {
      adjustedCount += 1;
    }

    let pinX = 0.5;
    if (typeof raw.pinX === "number" && Number.isFinite(raw.pinX)) {
      const clamped = Math.max(0, Math.min(1, raw.pinX));
      pinX = round3(clamped);
      if (clamped !== raw.pinX) adjustedCount += 1;
    } else if (raw.pinX !== undefined) {
      adjustedCount += 1;
    }

    let pinY = 0.5;
    if (typeof raw.pinY === "number" && Number.isFinite(raw.pinY)) {
      const clamped = Math.max(0, Math.min(1, raw.pinY));
      pinY = round3(clamped);
      if (clamped !== raw.pinY) adjustedCount += 1;
    } else if (raw.pinY !== undefined) {
      adjustedCount += 1;
    }

    let status: CutReviewAnnotationStatus = "open";
    if (typeof raw.status === "string" && VALID_STATUSES.has(raw.status)) {
      status = raw.status as CutReviewAnnotationStatus;
    } else if (raw.status !== undefined) {
      adjustedCount += 1;
    }

    const rawAssignee = typeof raw.assignee === "string" ? raw.assignee : "";
    const assignee = stripSingleLine(rawAssignee, MAX_SHORT_LEN) || "担当未設定";
    if (
      rawAssignee.trim() !== stripSingleLine(rawAssignee, MAX_SHORT_LEN) &&
      rawAssignee.length > 0
    ) {
      adjustedCount += 1;
    }

    let markup: CutAnnotationMarkup | undefined;
    if (raw.markup && typeof raw.markup === "object" && !Array.isArray(raw.markup)) {
      markup = normalizeAnnotationMarkup(raw.markup as CutAnnotationMarkup);
    }

    const replies: Array<{ author: string; body: string }> = [];
    if (Array.isArray(raw.replies)) {
      for (const r of raw.replies) {
        if (!r || typeof r !== "object" || Array.isArray(r)) {
          adjustedCount += 1;
          continue;
        }
        const rr = r as Record<string, unknown>;
        const rawAuthor = typeof rr.author === "string" ? rr.author : "";
        const rawBody = typeof rr.body === "string" ? rr.body : "";
        const author = stripSingleLine(rawAuthor, MAX_SHORT_LEN) || "担当者";
        const body = stripSingleLine(rawBody, MAX_BODY_LEN);
        if (rawBody.trim() !== body && rawBody.length > 0) adjustedCount += 1;
        if (body) replies.push({ author, body });
      }
    }

    const key = dupKey(targetCut.cutCode, localFrameIndex, assignee, instruction);
    const existingId = keyToExistingId.get(key);
    if (existingId) {
      if (duplicatePolicy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (duplicatePolicy === "overwrite") {
        actions.push({
          kind: "overwrite",
          existingAnnotationId: existingId,
          status,
          instruction,
          replies,
        });
        overwrittenCount += 1;
        continue;
      }
      const renamedInstruction = buildUniqueInstruction(
        instruction,
        targetCut.cutCode,
        localFrameIndex,
        assignee,
        usedKeys,
      );
      const renamedKey = dupKey(targetCut.cutCode, localFrameIndex, assignee, renamedInstruction);
      usedKeys.add(renamedKey);
      actions.push({
        kind: "add",
        cutId: targetCut.cutId,
        targetVersionId: matchedVer.versionId,
        localFrameIndex,
        locationPin: { x: pinX, y: pinY },
        markup,
        assignee,
        status,
        instruction: renamedInstruction,
        replies,
      });
      renamedCount += 1;
      continue;
    }

    usedKeys.add(key);
    actions.push({
      kind: "add",
      cutId: targetCut.cutId,
      targetVersionId: matchedVer.versionId,
      localFrameIndex,
      locationPin: { x: pinX, y: pinY },
      markup,
      assignee,
      status,
      instruction,
      replies,
    });
    addedCount += 1;
  }

  const adjustSuffix = adjustedCount > 0 ? `（安全補正 ${adjustedCount}項目）` : "";
  const summary = `追加 ${addedCount}件 / 上書き ${overwrittenCount}件 / 別名追加 ${renamedCount}件 / スキップ ${skippedCount}件${adjustSuffix}`;

  return {
    actions,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    adjustedCount,
    summary,
    error: null,
  };
}
