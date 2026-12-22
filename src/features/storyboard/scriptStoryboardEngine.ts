import type { WorldBibleEntry } from "../bible/worldBibleEngine";
import type {
  CreateStoryboardCutInput,
  StoryboardCharacterAppearance,
  StoryboardCut,
  StoryboardRoughMotif,
  StoryboardStoryContext,
} from "./storyboardEngine";

export type ScriptBeatKind = "dialogue" | "action";

export interface ScriptCharacterBinding {
  speakerName: string;
  bibleEntryId?: string;
}

export interface ScriptBeat {
  readonly beatId: string;
  kind: ScriptBeatKind;
  speakerName?: string;
  speakerBibleEntryId?: string;
  text: string;
  revisionNumber: number;
}

export interface ScriptScene {
  readonly sceneId: string;
  sceneCode: string;
  heading: string;
  locationName: string;
  locationBibleEntryId?: string;
  timeOfDay: string;
  characterBindings: ScriptCharacterBinding[];
  beats: ScriptBeat[];
}

export interface ScriptDocument {
  readonly scriptId: string;
  title: string;
  revisionNumber: number;
  rawText: string;
  updatedAtIso: string;
  scenes: ScriptScene[];
}

export interface StoryboardScriptLink {
  scriptId: string;
  sceneId: string;
  beatIds: string[];
  syncedRevision: number;
  /** True when dialogue has been explicitly approved/locked against overwrite. */
  dialogueApproved: boolean;
  /** True when director has written/edited custom direction notes that must never be overwritten. */
  customDirectionNoteProtected: boolean;
  /** Last synced or reviewed script dialogue text for diff computation. */
  syncedDialogueText?: string;
  /** Last synced or reviewed script action text for diff computation. */
  syncedActionText?: string;
  /** Last synced or reviewed scene location name. */
  syncedLocationName?: string;
  /** Last synced or reviewed scene time of day. */
  syncedTimeOfDay?: string;
  /** Snapshot of initial script-provided direction notes (empty by default) to detect manual edits. */
  initialScriptDirectionNotes?: string;
  /** Last revision number the director explicitly reviewed (applied or rejected). */
  lastReviewedRevision?: number;
}

export interface ScriptBeatCutRef {
  readonly cutId: string;
  readonly cutCode: string;
  readonly cutTitle: string;
  readonly dialogueApproved: boolean;
}

export interface UnusedScriptBeatEntry {
  readonly sceneId: string;
  readonly sceneCode: string;
  readonly heading: string;
  readonly beat: ScriptBeat;
  readonly isNewInLatestRevision: boolean;
}

export interface ScriptFieldDiff {
  readonly field: "dialogue" | "action" | "location" | "timeOfDay";
  readonly labelJa: string;
  readonly before: string;
  readonly after: string;
}

export interface ScriptCutRevisionImpact {
  readonly cutId: string;
  readonly cutCode: string;
  readonly cutTitle: string;
  readonly sceneId: string;
  readonly sceneCode: string;
  readonly sceneHeading: string;
  readonly beatIds: readonly string[];
  readonly syncedRevision: number;
  readonly latestRevision: number;
  readonly diffs: readonly ScriptFieldDiff[];
  readonly dialogueChanged: boolean;
  readonly actionChanged: boolean;
  readonly stageChanged: boolean;
  readonly missingBeatIds: readonly string[];
  readonly isApprovedProtected: boolean;
  readonly hasCustomDirectionNotes: boolean;
  readonly defaultSelectedForApply: boolean;
  readonly currentDialogue: string;
  readonly proposedDialogue: string;
  readonly currentDirectionNotes: string;
  readonly proposedActionText: string;
  readonly currentLocation: string;
  readonly proposedLocation: string;
  readonly currentTimeOfDay: string;
  readonly proposedTimeOfDay: string;
}

export interface ScriptRevisionImpactSummary {
  readonly scriptId: string;
  readonly revisionNumber: number;
  readonly impactedCuts: readonly ScriptCutRevisionImpact[];
  readonly unusedBeats: readonly UnusedScriptBeatEntry[];
  readonly protectedCutCount: number;
  readonly totalLinkedCutCount: number;
}

export interface ScriptCutApplyDecision {
  readonly cutId: string;
  readonly decision: "apply" | "reject";
  /**
   * Explicit opt-in required to overwrite dialogue on an approved-protected cut.
   * Without this flag, approved-protected cuts are never overwritten.
   */
  readonly allowOverwriteApproved?: boolean;
  /** Whether to update stage metadata (location/time/storyContext). Defaults to true on "apply". */
  readonly applyStageMeta?: boolean;
}

export interface ApplyScriptUpdatesResult {
  readonly cuts: StoryboardCut[];
  readonly appliedCutIds: readonly string[];
  readonly rejectedCutIds: readonly string[];
  readonly skippedProtectedCutIds: readonly string[];
}

export interface ResolvedCutScriptSource {
  readonly cutId: string;
  readonly cutCode: string;
  readonly scriptId: string;
  readonly sceneId: string;
  readonly scene: ScriptScene | null;
  readonly beats: readonly ScriptBeat[];
  readonly missingBeatIds: readonly string[];
  readonly isAvailable: boolean;
}

const DEFAULT_SCRIPT_ID = "script_default_main";

let scriptIdCounter = 0;

