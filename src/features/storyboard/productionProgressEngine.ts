import {
  CUT_VERSION_STATUS_LABELS,
  type CutReviewAnnotation,
  type CutReviewAnnotationStatus,
  type CutVersionStatus,
  resolveActiveCutVersion,
} from "./cutReviewEngine";
import type { StoryboardCut } from "./storyboardEngine";

export const UNASSIGNED_ASSIGNEE_LABEL = "担当者未設定";

export type PreDeliveryRiskCode =
  "rough_board" | "open_annotations" | "missing_dialogue" | "missing_audio" | "changes_requested";

export interface PreDeliveryRiskItem {
  readonly code: PreDeliveryRiskCode;
  readonly label: string;
  readonly severity: "high" | "medium";
}

export const PRE_DELIVERY_RISK_META: Record<
  PreDeliveryRiskCode,
  { readonly label: string; readonly severity: "high" | "medium" }
> = {
  rough_board: { label: "仮絵残存", severity: "medium" },
  open_annotations: { label: "未解決の修正指示あり", severity: "high" },
  missing_dialogue: { label: "セリフ未入力", severity: "medium" },
  missing_audio: { label: "音声未紐づけ", severity: "medium" },
  changes_requested: { label: "差し戻し中", severity: "high" },
};

export type ProgressCutFilterMode =
  "all" | "has_risk" | "approved" | "in_review" | "changes_requested" | "draft" | "rough_board";

export const PROGRESS_CUT_FILTER_LABELS: Record<ProgressCutFilterMode, string> = {
  all: "すべて",
  has_risk: "リスクあり",
  approved: "採用済み",
  in_review: "確認中",
  changes_requested: "差し戻し",
  draft: "作業中",
  rough_board: "仮絵残存",
};

export const STATUS_BREAKDOWN_ORDER: readonly CutVersionStatus[] = [
  "approved",
  "in_review",
  "changes_requested",
  "draft",
];

export interface AssigneeWorkloadSummary {
  readonly assignee: string;
  readonly isUnassigned: boolean;
  readonly openCount: number;
  readonly inProgressCount: number;
  readonly needsAttentionCount: number;
  readonly totalUnresolved: number;
}

export interface CutProgressRow {
  /** Internal navigation target only — never rendered or exported. */
  readonly cutId: string;
  readonly screeningOrder: number;
  readonly cutCode: string;
  readonly title: string;
  readonly location: string;
  readonly durationMs: number;
  readonly durationSeconds: number;
  readonly durationFrames: number;
  readonly status: CutVersionStatus;
  readonly statusLabel: string;
  readonly activeVersionLabel: string;
  readonly isFinalMedia: boolean;
  readonly finalMediaLabel: string;
  readonly openAnnotationCount: number;
  readonly dialogue: string;
  readonly hasDialogue: boolean;
  readonly audioLabel: string;
  readonly hasAudio: boolean;
  readonly risks: readonly PreDeliveryRiskItem[];
}

export type TargetDurationStatus = "unset" | "match" | "over" | "under";

export interface TargetDurationComparison {
  readonly status: TargetDurationStatus;
  readonly targetDurationMs: number | null;
  readonly targetDurationSeconds: number | null;
  readonly diffMs: number | null;
  readonly diffSeconds: number | null;
  readonly achievementPercent: number | null;
  readonly summaryText: string;
}

export interface ProductionProgressReport {
  readonly fps: number;
  readonly totalCuts: number;
  readonly approvedCount: number;
  readonly approvalRatePercent: number;
  readonly finalizedCount: number;
  readonly finalizedRatePercent: number;
  readonly totalDurationMs: number;
  readonly totalDurationSeconds: number;
  readonly totalDurationFrames: number;
  readonly targetComparison: TargetDurationComparison;
  readonly statusCounts: Readonly<Record<CutVersionStatus, number>>;
  readonly unresolvedAnnotationCount: number;
  readonly annotationStatusCounts: Readonly<{
    open: number;
    in_progress: number;
    needs_attention: number;
    resolved: number;
  }>;
  readonly riskCutCount: number;
  readonly riskKindCounts: Readonly<Record<PreDeliveryRiskCode, number>>;
  readonly assigneeWorkloads: readonly AssigneeWorkloadSummary[];
  readonly rows: readonly CutProgressRow[];
}

