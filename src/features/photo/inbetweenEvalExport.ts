/**
 * 中割り補間・輪郭／隠れ不整合評価スタジオ向けの純粋ドメイン補助層（Issue #884）。
 *
 * - コマ列の状態絞り込み
 * - 評価／手直し操作の専用 Undo/Redo スナップショット生成（上限 50 段）
 * - Markdown / CSV（UTF-8 BOM＋数式注入防御）/ JSON の 3 形式エクスポート（内部識別子非露出）
 * - JSON 共有パックの安全インポート計画（重複 3 方針・範囲/列挙/制御文字サニタイズ・原画/止め保護・破損防御）
 * - 取り込み比較案スナップショットの永続化（破損復旧付き）
 */

import {
  buildInbetweenEvaluationReport,
  INBETWEEN_MOTION_ORDER,
  type InbetweenAnomalyKind,
  type InbetweenCostumeVariant,
  type InbetweenDecisionStatus,
  type InbetweenFrameRole,
  type InbetweenFrameSlot,
  type InbetweenMotionKind,
  type InbetweenProjectState,
  type InbetweenSceneState,
} from "./inbetweenEvalEngine";

export const INBETWEEN_REPORT_FORMAT = "shitateya-inbetween-eval-report" as const;
export const INBETWEEN_REPORT_VERSION = 1 as const;
export const INBETWEEN_MAX_HISTORY = 50;
export const INBETWEEN_SAVED_REPORTS_STORAGE_KEY = "shitateya.inbetweenEval.reports.v1";
export const CSV_UTF8_BOM = "\uFEFF";

export type InbetweenFrameFilterMode = "all" | "anomaly" | "pending" | "adopted" | "rejected";

export type InbetweenImportConflictPolicy = "skip" | "overwrite" | "rename";

export type InbetweenExportFormat = "markdown" | "csv" | "json";

export const INBETWEEN_FRAME_FILTER_OPTIONS: ReadonlyArray<{
  readonly id: InbetweenFrameFilterMode;
  readonly label: string;
}> = [
  { id: "all", label: "すべて" },
  { id: "anomaly", label: "不整合あり" },
  { id: "pending", label: "未判定" },
  { id: "adopted", label: "採用" },
  { id: "rejected", label: "不採用" },
];

export interface InbetweenUndoFrameState {
  readonly frameIndex: number;
  readonly edited: boolean;
  readonly decision: InbetweenDecisionStatus;
  readonly contourCorrection: number;
  readonly occlusionFixed: boolean;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly noteJa: string;
}

export interface InbetweenUndoSnapshot {
  readonly motionKind: InbetweenMotionKind;
  readonly adoptedCostume: InbetweenCostumeVariant;
  readonly frames: readonly InbetweenUndoFrameState[];
}

export interface InbetweenExportFrameEntry {
  readonly frameNumber: number;
  readonly role: InbetweenFrameRole;
  readonly labelJa: string;
  readonly decision: InbetweenDecisionStatus;
  readonly edited: boolean;
  readonly contourCorrection: number;
  readonly occlusionFixed: boolean;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly noteJa: string;
  readonly anomalyKinds: readonly InbetweenAnomalyKind[];
  readonly unresolvedAnomalyCount: number;
}

export interface InbetweenExportSceneEntry {
  readonly motionKind: InbetweenMotionKind;
  readonly titleJa: string;
  readonly adoptedCostume: InbetweenCostumeVariant;
  readonly costumeLabelJa: string;
  readonly bibleVersionLabel: string;
  readonly timing: {
    readonly handDrawnMinutes: number;
    readonly reviewMinutes: number;
    readonly repairMinutes: number;
  };
  readonly frames: readonly InbetweenExportFrameEntry[];
}

export interface InbetweenReportPackV1 {
  readonly format: typeof INBETWEEN_REPORT_FORMAT;
  readonly version: typeof INBETWEEN_REPORT_VERSION;
  readonly titleJa: string;
  readonly scenes: readonly InbetweenExportSceneEntry[];
}

export interface InbetweenSavedReportSnapshot {
  readonly titleJa: string;
  readonly sceneCount: number;
  readonly adoptedCount: number;
  readonly rejectedCount: number;
  readonly editedCount: number;
  readonly unresolvedCount: number;
  readonly savedAtIso: string;
}

