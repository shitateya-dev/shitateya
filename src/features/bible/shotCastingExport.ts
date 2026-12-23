import {
  type CastingSceneGroup,
  type CastingScopeLevel,
  type CastSubjectKind,
  countLayerOverrides,
  formatTimecodeShort,
  makeCastingScopeKey,
  resolveShotCastingContext,
  type SceneConditionFieldKey,
  type ShotCastingDocument,
  type TimelineCutDescriptor,
} from "./shotCastingEngine";
import type { ShotCastingContext } from "./shotCastingStore";
import type { WorldBibleEntry } from "./worldBibleEngine";

export const SHOT_CASTING_PACK_SCHEMA = "shitateya.shot-casting-pack";
export const SHOT_CASTING_PACK_VERSION = 1;
export const CSV_UTF8_BOM = "\uFEFF";

export type CastingExportFormat = "markdown" | "csv" | "json";
export type CastingStatusFilter = "all" | "override" | "exclude";
export type CastingImportPolicy = "skip" | "overwrite" | "rename";

export interface CastingExportInput {
  readonly context: ShotCastingContext;
  readonly document: ShotCastingDocument;
  readonly scenes: readonly CastingSceneGroup[];
  readonly cuts: readonly TimelineCutDescriptor[];
  readonly bibleEntries: readonly WorldBibleEntry[];
  readonly effectiveProjectId: string;
  readonly effectiveEpisodeId: string;
  readonly effectiveEpisodeLabel: string;
}

export interface PlannedSceneImport {
  readonly action: "create" | "update";
  readonly targetSceneId: string | null;
  readonly title: string;
  readonly kindTag: string;
  readonly summary: string;
}

export interface PlannedCutFieldOverride {
  readonly fieldKey: SceneConditionFieldKey;
  readonly mode: "override" | "exclude";
  readonly value: string;
  readonly reason: string;
}

export interface PlannedCutCastImport {
  readonly title: string;
  readonly subjectKind: CastSubjectKind;
  readonly matchedBibleEntryId: string | null;
  readonly presence: "override" | "exclude";
  readonly reason: string;
  readonly ageOrVariant?: string;
  readonly costumeOrColor?: string;
  readonly props?: string;
}

export interface PlannedCutImport {
  readonly action: "create" | "update";
  readonly targetClipId: string | null;
  readonly name: string;
  readonly durationMs: number;
  readonly sceneTitle: string | null;
  readonly conditions: readonly PlannedCutFieldOverride[];
  readonly cast: readonly PlannedCutCastImport[];
}

export interface ShotCastingImportPlan {
  readonly ok: boolean;
  readonly scenes: readonly PlannedSceneImport[];
  readonly cuts: readonly PlannedCutImport[];
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly clamped: number;
  readonly invalid: number;
  readonly unregisteredNames: readonly string[];
  readonly message: string;
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 32 || code === 127 ? " " : raw[i];
  }
  return out;
}

function cleanText(raw: unknown, maxLen = 120): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function normalizeNameKey(raw: string): string {
  return raw.trim().toLowerCase();
}

