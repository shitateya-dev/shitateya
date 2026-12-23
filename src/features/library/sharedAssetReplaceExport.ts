import type {
  AssetReplaceHistoryEntry,
  AssetVersionRecord,
  BibleSampleImpactItem,
  DiscoveredAssetUsage,
  OutputCombinationRow,
  SharedAssetReplaceStoreDoc,
} from "./sharedAssetReplaceEngine";

export const SHARED_ASSET_REPLACE_PACK_SCHEMA = "shitateya.sharedAssetReplaceReport.v1" as const;
export const SHARED_ASSET_REPLACE_HISTORY_LIMIT = 50;
export const CSV_UTF8_BOM = "\uFEFF";

export type UsageFilterStatus = "all" | "pinned" | "unpinned" | "bible_impact";
export type ReplaceDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface ReplaceDocUndoEntry {
  readonly doc: SharedAssetReplaceStoreDoc;
  readonly label: string;
}

export interface ReplaceDocUndoStack {
  readonly past: readonly ReplaceDocUndoEntry[];
  readonly future: readonly ReplaceDocUndoEntry[];
}

export function createEmptyReplaceUndoStack(): ReplaceDocUndoStack {
  return { past: [], future: [] };
}

export function pushReplaceUndoSnapshot(
  stack: ReplaceDocUndoStack,
  previousDoc: SharedAssetReplaceStoreDoc,
  label: string,
  limit = SHARED_ASSET_REPLACE_HISTORY_LIMIT,
): ReplaceDocUndoStack {
  const safeLimit = Math.max(1, Math.round(limit));
  const snapshot: ReplaceDocUndoEntry = {
    doc: structuredClone(previousDoc),
    label: sanitizePlainText(label, 80) || "差し替え操作",
  };
  const nextPast = [...stack.past, snapshot];
  return {
    past: nextPast.length > safeLimit ? nextPast.slice(nextPast.length - safeLimit) : nextPast,
    future: [],
  };
}

export function undoReplaceDoc(
  stack: ReplaceDocUndoStack,
  currentDoc: SharedAssetReplaceStoreDoc,
): {
  nextStack: ReplaceDocUndoStack;
  nextDoc: SharedAssetReplaceStoreDoc;
  label: string;
} | null {
  if (stack.past.length === 0) return null;
  const target = stack.past[stack.past.length - 1];
  const currentSnap: ReplaceDocUndoEntry = {
    doc: structuredClone(currentDoc),
    label: target.label,
  };
  return {
    nextStack: {
      past: stack.past.slice(0, -1),
      future: [currentSnap, ...stack.future].slice(0, SHARED_ASSET_REPLACE_HISTORY_LIMIT),
    },
    nextDoc: structuredClone(target.doc),
    label: target.label,
  };
}

export function redoReplaceDoc(
  stack: ReplaceDocUndoStack,
  currentDoc: SharedAssetReplaceStoreDoc,
): {
  nextStack: ReplaceDocUndoStack;
  nextDoc: SharedAssetReplaceStoreDoc;
  label: string;
} | null {
  if (stack.future.length === 0) return null;
  const target = stack.future[0];
  const currentSnap: ReplaceDocUndoEntry = {
    doc: structuredClone(currentDoc),
    label: target.label,
  };
  return {
    nextStack: {
      past: [...stack.past, currentSnap].slice(-SHARED_ASSET_REPLACE_HISTORY_LIMIT),
      future: stack.future.slice(1),
    },
    nextDoc: structuredClone(target.doc),
    label: target.label,
  };
}

function stripControlChars(raw: string): string {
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

export function sanitizePlainText(raw: unknown, maxLength = 160): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).replace(/\s+/g, " ").trim().slice(0, maxLength);
}

/**
 * Strips directory paths / drive letters / file:// URLs so absolute local paths
 * never leak into reports, CSVs, or shared JSON packs.
 */