export interface InbetweenImportFrameAction {
  readonly motionKind: InbetweenMotionKind;
  readonly frameIndex: number;
  readonly decision: InbetweenDecisionStatus;
  readonly edited: boolean;
  readonly contourCorrection: number;
  readonly occlusionFixed: boolean;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly noteJa: string;
}

export interface InbetweenImportStats {
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly protectedFrames: number;
  readonly sanitizedCount: number;
  readonly invalidFrames: number;
  readonly savedReportAction: "added" | "renamed" | "overwritten" | "skipped";
  readonly savedTitleJa: string;
}

export type InbetweenImportResult =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true;
      readonly pack: InbetweenReportPackV1;
      readonly stats: InbetweenImportStats;
      readonly savedReports: InbetweenSavedReportSnapshot[];
      readonly costumeUpdates: ReadonlyArray<{
        readonly motionKind: InbetweenMotionKind;
        readonly costume: InbetweenCostumeVariant;
      }>;
      readonly timingUpdates: ReadonlyArray<{
        readonly motionKind: InbetweenMotionKind;
        readonly timing: {
          readonly handDrawnMinutes: number;
          readonly reviewMinutes: number;
          readonly repairMinutes: number;
        };
      }>;
      readonly frameActions: readonly InbetweenImportFrameAction[];
    };

const VALID_MOTION_KINDS = new Set<string>(["turnaround", "occlusion", "hold_acting"]);
const VALID_COSTUMES = new Set<string>(["flashback", "present"]);
const VALID_ROLES = new Set<string>(["key", "hold", "inbetween"]);
const VALID_DECISIONS = new Set<string>(["pending", "adopted", "rejected"]);
const VALID_ANOMALY_KINDS = new Set<string>([
  "contour_break",
  "occlusion_error",
  "costume_mismatch",
]);

const ROLE_LABELS_JA: Readonly<Record<InbetweenFrameRole, string>> = {
  key: "原画",
  hold: "止め",
  inbetween: "中割り",
};

const DECISION_LABELS_JA: Readonly<Record<InbetweenDecisionStatus, string>> = {
  pending: "未判定",
  adopted: "採用",
  rejected: "不採用",
};

const ANOMALY_LABELS_JA: Readonly<Record<InbetweenAnomalyKind, string>> = {
  contour_break: "輪郭崩れ",
  occlusion_error: "隠れ誤り",
  costume_mismatch: "衣装不整合",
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

export function hasUnresolvedAnomaly(slot: InbetweenFrameSlot): boolean {
  return slot.candidate?.currentAnomalies.some((a) => !a.resolved) ?? false;
}

export function filterInbetweenFrames(
  frames: readonly InbetweenFrameSlot[],
  mode: InbetweenFrameFilterMode,
): readonly InbetweenFrameSlot[] {
  if (mode === "all") return frames;
  if (mode === "anomaly") {
    return frames.filter((slot) => hasUnresolvedAnomaly(slot));
  }
  return frames.filter((slot) => slot.role === "inbetween" && slot.candidate?.decision === mode);
}

export function captureInbetweenUndoSnapshot(scene: InbetweenSceneState): InbetweenUndoSnapshot {
  const frames: InbetweenUndoFrameState[] = [];
  for (const slot of scene.frames) {
    const c = slot.candidate;
    if (slot.role !== "inbetween" || !c) continue;
    frames.push({
      frameIndex: slot.frameIndex,
      edited: c.edited,
      decision: c.decision,
      contourCorrection: c.manualAdjustment.contourCorrection,
      occlusionFixed: c.manualAdjustment.occlusionFixed,
      offsetX: c.manualAdjustment.offsetX,
      offsetY: c.manualAdjustment.offsetY,
      noteJa: c.manualAdjustment.noteJa,
    });
  }
  return {
    motionKind: scene.motionKind,
    adoptedCostume: scene.costumeBinding.adoptedCostume,
    frames,
  };
}

export function inbetweenUndoSignature(snap: InbetweenUndoSnapshot): string {
  return JSON.stringify(snap);
}

export function pushInbetweenUndoHistory(
  past: readonly InbetweenUndoSnapshot[],
  snapshot: InbetweenUndoSnapshot,
  maxSteps = INBETWEEN_MAX_HISTORY,
): InbetweenUndoSnapshot[] {
  return [...past, snapshot].slice(-Math.max(1, maxSteps));
}

function roundTo(value: number, decimals: number): number {
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
}

function sanitizeNumber(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
  decimals: number,
  bumpSanitized: () => void,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    bumpSanitized();
    return fallback;
  }
  const clamped = Math.max(min, Math.min(max, raw));
  if (clamped !== raw) bumpSanitized();
  return roundTo(clamped, decimals);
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
  const stripped = stripControlChars(raw, false).trim();
  const clipped = stripped.slice(0, maxLen);
  if (clipped !== raw) bumpSanitized();
  return clipped;
}