export function escapeCsvCell(raw: string | number | null | undefined): string {
  const str = raw === null || raw === undefined ? "" : String(raw);
  const firstChar = str[0];
  const formulaSafe =
    firstChar === "=" ||
    firstChar === "+" ||
    firstChar === "-" ||
    firstChar === "@" ||
    firstChar === "\t" ||
    firstChar === "\r"
      ? `'${str}`
      : str;
  const escaped = formulaSafe.replaceAll('"', '""');
  return /[",\r\n]/.test(escaped) ? `"${escaped}"` : escaped;
}

function getLayerCounts(document: ShotCastingDocument, level: CastingScopeLevel, targetId: string) {
  return countLayerOverrides(document.layers[makeCastingScopeKey(level, targetId)]);
}

function resolveCutBreakdown(input: CastingExportInput, cut: TimelineCutDescriptor) {
  const assignedSceneId = input.document.clipToSceneMap[cut.clipId] ?? null;
  const assignedScene = assignedSceneId
    ? (input.scenes.find((s) => s.sceneId === assignedSceneId) ?? null)
    : null;
  const resolved = resolveShotCastingContext(
    input.document,
    {
      targetLevel: "cut",
      seriesId: input.context.seriesId,
      projectId: input.effectiveProjectId,
      episodeId: input.effectiveEpisodeId,
      sceneId: assignedSceneId,
      clipId: cut.clipId,
      seriesSharingDisabled: input.context.sharedScopeId === null,
    },
    input.bibleEntries,
  );
  const counts = getLayerCounts(input.document, "cut", cut.clipId);
  return { assignedScene, resolved, counts };
}

export function filterCastingScenes(
  scenes: readonly CastingSceneGroup[],
  document: ShotCastingDocument,
  query: string,
  statusFilter: CastingStatusFilter,
): CastingSceneGroup[] {
  const q = query.trim().toLowerCase();
  return scenes.filter((scene) => {
    const counts = getLayerCounts(document, "scene", scene.sceneId);
    if (statusFilter === "override" && counts.overrideCount === 0) return false;
    if (statusFilter === "exclude" && counts.excludeCount === 0) return false;
    if (q.length === 0) return true;
    return (
      scene.title.toLowerCase().includes(q) ||
      scene.kindTag.toLowerCase().includes(q) ||
      scene.summary.toLowerCase().includes(q)
    );
  });
}

export function filterCastingCuts(
  input: CastingExportInput,
  query: string,
  statusFilter: CastingStatusFilter,
): TimelineCutDescriptor[] {
  const q = query.trim().toLowerCase();
  return input.cuts.filter((cut) => {
    const { assignedScene, resolved, counts } = resolveCutBreakdown(input, cut);
    if (statusFilter === "override" && counts.overrideCount === 0) return false;
    if (statusFilter === "exclude" && counts.excludeCount === 0) return false;
    if (q.length === 0) return true;

    const haystacks: string[] = [cut.clipName];
    if (assignedScene) {
      haystacks.push(assignedScene.title, assignedScene.kindTag, assignedScene.summary);
    }
    if (resolved.conditions.locationDisplayLabel) {
      haystacks.push(resolved.conditions.locationDisplayLabel);
    }
    if (resolved.conditions.timeOfDay.effectiveValue) {
      haystacks.push(resolved.conditions.timeOfDay.effectiveValue);
    }
    if (resolved.conditions.weather.effectiveValue) {
      haystacks.push(resolved.conditions.weather.effectiveValue);
    }
    if (resolved.conditions.brandNote.effectiveValue) {
      haystacks.push(resolved.conditions.brandNote.effectiveValue);
    }
    for (const member of resolved.castMembers) {
      haystacks.push(member.displayTitle);
      if (member.costumeOrColor.effectiveValue)
        haystacks.push(member.costumeOrColor.effectiveValue);
      if (member.props.effectiveValue) haystacks.push(member.props.effectiveValue);
    }
    return haystacks.some((text) => text.toLowerCase().includes(q));
  });
}

function formatConditionValue(
  status: "value" | "excluded" | "unset",
  display: string | null | undefined,
): string {
  if (status === "excluded") return "（意図的除外）";
  if (status === "value" && display) return display;
  return "未指定";
}

export function exportShotCastingMarkdown(input: CastingExportInput): string {
  const title = input.context.projectTitle?.trim() || "現在の作品";
  const lines: string[] = [
    `# 香盤表・場面割り当て（${title}）`,
    "",
    `- 対象各話: ${input.effectiveEpisodeLabel}`,
    `- 場面数: ${input.scenes.length} 件`,
    `- カット数: ${input.cuts.length} 件`,
    "",
  ];

  if (input.scenes.length > 0) {
    lines.push("## 場面グループ", "");
    for (const scene of input.scenes) {
      const counts = getLayerCounts(input.document, "scene", scene.sceneId);
      const tag = scene.kindTag ? ` [${scene.kindTag}]` : "";
      lines.push(
        `- **${scene.title}**${tag}（例外 ${counts.overrideCount}・除外 ${counts.excludeCount}）${scene.summary ? ` — ${scene.summary}` : ""}`,
      );
    }
    lines.push("");
  }

  lines.push("## カット別 配役・条件一覧", "");
  if (input.cuts.length === 0) {
    lines.push("カットはまだ登録されていません。");
    return lines.join("\n");
  }

  for (const cut of input.cuts) {
    const { assignedScene, resolved, counts } = resolveCutBreakdown(input, cut);
    const sceneLabel = assignedScene
      ? assignedScene.kindTag
        ? `${assignedScene.kindTag}: ${assignedScene.title}`
        : assignedScene.title
      : "場面未割当";
    lines.push(
      `### ${cut.clipName}（${formatTimecodeShort(cut.startMs)} / ${(cut.durationMs / 1000).toFixed(1)}s）`,
    );
    lines.push(
      `- 所属場面: ${sceneLabel}（例外 ${counts.overrideCount}・除外 ${counts.excludeCount}）`,
    );
    lines.push(
      `- 場所・舞台: ${formatConditionValue(resolved.conditions.locationEntryId.status, resolved.conditions.locationDisplayLabel)}`,
    );
    lines.push(
      `- 時間帯 / 天候: ${formatConditionValue(resolved.conditions.timeOfDay.status, resolved.conditions.timeOfDay.effectiveValue)} / ${formatConditionValue(resolved.conditions.weather.status, resolved.conditions.weather.effectiveValue)}`,
    );
    if (resolved.conditions.brandNote.status !== "unset") {
      lines.push(
        `- ブランド特記: ${formatConditionValue(resolved.conditions.brandNote.status, resolved.conditions.brandNote.effectiveValue)}`,
      );
    }
    if (resolved.castMembers.length > 0) {
      lines.push("- 配役・商品:");
      for (const m of resolved.castMembers) {
        const kindLabel = m.subjectKind === "product" ? "商品" : "人物";
        if (m.presence.status === "excluded") {
          lines.push(`  - [${kindLabel}] ${m.displayTitle}: 意図的に除外`);
        } else {
          const details: string[] = [];
          if (m.ageOrVariant.effectiveValue) details.push(m.ageOrVariant.effectiveValue);
          if (m.costumeOrColor.effectiveValue) {
            details.push(
              `${m.subjectKind === "product" ? "配色" : "衣装"}: ${m.costumeOrColor.effectiveValue}`,
            );
          }
          if (m.props.effectiveValue) {
            details.push(
              `${m.subjectKind === "product" ? "付属" : "小物"}: ${m.props.effectiveValue}`,
            );
          }
          lines.push(
            `  - [${kindLabel}] ${m.displayTitle}${details.length > 0 ? `（${details.join(" / ")}）` : ""}`,
          );
        }
      }
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

export function exportShotCastingCsv(input: CastingExportInput): string {
  const header = [
    "種別",
    "名称",
    "所属場面",
    "開始時刻",
    "尺(秒)",
    "場所・舞台",
    "時間帯",
    "天候",
    "ブランド特記",
    "登場人物・商品",
    "衣装・配色",
    "小物・付属",
    "除外項目",
    "例外数",
    "除外数",
  ]
    .map(escapeCsvCell)
    .join(",");

  const rows: string[] = [header];

  for (const scene of input.scenes) {
    const counts = getLayerCounts(input.document, "scene", scene.sceneId);
    rows.push(
      [
        "場面",
        scene.title,
        scene.kindTag,
        "",
        "",
        "",
        "",
        "",
        scene.summary,
        "",
        "",
        "",
        "",
        counts.overrideCount,
        counts.excludeCount,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  for (const cut of input.cuts) {
    const { assignedScene, resolved, counts } = resolveCutBreakdown(input, cut);
    const sceneLabel = assignedScene
      ? assignedScene.kindTag
        ? `${assignedScene.kindTag}: ${assignedScene.title}`
        : assignedScene.title
      : "場面未割当";

    const activeCast: string[] = [];
    const costumes: string[] = [];
    const propsList: string[] = [];
    const excludedItems: string[] = [];

    for (const m of resolved.castMembers) {
      if (m.presence.status === "excluded") {
        excludedItems.push(m.displayTitle);
      } else {
        activeCast.push(m.displayTitle);
        if (m.costumeOrColor.effectiveValue) {
          costumes.push(`${m.displayTitle}:${m.costumeOrColor.effectiveValue}`);
        } else if (m.costumeOrColor.status === "excluded") {
          excludedItems.push(`${m.displayTitle}(衣装)`);
        }
        if (m.props.effectiveValue) {
          propsList.push(`${m.displayTitle}:${m.props.effectiveValue}`);
        } else if (m.props.status === "excluded") {
          excludedItems.push(`${m.displayTitle}(小物)`);
        }
      }
    }

    rows.push(
      [
        "カット",
        cut.clipName,
        sceneLabel,
        formatTimecodeShort(cut.startMs),
        (cut.durationMs / 1000).toFixed(1),
        formatConditionValue(
          resolved.conditions.locationEntryId.status,
          resolved.conditions.locationDisplayLabel,
        ),
        formatConditionValue(
          resolved.conditions.timeOfDay.status,
          resolved.conditions.timeOfDay.effectiveValue,
        ),
        formatConditionValue(
          resolved.conditions.weather.status,
          resolved.conditions.weather.effectiveValue,
        ),
        formatConditionValue(
          resolved.conditions.brandNote.status,
          resolved.conditions.brandNote.effectiveValue,
        ),
        activeCast.join(" / "),
        costumes.join(" / "),
        propsList.join(" / "),
        excludedItems.join(" / "),
        counts.overrideCount,
        counts.excludeCount,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  return `${CSV_UTF8_BOM}${rows.join("\r\n")}`;
}

export function exportShotCastingJson(input: CastingExportInput): string {
  const payload = {
    schema: SHOT_CASTING_PACK_SCHEMA,
    version: SHOT_CASTING_PACK_VERSION,
    scenes: input.scenes.map((scene) => ({
      title: scene.title,
      kindTag: scene.kindTag,
      summary: scene.summary,
    })),
    cuts: input.cuts.map((cut) => {
      const { assignedScene, resolved } = resolveCutBreakdown(input, cut);
      const conditions: Record<string, unknown> = {};
      const condPairs: readonly [
        SceneConditionFieldKey,
        string | null,
        "value" | "excluded" | "unset",
        string,
      ][] = [
        [
          "locationEntryId",
          resolved.conditions.locationDisplayLabel,
          resolved.conditions.locationEntryId.status,
          resolved.conditions.locationEntryId.reason,
        ],
        [
          "timeOfDay",
          resolved.conditions.timeOfDay.effectiveValue,
          resolved.conditions.timeOfDay.status,
          resolved.conditions.timeOfDay.reason,
        ],
        [
          "weather",
          resolved.conditions.weather.effectiveValue,
          resolved.conditions.weather.status,
          resolved.conditions.weather.reason,
        ],
        [
          "brandNote",
          resolved.conditions.brandNote.effectiveValue,
          resolved.conditions.brandNote.status,
          resolved.conditions.brandNote.reason,
        ],
      ];
      for (const [key, displayVal, status, reason] of condPairs) {
        if (status === "excluded") {
          conditions[key] = { mode: "exclude", reason };
        } else if (status === "value" && displayVal) {
          conditions[key] = { mode: "override", value: displayVal, reason };
        }
      }

      const cast = resolved.castMembers.map((m) => ({
        title: m.displayTitle,
        subjectKind: m.subjectKind,
        presence: m.presence.status === "excluded" ? "exclude" : "override",
        reason: m.presence.reason,
        ...(m.ageOrVariant.effectiveValue ? { ageOrVariant: m.ageOrVariant.effectiveValue } : {}),
        ...(m.costumeOrColor.effectiveValue
          ? { costumeOrColor: m.costumeOrColor.effectiveValue }
          : {}),
        ...(m.props.effectiveValue ? { props: m.props.effectiveValue } : {}),
      }));

      return {
        name: cut.clipName,
        durationMs: Math.round(cut.durationMs),
        sceneTitle: assignedScene ? assignedScene.title : null,
        conditions,
        cast,
      };
    }),
  };

  return JSON.stringify(payload, null, 2);
}

export function exportShotCastingByFormat(
  input: CastingExportInput,
  format: CastingExportFormat,
): string {
  if (format === "markdown") return exportShotCastingMarkdown(input);
  if (format === "csv") return exportShotCastingCsv(input);
  return exportShotCastingJson(input);
}

function buildUniqueRename(baseName: string, usedKeys: ReadonlySet<string>): string {
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${baseName} (${i})`;
    if (!usedKeys.has(normalizeNameKey(candidate))) return candidate;
  }
  return `${baseName} (x)`;
}

export function planShotCastingImport(
  rawText: string,
  existingScenes: readonly CastingSceneGroup[],
  existingCuts: readonly TimelineCutDescriptor[],
  bibleEntries: readonly WorldBibleEntry[],
  policy: CastingImportPolicy = "skip",
): ShotCastingImportPlan {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      scenes: [],
      cuts: [],
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 0,
      unregisteredNames: [],
      message: "取り込む共有データを入力してください。",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      scenes: [],
      cuts: [],
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 1,
      unregisteredNames: [],
      message: "共有データの形式を読み取れませんでした。",
    };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return {
      ok: false,
      scenes: [],
      cuts: [],
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 1,
      unregisteredNames: [],
      message: "共有データの構造が正しくありません。",
    };
  }

  const root = parsed as Record<string, unknown>;
  if (root.schema !== undefined && root.schema !== SHOT_CASTING_PACK_SCHEMA) {
    return {
      ok: false,
      scenes: [],
      cuts: [],
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 1,
      unregisteredNames: [],
      message: "この形式の共有データには対応していません。",
    };
  }

  const rawScenes = Array.isArray(root.scenes) ? root.scenes : [];
  const rawCuts = Array.isArray(root.cuts) ? root.cuts : [];
  if (!Array.isArray(root.scenes) && !Array.isArray(root.cuts)) {
    return {
      ok: false,
      scenes: [],
      cuts: [],
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 1,
      unregisteredNames: [],
      message: "場面またはカットの一覧が見つかりませんでした。",
    };
  }

  const bibleByName = new Map<string, WorldBibleEntry>();
  for (const entry of bibleEntries) {
    if (entry.kind === "character" || entry.kind === "product") {
      bibleByName.set(normalizeNameKey(entry.title), entry);
    }
  }

  const sceneByName = new Map<string, CastingSceneGroup>();
  const usedSceneKeys = new Set<string>();
  for (const s of existingScenes) {
    const key = normalizeNameKey(s.title);
    sceneByName.set(key, s);
    usedSceneKeys.add(key);
  }

  const cutByName = new Map<string, TimelineCutDescriptor>();
  const usedCutKeys = new Set<string>();
  for (const c of existingCuts) {
    const key = normalizeNameKey(c.clipName);
    cutByName.set(key, c);
    usedCutKeys.add(key);
  }

  const plannedScenes: PlannedSceneImport[] = [];
  const plannedCuts: PlannedCutImport[] = [];
  const unregisteredSet = new Set<string>();

  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let clamped = 0;
  let invalid = 0;

  for (const item of rawScenes) {
    if (typeof item !== "object" || item === null) {
      invalid += 1;
      continue;
    }
    const obj = item as Record<string, unknown>;
    const title = cleanText(obj.title, 80);
    if (!title) {
      invalid += 1;
      continue;
    }
    const key = normalizeNameKey(title);
    const existing = sceneByName.get(key);
    if (existing && policy === "skip") {
      skipped += 1;
      continue;
    }
    const kindTag = cleanText(obj.kindTag, 40);
    const summary = cleanText(obj.summary, 240);
    if (existing && policy === "overwrite") {
      plannedScenes.push({
        action: "update",
        targetSceneId: existing.sceneId,
        title: existing.title,
        kindTag,
        summary,
      });
      overwritten += 1;
    } else {
      const finalTitle =
        existing && policy === "rename" ? buildUniqueRename(title, usedSceneKeys) : title;
      usedSceneKeys.add(normalizeNameKey(finalTitle));
      plannedScenes.push({
        action: "create",
        targetSceneId: null,
        title: finalTitle,
        kindTag,
        summary,
      });
      added += 1;
    }
  }

  const validCondKeys = new Set<SceneConditionFieldKey>([
    "locationEntryId",
    "timeOfDay",
    "weather",
    "brandNote",
  ]);

  for (const item of rawCuts) {
    if (typeof item !== "object" || item === null) {
      invalid += 1;
      continue;
    }
    const obj = item as Record<string, unknown>;
    const name = cleanText(obj.name, 80);
    if (!name) {
      invalid += 1;
      continue;
    }
    const key = normalizeNameKey(name);
    const existing = cutByName.get(key);
    if (existing && policy === "skip") {
      skipped += 1;
      continue;
    }

    let durationMs = 3000;
    if (typeof obj.durationMs === "number" && Number.isFinite(obj.durationMs)) {
      const clampedDur = Math.max(100, Math.min(3600000, Math.round(obj.durationMs)));
      if (clampedDur !== obj.durationMs) clamped += 1;
      durationMs = clampedDur;
    } else if (obj.durationMs !== undefined) {
      clamped += 1;
    }

    const sceneTitle = cleanText(obj.sceneTitle, 80) || null;
    const conditions: PlannedCutFieldOverride[] = [];
    if (typeof obj.conditions === "object" && obj.conditions !== null) {
      for (const [k, v] of Object.entries(obj.conditions as Record<string, unknown>)) {
        if (!validCondKeys.has(k as SceneConditionFieldKey)) {
          clamped += 1;
          continue;
        }
        if (typeof v !== "object" || v === null) continue;
        const fObj = v as Record<string, unknown>;
        const mode =
          fObj.mode === "exclude" ? "exclude" : fObj.mode === "override" ? "override" : null;
        if (!mode) {
          clamped += 1;
          continue;
        }
        conditions.push({
          fieldKey: k as SceneConditionFieldKey,
          mode,
          value: cleanText(fObj.value, 160),
          reason: cleanText(fObj.reason, 160),
        });
      }
    }

    const cast: PlannedCutCastImport[] = [];
    if (Array.isArray(obj.cast)) {
      for (const rawMember of obj.cast) {
        if (typeof rawMember !== "object" || rawMember === null) {
          clamped += 1;
          continue;
        }
        const mObj = rawMember as Record<string, unknown>;
        const mTitle = cleanText(mObj.title, 80);
        if (!mTitle) {
          clamped += 1;
          continue;
        }
        let subjectKind: CastSubjectKind = "character";
        if (mObj.subjectKind === "product" || mObj.subjectKind === "character") {
          subjectKind = mObj.subjectKind;
        } else if (mObj.subjectKind !== undefined) {
          clamped += 1;
        }
        const presence = mObj.presence === "exclude" ? "exclude" : "override";
        const matched = bibleByName.get(normalizeNameKey(mTitle)) ?? null;
        if (!matched) {
          unregisteredSet.add(mTitle);
        }
        cast.push({
          title: mTitle,
          subjectKind,
          matchedBibleEntryId: matched ? matched.entryId : null,
          presence,
          reason: cleanText(mObj.reason, 160),
          ageOrVariant: cleanText(mObj.ageOrVariant, 80) || undefined,
          costumeOrColor: cleanText(mObj.costumeOrColor, 120) || undefined,
          props: cleanText(mObj.props, 120) || undefined,
        });
      }
    }

    if (existing && policy === "overwrite") {
      plannedCuts.push({
        action: "update",
        targetClipId: existing.clipId,
        name: existing.clipName,
        durationMs,
        sceneTitle,
        conditions,
        cast,
      });
      overwritten += 1;
    } else {
      const finalName =
        existing && policy === "rename" ? buildUniqueRename(name, usedCutKeys) : name;
      usedCutKeys.add(normalizeNameKey(finalName));
      plannedCuts.push({
        action: "create",
        targetClipId: null,
        name: finalName,
        durationMs,
        sceneTitle,
        conditions,
        cast,
      });
      added += 1;
    }
  }

  const unregisteredNames = Array.from(unregisteredSet);
  const unregNote =
    unregisteredNames.length > 0
      ? `・未登録 ${unregisteredNames.length}件（${unregisteredNames.slice(0, 3).join("、")}）`
      : "";

  return {
    ok: true,
    scenes: plannedScenes,
    cuts: plannedCuts,
    added,
    overwritten,
    skipped,
    clamped,
    invalid,
    unregisteredNames,
    message: `取り込み完了: 追加 ${added}件・上書き ${overwritten}件・スキップ ${skipped}件・補正 ${clamped}件・無効 ${invalid}件${unregNote}`,
  };
}