export function toSafeFileLabel(rawPath: string): string {
  const cleaned = sanitizePlainText(rawPath, 240).replace(/^file:\/\//i, "");
  if (!cleaned) return "名称未設定";
  const normalized = cleaned.replace(/\\/g, "/");
  const base = normalized.split("/").filter(Boolean).pop() ?? "";
  return base || "名称未設定";
}

function sanitizeMaybePath(raw: string): string {
  const cleaned = sanitizePlainText(raw, 240);
  if (/^file:\/\//i.test(cleaned) || /^[a-zA-Z]:[\\/]/.test(cleaned) || cleaned.startsWith("/")) {
    return toSafeFileLabel(cleaned);
  }
  return cleaned;
}

/**
 * RFC4180 CSV cell escaping with formula-injection neutralization
 * (`=`, `+`, `-`, `@`, `\t`, `\r`).
 */
export function escapeCsvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function escapeMdCell(value: unknown): string {
  return sanitizePlainText(String(value ?? ""), 240).replace(/\|/g, "\\|");
}

export function filterAssetUsages(
  usages: readonly DiscoveredAssetUsage[],
  options: {
    query: string;
    status: UsageFilterStatus;
    hasBibleImpact: boolean;
  },
): readonly DiscoveredAssetUsage[] {
  const q = sanitizePlainText(options.query, 80).toLowerCase();
  return usages.filter((u) => {
    if (options.status === "pinned" && !u.pinned) return false;
    if (options.status === "unpinned" && u.pinned) return false;
    if (options.status === "bible_impact" && !options.hasBibleImpact) return false;
    if (!q) return true;
    const scopeText = u.scope === "compound" ? "まとめた場面の中" : "タイムライン直下";
    const haystack = [
      u.displayLabel,
      u.episodeLabel,
      u.sceneLabel,
      u.adoptedVersionLabel,
      u.updatedReason,
      scopeText,
      toSafeFileLabel(u.sourcePath),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function filterAssetHistory(
  history: readonly AssetReplaceHistoryEntry[],
  options: {
    query: string;
    status: UsageFilterStatus;
    pinnedUsageLabels: ReadonlySet<string>;
    hasBibleImpact: boolean;
  },
): readonly AssetReplaceHistoryEntry[] {
  const q = sanitizePlainText(options.query, 80).toLowerCase();
  return history.filter((h) => {
    if (options.status === "pinned") {
      if (!h.affectedUsageLabels.some((lbl) => options.pinnedUsageLabels.has(lbl))) {
        return false;
      }
    } else if (options.status === "unpinned") {
      if (
        h.affectedUsageLabels.length > 0 &&
        h.affectedUsageLabels.every((lbl) => options.pinnedUsageLabels.has(lbl))
      ) {
        return false;
      }
    } else if (options.status === "bible_impact" && !options.hasBibleImpact) {
      return false;
    }
    if (!q) return true;
    const haystack = [
      h.targetVersionLabel,
      h.reason,
      h.reverted ? "戻し済み" : "適用済み",
      ...h.affectedUsageLabels,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export interface ReplaceReportInput {
  readonly assetTitle: string;
  readonly versions: readonly AssetVersionRecord[];
  readonly usages: readonly DiscoveredAssetUsage[];
  readonly combination: readonly OutputCombinationRow[];
  readonly history: readonly AssetReplaceHistoryEntry[];
  readonly bibleImpacts: readonly BibleSampleImpactItem[];
}

export interface ExportedReplaceVersion {
  readonly label: string;
  readonly fileName: string;
  readonly changeReason: string;
}

export interface ExportedReplaceUsage {
  readonly scene: string;
  readonly episode: string;
  readonly location: string;
  readonly version: string;
  readonly pinned: boolean;
  readonly fileName: string;
  readonly reason: string;
}

export interface ExportedReplaceHistory {
  readonly targetVersion: string;
  readonly reason: string;
  readonly scenes: readonly string[];
  readonly status: "適用済み" | "戻し済み";
}

export interface ExportedBibleImpact {
  readonly title: string;
  readonly currentVersion: string;
  readonly role: string;
  readonly adoptions: readonly {
    readonly scope: string;
    readonly version: string;
    readonly status: string;
    readonly protected: boolean;
  }[];
}

export function buildReplaceReportPayload(input: ReplaceReportInput) {
  const safeAssetTitle = sanitizePlainText(input.assetTitle, 80) || "共有素材";
  const versions: ExportedReplaceVersion[] = input.versions.map((v) => ({
    label: sanitizePlainText(v.label, 24),
    fileName: toSafeFileLabel(v.displayName || v.sourcePath),
    changeReason: sanitizeMaybePath(v.changeReason),
  }));
  const usages: ExportedReplaceUsage[] = input.usages.map((u) => ({
    scene: sanitizePlainText(u.displayLabel, 120),
    episode: sanitizePlainText(u.episodeLabel, 48),
    location: u.scope === "compound" ? "まとめた場面の中" : "タイムライン直下",
    version: sanitizePlainText(u.adoptedVersionLabel, 24),
    pinned: Boolean(u.pinned),
    fileName: toSafeFileLabel(u.sourcePath),
    reason: sanitizeMaybePath(u.updatedReason),
  }));
  const combination = input.combination.map((row) => ({
    scene: sanitizePlainText(row.displayLabel, 120),
    episode: sanitizePlainText(row.episodeLabel, 48),
    version: sanitizePlainText(row.versionLabel, 24),
    fileName: toSafeFileLabel(row.sourcePath),
    pinned: Boolean(row.pinned),
  }));
  const history: ExportedReplaceHistory[] = input.history.map((h) => ({
    targetVersion: sanitizePlainText(h.targetVersionLabel, 24),
    reason: sanitizeMaybePath(h.reason),
    scenes: h.affectedUsageLabels.map((lbl) => sanitizePlainText(lbl, 120)),
    status: h.reverted ? "戻し済み" : "適用済み",
  }));
  const bibleImpacts: ExportedBibleImpact[] = input.bibleImpacts.map((imp) => ({
    title: sanitizePlainText(imp.entryTitle, 100),
    currentVersion: sanitizePlainText(imp.currentVersionLabel, 24),
    role: sanitizePlainText(imp.sampleRoleLabel, 48),
    adoptions: imp.adoptions.map((a) => ({
      scope: sanitizePlainText(a.scopeTitle, 80),
      version: sanitizePlainText(a.adoptedVersionLabel, 24),
      status: sanitizePlainText(a.statusLabel, 48),
      protected: Boolean(a.approved || a.pinned),
    })),
  }));

  return {
    schema: SHARED_ASSET_REPLACE_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    assetTitle: safeAssetTitle,
    versions,
    usages,
    combination,
    history,
    bibleImpacts,
  };
}

/**
 * Exports clean Markdown report with zero internal IDs or local absolute paths.
 */
export function exportSharedAssetReplaceMarkdown(input: ReplaceReportInput): string {
  const payload = buildReplaceReportPayload(input);
  const lines: string[] = [
    `# 共有素材差し替え影響表: ${payload.assetTitle}`,
    "",
    `- 登録版数: ${payload.versions.length} 件`,
    `- 使用箇所: ${payload.usages.length} か所`,
    `- 更新履歴: ${payload.history.length} 件`,
    `- 参照設定資料: ${payload.bibleImpacts.length} 件`,
    "",
    "## 使用箇所と出力組み合わせ",
    "",
    "| 場面 | 話数 | 配置 | 採用版 | 保護 | ファイル名 | 理由 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  if (payload.usages.length === 0) {
    lines.push("| 使用箇所なし | - | - | - | - | - | - |");
  } else {
    for (const u of payload.usages) {
      lines.push(
        `| ${escapeMdCell(u.scene)} | ${escapeMdCell(u.episode)} | ${escapeMdCell(u.location)} | ${escapeMdCell(u.version)} | ${u.pinned ? "固定" : "未固定"} | ${escapeMdCell(u.fileName)} | ${escapeMdCell(u.reason)} |`,
      );
    }
  }

  lines.push(
    "",
    "## 更新履歴",
    "",
    "| 更新先版 | 状態 | 対象場面 | 理由 |",
    "| --- | --- | --- | --- |",
  );
  if (payload.history.length === 0) {
    lines.push("| 履歴なし | - | - | - |");
  } else {
    for (const h of payload.history) {
      lines.push(
        `| ${escapeMdCell(h.targetVersion)} | ${escapeMdCell(h.status)} | ${escapeMdCell(h.scenes.join("、"))} | ${escapeMdCell(h.reason)} |`,
      );
    }
  }

  lines.push("", "## 設定資料への影響", "");
  if (payload.bibleImpacts.length === 0) {
    lines.push("- 参照中の設定資料はありません。");
  } else {
    for (const imp of payload.bibleImpacts) {
      lines.push(`- ${imp.title}（${imp.currentVersion}・${imp.role}）`);
    }
  }
  return lines.join("\n");
}

/**
 * Exports UTF-8 BOM RFC4180 CSV with formula-injection defense,
 * zero internal IDs, and zero local absolute paths.
 */
export function exportSharedAssetReplaceCsv(input: ReplaceReportInput): string {
  const payload = buildReplaceReportPayload(input);
  const rows: string[][] = [
    ["種別", "場面・対象", "話数", "配置", "版", "保護状態", "ファイル名", "理由・備考"],
  ];
  for (const u of payload.usages) {
    rows.push([
      "使用箇所",
      u.scene,
      u.episode,
      u.location,
      u.version,
      u.pinned ? "固定" : "未固定",
      u.fileName,
      u.reason,
    ]);
  }
  for (const h of payload.history) {
    rows.push([
      "更新履歴",
      h.scenes.join(" / "),
      "-",
      "-",
      h.targetVersion,
      h.status,
      "-",
      h.reason,
    ]);
  }
  for (const imp of payload.bibleImpacts) {
    rows.push([
      "設定影響",
      imp.title,
      "-",
      imp.role,
      imp.currentVersion,
      imp.adoptions.some((a) => a.protected) ? "保護あり" : "通常",
      "-",
      imp.adoptions.map((a) => `${a.scope}(${a.version})`).join(" / "),
    ]);
  }
  return `${CSV_UTF8_BOM}${rows.map((r) => r.map((cell) => escapeCsvCell(cell)).join(",")).join("\r\n")}`;
}

/**
 * Exports JSON sharing pack with zero internal IDs or absolute local paths.
 */
export function exportSharedAssetReplaceJson(input: ReplaceReportInput): string {
  return JSON.stringify(buildReplaceReportPayload(input), null, 2);
}

export interface ImportedReplacePlanResult {
  readonly ok: boolean;
  readonly message: string;
  readonly appliedPins: number;
  readonly skippedCount: number;
  readonly renamedCount: number;
  readonly nextDoc: SharedAssetReplaceStoreDoc;
  readonly plannedAnnotations: readonly string[];
}

/**
 * Safely imports a shared asset replacement report JSON pack with duplicate
 * policy handling (`skip` / `overwrite` / `rename`), sanitization, and
 * malformed-input defense while strictly preserving pinned usage protections.
 */
export function importSharedAssetReplacePlan(
  currentDoc: SharedAssetReplaceStoreDoc,
  projectId: string,
  usages: readonly DiscoveredAssetUsage[],
  rawText: string,
  policy: ReplaceDuplicatePolicy,
): ImportedReplacePlanResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      message: "読み込む JSON テキストが空です。",
      appliedPins: 0,
      skippedCount: 0,
      renamedCount: 0,
      nextDoc: currentDoc,
      plannedAnnotations: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      message: "JSON の形式が壊れているため読み込めませんでした。既存データは保持しています。",
      appliedPins: 0,
      skippedCount: 0,
      renamedCount: 0,
      nextDoc: currentDoc,
      plannedAnnotations: [],
    };
  }

  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      message: "共有データの構造が正しくないため読み込めませんでした。",
      appliedPins: 0,
      skippedCount: 0,
      renamedCount: 0,
      nextDoc: currentDoc,
      plannedAnnotations: [],
    };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== SHARED_ASSET_REPLACE_PACK_SCHEMA || !Array.isArray(obj.usages)) {
    return {
      ok: false,
      message: "差し替え影響共有パックの形式と一致しないため読み込みを中止しました。",
      appliedPins: 0,
      skippedCount: 0,
      renamedCount: 0,
      nextDoc: currentDoc,
      plannedAnnotations: [],
    };
  }

  const existingProj = currentDoc.projects[projectId] ?? {
    versionsByAsset: {},
    bindingsByUsage: {},
    history: [],
  };
  const nextBindings = { ...existingProj.bindingsByUsage };
  const usageByLabel = new Map(usages.map((u) => [u.displayLabel.trim(), u]));
  const plannedAnnotations: string[] = [];
  let appliedPins = 0;
  let skippedCount = 0;
  let renamedCount = 0;

  for (const rawUsage of obj.usages.slice(0, 200)) {
    if (!rawUsage || typeof rawUsage !== "object") {
      skippedCount += 1;
      continue;
    }
    const item = rawUsage as Record<string, unknown>;
    const sceneLabel = sanitizePlainText(item.scene, 120);
    if (!sceneLabel) {
      skippedCount += 1;
      continue;
    }
    const reason = sanitizeMaybePath(typeof item.reason === "string" ? item.reason : "");
    const wantPinned = typeof item.pinned === "boolean" ? item.pinned : false;
    const matched = usageByLabel.get(sceneLabel);

    if (!matched) {
      if (policy === "rename") {
        plannedAnnotations.push(`${sceneLabel}（別名候補）`);
        renamedCount += 1;
      } else {
        skippedCount += 1;
      }
      continue;
    }

    const currentBinding = nextBindings[matched.usageKey];
    const hasConflict = Boolean(currentBinding);

    if (hasConflict && policy === "skip") {
      skippedCount += 1;
      continue;
    }

    if (hasConflict && policy === "rename") {
      plannedAnnotations.push(`${sceneLabel}（比較メモ）`);
      renamedCount += 1;
      continue;
    }

    // Never auto-unpin an already pinned usage via import (protection invariant)
    const nextPinned = matched.pinned || Boolean(currentBinding?.pinned) || wantPinned;
    nextBindings[matched.usageKey] = {
      adoptedVersionId: currentBinding?.adoptedVersionId ?? matched.adoptedVersionId,
      pinned: nextPinned,
      updatedAtIso: new Date().toISOString(),
      updatedReason: reason || currentBinding?.updatedReason || "共有計画から取り込み",
    };
    appliedPins += 1;
  }

  const nextDoc: SharedAssetReplaceStoreDoc = {
    version: 1,
    projects: {
      ...currentDoc.projects,
      [projectId]: {
        ...existingProj,
        bindingsByUsage: nextBindings,
      },
    },
  };

  return {
    ok: true,
    message: `読み込み完了: 反映 ${appliedPins}件・別名候補 ${renamedCount}件・スキップ ${skippedCount}件`,
    appliedPins,
    skippedCount,
    renamedCount,
    nextDoc,
    plannedAnnotations,
  };
}
