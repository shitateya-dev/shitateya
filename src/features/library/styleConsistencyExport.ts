import {
  ASPECT_VERDICT_META,
  type AspectCheckRecord,
  type AspectVerdict,
  type AssetLicenseStatus,
  CONSISTENCY_ASPECT_META,
  CONSISTENCY_ASPECT_ORDER,
  type ConsistencyAspectKey,
  type ConsistencyEvaluationRecord,
  LICENSE_STATUS_META,
  SCENE_CATEGORY_META,
  type SceneConsistencyCategory,
  type SceneStyleTarget,
  type StyleConsistencyDocument,
} from "./styleConsistencyEngine";

export const STYLE_CONSISTENCY_PACK_SCHEMA = "shitateya.styleConsistencyReport.v1";
export const STYLE_CONSISTENCY_UNDO_LIMIT = 50;
export const CSV_UTF8_BOM = "\uFEFF";

const MAX_SHORT_LEN = 120;
const MAX_NOTE_LEN = 500;
const VALID_VERDICTS = new Set<string>(Object.keys(ASPECT_VERDICT_META));
const VALID_LICENSES = new Set<string>(Object.keys(LICENSE_STATUS_META));
const VALID_CATEGORIES = new Set<string>(Object.keys(SCENE_CATEGORY_META));

export type StyleSceneFilterStatus = "all" | "adopted" | "pending" | "has_exceptions";
export type StyleImportDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface ExportedStyleAspectCheck {
  readonly verdict: AspectVerdict;
  readonly note: string;
}

export interface ExportedStyleScene {
  readonly sceneTitle: string;
  readonly subjectName: string;
  readonly episodeCutLabel: string;
  readonly category: SceneConsistencyCategory;
  readonly adoptionStatus: "pending" | "adopted" | "rolled_back";
  readonly adoptionReason: string;
  readonly exceptionCount: number;
  readonly aspectChecks: Record<ConsistencyAspectKey, ExportedStyleAspectCheck>;
}

export interface ExportedEvaluationRecord {
  readonly category: SceneConsistencyCategory;
  readonly sceneTitle: string;
  readonly subjectName: string;
  readonly assetTitle: string;
  readonly licenseStatus: AssetLicenseStatus;
  readonly baselinePrepMinutes: number;
  readonly assistedPrepMinutes: number;
  readonly baselineReworkMinutes: number;
  readonly assistedReworkMinutes: number;
  readonly baselineMissedIssues: number;
  readonly assistedMissedIssues: number;
  readonly baselineFalsePositives: number;
  readonly assistedFalsePositives: number;
  readonly memo: string;
}

export interface StyleConsistencyPackPayload {
  readonly schema: typeof STYLE_CONSISTENCY_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly scenes: readonly ExportedStyleScene[];
  readonly evaluationRecords: readonly ExportedEvaluationRecord[];
}

export interface StyleConsistencyImportResult {
  readonly nextDocument: StyleConsistencyDocument;
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly adjustedCount: number;
  readonly summary: string;
  readonly error: string | null;
}

let importCounter = 0;

