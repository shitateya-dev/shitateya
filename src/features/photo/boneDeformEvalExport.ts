import {
  BONE_METHOD_META,
  type BoneDeformProjectState,
  type BoneSavedPose,
  buildBoneEvaluationReport,
  clampJointAngles,
  type JointAngles,
} from "./boneDeformEvalEngine";

export const BONE_EVAL_FAVORITES_STORAGE_KEY = "shitateya.photo.boneDeformFavorites.v1";
export const BONE_EVAL_SHARE_SCHEMA = "shitateya.bone-deform-eval-pack";
export const BONE_EVAL_SHARE_VERSION = 1;
export const BONE_EVAL_HISTORY_LIMIT = 50;

export const BONE_POSE_NAME_MAX_LEN = 40;
export const BONE_POSE_NOTE_MAX_LEN = 160;
export const BONE_SLEEVE_CORRECTION_MIN = 0;
export const BONE_SLEEVE_CORRECTION_MAX = 1;

export type BoneEvalShareFormat = "markdown" | "csv" | "json";
export type BoneEvalImportPolicy = "skip" | "overwrite" | "rename";

export interface BoneEvalStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface BoneEvalComparisonSnapshot {
  readonly liveAngles: JointAngles;
  readonly sceneIndex: number;
  readonly sceneElbowDeg: number;
  readonly sceneSleeveCorrection: number;
}

export interface BoneEvalAbPair {
  readonly slotA: BoneEvalComparisonSnapshot | null;
  readonly slotB: BoneEvalComparisonSnapshot | null;
  readonly activeSlot: "A" | "B";
}

export interface BoneEvalHistorySnapshot {
  readonly liveAngles: JointAngles;
  readonly sceneIndex: number;
  readonly sceneAngles: JointAngles;
  readonly sceneSleeveCorrection: number;
  readonly sceneLocalNoteJa: string;
}

export interface BoneEvalHistoryStack {
  readonly past: readonly BoneEvalHistorySnapshot[];
  readonly future: readonly BoneEvalHistorySnapshot[];
}

export interface BoneEvalSharePosePayload {
  readonly nameJa: string;
  readonly noteJa: string;
  readonly angles: JointAngles;
  readonly favorite: boolean;
}

export interface BoneEvalShareScenePayload {
  readonly titleJa: string;
  readonly appliedPoseNameJa: string | null;
  readonly angles: JointAngles;
  readonly sleeveCorrection: number;
  readonly independentlyModified: boolean;
}

export interface BoneEvalSharePayload {
  readonly schema: typeof BONE_EVAL_SHARE_SCHEMA;
  readonly version: typeof BONE_EVAL_SHARE_VERSION;
  readonly exportedAt: string;
  readonly modelNameJa: string;
  readonly metrics: readonly {
    readonly methodLabelJa: string;
    readonly verdictLabelJa: string;
    readonly totalMinutes: number;
    readonly timeReductionPercent: number;
    readonly remainingDefectCount: number;
  }[];
  readonly invariants: {
    readonly baseArtworkMatchPercent: number;
    readonly savedPosesMatchPercent: number;
    readonly baseCostumeMatchPercent: number;
  };
  readonly poses: readonly BoneEvalSharePosePayload[];
  readonly scenes: readonly BoneEvalShareScenePayload[];
}

export interface BoneEvalImportedPoseRecord {
  readonly nameJa: string;
  readonly noteJa: string;
  readonly angles: JointAngles;
  readonly favorite: boolean;
}

export interface BoneEvalImportedSceneRecord {
  readonly titleJa: string;
  readonly angles: JointAngles;
  readonly sleeveCorrection: number;
}

export interface BoneEvalImportResult {
  readonly ok: boolean;
  readonly posesToAdd: readonly BoneEvalImportedPoseRecord[];
  readonly scenesNormalized: readonly BoneEvalImportedSceneRecord[];
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly protectedLockedCount: number;
  readonly sanitizedCount: number;
  readonly error: string | null;
}

export function normalizeFavoriteScope(projectId?: string | null): string {
  return projectId && projectId.trim().length > 0 ? projectId.trim() : "__default__";
}

function resolveStorage(storage?: BoneEvalStorageLike | null): BoneEvalStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return null;
}

