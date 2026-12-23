import type {
  ScriptBeat,
  ScriptBeatCutRef,
  ScriptBeatKind,
  ScriptDocument,
  ScriptScene,
} from "./scriptStoryboardEngine";

export const SCRIPT_BREAKDOWN_PACK_SCHEMA = "shitateya.scriptBreakdown.v1";
export const CSV_UTF8_BOM = "\uFEFF";

const MAX_TITLE_LEN = 80;
const MAX_FIELD_LEN = 120;
const MAX_TEXT_LEN = 2000;

export type ScriptBeatFilterKind = "all" | "dialogue" | "action" | "unused";
export type ScriptImportDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface ScriptBeatFilterState {
  readonly query: string;
  readonly kind: ScriptBeatFilterKind;
  readonly speaker: string;
}

export interface FilteredScriptScene {
  readonly scene: ScriptScene;
  readonly beats: readonly ScriptBeat[];
}

export interface FilteredScriptResult {
  readonly scenes: readonly FilteredScriptScene[];
  readonly totalBeats: number;
  readonly matchedBeats: number;
  readonly isFiltering: boolean;
}

export interface ScriptExportBeat {
  readonly kind: ScriptBeatKind;
  readonly speaker?: string;
  readonly text: string;
  readonly assignedCutCodes: readonly string[];
  readonly unused: boolean;
}

export interface ScriptExportScene {
  readonly sceneCode: string;
  readonly heading: string;
  readonly locationName: string;
  readonly timeOfDay: string;
  readonly beats: readonly ScriptExportBeat[];
}

export interface ScriptBreakdownPack {
  readonly schema: typeof SCRIPT_BREAKDOWN_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly title: string;
  readonly revisionNumber: number;
  readonly scenes: readonly ScriptExportScene[];
}

export interface ScriptImportPlanResult {
  readonly shouldApply: boolean;
  readonly mode: "import" | "revise";
  readonly title: string;
  readonly rawText: string | null;
  readonly addedScenes: number;
  readonly overwrittenScenes: number;
  readonly renamedScenes: number;
  readonly skippedScenes: number;
  readonly adjustedCount: number;
  readonly summary: string;
  readonly error: string | null;
}