function nextInternalKey(prefix: string): string {
  importCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${importCounter.toString(36)}`;
}

export function stripStyleControlChars(input: unknown, maxLen: number): string {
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
  return stripStyleControlChars(input.replace(/\r\n|\r|\n/g, " "), maxLen);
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

function sanitizeNonNegInt(value: unknown, fallback: number): { value: number; adjusted: boolean } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { value: fallback, adjusted: value !== undefined };
  }
  const rounded = Math.max(0, Math.round(value));
  return { value: rounded, adjusted: rounded !== value };
}

export function filterStyleScenes(
  scenes: readonly SceneStyleTarget[],
  query: string,
  status: StyleSceneFilterStatus,
): readonly SceneStyleTarget[] {
  const q = query.trim().toLowerCase();
  return scenes.filter((scene) => {
    if (status === "adopted" && scene.adoptionState.status !== "adopted") return false;
    if (status === "pending" && scene.adoptionState.status === "adopted") return false;
    if (status === "has_exceptions" && scene.cutExceptions.length === 0) return false;
    if (!q) return true;
    const exceptionText = scene.cutExceptions
      .map((ex) => `${ex.fieldLabelJa} ${ex.valueJa} ${ex.reasonJa}`)
      .join(" ");
    const aspectNotes = CONSISTENCY_ASPECT_ORDER.map((k) => scene.aspectChecks[k].note).join(" ");
    const haystack = [
      scene.sceneTitle,
      scene.subjectName,
      scene.episodeCutLabel,
      scene.adoptedVersionReason,
      scene.adoptionState.adoptionReason,
      exceptionText,
      aspectNotes,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

function buildExportScenes(scenes: readonly SceneStyleTarget[]): ExportedStyleScene[] {
  return scenes.map((scene) => ({
    sceneTitle: stripSingleLine(scene.sceneTitle, MAX_SHORT_LEN),
    subjectName: stripSingleLine(scene.subjectName, MAX_SHORT_LEN),
    episodeCutLabel: stripSingleLine(scene.episodeCutLabel, MAX_SHORT_LEN),
    category: scene.category,
    adoptionStatus: scene.adoptionState.status,
    adoptionReason: stripSingleLine(scene.adoptionState.adoptionReason, MAX_NOTE_LEN),
    exceptionCount: scene.cutExceptions.length,
    aspectChecks: {
      face_form: {
        verdict: scene.aspectChecks.face_form.verdict,
        note: stripSingleLine(scene.aspectChecks.face_form.note, MAX_NOTE_LEN),
      },
      costume_package: {
        verdict: scene.aspectChecks.costume_package.verdict,
        note: stripSingleLine(scene.aspectChecks.costume_package.note, MAX_NOTE_LEN),
      },
      color_palette: {
        verdict: scene.aspectChecks.color_palette.verdict,
        note: stripSingleLine(scene.aspectChecks.color_palette.note, MAX_NOTE_LEN),
      },
      background_placement: {
        verdict: scene.aspectChecks.background_placement.verdict,
        note: stripSingleLine(scene.aspectChecks.background_placement.note, MAX_NOTE_LEN),
      },
    },
  }));
}

function buildExportEvaluations(
  records: readonly ConsistencyEvaluationRecord[],
): ExportedEvaluationRecord[] {
  return records.map((rec) => ({
    category: rec.category,
    sceneTitle: stripSingleLine(rec.sceneTitle, MAX_SHORT_LEN),
    subjectName: stripSingleLine(rec.subjectName, MAX_SHORT_LEN),
    assetTitle: stripSingleLine(rec.assetTitle, MAX_SHORT_LEN),
    licenseStatus: rec.licenseStatus,
    baselinePrepMinutes: Math.max(0, Math.round(rec.baselinePrepMinutes)),
    assistedPrepMinutes: Math.max(0, Math.round(rec.assistedPrepMinutes)),
    baselineReworkMinutes: Math.max(0, Math.round(rec.baselineReworkMinutes)),
    assistedReworkMinutes: Math.max(0, Math.round(rec.assistedReworkMinutes)),
    baselineMissedIssues: Math.max(0, Math.round(rec.baselineMissedIssues)),
    assistedMissedIssues: Math.max(0, Math.round(rec.assistedMissedIssues)),
    baselineFalsePositives: Math.max(0, Math.round(rec.baselineFalsePositives)),
    assistedFalsePositives: Math.max(0, Math.round(rec.assistedFalsePositives)),
    memo: stripSingleLine(rec.memo, MAX_NOTE_LEN),
  }));
}

export function exportStyleConsistencyMarkdown(
  doc: StyleConsistencyDocument,
  resolvedScenes: readonly SceneStyleTarget[],
): string {
  const scenes = buildExportScenes(resolvedScenes);
  const evals = buildExportEvaluations(doc.evaluationRecords);
  const adoptedCount = scenes.filter((s) => s.adoptionStatus === "adopted").length;

  const lines: string[] = [
    "# 見本統一・整合性検品レポート",
    "",
    `- 対象場面数: ${scenes.length} 件（採用済み: ${adoptedCount} 件）`,
    `- 評価記録数: ${evals.length} 件`,
    "",
    "## 場面別 4観点チェック・採否",
    "",
    "| 場面 | 対象 | 採否 | 理由 | 例外数 | 顔・造形 | 衣装・外装 | 色調・配色 | 背景・配置 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const sc of scenes) {
    const statusJa =
      sc.adoptionStatus === "adopted"
        ? "採用済み"
        : sc.adoptionStatus === "rolled_back"
          ? "取消済み"
          : "未採用";
    const aspectCols = CONSISTENCY_ASPECT_ORDER.map((key) => {
      const check = sc.aspectChecks[key];
      const vLabel = ASPECT_VERDICT_META[check.verdict].labelJa;
      return escapeMarkdownCell(check.note ? `${vLabel}（${check.note}）` : vLabel);
    }).join(" | ");
    lines.push(
      `| ${escapeMarkdownCell(sc.sceneTitle)} | ${escapeMarkdownCell(sc.subjectName)} | ${statusJa} | ${escapeMarkdownCell(sc.adoptionReason || "—")} | ${sc.exceptionCount} | ${aspectCols} |`,
    );
  }

  if (evals.length > 0) {
    lines.push("");
    lines.push("## 効果測定記録");
    lines.push("");
    lines.push(
      "| 場面 | 対象 | 利用許可 | 準備(通常→支援) | 手直し(通常→支援) | 見落とし | 誤指摘 | メモ |",
    );
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const ev of evals) {
      lines.push(
        `| ${escapeMarkdownCell(ev.sceneTitle)} | ${escapeMarkdownCell(ev.subjectName)} | ${LICENSE_STATUS_META[ev.licenseStatus].labelJa} | ${ev.baselinePrepMinutes}→${ev.assistedPrepMinutes}分 | ${ev.baselineReworkMinutes}→${ev.assistedReworkMinutes}分 | ${ev.baselineMissedIssues}→${ev.assistedMissedIssues}件 | ${ev.baselineFalsePositives}→${ev.assistedFalsePositives}件 | ${escapeMarkdownCell(ev.memo || "—")} |`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

export function exportStyleConsistencyCsv(
  doc: StyleConsistencyDocument,
  resolvedScenes: readonly SceneStyleTarget[],
): string {
  const scenes = buildExportScenes(resolvedScenes);
  const rows: string[] = ["場面,対象,カット表記,採否,採用理由,例外数,観点,判定,確認メモ"];
  for (const sc of scenes) {
    const statusJa =
      sc.adoptionStatus === "adopted"
        ? "採用済み"
        : sc.adoptionStatus === "rolled_back"
          ? "取消済み"
          : "未採用";
    for (const key of CONSISTENCY_ASPECT_ORDER) {
      const check = sc.aspectChecks[key];
      rows.push(
        [
          sc.sceneTitle,
          sc.subjectName,
          sc.episodeCutLabel,
          statusJa,
          sc.adoptionReason,
          String(sc.exceptionCount),
          CONSISTENCY_ASPECT_META[key].labelJa,
          ASPECT_VERDICT_META[check.verdict].labelJa,
          check.note,
        ]
          .map((cell) => escapeCsvCell(cell))
          .join(","),
      );
    }
  }
  // Append evaluation records summary rows if present
  for (const ev of buildExportEvaluations(doc.evaluationRecords)) {
    rows.push(
      [
        ev.sceneTitle,
        ev.subjectName,
        "効果測定",
        LICENSE_STATUS_META[ev.licenseStatus].labelJa,
        ev.memo,
        "0",
        `準備${ev.baselinePrepMinutes}->${ev.assistedPrepMinutes}分`,
        `手直し${ev.baselineReworkMinutes}->${ev.assistedReworkMinutes}分`,
        `見落とし${ev.baselineMissedIssues}->${ev.assistedMissedIssues}/誤指摘${ev.baselineFalsePositives}->${ev.assistedFalsePositives}`,
      ]
        .map((cell) => escapeCsvCell(cell))
        .join(","),
    );
  }
  return `${CSV_UTF8_BOM}${rows.join("\n")}`;
}

export function exportStyleConsistencyJson(
  doc: StyleConsistencyDocument,
  resolvedScenes: readonly SceneStyleTarget[],
): string {
  const payload: StyleConsistencyPackPayload = {
    schema: STYLE_CONSISTENCY_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    scenes: buildExportScenes(resolvedScenes),
    evaluationRecords: buildExportEvaluations(doc.evaluationRecords),
  };
  return JSON.stringify(payload, null, 2);
}

function buildUniqueTitle(base: string, usedLower: Set<string>): string {
  for (let n = 2; n < 1000; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${base.slice(0, Math.max(1, MAX_SHORT_LEN - suffix.length))}${suffix}`;
    if (!usedLower.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${base.slice(0, MAX_SHORT_LEN - 4)} (x)`;
}

export function cloneStyleDocument(doc: StyleConsistencyDocument): StyleConsistencyDocument {
  return JSON.parse(JSON.stringify(doc)) as StyleConsistencyDocument;
}

export function applyStyleConsistencyImport(
  currentDoc: StyleConsistencyDocument,
  rawJson: string,
  duplicatePolicy: StyleImportDuplicatePolicy,
): StyleConsistencyImportResult {
  const fail = (error: string): StyleConsistencyImportResult => ({
    nextDocument: currentDoc,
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
  if (obj.schema !== STYLE_CONSISTENCY_PACK_SCHEMA) {
    return fail("対応していない見本統一共有データ形式です。");
  }

  const nextDoc = cloneStyleDocument(currentDoc);
  const mutableScenes = [...nextDoc.scenes];
  const mutableEvals = [...nextDoc.evaluationRecords];

  const sceneTitleToIdx = new Map<string, number>();
  const usedSceneTitles = new Set<string>();
  mutableScenes.forEach((sc, idx) => {
    const k = sc.sceneTitle.trim().toLowerCase();
    sceneTitleToIdx.set(k, idx);
    usedSceneTitles.add(k);
  });

  const evalKeyToIdx = new Map<string, number>();
  const usedEvalTitles = new Set<string>();
  mutableEvals.forEach((ev, idx) => {
    const k = `${ev.category}|${ev.sceneTitle.trim().toLowerCase()}`;
    evalKeyToIdx.set(k, idx);
    usedEvalTitles.add(ev.sceneTitle.trim().toLowerCase());
  });

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let adjustedCount = 0;
  const nowIso = new Date().toISOString();

  if (Array.isArray(obj.scenes)) {
    for (const item of obj.scenes) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        skippedCount += 1;
        continue;
      }
      const raw = item as Record<string, unknown>;
      const rawTitle = typeof raw.sceneTitle === "string" ? raw.sceneTitle : "";
      const sceneTitle = stripSingleLine(rawTitle, MAX_SHORT_LEN);
      if (rawTitle.trim() !== sceneTitle && rawTitle.length > 0) adjustedCount += 1;
      if (!sceneTitle) {
        skippedCount += 1;
        continue;
      }

      const rawReason = typeof raw.adoptionReason === "string" ? raw.adoptionReason : "";
      const adoptionReason = stripSingleLine(rawReason, MAX_NOTE_LEN);
      if (rawReason.trim() !== adoptionReason && rawReason.length > 0) adjustedCount += 1;

      const rawChecks =
        raw.aspectChecks && typeof raw.aspectChecks === "object" && !Array.isArray(raw.aspectChecks)
          ? (raw.aspectChecks as Record<string, unknown>)
          : {};

      const sanitizeAspect = (key: ConsistencyAspectKey) => {
        const entry =
          rawChecks[key] && typeof rawChecks[key] === "object" && !Array.isArray(rawChecks[key])
            ? (rawChecks[key] as Record<string, unknown>)
            : {};
        let verdict: AspectVerdict = "unreviewed";
        if (typeof entry.verdict === "string" && VALID_VERDICTS.has(entry.verdict)) {
          verdict = entry.verdict as AspectVerdict;
        } else if (entry.verdict !== undefined) {
          adjustedCount += 1;
        }
        const rawNote = typeof entry.note === "string" ? entry.note : "";
        const note = stripSingleLine(rawNote, MAX_NOTE_LEN);
        if (rawNote.trim() !== note && rawNote.length > 0) adjustedCount += 1;
        return { aspect: key, verdict, note, updatedAtIso: nowIso };
      };

      const sanitizedChecks: Record<ConsistencyAspectKey, AspectCheckRecord> = {
        face_form: sanitizeAspect("face_form"),
        costume_package: sanitizeAspect("costume_package"),
        color_palette: sanitizeAspect("color_palette"),
        background_placement: sanitizeAspect("background_placement"),
      };

      const key = sceneTitle.toLowerCase();
      const existingIdx = sceneTitleToIdx.get(key);
      if (existingIdx !== undefined) {
        if (duplicatePolicy === "skip") {
          skippedCount += 1;
          continue;
        }
        if (duplicatePolicy === "overwrite") {
          // Preserve referenceAsset & protectionLevel immutability!
          const prev = mutableScenes[existingIdx];
          mutableScenes[existingIdx] = {
            ...prev,
            aspectChecks: sanitizedChecks,
            adoptionState: {
              ...prev.adoptionState,
              adoptionReason: adoptionReason || prev.adoptionState.adoptionReason,
            },
          };
          overwrittenCount += 1;
          continue;
        }
        // rename: add cloned scene entry with unique title preserving original protection
        const baseTemplate = mutableScenes[existingIdx];
        const uniqueTitle = buildUniqueTitle(sceneTitle, usedSceneTitles);
        const cloned: SceneStyleTarget = {
          ...baseTemplate,
          sceneKey: nextInternalKey("scene_imp"),
          sceneTitle: uniqueTitle,
          aspectChecks: sanitizedChecks,
          adoptionState: {
            status: "pending",
            adoptedCandidateId: null,
            adoptedCandidateName: null,
            adoptedAtIso: null,
            adoptionReason,
            history: [],
          },
        };
        usedSceneTitles.add(uniqueTitle.toLowerCase());
        sceneTitleToIdx.set(uniqueTitle.toLowerCase(), mutableScenes.length);
        mutableScenes.push(cloned);
        renamedCount += 1;
        continue;
      }

      // New scene cloned safely from first template so protected assets remain valid
      const template = mutableScenes[0];
      if (!template) {
        skippedCount += 1;
        continue;
      }
      const category =
        typeof raw.category === "string" && VALID_CATEGORIES.has(raw.category)
          ? (raw.category as SceneConsistencyCategory)
          : template.category;
      if (raw.category !== undefined && !VALID_CATEGORIES.has(String(raw.category))) {
        adjustedCount += 1;
      }
      const added: SceneStyleTarget = {
        ...template,
        sceneKey: nextInternalKey("scene_imp"),
        sceneTitle,
        subjectName: stripSingleLine(raw.subjectName, MAX_SHORT_LEN) || template.subjectName,
        episodeCutLabel:
          stripSingleLine(raw.episodeCutLabel, MAX_SHORT_LEN) || template.episodeCutLabel,
        category,
        aspectChecks: sanitizedChecks,
        adoptionState: {
          status: "pending",
          adoptedCandidateId: null,
          adoptedCandidateName: null,
          adoptedAtIso: null,
          adoptionReason,
          history: [],
        },
      };
      usedSceneTitles.add(key);
      sceneTitleToIdx.set(key, mutableScenes.length);
      mutableScenes.push(added);
      addedCount += 1;
    }
  }

  if (Array.isArray(obj.evaluationRecords)) {
    for (const item of obj.evaluationRecords) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        skippedCount += 1;
        continue;
      }
      const raw = item as Record<string, unknown>;
      const rawTitle = typeof raw.sceneTitle === "string" ? raw.sceneTitle : "";
      const sceneTitle = stripSingleLine(rawTitle, MAX_SHORT_LEN);
      if (!sceneTitle) {
        skippedCount += 1;
        continue;
      }
      let category: SceneConsistencyCategory = "character_flashback";
      if (typeof raw.category === "string" && VALID_CATEGORIES.has(raw.category)) {
        category = raw.category as SceneConsistencyCategory;
      } else if (raw.category !== undefined) {
        adjustedCount += 1;
      }
      let licenseStatus: AssetLicenseStatus = "licensed";
      if (typeof raw.licenseStatus === "string" && VALID_LICENSES.has(raw.licenseStatus)) {
        licenseStatus = raw.licenseStatus as AssetLicenseStatus;
      } else if (raw.licenseStatus !== undefined) {
        adjustedCount += 1;
      }
      const bp = sanitizeNonNegInt(raw.baselinePrepMinutes, 0);
      const ap = sanitizeNonNegInt(raw.assistedPrepMinutes, 0);
      const br = sanitizeNonNegInt(raw.baselineReworkMinutes, 0);
      const ar = sanitizeNonNegInt(raw.assistedReworkMinutes, 0);
      const bm = sanitizeNonNegInt(raw.baselineMissedIssues, 0);
      const am = sanitizeNonNegInt(raw.assistedMissedIssues, 0);
      const bf = sanitizeNonNegInt(raw.baselineFalsePositives, 0);
      const af = sanitizeNonNegInt(raw.assistedFalsePositives, 0);
      for (const s of [bp, ap, br, ar, bm, am, bf, af]) {
        if (s.adjusted) adjustedCount += 1;
      }
      const rawMemo = typeof raw.memo === "string" ? raw.memo : "";
      const memo = stripSingleLine(rawMemo, MAX_NOTE_LEN);
      if (rawMemo.trim() !== memo && rawMemo.length > 0) adjustedCount += 1;

      const evalKey = `${category}|${sceneTitle.toLowerCase()}`;
      const existingIdx = evalKeyToIdx.get(evalKey);
      const recordData: Omit<ConsistencyEvaluationRecord, "recordId" | "recordedAtIso"> = {
        category,
        sceneTitle,
        subjectName: stripSingleLine(raw.subjectName, MAX_SHORT_LEN) || "対象未設定",
        assetTitle: stripSingleLine(raw.assetTitle, MAX_SHORT_LEN) || "基準見本",
        licenseStatus,
        baselinePrepMinutes: bp.value,
        assistedPrepMinutes: ap.value,
        baselineReworkMinutes: br.value,
        assistedReworkMinutes: ar.value,
        baselineMissedIssues: bm.value,
        assistedMissedIssues: am.value,
        baselineFalsePositives: bf.value,
        assistedFalsePositives: af.value,
        memo,
      };
      if (existingIdx !== undefined) {
        if (duplicatePolicy === "skip") {
          skippedCount += 1;
          continue;
        }
        if (duplicatePolicy === "overwrite") {
          const prev = mutableEvals[existingIdx];
          mutableEvals[existingIdx] = {
            ...recordData,
            recordId: prev.recordId,
            recordedAtIso: nowIso,
          };
          overwrittenCount += 1;
          continue;
        }
        const uniqueTitle = buildUniqueTitle(sceneTitle, usedEvalTitles);
        usedEvalTitles.add(uniqueTitle.toLowerCase());
        mutableEvals.push({
          ...recordData,
          sceneTitle: uniqueTitle,
          recordId: nextInternalKey("eval_imp"),
          recordedAtIso: nowIso,
        });
        renamedCount += 1;
        continue;
      }
      usedEvalTitles.add(sceneTitle.toLowerCase());
      evalKeyToIdx.set(evalKey, mutableEvals.length);
      mutableEvals.push({
        ...recordData,
        recordId: nextInternalKey("eval_imp"),
        recordedAtIso: nowIso,
      });
      addedCount += 1;
    }
  }

  const finalDoc: StyleConsistencyDocument = {
    ...nextDoc,
    scenes: mutableScenes,
    evaluationRecords: mutableEvals,
  };
  const adjustSuffix = adjustedCount > 0 ? `（安全補正 ${adjustedCount}項目）` : "";
  const summary = `追加 ${addedCount}件 / 上書き ${overwrittenCount}件 / 別名追加 ${renamedCount}件 / スキップ ${skippedCount}件${adjustSuffix}`;

  return {
    nextDocument: finalDoc,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    adjustedCount,
    summary,
    error: null,
  };
}