/**
 * Strips ASCII control characters and collapses whitespace.
 */
export function sanitizeBoneEvalText(raw: string, maxLen: number): string {
  const withoutControls = Array.from(raw)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("");
  return withoutControls.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

/**
 * Strips any absolute filesystem path hints to guarantee zero local-path leaks.
 */
function stripAbsolutePathHints(raw: string): string {
  return raw
    .replace(/\/Users\/[^\s,"'|]+/g, "[保存先]")
    .replace(/\/home\/[^\s,"'|]+/g, "[保存先]")
    .replace(/[A-Za-z]:\\[^\s,"'|]+/g, "[保存先]");
}

export function clampSleeveCorrection(raw: unknown): {
  readonly value: number;
  readonly clamped: boolean;
} {
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(num)) return { value: 0, clamped: true };
  // Accept rounded 0..1 ratios cleanly
  const clamped = Math.max(BONE_SLEEVE_CORRECTION_MIN, Math.min(BONE_SLEEVE_CORRECTION_MAX, num));
  const rounded = Math.round(clamped * 100) / 100;
  return { value: rounded, clamped: rounded !== num };
}

function clampSingleAngle(
  raw: unknown,
  min: number,
  max: number,
  fallback: number,
): { readonly value: number; readonly clamped: boolean } {
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(num)) return { value: fallback, clamped: true };
  const rounded = Math.round(num);
  const clamped = Math.max(min, Math.min(max, rounded));
  return { value: clamped, clamped: clamped !== num };
}

function sanitizeImportedAngles(raw: unknown): {
  readonly angles: JointAngles;
  readonly clamped: boolean;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { angles: { shoulderDeg: -20, elbowDeg: -35, wristDeg: 0 }, clamped: true };
  }
  const rec = raw as Record<string, unknown>;
  const s = clampSingleAngle(rec.shoulderDeg, -115, 35, -20);
  const e = clampSingleAngle(rec.elbowDeg, -135, 10, -35);
  const w = clampSingleAngle(rec.wristDeg, -60, 45, 0);
  return {
    angles: clampJointAngles({ shoulderDeg: s.value, elbowDeg: e.value, wristDeg: w.value }),
    clamped: s.clamped || e.clamped || w.clamped,
  };
}

export function loadFavoritePoseNamesByProject(
  storage?: BoneEvalStorageLike | null,
): Record<string, string[]> {
  const target = resolveStorage(storage);
  if (!target) return {};
  try {
    const raw = target.getItem(BONE_EVAL_FAVORITES_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [scope, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const clean = Array.from(
        new Set(
          list
            .filter((item): item is string => typeof item === "string")
            .map((item) => sanitizeBoneEvalText(item, BONE_POSE_NAME_MAX_LEN))
            .filter(Boolean),
        ),
      );
      if (clean.length > 0) out[scope] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveFavoritePoseNamesByProject(
  map: Readonly<Record<string, readonly string[]>>,
  storage?: BoneEvalStorageLike | null,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(BONE_EVAL_FAVORITES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors gracefully.
  }
}

export function toggleFavoritePoseName(
  currentList: readonly string[],
  poseNameJa: string,
): string[] {
  const clean = sanitizeBoneEvalText(poseNameJa, BONE_POSE_NAME_MAX_LEN);
  if (!clean) return [...currentList];
  const exists = currentList.some((name) => name.toLowerCase() === clean.toLowerCase());
  if (exists) {
    return currentList.filter((name) => name.toLowerCase() !== clean.toLowerCase());
  }
  return [clean, ...currentList];
}

export function filterAndSortSavedPoses(
  poses: readonly BoneSavedPose[],
  favoriteNames: readonly string[],
  query = "",
): BoneSavedPose[] {
  const favSet = new Set(favoriteNames.map((n) => n.trim().toLowerCase()));
  const needle = query.trim().toLowerCase();
  const filtered = poses.filter((pose) => {
    if (!needle) return true;
    const hay =
      `${pose.nameJa} ${pose.noteJa} ${pose.angles.shoulderDeg} ${pose.angles.elbowDeg} ${pose.angles.wristDeg}`.toLowerCase();
    return hay.includes(needle);
  });
  return filtered
    .map((pose, idx) => ({
      pose,
      idx,
      fav: favSet.has(pose.nameJa.trim().toLowerCase()),
    }))
    .sort((a, b) => {
      if (a.fav !== b.fav) return a.fav ? -1 : 1;
      return a.idx - b.idx;
    })
    .map((item) => item.pose);
}

export function createEmptyAbPair(): BoneEvalAbPair {
  return { slotA: null, slotB: null, activeSlot: "A" };
}

export function captureComparisonSnapshot(
  projectState: BoneDeformProjectState,
): BoneEvalComparisonSnapshot {
  const scene = projectState.scenes[projectState.activeSceneIndex] ?? projectState.scenes[0];
  return {
    liveAngles: { ...projectState.liveAngles },
    sceneIndex: projectState.activeSceneIndex,
    sceneElbowDeg: scene ? scene.angles.elbowDeg : projectState.liveAngles.elbowDeg,
    sceneSleeveCorrection: scene ? scene.sleeveCorrection : 0,
  };
}

export function countAbDifferences(
  a: BoneEvalComparisonSnapshot | null,
  b: BoneEvalComparisonSnapshot | null,
): number {
  if (!a || !b) return 0;
  let diffs = 0;
  if (a.liveAngles.shoulderDeg !== b.liveAngles.shoulderDeg) diffs += 1;
  if (a.liveAngles.elbowDeg !== b.liveAngles.elbowDeg) diffs += 1;
  if (a.liveAngles.wristDeg !== b.liveAngles.wristDeg) diffs += 1;
  if (a.sceneElbowDeg !== b.sceneElbowDeg) diffs += 1;
  if (Math.round(a.sceneSleeveCorrection * 100) !== Math.round(b.sceneSleeveCorrection * 100)) {
    diffs += 1;
  }
  return diffs;
}

export function createEmptyBoneHistory(): BoneEvalHistoryStack {
  return { past: [], future: [] };
}

export function captureBoneHistorySnapshot(
  projectState: BoneDeformProjectState,
): BoneEvalHistorySnapshot {
  const scene = projectState.scenes[projectState.activeSceneIndex] ?? projectState.scenes[0];
  return {
    liveAngles: { ...projectState.liveAngles },
    sceneIndex: projectState.activeSceneIndex,
    sceneAngles: scene ? { ...scene.angles } : { ...projectState.liveAngles },
    sceneSleeveCorrection: scene ? scene.sleeveCorrection : 0,
    sceneLocalNoteJa: scene ? scene.localNoteJa : "",
  };
}

export function pushBoneHistory(
  stack: BoneEvalHistoryStack,
  snapshot: BoneEvalHistorySnapshot,
  limit = BONE_EVAL_HISTORY_LIMIT,
): BoneEvalHistoryStack {
  const nextPast = [...stack.past, snapshot];
  const trimmed = nextPast.length > limit ? nextPast.slice(nextPast.length - limit) : nextPast;
  return {
    past: trimmed,
    future: [],
  };
}

export function undoBoneHistory(
  stack: BoneEvalHistoryStack,
  current: BoneEvalHistorySnapshot,
): { readonly stack: BoneEvalHistoryStack; readonly snapshot: BoneEvalHistorySnapshot | null } {
  if (stack.past.length === 0) return { stack, snapshot: null };
  const prev = stack.past[stack.past.length - 1];
  return {
    stack: {
      past: stack.past.slice(0, stack.past.length - 1),
      future: [current, ...stack.future].slice(0, BONE_EVAL_HISTORY_LIMIT),
    },
    snapshot: prev,
  };
}

export function redoBoneHistory(
  stack: BoneEvalHistoryStack,
  current: BoneEvalHistorySnapshot,
): { readonly stack: BoneEvalHistoryStack; readonly snapshot: BoneEvalHistorySnapshot | null } {
  if (stack.future.length === 0) return { stack, snapshot: null };
  const next = stack.future[0];
  return {
    stack: {
      past: [...stack.past, current].slice(-BONE_EVAL_HISTORY_LIMIT),
      future: stack.future.slice(1),
    },
    snapshot: next,
  };
}

function escapeMarkdownCell(raw: string): string {
  return stripAbsolutePathHints(raw).replace(/\|/g, "｜").replace(/\r?\n/g, " ");
}

function escapeCsvCell(raw: string | number | boolean): string {
  let str = stripAbsolutePathHints(String(raw));
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportBoneEvalMarkdown(
  projectState: BoneDeformProjectState,
  favoriteNames: readonly string[],
): string {
  const report = buildBoneEvaluationReport(projectState);
  const favSet = new Set(favoriteNames.map((n) => n.trim().toLowerCase()));
  const lines: string[] = [
    "# 切り絵ボーン・重み付きメッシュ変形 評価レポート",
    "",
    `- 対象モデル: ${escapeMarkdownCell(projectState.baseArtwork.modelNameJa)}`,
    `- 不変保護: 元絵 ${report.invariants.baseArtworkMatchPercent}% / 採用姿勢 ${report.invariants.savedPosesMatchPercent}% / 元衣装 ${report.invariants.baseCostumeMatchPercent}%`,
    "",
    "## 3 方式比較サマリ",
    "",
    "| 方式 | 採否判定 | 合計時間 | 削減率 | 残る崩れ |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const row of report.methods) {
    lines.push(
      `| ${escapeMarkdownCell(row.labelJa)} | ${escapeMarkdownCell(row.verdictLabelJa)} | ${row.totalMinutes}分 | ${row.timeReductionPercent >= 0 ? "+" : ""}${row.timeReductionPercent}% | ${row.remainingDefectCount}件 |`,
    );
  }
  lines.push("", "## 採用済み姿勢一覧", "");
  if (projectState.savedPoses.length === 0) {
    lines.push("（採用済み姿勢はまだありません）");
  } else {
    lines.push("| ★ | 姿勢名 | 肩 | ひじ | 手首 | メモ |", "| --- | --- | --- | --- | --- | --- |");
    for (const pose of projectState.savedPoses) {
      const isFav = favSet.has(pose.nameJa.trim().toLowerCase());
      lines.push(
        `| ${isFav ? "★" : ""} | ${escapeMarkdownCell(pose.nameJa)} | ${pose.angles.shoulderDeg}° | ${pose.angles.elbowDeg}° | ${pose.angles.wristDeg}° | ${escapeMarkdownCell(pose.noteJa)} |`,
      );
    }
  }
  lines.push("", "## 場面別の独立修正", "");
  lines.push(
    "| 場面 | 適用姿勢 | ひじ角度 | 袖補正 | 独立修正 |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const scene of projectState.scenes) {
    lines.push(
      `| ${escapeMarkdownCell(scene.titleJa)} | ${escapeMarkdownCell(scene.appliedPoseNameJa ?? "未適用")} | ${scene.angles.elbowDeg}° | ${Math.round(scene.sleeveCorrection * 100)}% | ${scene.independentlyModified ? "あり" : "なし"} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function exportBoneEvalCsv(
  projectState: BoneDeformProjectState,
  favoriteNames: readonly string[],
): string {
  const report = buildBoneEvaluationReport(projectState);
  const favSet = new Set(favoriteNames.map((n) => n.trim().toLowerCase()));
  const header = [
    "区分",
    "名称",
    "お気に入り・状態",
    "肩角度",
    "ひじ角度",
    "手首角度",
    "袖補正(%)",
    "合計時間(分)",
    "残る崩れ(件)",
    "メモ・判定",
  ]
    .map(escapeCsvCell)
    .join(",");

  const lines: string[] = [header];
  for (const row of report.methods) {
    lines.push(
      [
        "方式評価",
        BONE_METHOD_META[row.method].labelJa,
        row.verdictLabelJa,
        "",
        "",
        "",
        "",
        row.totalMinutes,
        row.remainingDefectCount,
        `${row.reasonJa}`,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const pose of projectState.savedPoses) {
    const isFav = favSet.has(pose.nameJa.trim().toLowerCase());
    lines.push(
      [
        "採用姿勢",
        pose.nameJa,
        isFav ? "★お気に入り" : "通常",
        pose.angles.shoulderDeg,
        pose.angles.elbowDeg,
        pose.angles.wristDeg,
        "",
        "",
        "",
        pose.noteJa,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const scene of projectState.scenes) {
    lines.push(
      [
        "場面独立修正",
        scene.titleJa,
        scene.independentlyModified ? "独立修正あり" : "基準",
        scene.angles.shoulderDeg,
        scene.angles.elbowDeg,
        scene.angles.wristDeg,
        Math.round(scene.sleeveCorrection * 100),
        "",
        "",
        scene.appliedPoseNameJa ?? "未適用",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function exportBoneEvalJson(
  projectState: BoneDeformProjectState,
  favoriteNames: readonly string[],
  options?: { readonly nowIso?: string },
): string {
  const report = buildBoneEvaluationReport(projectState);
  const favSet = new Set(favoriteNames.map((n) => n.trim().toLowerCase()));
  const payload: BoneEvalSharePayload = {
    schema: BONE_EVAL_SHARE_SCHEMA,
    version: BONE_EVAL_SHARE_VERSION,
    exportedAt: options?.nowIso ?? new Date().toISOString(),
    modelNameJa: stripAbsolutePathHints(projectState.baseArtwork.modelNameJa),
    metrics: report.methods.map((row) => ({
      methodLabelJa: row.labelJa,
      verdictLabelJa: row.verdictLabelJa,
      totalMinutes: row.totalMinutes,
      timeReductionPercent: row.timeReductionPercent,
      remainingDefectCount: row.remainingDefectCount,
    })),
    invariants: {
      baseArtworkMatchPercent: report.invariants.baseArtworkMatchPercent,
      savedPosesMatchPercent: report.invariants.savedPosesMatchPercent,
      baseCostumeMatchPercent: report.invariants.baseCostumeMatchPercent,
    },
    poses: projectState.savedPoses.map((pose) => ({
      nameJa: stripAbsolutePathHints(pose.nameJa),
      noteJa: stripAbsolutePathHints(pose.noteJa),
      angles: { ...pose.angles },
      favorite: favSet.has(pose.nameJa.trim().toLowerCase()),
    })),
    scenes: projectState.scenes.map((scene) => ({
      titleJa: stripAbsolutePathHints(scene.titleJa),
      appliedPoseNameJa: scene.appliedPoseNameJa
        ? stripAbsolutePathHints(scene.appliedPoseNameJa)
        : null,
      angles: { ...scene.angles },
      sleeveCorrection: Math.round(scene.sleeveCorrection * 100) / 100,
      independentlyModified: scene.independentlyModified,
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function exportBoneEvalByFormat(
  format: BoneEvalShareFormat,
  projectState: BoneDeformProjectState,
  favoriteNames: readonly string[],
  options?: { readonly nowIso?: string },
): string {
  if (format === "markdown") return exportBoneEvalMarkdown(projectState, favoriteNames);
  if (format === "csv") return exportBoneEvalCsv(projectState, favoriteNames);
  return exportBoneEvalJson(projectState, favoriteNames, options);
}

function makeUniquePoseName(base: string, usedLower: ReadonlySet<string>): string {
  const clean = sanitizeBoneEvalText(base, BONE_POSE_NAME_MAX_LEN - 4) || "取込姿勢";
  let n = 2;
  let candidate = `${clean} (${n})`;
  while (usedLower.has(candidate.toLowerCase())) {
    n += 1;
    candidate = `${clean} (${n})`;
  }
  return candidate.slice(0, BONE_POSE_NAME_MAX_LEN);
}

/**
 * Safely parses & validates shared JSON evaluation packs while protecting
 * existing locked adopted poses, clamping joint angles & scene sleeve corrections,
 * and stripping control characters / absolute paths.
 */
export function parseBoneEvalImportJson(
  existingPoses: readonly BoneSavedPose[],
  rawJson: string,
  policy: BoneEvalImportPolicy,
): BoneEvalImportResult {
  const fail = (error: string): BoneEvalImportResult => ({
    ok: false,
    posesToAdd: [],
    scenesNormalized: [],
    addedCount: 0,
    overwrittenCount: 0,
    renamedCount: 0,
    skippedCount: 0,
    protectedLockedCount: 0,
    sanitizedCount: 0,
    error,
  });

  if (!rawJson.trim()) {
    return fail("読み込む共有 JSON を入力するかファイルを選択してください。");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fail("共有 JSON の形式が正しくないため読み込めませんでした。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("共有データの構造が正しくないため読み込めませんでした。");
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.schema !== BONE_EVAL_SHARE_SCHEMA || !Array.isArray(rec.poses)) {
    return fail("対応していない共有データ形式です（poses 一覧が見つかりません）。");
  }

  const existingByName = new Map(existingPoses.map((p) => [p.nameJa.trim().toLowerCase(), p]));
  const usedLower = new Set(existingPoses.map((p) => p.nameJa.trim().toLowerCase()));
  const posesToAdd: BoneEvalImportedPoseRecord[] = [];
  const scenesNormalized: BoneEvalImportedSceneRecord[] = [];

  let addedCount = 0;
  const overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let protectedLockedCount = 0;
  let sanitizedCount = 0;

  for (const item of rec.poses) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      skippedCount += 1;
      continue;
    }
    const entry = item as Record<string, unknown>;
    const rawName = typeof entry.nameJa === "string" ? entry.nameJa : "";
    const nameClean = sanitizeBoneEvalText(stripAbsolutePathHints(rawName), BONE_POSE_NAME_MAX_LEN);
    if (!nameClean) {
      skippedCount += 1;
      continue;
    }
    if (nameClean !== rawName.trim()) sanitizedCount += 1;

    const rawNote = typeof entry.noteJa === "string" ? entry.noteJa : "";
    const noteClean = sanitizeBoneEvalText(stripAbsolutePathHints(rawNote), BONE_POSE_NOTE_MAX_LEN);
    if (noteClean !== rawNote.trim()) sanitizedCount += 1;

    const { angles, clamped } = sanitizeImportedAngles(entry.angles);
    if (clamped) sanitizedCount += 1;

    const key = nameClean.toLowerCase();
    const existing = existingByName.get(key);
    if (existing) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        // Locked adopted poses are immutable in BoneDeformEvalEngine — protect them!
        if (existing.locked) {
          protectedLockedCount += 1;
          skippedCount += 1;
          continue;
        }
        // Fallback safety (all saved poses are locked in v1, so keep non-destructive)
        protectedLockedCount += 1;
        skippedCount += 1;
        continue;
      }
      const renamed = makeUniquePoseName(nameClean, usedLower);
      usedLower.add(renamed.toLowerCase());
      posesToAdd.push({
        nameJa: renamed,
        noteJa: noteClean,
        angles,
        favorite: Boolean(entry.favorite),
      });
      renamedCount += 1;
      continue;
    }

    usedLower.add(key);
    posesToAdd.push({
      nameJa: nameClean,
      noteJa: noteClean,
      angles,
      favorite: Boolean(entry.favorite),
    });
    addedCount += 1;
  }

  if (Array.isArray(rec.scenes)) {
    for (const sItem of rec.scenes) {
      if (!sItem || typeof sItem !== "object" || Array.isArray(sItem)) continue;
      const sRec = sItem as Record<string, unknown>;
      const rawTitle = typeof sRec.titleJa === "string" ? sRec.titleJa : "";
      const titleClean = sanitizeBoneEvalText(
        stripAbsolutePathHints(rawTitle),
        BONE_POSE_NAME_MAX_LEN,
      );
      if (!titleClean) continue;
      if (titleClean !== rawTitle.trim()) sanitizedCount += 1;
      const { angles, clamped } = sanitizeImportedAngles(sRec.angles);
      if (clamped) sanitizedCount += 1;
      const sleeve = clampSleeveCorrection(sRec.sleeveCorrection);
      if (sleeve.clamped) sanitizedCount += 1;
      scenesNormalized.push({
        titleJa: titleClean,
        angles,
        sleeveCorrection: sleeve.value,
      });
    }
  }

  return {
    ok: true,
    posesToAdd,
    scenesNormalized,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    protectedLockedCount,
    sanitizedCount,
    error: null,
  };
}

const FORBIDDEN_BONE_LEAK_PATTERNS: readonly RegExp[] = [
  /\bposeId\b/,
  /\bsceneId\b/,
  /\bcostumeId\b/,
  /\bbaselineDigest\b/,
  /\bdigest\b/,
  /\bpose_/,
  /\bscene_/,
  /\bproj_/,
  /\/Users\//,
  /\/home\//,
  /[A-Za-z]:\\/,
];

export function detectBoneEvalLeak(text: string): string[] {
  const hits: string[] = [];
  for (const pat of FORBIDDEN_BONE_LEAK_PATTERNS) {
    if (pat.test(text)) hits.push(pat.source);
  }
  return hits;
}