function sanitizeFps(fps: number): number {
  return Number.isFinite(fps) && fps > 0 ? fps : 30;
}

function roundToOneDecimal(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

function computePercent(part: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(part)) return 0;
  const clamped = Math.max(0, Math.min(total, part));
  return roundToOneDecimal((clamped / total) * 100);
}

export function isUnresolvedAnnotationStatus(status: CutReviewAnnotationStatus): boolean {
  return status === "open" || status === "in_progress" || status === "needs_attention";
}

export function parseTargetDurationSeconds(
  rawInput: string | number | null | undefined,
): number | null {
  if (rawInput === null || rawInput === undefined) return null;
  if (typeof rawInput === "number") {
    if (!Number.isFinite(rawInput) || rawInput <= 0) return null;
    return roundToOneDecimal(Math.min(rawInput, 86_400));
  }
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return roundToOneDecimal(Math.min(parsed, 86_400));
}

export function resolveCutProgressStatus(cut: StoryboardCut): CutVersionStatus {
  const activeVersion = resolveActiveCutVersion(cut);
  if (activeVersion) {
    if (cut.approvedVersionId && cut.approvedVersionId === activeVersion.versionId) {
      return "approved";
    }
    return activeVersion.status;
  }
  return cut.approvedVersionId ? "approved" : "draft";
}

function evaluateTargetComparison(
  totalDurationMs: number,
  targetDurationSecondsInput: number | null,
): TargetDurationComparison {
  const validTargetSeconds = parseTargetDurationSeconds(targetDurationSecondsInput);
  if (validTargetSeconds === null) {
    return {
      status: "unset",
      targetDurationMs: null,
      targetDurationSeconds: null,
      diffMs: null,
      diffSeconds: null,
      achievementPercent: null,
      summaryText: "目標尺未設定",
    };
  }

  const targetDurationMs = Math.round(validTargetSeconds * 1000);
  const diffMs = totalDurationMs - targetDurationMs;
  const diffSeconds = roundToOneDecimal(diffMs / 1000);
  const achievementPercent = roundToOneDecimal((totalDurationMs / targetDurationMs) * 100);

  if (Math.abs(diffMs) < 50) {
    return {
      status: "match",
      targetDurationMs,
      targetDurationSeconds: validTargetSeconds,
      diffMs: 0,
      diffSeconds: 0,
      achievementPercent: 100,
      summaryText: `目標 ${validTargetSeconds.toFixed(1)}秒 と一致`,
    };
  }

  if (diffMs > 0) {
    return {
      status: "over",
      targetDurationMs,
      targetDurationSeconds: validTargetSeconds,
      diffMs,
      diffSeconds,
      achievementPercent,
      summaryText: `目標比 +${diffSeconds.toFixed(1)}秒 超過`,
    };
  }

  return {
    status: "under",
    targetDurationMs,
    targetDurationSeconds: validTargetSeconds,
    diffMs,
    diffSeconds,
    achievementPercent,
    summaryText: `目標比 ${diffSeconds.toFixed(1)}秒 不足`,
  };
}