/** 内部識別子を含まない評価レポートパックを生成 */
export function buildInbetweenReportPack(
  projectState: InbetweenProjectState,
  titleJa = "中割り補間 評価レポート",
): InbetweenReportPackV1 {
  const cleanTitle =
    stripControlChars(titleJa, false).trim().slice(0, 80) || "中割り補間 評価レポート";
  const scenes: InbetweenExportSceneEntry[] = INBETWEEN_MOTION_ORDER.map((kind) => {
    const sc = projectState.scenes[kind];
    return {
      motionKind: kind,
      titleJa: sc.titleJa,
      adoptedCostume: sc.costumeBinding.adoptedCostume,
      costumeLabelJa: sc.costumeBinding.adoptedCostumeLabelJa,
      bibleVersionLabel: sc.costumeBinding.adoptedBibleVersionLabel,
      timing: {
        handDrawnMinutes: sc.timing.handDrawnMinutes,
        reviewMinutes: sc.timing.reviewMinutes,
        repairMinutes: sc.timing.repairMinutes,
      },
      frames: sc.frames.map((slot) => {
        const c = slot.candidate;
        const anomalyKinds = c
          ? Array.from(new Set(c.initialAnomalies.map((a) => a.kind)))
          : ([] as InbetweenAnomalyKind[]);
        const unresolvedCount = c ? c.currentAnomalies.filter((a) => !a.resolved).length : 0;
        return {
          frameNumber: slot.frameNumber,
          role: slot.role,
          labelJa: slot.displayLabelJa,
          decision: c?.decision ?? "pending",
          edited: c?.edited ?? false,
          contourCorrection: roundTo(c?.manualAdjustment.contourCorrection ?? 0, 2),
          occlusionFixed: c?.manualAdjustment.occlusionFixed ?? false,
          offsetX: roundTo(c?.manualAdjustment.offsetX ?? 0, 3),
          offsetY: roundTo(c?.manualAdjustment.offsetY ?? 0, 3),
          noteJa: stripControlChars(c?.manualAdjustment.noteJa ?? "", false).slice(0, 200),
          anomalyKinds,
          unresolvedAnomalyCount: unresolvedCount,
        };
      }),
    };
  });
  return {
    format: INBETWEEN_REPORT_FORMAT,
    version: INBETWEEN_REPORT_VERSION,
    titleJa: cleanTitle,
    scenes,
  };
}

export function exportInbetweenJson(projectState: InbetweenProjectState, titleJa?: string): string {
  return JSON.stringify(buildInbetweenReportPack(projectState, titleJa), null, 2);
}

