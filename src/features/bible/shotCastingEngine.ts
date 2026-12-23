import type {
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import type { WorldBibleContext, WorldBibleEntry } from "./worldBibleEngine";

/**
 * 5 階層カスケード（上位 → 下位）。
 * 優先順位は逆順: カット > 場面 > 各話 > 作品 > シリーズ。
 */
export type CastingScopeLevel = "series" | "project" | "episode" | "scene" | "cut";

export const CASTING_SCOPE_LEVEL_ORDER: readonly CastingScopeLevel[] = [
  "series",
  "project",
  "episode",
  "scene",
  "cut",
];

export const CASTING_RESOLUTION_PRIORITY: readonly CastingScopeLevel[] = [
  "cut",
  "scene",
  "episode",
  "project",
  "series",
];

export interface CastingScopeMeta {
  readonly level: CastingScopeLevel;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly descriptionJa: string;
  readonly badgeClass: string;
}

export const CASTING_SCOPE_META: Record<CastingScopeLevel, CastingScopeMeta> = {
  series: {
    level: "series",
    labelJa: "シリーズ共通",
    shortLabelJa: "シリーズ",
    descriptionJa: "シリーズ全話に共通する基本の登場人物・衣装・商品・舞台ルール",
    badgeClass:
      "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]",
  },
  project: {
    level: "project",
    labelJa: "作品共通",
    shortLabelJa: "作品",
    descriptionJa: "この作品ファイル全体に適用する基準設定",
    badgeClass:
      "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  },
  episode: {
    level: "episode",
    labelJa: "各話指定",
    shortLabelJa: "各話",
    descriptionJa: "該当話数（エピソード）で切り替わる季節・衣装・演出条件",
    badgeClass:
      "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]",
  },
  scene: {
    level: "scene",
    labelJa: "場面指定",
    shortLabelJa: "場面",
    descriptionJa: "現代パート・回想パート・商品訴求パートなど場面単位のまとめ指定",
    badgeClass:
      "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]",
  },
  cut: {
    level: "cut",
    labelJa: "カット例外",
    shortLabelJa: "カット例外",
    descriptionJa: "不変カットIDに紐づく個別カットだけの例外指定（並べ替え・尺変更に追従）",
    badgeClass:
      "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  },
};

export const CASTING_EXCLUDED_BADGE_CLASS =
  "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";

export const CASTING_UNSET_BADGE_CLASS =
  "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]";

/**
 * 厳密な 3 状態フィールド表現。
 * - `inherit`: 未指定 — 上位階層の指定をそのまま継承する
 * - `override`: この階層で個別例外（または基準値）と理由メモを指定する
 * - `exclude`: 意図的な除外 — 上位に指定があってもこの場面・カットでは出さない／非適用にする
 */
export type FieldOverride<T> =
  | { readonly mode: "inherit" }
  | { readonly mode: "override"; readonly value: T; readonly reason: string }
  | { readonly mode: "exclude"; readonly reason: string };

export function inheritField<T>(): FieldOverride<T> {
  return { mode: "inherit" };
}

export function overrideField<T>(value: T, reason = ""): FieldOverride<T> {
  return { mode: "override", value, reason: reason.trim() };
}

export function excludeField<T>(reason = ""): FieldOverride<T> {
  return { mode: "exclude", reason: reason.trim() };
}

export type ResolvedFieldStatus = "value" | "excluded" | "unset";

export interface FieldCascadeEntry<T> {
  readonly level: CastingScopeLevel;
  readonly mode: "override" | "exclude";
  readonly value: T | null;
  readonly reason: string;
}

export interface ResolvedField<T> {
  readonly status: ResolvedFieldStatus;
  readonly effectiveValue: T | null;
  readonly sourceLevel: CastingScopeLevel | null;
  readonly isOverridden: boolean;
  readonly isExcluded: boolean;
  readonly isExcludedAtTarget: boolean;
  readonly reason: string;
  readonly inheritedFallbackValue: T | null;
  readonly inheritedFallbackStatus: ResolvedFieldStatus;
  readonly inheritedFallbackLevel: CastingScopeLevel | null;
  readonly inheritedFallbackReason: string;
  readonly targetField: FieldOverride<T>;
  readonly cascadeTrail: readonly FieldCascadeEntry<T>[];
}

export type CastSubjectKind = "character" | "product";

export type CastMemberFieldKey = "presence" | "ageOrVariant" | "costumeOrColor" | "props";

export interface CastMemberAssignment {
  readonly entryId: string;
  readonly subjectKind: CastSubjectKind;
  readonly fallbackTitle: string;
  readonly presence: FieldOverride<boolean>;
  readonly ageOrVariant: FieldOverride<string>;
  readonly costumeOrColor: FieldOverride<string>;
  readonly props: FieldOverride<string>;
}

export type SceneConditionFieldKey = "locationEntryId" | "timeOfDay" | "weather" | "brandNote";

export interface SceneConditionFields {
  readonly locationEntryId: FieldOverride<string>;
  readonly timeOfDay: FieldOverride<string>;
  readonly weather: FieldOverride<string>;
  readonly brandNote: FieldOverride<string>;
}

export const SCENE_CONDITION_FIELD_META: Record<
  SceneConditionFieldKey,
  {
    readonly key: SceneConditionFieldKey;
    readonly labelJa: string;
    readonly placeholder: string;
    readonly quickPresets: readonly string[];
  }
> = {
  locationEntryId: {
    key: "locationEntryId",
    labelJa: "場所・舞台",
    placeholder: "例: 駅前ロータリー / 雨上がりの通学路 / スタジオ白ホリ",
    quickPresets: ["駅前ロータリー", "雨上がりの通学路", "リビング（室内）", "スタジオ白ホリ"],
  },
  timeOfDay: {
    key: "timeOfDay",
    labelJa: "時間帯",
    placeholder: "例: 朝 / 昼 / 夕方 / 夜 / 回想",
    quickPresets: ["朝", "昼", "夕方", "夜", "回想"],
  },
  weather: {
    key: "weather",
    labelJa: "天候",
    placeholder: "例: 晴れ / 曇り / 雨 / 雪 / 室内",
    quickPresets: ["晴れ", "曇り", "雨", "雪", "室内"],
  },
  brandNote: {
    key: "brandNote",
    labelJa: "広告・ブランド特記",
    placeholder: "例: 限定カラー表記・ロゴ余白・価格テロップルールなど",
    quickPresets: [
      "限定カラー訴求・ロゴ余白0.5倍以上",
      "標準マットブラック基準を維持",
      "人物映り込みなし・商品単体カット",
    ],
  },
};

export interface CastingLayerRecord {
  readonly scopeKey: string;
  readonly level: CastingScopeLevel;
  readonly targetId: string;
  readonly castMembers: Record<string, CastMemberAssignment>;
  readonly conditions: SceneConditionFields;
  readonly updatedAtIso: string;
}

export interface CastingSceneGroup {
  readonly sceneId: string;
  readonly projectId: string;
  readonly title: string;
  readonly summary: string;
  readonly kindTag: string;
  readonly order: number;
}

/**
 * 絵コンテやタイムライン投入前でも先行して割り当てを準備できるカット定義。
 * 不変の `clipId` を持ち、後からタイムラインクリップと同じ仕組みで扱える。
 */
export interface ManualCutEntry {
  readonly clipId: string;
  readonly projectId: string;
  readonly name: string;
  readonly durationMs: number;
  readonly order: number;
}

export interface ShotCastingDocument {
  readonly version: 1;
  readonly scenes: CastingSceneGroup[];
  readonly manualCuts: ManualCutEntry[];
  /** 不変 `clipId` -> `sceneId` の対応（時刻や並び順インデックスには依存しない） */
  readonly clipToSceneMap: Record<string, string>;
  /** `makeCastingScopeKey(level, targetId)` -> 各階層の例外・基準定義 */
  readonly layers: Record<string, CastingLayerRecord>;
}

export interface TimelineCutDescriptor {
  readonly clipId: string;
  readonly clipName: string;
  readonly trackId: string;
  readonly trackName: string;
  readonly trackKind: "video" | "audio" | "subtitle";
  readonly startMs: number;
  readonly durationMs: number;
  readonly orderIndex: number;
  readonly isManualPreStoryboard: boolean;
}

export interface ShotCastingQuery {
  readonly targetLevel: CastingScopeLevel;
  readonly seriesId?: string | null;
  readonly projectId?: string | null;
  readonly episodeId?: string | null;
  readonly sceneId?: string | null;
  readonly clipId?: string | null;
  /** `#506` のシリーズ共有が明示的にオフの場合 true（series 層を継承しない） */
  readonly seriesSharingDisabled?: boolean;
}

export interface ResolvedCastMember {
  readonly entryId: string;
  readonly subjectKind: CastSubjectKind;
  readonly displayTitle: string;
  readonly disambiguationTag: string;
  readonly linkedBibleEntry: WorldBibleEntry | null;
  readonly presence: ResolvedField<boolean>;
  readonly ageOrVariant: ResolvedField<string>;
  readonly costumeOrColor: ResolvedField<string>;
  readonly props: ResolvedField<string>;
  /** いずれかの属性に targetLevel 自身の override または exclude があるか */
  readonly hasTargetCustomization: boolean;
}

export interface ResolvedSceneConditions {
  readonly locationEntryId: ResolvedField<string>;
  readonly locationDisplayLabel: string | null;
  readonly timeOfDay: ResolvedField<string>;
  readonly weather: ResolvedField<string>;
  readonly brandNote: ResolvedField<string>;
}

export interface ResolvedShotCastingContext {
  readonly targetLevel: CastingScopeLevel;
  readonly activeScopeKeys: Partial<Record<CastingScopeLevel, string>>;
  readonly castMembers: ResolvedCastMember[];
  readonly conditions: ResolvedSceneConditions;
  readonly totalOverridesAtTarget: number;
  readonly totalExclusionsAtTarget: number;
}

export interface LayerOverrideCounts {
  readonly overrideCount: number;
  readonly excludeCount: number;
  readonly totalCount: number;
}

let castingIdSequence = 0;

export function generateCastingId(prefix: "scene" | "cut" | "cast", nowMs = Date.now()): string {
  castingIdSequence += 1;
  const suffix = castingIdSequence.toString(36).padStart(3, "0");
  const stamp = Math.max(0, Math.floor(nowMs)).toString(36);
  return `${prefix}_${stamp}_${suffix}`;
}

export function makeCastingScopeKey(level: CastingScopeLevel, targetId: string): string {
  return `${level}:${targetId.trim()}`;
}

export function createEmptySceneConditions(): SceneConditionFields {
  return {
    locationEntryId: inheritField(),
    timeOfDay: inheritField(),
    weather: inheritField(),
    brandNote: inheritField(),
  };
}

export function createEmptyCastMemberAssignment(input: {
  entryId: string;
  subjectKind: CastSubjectKind;
  fallbackTitle: string;
}): CastMemberAssignment {
  return {
    entryId: input.entryId.trim(),
    subjectKind: input.subjectKind,
    fallbackTitle: input.fallbackTitle.trim() || "名称未設定",
    presence: inheritField(),
    ageOrVariant: inheritField(),
    costumeOrColor: inheritField(),
    props: inheritField(),
  };
}

export function createEmptyShotCastingDocument(): ShotCastingDocument {
  return {
    version: 1,
    scenes: [],
    manualCuts: [],
    clipToSceneMap: {},
    layers: {},
  };
}

function cloneFieldOverride<T>(field: FieldOverride<T>): FieldOverride<T> {
  if (field.mode === "inherit") return { mode: "inherit" };
  if (field.mode === "exclude") return { mode: "exclude", reason: field.reason };
  return { mode: "override", value: field.value, reason: field.reason };
}

function cloneCastMemberAssignment(member: CastMemberAssignment): CastMemberAssignment {
  return {
    entryId: member.entryId,
    subjectKind: member.subjectKind,
    fallbackTitle: member.fallbackTitle,
    presence: cloneFieldOverride(member.presence),
    ageOrVariant: cloneFieldOverride(member.ageOrVariant),
    costumeOrColor: cloneFieldOverride(member.costumeOrColor),
    props: cloneFieldOverride(member.props),
  };
}

function cloneSceneConditions(conditions: SceneConditionFields): SceneConditionFields {
  return {
    locationEntryId: cloneFieldOverride(conditions.locationEntryId),
    timeOfDay: cloneFieldOverride(conditions.timeOfDay),
    weather: cloneFieldOverride(conditions.weather),
    brandNote: cloneFieldOverride(conditions.brandNote),
  };
}

export function cloneCastingLayerRecord(layer: CastingLayerRecord): CastingLayerRecord {
  const castMembers: Record<string, CastMemberAssignment> = {};
  for (const [key, member] of Object.entries(layer.castMembers)) {
    castMembers[key] = cloneCastMemberAssignment(member);
  }
  return {
    scopeKey: layer.scopeKey,
    level: layer.level,
    targetId: layer.targetId,
    castMembers,
    conditions: cloneSceneConditions(layer.conditions),
    updatedAtIso: layer.updatedAtIso,
  };
}

export function cloneShotCastingDocument(doc: ShotCastingDocument): ShotCastingDocument {
  const layers: Record<string, CastingLayerRecord> = {};
  for (const [key, layer] of Object.entries(doc.layers)) {
    layers[key] = cloneCastingLayerRecord(layer);
  }
  return {
    version: 1,
    scenes: doc.scenes.map((scene) => ({ ...scene })),
    manualCuts: doc.manualCuts.map((cut) => ({ ...cut })),
    clipToSceneMap: { ...doc.clipToSceneMap },
    layers,
  };
}

function isCastMemberAllInherit(member: CastMemberAssignment): boolean {
  return (
    member.presence.mode === "inherit" &&
    member.ageOrVariant.mode === "inherit" &&
    member.costumeOrColor.mode === "inherit" &&
    member.props.mode === "inherit"
  );
}

function isLayerEmpty(layer: CastingLayerRecord): boolean {
  const hasCondition =
    layer.conditions.locationEntryId.mode !== "inherit" ||
    layer.conditions.timeOfDay.mode !== "inherit" ||
    layer.conditions.weather.mode !== "inherit" ||
    layer.conditions.brandNote.mode !== "inherit";
  if (hasCondition) return false;
  return Object.keys(layer.castMembers).length === 0;
}

/**
 * 5 階層（series → project → episode → scene → cut）のチェーンから、
 * `targetLevel` 時点の最終採用値・出典階層・意図的除外・解除時フォールバックを算出する。
 */
export function resolveFieldOverride<T>(
  levelsInAscOrder: readonly {
    readonly level: CastingScopeLevel;
    readonly field: FieldOverride<T>;
  }[],
  targetLevel: CastingScopeLevel,
): ResolvedField<T> {
  const targetRank = CASTING_SCOPE_LEVEL_ORDER.indexOf(targetLevel);
  const relevant = levelsInAscOrder.filter(
    (item) => CASTING_SCOPE_LEVEL_ORDER.indexOf(item.level) <= targetRank,
  );

  const cascadeTrail: FieldCascadeEntry<T>[] = [];
  for (const item of relevant) {
    if (item.field.mode === "override") {
      cascadeTrail.push({
        level: item.level,
        mode: "override",
        value: item.field.value,
        reason: item.field.reason,
      });
    } else if (item.field.mode === "exclude") {
      cascadeTrail.push({
        level: item.level,
        mode: "exclude",
        value: null,
        reason: item.field.reason,
      });
    }
  }

  const targetItem = relevant.find((item) => item.level === targetLevel);
  const targetField: FieldOverride<T> = targetItem ? targetItem.field : inheritField();

  // Compute inherited fallback (ignoring targetLevel itself)
  const ancestorTrail = cascadeTrail.filter((entry) => entry.level !== targetLevel);
  const ancestorWinner = ancestorTrail[ancestorTrail.length - 1] ?? null;

  const inheritedFallbackStatus: ResolvedFieldStatus = !ancestorWinner
    ? "unset"
    : ancestorWinner.mode === "exclude"
      ? "excluded"
      : "value";
  const inheritedFallbackValue: T | null =
    ancestorWinner && ancestorWinner.mode === "override" ? ancestorWinner.value : null;
  const inheritedFallbackLevel: CastingScopeLevel | null = ancestorWinner?.level ?? null;
  const inheritedFallbackReason = ancestorWinner?.reason ?? "";

  // Compute effective winner (including targetLevel)
  const winner = cascadeTrail[cascadeTrail.length - 1] ?? null;
  if (!winner) {
    return {
      status: "unset",
      effectiveValue: null,
      sourceLevel: null,
      isOverridden: false,
      isExcluded: false,
      isExcludedAtTarget: false,
      reason: "",
      inheritedFallbackValue,
      inheritedFallbackStatus,
      inheritedFallbackLevel,
      inheritedFallbackReason,
      targetField,
      cascadeTrail,
    };
  }

  if (winner.mode === "exclude") {
    return {
      status: "excluded",
      effectiveValue: null,
      sourceLevel: winner.level,
      isOverridden: false,
      isExcluded: true,
      isExcludedAtTarget: targetField.mode === "exclude",
      reason: winner.reason,
      inheritedFallbackValue,
      inheritedFallbackStatus,
      inheritedFallbackLevel,
      inheritedFallbackReason,
      targetField,
      cascadeTrail,
    };
  }

  return {
    status: "value",
    effectiveValue: winner.value,
    sourceLevel: winner.level,
    isOverridden: targetField.mode === "override",
    isExcluded: false,
    isExcludedAtTarget: false,
    reason: winner.reason,
    inheritedFallbackValue,
    inheritedFallbackStatus,
    inheritedFallbackLevel,
    inheritedFallbackReason,
    targetField,
    cascadeTrail,
  };
}

function buildActiveScopeKeys(
  document: ShotCastingDocument,
  query: ShotCastingQuery,
): Partial<Record<CastingScopeLevel, string>> {
  const keys: Partial<Record<CastingScopeLevel, string>> = {};
  if (!query.seriesSharingDisabled && query.seriesId?.trim()) {
    keys.series = makeCastingScopeKey("series", query.seriesId);
  }
  if (query.projectId?.trim()) {
    keys.project = makeCastingScopeKey("project", query.projectId);
  }
  if (query.episodeId?.trim()) {
    keys.episode = makeCastingScopeKey("episode", query.episodeId);
  }
  const resolvedSceneId =
    query.sceneId?.trim() ||
    (query.clipId?.trim() ? (document.clipToSceneMap[query.clipId.trim()] ?? "") : "");
  if (resolvedSceneId) {
    keys.scene = makeCastingScopeKey("scene", resolvedSceneId);
  }
  if (query.clipId?.trim()) {
    keys.cut = makeCastingScopeKey("cut", query.clipId);
  }
  return keys;
}

/**
 * 任意の階層・カットに対する 5 階層カスケード解決エンジン。
 * 優先順位: `cut > scene > episode > project > series`。
 */
export function resolveShotCastingContext(
  document: ShotCastingDocument,
  query: ShotCastingQuery,
  bibleEntries: readonly WorldBibleEntry[] = [],
): ResolvedShotCastingContext {
  const activeScopeKeys = buildActiveScopeKeys(document, query);
  const targetRank = CASTING_SCOPE_LEVEL_ORDER.indexOf(query.targetLevel);
  const includedLevels = CASTING_SCOPE_LEVEL_ORDER.slice(0, targetRank + 1);

  const layerByLevel = new Map<CastingScopeLevel, CastingLayerRecord>();
  for (const level of includedLevels) {
    const key = activeScopeKeys[level];
    if (!key) continue;
    const layer = document.layers[key];
    if (layer) {
      layerByLevel.set(level, layer);
    }
  }

  const bibleById = new Map<string, WorldBibleEntry>();
  for (const entry of bibleEntries) {
    bibleById.set(entry.entryId, entry);
  }

  // Collect all cast subject IDs referenced across any active layer up to targetLevel
  const subjectMetaMap = new Map<string, { subjectKind: CastSubjectKind; fallbackTitle: string }>();
  for (const level of includedLevels) {
    const layer = layerByLevel.get(level);
    if (!layer) continue;
    for (const member of Object.values(layer.castMembers)) {
      subjectMetaMap.set(member.entryId, {
        subjectKind: member.subjectKind,
        fallbackTitle: member.fallbackTitle,
      });
    }
  }

  const castMembers: ResolvedCastMember[] = [];
  for (const [entryId, meta] of subjectMetaMap) {
    const buildChain = <T>(
      selector: (member: CastMemberAssignment) => FieldOverride<T>,
    ): { level: CastingScopeLevel; field: FieldOverride<T> }[] =>
      includedLevels.map((level) => {
        const member = layerByLevel.get(level)?.castMembers[entryId];
        return {
          level,
          field: member ? selector(member) : inheritField<T>(),
        };
      });

    const presence = resolveFieldOverride(
      buildChain((m) => m.presence),
      query.targetLevel,
    );
    const ageOrVariant = resolveFieldOverride(
      buildChain((m) => m.ageOrVariant),
      query.targetLevel,
    );
    const costumeOrColor = resolveFieldOverride(
      buildChain((m) => m.costumeOrColor),
      query.targetLevel,
    );
    const props = resolveFieldOverride(
      buildChain((m) => m.props),
      query.targetLevel,
    );

    const linkedBibleEntry = bibleById.get(entryId) ?? null;
    const displayTitle = linkedBibleEntry?.title?.trim() || meta.fallbackTitle;
    const disambiguationTag = linkedBibleEntry?.disambiguationTag ?? "";

    const hasTargetCustomization =
      presence.isOverridden ||
      presence.isExcludedAtTarget ||
      ageOrVariant.isOverridden ||
      ageOrVariant.isExcludedAtTarget ||
      costumeOrColor.isOverridden ||
      costumeOrColor.isExcludedAtTarget ||
      props.isOverridden ||
      props.isExcludedAtTarget;

    castMembers.push({
      entryId,
      subjectKind:
        linkedBibleEntry?.kind === "product"
          ? "product"
          : linkedBibleEntry?.kind === "character"
            ? "character"
            : meta.subjectKind,
      displayTitle,
      disambiguationTag,
      linkedBibleEntry,
      presence,
      ageOrVariant,
      costumeOrColor,
      props,
      hasTargetCustomization,
    });
  }

  const buildConditionChain = (
    key: SceneConditionFieldKey,
  ): { level: CastingScopeLevel; field: FieldOverride<string> }[] =>
    includedLevels.map((level) => {
      const layer = layerByLevel.get(level);
      return {
        level,
        field: layer ? layer.conditions[key] : inheritField<string>(),
      };
    });

  const locationEntryId = resolveFieldOverride(
    buildConditionChain("locationEntryId"),
    query.targetLevel,
  );
  const timeOfDay = resolveFieldOverride(buildConditionChain("timeOfDay"), query.targetLevel);
  const weather = resolveFieldOverride(buildConditionChain("weather"), query.targetLevel);
  const brandNote = resolveFieldOverride(buildConditionChain("brandNote"), query.targetLevel);

  let locationDisplayLabel: string | null = null;
  if (locationEntryId.status === "value" && locationEntryId.effectiveValue) {
    const matchedLocation = bibleById.get(locationEntryId.effectiveValue);
    locationDisplayLabel = matchedLocation
      ? matchedLocation.disambiguationTag
        ? `${matchedLocation.title}（${matchedLocation.disambiguationTag}）`
        : matchedLocation.title
      : locationEntryId.effectiveValue;
  }

  const targetLayer = layerByLevel.get(query.targetLevel);
  const counts = countLayerOverrides(targetLayer);

  return {
    targetLevel: query.targetLevel,
    activeScopeKeys,
    castMembers,
    conditions: {
      locationEntryId,
      locationDisplayLabel,
      timeOfDay,
      weather,
      brandNote,
    },
    totalOverridesAtTarget: counts.overrideCount,
    totalExclusionsAtTarget: counts.excludeCount,
  };
}

export function countLayerOverrides(layer: CastingLayerRecord | undefined): LayerOverrideCounts {
  if (!layer) {
    return { overrideCount: 0, excludeCount: 0, totalCount: 0 };
  }
  let overrideCount = 0;
  let excludeCount = 0;

  const tally = <T>(field: FieldOverride<T>) => {
    if (field.mode === "override") overrideCount += 1;
    else if (field.mode === "exclude") excludeCount += 1;
  };

  tally(layer.conditions.locationEntryId);
  tally(layer.conditions.timeOfDay);
  tally(layer.conditions.weather);
  tally(layer.conditions.brandNote);

  for (const member of Object.values(layer.castMembers)) {
    tally(member.presence);
    tally(member.ageOrVariant);
    tally(member.costumeOrColor);
    tally(member.props);
  }

  return {
    overrideCount,
    excludeCount,
    totalCount: overrideCount + excludeCount,
  };
}

function getOrCreateLayer(
  doc: ShotCastingDocument,
  level: CastingScopeLevel,
  targetId: string,
  nowIso: string,
): CastingLayerRecord {
  const scopeKey = makeCastingScopeKey(level, targetId);
  const existing = doc.layers[scopeKey];
  if (existing) return cloneCastingLayerRecord(existing);
  return {
    scopeKey,
    level,
    targetId: targetId.trim(),
    castMembers: {},
    conditions: createEmptySceneConditions(),
    updatedAtIso: nowIso,
  };
}

function commitLayerChange(
  doc: ShotCastingDocument,
  updatedLayer: CastingLayerRecord,
): ShotCastingDocument {
  const nextLayers: Record<string, CastingLayerRecord> = { ...doc.layers };
  if (isLayerEmpty(updatedLayer)) {
    delete nextLayers[updatedLayer.scopeKey];
  } else {
    nextLayers[updatedLayer.scopeKey] = updatedLayer;
  }
  return {
    ...doc,
    layers: nextLayers,
  };
}

export function setConditionFieldOverride(
  doc: ShotCastingDocument,
  level: CastingScopeLevel,
  targetId: string,
  fieldKey: SceneConditionFieldKey,
  override: FieldOverride<string>,
  nowIso = new Date().toISOString(),
): ShotCastingDocument {
  const cleanTargetId = targetId.trim();
  if (!cleanTargetId) return doc;
  const layer = getOrCreateLayer(doc, level, cleanTargetId, nowIso);
  const normalized: FieldOverride<string> =
    override.mode === "override"
      ? overrideField(override.value.trim(), override.reason)
      : override.mode === "exclude"
        ? excludeField(override.reason)
        : inheritField();

  const nextLayer: CastingLayerRecord = {
    ...layer,
    conditions: {
      ...layer.conditions,
      [fieldKey]: normalized,
    },
    updatedAtIso: nowIso,
  };
  return commitLayerChange(doc, nextLayer);
}

export function clearConditionFieldOverride(
  doc: ShotCastingDocument,
  level: CastingScopeLevel,
  targetId: string,
  fieldKey: SceneConditionFieldKey,
  nowIso = new Date().toISOString(),
): ShotCastingDocument {
  return setConditionFieldOverride(doc, level, targetId, fieldKey, inheritField(), nowIso);
}

export function setCastMemberFieldOverride(
  doc: ShotCastingDocument,
  level: CastingScopeLevel,
  targetId: string,
  subject: {
    readonly entryId: string;
    readonly subjectKind: CastSubjectKind;
    readonly fallbackTitle: string;
  },
  fieldKey: CastMemberFieldKey,
  override: FieldOverride<string> | FieldOverride<boolean>,
  nowIso = new Date().toISOString(),
): ShotCastingDocument {
  const cleanTargetId = targetId.trim();
  const cleanEntryId = subject.entryId.trim();
  if (!cleanTargetId || !cleanEntryId) return doc;

  const layer = getOrCreateLayer(doc, level, cleanTargetId, nowIso);
  const existing =
    layer.castMembers[cleanEntryId] ??
    createEmptyCastMemberAssignment({
      entryId: cleanEntryId,
      subjectKind: subject.subjectKind,
      fallbackTitle: subject.fallbackTitle,
    });

  let updatedMember: CastMemberAssignment;
  if (fieldKey === "presence") {
    const typed = override as FieldOverride<boolean>;
    updatedMember = {
      ...existing,
      fallbackTitle: subject.fallbackTitle.trim() || existing.fallbackTitle,
      presence:
        typed.mode === "override"
          ? overrideField(Boolean(typed.value), typed.reason)
          : typed.mode === "exclude"
            ? excludeField(typed.reason)
            : inheritField(),
    };
  } else {
    const typed = override as FieldOverride<string>;
    const normalized: FieldOverride<string> =
      typed.mode === "override"
        ? overrideField(typed.value.trim(), typed.reason)
        : typed.mode === "exclude"
          ? excludeField(typed.reason)
          : inheritField();
    updatedMember = {
      ...existing,
      fallbackTitle: subject.fallbackTitle.trim() || existing.fallbackTitle,
      [fieldKey]: normalized,
    };
  }

  const nextMembers = { ...layer.castMembers };
  if (isCastMemberAllInherit(updatedMember)) {
    delete nextMembers[cleanEntryId];
  } else {
    nextMembers[cleanEntryId] = updatedMember;
  }

  return commitLayerChange(doc, {
    ...layer,
    castMembers: nextMembers,
    updatedAtIso: nowIso,
  });
}

export function clearCastMemberFieldOverride(
  doc: ShotCastingDocument,
  level: CastingScopeLevel,
  targetId: string,
  entryId: string,
  fieldKey: CastMemberFieldKey,
  nowIso = new Date().toISOString(),
): ShotCastingDocument {
  const scopeKey = makeCastingScopeKey(level, targetId);
  const layer = doc.layers[scopeKey];
  const existing = layer?.castMembers[entryId.trim()];
  if (!existing) return doc;
  return setCastMemberFieldOverride(
    doc,
    level,
    targetId,
    {
      entryId: existing.entryId,
      subjectKind: existing.subjectKind,
      fallbackTitle: existing.fallbackTitle,
    },
    fieldKey,
    inheritField(),
    nowIso,
  );
}

/**
 * 汎用的な「例外を外す」ヘルパー（条件またはキャスト属性のどちらにも対応）。
 */
export function clearFieldOverride(
  doc: ShotCastingDocument,
  input:
    | {
        readonly target: "condition";
        readonly level: CastingScopeLevel;
        readonly targetId: string;
        readonly fieldKey: SceneConditionFieldKey;
      }
    | {
        readonly target: "cast";
        readonly level: CastingScopeLevel;
        readonly targetId: string;
        readonly entryId: string;
        readonly fieldKey: CastMemberFieldKey;
      },
  nowIso = new Date().toISOString(),
): ShotCastingDocument {
  if (input.target === "condition") {
    return clearConditionFieldOverride(doc, input.level, input.targetId, input.fieldKey, nowIso);
  }
  return clearCastMemberFieldOverride(
    doc,
    input.level,
    input.targetId,
    input.entryId,
    input.fieldKey,
    nowIso,
  );
}

export function createSceneGroup(
  doc: ShotCastingDocument,
  input: {
    readonly sceneId?: string;
    readonly projectId: string;
    readonly title: string;
    readonly summary?: string;
    readonly kindTag?: string;
  },
): { readonly document: ShotCastingDocument; readonly scene: CastingSceneGroup } {
  const projectScenes = doc.scenes.filter((s) => s.projectId === input.projectId);
  const scene: CastingSceneGroup = {
    sceneId: input.sceneId?.trim() || generateCastingId("scene"),
    projectId: input.projectId.trim(),
    title: input.title.trim() || `場面 ${projectScenes.length + 1}`,
    summary: (input.summary ?? "").trim(),
    kindTag: (input.kindTag ?? "").trim(),
    order: projectScenes.length,
  };
  return {
    document: {
      ...doc,
      scenes: [...doc.scenes, scene],
    },
    scene,
  };
}

export function updateSceneGroup(
  doc: ShotCastingDocument,
  sceneId: string,
  patch: { readonly title?: string; readonly summary?: string; readonly kindTag?: string },
): ShotCastingDocument {
  return {
    ...doc,
    scenes: doc.scenes.map((scene) =>
      scene.sceneId === sceneId
        ? {
            ...scene,
            title: patch.title !== undefined ? patch.title : scene.title,
            summary: patch.summary !== undefined ? patch.summary : scene.summary,
            kindTag: patch.kindTag !== undefined ? patch.kindTag : scene.kindTag,
          }
        : scene,
    ),
  };
}

export function removeSceneGroup(doc: ShotCastingDocument, sceneId: string): ShotCastingDocument {
  const nextMap: Record<string, string> = {};
  for (const [clipId, mappedSceneId] of Object.entries(doc.clipToSceneMap)) {
    if (mappedSceneId !== sceneId) {
      nextMap[clipId] = mappedSceneId;
    }
  }
  const nextLayers = { ...doc.layers };
  delete nextLayers[makeCastingScopeKey("scene", sceneId)];
  return {
    ...doc,
    scenes: doc.scenes.filter((scene) => scene.sceneId !== sceneId),
    clipToSceneMap: nextMap,
    layers: nextLayers,
  };
}

export function assignCutToScene(
  doc: ShotCastingDocument,
  clipId: string,
  sceneId: string | null,
): ShotCastingDocument {
  const cleanClipId = clipId.trim();
  if (!cleanClipId) return doc;
  const nextMap = { ...doc.clipToSceneMap };
  if (sceneId?.trim()) {
    nextMap[cleanClipId] = sceneId.trim();
  } else {
    delete nextMap[cleanClipId];
  }
  return {
    ...doc,
    clipToSceneMap: nextMap,
  };
}

export function createManualCut(
  doc: ShotCastingDocument,
  input: {
    readonly clipId?: string;
    readonly projectId: string;
    readonly name: string;
    readonly durationMs?: number;
  },
): { readonly document: ShotCastingDocument; readonly cut: ManualCutEntry } {
  const projectCuts = doc.manualCuts.filter((c) => c.projectId === input.projectId);
  const cut: ManualCutEntry = {
    clipId: input.clipId?.trim() || generateCastingId("cut"),
    projectId: input.projectId.trim(),
    name: input.name.trim() || `カット ${projectCuts.length + 1}`,
    durationMs: Math.max(500, Math.round(input.durationMs ?? 3000)),
    order: projectCuts.length,
  };
  return {
    document: {
      ...doc,
      manualCuts: [...doc.manualCuts, cut],
    },
    cut,
  };
}

export function removeManualCut(doc: ShotCastingDocument, clipId: string): ShotCastingDocument {
  const nextMap = { ...doc.clipToSceneMap };
  delete nextMap[clipId];
  const nextLayers = { ...doc.layers };
  delete nextLayers[makeCastingScopeKey("cut", clipId)];
  return {
    ...doc,
    manualCuts: doc.manualCuts.filter((c) => c.clipId !== clipId),
    clipToSceneMap: nextMap,
    layers: nextLayers,
  };
}

/**
 * タイムラインスナップショットから絵コンテ未作成でもそのまま扱えるカット一覧を抽出する。
 * キーは常に不変の `clip.id` を使用し、表示順のみ最新の `startMs` に追従する。
 */
export function extractTimelineCuts(
  timeline: TimelineSnapshotDto_Serialize | null | undefined,
  manualCuts: readonly ManualCutEntry[] = [],
  projectId?: string | null,
): TimelineCutDescriptor[] {
  const cuts: TimelineCutDescriptor[] = [];
  const seenIds = new Set<string>();

  if (timeline) {
    const videoClips: Array<{
      clip: TimelineClipDto_Serialize;
      trackId: string;
      trackName: string;
      trackKind: "video" | "audio" | "subtitle";
    }> = [];

    for (const track of timeline.tracks) {
      if (track.kind !== "video") continue;
      for (const clip of track.clips) {
        videoClips.push({
          clip,
          trackId: track.id,
          trackName: track.name,
          trackKind: track.kind,
        });
      }
    }

    videoClips.sort((a, b) => {
      if (a.clip.startMs !== b.clip.startMs) return a.clip.startMs - b.clip.startMs;
      return a.clip.id.localeCompare(b.clip.id);
    });

    for (let i = 0; i < videoClips.length; i += 1) {
      const item = videoClips[i];
      seenIds.add(item.clip.id);
      cuts.push({
        clipId: item.clip.id,
        clipName: item.clip.name || `カット ${i + 1}`,
        trackId: item.trackId,
        trackName: item.trackName,
        trackKind: item.trackKind,
        startMs: item.clip.startMs,
        durationMs: item.clip.durationMs,
        orderIndex: i,
        isManualPreStoryboard: false,
      });
    }
  }

  const scopedManual = projectId ? manualCuts.filter((c) => c.projectId === projectId) : manualCuts;
  let runningMs = cuts.reduce((acc, c) => Math.max(acc, c.startMs + c.durationMs), 0);
  for (const manual of scopedManual) {
    if (seenIds.has(manual.clipId)) continue;
    seenIds.add(manual.clipId);
    cuts.push({
      clipId: manual.clipId,
      clipName: manual.name,
      trackId: "pre_storyboard",
      trackName: "絵コンテ前カット",
      trackKind: "video",
      startMs: runningMs,
      durationMs: manual.durationMs,
      orderIndex: cuts.length,
      isManualPreStoryboard: true,
    });
    runningMs += manual.durationMs;
  }

  return cuts;
}

export function formatShortCutId(clipId: string): string {
  const trimmed = clipId.trim();
  if (trimmed.length <= 10) return trimmed;
  return `#${trimmed.slice(-6)}`;
}

export function formatTimecodeShort(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const totalSec = clamped / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec - mins * 60;
  return `${String(mins).padStart(2, "0")}:${secs.toFixed(1).padStart(4, "0")}`;
}

export type ShotCastingPresetKind = "narrative_flashback" | "commercial_color";

/**
 * 物語・回想シーン確認用、または広告・商品カラー切替用の実践プリセットを現在コンテキストへ適用する。
 */
export function applyShotCastingPreset(
  doc: ShotCastingDocument,
  preset: ShotCastingPresetKind,
  context: WorldBibleContext & { readonly episodeId?: string | null },
  bibleEntries: readonly WorldBibleEntry[],
  timelineCuts: readonly TimelineCutDescriptor[],
  nowIso = new Date().toISOString(),
): {
  readonly document: ShotCastingDocument;
  readonly focusLevel: CastingScopeLevel;
  readonly focusSceneId: string | null;
  readonly focusClipId: string | null;
} {
  const projectId = context.projectId?.trim() || "project_default";
  const baseLevel: CastingScopeLevel =
    context.seriesId?.trim() && context.sharedScopeId !== null ? "series" : "project";
  const baseTargetId = baseLevel === "series" ? (context.seriesId?.trim() ?? projectId) : projectId;

  let next = cloneShotCastingDocument(doc);

  // Ensure at least 2 cuts exist (reuse live timeline cuts first!)
  let cutAId = timelineCuts[0]?.clipId ?? null;
  let cutBId = timelineCuts[1]?.clipId ?? null;

  if (!cutAId) {
    const created = createManualCut(next, {
      projectId,
      name: preset === "narrative_flashback" ? "C01_現代・駅前の会話" : "C01_通常カラー・外観紹介",
      durationMs: 4000,
    });
    next = created.document;
    cutAId = created.cut.clipId;
  }
  if (!cutBId) {
    const created = createManualCut(next, {
      projectId,
      name:
        preset === "narrative_flashback"
          ? "C02_回想・子供時代の通学路"
          : "C02_限定カラー訴求カット",
      durationMs: 3500,
    });
    next = created.document;
    cutBId = created.cut.clipId;
  }

  if (preset === "narrative_flashback") {
    const charEntry = bibleEntries.find((e) => e.kind === "character");
    const subject = {
      entryId: charEntry?.entryId ?? "cast_char_aoi",
      subjectKind: "character" as const,
      fallbackTitle: charEntry?.title ?? "主人公 アオイ",
    };

    const scenePresent = createSceneGroup(next, {
      projectId,
      title: "現代パート（駅前）",
      summary: "現在の時間軸。シリーズ基本衣装を継承",
      kindTag: "現代",
    });
    next = scenePresent.document;

    const sceneFlashback = createSceneGroup(next, {
      projectId,
      title: "回想パート（子供時代）",
      summary: "小学生時代の記憶。衣装・年齢・天候を例外切替",
      kindTag: "回想",
    });
    next = sceneFlashback.document;

    next = assignCutToScene(next, cutAId, scenePresent.scene.sceneId);
    next = assignCutToScene(next, cutBId, sceneFlashback.scene.sceneId);

    // Base (series or project): default character & conditions
    next = setCastMemberFieldOverride(
      next,
      baseLevel,
      baseTargetId,
      subject,
      "presence",
      overrideField(true, "本編メイン登場人物"),
      nowIso,
    );
    next = setCastMemberFieldOverride(
      next,
      baseLevel,
      baseTargetId,
      subject,
      "ageOrVariant",
      overrideField("22歳（現代）", "シリーズ基本年齢"),
      nowIso,
    );
    next = setCastMemberFieldOverride(
      next,
      baseLevel,
      baseTargetId,
      subject,
      "costumeOrColor",
      overrideField("紺色トレンチコート", "シリーズ基本衣装"),
      nowIso,
    );
    next = setCastMemberFieldOverride(
      next,
      baseLevel,
      baseTargetId,
      subject,
      "props",
      overrideField("左耳の銀イヤリング", "現代の象徴小物"),
      nowIso,
    );
    next = setConditionFieldOverride(
      next,
      baseLevel,
      baseTargetId,
      "locationEntryId",
      overrideField("駅前ロータリー", "標準舞台"),
      nowIso,
    );
    next = setConditionFieldOverride(
      next,
      baseLevel,
      baseTargetId,
      "timeOfDay",
      overrideField("昼", "基本時間帯"),
      nowIso,
    );
    next = setConditionFieldOverride(
      next,
      baseLevel,
      baseTargetId,
      "weather",
      overrideField("晴れ", "基本天候"),
      nowIso,
    );

    // Episode level (if available)
    if (context.episodeId?.trim()) {
      next = setConditionFieldOverride(
        next,
        "episode",
        context.episodeId,
        "timeOfDay",
        overrideField("夕方", "第1話全体の基調時間帯"),
        nowIso,
      );
    }

    // Scene level (flashback): age, location, timeOfDay, weather
    next = setCastMemberFieldOverride(
      next,
      "scene",
      sceneFlashback.scene.sceneId,
      subject,
      "ageOrVariant",
      overrideField("9歳（子供時代）", "小学3年生の回想場面"),
      nowIso,
    );
    next = setCastMemberFieldOverride(
      next,
      "scene",
      sceneFlashback.scene.sceneId,
      subject,
      "props",
      excludeField("子供時代はまだ銀イヤリングを持っていないため意図的に除外"),
      nowIso,
    );
    next = setConditionFieldOverride(
      next,
      "scene",
      sceneFlashback.scene.sceneId,
      "locationEntryId",
      overrideField("雨上がりの通学路", "回想の舞台"),
      nowIso,
    );
    next = setConditionFieldOverride(
      next,
      "scene",
      sceneFlashback.scene.sceneId,
      "timeOfDay",
      overrideField("回想（夕方）", "ノスタルジックな暖色逆光"),
      nowIso,
    );
    next = setConditionFieldOverride(
      next,
      "scene",
      sceneFlashback.scene.sceneId,
      "weather",
      overrideField("雨", "傘とレインコート演出"),
      nowIso,
    );

    // Cut level (flashback cut): jacket override!
    next = setCastMemberFieldOverride(
      next,
      "cut",
      cutBId,
      subject,
      "costumeOrColor",
      overrideField("黄色いレインコート（上着例外）", "回想カットだけ雨用の上着へ変更"),
      nowIso,
    );

    return {
      document: next,
      focusLevel: "cut",
      focusSceneId: sceneFlashback.scene.sceneId,
      focusClipId: cutBId,
    };
  }

  // Commercial / Brand color variant preset
  const productEntry = bibleEntries.find((e) => e.kind === "product");
  const productSubject = {
    entryId: productEntry?.entryId ?? "cast_prod_speaker_s1",
    subjectKind: "product" as const,
    fallbackTitle: productEntry?.title ?? "スマートスピーカー S1",
  };

  const sceneStandard = createSceneGroup(next, {
    projectId,
    title: "基本カラー訴求場面",
    summary: "標準マットブラックを継承する通常パート",
    kindTag: "広告標準",
  });
  next = sceneStandard.document;

  const sceneLimited = createSceneGroup(next, {
    projectId,
    title: "限定カラー訴求場面",
    summary: "特定場面だけ春限定カラーへ例外切替",
    kindTag: "広告カラー例外",
  });
  next = sceneLimited.document;

  next = assignCutToScene(next, cutAId, sceneStandard.scene.sceneId);
  next = assignCutToScene(next, cutBId, sceneLimited.scene.sceneId);

  next = setCastMemberFieldOverride(
    next,
    baseLevel,
    baseTargetId,
    productSubject,
    "presence",
    overrideField(true, "キャンペーン主力商品"),
    nowIso,
  );
  next = setCastMemberFieldOverride(
    next,
    baseLevel,
    baseTargetId,
    productSubject,
    "ageOrVariant",
    overrideField("S1 標準エディション", "シリーズ基準モデル"),
    nowIso,
  );
  next = setCastMemberFieldOverride(
    next,
    baseLevel,
    baseTargetId,
    productSubject,
    "costumeOrColor",
    overrideField("マットブラック（標準色）", "ブランド基本カラー"),
    nowIso,
  );
  next = setCastMemberFieldOverride(
    next,
    baseLevel,
    baseTargetId,
    productSubject,
    "props",
    overrideField("専用充電ドック付属", "標準付属品"),
    nowIso,
  );
  next = setConditionFieldOverride(
    next,
    baseLevel,
    baseTargetId,
    "locationEntryId",
    overrideField("スタジオ白ホリ", "商品撮影標準セット"),
    nowIso,
  );
  next = setConditionFieldOverride(
    next,
    baseLevel,
    baseTargetId,
    "brandNote",
    overrideField("ロゴ最小余白 0.5倍以上・標準表記を厳守", "シリーズ共通ブランド基準"),
    nowIso,
  );

  // Override ONLY in the limited color scene/cut
  next = setCastMemberFieldOverride(
    next,
    "scene",
    sceneLimited.scene.sceneId,
    productSubject,
    "costumeOrColor",
    overrideField("限定サクラピンク", "春限定カラー訴求パートの例外指定"),
    nowIso,
  );
  next = setConditionFieldOverride(
    next,
    "scene",
    sceneLimited.scene.sceneId,
    "brandNote",
    overrideField("『数量限定カラー』注釈を右下へ併記", "限定色カット専用ブランド規定"),
    nowIso,
  );

  return {
    document: next,
    focusLevel: "cut",
    focusSceneId: sceneLimited.scene.sceneId,
    focusClipId: cutBId,
  };
}

function normalizeFieldOverrideString(raw: unknown): FieldOverride<string> {
  if (!raw || typeof raw !== "object") return inheritField();
  const obj = raw as { mode?: unknown; value?: unknown; reason?: unknown };
  if (obj.mode === "override" && typeof obj.value === "string") {
    return overrideField(obj.value, typeof obj.reason === "string" ? obj.reason : "");
  }
  if (obj.mode === "exclude") {
    return excludeField(typeof obj.reason === "string" ? obj.reason : "");
  }
  return inheritField();
}

function normalizeFieldOverrideBoolean(raw: unknown): FieldOverride<boolean> {
  if (!raw || typeof raw !== "object") return inheritField();
  const obj = raw as { mode?: unknown; value?: unknown; reason?: unknown };
  if (obj.mode === "override" && typeof obj.value === "boolean") {
    return overrideField(obj.value, typeof obj.reason === "string" ? obj.reason : "");
  }
  if (obj.mode === "exclude") {
    return excludeField(typeof obj.reason === "string" ? obj.reason : "");
  }
  return inheritField();
}

function isValidScopeLevel(raw: unknown): raw is CastingScopeLevel {
  return typeof raw === "string" && CASTING_SCOPE_LEVEL_ORDER.includes(raw as CastingScopeLevel);
}

export function normalizeShotCastingDocument(raw: unknown): ShotCastingDocument | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<ShotCastingDocument>;

  const scenes: CastingSceneGroup[] = Array.isArray(candidate.scenes)
    ? candidate.scenes
        .filter((s): s is CastingSceneGroup => Boolean(s && typeof s === "object"))
        .map((s, idx) => ({
          sceneId: typeof s.sceneId === "string" ? s.sceneId.trim() : "",
          projectId: typeof s.projectId === "string" ? s.projectId.trim() : "",
          title: typeof s.title === "string" ? s.title : `場面 ${idx + 1}`,
          summary: typeof s.summary === "string" ? s.summary : "",
          kindTag: typeof s.kindTag === "string" ? s.kindTag : "",
          order: typeof s.order === "number" ? s.order : idx,
        }))
        .filter((s) => s.sceneId.length > 0)
    : [];

  const manualCuts: ManualCutEntry[] = Array.isArray(candidate.manualCuts)
    ? candidate.manualCuts
        .filter((c): c is ManualCutEntry => Boolean(c && typeof c === "object"))
        .map((c, idx) => ({
          clipId: typeof c.clipId === "string" ? c.clipId.trim() : "",
          projectId: typeof c.projectId === "string" ? c.projectId.trim() : "",
          name: typeof c.name === "string" ? c.name : `カット ${idx + 1}`,
          durationMs: typeof c.durationMs === "number" ? Math.max(500, c.durationMs) : 3000,
          order: typeof c.order === "number" ? c.order : idx,
        }))
        .filter((c) => c.clipId.length > 0)
    : [];

  const clipToSceneMap: Record<string, string> = {};
  if (candidate.clipToSceneMap && typeof candidate.clipToSceneMap === "object") {
    for (const [clipId, sceneId] of Object.entries(candidate.clipToSceneMap)) {
      if (
        typeof clipId === "string" &&
        typeof sceneId === "string" &&
        clipId.trim() &&
        sceneId.trim()
      ) {
        clipToSceneMap[clipId.trim()] = sceneId.trim();
      }
    }
  }

  const layers: Record<string, CastingLayerRecord> = {};
  if (candidate.layers && typeof candidate.layers === "object") {
    for (const [scopeKey, rawLayer] of Object.entries(candidate.layers)) {
      if (!rawLayer || typeof rawLayer !== "object") continue;
      const layerObj = rawLayer as Partial<CastingLayerRecord>;
      if (!isValidScopeLevel(layerObj.level)) continue;
      const targetId = typeof layerObj.targetId === "string" ? layerObj.targetId.trim() : "";
      if (!targetId) continue;
      const normalizedKey = makeCastingScopeKey(layerObj.level, targetId);
      const castMembers: Record<string, CastMemberAssignment> = {};
      if (layerObj.castMembers && typeof layerObj.castMembers === "object") {
        for (const [entryId, rawMember] of Object.entries(layerObj.castMembers)) {
          if (!rawMember || typeof rawMember !== "object") continue;
          const m = rawMember as Partial<CastMemberAssignment>;
          const cleanEntryId = (typeof m.entryId === "string" ? m.entryId : entryId).trim();
          if (!cleanEntryId) continue;
          const member: CastMemberAssignment = {
            entryId: cleanEntryId,
            subjectKind: m.subjectKind === "product" ? "product" : "character",
            fallbackTitle: typeof m.fallbackTitle === "string" ? m.fallbackTitle : "名称未設定",
            presence: normalizeFieldOverrideBoolean(m.presence),
            ageOrVariant: normalizeFieldOverrideString(m.ageOrVariant),
            costumeOrColor: normalizeFieldOverrideString(m.costumeOrColor),
            props: normalizeFieldOverrideString(m.props),
          };
          if (!isCastMemberAllInherit(member)) {
            castMembers[cleanEntryId] = member;
          }
        }
      }

      const rawCond = (layerObj.conditions ?? {}) as Partial<SceneConditionFields>;
      const layer: CastingLayerRecord = {
        scopeKey: scopeKey || normalizedKey,
        level: layerObj.level,
        targetId,
        castMembers,
        conditions: {
          locationEntryId: normalizeFieldOverrideString(rawCond.locationEntryId),
          timeOfDay: normalizeFieldOverrideString(rawCond.timeOfDay),
          weather: normalizeFieldOverrideString(rawCond.weather),
          brandNote: normalizeFieldOverrideString(rawCond.brandNote),
        },
        updatedAtIso:
          typeof layerObj.updatedAtIso === "string"
            ? layerObj.updatedAtIso
            : new Date().toISOString(),
      };
      if (!isLayerEmpty(layer)) {
        layers[normalizedKey] = layer;
      }
    }
  }

  return {
    version: 1,
    scenes,
    manualCuts,
    clipToSceneMap,
    layers,
  };
}