export function computeProductionProgressReport(params: {
  cuts: readonly StoryboardCut[];
  annotations: readonly CutReviewAnnotation[];
  fps?: number;
  targetDurationSeconds?: number | string | null;
}): ProductionProgressReport {
  const safeFps = sanitizeFps(params.fps ?? 30);
  const cuts = params.cuts;
  const annotations = params.annotations;
  const validCutIds = new Set(cuts.map((cut) => cut.cutId));

  const statusCounts: Record<CutVersionStatus, number> = {
    approved: 0,
    in_review: 0,
    changes_requested: 0,
    draft: 0,
  };

  const riskKindCounts: Record<PreDeliveryRiskCode, number> = {
    rough_board: 0,
    open_annotations: 0,
    missing_dialogue: 0,
    missing_audio: 0,
    changes_requested: 0,
  };

  const unresolvedCountByCutId = new Map<string, number>();
  const annotationStatusCounts = {
    open: 0,
    in_progress: 0,
    needs_attention: 0,
    resolved: 0,
  };

  const assigneeMap = new Map<
    string,
    {
      assignee: string;
      isUnassigned: boolean;
      openCount: number;
      inProgressCount: number;
      needsAttentionCount: number;
      totalUnresolved: number;
    }
  >();

  for (const ann of annotations) {
    // Only aggregate annotations linked to existing cuts when cuts exist;
    // ignore orphaned annotations if their target cut was deleted.
    if (!validCutIds.has(ann.cutId)) continue;

    if (ann.status === "resolved") {
      annotationStatusCounts.resolved += 1;
      continue;
    }

    if (ann.status === "open") annotationStatusCounts.open += 1;
    else if (ann.status === "in_progress") annotationStatusCounts.in_progress += 1;
    else if (ann.status === "needs_attention") annotationStatusCounts.needs_attention += 1;

    unresolvedCountByCutId.set(ann.cutId, (unresolvedCountByCutId.get(ann.cutId) ?? 0) + 1);

    const rawAssignee = ann.assignee.trim();
    const isUnassigned = rawAssignee.length === 0 || rawAssignee === "未割当";
    const label = isUnassigned ? UNASSIGNED_ASSIGNEE_LABEL : rawAssignee;
    const existing = assigneeMap.get(label) ?? {
      assignee: label,
      isUnassigned,
      openCount: 0,
      inProgressCount: 0,
      needsAttentionCount: 0,
      totalUnresolved: 0,
    };

    if (ann.status === "open") existing.openCount += 1;
    else if (ann.status === "in_progress") existing.inProgressCount += 1;
    else if (ann.status === "needs_attention") existing.needsAttentionCount += 1;
    existing.totalUnresolved += 1;

    assigneeMap.set(label, existing);
  }

  let totalDurationMs = 0;
  let finalizedCount = 0;
  let riskCutCount = 0;

  const rows: CutProgressRow[] = cuts.map((cut, index) => {
    const durationMs =
      Number.isFinite(cut.durationMs) && cut.durationMs > 0 ? Math.round(cut.durationMs) : 0;
    totalDurationMs += durationMs;

    const status = resolveCutProgressStatus(cut);
    statusCounts[status] += 1;

    const activeVersion = resolveActiveCutVersion(cut);
    const activeVersionLabel = activeVersion?.versionLabel?.trim() || "v1";

    const isFinalMedia = cut.useFinalMedia && Boolean(cut.finalMediaPath?.trim());
    if (isFinalMedia) finalizedCount += 1;

    const openAnnotationCount = unresolvedCountByCutId.get(cut.cutId) ?? 0;
    const dialogue = cut.dialogue ?? "";
    const hasDialogue = dialogue.trim().length > 0;
    const audioLabel = cut.audioAttachment?.label?.trim() ?? "";
    const hasAudio = audioLabel.length > 0;

    const risks: PreDeliveryRiskItem[] = [];
    const pushRisk = (code: PreDeliveryRiskCode) => {
      const meta = PRE_DELIVERY_RISK_META[code];
      risks.push({ code, label: meta.label, severity: meta.severity });
      riskKindCounts[code] += 1;
    };

    if (!isFinalMedia) pushRisk("rough_board");
    if (openAnnotationCount > 0) pushRisk("open_annotations");
    if (status === "changes_requested") pushRisk("changes_requested");
    if (!hasDialogue) pushRisk("missing_dialogue");
    if (!hasAudio) pushRisk("missing_audio");

    if (risks.length > 0) riskCutCount += 1;

    return {
      cutId: cut.cutId,
      screeningOrder: index + 1,
      cutCode: cut.cutCode.trim() || `C-${String(index + 1).padStart(3, "0")}`,
      title: cut.title.trim() || "無題カット",
      location: cut.storyContext?.location?.trim() || "",
      durationMs,
      durationSeconds: roundToOneDecimal(durationMs / 1000),
      durationFrames: Math.max(0, Math.round((durationMs / 1000) * safeFps)),
      status,
      statusLabel: CUT_VERSION_STATUS_LABELS[status],
      activeVersionLabel,
      isFinalMedia,
      finalMediaLabel: isFinalMedia ? "本番差替済" : "仮絵",
      openAnnotationCount,
      dialogue,
      hasDialogue,
      audioLabel: hasAudio ? audioLabel : "未紐づけ",
      hasAudio,
      risks,
    };
  });

  const assigneeWorkloads: AssigneeWorkloadSummary[] = Array.from(assigneeMap.values()).sort(
    (a, b) => {
      if (b.totalUnresolved !== a.totalUnresolved) return b.totalUnresolved - a.totalUnresolved;
      if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
      return a.assignee.localeCompare(b.assignee, "ja");
    },
  );

  const totalCuts = cuts.length;
  const approvedCount = statusCounts.approved;
  const unresolvedAnnotationCount =
    annotationStatusCounts.open +
    annotationStatusCounts.in_progress +
    annotationStatusCounts.needs_attention;

  return {
    fps: safeFps,
    totalCuts,
    approvedCount,
    approvalRatePercent: computePercent(approvedCount, totalCuts),
    finalizedCount,
    finalizedRatePercent: computePercent(finalizedCount, totalCuts),
    totalDurationMs,
    totalDurationSeconds: roundToOneDecimal(totalDurationMs / 1000),
    totalDurationFrames: Math.max(0, Math.round((totalDurationMs / 1000) * safeFps)),
    targetComparison: evaluateTargetComparison(
      totalDurationMs,
      parseTargetDurationSeconds(params.targetDurationSeconds),
    ),
    statusCounts,
    unresolvedAnnotationCount,
    annotationStatusCounts,
    riskCutCount,
    riskKindCounts,
    assigneeWorkloads,
    rows,
  };
}