export function exportInbetweenCsv(projectState: InbetweenProjectState, titleJa?: string): string {
  const pack = buildInbetweenReportPack(projectState, titleJa);
  const header = [
    "評価レポート名",
    "動き種別",
    "採用衣装",
    "設定版",
    "コマ番号",
    "区分",
    "表示ラベル",
    "採否",
    "手直し有無",
    "輪郭補正(%)",
    "隠れ修正",
    "位置X",
    "位置Y",
    "初期不整合",
    "未解消件数",
    "メモ",
  ].map(escapeCsvCell);

  const lines: string[] = [header.join(",")];
  for (const scene of pack.scenes) {
    for (const f of scene.frames) {
      const anomalyText =
        f.anomalyKinds.length > 0
          ? f.anomalyKinds.map((k) => ANOMALY_LABELS_JA[k]).join(" / ")
          : "なし";
      const row = [
        pack.titleJa,
        scene.titleJa,
        scene.costumeLabelJa,
        scene.bibleVersionLabel,
        f.frameNumber,
        ROLE_LABELS_JA[f.role],
        f.labelJa,
        f.role === "inbetween" ? DECISION_LABELS_JA[f.decision] : "保護対象",
        f.role === "inbetween" ? (f.edited ? "あり" : "なし") : "対象外",
        Math.round(f.contourCorrection * 100),
        f.occlusionFixed ? "済" : "未",
        f.offsetX,
        f.offsetY,
        anomalyText,
        f.unresolvedAnomalyCount,
        f.noteJa,
      ].map(escapeCsvCell);
      lines.push(row.join(","));
    }
  }
  return `${CSV_UTF8_BOM}${lines.join("\n")}`;
}