export function stripScriptControlChars(input: unknown, maxLen: number): string {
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

function stripScriptLineText(input: unknown, maxLen: number): string {
  if (typeof input !== "string") return "";
  const collapsed = input.replace(/\r\n|\r|\n/g, " ");
  return stripScriptControlChars(collapsed, maxLen);
}

/**
 * Escapes a single CSV cell per RFC 4180 and neutralizes spreadsheet formula injection
 * when a cell starts with `=`, `+`, `-`, `@`, tab, or CR.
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

export function collectScriptSpeakers(scriptDocument: ScriptDocument | null): string[] {
  if (!scriptDocument) return [];
  const seen = new Set<string>();
  const speakers: string[] = [];
  for (const scene of scriptDocument.scenes) {
    for (const beat of scene.beats) {
      if (beat.kind !== "dialogue") continue;
      const name = beat.speakerName?.trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        speakers.push(name);
      }
    }
  }
  return speakers.sort((a, b) => a.localeCompare(b, "ja"));
}

export function filterScriptDocumentBeats(
  scriptDocument: ScriptDocument,
  usageMap: Record<string, readonly ScriptBeatCutRef[]>,
  filter: ScriptBeatFilterState,
): FilteredScriptResult {
  const normalizedQuery = filter.query.trim().toLowerCase();
  const isFiltering =
    normalizedQuery.length > 0 || filter.kind !== "all" || filter.speaker.length > 0;

  let totalBeats = 0;
  let matchedBeats = 0;
  const scenes: FilteredScriptScene[] = [];

  for (const scene of scriptDocument.scenes) {
    totalBeats += scene.beats.length;
    const matched: ScriptBeat[] = [];

    for (const beat of scene.beats) {
      const assigned = usageMap[beat.beatId] ?? [];
      if (filter.kind === "dialogue" && beat.kind !== "dialogue") continue;
      if (filter.kind === "action" && beat.kind !== "action") continue;
      if (filter.kind === "unused" && assigned.length > 0) continue;

      if (filter.speaker) {
        if (beat.kind !== "dialogue" || (beat.speakerName ?? "") !== filter.speaker) continue;
      }

      if (normalizedQuery) {
        const haystack = [
          beat.text,
          beat.speakerName ?? "",
          scene.sceneCode,
          scene.heading,
          scene.locationName,
          scene.timeOfDay,
          ...assigned.map((ref) => ref.cutCode),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(normalizedQuery)) continue;
      }

      matched.push(beat);
    }

    matchedBeats += matched.length;
    if (!isFiltering || matched.length > 0) {
      scenes.push({ scene, beats: matched });
    }
  }

  return { scenes, totalBeats, matchedBeats, isFiltering };
}

function buildExportScenes(
  scriptDocument: ScriptDocument,
  usageMap: Record<string, readonly ScriptBeatCutRef[]>,
): ScriptExportScene[] {
  return scriptDocument.scenes.map((scene) => ({
    sceneCode: stripScriptControlChars(scene.sceneCode, MAX_FIELD_LEN),
    heading: stripScriptControlChars(scene.heading, MAX_FIELD_LEN),
    locationName: stripScriptControlChars(scene.locationName, MAX_FIELD_LEN),
    timeOfDay: stripScriptControlChars(scene.timeOfDay, MAX_FIELD_LEN),
    beats: scene.beats.map((beat) => {
      const assignedCutCodes = (usageMap[beat.beatId] ?? []).map((ref) => ref.cutCode);
      const entry: ScriptExportBeat = {
        kind: beat.kind,
        ...(beat.kind === "dialogue" && beat.speakerName
          ? { speaker: stripScriptControlChars(beat.speakerName, MAX_FIELD_LEN) }
          : {}),
        text: stripScriptLineText(beat.text, MAX_TEXT_LEN),
        assignedCutCodes,
        unused: assignedCutCodes.length === 0,
      };
      return entry;
    }),
  }));
}

export function exportScriptBreakdownMarkdown(
  scriptDocument: ScriptDocument,
  usageMap: Record<string, readonly ScriptBeatCutRef[]>,
): string {
  const scenes = buildExportScenes(scriptDocument, usageMap);
  const totalBeats = scenes.reduce((sum, s) => sum + s.beats.length, 0);
  const unusedCount = scenes.reduce((sum, s) => sum + s.beats.filter((b) => b.unused).length, 0);

  const lines: string[] = [
    `# ${escapeMarkdownCell(scriptDocument.title || "脚本ブレークダウン")}`,
    "",
    `- 改訂版: rev.${scriptDocument.revisionNumber}`,
    `- 場面数: ${scenes.length}`,
    `- 総ビート数: ${totalBeats}（未割当: ${unusedCount}件）`,
    "",
  ];

  for (const scene of scenes) {
    const locParts = [scene.locationName, scene.timeOfDay].filter(Boolean).join("・");
    lines.push(`## ${escapeMarkdownCell(scene.sceneCode)} ${escapeMarkdownCell(scene.heading)}`);
    if (locParts) {
      lines.push(`場所・時間帯: ${escapeMarkdownCell(locParts)}`);
    }
    lines.push("");
    lines.push("| 種別 | 話者 | 本文 | 割当カット | 状態 |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const beat of scene.beats) {
      const kindLabel = beat.kind === "dialogue" ? "セリフ" : "ト書き";
      const speakerLabel = beat.kind === "dialogue" ? beat.speaker || "人物" : "—";
      const cutLabel = beat.assignedCutCodes.length > 0 ? beat.assignedCutCodes.join(", ") : "—";
      const statusLabel = beat.unused ? "未割当" : "割当済";
      lines.push(
        `| ${kindLabel} | ${escapeMarkdownCell(speakerLabel)} | ${escapeMarkdownCell(beat.text)} | ${escapeMarkdownCell(cutLabel)} | ${statusLabel} |`,
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}

export function exportScriptBreakdownCsv(
  scriptDocument: ScriptDocument,
  usageMap: Record<string, readonly ScriptBeatCutRef[]>,
): string {
  const scenes = buildExportScenes(scriptDocument, usageMap);
  const rows: string[] = ["場面コード,見出し,場所,時間帯,種別,話者,本文,割当カット,状態"];

  for (const scene of scenes) {
    for (const beat of scene.beats) {
      const kindLabel = beat.kind === "dialogue" ? "セリフ" : "ト書き";
      const speakerLabel = beat.kind === "dialogue" ? beat.speaker || "人物" : "";
      const cutLabel = beat.assignedCutCodes.join(" / ");
      const statusLabel = beat.unused ? "未割当" : "割当済";
      rows.push(
        [
          scene.sceneCode,
          scene.heading,
          scene.locationName,
          scene.timeOfDay,
          kindLabel,
          speakerLabel,
          beat.text,
          cutLabel,
          statusLabel,
        ]
          .map((cell) => escapeCsvCell(cell))
          .join(","),
      );
    }
  }

  return `${CSV_UTF8_BOM}${rows.join("\n")}`;
}

export function exportScriptBreakdownJson(
  scriptDocument: ScriptDocument,
  usageMap: Record<string, readonly ScriptBeatCutRef[]>,
): string {
  const payload: ScriptBreakdownPack = {
    schema: SCRIPT_BREAKDOWN_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    title: stripScriptControlChars(scriptDocument.title || "本編脚本", MAX_TITLE_LEN),
    revisionNumber: scriptDocument.revisionNumber,
    scenes: buildExportScenes(scriptDocument, usageMap),
  };
  return JSON.stringify(payload, null, 2);
}

interface NormalizedImportScene {
  sceneCode: string;
  heading: string;
  locationName: string;
  timeOfDay: string;
  beats: Array<{ kind: ScriptBeatKind; speaker?: string; text: string }>;
}

function serializeScenesToScriptText(scenes: readonly NormalizedImportScene[]): string {
  const blocks: string[] = [];
  for (const scene of scenes) {
    const loc = scene.locationName || scene.heading || scene.sceneCode || "場面";
    const header = scene.timeOfDay ? `○ ${loc}・${scene.timeOfDay}` : `○ ${loc}`;
    const lines: string[] = [header];
    for (const beat of scene.beats) {
      if (beat.kind === "dialogue") {
        const speaker = beat.speaker || "人物";
        lines.push(`${speaker}「${beat.text}」`);
      } else {
        lines.push(`（${beat.text}）`);
      }
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

function sceneKeyForMatch(locationName: string, heading: string, sceneCode: string): string {
  const primary = (locationName || heading || sceneCode).trim().toLowerCase();
  return primary;
}

function buildUniqueLocationName(baseName: string, usedLowerKeys: Set<string>): string {
  for (let n = 2; n < 1000; n += 1) {
    const suffix = ` (${n})`;
    const trimmed = baseName.slice(0, Math.max(1, MAX_FIELD_LEN - suffix.length));
    const candidate = `${trimmed}${suffix}`;
    if (!usedLowerKeys.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${baseName.slice(0, MAX_FIELD_LEN - 4)} (x)`;
}

export function planScriptBreakdownImport(
  currentScript: ScriptDocument | null,
  rawJson: string,
  duplicatePolicy: ScriptImportDuplicatePolicy,
): ScriptImportPlanResult {
  const fail = (error: string): ScriptImportPlanResult => ({
    shouldApply: false,
    mode: currentScript ? "revise" : "import",
    title: currentScript?.title ?? "取込脚本",
    rawText: null,
    addedScenes: 0,
    overwrittenScenes: 0,
    renamedScenes: 0,
    skippedScenes: 0,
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
  if (obj.schema !== SCRIPT_BREAKDOWN_PACK_SCHEMA) {
    return fail("対応していない脚本共有データ形式です。");
  }
  if (!Array.isArray(obj.scenes)) {
    return fail("場面一覧が正しく含まれていません。");
  }

  const title =
    stripScriptControlChars(obj.title, MAX_TITLE_LEN) || currentScript?.title || "取込脚本";
  let adjustedCount = 0;
  let skippedScenes = 0;
  const incomingScenes: NormalizedImportScene[] = [];

  for (const item of obj.scenes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      skippedScenes += 1;
      continue;
    }
    const rawScene = item as Record<string, unknown>;
    const rawCode = typeof rawScene.sceneCode === "string" ? rawScene.sceneCode : "";
    const rawHeading = typeof rawScene.heading === "string" ? rawScene.heading : "";
    const rawLoc = typeof rawScene.locationName === "string" ? rawScene.locationName : "";
    const rawTime = typeof rawScene.timeOfDay === "string" ? rawScene.timeOfDay : "";

    const sceneCode = stripScriptControlChars(rawCode, MAX_FIELD_LEN);
    const heading = stripScriptControlChars(rawHeading, MAX_FIELD_LEN);
    const locationName = stripScriptControlChars(rawLoc, MAX_FIELD_LEN) || heading || sceneCode;
    const timeOfDay = stripScriptControlChars(rawTime, MAX_FIELD_LEN);

    if (rawHeading.trim() !== heading && rawHeading.length > 0) adjustedCount += 1;
    if (rawLoc.trim() !== stripScriptControlChars(rawLoc, MAX_FIELD_LEN) && rawLoc.length > 0) {
      adjustedCount += 1;
    }
    if (rawTime.trim() !== timeOfDay && rawTime.length > 0) adjustedCount += 1;

    const rawBeats = Array.isArray(rawScene.beats) ? rawScene.beats : [];
    const beats: Array<{ kind: ScriptBeatKind; speaker?: string; text: string }> = [];

    for (const beatItem of rawBeats) {
      if (!beatItem || typeof beatItem !== "object" || Array.isArray(beatItem)) {
        adjustedCount += 1;
        continue;
      }
      const rawBeat = beatItem as Record<string, unknown>;
      let kind: ScriptBeatKind = "action";
      if (rawBeat.kind === "dialogue" || rawBeat.kind === "action") {
        kind = rawBeat.kind;
      } else {
        adjustedCount += 1;
      }
      const rawText = typeof rawBeat.text === "string" ? rawBeat.text : "";
      const text = stripScriptLineText(rawText, MAX_TEXT_LEN);
      if (rawText.trim() !== text && rawText.length > 0) adjustedCount += 1;
      if (!text) {
        adjustedCount += 1;
        continue;
      }
      if (kind === "dialogue") {
        const rawSpeaker = typeof rawBeat.speaker === "string" ? rawBeat.speaker : "";
        let speaker = stripScriptControlChars(rawSpeaker, MAX_FIELD_LEN);
        if (rawSpeaker.trim() !== speaker && rawSpeaker.length > 0) adjustedCount += 1;
        if (!speaker) {
          speaker = "人物";
          adjustedCount += 1;
        }
        beats.push({ kind, speaker, text });
      } else {
        beats.push({ kind, text });
      }
    }

    if (!locationName || beats.length === 0) {
      skippedScenes += 1;
      continue;
    }

    incomingScenes.push({
      sceneCode: sceneCode || `S${String(incomingScenes.length + 1).padStart(2, "0")}`,
      heading: heading || locationName,
      locationName,
      timeOfDay,
      beats,
    });
  }

  const mergedScenes: NormalizedImportScene[] = (currentScript?.scenes ?? []).map((scene) => ({
    sceneCode: scene.sceneCode,
    heading: scene.heading,
    locationName: scene.locationName,
    timeOfDay: scene.timeOfDay,
    beats: scene.beats.map((b) => ({
      kind: b.kind,
      ...(b.kind === "dialogue" && b.speakerName ? { speaker: b.speakerName } : {}),
      text: b.text,
    })),
  }));

  const usedKeys = new Set<string>();
  const keyToIdx = new Map<string, number>();
  mergedScenes.forEach((scene, idx) => {
    const key = sceneKeyForMatch(scene.locationName, scene.heading, scene.sceneCode);
    usedKeys.add(key);
    keyToIdx.set(key, idx);
    if (scene.sceneCode.trim()) usedKeys.add(scene.sceneCode.trim().toLowerCase());
  });

  let addedScenes = 0;
  let overwrittenScenes = 0;
  let renamedScenes = 0;

  for (const incoming of incomingScenes) {
    const locKey = sceneKeyForMatch(incoming.locationName, incoming.heading, incoming.sceneCode);
    const existingIdx = keyToIdx.get(locKey);
    if (existingIdx !== undefined) {
      if (duplicatePolicy === "skip") {
        skippedScenes += 1;
        continue;
      }
      if (duplicatePolicy === "overwrite") {
        mergedScenes[existingIdx] = incoming;
        overwrittenScenes += 1;
        continue;
      }
      const uniqueLoc = buildUniqueLocationName(incoming.locationName, usedKeys);
      const renamedScene: NormalizedImportScene = {
        ...incoming,
        locationName: uniqueLoc,
        heading: uniqueLoc,
      };
      const newKey = uniqueLoc.toLowerCase();
      usedKeys.add(newKey);
      keyToIdx.set(newKey, mergedScenes.length);
      mergedScenes.push(renamedScene);
      renamedScenes += 1;
      continue;
    }
    usedKeys.add(locKey);
    keyToIdx.set(locKey, mergedScenes.length);
    mergedScenes.push(incoming);
    addedScenes += 1;
  }

  const changed = addedScenes + overwrittenScenes + renamedScenes > 0;
  const adjustSuffix = adjustedCount > 0 ? `（安全補正 ${adjustedCount}項目）` : "";
  const summary = `追加 ${addedScenes}場面 / 上書き ${overwrittenScenes}場面 / 別名追加 ${renamedScenes}場面 / スキップ ${skippedScenes}場面${adjustSuffix}`;

  return {
    shouldApply: changed,
    mode: currentScript ? "revise" : "import",
    title: currentScript?.title ?? title,
    rawText: changed ? serializeScenesToScriptText(mergedScenes) : null,
    addedScenes,
    overwrittenScenes,
    renamedScenes,
    skippedScenes,
    adjustedCount,
    summary,
    error: null,
  };
}