export function filterProgressCutRows(
  rows: readonly CutProgressRow[],
  filterMode: ProgressCutFilterMode,
  searchQuery = "",
): CutProgressRow[] {
  const normalizedQuery = searchQuery.trim().toLowerCase();

  return rows.filter((row) => {
    if (filterMode === "has_risk" && row.risks.length === 0) return false;
    if (filterMode === "rough_board" && row.isFinalMedia) return false;
    if (
      (filterMode === "approved" ||
        filterMode === "in_review" ||
        filterMode === "changes_requested" ||
        filterMode === "draft") &&
      row.status !== filterMode
    ) {
      return false;
    }

    if (!normalizedQuery) return true;
    const searchable = [
      row.cutCode,
      row.title,
      row.location,
      row.statusLabel,
      row.finalMediaLabel,
      row.dialogue,
      row.audioLabel,
      ...row.risks.map((r) => r.label),
    ]
      .join(" ")
      .toLowerCase();
    return searchable.includes(normalizedQuery);
  });
}

export function escapeCsvCell(raw: string | number): string {
  const text = String(raw);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

export function exportProductionProgressToCsv(report: ProductionProgressReport): string {
  const headers = [
    "順序",
    "カット番号",
    "カット見出し",
    "尺(秒)",
    "尺(フレーム)",
    "ステータス",
    "現行版",
    "素材状態",
    "未解決の修正指示",
    "納品前リスク",
    "セリフ",
    "音声設定",
  ];

  const lines: string[] = [headers.map(escapeCsvCell).join(",")];

  for (const row of report.rows) {
    const riskText = row.risks.length > 0 ? row.risks.map((r) => r.label).join(" / ") : "なし";
    const cells: (string | number)[] = [
      row.screeningOrder,
      row.cutCode,
      row.title,
      row.durationSeconds.toFixed(1),
      row.durationFrames,
      row.statusLabel,
      row.activeVersionLabel,
      row.finalMediaLabel,
      row.openAnnotationCount,
      riskText,
      row.dialogue,
      row.audioLabel,
    ];
    lines.push(cells.map(escapeCsvCell).join(","));
  }

  return lines.join("\r\n");
}

export function escapeMarkdownTableCell(raw: string | number): string {
  return String(raw)
    .replaceAll("\r\n", " ")
    .replaceAll("\n", " ")
    .replaceAll("\r", " ")
    .replaceAll("|", "\\|")
    .trim();
}

export function exportProductionProgressToMarkdown(report: ProductionProgressReport): string {
  const lines: string[] = [
    "# 制作進捗・納品チェックシート",
    "",
    "## 作品サマリー",
    "",
    "| 項目 | 値 |",
    "| --- | --- |",
    `| 全カット数 | ${report.totalCuts} カット |`,
    `| 承認済み | ${report.approvedCount} / ${report.totalCuts} カット (${report.approvalRatePercent.toFixed(1)}%) |`,
    `| 本番素材差し替え | ${report.finalizedCount} / ${report.totalCuts} カット (${report.finalizedRatePercent.toFixed(1)}%) |`,
    `| 未完了の修正指示 | ${report.unresolvedAnnotationCount} 件（未対応 ${report.annotationStatusCounts.open} / 対応中 ${report.annotationStatusCounts.in_progress} / 要確認 ${report.annotationStatusCounts.needs_attention}） |`,
    `| 総尺 | ${report.totalDurationSeconds.toFixed(1)} 秒 (${report.totalDurationFrames}f / ${report.fps}fps) |`,
    `| 目標尺との比較 | ${escapeMarkdownTableCell(report.targetComparison.summaryText)} |`,
    `| ステータス内訳 | 採用済み ${report.statusCounts.approved} / 確認中 ${report.statusCounts.in_review} / 差し戻し ${report.statusCounts.changes_requested} / 作業中 ${report.statusCounts.draft} |`,
    `| リスクありカット数 | ${report.riskCutCount} / ${report.totalCuts} カット |`,
    "",
    "## 担当者別の未完了修正指示負荷",
    "",
  ];

  if (report.assigneeWorkloads.length === 0) {
    lines.push("未完了の修正指示はありません。");
  } else {
    lines.push(
      "| 担当者 | 合計 | 未対応 | 対応中 | 要確認 |",
      "| --- | ---: | ---: | ---: | ---: |",
    );
    for (const item of report.assigneeWorkloads) {
      lines.push(
        `| ${escapeMarkdownTableCell(item.assignee)} | ${item.totalUnresolved} | ${item.openCount} | ${item.inProgressCount} | ${item.needsAttentionCount} |`,
      );
    }
  }

  lines.push("", "## カット別 納品前リスク一覧", "");

  if (report.rows.length === 0) {
    lines.push("登録されているカットはありません。");
  } else {
    lines.push(
      "| 順序 | カット番号 | 見出し | 尺(秒) | ステータス | 素材状態 | 未解決指示 | 納品前リスク | 音声設定 |",
      "| ---: | --- | --- | ---: | --- | --- | ---: | --- | --- |",
    );
    for (const row of report.rows) {
      const riskText = row.risks.length > 0 ? row.risks.map((r) => r.label).join(" / ") : "なし";
      lines.push(
        `| ${row.screeningOrder} | ${escapeMarkdownTableCell(row.cutCode)} | ${escapeMarkdownTableCell(row.title)} | ${row.durationSeconds.toFixed(1)} | ${escapeMarkdownTableCell(row.statusLabel)} | ${escapeMarkdownTableCell(row.finalMediaLabel)} | ${row.openAnnotationCount} | ${escapeMarkdownTableCell(riskText)} | ${escapeMarkdownTableCell(row.audioLabel)} |`,
      );
    }
  }

  return lines.join("\n");
}