function generateStableId(prefix: string): string {
  scriptIdCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${scriptIdCounter.toString(36)}`;
}

function normalizeLookupName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replaceAll("　", " ")
    .replace(/\s+/g, " ")
    .replace(/[（(][^）)]*[）)]/g, "")
    .trim();
}

export function cloneStoryboardScriptLink(
  link: StoryboardScriptLink | null | undefined,
): StoryboardScriptLink | null {
  if (!link) return null;
  return {
    ...link,
    beatIds: [...link.beatIds],
  };
}

export function normalizeStoryboardScriptLink(raw: unknown): StoryboardScriptLink | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const scriptId = typeof obj.scriptId === "string" ? obj.scriptId.trim() : "";
  const sceneId = typeof obj.sceneId === "string" ? obj.sceneId.trim() : "";
  if (!scriptId || !sceneId) return null;

  const beatIds = Array.isArray(obj.beatIds)
    ? Array.from(
        new Set(
          obj.beatIds
            .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
            .map((item) => item.trim()),
        ),
      )
    : [];

  return {
    scriptId,
    sceneId,
    beatIds,
    syncedRevision:
      typeof obj.syncedRevision === "number" && Number.isFinite(obj.syncedRevision)
        ? Math.max(1, Math.round(obj.syncedRevision))
        : 1,
    dialogueApproved: Boolean(obj.dialogueApproved),
    customDirectionNoteProtected: Boolean(obj.customDirectionNoteProtected),
    syncedDialogueText:
      typeof obj.syncedDialogueText === "string" ? obj.syncedDialogueText : undefined,
    syncedActionText: typeof obj.syncedActionText === "string" ? obj.syncedActionText : undefined,
    syncedLocationName:
      typeof obj.syncedLocationName === "string" ? obj.syncedLocationName : undefined,
    syncedTimeOfDay: typeof obj.syncedTimeOfDay === "string" ? obj.syncedTimeOfDay : undefined,
    initialScriptDirectionNotes:
      typeof obj.initialScriptDirectionNotes === "string"
        ? obj.initialScriptDirectionNotes
        : undefined,
    lastReviewedRevision:
      typeof obj.lastReviewedRevision === "number" && Number.isFinite(obj.lastReviewedRevision)
        ? Math.max(1, Math.round(obj.lastReviewedRevision))
        : undefined,
  };
}

export function cloneScriptBeat(beat: ScriptBeat): ScriptBeat {
  return { ...beat };
}

export function cloneScriptScene(scene: ScriptScene): ScriptScene {
  return {
    ...scene,
    characterBindings: scene.characterBindings.map((binding) => ({ ...binding })),
    beats: scene.beats.map(cloneScriptBeat),
  };
}

export function cloneScriptDocument(doc: ScriptDocument): ScriptDocument {
  return {
    ...doc,
    scenes: doc.scenes.map(cloneScriptScene),
  };
}

export function normalizeScriptDocument(raw: unknown): ScriptDocument | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const scriptId =
    typeof obj.scriptId === "string" && obj.scriptId.trim()
      ? obj.scriptId.trim()
      : DEFAULT_SCRIPT_ID;
  const scenesRaw = Array.isArray(obj.scenes) ? obj.scenes : null;
  if (!scenesRaw) return null;

  const scenes: ScriptScene[] = [];
  const seenSceneIds = new Set<string>();

  for (let sIdx = 0; sIdx < scenesRaw.length; sIdx += 1) {
    const rawScene = scenesRaw[sIdx];
    if (!rawScene || typeof rawScene !== "object") continue;
    const sObj = rawScene as Record<string, unknown>;
    const sceneId =
      typeof sObj.sceneId === "string" && sObj.sceneId.trim()
        ? sObj.sceneId.trim()
        : `scene_restored_${sIdx + 1}`;
    if (seenSceneIds.has(sceneId)) continue;
    seenSceneIds.add(sceneId);

    const sceneCode =
      typeof sObj.sceneCode === "string" && sObj.sceneCode.trim()
        ? sObj.sceneCode.trim()
        : `S-${String(sIdx + 1).padStart(2, "0")}`;
    const locationName =
      typeof sObj.locationName === "string" ? sObj.locationName.trim() : "場所未設定";
    const timeOfDay = typeof sObj.timeOfDay === "string" ? sObj.timeOfDay.trim() : "";
    const heading =
      typeof sObj.heading === "string" && sObj.heading.trim()
        ? sObj.heading.trim()
        : formatSceneHeading(locationName, timeOfDay);

    const characterBindings: ScriptCharacterBinding[] = Array.isArray(sObj.characterBindings)
      ? sObj.characterBindings
          .filter((item): item is Record<string, unknown> =>
            Boolean(item && typeof item === "object"),
          )
          .map((item) => ({
            speakerName: typeof item.speakerName === "string" ? item.speakerName.trim() : "",
            bibleEntryId:
              typeof item.bibleEntryId === "string" && item.bibleEntryId.trim()
                ? item.bibleEntryId.trim()
                : undefined,
          }))
          .filter((item) => item.speakerName.length > 0)
      : [];

    const beats: ScriptBeat[] = [];
    const seenBeatIds = new Set<string>();
    const beatsRaw = Array.isArray(sObj.beats) ? sObj.beats : [];
    for (let bIdx = 0; bIdx < beatsRaw.length; bIdx += 1) {
      const rawBeat = beatsRaw[bIdx];
      if (!rawBeat || typeof rawBeat !== "object") continue;
      const bObj = rawBeat as Record<string, unknown>;
      const beatId =
        typeof bObj.beatId === "string" && bObj.beatId.trim()
          ? bObj.beatId.trim()
          : `beat_${sceneId}_${bIdx + 1}`;
      if (seenBeatIds.has(beatId)) continue;
      seenBeatIds.add(beatId);
      const kind: ScriptBeatKind = bObj.kind === "dialogue" ? "dialogue" : "action";
      const text = typeof bObj.text === "string" ? bObj.text.trim() : "";
      if (!text) continue;
      beats.push({
        beatId,
        kind,
        speakerName:
          kind === "dialogue" && typeof bObj.speakerName === "string" && bObj.speakerName.trim()
            ? bObj.speakerName.trim()
            : undefined,
        speakerBibleEntryId:
          kind === "dialogue" &&
          typeof bObj.speakerBibleEntryId === "string" &&
          bObj.speakerBibleEntryId.trim()
            ? bObj.speakerBibleEntryId.trim()
            : undefined,
        text,
        revisionNumber:
          typeof bObj.revisionNumber === "number" && Number.isFinite(bObj.revisionNumber)
            ? Math.max(1, Math.round(bObj.revisionNumber))
            : 1,
      });
    }

    scenes.push({
      sceneId,
      sceneCode,
      heading,
      locationName,
      locationBibleEntryId:
        typeof sObj.locationBibleEntryId === "string" && sObj.locationBibleEntryId.trim()
          ? sObj.locationBibleEntryId.trim()
          : undefined,
      timeOfDay,
      characterBindings,
      beats,
    });
  }

  const revisionNumber =
    typeof obj.revisionNumber === "number" && Number.isFinite(obj.revisionNumber)
      ? Math.max(1, Math.round(obj.revisionNumber))
      : 1;

  const doc: ScriptDocument = {
    scriptId,
    title: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "本編脚本",
    revisionNumber,
    rawText: typeof obj.rawText === "string" ? obj.rawText : "",
    updatedAtIso:
      typeof obj.updatedAtIso === "string" && obj.updatedAtIso.trim()
        ? obj.updatedAtIso
        : "2026-12-22T09:00:00.000Z",
    scenes,
  };

  if (!doc.rawText.trim() && doc.scenes.length > 0) {
    doc.rawText = serializeScriptDocumentToText(doc);
  }
  return doc;
}

export function formatSceneHeading(locationName: string, timeOfDay: string): string {
  const loc = locationName.trim() || "場所未設定";
  const time = timeOfDay.trim();
  return time ? `○ ${loc}・${time}` : `○ ${loc}`;
}

export function serializeScriptDocumentToText(doc: ScriptDocument): string {
  const blocks: string[] = [];
  for (const scene of doc.scenes) {
    const lines: string[] = [
      scene.heading || formatSceneHeading(scene.locationName, scene.timeOfDay),
    ];
    for (const beat of scene.beats) {
      if (beat.kind === "dialogue") {
        const speaker = beat.speakerName?.trim() || "話者";
        lines.push(`${speaker}「${beat.text}」`);
      } else {
        lines.push(`（${beat.text}）`);
      }
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

interface ParsedSceneHeading {
  sceneCode?: string;
  heading: string;
  locationName: string;
  timeOfDay: string;
}

const TIME_OF_DAY_HINT_RE =
  /(朝|早朝|午前|昼|正午|午後|夕方|夕暮れ|黄昏|日没|夜|深夜|未明|回想|現在|過去|年前|翌日|同夜|同朝|DAY|NIGHT|DUSK|DAWN|MORNING|EVENING)/i;

function splitLocationAndTime(body: string): { locationName: string; timeOfDay: string } {
  const cleaned = body.trim();
  if (!cleaned) return { locationName: "場所未設定", timeOfDay: "" };

  // Pattern 1: 場所・時間帯 / 場所／時間帯 / 場所 / 時間帯 / 場所 - 時間帯
  const sepParts = cleaned
    .split(/\s*(?:・|／|\/|\s+-\s+|\s+—\s+|\s+–\s+)\s*/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (sepParts.length >= 2) {
    const lastPart = sepParts[sepParts.length - 1];
    const rest = sepParts.slice(0, -1).join("・");
    if (TIME_OF_DAY_HINT_RE.test(lastPart) || sepParts.length === 2) {
      return {
        locationName: rest,
        timeOfDay: lastPart,
      };
    }
  }

  // Pattern 2: 場所（時間帯） or 場所(時間帯)
  const trailingParenMatch = cleaned.match(/^(.+?)\s*[（(]([^）)]+)[）)]\s*$/);
  if (trailingParenMatch && TIME_OF_DAY_HINT_RE.test(trailingParenMatch[2])) {
    return {
      locationName: trailingParenMatch[1].trim(),
      timeOfDay: trailingParenMatch[2].trim(),
    };
  }

  return { locationName: cleaned, timeOfDay: "" };
}

function tryParseSceneHeading(line: string): ParsedSceneHeading | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  // Strip optional markdown heading prefix (# / ## / ###)
  const withoutMd = trimmed.replace(/^#{1,4}\s+/, "").trim();

  // Pattern 1: ○ / ◯ / 〇 / ● / ◎ heading
  const circleMatch = withoutMd.match(/^[○◯〇●◎]\s*(.+)$/);
  if (circleMatch) {
    const rest = circleMatch[1].trim();
    const codePrefix = rest.match(/^(S-\d+)\s*[:：]?\s*(.+)$/i);
    if (codePrefix) {
      const { locationName, timeOfDay } = splitLocationAndTime(codePrefix[2]);
      return {
        sceneCode: codePrefix[1].toUpperCase(),
        heading: `○ ${codePrefix[2].trim()}`,
        locationName,
        timeOfDay,
      };
    }
    const { locationName, timeOfDay } = splitLocationAndTime(rest);
    return {
      heading: `○ ${rest}`,
      locationName,
      timeOfDay,
    };
  }

  // Pattern 2: S-01 / 第1場 / シーン1 / Scene 1
  const codeMatch = withoutMd.match(
    /^(?:(S-\d+)|第\s*(\d+)\s*場|(?:シーン|SCENE)\s*(\d+))\s*[:：・\s]\s*(.+)$/i,
  );
  if (codeMatch) {
    const sceneCode = codeMatch[1]
      ? codeMatch[1].toUpperCase()
      : `S-${String(Number.parseInt(codeMatch[2] || codeMatch[3], 10)).padStart(2, "0")}`;
    const rest = codeMatch[4].trim();
    const { locationName, timeOfDay } = splitLocationAndTime(rest);
    return {
      sceneCode,
      heading: `○ ${rest}`,
      locationName,
      timeOfDay,
    };
  }

  // Pattern 3: INT. / EXT.
  const intExtMatch = withoutMd.match(/^(INT\.|EXT\.|INT\/EXT\.)\s*(.+)$/i);
  if (intExtMatch) {
    const rest = intExtMatch[2].trim();
    const { locationName, timeOfDay } = splitLocationAndTime(rest);
    return {
      heading: `○ ${rest}`,
      locationName,
      timeOfDay,
    };
  }

  return null;
}

interface ParsedBeatLine {
  kind: ScriptBeatKind;
  speakerName?: string;
  text: string;
}

function parseScriptBeatLine(line: string, lastSpeaker?: string): ParsedBeatLine | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed === "---" || trimmed.startsWith("//")) return null;

  // Dialogue: 話者（感情）「セリフ」 or 話者「セリフ」 or 話者『セリフ』
  const bracketMatch = trimmed.match(
    /^([^\s「」『』（）()：:【】]{1,24})(?:\s*[（(]([^）)]+)[）)])?\s*[「『](.+)[」』]$/,
  );
  if (bracketMatch) {
    const speakerName = bracketMatch[1].trim();
    const cue = bracketMatch[2]?.trim();
    const body = bracketMatch[3].trim();
    return {
      kind: "dialogue",
      speakerName,
      text: cue ? `（${cue}）${body}` : body,
    };
  }

  // Dialogue: 【話者】セリフ
  const squareSpeakerMatch = trimmed.match(/^【([^】]{1,24})】\s*(.+)$/);
  if (squareSpeakerMatch) {
    const speakerName = squareSpeakerMatch[1].trim();
    const body = squareSpeakerMatch[2].trim().replace(/^[「『](.*)[」』]$/, "$1");
    if (body) {
      return {
        kind: "dialogue",
        speakerName,
        text: body,
      };
    }
  }

  // Dialogue: 話者：セリフ or 話者: セリフ
  const colonMatch = trimmed.match(/^([^\s「」『』（）()：:]{1,20})\s*[:：]\s*(.+)$/);
  if (colonMatch && !/^https?$/i.test(colonMatch[1])) {
    const speakerName = colonMatch[1].trim();
    const body = colonMatch[2].trim().replace(/^[「『](.*)[」』]$/, "$1");
    if (body) {
      return {
        kind: "dialogue",
        speakerName,
        text: body,
      };
    }
  }

  // Standalone 「セリフ」 inheriting previous speaker
  const bareQuoteMatch = trimmed.match(/^[「『](.+)[」』]$/);
  if (bareQuoteMatch) {
    return {
      kind: "dialogue",
      speakerName: lastSpeaker || "話者未指定",
      text: bareQuoteMatch[1].trim(),
    };
  }

  // Stage direction / Action: （ト書き） or (ト書き) or plain narrative
  const parenActionMatch = trimmed.match(/^[（(](.+)[）)]$/);
  if (parenActionMatch) {
    return {
      kind: "action",
      text: parenActionMatch[1].trim(),
    };
  }

  return {
    kind: "action",
    text: trimmed,
  };
}

function findMatchingBibleEntry(
  name: string,
  preferredKind: "character" | "location",
  bibleEntries: readonly WorldBibleEntry[],
): WorldBibleEntry | undefined {
  const target = normalizeLookupName(name);
  if (!target) return undefined;

  const preferredPool = bibleEntries.filter((entry) => entry.kind === preferredKind);
  const pools = [preferredPool, bibleEntries];

  for (const pool of pools) {
    // 1. Exact title match
    const exact = pool.find((entry) => normalizeLookupName(entry.title) === target);
    if (exact) return exact;

    // 2. Substring match (e.g. speaker "アオイ" <-> bible entry "主人公 アオイ")
    if (target.length >= 2) {
      const partial = pool.find((entry) => {
        const entryKey = normalizeLookupName(entry.title);
        return entryKey.length >= 2 && (entryKey.includes(target) || target.includes(entryKey));
      });
      if (partial) return partial;
    }
  }

  return undefined;
}

function syncSceneCharacterBindings(
  scene: ScriptScene,
  bibleEntries: readonly WorldBibleEntry[] = [],
): ScriptScene {
  const existingBySpeaker = new Map<string, string | undefined>();
  for (const binding of scene.characterBindings) {
    existingBySpeaker.set(binding.speakerName, binding.bibleEntryId);
  }

  const orderedSpeakers: string[] = [];
  const seenSpeakers = new Set<string>();

  for (const beat of scene.beats) {
    if (beat.kind === "dialogue" && beat.speakerName) {
      if (!seenSpeakers.has(beat.speakerName)) {
        seenSpeakers.add(beat.speakerName);
        orderedSpeakers.push(beat.speakerName);
      }
      if (beat.speakerBibleEntryId && !existingBySpeaker.get(beat.speakerName)) {
        existingBySpeaker.set(beat.speakerName, beat.speakerBibleEntryId);
      }
    }
  }
  for (const binding of scene.characterBindings) {
    if (!seenSpeakers.has(binding.speakerName)) {
      seenSpeakers.add(binding.speakerName);
      orderedSpeakers.push(binding.speakerName);
    }
  }

  const nextBindings: ScriptCharacterBinding[] = orderedSpeakers.map((speakerName) => {
    const existingId = existingBySpeaker.get(speakerName);
    const resolvedId =
      existingId ?? findMatchingBibleEntry(speakerName, "character", bibleEntries)?.entryId;
    return {
      speakerName,
      bibleEntryId: resolvedId,
    };
  });

  const bindingMap = new Map(nextBindings.map((b) => [b.speakerName, b.bibleEntryId]));
  const nextBeats = scene.beats.map((beat) =>
    beat.kind === "dialogue" && beat.speakerName
      ? {
          ...beat,
          speakerBibleEntryId: beat.speakerBibleEntryId ?? bindingMap.get(beat.speakerName),
        }
      : { ...beat },
  );

  const locationBibleEntryId =
    scene.locationBibleEntryId ??
    findMatchingBibleEntry(scene.locationName, "location", bibleEntries)?.entryId;

  return {
    ...scene,
    locationBibleEntryId,
    characterBindings: nextBindings,
    beats: nextBeats,
  };
}

export function autoBindScriptToWorldBible(
  doc: ScriptDocument,
  bibleEntries: readonly WorldBibleEntry[],
): ScriptDocument {
  if (bibleEntries.length === 0) return cloneScriptDocument(doc);
  return {
    ...doc,
    scenes: doc.scenes.map((scene) => syncSceneCharacterBindings(scene, bibleEntries)),
  };
}

export function parseJapaneseScriptText(
  rawText: string,
  options?: {
    scriptId?: string;
    title?: string;
    revisionNumber?: number;
    bibleEntries?: readonly WorldBibleEntry[];
    nowIso?: string;
  },
): ScriptDocument {
  const revisionNumber = Math.max(1, Math.round(options?.revisionNumber ?? 1));
  const scriptId = options?.scriptId?.trim() || generateStableId("script");
  const lines = rawText.replaceAll("\r\n", "\n").split("\n");

  const scenes: ScriptScene[] = [];
  let currentScene: ScriptScene | null = null;
  let lastSpeaker: string | undefined;

  const ensureScene = (): ScriptScene => {
    if (currentScene) return currentScene;
    const sceneCode = `S-${String(scenes.length + 1).padStart(2, "0")}`;
    currentScene = {
      sceneId: generateStableId("scene"),
      sceneCode,
      heading: `○ 場面${scenes.length + 1}`,
      locationName: `場面${scenes.length + 1}`,
      timeOfDay: "",
      characterBindings: [],
      beats: [],
    };
    scenes.push(currentScene);
    return currentScene;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const heading = tryParseSceneHeading(trimmed);
    if (heading) {
      const sceneCode = heading.sceneCode || `S-${String(scenes.length + 1).padStart(2, "0")}`;
      currentScene = {
        sceneId: generateStableId("scene"),
        sceneCode,
        heading: heading.heading,
        locationName: heading.locationName,
        timeOfDay: heading.timeOfDay,
        characterBindings: [],
        beats: [],
      };
      scenes.push(currentScene);
      lastSpeaker = undefined;
      continue;
    }

    const parsedBeat = parseScriptBeatLine(trimmed, lastSpeaker);
    if (!parsedBeat) continue;

    const targetScene = ensureScene();
    if (parsedBeat.kind === "dialogue" && parsedBeat.speakerName) {
      lastSpeaker = parsedBeat.speakerName;
    }

    targetScene.beats.push({
      beatId: generateStableId("beat"),
      kind: parsedBeat.kind,
      speakerName: parsedBeat.speakerName,
      text: parsedBeat.text,
      revisionNumber,
    });
  }

  const bibleEntries = options?.bibleEntries ?? [];
  const boundScenes = scenes.map((scene) => syncSceneCharacterBindings(scene, bibleEntries));

  return {
    scriptId,
    title: options?.title?.trim() || "本編脚本",
    revisionNumber,
    rawText,
    updatedAtIso: options?.nowIso ?? new Date().toISOString(),
    scenes: boundScenes,
  };
}

function alignBeatsPreservingIds(
  prevBeats: readonly ScriptBeat[],
  parsedBeats: readonly ScriptBeat[],
  nextRevision: number,
): ScriptBeat[] {
  const usedPrevIndexes = new Set<number>();
  const matchedPrevByNewIdx = new Map<number, ScriptBeat>();

  // Pass 1: exact match (kind + speakerName + text) -> unchanged beat keeps its previous revisionNumber
  for (let i = 0; i < parsedBeats.length; i += 1) {
    const candidate = parsedBeats[i];
    const matchIdx = prevBeats.findIndex(
      (prev, pIdx) =>
        !usedPrevIndexes.has(pIdx) &&
        prev.kind === candidate.kind &&
        (prev.speakerName ?? "") === (candidate.speakerName ?? "") &&
        prev.text === candidate.text,
    );
    if (matchIdx >= 0) {
      usedPrevIndexes.add(matchIdx);
      matchedPrevByNewIdx.set(i, prevBeats[matchIdx]);
    }
  }

  // Pass 2: same kind + same speakerName (edited dialogue text) -> preserve beatId, bump revisionNumber
  for (let i = 0; i < parsedBeats.length; i += 1) {
    if (matchedPrevByNewIdx.has(i)) continue;
    const candidate = parsedBeats[i];
    let bestIdx = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let pIdx = 0; pIdx < prevBeats.length; pIdx += 1) {
      if (usedPrevIndexes.has(pIdx)) continue;
      const prev = prevBeats[pIdx];
      if (prev.kind !== candidate.kind) continue;
      if ((prev.speakerName ?? "") !== (candidate.speakerName ?? "")) continue;
      const dist = Math.abs(pIdx - i);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = pIdx;
      }
    }
    if (bestIdx >= 0) {
      usedPrevIndexes.add(bestIdx);
      matchedPrevByNewIdx.set(i, prevBeats[bestIdx]);
    }
  }

  // Pass 3: same kind at nearest unmatched index (e.g. speaker renamed or action rewritten)
  for (let i = 0; i < parsedBeats.length; i += 1) {
    if (matchedPrevByNewIdx.has(i)) continue;
    const candidate = parsedBeats[i];
    let bestIdx = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let pIdx = 0; pIdx < prevBeats.length; pIdx += 1) {
      if (usedPrevIndexes.has(pIdx)) continue;
      if (prevBeats[pIdx].kind !== candidate.kind) continue;
      const dist = Math.abs(pIdx - i);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = pIdx;
      }
    }
    if (bestIdx >= 0) {
      usedPrevIndexes.add(bestIdx);
      matchedPrevByNewIdx.set(i, prevBeats[bestIdx]);
    }
  }

  return parsedBeats.map((candidate, idx) => {
    const matched = matchedPrevByNewIdx.get(idx);
    if (!matched) {
      return {
        ...candidate,
        revisionNumber: nextRevision,
      };
    }
    const unchanged =
      matched.kind === candidate.kind &&
      (matched.speakerName ?? "") === (candidate.speakerName ?? "") &&
      matched.text === candidate.text;
    return {
      beatId: matched.beatId,
      kind: candidate.kind,
      speakerName: candidate.speakerName,
      speakerBibleEntryId:
        candidate.speakerName === matched.speakerName
          ? (matched.speakerBibleEntryId ?? candidate.speakerBibleEntryId)
          : candidate.speakerBibleEntryId,
      text: candidate.text,
      revisionNumber: unchanged ? matched.revisionNumber : nextRevision,
    };
  });
}

/**
 * Parses revised script text while preserving immutable sceneId / beatId and manual World Bible
 * bindings so linked storyboard cuts accurately detect diffs without losing provenance.
 */
export function reviseScriptDocumentFromText(
  previousDoc: ScriptDocument | null,
  newRawText: string,
  options?: {
    title?: string;
    bibleEntries?: readonly WorldBibleEntry[];
    nowIso?: string;
  },
): ScriptDocument {
  const bibleEntries = options?.bibleEntries ?? [];
  if (!previousDoc) {
    return parseJapaneseScriptText(newRawText, {
      title: options?.title,
      revisionNumber: 1,
      bibleEntries,
      nowIso: options?.nowIso,
    });
  }

  const nextRevision = previousDoc.revisionNumber + 1;
  const freshParsed = parseJapaneseScriptText(newRawText, {
    scriptId: previousDoc.scriptId,
    title: options?.title ?? previousDoc.title,
    revisionNumber: nextRevision,
    bibleEntries,
    nowIso: options?.nowIso,
  });

  const usedPrevScenes = new Set<number>();
  const matchedPrevSceneByNewIdx = new Map<number, ScriptScene>();

  // Match scenes by sceneCode or locationName first, then positional fallback
  for (let i = 0; i < freshParsed.scenes.length; i += 1) {
    const candidate = freshParsed.scenes[i];
    const matchIdx = previousDoc.scenes.findIndex(
      (prev, pIdx) =>
        !usedPrevScenes.has(pIdx) &&
        (prev.sceneCode === candidate.sceneCode ||
          normalizeLookupName(prev.locationName) === normalizeLookupName(candidate.locationName)),
    );
    if (matchIdx >= 0) {
      usedPrevScenes.add(matchIdx);
      matchedPrevSceneByNewIdx.set(i, previousDoc.scenes[matchIdx]);
    }
  }
  for (let i = 0; i < freshParsed.scenes.length; i += 1) {
    if (matchedPrevSceneByNewIdx.has(i)) continue;
    if (i < previousDoc.scenes.length && !usedPrevScenes.has(i)) {
      usedPrevScenes.add(i);
      matchedPrevSceneByNewIdx.set(i, previousDoc.scenes[i]);
    }
  }

  const alignedScenes = freshParsed.scenes.map((candidate, idx) => {
    const prevScene = matchedPrevSceneByNewIdx.get(idx);
    if (!prevScene) {
      return syncSceneCharacterBindings(candidate, bibleEntries);
    }

    const alignedBeats = alignBeatsPreservingIds(prevScene.beats, candidate.beats, nextRevision);
    const prevBindingsMap = new Map(
      prevScene.characterBindings.map((b) => [b.speakerName, b.bibleEntryId]),
    );
    const mergedBindings: ScriptCharacterBinding[] = candidate.characterBindings.map((b) => ({
      speakerName: b.speakerName,
      bibleEntryId: prevBindingsMap.get(b.speakerName) ?? b.bibleEntryId,
    }));
    for (const prevBinding of prevScene.characterBindings) {
      if (!mergedBindings.some((b) => b.speakerName === prevBinding.speakerName)) {
        mergedBindings.push({ ...prevBinding });
      }
    }

    const locationChanged =
      normalizeLookupName(prevScene.locationName) !== normalizeLookupName(candidate.locationName);
    const preservedLocationBibleId = locationChanged
      ? candidate.locationBibleEntryId
      : (prevScene.locationBibleEntryId ?? candidate.locationBibleEntryId);

    return syncSceneCharacterBindings(
      {
        sceneId: prevScene.sceneId,
        sceneCode: candidate.sceneCode,
        heading: candidate.heading,
        locationName: candidate.locationName,
        locationBibleEntryId: preservedLocationBibleId,
        timeOfDay: candidate.timeOfDay,
        characterBindings: mergedBindings,
        beats: alignedBeats,
      },
      bibleEntries,
    );
  });

  return {
    scriptId: previousDoc.scriptId,
    title: options?.title?.trim() || previousDoc.title,
    revisionNumber: nextRevision,
    rawText: newRawText,
    updatedAtIso: options?.nowIso ?? new Date().toISOString(),
    scenes: alignedScenes,
  };
}

export function bindScriptSceneLocation(
  doc: ScriptDocument,
  sceneId: string,
  bibleEntryId?: string,
): ScriptDocument {
  const cleanId = bibleEntryId?.trim() || undefined;
  return {
    ...doc,
    scenes: doc.scenes.map((scene) =>
      scene.sceneId === sceneId
        ? {
            ...cloneScriptScene(scene),
            locationBibleEntryId: cleanId,
          }
        : cloneScriptScene(scene),
    ),
  };
}

export function bindScriptSceneCharacter(
  doc: ScriptDocument,
  sceneId: string,
  speakerName: string,
  bibleEntryId?: string,
): ScriptDocument {
  const cleanSpeaker = speakerName.trim();
  const cleanId = bibleEntryId?.trim() || undefined;
  if (!cleanSpeaker) return cloneScriptDocument(doc);

  return {
    ...doc,
    scenes: doc.scenes.map((scene) => {
      if (scene.sceneId !== sceneId) return cloneScriptScene(scene);
      const cloned = cloneScriptScene(scene);
      const existing = cloned.characterBindings.find((b) => b.speakerName === cleanSpeaker);
      if (existing) {
        existing.bibleEntryId = cleanId;
      } else {
        cloned.characterBindings.push({ speakerName: cleanSpeaker, bibleEntryId: cleanId });
      }
      cloned.beats = cloned.beats.map((beat) =>
        beat.kind === "dialogue" && beat.speakerName === cleanSpeaker
          ? { ...beat, speakerBibleEntryId: cleanId }
          : beat,
      );
      return cloned;
    }),
  };
}

export function updateScriptBeatText(
  doc: ScriptDocument,
  sceneId: string,
  beatId: string,
  nextText: string,
  options?: { speakerName?: string; nowIso?: string },
): ScriptDocument {
  const trimmedText = nextText.trim();
  if (!trimmedText) return cloneScriptDocument(doc);
  const nextRevision = doc.revisionNumber + 1;
  const nextDoc: ScriptDocument = {
    ...cloneScriptDocument(doc),
    revisionNumber: nextRevision,
    updatedAtIso: options?.nowIso ?? new Date().toISOString(),
    scenes: doc.scenes.map((scene) => {
      if (scene.sceneId !== sceneId) return cloneScriptScene(scene);
      const cloned = cloneScriptScene(scene);
      cloned.beats = cloned.beats.map((beat) => {
        if (beat.beatId !== beatId) return beat;
        const nextSpeaker =
          beat.kind === "dialogue" && options?.speakerName !== undefined
            ? options.speakerName.trim() || beat.speakerName
            : beat.speakerName;
        return {
          ...beat,
          speakerName: nextSpeaker,
          text: trimmedText,
          revisionNumber: nextRevision,
        };
      });
      return syncSceneCharacterBindings(cloned);
    }),
  };
  nextDoc.rawText = serializeScriptDocumentToText(nextDoc);
  return nextDoc;
}

export function updateScriptSceneMeta(
  doc: ScriptDocument,
  sceneId: string,
  patch: { locationName?: string; timeOfDay?: string; heading?: string },
  options?: { nowIso?: string },
): ScriptDocument {
  const nextRevision = doc.revisionNumber + 1;
  const nextDoc: ScriptDocument = {
    ...cloneScriptDocument(doc),
    revisionNumber: nextRevision,
    updatedAtIso: options?.nowIso ?? new Date().toISOString(),
    scenes: doc.scenes.map((scene) => {
      if (scene.sceneId !== sceneId) return cloneScriptScene(scene);
      const nextLocation =
        patch.locationName !== undefined ? patch.locationName.trim() : scene.locationName;
      const nextTime = patch.timeOfDay !== undefined ? patch.timeOfDay.trim() : scene.timeOfDay;
      const nextHeading =
        patch.heading !== undefined
          ? patch.heading.trim() || formatSceneHeading(nextLocation, nextTime)
          : formatSceneHeading(nextLocation, nextTime);
      return {
        ...cloneScriptScene(scene),
        locationName: nextLocation,
        timeOfDay: nextTime,
        heading: nextHeading,
      };
    }),
  };
  nextDoc.rawText = serializeScriptDocumentToText(nextDoc);
  return nextDoc;
}

export function composeDialogueFromBeats(beats: readonly ScriptBeat[]): string {
  const dialogues = beats.filter((beat) => beat.kind === "dialogue" && beat.text.trim().length > 0);
  if (dialogues.length === 0) return "";
  if (dialogues.length === 1) return dialogues[0].text.trim();

  const distinctSpeakers = new Set(dialogues.map((d) => d.speakerName?.trim() || ""));
  if (distinctSpeakers.size <= 1) {
    return dialogues.map((d) => d.text.trim()).join("\n");
  }
  return dialogues
    .map((d) =>
      d.speakerName?.trim() ? `${d.speakerName.trim()}: ${d.text.trim()}` : d.text.trim(),
    )
    .join("\n");
}

export function composeActionFromBeats(beats: readonly ScriptBeat[]): string {
  return beats
    .filter((beat) => beat.kind === "action" && beat.text.trim().length > 0)
    .map((beat) => beat.text.trim())
    .join("\n");
}

export function composeScriptExcerptFromBeats(beats: readonly ScriptBeat[]): string {
  return beats
    .map((beat) =>
      beat.kind === "dialogue"
        ? `${beat.speakerName?.trim() || "話者"}「${beat.text.trim()}」`
        : `（${beat.text.trim()}）`,
    )
    .join(" / ");
}

export function buildStoryContextFromScriptScene(
  scene: ScriptScene,
  beats: readonly ScriptBeat[],
  revisionNumber: number,
  bibleEntries: readonly WorldBibleEntry[] = [],
  existingContext?: StoryboardStoryContext | null,
): StoryboardStoryContext {
  const bibleById = new Map(bibleEntries.map((entry) => [entry.entryId, entry]));
  const locationEntry = scene.locationBibleEntryId
    ? bibleById.get(scene.locationBibleEntryId)
    : undefined;

  const speakerNames = new Set<string>();
  for (const beat of beats) {
    if (beat.kind === "dialogue" && beat.speakerName) {
      speakerNames.add(beat.speakerName);
    }
  }
  for (const binding of scene.characterBindings) {
    if (speakerNames.size === 0 || speakerNames.has(binding.speakerName)) {
      speakerNames.add(binding.speakerName);
    }
  }

  const bindingBySpeaker = new Map(
    scene.characterBindings.map((binding) => [binding.speakerName, binding]),
  );

  const characters: StoryboardCharacterAppearance[] = Array.from(speakerNames).map(
    (speakerName, idx) => {
      const binding = bindingBySpeaker.get(speakerName);
      const entry = binding?.bibleEntryId ? bibleById.get(binding.bibleEntryId) : undefined;
      const existingChar = existingContext?.characters.find(
        (ch) => normalizeLookupName(ch.name) === normalizeLookupName(speakerName),
      );
      return {
        id: existingChar?.id ?? (entry ? `bible_${entry.entryId}` : `script_char_${idx + 1}`),
        name: entry ? entry.title : speakerName,
        costume: existingChar?.costume || entry?.disambiguationTag || "設定資料準拠",
        stateNote: existingChar?.stateNote || entry?.summary || undefined,
      };
    },
  );

  const locationDisplay = locationEntry ? locationEntry.title : scene.locationName;
  const timeDisplay = scene.timeOfDay || existingContext?.storyTimeLabel || "現在・本編時系列";
  const isFlashback =
    existingContext?.isFlashback ?? /回想|過去|年前/.test(`${scene.heading} ${scene.timeOfDay}`);

  return {
    scriptSceneId: scene.sceneCode,
    scriptSceneLabel: scene.heading,
    scriptExcerpt: composeScriptExcerptFromBeats(beats),
    scriptRevisionNote: `脚本 rev.${revisionNumber}`,
    storyTimeLabel: timeDisplay,
    isFlashback,
    location: locationDisplay,
    characters,
    continuityException: existingContext?.continuityException,
  };
}

export function createCutInputFromScriptBeats(
  script: ScriptDocument,
  sceneId: string,
  beatIds: readonly string[],
  options?: {
    bibleEntries?: readonly WorldBibleEntry[];
    cutCode?: string;
    title?: string;
    durationMs?: number;
    directionNotes?: string;
    motif?: StoryboardRoughMotif;
  },
): CreateStoryboardCutInput | null {
  const scene = script.scenes.find((s) => s.sceneId === sceneId);
  if (!scene) return null;

  const uniqueBeatIds = Array.from(new Set(beatIds));
  const selectedBeats = scene.beats.filter((beat) => uniqueBeatIds.includes(beat.beatId));
  if (selectedBeats.length === 0) return null;

  const dialogue = composeDialogueFromBeats(selectedBeats);
  const actionText = composeActionFromBeats(selectedBeats);
  const firstDialogue = selectedBeats.find((b) => b.kind === "dialogue");
  const defaultTitle = firstDialogue?.speakerName
    ? `${scene.sceneCode} ${scene.locationName}・${firstDialogue.speakerName}`
    : `${scene.sceneCode} ${scene.locationName}`;
  const directionNotes = options?.directionNotes ?? "";

  const storyContext = buildStoryContextFromScriptScene(
    scene,
    selectedBeats,
    script.revisionNumber,
    options?.bibleEntries ?? [],
  );

  return {
    cutCode: options?.cutCode,
    title: options?.title?.trim() || defaultTitle,
    durationMs: options?.durationMs ?? (dialogue.length > 24 ? 5_000 : 4_000),
    motif: options?.motif ?? (firstDialogue ? "closeup" : "establishing"),
    dialogue,
    directionNotes,
    storyContext,
    scriptLink: {
      scriptId: script.scriptId,
      sceneId: scene.sceneId,
      beatIds: selectedBeats.map((b) => b.beatId),
      syncedRevision: script.revisionNumber,
      dialogueApproved: false,
      customDirectionNoteProtected: directionNotes.trim().length > 0,
      syncedDialogueText: dialogue,
      syncedActionText: actionText,
      syncedLocationName: scene.locationName,
      syncedTimeOfDay: scene.timeOfDay,
      initialScriptDirectionNotes: "",
      lastReviewedRevision: script.revisionNumber,
    },
  };
}

export function isCutApprovedProtected(cut: StoryboardCut): boolean {
  if (cut.scriptLink?.dialogueApproved) return true;
  if (cut.approvedVersionId) return true;
  const activeVersion = cut.versions.find((v) => v.versionId === cut.activeVersionId);
  return activeVersion?.status === "approved";
}

export function hasCutCustomDirectionNotes(cut: StoryboardCut): boolean {
  if (cut.scriptLink?.customDirectionNoteProtected) return true;
  const trimmed = cut.directionNotes.trim();
  if (!trimmed) return false;
  const baseline = cut.scriptLink?.initialScriptDirectionNotes?.trim() ?? "";
  return trimmed !== baseline;
}

export function linkScriptBeatsToCut(
  script: ScriptDocument,
  cuts: readonly StoryboardCut[],
  cutId: string,
  sceneId: string,
  beatIds: readonly string[],
  options?: {
    bibleEntries?: readonly WorldBibleEntry[];
    mode?: "replace" | "append";
  },
): StoryboardCut[] {
  const scene = script.scenes.find((s) => s.sceneId === sceneId);
  if (!scene) return [...cuts];

  return cuts.map((cut) => {
    if (cut.cutId !== cutId) return cut;

    const existingSameSceneBeatIds =
      options?.mode === "append" &&
      cut.scriptLink &&
      cut.scriptLink.scriptId === script.scriptId &&
      cut.scriptLink.sceneId === scene.sceneId
        ? cut.scriptLink.beatIds
        : [];

    const mergedBeatIdSet = new Set([...existingSameSceneBeatIds, ...beatIds]);
    const orderedBeats = scene.beats.filter((beat) => mergedBeatIdSet.has(beat.beatId));
    if (orderedBeats.length === 0) return cut;

    const nextDialogue = composeDialogueFromBeats(orderedBeats);
    const nextAction = composeActionFromBeats(orderedBeats);
    const approvedProtected = isCutApprovedProtected(cut);
    const customDirectionProtected = hasCutCustomDirectionNotes(cut);

    const nextStoryContext = buildStoryContextFromScriptScene(
      scene,
      orderedBeats,
      script.revisionNumber,
      options?.bibleEntries ?? [],
      cut.storyContext,
    );

    return {
      ...cut,
      // Never overwrite approved dialogue when simply attaching beats
      dialogue: approvedProtected ? cut.dialogue : nextDialogue || cut.dialogue,
      // Director's custom directionNotes are NEVER overwritten
      directionNotes: cut.directionNotes,
      storyContext: nextStoryContext,
      scriptLink: {
        scriptId: script.scriptId,
        sceneId: scene.sceneId,
        beatIds: orderedBeats.map((b) => b.beatId),
        syncedRevision: script.revisionNumber,
        dialogueApproved: Boolean(cut.scriptLink?.dialogueApproved),
        customDirectionNoteProtected: customDirectionProtected,
        syncedDialogueText: nextDialogue,
        syncedActionText: nextAction,
        syncedLocationName: scene.locationName,
        syncedTimeOfDay: scene.timeOfDay,
        initialScriptDirectionNotes: cut.scriptLink?.initialScriptDirectionNotes ?? "",
        lastReviewedRevision: script.revisionNumber,
      },
    };
  });
}

export function unlinkScriptBeatFromCut(
  cuts: readonly StoryboardCut[],
  cutId: string,
  beatId: string,
): StoryboardCut[] {
  return cuts.map((cut) => {
    if (cut.cutId !== cutId || !cut.scriptLink) return cut;
    const remaining = cut.scriptLink.beatIds.filter((id) => id !== beatId);
    if (remaining.length === cut.scriptLink.beatIds.length) return cut;
    return {
      ...cut,
      scriptLink:
        remaining.length > 0
          ? {
              ...cut.scriptLink,
              beatIds: remaining,
            }
          : null,
    };
  });
}

export function buildScriptBeatUsageMap(
  script: ScriptDocument,
  cuts: readonly StoryboardCut[],
): Record<string, ScriptBeatCutRef[]> {
  const usage: Record<string, ScriptBeatCutRef[]> = {};
  for (const scene of script.scenes) {
    for (const beat of scene.beats) {
      usage[beat.beatId] = [];
    }
  }
  for (const cut of cuts) {
    const link = cut.scriptLink;
    if (!link || link.scriptId !== script.scriptId) continue;
    const approved = isCutApprovedProtected(cut);
    for (const beatId of link.beatIds) {
      if (!usage[beatId]) usage[beatId] = [];
      usage[beatId].push({
        cutId: cut.cutId,
        cutCode: cut.cutCode,
        cutTitle: cut.title,
        dialogueApproved: approved,
      });
    }
  }
  return usage;
}

export function findUnusedScriptBeats(
  script: ScriptDocument,
  cuts: readonly StoryboardCut[],
): UnusedScriptBeatEntry[] {
  const usedBeatIds = new Set<string>();
  for (const cut of cuts) {
    const link = cut.scriptLink;
    if (!link || link.scriptId !== script.scriptId) continue;
    for (const beatId of link.beatIds) {
      usedBeatIds.add(beatId);
    }
  }

  const unused: UnusedScriptBeatEntry[] = [];
  for (const scene of script.scenes) {
    for (const beat of scene.beats) {
      if (!usedBeatIds.has(beat.beatId)) {
        unused.push({
          sceneId: scene.sceneId,
          sceneCode: scene.sceneCode,
          heading: scene.heading,
          beat: cloneScriptBeat(beat),
          isNewInLatestRevision:
            script.revisionNumber > 1 && beat.revisionNumber === script.revisionNumber,
        });
      }
    }
  }
  return unused;
}

/**
 * Compares the latest ScriptDocument against every linked StoryboardCut to report:
 * - exact per-cut diffs (dialogue, action/stage-direction, location, timeOfDay)
 * - protection flags (approved dialogue / approved take, custom direction notes)
 * - unused script beats not yet assigned to any cut
 */
export function computeScriptRevisionImpacts(
  script: ScriptDocument,
  cuts: readonly StoryboardCut[],
): ScriptRevisionImpactSummary {
  const unusedBeats = findUnusedScriptBeats(script, cuts);
  const impactedCuts: ScriptCutRevisionImpact[] = [];
  let totalLinkedCutCount = 0;

  for (const cut of cuts) {
    const link = cut.scriptLink;
    if (!link || link.scriptId !== script.scriptId) continue;
    totalLinkedCutCount += 1;

    const scene = script.scenes.find((s) => s.sceneId === link.sceneId);
    if (!scene) continue;

    const assignedBeats: ScriptBeat[] = [];
    const missingBeatIds: string[] = [];
    for (const beatId of link.beatIds) {
      const beat = scene.beats.find((b) => b.beatId === beatId);
      if (beat) {
        assignedBeats.push(beat);
      } else {
        missingBeatIds.push(beatId);
      }
    }

    const proposedDialogue = composeDialogueFromBeats(assignedBeats);
    const proposedActionText = composeActionFromBeats(assignedBeats);
    const baselineDialogue = link.syncedDialogueText ?? cut.dialogue;
    const baselineAction = link.syncedActionText ?? "";
    const baselineLocation = link.syncedLocationName ?? cut.storyContext?.location ?? "";
    const baselineTime = link.syncedTimeOfDay ?? cut.storyContext?.storyTimeLabel ?? "";

    const dialogueChanged = proposedDialogue !== baselineDialogue;
    const actionChanged = proposedActionText !== baselineAction;
    const locationChanged = scene.locationName !== baselineLocation;
    const timeChanged = scene.timeOfDay !== baselineTime;

    const diffs: ScriptFieldDiff[] = [];
    if (dialogueChanged) {
      diffs.push({
        field: "dialogue",
        labelJa: "セリフ",
        before: cut.dialogue || baselineDialogue || "（空）",
        after: proposedDialogue || "（空）",
      });
    }
    if (actionChanged) {
      diffs.push({
        field: "action",
        labelJa: "ト書き",
        before: baselineAction || "（なし）",
        after: proposedActionText || "（なし）",
      });
    }
    if (locationChanged) {
      diffs.push({
        field: "location",
        labelJa: "場所",
        before: baselineLocation || "（未設定）",
        after: scene.locationName || "（未設定）",
      });
    }
    if (timeChanged) {
      diffs.push({
        field: "timeOfDay",
        labelJa: "時間帯",
        before: baselineTime || "（未指定）",
        after: scene.timeOfDay || "（未指定）",
      });
    }

    if (diffs.length === 0 && missingBeatIds.length === 0) continue;

    const approvedProtected = isCutApprovedProtected(cut);
    const customDirection = hasCutCustomDirectionNotes(cut);

    impactedCuts.push({
      cutId: cut.cutId,
      cutCode: cut.cutCode,
      cutTitle: cut.title,
      sceneId: scene.sceneId,
      sceneCode: scene.sceneCode,
      sceneHeading: scene.heading,
      beatIds: [...link.beatIds],
      syncedRevision: link.syncedRevision,
      latestRevision: script.revisionNumber,
      diffs,
      dialogueChanged,
      actionChanged,
      stageChanged: locationChanged || timeChanged,
      missingBeatIds,
      isApprovedProtected: approvedProtected,
      hasCustomDirectionNotes: customDirection,
      // Safety invariant: approved cuts default to OFF so they cannot be accidentally overwritten
      defaultSelectedForApply: !approvedProtected,
      currentDialogue: cut.dialogue,
      proposedDialogue,
      currentDirectionNotes: cut.directionNotes,
      proposedActionText,
      currentLocation: cut.storyContext?.location || baselineLocation,
      proposedLocation: scene.locationName,
      currentTimeOfDay: cut.storyContext?.storyTimeLabel || baselineTime,
      proposedTimeOfDay: scene.timeOfDay,
    });
  }

  return {
    scriptId: script.scriptId,
    revisionNumber: script.revisionNumber,
    impactedCuts,
    unusedBeats,
    protectedCutCount: impactedCuts.filter((item) => item.isApprovedProtected).length,
    totalLinkedCutCount,
  };
}

/**
 * Applies per-cut accept/reject decisions from a script revision.
 *
 * Absolute protection invariants:
 * 1. Approved cuts (`dialogueApproved` or approved take) are NEVER overwritten unless
 *    `allowOverwriteApproved === true` is explicitly passed.
 * 2. Director's custom `directionNotes` are NEVER overwritten or erased under any decision.
 * 3. Rejected cuts retain their current dialogue and directionNotes intact while acknowledging
 *    the reviewed script revision (re-triggering if the script is revised again later).
 */
export function applySelectedScriptUpdatesToCuts(
  script: ScriptDocument,
  cuts: readonly StoryboardCut[],
  decisions: readonly ScriptCutApplyDecision[],
  bibleEntries: readonly WorldBibleEntry[] = [],
): ApplyScriptUpdatesResult {
  const summary = computeScriptRevisionImpacts(script, cuts);
  const impactByCutId = new Map(summary.impactedCuts.map((impact) => [impact.cutId, impact]));
  const decisionByCutId = new Map(decisions.map((decision) => [decision.cutId, decision]));

  const appliedCutIds: string[] = [];
  const rejectedCutIds: string[] = [];
  const skippedProtectedCutIds: string[] = [];

  const nextCuts = cuts.map((cut) => {
    const decision = decisionByCutId.get(cut.cutId);
    const impact = impactByCutId.get(cut.cutId);
    if (!decision || !impact || !cut.scriptLink) return cut;

    const scene = script.scenes.find((s) => s.sceneId === impact.sceneId);
    if (!scene) return cut;
    const assignedBeats = scene.beats.filter((b) => cut.scriptLink?.beatIds.includes(b.beatId));

    if (decision.decision === "reject") {
      rejectedCutIds.push(cut.cutId);
      return {
        ...cut,
        // Keep dialogue and directionNotes completely untouched
        scriptLink: {
          ...cut.scriptLink,
          syncedDialogueText: impact.proposedDialogue,
          syncedActionText: impact.proposedActionText,
          syncedLocationName: scene.locationName,
          syncedTimeOfDay: scene.timeOfDay,
          lastReviewedRevision: script.revisionNumber,
        },
      };
    }

    // decision === "apply"
    if (impact.isApprovedProtected && !decision.allowOverwriteApproved) {
      skippedProtectedCutIds.push(cut.cutId);
      return cut;
    }

    appliedCutIds.push(cut.cutId);

    const nextDialogue = impact.dialogueChanged ? impact.proposedDialogue : cut.dialogue;
    const shouldUpdateStage = decision.applyStageMeta !== false;
    const nextStoryContext = shouldUpdateStage
      ? buildStoryContextFromScriptScene(
          scene,
          assignedBeats,
          script.revisionNumber,
          bibleEntries,
          cut.storyContext,
        )
      : cut.storyContext;

    return {
      ...cut,
      dialogue: nextDialogue,
      // Absolute invariant: never overwrite or erase the director's directionNotes
      directionNotes: cut.directionNotes,
      storyContext: nextStoryContext,
      scriptLink: {
        ...cut.scriptLink,
        syncedRevision: script.revisionNumber,
        syncedDialogueText: impact.proposedDialogue,
        syncedActionText: impact.proposedActionText,
        syncedLocationName: scene.locationName,
        syncedTimeOfDay: scene.timeOfDay,
        customDirectionNoteProtected: hasCutCustomDirectionNotes(cut),
        lastReviewedRevision: script.revisionNumber,
      },
    };
  });

  return {
    cuts: nextCuts,
    appliedCutIds,
    rejectedCutIds,
    skippedProtectedCutIds,
  };
}

export function resolveCutScriptSource(
  cut: StoryboardCut,
  script: ScriptDocument | null,
): ResolvedCutScriptSource | null {
  const link = cut.scriptLink;
  if (!link) return null;
  if (!script || script.scriptId !== link.scriptId) {
    return {
      cutId: cut.cutId,
      cutCode: cut.cutCode,
      scriptId: link.scriptId,
      sceneId: link.sceneId,
      scene: null,
      beats: [],
      missingBeatIds: [...link.beatIds],
      isAvailable: false,
    };
  }
  const scene = script.scenes.find((s) => s.sceneId === link.sceneId) ?? null;
  if (!scene) {
    return {
      cutId: cut.cutId,
      cutCode: cut.cutCode,
      scriptId: link.scriptId,
      sceneId: link.sceneId,
      scene: null,
      beats: [],
      missingBeatIds: [...link.beatIds],
      isAvailable: false,
    };
  }
  const beats: ScriptBeat[] = [];
  const missingBeatIds: string[] = [];
  for (const beatId of link.beatIds) {
    const found = scene.beats.find((b) => b.beatId === beatId);
    if (found) {
      beats.push(cloneScriptBeat(found));
    } else {
      missingBeatIds.push(beatId);
    }
  }
  return {
    cutId: cut.cutId,
    cutCode: cut.cutCode,
    scriptId: link.scriptId,
    sceneId: scene.sceneId,
    scene: cloneScriptScene(scene),
    beats,
    missingBeatIds,
    isAvailable: beats.length > 0,
  };
}

export function createSampleCafeScriptText(): string {
  return [
    "○ 喫茶店・夕方",
    "（西日がカウンターのカップに長い影を落としている）",
    "アオイ「新しいコーヒー豆を試してみよう」",
    "（カウンター越しに穏やかな笑顔を見せる）",
    "レン「いい香りだね。夕方の光にちょうど合うよ」",
    "アオイ「明日の打ち合わせ前に、もう少しだけ話しておきたいんだ」",
    "",
    "○ 雨上がりのネオン路地裏・夜",
    "（濡れた路面に街灯が滲む。二人が並んで歩いてくる）",
    "レン「さっきの案、絵コンテの冒頭から組み直してみようか」",
  ].join("\n");
}

export function createDefaultScriptDocument(): ScriptDocument {
  const scenes: ScriptScene[] = [
    {
      sceneId: "scene_default_s01",
      sceneCode: "S-01",
      heading: "○ 主人公の自室（窓辺）・朝",
      locationName: "主人公の自室（窓辺）",
      timeOfDay: "朝",
      characterBindings: [{ speakerName: "アオイ" }],
      beats: [
        {
          beatId: "beat_default_s01_01",
          kind: "action",
          text: "カーテン越しに朝日が差し込む。アオイが時計を見て静かに立ち上がる。",
          revisionNumber: 1,
        },
        {
          beatId: "beat_default_s01_02",
          kind: "dialogue",
          speakerName: "アオイ",
          text: "新しい朝が、静かに始まる。",
          revisionNumber: 1,
        },
      ],
    },
    {
      sceneId: "scene_default_s02",
      sceneCode: "S-02",
      heading: "○ アパート玄関前・朝",
      locationName: "アパート玄関前",
      timeOfDay: "朝",
      characterBindings: [{ speakerName: "アオイ" }],
      beats: [
        {
          beatId: "beat_default_s02_01",
          kind: "action",
          text: "鍵を握りしめ、扉を開けてまっすぐ前を見据える。",
          revisionNumber: 1,
        },
        {
          beatId: "beat_default_s02_02",
          kind: "dialogue",
          speakerName: "アオイ",
          text: "今日こそ、あの約束を果たす番だ。",
          revisionNumber: 1,
        },
        {
          beatId: "beat_default_s02_03",
          kind: "dialogue",
          speakerName: "アオイ",
          text: "忘れ物はない。深呼吸して一歩踏み出そう。",
          revisionNumber: 1,
        },
      ],
    },
    {
      sceneId: "scene_default_s03",
      sceneCode: "S-03",
      heading: "○ 海辺の防波堤・3年前の夏（回想）",
      locationName: "海辺の防波堤",
      timeOfDay: "3年前の夏（回想）",
      characterBindings: [{ speakerName: "アオイ" }, { speakerName: "レン" }],
      beats: [
        {
          beatId: "beat_default_s03_01",
          kind: "action",
          text: "3年前の夏。学生服の二人が夕日の前で指切りをする。",
          revisionNumber: 1,
        },
        {
          beatId: "beat_default_s03_02",
          kind: "dialogue",
          speakerName: "アオイ",
          text: "またここで会おう、絶対に。",
          revisionNumber: 1,
        },
      ],
    },
  ];

  const doc: ScriptDocument = {
    scriptId: DEFAULT_SCRIPT_ID,
    title: "本編脚本（第1話）",
    revisionNumber: 1,
    rawText: "",
    updatedAtIso: "2026-12-22T09:00:00.000Z",
    scenes,
  };
  doc.rawText = serializeScriptDocumentToText(doc);
  return doc;
}