export function exportInbetweenMarkdown(
  projectState: InbetweenProjectState,
  titleJa?: string,
): string {
  const pack = buildInbetweenReportPack(projectState, titleJa);
  const baseReport = buildInbetweenEvaluationReport(projectState);
  const lines: string[] = [
    `# ${pack.titleJa}`,
    "",
    baseReport.formattedMarkdownJa,
    "",
    "## コマ別 検品一覧",
    "",
    "| 動き | コマ | 区分 | 採否 | 輪郭補正 | 隠れ修正 | 未解消 | メモ |",
    "| --- | ---: | --- | --- | ---: | --- | ---: | --- |",
  ];
  for (const scene of pack.scenes) {
    for (const f of scene.frames) {
      const cleanNote = f.noteJa.replace(/\|/g, "\\|") || "-";
      const decision = f.role === "inbetween" ? DECISION_LABELS_JA[f.decision] : "保護";
      lines.push(
        `| ${scene.titleJa} | F${f.frameNumber} | ${ROLE_LABELS_JA[f.role]} | ${decision} | ${Math.round(f.contourCorrection * 100)}% | ${f.occlusionFixed ? "済" : "-"} | ${f.unresolvedAnomalyCount} | ${cleanNote} |`,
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

export function loadSavedInbetweenReports(
  storage: Storage | null = defaultStorage(),
): InbetweenSavedReportSnapshot[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(INBETWEEN_SAVED_REPORTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: InbetweenSavedReportSnapshot[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (typeof obj.titleJa !== "string" || obj.titleJa.trim().length === 0) continue;
      out.push({
        titleJa: stripControlChars(obj.titleJa, false).trim().slice(0, 80),
        sceneCount:
          typeof obj.sceneCount === "number" && Number.isFinite(obj.sceneCount)
            ? Math.max(0, Math.floor(obj.sceneCount))
            : 0,
        adoptedCount:
          typeof obj.adoptedCount === "number" && Number.isFinite(obj.adoptedCount)
            ? Math.max(0, Math.floor(obj.adoptedCount))
            : 0,
        rejectedCount:
          typeof obj.rejectedCount === "number" && Number.isFinite(obj.rejectedCount)
            ? Math.max(0, Math.floor(obj.rejectedCount))
            : 0,
        editedCount:
          typeof obj.editedCount === "number" && Number.isFinite(obj.editedCount)
            ? Math.max(0, Math.floor(obj.editedCount))
            : 0,
        unresolvedCount:
          typeof obj.unresolvedCount === "number" && Number.isFinite(obj.unresolvedCount)
            ? Math.max(0, Math.floor(obj.unresolvedCount))
            : 0,
        savedAtIso: typeof obj.savedAtIso === "string" ? obj.savedAtIso : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveInbetweenReports(
  reports: readonly InbetweenSavedReportSnapshot[],
  storage: Storage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(INBETWEEN_SAVED_REPORTS_STORAGE_KEY, JSON.stringify(reports));
  } catch {
    // 容量超過時はメモリ状態を維持する
  }
}

function summarizePackSnapshot(
  pack: InbetweenReportPackV1,
  titleJa: string,
): InbetweenSavedReportSnapshot {
  let adoptedCount = 0;
  let rejectedCount = 0;
  let editedCount = 0;
  let unresolvedCount = 0;
  for (const sc of pack.scenes) {
    for (const f of sc.frames) {
      if (f.role === "inbetween") {
        if (f.decision === "adopted") adoptedCount += 1;
        if (f.decision === "rejected") rejectedCount += 1;
        if (f.edited) editedCount += 1;
      }
      unresolvedCount += f.unresolvedAnomalyCount;
    }
  }
  return {
    titleJa,
    sceneCount: pack.scenes.length,
    adoptedCount,
    rejectedCount,
    editedCount,
    unresolvedCount,
    savedAtIso: new Date().toISOString().slice(0, 16).replace("T", " "),
  };
}

function buildUniqueTitle(baseTitle: string, existingTitles: ReadonlySet<string>): string {
  let n = 2;
  while (existingTitles.has(`${baseTitle}（別名 ${n}）`)) {
    n += 1;
  }
  return `${baseTitle}（別名 ${n}）`;
}

/** 共有 JSON パックを検証・サニタイズし、重複 3 方針と原画/止め不変保護に従って取込計画を作成 */
export function planInbetweenReportImport(
  rawJson: string,
  currentProjectState: InbetweenProjectState,
  existingSavedReports: readonly InbetweenSavedReportSnapshot[],
  policy: InbetweenImportConflictPolicy,
): InbetweenImportResult {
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
    return { ok: false, error: "評価レポートパックの形式が正しくありません。" };
  }

  const root = parsed as Record<string, unknown>;
  if (root.format !== INBETWEEN_REPORT_FORMAT || root.version !== INBETWEEN_REPORT_VERSION) {
    return {
      ok: false,
      error: "未対応の形式です（shitateya-inbetween-eval-report v1 が必要です）。",
    };
  }
  if (!Array.isArray(root.scenes) || root.scenes.length === 0) {
    return { ok: false, error: "取り込み対象の評価シーンが含まれていません。" };
  }

  let sanitizedCount = 0;
  let invalidFrames = 0;
  let protectedFrames = 0;
  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  const bumpSanitized = () => {
    sanitizedCount += 1;
  };

  const baseTitle = sanitizeText(root.titleJa, "取込レポート", 80, bumpSanitized) || "取込レポート";

  const sanitizedScenes: InbetweenExportSceneEntry[] = [];
  const costumeUpdates: Array<{
    motionKind: InbetweenMotionKind;
    costume: InbetweenCostumeVariant;
  }> = [];
  const timingUpdates: Array<{
    motionKind: InbetweenMotionKind;
    timing: {
      handDrawnMinutes: number;
      reviewMinutes: number;
      repairMinutes: number;
    };
  }> = [];
  const frameActions: InbetweenImportFrameAction[] = [];

  for (const rawScene of root.scenes) {
    if (!rawScene || typeof rawScene !== "object" || Array.isArray(rawScene)) continue;
    const sObj = rawScene as Record<string, unknown>;
    if (typeof sObj.motionKind !== "string" || !VALID_MOTION_KINDS.has(sObj.motionKind)) {
      continue;
    }
    const motionKind = sObj.motionKind as InbetweenMotionKind;
    const currentScene = currentProjectState.scenes[motionKind];
    let adoptedCostume = currentScene.costumeBinding.adoptedCostume;
    if (typeof sObj.adoptedCostume === "string" && VALID_COSTUMES.has(sObj.adoptedCostume)) {
      adoptedCostume = sObj.adoptedCostume as InbetweenCostumeVariant;
    } else if (sObj.adoptedCostume !== undefined) {
      bumpSanitized();
    }

    const tObj =
      sObj.timing && typeof sObj.timing === "object" && !Array.isArray(sObj.timing)
        ? (sObj.timing as Record<string, unknown>)
        : {};
    const timing = {
      handDrawnMinutes: sanitizeNumber(
        tObj.handDrawnMinutes,
        currentScene.timing.handDrawnMinutes,
        1,
        1200,
        1,
        bumpSanitized,
      ),
      reviewMinutes: sanitizeNumber(
        tObj.reviewMinutes,
        currentScene.timing.reviewMinutes,
        0,
        1200,
        1,
        bumpSanitized,
      ),
      repairMinutes: sanitizeNumber(
        tObj.repairMinutes,
        currentScene.timing.repairMinutes,
        0,
        1200,
        1,
        bumpSanitized,
      ),
    };

    const rawFrames = Array.isArray(sObj.frames) ? sObj.frames : [];
    const sanitizedFrames: InbetweenExportFrameEntry[] = [];

    for (const rawFrame of rawFrames) {
      if (!rawFrame || typeof rawFrame !== "object" || Array.isArray(rawFrame)) {
        invalidFrames += 1;
        continue;
      }
      const fObj = rawFrame as Record<string, unknown>;
      const frameNumber =
        typeof fObj.frameNumber === "number" && Number.isFinite(fObj.frameNumber)
          ? Math.floor(fObj.frameNumber)
          : -1;
      const targetSlot = currentScene.frames.find((slot) => slot.frameNumber === frameNumber);
      if (!targetSlot) {
        invalidFrames += 1;
        continue;
      }

      let decision: InbetweenDecisionStatus = "pending";
      if (typeof fObj.decision === "string" && VALID_DECISIONS.has(fObj.decision)) {
        decision = fObj.decision as InbetweenDecisionStatus;
      } else if (fObj.decision !== undefined) {
        bumpSanitized();
      }

      const role: InbetweenFrameRole =
        typeof fObj.role === "string" && VALID_ROLES.has(fObj.role)
          ? (fObj.role as InbetweenFrameRole)
          : targetSlot.role;

      const contourCorrection = sanitizeNumber(fObj.contourCorrection, 0, 0, 1, 2, bumpSanitized);
      const offsetX = sanitizeNumber(fObj.offsetX, 0, -0.08, 0.08, 3, bumpSanitized);
      const offsetY = sanitizeNumber(fObj.offsetY, 0, -0.08, 0.08, 3, bumpSanitized);
      let occlusionFixed = false;
      if (typeof fObj.occlusionFixed === "boolean") {
        occlusionFixed = fObj.occlusionFixed;
      } else if (fObj.occlusionFixed !== undefined) {
        bumpSanitized();
      }
      let edited = contourCorrection > 0 || occlusionFixed || offsetX !== 0 || offsetY !== 0;
      if (typeof fObj.edited === "boolean") {
        edited = fObj.edited;
      } else if (fObj.edited !== undefined) {
        bumpSanitized();
      }
      const noteJa = sanitizeText(fObj.noteJa, "", 200, bumpSanitized);
      const anomalyKinds = Array.isArray(fObj.anomalyKinds)
        ? fObj.anomalyKinds.filter(
            (k): k is InbetweenAnomalyKind => typeof k === "string" && VALID_ANOMALY_KINDS.has(k),
          )
        : [];
      const unresolvedAnomalyCount =
        typeof fObj.unresolvedAnomalyCount === "number" &&
        Number.isFinite(fObj.unresolvedAnomalyCount)
          ? Math.max(0, Math.floor(fObj.unresolvedAnomalyCount))
          : 0;

      sanitizedFrames.push({
        frameNumber,
        role: targetSlot.role, // 実際の区分を優先して保護
        labelJa: sanitizeText(fObj.labelJa, targetSlot.displayLabelJa, 40, bumpSanitized),
        decision,
        edited,
        contourCorrection,
        occlusionFixed,
        offsetX,
        offsetY,
        noteJa,
        anomalyKinds,
        unresolvedAnomalyCount,
      });

      // 原画・止めコマは不変保護ガード（上書き指定でも絶対変更しない）
      if (targetSlot.role === "key" || targetSlot.role === "hold") {
        if (edited || decision !== "pending" || role === "inbetween") {
          protectedFrames += 1;
        }
        continue;
      }

      const currCandidate = targetSlot.candidate;
      if (!currCandidate) continue;
      const hasExistingWork = currCandidate.edited || currCandidate.decision !== "pending";

      if (policy === "rename") {
        // 別名追加時は既存コマの状態を保護し、比較案スナップショットとして別名保存する
        skipped += 1;
        continue;
      }

      if (policy === "skip" && hasExistingWork) {
        skipped += 1;
        continue;
      }

      if (policy === "overwrite" && hasExistingWork) {
        overwritten += 1;
      } else {
        added += 1;
      }

      frameActions.push({
        motionKind,
        frameIndex: targetSlot.frameIndex,
        decision,
        edited,
        contourCorrection,
        occlusionFixed,
        offsetX,
        offsetY,
        noteJa,
      });
    }

    sanitizedScenes.push({
      motionKind,
      titleJa: sanitizeText(sObj.titleJa, currentScene.titleJa, 60, bumpSanitized),
      adoptedCostume,
      costumeLabelJa: sanitizeText(
        sObj.costumeLabelJa,
        currentScene.costumeBinding.adoptedCostumeLabelJa,
        40,
        bumpSanitized,
      ),
      bibleVersionLabel: sanitizeText(
        sObj.bibleVersionLabel,
        currentScene.costumeBinding.adoptedBibleVersionLabel,
        60,
        bumpSanitized,
      ),
      timing,
      frames: sanitizedFrames,
    });

    if (policy === "overwrite") {
      if (adoptedCostume !== currentScene.costumeBinding.adoptedCostume) {
        costumeUpdates.push({ motionKind, costume: adoptedCostume });
      }
      timingUpdates.push({ motionKind, timing });
    }
  }

  if (sanitizedScenes.length === 0) {
    return { ok: false, error: "有効な評価シーンが見つかりませんでした。" };
  }

  const sanitizedPack: InbetweenReportPackV1 = {
    format: INBETWEEN_REPORT_FORMAT,
    version: INBETWEEN_REPORT_VERSION,
    titleJa: baseTitle,
    scenes: sanitizedScenes,
  };

  const existingTitles = new Set(existingSavedReports.map((r) => r.titleJa));
  const duplicateIndex = existingSavedReports.findIndex((r) => r.titleJa === baseTitle);
  const nextSaved = [...existingSavedReports];
  let savedReportAction: InbetweenImportStats["savedReportAction"] = "added";
  let savedTitleJa = baseTitle;

  if (duplicateIndex >= 0) {
    if (policy === "skip") {
      savedReportAction = "skipped";
    } else if (policy === "overwrite") {
      nextSaved[duplicateIndex] = summarizePackSnapshot(sanitizedPack, baseTitle);
      savedReportAction = "overwritten";
    } else {
      savedTitleJa = buildUniqueTitle(baseTitle, existingTitles);
      nextSaved.unshift(summarizePackSnapshot(sanitizedPack, savedTitleJa));
      savedReportAction = "renamed";
    }
  } else {
    nextSaved.unshift(summarizePackSnapshot(sanitizedPack, baseTitle));
    savedReportAction = "added";
  }

  return {
    ok: true,
    pack: sanitizedPack,
    stats: {
      added,
      overwritten,
      skipped,
      protectedFrames,
      sanitizedCount,
      invalidFrames,
      savedReportAction,
      savedTitleJa,
    },
    savedReports: nextSaved,
    costumeUpdates,
    timingUpdates,
    frameActions,
  };
}

export function formatInbetweenImportSummary(stats: InbetweenImportStats): string {
  const parts = [
    `適用 ${stats.added}件`,
    `上書き ${stats.overwritten}件`,
    `スキップ ${stats.skipped}件`,
  ];
  if (stats.protectedFrames > 0) {
    parts.push(`不変保護 ${stats.protectedFrames}件`);
  }
  if (stats.sanitizedCount > 0) {
    parts.push(`補正 ${stats.sanitizedCount}件`);
  }
  if (stats.invalidFrames > 0) {
    parts.push(`無効 ${stats.invalidFrames}件`);
  }
  const actionLabel =
    stats.savedReportAction === "renamed"
      ? `別名保存「${stats.savedTitleJa}」`
      : stats.savedReportAction === "overwritten"
        ? `比較案更新「${stats.savedTitleJa}」`
        : stats.savedReportAction === "skipped"
          ? "比較案維持"
          : `比較案追加「${stats.savedTitleJa}」`;
  return `取り込み完了（${actionLabel}）: ${parts.join("・")}`;
}
